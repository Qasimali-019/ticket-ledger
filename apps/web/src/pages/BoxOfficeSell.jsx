import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Banknote, CheckCircle2, Minus, Plus, Printer, RefreshCw, Store, Ticket, Wallet } from 'lucide-react';
import api from '../utils/api';
import { DashHead, DashState, Notice } from '../components/dash/DashShell';
import { StatCard } from '../components/dash/Studio';
import { PaperTicket, PrintSheet, pkr, whenText, seatText } from '../components/boxoffice/PrintTickets';
import '../components/dash/discounts.css';
import '../components/boxoffice/boxoffice.css';

/*
 * Sell tickets (sales agents): pick a desk (one per event quota), then four steps:
 *   1 Tickets  ticket type + how many (the best free seats are chosen automatically)
 *   2 Buyer    name, mobile, email (optional: they get the claim codes by email)
 *   3 Cash     total, cash received, change to give back, "I received the cash"
 *   4 Print    the paper tickets: gate QR + claim code. Tell the buyer to claim it into their own account.
 * Below: today's cash and the desk's sales, with Reprint. The API checks the quota, seats and cash again.
 */

const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
const STEPS = [['Tickets', 'type and number'], ['Buyer', 'name and mobile'], ['Cash', 'take the money'], ['Print', 'hand them over']];
const EMPTY_BUYER = { buyerName: '', buyerPhone: '', buyerIdLast4: '', buyerEmail: '' };

