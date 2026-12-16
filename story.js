// story.js — "Low Tide", the Port Meridian story campaign.
//
// Jonah Vale comes home after five years away and finds the waterfront being
// bought up by Augustin Kade, a developer whose money comes with a street crew
// (the Tidewater boys) and a police lieutenant on the payroll. Five chapters,
// each started at a gold marker where a story character is waiting:
//   1 Homecoming      — Rosa: drive her home and hear what's changed
//   2 Collection Day  — Rosa: take her freight yard back from the Tidewater crew
//   3 The Ledger      — Dee: stop Kade's courier van and bring her the ledger
//   4 Burned          — Vinnie: the ledger names a dirty cop; outrun his raid
//   5 Low Tide        — Rosa: end it with Kade at the end of the pier
// Cutscenes use a letterbox with the speaker's name and a camera on whoever is
// talking; lines advance by themselves or on Enter / Space / E / click. Lines
// said over the phone or in the car show as subtitles while you play.
// Progress is saved in the browser (localStorage), so a reload carries on.
import * as THREE from 'three';
import { game, bus, scene, camera, clamp, rand, turnToward, lineOfSight, mulberry32 } from './engine.js';
import { CURB_H, cellX0, groundHeight, PIER } from './city.js';
import { vehicles, spawnVehicle } from './vehicle.js';
import { Driver, roadNode, nodePos, despawnVehicle } from './traffic.js';
import { Humanoid, randomLook } from './characters.js';
import { makeWeaponModel, npcFire } from './weapons.js';
import { spawnCash, spawnAmmo } from './pickups.js';
import { borrowDriver } from './pedestrians.js';
import { wanted, addHeat } from './police.js';
import { missionState, makeMarker, sideMarkers } from './missions.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const STORY = {
  COLOR: 0xffc93c,            // story marker colour
  START_RADIUS: 2.4,          // step this close to the story character to start
  ARRIVE_RADIUS: 7, ARRIVE_SPEED: 4,
  RETRY_DELAY: 5,
  SAVE_KEY: 'portMeridian.story.v1',
  LINE_MIN: 2.6, LINE_PER_CHAR: 0.055,   // seconds a line stays up
  CINE_DIST: 3.3, CINE_LERP: 3,          // cutscene camera
  GANG: { ALERT: 30, SIGHT: 60, ENGAGE: 42, LEASH: 18, RUN: 3.6, HEALTH: 80, BOSS_HEALTH: 420,
    ACCURACY: 0.3, FIRE: [0.55, 1.2], DAMAGE: { pistol: 7, smg: 5, rifle: 9 }, CASH: [20, 90] },
  VAN_STOP: 0.5,              // the courier gives up below this fraction of health
  VAN_ESCAPE: 420,            // ...or gets away if you fall this far behind
  PAY: [600, 1500, 2200, 2500, 6000],
};
const sidewalk = (i, j) => ({ x: cellX0(i) + 40, z: cellX0(j) + 8.75 });   // middle of a block's north sidewalk

// ----------------------------- THE CAST ------------------------------
const CAST = {
  rosa: { name: 'Rosa', look: { fem: true, skin: 0xc68a5f, hair: 0x1d1410, hairStyle: 'ponytail', eyes: 0x3b2a1e, top: 0x8c2f39, topStyle: 'jacket', inner: 0xf2efe6,
    bottom: 0x3d5a80, bottomStyle: 'pants', shoes: 0x222222, sole: 0x222222, build: 0.95, height: 0.97 } },
  dee: { name: 'Dee', look: { fem: true, skin: 0x5a3825, hair: 0x120c08, hairStyle: 'afro', eyes: 0x2a1a10, top: 0xff9f1c, topStyle: 'jacket', inner: 0x1b1b1b,
    bottom: 0x1b1b1b, bottomStyle: 'pants', shoes: 0xf2f2f2, sole: 0xd62828, build: 0.9, height: 0.95 } },
  vinnie: { name: 'Vinnie', look: { skin: 0xe0ac86, hair: 0x9a9a9a, hairStyle: 'short', beard: true, eyes: 0x4f7cac, top: 0x3a3a46, topStyle: 'long', inner: 0x3a3a46,
    bottom: 0x2e2e38, bottomStyle: 'pants', shoes: 0x5c3b22, sole: 0x2b1d12, build: 1.25, height: 0.98 } },
  kade: { name: 'Kade', look: { skin: 0xf1c9a5, hair: 0xc9b48a, hairStyle: 'short', eyes: 0x4f7cac, top: 0xe8e2d0, topStyle: 'jacket', inner: 0x1b1b1b,
    bottom: 0xe8e2d0, bottomStyle: 'pants', shoes: 0x3a2a1e, sole: 0x1a1a1a, build: 1.05, height: 1.04 } },
};
function gangLook(rng) {
  const L = randomLook(rng);
  return { ...L, fem: false, hairStyle: rng() < 0.5 ? 'cap' : (rng() < 0.5 ? 'buzz' : 'short'), cap: 0x1f6f78, top: 0x1f6f78, topStyle: rng() < 0.5 ? 'tee' : 'jacket',
    inner: 0x111111, bottom: rng() < 0.5 ? 0x1b1b1b : 0x2b3a55, bottomStyle: 'pants', build: 1.05 + rng() * 0.25, height: 0.97 + rng() * 0.08 };
}

// ------------------------------ PLACES -------------------------------
const PLACES = {
  yard: sidewalk(11, 4),        // Harborline Freight, Coral Strip
  rosaHome: sidewalk(1, 9),     // Cedar Flats
  garage: sidewalk(5, 5),       // Dee's garage, Glasshaven
  vinnie: sidewalk(2, 7),       // Vinnie's social club, Brickline
  safehouse: sidewalk(2, 2),    // Old Mill Green
  pier: { x: PIER.x0 + 6, z: PIER.z },
};

