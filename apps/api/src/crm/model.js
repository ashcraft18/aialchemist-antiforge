/**
 * Canonical CRM model shared by every adapter (ARCHITECTURE.md §5.1).
 *
 * Contact: { id, name, phone, email, fields: { providerField: value } }
 *   (adapters return provider field names in `fields`; the service maps them to canonical attribute keys)
 * Deal:    { id, title, providerStage, amount, contactId }
 * Note:    { id }
 */

export const CANONICAL_STAGES = Object.freeze(['inquiry', 'qualified', 'booked', 'won', 'lost']);

export const ENTITIES = Object.freeze(['contact', 'deal', 'note']);
export const OPERATIONS = Object.freeze(['read', 'create', 'update']);

/** Default agent permissions for a new connection. Delete is never offered to the agent. */
export const DEFAULT_PERMISSIONS = Object.freeze({
  contact: ['read', 'create', 'update'],
  deal: ['read', 'create', 'update'],
  note: ['create'],
});

export const ADAPTER_METHODS = Object.freeze([
  'testConnection',
  'describe',
  'findContactByPhone',
  'getContact',
  'createContact',
  'updateContact',
  'listDealsForContact',
  'createDeal',
  'updateDeal',
  'addNote',
  'parseWebhook',
]);

export class CrmError extends Error {
  /**
   * @param {'permission_denied'|'not_configured'|'invalid_config'|'unsupported'|'not_found'|'auth_failed'|'provider_error'} code
   */
  constructor(code, message, { provider, status, cause } = {}) {
    super(message, { cause });
    this.code = code;
    this.provider = provider;
    this.status = status;
  }
}

export function splitName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

/** fetch wrapper used by HTTP adapters: JSON in/out, provider errors become CrmError. */
export async function requestJson(fetchImpl, provider, url, { method = 'GET', headers = {}, body } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new CrmError('provider_error', `${provider} is unreachable: ${err.message}`, { provider, cause: err });
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text.slice(0, 500) };
    }
  }
  if (!res.ok) {
    const detail = extractErrorMessage(data) ?? res.statusText;
    const code = res.status === 401 || res.status === 403 ? 'auth_failed' : res.status === 404 ? 'not_found' : 'provider_error';
    throw new CrmError(code, `${provider} returned ${res.status}: ${detail}`, { provider, status: res.status });
  }
  return data;
}

function extractErrorMessage(data) {
  if (!data) return null;
  if (Array.isArray(data)) return data.map((e) => e.message ?? e.errorCode).filter(Boolean).join('; ') || null;
  if (typeof data.message === 'string') return data.message;
  if (Array.isArray(data.messages)) return data.messages.join('; ');
  if (data.error_description) return data.error_description;
  if (typeof data.error === 'string') return data.error;
  if (data.error?.message) return data.error.message;
  if (Array.isArray(data.errors)) return data.errors.map((e) => e.message).join('; ');
  return null;
}
