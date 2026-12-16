// player.js — the player character (movement, aiming, health, armor, money,
// death), the orbit / over-the-shoulder camera, and keyboard, mouse and
// touch input.
import * as THREE from 'three';
import * as PHYS from './physics.js';
import {
  ENGINE, G, game, bus, camera, canvas, world, PMAT, RAY_STATIC, clamp, lerp, damp, smoothstep, wrapAngle, turnToward,
} from './engine.js';
import { CITY_EDGE, CURB_H, terrainHeight, groundHeight, CITY } from './city.js';
import { Humanoid, PLAYER_LOOK } from './characters.js';
import { VEH, findEnterable, playerDrive } from './vehicle.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const PLAYER = {
  WALK_SPEED: 2.4,       // m/s
  SPRINT_SPEED: 7.2,
  AIM_SPEED: 2.3,        // max speed while aiming
  ACCEL_GROUND: 32,
  ACCEL_AIR: 6,
  JUMP_VELOCITY: 6.6,
  TURN_RATE: 11,         // rad/s
  MASS: 70,
  RADIUS: 0.3,
  MAX_HEALTH: 100,
  MAX_ARMOR: 100,
  START_MONEY: 500,
  REGEN_TO: 0.5,         // health regenerates up to this fraction...
  REGEN_RATE: 5,         // ...at this many points per second...
  REGEN_DELAY: 7,        // ...once you've gone this long without being hurt
  FACE_AFTER_FIRE: 1.2,  // seconds the player keeps facing the crosshair after hip-firing
  MELEE_FACE_DIST: 3.2,  // stay squared up to someone you punched while they're this close
};
export const CAM = {
  DIST: 5.2, MIN: 2.2, MAX: 11, HEIGHT: 1.55,
  MOUSE_SENS: 0.0024, TOUCH_SENS: 0.0055,
  PITCH_MIN: -0.5, PITCH_MAX: 1.2,
  AIM_DIST: 2.4,         // over-the-shoulder distance
  AIM_SHOULDER: 0.78,    // sideways offset to the right
  AIM_HEIGHT: 1.62,
  AIM_FOV: 48,
  SNIPER_FOV: 16,
  CHASE_RETURN: 1.4,     // seconds after you stop looking around before the car camera swings back behind
  CHASE_PULL: 0.06,      // extra distance per m/s
  CHASE_FOV: 0.32,       // extra degrees of FOV per m/s (up to +14)
};
// Settings the pause menu can change (saved in localStorage by ui.js).
export const SETTINGS = { sens: 1, invertY: false };
export const SPAWN = { x: 40, z: -19, facing: Math.PI };

/* =====================================================================
   PLAYER
   ===================================================================== */
