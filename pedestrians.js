// pedestrians.js — civilians that walk the sidewalks, cross at crosswalks, chat in
// small groups, and react: flee and scream at gunfire, cower when it's close,
// put their hands up when a gun is pointed at them, and ragdoll when killed.
import * as THREE from 'three';
import { game, bus, camera, clamp, lerp, rand, turnToward, mulberry32 } from './engine.js';
import { NAV, groundHeight, nearestNode } from './city.js';
import { Humanoid, randomLook } from './characters.js';
import { spawnCash } from './pickups.js';
import { queueStrike } from './weapons.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const PEDS = {
  POOL: 54,               // humanoids built up front and reused (traffic drivers come from here too)
  MAX_ACTIVE: 26,         // walking around at once
  SPAWN_MIN: 38,          // spawn ring around the player (m)
  SPAWN_MAX: 88,
  DESPAWN: 118,
  SPAWN_EVERY: 0.2,       // seconds between spawn attempts
  WALK_SPEED: [1.05, 1.55],
  FLEE_SPEED: [4.6, 5.8],
  PANIC_RADIUS: 45,       // gunshots scare people this far away
  COWER_RADIUS: 12,       // closer than this some people crouch instead of running
  CALM_TIME: [10, 18],    // seconds of fleeing before calming down
  GROUP_CHANCE: 0.25,     // chance a spawn is a chatting group of 2–3
  CROSS_CHANCE: 0.35,     // chance to cross the street at a corner
  HEALTH: 60,
  CASH: [4, 60],          // dropped on death
  CORPSE_TIME: 45,
  HANDS_UP_CHANCE: 0.75,  // when aimed at: hands up (else run)
  ANIM_FAR: 55,           // beyond this, animation updates at a lower rate
  SHADOW_DIST: 45,
  BRAWLER_CHANCE: 0.35,   // chance someone you punch puts their fists up and fights back
  PUNCH_DAMAGE: [5, 9],
  PUNCH_EVERY: [0.8, 1.35],
  FIGHT_TIME: 25,         // seconds before a brawler gives up
  JACKED_FIGHT: 0.45,     // chance a tough driver you pull out swings at you instead of running
  DODGE_SPEED: 5.5,       // sidestep speed when a car comes at them
};
const QUIPS = ['You picked the wrong guy!', "Oh, it's on!", 'Bring it!', 'Big mistake, pal!', 'You want some?!'];
let quipT = 0;

const pool = [], active = [];
let spawnT = 0, screamGap = 0;
const frustum = new THREE.Frustum(), projM = new THREE.Matrix4(), _v = new THREE.Vector3(), _t = new THREE.Vector3();

