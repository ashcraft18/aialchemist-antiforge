// Issues a platform-wide API key. Usage: npm run create-key -- service "n8n orchestrator"
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { generateApiKey, hashApiKey } from '../security/auth.js';

const [role = 'service', name = 'n8n orchestrator'] = process.argv.slice(2);
if (!['service', 'platform_admin'].includes(role)) {
  console.error('Role must be "service" or "platform_admin". Tenant keys are created through the API.');
  process.exit(1);
}
const config = loadConfig();
const db = createPool(config.DATABASE_URL);
try {
  const key = generateApiKey();
  await db.query('INSERT INTO api_keys (tenant_id, role, name, key_hash, key_prefix) VALUES (NULL, $1, $2, $3, $4)', [
    role,
    name,
    hashApiKey(key),
    key.slice(0, 10),
  ]);
  console.log(`Created ${role} key "${name}". Store it now; it cannot be shown again:\n${key}`);
} finally {
  await db.end();
}