// ----------------------------- CHAPTERS ------------------------------
// giver / at: who waits where. intro / outro: cutscene lines [speaker, text]
// (speaker 'jonah' is you, a name not in CAST is a voice on the phone).
const CHAPTERS = [
  { id: 'homecoming', title: 'Homecoming', giver: 'rosa', at: PLACES.yard, letter: 'R',
    intro: [
      ['rosa', "Jonah Vale. Five years and you still walk like you own the street."],
      ['jonah', "Rosa. Didn't think anyone would come."],
      ['rosa', "Somebody had to. The city's changed. Come on, there's a car round the side. You drive, I'll talk."],
    ],
    ride: [
      ['rosa', "See all those cranes? Kade Holdings. Augustin Kade. He's buying the whole waterfront."],
      ['rosa', "People who won't sell get a visit from the Tidewater boys. Teal shirts. Bad manners."],
      ['jonah', "And the cops?"],
      ['rosa', "There's a lieutenant, Haldane, who never seems to be around when it happens. Funny, that."],
      ['rosa', "I said no to Kade twice. Last week they moved into my yard like they paid the rent."],
    ],
    outro: [
      ['rosa', "Home sweet home. Get some sleep, Jonah."],
      ['rosa', "Tomorrow I want my yard back. You in?"],
      ['jonah', "I'm in."],
    ] },
  { id: 'collection', title: 'Collection Day', giver: 'rosa', at: PLACES.rosaHome, letter: 'R',
    intro: [
      ['rosa', "Five of them, sitting in my freight yard on Coral Strip, drinking my coffee."],
      ['rosa', "Take this. It was my husband's. I never wanted to need it."],
      ['jonah', "Stay here. I'll call you when it's done."],
    ],
    after: [
      ['jonah', "Rosa. Your yard's empty."],
      ['rosa', "(phone) Bless you. Listen, Dee called. She's heard something about Kade. Go see her at the garage."],
    ] },
  { id: 'ledger', title: 'The Ledger', giver: 'dee', at: PLACES.garage, letter: 'D',
    intro: [
      ['dee', "Jonah! Rosa says you're back in business. Good, because I've got one."],
      ['dee', "Kade moves cash payments in a courier van every Thursday. The driver carries a ledger. Names, amounts, everything."],
      ['dee', "Stop the van, grab the book, bring it here. Don't kill anybody you don't have to."],
    ],
    outro: [
      ['dee', "Let me see. Payments to the harbor board, the zoning office... and 'M. Haldane', every week."],
      ['dee', "That's the lieutenant. Vinnie used to run numbers with half that department. Take it to him."],
    ] },
  { id: 'burned', title: 'Burned', giver: 'vinnie', at: PLACES.vinnie, letter: 'V',
    intro: [
      ['vinnie', "Look at this. Haldane's been on Kade's books for three years. I could frame this page."],
      ['vinnie', "Problem is, the courier called it in. Haldane knows who took the ledger."],
      ['vinnie', "You hear that? Sirens. He's not coming to arrest you, kid. He's coming to lose you."],
      ['vinnie', "Get out the back, shake them off, and hole up at the safehouse by Old Mill Green."],
    ],
    after: [
      ['vinnie', "(phone) You made it? Good. I sent copies of that ledger to three newspapers and one honest judge."],
      ['vinnie', "(phone) Haldane's finished. But Kade's still standing. Rosa wants to talk."],
    ] },
  { id: 'lowtide', title: 'Low Tide', giver: 'rosa', at: PLACES.safehouse, letter: 'R',
    intro: [
      ['rosa', "Kade knows the ledger's out. He's leaving tonight on a boat from the end of the pier."],
      ['rosa', "He's taking whatever cash he can carry and every Tidewater gun he has left."],
      ['jonah', "Then he doesn't get to leave."],
      ['rosa', "Be careful, Jonah. I just got you back."],
    ],
    showdown: [
      ['kade', "Mr. Vale. You cost me a harbor, a lieutenant and a very good ledger."],
      ['kade', "I build cities. You're a man with a gun. Let's see which one lasts."],
    ],
    after: [
      ['rosa', "(phone) Jonah? I heard the shots from the beach. Is it over?"],
      ['jonah', "It's over. Kade's done. Your yard's yours."],
      ['rosa', "(phone) Then come home. The coffee's on me this time."],
    ] },
];

// ------------------------------ SAVE ---------------------------------
const save = {
  load() { try { return clamp(parseInt(localStorage.getItem(STORY.SAVE_KEY) || '0', 10) || 0, 0, CHAPTERS.length); } catch { return 0; } },
  store(n) { try { localStorage.setItem(STORY.SAVE_KEY, String(n)); } catch { /* private mode: progress lasts this visit */ } },
};
export const storyState = { chapter: save.load(), active: false, done: false };
storyState.done = storyState.chapter >= CHAPTERS.length;

/* =====================================================================
   DIALOGUE UI — letterbox cutscenes and subtitles
   ===================================================================== */
