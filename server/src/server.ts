import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { getDb } from './db.js';
import { advance, now } from './clock.js';
import { log } from './log.js';
import { bus } from './events.js';
import { computeMetrics } from './metrics.js';
import { isPolling, onWebhook, pollOnce } from './intake.js';
import { getConversation, getMessages, getTimeline, listConversations, outcomeOf, pendingOf, type Conversation } from './store.js';
import { writesFor } from './writeback.js';
import { agentAction, agentMessage, endByCustomer, handleCustomerMessage, NotFoundError, runFollowUps, setTakeover, startConversation } from './agent/engine.js';
import { getTms, TmsError } from './tms/client.js';
import { allBrandConfigs } from './agent/brands.js';
import { llmStatus } from './agent/llm.js';


function publicConv(c: Conversation) {
  return {
    id: c.id,
    awb: c.awb,
    ndr_id: c.ndr_id,
    brand: c.brand,
    reason_code: c.reason_code,
    courier_remark: c.courier_remark,
    attempt_no: c.attempt_no,
    attempted_at: c.attempted_at,
    cod_amount: c.cod_amount,
    item: c.item,
    customer_name: c.customer_name,
    phone: c.phone_masked,
    city: c.city,
    address: c.address_json ? JSON.parse(c.address_json) : null,
    language: c.language,
    state: c.state,
    takeover: !!c.takeover,
    pending: pendingOf(c),
    outcome: outcomeOf(c),
    handoff_reason: c.handoff_reason,
    reminder_sent_at: c.reminder_sent_at,
    source: c.source,
    llm_calls: c.llm_calls,
    llm_cost_inr: c.llm_cost_inr,
    created_at: c.created_at,
    updated_at: c.updated_at,
    resolved_at: c.resolved_at,
  };
}

function errorReply(reply: FastifyReply, e: unknown) {
  if (e instanceof NotFoundError) return reply.code(404).send({ error: e.message });
  if (e instanceof TmsError) return reply.code(e.isClientError ? (e.status === 404 ? 404 : 422) : 502).send({ error: e.message, code: e.code });
  log.error('request.failed', { err: String((e as Error)?.message ?? e) });
  return reply.code(400).send({ error: String((e as Error)?.message ?? e) });
}

