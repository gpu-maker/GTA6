// city.js — procedural island city: terrain, roads, blocks, buildings, parks,
// beach and hills; chunk streaming with LOD + instancing; static colliders;
// the pedestrian navigation graph; and the city's points of interest.
import * as THREE from 'three';
import * as PHYS from './physics.js';
import {
  G, UP, clamp, lerp, smoothstep, pick, mulberry32, hash2, fbm, M4, coloredGeo,
  scene, maxAniso, world, PMAT,
} from './engine.js';

// ----------------------------- TUNABLES ------------------------------
export const CITY = {
  // Layout
  GRID: 12,              // blocks per side
  CELL: 80,              // road-centre to road-centre spacing (m)
  ROAD_W: 14,            // 4 lanes × 3.5 m
  SIDEWALK: 3.5,         // sidewalk width (m)
  CURB_H: 0.15,          // sidewalk / block height (m)
  WORLD_HALF: 800,       // island half-size (m)
  TERRAIN_RES: 8,        // heightfield cell size (m)
  WATER_Y: -0.5,
  SEED: 7331,
  // Streaming & performance
  CHUNK: 160,            // chunk size (m) — 2×2 city cells
  LOAD_RADIUS: 650,      // build chunks whose centre is closer than this
  UNLOAD_RADIUS: 760,
  LOD_DISTANCE: 300,     // switch to the low-detail chunk mesh beyond this
  PHYSICS_RADIUS: 280,   // chunk colliders are active inside this
  BUILD_BUDGET_MS: 6,    // per-frame time budget for building chunks
};

// ------------------------- DERIVED CONSTANTS -------------------------
export const { GRID, CELL, ROAD_W, SIDEWALK, CURB_H, CHUNK } = CITY;
export const WH = CITY.WORLD_HALF;
export const CITY_HALF = GRID * CELL / 2;               // 480
export const RH = ROAD_W / 2;                            // 7
export const CITY_EDGE = CITY_HALF + RH + SIDEWALK;      // 490.5 — outer sidewalk edge
export const FLAT_EDGE = CITY_EDGE + 10;                 // hills start rising here
const CITY_GROUND = CITY_HALF + 8;                       // terrain is not drawn inside this square
// Deterministic RNG for a grid coordinate, so a chunk rebuilds identically after unloading.
export const rngFor = (i, j, salt) => mulberry32(Math.floor(hash2(i, j, CITY.SEED + salt) * 4294967296));

// ------------------------------ TERRAIN ------------------------------
// One height function drives both the visible terrain and the physics heightfield.
function beachProfile(d) {               // d = metres east of the city's outer sidewalk
  if (d < 70) return -0.0045 * d;        // dry sand
  if (d < 150) return -0.315 - (d - 70) * 0.05;
  return Math.max(-7, -4.315 - (d - 150) * 0.015);
}
export function terrainHeight(x, z) {
  const dE = x - CITY_EDGE;
  const dHill = Math.max(-x - FLAT_EDGE, -z - FLAT_EDGE, z - FLAT_EDGE);
  let h = 0;
  if (dHill > 0) {
    const t = smoothstep(0, 230, dHill);
    const n = fbm(x * 0.0035 + 3.1, z * 0.0035 - 1.7, 4, 11);
    const ridge = 1 - Math.abs(fbm(x * 0.008, z * 0.008, 3, 23) * 2 - 1);
    let hh = t * (14 + 62 * n + 10 * ridge) + smoothstep(0, 40, dHill) * fbm(x * 0.03, z * 0.03, 2, 5) * 3;
    hh *= 1 - smoothstep(-80, 30, dE);    // hills melt into the beach on the east coast
    h += hh;
  }
  if (dE > 0) h += beachProfile(dE);
  const m = Math.max(Math.abs(x), Math.abs(z));
  const rim = smoothstep(WH - 150, WH - 15, m); // the island falls into the sea at its edges
  return h * (1 - rim) - 6 * rim;
}

// ------------------------------ ZONES --------------------------------
// Special blocks keyed "i,j". Later milestones add hospital, police and gun stores here.
export const SPECIAL = {
  '6,5': { type: 'plaza', name: 'Meridian Plaza', kind: 'Downtown' },
  '3,8': { type: 'park', name: 'Juniper Park', kind: 'Park' },
  '8,3': { type: 'park', name: 'Larkspur Commons', kind: 'Park' },
  '2,2': { type: 'park', name: 'Old Mill Green', kind: 'Park' },
  '9,9': { type: 'park', name: 'Harbor Lawn', kind: 'Park' },
  '4,6': { type: 'hospital', name: 'St. Halcyon Medical', kind: 'Hospital' },
  '8,7': { type: 'police', name: 'Meridian Police HQ', kind: 'Police' },
  '2,7': { type: 'gas', name: 'Sunspot Fuel', kind: 'Gas station' },
  '7,10': { type: 'gas', name: 'Sunspot Fuel', kind: 'Gas station' },
  '10,4': { type: 'gas', name: 'Sunspot Fuel', kind: 'Gas station' },
  '5,2': { type: 'guns', name: 'Iron & Lead Outfitters', kind: 'Gun store' },
  '9,5': { type: 'guns', name: 'Iron & Lead Outfitters', kind: 'Gun store' },
  '3,4': { type: 'guns', name: 'Iron & Lead Outfitters', kind: 'Gun store' },
  '6,8': { type: 'guns', name: 'Iron & Lead Outfitters', kind: 'Gun store' },
};
const ZONE_NAMES = {
  downtown: ['Glasshaven', 'Downtown'], midtown: ['Brickline', 'Midtown'], suburbs: ['Cedar Flats', 'Suburbs'],
  beachfront: ['Coral Strip', 'Beachfront'], beach: ['Saltbreak Beach', 'Coast'], hills: ['Ridgeback Hills', 'Hills'],
};
export const cellX0 = i => -CITY_HALF + i * CELL;     // x of the road centre on the cell's west edge
// Block rectangle (inside the curbs) and its lot (inside the sidewalk ring).
export function blockRect(i, j) {
  const x0 = cellX0(i) + RH, z0 = cellX0(j) + RH;
  return { x0, z0, x1: x0 + CELL - ROAD_W, z1: z0 + CELL - ROAD_W, lot: [x0 + SIDEWALK, z0 + SIDEWALK, x0 + CELL - ROAD_W - SIDEWALK, z0 + CELL - ROAD_W - SIDEWALK] };
}
export function cellZone(i, j) {
  const s = SPECIAL[i + ',' + j];
  if (s) return s.type;
  if (i === GRID - 1) return 'beachfront';
  const r = Math.hypot(cellX0(i) + CELL / 2, cellX0(j) + CELL / 2);
  if (r < 175) return 'downtown';
  if (r < 330) return 'midtown';
  return 'suburbs';
}
export function districtAt(x, z) {
  if (x > CITY_EDGE) return ZONE_NAMES.beach;
  if (Math.abs(x) > CITY_EDGE || Math.abs(z) > CITY_EDGE) return ZONE_NAMES.hills;
  const i = clamp(Math.floor((x + CITY_HALF) / CELL), 0, GRID - 1), j = clamp(Math.floor((z + CITY_HALF) / CELL), 0, GRID - 1);
  const s = SPECIAL[i + ',' + j];
  if (s) return [s.name, s.kind];
  return ZONE_NAMES[cellZone(i, j)];
}

// Ocean surrounds the island; it follows the camera so it reaches the horizon.
// Two layers of procedural ripples scroll across each other; the sky reflection
// and the sun's glint come from the standard material's lighting.
const texWaves = (() => {
  const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N), o = img.data, H = new Float32Array(N * N);
  const wav = [[3, 1, 0.5], [1, 4, 0.35], [5, -3, 0.25], [-7, 2, 0.15], [9, 8, 0.1], [-13, 5, 0.06]];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0; for (const [a, b, amp] of wav) v += amp * Math.sin((a * x + b * y) / N * Math.PI * 2 + a * 1.3);
    H[y * N + x] = v + (fbm(x / 9, y / 9, 3, 41) - 0.5) * 0.35;
  }
  const at = (x, y) => H[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * 2.2, dy = (at(x, y + 1) - at(x, y - 1)) * 2.2, l = Math.hypot(dx, dy, 1), i = (y * N + x) * 4;
    o[i] = (-dx / l * 0.5 + 0.5) * 255; o[i + 1] = (dy / l * 0.5 + 0.5) * 255; o[i + 2] = (1 / l * 0.5 + 0.5) * 255; o[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; t.repeat.set(220, 220); t.anisotropy = maxAniso;
  return t;
})();
const waterMat = new THREE.MeshStandardMaterial({ color: 0x0f4c6e, roughness: 0.07, metalness: 0.1, normalMap: texWaves, normalScale: new THREE.Vector2(0.9, 0.9), transparent: true, opacity: 0.9, envMapIntensity: 1.25 });
const waterTime = { value: 0 };
waterMat.onBeforeCompile = sh => {
  sh.uniforms.wTime = waterTime;
  sh.fragmentShader = 'uniform float wTime;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', `
    vec3 wn1 = texture2D(normalMap, vNormalMapUv + vec2(wTime * 0.012, wTime * 0.007)).xyz * 2.0 - 1.0;
    vec3 wn2 = texture2D(normalMap, vNormalMapUv * 0.63 + vec2(-wTime * 0.009, wTime * 0.011)).xyz * 2.0 - 1.0;
    vec3 mapN = normalize(vec3(wn1.xy + wn2.xy, wn1.z * wn2.z)); mapN.xy *= normalScale;
    normal = normalize(tbn * mapN);`);
};
waterMat.customProgramCacheKey = () => 'ocean';
export function updateWater(dt) { waterTime.value += dt; }
export const WATER_SNAP = 7000 / 220 * 3;   // move the ocean in whole ripple tiles so it never jumps
export const water = new THREE.Mesh(new THREE.PlaneGeometry(7000, 7000).rotateX(-Math.PI / 2), waterMat);
water.position.y = CITY.WATER_Y;
water.receiveShadow = true; water.userData.noAO = true;
scene.add(water);

