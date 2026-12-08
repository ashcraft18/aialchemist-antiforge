import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADAPTER_METHODS, CrmError } from '../../src/crm/model.js';
import { createAdapter, PROVIDERS } from '../../src/crm/registry.js';
import { createCrmService } from '../../src/crm/service.js';
import { normalizePhone } from '../../src/domain/phone.js';

/** In-memory adapter that records calls; stands in for any provider. */
function fakeAdapter() {
  const contacts = new Map();
  const deals = new Map();
  const notes = [];
  const calls = [];
  let seq = 0;
  const rec = (name, fn) => async (...args) => {
    calls.push([name, ...args]);
    return fn(...args);
  };
  return {
    provider: 'fake',
    defaultStageMap: { inquiry: 'NEW', qualified: 'QUAL', booked: 'MEET', won: 'WON', lost: 'LOST' },
    contacts,
    deals,
    notes,
    calls,
    testConnection: rec('testConnection', () => ({ ok: true })),
    describe: rec('describe', () => ({ objects: [] })),
    findContactByPhone: rec('findContactByPhone', (p) => [...contacts.values()].find((c) => c.phone === p.e164Digits) ?? null),
    getContact: rec('getContact', (id) => contacts.get(id) ?? null),
    createContact: rec('createContact', ({ name, email, phone, fields }) => {
      const c = { id: `c${++seq}`, name, email, phone: phone?.e164Digits, fields: { ...fields } };
      contacts.set(c.id, c);
      return c;
    }),
    updateContact: rec('updateContact', (id, { name, email, phone: p, fields }) => {
      const c = contacts.get(id);
      Object.assign(c, name ? { name } : {}, email ? { email } : {}, p ? { phone: p.e164Digits } : {});
      Object.assign(c.fields, fields);
      return c;
    }),
    listDealsForContact: rec('listDealsForContact', (cid) => [...deals.values()].filter((d) => d.contactId === cid)),
    createDeal: rec('createDeal', ({ title, providerStage, contactId }) => {
      const d = { id: `d${++seq}`, title, providerStage, contactId };
      deals.set(d.id, d);
      return d;
    }),
    updateDeal: rec('updateDeal', (id, { providerStage }) => Object.assign(deals.get(id), { providerStage })),
    addNote: rec('addNote', (n) => {
      notes.push(n);
      return { id: `n${notes.length}` };
    }),
    parseWebhook: (p) => (p.dealId ? { type: 'deal.updated', dealId: p.dealId, providerStage: p.stage } : null),
  };
}

const phone = normalizePhone('919876543210');

