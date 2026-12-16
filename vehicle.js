// vehicle.js — a sedan, a sports car, a box truck and a motorbike (plus police and
// cab liveries): procedural low-poly models, arcade raycast-suspension physics on
// Jolt Physics rigid bodies (throttle, brakes, reverse, handbrake drifts, body roll),
// seats for the player and NPCs, damage (smoke → fire → explosion), bullets,
// crashes, and running people over. AI and the player drive through `ctl`.
import * as THREE from 'three';
import * as PHYS from './physics.js';
import { G, PMAT, game, bus, scene, world, camera, env, clamp, lerp, rand, coloredGeo, M4 } from './engine.js';
import { groundHeight, CITY } from './city.js';
import { actors, HIPS_Y } from './characters.js';
import { burst, explode, shootables } from './weapons.js';
import { sfx, carSound, sirenSound } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const VEH = {
  ENTER_DIST: 3.2,          // how close to a vehicle you must be to get in (m)
  ENTER_TIME: 0.35,         // walking up to the door
  JACK_TIME: 0.6,           // pulling a driver out
  BAIL_SPEED: 7,            // jumping out faster than this (m/s) hurts
  LAT_GRIP: 0.5,            // share of sideways slip a tyre cancels per physics step (stiffness)
  ROLL_ARM: 0.3,            // tyre forces act this share of the way below the centre of mass (body roll)
  ROLLING: 70,              // rolling resistance per wheel (N per m/s)
  STABILITY: 1.4,           // anti-rollover assist (per unit mass)
  IMPACT_MIN: 4.5,          // closing speed (m/s) before a crash does damage
  IMPACT_DAMAGE: 4.2,       // health per m/s above IMPACT_MIN
  OCCUPANT_IMPACT: 15,      // crashes harder than this hurt the people inside
  BIKE_THROW: 11,           // crash speed that throws a rider off a motorbike
  RUNOVER_MIN: 3,           // m/s before hitting someone hurts them
  RUNOVER_DAMAGE: 7,        // per m/s
  KNOCKDOWN_SPEED: 5,       // m/s (18 km/h): faster than this sends the person flying as a ragdoll; slower just shoves them
  HIT_CARRY: 0.85,          // share of the car's velocity a person hit by it is thrown with
  DODGE_SPEED: 8,           // pedestrians jump out of the way of cars faster than this
  BULLET_SCALE: 0.5,        // bullet damage to vehicles
  PLAYER_SHIELD: 0.45,      // share of gunfire damage that reaches you inside a car (bikes: all of it)
  SMOKE_AT: 0.4, FIRE_AT: 0.15, BURN_RATE: 0.07, // fractions of max health; burn per second
  FLIP_TIME: 3.5,           // upside down this long and the engine catches fire
  EXPLOSION_RADIUS: 8, EXPLOSION_DAMAGE: 170,
  WRECK_TIME: 70,           // seconds a burnt-out wreck stays
  SHADOW_DIST: 70,
};

// Handling per type. engine/brake in newtons, top/reverse in m/s, grip = tyre friction.
const SEDAN_PAINT = [0x2b5f8a, 0x8a2b2b, 0xd9d9d9, 0x2f2f33, 0x5b6b4a, 0xc9b48a, 0x7a8a99, 0x3d6b6b, 0x9c4f2a, 0xe8e4dc];
export const DEFS = {
  sedan:  { name: 'Halden Brisa', model: 'sedan', mass: 1300, engine: 8800, top: 42, reverse: 11, brake: 17000, grip: 1.15, hbGrip: 0.42, steer: 0.6, drive: 'fwd', health: 220, rest: 0.3, sag: 0.11, zeta: 0.42, cm: 0.55, cam: [6.3, 2.0], seat: 'drive', paint: SEDAN_PAINT },
  sports: { name: 'Vantor Kestrel', model: 'sports', mass: 1250, engine: 14500, top: 61, reverse: 12, brake: 21000, grip: 1.3, hbGrip: 0.38, steer: 0.55, drive: 'rwd', health: 180, rest: 0.22, sag: 0.08, zeta: 0.48, cm: 0.45, cam: [6.0, 1.8], seat: 'drive', paint: [0xe63946, 0xffc145, 0x00a6c8, 0xff6b1a, 0x1e1e22, 0xf2f2f2, 0x7b2ff7, 0x2ecc71] },
  truck:  { name: 'Orrin Mule', model: 'truck', mass: 4300, engine: 21000, top: 31, reverse: 8, brake: 44000, grip: 1.0, hbGrip: 0.6, steer: 0.5, drive: 'rwd', health: 420, rest: 0.36, sag: 0.13, zeta: 0.45, cm: 1.05, cam: [10, 3.3], seat: 'drive', paint: [0xf2f2ee, 0x2a5a8c, 0xc0392b, 0x2e7d4f, 0xe9a23b] },
  bike:   { name: 'Sprocket Rook 600', model: 'bike', mass: 300, engine: 3700, top: 53, reverse: 4, brake: 4800, grip: 1.25, hbGrip: 0.55, steer: 0.42, drive: 'rwd', health: 120, rest: 0.24, sag: 0.09, zeta: 0.5, cm: 0.62, cam: [4.8, 1.6], seat: 'ride', bike: true, paint: [0xe63946, 0x111111, 0x2a6fdb, 0xffc145, 0x2ecc71] },
  police: { name: 'Halden Brisa Patrol', model: 'sedan', livery: 'police', mass: 1450, engine: 12500, top: 53, reverse: 12, brake: 20000, grip: 1.22, hbGrip: 0.4, steer: 0.58, drive: 'awd', health: 300, rest: 0.29, sag: 0.1, zeta: 0.45, cm: 0.55, cam: [6.3, 2.0], seat: 'drive', paint: [0xf4f4f4], siren: true },
  taxi:   { name: 'Halden Brisa Cab', model: 'sedan', livery: 'taxi', mass: 1300, engine: 8800, top: 42, reverse: 11, brake: 17000, grip: 1.15, hbGrip: 0.42, steer: 0.6, drive: 'fwd', health: 220, rest: 0.3, sag: 0.11, zeta: 0.42, cm: 0.55, cam: [6.3, 2.0], seat: 'drive', paint: [0xffc72c] },
};
const GRAV = 18; // matches ENGINE.GRAVITY

/* =====================================================================
   MODELS — side profiles extruded across the width plus boxes and
   cylinders, merged into a few vertex-coloured meshes per model:
   paint (tinted per car), detail, glass, head lights and tail lights.
   Model space: ground at y = 0, +z forward, +x = driver's (left) side.
   ===================================================================== */
const DARK = 0x24262b, TRIM = 0x1a1b1f, CHROME = 0xc9ccd1, SEAT = 0x3a3c42, PLATE = 0xe8e6dc;
function profileGeo(pts, width, bevel) {
  const sh = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(-z, y)));
  const depth = Math.max(0.01, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 2 });
  g.rotateY(Math.PI / 2); g.translate(-depth / 2, 0, 0);
  return g;
}
const box = (list, x0, y0, z0, x1, y1, z1, c) => list.push([new THREE.BoxGeometry(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0)), c, M4((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)]);
const pair = (list, x0, y0, z0, x1, y1, z1, c) => { box(list, x0, y0, z0, x1, y1, z1, c); box(list, -x1, y0, z0, -x0, y1, z1, c); };
const cylZ = (list, x, y, z, r, len, c, seg = 8) => list.push([new THREE.CylinderGeometry(r, r, len, seg), c, M4(x, y, z, Math.PI / 2, 0, 0)]);
function beam(list, z0, y0, z1, y1, x, hw, th, c) {
  const L = Math.hypot(z1 - z0, y1 - y0);
  list.push([new THREE.BoxGeometry(hw * 2, th, L), c, M4(x, (y0 + y1) / 2, (z0 + z1) / 2, -Math.atan2(y1 - y0, z1 - z0), 0, 0)]);
}
// Wheel-arch notch in a profile's bottom edge (rear → front).
function arch(pts, zc, R, y0, n = 6) { for (let k = 0; k <= n; k++) { const a = Math.PI - Math.PI * k / n; pts.push([zc + R * Math.cos(a), y0 + R * Math.sin(a) * 0.95]); } }
const prof = (list, pts, width, c, bevel = 0.035) => list.push([profileGeo(pts, width, bevel), c, null]);

