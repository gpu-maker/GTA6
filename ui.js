// ui.js — the HUD: health/armor, money, wanted stars, weapon + ammo, crosshair,
// hit markers, sniper scope, damage flash, robbery/arrest bars, the radial
// weapon wheel, the rotating minimap, speedometer + radio, mission objective,
// banners and prompts, the Iron & Lead shop menu (with a rotating 3D preview),
// the pause menu (controls, graphics, sensitivity, volume), death/arrest screens.
import * as THREE from 'three';
import { game, bus, renderer, camera, scene, sun, ENGINE, env, wrapAngle, clamp, lerp } from './engine.js';
import { chunks, buildQueue, districtAt, GRID, RH, ROAD_W, cellX0, blockRect, cellZone, CITY_EDGE, CITY_HALF, terrainHeight, WH, PIER, POI, SPECIAL } from './city.js';
import { world } from './engine.js';
import { PLAYER, SETTINGS, input, isTouch, tryLock, releaseMouse } from './player.js';
import { WEAPONS, WEAPON_ORDER, makeWeaponModel } from './weapons.js';
import { ICONS, iconSvg } from './icons.js';
import { wanted, POLICE, officersActive, policeUnits } from './police.js';
import { robberyProgress, gasStations, gunStoreList, SHOP, itemInfo, buyItem } from './stores.js';
import { pedCount } from './pedestrians.js';
import { vehicles, findEnterable } from './vehicle.js';
import { TRAFFIC } from './traffic.js';
import { missionState } from './missions.js';
import { radioState, setRadioVolume } from './radio.js';
import { applyQuality, QUALITY } from './graphics.js';
import { sfx, setVolume } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const UI = {
  TOAST_TIME: 2.8,
  DISTRICT_TIME: 3.2,
  MAP_RES: 2,              // metres per pixel of the pre-drawn minimap
  MAP_SCALE: [0.55, 0.32], // minimap pixels per metre: on foot, at full speed
  BANNER_TIME: 3.6,
  WHEEL_INNER: 80,         // weapon wheel ring radii (SVG units)
  WHEEL_OUTER: 208,
};

const $ = id => document.getElementById(id);
let toastT = 0, districtT = 0, lastDistrict = '', hurtT = 0, hitT = 0, cashT = 0, hudT = 0, hintShown = false;
let fpsAcc = 0, fpsN = 0, fps = 0, wheelSel = -1, shownMoney = -1, overlayOn = false, shownIcon = '';
let bannerT = 0, lastRadio = 0, promptT = 0, mapScale = 0.55, lastPauseAt = 0;
const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>';

export function toast(msg, secs = UI.TOAST_TIME) { $('toast').textContent = msg; $('toast').classList.add('show'); toastT = secs; }
export function showOverlay(big, small) {
  $('overBig').textContent = big; $('overSmall').textContent = small;
  $('over').classList.add('show'); overlayOn = true;
}
export function hideOverlay() { $('over').classList.remove('show'); overlayOn = false; }

export function initUI() {
  $('stars').innerHTML = Array.from({ length: 5 }, () => `<span class="star">${STAR_SVG}</span>`).join('');
  buildWheel();
  $('weapon').addEventListener('click', () => { if (game.started && game.player.alive && !input.wheelOpen) openWheel('toggle'); });
  bus.on('openWheel', () => { if (game.started && game.player.alive && !input.wheelOpen) openWheel('toggle'); });
  bus.on('toast', m => toast(m));
  bus.on('hint', m => { if (!hintShown) { hintShown = true; toast(m, 4.5); } });
  bus.on('toggleStats', () => $('stats').classList.toggle('show'));
  bus.on('playerHurt', () => { hurtT = 0.45; });
  bus.on('hitmarker', e => { hitT = 0.18; $('hitm').className = e.kill ? 'show kill' : e.head ? 'show head' : 'show'; });
  bus.on('cash', n => { cashT = 1.6; $('cashUp').textContent = '+$' + n.toLocaleString(); });
  bus.on('wanted', s => { if (s > 0) $('stars').classList.add('pulse'); setTimeout(() => $('stars').classList.remove('pulse'), 900); });
  bus.on('banner', b => { $('bBig').textContent = b.big; $('bSmall').textContent = b.small || ''; $('banner').className = 'show ' + (b.kind || ''); bannerT = b.kind === 'go' ? 1.2 : UI.BANNER_TIME; });
  bus.on('openShop', g => openShop(g));
  bus.on('closeShop', () => closeShop());
  bus.on('pause', on => { if (!game.started || game.menuOpen) return; lastPauseAt = performance.now(); setPaused(on); });
  bus.on('pauseToggle', () => {
    if (game.menuOpen === 'shop') { closeShop(); return; }
    if (!game.started || input.wheelOpen || performance.now() - lastPauseAt < 250) return;
    setPaused(!game.paused); if (game.paused) releaseMouse();
  });
  buildMapBase();
  initShop();
  initPause();
}

