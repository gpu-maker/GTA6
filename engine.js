// engine.js — renderer, scene, lighting, sky, physics world, shared helpers,
// the global game state object and a tiny event bus that lets modules talk
// without importing each other.
import * as THREE from 'three';
import * as PHYS from './physics.js';

// ----------------------------- TUNABLES ------------------------------
export const ENGINE = {
  MAX_PIXEL_RATIO: 1.5,
  SHADOW_MAP: 2048,
  SHADOW_RANGE: 85,      // half-size of the sun's shadow box (m)
  FOG_NEAR: 160,
  FOG_FAR: 640,
  FOV: 62,
  GRAVITY: -18,
  PHYSICS_HZ: 60,
};

// Day/night: one in-game day lasts DAY.LENGTH real seconds. Time of day runs 0..1
// (0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset).
export const DAY = { LENGTH: 960, START: 0.6, SHADOW_MIN_ELEV: 0.3 };
export const env = { tod: DAY.START, night: 0, hour: 0 };

// Collision groups (bit flags). PROP = thin street furniture that blocks bodies but not the camera.
export const G = { STATIC: 1, PLAYER: 2, VEHICLE: 4, PED: 8, DEBRIS: 16, PROP: 32 };
export const UP = new THREE.Vector3(0, 1, 0);

// --------------------------- MATH HELPERS ----------------------------
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const damp = (k, dt) => 1 - Math.exp(-k * dt);
export function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
export function turnToward(a, b, step) { const d = wrapAngle(b - a); return Math.abs(d) <= step ? b : a + Math.sign(d) * step; }
export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

export function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
export function hash2(x, z, s) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(s | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function vnoise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s), c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
export function fbm(x, z, oct, s) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < oct; o++) { sum += amp * vnoise(x * f, z * f, s + o * 101); norm += amp; amp *= 0.5; f *= 2.03; }
  return sum / norm;
}
export function M4(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
}
// Merge [geometry, colorHex, matrix] parts into one flat-shaded, vertex-coloured geometry.
export function coloredGeo(parts) {
  const pos = [], cols = [];
  for (const [g0, hex, m] of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0.clone();
    if (m) g.applyMatrix4(m);
    const p = g.attributes.position.array, c = new THREE.Color(hex);
    for (let i = 0; i < p.length; i += 3) { pos.push(p[i], p[i + 1], p[i + 2]); cols.push(c.r, c.g, c.b); }
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  geo.userData.shared = true;
  return geo;
}

// ------------------------- RENDERER & SCENE --------------------------
export const canvas = document.getElementById('game');
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, ENGINE.MAX_PIXEL_RATIO));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
export const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

export const scene = new THREE.Scene();
export const SKY_TOP = new THREE.Color(0x3d8fe3), SKY_HORIZON = new THREE.Color(0xcfe4ef), SKY_GROUND = new THREE.Color(0x9fb8c6);
scene.background = SKY_HORIZON.clone();
scene.fog = new THREE.Fog(SKY_HORIZON.clone(), ENGINE.FOG_NEAR, ENGINE.FOG_FAR);
export const camera = new THREE.PerspectiveCamera(ENGINE.FOV, window.innerWidth / window.innerHeight, 0.1, 2600);

// Warm afternoon sun with a following shadow box + sky/ground fill.
export const SUN_DIR = new THREE.Vector3(-0.42, 0.85, 0.32).normalize();
export const hemi = new THREE.HemisphereLight(0xd6ebff, 0x6e604c, 1.4);
scene.add(hemi);
export const sun = new THREE.DirectionalLight(0xfff0d6, 2.5);
sun.castShadow = true;
sun.shadow.mapSize.set(ENGINE.SHADOW_MAP, ENGINE.SHADOW_MAP);
{
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -ENGINE.SHADOW_RANGE; sc.right = sc.top = ENGINE.SHADOW_RANGE; sc.near = 10; sc.far = 700;
  sc.updateProjectionMatrix();
}
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

