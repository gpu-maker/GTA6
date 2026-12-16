// traffic.js — the road network as AI drivers see it: intersections, lanes and
// traffic lights (with signal poles at every junction), lane-following drivers
// who stop at red lights and behind other cars, slow for turns, honk at people in
// the road, swerve around blockages and floor it when they panic. Also spawns
// traffic and parked cars around the player. Police reuse Driver for pursuit.
import * as THREE from 'three';
import { game, bus, scene, camera, clamp, lerp, rand, wrapAngle, hash2 } from './engine.js';
import { GRID, RH, cellX0, CURB_H } from './city.js';
import { vehicles, spawnVehicle, removeVehicle, VEH } from './vehicle.js';
import { actors } from './characters.js';
import { borrowDriver, returnDriver } from './pedestrians.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const TRAFFIC = {
  MAX: 14,                 // AI cars on the road around you
  PARKED_MAX: 10,          // parked cars to steal
  SPAWN_MIN: 70, SPAWN_MAX: 165, DESPAWN: 205, PARKED_DESPAWN: 185,
  SPAWN_EVERY: 0.45,
  LANE: 1.75,              // lane centre offset from the road's centre line (inner lane)
  PARK_OFFSET: 5.95,       // parked cars hug the curb
  PARK_DENSITY: 0.11,      // share of curb slots with a parked car
  CRUISE: [10.5, 14],      // m/s
  TURN_SPEED: 6.5,
  STOP_DECEL: 5.5,         // how hard drivers are willing to brake for a light (m/s²)
  FOLLOW_GAP: 3.2,         // bumper gap when queued (m)
  LOOK: 30,                // how far ahead drivers watch for obstacles
  LIGHTS: { green: 9, amber: 2, red: 1 },   // seconds per phase, each direction in turn
  PANIC_TIME: 14, PANIC_SPEED: 21,
  HONK_AFTER: 2.0,
  BYPASS_AFTER: 3,         // blocked this long by a stopped car → go around it
  MIX: [['sedan', 0.4], ['taxi', 0.12], ['sports', 0.15], ['truck', 0.13], ['bike', 0.1], ['sedan', 0.1]],
  PARK_MIX: [['sedan', 0.5], ['sports', 0.2], ['bike', 0.15], ['truck', 0.15]],
};

// ----------------------------- ROAD GRAPH ----------------------------
// Intersections sit on the grid lines; id = i * (GRID + 1) + j.
const NN = GRID + 1;
export const roadNode = (i, j) => i * NN + j;
export const nodePos = id => ({ x: cellX0(Math.floor(id / NN)), z: cellX0(id % NN) });
export function roadNeighbors(id) {
  const i = Math.floor(id / NN), j = id % NN, out = [];
  if (i > 0) out.push(roadNode(i - 1, j)); if (i < GRID) out.push(roadNode(i + 1, j));
  if (j > 0) out.push(roadNode(i, j - 1)); if (j < GRID) out.push(roadNode(i, j + 1));
  return out;
}
export function nearestRoadNode(x, z) {
  const i = clamp(Math.round((x - cellX0(0)) / (cellX0(1) - cellX0(0))), 0, GRID), j = clamp(Math.round((z - cellX0(0)) / (cellX0(1) - cellX0(0))), 0, GRID);
  return roadNode(i, j);
}
// Breadth-first route between intersections (all blocks are the same size).
export function roadPath(from, to) {
  if (from === to) return [from];
  const prev = new Map([[from, -1]]), q = [from];
  while (q.length) {
    const n = q.shift();
    for (const m of roadNeighbors(n)) {
      if (prev.has(m)) continue;
      prev.set(m, n);
      if (m === to) { const path = [m]; let c = n; while (c !== -1) { path.unshift(c); c = prev.get(c); } return path; }
      q.push(m);
    }
  }
  return [from];
}
// The road edge a point is on, as (a → b) in the direction (fx, fz) points.
export function edgeAt(x, z, fx, fz) {
  const C = cellX0(1) - cellX0(0), gi = (x - cellX0(0)) / C, gj = (z - cellX0(0)) / C;
  const di = Math.abs(gi - Math.round(gi)), dj = Math.abs(gj - Math.round(gj));
  if (di <= dj) {          // on a north–south road (x is a grid line)
    const i = clamp(Math.round(gi), 0, GRID), j0 = clamp(Math.floor(gj), 0, GRID - 1);
    return fz >= 0 ? { a: roadNode(i, j0), b: roadNode(i, j0 + 1) } : { a: roadNode(i, j0 + 1), b: roadNode(i, j0) };
  }
  const j = clamp(Math.round(gj), 0, GRID), i0 = clamp(Math.floor(gi), 0, GRID - 1);
  return fx >= 0 ? { a: roadNode(i0, j), b: roadNode(i0 + 1, j) } : { a: roadNode(i0 + 1, j), b: roadNode(i0, j) };
}
const dirOf = (a, b) => { const A = nodePos(a), B = nodePos(b), L = Math.hypot(B.x - A.x, B.z - A.z) || 1; return { x: (B.x - A.x) / L, z: (B.z - A.z) / L }; };
const rightOf = d => ({ x: -d.z, z: d.x });

