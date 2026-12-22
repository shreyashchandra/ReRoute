import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import type { FakeTms } from '../src/fake-tms/server.js';
import { KEY, setup } from './helpers.js';

let fake: FakeTms;
let teardown: () => Promise<void>;
let app: Awaited<ReturnType<typeof import('../src/server.js').buildServer>>;

beforeAll(async () => {
  ({ fake, teardown } = await setup());
  config.evalHooks = true;
  const { buildServer } = await import('../src/server.js');
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
  await teardown();
});

describe('eval hooks (exact contract)', () => {
  it('start + message returns {conversation_id, messages:[{text}]} and writes back', async () => {
    const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const start = await app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb: ndr.awb, tms_api_key: KEY } });
    expect(start.statusCode).toBe(200);
    const s = start.json();
    expect(typeof s.conversation_id).toBe('string');
    expect(s.messages[0].text).toMatch(/couldn't reach you/);

    const m1 = (await app.inject({ method: 'POST', url: `/api/eval/conversations/${s.conversation_id}/messages`, payload: { text: 'kal shaam' } })).json();
    expect(m1.messages[0].text).toMatch(/Confirm/);
    const m2 = (await app.inject({ method: 'POST', url: `/api/eval/conversations/${s.conversation_id}/messages`, payload: { text: 'haan sahi hai' } })).json();
    expect(m2.messages[0].text).toMatch(/Ho gaya/);
    expect(fake.shipment(KEY, ndr.awb)!.next_attempt).toEqual({ date: '2026-12-22', slot: 'evening' });
  });

  it('404 for an unknown AWB, 400 for missing fields', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb: 'NOPE', tms_api_key: KEY } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/eval/conversations', payload: {} })).statusCode).toBe(400);
  });

  it('ops API lists, shows timeline, and reports metrics', async () => {
    const list = (await app.inject({ url: '/api/ops/conversations' })).json();
    expect(list.length).toBeGreaterThan(0);
    const detail = (await app.inject({ url: `/api/ops/conversations/${list[0].id}` })).json();
    expect(detail.timeline.map((e: { event: string }) => e.event)).toContain('NDR_RECEIVED');
    const m = (await app.inject({ url: '/api/ops/metrics' })).json();
    expect(m.rescued).toBeGreaterThanOrEqual(1);
  });
});
