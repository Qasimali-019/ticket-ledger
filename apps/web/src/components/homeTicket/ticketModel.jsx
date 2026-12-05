import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { MARK_BACK, MARK_BASE, MARK_GRADIENT, MARK_TICKET, MARK_VIEWBOX } from '../brand/markPaths';

/**
 * Hero 3D scene of the new homepage: TicketLedger's own objects instead of stock art. A glossy ticket
 * (notched, perforated, with a QR code) floats over an open ledger, with a QR cube, an ADMIT ONE token,
 * a stadium seat and a few gems around it. Everything is built in code (no model files to download).
 *
 * The ticket follows the pointer (tilt) and can be spun by dragging; the rest bobs gently. Rendering pauses
 * when the canvas is off screen or the tab is hidden, and reduced motion shows a still frame.
 */

const GREEN = '#22c55e';
const MINT = '#22e06b'; // accent of the Explore / Categories pages
const INK = '#052e16';

export function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** A QR-looking module grid (decorative; it encodes nothing). */
export function drawQr(g, x, y, size, seed = 7, ink = INK) {
  const n = 21, m = size / n;
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  g.fillStyle = ink;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const finder = (a, b) => i >= a && i < a + 7 && j >= b && j < b + 7;
    if (finder(0, 0) || finder(0, n - 7) || finder(n - 7, 0)) continue;
    if (rnd() > 0.52) g.fillRect(x + i * m, y + j * m, m + 0.5, m + 0.5);
  }
  for (const [a, b] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    g.fillRect(x + a * m, y + b * m, 7 * m, 7 * m);
    g.clearRect(x + (a + 1) * m, y + (b + 1) * m, 5 * m, 5 * m);
    g.fillStyle = '#ecfdf3'; g.fillRect(x + (a + 1) * m, y + (b + 1) * m, 5 * m, 5 * m); g.fillStyle = ink;
    g.fillRect(x + (a + 2) * m, y + (b + 2) * m, 3 * m, 3 * m);
  }
}

/** Ticket outline: rounded corners and a semicircle notch on each long side at the perforation. */
export function ticketShape(w, h, r, notch, cut) {
  const s = new THREE.Shape();
  const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2;
  s.moveTo(x0 + r, y0);
  s.lineTo(cut - notch, y0);
  s.absarc(cut, y0, notch, Math.PI, 0, true);
  s.lineTo(x1 - r, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + r);
  s.lineTo(x1, y1 - r);
  s.quadraticCurveTo(x1, y1, x1 - r, y1);
  s.lineTo(cut + notch, y1);
  s.absarc(cut, y1, notch, 0, Math.PI, true);
  s.lineTo(x0 + r, y1);
  s.quadraticCurveTo(x0, y1, x0, y1 - r);
  s.lineTo(x0, y0 + r);
  s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}

/** Ticket size in scene units and the x of its perforation (shared with the tearing ticket on the new home). */
export const TICKET = { w: 3.2, h: 1.5, cut: 0.78 };

/** The TicketLedger mark drawn on a canvas (same paths as BrandLogo), `size` = width in px. */
export function drawMark(g, x, y, size, navy = '#051a3d') {
  const [vx, vy, vw, vh] = MARK_VIEWBOX.split(' ').map(Number);
  const k = size / vw;
  g.save();
  g.translate(x, y); g.scale(k, k); g.translate(-vx, -vy);
  const gr = g.createLinearGradient(MARK_GRADIENT.x1, MARK_GRADIENT.y1, MARK_GRADIENT.x2, MARK_GRADIENT.y2);
  gr.addColorStop(0, MARK_GRADIENT.from); gr.addColorStop(1, MARK_GRADIENT.to);
  g.fillStyle = navy; g.fill(new Path2D(MARK_BACK)); g.fill(new Path2D(MARK_BASE));
  g.fillStyle = gr; g.fill(new Path2D(MARK_TICKET));
  g.restore();
  return size * (vh / vw); // drawn height
}

