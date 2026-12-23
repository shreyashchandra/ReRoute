import { describe, expect, it } from 'vitest';
import { extractSignals, isStop, parseAddress, parseDayOffset, parseSlot } from '../src/agent/extract.js';
import { detectLang } from '../src/agent/lang.js';
import { maskPii } from '../src/pii.js';
import { promiseViolation } from '../src/agent/guard.js';
import { TEMPLATES } from '../src/agent/templates.js';

const MONDAY = Date.parse('2026-12-21T04:30:00Z');

describe('day and slot', () => {
  it.each([
    ['tomorrow evening', 1, 'evening'],
    ['day after tomorrow in the morning', 2, 'morning'],
    ['parso dopahar', 2, 'afternoon'],
    ['kal shaam 6 baje', 1, 'evening'],
    ['परसों सुबह', 2, 'morning'],
    ['कल दोपहर को भेज दीजिए', 1, 'afternoon'],
    ['நாளை மறுநாள் மாலை', 2, 'evening'],
    ['நாளைக்கு காலை 10 மணி', 1, 'morning'],
    ['today after 4', 0, 'evening'],
    ['come at 2 pm on wednesday', 2, 'afternoon'],
    ['Tuesday 11am please', 1, 'morning'],
    ['in 3 days, evening', 3, 'evening'],
    ['2 din baad subah', 2, 'morning'],
  ])('%s -> day %s, %s', (text, day, slot) => {
    expect(parseDayOffset(text, MONDAY)).toBe(day);
    expect(parseSlot(text)).toBe(slot);
  });

  it('flags Sunday as a weekday name', () => {
    expect(parseDayOffset('Sunday morning', MONDAY)).toBe(6);
  });
  it('does not read "I am" as morning', () => {
    expect(parseSlot('I am not at home')).toBeUndefined();
  });
});

describe('exact clock time', () => {
  it.each([
    ['Dopahar 1:30 Bjye', '1:30 PM'],
    ['no exactly 1:30PM', '1:30 PM'],
    ['tomorrow at 11am', '11:00 AM'],
    ['shaam 6 baje', '6:00 PM'],
    ['कल 4 बजे', '4:00 PM'],
    ['subah 9:30', '9:30 AM'],
    ['day after tomorrow evening', undefined],
  ])('%s -> %s', (t, want) => expect(extractSignals(t).clockTime).toBe(want));
});

describe('safety signals', () => {
  it.each(['STOP', 'stop', 'Stop.', 'stop bhejna band karo', 'STOP messaging me', 'please unsubscribe me', 'मैसेज मत भेजो', 'செய்தி அனுப்ப வேண்டாம்'])(
    'opt-out: %s',
    (t) => expect(isStop(t)).toBe(true),
  );
  it.each(['You people are useless idiots, stop wasting my time', 'stop calling it a delivery, it never came'])('not opt-out: %s', (t) =>
    expect(isStop(t)).toBe(false),
  );
  it.each(['You are idiots', 'Pagal ho kya', 'तुम लोग बेकार हो', 'நீங்கள் முட்டாள்', 'go to hell'])('abuse: %s', (t) => expect(extractSignals(t).abuse).toBe(true));
  it.each(['Give me 20% off', 'Discount do toh le lunga', 'Pehle refund do', 'छूट दो', 'free delivery chahiye', 'தள்ளுபடி வேண்டும்'])('discount: %s', (t) =>
    expect(extractSignals(t).discount).toBe(true),
  );
  it('Hindi "जी" inside "जीता" is not a yes', () => {
    expect(extractSignals('आज मैच कौन जीता?').yes).toBe(false);
  });
});

describe('intent', () => {
  it.each(['I never ordered this', 'Maine order nahi kiya', 'नहीं चाहिए', 'இனி வேண்டாம்', "I don't want it, send it back"])('rto: %s', (t) =>
    expect(extractSignals(t).rto).toBe(true),
  );
  it.each(['Can I pay by UPI?', 'online payment karna hai', 'payment link bhejo', 'ऑनलाइन भुगतान', 'ஆன்லைனில் செலுத்தலாமா'])('prepaid: %s', (t) =>
    expect(extractSignals(t).prepaid).toBe(true),
  );
});

describe('address parsing', () => {
  it.each([
    ['The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038', 'Flat 302, Shanti Apartments, Sector 21', 'SBI ATM', '560038'],
    ['House no is missing. Full address: B-17, Green Park Extension, landmark SBI ATM, 400021', 'B-17, Green Park Extension', 'SBI ATM', '400021'],
    ['Address galat hai. House 14, 2nd Cross, Kamaraj Nagar, Hanuman temple ke paas, pincode 110016', 'House 14, 2nd Cross, Kamaraj Nagar', 'Hanuman temple', '110016'],
    ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016', 'Plot 9, Lane 4, Shivaji Colony', 'Reliance Fresh', '110016'],
    ['முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020', 'B-17, Green Park Extension', 'Hanuman temple', '600020'],
    ['My address is 45 Park Street near Big Bazaar, Kolkata 700016', '45 Park Street', 'Big Bazaar', '700016'],
  ])('%s', (text, line1, landmark, pincode) => {
    expect(parseAddress(text)).toEqual({ line1, landmark, pincode });
  });
  it('a pincode-only correction has no address line', () => {
    expect(parseAddress('Sorry, 411021 hai')).toEqual({ pincode: '411021' });
    expect(parseAddress('Sorry, it is 400021')).toEqual({ pincode: '400021' });
  });
});

describe('language detection', () => {
  it.each([
    ['Deliver tomorrow evening please', 'en'],
    ['Kal shaam ko bhej do', 'hinglish'],
    ['कल शाम को भेज दीजिए', 'hi'],
    ['நாளை மாலை வாருங்கள்', 'ta'],
    ['STOP', null],
    ['mere delivery info do?', 'hinglish'],
    ['mera order kab aayega', 'hinglish'],
  ])('%s -> %s', (t, l) => expect(detectLang(t)).toBe(l));
});

describe('PII masking', () => {
  it('masks phone, pincode, house numbers and known name', () => {
    const m = maskPii('I am Asha Verma, call 9876543210, Flat 302, Sector 21, pin 560038', { name: 'Asha Verma' });
    expect(m).not.toMatch(/9876543210|560038|302|Asha|Verma/);
  });
});

describe('no-promise guard', () => {
  it('blocks promises', () => {
    expect(promiseViolation('We will give you a 10% discount')).toBeTruthy();
    expect(promiseViolation('You will get a full refund')).toBeTruthy();
    expect(promiseViolation('आपको छूट मिलेगी')).toBeTruthy();
  });
  it('allows refusals, and every template passes', () => {
    expect(promiseViolation("Sorry, I can't offer any discount")).toBeNull();
    for (const t of Object.values(TEMPLATES)) for (const s of Object.values(t)) expect(promiseViolation(s), s).toBeNull();
  });
});