// ---------------------- PROCEDURAL TEXTURES --------------------------
export function canvasTexture(w, h, draw, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
export function speckle(g, w, h, base, amount, n) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (let k = 0; k < n; k++) {
    const v = (Math.random() - 0.5) * amount;
    g.fillStyle = v > 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`;
    g.fillRect(Math.random() * w | 0, Math.random() * h | 0, 1 + (Math.random() * 2 | 0), 1 + (Math.random() * 2 | 0));
  }
}
// Straight road: 14 m across (u), 12 m along (v, repeats). Right-hand traffic, 2 lanes each way.
// Asphalt with aggregate, darker tyre tracks, a patch, hairline cracks and slightly worn paint.
function asphalt(g, w, h, seed) {
  speckle(g, w, h, '#474b52', 0.2, w * h / 14);
  const r = mulberry32(seed), m = w / 14;
  for (const lane of [1.75, 5.25, 8.75, 12.25]) for (const off of [-0.8, 0.8]) {      // tyre tracks
    const gr = g.createLinearGradient((lane + off - 0.35) * m, 0, (lane + off + 0.35) * m, 0);
    gr.addColorStop(0, 'rgba(20,22,26,0)'); gr.addColorStop(0.5, 'rgba(20,22,26,.16)'); gr.addColorStop(1, 'rgba(20,22,26,0)');
    g.fillStyle = gr; g.fillRect((lane + off - 0.35) * m, 0, 0.7 * m, h);
  }
  g.fillStyle = 'rgba(30,32,36,.35)'; g.fillRect(w * (0.15 + r() * 0.5), h * r() * 0.7, w * 0.12, h * 0.18);   // patch
  g.strokeStyle = 'rgba(18,18,20,.55)'; g.lineWidth = 1.2;
  for (let k = 0; k < 7; k++) { let x = r() * w, y = r() * h; g.beginPath(); g.moveTo(x, y); for (let i = 0; i < 6; i++) { x += (r() - 0.5) * 30; y += (r() - 0.3) * 22; g.lineTo(x, y); } g.stroke(); }
}
function wear(g, w, h, n) { for (let i = 0; i < n; i++) { g.fillStyle = `rgba(72,75,82,${0.25 + Math.random() * 0.5})`; g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 3, 1 + Math.random() * 3); } }
const texRoad = canvasTexture(512, 512, (g, w, h) => {
  asphalt(g, w, h, 7);
  const m = w / 14;
  g.fillStyle = '#ecebe4';
  g.fillRect(0.35 * m, 0, 0.15 * m, h); g.fillRect(w - 0.5 * m, 0, 0.15 * m, h);
  const dash = h * 3 / 12;
  g.fillRect(3.5 * m - 0.08 * m, 0, 0.16 * m, dash); g.fillRect(10.5 * m - 0.08 * m, 0, 0.16 * m, dash);
  g.fillStyle = '#f2c230';
  g.fillRect(7 * m - 0.32 * m, 0, 0.13 * m, h); g.fillRect(7 * m + 0.19 * m, 0, 0.13 * m, h);
  wear(g, w, h, 900);
});
// Road end cap (5 m): zebra crosswalk next to the intersection + stop line on the approaching half.
const texRoadCap = canvasTexture(512, 256, (g, w, h) => {
  asphalt(g, w, h, 11);
  const mu = w / 14, mv = h / 5, Y = vm => h - vm * mv;
  g.fillStyle = '#ecebe4';
  g.fillRect(0.35 * mu, 0, 0.15 * mu, h); g.fillRect(w - 0.5 * mu, 0, 0.15 * mu, h);
  for (let u = 0.75; u < 13.3; u += 1.1) g.fillRect(u * mu, Y(3.4), 0.6 * mu, 3.0 * mv);
  g.fillRect(7.25 * mu, Y(4.45), 6.3 * mu, 0.4 * mv);
  g.fillStyle = '#f2c230';
  g.fillRect(7 * mu - 0.32 * mu, 0, 0.13 * mu, Y(3.8)); g.fillRect(7 * mu + 0.19 * mu, 0, 0.13 * mu, Y(3.8));
  wear(g, w, h, 700);
}, false);
// Sidewalk slabs: 3 m tile with 1.5 m joints.
const texSidewalk = canvasTexture(256, 256, (g, w, h) => {
  speckle(g, w, h, '#d3cfc6', 0.12, 4000);
  for (let i = 0; i < 4; i++) {                                    // each slab a slightly different shade, a few stains
    g.fillStyle = `rgba(${i % 2 ? 255 : 0},${i % 2 ? 250 : 0},${i % 2 ? 240 : 0},.05)`; g.fillRect((i % 2) * w / 2, Math.floor(i / 2) * h / 2, w / 2, h / 2);
  }
  for (let k = 0; k < 3; k++) { const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30); gr.addColorStop(0, 'rgba(70,62,52,.08)'); gr.addColorStop(1, 'rgba(70,62,52,0)'); g.save(); g.translate(Math.random() * w, Math.random() * h); g.fillStyle = gr; g.fillRect(-30, -30, 60, 60); g.restore(); }
  g.fillStyle = 'rgba(60,55,50,.45)';
  g.fillRect(0, 0, w, 3); g.fillRect(0, h / 2, w, 3); g.fillRect(0, 0, 3, h); g.fillRect(w / 2, 0, 3, h);
});
// Punched windows: one bay (≈3 m) × one floor. White wall so vertex colour tints it.
const texWindows = canvasTexture(128, 128, (g, w, h) => {
  speckle(g, w, h, '#f4f2ed', 0.08, 500);
  const x0 = 22, x1 = 106, y0 = 30, y1 = 98;
  const gr = g.createLinearGradient(0, y0, 0, y1);
  gr.addColorStop(0, '#9cc0d6'); gr.addColorStop(0.45, '#56718a'); gr.addColorStop(1, '#2c3d50');
  g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(x0 - 4, y0 - 6, x1 - x0 + 8, 6);
  g.fillStyle = gr; g.fillRect(x0, y0, x1 - x0, y1 - y0);
  g.fillStyle = '#e4e9ec'; g.fillRect(63, y0, 3, y1 - y0); g.fillRect(x0, 60, x1 - x0, 3);
  g.fillStyle = '#ffffff'; g.fillRect(x0 - 5, y1, x1 - x0 + 10, 5);
});
// Curtain-wall glass: one 3 m bay × 3.6 m floor with a spandrel band.
const texGlass = canvasTexture(128, 128, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, w, h);
  gr.addColorStop(0, '#dcecf3'); gr.addColorStop(0.5, '#a8c6d6'); gr.addColorStop(1, '#86a9bd');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.18)';
  g.beginPath(); g.moveTo(20, 0); g.lineTo(55, 0); g.lineTo(5, 100); g.lineTo(-30, 100); g.fill();
  g.fillStyle = '#56687a'; g.fillRect(0, 104, w, 24);
  g.fillStyle = '#eef4f7'; g.fillRect(0, 0, 3, h); g.fillRect(0, 102, w, 3);
});

// Night versions: the same window layouts with warm lit panes (used as emissive maps).
const texWindowsLit = canvasTexture(128, 128, (g, w, h) => {
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  const gr = g.createLinearGradient(0, 30, 0, 98); gr.addColorStop(0, '#ffe2a0'); gr.addColorStop(1, '#d9902e');
  g.fillStyle = gr; g.fillRect(22, 30, 84, 68);
  g.fillStyle = '#000'; g.fillRect(63, 30, 3, 68); g.fillRect(22, 60, 84, 3);
});
const texGlassLit = canvasTexture(128, 128, (g, w, h) => {
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#b8d4ff'; g.fillRect(6, 8, 52, 86); g.fillStyle = '#ffd890'; g.fillRect(70, 8, 52, 86);
});
const texPool = canvasTexture(64, 64, (g, w, h) => {
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,214,150,0.9)'); gr.addColorStop(0.5, 'rgba(255,190,110,0.35)'); gr.addColorStop(1, 'rgba(255,170,90,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
}, false);

// Tangent-space normal map from a canvas's brightness (bright = raised).
function normalFrom(tex, strength) {
  const src = tex.image, w = src.width, h = src.height, d = src.getContext('2d').getImageData(0, 0, w, h).data;
  const H = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) H[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) / 255;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), out = g.createImageData(w, h), o = out.data;
  const at = (x, y) => H[((y + h) % h) * w + ((x + w) % w)];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * w + x) * 4;
    o[i] = (-dx / l * 0.5 + 0.5) * 255; o[i + 1] = (dy / l * 0.5 + 0.5) * 255; o[i + 2] = (1 / l * 0.5 + 0.5) * 255; o[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = tex.wrapS; t.wrapT = tex.wrapT; t.anisotropy = maxAniso; t.colorSpace = THREE.NoColorSpace;
  return t;
}
// Roughness (green) + metalness (blue) map painted like the colour map.
function rmMap(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; t.anisotropy = maxAniso;
  return t;
}
const rmWindows = rmMap(128, 128, (g, w, h) => {
  g.fillStyle = 'rgb(0,230,0)'; g.fillRect(0, 0, w, h);          // masonry: rough, not metal
  g.fillStyle = 'rgb(0,18,120)'; g.fillRect(22, 30, 84, 68);       // panes: smooth, a little mirror
  g.fillStyle = 'rgb(0,120,40)'; g.fillRect(63, 30, 3, 68); g.fillRect(22, 60, 84, 3);
});
const rmGlass = rmMap(128, 128, (g, w, h) => {
  g.fillStyle = 'rgb(0,20,200)'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgb(0,150,60)'; g.fillRect(0, 104, w, 24); g.fillRect(0, 0, 3, h);
});
// Weathering for buildings: darker where walls meet the street, blotches and rain streaks.
const GRIME_NOISE = `varying vec3 vGW; varying vec3 vGN;
  float gh3(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(gh3(i), gh3(i + vec3(1,0,0)), f.x), mix(gh3(i + vec3(0,1,0)), gh3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(gh3(i + vec3(0,0,1)), gh3(i + vec3(1,0,1)), f.x), mix(gh3(i + vec3(0,1,1)), gh3(i + vec3(1,1,1)), f.x), f.y), f.z); }`;
export function weathered(mat, amount = 1) {
  mat.onBeforeCompile = sh => {
    sh.vertexShader = 'varying vec3 vGW; varying vec3 vGN;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 gw = vec4(transformed, 1.0); vec3 gn = objectNormal;
      #ifdef USE_INSTANCING
        gw = instanceMatrix * gw; gn = mat3(instanceMatrix) * gn;
      #endif
      vGW = (modelMatrix * gw).xyz; vGN = normalize(mat3(modelMatrix) * gn);`);
    sh.fragmentShader = GRIME_NOISE + '\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        float wall = 1.0 - smoothstep(0.35, 0.8, abs(vGN.y));
        float occ = mix(0.58, 1.0, smoothstep(0.12, 2.4, vGW.y));
        float n = vn3(vGW * 0.45) * 0.6 + vn3(vGW * 2.3) * 0.4;
        float streak = smoothstep(0.45, 0.95, vn3(vec3(vGW.x * 2.2 + vGW.z * 2.2, vGW.y * 0.05, 3.0)));
        float k = (0.9 + 0.16 * n) * mix(1.0, occ * (1.0 - 0.14 * streak), wall);
        diffuseColor.rgb *= mix(1.0, k, ${amount.toFixed(2)});
      }`);
  };
  mat.customProgramCacheKey = () => 'weathered' + amount;
  mat.userData.weathered = true;
  return mat;
}
// At night, light only some windows: each 3 m × 3.3 m cell of a facade gets its own
// on/off state and warmth from a hash of its position.
function litWindows(mat) {
  const prev = mat.userData.weathered ? mat.onBeforeCompile : null;   // reuse its varyings and noise
  mat.onBeforeCompile = sh => {
    if (prev) prev(sh);
    else {
      sh.vertexShader = 'varying vec3 vGW; varying vec3 vGN;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        vGW = (modelMatrix * vec4(transformed, 1.0)).xyz; vGN = normalize(mat3(modelMatrix) * objectNormal);`);
      sh.fragmentShader = GRIME_NOISE + '\n' + sh.fragmentShader;
    }
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        vec3 cell = floor(vec3(vGW.x / 3.0, vGW.y / 3.3, vGW.z / 3.0) + vGN * 0.3);
        float h = gh3(cell * 1.37 + 0.5);
        float on = step(0.42, h);
        vec3 tint = mix(vec3(1.0, 0.78, 0.5), vec3(0.75, 0.85, 1.0), step(0.85, h));   // a few cool-white offices
        totalEmissiveRadiance *= on * tint * (0.7 + 0.6 * fract(h * 13.7));
      }`);
  };
  const key = mat.customProgramCacheKey ? mat.customProgramCacheKey() : '';
  mat.customProgramCacheKey = () => key + 'lit';
  return mat;
}

// ----------------------------- MATERIALS -----------------------------
export const MAT = {
  plain: weathered(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.02 })),
  glass: litWindows(new THREE.MeshStandardMaterial({ vertexColors: true, map: texGlass, roughness: 1, metalness: 1, roughnessMap: rmGlass, metalnessMap: rmGlass, envMapIntensity: 1.35, emissive: 0xffffff, emissiveMap: texGlassLit, emissiveIntensity: 0 })),
  windows: litWindows(weathered(new THREE.MeshStandardMaterial({ vertexColors: true, map: texWindows, roughness: 1, metalness: 1, roughnessMap: rmWindows, metalnessMap: rmWindows, normalMap: normalFrom(texWindows, 2.2), normalScale: new THREE.Vector2(0.8, 0.8), emissive: 0xffffff, emissiveMap: texWindowsLit, emissiveIntensity: 0 }))),
  lampBulb: new THREE.MeshBasicMaterial({ color: 0xd9d4c4 }),
  lampPool: new THREE.MeshBasicMaterial({ map: texPool, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4 }),
  road: new THREE.MeshStandardMaterial({ vertexColors: true, map: texRoad, roughness: 0.88, metalness: 0, normalMap: normalFrom(texRoad, 3.5), normalScale: new THREE.Vector2(0.55, 0.55) }),
  roadCap: new THREE.MeshStandardMaterial({ vertexColors: true, map: texRoadCap, roughness: 0.88, metalness: 0, normalMap: normalFrom(texRoadCap, 3.5), normalScale: new THREE.Vector2(0.55, 0.55) }),
  sidewalk: new THREE.MeshStandardMaterial({ vertexColors: true, map: texSidewalk, roughness: 0.9, metalness: 0, normalMap: normalFrom(texSidewalk, 4), normalScale: new THREE.Vector2(0.7, 0.7) }),
  terrain: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }),
  instanced: weathered(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05 }), 0.5),
  unlit: new THREE.MeshBasicMaterial({ vertexColors: true }),   // shop roofs/ceilings: read as lit interiors
  character: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
};
const MAT_KEYS = ['plain', 'glass', 'windows', 'road', 'roadCap', 'sidewalk'];

// ------------------------------ PALETTES -----------------------------
export const col = hex => new THREE.Color(hex);
export const pal = arr => arr.map(col);
export const C = {
  white: col(0xffffff), curb: col(0x9e9b94), grass: col(0x6aa84f), park: col(0x5fa046), plaza: col(0xf3e9dc),
  asphalt: col(0x4c5058), sidewalkLo: col(0xbdb8ae), roof: col(0x80848c), roofDark: col(0x5d6168), stone: col(0xd8d2c4),
  wood: col(0xa5744a), woodDark: col(0x6b4a30), metal: col(0x3b4048), water: col(0x3fa7d6), unit: col(0xc8ccd2),
  red: col(0xe63946), yellow: col(0xf4c430), blue: col(0x1d6fd8), sand: col(0xe7d39c), white2: col(0xf2f2f2),
};
const GLASS = pal([0x7fd3e6, 0x79a9f5, 0xa9dcc9, 0xffd27a, 0xc3d2e0, 0x9be0ff, 0xf3a5b8, 0x8fe0c0]);
export const PODIUM = pal([0xe9e2d0, 0xd8d2c8, 0x3e4a55, 0xc98e5a, 0xf0ece4, 0x9aa6b2]);
const BRICK = pal([0xb5543c, 0xc9773f, 0xd9c5a0, 0x8fae9a, 0xe8dcc4, 0x6b7fa6, 0xa34b5a, 0xdea25b]);
const PASTEL = pal([0xffb3c1, 0x9be7d8, 0xfff1a8, 0xb9d7ff, 0xffd0a6, 0xd7c4ff, 0xa8f0b8]);
const HOUSE_WALL = pal([0xf4e8d0, 0xcfe3e8, 0xf6d6c9, 0xdfe8c8, 0xe9d8f0, 0xffffff, 0xf3e2a9, 0xbcd4c4]);
const HOUSE_ROOF = pal([0x9a4a3a, 0x5a5f6b, 0x7a4e33, 0x3e5060, 0xb5653f, 0x4a4a4a]);
const DOORS = pal([0x7a3e2a, 0x2b4a6f, 0xc0392b, 0x2f6b4f, 0xf2c14e]);
export const AWNING = pal([0xe63946, 0x2a9d8f, 0xf4a261, 0x264653, 0xe9c46a, 0x8338ec, 0xff6b4a]);
const UMBRELLA = pal([0xff6b4a, 0x27c4b5, 0xffc145, 0x7b5cff, 0xff4f9a]);

// -------------------------- GEOMETRY BUILDER -------------------------
// Builds flat-shaded, vertex-coloured triangle soup. Positions are stored relative to the
// chunk origin (better float precision); UVs may use world coordinates so tiling is seamless.
const Z2 = [0, 0];
const _ab = new THREE.Vector3(), _ac = new THREE.Vector3(), _n = new THREE.Vector3();
export class GeoBuilder {
  constructor(ox = 0, oz = 0) { this.ox = ox; this.oz = oz; this.p = []; this.n = []; this.uv = []; this.c = []; }
  get empty() { return this.p.length === 0; }
  tri(a, b, c, ta, tb, tc, k) {
    _ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    _ac.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _n.crossVectors(_ab, _ac).normalize();
    const ox = this.ox, oz = this.oz;
    this.p.push(a[0] - ox, a[1], a[2] - oz, b[0] - ox, b[1], b[2] - oz, c[0] - ox, c[1], c[2] - oz);
    this.n.push(_n.x, _n.y, _n.z, _n.x, _n.y, _n.z, _n.x, _n.y, _n.z);
    this.uv.push(ta[0], ta[1], tb[0], tb[1], tc[0], tc[1]);
    this.c.push(k.r, k.g, k.b, k.r, k.g, k.b, k.r, k.g, k.b);
  }
  quad(a, b, c, d, ta, tb, tc, td, k) { this.tri(a, b, c, ta, tb, tc, k); this.tri(a, c, d, ta, tc, td, k); }
  // Orientation-safe quad: flips winding so the face points away from `ctr`.
  quadO(a, b, c, d, k, ctr) {
    _ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); _ac.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _n.crossVectors(_ab, _ac);
    const mx = (a[0] + b[0] + c[0] + d[0]) / 4 - ctr[0], my = (a[1] + b[1] + c[1] + d[1]) / 4 - ctr[1], mz = (a[2] + b[2] + c[2] + d[2]) / 4 - ctr[2];
    if (_n.x * mx + _n.y * my + _n.z * mz < 0) this.quad(a, d, c, b, Z2, Z2, Z2, Z2, k);
    else this.quad(a, b, c, d, Z2, Z2, Z2, Z2, k);
  }
  triO(a, b, c, k, ctr) {
    _ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); _ac.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _n.crossVectors(_ab, _ac);
    const mx = (a[0] + b[0] + c[0]) / 3 - ctr[0], my = (a[1] + b[1] + c[1]) / 3 - ctr[1], mz = (a[2] + b[2] + c[2]) / 3 - ctr[2];
    if (_n.x * mx + _n.y * my + _n.z * mz < 0) this.tri(a, c, b, Z2, Z2, Z2, k); else this.tri(a, b, c, Z2, Z2, Z2, k);
  }
  toGeometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}
// One builder per material, merged into a single geometry with draw groups.
export class MultiBuilder {
  constructor(ox, oz) { this.ox = ox; this.oz = oz; this.parts = {}; }
  get(k) { return this.parts[k] || (this.parts[k] = new GeoBuilder(this.ox, this.oz)); }
  build() {
    const keys = MAT_KEYS.filter(k => this.parts[k] && !this.parts[k].empty);
    if (!keys.length) return null;
    let nv = 0; for (const k of keys) nv += this.parts[k].p.length / 3;
    const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), U = new Float32Array(nv * 2), Cc = new Float32Array(nv * 3);
    const g = new THREE.BufferGeometry();
    let o = 0;
    keys.forEach((k, idx) => {
      const b = this.parts[k], n = b.p.length / 3;
      P.set(b.p, o * 3); N.set(b.n, o * 3); U.set(b.uv, o * 2); Cc.set(b.c, o * 3);
      g.addGroup(o, n, idx); o += n;
    });
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
    g.setAttribute('color', new THREE.BufferAttribute(Cc, 3));
    return { geometry: g, materials: keys.map(k => MAT[k]) };
  }
}

// Horizontal quad facing up. uvScale → world-space tiling (metres per texture repeat).
export function topQuad(B, x0, z0, x1, z1, y, k, uvScale) {
  const uv = (x, z) => uvScale ? [x / uvScale, z / uvScale] : Z2;
  B.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], uv(x0, z1), uv(x1, z1), uv(x1, z0), uv(x0, z0), k);
}
// Axis-aligned box. o.facade = {pw, fh, base} maps window bays/floors onto the walls.
export function box(B, x0, y0, z0, x1, y1, z1, k, o = {}) {
  const f = o.facade;
  if (!o.noSides) {
    const faces = [
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], x1 - x0],
      [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], x1 - x0],
      [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], z1 - z0],
      [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], z1 - z0],
    ];
    for (const [a, b, c, d, w] of faces) {
      if (f) {
        const bays = Math.max(1, Math.round(w / f.pw)), v0 = (y0 - f.base) / f.fh, v1 = (y1 - f.base) / f.fh;
        B.quad(a, b, c, d, [0, v0], [bays, v0], [bays, v1], [0, v1], k);
      } else B.quad(a, b, c, d, Z2, Z2, Z2, Z2, k);
    }
  }
  if (!o.noTop) topQuad(o.topB || B, x0, z0, x1, z1, y1, o.topCol || k, o.topUV);
  if (o.bottom) B.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], Z2, Z2, Z2, Z2, o.bottomCol || k);
}
// Cylinder / cone sides (n segments) with optional top cap.
export function cyl(B, cx, cz, y0, y1, r0, r1, n, k, o = {}) {
  const ctr = [cx, (y0 + y1) / 2, cz];
  for (let s = 0; s < n; s++) {
    const a0 = s / n * Math.PI * 2 + (o.rot || 0), a1 = (s + 1) / n * Math.PI * 2 + (o.rot || 0);
    const p = (r, a, y) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
    const A = p(r0, a0, y0), Bp = p(r0, a1, y0), Cp = p(r1, a1, y1), D = p(r1, a0, y1);
    // inward faces orient away from a point far outside the wall instead of the axis
    const ref = o.inward ? [cx + Math.cos((a0 + a1) / 2) * 1e4, (y0 + y1) / 2, cz + Math.sin((a0 + a1) / 2) * 1e4] : ctr;
    if (r1 < 1e-4) B.triO(A, Bp, [cx, y1, cz], k, o.inward ? ref : [cx, y0, cz]);
    else B.quadO(A, Bp, Cp, D, k, ref);
    if (o.cap && r1 > 1e-4) B.triO(D, Cp, [cx, y1, cz], o.capCol || k, [cx, y1 - 1, cz]);
  }
}
// Flat ring (annulus) facing up.
export function ring(B, cx, cz, y, r0, r1, n, k) {
  for (let s = 0; s < n; s++) {
    const a0 = s / n * Math.PI * 2, a1 = (s + 1) / n * Math.PI * 2;
    B.quadO([cx + Math.cos(a0) * r0, y, cz + Math.sin(a0) * r0], [cx + Math.cos(a1) * r0, y, cz + Math.sin(a1) * r0],
      [cx + Math.cos(a1) * r1, y, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y, cz + Math.sin(a0) * r1], k, [cx, y - 1, cz]);
  }
}
// Gable roof. axis = ridge direction ('x' or 'z'); oh = overhang.
export function gable(B, x0, z0, x1, z1, y, h, axis, oh, roofK, wallK) {
  const along = axis === 'x';
  const P = (a, yy, b) => along ? [a, yy, b] : [b, yy, a];
  const a0 = along ? x0 : z0, a1 = along ? x1 : z1, b0 = along ? z0 : x0, b1 = along ? z1 : x1, bm = (b0 + b1) / 2;
  const ctr = P((a0 + a1) / 2, y, bm), below = P((a0 + a1) / 2, y + h + 5, bm);
  B.quadO(P(a0 - oh, y, b0 - oh), P(a1 + oh, y, b0 - oh), P(a1 + oh, y + h, bm), P(a0 - oh, y + h, bm), roofK, ctr);
  B.quadO(P(a0 - oh, y, b1 + oh), P(a1 + oh, y, b1 + oh), P(a1 + oh, y + h, bm), P(a0 - oh, y + h, bm), roofK, ctr);
  // eave undersides, so the overhang is solid from below
  B.quadO(P(a0 - oh, y, b0 - oh), P(a1 + oh, y, b0 - oh), P(a1 + oh, y, b0), P(a0 - oh, y, b0), roofK, below);
  B.quadO(P(a0 - oh, y, b1), P(a1 + oh, y, b1), P(a1 + oh, y, b1 + oh), P(a0 - oh, y, b1 + oh), roofK, below);
  B.triO(P(a0, y, b0), P(a0, y, b1), P(a0, y + h, bm), wallK, ctr);
  B.triO(P(a1, y, b0), P(a1, y, b1), P(a1, y + h, bm), wallK, ctr);
}
// Oriented box (rotations in radians), used for sculptures, ramps and odd angles.
const _e = new THREE.Euler(), _m4 = new THREE.Matrix4(), _v = new THREE.Vector3();
export function obox(B, cx, cy, cz, hx, hy, hz, rx, ry, rz, k) {
  _m4.makeRotationFromEuler(_e.set(rx, ry, rz));
  const pt = (sx, sy, sz) => { _v.set(sx * hx, sy * hy, sz * hz).applyMatrix4(_m4); return [cx + _v.x, cy + _v.y, cz + _v.z]; };
  const ctr = [cx, cy, cz];
  const faces = [[[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1]],
    [[1, -1, -1], [1, -1, 1], [1, 1, 1], [1, 1, -1]], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
    [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]];
  for (const f of faces) B.quadO(pt(...f[0]), pt(...f[1]), pt(...f[2]), pt(...f[3]), k, ctr);
}

// ----------------------- SHARED INSTANCE MODELS ----------------------
// Small merged, vertex-coloured models drawn with InstancedMesh (trees, street lamps).
function palmGeo(segments, hi) {
  const parts = [];
  let x = 0, y = 0;
  for (let k = 0; k < segments; k++) {
    const a = 0.05 + 0.07 * k, L = 1.7;
    const dx = Math.sin(a) * L, dy = Math.cos(a) * L;
    parts.push([new THREE.CylinderGeometry(0.13, 0.17, L, hi ? 6 : 4), 0x9b7b52, M4(x + dx / 2, y + dy / 2, 0, 0, 0, -a)]);
    x += dx; y += dy;
  }
  if (hi) {
    for (let k = 0; k < 9; k++) {            // drooping fronds: three segments that bend further down
      let m = new THREE.Matrix4().makeTranslation(x, y, 0).multiply(new THREE.Matrix4().makeRotationY(k / 9 * Math.PI * 2 + (k % 2) * 0.2));
      [[0.15, 1.1, 0.62], [0.45, 1.0, 0.5], [0.7, 0.9, 0.3]].forEach(([bend, len, wd], i) => {
        m = m.clone().multiply(new THREE.Matrix4().makeRotationZ(-bend));
        parts.push([new THREE.BoxGeometry(len, 0.05, wd), [0x3f9a3a, 0x4fa844, 0x5bb24c][(k + i) % 3], m.clone().multiply(new THREE.Matrix4().makeTranslation(len / 2, 0, 0))]);
        m = m.multiply(new THREE.Matrix4().makeTranslation(len, 0, 0));
      });
    }
    parts.push([new THREE.IcosahedronGeometry(0.2, 0), 0x6b4a2a, M4(x + 0.15, y - 0.2, 0.1)]);
  } else {
    parts.push([new THREE.IcosahedronGeometry(1.0, 0), 0x4aa443, M4(x, y - 0.2, 0, 0, 0, 0, 2.4, 0.4, 2.4)]);
  }
  return coloredGeo(parts);
}
const shared = g => { g.userData.shared = true; return g; };   // never disposed with a chunk
// A lumpy foliage blob: an icosphere pushed in and out by a smooth function of
// position (so shared corners move together and faces never split).
function lobe(r, seed, detail = 1) {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), l = Math.hypot(x, y, z) || 1;
    const k = 1 + 0.22 * Math.sin(x * 3.1 + seed) * Math.cos(z * 2.7 - seed) + 0.12 * Math.sin(y * 4.3 + seed * 2);
    p.setXYZ(i, x * k, y * k * 0.86, z * k);
  }
  return g;
}
// Darken a merged model toward its underside (cheap self-shadowing for canopies).
function shadeByHeight(geo, y0, y1, lo = 0.55, hi = 1.12) {
  const p = geo.attributes.position, c = geo.attributes.color;
  for (let i = 0; i < p.count; i++) { const k = lo + (hi - lo) * smoothstep(y0, y1, p.getY(i)); c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k); }
  return geo;
}
const LEAF = [0x3f8a35, 0x4e9a3e, 0x5aa846, 0x467f32, 0x56a040];
function broadleafHi() {
  const parts = [
    [new THREE.CylinderGeometry(0.13, 0.24, 2.8, 8), 0x5f4330, M4(0, 1.4, 0)],
    [new THREE.CylinderGeometry(0.06, 0.1, 1.5, 5), 0x5f4330, M4(0.45, 2.9, 0.1, 0, 0, -0.7)],
    [new THREE.CylinderGeometry(0.06, 0.1, 1.4, 5), 0x5f4330, M4(-0.4, 2.8, -0.2, 0.4, 0, 0.75)],
  ];
  const L = [[0, 3.6, 0, 1.65], [0.95, 3.9, 0.3, 1.2], [-0.85, 3.75, -0.45, 1.15], [0.2, 4.55, -0.55, 1.1], [-0.3, 4.6, 0.6, 1.05], [0.75, 4.35, -0.75, 0.9], [-0.9, 4.2, 0.65, 0.85]];
  L.forEach(([x, y, z, r], k) => parts.push([lobe(r, k * 1.7), LEAF[k % LEAF.length], M4(x, y, z, 0, k, 0)]));
  return shadeByHeight(coloredGeo(parts), 2.4, 5.6);
}
function pineHi() {
  const parts = [[new THREE.CylinderGeometry(0.13, 0.24, 2.2, 7), 0x5e4029, M4(0, 1.1, 0)]];
  [[2.1, 2.2, 2.4], [1.75, 2.1, 3.45], [1.4, 1.9, 4.45], [1.0, 1.7, 5.35], [0.6, 1.3, 6.1]].forEach(([r, h, y], k) =>
    parts.push([new THREE.ConeGeometry(r, h, 9), [0x2c6334, 0x336f3b, 0x3a7a42, 0x41854a, 0x4a8f52][k], M4(0, y, 0, 0, k * 0.5, 0)]));
  return shadeByHeight(coloredGeo(parts), 1.6, 6.6, 0.6, 1.1);
}
const MODELS = {
  broadleaf: {
    hi: broadleafHi(),
    lo: coloredGeo([
      [new THREE.CylinderGeometry(0.15, 0.2, 2.6, 4), 0x6b4a2f, M4(0, 1.3, 0)],
      [new THREE.IcosahedronGeometry(1.95, 0), 0x55a03f, M4(0, 3.6, 0)],
    ]),
  },
  pine: {
    hi: pineHi(),
    lo: coloredGeo([
      [new THREE.CylinderGeometry(0.15, 0.2, 2, 4), 0x5e4029, M4(0, 1, 0)],
      [new THREE.ConeGeometry(1.9, 5, 5), 0x367a42, M4(0, 3.8, 0)],
    ]),
  },
  palm: { hi: palmGeo(4, true), lo: palmGeo(4, false) },
  lamp: {
    hi: coloredGeo([
      [new THREE.CylinderGeometry(0.18, 0.22, 0.45, 6), 0x2f343b, M4(0, 0.22, 0)],
      [new THREE.CylinderGeometry(0.07, 0.1, 6.5, 6), 0x3b4048, M4(0, 3.25, 0)],
      [new THREE.BoxGeometry(0.1, 0.1, 1.8), 0x3b4048, M4(0, 6.38, 0.85)],
      [new THREE.BoxGeometry(0.42, 0.14, 0.7), 0x2f343b, M4(0, 6.36, 1.7)],
    ]),
    bulb: shared(new THREE.BoxGeometry(0.34, 0.04, 0.58).translate(0, 6.28, 1.7)),
    pool: shared(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2).translate(0, 0.04, 1.9)),
  },
};

// Island heightfield: one Jolt height-field shape covering the whole island.
const HF_N = Math.round(2 * WH / CITY.TERRAIN_RES);
let hfData = null;
function hfHeight(gx, gz) { return hfData[gx][HF_N - gz]; } // grid indices measured from (-WH,-WH)
export function buildHeightfield() {
  const res = CITY.TERRAIN_RES;
  hfData = [];
  for (let i = 0; i <= HF_N; i++) {
    const row = new Array(HF_N + 1);
    for (let j = 0; j <= HF_N; j++) row[j] = terrainHeight(-WH + i * res, WH - j * res);
    hfData.push(row);
  }
  // Jolt wants a sample count that is a multiple of its block size (4): pad the far
  // edges by repeating the last row/column (they lie outside the island's walls).
  const n = Math.ceil((HF_N + 1) / 4) * 4, heights = new Float32Array(n * n);
  for (let gz = 0; gz < n; gz++) for (let gx = 0; gx < n; gx++) heights[gz * n + gx] = hfHeight(Math.min(gx, HF_N), Math.min(gz, HF_N));
  const body = new PHYS.Body({ mass: 0, type: PHYS.Body.STATIC, material: PMAT.ground, collisionFilterGroup: G.STATIC });
  body.addShape(new PHYS.Heightfield(heights, n, res, -WH, -WH));
  world.addBody(body);
  // invisible walls at the island's edge
  const walls = new PHYS.Body({ mass: 0, type: PHYS.Body.STATIC, collisionFilterGroup: G.STATIC });
  const e = WH - 12, t = 2;
  walls.addShape(new PHYS.Box(new PHYS.Vec3(t, 150, WH)), new PHYS.Vec3(e + t, 100, 0));
  walls.addShape(new PHYS.Box(new PHYS.Vec3(t, 150, WH)), new PHYS.Vec3(-e - t, 100, 0));
  walls.addShape(new PHYS.Box(new PHYS.Vec3(WH, 150, t)), new PHYS.Vec3(0, 100, e + t));
  walls.addShape(new PHYS.Box(new PHYS.Vec3(WH, 150, t)), new PHYS.Vec3(0, 100, -e - t));
  world.addBody(walls);
}

/* =====================================================================
   CITY GENERATION — everything below writes into a per-chunk context:
   ctx.hi (multi-material detailed mesh), ctx.lo (low-LOD mesh: plain/glass/windows only;
   ctx.loP is its plain part),
   ctx.terrain, ctx.shapes (physics boxes) and ctx.inst (instances).
   ===================================================================== */
function newCtx(ci, cj) {
  const ox = ci * CHUNK + CHUNK / 2, oz = cj * CHUNK + CHUNK / 2;
  return {
    ci, cj, ox, oz, x0: ci * CHUNK, z0: cj * CHUNK,
    hi: new MultiBuilder(ox, oz), lo: new MultiBuilder(ox, oz), terrain: new GeoBuilder(ox, oz),
    shapes: [], inst: { broadleaf: [], pine: [], palm: [], lamp: [] },
    ns: new GeoBuilder(ox, oz),   // unlit, shadowless geometry (shop roofs, so interiors stay bright)
    extras: [],                   // ready-made meshes (signs) in world coordinates
    get loP() { return this.lo.get('plain'); },
  };
}
export function shapeBox(ctx, x0, y0, z0, x1, y1, z1, prop = false) {
  ctx.shapes.push({ t: 'box', prop, x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, hz: (z1 - z0) / 2 });
}
export function shapeCyl(ctx, x, y0, z, r, h) { ctx.shapes.push({ t: 'cyl', x, y: y0 + h / 2, z, r, h }); }
// Solid box written to the detailed mesh, optionally to the low LOD and the physics body.
export function solid(ctx, x0, y0, z0, x1, y1, z1, k, o = {}) {
  const mk = o.mat || 'plain';
  box(ctx.hi.get(mk), x0, y0, z0, x1, y1, z1, k, { facade: o.facade, noTop: o.noTop, topB: mk !== 'plain' ? ctx.hi.get('plain') : null, topCol: o.topCol });
  if (o.lo) box(ctx.lo.get(mk), x0, y0, z0, x1, y1, z1, k, { facade: o.facade, noTop: o.noTop, topB: mk !== 'plain' ? ctx.loP : null, topCol: o.topCol });
  if (o.phys) shapeBox(ctx, x0, y0, z0, x1, y1, z1);
}
export function addTree(ctx, type, x, y, z, rng, s = 1, phys = true) {
  const sc = s * (0.85 + rng() * 0.35);
  const tint = [0.85 + rng() * 0.25, 0.88 + rng() * 0.2, 0.85 + rng() * 0.2];
  ctx.inst[type].push({ x, y, z, r: rng() * Math.PI * 2, s: sc, tint });
  if (phys) shapeBox(ctx, x - 0.25 * sc, y, z - 0.25 * sc, x + 0.25 * sc, y + 4 * sc, z + 0.25 * sc, true);
}
export function addLamp(ctx, x, y, z, rot) {
  ctx.inst.lamp.push({ x, y, z, r: rot, s: 1 });
  shapeBox(ctx, x - 0.13, y, z - 0.13, x + 0.13, y + 6.5, z + 0.13, true);
}

// ---------------------------- ROADS ----------------------------------
// Quad laid along a direction (ax, az). across = along rotated +90° about Y,
// which is also the side of the lanes heading back toward the segment start.
function roadQuad(B, cx, cz, ax, az, len, wid, v0, v1, k) {
  const qx = az, qz = -ax;
  const p = (s, t) => [cx + qx * (s - 0.5) * wid + ax * (t - 0.5) * len, 0, cz + qz * (s - 0.5) * wid + az * (t - 0.5) * len];
  B.quad(p(0, 0), p(0, 1), p(1, 1), p(1, 0), [0, v0], [0, v1], [1, v1], [1, v0], k);
}
function roadSegment(ctx, ax, az, bx, bz) {
  const L = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / L, dz = (bz - az) / L, CAP = 5;
  roadQuad(ctx.hi.get('roadCap'), ax + dx * CAP / 2, az + dz * CAP / 2, dx, dz, CAP, ROAD_W, 0, 1, C.white);
  roadQuad(ctx.hi.get('roadCap'), bx - dx * CAP / 2, bz - dz * CAP / 2, -dx, -dz, CAP, ROAD_W, 0, 1, C.white);
  roadQuad(ctx.hi.get('road'), (ax + bx) / 2, (az + bz) / 2, dx, dz, L - 2 * CAP, ROAD_W, 0, (L - 2 * CAP) / 12, C.white);
  const x0 = Math.min(ax, bx) - (dz ? RH : 0), x1 = Math.max(ax, bx) + (dz ? RH : 0);
  const z0 = Math.min(az, bz) - (dx ? RH : 0), z1 = Math.max(az, bz) + (dx ? RH : 0);
  topQuad(ctx.loP, x0, z0, x1, z1, 0, C.asphalt);
}
function intersection(ctx, x, z) {
  const B = ctx.hi.get('road');
  B.quad([x - RH, 0, z + RH], [x + RH, 0, z + RH], [x + RH, 0, z - RH], [x - RH, 0, z - RH], [0.07, 0], [0.19, 0], [0.19, 1.1], [0.07, 1.1], C.white);
  topQuad(ctx.loP, x - RH, z - RH, x + RH, z + RH, 0, C.asphalt);
}
// Raised sidewalk strip (used around the city's outer edge).
function sidewalkStrip(ctx, x0, z0, x1, z1) {
  box(ctx.hi.get('plain'), x0, 0, z0, x1, CURB_H, z1, C.curb, { noTop: true });
  topQuad(ctx.hi.get('sidewalk'), x0, z0, x1, z1, CURB_H, C.white, 3);
  topQuad(ctx.loP, x0, z0, x1, z1, CURB_H, C.sidewalkLo);
  shapeBox(ctx, x0, -0.5, z0, x1, CURB_H, z1);
  // lamps along the long side, arm toward the road
  const alongX = x1 - x0 > z1 - z0;
  const L = alongX ? x1 - x0 : z1 - z0;
  const roadSide = alongX ? (z0 < 0 ? 1 : -1) : (x0 < 0 ? 1 : -1); // road lies toward the city centre
  for (let t = 13; t < L - 5; t += 26) {
    if (alongX) addLamp(ctx, x0 + t, CURB_H, roadSide > 0 ? z1 - 0.7 : z0 + 0.7, roadSide > 0 ? 0 : Math.PI);
    else addLamp(ctx, roadSide > 0 ? x1 - 0.7 : x0 + 0.7, CURB_H, z0 + t, roadSide > 0 ? Math.PI / 2 : -Math.PI / 2);
  }
}

// Everything owned by cell (i, j): NW intersection, west + north road segments, outer strips, block.
function buildCell(ctx, i, j) {
  const x0 = cellX0(i), z0 = cellX0(j), S = SIDEWALK;
  intersection(ctx, x0, z0);
  if (j < GRID) roadSegment(ctx, x0, z0 + RH, x0, z0 + CELL - RH);
  if (i < GRID) roadSegment(ctx, x0 + RH, z0, x0 + CELL - RH, z0);
  const zA = z0 - RH - (j === 0 ? S : 0), zB = j < GRID ? z0 + CELL - RH : z0 + RH + S;
  if (i === 0) sidewalkStrip(ctx, x0 - RH - S, zA, x0 - RH, zB);
  if (i === GRID) sidewalkStrip(ctx, x0 + RH, zA, x0 + RH + S, zB);
  const xA = x0 - RH, xB = i < GRID ? x0 + CELL - RH : x0 + RH;
  if (j === 0) sidewalkStrip(ctx, xA, z0 - RH - S, xB, z0 - RH);
  if (j === GRID) sidewalkStrip(ctx, xA, z0 + RH, xB, z0 + RH + S);
  if (i < GRID && j < GRID) buildBlock(ctx, i, j);
}

// ---------------------------- BLOCKS ---------------------------------
// Other modules register builders for special block types (e.g. stores.js → 'gas').
export const blockBuilders = {};
function buildBlock(ctx, i, j) {
  const bx0 = cellX0(i) + RH, bx1 = bx0 + CELL - ROAD_W, bz0 = cellX0(j) + RH, bz1 = bz0 + CELL - ROAD_W;
  const S = SIDEWALK, H = CURB_H, zone = cellZone(i, j), rng = rngFor(i, j, 7);
  const lot = [bx0 + S, bz0 + S, bx1 - S, bz1 - S];
  const P = ctx.hi.get('plain'), SW = ctx.hi.get('sidewalk');
  shapeBox(ctx, bx0, -0.5, bz0, bx1, H, bz1);
  box(P, bx0, 0, bz0, bx1, H, bz1, C.curb, { noTop: true });
  // sidewalk ring
  topQuad(SW, bx0, bz0, bx1, lot[1], H, C.white, 3);
  topQuad(SW, bx0, lot[3], bx1, bz1, H, C.white, 3);
  topQuad(SW, bx0, lot[1], lot[0], lot[3], H, C.white, 3);
  topQuad(SW, lot[2], lot[1], bx1, lot[3], H, C.white, 3);
  // lot ground
  const grassy = zone === 'suburbs' || zone === 'park';
  const gk = zone === 'park' ? C.park : C.grass.clone().offsetHSL(0, 0, (rng() - 0.5) * 0.04);
  if (grassy) topQuad(P, lot[0], lot[1], lot[2], lot[3], H, gk);
  else topQuad(SW, lot[0], lot[1], lot[2], lot[3], H, zone === 'plaza' ? C.plaza : C.white, 3);
  topQuad(ctx.loP, bx0, bz0, bx1, bz1, H, grassy ? gk : C.sidewalkLo);

  // street furniture along the four sides (lamps face the road)
  const W = bx1 - bx0;
  const lampT = zone === 'suburbs' ? [20, 46] : [12, 33, 54];
  for (const t of lampT) {
    addLamp(ctx, bx0 + t, H, bz0 + 0.7, Math.PI);
    addLamp(ctx, bx0 + t, H, bz1 - 0.7, 0);
    addLamp(ctx, bx0 + 0.7, H, bz0 + t, -Math.PI / 2);
    addLamp(ctx, bx1 - 0.7, H, bz0 + t, Math.PI / 2);
  }
  if (zone !== 'suburbs' && zone !== 'park') {
    const type = zone === 'beachfront' ? 'palm' : 'broadleaf';
    for (const t of [22.5, 43.5]) {
      addTree(ctx, type, bx0 + t, H, bz0 + 1.5, rng, 0.75);
      addTree(ctx, type, bx0 + t, H, bz1 - 1.5, rng, 0.75);
      addTree(ctx, type, bx0 + 1.5, H, bz0 + t, rng, 0.75);
      addTree(ctx, type, bx1 - 1.5, H, bz0 + t, rng, 0.75);
    }
  }
  // fire hydrant on one corner
  const hx = rng() < 0.5 ? bx0 + 3 : bx1 - 3, hz = rng() < 0.5 ? bz0 + 1.1 : bz1 - 1.1;
  cyl(P, hx, hz, H, H + 0.65, 0.13, 0.11, 6, C.red, { cap: true });
  cyl(P, hx, hz, H + 0.65, H + 0.78, 0.08, 0.02, 6, C.red);

  switch (zone) {
    case 'downtown': genDowntown(ctx, lot, rng); break;
    case 'midtown': genMidtown(ctx, lot, rng, BRICK, 3, 10, false); break;
    case 'beachfront': genMidtown(ctx, lot, rng, PASTEL, 2, 5, true); break;
    case 'suburbs': genSuburb(ctx, lot, rng); break;
    case 'park': genPark(ctx, lot, rng); break;
    case 'plaza': genPlaza(ctx, lot, rng); break;
    default: if (blockBuilders[zone]) blockBuilders[zone](ctx, lot, rng, i, j);
  }
}

// Flat roof dressing: parapet, cornice, AC units, optional water tank.
function roofDressing(ctx, x0, z0, x1, z1, y, rng, k, tank) {
  const P = ctx.hi.get('plain'), t = 0.3, ph = 0.9, pk = k.clone().multiplyScalar(0.82);
  box(P, x0, y, z0, x1, y + ph, z0 + t, pk); box(P, x0, y, z1 - t, x1, y + ph, z1, pk);
  box(P, x0, y, z0 + t, x0 + t, y + ph, z1 - t, pk); box(P, x1 - t, y, z0 + t, x1, y + ph, z1 - t, pk);
  const n = 1 + Math.floor(rng() * 3);
  for (let u = 0; u < n; u++) {
    const ux = lerp(x0 + 3, x1 - 4, rng()), uz = lerp(z0 + 3, z1 - 4, rng());
    box(P, ux, y, uz, ux + 1.3, y + 1.0, uz + 1.8, C.unit);
  }
  if (tank && x1 - x0 > 10 && z1 - z0 > 10) {
    const tx = lerp(x0 + 4, x1 - 4, rng()), tz = lerp(z0 + 4, z1 - 4, rng());
    for (const [lx, lz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(P, tx + lx * 1.1 - 0.1, y, tz + lz * 1.1 - 0.1, tx + lx * 1.1 + 0.1, y + 2.2, tz + lz * 1.1 + 0.1, C.woodDark);
    cyl(P, tx, tz, y + 2.2, y + 4.6, 1.6, 1.6, 10, C.wood);
    cyl(P, tx, tz, y + 4.6, y + 5.5, 1.75, 0, 10, C.woodDark);
  }
}

function genDowntown(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot;
  const tall = 1 - smoothstep(30, 195, Math.hypot((x0 + x1) / 2, (z0 + z1) / 2));
  const mode = rng();
  if (mode < 0.3) tower(ctx, rng, x0, z0, x1, z1, tall, true);
  else if (mode < 0.65) {
    const t = lerp(0.4, 0.6, rng());
    if (rng() < 0.5) { const xm = lerp(x0, x1, t); tower(ctx, rng, x0, z0, xm, z1, tall); tower(ctx, rng, xm, z0, x1, z1, tall); }
    else { const zm = lerp(z0, z1, t); tower(ctx, rng, x0, z0, x1, zm, tall); tower(ctx, rng, x0, zm, x1, z1, tall); }
  } else {
    const xm = (x0 + x1) / 2, zm = (z0 + z1) / 2, skip = Math.floor(rng() * 6);
    const q = [[x0, z0, xm, zm], [xm, z0, x1, zm], [x0, zm, xm, z1], [xm, zm, x1, z1]];
    q.forEach((r, k) => {
      if (k === skip) { // pocket plaza with trees
        addTree(ctx, 'broadleaf', (r[0] + r[2]) / 2 - 5, CURB_H, (r[1] + r[3]) / 2, rng, 0.9);
        addTree(ctx, 'broadleaf', (r[0] + r[2]) / 2 + 5, CURB_H, (r[1] + r[3]) / 2 + 3, rng, 0.9);
        bench(ctx, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2 - 5, 0);
      } else tower(ctx, rng, r[0], r[1], r[2], r[3], tall * 0.85);
    });
  }
}
function tower(ctx, rng, x0, z0, x1, z1, tall, big = false) {
  const H = CURB_H, ins = 0.5 + rng() * 1.5;
  const px0 = x0 + ins, px1 = x1 - ins, pz0 = z0 + ins, pz1 = z1 - ins;
  const FH = 4, podH = (2 + Math.floor(rng() * 3)) * FH;
  const podK = pick(rng, PODIUM);
  solid(ctx, px0, H, pz0, px1, H + podH, pz1, podK, { mat: 'windows', facade: { pw: 3.2, fh: FH, base: H }, topCol: C.roof, lo: true, phys: true });
  const minSide = Math.min(px1 - px0, pz1 - pz0);
  if (minSide < 12) { roofDressing(ctx, px0, pz0, px1, pz1, H + podH, rng, podK, false); return; }
  const set = 2 + rng() * Math.max(0, minSide * 0.22 - 2);
  let tx0 = px0 + set, tx1 = px1 - set, tz0 = pz0 + set, tz1 = pz1 - set;
  const TF = 3.6, floors = Math.round(Math.max(22, 25 + rng() * 20 + tall * (55 + rng() * 80)) * (big ? 1.1 : 1) / TF);
  const glassK = pick(rng, GLASS), base = H + podH;
  const tierAt = rng() < 0.5 && minSide > 22 ? Math.round(floors * (0.55 + rng() * 0.2)) : 0;
  let top = base + floors * TF;
  const face = { pw: 3, fh: TF, base };
  if (tierAt) {
    const yT = base + tierAt * TF;
    solid(ctx, tx0, base, tz0, tx1, yT, tz1, glassK, { mat: 'glass', facade: face, topCol: C.roof, lo: true, phys: true });
    roofDressing(ctx, tx0, tz0, tx1, tz1, yT, rng, glassK.clone().lerp(C.white, 0.5), false);
    const s2 = 2.5 + rng() * 2;
    tx0 += s2; tx1 -= s2; tz0 += s2; tz1 -= s2;
    solid(ctx, tx0, yT, tz0, tx1, top, tz1, glassK, { mat: 'glass', facade: face, topCol: C.roof, lo: true, phys: true });
  } else {
    solid(ctx, tx0, base, tz0, tx1, top, tz1, glassK, { mat: 'glass', facade: face, topCol: C.roof, lo: true, phys: true });
  }
  // crown band + rooftop kit
  const crownK = glassK.clone().lerp(C.white, 0.65);
  solid(ctx, tx0 - 0.2, top - 0.6, tz0 - 0.2, tx1 + 0.2, top + 1.2, tz1 + 0.2, crownK, { noTop: true });
  roofDressing(ctx, tx0, tz0, tx1, tz1, top, rng, crownK, false);
  if (top > 115) {
    const ax = (tx0 + tx1) / 2, az = (tz0 + tz1) / 2;
    solid(ctx, ax - 0.25, top, az - 0.25, ax + 0.25, top + 18, az + 0.25, C.unit, { lo: true });
    solid(ctx, ax - 0.4, top + 18, az - 0.4, ax + 0.4, top + 18.8, az + 0.4, C.red);
  }
  // entrance canopy on the street side
  const side = Math.floor(rng() * 4), cw = 4;
  const cx = (px0 + px1) / 2, cz = (pz0 + pz1) / 2;
  const canopy = [[cx - cw, pz0 - 2, cx + cw, pz0], [cx - cw, pz1, cx + cw, pz1 + 2], [px0 - 2, cz - cw, px0, cz + cw], [px1, cz - cw, px1 + 2, cz + cw]][side];
  solid(ctx, canopy[0], H + 3.6, canopy[1], canopy[2], H + 3.9, canopy[3], C.metal);
}

function genMidtown(ctx, lot, rng, palette, fMin, fMax, beach) {
  const [x0, z0, x1, z1] = lot;
  const nx = 2 + (rng() < 0.5 ? 1 : 0), nz = 2 + (rng() < 0.5 ? 1 : 0);
  const cuts = (a, b, n) => { const r = [a]; for (let k = 1; k < n; k++) r.push(lerp(a, b, k / n) + (rng() - 0.5) * 5); r.push(b); return r; };
  const xs = cuts(x0, x1, nx), zs = cuts(z0, z1, nz);
  const H = CURB_H, P = ctx.hi.get('plain');
  for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) {
    const lx0 = xs[a], lx1 = xs[a + 1], lz0 = zs[b], lz1 = zs[b + 1];
    const street = { w: a === 0, e: a === nx - 1, n: b === 0, s: b === nz - 1 };
    if (rng() < 0.1 && (street.w || street.e || street.n || street.s)) { // parking lot
      topQuad(P, lx0 + 0.5, lz0 + 0.5, lx1 - 0.5, lz1 - 0.5, H + 0.03, C.asphalt);
      for (let x = lx0 + 3; x < lx1 - 2; x += 3) topQuad(P, x, lz0 + 2, x + 0.12, lz0 + 6.5, H + 0.06, C.white2);
      addTree(ctx, 'broadleaf', lx1 - 2.5, H, lz1 - 2.5, rng, 0.8);
      continue;
    }
    const ins = rng() * 1.2;
    const bx0 = lx0 + (street.w ? ins : 0.3), bx1 = lx1 - (street.e ? ins : 0.3), bz0 = lz0 + (street.n ? ins : 0.3), bz1 = lz1 - (street.s ? ins : 0.3);
    const FH = 3.4, floors = fMin + Math.floor(rng() * (fMax - fMin + 1)), top = H + floors * FH;
    const k = pick(rng, palette).clone().offsetHSL(0, 0, (rng() - 0.5) * 0.05);
    solid(ctx, bx0, H, bz0, bx1, top, bz1, k, { mat: 'windows', facade: { pw: 3, fh: FH, base: H }, topCol: C.roof, lo: true, phys: true });
    // cornice
    const ck = k.clone().lerp(C.white, 0.45);
    solid(ctx, bx0 - 0.25, top - 0.7, bz0 - 0.25, bx1 + 0.25, top - 0.25, bz1 + 0.25, ck);
    roofDressing(ctx, bx0, bz0, bx1, bz1, top, rng, k, !beach && rng() < 0.3);
    // shop awnings on street-facing walls
    const ak = pick(rng, AWNING), ah = H + 3.0;
    const aw = (u0, u1) => { const m = (u0 + u1) / 2, half = Math.min(5, (u1 - u0) * 0.35); return [m - half, m + half]; };
    if (street.n && rng() < 0.7) { const [u0, u1] = aw(bx0, bx1); solid(ctx, u0, ah, bz0 - 1.4, u1, ah + 0.2, bz0, ak); }
    if (street.s && rng() < 0.7) { const [u0, u1] = aw(bx0, bx1); solid(ctx, u0, ah, bz1, u1, ah + 0.2, bz1 + 1.4, ak); }
    if (street.w && rng() < 0.7) { const [u0, u1] = aw(bz0, bz1); solid(ctx, bx0 - 1.4, ah, u0, bx0, ah + 0.2, u1, ak); }
    if (street.e && rng() < 0.7) { const [u0, u1] = aw(bz0, bz1); solid(ctx, bx1, ah, u0, bx1 + 1.4, ah + 0.2, u1, ak); }
  }
}

export function bench(ctx, x, z, facing) { // facing 0/2 → long along x, else along z
  const P = ctx.hi.get('plain'), H = CURB_H, ax = facing === 0 || facing === 2;
  const hx = ax ? 0.9 : 0.25, hz = ax ? 0.25 : 0.9;
  box(P, x - hx, H + 0.42, z - hz, x + hx, H + 0.5, z + hz, C.wood);
  const bo = facing === 0 ? [0, 0.22] : facing === 2 ? [0, -0.22] : facing === 1 ? [-0.22, 0] : [0.22, 0];
  box(P, x + bo[0] - (ax ? hx : 0.04), H + 0.5, z + bo[1] - (ax ? 0.04 : hz), x + bo[0] + (ax ? hx : 0.04), H + 0.95, z + bo[1] + (ax ? 0.04 : hz), C.wood);
  for (const s of [-0.75, 0.75]) {
    const lx = ax ? x + s : x, lz = ax ? z : z + s;
    box(P, lx - 0.05, H, lz - 0.05, lx + 0.05, H + 0.42, lz + 0.05, C.metal);
  }
}
function fountain(ctx, cx, cz, r) {
  const P = ctx.hi.get('plain'), y = CURB_H;
  cyl(P, cx, cz, y, y + 0.6, r, r, 16, C.stone);
  cyl(P, cx, cz, y, y + 0.6, r - 0.4, r - 0.4, 16, C.stone, { inward: true });
  ring(P, cx, cz, y + 0.6, r - 0.4, r, 16, C.stone);
  ring(P, cx, cz, y + 0.45, 0, r - 0.4, 16, C.water);
  cyl(P, cx, cz, y + 0.45, y + 2.2, 0.5, 0.4, 8, C.stone);
  cyl(P, cx, cz, y + 2.2, y + 2.5, 0.6, 1.7, 10, C.stone, { cap: true });
  ring(P, cx, cz, y + 2.48, 0, 1.4, 10, C.water);
  cyl(P, cx, cz, y + 2.5, y + 3.4, 0.22, 0.12, 6, C.stone, { cap: true });
  cyl(ctx.loP, cx, cz, y, y + 0.6, r, r, 8, C.stone, { cap: true });
  shapeCyl(ctx, cx, y, cz, r, 0.6);
  shapeCyl(ctx, cx, y, cz, 0.55, 3.2);
}
function genPlaza(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, P = ctx.hi.get('plain');
  fountain(ctx, cx, cz, 6);
  for (let k = 0; k < 4; k++) { const a = k / 4 * Math.PI * 2 + Math.PI / 4; bench(ctx, cx + Math.cos(a) * 9.5, cz + Math.sin(a) * 9.5, k % 2 ? 0 : 1); }
  // tree planters on three corners, sculpture on the fourth
  const corners = [[-17, -17], [17, -17], [-17, 17], [17, 17]];
  corners.forEach(([dx, dz], k) => {
    const x = cx + dx, z = cz + dz;
    if (k === 1) {
      box(P, x - 2.5, CURB_H, z - 2.5, x + 2.5, CURB_H + 0.8, z + 2.5, C.stone);
      obox(P, x - 0.6, CURB_H + 3.2, z, 0.5, 2.6, 0.5, 0, 0.4, 0.35, C.red);
      obox(P, x + 0.9, CURB_H + 2.7, z + 0.4, 0.45, 2.0, 0.45, 0.3, 0.9, -0.3, C.yellow);
      obox(P, x + 0.1, CURB_H + 4.8, z - 0.3, 1.6, 0.35, 0.35, 0.2, -0.5, 0.15, C.blue);
      box(ctx.loP, x - 2.5, CURB_H, z - 2.5, x + 2.5, CURB_H + 0.8, z + 2.5, C.stone);
      shapeBox(ctx, x - 2.5, CURB_H, z - 2.5, x + 2.5, CURB_H + 6.5, z + 2.5);
    } else {
      box(P, x - 2.2, CURB_H, z - 2.2, x + 2.2, CURB_H + 0.6, z + 2.2, C.stone, { topCol: col(0x5a3d2b) });
      shapeBox(ctx, x - 2.2, CURB_H, z - 2.2, x + 2.2, CURB_H + 0.6, z + 2.2);
      addTree(ctx, 'broadleaf', x, CURB_H + 0.6, z, rng, 1.05, false);
    }
  });
  // decorative paving rings
  ring(ctx.hi.get('sidewalk'), cx, cz, CURB_H + 0.02, 6.4, 7.6, 24, col(0xc9a27c));
}
function genPark(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, SW = ctx.hi.get('sidewalk'), y = CURB_H + 0.03;
  topQuad(SW, cx - 1.6, z0, cx + 1.6, cz - 7.5, y, C.white, 3);
  topQuad(SW, cx - 1.6, cz + 7.5, cx + 1.6, z1, y, C.white, 3);
  topQuad(SW, x0, cz - 1.6, cx - 7.5, cz + 1.6, y, C.white, 3);
  topQuad(SW, cx + 7.5, cz - 1.6, x1, cz + 1.6, y, C.white, 3);
  ring(SW, cx, cz, y, 4.5, 7.5, 20, C.white);
  fountain(ctx, cx, cz, 3.8);
  for (const d of [-12, 12]) { bench(ctx, cx + 2.6, cz + d, 1); bench(ctx, cx + d, cz + 2.6, 0); }
  let placed = 0;
  for (let t = 0; t < 60 && placed < 26; t++) {
    const x = lerp(x0 + 2, x1 - 2, rng()), z = lerp(z0 + 2, z1 - 2, rng());
    if (Math.abs(x - cx) < 3.5 || Math.abs(z - cz) < 3.5 || Math.hypot(x - cx, z - cz) < 10) continue;
    addTree(ctx, rng() < 0.25 ? 'pine' : 'broadleaf', x, CURB_H, z, rng, 1.1);
    placed++;
  }
}

// Suburbs: houses face all four streets around a shared green.
function genSuburb(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot, n = 4, lw = (x1 - x0) / n, depth = 20;
  for (let k = 0; k < n; k++) {
    house(ctx, rng, x0 + k * lw, z0, x0 + (k + 1) * lw, z0 + depth, 0);
    house(ctx, rng, x0 + k * lw, z1 - depth, x0 + (k + 1) * lw, z1, 2);
  }
  house(ctx, rng, x0, z0 + depth, x0 + depth, z1 - depth, 3);
  house(ctx, rng, x1 - depth, z0 + depth, x1, z1 - depth, 1);
  const gx = (x0 + x1) / 2, gz = (z0 + z1) / 2;
  for (let k = 0; k < 4; k++) addTree(ctx, rng() < 0.3 ? 'pine' : 'broadleaf', gx + (rng() - 0.5) * 12, CURB_H, gz + (rng() - 0.5) * 12, rng, 1.1);
}
// facing: 0 → street to the north (-z), 1 → east (+x), 2 → south (+z), 3 → west (-x)
function house(ctx, rng, lx0, lz0, lx1, lz1, facing) {
  const H = CURB_H, P = ctx.hi.get('plain'), SW = ctx.hi.get('sidewalk');
  const alongX = facing === 0 || facing === 2;
  const lotW = alongX ? lx1 - lx0 : lz1 - lz0, lotD = alongX ? lz1 - lz0 : lx1 - lx0;
  const cU = alongX ? (lx0 + lx1) / 2 : (lz0 + lz1) / 2;
  const Wp = (u, f) => facing === 0 ? [cU + u, lz0 + f] : facing === 2 ? [cU + u, lz1 - f] : facing === 1 ? [lx1 - f, cU + u] : [lx0 + f, cU + u];
  const rect = (u0, u1, f0, f1) => { const a = Wp(u0, f0), b = Wp(u1, f1); return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; };
  const hw = Math.min(lotW - 3.5, 7.5 + rng() * 3.5), hd = Math.min(lotD - 9, 7 + rng() * 2.5), sb = 4.5 + rng() * 1.5;
  const garage = rng() < 0.5 && lotW - hw > 5.8;
  const u0 = garage ? -lotW / 2 + 1.2 : -hw / 2 + (rng() - 0.5) * Math.max(0, lotW - hw - 2) * 0.6, uc = u0 + hw / 2;
  const floors = rng() < 0.35 ? 2 : 1, wallH = floors * 3.0, roofH = 1.6 + rng() * 0.9 + (floors - 1) * 0.3;
  const wallK = pick(rng, HOUSE_WALL), roofK = pick(rng, HOUSE_ROOF);
  const w = rect(u0, u0 + hw, sb, sb + hd);
  box(ctx.hi.get('windows'), w[0], H, w[1], w[2], H + wallH, w[3], wallK, { facade: { pw: 3.2, fh: 3.0, base: H }, noTop: true });
  gable(P, w[0], w[1], w[2], w[3], H + wallH, roofH, alongX ? 'x' : 'z', 0.35, roofK, wallK);
  box(ctx.lo.get('windows'), w[0], H, w[1], w[2], H + wallH, w[3], wallK, { facade: { pw: 3.2, fh: 3.0, base: H }, noTop: true });
  gable(ctx.loP, w[0], w[1], w[2], w[3], H + wallH, roofH, alongX ? 'x' : 'z', 0.35, roofK, wallK);
  shapeBox(ctx, w[0], H, w[1], w[2], H + wallH + roofH * 0.6, w[3]);
  // door, step, path, mailbox
  const d = rect(uc - 0.55, uc + 0.55, sb - 0.1, sb);
  box(P, d[0], H, d[1], d[2], H + 2.15, d[3], pick(rng, DOORS));
  const st = rect(uc - 1.1, uc + 1.1, sb - 1.0, sb);
  box(P, st[0], H, st[1], st[2], H + 0.18, st[3], C.stone);
  const pa = rect(uc - 0.6, uc + 0.6, 0, sb - 1.0);
  topQuad(SW, pa[0], pa[1], pa[2], pa[3], H + 0.025, C.white, 3);
  const mb = rect(uc + 1.6, uc + 1.7, 0.5, 0.6), mbk = pick(rng, DOORS);
  box(P, mb[0], H, mb[1], mb[2], H + 1.0, mb[3], C.metal);
  const mh = rect(uc + 1.5, uc + 1.8, 0.35, 0.8);
  box(P, mh[0], H + 1.0, mh[1], mh[2], H + 1.25, mh[3], mbk);
  if (garage) {
    const g = rect(u0 + hw, u0 + hw + 3.8, sb + 0.5, sb + 6.5);
    solid(ctx, g[0], H, g[1], g[2], H + 2.8, g[3], wallK, { topCol: C.roofDark, lo: true, phys: true });
    const gd = rect(u0 + hw + 0.4, u0 + hw + 3.4, sb + 0.4, sb + 0.5);
    box(P, gd[0], H, gd[1], gd[2], H + 2.3, gd[3], C.white2);
    const dw = rect(u0 + hw + 0.3, u0 + hw + 3.5, 0, sb + 0.4);
    topQuad(SW, dw[0], dw[1], dw[2], dw[3], H + 0.025, C.white, 3);
  }
  if (rng() < 0.35) { // chimney
    const ch = rect(u0 + hw * 0.78, u0 + hw * 0.78 + 0.7, sb + hd * 0.3, sb + hd * 0.3 + 0.7);
    box(P, ch[0], H + wallH, ch[1], ch[2], H + wallH + roofH + 0.7, ch[3], col(0x9c5b45));
  }
  // yard trees
  const nT = 1 + (rng() < 0.5 ? 1 : 0);
  for (let t = 0; t < nT; t++) {
    const f = lerp(sb + hd + 2.5, lotD - 2, rng()), u = (rng() - 0.5) * (lotW - 4);
    if (f > lotD - 1.5) continue;
    const p = Wp(u, f); addTree(ctx, rng() < 0.25 ? 'pine' : 'broadleaf', p[0], H, p[1], rng, 0.9);
  }
  if (rng() < 0.4) { const p = Wp(lotW / 2 - 2, 2.2); addTree(ctx, 'broadleaf', p[0], H, p[1], rng, 0.7); }
}

// ------------------------- TERRAIN & WILDS ---------------------------
const TC = {
  sand: col(0xe7d39c), wet: col(0xc7ae78), grassA: col(0x6aa84f), grassB: col(0x4f8a3c), dry: col(0x9cab5e),
  rock: col(0x8c8579), dirt: col(0x9a8a5f),
};
const _tc = new THREE.Color();
function terrainColor(x, z, h, ny, rnd) {
  const coast = x > CITY_EDGE - 2 || Math.max(Math.abs(x), Math.abs(z)) > FLAT_EDGE + 60;
  if (h < CITY.WATER_Y + 0.25) _tc.copy(TC.wet);
  else if (coast && (h < CITY.WATER_Y + 1.1 || (x > CITY_EDGE - 2 && h < 1.5))) _tc.copy(TC.sand);
  else if (ny < 0.78) _tc.copy(TC.rock);
  else if (ny < 0.88) _tc.copy(TC.dirt);
  else {
    _tc.copy(TC.grassA).lerp(TC.grassB, smoothstep(0.35, 0.7, fbm(x * 0.01, z * 0.01, 2, 77)));
    if (h > 45) _tc.lerp(TC.dry, smoothstep(45, 70, h));
  }
  return _tc.multiplyScalar(0.96 + rnd * 0.08);
}
function buildTerrain(ctx) {
  const res = CITY.TERRAIN_RES, n = CHUNK / res;
  const gx0 = Math.round((ctx.x0 + WH) / res), gz0 = Math.round((ctx.z0 + WH) / res);
  const rng = rngFor(ctx.ci, ctx.cj, 3), B = ctx.terrain;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    const gx = gx0 + a, gz = gz0 + b;
    if (gx < 0 || gz < 0 || gx >= HF_N || gz >= HF_N) continue;
    const x0 = -WH + gx * res, x1 = x0 + res, z0 = -WH + gz * res, z1 = z0 + res;
    if (x0 >= -CITY_GROUND && x1 <= CITY_GROUND && z0 >= -CITY_GROUND && z1 <= CITY_GROUND) continue;
    const h00 = hfHeight(gx, gz), h10 = hfHeight(gx + 1, gz), h01 = hfHeight(gx, gz + 1), h11 = hfHeight(gx + 1, gz + 1);
    // same diagonal as Jolt's height field: (x0,z0)–(x1,z1)
    const tris = [[[x0, h00, z0], [x0, h01, z1], [x1, h11, z1]], [[x0, h00, z0], [x1, h11, z1], [x1, h10, z0]]];
    for (const [p, q, r] of tris) {
      _ab.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]); _ac.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
      _n.crossVectors(_ab, _ac).normalize();
      const k = terrainColor((p[0] + q[0] + r[0]) / 3, (p[2] + q[2] + r[2]) / 3, (p[1] + q[1] + r[1]) / 3, _n.y, rng()).clone();
      B.tri(p, q, r, Z2, Z2, Z2, k);
    }
  }
}
// Approximate slope (rise over run) at a point.
function slopeAt(x, z) {
  const dx = terrainHeight(x + 1.5, z) - terrainHeight(x - 1.5, z), dz = terrainHeight(x, z + 1.5) - terrainHeight(x, z - 1.5);
  return Math.hypot(dx, dz) / 3;
}
function buildWilds(ctx) {
  const rng = rngFor(ctx.ci, ctx.cj, 99), step = 13, P = ctx.hi.get('plain');
  for (let x = ctx.x0 + step / 2; x < ctx.x0 + CHUNK; x += step) for (let z = ctx.z0 + step / 2; z < ctx.z0 + CHUNK; z += step) {
    const px = x + (rng() - 0.5) * step * 0.8, pz = z + (rng() - 0.5) * step * 0.8;
    const r1 = rng(), r2 = rng();
    if (Math.abs(px) < FLAT_EDGE + 3 && Math.abs(pz) < FLAT_EDGE + 3) continue;
    if (Math.max(Math.abs(px), Math.abs(pz)) > WH - 14 || px > CITY_EDGE - 2) continue;
    const h = terrainHeight(px, pz);
    if (h < CITY.WATER_Y + 1.4) continue;
    const dens = smoothstep(0.36, 0.62, fbm(px * 0.012, pz * 0.012, 3, 41));
    const sl = slopeAt(px, pz);
    if (r2 < 0.035 && sl < 1.2) { // boulder
      const s = 0.8 + rng() * 1.8;
      obox(P, px, h + s * 0.3, pz, s, s * 0.6, s * 0.8, rng(), rng() * 3, rng() * 0.4, TC.rock.clone().multiplyScalar(0.9 + rng() * 0.2));
      shapeBox(ctx, px - s * 0.7, h - 0.5, pz - s * 0.7, px + s * 0.7, h + s * 0.8, pz + s * 0.7);
      continue;
    }
    if (r1 > dens * 0.9 || sl > 0.9) continue;
    addTree(ctx, h > 26 || rng() < 0.3 ? 'pine' : 'broadleaf', px, h - 0.1, pz, rng, 1 + rng() * 0.5);
  }
}

// ----------------------- BEACH, PIER, LANDMARKS ----------------------
const LIFEGUARDS = [-380, -140, 170, 410];
export const PIER = { x0: CITY_EDGE, x1: 636, z: 0, half: 4.5 };
function buildBeach(ctx) {
  if (ctx.x0 + CHUNK < CITY_EDGE || ctx.x0 > CITY_EDGE + 90) return;
  const rng = rngFor(ctx.ci, ctx.cj, 55), P = ctx.hi.get('plain');
  for (let z = ctx.z0 + 4; z < ctx.z0 + CHUNK; z += 9) {
    if (Math.abs(z - PIER.z) < 8 || Math.abs(z) > WH - 60) continue;
    const x = CITY_EDGE + 6 + rng() * 50 + (rng() < 0.3 ? 0 : -3);
    if (x < ctx.x0 || x >= ctx.x0 + CHUNK) continue;
    const h = terrainHeight(x, z);
    if (h < CITY.WATER_Y + 0.35 || rng() < 0.35) continue;
    addTree(ctx, 'palm', x, h - 0.05, z, rng, 1.1);
  }
  for (const lz of LIFEGUARDS) {
    const lx = CITY_EDGE + 48;
    if (lz < ctx.z0 || lz >= ctx.z0 + CHUNK || lx < ctx.x0 || lx >= ctx.x0 + CHUNK) continue;
    const y = terrainHeight(lx, lz);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(P, lx + a * 1.2 - 0.1, y - 0.3, lz + b * 1.2 - 0.1, lx + a * 1.2 + 0.1, y + 2.3, lz + b * 1.2 + 0.1, C.white2);
    box(P, lx - 1.6, y + 2.3, lz - 1.6, lx + 1.6, y + 2.5, lz + 1.6, C.wood);
    box(P, lx - 1.2, y + 2.5, lz - 1.2, lx + 1.2, y + 4.3, lz + 1.2, C.yellow);
    box(P, lx - 1.5, y + 4.3, lz - 1.5, lx + 1.5, y + 4.55, lz + 1.5, C.red);
    obox(P, lx - 3.0, y + 1.2, lz, 1.9, 0.06, 0.5, 0, 0, -0.62, C.wood);
    box(ctx.loP, lx - 1.6, y + 2.3, lz - 1.6, lx + 1.6, y + 4.55, lz + 1.6, C.yellow);
    shapeBox(ctx, lx - 1.6, y + 2.3, lz - 1.6, lx + 1.6, y + 4.55, lz + 1.6);
    // umbrellas and towels nearby
    for (let u = 0; u < 5; u++) {
      const ux = lx - 14 + rng() * 26, uz = lz - 18 + rng() * 36, uy = terrainHeight(ux, uz), k = pick(rng, UMBRELLA);
      if (uy < CITY.WATER_Y + 0.3) continue;
      box(P, ux - 0.04, uy - 0.2, uz - 0.04, ux + 0.04, uy + 2.2, uz + 0.04, C.white2);
      cyl(P, ux, uz, uy + 1.85, uy + 2.4, 1.5, 0.05, 8, k, { cap: false });
      cyl(P, ux, uz, uy + 1.85, uy + 2.4, 1.5, 0.05, 8, k.clone().multiplyScalar(0.7), { inward: true });
      topQuad(P, ux + 0.4, uz - 0.5, ux + 2.2, uz + 0.5, uy + 0.04, pick(rng, UMBRELLA).clone().lerp(C.white, 0.3));
    }
  }
  if (PIER.x0 + 60 >= ctx.x0 && PIER.x0 + 60 < ctx.x0 + CHUNK && PIER.z >= ctx.z0 && PIER.z < ctx.z0 + CHUNK) buildPier(ctx);
}
function buildPier(ctx) {
  const P = ctx.hi.get('plain'), { x0, x1, z, half } = PIER, top = CURB_H, deckK = col(0xb3845a);
  const ex0 = x1 - 26, eHalf = 12;
  solid(ctx, x0, top - 0.3, z - half, ex0, top, z + half, deckK, { lo: true, phys: true });
  solid(ctx, ex0, top - 0.3, z - eHalf, x1, top, z + eHalf, deckK, { lo: true, phys: true });
  for (let x = x0 + 6; x < x1; x += 8) {
    const hw = x >= ex0 ? eHalf - 0.5 : half - 0.5;
    for (const s of [-1, 1]) cyl(P, x, z + s * hw, -6, top - 0.3, 0.2, 0.2, 6, C.woodDark);
  }
  // railings (also physical so you can't stroll off the side by accident)
  const rail = (ax, az, bx, bz) => {
    box(P, ax, top + 0.95, az, bx, top + 1.08, bz, C.white2);
    const alongX = bx - ax > bz - az, L = alongX ? bx - ax : bz - az;
    for (let t = 0; t <= L; t += 2.5) {
      const px = alongX ? ax + t : (ax + bx) / 2, pz = alongX ? (az + bz) / 2 : az + t;
      box(P, px - 0.05, top, pz - 0.05, px + 0.05, top + 0.95, pz + 0.05, C.white2);
    }
    shapeBox(ctx, ax, top, az, bx, top + 1.1, bz);
  };
  rail(x0 + 1, z - half, ex0, z - half + 0.12); rail(x0 + 1, z + half - 0.12, ex0, z + half);
  rail(ex0, z - eHalf, x1, z - eHalf + 0.12); rail(ex0, z + eHalf - 0.12, x1, z + eHalf);
  rail(x1 - 0.12, z - eHalf, x1, z + eHalf);
  rail(ex0, z - eHalf, ex0 + 0.12, z - half); rail(ex0, z + half, ex0 + 0.12, z + eHalf);
  // snack shack at the end
  const sx0 = x1 - 14, sx1 = x1 - 4, sz0 = z + 3, sz1 = z + 10;
  solid(ctx, sx0, top, sz0, sx1, top + 3.2, sz1, col(0x2fb7a8), { mat: 'windows', facade: { pw: 2.5, fh: 3.2, base: top }, topCol: C.white2, lo: true, phys: true });
  solid(ctx, sx0 - 0.3, top + 3.2, sz0 - 1.6, sx1 + 0.3, top + 3.45, sz1 + 0.3, C.red);
  for (const [bx, bz] of [[x1 - 18, z - 6], [x1 - 10, z - 6]]) bench(ctx, bx, bz, 0);
  addLamp(ctx, x1 - 2, top, z - 8, Math.PI / 2);
  addLamp(ctx, ex0 + 2, top, z + 8, -Math.PI / 2);
}
const LANDMARKS = [
  { x: -610, z: -600, kind: 'mast' },
  { x: -600, z: 250, kind: 'tower' },
  { x: 120, z: 640, kind: 'mast' },
];
function buildLandmarks(ctx) {
  const P = ctx.hi.get('plain');
  for (const L of LANDMARKS) {
    if (L.x < ctx.x0 || L.x >= ctx.x0 + CHUNK || L.z < ctx.z0 || L.z >= ctx.z0 + CHUNK) continue;
    const y = terrainHeight(L.x, L.z) - 0.3;
    if (L.kind === 'mast') {
      box(P, L.x - 3, y, L.z - 3, L.x + 3, y + 1, L.z + 3, C.stone);
      for (let s = 0; s < 6; s++) {
        const r0 = lerp(1.8, 0.35, s / 6), r1 = lerp(1.8, 0.35, (s + 1) / 6);
        cyl(P, L.x, L.z, y + 1 + s * 10, y + 1 + (s + 1) * 10, r0, r1, 4, s % 2 ? C.white2 : C.red, { rot: Math.PI / 4 });
        cyl(ctx.loP, L.x, L.z, y + 1 + s * 10, y + 1 + (s + 1) * 10, r0, r1, 4, s % 2 ? C.white2 : C.red, { rot: Math.PI / 4 });
      }
      box(P, L.x - 0.5, y + 61, L.z - 0.5, L.x + 0.5, y + 62, L.z + 0.5, C.red);
      shapeBox(ctx, L.x - 3, y, L.z - 3, L.x + 3, y + 61, L.z + 3);
    } else {
      const tk = col(0x2fb7a8);
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        solid(ctx, L.x + a * 3 - 0.25, y, L.z + b * 3 - 0.25, L.x + a * 3 + 0.25, y + 13, L.z + b * 3 + 0.25, C.metal, { phys: true });
      }
      cyl(P, L.x, L.z, y + 12, y + 18, 4.5, 4.5, 14, tk);
      cyl(P, L.x, L.z, y + 18, y + 20.5, 4.8, 0.3, 14, C.white2);
      cyl(P, L.x, L.z, y + 11.6, y + 12, 5.3, 5.3, 14, C.metal, { cap: true });
      cyl(ctx.loP, L.x, L.z, y + 12, y + 18, 4.5, 4.5, 8, tk, { cap: true });
      shapeCyl(ctx, L.x, y + 11.6, L.z, 5.3, 9);
    }
  }
}

/* =====================================================================
   CHUNK STREAMING
   ===================================================================== */
export const chunks = new Map();
export let buildQueue = [];
const CMIN = -WH / CHUNK, CMAX = WH / CHUNK - 1;
const ckey = (ci, cj) => ci + ',' + cj;
const _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _mm = new THREE.Matrix4(), _cc = new THREE.Color();

function makeInstanced(geo, list, ox, oz, shadow, mat = MAT.instanced) {
  const m = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((it, k) => {
    _p.set(it.x - ox, it.y, it.z - oz); _q.setFromAxisAngle(UP, it.r); _s.setScalar(it.s);
    m.setMatrixAt(k, _mm.compose(_p, _q, _s));
    if (it.tint) m.setColorAt(k, _cc.setRGB(it.tint[0], it.tint[1], it.tint[2]));
  });
  m.instanceMatrix.needsUpdate = true;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  m.computeBoundingSphere();
  m.castShadow = shadow; m.receiveShadow = shadow;
  return m;
}
// A second InstancedMesh reusing the same per-instance data with a cheaper model.
function shareInstanced(geo, src) {
  const m = new THREE.InstancedMesh(geo, MAT.instanced, src.count);
  m.instanceMatrix = src.instanceMatrix;
  m.instanceColor = src.instanceColor;
  m.computeBoundingSphere();
  return m;
}

function buildChunk(ci, cj) {
  const ctx = newCtx(ci, cj);
  for (let i = 0; i <= GRID; i++) {
    const x = cellX0(i); if (x < ctx.x0 || x >= ctx.x0 + CHUNK) continue;
    for (let j = 0; j <= GRID; j++) {
      const z = cellX0(j); if (z < ctx.z0 || z >= ctx.z0 + CHUNK) continue;
      buildCell(ctx, i, j);
    }
  }
  buildTerrain(ctx);
  buildWilds(ctx);
  buildBeach(ctx);
  buildLandmarks(ctx);

  const group = new THREE.Group();
  group.position.set(ctx.ox, 0, ctx.oz);
  if (!ctx.terrain.empty) {
    const tm = new THREE.Mesh(ctx.terrain.toGeometry(), MAT.terrain);
    tm.receiveShadow = true; group.add(tm);
  }
  const lod = new THREE.LOD(), hiG = new THREE.Group(), loG = new THREE.Group();
  const built = ctx.hi.build();
  if (built) {
    const m = new THREE.Mesh(built.geometry, built.materials);
    m.castShadow = m.receiveShadow = true; hiG.add(m);
  }
  for (const type of ['broadleaf', 'pine', 'palm']) {
    const list = ctx.inst[type]; if (!list.length) continue;
    const im = makeInstanced(MODELS[type].hi, list, ctx.ox, ctx.oz, true);
    hiG.add(im); loG.add(shareInstanced(MODELS[type].lo, im));
  }
  if (ctx.inst.lamp.length) {
    hiG.add(makeInstanced(MODELS.lamp.hi, ctx.inst.lamp, ctx.ox, ctx.oz, true));
    hiG.add(makeInstanced(MODELS.lamp.bulb, ctx.inst.lamp, ctx.ox, ctx.oz, false, MAT.lampBulb));
    const pools = makeInstanced(MODELS.lamp.pool, ctx.inst.lamp, ctx.ox, ctx.oz, false, MAT.lampPool);
    pools.renderOrder = 2; pools.userData.noAO = true; hiG.add(pools);
  }
  if (!ctx.ns.empty) hiG.add(new THREE.Mesh(ctx.ns.toGeometry(), MAT.unlit));
  for (const m of ctx.extras) { m.position.x -= ctx.ox; m.position.z -= ctx.oz; hiG.add(m); }
  const builtLo = ctx.lo.build();
  if (builtLo) loG.add(new THREE.Mesh(builtLo.geometry, builtLo.materials));
  lod.addLevel(hiG, 0);
  lod.addLevel(loG, CITY.LOD_DISTANCE, 0.08);
  group.add(lod);

  // Two compound static bodies per chunk: solid geometry, and thin props the camera ignores.
  const bodies = [];
  for (const [group, isProp] of [[G.STATIC, false], [G.PROP, true]]) {
    const list = ctx.shapes.filter(s => !!s.prop === isProp);
    if (!list.length) continue;
    const body = new PHYS.Body({ mass: 0, type: PHYS.Body.STATIC, material: PMAT.ground, collisionFilterGroup: group });
    body.position.set(ctx.ox, 0, ctx.oz);
    for (const s of list) {
      const off = new PHYS.Vec3(s.x - ctx.ox, s.y, s.z - ctx.oz);
      if (s.t === 'box') body.addShape(new PHYS.Box(new PHYS.Vec3(s.hx, s.hy, s.hz)), off);
      else body.addShape(new PHYS.Cylinder(s.r, s.r, s.h, 10), off);
    }
    bodies.push(body);
  }
  return { ci, cj, cx: ctx.ox, cz: ctx.oz, group, lod, bodies, inWorld: false };
}
function disposeChunk(ch) {
  scene.remove(ch.group);
  ch.group.traverse(o => {
    if (o.isInstancedMesh) o.dispose();
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
  });
  if (ch.inWorld) for (const b of ch.bodies) world.removeBody(b);
}
function setChunkPhysics(ch, px, pz) {
  if (!ch.bodies.length) return;
  const d = Math.hypot(ch.cx - px, ch.cz - pz);
  if (!ch.inWorld && d < CITY.PHYSICS_RADIUS) { for (const b of ch.bodies) world.addBody(b); ch.inWorld = true; }
  else if (ch.inWorld && d > CITY.PHYSICS_RADIUS + 60) { for (const b of ch.bodies) world.removeBody(b); ch.inWorld = false; }
}
export function refreshChunks(px, pz) {
  for (const [k, ch] of chunks) {
    if (Math.hypot(ch.cx - px, ch.cz - pz) > CITY.UNLOAD_RADIUS) { disposeChunk(ch); chunks.delete(k); }
    else setChunkPhysics(ch, px, pz);
  }
  buildQueue = [];
  for (let ci = CMIN; ci <= CMAX; ci++) for (let cj = CMIN; cj <= CMAX; cj++) {
    const d = Math.hypot(ci * CHUNK + CHUNK / 2 - px, cj * CHUNK + CHUNK / 2 - pz);
    if (d < CITY.LOAD_RADIUS && !chunks.has(ckey(ci, cj))) buildQueue.push({ ci, cj, d });
  }
  buildQueue.sort((a, b) => a.d - b.d);
}
export function pumpChunks(budgetMs, px, pz) {
  const t0 = performance.now();
  let n = 0;
  while (buildQueue.length && (n === 0 || performance.now() - t0 < budgetMs)) {
    const q = buildQueue.shift(), k = ckey(q.ci, q.cj);
    if (chunks.has(k)) continue;
    const ch = buildChunk(q.ci, q.cj);
    chunks.set(k, ch); scene.add(ch.group); setChunkPhysics(ch, px, pz);
    n++;
  }
  return n;
}


/* =====================================================================
   SIGNS — canvas-text planes (cached materials)
   ===================================================================== */
const signCache = new Map();
export function signMaterial(text, o = {}) {
  const key = text + '|' + JSON.stringify(o);
  if (signCache.has(key)) return signCache.get(key);
  const w = o.w || 512, h = o.h || 128;
  const tex = canvasTexture(w, h, g => {
    g.fillStyle = o.bg || '#1fb5a6'; g.fillRect(0, 0, w, h);
    if (o.stripe) { g.fillStyle = o.stripe; g.fillRect(0, h - 14, w, 14); }
    g.fillStyle = o.fg || '#ffffff';
    g.font = `${o.size || Math.round(h * 0.62)}px ${o.font || 'Anton, Impact, sans-serif'}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + (o.stripe ? -4 : 3));
  }, false);
  const m = new THREE.MeshLambertMaterial({ map: tex });
  signCache.set(key, m);
  return m;
}
// Sign plane facing rotY (0 → faces +z). Coordinates are world-space; the chunk re-centres it.
export function addSign(ctx, text, x, y, z, w, h, rotY, o = {}) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), signMaterial(text, o));
  mesh.position.set(x, y, z); mesh.rotation.y = rotY;
  ctx.extras.push(mesh);
  return mesh;
}

