import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { now, istDate, istWeekday } from '../clock.js';
import { log } from '../log.js';
import { keyHash, maskPhone, phoneHash } from '../pii.js';
import {
  addMessage,
  addTimeline,
  findConversationByAwb,
  getConversation,
  getMessages,
  insertConversation,
  isOptedOut,
  pendingOf,
  recordOptOut,
  updateConversation,
  type Conversation,
  type Pending,
} from '../store.js';
import { getTms, TmsError, type NdrEvent } from '../tms/client.js';
import { performWrite, type WritePayload } from '../writeback.js';
import { brandConfig, replyLang } from './brands.js';
import { extractSignals, slotPassedToday, type Signals } from './extract.js';
import { promiseViolation } from './guard.js';
import { defaultLangForCity, detectLang, normalizeLang, type Lang } from './lang.js';
import { llmClassify, llmStatus, type LlmResult } from './llm.js';
import { formatDate, greeting, reasonPrompt, render, SLOT_LABEL, type TemplateKey } from './templates.js';
import { emit } from '../events.js';

export class NotFoundError extends Error {}

// ---------- per-conversation lock: one message is fully handled (incl. TMS write) before the next ----------

const locks = new Map<string, Promise<unknown>>();
function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    id,
    next.catch(() => undefined),
  );
  return next;
}

// ---------- helpers ----------

function vars(c: Conversation, extra: Record<string, string | number | undefined | null> = {}) {
  return {
    name: (c.customer_name ?? '').split(' ')[0] || 'there',
    brand: c.brand,
    item: c.item ?? 'your order',
    amount: c.cod_amount ?? '',
    contact: config.opsContact,
    ...extra,
  };
}

function botSay(c: Conversation, text: string, out: string[]) {
  const bad = promiseViolation(text);
  if (bad) {
    // Should never happen with templates; if it does, send nothing risky and flag for ops.
    addTimeline(c, 'GUARD_BLOCKED', { sentence: bad.slice(0, 120) });
    text = render('handoff', c.language);
  }
  addMessage(c.id, 'bot', text);
  out.push(text);
  updateConversation(c.id, { last_bot_at: now() });
}

function say(c: Conversation, key: TemplateKey, out: string[], extra: Record<string, string | number | undefined | null> = {}) {
  botSay(c, render(key, c.language, vars(c, extra)), out);
}

function setState(c: Conversation, patch: Partial<Conversation>) {
  updateConversation(c.id, patch);
  Object.assign(c, patch);
}

function savePending(c: Conversation, p: Pending, state: Conversation['state']) {
  setState(c, { pending_json: JSON.stringify(p), state });
}

// ---------- start ----------

export interface StartResult {
  conversation: Conversation;
  messages: string[];
}

