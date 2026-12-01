import * as THREE from 'three';
import { canvasTex } from './scene3dUtils';

/**
 * Indoor arena for the 3D view (venue3dKind 'arena'): courts and boxing rings. Like the stadium, the stands
 * come from the organizer's sections and the playing area from the plan's feature (fieldScene.js); this file
 * builds the building around them, sized to the sections: floor, walls, ceiling, a centre-hung scoreboard
 * and the show lights.
 *
 * Walls and ceiling are one-sided, facing in: from outside (the overview above) they are not drawn, so the
 * camera looks straight in; from a seat they close the room.
 */

const wallTex = () => canvasTex(512, 512, (g, w, h) => {
  g.fillStyle = '#1a1f27'; g.fillRect(0, 0, w, h);
  // Acoustic panels above, a dark plinth below, a lit ribbon between them
  for (let x = 0; x < w; x += 64) {
    const gr = g.createLinearGradient(x, 0, x + 64, 0);
    gr.addColorStop(0, '#1c222b'); gr.addColorStop(0.5, '#29313c'); gr.addColorStop(1, '#1c222b');
    g.fillStyle = gr; g.fillRect(x + 3, 8, 58, h * 0.6);
  }
  g.fillStyle = '#0f1318'; g.fillRect(0, h * 0.72, w, h * 0.28);
});

const ribbonTex = () => canvasTex(1024, 64, (g, w, h) => {
  g.fillStyle = '#04140c'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#00ed72'; g.font = '800 40px system-ui, Segoe UI, Arial, sans-serif'; g.textBaseline = 'middle';
  for (let x = 20; x < w; x += 340) g.fillText('TICKETLEDGER', x, h / 2 + 2);
});

const ceilingTex = () => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#14181e'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#2c333d'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke(); // truss bracing
  g.strokeRect(0, 0, w, h);
  const r = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, 22); r.addColorStop(0, '#f4f8ff'); r.addColorStop(0.5, 'rgba(220,232,255,0.5)'); r.addColorStop(1, 'rgba(220,232,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, h);
});

/** Scoreboard face: the event's name, venue and date (there is no live score feed). */
function boardTex(board) {
  return canvasTex(1024, 640, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#0b1220'); gr.addColorStop(1, '#101a30');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#16a34a'; g.lineWidth = 12; g.strokeRect(6, 6, w - 12, h - 12);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#86efac'; g.font = '700 46px system-ui, Segoe UI, Arial, sans-serif'; g.fillText('TICKETLEDGER', w / 2, 80);
    const fit = (t, size, y) => { g.font = `800 ${size}px system-ui, Segoe UI, Arial, sans-serif`; g.fillText(t, w / 2, y, w - 80); };
    const [a, b] = String(board?.name || '').split(/\s+vs\.?\s+/i);
    g.fillStyle = '#fff';
    if (b) { fit(a.toUpperCase(), 84, 210); g.fillStyle = '#94a3b8'; fit('VS', 46, 300); g.fillStyle = '#fff'; fit(b.toUpperCase(), 84, 390); }
    else fit(String(board?.name || 'Welcome').toUpperCase(), 80, 300);
    g.fillStyle = '#cbd5e1'; g.font = '500 40px system-ui, Segoe UI, Arial, sans-serif';
    g.fillText([board?.venue, board?.when].filter(Boolean).join('  ·  '), w / 2, 540, w - 80);
  });
}

/**
 * The building around the stands. `sections` are Venue3D's built sections (world boxes), `centre` the
 * world point over the playing area. Returns the show spotlights and the materials that glow.
 */
