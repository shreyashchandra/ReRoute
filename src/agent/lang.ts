export type Lang = 'en' | 'hinglish' | 'hi' | 'ta';
export const LANGS: Lang[] = ['en', 'hinglish', 'hi', 'ta'];

const TAMIL = /[\u0B80-\u0BFF]/;
const DEVANAGARI = /[\u0900-\u097F]/;

// Romanised Hindi words that rarely appear in English text.
const HINGLISH_WORDS = new Set(
  `hai hain nahi nahin haan han ha chahiye karo kariye kijiye kya kyu kyun mein mai main tha thi toh bhej bhejo bhejna bhejiye lunga lungi
  galat sahi ghar aaj kal parso parson narso subah sham shaam dopahar dopehar bhaiya bhai jao aao aana batao accha achha acha pehle phir
  kar wapas vapas maine kiya band dimaag khao pagal bekaar bekar tum aap log hoon hu sakta sakti ab abhi ke ki ka paas pas mera meri
  mujhe hum nhi kro kro thik theek tik bilkul ji yaar kaun kab kaha kahan jeeta wala wali raha rahi diya dijiye matlab
  mere mera meri humko hume humein tumhara aapka aapki dena dedo dijiye batana bataiye aayega ayega aaega aayegi hoga hogi kidhar kyon
  kitna kitne paisa chahta chahti samjha samajh pata lena lelo rakh rakho karna kardo krdo hua hui gaya gayi abhi tak waise accha`
    .split(/\s+/)
    .filter(Boolean),
);
const AMBIGUOUS_EN = new Set(['main', 'ha', 'band', 'log', 'kar', 'ab', 'pas', 'hu', 'ji']);
const EN_FUNCTION_WORDS = new Set(
  'the a an is are was were be am i my me you your it this that to of in on at for with and or but please can could will would what when where why how do does did not have has'.split(' '),
);

/** Detects the language of one customer message. Returns null for messages with no signal (e.g. "STOP", "ok", a number). */
export function detectLang(text: string): Lang | null {
  if (TAMIL.test(text)) return 'ta';
  if (DEVANAGARI.test(text)) return 'hi';
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (!words.length) return null;
  let strong = 0;
  let weak = 0;
  for (const w of words) {
    if (HINGLISH_WORDS.has(w)) AMBIGUOUS_EN.has(w) ? weak++ : strong++;
  }
  if (strong >= 1 && strong + weak >= Math.min(2, words.length)) return 'hinglish';
  if (strong >= 1 && words.length <= 3) return 'hinglish';
  // One Hindi word among English nouns ("mere delivery info do?"): Hinglish unless English grammar words dominate.
  const english = words.filter((w) => EN_FUNCTION_WORDS.has(w)).length;
  if (strong >= 1 && strong >= english) return 'hinglish';
  const stripped = text.trim().toLowerCase().replace(/[^a-z]/g, '');
  if (['stop', 'ok', 'okay', 'yes', 'no', 'y', 'n'].includes(stripped)) return null;
  return 'en';
}

export function normalizeLang(l: string | null | undefined): Lang | null {
  if (!l) return null;
  const v = l.toLowerCase();
  if (v === 'en' || v === 'english') return 'en';
  if (v === 'hi' || v === 'hindi') return 'hi';
  if (v === 'ta' || v === 'tamil') return 'ta';
  if (v === 'hinglish' || v === 'hi-latn') return 'hinglish';
  return null;
}

/** Opening language when the NDR has no preference: a regional default, else English. */
export function defaultLangForCity(city: string | null | undefined): Lang {
  const c = (city ?? '').toLowerCase();
  if (['chennai', 'coimbatore', 'madurai', 'trichy', 'salem', 'tiruchirappalli'].includes(c)) return 'ta';
  if (['lucknow', 'patna', 'kanpur', 'varanasi', 'agra', 'jaipur', 'bhopal', 'indore'].includes(c)) return 'hi';
  if (['delhi', 'gurugram', 'gurgaon', 'noida', 'ghaziabad', 'faridabad', 'chandigarh'].includes(c)) return 'hinglish';
  return 'en';
}
