"use client";

import { useParams } from "next/navigation";
import { Empty, ErrorNote, StagePill, timeAgo } from "@/components/ui";
import { useApi } from "@/lib/api";
import { STAGES } from "@/lib/types";

type Stats = {
  kpi: { conversations: number; leads_in_crm: number; booked: number; handoffs: number; opted_out: number; avg_lead_score: number | null };
  funnel: { stage: string; n: number }[];
  intents: { intent: string; n: number }[];
  hot_leads: { id: string; customer_name: string | null; customer_id: string; channel: string; lead_score: number; stage: string; last_message_at: string }[];
};

export default function Insights() {
  const { id } = useParams<{ id: string }>();
  const stats = useApi<Stats>(`tenants/${id}/stats`, 10000);
  if (stats.error) return <ErrorNote message={stats.error} />;
  if (!stats.data) return null;
  const { kpi, funnel, intents, hot_leads: hot } = stats.data;
  if (kpi.conversations === 0) return <Empty title="No conversations yet">Insights appear once customers start chatting.</Empty>;

  const byStage = Object.fromEntries(funnel.map((f) => [f.stage, f.n]));
  const maxStage = Math.max(1, ...funnel.map((f) => f.n));
  const maxIntent = Math.max(1, ...intents.map((i) => i.n));
  const tiles: [string, string | number][] = [
    ["Conversations", kpi.conversations],
    ["Leads in CRM", kpi.leads_in_crm],
    ["Booked or won", kpi.booked],
    ["Waiting for a person", kpi.handoffs],
    ["Avg lead score", kpi.avg_lead_score ?? "–"],
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles.map(([label, value]) => (
          <div key={label} className="card p-4">
            <div className="text-2xl font-semibold tabular-nums">{value}</div>
            <div className="text-xs text-muted">{label}</div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-2 p-4">
          <h2 className="label">Pipeline</h2>
          {STAGES.map((s) => (
            <div key={s} className="grid grid-cols-[84px_minmax(0,1fr)_32px] items-center gap-2 text-sm">
              <span className="capitalize">{s}</span>
              <div className="h-2.5 rounded bg-bg">
                <div className="h-2.5 rounded bg-accent" style={{ width: `${((byStage[s] ?? 0) / maxStage) * 100}%` }} />
              </div>
              <span className="text-right tabular-nums text-muted">{byStage[s] ?? 0}</span>
            </div>
          ))}
        </section>
        <section className="card space-y-2 p-4">
          <h2 className="label">What customers want</h2>
          {intents.length === 0 && <p className="text-sm text-muted">Intent appears after the AI has replied.</p>}
          {intents.map((i) => (
            <div key={i.intent} className="grid grid-cols-[100px_minmax(0,1fr)_32px] items-center gap-2 text-sm">
              <span className="truncate capitalize">{i.intent}</span>
              <div className="h-2.5 rounded bg-bg">
                <div className="h-2.5 rounded bg-bot" style={{ width: `${(i.n / maxIntent) * 100}%` }} />
              </div>
              <span className="text-right tabular-nums text-muted">{i.n}</span>
            </div>
          ))}
        </section>
      </div>
      <section className="card p-4">
        <h2 className="label">Hot leads (score 70+)</h2>
        {hot.length === 0 && <p className="text-sm text-muted">None yet.</p>}
        <ul className="divide-y divide-line">
          {hot.map((h) => (
            <li key={h.id} className="flex items-center gap-3 py-2 text-sm">
              <span className="w-10 font-semibold tabular-nums text-accent">{h.lead_score}</span>
              <span className="min-w-0 flex-1 truncate">{h.customer_name || (h.channel === "whatsapp" ? `+${h.customer_id}` : "Web visitor")}</span>
              <StagePill stage={h.stage} />
              <span className="text-xs text-muted">{timeAgo(h.last_message_at)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