function sedanParts(L, livery) {
  const low = [[-2.22, 0.34]]; arch(low, -1.35, 0.45, 0.34); arch(low, 1.35, 0.45, 0.34);
  low.push([2.22, 0.34], [2.3, 0.45], [2.31, 0.62], [2.25, 0.76], [2.05, 0.86], [1.2, 0.95], [0.9, 0.98], [-1.5, 1.0], [-2.05, 0.98], [-2.24, 0.88], [-2.3, 0.62], [-2.28, 0.45]);
  prof(L.paint, low, 1.82, 0xffffff);
  prof(L.glass, [[0.92, 0.97], [0.2, 1.42], [-0.95, 1.44], [-1.62, 0.99]], 1.6, 0xffffff, 0.03);
  box(L.paint, -0.79, 1.4, -1.0, 0.79, 1.47, 0.24, 0xffffff);                               // roof
  for (const x of [0.82, -0.82]) {
    beam(L.paint, 0.92, 0.98, 0.2, 1.43, x, 0.03, 0.08, 0xffffff);                            // A pillars
    beam(L.paint, -0.95, 1.43, -1.62, 0.99, x, 0.03, 0.1, 0xffffff);                          // C pillars
  }
  pair(L.paint, 0.79, 0.98, -0.44, 0.85, 1.42, -0.32, 0xffffff);                              // B pillars
  pair(L.paint, 0.9, 0.98, 0.72, 1.04, 1.1, 0.86, 0xffffff);                                  // mirrors
  // bumpers, grille, plates, seams, handles, exhaust
  box(L.detail, -0.9, 0.34, 2.2, 0.9, 0.56, 2.38, DARK); box(L.detail, -0.9, 0.34, -2.38, 0.9, 0.56, -2.2, DARK);
  box(L.detail, -0.46, 0.6, 2.3, 0.46, 0.74, 2.345, TRIM);
  box(L.detail, -0.25, 0.4, 2.38, 0.25, 0.52, 2.395, PLATE); box(L.detail, -0.25, 0.62, -2.345, 0.25, 0.74, -2.33, PLATE);
  for (const z of [0.55, -0.38, -0.9]) pair(L.detail, 0.9, 0.42, z - 0.008, 0.922, 0.97, z + 0.008, TRIM);
  for (const z of [0.12, -0.75]) pair(L.detail, 0.91, 0.84, z - 0.09, 0.935, 0.875, z + 0.09, CHROME);
  cylZ(L.detail, 0.55, 0.36, -2.32, 0.045, 0.18, CHROME);
  // interior (seen through the glass)
  box(L.detail, -0.76, 0.82, 0.55, 0.76, 1.0, 0.9, TRIM);
  pair(L.detail, 0.12, 0.42, -0.55, 0.62, 0.6, -0.05, SEAT); pair(L.detail, 0.12, 0.6, -0.68, 0.62, 1.2, -0.54, SEAT);
  box(L.detail, -0.72, 0.42, -1.45, 0.72, 0.6, -0.95, SEAT); box(L.detail, -0.72, 0.6, -1.58, 0.72, 1.12, -1.45, SEAT);
  L.detail.push([new THREE.TorusGeometry(0.16, 0.022, 5, 12), TRIM, M4(0.37, 0.98, 0.42, -0.35, 0, 0)]);
  // lights
  pair(L.lights, 0.52, 0.66, 2.2, 0.84, 0.78, 2.315, 0xfff4d6);
  pair(L.tail, 0.52, 0.68, -2.335, 0.86, 0.82, -2.26, 0xffffff);
  if (livery === 'police') {
    const band = [[-2.22, 0.335]]; arch(band, -1.35, 0.455, 0.335); arch(band, 1.35, 0.455, 0.335);
    band.push([2.22, 0.335], [2.305, 0.45], [2.32, 0.66], [-2.31, 0.66], [-2.285, 0.45]);
    prof(L.detail, band, 1.83, 0x16181c);
    box(L.detail, -0.62, 1.46, -0.5, 0.62, 1.51, -0.16, TRIM);                                // light bar base
    box(L.red, 0.04, 1.51, -0.46, 0.6, 1.61, -0.2, 0xffffff); box(L.blue, -0.6, 1.51, -0.46, -0.04, 1.61, -0.2, 0xffffff);
    box(L.detail, -0.5, 0.38, 2.38, 0.5, 0.86, 2.46, TRIM);                                   // push bar
  }
  if (livery === 'taxi') box(L.detail, -0.34, 1.46, -0.55, 0.34, 1.66, -0.2, 0xf7f3e8);
}
function sportsParts(L) {
  const low = [[-2.12, 0.3]]; arch(low, -1.32, 0.47, 0.3); arch(low, 1.38, 0.45, 0.3);
  low.push([2.08, 0.3], [2.2, 0.38], [2.23, 0.5], [1.7, 0.66], [0.75, 0.8], [-1.2, 0.86], [-1.85, 0.9], [-2.15, 0.82], [-2.2, 0.55], [-2.16, 0.38]);
  prof(L.paint, low, 1.92, 0xffffff);
  prof(L.glass, [[0.78, 0.79], [-0.05, 1.17], [-0.75, 1.18], [-1.48, 0.87]], 1.62, 0xffffff, 0.03);
  box(L.paint, -0.8, 1.14, -0.78, 0.8, 1.21, -0.02, 0xffffff);
  for (const x of [0.83, -0.83]) { beam(L.paint, 0.78, 0.8, -0.05, 1.17, x, 0.03, 0.07, 0xffffff); beam(L.paint, -0.75, 1.18, -1.48, 0.87, x, 0.03, 0.12, 0xffffff); }
  pair(L.paint, 0.92, 0.8, 0.52, 1.05, 0.9, 0.64, 0xffffff);
  pair(L.detail, 0.55, 0.9, -1.98, 0.6, 1.08, -1.9, TRIM); box(L.detail, -0.88, 1.08, -2.14, 0.88, 1.13, -1.8, TRIM);   // wing
  pair(L.detail, 0.955, 0.48, -0.98, 0.975, 0.7, -0.52, TRIM);                               // side intakes
  box(L.detail, -0.92, 0.3, 2.06, 0.92, 0.42, 2.24, TRIM); box(L.detail, -0.92, 0.3, -2.22, 0.92, 0.46, -2.06, TRIM);
  box(L.detail, -0.5, 0.36, 2.2, 0.5, 0.46, 2.245, 0x111214);
  for (const x of [0.22, -0.22]) cylZ(L.detail, x, 0.38, -2.2, 0.05, 0.14, CHROME);
  box(L.detail, -0.76, 0.66, 0.4, 0.76, 0.8, 0.72, TRIM);
  pair(L.detail, 0.14, 0.34, -0.62, 0.64, 0.48, -0.12, SEAT); pair(L.detail, 0.14, 0.48, -0.76, 0.64, 1.0, -0.6, SEAT);
  L.detail.push([new THREE.TorusGeometry(0.15, 0.022, 5, 12), TRIM, M4(0.39, 0.8, 0.26, -0.45, 0, 0)]);
  pair(L.lights, 0.5, 0.5, 1.98, 0.88, 0.59, 2.2, 0xfff4d6);
  pair(L.tail, 0.3, 0.66, -2.2, 0.9, 0.76, -2.14, 0xffffff);
}
function truckParts(L) {
  const cab = [[1.45, 0.62]]; arch(cab, 2.4, 0.6, 0.62);
  cab.push([3.25, 0.62], [3.36, 0.76], [3.36, 1.45], [3.28, 1.6], [1.45, 1.6]);
  prof(L.paint, cab, 2.3, 0xffffff);
  prof(L.glass, [[3.26, 1.6], [2.98, 2.4], [1.7, 2.42], [1.7, 1.6]], 2.26, 0xffffff, 0.03);
  box(L.paint, -1.15, 1.6, 1.45, 1.15, 2.5, 1.72, 0xffffff);                                  // cab back wall
  box(L.paint, -1.16, 2.44, 1.45, 1.16, 2.58, 2.98, 0xffffff);                                // roof
  for (const x of [1.13, -1.13]) beam(L.paint, 3.28, 1.6, 2.98, 2.44, x, 0.04, 0.1, 0xffffff);
  pair(L.paint, 1.1, 1.6, 2.2, 1.16, 2.45, 2.3, 0xffffff);
  box(L.detail, -1.17, 1.0, -3.3, 1.17, 3.2, 1.38, 0xf2f2ee);                                // cargo box
  box(L.detail, -1.12, 3.2, -3.25, 1.12, 3.24, 1.33, 0xdadad4);
  pair(L.paint, 1.17, 1.75, -3.2, 1.185, 2.2, 1.3, 0xffffff);                                // livery stripe
  box(L.detail, -0.012, 1.05, -3.315, 0.012, 3.15, -3.3, TRIM);
  pair(L.detail, 0.1, 1.9, -3.33, 0.3, 1.98, -3.3, CHROME);
  box(L.detail, -0.62, 0.6, -3.1, 0.62, 1.0, 3.2, TRIM);                                     // chassis rails
  pair(L.detail, 0.82, 1.0, -2.5, 1.17, 1.05, -1.3, TRIM);
  box(L.detail, -1.12, 0.6, -3.42, 1.12, 0.82, -3.25, DARK); box(L.detail, -1.18, 0.62, 3.3, 1.18, 0.9, 3.44, DARK);
  box(L.detail, -0.62, 0.95, 3.355, 0.62, 1.35, 3.375, TRIM);
  pair(L.detail, 1.15, 1.72, 2.98, 1.38, 2.12, 3.04, TRIM);
  pair(L.detail, 1.16, 1.12, 1.86, 1.175, 1.18, 2.02, CHROME);
  box(L.detail, -1.1, 1.38, 2.86, 1.1, 1.62, 3.2, TRIM);
  pair(L.detail, 0.15, 1.15, 2.0, 0.85, 1.35, 2.6, SEAT); pair(L.detail, 0.15, 1.35, 1.78, 0.85, 2.05, 1.95, SEAT);
  L.detail.push([new THREE.TorusGeometry(0.21, 0.025, 5, 12), TRIM, M4(0.5, 1.75, 2.78, -0.75, 0, 0)]);
  pair(L.lights, 0.7, 0.95, 3.34, 1.05, 1.15, 3.385, 0xfff4d6);
  pair(L.tail, 0.82, 1.08, -3.33, 1.1, 1.3, -3.29, 0xffffff);
}
function bikeParts(L) {
  box(L.detail, -0.15, 0.36, -0.32, 0.15, 0.68, 0.34, 0x30333a);                             // engine
  L.paint.push([new THREE.BoxGeometry(0.34, 0.22, 0.56), 0xffffff, M4(0, 0.84, 0.22, 0.12, 0, 0)]);   // tank
  box(L.detail, -0.13, 0.78, -0.66, 0.13, 0.87, 0.0, 0x151515);                              // seat
  L.paint.push([new THREE.BoxGeometry(0.26, 0.06, 0.48), 0xffffff, M4(0, 0.88, -0.78, -0.25, 0, 0)]);  // tail
  L.paint.push([new THREE.BoxGeometry(0.38, 0.3, 0.3), 0xffffff, M4(0, 0.92, 0.62, -0.5, 0, 0)]);      // fairing
  L.glass.push([new THREE.BoxGeometry(0.3, 0.2, 0.02), 0xffffff, M4(0, 1.12, 0.6, -0.55, 0, 0)]);
  for (const x of [0.09, -0.09]) beam(L.detail, 0.74, 0.33, 0.5, 1.0, x, 0.022, 0.045, CHROME);   // forks
  beam(L.detail, -0.72, 0.33, -0.15, 0.55, 0, 0.1, 0.05, TRIM);                              // swing arm
  box(L.detail, -0.36, 1.0, 0.44, 0.36, 1.04, 0.49, TRIM);                                   // bars
  L.detail.push([new THREE.CylinderGeometry(0.05, 0.06, 0.62, 8), CHROME, M4(-0.17, 0.46, -0.55, Math.PI / 2 - 0.15, 0, 0)]);   // exhaust
  pair(L.detail, 0.12, 0.42, -0.15, 0.26, 0.45, -0.05, CHROME);                              // pegs
  box(L.detail, -0.12, 0.62, 0.7, 0.12, 0.65, 0.95, TRIM);                                   // front fender
  box(L.lights, -0.08, 0.86, 0.77, 0.08, 0.98, 0.8, 0xfff4d6);
  box(L.tail, -0.06, 0.84, -1.02, 0.06, 0.9, -0.99, 0xffffff);
}
// Physics boxes [hx, hy, hz, centre y, centre z], wheels [x, z, radius, width, front], seats, doors.
const LAYOUTS = {
  sedan: { build: sedanParts, shapes: [[0.91, 0.36, 2.3, 0.7, 0], [0.8, 0.22, 0.8, 1.2, -0.38]], wheels: [[0.8, 1.35, 0.34, 0.24, 1], [-0.8, 1.35, 0.34, 0.24, 1], [0.8, -1.35, 0.34, 0.24, 0], [-0.8, -1.35, 0.34, 0.24, 0]],
    seats: [[0.37, 0.62, -0.28], [-0.37, 0.62, -0.28]], half: [0.95, 2.36], beltline: 1.0, top: 1.47, engine: [0, 0.95, 1.7] },
  sports: { build: sportsParts, shapes: [[0.96, 0.3, 2.18, 0.6, 0], [0.8, 0.17, 0.75, 1.02, -0.4]], wheels: [[0.84, 1.38, 0.34, 0.26, 1], [-0.84, 1.38, 0.34, 0.26, 1], [0.84, -1.32, 0.36, 0.3, 0], [-0.84, -1.32, 0.36, 0.3, 0]],
    seats: [[0.39, 0.44, -0.4], [-0.39, 0.44, -0.4]], half: [0.98, 2.24], beltline: 0.84, top: 1.21, engine: [0, 0.8, -1.6] },
  truck: { build: truckParts, shapes: [[1.16, 0.98, 0.95, 1.6, 2.4], [1.17, 1.1, 2.35, 2.1, -0.95], [0.85, 0.2, 3.1, 0.8, 0]], wheels: [[1.0, 2.4, 0.48, 0.3, 1], [-1.0, 2.4, 0.48, 0.3, 1], [0.98, -1.9, 0.48, 0.42, 0], [-0.98, -1.9, 0.48, 0.42, 0]],
    seats: [[0.5, 1.38, 2.3], [-0.5, 1.38, 2.3]], half: [1.2, 3.42], beltline: 1.6, top: 3.24, engine: [0, 1.5, 3.0] },
  bike: { build: bikeParts, shapes: [[0.22, 0.32, 0.95, 0.72, 0]], wheels: [[0.17, 0.74, 0.33, 0.13, 1], [-0.17, 0.74, 0.33, 0.13, 1], [0.17, -0.72, 0.33, 0.15, 0], [-0.17, -0.72, 0.33, 0.15, 0]],
    seats: [[0, 0.86, -0.3]], half: [0.4, 1.05], beltline: 0.9, top: 1.1, engine: [0, 0.55, 0], visualWheels: [0, 2] },
};

