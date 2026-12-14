import { z } from 'zod';
import { DEFAULT_LANGUAGE, isLanguage, LANGUAGE_CODES, LANGUAGES } from '../domain/i18n.js';
import { effectiveTemplate, tenantConfigSchema } from '../domain/templates.js';
import { HttpError } from '../http/errors.js';

/**
 * AI features for the business and its staff (the customer-facing agent runs in n8n):
 *   - businessDraft: one paragraph about a business → template choice and a full assistant setup;
 *   - brief: a staff co-pilot for one conversation (summary, details, mood, suggested reply);
 *   - translate: staff write in their language, the customer reads it in theirs.
 */

// Models fill unknown values with null or ""; these helpers turn that into "absent".
const text = (max) => z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().trim().max(max).optional());
const texts = (maxItems, maxLen) =>
  z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []), z.array(z.string().trim().max(maxLen)).max(maxItems));
const number = z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.number().nonnegative().optional());

const draftAnswer = z.object({
  template_id: z.string().trim().toLowerCase(),
  business_name: text(120),
  assistant_name: text(40),
  summary: text(400),
  persona: text(300),
  goals: texts(8, 300),
  terminology: z
    .object({ customer: text(40), booking: text(60), deal: text(60) })
    .partial()
    .nullish(),
  knowledge: z
    .object({
      facts: texts(20, 400),
      services: z
        .array(z.object({ name: text(120), price: number, duration: number, description: text(300) }))
        .max(30)
        .nullish(),
      hours: text(200),
      address: text(300),
      faqs: z.array(z.object({ q: text(300), a: text(600) })).max(15).nullish(),
    })
    .partial()
    .nullish(),
  extra_lead_fields: z.array(z.object({ key: text(40), label: text(60), description: text(200) })).max(8).nullish(),
  extra_guardrails: texts(10, 300),
  handoff_triggers: texts(8, 200),
  booking: z.object({ enabled: z.boolean().nullish(), duration_minutes: number }).partial().nullish(),
});

const briefAnswer = z.object({
  summary: z.string().trim().min(1).max(600),
  customer_wants: z.string().trim().max(300).default(''),
  details: z
    .array(z.object({ label: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(300) }))
    .max(12)
    .default([]),
  mood: z.preprocess((v) => (typeof v === 'string' ? v.toLowerCase() : v), z.enum(['happy', 'neutral', 'confused', 'unhappy']).catch('neutral')),
  suggested_reply: z.string().trim().min(1).max(1200),
  next_step: z.string().trim().max(300).default(''),
});

const translateAnswer = z.object({ text: z.string().trim().min(1).max(4096) });

const snake = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 40);

const languageName = (code) => LANGUAGES[code] ?? LANGUAGES[DEFAULT_LANGUAGE];

