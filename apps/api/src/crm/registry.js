import { ADAPTER_METHODS, CrmError } from './model.js';
import { createNativeAdapter } from './adapters/native.js';
import { createSalesforceAdapter } from './adapters/salesforce.js';
import { createTwentyAdapter } from './adapters/twenty.js';

/**
 * Provider catalogue. Adding a CRM = one adapter file + one entry here (ARCHITECTURE.md §5.4).
 * `credentialFields` drives the web app's connection form; secret fields are never returned by the API.
 */
export const PROVIDERS = Object.freeze({
  native: {
    label: 'Built-in CRM',
    create: createNativeAdapter,
    credentialFields: [],
  },
  twenty: {
    label: 'Twenty CRM',
    create: createTwentyAdapter,
    credentialFields: [
      { name: 'baseUrl', label: 'Twenty URL', secret: false },
      { name: 'apiKey', label: 'API key', secret: true },
    ],
  },
  salesforce: {
    label: 'Salesforce',
    create: createSalesforceAdapter,
    credentialFields: [
      { name: 'instanceUrl', label: 'Instance URL (https://…my.salesforce.com)', secret: false },
      { name: 'clientId', label: 'Consumer key', secret: false },
      { name: 'clientSecret', label: 'Consumer secret', secret: true },
      { name: 'accessToken', label: 'Access token (instead of key + secret)', secret: true },
    ],
  },
});

export function createAdapter(provider, deps) {
  const entry = PROVIDERS[provider];
  if (!entry) throw new CrmError('invalid_config', `Unknown CRM provider "${provider}". Available: ${Object.keys(PROVIDERS).join(', ')}`);
  const adapter = entry.create(deps);
  const missing = ADAPTER_METHODS.filter((m) => typeof adapter[m] !== 'function');
  if (missing.length) throw new Error(`Adapter ${provider} is missing: ${missing.join(', ')}`);
  return adapter;
}
