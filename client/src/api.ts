export type State = 'awaiting' | 'collecting' | 'confirming' | 'resolved' | 'closed' | 'opted_out' | 'handed_off';
export type Lang = 'en' | 'hinglish' | 'hi' | 'ta';

export interface Conversation {
  id: string;
  awb: string;
  ndr_id: string;
  brand: string;
  reason_code: string;
  courier_remark: string | null;
  attempt_no: number | null;
  cod_amount: number | null;
  item: string | null;
  customer_name: string | null;
  phone: string | null;
  city: string | null;
  language: Lang;
  state: State;
  takeover: boolean;
  pending: Record<string, unknown>;
  outcome: ({ action: string } & Record<string, unknown>) | null;
  handoff_reason: string | null;
  source: string;
  llm_calls: number;
  llm_cost_inr: number;
  created_at: number;
  updated_at: number;
  resolved_at: number | null;
}

export interface Message {
  id?: number;
  sender: 'bot' | 'customer' | 'agent' | 'system';
  text: string;
  at: number;
}

export interface TimelineEvent {
  id: number;
  event: string;
  detail: string | null;
  at: number;
}

export interface WriteRow {
  idempotency_key: string;
  action: string;
  status: string;
  attempts: number;
}

export interface Metrics {
  total: number;
  contacted: number;
  replied: number;
  resolved: number;
  rescued: number;
  rto_confirmed: number;
  opted_out: number;
  closed_abusive: number;
  needs_ops: number;
  reply_rate: number | null;
  rescue_rate: number | null;
  median_minutes_to_resolve: number | null;
  cost: { llm_inr: number; channel_inr: number; total_inr: number; per_rescued_inr: number | null; llm_calls: number };
}

export interface Health {
  ok: boolean;
  eval_hooks: boolean;
  llm: { configured: boolean; provider?: string; mode: string; model: string; working: boolean | null; last_error: string | null };
}

/** The server is a separate app. Set VITE_API_URL in client/.env (default: local server). */
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
export const apiUrl = (path: string) => `${API_URL}${path}`;

/** Ops desk password (only needed when the server sets OPS_PASSWORD). Kept for this browser tab only. */
export const opsToken = {
  get: () => sessionStorage.getItem('ops_token') ?? '',
  set: (t: string) => (t ? sessionStorage.setItem('ops_token', t) : sessionStorage.removeItem('ops_token')),
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (path.startsWith('/api/ops') && opsToken.get()) headers.authorization = `Bearer ${opsToken.get()}`;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(`Cannot reach the server at ${API_URL}. Is it running?`, 0);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((json as { error?: string }).error ?? res.statusText, res.status);
  return json as T;
}

export const REASONS: Record<string, { label: string; short: string }> = {
  CUSTOMER_NOT_REACHABLE: { label: 'Customer not reachable', short: 'Not reachable' },
  ADDRESS_ISSUE: { label: 'Address issue', short: 'Address' },
  FUTURE_DELIVERY_REQUESTED: { label: 'Asked to come later', short: 'Come later' },
  CUSTOMER_REFUSED: { label: 'Refused at door', short: 'Refused' },
  COD_NOT_READY: { label: 'Cash not ready', short: 'Cash not ready' },
};

export const LANGS: Record<Lang, string> = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };

export const STATE_LABEL: Record<State, string> = {
  awaiting: 'Awaiting reply',
  collecting: 'In conversation',
  confirming: 'Confirming',
  resolved: 'Resolved',
  closed: 'Closed',
  opted_out: 'Opted out',
  handed_off: 'Needs desk',
};

export function outcomeLabel(c: Pick<Conversation, 'outcome' | 'pending'>): string {
  const o = c.outcome;
  if (!o) return c.pending?.action ? `Working on ${String(c.pending.action).replace('_', ' ')}` : '';
  switch (o.action) {
    case 'reattempt':
      return `Re-attempt · ${o.date} ${o.slot}`;
    case 'address_update':
      return `Address updated · ${o.pincode}`;
    case 'prepaid':
      return 'Switched to prepaid';
    case 'rto':
      return 'Return to origin';
    default:
      return o.action.replace('_', ' ');
  }
}

export function ago(t: number): string {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return `${Math.max(1, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
