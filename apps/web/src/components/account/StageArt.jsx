import React from 'react';

/** Neon "NFT" ticket inside a tilted ring of light, over the hero photo (Orders). Decorative. */
export function NeonTicket() {
  const ticket = 'M16 0H58a12 12 0 0 0 24 0H204a16 16 0 0 1 16 16V62a12 12 0 0 0 0 24V194a16 16 0 0 1-16 16H82a12 12 0 0 0-24 0H16A16 16 0 0 1 0 194V86a12 12 0 0 0 0-24V16A16 16 0 0 1 16 0Z';
  return (
    <svg className="tl-stage-art" viewBox="0 0 560 400" aria-hidden="true" focusable="false">
      <defs>
        <filter id="ord-glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="9" /></filter>
        <linearGradient id="ord-ring" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22c55e" stopOpacity="0.35" />
          <stop offset="0.55" stopColor="#4ade80" />
          <stop offset="1" stopColor="#d1fae5" />
        </linearGradient>
        <linearGradient id="ord-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0b5d3a" stopOpacity="0.82" />
          <stop offset="1" stopColor="#032b22" stopOpacity="0.88" />
        </linearGradient>
      </defs>
      <g transform="rotate(-16 280 215)" fill="none" strokeLinecap="round">
        <path d="M22 215A258 66 0 0 1 538 215" stroke="#22c55e" strokeWidth="10" opacity="0.5" filter="url(#ord-glow)" />
        <path d="M22 215A258 66 0 0 1 538 215" stroke="url(#ord-ring)" strokeWidth="3" opacity="0.8" />
      </g>
      <g transform="translate(150 98) rotate(-14 110 105)">
        <path d={ticket} fill="none" stroke="#22e07a" strokeWidth="12" opacity="0.75" filter="url(#ord-glow)" />
        <path d={ticket} fill="url(#ord-fill)" stroke="#4dffa0" strokeWidth="4" />
        <path d="M70 22V188" stroke="#4dffa0" strokeWidth="2.5" strokeDasharray="3 10" strokeLinecap="round" opacity="0.75" />
        <text x="142" y="92" textAnchor="middle" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="52" fill="#eafff3">NFT</text>
        <g transform="translate(158 148)">
          <circle r="29" fill="#053b27" stroke="#4dffa0" strokeWidth="4" />
          <path d="M-12 1l8 9 16-18" fill="none" stroke="#eafff3" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </g>
      <g transform="rotate(-16 280 215)" fill="none" strokeLinecap="round">
        <path d="M538 215A258 66 0 0 1 22 215" stroke="#22c55e" strokeWidth="12" opacity="0.6" filter="url(#ord-glow)" />
        <path d="M538 215A258 66 0 0 1 22 215" stroke="url(#ord-ring)" strokeWidth="5" />
      </g>
    </svg>
  );
}

/** Wide neon TicketLedger ticket with a shield, in the same ring of light (NFT Tickets). Decorative. */
export function NeonBrandTicket() {
  const ticket = 'M14 0H346a14 14 0 0 1 14 14V56a15 15 0 0 0 0 30V136a14 14 0 0 1-14 14H14A14 14 0 0 1 0 136V86a15 15 0 0 0 0-30V14A14 14 0 0 1 14 0Z';
  return (
    <svg className="tl-stage-art" viewBox="0 0 560 360" aria-hidden="true" focusable="false">
      <defs>
        <filter id="brand-glow" x="-40%" y="-60%" width="180%" height="220%"><feGaussianBlur stdDeviation="9" /></filter>
        <linearGradient id="brand-ring" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22c55e" stopOpacity="0.5" />
          <stop offset="0.6" stopColor="#4ade80" />
          <stop offset="1" stopColor="#d1fae5" />
        </linearGradient>
        <linearGradient id="brand-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#06352f" stopOpacity="0.92" />
          <stop offset="1" stopColor="#031a24" stopOpacity="0.94" />
        </linearGradient>
      </defs>
      <g transform="rotate(-15 280 190)" fill="none" strokeLinecap="round">
        <path d="M18 190A262 72 0 0 1 542 190" stroke="#22c55e" strokeWidth="11" opacity="0.55" filter="url(#brand-glow)" />
        <path d="M18 190A262 72 0 0 1 542 190" stroke="url(#brand-ring)" strokeWidth="3.5" />
      </g>
      <g transform="translate(100 108) rotate(-15 180 75)">
        <path d={ticket} fill="none" stroke="#22e07a" strokeWidth="12" opacity="0.75" filter="url(#brand-glow)" />
        <path d={ticket} fill="url(#brand-fill)" stroke="#4dffa0" strokeWidth="3.5" />
        <path d="M116 14V136" stroke="#4dffa0" strokeWidth="2" strokeDasharray="4 8" opacity="0.6" />
        <g transform="translate(62 75)">
          <path d="M0-36 30-25V-1C30 18 17 30 0 37-17 30-30 18-30-1V-25Z" fill="#0b5d3a" stroke="#4dffa0" strokeWidth="3.5" strokeLinejoin="round" />
          <path d="M-12 1l8 9 16-18" fill="none" stroke="#eafff3" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
        <text x="134" y="86" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="33" letterSpacing="-1" fill="#ffffff">Ticket<tspan fill="#2ee88a">Ledger</tspan></text>
      </g>
      <g transform="rotate(-15 280 190)" fill="none" strokeLinecap="round">
        <path d="M542 190A262 72 0 0 1 18 190" stroke="#22c55e" strokeWidth="13" opacity="0.6" filter="url(#brand-glow)" />
        <path d="M542 190A262 72 0 0 1 18 190" stroke="url(#brand-ring)" strokeWidth="5" />
      </g>
    </svg>
  );
}

/** The green wave that closes the hero: the page's navy below it, a bright line along its edge. */
export function HeroWave() {
  const edge = 'M0 46C260 20 470 44 760 82S1230 128 1440 62';
  return (
    <svg className="tl-stage-wave" viewBox="0 0 1440 140" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ord-wave" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#4ade80" />
          <stop offset="0.45" stopColor="#22c55e" />
          <stop offset="1" stopColor="#22c55e" stopOpacity="0.25" />
        </linearGradient>
      </defs>
      <path d={`${edge}V140H0Z`} fill="#030b18" />
      <path d={`${edge}V74C1230 134 1030 120 760 90S260 26 0 58Z`} fill="url(#ord-wave)" opacity="0.9" />
    </svg>
  );
}
