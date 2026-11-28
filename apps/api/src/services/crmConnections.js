import { z } from 'zod';
import { CANONICAL_STAGES, DEFAULT_PERMISSIONS, ENTITIES, OPERATIONS } from '../crm/model.js';
import { createAdapter, PROVIDERS } from '../crm/registry.js';
import { createCrmService } from '../crm/service.js';

export const connectionSettingsSchema = z
  .object({
    permissions: z
      .record(z.enum(ENTITIES), z.array(z.enum(OPERATIONS)))
      .default(DEFAULT_PERMISSIONS),
    field_map: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.string().min(1)).default({}),
    stage_map: z.record(z.enum(CANONICAL_STAGES), z.string().min(1)).default({}),
    api_version: z.string().regex(/^v\d+\.\d+$/).optional(),
  })
  .strict();

/**
 * Builds the CRM service for a tenant from its stored connection.
 * Tenants without a connection use the built-in (native) CRM.
 */
export function createCrmConnections({ db, secretBox, fetch = globalThis.fetch }) {
  async function load(tenantId) {
    const { rows } = await db.query('SELECT provider, credentials_enc, settings FROM crm_connections WHERE tenant_id = $1', [tenantId]);
    return rows[0] ?? { provider: 'native', credentials_enc: null, settings: {} };
  }

  function build(tenantId, { provider, credentials, settings }) {
    const adapter = createAdapter(provider, { db, tenantId, credentials, settings, fetch });
    return createCrmService({ adapter, settings });
  }

  return {
    async forTenant(tenantId) {
      const row = await load(tenantId);
      const credentials = row.credentials_enc ? secretBox.open(row.credentials_enc) : {};
      return build(tenantId, { provider: row.provider, credentials, settings: row.settings ?? {} });
    },

    /** Connection details safe to show in the UI: which secret fields are set, never their values. */
    async describe(tenantId) {
      const row = await load(tenantId);
      const credentials = row.credentials_enc ? secretBox.open(row.credentials_enc) : {};
      const fields = PROVIDERS[row.provider]?.credentialFields ?? [];
      return {
        provider: row.provider,
        settings: connectionSettingsSchema.parse(row.settings ?? {}),
        credentials: Object.fromEntries(
          fields.map((f) => [f.name, f.secret ? (credentials[f.name] ? '••••••' : null) : (credentials[f.name] ?? null)]),
        ),
      };
    },

    /**
     * Validates by building the adapter (and optionally testing the connection) before saving.
     * Secret fields left empty keep their stored value, so the UI can save settings without re-entering keys.
     */
    async save(tenantId, { provider, credentials = {}, settings = {} }, { test = true } = {}) {
      const current = await load(tenantId);
      const previous = current.provider === provider && current.credentials_enc ? secretBox.open(current.credentials_enc) : {};
      const merged = { ...previous };
      for (const [k, v] of Object.entries(credentials)) if (v !== null && v !== undefined && v !== '') merged[k] = v;
      const parsedSettings = connectionSettingsSchema.parse(settings);
      const service = build(tenantId, { provider, credentials: merged, settings: parsedSettings });
      const testResult = test ? await service.testConnection() : null;
      await db.query(
        `INSERT INTO crm_connections (tenant_id, provider, credentials_enc, settings) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE SET provider = EXCLUDED.provider, credentials_enc = EXCLUDED.credentials_enc,
           settings = EXCLUDED.settings, updated_at = now()`,
        [tenantId, provider, Object.keys(merged).length ? secretBox.seal(merged) : null, parsedSettings],
      );
      return testResult;
    },
  };
}
