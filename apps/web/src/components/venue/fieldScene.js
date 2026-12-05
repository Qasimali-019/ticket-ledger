import * as THREE from 'three';
import { canvasTex } from './scene3dUtils';

/**
 * Playing areas for the 3D stadium other than the cricket oval (football, hockey). Each builder draws into `g`, a group already
 * centred on the organizer's feature and turned to its rotation, so x runs along the feature's width and z
 * along its depth. `rx` / `rz` are half the feature's width / depth in world units.
 */

/** Flat strip of line paint from (x1, z1) to (x2, z2). */
function stripe(g, mat, lw, x1, z1, x2, z2, y) {
  const len = Math.hypot(x2 - x1, z2 - z1);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(len, lw).rotateX(-Math.PI / 2), mat);
  m.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
  m.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
  m.receiveShadow = true;
  g.add(m);
}

/** Painted arc around (x, z), radius r, from angle a0 over da (radians, measured from +x towards +z). */
function arcLine(g, mat, lw, x, z, r, a0, da, y) {
  // RingGeometry lies in XY; after rotateX(-90°) its +y becomes -z, so angles are mirrored
  const m = new THREE.Mesh(new THREE.RingGeometry(r - lw / 2, r + lw / 2, Math.max(12, Math.ceil(Math.abs(da) * 24)), 1, -a0 - da, da).rotateX(-Math.PI / 2), mat);
  m.position.set(x, y, z);
  m.receiveShadow = true;
  g.add(m);
}

function spot(g, mat, r, x, z, y) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 16).rotateX(-Math.PI / 2), mat);
  m.position.set(x, y, z);
  g.add(m);
}

/** White mesh goal net: a fine grid on a transparent texture. */
function netMaterial() {
  const tex = canvasTex(128, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 3;
    for (let i = 0; i <= 8; i++) { const p = (i * w) / 8; c.beginPath(); c.moveTo(p, 0); c.lineTo(p, h); c.stroke(); c.beginPath(); c.moveTo(0, p); c.lineTo(w, p); c.stroke(); }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 3);
  return new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 0.8 });
}

/** Long side of the feature along x: turns `g`'s content a quarter turn when the feature is deeper than wide. */
function alongLength(g, rx, rz) {
  const inner = new THREE.Group();
  if (rz > rx) { inner.rotation.y = Math.PI / 2; [rx, rz] = [rz, rx]; }
  g.add(inner);
  return { inner, rx, rz };
}

/**
 * Playing surface filling the feature (half sizes rx × rz): `n` stripes along the length over the playing area
 * (half sizes hx × hz), and the `surround` colour (run-off) around it.
 */
