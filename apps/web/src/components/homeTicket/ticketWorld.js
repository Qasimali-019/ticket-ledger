import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildTicket, canvasTex, drawQr, qrCardTexture, splitCaps, TICKET, TICKET_QR, ticketBackTexture, ticketFaceTexture, ticketMaterials } from './ticketModel';

/**
 * The 3D world behind the ticket homepage (pages/HomeTicket.jsx): one fixed WebGL canvas, driven by scroll.
 *
 *   stadium  the backdrop of the first screens: stands full of phone lights, sweeping floodlight beams, haze,
 *            and one floodlight the visitor aims with the pointer (it brightens the stands where it points)
 *   intro    two hands hold a ticket with an empty QR slot; scrolling tears it in half, a QR code appears in
 *            the gap, the halves are carried away, and the QR flies onto the hero ticket's stub
 *   hero     the ticket (now with its QR) floats beside the headline, spins through the statement lines and
 *            settles into the centre tile of the bento grid
 *   shatter  the ticket cracks, its stub rips off and the body breaks into torn-paper chunks, which turn
 *            into a ball of hundreds of mini tickets
 *   vortex   the ball bursts into a swirling tunnel of tickets, which then line up as a wall
 *   floor    the wall lies down as a glossy floor of tickets
 *   finale   the ticket returns, small, above the closing title
 *
 * The page reports progress per section with setProgress(name, 0…1); everything here is a function of those
 * values (plus a little idle motion), so scrolling back reverses every scene exactly.
 */

const GREEN = '#22e06b';
const MINI_TINTS = ['#ffffff', '#eef2ff', '#e0e7ff', '#c7d2fe', '#bae6fd', '#ddd6fe', '#bbf7d0', '#a7f3d0', '#ffffff', '#86efac'];

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
function rand(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const hash = (x, y, i) => { const s = Math.sin(x * 127.1 + y * 311.7 + i * 74.7) * 43758.5453; return s - Math.floor(s); };

// ─── Torn paper ──────────────────────────────────────────────────────────────────────────────────────────────
/** A torn edge between two points: the same jagged points whichever side asks for it (shared edges match). */
function jagged(a, b, amp, n = 4, outer = false) {
  if (outer) return [a, b];
  const swap = a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
  const [p, q] = swap ? [b, a] : [a, b];
  const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const pts = [p];
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1), o = (hash(p[0] + q[0], p[1] + q[1], i) - 0.5) * amp;
    pts.push([p[0] + dx * t + nx * o, p[1] + dy * t + ny * o]);
  }
  pts.push(q);
  return swap ? pts.reverse() : pts;
}

/** Torn chunks covering the ticket body (left of the perforation): a jittered grid with jagged shared edges. */
function chunkLayout() {
  const { w, h, cut } = TICKET;
  const x0 = -w / 2, y0 = -h / 2, y1 = h / 2;
  const cols = 6, rows = 3, R = rand(42);
  const grid = [];
  for (let j = 0; j <= rows; j++) {
    grid.push([]);
    for (let i = 0; i <= cols; i++) {
      let x = x0 + ((cut - x0) * i) / cols, y = y0 + ((y1 - y0) * j) / rows;
      if (i > 0 && i < cols) x += (R() - 0.5) * ((cut - x0) / cols) * 0.75;
      if (j > 0 && j < rows) y += (R() - 0.5) * (h / rows) * 0.6;
      grid[j].push([x, y]);
    }
  }
  const cells = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = grid[j][i], b = grid[j][i + 1], c = grid[j + 1][i + 1], d = grid[j + 1][i];
    const edges = [[a, b, j === 0], [b, c, i === cols - 1], [c, d, j === rows - 1], [d, a, i === 0]];
    const poly = [];
    for (const [p, q, outer] of edges) { const e = jagged(p, q, 0.09, 4, outer); poly.push(...e.slice(0, -1)); }
    cells.push(poly);
  }
  return cells;
}

/** Glowing crack lines along the chunk edges, in ticket-face texture space. */
function crackTexture(cells) {
  const { w, h } = TICKET;
  return canvasTex(1280, 600, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    const px = ([x, y]) => [(x / w + 0.5) * W, (0.5 - y / h) * H];
    g.strokeStyle = '#ffffff'; g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [lw, a] of [[12, 0.22], [4, 1]]) {
      g.lineWidth = lw; g.globalAlpha = a;
      for (const poly of cells) { g.beginPath(); poly.forEach((p, k) => { const [X, Y] = px(p); if (k) g.lineTo(X, Y); else g.moveTo(X, Y); }); g.closePath(); g.stroke(); }
    }
  });
}

/** Body + stub of the ticket split along the perforation (zig-zag), and two halves torn down the middle. */
function ticketParts() {
  const { w, h, cut } = TICKET, r = 0.16, n = 0.13;
  const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2;
  const zig = []; const steps = 14;
  for (let i = 0; i <= steps; i++) zig.push([cut + (i % 2 ? 0.028 : -0.028) * (i > 0 && i < steps ? 1 : 0), y0 + n + ((y1 - y0 - 2 * n) * i) / steps]);
  const body = new THREE.Shape();
  body.moveTo(x0 + r, y0); body.lineTo(cut - n, y0); body.absarc(cut, y0, n, Math.PI, Math.PI / 2, true);
  zig.forEach(([x, y]) => body.lineTo(x, y));
  body.absarc(cut, y1, n, -Math.PI / 2, -Math.PI, true); body.lineTo(x0 + r, y1);
  body.quadraticCurveTo(x0, y1, x0, y1 - r); body.lineTo(x0, y0 + r); body.quadraticCurveTo(x0, y0, x0 + r, y0);
  const stub = new THREE.Shape();
  stub.moveTo(cut, y0 + n); stub.absarc(cut, y0, n, Math.PI / 2, 0, true); stub.lineTo(x1 - r, y0);
  stub.quadraticCurveTo(x1, y0, x1, y0 + r); stub.lineTo(x1, y1 - r); stub.quadraticCurveTo(x1, y1, x1 - r, y1);
  stub.lineTo(cut + n, y1); stub.absarc(cut, y1, n, 0, -Math.PI / 2, true);
  [...zig].reverse().forEach(([x, y]) => stub.lineTo(x, y));
  // Rip line down the middle of the body (for the hands): top → bottom
  const tear = jagged([-0.3, y1], [-0.22, y0], 0.16, 9);
  const left = new THREE.Shape();
  left.moveTo(x0 + r, y0); left.lineTo(tear[tear.length - 1][0], y0);
  [...tear].reverse().forEach(([x, y]) => left.lineTo(x, y));
  left.lineTo(x0 + r, y1); left.quadraticCurveTo(x0, y1, x0, y1 - r); left.lineTo(x0, y0 + r); left.quadraticCurveTo(x0, y0, x0 + r, y0);
  const right = new THREE.Shape();
  right.moveTo(tear[tear.length - 1][0], y0); right.lineTo(cut - n, y0); right.absarc(cut, y0, n, Math.PI, 0, true);
  right.lineTo(x1 - r, y0); right.quadraticCurveTo(x1, y0, x1, y0 + r); right.lineTo(x1, y1 - r); right.quadraticCurveTo(x1, y1, x1 - r, y1);
  right.lineTo(cut + n, y1); right.absarc(cut, y1, n, 0, Math.PI, true); right.lineTo(tear[0][0], y1);
  tear.forEach(([x, y]) => right.lineTo(x, y));
  return { body, stub, left, right, tearBottom: tear[tear.length - 1] };
}

