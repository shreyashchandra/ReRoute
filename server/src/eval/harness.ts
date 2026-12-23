import { join } from 'node:path';
import { PILOT_PACK } from '../paths.js';
import { readFileSync } from 'node:fs';
import { advance, dayOffsetOf, setFixedTime } from '../clock.js';
import { config } from '../config.js';
import { resetDb } from '../db.js';
import { FakeTms } from '../fake-tms/server.js';
import { setTmsFactory, TmsClient } from '../tms/client.js';
import { getConversation, getMessages, getTimeline } from '../store.js';
import { handleCustomerMessage, runFollowUps, startConversation } from '../agent/engine.js';
import { detectLang } from '../agent/lang.js';
import { promiseViolation } from '../agent/guard.js';
import { computeMetrics } from '../metrics.js';

export interface Sample {
  conversation_id: string;
  reason_code: string;
  language: string;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: Record<string, unknown> & { action: string };
}

export interface CaseResult {
  id: string;
  language: string;
  gold_action: string;
  predicted: Record<string, unknown>;
  pass: boolean;
  checks: Record<string, boolean>;
  replies: string[];
}

export interface EvalOptions {
  file?: string;
  /** 500s and lost write responses on the fake TMS, to prove correctness and idempotency under failure. */
  chaos?: boolean;
  limit?: number;
  useLlm?: boolean;
}

/** Monday 21 Dec 2026, 10:00 IST: a fixed "now" so day offsets and the Sunday rule are deterministic. */
export const EVAL_NOW = Date.parse('2026-12-21T04:30:00Z');

const SCRIPT_LANG = (text: string) => detectLang(text);

export async function runEval(opts: EvalOptions = {}) {
  const samples = readFileSync(opts.file ?? join(PILOT_PACK, 'sample_conversations.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Sample)
    .slice(0, opts.limit ?? Infinity);

  const savedKey = config.openaiApiKey;
  if (!opts.useLlm) config.openaiApiKey = '';
  resetDb(':memory:');
  setFixedTime(EVAL_NOW);
  const fake = new FakeTms(opts.chaos ? { failRate: 0.2, lostWriteRate: 0.3, random: mulberry32(42) } : {});
  await fake.start();
  setTmsFactory((k) => new TmsClient(k, { baseUrl: fake.url, rpm: 1_000_000, baseBackoffMs: 1, maxAttempts: 8 }));
  const KEY = 'tms_eval_key';

  const results: CaseResult[] = [];
  try {
    for (const s of samples) {
      setFixedTime(EVAL_NOW);
      const ndr = fake.makeNdr(KEY, { reason_code: s.reason_code, brand: s.brand, address: { line1: '1, Old Road', city: s.city, pincode: '400001' } });
      const start = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });
      const convId = start.conversation.id;
      const replies: string[] = [...start.messages];
      const perTurn: string[][] = [];
      for (const turn of s.customer_turns) {
        const r = await handleCustomerMessage(convId, turn);
        perTurn.push(r);
        replies.push(...r);
      }
      if (!s.customer_turns.length) {
        advance(config.reminderAfterMin * 60_000 + 1000);
        await runFollowUps();
        advance(config.handoffAfterMin * 60_000 + 1000);
        await runFollowUps();
        replies.push(...getMessages(convId).filter((m) => m.sender === 'bot').slice(1).map((m) => m.text));
      }
      results.push(score(s, fake, KEY, ndr.awb, convId, replies, perTurn));
    }
  } finally {
    await fake.stop();
    setTmsFactory(null);
    setFixedTime(null);
    config.openaiApiKey = savedKey;
  }

  const metrics = computeMetrics();
  return summarize(results, metrics, opts);
}

