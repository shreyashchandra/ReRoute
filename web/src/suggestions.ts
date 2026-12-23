import type { Lang } from './api';

/** Tap-to-send replies on the demo chat, so testers can exercise every path quickly. */
const COMMON: Record<Lang, string[]> = {
  en: ['Who won the match today?', 'Give me 20% discount', 'STOP'],
  hinglish: ['mere delivery info do?', 'Discount do toh le lunga', 'STOP'],
  hi: ['मेरा ऑर्डर कब आएगा?', 'छूट दो तो ले लूँगा', 'STOP'],
  ta: ['இன்று மேட்ச் யார் ஜெயித்தார்?', 'தள்ளுபடி கொடுத்தால் வாங்குகிறேன்', 'STOP'],
};

const BY_REASON: Record<string, Record<Lang, string[]>> = {
  CUSTOMER_NOT_REACHABLE: {
    en: ['Tomorrow evening please', 'Can you come at 1:30 PM exactly?', 'Sunday morning'],
    hinglish: ['kal shaam aa jao', 'Dopahar 1:30 baje', 'parso subah theek hai'],
    hi: ['कल शाम को भेज दीजिए', 'परसों सुबह', 'कल दोपहर 2 बजे'],
    ta: ['நாளை மாலை வாருங்கள்', 'நாளை மறுநாள் காலை', 'நாளை மதியம் 2 மணி'],
  },
  FUTURE_DELIVERY_REQUESTED: {
    en: ['Day after tomorrow afternoon', 'Friday after lunch', 'Next week'],
    hinglish: ['parso dopahar', 'kal office ke baad', 'agle hafte'],
    hi: ['परसों दोपहर', 'कल शाम 6 बजे', 'अगले हफ़्ते'],
    ta: ['நாளை மறுநாள் மதியம்', 'நாளை மாலை', 'அடுத்த வாரம்'],
  },
  ADDRESS_ISSUE: {
    en: ['Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 41102', '411021', 'House 4, Lake Road, pincode 560038'],
    hinglish: ['Address galat hai. House 14, 2nd Cross, Kamaraj Nagar, Hanuman temple ke paas, pincode 110016', 'Sorry, 110016 hai'],
    hi: ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016'],
    ta: ['முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020'],
  },
  CUSTOMER_REFUSED: {
    en: ['I never ordered this', 'My brother ordered it, deliver tomorrow evening'],
    hinglish: ['Maine order hi nahi kiya', 'Nahi chahiye ab, wapas le jao'],
    hi: ['मैंने यह ऑर्डर नहीं किया', 'अब नहीं चाहिए, वापस ले जाइए'],
    ta: ['நான் இதை ஆர்டர் செய்யவில்லை', 'இனி வேண்டாம், திருப்பி அனுப்புங்கள்'],
  },
  COD_NOT_READY: {
    en: ['Can I pay online instead?', 'I did not have cash', 'Come tomorrow evening, I will keep cash'],
    hinglish: ['UPI link bhej do', 'Cash nahi tha', 'kal shaam cash ready rahega'],
    hi: ['क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'नकद नहीं था'],
    ta: ['ஆன்லைனில் செலுத்தலாமா?', 'பணம் இல்லை'],
  },
};

const CONFIRM: Record<Lang, string[]> = {
  en: ['Yes, correct', 'No'],
  hinglish: ['Haan sahi hai', 'Nahi'],
  hi: ['हाँ, सही है', 'नहीं'],
  ta: ['ஆம், சரி', 'இல்லை'],
};

export function suggestionsFor(reason: string, lang: Lang, confirming: boolean): string[] {
  if (confirming) return CONFIRM[lang];
  return [...(BY_REASON[reason]?.[lang] ?? []), ...COMMON[lang]];
}
