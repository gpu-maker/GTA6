// characters.js — humanoids built from primitives skinned to a THREE.Skeleton:
// varied looks, animation clips, an Animator that blends full-body clips and
// procedural upper-body layers (aim, recoil, punch, throw, flinch), and a
// Jolt Physics ragdoll used for deaths and for being knocked down by cars.
import * as THREE from 'three';
import * as PHYS from './physics.js';
import { buildBody as buildRealBody, HI_MATS } from './humanbody.js';
import { G, M4, clamp, lerp, smoothstep, pick, world, PMAT, scene, camera } from './engine.js';

// ----------------------------- TUNABLES ------------------------------
export const CHAR = {
  RAGDOLL_SETTLE: 6,       // seconds of simulation before a ragdoll freezes in place
  MAX_RAGDOLLS: 6,         // simultaneous simulated ragdolls (oldest freeze first)
  KNOCKDOWN_MIN: 1.4,      // knocked down (alive): at least this long on the ground...
  KNOCKDOWN_MAX: 4.5,      // ...and at most this long before getting back up
  GETUP_STILL: 0.9,        // the body must have slowed below this (m/s) to get up
  GETUP_TIME: 0.6,         // seconds spent crouched, getting to your feet
  AIM_BLEND: 10,           // how fast the aim pose blends in/out (1/s)
  SPECIAL_BLEND: 6,        // talk / cower / hands-up fade speed (1/s)
  LOD_DIST: 32,            // beyond this a character switches to its light mesh
  PUNCH: { out: 0.08, hold: 0.2, total: 0.4 },  // punch timing (s): reach full extension, hold, back to guard
};

// ------------------------------ SKELETON -----------------------------
export const HIPS_Y = 0.95;
export const BONE_DEFS = [ // name, parent, local offset (rest pose has no rotation)
  ['root', null, [0, 0, 0]], ['hips', 'root', [0, HIPS_Y, 0]], ['spine', 'hips', [0, 0.1, 0]], ['chest', 'spine', [0, 0.2, 0]],
  ['neck', 'chest', [0, 0.24, 0]], ['head', 'neck', [0, 0.07, 0]],
  ['upperArm_L', 'chest', [0.215, 0.17, 0]], ['foreArm_L', 'upperArm_L', [0, -0.28, 0]], ['hand_L', 'foreArm_L', [0, -0.25, 0]],
  ['fingers_L', 'hand_L', [0.01, -0.085, 0]], ['thumb_L', 'hand_L', [0.004, -0.025, 0.035]],
  ['upperArm_R', 'chest', [-0.215, 0.17, 0]], ['foreArm_R', 'upperArm_R', [0, -0.28, 0]], ['hand_R', 'foreArm_R', [0, -0.25, 0]],
  ['fingers_R', 'hand_R', [-0.01, -0.085, 0]], ['thumb_R', 'hand_R', [-0.004, -0.025, 0.035]],
  ['upperLeg_L', 'hips', [0.095, -0.04, 0]], ['lowerLeg_L', 'upperLeg_L', [0, -0.42, 0]], ['foot_L', 'lowerLeg_L', [0, -0.41, 0]],
  ['upperLeg_R', 'hips', [-0.095, -0.04, 0]], ['lowerLeg_R', 'upperLeg_R', [0, -0.42, 0]], ['foot_R', 'lowerLeg_R', [0, -0.41, 0]],
];
const BONE_INDEX = Object.fromEntries(BONE_DEFS.map((b, i) => [b[0], i]));
const ANIM_BONES = BONE_DEFS.slice(1).map(b => b[0]);

// ------------------------------- LOOKS -------------------------------
const SKINS = [0xf6d7bf, 0xeec1a0, 0xe0ac86, 0xc68a5f, 0xa86b45, 0x8d5a3b, 0x6b4128, 0x4e2f1d];
const HAIRS = [0x1d1410, 0x2e1d12, 0x4a2f1b, 0x6b4423, 0xa8742e, 0xd8b56a, 0x8a8a8a, 0xe6e1d6, 0x7a2d1c];
const TOPS = [0xe63946, 0x2a9d8f, 0xf4a261, 0x264653, 0xe9c46a, 0x8338ec, 0xff6b4a, 0x3a86ff, 0xf5f5f5, 0x2b2b2b, 0x6a994e, 0xf15bb5, 0x9b5de5, 0x00bbf9, 0xfee440, 0xb5838d];
const BOTTOMS = [0x24324f, 0x1f2937, 0x5c4b3b, 0x7b8b97, 0x3d405b, 0xc2b280, 0x222222, 0x6b2737, 0x2f4f4f, 0x8d99ae];
const SHOES = [0xf2f2f2, 0x222222, 0x8b5a2b, 0xd62828, 0x3a86ff, 0x6c757d];

const EYES = [0x3b2a1e, 0x2a1a10, 0x4f7cac, 0x5b7f4a, 0x6b4a2a];
export const PLAYER_LOOK = {
  skin: 0x8d5a3b, hair: 0x1d1410, hairStyle: 'short', beard: false, eyes: 0x2a1a10,
  top: 0x14a39a, topStyle: 'jacket', inner: 0xf4f1e8,
  bottom: 0x24324f, bottomStyle: 'pants', shoes: 0xf2f2f2, sole: 0xff6b4a,
  build: 1.05, height: 1.0,
};
// Random civilian: skin tone, hair, eyes, clothes, height and build all vary.
export function randomLook(rng = Math.random) {
  const fem = rng() < 0.5;
  return {
    fem, skin: pick(rng, SKINS), hair: pick(rng, HAIRS), eyes: pick(rng, EYES),
    hairStyle: fem ? pick(rng, ['long', 'long', 'bun', 'ponytail', 'short', 'afro', 'cap']) : pick(rng, ['short', 'short', 'buzz', 'bald', 'afro', 'cap']),
    beard: !fem && rng() < 0.25,
    top: pick(rng, TOPS), topStyle: pick(rng, ['tee', 'tee', 'long', 'jacket']), inner: pick(rng, TOPS), cap: pick(rng, TOPS),
    bottom: pick(rng, BOTTOMS), bottomStyle: fem ? pick(rng, ['pants', 'skirt', 'shorts', 'pants']) : pick(rng, ['pants', 'pants', 'shorts']),
    shoes: pick(rng, SHOES), sole: pick(rng, [0x2a2a2a, 0xdddddd, 0x8a5a3b]),
    build: fem ? 0.85 + rng() * 0.25 : 0.95 + rng() * 0.35,
    height: fem ? 0.9 + rng() * 0.1 : 0.95 + rng() * 0.12,
  };
}
export function policeLook(rng = Math.random) {
  return {
    fem: rng() < 0.25, skin: pick(rng, SKINS), hair: pick(rng, [0x1d1410, 0x2e1d12, 0x4a2f1b]), eyes: pick(rng, EYES),
    hairStyle: 'police', cap: 0x1b2440, beard: rng() < 0.2,
    top: 0x2b4170, topStyle: 'long', inner: 0x2b4170, bottom: 0x1b2440, bottomStyle: 'pants',
    shoes: 0x151515, sole: 0x151515, badge: true, holster: true, belt: 0x111111,
    build: 1.05 + rng() * 0.15, height: 0.98 + rng() * 0.08,
  };
}
export const CLERK_LOOK = {
  skin: 0xc68a5f, hair: 0x2e1d12, hairStyle: 'cap', cap: 0xffc145, beard: true, eyes: 0x3b2a1e,
  top: 0xff6b3d, topStyle: 'tee', inner: 0xff6b3d, bottom: 0x2e2e38, bottomStyle: 'pants',
  shoes: 0x222222, sole: 0x222222, build: 1.1, height: 1.0,
};

export const SHOPKEEPER_LOOK = {
  skin: 0xe0ac86, hair: 0x8a8a8a, hairStyle: 'short', beard: true, eyes: 0x4f7cac,
  top: 0x4b5320, topStyle: 'tee', inner: 0x4b5320, bottom: 0x3a3328, bottomStyle: 'pants',
  shoes: 0x5c3b22, sole: 0x2b1d12, build: 1.18, height: 1.03,
};