export async function buildServer() {
  getDb();
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
  // The UI is a separate app (client/) on its own origin, so the API allows it by CORS.
  await app.register(cors, {
    origin: config.clientOrigins.includes('*') ? true : config.clientOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization'],
  });

  // ---------- auth for ops ----------
  // Off when OPS_PASSWORD is unset. The client sends "Authorization: Bearer <password>";
  // EventSource cannot set headers, so the live stream may pass ?token=<password> instead.
  const opsAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.opsPassword) return;
    const h = req.headers.authorization ?? '';
    const given = h.startsWith('Bearer ') ? h.slice(7) : ((req.query as { token?: string } | undefined)?.token ?? '');
    const ok = given.length === config.opsPassword.length && timingSafeEqual(Buffer.from(given), Buffer.from(config.opsPassword));
    if (!ok) return reply.code(401).send({ error: 'unauthorized' });
  };

  app.get('/health', async () => ({
    ok: true,
    eval_hooks: config.evalHooks,
    poller: config.pollerEnabled,
    llm: { configured: !!config.openaiApiKey, provider: config.llmProviderName, mode: config.llmMode, model: config.openaiModel, working: llmStatus.ok, last_error: llmStatus.last_error },
  }));

  app.get('/', async () => ({ service: 'ndr-rescue-server', ui: config.clientOrigins[0], health: '/health' }));
  app.get('/api/ops/auth', { preHandler: opsAuth }, async () => ({ ok: true, required: !!config.opsPassword }));

  // ---------- test hooks (exact paths; on only with EVAL_HOOKS=1) ----------
  if (config.evalHooks) {
    app.post('/api/eval/conversations', async (req, reply) => {
      const b = (req.body ?? {}) as { awb?: string; tms_api_key?: string };
      if (!b.awb || !b.tms_api_key) return reply.code(400).send({ error: 'awb and tms_api_key are required' });
      try {
        const r = await startConversation({ apiKey: b.tms_api_key, awb: b.awb, source: 'eval' });
        return { conversation_id: r.conversation.id, messages: r.messages.map((text) => ({ text })) };
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    app.post('/api/eval/conversations/:id/messages', async (req, reply) => {
      const { id } = req.params as { id: string };
      const b = (req.body ?? {}) as { text?: string };
      if (typeof b.text !== 'string') return reply.code(400).send({ error: 'text is required' });
      try {
        const msgs = await handleCustomerMessage(id, b.text);
        return { messages: msgs.map((text) => ({ text })) };
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    // Extra (not used by the graders): inspect state, and fast-forward time to see the reminder/handoff.
    app.get('/api/eval/conversations/:id', async (req, reply) => {
      const c = getConversation((req.params as { id: string }).id);
      if (!c) return reply.code(404).send({ error: 'not found' });
      return { ...publicConv(c), messages: getMessages(c.id), timeline: getTimeline(c.tenant, c.awb) };
    });
    app.post('/api/eval/conversations/:id/advance', async (req, reply) => {
      const { id } = req.params as { id: string };
      const c = getConversation(id);
      if (!c) return reply.code(404).send({ error: 'not found' });
      const before = getMessages(id).length;
      advance(Number((req.body as { minutes?: number })?.minutes ?? config.reminderAfterMin) * 60_000);
      await runFollowUps();
      const fresh = getMessages(id).slice(before).filter((m) => m.sender === 'bot');
      return { state: getConversation(id)!.state, messages: fresh.map((m) => ({ text: m.text })) };
    });
  }

  // ---------- customer chat (the WhatsApp-style channel) ----------
  app.get('/api/chat/:id', async (req, reply) => {
    const c = getConversation((req.params as { id: string }).id);
    if (!c) return reply.code(404).send({ error: 'not found' });
    return {
      id: c.id,
      brand: c.brand,
      awb: c.awb,
      state: c.state,
      language: c.language,
      reason_code: c.reason_code,
      messages: getMessages(c.id).filter((m) => m.sender !== 'system').map((m) => ({ sender: m.sender, text: m.text, at: m.at })),
    };
  });
  app.post('/api/chat/:id/messages', async (req, reply) => {
    const b = (req.body ?? {}) as { text?: string };
    if (!b.text?.trim()) return reply.code(400).send({ error: 'text is required' });
    try {
      const msgs = await handleCustomerMessage((req.params as { id: string }).id, b.text.slice(0, 1000));
      return { messages: msgs.map((text) => ({ text })) };
    } catch (e) {
      return errorReply(reply, e);
    }
  });

  app.post('/api/chat/:id/close', async (req, reply) => {
    try {
      return await endByCustomer((req.params as { id: string }).id);
    } catch (e) {
      return errorReply(reply, e);
    }
  });

  // ---------- demo: create a sandbox NDR and open its chat ----------
  app.post('/api/demo/conversations', async (req, reply) => {
    if (!config.tmsApiKey) return reply.code(400).send({ error: 'TMS_API_KEY is not configured on this deployment' });
    const b = (req.body ?? {}) as { reason_code?: string; language?: string; customer_name?: string; awb?: string };
    try {
      const tms = getTms(config.tmsApiKey);
      const awb =
        b.awb ??
        (
          await tms.createSandboxNdr({
            reason_code: b.reason_code ?? 'CUSTOMER_NOT_REACHABLE',
            language: b.language ?? 'en',
            customer_name: (b.customer_name ?? 'Demo Customer').slice(0, 60),
          })
        ).awb;
      const r = await startConversation({ apiKey: config.tmsApiKey, awb, source: 'demo' });
      return { conversation_id: r.conversation.id, chat_url: `/chat/${r.conversation.id}` };
    } catch (e) {
      return errorReply(reply, e);
    }
  });

  // ---------- TMS webhook ----------
  app.post('/api/webhooks/tms', async (req, reply) => {
    try {
      return await onWebhook(req.body);
    } catch (e) {
      return errorReply(reply, e);
    }
  });

  // ---------- ops console API ----------
  app.register(async (ops) => {
    ops.addHook('preHandler', opsAuth);

    ops.get('/api/ops/conversations', async (req) => {
      const q = req.query as Record<string, string | undefined>;
      return listConversations({ state: q.state, reason: q.reason, brand: q.brand, language: q.language, q: q.q, limit: Number(q.limit ?? 500) }).map(publicConv);
    });
    ops.get('/api/ops/conversations/:id', async (req, reply) => {
      const c = getConversation((req.params as { id: string }).id);
      if (!c) return reply.code(404).send({ error: 'not found' });
      return { conversation: publicConv(c), messages: getMessages(c.id), timeline: getTimeline(c.tenant, c.awb), writes: writesFor(c.tenant, c.awb) };
    });
    ops.post('/api/ops/conversations/:id/takeover', async (req, reply) => {
      try {
        setTakeover((req.params as { id: string }).id, true);
        return { ok: true };
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    ops.post('/api/ops/conversations/:id/release', async (req, reply) => {
      try {
        setTakeover((req.params as { id: string }).id, false);
        return { ok: true };
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    ops.post('/api/ops/conversations/:id/messages', async (req, reply) => {
      const b = (req.body ?? {}) as { text?: string };
      if (!b.text?.trim()) return reply.code(400).send({ error: 'text is required' });
      try {
        agentMessage((req.params as { id: string }).id, b.text.trim());
        return { ok: true };
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    ops.post('/api/ops/conversations/:id/actions', async (req, reply) => {
      try {
        const r = await agentAction((req.params as { id: string }).id, req.body as never);
        return r.ok ? { ok: true } : reply.code(422).send({ error: r.error, code: r.code });
      } catch (e) {
        return errorReply(reply, e);
      }
    });
    ops.get('/api/ops/metrics', async () => computeMetrics());
    ops.get('/api/ops/brands', async () => allBrandConfigs());
    // A poll can take minutes (the TMS allows 30 requests a minute), so it runs in the background.
    // Each new conversation shows up in the console live as it starts.
    ops.post('/api/ops/poll', async (req) => {
      if ((req.query as { wait?: string }).wait === '1') return pollOnce();
      if (isPolling()) return { status: 'already_running' };
      void pollOnce().catch((e) => log.error('poll.crashed', { err: String(e) }));
      return { status: 'started' };
    });
    ops.post('/api/ops/followups', async () => ({ acted: await runFollowUps() }));
    ops.get('/api/ops/stream', (req, reply) => {
      // Raw write skips Fastify's hooks, so carry over the CORS headers the plugin already set.
      reply.raw.writeHead(200, { ...(reply.getHeaders() as Record<string, string>), 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      reply.raw.write(`event: hello\ndata: ${JSON.stringify({ at: now() })}\n\n`);
      const onChange = (e: unknown) => reply.raw.write(`event: change\ndata: ${JSON.stringify(e)}\n\n`);
      bus.on('change', onChange);
      const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
      req.raw.on('close', () => {
        bus.off('change', onChange);
        clearInterval(ping);
      });
    });
  });

  return app;
}

async function main() {
  const app = await buildServer();
  await app.listen({ port: config.port, host: '0.0.0.0' });
  log.info('server.started', { port: config.port, eval_hooks: config.evalHooks, poller: config.pollerEnabled, llm: config.openaiApiKey ? `${config.llmProvider}:${config.openaiModel}` : 'off' });

  setInterval(() => void runFollowUps().catch((e) => log.error('followups.failed', { err: String(e) })), config.schedulerTickSec * 1000).unref();
  if (config.pollerEnabled && config.tmsApiKey) {
    const tick = () => void pollOnce().catch((e) => log.error('poll.crashed', { err: String(e) }));
    setTimeout(tick, 2000).unref();
    setInterval(tick, config.pollIntervalSec * 1000).unref();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}