// --------------------------- TRAFFIC LIGHTS --------------------------
// One city-wide cycle: north–south green, amber, all red, then east–west.
const CYCLE = 2 * (TRAFFIC.LIGHTS.green + TRAFFIC.LIGHTS.amber + TRAFFIC.LIGHTS.red);
export function lightState(axis, t = game.time) {
  const L = TRAFFIC.LIGHTS, half = CYCLE / 2;
  let u = ((t % CYCLE) + CYCLE) % CYCLE;
  if (axis === 'ew') u = (u + half) % CYCLE;
  return u < L.green ? 'green' : u < L.green + L.amber ? 'amber' : 'red';
}
const LIGHT_COL = { red: [0xff2a1a, 0x3a0d0a], amber: [0xffb21a, 0x3a2a0a], green: [0x2aff6a, 0x0a3a1a] };
const bulbMats = {};
function buildSignals() {
  const heads = [];
  for (let i = 0; i <= GRID; i++) for (let j = 0; j <= GRID; j++) {
    const B = roadNode(i, j), bp = nodePos(B);
    for (const A of roadNeighbors(B)) {
      const d = dirOf(A, B), r = rightOf(d);
      heads.push({ x: bp.x, z: bp.z, d, r, axis: Math.abs(d.z) > 0.5 ? 'ns' : 'ew' });
    }
  }
  const n = heads.length, dummy = new THREE.Object3D();
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.5, metalness: 0.6 });
  const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.13, 6.4, 10), dark, n);
  const arm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.12, 1), dark, n);
  const head = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 1.12, 0.32), new THREE.MeshStandardMaterial({ color: 0x1d1f23, roughness: 0.6, metalness: 0.3 }), n);
  const bulbGeo = new THREE.BoxGeometry(0.24, 0.24, 0.06);
  const bulbs = {};
  for (const axis of ['ns', 'ew']) for (const c of ['red', 'amber', 'green']) {
    const m = bulbMats[axis + c] = new THREE.MeshBasicMaterial({ color: LIGHT_COL[c][1] });
    bulbs[axis + c] = { mesh: new THREE.InstancedMesh(bulbGeo, m, n), k: 0 };
  }
  heads.forEach((h, k) => {
    const S = RH + 0.9;
    const px = h.x + h.d.x * S + h.r.x * S, pz = h.z + h.d.z * S + h.r.z * S;   // far-right corner
    dummy.position.set(px, CURB_H + 3.2, pz); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix(); pole.setMatrixAt(k, dummy.matrix);
    const hx = h.x + h.d.x * (RH + 0.6) + h.r.x * 3.5, hz = h.z + h.d.z * (RH + 0.6) + h.r.z * 3.5;  // over the right lanes
    const ang = Math.atan2(-h.d.x, -h.d.z);                                                          // facing oncoming cars
    dummy.position.set((px + hx) / 2, CURB_H + 6.2, (pz + hz) / 2); dummy.rotation.set(0, Math.atan2(hx - px, hz - pz), 0);
    dummy.scale.set(1, 1, Math.hypot(hx - px, hz - pz)); dummy.updateMatrix(); arm.setMatrixAt(k, dummy.matrix);
    dummy.scale.set(1, 1, 1); dummy.rotation.set(0, ang, 0);
    dummy.position.set(hx, CURB_H + 5.55, hz); dummy.updateMatrix(); head.setMatrixAt(k, dummy.matrix);
    const fx = -h.d.x * 0.17, fz = -h.d.z * 0.17;
    [['red', 0.36], ['amber', 0], ['green', -0.36]].forEach(([c, dy]) => {
      const B = bulbs[h.axis + c];
      dummy.position.set(hx + fx, CURB_H + 5.55 + dy, hz + fz); dummy.updateMatrix(); B.mesh.setMatrixAt(B.k++, dummy.matrix);
    });
  });
  for (const m of [pole, arm, head]) { m.castShadow = true; scene.add(m); }
  for (const k in bulbs) { bulbs[k].mesh.count = bulbs[k].k; scene.add(bulbs[k].mesh); }
}
let shownPhase = '';
function updateSignals() {
  const ns = lightState('ns'), ew = lightState('ew'), key = ns + ew;
  if (key === shownPhase) return;
  shownPhase = key;
  for (const [axis, st] of [['ns', ns], ['ew', ew]]) for (const c of ['red', 'amber', 'green']) {
    const m = bulbMats[axis + c].color.setHex(LIGHT_COL[c][st === c ? 0 : 1]);
    if (st === c) m.multiplyScalar(3.5);   // lit bulbs glow
  }
}

