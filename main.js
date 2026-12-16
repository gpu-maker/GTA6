// main.js — boots the game and runs the frame loop. Wires every system together
// and handles the death (hospital) and arrest (police station) respawn flows.
import { renderer, scene, camera, sky, world, game, bus, updateSun, wrapAngle, lerp, env } from './engine.js';
import { CITY, water, WATER_SNAP, updateWater, buildHeightfield, refreshChunks, pumpChunks, buildQueue, buildNav, POI, setNight } from './city.js';
import { renderFrame, resizeGraphics } from './graphics.js';
import { Player, CameraRig, initInput, readInput, input, tryLock, isTouch, SPAWN } from './player.js';
import { Arsenal, WEAPON_ORDER, updateWeaponsFX } from './weapons.js';
import { initPeds, updatePeds, populatePeds } from './pedestrians.js';
import { initPolice, updatePolice, resetPolice, wanted, _debugOfficers } from './police.js';
import { initStores, updateStores, gasStations, gunStoreList } from './stores.js';
import { updatePickups } from './pickups.js';
import { vehicles, spawnVehicle, updateVehicles, DEFS } from './vehicle.js';
import { initTraffic, updateTraffic, populateTraffic, spawnTraffic, despawnVehicle, roadNode } from './traffic.js';
import { initAudio, carSound, sirenSound } from './audio.js';
import { actors } from './characters.js';
import { initUI, updateUI, toast, showOverlay, hideOverlay } from './ui.js';
import { updateMissions, missionState } from './missions.js';
import { updateStory, updateStoryCamera, storyDebug } from './story.js';
import { radioActive, radioNext, radioRandom } from './radio.js';

// ----------------------------- TUNABLES ------------------------------
export const GAME = {
  HOSPITAL_FEE: 200,     // charged when you respawn after dying
  BAIL: 350,             // charged when you're arrested
  RESPAWN_DELAY: 4.2,    // seconds on the death / arrest screen
  STREAM_EVERY: 0.4,     // seconds between chunk-streaming checks
};

const $ = id => document.getElementById(id);
let player, rig, arsenal, last = performance.now(), streamT = 0, respawnKind = null, respawnT = 0;

const prof = { sim: 0, render: 0, n: 0 };
game.prof = prof;
function frame(now) {
  const raw = Math.min(0.05, (now - last) / 1000); last = now;
  const t0 = performance.now();
  if (game.paused || game.menuOpen) {          // pause menu / shop: the world holds still
    readInput(); input.use = false; input.firePressed = false; input.jump = false; input.radio = 0;
    radioActive(false); carSound(false, 'sedan', 0, 0, 0, false); sirenSound(null);
    renderFrame(); updateUI(raw);
    return;
  }
  game.timeScale = input.wheelOpen ? 0.25 : 1;      // the weapon wheel slows time
  const dt = raw * game.timeScale;
  game.time += dt;
  readInput();
  if (!game.started) { input.x = input.y = 0; input.jump = false; input.aim = false; input.firePressed = input.fireHeld = false; rig.yaw += raw * 0.06; }
  if (input.slot >= 0) { arsenal.equip(WEAPON_ORDER[input.slot]); input.slot = -1; }
  if (input.cycle) { arsenal.cycle(input.cycle); input.cycle = 0; }
  if (input.use) { input.use = false; if (game.started) player.tryUse(); }

  player.preStep(dt, input, rig.yaw, arsenal);
  updateTraffic(dt);
  world.step(1 / 60, dt, 4);
  updateVehicles(dt);
  player.postStep(dt, arsenal, rig);
  if (game.started && player.alive && !player.locked && !player.hum.downed && !input.wheelOpen && !player.vehicle && !player.entering) arsenal.update(dt, input, player.aiming);
  else { input.firePressed = false; game.aimTarget = null; input.reload = false; }
  updatePeds(dt);
  updatePolice(dt);
  updateStores(dt);
  updatePickups(dt);
  updateMissions(dt);
  updateStory(dt);
  updateWeaponsFX(dt);
  if (input.radio) { input.radio = 0; if (player.vehicle) radioNext(); }
  radioActive(!!player.vehicle && player.alive && !player.vehicle.wrecked && game.started);
  if (player.vehicle) rig.chase(raw, player.vehicle);
  else rig.update(raw, player.hum.pos, player.aiming && player.alive && !arsenal.w.melee, arsenal.current === 'sniper');
  updateStoryCamera(raw);   // cutscenes take the camera

  if ((streamT -= raw) <= 0) { refreshChunks(player.hum.pos.x, player.hum.pos.z); streamT = GAME.STREAM_EVERY; }
  if (buildQueue.length) pumpChunks(CITY.BUILD_BUDGET_MS, player.hum.pos.x, player.hum.pos.z);
  updateSun(player.hum.pos);
  setNight(env.night);
  sky.position.copy(camera.position);
  water.position.x = Math.round(camera.position.x / WATER_SNAP) * WATER_SNAP; water.position.z = Math.round(camera.position.z / WATER_SNAP) * WATER_SNAP;
  updateWater(dt);
  const t1 = performance.now();
  renderFrame();
  const t2 = performance.now();
  updateUI(raw);
  // rolling CPU cost (ms) of simulation and of submitting the render
  prof.sim = lerp(prof.sim, t1 - t0 + (performance.now() - t2), 0.05); prof.render = lerp(prof.render, t2 - t1, 0.05); prof.n++;

  if (respawnKind && (respawnT -= raw) <= 0) respawn();
}