// ─── Hands ───────────────────────────────────────────────────────────────────────────────────────────────────
/** A stylised hand in a jacket sleeve, built along +y (fingers up), thumb on +z. */
function buildHand(skin, sleeve, trim) {
  const hand = new THREE.Group();
  const palm = new THREE.Mesh(new RoundedBoxGeometry(0.92, 1.0, 0.36, 4, 0.16), skin); hand.add(palm);
  const fingers = [];
  [[-0.32, 0.36], [-0.11, 0.42], [0.11, 0.4], [0.31, 0.32]].forEach(([x, len]) => {
    let parent = new THREE.Group(); parent.position.set(x, 0.48, 0); hand.add(parent);
    const segs = [];
    [len, len * 0.72, len * 0.58].forEach((l) => {
      const joint = new THREE.Group(); parent.add(joint);
      const seg = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, l, 6, 12), skin); seg.position.y = l / 2 + 0.05; joint.add(seg);
      const tip = new THREE.Group(); tip.position.y = l + 0.1; joint.add(tip);
      segs.push(joint); parent = tip;
    });
    fingers.push(segs);
  });
  const thumbBase = new THREE.Group(); thumbBase.position.set(-0.28, 0.1, 0.3); thumbBase.rotation.set(0.2, 0, -0.3); hand.add(thumbBase);
  const t1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.34, 6, 12), skin); t1.position.y = 0.22; thumbBase.add(t1);
  const thumbTip = new THREE.Group(); thumbTip.position.y = 0.45; thumbBase.add(thumbTip);
  const t2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.26, 6, 12), skin); t2.position.y = 0.18; thumbTip.add(t2);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.56, 0.24, 28), trim); cuff.position.y = -0.62; hand.add(cuff);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.66, 2.6, 28), sleeve); arm.position.y = -2.0; hand.add(arm);
  return { hand, fingers, thumbBase, thumbTip };
}

/** Curl a hand: 0 open … 1 pinching (fingers behind the ticket, thumb pressing on the front). */
function curlHand(h, k) {
  h.fingers.forEach((segs, i) => segs.forEach((j, s) => { j.rotation.x = -k * (s === 0 ? 0.9 : 1.05) - (i === 3 ? 0.1 : 0); }));
  h.thumbBase.rotation.set(0.6 - k * 0.75, 0, 0.5 - k * 0.8); h.thumbTip.rotation.x = -k * 0.35;
}

/** Small ticket for the ball / vortex / wall / floor, in the same artwork as the big one. */
function miniTexture() {
  return canvasTex(256, 128, (g, W, H) => {
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#fbfbff'); bg.addColorStop(1, '#e4e8f8');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    const rg = g.createLinearGradient(0, 0, 40, H); rg.addColorStop(0, '#8b5cf6'); rg.addColorStop(0.5, '#3b82f6'); rg.addColorStop(1, '#2dd4bf');
    g.fillStyle = rg; g.fillRect(0, 0, 9, H);
    g.fillStyle = '#0b1b3f'; g.fillRect(22, 22, 70, 13); g.fillStyle = '#16a34a'; g.fillRect(96, 22, 50, 13);
    g.fillStyle = 'rgba(11,27,63,0.5)'; g.fillRect(22, 46, 92, 7); g.fillRect(22, 96, 70, 6);
    g.fillStyle = '#101c46'; g.fillRect(172, 0, W - 172, H);
    g.fillStyle = '#fff'; g.fillRect(186, 28, 58, 58); drawQr(g, 189, 31, 52, 5, '#0b1b3f');
    g.fillStyle = '#050d1c'; g.beginPath(); g.arc(172, 0, 11, 0, Math.PI * 2); g.arc(172, H, 11, 0, Math.PI * 2); g.fill();
  });
}

const vgrad = (top, bottom) => canvasTex(4, 256, (g, W, H) => { const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, top); gr.addColorStop(1, bottom); g.fillStyle = gr; g.fillRect(0, 0, W, H); });