/** Spaced capitals (canvas letterSpacing isn't everywhere yet). */
function spaced(g, text, x, y, space) {
  let cx = x;
  for (const ch of text) { g.fillText(ch, cx, y); cx += g.measureText(ch).width + space; }
  return cx;
}

/**
 * The ticket's printed face, after the TicketLedger ticket artwork: frosted lilac-white body with an
 * iridescent ribbon, ADMIT ONE, "Ticket" in navy and "Ledger" in green, Gate / Row / Seat with icons, a
 * verified check, and a dark glass stub holding the QR code inside glowing corner brackets.
 * Mapped onto shape coordinates by repeat/offset (Extrude caps use shape coordinates as UVs).
 */
export function ticketFaceTexture({ qr = true } = {}) {
  const { w, h, cut } = TICKET;
  const NAVY = '#0b1b3f', GREEN_INK = '#16a34a';
  // Drawn at 2× (2560 × 1200) for a sharp face; the layout below is in 1280 × 600 units
  const face = canvasTex(2560, 1200, (g0) => { g0.scale(2, 2); const g = g0, W = 1280, H = 600;
    const px = (x) => (x / w + 0.5) * W;
    const sx = px(cut);
    // Body
    const bg = g.createLinearGradient(0, 0, sx, H);
    bg.addColorStop(0, '#fbfbff'); bg.addColorStop(0.55, '#eef0fb'); bg.addColorStop(1, '#e2e6f6');
    g.fillStyle = bg; g.fillRect(0, 0, sx, H);
    const glowTR = g.createRadialGradient(sx * 0.8, 40, 10, sx * 0.8, 40, 420);
    glowTR.addColorStop(0, 'rgba(196,181,253,0.35)'); glowTR.addColorStop(1, 'rgba(196,181,253,0)');
    g.fillStyle = glowTR; g.fillRect(0, 0, sx, H);
    // Iridescent ribbons sweeping round the left edge
    for (let k = 0; k < 5; k++) {
      const rg = g.createLinearGradient(0, 0, 220, H);
      rg.addColorStop(0, `rgba(139,92,246,${0.55 - k * 0.08})`); rg.addColorStop(0.5, `rgba(59,130,246,${0.5 - k * 0.07})`); rg.addColorStop(1, `rgba(45,212,191,${0.55 - k * 0.08})`);
      g.strokeStyle = rg; g.lineWidth = 26 - k * 4; g.lineCap = 'round';
      g.beginPath(); g.moveTo(-20 + k * 14, -20);
      g.bezierCurveTo(150 - k * 10, 120 + k * 20, -40 + k * 18, 360 - k * 10, 90 + k * 12, H + 30);
      g.stroke();
    }
    // Holographic sheen
    const sh = g.createLinearGradient(0, H, sx, 0);
    sh.addColorStop(0.35, 'rgba(255,255,255,0)'); sh.addColorStop(0.5, 'rgba(255,255,255,0.55)'); sh.addColorStop(0.6, 'rgba(255,255,255,0)');
    g.fillStyle = sh; g.fillRect(0, 0, sx, H);
    // ADMIT ONE + rule
    g.fillStyle = NAVY; g.font = '700 30px Plus Jakarta Sans, system-ui, sans-serif'; g.textBaseline = 'alphabetic';
    const after = spaced(g, 'ADMIT ONE', 150, 112, 7);
    g.strokeStyle = 'rgba(11,27,63,0.3)'; g.lineWidth = 2; g.beginPath(); g.moveTo(after + 22, 102); g.lineTo(sx - 70, 102); g.stroke();
    // Ticket Ledger ↗
    g.font = '800 116px Plus Jakarta Sans, system-ui, sans-serif';
    g.fillStyle = NAVY; g.fillText('Ticket', 142, 262);
    const tw = g.measureText('Ticket').width;
    g.fillStyle = GREEN_INK; g.fillText('Ledger', 142 + tw, 262);
    const ax = 142 + tw + g.measureText('Ledger').width + 14;
    g.fillStyle = NAVY; g.beginPath(); g.moveTo(ax, 170); g.lineTo(ax + 46, 170); g.lineTo(ax + 46, 216); g.lineTo(ax + 34, 204); g.lineTo(ax + 34, 192); g.lineTo(ax + 8, 218); g.lineTo(ax - 2, 208); g.lineTo(ax + 24, 182); g.lineTo(ax + 12, 182); g.closePath(); g.fill();
    // Gate | Row | Seat
    const y = 362;
    g.strokeStyle = NAVY; g.fillStyle = NAVY; g.lineWidth = 4; g.lineJoin = 'round';
    g.strokeRect(150, y - 36, 34, 36); g.beginPath(); g.moveTo(144, y - 36); g.lineTo(167, y - 50); g.lineTo(190, y - 36); g.stroke(); g.fillRect(162, y - 20, 10, 20);
    g.font = '600 40px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText('Gate 3', 200, y);
    g.fillStyle = 'rgba(11,27,63,0.35)'; g.fillRect(338, y - 40, 3, 46); g.fillStyle = NAVY;
    g.beginPath(); g.moveTo(370, y - 40); g.lineTo(370, y - 10); g.lineTo(404, y - 10); g.moveTo(370, y - 10); g.lineTo(366, y + 2); g.moveTo(404, y - 10); g.lineTo(408, y + 2); g.moveTo(378, y - 24); g.lineTo(404, y - 24); g.stroke();
    g.fillText('Row A', 420, y);
    g.fillStyle = 'rgba(11,27,63,0.35)'; g.fillRect(552, y - 40, 3, 46);
    g.fillStyle = NAVY; g.beginPath(); g.roundRect(580, y - 38, 38, 38, 8); g.fill();
    g.fillStyle = '#fff'; g.font = '800 26px Plus Jakarta Sans, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('2', 599, y - 10); g.textAlign = 'left';
    g.fillStyle = NAVY; g.font = '600 40px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText('Seat 12', 632, y);
    // Verified
    g.fillStyle = GREEN_INK; g.beginPath(); g.arc(170, 470, 22, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 5; g.beginPath(); g.moveTo(160, 470); g.lineTo(168, 478); g.lineTo(181, 462); g.stroke();
    g.fillStyle = NAVY; g.font = '700 26px Plus Jakarta Sans, system-ui, sans-serif'; spaced(g, 'VERIFIED ON THE LEDGER', 206, 480, 3);
    // Perforation
    g.setLineDash([12, 12]); g.strokeStyle = 'rgba(11,27,63,0.28)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(sx, 30); g.lineTo(sx, H - 30); g.stroke(); g.setLineDash([]);
    // Stub: dark glass with the QR code in glowing brackets
    const sg = g.createLinearGradient(sx, 0, W, H);
    sg.addColorStop(0, '#101c46'); sg.addColorStop(1, '#0a1230');
    g.fillStyle = sg; g.fillRect(sx, 0, W - sx, H);
    const tg = g.createRadialGradient(W - 30, H - 30, 10, W - 30, H - 30, 260); tg.addColorStop(0, 'rgba(45,212,191,0.45)'); tg.addColorStop(1, 'rgba(45,212,191,0)');
    g.fillStyle = tg; g.fillRect(sx, 0, W - sx, H);
    const pg = g.createRadialGradient(sx + 20, 20, 10, sx + 20, 20, 240); pg.addColorStop(0, 'rgba(139,92,246,0.35)'); pg.addColorStop(1, 'rgba(139,92,246,0)');
    g.fillStyle = pg; g.fillRect(sx, 0, W - sx, H);
    const cx = (sx + W) / 2, qs = 196, card = 222;
    if (qr) {
      g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(cx - card / 2, H / 2 - card / 2, card, card, 16); g.fill();
      drawQr(g, cx - qs / 2, H / 2 - qs / 2, qs, 11, NAVY);
    } else {
      // An empty slot waiting for its code (the homepage drops the QR in after the tear)
      g.strokeStyle = 'rgba(199,210,254,0.35)'; g.setLineDash([10, 10]); g.lineWidth = 3;
      g.beginPath(); g.roundRect(cx - card / 2, H / 2 - card / 2, card, card, 16); g.stroke(); g.setLineDash([]);
    }
    const b = card / 2 + 18, L = 34;
    const bracket = (dx, dy, color) => { g.strokeStyle = color; g.lineWidth = 6; g.lineCap = 'round'; g.shadowColor = color; g.shadowBlur = 14; g.beginPath(); g.moveTo(cx + dx * b, H / 2 + dy * (b - L)); g.lineTo(cx + dx * b, H / 2 + dy * b); g.lineTo(cx + dx * (b - L), H / 2 + dy * b); g.stroke(); g.shadowBlur = 0; };
    bracket(-1, -1, '#60a5fa'); bracket(1, -1, '#60a5fa'); bracket(-1, 1, '#2dd4bf'); bracket(1, 1, '#22e06b');
  });
  face.wrapS = face.wrapT = THREE.ClampToEdgeWrapping;
  face.repeat.set(1 / w, 1 / h); face.offset.set(0.5, 0.5);
  return face;
}

/** The back of the ticket: navy glass with the logo, read correctly from behind (mirrored u). */
export function ticketBackTexture() {
  const { w, h } = TICKET;
  const tex = canvasTex(1024, 480, (g, W, H) => {
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#111d4a'); bg.addColorStop(1, '#070f2a');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.globalAlpha = 0.07;
    for (let y = -40; y < H; y += 90) for (let x = (y / 90) % 2 ? -60 : 0; x < W; x += 130) drawMark(g, x, y, 70, '#ffffff');
    g.globalAlpha = 1;
    const mh = drawMark(g, W / 2 - 80, H / 2 - 110, 160, '#ffffff');
    g.fillStyle = '#f4f4f1'; g.font = '800 54px Plus Jakarta Sans, system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('TicketLedger', W / 2, H / 2 - 110 + mh + 62);
    g.fillStyle = 'rgba(244,244,241,0.6)'; g.font = '600 22px Plus Jakarta Sans, system-ui, sans-serif';
    g.fillText('Trust the ticket. Own the moment.', W / 2, H / 2 - 110 + mh + 100);
  });
  tex.repeat.set(-1 / w, 1 / h); tex.offset.set(0.5, 0.5);
  return tex;
}

/** Front, edge and back materials of a ticket (iridescent edges, a little shimmer on the face). */
export function ticketMaterials(face = ticketFaceTexture(), back = ticketBackTexture()) {
  return [
    new THREE.MeshPhysicalMaterial({ map: face, roughness: 0.45, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.3, envMapIntensity: 0.55 }), // matte print: no glare over the text
    new THREE.MeshPhysicalMaterial({ color: '#ece9ff', roughness: 0.15, metalness: 0.25, clearcoat: 1, iridescence: 1, iridescenceIOR: 1.6, iridescenceThicknessRange: [180, 820], emissive: '#6d5dfc', emissiveIntensity: 0.18 }),
    new THREE.MeshPhysicalMaterial({ map: back, roughness: 0.3, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.15 }),
  ];
}

/** Give an ExtrudeGeometry's back cap its own material group (index 2); the front cap keeps 0, sides 1. */
export function splitCaps(geo) {
  const caps = geo.groups.find((gr) => gr.materialIndex === 0);
  if (!caps) return geo;
  const half = caps.count / 2;
  const rest = geo.groups.filter((gr) => gr !== caps);
  geo.clearGroups();
  geo.addGroup(caps.start, half, 2); // bottom cap (z = 0) is built first: the back
  geo.addGroup(caps.start + half, half, 0);
  rest.forEach((gr) => geo.addGroup(gr.start, gr.count, gr.materialIndex));
  return geo;
}

/** Where the QR card sits on the ticket (ticket units, centre of the stub) and its size. */
export const TICKET_QR = { x: (((952 + 1280) / 2) / 1280 - 0.5) * 3.2, y: 0, card: (222 / 1280) * 3.2 };

/** The QR card on its own (a white rounded card with the code), e.g. to fly onto a ticket. */
export function qrCardTexture() {
  return canvasTex(512, 512, (g, W) => {
    g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(0, 0, W, W, 56); g.fill();
    drawQr(g, 46, 46, W - 92, 11, '#0b1b3f');
  });
}

export function buildTicket({ qr = true } = {}) {
  const { w, h, cut } = TICKET;
  const geo = splitCaps(new THREE.ExtrudeGeometry(ticketShape(w, h, 0.16, 0.13, cut), { depth: 0.07, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.025, bevelSegments: 4, curveSegments: 24 }));
  geo.center();
  return new THREE.Mesh(geo, ticketMaterials(ticketFaceTexture({ qr })));
}

/** An open ledger: green hard cover, two page blocks curving up from the spine, ruled entries. */
function buildLedger() {
  const g = new THREE.Group();
  const cover = new THREE.Mesh(new RoundedBoxGeometry(3.3, 0.08, 2.2, 3, 0.04), new THREE.MeshPhysicalMaterial({ color: '#14532d', roughness: 0.55, clearcoat: 0.4 }));
  g.add(cover);
  const pageTex = (left) => canvasTex(512, 680, (c, W, H) => {
    c.fillStyle = '#f7f5ec'; c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(34,197,94,0.35)'; c.lineWidth = 2;
    for (let y = 90; y < H - 20; y += 38) { c.beginPath(); c.moveTo(28, y); c.lineTo(W - 28, y); c.stroke(); }
    c.strokeStyle = 'rgba(220,38,38,0.35)'; c.beginPath(); c.moveTo(96, 20); c.lineTo(96, H - 20); c.stroke();
    c.fillStyle = INK; c.font = '700 30px JetBrains Mono, monospace';
    c.fillText(left ? 'LEDGER' : 'TICKETS', 30, 60);
    c.font = '500 20px JetBrains Mono, monospace';
    const rows = left ? ['#0412  A-12  minted', '#0413  A-13  minted', '#0414  B-02  resold', '#0415  B-03  minted', '#0416  C-07  scanned', '#0417  C-08  minted', '#0418  VIP-1 minted', '#0419  VIP-2 held'] : ['Gate 3   ✓ 18:42', 'Gate 1   ✓ 18:43', 'Gate 3   ✓ 18:43', 'Gate 2   ✓ 18:44', 'Gate 3   ✓ 18:45', 'Gate 1   ✓ 18:45', 'Gate 2   ✓ 18:46', 'Gate 3   ✓ 18:46'];
    rows.forEach((r, i) => { c.globalAlpha = 0.75; c.fillText(r, 106, 118 + i * 38); });
    c.globalAlpha = 1;
  });
  for (const side of [-1, 1]) {
    const geo = new THREE.BoxGeometry(1.55, 0.14, 2.06, 12, 1, 1);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i) + side * 0.8; const t = Math.abs(x) / 1.6; p.setY(i, p.getY(i) + Math.sin(t * Math.PI * 0.5) * 0.12 - (1 - t) * 0.02); }
    geo.computeVertexNormals();
    const paper = new THREE.MeshStandardMaterial({ color: '#efece2', roughness: 0.9 });
    const top = new THREE.MeshStandardMaterial({ map: pageTex(side < 0), roughness: 0.85 });
    const m = new THREE.Mesh(geo, [paper, paper, top, paper, paper, paper]);
    m.position.set(side * 0.8, 0.12, 0);
    g.add(m);
  }
  const ribbon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.01, 1.4), new THREE.MeshStandardMaterial({ color: MINT, roughness: 0.4 }));
  ribbon.position.set(0.1, 0.22, 0.75); g.add(ribbon);
  return g;
}

