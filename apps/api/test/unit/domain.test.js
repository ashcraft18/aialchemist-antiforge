import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { before, describe, it } from 'node:test';
import { buildSystemPrompt } from '../../src/domain/prompt.js';
import { effectiveTemplate, loadTemplates, parseTemplate, renderMessage, tenantConfigSchema } from '../../src/domain/templates.js';

const dir = fileURLToPath(new URL('../../../../templates/domains', import.meta.url));
let templates;
before(async () => {
  templates = await loadTemplates(dir);
});

const NOW = new Date('2026-11-28T09:30:00Z'); // Saturday 15:00 IST

function tenant(overrides = {}) {
  return { id: 't1', name: 'Glow Studio', timezone: 'Asia/Kolkata', config: {}, ...overrides };
}

describe('domain templates', () => {
  it('ships six valid templates', () => {
    assert.deepEqual([...templates.keys()].sort(), ['clinic', 'coaching', 'custom', 'real_estate', 'restaurant', 'salon']);
  });

  it('rejects an invalid template and names the problem', () => {
    const bad = { ...templates.get('salon'), id: 'Bad Id', stage_messages: { shipped: 'x' } };
    assert.throws(() => parseTemplate(bad, 'bad.json'), /bad\.json is invalid: .*id: must be snake_case.*stage_messages/);
  });

  it('applies tenant overrides on top of the template', () => {
    const eff = effectiveTemplate(templates.get('salon'), {
      terminology: { customer: 'guest' },
      extra_lead_fields: [{ key: 'stylist', label: 'Stylist', description: '' }],
    });
    assert.equal(eff.terminology.customer, 'guest');
    assert.equal(eff.terminology.booking, 'appointment');
    assert.ok(eff.lead_fields.some((f) => f.key === 'stylist'));
  });

  it('lets a tenant override persona, goals, handoff triggers and booking', () => {
    const base = templates.get('custom');
    const config = {
      persona: 'a friendly order assistant for a home bakery',
      goals: ['Take cake orders'],
      handoff_triggers: ['custom wedding cakes'],
      booking: { enabled: true, duration_minutes: 15 },
    };
    assert.equal(tenantConfigSchema.safeParse(config).success, true);
    const eff = effectiveTemplate(base, config);
    assert.equal(eff.persona, config.persona);
    assert.deepEqual(eff.goals, ['Take cake orders']);
    assert.deepEqual(eff.handoff_triggers, ['custom wedding cakes']);
    assert.deepEqual(eff.booking, { enabled: true, duration_minutes: 15, hours: base.booking.hours });
    assert.equal(effectiveTemplate(base, null).persona, base.persona);
    assert.equal(tenantConfigSchema.safeParse({ booking: { enabled: true, slots: 3 } }).success, false);
    assert.equal(tenantConfigSchema.safeParse({ goals: [] }).success, false);
  });

  it('rejects unknown tenant config keys', () => {
    assert.equal(tenantConfigSchema.safeParse({ unknown: 1 }).success, false);
  });

  it('renders stage messages and tidies missing placeholders', () => {
    assert.equal(renderMessage('Hi {{customer_name}}, your {{booking}} is confirmed.', { customer_name: '', booking: 'visit' }), 'Hi, your visit is confirmed.');
  });
});

describe('buildSystemPrompt', () => {
  it('builds a different persona and terminology per domain from the same code', () => {
    const salon = buildSystemPrompt({ tenant: tenant(), template: templates.get('salon'), now: NOW, channel: 'whatsapp', customer: { id: '919876543210' }, calendarConnected: true });
    const clinic = buildSystemPrompt({ tenant: tenant({ name: 'Sunrise Clinic' }), template: templates.get('clinic'), now: NOW, channel: 'whatsapp', customer: { id: '919876543210' }, calendarConnected: true });
    assert.match(salon, /booking assistant for Glow Studio/);
    assert.match(salon, /APPOINTMENT BOOKING/);
    assert.match(clinic, /front-desk assistant for Sunrise Clinic/);
    assert.match(clinic, /Never diagnose/);
    assert.match(clinic, /patient_age: Patient age/);
    assert.doesNotMatch(salon, /patient/);
  });

  it('includes live time in the tenant time zone and the customer number', () => {
    const p = buildSystemPrompt({ tenant: tenant(), template: templates.get('salon'), now: NOW, channel: 'whatsapp', customer: { id: '919876543210' } });
    assert.match(p, /Saturday, 28 Nov 2026, 03:00 pm/i);
    assert.match(p, /\+919876543210/);
    assert.match(p, /Never ask for their phone number/);
  });

  it('grounds the agent in CRM data', () => {
    const p = buildSystemPrompt({
      tenant: tenant(),
      template: templates.get('real_estate'),
      now: NOW,
      channel: 'whatsapp',
      customer: { id: '919876543210' },
      crmContext: {
        contact: { name: 'Asha Rao', email: null, attributes: { budget: '50 lakh' } },
        deals: [{ title: 'Studio 520', stage: 'qualified' }],
      },
    });
    assert.match(p, /Known buyer: Asha Rao/);
    assert.match(p, /budget: 50 lakh/);
    assert.match(p, /Open property enquiry: "Studio 520" at stage qualified/);
  });

  it('degrades gracefully when the CRM is down', () => {
    const p = buildSystemPrompt({ tenant: tenant(), template: templates.get('salon'), now: NOW, channel: 'web', crmContext: { error: 'provider_error' } });
    assert.match(p, /CRM lookup failed \(provider_error\)/);
    assert.match(p, /website/);
  });

  it('turns booking off without a calendar, and uses tenant knowledge and assistant name', () => {
    const p = buildSystemPrompt({
      tenant: tenant({ config: { assistant_name: 'Aria', knowledge: { facts: ['RERA registered'], hours: '10-7', address: 'Sector 12' } } }),
      template: templates.get('real_estate'),
      now: NOW,
      channel: 'whatsapp',
      customer: { id: '919876543210' },
      calendarConnected: false,
    });
    assert.match(p, /You are "Aria"/);
    assert.match(p, /- RERA registered/);
    assert.match(p, /Online booking is not available/);
    assert.doesNotMatch(p, /check_availability/);
    // Without a calendar the agent must not mark deals as booked; staff confirm in the CRM (seen live on 2026-11-28).
    assert.match(p, /Never use "booked" or "won"/);
    assert.doesNotMatch(p, /"booked" only right after/);
  });

  it('tells the agent to call the handoff tool (fixes baseline defect L1)', () => {
    const p = buildSystemPrompt({ tenant: tenant(), template: templates.get('salon'), now: NOW, channel: 'whatsapp', customer: { id: '1' } });
    assert.match(p, /call handoff_to_human/);
    assert.doesNotMatch(p, /\[HANDOFF/);
  });
});
