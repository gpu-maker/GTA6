// police.js — the wanted level (1–5 stars), officers on foot and patrol cars.
// Crimes raise "heat"; enough heat earns stars. Officers spawn out of sight,
// path across the city to you, try to arrest at low levels and shoot at higher
// ones. Cruisers drive the roads to your last known position, chase you directly
// once they see you, ram you from 3 stars and set roadblocks from 4. Stay out of
// sight long enough and the stars fade one by one.
import * as THREE from 'three';
import { game, bus, camera, clamp, lerp, rand, turnToward, lineOfSight, mulberry32 } from './engine.js';
import { NAV, groundHeight, nearestNode, findPath, RH } from './city.js';
import { spawnVehicle, vehicles } from './vehicle.js';
import { Driver, nearestRoadNode, roadNeighbors, nodePos, edgeAt, despawnVehicle } from './traffic.js';
import { Humanoid, policeLook } from './characters.js';
import { makeWeaponModel, npcFire } from './weapons.js';
import { spawnCash, spawnAmmo } from './pickups.js';
import { civiliansNear } from './pedestrians.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const POLICE = {
  STAR_HEAT: [0, 1, 5, 12, 24, 40],      // heat needed for each star level
  CRIME_HEAT: { brawl: 1, shots: 1, assault: 2, kill: 4, assaultCop: 5, killCop: 9, robbery: 6, alarm: 3, explosion: 2, aimCop: 1, carjack: 2, carTheft: 1, copCar: 3, rammedCop: 2, mission: 12 },
  MIN_STARS: { assaultCop: 2, killCop: 3, robbery: 2, copCar: 1, mission: 3 },
  CARJACK_REPORT: 0.35,                   // chance a carjacking is phoned in when no officer saw it
  OFFICERS: [0, 2, 4, 6, 8, 10],          // officers hunting you at each star level
  PATROL: 2,                              // officers walking the beat when you're not wanted
  POOL: 22,
  CRUISERS: [0, 1, 2, 3, 3, 4],           // patrol cars hunting you at each star level
  CRUISER_SPAWN: [95, 175], CRUISER_DESPAWN: 250,
  CRUISER_SPEED: 31,                      // top pursuit speed (m/s)
  CHASE_RANGE: 75,                        // closer than this with sight of you: drive straight at you
  DEPLOY_DIST: 9,                         // on foot: stop this far away and get out
  RAM_STARS: 3,                           // from this level they ram your car
  ROADBLOCK_STARS: 4, ROADBLOCK_EVERY: 26,
  SPAWN_EVERY: 1.3,
  SPAWN_MIN: 42, SPAWN_MAX: 80, DESPAWN: 125,
  SIGHT_RANGE: 75,
  WITNESS_RANGE: 40,                      // gunfire with civilians this close gets reported
  GRACE: 10,                              // seconds police "know" where you are after a crime
  LOSE_TIME: [0, 9, 11, 13, 16, 20],      // seconds out of sight before a star fades
  ENGAGE_RANGE: 26,
  RUN_SPEED: 5.3, WALK_SPEED: 1.35,
  ACCURACY: [0, 0.2, 0.26, 0.32, 0.4, 0.48],
  DAMAGE: [0, 6, 7, 8, 10, 12],
  FIRE_INTERVAL: [0.7, 1.3],
  ARREST_RANGE: 1.7, ARREST_TIME: 1.4, ARREST_MAX_STARS: 2,
  HEALTH: 90,
  CASH: [15, 70], AMMO_DROP: 12,
  CORPSE_TIME: 40,
  BRAWL_WITNESS: 40,                      // fist fights only count if an officer is this close
};
const SHOUTS = ['Police! Drop the weapon!', 'Freeze! Hands where I can see them!', 'Get on the ground!', 'Suspect spotted, moving in!'];

export const wanted = { stars: 0, heat: 0, lostT: 0, seen: false, lastKnown: new THREE.Vector3(), arrestT: 0, flash: 0 };
const pool = [], active = [], units = [];
let roadblock = null, roadblockT = 0;
let spawnT = 0, shoutT = 0, aimCopT = 0;
const _c = new THREE.Vector3(), _e = new THREE.Vector3(), _v = new THREE.Vector3();
const frustum = new THREE.Frustum(), projM = new THREE.Matrix4();

