import { join } from 'node:path';
import { PILOT_PACK } from '../src/paths.js';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeTms } from '../src/fake-tms/server.js';
import { TmsClient, TmsError } from '../src/tms/client.js';
import { RateLimiter } from '../src/tms/rateLimiter.js';

let fake: FakeTms;
afterEach(async () => fake?.stop());

const client = (opts: ConstructorParameters<typeof TmsClient>[1] = {}) =>
  new TmsClient(`k_${Math.random()}`, { baseUrl: fake.url, baseBackoffMs: 1, maxAttempts: 8, rpm: 1_000_000, ...opts });

describe('TMS client', () => {
  it('walks every page of the NDR feed', async () => {
    fake = new FakeTms({ seedFile: join(PILOT_PACK, 'ndr_events.jsonl') });
    await fake.start();
    const c = client();
    let n = 0;
    for await (const _ of c.listNdrs('open')) n++;
    expect(n).toBe(2000);
    expect(c.requestCount).toBe(40); // 50 per page
  });

  it('retries 500s with backoff and succeeds', async () => {
    let i = 0;
    fake = new FakeTms({ failRate: 0.5, random: () => (i++ % 2 === 0 ? 0 : 0.99) }); // fail, ok, fail, ok...
    await fake.start();
    const c = client();
    const r = await c.getPincode('560038');
    expect(r.serviceable).toBe(true);
    expect(c.requestCount).toBe(2);
  });

  it('honours 429 Retry-After instead of failing', async () => {
    fake = new FakeTms({ rpm: 3, windowMs: 1500 });
    await fake.start();
    const c = client();
    const t0 = Date.now();
    for (let k = 0; k < 4; k++) await c.getPincode('560038');
    expect(fake.log.filter((l) => l.status === 429).length).toBeGreaterThanOrEqual(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
  }, 70_000);

  it('does not retry 4xx', async () => {
    fake = new FakeTms();
    await fake.start();
    const c = client();
    const ndr = fake.makeNdr('k', { reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const k2 = new TmsClient('k', { baseUrl: fake.url, baseBackoffMs: 1, rpm: 1_000_000 });
    await expect(k2.reattempt(ndr.awb, { date: '2030-01-01', slot: 'morning' }, 'x')).rejects.toMatchObject({ code: 'BAD_DATE' });
    expect(k2.requestCount).toBe(1);
    void c;
  });

  it('a write whose response is lost is retried with the same key and applied once', async () => {
    let i = 0;
    fake = new FakeTms({ lostWriteRate: 1, random: () => (i++ < 1 ? 0 : 0.99) }); // first response lost
    await fake.start();
    const ndr = fake.makeNdr('k', { reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const c = new TmsClient('k', { baseUrl: fake.url, baseBackoffMs: 1, rpm: 1_000_000 });
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 86_400_000));
    const isSunday = new Date(date + 'T00:00:00Z').getUTCDay() === 0;
    const d = isSunday ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 2 * 86_400_000)) : date;
    const s = await c.reattempt(ndr.awb, { date: d, slot: 'evening' }, 'ndr:X:reattempt');
    expect(s.status).toBe('REATTEMPT_SCHEDULED');
    expect(fake.reattemptsFor('k', ndr.awb)).toBe(1);
    expect(fake.log.filter((l) => l.idem === 'ndr:X:reattempt').length).toBe(2);
  });

  it('marks a write as ambiguous when retries run out', async () => {
    fake = new FakeTms({ failRate: 1 });
    await fake.start();
    const c = client({ maxAttempts: 3 });
    const e = await c.switchToPrepaid('DLV1', 'k1').catch((x) => x as TmsError);
    expect(e).toBeInstanceOf(TmsError);
    expect((e as TmsError).ambiguous).toBe(true);
  });
});

describe('rate limiter', () => {
  it('never exceeds the limit per window and serves writes first', async () => {
    let t = 0;
    const rl = new RateLimiter(2, 1000, () => t);
    const order: string[] = [];
    const p = [rl.acquire(2).then(() => order.push('poll1')), rl.acquire(2).then(() => order.push('poll2')), rl.acquire(2).then(() => order.push('poll3')), rl.acquire(0).then(() => order.push('write'))];
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['poll1', 'poll2']);
    t = 1001;
    await new Promise((r) => setTimeout(r, 1100));
    await Promise.race([Promise.all(p), new Promise((r) => setTimeout(r, 50))]);
    expect(order[2]).toBe('write');
  });
});
