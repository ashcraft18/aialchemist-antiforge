"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import type { Message } from "@/lib/types";

function newSession() {
  return `web-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

/** Reuses this browser's playground session for the business so a refresh keeps the conversation. */
function loadSession(storageKey: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const existing = localStorage.getItem(storageKey);
    if (existing) return existing;
    const created = newSession();
    localStorage.setItem(storageKey, created);
    return created;
  } catch {
    return newSession();
  }
}

/** Web chat channel: same agent, same CRM, no phone needed. Goes API → n8n → API like WhatsApp does. */
export default function Playground() {
  const { id } = useParams<{ id: string }>();
  const storageKey = `af-playground-${id}`;
  const [session, setSession] = useState<string | null>(() => loadSession(storageKey));
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const transcript = useApi<{ messages: (Message & { status: string })[] }>(session ? `tenants/${id}/chat/${session}` : null, 1500);
  const bottom = useRef<HTMLDivElement>(null);
  const messages = transcript.data?.messages ?? [];
  const last = messages.at(-1);
  // The AI is answering while the newest message is the customer's and the bot (not a person) handles the chat.
  const waiting = last?.direction === "in" && last.status === "bot";

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || !session) return;
    setError(null);
    try {
      await api(`tenants/${id}/chat`, { method: "POST", body: { session_id: session, text, ...(name ? { name } : {}) } });
      setText("");
      transcript.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function reset() {
    const s = newSession();
    try {
      localStorage.setItem(storageKey, s);
    } catch {}
    setSession(s);
    transcript.setData(null);
  }

  return (
    <div className="mx-auto grid max-w-2xl gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm text-muted">Chat as a customer on the website channel. Conversations show up in the Inbox and CRM like WhatsApp ones.</p>
        <button className="btn-ghost" onClick={reset}>
          New conversation
        </button>
      </div>
      <div className="card flex h-[520px] flex-col">
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-4">
          {messages.length === 0 && <p className="m-auto text-sm text-muted">Say hello to start.</p>}
          {messages.map((m) => (
            <div key={m.id} className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm ${m.direction === "in" ? "self-end bg-accent text-accent-ink" : "self-start bg-bg"}`}>
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
            </div>
          ))}
          {waiting && <div className="self-start rounded-2xl bg-bg px-3.5 py-2 text-sm text-muted">typing…</div>}
          {last?.status === "human" && <p className="self-center text-xs text-human">A team member is handling this chat.</p>}
          <div ref={bottom} />
        </div>
        <form onSubmit={send} className="flex flex-wrap gap-2 border-t border-line p-3">
          <label htmlFor="pg-name" className="sr-only">
            Your name
          </label>
          <input id="pg-name" className="input w-32 flex-none" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
          <label htmlFor="pg-text" className="sr-only">
            Message
          </label>
          <input id="pg-text" className="input min-w-0 flex-1" placeholder="Type a message" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn-primary" disabled={!text.trim()}>
            Send
          </button>
        </form>
      </div>
      <ErrorNote message={error} />
    </div>
  );
}
