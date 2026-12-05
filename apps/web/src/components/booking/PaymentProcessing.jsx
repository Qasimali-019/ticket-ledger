import React from 'react';
import { Check, ShieldCheck } from 'lucide-react';

/** The three payment stages shown while a payment is processed (checkout and the Safepay return page). */
export const PROC_STEPS = ['Payment', 'Verify with gateway', 'Issue tickets & QR codes'];

/**
 * "Processing payment" overlay: a ring, a progress bar and the stages coloured in one by one.
 * stage: 0 paying · 1 verifying · 2 issuing · 3 all confirmed. `title` / `text` replace the default wording;
 * `steps` the stage labels (e.g. naming the gateway).
 */
export default function PaymentProcessing({ stage, title, text, steps = PROC_STEPS }) {
  const done = stage >= steps.length;
  return (
    <div className="tl-co-processing" role="status" aria-live="polite">
      <div className={`tl-co-processing-card${done ? ' is-done' : ''}`}>
        <span className="tl-co-processing-ring" aria-hidden="true">{done ? <Check className="w-8 h-8" strokeWidth={3} /> : <ShieldCheck className="w-7 h-7" />}</span>
        <h2>{title || (done ? 'Payment confirmed' : 'Processing payment')}</h2>
        <p>{text || (done ? 'Your tickets are ready.' : 'Please keep this page open.')}</p>
        <div className="tl-co-processing-bar" aria-hidden="true"><span style={{ width: `${(Math.min(stage, steps.length) / steps.length) * 100}%` }} /></div>
        <ol className="tl-co-processing-steps">
          {steps.map((label, i) => {
            const state = i < stage ? 'is-done' : i === stage ? 'is-active' : '';
            return (
              <li key={label} className={state}>
                <span className="tl-co-processing-dot" aria-hidden="true">{i < stage ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : i + 1}</span>
                <span className="tl-co-processing-label">{label}</span>
                <span className="tl-co-processing-state">{i < stage ? 'Confirmed' : i === stage ? 'In progress…' : 'Waiting'}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
