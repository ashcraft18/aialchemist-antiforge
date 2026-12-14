"use client";

import Link from "next/link";
import { useState } from "react";
import { ErrorNote, Shell } from "@/components/ui";
import { api, ApiError, useApi } from "@/lib/api";
import type { BusinessDraft, Knowledge, Template, Tenant, TenantConfig } from "@/lib/types";

const STEPS = ["Business", "Domain", "Knowledge", "Go live"] as const;
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

export default function Onboard() {
  const templates = useApi<{ templates: Template[] }>("templates");
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [assistantName, setAssistantName] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [facts, setFacts] = useState("");
  const [services, setServices] = useState("");
  const [hours, setHours] = useState("");
  const [address, setAddress] = useState("");
  const [faqs, setFaqs] = useState("");
  const [waId, setWaId] = useState("");
  const [calendarId, setCalendarId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ tenant: Tenant; admin_key: string } | null>(null);
  // AI business setup: the owner describes the business; the draft fills every step and adds template overrides.
  const [description, setDescription] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState<BusinessDraft | null>(null);

  function fillKnowledge(k: Knowledge, fallbackHours = "") {
    setFacts(k.facts.join("\n"));
    setServices(k.services.map((s) => [s.name, s.price ?? "", s.duration ?? ""].join(" | ")).join("\n"));
    setHours(k.hours || fallbackHours);
    setAddress(k.address);
    setFaqs(k.faqs.map((f) => `${f.q} | ${f.a}`).join("\n"));
  }

  function chooseTemplate(t: Template) {
    setTemplateId(t.id);
    // Keep what the AI wrote from the owner's description; otherwise start from the template's sample.
    if (!draft) fillKnowledge(t.sample_knowledge, t.booking.hours);
  }

  async function generate() {
    setDrafting(true);
    setError(null);
    try {
      const { draft: d } = await api<{ draft: BusinessDraft }>("ai/business-draft", { method: "POST", body: { description } });
      setDraft(d);
      if (d.business_name && !name.trim()) setName(d.business_name);
      if (d.config.assistant_name) setAssistantName(d.config.assistant_name);
      setTemplateId(d.template_id);
      const tpl = templates.data?.templates.find((t) => t.id === d.template_id);
      if (d.config.knowledge) fillKnowledge(d.config.knowledge, d.config.booking?.hours ?? tpl?.booking.hours ?? "");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDrafting(false);
    }
  }

  /** What the AI set up beyond knowledge and the assistant's name, sent as template overrides. */
  function aiOverrides(): TenantConfig {
    if (!draft) return {};
    const rest: TenantConfig = { ...draft.config };
    delete rest.assistant_name;
    delete rest.knowledge;
    return rest;
  }

  function knowledge(): Knowledge {
    return {
      facts: lines(facts),
      services: lines(services).map((l) => {
        const [n, price, duration] = l.split("|").map((p) => p.trim());
        return { name: n, ...(price ? { price: Number(price) } : {}), ...(duration ? { duration: Number(duration) } : {}) };
      }),
      hours,
      address,
      faqs: lines(faqs)
        .map((l) => l.split("|").map((p) => p.trim()))
        .filter(([q, a]) => q && a)
        .map(([q, a]) => ({ q, a })),
    };
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ tenant: Tenant; admin_key: string }>("tenants", {
        method: "POST",
        body: {
          name,
          template_id: templateId,
          timezone,
          owner_phone: ownerPhone || null,
          wa_phone_number_id: waId || null,
          calendar_id: calendarId || null,
          config: { ...aiOverrides(), ...(assistantName ? { assistant_name: assistantName } : {}), knowledge: knowledge() },
        },
      });
      setCreated(res);
    } catch (e) {
      setError(e instanceof ApiError && e.details ? e.details.map((d) => `${d.path}: ${d.message}`).join("; ") : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canNext = [name.trim().length >= 2, Boolean(templateId), true, true][step];

  if (created) {
    return (
      <Shell crumbs="Onboard">
        <div className="card mx-auto max-w-xl space-y-4 p-6">
          <h1 className="text-xl font-semibold">{created.tenant.name} is live</h1>
          <p className="text-sm text-muted">
            This admin key is shown once. Give it to the business owner; they sign in with it to manage their inbox and CRM.
          </p>
          <code className="block break-all rounded-md border border-line bg-bg p-3 font-mono text-sm">{created.admin_key}</code>
          <div className="flex flex-wrap gap-2">
            <Link className="btn-primary" href={`/t/${created.tenant.id}/playground`}>
              Try it in the browser
            </Link>
            <Link className="btn-ghost" href={`/t/${created.tenant.id}/crm`}>
              Connect a CRM
            </Link>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell crumbs="Onboard a business">
      <div className="mx-auto max-w-3xl space-y-5">
        <ol className="flex flex-wrap gap-2 text-sm">
          {STEPS.map((s, i) => (
            <li key={s} className={`rounded-full px-3 py-1 ${i === step ? "bg-accent text-accent-ink" : i < step ? "bg-accent-soft text-accent" : "border border-line text-muted"}`}>
              {i + 1}. {s}
            </li>
          ))}
        </ol>

        <section className="card space-y-4 p-5">
          {step === 0 && (
            <>
              <div className="rounded-lg border border-accent bg-accent-soft p-4">
                <label htmlFor="describe" className="label">
                  ✨ Describe your business and let AI set it up
                </label>
                <textarea
                  id="describe"
                  rows={3}
                  className="input text-sm"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Smile Dental in Koramangala, Bangalore. Dr Mehta does cleaning for ₹800, fillings and root canals. Open Mon–Sat 10am–7pm. Patients often ask about EMI."
                />
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button type="button" className="btn-primary" onClick={generate} disabled={drafting || description.trim().length < 20}>
                    {drafting ? "Setting up…" : draft ? "Regenerate" : "Set up with AI"}
                  </button>
                  <span className="text-xs text-muted">Write in any language. You can review and edit everything in the next steps.</span>
                </div>
                {draft && <DraftSummary draft={draft} label={templates.data?.templates.find((t) => t.id === draft.template_id)?.label} />}
              </div>
              <Field id="name" label="Business name" value={name} onChange={setName} placeholder="Glow Studio Salon" />
              <Field id="assistant" label="Assistant name (optional)" value={assistantName} onChange={setAssistantName} placeholder="Aria" />
              <Field id="owner" label="Owner WhatsApp number (gets handoff alerts)" value={ownerPhone} onChange={setOwnerPhone} placeholder="+919876543210" />
              <Field id="tz" label="Time zone" value={timezone} onChange={setTimezone} />
            </>
          )}

          {step === 1 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {templates.data?.templates.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => chooseTemplate(t)}
                  className={`card p-4 text-left transition-colors hover:border-accent ${templateId === t.id ? "border-accent ring-1 ring-accent" : ""}`}
                >
                  <div className="font-medium">{t.label}</div>
                  <p className="mt-1 text-sm text-muted">{t.description}</p>
                  <p className="mt-2 text-xs text-muted">
                    Captures: {t.lead_fields.map((f) => f.label).join(", ") || "custom fields"}
                  </p>
                </button>
              ))}
            </div>
          )}

          {step === 2 && (
            <>
              <p className="text-sm text-muted">Prefilled from the template. The assistant answers only from what is listed here.</p>
              <Area id="facts" label="Facts (one per line)" value={facts} onChange={setFacts} />
              <Area id="services" label="Services: name | price | minutes (one per line)" value={services} onChange={setServices} />
              <Field id="hours" label="Hours" value={hours} onChange={setHours} />
              <Field id="address" label="Address" value={address} onChange={setAddress} />
              <Area id="faqs" label="FAQs: question | answer (one per line)" value={faqs} onChange={setFaqs} />
            </>
          )}

          {step === 3 && (
            <>
              <Field id="wa" label="WhatsApp phone number ID (Meta, optional)" value={waId} onChange={setWaId} placeholder="1421453067714035" />
              <p className="-mt-2 text-xs text-muted">Connecting a number that another business uses moves it here.</p>
              <Field id="cal" label="Google Calendar ID (optional, enables booking)" value={calendarId} onChange={setCalendarId} placeholder="bookings@example.com" />
              <p className="text-sm text-muted">The built-in CRM is used until you connect Twenty on the CRM tab.</p>
            </>
          )}
          <ErrorNote message={error} />
        </section>

        <div className="flex justify-between">
          <button className="btn-ghost" onClick={() => setStep((s) => s - 1)} disabled={step === 0}>
            Back
          </button>
          {step < STEPS.length - 1 ? (
            <button className="btn-primary" onClick={() => setStep((s) => s + 1)} disabled={!canNext}>
              Next
            </button>
          ) : (
            <button className="btn-primary" onClick={submit} disabled={busy}>
              {busy ? "Creating…" : "Create business"}
            </button>
          )}
        </div>
      </div>
    </Shell>
  );
}

