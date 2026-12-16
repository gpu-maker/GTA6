// audio.js — every sound is synthesised with the Web Audio API (no files):
// gunshots, explosions, screams, punches, reloads, cash, the shop alarm, plus the
// continuous vehicle sounds (engine, tyre squeal, horn, police siren). The car
// radio's music lives in radio.js and plays through this module's mixer.
import { camera, clamp } from './engine.js';

// ----------------------------- TUNABLES ------------------------------
export const AUDIO = {
  MASTER: 0.55,
  SIREN_RANGE: 160,   // police sirens are audible this far away
  // engine pitch per vehicle kind: [idle Hz, redline Hz, filter brightness]
  ENGINES: { sedan: [34, 150, 1], sports: [46, 230, 1.4], truck: [26, 105, 0.7], bike: [58, 300, 1.6], police: [36, 170, 1.1], taxi: [34, 150, 1] },
  FALLOFF: 22,        // metres at which a sound is at half volume
  MAX_DIST: 260,      // sounds further away are skipped
};

let ctx = null, master = null, noise = null, volume = 1;
export const getAudio = () => (ctx && ctx.state === 'running' ? { ctx, master, noise } : null);
export function setVolume(v) { volume = v; if (master) master.gain.value = AUDIO.MASTER * v; }
// Must be called from a user gesture (the Play button).
export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const comp = ctx.createDynamicsCompressor();
    master = ctx.createGain(); master.gain.value = AUDIO.MASTER * volume;
    master.connect(comp).connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch (err) { ctx = null; }
}

// Output node for a sound at a world position (distance volume + stereo pan).
function out(pos, vol = 1) {
  const g = ctx.createGain();
  let v = vol;
  if (pos) {
    const dx = pos.x - camera.position.x, dy = pos.y - camera.position.y, dz = pos.z - camera.position.z;
    const d = Math.hypot(dx, dy, dz);
    if (!(d <= AUDIO.MAX_DIST)) return null;          // also rejects NaN positions
    v *= 1 / (1 + d / AUDIO.FALLOFF);
    if (ctx.createStereoPanner) {
      const e = camera.matrixWorld.elements; // camera right = first column
      const p = ctx.createStereoPanner();
      const pan = clamp((dx * e[0] + dy * e[1] + dz * e[2]) / (d || 1), -1, 1) * 0.75;
      p.pan.value = Number.isFinite(pan) ? pan : 0;
      g.connect(p).connect(master);
    } else g.connect(master);
  } else g.connect(master);
  g.gain.value = Number.isFinite(v) ? v : 0;
  return g;
}
function noiseBurst(dest, t, dur, type, freq, q, vol, freqEnd) {
  const src = ctx.createBufferSource(); src.buffer = noise;
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(dest); src.start(t, Math.random()); src.stop(t + dur + 0.05);
}
function tone(dest, t, dur, type, f0, f1, vol) {
  const o = ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(dest); o.start(t); o.stop(t + dur + 0.05);
}

