import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, ExternalLink, Search, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import BookingShell from '../components/booking/BookingShell';

const API_BASE = `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api`;

/*
 * Public NFT verification (no sign-in). Everything under "On the blockchain" is read by the API straight from the
 * TicketLedgerNFT contract and its event logs; TicketLedger's own record is shown separately, only for comparison.
 * No names or e-mails: owners are custodial wallet addresses.
 */
const short = (a) => (a ? `${a.slice(0, 10)}…${a.slice(-8)}` : '—');
const pkr = (n) => `PKR ${Number(n).toLocaleString()}`;
const EVENT_LABEL = { TicketMinted: 'Minted', TicketTransferred: 'Transferred', TicketInvalidated: 'Invalidated', TicketUsed: 'Used at the gate' };

function Row({ label, children, mono }) {
  return (
    <div className="tl-vt-row">
      <dt>{label}</dt>
      <dd className={mono ? 'is-mono' : undefined}>{children}</dd>
    </div>
  );
}

export default function VerifyTicket() {
  const { tokenId: param } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(param || '');
  const [state, setState] = useState(param ? { loading: true } : null);

  useEffect(() => {
    if (!param) return undefined;
    let alive = true;
    setState({ loading: true });
    const isToken = /^\d+$/.test(param);
    fetch(`${API_BASE}/verify/${isToken ? 'nft' : 'ticket'}/${encodeURIComponent(param)}`)
      .then((r) => r.json())
      .then((j) => alive && setState(j.success ? { data: j.data } : { error: j.message || 'Verification failed.' }))
      .catch(() => alive && setState({ error: 'Could not reach TicketLedger.' }));
    return () => { alive = false; };
  }, [param]);

  const submit = (e) => {
    e.preventDefault();
    const v = input.trim().replace(/^#/, '');
    if (v) navigate(`/verify-ticket/${encodeURIComponent(v)}`);
  };

  const d = state?.data;
  const oc = d?.onChain;
  const verdict = !d ? null : !d.exists ? 'missing' : oc.isInvalidated ? 'invalid' : oc.isUsed ? 'used' : 'valid';

  return (
    <BookingShell dark>
      <header className="tl-bk-head tl-bk-rise">
        <div>
          <p className="tl-bk-kicker">Public verification · no sign-in needed</p>
          <h1 className="tl-bk-title">Verify a TicketLedger NFT</h1>
        </div>
      </header>

      <section className="tl-bk-panel tl-vt">
        <form onSubmit={submit} className="tl-vt-search">
          <label htmlFor="vt-q" className="sr-only">Token ID or ticket reference</label>
          <input id="vt-q" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Token ID (e.g. 42) or ticket reference (TL-1A2B3C)" autoComplete="off" />
          <button type="submit" className="tl-btn tl-btn--green"><Search className="w-4 h-4" aria-hidden="true" /> Verify</button>
        </form>

        {state?.loading && <p className="tl-bk-muted" role="status">Reading the blockchain…</p>}
        {state?.error && <p className="tl-vt-alert" role="alert"><XCircle className="w-4 h-4" aria-hidden="true" /> {state.error}</p>}

        {d && !d.exists && (
          <p className="tl-vt-alert" role="status"><ShieldAlert className="w-4 h-4" aria-hidden="true" /> {d.reason || `Token #${d.tokenId} does not exist on the ${d.network} contract.`}</p>
        )}

        {d?.exists && (
          <>
            <p className={`tl-vt-verdict is-${verdict}`} role="status">
              {verdict === 'valid' ? <CheckCircle2 aria-hidden="true" /> : verdict === 'used' ? <ShieldCheck aria-hidden="true" /> : <XCircle aria-hidden="true" />}
              {verdict === 'valid' && `Genuine ticket NFT #${d.tokenId}: valid, not yet used`}
              {verdict === 'used' && `Genuine ticket NFT #${d.tokenId}: already used at the gate`}
              {verdict === 'invalid' && `Ticket NFT #${d.tokenId} has been INVALIDATED (refunded or cancelled)`}
            </p>

            <h2 className="tl-vt-h">On the blockchain <small>read from the contract at {new Date(d.checkedAt).toLocaleString()}</small></h2>
            <dl className="tl-vt-list">
              <Row label="Network">{d.network}{d.testnet ? ' (test network: no real money)' : ''}</Row>
              <Row label="Contract" mono>{d.contractAddress}</Row>
              <Row label="Current owner" mono>{oc.currentOwner}</Row>
              <Row label="Face value">{pkr(oc.originalPricePkr)}</Row>
              <Row label="Resale cap (enforced by the contract)">{pkr(oc.resaleCapPkr)}</Row>
              <Row label="Transfers">{oc.transferCount}</Row>
              <Row label="Minted">{new Date(oc.mintedAt).toLocaleString()}</Row>
              {oc.metadata?.name && <Row label="Ticket">{oc.metadata.name}</Row>}
              <Row label="Fingerprint" mono>{short(oc.fingerprint)}</Row>
              {d.explorer && (
                <Row label="Check yourself">
                  <a href={d.explorer.token} target="_blank" rel="noopener noreferrer" className="tl-dm-link">Block explorer <ExternalLink className="w-3 h-3 inline" aria-hidden="true" /></a>
                </Row>
              )}
            </dl>

            {Array.isArray(oc.history) && (
              <>
                <h2 className="tl-vt-h">Ownership history <small>contract event log</small></h2>
                <ol className="tl-vt-history">
                  {oc.history.map((h) => (
                    <li key={`${h.txHash}-${h.event}`}>
                      <b>{EVENT_LABEL[h.event] || h.event}</b>
                      {h.event === 'TicketMinted' && <> to <span className="is-mono">{short(h.to)}</span></>}
                      {h.event === 'TicketTransferred' && <> <span className="is-mono">{short(h.from)}</span> → <span className="is-mono">{short(h.to)}</span>{h.resale ? ` · resale at ${pkr(h.pricePkr)}` : ' · transfer'}</>}
                      {h.event === 'TicketInvalidated' && h.reason && <> · {h.reason}</>}
                      <span className="tl-vt-tx is-mono">block {h.block} · {short(h.txHash)}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
            {oc.history?.error && <p className="tl-bk-muted">{oc.history.error}</p>}

            {d.ticketLedgerRecord && (
              <>
                <h2 className="tl-vt-h">TicketLedger’s record <small>for comparison only</small></h2>
                <dl className="tl-vt-list">
                  <Row label="Ticket reference" mono>{d.ticketLedgerRecord.ticketRef}</Row>
                  <Row label="Event">{d.ticketLedgerRecord.event}</Row>
                  <Row label="Ticket status">{d.ticketLedgerRecord.status}</Row>
                  <Row label="Owner matches the chain">{d.ticketLedgerRecord.ownerWalletMatchesChain ? 'Yes' : 'No'}</Row>
                  <Row label="Invalidation matches the chain">{d.ticketLedgerRecord.invalidatedMatchesChain ? 'Yes' : 'No'}</Row>
                </dl>
              </>
            )}
          </>
        )}

        <p className="tl-bk-muted tl-vt-foot">
          Gate entry is decided by TicketLedger’s database and the Ed25519-signed QR; the blockchain is the independent
          record of ownership and transfer rules. <Link to="/" className="tl-dm-link">TicketLedger home</Link>
        </p>
      </section>
    </BookingShell>
  );
}