const css = document.createElement('style');
css.textContent = `
#cineTop,#cineBot{position:fixed;left:0;right:0;height:0;background:#000;z-index:40;transition:height .45s ease;pointer-events:none}
#cineTop{top:0}#cineBot{bottom:0}
body.cine #cineTop,body.cine #cineBot{height:11vh}
body.cine #hud, body.cine #obj, body.cine #toast{opacity:0 !important}
#sub{position:fixed;left:50%;bottom:calc(16vh + 40px);transform:translateX(-50%);width:min(860px,88vw);text-align:center;z-index:41;pointer-events:none;
  font:600 clamp(15px,2.1vw,21px)/1.45 Rubik,system-ui,sans-serif;color:#fff;text-shadow:0 2px 6px rgba(0,0,0,.85);opacity:0;transition:opacity .2s}
#sub.show{opacity:1}
#sub b{font-family:Anton,Impact,sans-serif;font-weight:400;letter-spacing:.06em;margin-right:.45em;text-transform:uppercase}
#sub .next{display:block;margin-top:.5em;font-size:.62em;font-weight:400;opacity:.65;letter-spacing:.08em}
body.cine #sub{bottom:2.2vh}
#storyTitle{position:fixed;left:50%;top:34%;transform:translate(-50%,-50%);z-index:42;text-align:center;color:#fff;pointer-events:none;opacity:0;transition:opacity .6s}
#storyTitle.show{opacity:1}
#storyTitle .k{font:400 clamp(13px,1.6vw,17px) Rubik,system-ui,sans-serif;letter-spacing:.35em;color:#ffc93c;text-transform:uppercase}
#storyTitle .t{font:400 clamp(38px,6vw,72px)/1.05 Anton,Impact,sans-serif;letter-spacing:.04em;text-shadow:0 4px 18px rgba(0,0,0,.7)}
`;
document.head.appendChild(css);
const el = (id, tag = 'div') => { const e = document.createElement(tag); e.id = id; document.body.appendChild(e); return e; };
const topBar = el('cineTop'), botBar = el('cineBot'), sub = el('sub'), titleCard = el('storyTitle');
const COLORS = { rosa: '#ff8fa0', dee: '#ffb347', vinnie: '#b9c4d6', kade: '#f1e3b4', jonah: '#6fe3d8' };
function showLine(who, text, cine) {
  const phone = text.startsWith('(phone) ');
  const name = who === 'jonah' ? 'Jonah' : (CAST[who]?.name ?? who);
  sub.innerHTML = '';
  const b = document.createElement('b'); b.textContent = name + (phone ? ' (phone)' : ''); b.style.color = COLORS[who] || '#fff';
  sub.appendChild(b); sub.appendChild(document.createTextNode(phone ? text.slice(8) : text));
  if (cine) { const n = document.createElement('span'); n.className = 'next'; n.textContent = 'ENTER / CLICK ▸'; sub.appendChild(n); }
  sub.classList.add('show');
}
const hideLine = () => sub.classList.remove('show');
let titleT = 0;
function showTitle(kicker, title, secs = 3.2) {
  titleCard.innerHTML = '';
  const k = document.createElement('div'); k.className = 'k'; k.textContent = kicker;
  const t = document.createElement('div'); t.className = 't'; t.textContent = title;
  titleCard.append(k, t); titleCard.classList.add('show'); titleT = secs;
}
const lineTime = text => Math.max(STORY.LINE_MIN, text.length * STORY.LINE_PER_CHAR);

// A cutscene: lines play one after another with the camera on the speaker.
let cine = null;           // { lines, i, t, done, actors }
let subs = [];             // subtitle queue while playing: [{ who, text }]
let subT = 0, subCur = null;
function playCutscene(lines, actors, done) {
  cine = { lines, i: -1, t: 0, done, actors: actors || {}, camPos: camera.position.clone(), look: new THREE.Vector3(), lookCur: null };
  document.body.classList.add('cine');
  const P = game.player; P.locked = true; P.hum.anim.setAim(false);
  subs = []; subCur = null;
  nextLine();
}
function nextLine() {
  if (!cine) return;
  cine.i++;
  if (cine.i >= cine.lines.length) {
    const done = cine.done; cine = null;
    document.body.classList.remove('cine'); hideLine();
    const P = game.player; P.locked = false;
    const rig = game.rig; if (rig) { rig.yaw = P.vehicle ? rig.yaw : P.hum.facing + Math.PI; rig.pitch = 0.2; rig.init = false; }
    for (const a of Object.values(actorsTalking)) a.anim.setSpecial(null);
    actorsTalking = {};
    if (done) done();
    return;
  }
  const [who, text] = cine.lines[cine.i];
  cine.t = lineTime(text);
  showLine(who, text, true);
  // the speaker turns to whoever they're talking to and gestures
  const sp = who === 'jonah' ? game.player.hum : cine.actors[who];
  for (const a of Object.values(actorsTalking)) a.anim.setSpecial(null);
  actorsTalking = {};
  if (sp && !text.startsWith('(phone)') && !sp.mountQuat) { sp.anim.setSpecial('talk'); actorsTalking.s = sp; }
  cine.speaker = text.startsWith('(phone)') ? game.player.hum : (sp || game.player.hum);
}
let actorsTalking = {};
function sayWhilePlaying(lines, replace = false) { if (replace) { subs = []; subCur = null; subT = 0; } for (const [who, text] of lines) subs.push({ who, text }); }
// advance on Enter / Space / E or a click while a cutscene is up
addEventListener('keydown', e => { if (cine && !game.paused && (e.code === 'Enter' || e.code === 'Space' || e.code === 'KeyE' || e.code === 'NumpadEnter')) { e.preventDefault(); nextLine(); } }, true);
addEventListener('pointerdown', () => { if (cine && !game.paused && cine.i >= 0 && cine.t < lineTime(cine.lines[cine.i][1]) - 0.35) nextLine(); }, true);

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
// Cutscene camera: over the shoulder of whoever is listening, looking at the speaker.
export function updateStoryCamera(dt) {
  if (titleT > 0 && (titleT -= dt) <= 0) titleCard.classList.remove('show');
  if (!cine) return;
  const P = game.player, sp = cine.speaker || P.hum;
  const other = sp === P.hum ? (Object.values(cine.actors)[0] || null) : P.hum;
  sp.head(_a);
  if (other && other.active && !P.vehicle) {
    other.head(_b);
    const dx = _a.x - _b.x, dz = _a.z - _b.z, d = Math.hypot(dx, dz) || 1;
    // behind the listener, a little to the side
    _c.set(_b.x - dx / d * 1.6 + dz / d * 0.9, _b.y + 0.15, _b.z - dz / d * 1.6 - dx / d * 0.9);
  } else {
    const f = P.vehicle ? P.vehicle.heading : sp.facing;
    _c.set(_a.x + Math.sin(f + 0.55) * STORY.CINE_DIST * (P.vehicle ? 2.2 : 1), _a.y + (P.vehicle ? 1.2 : 0.25), _a.z + Math.cos(f + 0.55) * STORY.CINE_DIST * (P.vehicle ? 2.2 : 1));
  }
  _c.y = Math.max(_c.y, groundHeight(_c.x, _c.z) + 0.5);
  const k = 1 - Math.exp(-STORY.CINE_LERP * dt);
  cine.camPos.lerp(_c, k);
  if (!cine.lookCur) cine.lookCur = _a.clone(); else cine.lookCur.lerp(_a, k * 1.5);
  camera.position.copy(cine.camPos); camera.lookAt(cine.lookCur);
}

