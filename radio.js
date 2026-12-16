// radio.js — the car radio: three stations of original procedural music made
// with the Web Audio API. Each "song" is generated from a seed (key, scale,
// chord progression, bass line, arpeggio and melody) and played by small synth
// voices on a look-ahead scheduler. R in a vehicle changes station.
import { mulberry32 } from './engine.js';
import { getAudio } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const RADIO = {
  VOLUME: 0.34,          // radio level relative to the rest of the game
  LOOKAHEAD: 0.3,        // seconds of music scheduled ahead
  TICK_MS: 60,
  SONG_BARS: 40,         // bars per generated song
};
const STATIONS = [
  { name: 'Tidewater 88.1', tag: 'synthwave after dark', style: 'synth', bpm: 96, seed: 11 },
  { name: 'Pulse 104.7', tag: 'non-stop club', style: 'house', bpm: 124, seed: 23 },
  { name: 'Lowtide Beats 93.5', tag: 'lo-fi for the long way home', style: 'lofi', bpm: 82, seed: 37 },
];
const WORDS_A = ['Neon', 'Harbor', 'Midnight', 'Coastline', 'Static', 'Velvet', 'Sunset', 'Glass', 'Overpass', 'Saltwater', 'Chrome', 'Paper', 'Lowlight', 'Cedar'];
const WORDS_B = ['Drive', 'Lights', 'Run', 'Signal', 'Dream', 'Hearts', 'Boulevard', 'Echoes', 'Tides', 'Getaway', 'Avenue', 'Weather', 'Skyline', 'Rain'];
const ARTISTS = ['The Night Shift', 'Kova', 'Juno Vale', 'Static Bloom', 'Marlo & the Tides', 'DJ Ferrous', 'Lowtide Kid', 'Silver Arcade', 'Paloma Static', 'Gridlock Kings'];
const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], major: [0, 2, 4, 5, 7, 9, 11] };
const PROGS = [[0, 5, 2, 6], [0, 3, 4, 4], [0, 6, 5, 4], [0, 2, 5, 4], [5, 3, 0, 4], [0, 4, 5, 3]];

let A = null, bus = null, filt = null, delay = null, timer = null;
let station = -1, wanted = false, playing = false, step = 0, nextT = 0, song = null, songN = [0, 0, 0], volume = 1;
export const radioState = { station: -1, name: 'Radio off', song: '', changed: 0 };

const freq = m => 440 * Math.pow(2, (m - 69) / 12);
function setup() {
  const a = getAudio(); if (!a) return false;
  if (A) return true;
  A = a;
  bus = A.ctx.createGain(); bus.gain.value = 0;
  filt = A.ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 5200;   // car-interior softening
  bus.connect(filt).connect(A.master);
  // a little space: filtered feedback delay used as an echo send
  delay = A.ctx.createDelay(1.5); const fb = A.ctx.createGain(), lp = A.ctx.createBiquadFilter();
  fb.gain.value = 0.32; lp.type = 'lowpass'; lp.frequency.value = 2400;
  delay.connect(lp).connect(fb).connect(delay); lp.connect(bus);
  return true;
}

// ------------------------------ SONGS --------------------------------
function newSong(si) {
  const st = STATIONS[si], r = mulberry32(st.seed * 7919 + songN[si]++ * 104729);
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const scale = st.style === 'house' ? pick([SCALES.minor, SCALES.dorian]) : st.style === 'lofi' ? pick([SCALES.major, SCALES.dorian]) : SCALES.minor;
  const root = 38 + Math.floor(r() * 8);
  const deg = (d, oct = 0) => root + 12 * (oct + Math.floor(d / 7)) + scale[((d % 7) + 7) % 7];
  const arp = Array.from({ length: 16 }, () => pick([0, 2, 4, 7, 4, 2, 9]));
  const motif = Array.from({ length: 16 }, (_, k) => (r() < (k % 4 === 0 ? 0.75 : 0.35) ? pick([0, 1, 2, 4, 5, 7, 9]) : -1));
  return {
    title: pick(WORDS_A) + ' ' + pick(WORDS_B), artist: pick(ARTISTS),
    prog: pick(PROGS), deg, arp, motif, kickAlt: r() < 0.5, bassStyle: Math.floor(r() * 3), bars: RADIO.SONG_BARS,
  };
}

