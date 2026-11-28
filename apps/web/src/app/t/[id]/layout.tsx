"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ErrorNote, Shell } from "@/components/ui";
import { useApi } from "@/lib/api";
import type { Tenant } from "@/lib/types";

const TABS = [
  ["inbox", "Inbox"],
  ["playground", "Playground"],
  ["crm", "CRM"],
  ["insights", "Insights"],
] as const;

export default function TenantLayout({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const tenant = useApi<{ tenant: Tenant }>(`tenants/${id}`);
  return (
    <Shell
      crumbs={
        <>
          <Link href="/" className="hover:text-ink">
            Businesses
          </Link>{" "}
          / <span className="text-ink">{tenant.data?.tenant.name ?? "…"}</span>
        </>
      }
    >
      <ErrorNote message={tenant.error} />
      <nav className="mb-5 flex gap-1 border-b border-line" aria-label="Business sections">
        {TABS.map(([slug, label]) => {
          const active = pathname.endsWith(`/${slug}`);
          return (
            <Link
              key={slug}
              href={`/t/${id}/${slug}`}
              aria-current={active ? "page" : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${active ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}
            >
              {label}
            </Link>
          );
        })}
      </nav>
      {children}
    </Shell>
  );
}