/* =====================================================================
   PEOPLE — story characters and Tidewater gunmen
   ===================================================================== */
const people = [];        // everything this module spawned: { h, ctl }
// A story character: stands where they're put, faces you, can ride in your car.
class Ally {
  constructor(key) {
    this.key = key; this.h = new Humanoid(CAST[key].look, 'story'); this.h.controller = this; this.seat = null;
    people.push(this);
  }
  place(x, z, facing) { this.h.activate(x, groundHeight(x, z), z, facing); this.h.health = 1e6; return this; }
  onDamage(hum) { hum.anim.flinch(); sfx('hurt', hum.pos); }
  onKnockDown() {} onRecovered(hum) { hum.pos.y = groundHeight(hum.pos.x, hum.pos.z); }
  leaveVehicle(v, x, z) { this.seat = null; this.h.pos.set(x, groundHeight(x, z), z); this.h.group.rotation.set(0, this.h.facing, 0); }
  update(dt) {
    const h = this.h; if (!h.active) return;
    if (this.seat) { h.update(dt, 0, false); return; }
    if (!h.downed) {
      const P = game.player.hum, d = Math.hypot(P.pos.x - h.pos.x, P.pos.z - h.pos.z);
      if (d < 12) h.facing = turnToward(h.facing, Math.atan2(P.pos.x - h.pos.x, P.pos.z - h.pos.z), dt * 4);
      h.group.rotation.set(0, h.facing, 0);
    }
    h.update(dt, 0, false);
  }
  dispose() { this.h.clearRagdoll(); this.h.deactivate(); }
}
// Tidewater gunman: guards a spot, opens fire when he sees you or his crew is hit.
class Gunman {
  constructor(look, weapon, crew, health = STORY.GANG.HEALTH) {
    this.h = new Humanoid(look, 'gang'); this.h.controller = this; this.weapon = weapon; this.crew = crew; this.maxHealth = health;
    this.gun = makeWeaponModel(weapon); this.h.setWeaponModel(this.gun); this.h.anim.setHands('relaxed', 'grip');
    this.dead = false; this.vx = 0; this.vz = 0; this.los = false; this.losT = Math.random() * 0.3;
    this.fireT = rand(0.6, 1.4); this.strafe = 0; this.strafeT = 0;
    people.push(this);
  }
  place(x, z, facing) {
    this.post = { x, z }; this.h.activate(x, groundHeight(x, z), z, facing); this.h.health = this.maxHealth;
    this.h.setWeaponModel(this.gun); this.h.anim.setHands('relaxed', 'grip'); return this;
  }
  onDamage(hum, amount, info) {
    if (this.dead) return;
    hum.health -= amount; this.crew.alert = true;
    if (hum.health <= 0) {
      this.dead = true; hum.vel.set(this.vx, 0, this.vz); hum.kill(info);
      spawnCash(hum.pos, Math.round(rand(...STORY.GANG.CASH)));
      if (Math.random() < 0.6) spawnAmmo(hum.pos.clone().add(new THREE.Vector3(0.6, 0, 0.3)), this.weapon, this.weapon === 'pistol' ? 14 : 30);
      bus.emit('death', { pos: hum.pos.clone(), kind: 'gang' });
    } else { hum.anim.flinch(); sfx('hurt', hum.pos); }
  }
  onKnockDown() { this.vx = this.vz = 0; this.crew.alert = true; }
  onRecovered(hum) { hum.pos.y = groundHeight(hum.pos.x, hum.pos.z); this.h.anim.setHands('relaxed', 'grip'); }
  update(dt) {
    const h = this.h, P = game.player, pp = P.hum.pos, G = STORY.GANG;
    if (!h.active) return;
    if (this.dead || h.downed) { if (!h.ragdoll) h.pos.y = groundHeight(h.pos.x, h.pos.z); h.update(dt, 0, false); return; }
    const dist = Math.hypot(h.pos.x - pp.x, h.pos.z - pp.z);
    if ((this.losT -= dt) <= 0) {
      this.losT = 0.25 + Math.random() * 0.1;
      this.los = P.alive && dist < G.SIGHT && lineOfSight(h.head(_d).setY(h.pos.y + 1.6), P.hum.chest(_c));
    }
    if (this.los && dist < G.ALERT) this.crew.alert = true;
    this.vx = this.vz = 0;
    let engaging = false;
    if (this.crew.alert && P.alive) {
      if (this.los && dist < G.ENGAGE) {
        engaging = true;
        if ((this.strafeT -= dt) <= 0) { this.strafeT = rand(1, 2.4); this.strafe = Math.random() < 0.4 ? 0 : (Math.random() < 0.5 ? -1 : 1); }
        if (this.strafe) { const a = Math.atan2(pp.x - h.pos.x, pp.z - h.pos.z) + Math.PI / 2 * this.strafe; this.vx = Math.sin(a) * 1.7; this.vz = Math.cos(a) * 1.7; }
        if ((this.fireT -= dt) <= 0) {
          this.fireT = rand(...G.FIRE) * (this.weapon === 'smg' ? 0.45 : 1);
          const acc = G.ACCURACY * (this.boss ? 1.3 : 1) * clamp(1.2 - dist / 45, 0.25, 1) * (P.sprinting ? 0.6 : 1) * (P.vehicle ? 0.7 : 1);
          const dmg = G.DAMAGE[this.weapon] ?? 7;
          const tgt = P.vehicle ? null : P.hum;
          npcFire(h, P.hum.chest(_c).clone(), Math.random() < acc, dir => {
            if (tgt) P.hum.damage(dmg, { dir, force: 3, by: h, from: h.pos.clone(), point: P.hum.chest(_d).clone() });
            else if (P.vehicle) P.vehicle.damage?.(dmg * 1.5, { dir, by: h });
          }, this.weapon);
        }
      } else {
        // move toward where you are, but don't wander far from the post
        const tx = pp.x, tz = pp.z, fromPost = Math.hypot(h.pos.x - this.post.x, h.pos.z - this.post.z);
        if (dist > 8 && (this.los || fromPost < G.LEASH)) { const dx = tx - h.pos.x, dz = tz - h.pos.z, d = Math.hypot(dx, dz) || 1; this.vx = dx / d * G.RUN; this.vz = dz / d * G.RUN; }
      }
    }
    if (engaging) {
      h.anim.setAim(true, Math.atan2((pp.y + 1.2) - (h.pos.y + 1.4), dist), this.weapon === 'pistol' ? 'pistol' : 'rifle');
      h.facing = turnToward(h.facing, Math.atan2(pp.x - h.pos.x, pp.z - h.pos.z), dt * 8);
    } else {
      h.anim.setAim(false);
      if (Math.hypot(this.vx, this.vz) > 0.2) h.facing = turnToward(h.facing, Math.atan2(this.vx, this.vz), dt * 8);
    }
    // don't stand inside the player
    const px = h.pos.x - pp.x, pz = h.pos.z - pp.z, pd = Math.hypot(px, pz);
    if (pd < 0.8 && pd > 0.001 && !P.vehicle) { h.pos.x += px / pd * (0.8 - pd); h.pos.z += pz / pd * (0.8 - pd); }
    h.pos.x += this.vx * dt; h.pos.z += this.vz * dt; h.pos.y = groundHeight(h.pos.x, h.pos.z);
    h.vel.set(this.vx, 0, this.vz);
    h.update(dt, Math.hypot(this.vx, this.vz), false);
  }
  dispose() { this.h.clearRagdoll(); this.h.deactivate(); }
}
function spawnCrew(spots, rngSeed, weapons = ['pistol', 'smg']) {
  const rng = mulberry32(rngSeed), crew = { alert: false, men: [] };
  spots.forEach(([x, z, f], k) => crew.men.push(new Gunman(gangLook(rng), weapons[k % weapons.length], crew).place(x, z, f)));
  return crew;
}
const alive = crew => crew.men.filter(m => !m.dead).length;