describe('CRM service', () => {
  it('creates then updates a contact, mapping canonical attributes to provider fields', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter, settings: { field_map: { budget: 'budget_c' } } });

    const first = await svc.upsertContact({ phone, name: 'Asha', attributes: { budget: '50L' } });
    assert.equal(first.created, true);
    assert.deepEqual(first.contact.attributes, { budget: '50L' });
    assert.deepEqual(adapter.contacts.get(first.contact.id).fields, { budget_c: '50L' });

    const second = await svc.upsertContact({ phone, email: 'asha@example.com' });
    assert.equal(second.created, false);
    assert.equal(second.contact.id, first.contact.id);
    assert.equal(adapter.contacts.size, 1);
  });

  it('adds a phone to a phoneless contact, but never takes one owned by another contact', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter });
    const web = await svc.upsertContact({ name: 'Ravi' });
    assert.equal(web.contact.phone, null);

    const withPhone = await svc.upsertContact({ contactId: web.contact.id, phone });
    assert.equal(withPhone.created, false);
    assert.equal(adapter.contacts.get(web.contact.id).phone, phone.e164Digits);

    const other = await svc.upsertContact({ name: 'Meera' });
    await svc.upsertContact({ contactId: other.contact.id, phone });
    assert.equal(adapter.contacts.get(other.contact.id).phone, undefined);
  });

  it('keeps unmapped attributes by saving them as a note', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter, settings: { field_map: { budget: 'budget_c' } } });
    const r = await svc.upsertContact({ phone, name: 'Asha', attributes: { budget: '50L', purpose: 'investment', empty: '' } });
    assert.deepEqual(r.unmapped, ['purpose']);
    assert.equal(r.unmappedSavedAsNote, true);
    assert.equal(adapter.notes[0].body, 'purpose: investment');
  });

  it('still returns the saved contact when the follow-up note fails', async () => {
    const adapter = fakeAdapter();
    adapter.addNote = async () => {
      throw new CrmError('provider_error', 'notes are down');
    };
    const svc = createCrmService({ adapter });
    const r = await svc.upsertContact({ phone, name: 'Asha', attributes: { purpose: 'investment' } });
    assert.equal(r.created, true);
    assert.ok(r.contact.id);
    assert.equal(r.unmappedSavedAsNote, false);
    assert.equal(r.noteError, 'notes are down');
  });

  it('enforces the permission matrix before calling the provider', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter, settings: { permissions: { contact: ['read'], deal: ['read'], note: [] } } });
    await assert.rejects(svc.upsertContact({ phone, name: 'X' }), (e) => e instanceof CrmError && e.code === 'permission_denied');
    assert.ok(!adapter.calls.some(([n]) => n === 'createContact'));
    await assert.rejects(svc.setStage({ contactId: 'c1', stage: 'booked' }), /does not allow "create" on deals/);
    await assert.rejects(svc.addNote({ contactId: 'c1', body: 'x' }), /does not allow "create" on notes/);
  });

  it('maps canonical stages both ways, honouring per-connection overrides', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter, settings: { stage_map: { booked: 'Site Visit' } } });
    const { contact } = await svc.upsertContact({ phone, name: 'A' });
    const created = await svc.setStage({ contactId: contact.id, stage: 'qualified', title: 'T' });
    assert.equal(created.created, true);
    assert.equal(created.deal.providerStage, 'QUAL');
    assert.equal(created.deal.stage, 'qualified');
    const moved = await svc.setStage({ contactId: contact.id, dealId: created.deal.id, stage: 'booked' });
    assert.equal(moved.deal.providerStage, 'Site Visit');
    assert.equal(svc.toCanonicalStage('site visit'), 'booked');
    assert.equal(svc.toCanonicalStage('UNKNOWN'), null);
  });

  it('rejects unknown and unmapped stages', async () => {
    const adapter = fakeAdapter();
    delete adapter.defaultStageMap.lost;
    const svc = createCrmService({ adapter });
    await assert.rejects(svc.setStage({ contactId: 'c', stage: 'shipped' }), (e) => e.code === 'invalid_config');
    await assert.rejects(svc.setStage({ contactId: 'c', stage: 'lost' }), (e) => e.code === 'unsupported');
  });

  it('returns grounding context with canonical deals', async () => {
    const adapter = fakeAdapter();
    const svc = createCrmService({ adapter, settings: { field_map: { budget: 'budget_c' } } });
    assert.deepEqual(await svc.getContext({ phone }), { contact: null, deals: [] });
    const { contact } = await svc.upsertContact({ phone, name: 'Asha', attributes: { budget: '50L' } });
    await svc.setStage({ contactId: contact.id, stage: 'booked', title: 'Visit' });
    const ctx = await svc.getContext({ phone });
    assert.equal(ctx.contact.name, 'Asha');
    assert.deepEqual(ctx.contact.attributes, { budget: '50L' });
    assert.equal(ctx.deals[0].stage, 'booked');
  });

  it('translates provider webhooks to canonical events', () => {
    const svc = createCrmService({ adapter: fakeAdapter() });
    assert.deepEqual(svc.parseWebhook({ dealId: 'd9', stage: 'WON' }), { type: 'deal.updated', dealId: 'd9', providerStage: 'WON', stage: 'won' });
    assert.equal(svc.parseWebhook({}), null);
  });
});

describe('CRM registry', () => {
  it('exposes every provider with the full adapter interface', () => {
    const deps = {
      native: { db: { query: async () => ({ rows: [] }) }, tenantId: 't1' },
      twenty: { credentials: { baseUrl: 'https://crm.example.com', apiKey: 'k' } },
    };
    for (const provider of Object.keys(PROVIDERS)) {
      const adapter = createAdapter(provider, deps[provider]);
      for (const m of ADAPTER_METHODS) assert.equal(typeof adapter[m], 'function', `${provider}.${m}`);
    }
  });

  it('rejects unknown providers and incomplete credentials', () => {
    assert.throws(() => createAdapter('hubspot', {}), /Unknown CRM provider "hubspot"/);
    assert.throws(() => createAdapter('twenty', { credentials: { baseUrl: 'crm.example.com' } }), (e) => e.code === 'invalid_config');
  });
});