// Sky and light colours for day, dusk/dawn and night; blended by sun height.
const PAL = {
  day: { top: 0x2470d2, hor: 0xa9cde8, gnd: 0x8aa3b5, sun: 0xfff0d6, sky: 0xcfe4ff, low: 0x6e604c },
  dusk: { top: 0x2d4f92, hor: 0xffa66e, gnd: 0x6b5a5a, sun: 0xffa060, sky: 0xffc9a8, low: 0x4a3c34 },
  night: { top: 0x040a18, hor: 0x16233c, gnd: 0x0b1018, sun: 0x9fb4ff, sky: 0x5a74b8, low: 0x1c1c26 },
};
const _ca = new THREE.Color(), _cb = new THREE.Color(), LIGHT_DIR = new THREE.Vector3();
function mix3(key, day, dusk, out) { _ca.setHex(PAL.night[key]).lerp(_cb.setHex(PAL.day[key]), day); return out.copy(_ca).lerp(_cb.setHex(PAL.dusk[key]), dusk); }
function updateDayNight() {
  env.tod = ((DAY.START + game.time / DAY.LENGTH) % 1 + 1) % 1;
  env.hour = env.tod * 24;
  const a = (env.tod - 0.25) * Math.PI * 2, el = Math.sin(a);   // a = 0 at sunrise (east, +x), π at sunset (west)
  SUN_DIR.set(Math.cos(a), el * 0.95, 0.32).normalize();
  const day = smoothstep(-0.1, 0.28, el), dusk = clamp(1 - Math.abs(el - 0.03) / 0.24, 0, 1) * 0.85;
  env.night = 1 - smoothstep(-0.12, 0.1, el);
  mix3('top', day, dusk, SKY_TOP); mix3('hor', day, dusk, SKY_HORIZON); mix3('gnd', day, dusk, SKY_GROUND);
  scene.fog.color.copy(SKY_HORIZON); scene.background.copy(SKY_HORIZON);
  mix3('sky', day, dusk, hemi.color); mix3('low', day, dusk, hemi.groundColor);
  hemi.intensity = lerp(0.45, 1.5, day);
  // the sun by day, a dim blue moon (opposite the sun) by night
  if (el > -0.04) { LIGHT_DIR.copy(SUN_DIR); sun.intensity = 3.2 * smoothstep(-0.04, 0.22, el); mix3('sun', day, dusk, sun.color); }
  else { LIGHT_DIR.set(-SUN_DIR.x, -SUN_DIR.y, SUN_DIR.z).normalize(); sun.intensity = 0.45 * env.night; sun.color.setHex(PAL.night.sun); }
  if (LIGHT_DIR.y < DAY.SHADOW_MIN_ELEV) { LIGHT_DIR.y = DAY.SHADOW_MIN_ELEV; LIGHT_DIR.normalize(); }   // no absurdly long shadows
}

// Keep the shadow box centred on a point, snapped to shadow-map texels to stop shimmering.
const _snap = new THREE.Vector3(), _lr = new THREE.Vector3(), _lu = new THREE.Vector3(), _lf = new THREE.Vector3();
export function updateSun(center) {
  updateDayNight();
  const texel = (2 * ENGINE.SHADOW_RANGE) / ENGINE.SHADOW_MAP;
  _lf.copy(LIGHT_DIR).negate();
  _lr.crossVectors(_lf, UP).normalize(); _lu.crossVectors(_lr, _lf);
  const a = Math.round(center.dot(_lr) / texel) * texel, b = Math.round(center.dot(_lu) / texel) * texel, c = center.dot(_lf);
  _snap.copy(_lr).multiplyScalar(a).addScaledVector(_lu, b).addScaledVector(_lf, c);
  sun.target.position.copy(_snap);
  sun.position.copy(_snap).addScaledVector(LIGHT_DIR, 300);
}

