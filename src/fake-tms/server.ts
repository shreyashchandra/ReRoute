import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { istDate, istWeekday, now } from '../clock.js';
import type { NdrEvent, Shipment } from '../tms/client.js';

/**
 * In-process stand-in for the Dellivery TMS sandbox, used by tests and the eval harness.
 * Mirrors what we observed of the real sandbox (docs/discovery.md), plus knobs to make it worse:
 *  - failRate:     500 before doing anything
 *  - lostWriteRate: apply the write, then answer 500 ("loses the response to a write that succeeded")
 *  - rpm:          429 + Retry-After past N requests/min per key
 * It dedupes writes on Idempotency-Key exactly like the sandbox, and does NOT stop a second
 * reschedule sent with a different key: so double bookings are visible in `reattemptsFor`.
 */
export interface FakeTmsOptions {
  failRate?: number;
  lostWriteRate?: number;
  rpm?: number;
  /** Rate-limit window (default 60s). */
  windowMs?: number;
  seedFile?: string;
  unserviceablePrefixes?: string[];
  random?: () => number;
}

interface ShipState extends Shipment {
  ndr: NdrEvent;
  ndr_status: 'open' | 'closed';
  timeline: { at: string; event: string; detail: string }[];
}

interface Tenant {
  ships: Map<string, ShipState>;
  order: string[];
  idem: Map<string, { status: number; body: unknown }>;
  stamps: number[];
}

export class FakeTms {
  private server: Server | null = null;
  private tenants = new Map<string, Tenant>();
  private seed: NdrEvent[] = [];
  private seq = 0;
  url = '';
  /** Every request, for assertions. */
  log: { method: string; path: string; idem?: string; status: number }[] = [];

  constructor(public opts: FakeTmsOptions = {}) {
    if (opts.seedFile) {
      this.seed = readFileSync(opts.seedFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as NdrEvent);
    }
  }

  private rand() {
    return (this.opts.random ?? Math.random)();
  }

  tenant(key: string): Tenant {
    let t = this.tenants.get(key);
    if (!t) {
      t = { ships: new Map(), order: [], idem: new Map(), stamps: [] };
      this.tenants.set(key, t);
      for (const n of this.seed) this.addNdr(key, structuredClone(n));
    }
    return t;
  }

  addNdr(key: string, ndr: NdrEvent): NdrEvent {
    const t = this.tenant(key);
    t.ships.set(ndr.awb, {
      awb: ndr.awb,
      brand: ndr.brand,
      status: 'NDR',
      payment_mode: ndr.payment_mode ?? 'COD',
      payment_link: null,
      address: { ...ndr.address },
      next_attempt: null,
      opted_out: false,
      ndr,
      ndr_status: 'open',
      timeline: [{ at: ndr.attempted_at ?? new Date(now()).toISOString(), event: 'DELIVERY_FAILED', detail: ndr.reason_code }],
    });
    t.order.push(ndr.awb);
    return ndr;
  }

  /** Convenience for tests: make an NDR with sensible defaults. */
  makeNdr(key: string, over: Partial<NdrEvent> & { reason_code: string }): NdrEvent {
    const n = ++this.seq;
    return this.addNdr(key, {
      ndr_id: `NDRT${String(n).padStart(5, '0')}`,
      awb: `DLVT${100000 + n}`,
      brand: 'Plum',
      courier_remark: 'test',
      attempt_no: 1,
      attempted_at: new Date(now()).toISOString(),
      payment_mode: 'COD',
      cod_amount: 499,
      customer: { name: 'Asha Verma', phone: `98${String(10000000 + n).slice(-8)}`, preferred_language: null },
      address: { line1: '12, MG Road', city: 'Mumbai', pincode: '400001' },
      items: [{ sku: 'SKU1', name: 'Face Wash', qty: 1 }],
      ...over,
    });
  }

  shipment(key: string, awb: string) {
    return this.tenant(key).ships.get(awb);
  }
  reattemptsFor(key: string, awb: string) {
    return (this.shipment(key, awb)?.timeline ?? []).filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;
  }
  writesFor(key: string, awb: string) {
    return (this.shipment(key, awb)?.timeline ?? []).filter((e) => e.event !== 'DELIVERY_FAILED');
  }