export function buildArenaShell(scene, sections, mats, R, board, centre = new THREE.Vector3()) {
  const box = new THREE.Box3();
  let top = 0;
  for (const e of sections.values()) { box.union(e.box); top = Math.max(top, e.top); }
  if (box.isEmpty()) box.setFromCenterAndSize(centre, new THREE.Vector3(R, 1, R));
  const m = 5;
  const minX = box.min.x - m, maxX = box.max.x + m, minZ = box.min.z - m, maxZ = box.max.z + m;
  const W = maxX - minX, D = maxZ - minZ, cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const Hw = top + 18; // ceiling height: high, so the hanging scoreboard clears the court in the overview
  const add = (mesh, x, y, z, cast = false) => { mesh.position.set(x, y, z); mesh.castShadow = cast; mesh.receiveShadow = true; scene.add(mesh); return mesh; };

  // Ground outside (never really seen) and the polished arena floor
  add(new THREE.Mesh(new THREE.CircleGeometry(R * 9, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x07090c, roughness: 1 })), 0, -0.06, 0);
  add(new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2a2f37, roughness: 0.45, metalness: 0.1 })), cx, 0.005, cz);

  // Walls facing in, with a lit ribbon board running round at the height of the top rows
  const glow = [];
  const ribbon = ribbonTex(); ribbon.wrapS = THREE.RepeatWrapping;
  const ribbonMat = new THREE.MeshStandardMaterial({ map: ribbon, emissive: 0xffffff, emissiveMap: ribbon, emissiveIntensity: 0.8, side: THREE.FrontSide });
  glow.push({ mat: ribbonMat, day: 0.8, show: 1.6 });
  const ry = Math.max(4, top * 0.75), rh = 1.6;
  const walls = [
    [cx, minZ, 0, W], // far side, facing +z
    [cx, maxZ, Math.PI, W],
    [minX, cz, Math.PI / 2, D],
    [maxX, cz, -Math.PI / 2, D],
  ];
  for (const [x, z, rot, len] of walls) {
    const t = wallTex(); t.wrapS = THREE.RepeatWrapping; t.repeat.set(Math.max(1, len / 8), 1);
    const wall = add(new THREE.Mesh(new THREE.PlaneGeometry(len, Hw), new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, side: THREE.FrontSide })), x, Hw / 2, z);
    wall.rotation.y = rot;
    const rt = ribbonMat.clone(); rt.map = ribbon.clone(); rt.map.repeat.set(Math.max(1, len / 30), 1); rt.map.needsUpdate = true; rt.emissiveMap = rt.map;
    glow.push({ mat: rt, day: 0.8, show: 1.6 });
    const strip = add(new THREE.Mesh(new THREE.PlaneGeometry(len, rh), rt), x, ry, z);
    strip.rotation.y = rot;
    strip.translateZ(0.05);
  }

  // Ceiling facing down: seen from the seats, not from the overview above
  const ct = ceilingTex(); ct.wrapS = ct.wrapT = THREE.RepeatWrapping; ct.repeat.set(W / 9, D / 9);
  const ceilMat = new THREE.MeshStandardMaterial({ map: ct, emissive: 0xffffff, emissiveMap: ct, emissiveIntensity: 0.35, roughness: 0.9, side: THREE.FrontSide });
  glow.push({ mat: ceilMat, day: 0.35, show: 0.05 });
  add(new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(Math.PI / 2), ceilMat), cx, Hw, cz);

  // Centre-hung scoreboard: four screens in a frame, on cables from the roof
  const bw = THREE.MathUtils.clamp(Math.min(W, D) * 0.09, 4, 9), bh = bw * 0.62;
  const by = Hw - 2 - bh / 2;
  const hub = new THREE.Group(); hub.position.set(centre.x, by, centre.z); scene.add(hub);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(bw, bh + 0.8, bw), mats.metal); hub.add(frame); // no shadow: it would darken the court
  const tex = boardTex(board);
  const screenMat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: 0xe6e6e6 });
  glow.push({ mat: screenMat, basic: true, day: 0.9, show: 1 });
  for (let k = 0; k < 4; k++) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(bw * 0.94, bh * 0.94), screenMat);
    const a = (k * Math.PI) / 2;
    s.position.set(Math.sin(a) * (bw / 2 + 0.02), 0, Math.cos(a) * (bw / 2 + 0.02)); s.rotation.y = a; hub.add(s);
  }
  const lipMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x00ed72, emissiveIntensity: 0.9 });
  glow.push({ mat: lipMat, day: 0.9, show: 1.8 });
  const lip = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.9, 0.5, bw * 0.9), lipMat); lip.position.y = -(bh + 0.8) / 2 - 0.25; hub.add(lip);
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const len = Hw - by - (bh + 0.8) / 2;
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, len, 6), mats.metal);
    cable.position.set((x * bw) / 2.4, (bh + 0.8) / 2 + len / 2, (z * bw) / 2.4); hub.add(cable);
  }

  // Show lights: four spots from the roof corners onto the playing area
  const spots = [];
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const sp = new THREE.SpotLight(0xf3f6ff, 0, 0, 0.32, 0.55, 0);
    sp.position.set(centre.x + x * W * 0.3, Hw - 0.5, centre.z + z * D * 0.3);
    sp.target.position.copy(centre).setY(0);
    scene.add(sp, sp.target); spots.push(sp);
  }
  return { spots, glow, height: Hw };
}
