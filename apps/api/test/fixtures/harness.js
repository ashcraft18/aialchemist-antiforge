import { fileURLToPath } from 'node:url';
import { createApp } from '../../src/app.js';
import { createPool, migrate } from '../../src/db.js';
import { loadTemplates, syncTemplates } from '../../src/domain/templates.js';
import { createLogger } from '../../src/logger.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const BOOTSTRAP = 'test-bootstrap-admin-key-0123456789';

const root = (p) => fileURLToPath(new URL(`../../../../${p}`, import.meta.url));

/**
 * Boots the real app against a real, freshly reset Postgres.
 * `fetch` is shared by CRM adapters and the n8n client; n8n calls are recorded in `n8nCalls`.
 */
export async function startHarness({ crmFetch } = {}) {
  const db = createPool(TEST_DATABASE_URL);
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS n8n CASCADE; CREATE SCHEMA public;');
  await migrate(db, root('db/migrations'));
  const templates = await loadTemplates(root('templates/domains'));
  await syncTemplates(db, templates);

  const n8nCalls = [];
  const fetch = async (url, init) => {
    if (String(url).startsWith('http://n8n.test/')) {
      n8nCalls.push({ path: new URL(url).pathname, headers: init.headers, body: JSON.parse(init.body) });
      return new Response('{}', { status: 200 });
    }
    if (crmFetch) return crmFetch(url, init);
    throw new Error(`Unexpected outbound request in test: ${url}`);
  };

  const config = {
    BOOTSTRAP_ADMIN_KEY: BOOTSTRAP,
    CREDENTIALS_KEY: 'c'.repeat(64),
    N8N_URL: 'http://n8n.test',
    N8N_HOOK_SECRET: 'hook-secret-0123456789',
    PUBLIC_API_URL: 'https://api.example.com',
    DEFAULT_CALLING_CODE: '91',
  };
  const logger = createLogger({ level: 'silent' });
  const app = createApp({ db, templates, config, logger, fetch, now: () => new Date('2026-11-28T09:30:00Z') });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { key, body } = {}) {
    const res = await globalThis.fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  return {
    db,
    n8nCalls,
    call,
    async stop() {
      await new Promise((r) => server.close(r));
      await db.end();
    },
  };
}

export function waMessage({ phoneNumberId, from = '919876543210', name = 'Asha', text, id }) {
  return {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '15550001111', phone_number_id: phoneNumberId },
    contacts: [{ profile: { name }, wa_id: from }],
    messages: [{ from, id, timestamp: '1732800000', type: 'text', text: { body: text } }],
  };
}
