// physics.js — the game's physics, running on Jolt Physics (the WebAssembly
// build of the C++ engine, vendored in lib/). Jolt does the simulation: rigid
// bodies, collision, contacts, constraints, sleeping and ray casts. This module
// wraps it in a small, plain-JS API so the rest of the game reads simply:
//
//   const b = new Body({ mass, material, collisionFilterGroup, collisionFilterMask });
//   b.addShape(new Box(new Vec3(hx, hy, hz)), new Vec3(ox, oy, oz));
//   world.addBody(b);
//   b.position / b.quaternion / b.velocity / b.angularVelocity   (read or write)
//   b.interpolatedPosition / b.interpolatedQuaternion             (for rendering)
//   b.applyForce(f, relPoint) · b.applyImpulse(j, relPoint) · b.torque · b.wakeUp()
//   world.step(1 / 60, dt, 4) · world.raycastClosest(from, to, opts, result)
//
// Body state lives in plain JS vectors. Before each fixed step, anything the game
// changed (a teleport, a new velocity, forces) is pushed into Jolt; after the step
// the new state is read back. Writing `b.velocity.x += 3` just works.
import initJolt from 'jolt-physics';

export const Jolt = await initJolt();

// ----------------------------- TUNABLES ------------------------------
export const PHYS = {
  MAX_BODIES: 16384,
  MAX_BODY_PAIRS: 16384,
  MAX_CONTACTS: 10240,
  COLLISION_STEPS: 1,        // Jolt collision sub-steps per fixed step
  VELOCITY_STEPS: 10,        // solver iterations (Jolt default 10)
  POSITION_STEPS: 2,
  TIME_BEFORE_SLEEP: 0.6,    // s a body must be still before it sleeps
  DEFAULT_FRICTION: 0.3,
};

// ------------------------------- MATHS -------------------------------
export class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setZero() { this.x = this.y = this.z = 0; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vec3(this.x, this.y, this.z); }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  cross(v, out = new Vec3()) { const { x, y, z } = this; return out.set(y * v.z - z * v.y, z * v.x - x * v.z, x * v.y - y * v.x); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  lengthSquared() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() { const l = this.length(); if (l > 0) { this.x /= l; this.y /= l; this.z /= l; } return l; }
  vadd(v, out = new Vec3()) { return out.set(this.x + v.x, this.y + v.y, this.z + v.z); }
  vsub(v, out = new Vec3()) { return out.set(this.x - v.x, this.y - v.y, this.z - v.z); }
  scale(s, out = new Vec3()) { return out.set(this.x * s, this.y * s, this.z * s); }
}

export class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  // Euler angles applied in X, then Y, then Z order.
  setFromEuler(x, y, z) {
    const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
    const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
    this.x = s1 * c2 * c3 + c1 * s2 * s3;
    this.y = c1 * s2 * c3 - s1 * c2 * s3;
    this.z = c1 * c2 * s3 + s1 * s2 * c3;
    this.w = c1 * c2 * c3 - s1 * s2 * s3;
    return this;
  }
  normalize() { const l = Math.hypot(this.x, this.y, this.z, this.w) || 1; this.x /= l; this.y /= l; this.z /= l; this.w /= l; return this; }
  inverse(out = new Quaternion()) { const l = this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w || 1; return out.set(-this.x / l, -this.y / l, -this.z / l, this.w / l); }
  // Rotate a vector by this quaternion.
  vmult(v, out = new Vec3()) {
    const { x, y, z } = v, qx = this.x, qy = this.y, qz = this.z, qw = this.w;
    const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
    return out.set(ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx);
  }
}

// ------------------------------ SHAPES -------------------------------
export class Box { constructor(halfExtents) { this.type = 'box'; this.halfExtents = halfExtents; } }
export class Sphere { constructor(radius) { this.type = 'sphere'; this.radius = radius; } }
// Upright (y-axis) cylinder.
export class Cylinder { constructor(radiusTop, radiusBottom, height) { this.type = 'cylinder'; this.radius = Math.max(radiusTop, radiusBottom); this.height = height; } }
// Square grid of heights: heights[gz * n + gx] sits at (x0 + gx * cell, h, z0 + gz * cell).
export class Heightfield { constructor(heights, n, cell, x0, z0) { this.type = 'heightfield'; Object.assign(this, { heights, n, cell, x0, z0 }); } }