const GUNS = { // noise length, filter freq, thump Hz, volume
  pistol: [0.16, 1800, 140, 1.0], smg: [0.09, 2400, 160, 0.75], shotgun: [0.32, 900, 90, 1.3],
  rifle: [0.14, 2200, 120, 1.0], sniper: [0.45, 1400, 80, 1.4], police: [0.15, 1900, 140, 0.9],
};
// Sounds are decoration: a failure here must never break the game loop.
export function sfx(name, pos, opt = {}) {
  if (!ctx || ctx.state !== 'running') return;
  try { playSfx(name, pos, opt); } catch (err) { /* ignore a sound that couldn't be built */ }
}
function playSfx(name, pos, opt) {
  const t = ctx.currentTime;
  if (GUNS[name]) {
    const [dur, fq, th, vol] = GUNS[name], o = out(pos, vol); if (!o) return;
    noiseBurst(o, t, dur, 'bandpass', fq, 0.7, 1.4, fq * 0.4);
    noiseBurst(o, t, 0.03, 'highpass', 4000, 0.5, 0.8);
    tone(o, t, 0.14, 'sine', th, 40, 0.9);
    if (name === 'sniper') { const dl = ctx.createDelay(); dl.delayTime.value = 0.28; const fb = ctx.createGain(); fb.gain.value = 0.35; o.connect(dl); dl.connect(fb).connect(dl); dl.connect(master); }
    return;
  }
  switch (name) {
    case 'explosion': { const o = out(pos, 2.2); if (!o) return; noiseBurst(o, t, 1.6, 'lowpass', 900, 0.5, 1.6, 90); tone(o, t, 0.9, 'sine', 70, 22, 1.4); break; }
    case 'scream': {
      const o = out(pos, 0.5); if (!o) return;
      const p = opt.pitch || 1, dur = 0.9 + Math.random() * 0.4;
      const osc = ctx.createOscillator(); osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(380 * p, t); osc.frequency.linearRampToValueAtTime(620 * p, t + 0.18); osc.frequency.linearRampToValueAtTime(430 * p, t + dur);
      const lfo = ctx.createOscillator(); lfo.frequency.value = 7; const lg = ctx.createGain(); lg.gain.value = 18 * p; lfo.connect(lg).connect(osc.frequency);
      const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 900 * p; f1.Q.value = 4;
      const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 2400 * p; f2.Q.value = 6;
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + 0.06); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(f1).connect(g); osc.connect(f2).connect(g); g.connect(o);
      osc.start(t); lfo.start(t); osc.stop(t + dur + 0.05); lfo.stop(t + dur + 0.05);
      break;
    }
    case 'punch': { const o = out(pos, 0.9); if (!o) return; noiseBurst(o, t, 0.09, 'lowpass', 700, 0.7, 1.2); tone(o, t, 0.1, 'sine', 110, 50, 0.8); break; }
    case 'hurt': { const o = out(pos, 0.6); if (!o) return; noiseBurst(o, t, 0.12, 'lowpass', 500, 0.8, 0.8); tone(o, t, 0.18, 'triangle', 190, 120, 0.5); break; }
    case 'click': { const o = out(pos, 0.5); if (!o) return; tone(o, t, 0.03, 'square', 2200, 1800, 0.3); break; }
    case 'reload': { const o = out(pos, 0.6); if (!o) return; tone(o, t, 0.04, 'square', 900, 700, 0.3); noiseBurst(o, t + 0.05, 0.05, 'highpass', 3000, 0.6, 0.5); break; }
    case 'cash': { const o = out(null, 0.5); [1046, 1318, 1568, 2093].forEach((f, i) => tone(o, t + i * 0.06, 0.12, 'sine', f, f, 0.5)); break; }
    case 'alarm': {
      const o = out(pos, 0.7); if (!o) return;
      for (let i = 0; i < 10; i++) { tone(o, t + i * 0.22, 0.18, 'square', 1250, 1250, 0.18); tone(o, t + i * 0.22, 0.18, 'square', 1310, 1310, 0.12); }
      break;
    }
    case 'whistle': { const o = out(pos, 0.5); if (!o) return; tone(o, t, 0.18, 'sine', 2600, 2900, 0.4); tone(o, t + 0.22, 0.35, 'sine', 2900, 2500, 0.4); break; }
    case 'swing': { const o = out(pos, 0.35); if (!o) return; noiseBurst(o, t, 0.16, 'bandpass', 900, 1.2, 0.7, 2600); break; }
    case 'thud': { const o = out(pos, 0.6); if (!o) return; noiseBurst(o, t, 0.12, 'lowpass', 300, 0.7, 0.9); break; }
    case 'wheel': { const o = out(null, 0.25); tone(o, t, 0.05, 'triangle', 660, 880, 0.3); break; }
    case 'crash': {
      const k = clamp(opt.power ?? 1, 0.2, 2), o = out(pos, 0.9 * k); if (!o) return;
      noiseBurst(o, t, 0.35, 'lowpass', 1400, 0.6, 1.4, 200); tone(o, t, 0.25, 'sine', 90, 40, 0.9);
      noiseBurst(o, t + 0.02, 0.22, 'bandpass', 3200, 3, 0.5 * k, 1800);   // metal + glass tinkle
      break;
    }
    case 'door': { const o = out(pos, 0.5); if (!o) return; noiseBurst(o, t, 0.08, 'lowpass', 600, 0.8, 1); tone(o, t, 0.08, 'sine', 140, 70, 0.5); break; }
    case 'glass': { const o = out(pos, 0.7); if (!o) return; noiseBurst(o, t, 0.4, 'highpass', 4200, 1.2, 0.9); for (let i = 0; i < 5; i++) tone(o, t + i * 0.05, 0.08, 'sine', 3000 + Math.random() * 2500, 2400, 0.12); break; }
    case 'honk': { const o = out(pos, 0.55); if (!o) return; const d = opt.dur ?? 0.35; tone(o, t, d, 'square', 392, 392, 0.12); tone(o, t, d, 'square', 494, 494, 0.1); break; }
    case 'checkpoint': { const o = out(null, 0.5); [784, 1175].forEach((f, i) => tone(o, t + i * 0.08, 0.18, 'triangle', f, f, 0.5)); break; }
    case 'fail': { const o = out(null, 0.5); [392, 311, 233].forEach((f, i) => tone(o, t + i * 0.16, 0.3, 'triangle', f, f * 0.98, 0.45)); break; }
    case 'success': { const o = out(null, 0.5); [523, 659, 784, 1047].forEach((f, i) => tone(o, t + i * 0.1, 0.28, 'triangle', f, f, 0.5)); break; }
    case 'buy': { const o = out(null, 0.45); tone(o, t, 0.06, 'square', 1400, 1400, 0.2); [1318, 1760].forEach((f, i) => tone(o, t + 0.07 + i * 0.07, 0.14, 'sine', f, f, 0.45)); break; }
    case 'deny': { const o = out(null, 0.4); tone(o, t, 0.18, 'square', 180, 150, 0.25); break; }
  }
}