const rayFrom = new PHYS.Vec3(), rayTo = new PHYS.Vec3(), rayRes = new PHYS.RaycastResult(), _jk = new THREE.Vector3();
export class Player {
  constructor() {
    this.hum = new Humanoid(PLAYER_LOOK, 'player');
    this.hum.controller = this;
    this.hum.activate(SPAWN.x, CURB_H, SPAWN.z, SPAWN.facing);
    const r = PLAYER.RADIUS;
    this.body = new PHYS.Body({
      mass: PLAYER.MASS, fixedRotation: true, material: PMAT.player, linearDamping: 0, ccd: true,
      collisionFilterGroup: G.PLAYER, collisionFilterMask: G.STATIC | G.PROP | G.VEHICLE | G.PED,
    });
    for (const y of [-0.6, 0, 0.6]) this.body.addShape(new PHYS.Sphere(r), new PHYS.Vec3(0, y, 0));
    this.body.allowSleep = false;
    world.addBody(this.body); this.inWorld = true;
    this.health = PLAYER.MAX_HEALTH; this.armor = 0; this.money = PLAYER.START_MONEY;
    this.alive = true; this.locked = false;
    this.facingTarget = SPAWN.facing; this.grounded = false; this.airTime = 0; this.jumpLock = 0; this.animSpeed = 0; this.speed = 0;
    this.aiming = false; this.faceCam = false; this.meleeTarget = null; this.meleeUntil = 0; this.lastFire = -99; this.lastHurt = -99; this.sprinting = false;
    this.safe = new THREE.Vector3(); this.safeTimer = 0;
    this.vehicle = null; this.entering = null;
  }
  get feet() { return this.hum.pos; }
  get model() { return this.hum.group; }
  addMoney(n) { this.money += Math.round(n); }
  spend(n) { const t = Math.min(this.money, Math.round(n)); this.money -= t; return t; }
  markFired() { this.lastFire = game.time; }
  velocity() { const v = this.body.velocity; return new THREE.Vector3(v.x, v.y, v.z); }
  spawn(x, z, facing, minFeetY = -Infinity) {
    const y = Math.max(CURB_H, groundHeight(x, z), minFeetY) + 0.95;
    this.body.position.set(x, y, z); this.body.previousPosition.copy(this.body.position); this.body.interpolatedPosition.copy(this.body.position);
    this.body.velocity.set(0, 0, 0);
    this.hum.pos.set(x, y - 0.9, z);
    this.hum.facing = facing; this.facingTarget = facing;
    this.safe.set(x, y, z);
  }
  preStep(dt, input, camYaw, arsenal) {
    const b = this.body, v = b.velocity;
    if (!this.alive) return;
    if (this.hum.downed) {               // knocked flat by a car: no control until back on your feet
      if (this.inWorld) { v.x = 0; v.z = 0; }
      input.jump = false; this.aiming = false; this.faceCam = false; return;
    }
    if (this.vehicle) { playerDrive(this.vehicle, this.locked ? { x: 0, y: 0 } : input); input.jump = false; return; }
    if (this.entering && this.updateEntering(dt)) { input.jump = false; return; }
    this.jumpLock = Math.max(0, this.jumpLock - dt);
    rayFrom.copy(b.position); rayTo.set(b.position.x, b.position.y - 1.2, b.position.z);
    world.raycastClosest(rayFrom, rayTo, RAY_STATIC, rayRes);
    const gd = rayRes.hasHit ? rayRes.distance : Infinity;
    this.grounded = this.jumpLock <= 0 && gd < 1.02 && v.y < 3;
    const w = arsenal.w;
    this.aiming = !this.locked && input.aim;   // with fists this is the guard
    this.faceCam = this.aiming || (!w.melee && game.time - this.lastFire < PLAYER.FACE_AFTER_FIRE);
    // camera-relative movement
    let mx = 0, mz = 0;
    const len = this.locked ? 0 : Math.hypot(input.x, input.y);
    if (len > 0.05) {
      const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw), rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
      mx = fx * input.y + rx * input.x; mz = fz * input.y + rz * input.x;
      const ml = Math.hypot(mx, mz) || 1, mag = Math.min(1, len);
      mx = mx / ml * mag; mz = mz / ml * mag;
      if (!this.faceCam) this.facingTarget = Math.atan2(mx, mz);
    }
    if (this.faceCam) this.facingTarget = camYaw + Math.PI;
    // fists: keep squared up to whoever you just punched (and while your guard is up)
    const mt = this.meleeTarget;
    if (w.melee && mt && mt.alive && (game.time < this.meleeUntil || this.aiming) &&
        Math.hypot(mt.pos.x - this.hum.pos.x, mt.pos.z - this.hum.pos.z) < PLAYER.MELEE_FACE_DIST) {
      this.facingTarget = Math.atan2(mt.pos.x - this.hum.pos.x, mt.pos.z - this.hum.pos.z);
    } else this.meleeTarget = null;
    this.sprinting = input.sprint && !this.aiming && len > 0.05;
    const speed = this.aiming ? PLAYER.AIM_SPEED : this.sprinting ? PLAYER.SPRINT_SPEED : PLAYER.WALK_SPEED;
    const tvx = mx * speed, tvz = mz * speed;
    const acc = (this.grounded ? PLAYER.ACCEL_GROUND : PLAYER.ACCEL_AIR) * dt;
    const dvx = tvx - v.x, dvz = tvz - v.z, dl = Math.hypot(dvx, dvz);
    if (dl <= acc) { v.x = tvx; v.z = tvz; } else { v.x += dvx / dl * acc; v.z += dvz / dl * acc; }
    if (input.jump && this.grounded && !this.locked) {
      v.y = PLAYER.JUMP_VELOCITY; this.jumpLock = 0.25; this.grounded = false; this.airTime = 1;
    } else if (this.grounded && gd > 0.93 && v.y <= 0.5) {
      v.y = Math.min(v.y, -2.5); // hug the ground stepping off curbs and down slopes
    }
    input.jump = false;
  }
  postStep(dt, arsenal, rig) {
    const hum = this.hum;
    if (!this.alive) { hum.update(dt); return; }
    if (hum.ragdoll) {   // knocked down: the ragdoll moves the body (and the camera follows the hips)
      this.speed = 0; this.sprinting = false; this.aiming = false; this.faceCam = false;
      hum.update(dt);
      this.regen(dt);
      return;
    }
    if (this.vehicle) {   // seated: the vehicle places the body each frame
      this.speed = Math.abs(this.vehicle.speed); this.sprinting = false; this.aiming = false; this.faceCam = false;
      hum.update(dt, 0, false);
      this.regen(dt);
      return;
    }
    const p = this.body.interpolatedPosition, v = this.body.velocity;
    hum.pos.set(p.x, p.y - 0.9, p.z);
    hum.facing = turnToward(hum.facing, this.facingTarget, PLAYER.TURN_RATE * (this.faceCam ? 1.8 : 1) * dt);
    hum.vel.set(v.x, v.y, v.z);
    this.speed = Math.hypot(v.x, v.z);
    // signed speed so walking backwards while aiming plays the walk cycle in reverse
    const fwd = v.x * Math.sin(hum.facing) + v.z * Math.cos(hum.facing);
    this.animSpeed = lerp(this.animSpeed, this.speed * (fwd < -0.3 ? -1 : 1), damp(12, dt));
    this.airTime = this.grounded ? 0 : this.airTime + dt;
    const w = arsenal.w, pitch = clamp(-rig.pitch + 0.08, -1.0, 1.0);
    hum.anim.setAim(this.faceCam && !w.melee && !(w.throwable && !this.aiming), pitch, w.throwable ? 'throw' : (w.pose || 'pistol'));
    hum.anim.setCarry(w.pose === 'rifle');
    hum.anim.setGuard(!!w.melee && (this.aiming || game.time - this.lastFire < 1.6));
    hum.anim.setHands(w.melee ? 'fist' : (this.faceCam && !w.throwable ? 'grip' : 'relaxed'), w.melee ? 'fist' : 'grip');
    hum.update(dt, this.animSpeed, this.airTime > 0.14 || this.jumpLock > 0);
    this.regen(dt);
    // safety: deep water or falling out of the world
    this.safeTimer -= dt;
    if (this.grounded && hum.pos.y > CITY.WATER_Y + 0.1 && this.safeTimer <= 0) { this.safe.copy(this.body.position); this.safeTimer = 0.5; }
    if (hum.pos.y < CITY.WATER_Y - 1.1) {
      this.body.position.set(this.safe.x, this.safe.y + 0.2, this.safe.z); this.body.velocity.set(0, 0, 0);
      this.body.previousPosition.copy(this.body.position); this.body.interpolatedPosition.copy(this.body.position);
      if (terrainHeight(hum.pos.x, hum.pos.z) < CITY.WATER_Y) bus.emit('toast', 'The water gets too deep out there');
    }
    if (hum.pos.y < -40) this.spawn(SPAWN.x, SPAWN.z, SPAWN.facing);
  }
  regen(dt) {
    if (game.time - this.lastHurt > PLAYER.REGEN_DELAY && this.health < PLAYER.MAX_HEALTH * PLAYER.REGEN_TO)
      this.health = Math.min(PLAYER.MAX_HEALTH * PLAYER.REGEN_TO, this.health + PLAYER.REGEN_RATE * dt);
  }

  // ------------------------------ VEHICLES ------------------------------
  // F: get out, or walk to the nearest door (pulling out whoever is driving).
  tryUse() {
    if (!this.alive || this.locked || this.entering || this.hum.downed) return;
    if (this.vehicle) { this.exitVehicle('exit'); return; }
    const v = findEnterable(this.hum.pos);
    if (!v) return;
    const d = v.seats[0];
    if (v.seats.some((st, i) => st && st.hum.kind === 'police' && st.hum.alive)) { bus.emit('toast', "There are officers in that car"); return; }
    const door = v.exitPoint(0);
    this.entering = { v, t: 0, jack: !!(d && d.owner !== this), door, done: false };
    if (d && d.owner && d.owner.beingJacked) d.owner.beingJacked(v);
    v.ctl.throttle = 0; v.ctl.brake = 1;
  }
  // Walk to the door; returns true while it's in progress (movement is locked).
  updateEntering(dt) {
    const e = this.entering, v = e.v, b = this.body;
    e.t += dt;
    if (!v.usable || v.pos.distanceTo(this.hum.pos) > v.halfL + 6) { this.entering = null; return false; }
    v.exitPoint(0, e.door);
    const dx = e.door.x - b.position.x, dz = e.door.z - b.position.z, d = Math.hypot(dx, dz);
    if (d > 0.25 && e.t < 1.2) { b.velocity.x = dx / d * Math.min(5, d * 8); b.velocity.z = dz / d * Math.min(5, d * 8); this.facingTarget = Math.atan2(dx, dz); }
    else { b.velocity.x = b.velocity.z = 0; this.facingTarget = Math.atan2(v.pos.x - b.position.x, v.pos.z - b.position.z); }
    const need = VEH.ENTER_TIME + (e.jack ? VEH.JACK_TIME : 0) + (v.locked ? 0.5 : 0);
    if (v.locked && !e.smashed && e.t > VEH.ENTER_TIME && d < 1.2) {   // parked cars are locked: smash the window
      e.smashed = true; sfx('glass', v.pos); this.hum.anim.punch('R');
      bus.emit('crime', { type: 'carTheft', pos: v.pos.clone() });
    }
    if (e.jack && !e.done && e.t > VEH.ENTER_TIME + 0.15) {    // yank the driver out
      e.done = true;
      const dr = v.seats[0];
      if (dr) {
        v.clearOccupant(0);
        const p = v.exitPoint(0); _jk.set(p.x - v.pos.x, 0, p.z - v.pos.z).normalize();
        dr.owner?.leaveVehicle?.(v, p.x + _jk.x * 1.1, p.z + _jk.z * 1.1, 'jacked');
        this.hum.anim.punch('R'); sfx('door', v.pos);
        bus.emit('crime', { type: 'carjack', pos: v.pos.clone(), victim: dr.hum });
      }
    }
    if (e.t >= need && (d < 0.9 || e.t > 1.4)) {
      if (v.seats[0] && v.seats[0].owner !== this) { this.entering = null; return false; }
      this.enterVehicle(v);
    }
    return true;
  }
  enterVehicle(v) {
    this.entering = null; this.vehicle = v;
    if (this.inWorld) { world.removeBody(this.body); this.inWorld = false; }
    v.setOccupant(0, this.hum, this);
    v.locked = false; v.playerUsed = true; v.ai = null;
    this.hum.setWeaponModel(null);
    this.aiming = false; this.faceCam = false; this.meleeTarget = null;
    sfx('door', v.pos);
    bus.emit('enterVehicle', v);
  }
  exitVehicle(reason = 'exit') {
    const v = this.vehicle; if (!v) return;
    const p = v.exitPoint(0);
    v.clearOccupant(0);
    this.leaveVehicle(v, p.x, p.z, reason);
  }
  // Also called by the vehicle when you're thrown off or it's destroyed.
  leaveVehicle(v, x, z, reason, vel) {
    this.vehicle = null;
    if (!this.inWorld) { world.addBody(this.body); this.inWorld = true; }
    const facing = v.heading;
    this.spawn(x, z, facing);
    this.hum.mountQuat = null; this.hum.anim.setSeat(null);
    const sp = Math.abs(v.speed), bv = v.body.velocity;
    if (reason === 'thrown' || (reason === 'exit' && sp > VEH.BAIL_SPEED)) {
      this.body.velocity.set(bv.x * 0.55, 3.2, bv.z * 0.55); this.jumpLock = 0.3; this.airTime = 1;
      if (reason === 'exit') this.hum.damage((sp - VEH.BAIL_SPEED) * 2.2, { dir: new THREE.Vector3(bv.x, 2, bv.z).normalize(), force: 0, vehicleCrash: true });
    }
    v.ctl.throttle = 0; v.ctl.brake = 0; v.ctl.handbrake = false; v.ctl.horn = false;
    if (game.arsenal) game.arsenal.equip(game.arsenal.current);
    sfx('door', v.pos);
    bus.emit('exitVehicle', v);
  }

  // Called through Humanoid.damage(). Armor soaks damage first.
  onDamage(hum, amount, info) {
    if (!this.alive) return;
    if (this.vehicle && !info.vehicleCrash && !info.explosive && !this.vehicle.def.bike) {
      this.vehicle.damage(amount * 0.6, { by: info.by });          // the car takes most of the gunfire
      amount *= VEH.PLAYER_SHIELD;
    }
    if (info.vehicle && !this.vehicle && this.inWorld) {           // hit by a car: thrown back
      const k = info.force * 0.9;
      this.body.velocity.x += info.dir.x * k; this.body.velocity.z += info.dir.z * k; this.body.velocity.y = Math.max(this.body.velocity.y, 3.5);
      this.jumpLock = 0.3; this.airTime = 1;
    }
    const soak = Math.min(this.armor, amount);
    this.armor -= soak; this.health -= amount - soak;
    this.lastHurt = game.time;
    hum.anim.flinch();
    sfx('hurt', hum.pos);
    bus.emit('playerHurt', { amount, dir: info && info.dir });
    if (this.health <= 0) this.die(info);
  }
  // Hit by a car hard enough to go flying (Humanoid.knockDown has made the ragdoll).
  onKnockDown(hum, info) {
    this.entering = null; this.aiming = false; this.faceCam = false; this.meleeTarget = null;
    if (this.inWorld) { world.removeBody(this.body); this.inWorld = false; }
    game.shake = Math.max(game.shake, 0.6);
    bus.emit('playerKnockedDown', info);
  }
  // The ragdoll has come to rest: back on your feet where it landed.
  onRecovered(hum) {
    if (!this.alive) return;
    if (!this.inWorld) { world.addBody(this.body); this.inWorld = true; }
    const f = hum.facing;
    this.spawn(hum.pos.x, hum.pos.z, f, hum.pos.y);
    this.jumpLock = 0.2;
  }
  die(info) {
    if (this.vehicle) { const v = this.vehicle; v.clearOccupant(0); this.vehicle = null; v.ctl.throttle = 0; v.ctl.brake = 0; }
    this.entering = null;
    this.alive = false; this.health = 0; this.aiming = false;
    this.hum.vel.copy(this.velocity());
    this.hum.kill(info && info.dir ? info : { dir: new THREE.Vector3(0, 0, 0), force: 0 });
    if (this.inWorld) { world.removeBody(this.body); this.inWorld = false; }
    bus.emit('playerDied');
  }
  respawn(x, z, facing) {
    if (this.vehicle) { this.vehicle.clearOccupant(0); this.vehicle = null; }
    this.entering = null;
    this.hum.clearRagdoll();
    this.hum.activate(x, CURB_H, z, facing);
    this.hum.anim.reset();
    this.alive = true; this.locked = false; this.health = PLAYER.MAX_HEALTH;
    if (!this.inWorld) { world.addBody(this.body); this.inWorld = true; }
    this.spawn(x, z, facing);
  }
}

