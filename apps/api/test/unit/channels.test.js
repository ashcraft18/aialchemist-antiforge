import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeInbound } from '../../src/channels/normalize.js';
import { normalizePhone } from '../../src/domain/phone.js';

const wa = (message, extra = {}) => ({
  messaging_product: 'whatsapp',
  metadata: { display_phone_number: '15550001111', phone_number_id: '1421453067714035' },
  contacts: [{ profile: { name: 'Asha' }, wa_id: '919876543210' }],
  messages: [{ from: '919876543210', id: 'wamid.1', timestamp: '1732800000', ...message }],
  ...extra,
});

describe('normalizeInbound (whatsapp)', () => {
  it('normalises a text message from the n8n trigger item', () => {
    const m = normalizeInbound('whatsapp', wa({ type: 'text', text: { body: '  Hi, price? ' } }));
    assert.deepEqual(m, {
      channel: 'whatsapp',
      tenantLookup: { by: 'wa_phone_number_id', value: '1421453067714035' },
      customerId: '919876543210',
      customerName: 'Asha',
      text: 'Hi, price?',
      externalId: 'wamid.1',
      messageType: 'text',
    });
  });

  it('accepts the raw Meta webhook envelope', () => {
    const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ value: wa({ type: 'text', text: { body: 'hello' } }) }] }] };
    assert.equal(normalizeInbound('whatsapp', body).text, 'hello');
  });

  it('ignores delivery/read status events', () => {
    const status = { metadata: { phone_number_id: '1' }, statuses: [{ id: 'x', status: 'read' }] };
    assert.equal(normalizeInbound('whatsapp', status), null);
  });

  it('turns button and list replies into text', () => {
    assert.equal(normalizeInbound('whatsapp', wa({ type: 'button', button: { text: 'Book visit' } })).text, 'Book visit');
    assert.equal(
      normalizeInbound('whatsapp', wa({ type: 'interactive', interactive: { list_reply: { title: 'Studio 520' } } })).text,
      'Studio 520',
    );
  });

  it('describes media instead of dropping it (baseline defect L6)', () => {
    assert.equal(normalizeInbound('whatsapp', wa({ type: 'audio', audio: { id: 'a' } })).text, '[customer sent a voice note]');
    assert.equal(
      normalizeInbound('whatsapp', wa({ type: 'image', image: { caption: 'this one?' } })).text,
      '[customer sent an image with the caption: this one?]',
    );
  });
});

describe('normalizeInbound (web)', () => {
  it('normalises a web chat message', () => {
    const m = normalizeInbound('web', { tenant_id: 't1', session_id: 'sess-12345', text: ' hi ', name: 'Ravi', message_id: 'm1' });
    assert.equal(m.channel, 'web');
    assert.deepEqual(m.tenantLookup, { by: 'tenant_id', value: 't1' });
    assert.equal(m.externalId, 'web:m1');
    assert.equal(m.text, 'hi');
  });

  it('rejects incomplete payloads and unknown sources', () => {
    assert.equal(normalizeInbound('web', { session_id: 'x', text: 'hi' }), null);
    assert.equal(normalizeInbound('telegram', {}), null);
  });
});

describe('normalizePhone', () => {
  it('handles WhatsApp E.164 digits', () => {
    assert.deepEqual(normalizePhone('919876543210'), {
      e164Digits: '919876543210',
      e164: '+919876543210',
      callingCode: '91',
      nationalNumber: '9876543210',
    });
  });

  it('handles human formats', () => {
    assert.equal(normalizePhone('+91 98765-43210').e164Digits, '919876543210');
    assert.equal(normalizePhone('09876543210').e164Digits, '919876543210');
    assert.equal(normalizePhone('9876543210').e164Digits, '919876543210');
    assert.equal(normalizePhone('0014155550123').callingCode, '1');
  });

  it('rejects garbage', () => {
    assert.equal(normalizePhone(''), null);
    assert.equal(normalizePhone('abc'), null);
    assert.equal(normalizePhone('123'), null);
    assert.equal(normalizePhone(null), null);
  });
});
