// weapons.js — weapon stats, gun models held in the hand, the player's arsenal,
// hitscan bullets, melee, grenades and explosions, and the visual effects that
// go with them (muzzle flashes, tracers, impact decals, particles, fireballs).
import * as THREE from 'three';
import * as PHYS from './physics.js';
import {
  scene, camera, world, PMAT, G, game, bus, clamp, lerp, rand, wrapAngle, coloredGeo, M4, raycast, lineOfSight, RAY_SOLID,
} from './engine.js';
import { actors } from './characters.js';
import { groundHeight } from './city.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
// damage per bullet/pellet; rate = shots per second; spread in radians (aimed / hip);
// mag = magazine size; reload in seconds; range in metres; force = ragdoll knock.
export const WEAPONS = {
  fists:   { name: 'Fists', slot: 0, melee: true, damage: 16, rate: 2.6, range: 1.6, force: 4, crossBonus: 1.35 },
  pistol:  { name: 'Pistol', slot: 1, damage: 30, rate: 4, spread: 0.01, hipSpread: 0.035, mag: 12, reload: 1.3, range: 90, force: 3.5, pose: 'pistol', startAmmo: 96, bloom: 0.012 },
  smg:     { name: 'SMG', slot: 2, damage: 17, rate: 12, auto: true, spread: 0.025, hipSpread: 0.055, mag: 30, reload: 1.8, range: 60, force: 3, pose: 'rifle', startAmmo: 210, bloom: 0.006 },
  shotgun: { name: 'Shotgun', slot: 3, damage: 15, pellets: 8, rate: 1.1, spread: 0.065, hipSpread: 0.085, mag: 6, reload: 2.6, range: 35, force: 6, pose: 'rifle', startAmmo: 42, bloom: 0 },
  rifle:   { name: 'Assault Rifle', slot: 4, damage: 25, rate: 9, auto: true, spread: 0.012, hipSpread: 0.045, mag: 30, reload: 2.2, range: 140, force: 4, pose: 'rifle', startAmmo: 180, bloom: 0.005 },
  sniper:  { name: 'Sniper Rifle', slot: 5, damage: 130, rate: 0.8, spread: 0.0008, hipSpread: 0.09, mag: 5, reload: 3.0, range: 450, force: 9, pose: 'rifle', zoom: true, startAmmo: 30, bloom: 0 },
  grenade: { name: 'Grenades', slot: 6, throwable: true, damage: 190, radius: 7.5, fuse: 2.3, rate: 1.1, startAmmo: 6, throwSpeed: 17 },
};
export const WEAPON_ORDER = ['fists', 'pistol', 'smg', 'shotgun', 'rifle', 'sniper', 'grenade'];
// Everything else is bought at Iron & Lead Outfitters (stores.js).
export const STARTING_WEAPONS = ['fists', 'pistol'];
export const STARTING_AMMO = { pistol: 48 };
export const STARTING_EQUIPPED = 'fists';
export const COMBAT = {
  HEADSHOT: 2.6,          // damage multiplier
  FALLOFF_START: 0.5,     // fraction of range where damage starts dropping (to 50% at max range)
  MOVE_SPREAD: 1.6,       // spread multiplier while running
  MAX_BLOOM: 0.06,
  GRENADE_SHAKE: 1.2,
  MELEE_FACE_TIME: 0.9,   // seconds you stay squared up to whoever you just punched (guard up extends it)
  MELEE_LOCK: 2.6,        // punches snap toward someone this close in front of you (or within reach in any direction)
  MELEE_DELAY: 0.13,      // seconds from wind-up to impact
};