/* =====================================================================
   CAMERA — orbit camera that becomes over-the-shoulder while aiming,
   pulls in instead of clipping through walls, and shakes on blasts.
   ===================================================================== */
export class CameraRig {
  constructor(cam) {
    this.cam = cam; this.yaw = 0; this.pitch = 0.22; this.dist = CAM.DIST; this.cur = CAM.DIST; this.aimT = 0; this.lastLook = -99; this.chaseDist = 0;
    this.pivot = new THREE.Vector3(); this.dir = new THREE.Vector3(); this.look = new THREE.Vector3(); this.init = false;
    this.from = new PHYS.Vec3(); this.to = new PHYS.Vec3(); this.res = new PHYS.RaycastResult();
  }
  kick(a) { this.pitch -= a; this.yaw += (Math.random() - 0.5) * a * 0.6; }
  _ray(ax, ay, az, bx, by, bz) {
    this.from.set(ax, ay, az); this.to.set(bx, by, bz);
    world.raycastClosest(this.from, this.to, RAY_STATIC, this.res);
    return this.res.hasHit ? this.res.distance : Infinity;
  }
  update(dt, target, aiming, sniper) {
    this.aimT = clamp(this.aimT + (aiming ? 1 : -1) * dt * 8, 0, 1);
    const e = smoothstep(0, 1, this.aimT);
    const dist = lerp(this.dist, CAM.AIM_DIST, e), height = lerp(CAM.HEIGHT, CAM.AIM_HEIGHT, e);
    const fov = lerp(ENGINE.FOV, sniper ? CAM.SNIPER_FOV : CAM.AIM_FOV, e);
    if (Math.abs(fov - this.cam.fov) > 0.01) { this.cam.fov = fov; this.cam.updateProjectionMatrix(); }
    const tx = target.x, ty = target.y + height, tz = target.z;
    if (!this.init) { this.pivot.set(tx, ty, tz); this.init = true; }
    const k = damp(20, dt);
    this.pivot.x += (tx - this.pivot.x) * k; this.pivot.z += (tz - this.pivot.z) * k; this.pivot.y += (ty - this.pivot.y) * damp(10, dt);
    this.pitch = clamp(this.pitch, CAM.PITCH_MIN, CAM.PITCH_MAX);
    // shoulder offset (shrinks against walls on the right)
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let sh = CAM.AIM_SHOULDER * e;
    if (sh > 0.01) sh = Math.max(0, Math.min(sh, this._ray(this.pivot.x, this.pivot.y, this.pivot.z, this.pivot.x + rx * (sh + 0.3), this.pivot.y, this.pivot.z + rz * (sh + 0.3)) - 0.3));
    const lx = this.pivot.x + rx * sh, ly = this.pivot.y, lz = this.pivot.z + rz * sh;
    const cp = Math.cos(this.pitch);
    this.dir.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    const hit = this._ray(lx, ly, lz, lx + this.dir.x * (dist + 0.4), ly + this.dir.y * (dist + 0.4), lz + this.dir.z * (dist + 0.4));
    const allowed = hit < Infinity ? Math.max(0.35, Math.min(dist, hit - 0.4)) : dist;
    this.cur = allowed < this.cur ? allowed : lerp(this.cur, allowed, damp(aiming ? 12 : 3.5, dt));
    const c = this.cam.position;
    c.set(lx + this.dir.x * this.cur, ly + this.dir.y * this.cur, lz + this.dir.z * this.cur);
    const floor = (Math.abs(c.x) < CITY_EDGE && Math.abs(c.z) < CITY_EDGE ? CURB_H : terrainHeight(c.x, c.z)) + 0.3;
    if (c.y < floor) c.y = floor;
    this.look.set(lx, ly, lz);
    if (game.shake > 0.001) {
      const s = game.shake * 0.5;
      c.x += (Math.random() - 0.5) * s; c.y += (Math.random() - 0.5) * s; c.z += (Math.random() - 0.5) * s;
      game.shake = Math.max(0, game.shake - dt * 2.2);
    }
    this.cam.lookAt(this.look);
    if (game.player) game.player.model.visible = this.cur > 0.6 && !(sniper && e > 0.9);
  }
  // Chase camera behind a vehicle: swings back behind it after you stop looking
  // around, pulls back and widens with speed, and never clips through walls.
  chase(dt, v) {
    const d = v.def, spd = Math.abs(v.speed);
    this.aimT = 0;
    const fov = ENGINE.FOV + Math.min(14, spd * CAM.CHASE_FOV);
    if (Math.abs(fov - this.cam.fov) > 0.01) { this.cam.fov = lerp(this.cam.fov, fov, damp(3, dt)); this.cam.updateProjectionMatrix(); }
    if (game.time - this.lastLook > CAM.CHASE_RETURN && spd > 1.5) {
      this.yaw = turnToward(this.yaw, wrapAngle(v.heading + Math.PI), dt * (1.2 + spd * 0.09));
      this.pitch = lerp(this.pitch, 0.17, damp(2, dt));
    }
    this.pitch = clamp(this.pitch, -0.2, 1.0);
    const tx = v.pos.x, ty = v.pos.y - d.cm + d.cam[1], tz = v.pos.z;
    if (!this.init) { this.pivot.set(tx, ty, tz); this.init = true; }
    this.pivot.x = tx; this.pivot.z = tz; this.pivot.y += (ty - this.pivot.y) * damp(12, dt);
    const want = d.cam[0] + spd * CAM.CHASE_PULL;
    this.chaseDist = this.chaseDist ? lerp(this.chaseDist, want, damp(2.5, dt)) : want;
    const cp = Math.cos(this.pitch);
    this.dir.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    const p = this.pivot, hit = this._ray(p.x, p.y, p.z, p.x + this.dir.x * (this.chaseDist + 0.4), p.y + this.dir.y * (this.chaseDist + 0.4), p.z + this.dir.z * (this.chaseDist + 0.4));
    const allowed = hit < Infinity ? Math.max(1.2, Math.min(this.chaseDist, hit - 0.4)) : this.chaseDist;
    this.cur = allowed < this.cur ? allowed : lerp(this.cur, allowed, damp(3, dt));
    const c = this.cam.position;
    c.set(p.x + this.dir.x * this.cur, p.y + this.dir.y * this.cur, p.z + this.dir.z * this.cur);
    const floor = (Math.abs(c.x) < CITY_EDGE && Math.abs(c.z) < CITY_EDGE ? CURB_H : terrainHeight(c.x, c.z)) + 0.4;
    if (c.y < floor) c.y = floor;
    if (game.shake > 0.001) {
      const sh = game.shake * 0.5;
      c.x += (Math.random() - 0.5) * sh; c.y += (Math.random() - 0.5) * sh; c.z += (Math.random() - 0.5) * sh;
      game.shake = Math.max(0, game.shake - dt * 2.2);
    }
    this.look.set(p.x, p.y - 0.3, p.z);
    this.cam.lookAt(this.look);
    if (game.player) game.player.model.visible = true;
  }
}

