// missions.js — mission markers around the city and three starter jobs:
//   Hot Parcel    — a timed delivery in a box truck
//   Getaway       — escape a 3-star police response, then drop the car off
//   Harbor Sprint — a checkpoint race through the streets against two rivals
// Walk into a marker (with no wanted level) to start. Objectives, timers and
// race positions are published in `missionState` for the HUD and minimap.
import * as THREE from 'three';
import { game, bus, scene, clamp } from './engine.js';
import { CURB_H } from './city.js';
import { vehicles, spawnVehicle, removeVehicle } from './vehicle.js';
import { Driver, roadNode, roadPath, nodePos, despawnVehicle } from './traffic.js';
import { borrowDriver } from './pedestrians.js';
import { wanted, addHeat } from './police.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const MISSION = {
  START_RADIUS: 2.2,        // step this close to a marker to start
  ARRIVE_RADIUS: 7,         // drop-off zones
  ARRIVE_SPEED: 4,          // ...and you must be nearly stopped
  CHECKPOINT_RADIUS: 11,
  RETRY_DELAY: 6,           // seconds before markers come back after a mission ends
  OUT_OF_CAR_FAIL: 25,      // seconds you can leave the mission vehicle
  DELIVERY_TIME: 115, DELIVERY_PAY: 900, DELIVERY_BONUS: 12,   // per second left
  GETAWAY_PAY: 2500,
  RACE_PAY: [1500, 700, 300],
  RIVAL_SPEED: [24, 27],
};
const DEFS = [
  { id: 'delivery', title: 'Hot Parcel', giver: 'Rosa at Harborline Freight', color: 0xff9f1c, letter: 'D', x: 409.5, z: -120,
    intro: "Rosa: Truck's loaded, the client's waiting across town and they don't do late. Go!" },
  { id: 'getaway', title: 'Getaway', giver: 'Vinnie', color: 0xe63946, letter: 'G', x: -40, z: 89.2,
    intro: "Vinnie: The crew just cleaned out Meridian Savings. Car's out front. Lose the cops, then bring it to the lock-up." },
  { id: 'race', title: 'Harbor Sprint', giver: 'Dee', color: 0x2ec4f0, letter: 'R', x: -9, z: -58,
    intro: 'Dee: Six checkpoints, one lap, two of my fastest drivers. Beat them and the purse is yours.' },
];
export const sideMarkers = DEFS;
export const missionState = { active: null, title: '', objective: '', timer: null, pos: null, target: null, targetLabel: '', checkpoints: [], cpIndex: 0, markers: DEFS, available: true, countdown: 0 };

// ------------------------------ MARKERS -------------------------------
const MARK_GEO = new THREE.CylinderGeometry(1.4, 1.4, 3.2, 24, 1, true);
const RING_GEO = new THREE.RingGeometry(1.25, 1.6, 32);
const CP_GEO = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true);
function beamMat(color, opacity) { return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }); }
export function makeMarker(color, r = 1) {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(MARK_GEO, beamMat(color, 0.32)); beam.position.y = 1.6; g.add(beam);
  const ring = new THREE.Mesh(RING_GEO, beamMat(color, 0.9)); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring);
  g.scale.set(r, 1, r); beam.userData.noAO = ring.userData.noAO = true;
  scene.add(g); return g;
}
const startMarkers = DEFS.map(d => { const m = makeMarker(d.color); m.position.set(d.x, CURB_H, d.z); return m; });
let target = null;                     // destination marker mesh
const cpMeshes = [];

/* =====================================================================
   MISSION FLOW
   ===================================================================== */
