import { CANONICAL_STAGES, CrmError } from '../model.js';

/**
 * Built-in CRM stored in AntiForge's own Postgres (tables crm_native_*).
 * For businesses with no CRM, and the dependency-free demo path. Every query is scoped to the tenant.
 */
export function createNativeAdapter({ db, tenantId }) {
  if (!db || !tenantId) throw new CrmError('invalid_config', 'native adapter needs db and tenantId');

  const contactRow = (r) => r && { id: r.id, name: r.name, phone: r.phone, email: r.email, fields: r.fields ?? {} };
  const dealRow = (r) => r && { id: r.id, title: r.title, providerStage: r.stage, amount: r.amount === null ? null : Number(r.amount), contactId: r.contact_id };

  async function one(sql, params, what) {
    const { rows } = await db.query(sql, params);
    if (!rows[0]) throw new CrmError('not_found', `${what} not found`, { provider: 'native' });
    return rows[0];
  }

  return {
    provider: 'native',
    capabilities: { webhooks: false, discovery: true, notes: true },
    defaultStageMap: Object.fromEntries(CANONICAL_STAGES.map((s) => [s, s])),

    async testConnection() {
      await db.query('SELECT 1');
      return { ok: true, detail: 'Built-in CRM is ready' };
    },

    async describe() {
      const { rows } = await db.query(
        `SELECT DISTINCT jsonb_object_keys(fields) AS key FROM crm_native_contacts WHERE tenant_id = $1 ORDER BY 1`,
        [tenantId],
      );
      return {
        objects: [
          {
            name: 'contact',
            label: 'Contact',
            fields: [
              { name: 'name', label: 'Name', type: 'text' },
              { name: 'phone', label: 'Phone', type: 'phone' },
              { name: 'email', label: 'Email', type: 'email' },
              ...rows.map((r) => ({ name: r.key, label: r.key, type: 'custom' })),
            ],
            customFieldsAllowed: true,
          },
          { name: 'deal', label: 'Deal', fields: [{ name: 'title', label: 'Title', type: 'text' }, { name: 'stage', label: 'Stage', type: 'select', options: [...CANONICAL_STAGES] }, { name: 'amount', label: 'Amount', type: 'number' }] },
          { name: 'note', label: 'Note', fields: [{ name: 'title', label: 'Title', type: 'text' }, { name: 'body', label: 'Body', type: 'text' }] },
        ],
      };
    },

    async findContactByPhone(phone) {
      if (!phone?.e164Digits) return null;
      const { rows } = await db.query('SELECT * FROM crm_native_contacts WHERE tenant_id = $1 AND phone = $2', [tenantId, phone.e164Digits]);
      return contactRow(rows[0]) ?? null;
    },

    async getContact(id) {
      const { rows } = await db.query('SELECT * FROM crm_native_contacts WHERE tenant_id = $1 AND id::text = $2', [tenantId, String(id)]);
      return contactRow(rows[0]) ?? null;
    },

    async createContact({ name, email, phone, fields = {} }) {
      const { rows } = await db.query(
        `INSERT INTO crm_native_contacts (tenant_id, name, email, phone, fields) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, phone) DO UPDATE SET
           name = COALESCE(EXCLUDED.name, crm_native_contacts.name),
           email = COALESCE(EXCLUDED.email, crm_native_contacts.email),
           fields = crm_native_contacts.fields || EXCLUDED.fields, updated_at = now()
         RETURNING *`,
        [tenantId, name ?? null, email ?? null, phone?.e164Digits ?? null, fields],
      );
      return contactRow(rows[0]);
    },

    async updateContact(id, { name, email, phone, fields = {} }) {
      const row = await one(
        `UPDATE crm_native_contacts SET name = COALESCE($3, name), email = COALESCE($4, email),
           phone = COALESCE(phone, $6), fields = fields || $5, updated_at = now()
         WHERE tenant_id = $1 AND id::text = $2 RETURNING *`,
        [tenantId, String(id), name ?? null, email ?? null, fields, phone?.e164Digits ?? null],
        'Contact',
      );
      return contactRow(row);
    },

    async listDealsForContact(contactId) {
      const { rows } = await db.query(
        `SELECT * FROM crm_native_deals WHERE tenant_id = $1 AND contact_id::text = $2 ORDER BY updated_at DESC LIMIT 5`,
        [tenantId, String(contactId)],
      );
      return rows.map(dealRow);
    },

    async createDeal({ title, providerStage, contactId, amount }) {
      const { rows } = await db.query(
        `INSERT INTO crm_native_deals (tenant_id, contact_id, title, stage, amount) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [tenantId, contactId, title || 'New enquiry', providerStage, amount ?? null],
      );
      return dealRow(rows[0]);
    },

    async updateDeal(id, { providerStage, amount }) {
      const row = await one(
        `UPDATE crm_native_deals SET stage = COALESCE($3, stage), amount = COALESCE($4, amount), updated_at = now()
         WHERE tenant_id = $1 AND id::text = $2 RETURNING *`,
        [tenantId, String(id), providerStage ?? null, amount ?? null],
        'Deal',
      );
      return dealRow(row);
    },

    async addNote({ contactId, title, body }) {
      const { rows } = await db.query(
        `INSERT INTO crm_native_notes (tenant_id, contact_id, title, body) VALUES ($1, $2, $3, $4) RETURNING id`,
        [tenantId, contactId ?? null, title || 'Note', body],
      );
      return { id: rows[0].id };
    },

    // Stage changes in the built-in CRM happen through AntiForge itself, so there is no external webhook.
    parseWebhook() {
      return null;
    },
  };
}
