/**
 * Minimal fetch double for adapter contract tests.
 * routes: [{ method, path: RegExp, status = 200, body | (call) => body }]
 * Unmatched requests fail the test loudly.
 */
export function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const u = new URL(url);
    let body;
    if (init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call = { method, url: u, path: u.pathname + u.search, headers: init.headers ?? {}, body };
    calls.push(call);
    const route = routes.find((r) => r.method === method && r.path.test(call.path) && !(r.once && r.used));
    if (!route) throw new Error(`Unexpected request: ${method} ${call.path}`);
    route.used = true;
    const status = route.status ?? 200;
    const payload = typeof route.body === 'function' ? route.body(call) : route.body;
    return new Response(payload === undefined ? null : JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  fn.calls = calls;
  return fn;
}