/* =====================================================================
   CHAPTER FLOW
   ===================================================================== */
let cur = null, retryT = 1, giver = null, giverMarker = null, target = null, leftovers = [];
const P = () => game.player;
const near = (x, z, r) => Math.hypot(P().hum.pos.x - x, P().hum.pos.z - z) < r;
function setObjective(text) { missionState.objective = text; bus.emit('objective', text); }
function setTarget(x, z, label, r = STORY.ARRIVE_RADIUS) {
  if (target) scene.remove(target);
  target = makeMarker(0xffd23f, r / 1.4); target.position.set(x, 0.02, z);
  missionState.target = { x, z }; missionState.targetLabel = label;
}
function clearTarget() { if (target) scene.remove(target); target = null; missionState.target = null; missionState.targetLabel = ''; }
const arrived = (x, z) => {
  const p = P(); if (p.vehicle) return Math.hypot(p.vehicle.pos.x - x, p.vehicle.pos.z - z) < STORY.ARRIVE_RADIUS && Math.abs(p.vehicle.speed) < STORY.ARRIVE_SPEED;
  return near(x, z, STORY.ARRIVE_RADIUS * 0.6);
};

// The waiting story character and the gold marker at their feet.
function showGiver() {
  const ch = CHAPTERS[storyState.chapter]; if (!ch) return;
  if (!giver) { giver = new Ally(ch.giver); giver.place(ch.at.x, ch.at.z, Math.PI); }
  if (!giverMarker) { giverMarker = makeMarker(STORY.COLOR, 0.9); giverMarker.position.set(ch.at.x, CURB_H, ch.at.z + 1.6); }
  giverMarker.visible = true;
}
function hideGiverMarker() { if (giverMarker) giverMarker.visible = false; }
function dropGiver() { if (giver) { leftovers.push(giver); giver = null; } if (giverMarker) { scene.remove(giverMarker); giverMarker = null; } }