class Officer {
  constructor(hum) {
    this.h = hum; hum.controller = this; this.car = null;
    this.gun = makeWeaponModel('pistol');
    hum.setWeaponModel(this.gun);
    hum.anim.setHands('relaxed', 'grip');
  }
  start(nodeId, mode) {
    this.mode = mode; this.from = nodeId; this.to = nodeId; this.path = null; this.pathT = 0; this.pi = 0;
    this.los = false; this.losT = 0; this.fireT = rand(0.8, 1.6); this.deadT = 0; this.vx = 0; this.vz = 0; this.strafe = 0; this.strafeT = 0;
    this.h.health = POLICE.HEALTH; this.h.anim.reset(); this.h.anim.setHands('relaxed', 'grip'); this.spotted = false;
    const N = NAV.nodes, nb = N[nodeId].nb.filter(e => N[e.to].civ);
    if (nb.length) this.to = nb[Math.floor(Math.random() * nb.length)].to;
  }
  onDamage(hum, amount, info) {
    hum.health -= amount;
    const byPlayer = info.by && info.by === game.player?.hum;
    if (this.mode === 'car') {      // shot through the window
      if (hum.health <= 0) { hum.alive = false; hum.health = 0; this.mode = 'carDead'; hum.anim.setSeat('slumped'); if (byPlayer) bus.emit('crime', { type: 'killCop', pos: hum.pos.clone() }); bus.emit('death', { pos: hum.pos.clone(), kind: 'police' }); }
      else { hum.anim.flinch(); if (byPlayer) bus.emit('crime', { type: 'assaultCop', pos: hum.pos.clone() }); }
      return;
    }
    if (hum.health <= 0) {
      hum.vel.set(this.vx, 0, this.vz);
      hum.kill(info); this.mode = 'dead'; this.deadT = 0;
      spawnCash(hum.pos, Math.round(rand(...POLICE.CASH)));
      spawnAmmo(hum.pos.clone().add(new THREE.Vector3(0.6, 0, 0.3)), 'pistol', POLICE.AMMO_DROP);
      if (byPlayer) bus.emit('crime', { type: 'killCop', pos: hum.pos.clone() });
      bus.emit('death', { pos: hum.pos.clone(), kind: 'police' });
    } else {
      hum.anim.flinch(); sfx('hurt', hum.pos);
      if (byPlayer) bus.emit('crime', { type: 'assaultCop', pos: hum.pos.clone() });
    }
  }
  // Hit by a car: knocked flat (characters.js), then back up and on with the job.
  onKnockDown(hum, info) {
    this.vx = this.vz = 0;
  }
  onRecovered(hum) {
    hum.pos.y = groundHeight(hum.pos.x, hum.pos.z);
    const n = nearestNode(hum.pos.x, hum.pos.z, true); if (n >= 0) { this.from = this.to = n; }
    this.path = null;
    this.h.anim.setHands('relaxed', 'grip');
  }
  // Walk the sidewalk graph (patrol / leaving).
  wander(dt, speed, awayFrom) {
    const N = NAV.nodes, t = N[this.to], h = this.h;
    const dx = t.x - h.pos.x, dz = t.z - h.pos.z, d = Math.hypot(dx, dz);
    if (d < 0.5) {
      const opts = t.nb.filter(e => N[e.to].civ && e.to !== this.from);
      let next = opts.length ? opts[Math.floor(Math.random() * opts.length)].to : this.from;
      if (awayFrom && opts.length) { let bd = -1; for (const e of opts) { const n = N[e.to], dd = Math.hypot(n.x - awayFrom.x, n.z - awayFrom.z); if (dd > bd) { bd = dd; next = e.to; } } }
      this.from = this.to; this.to = next;
    } else { this.vx = dx / d * speed; this.vz = dz / d * speed; }
  }
  // Move toward a point at speed, stopping at `stop` metres.
  approach(x, z, speed, stop) {
    const h = this.h, dx = x - h.pos.x, dz = z - h.pos.z, d = Math.hypot(dx, dz);
    if (d <= stop + 0.1) { this.vx = this.vz = 0; return true; } // margin: the slowdown below would never quite arrive
    const s = Math.min(speed, (d - stop) * 3);
    this.vx = dx / d * s; this.vz = dz / d * s;
    return false;
  }
  chase(dt, pp, dist) {
    if (this.los && dist < 45) { this.path = null; this.approach(pp.x, pp.z, POLICE.RUN_SPEED, 1.25); return; }
    const N = NAV.nodes;
    this.pathT -= dt;
    if (!this.path || this.pathT <= 0 || this.pi >= this.path.length) {
      const goal = wanted.lastKnown;
      this.path = findPath(nearestNode(this.h.pos.x, this.h.pos.z), nearestNode(goal.x, goal.z));
      this.pi = 0; this.pathT = 1.5;
    }
    if (this.path && this.pi < this.path.length) {
      const n = N[this.path[this.pi]];
      if (this.approach(n.x, n.z, POLICE.RUN_SPEED, 0.6)) this.pi++;
    } else this.approach(wanted.lastKnown.x, wanted.lastKnown.z, POLICE.RUN_SPEED, 1.5);
  }
  // Pushed out of a patrol car (getting out to chase, or the car was jacked/destroyed).
  leaveVehicle(v, x, z, reason) {
    const h = this.h;
    this.car = null; h.mountQuat = null; h.anim.setSeat(null);
    h.pos.set(x, groundHeight(x, z), z); h.facing = Math.atan2(x - v.pos.x, z - v.pos.z); h.group.rotation.set(0, h.facing, 0);
    const n = nearestNode(x, z, true); this.from = this.to = Math.max(0, n); this.path = null;
    if (this.mode === 'carDead' || !h.alive) { this.mode = 'dead'; this.deadT = 0; h.alive = true; h.kill({ dir: new THREE.Vector3(x - v.pos.x, 0.2, z - v.pos.z).normalize(), force: 1.5 }); return; }
    this.mode = wanted.stars > 0 ? 'chase' : 'leave';
  }
  update(dt, P) {
    const h = this.h, pp = P.hum.pos;
    const dist = Math.hypot(h.pos.x - pp.x, h.pos.z - pp.z);
    if (this.mode === 'dead') { this.deadT += dt; h.update(dt); return dist; }
    if (this.mode === 'car' || this.mode === 'carDead') { h.update(dt, 0, false); return dist; }
    if (h.downed) {   // knocked down by a car
      this.vx = this.vz = 0;
      if (!h.ragdoll) h.pos.y = groundHeight(h.pos.x, h.pos.z);
      h.update(dt, 0, false); return dist;
    }
    // line of sight (throttled)
    if ((this.losT -= dt) <= 0) {
      this.losT = 0.25 + Math.random() * 0.1;
      this.los = P.alive && dist < POLICE.SIGHT_RANGE && lineOfSight(h.head(_e).setY(h.pos.y + 1.6), P.hum.chest(_c));
    }
    const stars = wanted.stars;
    if (stars === 0 && this.mode !== 'patrol') this.mode = 'leave';
    if (stars > 0 && (this.mode === 'patrol' || this.mode === 'leave')) this.mode = 'chase';
    let engaging = false;
    this.vx = this.vz = 0;
    if (this.mode === 'patrol') this.wander(dt, POLICE.WALK_SPEED, null);
    else if (this.mode === 'leave') this.wander(dt, POLICE.WALK_SPEED * 1.4, pp);
    else if (P.alive) {
      if (this.los && !this.spotted) { this.spotted = true; if (shoutT <= 0) { shoutT = 7; bus.emit('toast', 'Police: ' + SHOUTS[Math.floor(Math.random() * SHOUTS.length)]); sfx('whistle', h.pos); } }
      const canShoot = stars > POLICE.ARREST_MAX_STARS - 1 && stars >= 2;
      if (canShoot && this.los && dist < POLICE.ENGAGE_RANGE) {
        engaging = true;
        // hold position and side-step now and then
        if ((this.strafeT -= dt) <= 0) { this.strafeT = rand(1.2, 2.6); this.strafe = Math.random() < 0.5 ? 0 : (Math.random() < 0.5 ? -1 : 1); }
        if (this.strafe) { const a = Math.atan2(pp.x - h.pos.x, pp.z - h.pos.z) + Math.PI / 2 * this.strafe; this.vx = Math.sin(a) * 1.6; this.vz = Math.cos(a) * 1.6; }
        if (dist > 14) this.approach(pp.x, pp.z, 2.2, 12);
        if ((this.fireT -= dt) <= 0) {
          this.fireT = rand(...POLICE.FIRE_INTERVAL) * (1.15 - stars * 0.06);
          const acc = POLICE.ACCURACY[stars] * clamp(1.15 - dist / 50, 0.2, 1) * (P.sprinting ? 0.6 : 1);
          const dmg = POLICE.DAMAGE[stars];
          npcFire(h, P.hum.chest(_c).clone(), Math.random() < acc, dir => P.hum.damage(dmg, { dir, force: 3, by: h, from: h.pos.clone(), point: P.hum.chest(_v).clone() }));
        }
      } else this.chase(dt, pp, dist);
    }
    // aim at the player while engaging
    if (engaging) {
      const dy = (pp.y + 1.2) - (h.pos.y + 1.4);
      h.anim.setAim(true, Math.atan2(dy, dist), 'pistol');
      h.facing = turnToward(h.facing, Math.atan2(pp.x - h.pos.x, pp.z - h.pos.z), dt * 8);
    } else {
      h.anim.setAim(false);
      if (Math.hypot(this.vx, this.vz) > 0.2) h.facing = turnToward(h.facing, Math.atan2(this.vx, this.vz), dt * 8);
      else if (this.mode === 'chase' && dist < 3) h.facing = turnToward(h.facing, Math.atan2(pp.x - h.pos.x, pp.z - h.pos.z), dt * 8);
    }
    // keep out of the player's capsule
    const px = h.pos.x - pp.x, pz = h.pos.z - pp.z, pd = Math.hypot(px, pz);
    if (pd < 0.8 && pd > 0.001 && P.alive) { h.pos.x += px / pd * (0.8 - pd); h.pos.z += pz / pd * (0.8 - pd); }
    h.pos.x += this.vx * dt; h.pos.z += this.vz * dt;
    h.pos.y = groundHeight(h.pos.x, h.pos.z);
    h.vel.set(this.vx, 0, this.vz);
    h.mesh.castShadow = dist < 50;
    h.update(dt, Math.hypot(this.vx, this.vz), false);
    return dist;
  }
}