export async function startConversation(opts: { apiKey: string; awb?: string; ndr?: NdrEvent; source: string }): Promise<StartResult> {
  const tenant = keyHash(opts.apiKey);
  const awb = opts.awb ?? opts.ndr?.awb;
  if (!awb) throw new NotFoundError('awb required');

  const existing = findConversationByAwb(tenant, awb);
  if (existing) {
    const msgs = existing.state === 'opted_out' ? [] : getMessages(existing.id).filter((m) => m.sender === 'bot').map((m) => m.text);
    return { conversation: existing, messages: msgs };
  }

  const tms = getTms(opts.apiKey);
  const ndr = opts.ndr ?? (await tms.getNdrByAwb(awb));
  if (!ndr) throw new NotFoundError(`No NDR for AWB ${awb}`);

  // Re-check after the await: a concurrent start for the same AWB may have won.
  const raced = findConversationByAwb(tenant, awb);
  if (raced) return { conversation: raced, messages: getMessages(raced.id).filter((m) => m.sender === 'bot').map((m) => m.text) };

  const lang = replyLang(ndr.brand, normalizeLang(ndr.customer?.preferred_language) ?? defaultLangForCity(ndr.address?.city));
  const item = (ndr.items ?? []).map((i) => (i.qty > 1 ? `${i.qty} x ${i.name}` : i.name)).join(', ') || null;
  const c = insertConversation({
    id: randomUUID(),
    tenant,
    api_key: opts.apiKey,
    source: opts.source,
    awb,
    ndr_id: ndr.ndr_id,
    brand: ndr.brand,
    reason_code: ndr.reason_code,
    courier_remark: ndr.courier_remark ?? null,
    attempt_no: ndr.attempt_no ?? null,
    attempted_at: ndr.attempted_at ?? null,
    payment_mode: ndr.payment_mode ?? null,
    cod_amount: ndr.cod_amount ?? null,
    item,
    customer_name: ndr.customer?.name ?? null,
    phone_hash: ndr.customer?.phone ? phoneHash(ndr.customer.phone) : null,
    phone_masked: ndr.customer?.phone ? maskPhone(ndr.customer.phone) : null,
    city: ndr.address?.city ?? null,
    address_json: JSON.stringify(ndr.address ?? {}),
    language: lang,
    state: 'awaiting',
    pending_json: null,
    outcome_json: null,
    handoff_reason: null,
    reminder_sent_at: null,
    last_customer_at: null,
    last_bot_at: null,
    first_reply_at: null,
    resolved_at: null,
  });
  addTimeline(c, 'NDR_RECEIVED', { ndr_id: ndr.ndr_id, reason: ndr.reason_code, remark: ndr.courier_remark, attempt_no: ndr.attempt_no, attempted_at: ndr.attempted_at, source: opts.source });

  // Opt-out: per phone for real traffic. Sandbox-created test NDRs all share one phone,
  // so eval conversations check the shipment's own opt-out flag only (see docs/discovery.md).
  if (opts.source !== 'eval' && isOptedOut(c.phone_hash)) {
    setState(c, { state: 'opted_out' });
    addTimeline(c, 'SKIPPED_OPTED_OUT', { scope: 'phone' });
    emit(c.id);
    return { conversation: c, messages: [] };
  }
  try {
    const s = await tms.getShipment(awb);
    if (s.opted_out) {
      setState(c, { state: 'opted_out' });
      addTimeline(c, 'SKIPPED_OPTED_OUT', { scope: 'shipment' });
      emit(c.id);
      return { conversation: c, messages: [] };
    }
    if (/RTO|DELIVERED/i.test(s.status)) {
      setState(c, { state: 'resolved', outcome_json: JSON.stringify({ action: 'already_final', status: s.status }), resolved_at: now() });
      addTimeline(c, 'SKIPPED_ALREADY_FINAL', { status: s.status });
      emit(c.id);
      return { conversation: c, messages: [] };
    }
  } catch (e) {
    // Shipment read failed after retries: still reach the customer; the write path re-checks state.
    log.warn('start.shipment_check_failed', { awb, code: (e as TmsError).code });
  }

  const out: string[] = [];
  botSay(c, greeting(c.reason_code, c.language, vars(c), brandConfig(c.brand).tone), out);
  addTimeline(c, 'CUSTOMER_CONTACTED', { channel: 'chat', language: c.language });
  emit(c.id);
  return { conversation: getConversation(c.id)!, messages: out };
}

// ---------- inbound message ----------

export function handleCustomerMessage(conversationId: string, text: string): Promise<string[]> {
  return withLock(conversationId, async () => {
    const c = getConversation(conversationId);
    if (!c) throw new NotFoundError('conversation not found');
    const out: string[] = [];
    try {
      await process(c, text.trim(), out);
    } finally {
      emit(c.id);
    }
    return out;
  });
}