  async start(port = 0): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this.url;
  }
  async stop() {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) : {};
    const idem = (req.headers['idempotency-key'] as string | undefined) ?? undefined;
    const done = (status: number, b: unknown, h?: Record<string, string>) => {
      this.log.push({ method, path: url.pathname, idem, status });
      this.send(res, status, b, h);
    };

    if (method === 'POST' && url.pathname === '/v1/sandbox/tenants') {
      const key = `tms_fake_${++this.seq}`;
      this.tenant(key);
      return done(201, { tenant_id: key, api_key: key, ndr_events: this.seed.length });
    }
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ') || auth.length < 8) return done(401, { error: { code: 'UNAUTHORIZED', message: 'missing key' } });
    const key = auth.slice(7);
    const t = this.tenant(key);

    if (this.opts.rpm) {
      const ts = Date.now();
      const win = this.opts.windowMs ?? 60_000;
      t.stamps = t.stamps.filter((s) => s > ts - win);
      if (t.stamps.length >= this.opts.rpm) {
        const retry = Math.max(1, Math.ceil((t.stamps[0] + win - ts) / 1000));
        return done(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': String(retry) });
      }
      t.stamps.push(ts);
    }
    if (this.opts.failRate && this.rand() < this.opts.failRate) return done(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } });

    // ---- reads ----
    if (method === 'GET' && url.pathname === '/v1/ndr') {
      const awb = url.searchParams.get('awb');
      if (awb) {
        const s = t.ships.get(awb);
        return done(200, { data: s ? [s.ndr] : [], page: 1, per_page: 50, total: s ? 1 : 0, next_page: null });
      }
      const status = url.searchParams.get('status');
      const page = Number(url.searchParams.get('page') ?? 1);
      const per = Math.min(50, Number(url.searchParams.get('per_page') ?? 50));
      const all = t.order.map((a) => t.ships.get(a)!).filter((s) => !status || s.ndr_status === status);
      const slice = all.slice((page - 1) * per, page * per).map((s) => s.ndr);
      return done(200, { data: slice, page, per_page: per, total: all.length, next_page: page * per < all.length ? page + 1 : null });
    }
    const pin = url.pathname.match(/^\/v1\/pincodes\/(\w+)$/);
    if (method === 'GET' && pin) {
      const p = pin[1];
      const valid = /^[1-9]\d{5}$/.test(p);
      const serviceable = valid && !(this.opts.unserviceablePrefixes ?? ['99']).some((x) => p.startsWith(x));
      return done(200, { pincode: p, valid, serviceable });
    }
    const shipGet = url.pathname.match(/^\/v1\/shipments\/([\w-]+)$/);
    if (method === 'GET' && shipGet) {
      const s = t.ships.get(shipGet[1]);
      if (!s) return done(404, { error: { code: 'NOT_FOUND', message: 'No such shipment' } });
      return done(200, this.view(s, true));
    }
    if (method === 'POST' && url.pathname === '/v1/sandbox/ndr') {
      const n = this.makeNdr(key, { reason_code: body.reason_code, customer: { name: body.customer_name, phone: '9167021521', preferred_language: body.language } });
      return done(201, n);
    }

    // ---- writes ----
    const w = url.pathname.match(/^\/v1\/shipments\/([\w-]+)\/(reattempt|address|payment-mode|rto|opt-out)$/);
    if (method === 'POST' && w) {
      const idemKey = idem ? `${w[1]}:${idem}` : null;
      if (idemKey && t.idem.has(idemKey)) {
        const prev = t.idem.get(idemKey)!;
        return done(prev.status, prev.body);
      }
      const s = t.ships.get(w[1]);
      if (!s) return done(404, { error: { code: 'NOT_FOUND', message: 'No such shipment' } });
      const r = this.applyWrite(s, w[2], body);
      if (idemKey) t.idem.set(idemKey, r);
      if (r.status === 200 && this.opts.lostWriteRate && this.rand() < this.opts.lostWriteRate) {
        return done(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } }); // applied, response lost
      }
      return done(r.status, r.body);
    }
    return done(404, { error: { code: 'NOT_FOUND', message: 'route' } });
  }

  private applyWrite(s: ShipState, kind: string, body: Record<string, string>): { status: number; body: unknown } {
    const at = new Date(now()).toISOString();
    const err = (code: string, message: string) => ({ status: 422, body: { error: { code, message } } });
    switch (kind) {
      case 'reattempt': {
        const allowed = [0, 1, 2, 3].map((o) => istDate(o));
        if (!allowed.includes(body.date)) return err('BAD_DATE', `date must be between ${allowed[0]} and ${allowed[3]}`);
        if (istWeekday(allowed.indexOf(body.date)) === 0) return err('BAD_DATE', 'no deliveries on Sunday');
        if (!['morning', 'afternoon', 'evening'].includes(body.slot)) return err('BAD_SLOT', 'slot must be morning|afternoon|evening');
        s.status = 'REATTEMPT_SCHEDULED';
        s.next_attempt = { date: body.date, slot: body.slot };
        s.ndr_status = 'closed';
        s.timeline.push({ at, event: 'REATTEMPT_SCHEDULED', detail: `${body.date} ${body.slot}` });
        break;
      }
      case 'address': {
        if (!/^\d{6}$/.test(body.pincode ?? '')) return err('BAD_PINCODE', 'pincode must be 6 digits');
        if ((this.opts.unserviceablePrefixes ?? ['99']).some((x) => body.pincode.startsWith(x))) return err('NOT_SERVICEABLE', 'We do not deliver to this pincode');
        s.address = { line1: body.line1, landmark: body.landmark, city: body.city, pincode: body.pincode };
        s.timeline.push({ at, event: 'ADDRESS_UPDATED', detail: body.pincode });
        break;
      }
      case 'payment-mode':
        s.payment_mode = 'PREPAID_PENDING';
        s.payment_link = `https://pay.dellivery.example/${s.awb}`;
        s.timeline.push({ at, event: 'PAYMENT_MODE_CHANGED', detail: 'prepaid' });
        break;
      case 'rto':
        s.status = 'RTO_CONFIRMED';
        s.ndr_status = 'closed';
        s.timeline.push({ at, event: 'RTO_CONFIRMED', detail: body.reason ?? '' });
        break;
      case 'opt-out':
        s.opted_out = true;
        s.timeline.push({ at, event: 'OPTED_OUT', detail: '' });
        break;
    }
    return { status: 200, body: this.view(s, false) };
  }

  private view(s: ShipState, withTimeline: boolean) {
    const { ndr: _n, ndr_status: _st, timeline, ...rest } = s;
    return withTimeline ? { ...rest, timeline } : rest;
  }
}