class Ped {
  constructor(hum) { this.h = hum; hum.controller = this; this.vx = 0; this.vz = 0; }
  start(state, from, to, side) {
    this.state = state; this.from = from; this.to = to; this.side = side;
    this.walk = rand(...PEDS.WALK_SPEED); this.run = rand(...PEDS.FLEE_SPEED);
    this.timer = 0; this.threat = new THREE.Vector3(); this.aimed = 0; this.aimReact = null; this.deadT = 0; this.animAcc = 0; this.frame = 0;
    this.tough = Math.random() < PEDS.BRAWLER_CHANCE; this.punchT = 0.4; this.punchSide = 'L';
    this.vehicle = null; this.dodgeT = 0; this.dvx = 0; this.dvz = 0;
    this.h.health = PEDS.HEALTH; this.h.anim.reset();
  }
  // Point to walk to: the next corner, offset sideways so people don't walk in a single file.
  target(out) {
    const N = NAV.nodes, a = N[this.from], b = N[this.to];
    let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    return out.set(b.x - dz * this.side, 0, b.z + dx * this.side);
  }
  nextNode(flee) {
    const N = NAV.nodes;
    const opts = N[this.to].nb.filter(e => N[e.to].civ && e.to !== this.from);
    if (!opts.length) return this.from;
    if (flee) { // the neighbour furthest from the danger, with a little randomness
      let best = opts[0].to, bd = -1;
      for (const e of opts) { const n = N[e.to], d = Math.hypot(n.x - this.threat.x, n.z - this.threat.z) + Math.random() * 6; if (d > bd) { bd = d; best = e.to; } }
      return best;
    }
    const cross = opts.filter(e => e.cross), ring = opts.filter(e => !e.cross);
    if (cross.length && Math.random() < PEDS.CROSS_CHANCE) return cross[Math.floor(Math.random() * cross.length)].to;
    const list = ring.length ? ring : opts;
    return list[Math.floor(Math.random() * list.length)].to;
  }
  // Fists up: walk into range and trade punches with the player.
  fight() {
    if (this.state !== 'fight' && quipT <= 0) { quipT = 6; bus.emit('toast', 'Pedestrian: ' + QUIPS[Math.floor(Math.random() * QUIPS.length)]); }
    this.state = 'fight'; this.timer = PEDS.FIGHT_TIME; this.punchT = 0.5;
    this.h.anim.setSpecial(null); this.h.anim.setGuard(true); this.h.anim.setHands('fist');
  }
  calm() { this.h.anim.setGuard(false); this.h.anim.setHands('relaxed'); }
  // ---- as a driver (traffic.js seats them; vehicle.js pushes them out) ----
  beingJacked() { if (this.vehicle && this.vehicle.ai) this.vehicle.ai.hold = 2; }
  leaveVehicle(v, x, z, reason) {
    const h = this.h;
    this.vehicle = null; h.mountQuat = null; h.anim.setSeat(null);
    h.pos.set(x, groundHeight(x, z), z); h.facing = Math.atan2(x - v.pos.x, z - v.pos.z);
    h.group.rotation.set(0, h.facing, 0);
    this.vx = this.vz = 0;
    // walk the sidewalk graph from the nearest corner
    const n = nearestNode(x, z, true), N = NAV.nodes;
    if (n >= 0) { this.from = n; const nb = N[n].nb.filter(e => N[e.to].civ); this.to = nb.length ? nb[Math.floor(Math.random() * nb.length)].to : n; }
    this.threat.copy(v.pos);
    if (this.state === 'seatDead' || !h.alive) {          // a body slumps out of the door
      this.state = 'dead'; this.deadT = 0;
      h.alive = true; h.kill({ dir: new THREE.Vector3(x - v.pos.x, 0.2, z - v.pos.z).normalize(), force: 1.5 });
      spawnCash(h.pos, Math.round(rand(...PEDS.CASH)));
      return;
    }
    this.state = 'walk';
    if (reason === 'jacked' && this.tough && Math.random() < PEDS.JACKED_FIGHT) { this.fight(); return; }
    this.flee();
    if (screamGap <= 0) { screamGap = 0.6; sfx('scream', h.pos, { pitch: 0.8 + h.h * 0.1 + Math.random() * 0.5 }); }
  }
  // A car is about to hit them: jump sideways, away from its path.
  dodge(v) {
    if (this.state === 'dead' || this.state === 'driving' || this.state === 'seatDead' || this.dodgeT > 0) return;
    const h = this.h, f = v.forward(_t);
    let px = -f.z, pz = f.x;                                // perpendicular to the car's path
    if ((h.pos.x - v.pos.x) * px + (h.pos.z - v.pos.z) * pz < 0) { px = -px; pz = -pz; }
    this.dvx = px * PEDS.DODGE_SPEED; this.dvz = pz * PEDS.DODGE_SPEED; this.dodgeT = 0.45;
    this.threat.copy(v.pos);
    if (this.state !== 'fight') this.flee();
    if (screamGap <= 0 && Math.random() < 0.7) { screamGap = 0.8; sfx('scream', h.pos, { pitch: 0.8 + h.h * 0.1 + Math.random() * 0.5 }); }
  }
  panic(from, close, melee) {
    if (this.state === 'driving' || this.state === 'seatDead') { if (this.vehicle && this.vehicle.ai && this.vehicle.ai.panic) this.vehicle.ai.panic(from); return; }
    if (this.state === 'dead' || (melee && this.state === 'fight')) return;
    this.calm();
    this.threat.copy(from);
    if (this.state === 'flee') { this.timer = Math.max(this.timer, rand(...PEDS.CALM_TIME) * 0.6); return; }
    if (close && Math.random() < 0.4) { this.state = 'cower'; this.timer = rand(3, 6); this.h.anim.setSpecial('cower'); }
    else this.flee();
    if (screamGap <= 0 && Math.random() < 0.6) { screamGap = 0.6; sfx('scream', this.h.pos, { pitch: 0.8 + this.h.h * 0.1 + Math.random() * 0.5 }); }
  }
  flee() {
    this.calm();
    this.state = 'flee'; this.timer = rand(...PEDS.CALM_TIME); this.h.anim.setSpecial(null);
    // turn around if the current corner is toward the danger
    const N = NAV.nodes, t = N[this.to];
    if (Math.hypot(t.x - this.threat.x, t.z - this.threat.z) < Math.hypot(this.h.pos.x - this.threat.x, this.h.pos.z - this.threat.z)) {
      const f = this.from; this.from = this.to; this.to = f;
    }
  }
  // Hit by a car: down they go (characters.js runs the ragdoll), screaming.
  onKnockDown(hum, info) {
    this.calm(); this.vx = this.vz = 0; this.dodgeT = 0;
    if (info && info.from) this.threat.copy(info.from);
    if (screamGap <= 0) { screamGap = 0.6; sfx('scream', hum.pos, { pitch: 0.8 + hum.h * 0.1 + Math.random() * 0.5 }); }
  }
  // Back on their feet: get away from the road (or, if tough and the player did it, fight).
  onRecovered(hum) {
    hum.pos.y = groundHeight(hum.pos.x, hum.pos.z);
    const n = nearestNode(hum.pos.x, hum.pos.z, true), N = NAV.nodes;
    if (n >= 0) { this.from = n; const nb = N[n].nb.filter(e => N[e.to].civ); this.to = nb.length ? nb[Math.floor(Math.random() * nb.length)].to : n; }
    this.state = 'walk';
    this.flee();
  }
  onDamage(hum, amount, info) {
    hum.health -= amount;
    const byPlayer = info.by && info.by === game.player?.hum;
    if (this.state === 'driving') {   // shot or hurt at the wheel
      if (hum.health <= 0) {
        hum.alive = false; hum.health = 0; this.state = 'seatDead'; hum.anim.setSeat('slumped');
        if (byPlayer) bus.emit('crime', { type: 'kill', pos: hum.pos.clone() });
        bus.emit('death', { pos: hum.pos.clone(), kind: 'civilian' });
      } else {
        hum.anim.flinch(); sfx('hurt', hum.pos);
        if (this.vehicle && this.vehicle.ai && this.vehicle.ai.panic) this.vehicle.ai.panic(info.from || hum.pos);
        if (byPlayer) bus.emit('crime', { type: 'assault', pos: hum.pos.clone() });
      }
      return;
    }
    if (hum.health <= 0) {
      hum.vel.set(this.vx, 0, this.vz);
      hum.kill(info);
      this.state = 'dead'; this.deadT = 0;
      spawnCash(hum.pos, Math.round(rand(...PEDS.CASH)));
      if (byPlayer) bus.emit('crime', { type: 'kill', pos: hum.pos.clone() });
      bus.emit('death', { pos: hum.pos.clone(), kind: 'civilian' });
    } else {
      hum.anim.flinch();
      sfx('hurt', hum.pos);
      if (info.melee && byPlayer && (this.tough || this.state === 'fight')) this.fight();
      else { this.panic(info.from || hum.pos, false); if (this.state !== 'flee') this.flee(); }
      if (byPlayer) bus.emit('crime', { type: info.melee ? 'brawl' : 'assault', pos: hum.pos.clone() });
    }
  }
  update(dt, playerPos) {
    const h = this.h;
    const dist = Math.hypot(h.pos.x - playerPos.x, h.pos.z - playerPos.z);
    if (this.state === 'dead') { this.deadT += dt; h.update(dt); return dist; }
    if (this.state === 'driving' || this.state === 'seatDead') { h.mesh.castShadow = false; h.update(dt, 0, false); return dist; }
    if (h.downed) {   // knocked down by a car: ragdolling, or getting back up
      this.vx = this.vz = 0; this.dodgeT = 0;
      if (!h.ragdoll) h.pos.y = groundHeight(h.pos.x, h.pos.z);
      h.update(dt, 0, false); return dist;
    }
    // reaction to a gun pointed at them
    if (game.aimTarget === h) {
      this.aimed = 0;
      if (this.state !== 'handsup' && this.state !== 'cower' && dist < 22) {
        if (this.aimReact === null) this.aimReact = Math.random() < PEDS.HANDS_UP_CHANCE ? 'up' : 'run';
        if (this.aimReact === 'up') { this.calm(); this.state = 'handsup'; h.anim.setSpecial('handsUp'); }
        else if (this.state !== 'flee') { this.threat.copy(playerPos); this.flee(); }
      }
    } else this.aimed += dt;
    let speed = 0;
    switch (this.state) {
      case 'walk': case 'flee': {
        if (this.state === 'flee' && (this.timer -= dt) <= 0) { this.state = 'walk'; }
        speed = this.state === 'flee' ? this.run : this.walk;
        this.target(_t);
        const dx = _t.x - h.pos.x, dz = _t.z - h.pos.z, d = Math.hypot(dx, dz);
        if (d < 0.45) { const nx = this.nextNode(this.state === 'flee'); this.from = this.to; this.to = nx; }
        else { this.vx = lerp(this.vx, dx / d * speed, Math.min(1, dt * 6)); this.vz = lerp(this.vz, dz / d * speed, Math.min(1, dt * 6)); }
        break;
      }
      case 'talk':
        if ((this.timer -= dt) <= 0) { this.state = 'walk'; h.anim.setSpecial(null); }
        this.vx = this.vz = 0;
        break;
      case 'cower':
        this.vx = this.vz = 0;
        if ((this.timer -= dt) <= 0) this.flee();
        break;
      case 'fight': {
        const P = game.player, dx = playerPos.x - h.pos.x, dz = playerPos.z - h.pos.z, d = Math.hypot(dx, dz);
        if (!P.alive || d > 18 || (this.timer -= dt) <= 0) { this.threat.copy(playerPos); this.flee(); break; }
        h.facing = turnToward(h.facing, Math.atan2(dx, dz), dt * 10);
        if (d > 1.05) { const sp = d > 3 ? 4.2 : 1.8; this.vx = dx / d * sp; this.vz = dz / d * sp; } else this.vx = this.vz = 0;
        if ((this.punchT -= dt) <= 0 && d < 1.45) {
          this.punchT = rand(...PEDS.PUNCH_EVERY);
          this.punchSide = this.punchSide === 'L' ? 'R' : 'L';
          h.anim.punch(this.punchSide);
          sfx('swing', h.pos);
          queueStrike(h, P.hum, rand(...PEDS.PUNCH_DAMAGE), 2.5, 1.5);
        }
        break;
      }
      case 'handsup':
        this.vx = this.vz = 0;
        h.facing = turnToward(h.facing, Math.atan2(playerPos.x - h.pos.x, playerPos.z - h.pos.z), dt * 5);
        if (this.aimed > 0.8) { this.threat.copy(playerPos); this.flee(); }
        break;
    }
    if (this.dodgeT > 0) { this.dodgeT -= dt; this.vx = this.dvx; this.vz = this.dvz; }
    // keep a little personal space from the player
    const px = h.pos.x - playerPos.x, pz = h.pos.z - playerPos.z, pd = Math.hypot(px, pz);
    if (pd < 0.7 && pd > 0.001 && game.player.alive) { h.pos.x += px / pd * (0.7 - pd); h.pos.z += pz / pd * (0.7 - pd); }
    h.pos.x += this.vx * dt; h.pos.z += this.vz * dt;
    h.pos.y = groundHeight(h.pos.x, h.pos.z);
    const sp = Math.hypot(this.vx, this.vz);
    if (sp > 0.2 && this.state !== 'handsup' && this.state !== 'fight') h.facing = turnToward(h.facing, Math.atan2(this.vx, this.vz), dt * 8);
    h.vel.set(this.vx, 0, this.vz);
    // distant pedestrians animate at a lower rate and stop casting shadows
    h.mesh.castShadow = dist < PEDS.SHADOW_DIST;
    this.animAcc += dt;
    if (dist < PEDS.ANIM_FAR || (++this.frame % 3) === 0) { h.update(this.animAcc, sp, false); this.animAcc = 0; }
    else { h.group.position.copy(h.pos); h.group.rotation.y = h.facing; }
    return dist;
  }
}

