import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSalesforceAdapter, soqlQuote } from '../../src/crm/adapters/salesforce.js';
import { normalizePhone } from '../../src/domain/phone.js';
import { mockFetch } from '../fixtures/mockFetch.js';

// Shapes follow the Salesforce REST API (query → { records }, create → { id, success }, update → 204).
const INSTANCE = 'https://acme.my.salesforce.com';
const API = '/services/data/v60.0';
const CONTACT = { Id: '003A', Name: 'Asha Rao', FirstName: 'Asha', LastName: 'Rao', Email: 'a@x.com', Phone: '+919876543210', Budget__c: '50L' };
const phone = normalizePhone('919876543210');
let n = 0;
const creds = () => ({ instanceUrl: INSTANCE, clientId: `id-${++n}`, clientSecret: 'sec' }); // unique id → fresh token cache

describe('Salesforce adapter (contract)', () => {
  it('escapes SOQL literals', () => {
    assert.equal(soqlQuote("O'Brien\\"), "'O\\'Brien\\\\'");
  });

  it('gets a token with the client-credentials flow and caches it', async () => {
    const fetch = mockFetch([
      { method: 'POST', path: /^\/services\/oauth2\/token$/, once: true, body: { access_token: 'tok-1', instance_url: INSTANCE } },
      { method: 'GET', path: new RegExp(`^${API}/limits$`), body: {} },
    ]);
    const a = createSalesforceAdapter({ credentials: creds(), fetch });
    await a.testConnection();
    await a.testConnection();
    const tokenCall = fetch.calls[0];
    assert.equal(tokenCall.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.match(tokenCall.body, /grant_type=client_credentials/);
    assert.equal(fetch.calls.filter((c) => c.path.includes('oauth2')).length, 1);
    assert.equal(fetch.calls[1].headers.authorization, 'Bearer tok-1');
  });

  it('refreshes the token once on 401', async () => {
    let tokens = 0;
    let limits = 0;
    const fetch = mockFetch([
      { method: 'POST', path: /oauth2\/token/, body: () => ({ access_token: `tok-${++tokens}` }) },
      { method: 'GET', path: /\/limits$/, body: () => ({}), status: undefined },
    ]);
    // first /limits call returns 401, second succeeds
    const wrapped = async (url, init) => {
      if (String(url).endsWith('/limits') && limits++ === 0) return new Response(JSON.stringify([{ message: 'Session expired', errorCode: 'INVALID_SESSION_ID' }]), { status: 401 });
      return fetch(url, init);
    };
    await createSalesforceAdapter({ credentials: creds(), fetch: wrapped }).testConnection();
    assert.equal(tokens, 2);
  });

  it('finds a contact by phone variants and returns mapped fields', async () => {
    const fetch = mockFetch([{ method: 'GET', path: /\/query\?q=/, body: { totalSize: 1, done: true, records: [CONTACT] } }]);
    const a = createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 'static' }, fetch });
    const c = await a.findContactByPhone(phone, { fields: ['Budget__c', 'bad field;--'] });
    const soql = fetch.calls[0].url.searchParams.get('q');
    assert.match(soql, /^SELECT Id, Name, FirstName, LastName, Email, Phone, MobilePhone, Budget__c FROM Contact/);
    assert.match(soql, /Phone IN \('\+919876543210', '919876543210', '9876543210'\)/);
    assert.equal(fetch.calls[0].headers.authorization, 'Bearer static');
    assert.deepEqual(c, { id: '003A', name: 'Asha Rao', phone: '+919876543210', email: 'a@x.com', fields: { Budget__c: '50L' } });
  });

  it('creates a contact (LastName required) and reads it back', async () => {
    const fetch = mockFetch([
      { method: 'POST', path: /\/sobjects\/Contact$/, status: 201, body: { id: '003A', success: true, errors: [] } },
      { method: 'GET', path: /\/query\?q=/, body: { records: [CONTACT] } },
    ]);
    const a = createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 't' }, fetch });
    await a.createContact({ name: 'Asha', phone, fields: { Budget__c: '50L' } });
    assert.deepEqual(fetch.calls[0].body, { Budget__c: '50L', FirstName: '', LastName: 'Asha', Phone: '+919876543210' });
  });

  it('creates an opportunity with CloseDate and ContactId, then updates the stage', async () => {
    const opp = { Id: '006A', Name: 'Studio', StageName: 'Needs Analysis', Amount: null, ContactId: '003A' };
    const fetch = mockFetch([
      { method: 'POST', path: /\/sobjects\/Opportunity$/, status: 201, body: { id: '006A', success: true } },
      { method: 'PATCH', path: /\/sobjects\/Opportunity\/006A$/, status: 204 },
      { method: 'GET', path: /\/query\?q=/, body: { records: [opp] } },
    ]);
    const a = createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 't' }, fetch });
    const d = await a.createDeal({ title: 'Studio', providerStage: 'Needs Analysis', contactId: '003A' });
    const body = fetch.calls[0].body;
    assert.equal(body.StageName, 'Needs Analysis');
    assert.equal(body.ContactId, '003A');
    assert.match(body.CloseDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(d, { id: '006A', title: 'Studio', providerStage: 'Needs Analysis', amount: null, contactId: '003A' });
    await a.updateDeal('006A', { providerStage: 'Closed Won' });
    assert.deepEqual(fetch.calls[2].body, { StageName: 'Closed Won' });
  });

  it('saves notes as completed Tasks linked by WhoId', async () => {
    const fetch = mockFetch([{ method: 'POST', path: /\/sobjects\/Task$/, status: 201, body: { id: '00T1', success: true } }]);
    const a = createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 't' }, fetch });
    assert.deepEqual(await a.addNote({ contactId: '003A', title: 'Chat', body: 'x' }), { id: '00T1' });
    assert.deepEqual(fetch.calls[0].body, { Subject: 'Chat', Description: 'x', WhoId: '003A', Status: 'Completed' });
  });

  it('surfaces Salesforce error arrays', async () => {
    const fetch = mockFetch([
      { method: 'PATCH', path: /\/sobjects\/Contact\/003A$/, status: 400, body: [{ message: 'No such column Budget__c', errorCode: 'INVALID_FIELD' }] },
    ]);
    const a = createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 't' }, fetch });
    await assert.rejects(a.updateContact('003A', { fields: { Budget__c: 1 } }), (e) => e.code === 'provider_error' && /No such column Budget__c/.test(e.message));
  });

  it('describes Contact, Opportunity and Task for field mapping', async () => {
    const fetch = mockFetch([
      { method: 'GET', path: /\/sobjects\/(\w+)\/describe$/, body: (c) => ({ name: c.path.split('/')[5], label: 'L', fields: [{ name: 'Budget__c', label: 'Budget', type: 'string', custom: true, updateable: true }] }) },
    ]);
    const s = await createSalesforceAdapter({ credentials: { instanceUrl: INSTANCE, accessToken: 't' }, fetch }).describe();
    assert.deepEqual(s.objects.map((o) => o.name), ['Contact', 'Opportunity', 'Task']);
    assert.equal(s.objects[0].fields[0].custom, true);
  });
});
