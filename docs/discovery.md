# Discovery note: Dellivery NDR rescue pilot

*Forward deployed engineer, 5-day placement. Sources: client brief, kick-off call, 2,000 NDR events, 300 sample conversations, and hands-on probing of the TMS sandbox.*

## Users
| Who | Need |
|---|---|
| **COD customer** (north: Hinglish in Roman script; UP/Bihar, often older: Hindi in Devanagari; Tamil Nadu: Tamil) | Fix a failed delivery in a few messages, in their own language. No spam. |
| **NDR desk agent** (Fatima's team of 40, Gurugram) | One screen showing every conversation, the cases that need a human first, and the ability to take over. |
| **Ops head** (Ritu) | Rescue rate, RTO trend, time to resolve, and ₹ per rescued shipment for finance. |
| **TMS team** (Karan) | No load spikes, no double re-attempts (couriers get penalised), and idempotent writes. |

## Today's process
NDR feed → spreadsheet → agents phone customers. About **35%** of customers are reached, usually *after* the courier has already marked the shipment for return. Each RTO costs the brand ₹150–200, and brands are leaving over RTO rates (31% on pilot brands).

## What we built (scope)
- **Intake:** poll the TMS NDR feed every 2 minutes, with the webhook as a fast path. The webhook drops events, so polling is the source of truth.
- **Chat agent:** a WhatsApp-style web chat with one fixed flow per failure reason:
  - NOT_REACHABLE / FUTURE → collect day and slot.
  - ADDRESS → collect house line, landmark and pincode, with a TMS pincode check.
  - COD → offer prepaid or a re-attempt.
  - REFUSED → re-attempt or RTO.
- **Every outcome is confirmed back** before any write.
- **Replies** use the customer's language and script: English, Hinglish, Hindi or Tamil.
- **Write-back:** re-attempt, address, prepaid and RTO, plus opt-out. Writes are idempotent and one final outcome per shipment is enforced. Every event goes on a per-shipment timeline.
- **Ops console:** live list with filters, conversation and timeline view, takeover, desk-side actions and metrics.
- **Safety:**
  - PII is masked before the LLM and in logs.
  - Replies come from approved templates only, plus a guard that blocks any promise of a refund, discount or free delivery.
  - STOP leads to the TMS opt-out and a local suppression list.
- **Follow-up:** exactly one reminder, then the conversation is handed to the desk.

## Not in scope (pilot)
- Real WhatsApp Business API sending and template approval.
- Outbound voice calls.
- Payment collection (the TMS sends the payment link).
- Changing the item or order.
- Couriers' apps.
- Brands outside the pilot.

## Success metrics (targets from the brief, 4 weeks)
| Metric | Definition | Baseline → target |
|---|---|---|
| **RTO rate** (north star) | RTO'd ÷ NDR'd shipments, pilot brands | 31% → **< 24%** |
| **Re-attempt success** | delivered on the re-attempt we booked ÷ re-attempts booked | → **> 70%** |
| **Median time to resolve** | NDR picked up → outcome written in TMS | → **< 2 h** |
| Time to first contact | failed attempt → first message | → **< 30 min** |
| Reach / reply rate | replied ÷ contacted | 35% reached by phone today |
| Rescue rate | (re-attempt + address + prepaid) ÷ contacted | shown live in the console |
| Cost per rescue | (LLM + messaging) ÷ rescued | Ritu's bar: **< ₹10** |

**Eval on the 300 sample conversations:**
- 100% outcome accuracy, with the TMS clean and with 20% 500s plus 30% lost write responses injected.
- 0 double bookings and 0 promise violations.
- Replies match the customer's language 99.3% of the time. The misses are bare "STOP" messages, which have no language.
- With ChatGPT reading every message (`gpt-4o-mini`, 447 calls): still 100% outcome accuracy, 99.3% language match, **₹0.21 per rescue** (LLM ₹2.87 for 300 conversations; the rest is messaging).
- Rules only (the fallback if OpenAI is down): also 100% on this set, at ₹0.20 per rescue.

**Week 1 of a real rollout, I'd measure:**
- Reply rate by language and reason.
- The share of conversations that needed the LLM fallback or the desk.
- Wrong-outcome rate, by auditing 50 random resolved chats a day.
- Re-attempts booked vs. actually delivered.
- How often the TMS writes hit "unknown" (ambiguous) outcomes.

## What the sandbox taught us (verified by probing)
- The NDR list is paginated (`next_page`, max 50 per page). The limit is 30 requests/minute per key with 429 + `Retry-After`. 500s and "Upstream timeout" errors are random, **including on plain reads**.
- **Same `Idempotency-Key` → deduplicated; a *different* key → a second re-attempt is booked.** So our key is fixed per *(NDR, action)* and never random.
- The TMS **lets you book a re-attempt after an RTO was confirmed**. Our write layer allows only one final outcome per shipment.
- Validation comes back as clear 422s (`BAD_DATE` with the allowed range, `BAD_PINCODE`, `NOT_SERVICEABLE`), so the agent turns them into a question for the customer.
- `POST /v1/sandbox/ndr` reuses one phone number for every test NDR. Opt-out is therefore per **phone** for real traffic and per **shipment** for eval conversations. A per-phone STOP list would silence every later test.

## Risks and mitigations
| Risk | Mitigation |
|---|---|
| **Wrong reschedule** (misread date or slot) | Rules for date words in all four languages, then a read-back of the exact date and slot before writing. The Sunday and 0–3-day rules are checked before the TMS sees the request. Every write is on the timeline, and the desk can correct it. |
| **Double booking** after a lost response or retry | Fixed idempotency key, a local write ledger, one final outcome per shipment, and a read-back of the shipment when the outcome is ambiguous. Tested against a fake TMS that loses responses. |
| TMS outage or rate limit | Shared per-key limiter with writes ahead of polling; jittered exponential backoff; honours `Retry-After`. If a write stays unknown, it is handed to the desk rather than guessed. |
| PII to third-party AI | The LLM is a fallback only and receives masked text (name, phone, pincode, house numbers). Address details never go to the LLM. Logs are scrubbed. |
| False promises | Replies are approved templates, not generated text. A guard checks every outgoing bot and desk message. |
| Hidden phrasings the rules miss | ChatGPT reads every message for intent and language; the rules keep dates, addresses and safety. If unsure, the bot steers back to the question and, if needed, hands to the desk. |
| Abuse or "never ordered" disputes | Close politely with the desk contact and no argument. For "never ordered", one gentle check, then RTO on confirmation. |
| Messaging volume (2,000 NDRs) | At most `POLL_MAX_NEW` new conversations per cycle and exactly one reminder. |
