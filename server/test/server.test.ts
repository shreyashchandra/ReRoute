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

describe('separate client: CORS and ops password', () => {
  it('lets the client origin call the API', async () => {
    const r = await app.inject({ url: '/health', headers: { origin: 'http://localhost:5173' } });
    expect(r.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const other = await app.inject({ url: '/health', headers: { origin: 'https://evil.example' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('protects the ops API with OPS_PASSWORD (Bearer header or ?token=)', async () => {
    config.opsPassword = 'desk-secret';
    try {
      expect((await app.inject({ url: '/api/ops/metrics' })).statusCode).toBe(401);
      expect((await app.inject({ url: '/api/ops/metrics', headers: { authorization: 'Bearer wrong-secret' } })).statusCode).toBe(401);
      expect((await app.inject({ url: '/api/ops/metrics', headers: { authorization: 'Bearer desk-secret' } })).statusCode).toBe(200);
      expect((await app.inject({ url: '/api/ops/auth?token=desk-secret' })).json()).toEqual({ ok: true, required: true });
      // customer chat stays open
      expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
    } finally {
      config.opsPassword = '';
    }
  });
});

describe('customer ends the chat', () => {
  it('closes the conversation, logs it, and stops the reminder', async () => {
    const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const s = (await app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb: ndr.awb, tms_api_key: KEY } })).json();
    const r = await app.inject({ method: 'POST', url: `/api/chat/${s.conversation_id}/close` });
    expect(r.json()).toEqual({ state: 'closed', changed: true });
    const again = await app.inject({ method: 'POST', url: `/api/chat/${s.conversation_id}/close` });
    expect(again.json()).toEqual({ state: 'closed', changed: false });

    const d = (await app.inject({ url: `/api/eval/conversations/${s.conversation_id}` })).json();
    expect(d.timeline.map((e: { event: string }) => e.event)).toContain('CHAT_ENDED_BY_CUSTOMER');
    expect(fake.reattemptsFor(KEY, ndr.awb)).toBe(0);

    const adv = (await app.inject({ method: 'POST', url: `/api/eval/conversations/${s.conversation_id}/advance`, payload: { minutes: 180 } })).json();
    expect(adv.messages).toHaveLength(0); // no reminder after the customer ended it
    expect((await app.inject({ method: 'POST', url: '/api/chat/nope/close' })).statusCode).toBe(404);
  });
});