let cur = null, retryT = 0;
const P = () => game.player;
function setObjective(text) { missionState.objective = text; bus.emit('objective', text); }
function setTarget(x, z, label, r = MISSION.ARRIVE_RADIUS, color = 0xffd23f) {
  if (target) scene.remove(target);
  target = makeMarker(color, r / 1.4); target.position.set(x, 0.02, z);
  missionState.target = { x, z }; missionState.targetLabel = label;
}
function clearTarget() { if (target) scene.remove(target); target = null; missionState.target = null; missionState.targetLabel = ''; }
function start(def) {
  cur = { def, step: 0, t: 0, outT: 0, vehicles: [], rivals: [] };
  missionState.active = def.id; missionState.title = def.title; missionState.timer = null; missionState.pos = null; missionState.countdown = 0;
  bus.emit('banner', { big: def.title.toUpperCase(), small: def.giver, kind: 'start' });
  bus.emit('toast', def.intro, 6);
  sfx('checkpoint');
  START[def.id](cur);
}
function end(passed, msg, pay = 0) {
  if (!cur) return;
  if (cur.def.id === 'race' && cur.step === 1 && P().alive) P().locked = false;   // ended during the countdown
  if (passed) { P().addMoney(pay); bus.emit('banner', { big: 'MISSION PASSED', small: `${msg}  +$${pay.toLocaleString()}`, kind: 'pass' }); sfx('success'); bus.emit('cash', pay); }
  else { bus.emit('banner', { big: 'MISSION FAILED', small: msg, kind: 'fail' }); sfx('fail'); }
  // tidy up: mission cars you're not sitting in go back to being ordinary traffic
  for (const v of cur.vehicles) if (vehicles.includes(v)) v.role = 'traffic';
  for (const r of cur.rivals) if (vehicles.includes(r.v)) { r.v.role = 'traffic'; if (r.v.ai) { r.v.ai.cruise = 12; r.v.ai.ignoreLights = false; } }
  clearTarget(); for (const m of cpMeshes) scene.remove(m); cpMeshes.length = 0;
  missionState.active = null; missionState.objective = ''; missionState.timer = null; missionState.pos = null; missionState.checkpoints = []; missionState.countdown = 0;
  bus.emit('objective', '');
  cur = null; retryT = MISSION.RETRY_DELAY;
}
export const cancelMission = reason => end(false, reason);
const inVeh = v => P().vehicle === v;
const near = (x, z, r) => Math.hypot(P().hum.pos.x - x, P().hum.pos.z - z) < r;
// Common rule: the mission vehicle must survive and you can't abandon it for long.
function guardVehicle(m, v, dt, what) {
  if (!v || !vehicles.includes(v) || v.wrecked || v.sunk) { end(false, `The ${what} was destroyed.`); return false; }
  if (!inVeh(v)) {
    m.outT += dt;
    if (m.outT > MISSION.OUT_OF_CAR_FAIL) { end(false, `You abandoned the ${what}.`); return false; }
  } else m.outT = 0;
  return true;
}

// ---------------------------- HOT PARCEL ------------------------------
const START = {}, UPDATE = {};
START.delivery = m => {
  const v = spawnVehicle('truck', 405.95, -126, Math.PI, { role: 'mission', color: 0xe9a23b, cargoText: 'HARBORLINE FREIGHT' });
  m.vehicles.push(v); m.truck = v;
  setObjective('Get in the Harborline truck');
  missionState.target = { x: v.pos.x, z: v.pos.z }; missionState.targetLabel = 'Truck';
};
UPDATE.delivery = (m, dt) => {
  const v = m.truck;
  if (!guardVehicle(m, v, dt, 'truck')) return;
  if (m.step === 0) {
    missionState.target = { x: v.pos.x, z: v.pos.z };
    if (inVeh(v)) { m.step = 1; m.left = MISSION.DELIVERY_TIME; setTarget(-360, 165.5, 'Drop-off'); setObjective('Deliver the parcel to the Juniper depot'); sfx('checkpoint'); }
    return;
  }
  m.left -= dt; missionState.timer = m.left;
  if (!inVeh(v)) setObjective('Get back in the truck!'); else setObjective('Deliver the parcel to the Juniper depot');
  if (m.left <= 0) { end(false, 'The client gave up waiting.'); return; }
  if (inVeh(v) && Math.hypot(v.pos.x + 360, v.pos.z - 165.5) < MISSION.ARRIVE_RADIUS && Math.abs(v.speed) < MISSION.ARRIVE_SPEED) {
    const bonus = Math.round(m.left * MISSION.DELIVERY_BONUS);
    end(true, `Delivered with ${Math.ceil(m.left)}s to spare.`, MISSION.DELIVERY_PAY + bonus);
  }
};