// ------------------------------ MODELS -------------------------------
// Built in a gun frame (+Z = barrel, +Y = up, origin = grip) then rotated into the
// hand bone's frame (barrel along the bone's -Y, top along +Z).
const GM = new THREE.MeshLambertMaterial({ vertexColors: true });
const METAL = 0x2a2d33, DARK = 0x1b1d21, WOOD = 0x7a4b2a, OLIVE = 0x4b5320, TAN = 0x8b7d5a;
const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const GUN_PARTS = {
  pistol: { parts: [[B(0.03, 0.1, 0.045), DARK, M4(0, -0.03, -0.01, 0.25)], [B(0.034, 0.045, 0.19), METAL, M4(0, 0.035, 0.055)]], muzzle: [0, 0.035, 0.155] },
  smg: { parts: [[B(0.05, 0.075, 0.3), METAL, M4(0, 0.035, 0.06)], [B(0.035, 0.15, 0.045), DARK, M4(0, -0.07, 0.1)], [B(0.025, 0.025, 0.12), DARK, M4(0, 0.04, 0.26)],
    [B(0.03, 0.04, 0.16), DARK, M4(0, 0.03, -0.17)], [B(0.03, 0.09, 0.04), DARK, M4(0, -0.03, -0.01, 0.2)]], muzzle: [0, 0.04, 0.33] },
  shotgun: { parts: [[B(0.05, 0.07, 0.26), METAL, M4(0, 0.035, 0.05)], [B(0.035, 0.035, 0.52), DARK, M4(0, 0.06, 0.42)], [B(0.05, 0.05, 0.18), WOOD, M4(0, 0.02, 0.36)],
    [B(0.045, 0.09, 0.3), WOOD, M4(0, 0, -0.22)], [B(0.03, 0.08, 0.04), WOOD, M4(0, -0.03, -0.02, 0.3)]], muzzle: [0, 0.06, 0.69] },
  rifle: { parts: [[B(0.05, 0.08, 0.34), OLIVE, M4(0, 0.04, 0.06)], [B(0.055, 0.06, 0.24), DARK, M4(0, 0.045, 0.33)], [B(0.022, 0.022, 0.16), DARK, M4(0, 0.05, 0.53)],
    [B(0.035, 0.17, 0.06), DARK, M4(0, -0.08, 0.14, 0.2)], [B(0.04, 0.08, 0.24), OLIVE, M4(0, 0.02, -0.22)], [B(0.02, 0.05, 0.05), DARK, M4(0, 0.1, 0.02)],
    [B(0.03, 0.09, 0.04), DARK, M4(0, -0.03, -0.01, 0.25)]], muzzle: [0, 0.05, 0.62] },
  sniper: { parts: [[B(0.05, 0.07, 0.44), TAN, M4(0, 0.035, 0.06)], [B(0.024, 0.024, 0.5), DARK, M4(0, 0.045, 0.52)],
    [new THREE.CylinderGeometry(0.028, 0.028, 0.3, 8), DARK, M4(0, 0.11, 0.06, Math.PI / 2)], [B(0.045, 0.1, 0.3), TAN, M4(0, 0, -0.3)],
    [B(0.03, 0.09, 0.04), DARK, M4(0, -0.03, -0.01, 0.25)], [B(0.03, 0.08, 0.05), DARK, M4(0, -0.06, 0.12)]], muzzle: [0, 0.045, 0.78] },
  grenade: { parts: [[new THREE.IcosahedronGeometry(0.048, 0), 0x3f5a2a, M4(0, 0, 0.03)], [B(0.012, 0.06, 0.02), 0x999999, M4(0, 0.05, 0.03)]], muzzle: [0, 0, 0.03] },
};
const GUN_GEO = {};
const FLASH_MAT = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffd27a).multiplyScalar(5), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
const FLASH_GEO = (() => {
  const g = new THREE.BufferGeometry(), p = [];
  for (const rot of [0, Math.PI / 2]) {
    for (let k = 0; k < 6; k++) { // star of triangles in two crossed planes
      const a0 = k / 6 * Math.PI * 2, a1 = (k + 0.5) / 6 * Math.PI * 2, a2 = (k + 1) / 6 * Math.PI * 2;
      const P = (r, a) => { const x = Math.cos(a) * r, y = Math.sin(a) * r; return rot ? [0, y, x] : [x, y, 0]; };
      p.push(...P(0.02, a0), ...P(0.09, a1), ...P(0.02, a2));
    }
    p.push(0, 0, 0, ...(rot ? [0, 0.025, 0] : [0.025, 0, 0]), 0, 0, 0.22);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  return g;
})();
export function makeWeaponModel(id) {
  const def = GUN_PARTS[id];
  if (!def) return null;
  if (!GUN_GEO[id]) GUN_GEO[id] = coloredGeo(def.parts);
  const holder = new THREE.Group();
  holder.position.set(0, -0.075, 0.025);
  holder.rotation.x = Math.PI / 2;
  const mesh = new THREE.Mesh(GUN_GEO[id], GM);
  mesh.castShadow = true;
  holder.add(mesh);
  const muzzle = new THREE.Object3D(); muzzle.position.set(...def.muzzle); holder.add(muzzle);
  const flash = new THREE.Mesh(FLASH_GEO, FLASH_MAT); flash.visible = false; muzzle.add(flash);
  holder.userData = { muzzle, flash, flashT: 0, id };
  return holder;
}
// Shows the muzzle flash on a model for a few frames.
function flashModel(model) {
  if (!model) return;
  const f = model.userData.flash; f.visible = true; f.rotation.z = Math.random() * Math.PI; f.scale.setScalar(0.8 + Math.random() * 0.6);
  model.userData.flashT = 0.05; flashing.add(model);
}
const flashing = new Set();

// ------------------------------ EFFECTS ------------------------------
// Particles are soft camera-facing sprites: smoke, dust and blood blend normally;
// fire and sparks add light (brighter than white, so they bloom).
const PCAP = 700;
function spriteTex(draw) { const c = document.createElement('canvas'); c.width = c.height = 64; draw(c.getContext('2d')); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
const PUFF_TEX = spriteTex(g => {          // cloudy puff: soft disc broken up by noise
  const img = g.createImageData(64, 64), o = img.data;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const dx = (x - 31.5) / 32, dy = (y - 31.5) / 32, r = Math.hypot(dx, dy);
    const n = 0.55 + 0.45 * Math.sin(x * 0.45 + Math.sin(y * 0.3) * 2) * Math.cos(y * 0.38 + Math.sin(x * 0.27) * 2);
    const a = Math.max(0, 1 - r) ** 1.6 * (0.65 + 0.35 * n), i = (y * 64 + x) * 4;
    o[i] = o[i + 1] = o[i + 2] = 255; o[i + 3] = Math.min(255, a * 420);
  }
  g.putImageData(img, 0, 0);
});
const GLOW_TEX = spriteTex(g => { const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); });
function spriteLayer(tex, additive) {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(new Float32Array(PCAP), 1));
  geo.setAttribute('aRot', new THREE.InstancedBufferAttribute(new Float32Array(PCAP), 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex } }, transparent: true, depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    vertexShader: `attribute float aAlpha; attribute float aRot; varying vec2 vUv; varying vec3 vCol; varying float vA;
      void main(){
        vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float s = length(instanceMatrix[0].xyz), cs = cos(aRot), sn = sin(aRot);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * s;
        gl_Position = projectionMatrix * mv;
        vUv = uv; vCol = instanceColor; vA = aAlpha;
      }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec3 vCol; varying float vA;
      void main(){ vec4 t = texture2D(map, vUv); float a = t.a * vA; if (a < 0.004) discard; gl_FragColor = vec4(vCol * t.rgb, a); }`,
  });
  const m = new THREE.InstancedMesh(geo, mat, PCAP);
  m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(PCAP * 3), 3);
  m.count = 0; m.frustumCulled = false; m.renderOrder = 3; m.userData.noAO = true;
  scene.add(m);
  return m;
}
const particles = { list: [], soft: spriteLayer(PUFF_TEX, false), glow: spriteLayer(GLOW_TEX, true) };
const PRESETS = { // speed, gravity, life, size, colour, drag, grow, glow (0 = normal blend), opacity
  spark: [7, -14, 0.24, 0.12, 0xffd36b, 2, 0, 5, 1],
  dust: [2.2, -3, 0.65, 0.26, 0xb9ad97, 3, 0.15, 0, 0.8],
  blood: [2.6, -12, 0.5, 0.13, 0x8e1b1b, 1, 0, 0, 0.95],
  fire: [5.5, 2, 0.6, 0.9, 0xff8a2a, 2.5, -0.35, 2.4, 1],
  smoke: [1.8, 1.4, 2.4, 0.8, 0x666a70, 1.5, 0.6, 0, 0.95],
  debris: [8, -16, 1.2, 0.16, 0x5a5048, 0.6, 0, 0, 1],
};
const _c = new THREE.Color();
export function burst(type, pos, dir, n) {
  const [sp, g, life, size, colr, drag, grow, glow, alpha] = PRESETS[type];
  for (let k = 0; k < n; k++) {
    if (particles.list.length >= PCAP * 2 - 2) particles.list.shift();
    const vx = (Math.random() - 0.5) * 2, vy = Math.random() * 1.2 - 0.2, vz = (Math.random() - 0.5) * 2;
    const s = sp * (0.4 + Math.random() * 0.8);
    _c.setHex(colr).multiplyScalar(0.75 + Math.random() * 0.5);
    particles.list.push({
      x: pos.x, y: pos.y, z: pos.z,
      vx: (vx + (dir ? dir.x * 1.5 : 0)) * s, vy: (vy + (dir ? dir.y * 1.5 : 0)) * s, vz: (vz + (dir ? dir.z * 1.5 : 0)) * s,
      g, life: life * (0.7 + Math.random() * 0.6), max: life, size: size * (0.7 + Math.random() * 0.6), drag, grow, r: _c.r, gg: _c.g, b: _c.b,
      glow, alpha, rot: Math.random() * 6.28, spin: (Math.random() - 0.5) * 2,
    });
  }
}
const _pm = new THREE.Matrix4(), _pq = new THREE.Quaternion(), _pp = new THREE.Vector3(), _ps = new THREE.Vector3();
function updateParticles(dt) {
  const L = particles.list;
  for (let i = L.length - 1; i >= 0; i--) { if ((L[i].life -= dt) <= 0) L.splice(i, 1); }
  const cnt = { soft: 0, glow: 0 };
  for (const p of L) {
    const k = Math.max(0, 1 - p.drag * dt);
    p.vx *= k; p.vz *= k; p.vy = p.vy * k + p.g * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.spin * dt;
    const f = p.life / p.max, s = p.grow > 0 ? p.size * (1 + (1 - f) * p.grow * 4) * Math.min(1, f * 3) : p.size * (p.grow < 0 ? 0.35 + 0.65 * f : Math.min(1, f * 2));
    const layer = p.glow ? 'glow' : 'soft', m = particles[layer], n = cnt[layer]++;
    if (n >= PCAP) continue;
    _pp.set(p.x, p.y, p.z); _ps.setScalar(s);
    m.setMatrixAt(n, _pm.compose(_pp, _pq, _ps));
    if (p.glow) { const g = p.glow * (0.35 + 0.65 * f); m.setColorAt(n, _c.setRGB(p.r * g, p.gg * g * (0.55 + 0.45 * f), p.b * g * f)); }
    else m.setColorAt(n, _c.setRGB(p.r, p.gg, p.b));
    m.geometry.attributes.aAlpha.array[n] = p.alpha * (p.glow ? f : p.grow > 0 ? Math.min(1, (1 - f) * 6) * Math.min(1, f * 1.6) : Math.min(1, f * 3));
    m.geometry.attributes.aRot.array[n] = p.rot;
  }
  for (const layer of ['soft', 'glow']) {
    const m = particles[layer]; m.count = Math.min(PCAP, cnt[layer]);
    m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true;
    m.geometry.attributes.aAlpha.needsUpdate = true; m.geometry.attributes.aRot.needsUpdate = true;
  }
}

