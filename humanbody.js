// humanbody.js — builds the skinned body mesh for every person in the game
// (player, pedestrians, police, clerks). Everything is procedural: no model
// files. Shapes are lofted from anatomical cross-sections (torso, limbs, neck,
// shoes) and the head is a sculpted sphere with a jaw, chin, brow, cheekbones
// and eye sockets, so faces read as faces. Hair and beards are shells grown out
// of the scalp along a hairline. Clothing has collars, cuffs, belts, seams and
// pockets. Vertex colours carry the colours plus baked shading (creases, the
// undersides of things) and subtle cloth and skin variation. The detailed mesh
// uses separate skin / cloth / hair / gloss materials; the distant mesh is the
// same body at low detail with one material.
import * as THREE from 'three';

// ----------------------------- TUNABLES ------------------------------
export const BODY = {
  SEG_HI: 20, SEG_LO: 8,         // segments around a body part
  SHADE_UNDER: 0.22,             // how much downward-facing surfaces darken
  CLOTH_NOISE: 0.05,             // cloth colour variation
  SKIN_WARMTH: 0.1,              // extra warmth on cheeks, nose, ears, knuckles
};

export const BODY_MATS = {
  skin: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.5, metalness: 0, sheen: 0.4, sheenRoughness: 0.55, sheenColor: new THREE.Color(0xff8f70), clearcoat: 0.08, clearcoatRoughness: 0.45 }),
  cloth: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }),
  hair: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.38, metalness: 0, sheen: 0.5, sheenRoughness: 0.3, sheenColor: new THREE.Color(0x8a8070) }),
  gloss: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.18, metalness: 0.05 }),
};
export const HI_MATS = [BODY_MATS.skin, BODY_MATS.cloth, BODY_MATS.hair, BODY_MATS.gloss];
const GROUPS = ['skin', 'cloth', 'hair', 'gloss'];
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const M4 = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
function hash3(x, y, z) { let h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x, y, z) {   // smooth value noise, 0..1
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}
const hexMul = (hex, k) => new THREE.Color(hex).multiplyScalar(k).getHex();
const hexMix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t).getHex();
const lum = hex => { const c = new THREE.Color(hex); return 0.3 * c.r + 0.59 * c.g + 0.11 * c.b; };