export function initPolice() {
  const rng = mulberry32(911);
  for (let k = 0; k < POLICE.POOL; k++) pool.push(new Officer(new Humanoid(policeLook(rng), 'police')));
}
export function officersActive() { return active.filter(o => o.mode !== 'dead').length; }
export const _debugOfficers = active;
export function isOfficer(hum) { return hum && hum.kind === 'police'; }

// Crimes add heat; heat sets the minimum star level.
export function addHeat(type, pos) {
  const amount = POLICE.CRIME_HEAT[type] ?? 1;
  wanted.heat += amount;
  let s = 0;
  for (let i = 1; i <= 5; i++) if (wanted.heat >= POLICE.STAR_HEAT[i]) s = i;
  s = Math.max(s, POLICE.MIN_STARS[type] || 0);
  const before = wanted.stars;
  wanted.stars = Math.min(5, Math.max(wanted.stars, s));
  wanted.heat = Math.max(wanted.heat, POLICE.STAR_HEAT[wanted.stars]);
  wanted.lostT = -POLICE.GRACE;
  if (pos) wanted.lastKnown.copy(pos);
  if (wanted.stars !== before) { wanted.flash = 1.2; bus.emit('wanted', wanted.stars); }
}
export function clearWanted() {
  wanted.stars = 0; wanted.heat = 0; wanted.lostT = 0; wanted.arrestT = 0;
  bus.emit('wanted', 0);
}
export function resetPolice() {
  clearWanted();
  for (let i = active.length - 1; i >= 0; i--) release(i);
  for (const u of units) if (vehicles.includes(u.v) && game.player?.vehicle !== u.v) despawnVehicle(u.v);
  units.length = 0;
  if (roadblock) { for (const v of roadblock.cars) if (vehicles.includes(v) && game.player?.vehicle !== v) despawnVehicle(v); roadblock = null; }
}

