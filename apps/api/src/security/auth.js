import crypto from 'node:crypto';
import { forbidden, notFound, unauthorized } from '../http/errors.js';
import { can } from './rbac.js';

export const KEY_PREFIX = 'afk_';

export function generateApiKey() {
  return KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
}

export function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function safeEqualHex(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Express middleware: resolves `req.principal` from the x-api-key header or rejects with 401. */
export function authenticate({ db, bootstrapAdminKey, logger }) {
  const bootstrapHash = hashApiKey(bootstrapAdminKey);
  return async (req, _res, next) => {
    const key = req.get('x-api-key');
    if (!key) return next(unauthorized());
    const hash = hashApiKey(key);

    if (safeEqualHex(hash, bootstrapHash)) {
      req.principal = { keyId: 'bootstrap', role: 'platform_admin', tenantId: null, name: 'bootstrap admin' };
      return next();
    }

    const { rows } = await db.query(
      'SELECT id, role, tenant_id, name FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL',
      [hash],
    );
    if (!rows[0]) return next(unauthorized());
    const row = rows[0];
    req.principal = { keyId: row.id, role: row.role, tenantId: row.tenant_id, name: row.name };
    db.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [row.id]).catch((err) =>
      logger?.warn({ err }, 'could not update api key last_used_at'),
    );
    return next();
  };
}

export function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.principal) return next(unauthorized());
    if (!can(req.principal.role, permission)) {
      return next(forbidden(`Your role (${req.principal.role}) does not have the ${permission} permission`));
    }
    return next();
  };
}

/**
 * Tenant isolation: a tenant-bound principal may only address its own tenant.
 * Other tenants are reported as not found so their existence is not revealed.
 */
export function assertTenantAccess(principal, tenantId) {
  if (principal.tenantId && principal.tenantId !== tenantId) throw notFound('Tenant');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Router param handler for `:id` (tenant id): malformed ids are reported as not found
 * (instead of reaching Postgres as an invalid uuid), then tenant isolation is enforced.
 */
export function tenantIdParam(req, _res, next, id) {
  if (!UUID.test(id)) return next(notFound('Tenant'));
  try {
    assertTenantAccess(req.principal, id);
    return next();
  } catch (err) {
    return next(err);
  }
}