export class Material { constructor(name, friction = PHYS.DEFAULT_FRICTION, restitution = 0) { this.name = name; this.friction = friction; this.restitution = restitution; } }

// ------------------------------- WORLD -------------------------------
// Collision filtering: every body has a group bit and a mask of groups it touches.
// Two bodies collide when each one's group is in the other's mask.
const ALL = 0xffff;
const settings = new Jolt.JoltSettings();
settings.mMaxBodies = PHYS.MAX_BODIES;
settings.mMaxBodyPairs = PHYS.MAX_BODY_PAIRS;
settings.mMaxContactConstraints = PHYS.MAX_CONTACTS;
const pairFilter = new Jolt.ObjectLayerPairFilterMask();
const bpInterface = new Jolt.BroadPhaseLayerInterfaceMask(2);
let staticGroups = 0;   // set by setStaticGroups() before the first body is created
const BP_STATIC = new Jolt.BroadPhaseLayer(0), BP_MOVING = new Jolt.BroadPhaseLayer(1);
export function setStaticGroups(groups) { staticGroups = groups; }
let jolt = null, system = null, bi = null, lockIf = null, nq = null, activeWorld = null;
function boot() {
  if (jolt) return;
  bpInterface.ConfigureLayer(BP_STATIC, staticGroups || 1, 0);
  bpInterface.ConfigureLayer(BP_MOVING, ALL & ~(staticGroups || 1), 0);
  settings.mObjectLayerPairFilter = pairFilter;
  settings.mBroadPhaseLayerInterface = bpInterface;
  settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterMask(bpInterface);
  jolt = new Jolt.JoltInterface(settings);
  Jolt.destroy(settings);
  system = jolt.GetPhysicsSystem();
  bi = system.GetBodyInterface();
  lockIf = system.GetBodyLockInterfaceNoLock();
  nq = system.GetNarrowPhaseQuery();
  const ps = system.GetPhysicsSettings();
  ps.mNumVelocitySteps = PHYS.VELOCITY_STEPS; ps.mNumPositionSteps = PHYS.POSITION_STEPS; ps.mTimeBeforeSleep = PHYS.TIME_BEFORE_SLEEP;
  system.SetPhysicsSettings(ps);
  const g = activeWorld ? activeWorld.gravity : { x: 0, y: -9.81, z: 0 };
  system.SetGravity(new Jolt.Vec3(g.x, g.y, g.z));
  system.SetContactListener(contactListener);
}
const layerOf = (group, mask) => pairFilter.sGetObjectLayer(group & ALL, mask & ALL);

// scratch Jolt objects (reused; never handed to Jolt to keep)
const _jv = new Jolt.Vec3(), _jv2 = new Jolt.Vec3(), _jr = new Jolt.RVec3(), _jq = new Jolt.Quat();
const jvec = (v, j = _jv) => { j.Set(v.x, v.y, v.z); return j; };

const byId = new Map();   // our body id (Jolt user data) → Body
let nextId = 1;