/* =====================================================================
   CONTINUOUS VEHICLE SOUNDS — one engine/skid/horn voice for the player's
   vehicle and one siren voice for the nearest police car with lights on.
   ===================================================================== */
let car = null, siren = null;
// Only re-target a parameter when the value really changes (keeps the automation timeline short).
function setT(param, v, t, tc) {
  if (param._last !== undefined && Math.abs(v - param._last) <= Math.abs(param._last) * 0.01 + 1e-4) return;
  param._last = v; param.setTargetAtTime(v, t, tc);
}
function buildCar() {
  const g = ctx.createGain(); g.gain.value = 0; g.connect(master);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3; lp.connect(g);
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.connect(lp); o1.start();
  const o2 = ctx.createOscillator(); o2.type = 'square'; const g2 = ctx.createGain(); g2.gain.value = 0.45; o2.connect(g2).connect(lp); o2.start();
  // tyre squeal: band-passed noise
  const sk = ctx.createBufferSource(); sk.buffer = noise; sk.loop = true;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 2.5;
  const sg = ctx.createGain(); sg.gain.value = 0; sk.connect(bp).connect(sg).connect(master); sk.start();
  // horn: two detuned squares
  const hg = ctx.createGain(); hg.gain.value = 0; const hl = ctx.createBiquadFilter(); hl.type = 'lowpass'; hl.frequency.value = 2200;
  hl.connect(hg).connect(master);
  for (const f of [392, 494]) { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f; o.connect(hl); o.start(); }
  car = { g, lp, o1, o2, sg, bp, hg };
}
// rpm 0..1, load 0..1 (throttle), skid 0..1, horn bool. on=false fades everything out.
export function carSound(on, kind, rpm, load, skid, horn) {
  if (!ctx || ctx.state !== 'running') return;
  try {
    if (!car) buildCar();
    const t = ctx.currentTime, [f0, f1, bright] = AUDIO.ENGINES[kind] || AUDIO.ENGINES.sedan;
    const f = f0 + (f1 - f0) * clamp(rpm, 0, 1);
    setT(car.o1.frequency, f, t, 0.03); setT(car.o2.frequency, f * 0.5, t, 0.03);
    setT(car.lp.frequency, (260 + rpm * 1400 + load * 700) * bright, t, 0.05);
    setT(car.g.gain, on ? 0.07 + load * 0.08 + rpm * 0.05 : 0, t, on ? 0.05 : 0.15);
    setT(car.sg.gain, on ? clamp(skid, 0, 1) * 0.22 : 0, t, 0.05);
    setT(car.bp.frequency, 1300 + skid * 500, t, 0.1);
    setT(car.hg.gain, on && horn ? 0.1 : 0, t, 0.02);
  } catch (err) { /* ignore */ }
}
// Siren for the nearest police car with its lights on (pos = null silences it).
export function sirenSound(pos, wail) {
  if (!ctx || ctx.state !== 'running') return;
  try {
    if (!siren) {
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (p) g.connect(p).connect(master); else g.connect(master);
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 900;
      const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 900; const g2 = ctx.createGain(); g2.gain.value = 0.12;
      o.connect(g); o2.connect(g2).connect(g); o.start(); o2.start();
      siren = { g, p, o, o2 };
    }
    const t = ctx.currentTime;
    if (!pos) { setT(siren.g.gain, 0, t, 0.2); return; }
    const dx = pos.x - camera.position.x, dz = pos.z - camera.position.z, d = Math.hypot(dx, dz);
    const v = d > AUDIO.SIREN_RANGE ? 0 : 0.16 / (1 + d / 30);
    // "wail" sweeps slowly; otherwise a fast two-tone "yelp"
    const f = wail ? 700 + 650 * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 0.22)) : (Math.floor(t * 4) % 2 ? 950 : 1250);
    setT(siren.o.frequency, f, t, 0.02); setT(siren.o2.frequency, f, t, 0.02);
    setT(siren.g.gain, v, t, 0.1);
    if (siren.p && d > 0.01) { const e = camera.matrixWorld.elements; setT(siren.p.pan, clamp((dx * e[0] + dz * e[2]) / d, -1, 1) * 0.7, t, 0.1); }
  } catch (err) { /* ignore */ }
}