function turf(inner, rx, rz, hx, hz, n, [a, b], surround = a) {
  const tex = canvasTex(1024, 512, (c, w, h) => {
    c.fillStyle = surround; c.fillRect(0, 0, w, h);
    const x0 = (w * (rx - hx)) / (2 * rx), bw = (w * hx) / rx / n;
    const y0 = (h * (rz - hz)) / (2 * rz), bh = (h * hz) / rz;
    for (let i = 0; i < n; i++) { c.fillStyle = i % 2 ? a : b; c.fillRect(x0 + i * bw, y0, bw + 1, bh); }
    for (let k = 0; k < 9000; k++) { c.fillStyle = `rgba(${k % 2 ? '255,255,255' : '0,30,0'},0.035)`; c.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(rx * 2, rz * 2).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  m.position.y = 0.03; m.receiveShadow = true; inner.add(m);
  return m;
}

/** Dashed arc: dashes of `dash` length with equal gaps, centred on the arc. */
function dashedArc(g, mat, lw, x, z, r, a0, da, dash, y) {
  const step = (dash * 2) / r, n = Math.max(1, Math.floor(da / step));
  const pad = (da - n * step + step / 2) / 2;
  for (let i = 0; i < n; i++) arcLine(g, mat, lw, x, z, r, a0 + pad + i * step, dash / r, y);
}

/**
 * A goal at each end (x = ±hx), opening towards the middle: posts, crossbar, ground frame and a net sloping
 * back. `boards` adds a hockey goal's backboard and sideboards (height in world units).
 */
function addGoals(inner, hx, { gw, gh, gd, pr, boards = 0 }, mats) {
  const net = netMaterial();
  const boardMat = boards ? new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.7 }) : null;
  for (const s of [-1, 1]) {
    const goal = new THREE.Group(); goal.position.x = s * hx; goal.rotation.y = s > 0 ? 0 : Math.PI; inner.add(goal);
    const bar = (len, x, yy, z, axis) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(pr, pr, len, 10), mats.white);
      if (axis === 'z') m.rotation.x = Math.PI / 2; else if (axis === 'x') m.rotation.z = Math.PI / 2;
      m.position.set(x, yy, z); m.castShadow = true; goal.add(m);
    };
    for (const z of [-gw / 2, gw / 2]) { bar(gh, 0, gh / 2, z); bar(gd, gd / 2, 0.02, z, 'x'); }
    bar(gw + pr * 2, 0, gh, 0, 'z');
    bar(gw, gd, 0.02, 0, 'z');
    const back = gd, top = gh, low = boards ? 0.85 : 0.55;
    const pos = [];
    const q = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    q([0, top, -gw / 2], [0, top, gw / 2], [back, top * low, gw / 2], [back, top * low, -gw / 2]);
    q([back, top * low, -gw / 2], [back, top * low, gw / 2], [back, 0, gw / 2], [back, 0, -gw / 2]);
    for (const z of [-gw / 2, gw / 2]) q([0, 0, z], [0, top, z], [back, top * low, z], [back, 0, z]);
    const uv = [];
    for (let i = 0; i < pos.length; i += 3) uv.push(pos[i + 2] / gw + pos[i] / gw, pos[i + 1] / gh);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    goal.add(new THREE.Mesh(geo, net));
    if (boards) {
      const t = Math.max(pr * 0.8, 0.03);
      const bb = new THREE.Mesh(new THREE.BoxGeometry(t, boards, gw), boardMat); bb.position.set(back, boards / 2, 0); bb.castShadow = true; goal.add(bb);
      for (const z of [-gw / 2, gw / 2]) { const sb = new THREE.Mesh(new THREE.BoxGeometry(back, boards, t), boardMat); sb.position.set(back / 2, boards / 2, z); sb.castShadow = true; goal.add(sb); }
    }
  }
}

/** A flag on a thin pole at each corner of the playing area. */
function cornerFlags(inner, hx, hz, fh, color, mats) {
  const flagMat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide });
  for (const x of [-hx, hx]) for (const z of [-hz, hz]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(fh * 0.015, fh * 0.015, fh, 6), mats.white);
    pole.position.set(x, fh / 2, z); pole.castShadow = true; inner.add(pole);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(fh * 0.3, fh * 0.22), flagMat);
    flag.position.set(x + fh * 0.15, fh * 0.88, z); inner.add(flag);
  }
}

/**
 * A football pitch to FIFA proportions (105 × 68 m) fitted inside the feature, with mowing stripes, the full
 * markings, goals with nets and corner flags. The grass beyond the touchlines is the run-off.
 */