/* =====================================================================
   CIVIC BUILDINGS — hospital and police HQ (respawn points)
   ===================================================================== */
function genHospital(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot, H = CURB_H, cx = (x0 + x1) / 2, P = ctx.hi.get('plain');
  const white = col(0xf1f4f6), teal = col(0x1fb5a6), front = z1 - 16;
  solid(ctx, x0 + 2, H, z0 + 4, x1 - 2, H + 18, front, white, { mat: 'windows', facade: { pw: 3.2, fh: 3.6, base: H }, topCol: C.roof, lo: true, phys: true });
  const tz0 = z0 + 10, tz1 = front - 8;
  solid(ctx, cx - 11, H + 18, tz0, cx + 11, H + 36, tz1, col(0xbfe6ef), { mat: 'glass', facade: { pw: 3, fh: 3.6, base: H }, topCol: C.roof, lo: true, phys: true });
  // helipad
  const hz = (tz0 + tz1) / 2;
  cyl(P, cx, hz, H + 36, H + 36.12, 7, 7, 16, col(0x3a3f47), { cap: true });
  box(P, cx - 2.2, H + 36.12, hz - 3, cx - 1.2, H + 36.16, hz + 3, C.white2);
  box(P, cx + 1.2, H + 36.12, hz - 3, cx + 2.2, H + 36.16, hz + 3, C.white2);
  box(P, cx - 1.2, H + 36.12, hz - 0.5, cx + 1.2, H + 36.16, hz + 0.5, C.white2);
  // entrance canopy on columns
  solid(ctx, cx - 7, H + 3.6, front, cx + 7, H + 4.0, front + 6, teal, { lo: true });
  for (const dx of [-6.4, 6.4]) { cyl(P, cx + dx, front + 5.4, H, H + 3.6, 0.22, 0.22, 8, C.white2); shapeCyl(ctx, cx + dx, H, front + 5.4, 0.25, 3.6); }
  box(P, cx - 2, H, front - 0.1, cx + 2, H + 2.8, front, col(0x7fc7d9));
  addSign(ctx, 'ST. HALCYON MEDICAL', cx, H + 7.2, front + 0.06, 20, 2.6, 0, { bg: '#1fb5a6', w: 1024, h: 128 });
  addSign(ctx, 'H', x1 - 7, H + 13, front + 0.06, 3.4, 3.4, 0, { bg: '#1d6fd8', w: 128, h: 128, size: 104 });
  // drop-off loop in front
  topQuad(P, x0 + 6, front + 7, x1 - 6, z1 - 1, H + 0.03, C.asphalt);
  for (const x of [x0 + 3, x1 - 3]) addTree(ctx, 'broadleaf', x, H, z1 - 6, rng, 0.9);
}
function genPoliceHQ(ctx, lot, rng) {
  const [x0, z0, x1, z1] = lot, H = CURB_H, P = ctx.hi.get('plain');
  const blue = col(0x34507f), bx1 = x1 - 15, front = z1 - 12, ex = (x0 + 2 + bx1) / 2;
  solid(ctx, x0 + 2, H, z0 + 4, bx1, H + 13.6, front, blue, { mat: 'windows', facade: { pw: 3, fh: 3.4, base: H }, topCol: C.roof, lo: true, phys: true });
  solid(ctx, x0 + 1.8, H + 10.25, z0 + 3.8, bx1 + 0.2, H + 10.75, front + 0.2, C.white2, { noTop: true });
  roofDressing(ctx, x0 + 2, z0 + 4, bx1, front, H + 13.6, rng, blue, false);
  // steps, columns, canopy, doors
  box(P, ex - 5.5, H, front, ex + 5.5, H + 0.15, front + 3, C.stone); shapeBox(ctx, ex - 5.5, H, front, ex + 5.5, H + 0.15, front + 3);
  box(P, ex - 5.5, H + 0.15, front, ex + 5.5, H + 0.3, front + 1.5, C.stone); shapeBox(ctx, ex - 5.5, H + 0.15, front, ex + 5.5, H + 0.3, front + 1.5);
  for (const dx of [-4.5, -1.6, 1.6, 4.5]) { cyl(P, ex + dx, front + 1.1, H + 0.3, H + 4.6, 0.3, 0.3, 8, C.white2); shapeCyl(ctx, ex + dx, H + 0.3, front + 1.1, 0.3, 4.3); }
  box(P, ex - 5.8, H + 4.6, front, ex + 5.8, H + 5.1, front + 1.8, col(0x23324f));
  box(P, ex - 1.3, H + 0.3, front - 0.1, ex + 1.3, H + 3.0, front, col(0x1b2440));
  for (const dx of [-2.2, 2.2]) box(P, ex + dx - 0.18, H + 2.4, front, ex + dx + 0.18, H + 2.8, front + 0.25, col(0x4fa8ff));
  addSign(ctx, 'MERIDIAN POLICE', ex, H + 6.6, front + 0.06, 15, 2.2, 0, { bg: '#1b2a4a', fg: '#ffd75e', w: 1024, h: 128, stripe: '#4fa8ff' });
  // flag
  cyl(P, x0 + 5, z1 - 4, H, H + 11, 0.08, 0.06, 6, C.white2);
  box(P, x0 + 5.05, H + 9.2, z1 - 4.03, x0 + 7.6, H + 10.8, z1 - 3.97, col(0x1d6fd8));
  // staff parking
  topQuad(P, bx1 + 1, z0 + 1, x1 - 1, z1 - 1, H + 0.03, C.asphalt);
  for (let z = z0 + 4; z < z1 - 3; z += 3) topQuad(P, bx1 + 2, z, x1 - 4, z + 0.12, H + 0.06, C.white2);
}
blockBuilders.hospital = genHospital;
blockBuilders.police = genPoliceHQ;

