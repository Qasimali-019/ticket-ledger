import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Banknote, BookOpen, HandCoins, Pause, Pencil, Play, Plus, Printer, RefreshCw, RotateCcw, Save, Search, Store, Ticket, Users, Wallet, X } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { useDialog } from '../components/ui/DialogProvider';
import { DashCard, DashHead, DashState, Notice, Segmented } from '../components/dash/DashShell';
import { StatCard } from '../components/dash/Studio';
import { PrintSheet, pkr, seatText, whenText } from '../components/boxoffice/PrintTickets';
import '../components/dash/discounts.css';
import '../components/boxoffice/boxoffice.css';

/*
 * Box office (organizers with boxoffice.manage):
 *   Agents     who sells where: quota per event, sold, cash still with them; Give a quota, change, pause, record cash
 *   Sales      every in-person sale: buyer, tickets, claimed / returned; reprint
 *   Desk       a ticket brought back: look it up by its code, return it and pay back in cash; cash refunds still to pay
 *   How it works  the four steps in plain words
 */

const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
const EMPTY = { eventId: '', userId: '', label: '', quota: 20, tierIds: [] };

export default function BoxOfficeManage() {
  const { user } = useAuth();
  const dialog = useDialog();
  const [params, setParams] = useSearchParams();
  const isAdmin = user?.role === 'SUPER_ADMIN';
  const [companyId, setCompanyId] = useState(params.get('companyId') || '');
  const [companies, setCompanies] = useState([]);
  const scope = useMemo(() => (isAdmin ? { companyId } : {}), [isAdmin, companyId]);
  const ready = !isAdmin || Boolean(companyId);

  const [tab, setTab] = useState(params.get('tab') || 'agents');
  const [data, setData] = useState(null);
  const [sales, setSales] = useState(null);
  const [salesEvent, setSalesEvent] = useState('');
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState(null); // the Give a quota dialog
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [cashFor, setCashFor] = useState(null); // the Record cash dialog: agent row
  const [cashForm, setCashForm] = useState({ amount: '', note: '' });
  const [code, setCode] = useState('');
  const [found, setFound] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [refunds, setRefunds] = useState(null);
  const [printing, setPrinting] = useState(null);
  const flash = (tone, text) => setNotice({ tone, text });

  const load = useCallback(async () => {
    if (!ready) return;
    try {
      const r = await api.get('/box-office/manage', { params: scope });
      setData(r.data.data);
    } catch (e) {
      flash('bad', errText(e));
    }
  }, [ready, scope]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (isAdmin) api.get('/companies/admin/all').then((r) => setCompanies(r.data.data?.companies || [])).catch(() => {});
  }, [isAdmin]);
  const loadSales = useCallback(() => {
    if (!ready) return;
    api.get('/box-office/manage/sales', { params: { ...scope, ...(salesEvent ? { eventId: salesEvent } : {}) } }).then((r) => setSales(r.data.data.sales)).catch((e) => flash('bad', errText(e)));
  }, [ready, scope, salesEvent]);
  const loadRefunds = useCallback(() => {
    if (!ready) return;
    api.get('/box-office/manage/cash-refunds', { params: scope }).then((r) => setRefunds(r.data.data.refunds)).catch((e) => flash('bad', errText(e)));
  }, [ready, scope]);
  useEffect(() => { if (tab === 'sales') loadSales(); }, [tab, loadSales]);
  useEffect(() => { if (tab === 'desk') loadRefunds(); }, [tab, loadRefunds]);
  const switchTab = (t) => { setTab(t); const p = new URLSearchParams(params); p.set('tab', t); setParams(p, { replace: true }); };

  // Esc closes an open dialog
  useEffect(() => {
    if (!form && !cashFor) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !saving) { setForm(null); setCashFor(null); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [form, cashFor, saving]);

  const print = (tickets, buyerName, buyerIdLast4) => {
    setPrinting({ tickets, buyerName, buyerIdLast4 });
    setTimeout(() => { window.print(); setTimeout(() => setPrinting(null), 500); }, 150);
  };

  const openNew = (agent) => {
    setFormError('');
    setForm(agent
      ? { id: agent.id, eventId: agent.event.id, userId: agent.user.id, label: agent.label, quota: agent.quota, tierIds: agent.tierIds || [], sold: agent.sold }
      : { ...EMPTY, eventId: data?.events?.[0]?.id || '', userId: data?.sellers?.[0]?.userId || '' });
  };
  const saveAgent = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError('');
    try {
      const r = await api.post('/box-office/manage/agents', { eventId: form.eventId, userId: form.userId, label: form.label, quota: Number(form.quota), tierIds: form.tierIds }, { params: scope });
      flash('good', r.data.data.created ? 'Quota given. The agent can start selling from “Sell tickets”.' : 'Quota updated.');
      setForm(null);
      load();
    } catch (err) {
      setFormError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (a) => {
    try {
      await api.patch(`/box-office/manage/agents/${a.id}`, { active: !a.active }, { params: scope });
      flash('good', a.active ? `${a.user.name} can no longer sell for ${a.event.name} (paused).` : `${a.user.name} can sell again.`);
      load();
    } catch (err) {
      flash('bad', errText(err));
    }
  };
  const saveCash = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.post(`/box-office/manage/agents/${cashFor.id}/hand-ins`, { amount: Number(cashForm.amount), note: cashForm.note || undefined }, { params: scope });
      flash('good', `Recorded ${pkr(cashForm.amount)} from ${cashFor.user.name}. Still with them: ${pkr(r.data.data.stillWithAgent)}.`);
      setCashFor(null);
      load();
    } catch (err) {
      setFormError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  const lookup = async (e) => {
    e?.preventDefault();
    setLookupError('');
    setFound(null);
    try {
      const r = await api.post('/box-office/manage/lookup', { code }, { params: scope });
      setFound(r.data.data);
    } catch (err) {
      setLookupError(errText(err));
    }
  };
  const deskRefund = async () => {
    const ok = await dialog.confirm({ tone: 'error', title: `Pay back ${pkr(found.price)} in cash?`, message: `The ticket (${found.seat.tierName}, ${seatText(found.seat)}) is cancelled: its QR stops working at the gate. Take the paper ticket back and give ${pkr(found.price)} to the buyer.`, confirmLabel: 'Return and pay back' });
    if (!ok) return;
    try {
      const r = await api.post(`/box-office/manage/claims/${found.claimId}/refund`, {}, { params: scope });
      flash('good', `Returned. Give ${pkr(r.data.data.amount)} back in cash (reference ${r.data.data.reference}).`);
      lookup();
      load();
    } catch (err) {
      flash('bad', errText(err));
    }
  };
  const markPaid = async (r) => {
    const who = r.payTo.kind === 'PAPER' ? `whoever brings the paper ticket${r.payTo.name ? ` (sold to ${r.payTo.name})` : ''}` : `${r.payTo.name} (${r.payTo.email})`;
    const ok = await dialog.confirm({ title: `Paid ${pkr(r.amount)} in cash?`, message: `Confirm you gave ${pkr(r.amount)} to ${who}${r.manualCode && r.payTo.kind === 'PAPER' ? `. Check the code under the QR: ${r.manualCode}` : ''}.`, confirmLabel: 'Yes, paid' });
    if (!ok) return;
    try {
      const res = await api.post(`/box-office/manage/cash-refunds/${r.id}/paid`, {}, { params: scope });
      flash('good', `Marked as paid (${res.data.data.reference}).`);
      loadRefunds();
      load();
    } catch (err) {
      flash('bad', errText(err));
    }
  };
  const reprint = async (s) => {
    try {
      const r = await api.post(`/box-office/sales/${s.id}/reprint`, {}, { params: scope });
      print(r.data.data.tickets, s.buyerName, r.data.data.sale?.buyerIdLast4);
      flash('good', 'Printing again with new claim codes. The old claim codes no longer work.');
      loadSales();
    } catch (err) {
      flash('bad', errText(err));
    }
  };

  if (isAdmin && !companyId) {
    return (
      <div className="space-y-6">
        <DashHead eyebrow="Organization" title="Box office" intro="Choose an organization. Your access is recorded in its activity history." />
        <DashCard title="Organization">
          <select className="tl-dash-select w-full" value={companyId} onChange={(e) => { setCompanyId(e.target.value); setParams({ companyId: e.target.value }); }}>
            <option value="">Select an organization…</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.companyName}</option>)}
          </select>
        </DashCard>
      </div>
    );
  }

  const t = data?.totals;
  const formEvent = data?.events.find((e) => e.id === form?.eventId);
  return (
    <div className="space-y-6 tl-dc">
      <DashHead
        eyebrow="Organization"
        title="Box office"
        intro="Sell tickets in person: give your outreach team a quota, they sell for cash, buyers claim their tickets into their own accounts."
        actions={<button type="button" className="tl-aov-cta" onClick={() => openNew(null)} disabled={!data}><Plus className="w-4 h-4" aria-hidden="true" /> Give a quota</button>}
        segment={<Segmented label="Box office" value={tab} onChange={switchTab} options={[
          { value: 'agents', label: 'Sales agents', icon: Users },
          { value: 'sales', label: 'Sales', icon: Ticket },
          { value: 'desk', label: 'Returns & refunds', icon: RotateCcw, count: data?.pendingRefunds || undefined },
          { value: 'how', label: 'How it works', icon: BookOpen },
        ]} />}
      />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      <div className="tl-bo-kpis">
        <StatCard icon={Ticket} tone="green" label="Tickets sold in person" value={t ? t.tickets.toLocaleString() : '…'} note="All agents" />
        <StatCard icon={Banknote} tone="amber" label="Cash collected" value={t ? pkr(t.collected) : '…'} note="By your agents" />
        <StatCard icon={Wallet} tone="blue" label="Handed in" value={t ? pkr(t.handedIn) : '…'} note="Received by you" />
        <StatCard icon={HandCoins} tone="rose" label="Still with agents" value={t ? pkr(t.withAgents) : '…'} note="To collect" />
      </div>

      {tab === 'agents' && (
        <DashCard title="Sales agents" sub="Each row is one person selling one event. Their tickets are held by your box office (never by the agent) until the buyer claims them." icon={Users}>
          {!data ? <DashState icon={RefreshCw} title="Loading…" /> : !data.agents.length ? (
            <DashState icon={Store} title="No sales agents yet">
              Press <b>Give a quota</b>. {data.sellers.length ? '' : <>First invite your team on the <Link to="/organizer/team" style={{ color: '#86efac' }}>Team page</Link> with the role <b>Sales Agent</b>.</>}
            </DashState>
          ) : (
            <div className="tl-dash-table-wrap">
              <table className="tl-dash-table">
                <thead><tr><th>Agent</th><th>Event and place</th><th>Sold</th><th>Cash with them</th><th>Status</th><th className="is-num">Actions</th></tr></thead>
                <tbody>
                  {data.agents.map((a) => (
                    <tr key={a.id}>
                      <td><div className="tl-bo-agent"><b>{a.user.name}</b><small>{a.user.email}</small></div></td>
                      <td><div className="tl-bo-agent"><b>{a.event.name}</b><small>{a.label}</small></div></td>
                      <td className="tl-bo-quota">{a.sold} of {a.quota}<span className="tl-bo-bar"><i style={{ width: `${a.quota ? (a.sold / a.quota) * 100 : 0}%` }} /></span></td>
                      <td><b style={{ color: '#fff' }}>{pkr(a.cash?.withAgent)}</b><div className="tl-dc-note">collected {pkr(a.cash?.collected)}</div></td>
                      <td>{a.active ? <span className="tl-bo-pill is-green">Selling</span> : <span className="tl-bo-pill is-amber">Paused</span>}</td>
                      <td className="is-num">
                        <div className="tl-dc-actions">
                          <button type="button" className="tl-st-btn tl-st-btn--sm" disabled={!(a.cash?.withAgent > 0)} onClick={() => { setFormError(''); setCashForm({ amount: String(a.cash.withAgent), note: '' }); setCashFor(a); }}><HandCoins className="w-3.5 h-3.5" aria-hidden="true" /> Record cash</button>
                          <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => openNew(a)}><Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Quota</button>
                          <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => toggle(a)}>{a.active ? <><Pause className="w-3.5 h-3.5" aria-hidden="true" /> Pause</> : <><Play className="w-3.5 h-3.5" aria-hidden="true" /> Resume</>}</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DashCard>
      )}

      {tab === 'sales' && (
        <DashCard title="In-person sales" sub="Claimed = the buyer moved the ticket into their own account. Reprint gives the unclaimed tickets new claim codes." icon={Ticket}
          aside={<select className="tl-dash-select" value={salesEvent} onChange={(e) => setSalesEvent(e.target.value)} aria-label="Event"><option value="">All events</option>{data?.events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>}>
          {!sales ? <DashState icon={RefreshCw} title="Loading…" /> : !sales.length ? <DashState icon={Ticket} title="No in-person sales yet" /> : (
            <div className="tl-dash-table-wrap">
              <table className="tl-dash-table">
                <thead><tr><th>When</th><th>Event</th><th>Sold by</th><th>Buyer</th><th>Tickets</th><th>Cash</th><th>Claimed</th><th className="is-num">Print</th></tr></thead>
                <tbody>
                  {sales.map((s) => (
                    <tr key={s.id}>
                      <td>{new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                      <td>{s.event?.name}</td>
                      <td><div className="tl-bo-agent"><b>{s.agent.name}</b><small>{s.agent.label}</small></div></td>
                      <td><div className="tl-bo-agent"><b>{s.buyerName}</b><small>{s.buyerPhone}{s.buyerEmail ? ` · ${s.buyerEmail}` : ''}</small></div></td>
                      <td>{s.ticketCount}<div className="tl-dc-note">{s.seats.map((x) => `${x.tierName} ${seatText(x)}`).slice(0, 2).join('; ')}{s.seats.length > 2 ? '…' : ''}</div></td>
                      <td>{pkr(s.amount)}</td>
                      <td>
                        <span className={`tl-bo-pill ${s.claimed === s.ticketCount ? 'is-green' : ''}`}>{s.claimed}/{s.ticketCount}</span>
                        {s.refunded > 0 && <span className="tl-bo-pill is-red" style={{ marginLeft: 6 }}>{s.refunded} returned</span>}
                      </td>
                      <td className="is-num"><button type="button" className="tl-st-btn tl-st-btn--sm" disabled={s.claimed + s.refunded >= s.ticketCount} onClick={() => reprint(s)}><Printer className="w-3.5 h-3.5" aria-hidden="true" /> Reprint</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DashCard>
      )}

      {tab === 'desk' && (
        <>
          <DashCard title="A buyer brings a ticket back" sub="Type the claim code (green part of the ticket) or the code under the QR." icon={Search}>
            <form className="tl-bo-lookup" onSubmit={lookup}>
              <input className="tl-dash-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="K7QM-3XWP-9RTD or TL-7K3M-9QX2" aria-label="Ticket code" autoComplete="off" />
              <button type="submit" className="tl-bo-btn is-primary" disabled={code.trim().length < 6}><Search className="w-4 h-4" aria-hidden="true" /> Find ticket</button>
            </form>
            {lookupError && <p className="tl-bo-error" role="alert">{lookupError}</p>}
            {found && (
              <div className="tl-bo-found">
                <div>
                  <h4>{found.event.name} · {found.seat.tierName}</h4>
                  <p>{seatText(found.seat)} · {pkr(found.price)} · {whenText(found.event)}</p>
                  <p>Sold to <b style={{ color: '#fff' }}>{found.sale.buyerName}</b> ({found.sale.buyerPhone}) by {found.sale.soldBy} at {found.sale.soldAt}</p>
                  <p style={{ marginTop: 8 }}>
                    {found.status === 'UNCLAIMED' && <span className="tl-bo-pill is-amber">Not claimed: paper ticket</span>}
                    {found.status === 'CLAIMED' && <span className="tl-bo-pill is-green">Claimed into the buyer's account</span>}
                    {found.status === 'REFUNDED' && <span className="tl-bo-pill is-red">Returned</span>}
                  </p>
                  {found.whyNot && <p className="tl-bo-hint">{found.whyNot}</p>}
                </div>
                {found.canRefund && <button type="button" className="tl-bo-btn is-danger" onClick={deskRefund}><RotateCcw className="w-4 h-4" aria-hidden="true" /> Return · pay back {pkr(found.price)}</button>}
              </div>
            )}
          </DashCard>

          <DashCard title="Cash refunds to pay" sub="When an event is cancelled (or a buyer opts out of a new date), tickets bought in cash are paid back here at the box office." icon={Banknote}>
            {!refunds ? <DashState icon={RefreshCw} title="Loading…" /> : !refunds.length ? <DashState icon={Banknote} title="Nothing to pay back">Cash refunds appear here if an event with box-office sales is cancelled.</DashState> : (
              <div className="tl-dash-table-wrap">
                <table className="tl-dash-table">
                  <thead><tr><th>Event</th><th>Ticket</th><th>Pay to</th><th>Amount</th><th>Status</th><th className="is-num">Action</th></tr></thead>
                  <tbody>
                    {refunds.map((r) => (
                      <tr key={r.id}>
                        <td>{r.event?.name}</td>
                        <td>{r.seat ? `${r.seat.tierName} · ${seatText(r.seat)}` : '—'}{r.manualCode && <div className="tl-dc-note">{r.manualCode}</div>}</td>
                        <td>{r.payTo.kind === 'PAPER' ? <div className="tl-bo-agent"><b>Paper ticket holder</b><small>sold to {r.payTo.name} · {r.payTo.phone}</small></div> : <div className="tl-bo-agent"><b>{r.payTo.name}</b><small>{r.payTo.email}</small></div>}</td>
                        <td>{pkr(r.amount)}</td>
                        <td>{r.status === 'SUCCEEDED' ? <span className="tl-bo-pill is-green">Paid · {r.reference}</span> : <span className="tl-bo-pill is-amber">To pay</span>}</td>
                        <td className="is-num">{r.status !== 'SUCCEEDED' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => markPaid(r)}><HandCoins className="w-3.5 h-3.5" aria-hidden="true" /> Mark paid</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </DashCard>
        </>
      )}

      {tab === 'how' && (
        <DashCard title="How the box office works" sub="Who owns a ticket at each step, and what happens to the money." icon={BookOpen}>
          <div className="tl-bo-how">
            <div><b>1</b><h4>Give a quota</h4><p>Invite your outreach team with the <b>Sales Agent</b> role (Team page), then give each person a number of tickets for one event and say where they sell.</p></div>
            <div><b>2</b><h4>Agent sells for cash</h4><p>On their phone or laptop: ticket type, buyer's name and mobile, take the cash, print. Tickets are held by your <b>box office</b>, never by the agent.</p></div>
            <div><b>3</b><h4>Buyer claims</h4><p>The paper ticket gets them in. If they claim it with the code, the ticket and its NFT move to <b>their own wallet</b>: then they own it, can resell it, and get any refund themselves.</p></div>
            <div><b>4</b><h4>Cash comes in</h4><p>Record the cash each agent hands in. Tickets brought back before they are claimed are returned here and paid back in cash.</p></div>
          </div>
          <p className="tl-bo-hint" style={{ marginTop: 16 }}>
            <b>Who owns the ticket?</b> Until it's claimed, your organization's box office holds it, and whoever has the paper can enter.
            After it's claimed, the buyer owns it. Agents can't claim or resell the tickets they sold.
          </p>
        </DashCard>
      )}

      {form && (
        <div className="tl-dash-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && setForm(null)}>
          <form onSubmit={saveAgent} className="tl-dash-dialog tl-inv-dialog tl-dc-dialog" role="dialog" aria-modal="true" aria-labelledby="tl-bo-title">
            <button type="button" className="tl-inv-close" onClick={() => setForm(null)} aria-label="Close"><X className="w-4 h-4" /></button>
            <h3 id="tl-bo-title">{form.id ? 'Change quota' : 'Give a quota'}</h3>
            <p>{form.id ? `Already sold: ${form.sold}. The quota can't go below that.` : 'Choose who sells, which event, where, and how many tickets.'}</p>
            {!data.sellers.length && !form.id ? (
              <p className="tl-bo-hint">Nobody in your organization can sell yet. Invite your outreach team on the <Link to="/organizer/team" style={{ color: '#86efac' }}>Team page</Link> with the role <b>Sales Agent</b>. When they accept, come back here.</p>
            ) : (
              <div className="tl-dc-form">
                <label className="tl-dc-field is-wide"><span>1. Event</span>
                  <select className="tl-dash-select" required disabled={Boolean(form.id)} value={form.eventId} onChange={(e) => setForm({ ...form, eventId: e.target.value, tierIds: [] })}>
                    {!data.events.length && <option value="">No events on sale</option>}
                    {data.events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name} · {whenText(ev)}</option>)}
                  </select>
                </label>
                <label className="tl-dc-field is-wide"><span>2. Who sells</span>
                  <select className="tl-dash-select" required disabled={Boolean(form.id)} value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
                    {data.sellers.map((s) => <option key={s.userId} value={s.userId}>{s.name} · {s.email}</option>)}
                  </select>
                </label>
                <label className="tl-dc-field is-wide"><span>3. Where they sell</span>
                  <input className="tl-dash-input" required minLength={2} maxLength={80} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="e.g. Bahria University, Islamabad" />
                </label>
                <label className="tl-dc-field"><span>4. How many tickets</span>
                  <input className="tl-dash-input" type="number" required min={Math.max(1, form.sold || 0)} max={5000} value={form.quota} onChange={(e) => setForm({ ...form, quota: e.target.value })} />
                </label>
                <span className="tl-dc-spacer" aria-hidden="true" />
                {formEvent && !form.id && (
                  <div className="tl-dc-field is-wide"><span>Ticket types they may sell (none ticked = all)</span>
                    <div className="tl-bo-tiers">
                      {formEvent.tiers.map((ti) => (
                        <label key={ti.id}>
                          <input type="checkbox" checked={form.tierIds.includes(ti.id)} onChange={(e) => setForm({ ...form, tierIds: e.target.checked ? [...form.tierIds, ti.id] : form.tierIds.filter((x) => x !== ti.id) })} />
                          {ti.name} · {pkr(ti.price)} <small style={{ opacity: 0.6 }}>({ti.free} free)</small>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {formError && <p className="tl-inv-error" role="alert">{formError}</p>}
            <div className="tl-dash-dialog-actions">
              <button type="button" className="tl-dash-btn" onClick={() => setForm(null)}>Cancel</button>
              <button type="submit" className="tl-dash-btn tl-dash-btn--green" disabled={saving || (!data.sellers.length && !form.id) || !form.eventId}><Save className="w-4 h-4" aria-hidden="true" /> {saving ? 'Saving…' : form.id ? 'Save quota' : 'Give quota'}</button>
            </div>
          </form>
        </div>
      )}

      {cashFor && (
        <div className="tl-dash-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && setCashFor(null)}>
          <form onSubmit={saveCash} className="tl-dash-dialog tl-inv-dialog tl-dc-dialog" role="dialog" aria-modal="true" aria-labelledby="tl-bo-cash">
            <button type="button" className="tl-inv-close" onClick={() => setCashFor(null)} aria-label="Close"><X className="w-4 h-4" /></button>
            <h3 id="tl-bo-cash">Cash from {cashFor.user.name}</h3>
            <p>{cashFor.event.name} · {cashFor.label}. They hold {pkr(cashFor.cash.withAgent)} now. Count it, then record what you received.</p>
            <div className="tl-dc-form">
              <label className="tl-dc-field"><span>Amount received (PKR)</span>
                <input className="tl-dash-input" type="number" required min={1} max={cashFor.cash.withAgent} value={cashForm.amount} onChange={(e) => setCashForm({ ...cashForm, amount: e.target.value })} autoFocus />
              </label>
              <label className="tl-dc-field"><span>Note (optional)</span>
                <input className="tl-dash-input" maxLength={200} value={cashForm.note} onChange={(e) => setCashForm({ ...cashForm, note: e.target.value })} placeholder="e.g. Day 1, counted by Ali" />
              </label>
            </div>
            {formError && <p className="tl-inv-error" role="alert">{formError}</p>}
            <div className="tl-dash-dialog-actions">
              <button type="button" className="tl-dash-btn" onClick={() => setCashFor(null)}>Cancel</button>
              <button type="submit" className="tl-dash-btn tl-dash-btn--green" disabled={saving}><HandCoins className="w-4 h-4" aria-hidden="true" /> {saving ? 'Saving…' : 'Record cash'}</button>
            </div>
          </form>
        </div>
      )}
      {printing && <PrintSheet tickets={printing.tickets} buyerName={printing.buyerName} buyerIdLast4={printing.buyerIdLast4} />}
    </div>
  );
}
