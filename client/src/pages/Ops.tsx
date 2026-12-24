import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ago,
  api,
  ApiError,
  apiUrl,
  opsToken,
  clock,
  LANGS,
  outcomeLabel,
  REASONS,
  STATE_LABEL,
  type Conversation,
  type Health,
  type Message,
  type Metrics,
  type State,
  type TimelineEvent,
  type WriteRow,
} from '../api';
import { Bubble, Logo, Toast } from '../components/ui';

interface Detail {
  conversation: Conversation;
  messages: Message[];
  timeline: TimelineEvent[];
  writes: WriteRow[];
}

const TABS: { key: 'all' | State; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'handed_off', label: 'Needs desk' },
  { key: 'awaiting', label: 'Awaiting' },
  { key: 'collecting', label: 'Talking' },
  { key: 'confirming', label: 'Confirming' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'opted_out', label: 'Opted out' },
  { key: 'closed', label: 'Closed' },
];

const pct = (v: number | null) => (v == null ? '–' : `${Math.round(v * 100)}%`);
const inr = (v: number | null | undefined) => (v == null ? '–' : `₹${v.toFixed(2)}`);

function evClass(e: string) {
  if (/RESOLVED|WRITE_OK|RECONCILED/.test(e)) return 'good';
  if (/FAIL|HANDOFF|OPT|ABUSE|UNAVAILABLE|REJECT|BLOCK/.test(e)) return 'warn';
  if (/LLM/.test(e)) return 'ai';
  return '';
}