function start(ch) {
  storyState.active = true;
  cur = { ch, step: 0, t: 0, vehicles: [], crews: [], allies: [] };
  missionState.active = 'story'; missionState.title = ch.title; missionState.timer = null; missionState.pos = null;
  setObjective('');
  hideGiverMarker();
  showTitle(`Chapter ${storyState.chapter + 1}`, ch.title);
  sfx('checkpoint');
  const P0 = P(); P0.hum.facing = Math.atan2(giver.h.pos.x - P0.hum.pos.x, giver.h.pos.z - P0.hum.pos.z);
  playCutscene(ch.intro, { [ch.giver]: giver.h }, () => START[ch.id](cur));
}
function end(passed, msg) {
  if (!cur) return;
  const ch = cur.ch;
  if (cine) { const c = cine; cine = null; document.body.classList.remove('cine'); hideLine(); P().locked = false; void c; }
  subs = []; subCur = null; hideLine();
  for (const v of cur.vehicles) if (vehicles.includes(v) && v !== P().vehicle) v.role = 'traffic';
  for (const c of cur.crews) leftovers.push(...c.men);
  for (const a of cur.allies) { if (a.seat !== null && a.seatVeh) { a.seatVeh.clearOccupant(a.seat); a.seat = null; } leftovers.push(a); }
  clearTarget();
  missionState.active = null; missionState.objective = ''; missionState.timer = null; missionState.pos = null;
  bus.emit('objective', '');
  if (passed) {
    const pay = STORY.PAY[storyState.chapter] ?? 0;
    P().addMoney(pay); bus.emit('cash', pay);
    bus.emit('banner', { big: 'MISSION PASSED', small: `${ch.title}  +$${pay.toLocaleString()}`, kind: 'pass' }); sfx('success');
    dropGiver();
    storyState.chapter++; save.store(storyState.chapter);
    if (storyState.chapter >= CHAPTERS.length) {
      storyState.done = true;
      setTimeout(() => { showTitle('Port Meridian', 'The End', 5); bus.emit('toast', 'Story complete. The city is yours. Side jobs and Iron & Lead are still open.'); }, 4500);
    }
  } else {
    bus.emit('banner', { big: 'MISSION FAILED', small: msg, kind: 'fail' }); sfx('fail');
    // the giver goes back to waiting where they started
    if (giver) { if (giver.seat !== null && giver.seatVeh) { giver.seatVeh.clearOccupant(giver.seat); giver.seat = null; } giver.place(ch.at.x, ch.at.z, Math.PI); }
  }
  cur = null; storyState.active = false; retryT = STORY.RETRY_DELAY;
}
export const cancelStory = reason => end(false, reason);

// Put an ally in your passenger seat.
function seatAlly(a, v) { if (v.seats[1]) return false; v.setOccupant(1, a.h, a); a.seat = 1; a.seatVeh = v; return true; }
function unseatAlly(a) {
  const v = a.seatVeh; if (!v || a.seat === null) return;
  const p = v.exitPoint(1); v.clearOccupant(1); a.leaveVehicle(v, p.x, p.z); a.seatVeh = null;
}