/* =====================================================================
   INPUT — keyboard + mouse (pointer lock, drag fallback) + touch
   ===================================================================== */
export const input = {
  x: 0, y: 0, sprint: false, jump: false, use: false, interact: false, handbrake: false, horn: false, radio: 0,
  aim: false, fireHeld: false, firePressed: false, reload: false,
  wheelOpen: false, wheelMode: 'hold', wheelX: 0, wheelY: 0, wheelMouse: null, wheelScroll: 0, wheelConfirm: false, wheelCancel: false,
  slot: -1, cycle: 0,
};
const keys = new Set();
let locked = false, lockRetryAt = 0, lockFailed = false;
let lmb = false, rmb = false, dragDist = 0, clickFire = false;
let touchMove = { x: 0, y: 0 }, touchRun = false, touchAim = false, touchHB = false;
export let isTouch = window.matchMedia('(pointer: coarse)').matches;

function lockFail() {
  lockRetryAt = performance.now() + 2500; lockFailed = true;
  bus.emit('hint', 'Mouse capture is blocked here: drag to look, click to shoot');
}
export function tryLock() {
  if (locked || isTouch || performance.now() < lockRetryAt) return;
  try {
    const r = canvas.requestPointerLock({ unadjustedMovement: true });
    if (r && r.catch) r.catch(() => {
      try { const r2 = canvas.requestPointerLock(); if (r2 && r2.catch) r2.catch(lockFail); } catch (err) { lockFail(); }
    });
  } catch (err) { lockFail(); }
}
let expectUnlock = false;
export function releaseMouse() { if (locked) { expectUnlock = true; document.exitPointerLock(); } }
document.addEventListener('pointerlockchange', () => {
  const was = locked;
  locked = document.pointerLockElement === canvas; if (locked) lockFailed = false;
  // Esc releases the mouse before the page sees the key: treat that as "pause"
  if (was && !locked && game.started && !expectUnlock && !game.menuOpen) bus.emit('pause', true);
  expectUnlock = false;
});
document.addEventListener('pointerlockerror', lockFail);