function istDay(offset: number) {
  const d = new Date(Date.now() + 5.5 * 3600_000 + offset * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function MetricsRow({ m }: { m: Metrics | null }) {
  const cards: [string, string, string, boolean?][] = m
    ? [
        ['NDRs', String(m.total), `${m.contacted} contacted`],
        ['Reply rate', pct(m.reply_rate), `${m.replied} replied`],
        ['Rescued', String(m.rescued), `rate ${pct(m.rescue_rate)}`, true],
        ['RTO confirmed', String(m.rto_confirmed), 'customer said return'],
        ['Needs desk', String(m.needs_ops), 'handed to a person'],
        ['Opted out', String(m.opted_out), `${m.closed_abusive} closed (abuse)`],
        ['Time to resolve', m.median_minutes_to_resolve == null ? '–' : `${Math.round(m.median_minutes_to_resolve)}m`, 'median'],
        ['Cost / rescue', inr(m.cost.per_rescued_inr), `${m.cost.llm_calls} AI calls`],
      ]
    : [];
  return (
    <div className="metrics">
      {cards.map(([k, v, h, hl]) => (
        <div key={k} className={`metric ${hl ? 'hl' : ''}`}>
          <div className="k">{k}</div>
          <div className="v">{v}</div>
          <div className="h">{h}</div>
        </div>
      ))}
    </div>
  );
}

function LlmBadge({ h }: { h: Health | null }) {
  if (!h) return null;
  const l = h.llm;
  const name = l.provider ?? 'AI';
  if (!l.configured) return <span className="llm-status off">AI off · rules only</span>;
  if (l.working === false)
    return (
      <span className="llm-status bad" title={l.last_error ?? ''}>
        {name} failing · {l.last_error ?? 'error'} · using rules
      </span>
    );
  return (
    <span className="llm-status ok">
      {name} {l.working ? 'working' : 'ready'} · {l.model}
    </span>
  );
}

/** Shown when the server has OPS_PASSWORD set and this tab has no valid password yet. */
function OpsLogin({ onOk }: { onOk: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    opsToken.set(pw);
    try {
      await api('/api/ops/auth');
      onOk();
    } catch (x) {
      opsToken.set('');
      setErr(x instanceof ApiError && x.status === 401 ? 'Wrong password.' : (x as Error).message);
    }
  }
  return (
    <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', background: 'var(--bg)' }}>
      <form className="card stack" style={{ width: 360 }} onSubmit={submit}>
        <Logo sub="Ops desk" />
        <p className="sub" style={{ margin: 0 }}>Enter the desk password to open the console.</p>
        <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} aria-label="Password" />
        {err && <div className="error">{err}</div>}
        <button className="btn btn-primary" disabled={!pw}>
          Open console
        </button>
      </form>
    </div>
  );
}

export default function Ops() {
  const [auth, setAuth] = useState<'checking' | 'ok' | 'needed' | 'down'>('checking');
  useEffect(() => {
    api('/api/ops/auth')
      .then(() => setAuth('ok'))
      .catch((e) => setAuth(e instanceof ApiError && e.status === 401 ? 'needed' : 'down'));
  }, []);
  if (auth === 'checking') return null;
  if (auth === 'needed') return <OpsLogin onOk={() => setAuth('ok')} />;
  if (auth === 'down')
    return (
      <div className="empty" style={{ marginTop: 80 }}>
        <h3>Cannot reach the server</h3>
        <p className="mono">{apiUrl('/health')}</p>
        <p>Start it with: cd server && npm run dev</p>
      </div>
    );
  return <Console />;
}

function Console() {
  const [list, setList] = useState<Conversation[]>([]);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [tab, setTab] = useState<'all' | State>('all');
  const [reason, setReason] = useState('');
  const [lang, setLang] = useState('');
  const [brand, setBrand] = useState('');
  const [brands, setBrands] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [live, setLive] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState('');
  const [reDate, setReDate] = useState(istDay(1));
  const [reSlot, setReSlot] = useState('morning');
  const chatRef = useRef<HTMLDivElement>(null);
  const selRef = useRef(sel);
  selRef.current = sel;

  const loadList = useCallback(async () => {
    const p = new URLSearchParams();
    if (reason) p.set('reason', reason);
    if (lang) p.set('language', lang);
    if (brand) p.set('brand', brand);
    if (q.trim()) p.set('q', q.trim());
    const [l, m] = await Promise.all([api<Conversation[]>(`/api/ops/conversations?${p}`), api<Metrics>('/api/ops/metrics')]);
    setList(l);
    setMetrics(m);
    setBrands((prev) => [...new Set([...prev, ...l.map((x) => x.brand)])].sort());
  }, [reason, lang, brand, q]);

  useEffect(() => {
    api<Record<string, unknown>>('/api/ops/brands')
      .then((b) => setBrands((prev) => [...new Set([...prev, ...Object.keys(b).filter((k) => k !== '*')])].sort()))
      .catch(() => undefined);
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const d = await api<Detail>(`/api/ops/conversations/${id}`);
      if (selRef.current === id) setDetail(d);
    } catch {
      /* deleted or not found */
    }
  }, []);

  const loadHealth = useCallback(() => api<Health>('/health').then(setHealth).catch(() => setHealth(null)), []);

  useEffect(() => {
    const t = setTimeout(() => void loadList().catch(() => undefined), 200);
    return () => clearTimeout(t);
  }, [loadList]);

  useEffect(() => {
    void loadHealth();
    const t = setInterval(loadHealth, 15_000);
    return () => clearInterval(t);
  }, [loadHealth]);

  useEffect(() => {
    if (sel) void loadDetail(sel);
    else setDetail(null);
  }, [sel, loadDetail]);

  // Live updates over SSE, with a slow poll as a safety net.
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        void loadList().catch(() => undefined);
        if (selRef.current) void loadDetail(selRef.current);
        void loadHealth();
      }, 250);
    };
    const t0 = opsToken.get();
    const es = new EventSource(apiUrl(`/api/ops/stream${t0 ? `?token=${encodeURIComponent(t0)}` : ''}`));
    es.addEventListener('hello', () => setLive(true));
    es.addEventListener('change', refresh);
    es.onerror = () => setLive(false);
    const t = setInterval(refresh, 20_000);
    return () => {
      es.close();
      clearInterval(t);
      if (pending) clearTimeout(pending);
    };
  }, [loadList, loadDetail, loadHealth]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [detail?.messages.length, sel]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: list.length };
    for (const x of list) c[x.state] = (c[x.state] ?? 0) + 1;
    return c;
  }, [list]);
  const shown = tab === 'all' ? list : list.filter((c) => c.state === tab);

  async function run<T>(fn: () => Promise<T>, ok: string | ((r: T) => string)) {
    setBusy(true);
    try {
      const r = await fn();
      setToast({ msg: typeof ok === 'function' ? ok(r) : ok });
    } catch (e) {
      setToast({ msg: (e as Error).message, err: true });
    } finally {
      setBusy(false);
      void loadList().catch(() => undefined);
      if (sel) void loadDetail(sel);
    }
  }

  const c = detail?.conversation;
  const done = c && ['resolved', 'opted_out', 'closed'].includes(c.state);
  const act = (body: object, ok: string) => run(() => api(`/api/ops/conversations/${c!.id}/actions`, { body }), ok);

  return (
    <div className="ops">
      <header className="ops-top">
        <Link to="/" style={{ display: 'flex' }}>
          <Logo sub="Ops desk" />
        </Link>
        <span className="sep" />
        <span className={`live ${live ? 'on' : ''}`}>
          <span className="dot" />
          {live ? 'Live' : 'Reconnecting'}
        </span>
        <LlmBadge h={health} />
        <span style={{ flex: 1 }} />
        <button className="btn btn-sm" disabled={busy} onClick={() => run(
              () => api<{ status: 'started' | 'already_running' }>('/api/ops/poll', { body: {} }),
              (r) =>
                r.status === 'already_running'
                  ? 'A TMS check is already running. New conversations will appear here.'
                  : 'Checking the TMS for new NDRs. New conversations will appear here as they start.',
            )}>
          Poll TMS now
        </button>
        <button className="btn btn-sm" disabled={busy} onClick={() => run(
              () => api<{ acted: number }>('/api/ops/followups', { body: {} }),
              (r) => (r.acted ? `Sent ${r.acted} reminder${r.acted === 1 ? '' : 's'} or hand-off${r.acted === 1 ? '' : 's'}` : 'No one is due a reminder or hand-off yet'),
            )}>
          Run follow-ups
        </button>
        <Link to="/try" className="btn btn-sm btn-primary">
          New test chat
        </Link>
      </header>

      <MetricsRow m={metrics} />

      <div className="ops-main">
        <section className="panel" aria-label="Conversations">
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>
                {t.label}
                <span className="count">{counts[t.key] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="filters">
            <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="Search AWB, name, city" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
            <select className="select" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason">
              <option value="">All reasons</option>
              {Object.entries(REASONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.short}
                </option>
              ))}
            </select>
            <select className="select" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
              <option value="">All brands</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <select className="select" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
              <option value="">All languages</option>
              {Object.entries(LANGS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="list">
            {shown.length === 0 && (
              <div className="empty">
                <h3>No conversations here</h3>
                <p>Start a test chat, or poll the TMS for new failed deliveries.</p>
              </div>
            )}
            {shown.map((x) => (
              <div key={x.id} className={`row ${sel === x.id ? 'sel' : ''}`} onClick={() => setSel(x.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSel(x.id)}>
                <div className="top">
                  <span className="name">{x.customer_name ?? 'Customer'}</span>
                  <span className={`pill s-${x.state}`}>{STATE_LABEL[x.state]}</span>
                  {x.takeover && <span className="pill s-handed_off">Desk has it</span>}
                </div>
                <div className="when">{ago(x.updated_at)}</div>
                <div className="meta">
                  <span className="mono">{x.awb}</span>
                  <span>· {x.brand}</span>
                  <span>· {REASONS[x.reason_code]?.short ?? x.reason_code}</span>
                  <span>· {LANGS[x.language]}</span>
                  {outcomeLabel(x) && <span>· {outcomeLabel(x)}</span>}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel" aria-label="Conversation detail">
          {!c ? (
            <div className="empty" style={{ margin: 'auto' }}>
              <h3>Pick a conversation</h3>
              <p>See the chat, what the AI understood, and every TMS write.</p>
            </div>
          ) : (
            <>
              <div className="detail-head">
                <div className="title">
                  <h2>{c.customer_name ?? 'Customer'}</h2>
                  <span className={`pill s-${c.state}`}>{STATE_LABEL[c.state]}</span>
                  {c.handoff_reason && <span className="pill s-handed_off">{c.handoff_reason === 'ended_by_customer' ? 'Ended by customer' : c.handoff_reason.replaceAll('_', ' ')}</span>}
                  <span style={{ flex: 1 }} />
                  {c.takeover ? (
                    <button className="btn btn-sm" disabled={busy} onClick={() => run(() => api(`/api/ops/conversations/${c.id}/release`, { body: {} }), 'Handed back to the bot')}>
                      Hand back to bot
                    </button>
                  ) : (
                    <button className="btn btn-sm btn-primary" disabled={busy || !!done} onClick={() => run(() => api(`/api/ops/conversations/${c.id}/takeover`, { body: {} }), 'You have the chat. The bot is paused.')}>
                      Take over
                    </button>
                  )}
                </div>
                <div className="facts">
                  <span><b>AWB</b><span className="mono">{c.awb}</span></span>
                  <span><b>Brand</b>{c.brand}</span>
                  <span><b>Reason</b>{REASONS[c.reason_code]?.label ?? c.reason_code}</span>
                  {c.courier_remark && <span><b>Courier</b>{c.courier_remark}</span>}
                  {c.cod_amount != null && <span><b>COD</b>₹{c.cod_amount}</span>}
                  {c.city && <span><b>City</b>{c.city}</span>}
                  {c.phone && <span><b>Phone</b>{c.phone}</span>}
                  <span><b>Language</b>{LANGS[c.language]}</span>
                  {c.llm_calls > 0 && <span><b>AI</b>{c.llm_calls} calls · {inr(c.llm_cost_inr)}</span>}
                  {outcomeLabel(c) && <span><b>Outcome</b>{outcomeLabel(c)}</span>}
                </div>
                {!done && (
                  <div className="actions">
                    <select className="select" value={reDate} onChange={(e) => setReDate(e.target.value)} aria-label="Date">
                      {[0, 1, 2, 3].map((o) => (
                        <option key={o} value={istDay(o)}>
                          {o === 0 ? 'Today' : o === 1 ? 'Tomorrow' : istDay(o)}
                        </option>
                      ))}
                    </select>
                    <select className="select" value={reSlot} onChange={(e) => setReSlot(e.target.value)} aria-label="Slot">
                      <option value="morning">Morning</option>
                      <option value="afternoon">Afternoon</option>
                      <option value="evening">Evening</option>
                    </select>
                    <button className="btn btn-sm" disabled={busy} onClick={() => act({ action: 'reattempt', date: reDate, slot: reSlot }, 'Re-attempt written to the TMS')}>
                      Book re-attempt
                    </button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => act({ action: 'prepaid' }, 'Switched to prepaid in the TMS')}>
                      Switch to prepaid
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={busy}
                      onClick={() => confirm(`Confirm return to origin for ${c.awb}?`) && act({ action: 'rto', reason: 'confirmed by desk' }, 'RTO written to the TMS')}
                    >
                      Confirm RTO
                    </button>
                  </div>
                )}
              </div>

              <div className="detail-body">
                <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                  <div className="detail-chat" ref={chatRef} style={{ flex: 1 }}>
                    {detail!.messages.map((m, i) => (
                      <Bubble key={m.id ?? i} m={m} perspective="desk" />
                    ))}
                  </div>
                  {c.takeover && (
                    <form
                      className="compose"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const t = compose.trim();
                        if (!t) return;
                        setCompose('');
                        void run(() => api(`/api/ops/conversations/${c.id}/messages`, { body: { text: t } }), 'Sent');
                      }}
                    >
                      <input className="input" placeholder="Reply as the desk…" value={compose} onChange={(e) => setCompose(e.target.value)} aria-label="Reply" />
                      <button className="btn btn-primary" disabled={!compose.trim() || busy}>
                        Send
                      </button>
                    </form>
                  )}
                </div>
                <aside className="timeline">
                  <h4>Timeline</h4>
                  {detail!.timeline.map((ev) => (
                    <div key={ev.id} className={`ev ${evClass(ev.event)}`}>
                      <div className="e">{ev.event.replaceAll('_', ' ').toLowerCase()}</div>
                      {ev.detail && ev.detail !== '{}' && <div className="d">{ev.detail}</div>}
                      <div className="a">{clock(ev.at)}</div>
                    </div>
                  ))}
                  {detail!.writes.length > 0 && (
                    <>
                      <h4 style={{ marginTop: 16 }}>TMS writes</h4>
                      {detail!.writes.map((w) => (
                        <div key={w.idempotency_key} className={`ev ${w.status === 'done' ? 'good' : w.status === 'failed' ? 'warn' : ''}`}>
                          <div className="e">
                            {w.action} · {w.status}
                          </div>
                          <div className="d mono">{w.idempotency_key}</div>
                          <div className="a">{w.attempts} attempt{w.attempts === 1 ? '' : 's'}</div>
                        </div>
                      ))}
                    </>
                  )}
                </aside>
              </div>
            </>
          )}
        </section>
      </div>
      {toast && <Toast msg={toast.msg} err={toast.err} onDone={() => setToast(null)} />}
    </div>
  );
}
