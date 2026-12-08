import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  _systemMessages,
  detectLanguage,
  LANGUAGE_CODES,
  matchKeyword,
  resolveLanguage,
  systemMessage,
} from '../../src/domain/i18n.js';
import { loadTemplates, renderMessage, stageMessage } from '../../src/domain/templates.js';

const templatesDir = fileURLToPath(new URL('../../../../templates/domains', import.meta.url));
const placeholders = (text) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

describe('language detection', () => {
  it('recognises each Indian script', () => {
    assert.equal(detectLanguage('சனிக்கிழமை ஸ்லாட் இருக்கா?'), 'ta');
    assert.equal(detectLanguage('శనివారం స్లాట్ ఉందా?'), 'te');
    assert.equal(detectLanguage('শনিবার কোনো স্লট আছে?'), 'bn');
    assert.equal(detectLanguage('શનિવારે સ્લોટ છે?'), 'gu');
    assert.equal(detectLanguage('ಶನಿವಾರ ಸ್ಲಾಟ್ ಇದೆಯಾ?'), 'kn');
    assert.equal(detectLanguage('शनिवार को स्लॉट है?'), 'hi');
  });

  it('tells Marathi from Hindi in Devanagari', () => {
    assert.equal(detectLanguage('शनिवारी स्लॉट आहे का?'), 'mr');
    assert.equal(detectLanguage('ठीक', 'mr'), 'mr'); // no marker: keep Marathi
    assert.equal(detectLanguage('ठीक', 'hi'), 'hi');
  });

  it('spots Hinglish and English in Latin letters', () => {
    assert.equal(detectLanguage('Saturday ko haircut ka slot hai?'), 'hinglish');
    assert.equal(detectLanguage('haan ji'), 'hinglish');
    assert.equal(detectLanguage('How much is a haircut?'), 'en');
  });

  it('keeps the known language for short, neutral replies', () => {
    assert.equal(detectLanguage('ok', 'ta'), null);
    assert.equal(detectLanguage('12', 'te'), null);
    assert.equal(resolveLanguage('ta', 'ok'), 'ta');
    assert.equal(resolveLanguage('ta', 'tuesday 4pm'), 'ta');
    assert.equal(resolveLanguage(null, 'yes'), 'en');
    assert.equal(resolveLanguage('en', 'சரி நன்றி'), 'ta');
  });
});

describe('keywords', () => {
  it('matches STOP and START in every supported language, whole message only', () => {
    assert.deepEqual(matchKeyword('STOP'), { kind: 'stop', language: 'en' });
    assert.deepEqual(matchKeyword('Stop.'), { kind: 'stop', language: 'en' });
    assert.deepEqual(matchKeyword('बंद करो'), { kind: 'stop', language: 'hi' });
    assert.deepEqual(matchKeyword('band karo'), { kind: 'stop', language: 'hinglish' });
    assert.deepEqual(matchKeyword('நிறுத்து'), { kind: 'stop', language: 'ta' });
    assert.deepEqual(matchKeyword('শুরু'), { kind: 'start', language: 'bn' });
    assert.deepEqual(matchKeyword('resume'), { kind: 'resume', language: 'en' });
    assert.equal(matchKeyword('please stop calling me'), null);
    assert.equal(matchKeyword('hi'), null);
  });

  it('answers an English keyword in the customer’s language, and Devanagari "बंद" in Marathi for Marathi customers', () => {
    assert.deepEqual(matchKeyword('STOP', 'ta'), { kind: 'stop', language: 'ta' });
    assert.deepEqual(matchKeyword('बंद', 'mr'), { kind: 'stop', language: 'mr' });
  });
});

describe('translations', () => {
  it('covers every automatic message in every language, keeping the placeholders', () => {
    for (const [key, texts] of Object.entries(_systemMessages)) {
      for (const code of LANGUAGE_CODES) {
        assert.ok(texts[code], `${key} has no ${code} text`);
        assert.deepEqual(placeholders(texts[code]), placeholders(texts.en), `${key}.${code} placeholders`);
      }
    }
    assert.match(systemMessage('fallback', 'unknown-code'), /^Sorry/);
  });

  it('covers every stage message of every template in every language', async () => {
    const templates = await loadTemplates(templatesDir);
    for (const tpl of templates.values()) {
      for (const [stage, texts] of Object.entries(tpl.stage_messages)) {
        for (const code of LANGUAGE_CODES) {
          const text = stageMessage(tpl, stage, code);
          assert.ok(text && text !== texts.en || code === 'en', `${tpl.id}.${stage} has no ${code} text`);
          // Every translation must still name the business, so the customer knows who wrote.
          assert.ok(placeholders(text).includes('business'), `${tpl.id}.${stage}.${code} lost {{business}}`);
        }
      }
    }
  });

  it('falls back to English for an untranslated language and for plain-string messages', () => {
    const tpl = { stage_messages: { booked: { en: 'Booked', hi: 'बुक' }, won: 'Thanks' } };
    assert.equal(stageMessage(tpl, 'booked', 'hi'), 'बुक');
    assert.equal(stageMessage(tpl, 'booked', 'ta'), 'Booked');
    assert.equal(stageMessage(tpl, 'booked', null), 'Booked');
    assert.equal(stageMessage(tpl, 'won', 'hi'), 'Thanks');
    assert.equal(stageMessage(tpl, 'lost', 'hi'), undefined);
  });

  it('tidies punctuation when the customer name is unknown', () => {
    assert.equal(renderMessage('{{business}} आने के लिए धन्यवाद, {{customer_name}}। आगे', { business: 'Glow' }), 'Glow आने के लिए धन्यवाद। आगे');
    assert.equal(renderMessage('Thank you for visiting {{business}}, {{customer_name}}. Bye', { business: 'Glow' }), 'Thank you for visiting Glow. Bye');
  });
});