function release(i) {
  const o = active[i];
  if (o.car) { const v = o.car, k = v.seats.findIndex(st => st && st.hum === o.h); if (k >= 0) v.clearOccupant(k); o.car = null; }
  o.h.deactivate();
  active.splice(i, 1); pool.push(o);
}
// An officer standing at a point (roadblocks), chasing straight away.
function officerAt(x, z, facing) {
  if (!pool.length) return null;
  const o = pool.pop(); active.push(o);
  o.h.activate(x, groundHeight(x, z), z, facing);
  o.start(Math.max(0, nearestNode(x, z, true)), 'chase');
  return o;
}

/* =====================================================================
   PATROL CARS — a Driver (traffic.js) plus the officers inside it
   ===================================================================== */
class Unit {
  constructor(v) {
    this.v = v; v.role = 'police'; v.sirenOn = true; v.wail = Math.random() < 0.5;
    this.drv = new Driver(v, { ignoreLights: true, cruise: POLICE.CRUISER_SPEED * 0.8 });
    this.state = 'respond'; this.routeT = 0; this.losT = 0; this.los = false; this.stopT = 0; this.goal = -1;
  }
  get crew() { return this.v.seats.filter(Boolean).map(st => st.owner); }
  board(o, seat) { o.mode = 'car'; o.car = this.v; this.v.setOccupant(seat, o.h, o); o.h.setWeaponModel(o.gun); }
  deploy() {          // everyone out: they chase on foot from here
    this.state = 'deployed'; this.drv.direct = null; this.v.ctl.throttle = 0; this.v.ctl.brake = 1;
    for (let i = 0; i < this.v.seats.length; i++) {
      const st = this.v.seats[i]; if (!st) continue;
      const p = this.v.exitPoint(i); this.v.clearOccupant(i); st.owner.leaveVehicle(this.v, p.x, p.z, 'deploy');
    }
    this.v.ai = null;
  }
  update(dt, P) {
    const v = this.v, p = P.hum.pos, d = Math.hypot(v.pos.x - p.x, v.pos.z - p.z);
    const drvSeat = v.seats[0];
    if (this.state === 'deployed' || v.wrecked || !drvSeat || !drvSeat.hum.alive || drvSeat.owner === P) {
      if (this.state !== 'deployed') this.state = 'lost';
      if (drvSeat && drvSeat.owner === P) v.sirenOn = false;
      return d;
    }
    if ((this.losT -= dt) <= 0) {
      this.losT = 0.3;
      this.los = P.alive && d < POLICE.SIGHT_RANGE + 30 && lineOfSight(_e.copy(v.pos).setY(v.pos.y + 1.2), P.hum.chest(_c));
    }
    if (wanted.stars === 0) {     // stand down: lights off, back into traffic
      if (this.state !== 'leave') { this.state = 'leave'; v.sirenOn = false; this.drv.direct = null; this.drv.ignoreLights = false; this.drv.cruise = 12; this.drv.routeTo(nearestRoadNode(v.pos.x + rand(-400, 400), v.pos.z + rand(-400, 400))); }
      return d;
    }
    if (this.state === 'leave') { this.state = 'respond'; v.sirenOn = true; this.drv.ignoreLights = true; this.drv.cruise = POLICE.CRUISER_SPEED * 0.8; }
    const pv = P.vehicle;
    if (this.los && d < POLICE.CHASE_RANGE && P.alive) {
      if (pv) {
        // chase the car: ram it from 3 stars, otherwise tail it and box it in when it stops
        const ram = wanted.stars >= POLICE.RAM_STARS, vel = pv.body.velocity, lead = clamp(d / 25, 0.15, 1.1);
        pv.forward(_c);
        if (ram) this.drv.direct = { x: pv.pos.x + vel.x * lead, z: pv.pos.z + vel.z * lead, ram: true, speed: POLICE.CRUISER_SPEED + 4 };
        else this.drv.direct = { x: pv.pos.x - _c.x * 9, z: pv.pos.z - _c.z * 9, stop: 0, ram: false, speed: Math.min(POLICE.CRUISER_SPEED, Math.max(Math.abs(pv.speed) + 6, (d - 10) * 0.8)) };
        if (Math.abs(pv.speed) < 1.5 && d < 14 && Math.abs(v.speed) < 2) { if ((this.stopT += dt) > 1.2) this.deploy(); } else this.stopT = 0;
      } else {
        this.drv.direct = { x: p.x, z: p.z, stop: POLICE.DEPLOY_DIST, ram: false, speed: 24 };
        if (d < POLICE.DEPLOY_DIST + 5 && Math.abs(v.speed) < 2.5) { if ((this.stopT += dt) > 0.4) this.deploy(); } else this.stopT = 0;
      }
    } else {
      // drive the roads toward where you were last seen
      if (this.drv.direct) { this.drv.direct = null; this.routeT = 0; }
      if ((this.routeT -= dt) <= 0) {
        this.routeT = 2.5;
        const g = nearestRoadNode(wanted.lastKnown.x, wanted.lastKnown.z);
        if (g !== this.goal || this.drv.pts.length - this.drv.k < 3) { this.goal = g; this.drv.routeTo(g); }
      }
      if (d < 25 && Math.abs(v.speed) < 2 && !pv) { if ((this.stopT += dt) > 2) this.deploy(); }
    }
    return d;
  }
}
function spawnUnit(p) {
  if (pool.length < 2) return;
  for (let tries = 0; tries < 12; tries++) {
    const a = nearestRoadNode(p.x + rand(-1, 1) * POLICE.CRUISER_SPAWN[1], p.z + rand(-1, 1) * POLICE.CRUISER_SPAWN[1]);
    const nb = roadNeighbors(a), b = nb[Math.floor(Math.random() * nb.length)];
    const A = nodePos(a), B = nodePos(b), L = Math.hypot(B.x - A.x, B.z - A.z), dx = (B.x - A.x) / L, dz = (B.z - A.z) / L;
    const along = RH + 6 + Math.random() * (L - 2 * RH - 12), x = A.x + dx * along - dz * 1.75, z = A.z + dz * along + dx * 1.75;
    const dd = Math.hypot(x - p.x, z - p.z);
    if (dd < POLICE.CRUISER_SPAWN[0] || dd > POLICE.CRUISER_SPAWN[1]) continue;
    if (dd < 140 && frustum.containsPoint(_v.set(x, 1, z))) continue;
    if (vehicles.some(o => Math.hypot(o.pos.x - x, o.pos.z - z) < 10)) continue;
    const v = spawnVehicle('police', x, z, Math.atan2(dx, dz), { role: 'police' });
    const u = new Unit(v);
    for (let s = 0; s < 2 && pool.length; s++) {
      const o = pool.pop(); active.push(o);
      o.h.activate(x, 0, z, v.heading); o.start(Math.max(0, nearestNode(x, z, true)), 'car');
      u.board(o, s);
    }
    u.drv.startOnEdge(a, b, x, z);
    u.drv.routeTo(nearestRoadNode(wanted.lastKnown.x, wanted.lastKnown.z));
    v.body.velocity.set(dx * 12, 0, dz * 12);
    units.push(u);
    return;
  }
}
// Two cruisers across the road a couple of blocks ahead of you, officers behind them.
function placeRoadblock(P) {
  const pv = P.vehicle; if (!pv || Math.abs(pv.speed) < 8 || pool.length < 2) return;
  const vel = pv.body.velocity, sp = Math.hypot(vel.x, vel.z);
  let { a, b } = edgeAt(pv.pos.x, pv.pos.z, vel.x / sp, vel.z / sp);
  for (let k = 0; k < 2; k++) {          // carry on straight two more blocks if the road does
    const next = 2 * b - a;              // node ids are linear in the grid, so this is the next one straight on
    if (!roadNeighbors(b).includes(next)) break;
    a = b; b = next;
  }
  const A = nodePos(a), B = nodePos(b), L = Math.hypot(B.x - A.x, B.z - A.z), dx = (B.x - A.x) / L, dz = (B.z - A.z) / L;
  const cx = B.x - dx * (RH + 14), cz = B.z - dz * (RH + 14);
  if (Math.hypot(cx - pv.pos.x, cz - pv.pos.z) < 70) return;
  const cars = [];
  for (const side of [-1, 1]) {
    const x = cx - dz * side * 2.6, z = cz + dx * side * 2.6;
    if (vehicles.some(o => Math.hypot(o.pos.x - x, o.pos.z - z) < 5)) continue;
    const v = spawnVehicle('police', x, z, Math.atan2(dx, dz) + side * (Math.PI / 2 - 0.35), { role: 'police' });
    v.sirenOn = true; cars.push(v);
    const o = officerAt(x - dx * 4 - dz * side * 1.5, z - dz * 4 + dx * side * 1.5, Math.atan2(-dx, -dz));
    if (o) o.mode = 'chase';
  }
  roadblock = { cars, x: cx, z: cz };
  bus.emit('toast', 'Dispatch: roadblock set up ahead!');
}
function updateUnits(dt, P) {
  let seen = false;
  for (let i = units.length - 1; i >= 0; i--) {
    const u = units[i], d = u.update(dt, P);
    if (u.los && (u.state === 'respond' || u.state === 'deployed') && wanted.stars > 0) seen = true;
    const v = u.v, hidden = !frustum.containsPoint(_v.set(v.pos.x, v.pos.y + 1, v.pos.z));
    const gone = d > POLICE.CRUISER_DESPAWN || (u.state === 'leave' && d > 120 && hidden) || (v.wrecked && d > 90 && hidden) || v.sunk;
    if (gone && P.vehicle !== v) {
      for (const o of u.crew) { const k = active.indexOf(o); if (k >= 0) release(k); }
      units.splice(i, 1);
      despawnVehicle(v);
    } else if (P.vehicle === v) units.splice(i, 1);   // you stole it
  }
  // roadblocks: clear when far behind
  if (roadblock) {
    const far = Math.hypot(roadblock.x - P.hum.pos.x, roadblock.z - P.hum.pos.z) > 260;
    if (far || wanted.stars === 0) { for (const v of roadblock.cars) if (v !== P.vehicle && vehicles.includes(v)) despawnVehicle(v); roadblock = null; }
  }
  return seen;
}
export const policeUnits = units;
function spawnOfficer(p, mode) {
  const N = NAV.nodes;
  // candidates in the spawn ring, preferring ones the camera can't see
  const ring = [], hidden = [];
  for (const n of N) {
    if (!n.civ) continue;
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d < POLICE.SPAWN_MIN || d > POLICE.SPAWN_MAX) continue;
    ring.push(n);
    if (!frustum.containsPoint(_v.set(n.x, n.y + 1, n.z))) hidden.push(n);
  }
  const list = hidden.length ? hidden : ring;
  let best = list.length ? list[Math.floor(Math.random() * list.length)] : null;
  if (!best) { // far outside the city: come from the nearest edge of it
    const id = nearestNode(p.x, p.z, true); if (id < 0) return;
    best = N[id];
    if (Math.hypot(best.x - p.x, best.z - p.z) < 25) return;
  }
  const o = pool.pop(); active.push(o);
  o.h.activate(best.x, best.y, best.z, Math.atan2(p.x - best.x, p.z - best.z));
  o.start(best.id, mode);
}