// ----------------------------- MESH BUILD ----------------------------
// Bodies are lathed profiles (torso, limbs, neck) and spheres (head, joints,
// shoes), smooth-shaded and coloured per vertex for clothing. Vertices near a
// joint are weighted between both bones, so elbows, knees, shoulders, hips and
// the spine bend smoothly instead of hinging. Each character gets a detailed
// mesh and a light one for distance, both driven by the same skeleton.
const CHAR_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0 });
const REST = {}; // model-space rest position of every bone joint
for (const [name, parent, off] of BONE_DEFS) { const p = parent ? REST[parent] : [0, 0, 0]; REST[name] = [p[0] + off[0], p[1] + off[1], p[2] + off[2]]; }
const _cc = new THREE.Color();
function lathe(profile, seg) { return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg); }
function sphere(r, w, h, ts = 0, tl = Math.PI) { return new THREE.SphereGeometry(r, w, h, 0, Math.PI * 2, ts, tl); }
// Insert tight rings at clothing edges so a colour change is crisp, not smeared.
function cuts(profile, ys) {
  const out = profile.slice();
  for (const y of ys) for (const yy of [y - 0.001, y + 0.001]) {
    for (let k = 0; k < out.length - 1; k++) {
      const [r0, y0] = out[k], [r1, y1] = out[k + 1];
      if (yy > y0 && yy < y1) { out.splice(k + 1, 0, [r0 + (r1 - r0) * (yy - y0) / (y1 - y0), yy]); break; }
    }
  }
  return out;
}

