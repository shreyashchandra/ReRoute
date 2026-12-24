import { join } from 'node:path';
import { SERVER_DIR } from './paths.js';
const env = process.env;

const num = (v: string | undefined, d: number) => (v === undefined || v === '' ? d : Number(v));

/**
 * LLM providers that speak the OpenAI chat-completions API. Pick one with LLM_PROVIDER;
 * LLM_BASE_URL / LLM_MODEL override the preset. Free tiers are priced at 0.
 */
export const LLM_PRESETS = {
  openai: { name: 'ChatGPT', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', maxTokens: 80, inUsdPer1M: 0.15, outUsdPer1M: 0.6 },
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', maxTokens: 200, inUsdPer1M: 0, outUsdPer1M: 0 },
  gemini: { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', maxTokens: 1024, inUsdPer1M: 0, outUsdPer1M: 0 },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', maxTokens: 200, inUsdPer1M: 0, outUsdPer1M: 0 },
  ollama: { name: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:3b', maxTokens: 200, inUsdPer1M: 0, outUsdPer1M: 0 },
} as const;
type ProviderId = keyof typeof LLM_PRESETS;
const providerId: ProviderId = (process.env.LLM_PROVIDER ?? 'openai') in LLM_PRESETS ? ((process.env.LLM_PROVIDER ?? 'openai') as ProviderId) : 'openai';
const preset = { id: providerId, ...LLM_PRESETS[providerId] };

export const config = {
  port: num(env.PORT, 3000),
  dbPath: env.DB_PATH ?? join(SERVER_DIR, 'data', 'app.db'),

  // TMS
  tmsBaseUrl: (env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
  /** Key the poller uses for this deployment's own tenant. Eval hooks bring their own key per call. */
  tmsApiKey: env.TMS_API_KEY ?? '',
  tmsRpm: num(env.TMS_RPM, 30),
  tmsTimeoutMs: num(env.TMS_TIMEOUT_MS, 10_000),
  tmsMaxAttempts: num(env.TMS_MAX_ATTEMPTS, 6),

  // Test hooks (keep exact paths; only on when EVAL_HOOKS=1)
  evalHooks: env.EVAL_HOOKS === '1',

  // NDR intake
  pollerEnabled: env.POLLER_ENABLED === '1',
  pollIntervalSec: num(env.POLL_INTERVAL_SEC, 120),
  pollMaxNew: num(env.POLL_MAX_NEW, 50),

  // Follow-up timing
  reminderAfterMin: num(env.REMINDER_AFTER_MIN, 60),
  handoffAfterMin: num(env.HANDOFF_AFTER_MIN, 120),
  schedulerTickSec: num(env.SCHEDULER_TICK_SEC, 30),

  // LLM: any OpenAI-compatible provider (see LLM_PRESETS). Never sees raw PII.
  llmProvider: preset.id,
  llmProviderName: preset.name,
  // OPENAI_* are the older names; they only count for OpenAI, so an OpenAI key is never sent elsewhere.
  openaiApiKey: env.LLM_API_KEY ?? (preset.id === 'openai' ? env.OPENAI_API_KEY : undefined) ?? (preset.id === 'ollama' ? 'ollama' : ''),
  openaiModel: env.LLM_MODEL ?? (preset.id === 'openai' ? env.OPENAI_MODEL : undefined) ?? preset.model,
  /** primary: the LLM reads every customer message (rules keep safety + validation). fallback: LLM only when rules find nothing. */
  llmMode: (env.LLM_MODE === 'fallback' ? 'fallback' : 'primary') as 'primary' | 'fallback',
  openaiBaseUrl: (env.LLM_BASE_URL ?? (preset.id === 'openai' ? env.OPENAI_BASE_URL : undefined) ?? preset.baseUrl).replace(/\/$/, ''),
  /** Room for the JSON answer; models that "think" first need more. */
  llmMaxTokens: num(env.LLM_MAX_TOKENS, preset.maxTokens),
  llmInputUsdPer1M: num(env.LLM_INPUT_USD_PER_1M, preset.inUsdPer1M),
  llmOutputUsdPer1M: num(env.LLM_OUTPUT_USD_PER_1M, preset.outUsdPer1M),
  usdToInr: num(env.USD_TO_INR, 85),
  /** Channel cost per contacted customer (WhatsApp utility conversation, India). */
  channelCostPerConversationInr: num(env.CHANNEL_COST_INR, 0.12),

  opsContact: env.OPS_CONTACT ?? 'support@dellivery.example',
  /** If set, the ops console and ops API need HTTP basic auth (user "ops"). */
  opsPassword: env.OPS_PASSWORD ?? '',
  /** Where the UI (client/) runs. Comma-separated; '*' allows any origin. */
  clientOrigins: (env.CLIENT_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
};

export type Config = typeof config;