export function updatePolice(dt) {
  const P = game.player; if (!P) return;
  const p = P.hum.pos;
  shoutT -= dt; aimCopT -= dt;
  wanted.flash = Math.max(0, wanted.flash - dt);
  projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(projM);
  let seen = false, near = false;
  for (let i = active.length - 1; i >= 0; i--) {
    const o = active[i], d = o.update(dt, P);
    if (o.mode !== 'dead' && o.mode !== 'patrol' && o.mode !== 'leave' && o.los) seen = true;
    if (o.mode !== 'dead' && o.mode !== 'car' && o.mode !== 'carDead' && d < POLICE.ARREST_RANGE) near = true;
    if (o.mode === 'car' || o.mode === 'carDead') continue;      // their patrol car decides when they go
    const offscreen = !frustum.containsPoint(_v.set(o.h.pos.x, o.h.pos.y + 1, o.h.pos.z));
    if ((o.mode === 'dead' && (o.deadT > POLICE.CORPSE_TIME || d > 90)) ||
        (o.mode === 'leave' && d > 60 && offscreen) || d > POLICE.DESPAWN) release(i);
  }
  if (updateUnits(dt, P)) seen = true;
  // pointing a gun at an officer is a crime too
  if (game.aimTarget && isOfficer(game.aimTarget) && aimCopT <= 0) { aimCopT = 3; addHeat('aimCop', p); }
  // wanted level fades while no officer can see you
  wanted.seen = seen;
  if (wanted.stars > 0) {
    if (seen) { wanted.lostT = Math.min(wanted.lostT, 0); wanted.lastKnown.copy(p); }
    else if ((wanted.lostT += dt) > POLICE.LOSE_TIME[wanted.stars]) {
      wanted.stars--; wanted.heat = POLICE.STAR_HEAT[wanted.stars]; wanted.lostT = 0;
      bus.emit('wanted', wanted.stars);
      if (wanted.stars === 0) bus.emit('toast', 'You lost the cops');
    }
  }
  if (wanted.stars >= POLICE.ROADBLOCK_STARS && !roadblock && (roadblockT -= dt) <= 0) { roadblockT = POLICE.ROADBLOCK_EVERY; placeRoadblock(P); }
  // arrest: an officer close by at a low wanted level, and you're not shooting
  if (P.alive && wanted.stars > 0 && wanted.stars <= POLICE.ARREST_MAX_STARS && near && game.time - P.lastFire > 1.5 && !P.sprinting && (!P.vehicle || Math.abs(P.vehicle.speed) < 1.5)) {
    wanted.arrestT += dt;
    if (wanted.arrestT >= POLICE.ARREST_TIME) { wanted.arrestT = 0; bus.emit('arrested'); }
  } else wanted.arrestT = Math.max(0, wanted.arrestT - dt * 2);
  // dispatch
  if ((spawnT -= dt) <= 0 && P.alive) {
    spawnT = POLICE.SPAWN_EVERY;
    const hunting = active.filter(o => o.mode === 'chase').length;
    const patrols = active.filter(o => o.mode === 'patrol').length;
    const cars = units.filter(u => u.state === 'respond').length, room = units.length < POLICE.CRUISERS[5] + 2;
    if (room && wanted.stars > 0 && cars < POLICE.CRUISERS[wanted.stars] && Math.abs(p.x) < 560 && Math.abs(p.z) < 560) spawnUnit(p);
    else if (pool.length && wanted.stars > 0 && !P.vehicle && hunting < POLICE.OFFICERS[wanted.stars]) spawnOfficer(p, 'chase');
    else if (pool.length && wanted.stars === 0 && patrols < POLICE.PATROL && Math.abs(p.x) < 500 && Math.abs(p.z) < 500) spawnOfficer(p, 'patrol');
  }
}