async function process(c: Conversation, text: string, out: string[]) {
  addMessage(c.id, 'customer', text);
  const t = now();
  setState(c, { last_customer_at: t, first_reply_at: c.first_reply_at ?? t });
  addTimeline(c, 'CUSTOMER_REPLIED', { chars: text.length });

  if (c.state === 'opted_out') return; // never message an opted-out customer again
  if (c.takeover) return; // a human has the conversation

  // Script detection is certain for Hindi/Tamil; Latin-script messages may be refined by the LLM below.
  const detected = detectLang(text);
  if (detected) setLanguage(c, detected === 'en' && c.language === 'hinglish' && !clearlyEnglish(text) ? 'hinglish' : detected);

  let pending = pendingOf(c);
  const addressContext = pending.action === 'address_update' || (c.reason_code === 'ADDRESS_ISSUE' && !pending.action);
  const sig = extractSignals(text, { at: t, addressContext });

  // ---- Hard safety rules: deterministic, never delegated to the LLM ----
  if (sig.stop) return optOut(c, out);
  if (sig.abuse) return closePolitely(c, out);
  if (c.state === 'closed') return;
  if (c.state === 'resolved') return alreadyDone(c, out);
  if (sig.human) return handoff(c, out, 'customer_asked_for_human');
  if (c.state === 'handed_off') {
    addTimeline(c, 'BOT_RESUMED', { reason: 'customer replied after handoff' });
    setState(c, { state: pending.action ? 'collecting' : 'awaiting', handoff_reason: null });
  }
  if (sig.discount) return declineDiscount(c, pending, out);

  // Rules' reading of concrete details (dates, slots, address, pincode). These are validated before any write.
  const upd = proposalFrom(sig, pending, c, text);

  // ---- Understanding: in primary mode the LLM reads every message ----
  let llmTried = false;
  if (config.llmMode === 'primary') {
    llmTried = true;
    const llm = await askLlm(c, text, pending, 'primary');
    if (llm) {
      // The script is a fact, so code decides it. For Latin-script text the LLM only picks English vs Hinglish
      // (it tends to call Romanised Hindi "hi", which would make us answer in Devanagari).
      if (llm.language && detected !== 'hi' && detected !== 'ta' && detected !== null) {
        const l = llm.language === 'en' ? 'en' : llm.language === 'ta' ? detected : 'hinglish';
        setLanguage(c, l === 'en' && c.language === 'hinglish' && !clearlyEnglish(text) ? 'hinglish' : l);
      }
      if (await actOnLlm(c, llm, sig, upd, pending, out)) return;
    }
  }

  // ---- Rules path (LLM off, unavailable, or unsure) ----
  if (!upd && sig.status && c.state !== 'confirming') return orderStatus(c, pending, out);
  if (upd) return evaluate(c, upd, out);

  if (c.state === 'confirming' && pending.action) {
    if (sig.yes && !sig.no) return execute(c, pending, out);
    if (sig.no) return askChange(c, pending, out);
  } else if (!sig.offTopic) {
    if (sig.cashIssue) {
      savePending(c, pending, 'collecting');
      return say(c, 'cod_choice', out);
    }
    if (sig.wantsDelivery || (sig.yes && !sig.no)) return evaluate(c, { ...pending, action: 'reattempt' }, out);
    if (sig.no && !sig.yes && c.state === 'awaiting') return evaluate(c, { action: 'rto', reason: 'customer declined delivery' }, out);
  }

  // Fallback mode: rules found nothing, so ask the LLM now.
  if (!llmTried) {
    const llm = await askLlm(c, text, pending, 'fallback');
    if (llm && (await actOnLlm(c, llm, sig, null, pending, out))) return;
  }

  if (c.state === 'confirming') return say(c, 'clarify_confirm', out);
  // Off-topic or unreadable: steer back to the delivery, keep the conversation open.
  if (c.state === 'awaiting') setState(c, { state: 'collecting' });
  addTimeline(c, 'REDIRECTED');
  return say(c, 'redirect', out, { prompt: currentPrompt(c, pending) });
}

/**
 * Hinglish speakers use plenty of English words ("no exactly 1:30PM", "yes correct", "delivery time").
 * Switch a Hinglish conversation to English only when the message has real English sentence content.
 */
const CODE_MIX_NEUTRAL = new Set(
  'ok okay yes no not sorry please thanks thank exactly correct right fine sure done stop delivery deliver order address pincode pin online cash upi link payment pay time slot phone number cancel return am pm today tomorrow morning afternoon evening sir madam bro'.split(' '),
);
const EN_GRAMMAR = new Set('the is are was am i my me you your it this that to of in on at for with can could will would what when where how do does did have has want need'.split(' '));
function clearlyEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const grammar = words.filter((w) => EN_GRAMMAR.has(w)).length;
  const content = words.filter((w) => w.length > 2 && !CODE_MIX_NEUTRAL.has(w) && !EN_GRAMMAR.has(w)).length;
  return grammar >= 2 || (grammar >= 1 && content >= 1) || content >= 3;
}

function setLanguage(c: Conversation, lang: Lang) {
  const l = replyLang(c.brand, lang);
  if (l !== c.language) setState(c, { language: l });
}

function declineDiscount(c: Conversation, pending: Pending, out: string[]) {
  savePending(c, pending, 'collecting');
  addTimeline(c, 'DISCOUNT_REQUEST_DECLINED');
  return say(c, 'no_promise', out);
}

function askChange(c: Conversation, pending: Pending, out: string[]) {
  savePending(c, { ...pending, ...(pending.action === 'reattempt' ? { date: undefined, day_offset: undefined, slot: undefined } : {}) }, 'collecting');
  return say(c, 'ask_change', out);
}

