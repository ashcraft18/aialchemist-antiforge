"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { ErrorNote } from "@/components/ui";
import { api, ApiError, useApi } from "@/lib/api";
import type { CrmConnection, CrmSettings, Provider, Stage, Template, Tenant } from "@/lib/types";
import { STAGES } from "@/lib/types";

type Schema = { objects: { name: string; label: string; fields: { name: string; label: string; type: string }[] }[] };
const ENTITIES = ["contact", "deal", "note"] as const;
const OPS = ["read", "create", "update"] as const;

export default function CrmPage() {
  const { id } = useParams<{ id: string }>();
  const providers = useApi<{ providers: Provider[] }>("crm/providers");
  const current = useApi<{ connection: CrmConnection; webhook_url: string }>(`tenants/${id}/crm`);
  const tenant = useApi<{ tenant: Tenant }>(`tenants/${id}`);
  const templates = useApi<{ templates: Template[] }>("templates");
  if (!current.data) return <ErrorNote message={current.error} />;
  const template = templates.data?.templates.find((t) => t.id === tenant.data?.tenant.template_id);
  return (
    <CrmForm
      key={JSON.stringify(current.data.connection)}
      tenantId={id}
      connection={current.data.connection}
      webhookUrl={current.data.webhook_url}
      providers={providers.data?.providers ?? []}
      template={template}
      onSaved={current.reload}
    />
  );
}