function DraftSummary({ draft, label }: { draft: BusinessDraft; label?: string }) {
  const c = draft.config;
  const items = [
    ["Domain", label ?? draft.template_id],
    ["Assistant", c.assistant_name],
    ["Persona", c.persona],
    ["Calls customers", c.terminology?.customer],
    ["Services", c.knowledge?.services.map((s) => s.name).join(", ")],
    ["Also asks for", c.extra_lead_fields?.map((f) => f.label).join(", ")],
    ["Rules", c.extra_guardrails?.join("; ")],
    ["Hands over when", c.handoff_triggers?.join("; ")],
    ["Online booking", c.booking?.enabled === undefined ? undefined : c.booking.enabled ? `on, ${c.booking.duration_minutes ?? "default"} min slots` : "off"],
  ].filter((x): x is [string, string] => Boolean(x[1]));
  return (
    <div className="mt-3 space-y-2 text-sm">
      {draft.summary && <p className="font-medium">{draft.summary}</p>}
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
        {items.map(([dt, dd]) => (
          <div key={dt} className="contents">
            <dt className="text-muted">{dt}</dt>
            <dd>{dd}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted">Check prices and hours before going live: the assistant answers only from these facts.</p>
    </div>
  );
}

function Field(p: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div>
      <label htmlFor={p.id} className="label">
        {p.label}
      </label>
      <input id={p.id} className="input" value={p.value} placeholder={p.placeholder} onChange={(e) => p.onChange(e.target.value)} />
    </div>
  );
}

function Area(p: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor={p.id} className="label">
        {p.label}
      </label>
      <textarea id={p.id} rows={4} className="input font-mono text-xs" value={p.value} onChange={(e) => p.onChange(e.target.value)} />
    </div>
  );
}
