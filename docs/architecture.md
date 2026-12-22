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
   /chat/:id        │  extract.ts   rules: STOP, abuse, discount, yes/no, day+slot, address (4 languages)
   eval hooks       │  llm.ts       OpenAI fallback only when the rules find nothing; PII-masked input; JSON output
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
1. STOP → opt-out write, one confirmation, silence.
2. Abuse → polite close with the desk contact.
3. Already resolved → "already done" summary; no second write.
4. Asks for a human → hand off.
5. Discount, refund or free delivery → refuse, offer a re-attempt or return.
6. Extract a proposal: prepaid > RTO > address > day/slot.
7. If confirming: yes → write; no → ask what to change.
8. Nothing found → LLM fallback → otherwise steer back to the delivery.

## Why rules first, LLM second
The sample set is regular enough that rules give deterministic, testable and free answers (₹0 per conversation). They also never invent dates or addresses. The LLM handles the long tail. It sees masked text and can only return an intent, day and slot, never customer-facing text. Address details are always collected by rules, so a customer's address never reaches a third party.

## Write safety
| Failure | Behaviour |
|---|---|
| 500 / timeout on a write | Retried with the **same** Idempotency-Key, so the TMS dedupes |
| Response lost, retries exhausted | `GET /shipments/{awb}`. If the change is visible, mark it done. Otherwise mark it `unknown` and hand to the desk |
| 422 (bad date, pincode, unserviceable) | Turned back into a question for the customer |
| Second final outcome (re-attempt after RTO, a second reschedule) | Blocked locally (`ALREADY_FINAL`) |
| Process restart | The ledger in SQLite keeps `done` writes, which are never re-sent |
