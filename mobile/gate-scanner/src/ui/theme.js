/** Colours and sizes from the TicketLedger scanner designs (dark stadium night, green + blue glow). */
export const C = {
  bg: '#040B15',
  bg2: '#061424',
  card: 'rgba(10, 28, 42, 0.82)',
  cardSolid: '#0A1C2A',
  line: 'rgba(56, 189, 248, 0.22)',
  lineGreen: 'rgba(34, 224, 122, 0.45)',
  green: '#22E07A',
  greenDeep: '#11B866',
  blue: '#2F80FF',
  cyan: '#22C3EE',
  yellow: '#F5B83D',
  red: '#F0476A',
  text: '#FFFFFF',
  sub: '#B9C7D6',
  muted: '#7F93A8',
};

/** Colours per verdict. */
export const TONE = {
  GREEN: { fg: C.green, bg: 'rgba(34, 224, 122, 0.14)', line: 'rgba(34, 224, 122, 0.5)', icon: 'checkmark-circle' },
  YELLOW: { fg: C.yellow, bg: 'rgba(245, 184, 61, 0.14)', line: 'rgba(245, 184, 61, 0.5)', icon: 'time' },
  RED: { fg: C.red, bg: 'rgba(240, 71, 106, 0.14)', line: 'rgba(240, 71, 106, 0.5)', icon: 'close-circle' },
};

export const R = { card: 18, pill: 999 };

export const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const fmtDate = (iso) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtEventDate = (ev) => {
  if (!ev?.date) return '';
  const d = new Date(ev.date).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return ev.time ? `${d} • ${ev.time}` : d;
};
export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