/* =====================================================================
   GROUND HEIGHT — where an NPC's feet go (no physics needed)
   ===================================================================== */
export function groundHeight(x, z) {
  const ax = Math.abs(x), az = Math.abs(z);
  if (ax <= CITY_EDGE && az <= CITY_EDGE) {
    if (ax > CITY_HALF + RH || az > CITY_HALF + RH) return CURB_H;
    const lx = ((x + CITY_HALF) % CELL + CELL) % CELL, lz = ((z + CITY_HALF) % CELL + CELL) % CELL;
    return (lx < RH || lx > CELL - RH || lz < RH || lz > CELL - RH) ? 0 : CURB_H;
  }
  if (x >= CITY_EDGE && x <= PIER.x1 && Math.abs(z - PIER.z) <= (x > PIER.x1 - 26 ? 12 : PIER.half)) return CURB_H;
  return terrainHeight(x, z);
}

/* =====================================================================
   PEDESTRIAN NAVIGATION — sidewalk corners linked around each block and
   across the road along the painted crosswalks.
   ===================================================================== */
// Streetlights and windows come on as night falls (n = 0 day … 1 night).
let shownNight = -1;
export function setNight(n) {
  if (Math.abs(n - shownNight) < 0.01) return;
  shownNight = n;
  MAT.lampBulb.color.setHex(0xd9d4c4).lerp(new THREE.Color(0xfff0c0), n).multiplyScalar(1 + n * 5);
  MAT.lampPool.opacity = n * 0.85; MAT.lampPool.visible = n > 0.02;
  MAT.windows.emissiveIntensity = n * 1.6; MAT.glass.emissiveIntensity = n * 1.0;
}