// --------------------------- CONTACT EVENTS --------------------------
// Jolt reports new contacts during its update; they are queued and handed to the
// bodies' 'collide' listeners once the step is over (so listeners may add/remove bodies).
const contactQueue = [];
const contactListener = new Jolt.ContactListenerJS();
contactListener.OnContactValidate = () => Jolt.ValidateResult_AcceptAllContactsForThisBodyPair;
contactListener.OnContactPersisted = () => {};
contactListener.OnContactRemoved = () => {};
contactListener.OnContactAdded = (p1, p2, pm) => {
  const j1 = Jolt.wrapPointer(p1, Jolt.Body), j2 = Jolt.wrapPointer(p2, Jolt.Body);
  const a = byId.get(Number(j1.GetUserData())), b = byId.get(Number(j2.GetUserData()));
  if (!a || !b || (!a._listeners && !b._listeners)) return;
  const m = Jolt.wrapPointer(pm, Jolt.ContactManifold);
  const n = m.mWorldSpaceNormal, nx = n.GetX(), ny = n.GetY(), nz = n.GetZ();   // points from body 1 to body 2
  const cp = m.GetWorldSpaceContactPointOn1(0), px = cp.GetX(), py = cp.GetY(), pz = cp.GetZ();
  const v1 = pointVelocity(j1, px, py, pz), v2 = pointVelocity(j2, px, py, pz);
  const iv = (v1[0] - v2[0]) * nx + (v1[1] - v2[1]) * ny + (v1[2] - v2[2]) * nz;
  contactQueue.push({ a, b, impactVelocity: Math.abs(iv), point: new Vec3(px, py, pz), normal: new Vec3(nx, ny, nz) });
};
function pointVelocity(jb, px, py, pz) {
  if (!jb.IsDynamic()) return [0, 0, 0];
  const v = jb.GetLinearVelocity(), vx = v.GetX(), vy = v.GetY(), vz = v.GetZ();
  const w = jb.GetAngularVelocity(), wx = w.GetX(), wy = w.GetY(), wz = w.GetZ();
  const c = jb.GetCenterOfMassPosition(), rx = px - c.GetX(), ry = py - c.GetY(), rz = pz - c.GetZ();
  return [vx + wy * rz - wz * ry, vy + wz * rx - wx * rz, vz + wx * ry - wy * rx];
}
function flushContacts() {
  for (let i = 0; i < contactQueue.length; i++) {
    const c = contactQueue[i];
    if (c.a._listeners && c.a.world) for (const fn of c.a._listeners) fn({ body: c.b, target: c.a, impactVelocity: c.impactVelocity, point: c.point, normal: c.normal });
    if (c.b._listeners && c.b.world) for (const fn of c.b._listeners) fn({ body: c.a, target: c.b, impactVelocity: c.impactVelocity, point: c.point, normal: c.normal });
  }
  contactQueue.length = 0;
}

// -------------------------------- BODY --------------------------------
const lnDamp = d => (d <= 0 ? 0 : d >= 1 ? 50 : -Math.log(1 - d));   // per-second keep factor → Jolt's linear damping coefficient

