"use client";

import Link from "next/link";
import { Empty, ErrorNote, Shell } from "@/components/ui";
import { useApi } from "@/lib/api";
import type { Principal, Template, Tenant } from "@/lib/types";

export default function Home() {
  const me = useApi<{ principal: Principal }>("me");
  const tenants = useApi<{ tenants: Tenant[] }>("tenants");
  const templates = useApi<{ templates: Template[] }>("templates");
  const isAdmin = me.data?.principal.role === "platform_admin";
  const label = (id: string) => templates.data?.templates.find((t) => t.id === id)?.label ?? id;

  return (
    <Shell crumbs="Businesses">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Businesses</h1>
          <p className="text-sm text-muted">Each business has its own AI front desk, domain template and CRM connection.</p>
        </div>
        {isAdmin && (
          <Link href="/onboard" className="btn-primary">
            Onboard a business
          </Link>
        )}
      </div>
      <ErrorNote message={tenants.error} />
      {tenants.data && tenants.data.tenants.length === 0 && (
        <Empty title="No businesses yet">Onboard the first business to give it an AI front desk.</Empty>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tenants.data?.tenants.map((t) => (
          <Link key={t.id} href={`/t/${t.id}/inbox`} className="card flex flex-col gap-2 p-4 transition-colors hover:border-accent">
            <div className="flex items-start justify-between gap-2">
              <span className="font-medium">{t.name}</span>
              <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent">{label(t.template_id)}</span>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted">
              <dt>WhatsApp</dt>
              <dd className="truncate">{t.wa_phone_number_id ?? "not connected"}</dd>
              <dt>Calendar</dt>
              <dd className="truncate">{t.calendar_id ?? "not connected"}</dd>
              <dt>Assistant</dt>
              <dd className="truncate">{t.config.assistant_name ?? "default persona"}</dd>
            </dl>
          </Link>
        ))}
      </div>
    </Shell>
  );
}
