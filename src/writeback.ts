import { getDb } from './db.js';
import { now } from './clock.js';
import { log } from './log.js';
import { addTimeline, type Conversation } from './store.js';
import { getTms, TmsError, type Shipment } from './tms/client.js';

export type WriteAction = 'reattempt' | 'address_update' | 'prepaid' | 'rto' | 'opt_out';

export type WritePayload =
  | { action: 'reattempt'; date: string; slot: string; note?: string }
  | { action: 'address_update'; line1: string; landmark: string; city: string; pincode: string }
  | { action: 'prepaid' }
  | { action: 'rto'; reason: string }
  | { action: 'opt_out' };

export type WriteResult =
  | { ok: true; shipment: Shipment | null; deduped: boolean }
  | { ok: false; error: string; code: string; retryable: boolean };

/** Outcomes that end the NDR. Only one of them may ever be written per shipment. */
const TERMINAL: WriteAction[] = ['reattempt', 'rto'];

/**
 * Idempotency key: one per (NDR, action). Fixed, never random, so a retry, a restarted
 * process, or a second conversation about the same NDR all collapse onto one TMS write.
 * (Probing the sandbox showed a different key DOES create a second reschedule.)
 */
export function idempotencyKey(c: Pick<Conversation, 'ndr_id'>, action: WriteAction) {
  return `ndr:${c.ndr_id}:${action}`;
}

interface WriteRow {
  idempotency_key: string;
  status: string;
  response: string | null;
  action: string;
  payload: string;
}

function row(tenant: string, key: string): WriteRow | undefined {
  return getDb().prepare('SELECT * FROM writes WHERE tenant = ? AND idempotency_key = ?').get(tenant, key) as WriteRow | undefined;
}

function upsert(c: Conversation, key: string, action: WriteAction, payload: unknown, status: string, response?: unknown) {
  getDb()
    .prepare(
      `INSERT INTO writes (idempotency_key, tenant, awb, action, payload, status, response, attempts, updated_at)
       VALUES (?,?,?,?,?,?,?,1,?)
       ON CONFLICT(tenant, idempotency_key) DO UPDATE SET status = excluded.status, response = excluded.response,
         attempts = writes.attempts + 1, updated_at = excluded.updated_at`,
    )
    .run(key, c.tenant, c.awb, action, JSON.stringify(payload), status, response === undefined ? null : JSON.stringify(response), now());
}

/** A finished terminal write for this shipment (any NDR, any conversation), if there is one. */
export function terminalWriteFor(c: Pick<Conversation, 'tenant' | 'awb'>): WriteRow | undefined {
  return getDb()
    .prepare(`SELECT * FROM writes WHERE tenant = ? AND awb = ? AND status = 'done' AND action IN ('reattempt','rto') LIMIT 1`)
    .get(c.tenant, c.awb) as WriteRow | undefined;
}

/** Does the shipment, as the TMS reports it now, already reflect this write? */
function reflects(s: Shipment, p: WritePayload): boolean {
  switch (p.action) {
    case 'reattempt':
      return s.next_attempt?.date === p.date && s.next_attempt?.slot === p.slot;
    case 'address_update':
      return s.address?.pincode === p.pincode && s.address?.line1 === p.line1;
    case 'prepaid':
      return /PREPAID/i.test(s.payment_mode ?? '');
    case 'rto':
      return /RTO/i.test(s.status ?? '');
    case 'opt_out':
      return !!s.opted_out;
  }
}

/**
 * The single path for every TMS write.
 * 1. Local ledger: a write already done for this key is never sent again.
 * 2. One terminal outcome per shipment: no reattempt after RTO, no second reschedule.
 * 3. Send with a fixed Idempotency-Key; the client retries 5xx/timeouts with the same key.
 * 4. If retries run out with the outcome unknown (lost response), read the shipment back:
 *    if the TMS shows the change, it succeeded; if not, mark unknown and hand to ops.
 */