const MODEL_CACHE = new Map();
function getModel(model, livery) {
  const key = model + (livery || '');
  if (MODEL_CACHE.has(key)) return MODEL_CACHE.get(key);
  const L = { paint: [], detail: [], glass: [], lights: [], tail: [], red: [], blue: [] };
  LAYOUTS[model].build(L, livery);
  const out = {};
  for (const k in L) out[k] = L[k].length ? coloredGeo(L[k]) : null;
  // a wheel: tyre, rim, hub and five spokes, axle along x
  out.wheel = {};
  for (const [, , r, w] of LAYOUTS[model].wheels) {
    const id = r + ':' + w;
    if (out.wheel[id]) continue;
    const parts = [
      [new THREE.CylinderGeometry(r, r, w, 14), 0x1e1f22, M4(0, 0, 0, 0, 0, Math.PI / 2)],
      [new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.02, 10), 0x9da3ab, M4(0, 0, 0, 0, 0, Math.PI / 2)],
      [new THREE.CylinderGeometry(r * 0.2, r * 0.2, w + 0.05, 6), CHROME, M4(0, 0, 0, 0, 0, Math.PI / 2)],
    ];
    for (let k = 0; k < 5; k++) { const a = k / 5 * Math.PI * 2; parts.push([new THREE.BoxGeometry(w + 0.035, r * 0.12, r * 0.95), 0xd5d9de, M4(0, Math.sin(a) * r * 0.3, Math.cos(a) * r * 0.3, a, 0, 0)]); }
    out.wheel[id] = coloredGeo(parts);
  }
  MODEL_CACHE.set(key, out);
  return out;
}

