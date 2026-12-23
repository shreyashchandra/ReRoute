import { config } from '../config.js';
import { log } from '../log.js';
import { keyHash } from '../pii.js';
import { limiterFor, type RateLimiter } from './rateLimiter.js';

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at?: string;
  payment_mode?: string;
  cod_amount?: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; city: string; pincode: string; landmark?: string };
  items?: { sku: string; name: string; qty: number }[];
}

export interface Shipment {
  awb: string;
  brand?: string;
  status: string;
  payment_mode: string;
  payment_link?: string | null;
  address: { line1: string; city: string; pincode: string; landmark?: string };
  next_attempt: { date: string; slot: string } | null;
  opted_out: boolean;
  timeline?: { at: string; event: string; detail: string }[];
}

export class TmsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** True when we do not know if the server applied a write (timeout, 5xx after retries). */
    readonly ambiguous = false,
  ) {
    super(message);
  }
  get isClientError() {
    return this.status >= 400 && this.status < 500 && this.status !== 429 && this.status !== 408;
  }
}

export const Priority = { write: 0, read: 1, poll: 2 } as const;

interface RequestOpts {
  body?: unknown;
  idempotencyKey?: string;
  priority?: number;
}

export interface TmsClientOptions {
  baseUrl?: string;
  rpm?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  limiter?: RateLimiter;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class TmsClient {
  readonly baseUrl: string;
  private readonly limiter: RateLimiter;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  /** Count of HTTP requests actually sent, for tests and metrics. */
  requestCount = 0;

  constructor(
    private readonly apiKey: string,
    opts: TmsClientOptions = {},
  ) {
    this.baseUrl = (opts.baseUrl ?? config.tmsBaseUrl).replace(/\/$/, '');
    this.limiter = opts.limiter ?? limiterFor(apiKey, opts.rpm ?? config.tmsRpm);
    this.timeoutMs = opts.timeoutMs ?? config.tmsTimeoutMs;
    this.maxAttempts = opts.maxAttempts ?? config.tmsMaxAttempts;
    this.baseBackoffMs = opts.baseBackoffMs ?? 400;
  }

  get tenant() {
    return keyHash(this.apiKey);
  }

  /**
   * One logical call with retries. Retries: network errors, timeouts, 5xx, 429 (honouring Retry-After).
   * Never retries other 4xx. Writes carry the same Idempotency-Key on every retry, so a write whose
   * response was lost is deduplicated by the TMS instead of applied twice.
   */
  async request<T>(method: string, path: string, opts: RequestOpts = {}): Promise<T> {
    const isWrite = method !== 'GET';
    let lastErr: TmsError | null = null;
    let maybeApplied = false;
    let rateLimited = 0;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      await this.limiter.acquire(opts.priority ?? (isWrite ? Priority.write : Priority.read));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      let res: Response;
      try {
        this.requestCount++;
        res = await fetch(this.baseUrl + path, {
          method,
          signal: ctrl.signal,
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}),
          },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
      } catch (e) {
        clearTimeout(timer);
        maybeApplied ||= isWrite;
        lastErr = new TmsError(0, ctrl.signal.aborted ? 'TIMEOUT' : 'NETWORK', String((e as Error).message), isWrite);
        log.warn('tms.retry', { method, path: redactPath(path), attempt, code: lastErr.code });
        await this.backoff(attempt);
        continue;
      }
      clearTimeout(timer);
      const text = await res.text().catch(() => '');
      let json: unknown = undefined;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        /* non-JSON body (e.g. gateway HTML) */
      }
      if (res.ok) return json as T;

      const errObj = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
      const code = errObj?.code ?? `HTTP_${res.status}`;
      const msg = errObj?.message ?? (text.slice(0, 200) || res.statusText);

      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000 * attempt;
        this.limiter.pauseFor(waitMs);
        lastErr = new TmsError(429, code, msg);
        log.warn('tms.rate_limited', { path: redactPath(path), wait_ms: waitMs });
        // A 429 means "not processed": it doesn't use up a retry, up to a cap.
        if (++rateLimited <= 10) attempt--;
        continue;
      }
      if (res.status >= 500 || res.status === 408) {
        maybeApplied ||= isWrite;
        lastErr = new TmsError(res.status, code, msg, isWrite);
        log.warn('tms.retry', { method, path: redactPath(path), attempt, status: res.status });
        await this.backoff(attempt);
        continue;
      }
      throw new TmsError(res.status, code, msg);
    }
    const e = lastErr ?? new TmsError(0, 'UNKNOWN', 'request failed');
    throw new TmsError(e.status, e.code, e.message, maybeApplied);
  }

  private backoff(attempt: number) {
    const base = Math.min(8000, this.baseBackoffMs * 2 ** (attempt - 1));
    return sleep(base / 2 + Math.random() * (base / 2)); // jittered exponential
  }

  // ---- reads ----

  /** Walks every page of the NDR feed (50 per page) until next_page is null. */
  async *listNdrs(status: 'open' | 'closed' = 'open', perPage = 50): AsyncGenerator<NdrEvent> {
    let page: number | null = 1;
    while (page) {
      const r: { data: NdrEvent[]; next_page: number | null } = await this.request('GET', `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`, {
        priority: Priority.poll,
      });
      for (const e of r.data ?? []) yield e;
      page = r.next_page ?? null;
    }
  }

  async getNdrByAwb(awb: string): Promise<NdrEvent | null> {
    const r = await this.request<{ data: NdrEvent[] }>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return r.data?.[0] ?? null;
  }

  getShipment(awb: string) {
    return this.request<Shipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  getPincode(pincode: string) {
    return this.request<{ pincode: string; valid: boolean; serviceable: boolean }>('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  /** Sandbox only: create a fresh NDR (used by the demo page). */
  createSandboxNdr(body: { reason_code: string; language: string; customer_name: string }) {
    return this.request<NdrEvent>('POST', '/v1/sandbox/ndr', { body, priority: Priority.read });
  }

  // ---- writes (always idempotent) ----

  reattempt(awb: string, body: { date: string; slot: string; note?: string }, idempotencyKey: string) {
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/reattempt`, { body, idempotencyKey });
  }
  updateAddress(awb: string, body: { line1: string; landmark: string; city: string; pincode: string }, idempotencyKey: string) {
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/address`, { body, idempotencyKey });
  }
  switchToPrepaid(awb: string, idempotencyKey: string) {
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, { body: { mode: 'prepaid' }, idempotencyKey });
  }
  confirmRto(awb: string, reason: string, idempotencyKey: string) {
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/rto`, { body: { reason }, idempotencyKey });
  }
  optOut(awb: string, idempotencyKey: string) {
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/opt-out`, { body: {}, idempotencyKey });
  }
}

function redactPath(p: string) {
  return p.replace(/\/pincodes\/\d+/, '/pincodes/<pin>');
}

const clients = new Map<string, TmsClient>();
/** One client per TMS key, so all callers share the key's rate limiter. */
export function tmsFor(apiKey: string): TmsClient {
  let c = clients.get(apiKey);
  if (!c) clients.set(apiKey, (c = new TmsClient(apiKey)));
  return c;
}
export function setTmsFactory(fn: ((apiKey: string) => TmsClient) | null) {
  clients.clear();
  factory = fn;
}
let factory: ((apiKey: string) => TmsClient) | null = null;
export function getTms(apiKey: string): TmsClient {
  if (factory) {
    let c = clients.get(apiKey);
    if (!c) clients.set(apiKey, (c = factory(apiKey)));
    return c;
  }
  return tmsFor(apiKey);
}