export function initInput(rig) {
  addEventListener('keydown', e => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    if (!e.repeat) {
      if (e.code === 'Space') input.jump = true;
      if (e.code === 'KeyR') { if (game.player && game.player.vehicle) input.radio = 1; else input.reload = true; }
      if (e.code === 'KeyF' || e.code === 'Enter') input.use = true;
      if (e.code === 'KeyE') input.interact = true;
      if ((e.code === 'Escape' || e.code === 'KeyP') && !input.wheelOpen && game.started) bus.emit('pauseToggle');
      if (e.code === 'KeyQ' && !(game.player && game.player.vehicle)) input.cycle = 1;
      if (e.code === 'Tab' && game.started && game.player.alive && !game.player.vehicle && !game.paused) {
        if (!input.wheelOpen) { input.wheelOpen = true; input.wheelMode = 'hold'; input.wheelX = input.wheelY = 0; input.wheelMouse = null; }
        else if (input.wheelMode === 'toggle') input.wheelCancel = true;
      }
      if (e.code === 'Escape' && input.wheelOpen) input.wheelCancel = true;
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= 7 && !(game.player && game.player.vehicle)) input.slot = n - 1;
      if (e.code === 'Backquote') bus.emit('toggleStats');
    }
    keys.add(e.code);
  });
  addEventListener('keyup', e => {
    keys.delete(e.code);
    if (e.code === 'Tab' && input.wheelOpen && input.wheelMode === 'hold') input.wheelConfirm = true;
  });
  addEventListener('blur', () => { keys.clear(); lmb = rmb = false; input.fireHeld = false; input.aim = touchAim; if (input.wheelOpen && input.wheelMode === 'hold') input.wheelConfirm = true; });
  addEventListener('mousedown', e => {
    if (!game.started || isTouch || game.paused || game.menuOpen || e.target.closest('button, #weapon, #wheel, #pause, #shop')) return;
    if (input.wheelOpen) { if (locked) input.wheelConfirm = true; return; }   // captured mouse: click picks the highlighted slice
    canvas.focus();
    if (e.button === 0) {
      lmb = true; dragDist = 0;
      if (!locked && !lockFailed) { tryLock(); return; }      // first click just captures the mouse
      if (locked || rmb) { input.fireHeld = true; input.firePressed = true; }
      else clickFire = true;                                   // fallback: shoot on release unless it was a drag
    } else if (e.button === 2) {
      rmb = true; input.aim = true;
      if (!locked && !lockFailed) tryLock();
    }
    e.preventDefault();
  });
  addEventListener('mouseup', e => {
    if (e.button === 0) { lmb = false; input.fireHeld = false; if (clickFire && dragDist < 6) input.firePressed = true; clickFire = false; }
    if (e.button === 2) { rmb = false; input.aim = touchAim; }
  });
  addEventListener('mousemove', e => {
    if (!game.started) return;
    if (input.wheelOpen) { input.wheelX += e.movementX; input.wheelY += e.movementY; if (!locked) input.wheelMouse = { x: e.clientX, y: e.clientY }; return; }
    if ((locked || lmb || rmb) && !game.paused && !game.menuOpen) {
      const s = CAM.MOUSE_SENS * SETTINGS.sens * (camera.fov / ENGINE.FOV);
      rig.yaw -= e.movementX * s; rig.pitch += e.movementY * s * (SETTINGS.invertY ? -1 : 1);
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) rig.lastLook = game.time;
      dragDist += Math.abs(e.movementX) + Math.abs(e.movementY);
    }
  });
  addEventListener('wheel', e => {
    if (!game.started) return;
    if (input.wheelOpen) input.wheelScroll += Math.sign(e.deltaY);
    else if (!input.aim) rig.dist = clamp(rig.dist + Math.sign(e.deltaY) * 0.7, CAM.MIN, CAM.MAX);
  }, { passive: true });
  addEventListener('contextmenu', e => e.preventDefault());
  initTouch(rig);
}