export function buildFootballPitch(g, rx, rz, mats) {
  // The long side follows the longer side of the feature the organizer drew
  let inner;
  ({ inner, rx, rz } = alongLength(g, rx, rz));
  const u = Math.min((rx * 2 * 0.92) / 105, (rz * 2 * 0.9) / 68); // world units per metre
  const hx = 52.5 * u, hz = 34 * u;
  turf(inner, rx, rz, hx, rz, 14, ['#3c9a3a', '#48ab44']); // mowing bands along the length, as on a match day

  const y = 0.06, lw = Math.max(0.12 * u, 0.05), L = mats.line;
  // Touchlines, goal lines and the halfway line
  stripe(inner, L, lw, -hx, -hz, hx, -hz, y); stripe(inner, L, lw, -hx, hz, hx, hz, y);
  stripe(inner, L, lw, -hx, -hz, -hx, hz, y); stripe(inner, L, lw, hx, -hz, hx, hz, y);
  stripe(inner, L, lw, 0, -hz, 0, hz, y);
  arcLine(inner, L, lw, 0, 0, 9.15 * u, 0, Math.PI * 2, y);
  spot(inner, L, 0.25 * u, 0, 0, y);
  const arcHalf = Math.acos(5.5 / 9.15); // the "D" is the part of the 9.15 m circle outside the penalty area
  for (const s of [-1, 1]) {
    const gx = s * hx;
    // Penalty area (16.5 m deep, 40.32 m wide) and goal area (5.5 m, 18.32 m)
    for (const [d, w] of [[16.5, 40.32], [5.5, 18.32]]) {
      const ix = gx - s * d * u, wz = (w / 2) * u;
      stripe(inner, L, lw, gx, -wz, ix, -wz, y); stripe(inner, L, lw, gx, wz, ix, wz, y); stripe(inner, L, lw, ix, -wz, ix, wz, y);
    }
    const px = gx - s * 11 * u;
    spot(inner, L, 0.2 * u, px, 0, y);
    arcLine(inner, L, lw, px, 0, 9.15 * u, s > 0 ? Math.PI - arcHalf : -arcHalf, arcHalf * 2, y);
    for (const z of [-hz, hz]) arcLine(inner, L, lw, gx, z, 1 * u, s > 0 ? (z > 0 ? Math.PI : Math.PI / 2) : (z > 0 ? -Math.PI / 2 : 0), Math.PI / 2, y);
  }

  // Goals: posts and crossbar 7.32 × 2.44 m on the goal line, a net sloping back 2 m
  addGoals(inner, hx, { gw: 7.32 * u, gh: 2.44 * u, gd: 2 * u, pr: Math.max(0.06 * u, 0.04) }, mats);

  cornerFlags(inner, hx, hz, Math.max(1.5 * u, 0.8), 0xf5c400, mats);
}

/**
 * A field hockey pitch to FIH proportions (91.4 × 55 m) on blue turf with a green run-off: the 23 m lines,
 * shooting circles with their dashed outer circles, penalty spots, boarded goals with nets and corner flags.
 */
export function buildHockeyPitch(g, rx, rz, mats) {
  let inner;
  ({ inner, rx, rz } = alongLength(g, rx, rz));
  const u = Math.min((rx * 2 * 0.94) / 91.4, (rz * 2 * 0.9) / 55);
  const hx = 45.7 * u, hz = 27.5 * u;
  turf(inner, rx, rz, hx, hz, 12, ['#1d6db5', '#2479c4'], '#2f8a3e');

  const y = 0.06, lw = Math.max(0.075 * u, 0.05), L = mats.line;
  // Sidelines, backlines, centre line and the 23 m lines
  stripe(inner, L, lw, -hx, -hz, hx, -hz, y); stripe(inner, L, lw, -hx, hz, hx, hz, y);
  stripe(inner, L, lw, -hx, -hz, -hx, hz, y); stripe(inner, L, lw, hx, -hz, hx, hz, y);
  for (const x of [0, -hx + 22.9 * u, hx - 22.9 * u]) stripe(inner, L, lw, x, -hz, x, hz, y);
  const post = 1.83 * u;
  for (const s of [-1, 1]) {
    const gx = s * hx;
    // Shooting circle: a quarter circle of 14.63 m from each post, joined by a straight 3.66 m line;
    // the dashed circle 5 m outside it
    for (const [r, dashed] of [[14.63 * u, false], [19.63 * u, true]]) {
      for (const zs of [-1, 1]) {
        const a0 = s > 0 ? (zs > 0 ? Math.PI / 2 : Math.PI) : (zs > 0 ? 0 : -Math.PI / 2);
        if (dashed) dashedArc(inner, L, lw, gx, zs * post, r, a0, Math.PI / 2, 3 * u, y);
        else arcLine(inner, L, lw, gx, zs * post, r, a0, Math.PI / 2, y);
      }
      if (!dashed) stripe(inner, L, lw, gx - s * r, -post, gx - s * r, post, y);
    }
    spot(inner, L, 0.15 * u, gx - s * 6.475 * u, 0, y);
  }

  // Goals: 3.66 × 2.14 m, 1.2 m deep, with 46 cm backboard and sideboards
  addGoals(inner, hx, { gw: 3.66 * u, gh: 2.14 * u, gd: 1.2 * u, pr: Math.max(0.05 * u, 0.035), boards: 0.46 * u }, mats);
  cornerFlags(inner, hx, hz, Math.max(1.2 * u, 0.7), 0xf97316, mats);
}

