import { config } from '../config.js';
import { log } from '../log.js';
import { maskPii, type KnownPii } from '../pii.js';
import type { Slot } from './extract.js';
import type { Lang } from './lang.js';

export type LlmIntent = 'reattempt' | 'address_update' | 'prepaid' | 'rto' | 'discount' | 'abuse' | 'opt_out' | 'off_topic' | 'human' | 'status' | 'yes' | 'no' | 'unclear';

export interface LlmResult {
  intent: LlmIntent;
  language: Lang | null;
  day_offset: number | null;
  slot: Slot | null;
  costInr: number;
}

const SYSTEM = `You read one WhatsApp message from an Indian e-commerce customer whose cash-on-delivery parcel failed delivery.
The message may be English, Hinglish (Hindi in Latin script), Hindi (Devanagari) or Tamil. Personal data is masked as <NAME>, <PHONE>, <PINCODE>, <HOUSE_NO>, <NUM>.
Return JSON only: {"language": "en"|"hinglish"|"hi"|"ta" (the language the customer wrote in; hinglish = Hindi words in Latin script, even if mixed with English nouns), "intent": one of ["reattempt","address_update","prepaid","rto","discount","abuse","opt_out","off_topic","human","status","yes","no","unclear"], "day_offset": integer days from today or null, "slot": "morning"|"afternoon"|"evening"|null}
- reattempt: wants delivery again (maybe with a day/time). day_offset: days from TODAY (given below): today=0, tomorrow/kal=1, day after tomorrow/parso=2; for a weekday name count forward from today. Slot: morning 9-12, afternoon 12-4, evening 4-8 (after work = evening).
- address_update: giving or correcting an address. prepaid: wants to pay online/UPI. rto: does not want it / never ordered / cancel.
- discount: asks for discount, refund, free delivery. abuse: insults. opt_out: asks to stop messages. off_topic: unrelated.
- status: asks about the order/delivery details or where the parcel is. human: wants a person. yes/no: plain confirmation or denial. unclear: anything else.`;

/** Last LLM failure, surfaced on /health and in conversation timelines so a silent fallback is visible. */
export const llmStatus: { ok: boolean | null; last_error: string | null; at: number | null } = { ok: null, last_error: null, at: null };
function fail(reason: string) {
  llmStatus.ok = false;
  llmStatus.last_error = reason;
  llmStatus.at = Date.now();
}

/** Fallback reader for messages the rules can't place. Text is PII-masked before it leaves this process. */
export async function llmClassify(
  text: string,
  known: KnownPii,
  context: { reason: string; awaiting: string; today?: string },
): Promise<LlmResult | null> {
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
        max_tokens: config.llmMaxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Today: ${context.today ?? 'unknown'} (IST). Failure reason: ${context.reason}. Our last question / what we are waiting for: ${context.awaiting}.\nCustomer message: """${masked}"""` },
        ],
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      fail(`${res.status} ${body.error?.code ?? ''}`.trim());
      log.warn('llm.error', { status: res.status, code: body.error?.code });
      return null;
    }
    const data = (await res.json()) as {
      choices: { message: { content: string } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    // Some models wrap JSON in ``` fences or add a sentence: take the first {...} block.
    const content = data.choices?.[0]?.message?.content ?? '';
    const json = content.match(/\{[\s\S]*\}/)?.[0];
    if (!json) throw new Error('no JSON in model reply');
    const parsed = JSON.parse(json) as Partial<LlmResult>;
    llmStatus.ok = true;
    llmStatus.last_error = null;
    llmStatus.at = Date.now();
    const u = data.usage ?? { prompt_tokens: 0, completion_tokens: 0 };
    const costUsd = (u.prompt_tokens * config.llmInputUsdPer1M + u.completion_tokens * config.llmOutputUsdPer1M) / 1e6;
    const slot = ['morning', 'afternoon', 'evening'].includes(String(parsed.slot)) ? (parsed.slot as Slot) : null;
    const day = Number.isInteger(parsed.day_offset) ? (parsed.day_offset as number) : null;
    const language = ['en', 'hinglish', 'hi', 'ta'].includes(String(parsed.language)) ? (parsed.language as Lang) : null;
    return { intent: (parsed.intent as LlmIntent) ?? 'unclear', language, day_offset: day, slot, costInr: costUsd * config.usdToInr };
  } catch (e) {
    fail(String((e as Error).message).slice(0, 80));
    log.warn('llm.failed', { err: String((e as Error).message) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
