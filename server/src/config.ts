import { join } from 'node:path';
import { SERVER_DIR } from './paths.js';
const env = process.env;

const num = (v: string | undefined, d: number) => (v === undefined || v === '' ? d : Number(v));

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

  // LLM (OpenAI). Only used when rules cannot read a message. Never sees raw PII.
  openaiApiKey: env.OPENAI_API_KEY ?? '',
  openaiModel: env.OPENAI_MODEL ?? 'gpt-4o-mini',
  /** primary: the LLM reads every customer message (rules keep safety + validation). fallback: LLM only when rules find nothing. */
  llmMode: (env.LLM_MODE === 'fallback' ? 'fallback' : 'primary') as 'primary' | 'fallback',
  openaiBaseUrl: (env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
  llmInputUsdPer1M: num(env.LLM_INPUT_USD_PER_1M, 0.15),
  llmOutputUsdPer1M: num(env.LLM_OUTPUT_USD_PER_1M, 0.6),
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
