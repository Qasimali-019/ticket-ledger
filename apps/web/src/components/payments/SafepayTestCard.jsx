import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import './safepayTestCard.css';

// From Safepay's "Dummy card information" (safepay.helpscoutdocs.com/article/41-dummy-card-information)
const CARD = '5200 0000 0000 1096';

/**
 * The card to pay with while Safepay runs in sandbox, so nobody types a real one. `methods` comes from
 * usePaymentMethods(); shows nothing in production mode.
 */
export default function SafepayTestCard({ methods }) {
  const [copied, setCopied] = useState(false);
  if (!methods?.SAFEPAY?.available || !methods.SAFEPAY.test) return null;
  const copy = () => {
    navigator.clipboard?.writeText(CARD.replace(/ /g, '')).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };
  return (
    <div className="tl-testcard" role="note">
      <p><strong>Test payment: no real money.</strong> Please don’t enter your own card. Use this one:</p>
      <p className="tl-testcard-number">
        <span>{CARD}</span>
        <button type="button" onClick={copy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}</button>
      </p>
      <p>Expiry <strong>03/28</strong> · CVC <strong>111</strong> · any name</p>
    </div>
  );
}
