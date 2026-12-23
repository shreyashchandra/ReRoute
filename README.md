# Dellivery NDR Rescue

An AI agent that rescues failed cash-on-delivery shipments (NDRs). It messages the customer on a WhatsApp-style chat in their language (English, Hinglish, Hindi or Tamil) and fixes the problem: a new slot, a corrected address, paying online, or a return. It then writes the outcome back to the TMS. The NDR desk watches every conversation live and can take over.

- **Discovery note:** [docs/discovery.md](docs/discovery.md)
- **Architecture:** [docs/architecture.md](docs/architecture.md)
- **Pilot pack (brief, transcript, data):** [pilot_pack/](pilot_pack/)

## Quick start

```bash
npm install
cp .env.example .env        # set TMS_API_KEY (and optionally OPENAI_API_KEY)
npm run build && npm start  # http://localhost:3000
```

- `/`: landing page.
- `/try`: creates a fresh NDR in the TMS sandbox and opens the customer chat.
- `/ops`: NDR desk console.
- `/health`: status.

For UI work, run `npm run dev` (API on :3000) and `npm run dev:client` (Vite with hot reload on :5173) side by side.

## Project structure

```
client/                 React UI (Vite), built into client/dist and served by the server
  src/pages/            Landing, Try, Chat (customer), Ops (NDR desk)
  src/components/       shared UI pieces
server/                 Node API (Fastify + SQLite)
  src/agent/            conversation engine, rules, ChatGPT, templates, brands
  src/tms/              TMS client, rate limiter
  src/eval/             eval harness
  src/fake-tms/         in-process fake TMS for tests and eval
  config/brands.json    per-brand tone, actions, languages
  scripts/              eval and fake-TMS runners
  test/                 vitest suites
docs/                   discovery note, architecture
pilot_pack/             client brief, transcript, sample data
```

One `npm install` at the root installs both (npm workspaces). Root scripts forward to the right folder.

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

```bash
npm test                  # 109 tests: extraction in 4 languages, TMS client, engine, HTTP hooks, LLM masking, eval
npm run eval              # 300 sample conversations against a fake TMS → server/eval/out/report.md
npm run eval -- --chaos   # same, with 20% 500s and 30% lost write responses
npm run eval -- --llm     # allow the OpenAI fallback (needs OPENAI_API_KEY)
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
See [.env.example](.env.example). Key settings:

- `TMS_API_KEY`: this deployment's own tenant key.
- `EVAL_HOOKS`: turns on the test hooks.
- `POLLER_ENABLED`: turns on polling of the NDR feed.
- `OPENAI_API_KEY` / `OPENAI_MODEL` / `LLM_MODE`: ChatGPT reads every message (`primary`, the default) or only what the rules can't (`fallback`). Optional: without a key it runs on rules only.
- `REMINDER_AFTER_MIN` / `HANDOFF_AFTER_MIN`: follow-up timing.
- `OPS_PASSWORD`: basic auth for the console.

## Deploy
The app is one container with SQLite on a disk (`DB_PATH=/data/app.db`).

- [Dockerfile](Dockerfile): any container host.
- [render.yaml](render.yaml): Render blueprint.

Set `TMS_API_KEY`, `EVAL_HOOKS=1` and, optionally, `OPENAI_API_KEY` and `OPS_PASSWORD`.
