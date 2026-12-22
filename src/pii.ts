import { createHash } from 'node:crypto';

/** Known PII for one customer, used to mask it out of text by value. */
export interface KnownPii {
  name?: string;
  phone?: string;
  addressLine?: string;
}

const PHONE = /(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const PINCODE = /\b\d{5,7}\b/g;
// House / flat / plot numbers and other short numbers that identify an address.
const ADDRESS_NUMBER = /\b(?:flat|house|h\.?\s?no\.?|plot|door|no\.?|#)\s*[-\w/]*\d[-\w/]*/gi;
const ALNUM_NUMBER = /\b[A-Z]?-?\d{1,4}[A-Z]?\b/g;

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Mask PII before text leaves our system (LLM prompts) or reaches logs.
 * Masks: known name/phone/address, any phone number, email, pincode-like numbers,
 * house/flat/plot numbers and stray short numbers. Day and slot words survive,
 * which is all the LLM needs.
 */
export function maskPii(text: string, known: KnownPii = {}): string {
  let out = text;
  if (known.phone) out = out.split(known.phone).join('<PHONE>');
  if (known.addressLine && known.addressLine.length > 3) out = out.replace(new RegExp(escapeRe(known.addressLine), 'gi'), '<ADDRESS>');
  if (known.name) {
    for (const part of known.name.split(/\s+/).filter((p) => p.length > 2)) {
      out = out.replace(new RegExp(`\\b${escapeRe(part)}\\b`, 'gi'), '<NAME>');
    }
  }
  out = out.replace(EMAIL, '<EMAIL>');
  out = out.replace(PHONE, '<PHONE>');
  out = out.replace(PINCODE, '<PINCODE>');
  out = out.replace(ADDRESS_NUMBER, '<HOUSE_NO>');
  out = out.replace(ALNUM_NUMBER, (m) => (/\d/.test(m) ? '<NUM>' : m));
  return out;
}

export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length >= 4 ? `******${d.slice(-4)}` : '****';
}

export function phoneHash(phone: string): string {
  const d = phone.replace(/\D/g, '').slice(-10);
  return createHash('sha256').update(`dellivery-optout:${d}`).digest('hex').slice(0, 32);
}

export function keyHash(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}
