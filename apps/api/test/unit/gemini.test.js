import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { createAi } from '../../src/ai/gemini.js';
import { HttpError } from '../../src/http/errors.js';

const schema = z.object({ answer: z.string() });
const reply = (text, status = 200) => async () =>
  new Response(JSON.stringify(status === 200 ? { candidates: [{ content: { parts: [{ text }] } }] } : { error: { message: text } }), { status });

describe('Gemini client', () => {
  it('is off without a key, and says how to turn it on', async () => {
    const ai = createAi({ apiKey: undefined, fetch: reply('{}') });
    assert.equal(ai.configured, false);
    await assert.rejects(ai.json({ system: 's', user: 'u', schema }), (err) => err instanceof HttpError && err.status === 503 && /GEMINI_API_KEY/.test(err.message));
  });

  it('sends a JSON-mode request and validates the answer', async () => {
    let sent;
    const ai = createAi({
      apiKey: 'k-0123456789',
      model: 'models/gemini-x',
      baseUrl: 'https://example.test/',
      fetch: async (url, init) => {
        sent = { url, init };
        return reply('{"answer":"42"}')();
      },
    });
    assert.equal(ai.model, 'gemini-x');
    assert.deepEqual(await ai.json({ system: 'sys', user: 'question', schema }), { answer: '42' });
    assert.equal(sent.url, 'https://example.test/v1beta/models/gemini-x:generateContent');
    assert.equal(sent.init.headers['x-goog-api-key'], 'k-0123456789');
    const body = JSON.parse(sent.init.body);
    assert.equal(body.systemInstruction.parts[0].text, 'sys');
    assert.equal(body.contents[0].parts[0].text, 'question');
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
  });

  it('accepts answers wrapped in a code fence', async () => {
    const ai = createAi({ apiKey: 'k-0123456789', fetch: reply('```json\n{"answer":"ok"}\n```') });
    assert.deepEqual(await ai.json({ system: 's', user: 'u', schema }), { answer: 'ok' });
  });

  it('maps provider and answer problems to clear errors', async () => {
    const codeOf = async (fetch) => {
      try {
        await createAi({ apiKey: 'k-0123456789', fetch }).json({ system: 's', user: 'u', schema });
      } catch (err) {
        return `${err.status} ${err.code}`;
      }
      return 'no error';
    };
    assert.equal(await codeOf(reply('quota', 429)), '429 ai_rate_limited');
    assert.equal(await codeOf(reply('bad key', 400)), '502 ai_error');
    assert.equal(await codeOf(reply('plain words')), '502 ai_bad_answer');
    assert.equal(await codeOf(reply('{"other":1}')), '502 ai_bad_answer');
    assert.equal(await codeOf(reply('')), '502 ai_empty');
    assert.equal(
      await codeOf(async () => {
        throw new Error('ECONNREFUSED');
      }),
      '502 ai_unreachable',
    );
  });
});