export class Body {
  constructor(o = {}) {
    this.id = nextId++;
    this.mass = o.mass ?? 0;
    this.type = o.type ?? (this.mass > 0 ? Body.DYNAMIC : Body.STATIC);
    this.material = o.material || null;
    this.collisionFilterGroup = o.collisionFilterGroup ?? 1;
    this.collisionFilterMask = o.collisionFilterMask ?? -1;
    this.fixedRotation = !!o.fixedRotation;
    this.linearDamping = o.linearDamping ?? 0.01;
    this.angularDamping = o.angularDamping ?? 0.01;
    this.ccd = !!o.ccd;               // continuous collision (fast movers)
    this._allowSleep = o.allowSleep ?? true;
    this.shapes = []; this.shapeOffsets = []; this.shapeOrientations = [];
    this.position = new Vec3(); this.previousPosition = new Vec3(); this.interpolatedPosition = new Vec3();
    this.quaternion = new Quaternion(); this.previousQuaternion = new Quaternion(); this.interpolatedQuaternion = new Quaternion();
    this.velocity = new Vec3(); this.angularVelocity = new Vec3();
    this.force = new Vec3(); this.torque = new Vec3();
    this.sleepState = Body.AWAKE;
    this.world = null;
    this._jb = null; this._jid = null;
    this._shadow = new Float64Array(13);   // state as last synced with Jolt
    this._invI = [0, 0, 0];               // local inverse inertia (diagonal)
    this._listeners = null;
  }
  get invMass() { return this.type === Body.DYNAMIC && this.mass > 0 ? 1 / this.mass : 0; }
  get allowSleep() { return this._allowSleep; }
  set allowSleep(v) { this._allowSleep = !!v; if (this._jb) this._jb.SetAllowSleeping(this._allowSleep); }
  addShape(shape, offset, orientation) {
    this.shapes.push(shape); this.shapeOffsets.push(offset ? offset.clone() : new Vec3()); this.shapeOrientations.push(orientation ? orientation.clone() : null);
    return this;
  }
  addEventListener(type, fn) { if (type === 'collide') (this._listeners || (this._listeners = [])).push(fn); }
  wakeUp() { this.sleepState = Body.AWAKE; if (this._jid) bi.ActivateBody(this._jid); }
  // Force at a point given relative to the centre of mass (world axes). Lasts one step.
  applyForce(f, rel) {
    this.force.x += f.x; this.force.y += f.y; this.force.z += f.z;
    if (rel) { this.torque.x += rel.y * f.z - rel.z * f.y; this.torque.y += rel.z * f.x - rel.x * f.z; this.torque.z += rel.x * f.y - rel.y * f.x; }
  }
  // Instant change of momentum at a point relative to the centre of mass.
  applyImpulse(j, rel) {
    const im = this.invMass; if (!im) return;
    this.velocity.x += j.x * im; this.velocity.y += j.y * im; this.velocity.z += j.z * im;
    if (!rel || this.fixedRotation) return;
    // Δω = R · I⁻¹ · Rᵀ · (r × j)
    const tx = rel.y * j.z - rel.z * j.y, ty = rel.z * j.x - rel.x * j.z, tz = rel.x * j.y - rel.y * j.x;
    const q = this.quaternion, inv = _q0.set(-q.x, -q.y, -q.z, q.w);
    const l = inv.vmult(_v0.set(tx, ty, tz), _v0);
    l.x *= this._invI[0]; l.y *= this._invI[1]; l.z *= this._invI[2];
    const w = q.vmult(l, _v0);
    this.angularVelocity.x += w.x; this.angularVelocity.y += w.y; this.angularVelocity.z += w.z;
    if (this.sleepState === Body.SLEEPING) this.wakeUp();
  }

