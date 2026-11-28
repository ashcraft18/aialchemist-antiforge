import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { createLogger } from '../../src/logger.js';
import { assertTenantAccess, generateApiKey, hashApiKey } from '../../src/security/auth.js';
import { can, ROLE_PERMISSIONS } from '../../src/security/rbac.js';
import { createSecretBox } from '../../src/security/secretBox.js';

const KEY = 'a'.repeat(64);

describe('secretBox', () => {
  it('round-trips and produces different ciphertext each time', () => {
    const box = createSecretBox(KEY);
    const a = box.seal({ apiKey: 'secret-1' });
    const b = box.seal({ apiKey: 'secret-1' });
    assert.notEqual(a, b);
    assert.doesNotMatch(a, /secret-1/);
    assert.deepEqual(box.open(a), { apiKey: 'secret-1' });
  });

  it('rejects tampering and wrong keys', () => {
    const box = createSecretBox(KEY);
    const sealed = box.seal({ x: 1 });
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    assert.throws(() => box.open(parts.join('.')));
    assert.throws(() => createSecretBox('b'.repeat(64)).open(sealed));
    assert.throws(() => createSecretBox('abc'));
  });
});

describe('rbac', () => {
  it('grants platform admins everything', () => {
    assert.ok(can('platform_admin', 'tenant:create'));
    assert.ok(can('platform_admin', 'anything:at_all'));
  });

  it('limits tenant roles', () => {
    assert.ok(can('tenant_admin', 'crm:configure'));
    assert.ok(!can('tenant_admin', 'tenant:create'));
    assert.ok(can('agent', 'conversation:write'));
    assert.ok(!can('agent', 'crm:configure'));
    assert.ok(!can('agent', 'apikey:manage'));
  });

  it('limits the n8n service key to agent endpoints', () => {
    assert.deepEqual(ROLE_PERMISSIONS.service, ['agent:invoke']);
    assert.ok(!can('service', 'conversation:read'));
    assert.ok(!can('unknown_role', 'agent:invoke'));
  });
});

describe('api keys and tenant isolation', () => {
  it('generates prefixed random keys and stable hashes', () => {
    const k = generateApiKey();
    assert.match(k, /^afk_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(k, generateApiKey());
    assert.equal(hashApiKey(k), hashApiKey(k));
    assert.equal(hashApiKey(k).length, 64);
  });

  it('hides other tenants as not found', () => {
    assert.doesNotThrow(() => assertTenantAccess({ tenantId: null }, 't2'));
    assert.doesNotThrow(() => assertTenantAccess({ tenantId: 't1' }, 't1'));
    assert.throws(() => assertTenantAccess({ tenantId: 't1' }, 't2'), (e) => e.status === 404);
  });
});

describe('config', () => {
  const valid = { DATABASE_URL: 'postgres://x', BOOTSTRAP_ADMIN_KEY: 'x'.repeat(32), CREDENTIALS_KEY: KEY };
  it('accepts a valid environment with defaults', () => {
    const c = loadConfig(valid);
    assert.equal(c.PORT, 4000);
    assert.equal(c.DEFAULT_CALLING_CODE, '91');
  });
  it('lists every problem at once', () => {
    assert.throws(() => loadConfig({ BOOTSTRAP_ADMIN_KEY: 'short', CREDENTIALS_KEY: 'nope' }), (e) => {
      assert.match(e.message, /DATABASE_URL/);
      assert.match(e.message, /BOOTSTRAP_ADMIN_KEY/);
      assert.match(e.message, /CREDENTIALS_KEY/);
      return true;
    });
  });
});

describe('logger', () => {
  it('redacts secrets', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += chunk; cb(); } });
    const logger = createLogger({ level: 'info', destination: sink });
    logger.info({ req: { headers: { 'x-api-key': 'afk_secret', authorization: 'Bearer t' } }, creds: { apiKey: 'k1', password: 'p' } }, 'x');
    assert.doesNotMatch(out, /afk_secret|Bearer t|k1|"p"/);
    assert.match(out, /\[redacted\]/);
  });
});