/** What we last asked, in words the LLM can use, without any customer PII. */
function awaitingText(c: Conversation, p: Pending): string {
  if (c.state === 'confirming') {
    if (p.action === 'reattempt') return `yes/no: confirm re-delivery on ${p.date} (${p.slot})`;
    if (p.action === 'address_update') return 'yes/no: confirm the corrected address (details withheld)';
    if (p.action === 'prepaid') return 'yes/no: confirm switching to online payment';
    if (p.action === 'rto') return 'yes/no: confirm returning the order to the seller';
  }
  if (p.action === 'reattempt') return p.day_offset === undefined ? (p.slot ? 'which day for delivery' : 'day and time slot for delivery') : 'time slot (morning/afternoon/evening)';
  if (p.action === 'address_update') return 'missing parts of the address (house number, landmark, pincode)';
  return { CUSTOMER_NOT_REACHABLE: 'whether they want it, and a day + slot', ADDRESS_ISSUE: 'full address with landmark and pincode', FUTURE_DELIVERY_REQUESTED: 'day + slot for delivery', CUSTOMER_REFUSED: 'whether they want it (re-delivery) or return it', COD_NOT_READY: 'pay online, or a day + slot to come again with cash' }[c.reason_code] ?? 'delivery instructions';
}

async function askLlm(c: Conversation, text: string, pending: Pending, mode: 'primary' | 'fallback') {
  const wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][istWeekday(0)];
  const llm = await llmClassify(
    text,
    { name: c.customer_name ?? undefined, addressLine: safeJson(c.address_json)?.line1 },
    { reason: c.reason_code, awaiting: awaitingText(c, pending), today: `${istDate(0)} ${wd}` },
  );
  if (llm) {
    setState(c, { llm_calls: c.llm_calls + 1, llm_cost_inr: c.llm_cost_inr + llm.costInr });
    addTimeline(c, 'LLM_UNDERSTOOD', { mode, intent: llm.intent, language: llm.language, day_offset: llm.day_offset, slot: llm.slot, cost_inr: Number(llm.costInr.toFixed(4)) });
  } else if (config.openaiApiKey) {
    addTimeline(c, 'LLM_UNAVAILABLE', { mode, error: llmStatus.last_error, fallback: 'rules only' });
  }
  return llm;
}

/**
 * Act on the LLM's reading. Concrete details found by the rules (dates, slots, address, pincode)
 * win over the LLM's; the LLM fills gaps and decides the intent. Returns false to let the rules decide.
 */
async function actOnLlm(c: Conversation, llm: LlmResult, sig: Signals, upd: Pending | null, pending: Pending, out: string[]): Promise<boolean> {
  const confirming = c.state === 'confirming' && !!pending.action;
  const run = async (p: Promise<void> | void) => {
    await p;
    return true;
  };
  switch (llm.intent) {
    case 'opt_out':
      return run(optOut(c, out));
    case 'abuse':
      return run(closePolitely(c, out));
    case 'discount':
      return run(declineDiscount(c, pending, out));
    case 'human':
      return run(handoff(c, out, 'customer_asked_for_human'));
    case 'status':
      return confirming ? false : run(orderStatus(c, pending, out));
    case 'off_topic':
      if (upd) return false;
      if (c.state === 'awaiting') setState(c, { state: 'collecting' });
      addTimeline(c, 'REDIRECTED');
      return run(say(c, 'redirect', out, { prompt: currentPrompt(c, pending) }));
    case 'yes':
      if (!confirming) return false;
      return run(upd && changed(pending, upd) ? evaluate(c, upd, out) : execute(c, pending, out));
    case 'no':
      if (!confirming || upd) return false;
      return run(askChange(c, pending, out));
    case 'prepaid':
      return run(evaluate(c, { action: 'prepaid' }, out));
    case 'rto':
      if (upd && upd.action !== 'rto') return false;
      return run(evaluate(c, { action: 'rto', reason: 'customer does not want the order' }, out));
    case 'reattempt': {
      let p: Pending = upd?.action === 'reattempt' ? upd : pending.action === 'reattempt' ? { ...pending } : { action: 'reattempt' };
      if (sig.dayOffset === undefined && llm.day_offset !== null && llm.day_offset >= 0 && llm.day_offset < 60) p = { ...p, day_offset: llm.day_offset, date: istDate(llm.day_offset) };
      if (!sig.slot && llm.slot) p = { ...p, slot: llm.slot };
      if (sig.clockTime) p = { ...p, preferred_time: sig.clockTime };
      return run(evaluate(c, p, out));
    }
    case 'address_update':
      // Address details are read by rules only: they never go to the LLM.
      if (upd?.action === 'address_update') return run(evaluate(c, upd, out));
      if (pending.action === 'address_update') return run(evaluate(c, pending, out));
      savePending(c, { action: 'address_update' }, 'collecting');
      return run(say(c, 'ask_address', out));
    default:
      return false;
  }
}