  // -- Jolt side --
  _buildShapeSettings() {
    const mk = (s) => {
      switch (s.type) {
        case 'box': { const h = s.halfExtents; return new Jolt.BoxShapeSettings(new Jolt.Vec3(h.x, h.y, h.z), Math.min(0.05, h.x * 0.5, h.y * 0.5, h.z * 0.5)); }
        case 'sphere': return new Jolt.SphereShapeSettings(s.radius);
        case 'cylinder': return new Jolt.CylinderShapeSettings(s.height / 2, s.radius, Math.min(0.05, s.radius * 0.5, s.height * 0.25));
        case 'heightfield': {
          const hs = new Jolt.HeightFieldShapeSettings();
          hs.mOffset = new Jolt.Vec3(s.x0, 0, s.z0); hs.mScale = new Jolt.Vec3(s.cell, 1, s.cell);
          hs.mSampleCount = s.n; hs.mBlockSize = 4; hs.mBitsPerSample = 8;
          hs.mHeightSamples.resize(s.n * s.n);
          const base = Jolt.getPointer(hs.mHeightSamples.data()) / 4;
          Jolt.HEAPF32.set(s.heights, base);
          return hs;
        }
      }
      throw new Error('unknown shape ' + s.type);
    };
    const n = this.shapes.length;
    const simple = n === 1 && this.shapeOffsets[0].lengthSquared() === 0 && !this.shapeOrientations[0];
    if (simple) return mk(this.shapes[0]);
    const cs = new Jolt.StaticCompoundShapeSettings();
    for (let i = 0; i < n; i++) {
      const o = this.shapeOffsets[i], r = this.shapeOrientations[i];
      cs.AddShape(new Jolt.Vec3(o.x, o.y, o.z), r ? new Jolt.Quat(r.x, r.y, r.z, r.w) : Jolt.Quat.prototype.sIdentity(), mk(this.shapes[i]), 0);
    }
    return cs;
  }
  // Local AABB of all shapes (used for the box inertia, like the old engine did).
  _localExtents() {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.shapes.length; i++) {
      const s = this.shapes[i], o = this.shapeOffsets[i];
      const h = s.type === 'box' ? [s.halfExtents.x, s.halfExtents.y, s.halfExtents.z] : s.type === 'sphere' ? [s.radius, s.radius, s.radius] : [s.radius, s.height / 2, s.radius];
      const c = [o.x, o.y, o.z];
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], c[k] - h[k]); hi[k] = Math.max(hi[k], c[k] + h[k]); }
    }
    return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  }
  _create() {
    const dyn = this.type === Body.DYNAMIC;
    let ss = this._buildShapeSettings();
    ss.AddRef();
    let shape = ss.Create().Get();
    if (dyn) {   // keep the centre of mass at the body origin (shape offsets are relative to it)
      const com = shape.GetCenterOfMass();
      if (Math.abs(com.GetX()) + Math.abs(com.GetY()) + Math.abs(com.GetZ()) > 1e-6) {
        const off = new Jolt.OffsetCenterOfMassShapeSettings(new Jolt.Vec3(-com.GetX(), -com.GetY(), -com.GetZ()), ss);
        off.AddRef(); ss.Release(); ss = off; shape = ss.Create().Get();
      }
    }
    const p = this.position, q = this.quaternion;
    const bcs = new Jolt.BodyCreationSettings(shape, new Jolt.RVec3(p.x, p.y, p.z), new Jolt.Quat(q.x, q.y, q.z, q.w),
      dyn ? Jolt.EMotionType_Dynamic : Jolt.EMotionType_Static, layerOf(this.collisionFilterGroup, this.collisionFilterMask));
    const mat = this.material;
    bcs.mFriction = mat ? mat.friction : PHYS.DEFAULT_FRICTION;
    bcs.mRestitution = mat ? mat.restitution : 0;
    bcs.mUserData = this.id;
    if (dyn) {
      const e = this._localExtents(), m = this.mass;
      const mp = bcs.mMassPropertiesOverride;
      mp.SetMassAndInertiaOfSolidBox(new Jolt.Vec3(Math.max(e[0], 0.01), Math.max(e[1], 0.01), Math.max(e[2], 0.01)), 1000);
      mp.ScaleToMass(m);
      bcs.mOverrideMassProperties = Jolt.EOverrideMassProperties_MassAndInertiaProvided;
      const ix = m / 12 * (e[1] * e[1] + e[2] * e[2]), iy = m / 12 * (e[0] * e[0] + e[2] * e[2]), iz = m / 12 * (e[0] * e[0] + e[1] * e[1]);
      this._invI = this.fixedRotation ? [0, 0, 0] : [1 / Math.max(ix, 1e-6), 1 / Math.max(iy, 1e-6), 1 / Math.max(iz, 1e-6)];
      if (this.fixedRotation) bcs.mAllowedDOFs = Jolt.EAllowedDOFs_TranslationX | Jolt.EAllowedDOFs_TranslationY | Jolt.EAllowedDOFs_TranslationZ;
      bcs.mLinearDamping = lnDamp(this.linearDamping);
      bcs.mAngularDamping = lnDamp(this.angularDamping);
      bcs.mAllowSleeping = this._allowSleep;
      bcs.mLinearVelocity = new Jolt.Vec3(this.velocity.x, this.velocity.y, this.velocity.z);
      bcs.mAngularVelocity = new Jolt.Vec3(this.angularVelocity.x, this.angularVelocity.y, this.angularVelocity.z);
      if (this.ccd) bcs.mMotionQuality = Jolt.EMotionQuality_LinearCast;
    }
    this._jb = bi.CreateBody(bcs);
    this._jid = this._jb.GetID();
    Jolt.destroy(bcs);
    ss.Release();
    bi.AddBody(this._jid, dyn ? Jolt.EActivation_Activate : Jolt.EActivation_DontActivate);
    this.sleepState = Body.AWAKE;
    this._snap();
  }
  _destroy() {
    if (!this._jid) return;
    bi.RemoveBody(this._jid); bi.DestroyBody(this._jid);
    this._jb = null; this._jid = null;
  }
  _snap() {
    const s = this._shadow, p = this.position, q = this.quaternion, v = this.velocity, w = this.angularVelocity;
    s[0] = p.x; s[1] = p.y; s[2] = p.z; s[3] = q.x; s[4] = q.y; s[5] = q.z; s[6] = q.w;
    s[7] = v.x; s[8] = v.y; s[9] = v.z; s[10] = w.x; s[11] = w.y; s[12] = w.z;
  }
  // Send anything the game changed since the last step to Jolt.
  _push() {
    const s = this._shadow, p = this.position, q = this.quaternion, v = this.velocity, w = this.angularVelocity, id = this._jid;
    if (p.x !== s[0] || p.y !== s[1] || p.z !== s[2] || q.x !== s[3] || q.y !== s[4] || q.z !== s[5] || q.w !== s[6]) {
      _jr.Set(p.x, p.y, p.z); _jq.Set(q.x, q.y, q.z, q.w);
      bi.SetPositionAndRotation(id, _jr, _jq, Jolt.EActivation_Activate);
    }
    if (v.x !== s[7] || v.y !== s[8] || v.z !== s[9] || w.x !== s[10] || w.y !== s[11] || w.z !== s[12]) {
      _jv.Set(v.x, v.y, v.z); _jv2.Set(w.x, w.y, w.z);
      bi.SetLinearAndAngularVelocity(id, _jv, _jv2);
      if (v.x * v.x + v.y * v.y + v.z * v.z + w.x * w.x + w.y * w.y + w.z * w.z > 1e-8) bi.ActivateBody(id);
    }
    const f = this.force, t = this.torque;
    if (f.x || f.y || f.z) { this._jb.AddForce(jvec(f)); f.x = f.y = f.z = 0; }
    if (t.x || t.y || t.z) { if (!this.fixedRotation) this._jb.AddTorque(jvec(t)); t.x = t.y = t.z = 0; }
  }
  // Read the stepped state back from Jolt.
  _pull() {
    const jb = this._jb;
    this.previousPosition.copy(this.position); this.previousQuaternion.copy(this.quaternion);
    if (!jb.IsActive()) { this.sleepState = Body.SLEEPING; return; }
    this.sleepState = Body.AWAKE;
    const p = jb.GetPosition(); this.position.set(p.GetX(), p.GetY(), p.GetZ());
    const q = jb.GetRotation(); this.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
    const v = jb.GetLinearVelocity(); this.velocity.set(v.GetX(), v.GetY(), v.GetZ());
    const w = jb.GetAngularVelocity(); this.angularVelocity.set(w.GetX(), w.GetY(), w.GetZ());
    this._snap();
  }
}
Body.DYNAMIC = 1; Body.STATIC = 2; Body.KINEMATIC = 4;
Body.AWAKE = 0; Body.SLEEPY = 1; Body.SLEEPING = 2;
const _v0 = new Vec3(), _q0 = new Quaternion();

