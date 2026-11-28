import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTwentyAdapter } from '../../src/crm/adapters/twenty.js';
import { normalizePhone } from '../../src/domain/phone.js';
import { mockFetch } from '../fixtures/mockFetch.js';

// Response shapes follow Twenty's REST API: { data: { people | person | createPerson | updatePerson ... } }
const PERSON = {
  id: 'p-1',
  name: { firstName: 'Asha', lastName: 'Rao' },
  phones: { primaryPhoneNumber: '9876543210', primaryPhoneCallingCode: '+91', primaryPhoneCountryCode: 'IN' },
  emails: { primaryEmail: 'asha@example.com', additionalEmails: null },
  budget: '50 lakh',
  createdAt: '2026-11-28T00:00:00Z',
};
const credentials = { baseUrl: 'https://crm.example.com/', apiKey: 'tw-key' };
const phone = normalizePhone('919876543210');

describe('Twenty adapter (contract)', () => {
  it('finds a person by national phone number with a bearer token', async () => {
    const fetch = mockFetch([{ method: 'GET', path: /^\/rest\/people\?filter=/, body: { data: { people: [PERSON] }, totalCount: 1 } }]);
    const contact = await createTwentyAdapter({ credentials, fetch }).findContactByPhone(phone);
    const call = fetch.calls[0];
    assert.equal(call.headers.authorization, 'Bearer tw-key');
    assert.equal(call.url.searchParams.get('filter'), 'phones.primaryPhoneNumber[eq]:"9876543210"');
    assert.deepEqual(contact, { id: 'p-1', name: 'Asha Rao', phone: '919876543210', email: 'asha@example.com', fields: { budget: '50 lakh' } });
  });

  it('returns null when nobody matches', async () => {
    const fetch = mockFetch([{ method: 'GET', path: /^\/rest\/people/, body: { data: { people: [] } } }]);
    assert.equal(await createTwentyAdapter({ credentials, fetch }).findContactByPhone(phone), null);
  });

  it('creates a person with split name, phone parts and custom fields', async () => {
    const fetch = mockFetch([{ method: 'POST', path: /^\/rest\/people$/, body: { data: { createPerson: PERSON } } }]);
    await createTwentyAdapter({ credentials, fetch }).createContact({ name: 'Asha Rao', phone, fields: { budget: '50 lakh' } });
    assert.deepEqual(fetch.calls[0].body, {
      budget: '50 lakh',
      name: { firstName: 'Asha', lastName: 'Rao' },
      phones: { primaryPhoneNumber: '9876543210', primaryPhoneCallingCode: '+91' },
    });
  });

  it('gives nameless WhatsApp leads a placeholder name', async () => {
    const fetch = mockFetch([{ method: 'POST', path: /^\/rest\/people$/, body: { data: { createPerson: PERSON } } }]);
    await createTwentyAdapter({ credentials, fetch }).createContact({ phone });
    assert.deepEqual(fetch.calls[0].body.name, { firstName: 'WhatsApp', lastName: '3210' });
  });

  it('creates and updates opportunities with the provider stage', async () => {
    const opp = { id: 'o-1', name: 'Studio', stage: 'MEETING', pointOfContactId: 'p-1', amount: { amountMicros: 5000000000000, currencyCode: 'INR' } };
    const fetch = mockFetch([
      { method: 'POST', path: /^\/rest\/opportunities$/, body: { data: { createOpportunity: opp } } },
      { method: 'PATCH', path: /^\/rest\/opportunities\/o-1$/, body: { data: { updateOpportunity: { ...opp, stage: 'CUSTOMER' } } } },
    ]);
    const a = createTwentyAdapter({ credentials, fetch });
    const created = await a.createDeal({ title: 'Studio', providerStage: 'MEETING', contactId: 'p-1', amount: 5000000 });
    assert.deepEqual(fetch.calls[0].body, { name: 'Studio', stage: 'MEETING', pointOfContactId: 'p-1', amount: { amountMicros: 5000000000000, currencyCode: 'INR' } });
    assert.deepEqual(created, { id: 'o-1', title: 'Studio', providerStage: 'MEETING', amount: 5000000, contactId: 'p-1' });
    const updated = await a.updateDeal('o-1', { providerStage: 'CUSTOMER' });
    assert.deepEqual(fetch.calls[1].body, { stage: 'CUSTOMER' });
    assert.equal(updated.providerStage, 'CUSTOMER');
  });

  it('falls back to personId for note targets on older Twenty versions', async () => {
    const fetch = mockFetch([
      { method: 'POST', path: /^\/rest\/notes$/, body: { data: { createNote: { id: 'n-1' } } } },
      { method: 'POST', path: /^\/rest\/noteTargets$/, once: true, status: 400, body: { messages: ['Object noteTarget doesn\'t have any "targetPersonId" field.'] } },
      { method: 'POST', path: /^\/rest\/noteTargets$/, body: { data: { createNoteTarget: { id: 'nt-1' } } } },
    ]);
    await createTwentyAdapter({ credentials, fetch }).addNote({ contactId: 'p-1', body: 'x' });
    assert.deepEqual(fetch.calls[2].body, { noteId: 'n-1', personId: 'p-1' });
  });

  it('creates a note and links it through targetPersonId (verified against live Twenty)', async () => {
    const fetch = mockFetch([
      { method: 'POST', path: /^\/rest\/notes$/, body: { data: { createNote: { id: 'n-1' } } } },
      { method: 'POST', path: /^\/rest\/noteTargets$/, body: { data: { createNoteTarget: { id: 'nt-1' } } } },
    ]);
    const note = await createTwentyAdapter({ credentials, fetch }).addNote({ contactId: 'p-1', title: 'Chat', body: 'Wants 520 sq ft' });
    assert.deepEqual(fetch.calls[0].body, { title: 'Chat', bodyV2: { markdown: 'Wants 520 sq ft' } });
    assert.deepEqual(fetch.calls[1].body, { noteId: 'n-1', targetPersonId: 'p-1' });
    assert.deepEqual(note, { id: 'n-1' });
  });

  it('maps provider errors to CrmError codes', async () => {
    const fetch = mockFetch([
      { method: 'GET', path: /^\/rest\/people\?limit=1$/, status: 401, body: { messages: ['Token invalid'] } },
      { method: 'GET', path: /^\/rest\/people\/missing$/, status: 404, body: { message: 'not found' } },
      { method: 'PATCH', path: /^\/rest\/people\/p-1$/, status: 400, body: { messages: ['budget must be a number'] } },
    ]);
    const a = createTwentyAdapter({ credentials, fetch });
    await assert.rejects(a.testConnection(), (e) => e.code === 'auth_failed' && /Token invalid/.test(e.message));
    assert.equal(await a.getContact('missing'), null);
    await assert.rejects(a.updateContact('p-1', { fields: { budget: 'x' } }), (e) => e.code === 'provider_error' && /budget must be a number/.test(e.message));
  });

  it('discovers person/opportunity/note fields (current { data: [...] } and older { data: { objects } } shapes)', async () => {
    const objects = [
      { nameSingular: 'person', labelSingular: 'Person', fields: [{ name: 'budget', label: 'Budget', type: 'TEXT', isCustom: true, isActive: true }] },
      { nameSingular: 'company', labelSingular: 'Company', fields: [] },
    ];
    const expected = { objects: [{ name: 'person', label: 'Person', fields: [{ name: 'budget', label: 'Budget', type: 'TEXT', custom: true }] }] };
    for (const body of [{ data: objects, pageInfo: {}, totalCount: 2 }, { data: { objects } }]) {
      const fetch = mockFetch([{ method: 'GET', path: /^\/rest\/metadata\/objects/, body }]);
      assert.deepEqual(await createTwentyAdapter({ credentials, fetch }).describe(), expected);
    }
  });

  it('parses opportunity webhooks and ignores other events', () => {
    const a = createTwentyAdapter({ credentials, fetch: mockFetch([]) });
    assert.deepEqual(a.parseWebhook({ eventName: 'opportunity.updated', record: { id: 'o-1', stage: 'CUSTOMER' } }), {
      type: 'deal.updated',
      dealId: 'o-1',
      providerStage: 'CUSTOMER',
    });
    assert.equal(a.parseWebhook({ eventName: 'person.updated', record: { id: 'p-1' } }), null);
    assert.equal(a.parseWebhook({}), null);
  });
});
