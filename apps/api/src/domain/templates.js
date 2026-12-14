import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CANONICAL_STAGES } from '../crm/model.js';
import { DEFAULT_LANGUAGE, isLanguage, LANGUAGE_CODES, pickTranslation } from './i18n.js';

const fieldKey = z.string().regex(/^[a-z][a-z0-9_]*$/, 'must be snake_case');

const localizedText = z
  .record(z.string(), z.string().min(1))
  .refine((m) => Object.keys(m).every(isLanguage), { message: `language keys must be one of: ${LANGUAGE_CODES.join(', ')}` })
  .refine((m) => Boolean(m[DEFAULT_LANGUAGE]), { message: `an "${DEFAULT_LANGUAGE}" text is required as the fallback` });

export const knowledgeSchema = z.object({
  facts: z.array(z.string()).default([]),
  services: z
    .array(
      z.object({
        name: z.string().min(1),
        price: z.number().nonnegative().optional(),
        duration: z.number().int().positive().optional(),
        description: z.string().optional(),
      }),
    )
    .default([]),
  hours: z.string().default(''),
  address: z.string().default(''),
  faqs: z.array(z.object({ q: z.string().min(1), a: z.string().min(1) })).default([]),
});

export const leadFieldSchema = z.object({
  key: fieldKey,
  label: z.string().min(1),
  description: z.string().default(''),
});

export const templateSchema = z.object({
  id: fieldKey,
  label: z.string().min(1),
  description: z.string().default(''),
  persona: z.string().min(1),
  terminology: z.object({
    customer: z.string().min(1),
    booking: z.string().min(1),
    deal: z.string().min(1),
  }),
  goals: z.array(z.string().min(1)).min(1),
  lead_fields: z.array(leadFieldSchema).default([]),
  guardrails: z.array(z.string().min(1)).default([]),
  handoff_triggers: z.array(z.string().min(1)).default([]),
  booking: z.object({
    enabled: z.boolean(),
    duration_minutes: z.number().int().positive().default(30),
    hours: z.string().default(''),
  }),
  // A stage message is one English text, or one text per language ({ en, hi, ta, ... }; `en` required).
  stage_messages: z
    .record(z.string(), z.union([z.string().min(1), localizedText]))
    .default({})
    .refine((m) => Object.keys(m).every((k) => CANONICAL_STAGES.includes(k)), {
      message: `stage_messages keys must be canonical stages: ${CANONICAL_STAGES.join(', ')}`,
    }),
  sample_knowledge: knowledgeSchema.default({}),
});

/** Tenant config: business knowledge plus optional overrides of the template. */
export const tenantConfigSchema = z
  .object({
    assistant_name: z.string().max(40).optional(),
    knowledge: knowledgeSchema.optional(),
    terminology: templateSchema.shape.terminology.partial().optional(),
    extra_lead_fields: z.array(leadFieldSchema).optional(),
    extra_guardrails: z.array(z.string().min(1)).optional(),
    language_note: z.string().max(200).optional(),
    // Set by AI business setup (or by hand) to fit a business the template only roughly matches.
    persona: z.string().min(1).max(300).optional(),
    goals: z.array(z.string().min(1).max(300)).min(1).max(10).optional(),
    handoff_triggers: z.array(z.string().min(1).max(200)).max(10).optional(),
    booking: z
      .object({
        enabled: z.boolean().optional(),
        duration_minutes: z.number().int().positive().max(1440).optional(),
        hours: z.string().max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function parseTemplate(data, source = 'template') {
  const result = templateSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`${source} is invalid: ${problems}`);
  }
  return result.data;
}

/** Reads and validates every template file. Fails on the first invalid one, naming the file. */
export async function loadTemplates(dir) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const templates = new Map();
  for (const file of files) {
    const raw = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    const tpl = parseTemplate(raw, file);
    if (`${tpl.id}.json` !== file) throw new Error(`${file}: id "${tpl.id}" must match the file name`);
    templates.set(tpl.id, tpl);
  }
  return templates;
}

/** Upserts templates into Postgres so tenants can reference them by foreign key. */
export async function syncTemplates(db, templates) {
  for (const tpl of templates.values()) {
    await db.query(
      `INSERT INTO domain_templates (id, label, spec) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, spec = EXCLUDED.spec, updated_at = now()`,
      [tpl.id, tpl.label, tpl],
    );
  }
}

/** The template with tenant overrides applied. Apply it once: lead fields and guardrails are appended. */
export function effectiveTemplate(template, config) {
  config ??= {};
  return {
    ...template,
    persona: config.persona ?? template.persona,
    goals: config.goals ?? template.goals,
    handoff_triggers: config.handoff_triggers ?? template.handoff_triggers,
    booking: { ...template.booking, ...(config.booking ?? {}) },
    terminology: { ...template.terminology, ...(config.terminology ?? {}) },
    lead_fields: [...template.lead_fields, ...(config.extra_lead_fields ?? [])],
    guardrails: [...template.guardrails, ...(config.extra_guardrails ?? [])],
  };
}

/** The template's message for a canonical stage in the customer's language (English if not translated). */
export function stageMessage(template, stage, language = DEFAULT_LANGUAGE) {
  return pickTranslation(template.stage_messages?.[stage], language ?? DEFAULT_LANGUAGE);
}

/**
 * Fills {{placeholders}} in a message. Unknown placeholders are removed, and the punctuation an empty
 * value leaves behind is tidied ("Thanks, {{customer_name}}." with no name → "Thanks.").
 */
export function renderMessage(text, vars = {}) {
  return text
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] ?? '').toString())
    .replace(/\s+([,.!?।])/g, '$1')
    .replace(/,([.!?।])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