// ----------------------------- CONSTRAINTS ----------------------------
// Ball joint with a cone limit on the swing of axisB around axisA and a twist limit
// (built on Jolt's SwingTwistConstraint). Pivots and axes are in each body's frame.
export class ConeTwistConstraint {
  constructor(bodyA, bodyB, o = {}) {
    this.bodyA = bodyA; this.bodyB = bodyB;
    this.pivotA = o.pivotA || new Vec3(); this.pivotB = o.pivotB || new Vec3();
    this.axisA = o.axisA || new Vec3(0, 1, 0); this.axisB = o.axisB || new Vec3(0, 1, 0);
    this.angle = o.angle ?? 0.5; this.twistAngle = o.twistAngle ?? 0.5;
    this._jc = null;
  }
}
const perp = a => (Math.abs(a.x) < 0.9 ? new Jolt.Vec3(1, 0, 0) : new Jolt.Vec3(0, 0, 1)).Cross(new Jolt.Vec3(a.x, a.y, a.z)).Normalized();

// ------------------------------ RAY CASTS -----------------------------
export class RaycastResult {
  constructor() { this.hitPointWorld = new Vec3(); this.hitNormalWorld = new Vec3(); this.reset(); }
  reset() { this.hasHit = false; this.distance = -1; this.body = null; }
}
const rayFilters = new Map();   // mask → [broad-phase filter, object-layer filter]
function filtersFor(mask) {
  let f = rayFilters.get(mask);
  if (!f) {
    const layer = layerOf(ALL, mask);
    f = [new Jolt.DefaultBroadPhaseLayerFilter(jolt.GetObjectVsBroadPhaseLayerFilter(), layer), new Jolt.DefaultObjectLayerFilter(jolt.GetObjectLayerPairFilter(), layer)];
    rayFilters.set(mask, f);
  }
  return f;
}
let _ray, _rs, _bodyFilter, _shapeFilter, _col;
function rayInit() {
  _ray = new Jolt.RRayCast();
  _rs = new Jolt.RayCastSettings();
  _rs.mBackFaceModeTriangles = Jolt.EBackFaceMode_IgnoreBackFaces;
  _rs.mBackFaceModeConvex = Jolt.EBackFaceMode_IgnoreBackFaces;
  _rs.mTreatConvexAsSolid = false;     // rays that start inside a shape don't hit it
  _bodyFilter = new Jolt.BodyFilter(); _shapeFilter = new Jolt.ShapeFilter();
  _col = new Jolt.CastRayClosestHitCollisionCollector();
}