/**
 * A kabaddi court (13 × 10 m, lobbies included) on a raised mat with an apron: end lines, the mid line, both
 * baulk and bonus lines, and the lobby strips along the sides. Sits in the indoor arena (arenaScene.js).
 */
export function buildCourt(g, rx, rz, mats) {
  let inner;
  ({ inner, rx, rz } = alongLength(g, rx, rz));
  const u = Math.min((rx * 2 * 0.8) / 13, (rz * 2 * 0.8) / 10);
  const hx = 6.5 * u, hz = 5 * u, lobby = 1 * u, mh = Math.max(0.08 * u, 0.06); // mat thickness
  const mat = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
  const slab = (w, d, h, color, y, z = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color)); m.position.set(0, y + h / 2, z); m.receiveShadow = true; m.castShadow = true; inner.add(m); return m; };
  slab(rx * 2, rz * 2, mh, 0x1e3a6e, 0.01); // apron over the whole feature
  slab(hx * 2, (hz - lobby) * 2, 0.02, 0xe07b2a, 0.01 + mh); // playing area
  for (const s of [-1, 1]) slab(hx * 2, lobby, 0.02, 0x1f63b0, 0.01 + mh, s * (hz - lobby / 2)); // lobbies

  const y = 0.01 + mh + 0.03, lw = Math.max(0.05 * u, 0.04), L = mats.line;
  stripe(inner, L, lw, -hx, -hz, hx, -hz, y); stripe(inner, L, lw, -hx, hz, hx, hz, y);
  stripe(inner, L, lw, -hx, -hz, -hx, hz, y); stripe(inner, L, lw, hx, -hz, hx, hz, y);
  for (const z of [-(hz - lobby), hz - lobby]) stripe(inner, L, lw, -hx, z, hx, z, y); // lobby lines
  stripe(inner, L, lw * 1.6, 0, -hz, 0, hz, y); // mid line
  for (const s of [-1, 1]) {
    stripe(inner, L, lw, s * 3.75 * u, -(hz - lobby), s * 3.75 * u, hz - lobby, y); // baulk line
    stripe(inner, L, lw, s * 4.75 * u, -(hz - lobby), s * 4.75 * u, hz - lobby, y); // bonus line
  }
  // Team benches behind the end lines
  const bench = mat(0x2b2f36);
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.5 * u, 0.45 * u, 6 * u), bench);
    b.position.set(s * Math.min(rx - 0.4 * u, hx + 2.5 * u), 0.01 + mh + 0.225 * u, 0); b.castShadow = true; inner.add(b);
  }
}

/** A round bar from a to b (THREE.Vector3), for ropes and rails. */
function rod(g, a, b, r, mat) {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  m.castShadow = true;
  g.add(m);
  return m;
}

/**
 * A boxing ring for the indoor arena: raised platform with a printed skirt, canvas with the logo, corner posts
 * (red, blue and two white neutral corners) with pads, four ropes, steps at the red and blue corners and an
 * officials' table at ringside. Its footprint follows the organizer's feature; heights are at the scene's human
 * scale (seats are drawn 1.5× life size), so the ring stands as high as people around it expect.
 * Returns the height of the canvas, which the seat views look towards.
 */