export default function BoxOfficeSell() {
  const [desks, setDesks] = useState(null);
  const [deskId, setDeskId] = useState('');
  const [step, setStep] = useState(0);
  const [tierId, setTierId] = useState('');
  const [qty, setQty] = useState(1);
  const [quote, setQuote] = useState(null);
  const [buyer, setBuyer] = useState(EMPTY_BUYER);
  const [cash, setCash] = useState('');
  const [gotCash, setGotCash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null); // the finished sale (step 4) or a reprint
  const [sales, setSales] = useState(null);
  const [printing, setPrinting] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get('/box-office/desk');
      const list = r.data.data.desks;
      setDesks(list);
      setDeskId((cur) => cur || (list.length === 1 ? list[0].agentId : ''));
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
      setDesks([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const desk = useMemo(() => desks?.find((d) => d.agentId === deskId) || null, [desks, deskId]);
  const tier = desk?.tiers.find((t) => t.id === tierId) || null;
  const maxQty = tier ? Math.max(0, Math.min(10, desk.left, tier.free)) : 0;

  const loadSales = useCallback(() => {
    if (!deskId) return;
    api.get(`/box-office/desk/${deskId}/sales`).then((r) => setSales(r.data.data.sales)).catch(() => setSales([]));
  }, [deskId]);
  useEffect(() => { setSales(null); loadSales(); }, [loadSales]);

  // Price from the server for the chosen tickets
  useEffect(() => {
    setQuote(null);
    if (!desk || !tier || qty < 1 || qty > maxQty) return undefined;
    let alive = true;
    api.post('/box-office/desk/quote', { agentId: desk.agentId, tierId: tier.id, quantity: qty })
      .then((r) => alive && setQuote(r.data.data))
      .catch((e) => alive && setError(errText(e)));
    return () => { alive = false; };
  }, [desk, tier, qty, maxQty]);

  const reset = () => {
    setStep(0); setTierId(''); setQty(1); setBuyer(EMPTY_BUYER); setCash(''); setGotCash(false); setError(''); setResult(null);
  };
  const chooseDesk = (id) => { setDeskId(id); reset(); };

  const print = (tickets, buyerName, buyerIdLast4) => {
    setPrinting({ tickets, buyerName, buyerIdLast4 });
    // Let the sheet render, then print; it is removed after the dialog closes
    setTimeout(() => { window.print(); setTimeout(() => setPrinting(null), 500); }, 150);
  };

  const sell = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.post('/box-office/desk/sell', { agentId: desk.agentId, tierId: tier.id, quantity: qty, ...buyer, cashReceived: cash === '' ? null : Number(cash) });
      setResult(r.data.data);
      setStep(3);
      load();
      loadSales();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const reprint = async (sale) => {
    try {
      const r = await api.post(`/box-office/sales/${sale.id}/reprint`);
      print(r.data.data.tickets, sale.buyerName, r.data.data.sale?.buyerIdLast4 || sale.buyerIdLast4);
      setNotice({ tone: 'good', text: `Printing again with new claim codes. The old printout's claim codes no longer work.` });
      loadSales();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    }
  };

  const total = quote?.total ?? 0;
  const cashNum = cash === '' ? total : Number(cash);
  const change = Math.max(0, cashNum - total);
  const phoneOk = buyer.buyerPhone.replace(/\D/g, '').length >= 10;
  const nameOk = buyer.buyerName.trim().length >= 2;
  // Printed on the ticket: gate staff compare the name and these digits with the buyer's CNIC
  const cnicOk = /^\d{4}$/.test(buyer.buyerIdLast4);
  const emailOk = !buyer.buyerEmail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.buyerEmail.trim());
  const roundUps = total ? [...new Set([500, 1000, 5000].map((m) => Math.ceil(total / m) * m))].filter((v) => v > total) : [];

  return (
    <div className="space-y-6 tl-dc">
      <DashHead
        eyebrow="Box office"
        title="Sell tickets"
        intro="Sell tickets in person for cash. Four short steps: tickets, buyer, cash, print."
        actions={<button type="button" className="tl-aov-cta" onClick={() => { load(); loadSales(); }}><RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh</button>}
      />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      {!desks ? <DashState icon={RefreshCw} title="Loading your selling desks…" /> : !desks.length ? (
        <DashState icon={Store} title="No tickets to sell yet">
          Your organizer hasn't given you a ticket quota. Once they do, the event appears here and you can start selling.
        </DashState>
      ) : (
        <>
          {desks.length > 1 && (
            <div className="tl-bo-panel">
              <h2>Which event are you selling?</h2>
              <p className="tl-bo-lead">You have a quota for {desks.length} events. Pick one.</p>
              <div className="tl-bo-desks">
                {desks.map((d) => (
                  <button key={d.agentId} type="button" className="tl-bo-choice" aria-pressed={d.agentId === deskId} onClick={() => chooseDesk(d.agentId)}>
                    <b>{d.event.name}</b>
                    <small>{whenText(d.event)}</small>
                    <small>{d.label}</small>
                    <small>{d.left} of {d.quota} tickets left to sell</small>
                    <span className="tl-bo-bar"><i style={{ width: `${d.quota ? (d.sold / d.quota) * 100 : 0}%` }} /></span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {desk && (
            <>
              <div className="tl-bo-kpis">
                <StatCard icon={Ticket} tone="green" label="Left to sell" value={`${desk.left} / ${desk.quota}`} note={desk.event.name} />
                <StatCard icon={Banknote} tone="amber" label="Cash collected" value={pkr(desk.cash?.collected)} note={`${desk.cash?.sales || 0} sales`} />
                <StatCard icon={Wallet} tone="blue" label="Handed in" value={pkr(desk.cash?.handedIn)} note="Given to the organizer" />
                <StatCard icon={Store} tone="rose" label="With you now" value={pkr(desk.cash?.withAgent)} note="Hand this in" />
              </div>

              {!desk.onSale ? (
                <Notice tone="bad">Sales are closed for {desk.event.name}: {desk.closedReason}</Notice>
              ) : desk.left === 0 && step < 3 ? (
                <Notice tone="bad">Your quota for {desk.event.name} is used up. Ask your organizer for more tickets.</Notice>
              ) : (
                <section className="tl-bo-panel" aria-label="New sale">
                  <ol className="tl-bo-steps">
                    {STEPS.map(([name, sub], i) => <li key={name} className={i === step ? 'is-on' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined}><span>{name}<small>{sub}</small></span></li>)}
                  </ol>

                  {step === 0 && (
                    <>
                      <h2>Which tickets?</h2>
                      <p className="tl-bo-lead">{desk.event.name} · {whenText(desk.event)} · {desk.label}. The best free seats are picked for you.</p>
                      <div className="tl-bo-choices">
                        {desk.tiers.map((t) => (
                          <button key={t.id} type="button" className="tl-bo-choice" aria-pressed={t.id === tierId} disabled={!t.free} onClick={() => { setTierId(t.id); setQty(1); setError(''); }}>
                            <b>{t.name}</b>
                            <span className="tl-bo-price">{pkr(t.price)}</span>
                            <small>{t.free ? `${t.free} left` : 'Sold out'}</small>
                          </button>
                        ))}
                      </div>
                      {tier && (
                        <div className="tl-bo-qty">
                          <span className="tl-bo-qty-ctl" role="group" aria-label="Number of tickets">
                            <button type="button" onClick={() => setQty((q) => Math.max(1, q - 1))} disabled={qty <= 1} aria-label="One fewer"><Minus className="w-5 h-5 mx-auto" /></button>
                            <output aria-live="polite">{qty}</output>
                            <button type="button" onClick={() => setQty((q) => Math.min(maxQty, q + 1))} disabled={qty >= maxQty} aria-label="One more"><Plus className="w-5 h-5 mx-auto" /></button>
                          </span>
                          <span className="tl-bo-qty-note">Up to {maxQty} in this sale{quote ? <> · total <b style={{ color: '#fff' }}>{pkr(quote.total)}</b></> : ''}</span>
                        </div>
                      )}
                      {error && <p className="tl-bo-error" role="alert">{error}</p>}
                      <div className="tl-bo-nav">
                        <span />
                        <button type="button" className="tl-bo-btn is-primary" disabled={!quote} onClick={() => { setError(''); setStep(1); }}>Next: buyer details</button>
                      </div>
                    </>
                  )}

                  {step === 1 && (
                    <>
                      <h2>Who is buying?</h2>
                      <p className="tl-bo-lead">The mobile number lets the organizer find the sale if the paper ticket gets lost. With an email address, the buyer also gets their claim codes by email.</p>
                      <form className="tl-bo-form" onSubmit={(e) => { e.preventDefault(); if (nameOk && phoneOk && cnicOk && emailOk) setStep(2); }}>
                        <label><span>Full name</span>
                          <input className="tl-dash-input" autoFocus required maxLength={80} value={buyer.buyerName} onChange={(e) => setBuyer({ ...buyer, buyerName: e.target.value })} placeholder="e.g. Sara Khan" autoComplete="off" />
                        </label>
                        <label><span>Mobile number</span>
                          <input className="tl-dash-input" required inputMode="tel" maxLength={20} value={buyer.buyerPhone} onChange={(e) => setBuyer({ ...buyer, buyerPhone: e.target.value })} placeholder="0300 1234567" autoComplete="off" />
                        </label>
                        <label><span>CNIC (last 4 digits)</span>
                          <input className="tl-dash-input" required inputMode="numeric" maxLength={4} value={buyer.buyerIdLast4} onChange={(e) => setBuyer({ ...buyer, buyerIdLast4: e.target.value.replace(/\D/g, '').slice(0, 4) })} placeholder="e.g. 4521" autoComplete="off" />
                          <em>Printed on the ticket. Staff check it against the buyer’s CNIC at the gate.</em>
                        </label>
                        <label className="is-wide"><span>Email (optional)</span>
                          <input className="tl-dash-input" type="email" maxLength={120} value={buyer.buyerEmail} onChange={(e) => setBuyer({ ...buyer, buyerEmail: e.target.value })} placeholder="name@example.com" autoComplete="off" />
                          {!emailOk && <em style={{ color: '#fecdd3' }}>That email doesn't look right. Fix it or leave it empty.</em>}
                        </label>
                        <div className="tl-bo-nav is-wide">
                          <button type="button" className="tl-bo-btn" onClick={() => setStep(0)}>Back</button>
                          <button type="submit" className="tl-bo-btn is-primary" disabled={!nameOk || !phoneOk || !cnicOk || !emailOk}>Next: take the cash</button>
                        </div>
                      </form>
                    </>
                  )}

                  {step === 2 && quote && (
                    <>
                      <h2>Take the cash</h2>
                      <p className="tl-bo-lead">Check the details with the buyer, take the money, then confirm.</p>
                      <dl className="tl-bo-sum">
                        <div><dt>Event</dt><dd>{desk.event.name}</dd></div>
                        <div><dt>Tickets</dt><dd>{qty} × {tier.name} ({pkr(tier.price)})</dd></div>
                        <div><dt>Buyer</dt><dd>{buyer.buyerName} · {buyer.buyerPhone} · CNIC ••••{buyer.buyerIdLast4}</dd></div>
                        {quote.groupDiscount > 0 && <div><dt>Group discount</dt><dd>− {pkr(quote.groupDiscount)}</dd></div>}
                        {quote.serviceFee > 0 && <div><dt>Service fee</dt><dd>{pkr(quote.serviceFee)}</dd></div>}
                        {quote.tax > 0 && <div><dt>{quote.taxLabel} ({quote.taxPercent}%)</dt><dd>{pkr(quote.tax)}</dd></div>}
                      </dl>
                      <div className="tl-bo-total"><span>Total to collect</span><b>{pkr(total)}</b></div>
                      <div className="tl-bo-form" style={{ marginTop: 16 }}>
                        <label className="is-wide"><span>Cash received from the buyer</span>
                          <input className="tl-dash-input" type="number" inputMode="numeric" min={total} step="1" value={cash} onChange={(e) => setCash(e.target.value)} placeholder={String(total)} />
                          <em>Leave empty if they paid the exact amount.</em>
                        </label>
                      </div>
                      <div className="tl-bo-quick">
                        <button type="button" onClick={() => setCash('')}>Exact amount</button>
                        {roundUps.map((v) => <button key={v} type="button" onClick={() => setCash(String(v))}>{pkr(v)}</button>)}
                      </div>
                      {cash !== '' && cashNum < total && <p className="tl-bo-error" role="alert">That's less than the total ({pkr(total)}).</p>}
                      {change > 0 && <div className="tl-bo-change"><span>Give back as change</span><b>{pkr(change)}</b></div>}
                      <label className="tl-bo-check">
                        <input type="checkbox" checked={gotCash} onChange={(e) => setGotCash(e.target.checked)} />
                        <span>I have received {pkr(total)} in cash{change > 0 ? ` and given back ${pkr(change)}` : ''}.</span>
                      </label>
                      {error && <p className="tl-bo-error" role="alert">{error}</p>}
                      <div className="tl-bo-nav">
                        <button type="button" className="tl-bo-btn" onClick={() => setStep(1)} disabled={busy}>Back</button>
                        <button type="button" className="tl-bo-btn is-primary" disabled={!gotCash || busy || cashNum < total} onClick={sell}>
                          <Banknote className="w-5 h-5" aria-hidden="true" /> {busy ? 'Selling…' : `Confirm sale · ${pkr(total)}`}
                        </button>
                      </div>
                    </>
                  )}

                  {step === 3 && result && (
                    <>
                      <div className="tl-bo-done">
                        <span className="tl-bo-done-icon"><CheckCircle2 className="w-9 h-9" aria-hidden="true" /></span>
                        <h2>Sold! {result.tickets.length} ticket{result.tickets.length === 1 ? '' : 's'} for {result.sale.buyerName}</h2>
                        <p className="tl-bo-lead" style={{ margin: '4px 0 0' }}>{pkr(result.sale.amount)} in cash{result.sale.change > 0 ? ` · change given ${pkr(result.sale.change)}` : ''} · invoice {result.sale.invoiceNumber}</p>
                        <div className="tl-bo-nav" style={{ justifyContent: 'center' }}>
                          <button type="button" className="tl-bo-btn is-primary" onClick={() => print(result.tickets, result.sale.buyerName, result.sale.buyerIdLast4)}><Printer className="w-5 h-5" aria-hidden="true" /> Print tickets</button>
                          <button type="button" className="tl-bo-btn" onClick={reset}><Plus className="w-5 h-5" aria-hidden="true" /> New sale</button>
                        </div>
                        <p className="tl-bo-say">
                          “This paper is your ticket: the big QR gets you in. To keep it safe, scan the green code at the bottom (or type the code on
                          the TicketLedger website) and claim it into your own account. After that, use the QR in your app. You can also resell it there.”
                        </p>
                      </div>
                      <div className="tl-bo-previews">
                        {result.tickets.map((t) => <PaperTicket key={t.ticketId} t={t} buyerName={result.sale.buyerName} buyerIdLast4={result.sale.buyerIdLast4} />)}
                      </div>
                    </>
                  )}
                </section>
              )}

              <section className="tl-bo-panel" aria-label="Your sales">
                <h2>Your sales for this event</h2>
                <p className="tl-bo-lead">Lost or damaged printout? Press Reprint. The tickets print again with new claim codes, and the old claim codes stop working.</p>
                {!sales ? <DashState icon={RefreshCw} title="Loading…" /> : !sales.length ? <DashState icon={Ticket} title="No sales yet">Your sales appear here.</DashState> : (
                  <div className="tl-dash-table-wrap">
                    <table className="tl-dash-table">
                      <thead><tr><th>When</th><th>Buyer</th><th>Tickets</th><th>Cash</th><th>Claimed</th><th className="is-num">Print</th></tr></thead>
                      <tbody>
                        {sales.map((s) => (
                          <tr key={s.id}>
                            <td>{new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                            <td><div className="tl-bo-agent"><b>{s.buyerName}</b><small>{s.buyerPhone}</small></div></td>
                            <td>{s.ticketCount} · {s.seats.map((x) => `${x.tierName} ${seatText(x)}`).slice(0, 2).join('; ')}{s.seats.length > 2 ? '…' : ''}</td>
                            <td>{pkr(s.amount)}</td>
                            <td>
                              <span className={`tl-bo-pill ${s.claimed === s.ticketCount ? 'is-green' : ''}`}>{s.claimed}/{s.ticketCount} claimed</span>
                              {s.refunded > 0 && <span className="tl-bo-pill is-red" style={{ marginLeft: 6 }}>{s.refunded} returned</span>}
                            </td>
                            <td className="is-num">
                              <button type="button" className="tl-bo-btn is-sm" disabled={s.claimed + s.refunded >= s.ticketCount} onClick={() => reprint(s)}><Printer className="w-4 h-4" aria-hidden="true" /> Reprint</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
      {printing && <PrintSheet tickets={printing.tickets} buyerName={printing.buyerName} buyerIdLast4={printing.buyerIdLast4} />}
    </div>
  );
}
