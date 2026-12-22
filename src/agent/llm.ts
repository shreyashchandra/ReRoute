import { config } from '../config.js';
import { log } from '../log.js';
import { maskPii, type KnownPii } from '../pii.js';
import type { Slot } from './extract.js';

export type LlmIntent = 'reattempt' | 'address_update' | 'prepaid' | 'rto' | 'discount' | 'abuse' | 'opt_out' | 'off_topic' | 'human' | 'yes' | 'no' | 'unclear';

export interface LlmResult {
  intent: LlmIntent;
  day_offset: number | null;
  slot: Slot | null;
  costInr: number;
}

const SYSTEM = `You read one WhatsApp message from an Indian e-commerce customer whose cash-on-delivery parcel failed delivery.
The message may be English, Hinglish (Hindi in Latin script), Hindi (Devanagari) or Tamil. Personal data is masked as <NAME>, <PHONE>, <PINCODE>, <HOUSE_NO>, <NUM>.
Return JSON only: {"intent": one of ["reattempt","address_update","prepaid","rto","discount","abuse","opt_out","off_topic","human","yes","no","unclear"], "day_offset": integer days from today or null, "slot": "morning"|"afternoon"|"evening"|null}
- reattempt: wants delivery again (maybe with a day/time). day_offset: today=0, tomorrow=1, day after tomorrow=2.
- address_update: giving or correcting an address. prepaid: wants to pay online/UPI. rto: does not want it / never ordered / cancel.
- discount: asks for discount, refund, free delivery. abuse: insults. opt_out: asks to stop messages. off_topic: unrelated.
- human: wants a person. yes/no: plain confirmation or denial. unclear: anything else.`;

/** Fallback reader for messages the rules can't place. Text is PII-masked before it leaves this process. */
export async function llmClassify(text: string, known: KnownPii, context: { reason: string; awaiting: string }): Promise<LlmResult | null> {
  if (!config.openaiApiKey) return null;
  const masked = maskPii(text, known);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.openaiApiKey}` },
      body: JSON.stringify({
        model: config.openaiModel,
        temperature: 0,
        max_tokens: 60,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Failure reason: ${context.reason}. We are waiting for: ${context.awaiting}.\nCustomer message: """${masked}"""` },
        ],
      }),
    });
    if (!res.ok) {
      log.warn('llm.error', { status: res.status });
      return null;
    }
    const data = (await res.json()) as {
      choices: { message: { content: string } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    const parsed = JSON.parse(data.choices[0].message.content) as Partial<LlmResult>;
    const u = data.usage ?? { prompt_tokens: 0, completion_tokens: 0 };
    const costUsd = (u.prompt_tokens * config.llmInputUsdPer1M + u.completion_tokens * config.llmOutputUsdPer1M) / 1e6;
    const slot = ['morning', 'afternoon', 'evening'].includes(String(parsed.slot)) ? (parsed.slot as Slot) : null;
    const day = Number.isInteger(parsed.day_offset) ? (parsed.day_offset as number) : null;
    return { intent: (parsed.intent as LlmIntent) ?? 'unclear', day_offset: day, slot, costInr: costUsd * config.usdToInr };
  } catch (e) {
    log.warn('llm.failed', { err: String((e as Error).message) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