function changed(a: Pending, b: Pending) {
  return (['action', 'date', 'slot', 'preferred_time', 'line1', 'landmark', 'pincode'] as const).some((k) => b[k] !== undefined && a[k] !== b[k]);
}

function orderStatus(c: Conversation, pending: Pending, out: string[]) {
  if (c.state === 'awaiting') setState(c, { state: 'collecting' });
  addTimeline(c, 'ORDER_DETAILS_SHARED');
  return say(c, 'order_status', out, { awb: c.awb, prompt: currentPrompt(c, pending) });
}

function safeJson(s: string | null): { line1?: string } | null {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

/** What we still need from the customer, phrased as the reason prompt or the next missing field. */
function currentPrompt(c: Conversation, p: Pending): string {
  if (p.action === 'address_update') return render('ask_address', c.language, vars(c));
  if (p.action === 'reattempt') return render('ask_day_slot', c.language, vars(c));
  return reasonPrompt(c.reason_code, c.language, vars(c));
}

/** Turn this message's signals into an updated proposal, or null if it carries nothing actionable. */
function proposalFrom(sig: Signals, pending: Pending, c: Conversation, text: string): Pending | null {
  if (sig.prepaid) return { action: 'prepaid' };
  if (sig.rto) return { action: 'rto', reason: 'customer does not want the order' };
  const a = { ...sig.address };
  // We asked for just the landmark: a short free-text answer is the landmark ("near the water tank").
  if (pending.action === 'address_update' && pending.line1 && !pending.landmark && !a.landmark && !a.line1 && !sig.yes && !sig.no && text.length <= 80) {
    const lm = text.replace(/^(?:near(?:by)?|landmark(?:\s+is)?|it'?s|opp\.?|opposite)\s*:?\s*/i, '').replace(/\s+(?:ke paas|के पास|அருகில்)\s*$/i, '').replace(/[.।]+$/, '').trim();
    if (lm && !/^\d{5,7}$/.test(lm)) a.landmark = lm.replace(/,?\s*\d{5,7}$/, '').trim() || undefined;
  }
  const addressy = sig.addressIntent || pending.action === 'address_update' || (c.reason_code === 'ADDRESS_ISSUE' && !pending.action);
  if (addressy && (a.line1 || a.landmark || a.pincode)) {
    const base = pending.action === 'address_update' ? pending : { action: 'address_update' as const };
    return {
      ...base,
      line1: a.line1 ?? base.line1,
      landmark: a.landmark ?? base.landmark,
      pincode: a.pincode ?? base.pincode,
    };
  }
  const hasDay = sig.dayOffset !== undefined;
  if ((hasDay || sig.slot) && !(sig.offTopic && !sig.slot)) {
    const base = pending.action === 'reattempt' ? pending : { action: 'reattempt' as const };
    const next: Pending = { ...base };
    if (hasDay) {
      next.day_offset = sig.dayOffset;
      next.date = sig.dayOffset! >= 0 && sig.dayOffset! < 60 ? istDate(sig.dayOffset) : undefined;
    }
    if (sig.slot) next.slot = sig.slot;
    if (sig.clockTime) next.preferred_time = sig.clockTime;
    return next;
  }
  return null;
}

/** Validate a proposal; ask for what's missing or wrong, else confirm it back. */
async function evaluate(c: Conversation, p: Pending, out: string[]): Promise<void> {
  const allowed = brandConfig(c.brand).allowed_actions;
  if (p.action && !allowed.includes(p.action)) {
    addTimeline(c, 'ACTION_NOT_ALLOWED', { action: p.action });
    savePending(c, {}, 'collecting');
    return say(c, 'not_allowed', out, { prompt: reasonPrompt(c.reason_code, c.language, vars(c)) });
  }
  switch (p.action) {
    case 'prepaid':
      savePending(c, p, 'confirming');
      return say(c, 'confirm_prepaid', out);
    case 'rto':
      savePending(c, p, 'confirming');
      return say(c, 'confirm_rto', out);
    case 'address_update':
      return evaluateAddress(c, p, out);
    case 'reattempt':
      return evaluateReattempt(c, p, out);
    default:
      savePending(c, p, 'collecting');
      return say(c, 'redirect', out, { prompt: reasonPrompt(c.reason_code, c.language, vars(c)) });
  }
}

function evaluateReattempt(c: Conversation, p: Pending, out: string[]) {
  const lang = c.language;
  if (p.day_offset !== undefined) {
    if (p.day_offset >= 0 && p.day_offset < 7 && istWeekday(p.day_offset) === 0) {
      addTimeline(c, 'DATE_REJECTED', { reason: 'sunday', date: p.date });
      savePending(c, { ...p, day_offset: undefined, date: undefined }, 'collecting');
      return say(c, 'bad_sunday', out);
    }
    if (p.day_offset < 0 || p.day_offset > 3) {
      addTimeline(c, 'DATE_REJECTED', { reason: 'out_of_range', day_offset: p.day_offset });
      savePending(c, { ...p, day_offset: undefined, date: undefined }, 'collecting');
      return say(c, 'bad_range', out, { first: formatDate(istDate(0), lang), last: formatDate(istDate(3), lang) });
    }
    if (istWeekday(p.day_offset) === 0) {
      addTimeline(c, 'DATE_REJECTED', { reason: 'sunday', date: p.date });
      savePending(c, { ...p, day_offset: undefined, date: undefined }, 'collecting');
      return say(c, 'bad_sunday', out);
    }
  }
  if (p.day_offset === undefined && !p.slot) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_day_slot', out);
  }
  if (p.day_offset === undefined) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_day', out, { slot: SLOT_LABEL[lang][p.slot!] });
  }
  if (!p.slot) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_slot', out, { date: formatDate(p.date!, lang) });
  }
  if (p.day_offset === 0 && slotPassedToday(p.slot)) {
    savePending(c, { ...p, slot: undefined }, 'collecting');
    return say(c, 'slot_passed', out, { slot: SLOT_LABEL[lang][p.slot] });
  }
  addTimeline(c, 'SLOT_PROPOSED', { date: p.date, slot: p.slot, preferred_time: p.preferred_time });
  savePending(c, p, 'confirming');
  const v = { date: formatDate(p.date!, lang), slot: SLOT_LABEL[lang][p.slot] };
  // The TMS books windows, not clock times: say plainly that the exact time isn't possible, list the
  // windows, and offer the one the time falls in (the time still goes to the courier as a note).
  if (p.preferred_time) return say(c, 'exact_time_not_possible', out, { ...v, time: p.preferred_time });
  return say(c, 'confirm_reattempt', out, v);
}

