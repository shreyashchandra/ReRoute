import { getDb } from './db.js';
import { now } from './clock.js';
import type { Lang } from './agent/lang.js';

export type ConvState = 'awaiting' | 'collecting' | 'confirming' | 'resolved' | 'closed' | 'opted_out' | 'handed_off';
export type Sender = 'bot' | 'customer' | 'agent' | 'system';

export interface Pending {
  action?: 'reattempt' | 'address_update' | 'prepaid' | 'rto';
  date?: string;
  day_offset?: number;
  slot?: 'morning' | 'afternoon' | 'evening';
  /** Exact time the customer asked for; passed to the courier as a note (the TMS books slots only). */
  preferred_time?: string;
  line1?: string;
  landmark?: string;
  pincode?: string;
  /** Pincodes the customer gave that failed validation, for the timeline. */
  rejected_pincodes?: string[];
  reason?: string;
}

export interface Outcome {
  action: string;
  [k: string]: unknown;
}

export interface Conversation {
  id: string;
  tenant: string;
  api_key: string;
  source: string;
  awb: string;
  ndr_id: string;
  brand: string;
  reason_code: string;
  courier_remark: string | null;
  attempt_no: number | null;
  attempted_at: string | null;
  payment_mode: string | null;
  cod_amount: number | null;
  item: string | null;
  customer_name: string | null;
  phone_hash: string | null;
  phone_masked: string | null;
  city: string | null;
  address_json: string | null;
  language: Lang;
  state: ConvState;
  takeover: number;
  pending_json: string | null;
  outcome_json: string | null;
  handoff_reason: string | null;
  reminder_sent_at: number | null;
  last_customer_at: number | null;
  last_bot_at: number | null;
  first_reply_at: number | null;
  resolved_at: number | null;
  llm_calls: number;
  llm_cost_inr: number;
  created_at: number;
  updated_at: number;
}

export interface Message {
  id: number;
  conversation_id: string;
  sender: Sender;
  text: string;
  at: number;
}

export interface TimelineEvent {
  id: number;
  conversation_id: string | null;
  tenant: string;
  awb: string;
  event: string;
  detail: string | null;
  at: number;
}

type Row = Record<string, unknown>;

export function insertConversation(c: Omit<Conversation, 'created_at' | 'updated_at' | 'takeover' | 'llm_calls' | 'llm_cost_inr'>) {
  const t = now();
  const full: Conversation = { ...c, takeover: 0, llm_calls: 0, llm_cost_inr: 0, created_at: t, updated_at: t };
  const cols = Object.keys(full);
  getDb()
    .prepare(`INSERT INTO conversations (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...(cols.map((k) => (full as unknown as Row)[k] ?? null) as never[]));
  return full;
}

export function getConversation(id: string): Conversation | undefined {
  return getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation | undefined;
}

export function findConversationByAwb(tenant: string, awb: string): Conversation | undefined {
  return getDb()
    .prepare('SELECT * FROM conversations WHERE tenant = ? AND awb = ? ORDER BY created_at DESC LIMIT 1')
    .get(tenant, awb) as Conversation | undefined;
}

export function updateConversation(id: string, patch: Partial<Conversation>) {
  const entries = Object.entries({ ...patch, updated_at: now() });
  getDb()
    .prepare(`UPDATE conversations SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...(entries.map(([, v]) => (v === undefined ? null : v)) as never[]), id);
}

export function listConversations(f: { state?: string; reason?: string; brand?: string; language?: string; q?: string; limit?: number } = {}) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.state) {
    if (f.state === 'needs_ops') where.push(`(state = 'handed_off' OR takeover = 1)`);
    else if (f.state === 'active') where.push(`state IN ('awaiting','collecting','confirming')`);
    else (where.push('state = ?'), args.push(f.state));
  }
  if (f.reason) (where.push('reason_code = ?'), args.push(f.reason));
  if (f.brand) (where.push('brand = ?'), args.push(f.brand));
  if (f.language) (where.push('language = ?'), args.push(f.language));
  if (f.q) (where.push('(awb LIKE ? OR ndr_id LIKE ?)'), args.push(`%${f.q}%`, `%${f.q}%`));
  const sql = `SELECT * FROM conversations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ?`;
  return getDb().prepare(sql).all(...(args as never[]), f.limit ?? 500) as unknown as Conversation[];
}

export function addMessage(conversationId: string, sender: Sender, text: string): Message {
  const at = now();
  const r = getDb().prepare('INSERT INTO messages (conversation_id, sender, text, at) VALUES (?,?,?,?)').run(conversationId, sender, text, at);
  return { id: Number(r.lastInsertRowid), conversation_id: conversationId, sender, text, at };
}

export function getMessages(conversationId: string): Message[] {
  return getDb().prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id').all(conversationId) as unknown as Message[];
}

export function addTimeline(c: Pick<Conversation, 'id' | 'tenant' | 'awb'>, event: string, detail?: unknown) {
  getDb()
    .prepare('INSERT INTO timeline (conversation_id, tenant, awb, event, detail, at) VALUES (?,?,?,?,?,?)')
    .run(c.id, c.tenant, c.awb, event, detail === undefined ? null : JSON.stringify(detail), now());
}

export function getTimeline(tenant: string, awb: string): TimelineEvent[] {
  return getDb().prepare('SELECT * FROM timeline WHERE tenant = ? AND awb = ? ORDER BY id').all(tenant, awb) as unknown as TimelineEvent[];
}

export function isOptedOut(phoneHash: string | null): boolean {
  if (!phoneHash) return false;
  return !!getDb().prepare('SELECT 1 FROM optouts WHERE phone_hash = ?').get(phoneHash);
}

export function recordOptOut(phoneHash: string | null) {
  if (!phoneHash) return;
  getDb().prepare('INSERT OR IGNORE INTO optouts (phone_hash, at) VALUES (?, ?)').run(phoneHash, now());
}

export function markNdrSeen(tenant: string, ndrId: string): boolean {
  const r = getDb().prepare('INSERT OR IGNORE INTO seen_ndrs (tenant, ndr_id, at) VALUES (?,?,?)').run(tenant, ndrId, now());
  return Number(r.changes) > 0;
}

export function pendingOf(c: Conversation): Pending {
  return c.pending_json ? (JSON.parse(c.pending_json) as Pending) : {};
}
export function outcomeOf(c: Conversation): Outcome | null {
  return c.outcome_json ? (JSON.parse(c.outcome_json) as Outcome) : null;
}