// ---------------------------- WEAPON WHEEL ---------------------------
// A radial menu of every weapon slot. Hold Tab (release to equip), or click the
// weapon panel / tap WPN to open it and click a slice. Mouse direction, hover
// and the scroll wheel all move the highlight. Time slows while it's open.
const SVGNS = 'http://www.w3.org/2000/svg';
function slicePath(r0, r1, a0, a1) {
  const P = (r, a) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`;
  return `M${P(r0, a0)} L${P(r1, a0)} A${r1} ${r1} 0 0 1 ${P(r1, a1)} L${P(r0, a1)} A${r0} ${r0} 0 0 0 ${P(r0, a0)} Z`;
}
function buildWheel() {
  const n = WEAPON_ORDER.length, span = Math.PI * 2 / n, R0 = UI.WHEEL_INNER, R1 = UI.WHEEL_OUTER, gap = 0.012;
  let html = '';
  WEAPON_ORDER.forEach((id, k) => {
    const mid = -Math.PI / 2 + k * span, a0 = mid - span / 2 + gap, a1 = mid + span / 2 - gap, rm = (R0 + R1) / 2 + 4;
    const cx = Math.cos(mid) * rm, cy = Math.sin(mid) * rm;
    html += `<g class="seg" data-k="${k}" data-id="${id}">
      <path class="slice" d="${slicePath(R0, R1, a0, a1)}"/>
      <svg class="ico" fill="currentColor" x="${(cx - 34).toFixed(1)}" y="${(cy - 30).toFixed(1)}" width="68" height="34" viewBox="0 0 100 50">${ICONS[id]}</svg>
      <text class="nm" x="${cx.toFixed(1)}" y="${(cy + 18).toFixed(1)}">${WEAPONS[id].name}</text>
      <text class="am" x="${cx.toFixed(1)}" y="${(cy + 33).toFixed(1)}"></text>
      <text class="key" x="${(Math.cos(mid) * (R1 - 16)).toFixed(1)}" y="${(Math.sin(mid) * (R1 - 16) + 4).toFixed(1)}">${k + 1}</text>
    </g>`;
  });
  html += `<circle class="hub" r="${R0 - 6}"/>
    <text id="wcName" class="hubName" y="-20">Fists</text>
    <text id="wcAmmo" class="hubAmmo" y="0"></text>`;
  ['Damage', 'Rate', 'Range'].forEach((lbl, i) => {
    const y = 16 + i * 13;
    html += `<text class="statL" x="-46" y="${y + 4}">${lbl}</text><rect class="statBg" x="-8" y="${y - 3}" width="54" height="6" rx="3"/><rect class="statFg" id="ws${i}" x="-8" y="${y - 3}" width="0" height="6" rx="3"/>`;
  });
  const svg = $('wheelSvg');
  svg.innerHTML = html;
  for (const g of svg.querySelectorAll('.seg')) {
    g.addEventListener('pointerenter', () => setWheelSel(+g.dataset.k));
    g.addEventListener('click', e => { e.stopPropagation(); setWheelSel(+g.dataset.k); closeWheel(true); });
  }
  $('wheel').addEventListener('click', () => { if (input.wheelOpen) closeWheel(false); });
}
function setWheelSel(k) {
  if (k === wheelSel) return;
  wheelSel = k; sfx('wheel');
}
export function openWheel(mode) {
  input.wheelOpen = true; input.wheelMode = mode; input.wheelX = input.wheelY = 0; input.wheelMouse = null; input.wheelScroll = 0;
  wheelSel = WEAPON_ORDER.indexOf(game.arsenal.current);
}
export function closeWheel(confirm) {
  input.wheelOpen = false; input.wheelConfirm = false; input.wheelCancel = false;
  if (confirm && wheelSel >= 0 && game.arsenal.owned.includes(WEAPON_ORDER[wheelSel])) game.arsenal.equip(WEAPON_ORDER[wheelSel]);
  wheelSel = -1;
}
// Hub readout: name, ammo and three stat bars for the highlighted weapon.
function wheelStats(id) {
  const w = WEAPONS[id], a = game.arsenal.ammo[id], owned = game.arsenal.owned.includes(id);
  $('wcName').textContent = w.name;
  $('wcAmmo').textContent = !owned ? 'Not owned' : w.melee ? 'Close range' : w.throwable ? `${a.mag} left` : `${a.mag} / ${a.reserve}`;
  const dmg = w.melee ? 0.2 : w.throwable ? 1 : Math.min(1, (w.damage * (w.pellets || 1)) / 130);
  const rate = w.melee ? 0.35 : Math.min(1, w.rate / 12), range = w.melee ? 0.03 : w.throwable ? 0.15 : Math.min(1, w.range / 220);
  [dmg, rate, range].forEach((v, i) => $('ws' + i).setAttribute('width', (54 * v).toFixed(1)));
}
function updateWheel() {
  if (input.wheelOpen && wheelSel < 0) openWheel(input.wheelMode || 'hold');   // opened from the keyboard
  const open = input.wheelOpen;
  const el = $('wheel');
  el.classList.toggle('show', !!open); document.body.classList.toggle('wheelOpen', !!open);
  el.classList.toggle('toggle', !!open && input.wheelMode === 'toggle');
  if (open) {
    const n = WEAPON_ORDER.length;
    // mouse direction (captured mouse) or cursor position picks the slice
    let vx = input.wheelX, vy = input.wheelY;
    if (input.wheelMouse) { vx = input.wheelMouse.x - innerWidth / 2; vy = input.wheelMouse.y - innerHeight / 2; }
    if (Math.hypot(vx, vy) > 40) {
      const ang = Math.atan2(vy, vx) + Math.PI / 2;
      setWheelSel(((Math.round(ang / (Math.PI * 2) * n) % n) + n) % n);
      if (!input.wheelMouse) { const l = Math.hypot(vx, vy); input.wheelX = vx / l * 60; input.wheelY = vy / l * 60; }
    }
    // scroll steps through the weapons you own
    if (input.wheelScroll) {
      const step = Math.sign(input.wheelScroll); input.wheelScroll = 0;
      for (let i = 1; i <= n; i++) { const k = ((wheelSel + step * i) % n + n) % n; if (game.arsenal.owned.includes(WEAPON_ORDER[k])) { setWheelSel(k); break; } }
    }
    const a = game.arsenal;
    for (const g of $('wheelSvg').querySelectorAll('.seg')) {
      const id = g.dataset.id, owned = a.owned.includes(id), am = a.ammo[id], w = WEAPONS[id];
      g.classList.toggle('sel', +g.dataset.k === wheelSel);
      g.classList.toggle('off', !owned);
      g.classList.toggle('cur', id === a.current);
      g.querySelector('.am').textContent = !owned ? '—' : w.melee ? '∞' : w.throwable ? `×${am.mag}` : `${am.mag + am.reserve}`;
    }
    if (wheelSel >= 0) wheelStats(WEAPON_ORDER[wheelSel]);
    $('wheelHint').textContent = isTouch ? 'Tap a weapon · tap outside to close'
      : input.wheelMode === 'toggle' ? 'Click a weapon · scroll to cycle · Esc to close' : 'Point the mouse at a weapon · release Tab to equip';
  }
  if (input.wheelConfirm) closeWheel(true);
  if (input.wheelCancel) closeWheel(false);
}

export function updateUI(dt) {
  const P = game.player, a = game.arsenal;
  drawMap(dt);
  autoQuality();
  updateDriving(dt);
  updateObjective();
  if (bannerT > 0 && (bannerT -= dt) <= 0) $('banner').classList.remove('show');
  if (game.menuOpen === 'shop') refreshShop();
  if (toastT > 0 && (toastT -= dt) <= 0) $('toast').classList.remove('show');
  if (districtT > 0 && (districtT -= dt) <= 0) $('district').classList.remove('show');
  if (hitT > 0 && (hitT -= dt) <= 0) $('hitm').className = '';
  if (cashT > 0 && (cashT -= dt) <= 0) $('cashUp').textContent = '';
  hurtT = Math.max(0, hurtT - dt);
  $('hurt').style.opacity = (hurtT * 1.6 + (P.alive ? clamp(1 - P.health / 35, 0, 1) * 0.35 : 0)).toFixed(2);
  fpsAcc += dt; fpsN++;
  if (fpsAcc >= 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
  updateWheel();
  // crosshair + scope (every frame so it tracks spread)
  const w = a.w, gunUp = P.alive && P.faceCam && a.isGun && !input.wheelOpen;
  const scoped = !!(gunUp && P.aiming && w.zoom && game.rig.aimT > 0.85);
  $('scope').classList.toggle('show', scoped);
  $('cross').classList.toggle('show', !!((gunUp || (P.aiming && w.throwable)) && !scoped));
  if (gunUp) {
    const px = innerHeight / (2 * Math.tan(camera.fov * Math.PI / 360));
    $('cross').style.setProperty('--gap', Math.max(4, a.currentSpread(P.aiming) * px).toFixed(1) + 'px');
    $('cross').classList.toggle('target', !!game.aimTarget);
  }
  // robbery / arrest bars
  const rob = robberyProgress();
  $('countdown').classList.toggle('show', missionState.countdown > 0);
  if (missionState.countdown > 0) $('countdown').textContent = Math.ceil(missionState.countdown);
  $('rob').classList.toggle('show', rob >= 0);
  if (rob >= 0) $('robBar').style.width = (rob * 100).toFixed(0) + '%';
  $('arrest').classList.toggle('show', wanted.arrestT > 0.05 && P.alive);
  $('arrestBar').style.width = (wanted.arrestT / POLICE.ARREST_TIME * 100).toFixed(0) + '%';
  // stars blink while the police have lost sight of you
  const stars = $('stars').children, blink = wanted.stars > 0 && !wanted.seen && wanted.lostT > 0 && (game.time * 3 % 1) < 0.5;
  for (let k = 0; k < 5; k++) stars[k].className = 'star' + (k < wanted.stars ? (blink ? ' on dim' : ' on') : '');
  $('stars').classList.toggle('wanted', wanted.stars > 0);

  if ((hudT += dt) < 0.2) return;
  hudT = 0;
  if (game.started && !overlayOn) {
    const d = districtAt(P.hum.pos.x, P.hum.pos.z);
    if (d[0] !== lastDistrict) { lastDistrict = d[0]; $('dName').textContent = d[0]; $('dKind').textContent = d[1]; $('district').classList.add('show'); districtT = UI.DISTRICT_TIME; }
  }
  $('hp').firstElementChild.style.width = (P.health / PLAYER.MAX_HEALTH * 100) + '%';
  $('ar').firstElementChild.style.width = (P.armor / PLAYER.MAX_ARMOR * 100) + '%';
  const hh = Math.floor(env.hour), mm = Math.floor((env.hour - hh) * 60 / 10) * 10;
  $('clock').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  if (P.money !== shownMoney) { shownMoney = P.money; $('money').textContent = '$' + P.money.toLocaleString(); }
  $('wName').textContent = w.name;
  if (shownIcon !== a.current) { shownIcon = a.current; $('wIcon').innerHTML = iconSvg(a.current); }
  const am = a.ammo[a.current];
  $('wAmmo').innerHTML = w.melee ? '&nbsp;' : w.throwable ? `${am.mag}` : (a.reloadT > 0 ? 'Reloading…' : `${am.mag}<small> / ${am.reserve}</small>`);
  if ($('stats').classList.contains('show')) {
    let hi = 0; for (const ch of chunks.values()) if (ch.lod.getCurrentLevel() === 0) hi++;
    const info = renderer.info.render, f = P.hum.pos;
    $('stats').textContent =
      `fps      ${fps.toFixed(0)}\ncpu      ${game.prof ? game.prof.sim.toFixed(1) + ' sim / ' + game.prof.render.toFixed(1) + ' draw ms' : ''}\ncalls    ${info.calls}\ntris     ${(info.triangles / 1000).toFixed(0)}k\n` +
      `chunks   ${chunks.size} (${hi} detailed)\nqueue    ${buildQueue.length}\nbodies   ${world.bodies.length}\n` +
      `peds     ${pedCount()}\npolice   ${officersActive()}\nheat     ${wanted.heat}\n` +
      `pos      ${f.x.toFixed(0)}, ${f.y.toFixed(1)}, ${f.z.toFixed(0)}`;
  }
}

/* =====================================================================
   MINIMAP — the island pre-drawn once (terrain, blocks, roads), then
   drawn each frame rotated with the camera, plus live icons.
   ===================================================================== */
const ZONE_COL = { downtown: '#8f9cad', midtown: '#b49a86', suburbs: '#a9c58c', beachfront: '#dcc497', park: '#6fb35c', plaza: '#d6cdbb', hospital: '#efc9c9', police: '#9fb2db', gas: '#f2a782', guns: '#c9a24a' };
let mapBase = null;
function buildMapBase() {
  const R = UI.MAP_RES, N = Math.round(2 * WH / R);
  const c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), m = v => (v + WH) / R;
  g.fillStyle = '#1d4e7a'; g.fillRect(0, 0, N, N);
  for (let x = -WH; x < WH; x += 8) for (let z = -WH; z < WH; z += 8) {
    if (Math.abs(x + 4) < CITY_EDGE && Math.abs(z + 4) < CITY_EDGE) continue;
    const h = terrainHeight(x + 4, z + 4);
    if (h < -2.5) continue;
    g.fillStyle = h < -0.45 ? '#2f74a3' : (x > CITY_EDGE && h < 3) ? '#e6d3a1' : h < 12 ? '#86ad63' : h < 30 ? '#6d9452' : '#5b7c46';
    g.fillRect(m(x), m(z), 8 / R + 0.5, 8 / R + 0.5);
  }
  g.fillStyle = '#c9c2b4'; g.fillRect(m(-CITY_EDGE), m(-CITY_EDGE), 2 * CITY_EDGE / R, 2 * CITY_EDGE / R);
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
    const r = blockRect(i, j);
    g.fillStyle = ZONE_COL[cellZone(i, j)] || '#a0a0a0';
    g.fillRect(m(r.x0), m(r.z0), (r.x1 - r.x0) / R, (r.z1 - r.z0) / R);
  }
  g.fillStyle = '#3b414a';
  for (let k = 0; k <= GRID; k++) {
    const p = cellX0(k);
    g.fillRect(m(p - RH), m(-CITY_HALF - RH), ROAD_W / R, (2 * CITY_HALF + ROAD_W) / R);
    g.fillRect(m(-CITY_HALF - RH), m(p - RH), (2 * CITY_HALF + ROAD_W) / R, ROAD_W / R);
  }
  g.fillStyle = '#8a6a4a'; g.fillRect(m(PIER.x0), m(PIER.z - PIER.half), (PIER.x1 - PIER.x0) / R, 2 * PIER.half / R);
  mapBase = c;
}
// tiny glyphs
function glyph(g, kind, x, y, s = 1) {
  g.save(); g.translate(x, y); g.scale(s, s);
  g.lineWidth = 1.5; g.strokeStyle = 'rgba(0,0,0,.7)';
  const disc = (col) => { g.beginPath(); g.arc(0, 0, 7, 0, Math.PI * 2); g.fillStyle = col; g.fill(); g.stroke(); };
  if (kind === 'guns') { disc('#1b1d21'); g.fillStyle = '#e8c15a'; g.fillRect(-4.5, -3, 9, 3); g.fillRect(-4, -1, 3, 5); g.fillRect(3, -4, 1.5, 1.5); }
  else if (kind === 'gas') { disc('#ff6b3d'); g.fillStyle = '#fff'; g.fillRect(-3.5, -4, 5, 8); g.fillRect(1.5, -2, 2.5, 1.5); }
  else if (kind === 'hospital') { disc('#fff'); g.fillStyle = '#e63946'; g.fillRect(-1.5, -4.5, 3, 9); g.fillRect(-4.5, -1.5, 9, 3); }
  else if (kind === 'police') { disc('#2a5cff'); g.fillStyle = '#fff'; g.beginPath(); for (let k = 0; k < 10; k++) { const r = k % 2 ? 2 : 4.6, a = -Math.PI / 2 + k * Math.PI / 5; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.fill(); }
  g.restore();
}
function drawMap(dt) {
  const cv = $('map'); if (!cv || !mapBase || !game.player) return;
  const P = game.player, W = cv.clientWidth || 200, dpr = Math.min(2, devicePixelRatio || 1);
  if (cv.width !== Math.round(W * dpr)) { cv.width = cv.height = Math.round(W * dpr); }
  const g = cv.getContext('2d'), R = W / 2, p = P.hum.pos;
  const spd = P.vehicle ? Math.abs(P.vehicle.speed) : 0;
  mapScale = lerp(mapScale, lerp(UI.MAP_SCALE[0], UI.MAP_SCALE[1], clamp(spd / 30, 0, 1)) * (W / 200), Math.min(1, dt * 2));
  const k = mapScale, yaw = game.rig.yaw, cs = Math.cos(yaw), sn = Math.sin(yaw);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, W);
  g.save(); g.beginPath(); g.arc(R, R, R, 0, Math.PI * 2); g.clip();
  g.translate(R, R); g.rotate(yaw); g.scale(k, k); g.translate(-p.x, -p.z);
  g.drawImage(mapBase, -WH, -WH, 2 * WH, 2 * WH);
  g.restore();
  // world → minimap (icons stay upright)
  const S = (x, z, clampEdge) => {
    const dx = x - p.x, dz = z - p.z;
    let sx = (dx * cs - dz * sn) * k, sy = (dx * sn + dz * cs) * k;
    const d = Math.hypot(sx, sy), lim = R - 9;
    if (d > lim) { if (!clampEdge) return null; sx *= lim / d; sy *= lim / d; }
    return [R + sx, R + sy];
  };
  for (const st of gasStations) { const q = S(st.L.cx, st.L.store.z1); if (q) glyph(g, 'gas', q[0], q[1], 0.85); }
  for (const gs of gunStoreList) { const q = S(gs.L.cx, gs.L.store.z1, true); if (q) glyph(g, 'guns', q[0], q[1], 0.9); }
  if (POI.hospital) { const q = S(POI.hospital.x, POI.hospital.z, true); if (q) glyph(g, 'hospital', q[0], q[1], 0.85); }
  if (POI.police) { const q = S(POI.police.x, POI.police.z, true); if (q) glyph(g, 'police', q[0], q[1], 0.85); }
  // missions
  if (missionState.available) for (const m of missionState.markers) {
    const q = S(m.x, m.z, true); if (!q) continue;
    g.beginPath(); g.arc(q[0], q[1], 8, 0, Math.PI * 2); g.fillStyle = '#' + m.color.toString(16).padStart(6, '0'); g.fill();
    g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#111'; g.font = '700 10px Rubik, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(m.letter, q[0], q[1] + 0.5);
  }
  if (missionState.active && missionState.checkpoints.length) missionState.checkpoints.forEach((c, i) => {
    if (i < missionState.cpIndex) return;
    const q = S(c.x, c.z, i === missionState.cpIndex); if (!q) return;
    g.beginPath(); g.arc(q[0], q[1], i === missionState.cpIndex ? 6 : 4, 0, Math.PI * 2); g.fillStyle = i === missionState.cpIndex ? '#2ec4f0' : 'rgba(46,196,240,.55)'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke();
  });
  if (missionState.target) {
    const t = missionState.target, q = S(t.x, t.z, true);
    if (q) { g.beginPath(); g.arc(q[0], q[1], 6 + Math.sin(game.time * 6), 0, Math.PI * 2); g.fillStyle = '#ffd23f'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#1b1d21'; g.stroke(); }
  }
  // police, while they're after you
  if (wanted.stars > 0) {
    const blink = Math.floor(game.time * 6) % 2;
    for (const u of policeUnits) { const q = S(u.v.pos.x, u.v.pos.z); if (q) { g.fillStyle = blink ? '#ff3b3b' : '#3b6bff'; g.fillRect(q[0] - 3.5, q[1] - 3.5, 7, 7); } }
    for (const v of vehicles) if (v.role === 'police' && !v.ai) { const q = S(v.pos.x, v.pos.z); if (q) { g.fillStyle = '#3b6bff'; g.fillRect(q[0] - 3, q[1] - 3, 6, 6); } }
  }
  // you
  const f = (P.vehicle ? P.vehicle.heading : P.hum.facing);
  const fx = Math.sin(f), fz = Math.cos(f), ax = fx * cs - fz * sn, ay = fx * sn + fz * cs, ang = Math.atan2(ay, ax);
  g.save(); g.translate(R, R); g.rotate(ang + Math.PI / 2);
  g.beginPath(); g.moveTo(0, -8); g.lineTo(6, 6); g.lineTo(0, 3); g.lineTo(-6, 6); g.closePath();
  g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#1b1d21'; g.stroke(); g.restore();
  // north
  const nq = [R + (0 * cs - (-1) * sn) * (R - 10), R + (0 * sn + (-1) * cs) * (R - 10)];
  g.fillStyle = '#ffc145'; g.font = '800 11px Rubik, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('N', nq[0], nq[1]);
}

/* =====================================================================
   DRIVING HUD, PROMPTS, OBJECTIVE
   ===================================================================== */
function updateDriving(dt) {
  const P = game.player; if (!P) return;
  const v = P.vehicle, driving = !!v && P.alive;
  document.body.classList.toggle('driving', driving);
  $('speedo').classList.toggle('show', driving);
  if (driving) {
    $('kmh').textContent = Math.round(v.kmh);
    $('vName').textContent = v.def.name;
    const hp = v.health / v.maxHealth;
    $('vHp').firstElementChild.style.width = (hp * 100).toFixed(0) + '%'; $('vHp').classList.toggle('low', hp < 0.35);
    $('radioLine').innerHTML = radioState.station < 0 ? 'Radio off <span style="opacity:.6">· R</span>' : `<b>${radioState.name}</b> · ${radioState.song}`;
    if (radioState.changed !== lastRadio) { lastRadio = radioState.changed; toast(radioState.station < 0 ? 'Radio off' : `${radioState.name}: ${radioState.song}`, 2.4); }
  }
  // prompts: get in / steal / shop
  if ((promptT -= dt) <= 0) {
    promptT = 0.15;
    let text = '', touchCar = driving ? 'EXIT' : '';
    if (P.alive && !driving && !P.entering && game.started && !P.locked) {
      const near = findEnterable(P.hum.pos);
      if (near) {
        const d = near.seats[0], cop = near.seats.some(st => st && st.hum.kind === 'police' && st.hum.alive);
        if (!cop) { text = `<kbd>F</kbd> ${d ? (d.hum.alive ? 'Pull out the driver' : 'Get in') : near.locked ? 'Break in' : 'Get in'} · ${near.def.name}`; touchCar = d ? 'JACK' : 'CAR'; }
      }
      if (game.prompt) text = `<kbd>E</kbd> ${game.prompt.text.replace(/^Press E to /, '')}`;
    }
    $('prompt').innerHTML = text; $('prompt').classList.toggle('show', !!text && !isTouch);
    $('bCar').textContent = touchCar; $('bCar').classList.toggle('show', !!touchCar);
    $('bUse').classList.toggle('show', !!game.prompt && !driving);
    $('bJump').textContent = driving ? 'BRAKE' : 'JUMP';
  }
}
const fmtTime = t => { const a = Math.max(0, Math.abs(t)); return `${Math.floor(a / 60)}:${String(Math.floor(a % 60)).padStart(2, '0')}`; };
function updateObjective() {
  const M = missionState, P = game.player, on = !!M.active && !overlayOn;
  $('obj').classList.toggle('show', on);
  if (!on) return;
  $('objTitle').textContent = M.title.toUpperCase();
  $('objText').textContent = M.objective;
  let right = '';
  if (M.pos) right = `${['1st', '2nd', '3rd'][M.pos.place - 1] || M.pos.place + 'th'} / ${M.pos.of}`;
  else if (M.timer !== null) right = fmtTime(M.timer);
  $('objTimer').textContent = right;
  $('objTimer').classList.toggle('low', M.timer !== null && M.timer > 0 && M.timer < 20);
  if (M.target && P) {
    const dx = M.target.x - P.hum.pos.x, dz = M.target.z - P.hum.pos.z, d = Math.hypot(dx, dz);
    const facing = game.rig.yaw + Math.PI, bearing = Math.atan2(dx, dz);
    $('objArrow').style.transform = `rotate(${wrapAngle(facing - bearing).toFixed(3)}rad)`;
    $('objArrow').style.visibility = 'visible';
    $('objDist').textContent = (M.pos ? `CP ${M.pos.cp}/${M.pos.cps} · ` : '') + (d > 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d / 5) * 5 + ' m');
  } else { $('objArrow').style.visibility = 'hidden'; $('objDist').textContent = ''; }
}

/* =====================================================================
   SHOP — Iron & Lead Outfitters menu with a rotating 3D preview
   ===================================================================== */
let shopSel = 0, shopOpenT = 0, pv = null;
const MAXS = { damage: 130, rate: 12, range: 450 };
function initShop() {
  const list = $('shopList'), items = SHOP.ITEMS;
  let html = '', grp = '';
  items.forEach((it, k) => {
    const g = it.kind === 'weapon' ? 'Weapons' : it.kind === 'ammo' ? 'Ammunition' : 'Protection';
    if (g !== grp) { grp = g; html += `<li class="grp">${g}</li>`; }
    const icon = it.kind === 'weapon' ? iconSvg(it.id) : it.kind === 'ammo' ? iconSvg('ammo') : iconSvg('armor');
    html += `<li class="it" data-k="${k}" role="option"><span class="ic">${icon}</span><span><span class="nm"></span><span class="why"></span></span><span class="pr">$${it.price.toLocaleString()}</span></li>`;
  });
  list.innerHTML = html;
  list.addEventListener('click', e => { const li = e.target.closest('.it'); if (li) { selectItem(+li.dataset.k); } });
  list.addEventListener('dblclick', e => { const li = e.target.closest('.it'); if (li) { selectItem(+li.dataset.k); purchase(); } });
  $('shopBuy').addEventListener('click', () => purchase());
  $('shopClose').addEventListener('click', () => closeShop());
  addEventListener('keydown', e => {
    if (game.menuOpen !== 'shop') return;
    if (e.code === 'ArrowDown' || e.code === 'KeyS') { selectItem((shopSel + 1) % items.length); e.preventDefault(); }
    if (e.code === 'ArrowUp' || e.code === 'KeyW') { selectItem((shopSel - 1 + items.length) % items.length); e.preventDefault(); }
    if (e.code === 'Enter' || e.code === 'Space') { purchase(); e.preventDefault(); }
    if ((e.code === 'KeyE' || e.code === 'Escape') && performance.now() - shopOpenT > 300) closeShop();
  });
}
function openShop(g) {
  if (game.menuOpen) return;
  game.menuOpen = 'shop'; shopOpenT = performance.now();
  releaseMouse();
  $('shop').classList.add('show');
  refreshShop(true);
  startPreview();
  const first = SHOP.ITEMS.findIndex(it => itemInfo(it).can);
  if (pv && !pv.failed) pv.id = '';
  selectItem(first >= 0 ? first : 0);
}
function closeShop() {
  if (game.menuOpen !== 'shop') return;
  game.menuOpen = null; $('shop').classList.remove('show');
  if (!isTouch) tryLock();
}
function refreshShop(force) {
  $('shopMoney').textContent = '$' + game.player.money.toLocaleString();
  const lis = $('shopList').querySelectorAll('.it');
  lis.forEach(li => {
    const it = SHOP.ITEMS[+li.dataset.k], info = itemInfo(it);
    li.classList.toggle('off', !info.can); li.classList.toggle('owned', info.why === 'Owned' || info.why === 'Full' || info.why === 'Fully armored');
    li.classList.toggle('sel', +li.dataset.k === shopSel);
    const nm = li.querySelector('.nm'); if (nm.textContent !== info.name) nm.textContent = info.name;
    li.querySelector('.why').textContent = info.can ? '' : info.why;
  });
  const it = SHOP.ITEMS[shopSel], info = itemInfo(it);
  $('shopBuy').disabled = !info.can;
  $('shopBuy').textContent = `Buy · $${it.price.toLocaleString()}`;
  $('shopWhy').textContent = info.can ? '' : info.why;
}
function selectItem(k) {
  shopSel = k;
  const it = SHOP.ITEMS[k], info = itemInfo(it), wid = it.kind === 'weapon' ? it.id : it.weapon;
  $('shopName').textContent = info.name;
  $('shopBlurb').textContent = it.kind === 'armor' ? SHOP.BLURB.armor : it.kind === 'ammo' ? `${it.amount} more ${it.weapon === 'grenade' ? 'grenades' : 'rounds'} for your ${WEAPONS[it.weapon].name.toLowerCase()}.` : SHOP.BLURB[it.id];
  let stats = '';
  if (wid) {
    const w = WEAPONS[wid], dmg = w.damage * (w.pellets || 1);
    const rows = [['Damage', dmg / MAXS.damage], ['Fire rate', w.rate / MAXS.rate], ['Range', (w.range || w.radius * 6) / MAXS.range]];
    stats = rows.map(([l, v]) => `<div class="stat"><span>${l}</span><div class="vbar"><i style="width:${Math.round(clamp(v, 0.04, 1) * 100)}%"></i></div></div>`).join('');
  } else stats = `<div class="stat"><span>Protection</span><div class="vbar"><i style="width:100%"></i></div></div>`;
  $('shopStats').innerHTML = stats;
  const li = $('shopList').querySelector(`.it[data-k="${k}"]`); if (li) li.scrollIntoView({ block: 'nearest' });
  refreshShop();
  setPreview(it);
}
function purchase() {
  const it = SHOP.ITEMS[shopSel];
  if (buyItem(it)) toast(`Bought: ${itemInfo(it).name}`, 2);
  refreshShop();
}
// ---- 3D preview: its own small renderer, only running while the shop is open
function startPreview() {
  if (!pv) {
    const c = $('shopPreview');
    try {
      const r = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true });
      r.setPixelRatio(Math.min(2, devicePixelRatio || 1)); r.outputColorSpace = THREE.SRGBColorSpace;
      const sc = new THREE.Scene();
      sc.add(new THREE.HemisphereLight(0xdfeaff, 0x3a3025, 2.2));
      const dl = new THREE.DirectionalLight(0xffffff, 2.4); dl.position.set(2, 3, 2); sc.add(dl);
      const cam = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 50); cam.position.set(0, 0.35, 2.4); cam.lookAt(0, 0, 0);
      const pivot = new THREE.Group(); sc.add(pivot);
      pv = { r, sc, cam, pivot, last: performance.now(), id: '' };
    } catch (err) { pv = { failed: true }; }
  }
  if (pv.failed) return;
  const loop = () => {
    if (game.menuOpen !== 'shop') return;
    const now = performance.now(), dt = Math.min(0.05, (now - pv.last) / 1000); pv.last = now;
    const c = pv.r.domElement, w = c.clientWidth, h = c.clientHeight;
    if (w && (c.width !== Math.round(w * pv.r.getPixelRatio()))) { pv.r.setSize(w, h, false); pv.cam.aspect = w / h; pv.cam.updateProjectionMatrix(); }
    pv.pivot.rotation.y += dt * 0.9;
    pv.r.render(pv.sc, pv.cam);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
const PV_MAT = new THREE.MeshLambertMaterial({ vertexColors: true });
function previewModel(it) {
  if (it.id === 'grenade' || (it.kind === 'ammo' && it.weapon === 'grenade')) {   // a row of grenades
    const g = new THREE.Group(), n = it.kind === 'ammo' ? it.amount : 2;
    const body = new THREE.MeshLambertMaterial({ color: 0x4b5a2a }), metal = new THREE.MeshLambertMaterial({ color: 0x9aa0a6 });
    for (let k = 0; k < n; k++) {
      const x = (k - (n - 1) / 2) * 0.3;
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 1), body); b.scale.set(1, 1.25, 1); b.position.x = x; g.add(b);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.06, 8), metal); cap.position.set(x, 0.155, 0); g.add(cap);
      const lever = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.16, 0.03), metal); lever.position.set(x + 0.05, 0.1, 0); lever.rotation.z = -0.25; g.add(lever);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 5, 12), metal); ring.position.set(x - 0.05, 0.17, 0); g.add(ring);
    }
    return g;
  }
  if (it.kind === 'weapon') {
    const m = makeWeaponModel(it.id); if (!m) return new THREE.Group();
    m.rotation.set(0, 0, 0); m.position.set(0, 0, 0);
    return m;
  }
  if (it.kind === 'ammo') {   // a box of rounds
    const g = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.3), new THREE.MeshLambertMaterial({ color: 0x4b5320 })); g.add(box);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.03, 0.32), new THREE.MeshLambertMaterial({ color: 0x3a4219 })); lid.position.y = 0.105; lid.position.z = -0.17; lid.rotation.x = -1.1; g.add(lid);
    const brass = new THREE.MeshLambertMaterial({ color: 0xc9a24a }), tip = new THREE.MeshLambertMaterial({ color: 0xb87333 });
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.12, 8), brass); c.position.set(-0.19 + i * 0.076, 0.14, -0.08 + j * 0.08); g.add(c);
      const t = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.05, 8), tip); t.position.set(c.position.x, 0.225, c.position.z); g.add(t);
    }
    const label = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.005), new THREE.MeshLambertMaterial({ color: 0xe8c15a })); label.position.set(0, 0, 0.153); g.add(label);
    return g;
  }
  // armor vest
  const g = new THREE.Group(), cloth = new THREE.MeshLambertMaterial({ color: 0x2f3a2a }), strap = new THREE.MeshLambertMaterial({ color: 0x1b1d21 });
  const front = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.56, 0.1), cloth); front.position.z = 0.1; g.add(front);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.6, 0.08), cloth); back.position.z = -0.1; g.add(back);
  for (const x of [-0.16, 0.16]) { const s = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.28), strap); s.position.set(x, 0.3, 0); g.add(s); }
  for (const y of [-0.12, 0.04]) for (const x of [-0.13, 0, 0.13]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.13, 0.05), cloth); p.position.set(x, y, 0.17); g.add(p); }
  const tag = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.01), new THREE.MeshLambertMaterial({ color: 0xe8c15a })); tag.position.set(0, 0.19, 0.155); g.add(tag);
  return g;
}
function setPreview(it) {
  if (!pv || pv.failed || pv.id === it.id) return;
  pv.id = it.id;
  pv.pivot.clear();
  const m = previewModel(it), holder = new THREE.Group(); holder.add(m);
  const box = new THREE.Box3().setFromObject(holder), size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
  m.position.sub(ctr);
  holder.scale.setScalar(0.95 / Math.max(size.x, size.y, size.z, 0.01));
  pv.pivot.add(holder); pv.pivot.rotation.set(0.12, Math.PI / 2, 0);
}

/* =====================================================================
   PAUSE MENU — controls, graphics quality, sensitivity, volume (saved)
   ===================================================================== */
const prefs = { quality: isTouch ? 'medium' : 'high', sens: 1, invertY: false, volume: 0.9, radio: 0.8 };
function savePrefs() { try { localStorage.setItem('portMeridianPrefs', JSON.stringify(prefs)); } catch (err) { /* storage can be unavailable */ } }
function loadPrefs() { try { Object.assign(prefs, JSON.parse(localStorage.getItem('portMeridianPrefs') || '{}')); } catch (err) { /* defaults */ } }
// First few seconds of play: if frames are slow and you haven't chosen a quality
// yourself, step the graphics down (one level, two if it's very slow).
let perf = { t0: 0, n: 0, done: false };
function autoQuality() {
  if (perf.done || !game.started || game.paused || game.menuOpen || window.PM_NO_AUTO) { perf.t0 = 0; perf.n = 0; return; }
  if (prefs.userSet) { perf.done = true; return; }
  const now = performance.now();
  if (!perf.t0) { perf.t0 = now; perf.n = 0; return; }
  perf.n++;
  if (now - perf.t0 < 6000) return;
  perf.done = true;
  const avg = (now - perf.t0) / perf.n, order = ['ultra', 'high', 'medium', 'low'];
  if (avg > 33 && prefs.quality !== 'low') {
    const next = order[Math.min(3, order.indexOf(prefs.quality) + (avg > 55 ? 2 : 1))];
    setQuality(next); savePrefs();
    toast(`Graphics set to ${next[0].toUpperCase() + next.slice(1)} for a smoother frame rate (Esc → Settings to change)`, 6);
  }
}
function setQuality(q) {
  prefs.quality = QUALITY[q] ? q : 'high';
  const c = applyQuality(prefs.quality);
  TRAFFIC.MAX = c.traffic;
  document.querySelectorAll('#setQuality button').forEach(b => b.classList.toggle('on', b.dataset.q === prefs.quality));
}
function applyPrefs() {
  SETTINGS.sens = prefs.sens; SETTINGS.invertY = prefs.invertY;
  setVolume(prefs.volume); setRadioVolume(prefs.radio);
  $('setSens').value = prefs.sens; $('setSensV').textContent = prefs.sens.toFixed(2) + '×';
  $('setInvert').checked = prefs.invertY;
  $('setVol').value = prefs.volume; $('setVolV').textContent = Math.round(prefs.volume * 100) + '%';
  $('setRadio').value = prefs.radio; $('setRadioV').textContent = Math.round(prefs.radio * 100) + '%';
}
function initPause() {
  loadPrefs(); setQuality(prefs.quality); applyPrefs();
  $('pResume').addEventListener('click', () => setPaused(false));
  document.querySelectorAll('.pauseCard nav button[data-tab]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.pauseCard nav button[data-tab]').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.pauseCard section').forEach(sec => sec.classList.toggle('on', sec.id === 'tab-' + b.dataset.tab));
  }));
  document.querySelectorAll('#setQuality button').forEach(b => b.addEventListener('click', () => { prefs.userSet = true; setQuality(b.dataset.q); savePrefs(); }));
  $('setSens').addEventListener('input', e => { prefs.sens = +e.target.value; applyPrefs(); savePrefs(); });
  $('setInvert').addEventListener('change', e => { prefs.invertY = e.target.checked; applyPrefs(); savePrefs(); });
  $('setVol').addEventListener('input', e => { prefs.volume = +e.target.value; applyPrefs(); savePrefs(); });
  $('setRadio').addEventListener('input', e => { prefs.radio = +e.target.value; applyPrefs(); savePrefs(); });
}
export function setPaused(on) {
  if (on && (!game.started || overlayOn)) return;
  game.paused = on;
  $('pause').classList.toggle('show', on);
  if (!on && !isTouch) tryLock();
}
