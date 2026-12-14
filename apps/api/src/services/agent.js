import crypto from 'node:crypto';
import { z } from 'zod';
import { normalizeInbound } from '../channels/normalize.js';
import { CANONICAL_STAGES, CrmError } from '../crm/model.js';
import { normalizePhone } from '../domain/phone.js';
import { buildSystemPrompt } from '../domain/prompt.js';
import { DEFAULT_LANGUAGE, isLanguage, matchKeyword, resolveLanguage, systemMessage } from '../domain/i18n.js';
import { effectiveTemplate, renderMessage, stageMessage } from '../domain/templates.js';
import { notFound, validate } from '../http/errors.js';

/** Agent tool arguments (what the model fills in). */
export const TOOL_SCHEMAS = {
  crm_get_context: z.object({}).passthrough(),
  crm_upsert_contact: z.object({
    name: z.string().trim().max(120).optional(),
    email: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
    phone: z.string().trim().max(20).optional(),
    attributes: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).optional(),
  }),
  crm_update_stage: z.object({
    stage: z.enum(CANONICAL_STAGES),
    title: z.string().trim().max(200).optional(),
    amount: z.number().nonnegative().optional(),
  }),
  crm_add_note: z.object({
    title: z.string().trim().max(200).optional(),
    body: z.string().trim().min(1).max(4000),
  }),
  handoff_to_human: z.object({ reason: z.string().trim().min(1).max(300) }),
};

export const insightsSchema = z.object({
  conversation_id: z.string().uuid(),
  intent: z.string().trim().max(40).optional(),
  lead_score: z.coerce.number().int().min(0).max(100).optional(),
  sentiment: z.enum(['positive', 'neutral', 'negative']).optional(),
  // Language the customer wrote in, as the insights model saw it. Unknown values ("other", "unknown") are ignored.
  language: z.string().trim().toLowerCase().max(20).optional(),
});

/** Strips formatting the model sometimes adds despite instructions; WhatsApp shows it literally. */
export function cleanReply(text) {
  return String(text ?? '')
    .replace(/\[HANDOFF[^\]]*\]/gi, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4096);
}

