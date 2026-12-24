import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { llmClassify } from '../src/agent/llm.js';
import { handleCustomerMessage, startConversation } from '../src/agent/engine.js';
import { getConversation } from '../src/store.js';
import type { FakeTms } from '../src/fake-tms/server.js';
import { KEY, setup } from './helpers.js';

let fake: FakeTms;
let teardown: () => Promise<void>;
let llm: Server;
const prompts: string[] = [];
let reply: Record<string, unknown> = { intent: 'reattempt', language: 'en', day_offset: 1, slot: 'evening' };
let wrapInProse = false;

beforeEach(async () => {
  ({ fake, teardown } = await setup());
  llm = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      prompts.push(b);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: wrapInProse ? `Sure! Here is the JSON:\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` : JSON.stringify(reply) } }],
          usage: { prompt_tokens: 400, completion_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  config.openaiApiKey = 'sk-test';
  config.openaiBaseUrl = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
});
afterEach(async () => {
  config.openaiApiKey = '';
  config.llmMode = 'primary';
  wrapInProse = false;
  prompts.length = 0;
  await new Promise((r) => llm.close(r));
  await teardown();
});

it('fallback mode: OpenAI only when rules fail, with PII masked, and tracks cost', async () => {
  config.llmMode = 'fallback';
  reply = { intent: 'reattempt', language: 'en', day_offset: 1, slot: 'evening' };
  const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'Ravi Kumar', phone: '9876543210', preferred_language: 'en' } });
  const s = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });

  // Rules handle this one: no LLM call.
  await handleCustomerMessage(s.conversation.id, 'tomorrow evening');
  expect(prompts).toHaveLength(0);
  await handleCustomerMessage(s.conversation.id, 'no');

  // Rules can't read this one; it carries PII.
  const r = await handleCustomerMessage(s.conversation.id, 'Ravi here 9876543210, whenever ur guy is free after work hrs nxt day');
  expect(prompts).toHaveLength(1);
  const sent = JSON.parse(prompts[0]).messages[1].content as string;
  expect(sent).not.toMatch(/9876543210|Ravi/);
  expect(sent).toContain('<PHONE>');
  expect(r[0]).toMatch(/To confirm/);

  const c = getConversation(s.conversation.id)!;
  expect(c.llm_calls).toBe(1);
  expect(c.llm_cost_inr).toBeGreaterThan(0);
  expect(c.llm_cost_inr).toBeLessThan(0.1);
});

it('primary mode: OpenAI reads every message and picks intent + language ("mere delivery info do?")', async () => {
  config.llmMode = 'primary';
  const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE', customer: { name: 'Ravi Kumar', phone: '9876543210', preferred_language: 'en' } });
  const s = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });

  reply = { intent: 'status', language: 'hinglish', day_offset: null, slot: null };
  const r1 = await handleCustomerMessage(s.conversation.id, 'mere delivery info do?');
  expect(r1[0]).toMatch(/Aapke order ki details/);
  expect(r1[0]).toContain(ndr.awb);

  // Rules' date beats a wrong LLM date; the LLM still decides the intent.
  reply = { intent: 'reattempt', language: 'hinglish', day_offset: 3, slot: null };
  const r2 = await handleCustomerMessage(s.conversation.id, 'acha toh kal shaam bhej do');
  expect(r2[0]).toMatch(/shaam/);
  reply = { intent: 'yes', language: 'hinglish', day_offset: null, slot: null };
  await handleCustomerMessage(s.conversation.id, 'theek hai');
  expect(fake.shipment(KEY, ndr.awb)!.next_attempt).toEqual({ date: '2026-12-22', slot: 'evening' });
  expect(prompts).toHaveLength(3);
  // The context sent to OpenAI has today's date but no customer PII.
  const ctx = JSON.parse(prompts[2]).messages[1].content as string;
  expect(ctx).toMatch(/Today: 2026-12-21 Monday/);
  expect(ctx).not.toMatch(/Ravi|9876543210/);
});

it('primary mode: STOP never waits for the LLM', async () => {
  config.llmMode = 'primary';
  const ndr = fake.makeNdr(KEY, { reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const s = await startConversation({ apiKey: KEY, awb: ndr.awb, source: 'eval' });
  await handleCustomerMessage(s.conversation.id, 'STOP');
  expect(prompts).toHaveLength(0);
  expect(getConversation(s.conversation.id)!.state).toBe('opted_out');
});

it('reads JSON even when a model wraps it in prose or code fences (Llama, Gemini)', async () => {
  wrapInProse = true;
  reply = { intent: 'reattempt', language: 'hinglish', day_offset: 2, slot: 'morning' };
  const r = await llmClassify('parso subah aana', {} as never, { reason: 'CUSTOMER_NOT_REACHABLE', awaiting: 'a day and slot' });
  expect(r).toMatchObject({ intent: 'reattempt', language: 'hinglish', day_offset: 2, slot: 'morning' });
});
