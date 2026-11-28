/**
 * Converts channel payloads into one inbound message envelope:
 * { channel, tenantLookup: { by, value }, customerId, customerName, text, externalId, messageType }
 * Returns null for events that are not customer messages (delivery and read receipts).
 *
 * Replaces the baseline "Filter" node, which silently dropped every non-text message (CODEBASE_ANALYSIS L6).
 */

const MEDIA_LABELS = {
  audio: 'a voice note',
  voice: 'a voice note',
  image: 'an image',
  video: 'a video',
  document: 'a document',
  sticker: 'a sticker',
  location: 'a location',
  contacts: 'a contact card',
};

/** Accepts the n8n WhatsApp Trigger item (the `value` object) or the raw Meta webhook body. */
function unwrapWhatsApp(payload) {
  if (payload?.entry?.[0]?.changes?.[0]?.value) return payload.entry[0].changes[0].value;
  return payload;
}

function whatsAppText(msg) {
  switch (msg.type) {
    case 'text':
      return msg.text?.body ?? '';
    case 'button':
      return msg.button?.text ?? '';
    case 'interactive':
      return msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? '';
    case 'location': {
      const l = msg.location ?? {};
      return `[customer shared a location${l.name ? `: ${l.name}` : ''}${l.address ? `, ${l.address}` : ''}]`;
    }
    default: {
      const caption = msg[msg.type]?.caption;
      const label = MEDIA_LABELS[msg.type] ?? `a ${msg.type} message`;
      return `[customer sent ${label}${caption ? ` with the caption: ${caption}` : ''}]`;
    }
  }
}

export function normalizeWhatsApp(payload) {
  const value = unwrapWhatsApp(payload);
  const msg = value?.messages?.[0];
  if (!msg) return null; // status updates (sent / delivered / read)
  const phoneNumberId = value?.metadata?.phone_number_id;
  if (!phoneNumberId || !msg.from || !msg.id) return null;
  const contact = value.contacts?.find((c) => c.wa_id === msg.from) ?? value.contacts?.[0];
  return {
    channel: 'whatsapp',
    tenantLookup: { by: 'wa_phone_number_id', value: String(phoneNumberId) },
    customerId: String(msg.from),
    customerName: contact?.profile?.name?.trim() || null,
    text: whatsAppText(msg).trim(),
    externalId: String(msg.id),
    messageType: msg.type ?? 'text',
  };
}

export function normalizeWeb(payload) {
  const b = payload ?? {};
  if (!b.tenant_id || !b.session_id || typeof b.text !== 'string') return null;
  return {
    channel: 'web',
    tenantLookup: { by: 'tenant_id', value: String(b.tenant_id) },
    customerId: String(b.session_id),
    customerName: typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 80) : null,
    text: b.text.trim().slice(0, 4000),
    externalId: b.message_id ? `web:${b.message_id}` : null,
    messageType: 'text',
  };
}

export function normalizeInbound(source, payload) {
  if (source === 'whatsapp') return normalizeWhatsApp(payload);
  if (source === 'web') return normalizeWeb(payload);
  return null;
}