const START = {}, UPDATE = {};
// ----------------------------- 1 HOMECOMING ---------------------------
START.homecoming = m => {
  const at = m.ch.at;
  const v = spawnVehicle('sedan', at.x - 8, at.z - 5.2, Math.PI / 2, { role: 'mission', color: 0x6b2737 });
  m.vehicles.push(v); m.car = v; m.rosa = giver; m.allies.push(giver); giver = null;
  setObjective('Get in the car'); missionState.target = { x: v.pos.x, z: v.pos.z }; missionState.targetLabel = 'Car';
};
UPDATE.homecoming = (m, dt) => {
  const p = P(), v = p.vehicle;
  if (m.step === 0) {
    missionState.target = { x: m.car.pos.x, z: m.car.pos.z };
    if (v && v.usable && v.seats.length > 1) {
      if (Math.hypot(m.rosa.h.pos.x - v.pos.x, m.rosa.h.pos.z - v.pos.z) < 25 && seatAlly(m.rosa, v)) {
        sfx('door', v.pos); m.step = 1; m.rideT = 3; m.rideLines = 0;
        setTarget(PLACES.rosaHome.x, PLACES.rosaHome.z + 4, "Rosa's place"); setObjective("Drive Rosa home to Cedar Flats");
      } else setObjective('Pick up Rosa');
    } else if (v && v.seats.length < 2) setObjective('Rosa needs a seat. Find a car.');
    return;
  }
  if (m.step === 1) {
    if (!v || m.rosa.seatVeh !== v) {    // left the car: Rosa waits in it
      setObjective(m.rosa.seatVeh && vehicles.includes(m.rosa.seatVeh) && m.rosa.seatVeh.usable ? 'Get back in the car with Rosa' : 'Rosa is hurt. Get her home some other way');
      if (!m.rosa.seatVeh || !vehicles.includes(m.rosa.seatVeh) || !m.rosa.seatVeh.usable) { end(false, 'The car was wrecked with Rosa in it.'); }
      return;
    }
    setObjective("Drive Rosa home to Cedar Flats");
    if ((m.rideT -= dt) <= 0 && m.rideLines < m.ch.ride.length) { sayWhilePlaying([m.ch.ride[m.rideLines]]); m.rideLines++; m.rideT = lineTime(m.ch.ride[m.rideLines - 1][1]) + 1.5; }
    if (arrived(PLACES.rosaHome.x, PLACES.rosaHome.z + 4)) {
      m.step = 2; clearTarget(); v.ctl && (v.ctl.throttle = 0);
      unseatAlly(m.rosa);
      playCutscene(m.ch.outro, { rosa: m.rosa.h }, () => end(true));
    }
  }
};
// --------------------------- 2 COLLECTION DAY --------------------------
const YARD_SPOTS = () => { const { x, z } = PLACES.yard; return [[x - 14, z - 6, 0.3], [x - 4, z - 4.5, -0.4], [x + 9, z - 7, 2.6], [x + 18, z - 2, -2.2], [x - 26, z - 9, 1.2]]; };
START.collection = m => {
  m.allies.push(giver); giver = null;
  const ars = game.arsenal; if (ars) { ars.give('smg', 150); bus.emit('toast', 'Rosa gave you an SMG (Tab to switch weapons).'); }
  m.crew = spawnCrew(YARD_SPOTS(), 4242); m.crews.push(m.crew);
  setTarget(PLACES.yard.x, PLACES.yard.z - 4, 'Harborline yard', 14);
  setObjective('Go to the Harborline freight yard on Coral Strip');
};
UPDATE.collection = (m, dt) => {
  const left = alive(m.crew), { x, z } = PLACES.yard;
  if (m.step === 0) {
    if (near(x, z - 4, 55) || m.crew.alert) { m.step = 1; clearTarget(); }
    return;
  }
  if (m.step === 2) return;
  missionState.target = null;
  const next = m.crew.men.find(g => !g.dead); if (next) { missionState.target = { x: next.h.pos.x, z: next.h.pos.z }; missionState.targetLabel = 'Tidewater'; }
  setObjective(`Clear the Tidewater crew out of the yard (${m.crew.men.length - left}/${m.crew.men.length})`);
  if (left === 0) { m.step = 2; missionState.target = null; sayWhilePlaying(m.ch.after, true); m.endT = m.ch.after.reduce((s, l) => s + lineTime(l[1]) + 0.4, 0.5); setObjective('Yard cleared'); }
};
// ----------------------------- 3 THE LEDGER ---------------------------
START.ledger = m => {
  m.dee = giver; m.allies.push(giver); giver = null;
  // the courier van starts across town and drives its rounds
  const i = 9, j = 2, x = cellX0(i) - 1.75, z = cellX0(j) + 22;
  for (const o of [...vehicles]) if (Math.hypot(o.pos.x - x, o.pos.z - z) < 30 && o.role !== 'mission' && o !== P().vehicle) despawnVehicle(o);
  const v = spawnVehicle('truck', x, z, 0, { role: 'mission', color: 0x1f6f78, cargoText: 'KADE HOLDINGS' });
  m.vehicles.push(v); m.van = v;
  const ped = borrowDriver();
  if (ped) {
    ped.h.activate(x, 0, z, 0); ped.vehicle = v; v.setOccupant(0, ped.h, ped);
    const drv = new Driver(v, { cruise: 13 });
    drv.startOnEdge(roadNode(i, j), roadNode(i, j + 1), x, z);
  }
  setObjective("Find Kade's courier van"); missionState.targetLabel = 'Courier';
};
UPDATE.ledger = (m, dt) => {
  const v = m.van;
  if (m.step === 0) {
    if (!vehicles.includes(v)) { end(false, 'The courier van is gone.'); return; }
    missionState.target = { x: v.pos.x, z: v.pos.z }; missionState.targetLabel = 'Courier';
    const d = Math.hypot(v.pos.x - P().hum.pos.x, v.pos.z - P().hum.pos.z);
    setObjective(d > 60 ? "Find Kade's courier van" : 'Stop the van: ram it or shoot it until it stops');
    if (d < 60 && !m.seen) { m.seen = true; sayWhilePlaying([['dee', "(phone) That's the van. Teal, says Kade Holdings. Make it stop."]]); }
    if (m.seen && d > STORY.VAN_ESCAPE) { end(false, 'The courier got away.'); return; }
    const driverGone = !v.seats[0] || !v.seats[0].hum.alive;
    if (v.wrecked || driverGone || v.health < v.maxHealth * STORY.VAN_STOP) {
      m.step = 1;
      if (v.seats[0] && v.seats[0].hum.alive) v.ejectAll('jacked');
      v.ai = null;
      const p = v.exitPoint(1); m.book = { x: p.x, z: p.z };
      setTarget(p.x, p.z, 'Ledger', 2.4); setObjective('Grab the ledger from the van');
      bus.emit('toast', 'The courier bailed out and ran!');
    }
    return;
  }
  if (m.step === 1) {
    if (near(m.book.x, m.book.z, 2.6) && !P().vehicle) {
      m.step = 2; sfx('cash'); bus.emit('toast', 'Got the ledger.');
      setTarget(PLACES.garage.x, PLACES.garage.z + 4, "Dee's garage"); setObjective("Bring the ledger to Dee's garage");
    }
    return;
  }
  if (m.step === 2) {
    setObjective(wanted.stars > 0 ? 'Lose the cops, then bring the ledger to Dee' : "Bring the ledger to Dee's garage");
    if (wanted.stars === 0 && arrived(PLACES.garage.x, PLACES.garage.z + 4)) {
      m.step = 3; clearTarget();
      if (P().vehicle) P().exitVehicle();
      playCutscene(m.ch.outro, { dee: m.dee.h }, () => end(true));
    }
  }
};
// ------------------------------- 4 BURNED -----------------------------
START.burned = m => {
  m.allies.push(giver); giver = null;
  addHeat('mission', P().hum.pos);
  bus.emit('toast', "Dispatch: All units, suspect in the Kade ledger theft spotted in Brickline. Lieutenant Haldane's orders: use force.");
  setObjective('Lose the cops');
};
UPDATE.burned = (m, dt) => {
  if (m.step === 0) {
    setObjective('Lose the cops');
    if (wanted.stars === 0) { m.step = 1; setTarget(PLACES.safehouse.x, PLACES.safehouse.z + 4, 'Safehouse'); setObjective('Get to the safehouse by Old Mill Green'); sfx('checkpoint'); }
    return;
  }
  if (m.step === 1) {
    if (wanted.stars > 0) { m.step = 0; clearTarget(); return; }
    if (arrived(PLACES.safehouse.x, PLACES.safehouse.z + 4)) { m.step = 2; clearTarget(); sayWhilePlaying(m.ch.after, true); m.endT = m.ch.after.reduce((s, l) => s + lineTime(l[1]) + 0.4, 0.5); setObjective('Lie low'); }
  }
};
// ------------------------------ 5 LOW TIDE ----------------------------
START.lowtide = m => {
  m.allies.push(giver); giver = null;
  const ars = game.arsenal; if (ars) { ars.give('rifle', 90); bus.emit('toast', 'Rosa left a rifle in the safehouse for you.'); }
  const y = PIER.z, x1 = PIER.x1;
  m.crew = spawnCrew([[x1 - 95, y - 2, -Math.PI / 2], [x1 - 80, y + 2.5, -Math.PI / 2], [x1 - 62, y - 2.5, -Math.PI / 2], [x1 - 48, y + 2, -Math.PI / 2],
    [x1 - 22, y - 7, -Math.PI / 2], [x1 - 18, y + 7, -Math.PI / 2]], 777, ['pistol', 'smg', 'rifle']);
  m.crews.push(m.crew);
  const kade = new Gunman(CAST.kade.look, 'rifle', m.crew, STORY.GANG.BOSS_HEALTH).place(x1 - 8, y, -Math.PI / 2);
  kade.boss = true; kade.post = { x: x1 - 8, z: y }; m.kade = kade; m.crew.men.push(kade);
  setTarget(PLACES.pier.x, PLACES.pier.z, 'Pier', 8);
  setObjective('Get to the pier on Saltbreak Beach');
};
UPDATE.lowtide = (m, dt) => {
  if (m.step === 0) {
    if (near(PLACES.pier.x, PLACES.pier.z, 30) || m.crew.alert) {
      m.step = 1; clearTarget(); sayWhilePlaying(m.ch.showdown);
      setObjective('Fight your way down the pier');
    }
    return;
  }
  if (m.step === 1) {
    const kadeAlive = !m.kade.dead;
    const men = m.crew.men.filter(g => g !== m.kade && !g.dead).length;
    setObjective(kadeAlive ? (men ? `Fight your way down the pier (${men} Tidewater left)` : 'Take down Augustin Kade') : 'Kade is down');
    const tgt = men ? m.crew.men.find(g => g !== m.kade && !g.dead) : m.kade;
    if (kadeAlive && tgt) { missionState.target = { x: tgt.h.pos.x, z: tgt.h.pos.z }; missionState.targetLabel = tgt === m.kade ? 'Kade' : 'Tidewater'; }
    if (!kadeAlive) { m.step = 2; missionState.target = null; sayWhilePlaying(m.ch.after, true); m.endT = m.ch.after.reduce((s, l) => s + lineTime(l[1]) + 0.4, 1.5); }
  }
};

