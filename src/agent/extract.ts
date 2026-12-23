import { istHour, istWeekday } from '../clock.js';

export type Slot = 'morning' | 'afternoon' | 'evening';

export interface AddressParts {
  line1?: string;
  landmark?: string;
  pincode?: string;
}

/** Everything the rules could read from one customer message. */
export interface Signals {
  stop: boolean;
  abuse: boolean;
  discount: boolean;
  human: boolean;
  offTopic: boolean;
  /** Asking what this is about / order details / where the parcel is. */
  status: boolean;
  yes: boolean;
  no: boolean;
  rto: boolean;
  prepaid: boolean;
  cashIssue: boolean;
  wantsDelivery: boolean;
  dayOffset?: number;
  slot?: Slot;
  /** An exact clock time the customer asked for ("1:30 PM"). The TMS only books slots. */
  clockTime?: string;
  addressIntent: boolean;
  address: AddressParts;
  /** A pincode-looking number anywhere in the text (5-7 digits). */
  pincode?: string;
}

const lc = (s: string) => s.toLowerCase().normalize('NFC');
const any = (text: string, patterns: (RegExp | string)[]) =>
  patterns.some((p) => (typeof p === 'string' ? text.includes(p) : p.test(text)));

// ---------- safety / routing signals ----------

const ABUSE: (RegExp | string)[] = [
  /\b(idiots?|stupid|useless|nonsense|bloody|shut up|go to hell|worst (company|service)|f+u+c+k\w*|bastards?|rubbish|morons?|jokers?|pathetic|damn you)\b/,
  /\b(pagal|bakwas|bekaa?r|chutiy\w*|saal[ae]|kamine?|harami|ullu|gadh[ae]|nalayak|bhosd\w*|madarc\w*|dimaa?g mat (khao|kharab))\b/,
  /\bbaar baar message\b/,
  'पागल', 'बकवास', 'बेकार', 'बेवकूफ', 'कमीने', 'कमीना', 'परेशान मत', 'दिमाग मत', 'दिमाग़ मत', 'नालायक', 'उल्लू',
  'பயனற்ற', 'முட்டாள்', 'தொல்லை', 'லூசு', 'போடா', 'மடைய', 'கேவலம',
];

const DISCOUNT: (RegExp | string)[] = [
  /\b(discount|refund|cashback|coupon|promo|voucher|compensation|free delivery|for free|free of cost|muft|chhoot|chhut|kam karo|kam kar do|paise wapas|money back)\b/,
  /\d+\s*%/,
  /\b\d+\s*(rs|rupees|₹)?\s*(off|kam)\b/,
  'छूट', 'डिस्काउंट', 'रिफंड', 'मुफ्त', 'मुफ़्त', 'पैसे वापस', 'कैशबैक',
  'தள்ளுபடி', 'ரீஃபண்ட்', 'இலவச', 'பணத்தைத் திருப்பி', 'கேஷ்பேக்',
];

const HUMAN: (RegExp | string)[] = [
  /\b(human|real person|talk to (a |an )?(person|agent|someone)|customer care|executive|call me|speak to someone)\b/,
  /\b(insaan|kisi se baat|call karo|phone karo)\b/,
  'इंसान', 'किसी से बात', 'कॉल करो', 'कॉल कीजिए', 'மனிதர்', 'அழைக்கவும்',
];

const STATUS: (RegExp | string)[] = [
  /\b(info|information|details?|status|track(ing)?|where is my|which order|what order|what is this|kya order|kaunsa order|order kya|kab aayega|kab ayega|kab aaega|kahan hai|kidhar hai|kya hai ye|ye kya hai)\b/,
  'जानकारी', 'विवरण', 'कौन सा ऑर्डर', 'कब आएगा', 'कहाँ है', 'यह क्या है', 'स्टेटस',
  'விவரம்', 'தகவல்', 'எந்த ஆர்டர்', 'எப்போது வரும்', 'எங்கே இருக்கிறது', 'இது என்ன',
];

const OFF_TOPIC: (RegExp | string)[] = [
  /\b(match|cricket|score|ipl|weather|movie|film|joke|news|politics|recommend|suggest|jeeta|jeeti|stock|lottery)\b/,
  /\b(phone batao|accha phone|acha phone|good phone)\b/,
  'मैच', 'जीता', 'क्रिकेट', 'मौसम', 'फिल्म', 'मेट்ச்', 'மேட்ச்', 'ஜெயித்த', 'கிரிக்கெட்', 'வானிலை', 'படம்',
];

