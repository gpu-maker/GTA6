// graphics.js — how the city looks on screen: filmic tone mapping, image-based
// lighting captured from the live sky (so cars, glass and water reflect it),
// ground-truth ambient occlusion, bloom on lights and the sun, multisampled
// anti-aliasing, a colour grade with vignette, and the quality presets.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { renderer, scene, camera, sky, sun, hemi, ENGINE, env, game, lerp, clamp } from './engine.js';

// ----------------------------- TUNABLES ------------------------------
export const GFX = {
  EXPOSURE: 0.86,
  BLOOM: { strength: [0.18, 0.62], radius: 0.5, threshold: [0.95, 0.62] },   // [day, night]
  AO: { radius: 3, distanceExponent: 1.4, thickness: 3, scale: 1.4, samples: 12, intensity: 1.0 },
  GRADE: { contrast: 1.1, saturation: 1.12, vignette: 0.3, lift: [0.01, 0.014, 0.028], warm: 0.03 },
  ENV_REFRESH: 3,          // game seconds between sky-reflection captures
  SPEED_BLUR: 1.0,         // radial blur at the screen edges above ~90 km/h
  ENV_INTENSITY: [0.3, 0.72],
  HEMI_WITH_ENV: 0.4,     // the sky reflection adds ambient light, so the hemisphere fill drops
};
export const QUALITY = {
  low: { pr: 0.75, shadow: false, map: 1024, fog: 420, traffic: 9, post: false, ao: 0, samples: 0, radius: 1 },
  medium: { pr: 1, shadow: true, map: 1024, fog: 540, traffic: 12, post: true, ao: 0, samples: 2, radius: 2 },
  high: { pr: 1.5, shadow: true, map: 2048, fog: 640, traffic: 14, post: true, ao: 0.5, samples: 4, radius: 2.5 },
  ultra: { pr: 2, shadow: true, map: 4096, fog: 760, traffic: 16, post: true, ao: 1, samples: 4, radius: 3 },
};

// Objects the ambient-occlusion pass should ignore (sky, water, particles, glows)
// are flagged with userData.noAO.

renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = GFX.EXPOSURE;
renderer.info.autoReset = false;

/* =====================================================================
   SKY REFLECTIONS — the sky dome (clouds, sun, stars) is captured into a
   prefiltered environment map every few seconds; standard/physical
   materials use it for reflections and soft ambient light.
   ===================================================================== */
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSky = new THREE.Mesh(sky.geometry, sky.material); envSky.frustumCulled = false; envScene.add(envSky);
let envRT = null, envT = -99;
function refreshEnv(force) {
  if (!force && Math.abs(game.time - envT) < GFX.ENV_REFRESH) return;
  envT = game.time;
  const old = envRT;
  envRT = pmrem.fromScene(envScene, 0.02, 0.1, 3000);
  scene.environment = envRT.texture;
  if (old) old.dispose();
}

/* =====================================================================
   POST-PROCESSING
   ===================================================================== */