// Materials: paint is shared per colour; tail and police lights are per vehicle (they change).
// Car paint is a clear-coated physical material, so it reflects the sky and streets.
// Lights are brighter than white on purpose: the bloom pass makes them glow.
const MAT = {
  detail: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.25 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x0e1620, transparent: true, opacity: 0.72, roughness: 0.04, metalness: 0.9, envMapIntensity: 1.6, depthWrite: false }),
  lights: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.0, 2.6) }),
  charred: new THREE.MeshStandardMaterial({ color: 0x252322, flatShading: true, roughness: 0.95 }),
};
const PAINTS = new Map();
function paintMat(hex) {
  if (!PAINTS.has(hex)) PAINTS.set(hex, new THREE.MeshPhysicalMaterial({ color: hex, vertexColors: true, roughness: 0.42, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.15 }));
  return PAINTS.get(hex);
}
// Painted text on a plane (police doors, cab sign, truck box).
const TEXT_TEX = new Map();
function textPlane(text, w, h, fg, bg, size = 0.62) {
  const key = text + fg + bg;
  if (!TEXT_TEX.has(key)) {
    const c = document.createElement('canvas'); c.width = 512; c.height = Math.round(512 * h / w);
    const g = c.getContext('2d');
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); }
    g.fillStyle = fg; g.font = `900 ${Math.round(c.height * size)}px Anton, Impact, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, c.width / 2, c.height / 2 + 2);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    TEXT_TEX.set(key, new THREE.MeshBasicMaterial({ map: t, transparent: !bg, polygonOffset: true, polygonOffsetFactor: -2 }));
  }
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), TEXT_TEX.get(key));
}

// Soft contact shadow under each vehicle (grounds them even with ambient occlusion off).
const BLOB_MAT = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,.62)'); gr.addColorStop(0.6, 'rgba(0,0,0,.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); })();
const BLOB_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

// Headlight beams: two open cones with a texture that fades along their length.
const BEAM_TEX = (() => { const c = document.createElement('canvas'); c.width = 4; c.height = 128; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,240,210,.8)'); gr.addColorStop(0.18, 'rgba(255,240,210,.28)'); gr.addColorStop(0.6, 'rgba(255,240,210,.06)'); gr.addColorStop(1, 'rgba(255,240,210,0)'); g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
const BEAM_MAT = new THREE.MeshBasicMaterial({ map: BEAM_TEX, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true });
function beamPair(x, y, z, len, r) {
  const parts = [];
  for (const sx of [x, -x]) {   // narrow end at the lamp, wide end down the road
    const g = new THREE.CylinderGeometry(0.06, r, len, 12, 1, true); g.rotateX(-Math.PI / 2); g.translate(sx, y - 0.25, z + len / 2); parts.push(g);
  }
  const pos = [], uv = [];
  for (const g of parts) { const ng = g.toNonIndexed(); pos.push(...ng.attributes.position.array); uv.push(...ng.attributes.uv.array); }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return out;
}
const BEAM_GEO = { sedan: beamPair(0.68, 0.72, 2.3, 9, 1.5), sports: beamPair(0.7, 0.55, 2.2, 9, 1.5), truck: beamPair(0.88, 1.05, 3.4, 10, 1.7), bike: beamPair(0, 0.92, 0.8, 8, 1.4) };

let _checker = null;   // cab door stripe
function checkerMat() {
  if (_checker) return _checker;
  const c = document.createElement('canvas'); c.width = 240; c.height = 12; const g = c.getContext('2d');
  for (let x = 0; x < 40; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? '#1b1d21' : '#f7f3e8'; g.fillRect(x * 6, y * 6, 6, 6); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter;
  return (_checker = new THREE.MeshBasicMaterial({ map: t, polygonOffset: true, polygonOffsetFactor: -2 }));
}

/* =====================================================================
   VEHICLE
   ===================================================================== */
export const vehicles = [];
const VMAT = PMAT.vehicle;
const RAY_VEHICLE = { collisionFilterMask: G.STATIC, skipBackfaces: true };   // wheels ride on the static world only

// scratch objects for the physics step
const _up = new PHYS.Vec3(), _fw = new PHYS.Vec3(), _rt = new PHYS.Vec3(), _rel = new PHYS.Vec3(), _from = new PHYS.Vec3(), _to = new PHYS.Vec3();
const _vp = new PHYS.Vec3(), _wf = new PHYS.Vec3(), _wr = new PHYS.Vec3(), _f = new PHYS.Vec3(), _app = new PHYS.Vec3();
const _rr = new PHYS.RaycastResult();
const L_UP = new PHYS.Vec3(0, 1, 0), L_FW = new PHYS.Vec3(0, 0, 1), L_RT = new PHYS.Vec3(-1, 0, 0);
const _v3 = new THREE.Vector3(), _v3b = new THREE.Vector3(), _q3 = new THREE.Quaternion(), _lean = new THREE.Quaternion(), _zAxis = new THREE.Vector3(0, 0, 1);

export class Vehicle {
  constructor(type, x, z, heading, opts = {}) {
    const d = this.def = DEFS[type]; this.type = type;
    const lay = this.lay = LAYOUTS[d.model], mdl = getModel(d.model, d.livery);
    this.color = opts.color ?? d.paint[Math.floor(Math.random() * d.paint.length)];
    // ---- visuals ----
    this.root = new THREE.Group(); scene.add(this.root);
    this.model = new THREE.Group(); this.model.position.y = -d.cm; this.root.add(this.model);
    this.lean = new THREE.Group(); this.model.add(this.lean);
    this.tailMat = new THREE.MeshBasicMaterial({ color: 0x6e1010 });
    const add = (geo, mat, shadow) => { if (!geo) return null; const m = new THREE.Mesh(geo, mat); m.castShadow = shadow; m.receiveShadow = false; this.lean.add(m); return m; };
    this.paintMesh = add(mdl.paint, paintMat(this.color), true);
    this.detailMesh = add(mdl.detail, MAT.detail, true);
    this.glassMesh = add(mdl.glass, MAT.glass, false);
    add(mdl.lights, MAT.lights, false); add(mdl.tail, this.tailMat, false);
    if (d.siren) {
      this.redMat = new THREE.MeshBasicMaterial({ color: 0x551010 }); this.blueMat = new THREE.MeshBasicMaterial({ color: 0x101a55 });
      add(mdl.red, this.redMat, false); add(mdl.blue, this.blueMat, false);
      for (const s of [1, -1]) { const p = textPlane('POLICE', 1.3, 0.28, '#16181c', null); p.position.set(0.928 * s, 0.82, -0.4); p.rotation.y = s * Math.PI / 2; this.lean.add(p); }
    }
    if (d.livery === 'taxi') {
      for (const s of [1, -1]) { const p = textPlane('TAXI', 0.62, 0.17, '#1b1d21', '#f7f3e8', 0.8); p.position.set(0, 1.56, -0.375 + s * 0.176); p.rotation.y = s > 0 ? 0 : Math.PI; this.lean.add(p); }
      for (const s of [1, -1]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.12), checkerMat()); p.position.set(0.928 * s, 0.66, -0.2); p.rotation.y = s * Math.PI / 2; this.lean.add(p); }
    }
    if (d.model === 'truck' && opts.cargoText) {
      for (const s of [1, -1]) { const p = textPlane(opts.cargoText, 3.8, 0.55, '#1b1d21', null, 0.8); p.position.set(1.19 * s, 2.55, -1.0); p.rotation.y = s * Math.PI / 2; this.lean.add(p); }
    }
    this.blob = new THREE.Mesh(BLOB_GEO, BLOB_MAT); this.blob.scale.set(lay.half[0] * 2.5, 1, lay.half[1] * 2.3); this.blob.position.y = 0.03;
    this.blob.renderOrder = 1; this.blob.userData.noAO = true; this.model.add(this.blob);
    // soft headlight beams, visible after dark
    this.beams = new THREE.Mesh(BEAM_GEO[d.model] || BEAM_GEO.sedan, BEAM_MAT); this.beams.userData.noAO = true; this.beams.visible = false;
    this.lean.add(this.beams);
    this.wheels = lay.wheels.map(([wx, wz, r, w, front], i) => {
      const hp = r + d.rest - d.sag;           // hardpoint height (model space)
      return { x: wx, z: wz, r, front: !!front, rear: !front, hpY: hp, anchor: new PHYS.Vec3(wx, hp - d.cm, wz), dist: d.rest + r - d.sag, contact: false, spin: 0, load: 0, slip: 0, idx: i, mesh: null, pivot: null };
    });
    const vis = lay.visualWheels || lay.wheels.map((_, i) => i);
    for (const i of vis) {
      const w = this.wheels[i], [, , r, ww] = lay.wheels[i];
      w.pivot = new THREE.Group(); w.pivot.position.set(d.model === 'bike' ? 0 : w.x, w.r, w.z); this.model.add(w.pivot);
      w.mesh = new THREE.Mesh(mdl.wheel[r + ':' + ww], MAT.detail); w.mesh.castShadow = true; w.pivot.add(w.mesh);
    }
    this.visWheels = vis.map(i => this.wheels[i]);
    // ---- physics ----
    // ragdolls (DEBRIS) collide with cars, so people hit by one tumble over the bonnet
    const b = this.body = new PHYS.Body({
      mass: d.mass, material: VMAT, linearDamping: 0.01, angularDamping: 0.2, ccd: true,
      collisionFilterGroup: G.VEHICLE, collisionFilterMask: G.STATIC | G.PROP | G.VEHICLE | G.PLAYER | G.DEBRIS,
      allowSleep: true,
    });
    for (const [hx, hy, hz, cy, cz] of lay.shapes) b.addShape(new PHYS.Box(new PHYS.Vec3(hx, hy, hz)), new PHYS.Vec3(0, cy - d.cm, cz));
    const gy = groundHeight(x, z);
    b.position.set(x, gy + d.cm + 0.03, z);
    b.quaternion.setFromEuler(0, heading, 0);
    b.previousPosition.copy(b.position); b.interpolatedPosition.copy(b.position); b.interpolatedQuaternion.copy(b.quaternion);
    b.vehicle = this;
    world.addBody(b);
    this.root.position.copy(b.position); this.root.quaternion.copy(b.quaternion);
    b.addEventListener('collide', e => this.onCollide(e));
    this.k = d.mass * GRAV / 4 / d.sag;                         // spring rate per wheel
    this.c = 2 * d.zeta * Math.sqrt(this.k * d.mass / 4);         // damper rate per wheel
    this.drag = 0.22 * d.engine / (d.top * d.top);
    this.driven = d.drive === 'awd' ? 4 : 2;
    // ---- state ----
    this.ctl = { throttle: 0, brake: 0, steer: 0, handbrake: false, horn: false };
    this.steerAngle = 0; this.speed = 0; this.hbBlend = 0;
    this.maxHealth = d.health; this.health = d.health;
    this.burning = false; this.wrecked = false; this.wreckT = 0; this.sunk = false; this.flipT = 0;
    this.seats = lay.seats.map(() => null);
    this.sirenOn = false; this.lastCrash = 0; this.fxT = 0; this.locked = !!opts.locked;
    this.role = opts.role || 'traffic';   // traffic | parked | police | mission | player
    this.ai = null;                       // set by traffic.js / police.js
    this.lastUsed = game.time; this.spawnedAt = game.time;
    this.halfW = lay.half[0]; this.halfL = lay.half[1];
    vehicles.push(this); shootables.add(this);
  }
  get pos() { return this.root.position; }
  get heading() { const q = this.body.quaternion; q.vmult(L_FW, _fw); return Math.atan2(_fw.x, _fw.z); }
  forward(out) { this.body.quaternion.vmult(L_FW, _fw); return out.set(_fw.x, _fw.y, _fw.z); }
  get driver() { return this.seats[0]; }
  get driverHum() { return this.seats[0] ? this.seats[0].hum : null; }
  get kmh() { return Math.abs(this.speed) * 3.6; }
  occupiedBy(hum) { return this.seats.some(s => s && s.hum === hum); }
  get usable() { return !this.wrecked && !this.sunk; }

  // ------------------------------ SEATS -------------------------------
  // owner implements leaveVehicle(vehicle, x, z, reason) when it's pushed out.
  setOccupant(i, hum, owner) {
    this.seats[i] = { hum, owner };
    hum.anim.setSeat(this.def.seat === 'ride' ? 'ride' : (i === 0 ? 'drive' : 'passenger'));
    this.body.allowSleep = false; this.body.wakeUp();
    this.placeOccupants();
  }
  clearOccupant(i) {
    const s = this.seats[i]; if (!s) return;
    this.seats[i] = null;
    s.hum.mountQuat = null; s.hum.anim.setSeat(null);
    if (!this.seats.some(Boolean)) this.body.allowSleep = true;
  }
  // Push everyone out (jacked, destroyed, arrested...).
  ejectAll(reason) {
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]; if (!s) continue;
      const p = this.exitPoint(i);
      this.clearOccupant(i);
      if (s.owner && s.owner.leaveVehicle) s.owner.leaveVehicle(this, p.x, p.z, reason);
    }
  }
  // World point beside a seat's door; the other side or the roof if a wall is in the way.
  exitPoint(i, out = new THREE.Vector3()) {
    const seat = this.lay.seats[i] || this.lay.seats[0];
    const sideOf = seat[0] >= 0 ? 1 : -1;
    for (const side of [sideOf, -sideOf]) {
      _v3.set(side * (this.halfW + 0.75), 0, seat[2]); this.toWorld(_v3, out);
      out.y = Math.max(groundHeight(out.x, out.z), this.pos.y - 1.5);
      const c = this.pos;
      _from.set(c.x, c.y + 0.6, c.z); _to.set(out.x, c.y + 0.6, out.z); _rr.reset();
      world.raycastClosest(_from, _to, { collisionFilterMask: G.STATIC | G.PROP, skipBackfaces: true }, _rr);
      if (!_rr.hasHit) return out;
    }
    return out.set(this.pos.x, this.pos.y + this.lay.top - this.def.cm + 0.3, this.pos.z);
  }
  // model-space point → world
  toWorld(p, out) {
    out.set(p.x, p.y - this.def.cm, p.z).applyQuaternion(this.root.quaternion).add(this.root.position);
    return out;
  }
  placeOccupants() {
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]; if (!s) continue;
      const [sx, sy, sz] = this.lay.seats[i], h = s.hum.h;
      // seat point in model space, leaned (bikes lean about the ground line), then into the world
      _v3.set(sx, sy - HIPS_Y * h, sz);
      _q3.copy(this.root.quaternion);
      if (this.def.bike) { _v3.applyQuaternion(this.lean.quaternion); _q3.multiply(this.lean.quaternion); }
      _v3.y -= this.def.cm; _v3.applyQuaternion(this.root.quaternion).add(this.root.position);
      s.hum.pos.copy(_v3);
      s.hum.mountQuat = s.hum.mountQuat || new THREE.Quaternion();
      s.hum.mountQuat.copy(_q3);
      s.hum.facing = this.heading;
      s.hum.anim.setSteer(i === 0 ? this.steerAngle / this.def.steer : 0);
    }
  }

  // --------------------------- PHYSICS STEP ---------------------------
  step(dt) {
    const b = this.body, d = this.def, ctl = this.ctl;
    if (b.sleepState === PHYS.Body.SLEEPING) return;
    if (this.sunk) return;
    const q = b.quaternion;
    q.vmult(L_UP, _up); q.vmult(L_FW, _fw); q.vmult(L_RT, _rt);
    const v = b.velocity, w = b.angularVelocity;
    const vf = v.dot(_fw);
    const live = !this.wrecked && this.driver && (this.driver.hum.alive || this.driver.owner === game.player);
    // steering: less lock at speed
    const maxSteer = d.steer / (1 + Math.abs(vf) / 17);
    const tgt = live ? clamp(ctl.steer, -1, 1) * maxSteer : this.steerAngle * 0.9;
    const rate = (Math.sign(tgt) !== Math.sign(this.steerAngle) || Math.abs(tgt) < Math.abs(this.steerAngle) ? 4.5 : 2.6) * dt;
    this.steerAngle += clamp(tgt - this.steerAngle, -rate, rate);
    const s = this.steerAngle, cs = Math.cos(s), sn = Math.sin(s);
    // engine (falls away toward top speed), brakes, handbrake
    let drive = 0;
    const thr = live ? clamp(ctl.throttle, -1, 1) : 0;
    if (thr > 0) drive = d.engine * thr * clamp(1 - (Math.max(0, vf) / d.top) ** 2, 0, 1);
    else if (thr < 0) drive = d.engine * 0.6 * thr * clamp(1 - (Math.max(0, -vf) / d.reverse) ** 2, 0, 1);
    let brake = live ? clamp(ctl.brake, 0, 1) * d.brake : (this.wrecked ? d.brake * 0.3 : d.brake * 0.08);
    const hb = live && ctl.handbrake;
    if (Math.abs(thr) < 0.05 && Math.abs(vf) < 0.6) brake = Math.max(brake, d.brake * 0.5);   // hold still
    this.hbBlend = clamp(this.hbBlend + (hb ? dt * 8 : -dt * 2.2), 0, 1);
    const qm = d.mass / 4;
    let grounded = 0;
    for (const wh of this.wheels) {
      q.vmult(wh.anchor, _rel);
      _from.set(b.position.x + _rel.x, b.position.y + _rel.y, b.position.z + _rel.z);
      const len = d.rest + wh.r;
      _to.set(_from.x - _up.x * len, _from.y - _up.y * len, _from.z - _up.z * len);
      _rr.reset();
      world.raycastClosest(_from, _to, RAY_VEHICLE, _rr);
      if (!_rr.hasHit) { wh.contact = false; wh.dist = Math.min(len, wh.dist + dt * 3); wh.load = 0; wh.slip = 0; continue; }
      wh.contact = true; grounded++;
      wh.dist = _rr.distance;
      const comp = len - _rr.distance;
      const hp = _rr.hitPointWorld, n = _rr.hitNormalWorld;
      const rx = hp.x - b.position.x, ry = hp.y - b.position.y, rz = hp.z - b.position.z;
      // velocity of the contact patch
      _vp.set(w.y * rz - w.z * ry + v.x, w.z * rx - w.x * rz + v.y, w.x * ry - w.y * rx + v.z);
      const vUp = _vp.dot(_up);
      let Fs = this.k * comp - this.c * vUp;
      if (comp > d.rest * 0.92) Fs += this.k * 6 * (comp - d.rest * 0.92);      // bump stop
      Fs = Math.max(0, Fs);
      wh.load = Fs;
      b.applyForce(_f.set(_up.x * Fs, _up.y * Fs, _up.z * Fs), _rel);
      // tyre frame (front wheels steer), flattened onto the ground
      if (wh.front) { _wf.set(_fw.x * cs + _rt.x * sn, _fw.y * cs + _rt.y * sn, _fw.z * cs + _rt.z * sn); _wr.set(_rt.x * cs - _fw.x * sn, _rt.y * cs - _fw.y * sn, _rt.z * cs - _fw.z * sn); }
      else { _wf.copy(_fw); _wr.copy(_rt); }
      let dn = _wf.dot(n); _wf.x -= n.x * dn; _wf.y -= n.y * dn; _wf.z -= n.z * dn; _wf.normalize();
      dn = _wr.dot(n); _wr.x -= n.x * dn; _wr.y -= n.y * dn; _wr.z -= n.z * dn; _wr.normalize();
      const vLong = _vp.dot(_wf), vLat = _vp.dot(_wr);
      let Flat = -vLat * qm / dt * VEH.LAT_GRIP;
      let Flong = -vLong * VEH.ROLLING;
      const drivenHere = d.drive === 'awd' || (d.drive === 'fwd' ? wh.front : wh.rear);
      if (drivenHere) Flong += drive / this.driven;
      const bk = brake * (wh.front ? 0.3 : 0.2) + (hb && wh.rear ? d.brake * 0.35 : 0);
      if (bk > 0) Flong -= Math.sign(vLong) * Math.min(bk, Math.abs(vLong) * qm / dt);
      const mu = wh.rear ? lerp(d.grip, d.hbGrip, this.hbBlend) : d.grip;
      const maxF = mu * Fs, tot = Math.hypot(Flat, Flong);
      wh.slip = 0;
      if (tot > maxF && tot > 1e-3) { const k = maxF / tot; Flat *= k; Flong *= k; wh.slip = clamp((tot - maxF) / (maxF + 1), 0, 1); }
      _f.set(_wf.x * Flong + _wr.x * Flat, _wf.y * Flong + _wr.y * Flat, _wf.z * Flong + _wr.z * Flat);
      // apply partway up toward the centre of mass to limit body roll
      const dUp = rx * _up.x + ry * _up.y + rz * _up.z, lift = dUp * (1 - (d.bike ? 0.12 : VEH.ROLL_ARM));
      _app.set(rx - _up.x * lift, ry - _up.y * lift, rz - _up.z * lift);
      b.applyForce(_f, _app);
    }
    this.grounded = grounded;
    // aerodynamic drag
    const sp = Math.hypot(v.x, v.y, v.z);
    if (sp > 0.1) b.applyForce(_f.set(-v.x * sp * this.drag, -v.y * sp * this.drag, -v.z * sp * this.drag), _rel.set(0, 0, 0));
    // keep upright: strong for bikes (the lean is only visual), a gentle assist for cars
    const k = (d.bike ? 26 : VEH.STABILITY) * d.mass, damp = (d.bike ? 2 : 0.6) * d.mass;
    if (grounded > 0 || d.bike) {
      // torque = k * (up × worldUp) projected on the roll (forward) axis, minus roll-rate damping
      const cx = -_up.z, cz = _up.x;                     // up × (0,1,0) = (-up.z, 0, up.x)
      const rollErr = cx * _fw.x + cz * _fw.z, rollRate = w.dot(_fw);
      const tr = rollErr * k - rollRate * damp;
      b.torque.x += _fw.x * tr; b.torque.y += _fw.y * tr; b.torque.z += _fw.z * tr;
      if (d.bike) { const pitchErr = cx * _rt.x + cz * _rt.z, pr = w.dot(_rt); const tp = (pitchErr * k * 0.25 - pr * damp * 0.3) * (grounded ? 0.3 : 1); b.torque.x += _rt.x * tp; b.torque.y += _rt.y * tp; b.torque.z += _rt.z * tp; }
    }
  }

  // ---------------------------- FRAME UPDATE --------------------------
  update(dt) {
    const b = this.body, d = this.def;
    this.root.position.copy(b.interpolatedPosition); this.root.quaternion.copy(b.interpolatedQuaternion);
    const v = b.velocity;
    b.quaternion.vmult(L_FW, _fw);
    this.speed = v.x * _fw.x + v.y * _fw.y + v.z * _fw.z;
    // bike lean into turns
    if (d.bike) {
      const lean = clamp(-this.steerAngle * Math.min(1, Math.abs(this.speed) / 12) * 1.6, -0.6, 0.6);
      this.lean.rotation.z = lerp(this.lean.rotation.z, lean, Math.min(1, dt * 6));
    }
    // wheels: suspension travel, spin, steering
    for (const w of this.visWheels) {
      w.pivot.position.y = Math.max(w.r * 0.6, w.hpY - (w.dist - w.r));
      w.spin += this.speed / w.r * dt;
      w.mesh.rotation.x = w.spin;
      w.pivot.rotation.y = w.front ? -this.steerAngle : 0;
      if (d.bike) w.pivot.rotation.z = this.lean.rotation.z;
    }
    // lights
    const braking = !this.wrecked && this.driver && (this.ctl.brake > 0.1 || (this.ctl.throttle < -0.1 && this.speed > 0.5));
    if (this.wrecked) this.tailMat.color.setHex(0x1a0a0a);
    else this.tailMat.color.setRGB(braking ? 4.5 : 0.9 + env.night * 0.9, braking ? 0.25 : 0.05, braking ? 0.2 : 0.04);
    if (this.redMat) {
      const on = this.sirenOn && !this.wrecked, ph = Math.floor(game.time * 7) % 4;
      if (on && ph < 2) this.redMat.color.setRGB(7, 0.4, 0.3); else this.redMat.color.setHex(0x4a1010);
      if (on && ph >= 2) this.blueMat.color.setRGB(0.4, 1.2, 8); else this.blueMat.color.setHex(0x101a4a);
    }
    this.beams.visible = env.night > 0.15 && !this.wrecked && !!this.driver;
    const camD = this.pos.distanceTo(camera.position);
    const sh = camD < VEH.SHADOW_DIST;
    if (this.paintMesh && this.paintMesh.castShadow !== sh) { this.paintMesh.castShadow = sh; if (this.detailMesh) this.detailMesh.castShadow = sh; for (const w of this.visWheels) w.mesh.castShadow = sh; }
    this.placeOccupants();
    if (this.seats[0]) this.lastUsed = game.time;
    // damage effects
    this.fxT -= dt;
    const frac = this.health / this.maxHealth;
    if (!this.wrecked && this.fxT <= 0 && camD < 150) {
      const e = this.lay.engine; _v3b.set(e[0], e[1], e[2]); this.toWorld(_v3b, _v3);
      if (this.burning) { burst('fire', _v3, null, 2); burst('smoke', _v3, null, 1); this.fxT = 0.05; }
      else if (frac < VEH.SMOKE_AT) { burst('smoke', _v3, null, 1); this.fxT = frac < VEH.SMOKE_AT * 0.5 ? 0.07 : 0.16; }
    }
    if (this.wrecked) { this.wreckT += dt; if (this.fxT <= 0 && this.wreckT < 20 && camD < 150) { this.toWorld(_v3b.set(0, this.lay.beltline, 0), _v3); burst('smoke', _v3, null, 1); this.fxT = 0.12; } }
    if (this.burning && !this.wrecked) { this.health -= this.maxHealth * VEH.BURN_RATE * dt; if (this.health <= 0) this.explode(this.lastHitBy); }
    // upside down → catches fire
    b.quaternion.vmult(L_UP, _up);
    if (!this.wrecked && _up.y < 0.3 && Math.abs(this.speed) < 2) { if ((this.flipT += dt) > VEH.FLIP_TIME && !this.burning) { this.burning = true; this.health = Math.min(this.health, this.maxHealth * VEH.FIRE_AT); } }
    else this.flipT = 0;
    // into the sea
    if (!this.sunk && b.position.y < CITY.WATER_Y - 0.4) {
      this.sunk = true; this.health = 0; burst('dust', this.pos, null, 6);
      bus.emit('vehicleSunk', this);
      for (let i = 0; i < this.seats.length; i++) { const s = this.seats[i]; if (s && s.owner === game.player) { const p = this.exitPoint(i); this.clearOccupant(i); s.owner.leaveVehicle(this, p.x, p.z, 'sunk'); } }
    }
    if (!this.wrecked && Math.abs(this.speed) > VEH.RUNOVER_MIN) this.hitPeople();
  }

  // People in the way: dodge if they can, otherwise get hit. Hard hits throw the
  // person as a ragdoll (they get back up if they survive); the Jolt bodies then
  // tumble over the bonnet or under the wheels.
  hitPeople() {
    const b = this.body, v = b.velocity, sp = Math.hypot(v.x, v.z);
    const q = this.root.quaternion, inv = _q3.copy(q).invert();
    const dHum = this.driverHum;
    for (const a of actors) {
      if (!a.alive || !a.active || a.mountQuat) continue;
      if (a.ragdoll && !a.ragdoll.recover) continue;
      const dx = a.pos.x - this.pos.x, dz = a.pos.z - this.pos.z;
      if (dx * dx + dz * dz > (this.halfL + 12) ** 2) continue;
      _v3.set(dx, a.pos.y + 0.9 - this.pos.y, dz).applyQuaternion(inv);
      const along = _v3.z * Math.sign(this.speed), side = Math.abs(_v3.x);
      // about to be hit: jump aside
      if (sp > VEH.DODGE_SPEED && along > this.halfL && along < this.halfL + 10 && side < this.halfW + 1.2 && !a.ragdoll && a.controller && a.controller.dodge) a.controller.dodge(this);
      if (side < this.halfW + 0.3 && Math.abs(_v3.z) < this.halfL + 0.3 && Math.abs(_v3.y) < 1.4) {
        if (a._runT && game.time - a._runT < 0.6) continue;
        if (a.ragdoll) {   // lying in the road (or riding the bonnet): only a real difference in speed hurts
          const hv = a.ragdoll.parts.hips.body.velocity;
          if (Math.hypot(v.x - hv.x, v.z - hv.z) < VEH.KNOCKDOWN_SPEED) continue;
        }
        a._runT = game.time;
        const dir = new THREE.Vector3(v.x, 0, v.z).normalize();
        const down = !!a.ragdoll;                       // already lying there: run over
        const dmg = (sp - VEH.RUNOVER_MIN) * VEH.RUNOVER_DAMAGE * (down ? 0.6 : 1);
        dir.y = down ? 0.1 : 0.35; dir.normalize();
        const k = VEH.HIT_CARRY, lift = Math.min(6, 1 + sp * 0.22);
        const info = { dir, force: 2 + sp * 0.75, by: dHum, from: this.pos.clone(), vehicle: this, point: a.chest(new THREE.Vector3()),
          vel: new THREE.Vector3(v.x * k, Math.max(0, v.y) + lift, v.z * k) };
        a.damage(dmg, info);
        sfx('thud', a.pos);
        if (a.alive && !down) {
          if (sp > VEH.KNOCKDOWN_SPEED) a.knockDown(info);
          else { // knocked aside
            const sx = Math.sign(_v3.x) || 1; _v3b.set(sx * (this.halfW + 0.5), 0, 0).applyQuaternion(q);
            a.pos.x += _v3b.x * 0.5; a.pos.z += _v3b.z * 0.5;
          }
        }
        if (!down) { this.damage(1.5, {}); bus.emit('pedestrianHit', { v: this, hum: a, speed: sp, by: dHum }); }
      }
    }
  }

  // ----------------------------- DAMAGE -------------------------------
  damage(amount, info = {}) {
    if (this.wrecked || amount <= 0) return;
    this.health -= amount;
    if (info.by) this.lastHitBy = info.by;
    if (this.health <= 0) { this.health = 0; this.explode(this.lastHitBy); return; }
    if (!this.burning && this.health < this.maxHealth * VEH.FIRE_AT) this.burning = true;
    bus.emit('vehicleHit', { v: this, by: info.by, amount });
  }
  // Bullet (from weapons.js fireRay).
  shot(dmg, info) {
    this.damage(dmg * VEH.BULLET_SCALE, info);
    sfx('thud', info.point);
    // shots through the door can still find the people inside
    if (Math.random() < 0.12) for (const s of this.seats) if (s && s.hum.alive) { s.hum.damage(dmg * 0.4, { ...info, from: info.by ? info.by.pos.clone() : null }); break; }
  }
  // Ray against the lower body (glass lets bullets through to the people inside).
  rayTest(o, dir, maxDist) {
    if (this.sunk) return null;
    const dx = o.x - this.pos.x, dz = o.z - this.pos.z;
    if (dx * dx + dz * dz > (maxDist + this.halfL + 2) ** 2) return null;
    const inv = _q3.copy(this.root.quaternion).invert();
    _v3.set(dx, o.y - this.pos.y, dz).applyQuaternion(inv);                   // origin, body space
    _v3b.copy(dir).applyQuaternion(inv);
    const cm = this.def.cm, lo = [-this.halfW + 0.05, 0.3 - cm, -this.halfL + 0.05], hi = [this.halfW - 0.05, (this.wrecked ? this.lay.top : this.lay.beltline) - cm, this.halfL - 0.05];
    let t0 = 0, t1 = maxDist;
    const O = [_v3.x, _v3.y, _v3.z], D = [_v3b.x, _v3b.y, _v3b.z];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(D[k]) < 1e-8) { if (O[k] < lo[k] || O[k] > hi[k]) return null; continue; }
      let a = (lo[k] - O[k]) / D[k], c = (hi[k] - O[k]) / D[k];
      if (a > c) { const t = a; a = c; c = t; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      if (t0 > t1) return null;
    }
    return t0 > 0 ? t0 : null;
  }
  // Jolt contact (see physics.js): e.body is the other body, e.impactVelocity the closing speed.
  onCollide(e) {
    if (this.wrecked) return;
    // people (the player's capsule, ragdolls) are handled by hitPeople(), not as crashes
    if (e.body && (e.body.collisionFilterGroup & (G.PLAYER | G.DEBRIS))) return;
    const iv = e.impactVelocity;
    if (iv < VEH.IMPACT_MIN || game.time - this.lastCrash < 0.25) return;
    this.lastCrash = game.time;
    const other = e.body && e.body.vehicle;
    const dmg = (iv - VEH.IMPACT_MIN) * VEH.IMPACT_DAMAGE * (other ? 0.8 : 1) * (this.def.model === 'truck' ? 0.6 : 1);
    this.damage(dmg, { by: other ? other.driverHum : null, crash: true });
    _v3.set(e.point.x, e.point.y, e.point.z);
    sfx('crash', _v3, { power: iv / 14 });
    burst('spark', _v3, null, Math.min(14, Math.round(iv)));
    if (iv > 9) bus.emit('vehicleCrash', { v: this, other, speed: iv });
    // people inside feel it; motorbike riders get thrown
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]; if (!s) continue;
      if (this.def.bike && iv > VEH.BIKE_THROW) { const p = this.exitPoint(i); this.clearOccupant(i); s.owner.leaveVehicle?.(this, p.x, p.z, 'thrown', this.body.velocity); s.hum.damage((iv - 8) * 3.5, { dir: new THREE.Vector3(this.body.velocity.x, 3, this.body.velocity.z).normalize(), force: iv * 0.6, vehicleCrash: true }); continue; }
      if (iv > VEH.OCCUPANT_IMPACT) s.hum.damage((iv - VEH.OCCUPANT_IMPACT) * 2.2, { dir: new THREE.Vector3(0, 1, 0), force: 0, vehicleCrash: true });
      if (s.owner === game.player) game.shake = Math.max(game.shake, clamp(iv / 25, 0.1, 0.8));
    }
  }
  // Explosions (grenades, other vehicles).
  blast(e) {
    if (e.src === this || this.sunk) return;
    const dx = this.pos.x - e.pos.x, dy = this.pos.y - e.pos.y, dz = this.pos.z - e.pos.z, d = Math.hypot(dx, dy, dz);
    const R = (e.radius || 7) * 1.25; if (d > R) return;
    const k = 1 - d / R;
    const m = this.def.mass;
    this.body.wakeUp();
    this.body.applyImpulse(new PHYS.Vec3(dx / (d || 1) * m * 6 * k, m * 5 * k, dz / (d || 1) * m * 6 * k), new PHYS.Vec3(rand(-0.4, 0.4), -0.2, rand(-1, 1)));
    this.damage((e.damage || 150) * k * 1.3, { by: e.by });
  }
  explode(by) {
    if (this.wrecked) return;
    this.wrecked = true; this.burning = false; this.health = 0; this.sirenOn = false;
    this.blob.visible = false;
    if (this.paintMesh) this.paintMesh.material = MAT.charred;
    if (this.detailMesh) this.detailMesh.material = MAT.charred;
    if (this.glassMesh) this.glassMesh.visible = false;
    this.ejectAll('explode');
    const c = this.toWorld(_v3b.set(0, this.lay.beltline * 0.7, 0), new THREE.Vector3());
    this.body.wakeUp();
    const m = this.def.mass;
    this.body.applyImpulse(new PHYS.Vec3(rand(-1, 1) * m * 1.5, m * 6.5, rand(-1, 1) * m * 1.5), new PHYS.Vec3(rand(-0.6, 0.6), 0, rand(-1.2, 1.2)));
    this._exploding = true;
    explode(c, VEH.EXPLOSION_RADIUS, VEH.EXPLOSION_DAMAGE, by || null);
    this._exploding = false;
    bus.emit('vehicleDestroyed', { v: this, by });
  }
  dispose() {
    this.ejectAll('despawn');
    world.removeBody(this.body);
    scene.remove(this.root);
    this.tailMat.dispose(); if (this.redMat) { this.redMat.dispose(); this.blueMat.dispose(); }
    shootables.delete(this);
    const i = vehicles.indexOf(this); if (i >= 0) vehicles.splice(i, 1);
  }
}

/* =====================================================================
   REGISTRY & SYSTEM UPDATE
   ===================================================================== */
export function spawnVehicle(type, x, z, heading, opts) { return new Vehicle(type, x, z, heading, opts); }
export function removeVehicle(v) { v.dispose(); }

world.addEventListener('preStep', () => { const dt = world.dt || 1 / 60; for (const v of vehicles) v.step(dt); });
bus.on('explosion', e => { for (const v of [...vehicles]) if (!v._exploding) v.blast(e); });

// Nearest vehicle you could get into from `pos` (a door within reach).
export function findEnterable(pos, maxD = VEH.ENTER_DIST) {
  let best = null, bd = maxD;
  for (const v of vehicles) {
    if (!v.usable) continue;
    if (Math.hypot(v.pos.x - pos.x, v.pos.z - pos.z) > maxD + v.halfL + 1 || Math.abs(v.pos.y - pos.y) > 3) continue;
    // distance to the vehicle's footprint
    const inv = _q3.copy(v.root.quaternion).invert();
    _v3.set(pos.x - v.pos.x, 0, pos.z - v.pos.z).applyQuaternion(inv);
    const ex = Math.max(0, Math.abs(_v3.x) - v.halfW), ez = Math.max(0, Math.abs(_v3.z) - v.halfL), fd = Math.hypot(ex, ez);
    if (fd < bd) { bd = fd; best = v; }
  }
  return best;
}

// Player controls → vehicle controls (arcade: brake, then reverse).
export function playerDrive(v, inp) {
  const c = v.ctl, y = inp.y, sp = v.speed;
  c.throttle = 0; c.brake = 0;
  if (y > 0.1) { if (sp < -1) c.brake = y; else c.throttle = y; }
  else if (y < -0.1) { if (sp > 1) c.brake = -y; else c.throttle = y; }
  c.steer = inp.x; c.handbrake = !!inp.handbrake; c.horn = !!inp.horn;
}

// Skid marks: dark strips laid where a sliding tyre touches the road (ring buffer).
const SKID = { CAP: 700, WIDTH: 0.26, SLIP: 0.32, MIN_SPEED: 3 };
const skidMarks = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0x08080a, transparent: true, opacity: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -4 }), SKID.CAP);
skidMarks.count = 0; skidMarks.frustumCulled = false; skidMarks.userData.noAO = true; scene.add(skidMarks);
let skidHead = 0, skidTotal = 0;
const _sk = new THREE.Vector3(), _skm = new THREE.Matrix4(), _skq = new THREE.Quaternion(), _sks = new THREE.Vector3(), _skUp = new THREE.Vector3(0, 1, 0);
function layMarks(v) {
  for (const w of v.wheels) {
    const sliding = w.contact && (w.slip > SKID.SLIP || (w.rear && v.ctl.handbrake && Math.abs(v.speed) > 4)) && Math.abs(v.speed) > SKID.MIN_SPEED;
    if (!sliding) { w.mark = null; continue; }
    v.toWorld(_sk.set(w.x, 0, w.z), _sk); _sk.y = groundHeight(_sk.x, _sk.z) + 0.02;
    if (!w.mark) { w.mark = _sk.clone(); continue; }
    const dx = _sk.x - w.mark.x, dz = _sk.z - w.mark.z, len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    if (len < 3) {
      _skq.setFromAxisAngle(_skUp, Math.atan2(dx, dz)); _sks.set(SKID.WIDTH, 1, len + 0.05);
      _skm.compose(_sk.clone().add(w.mark).multiplyScalar(0.5), _skq, _sks);
      skidMarks.setMatrixAt(skidHead, _skm); skidHead = (skidHead + 1) % SKID.CAP; skidTotal++;
      skidMarks.count = Math.min(SKID.CAP, skidTotal); skidMarks.instanceMatrix.needsUpdate = true;
    }
    w.mark.copy(_sk);
  }
}

// Headlights for whatever you're driving (one real light; other cars just glow).
const headlight = new THREE.SpotLight(0xfff1d0, 0, 70, 0.55, 0.45, 1.4);
headlight.castShadow = false; scene.add(headlight, headlight.target);
function updateHeadlight(v) {
  BEAM_MAT.opacity = 0.09 * env.night;
  const on = v && !v.wrecked && env.night > 0.05;
  headlight.intensity = on ? 90 * env.night : 0;
  if (!on) return;
  v.toWorld(_v3b.set(0, v.lay.beltline * 0.8, v.halfL - 0.2), headlight.position);
  v.toWorld(_v3b.set(0, -1.5, v.halfL + 18), headlight.target.position);
}

// Engine note for the player's vehicle and the nearest siren; called once a frame.
export function updateVehicles(dt) {
  for (let i = vehicles.length - 1; i >= 0; i--) { const v = vehicles[i]; v.update(dt); if (!v.wrecked && v.body.sleepState !== PHYS.Body.SLEEPING) layMarks(v); }
  const P = game.player, pv = P && P.vehicle;
  updateHeadlight(pv);
  if (pv && !pv.wrecked) {
    const d = pv.def, r = Math.abs(pv.speed) / d.top, gears = d.model === 'truck' ? 4 : 5;
    const g = Math.min(gears - 1, Math.floor(r * gears * 0.999));
    let rpm = g === 0 ? 0.2 + r * gears * 0.75 : 0.35 + (r * gears - g) * 0.6;
    rpm = clamp(Math.max(rpm, Math.abs(pv.ctl.throttle) * (pv.grounded ? 0.25 : 0.95)), 0.12, 1);
    let skid = 0; for (const w of pv.wheels) if (w.contact) skid = Math.max(skid, w.slip);
    skid = clamp(skid * 2.2 * Math.min(1, Math.abs(pv.speed) / 5 + Math.abs(pv.ctl.throttle) * 0.5), 0, 1);
    carSound(true, pv.type === 'police' ? 'police' : d.model, rpm, Math.abs(pv.ctl.throttle), skid, pv.ctl.horn);
    if (skid > 0.35 && Math.random() < 0.45) for (const w of pv.wheels) if (w.contact && w.rear && w.slip > 0.2) { pv.toWorld(_v3b.set(w.x, 0.15, w.z), _v3); burst('smoke', _v3, null, 1); }
  } else carSound(false, 'sedan', 0, 0, 0, false);
  // siren: the closest police car with its lights on
  let sv = null, sd = Infinity;
  for (const v of vehicles) if (v.sirenOn && !v.wrecked) { const d = v.pos.distanceToSquared(camera.position); if (d < sd) { sd = d; sv = v; } }
  sirenSound(sv ? sv.pos : null, sv ? sv.wail : false);
}