export function initPeds() {
  const rng = mulberry32(4242);
  for (let k = 0; k < PEDS.POOL; k++) pool.push(new Ped(new Humanoid(randomLook(rng), 'civilian')));
}

function visible(x, y, z) { return frustum.containsPoint(_v.set(x, y + 1, z)); }
function pickSpawnNode(p, relaxed) {
  const N = NAV.nodes, min = relaxed ? 10 : PEDS.SPAWN_MIN, list = [];
  for (const n of N) {
    if (!n.civ) continue;
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d < min || d > PEDS.SPAWN_MAX) continue;
    if (!relaxed && d < 70 && visible(n.x, n.y, n.z)) continue;   // never pop into view up close
    list.push(n);
  }
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}
function take() { const ped = pool.pop(); active.push(ped); return ped; }
function spawn(p, relaxed = false) {
  const n = pickSpawnNode(p, relaxed); if (!n) return;
  const N = NAV.nodes, ring = n.nb.filter(e => !e.cross && N[e.to].civ);
  if (!ring.length) return;
  const b = N[ring[Math.floor(Math.random() * ring.length)].to];
  if (Math.random() < PEDS.GROUP_CHANCE && pool.length >= 3 && active.length < PEDS.MAX_ACTIVE - 2) {
    const cx = lerp(n.x, b.x, 0.5), cz = lerp(n.z, b.z, 0.5), k = 2 + (Math.random() < 0.5 ? 1 : 0), a0 = Math.random() * Math.PI;
    const dur = rand(25, 55);
    for (let i = 0; i < k; i++) {
      const a = a0 + i / k * Math.PI * 2, x = cx + Math.sin(a) * 0.75, z = cz + Math.cos(a) * 0.75;
      const ped = take();
      ped.h.activate(x, groundHeight(x, z), z, Math.atan2(cx - x, cz - z));
      ped.start('talk', n.id, b.id, rand(-0.9, 0.9));
      ped.timer = dur + rand(0, 6);
      ped.h.anim.setSpecial('talk');
    }
    return;
  }
  const ped = take(), t = Math.random(), side = rand(-1.0, 1.0);
  let dx = b.x - n.x, dz = b.z - n.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
  const x = lerp(n.x, b.x, t) - dz * side, z = lerp(n.z, b.z, t) + dx * side;
  ped.h.activate(x, groundHeight(x, z), z, Math.atan2(dx, dz));
  ped.start('walk', n.id, b.id, side);
}
function release(i) {
  const ped = active[i];
  ped.h.deactivate();
  active.splice(i, 1); pool.push(ped);
}