/** Lead score at which the owner gets a "hot lead" WhatsApp alert. */
export const HOT_LEAD_SCORE = 80;

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function createAgentService({ db, tenants, templates, crm, messaging, logger, defaultCallingCode = '91', now = () => new Date() }) {
  const audit = (tenantId, actor, action, detail = {}) =>
    db
      .query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, $2, $3, $4)', [tenantId, actor, action, detail])
      .catch((err) => logger.warn({ err: err.message }, 'audit write failed'));

  const setConversation = (id, fields) => {
    const keys = Object.keys(fields);
    const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
    return db.query(`UPDATE conversations SET ${sets} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
  };

  async function loadConversation(conversationId) {
    if (!z.string().uuid().safeParse(conversationId).success) throw notFound('Conversation');
    const { rows } = await db.query(
      `SELECT c.*, row_to_json(t.*) AS tenant FROM conversations c JOIN tenants t ON t.id = c.tenant_id WHERE c.id = $1`,
      [conversationId],
    );
    if (!rows[0]) throw notFound('Conversation');
    const { tenant, ...conversation } = rows[0];
    return { conversation, tenant };
  }

  function replyTarget(tenant, conversation) {
    return conversation.channel === 'whatsapp' ? { phone_number_id: tenant.wa_phone_number_id, to: conversation.customer_id } : null;
  }

  function customerPhone(conversation, override) {
    if (override) return normalizePhone(override, defaultCallingCode);
    return conversation.channel === 'whatsapp' ? normalizePhone(conversation.customer_id, defaultCallingCode) : null;
  }

  async function autoReply(tenant, conversation, text) {
    await messaging.log(conversation.id, 'system', text);
    return {
      action: 'auto_reply',
      conversation_id: conversation.id,
      channel: conversation.channel,
      text,
      reply_target: replyTarget(tenant, conversation),
    };
  }

  /** Makes sure the conversation has a CRM contact, creating one from what we know if needed. */
  async function ensureContact(svc, conversation, tenantId) {
    if (conversation.crm_contact_id) return conversation.crm_contact_id;
    const { contact, created } = await svc.upsertContact({
      phone: customerPhone(conversation),
      name: conversation.customer_name ?? undefined,
    });
    await setConversation(conversation.id, { crm_contact_id: String(contact.id) });
    if (created) await audit(tenantId, 'agent', 'crm.contact.create', { provider: svc.provider, contactId: contact.id });
    conversation.crm_contact_id = String(contact.id);
    return conversation.crm_contact_id;
  }

  const customerLabel = (conversation) =>
    conversation.channel === 'web'
      ? `${conversation.customer_name ?? 'A website visitor'} (web chat)`
      : conversation.customer_name
        ? `${conversation.customer_name} (+${conversation.customer_id})`
        : `+${conversation.customer_id}`;

  /**
   * Proactive alerts after each AI turn:
   * - hot lead: the lead score crosses HOT_LEAD_SCORE, so the owner can call while the customer is keen;
   * - unhappy customer: two negative turns in a row while the bot is answering, so a person takes over
   *   before the customer gives up. The customer is told in their language.
   */
  async function smartAlerts({ conversation, tenant, intent, leadScore, sentiment }) {
    const alerts = [];
    if (leadScore !== undefined && leadScore >= HOT_LEAD_SCORE && (conversation.lead_score ?? 0) < HOT_LEAD_SCORE && conversation.status !== 'opted_out') {
      const interest = intent?.toLowerCase() ?? conversation.last_intent;
      const about = interest ? `, interested in ${interest}` : '';
      const alerted = await messaging.alertOwner(
        tenant,
        `AntiForge: hot lead! ${customerLabel(conversation)} scored ${leadScore}/100${about}. Reply soon while they are keen.`,
      );
      await audit(tenant.id, 'agent', 'alert.hot_lead', { conversationId: conversation.id, leadScore, ownerAlerted: alerted });
      alerts.push({ type: 'hot_lead', owner_alerted: alerted });
    }
    if (sentiment === 'negative' && conversation.sentiment === 'negative' && conversation.status === 'bot') {
      await setConversation(conversation.id, { status: 'human' });
      const lang = conversation.language ?? DEFAULT_LANGUAGE;
      const text = renderMessage(systemMessage('handoff', lang), { business: tenant.name });
      const sent = await messaging.sendToCustomer({ conversation, tenant, text, sender: 'system' });
      const alerted = await messaging.alertOwner(
        tenant,
        `AntiForge: ${customerLabel(conversation)} seems unhappy, so the bot handed the chat to your team. Please reply in the inbox.`,
      );
      await audit(tenant.id, 'agent', 'conversation.auto_handoff', { reason: 'negative_sentiment', ownerAlerted: alerted });
      alerts.push({ type: 'auto_handoff', owner_alerted: alerted, customer_notified: sent.delivered });
    }
    return alerts;
  }

  const tools = {
    async crm_get_context({ svc, conversation }) {
      const ctx = await svc.getContext({ phone: customerPhone(conversation), contactId: conversation.crm_contact_id });
      return { ok: true, contact: ctx.contact, deals: ctx.deals };
    },

    async crm_upsert_contact({ svc, conversation, tenant, args }) {
      const { contact, created, unmapped, unmappedSavedAsNote } = await svc.upsertContact({
        phone: customerPhone(conversation, args.phone),
        contactId: conversation.crm_contact_id,
        name: args.name,
        email: args.email,
        attributes: args.attributes,
      });
      const update = { crm_contact_id: String(contact.id) };
      if (args.name) update.customer_name = args.name;
      await setConversation(conversation.id, update);
      await audit(tenant.id, 'agent', created ? 'crm.contact.create' : 'crm.contact.update', {
        provider: svc.provider,
        contactId: contact.id,
        attributes: Object.keys(args.attributes ?? {}),
      });
      return {
        ok: true,
        created,
        contact_id: contact.id,
        saved_as_note: unmappedSavedAsNote ? unmapped : [],
        message: created ? 'Contact created' : 'Contact updated',
      };
    },

    async crm_update_stage({ svc, conversation, tenant, template, args }) {
      const contactId = await ensureContact(svc, conversation, tenant.id);
      const who = conversation.customer_name || (conversation.channel === 'whatsapp' ? `+${conversation.customer_id}` : 'web visitor');
      const { deal, created } = await svc.setStage({
        contactId,
        dealId: conversation.crm_deal_id,
        stage: args.stage,
        title: args.title || `${template.terminology.deal} - ${who}`,
        amount: args.amount,
      });
      await setConversation(conversation.id, { stage: args.stage, crm_deal_id: String(deal.id) });
      await audit(tenant.id, 'agent', created ? 'crm.deal.create' : 'crm.deal.update', { provider: svc.provider, dealId: deal.id, stage: args.stage });
      return { ok: true, deal_id: deal.id, stage: args.stage, message: `Stage set to ${args.stage}` };
    },

    async crm_add_note({ svc, conversation, tenant, args }) {
      const contactId = await ensureContact(svc, conversation, tenant.id);
      const note = await svc.addNote({ contactId, title: args.title || 'Chat note', body: args.body });
      await audit(tenant.id, 'agent', 'crm.note.create', { provider: svc.provider, noteId: note.id });
      return { ok: true, note_id: note.id, message: 'Note saved' };
    },

    async handoff_to_human({ conversation, tenant, args }) {
      await setConversation(conversation.id, { status: 'human' });
      const who = conversation.customer_name ? `${conversation.customer_name} (+${conversation.customer_id})` : `+${conversation.customer_id}`;
      const alerted = await messaging.alertOwner(tenant, `AntiForge: ${conversation.channel === 'web' ? 'A website visitor' : who} needs a person. Reason: ${args.reason}`);
      await audit(tenant.id, 'agent', 'conversation.handoff', { reason: args.reason, ownerAlerted: alerted });
      return { ok: true, owner_alerted: alerted, message: 'A team member will take over. Tell the customer the team will contact them shortly.' };
    },
  };

  return {
    TOOL_NAMES: Object.keys(tools),

    /** Step 1 of every inbound message (ARCHITECTURE.md §4.1). */
    async inbound({ source, payload }) {
      const msg = normalizeInbound(source, payload);
      if (!msg) return { action: 'skip', reason: 'not_a_message' };
      const tenant = await tenants.findForInbound(msg.tenantLookup);
      if (!tenant) {
        logger.warn({ lookup: msg.tenantLookup.by }, 'inbound message for unknown tenant');
        return { action: 'skip', reason: 'unknown_tenant' };
      }
      if (!msg.text) return { action: 'skip', reason: 'empty_message' };

      // Upsert the conversation and log the message in one statement; a repeated external id means a webhook retry.
      const { rows } = await db.query(
        `WITH c AS (
           INSERT INTO conversations (tenant_id, channel, customer_id, customer_name) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, channel, customer_id) DO UPDATE
             SET last_message_at = now(),
                 customer_name = COALESCE(conversations.customer_name, EXCLUDED.customer_name)
           RETURNING *
         ), m AS (
           INSERT INTO messages (conversation_id, direction, sender, body, external_id)
           SELECT id, 'in', 'customer', $5, $6 FROM c
           ON CONFLICT (external_id) DO NOTHING
           RETURNING id
         )
         SELECT c.*, (SELECT count(*) FROM m)::int AS is_new FROM c`,
        [tenant.id, msg.channel, msg.customerId, msg.customerName, msg.text, msg.externalId],
      );
      const { is_new: isNew, ...conversation } = rows[0];
      if (!isNew) return { action: 'skip', reason: 'duplicate', conversation_id: conversation.id };

      // Remember the customer's language, so automatic messages (and later CRM updates) use it.
      const keyword = matchKeyword(msg.text, conversation.language);
      const language = keyword?.language ?? resolveLanguage(conversation.language, msg.text);
      if (language && language !== conversation.language) {
        await setConversation(conversation.id, { language });
        conversation.language = language;
      }
      const lang = conversation.language ?? DEFAULT_LANGUAGE;
      const say = (key) => renderMessage(systemMessage(key, lang), { business: tenant.name });

      if (keyword?.kind === 'stop') {
        await setConversation(conversation.id, { status: 'opted_out' });
        await audit(tenant.id, 'customer', 'conversation.opt_out', { language: lang });
        return autoReply(tenant, conversation, say('opt_out'));
      }
      if (conversation.status === 'opted_out') {
        if (keyword?.kind !== 'start') return { action: 'skip', reason: 'opted_out', conversation_id: conversation.id };
        await setConversation(conversation.id, { status: 'bot' });
        await audit(tenant.id, 'customer', 'conversation.opt_in', { language: lang });
        return autoReply(tenant, conversation, say('opt_in'));
      }
      if (conversation.status === 'human') {
        if (keyword?.kind !== 'resume') return { action: 'skip', reason: 'human_mode', conversation_id: conversation.id };
        await setConversation(conversation.id, { status: 'bot' }); // baseline compatibility: "resume" re-enables the bot
      }

      const template = templates.get(tenant.template_id);
      let crmContext;
      try {
        const svc = await crm.forTenant(tenant.id);
        crmContext = await svc.getContext({ phone: customerPhone(conversation), contactId: conversation.crm_contact_id });
        const link = {};
        if (crmContext.contact && !conversation.crm_contact_id) link.crm_contact_id = String(crmContext.contact.id);
        if (crmContext.deals[0] && !conversation.crm_deal_id) link.crm_deal_id = String(crmContext.deals[0].id);
        if (Object.keys(link).length) await setConversation(conversation.id, link);
      } catch (err) {
        logger.warn({ err: err.message, tenantId: tenant.id }, 'crm context unavailable');
        crmContext = { error: err instanceof CrmError ? err.code : 'unavailable' };
      }

      const calendarConnected = Boolean(tenant.calendar_id);
      const booking = effectiveTemplate(template, tenant.config).booking;
      return {
        action: 'reply',
        conversation_id: conversation.id,
        tenant_id: tenant.id,
        session_id: `${tenant.id}:${conversation.channel}:${conversation.customer_id}`,
        channel: conversation.channel,
        text: msg.text,
        language: lang,
        // Sent by n8n if the AI agent fails, so it must be ready before the agent runs.
        fallback_text: say('fallback'),
        system_prompt: buildSystemPrompt({
          tenant,
          template,
          now: now(),
          channel: conversation.channel,
          customer: { id: conversation.customer_id, name: conversation.customer_name, language: conversation.language },
          crmContext,
          calendarConnected,
        }),
        booking: {
          enabled: booking.enabled && calendarConnected,
          calendar_id: tenant.calendar_id,
          duration_minutes: booking.duration_minutes,
          timezone: tenant.timezone,
        },
        reply_target: replyTarget(tenant, conversation),
      };
    },

    /** Executes one agent tool. CRM failures are returned as ok=false so the model can carry on. */
    async runTool(name, { conversation_id: conversationId, args = {} }) {
      const tool = tools[name];
      if (!tool) throw notFound(`Tool "${name}"`);
      const parsed = validate(TOOL_SCHEMAS[name], args);
      const { conversation, tenant } = await loadConversation(conversationId);
      const template = effectiveTemplate(templates.get(tenant.template_id), tenant.config);
      try {
        const svc = name === 'handoff_to_human' ? null : await crm.forTenant(tenant.id);
        return await tool({ svc, conversation, tenant, template, args: parsed });
      } catch (err) {
        if (!(err instanceof CrmError)) throw err;
        logger.warn({ tool: name, code: err.code, provider: err.provider, tenantId: tenant.id }, 'agent tool failed');
        await audit(tenant.id, 'agent', `tool.${name}.failed`, { code: err.code });
        return { ok: false, error: err.message };
      }
    },

    /** Logs the agent's reply and tells n8n where to send it. */
    async outbound({ conversation_id: conversationId, text }) {
      const { conversation, tenant } = await loadConversation(conversationId);
      const reply = cleanReply(text);
      if (!reply) return { send: false, reason: 'empty_reply' };
      await messaging.log(conversation.id, 'bot', reply);
      return {
        send: conversation.channel === 'whatsapp',
        channel: conversation.channel,
        text: reply,
        reply_target: replyTarget(tenant, conversation),
      };
    },

    async insights(input) {
      const { conversation_id: id, intent, lead_score: leadScore, sentiment, language } = input;
      const { conversation, tenant } = await loadConversation(id);
      const fields = {};
      if (intent) fields.last_intent = intent.toLowerCase();
      if (leadScore !== undefined) fields.lead_score = leadScore;
      if (sentiment) fields.sentiment = sentiment;
      if (isLanguage(language) && language !== conversation.language) fields.language = language;
      if (Object.keys(fields).length) await setConversation(id, fields);

      const alerts = await smartAlerts({ conversation, tenant, intent, leadScore, sentiment });

      // Push to the CRM only for attributes the tenant mapped to CRM fields (no note spam).
      let syncedToCrm = false;
      if (conversation.crm_contact_id) {
        try {
          const svc = await crm.forTenant(tenant.id);
          const attributes = {};
          if (svc.fieldMap.lead_score && leadScore !== undefined) attributes.lead_score = leadScore;
          if (svc.fieldMap.last_intent && intent) attributes.last_intent = intent;
          if (Object.keys(attributes).length) {
            await svc.upsertContact({ contactId: conversation.crm_contact_id, attributes });
            syncedToCrm = true;
          }
        } catch (err) {
          logger.warn({ err: err.message, tenantId: tenant.id }, 'insight sync to crm failed');
        }
      }
      return { ok: true, synced_to_crm: syncedToCrm, alerts };
    },

    /** CRM → customer loop (ARCHITECTURE.md §4.2). */
    async crmWebhook({ tenantId, token, payload }) {
      if (!z.string().uuid().safeParse(tenantId).success) throw notFound('Webhook');
      const expected = await tenants.webhookToken(tenantId);
      if (!expected || !safeEqual(expected, token)) throw notFound('Webhook');

      const svc = await crm.forTenant(tenantId);
      const event = svc.parseWebhook(payload);
      if (!event) return { handled: false, reason: 'ignored_event' };
      if (!event.stage) return { handled: false, reason: 'unmapped_stage', provider_stage: event.providerStage };

      const { rows } = await db.query('SELECT id FROM conversations WHERE tenant_id = $1 AND crm_deal_id = $2', [tenantId, event.dealId]);
      if (!rows[0]) return { handled: false, reason: 'unknown_deal' };
      const { conversation, tenant } = await loadConversation(rows[0].id);
      if (conversation.stage === event.stage) return { handled: false, reason: 'no_change' };

      await setConversation(conversation.id, { stage: event.stage });
      await audit(tenantId, 'webhook', 'conversation.stage_changed', { from: conversation.stage, to: event.stage, provider: svc.provider });

      const template = effectiveTemplate(templates.get(tenant.template_id), tenant.config);
      const text = stageMessage(template, event.stage, conversation.language);
      if (!text || conversation.status === 'opted_out') return { handled: true, stage: event.stage, notified: false };
      const message = renderMessage(text, {
        business: tenant.name,
        customer_name: conversation.customer_name ?? '',
        customer: template.terminology.customer,
        booking: template.terminology.booking,
      });
      const result = await messaging.sendToCustomer({ conversation, tenant, text: message, sender: 'system' });
      return { handled: true, stage: event.stage, notified: result.delivered, error: result.error };
    },
  };
}
