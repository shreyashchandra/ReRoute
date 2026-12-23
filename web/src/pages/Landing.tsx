import { Link } from 'react-router-dom';
import { CLIENT, PRODUCT, TAGLINE } from '../brand';
import { Footer, HeroPhone, Icon, SiteNav } from '../components/ui';

const LANG_EXAMPLES = [
  { lang: 'English', script: 'Latin', cust: 'Deliver day after tomorrow in the evening please', bot: "To confirm: we'll deliver on Thu, 24 Dec, evening (4–8pm). Is that correct?" },
  { lang: 'Hinglish', script: 'Roman Hindi', cust: 'Main ghar pe nahi tha, parso subah theek hai', bot: 'Confirm kar dein: aapka order Thu, 24 Dec ko subah (9–12) mein deliver hoga. Sahi hai?' },
  { lang: 'Hindi', script: 'Devanagari', cust: 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', bot: 'पुष्टि करें: आपका ऑर्डर ऑनलाइन भुगतान पर बदलकर हम पेमेंट लिंक भेजेंगे। ठीक है?' },
  { lang: 'Tamil', script: 'Tamil', cust: 'நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்.', bot: 'புரிந்தது. வேண்டாமென்றால், டெலிவரியை ரத்து செய்து திருப்பி அனுப்புவோம். அனுப்பலாமா?' },
];

const FEATURES = [
  { icon: Icon.globe, title: 'Speaks like your customer', body: 'English, Hinglish, Hindi and Tamil, in the script they write in. Switches mid-chat if they do.' },
  { icon: Icon.repeat, title: 'Never double-books', body: 'Fixed idempotency key per NDR, a write ledger and one final outcome per shipment. Safe even when the TMS loses responses.' },
  { icon: Icon.pin, title: 'Fixes addresses properly', body: 'Collects house number, landmark and pincode, checks serviceability with the TMS, and rejects bad pincodes before writing.' },
  { icon: Icon.shield, title: 'No false promises', body: 'Replies come from approved wording, and a guard blocks any refund, discount or free-delivery promise, even from humans.' },
  { icon: Icon.lock, title: 'PII stays home', body: 'Names, phones, house numbers and pincodes are masked before the AI sees a message. Addresses never leave your system.' },
  { icon: Icon.user, title: 'Desk stays in control', body: 'Every conversation live in one console. Take over in a click, book a re-attempt by hand, see the full shipment timeline.' },
];

export default function Landing() {
  return (
    <div className="page">
      <SiteNav />
      <main className="page-main">
        {/* ---------- hero ---------- */}
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <span className="eyebrow">
                <span className="tag">Pilot</span> NDR rescue for {CLIENT}
              </span>
              <h1>
                Turn failed deliveries into <span className="accent">delivered ones</span>.
              </h1>
              <p className="lead">
                When a cash-on-delivery parcel fails, {PRODUCT} chats with the customer in their language within minutes, fixes what went wrong,
                and writes the outcome straight into the courier system.
              </p>
              <div className="hero-ctas">
                <Link to="/try" className="btn btn-primary btn-lg">
                  Try it as a customer {Icon.arrow}
                </Link>
                <Link to="/ops" className="btn btn-lg">
                  Open the ops console
                </Link>
              </div>
              <div className="hero-proof">
                <div>
                  <b>4 languages</b>English · Hinglish · Hindi · Tamil
                </div>
                <div>
                  <b>0 double bookings</b>under injected TMS failures
                </div>
                <div>
                  <b>₹0.21</b>per rescued shipment
                </div>
              </div>
            </div>
            <HeroPhone />
          </div>
        </section>

        {/* ---------- problem ---------- */}
        <section className="section alt">
          <div className="container">
            <div className="section-head">
              <div className="kicker">The problem</div>
              <h2>Every failed COD delivery is a race against the return.</h2>
              <p>Today a 40-person desk calls customers from a spreadsheet. Most are reached after the courier has already marked the parcel for return.</p>
            </div>
            <div className="problem-grid">
              <div className="stat-card">
                <div className="big">18%</div>
                <p>of COD orders fail on the first attempt</p>
              </div>
              <div className="stat-card">
                <div className="big red">35%</div>
                <p>of those customers are reached by phone today</p>
              </div>
              <div className="stat-card">
                <div className="big">₹150–200</div>
                <p>lost by the brand on every return to origin</p>
              </div>
              <div className="stat-card">
                <div className="big red">31%</div>
                <p>RTO rate on pilot brands. Target: below 24%</p>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- how ---------- */}
        <section className="section" id="how">
          <div className="container">
            <div className="section-head">
              <div className="kicker">How it works</div>
              <h2>From failed attempt to fixed shipment, without a phone call.</h2>
            </div>
            <div className="steps">
              {[
                ['Detect', 'Polls the TMS feed for every NDR (the webhook drops events), so nothing is missed.'],
                ['Reach out', 'Messages the customer in their language with the right question for the failure reason.'],
                ['Fix', 'New slot, corrected address, pay online, or a confirmed return. Always read back before acting.'],
                ['Write back', 'Updates the TMS so the courier app shows it on the next run. Logged on the shipment timeline.'],
              ].map(([t, b], i) => (
                <div className="step" key={t}>
                  <div className="num">{i + 1}</div>
                  <h3>{t}</h3>
                  <p>{b}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- languages ---------- */}
        <section className="section alt" id="languages">
          <div className="container">
            <div className="section-head">
              <div className="kicker">Multilingual</div>
              <h2>Replies in the language and script the customer uses.</h2>
              <p>North India writes Hinglish in Roman script, older customers in UP and Bihar write Hindi in Devanagari, Tamil Nadu writes Tamil. {PRODUCT} follows them.</p>
            </div>
            <div className="langs">
              {LANG_EXAMPLES.map((l) => (
                <div className="lang-card" key={l.lang}>
                  <div className="label">
                    {l.lang} <span>{l.script}</span>
                  </div>
                  <div className="bubble-sm">{l.cust}</div>
                  <div className="bubble-sm in">{l.bot}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- features ---------- */}
        <section className="section" id="safety">
          <div className="container">
            <div className="section-head">
              <div className="kicker">Built for production</div>
              <h2>Safe with customers. Safe with the TMS.</h2>
              <p>The sandbox is slow and flaky, couriers are penalised for duplicate runs, and legal is strict about data. We designed for all three.</p>
            </div>
            <div className="features">
              {FEATURES.map((f) => (
                <div className="feature" key={f.title}>
                  <div className="icon">{f.icon}</div>
                  <h3>{f.title}</h3>
                  <p>{f.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- results ---------- */}
        <section className="section alt" id="results">
          <div className="container">
            <div className="section-head">
              <div className="kicker">Pilot eval</div>
              <h2>Measured on 300 real-style customer conversations.</h2>
              <p>Every conversation is run end to end and scored on what actually landed in the TMS, not on what the bot said.</p>
            </div>
            <div className="results">
              <div className="result">
                <div className="big">100%</div>
                <p>outcome accuracy (300/300)</p>
              </div>
              <div className="result">
                <div className="big">0</div>
                <p>double bookings with 20% errors and 30% lost responses injected</p>
              </div>
              <div className="result">
                <div className="big">99.3%</div>
                <p>replies in the customer's language</p>
              </div>
              <div className="result">
                <div className="big">₹0.21</div>
                <p>cost per rescued shipment (target under ₹10)</p>
              </div>
            </div>
            <p className="results-note">Sample conversations from the pilot pack. Hidden real-world phrasings will be harder; that is what week one of the rollout measures.</p>
          </div>
        </section>

        {/* ---------- CTA ---------- */}
        <section className="section">
          <div className="container">
            <div className="cta-band">
              <div>
                <h2>See it rescue a delivery.</h2>
                <p>Create a real NDR in the TMS sandbox and play the customer. Watch it land in the ops console.</p>
              </div>
              <Link to="/try" className="btn btn-lg">
                Start the demo {Icon.arrow}
              </Link>
            </div>
          </div>
        </section>
      </main>
      <Footer />
      <span className="sr-only">{TAGLINE}</span>
    </div>
  );
}
