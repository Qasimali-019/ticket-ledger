import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, KeyRound, Ticket, Wallet } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { seatText, whenText, pkr } from '../components/boxoffice/PrintTickets';
import './legal.css';
import './info.css';
import '../components/boxoffice/boxoffice.css';

/*
 * Claim a ticket bought in person (/claim, /claim/:code). Three steps:
 *   1 Enter the code printed on the paper ticket (a link from the ticket's QR fills it in)
 *   2 See the ticket, sign in or create an account
 *   3 Claim: the ticket and its NFT move into this account's wallet; the paper QR stops working
 */
const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const pretty = (s) => clean(s).replace(/(.{4})(?=.)/g, '$1-');

export default function ClaimTicket() {
  const { code: fromUrl } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const [code, setCode] = useState(pretty(fromUrl));
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const look = async (value = code) => {
    setError('');
    setTicket(null);
    if (clean(value).length !== 12) { setError('The claim code has 12 letters and numbers, like K7QM-3XWP-9RTD.'); return; }
    setBusy(true);
    try {
      const r = await api.get(`/box-office/claim/${clean(value)}`);
      setTicket(r.data.data);
      if (clean(fromUrl) !== clean(value)) navigate(`/claim/${pretty(value)}`, { replace: true });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    document.title = 'Claim your ticket · TicketLedger';
    if (clean(fromUrl).length === 12) look(fromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromUrl]);

  const claim = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post(`/box-office/claim/${clean(code)}`);
      setDone(true);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const step = done ? 2 : ticket ? 1 : 0;
  const here = `/claim/${pretty(code)}`;
  return (
    <main className="tl-legal tl-info">
      <header className="tl-legal-head tl-info-head">
        <p className="tl-legal-eyebrow">Bought your ticket in person?</p>
        <h1>Claim your ticket</h1>
        <p className="tl-legal-intro">Move it into your own TicketLedger account: it's then safely yours, in your wallet, and you can transfer or resell it.</p>
      </header>
      <section className="tl-info-formcard" style={{ marginTop: 32, maxWidth: 600 }}>
        <ol className="tl-claim-steps">
          {['1 · Enter code', '2 · Check ticket', '3 · In your wallet'].map((s, i) => <li key={s} className={i === step ? 'is-on' : i < step ? 'is-done' : ''}>{s}</li>)}
        </ol>

        {step === 0 && (
          <form onSubmit={(e) => { e.preventDefault(); look(); }} style={{ display: 'grid', gap: 14 }}>
            <label htmlFor="claim-code" style={{ fontWeight: 700 }}><KeyRound className="w-4 h-4 inline -mt-1" aria-hidden="true" /> The claim code on your paper ticket</label>
            <input id="claim-code" className="tl-claim-code" value={code} onChange={(e) => setCode(pretty(e.target.value))} placeholder="XXXX-XXXX-XXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus />
            <p style={{ margin: 0, color: '#5b6b61', fontSize: 14 }}>It's in the green part at the bottom of the ticket. Scanning the small QR next to it opens this page with the code filled in.</p>
            <button type="submit" className="tl-info-btn is-primary" disabled={busy || clean(code).length !== 12}>{busy ? 'Checking…' : 'Find my ticket'}</button>
          </form>
        )}

        {step === 1 && ticket && (
          <div style={{ display: 'grid', gap: 14 }}>
            <div className="tl-claim-ticket">
              <h2><Ticket className="w-5 h-5 inline -mt-1" aria-hidden="true" /> {ticket.event?.name}</h2>
              <p><b>{ticket.seat.tierName}</b> · {seatText(ticket.seat)}</p>
              <p>{whenText(ticket.event)} · {[ticket.event?.venue, ticket.event?.city].filter(Boolean).join(', ')}</p>
              <p style={{ color: '#5b6b61', fontSize: 14 }}>{pkr(ticket.price)} · bought at {ticket.soldAt}</p>
            </div>
            {ticket.status === 'CLAIMED' && <p className="tl-info-error">This ticket was already claimed into an account.</p>}
            {ticket.status === 'REFUNDED' && <p className="tl-info-error">This ticket was returned and paid back.</p>}
            {ticket.eventCancelled && <p className="tl-info-error">This event was cancelled. Take your ticket to the organizer's box office for your money back.</p>}
            {ticket.status === 'UNCLAIMED' && !ticket.eventCancelled && (
              <>
                <p className="tl-claim-note">After you claim, use the QR in your TicketLedger wallet. <b>The QR on the paper stops working</b>, so nobody can copy it.</p>
                {!isAuthenticated ? (
                  <>
                    <p style={{ margin: 0 }}>Sign in, or create a free account, to claim it.</p>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <Link to="/login" state={{ from: here }} className="tl-info-btn is-primary">Sign in</Link>
                      <Link to="/signup" state={{ from: here }} className="tl-info-btn">Create an account</Link>
                    </div>
                  </>
                ) : (
                  <button type="button" className="tl-info-btn is-primary" onClick={claim} disabled={busy}>
                    <Wallet className="w-4 h-4" aria-hidden="true" /> {busy ? 'Claiming…' : `Claim into ${user.name}'s wallet`}
                  </button>
                )}
              </>
            )}
            <button type="button" className="tl-info-btn" onClick={() => { setTicket(null); setError(''); }}>Use another code</button>
          </div>
        )}

        {step === 2 && (
          <div style={{ display: 'grid', gap: 14, textAlign: 'center', justifyItems: 'center' }}>
            <CheckCircle2 className="w-14 h-14" style={{ color: '#16a34a' }} aria-hidden="true" />
            <h2 style={{ margin: 0 }}>It's yours</h2>
            <p style={{ margin: 0 }}>Your ticket for <b>{ticket?.event?.name}</b> is in your wallet. Show the QR there at the gate.</p>
            <Link to="/wallet" className="tl-info-btn is-primary">Open my wallet</Link>
          </div>
        )}

        {error && <p className="tl-info-error" role="alert" style={{ marginTop: 14 }}>{error}</p>}
      </section>
    </main>
  );
}