// ----------------------- DEATH / ARREST FLOWS ------------------------
bus.on('playerDied', () => {
  if (respawnKind) return;
  respawnKind = 'hospital'; respawnT = GAME.RESPAWN_DELAY;
  showOverlay('FLATLINED', `You'll wake up at ${POI.hospital.name}. Hospital bill: $${GAME.HOSPITAL_FEE}`);
});
bus.on('arrested', () => {
  if (respawnKind || !player.alive) return;
  respawnKind = 'police'; respawnT = GAME.RESPAWN_DELAY;
  if (player.vehicle) player.exitVehicle('arrest');
  player.locked = true; player.hum.anim.setAim(false); player.hum.anim.setSpecial('handsUp');
  player.body.velocity.set(0, player.body.velocity.y, 0);
  showOverlay('IN CUSTODY', `Processed at ${POI.police.name}. Bail: $${GAME.BAIL}`);
});
function respawn() {
  const kind = respawnKind; respawnKind = null;
  const poi = kind === 'hospital' ? POI.hospital : POI.police;
  const fee = player.spend(kind === 'hospital' ? GAME.HOSPITAL_FEE : GAME.BAIL);
  player.respawn(poi.x, poi.z, poi.facing);
  arsenal.equip(arsenal.current);
  resetPolice();
  rig.yaw = wrapAngle(poi.facing + Math.PI); rig.pitch = 0.2; rig.init = false;
  hideOverlay();
  populatePeds(player.hum.pos);
  toast(kind === 'hospital' ? `Discharged. Paid $${fee} in medical bills.` : `Released on bail. Paid $${fee}.`, 4);
}

// ------------------------------- BOOT --------------------------------
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
async function boot() {
  const status = $('status'), prog = $('prog');
  status.textContent = 'Raising the island…'; await nextFrame();
  try { await Promise.race([document.fonts.load('64px Anton'), new Promise(r => setTimeout(r, 1500))]); } catch (err) { /* fallback fonts are fine */ }
  buildHeightfield();
  buildNav();
  initStores();
  player = new Player(); game.player = player;
  rig = new CameraRig(camera); game.rig = rig;
  arsenal = new Arsenal(player); game.arsenal = arsenal;
  initInput(rig);
  initUI();
  player.spawn(SPAWN.x, SPAWN.z, SPAWN.facing);
  refreshChunks(SPAWN.x, SPAWN.z);
  const total = buildQueue.length;
  while (buildQueue.length) {
    pumpChunks(40, SPAWN.x, SPAWN.z);
    prog.style.width = ((1 - buildQueue.length / total) * 90).toFixed(0) + '%';
    status.textContent = `Building the city… ${total - buildQueue.length}/${total} districts`;
    await nextFrame();
  }
  status.textContent = 'Filling the streets…'; await nextFrame();
  initPeds(); initPolice(); initTraffic();
  populatePeds(player.hum.pos);
  status.textContent = 'Starting the traffic…'; await nextFrame();
  populateTraffic(player.hum.pos);
  prog.style.width = '100%';
  rig.update(0.016, player.hum.pos, false, false);
  renderer.setAnimationLoop(frame);
  $('loader').classList.add('ready');
  $('tip').textContent = isTouch ? 'Left thumb moves and steers · right thumb looks · CAR gets in'
    : 'WASD move · mouse look · F get in cars · Tab weapons · Esc pause';
}
$('play').addEventListener('click', () => {
  game.started = true;
  initAudio();
  $('loader').classList.add('gone');
  $('hud').classList.add('on');
  if (isTouch) $('touch').classList.add('on');
  rig.yaw = wrapAngle(player.hum.facing + Math.PI); rig.pitch = 0.22;
  $('game').focus();
  if (!isTouch) tryLock();
  setTimeout(() => toast(isTouch ? 'Tap CAR by a vehicle to get in · II pauses' : 'F gets you into cars · Esc opens the pause menu and controls', 5), 1500);
  setTimeout(() => toast('Story: walk up to the gold marker to start "Low Tide". Other lettered markers are side jobs.', 6), 9000);
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  resizeGraphics();
});
boot().catch(err => { $('status').textContent = 'Something went wrong: ' + err.message; console.error(err); });

// Debug handle for the browser console.
bus.on('enterVehicle', () => radioRandom());
window.PM = { game, world, camera, renderer, input, wanted, stations: gasStations, POI, actors, bus, resetPolice, officers: _debugOfficers, missionState, story: storyDebug, env, gunStores: gunStoreList, vehicles, spawnVehicle, spawnTraffic, despawnVehicle, roadNode, DEFS };
