import { HttpError, unavailable } from '../http/errors.js';

/**
 * Small Gemini client for the API's own AI features (business setup, staff co-pilot).
 * The customer-facing agent still runs in n8n; this is for features that need one structured answer.
 *
 * `json()` asks for a JSON reply and validates it with a zod schema, so callers get typed data or an error,
 * never free text. Without GEMINI_API_KEY every call fails with 503, and the rest of the API works as before.
 */
export function createAi({ apiKey, model = 'gemini-3.5-flash-lite', baseUrl = 'https://generativelanguage.googleapis.com', fetch: fetchImpl = globalThis.fetch, logger }) {
  const configured = Boolean(apiKey);
  const modelId = String(model).replace(/^models\//, '');
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;

  async function generate({ system, user }) {
    if (!configured) throw unavailable('AI features need GEMINI_API_KEY in the API environment.');
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          // Temperature stays at the model default: Gemini 3 models are tuned for it.
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (err) {
      throw new HttpError(502, 'ai_unreachable', `The AI service is unreachable: ${err.message}`);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = body?.error?.message ?? `status ${res.status}`;
      logger?.warn({ status: res.status, detail }, 'gemini request failed');
      const code = res.status === 429 ? 'ai_rate_limited' : 'ai_error';
      throw new HttpError(res.status === 429 ? 429 : 502, code, `The AI service returned an error: ${detail}`);
    }
    const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text) throw new HttpError(502, 'ai_empty', 'The AI service returned no answer. Try again.');
    return text;
  }

  return {
    configured,
    model: modelId,

    /** Returns the model's JSON answer parsed and validated by `schema` (zod). */
    async json({ system, user, schema }) {
      const text = await generate({ system, user });
      let data;
      try {
        data = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
      } catch {
        throw new HttpError(502, 'ai_bad_answer', 'The AI answer was not valid JSON. Try again.');
      }
      const parsed = schema.safeParse(data);
      if (!parsed.success) {
        logger?.warn({ issues: parsed.error.issues.slice(0, 5) }, 'gemini answer did not match the schema');
        throw new HttpError(502, 'ai_bad_answer', 'The AI answer was incomplete. Try again.');
      }
      return parsed.data;
    },
  };
}