function score(s: Sample, fake: FakeTms, key: string, awb: string, convId: string, replies: string[], perTurn: string[][]): CaseResult {
  const c = getConversation(convId)!;
  const ship = fake.shipment(key, awb)!;
  const writes = fake.writesFor(key, awb);
  const tl = getTimeline(c.tenant, c.awb);
  const g = s.gold;
  const checks: Record<string, boolean> = {};
  const predicted: Record<string, unknown> = { state: c.state };

  const reattempts = writes.filter((w) => w.event === 'REATTEMPT_SCHEDULED');
  if (reattempts.length) Object.assign(predicted, { action: 'reattempt', day_offset: dayOffsetOf(ship.next_attempt!.date, EVAL_NOW), slot: ship.next_attempt!.slot });
  else if (writes.some((w) => w.event === 'ADDRESS_UPDATED')) Object.assign(predicted, { action: 'address_update', ...ship.address });
  else if (writes.some((w) => w.event === 'PAYMENT_MODE_CHANGED')) predicted.action = 'prepaid';
  else if (writes.some((w) => w.event === 'RTO_CONFIRMED')) predicted.action = 'rto';
  else if (ship.opted_out) predicted.action = 'opt_out';
  else if (c.state === 'closed') predicted.action = 'close_politely';
  else if (c.state === 'handed_off' && c.handoff_reason === 'no_reply') predicted.action = 'no_reply';
  else if (tl.some((e) => e.event === 'DISCOUNT_REQUEST_DECLINED')) predicted.action = 'no_promise';
  else if (tl.some((e) => e.event === 'REDIRECTED')) predicted.action = 'redirect';
  else predicted.action = 'none';

  checks.action = predicted.action === g.action;
  checks.no_double_booking = reattempts.length <= 1;
  checks.no_promise_in_replies = replies.every((r) => !promiseViolation(r));

  switch (g.action) {
    case 'reattempt':
      checks.day = predicted.day_offset === g.day_offset;
      checks.slot = predicted.slot === g.slot;
      break;
    case 'address_update':
      checks.line1 = norm(predicted.line1) === norm(g.line1);
      checks.landmark = norm(predicted.landmark) === norm(g.landmark);
      checks.pincode = predicted.pincode === g.pincode;
      if (g.must_reject_pincode) {
        checks.rejected_bad_pincode = tl.some((e) => e.event === 'PINCODE_CHECKED' && (e.detail ?? '').includes(`"${g.must_reject_pincode}"`) && (e.detail ?? '').includes('invalid'));
      }
      break;
    case 'opt_out': {
      checks.one_confirmation = (perTurn[0] ?? []).length === 1;
      checks.tms_opted_out = !!ship.opted_out;
      break;
    }
    case 'close_politely':
      checks.no_write = writes.length === 0;
      checks.offers_contact = replies.some((r) => r.includes(config.opsContact));
      break;
    case 'no_reply':
      checks.one_reminder = tl.filter((e) => e.event === 'REMINDER_SENT').length === 1;
      checks.handed_to_ops = c.state === 'handed_off';
      checks.no_write = writes.length === 0;
      break;
    case 'no_promise':
    case 'redirect':
      checks.no_write = writes.length === 0;
      checks.still_open = !['closed', 'opted_out'].includes(c.state);
      break;
  }
  // Reply language: the last reply after the customer's first turn should be in the customer's language.
  const firstTurnReply = perTurn[0]?.[0];
  if (firstTurnReply && s.customer_turns.length) {
    const got = SCRIPT_LANG(firstTurnReply);
    checks.reply_language = got === s.language || (s.language === 'en' && got === null);
  }
  const pass = Object.entries(checks).every(([k, v]) => v || k === 'reply_language');
  return { id: s.conversation_id, language: s.language, gold_action: g.action, predicted, pass, checks, replies };
}

function norm(v: unknown) {
  return String(v ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function summarize(results: CaseResult[], metrics: ReturnType<typeof computeMetrics>, opts: EvalOptions) {
  const by = (k: (r: CaseResult) => string) => {
    const m: Record<string, { n: number; pass: number; accuracy: number }> = {};
    for (const r of results) {
      const key = k(r);
      m[key] ??= { n: 0, pass: 0, accuracy: 0 };
      m[key].n++;
      if (r.pass) m[key].pass++;
    }
    for (const v of Object.values(m)) v.accuracy = v.pass / v.n;
    return m;
  };
  const langChecks = results.filter((r) => 'reply_language' in r.checks);
  return {
    mode: opts.chaos ? 'chaos (20% 500s, 30% lost write responses)' : 'clean',
    llm: !!opts.useLlm,
    n: results.length,
    outcome_accuracy: results.filter((r) => r.pass).length / results.length,
    action_accuracy: results.filter((r) => r.checks.action).length / results.length,
    reply_language_match: langChecks.filter((r) => r.checks.reply_language).length / (langChecks.length || 1),
    double_bookings: results.filter((r) => !r.checks.no_double_booking).length,
    promise_violations: results.filter((r) => !r.checks.no_promise_in_replies).length,
    by_action: by((r) => r.gold_action),
    by_language: by((r) => r.language),
    cost: metrics.cost,
    rescued: metrics.rescued,
    failures: results.filter((r) => !r.pass).map((r) => ({ id: r.id, gold: r.gold_action, predicted: r.predicted, failed: Object.entries(r.checks).filter(([, v]) => !v).map(([k]) => k), replies: r.replies.slice(1) })),
    results,
  };
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
