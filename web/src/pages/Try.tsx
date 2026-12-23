import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, LANGS, REASONS, type Lang } from '../api';
import { Footer, Icon, SiteNav } from '../components/ui';

const REASON_HINT: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Phone off, nobody at the door',
  ADDRESS_ISSUE: 'House number or pincode wrong',
  FUTURE_DELIVERY_REQUESTED: 'Customer asked to come later',
  CUSTOMER_REFUSED: '"I never ordered this"',
  COD_NOT_READY: 'No cash at the door',
};

export default function Try() {
  const nav = useNavigate();
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [lang, setLang] = useState<Lang>('hinglish');
  const [name, setName] = useState('Asha');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function start() {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ conversation_id: string }>('/api/demo/conversations', { body: { reason_code: reason, language: lang, customer_name: name || 'Asha' } });
      nav(`/chat/${r.conversation_id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <SiteNav anchors={false} />
      <main className="page-main container">
        <div className="try-grid">
          <div className="card">
            <h1>Play the customer</h1>
            <p className="sub">We create a fresh failed delivery in the TMS sandbox and open the customer's chat. Whatever you agree to is written back to the TMS for real.</p>
            <div className="stack">
              <div className="field">
                <label>Why did the delivery fail?</label>
                <div className="choice-grid" role="radiogroup">
                  {Object.entries(REASONS).map(([k, v]) => (
                    <button key={k} type="button" role="radio" aria-checked={reason === k} className={`choice ${reason === k ? 'on' : ''}`} onClick={() => setReason(k)}>
                      <b>{v.label}</b>
                      <span>{REASON_HINT[k]}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>Customer's language</label>
                <div className="choice-grid" role="radiogroup" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
                  {(Object.keys(LANGS) as Lang[]).map((l) => (
                    <button key={l} type="button" role="radio" aria-checked={lang === l} className={`choice ${lang === l ? 'on' : ''}`} onClick={() => setLang(l)}>
                      <b>{LANGS[l]}</b>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label htmlFor="name">Customer name</label>
                <input id="name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              </div>
              {err && <div className="error">{err}</div>}
              <button className="btn btn-primary btn-lg" onClick={start} disabled={busy}>
                {busy ? 'Creating the NDR in the TMS…' : 'Start conversation'} {!busy && Icon.arrow}
              </button>
            </div>
          </div>

          <div className="card" style={{ background: 'var(--bg)', boxShadow: 'none' }}>
            <h2 style={{ fontSize: 18 }}>Things to try</h2>
            <p className="sub">The chat has tap-to-send suggestions too. Keep the ops console open in another tab to watch it live.</p>
            <ul className="tips">
              <li><span className="dot">1</span><span><b>Reply in any language.</b> The bot follows you, even if it greeted you in another one.</span></li>
              <li><span className="dot">2</span><span><b>Ask for Sunday or next week.</b> Re-attempts are today to 3 days ahead, never Sunday.</span></li>
              <li><span className="dot">3</span><span><b>Ask for an exact time</b> like 1:30 PM. Couriers deliver in windows; it explains and notes your time.</span></li>
              <li><span className="dot">4</span><span><b>Give a wrong pincode</b> (5 digits). It checks with the TMS and asks again.</span></li>
              <li><span className="dot">5</span><span><b>Ask for a discount.</b> It will never promise one.</span></li>
              <li><span className="dot">6</span><span><b>Type STOP.</b> One confirmation, then silence, and the TMS is told.</span></li>
            </ul>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
