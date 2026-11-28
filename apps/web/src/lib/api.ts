"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

/** Calls the AntiForge API through the /api/af proxy (which adds the signed-in user's key). */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/af/${path.replace(/^\/+/, "")}`, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.message ?? `Request failed (${res.status})`, err.details);
  }
  return data as T;
}

type State<T> = { path: string | null; data: T | null; error: string | null };

/** Loads `path`, reloads it every `intervalMs` (0 = once), and sends the user to /login when the session is gone. */
export function useApi<T>(path: string | null, intervalMs = 0) {
  const router = useRouter();
  const [state, setState] = useState<State<T>>({ path: null, data: null, error: null });
  const latest = useRef(path);
  useEffect(() => {
    latest.current = path;
  }, [path]);

  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api<T>(path);
      if (latest.current === path) setState({ path, data, error: null });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        router.replace("/login");
        return;
      }
      if (latest.current === path) {
        setState((s) => ({ path, data: s.path === path ? s.data : null, error: e instanceof Error ? e.message : String(e) }));
      }
    }
  }, [path, router]);

  useEffect(() => {
    if (!path) return;
    void reload();
    if (!intervalMs) return;
    const timer = setInterval(reload, intervalMs);
    return () => clearInterval(timer);
  }, [path, intervalMs, reload]);

  const current = state.path === path;
  const setData = useCallback((data: T | null) => setState({ path, data, error: null }), [path]);
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: Boolean(path) && !current,
    reload,
    setData,
  };
}
