# Architecture

```
          ┌──────────── TMS (sandbox) ─────────────┐
          │ GET /v1/ndr (paginated)   webhook      │
          └───────┬─────────────────────┬──────────┘
        poll 2 min│                     │ndr.created
                  ▼                     ▼
          ┌──────────────── intake.ts ───────────────┐   dedupe on (tenant, ndr_id)
          └───────────────────┬──────────────────────┘
                              ▼
   chat page ◀──▶  agent/engine.ts  (state machine per NDR reason)
   /chat/:id        │  extract.ts   rules: STOP, abuse, discount (safety) + day/slot, address, pincode (details)
   eval hooks       │  llm.ts       OpenAI reads every message: intent + language + day/slot; PII-masked input; JSON output
                    │  templates.ts replies (en / hinglish / hi / ta); guard.ts blocks promises
                    ▼
               writeback.ts  ──▶  tms/client.ts ──▶ TMS writes
               ledger + one final        rate limiter (30/min/key, writes first)
               outcome per shipment      retries 5xx/timeouts, 429 Retry-After
               read-back if ambiguous    fixed Idempotency-Key per (NDR, action)
                    │
                    ▼
               SQLite: conversations, messages, timeline, writes, opt-outs
                    │  (events.ts → SSE)
                    ▼
               ops console /ops: list + filters, chat + timeline, takeover, desk actions, metrics
```

## Conversation states
`awaiting` (greeted) → `collecting` (asking for a missing field) → `confirming` (read-back sent) → `resolved` (TMS written).
Exits: `opted_out` (STOP; silent from then on), `closed` (abuse; polite close, no write), `handed_off` (no reply after the one reminder, customer asked for a human, or a TMS write is unknown or rejected). A human **takeover** pauses the bot in any state.

## Message handling order
1. **Hard safety rules (never delegated):** STOP → opt-out; abuse → polite close; already resolved → summary, no second write; asks for a human → hand off; discount, refund or free delivery → refuse.
2. **The rules read concrete details:** day, slot, address line, landmark and pincode.
3. **The LLM reads the message** (`LLM_MODE=primary`, the default). It returns the intent (re-attempt, address, prepaid, RTO, order details, off-topic, yes/no…), the language, and a day/slot if the rules missed them.
4. **Merge:** the LLM decides *what the customer wants*. A date, slot or address found by the rules wins over the LLM's, and the LLM fills the gaps. Every proposal is validated (0–3 days, no Sunday, slot not passed, pincode serviceable) and read back before a write.
5. **Fallback:** if the LLM is off, slow, down or "unclear", the rules decide alone.

## Who decides what
| Concern | Decided by | Why |
|---|---|---|
| What the customer wants | **LLM** (rules as fallback) | Open-ended language; the hidden test conversations vary |
| Language | Script detection for Hindi/Tamil; the **LLM** picks English vs Hinglish for Latin text | Script is a fact; the LLM is better at code-mixed text but calls Romanised Hindi "hi" |
| Dates, slots | Rules first, LLM fills gaps | A misread date means a wrong reschedule; rules are tested word by word |
| Address, pincode | Rules + TMS pincode check only | Addresses must not reach a third-party AI (legal) |
| STOP, abuse, discount refusal | Rules only | Safety: must be instant and deterministic |
| Reply text | Approved templates only | Guarantees no refund or discount promise; correct script |

The LLM sees masked text (name, phone, pincode, house numbers) plus PII-free context (today's date, failure reason, what we last asked). Cost: about ₹0.0065 per message, roughly ₹0.016 per conversation.

## Write safety
| Failure | Behaviour |
|---|---|
| 500 / timeout on a write | Retried with the **same** Idempotency-Key, so the TMS dedupes |
| Response lost, retries exhausted | `GET /shipments/{awb}`. If the change is visible, mark it done. Otherwise mark it `unknown` and hand to the desk |
| 422 (bad date, pincode, unserviceable) | Turned back into a question for the customer |
| Second final outcome (re-attempt after RTO, a second reschedule) | Blocked locally (`ALREADY_FINAL`) |
| Process restart | The ledger in SQLite keeps `done` writes, which are never re-sent |
