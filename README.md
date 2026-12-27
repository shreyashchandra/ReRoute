# Dellivery NDR Rescue

An AI agent that rescues failed cash-on-delivery shipments (NDRs). It messages the customer on a WhatsApp-style chat in their language (English, Hinglish, Hindi or Tamil) and fixes the problem: a new slot, a corrected address, paying online, or a return. It then writes the outcome back to the TMS. The NDR desk watches every conversation live and can take over.

- **Discovery note:** [docs/discovery.md](docs/discovery.md)
- **Architecture:** [docs/architecture.md](docs/architecture.md)
- **Pilot pack (brief, transcript, data):** [pilot_pack/](pilot_pack/)

## Quick start

There are two separate apps. Each has its own `package.json`, dependencies and `.env`. Run each one in its own terminal.

**1. Server** (API, agent, TMS write-back) on http://localhost:3000

```bash
cd server
npm install
cp .env.example .env        # set TMS_API_KEY (and optionally an AI provider key)
npm run dev                 # or: npm run build && npm start
```

**2. Client** (React UI) on http://localhost:5173

```bash
cd client
npm install
cp .env.example .env        # VITE_API_URL=http://localhost:3000
npm run dev                 # or: npm run build, then host client/dist anywhere static
```

Open http://localhost:5173:

- `/`: landing page.
- `/try`: creates a fresh NDR in the TMS sandbox and opens the customer chat.
- `/ops`: NDR desk console.

The server's own status is at http://localhost:3000/health.

## Project structure

```
client/                 React UI (Vite). A static app that calls the server over HTTP.
  src/pages/            Landing, Try, Chat (customer), Ops (NDR desk)
  src/components/       UI pieces
  src/api.ts            server URL (VITE_API_URL), types, fetch helper
server/                 Node API (Fastify + SQLite). Knows nothing about the UI apart from allowing its origin (CORS).
  src/agent/            conversation engine, rules, ChatGPT, templates, brands
  src/tms/              TMS client, rate limiter
  src/eval/             eval harness
  src/fake-tms/         in-process fake TMS for tests and eval
  config/brands.json    per-brand tone, actions, languages
  fixtures/             sample NDRs and conversations (copied from pilot_pack) for tests and eval
  scripts/              eval and fake-TMS runners
  test/                 vitest suites
docs/                   discovery note, architecture
pilot_pack/             client brief, transcript, sample data (as received)
```

The two apps share no code and no packages. The only link between them is the HTTP API.

Get a sandbox key:

```bash
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"me"}'
```

## Test hooks (automated grading)
Enabled with `EVAL_HOOKS=1`:

