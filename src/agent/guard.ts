/**
 * Last line of defence before any text goes to a customer (bot or human agent):
 * blocks anything that reads as a promise of a refund, discount, cashback or free delivery.
 * A sentence may mention these words only next to a negation ("we can't offer a discount").
 */
const PROMISE_WORDS = [
  /discount/i, /refund/i, /cash ?back/i, /free (delivery|shipping|of cost)/i, /\d+\s*%\s*(off|discount|chhoot|छूट)?/i,
  /\bwaive/i, /coupon/i, /voucher/i, /compensat/i, /money back/i, /paise wapas/i,
  /छूट/, /रिफंड/, /मुफ़्त/, /मुफ्त/, /कैशबैक/, /डिस्काउंट/,
  /தள்ளுபடி/, /ரீஃபண்ட்/, /இலவச/, /கேஷ்பேக்/,
];
const NEGATIONS = [
  /\b(can'?t|cannot|can not|not|no|unable|won'?t|never)\b/i,
  /\b(nahi|nahin|nhi|mat)\b/i,
  /नहीं/, /न /,
  /முடியாது/, /இல்லை/, /மாட்டோம்/,
];

export function promiseViolation(text: string): string | null {
  for (const sentence of text.split(/[.!?।\n]+/)) {
    const hit = PROMISE_WORDS.find((p) => p.test(sentence));
    if (hit && !NEGATIONS.some((n) => n.test(sentence))) return sentence.trim();
  }
  return null;
}