// Sky dome, always centred on the camera: gradient, sun halo and disc (bright
// enough to bloom), drifting procedural clouds lit by the sun, stars and a moon.
export const SKY = { CLOUD_COVER: 0.5, CLOUD_SPEED: 0.006, STARS: 0.9965 };
export const sky = new THREE.Mesh(
  new THREE.SphereGeometry(2200, 48, 24),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: SKY_TOP }, horizon: { value: SKY_HORIZON }, ground: { value: SKY_GROUND }, sunDir: { value: SUN_DIR },
      time: { value: 0 }, night: { value: 0 }, cover: { value: SKY.CLOUD_COVER }, speed: { value: SKY.CLOUD_SPEED }, starCut: { value: SKY.STARS } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 ground; uniform vec3 sunDir; uniform float time, night, cover, speed, starCut; varying vec3 vDir;
      float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float h31(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir); float h = d.y;
        vec3 c = h > 0.0 ? mix(horizon, top, pow(min(h * 1.6, 1.0), 0.75)) : mix(horizon, ground, min(-h * 6.0, 1.0));
        float s = max(dot(d, sunDir), 0.0), up = smoothstep(-0.12, 0.04, sunDir.y);
        vec3 sunCol = mix(vec3(1.0, 0.55, 0.3), vec3(1.0, 0.92, 0.78), smoothstep(0.0, 0.35, sunDir.y));
        c += sunCol * (pow(s, 6.0) * 0.16 + pow(s, 60.0) * 0.45) * up;          // halo
        float cov = 0.0;
        if (h > 0.0) {
          vec2 uv = d.xz / (h + 0.12) * 0.8 + vec2(time * speed, time * speed * 0.4);
          float n = fbm(uv * 1.4), n2 = fbm(uv * 1.4 + sunDir.xz * 0.06);
          cov = smoothstep(cover, cover + 0.28, n) * smoothstep(0.0, 0.22, h);
          float shade = clamp(1.0 - (n2 - n) * 3.5, 0.55, 1.15);              // darker on the side away from the sun
          vec3 cc = mix(vec3(0.97, 0.97, 1.0), horizon, 0.18) * shade;
          cc += sunCol * pow(s, 5.0) * 0.6 * up;                               // silver lining toward the sun
          cc = mix(cc, mix(top, vec3(0.08, 0.1, 0.16), 0.5), night * 0.9);
          c = mix(c, cc, cov * 0.92);
        }
        c += vec3(1.0, 0.96, 0.88) * smoothstep(0.99935, 0.99965, s) * 9.0 * up * (1.0 - cov);   // sun disc (blooms)
        if (night > 0.01 && h > 0.0) {                                          // stars
          vec3 q = d * 280.0, cell = floor(q); float r = h31(cell);
          if (r > starCut) { float tw = 0.6 + 0.4 * sin(time * 3.0 + r * 80.0); float dd = length(fract(q) - 0.5);
            c += vec3(0.85, 0.9, 1.0) * smoothstep(0.32, 0.0, dd) * tw * night * (1.0 - cov) * smoothstep(0.0, 0.25, h) * 2.0; }
        }
        vec3 md = normalize(vec3(-sunDir.x, -sunDir.y, sunDir.z)); float m = dot(d, md);  // moon
        c += vec3(0.85, 0.9, 1.0) * (smoothstep(0.99955, 0.99975, m) * 3.0 + pow(max(m, 0.0), 80.0) * 0.12) * night;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  })
);
sky.renderOrder = -10; sky.frustumCulled = false; sky.userData.noAO = true;
scene.add(sky);

// ------------------------------ PHYSICS ------------------------------
// Jolt Physics (see physics.js). Static scenery and thin props share the non-moving broad phase.
PHYS.setStaticGroups(G.STATIC | G.PROP);
export const world = new PHYS.World();
world.setGravity(0, ENGINE.GRAVITY, 0);
// Surface materials. Jolt combines two touching surfaces' friction as the geometric
// mean (sqrt(a * b)) and restitution as the larger of the two, so ground = 1 makes
// each value below the friction that material has against the ground.
export const PMAT = {
  ground: new PHYS.Material('ground', 1, 0),
  player: new PHYS.Material('player', 0, 0),                 // the capsule slides; movement code sets its speed
  ragdoll: new PHYS.Material('ragdoll', 0.49, 0.05),         // 0.7 against the ground
  grenade: new PHYS.Material('grenade', 0.16, 0.35),         // 0.4 against the ground, bouncy
  vehicle: new PHYS.Material('vehicle', 0.0625, 0.08),       // 0.25 against the ground (tyres are simulated separately)
};
export const RAY_STATIC = { collisionFilterMask: G.STATIC, skipBackfaces: true };
export const RAY_SOLID = { collisionFilterMask: G.STATIC | G.PROP, skipBackfaces: true };

// Raycast against the static world. Returns { dist, point, normal } or null.
const _rf = new PHYS.Vec3(), _rt = new PHYS.Vec3(), _rr = new PHYS.RaycastResult();
export function raycast(from, to, opts = RAY_SOLID) {
  _rf.set(from.x, from.y, from.z); _rt.set(to.x, to.y, to.z);
  world.raycastClosest(_rf, _rt, opts, _rr);
  if (!_rr.hasHit) return null;
  const p = _rr.hitPointWorld, n = _rr.hitNormalWorld;
  return { dist: _rr.distance, point: new THREE.Vector3(p.x, p.y, p.z), normal: new THREE.Vector3(n.x, n.y, n.z) };
}
// True when nothing solid (buildings, terrain) sits between a and b.
export function lineOfSight(a, b) {
  _rf.set(a.x, a.y, a.z); _rt.set(b.x, b.y, b.z);
  world.raycastClosest(_rf, _rt, RAY_STATIC, _rr);
  return !_rr.hasHit;
}

// --------------------------- GAME STATE & BUS ------------------------
// Shared, mutable state that systems read at runtime (filled in by main.js).
export const game = {
  started: false,
  player: null,      // Player
  rig: null,         // CameraRig
  arsenal: null,     // player's weapons
  aimTarget: null,   // humanoid currently under the crosshair while aiming
  time: 0,
  timeScale: 1,      // slowed while the weapon wheel is open
  shake: 0,          // camera shake intensity
};
const handlers = {};
export const bus = {
  on(evt, fn) { (handlers[evt] || (handlers[evt] = [])).push(fn); },
  emit(evt, data) { const list = handlers[evt]; if (list) for (const fn of list) fn(data); },
};