// ---------------------------- INSTRUMENTS ----------------------------
function env(g, t, a, peak, d, sus = 0.0001) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(Math.max(0.0001, sus), t + a + d); }
function osc(type, f, t, dur, dest, detune = 0) { const o = A.ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.detune.value = detune; o.connect(dest); o.start(t); o.stop(t + dur + 0.05); return o; }
function noise(t, dur, dest) { const s = A.ctx.createBufferSource(); s.buffer = A.noise; s.connect(dest); s.start(t, Math.random()); s.stop(t + dur + 0.02); }
function gain(dest) { const g = A.ctx.createGain(); g.connect(dest); return g; }
const I = {
  kick(t, v = 1) { const g = gain(bus); env(g, t, 0.003, 0.9 * v, 0.32); const o = osc('sine', 150, t, 0.4, g); o.frequency.exponentialRampToValueAtTime(42, t + 0.14); },
  snare(t, v = 1, wet = 0) {
    const g = gain(bus); env(g, t, 0.002, 0.35 * v, 0.16); const f = A.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.8; f.connect(g); noise(t, 0.2, f);
    const g2 = gain(bus); env(g2, t, 0.002, 0.25 * v, 0.08); osc('triangle', 185, t, 0.1, g2);
    if (wet) { const s = gain(delay); s.gain.value = wet; g.connect(s); }
  },
  clap(t, v = 1) { const f = A.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300; f.Q.value = 1.2; const g = gain(bus); f.connect(g); for (let k = 0; k < 3; k++) { const gg = A.ctx.createGain(); gg.connect(f); env(gg, t + k * 0.012, 0.001, 0.45 * v, 0.05 + k * 0.03); noise(t + k * 0.012, 0.15, gg); } },
  hat(t, v = 1, open = false) { const f = A.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7200; const g = gain(bus); f.connect(g); env(g, t, 0.001, 0.13 * v, open ? 0.22 : 0.04); noise(t, open ? 0.3 : 0.06, f); },
  bass(t, m, dur, type = 'sawtooth', cut = 520) {
    const f = A.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 6; f.frequency.setValueAtTime(cut * 2.6, t); f.frequency.exponentialRampToValueAtTime(cut, t + dur * 0.6);
    const g = gain(bus); f.connect(g); env(g, t, 0.005, 0.32, dur, 0.08); osc(type, freq(m), t, dur, f); osc('square', freq(m - 12), t, dur, f);
  },
  pad(t, notes, dur, bright = 1100) {
    const f = A.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = bright; const g = gain(bus); f.connect(g);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.06, t + 0.25); g.gain.setValueAtTime(0.06, t + dur - 0.3); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    for (const m of notes) { osc('sawtooth', freq(m), t, dur, f, -7); osc('sawtooth', freq(m), t, dur, f, 7); }
  },
  stab(t, notes, v = 1) {
    const f = A.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 4; f.frequency.setValueAtTime(3200, t); f.frequency.exponentialRampToValueAtTime(500, t + 0.18);
    const g = gain(bus); f.connect(g); env(g, t, 0.003, 0.11 * v, 0.2); for (const m of notes) osc('square', freq(m), t, 0.25, f);
    const s = gain(delay); s.gain.value = 0.35; g.connect(s);
  },
  pluck(t, m, v = 1, wet = 0.4, type = 'sawtooth') {
    const f = A.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(600, t + 0.2);
    const g = gain(bus); f.connect(g); env(g, t, 0.003, 0.08 * v, 0.22); osc(type, freq(m), t, 0.3, f);
    if (wet) { const s = gain(delay); s.gain.value = wet; g.connect(s); }
  },
  lead(t, m, dur, v = 1) { const g = gain(bus); env(g, t, 0.02, 0.07 * v, dur, 0.02); osc('square', freq(m), t, dur, g, 4); const s = gain(delay); s.gain.value = 0.3; g.connect(s); },
  keys(t, notes, dur) {   // electric-piano-ish: sine + soft triangle with a slow tremolo
    for (const m of notes) {
      const g = gain(bus); env(g, t, 0.01, 0.07, dur, 0.01);
      osc('sine', freq(m), t, dur, g); const g2 = A.ctx.createGain(); g2.gain.value = 0.35; g2.connect(g); osc('triangle', freq(m + 12), t, dur * 0.4, g2);
    }
  },
  crackle(t, len) { for (let k = 0; k < 3; k++) { const tt = t + Math.random() * len, f = A.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2500; const g = gain(bus); f.connect(g); env(g, tt, 0.001, 0.05 * Math.random(), 0.01); noise(tt, 0.02, f); } },
  static(t) { const f = A.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2200; f.Q.value = 0.5; const g = gain(bus); f.connect(g); env(g, t, 0.01, 0.25, 0.35); noise(t, 0.4, f); },
};

