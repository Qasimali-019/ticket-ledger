import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import './legal.css';
import './info.css';
import './dark-pages.css';
import './faq.css';
import LogoFlight from '../components/about/LogoFlight';
import { RESALE_FAQS, RESALE_STEPS } from '../components/resale/resaleContent';

/** FAQs (/faq), in the About page's style: how fan resale works, then its rules as questions. */
export default function Faq() {
  const logoAnchorRef = useRef(null);
  const [open, setOpen] = useState(0);
  useEffect(() => {
    const previous = document.title;
    document.title = 'FAQs · TicketLedger';
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <main className="tl-legal tl-info tl-page--dark tl-about">
      <div ref={logoAnchorRef} className="tl-about-logo-anchor" aria-hidden="true" />
      <LogoFlight anchorRef={logoAnchorRef} />
      <header className="tl-legal-head tl-info-head">
        <p className="tl-legal-eyebrow">FAQs</p>
        <h1>Your questions. <span className="is-accent">Answered.</span></h1>
        <p className="tl-legal-intro">How fan resale works on TicketLedger: list it fairly, buy it safely, and walk in with a new QR.</p>
      </header>

      <section className="tl-info-section" aria-labelledby="faq-how">
        <h2 id="faq-how" className="tl-info-h2"><span>01</span>How resale works</h2>
        <ol className="tl-info-steps tl-faq-steps">
          {RESALE_STEPS.map((step, i) => (
            <li key={step.title}>
              <span aria-hidden="true">{i + 1}</span>
              <h3>{step.title}</h3>
              <p>{step.copy}</p>
              {step.link && <Link to={step.link.to}>{step.link.label}</Link>}
            </li>
          ))}
        </ol>
      </section>

      <section className="tl-info-section" aria-labelledby="faq-resale">
        <h2 id="faq-resale" className="tl-info-h2"><span>02</span>Resale rules</h2>
        <div className="tl-faq-list">
          {RESALE_FAQS.map((item, i) => {
            const isOpen = open === i;
            return (
              <div key={item.q} className={`tl-faq-item${isOpen ? ' is-open' : ''}`}>
                <h3>
                  <button type="button" id={`faq-q${i}`} aria-expanded={isOpen} aria-controls={`faq-a${i}`} onClick={() => setOpen(isOpen ? -1 : i)}>
                    {item.q}
                    <Plus aria-hidden="true" />
                  </button>
                </h3>
                <div id={`faq-a${i}`} role="region" aria-labelledby={`faq-q${i}`} className="tl-faq-answer" inert={isOpen ? undefined : ''}>
                  <div><p>{item.a}</p></div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="tl-info-cta" aria-label="More help">
        <h2>Still have a question?</h2>
        <div>
          <Link to="/contact" className="tl-info-btn is-primary">Contact us</Link>
          <Link to="/resale" className="tl-info-btn">Go to Fan Resale</Link>
        </div>
      </section>
    </main>
  );
}