// ------------------------------ CRIMES -------------------------------
const copsNear = (pos, r) => active.some(o => o.mode !== 'dead' && o.h.pos.distanceTo(pos) < r);
bus.on('crime', e => {
  if (e.type === 'brawl' && !copsNear(e.pos, POLICE.BRAWL_WITNESS)) return;
  if (e.type === 'carjack' && !copsNear(e.pos, 60) && Math.random() > POLICE.CARJACK_REPORT) return;
  if (e.type === 'carTheft' && !copsNear(e.pos, 40)) return;
  addHeat(e.type, e.pos);
});
bus.on('enterVehicle', v => { if (v.def.siren) { addHeat('copCar', v.pos); bus.emit('toast', "You stole a police cruiser!"); } });
bus.on('vehicleCrash', e => {
  const P = game.player; if (!P || !P.vehicle || !e.other) return;
  if ((e.v === P.vehicle && e.other.def.siren) || (e.other === P.vehicle && e.v.def.siren)) addHeat('rammedCop', P.hum.pos);
});
bus.on('gunshot', e => {
  const P = game.player;
  if (!P || e.by !== P.hum || wanted.stars > 0) return;
  // reported if there are witnesses (civilians or officers) nearby
  const cops = active.some(o => o.mode !== 'dead' && o.h.pos.distanceTo(e.pos) < POLICE.SIGHT_RANGE);
  if (cops || civiliansNear(e.pos, POLICE.WITNESS_RANGE) > 0) addHeat('shots', e.pos);
});
bus.on('explosion', e => { if (e.by === game.player?.hum) addHeat('explosion', e.pos); });