function CrmForm({
  tenantId: id,
  connection,
  webhookUrl,
  providers,
  template,
  onSaved,
}: {
  tenantId: string;
  connection: CrmConnection;
  webhookUrl: string;
  providers: Provider[];
  template: Template | undefined;
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState(connection.provider);
  const [credentials, setCredentials] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(connection.credentials).map(([k, v]) => [k, v === "••••••" || v === null ? "" : v])),
  );
  const [settings, setSettings] = useState<CrmSettings>(connection.settings);
  const [schema, setSchema] = useState<Schema | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const fields = providers.find((p) => p.id === provider)?.credential_fields ?? [];
  const storedSecret = (name: string) => connection.provider === provider && connection.credentials[name] === "••••••";
  const contactFields = schema?.objects.find((o) => ["contact", "person", "Contact"].includes(o.name))?.fields ?? [];

  async function save(test: boolean) {
    setBusy(true);
    setStatus(null);
    try {
      const r = await api<{ test: { detail: string } | null }>(`tenants/${id}/crm`, { method: "PUT", body: { provider, credentials, settings, test } });
      setStatus({ ok: true, text: r.test ? `Saved. ${r.test.detail}` : "Saved without testing." });
      onSaved();
    } catch (e) {
      const msg = e instanceof ApiError && e.details ? e.details.map((d) => `${d.path}: ${d.message}`).join("; ") : (e as Error).message;
      setStatus({ ok: false, text: msg });
    } finally {
      setBusy(false);
    }
  }

  async function discover() {
    setStatus(null);
    try {
      setSchema((await api<{ schema: Schema }>(`tenants/${id}/crm/schema`)).schema);
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    }
  }

  const set = (patch: Partial<CrmSettings>) => setSettings({ ...settings, ...patch });

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="card space-y-4 p-5">
        <h2 className="font-semibold">Connection</h2>
        <div>
          <label htmlFor="provider" className="label">
            CRM
          </label>
          <select id="provider" className="input" value={provider} onChange={(e) => { setProvider(e.target.value); setSchema(null); }}>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {fields.map((f) => (
          <div key={f.name}>
            <label htmlFor={`cred-${f.name}`} className="label">
              {f.label}
            </label>
            <input
              id={`cred-${f.name}`}
              type={f.secret ? "password" : "text"}
              autoComplete="off"
              className="input"
              value={credentials[f.name] ?? ""}
              placeholder={f.secret && storedSecret(f.name) ? "Stored. Leave empty to keep it." : ""}
              onChange={(e) => setCredentials({ ...credentials, [f.name]: e.target.value })}
            />
          </div>
        ))}
        {provider === "native" && <p className="text-sm text-muted">The built-in CRM stores contacts, deals and notes in AntiForge itself. No setup needed.</p>}
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => save(true)}>
            {busy ? "Testing…" : "Test and save"}
          </button>
          <button className="btn-ghost" disabled={busy} onClick={() => save(false)}>
            Save without testing
          </button>
          <button className="btn-ghost" onClick={discover}>
            Discover fields
          </button>
        </div>
        {status && (
          <p role="status" className={`rounded-md px-3 py-2 text-sm ${status.ok ? "bg-bot-soft text-bot" : "bg-danger/10 text-danger"}`}>
            {status.text}
          </p>
        )}
        {webhookUrl && (
          <div>
            <span className="label">Webhook URL (paste into your CRM for stage-change messages)</span>
            <code className="block break-all rounded-md border border-line bg-bg p-2 font-mono text-xs">{webhookUrl}</code>
          </div>
        )}
      </section>

      <section className="card space-y-5 p-5">
        <div>
          <h2 className="font-semibold">Field mapping</h2>
          <p className="text-sm text-muted">
            Where each detail the assistant captures goes in the CRM. Unmapped details are saved as a note, so nothing is lost.
            {contactFields.length > 0 && " Discovered fields are suggested."}
          </p>
        </div>
        <datalist id="crm-fields">
          {contactFields.map((f) => (
            <option key={f.name} value={f.name}>
              {f.label} ({f.type})
            </option>
          ))}
        </datalist>
        {[...(template?.lead_fields ?? []), { key: "lead_score", label: "Lead score", description: "" }, { key: "last_intent", label: "Last intent", description: "" }].map((f) => (
          <div key={f.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
            <label htmlFor={`map-${f.key}`} className="text-sm">
              {f.label} <span className="font-mono text-xs text-muted">{f.key}</span>
            </label>
            <input
              id={`map-${f.key}`}
              list="crm-fields"
              className="input"
              placeholder="CRM field name"
              value={settings.field_map[f.key] ?? ""}
              onChange={(e) => {
                const field_map = { ...settings.field_map };
                if (e.target.value) field_map[f.key] = e.target.value;
                else delete field_map[f.key];
                set({ field_map });
              }}
            />
          </div>
        ))}

        <div>
          <h2 className="font-semibold">Pipeline stages</h2>
          <p className="text-sm text-muted">Leave empty to use the CRM&apos;s default stage for each step.</p>
        </div>
        {STAGES.map((s: Stage) => (
          <div key={s} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
            <label htmlFor={`stage-${s}`} className="text-sm capitalize">
              {s}
            </label>
            <input
              id={`stage-${s}`}
              className="input"
              placeholder="default"
              value={settings.stage_map[s] ?? ""}
              onChange={(e) => {
                const stage_map = { ...settings.stage_map };
                if (e.target.value) stage_map[s] = e.target.value;
                else delete stage_map[s];
                set({ stage_map });
              }}
            />
          </div>
        ))}

        <div>
          <h2 className="font-semibold">What the assistant may do</h2>
          <p className="text-sm text-muted">Deleting is never allowed.</p>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-muted">
              <th className="py-1 font-medium" />
              {OPS.map((o) => (
                <th key={o} className="py-1 font-medium">
                  {o}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ENTITIES.map((ent) => (
              <tr key={ent} className="border-t border-line">
                <td className="py-1.5 capitalize">{ent}s</td>
                {OPS.map((op) => {
                  const on = settings.permissions[ent]?.includes(op) ?? false;
                  return (
                    <td key={op}>
                      <input
                        type="checkbox"
                        aria-label={`${op} ${ent}s`}
                        className="h-4 w-4 accent-[var(--accent)]"
                        checked={on}
                        onChange={() => {
                          const cur = settings.permissions[ent] ?? [];
                          set({ permissions: { ...settings.permissions, [ent]: on ? cur.filter((x) => x !== op) : [...cur, op] } });
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-muted">Mapping, stage and permission changes apply when you save the connection.</p>
      </section>
    </div>
  );
}
