import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { BOOTSTRAP, startHarness, TEST_DATABASE_URL, waMessage } from '../fixtures/harness.js';
import { mockFetch } from '../fixtures/mockFetch.js';

const skip = TEST_DATABASE_URL ? false : 'set TEST_DATABASE_URL to run integration tests against Postgres';

describe('AntiForge API (integration, real Postgres)', { skip }, () => {
  let h;
  let service; // n8n service key
  let salon; // { tenant, admin_key }
  let clinic;
  let msgSeq = 0;
  const twentyFetch = mockFetch([
    { method: 'GET', path: /^\/rest\/people\?limit=1$/, body: { data: { people: [] } } },
  ]);

  const inbound = (tenant, text, extra = {}) =>
    h.call('POST', '/v1/agent/inbound', {
      key: service,
      body: { source: 'whatsapp', payload: waMessage({ phoneNumberId: tenant.wa_phone_number_id, text, id: `wamid.${++msgSeq}`, ...extra }) },
    });
  const tool = (name, conversationId, args = {}) =>
    h.call('POST', `/v1/agent/tools/${name}`, { key: service, body: { conversation_id: conversationId, args } });

  before(async () => {
    h = await startHarness({ crmFetch: twentyFetch });
    const k = await h.call('POST', '/v1/api-keys', { key: BOOTSTRAP, body: { role: 'service', name: 'n8n' } });
    service = k.body.key;
    salon = (
      await h.call('POST', '/v1/tenants', {
        key: BOOTSTRAP,
        body: { name: 'Glow Studio', template_id: 'salon', wa_phone_number_id: '111111', owner_phone: '+919000000001', calendar_id: 'cal-salon' },
      })
    ).body;
    clinic = (await h.call('POST', '/v1/tenants', { key: BOOTSTRAP, body: { name: 'Sunrise Clinic', template_id: 'clinic', wa_phone_number_id: '222222' } })).body;
  });
  after(() => h?.stop());

  describe('health, auth and validation', () => {
    it('reports health without a key', async () => {
      const r = await h.call('GET', '/health');
      assert.deepEqual(r.body, { status: 'ok', db: 'ok', n8n: 'configured', ai: 'configured' });
    });

    it('rejects missing and unknown keys', async () => {
      assert.equal((await h.call('GET', '/v1/me')).status, 401);
      assert.equal((await h.call('GET', '/v1/me', { key: 'afk_nope' })).status, 401);
    });

    it('returns field-level validation errors', async () => {
      const r = await h.call('POST', '/v1/tenants', { key: BOOTSTRAP, body: { name: 'x', template_id: 'salon', timezone: 'Mars/Base' } });
      assert.equal(r.status, 400);
      assert.equal(r.body.error.code, 'validation_error');
      assert.deepEqual(r.body.error.details.map((d) => d.path).sort(), ['name', 'timezone']);
    });

    it('rejects unknown templates', async () => {
      const r = await h.call('POST', '/v1/tenants', { key: BOOTSTRAP, body: { name: 'Shop', template_id: 'spaceship' } });
      assert.equal(r.status, 400);
      assert.match(r.body.error.message, /Unknown template "spaceship"/);
    });

    it('issues a tenant-admin key at onboarding, stored only as a hash', async () => {
      assert.match(salon.admin_key, /^afk_/);
      const { rows } = await h.db.query('SELECT key_hash, key_prefix FROM api_keys WHERE tenant_id = $1', [salon.tenant.id]);
      assert.notEqual(rows[0].key_hash, salon.admin_key);
      assert.equal(rows[0].key_prefix, salon.admin_key.slice(0, 10));
    });
  });

  describe('RBAC and tenant isolation', () => {
    it('lets a tenant admin see only its own tenant', async () => {
      const list = await h.call('GET', '/v1/tenants', { key: salon.admin_key });
      assert.deepEqual(list.body.tenants.map((t) => t.name), ['Glow Studio']);
      const other = await h.call('GET', `/v1/tenants/${clinic.tenant.id}`, { key: salon.admin_key });
      assert.equal(other.status, 404);
      const otherConvs = await h.call('GET', `/v1/tenants/${clinic.tenant.id}/conversations`, { key: salon.admin_key });
      assert.equal(otherConvs.status, 404);
    });

    it('stops tenant admins creating tenants or platform keys', async () => {
      assert.equal((await h.call('POST', '/v1/tenants', { key: salon.admin_key, body: { name: 'Evil', template_id: 'salon' } })).status, 403);
      assert.equal((await h.call('POST', '/v1/api-keys', { key: salon.admin_key, body: { role: 'service', name: 'x' } })).status, 403);
    });

    it('gives agent keys the inbox but not CRM configuration', async () => {
      const agentKey = (await h.call('POST', `/v1/tenants/${salon.tenant.id}/api-keys`, { key: salon.admin_key, body: { role: 'agent', name: 'Front desk' } })).body.key;
      assert.equal((await h.call('GET', `/v1/tenants/${salon.tenant.id}/conversations`, { key: agentKey })).status, 200);
      assert.equal((await h.call('PUT', `/v1/tenants/${salon.tenant.id}/crm`, { key: agentKey, body: { provider: 'native' } })).status, 403);
    });

    it('limits the n8n service key to agent endpoints', async () => {
      assert.equal((await h.call('GET', `/v1/tenants/${salon.tenant.id}/conversations`, { key: service })).status, 403);
      assert.equal((await h.call('GET', '/v1/agent/tools', { key: salon.admin_key })).status, 403);
    });

    it('revokes keys', async () => {
      const k = (await h.call('POST', `/v1/tenants/${salon.tenant.id}/api-keys`, { key: salon.admin_key, body: { role: 'agent', name: 'temp' } })).body;
      assert.equal((await h.call('GET', '/v1/me', { key: k.key })).status, 200);
      await h.call('DELETE', `/v1/tenants/${salon.tenant.id}/api-keys/${k.id}`, { key: salon.admin_key });
      assert.equal((await h.call('GET', '/v1/me', { key: k.key })).status, 401);
    });
  });

  describe('end-to-end conversation with the built-in CRM', () => {
    let conversationId;

    it('routes a WhatsApp message to the right tenant and builds its prompt', async () => {
      const r = await inbound(salon.tenant, 'Hi, how much is a haircut?');
      assert.equal(r.status, 200);
      assert.equal(r.body.action, 'reply');
      assert.equal(r.body.tenant_id, salon.tenant.id);
      assert.equal(r.body.session_id, `${salon.tenant.id}:whatsapp:919876543210`);
      assert.deepEqual(r.body.reply_target, { phone_number_id: '111111', to: '919876543210' });
      assert.deepEqual(r.body.booking, { enabled: true, calendar_id: 'cal-salon', duration_minutes: 30, timezone: 'Asia/Kolkata' });
      assert.match(r.body.system_prompt, /booking assistant for Glow Studio/);
      assert.match(r.body.system_prompt, /No CRM record yet/);
      conversationId = r.body.conversation_id;
    });

    it('ignores webhook retries of the same message', async () => {
      const payload = waMessage({ phoneNumberId: '111111', text: 'again', id: 'wamid.dup' });
      const first = await h.call('POST', '/v1/agent/inbound', { key: service, body: { source: 'whatsapp', payload } });
      const second = await h.call('POST', '/v1/agent/inbound', { key: service, body: { source: 'whatsapp', payload } });
      assert.equal(first.body.action, 'reply');
      assert.deepEqual(second.body, { action: 'skip', reason: 'duplicate', conversation_id: conversationId });
    });

    it('skips status events and unknown numbers', async () => {
      const status = await h.call('POST', '/v1/agent/inbound', { key: service, body: { source: 'whatsapp', payload: { metadata: { phone_number_id: '111111' }, statuses: [{}] } } });
      assert.equal(status.body.reason, 'not_a_message');
      const unknown = await inbound({ wa_phone_number_id: '999999' }, 'hello');
      assert.equal(unknown.body.reason, 'unknown_tenant');
    });

    it('saves the contact through the CRM tool; unmapped attributes become a note', async () => {
      const r = await tool('crm_upsert_contact', conversationId, { name: 'Asha Rao', attributes: { service_wanted: 'Haircut' } });
      assert.equal(r.body.ok, true);
      assert.equal(r.body.created, true);
      assert.deepEqual(r.body.saved_as_note, ['service_wanted']);
      const { rows } = await h.db.query('SELECT * FROM crm_native_contacts WHERE tenant_id = $1', [salon.tenant.id]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].phone, '919876543210');
      assert.equal(rows[0].name, 'Asha Rao');
      const notes = await h.db.query('SELECT body FROM crm_native_notes WHERE contact_id = $1', [rows[0].id]);
      assert.equal(notes.rows[0].body, 'service_wanted: Haircut');
    });

    it('moves the deal through canonical stages', async () => {
      const q = await tool('crm_update_stage', conversationId, { stage: 'qualified' });
      const b = await tool('crm_update_stage', conversationId, { stage: 'booked' });
      assert.equal(q.body.deal_id, b.body.deal_id);
      const { rows } = await h.db.query('SELECT title, stage FROM crm_native_deals WHERE tenant_id = $1', [salon.tenant.id]);
      assert.deepEqual(rows, [{ title: 'booking request - Asha Rao', stage: 'booked' }]);
      const conv = await h.db.query('SELECT stage, crm_deal_id FROM conversations WHERE id = $1', [conversationId]);
      assert.equal(conv.rows[0].stage, 'booked');
    });

    it('grounds the next turn in what the CRM knows', async () => {
      const r = await inbound(salon.tenant, 'Can I come at 5 instead?');
      assert.match(r.body.system_prompt, /Known client: Asha Rao/);
      assert.match(r.body.system_prompt, /Open booking request: "booking request - Asha Rao" at stage booked/);
      const ctx = await tool('crm_get_context', conversationId);
      assert.equal(ctx.body.contact.name, 'Asha Rao');
      assert.equal(ctx.body.deals[0].stage, 'booked');
    });

    it('validates tool arguments and rejects unknown tools', async () => {
      assert.equal((await tool('crm_update_stage', conversationId, { stage: 'shipped' })).status, 400);
      assert.equal((await tool('crm_delete_everything', conversationId)).status, 404);
    });

    it('logs and cleans the reply, and returns where to send it', async () => {
      const r = await h.call('POST', '/v1/agent/outbound', { key: service, body: { conversation_id: conversationId, text: '**Done!** See you at 5 [HANDOFF]' } });
      assert.deepEqual(r.body, { send: true, channel: 'whatsapp', text: 'Done! See you at 5', reply_target: { phone_number_id: '111111', to: '919876543210' } });
      const msgs = await h.call('GET', `/v1/conversations/${conversationId}/messages`, { key: salon.admin_key });
      assert.equal(msgs.body.messages.at(-1).sender, 'bot');
    });

    it('stores insights and reports them in stats', async () => {
      await h.call('POST', '/v1/agent/insights', { key: service, body: { conversation_id: conversationId, intent: 'booking', lead_score: 85, sentiment: 'positive' } });
      const s = await h.call('GET', `/v1/tenants/${salon.tenant.id}/stats`, { key: salon.admin_key });
      assert.equal(s.body.kpi.conversations, 1);
      assert.equal(s.body.kpi.leads_in_crm, 1);
      assert.equal(s.body.kpi.booked, 1);
      assert.deepEqual(s.body.intents, [{ intent: 'booking', n: 1 }]);
      assert.equal(s.body.hot_leads[0].lead_score, 85);
    });

    it('keeps the same customer separate per tenant', async () => {
      const r = await inbound(clinic.tenant, 'Need an appointment');
      assert.notEqual(r.body.conversation_id, conversationId);
      assert.match(r.body.system_prompt, /front-desk assistant for Sunrise Clinic/);
      assert.match(r.body.system_prompt, /No CRM record yet/);
    });
  });

  describe('handoff, takeover and staff replies', () => {
    let conversationId;
    before(async () => {
      conversationId = (await inbound(salon.tenant, 'I want a refund', { from: '919811111111', name: 'Ravi' })).body.conversation_id;
    });

    it('hands off: pauses the bot and alerts the owner', async () => {
      h.n8nCalls.length = 0;
      const r = await tool('handoff_to_human', conversationId, { reason: 'refund request' });
      assert.equal(r.body.owner_alerted, true);
      assert.equal(h.n8nCalls[0].path, '/webhook/agent-send');
      assert.equal(h.n8nCalls[0].headers['x-hook-secret'], 'hook-secret-0123456789');
      assert.equal(h.n8nCalls[0].body.to, '919000000001');
      assert.match(h.n8nCalls[0].body.text, /Ravi \(\+919811111111\) needs a person\. Reason: refund request/);
      const next = await inbound(salon.tenant, 'hello?', { from: '919811111111' });
      assert.equal(next.body.reason, 'human_mode');
    });

    it('lets staff reply only in human mode, delivered through n8n', async () => {
      h.n8nCalls.length = 0;
      const r = await h.call('POST', `/v1/conversations/${conversationId}/reply`, { key: salon.admin_key, body: { text: 'Hi Ravi, refund processed.' } });
      assert.equal(r.status, 201);
      assert.equal(r.body.delivered, true);
      assert.deepEqual(h.n8nCalls[0].body, { phone_number_id: '111111', to: '919811111111', text: 'Hi Ravi, refund processed.' });
      await h.call('PATCH', `/v1/conversations/${conversationId}`, { key: salon.admin_key, body: { status: 'bot' } });
      const blocked = await h.call('POST', `/v1/conversations/${conversationId}/reply`, { key: salon.admin_key, body: { text: 'x' } });
      assert.equal(blocked.status, 409);
    });

    it('still supports the baseline "resume" keyword', async () => {
      await h.call('PATCH', `/v1/conversations/${conversationId}`, { key: salon.admin_key, body: { status: 'human' } });
      const r = await inbound(salon.tenant, 'resume', { from: '919811111111' });
      assert.equal(r.body.action, 'reply');
    });

    it('does not let another tenant touch the conversation', async () => {
      const r = await h.call('PATCH', `/v1/conversations/${conversationId}`, { key: clinic.admin_key, body: { status: 'human' } });
      assert.equal(r.status, 404);
    });
  });

  describe('opt-out', () => {
    it('handles STOP and START', async () => {
      const from = '919822222222';
      const stop = await inbound(salon.tenant, 'STOP', { from });
      assert.equal(stop.body.action, 'auto_reply');
      assert.match(stop.body.text, /unsubscribed/);
      assert.equal((await inbound(salon.tenant, 'hi', { from })).body.reason, 'opted_out');
      const start = await inbound(salon.tenant, 'start', { from });
      assert.equal(start.body.action, 'auto_reply');
      assert.equal((await inbound(salon.tenant, 'hi again', { from })).body.action, 'reply');
    });

    it('handles STOP and START in Hindi, answering in Hindi', async () => {
      const from = '919833333333';
      const stop = await inbound(salon.tenant, 'बंद करो', { from });
      assert.equal(stop.body.action, 'auto_reply');
      assert.match(stop.body.text, /अनसब्सक्राइब/);
      assert.match(stop.body.text, /Glow Studio/);
      assert.equal((await inbound(salon.tenant, 'hi', { from })).body.reason, 'opted_out');
      const start = await inbound(salon.tenant, 'शुरू', { from });
      assert.equal(start.body.action, 'auto_reply');
      assert.equal(start.body.text, 'Glow Studio में आपका फिर से स्वागत है! आज हम आपकी क्या मदद कर सकते हैं?');
    });
  });

  describe('multi-language', () => {
    it('detects and remembers the customer’s language, and prepares a fallback in it', async () => {
      const from = '919866666666';
      const first = await inbound(salon.tenant, 'சனிக்கிழமை ஹேர்கட் ஸ்லாட் இருக்கா?', { from });
      assert.equal(first.body.action, 'reply');
      assert.equal(first.body.language, 'ta');
      assert.match(first.body.system_prompt, /uses: Tamil/);
      assert.match(first.body.fallback_text, /^மன்னிக்கவும்/);

      // A short reply in English letters keeps Tamil
      const second = await inbound(salon.tenant, 'ok', { from });
      assert.equal(second.body.language, 'ta');
      const { rows } = await h.db.query('SELECT language FROM conversations WHERE id = $1', [first.body.conversation_id]);
      assert.equal(rows[0].language, 'ta');
    });

    it('starts English customers in English and spots Hinglish', async () => {
      const en = await inbound(salon.tenant, 'How much is a haircut?', { from: '919877777777' });
      assert.equal(en.body.language, 'en');
      assert.match(en.body.fallback_text, /^Sorry/);
      const hinglish = await inbound(salon.tenant, 'Saturday ko haircut ka slot hai?', { from: '919888888888' });
      assert.equal(hinglish.body.language, 'hinglish');
      assert.match(hinglish.body.system_prompt, /uses: Hinglish/);
    });

    it('lets the insights step correct the language, ignoring unknown codes', async () => {
      const conv = (await inbound(salon.tenant, 'hello there', { from: '919899999999' })).body.conversation_id;
      const set = await h.call('POST', '/v1/agent/insights', { key: service, body: { conversation_id: conv, language: 'GU' } });
      assert.equal(set.status, 200);
      await h.call('POST', '/v1/agent/insights', { key: service, body: { conversation_id: conv, language: 'other' } });
      const { rows } = await h.db.query('SELECT language FROM conversations WHERE id = $1', [conv]);
      assert.equal(rows[0].language, 'gu');
    });
  });

  describe('CRM permissions', () => {
    it('returns ok=false to the agent when the connection forbids the operation', async () => {
      const created = await h.call('POST', '/v1/tenants', { key: BOOTSTRAP, body: { name: 'Readonly Co', template_id: 'custom', wa_phone_number_id: '333333' } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const t = created.body;
      const put = await h.call('PUT', `/v1/tenants/${t.tenant.id}/crm`, {
        key: t.admin_key,
        body: { provider: 'native', settings: { permissions: { contact: ['read'], deal: ['read'], note: [] } } },
      });
      assert.equal(put.status, 200);
      const conv = (await inbound(t.tenant, 'hi', { from: '919833333333' })).body.conversation_id;
      const r = await tool('crm_upsert_contact', conv, { name: 'Zed' });
      assert.deepEqual(r.body, { ok: false, error: 'This CRM connection does not allow "create" on contacts' });
      const audit = await h.db.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'tool.%'`, [t.tenant.id]);
      assert.equal(audit.rows[0].action, 'tool.crm_upsert_contact.failed');
    });
  });

  describe('Twenty connection and the CRM → customer loop', () => {
    it('stores credentials encrypted and never returns secrets', async () => {
      const put = await h.call('PUT', `/v1/tenants/${salon.tenant.id}/crm`, {
        key: salon.admin_key,
        body: { provider: 'twenty', credentials: { baseUrl: 'https://crm.example.com', apiKey: 'tw-secret-key' }, settings: { field_map: { service_wanted: 'serviceWanted' } } },
      });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      assert.equal(put.body.test.ok, true);
      assert.deepEqual(put.body.connection.credentials, { baseUrl: 'https://crm.example.com', apiKey: '••••••' });
      const { rows } = await h.db.query('SELECT credentials_enc FROM crm_connections WHERE tenant_id = $1', [salon.tenant.id]);
      assert.doesNotMatch(rows[0].credentials_enc, /tw-secret-key/);
      const get = await h.call('GET', `/v1/tenants/${salon.tenant.id}/crm`, { key: salon.admin_key });
      assert.match(get.body.webhook_url, new RegExp(`^https://api\\.example\\.com/v1/webhooks/crm/${salon.tenant.id}/[\\w-]{20,}$`));
      assert.doesNotMatch(JSON.stringify(get.body), /tw-secret-key/);
    });

    it('keeps the stored secret when settings are saved without it', async () => {
      const put = await h.call('PUT', `/v1/tenants/${salon.tenant.id}/crm`, {
        key: salon.admin_key,
        body: { provider: 'twenty', credentials: { baseUrl: 'https://crm.example.com', apiKey: '' }, test: false },
      });
      assert.equal(put.body.connection.credentials.apiKey, '••••••');
    });

    it('messages the customer when the deal stage changes in the CRM', async () => {
      const conv = (await inbound(clinic.tenant, 'hi', { from: '919844444444', name: 'Meera' })).body.conversation_id;
      // clinic still uses the built-in CRM; switch it to Twenty and link a Twenty deal id
      await h.db.query(`UPDATE conversations SET crm_deal_id = 'opp-77', stage = 'qualified', customer_name = 'Meera' WHERE id = $1`, [conv]);
      await h.call('PUT', `/v1/tenants/${clinic.tenant.id}/crm`, {
        key: clinic.admin_key,
        body: { provider: 'twenty', credentials: { baseUrl: 'https://crm.example.com', apiKey: 'k' }, test: false },
      });
      const { webhook_url: url } = (await h.call('GET', `/v1/tenants/${clinic.tenant.id}/crm`, { key: clinic.admin_key })).body;
      const path = new URL(url).pathname;

      h.n8nCalls.length = 0;
      const r = await h.call('POST', path, { body: { eventName: 'opportunity.updated', record: { id: 'opp-77', stage: 'MEETING' } } });
      assert.deepEqual(r.body, { handled: true, stage: 'booked', notified: true });
      assert.deepEqual(h.n8nCalls[0].body, {
        phone_number_id: '222222',
        to: '919844444444',
        text: 'Hi Meera, your appointment at Sunrise Clinic is confirmed. Please arrive 10 minutes early.',
      });

      const again = await h.call('POST', path, { body: { eventName: 'opportunity.updated', record: { id: 'opp-77', stage: 'MEETING' } } });
      assert.equal(again.body.reason, 'no_change');
      const unmapped = await h.call('POST', path, { body: { eventName: 'opportunity.updated', record: { id: 'opp-77', stage: 'PROPOSAL' } } });
      assert.equal(unmapped.body.reason, 'unmapped_stage');
      const other = await h.call('POST', path, { body: { eventName: 'person.created', record: { id: 'p' } } });
      assert.equal(other.body.reason, 'ignored_event');
    });

    it('sends the stage message in the customer’s language', async () => {
      const conv = (await inbound(clinic.tenant, 'வணக்கம், ஞாயிறு அன்று டாக்டர் இருக்கிறாரா?', { from: '919855555555', name: 'Kavya' })).body;
      assert.equal(conv.language, 'ta');
      await h.db.query(`UPDATE conversations SET crm_deal_id = 'opp-88', stage = 'qualified' WHERE id = $1`, [conv.conversation_id]);
      const { webhook_url: url } = (await h.call('GET', `/v1/tenants/${clinic.tenant.id}/crm`, { key: clinic.admin_key })).body;

      h.n8nCalls.length = 0;
      const r = await h.call('POST', new URL(url).pathname, { body: { eventName: 'opportunity.updated', record: { id: 'opp-88', stage: 'MEETING' } } });
      assert.equal(r.body.notified, true);
      assert.equal(
        h.n8nCalls[0].body.text,
        'வணக்கம் Kavya, Sunrise Clinic-இல் உங்கள் சந்திப்பு உறுதி செய்யப்பட்டது. தயவுசெய்து 10 நிமிடங்கள் முன்னதாக வாருங்கள்.',
      );
    });

    it('rejects webhooks with a wrong token', async () => {
      const r = await h.call('POST', `/v1/webhooks/crm/${clinic.tenant.id}/wrong-token`, { body: {} });
      assert.equal(r.status, 404);
    });
  });

  describe('web chat channel', () => {
    it('relays playground messages to n8n and serves the transcript', async () => {
      h.n8nCalls.length = 0;
      const send = await h.call('POST', `/v1/tenants/${salon.tenant.id}/chat`, { key: salon.admin_key, body: { session_id: 'sess-abcdef12', text: 'Are you open Monday?' } });
      assert.equal(send.status, 202);
      const relayed = h.n8nCalls[0];
      assert.equal(relayed.path, '/webhook/web-chat');
      assert.equal(relayed.body.source, 'web');

      // n8n then calls back exactly as it does for WhatsApp
      const r = await h.call('POST', '/v1/agent/inbound', { key: service, body: relayed.body });
      assert.equal(r.body.action, 'reply');
      assert.equal(r.body.reply_target, null);
      assert.match(r.body.system_prompt, /website/);
      const out = await h.call('POST', '/v1/agent/outbound', { key: service, body: { conversation_id: r.body.conversation_id, text: 'We are closed on Mondays.' } });
      assert.equal(out.body.send, false);

      const t = await h.call('GET', `/v1/tenants/${salon.tenant.id}/chat/sess-abcdef12`, { key: salon.admin_key });
      assert.deepEqual(t.body.messages.map((m) => [m.sender, m.body]), [
        ['customer', 'Are you open Monday?'],
        ['bot', 'We are closed on Mondays.'],
      ]);
    });

    it('saves a phone number the visitor shares after their contact was created', async () => {
      const shop = (await h.call('POST', '/v1/tenants', { key: BOOTSTRAP, body: { name: 'Web Only Studio', template_id: 'salon' } })).body;
      const r = await h.call('POST', '/v1/agent/inbound', {
        key: service,
        body: { source: 'web', payload: { tenant_id: shop.tenant.id, session_id: 'sess-phone-001', text: 'Hi, I am Ravi', message_id: 'web-phone-1' } },
      });
      const cid = r.body.conversation_id;
      const named = await tool('crm_upsert_contact', cid, { name: 'Ravi' });
      assert.equal(named.body.created, true);
      const phoned = await tool('crm_upsert_contact', cid, { phone: '98765 11111' });
      assert.equal(phoned.body.created, false);
      const { rows } = await h.db.query('SELECT name, phone FROM crm_native_contacts WHERE id = $1', [named.body.contact_id]);
      assert.deepEqual(rows[0], { name: 'Ravi', phone: '919876511111' });
    });
  });

  describe('AI business setup', () => {
    const description =
      'Smile Dental in Koramangala, Bangalore. Dr Mehta does cleaning for 800 rupees and root canals. Open Mon-Sat 10am to 7pm. We speak Kannada too.';

    it('turns a description into a template choice and a valid setup', async () => {
      h.aiCalls.length = 0;
      h.aiReplies.push({
        template_id: 'Clinic',
        business_name: 'Smile Dental',
        assistant_name: 'Maya',
        summary: 'A dental front desk that books check-ups.',
        persona: 'a warm front-desk assistant for a dental clinic',
        goals: ['Answer questions about treatments', 'Book check-ups'],
        terminology: { customer: 'patient', booking: 'appointment', deal: null },
        knowledge: {
          facts: ['Dr Mehta is the dentist'],
          services: [{ name: 'Cleaning', price: '800', duration: null }, { name: 'Root canal', price: null }, { name: '' }],
          hours: 'Mon-Sat 10:00-19:00',
          address: 'Koramangala, Bangalore',
          faqs: [{ q: 'Do you speak Kannada?', a: 'Yes.' }, { q: 'Half', a: null }],
        },
        extra_lead_fields: [
          { key: 'Tooth Problem', label: 'Tooth problem', description: 'What hurts' },
          { key: 'visit_reason', label: 'Duplicate of a clinic field' },
        ],
        extra_guardrails: ['Never diagnose'],
        handoff_triggers: ['severe pain or swelling'],
        booking: { enabled: true, duration_minutes: 45 },
      });
      const r = await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const { draft } = r.body;
      assert.equal(draft.template_id, 'clinic');
      assert.equal(draft.business_name, 'Smile Dental');
      assert.deepEqual(draft.config.knowledge.services, [{ name: 'Cleaning', price: 800 }, { name: 'Root canal' }]);
      assert.deepEqual(draft.config.knowledge.faqs, [{ q: 'Do you speak Kannada?', a: 'Yes.' }]);
      assert.deepEqual(draft.config.terminology, { customer: 'patient', booking: 'appointment' });
      assert.deepEqual(draft.config.extra_lead_fields.map((x) => x.key), ['tooth_problem']);
      assert.deepEqual(draft.config.booking, { enabled: true, duration_minutes: 45 });

      // The request went to Gemini with the key in a header and asked for JSON.
      assert.equal(h.aiCalls[0].url, 'http://gemini.test/v1beta/models/gemini-test:generateContent');
      assert.equal(h.aiCalls[0].headers['x-goog-api-key'], 'test-gemini-key');
      assert.equal(h.aiCalls[0].body.generationConfig.responseMimeType, 'application/json');
      assert.match(h.aiCalls[0].body.systemInstruction.parts[0].text, /- clinic: /);
      assert.equal(h.aiCalls[0].body.contents[0].parts[0].text, description);

      // The draft is accepted as-is at onboarding, and the overrides reach the agent.
      const created = await h.call('POST', '/v1/tenants', {
        key: BOOTSTRAP,
        body: { name: 'Smile Dental', template_id: draft.template_id, wa_phone_number_id: '777777', calendar_id: 'cal-smile', config: draft.config },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const turn = await inbound(created.body.tenant, 'Hi, is cleaning available Saturday?');
      assert.match(turn.body.system_prompt, /You are "Maya", a warm front-desk assistant for a dental clinic for Smile Dental/);
      assert.match(turn.body.system_prompt, /- Book check-ups/);
      assert.match(turn.body.system_prompt, /tooth_problem: Tooth problem/);
      assert.match(turn.body.system_prompt, /severe pain or swelling/);
      assert.match(turn.body.system_prompt, /for 45 minutes/);
      assert.equal(turn.body.booking.duration_minutes, 45);
    });

    it('falls back to the custom template for unknown ids', async () => {
      h.aiReplies.push({ template_id: 'bakery', summary: 'A cake shop.', knowledge: { facts: ['Eggless cakes'] } });
      const r = await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description: 'Home bakery making eggless cakes to order in Pune.' } });
      assert.equal(r.body.draft.template_id, 'custom');
      assert.deepEqual(r.body.draft.config.knowledge.facts, ['Eggless cakes']);
    });

    it('validates input, permission and model failures', async () => {
      assert.equal((await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description: 'short' } })).status, 400);
      assert.equal((await h.call('POST', '/v1/ai/business-draft', { key: salon.admin_key, body: { description } })).status, 403);
      h.aiReplies.push({ status: 500, error: 'internal' });
      const failed = await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description } });
      assert.equal(failed.status, 502);
      assert.equal(failed.body.error.code, 'ai_error');
      h.aiReplies.push({ status: 429, error: 'quota' });
      assert.equal((await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description } })).body.error.code, 'ai_rate_limited');
      h.aiReplies.push('not json at all');
      assert.equal((await h.call('POST', '/v1/ai/business-draft', { key: BOOTSTRAP, body: { description } })).body.error.code, 'ai_bad_answer');
    });
  });

  describe('staff co-pilot', () => {
    let cid;
    before(async () => {
      cid = (await inbound(salon.tenant, 'நாளை மாலை 5 மணிக்கு ஹேர்கட் கிடைக்குமா?', { from: '919700000001', name: 'Priya' })).body.conversation_id;
      await h.call('POST', '/v1/agent/outbound', { key: service, body: { conversation_id: cid, text: 'ஆம், நாளை 5 மணிக்கு இடம் உள்ளது.' } });
    });

    it('briefs staff on the chat and suggests a reply in the customer’s language', async () => {
      h.aiCalls.length = 0;
      h.aiReplies.push({
        summary: 'Priya wants a haircut tomorrow at 5 pm. The bot said a slot is free.',
        customer_wants: 'Haircut tomorrow 5 pm',
        details: [{ label: 'Preferred time', value: 'Tomorrow 5 pm' }],
        mood: 'Happy',
        suggested_reply: 'வணக்கம் பிரியா, நாளை மாலை 5 மணிக்கு உங்கள் முன்பதிவை உறுதி செய்கிறோம்.',
        next_step: 'Confirm the 5 pm slot',
      });
      const r = await h.call('POST', `/v1/conversations/${cid}/assist`, { key: salon.admin_key });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.brief.mood, 'happy');
      assert.equal(r.body.brief.language, 'ta');
      assert.equal(r.body.brief.language_name, 'Tamil');
      const prompt = h.aiCalls[0].body.systemInstruction.parts[0].text;
      assert.match(prompt, /written in Tamil/);
      assert.match(prompt, /Glow Studio/);
      const chat = h.aiCalls[0].body.contents[0].parts[0].text;
      assert.match(chat, /client: நாளை மாலை/);
      assert.match(chat, /assistant: ஆம்/);
      // Read-only: nothing was sent to the customer.
      const { rows } = await h.db.query('SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1', [cid]);
      assert.equal(rows[0].n, 2);
    });

    it('translates a staff message into the customer’s language', async () => {
      h.aiCalls.length = 0;
      h.aiReplies.push({ text: 'உங்கள் முன்பதிவு உறுதி.' });
      const r = await h.call('POST', `/v1/conversations/${cid}/translate`, { key: salon.admin_key, body: { text: 'Your booking is confirmed.' } });
      assert.deepEqual(r.body, { text: 'உங்கள் முன்பதிவு உறுதி.', language: 'ta', language_name: 'Tamil' });
      assert.match(h.aiCalls[0].body.systemInstruction.parts[0].text, /into Tamil/);
      const bad = await h.call('POST', `/v1/conversations/${cid}/translate`, { key: salon.admin_key, body: { text: 'Hi', to: 'fr' } });
      assert.equal(bad.status, 400);
    });

    it('keeps other tenants out', async () => {
      assert.equal((await h.call('POST', `/v1/conversations/${cid}/assist`, { key: clinic.admin_key })).status, 404);
      assert.equal((await h.call('POST', `/v1/conversations/${cid}/translate`, { key: clinic.admin_key, body: { text: 'x' } })).status, 404);
    });
  });

  describe('smart alerts', () => {
    const insights = (cid, body) => h.call('POST', '/v1/agent/insights', { key: service, body: { conversation_id: cid, ...body } });

    it('alerts the owner once when a lead turns hot', async () => {
      const cid = (await inbound(salon.tenant, 'I want bridal makeup for 12 people next month', { from: '919700000002', name: 'Neha' })).body.conversation_id;
      h.n8nCalls.length = 0;
      const warm = await insights(cid, { lead_score: 60 });
      assert.deepEqual(warm.body.alerts, []);
      const hot = await insights(cid, { intent: 'Bridal', lead_score: 90 });
      assert.deepEqual(hot.body.alerts, [{ type: 'hot_lead', owner_alerted: true }]);
      assert.equal(h.n8nCalls.length, 1);
      assert.equal(h.n8nCalls[0].body.to, '919000000001');
      assert.match(h.n8nCalls[0].body.text, /hot lead! Neha \(\+919700000002\) scored 90\/100, interested in bridal/);
      const again = await insights(cid, { lead_score: 95 });
      assert.deepEqual(again.body.alerts, []);
    });

    it('hands an unhappy customer to a person, telling them in their language', async () => {
      const cid = (await inbound(salon.tenant, 'मेरा अपॉइंटमेंट क्यों कैंसल हुआ?', { from: '919700000003', name: 'Amit' })).body.conversation_id;
      const first = await insights(cid, { sentiment: 'negative' });
      assert.deepEqual(first.body.alerts, []);
      h.n8nCalls.length = 0;
      const second = await insights(cid, { sentiment: 'negative' });
      assert.deepEqual(second.body.alerts, [{ type: 'auto_handoff', owner_alerted: true, customer_notified: true }]);
      const [toCustomer, toOwner] = h.n8nCalls.map((c) => c.body);
      assert.equal(toCustomer.to, '919700000003');
      assert.match(toCustomer.text, /Glow Studio टीम/);
      assert.equal(toOwner.to, '919000000001');
      assert.match(toOwner.text, /Amit \(\+919700000003\) seems unhappy/);
      const next = await inbound(salon.tenant, 'hello??', { from: '919700000003' });
      assert.equal(next.body.reason, 'human_mode');
      // Already with a person: no second handoff.
      const third = await insights(cid, { sentiment: 'negative' });
      assert.deepEqual(third.body.alerts, []);
    });
  });

  describe('impact dashboard', () => {
    it('reports what the assistant did, with labelled assumptions', async () => {
      const shop = (
        await h.call('POST', '/v1/tenants', {
          key: BOOTSTRAP,
          body: {
            name: 'Impact Salon',
            template_id: 'salon',
            wa_phone_number_id: '888888',
            config: { knowledge: { services: [{ name: 'Cut', price: 400 }, { name: 'Colour', price: 1600 }, { name: 'Free consult', price: 0 }] } },
          },
        })
      ).body;
      const a = (await inbound(shop.tenant, 'Hi', { from: '919855555555' })).body.conversation_id;
      await h.call('POST', '/v1/agent/outbound', { key: service, body: { conversation_id: a, text: 'Hello!' } });
      const b = (await inbound(shop.tenant, 'வணக்கம்', { from: '919866666666' })).body.conversation_id;
      await h.call('POST', '/v1/agent/outbound', { key: service, body: { conversation_id: b, text: 'வணக்கம்!' } });
      await inbound(shop.tenant, 'still there?', { from: '919855555555' }); // not answered yet
      await tool('crm_update_stage', b, { stage: 'booked' });
      // a was answered after hours (22:30 IST), b in the day (11:00 IST), 30 s and 90 s after the question.
      await h.db.query(
        `UPDATE messages SET created_at = CASE
           WHEN direction = 'in' AND conversation_id = $1 AND body = 'Hi' THEN '2026-11-27T17:00:00Z'::timestamptz
           WHEN direction = 'out' AND conversation_id = $1 THEN '2026-11-27T17:00:30Z'::timestamptz
           WHEN direction = 'in' AND conversation_id = $2 THEN '2026-11-28T05:30:00Z'::timestamptz
           WHEN direction = 'out' AND conversation_id = $2 THEN '2026-11-28T05:31:30Z'::timestamptz
           ELSE created_at END
         WHERE conversation_id IN ($1, $2)`,
        [a, b],
      );
      const s = await h.call('GET', `/v1/tenants/${shop.tenant.id}/stats`, { key: shop.admin_key });
      assert.equal(s.status, 200);
      const { impact } = s.body;
      assert.equal(impact.customer_messages, 3);
      assert.equal(impact.ai_replies, 2);
      assert.equal(impact.after_hours_answered, 1);
      assert.equal(impact.median_reply_seconds, 60);
      assert.equal(impact.staff_minutes_saved, 4);
      assert.equal(impact.bookings, 1);
      assert.equal(impact.avg_service_price, 1000);
      assert.equal(impact.estimated_revenue, 1000);
      assert.deepEqual(impact.languages.sort((x, y) => x.language.localeCompare(y.language)), [
        { language: 'en', n: 1 },
        { language: 'ta', n: 1 },
      ]);
    });
  });

  describe('malformed ids', () => {
    it('answers 404, not 500, for tenant ids that are not uuids', async () => {
      for (const path of ['conversations', 'stats', 'api-keys', 'chat/sess-12345678', 'crm/lookup?phone=9876543210']) {
        const r = await h.call('GET', `/v1/tenants/not-a-uuid/${path}`, { key: BOOTSTRAP });
        assert.equal(r.status, 404, path);
      }
      assert.equal((await h.call('DELETE', '/v1/tenants/not-a-uuid/api-keys/x', { key: BOOTSTRAP })).status, 404);
    });
  });
});