// Bullet holes and scorch marks (ring buffer of instanced quads).
const DCAP = 140;
const decalTex = (() => { // soft round mark with a dark core
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(8,8,8,1)'); gr.addColorStop(0.28, 'rgba(18,18,18,0.95)'); gr.addColorStop(0.5, 'rgba(30,28,26,0.55)'); gr.addColorStop(1, 'rgba(30,28,26,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const decals = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
  map: decalTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
}), DCAP);
decals.count = 0; decals.frustumCulled = false; scene.add(decals);
let decalIdx = 0;
const _zf = new THREE.Vector3(0, 0, 1), _dq = new THREE.Quaternion(), _dr = new THREE.Quaternion();
export function addDecal(point, normal, size) {
  _dq.setFromUnitVectors(_zf, normal); _dr.setFromAxisAngle(_zf, Math.random() * Math.PI * 2); _dq.multiply(_dr);
  _pp.copy(point).addScaledVector(normal, 0.015); _ps.set(size, size, 1);
  decals.setMatrixAt(decalIdx, _pm.compose(_pp, _dq, _ps));
  decalIdx = (decalIdx + 1) % DCAP; decals.count = Math.min(DCAP, decals.count + 1);
  decals.instanceMatrix.needsUpdate = true;
}

// Tracer lines that fade within a few frames.
const TCAP = 64;
const tracerGeo = new THREE.BufferGeometry();
tracerGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TCAP * 6), 3));
tracerGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TCAP * 6), 3));
const tracerLines = new THREE.LineSegments(tracerGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
tracerLines.frustumCulled = false; scene.add(tracerLines);
const tracers = [];
export function addTracer(a, b) {
  if (tracers.length >= TCAP) tracers.shift();
  tracers.push({ a: a.clone(), b: b.clone(), life: 0.07 });
}
function updateTracers(dt) {
  const P = tracerGeo.attributes.position.array, Cc = tracerGeo.attributes.color.array;
  let n = 0;
  for (let i = tracers.length - 1; i >= 0; i--) if ((tracers[i].life -= dt) <= 0) tracers.splice(i, 1);
  for (const t of tracers) {
    const f = t.life / 0.07, o = n * 6;
    // start the visible streak a little way out of the muzzle
    P[o] = lerp(t.a.x, t.b.x, 0.08); P[o + 1] = lerp(t.a.y, t.b.y, 0.08); P[o + 2] = lerp(t.a.z, t.b.z, 0.08);
    P[o + 3] = t.b.x; P[o + 4] = t.b.y; P[o + 5] = t.b.z;
    Cc[o] = 1 * f; Cc[o + 1] = 0.85 * f; Cc[o + 2] = 0.45 * f; Cc[o + 3] = 0.6 * f; Cc[o + 4] = 0.45 * f; Cc[o + 5] = 0.2 * f;
    n++;
  }
  tracerGeo.setDrawRange(0, n * 2);
  tracerGeo.attributes.position.needsUpdate = true; tracerGeo.attributes.color.needsUpdate = true;
}

// Explosion flash: a bright camera-facing glow that swells and fades in a moment
// (the fire and smoke sprites around it do the rest), plus a brief orange light.
const fireballs = [];
const FLASH_SPRITE = new THREE.SpriteMaterial({ map: GLOW_TEX, color: 0xffb347, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const blastLight = new THREE.PointLight(0xff9a40, 0, 30, 1.6); scene.add(blastLight);
function addFireball(pos, r) {
  const m = new THREE.Sprite(FLASH_SPRITE.clone());
  m.position.copy(pos); m.userData.noAO = true; scene.add(m);
  fireballs.push({ m, t: 0, r });
  blastLight.position.copy(pos); blastLight.position.y += 1.5; blastLight.userData.t = 0;
}
function updateFireballs(dt) {
  for (let i = fireballs.length - 1; i >= 0; i--) {
    const f = fireballs[i]; f.t += dt;
    const u = f.t / 0.45;
    if (u >= 1) { scene.remove(f.m); f.m.material.dispose(); fireballs.splice(i, 1); continue; }
    f.m.scale.setScalar(f.r * (1.6 + u * 2.2));
    f.m.material.opacity = 1 - u;
    f.m.material.color.setHSL(0.1 - u * 0.05, 1, 0.55).multiplyScalar(6 * (1 - u) + 0.5);   // white-hot → orange, blooms
  }
  if (blastLight.userData.t !== undefined) { blastLight.userData.t += dt; blastLight.intensity = Math.max(0, 1 - blastLight.userData.t / 0.6) * 900; }
}

/* =====================================================================
   SHOOTING — shared by the player and police
   ===================================================================== */
const _end = new THREE.Vector3(), _hit = new THREE.Vector3(), _mz = new THREE.Vector3();
// Non-humanoid things bullets can hit (vehicles register here). Each provides
// rayTest(origin, dir, maxDist) → distance | null and shot(damage, info).
export const shootables = new Set();
// Fires one hitscan ray. shooter = Humanoid. Returns the hit point.
export function fireRay(shooter, origin, dir, w, muzzle) {
  const range = w.range;
  _end.copy(origin).addScaledVector(dir, range);
  const wh = raycast(origin, _end, RAY_SOLID);
  let best = wh ? wh.dist : range, target = null, head = false, thing = null;
  for (const a of actors) {
    if (a === shooter) continue;
    const r = a.hitTest(origin, dir, best);
    if (r) { best = r.dist; target = a; head = r.head; }
  }
  for (const v of shootables) {
    if (v.occupiedBy && v.occupiedBy(shooter)) continue;
    const t = v.rayTest(origin, dir, best);
    if (t !== null) { best = t; thing = v; target = null; }
  }
  _hit.copy(origin).addScaledVector(dir, best);
  if (thing) {
    burst('spark', _hit, dir.clone().negate(), 6);
    thing.shot(w.damage, { dir: dir.clone(), point: _hit.clone(), by: shooter, force: w.force });
  } else if (target) {
    const fall = best > range * COMBAT.FALLOFF_START ? lerp(1, 0.5, (best - range * COMBAT.FALLOFF_START) / (range * (1 - COMBAT.FALLOFF_START))) : 1;
    const dmg = w.damage * fall * (head ? COMBAT.HEADSHOT : 1);
    burst('blood', _hit, dir, head ? 10 : 6);
    target.damage(dmg, { dir: dir.clone(), force: w.force, point: _hit.clone(), head, by: shooter, from: shooter.pos.clone() });
    if (shooter === game.player?.hum) bus.emit('hitmarker', { head, kill: !target.alive });
  } else if (wh) {
    addDecal(wh.point, wh.normal, 0.22 + Math.random() * 0.08);
    burst(wh.normal.y > 0.7 ? 'dust' : 'spark', wh.point, wh.normal, 5);
  }
  if (muzzle) addTracer(muzzle, _hit);
  return _hit.clone();
}

// Police and other NPC shooting: hit decides whether the shot lands on the target.
export function npcFire(hum, targetPoint, hit, onHit, gunSound = 'police') {
  const muzzle = hum.muzzleWorld(_mz).clone();
  flashModel(hum.weapon);
  hum.anim.recoil(0.25);
  sfx(gunSound, muzzle);
  bus.emit('gunshot', { pos: hum.pos.clone(), by: hum });
  const aim = targetPoint.clone();
  if (!hit) aim.add(new THREE.Vector3(rand(-1, 1), rand(-0.6, 1.2), rand(-1, 1)).multiplyScalar(1.4));
  const dir = aim.sub(muzzle).normalize();
  _end.copy(muzzle).addScaledVector(dir, 120);
  const wh = raycast(muzzle, _end, RAY_SOLID);
  const tDist = targetPoint.distanceTo(muzzle);
  if (hit && (!wh || wh.dist > tDist - 0.5)) {
    _hit.copy(muzzle).addScaledVector(dir, tDist);
    addTracer(muzzle, _hit);
    onHit(dir);
  } else if (wh) {
    addTracer(muzzle, wh.point);
    addDecal(wh.point, wh.normal, 0.16);
    burst(wh.normal.y > 0.7 ? 'dust' : 'spark', wh.point, wh.normal, 4);
  } else addTracer(muzzle, _end);
}

// Explosion: damage falls off with distance; corpses and the living get thrown.
export function explode(pos, radius, damage, by) {
  addFireball(pos, radius * 0.55);
  burst('fire', pos, null, 40); burst('smoke', pos, null, 22); burst('debris', pos, null, 18); burst('spark', pos, null, 26);
  const g = groundHeight(pos.x, pos.z);
  if (pos.y - g < 1.5) addDecal(new THREE.Vector3(pos.x, g + 0.02, pos.z), new THREE.Vector3(0, 1, 0), radius * 0.75);
  sfx('explosion', pos);
  const camD = camera.position.distanceTo(pos);
  game.shake = Math.max(game.shake, COMBAT.GRENADE_SHAKE * clamp(1 - camD / 60, 0, 1));
  bus.emit('explosion', { pos: pos.clone(), by, radius, damage });
  const c = new THREE.Vector3();
  for (const a of [...actors]) {
    a.chest(c);
    const d = c.distanceTo(pos);
    if (d > radius) continue;
    const dir = c.clone().sub(pos).normalize();
    if (a.alive) {
      const k = Math.pow(1 - d / radius, 1.3);
      a.damage(damage * k, { dir, force: 6 + 10 * k, point: c.clone(), explosive: true, by, from: pos.clone() });
    } else if (a.ragdoll) a.ragdoll.push(dir, 8 * (1 - d / radius));
  }
}

// Thrown grenades are small physics spheres with a fuse.
const grenades = [];
const GRENADE_GEO = new THREE.IcosahedronGeometry(0.06, 0);
const GRENADE_MAT = new THREE.MeshLambertMaterial({ color: 0x3f5a2a });
export function throwGrenade(owner, from, vel) {
  const w = WEAPONS.grenade;
  const body = new PHYS.Body({ mass: 0.4, material: PMAT.grenade, linearDamping: 0.1, angularDamping: 0.3, ccd: true, collisionFilterGroup: G.DEBRIS, collisionFilterMask: G.STATIC | G.PROP });
  body.addShape(new PHYS.Sphere(0.07));
  body.position.set(from.x, from.y, from.z); body.previousPosition.copy(body.position); body.interpolatedPosition.copy(body.position);
  body.velocity.set(vel.x, vel.y, vel.z);
  body.angularVelocity.set(rand(-8, 8), rand(-8, 8), rand(-8, 8));
  world.addBody(body);
  const mesh = new THREE.Mesh(GRENADE_GEO, GRENADE_MAT); mesh.castShadow = true; scene.add(mesh);
  grenades.push({ body, mesh, t: w.fuse, owner });
}
function updateGrenades(dt) {
  for (let i = grenades.length - 1; i >= 0; i--) {
    const g = grenades[i], p = g.body.interpolatedPosition;
    g.mesh.position.set(p.x, p.y, p.z); g.mesh.quaternion.copy(g.body.interpolatedQuaternion);
    if ((g.t -= dt) <= 0) {
      world.removeBody(g.body); scene.remove(g.mesh);
      grenades.splice(i, 1);
      explode(new THREE.Vector3(p.x, p.y + 0.2, p.z), WEAPONS.grenade.radius, WEAPONS.grenade.damage, g.owner);
    }
  }
}

// Melee hits land a moment after the swing starts, if the target is still in reach.
const strikes = [];
export function queueStrike(attacker, target, damage, force, range) {
  strikes.push({ t: COMBAT.MELEE_DELAY, attacker, target, damage, force, range });
}
function updateStrikes(dt) {
  for (let i = strikes.length - 1; i >= 0; i--) {
    const s = strikes[i];
    if ((s.t -= dt) > 0) continue;
    strikes.splice(i, 1);
    const a = s.attacker, t = s.target;
    if (!a.alive || !t.alive || !t.active) continue;
    const dx = t.pos.x - a.pos.x, dz = t.pos.z - a.pos.z, d = Math.hypot(dx, dz);
    if (d > s.range + 0.35 || Math.abs(t.pos.y - a.pos.y) > 1.2) continue;
    const dir = new THREE.Vector3(dx / (d || 1), 0.15, dz / (d || 1)), c = t.chest(new THREE.Vector3());
    t.damage(s.damage, { dir, force: s.force, point: c, by: a, from: a.pos.clone(), melee: true });
    // shove the target back a little
    if (t.alive && t.kind !== 'player') { t.pos.x += dir.x * 0.25; t.pos.z += dir.z * 0.25; }
    burst('blood', c, dir, 2);
    sfx('punch', c);
    bus.emit('melee', { pos: a.pos.clone(), by: a });
    if (a === game.player?.hum) bus.emit('hitmarker', { head: false, kill: !t.alive });
  }
}

// Called every frame by main.js.
export function updateWeaponsFX(dt) {
  updateStrikes(dt);
  for (const m of flashing) {
    if ((m.userData.flashT -= dt) <= 0) { m.userData.flash.visible = false; flashing.delete(m); }
  }
  updateParticles(dt); updateTracers(dt); updateFireballs(dt); updateGrenades(dt);
}

/* =====================================================================
   ARSENAL — the player's weapons, ammo, firing, reloading and aim target
   ===================================================================== */
const _dir = new THREE.Vector3(), _right = new THREE.Vector3(), _upv = new THREE.Vector3(), _org = new THREE.Vector3(), _tmp = new THREE.Vector3();
export class Arsenal {
  constructor(player) {
    this.player = player; this.hum = player.hum;
    this.owned = []; this.ammo = {}; this.models = {};
    this.current = 'fists'; this.cool = 0; this.reloadT = 0; this.bloom = 0; this.pendingThrow = -1;
    for (const id of STARTING_WEAPONS) this.give(id, STARTING_AMMO[id] ?? 0);
    this.equip(STARTING_EQUIPPED);
  }
  get w() { return WEAPONS[this.current]; }
  get isGun() { const w = this.w; return !w.melee && !w.throwable; }
  get mag() { return this.ammo[this.current]?.mag ?? 0; }
  get reserve() { return this.ammo[this.current]?.reserve ?? 0; }
  give(id, amount = 0) {
    if (!this.owned.includes(id)) { this.owned.push(id); this.owned.sort((a, b) => WEAPONS[a].slot - WEAPONS[b].slot); }
    const w = WEAPONS[id];
    if (!this.ammo[id]) this.ammo[id] = { mag: 0, reserve: 0 };
    if (w.throwable) this.ammo[id].mag += amount;
    else if (!w.melee) {
      const a = this.ammo[id]; a.reserve += amount;
      const fill = Math.min(w.mag - a.mag, a.reserve); a.mag += fill; a.reserve -= fill;
    }
  }
  addAmmo(id, amount) { if (this.owned.includes(id)) this.give(id, amount); }
  equip(id) {
    if (!this.owned.includes(id)) return;
    this.current = id; this.reloadT = 0; this.pendingThrow = -1;
    const w = WEAPONS[id];
    if (!w.melee && !this.models[id]) this.models[id] = makeWeaponModel(id);
    const show = !w.melee && !(w.throwable && this.ammo[id].mag <= 0);
    this.hum.setWeaponModel(show ? this.models[id] : null);
    this.hum.anim.setHands(w.melee ? 'fist' : 'relaxed', w.melee ? 'fist' : 'grip');
    bus.emit('weapon', id);
  }
  cycle(step) {
    const i = this.owned.indexOf(this.current);
    this.equip(this.owned[(i + step + this.owned.length) % this.owned.length]);
  }
  startReload() {
    const w = this.w, a = this.ammo[this.current];
    if (!this.isGun || this.reloadT > 0 || a.mag >= w.mag || a.reserve <= 0) return;
    this.reloadT = w.reload; sfx('reload', this.hum.pos);
  }
  // Spread grows while firing (bloom) and moving; aiming tightens it.
  currentSpread(aiming) {
    const w = this.w; if (!this.isGun) return 0;
    const moving = this.player.speed > 3 ? COMBAT.MOVE_SPREAD : 1;
    return ((aiming ? w.spread : w.hipSpread) + this.bloom) * moving;
  }
  update(dt, input, aiming) {
    this.cool -= dt;
    this.bloom = Math.max(0, this.bloom - dt * 0.12);
    if (this.reloadT > 0 && (this.reloadT -= dt) <= 0) {
      const a = this.ammo[this.current], need = Math.min(this.w.mag - a.mag, a.reserve);
      a.mag += need; a.reserve -= need; sfx('reload', this.hum.pos);
    }
    if (this.pendingThrow >= 0 && (this.pendingThrow -= dt) < 0) this.releaseGrenade();
    if (input.reload) { this.startReload(); input.reload = false; }
    // aim target (for hands-up / robbery reactions)
    game.aimTarget = null;
    if (aiming && this.isGun) {
      camera.getWorldDirection(_dir);
      _org.copy(camera.position).addScaledVector(_dir, game.rig.cur * 0.8);
      let best = 40, tgt = null;
      for (const a of actors) {
        if (a === this.hum) continue;
        const r = a.hitTest(_org, _dir, best);
        if (r) { best = r.dist; tgt = a; }
      }
      if (tgt && lineOfSight(_org, a_chest(tgt))) game.aimTarget = tgt;
    }
    const w = this.w;
    const want = w.auto ? input.fireHeld : input.firePressed;
    input.firePressed = false;
    if (!want || this.cool > 0 || !this.player.alive) return;
    if (w.melee) { this.punch(); return; }
    if (w.throwable) {
      if (this.ammo.grenade.mag > 0 && this.pendingThrow < 0) { this.hum.anim.throwAnim(); this.pendingThrow = 0.22; this.cool = 1 / w.rate; this.player.markFired(); }
      return;
    }
    const a = this.ammo[this.current];
    if (this.reloadT > 0) return;
    if (a.mag <= 0) { sfx('click', this.hum.pos); this.cool = 0.25; this.startReload(); return; }
    this.shoot(aiming);
  }
  shoot(aiming) {
    const w = this.w, a = this.ammo[this.current];
    a.mag--; this.cool = 1 / w.rate;
    this.player.markFired();
    camera.getWorldDirection(_dir);
    _right.crossVectors(_dir, camera.up).normalize(); _upv.crossVectors(_right, _dir);
    const spread = this.currentSpread(aiming);
    const muzzle = this.hum.muzzleWorld(_tmp).clone();
    // start the ray level with the player so nothing between camera and player is hit
    _org.copy(camera.position).addScaledVector(_dir, game.rig.cur * 0.85);
    for (let k = 0; k < (w.pellets || 1); k++) {
      const d = _dir.clone().addScaledVector(_right, (Math.random() * 2 - 1) * spread).addScaledVector(_upv, (Math.random() * 2 - 1) * spread).normalize();
      fireRay(this.hum, _org, d, w, muzzle);
    }
    this.bloom = Math.min(COMBAT.MAX_BLOOM, this.bloom + (w.bloom || 0));
    flashModel(this.hum.weapon);
    this.hum.anim.recoil(w.id === 'sniper' ? 0.6 : w.pellets ? 0.5 : 0.22);
    game.rig.kick(w === WEAPONS.sniper ? 0.05 : w.pellets ? 0.035 : 0.012);
    sfx(this.current, muzzle);
    burst('spark', muzzle, _dir, 2);
    bus.emit('gunshot', { pos: this.hum.pos.clone(), by: this.hum });
    if (a.mag === 0) this.startReload();
  }
  // Alternating jab (left) and cross (right). Snaps toward whoever is within arm's
  // reach (any direction), else the nearest person roughly where the camera looks.
  punch() {
    const w = this.w, me = this.hum;
    this.cool = 1 / w.rate; this.player.markFired();
    camera.getWorldDirection(_dir);
    const camYaw = Math.atan2(_dir.x, _dir.z);
    let tgt = null, best = Infinity;
    for (const a of actors) {
      if (a === me || !a.alive || !a.active) continue;
      const dx = a.pos.x - me.pos.x, dz = a.pos.z - me.pos.z, d = Math.hypot(dx, dz);
      if (d > COMBAT.MELEE_LOCK || Math.abs(a.pos.y - me.pos.y) > 1.2) continue;
      const off = Math.abs(wrapAngle(Math.atan2(dx, dz) - camYaw));
      if (d > w.range + 0.2 && off > 1.0) continue;
      const score = d + off * 0.6;          // prefer close, then in front of the camera
      if (score < best) { best = score; tgt = a; }
    }
    const face = tgt ? Math.atan2(tgt.pos.x - me.pos.x, tgt.pos.z - me.pos.z) : camYaw;
    this.player.facingTarget = face; me.facing = face;
    if (tgt) { this.player.meleeTarget = tgt; this.player.meleeUntil = game.time + COMBAT.MELEE_FACE_TIME; }
    this.side = this.side === 'L' ? 'R' : 'L';
    me.anim.punch(this.side);
    sfx('swing', me.pos);
    if (tgt) queueStrike(me, tgt, w.damage * (this.side === 'R' ? w.crossBonus : 1), w.force, w.range);
  }
  releaseGrenade() {
    this.pendingThrow = -1;
    const a = this.ammo.grenade; if (a.mag <= 0) return;
    a.mag--;
    camera.getWorldDirection(_dir);
    const from = this.hum.pos.clone().add(new THREE.Vector3(0, 1.7 * this.hum.h, 0)).addScaledVector(_dir, 0.5);
    const v = _dir.clone().multiplyScalar(WEAPONS.grenade.throwSpeed).add(new THREE.Vector3(0, 3.5, 0)).add(this.player.velocity());
    throwGrenade(this.hum, from, v);
    if (a.mag === 0) this.hum.setWeaponModel(null);
  }
}
const _ac = new THREE.Vector3();
function a_chest(a) { return a.chest(_ac); }
for (const id in WEAPONS) WEAPONS[id].id = id;
