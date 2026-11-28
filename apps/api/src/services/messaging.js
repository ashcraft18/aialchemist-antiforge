import { HttpError, unavailable } from '../http/errors.js';

/** Calls n8n webhooks. n8n holds the WhatsApp credential, so every outbound WhatsApp message goes through it. */
export function createN8nClient({ baseUrl, secret, fetch: fetchImpl = globalThis.fetch }) {
  const configured = Boolean(baseUrl && secret);
  return {
    configured,
    async trigger(path, body) {
      if (!configured) throw unavailable('n8n is not configured. Set N8N_URL and N8N_HOOK_SECRET.');
      let res;
      try {
        res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/webhook/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-hook-secret': secret },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        });
      } catch (err) {
        throw new HttpError(502, 'n8n_unreachable', `n8n is unreachable: ${err.message}`);
      }
      if (!res.ok) throw new HttpError(502, 'n8n_error', `n8n webhook "${path}" returned ${res.status}`);
      return true;
    },
  };
}

export function createMessaging({ db, n8n, logger }) {
  async function log(conversationId, sender, body) {
    const { rows } = await db.query(
      `WITH m AS (INSERT INTO messages (conversation_id, direction, sender, body) VALUES ($1, 'out', $2, $3) RETURNING *)
       , c AS (UPDATE conversations SET last_message_at = now() WHERE id = $1)
       SELECT * FROM m`,
      [conversationId, sender, body],
    );
    return rows[0];
  }

  return {
    log,

    /**
     * Logs an outbound message and delivers it. Web chat needs no delivery (the browser polls the log);
     * WhatsApp goes through n8n's agent-send webhook. Delivery failures are reported, not thrown,
     * because the message is already recorded and visible in the inbox.
     */
    async sendToCustomer({ conversation, tenant, text, sender }) {
      const message = await log(conversation.id, sender, text);
      if (conversation.channel !== 'whatsapp') return { message, delivered: true };
      if (!tenant.wa_phone_number_id) return { message, delivered: false, error: 'Tenant has no WhatsApp number connected' };
      try {
        await n8n.trigger('agent-send', { phone_number_id: tenant.wa_phone_number_id, to: conversation.customer_id, text });
        return { message, delivered: true };
      } catch (err) {
        logger.warn({ err: err.message, conversationId: conversation.id }, 'whatsapp delivery failed');
        return { message, delivered: false, error: err.message };
      }
    },

    /** Notifies the business owner on WhatsApp, if the tenant has a number and an owner phone. */
    async alertOwner(tenant, text) {
      if (!tenant.owner_phone || !tenant.wa_phone_number_id || !n8n.configured) return false;
      try {
        await n8n.trigger('agent-send', {
          phone_number_id: tenant.wa_phone_number_id,
          to: tenant.owner_phone.replace(/^\+/, ''),
          text,
        });
        return true;
      } catch (err) {
        logger.warn({ err: err.message, tenantId: tenant.id }, 'owner alert failed');
        return false;
      }
    },
  };
}
