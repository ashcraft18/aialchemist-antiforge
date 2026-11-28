import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { callApi, SESSION_COOKIE } from "@/server/backend";

/**
 * Browser → AntiForge API proxy. Adds the signed-in user's key from the httpOnly cookie,
 * so RBAC and tenant isolation are enforced by the API for each user.
 * Agent (n8n) and webhook endpoints are not reachable from the browser.
 */
const BLOCKED = new Set(["agent", "webhooks"]);

async function proxy(request: NextRequest, ctx: RouteContext<"/api/af/[...path]">) {
  const { path } = await ctx.params;
  if (!path.length || BLOCKED.has(path[0]) || path.some((p) => p === ".." || p === ".")) {
    return Response.json({ error: { message: "Not found" } }, { status: 404 });
  }
  const key = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!key) return Response.json({ error: { code: "unauthorized", message: "Sign in first." } }, { status: 401 });

  const target = `/v1/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`;
  const hasBody = !["GET", "HEAD", "DELETE"].includes(request.method);
  let res: Response;
  try {
    res = await callApi(target, key, { method: request.method, body: hasBody ? await request.text() : undefined });
  } catch {
    return Response.json({ error: { message: "The AntiForge API is unreachable." } }, { status: 502 });
  }
  return new Response(res.status === 204 ? null : res.body, {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
