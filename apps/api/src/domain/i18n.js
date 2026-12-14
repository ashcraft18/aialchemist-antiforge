/**
 * Customer languages (multi-language support for automatic messages).
 *
 * The AI agent already replies in whatever language the customer writes. This module covers everything
 * around the agent: working out and remembering each customer's language, translating the automatic
 * messages (opt-out, welcome back, fallback) and accepting STOP / START in each language.
 * Stage messages are translated per domain template (templates/domains/*.json).
 *
 * Translations were written for the MVP; have a native speaker review them before production use.
 */

export const LANGUAGES = Object.freeze({
  en: 'English',
  hi: 'Hindi',
  hinglish: 'Hinglish (Hindi written in English letters)',
  mr: 'Marathi',
  ta: 'Tamil',
  te: 'Telugu',
  bn: 'Bengali',
  gu: 'Gujarati',
  kn: 'Kannada',
});
export const LANGUAGE_CODES = Object.freeze(Object.keys(LANGUAGES));
export const DEFAULT_LANGUAGE = 'en';

export const isLanguage = (code) => LANGUAGE_CODES.includes(code);

// Unicode blocks of the Indian scripts we support. Devanagari is shared by Hindi and Marathi.
const SCRIPTS = [
  ['deva', /[ऀ-ॿ]/g],
  ['bn', /[ঀ-৿]/g],
  ['gu', /[઀-૿]/g],
  ['ta', /[஀-௿]/g],
  ['te', /[ఀ-౿]/g],
  ['kn', /[ಀ-೿]/g],
];

// Words that are common in Marathi but not in Hindi (Devanagari text).
const MARATHI_MARKERS = new Set(['आहे', 'आहेत', 'मला', 'तुम्ही', 'तुमचा', 'तुमची', 'काय', 'कधी', 'करा', 'नाही', 'आणि', 'मध्ये']);

// Romanised Hindi function words. English-looking words ("me", "to", "so") are left out on purpose.
const HINGLISH_WORDS = new Set([
  'hai', 'hain', 'kya', 'ka', 'ki', 'ke', 'ko', 'se', 'mein', 'nahi', 'nahin', 'haan', 'ji', 'kab', 'kaise',
  'kitna', 'kitne', 'kitni', 'mujhe', 'aap', 'aapka', 'aapki', 'chahiye', 'karna', 'karo', 'kijiye', 'tha', 'thi',
  'bhi', 'toh', 'abhi', 'kal', 'aaj', 'kaun', 'kahan', 'kyun', 'accha', 'acha', 'theek', 'thik', 'batao', 'bataiye',
  'milega', 'hoga', 'wala', 'wali', 'yeh', 'woh', 'hum', 'humein', 'kuch',
]);

const words = (text) => text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];

/**
 * Detects the language of one message. `previous` is the language already stored for the customer.
 * Returns a language code, or null when the message gives no new evidence (e.g. "ok", "12", "yes"),
 * in which case the stored language should be kept.
 */
export function detectLanguage(text, previous = null) {
  const value = String(text ?? '');
  let best = null;
  let bestCount = 0;
  for (const [script, pattern] of SCRIPTS) {
    const count = value.match(pattern)?.length ?? 0;
    if (count > bestCount) [best, bestCount] = [script, count];
  }
  if (best && bestCount >= 2) {
    if (best !== 'deva') return best;
    if (words(value).some((w) => MARATHI_MARKERS.has(w))) return 'mr';
    return previous === 'mr' ? 'mr' : 'hi';
  }

  const latin = words(value).filter((w) => /^[a-z]+$/.test(w));
  if (!latin.length) return null;
  const hits = latin.filter((w) => HINGLISH_WORDS.has(w)).length;
  if (hits >= 2 || (hits >= 1 && latin.length <= 3)) return 'hinglish';
  // Plain English letters with no Hindi words: only decide when nothing is known yet,
  // so a Tamil customer typing "ok" keeps Tamil. The AI insights step corrects real switches.
  return previous ? null : 'en';
}

/** The customer's language after this message. */
export function resolveLanguage(previous, text) {
  return detectLanguage(text, previous) ?? previous ?? null;
}

// ---- Keywords (whole message only) ----

const KEYWORDS = {
  stop: {
    en: ['stop', 'unsubscribe'],
    hinglish: ['band', 'band karo', 'band kar do'],
    hi: ['बंद', 'बंद करो', 'बंद करें', 'रोकें'],
    mr: ['बंद करा', 'थांबवा'],
    ta: ['நிறுத்து', 'நிறுத்தவும்'],
    te: ['ఆపు', 'ఆపండి'],
    bn: ['বন্ধ', 'বন্ধ করুন', 'বন্ধ করো'],
    gu: ['બંધ', 'બંધ કરો'],
    kn: ['ನಿಲ್ಲಿಸಿ', 'ನಿಲ್ಲಿಸು'],
  },
  start: {
    en: ['start'],
    hinglish: ['shuru', 'shuru karo'],
    hi: ['शुरू', 'शुरू करो', 'शुरू करें'],
    mr: ['सुरू', 'सुरू करा'],
    ta: ['தொடங்கு', 'தொடங்கவும்'],
    te: ['ప్రారంభించు', 'ప్రారంభించండి'],
    bn: ['শুরু', 'শুরু করুন'],
    gu: ['શરૂ', 'શરૂ કરો'],
    kn: ['ಪ್ರಾರಂಭಿಸಿ', 'ಶುರು'],
  },
  resume: { en: ['resume'] },
};

