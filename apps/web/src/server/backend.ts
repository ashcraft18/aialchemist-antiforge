import "server-only";

/** Server-only access to the AntiForge API. The browser never sees API_URL or any API key. */
export const SESSION_COOKIE = "af_key";

export function apiUrl(): string {
  const url = process.env.API_URL;
  if (!url) throw new Error("API_URL is not set. Point it at the AntiForge API, e.g. http://localhost:4000");
  return url.replace(/\/+$/, "");
}

export async function callApi(path: string, key: string, init: RequestInit = {}) {
  return fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-api-key": key, ...(init.headers ?? {}) },
    cache: "no-store",
  });
}