// ------------------------------ PLAYBACK -----------------------------
// One 16th-note step of the current song.
function playStep(t, s16) {
  const st = STATIONS[station], S = song, bar = Math.floor(step / 16) % S.bars, k = step % 16;
  const chordDeg = S.prog[bar % 4], d = S.deg;
  const triad = [d(chordDeg, 1), d(chordDeg + 2, 1), d(chordDeg + 4, 1)];
  const section = bar < 4 ? 'intro' : bar >= S.bars - 4 ? 'outro' : (Math.floor(bar / 8) % 2 ? 'B' : 'A');
  const full = section === 'A' || section === 'B';
  if (st.style === 'synth') {
    if (k === 0 || k === 8 || (S.kickAlt && k === 10)) I.kick(t, 0.9);
    if (full && (k === 4 || k === 12)) I.snare(t, 1, 0.45);
    if (k % 2 === 0) I.hat(t, k % 4 === 2 ? 0.9 : 0.5);
    if (k % 2 === 0 && section !== 'intro') I.bass(t, d(chordDeg) + (k % 4 === 2 ? 12 : 0), s16 * 1.8, 'sawtooth', 420);
    if (k === 0) I.pad(t, triad, s16 * 16, 1300);
    if (full) I.pluck(t, d(chordDeg + S.arp[k], 2), 0.8, 0.35);
    if (section === 'B' && S.motif[k] >= 0 && k % 2 === 0) I.lead(t, d(chordDeg + S.motif[k], 2), s16 * 2);
  } else if (st.style === 'house') {
    if (k % 4 === 0) I.kick(t, 1);
    if (full && (k === 4 || k === 12)) I.clap(t);
    if (k % 4 === 2) I.hat(t, 1, true); else if (full) I.hat(t, 0.35);
    if (k % 4 === 2 && section !== 'intro') I.bass(t, d(chordDeg) + (S.bassStyle === 1 && k === 10 ? 7 : 0), s16 * 1.6, 'square', 360);
    if (full && (k === 3 || k === 10 || (S.bassStyle === 2 && k === 14))) I.stab(t, triad);
    if (section === 'B' && k % 2 === 1) I.pluck(t, d(chordDeg + S.arp[k], 2), 0.55, 0.3, 'square');
  } else {   // lo-fi
    if (k === 0 || k === 7 || k === 10) I.kick(t, 0.6);
    if (k === 4 || k === 12) I.snare(t, 0.5, 0.15);
    if (k % 2 === 0) I.hat(t, 0.25 + Math.random() * 0.25);
    if (k === 0 || k === 8) I.keys(t, [d(chordDeg, 1), d(chordDeg + 2, 1), d(chordDeg + 4, 1), d(chordDeg + 6, 1)], s16 * 7.5);
    if ((k === 0 || k === 10) && section !== 'intro') I.bass(t, d(chordDeg + (k === 10 ? 4 : 0)), s16 * 5, 'triangle', 600);
    if (section === 'B' && S.motif[k] >= 0 && k % 4 === 0) I.pluck(t, d(chordDeg + S.motif[k], 2), 0.7, 0.25, 'triangle');
    if (k === 0) I.crackle(t, s16 * 16);
  }
}
function tick() {
  if (!A || station < 0) return;
  const st = STATIONS[station], s16 = 60 / st.bpm / 4;
  if (nextT < A.ctx.currentTime) nextT = A.ctx.currentTime + 0.05;
  while (nextT < A.ctx.currentTime + RADIO.LOOKAHEAD) {
    if (!song || Math.floor(step / 16) >= song.bars) { song = newSong(station); step = 0; announce(); }
    const swing = st.style === 'lofi' && step % 2 === 1 ? s16 * 0.18 : 0;
    try { playStep(nextT + swing, s16); } catch (err) { /* a skipped note is fine */ }
    nextT += s16; step++;
  }
}
function announce() {
  radioState.station = station; radioState.name = STATIONS[station].name; radioState.song = song ? `${song.title} · ${song.artist}` : '';
  radioState.tag = STATIONS[station].tag; radioState.changed = performance.now();
}
function apply() {
  const on = wanted && station >= 0;
  if (!setup()) return;
  const t = A.ctx.currentTime;
  bus.gain.setTargetAtTime(on ? RADIO.VOLUME * volume : 0, t, on ? 0.15 : 0.25);
  if (on && !timer) timer = setInterval(tick, RADIO.TICK_MS);
  if (!on && timer) { clearInterval(timer); timer = null; }
  playing = on;
}

// Called by the game: whether the player is in a vehicle with the radio on.
export function radioActive(on) { if (on !== wanted) { wanted = on; apply(); if (on && station >= 0) announce(); } }
export function radioNext() {
  station = station + 1 >= STATIONS.length ? -1 : station + 1;
  song = null; step = 0;
  if (setup() && station >= 0) I.static(A.ctx.currentTime);
  if (station < 0) { radioState.station = -1; radioState.name = 'Radio off'; radioState.song = ''; radioState.changed = performance.now(); }
  apply();
}
export function radioRandom() { if (station < 0) { station = Math.floor(Math.random() * STATIONS.length); song = null; step = 0; } apply(); }
export function setRadioVolume(v) { volume = v; if (playing) apply(); }
export const radioStations = STATIONS;