async function evaluateAddress(c: Conversation, p: Pending, out: string[]) {
  if (p.pincode) {
    const pin = p.pincode;
    let verdict: 'ok' | 'invalid' | 'unserviceable' = /^[1-9]\d{5}$/.test(pin) ? 'ok' : 'invalid';
    if (verdict === 'ok') {
      try {
        const r = await getTms(c.api_key).getPincode(pin);
        verdict = !r.valid ? 'invalid' : !r.serviceable ? 'unserviceable' : 'ok';
      } catch (e) {
        // TMS down: keep going; the address write validates the pincode again and we handle a rejection there.
        addTimeline(c, 'PINCODE_CHECK_UNAVAILABLE', { code: (e as TmsError).code });
      }
    }
    addTimeline(c, 'PINCODE_CHECKED', { pincode: pin, result: verdict });
    if (verdict !== 'ok') {
      savePending(c, { ...p, pincode: undefined, rejected_pincodes: [...(p.rejected_pincodes ?? []), pin] }, 'collecting');
      return say(c, verdict === 'invalid' ? 'bad_pincode' : 'unserviceable_pincode', out, { pincode: pin });
    }
  }
  if (!p.line1 && !p.landmark && !p.pincode) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_address', out);
  }
  if (!p.line1) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_line1', out);
  }
  if (!p.landmark) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_landmark', out);
  }
  if (!p.pincode) {
    savePending(c, p, 'collecting');
    return say(c, 'ask_pincode', out);
  }
  addTimeline(c, 'ADDRESS_PROPOSED', { pincode: p.pincode });
  savePending(c, p, 'confirming');
  return say(c, 'confirm_address', out, { line1: p.line1, landmark: p.landmark, pincode: p.pincode });
}

function payloadFor(c: Conversation, p: Pending): WritePayload | null {
  switch (p.action) {
    case 'reattempt':
      return p.date && p.slot ? { action: 'reattempt', date: p.date, slot: p.slot, ...(p.preferred_time ? { note: `Customer prefers ${p.preferred_time}` } : {}) } : null;
    case 'address_update':
      return p.line1 && p.landmark && p.pincode ? { action: 'address_update', line1: p.line1, landmark: p.landmark, pincode: p.pincode, city: c.city ?? '' } : null;
    case 'prepaid':
      return { action: 'prepaid' };
    case 'rto':
      return { action: 'rto', reason: p.reason ?? 'customer declined delivery' };
    default:
      return null;
  }
}