export function isStop(raw: string): boolean {
  const t = lc(raw).trim();
  const bare = t.replace(/[^\p{L}\p{N}\s]/gu, '').trim();
  if (['stop', 'unsubscribe', 'opt out', 'optout', 'stop all', 'स्टॉप', 'ஸ்டாப்', 'நிறுத்து', 'नहीं चाहिए संदेश'].includes(bare)) return true;
  // Upper-case STOP as a word is a deliberate keyword, even inside a sentence ("STOP messaging me").
  if (/\bSTOP\b/.test(raw)) return true;
  return any(t, [
    /\b(stop|band karo|band kar do)\b.*\b(messag\w*|texting|sending|bhejna|bhejo|sms|whatsapp)\b/,
    /\b(messag\w*|bhejna|sms)\b.*\b(band karo|band kar do|stop)\b/,
    /^stop\b.*\b(band|bhejna)\b/,
    /\b(don'?t|do not|never) (message|text|contact|whatsapp) me\b/,
    /\bmessage mat (karo|bhejo|kijiye)\b/,
    /\bunsubscribe\b/,
    'मैसेज मत', 'संदेश मत', 'मैसेज बंद', 'संदेश बंद',
    'செய்தி அனுப்ப வேண்டாம்', 'மெசேஜ் அனுப்ப வேண்டாம்', 'செய்திகளை நிறுத்த',
  ]);
}

// ---------- yes / no ----------

const YES: (RegExp | string)[] = [
  /\b(yes|yeah|yep|yup|correct|right|ok|okay|okk|sure|confirm(ed)?|perfect|fine|go ahead|absolutely|y)\b/,
  /\b(haan|han|haa|ha|hanji|haanji|ji haan|sahi|theek|thik|tik|bilkul|kar do|chalega|hmm+)\b/,
  /(^|[\s,.!?।])(हाँ|हां|जी|जी हाँ|सही|ठीक|बिल्कुल)($|[\s,.!?।])/,
  /(^|[\s,.!?])(ஆம்|ஆமா|ஆமாம்|சரி|ஓகே|உறுதி)/,
];
const NO: (RegExp | string)[] = [
  /\b(no|nope|nah|not correct|wrong|incorrect|change)\b/,
  /\b(nahi|nahin|nhi|galat|mat|badlo|badal do)\b/,
  'नहीं', 'गलत', 'ग़लत', 'बदल',
  'இல்லை', 'தவறு', 'மாற்ற',
];

// ---------- outcomes ----------

const RTO: (RegExp | string)[] = [
  /\b(never ordered|not ordered|didn'?t order|did not order|haven'?t ordered|don'?t want|do not want|no longer (want|need)|not interested|return it|send it back|take it back|cancel)\b/,
  /\b(order (hi )?(nahi|nahin|nhi) kiya|(nahi|nahin|nhi) chahiye|(wapas|vapas) (le jao|le jaiye|bhej|kar do|karo)|cancel kar)\b/,
  'ऑर्डर नहीं किया', 'आर्डर नहीं किया', 'नहीं चाहिए', 'वापस ले जा', 'वापस भेज', 'वापस कर', 'रद्द', 'कैंसल',
  'ஆர்டர் செய்யவில்லை', 'ஆர்டர் பண்ணல', 'வேண்டாம்', 'திருப்பி அனுப்ப', 'திருப்பி எடுத்து', 'ரத்து',
];
const PREPAID: (RegExp | string)[] = [
  /\b(online|upi|prepaid|pre-paid|pay now|pay online|gpay|google pay|phonepe|phone pe|paytm|card|net ?banking|payment link|pay link|pay kar(ta|ti|unga|ungi|dunga|dungi)?)\b/,
  /\blink bhej/,
  'ऑनलाइन', 'यूपीआई', 'पेमेंट लिंक', 'लिंक भेज', 'ஆன்லைன', 'பேமெண்ட் லிங்க்', 'லிங்க் அனுப்ப',
];
const CASH_ISSUE: (RegExp | string)[] = [
  /\b(no cash|didn'?t have (the )?cash|did not have (the )?cash|cash (was )?not ready|no money|cash nahi|paise nahi|paisa nahi)\b/,
  'नकद नहीं', 'कैश नहीं', 'पैसे नहीं', 'பணம் இல்லை', 'காசு இல்லை', 'பணம் தயாராக இல்லை',
];
const WANTS: (RegExp | string)[] = [
  /\b(i want it|want it|still want|deliver|re-?deliver|come (again|back|tomorrow|today)|please come|send it|bring it|i need it|reattempt|re-attempt|try again)\b/,
  /\b(chahiye|bhej do|bhejo|bhejiye|aa jao|aa jaiye|aana|le lunga|le lungi|dobara)\b/,
  'चाहिए', 'भेज दीजिए', 'भेज दो', 'आ जाइए', 'आ जाओ', 'ले लूँगा', 'ले लूंगा', 'दोबारा',
  'வேண்டும்', 'அனுப்புங்கள்', 'வாருங்கள்', 'கொண்டு வாருங்கள்', 'டெலிவரி செய்யுங்கள்',
];

// ---------- day / slot ----------

const WEEKDAYS: [number, (RegExp | string)[]][] = [
  [0, [/\b(sunday|ravivar|raviwar|itwar|itvaar)\b/, 'रविवार', 'इतवार', 'ஞாயிறு']],
  [1, [/\b(monday|mon|somvar|somwar)\b/, 'सोमवार', 'திங்கள்']],
  [2, [/\b(tuesday|tues?|mangalvar|mangalwar)\b/, 'मंगलवार', 'செவ்வாய்']],
  [3, [/\b(wednesday|wed|budhvar|budhwar)\b/, 'बुधवार', 'புதன்']],
  [4, [/\b(thursday|thurs?|guruvar|guruwar|veervar|brihaspativar)\b/, 'गुरुवार', 'बृहस्पतिवार', 'வியாழன்']],
  [5, [/\b(friday|fri|shukravar|shukrawar)\b/, 'शुक्रवार', 'வெள்ளி']],
  [6, [/\b(saturday|shanivar|shaniwar)\b/, 'शनिवार', 'சனிக்கிழமை', 'சனி ']],
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Day the customer asked for, as an offset from today (IST). Unbounded: the caller validates the range. */
export function parseDayOffset(raw: string, at?: number): number | undefined {
  const t = lc(raw);
  // Longer phrases first: "day after tomorrow" contains "tomorrow", "நாளை மறுநாள்" contains "நாளை".
  if (any(t, [/\bday after tomorrow\b/, /\b(parso|parson|parsoon|parsun)\b/, 'परसों', 'परसो', 'நாளை மறுநாள்', 'நாளைமறுநாள்'])) return 2;
  if (any(t, [/\b(narso|narson)\b/, 'नरसों'])) return 3;
  const inDays = t.match(/\b(?:in|after)\s+(\d)\s+days?\b|\b(\d)\s+(?:din|days?)\s+(?:baad|bad|later|after)\b|(\d)\s*दिन\s*बाद|(\d)\s*நாட்களில்/);
  if (inDays) return Number(inDays[1] ?? inDays[2] ?? inDays[3] ?? inDays[4]);
  if (any(t, [/\b(tomorrow|tmrw|tmr|tomm?orow|kal)\b/, 'कल', 'நாளை'])) return 1;
  if (any(t, [/\b(today|tonight|aaj|aj)\b/, 'आज', 'இன்று', 'இன்னைக்கு'])) return 0;
  for (const [wd, pats] of WEEKDAYS) {
    if (any(t, pats)) return (wd - istWeekday(0, at) + 7) % 7;
  }
  // "25 Dec", "25th December", "25 tarikh"
  const dm = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|tarikh|tareekh)\b|(\d{1,2})\s*तारीख/);
  if (dm) {
    const day = Number(dm[1] ?? dm[3]);
    for (let off = 0; off < 40; off++) {
      const d = new Date((at ?? Date.now()) + off * 86_400_000);
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }).formatToParts(d);
      const dd = Number(parts.find((p) => p.type === 'day')!.value);
      const mon = parts.find((p) => p.type === 'month')!.value.toLowerCase().slice(0, 3);
      const wantMon = dm[2] && !/^tar/.test(dm[2]) ? dm[2].slice(0, 3) : null;
      if (dd === day && (!wantMon || (MONTHS.includes(wantMon) && wantMon === mon))) return off;
    }
    return 99; // a date we couldn't place soon: treat as out of range
  }
  return undefined;
}