// ------------------------------ GETAWAY -------------------------------
START.getaway = m => {
  const v = spawnVehicle('sports', -40, 85.95, Math.PI / 2, { role: 'mission', color: 0x1e1e22 });
  m.vehicles.push(v); m.car = v;
  setObjective('Get in the getaway car');
  missionState.target = { x: v.pos.x, z: v.pos.z }; missionState.targetLabel = 'Car';
};
UPDATE.getaway = (m, dt) => {
  const v = m.car;
  if (!guardVehicle(m, v, dt, 'getaway car')) return;
  if (m.step === 0) {
    missionState.target = { x: v.pos.x, z: v.pos.z };
    if (inVeh(v)) { m.step = 1; addHeat('mission', P().hum.pos); setObjective('Lose the cops'); clearTarget(); bus.emit('toast', 'Dispatch: All units, armed robbery at Meridian Savings! Black Vantor fleeing the scene!', 4); }
    return;
  }
  if (m.step === 1) {
    setObjective(inVeh(v) ? 'Lose the cops' : 'Get back in the getaway car');
    if (wanted.stars === 0) { m.step = 2; setTarget(300, 405.2, 'Lock-up'); setObjective('Drop the car at the Saltbreak lock-up'); sfx('checkpoint'); }
    return;
  }
  if (wanted.stars > 0) { m.step = 1; clearTarget(); return; }
  setObjective(inVeh(v) ? 'Drop the car at the Saltbreak lock-up' : 'Get back in the getaway car');
  if (inVeh(v) && Math.hypot(v.pos.x - 300, v.pos.z - 405.2) < MISSION.ARRIVE_RADIUS && Math.abs(v.speed) < MISSION.ARRIVE_SPEED) {
    end(true, 'Clean getaway. Vinnie owes you one.', MISSION.GETAWAY_PAY);
  }
};