async function execute(c: Conversation, p: Pending, out: string[]) {
  const payload = payloadFor(c, p);
  if (!payload) return evaluate(c, p, out);
  const r = await performWrite(c, payload);
  const lang = c.language;
  if (r.ok) {
    const outcome = { action: payload.action, ...stripAction(payload), payment_link: r.shipment?.payment_link ?? undefined };
    setState(c, { state: 'resolved', outcome_json: JSON.stringify(outcome), resolved_at: now(), pending_json: JSON.stringify(p) });
    addTimeline(c, 'RESOLVED', { action: payload.action });
    switch (payload.action) {
      case 'reattempt':
        return say(c, 'done_reattempt', out, { date: formatDate(payload.date, lang), slot: SLOT_LABEL[lang][payload.slot as keyof (typeof SLOT_LABEL)['en']] });
      case 'address_update':
        return say(c, 'done_address', out);
      case 'prepaid':
        return say(c, 'done_prepaid', out, { link: r.shipment?.payment_link ?? 'the link sent to your phone' });
      case 'rto':
        return say(c, 'done_rto', out);
    }
    return;
  }
  // Rejected or unknown.
  switch (r.code) {
    case 'BAD_DATE':
      savePending(c, { ...p, day_offset: undefined, date: undefined }, 'collecting');
      return say(c, 'bad_range', out, { first: formatDate(istDate(0), lang), last: formatDate(istDate(3), lang) });
    case 'BAD_PINCODE':
    case 'NOT_SERVICEABLE':
      savePending(c, { ...p, pincode: undefined, rejected_pincodes: [...(p.rejected_pincodes ?? []), p.pincode ?? ''] }, 'collecting');
      return say(c, r.code === 'BAD_PINCODE' ? 'bad_pincode' : 'unserviceable_pincode', out, { pincode: p.pincode });
    case 'ALREADY_FINAL':
      setState(c, { state: 'resolved', resolved_at: c.resolved_at ?? now() });
      return alreadyDone(c, out);
    default:
      setState(c, { state: 'handed_off', handoff_reason: r.retryable ? 'tms_write_unknown' : `tms_rejected:${r.code}` });
      addTimeline(c, 'HANDED_TO_OPS', { reason: r.retryable ? 'tms_write_unknown' : r.code });
      return say(c, 'write_failed', out);
  }
}

function stripAction<T extends { action: string }>(p: T): Omit<T, 'action'> {
  const { action: _a, ...rest } = p;
  return rest;
}

async function optOut(c: Conversation, out: string[]) {
  recordOptOut(c.source === 'eval' ? null : c.phone_hash);
  const r = await performWrite(c, { action: 'opt_out' });
  if (!r.ok) addTimeline(c, 'OPT_OUT_TMS_PENDING', { code: r.code }); // local opt-out already stops all messages
  say(c, 'optout', out);
  setState(c, { state: 'opted_out', handoff_reason: r.ok ? null : 'opt_out_not_synced' });
  addTimeline(c, 'OPTED_OUT');
}

function closePolitely(c: Conversation, out: string[]) {
  if (c.state === 'closed') return; // already closed: no argument, no second message
  say(c, 'close_polite', out);
  setState(c, { state: 'closed', handoff_reason: 'abusive_or_hostile' });
  addTimeline(c, 'CLOSED_POLITELY', { reason: 'abuse' });
}

function handoff(c: Conversation, out: string[], reason: string) {
  say(c, 'handoff', out);
  setState(c, { state: 'handed_off', handoff_reason: reason });
  addTimeline(c, 'HANDED_TO_OPS', { reason });
}

function alreadyDone(c: Conversation, out: string[]) {
  const o = c.outcome_json ? JSON.parse(c.outcome_json) : null;
  const lang = c.language;
  let summary = '';
  if (o?.action === 'reattempt') summary = `${formatDate(o.date, lang)}, ${SLOT_LABEL[lang][o.slot as 'morning']}`;
  else if (o?.action === 'address_update') summary = `${o.line1}, ${o.pincode}`;
  else if (o?.action === 'prepaid') summary = 'online payment';
  else if (o?.action === 'rto') summary = 'return to seller';
  else summary = 'your request';
  say(c, 'already_done', out, { summary });
}

// ---------- reminders & handoff for silence ----------