function buildBody(L, hi) {
  const bw = L.build, arm = 0.85 + 0.15 * bw, fem = !!L.fem;
  const n = (a, b) => hi ? a : b;
  const pos = [], nor = [], cols = [], si = [], sw = [];
  // o: { bone, color | colorFn(x,y,z), m, blends:[{bone, at, dir, len}] | weightFn(x,y,z) }
  const add = (geo, o) => {
    if (o.m) geo.applyMatrix4(o.m);
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.attributes.normal) g.computeVertexNormals();
    const P = g.attributes.position.array, N = g.attributes.normal.array;
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2];
      pos.push(x, y, z); nor.push(N[i], N[i + 1], N[i + 2]);
      _cc.set(o.colorFn ? o.colorFn(x, y, z) : o.color); cols.push(_cc.r, _cc.g, _cc.b);
      let inf;
      if (o.weightFn) inf = o.weightFn(x, y, z);
      else {
        inf = [[o.bone, 1]];
        if (o.blends) for (const b of o.blends) {
          const jy = REST[b.at][1], d = b.dir > 0 ? y - jy : jy - y;
          if (d < b.len) { const w = 0.5 * (1 - Math.max(0, d) / b.len); inf.push([b.bone, w]); inf[0][1] -= w; }
        }
      }
      for (let k = 0; k < 4; k++) { const e = inf[k]; si.push(e ? BONE_INDEX[e[0]] : 0); sw.push(e ? e[1] : 0); }
    }
    if (g !== geo) g.dispose();
    geo.dispose();
  };
  const skin = L.skin, top = L.top, bottom = L.bottom, hk = L.hair;
  const longSleeves = L.topStyle !== 'tee', shorts = L.bottomStyle === 'shorts', skirt = L.bottomStyle === 'skirt';
  const skinShade = new THREE.Color(skin).multiplyScalar(0.86).getHex();
  const lips = new THREE.Color(skin).lerp(new THREE.Color(0x9e3d45), 0.4).getHex();

  // --- torso: one lathed shell from crotch to collar, bending through hips → spine → chest
  const sx = bw * (fem ? 0.94 : 1), sz = 0.62 * (0.7 + 0.3 * bw);
  const prof = fem
    ? [[0, 0.83], [0.12, 0.84], [0.176, 0.89], [0.178, 0.95], [0.15, 0.986], [0.14, 1.024], [0.135, 1.08], [0.15, 1.2], [0.165, 1.3], [0.17, 1.37], [0.18, 1.42], [0.14, 1.47], [0.06, 1.5], [0, 1.505]]
    : [[0, 0.83], [0.12, 0.84], [0.165, 0.89], [0.17, 0.95], [0.158, 0.986], [0.154, 1.024], [0.15, 1.08], [0.162, 1.2], [0.18, 1.3], [0.186, 1.37], [0.192, 1.42], [0.15, 1.47], [0.065, 1.5], [0, 1.505]];
  const torsoColor = (x, y, z) => {
    if (y < 0.986) return bottom;
    if (y < 1.024) return L.belt ?? 0x2a2522;
    if (L.topStyle === 'jacket' && z > 0 && Math.abs(x) < 0.05 * bw && y < 1.45) return L.inner;
    return top;
  };
  const torsoW = (x, y) => {
    if (y < 0.98) return [['hips', 1]];
    if (y < 1.1) { const t = (y - 0.98) / 0.12; return [['hips', 1 - t], ['spine', t]]; }
    if (y < 1.24) { const t = (y - 1.1) / 0.14; return [['spine', 1 - t], ['chest', t]]; }
    if (y < 1.46) return [['chest', 1]];
    return [['chest', 0.6], ['neck', 0.4]];
  };
  add(lathe(cuts(prof, [0.986, 1.024]), n(16, 8)), { m: new THREE.Matrix4().makeScale(sx, 1, sz), colorFn: torsoColor, weightFn: torsoW });
  if (skirt) add(lathe([[0.252, 0.6], [0.25, 0.62], [0.2, 0.86], [0.152, 1.0]], n(14, 8)), { m: new THREE.Matrix4().makeScale(sx, 1, sz * 1.25), color: bottom, bone: 'hips' });
  if (L.badge && hi) add(new THREE.BoxGeometry(0.04, 0.05, 0.012), { m: M4(0.085 * bw, 1.37, 0.118 * (sz / 0.62)), color: 0xf2c94c, bone: 'chest' });
  if (L.holster) add(new THREE.BoxGeometry(0.05, 0.13, 0.07), { m: M4(-0.17 * bw, 0.95, 0.02), color: 0x111111, bone: 'hips' });

  // --- legs and shoes
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R', lx = s * 0.095, UL = 'upperLeg_' + side, LL = 'lowerLeg_' + side, FT = 'foot_' + side;
    add(lathe(cuts([[0.06 * bw, 0.48], [0.068 * bw, 0.58], [0.08 * bw, 0.75], [0.086 * bw, 0.86], [0.084 * bw, 0.96]], shorts ? [0.62] : []), n(10, 6)), {
      m: M4(lx, 0, 0), colorFn: (x, y) => skirt ? skin : (shorts && y < 0.62 ? skin : bottom), bone: UL,
      blends: [{ bone: 'hips', at: UL, dir: -1, len: 0.12 }, { bone: LL, at: LL, dir: 1, len: 0.06 }],
    });
    add(lathe(cuts([[0.041 * bw, 0.07], [0.045 * bw, 0.12], [0.06 * bw, 0.33], [0.064 * bw, 0.4], [0.06 * bw, 0.5]], shorts || skirt ? [0.13] : []), n(10, 6)), {
      m: M4(lx, 0, 0), colorFn: (x, y) => (shorts || skirt) ? (y < 0.13 ? 0xf2f2f2 : skin) : bottom, bone: LL,
      blends: [{ bone: UL, at: LL, dir: -1, len: 0.06 }, { bone: FT, at: FT, dir: 1, len: 0.04 }],
    });
    add(sphere(1, n(12, 6), n(8, 4)), { m: M4(lx, 0.05, 0.045, 0, 0, 0, 0.054, 0.05, 0.128), color: L.shoes, bone: FT, blends: [{ bone: LL, at: FT, dir: -1, len: 0.03 }] });
    add(new THREE.BoxGeometry(0.104, 0.022, 0.262), { m: M4(lx, 0.011, 0.045), color: L.sole, bone: FT });
  }

  // --- arms, shoulders and hands (fingers have their own bone so they can make a fist)
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R', ax = s * 0.225;
    const UA = 'upperArm_' + side, FA = 'foreArm_' + side, HD = 'hand_' + side, FG = 'fingers_' + side, TH = 'thumb_' + side;
    add(lathe(cuts([[0.044 * arm, 1.13], [0.048 * arm, 1.18], [0.055 * arm, 1.28], [0.058 * arm, 1.37], [0.05 * arm, 1.445]], longSleeves ? [] : [1.27]), n(10, 6)), {
      m: M4(ax, 0, 0), colorFn: (x, y) => longSleeves || y > 1.27 ? top : skin, bone: UA,
      blends: [{ bone: 'chest', at: UA, dir: -1, len: 0.1 }, { bone: FA, at: FA, dir: 1, len: 0.05 }],
    });
    add(sphere(0.054 * arm, n(10, 6), n(7, 4)), { m: M4(s * 0.212, 1.395, 0), color: top, weightFn: () => [[UA, 0.6], ['chest', 0.4]] });
    add(lathe(cuts([[0.032 * arm, 0.885], [0.035 * arm, 0.91], [0.045 * arm, 1.04], [0.047 * arm, 1.1], [0.045 * arm, 1.15]], longSleeves ? [0.92] : []), n(10, 6)), {
      m: M4(ax, 0, 0), colorFn: (x, y) => longSleeves && y > 0.92 ? top : skin, bone: FA,
      blends: [{ bone: UA, at: FA, dir: -1, len: 0.05 }, { bone: HD, at: HD, dir: 1, len: 0.03 }],
    });
    if (hi) {
      add(new THREE.BoxGeometry(0.03, 0.088, 0.074), { m: M4(ax, 0.846, 0.004), color: skin, bone: HD, blends: [{ bone: FA, at: HD, dir: -1, len: 0.02 }] });
      [[0.055, -0.027], [0.068, -0.009], [0.074, 0.009], [0.066, 0.027]].forEach(([len, fz]) =>
        add(new THREE.BoxGeometry(0.024, len, 0.0165), { m: M4(ax + s * 0.002, 0.803 - len / 2, fz), color: skin, bone: FG }));
      add(new THREE.BoxGeometry(0.022, 0.05, 0.021), { m: M4(ax - s * 0.004, 0.843, 0.046, 0.35), color: skin, bone: TH });
    } else {
      add(new THREE.BoxGeometry(0.034, 0.15, 0.075), { m: M4(ax, 0.82, 0.004), color: skin, bone: HD });
    }
  }

  // --- neck and head
  add(lathe([[0.052, 1.44], [0.048, 1.52], [0.05, 1.6]], n(10, 6)), {
    color: skin, weightFn: (x, y) => y < 1.5 ? [['chest', 0.5], ['neck', 0.5]] : y > 1.57 ? [['neck', 0.5], ['head', 0.5]] : [['neck', 1]],
  });
  add(sphere(0.115, n(16, 8), n(12, 6)), { m: M4(0, 1.685, 0, 0, 0, 0, 0.9, 1.05, 1.0), color: skin, bone: 'head' });
  add(sphere(0.088, n(12, 6), n(8, 4)), { m: M4(0, 1.618, 0.018, 0, 0, 0, 0.92, 0.75, 0.95), color: skin, bone: 'head' });
  if (hi) {
    for (const s of [1, -1]) {
      add(sphere(0.03, 6, 5), { m: M4(s * 0.103, 1.675, -0.005, 0, 0, 0, 0.35, 1, 0.65), color: skinShade, bone: 'head' });
      add(sphere(0.0165, 8, 6), { m: M4(s * 0.04, 1.693, 0.101, 0, 0, 0, 1, 0.8, 0.55), color: 0xf5f3ee, bone: 'head' });
      add(sphere(0.0095, 6, 5), { m: M4(s * 0.04, 1.693, 0.108, 0, 0, 0, 1, 1, 0.5), color: L.eyes ?? 0x3b2a1e, bone: 'head' });
      add(new THREE.BoxGeometry(0.034, 0.008, 0.012), { m: M4(s * 0.042, 1.722, 0.101, 0, 0, -s * 0.08), color: hk, bone: 'head' });
    }
    add(new THREE.BoxGeometry(0.022, 0.045, 0.026), { m: M4(0, 1.666, 0.112, -0.25), color: skinShade, bone: 'head' });
    add(new THREE.BoxGeometry(0.042, 0.009, 0.012), { m: M4(0, 1.624, 0.104), color: lips, bone: 'head' });
  }
  // --- hair, beard, hats
  const cap = (r, rot) => add(sphere(r, n(16, 8), n(8, 4), 0, 0.56 * Math.PI), { m: M4(0, 1.69, -0.006, rot, 0, 0, 0.93, 1.04, 1.02), color: hk, bone: 'head' });
  const hat = (k, peaked) => {
    if (peaked) {
      add(lathe([[0.118, 1.73], [0.125, 1.775], [0.13, 1.805], [0, 1.812]], n(14, 8)), { m: M4(0, 0, -0.005, 0, 0, 0, 0.95, 1, 1.02), color: k, bone: 'head' });
      add(new THREE.BoxGeometry(0.2, 0.012, 0.075), { m: M4(0, 1.732, 0.12, 0.25), color: 0x111111, bone: 'head' });
      if (hi) add(new THREE.BoxGeometry(0.03, 0.03, 0.01), { m: M4(0, 1.775, 0.124), color: 0xf2c94c, bone: 'head' });
    } else {
      add(sphere(0.127, n(14, 8), n(6, 3), 0, 0.5 * Math.PI), { m: M4(0, 1.705, -0.004, -0.12, 0, 0, 0.93, 0.8, 1.02), color: k, bone: 'head' });
      add(new THREE.BoxGeometry(0.17, 0.01, 0.09), { m: M4(0, 1.718, 0.125, 0.12), color: k, bone: 'head' });
    }
  };
  switch (L.hairStyle) {
    case 'short': cap(0.124, -0.55); break;
    case 'buzz': cap(0.118, -0.5); break;
    case 'long':
      cap(0.125, -0.5);
      add(sphere(1, n(12, 6), n(8, 4)), { m: M4(0, 1.57, -0.068, 0.12, 0, 0, 0.122, 0.19, 0.055), color: hk, bone: 'head' });
      break;
    case 'bun': cap(0.124, -0.5); add(sphere(0.048, n(8, 5), n(6, 4)), { m: M4(0, 1.79, -0.085), color: hk, bone: 'head' }); break;
    case 'ponytail': cap(0.124, -0.5); add(sphere(1, n(8, 5), n(6, 4)), { m: M4(0, 1.64, -0.135, 0.35, 0, 0, 0.035, 0.11, 0.035), color: hk, bone: 'head' }); break;
    case 'afro': add(new THREE.IcosahedronGeometry(0.15, hi ? 1 : 0), { m: M4(0, 1.725, -0.035, 0, 0, 0, 1, 0.88, 0.85), color: hk, bone: 'head' }); break;
    case 'cap': cap(0.122, -0.35); hat(L.cap ?? L.inner, false); break;
    case 'police': cap(0.122, -0.35); hat(L.cap ?? 0x1b2440, true); break;
    default: break; // bald
  }
  if (L.beard) {
    add(sphere(0.091, n(12, 6), n(8, 4), 0.5 * Math.PI, 0.5 * Math.PI), { m: M4(0, 1.632, 0.014, 0, 0, 0, 0.94, 0.95, 0.98), color: hk, bone: 'head' });
    if (hi) add(new THREE.BoxGeometry(0.05, 0.012, 0.012), { m: M4(0, 1.637, 0.108), color: hk, bone: 'head' });
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  return geo;
}

