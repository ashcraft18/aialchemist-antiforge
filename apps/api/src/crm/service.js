import { CANONICAL_STAGES, CrmError, DEFAULT_PERMISSIONS } from './model.js';

/**
 * Provider-independent CRM operations (ARCHITECTURE.md §5.3).
 * - checks the connection's permission matrix before every call
 * - maps canonical attribute keys ↔ provider fields (field_map) and canonical ↔ provider stages (stage_map)
 * - keeps unmapped attributes by writing them to a note
 * The adapter only talks to the provider.
 */
export function createCrmService({ adapter, settings = {} }) {
  const permissions = settings.permissions ?? DEFAULT_PERMISSIONS;
  const fieldMap = settings.field_map ?? {}; // canonical key → provider field
  const reverseFieldMap = Object.fromEntries(Object.entries(fieldMap).map(([k, v]) => [v, k]));
  const stageMap = { ...(adapter.defaultStageMap ?? {}), ...(settings.stage_map ?? {}) };
  const reverseStageMap = Object.fromEntries(Object.entries(stageMap).map(([k, v]) => [String(v).toLowerCase(), k]));
  const providerFields = Object.values(fieldMap);

  const allowed = (entity, op) => Boolean(permissions[entity]?.includes(op));
  function check(entity, op) {
    if (!allowed(entity, op)) {
      throw new CrmError('permission_denied', `This CRM connection does not allow "${op}" on ${entity}s`, {
        provider: adapter.provider,
      });
    }
  }

  function toCanonicalContact(contact) {
    if (!contact) return null;
    const attributes = {};
    for (const [field, value] of Object.entries(contact.fields ?? {})) {
      const key = reverseFieldMap[field];
      if (key && value !== null && value !== undefined && value !== '') attributes[key] = value;
    }
    return { id: contact.id, name: contact.name ?? null, phone: contact.phone ?? null, email: contact.email ?? null, attributes };
  }

  function toCanonicalStage(providerStage) {
    if (providerStage === null || providerStage === undefined) return null;
    return reverseStageMap[String(providerStage).toLowerCase()] ?? null;
  }

  function toCanonicalDeal(deal) {
    return {
      id: deal.id,
      title: deal.title,
      stage: toCanonicalStage(deal.providerStage),
      providerStage: deal.providerStage,
      amount: deal.amount ?? null,
      contactId: deal.contactId ?? null,
    };
  }

  function splitAttributes(attributes = {}) {
    const mapped = {};
    const unmapped = {};
    for (const [key, value] of Object.entries(attributes)) {
      if (value === null || value === undefined || value === '') continue;
      if (fieldMap[key]) mapped[fieldMap[key]] = value;
      else unmapped[key] = value;
    }
    return { mapped, unmapped };
  }

  async function findContact({ phone, contactId }) {
    if (contactId) return adapter.getContact(contactId, { fields: providerFields });
    if (phone) return adapter.findContactByPhone(phone, { fields: providerFields });
    return null;
  }

  return {
    provider: adapter.provider,
    capabilities: adapter.capabilities ?? {},
    stageMap,
    fieldMap,
    permissions,
    allowed,
    toCanonicalStage,

    async testConnection() {
      return adapter.testConnection();
    },

    async describe() {
      return adapter.describe();
    },

    /** Contact + deals for grounding the agent. `phone` is a normalizePhone() result. */
    async getContext({ phone, contactId }) {
      check('contact', 'read');
      const contact = await findContact({ phone, contactId });
      if (!contact) return { contact: null, deals: [] };
      const deals = allowed('deal', 'read') ? (await adapter.listDealsForContact(contact.id)).map(toCanonicalDeal) : [];
      return { contact: toCanonicalContact(contact), deals };
    },

    /** Creates or updates the contact. Attributes without a field mapping are saved as a note. */
    async upsertContact({ phone, contactId, name, email, attributes }) {
      check('contact', 'read');
      const { mapped, unmapped } = splitAttributes(attributes);
      const existing = await findContact({ phone, contactId });
      let contact;
      let created = false;
      if (existing) {
        check('contact', 'update');
        const changes = { fields: mapped };
        if (name && name !== existing.name) changes.name = name;
        if (email && email !== existing.email) changes.email = email;
        // A web visitor's contact is often created before they share a phone number: fill it in later,
        // unless that number already belongs to another contact (never move or overwrite a phone).
        if (phone && !existing.phone) {
          const owner = await adapter.findContactByPhone(phone, { fields: providerFields });
          if (!owner || String(owner.id) === String(existing.id)) changes.phone = phone;
        }
        contact =
          changes.name || changes.email || changes.phone || Object.keys(mapped).length ? await adapter.updateContact(existing.id, changes) : existing;
      } else {
        check('contact', 'create');
        contact = await adapter.createContact({ name, email, phone, fields: mapped });
        created = true;
      }
      // The contact is already saved; a failed note must not hide that from the caller
      // (otherwise the conversation never links to the contact and the next call creates a duplicate).
      let unmappedSavedAsNote = false;
      let noteError;
      if (Object.keys(unmapped).length && allowed('note', 'create')) {
        const body = Object.entries(unmapped).map(([k, v]) => `${k}: ${v}`).join('\n');
        try {
          await adapter.addNote({ contactId: contact.id, title: 'Details captured in chat', body });
          unmappedSavedAsNote = true;
        } catch (err) {
          noteError = err.message;
        }
      }
      return { contact: toCanonicalContact(contact), created, unmapped: Object.keys(unmapped), unmappedSavedAsNote, noteError };
    },

    /** Moves the contact's deal to a canonical stage, creating the deal if needed. */
    async setStage({ contactId, dealId, stage, title, amount }) {
      if (!CANONICAL_STAGES.includes(stage)) {
        throw new CrmError('invalid_config', `Unknown stage "${stage}". Use one of: ${CANONICAL_STAGES.join(', ')}`);
      }
      const providerStage = stageMap[stage];
      if (!providerStage) {
        throw new CrmError('unsupported', `No ${adapter.provider} stage is mapped to "${stage}". Add it to the connection's stage_map.`, {
          provider: adapter.provider,
        });
      }
      let deal;
      let created = false;
      if (dealId) {
        check('deal', 'update');
        deal = await adapter.updateDeal(dealId, { providerStage, amount });
      } else {
        check('deal', 'create');
        if (!contactId) throw new CrmError('invalid_config', 'A contact is needed before a deal can be created');
        deal = await adapter.createDeal({ title, providerStage, contactId, amount });
        created = true;
      }
      return { deal: toCanonicalDeal(deal), created };
    },

    async addNote({ contactId, title, body }) {
      check('note', 'create');
      return adapter.addNote({ contactId, title, body });
    },

    /** Provider webhook → { type, dealId, providerStage, stage } or null when irrelevant. */
    parseWebhook(payload) {
      const event = adapter.parseWebhook(payload);
      if (!event) return null;
      return { ...event, stage: toCanonicalStage(event.providerStage) };
    },
  };
}