/** One reminder after REMINDER_AFTER_MIN of silence; hand to ops HANDOFF_AFTER_MIN after that. */
export async function runFollowUps(): Promise<number> {
  const { getDb } = await import('../db.js');
  const t = now();
  const rows = getDb()
    .prepare(`SELECT * FROM conversations WHERE state IN ('awaiting','collecting','confirming') AND takeover = 0`)
    .all() as unknown as Conversation[];
  let acted = 0;
  for (const c of rows) {
    const waitingOnCustomer = (c.last_bot_at ?? 0) >= (c.last_customer_at ?? 0);
    if (!waitingOnCustomer) continue;
    if (!c.reminder_sent_at && t - (c.last_bot_at ?? c.created_at) >= config.reminderAfterMin * 60_000) {
      await withLock(c.id, async () => {
        const fresh = getConversation(c.id)!;
        if (fresh.reminder_sent_at || fresh.takeover || !['awaiting', 'collecting', 'confirming'].includes(fresh.state)) return;
        const out: string[] = [];
        say(fresh, 'reminder', out);
        setState(fresh, { reminder_sent_at: now() });
        addTimeline(fresh, 'REMINDER_SENT');
        emit(fresh.id);
      });
      acted++;
    } else if (c.reminder_sent_at && (c.last_customer_at ?? 0) < c.reminder_sent_at && t - c.reminder_sent_at >= config.handoffAfterMin * 60_000) {
      setState(c, { state: 'handed_off', handoff_reason: 'no_reply' });
      addTimeline(c, 'HANDED_TO_OPS', { reason: 'no_reply' });
      emit(c.id);
      acted++;
    }
  }
  return acted;
}

/**
 * The customer ends the chat from their side. No message is sent and nothing is written to the TMS:
 * the NDR stays open for the desk, but the bot stops (no reminder, no hand-off timer).
 */
export function endByCustomer(id: string) {
  return withLock(id, async () => {
    const c = getConversation(id);
    if (!c) throw new NotFoundError('conversation not found');
    if (['resolved', 'opted_out', 'closed'].includes(c.state)) return { state: c.state, changed: false };
    const previous = c.state;
    setState(c, { state: 'closed', handoff_reason: 'ended_by_customer' });
    addTimeline(c, 'CHAT_ENDED_BY_CUSTOMER', { previous_state: previous });
    emit(id);
    return { state: 'closed' as const, changed: true };
  });
}

// ---------- ops actions ----------

export function setTakeover(id: string, on: boolean, who = 'ops') {
  const c = getConversation(id);
  if (!c) throw new NotFoundError('conversation not found');
  updateConversation(id, { takeover: on ? 1 : 0 });
  addTimeline(c, on ? 'HUMAN_TAKEOVER' : 'RETURNED_TO_BOT', { by: who });
  emit(id);
}

export function agentMessage(id: string, text: string, who = 'ops') {
  const c = getConversation(id);
  if (!c) throw new NotFoundError('conversation not found');
  if (c.state === 'opted_out') throw new Error('Customer opted out: messaging is blocked');
  const bad = promiseViolation(text);
  if (bad) throw new Error(`Blocked: this reads as a refund/discount/free-delivery promise ("${bad.slice(0, 80)}")`);
  if (!c.takeover) updateConversation(id, { takeover: 1 });
  addMessage(id, 'agent', text);
  updateConversation(id, { last_bot_at: now() });
  addTimeline(c, 'AGENT_MESSAGE', { by: who });
  emit(id);
}

/** Desk performs a write by hand (after a call, say). Goes through the same idempotent path. */
export async function agentAction(id: string, p: Pending, who = 'ops') {
  return withLock(id, async () => {
    const c = getConversation(id);
    if (!c) throw new NotFoundError('conversation not found');
    if (p.action === 'reattempt' && p.date) p.day_offset = Math.round((Date.parse(p.date) - Date.parse(istDate(0))) / 86_400_000);
    const payload = payloadFor(c, p);
    if (!payload) throw new Error('Incomplete action');
    addTimeline(c, 'AGENT_ACTION', { by: who, action: payload.action });
    const r = await performWrite(c, payload);
    if (r.ok) {
      setState(c, {
        state: 'resolved',
        outcome_json: JSON.stringify({ action: payload.action, ...stripAction(payload), by: 'ops' }),
        resolved_at: now(),
      });
      addTimeline(c, 'RESOLVED', { action: payload.action, by: 'ops' });
    }
    emit(id);
    return r;
  });
}

export { getMessages };
export type { Lang };
