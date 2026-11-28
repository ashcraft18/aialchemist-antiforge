// Runs the CRM adapter and service against a real CRM and reports each step.
// It creates one test contact, one deal and one note (named "AntiForge live check"); delete them afterwards if you like.
//
//   CRM_PROVIDER=twenty     TWENTY_URL=http://localhost:3000 TWENTY_API_KEY=...                  npm run crm:live-check
//   CRM_PROVIDER=salesforce SF_INSTANCE_URL=https://x.my.salesforce.com SF_ACCESS_TOKEN=...      npm run crm:live-check
//   (or SF_CLIENT_ID + SF_CLIENT_SECRET instead of SF_ACCESS_TOKEN)
// Optional: CRM_FIELD_MAP='{"budget":"budget"}' to also write a mapped custom field.
import { createAdapter } from '../src/crm/registry.js';
import { createCrmService } from '../src/crm/service.js';
import { normalizePhone } from '../src/domain/phone.js';

const provider = process.env.CRM_PROVIDER ?? 'twenty';
const credentials =
  provider === 'twenty'
    ? { baseUrl: process.env.TWENTY_URL, apiKey: process.env.TWENTY_API_KEY }
    : { instanceUrl: process.env.SF_INSTANCE_URL, accessToken: process.env.SF_ACCESS_TOKEN, clientId: process.env.SF_CLIENT_ID, clientSecret: process.env.SF_CLIENT_SECRET };
const fieldMap = process.env.CRM_FIELD_MAP ? JSON.parse(process.env.CRM_FIELD_MAP) : {};

const adapter = createAdapter(provider, { credentials });
const svc = createCrmService({ adapter, settings: { field_map: fieldMap } });
// A random number in a reserved-looking range so repeated runs do not collide.
const phone = normalizePhone(`9199${String(Date.now()).slice(-8)}`);

let failures = 0;
async function step(name, fn) {
  try {
    const result = await fn();
    console.log(`ok    ${name}${result !== undefined ? `  ${JSON.stringify(result).slice(0, 160)}` : ''}`);
    return result;
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}  ${err.code ?? ''} ${err.message}`);
    return undefined;
  }
}
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

console.log(`Live check: ${provider}, test phone +${phone.e164Digits}\n`);
await step('testConnection', () => svc.testConnection());
await step('describe (field discovery)', async () => {
  const s = await svc.describe();
  expect(s.objects.length > 0, 'no objects returned');
  return s.objects.map((o) => `${o.name}:${o.fields.length} fields`);
});
await step('findContactByPhone (unknown number) returns null', async () => {
  expect((await adapter.findContactByPhone(phone)) === null, 'expected null');
});
const created = await step('service.upsertContact creates a contact', async () => {
  const attributes = Object.fromEntries(Object.keys(fieldMap).map((k) => [k, 'test value']));
  const r = await svc.upsertContact({ phone, name: 'AntiForge live check', attributes: { ...attributes, unmapped_detail: 'goes to a note' } });
  expect(r.created, 'expected created=true');
  return { id: r.contact.id, unmappedSavedAsNote: r.unmappedSavedAsNote };
});
if (created) {
  await step('findContactByPhone finds it', async () => {
    const c = await adapter.findContactByPhone(phone);
    expect(c && String(c.id) === String(created.id), `expected ${created.id}, got ${c?.id}`);
    return { id: c.id, name: c.name, phone: c.phone };
  });
  await step('service.upsertContact updates (no duplicate)', async () => {
    const r = await svc.upsertContact({ phone, email: 'live-check@example.com' });
    expect(!r.created && String(r.contact.id) === String(created.id), 'expected update of the same contact');
    return { email: r.contact.email };
  });
  const deal = await step('service.setStage creates a deal at "qualified"', async () => {
    const r = await svc.setStage({ contactId: created.id, stage: 'qualified', title: 'AntiForge live check' });
    expect(r.deal.stage === 'qualified', `stage came back as ${r.deal.providerStage}`);
    return r.deal;
  });
  if (deal) {
    await step('service.setStage moves it to "booked"', async () => {
      const r = await svc.setStage({ contactId: created.id, dealId: deal.id, stage: 'booked' });
      expect(r.deal.stage === 'booked', `stage came back as ${r.deal.providerStage}`);
      return r.deal.providerStage;
    });
  }
  await step('service.getContext returns contact + deal', async () => {
    const ctx = await svc.getContext({ phone });
    expect(ctx.contact && ctx.deals.length > 0, 'missing contact or deals');
    return { contact: ctx.contact.name, deals: ctx.deals.map((d) => d.stage) };
  });
  await step('addNote links a note to the contact', () => svc.addNote({ contactId: created.id, title: 'AntiForge live check', body: 'Created by live-crm-check.js' }));
}

console.log(failures ? `\n${failures} step(s) failed` : '\nAll steps passed');
process.exit(failures ? 1 : 0);