/* =====================================================================
   DRIVER — follows a lane route (a polyline built from intersections),
   or a direct target (police pursuit), and turns that into throttle,
   brake and steering for its vehicle.
   ===================================================================== */
const _f = new THREE.Vector3();
export class Driver {
  constructor(v, opts = {}) {
    this.v = v; v.ai = this;
    this.cruise = opts.cruise ?? rand(...TRAFFIC.CRUISE);
    this.ignoreLights = !!opts.ignoreLights;
    this.pts = []; this.stops = []; this.k = 0; this.plan = [];
    this.a = -1; this.b = -1;               // last edge added to the route
    this.offset = 0; this.offsetT = 0; this.bypassT = 0; this.blockT = 0;
    this.hold = 0; this.panicT = 0; this.honkT = 0; this.stuckT = 0; this.reverseT = 0;
    this.direct = null;                     // { x, z, stop, ram, speed }
    this.targetSpeed = 0; this.blocker = null;
  }
  // Start on the lane from intersection a toward b, at the point nearest (x, z).
  startOnEdge(a, b, x, z) {
    this.pts = [{ x, z }]; this.stops = []; this.k = 0; this.a = a; this.b = b;
    const d = dirOf(a, b), r = rightOf(d), B = nodePos(b), L = TRAFFIC.LANE;
    const T = { x: B.x - d.x * (RH + 1.6) + r.x * L, z: B.z - d.z * (RH + 1.6) + r.z * L };
    this.pts.push(T); this.stops.push({ i: 1, node: b, axis: Math.abs(d.z) > 0.5 ? 'ns' : 'ew' });
    this.extend(); this.extend();
  }
  // Re-route from wherever the car is now to an intersection (police use this).
  routeTo(goal) {
    const v = this.v, p = v.pos; v.forward(_f);
    const { a, b } = edgeAt(p.x, p.z, _f.x, _f.z);
    this.plan = roadPath(b, goal).slice(1);
    const A = nodePos(a), B = nodePos(b), d = dirOf(a, b), r = rightOf(d), len = Math.hypot(B.x - A.x, B.z - A.z);
    const along = clamp((p.x - A.x) * d.x + (p.z - A.z) * d.z, RH + 1, len - RH - 2.5);
    this.startOnEdge(a, b, A.x + d.x * along + r.x * TRAFFIC.LANE, A.z + d.z * along + r.z * TRAFFIC.LANE);
  }
  // Append the next turn and lane to the route.
  extend() {
    const a = this.a, b = this.b;
    let c = this.plan.length ? this.plan.shift() : -1;
    const nb = roadNeighbors(b);
    if (c < 0 || !nb.includes(c)) { const opts = nb.filter(n => n !== a); c = opts.length ? opts[Math.floor(Math.random() * opts.length)] : a; }
    const d1 = dirOf(a, b), d2 = dirOf(b, c), r1 = rightOf(d1), r2 = rightOf(d2), B = nodePos(b), L = TRAFFIC.LANE;
    const dot = d1.x * d2.x + d1.z * d2.z;
    if (dot < 0.9) {
      const T = this.pts[this.pts.length - 1];
      const E = { x: B.x + d2.x * (RH + 0.6) + r2.x * L, z: B.z + d2.z * (RH + 0.6) + r2.z * L };
      const Q = dot < -0.9 ? { x: B.x + d1.x * 4, z: B.z + d1.z * 4 } : { x: B.x + r1.x * L + r2.x * L, z: B.z + r1.z * L + r2.z * L };
      for (let k = 1; k <= 5; k++) { const t = k / 6, u = 1 - t; this.pts.push({ x: u * u * T.x + 2 * u * t * Q.x + t * t * E.x, z: u * u * T.z + 2 * u * t * Q.z + t * t * E.z }); }
      this.pts.push(E);
    }
    const C = nodePos(c);
    this.pts.push({ x: C.x - d2.x * (RH + 1.6) + r2.x * L, z: C.z - d2.z * (RH + 1.6) + r2.z * L });
    this.stops.push({ i: this.pts.length - 1, node: c, axis: Math.abs(d2.z) > 0.5 ? 'ns' : 'ew' });
    this.a = b; this.b = c;
  }
  panic(from) {
    if (!this.v.driver || !this.v.driver.hum.alive) return;
    if (this.panicT <= 0) { sfx('honk', this.v.pos, { dur: 0.6 }); }
    this.panicT = TRAFFIC.PANIC_TIME;
  }
  // Distance along the route from the car's projection to point index i.
  _alongTo(i, px, pz) {
    let d = 0, x = px, z = pz;
    for (let k = this.k + 1; k <= i && k < this.pts.length; k++) { const p = this.pts[k]; d += Math.hypot(p.x - x, p.z - z); x = p.x; z = p.z; }
    return d;
  }
  update(dt) {
    const v = this.v, ctl = v.ctl, p = v.pos;
    const dr = v.driver;
    if (!dr || !dr.hum.alive || v.wrecked) { ctl.throttle = 0; ctl.brake = v.wrecked ? 0.3 : 0.05; ctl.steer *= 0.95; ctl.horn = false; return; }
    this.panicT = Math.max(0, this.panicT - dt); this.honkT -= dt;
    if (this.hold > 0) { this.hold -= dt; ctl.throttle = 0; ctl.brake = 1; ctl.steer = 0; return; }
    v.forward(_f);
    const fwdX = _f.x, fwdZ = _f.z, fl = Math.hypot(fwdX, fwdZ) || 1, fx = fwdX / fl, fz = fwdZ / fl;
    const speed = v.speed, sp = Math.abs(speed);
    let tx, tz, cap = this.panicT > 0 ? TRAFFIC.PANIC_SPEED : this.cruise, why = '';
    if (this.direct) {
      // ------------------- direct pursuit (police) -------------------
      const D = this.direct;
      tx = D.x; tz = D.z;
      const dist = Math.hypot(tx - p.x, tz - p.z);
      cap = D.speed ?? 30;
      if (D.stop) cap = Math.min(cap, Math.max(0, (dist - D.stop) * 0.9));
    } else {
      // ------------------------ lane following ------------------------
      if (this.pts.length - this.k < 9) this.extend();
      // advance along the polyline
      while (this.k < this.pts.length - 1) {
        const a = this.pts[this.k], b = this.pts[this.k + 1], ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1;
        if (((p.x - a.x) * ex + (p.z - a.z) * ez) / L2 > 1) this.k++; else break;
      }
      if (this.k > 30) { this.pts.splice(0, 20); this.k -= 20; for (const s of this.stops) s.i -= 20; }
      while (this.stops.length && this.stops[0].i <= this.k) this.stops.shift();
      // look-ahead point, walking along the route
      const a = this.pts[this.k], b = this.pts[this.k + 1] || a;
      const ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1, t = clamp(((p.x - a.x) * ex + (p.z - a.z) * ez) / L2, 0, 1);
      let cx = a.x + ex * t, cz = a.z + ez * t, need = 4 + sp * 0.45, k = this.k + 1, segDirX = ex, segDirZ = ez;
      tx = cx; tz = cz;
      const sl = Math.hypot(segDirX, segDirZ) || 1; segDirX /= sl; segDirZ /= sl;
      let walked = 0;
      while (k < this.pts.length) {
        const q = this.pts[k], dd = Math.hypot(q.x - cx, q.z - cz);
        if (walked + dd >= need) { const u = (need - walked) / (dd || 1); tx = cx + (q.x - cx) * u; tz = cz + (q.z - cz) * u; break; }
        walked += dd; cx = q.x; cz = q.z; tx = cx; tz = cz; k++;
      }
      // slow for corners within ~25 m
      let run = 0, px = a.x + ex * t, pz = a.z + ez * t;
      for (let i = this.k + 1; i < this.pts.length - 1 && run < 26; i++) {
        const q = this.pts[i], n = this.pts[i + 1];
        run += Math.hypot(q.x - px, q.z - pz); px = q.x; pz = q.z;
        const nx = n.x - q.x, nz = n.z - q.z, nl = Math.hypot(nx, nz) || 1;
        if ((nx * segDirX + nz * segDirZ) / nl < 0.8) { cap = Math.min(cap, TRAFFIC.TURN_SPEED + run * 0.35); break; }
      }
      // traffic lights
      if (!this.ignoreLights && this.panicT <= 0 && this.stops.length) {
        const s = this.stops[0], ds = this._alongTo(s.i, a.x + ex * t, a.z + ez * t);
        if (ds < 45) {
          const st = lightState(s.axis);
          if (st !== 'green') {
            const canStop = ds > sp * sp / (2 * TRAFFIC.STOP_DECEL) - 1;
            if (st === 'red' || canStop) { const c = Math.max(0, (ds - 0.8) * 0.7); if (c < cap) { cap = c; why = 'light'; } }
          }
        }
      }
      // lateral offset when going around a blockage
      if (this.offset) { const rx = -segDirZ, rz = segDirX; tx += rx * this.offset; tz += rz * this.offset; }
    }
    // ------------------------- obstacles ahead -------------------------
    const dx = tx - p.x, dz = tz - p.z, dl = Math.hypot(dx, dz) || 1;
    const hx = speed >= 0 ? dx / dl : fx, hz = speed >= 0 ? dz / dl : fz;      // corridor follows the steering target
    let gap = Infinity, blocker = null, person = false;
    const look = TRAFFIC.LOOK + sp;
    for (const o of vehicles) {
      if (o === v || o.sunk) continue;
      const rx = o.pos.x - p.x, rz = o.pos.z - p.z;
      if (Math.abs(rx) > look + 8 || Math.abs(rz) > look + 8) continue;
      const along = rx * hx + rz * hz, lat = Math.abs(-rx * hz + rz * hx);
      if (along <= 0 || along > look || lat > 1.5 + o.halfW * 0.5) continue;
      if (this.direct && this.direct.ram && o.driver && o.driver.owner === game.player) continue;  // that's the target
      const g = along - v.halfL - o.halfL;
      if (g < gap) { gap = g; blocker = o; person = false; }
    }
    for (const a of actors) {
      if (!a.alive || !a.active || a.mountQuat) continue;
      const rx = a.pos.x - p.x, rz = a.pos.z - p.z;
      if (Math.abs(rx) > 24 || Math.abs(rz) > 24) continue;
      const along = rx * hx + rz * hz, lat = Math.abs(-rx * hz + rz * hx);
      if (along <= 0 || along > 22 || lat > 1.6) continue;
      if (this.direct && this.direct.ram && a === game.player?.hum) continue;
      const g = along - v.halfL - 0.6;
      if (g < gap) { gap = g; blocker = a; person = true; }
    }
    if (gap < Infinity) {
      const lead = blocker && !person ? Math.max(0, blocker.speed || 0) : 0;
      const c = Math.max(0, (gap - TRAFFIC.FOLLOW_GAP) * 0.8 + lead * 0.6);
      if (c < cap) { cap = c; why = person ? 'person' : 'car'; }
    }
    this.targetSpeed = cap; this.blocker = blocker;
    // honk at people standing in the road, go around stopped cars
    if (why === 'person' || why === 'car') this.blockT += dt; else this.blockT = 0;
    if (this.blockT > TRAFFIC.HONK_AFTER && this.honkT <= 0) { this.honkT = rand(2, 3.5); sfx('honk', p, { dur: rand(0.25, 0.6) }); }
    if (!this.direct && why === 'car' && this.blockT > TRAFFIC.BYPASS_AFTER && Math.abs(blocker.speed || 0) < 0.5 && !this.offset) { this.offset = 3.6; this.offsetT = 6; this.blockT = 0; }
    if (this.offset && (this.offsetT -= dt) <= 0) this.offset = 0;
    // ------------------------- speed control --------------------------
    let thr = 0, brk = 0;
    const err = cap - speed;
    if (err > 0.3) thr = clamp(err * 0.35, 0.18, 1);
    else if (err < -0.6) brk = clamp(-err * 0.22, 0.12, 1);
    if (cap < 0.3 && sp < 1.2) { thr = 0; brk = 1; }
    // stuck against something while trying to go: back up for a moment
    if (cap > 3 && sp < 0.4 && thr > 0.15) this.stuckT += dt; else this.stuckT = Math.max(0, this.stuckT - dt);
    if (this.stuckT > 2.2) { this.reverseT = 1.3; this.stuckT = 0; }
    // ---------------------------- steering ----------------------------
    const lx = dx * -fz + dz * fx, lz = dx * fx + dz * fz;              // target in car space (x = right)
    const alpha = Math.atan2(lx, Math.max(0.1, lz));
    const wb = v.lay.wheels[0][1] - v.lay.wheels[2][1];
    const delta = Math.atan(2 * Math.sin(alpha) * wb / Math.max(4, dl));
    const maxSteer = v.def.steer / (1 + sp / 17);
    let steer = clamp(delta / maxSteer, -1, 1);
    if (lz < 0 && Math.abs(lx) > 0.5) steer = Math.sign(lx);             // target behind: full lock
    if (this.reverseT > 0) { this.reverseT -= dt; thr = -0.7; brk = 0; steer = -steer; }
    ctl.throttle = thr; ctl.brake = brk; ctl.steer = steer; ctl.handbrake = false; ctl.horn = false;
  }
}

