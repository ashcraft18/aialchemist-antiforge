import { CrmError, requestJson, splitName } from '../model.js';

/**
 * Salesforce REST API adapter.
 * Objects: Contact (contact), Opportunity (deal), Task (note, linked with WhoId).
 *
 * credentials, one of:
 *   { instanceUrl, clientId, clientSecret }  OAuth 2.0 client-credentials flow (External Client App / Connected App)
 *   { instanceUrl, accessToken }             a token obtained elsewhere, e.g. `sf org display --target-org <alias>`
 * settings.api_version (optional), default v60.0
 *
 * Verified with contract tests (mocked HTTP) only. No live org was available; see README "Salesforce".
 */

const tokenCache = new Map(); // `${instanceUrl}|${clientId}` → { token, expiresAt }

export function soqlQuote(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export function createSalesforceAdapter({ credentials, settings = {}, fetch: fetchImpl = globalThis.fetch }) {
  const instanceUrl = String(credentials?.instanceUrl ?? '').replace(/\/+$/, '');
  const { clientId, clientSecret, accessToken } = credentials ?? {};
  if (!/^https:\/\//.test(instanceUrl) || !(accessToken || (clientId && clientSecret))) {
    throw new CrmError(
      'invalid_config',
      'Salesforce needs credentials.instanceUrl (https) and either accessToken or clientId + clientSecret',
      { provider: 'salesforce' },
    );
  }
  const version = settings.api_version ?? 'v60.0';
  const api = `${instanceUrl}/services/data/${version}`;
  const cacheKey = `${instanceUrl}|${clientId}`;

  async function token(forceRefresh = false) {
    if (accessToken) return accessToken;
    const cached = tokenCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.token;
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret });
    const res = await requestJson(fetchImpl, 'salesforce', `${instanceUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res?.access_token) throw new CrmError('auth_failed', 'Salesforce did not return an access token', { provider: 'salesforce' });
    // Salesforce does not return expires_in for this flow; refresh after 50 minutes or on the first 401.
    tokenCache.set(cacheKey, { token: res.access_token, expiresAt: Date.now() + 50 * 60 * 1000 });
    return res.access_token;
  }

  async function call(method, path, body, retried = false) {
    try {
      return await requestJson(fetchImpl, 'salesforce', `${api}${path}`, {
        method,
        body,
        headers: { authorization: `Bearer ${await token(retried)}` },
      });
    } catch (err) {
      if (!retried && !accessToken && err instanceof CrmError && err.status === 401) return call(method, path, body, true);
      throw err;
    }
  }

  const query = async (soql) => (await call('GET', `/query?q=${encodeURIComponent(soql)}`))?.records ?? [];

  const BASE_FIELDS = ['Id', 'Name', 'FirstName', 'LastName', 'Email', 'Phone', 'MobilePhone'];
  const selectFields = (extra = []) => [...new Set([...BASE_FIELDS, ...extra.filter((f) => /^\w+$/.test(f))])].join(', ');

  function toContact(r, extra = []) {
    if (!r) return null;
    const fields = {};
    for (const f of extra) if (r[f] !== undefined) fields[f] = r[f];
    return { id: r.Id, name: r.Name ?? `${r.FirstName ?? ''} ${r.LastName ?? ''}`.trim(), phone: r.Phone ?? r.MobilePhone ?? null, email: r.Email ?? null, fields };
  }

  const toDeal = (r) => ({ id: r.Id, title: r.Name, providerStage: r.StageName, amount: r.Amount ?? null, contactId: r.ContactId ?? null });

  function contactBody({ name, email, phone, fields = {} }) {
    const body = { ...fields };
    if (name) {
      const { firstName, lastName } = splitName(name);
      body.FirstName = lastName ? firstName : '';
      body.LastName = lastName || firstName; // LastName is required by Salesforce
    }
    if (email) body.Email = email;
    if (phone) body.Phone = phone.e164;
    return body;
  }

  async function getContact(id, { fields = [] } = {}) {
    const rows = await query(`SELECT ${selectFields(fields)} FROM Contact WHERE Id = ${soqlQuote(id)} LIMIT 1`);
    return toContact(rows[0], fields);
  }

  async function getDeal(id) {
    const rows = await query(`SELECT Id, Name, StageName, Amount, ContactId FROM Opportunity WHERE Id = ${soqlQuote(id)} LIMIT 1`);
    if (!rows[0]) throw new CrmError('not_found', 'Opportunity not found', { provider: 'salesforce' });
    return toDeal(rows[0]);
  }

  return {
    provider: 'salesforce',
    capabilities: { webhooks: false, discovery: true, notes: true },
    defaultStageMap: {
      inquiry: 'Prospecting',
      qualified: 'Qualification',
      booked: 'Needs Analysis',
      won: 'Closed Won',
      lost: 'Closed Lost',
    },

    async testConnection() {
      await call('GET', '/limits');
      return { ok: true, detail: `Connected to Salesforce at ${instanceUrl} (${version})` };
    },

    async describe() {
      const objects = [];
      for (const name of ['Contact', 'Opportunity', 'Task']) {
        const d = await call('GET', `/sobjects/${name}/describe`);
        objects.push({
          name: d.name,
          label: d.label,
          fields: (d.fields ?? []).map((f) => ({ name: f.name, label: f.label, type: f.type, custom: Boolean(f.custom), updateable: Boolean(f.updateable) })),
        });
      }
      return { objects };
    },

    async findContactByPhone(phone, { fields = [] } = {}) {
      if (!phone?.e164Digits) return null;
      const variants = [phone.e164, phone.e164Digits, phone.nationalNumber].map(soqlQuote).join(', ');
      const rows = await query(
        `SELECT ${selectFields(fields)} FROM Contact WHERE Phone IN (${variants}) OR MobilePhone IN (${variants}) ORDER BY LastModifiedDate DESC LIMIT 1`,
      );
      return toContact(rows[0], fields);
    },

    getContact,

    async createContact(input) {
      const body = contactBody(input);
      if (!body.LastName) body.LastName = `WhatsApp ${input.phone?.nationalNumber?.slice(-4) ?? 'lead'}`;
      const res = await call('POST', '/sobjects/Contact', body);
      return getContact(res.id, { fields: Object.keys(input.fields ?? {}) });
    },

    async updateContact(id, changes) {
      await call('PATCH', `/sobjects/Contact/${encodeURIComponent(id)}`, contactBody(changes));
      return getContact(id, { fields: Object.keys(changes.fields ?? {}) });
    },

    async listDealsForContact(contactId) {
      const rows = await query(
        `SELECT Id, Name, StageName, Amount, ContactId FROM Opportunity WHERE ContactId = ${soqlQuote(contactId)} ORDER BY LastModifiedDate DESC LIMIT 5`,
      );
      return rows.map(toDeal);
    },

    async createDeal({ title, providerStage, contactId, amount }) {
      const closeDate = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      const body = { Name: title || 'New enquiry', StageName: providerStage, CloseDate: closeDate, ContactId: contactId };
      if (amount != null) body.Amount = amount;
      const res = await call('POST', '/sobjects/Opportunity', body);
      return getDeal(res.id);
    },

    async updateDeal(id, { providerStage, amount }) {
      const body = {};
      if (providerStage) body.StageName = providerStage;
      if (amount != null) body.Amount = amount;
      await call('PATCH', `/sobjects/Opportunity/${encodeURIComponent(id)}`, body);
      return getDeal(id);
    },

    async addNote({ contactId, title, body }) {
      const res = await call('POST', '/sobjects/Task', {
        Subject: (title || 'Note').slice(0, 255),
        Description: body,
        WhoId: contactId,
        Status: 'Completed',
      });
      return { id: res.id };
    },

    // Salesforce pushes changes via Outbound Messages / Change Data Capture, which are not implemented yet.
    parseWebhook() {
      return null;
    },
  };
}