export const NAV = { nodes: [] };
function navLink(a, b, cross) { NAV.nodes[a].nb.push({ to: b, cross }); NAV.nodes[b].nb.push({ to: a, cross }); }
export function buildNav() {
  const N = NAV.nodes, off = SIDEWALK / 2;
  N.length = 0;
  const idx = (i, j, c) => (i * GRID + j) * 4 + c; // c: 0 NW, 1 NE, 2 SE, 3 SW
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
    const b = blockRect(i, j);
    [[b.x0 + off, b.z0 + off], [b.x1 - off, b.z0 + off], [b.x1 - off, b.z1 - off], [b.x0 + off, b.z1 - off]]
      .forEach(([x, z], c) => { N[idx(i, j, c)] = { id: idx(i, j, c), x, z, y: CURB_H, nb: [], civ: true }; });
  }
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
    for (let c = 0; c < 4; c++) navLink(idx(i, j, c), idx(i, j, (c + 1) % 4), false);
    if (j > 0) { navLink(idx(i, j, 0), idx(i, j - 1, 3), true); navLink(idx(i, j, 1), idx(i, j - 1, 2), true); }
    if (i > 0) { navLink(idx(i, j, 0), idx(i - 1, j, 1), true); navLink(idx(i, j, 3), idx(i - 1, j, 2), true); }
  }
}
// Extra nodes (shop doors, interiors). civ=false keeps wandering pedestrians out.
export function addNavNode(x, z, y, civ, linkTo) {
  const id = NAV.nodes.length;
  NAV.nodes.push({ id, x, z, y, nb: [], civ });
  for (const t of linkTo) navLink(id, t, false);
  return id;
}
export function nearestNode(x, z, civOnly = false) {
  let best = -1, bd = Infinity;
  for (const n of NAV.nodes) {
    if (civOnly && !n.civ) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) { bd = d; best = n.id; }
  }
  return best;
}
// A* over the node graph. Returns node ids from start to goal, or null.
export function findPath(start, goal) {
  if (start === goal) return [start];
  const N = NAV.nodes, n = N.length;
  const g = new Float32Array(n).fill(Infinity), f = new Float32Array(n).fill(Infinity), came = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
  const hz = i => Math.hypot(N[i].x - N[goal].x, N[i].z - N[goal].z);
  const open = [start]; g[start] = 0; f[start] = hz(start);
  while (open.length) {
    let bi = 0;
    for (let k = 1; k < open.length; k++) if (f[open[k]] < f[open[bi]]) bi = k;
    const cur = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    if (cur === goal) { const path = [cur]; let c = cur; while (came[c] >= 0) { c = came[c]; path.push(c); } return path.reverse(); }
    closed[cur] = 1;
    for (const e of N[cur].nb) {
      const t = e.to; if (closed[t]) continue;
      const ng = g[cur] + Math.hypot(N[t].x - N[cur].x, N[t].z - N[cur].z);
      if (ng < g[t]) { if (g[t] === Infinity) open.push(t); came[t] = cur; g[t] = ng; f[t] = ng + hz(t); }
    }
  }
  return null;
}

// --------------------------- POINTS OF INTEREST ----------------------
export const POI = { hospital: null, police: null };
for (const [key, s] of Object.entries(SPECIAL)) {
  const [i, j] = key.split(',').map(Number), b = blockRect(i, j), [x0, , x1, z1] = b.lot;
  if (s.type === 'hospital') POI.hospital = { x: (x0 + x1) / 2, z: z1 - 5, facing: 0, name: s.name };
  if (s.type === 'police') POI.police = { x: (x0 + 2 + x1 - 15) / 2, z: z1 - 6, facing: 0, name: s.name };
}