// --------------------------- GEOMETRY KIT ----------------------------
// Tube through cross-sections. Each ring: { t, w, f, b, x0, z0 } — t along the axis,
// half-width w, depth f to the front (+z, or up for axis 'z') and b to the back,
// centred at (x0, z0). The section is a superellipse (p = 2 is an ellipse; larger is boxier).
function loft(rings, seg, { p = 2.2, axis = 'y', capEnds = true, cuts = [] } = {}) {
  const pos = [], idx = [], e = 2 / p;
  if (cuts.length) {   // vertex colours blend between rings, so put rings tight against each colour edge
    rings = rings.slice();
    const lerpR = (a, b, t) => { const o = {}; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) o[k] = (a[k] || 0) + ((b[k] || 0) - (a[k] || 0)) * t; return o; };
    for (const c of cuts) for (const y of [c - 0.0015, c + 0.0015]) {
      const asc = rings[rings.length - 1].t > rings[0].t;
      for (let k = 0; k < rings.length - 1; k++) {
        const a = rings[k], b = rings[k + 1];
        if (asc ? (y > a.t && y < b.t) : (y < a.t && y > b.t)) { rings.splice(k + 1, 0, lerpR(a, b, (y - a.t) / (b.t - a.t))); break; }
      }
    }
  }
  for (const r of rings) for (let i = 0; i < seg; i++) {
    const a = i / seg * TAU, c = Math.cos(a), s = Math.sin(a);
    const u = (r.x0 || 0) + r.w * Math.sign(c) * Math.abs(c) ** e;
    const v = (r.z0 || 0) + (s >= 0 ? r.f : r.b) * Math.sign(s) * Math.abs(s) ** e;
    if (axis === 'y') pos.push(u, r.t, v); else pos.push(u, v, r.t);
  }
  const R = rings.length;
  for (let j = 0; j < R - 1; j++) for (let i = 0; i < seg; i++) {
    const a = j * seg + i, b = j * seg + (i + 1) % seg, c = a + seg, d = b + seg;
    idx.push(a, c, b, b, c, d);
  }
  if (capEnds) {   // fan caps at both ends
    for (const [j, flip] of [[0, true], [R - 1, false]]) {
      const r = rings[j], ci = pos.length / 3;
      if (axis === 'y') pos.push(r.x0 || 0, r.t, r.z0 || 0); else pos.push(r.x0 || 0, r.z0 || 0, r.t);
      for (let i = 0; i < seg; i++) { const a = j * seg + i, b = j * seg + (i + 1) % seg; if (flip) idx.push(ci, a, b); else idx.push(ci, b, a); }
    }
  }
  return orient(pos, idx, axis);
}
// Make an indexed geometry and make sure its normals point outward.
function orient(pos, idx, axis = 'y') {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // test: the vertex furthest along +x should have a normal pointing +x
  const P = g.attributes.position.array, N = g.attributes.normal.array;
  let best = 0, bx = -Infinity, cx = 0;
  for (let i = 0; i < P.length; i += 3) cx += P[i];
  cx /= P.length / 3;
  for (let i = 0; i < P.length; i += 3) if (P[i] > bx) { bx = P[i]; best = i; }
  if (N[best] < 0 && bx > cx) {
    const I = g.index.array; for (let i = 0; i < I.length; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; }
    g.computeVertexNormals();
  }
  return g;
}
// Unit sphere with no seam (so smooth normals all round), deformed by fn(ux,uy,uz) → [x,y,z].
function sculpt(W, H, fn, keepTri) {
  const pos = [], uv = [], idx = [];
  pos.push(...fn(0, 1, 0)); uv.push([0, 1, 0]);
  for (let j = 1; j < H; j++) {
    const th = j / H * Math.PI, y = Math.cos(th), r = Math.sin(th);
    for (let i = 0; i < W; i++) { const a = i / W * TAU, x = r * Math.sin(a), z = r * Math.cos(a); pos.push(...fn(x, y, z)); uv.push([x, y, z]); }
  }
  pos.push(...fn(0, -1, 0)); uv.push([0, -1, 0]);
  const last = pos.length / 3 - 1, ring = j => 1 + (j - 1) * W;
  const tri = (a, b, c) => { if (!keepTri || keepTri(uv[a], uv[b], uv[c])) idx.push(a, b, c); };
  for (let i = 0; i < W; i++) tri(0, ring(1) + i, ring(1) + (i + 1) % W);
  for (let j = 1; j < H - 1; j++) for (let i = 0; i < W; i++) {
    const a = ring(j) + i, b = ring(j) + (i + 1) % W, c = ring(j + 1) + i, d = ring(j + 1) + (i + 1) % W;
    tri(a, c, b); tri(b, c, d);
  }
  for (let i = 0; i < W; i++) tri(last, ring(H - 1) + (i + 1) % W, ring(H - 1) + i);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const ell = (rx, ry, rz, W = 10, H = 7) => sculpt(W, H, (x, y, z) => [x * rx, y * ry, z * rz]);
function capsule(r, len, seg = 8) { return new THREE.CapsuleGeometry(r, len, 3, seg); }

// ------------------------------ THE HEAD ------------------------------
// Unit-sphere direction → point on the sculpted head (head-local, centre at origin).
const HW = 0.079, HH = 0.113, HD = 0.1;
function headPoint(ux, uy, uz, fem) {
  let x = ux * HW * (fem ? 0.96 : 1), y = uy * HH, z = uz * HD;
  if (uz < 0) { z *= 1.1; y += 0.01 * -uz * Math.max(0, uy + 0.2); }               // fuller back of the skull
  if (uy < -0.05) {                                                                  // jaw tapers to the chin
    const t = clamp((-0.05 - uy) / 0.95, 0, 1);
    x *= 1 - (fem ? 0.42 : 0.34) * t ** 1.25;
    if (uz > 0) z += 0.014 * t * uz; else z *= 1 - 0.45 * t;                         // chin forward, under-jaw in
  }
  if (uz > 0.5 && Math.abs(uy) < 0.6) z -= 0.016 * smooth(0.5, 1, uz);               // a flatter face
  for (const s of [1, -1]) {
    const de = Math.hypot(ux - s * 0.36, uy - 0.13, uz - 0.9);                       // eye sockets
    if (de < 0.3) z -= 0.013 * (1 - de / 0.3) ** 2;
    const dc = Math.hypot(ux - s * 0.6, uy + 0.05, uz - 0.75);                       // cheekbones
    if (dc < 0.32) { const k = (1 - dc / 0.32) ** 2; x += s * 0.005 * k; z += 0.005 * k; }
    const dt = Math.hypot(ux - s * 0.9, uy - 0.3, uz - 0.3);                         // temples
    if (dt < 0.35) x -= s * 0.004 * (1 - dt / 0.35);
  }
  if (uz > 0.7 && uy > 0.18 && uy < 0.42) z += 0.006 * Math.sin((uy - 0.18) / 0.24 * Math.PI) * (fem ? 0.5 : 1); // brow ridge
  return [x, y, z];
}
const HEAD_C = [0, 1.656, 0.006];   // head centre in model space (head bone at y 1.56)
function hp(ux, uy, uz, fem) {        // point on the head in model space
  const l = Math.hypot(ux, uy, uz) || 1, [x, y, z] = headPoint(ux / l, uy / l, uz / l, fem);
  return new THREE.Vector3(x + HEAD_C[0], y + HEAD_C[1], z + HEAD_C[2]);
}
// Hairline: true where hair grows on the scalp (unit-sphere direction).
function scalp(ux, uy, uz, style) {
  const f = (uz + 1) / 2;                                    // 0 at the back, 1 at the front
  let line = -0.42 + 0.9 * f ** 1.6;
  if (Math.abs(ux) > 0.72 && uz > -0.35 && uz < 0.45) line = Math.max(line, 0.22);  // around the ears
  if (style === 'long' || style === 'ponytail' || style === 'bun') line -= 0.05;
  return uy > line;
}

// ------------------------------- BUILD -------------------------------
export function buildBody(L, hi, REST, BONE_INDEX) {
  const bw = L.build, fem = !!L.fem, arm = 0.85 + 0.15 * bw;
  const SEG = hi ? BODY.SEG_HI : BODY.SEG_LO, S = (a, b) => hi ? a : b;
  const buf = GROUPS.map(() => ({ pos: [], nor: [], col: [], si: [], sw: [] }));
  const _c = new THREE.Color(), _n = new THREE.Vector3();

  // Baked shading: darker in creases and on surfaces that face the ground.
  const cavity = (x, y, z) => {
    let k = 1;
    const g = (cx, cy, cz, r, d) => { const q = ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) / (r * r); if (q < 1) k *= 1 - d * (1 - q) ** 2; };
    g(0, 0.85, 0.02, 0.13, 0.4);                                  // crotch
    g(0.17 * bw, 1.33, 0, 0.07, 0.3); g(-0.17 * bw, 1.33, 0, 0.07, 0.3);   // armpits
    g(0, 1.49, 0.04, 0.06, 0.28);                               // under the chin
    if (Math.abs(x) < 0.06 && y < 0.86 && y > 0.3) k *= 0.88;  // inner thighs
    if (y < 0.93 && y > 0.8 && Math.abs(x) < 0.12) k *= 0.82 + 0.18 * smooth(0.86, 0.93, y);   // the fork of the legs
    return k;
  };
  // o: { mat, bone, color | colorFn(x,y,z,nx,ny,nz), m, blends, weightFn, flat }
  const add = (geo, o) => {
    if (o.m) geo.applyMatrix4(o.m);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const g = geo.index ? geo.toNonIndexed() : geo;
    const P = g.attributes.position.array, N = g.attributes.normal.array;
    const B = buf[GROUPS.indexOf(o.mat || 'cloth')];
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2];
      _n.set(N[i], N[i + 1], N[i + 2]).normalize();
      B.pos.push(x, y, z); B.nor.push(_n.x, _n.y, _n.z);
      _c.set(o.colorFn ? o.colorFn(x, y, z, _n.x, _n.y, _n.z) : o.color);
      if (!o.flat) {
        let k = (1 - BODY.SHADE_UNDER * Math.max(0, -_n.y) ** 1.5) * cavity(x, y, z);
        if (o.mat === 'cloth') k *= 1 + BODY.CLOTH_NOISE * (vnoise(x * 40, y * 40, z * 40) - 0.5) * 2 - 0.02 * (vnoise(x * 180, y * 180, z * 180) - 0.5);
        if (o.mat === 'hair') k *= 0.82 + 0.3 * vnoise(x * 120, y * 30, z * 120);
        _c.multiplyScalar(k);
      }
      B.col.push(_c.r, _c.g, _c.b);
      let inf;
      if (o.weightFn) inf = o.weightFn(x, y, z);
      else {
        inf = [[o.bone, 1]];
        if (o.blends) for (const b of o.blends) {
          const jy = REST[b.at][1], d = b.dir > 0 ? y - jy : jy - y;
          if (d < b.len) { const w = 0.5 * (1 - Math.max(0, d) / b.len); inf.push([b.bone, w]); inf[0][1] -= w; }
        }
      }
      for (let k = 0; k < 4; k++) { const e = inf[k]; B.si.push(e ? BONE_INDEX[e[0]] : 0); B.sw.push(e ? e[1] : 0); }
    }
    if (g !== geo) g.dispose();
    geo.dispose();
  };

  const skin = L.skin, top = L.top, bottom = L.bottom, hk = L.hair;
  const style = L.topStyle, longSleeves = style !== 'tee', shorts = L.bottomStyle === 'shorts', skirt = L.bottomStyle === 'skirt';
  const warm = hexMix(skin, 0xc0392b, BODY.SKIN_WARMTH), skinDark = hexMul(skin, 0.8);
  const lips = hexMix(skin, fem ? 0xa8424f : 0x8e4b4b, fem ? 0.5 : 0.35);
  const denim = (() => { const c = new THREE.Color(bottom); return c.b > c.r * 1.15 && c.b > 0.08; })();
  const seam = hexMul(bottom, denim ? 1.35 : 0.8), topSeam = hexMul(top, 0.82), belt = L.belt ?? 0x2a2522;
  const sx = bw * (fem ? 0.93 : 1), sz = 0.7 + 0.3 * bw;

  // ------------------------------ TORSO ------------------------------
  // Cross-sections from crotch to the base of the neck: glutes, waist, ribcage,
  // chest and the slope of the shoulders up to the trapezius.
  const T = fem
    ? [[0.83, 0.02, 0.02, 0.02], [0.85, 0.1, 0.05, 0.07], [0.88, 0.17, 0.074, 0.112], [0.93, 0.184, 0.088, 0.12], [0.975, 0.165, 0.085, 0.1],
      [1.02, 0.145, 0.08, 0.085], [1.08, 0.138, 0.078, 0.08], [1.15, 0.145, 0.083, 0.082], [1.22, 0.158, 0.1, 0.086], [1.29, 0.165, 0.118, 0.09],
      [1.34, 0.17, 0.112, 0.09], [1.39, 0.178, 0.09, 0.085], [1.425, 0.172, 0.072, 0.075], [1.455, 0.14, 0.064, 0.068], [1.488, 0.098, 0.058, 0.062], [1.512, 0.062, 0.05, 0.055], [1.522, 0.02, 0.02, 0.02]]
    : [[0.83, 0.02, 0.02, 0.02], [0.85, 0.1, 0.05, 0.07], [0.88, 0.162, 0.076, 0.105], [0.93, 0.172, 0.09, 0.11], [0.975, 0.162, 0.09, 0.098],
      [1.02, 0.156, 0.092, 0.09], [1.08, 0.154, 0.094, 0.088], [1.15, 0.16, 0.1, 0.09], [1.22, 0.172, 0.11, 0.094], [1.29, 0.184, 0.118, 0.1],
      [1.34, 0.192, 0.116, 0.1], [1.39, 0.2, 0.104, 0.096], [1.425, 0.194, 0.084, 0.086], [1.455, 0.155, 0.07, 0.074], [1.488, 0.108, 0.062, 0.066], [1.512, 0.068, 0.056, 0.06], [1.522, 0.02, 0.02, 0.02]];
  const torsoRings = T.map(([t, w, f, b]) => ({ t, w: w * sx, f: f * sz, b: b * sz }));
  const torsoW = (x, y) => {
    if (y < 0.98) return [['hips', 1]];
    if (y < 1.1) { const t = (y - 0.98) / 0.12; return [['hips', 1 - t], ['spine', t]]; }
    if (y < 1.24) { const t = (y - 1.1) / 0.14; return [['spine', 1 - t], ['chest', t]]; }
    if (y < 1.46) return [['chest', 1]];
    return [['chest', 0.6], ['neck', 0.4]];
  };
  const jacket = style === 'jacket';
  const torsoColor = (x, y, z) => {
    if (y < 0.986) return bottom;                                     // trousers / skirt top
    if (y < 1.024) return belt;                                        // belt
    if (y < 1.045) return hexMul(top, 0.9);                            // hem
    return top;
  };
  add(loft(torsoRings, SEG, { p: 2.3, cuts: [0.986, 1.024, 1.045] }), { mat: 'cloth', colorFn: torsoColor, weightFn: torsoW });
  // belt buckle, back pockets and a jacket zip as real pieces rather than painted lines
  if (!skirt) {
    add(new THREE.BoxGeometry(0.036, 0.03, 0.006), { mat: 'gloss', m: M4(0, 1.005, 0.093 * sz + 0.002), color: 0xb8b4a8, bone: 'hips' });
    if (hi) for (const s of [1, -1]) add(new THREE.BoxGeometry(0.07, 0.075, 0.004), { mat: 'cloth', m: M4(s * 0.075 * sx, 0.925, -0.117 * sz, 0.12, s * 0.25, 0), color: hexMul(bottom, 0.93), bone: 'hips' });
  }
  if (jacket && hi) add(new THREE.BoxGeometry(0.006, 0.4, 0.004), { mat: 'gloss', m: M4(0, 1.245, 0.122 * sz, -0.07), color: 0x8a8a8a, weightFn: (x, y) => torsoW(x, y) });
  if (hi) {   // chest pocket on jackets and long shirts, a crew neck on tees
    if (style === 'long') add(new THREE.BoxGeometry(0.075, 0.08, 0.006), { mat: 'cloth', m: M4(0.075 * sx, 1.3, 0.116 * sz, -0.05), color: topSeam, bone: 'chest' });
  }
  if (skirt) add(loft([{ t: 0.58, w: 0.25 * sx, f: 0.16 * sz, b: 0.17 * sz }, { t: 0.62, w: 0.245 * sx, f: 0.155 * sz, b: 0.165 * sz }, { t: 0.8, w: 0.2 * sx, f: 0.12 * sz, b: 0.14 * sz }, { t: 0.99, w: 0.15 * sx, f: 0.085 * sz, b: 0.1 * sz }], SEG, { capEnds: false }),
    { mat: 'cloth', colorFn: (x, y) => y < 0.6 ? hexMul(bottom, 0.85) : bottom, bone: 'hips' });
  if (L.badge && hi) add(new THREE.BoxGeometry(0.036, 0.046, 0.01), { mat: 'gloss', m: M4(0.085 * bw, 1.34, 0.118 * sz), color: 0xf2c94c, bone: 'chest' });
  if (L.badge && hi) for (const s of [1, -1]) add(new THREE.BoxGeometry(0.05, 0.012, 0.004), { mat: 'cloth', m: M4(s * 0.12 * bw, 1.425, 0.06, 0, 0, s * 0.15), color: 0x1b2440, bone: 'chest' });
  if (L.holster) add(loft([{ t: 0.86, w: 0.024, f: 0.035, b: 0.035 }, { t: 1.0, w: 0.028, f: 0.04, b: 0.04 }], S(8, 4), { p: 3 }), { mat: 'gloss', m: M4(-0.19 * bw, 0, 0.02), color: 0x141414, bone: 'hips' });
  if (L.belt && L.badge) add(loft([{ t: 0.985, w: 0.17 * sx, f: 0.1 * sz, b: 0.105 * sz }, { t: 1.03, w: 0.165 * sx, f: 0.098 * sz, b: 0.1 * sz }], SEG, { capEnds: false }), { mat: 'gloss', color: 0x111111, bone: 'hips' });

  // Collar: a rolled crew neck, or a jacket collar that stands up at the back.
  if (jacket) add(new THREE.TorusGeometry(0.078, 0.016, S(6, 3), S(18, 8)), { mat: 'cloth', m: M4(0, 1.482, -0.004, Math.PI / 2 - 0.35, 0, 0, sx, 1, 0.95), color: top, weightFn: () => [['chest', 0.7], ['neck', 0.3]] });
  else add(new THREE.TorusGeometry(0.066, 0.008, S(5, 3), S(16, 8)), { mat: 'cloth', m: M4(0, 1.48, 0.004, Math.PI / 2 - 0.2, 0, 0, sx * 1.05, 1, 0.9), color: style === 'long' && L.badge ? top : topSeam, weightFn: () => [['chest', 0.7], ['neck', 0.3]] });
  // Bust (clothed, subtle).

  // ------------------------------- LEGS -------------------------------
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R', lx = s * 0.095, UL = 'upperLeg_' + side, LL = 'lowerLeg_' + side, FT = 'foot_' + side;
    const k = bw;
    // thigh: quads in front, hamstrings behind, tapering into the knee
    const thigh = [[0.47, 0.054, 0.056, 0.05], [0.52, 0.058, 0.06, 0.055], [0.6, 0.068, 0.07, 0.066], [0.7, 0.078, 0.078, 0.076], [0.8, 0.085, 0.084, 0.086], [0.88, 0.088, 0.086, 0.092], [0.96, 0.088, 0.084, 0.092]]
      .map(([t, w, f, b]) => ({ t, w: w * k * (fem ? 1.04 : 1), f: f * k, b: b * k, x0: lx + s * 0.004 * (t - 0.47) }));
    const legCloth = (x, y, z) => {
      if (skirt) return skin;
      if (shorts && y < 0.6) return y > 0.575 ? hexMul(bottom, 0.85) : skin;
      return bottom;
    };
    add(loft(thigh, SEG, { capEnds: false, cuts: shorts ? [0.575, 0.6] : [] }), { mat: skirt ? 'skin' : 'cloth', colorFn: legCloth, bone: UL,
      blends: [{ bone: 'hips', at: UL, dir: -1, len: 0.12 }, { bone: LL, at: LL, dir: 1, len: 0.06 }] });
    // shin and calf (the calf bulges behind)
    const bare = shorts || skirt;
    const calf = bare
      ? [[0.065, 0.038, 0.04, 0.036], [0.1, 0.037, 0.04, 0.038], [0.2, 0.044, 0.045, 0.05], [0.31, 0.052, 0.048, 0.068], [0.38, 0.054, 0.05, 0.066], [0.45, 0.053, 0.054, 0.056], [0.51, 0.054, 0.056, 0.05]]
      : [[0.065, 0.05, 0.05, 0.05], [0.11, 0.05, 0.05, 0.05], [0.2, 0.052, 0.052, 0.056], [0.31, 0.058, 0.055, 0.068], [0.38, 0.059, 0.056, 0.066], [0.45, 0.058, 0.058, 0.058], [0.51, 0.058, 0.06, 0.055]];
    const shin = calf.map(([t, w, f, b]) => ({ t, w: w * k, f: f * k, b: b * k, x0: lx }));
    add(loft(shin, SEG, { capEnds: false, cuts: [bare ? 0.12 : 0.09] }), { mat: bare ? 'skin' : 'cloth',
      colorFn: (x, y, z) => bare ? (y < 0.12 ? 0xf0f0f0 : skin) : (y < 0.09 ? hexMul(bottom, 0.85) : bottom),
      bone: LL, blends: [{ bone: UL, at: LL, dir: -1, len: 0.06 }, { bone: FT, at: FT, dir: 1, len: 0.04 }] });
    if (bare) add(ell(0.045 * k, 0.045, 0.05 * k, S(10, 5), S(8, 4)), { mat: 'skin', m: M4(lx, 0.49, 0.012), color: skin, bone: LL, blends: [{ bone: UL, at: LL, dir: -1, len: 0.05 }] }); // kneecap
    // shoe: upper, sole and laces
    const shoe = [[-0.095, 0.03, 0.055, 0.001], [-0.085, 0.042, 0.08, 0.001], [-0.05, 0.047, 0.088, 0.001], [0.0, 0.048, 0.075, 0.001], [0.06, 0.052, 0.058, 0.001], [0.11, 0.05, 0.048, 0.001], [0.15, 0.042, 0.038, 0.001], [0.172, 0.026, 0.026, 0.001], [0.178, 0.01, 0.012, 0.001]]
      .map(([t, w, f, b]) => ({ t: t + 0.045, w, f, b, x0: lx, z0: 0.02 }));
    add(loft(shoe, S(14, 6), { axis: 'z', p: 2.6 }), { mat: 'gloss', color: L.shoes, bone: FT,
      blends: [{ bone: LL, at: FT, dir: -1, len: 0.03 }] });
    const sole = [[-0.098, 0.034, 0.012, 0.001], [-0.08, 0.046, 0.016, 0.001], [0.0, 0.05, 0.016, 0.001], [0.06, 0.055, 0.016, 0.001], [0.15, 0.046, 0.014, 0.001], [0.182, 0.02, 0.01, 0.001]]
      .map(([t, w, f, b]) => ({ t: t + 0.045, w, f, b, x0: lx, z0: 0.009 }));
    add(loft(sole, S(14, 6), { axis: 'z', p: 3.5 }), { mat: 'cloth', color: L.sole, bone: FT });
  }

  // ------------------------------- ARMS -------------------------------
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R', ax = s * 0.225;
    const UA = 'upperArm_' + side, FA = 'foreArm_' + side, HD = 'hand_' + side, FG = 'fingers_' + side, TH = 'thumb_' + side;
    const sleeveEnd = longSleeves ? 0.9 : 1.27;
    // upper arm: biceps in front, triceps behind
    const ua = [[1.13, 0.044, 0.044, 0.044], [1.17, 0.047, 0.048, 0.05], [1.24, 0.052, 0.058, 0.056], [1.31, 0.056, 0.058, 0.058], [1.37, 0.06, 0.06, 0.058], [1.41, 0.06, 0.06, 0.058], [1.44, 0.054, 0.056, 0.054], [1.462, 0.04, 0.046, 0.044], [1.474, 0.018, 0.026, 0.024]]
      .map(([t, w, f, b]) => ({ t, w: w * arm * (longSleeves ? 1.06 : 1), f: f * arm, b: b * arm, x0: ax - s * 0.022 * smooth(1.36, 1.47, t) * bw }));
    const uaBlend = { bone: UA, blends: [{ bone: 'chest', at: UA, dir: -1, len: 0.1 }, { bone: FA, at: FA, dir: 1, len: 0.05 }] };
    if (longSleeves) add(loft(ua, SEG), { mat: 'cloth', color: top, ...uaBlend });
    else {   // bare arm below a T-shirt sleeve that stands a little proud of it
      const cut = (lo, hi, k) => { const r = ua.filter(q => q.t > lo && q.t < hi); for (const t of [lo, hi]) { const j = ua.findIndex(q => q.t >= t); if (j > 0 && ua[j].t > t && t > ua[0].t) { const a = ua[j - 1], b = ua[j], u = (t - a.t) / (b.t - a.t); r.push({ t, w: a.w + (b.w - a.w) * u, f: a.f + (b.f - a.f) * u, b: a.b + (b.b - a.b) * u, x0: a.x0 + (b.x0 - a.x0) * u }); } }
        r.sort((p, q) => p.t - q.t); if (lo <= ua[0].t) r.unshift(ua[0]); if (hi >= ua[ua.length - 1].t) r.push(ua[ua.length - 1]);
        return r.map(q => ({ ...q, w: q.w * k, f: q.f * k, b: q.b * k })); };
      add(loft(cut(0, sleeveEnd + 0.02, 1), SEG, { capEnds: false }), { mat: 'skin', color: skin, ...uaBlend });
      add(loft(cut(sleeveEnd, 2, 1.1), SEG, { capEnds: true, cuts: [sleeveEnd + 0.012] }), { mat: 'cloth', colorFn: (x, y) => y < sleeveEnd + 0.012 ? topSeam : top, ...uaBlend });
    }
    // forearm: thick below the elbow, slim at the wrist
    const fa = [[0.885, 0.03, 0.026, 0.026], [0.91, 0.033, 0.03, 0.03], [0.97, 0.04, 0.038, 0.036], [1.04, 0.046, 0.046, 0.042], [1.09, 0.047, 0.046, 0.045], [1.15, 0.045, 0.044, 0.044]]
      .map(([t, w, f, b]) => ({ t, w: w * arm * (longSleeves && t > 0.91 ? 1.15 : 1), f: f * arm * (longSleeves && t > 0.91 ? 1.15 : 1), b: b * arm * (longSleeves && t > 0.91 ? 1.15 : 1), x0: ax }));
    add(loft(fa, SEG, { capEnds: false, cuts: longSleeves ? [0.91, 0.93] : [] }), { mat: longSleeves ? 'cloth' : 'skin', colorFn: (x, y) => longSleeves && y > 0.91 ? (y < 0.93 ? topSeam : top) : skin, bone: FA,
      blends: [{ bone: UA, at: FA, dir: -1, len: 0.05 }, { bone: HD, at: HD, dir: 1, len: 0.03 }] });
    if (longSleeves) add(loft([{ t: 0.895, w: 0.038 * arm, f: 0.035, b: 0.035, x0: ax }, { t: 0.915, w: 0.038 * arm, f: 0.035, b: 0.035, x0: ax }], S(12, 6), { capEnds: false }), { mat: 'skin', color: skin, bone: FA });
    if (hi) {
      // palm and back of the hand, fingers as capsules, thumb
      add(ell(0.017, 0.046, 0.04, 10, 8), { mat: 'skin', m: M4(ax, 0.846, 0.004), colorFn: (x, y) => y > 0.875 ? skin : warm, bone: HD, blends: [{ bone: FA, at: HD, dir: -1, len: 0.02 }] });
      [[0.052, -0.026], [0.064, -0.009], [0.07, 0.009], [0.06, 0.026]].forEach(([len, fz], i) =>
        add(capsule(i === 3 ? 0.0075 : 0.0085, len - 0.016, 6), { mat: 'skin', m: M4(ax + s * 0.002, 0.806 - len / 2, fz), color: skin, bone: FG }));
      add(capsule(0.0095, 0.03, 6), { mat: 'skin', m: M4(ax - s * 0.004, 0.84, 0.044, 0.45), color: skin, bone: TH });
    } else {
      add(ell(0.018, 0.075, 0.038, 6, 5), { mat: 'skin', m: M4(ax, 0.82, 0.004), color: skin, bone: HD });
    }
  }

  // ------------------------------- NECK -------------------------------
  const neckW = (x, y) => y < 1.5 ? [['chest', 0.5], ['neck', 0.5]] : y > 1.57 ? [['neck', 0.5], ['head', 0.5]] : [['neck', 1]];
  add(loft([{ t: 1.44, w: 0.07 * (fem ? 0.9 : 1), f: 0.06, b: 0.064, z0: -0.008 }, { t: 1.52, w: 0.06 * (fem ? 0.88 : 1), f: 0.054, b: 0.058, z0: -0.008 }, { t: 1.6, w: 0.058 * (fem ? 0.88 : 1), f: 0.05, b: 0.058, z0: -0.012 }], SEG, { capEnds: false }),
    { mat: 'skin', color: skin, weightFn: neckW });
  if (!fem && hi) add(ell(0.009, 0.011, 0.006, 6, 5), { mat: 'skin', m: M4(0, 1.525, 0.05), color: skin, weightFn: neckW });

  // ------------------------------- HEAD -------------------------------
  const headBone = { bone: 'head' };
  const [HX, HY, HZ] = HEAD_C;
  const warmZone = (x, y, z) => {   // cheeks, nose tip and ears run a little warmer
    const lx = x - HX, ly = y - HY, lz = z - HZ;
    const ch = Math.max(0, 1 - Math.hypot(Math.abs(lx) - 0.045, ly + 0.012, lz - 0.075) / 0.03);
    const no = Math.max(0, 1 - Math.hypot(lx, ly + 0.018, lz - 0.115) / 0.02);
    return hexMix(skin, warm, Math.min(1, ch * 0.8 + no));
  };
  add(sculpt(S(36, 14), S(28, 10), (x, y, z) => { const [a, b, c] = headPoint(x, y, z, fem); return [a + HX, b + HY, c + HZ]; }),
    { mat: 'skin', colorFn: warmZone, ...headBone });
  if (hi) {
    // eyes: white, iris and pupil, with lids
    for (const s of [1, -1]) {
      const e = hp(s * 0.37, 0.14, 0.92, fem); e.z -= 0.0055;
      add(sculpt(12, 8, (x, y, z) => [e.x + x * 0.0122, e.y + y * 0.0122, e.z + z * 0.0122]), { mat: 'gloss', color: 0xdcd5ca, flat: true, ...headBone });
      add(sculpt(12, 6, (x, y, z) => [e.x + x * 0.0124, e.y + y * 0.0124, e.z + z * 0.0124], (a, b, c) => a[2] > 0.72 && b[2] > 0.72 && c[2] > 0.72),
        { mat: 'gloss', color: hexMul(L.eyes ?? 0x3b2a1e, 0.8), flat: true, ...headBone });
      add(sculpt(12, 6, (x, y, z) => [e.x + x * 0.0126, e.y + y * 0.0126, e.z + z * 0.0126], (a, b, c) => a[2] > 0.93 && b[2] > 0.93 && c[2] > 0.93),
        { mat: 'gloss', color: 0x0a0a0a, flat: true, ...headBone });
      // upper lid (covers the top third of the eye) and a softer lower lid
      add(sculpt(14, 8, (x, y, z) => [e.x + x * 0.0138, e.y + y * 0.0138, e.z + z * 0.0138], (a, b, c) => a[1] > 0.38 && b[1] > 0.38 && c[1] > 0.38 && a[2] > -0.2),
        { mat: 'skin', colorFn: (x, y, z) => z > e.z + 0.011 && y < e.y + 0.008 ? 0x1c1612 : skinDark, ...headBone });
      add(sculpt(14, 8, (x, y, z) => [e.x + x * 0.0133, e.y + y * 0.0133, e.z + z * 0.0133], (a, b, c) => a[1] < -0.7 && b[1] < -0.7 && c[1] < -0.7 && a[2] > 0),
        { mat: 'skin', color: skin, ...headBone });
      // eyebrow: a tapered arc of short strokes
      for (let i = 0; i < 4; i++) {
        const u = i / 3, b = hp(s * (0.18 + 0.42 * u), 0.33 + 0.05 * Math.sin(u * Math.PI) - 0.03 * u, 0.93, fem);
        add(ell(0.0105, fem ? 0.0017 : 0.0023, 0.0018, 6, 4), { mat: 'hair', m: M4(b.x, b.y, b.z + 0.002, 0, s * 0.3 * u, -s * (0.25 * u - 0.1)), color: hexMix(hexMul(hk, 0.85), skin, 0.25), flat: true, ...headBone });
      }
      // ear: rim and bowl
      const ea = hp(s * 1, 0.04, -0.06, fem);
      add(new THREE.TorusGeometry(0.019, 0.0055, 6, 12, Math.PI * 1.55), { mat: 'skin', m: M4(ea.x + s * 0.004, ea.y, ea.z, 0, s * Math.PI / 2 - s * 0.25, -Math.PI * 0.32, 1, 1.35, 1), color: warm, ...headBone });
      add(ell(0.006, 0.02, 0.014, 8, 6), { mat: 'skin', m: M4(ea.x + s * 0.002, ea.y - 0.002, ea.z), color: hexMul(warm, 0.85), ...headBone });
    }
    // nose: bridge, tip and nostril wings
    const nb = hp(0, 0.1, 1, fem), nt = hp(0, -0.17, 1, fem);
    const tip = new THREE.Vector3(nt.x, nt.y + 0.006, nt.z + (fem ? 0.011 : 0.013));
    const mid = nb.clone().lerp(tip, 0.5), len = nb.distanceTo(tip), tilt = Math.atan2(tip.z - nb.z, nb.y - tip.y);
    add(capsule(fem ? 0.005 : 0.0058, len, 6), { mat: 'skin', m: M4(mid.x, mid.y, mid.z - 0.004, tilt, 0, 0, 1, 1, 0.85), color: skin, ...headBone });
    add(ell(0.0088, 0.0085, 0.009, 10, 8), { mat: 'skin', m: M4(tip.x, tip.y, tip.z - 0.003), colorFn: warmZone, ...headBone });
    for (const s of [1, -1]) add(ell(0.0065, 0.0055, 0.007, 8, 6), { mat: 'skin', m: M4(tip.x + s * 0.0085, tip.y - 0.003, tip.z - 0.009), color: hexMul(skin, 0.94), ...headBone });
    // mouth: upper and lower lip, and the line between
    const mo = hp(0, -0.43, 0.95, fem);
    add(capsule(fem ? 0.0045 : 0.0038, 0.026, 6), { mat: 'skin', m: M4(mo.x, mo.y + 0.0035, mo.z - 0.001, 0, 0, Math.PI / 2, 1, 1, 0.55), color: lips, ...headBone });
    add(capsule(fem ? 0.0055 : 0.0048, 0.02, 6), { mat: 'skin', m: M4(mo.x, mo.y - 0.0045, mo.z - 0.002, 0, 0, Math.PI / 2, 1, 1, 0.6), color: hexMul(lips, 1.08), ...headBone });
    add(new THREE.BoxGeometry(0.032, 0.0014, 0.003), { mat: 'skin', m: M4(mo.x, mo.y - 0.0005, mo.z + 0.0025), color: hexMul(lips, 0.45), flat: true, ...headBone });
  } else {
    for (const s of [1, -1]) { const e = hp(s * 0.37, 0.14, 0.92, fem); add(ell(0.01, 0.006, 0.006, 5, 4), { mat: 'gloss', m: M4(e.x, e.y, e.z), color: 0x1a1512, flat: true, ...headBone }); }
  }

  // ------------------------------- HAIR -------------------------------
  const hairShell = (thick, lift = 0, mask = scalp, noise = 0.004, seg = [S(36, 12), S(24, 8)]) => {
    add(sculpt(seg[0], seg[1], (x, y, z) => {
      const p = headPoint(x, y, z, fem), l = Math.hypot(...p) || 1;
      const edge = smooth(-0.1, 0.2, y - (-0.42 + 0.9 * ((z + 1) / 2) ** 1.6));
      const t = (thick + lift * Math.max(0, y) + noise * (vnoise(x * 6, y * 6, z * 6) - 0.3)) * (0.12 + 0.88 * edge);
      return [p[0] + p[0] / l * t + HX, p[1] + p[1] / l * t + HY, p[2] + p[2] / l * t + HZ];
    }, (a, b, c) => mask(...a, L.hairStyle) && mask(...b, L.hairStyle) && mask(...c, L.hairStyle)), { mat: 'hair', color: hk, ...headBone });
  };
  const beardMask = (ux, uy, uz) => uy < -0.02 && uz > -0.25 && !(Math.abs(ux) < 0.3 && uy > -0.62 && uy < -0.28 && uz > 0.8) && !(uy > -0.25 && Math.abs(ux) < 0.55 && uz > 0.6);
  const hat = (k, peaked) => {
    // crown that sits on the head, and a brim / visor
    add(sculpt(S(28, 12), S(14, 6), (x, y, z) => { const p = headPoint(x, y, z, fem), l = Math.hypot(...p); const t = 0.014 + (peaked ? 0.02 * Math.max(0, y) : 0.004); return [p[0] + p[0] / l * t + HX, p[1] + p[1] / l * t + HY + (peaked ? 0.012 : 0), p[2] + p[2] / l * t + HZ]; },
      (a, b, c) => [a, b, c].every(u => u[1] > 0.25 - 0.2 * u[2] * (u[2] < 0 ? 0.5 : 0) && (u[1] > 0.32 || true) && u[1] > 0.12 + 0.18 * Math.max(0, u[2]))),
      { mat: 'cloth', color: k, ...headBone });
    if (peaked) {
      add(loft([{ t: 1.719, w: 0.092, f: 0.112, b: 0.098, z0: 0.004 }, { t: 1.736, w: 0.093, f: 0.113, b: 0.099, z0: 0.004 }], S(20, 8), { capEnds: false }), { mat: 'gloss', color: 0x111111, ...headBone });
      add(sculpt(16, 6, (x, y, z) => [x * 0.085, y * 0.006 + 1.72, z * 0.06 + 0.11], (a, b, c) => a[2] > 0 && b[2] > 0 && c[2] > 0), { mat: 'gloss', m: M4(0, 0, 0, 0.22, 0, 0), color: 0x111111, ...headBone });
      if (hi) add(new THREE.BoxGeometry(0.026, 0.03, 0.008), { mat: 'gloss', m: M4(0, 1.759, 0.118), color: 0xf2c94c, ...headBone });
    } else {
      add(sculpt(16, 6, (x, y, z) => [x * 0.078, y * 0.005, z * 0.075], (a, b, c) => a[2] > 0 && b[2] > 0 && c[2] > 0), { mat: 'cloth', m: M4(0, 1.719, 0.1, 0.12, 0, 0), color: hexMul(k, 0.9), ...headBone });
    }
  };
  switch (L.hairStyle) {
    case 'short': hairShell(0.009, 0.012); break;
    case 'buzz': hairShell(0.0035, 0, scalp, 0.001); break;
    case 'long': {
      hairShell(0.012, 0.008);
      // a curtain of hair down the back to the shoulders, wider at the bottom
      const rings = [[1.694, 0.082, 0.02, 0.062], [1.624, 0.09, 0.01, 0.07], [1.544, 0.096, 0.005, 0.075], [1.464, 0.1, 0.004, 0.06], [1.404, 0.096, 0.003, 0.04], [1.4, 0.07, 0.002, 0.02]]
        .map(([t, w, f, b]) => ({ t, w, f, b, z0: -0.045 }));
      add(loft(rings, S(18, 8), { p: 2.4 }), { mat: 'hair', color: hk, weightFn: (x, y) => y > 1.52 ? [['head', 1]] : [['head', 0.6], ['neck', 0.4]] });
      // side locks framing the face
      for (const s of [1, -1]) add(capsule(0.016, 0.1, 6), { mat: 'hair', m: M4(s * 0.078, 1.594, 0.012, 0.08, 0, -s * 0.06, 1, 1, 0.75), color: hk, ...headBone });
      break;
    }
    case 'bun': hairShell(0.009, 0.006); add(sculpt(10, 8, (x, y, z) => [x * 0.046, 1.769 + y * 0.04, -0.08 + z * 0.044]), { mat: 'hair', color: hk, ...headBone }); break;
    case 'ponytail':
      hairShell(0.009, 0.006);
      add(ell(0.022, 0.018, 0.022, 8, 6), { mat: 'hair', m: M4(0, 1.684, -0.115), color: hexMul(hk, 0.8), ...headBone });
      add(capsule(0.024, 0.12, 8), { mat: 'hair', m: M4(0, 1.594, -0.14, 0.32), color: hk, weightFn: () => [['head', 0.7], ['neck', 0.3]] });
      break;
    case 'afro': hairShell(0.04, 0.02, (ux, uy, uz) => uy > -0.38 + 0.9 * ((uz + 1) / 2) ** 1.6 - 0.05 || (uy > 0.1 && Math.abs(ux) > 0.6), 0.016, [S(30, 12), S(22, 8)]); break;
    case 'cap': hairShell(0.007, 0, (ux, uy, uz, st) => scalp(ux, uy, uz, st) && uy < 0.4); hat(L.cap ?? L.inner, false); break;
    case 'police': hairShell(0.006, 0, (ux, uy, uz, st) => scalp(ux, uy, uz, st) && uy < 0.35); hat(L.cap ?? 0x1b2440, true); break;
    default: break; // bald
  }
  if (L.beard) {
    hairShell(0.005, 0, beardMask, 0.003, [S(36, 12), S(28, 10)]);
    if (hi) { const mo = hp(0, -0.36, 0.96, fem); add(capsule(0.0055, 0.034, 6), { mat: 'hair', m: M4(mo.x, mo.y, mo.z + 0.004, 0, 0, Math.PI / 2, 1, 1, 0.7), color: hk, ...headBone }); }
  }

  // ------------------------------ ASSEMBLE ------------------------------
  const geo = new THREE.BufferGeometry();
  const all = { pos: [], nor: [], col: [], si: [], sw: [] };
  let start = 0;
  buf.forEach((b, gi) => {
    const n = b.pos.length / 3;
    for (const k in all) for (const v of b[k]) all[k].push(v);
    if (n) geo.addGroup(start, n, gi);
    start += n;
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(all.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(all.nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(all.col, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(all.si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(all.sw, 4));
  return geo;
}
