import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Circle, LayoutTemplate, Minus, MousePointerClick, Plus, Sparkles, Square, Table2, Users, Wand2, X } from 'lucide-react';
import { LIMITS, fitRows } from '@venue-core';
import VenueMap from '../VenueMap';
import { formatPkr, generated } from '../venueTheme';

/** − [ n ] + : a number you can nudge, hold down to run, or type. */
function Stepper({ label, value, min = 0, max = 9999, onChange }) {
  const [text, setText] = useState(String(value));
  const live = useRef(value);
  const timer = useRef(null);
  useEffect(() => { setText(String(value)); live.current = value; }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const set = (v) => { const n = Math.min(max, Math.max(min, Math.round(v))); live.current = n; onChange(n); };
  // Press: one step now; keep holding and it repeats, faster and faster
  const stop = () => { clearTimeout(timer.current); timer.current = null; };
  const start = (d) => (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    stop(); set(live.current + d);
    let delay = 380;
    const tick = () => { set(live.current + d); delay = Math.max(35, delay * 0.82); timer.current = setTimeout(tick, delay); };
    timer.current = setTimeout(tick, delay);
  };
  const keyStep = (d) => (e) => { if (e.detail === 0) set(live.current + d); }; // Enter / Space on the button
  const btn = (d, Icon, word, off) => (
    <button type="button" onPointerDown={start(d)} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onClick={keyStep(d)} disabled={off} aria-label={`${word} ${label.toLowerCase()}`}>
      <Icon className="w-3.5 h-3.5" />
    </button>
  );
  return (
    <label className="tl-ss-step">
      <span>{label}</span>
      <span className="tl-ss-step-box">
        {btn(-1, Minus, 'Fewer', value <= min)}
        <input
          type="number"
          inputMode="numeric"
          value={text}
          min={min}
          max={max}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== '' && Number.isFinite(n)) set(n);
          }}
          onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); set(live.current + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)); } }}
          onBlur={() => setText(String(value))}
        />
        {btn(1, Plus, 'More', value >= max)}
      </span>
    </label>
  );
}

/** A small live picture of the section: its rows of seats, its tables, or a standing crowd. */
function SectionPreview({ sec, color }) {
  const c = color || '#64748b';
  if (sec.booking === 'tables') {
    const n = Math.min(sec.tables.count, 12), more = sec.tables.count - n;
    return (
      <span className="tl-ss-pre tl-ss-pre--tables" style={{ '--c': c }} aria-hidden="true">
        {Array.from({ length: n }, (_, i) => <i key={i} />)}
        {more > 0 && <em>+{more}</em>}
      </span>
    );
  }
  if (sec.booking === 'ga') {
    return (
      <span className="tl-ss-pre tl-ss-pre--ga" style={{ '--c': c }} aria-hidden="true">
        {Array.from({ length: 28 }, (_, i) => <i key={i} style={{ left: `${(i * 37) % 96}%`, top: `${(i * 53) % 86}%` }} />)}
      </span>
    );
  }
  const rows = Math.min(sec.rows.count, 9), cols = Math.min(sec.rows.seatsPerRow, 22);
  const moreR = sec.rows.count - rows, moreC = sec.rows.seatsPerRow - cols;
  return (
    <span className="tl-ss-pre" style={{ '--c': c, '--cols': cols }} aria-hidden="true">
      <span className="tl-ss-pre-grid">{Array.from({ length: rows * cols }, (_, i) => <i key={i} />)}</span>
      {(moreR > 0 || moreC > 0) && <em>{moreR > 0 ? `+${moreR} rows` : ''}{moreR > 0 && moreC > 0 ? ' · ' : ''}{moreC > 0 ? `+${moreC} per row` : ''}</em>}
    </span>
  );
}

const KIND = {
  seats: { label: 'Seats', icon: Square },
  ga: { label: 'Standing', icon: Users },
  tables: { label: 'Tables', icon: Table2 },
};

/**
 * The easy way to set up seating: the plan on the left, every section on the right with just the
 * things most organisers change — how many seats, and which price tier. Drawing, moving and blocking
 * single seats stay in the advanced editor.
 */
