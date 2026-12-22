import { maskPii } from './pii.js';

type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = order[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? 20;

/**
 * Structured JSON logger. Every string field is passed through the PII masker,
 * so a phone number or pincode that slips into a log line is still masked.
 * We never log message bodies or API keys; ids and event names only.
 */
function scrub(v: unknown): unknown {
  if (typeof v === 'string') return maskPii(v);
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (/key|token|authorization|password|phone|text|address|name/i.test(k) && k !== 'event') o[k] = '[redacted]';
      else o[k] = scrub(val);
    }
    return o;
  }
  return v;
}

function emit(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  if (order[level] < minLevel || process.env.NODE_ENV === 'test') return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(scrub(fields) as object) });
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}

export const log = {
  debug: (m: string, f?: Record<string, unknown>) => emit('debug', m, f),
  info: (m: string, f?: Record<string, unknown>) => emit('info', m, f),
  warn: (m: string, f?: Record<string, unknown>) => emit('warn', m, f),
  error: (m: string, f?: Record<string, unknown>) => emit('error', m, f),
};
