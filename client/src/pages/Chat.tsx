import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, LANGS, REASONS, STATE_LABEL, type Lang, type Message, type State } from '../api';
import { Bubble, Icon, SiteNav, Typing, WaHeader } from '../components/ui';
import { suggestionsFor } from '../suggestions';

interface ChatData {
  id: string;
  brand: string;
  awb: string;
  state: State;
  language: Lang;
  reason_code: string;
  messages: Message[];
}

export default function Chat() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const [asking, setAsking] = useState(false);
  const [ending, setEnding] = useState(false);
  const [data, setData] = useState<ChatData | null>(null);
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [text, setText] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<ChatData>(`/api/chat/${id}`));
    } catch {
      setMissing(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
    const t = setInterval(() => !pending && void load(), 3000); // picks up desk messages and reminders
    return () => clearInterval(t);
  }, [load, pending]);

  useEffect(() => {
    body.current?.scrollTo({ top: body.current.scrollHeight, behavior: 'smooth' });
  }, [data?.messages.length, pending]);

  async function send(t: string) {
    const msg = t.trim();
    if (!msg || pending) return;
    setText('');
    setPending(msg);
    try {
      await api(`/api/chat/${id}/messages`, { body: { text: msg } });
    } finally {
      await load();
      setPending(null);
      input.current?.focus();
    }
  }

  const goBack = () => (window.history.length > 1 ? nav(-1) : nav('/try'));

  async function endChat() {
    setEnding(true);
    try {
      await api(`/api/chat/${id}/close`, { body: {} });
      await load();
    } finally {
      setEnding(false);
      setAsking(false);
    }
  }

  if (missing)
    return (
      <div className="page">
        <SiteNav anchors={false} />
        <div className="empty">
          <h3>Conversation not found</h3>
          <Link to="/try" className="btn btn-primary" style={{ marginTop: 12 }}>
            Start a new one
          </Link>
        </div>
      </div>
    );

  const finished = !!data && ['resolved', 'closed', 'opted_out'].includes(data.state);
  const chips = data && !finished ? suggestionsFor(data.reason_code, data.language, data.state === 'confirming') : [];
  const endedNote: Record<string, string> = {
    resolved: 'All done. This chat is complete.',
    closed: 'This chat has ended.',
    opted_out: 'You opted out. No more messages will be sent.',
  };

  return (
    <div className="page">
      <SiteNav anchors={false} />
      <main className="page-main container">
        <div className="chat-layout">
          <div className="phone">
            <div className="phone-screen">
              <WaHeader
                title={data ? `${data.brand} · via Dellivery` : 'Loading…'}
                sub={data ? `AWB ${data.awb}` : ''}
                onBack={goBack}
                right={
                  data && !finished ? (
                    <button type="button" className="wa-end" onClick={() => setAsking(true)} disabled={!!pending || ending}>
                      End chat
                    </button>
                  ) : null
                }
              />
              <div className="wa-body" ref={body} aria-live="polite">
                {data?.messages.map((m, i) => <Bubble key={m.id ?? i} m={m} />)}
                {pending && <Bubble m={{ sender: 'customer', text: pending, at: Date.now() }} />}
                {pending && <Typing />}
                {data && finished && <div className="msg sys">{endedNote[data.state]}</div>}
              </div>
              {chips.length > 0 && (
                <div className="chips" aria-label="Suggested replies">
                  {chips.map((c) => (
                    <button key={c} className="chip" title={c} onClick={() => send(c)} disabled={!!pending}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
              {finished ? (
                <div className="wa-ended">
                  <span>{data && endedNote[data.state]}</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Link to="/try" className="btn btn-sm btn-primary">
                      Start a new conversation
                    </Link>
                    <Link to="/" className="btn btn-sm">
                      Home
                    </Link>
                  </div>
                </div>
              ) : (
                <form
                  className="wa-input"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send(text);
                  }}
                >
                  <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" autoFocus />
                  <button className="wa-send" disabled={!text.trim() || !!pending} aria-label="Send">
                    {Icon.send}
                  </button>
                </form>
              )}
              {asking && (
                <div className="confirm-sheet" onClick={() => setAsking(false)}>
                  <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="End this chat?">
                    <h4>End this chat?</h4>
                    <p>The bot will stop messaging about this delivery. Nothing changes in the TMS, and the NDR desk can still follow up.</p>
                    <button className="btn btn-danger" onClick={endChat} disabled={ending}>
                      {ending ? 'Ending…' : 'End chat'}
                    </button>
                    <button className="btn btn-ghost" onClick={() => setAsking(false)}>
                      Keep chatting
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <aside className="side-panel">
            <div className="card">
              <h2 style={{ fontSize: 18, marginBottom: 14 }}>This shipment</h2>
              {data && (
                <dl className="kv">
                  <dt>Status</dt>
                  <dd>
                    <span className={`pill s-${data.state}`}>{STATE_LABEL[data.state]}</span>
                  </dd>
                  <dt>Failure</dt>
                  <dd>{REASONS[data.reason_code]?.label ?? data.reason_code}</dd>
                  <dt>Replying in</dt>
                  <dd>{LANGS[data.language]}</dd>
                  <dt>AWB</dt>
                  <dd className="mono">{data.awb}</dd>
                </dl>
              )}
            </div>
            <div className="card" style={{ background: 'var(--bg)', boxShadow: 'none' }}>
              <p style={{ margin: '0 0 12px', color: 'var(--ink-2)' }}>
                You're the customer. Tap a suggestion or type anything, in any language. Agreed outcomes are written to the TMS sandbox.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a className="btn btn-sm" href="/ops" target="_blank" rel="noreferrer">
                  Watch in ops console ↗
                </a>
                <Link className="btn btn-sm btn-ghost" to="/try">
                  New conversation
                </Link>
              </div>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