function buildQrCube() {
  const tex = canvasTex(256, 256, (g, W) => { g.fillStyle = '#ecfdf3'; g.fillRect(0, 0, W, W); drawQr(g, 22, 22, W - 44, 3); });
  const mat = new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.3, clearcoat: 1 });
  return new THREE.Mesh(new RoundedBoxGeometry(0.7, 0.7, 0.7, 4, 0.09), mat);
}

function buildToken() {
  const tex = canvasTex(512, 512, (g, W) => {
    const gr = g.createRadialGradient(W / 2, W / 2, 20, W / 2, W / 2, W / 2);
    gr.addColorStop(0, '#86efac'); gr.addColorStop(1, '#16a34a');
    g.fillStyle = gr; g.fillRect(0, 0, W, W);
    g.strokeStyle = 'rgba(5,46,22,0.5)'; g.lineWidth = 14; g.beginPath(); g.arc(W / 2, W / 2, W / 2 - 40, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.92)'; g.beginPath(); g.arc(W / 2, W / 2, W / 2 - 58, 0, Math.PI * 2); g.fill();
    drawMark(g, W / 2 - 110, W / 2 - 150, 220);
    g.fillStyle = '#0b1b3f'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 34px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText('ADMIT ONE', W / 2, W / 2 + 110);
  });
  const face = new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.25, metalness: 0.35, clearcoat: 1 });
  const rim = new THREE.MeshPhysicalMaterial({ color: '#15803d', roughness: 0.3, metalness: 0.5 });
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.12, 64), [rim, face, face]);
  return m;
}