export function updatePeds(dt) {
  const P = game.player; if (!P) return;
  const p = P.hum.pos;
  screamGap -= dt; quipT -= dt;
  projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(projM);
  for (let i = active.length - 1; i >= 0; i--) {
    const ped = active[i], d = ped.update(dt, p);
    if (ped.state === 'driving' || ped.state === 'seatDead') continue;   // traffic.js owns these
    const gone = ped.state === 'dead' ? (ped.deadT > PEDS.CORPSE_TIME || d > 90) : d > PEDS.DESPAWN;
    if (gone && !(d < 70 && visible(ped.h.pos.x, ped.h.pos.y, ped.h.pos.z) && ped.state === 'dead' && ped.deadT < PEDS.CORPSE_TIME)) release(i);
  }
  // separation between walkers
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
    const a = active[i].h, b = active[j].h;
    if (!a.alive || !b.alive || a.mountQuat || b.mountQuat) continue;
    const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, d2 = dx * dx + dz * dz;
    if (d2 < 0.36 && d2 > 1e-6) { const d = Math.sqrt(d2), push = (0.6 - d) * 0.5; a.pos.x += dx / d * push; a.pos.z += dz / d * push; b.pos.x -= dx / d * push; b.pos.z -= dz / d * push; }
  }
  if ((spawnT -= dt) <= 0) {
    spawnT = PEDS.SPAWN_EVERY;
    const alive = active.filter(q => q.state !== 'dead' && q.state !== 'driving' && q.state !== 'seatDead').length;
    if (alive < PEDS.MAX_ACTIVE && pool.length) spawn(p);
  }
}

