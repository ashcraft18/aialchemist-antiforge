import { Router } from 'express';
import { z } from 'zod';
import { assertTenantAccess, generateApiKey, hashApiKey, requirePermission } from '../security/auth.js';
import { PROVIDERS } from '../crm/registry.js';
import { connectionSettingsSchema } from '../services/crmConnections.js';
import { tenantInputSchema, tenantUpdateSchema } from '../services/tenants.js';
import { forbidden, validate } from '../http/errors.js';
import { normalizePhone } from '../domain/phone.js';

const keyInput = z.object({
  role: z.enum(['tenant_admin', 'agent']),
  name: z.string().trim().min(1).max(80),
});

const crmInput = z.object({
  provider: z.enum(Object.keys(PROVIDERS)),
  credentials: z.record(z.string(), z.string().max(4000).nullable()).default({}),
  settings: connectionSettingsSchema.default({}),
  test: z.boolean().default(true),
});

async function issueKey(db, { tenantId, role, name }) {
  const key = generateApiKey();
  const { rows } = await db.query(
    `INSERT INTO api_keys (tenant_id, role, name, key_hash, key_prefix) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, tenant_id, role, name, key_prefix, created_at`,
    [tenantId, role, name, hashApiKey(key), key.slice(0, 10)],
  );
  return { ...rows[0], key };
}

export function tenantRoutes({ db, tenantService, crmConnections, templates, config }) {
  const r = Router();

  // Every route below with :id enforces tenant isolation before doing anything else.
  r.param('id', (req, _res, next, id) => {
    try {
      assertTenantAccess(req.principal, id);
      next();
    } catch (err) {
      next(err);
    }
  });

  r.get('/templates', async (_req, res) => {
    res.json({ templates: [...templates.values()] });
  });

  r.get('/crm/providers', async (_req, res) => {
    res.json({
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, credential_fields: p.credentialFields })),
    });
  });

  r.post('/tenants', requirePermission('tenant:create'), async (req, res) => {
    const input = validate(tenantInputSchema, req.body);
    const tenant = await tenantService.create(input);
    // Onboarding hands back a tenant-admin key once; it is not retrievable later.
    const adminKey = await issueKey(db, { tenantId: tenant.id, role: 'tenant_admin', name: 'Created at onboarding' });
    res.status(201).json({ tenant, admin_key: adminKey.key });
  });

  r.get('/tenants', requirePermission('tenant:read'), async (req, res) => {
    res.json({ tenants: await tenantService.list({ tenantId: req.principal.tenantId }) });
  });

  r.get('/tenants/:id', requirePermission('tenant:read'), async (req, res) => {
    res.json({ tenant: await tenantService.get(req.params.id) });
  });

  r.patch('/tenants/:id', requirePermission('tenant:update'), async (req, res) => {
    const patch = validate(tenantUpdateSchema, req.body);
    res.json({ tenant: await tenantService.update(req.params.id, patch) });
  });

  // ---- API keys ----
  r.get('/tenants/:id/api-keys', requirePermission('apikey:manage'), async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, role, name, key_prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE tenant_id = $1 ORDER BY created_at`,
      [req.params.id],
    );
    res.json({ api_keys: rows });
  });

  r.post('/tenants/:id/api-keys', requirePermission('apikey:manage'), async (req, res) => {
    const input = validate(keyInput, req.body);
    await tenantService.get(req.params.id);
    res.status(201).json(await issueKey(db, { tenantId: req.params.id, ...input }));
  });

  r.delete('/tenants/:id/api-keys/:keyId', requirePermission('apikey:manage'), async (req, res) => {
    await db.query('UPDATE api_keys SET revoked_at = now() WHERE id::text = $1 AND tenant_id = $2', [req.params.keyId, req.params.id]);
    res.status(204).end();
  });

  // Platform-wide service key for n8n (role "service": agent endpoints only).
  r.post('/api-keys', requirePermission('platform:manage'), async (req, res) => {
    const input = validate(z.object({ role: z.enum(['service', 'platform_admin']), name: z.string().trim().min(1).max(80) }), req.body);
    if (req.principal.tenantId) throw forbidden('Only platform admins can create platform keys');
    res.status(201).json(await issueKey(db, { tenantId: null, ...input }));
  });

  // ---- CRM connection ----
  r.get('/tenants/:id/crm', requirePermission('crm:read'), async (req, res) => {
    await tenantService.get(req.params.id);
    const connection = await crmConnections.describe(req.params.id);
    const token = await tenantService.webhookToken(req.params.id);
    const base = config.PUBLIC_API_URL ?? `${req.protocol}://${req.get('host')}`;
    res.json({ connection, webhook_url: `${base}/v1/webhooks/crm/${req.params.id}/${token}` });
  });

  r.put('/tenants/:id/crm', requirePermission('crm:configure'), async (req, res) => {
    const input = validate(crmInput, req.body);
    await tenantService.get(req.params.id);
    const test = await crmConnections.save(req.params.id, input, { test: input.test });
    db.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, $2, $3, $4)', [
      req.params.id,
      req.principal.keyId,
      'crm.connection.save',
      { provider: input.provider },
    ]).catch(() => {});
    res.json({ connection: await crmConnections.describe(req.params.id), test });
  });

  r.post('/tenants/:id/crm/test', requirePermission('crm:configure'), async (req, res) => {
    const svc = await crmConnections.forTenant(req.params.id);
    res.json({ result: await svc.testConnection() });
  });

  r.get('/tenants/:id/crm/schema', requirePermission('crm:configure'), async (req, res) => {
    const svc = await crmConnections.forTenant(req.params.id);
    res.json({ provider: svc.provider, schema: await svc.describe() });
  });

  // Staff lookup of a customer in the CRM (inbox side panel).
  r.get('/tenants/:id/crm/lookup', requirePermission('crm:read'), async (req, res) => {
    const { phone, contact_id: contactId } = validate(z.object({ phone: z.string().optional(), contact_id: z.string().optional() }), req.query);
    const svc = await crmConnections.forTenant(req.params.id);
    res.json(await svc.getContext({ phone: normalizePhone(phone, config.DEFAULT_CALLING_CODE), contactId }));
  });

  return r;
}