/** A stadium seat in TicketLedger green: seat pan, back and a pedestal. */
function buildSeat() {
  const g = new THREE.Group();
  const mat = new THREE.MeshPhysicalMaterial({ color: '#16a34a', roughness: 0.35, clearcoat: 0.8 });
  const pan = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.12, 0.7, 3, 0.05), mat); pan.position.y = 0.42; g.add(pan);
  const back = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.75, 0.1, 3, 0.05), mat); back.position.set(0, 0.85, -0.32); back.rotation.x = -0.12; g.add(back);
  const steel = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.35, metalness: 0.8 });
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.42, 16), steel); post.position.y = 0.21; g.add(post);
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.04, 24), steel); g.add(foot);
  return g;
}

export default function HeroScene({ className = '' }) {
  const hostRef = useRef(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      host.classList.add('is-fallback');
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    camera.position.set(0, 1.6, 9.6);
    camera.lookAt(0, 0.1, 0);

    const key = new THREE.DirectionalLight('#ffffff', 1.4); key.position.set(3, 5, 4); scene.add(key);
    const rim = new THREE.PointLight(MINT, 18, 12, 2); rim.position.set(-3, 1.5, -2); scene.add(rim);
    scene.add(new THREE.AmbientLight('#bfe9f0', 0.25));

    const world = new THREE.Group(); scene.add(world);
    const ledger = buildLedger(); ledger.position.set(0, -1.15, 0); ledger.rotation.set(0.35, -0.25, 0); world.add(ledger);
    const ticketPivot = new THREE.Group(); ticketPivot.position.set(0.05, 0.25, 0.4); world.add(ticketPivot);
    const ticket = buildTicket(); ticketPivot.add(ticket);

    // Soft green glow on the "floor" under the ledger
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(7, 4), new THREE.MeshBasicMaterial({
      map: canvasTex(256, 256, (g, W) => { const gr = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2); gr.addColorStop(0, 'rgba(34,224,107,0.5)'); gr.addColorStop(0.5, 'rgba(16,80,60,0.35)'); gr.addColorStop(1, 'rgba(16,80,60,0)'); g.fillStyle = gr; g.fillRect(0, 0, W, W); }),
      transparent: true, depthWrite: false,
    }));
    glow.rotation.x = -Math.PI / 2; glow.position.y = -1.45; world.add(glow);

    const glossy = (color) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.18, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.08 });
    const floaters = [
      { obj: buildQrCube(), pos: [-2.75, 1.25, -0.6], rot: [0.5, 0.6, 0.1], spin: [0.003, 0.006, 0] },
      { obj: buildToken(), pos: [2.6, 1.35, -0.4], rot: [1.25, 0, 0.3], spin: [0, 0, 0.012] },
      { obj: buildSeat(), pos: [2.55, -0.9, 0.6], rot: [0.1, -0.7, 0], spin: [0, 0.004, 0], scale: 0.85 },
      { obj: new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.13, 24, 64), glossy('#4ade80')), pos: [-2.6, -0.7, 0.7], rot: [0.9, 0.3, 0], spin: [0.006, 0.004, 0] },
      { obj: new THREE.Mesh(new THREE.OctahedronGeometry(0.3), glossy('#bbf7d0')), pos: [-1.2, 2.05, -1.2], rot: [0.4, 0.2, 0], spin: [0.004, 0.009, 0] },
      { obj: new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), glossy('#a7f3d0')), pos: [1.35, 2.1, -1.4], rot: [0.2, 0.5, 0], spin: [0.006, 0.003, 0.002] },
      { obj: new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.3, 8, 16), glossy(MINT)), pos: [0.9, -1.75, 1.4], rot: [0.3, 0, 1.1], spin: [0, 0.006, 0.004] },
      { obj: new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 16), glossy('#f8fafc')), pos: [-1.6, -1.6, 1.3], rot: [0, 0, 0], spin: [0, 0, 0] },
    ];
    floaters.forEach((f, i) => {
      f.obj.position.set(...f.pos); f.obj.rotation.set(...f.rot); if (f.scale) f.obj.scale.setScalar(f.scale);
      f.base = f.obj.position.y; f.phase = i * 1.3; world.add(f.obj);
    });

    // Pointer: tilt the whole scene a little; drag spins the ticket (with momentum)
    const target = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
    let drag = null, spin = 0, spinVel = 0;
    const onMove = (e) => {
      const r = host.getBoundingClientRect();
      target.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      target.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
      if (drag) { const dx = e.clientX - drag.x; drag.x = e.clientX; spinVel = dx * 0.012; spin += spinVel; }
    };
    const onDown = (e) => { drag = { x: e.clientX }; host.classList.add('is-dragging'); host.setPointerCapture?.(e.pointerId); };
    const onUp = () => { drag = null; host.classList.remove('is-dragging'); };
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    const onWinMove = (e) => { if (!drag) onMove(e); };
    window.addEventListener('pointermove', onWinMove, { passive: true });

    const size = () => {
      const w = host.clientWidth || 600, h = host.clientHeight || 500;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // Back off until the whole composition (about 7.6 units wide, 5 tall) fits the frame
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      camera.position.z = Math.max(5.2 / (2 * half), 7.8 / (2 * half * (w / h)));
      camera.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size); ro.observe(host);

    let visible = true, raf = 0, t0 = performance.now();
    const frame = (now) => {
      raf = 0;
      const t = (now - t0) / 1000;
      cur.x += (target.x - cur.x) * 0.06; cur.y += (target.y - cur.y) * 0.06;
      world.rotation.y = cur.x * 0.22; world.rotation.x = cur.y * 0.08;
      if (!drag) { spinVel *= 0.95; spin += spinVel; spin += (0 - spin) * (Math.abs(spinVel) < 0.002 ? 0.04 : 0); }
      ticketPivot.rotation.set(-0.18 + Math.sin(t * 0.9) * 0.05, -0.32 + spin, 0.06 + Math.sin(t * 0.7) * 0.04);
      ticketPivot.position.y = 0.25 + Math.sin(t * 1.1) * 0.08;
      for (const f of floaters) {
        f.obj.position.y = f.base + Math.sin(t * 1.2 + f.phase) * 0.12;
        f.obj.rotation.x += f.spin[0]; f.obj.rotation.y += f.spin[1]; f.obj.rotation.z += f.spin[2];
      }
      renderer.render(scene, camera);
      if (visible && !reduce && !document.hidden) raf = requestAnimationFrame(frame);
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) kick(); }, { rootMargin: '100px' });
    io.observe(host);
    const onVis = () => { if (!document.hidden) kick(); };
    document.addEventListener('visibilitychange', onVis);
    // Fonts used on the textures may arrive after the first draw: redraw once they are ready
    document.fonts?.ready?.then(() => kick());
    kick();

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect(); ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointermove', onWinMove);
      scene.traverse((o) => {
        o.geometry?.dispose?.();
        (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach((m) => { m.map?.dispose?.(); m.dispose(); });
      });
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={hostRef} className={`tl-hn-hero3d ${className}`} aria-hidden="true" />;
}
