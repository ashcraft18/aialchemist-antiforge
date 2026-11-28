"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ErrorNote } from "@/components/ui";

export default function LoginPage() {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key }),
    });
    setBusy(false);
    if (res.ok) router.push("/");
    else setError((await res.json()).error?.message ?? "Sign-in failed.");
  }

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <span aria-hidden className="inline-block h-5 w-5 rounded-sm bg-accent" />
          AntiForge
        </div>
        <p className="text-sm text-muted">
          Sign in with the API key you got at onboarding. Platform admins use the bootstrap key from the server&apos;s
          environment.
        </p>
        <div>
          <label htmlFor="key" className="label">
            API key
          </label>
          <input id="key" type="password" autoComplete="off" className="input font-mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="afk_…" />
        </div>
        <ErrorNote message={error} />
        <button className="btn-primary w-full" disabled={busy || !key}>
          {busy ? "Checking…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