// ------------------------------- WORLD -------------------------------
export class World {
  constructor() {
    this.gravity = new Vec3(0, -9.81, 0);
    this.bodies = []; this.constraints = [];
    this.dt = 1 / 60; this.accumulator = 0; this.time = 0;
    this._pre = []; this._post = [];
    activeWorld = this;
  }
  get jolt() { return jolt; }
  setGravity(x, y, z) { this.gravity.set(x, y, z); if (system) system.SetGravity(new Jolt.Vec3(x, y, z)); }
  addEventListener(type, fn) { if (type === 'preStep') this._pre.push(fn); else if (type === 'postStep') this._post.push(fn); }
  addBody(b) {
    if (b.world) return;
    boot();
    b._create();
    b.world = this; this.bodies.push(b); byId.set(b.id, b);
    b.previousPosition.copy(b.position); b.interpolatedPosition.copy(b.position);
    b.previousQuaternion.copy(b.quaternion); b.interpolatedQuaternion.copy(b.quaternion);
  }
  removeBody(b) {
    if (b.world !== this) return;
    for (let i = this.constraints.length - 1; i >= 0; i--) { const c = this.constraints[i]; if (c.bodyA === b || c.bodyB === b) this.removeConstraint(c); }
    b._destroy();
    b.world = null; byId.delete(b.id);
    const i = this.bodies.indexOf(b); if (i >= 0) { this.bodies[i] = this.bodies[this.bodies.length - 1]; this.bodies.pop(); }
  }
  addConstraint(c) {
    if (c._jc || !c.bodyA._jb || !c.bodyB._jb) return;
    const s = new Jolt.SwingTwistConstraintSettings();
    s.mSpace = Jolt.EConstraintSpace_LocalToBodyCOM;
    s.mPosition1 = new Jolt.RVec3(c.pivotA.x, c.pivotA.y, c.pivotA.z);
    s.mPosition2 = new Jolt.RVec3(c.pivotB.x, c.pivotB.y, c.pivotB.z);
    s.mTwistAxis1 = new Jolt.Vec3(c.axisA.x, c.axisA.y, c.axisA.z).Normalized();
    s.mTwistAxis2 = new Jolt.Vec3(c.axisB.x, c.axisB.y, c.axisB.z).Normalized();
    s.mPlaneAxis1 = perp(c.axisA); s.mPlaneAxis2 = perp(c.axisB);
    s.mSwingType = Jolt.ESwingType_Cone;
    s.mNormalHalfConeAngle = c.angle; s.mPlaneHalfConeAngle = c.angle;
    s.mTwistMinAngle = -c.twistAngle; s.mTwistMaxAngle = c.twistAngle;
    s.mMaxFrictionTorque = 2;            // joints stiffen a little, so limbs don't flail forever
    c._jc = s.Create(c.bodyA._jb, c.bodyB._jb);
    system.AddConstraint(c._jc);
    Jolt.destroy(s);
    this.constraints.push(c);
  }
  removeConstraint(c) {
    if (!c._jc) return;
    system.RemoveConstraint(c._jc); c._jc = null;
    const i = this.constraints.indexOf(c); if (i >= 0) this.constraints.splice(i, 1);
  }
  // Fixed-step simulation with interpolation for rendering.
  step(fixed, elapsed, maxSubSteps = 4) {
    boot();
    this.dt = fixed;
    this.accumulator += elapsed;
    let n = 0;
    while (this.accumulator >= fixed && n < maxSubSteps) {
      for (const fn of this._pre) fn();
      const bodies = this.bodies;
      for (let i = 0; i < bodies.length; i++) if (bodies[i].type === Body.DYNAMIC) bodies[i]._push();
      jolt.Step(fixed, PHYS.COLLISION_STEPS);
      for (let i = 0; i < bodies.length; i++) if (bodies[i].type === Body.DYNAMIC) bodies[i]._pull();
      this.time += fixed;
      this.accumulator -= fixed; n++;
      flushContacts();
      for (const fn of this._post) fn();
    }
    if (n >= maxSubSteps) this.accumulator = Math.min(this.accumulator, fixed);
    const t = this.accumulator / fixed;
    for (const b of this.bodies) {
      if (b.type !== Body.DYNAMIC) continue;
      const p = b.position, pp = b.previousPosition, q = b.quaternion, pq = b.previousQuaternion;
      b.interpolatedPosition.set(pp.x + (p.x - pp.x) * t, pp.y + (p.y - pp.y) * t, pp.z + (p.z - pp.z) * t);
      const s = pq.x * q.x + pq.y * q.y + pq.z * q.z + pq.w * q.w < 0 ? -1 : 1;   // nlerp along the short arc
      b.interpolatedQuaternion.set(pq.x + (q.x * s - pq.x) * t, pq.y + (q.y * s - pq.y) * t, pq.z + (q.z * s - pq.z) * t, pq.w + (q.w * s - pq.w) * t).normalize();
    }
  }
  // Closest hit along from → to against bodies whose group is in opts.collisionFilterMask.
  // opts.skipBody ignores one body. Fills `result`; returns true on a hit.
  raycastClosest(from, to, opts = {}, result = new RaycastResult()) {
    boot();
    if (!_ray) rayInit();
    result.reset();
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, len = Math.hypot(dx, dy, dz);
    if (len < 1e-9) return false;
    _jr.Set(from.x, from.y, from.z); _jv.Set(dx, dy, dz);
    _ray.mOrigin = _jr; _ray.mDirection = _jv;
    const col = _col; col.Reset();
    const [bpf, olf] = filtersFor(opts.collisionFilterMask ?? -1);
    let bf = _bodyFilter, ign = null;
    if (opts.skipBody && opts.skipBody._jid) bf = ign = new Jolt.IgnoreSingleBodyFilter(opts.skipBody._jid);
    nq.CastRay(_ray, _rs, col, bpf, olf, bf, _shapeFilter);
    if (col.HadHit()) {
      const hit = col.mHit, fr = hit.mFraction;
      result.hasHit = true; result.distance = fr * len;
      result.hitPointWorld.set(from.x + dx * fr, from.y + dy * fr, from.z + dz * fr);
      const jb = lockIf.TryGetBody(hit.mBodyID);
      if (jb && Jolt.getPointer(jb)) {
        _jr.Set(result.hitPointWorld.x, result.hitPointWorld.y, result.hitPointWorld.z);
        const n = jb.GetWorldSpaceSurfaceNormal(hit.mSubShapeID2, _jr);
        result.hitNormalWorld.set(n.GetX(), n.GetY(), n.GetZ());
        result.body = byId.get(Number(jb.GetUserData())) || null;
      } else result.hitNormalWorld.set(0, 1, 0);
    }
    if (ign) Jolt.destroy(ign);
    return result.hasHit;
  }
}