// GTAO that also skips anything flagged userData.noAO (one scene walk, like the original).
class CityAO extends GTAOPass {
  _overrideVisibility() {
    const cache = this._visibilityCache;
    this.scene.traverse(o => { if ((o.isPoints || o.isLine || o.userData.noAO) && o.visible) { o.visible = false; cache.push(o); } });
  }
}
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, contrast: { value: 1 }, saturation: { value: 1 }, vignette: { value: 0 }, lift: { value: new THREE.Vector3() }, warm: { value: 0 }, aspect: { value: 1 }, speed: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float contrast, saturation, vignette, warm, aspect, speed; uniform vec3 lift; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      if (speed > 0.001) {                                       // radial speed blur toward the edges
        vec2 dir = vUv - 0.5; float k = speed * smoothstep(0.15, 0.7, length(dir * vec2(aspect, 1.0)));
        for (int i = 1; i <= 5; i++) c += texture2D(tDiffuse, vUv - dir * k * float(i) * 0.012).rgb;
        c /= 6.0;
      }
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation);                         // saturation
      c = (c - 0.5) * contrast + 0.5;                          // contrast around mid-grey
      c += lift * (1.0 - l);                                   // cool shadows
      c += vec3(warm, warm * 0.45, -warm * 0.4) * l;           // warm highlights
      vec2 v = (vUv - 0.5) * vec2(aspect, 1.0);
      c *= 1.0 - vignette * smoothstep(0.35, 1.05, length(v));
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};
let composer = null, aoPass = null, bloom = null, grade = null, quality = QUALITY.high, qualityName = 'high';
function buildComposer() {
  if (composer) { composer.renderTarget1.dispose(); composer.renderTarget2.dispose(); composer = null; }
  if (!quality.post) return;
  const pr = renderer.getPixelRatio(), w = innerWidth, h = innerHeight;
  const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: quality.samples });
  composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(pr); composer.setSize(w, h);
  composer.addPass(new RenderPass(scene, camera));
  aoPass = null;
  if (quality.ao > 0) {
    aoPass = new CityAO(scene, camera, Math.round(w * pr * quality.ao), Math.round(h * pr * quality.ao));
    const A = GFX.AO;
    aoPass.updateGtaoMaterial({ radius: A.radius, distanceExponent: A.distanceExponent, thickness: A.thickness, scale: A.scale, samples: A.samples });
    aoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    aoPass.blendIntensity = A.intensity;
    const scaleAO = quality.ao, setSize = aoPass.setSize.bind(aoPass);
    aoPass.setSize = (sw, sh) => setSize(Math.round(sw * scaleAO), Math.round(sh * scaleAO));   // AO at reduced resolution
    composer.addPass(aoPass);
  }
  bloom = new UnrealBloomPass(new THREE.Vector2(w, h), GFX.BLOOM.strength[0], GFX.BLOOM.radius, GFX.BLOOM.threshold[0]);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  grade = new ShaderPass(GradeShader);
  const G = GFX.GRADE;
  grade.uniforms.contrast.value = G.contrast; grade.uniforms.saturation.value = G.saturation; grade.uniforms.vignette.value = G.vignette;
  grade.uniforms.lift.value.set(...G.lift); grade.uniforms.warm.value = G.warm;
  composer.addPass(grade);
}
export function applyQuality(name) {
  quality = QUALITY[name] || QUALITY.high; qualityName = name;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, quality.pr)); renderer.setSize(innerWidth, innerHeight);
  sun.castShadow = quality.shadow;
  sun.shadow.radius = quality.radius;
  if (sun.shadow.mapSize.x !== quality.map) { sun.shadow.mapSize.set(quality.map, quality.map); ENGINE.SHADOW_MAP = quality.map; if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
  scene.fog.far = quality.fog; scene.fog.near = quality.fog * 0.25;
  buildComposer();
  refreshEnv(true);
  return quality;
}
export const currentQuality = () => qualityName;
export function resizeGraphics() {
  renderer.setSize(innerWidth, innerHeight);
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(innerWidth, innerHeight); }
}

// Once a frame: follow the time of day, then draw.
export function renderFrame() {
  renderer.info.reset();
  refreshEnv(false);
  const night = env.night;
  scene.environmentIntensity = lerp(GFX.ENV_INTENSITY[1], GFX.ENV_INTENSITY[0], night);
  hemi.intensity *= GFX.HEMI_WITH_ENV;              // engine.updateSun set the full value this frame
  if (sky.material.uniforms.time) { sky.material.uniforms.time.value = game.time; sky.material.uniforms.night.value = night; }
  if (composer) {
    bloom.strength = lerp(GFX.BLOOM.strength[0], GFX.BLOOM.strength[1], night);
    bloom.threshold = lerp(GFX.BLOOM.threshold[0], GFX.BLOOM.threshold[1], night);
    grade.uniforms.aspect.value = innerWidth / innerHeight;
    const pv = game.player && game.player.vehicle, kmh = pv ? Math.abs(pv.speed) * 3.6 : 0;
    grade.uniforms.speed.value = lerp(grade.uniforms.speed.value, clamp((kmh - 90) / 110, 0, 1) * GFX.SPEED_BLUR, 0.1);
    composer.render();
  } else renderer.render(scene, camera);
  hemi.intensity /= GFX.HEMI_WITH_ENV;
}
