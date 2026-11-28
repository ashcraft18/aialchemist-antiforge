import { cookies } from "next/headers";
import { callApi, SESSION_COOKIE } from "@/server/backend";

/** Sign in: checks the API key against the API, then stores it in an httpOnly cookie. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { key?: unknown };
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!key) return Response.json({ error: { message: "Enter your API key." } }, { status: 400 });

  let res: Response;
  try {
    res = await callApi("/v1/me", key);
  } catch {
    return Response.json({ error: { message: "The AntiForge API is unreachable. Check API_URL." } }, { status: 502 });
  }
  if (res.status === 401) return Response.json({ error: { message: "That API key is not valid." } }, { status: 401 });
  if (!res.ok) return Response.json({ error: { message: `The API returned ${res.status}.` } }, { status: 502 });

  const { principal } = await res.json();
  if (principal.role === "service") {
    return Response.json({ error: { message: "Service keys are for n8n and cannot sign in." } }, { status: 403 });
  }
  (await cookies()).set(SESSION_COOKIE, key, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return Response.json({ principal });
}

/** Sign out. */
export async function DELETE() {
  (await cookies()).delete(SESSION_COOKIE);
  return new Response(null, { status: 204 });
}