// Touch: dynamic joystick (left), look-drag (right), buttons for fire/aim/weapon/jump/run.
function initTouch(rig) {
  const layer = document.getElementById('touch'), joy = document.getElementById('joy'), knob = document.getElementById('knob');
  const btn = id => document.getElementById(id);
  const bJump = btn('bJump'), bRun = btn('bRun'), bFire = btn('bFire'), bAim = btn('bAim'), bWpn = btn('bWpn'), bCar = btn('bCar'), bUse = btn('bUse'), bPause = btn('bPause');
  addEventListener('touchstart', () => {
    if (!isTouch) { isTouch = true; document.body.classList.add('touch'); if (game.started) layer.classList.add('on'); }
  }, { passive: true });
  if (isTouch) document.body.classList.add('touch');
  let joyId = null, jx = 0, jy = 0, lookId = null, lx = 0, ly = 0, fireId = null;
  const R = 55;
  layer.addEventListener('touchstart', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      const tg = t.target;
      if (tg === bJump) { input.jump = true; touchHB = true; bJump.classList.add('on'); continue; }
      if (tg === bCar) { input.use = true; continue; }
      if (tg === bUse) { input.interact = true; continue; }
      if (tg === bPause) { bus.emit('pauseToggle'); continue; }
      if (tg === bRun) { touchRun = !touchRun; bRun.classList.toggle('on', touchRun); continue; }
      if (tg === bAim) { touchAim = !touchAim; input.aim = touchAim; bAim.classList.toggle('on', touchAim); continue; }
      if (tg === bWpn) { bus.emit('openWheel'); continue; }
      if (tg === bFire) { fireId = t.identifier; input.fireHeld = true; input.firePressed = true; bFire.classList.add('on'); lx = t.clientX; ly = t.clientY; continue; }
      if (t.clientX < innerWidth * 0.45 && joyId === null) {
        joyId = t.identifier; jx = t.clientX; jy = t.clientY;
        joy.style.display = 'block'; joy.style.left = jx + 'px'; joy.style.top = jy + 'px'; knob.style.transform = '';
      } else if (lookId === null) { lookId = t.identifier; lx = t.clientX; ly = t.clientY; }
    }
  }, { passive: false });
  layer.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === joyId) {
        let dx = t.clientX - jx, dy = t.clientY - jy; const l = Math.hypot(dx, dy);
        if (l > R) { dx = dx / l * R; dy = dy / l * R; }
        knob.style.transform = `translate(${dx}px,${dy}px)`;
        touchMove.x = dx / R; touchMove.y = -dy / R;
      } else if (t.identifier === lookId || t.identifier === fireId) {
        const s = CAM.TOUCH_SENS * SETTINGS.sens * (camera.fov / ENGINE.FOV);
        rig.yaw -= (t.clientX - lx) * s; rig.pitch += (t.clientY - ly) * s * (SETTINGS.invertY ? -1 : 1);
        rig.lastLook = game.time;
        lx = t.clientX; ly = t.clientY;
      }
    }
  }, { passive: false });
  const end = e => {
    for (const t of e.changedTouches) {
      if (t.identifier === joyId) { joyId = null; touchMove.x = touchMove.y = 0; joy.style.display = 'none'; }
      if (t.identifier === lookId) lookId = null;
      if (t.identifier === fireId) { fireId = null; input.fireHeld = false; bFire.classList.remove('on'); }
      if (t.target === bJump) { bJump.classList.remove('on'); touchHB = false; }
    }
  };
  layer.addEventListener('touchend', end); layer.addEventListener('touchcancel', end);
}

export function readInput() {
  let x = 0, y = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) y += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) y -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  x += touchMove.x; y += touchMove.y;
  const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
  input.x = x; input.y = y;
  input.sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchRun || Math.hypot(touchMove.x, touchMove.y) > 0.95;
  input.handbrake = keys.has('Space') || touchHB;
  input.horn = keys.has('KeyH');
}
export const pointerLocked = () => locked;
