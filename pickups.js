// pickups.js — cash and ammo lying in the world (dropped by the dead, robbery bags).
import * as THREE from 'three';
import { scene, game, bus, coloredGeo, M4 } from './engine.js';
import { groundHeight } from './city.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const PICKUPS = {
  RADIUS: 1.3,        // collect distance (m)
  CASH_LIFE: 60,      // seconds before dropped cash disappears
  BAG_LIFE: 150,      // robbery bags last longer
  AMMO_LIFE: 60,
};

const MAT = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x112211 });
const GEO = {
  cash: coloredGeo([
    [new THREE.BoxGeometry(0.32, 0.06, 0.16), 0x3fae5a, M4(0, 0.03, 0)],
    [new THREE.BoxGeometry(0.32, 0.06, 0.16), 0x52c46d, M4(0.02, 0.09, 0.01, 0, 0.2, 0)],
    [new THREE.BoxGeometry(0.06, 0.13, 0.17), 0xf2e9c9, M4(0, 0.06, 0)],
  ]),
  bag: coloredGeo([
    [new THREE.BoxGeometry(0.42, 0.34, 0.3), 0x6b5b3a, M4(0, 0.17, 0)],
    [new THREE.BoxGeometry(0.2, 0.08, 0.31), 0x52c46d, M4(0, 0.3, 0)],
    [new THREE.TorusGeometry(0.08, 0.02, 4, 8), 0x3d3424, M4(0, 0.38, 0)],
  ]),
  ammo: coloredGeo([
    [new THREE.BoxGeometry(0.34, 0.2, 0.22), 0x5a6b3a, M4(0, 0.1, 0)],
    [new THREE.BoxGeometry(0.35, 0.05, 0.23), 0xf2c94c, M4(0, 0.12, 0)],
  ]),
};
const items = [];

function spawn(kind, pos, data, life, y) {
  const mesh = new THREE.Mesh(GEO[kind], MAT);
  const gy = y ?? groundHeight(pos.x, pos.z);
  mesh.position.set(pos.x, gy, pos.z);
  mesh.castShadow = true;
  scene.add(mesh);
  items.push({ kind, mesh, data, life, y: gy, t: Math.random() * 6 });
}
export function spawnCash(pos, amount, opts = {}) {
  spawn(opts.bag ? 'bag' : 'cash', pos, { amount }, opts.bag ? PICKUPS.BAG_LIFE : PICKUPS.CASH_LIFE, opts.y);
}
export function spawnAmmo(pos, weapon, amount) { spawn('ammo', pos, { weapon, amount }, PICKUPS.AMMO_LIFE); }
export function clearPickups() { for (const it of items) scene.remove(it.mesh); items.length = 0; }

export function updatePickups(dt) {
  const p = game.player;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    it.t += dt; it.life -= dt;
    it.mesh.rotation.y = it.t * 1.6;
    it.mesh.position.y = it.y + 0.12 + Math.sin(it.t * 3) * 0.05;
    let take = false;
    if (p && p.alive) {
      const f = p.hum.pos;
      take = Math.hypot(f.x - it.mesh.position.x, f.z - it.mesh.position.z) < PICKUPS.RADIUS && Math.abs(f.y - it.y) < 1.6;
    }
    if (take) {
      if (it.kind === 'ammo') {
        if (game.arsenal) game.arsenal.addAmmo(it.data.weapon, it.data.amount);
        bus.emit('toast', `+${it.data.amount} ${it.data.weapon} ammo`);
        sfx('reload', it.mesh.position);
      } else {
        p.addMoney(it.data.amount);
        bus.emit('cash', it.data.amount);
        sfx('cash');
      }
    }
    if (take || it.life <= 0) { scene.remove(it.mesh); items.splice(i, 1); }
  }
}
