import type React from 'react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { PRODUCT, CLIENT } from '../brand';
import { clock, type Message, apiUrl } from '../api';

export function LogoMark({ size = 30 }: { size?: number }) {
  return (
    <span className="logo-mark" style={{ width: size, height: size }} aria-hidden>
      <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12.5l4.2 4.2L19 7" />
      </svg>
    </span>
  );
}

export function Logo({ sub }: { sub?: string }) {
  return (
    <Link to="/" className="logo">
      <LogoMark />
      <span>
        {PRODUCT} {sub && <small>· {sub}</small>}
      </span>
    </Link>
  );
}

export function SiteNav({ anchors = true }: { anchors?: boolean }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return (
    <header className={`nav ${scrolled ? 'scrolled' : ''}`}>
      <div className="nav-inner">
        <Logo sub={`for ${CLIENT}`} />
        {anchors && (
          <nav className="nav-links" aria-label="Sections">
            <a href="/#how">How it works</a>
            <a href="/#languages">Languages</a>
            <a href="/#safety">Safety</a>
            <a href="/#results">Results</a>
          </nav>
        )}
        <div className="nav-spacer" />
        <NavLink to="/ops" className="btn btn-ghost btn-sm">
          Ops console
        </NavLink>
        <Link to="/try" className="btn btn-dark btn-sm">
          Try the demo
        </Link>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="container">
        <span>
          © {new Date().getFullYear()} {PRODUCT}. NDR rescue pilot for {CLIENT}.
        </span>
        <span>
          <Link to="/try">Demo</Link> · <Link to="/ops">Ops console</Link> · <a href={apiUrl('/health')}>Status</a>
        </span>
      </div>
    </footer>
  );
}

// ---------- icons (inline, no icon library) ----------
const I = ({ d, size = 20 }: { d: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);
export const Icon = {
  send: <I size={18} d={<path d="M4 12l16-8-6 16-2.5-6.5L4 12z" />} />,
  globe: <I d={<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" /></>} />,
  shield: <I d={<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" />} />,
  repeat: <I d={<><path d="M17 2l4 4-4 4" /><path d="M3 11V9a3 3 0 013-3h15" /><path d="M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 01-3 3H3" /></>} />,
  user: <I d={<><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>} />,
  chart: <I d={<><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>} />,
  lock: <I d={<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></>} />,
  pin: <I d={<><path d="M12 22s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="10" r="2.5" /></>} />,
  arrow: <I size={16} d={<path d="M5 12h14M13 6l6 6-6 6" />} />,
  back: <I size={20} d={<path d="M19 12H5M11 18l-6-6 6-6" />} />,
  stop: <I d={<><circle cx="12" cy="12" r="9" /><path d="M5.5 5.5l13 13" /></>} />,
};

// ---------- chat ----------
export function Bubble({ m, perspective = 'customer' }: { m: Pick<Message, 'sender' | 'text' | 'at'>; perspective?: 'customer' | 'desk' }) {
  const mine = perspective === 'customer' ? m.sender === 'customer' : m.sender !== 'customer';
  const cls = m.sender === 'system' ? 'msg sys' : `msg ${mine ? 'out' : 'in'} ${m.sender === 'agent' ? 'agent' : ''}`;
  return (
    <div className={cls}>
      {m.sender === 'agent' && <span className="who">{perspective === 'customer' ? `${CLIENT} team` : 'Desk'}</span>}
      {perspective === 'desk' && m.sender === 'bot' && <span className="who" style={{ color: '#0f766e' }}>Bot</span>}
      {m.text}
      <span className="t">{clock(m.at)}</span>
    </div>
  );
}

export function Typing() {
  return (
    <div className="typing" aria-label="typing">
      <i />
      <i />
      <i />
    </div>
  );
}

export function WaHeader({ title, sub, onBack, right }: { title: string; sub: string; onBack?: () => void; right?: React.ReactNode }) {
  return (
    <div className="wa-head">
      {onBack && (
        <button type="button" className="wa-icon-btn" onClick={onBack} aria-label="Go back" title="Go back">
          {Icon.back}
        </button>
      )}
      <div className="wa-avatar">{CLIENT[0]}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="wa-title">{title}</div>
        <div className="wa-sub">{sub}</div>
      </div>
      {right}
    </div>
  );
}

/** Scripted conversation that plays on the landing page. Real replies from the agent's templates. */
const SCRIPT: { sender: 'bot' | 'customer'; text: string }[] = [
  { sender: 'bot', text: 'Namaste Asha, Dellivery se message hai, aapke Plum order (Face Wash, COD ₹499) ke baare mein. Aaj courier aapse contact nahi kar paya. Din aur time batayein: subah, dopahar ya shaam.' },
  { sender: 'customer', text: 'Sorry phone band tha. Kal office ke baad bhej do' },
  { sender: 'bot', text: 'Confirm kar dein: aapka Plum order Thu, 24 Dec ko shaam (4–8) mein deliver hoga. Sahi hai? (Haan/Nahi)' },
  { sender: 'customer', text: 'Haan sahi hai' },
  { sender: 'bot', text: 'Ho gaya! Aapki delivery Thu, 24 Dec ko shaam (4–8) mein book ho gayi hai. ✅' },
];

export function HeroPhone() {
  const [n, setN] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => setN((x) => (x >= SCRIPT.length + 2 ? 1 : x + 1)), n === 1 ? 1600 : 1900);
    return () => clearTimeout(t);
  }, [n]);
  const base = Date.now() - 5 * 60_000;
  const shown = SCRIPT.slice(0, Math.min(n, SCRIPT.length));
  const typing = n < SCRIPT.length && SCRIPT[n].sender === 'bot';
  return (
    <div className="phone" aria-label="Example conversation">
      <div className="phone-screen" style={{ height: 560 }}>
        <WaHeader title="Plum · via Dellivery" sub="AWB DLV4021337" />
        <div className="wa-body">
          {shown.map((m, i) => (
            <Bubble key={i} m={{ ...m, at: base + i * 40_000 }} />
          ))}
          {typing && <Typing />}
          {n > SCRIPT.length && (
            <div className="msg sys">Re-attempt written to the TMS · courier app updated</div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Toast({ msg, err, onDone }: { msg: string; err?: boolean; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 3200);
    return () => clearTimeout(t);
  }, [msg, onDone]);
  return <div className={`toast ${err ? 'err' : ''}`} role="status">{msg}</div>;
}
