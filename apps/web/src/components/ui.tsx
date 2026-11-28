"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { Conversation, Principal } from "@/lib/types";
import { useApi } from "@/lib/api";

export function Shell({ children, crumbs }: { children: ReactNode; crumbs?: ReactNode }) {
  const router = useRouter();
  const me = useApi<{ principal: Principal }>("me");
  async function signOut() {
    await fetch("/api/session", { method: "DELETE" });
    router.push("/login");
  }
  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span aria-hidden className="inline-block h-5 w-5 rounded-sm bg-accent" />
            AntiForge
          </Link>
          <div className="min-w-0 flex-1 truncate text-sm text-muted">{crumbs}</div>
          {me.data && (
            <span className="hidden text-xs text-muted sm:inline">
              {me.data.principal.name} · {me.data.principal.role.replace("_", " ")}
            </span>
          )}
          <button className="btn-ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}

const STATUS_STYLE: Record<Conversation["status"], string> = {
  bot: "bg-bot-soft text-bot",
  human: "bg-human-soft text-human",
  opted_out: "bg-off-soft text-off",
};
const STATUS_LABEL: Record<Conversation["status"], string> = { bot: "AI", human: "Human", opted_out: "Opted out" };

export function StatusPill({ status }: { status: Conversation["status"] }) {
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function StagePill({ stage }: { stage: string }) {
  return <span className="rounded border border-line px-1.5 py-0.5 text-[11px] font-medium text-muted">{stage}</span>;
}

export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-1 px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

export function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}