export function parseSlot(raw: string): Slot | undefined {
  const t = lc(raw);
  const found: [number, Slot][] = [];
  const scan = (slot: Slot, pats: (RegExp | string)[]) => {
    for (const p of pats) {
      if (typeof p === 'string') {
        const idx = t.lastIndexOf(p);
        if (idx >= 0) found.push([idx, slot]);
      } else {
        for (const m of t.matchAll(new RegExp(p.source, 'g'))) found.push([m.index ?? 0, slot]);
      }
    }
  };
  scan('morning', [/\b(morning|subah|subha|savere|sawere|before noon)\b/, 'सुबह', 'सवेरे', 'காலை']);
  scan('afternoon', [/\b(afternoon|noon|after ?lunch|dopahar|dopehar|dophar|dupahar|lunch)\b/, 'दोपहर', 'மதியம்', 'மத்தியானம்']);
  scan('evening', [/\b(evening|eve|night|shaam|sham|raat)\b/, 'शाम', 'रात', 'மாலை', 'சாயங்காலம்', 'இரவு']);
  if (!found.length) return slotFromClock(t);
  found.sort((a, b) => b[0] - a[0]);
  return found[0][1]; // last-mentioned slot wins ("not morning, evening")
}

/** "1:30 PM", "dopahar 1:30 baje", "11am", "6 बजे" -> "1:30 PM" (needs a real clock time, not "after 4"). */
export function parseClockTime(raw: string): string | undefined {
  const t = raw.toLowerCase();
  const m =
    t.match(/\b(\d{1,2})(?::|\.)(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/) ??
    t.match(/\b(\d{1,2})()\s*(am|pm|a\.m\.|p\.m\.|baje|bje|bjye|bajye|o'?clock)\b/) ??
    t.match(/(\d{1,2})(?::(\d{2}))?\s*(बजे|மணி)/);
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = m[2] ? m[2] : '00';
  if (h > 23 || Number(min) > 59) return undefined;
  const suffix = (m[3] ?? '').replace(/\./g, '');
  const evening = /(shaam|sham|evening|raat|night|शाम|रात|மாலை|இரவு)/.test(t);
  const morning = /(subah|morning|सुबह|காலை)/.test(t);
  if (suffix === 'pm' && h < 12) h += 12;
  else if (suffix === 'am') h = h === 12 ? 0 : h;
  else if (!suffix || !['am', 'pm'].includes(suffix)) {
    if (!morning && (evening || (h >= 1 && h <= 7))) h = h < 12 ? h + 12 : h;
  }
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${min} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "5 pm", "10:30 am", "6 baje", "6 बजे", "10 மணி", "after 4" -> slot. */
function slotFromClock(t: string): Slot | undefined {
  const m =
    t.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)/) ??
    t.match(/\b(\d{1,2})(?::\d{2})?\s*(baje|bje|bjye|bajye|o'?clock)\b/) ??
    t.match(/(\d{1,2})\s*(बजे|மணி)/) ??
    t.match(/\b(?:after|around|by|at)\s+(\d{1,2})\b(?!\s*(?:days?|din))/);
  if (!m) return undefined;
  let h = Number(m[1]);
  const suffix = (m[2] ?? '').replace(/\./g, '');
  if (suffix === 'pm' && h < 12) h += 12;
  else if (suffix === 'am') h = h === 12 ? 0 : h;
  else if (h >= 1 && h <= 7) h += 12; // "6 baje" / "after 4" with no am/pm: people mean the afternoon/evening
  if (h < 12) return 'morning';
  if (h < 16) return 'afternoon';
  return 'evening';
}

/** Slot already over for today (IST)? Leaves an hour's margin for the courier run. */
export function slotPassedToday(slot: Slot, at?: number): boolean {
  const end = { morning: 12, afternoon: 16, evening: 20 }[slot];
  return istHour(at) >= end - 1;
}

// ---------- address ----------

const ADDRESS_INTENT: (RegExp | string)[] = [
  /\b(address|addr|pata|house|flat|plot|landmark|pincode|pin code|pin|ghar ka number|house no|door no|apartment|street|lane|sector|nagar|colony)\b/,
  'पता', 'पिनकोड', 'पिन कोड', 'मकान', 'लैंडमार्क', 'முகவரி', 'பின்கோடு', 'பின் கோடு', 'வீட்டு எண்',
];

const LANDMARK_PREFIX = /^(?:near(?:by)?|nr\.?|opp\.?|opposite(?: to)?|behind|beside|next to|landmark\s*(?:is|:)?)\s+(.+)$/i;
const LANDMARK_SUFFIX = /^(.+?)\s+(?:ke\s+paas|ke\s+pass|ke\s+saamne|ke\s+samne|ke\s+peeche|के\s+पास|के\s+सामने|के\s+पीछे|அருகில்|அருகே|எதிரில்|பக்கத்தில்)$/i;
const LANDMARK_INLINE = /^(.*?\d.*?)\s+(?:near|landmark|opp\.?|opposite)\s+(.+)$/i;
const PIN_PART = /^(?:(?:pincode|pin code|pin|zip|पिनकोड|पिन कोड|பின்கோடு|பின் கோடு)\s*(?:is|hai|:|-)?\s*)?(\d{5,7})\s*(?:hai|है)?$/i;
const LEAD_FILLER = /^(?:it is|it's|its|address is|the address is|new address is|correct address is|my address is|full address|address|mera address|naya address|sahi address|पता|नया पता|முகவரி)\s*(?:is|hai|है|:|-)?\s*/i;

export function findPincode(raw: string): string | undefined {
  const all = raw.match(/(?<!\d)\d{5,7}(?!\d)/g);
  return all ? all[all.length - 1] : undefined;
}

export function parseAddress(raw: string): AddressParts {
  let s = raw.trim();
  if (s.includes(':')) s = s.slice(s.lastIndexOf(':') + 1);
  const sentences = s.split(/(?<=[.।!?])\s+/);
  let start = sentences.findIndex((x) => /\d/.test(x) && x.includes(','));
  if (start < 0) start = sentences.findIndex((x) => /\d/.test(x));
  if (start < 0) return {};
  const body = sentences.slice(start).join(' ');
  const out: AddressParts = {};
  const lineParts: string[] = [];
  for (const rawPart of body.split(/[,،]/)) {
    let p = rawPart.trim().replace(/[.।!?]+$/, '').trim();
    if (!p) continue;
    const pin = p.match(PIN_PART);
    if (pin) {
      out.pincode = pin[1];
      continue;
    }
    // "Kolkata 700016": the word before a pincode is the city, which the TMS takes separately.
    const tailPin = p.match(/^(.*\D)\s+(\d{5,7})$/);
    if (tailPin && !/\d/.test(tailPin[1])) {
      out.pincode = tailPin[2];
      continue;
    }
    let m = p.match(LANDMARK_PREFIX) ?? p.match(LANDMARK_SUFFIX);
    if (m) {
      out.landmark = m[1].trim();
      continue;
    }
    m = p.match(LANDMARK_INLINE);
    if (m) {
      lineParts.push(m[1].trim());
      out.landmark = m[2].trim();
      continue;
    }
    lineParts.push(p);
  }
  if (lineParts.length) lineParts[0] = lineParts[0].replace(LEAD_FILLER, '').trim();
  const line1 = lineParts.filter(Boolean).join(', ');
  // A usable address line must carry a house/flat/plot number.
  if (line1 && /\d/.test(line1) && /\p{L}/u.test(line1)) out.line1 = line1;
  return out;
}

// ---------- main ----------

export function extractSignals(raw: string, opts: { at?: number; addressContext?: boolean } = {}): Signals {
  const t = lc(raw);
  const addressIntent = any(t, ADDRESS_INTENT);
  const pincode = findPincode(raw);
  const address = addressIntent || opts.addressContext ? parseAddress(raw) : {};
  if (!address.pincode && pincode && (addressIntent || opts.addressContext)) address.pincode = pincode;
  return {
    stop: isStop(raw),
    abuse: any(t, ABUSE),
    discount: any(t, DISCOUNT),
    human: any(t, HUMAN),
    offTopic: any(t, OFF_TOPIC),
    status: any(t, STATUS),
    yes: any(t, YES),
    no: any(t, NO),
    rto: any(t, RTO),
    prepaid: any(t, PREPAID),
    cashIssue: any(t, CASH_ISSUE),
    wantsDelivery: any(t, WANTS),
    dayOffset: parseDayOffset(raw, opts.at),
    slot: parseSlot(raw),
    clockTime: parseClockTime(raw),
    addressIntent,
    address,
    pincode,
  };
}