// --------------------------- HARBOR SPRINT ----------------------------
const RACE_NODES = [[6, 8], [9, 8], [9, 3], [4, 3], [4, 6], [6, 6]];   // checkpoints at intersections; the last is the finish
START.race = m => {
  const cps = RACE_NODES.map(([i, j]) => roadNode(i, j));
  m.cps = cps; m.cpIndex = 0;
  missionState.checkpoints = cps.map(id => nodePos(id)); missionState.cpIndex = 0;
  cps.forEach((id, k) => {
    const p = nodePos(id), mesh = new THREE.Mesh(CP_GEO, beamMat(k === cps.length - 1 ? 0xffffff : 0x2ec4f0, k === 0 ? 0.32 : 0.12));
    mesh.scale.set(MISSION.CHECKPOINT_RADIUS * 0.7, 9, MISSION.CHECKPOINT_RADIUS * 0.7); mesh.position.set(p.x, 4.5, p.z); mesh.userData.noAO = true; scene.add(mesh); cpMeshes.push(mesh);
  });
  // the grid: you in the outer lane, rivals beside and behind you
  for (const o of [...vehicles]) if (Math.abs(o.pos.x + 3.5) < 6 && o.pos.z > -85 && o.pos.z < -40 && o.role !== 'mission' && o !== P().vehicle) despawnVehicle(o);
  const car = spawnVehicle('sports', -5.25, -62, 0, { role: 'mission', color: 0x2ec4f0 });
  m.vehicles.push(car); m.car = car;
  const route = [];
  let from = roadNode(6, 6);
  route.push(from);
  for (const id of cps) { const seg = roadPath(from, id); route.push(...seg.slice(1)); from = id; }
  [[-1.75, -62, 0xffc145], [-1.75, -72, 0xff6b1a]].forEach(([x, z, color], k) => {
    const ped = borrowDriver(); if (!ped) return;
    const v = spawnVehicle(k ? 'bike' : 'sports', x, z, 0, { role: 'mission', color });
    ped.h.activate(x, 0, z, 0); ped.vehicle = v; v.setOccupant(0, ped.h, ped);
    const drv = new Driver(v, { ignoreLights: true, cruise: MISSION.RIVAL_SPEED[k] });
    drv.startOnEdge(roadNode(6, 5), roadNode(6, 6), x, z);
    drv.plan = route.slice(1);
    // startOnEdge already queued a couple of random turns: rebuild with the plan
    drv.pts = drv.pts.slice(0, 2); drv.stops = drv.stops.slice(0, 1); drv.a = roadNode(6, 5); drv.b = roadNode(6, 6); drv.extend(); drv.extend();
    drv.hold = 99;
    m.rivals.push({ v, drv, cp: 0, done: false, place: 0 });
  });
  setObjective('Get in your race car');
  missionState.target = { x: car.pos.x, z: car.pos.z }; missionState.targetLabel = 'Race car';
};
function raceProgress(cpIdx, x, z, cps) {
  if (cpIdx >= cps.length) return 1e9;
  const p = nodePos(cps[cpIdx]);
  return cpIdx * 10000 - Math.hypot(p.x - x, p.z - z);
}
UPDATE.race = (m, dt) => {
  const car = m.car;
  if (!guardVehicle(m, car, dt, 'race car')) return;
  if (m.step === 0) {
    missionState.target = { x: car.pos.x, z: car.pos.z };
    if (inVeh(car)) { m.step = 1; m.count = 3.5; P().locked = true; setObjective('Get ready…'); }
    return;
  }
  if (m.step === 1) {   // countdown
    const before = Math.ceil(m.count); m.count -= dt; missionState.countdown = Math.max(0, m.count);
    if (Math.ceil(m.count) !== before && m.count > 0) sfx('checkpoint');
    if (m.count <= 0) {
      m.step = 2; P().locked = false; for (const r of m.rivals) r.drv.hold = 0; missionState.countdown = 0;
      bus.emit('banner', { big: 'GO!', small: '', kind: 'go' }); sfx('success'); m.t = 0;
      setObjective('Race through every checkpoint');
    }
    return;
  }
  m.t += dt; missionState.timer = -m.t;   // negative: the HUD counts up
  const cps = m.cps;
  // your checkpoints
  const next = nodePos(cps[m.cpIndex]);
  if (Math.hypot(car.pos.x - next.x, car.pos.z - next.z) < MISSION.CHECKPOINT_RADIUS) {
    cpMeshes[m.cpIndex].visible = false; m.cpIndex++; missionState.cpIndex = m.cpIndex; sfx('checkpoint');
    if (cpMeshes[m.cpIndex]) cpMeshes[m.cpIndex].material.opacity = 0.32;
  }
  // rivals
  for (const r of m.rivals) {
    if (r.done || !vehicles.includes(r.v) || r.v.wrecked) continue;
    const q = nodePos(cps[r.cp]);
    if (Math.hypot(r.v.pos.x - q.x, r.v.pos.z - q.z) < MISSION.CHECKPOINT_RADIUS + 3) { r.cp++; if (r.cp >= cps.length) { r.done = true; r.finishT = m.t; } }
  }
  // standings
  const me = m.cpIndex >= cps.length ? 1e9 - m.t : raceProgress(m.cpIndex, car.pos.x, car.pos.z, cps);
  let place = 1;
  for (const r of m.rivals) { const sc = r.done ? 1e9 - r.finishT : (vehicles.includes(r.v) && !r.v.wrecked ? raceProgress(r.cp, r.v.pos.x, r.v.pos.z, cps) : -1e9); if (sc > me) place++; }
  missionState.pos = { place, of: m.rivals.length + 1, cp: Math.min(m.cpIndex + 1, cps.length), cps: cps.length };
  setObjective(inVeh(car) ? `Checkpoint ${Math.min(m.cpIndex + 1, cps.length)}/${cps.length}` : 'Get back in your race car!');
  if (m.cpIndex >= cps.length) {
    const pay = MISSION.RACE_PAY[place - 1] || 0, ord = ['1st', '2nd', '3rd'][place - 1] || place + 'th';
    if (pay > 0) end(true, `You finished ${ord} in ${m.t.toFixed(1)}s.`, pay); else end(false, `You finished ${ord}.`);
    return;
  }
  if (m.rivals.length && m.rivals.every(r => r.done)) { end(false, 'Both rivals beat you to the line.'); return; }
  const tgt = nodePos(cps[m.cpIndex]); missionState.target = { x: tgt.x, z: tgt.z }; missionState.targetLabel = m.cpIndex === cps.length - 1 ? 'Finish' : 'Checkpoint';
};

// ------------------------------ UPDATE --------------------------------
export function updateMissions(dt) {
  const player = P(); if (!player) return;
  retryT = Math.max(0, retryT - dt);
  const t = game.time;
  const can = !cur && !missionState.active && retryT <= 0 && wanted.stars === 0;   // not during a story chapter either
  missionState.available = can;
  startMarkers.forEach((mk, k) => {
    mk.visible = can;
    mk.children[0].material.opacity = 0.22 + 0.12 * Math.sin(t * 3 + k);
    if (can && player.alive && !player.vehicle && near(DEFS[k].x, DEFS[k].z, MISSION.START_RADIUS)) start(DEFS[k]);
  });
  if (target) target.children[0].material.opacity = 0.25 + 0.12 * Math.sin(t * 4);
  if (!cur) return;
  if (!player.alive) { end(false, 'You were wasted.'); return; }
  UPDATE[cur.def.id](cur, dt);
}
bus.on('arrested', () => { if (cur) end(false, 'You got busted.'); });