export function buildHumanoid(look) {
  const L = Object.assign({}, PLAYER_LOOK, look);
  const bones = BONE_DEFS.map(([name]) => { const b = new THREE.Bone(); b.name = name; return b; });
  BONE_DEFS.forEach(([, parent, off], i) => { bones[i].position.set(...off); if (parent) bones[BONE_INDEX[parent]].add(bones[i]); });
  bones[0].updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const sphereB = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.4);
  const mesh = new THREE.SkinnedMesh(buildRealBody(L, true, REST, BONE_INDEX), HI_MATS);
  mesh.add(bones[0]);
  mesh.bind(skeleton);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.boundingSphere = sphereB;
  // distant stand-in sharing the same skeleton
  const lo = new THREE.SkinnedMesh(buildBody(L, false), CHAR_MAT);
  lo.bind(skeleton, mesh.bindMatrix);
  lo.boundingSphere = sphereB;
  lo.visible = false;
  const group = new THREE.Group();
  group.add(mesh, lo);
  group.scale.setScalar(L.height);
  return { group, mesh, lo, bones: Object.fromEntries(bones.map(b => [b.name, b])) };
}

// ------------------------- ANIMATION CLIPS ---------------------------
// Each clip samples a pose function (phase 0..1 → bone Euler angles) into keyframe tracks.
// Walk and run share one normalised cycle so they stay in phase while blending.
const _eu = new THREE.Euler(), _qu = new THREE.Quaternion();
function makeClip(name, duration, samples, poseFn) {
  const times = [], qv = {}, hp = [];
  for (const b of ANIM_BONES) qv[b] = [];
  for (let k = 0; k <= samples; k++) {
    const ph = k / samples; times.push(ph * duration);
    const pose = poseFn(ph);
    for (const b of ANIM_BONES) {
      const r = pose[b] || [0, 0, 0];
      _qu.setFromEuler(_eu.set(r[0], r[1], r[2])); qv[b].push(_qu.x, _qu.y, _qu.z, _qu.w);
    }
    hp.push(0, pose.hipsY ?? HIPS_Y, 0);
  }
  const tracks = ANIM_BONES.map(b => new THREE.QuaternionKeyframeTrack(b + '.quaternion', times, qv[b]));
  tracks.push(new THREE.VectorKeyframeTrack('hips.position', times, hp));
  return new THREE.AnimationClip(name, duration, tracks);
}
const TAU = Math.PI * 2, HALF_PI = Math.PI / 2;
export const CLIPS = {
  idle: makeClip('idle', 3.2, 32, ph => {
    const b = Math.sin(ph * TAU), b2 = Math.sin(ph * TAU * 2);
    return {
      hipsY: HIPS_Y - 0.006 - 0.004 * b2, spine: [0.02, 0, 0], chest: [0.02 + 0.015 * b2, 0.02 * b, 0],
      head: [0.02, 0.12 * Math.sin(ph * TAU + 1), 0],
      upperArm_L: [0.04, 0, 0.11 + 0.015 * b2], upperArm_R: [0.04, 0, -0.11 - 0.015 * b2],
      foreArm_L: [-0.18, 0, 0], foreArm_R: [-0.18, 0, 0],
      upperLeg_L: [0, 0, 0.035], upperLeg_R: [0, 0, -0.035], foot_L: [0, 0, -0.035], foot_R: [0, 0, 0.035],
    };
  }),
  walk: makeClip('walk', 1, 24, ph => {
    const w = ph * TAU, s = Math.sin(w), c = Math.cos(w);
    const ulL = -0.5 * s, ulR = 0.5 * s, llL = 0.08 + 0.7 * Math.max(0, c), llR = 0.08 + 0.7 * Math.max(0, -c);
    return {
      hipsY: HIPS_Y + 0.005 - 0.035 * s * s, hips: [0, -0.1 * s, 0], spine: [0.04, 0.06 * s, 0], chest: [0.02, 0.07 * s, 0], head: [0, -0.05 * s, 0],
      upperLeg_L: [ulL, 0, 0.02], upperLeg_R: [ulR, 0, -0.02], lowerLeg_L: [llL, 0, 0], lowerLeg_R: [llR, 0, 0],
      foot_L: [-0.5 * (ulL + llL), 0, 0], foot_R: [-0.5 * (ulR + llR), 0, 0],
      upperArm_L: [0.38 * s, 0, 0.09], upperArm_R: [-0.38 * s, 0, -0.09],
      foreArm_L: [-0.25 - 0.25 * Math.max(0, -s), 0, 0], foreArm_R: [-0.25 - 0.25 * Math.max(0, s), 0, 0],
    };
  }),
  run: makeClip('run', 1, 24, ph => {
    const w = ph * TAU, s = Math.sin(w);
    const ulL = s > 0 ? -1.05 * s : -0.55 * s, ulR = s < 0 ? 1.05 * s : 0.55 * s;
    const llL = 0.25 + 1.35 * Math.max(0, Math.cos(w - 0.5)), llR = 0.25 + 1.35 * Math.max(0, Math.cos(w - 0.5 + Math.PI));
    return {
      hipsY: HIPS_Y - 0.06 + 0.045 * Math.abs(Math.cos(w)), hips: [0, -0.15 * s, 0],
      spine: [0.17 + 0.03 * Math.sin(2 * w), 0.08 * s, 0], chest: [0.05, 0.1 * s, 0], head: [-0.14, -0.08 * s, 0],
      upperLeg_L: [ulL, 0, 0.02], upperLeg_R: [ulR, 0, -0.02], lowerLeg_L: [llL, 0, 0], lowerLeg_R: [llR, 0, 0],
      foot_L: [-0.4 * (ulL + llL) + 0.2, 0, 0], foot_R: [-0.4 * (ulR + llR) + 0.2, 0, 0],
      upperArm_L: [0.95 * s, 0, 0.12], upperArm_R: [-0.95 * s, 0, -0.12],
      foreArm_L: [-1.35 - 0.25 * Math.max(0, -s), 0, 0], foreArm_R: [-1.35 - 0.25 * Math.max(0, s), 0, 0],
    };
  }),
  jump: makeClip('jump', 0.8, 16, ph => {
    const A = { hipsY: HIPS_Y, spine: [0.05, 0, 0], upperLeg_L: [-0.15, 0, 0.05], upperLeg_R: [0.1, 0, -0.05], lowerLeg_L: [0.2, 0, 0], lowerLeg_R: [0.15, 0, 0],
      foot_L: [0.3, 0, 0], foot_R: [0.3, 0, 0], upperArm_L: [-1.0, 0, 0.35], upperArm_R: [-1.0, 0, -0.35], foreArm_L: [-0.4, 0, 0], foreArm_R: [-0.4, 0, 0], head: [-0.1, 0, 0] };
    const B = { hipsY: HIPS_Y - 0.02, spine: [0.15, 0, 0], upperLeg_L: [-0.85, 0, 0.06], upperLeg_R: [-0.3, 0, -0.06], lowerLeg_L: [1.15, 0, 0], lowerLeg_R: [0.65, 0, 0],
      foot_L: [0.15, 0, 0], foot_R: [0.25, 0, 0], upperArm_L: [-0.35, 0, 0.75], upperArm_R: [-0.25, 0, -0.75], foreArm_L: [-0.5, 0, 0], foreArm_R: [-0.5, 0, 0], head: [0.05, 0, 0] };
    const t = smoothstep(0, 0.45, ph), out = { hipsY: lerp(A.hipsY, B.hipsY, t) };
    for (const k of ANIM_BONES) { const a = A[k] || [0, 0, 0], b = B[k] || [0, 0, 0]; out[k] = [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
    return out;
  }),
  // Small groups chatting on the sidewalk.
  talk: makeClip('talk', 2.4, 36, ph => {
    const w = ph * TAU, s = Math.sin(w), s2 = Math.sin(w * 2 + 1), s3 = Math.sin(w * 3), l = Math.max(0, Math.sin(w + 2.2));
    return {
      hipsY: HIPS_Y - 0.006, hips: [0, 0.04 * s, 0], chest: [0.02, 0.06 * s, 0], head: [0.05 * s3, 0.15 * Math.sin(w + 0.5), 0.04 * s2],
      upperArm_R: [-0.35 - 0.2 * Math.max(0, s), 0.1, -0.25], foreArm_R: [-1.1 - 0.35 * s2, 0, 0], hand_R: [0, 0.4 * s3, 0],
      upperArm_L: [0.05 - 0.3 * l, 0, 0.12], foreArm_L: [-0.3 - 0.7 * l, 0, 0],
      upperLeg_L: [0, 0, 0.04], upperLeg_R: [0, 0, -0.04], foot_L: [0, 0, -0.04], foot_R: [0, 0, 0.04],
    };
  }),
  // Crouched, hands over the head, trembling.
  cower: makeClip('cower', 1.0, 12, ph => {
    const tr = 0.03 * Math.sin(ph * TAU * 4);
    return {
      hipsY: 0.55, spine: [0.55, 0, 0], chest: [0.25 + tr, 0, 0], neck: [0.2, 0, 0], head: [0.35, 0, 0],
      upperLeg_L: [-1.45, 0, 0.12], upperLeg_R: [-1.45, 0, -0.12], lowerLeg_L: [1.95, 0, 0], lowerLeg_R: [1.95, 0, 0], foot_L: [-0.5, 0, 0], foot_R: [-0.5, 0, 0],
      upperArm_L: [-2.3, 0, -0.35 + tr], upperArm_R: [-2.3, 0, 0.35 - tr], foreArm_L: [-1.9, 0, 0], foreArm_R: [-1.9, 0, 0],
    };
  }),
  // Surrender.
  handsUp: makeClip('handsUp', 1.2, 12, ph => {
    const s = Math.sin(ph * TAU);
    return {
      hipsY: HIPS_Y - 0.01, spine: [-0.05, 0, 0], chest: [-0.03 + 0.01 * s, 0, 0], head: [0.05, 0, 0],
      upperArm_L: [-2.85, 0, 0.45 + 0.03 * s], upperArm_R: [-2.85, 0, -0.45 - 0.03 * s], foreArm_L: [-0.55, 0, 0], foreArm_R: [-0.55, 0, 0],
      upperLeg_L: [0, 0, 0.05], upperLeg_R: [0, 0, -0.05], foot_L: [0, 0, -0.05], foot_R: [0, 0, 0.05],
    };
  }),
};

// Procedural upper-body layers. p = aim pitch in radians (up positive).
const AIM_POSES = {
  pistol: p => ({ spine: [0, 0, 0], chest: [-0.05, 0, 0], neck: [0, 0, 0], head: [-p * 0.7, 0, 0],
    upperArm_R: [-(HALF_PI + p), 0, 0.3], foreArm_R: [0, 0, 0], hand_R: [0, 0, 0],
    upperArm_L: [-(HALF_PI + p) + 0.1, 0, -0.62], foreArm_L: [-0.3, 0, 0], hand_L: [0, 0, 0] }),
  rifle: p => ({ spine: [0, 0, 0], chest: [-0.05, 0.15, 0], neck: [0, 0, 0], head: [-p * 0.7, -0.15, 0],
    upperArm_R: [-(HALF_PI + p) + 1.1, 0.1, 0.45], foreArm_R: [-1.1, 0, 0], hand_R: [0, 0, 0],
    upperArm_L: [-(HALF_PI + p) + 0.25, 0, -0.55], foreArm_L: [-0.4, 0, 0], hand_L: [0, 0, 0] }),
  throw: p => ({ spine: [0, 0, 0], chest: [-0.05, -0.2, 0], head: [-p * 0.7, 0.15, 0],
    upperArm_R: [-2.5 - p * 0.5, 0, 0.15], foreArm_R: [-1.3, 0, 0],
    upperArm_L: [-(HALF_PI + p), 0, -0.25], foreArm_L: [-0.1, 0, 0] }),
};
const CARRY_POSE = { upperArm_R: [-0.25, 0, 0.3], foreArm_R: [-1.25, 0, 0], upperArm_L: [-0.55, 0, -0.45], foreArm_L: [-1.25, 0, 0] };
// Boxing: guard with fists up by the chin, a left jab and a right cross (torso turns into it).
const GUARD_POSE = { spine: [0.12, 0, 0], chest: [0.04, -0.12, 0], head: [0.06, 0.08, 0],
  upperArm_L: [-1.0, 0, -0.32], foreArm_L: [-1.95, 0, 0], upperArm_R: [-0.85, 0, 0.32], foreArm_R: [-2.05, 0, 0] };
const PUNCH_POSES = {
  L: { chest: [0.06, -0.3, 0], upperArm_L: [-1.55, 0, -0.1], foreArm_L: [-0.12, 0, 0], upperArm_R: [-0.85, 0, 0.35], foreArm_R: [-2.05, 0, 0] },
  R: { spine: [0.15, 0.1, 0], chest: [0.08, 0.45, 0], upperArm_R: [-1.55, 0, 0.18], foreArm_R: [-0.08, 0, 0], upperArm_L: [-1.0, 0, -0.35], foreArm_L: [-1.95, 0, 0] },
};
// Finger curl per hand state (radians at the knuckles).
const CURL = { open: 0.05, relaxed: 0.35, grip: 1.35, fist: 1.8 };
const THROW_BACK = { chest: [-0.1, -0.35, 0], upperArm_R: [-2.8, 0, -0.1], foreArm_R: [-1.7, 0, 0] };
const THROW_FWD = { chest: [0.15, 0.3, 0], upperArm_R: [-1.3, 0, 0.15], foreArm_R: [-0.1, 0, 0] };
// Seated poses for vehicles (hips stay at the seat point; the vehicle places the body).
const SEAT_LEGS = { upperLeg_L: [-1.42, 0, 0.1], upperLeg_R: [-1.42, 0, -0.1], lowerLeg_L: [1.3, 0, 0], lowerLeg_R: [1.3, 0, 0], foot_L: [-0.15, 0, 0], foot_R: [-0.15, 0, 0] };
const SEAT_POSES = {
  drive: { ...SEAT_LEGS, spine: [-0.1, 0, 0], chest: [0.02, 0, 0], neck: [0.04, 0, 0], head: [0.04, 0, 0],
    upperArm_L: [-1.05, 0, -0.28], foreArm_L: [-0.75, 0, 0], hand_L: [0, 0, 0], upperArm_R: [-1.05, 0, 0.28], foreArm_R: [-0.75, 0, 0], hand_R: [0, 0, 0] },
  passenger: { ...SEAT_LEGS, spine: [-0.12, 0, 0], chest: [0, 0, 0], head: [0.05, 0, 0],
    upperArm_L: [-0.3, 0, 0.12], foreArm_L: [-1.1, 0, 0], upperArm_R: [-0.3, 0, -0.12], foreArm_R: [-1.1, 0, 0] },
  ride: { upperLeg_L: [-1.15, 0, 0.22], upperLeg_R: [-1.15, 0, -0.22], lowerLeg_L: [1.75, 0, 0], lowerLeg_R: [1.75, 0, 0], foot_L: [-0.5, 0, 0], foot_R: [-0.5, 0, 0],
    spine: [0.4, 0, 0], chest: [0.18, 0, 0], neck: [-0.2, 0, 0], head: [-0.35, 0, 0],
    upperArm_L: [-1.2, 0, -0.18], foreArm_L: [-0.45, 0, 0], upperArm_R: [-1.2, 0, 0.18], foreArm_R: [-0.45, 0, 0] },
  slumped: { ...SEAT_LEGS, spine: [0.3, 0, 0], chest: [0.25, 0, 0.1], neck: [0.4, 0, 0], head: [0.5, 0.35, 0.2],
    upperArm_L: [-0.25, 0, 0.05], foreArm_L: [-0.3, 0, 0], upperArm_R: [-0.2, 0, -0.05], foreArm_R: [-0.3, 0, 0] },
};

// --------------------------- ANIMATOR --------------------------------
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _ex = new THREE.Euler(), _ax = new THREE.Vector3(1, 0, 0), _ay = new THREE.Vector3(0, 1, 0), _az = new THREE.Vector3(0, 0, 1);
export class Animator {
  constructor(mesh, bones) {
    this.bones = bones;
    this.mixer = new THREE.AnimationMixer(mesh);
    this.loco = {};
    for (const k of ['idle', 'walk', 'run']) {
      const a = this.mixer.clipAction(CLIPS[k]); a.play(); a.setEffectiveWeight(k === 'idle' ? 1 : 0); this.loco[k] = a;
    }
    this.spec = {};
    for (const k of ['talk', 'cower', 'handsUp']) {
      const a = this.mixer.clipAction(CLIPS[k]); a.play(); a.time = Math.random() * CLIPS[k].duration; a.setEffectiveWeight(0);
      this.spec[k] = { action: a, w: 0 };
    }
    this.jump = this.mixer.clipAction(CLIPS.jump);
    this.jump.setLoop(THREE.LoopOnce, 1); this.jump.clampWhenFinished = true;
    this.reset();
  }
  reset() {
    this.air = 0; this.wasAir = false; this.special = null;
    for (const k in this.spec) { this.spec[k].w = 0; this.spec[k].action.setEffectiveWeight(0); }
    this.aimW = 0; this.aimOn = false; this.aimPitch = 0; this.aimStyle = 'pistol';
    this.carry = false; this.carryW = 0; this.kick = 0; this.flinchT = 0; this.punchT = -1; this.throwT = -1;
    this.guard = false; this.guardW = 0; this.punchSide = 'R';
    this.handL = 'relaxed'; this.handR = 'relaxed'; this.curlL = CURL.relaxed; this.curlR = CURL.relaxed;
    this.seat = null; this.steer = 0;
  }
  // Seated in a vehicle: 'drive' | 'passenger' | 'ride' (motorbike) | 'slumped' | null.
  setSeat(kind) { this.seat = kind; }
  setSteer(s) { this.steer = s; }
  setSpecial(name) { this.special = name; }
  setAim(on, pitch = 0, style = 'pistol') { this.aimOn = on; this.aimPitch = pitch; this.aimStyle = style; }
  setCarry(on) { this.carry = on; }
  recoil(k) { this.kick = Math.min(0.7, this.kick + k); }
  flinch() { this.flinchT = 0.35; }
  punch(side = 'R') { this.punchT = 0; this.punchSide = side; }
  setGuard(on) { this.guard = on; }
  setHands(left, right) { this.handL = left; this.handR = right ?? left; }
  throwAnim() { this.throwT = 0; }
  _pose(pose, w) {
    for (const name in pose) {
      const e = pose[name], b = this.bones[name];
      _q.setFromEuler(_ex.set(e[0], e[1], e[2])); b.quaternion.slerp(_q, w);
    }
  }
  _kickBone(name, ang) { _q2.setFromAxisAngle(_ax, ang); this.bones[name].quaternion.multiply(_q2); }
  // speed may be negative (walking backwards while aiming).
  update(dt, speed, inAir) {
    if (inAir && !this.wasAir) { this.jump.reset(); this.jump.play(); }
    this.wasAir = inAir;
    this.air = clamp(this.air + (inAir ? dt * 9 : -dt * 7), 0, 1);
    let specTotal = 0;
    for (const k in this.spec) {
      const s = this.spec[k];
      s.w = clamp(s.w + (this.special === k ? 1 : -1) * dt * CHAR.SPECIAL_BLEND, 0, 1);
      specTotal += s.w;
    }
    specTotal = Math.min(1, specTotal);
    for (const k in this.spec) this.spec[k].action.setEffectiveWeight(this.spec[k].w);
    const sp = Math.abs(speed), wRef = 2.4, rRef = 7.2;
    const t = clamp(sp / wRef, 0, 1), r = clamp((sp - wRef) / (rRef - wRef), 0, 1), g = (1 - this.air) * (1 - specTotal);
    this.loco.idle.setEffectiveWeight((1 - t) * g);
    this.loco.walk.setEffectiveWeight(t * (1 - r) * g);
    this.loco.run.setEffectiveWeight(t * r * g);
    this.jump.setEffectiveWeight(this.air * (1 - specTotal));
    if (this.air === 0 && this.jump.isRunning()) this.jump.stop();
    const stride = lerp(1.7, 4.4, r), ts = Math.max(0.35, sp / stride) * (speed < -0.05 ? -1 : 1);
    this.loco.walk.timeScale = this.loco.run.timeScale = ts;
    this.mixer.update(dt);

    if (this.seat) {
      // seated: legs bent, hands on the wheel or bars, steering turns the shoulders a little
      const B = this.bones, st = this.steer;
      B.hips.position.set(0, HIPS_Y, 0); B.hips.quaternion.identity();
      this._pose(SEAT_POSES[this.seat], 1);
      if (this.seat === 'drive' || this.seat === 'ride') {
        this._kickBone('upperArm_L', st * 0.2); this._kickBone('upperArm_R', -st * 0.2);
        _q2.setFromAxisAngle(_ay, -st * 0.12); B.chest.quaternion.multiply(_q2);
      }
      if (this.flinchT > 0) { this._kickBone('head', -0.3 * Math.sin(Math.PI * this.flinchT / 0.35)); this.flinchT -= dt; }
      const c = this.seat === 'slumped' ? CURL.relaxed : CURL.grip;
      this.curlL = this.curlR = c;
      B.fingers_L.quaternion.setFromAxisAngle(_az, -c); B.thumb_L.quaternion.setFromAxisAngle(_az, -c * 0.45);
      B.fingers_R.quaternion.setFromAxisAngle(_az, c); B.thumb_R.quaternion.setFromAxisAngle(_az, c * 0.45);
      return;
    }

    // --- procedural layers on top of the clips ---
    this.aimW = clamp(this.aimW + (this.aimOn ? 1 : -1) * dt * CHAR.AIM_BLEND, 0, 1);
    this.carryW = clamp(this.carryW + (this.carry ? 1 : -1) * dt * 6, 0, 1);
    const carryEff = this.carryW * (1 - this.aimW) * (1 - specTotal);
    if (carryEff > 0.001) this._pose(CARRY_POSE, carryEff);
    if (this.aimW > 0.001) this._pose(AIM_POSES[this.aimStyle](this.aimPitch), this.aimW * (1 - specTotal));
    if (this.kick > 0.001) {
      this._kickBone('upperArm_R', -this.kick * 0.5); this._kickBone('foreArm_R', -this.kick * 0.5);
      if (this.aimW > 0.5) this._kickBone('upperArm_L', -this.kick * 0.4);
      this.kick = Math.max(0, this.kick - dt * (this.kick * 10 + 0.5));
    }
    this.guardW = clamp(this.guardW + ((this.guard || this.punchT >= 0) ? 1 : -1) * dt * 9, 0, 1);
    if (this.guardW > 0.001) this._pose(GUARD_POSE, this.guardW * (1 - specTotal) * (1 - this.aimW));
    if (this.punchT >= 0) {
      // snap out, hold at full reach while the hit lands, then pull back to the guard
      const t = this.punchT, P = CHAR.PUNCH;
      if (t >= P.total) this.punchT = -1;
      else {
        const w = t < P.out ? smoothstep(0, P.out, t) : t < P.hold ? 1 : 1 - smoothstep(P.hold, P.total, t);
        this._pose(PUNCH_POSES[this.punchSide], w); this.punchT += dt;
      }
    }
    if (this.throwT >= 0) {
      const u = this.throwT / 0.5;
      if (u >= 1) this.throwT = -1;
      else { this._pose(u < 0.45 ? THROW_BACK : THROW_FWD, Math.sin(Math.PI * u)); this.throwT += dt; }
    }
    if (this.flinchT > 0) {
      const f = Math.sin(Math.PI * this.flinchT / 0.35);
      this._kickBone('chest', -0.35 * f); this._kickBone('head', -0.3 * f);
      this.flinchT -= dt;
    }
    // fingers: open for surrender, fists when fighting, wrapped round a grip when armed
    const hu = this.spec.handsUp.w > 0.5;
    const tl = CURL[hu ? 'open' : this.handL], tr = CURL[hu ? 'open' : this.handR];
    this.curlL += (tl - this.curlL) * Math.min(1, dt * 14); this.curlR += (tr - this.curlR) * Math.min(1, dt * 14);
    const B = this.bones;
    B.fingers_L.quaternion.setFromAxisAngle(_az, -this.curlL); B.thumb_L.quaternion.setFromAxisAngle(_az, -this.curlL * 0.45);
    B.fingers_R.quaternion.setFromAxisAngle(_az, this.curlR); B.thumb_R.quaternion.setFromAxisAngle(_az, this.curlR * 0.45);
  }
}

/* =====================================================================
   HUMANOID — one character instance (player, pedestrian, officer, clerk)
   ===================================================================== */
export const actors = new Set();   // shootable humanoids currently in the world
// Hit volumes: [height, radius] in model units (feet = 0). Last entry is the head.
const HIT_SPHERES = [[0.42, 0.22], [0.92, 0.26], [1.27, 0.27], [1.67, 0.145]];
const _oc = new THREE.Vector3();

export class Humanoid {
  constructor(look, kind) {
    const b = buildHumanoid(look);
    this.group = b.group; this.mesh = b.mesh; this.lo = b.lo; this.bones = b.bones;
    this.h = look.height ?? 1; this.look = look; this.kind = kind;
    this.anim = new Animator(b.mesh, b.bones);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.facing = 0;
    this.alive = true; this.active = false; this.health = 100;
    this.ragdoll = null; this.weapon = null; this.controller = null; this.getUpT = 0;
    this.mountQuat = null;   // set while seated in a vehicle: the body follows the vehicle's tilt
    this.group.visible = false;
    scene.add(this.group);
  }
  activate(x, y, z, facing) {
    this.active = true; this.alive = true; this.health = 100; this.mountQuat = null; this.anim.setSeat(null);
    this.pos.set(x, y, z); this.vel.set(0, 0, 0); this.facing = facing;
    this.group.visible = true; this.group.position.copy(this.pos); this.group.rotation.set(0, facing, 0);
    actors.add(this);
  }
  deactivate() {
    this.active = false; this.group.visible = false; actors.delete(this);
    this.clearRagdoll();
  }
  clearRagdoll() {
    if (!this.ragdoll) return;
    const r = this.ragdoll;
    this.ragdoll = null; this.getUpT = 0;
    r.freeze();
    this.restPose();
  }
  restPose() {
    for (const [name, , off] of BONE_DEFS) { this.bones[name].position.set(off[0], off[1], off[2]); this.bones[name].quaternion.identity(); }
    this.mesh.boundingSphere.center.set(0, 0.9, 0);
    this.anim.reset();
  }
  // Lying on the ground after being hit (alive), or getting back up.
  get downed() { return this.alive && (!!this.ragdoll || this.getUpT > 0); }
  // Hit hard (by a car) but still alive: go limp, tumble, then get back up.
  // info: { dir, force, point?, vehicle? } like kill().
  knockDown(info) {
    if (!this.active || !this.alive || this.mountQuat) return;
    if (this.ragdoll) { if (!this.ragdoll.frozen && info && info.dir) this.ragdoll.push(info.dir, (info.force ?? 3) * 0.5); return; }
    this.getUpT = 0;
    this.anim.setAim(false); this.anim.setSpecial(null);
    this.ragdoll = new Ragdoll(this, info, true);
    if (this.controller && this.controller.onKnockDown) this.controller.onKnockDown(this, info);
  }
  // End of a knockdown: stand where the hips came to rest, facing the way the head was.
  standUp() {
    const r = this.ragdoll; if (!r) return;
    const hb = r.parts.hips.body, hp = hb.position, hq = hb.quaternion;
    _wq.set(hq.x, hq.y, hq.z, hq.w);
    const head = _off.set(0, 1, 0).applyQuaternion(_wq);
    if (Math.hypot(head.x, head.z) < 0.2) head.set(0, 0, 1).applyQuaternion(_wq);
    this.facing = Math.atan2(head.x, head.z);
    this.ragdoll = null;
    r.freeze();
    this.restPose();
    this.pos.set(hp.x, hp.y - 0.3, hp.z); this.vel.set(0, 0, 0);
    this.group.position.copy(this.pos); this.group.rotation.set(0, this.facing, 0);
    if (this.controller && this.controller.onRecovered) this.controller.onRecovered(this);
    this.getUpT = CHAR.GETUP_TIME;
    this.anim.setSpecial('cower');      // rise out of a crouch
  }
  setWeaponModel(model) {
    if (this.weapon) this.bones.hand_R.remove(this.weapon);
    this.weapon = model;
    if (model) this.bones.hand_R.add(model);
  }
  muzzleWorld(out) {
    if (this.weapon && this.weapon.userData.muzzle) { this.group.updateMatrixWorld(true); return this.weapon.userData.muzzle.getWorldPosition(out); }
    return out.copy(this.pos).setY(this.pos.y + 1.35 * this.h);
  }
  chest(out) { return out.copy(this.pos).setY(this.pos.y + (this.anim.special === 'cower' ? 0.75 : 1.25) * this.h); }
  head(out) { return out.copy(this.pos).setY(this.pos.y + 1.65 * this.h); }
  // Ray (origin o, unit dir d) against the body spheres. Returns { dist, head } or null.
  hitTest(o, d, maxDist) {
    if (!this.alive || !this.active) return null;
    const crouch = this.anim.special === 'cower' ? 0.62 : 1;
    let best = null;
    for (let k = 0; k < HIT_SPHERES.length; k++) {
      const [hy, r] = HIT_SPHERES[k], R = r * this.h;
      _oc.set(o.x - this.pos.x, o.y - (this.pos.y + hy * this.h * crouch), o.z - this.pos.z);
      const b = _oc.dot(d), c = _oc.lengthSq() - R * R, disc = b * b - c;
      if (disc < 0) continue;
      let t = -b - Math.sqrt(disc);
      if (t < 0) t = -b + Math.sqrt(disc);
      if (t > 0 && t < maxDist && (!best || t < best.dist)) best = { dist: t, head: k === HIT_SPHERES.length - 1 };
    }
    return best;
  }
  damage(amount, info) { if (this.alive && this.controller) this.controller.onDamage(this, amount, info); }
  // info: { dir: Vector3, force, point?, explosive? }
  kill(info) {
    this.alive = false; this.health = 0; this.getUpT = 0;
    this.anim.setAim(false); this.anim.setSpecial(null);
    if (this.ragdoll && !this.ragdoll.frozen) {   // already down: the same body goes limp for good
      this.ragdoll.recover = false; this.ragdoll.t = 0;
      if (info && info.dir) this.ragdoll.push(info.dir, (info.force ?? 3) * 0.5);
      return;
    }
    this.ragdoll = new Ragdoll(this, info);
  }
  update(dt, speed = 0, inAir = false) {
    // level of detail: the light mesh takes over at a distance
    const near = this.pos.distanceToSquared(camera.position) < CHAR.LOD_DIST * CHAR.LOD_DIST;
    if (this.mesh.visible !== near) { this.mesh.visible = near; this.lo.visible = !near; }
    if (this.ragdoll) { this.ragdoll.update(dt); return; }
    if (this.getUpT > 0 && (this.getUpT -= dt) <= 0) { this.getUpT = 0; if (this.anim.special === 'cower') this.anim.setSpecial(null); }
    this.group.position.copy(this.pos);
    if (this.mountQuat) this.group.quaternion.copy(this.mountQuat); else this.group.rotation.set(0, this.facing, 0);
    this.anim.update(dt, speed, inAir);
  }
}

/* =====================================================================
   RAGDOLL — 11 Jolt boxes joined with swing-twist joints. Each driven bone
   follows its body; the rest of the skeleton hangs off them. Ragdolls collide
   with the world and with cars. A `recover` ragdoll (knocked down, alive)
   gets back up once it has come to rest.
   ===================================================================== */
const RAG = [ // bone, half extents, centre in bone space, parent, cone angle, twist
  ['hips', [0.16, 0.17, 0.1], [0, 0.07, 0], null],
  ['chest', [0.19, 0.15, 0.11], [0, 0.13, 0], 'hips', 0.45, 0.35],
  ['head', [0.1, 0.12, 0.11], [0, 0.11, 0], 'chest', 0.6, 0.5],
  ['upperArm_L', [0.055, 0.15, 0.055], [0, -0.14, 0], 'chest', 1.3, 0.5],
  ['foreArm_L', [0.05, 0.18, 0.05], [0, -0.18, 0], 'upperArm_L', 1.2, 0.2],
  ['upperArm_R', [0.055, 0.15, 0.055], [0, -0.14, 0], 'chest', 1.3, 0.5],
  ['foreArm_R', [0.05, 0.18, 0.05], [0, -0.18, 0], 'upperArm_R', 1.2, 0.2],
  ['upperLeg_L', [0.08, 0.21, 0.08], [0, -0.21, 0], 'hips', 1.0, 0.35],
  ['lowerLeg_L', [0.065, 0.24, 0.07], [0, -0.23, 0.02], 'upperLeg_L', 1.2, 0.1],
  ['upperLeg_R', [0.08, 0.21, 0.08], [0, -0.21, 0], 'hips', 1.0, 0.35],
  ['lowerLeg_R', [0.065, 0.24, 0.07], [0, -0.23, 0.02], 'upperLeg_R', 1.2, 0.1],
];
const liveRagdolls = [];
const _wp = new THREE.Vector3(), _wq = new THREE.Quaternion(), _ws = new THREE.Vector3(), _off = new THREE.Vector3(), _qi = new THREE.Quaternion();
export class Ragdoll {
  constructor(hum, info, recover = false) {
    const h = hum.h;
    this.hum = hum; this.t = 0; this.frozen = false; this.recover = recover; this.bodies = []; this.cons = []; this.parts = {};
    this.mp = {};
    for (const [name] of BONE_DEFS) this.mp[name] = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
    hum.group.position.copy(hum.pos); hum.group.rotation.set(0, hum.facing, 0);
    hum.group.updateMatrixWorld(true);
    // pick the body part nearest the hit point
    let hitName = 'chest', hd = Infinity;
    for (const [name, half, c, parent, cone, twist] of RAG) {
      hum.bones[name].matrixWorld.decompose(_wp, _wq, _ws);
      const heavy = name === 'hips' || name === 'chest';
      const body = new PHYS.Body({
        mass: heavy ? 12 : 4, material: PMAT.ragdoll, linearDamping: 0.08, angularDamping: 0.5,
        collisionFilterGroup: G.DEBRIS, collisionFilterMask: G.STATIC | G.PROP | G.VEHICLE,
      });
      body.addShape(new PHYS.Box(new PHYS.Vec3(half[0] * h, half[1] * h, half[2] * h)));
      _off.set(c[0] * h, c[1] * h, c[2] * h).applyQuaternion(_wq);
      body.position.set(_wp.x + _off.x, _wp.y + _off.y, _wp.z + _off.z);
      body.quaternion.set(_wq.x, _wq.y, _wq.z, _wq.w);
      body.previousPosition.copy(body.position); body.interpolatedPosition.copy(body.position);
      body.previousQuaternion.copy(body.quaternion); body.interpolatedQuaternion.copy(body.quaternion);
      body.velocity.set(hum.vel.x, hum.vel.y, hum.vel.z);
      if (info && info.vel) body.velocity.set(info.vel.x, info.vel.y, info.vel.z);
      world.addBody(body);
      this.bodies.push(body);
      this.parts[name] = { body, c };
      if (info && info.point) { const d = info.point.distanceToSquared(new THREE.Vector3(body.position.x, body.position.y, body.position.z)); if (d < hd) { hd = d; hitName = name; } }
      if (parent) {
        const pb = this.parts[parent].body;
        const pivotA = pb.quaternion.inverse().vmult(new PHYS.Vec3(_wp.x - pb.position.x, _wp.y - pb.position.y, _wp.z - pb.position.z));
        const pivotB = body.quaternion.inverse().vmult(new PHYS.Vec3(_wp.x - body.position.x, _wp.y - body.position.y, _wp.z - body.position.z));
        const con = new PHYS.ConeTwistConstraint(pb, body, {
          pivotA, pivotB, axisA: new PHYS.Vec3(0, 1, 0), axisB: new PHYS.Vec3(0, 1, 0), angle: cone, twistAngle: twist,
        });
        world.addConstraint(con); this.cons.push(con);
      }
    }
    // knock the body along the hit direction
    if (info && info.dir) {
      const f = info.force ?? 3;
      for (const [name, p] of Object.entries(this.parts)) {
        const k = info.explosive ? 1 : name === hitName ? 1 : info.vehicle ? 0.65 : 0.3;   // a car hits the whole body
        p.body.velocity.x += info.dir.x * f * k; p.body.velocity.y += info.dir.y * f * k + f * (info.explosive ? 0.5 : 0.1); p.body.velocity.z += info.dir.z * f * k;
        if (info.explosive) p.body.angularVelocity.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
      }
    }
    // from now on the mesh lives in world space at the origin (scale kept)
    hum.group.position.set(0, 0, 0); hum.group.rotation.set(0, 0, 0);
    for (const name of ['root', 'spine', 'neck', 'hand_L', 'hand_R', 'foot_L', 'foot_R']) hum.bones[name].quaternion.identity();
    hum.bones.fingers_L.quaternion.setFromAxisAngle(_az, -CURL.relaxed); hum.bones.fingers_R.quaternion.setFromAxisAngle(_az, CURL.relaxed);
    liveRagdolls.push(this);
    while (liveRagdolls.length > CHAR.MAX_RAGDOLLS) liveRagdolls[0].freeze();
    this.update(0);
  }
  // Push every body (explosions hitting a corpse).
  push(dir, f) {
    if (this.frozen) return;
    for (const b of this.bodies) { b.wakeUp(); b.velocity.x += dir.x * f; b.velocity.y += dir.y * f + f * 0.4; b.velocity.z += dir.z * f; }
    this.t = Math.min(this.t, CHAR.RAGDOLL_SETTLE - 3);
  }
  update(dt) {
    if (this.frozen) return;
    this.t += dt;
    const hum = this.hum, h = hum.h, mp = this.mp;
    for (const [name, parent] of BONE_DEFS) {
      const bone = hum.bones[name], pose = mp[name], pp = parent ? mp[parent] : null, part = this.parts[name];
      if (part) {
        const b = part.body, bp = b.interpolatedPosition, bq = b.interpolatedQuaternion;
        _wq.set(bq.x, bq.y, bq.z, bq.w);
        _off.set(part.c[0] * h, part.c[1] * h, part.c[2] * h).applyQuaternion(_wq);
        pose.pos.set((bp.x - _off.x) / h, (bp.y - _off.y) / h, (bp.z - _off.z) / h);
        pose.quat.copy(_wq);
        _qi.copy(pp.quat).invert();
        bone.quaternion.copy(_qi).multiply(pose.quat);
        bone.position.copy(pose.pos).sub(pp.pos).applyQuaternion(_qi);
      } else if (pp) {
        pose.quat.copy(pp.quat).multiply(bone.quaternion);
        pose.pos.copy(bone.position).applyQuaternion(pp.quat).add(pp.pos);
      } else {
        pose.quat.copy(bone.quaternion); pose.pos.copy(bone.position);
      }
    }
    hum.mesh.boundingSphere.center.copy(mp.hips.pos);
    const hb = this.parts.hips.body, hp = hb.position;
    hum.pos.set(hp.x, hp.y - 0.3, hp.z);
    if (this.recover) {
      const v = hb.velocity;
      if (this.t > CHAR.KNOCKDOWN_MAX || (this.t > CHAR.KNOCKDOWN_MIN && Math.hypot(v.x, v.y, v.z) < CHAR.GETUP_STILL)) hum.standUp();
    } else if (this.t > CHAR.RAGDOLL_SETTLE) this.freeze();
  }
  // Stop simulating; the corpse keeps its last pose. (A knocked-down person gets up instead.)
  freeze() {
    if (this.frozen) return;
    if (this.recover && this.hum.ragdoll === this && this.hum.alive) { this.hum.standUp(); return; }
    this.frozen = true;
    for (const c of this.cons) world.removeConstraint(c);
    for (const b of this.bodies) world.removeBody(b);
    const i = liveRagdolls.indexOf(this); if (i >= 0) liveRagdolls.splice(i, 1);
  }
}
