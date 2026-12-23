import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleCustomerMessage, runFollowUps, startConversation, agentMessage, setTakeover } from '../src/agent/engine.js';
import { advance } from '../src/clock.js';
import { config } from '../src/config.js';
import { getConversation, getTimeline } from '../src/store.js';
import type { FakeTms } from '../src/fake-tms/server.js';
import { KEY, setup } from './helpers.js';

let fake: FakeTms;
let teardown: () => Promise<void>;
beforeEach(async () => {
  ({ fake, teardown } = await setup());
});
afterEach(async () => teardown());

async function talk(reason: string, turns: string[], over: Record<string, unknown> = {}) {
  const ndr = fake.makeNdr(KEY, { reason_code: reason, ...over });
  const s = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });
  const replies: string[][] = [];
  for (const t of turns) replies.push(await handleCustomerMessage(s.conversation.id, t));
  return { id: s.conversation.id, awb: ndr.awb, greeting: s.messages, replies, conv: () => getConversation(s.conversation.id)!, ship: () => fake.shipment(KEY, ndr.awb)! };
}

describe('conversations (phrasings beyond the sample set)', () => {
  it.each([
    ['en multi-turn', ['Yes please deliver', 'Wednesday', 'evening', 'yes'], '2026-12-23', 'evening'],
    ['en clock time', ['come tomorrow at 5 pm', 'correct'], '2026-12-22', 'evening'],
    ['hinglish', ['kal subah 10 baje aa jao', 'haan'], '2026-12-22', 'morning'],
    ['hindi', ['परसों शाम को आइए', 'जी हाँ'], '2026-12-23', 'evening'],
    ['tamil', ['நாளைக்கு மதியம் வாருங்கள்', 'சரி'], '2026-12-22', 'afternoon'],
    ['correction before confirm', ['tomorrow morning', 'no make it evening', 'yes'], '2026-12-22', 'evening'],
  ])('reattempt: %s', async (_n, turns, date, slot) => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', turns);
    expect(r.ship().next_attempt).toEqual({ date, slot });
    expect(r.conv().state).toBe('resolved');
    expect(fake.reattemptsFor(KEY, r.awb)).toBe(1);
  });

  it('refuses Sunday and out-of-range days, then books a valid one', async () => {
    const r = await talk('FUTURE_DELIVERY_REQUESTED', ['Sunday morning', 'next week', 'Thursday morning', 'yes']);
    expect(r.replies[0][0]).toMatch(/Sunday/);
    expect(r.replies[1][0]).toMatch(/3 days/);
    expect(r.ship().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
  });

  it('rejects a bad pincode, then writes the corrected address', async () => {
    const r = await talk('ADDRESS_ISSUE', ['Flat 9, Rose Villa, MG Road, near City Mall, pincode 40001', '400011', 'yes']);
    expect(r.replies[0][0]).toMatch(/40001/);
    expect(r.ship().address).toMatchObject({ line1: 'Flat 9, Rose Villa, MG Road', landmark: 'City Mall', pincode: '400011' });
  });

  it('rejects an unserviceable pincode using the TMS check', async () => {
    const r = await talk('ADDRESS_ISSUE', ['House 4, Lake Road, near Post Office, 990001']);
    expect(r.replies[0][0]).toMatch(/don't deliver/);
    expect(fake.writesFor(KEY, r.awb)).toHaveLength(0);
  });

  it('asks for the missing landmark before confirming', async () => {
    const r = await talk('ADDRESS_ISSUE', ['House 4, Lake Road, pincode 560038', 'near the water tank', 'yes']);
    expect(r.replies[0][0]).toMatch(/landmark/i);
    expect(r.ship().address).toMatchObject({ landmark: 'the water tank', pincode: '560038' });
  });

  it('COD not ready: offers choice, switches to prepaid with the TMS link', async () => {
    const r = await talk('COD_NOT_READY', ['I did not have cash', 'send a UPI link', 'yes']);
    expect(r.replies[0][0]).toMatch(/pay online/);
    expect(r.ship().payment_mode).toBe('PREPAID_PENDING');
    expect(r.replies[2][0]).toContain('https://pay.dellivery.example/');
  });

  it('never ordered: confirms once, then RTO; later messages cannot reschedule', async () => {
    const r = await talk('CUSTOMER_REFUSED', ['I never ordered this', 'yes', 'actually deliver tomorrow evening', 'yes']);
    expect(r.ship().status).toBe('RTO_CONFIRMED');
    expect(fake.reattemptsFor(KEY, r.awb)).toBe(0);
  });

  it('STOP: one confirmation, TMS opt-out, then silence', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['STOP', 'hello?', 'tomorrow evening']);
    expect(r.replies[0]).toHaveLength(1);
    expect(r.replies[1]).toHaveLength(0);
    expect(r.replies[2]).toHaveLength(0);
    expect(r.ship().opted_out).toBe(true);
    advance(5 * 3600_000);
    await runFollowUps();
    expect(getTimeline(r.conv().tenant, r.awb).some((e) => e.event === 'REMINDER_SENT')).toBe(false);
  });

  it('abuse: polite close with ops contact, no write, no argument after', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['you idiots', 'useless people']);
    expect(r.replies[0][0]).toContain(config.opsContact);
    expect(r.replies[1]).toHaveLength(0);
    expect(fake.writesFor(KEY, r.awb)).toHaveLength(0);
  });

  it('discount request: no promise, conversation stays open and can still be rescued', async () => {
    const r = await talk('COD_NOT_READY', ['give me 10% off and I will take it', 'ok fine, tomorrow evening', 'yes']);
    expect(r.replies[0][0]).toMatch(/can't offer/);
    expect(r.ship().next_attempt?.slot).toBe('evening');
  });

  it('order-details question: answers with details in the customer language, then asks again', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['mere delivery info do?', 'kal shaam', 'haan']);
    expect(r.replies[0][0]).toMatch(/Aapke order ki details/);
    expect(r.replies[0][0]).toMatch(/Din batayein/);
    expect(r.ship().next_attempt?.slot).toBe('evening');
  });

  it('exact time: explains slots, keeps Hinglish, passes the time to the courier', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['Kya aap kal din mein la sakte ho?', 'Dopahar 1:30 Bjye', 'no exactly 1:30PM', 'haan'], {
      customer: { name: 'Asha', phone: '9800000001', preferred_language: 'hinglish' },
    });
    expect(r.replies[1][0]).toMatch(/exact 1:30 PM par delivery possible nahi hai/);
    expect(r.replies[1][0]).toMatch(/subah \(9–12\), dopahar \(12–4\) ya shaam \(4–8\)/);
    expect(r.replies[2][0]).toMatch(/^Maaf kijiye, exact 1:30 PM/); // still Hinglish, not English
    expect(r.ship().next_attempt).toEqual({ date: '2026-12-22', slot: 'afternoon' });
    expect(fake.writesFor(KEY, r.awb).length).toBe(1);
  });

  it('off-topic: steers back, no write', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['who won the match today?']);
    expect(r.replies[0][0]).toMatch(/only help with your/);
    expect(fake.writesFor(KEY, r.awb)).toHaveLength(0);
  });

  it('no reply: exactly one reminder, then handed to ops', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', []);
    advance(config.reminderAfterMin * 60_000 + 1);
    await runFollowUps();
    await runFollowUps();
    advance(config.handoffAfterMin * 60_000 + 1);
    await runFollowUps();
    await runFollowUps();
    const tl = getTimeline(r.conv().tenant, r.awb);
    expect(tl.filter((e) => e.event === 'REMINDER_SENT')).toHaveLength(1);
    expect(r.conv().state).toBe('handed_off');
  });

  it('replies in the customer language even when the greeting was in another', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', ['நாளை மாலை'], { address: { line1: '1 A', city: 'Delhi', pincode: '110001' } });
    expect(r.replies[0][0]).toMatch(/[\u0B80-\u0BFF]/);
  });

  it('human takeover silences the bot; ops messages are checked for promises', async () => {
    const r = await talk('CUSTOMER_NOT_REACHABLE', []);
    setTakeover(r.id, true);
    expect(await handleCustomerMessage(r.id, 'tomorrow evening')).toHaveLength(0);
    expect(() => agentMessage(r.id, 'We will give you a 20% discount')).toThrow(/Blocked/);
    agentMessage(r.id, 'Hi, this is Fatima from the desk. Evening tomorrow works?');
  });
});

describe('idempotency under a hostile TMS', () => {
  it('lost write responses never double-book, across 30 conversations', async () => {
    await teardown();
    ({ fake, teardown } = await setup({ failRate: 0.25, lostWriteRate: 0.5 }));
    for (let i = 0; i < 30; i++) {
      const r = await talk('CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'yes', 'yes']);
      expect(fake.reattemptsFor(KEY, r.awb)).toBe(1);
      expect(r.ship().next_attempt).toEqual({ date: '2026-12-22', slot: 'evening' });
    }
  });

  it('starting the same AWB twice reuses the conversation', async () => {
    const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE' });
    const a = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });
    const b = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });
    expect(b.conversation.id).toBe(a.conversation.id);
  });
});
