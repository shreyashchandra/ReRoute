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

- `/`: demo page. Creates a fresh NDR in the TMS sandbox and opens the customer chat.
- `/ops`: NDR desk console.
- `/health`: status.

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
npm test                  # 101 tests: extraction in 4 languages, TMS client, engine, HTTP hooks, LLM masking, eval
npm run eval              # 300 sample conversations against a fake TMS → eval/out/report.md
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
| M2 TMS client: retries, backoff, rate limit, pagination, idempotent writes | [src/tms/client.ts](src/tms/client.ts), [src/tms/rateLimiter.ts](src/tms/rateLimiter.ts), [src/writeback.ts](src/writeback.ts) |
| M3 Conversation agent: per reason, multilingual, confirm-back, one reminder, polite close | [src/agent/engine.ts](src/agent/engine.ts), [src/agent/extract.ts](src/agent/extract.ts), [src/agent/templates.ts](src/agent/templates.ts) |
| M4 Write-back and per-shipment timeline | [src/writeback.ts](src/writeback.ts), `timeline` table, `/api/ops/conversations/:id` |
| M5 Ops console: live list, filters, conversation view, takeover, metrics | [web/src/pages/Ops.tsx](web/src/pages/Ops.tsx), [src/metrics.ts](src/metrics.ts) |
| M6 Safety: PII masking, no promises, STOP | [src/pii.ts](src/pii.ts), [src/log.ts](src/log.ts), [src/agent/guard.ts](src/agent/guard.ts) |
| G1 Eval harness and ₹ per rescue | [src/eval/harness.ts](src/eval/harness.ts), [scripts/eval.ts](scripts/eval.ts) |
| G2 Per-brand tone, allowed actions, languages | [config/brands.json](config/brands.json), [src/agent/brands.ts](src/agent/brands.ts) |
| Bonus: pincode serviceability, Hindi and Tamil script replies | `evaluateAddress` in [engine.ts](src/agent/engine.ts); [templates.ts](src/agent/templates.ts) |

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