export default function SimpleSeating({
  layout, palette, tierList, tierTotals, issuesBySection, errorCount, saved,
  selectedId, onSelect, onSectionChange, onAllTier, onAddTier, onChangePlan, onAdvanced, mapRef,
}) {
  const listRef = useRef(null);
  const [newTier, setNewTier] = useState(null);
  const untiered = layout.sections.filter((s) => !s.tierId).length;
  const counts = useMemo(() => Object.fromEntries(layout.sections.map((s) => [s.id, generated(s).stats.sellable])), [layout]);
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const selected = layout.sections.find((s) => s.id === selectedId) || null;

  // Picking a section on the plan scrolls its card into view
  useEffect(() => {
    if (!selectedId) return;
    listRef.current?.querySelector(`[data-sec="${selectedId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedId]);

  const steps = [
    { label: 'Pick a layout', done: layout.sections.length > 0 },
    { label: 'Seats & prices', done: layout.sections.length > 0 && !untiered && !errorCount },
    { label: 'Save', done: saved },
  ];

  const set = (sec, patch, key) => onSectionChange({ ...sec, ...patch }, key);

  return (
    <div className="tl-ss">
      <ol className="tl-ss-steps" aria-label="Seating in three steps">
        {steps.map((st, i) => (
          <li key={st.label} className={st.done ? 'is-done' : steps.slice(0, i).every((x) => x.done) ? 'is-now' : ''}>
            <span>{st.done ? <Check className="w-3.5 h-3.5" /> : i + 1}</span> {st.label}
          </li>
        ))}
      </ol>

      <div className="tl-ss-grid">
        {/* ---------- The plan ---------- */}
        <section className="tl-ss-plan" aria-label="Venue plan">
          <div className="tl-ss-plan-head">
            <strong>Your venue</strong>
            <div className="flex gap-1.5">
              <button type="button" className="tl-vm-btn" onClick={onChangePlan}><LayoutTemplate className="w-4 h-4" /> Change layout</button>
              <button type="button" className="tl-vm-btn" onClick={onAdvanced} title="Draw your own sections, move them, block single seats"><Wand2 className="w-4 h-4" /> Advanced editor</button>
            </div>
          </div>
          <div className="tl-ss-map">
            <VenueMap
              ref={mapRef}
              layout={layout}
              tiers={palette}
              mode="edit"
              focusId={selectedId}
              sectionMeta={(s) => ({
                status: issuesBySection[s.id]?.some((i) => i.level === 'error') ? 'issue' : undefined,
                sub: s.booking === 'ga' ? `Standing · ${generated(s).stats.positions}` : s.booking === 'tables' ? `${generated(s).stats.tables} tables` : `${generated(s).stats.sellable} seats`,
              })}
              describeSection={(s) => `${s.name}. Press Enter to edit.`}
              onSectionClick={(s) => onSelect(s.id)}
              onBackgroundClick={() => onSelect(null)}
              ariaLabel="Venue plan: click a section to edit it"
            />
            <div className="tl-vm-controls">
              <button type="button" className="tl-vm-btn" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in"><Plus className="w-4 h-4" /></button>
              <button type="button" className="tl-vm-btn" onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out"><Minus className="w-4 h-4" /></button>
            </div>
          </div>

          {/* Price tiers: colour, price and how many seats each one now covers */}
          <div className="tl-ss-tiers">
            <div className="tl-ss-tiers-head">
              <strong>Price tiers</strong>
              <small className="tl-ss-hint">
                <MousePointerClick className="w-3.5 h-3.5" aria-hidden="true" />
                {selected ? <>Click a tier to give it to <b>{selected.name}</b></> : 'Pick a section, then click a tier'}
              </small>
            </div>
            <ul>
              {tierTotals.map((t) => {
                const on = selected?.tierId === t.id;
                return (
                  <li key={t.id} className={on ? 'is-on' : ''} style={{ '--c': t.color }}>
                    <button
                      type="button"
                      className="tl-ss-tierrow"
                      disabled={!selected}
                      aria-pressed={on}
                      onClick={() => selected && onSectionChange({ ...selected, tierId: t.id })}
                      title={selected ? `Use ${t.name} for ${selected.name}` : 'Pick a section first'}
                    >
                      <span className="tl-ss-dot" aria-hidden="true" />
                      <b>{t.name}</b>
                      <span>{formatPkr(t.price)}</span>
                      <em>{t.plan.toLocaleString('en-PK')} seats</em>
                    </button>
                    {layout.sections.length > 1 && (
                      <button type="button" className="tl-ss-everywhere" onClick={() => onAllTier(t.id)} title={`Use ${t.name} for every section`}>Use everywhere</button>
                    )}
                  </li>
                );
              })}
            </ul>
            {newTier ? (
              <form
                className="tl-ss-newtier"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTier.name.trim() || !(Number(newTier.price) > 0)) return;
                  const tier = await onAddTier(newTier);
                  if (tier) setNewTier(null);
                }}
              >
                <input placeholder="Name, e.g. VIP" value={newTier.name} maxLength={40} onChange={(e) => setNewTier({ ...newTier, name: e.target.value })} aria-label="Tier name" />
                <input placeholder="Price (PKR)" type="number" min={1} value={newTier.price} onChange={(e) => setNewTier({ ...newTier, price: e.target.value })} aria-label="Price in rupees" />
                <button type="submit" className="tl-dash-btn tl-dash-btn--green">Add</button>
                <button type="button" className="tl-vm-btn" onClick={() => setNewTier(null)} aria-label="Cancel"><X className="w-4 h-4" /></button>
              </form>
            ) : (
              <button type="button" className="tl-ss-link" onClick={() => setNewTier({ name: '', price: '' })}><Plus className="w-3.5 h-3.5" /> New price tier</button>
            )}
          </div>
        </section>

        {/* ---------- Sections ---------- */}
        <section className="tl-ss-list" aria-label="Sections" ref={listRef}>
          <div className="tl-ss-list-head">
            <strong>{layout.sections.length} section{layout.sections.length === 1 ? '' : 's'}</strong>
            {untiered > 0 ? (
              <span className="tl-ss-warn"><AlertTriangle className="w-3.5 h-3.5" /> {untiered} need a price tier</span>
            ) : layout.sections.length > 0 && !errorCount ? (
              <span className="tl-ss-ok"><Sparkles className="w-3.5 h-3.5" /> All set</span>
            ) : null}
          </div>

          {!layout.sections.length && (
            <p className="tl-ss-empty">This layout has no sections yet. Pick another layout, or add sections in the advanced editor.</p>
          )}

          {layout.sections.map((sec) => {
            const g = generated(sec).stats;
            const kind = KIND[sec.booking] || KIND.seats;
            const Icon = sec.shape?.type === 'arc' && sec.booking === 'seats' ? Circle : kind.icon;
            const problems = (issuesBySection[sec.id] || []).filter((i) => i.level === 'error');
            const tier = palette[sec.tierId];
            return (
              <article
                key={sec.id}
                data-sec={sec.id}
                className={`tl-ss-card${sec.id === selectedId ? ' is-active' : ''}${problems.length ? ' is-bad' : ''}`}
                onClick={(e) => { if (!e.target.closest('input, select, button')) { onSelect(sec.id); mapRef.current?.fitSection(sec.id); } }}
                style={{ '--tier': tier?.color || '#cbd5e1' }}
              >
                <header>
                  <span className="tl-ss-icon"><Icon className="w-4 h-4" aria-hidden="true" /></span>
                  <input
                    className="tl-ss-name"
                    value={sec.name}
                    maxLength={40}
                    onChange={(e) => set(sec, { name: e.target.value }, 'name')}
                    aria-label="Section name"
                  />
                  <span className="tl-ss-count">
                    <b>{(sec.booking === 'tables' && sec.tables?.mode === 'whole' ? g.sellableUnits : g.sellable).toLocaleString('en-PK')}</b>
                    {sec.booking === 'tables' && sec.tables?.mode === 'whole' ? ' tables' : sec.booking === 'ga' ? ' places' : ' seats'}
                  </span>
                </header>

                <div className="tl-ss-visual">
                  <SectionPreview sec={sec} color={tier?.color} />
                  <span className="tl-ss-share" title={`${Math.round((counts[sec.id] / total) * 100)}% of all seats`}>
                    <i style={{ width: `${(counts[sec.id] / total) * 100}%` }} />
                    <small>{Math.round((counts[sec.id] / total) * 100)}% of the venue</small>
                  </span>
                </div>

                <div className="tl-ss-fields">
                  {sec.booking === 'seats' && (
                    <>
                      <Stepper label="Rows" value={sec.rows.count} min={1} max={LIMITS.rows} onChange={(v) => set(sec, { rows: { ...sec.rows, count: v } }, 'rows')} />
                      <Stepper label="Seats per row" value={sec.rows.seatsPerRow} min={1} max={LIMITS.seatsPerRow} onChange={(v) => set(sec, { rows: { ...sec.rows, seatsPerRow: v, perRow: {} } }, 'spr')} />
                    </>
                  )}
                  {sec.booking === 'ga' && (
                    <Stepper label="People" value={sec.ga.capacity} min={1} max={LIMITS.gaCapacity} onChange={(v) => set(sec, { ga: { ...sec.ga, capacity: v } }, 'cap')} />
                  )}
                  {sec.booking === 'tables' && (
                    <>
                      <Stepper label="Tables" value={sec.tables.count} min={1} max={LIMITS.tables} onChange={(v) => set(sec, { tables: { ...sec.tables, count: v } }, 'tc')} />
                      <Stepper label="Seats per table" value={sec.tables.seatsPerTable} min={2} max={LIMITS.seatsPerTable} onChange={(v) => set(sec, { tables: { ...sec.tables, seatsPerTable: v } }, 'tst')} />
                    </>
                  )}
                </div>

                <div className="tl-ss-tier">
                  <span>Price tier{sec.tierId ? '' : ' · choose one'}</span>
                  {tierList.length ? (
                    <div className={`tl-ss-chips${sec.tierId ? '' : ' is-missing'}`} role="radiogroup" aria-label={`Price tier for ${sec.name}`}>
                      {tierList.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          role="radio"
                          aria-checked={sec.tierId === t.id}
                          className="tl-ss-chip"
                          style={{ '--c': t.color }}
                          onClick={() => set(sec, { tierId: t.id })}
                        >
                          <i aria-hidden="true">{sec.tierId === t.id && <Check className="w-3 h-3" />}</i>
                          {t.name} <small>{formatPkr(t.price)}</small>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <small className="tl-ss-none">Add a price tier on the left first.</small>
                  )}
                </div>

                {problems.length > 0 && (
                  <div className="tl-ss-problem">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{problems[0].message}</span>
                    {sec.booking === 'seats' && (
                      <button type="button" onClick={() => onSectionChange(fitRows(sec))}>Make it fit</button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}