export function createTicketWorld(host, { reduce = false, getCoreRect, getPhoneRect } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  const phone = window.matchMedia('(max-width: 767px)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, phone ? 1.5 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 300);
  camera.position.set(0, 0, 10);
  scene.add(new THREE.AmbientLight('#c7d2fe', 0.25));
  const key = new THREE.DirectionalLight('#ffffff', 1.2); key.position.set(3, 5, 6); scene.add(key);
  const rim = new THREE.PointLight('#8b5cf6', 8, 30, 2); rim.position.set(-5, 2, 3); scene.add(rim);
  const fill = new THREE.PointLight('#2dd4bf', 5, 30, 2); fill.position.set(6, -3, 5); scene.add(fill);

  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };
  const R = rand(7);
  const glowDot = keep(canvasTex(64, 64, (g, W) => { const gr = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(220,230,255,0.85)'); gr.addColorStop(1, 'rgba(120,140,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, W, W); }));

  // ---------- Stadium backdrop ----------
  const stadium = new THREE.Group(); scene.add(stadium);
  const CROWD = phone ? 900 : 2200; // a light sprinkle, not a snowstorm
  const crowdGeo = keep(new THREE.BufferGeometry());
  const cpos = new Float32Array(CROWD * 3), ctint = new Float32Array(CROWD * 3), cseed = new Float32Array(CROWD * 2);
  const crowdTints = [new THREE.Color('#ffffff'), new THREE.Color('#c7d2fe'), new THREE.Color('#a5f3fc'), new THREE.Color('#bbf7d0'), new THREE.Color('#fde68a')];
  for (let i = 0; i < CROWD; i++) {
    // Rows of the stands rising behind the ticket: tier 0 low and near, tier 1 high and far
    const tier = R(), a = Math.PI * (0.04 + R() * 0.92), rad = 16 + tier * 16;
    cpos[i * 3] = Math.cos(a) * rad * 1.55; cpos[i * 3 + 1] = -6.5 + tier * 12 + (R() - 0.5) * 0.3; cpos[i * 3 + 2] = -10 - Math.sin(a) * rad;
    const c = crowdTints[i % crowdTints.length]; ctint[i * 3] = c.r; ctint[i * 3 + 1] = c.g; ctint[i * 3 + 2] = c.b;
    cseed[i * 2] = R() * 6.28; cseed[i * 2 + 1] = 0.25 + R() * 0.75;
  }
  crowdGeo.setAttribute('position', new THREE.Float32BufferAttribute(cpos, 3));
  crowdGeo.setAttribute('aTint', new THREE.Float32BufferAttribute(ctint, 3));
  crowdGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(cseed, 2));
  // Twinkle and the visitor's floodlight are worked out on the GPU (no per-frame loop over thousands of points)
  const crowdMat = keep(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: glowDot }, uTime: { value: 0 }, uOn: { value: 1 }, uAim: { value: new THREE.Vector3(0, 0, -26) }, uScale: { value: 400 } },
    vertexShader: `
      attribute vec3 aTint; attribute vec2 aSeed;
      uniform float uTime, uOn, uScale; uniform vec3 uAim;
      varying vec3 vCol;
      void main() {
        vec3 d = position - uAim;
        float lit = exp(-(d.x * d.x + d.y * d.y * 2.2 + d.z * d.z * 0.35) / 60.0);
        float tw = 0.55 + 0.45 * sin(uTime * (1.2 + aSeed.y * 2.0) + aSeed.x);
        vCol = (aTint * aSeed.y * tw + vec3(1.0, 0.93, 0.75) * lit * (0.85 + 0.15 * tw) * 1.2) * uOn;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = (0.2 + lit * 0.45) * uScale / -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform sampler2D uMap; varying vec3 vCol;
      void main() { vec4 t = texture2D(uMap, gl_PointCoord); gl_FragColor = vec4(vCol * t.rgb * t.a, t.a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  const crowd = new THREE.Points(crowdGeo, crowdMat); crowd.frustumCulled = false; stadium.add(crowd);
  const pitch = new THREE.Mesh(keep(new THREE.PlaneGeometry(70, 40)), keep(new THREE.MeshBasicMaterial({ map: keep(canvasTex(256, 256, (g, W) => { const gr = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2); gr.addColorStop(0, 'rgba(34,224,107,0.45)'); gr.addColorStop(0.6, 'rgba(16,80,60,0.25)'); gr.addColorStop(1, 'rgba(5,13,28,0)'); g.fillStyle = gr; g.fillRect(0, 0, W, W); })), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
  pitch.rotation.x = -Math.PI / 2; pitch.position.set(0, -7, -22); stadium.add(pitch);
  const haze = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#6d5dfc', transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending })));
  haze.scale.set(60, 26, 1); haze.position.set(0, 2, -34); stadium.add(haze);
  const beamTex = keep(vgrad('rgba(255,255,255,0.6)', 'rgba(255,255,255,0)')); // bright at the lamp, gone at the far end
  const beams = [];
  [[-22, 17, -30, '#c7d2fe'], [-8, 19, -38, '#a7f3d0'], [8, 19, -38, '#ffffff'], [22, 17, -30, '#bae6fd'], [-30, 13, -18, '#ddd6fe'], [30, 13, -18, '#bbf7d0']].forEach(([x, y, z, color], i) => {
    const pivot = new THREE.Group(); pivot.position.set(x, y, z); stadium.add(pivot);
    const cone = new THREE.Mesh(keep(new THREE.ConeGeometry(5.5, 40, 40, 1, true)), keep(new THREE.MeshBasicMaterial({ map: beamTex, color, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })));
    cone.position.y = -20; pivot.add(cone);
    const flare = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending }))); flare.scale.setScalar(5); pivot.add(flare);
    beams.push({ pivot, cone, phase: i * 1.7, aimX: x > 0 ? -0.5 : 0.5 });
  });
  // The visitor's floodlight: it follows the pointer and lights up the stands where it points
  const aimPivot = new THREE.Group(); aimPivot.position.set(0, 21, -16); stadium.add(aimPivot);
  const aimLen = 34;
  const aimCone = new THREE.Mesh(keep(new THREE.ConeGeometry(6, aimLen, 48, 1, true)), keep(new THREE.MeshBasicMaterial({ map: keep(vgrad('rgba(255,255,255,0.9)', 'rgba(255,255,255,0.12)')), color: '#ffe7a3', transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })));
  aimCone.position.y = -aimLen / 2; aimPivot.add(aimCone);
  const aimFlare = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#fff7e0', transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }))); aimFlare.scale.setScalar(6); aimPivot.add(aimFlare);
  const aimPool = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#ffe3a1', transparent: true, opacity: 0.14, depthWrite: false, blending: THREE.AdditiveBlending }))); aimPool.scale.set(16, 10, 1); stadium.add(aimPool);
  const aimAt = new THREE.Vector3(0, 0, -26), aimGoal = new THREE.Vector3(), aimDir = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
  const aimRay = new THREE.Raycaster(), aimNdc = new THREE.Vector2(), aimPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 26);

  // ---------- Ticket materials ----------
  const faceQr = keep(ticketFaceTexture()), back = keep(ticketBackTexture());
  const extrude = (shape, bevel, depth = 0.09) => { const g = splitCaps(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2, curveSegments: 18 })); g.translate(0, 0, -depth / 2); return keep(g); };
  const parts = ticketParts();

  // ---------- Intro: the ticket zooms in, two hands tear it in two, a QR code emerges from the tear ----------
  const rip = new THREE.Group(); scene.add(rip);
  const ripScale = phone ? 0.8 : 1.3; rip.scale.setScalar(ripScale);
  const tb = parts.tearBottom;
  const tornMats = ticketMaterials(keep(ticketFaceTexture({ qr: false })), keep(ticketBackTexture())).map(keep);
  const pivotGroup = (shape) => {
    const g = new THREE.Group(); g.position.set(tb[0], tb[1], 0); rip.add(g);
    const m = new THREE.Mesh(extrude(shape, true), tornMats); m.position.set(-tb[0], -tb[1], 0); g.add(m);
    return g;
  };
  const leftPivot = pivotGroup(parts.left), rightPivot = pivotGroup(parts.right);
  // The whole ticket while nothing is torn yet (no seam showing)
  const intact = buildTicket({ qr: false }); rip.add(intact);
  // Two hands in jacket sleeves (they come in on scroll, hold the ticket by its edges and tear it)
  const skin = keep(new THREE.MeshPhysicalMaterial({ color: '#e9b99a', roughness: 0.55, sheen: 0.6, sheenColor: new THREE.Color('#ffd7c2'), clearcoat: 0.15 }));
  const sleeve = keep(new THREE.MeshPhysicalMaterial({ color: '#0f1d44', roughness: 0.75, sheen: 0.4, sheenColor: new THREE.Color('#6d5dfc') }));
  const trim = keep(new THREE.MeshPhysicalMaterial({ color: GREEN, emissive: GREEN, emissiveIntensity: 0.35, roughness: 0.4 }));
  const hands = [-1, 1].map((side) => {
    const mount = new THREE.Group();
    mount.position.set((side < 0 ? -TICKET.w / 2 : TICKET.w / 2) - tb[0], -tb[1], 0);
    (side < 0 ? leftPivot : rightPivot).add(mount);
    const h = buildHand(skin, sleeve, trim);
    h.hand.rotation.set(0, side < 0 ? 0.12 : -0.12, side < 0 ? -Math.PI / 2 : Math.PI / 2);
    if (side > 0) h.hand.scale.x = -1;
    mount.add(h.hand);
    return { ...h, side, mount };
  });
  // The QR code born from the tear (it then flies onto the hero ticket's stub and stays there)
  const qr = new THREE.Group(); qr.visible = false; scene.add(qr);
  const qrCard = new THREE.Mesh(keep(new RoundedBoxGeometry(1, 1, 0.04, 3, 0.08)), [0, 1, 2, 3, 4, 5].map((i) => keep(i === 4 ? new THREE.MeshPhysicalMaterial({ map: keep(qrCardTexture()), roughness: 0.3, clearcoat: 1, emissive: '#ffffff', emissiveIntensity: 0.12 }) : new THREE.MeshPhysicalMaterial({ color: '#e0e7ff', roughness: 0.2, iridescence: 1, iridescenceIOR: 1.5 }))));
  qr.add(qrCard);
  const qrGlow = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#8b5cf6', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })));
  qrGlow.scale.setScalar(3.2); qrGlow.position.z = -0.1; qr.add(qrGlow);
  const qrLocal = new THREE.Matrix4().compose(new THREE.Vector3(TICKET_QR.x, TICKET_QR.y, 0.064), new THREE.Quaternion(), new THREE.Vector3(TICKET_QR.card, TICKET_QR.card, 0.4));
  const qrStart = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() }, qrEnd = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() }, qrM = new THREE.Matrix4();
  const introQ = new THREE.Quaternion();

  const points = (n, size, color) => {
    const geo = keep(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    const pts = new THREE.Points(geo, keep(new THREE.PointsMaterial({ map: glowDot, size, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
    pts.frustumCulled = false; scene.add(pts); return pts;
  };
  const EMBERS = phone ? 30 : 70, SPARKS = phone ? 240 : 460, BITS = phone ? 90 : 180;
  const embers = points(EMBERS, 0.04, '#c7d2fe');
  const emberSeed = Array.from({ length: EMBERS }, () => [(R() - 0.5) * 10, R() * 8, (R() - 0.5) * 4, 0.3 + R() * 0.6]);
  const bits = points(BITS, 0.09, '#f5f3ff');
  const bitSeed = Array.from({ length: BITS }, () => [(R() - 0.5) * 0.3, R() * TICKET.h - TICKET.h / 2, (R() - 0.5) * 7, (R() - 0.2) * 6, (R() - 0.3) * 5]);
  const sparks = points(SPARKS, 0.1, '#ddd6fe');
  const sparkSeed = Array.from({ length: SPARKS }, () => [(R() - 0.5) * 2.6, (R() - 0.5) * 1.8, 0, (R() - 0.1) * 9, (R() - 0.4) * 8, (R() - 0.1) * 7]);

  // ---------- The hero ticket (the torn ticket, put back together) ----------
  const hero = buildTicket({ qr: false }); // its QR is the one that flies out of the tear
  // Its back shows an event (a cultural festival); drawn when the page hands one over (setBackEvent)
  const eventCanvas = document.createElement('canvas'); eventCanvas.width = 1024; eventCanvas.height = 480;
  const eventTex = keep(new THREE.CanvasTexture(eventCanvas)); eventTex.colorSpace = THREE.SRGBColorSpace; eventTex.anisotropy = 8;
  eventTex.repeat.set(-1 / TICKET.w, 1 / TICKET.h); eventTex.offset.set(0.5, 0.5);
  const drawEvent = (img, info) => {
    const g = eventCanvas.getContext('2d'), W = eventCanvas.width, H = eventCanvas.height;
    g.fillStyle = '#0b1230'; g.fillRect(0, 0, W, H);
    if (img) { const k = Math.max(W / img.width, H / img.height); g.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k); }
    const sh = g.createLinearGradient(0, H * 0.25, 0, H); sh.addColorStop(0, 'rgba(5,13,28,0)'); sh.addColorStop(1, 'rgba(5,13,28,0.92)');
    g.fillStyle = sh; g.fillRect(0, 0, W, H);
    const top = g.createLinearGradient(0, 0, 0, H * 0.4); top.addColorStop(0, 'rgba(5,13,28,0.75)'); top.addColorStop(1, 'rgba(5,13,28,0)');
    g.fillStyle = top; g.fillRect(0, 0, W, H * 0.4);
    // "COMING UP" heading (green pill) and the event's category (glass pill)
    g.font = '800 34px Plus Jakarta Sans, system-ui, sans-serif';
    const head = 'COMING UP', hw = g.measureText(head).width + 48;
    g.fillStyle = '#22e06b'; g.shadowColor = 'rgba(34,224,107,0.6)'; g.shadowBlur = 24;
    g.beginPath(); g.roundRect(44, 40, hw, 58, 29); g.fill(); g.shadowBlur = 0;
    g.fillStyle = '#04140a'; g.fillText(head, 68, 81);
    const tag = (info.tag || 'Cultural fest').toUpperCase();
    g.font = '700 24px Plus Jakarta Sans, system-ui, sans-serif'; const tw = g.measureText(tag).width + 36;
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.roundRect(44 + hw + 14, 47, tw, 44, 22); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#ffffff'; g.fillText(tag, 44 + hw + 32, 77);
    g.fillStyle = '#ffffff'; g.font = '800 64px Plus Jakarta Sans, system-ui, sans-serif';
    let name = info.name || 'Cultural Festival'; while (g.measureText(name).width > W - 96 && name.length > 4) name = `${name.slice(0, -2)}…`;
    g.fillText(name, 48, H - 92);
    g.fillStyle = 'rgba(244,244,241,0.85)'; g.font = '600 30px Plus Jakarta Sans, system-ui, sans-serif';
    g.fillText(info.meta || 'Live across Pakistan', 48, H - 44);
    eventTex.needsUpdate = true;
  };
  drawEvent(null, {});
  const heroLogoBack = hero.material[2];
  const heroEventBack = keep(new THREE.MeshPhysicalMaterial({ map: eventTex, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15 }));
  const setBackEvent = (info) => {
    drawEvent(null, info);
    const tryLoad = (src, fallback) => {
      if (!src) return;
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => { try { drawEvent(img, info); } catch { if (fallback) tryLoad(fallback); } };
      img.onerror = () => fallback && tryLoad(fallback);
      img.src = src;
    };
    tryLoad(info.image, '/hero/festival.jpg');
  };
  const heroRig = new THREE.Group(); heroRig.add(hero); scene.add(heroRig);
  heroRig.scale.setScalar(0);

  // ---------- Shatter: the ticket cracks, the stub rips off, the body breaks into chunks ----------
  const shatter = new THREE.Group(); shatter.visible = false; scene.add(shatter);
  const cells = chunkLayout();
  const cracks = keep(crackTexture(cells)); cracks.repeat.copy(faceQr.repeat); cracks.offset.copy(faceQr.offset);
  const [faceMat, edgeMat, backMat] = ticketMaterials(faceQr, back).map(keep);
  faceMat.emissive = new THREE.Color('#a78bfa'); faceMat.emissiveMap = cracks; faceMat.emissiveIntensity = 0;
  faceMat.transparent = edgeMat.transparent = backMat.transparent = true;
  const chunkEdge = keep(new THREE.MeshPhysicalMaterial({ color: '#f5f3ff', emissive: GREEN, emissiveIntensity: 1.4, roughness: 0.6, transparent: true }));
  const mats = [faceMat, edgeMat, backMat], chunkMats = [faceMat, chunkEdge, backMat];
  const ticketRig = new THREE.Group(); shatter.add(ticketRig);
  ticketRig.scale.setScalar(ripScale);
  const bodyMesh = new THREE.Mesh(extrude(parts.body, true), mats); ticketRig.add(bodyMesh);
  const stubPivot = new THREE.Group(); stubPivot.position.set(TICKET.cut, TICKET.h / 2, 0); ticketRig.add(stubPivot);
  const stubMesh = new THREE.Mesh(extrude(parts.stub, true), mats); stubMesh.position.set(-TICKET.cut, -TICKET.h / 2, 0); stubPivot.add(stubMesh);
  const chunks = cells.map((poly) => {
    const sh = new THREE.Shape(); sh.moveTo(...poly[0]); poly.slice(1).forEach((pt) => sh.lineTo(...pt)); sh.closePath();
    const m = new THREE.Mesh(extrude(sh, false, 0.1), chunkMats);
    const cx = poly.reduce((s, pt) => s + pt[0], 0) / poly.length, cy = poly.reduce((s, pt) => s + pt[1], 0) / poly.length;
    m.geometry.translate(-cx, -cy, 0); m.position.set(cx, cy, 0); m.visible = false; ticketRig.add(m);
    const dir = new THREE.Vector3(cx + (R() - 0.5) * 0.9, cy + (R() - 0.5) * 0.9, 0.8 + R() * 1.4).normalize();
    const u = R() * 2 - 1, th = R() * Math.PI * 2, sq = Math.sqrt(1 - u * u), br = (phone ? 1.2 : 1.65) * (0.75 + R() * 0.25);
    return { m, cx, cy, dir, speed: 1.6 + R() * 2.2, axis: new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5).normalize(), spin: (R() - 0.5) * 10,
      ball: new THREE.Vector3(Math.cos(th) * sq * br * 1.15, u * br * 0.85, Math.sin(th) * sq * br), a: R() * 6.28, r: 1.5 + R() * 3.5, z: R() };
  });
  const flash = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#e0e7ff', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })));
  flash.scale.setScalar(8); shatter.add(flash);

  // ---------- Mini tickets: ball, vortex, wall, floor ----------
  const N = phone ? 560 : 1100;
  const miniGeo = keep(new THREE.BoxGeometry(0.4, 0.2, 0.012));
  const miniMat = keep(new THREE.MeshStandardMaterial({ map: keep(miniTexture()), roughness: 0.25, metalness: 0.2 })); // light on the GPU: there are a thousand of them
  const minis = new THREE.InstancedMesh(miniGeo, miniMat, N);
  minis.frustumCulled = false; minis.visible = false; scene.add(minis);
  const ballR = phone ? 1.2 : 1.65;
  const seeds = Array.from({ length: N }, (_, i) => {
    // A point inside a slightly flattened sphere (denser towards the surface) and a start point on the ticket
    const u = R() * 2 - 1, th = R() * Math.PI * 2, rr = Math.pow(R(), 0.35) * ballR, sq = Math.sqrt(1 - u * u);
    return {
      r: 1.3 + R() * 4.6, a: i * 2.39996, z: R(), tw: R() * 6.28,
      spin: new THREE.Vector3(R() * 6, R() * 6, R() * 6), rot: new THREE.Euler(R() * 6.28, R() * 6.28, R() * 6.28),
      ball: new THREE.Vector3(Math.cos(th) * sq * rr * 1.15, u * rr * 0.85, Math.sin(th) * sq * rr),
      from: new THREE.Vector3((R() - 0.5) * TICKET.w, (R() - 0.5) * TICKET.h, 0).multiplyScalar(ripScale),
      color: new THREE.Color(MINI_TINTS[i % MINI_TINTS.length]),
    };
  });
  const vortexGlow = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: '#8b5cf6', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })));
  vortexGlow.scale.setScalar(3.6); vortexGlow.position.z = -6; scene.add(vortexGlow);

  // ---------- "The best seats are yours": a stand of stadium seats rising row by row ----------
  const seatGeo = keep(mergeGeometries([
    new RoundedBoxGeometry(0.46, 0.07, 0.4, 2, 0.03).translate(0, 0.3, 0.02),
    new RoundedBoxGeometry(0.46, 0.44, 0.07, 2, 0.03).rotateX(-0.12).translate(0, 0.56, -0.18),
    new THREE.CylinderGeometry(0.035, 0.05, 0.3, 8).translate(0, 0.15, 0),
  ].map((g) => (g.index ? g.toNonIndexed() : g))));
  const SROWS = phone ? 8 : 10, SCOLS = phone ? 14 : 30;
  const seatsMesh = new THREE.InstancedMesh(seatGeo, keep(new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2 })), SROWS * SCOLS);
  seatsMesh.frustumCulled = false; seatsMesh.visible = false; scene.add(seatsMesh);
  const seatCols = ['#22e06b', '#2dd4bf', '#60a5fa', '#8b5cf6'].map((c) => new THREE.Color(c));
  // The one seat they all merge into
  const bigSeat = new THREE.Mesh(seatGeo, keep(new THREE.MeshPhysicalMaterial({ color: GREEN, emissive: GREEN, emissiveIntensity: 0.25, roughness: 0.3, clearcoat: 1 })));
  bigSeat.visible = false; scene.add(bigSeat);
  const seatGlow = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: GREEN, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })));
  seatGlow.scale.setScalar(5); seatGlow.position.set(0, -0.6, 0.6); scene.add(seatGlow);
  const seatInfo = [];
  // A steep rake: every row shows above the one in front
  for (let j = 0; j < SROWS; j++) for (let i = 0; i < SCOLS; i++) {
    const x = (i - (SCOLS - 1) / 2) * 0.44 + (j % 2) * 0.08;
    seatInfo.push({ j, x, y: -2.75 + j * 0.4, z: -1 - j * 0.42 + x * x * 0.012, tier: seatCols[Math.min(3, Math.floor(j / Math.ceil(SROWS / 4)))], ph: R() * 6.28, mine: R() < 0.04, d: Math.min(1, (Math.abs(x) / 7 + j / SROWS) / 2) });
  }

  // ---------- The wallet phone: a 3D phone whose screen shows the ticket and a QR that refreshes ----------
  const phoneRig = new THREE.Group(); phoneRig.visible = false; scene.add(phoneRig);
  const body = new THREE.Mesh(keep(new RoundedBoxGeometry(1.62, 3.3, 0.16, 6, 0.2)), keep(new THREE.MeshPhysicalMaterial({ color: '#1b2a3a', roughness: 0.25, metalness: 0.7, clearcoat: 1 })));
  phoneRig.add(body);
  const rimGlow = new THREE.Mesh(keep(new RoundedBoxGeometry(1.66, 3.34, 0.12, 6, 0.21)), keep(new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.35 })));
  rimGlow.position.z = -0.03; phoneRig.add(rimGlow);
  const scrCanvas = document.createElement('canvas'); scrCanvas.width = 540; scrCanvas.height = 1100;
  const scrTex = keep(new THREE.CanvasTexture(scrCanvas)); scrTex.colorSpace = THREE.SRGBColorSpace; scrTex.anisotropy = 8;
  const screen = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.5, 3.06)), keep(new THREE.MeshBasicMaterial({ map: scrTex, toneMapped: false })));
  screen.position.z = 0.082; phoneRig.add(screen);
  const glass = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.5, 3.06)), keep(new THREE.MeshPhysicalMaterial({ color: '#ffffff', transparent: true, opacity: 0.08, roughness: 0.05, clearcoat: 1 })));
  glass.position.z = 0.086; phoneRig.add(glass);
  const phoneGlow = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: glowDot, color: GREEN, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending })));
  phoneGlow.scale.set(5, 6, 1); phoneGlow.position.z = -0.6; phoneRig.add(phoneGlow);
  let phoneInfo = { name: 'Cultural Fest', meta: '15 Dec · Islamabad' }, qrSeed = 11, lastQr = -1;
  const drawScreen = (left) => {
    const g = scrCanvas.getContext('2d'), W = scrCanvas.width, H = scrCanvas.height;
    const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0f3b33'); bg.addColorStop(0.45, '#081a24'); bg.addColorStop(1, '#050d1c');
    g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, W, H, 60); g.fill();
    g.fillStyle = '#e6f6ee'; g.font = '700 30px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText('9:41', 52, 76);
    g.textAlign = 'right'; g.fillText('TicketLedger', W - 48, 76); g.textAlign = 'center';
    g.fillStyle = 'rgba(255,255,255,0.05)'; g.strokeStyle = 'rgba(74,222,128,0.3)'; g.lineWidth = 2;
    g.beginPath(); g.roundRect(40, 130, W - 80, 760, 40); g.fill(); g.stroke();
    g.fillStyle = 'rgba(34,224,107,0.15)'; g.beginPath(); g.roundRect(W / 2 - 95, 168, 190, 46, 10); g.fill();
    g.fillStyle = '#22e06b'; g.font = '700 26px JetBrains Mono, monospace'; g.fillText('ADMIT ONE', W / 2, 200);
    g.fillStyle = '#ffffff'; g.font = '800 44px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText(phoneInfo.name.length > 18 ? `${phoneInfo.name.slice(0, 17)}…` : phoneInfo.name, W / 2, 272);
    g.fillStyle = 'rgba(244,244,241,0.7)'; g.font = '500 28px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText(phoneInfo.meta, W / 2, 318);
    const qs = 300, qx = W / 2 - qs / 2, qy = 360;
    g.fillStyle = '#ecfdf3'; g.beginPath(); g.roundRect(qx - 20, qy - 20, qs + 40, qs + 40, 24); g.fill();
    drawQr(g, qx, qy, qs, qrSeed, '#052e16');
    // Countdown to the next code: a bar under the QR that empties
    g.fillStyle = 'rgba(255,255,255,0.1)'; g.beginPath(); g.roundRect(qx - 20, qy + qs + 34, qs + 40, 10, 5); g.fill();
    g.fillStyle = '#22e06b'; g.beginPath(); g.roundRect(qx - 20, qy + qs + 34, (qs + 40) * (left / 4), 10, 5); g.fill();
    g.fillStyle = '#22e06b'; g.font = '700 28px JetBrains Mono, monospace'; g.fillText(`New code in ${Math.max(1, Math.ceil(left))}s`, W / 2, qy + qs + 92);
    [['Gate', '3'], ['Row', 'C'], ['Seat', '12']].forEach(([k, val], i) => {
      const x = W / 2 + (i - 1) * 120;
      g.fillStyle = 'rgba(244,244,241,0.6)'; g.font = '500 26px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText(k, x, 802);
      g.fillStyle = '#ffffff'; g.font = '800 44px Plus Jakarta Sans, system-ui, sans-serif'; g.fillText(val, x, 852);
    });
    g.textAlign = 'left';
    scrTex.needsUpdate = true;
  };
  drawScreen(4);

  let wallSlots = [], floorSlots = [];
  const layoutGrids = () => {
    const wallZ = -3, d = camera.position.z - wallZ;
    const vh = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), vw = vh * camera.aspect;
    const cw = 0.46, ch = 0.27, cols = Math.ceil(vw / cw) + 2, rows = Math.ceil(vh / ch) + 2;
    wallSlots = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) wallSlots.push([(i - (cols - 1) / 2) * cw + (j % 2) * cw * 0.5, (j - (rows - 1) / 2) * ch, wallZ]);
    const fc = Math.ceil(Math.min(16, vw * 1.6) / 0.46), fr = Math.floor(N / fc);
    floorSlots = [];
    for (let j = 0; j < fr; j++) for (let i = 0; i < fc; i++) floorSlots.push([(i - (fc - 1) / 2) * 0.46, -1.55, 3.2 - j * 0.3]);
  };

  const size = () => {
    const w = host.clientWidth || window.innerWidth, h = host.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    crowdMat.uniforms.uScale.value = (h * renderer.getPixelRatio()) / 2;
    layoutGrids();
  };
  size();
  window.addEventListener('resize', size);

  const target = { intro: reduce ? 1 : 0, lines: 0, bento: 0, shatter: 0, vortex: 0, gallery: 0, floor: 0, tunnel: 0, wallet: 0 };
  const cur = { ...target };
  const pointer = { x: 0, y: -0.2, sx: 0, sy: -0.2 };
  const onPointer = (e) => { pointer.x = (e.clientX / window.innerWidth - 0.5) * 2; pointer.y = (e.clientY / window.innerHeight - 0.5) * 2; };
  window.addEventListener('pointermove', onPointer, { passive: true });

  const screenToWorld = (x, y) => {
    const vh = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), vw = vh * camera.aspect;
    const w = host.clientWidth || window.innerWidth, h = host.clientHeight || window.innerHeight;
    return { x: (x / w - 0.5) * vw, y: (0.5 - y / h) * vh, unit: vw / w };
  };

  const dummy = new THREE.Object3D(), col = new THREE.Color(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e1 = new THREE.Euler(), v3 = new THREE.Vector3(), ballRot = new THREE.Euler(), ballQ = new THREE.Quaternion();
  // Slow device? Drop to 1× pixels once (sharpness for steady frames while scrolling)
  let slow = 0, frames = 0;
  const adapt = (dt) => {
    if (frames++ < 30 || renderer.getPixelRatio() <= 1) return;
    slow = slow * 0.95 + (dt > 1 / 42 ? 1 : 0) * 0.05;
    if (slow > 0.75) { renderer.setPixelRatio(Math.max(1, renderer.getPixelRatio() - 0.5)); slow = 0; size(); }
  };
  let flipAng = 0;
  let raf = 0, running = true, last = performance.now();
  const t0 = last;

  const frame = (now) => {
    raf = 0;
    const t = (now - t0) / 1000, dt = Math.min(0.1, (now - last) / 1000); last = now;
    // Ease towards the scroll position by time, not by frame, so slow devices keep up as quickly
    const ease = reduce ? 1 : 1 - Math.exp(-dt * 5); // soft follow: scroll jumps glide instead of snapping
    adapt(dt);
    for (const k in cur) cur[k] += (target[k] - cur[k]) * ease;
    pointer.sx += (pointer.x - pointer.sx) * 0.06; pointer.sy += (pointer.y - pointer.sy) * 0.06;
    const pRaw = cur.intro, p = clamp01((pRaw - 0.14) / 0.86), sh = cur.shatter; // 0–0.14: the splash and the zoom

    // Camera: parallax with the pointer, a short shake when the ticket breaks
    const shake = smooth(0.26, 0.29, sh) * (1 - smooth(0.29, 0.38, sh));
    camera.position.set(pointer.sx * 0.35 + Math.sin(t * 61) * shake * 0.08, -pointer.sy * 0.2 + Math.cos(t * 53) * shake * 0.08, 10);
    camera.lookAt(0, 0, 0);

    // Stadium: lights twinkle, beams sweep, the visitor's floodlight follows the pointer; fades after the hero
    const stadiumOn = 1 - smooth(0.05, 0.6, cur.lines);
    stadium.visible = stadiumOn > 0.01;
    if (stadium.visible) {
      stadium.position.set(-pointer.sx * 0.8, pointer.sy * 0.4, 0);
      // The light lands right under the pointer: a ray from the camera through it, onto the stands (z = -26)
      aimNdc.set(pointer.sx, -pointer.sy); aimRay.setFromCamera(aimNdc, camera);
      if (aimRay.ray.intersectPlane(aimPlane, aimGoal)) aimGoal.sub(stadium.position); else aimGoal.set(0, 0, -26);
      aimAt.lerp(aimGoal, 1 - Math.exp(-dt * 6));
      aimDir.copy(aimAt).sub(aimPivot.position);
      const dist = aimDir.length(); aimDir.normalize();
      aimPivot.quaternion.setFromUnitVectors(DOWN, aimDir);
      aimCone.scale.set(1, dist / aimLen, 1); aimCone.position.y = -dist / 2;
      aimCone.material.opacity = 0.2 * stadiumOn; aimPool.material.opacity = 0.14 * stadiumOn;
      aimPool.position.copy(aimAt);
      crowdMat.uniforms.uTime.value = t; crowdMat.uniforms.uOn.value = stadiumOn; crowdMat.uniforms.uAim.value.copy(aimAt);
      beams.forEach((b) => { b.pivot.rotation.set(-0.18 + Math.sin(t * 0.4 + b.phase) * 0.12, 0, b.aimX + Math.sin(t * 0.33 + b.phase) * 0.45); b.cone.material.opacity = 0.14 * stadiumOn; });
      haze.material.opacity = 0.25 * stadiumOn; pitch.material.opacity = stadiumOn;
    }

    // Hero ticket placement (before the statement lines)
    let hx = phone ? 0 : 1.7, hy = phone ? 1.0 : 0.05, hs = phone ? 0.75 : 1.05;
    let ry = Math.sin(t * 0.6) * 0.35 + pointer.sx * 0.35 + cur.lines * Math.PI * 2;
    const heroRx = -0.15 + pointer.sy * 0.15 + Math.sin(t * 0.9) * 0.04;

    // Intro, in step with the scroll: the ticket zooms in from far away → hands come in and grip → strain →
    // it tears in two → a QR code pops out of the gap → the hands carry the halves away → the hero ticket
    // appears and the QR flies onto its stub
    const zoom = smooth(0.02, 0.14, pRaw), zE = 1 - Math.pow(1 - zoom, 3);
    const enter = smooth(0.03, 0.12, p), grip = smooth(0.1, 0.16, p), tense = smooth(0.15, 0.22, p) * (1 - smooth(0.22, 0.4, p));
    const open = smooth(0.22, 0.4, p), away = smooth(0.42, 0.6, p);
    const born = smooth(0.011, 0.022, pRaw); // the small tickets have gathered in the middle: one ticket appears
    rip.visible = born > 0.001 && away < 0.999;
    if (rip.visible) {
      const whole = p < 0.22;
      intact.visible = whole; leftPivot.children[0].visible = rightPivot.children[0].visible = !whole; // the hands stay
      const shakeR = Math.sin(t * 40) * tense * 0.03;
      intact.rotation.z = whole ? Math.sin(t * 40) * tense * 0.01 : 0;
      leftPivot.rotation.set(0, open * 0.55, open * 0.5 + shakeR); leftPivot.position.set(tb[0] - open * 0.8 - away * 7, tb[1] - away * 1.2, open * 0.25);
      rightPivot.rotation.set(0, -open * 0.55, -open * 0.5 - shakeR); rightPivot.position.set(tb[0] + open * 0.8 + away * 7, tb[1] - away * 1.2, open * 0.25);
      hands.forEach((h) => {
        h.hand.position.set(h.side * (0.72 + (1 - enter) * 7), -0.04 - (1 - enter) * 1.5, -0.2);
        curlHand(h, grip);
        h.hand.visible = enter > 0.001;
      });
      // Starts flat and small where the featured stub sits on the first screen, then tilts into 3D and comes forward
      const tilt = Math.sin(zE * Math.PI); // 0 flat on the page → turned in 3D mid-way → facing you
      introQ.setFromEuler(e1.set((-0.06 + pointer.sy * 0.08) * zE + tilt * 0.55, pointer.sx * 0.15 * zE - tilt * 0.7, mix(-0.052, 0, zE)));
      rip.quaternion.copy(introQ);
      // Same spot and size as the featured stub (≈330 px wide, just below centre), then forward to full size
      const vh = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), pxW = vh / (host.clientHeight || window.innerHeight);
      rip.position.set(0, mix(-0.05 * vh, phone ? 0.2 : 0, zE), mix(0, 0, zE) + tilt * 1.5);
      rip.scale.setScalar(Math.max(0.0001, mix((330 * pxW) / TICKET.w, ripScale, zE) * easeOutBack(born)));
      const bp = bits.geometry.attributes.position, bT = clamp01((p - 0.23) / 0.3);
      bits.visible = bT > 0 && bT < 1; bits.material.opacity = 1 - bT;
      if (bits.visible) bitSeed.forEach(([x, y, vz, vx, vy], i) => bp.setXYZ(i, (tb[0] + x) * ripScale + vx * bT * (i % 2 ? 1 : -1), y * ripScale + vy * bT - 3 * bT * bT, vz * bT));
      bp.needsUpdate = true;
    } else bits.visible = false;
    const ep = embers.geometry.attributes.position;
    embers.material.opacity = (1 - smooth(0.6, 0.85, p)) * 0.8;
    embers.visible = embers.material.opacity > 0.01;
    if (embers.visible) emberSeed.forEach(([x, y, z, spd], i) => ep.setXYZ(i, x + Math.sin(t * spd + i) * 0.2, ((y + t * spd) % 8) - 4, z));
    ep.needsUpdate = true;
    const sp = sparks.geometry.attributes.position, sT = clamp01((p - 0.24) / 0.3);
    sparks.visible = sT > 0 && sT < 1; sparks.material.opacity = 1 - sT;
    if (sparks.visible) sparkSeed.forEach(([x, y, z, vx, vy, vz], i) => sp.setXYZ(i, tb[0] * ripScale + x * 0.2 + vx * sT * 0.7, y * 0.3 + vy * sT * 0.7 - 3 * sT * sT, 0.3 + vz * sT * 0.5));
    sp.needsUpdate = true;
    const assembled = p >= 0.5;

    // Hero ticket: appears as the halves leave, spins through the lines, settles into the bento
    hs *= easeOutBack(smooth(0.5, 0.66, p));
    const toCentre = smooth(0, 0.35, cur.lines);
    hx = mix(hx, 0, toCentre); hy = mix(hy, 0, toCentre); hs *= mix(1, phone ? 0.85 : 0.82, toCentre);
    const rect = getCoreRect?.();
    if (rect && cur.bento > 0) {
      const c = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const fit = Math.min(rect.width * 0.78, rect.height * 1.3) * c.unit / TICKET.w;
      const k = smooth(0.05, 0.4, cur.bento) * (1 - smooth(0.72, 1, cur.bento));
      hx = mix(hx, c.x, k); hy = mix(hy, c.y, k); hs = mix(hs, fit, k);
      if (cur.bento > 0.72) { const k2 = smooth(0.72, 1, cur.bento); hs = mix(hs, ripScale, k2); ry = mix(ry, 0, k2); }
    }
    if (sh > 0.002) hs = 0; // the shattering ticket takes over (and the hero ticket does not come back)
    heroRig.position.set(hx, hy + Math.sin(t * 1.2) * 0.05, 0);
    heroRig.scale.setScalar(Math.max(0.0001, hs));
    // On the hero screen the ticket turns over in a sequence: front (3 s) → turn → the event on its back (3 s) → turn back
    // One more scroll on the hero screen turns the ticket over to the event on its back (and scrolling up turns it
    // back); it turns to the front again as the statement lines start
    // Extra scroll on the hero screen: the ticket turns over and moves to the bottom-right corner (the event on its
    // back, "Coming up"); the next scroll turns it back to its front and returns it, all before the hero ends
    const showBack = reduce || cur.lines > 0.002 ? 0 : smooth(0.78, 0.86, p) * (1 - smooth(0.91, 0.98, p));
    flipAng = Math.PI * showBack;
    hero.material[2] = showBack > 0.001 ? heroEventBack : heroLogoBack; // the event only on the hero flip
    if (showBack > 0 && cur.lines < 0.001) {
      const vw = window.innerWidth, vh = window.innerHeight;
      const wide = Math.min(phone ? vw * 0.8 : 420, vw * 0.8);
      const c = screenToWorld(phone ? vw / 2 : vw - wide / 2 - 64, phone ? vh - wide * 0.28 - 40 : vh - wide * 0.28 - 56);
      hx = mix(hx, c.x, showBack); hy = mix(hy, c.y, showBack); hs = mix(hs, (wide * c.unit) / TICKET.w, showBack);
      heroRig.position.set(hx, hy + Math.sin(t * 1.2) * 0.05, 0); heroRig.scale.setScalar(Math.max(0.0001, hs));
    }
    heroRig.rotation.set(heroRx, ry + flipAng, 0.05 + Math.sin(flipAng) * 0.08);
    heroRig.visible = hs > 0.002;

    // The QR: pops out of the tear, then flies onto the hero ticket's stub and rides along with it
    const qrIn = easeOutBack(smooth(0.26, 0.42, p)), fly = smooth(0.6, 0.76, p), fe = fly * fly * (3 - 2 * fly);
    qrStart.p.set(tb[0] * ripScale, phone ? 0.2 : 0, 0.4);
    qrStart.q.setFromEuler(e1.set(Math.sin(t * 1.3) * 0.12, Math.sin(t * 0.9) * 0.4, Math.sin(t * 0.7) * 0.06));
    qrStart.s.set(1, 1, 1).multiplyScalar(Math.max(0.0001, qrIn * 0.75 * ripScale));
    heroRig.updateMatrixWorld(true);
    qrM.multiplyMatrices(heroRig.matrixWorld, qrLocal).decompose(qrEnd.p, qrEnd.q, qrEnd.s);
    qr.position.lerpVectors(qrStart.p, qrEnd.p, fe);
    if (fe > 0 && fe < 1) qr.position.y += Math.sin(fe * Math.PI) * 0.8; // an arc on the way
    qr.quaternion.slerpQuaternions(qrStart.q, qrEnd.q, fe);
    qr.scale.lerpVectors(qrStart.s, qrEnd.s, fe);
    qr.visible = qrIn > 0.001 && (fe < 1 || heroRig.visible) && sh < 0.002;
    qrGlow.material.opacity = Math.min(1, qrIn) * (1 - fe) * 0.9;
    heroRig.visible = hs > 0.002;

    // The ball of tickets turns as one (shared by the chunks and the mini tickets)
    const v = cur.vortex;
    ballQ.setFromEuler(ballRot.set(0.25 + Math.sin(t * 0.3) * 0.15, t * 0.35 + sh * 2 + v * 3, 0));

    // Shatter: cracks glow → stub rips off → body breaks into chunks → the chunks join the ball of tickets
    const toBall = smooth(0.34, 0.72, sh), vb = smooth(0, 0.25, v), chunkGone = smooth(0.5, 0.85, v);
    shatter.visible = sh > 0.002 && chunkGone < 1;
    if (shatter.visible) {
      const crack = smooth(0.03, 0.2, sh);
      faceMat.emissiveIntensity = crack * 2.6 * (1 - smooth(0.32, 0.46, sh));
      edgeMat.emissiveIntensity = 0.18 + crack * 0.8;
      const stubT = smooth(0.1, 0.4, sh);
      stubPivot.rotation.set(stubT * 1.6, -stubT * 2.4, -stubT * 0.9);
      stubPivot.position.set(TICKET.cut + stubT * 3.2, TICKET.h / 2 + stubT * 1.8, stubT * 2);
      stubPivot.visible = sh < 0.45;
      const broken = sh >= 0.28;
      bodyMesh.visible = !broken;
      const st = smooth(0.28, 0.52, sh), stE = 1 - Math.pow(1 - st, 2);
      chunkEdge.emissiveIntensity = 1.6 * (1 - st * 0.5);
      const rs = ticketRig.scale.x;
      for (const c of chunks) {
        c.m.visible = broken;
        if (!broken) continue;
        const d = stE * c.speed;
        let x = c.cx + c.dir.x * d, y = c.cy + c.dir.y * d, z = c.dir.z * d;
        // into the ball (world → the rig's local units)
        v3.copy(c.ball).applyQuaternion(ballQ).divideScalar(rs);
        x = mix(x, v3.x, toBall); y = mix(y, v3.y, toBall); z = mix(z, v3.z, toBall);
        if (v > 0.001) {
          const a = c.a + v * 7 + t * 0.12, zz = -12 + ((c.z * 14 + v * 9) % 14);
          x = mix(x, (Math.cos(a) * c.r) / rs, vb); y = mix(y, (Math.sin(a) * c.r * 0.72) / rs, vb); z = mix(z, zz / rs, vb);
        }
        c.m.position.set(x, y, z);
        c.m.quaternion.setFromAxisAngle(c.axis, st * c.spin + toBall * t * 0.6);
        c.m.scale.setScalar(Math.max(0.0001, mix(1, 0.3, toBall) * (1 - chunkGone)));
      }
      faceMat.opacity = edgeMat.opacity = backMat.opacity = chunkEdge.opacity = 1;
      flash.material.opacity = smooth(0.26, 0.28, sh) * (1 - smooth(0.28, 0.36, sh)) * 0.9;
      ticketRig.rotation.set((-0.15 + pointer.sy * 0.1) * (1 - toBall), pointer.sx * 0.15 * (1 - toBall), 0.05 * (1 - toBall));
    }

    // Mini tickets: they gather into a ball from the broken chunks, burst into the vortex, form the wall, the floor
    const ballIn = smooth(0.34, 0.72, sh), wallMix = smooth(0.62, 1, v), floorMix = 0, gone = smooth(0.02, 0.32, cur.floor);
    minis.visible = (ballIn > 0.001 || v > 0.001) && gone < 1;
    vortexGlow.material.opacity = smooth(0.05, 0.3, v) * (1 - wallMix) * 0.9;
    if (minis.visible) {
      const b = smooth(0, 0.25, v), drift = cur.gallery * 0.6;
      const bE = 1 - Math.pow(1 - ballIn, 3);
      for (let i = 0; i < N; i++) {
        const s = seeds[i];
        // Ball (from the chunks): start on the ticket, gather into the spinning ball
        v3.copy(s.ball).applyQuaternion(ballQ);
        let x = mix(s.from.x, v3.x, bE), y = mix(s.from.y, v3.y, bE), zz = mix(s.from.z, v3.z, bE);
        e1.set(s.rot.x + t * 0.2, s.rot.y + t * 0.15, s.rot.z); q1.setFromEuler(e1);
        let scale = ballIn;
        if (v > 0.001) {
          const a = s.a + v * 7 + t * 0.12, z = -12 + ((s.z * 14 + v * 9) % 14);
          x = mix(x, Math.cos(a) * s.r, b); y = mix(y, Math.sin(a) * s.r * 0.72, b); zz = mix(zz, z, b);
          e1.set(s.spin.x * (v + t * 0.1), s.spin.y * (v + t * 0.1), s.spin.z * v); q2.setFromEuler(e1); q1.slerp(q2, b);
          scale = 1;
        }
        const ws = wallSlots[i], fs = floorSlots[i];
        if (wallMix > 0) {
          if (ws) { x = mix(x, ws[0] + drift, wallMix); y = mix(y, ws[1], wallMix); zz = mix(zz, ws[2] + Math.sin(s.tw + t) * 0.06, wallMix); } else scale *= 1 - wallMix;
          e1.set(Math.sin(s.tw + t * 0.7) * 0.12, Math.cos(s.tw + t * 0.6) * 0.14, 0); q2.setFromEuler(e1); q1.slerp(q2, wallMix);
        }
        if (floorMix > 0) {
          if (fs) { x = mix(x, fs[0], floorMix); y = mix(y, fs[1], floorMix); zz = mix(zz, fs[2], floorMix); if (!ws) scale = mix(scale, 1, floorMix); } else scale *= 1 - floorMix;
          e1.set(-Math.PI / 2, 0, 0); q2.setFromEuler(e1); q1.slerp(q2, floorMix);
        }
        scale *= 1 - gone;
        dummy.position.set(x, y, zz); dummy.quaternion.copy(q1); dummy.scale.setScalar(Math.max(0.0001, scale));
        dummy.updateMatrix(); minis.setMatrixAt(i, dummy.matrix);
        col.copy(s.color).multiplyScalar(0.78 + 0.22 * Math.sin(s.tw + t * 1.7 + x * 0.8)); minis.setColorAt(i, col);
      }
      minis.instanceMatrix.needsUpdate = true; minis.instanceColor.needsUpdate = true;
    }

    // Seat stand: rows rise one after another as the section comes in, and leave with the finale
    const fl = cur.floor, seatOut = smooth(0.0, 0.4, cur.tunnel);
    seatsMesh.visible = fl > 0.02 && fl < 0.9 && seatOut < 1;
    const one = smooth(0.74, 0.86, fl) * (1 - smooth(0.95, 1, fl));
    bigSeat.visible = one > 0.002; seatGlow.material.opacity = one * 0.6;
    bigSeat.scale.setScalar(Math.max(0.0001, easeOutBack(clamp01(one)) * (phone ? 1.8 : 2.4)));
    bigSeat.rotation.set(0.15, t * 0.6, 0); bigSeat.position.set(0, -1.1 + Math.sin(t * 1.2) * 0.06, 1.2);
    if (seatsMesh.visible) {
      seatInfo.forEach((si, k) => {
        const rise = smooth(0.02 + si.j * 0.016, 0.18 + si.j * 0.016, fl) * (1 - seatOut);
        // …then every seat flies into one: the seat that's yours
        const mg = smooth(0.5 + si.d * 0.12, 0.72 + si.d * 0.12, fl), mE = mg * mg;
        dummy.position.set(mix(si.x, 0, mE), mix(si.y - (1 - rise) * 3, -0.9, mE), mix(si.z, 1.2, mE));
        dummy.rotation.set(0, -si.x * 0.03 * (1 - mE) + mE * 3, 0);
        dummy.scale.setScalar(Math.max(0.0001, rise * 0.72 * (1 - mE * 0.85)));
        dummy.updateMatrix(); seatsMesh.setMatrixAt(k, dummy.matrix);
        col.copy(si.tier).multiplyScalar(si.mine ? 1.4 + 0.4 * Math.sin(t * 4 + si.ph) : 0.55 + 0.12 * Math.sin(t * 1.3 + si.ph + si.x));
        seatsMesh.setColorAt(k, col);
      });
      seatsMesh.instanceMatrix.needsUpdate = true; seatsMesh.instanceColor.needsUpdate = true;
    }

    // Wallet phone: sits on its slot in the wallet section, tilts with the scroll and the pointer
    const pr = getPhoneRect?.(), wl = cur.wallet;
    phoneRig.visible = Boolean(pr) && wl > 0.01 && wl < 0.99 && pr.bottom > 0 && pr.top < window.innerHeight;
    if (phoneRig.visible) {
      const c = screenToWorld(pr.left + pr.width / 2, pr.top + pr.height / 2);
      const s = (pr.height * c.unit) / 3.3;
      phoneRig.position.set(c.x, c.y + Math.sin(t * 1.1) * 0.06, 0);
      phoneRig.scale.setScalar(s * (0.85 + 0.15 * smooth(0.05, 0.35, wl)));
      phoneRig.rotation.set(0.12 - (wl - 0.5) * 0.35 + pointer.sy * 0.1, -0.42 + (wl - 0.5) * 0.7 + pointer.sx * 0.2, 0.04);
      const cycle = 4, left = cycle - (t % cycle), n = Math.floor(t / cycle);
      if (n !== lastQr) { lastQr = n; qrSeed = 11 + (n % 50) * 7; }
      if (Math.floor(left * 2) !== drawScreen.k) { drawScreen.k = Math.floor(left * 2); drawScreen(left); }
    }

    renderer.render(scene, camera);
    if (running && !reduce && !document.hidden) raf = requestAnimationFrame(frame);
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const onVis = () => { if (!document.hidden) kick(); };
  document.addEventListener('visibilitychange', onVis);
  kick();

  return {
    setProgress(name, value) { target[name] = value; if (reduce) kick(); },
    setBackEvent,
    setPhoneEvent(info) { phoneInfo = info; drawScreen(4); },
    kick,
    dispose() {
      running = false; cancelAnimationFrame(raf);
      window.removeEventListener('resize', size);
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVis);
      scene.traverse((o) => { o.geometry?.dispose?.(); (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach((m) => { m.map?.dispose?.(); m.dispose?.(); }); });
      disposables.forEach((d) => d.dispose?.());
      pmrem.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    },
  };
}
