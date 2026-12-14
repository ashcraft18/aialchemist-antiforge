import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { assertTenantAccess, requirePermission, tenantIdParam } from '../security/auth.js';
import { conflict, notFound, validate } from '../http/errors.js';

const listQuery = z.object({
  status: z.enum(['bot', 'human', 'opted_out']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const translateInput = z.object({ text: z.string().trim().min(1).max(4096), to: z.string().optional() });

/** Minutes of staff time one AI reply is assumed to save (reading, typing, looking up an answer). */
export const MINUTES_SAVED_PER_REPLY = 2;
/** Outside 09:00 to 20:00 in the tenant's time zone counts as after hours. */
const AFTER_HOURS = { start: 20, end: 9 };

const messagesQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });
const chatInput = z.object({
  session_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'must be 8-64 letters, digits, - or _'),
  name: z.string().trim().max(80).optional(),
  text: z.string().trim().min(1).max(2000),
});

export function conversationRoutes({ db, tenantService, messaging, n8n, copilot }) {
  const r = Router();
  r.param('id', tenantIdParam);

  async function loadConversation(req) {
    if (!z.string().uuid().safeParse(req.params.cid).success) throw notFound('Conversation');
    const { rows } = await db.query('SELECT * FROM conversations WHERE id = $1', [req.params.cid]);
    if (!rows[0]) throw notFound('Conversation');
    try {
      assertTenantAccess(req.principal, rows[0].tenant_id);
    } catch {
      throw notFound('Conversation');
    }
    return rows[0];
  }

  r.get('/tenants/:id/conversations', requirePermission('conversation:read'), async (req, res) => {
    assertTenantAccess(req.principal, req.params.id);
    const q = validate(listQuery, req.query);
    const params = [req.params.id, q.limit];
    let where = 'c.tenant_id = $1';
    if (q.status) {
      params.push(q.status);
      where += ` AND c.status = $${params.length}`;
    }
    const { rows } = await db.query(
      `SELECT c.*, (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
       FROM conversations c WHERE ${where} ORDER BY c.last_message_at DESC LIMIT $2`,
      params,
    );
    res.json({ conversations: rows });
  });

  r.get('/conversations/:cid', requirePermission('conversation:read'), async (req, res) => {
    res.json({ conversation: await loadConversation(req) });
  });

  r.get('/conversations/:cid/messages', requirePermission('conversation:read'), async (req, res) => {
    const conversation = await loadConversation(req);
    const { after } = validate(messagesQuery, req.query);
    const { rows } = await db.query(
      'SELECT id, direction, sender, body, created_at FROM messages WHERE conversation_id = $1 AND id > $2 ORDER BY id LIMIT 500',
      [conversation.id, after],
    );
    res.json({ conversation, messages: rows });
  });

  // Take over (status "human") or hand back to the bot.
  r.patch('/conversations/:cid', requirePermission('conversation:write'), async (req, res) => {
    const conversation = await loadConversation(req);
    const { status } = validate(z.object({ status: z.enum(['bot', 'human']) }), req.body);
    if (conversation.status === 'opted_out') throw conflict('The customer opted out. They must send START before anyone can message them.');
    const { rows } = await db.query('UPDATE conversations SET status = $2 WHERE id = $1 RETURNING *', [conversation.id, status]);
    await db.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, $2, $3, $4)', [
      conversation.tenant_id,
      req.principal.keyId,
      'conversation.status',
      { status },
    ]);
    res.json({ conversation: rows[0] });
  });

  // Staff reply. Only in human mode, so staff and bot never answer at the same time.
  r.post('/conversations/:cid/reply', requirePermission('conversation:write'), async (req, res) => {
    const conversation = await loadConversation(req);
    const { text } = validate(z.object({ text: z.string().trim().min(1).max(4096) }), req.body);
    if (conversation.status !== 'human') throw conflict('Take over the conversation before replying.');
    const tenant = await tenantService.findForInbound({ by: 'tenant_id', value: conversation.tenant_id });
    const result = await messaging.sendToCustomer({ conversation, tenant, text, sender: 'agent' });
    res.status(201).json(result);
  });

  // ---- AI co-pilot for staff ----
  // A brief of the chat plus a suggested reply in the customer's language. Read-only: nothing is sent.
  r.post('/conversations/:cid/assist', requirePermission('conversation:read'), async (req, res) => {
    const conversation = await loadConversation(req);
    res.json({ brief: await copilot.brief(conversation) });
  });

  // Staff write in their own language; this returns the text in the customer's language for them to review and send.
  r.post('/conversations/:cid/translate', requirePermission('conversation:read'), async (req, res) => {
    const conversation = await loadConversation(req);
    res.json(await copilot.translate(conversation, validate(translateInput, req.body)));
  });

  // ---- Web chat (playground / website widget) ----
  r.post('/tenants/:id/chat', requirePermission('chat:send'), async (req, res) => {
    assertTenantAccess(req.principal, req.params.id);
    await tenantService.get(req.params.id);
    const input = validate(chatInput, req.body);
    const messageId = crypto.randomUUID();
    await n8n.trigger('web-chat', {
      source: 'web',
      payload: { tenant_id: req.params.id, session_id: input.session_id, name: input.name, text: input.text, message_id: messageId },
    });
    res.status(202).json({ accepted: true, message_id: messageId });
  });

  r.get('/tenants/:id/chat/:sessionId', requirePermission('chat:send'), async (req, res) => {
    assertTenantAccess(req.principal, req.params.id);
    const { after } = validate(messagesQuery, req.query);
    const { rows } = await db.query(
      `SELECT m.id, m.direction, m.sender, m.body, m.created_at, c.id AS conversation_id, c.status
       FROM conversations c JOIN messages m ON m.conversation_id = c.id
       WHERE c.tenant_id = $1 AND c.channel = 'web' AND c.customer_id = $2 AND m.id > $3 ORDER BY m.id`,
      [req.params.id, req.params.sessionId, after],
    );
    res.json({ messages: rows });
  });

  // ---- Insights ----
  r.get('/tenants/:id/stats', requirePermission('stats:read'), async (req, res) => {
    assertTenantAccess(req.principal, req.params.id);
    const id = req.params.id;
    const tenant = await tenantService.get(id);
    const [kpi, funnel, intents, hot, replies, languages] = await Promise.all([
      db.query(
        `SELECT count(*)::int AS conversations,
                count(*) FILTER (WHERE crm_contact_id IS NOT NULL)::int AS leads_in_crm,
                count(*) FILTER (WHERE stage IN ('booked','won'))::int AS booked,
                count(*) FILTER (WHERE status = 'human')::int AS handoffs,
                count(*) FILTER (WHERE status = 'opted_out')::int AS opted_out,
                round(avg(lead_score))::int AS avg_lead_score
         FROM conversations WHERE tenant_id = $1`,
        [id],
      ),
      db.query('SELECT stage, count(*)::int AS n FROM conversations WHERE tenant_id = $1 GROUP BY stage', [id]),
      db.query(
        `SELECT last_intent AS intent, count(*)::int AS n FROM conversations
         WHERE tenant_id = $1 AND last_intent IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
        [id],
      ),
      db.query(
        `SELECT id, customer_name, customer_id, channel, lead_score, stage, last_message_at FROM conversations
         WHERE tenant_id = $1 AND lead_score >= 70 ORDER BY lead_score DESC, last_message_at DESC LIMIT 10`,
        [id],
      ),
      // Each customer message paired with the first message sent after it (who answered, and how fast).
      db.query(
        `SELECT count(*)::int AS customer_messages,
                count(*) FILTER (WHERE r.sender = 'bot')::int AS ai_replies,
                count(*) FILTER (WHERE r.sender = 'bot' AND (
                  extract(hour FROM i.created_at AT TIME ZONE $2) >= $3 OR extract(hour FROM i.created_at AT TIME ZONE $2) < $4
                ))::int AS after_hours_answered,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.created_at - i.created_at))
                  FILTER (WHERE r.sender = 'bot') AS median_reply_seconds
         FROM messages i
         JOIN conversations c ON c.id = i.conversation_id
         LEFT JOIN LATERAL (
           SELECT o.sender, o.created_at FROM messages o
           WHERE o.conversation_id = i.conversation_id AND o.id > i.id AND o.direction = 'out'
           ORDER BY o.id LIMIT 1
         ) r ON true
         WHERE c.tenant_id = $1 AND i.direction = 'in'`,
        [id, tenant.timezone, AFTER_HOURS.start, AFTER_HOURS.end],
      ),
      db.query(
        `SELECT COALESCE(language, 'en') AS language, count(*)::int AS n FROM conversations
         WHERE tenant_id = $1 GROUP BY 1 ORDER BY 2 DESC`,
        [id],
      ),
    ]);

    const k = kpi.rows[0];
    const rep = replies.rows[0];
    const prices = (tenant.config?.knowledge?.services ?? []).map((s) => s.price).filter((p) => typeof p === 'number' && p > 0);
    const avgPrice = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null;
    const impact = {
      customer_messages: rep.customer_messages,
      ai_replies: rep.ai_replies,
      after_hours_answered: rep.after_hours_answered,
      median_reply_seconds: rep.median_reply_seconds === null ? null : Math.round(Number(rep.median_reply_seconds)),
      staff_minutes_saved: rep.ai_replies * MINUTES_SAVED_PER_REPLY,
      bookings: k.booked,
      // Bookings × the average listed service price: a rough, clearly labelled estimate.
      estimated_revenue: avgPrice === null ? null : Math.round(avgPrice * k.booked),
      avg_service_price: avgPrice === null ? null : Math.round(avgPrice),
      languages: languages.rows,
      assumptions: { minutes_saved_per_reply: MINUTES_SAVED_PER_REPLY, after_hours: `${AFTER_HOURS.start}:00-0${AFTER_HOURS.end}:00 ${tenant.timezone}` },
    };
    res.json({ kpi: k, funnel: funnel.rows, intents: intents.rows, hot_leads: hot.rows, impact });
  });

  return r;
}
