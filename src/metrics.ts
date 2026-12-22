import { config } from './config.js';
import { getDb } from './db.js';
import type { Conversation } from './store.js';

const RESCUE_ACTIONS = ['reattempt', 'address_update', 'prepaid'];

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Desk metrics. Definitions (also in docs/discovery.md):
 * - contacted: we sent at least one message
 * - resolved: a TMS outcome was written (re-attempt, address, prepaid or RTO)
 * - rescued: resolved with an outcome that keeps the parcel moving (not RTO)
 * - rescue rate: rescued / contacted
 * - time to resolve: NDR picked up -> outcome written (median)
 * - cost per rescue: (LLM spend + channel cost per contacted customer) / rescued
 */
export function computeMetrics(filter: { tenant?: string } = {}) {
  const rows = (
    filter.tenant
      ? getDb().prepare('SELECT * FROM conversations WHERE tenant = ?').all(filter.tenant)
      : getDb().prepare('SELECT * FROM conversations').all()
  ) as unknown as Conversation[];

  const outcome = (c: Conversation) => (c.outcome_json ? (JSON.parse(c.outcome_json).action as string) : null);
  const contacted = rows.filter((c) => c.last_bot_at !== null);
  const replied = rows.filter((c) => c.first_reply_at !== null);
  const resolved = rows.filter((c) => c.state === 'resolved' && outcome(c) !== 'already_final');
  const rescued = resolved.filter((c) => RESCUE_ACTIONS.includes(outcome(c) ?? ''));
  const ttr = resolved.map((c) => (c.resolved_at! - c.created_at) / 60_000);
  const llmCost = rows.reduce((s, c) => s + (c.llm_cost_inr ?? 0), 0);
  const channelCost = contacted.length * config.channelCostPerConversationInr;

  const byOutcome: Record<string, number> = {};
  for (const c of resolved) byOutcome[outcome(c)!] = (byOutcome[outcome(c)!] ?? 0) + 1;
  const byState: Record<string, number> = {};
  for (const c of rows) byState[c.state] = (byState[c.state] ?? 0) + 1;

  const group = (key: 'reason_code' | 'language' | 'brand') => {
    const g: Record<string, { total: number; contacted: number; rescued: number }> = {};
    for (const c of rows) {
      const k = String(c[key]);
      g[k] ??= { total: 0, contacted: 0, rescued: 0 };
      g[k].total++;
      if (c.last_bot_at !== null) g[k].contacted++;
      if (c.state === 'resolved' && RESCUE_ACTIONS.includes(outcome(c) ?? '')) g[k].rescued++;
    }
    return g;
  };

  return {
    total: rows.length,
    contacted: contacted.length,
    replied: replied.length,
    resolved: resolved.length,
    rescued: rescued.length,
    rto_confirmed: byOutcome.rto ?? 0,
    opted_out: byState.opted_out ?? 0,
    closed_abusive: byState.closed ?? 0,
    needs_ops: rows.filter((c) => c.state === 'handed_off' || c.takeover).length,
    reply_rate: contacted.length ? replied.length / contacted.length : null,
    rescue_rate: contacted.length ? rescued.length / contacted.length : null,
    median_minutes_to_resolve: median(ttr),
    median_minutes_to_first_contact: median(contacted.map((c) => ((c.last_bot_at ?? c.created_at) - c.created_at) / 60_000)),
    cost: {
      llm_inr: llmCost,
      channel_inr: channelCost,
      total_inr: llmCost + channelCost,
      per_rescued_inr: rescued.length ? (llmCost + channelCost) / rescued.length : null,
      llm_calls: rows.reduce((s, c) => s + (c.llm_calls ?? 0), 0),
    },
    by_outcome: byOutcome,
    by_state: byState,
    by_reason: group('reason_code'),
    by_language: group('language'),
    by_brand: group('brand'),
  };
}
