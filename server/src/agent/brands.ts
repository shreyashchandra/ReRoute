import { join } from 'node:path';
import { SERVER_DIR } from '../paths.js';
import { readFileSync, existsSync } from 'node:fs';
import type { Lang } from './lang.js';

export type Action = 'reattempt' | 'address_update' | 'prepaid' | 'rto';

export interface BrandConfig {
  tone: 'friendly' | 'formal';
  allowed_actions: Action[];
  languages: Lang[];
}

const DEFAULT: BrandConfig = {
  tone: 'friendly',
  allowed_actions: ['reattempt', 'address_update', 'prepaid', 'rto'],
  languages: ['en', 'hinglish', 'hi', 'ta'],
};

let cache: Record<string, Partial<BrandConfig>> | null = null;

function load(): Record<string, Partial<BrandConfig>> {
  if (cache) return cache;
  const path = process.env.BRANDS_FILE ?? join(SERVER_DIR, 'config', 'brands.json');
  cache = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, Partial<BrandConfig>>) : {};
  return cache;
}

export function brandConfig(brand: string): BrandConfig {
  const all = load();
  return { ...DEFAULT, ...(all['*'] ?? {}), ...(all[brand] ?? {}) };
}

export function allBrandConfigs() {
  return load();
}

/** Reply language: the customer's language if the brand supports it, else English. */
export function replyLang(brand: string, lang: Lang): Lang {
  const langs = brandConfig(brand).languages;
  if (langs.includes(lang)) return lang;
  if (lang === 'hinglish' && langs.includes('hi')) return 'hi';
  return langs.includes('en') ? 'en' : langs[0];
}