/* =====================================================================
   SPAWNING — traffic and parked cars in a ring around the player
   ===================================================================== */
const frustum = new THREE.Frustum(), projM = new THREE.Matrix4(), _v = new THREE.Vector3();
const visible = (x, y, z) => frustum.containsPoint(_v.set(x, y + 1, z));
let spawnT = 0, parkT = 0;
const parkedSlots = new Map();   // slot key → vehicle
function pickType(mix) { let r = Math.random() * mix.reduce((s, m) => s + m[1], 0); for (const [t, w] of mix) { if ((r -= w) <= 0) return t; } return mix[0][0]; }
function clearAt(x, z, r) { for (const o of vehicles) if (Math.hypot(o.pos.x - x, o.pos.z - z) < r) return false; return true; }

// A traffic car with a pedestrian at the wheel.
export function spawnTraffic(a, b, t, type = pickType(TRAFFIC.MIX), opts = {}) {
  const d = dirOf(a, b), r = rightOf(d), A = nodePos(a), B = nodePos(b);
  const len = Math.hypot(B.x - A.x, B.z - A.z) - 2 * RH - 6, along = RH + 3 + clamp(t, 0, 1) * len;
  const x = A.x + d.x * along + r.x * TRAFFIC.LANE, z = A.z + d.z * along + r.z * TRAFFIC.LANE;
  if (!clearAt(x, z, 12)) return null;
  const ped = borrowDriver(); if (!ped) return null;
  const v = spawnVehicle(type, x, z, Math.atan2(d.x, d.z), { role: opts.role || 'traffic' });
  ped.h.activate(x, 0, z, v.heading); ped.vehicle = v;
  v.setOccupant(0, ped.h, ped);
  const drv = new Driver(v, opts);
  drv.startOnEdge(a, b, x, z);
  const sp = drv.cruise * 0.75; v.body.velocity.set(d.x * sp, 0, d.z * sp);
  return v;
}
function trySpawnTraffic(p) {
  for (let tries = 0; tries < 8; tries++) {
    const i = Math.floor(Math.random() * NN), j = Math.floor(Math.random() * NN), a = roadNode(i, j);
    const nb = roadNeighbors(a), b = nb[Math.floor(Math.random() * nb.length)];
    const A = nodePos(a), B = nodePos(b), t = Math.random();
    const x = lerp(A.x, B.x, 0.15 + t * 0.7), z = lerp(A.z, B.z, 0.15 + t * 0.7), dd = Math.hypot(x - p.x, z - p.z);
    if (dd < TRAFFIC.SPAWN_MIN || dd > TRAFFIC.SPAWN_MAX) continue;
    if (dd < 130 && visible(x, 0, z)) continue;
    if (spawnTraffic(a, b, t)) return;
  }
}
// Parked cars on deterministic curb slots along each road.
function spawnParked(p) {
  let parked = 0; for (const v of vehicles) if (v.role === 'parked') parked++;
  if (parked >= TRAFFIC.PARKED_MAX) return;
  const ci = Math.round((p.x - cellX0(0)) / (cellX0(1) - cellX0(0))), cj = Math.round((p.z - cellX0(0)) / (cellX0(1) - cellX0(0)));
  const cands = [];
  for (let i = Math.max(0, ci - 2); i <= Math.min(GRID, ci + 2); i++) for (let j = Math.max(0, cj - 2); j <= Math.min(GRID, cj + 2); j++) {
    const a = roadNode(i, j);
    for (const b of roadNeighbors(a)) {
      if (b < a) continue;
      for (const side of [1, -1]) for (let s = 0; s < 7; s++) {
        const key = a + ':' + b + ':' + side + ':' + s;
        if (parkedSlots.has(key) || hash2(a * 7 + s, b * 3 + side, 99) > TRAFFIC.PARK_DENSITY) continue;
        const A = nodePos(a), B = nodePos(b), d = dirOf(a, b), r = rightOf(d), along = RH + 13 + s * 8.5;
        const x = A.x + d.x * along + r.x * TRAFFIC.PARK_OFFSET * side, z = A.z + d.z * along + r.z * TRAFFIC.PARK_OFFSET * side;
        const dd = Math.hypot(x - p.x, z - p.z);
        if (dd < 28 || dd > 150 || (dd < 75 && visible(x, 0, z))) continue;
        cands.push({ key, x, z, heading: Math.atan2(d.x * side, d.z * side) });
      }
    }
  }
  if (!cands.length) return;
  const c = cands[Math.floor(Math.random() * cands.length)];
  if (!clearAt(c.x, c.z, 6)) { parkedSlots.set(c.key, null); return; }
  const v = spawnVehicle(pickType(TRAFFIC.PARK_MIX), c.x, c.z, c.heading, { role: 'parked', locked: true });
  v.slot = c.key; parkedSlots.set(c.key, v);
}