export function createCopilot({ db, ai, templates }) {
  const templateList = () =>
    [...templates.values()]
      .map((t) => `- ${t.id}: ${t.label}. ${t.description} (calls customers "${t.terminology.customer}", bookings "${t.terminology.booking}")`)
      .join('\n');

  /** Turns the model's answer into a template id and a config that passes tenantConfigSchema. */
  function toDraft(answer) {
    const templateId = templates.has(answer.template_id) ? answer.template_id : 'custom';
    const template = templates.get(templateId);
    const k = answer.knowledge ?? {};
    const config = {};
    if (answer.assistant_name) config.assistant_name = answer.assistant_name;
    config.knowledge = {
      facts: k.facts ?? [],
      services: (k.services ?? [])
        .filter((s) => s.name)
        .map((s) => ({
          name: s.name,
          ...(s.price !== undefined ? { price: s.price } : {}),
          ...(s.duration ? { duration: Math.round(s.duration) } : {}),
          ...(s.description ? { description: s.description } : {}),
        })),
      hours: k.hours ?? '',
      address: k.address ?? '',
      faqs: (k.faqs ?? []).filter((f) => f.q && f.a).map((f) => ({ q: f.q, a: f.a })),
    };
    const terms = Object.fromEntries(Object.entries(answer.terminology ?? {}).filter(([, v]) => v));
    if (Object.keys(terms).length) config.terminology = terms;
    if (answer.persona) config.persona = answer.persona;
    if (answer.goals.length) config.goals = answer.goals;
    if (answer.handoff_triggers.length) config.handoff_triggers = answer.handoff_triggers;
    if (answer.extra_guardrails.length) config.extra_guardrails = answer.extra_guardrails;

    const taken = new Set(template.lead_fields.map((f) => f.key));
    const fields = [];
    for (const f of answer.extra_lead_fields ?? []) {
      const key = snake(f.key || f.label);
      if (!key || !f.label || taken.has(key)) continue;
      taken.add(key);
      fields.push({ key, label: f.label, description: f.description ?? '' });
    }
    if (fields.length) config.extra_lead_fields = fields;

    const booking = {};
    if (typeof answer.booking?.enabled === 'boolean') booking.enabled = answer.booking.enabled;
    if (answer.booking?.duration_minutes) booking.duration_minutes = Math.min(1440, Math.max(5, Math.round(answer.booking.duration_minutes)));
    if (Object.keys(booking).length) config.booking = booking;

    const parsed = tenantConfigSchema.safeParse(config);
    if (!parsed.success) throw new HttpError(502, 'ai_bad_answer', 'The AI setup was incomplete. Try again or add more detail.');
    return { template_id: templateId, business_name: answer.business_name ?? null, summary: answer.summary ?? '', config: parsed.data };
  }

  async function loadTenant(id) {
    const { rows } = await db.query('SELECT * FROM tenants WHERE id = $1', [id]);
    return rows[0];
  }

  return {
    async businessDraft({ description }) {
      const answer = await ai.json({
        schema: draftAnswer,
        system: `You set up a WhatsApp and website assistant for a small business, usually in India.
From the owner's description, choose the closest template and fill in the setup. Answer with JSON only.

Templates:
${templateList()}
Use "custom" if none fits well.

JSON fields:
- template_id: one of the template ids above
- business_name: the business name if given
- assistant_name: a short friendly first name for the assistant that suits the business
- summary: one sentence telling the owner what you set up
- persona: who the assistant is, e.g. "a warm front-desk assistant for a dental clinic"
- goals: 3 to 5 short goals for the assistant
- terminology: { customer, booking, deal }: the words this business uses, lowercase singular
- knowledge: { facts[], services[{name, price, duration, description}], hours, address, faqs[{q, a}] }
- extra_lead_fields: up to 4 details worth collecting from each customer [{key (snake_case), label, description}]
- extra_guardrails: rules the assistant must follow for this business (safety, legal, tone)
- handoff_triggers: situations where a person should take over
- booking: { enabled: true if customers book time slots, duration_minutes }

Rules: use only facts from the description. Never invent prices, addresses, phone numbers or hours: leave them out.
Prices are plain numbers in the local currency. Durations are minutes. Write FAQ answers only from the description.`,
        user: description,
      });
      return toDraft(answer);
    },

    /** Staff co-pilot for one conversation. `conversation` must already be access-checked. */
    async brief(conversation) {
      const tenant = await loadTenant(conversation.tenant_id);
      const template = effectiveTemplate(templates.get(tenant.template_id), tenant.config);
      const k = { ...template.sample_knowledge, ...(tenant.config?.knowledge ?? {}) };
      const { rows } = await db.query(
        `SELECT sender, body, created_at FROM (
           SELECT id, sender, body, created_at FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 30
         ) m ORDER BY id`,
        [conversation.id],
      );
      if (!rows.length) throw new HttpError(409, 'no_messages', 'This conversation has no messages yet.');
      const terms = template.terminology;
      const who = { customer: terms.customer, bot: 'assistant', agent: 'staff', system: 'automatic message' };
      const transcript = rows.map((m) => `${who[m.sender] ?? m.sender}: ${m.body}`).join('\n');
      const lang = conversation.language ?? DEFAULT_LANGUAGE;
      const services = (k.services ?? []).map((s) => `${s.name}${s.price !== undefined ? ` (${s.price})` : ''}`).join(', ');

      const answer = await ai.json({
        schema: briefAnswer,
        system: `You are a co-pilot for the staff of ${tenant.name} (${template.label}).
A staff member is about to take over a chat with a ${terms.customer}. Help them in 10 seconds. Answer with JSON only:
- summary: 2 or 3 plain English sentences: who this is, what happened, where it stands
- customer_wants: what the ${terms.customer} wants, in a short phrase
- details: the useful details the ${terms.customer} shared [{label, value}] (name, dates, budget, preferences...). Only what they said.
- mood: one of happy, neutral, confused, unhappy
- suggested_reply: the best next message from the staff member, written in ${languageName(lang)}, warm and short (1 to 3 sentences), plain text
- next_step: one practical action for the staff member (e.g. "Call to confirm Saturday 5 pm")
Use only facts from the chat and the business facts below. Never promise prices or slots that are not listed.

Business facts:
${(k.facts ?? []).map((f) => `- ${f}`).join('\n') || '- (none)'}
Services: ${services || '(none listed)'}
Hours: ${k.hours || template.booking.hours || '(not listed)'}
Address: ${k.address || '(not listed)'}
CRM stage: ${conversation.stage}${conversation.lead_score !== null ? `, lead score ${conversation.lead_score}/100` : ''}`,
        user: `Chat so far (oldest first):\n${transcript}`,
      });
      return { ...answer, language: lang, language_name: languageName(lang) };
    },

    /** Translates a staff message into the customer's language (or `to`). */
    async translate(conversation, { text: input, to }) {
      const target = to ?? conversation.language ?? DEFAULT_LANGUAGE;
      if (!isLanguage(target)) throw new HttpError(400, 'bad_request', `"to" must be one of: ${LANGUAGE_CODES.join(', ')}`);
      const tenant = await loadTenant(conversation.tenant_id);
      const answer = await ai.json({
        schema: translateAnswer,
        system: `Translate a message from the staff of ${tenant.name} to a customer into ${languageName(target)}.
Keep the meaning, tone, names, numbers, dates, prices and links exactly. Use the everyday language people text in, not formal or literary words.
Answer with JSON only: {"text": "<translation>"}`,
        user: input,
      });
      return { text: answer.text, language: target, language_name: languageName(target) };
    },
  };
}