export function buildRing(g, rx, rz, mats) {
  const half = Math.min(rx, rz) * 0.7; // platform half size; the rest of the feature is ringside floor
  const H = 1.5, inset = half * 0.12, q = half - inset; // canvas height, ropes' square half size
  const k = 1.5; // world units per metre for heights

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(rx * 2, rz * 2).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1b1d24, roughness: 0.9 }));
  floor.position.y = 0.012; floor.receiveShadow = true; g.add(floor);

  const skirtTex = canvasTex(1024, 128, (c, w, h) => {
    c.fillStyle = '#101828'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#00ed72'; c.fillRect(0, 0, w, 8); c.fillRect(0, h - 8, w, 8);
    c.fillStyle = '#ffffff'; c.font = '800 64px system-ui, Segoe UI, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('TICKETLEDGER', w / 2, h / 2 + 3);
  });
  const canvasTop = canvasTex(1024, 1024, (c, w, h) => {
    c.fillStyle = '#d7dde6'; c.fillRect(0, 0, w, h);
    for (let n = 0; n < 6000; n++) { c.fillStyle = `rgba(${n % 2 ? '255,255,255' : '40,50,70'},0.05)`; c.fillRect(Math.random() * w, Math.random() * h, 3, 3); }
    c.strokeStyle = 'rgba(16,24,40,0.85)'; c.lineWidth = 14; c.beginPath(); c.arc(w / 2, h / 2, w * 0.17, 0, Math.PI * 2); c.stroke();
    c.fillStyle = '#16a34a'; c.font = '800 64px system-ui, Segoe UI, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('TICKET', w / 2, h / 2 - 34); c.fillStyle = '#101828'; c.fillText('LEDGER', w / 2, h / 2 + 36);
  });
  const skirt = new THREE.MeshStandardMaterial({ map: skirtTex, roughness: 0.8 });
  const top = new THREE.MeshStandardMaterial({ map: canvasTop, roughness: 0.85 });
  const platform = new THREE.Mesh(new THREE.BoxGeometry(half * 2, H, half * 2), [skirt, skirt, top, skirt, skirt, skirt]);
  platform.position.y = H / 2; platform.castShadow = true; platform.receiveShadow = true; g.add(platform);

  // Corner posts with pads: red and blue corners opposite each other, white neutral corners between
  const corners = [[-q, -q, 0xdc2626], [q, -q, 0xf1f5f9], [q, q, 0x1d4ed8], [-q, q, 0xf1f5f9]];
  const postH = 1.6 * k;
  for (const [x, z, color] of corners) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09 * k, 0.09 * k, postH, 12), mats.metal);
    post.position.set(x, H + postH / 2, z); post.castShadow = true; g.add(post);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.28 * k, 1.25 * k, 0.28 * k), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
    pad.position.set(x - Math.sign(x) * 0.12 * k, H + 0.75 * k, z - Math.sign(z) * 0.12 * k); pad.rotation.y = Math.PI / 4; pad.castShadow = true; g.add(pad);
  }
  // Four ropes (the top one red), held by the posts
  const ropeWhite = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
  const ropeRed = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
  [0.4, 0.8, 1.2, 1.5].forEach((hm, i) => {
    const y = H + hm * k, mat = i === 3 ? ropeRed : ropeWhite;
    for (let c = 0; c < 4; c++) {
      const [ax, az] = corners[c], [bx, bz] = corners[(c + 1) % 4];
      rod(g, new THREE.Vector3(ax, y, az), new THREE.Vector3(bx, y, bz), 0.035 * k, mat);
    }
  });

  // Steps up at the red and blue corners
  const stepMat = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.7 });
  for (const s of [-1, 1]) {
    const steps = new THREE.Group(); steps.position.set(s * (half + 0.5 * k), 0, s * (half - 0.9 * k)); g.add(steps);
    for (let i = 0; i < 3; i++) {
      const h = (H * (i + 1)) / 3;
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.35 * k, h, 1.1 * k), stepMat);
      st.position.set(-s * (i - 1) * 0.35 * k, h / 2, 0); st.castShadow = true; st.receiveShadow = true; steps.add(st);
    }
  }
  // Officials' table along one side, between the ring and the ringside seats
  const gap = Math.min(rx, rz) - half;
  if (gap > 1.2 * k) {
    const tw = half * 1.1, tz = half + gap * 0.55;
    const table = new THREE.Mesh(new THREE.BoxGeometry(tw, 0.75 * k, 0.6 * k), new THREE.MeshStandardMaterial({ color: 0x101828, roughness: 0.6 }));
    table.position.set(0, 0.375 * k, tz); table.castShadow = true; g.add(table);
    const bell = new THREE.Mesh(new THREE.SphereGeometry(0.14 * k, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mats.gold);
    bell.position.set(tw * 0.38, 0.75 * k, tz); g.add(bell);
  }
  return H;
}
