import { CrmError, requestJson, splitName } from '../model.js';

/**
 * Twenty CRM (https://twenty.com), the proposal's default provider. REST API with an API key.
 * Objects: people (contact), opportunities (deal), notes + noteTargets (note).
 * Field shapes follow Twenty's current REST API; check them against your instance's API playground
 * (Settings → APIs & Webhooks) if you run an older version.
 *
 * credentials: { baseUrl, apiKey }
 */
export function createTwentyAdapter({ credentials, fetch: fetchImpl = globalThis.fetch }) {
  const baseUrl = String(credentials?.baseUrl ?? '').replace(/\/+$/, '');
  const apiKey = credentials?.apiKey;
  if (!/^https?:\/\//.test(baseUrl) || !apiKey) {
    throw new CrmError('invalid_config', 'Twenty needs credentials.baseUrl (http/https) and credentials.apiKey', { provider: 'twenty' });
  }

  const call = (method, path, body) =>
    requestJson(fetchImpl, 'twenty', `${baseUrl}${path}`, { method, body, headers: { authorization: `Bearer ${apiKey}` } });

  /** Twenty wraps results as { data: { <operation or object name>: ... } }. */
  const unwrap = (res, ...keys) => {
    for (const k of keys) if (res?.data?.[k] !== undefined) return res.data[k];
    throw new CrmError('provider_error', `Unexpected Twenty response (expected data.${keys.join(' or data.')})`, { provider: 'twenty' });
  };

  const BASE_PERSON_FIELDS = new Set(['id', 'name', 'phones', 'emails', 'createdAt', 'updatedAt', 'deletedAt', 'position', 'createdBy']);

  function toContact(p) {
    if (!p) return null;
    const first = p.name?.firstName ?? '';
    const last = p.name?.lastName ?? '';
    const phone = p.phones?.primaryPhoneNumber
      ? `${(p.phones.primaryPhoneCallingCode ?? '').replace('+', '')}${p.phones.primaryPhoneNumber}`
      : null;
    const fields = {};
    for (const [k, v] of Object.entries(p)) if (!BASE_PERSON_FIELDS.has(k) && (typeof v !== 'object' || v === null)) fields[k] = v;
    return { id: p.id, name: `${first} ${last}`.trim() || null, phone, email: p.emails?.primaryEmail || null, fields };
  }

  const toDeal = (o) => ({
    id: o.id,
    title: o.name,
    providerStage: o.stage,
    amount: o.amount?.amountMicros != null ? Number(o.amount.amountMicros) / 1e6 : null,
    contactId: o.pointOfContactId ?? null,
  });

  function personBody({ name, email, phone, fields = {} }) {
    const body = { ...fields };
    if (name) body.name = splitName(name);
    if (email) body.emails = { primaryEmail: email };
    if (phone) {
      body.phones = {
        primaryPhoneNumber: phone.nationalNumber,
        primaryPhoneCallingCode: `+${phone.callingCode}`,
      };
    }
    return body;
  }

  return {
    provider: 'twenty',
    capabilities: { webhooks: true, discovery: true, notes: true },
    defaultStageMap: { inquiry: 'NEW', qualified: 'SCREENING', booked: 'MEETING', won: 'CUSTOMER', lost: 'LOST' },

    async testConnection() {
      await call('GET', '/rest/people?limit=1');
      return { ok: true, detail: `Connected to Twenty at ${baseUrl}` };
    },

    async describe() {
      const res = await call('GET', '/rest/metadata/objects?limit=200');
      // Current Twenty returns { data: [objects] }; older versions returned { data: { objects } }.
      const objects = Array.isArray(res?.data) ? res.data : (res?.data?.objects ?? res?.objects ?? []);
      const wanted = new Set(['person', 'opportunity', 'note']);
      return {
        objects: objects
          .filter((o) => wanted.has(o.nameSingular))
          .map((o) => ({
            name: o.nameSingular,
            label: o.labelSingular,
            fields: (o.fields ?? []).filter((f) => f.isActive !== false).map((f) => ({ name: f.name, label: f.label, type: f.type, custom: Boolean(f.isCustom) })),
          })),
      };
    },

    async findContactByPhone(phone) {
      if (!phone?.nationalNumber) return null;
      const filter = encodeURIComponent(`phones.primaryPhoneNumber[eq]:"${phone.nationalNumber}"`);
      const people = unwrap(await call('GET', `/rest/people?filter=${filter}&limit=1`), 'people');
      return toContact(people[0]) ?? null;
    },

    async getContact(id) {
      try {
        return toContact(unwrap(await call('GET', `/rest/people/${encodeURIComponent(id)}`), 'person'));
      } catch (err) {
        if (err instanceof CrmError && err.code === 'not_found') return null;
        throw err;
      }
    },

    async createContact(input) {
      const body = personBody(input);
      if (!body.name) body.name = { firstName: 'WhatsApp', lastName: input.phone?.nationalNumber?.slice(-4) ?? 'lead' };
      return toContact(unwrap(await call('POST', '/rest/people', body), 'createPerson'));
    },

    async updateContact(id, changes) {
      return toContact(unwrap(await call('PATCH', `/rest/people/${encodeURIComponent(id)}`, personBody(changes)), 'updatePerson'));
    },

    async listDealsForContact(contactId) {
      const filter = encodeURIComponent(`pointOfContactId[eq]:"${contactId}"`);
      const res = await call('GET', `/rest/opportunities?filter=${filter}&orderBy=updatedAt[DescNullsLast]&limit=5`);
      return unwrap(res, 'opportunities').map(toDeal);
    },

    async createDeal({ title, providerStage, contactId, amount }) {
      const body = { name: title || 'New enquiry', stage: providerStage, pointOfContactId: contactId };
      if (amount != null) body.amount = { amountMicros: Math.round(amount * 1e6), currencyCode: 'INR' };
      return toDeal(unwrap(await call('POST', '/rest/opportunities', body), 'createOpportunity'));
    },

    async updateDeal(id, { providerStage, amount }) {
      const body = {};
      if (providerStage) body.stage = providerStage;
      if (amount != null) body.amount = { amountMicros: Math.round(amount * 1e6), currencyCode: 'INR' };
      return toDeal(unwrap(await call('PATCH', `/rest/opportunities/${encodeURIComponent(id)}`, body), 'updateOpportunity'));
    },

    async addNote({ contactId, title, body }) {
      const note = unwrap(await call('POST', '/rest/notes', { title: title || 'Note', bodyV2: { markdown: body } }), 'createNote');
      if (contactId) {
        // Current Twenty links notes through the polymorphic "targetPerson" relation; older versions used "personId".
        try {
          await call('POST', '/rest/noteTargets', { noteId: note.id, targetPersonId: contactId });
        } catch (err) {
          if (!(err instanceof CrmError) || err.status !== 400 || !/targetPersonId/.test(err.message)) throw err;
          await call('POST', '/rest/noteTargets', { noteId: note.id, personId: contactId });
        }
      }
      return { id: note.id };
    },

    /**
     * Twenty webhook body: { eventName: "opportunity.updated", record: { id, stage, ... }, ... }.
     * Only opportunity create/update events matter here.
     */
    parseWebhook(payload) {
      const eventName = payload?.eventName ?? payload?.event ?? '';
      const record = payload?.record ?? payload?.data?.record ?? payload?.data;
      if (!/^opportunity\.(updated|created)$/.test(eventName) || !record?.id) return null;
      return { type: 'deal.updated', dealId: String(record.id), providerStage: record.stage ?? null };
    },
  };
}