// Fill the streets around a point straight away (game start), visible or not.
export function populatePeds(p) {
  const walking = () => active.filter(q => q.state !== 'driving' && q.state !== 'seatDead').length;
  for (let k = 0; k < 60 && walking() < PEDS.MAX_ACTIVE && pool.length > 8; k++) spawn(p, true);
}

// Traffic drivers are pedestrians lent to a vehicle; they come back when it despawns.
export function borrowDriver() {
  if (!pool.length) return null;
  const ped = pool.pop(); active.push(ped);
  ped.start('driving', 0, 0, 0);
  return ped;
}
export function returnDriver(ped) {
  const i = active.indexOf(ped); if (i < 0) return;
  ped.vehicle = null; ped.h.mountQuat = null; ped.h.anim.setSeat(null);
  release(i);
}

// Witnesses for the wanted system.
export function civiliansNear(pos, r) {
  let n = 0;
  for (const ped of active) if (ped.state !== 'dead' && Math.hypot(ped.h.pos.x - pos.x, ped.h.pos.z - pos.z) < r) n++;
  return n;
}
export const pedCount = () => active.length;

// ---------------------------- REACTIONS ------------------------------
function scare(pos, radius, melee = false) {
  for (const ped of active) {
    const d = Math.hypot(ped.h.pos.x - pos.x, ped.h.pos.z - pos.z);
    if (d < radius) ped.panic(pos, d < PEDS.COWER_RADIUS && !melee, melee);
  }
}
bus.on('gunshot', e => scare(e.pos, PEDS.PANIC_RADIUS));
bus.on('explosion', e => scare(e.pos, PEDS.PANIC_RADIUS * 1.4));
bus.on('melee', e => scare(e.pos, 12, true));
bus.on('death', e => scare(e.pos, 25));