// ------------------------------- UPDATE -------------------------------
export function updateStory(dt) {
  const player = P(); if (!player) return;
  // people this module spawned
  for (const p of people) if (p.h.active) p.update(dt);
  // tidy away bodies and old characters once you've moved on
  for (let i = leftovers.length - 1; i >= 0; i--) {
    const a = leftovers[i], h = a.h;
    if (!h.active || a.seat) { if (!h.active) leftovers.splice(i, 1); continue; }
    if (Math.hypot(h.pos.x - player.hum.pos.x, h.pos.z - player.hum.pos.z) > 90) { a.dispose(); leftovers.splice(i, 1); const k = people.indexOf(a); if (k >= 0) people.splice(k, 1); }
    else if (a instanceof Gunman && !a.dead && !cur) { a.crew.alert = false; }
  }
  // subtitles during play
  if (!cine) {
    if (subCur && (subT -= dt) <= 0) { subCur = null; hideLine(); }
    if (!subCur && subs.length) { subCur = subs.shift(); subT = lineTime(subCur.text) + 0.4; showLine(subCur.who, subCur.text, false); }
  } else if ((cine.t -= dt) <= 0) nextLine();

  retryT = Math.max(0, retryT - dt);
  const ch = CHAPTERS[storyState.chapter];
  const idle = !cur && ch && !missionState.active;
  if (idle && retryT <= 0) showGiver();
  // minimap: the story marker sits beside the side-job letters
  missionState.markers = idle && giverMarker && wanted.stars === 0 ? sideMarkers.concat([{ x: ch.at.x, z: ch.at.z, color: STORY.COLOR, letter: ch.letter }]) : sideMarkers;
  if (giverMarker) {
    giverMarker.visible = idle && wanted.stars === 0;
    giverMarker.children[0].material.opacity = 0.25 + 0.12 * Math.sin(game.time * 3);
    if (idle && wanted.stars === 0 && player.alive && !player.vehicle && retryT <= 0 && near(ch.at.x, ch.at.z + 0.8, STORY.START_RADIUS + 0.6)) start(ch);
  }
  if (target) target.children[0].material.opacity = 0.25 + 0.12 * Math.sin(game.time * 4);
  if (!cur) return;
  if (!player.alive) { end(false, 'You were wasted.'); return; }
  if (cine) return;
  if (UPDATE[cur.ch.id]) UPDATE[cur.ch.id](cur, dt);
  if (cur && cur.endT !== undefined && (cur.endT -= dt) <= 0) end(true);
}
bus.on('arrested', () => { if (cur) end(false, 'You got busted.'); });

// Testing / replay helpers (browser console: PM.story.chapter(n)).
export const storyDebug = {
  chapter(n) { if (cur) end(false, 'Skipped'); dropGiver(); storyState.chapter = clamp(n, 0, CHAPTERS.length); storyState.done = storyState.chapter >= CHAPTERS.length; save.store(storyState.chapter); retryT = 0; },
  get cur() { return cur; }, get state() { return storyState; }, get cine() { return cine; }, next: () => nextLine(), CHAPTERS, PLACES, people,
};