| Hook | Body | Returns |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb", "tms_api_key"}` | `{"conversation_id", "messages":[{"text"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages":[{"text"}]}`, after any TMS write-back has finished |

There are two extras for debugging. `GET /api/eval/conversations/{id}` returns the state, messages and timeline. `POST /api/eval/conversations/{id}/advance {"minutes"}` fast-forwards the clock to trigger the reminder and handoff.

## Tests and eval
Run these inside `server/`.

```bash
npm test                  # 111 tests: extraction in 4 languages, TMS client, engine, HTTP hooks, LLM masking, eval
npm run eval              # 300 sample conversations against a fake TMS → eval/out/report.md
npm run eval -- --chaos   # same, with 20% 500s and 30% lost write responses
npm run eval -- --llm     # use the configured AI provider too (needs LLM_API_KEY)
```

Current results:

| Run | Outcome accuracy | Double bookings | Promise violations | ₹ per rescue |
|---|---|---|---|---|
| Rules only, clean | **100%** (300/300) | 0 | 0 | ₹0.20 |
| Rules only, chaos | **100%** | 0 | 0 | ₹0.20 |
| ChatGPT reads every message (`--llm`) | **100%**, language match 99.3% | 0 | 0 | ₹0.21 |

## How the requirements map to code
| Requirement | Where |
|---|---|
| M2 TMS client: retries, backoff, rate limit, pagination, idempotent writes | [server/src/tms/client.ts](server/src/tms/client.ts), [server/src/tms/rateLimiter.ts](server/src/tms/rateLimiter.ts), [server/src/writeback.ts](server/src/writeback.ts) |
| M3 Conversation agent: per reason, multilingual, confirm-back, one reminder, polite close | [server/src/agent/engine.ts](server/src/agent/engine.ts), [server/src/agent/extract.ts](server/src/agent/extract.ts), [server/src/agent/templates.ts](server/src/agent/templates.ts) |
| M4 Write-back and per-shipment timeline | [server/src/writeback.ts](server/src/writeback.ts), `timeline` table, `/api/ops/conversations/:id` |
| M5 Ops console: live list, filters, conversation view, takeover, metrics | [client/src/pages/Ops.tsx](client/src/pages/Ops.tsx), [server/src/metrics.ts](server/src/metrics.ts) |
| M6 Safety: PII masking, no promises, STOP | [server/src/pii.ts](server/src/pii.ts), [server/src/log.ts](server/src/log.ts), [server/src/agent/guard.ts](server/src/agent/guard.ts) |
| G1 Eval harness and ₹ per rescue | [server/src/eval/harness.ts](server/src/eval/harness.ts), [server/scripts/eval.ts](server/scripts/eval.ts) |
| G2 Per-brand tone, allowed actions, languages | [server/config/brands.json](server/config/brands.json), [server/src/agent/brands.ts](server/src/agent/brands.ts) |
| Bonus: pincode serviceability, Hindi and Tamil script replies | `evaluateAddress` in [engine.ts](server/src/agent/engine.ts); [templates.ts](server/src/agent/templates.ts) |

## Configuration
See [server/.env.example](server/.env.example) and [client/.env.example](client/.env.example). Key settings:

- `TMS_API_KEY`: this deployment's own tenant key.
- `EVAL_HOOKS`: turns on the test hooks.
- `POLLER_ENABLED`: turns on polling of the NDR feed.
- `LLM_PROVIDER` / `LLM_API_KEY`: the AI that reads customer messages. Any OpenAI-compatible provider works: `openai` (paid), `groq`, `gemini` or `openrouter` (free tiers), or `ollama` (free, local). `LLM_MODEL` and `LLM_BASE_URL` override the defaults. Optional: without a key it runs on rules only. Older `OPENAI_API_KEY` / `OPENAI_MODEL` still work for OpenAI.
- `LLM_MODE`: the AI reads every message (`primary`, the default) or only what the rules can't (`fallback`).
- `REMINDER_AFTER_MIN` / `HANDOFF_AFTER_MIN`: follow-up timing.
- `OPS_PASSWORD`: when set, the ops console asks for this password (sent as a Bearer token).
- `CLIENT_ORIGIN`: the client's address, allowed by CORS (default `http://localhost:5173`).

## Deploy
No Docker needed. Deploy two services:

- **Server:** any Node 22 host. Build with `npm ci && npm run build`, start with `npm start`. Keep data between restarts by pointing `DB_PATH` at a persistent disk; without one the SQLite file starts empty on every restart. Set `TMS_API_KEY`, `EVAL_HOOKS=1`, `CLIENT_ORIGIN` (the client's URL) and, optionally, `LLM_PROVIDER` + `LLM_API_KEY` and `OPS_PASSWORD`.
- **Client:** any static host (Render static site, Netlify, Vercel, S3). Build with `npm ci && npm run build`, publish `dist/`, and rewrite all paths to `index.html`. Set `VITE_API_URL` to the server's URL at build time.

[render.yaml](render.yaml) sets up both on Render's free plan (no disk, so data resets on restart, and the server sleeps after 15 minutes idle). You can also create the two services by hand with the same settings.