// Remove a vehicle the traffic system owns (its driver goes back to the pedestrian pool).
export function despawnVehicle(v) {
  const d = v.seats[0];
  if (d && d.owner && d.owner !== game.player && d.owner.h) { v.clearOccupant(0); returnDriver(d.owner); }
  if (v.slot) parkedSlots.delete(v.slot);
  removeVehicle(v);
}

export function initTraffic() { buildSignals(); updateSignals(); }

export function updateTraffic(dt) {
  const P = game.player; if (!P) return;
  const p = P.hum.pos;
  updateSignals();
  for (const v of vehicles) if (v.ai && v.ai.update && v !== P.vehicle) v.ai.update(dt);
  projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(projM);
  // despawn what's far away (wrecks after a while)
  for (let i = vehicles.length - 1; i >= 0; i--) {
    const v = vehicles[i];
    if (v === P.vehicle || (v.role !== 'traffic' && v.role !== 'parked')) continue;
    const d = Math.hypot(v.pos.x - p.x, v.pos.z - p.z);
    const limit = v.role === 'parked' && !v.playerUsed ? TRAFFIC.PARKED_DESPAWN : TRAFFIC.DESPAWN;
    const oldWreck = v.wrecked && v.wreckT > VEH.WRECK_TIME && !visible(v.pos.x, v.pos.y, v.pos.z);
    if ((d > limit && (!visible(v.pos.x, v.pos.y, v.pos.z) || d > limit + 60)) || oldWreck || v.sunk) despawnVehicle(v);
  }
  // keep the streets busy
  if ((spawnT -= dt) <= 0) {
    spawnT = TRAFFIC.SPAWN_EVERY;
    let n = 0; for (const v of vehicles) if (v.role === 'traffic' && v.ai) n++;
    if (n < TRAFFIC.MAX && Math.abs(p.x) < 560 && Math.abs(p.z) < 560) trySpawnTraffic(p);
  }
  if ((parkT -= dt) <= 0) { parkT = 0.7; spawnParked(p); }
}
// Fill the area around a point at once (game start / respawn).
export function populateTraffic(p) {
  projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(projM);
  for (let k = 0; k < 40; k++) {
    let n = 0; for (const v of vehicles) if (v.role === 'traffic') n++;
    if (n >= TRAFFIC.MAX * 0.8) break;
    const i = Math.floor(Math.random() * NN), j = Math.floor(Math.random() * NN), a = roadNode(i, j), nb = roadNeighbors(a), b = nb[Math.floor(Math.random() * nb.length)];
    const A = nodePos(a), d = Math.hypot(A.x - p.x, A.z - p.z);
    if (d < 30 || d > 160) continue;
    spawnTraffic(a, b, Math.random());
  }
  for (let k = 0; k < 12; k++) spawnParked(p);
}

// Traffic reacts to danger: gunfire nearby, crashes, a gun pointed at the driver.
bus.on('gunshot', e => { for (const v of vehicles) if (v.ai instanceof Driver && v.role === 'traffic' && v.pos.distanceTo(e.pos) < 35) v.ai.panic(e.pos); });
bus.on('explosion', e => { for (const v of vehicles) if (v.ai instanceof Driver && v.role === 'traffic' && v.pos.distanceTo(e.pos) < 60) v.ai.panic(e.pos); });
bus.on('vehicleCrash', e => { if (e.v.ai instanceof Driver && e.v.role === 'traffic') e.v.ai.panic(e.v.pos); });