const normalizeKeyword = (text) =>
  String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.!?,।॥]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const KEYWORD_INDEX = new Map();
for (const [kind, byLanguage] of Object.entries(KEYWORDS)) {
  for (const [language, phrases] of Object.entries(byLanguage)) {
    for (const phrase of phrases) KEYWORD_INDEX.set(normalizeKeyword(phrase), { kind, language });
  }
}

/**
 * Matches a whole message against the STOP / START / RESUME keywords of every language.
 * Returns { kind, language } where language is the one to answer in, or null.
 */
export function matchKeyword(text, previous = null) {
  const hit = KEYWORD_INDEX.get(normalizeKeyword(text));
  if (!hit) return null;
  let language = hit.language;
  if (language === 'en' && previous) language = previous; // English keyword, but keep the customer's language
  if (language === 'hi' && previous === 'mr') language = 'mr'; // "बंद" is the same word in Marathi
  return { kind: hit.kind, language };
}

// ---- Automatic messages ----

const SYSTEM_MESSAGES = {
  opt_out: {
    en: "You're unsubscribed and won't get more messages from {{business}}. Send START if you want to talk to us again.",
    hinglish: 'Aapko unsubscribe kar diya gaya hai, ab {{business}} se aur messages nahi aayenge. Dobara baat karni ho to START bhejiye.',
    hi: 'आपको अनसब्सक्राइब कर दिया गया है, अब आपको {{business}} से और संदेश नहीं मिलेंगे। फिर से बात करने के लिए START या शुरू भेजें।',
    mr: 'तुमचे सदस्यत्व रद्द केले आहे, आता तुम्हाला {{business}} कडून आणखी संदेश येणार नाहीत. पुन्हा बोलायचे असल्यास START किंवा सुरू पाठवा.',
    ta: 'நீங்கள் குழுவிலகிவிட்டீர்கள். இனி {{business}} இடமிருந்து செய்திகள் வராது. மீண்டும் பேச START அல்லது தொடங்கு என்று அனுப்பவும்.',
    te: 'మీరు అన్‌సబ్‌స్క్రైబ్ అయ్యారు. ఇకపై {{business}} నుండి మెసేజ్‌లు రావు. మళ్ళీ మాట్లాడాలంటే START లేదా ప్రారంభించు అని పంపండి.',
    bn: 'আপনার সদস্যতা বাতিল করা হয়েছে, এখন থেকে {{business}} থেকে আর কোনো মেসেজ আসবে না। আবার কথা বলতে চাইলে START বা শুরু পাঠান।',
    gu: 'તમે અનસબ્સ્ક્રાઇબ થઈ ગયા છો, હવે તમને {{business}} તરફથી વધુ મેસેજ નહીં મળે. ફરી વાત કરવા માટે START અથવા શરૂ મોકલો.',
    kn: 'ನೀವು ಅನ್‌ಸಬ್‌ಸ್ಕ್ರೈಬ್ ಆಗಿದ್ದೀರಿ, ಇನ್ನು ಮುಂದೆ {{business}} ನಿಂದ ಸಂದೇಶಗಳು ಬರುವುದಿಲ್ಲ. ಮತ್ತೆ ಮಾತನಾಡಲು START ಅಥವಾ ಪ್ರಾರಂಭಿಸಿ ಎಂದು ಕಳುಹಿಸಿ.',
  },
  opt_in: {
    en: 'Welcome back to {{business}}! How can we help you today?',
    hinglish: '{{business}} mein aapka phir se swagat hai! Aaj hum aapki kya madad kar sakte hain?',
    hi: '{{business}} में आपका फिर से स्वागत है! आज हम आपकी क्या मदद कर सकते हैं?',
    mr: '{{business}} मध्ये तुमचे पुन्हा स्वागत आहे! आज आम्ही तुमची काय मदत करू शकतो?',
    ta: '{{business}}-க்கு மீண்டும் வரவேற்கிறோம்! இன்று நாங்கள் உங்களுக்கு எப்படி உதவலாம்?',
    te: '{{business}}కి తిరిగి స్వాగతం! ఈరోజు మేము మీకు ఎలా సహాయం చేయగలం?',
    bn: '{{business}}-এ আবার স্বাগতম! আজ আমরা আপনাকে কীভাবে সাহায্য করতে পারি?',
    gu: '{{business}} માં ફરી સ્વાગત છે! આજે અમે તમારી શું મદદ કરી શકીએ?',
    kn: '{{business}} ಗೆ ಮತ್ತೆ ಸ್ವಾಗತ! ಇಂದು ನಾವು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು?',
  },
  fallback: {
    en: "Sorry, I'm having trouble replying right now. Someone from our team will get back to you shortly.",
    hinglish: 'Sorry, abhi reply karne mein dikkat aa rahi hai. Hamari team ka koi member jaldi aapse contact karega.',
    hi: 'क्षमा करें, अभी जवाब देने में दिक्कत आ रही है। हमारी टीम का कोई सदस्य जल्द ही आपसे संपर्क करेगा।',
    mr: 'माफ करा, आत्ता उत्तर देण्यात अडचण येत आहे. आमच्या टीममधील कोणीतरी लवकरच तुमच्याशी संपर्क साधेल.',
    ta: 'மன்னிக்கவும், இப்போது பதில் அளிப்பதில் சிக்கல் உள்ளது. எங்கள் குழுவில் ஒருவர் விரைவில் உங்களைத் தொடர்புகொள்வார்.',
    te: 'క్షమించండి, ప్రస్తుతం సమాధానం ఇవ్వడంలో ఇబ్బంది ఉంది. మా బృందంలో ఒకరు త్వరలో మిమ్మల్ని సంప్రదిస్తారు.',
    bn: 'দুঃখিত, এখন উত্তর দিতে সমস্যা হচ্ছে। আমাদের টিমের কেউ শীঘ্রই আপনার সাথে যোগাযোগ করবেন।',
    gu: 'માફ કરશો, હમણાં જવાબ આપવામાં મુશ્કેલી આવી રહી છે. અમારી ટીમમાંથી કોઈ જલ્દી તમારો સંપર્ક કરશે.',
    kn: 'ಕ್ಷಮಿಸಿ, ಈಗ ಉತ್ತರಿಸಲು ತೊಂದರೆಯಾಗುತ್ತಿದೆ. ನಮ್ಮ ತಂಡದ ಯಾರಾದರೂ ಶೀಘ್ರದಲ್ಲೇ ನಿಮ್ಮನ್ನು ಸಂಪರ್ಕಿಸುತ್ತಾರೆ.',
  },
  // Sent when the customer seems unhappy and the conversation is moved to a person automatically.
  handoff: {
    en: "I'm sorry this hasn't been easy. I've asked someone from the {{business}} team to take over, and they will reply here shortly.",
    hinglish: 'Sorry, aapko pareshani hui. Maine {{business}} team ke kisi member ko bola hai, woh jaldi yahin reply karenge.',
    hi: 'हमें खेद है कि आपको परेशानी हुई। मैंने {{business}} टीम के किसी सदस्य से बात करने को कहा है, वे जल्द ही यहीं जवाब देंगे।',
    mr: 'तुम्हाला त्रास झाला याबद्दल क्षमस्व. मी {{business}} टीममधील कोणालातरी सांगितले आहे, ते लवकरच इथेच उत्तर देतील.',
    ta: 'உங்களுக்கு சிரமம் ஏற்பட்டதற்கு வருந்துகிறோம். {{business}} குழுவில் ஒருவரிடம் தெரிவித்துள்ளேன், அவர் விரைவில் இங்கே பதில் அளிப்பார்.',
    te: 'మీకు ఇబ్బంది కలిగినందుకు క్షమించండి. {{business}} బృందంలో ఒకరికి తెలియజేశాను, వారు త్వరలో ఇక్కడే సమాధానం ఇస్తారు.',
    bn: 'আপনার অসুবিধার জন্য আমরা দুঃখিত। আমি {{business}} টিমের একজনকে জানিয়েছি, তিনি শীঘ্রই এখানেই উত্তর দেবেন।',
    gu: 'તમને તકલીફ પડી તે બદલ માફ કરશો. મેં {{business}} ટીમમાંથી કોઈને જણાવ્યું છે, તેઓ જલ્દી અહીં જ જવાબ આપશે.',
    kn: 'ನಿಮಗೆ ತೊಂದರೆಯಾಗಿದ್ದಕ್ಕೆ ಕ್ಷಮಿಸಿ. {{business}} ತಂಡದ ಒಬ್ಬರಿಗೆ ತಿಳಿಸಿದ್ದೇನೆ, ಅವರು ಶೀಘ್ರದಲ್ಲೇ ಇಲ್ಲಿಯೇ ಉತ್ತರಿಸುತ್ತಾರೆ.',
  },
};

export const SYSTEM_MESSAGE_KEYS = Object.freeze(Object.keys(SYSTEM_MESSAGES));

/** Picks the text for a language from a { code: text } map, falling back to English. */
export function pickTranslation(texts, language) {
  if (typeof texts === 'string') return texts;
  if (!texts) return undefined;
  return texts[language] ?? texts[DEFAULT_LANGUAGE];
}

/** An automatic message in the customer's language (unrendered: {{placeholders}} intact). */
export function systemMessage(key, language) {
  const texts = SYSTEM_MESSAGES[key];
  if (!texts) throw new Error(`Unknown system message "${key}"`);
  return pickTranslation(texts, language);
}

/** Exposed for tests: every message map, to check that each language is covered. */
export const _systemMessages = SYSTEM_MESSAGES;
