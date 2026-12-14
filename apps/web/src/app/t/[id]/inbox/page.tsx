"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Empty, ErrorNote, StagePill, StatusPill, timeAgo } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { LANGUAGE_NAMES, type Brief, type Conversation, type Message } from "@/lib/types";

const MOOD: Record<Brief["mood"], string> = { happy: "🙂 Happy", neutral: "😐 Neutral", confused: "🤔 Confused", unhappy: "😟 Unhappy" };

type Ctx = { contact: { name: string | null; email: string | null; attributes: Record<string, unknown> } | null; deals: { id: string; title: string; stage: string | null; providerStage: string }[] };

export default function Inbox() {
  const { id } = useParams<{ id: string }>();
  const [filter, setFilter] = useState<"" | "human" | "bot">("");
  const list = useApi<{ conversations: Conversation[] }>(`tenants/${id}/conversations${filter ? `?status=${filter}` : ""}`, 4000);
  const [selected, setSelected] = useState<string | null>(null);
  const conversations = list.data?.conversations ?? [];
  const current = conversations.find((c) => c.id === selected) ?? null;

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex gap-1 text-sm">
          {(
            [
              ["", "All"],
              ["human", "Needs a person"],
              ["bot", "AI handling"],
            ] as const
          ).map(([v, l]) => (
            <button key={v} onClick={() => setFilter(v)} className={`rounded-md px-2.5 py-1 ${filter === v ? "bg-accent-soft text-accent" : "text-muted hover:text-ink"}`}>
              {l}
            </button>
          ))}
        </div>
        <ErrorNote message={list.error} />
        {list.data && conversations.length === 0 && (
          <Empty title="No conversations yet">Messages from WhatsApp and the website chat appear here. Try the Playground tab.</Empty>
        )}
        <ul className="flex flex-col gap-1.5">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => setSelected(c.id)}
                className={`card w-full p-3 text-left transition-colors hover:border-accent ${selected === c.id ? "border-accent" : ""} ${c.status === "human" ? "border-l-4 border-l-human" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{c.customer_name || (c.channel === "whatsapp" ? `+${c.customer_id}` : "Web visitor")}</span>
                  <span className="shrink-0 text-[11px] text-muted">{timeAgo(c.last_message_at)}</span>
                </div>
                <p className="mt-0.5 truncate text-sm text-muted">{c.last_message}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <StatusPill status={c.status} />
                  <StagePill stage={c.stage} />
                  <span className="text-[11px] text-muted">{c.channel}</span>
                  {c.language && <span className="text-[11px] text-muted">· {LANGUAGE_NAMES[c.language] ?? c.language}</span>}
                  {c.lead_score !== null && <span className="ml-auto text-[11px] tabular-nums text-muted">score {c.lead_score}</span>}
                </div>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {current ? <Thread key={current.id} tenantId={id} conversation={current} onChange={list.reload} /> : <Empty title="Select a conversation" />}
    </div>
  );
}

function Thread({ tenantId, conversation, onChange }: { tenantId: string; conversation: Conversation; onChange: () => void }) {
  const msgs = useApi<{ messages: Message[] }>(`conversations/${conversation.id}/messages`, 3000);
  const lookup = conversation.crm_contact_id
    ? `tenants/${tenantId}/crm/lookup?contact_id=${encodeURIComponent(conversation.crm_contact_id)}`
    : conversation.channel === "whatsapp"
      ? `tenants/${tenantId}/crm/lookup?phone=${conversation.customer_id}`
      : null;
  const crm = useApi<Ctx>(lookup);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [aiBusy, setAiBusy] = useState<"brief" | "translate" | null>(null);
  const lang = conversation.language ?? "en";
  const bottom = useRef<HTMLDivElement>(null);
  const count = msgs.data?.messages.length ?? 0;
  // Braces matter: Chrome now returns a Promise from scrollIntoView, and React would call it as a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  async function setStatus(status: "bot" | "human") {
    setError(null);
    try {
      await api(`conversations/${conversation.id}`, { method: "PATCH", body: { status } });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function getBrief() {
    setAiBusy("brief");
    setError(null);
    try {
      setBrief((await api<{ brief: Brief }>(`conversations/${conversation.id}/assist`, { method: "POST" })).brief);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAiBusy(null);
    }
  }

  async function applySuggestion(reply: string) {
    if (conversation.status === "bot") await setStatus("human");
    setText(reply);
  }

  // Staff type in their own language; the customer gets it in theirs. The staff member reviews it before sending.
  async function translate() {
    setAiBusy("translate");
    setError(null);
    try {
      setText((await api<{ text: string }>(`conversations/${conversation.id}/translate`, { method: "POST", body: { text } })).text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAiBusy(null);
    }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setError(null);
    try {
      const r = await api<{ delivered: boolean; error?: string }>(`conversations/${conversation.id}/reply`, { method: "POST", body: { text } });
      if (!r.delivered) setError(`Saved, but not delivered: ${r.error}`);
      setText("");
      msgs.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
      <section className="card flex min-h-[480px] min-w-0 flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <span className="font-medium">{conversation.customer_name || conversation.customer_id}</span>
          <StatusPill status={conversation.status} />
          <span className="ml-auto" />
          <button className="btn-ghost" onClick={getBrief} disabled={aiBusy === "brief"}>
            {aiBusy === "brief" ? "Reading the chat…" : "✨ AI brief"}
          </button>
          {conversation.status === "bot" && (
            <button className="btn-ghost" onClick={() => setStatus("human")}>
              Take over
            </button>
          )}
          {conversation.status === "human" && (
            <button className="btn-ghost" onClick={() => setStatus("bot")}>
              Hand back to AI
            </button>
          )}
        </header>
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-3" style={{ maxHeight: 520 }}>
          {msgs.data?.messages.map((m) => (
            <div key={m.id} className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${m.direction === "in" ? "self-start bg-bg" : "self-end bg-accent-soft"}`}>
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
              <div className="mt-1 text-[10px] uppercase tracking-wide text-muted">
                {m.sender} · {new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </div>
            </div>
          ))}
          <div ref={bottom} />
        </div>
        <form onSubmit={send} className="flex gap-2 border-t border-line p-3">
          <label htmlFor="reply" className="sr-only">
            Reply
          </label>
          <input
            id="reply"
            className="input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={conversation.status !== "human"}
            placeholder={conversation.status === "human" ? "Reply as staff…" : "Take over to reply"}
          />
          {lang !== "en" && (
            <button
              type="button"
              className="btn-ghost shrink-0"
              onClick={translate}
              disabled={conversation.status !== "human" || !text.trim() || aiBusy === "translate"}
              title="Write in your language, send in theirs"
            >
              {aiBusy === "translate" ? "Translating…" : `→ ${LANGUAGE_NAMES[lang] ?? lang}`}
            </button>
          )}
          <button className="btn-primary" disabled={conversation.status !== "human" || !text.trim()}>
            Send
          </button>
        </form>
        <div className="px-3 pb-3">
          <ErrorNote message={error} />
        </div>
      </section>
      <aside className="flex h-fit flex-col gap-4">
      {brief && (
        <section className="card space-y-2 border-accent p-4 text-sm" aria-label="AI brief">
          <div className="flex items-center justify-between">
            <h2 className="label">✨ AI brief</h2>
            <span className="text-xs">{MOOD[brief.mood]}</span>
          </div>
          <p>{brief.summary}</p>
          {brief.customer_wants && (
            <p>
              <span className="text-muted">Wants: </span>
              {brief.customer_wants}
            </p>
          )}
          {brief.details.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
              {brief.details.map((d) => (
                <div key={d.label} className="contents">
                  <dt className="text-muted">{d.label}</dt>
                  <dd className="break-words">{d.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {brief.next_step && (
            <p className="text-xs">
              <span className="text-muted">Next step: </span>
              {brief.next_step}
            </p>
          )}
          <div className="rounded-md bg-bg p-2">
            <p className="text-[10px] uppercase tracking-wide text-muted">Suggested reply · {brief.language_name}</p>
            <p className="mt-1 whitespace-pre-wrap">{brief.suggested_reply}</p>
          </div>
          <button className="btn-primary w-full" onClick={() => applySuggestion(brief.suggested_reply)} disabled={conversation.status === "opted_out"}>
            {conversation.status === "bot" ? "Take over and use this reply" : "Use this reply"}
          </button>
        </section>
      )}
      <section className="card space-y-2 p-4 text-sm">
        <h2 className="label">In the CRM</h2>
        {!lookup && <p className="text-muted">No CRM record yet.</p>}
        <ErrorNote message={crm.error} />
        {crm.data && !crm.data.contact && <p className="text-muted">No CRM record yet.</p>}
        {crm.data?.contact && (
          <>
            <p className="font-medium">{crm.data.contact.name ?? "Unnamed"}</p>
            {crm.data.contact.email && <p className="text-muted">{crm.data.contact.email}</p>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
              {Object.entries(crm.data.contact.attributes).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted">{k}</dt>
                  <dd className="break-words">{String(v)}</dd>
                </div>
              ))}
            </dl>
            {crm.data.deals.map((d) => (
              <p key={d.id} className="flex items-center justify-between gap-2 border-t border-line pt-2">
                <span className="truncate">{d.title}</span>
                <StagePill stage={d.stage ?? d.providerStage} />
              </p>
            ))}
          </>
        )}
      </section>
      </aside>
    </div>
  );
}
