import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const defaultTemplatesDir = fileURLToPath(new URL('../../../templates/domains', import.meta.url));
const defaultMigrationsDir = fileURLToPath(new URL('../../../db/migrations', import.meta.url));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  // Platform-admin key used to bootstrap the first tenants and keys. Compared by hash.
  BOOTSTRAP_ADMIN_KEY: z.string().min(24, 'BOOTSTRAP_ADMIN_KEY must be at least 24 characters'),
  // 32-byte key (64 hex chars) that encrypts CRM credentials at rest.
  CREDENTIALS_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'CREDENTIALS_KEY must be 64 hex characters (32 bytes)'),
  // n8n base URL and the shared secret its webhooks expect in x-hook-secret.
  N8N_URL: z.string().url().optional(),
  N8N_HOOK_SECRET: z.string().min(16).optional(),
  // Public base URL of this API, used to show CRM webhook URLs to tenants.
  PUBLIC_API_URL: z.string().url().optional(),
  DEFAULT_CALLING_CODE: z.string().regex(/^\d{1,3}$/).default('91'),
  // Optional: enables the API's own AI features (AI business setup, staff co-pilot). Empty = off.
  GEMINI_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com'),
  TEMPLATES_DIR: z.string().default(defaultTemplatesDir),
  MIGRATIONS_DIR: z.string().default(defaultMigrationsDir),
});

/** Parses and validates the environment. Throws one readable error listing every problem. */
export function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return result.data;
}