export async function performWrite(c: Conversation, payload: WritePayload): Promise<WriteResult> {
  const action = payload.action;
  const key = idempotencyKey(c, action);
  const prior = row(c.tenant, key);
  if (prior?.status === 'done') {
    addTimeline(c, 'WRITE_DEDUPED', { action, key });
    return { ok: true, shipment: prior.response ? (JSON.parse(prior.response) as Shipment) : null, deduped: true };
  }
  if (TERMINAL.includes(action)) {
    const t = terminalWriteFor(c);
    if (t && t.idempotency_key !== key) {
      addTimeline(c, 'WRITE_BLOCKED', { action, reason: `shipment already has ${t.action}` });
      return { ok: false, code: 'ALREADY_FINAL', error: `Shipment already has a final outcome (${t.action})`, retryable: false };
    }
  }

  const tms = getTms(c.api_key);
  upsert(c, key, action, payload, 'pending');
  addTimeline(c, 'TMS_WRITE_SENT', { action, key, ...publicPayload(payload) });
  try {
    let s: Shipment;
    switch (payload.action) {
      case 'reattempt':
        s = await tms.reattempt(c.awb, { date: payload.date, slot: payload.slot, note: payload.note ? `${payload.note} (NDR rescue ${c.ndr_id})` : `NDR rescue ${c.ndr_id}` }, key);
        break;
      case 'address_update':
        s = await tms.updateAddress(c.awb, { line1: payload.line1, landmark: payload.landmark, city: payload.city, pincode: payload.pincode }, key);
        break;
      case 'prepaid':
        s = await tms.switchToPrepaid(c.awb, key);
        break;
      case 'rto':
        s = await tms.confirmRto(c.awb, payload.reason, key);
        break;
      case 'opt_out':
        s = await tms.optOut(c.awb, key);
        break;
    }
    upsert(c, key, action, payload, 'done', s);
    addTimeline(c, 'TMS_WRITE_OK', { action, status: s?.status, next_attempt: s?.next_attempt ?? null, payment_mode: s?.payment_mode });
    return { ok: true, shipment: s, deduped: false };
  } catch (e) {
    const err = e instanceof TmsError ? e : new TmsError(0, 'UNKNOWN', String(e), true);
    if (err.isClientError) {
      upsert(c, key, action, payload, 'failed', { code: err.code, message: err.message });
      addTimeline(c, 'TMS_WRITE_REJECTED', { action, code: err.code, message: err.message });
      return { ok: false, code: err.code, error: err.message, retryable: false };
    }
    // Outcome unknown: the write may have landed and only the response was lost. Read back.
    log.warn('writeback.ambiguous', { awb: c.awb, action, code: err.code });
    try {
      const s = await tms.getShipment(c.awb);
      if (reflects(s, payload)) {
        upsert(c, key, action, payload, 'done', s);
        addTimeline(c, 'TMS_WRITE_OK', { action, reconciled: true, status: s.status });
        return { ok: true, shipment: s, deduped: false };
      }
    } catch {
      /* fall through */
    }
    upsert(c, key, action, payload, 'unknown', { code: err.code, message: err.message });
    addTimeline(c, 'TMS_WRITE_UNKNOWN', { action, code: err.code });
    return { ok: false, code: err.code, error: err.message, retryable: true };
  }
}

/** Timeline detail without PII (no address line). */
function publicPayload(p: WritePayload) {
  switch (p.action) {
    case 'reattempt':
      return { date: p.date, slot: p.slot };
    case 'address_update':
      return { pincode: p.pincode.slice(0, 3) + '***' };
    case 'rto':
      return { reason: p.reason };
    default:
      return {};
  }
}

export function writesFor(tenant: string, awb: string) {
  return getDb().prepare('SELECT idempotency_key, action, status, attempts, updated_at FROM writes WHERE tenant = ? AND awb = ?').all(tenant, awb);
}
