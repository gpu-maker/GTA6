// stores.js — Sunspot Fuel gas stations (rob the till: keep a gun on the clerk
// until the bar fills, then grab the cash bag) and Iron & Lead Outfitters gun
// stores: walk in, press E at the counter and buy weapons, ammo and body armor.
// The shopkeeper won't sell to anyone with a wanted level, and he keeps a
// shotgun under the counter for anyone who threatens him.
import * as THREE from 'three';
import { game, bus, camera, scene, rand, clamp, turnToward, lineOfSight } from './engine.js';
import {
  SPECIAL, GRID, CURB_H, blockRect, blockBuilders, box, topQuad, cyl, solid, shapeBox, shapeCyl, addTree, addLamp, addSign, C, col, addNavNode,
} from './city.js';
import { Humanoid, CLERK_LOOK, SHOPKEEPER_LOOK } from './characters.js';
import { WEAPONS, makeWeaponModel, npcFire } from './weapons.js';
import { PLAYER, input } from './player.js';
import { spawnCash } from './pickups.js';
import { wanted } from './police.js';
import { sfx } from './audio.js';

// ----------------------------- TUNABLES ------------------------------
export const STORES = {
  ROB_TIME: 5.5,          // seconds of aiming at the clerk to empty the till
  ROB_RANGE: 11,          // must be this close (m)
  GRACE: 1.4,             // seconds you can lose aim before the clerk trips the alarm
  CASH: [380, 900],       // robbery payout
  COOLDOWN: 150,          // seconds before the till can be robbed again
  CLERK_HEALTH: 70,
  ACTIVATE_DIST: 140,     // clerk is simulated when you're this close
  RESET_DIST: 220,        // a dead clerk is replaced once you're this far away
  BRAND: 0xff6b3d, BRAND2: 0xffc145,
  // Iron & Lead Outfitters
  SHOP_REACH: 2.4,        // stand this close to the counter to shop
  KEEPER_HEALTH: 140,
  KEEPER_DAMAGE: 14, KEEPER_ACCURACY: 0.55, KEEPER_FIRE: [0.9, 1.4], KEEPER_ANGRY: 18,
};
// What the gun store sells. Weapons come with WEAPON_AMMO rounds.
export const SHOP = {
  ITEMS: [
    { id: 'pistol', kind: 'weapon', price: 350 }, { id: 'smg', kind: 'weapon', price: 1100 }, { id: 'shotgun', kind: 'weapon', price: 1350 },
    { id: 'rifle', kind: 'weapon', price: 2400 }, { id: 'sniper', kind: 'weapon', price: 3600 }, { id: 'grenade', kind: 'weapon', price: 450 },
    { id: 'ammo_pistol', kind: 'ammo', weapon: 'pistol', amount: 36, price: 60 }, { id: 'ammo_smg', kind: 'ammo', weapon: 'smg', amount: 90, price: 110 },
    { id: 'ammo_shotgun', kind: 'ammo', weapon: 'shotgun', amount: 16, price: 120 }, { id: 'ammo_rifle', kind: 'ammo', weapon: 'rifle', amount: 90, price: 180 },
    { id: 'ammo_sniper', kind: 'ammo', weapon: 'sniper', amount: 15, price: 220 }, { id: 'ammo_grenade', kind: 'ammo', weapon: 'grenade', amount: 3, price: 300 },
    { id: 'armor', kind: 'armor', price: 300 },
  ],
  WEAPON_AMMO: { pistol: 48, smg: 120, shotgun: 24, rifle: 90, sniper: 20, grenade: 4 },
  MAX_RESERVE: 600,
  BLURB: {
    pistol: 'Reliable sidearm. Quick to draw, quick to reload.', smg: 'Compact bullet hose. Shreds at close range.',
    shotgun: 'Eight pellets of bad news. Keep them close.', rifle: 'Accurate, punchy, full-auto. The all-rounder.',
    sniper: 'Reach out and touch someone across the block. Right-click to scope.', grenade: 'Pull, throw, run. Flips cars.',
    armor: 'Kevlar vest. Soaks up damage before your health does.',
  },
};

// Shop layout inside a block's lot; the forecourt faces the south street.
function layout(i, j) {
  const [x0, z0, x1, z1] = blockRect(i, j).lot, cx = (x0 + x1) / 2;
  return {
    i, j, cx, x0, z0, x1, z1, door: 1.1, wallH: 3.6, t: 0.25,
    store: { x0: cx - 7, x1: cx + 7, z0: z0 + 5, z1: z0 + 15 },
    counter: { x0: cx + 1.8, x1: cx + 6.2, z0: z0 + 11.6, z1: z0 + 12.4 },
    clerk: { x: cx + 4, z: z0 + 10.7 },
    bag: { x: cx + 3.2, z: z0 + 12.0, y: CURB_H + 1.06 },
    canopy: { x0: cx - 10, x1: cx + 10, z0: z0 + 28, z1: z0 + 40 },
  };
}

// ------------------------------ BUILDER ------------------------------
const PRODUCT = [0xe63946, 0xf4a261, 0x2a9d8f, 0xe9c46a, 0x3a86ff, 0x8338ec, 0xffffff, 0x6a994e, 0xff006e].map(col);
function buildGas(ctx, lot, rng, i, j) {
  const L = layout(i, j), P = ctx.hi.get('plain'), SW = ctx.hi.get('sidewalk'), H = CURB_H;
  const s = L.store, t = L.t, wh = L.wallH, cx = L.cx;
  const brand = col(STORES.BRAND), brand2 = col(STORES.BRAND2), wall = col(0xf4efe6), dark = col(0x1b1d21);
  // forecourt
  topQuad(P, L.x0, s.z1 + 1.5, L.x1, L.z1, H + 0.03, C.asphalt);
  for (let x = L.x0 + 3; x < s.x0 - 1; x += 3) topQuad(P, x, s.z1 + 2, x + 0.12, s.z1 + 7, H + 0.06, C.white2);
  // shop walls (door gap in the glass front)
  solid(ctx, s.x0, H, s.z0, s.x1, H + wh, s.z0 + t, wall, { lo: true, phys: true, noTop: true });
  solid(ctx, s.x0, H, s.z0, s.x0 + t, H + wh, s.z1, wall, { lo: true, phys: true, noTop: true });
  solid(ctx, s.x1 - t, H, s.z0, s.x1, H + wh, s.z1, wall, { lo: true, phys: true, noTop: true });
  const d0 = cx - L.door, d1 = cx + L.door, glass = { mat: 'windows', facade: { pw: 2.6, fh: wh, base: H }, lo: true, phys: true, noTop: true };
  solid(ctx, s.x0, H, s.z1 - t, d0, H + wh, s.z1, col(0xe9f2f6), glass);
  solid(ctx, d1, H, s.z1 - t, s.x1, H + wh, s.z1, col(0xe9f2f6), glass);
  solid(ctx, d0, H + 2.6, s.z1 - t, d1, H + wh, s.z1, wall, { noTop: true });
  box(P, d0 - 0.08, H, s.z1 - t - 0.02, d0, H + 2.6, s.z1 + 0.02, dark); box(P, d1, H, s.z1 - t - 0.02, d1 + 0.08, H + 2.6, s.z1 + 0.02, dark);
  // fascia + sign; the roof never casts shadows so the interior stays bright
  solid(ctx, s.x0 - 0.15, H + wh, s.z1 - 0.3, s.x1 + 0.15, H + wh + 0.9, s.z1 + 0.15, brand, { lo: true });
  addSign(ctx, 'SUNSPOT', cx, H + wh + 0.45, s.z1 + 0.17, 6, 0.75, 0, { bg: '#ff6b3d', fg: '#fff8e1', w: 512, h: 64 });
  box(ctx.ns, s.x0 - 0.2, H + wh, s.z0 - 0.2, s.x1 + 0.2, H + wh + 0.22, s.z1 - 0.3, col(0x7d8087), { bottom: true, bottomCol: col(0xe9e6dc) });
  box(ctx.loP, s.x0 - 0.2, H + wh, s.z0 - 0.2, s.x1 + 0.2, H + wh + 0.22, s.z1, col(0x8a8d93));
  // interior: floor, counter with till, shelves, fridges
  topQuad(SW, s.x0 + t, s.z0 + t, s.x1 - t, s.z1 - t, H + 0.02, col(0xf6f6f2), 1.5);
  const c = L.counter;
  solid(ctx, c.x0, H, c.z0, c.x1, H + 1.0, c.z1, brand, { phys: true, topCol: dark });
  box(P, c.x0 - 0.05, H + 1.0, c.z0 - 0.05, c.x1 + 0.05, H + 1.05, c.z1 + 0.05, col(0x2f2f35));
  box(P, cx + 4.3, H + 1.05, c.z0 + 0.1, cx + 4.9, H + 1.3, c.z0 + 0.55, col(0x26282d));
  box(P, cx + 4.35, H + 1.3, c.z0 + 0.15, cx + 4.85, H + 1.62, c.z0 + 0.2, col(0x2a3c4f));
  for (let r = 0; r < 3; r++) box(P, c.x0 + 0.2, H + 0.25 + r * 0.25, c.z1, c.x0 + 1.4, H + 0.4 + r * 0.25, c.z1 + 0.12, PRODUCT[(r * 3 + 1) % PRODUCT.length]);
  solid(ctx, cx + 2, H, s.z0 + t, cx + 6.5, H + 2.2, s.z0 + t + 0.5, col(0x7a5236), { phys: true });
  for (let r = 0; r < 3; r++) for (let x = cx + 2.1; x < cx + 6.3; x += 0.45)
    box(P, x, H + 0.6 + r * 0.55, s.z0 + t + 0.5, x + 0.38, H + 0.85 + r * 0.55, s.z0 + t + 0.56, PRODUCT[Math.floor(rng() * PRODUCT.length)]);
  for (const az of [s.z0 + 3.2, s.z0 + 6.0]) {
    solid(ctx, cx - 5.5, H, az, cx - 1.6, H + 1.6, az + 0.8, col(0xdedede), { phys: true });
    for (let r = 0; r < 3; r++) for (let x = cx - 5.4; x < cx - 1.9; x += 0.5) {
      const k = PRODUCT[Math.floor(rng() * PRODUCT.length)], y = H + 0.25 + r * 0.48;
      box(P, x, y, az - 0.05, x + 0.42, y + 0.28, az, k); box(P, x, y, az + 0.8, x + 0.42, y + 0.28, az + 0.85, k);
    }
  }
  solid(ctx, s.x0 + t, H, s.z0 + t, s.x0 + t + 0.8, H + 2.2, s.z1 - 2.6, col(0xdfe7ee), { phys: true });
  for (let z = s.z0 + 0.6; z < s.z1 - 3.0; z += 1.3) box(P, s.x0 + t + 0.8, H + 0.2, z, s.x0 + t + 0.84, H + 2.0, z + 1.15, col(0x9ad8f5));
  topQuad(P, d0 - 0.3, s.z1 - t - 1.4, d1 + 0.3, s.z1 - t - 0.2, H + 0.03, col(0x34363c));
  // canopy over the pumps
  const cv = L.canopy;
  for (const [px, pz] of [[cx - 8, cv.z0 + 1.5], [cx + 8, cv.z0 + 1.5], [cx - 8, cv.z1 - 1.5], [cx + 8, cv.z1 - 1.5]]) {
    cyl(P, px, pz, H, H + 5.2, 0.28, 0.28, 8, C.white2); shapeCyl(ctx, px, H, pz, 0.3, 5.2);
  }
  box(P, cv.x0, H + 5.2, cv.z0, cv.x1, H + 5.9, cv.z1, brand, { bottom: true, bottomCol: col(0xfff6dc) });
  box(ctx.loP, cv.x0, H + 5.2, cv.z0, cv.x1, H + 5.9, cv.z1, brand);
  addSign(ctx, 'SUNSPOT FUEL', cx, H + 5.55, cv.z1 + 0.02, 11, 0.62, 0, { bg: '#ff6b3d', fg: '#fff8e1', w: 1024, h: 64 });
  addSign(ctx, 'SUNSPOT FUEL', cx, H + 5.55, cv.z0 - 0.02, 11, 0.62, Math.PI, { bg: '#ff6b3d', fg: '#fff8e1', w: 1024, h: 64 });
  for (const px of [cx - 4.5, cx + 4.5]) {
    box(P, px - 0.7, H, cv.z0 + 3, px + 0.7, H + 0.18, cv.z1 - 3, C.stone); shapeBox(ctx, px - 0.7, H, cv.z0 + 3, px + 0.7, H + 0.18, cv.z1 - 3);
    for (const pz of [cv.z0 + 4.6, cv.z1 - 4.6]) {
      solid(ctx, px - 0.38, H + 0.18, pz - 0.28, px + 0.38, H + 1.9, pz + 0.28, brand2, { phys: true, topCol: brand });
      for (const sd of [-1, 1]) {
        box(P, px - 0.26, H + 1.25, pz + sd * 0.28 - (sd > 0 ? 0 : 0.02), px + 0.26, H + 1.6, pz + sd * 0.28 + (sd > 0 ? 0.02 : 0), dark);
        box(P, px + sd * 0.38 - (sd > 0 ? 0 : 0.1), H + 0.9, pz - 0.08, px + sd * 0.38 + (sd > 0 ? 0.1 : 0), H + 1.15, pz + 0.08, dark);
      }
    }
  }
  // price pylon at the corner
  const yx = L.x1 - 3, yz = L.z1 - 3;
  cyl(P, yx, yz, H, H + 6.6, 0.18, 0.18, 8, C.white2); shapeCyl(ctx, yx, H, yz, 0.25, 6.6);
  box(P, yx - 1.65, H + 6.6, yz - 0.12, yx + 1.65, H + 8.6, yz + 0.12, brand);
  for (const r of [0, Math.PI]) {
    const sz = r ? yz - 0.13 : yz + 0.13;
    addSign(ctx, 'SUNSPOT', yx, H + 8.05, sz, 3.1, 0.8, r, { bg: '#ff6b3d', fg: '#fff8e1', w: 512, h: 128 });
    addSign(ctx, 'REGULAR  3.29', yx, H + 7.15, sz, 3.1, 0.75, r, { bg: '#1b1d21', fg: '#ffc145', w: 512, h: 128, size: 70 });
  }
  // ice chest, bins, trees, lights
  solid(ctx, s.x1 + 0.6, H, s.z1 - 2.4, s.x1 + 2.4, H + 1.1, s.z1 - 0.9, col(0xf5f7fa), { phys: true });
  addSign(ctx, 'ICE', s.x1 + 1.5, H + 0.7, s.z1 - 0.88, 1.2, 0.5, 0, { bg: '#3a86ff', w: 256, h: 96 });
  for (const tx of [L.x0 + 2.5, L.x1 - 2.5]) addTree(ctx, 'broadleaf', tx, H, L.z0 + 3, rng, 0.9);
  addLamp(ctx, L.x0 + 1, H, L.z1 - 1, 0);
}
blockBuilders.gas = buildGas;

/* =====================================================================
   IRON & LEAD OUTFITTERS — building
   ===================================================================== */
function gunLayout(i, j) {
  const [x0, z0, x1, z1] = blockRect(i, j).lot, cx = (x0 + x1) / 2;
  const st = { x0: cx - 9, x1: cx + 9, z0: z1 - 19, z1: z1 - 1.5 };
  return {
    i, j, cx, x0, z0, x1, z1, store: st, door: 1.25, wallH: 4.2, t: 0.3,
    counter: { x0: cx - 5.5, x1: cx + 5.5, z0: st.z0 + 5.2, z1: st.z0 + 6.1 },
    keeper: { x: cx, z: st.z0 + 4.2 },
    spot: { x: cx, z: st.z0 + 7.1 },
  };
}
const BRICK = 0x6b2e24, TRIM = 0x1b1d21, OLIVE = 0x3e4a2b, BRASS = 0xc9a24a, WOOD = 0x6a4428;
function buildGuns(ctx, lot, rng, i, j) {
  const L = gunLayout(i, j), P = ctx.hi.get('plain'), SW = ctx.hi.get('sidewalk'), H = CURB_H;
  const s = L.store, t = L.t, wh = L.wallH, cx = L.cx, brick = col(BRICK), dark = col(TRIM);
  // parking lot behind/beside the store
  topQuad(P, L.x0, L.z0, L.x1, s.z0 - 1, H + 0.03, C.asphalt);
  for (let x = L.x0 + 3; x < L.x1 - 2; x += 3.2) topQuad(P, x, L.z0 + 2, x + 0.12, L.z0 + 7.5, H + 0.06, C.white2);
  for (let x = L.x0 + 3; x < L.x1 - 2; x += 3.2) topQuad(P, x, s.z0 - 8.5, x + 0.12, s.z0 - 3, H + 0.06, C.white2);
  // walls: brick with a door gap and barred windows in the front
  solid(ctx, s.x0, H, s.z0, s.x1, H + wh, s.z0 + t, brick, { lo: true, phys: true, noTop: true });
  solid(ctx, s.x0, H, s.z0, s.x0 + t, H + wh, s.z1, brick, { lo: true, phys: true, noTop: true });
  solid(ctx, s.x1 - t, H, s.z0, s.x1, H + wh, s.z1, brick, { lo: true, phys: true, noTop: true });
  const d0 = cx - L.door, d1 = cx + L.door;
  const glass = { mat: 'windows', facade: { pw: 2.4, fh: wh, base: H }, lo: true, phys: true, noTop: true };
  solid(ctx, s.x0, H, s.z1 - t, d0 - 1.2, H + wh, s.z1, col(0xd9e4ea), glass);
  solid(ctx, d1 + 1.2, H, s.z1 - t, s.x1, H + wh, s.z1, col(0xd9e4ea), glass);
  solid(ctx, d0 - 1.2, H, s.z1 - t, d0, H + wh, s.z1, brick, { lo: true, phys: true, noTop: true });
  solid(ctx, d1, H, s.z1 - t, d1 + 1.2, H + wh, s.z1, brick, { lo: true, phys: true, noTop: true });
  solid(ctx, d0, H + 2.7, s.z1 - t, d1, H + wh, s.z1, brick, { noTop: true });
  for (let x = s.x0 + 0.5; x < s.x1 - 0.3; x += 0.42) if (x < d0 - 1.25 || x > d1 + 1.25) box(P, x, H + 0.4, s.z1 + 0.01, x + 0.06, H + 2.9, s.z1 + 0.07, dark);
  box(P, d0 - 0.1, H, s.z1 - t - 0.02, d0, H + 2.7, s.z1 + 0.04, dark); box(P, d1, H, s.z1 - t - 0.02, d1 + 0.1, H + 2.7, s.z1 + 0.04, dark);
  // fascia, sign, awning, roof (the roof casts no shadow so the inside stays lit)
  solid(ctx, s.x0 - 0.2, H + wh, s.z1 - 0.3, s.x1 + 0.2, H + wh + 1.1, s.z1 + 0.2, dark, { lo: true });
  addSign(ctx, 'IRON & LEAD', cx, H + wh + 0.6, s.z1 + 0.22, 9, 0.85, 0, { bg: '#1b1d21', fg: '#e8c15a', w: 1024, h: 96 });
  addSign(ctx, 'OUTFITTERS · EST. 1971', cx, H + 3.2, s.z1 + 0.06, 3.6, 0.32, 0, { bg: '#3e4a2b', fg: '#f2e6c4', w: 512, h: 48 });
  box(P, d0 - 1.6, H + 2.75, s.z1, d1 + 1.6, H + 2.9, s.z1 + 1.4, col(OLIVE));
  box(ctx.ns, s.x0 - 0.2, H + wh, s.z0 - 0.2, s.x1 + 0.2, H + wh + 0.22, s.z1 - 0.3, col(0x55585e), { bottom: true, bottomCol: col(0xe6dfd0) });
  box(ctx.loP, s.x0 - 0.2, H + wh, s.z0 - 0.2, s.x1 + 0.2, H + wh + 0.22, s.z1, col(0x55585e));
  // interior: wood floor, counter with glass top, racks on the back wall, ammo shelves
  topQuad(P, s.x0 + t, s.z0 + t, s.x1 - t, s.z1 - t, H + 0.02, col(0x8a6a4a));
  const c = L.counter;
  solid(ctx, c.x0, H, c.z0, c.x1, H + 1.0, c.z1, col(WOOD), { phys: true, topCol: dark });
  box(P, c.x0 + 0.1, H + 1.0, c.z0 + 0.05, c.x1 - 0.1, H + 1.05, c.z1 - 0.05, col(0x9fc7d6));
  solid(ctx, c.x0 - 0.9, H, s.z0 + t, c.x0, H + 1.0, c.z0, col(WOOD), { phys: true });
  box(P, cx + 3.5, H + 1.05, c.z0 + 0.15, cx + 4.1, H + 1.3, c.z0 + 0.6, col(0x26282d));                    // till
  box(P, s.x0 + 1, H + 1.0, s.z0 + t, s.x1 - 1, H + 3.4, s.z0 + t + 0.08, col(0x4a3420));                    // pegboard
  for (const zz of [s.z0 + 3, s.z0 + 9, s.z0 + 13]) for (const side of [s.x0 + t, s.x1 - t - 0.6]) {
    solid(ctx, side, H, zz, side + 0.6, H + 2.2, zz + 2.6, col(0x30333a), { phys: true });
    for (let r = 0; r < 4; r++) for (let z2 = zz + 0.15; z2 < zz + 2.4; z2 += 0.32) {
      const k = [BRASS, OLIVE, 0x7a1e1e, 0x2f4f7f][(r + Math.floor(z2 * 3)) % 4];
      const xo = side === s.x0 + t ? side + 0.6 : side - 0.04;
      box(P, xo, H + 0.25 + r * 0.5, z2, xo + 0.04, H + 0.5 + r * 0.5, z2 + 0.24, col(k));
    }
  }
  for (const zz of [s.z1 - 4.5]) for (const x of [cx - 6, cx + 3.5]) {     // glass display cases by the door
    solid(ctx, x, H, zz, x + 2.5, H + 0.75, zz + 1.1, col(WOOD), { phys: true });
    box(P, x + 0.05, H + 0.75, zz + 0.05, x + 2.45, H + 1.1, zz + 1.05, col(0xa9d3e0));
  }
  topQuad(P, d0 - 0.3, s.z1 - t - 1.4, d1 + 0.3, s.z1 - t - 0.2, H + 0.03, col(0x2a2420));
  // pylon sign at the corner + trees
  const yx = L.x1 - 3, yz = L.z1 - 3;
  cyl(P, yx, yz, H, H + 7, 0.2, 0.2, 8, C.white2); shapeCyl(ctx, yx, H, yz, 0.25, 7);
  box(P, yx - 1.8, H + 7, yz - 0.15, yx + 1.8, H + 9.2, yz + 0.15, dark);
  for (const r of [0, Math.PI]) {
    const sz = r ? yz - 0.16 : yz + 0.16;
    addSign(ctx, 'IRON & LEAD', yx, H + 8.55, sz, 3.4, 0.7, r, { bg: '#1b1d21', fg: '#e8c15a', w: 512, h: 112 });
    addSign(ctx, 'GUNS · AMMO · ARMOR', yx, H + 7.6, sz, 3.4, 0.55, r, { bg: '#3e4a2b', fg: '#f2e6c4', w: 512, h: 88, size: 52 });
  }
  for (const tx of [L.x0 + 2.5, L.x0 + 14, L.x1 - 12]) addTree(ctx, 'broadleaf', tx, H, s.z0 - 1.6, rng, 0.8);
  addLamp(ctx, L.x0 + 1, H, L.z1 - 1, 0);
}
blockBuilders.guns = buildGuns;

/* =====================================================================
   ROBBERY LOGIC
   ===================================================================== */
const stations = [];
export const gasStations = stations;
const _d = new THREE.Vector3(), _c = new THREE.Vector3();

export function initStores() {
  for (const [key, sp] of Object.entries(SPECIAL)) {
    if (sp.type !== 'gas') continue;
    const [i, j] = key.split(',').map(Number), L = layout(i, j);
    const st = { L, name: sp.name, state: 'open', progress: 0, grace: 0, cool: 0, inside: false };
    st.clerk = new Humanoid(CLERK_LOOK, 'clerk');
    st.clerk.controller = { onDamage: (hum, amount, info) => clerkHurt(st, amount, info) };
    // navigation: forecourt node linked to the block's south corners, and one inside the shop
    const sw = (i * GRID + j) * 4 + 3, se = (i * GRID + j) * 4 + 2;
    const out = addNavNode(L.cx, L.store.z1 + 2, CURB_H, false, [sw, se]);
    addNavNode(L.cx, L.store.z1 - 1.6, CURB_H, false, [out]);
    stations.push(st);
  }
  initGunStores();
}
// ------------------------ GUN STORE LOGIC -------------------------
const gunStores = [];
export const gunStoreList = gunStores;
function initGunStores() {
  for (const [key, sp] of Object.entries(SPECIAL)) {
    if (sp.type !== 'guns') continue;
    const [i, j] = key.split(',').map(Number), L = gunLayout(i, j);
    const g = { L, name: sp.name, state: 'open', angryT: 0, fireT: 0, inside: false, decor: null, warned: 0 };
    g.keeper = new Humanoid(SHOPKEEPER_LOOK, 'clerk');
    g.gun = makeWeaponModel('shotgun');
    g.keeper.controller = { onDamage: (hum, amount, info) => keeperHurt(g, amount, info) };
    // the counter's display: real models of what's for sale on the pegboard
    g.decor = new THREE.Group(); g.decor.visible = false; scene.add(g.decor);
    ['pistol', 'smg', 'shotgun', 'rifle', 'sniper'].forEach((id, k) => {
      const m = makeWeaponModel(id); m.rotation.set(0, Math.PI / 2, 0); m.position.set(L.cx - 6 + k * 3, CURB_H + 2.2 + (k % 2) * 0.5, L.store.z0 + L.t + 0.14);
      m.scale.setScalar(1.6); g.decor.add(m);
    });
    gunStores.push(g);
  }
}
function keeperHurt(g, amount, info) {
  const hum = g.keeper, byPlayer = info.by && info.by === game.player?.hum;
  hum.health -= amount;
  if (hum.health <= 0) {
    hum.vel.set(0, 0, 0); hum.kill(info); g.state = 'dead';
    if (byPlayer) bus.emit('crime', { type: 'kill', pos: hum.pos.clone() });
    bus.emit('death', { pos: hum.pos.clone(), kind: 'clerk' });
  } else {
    hum.anim.flinch(); sfx('hurt', hum.pos);
    if (byPlayer) { bus.emit('crime', { type: 'assault', pos: hum.pos.clone() }); angerKeeper(g, 'Shopkeeper: You picked the wrong store!'); }
  }
}
function angerKeeper(g, line) {
  if (g.state === 'dead') return;
  if (g.state !== 'hostile') { bus.emit('toast', line); g.fireT = 0.6; }
  g.state = 'hostile'; g.angryT = STORES.KEEPER_ANGRY;
  if (game.menuOpen === 'shop') bus.emit('closeShop');
}
// Is the player in front of this counter?
export function atCounter(g) {
  const p = game.player.hum.pos;
  return Math.hypot(p.x - g.L.spot.x, p.z - g.L.spot.z) < STORES.SHOP_REACH && p.z > g.L.counter.z1 - 0.2;
}
function updateGunStores(dt, P) {
  const p = P.hum.pos;
  game.prompt = null;
  for (const g of gunStores) {
    const L = g.L, k = g.keeper, d = Math.hypot(p.x - L.keeper.x, p.z - L.keeper.z);
    if (g.state === 'dead' && d > STORES.RESET_DIST) { k.deactivate(); g.state = 'open'; }
    if (!k.active && g.state !== 'dead' && d < STORES.ACTIVATE_DIST) {
      k.activate(L.keeper.x, CURB_H, L.keeper.z, 0); k.health = STORES.KEEPER_HEALTH; k.anim.reset(); k.setWeaponModel(null);
    }
    if (k.active && g.state !== 'dead' && d > STORES.ACTIVATE_DIST + 20) k.deactivate();
    g.decor.visible = d < 90;
    if (!k.active) continue;
    if (g.state === 'dead') { k.update(dt); continue; }
    const inside = p.x > L.store.x0 && p.x < L.store.x1 && p.z > L.store.z0 && p.z < L.store.z1 && !P.vehicle;
    if (inside && !g.inside && g.state === 'open') bus.emit('toast', wanted.stars > 0 ? "Shopkeeper: I don't sell to folks with the law on their tail." : 'Shopkeeper: Welcome to Iron & Lead. Step up to the counter.');
    g.inside = inside;
    // a gun pointed at him is a bad idea
    if (g.state === 'open' && P.aiming && game.arsenal.isGun && (game.aimTarget === k || (inside && d < 9 && aimedAtKeeper(g)))) angerKeeper(g, 'Shopkeeper: Wrong store to pull that in, friend.');
    if (g.state === 'hostile') {
      k.setWeaponModel(g.gun);
      const pitch = Math.atan2((p.y + 1.2) - (k.pos.y + 1.4), Math.max(1, d));
      k.anim.setAim(true, pitch, 'rifle'); k.anim.setHands('grip', 'grip');
      k.facing = turnToward(k.facing, Math.atan2(p.x - k.pos.x, p.z - k.pos.z), dt * 6);
      if ((g.fireT -= dt) <= 0 && P.alive && d < 30) {
        g.fireT = rand(...STORES.KEEPER_FIRE);
        const seen = lineOfSight(_c.copy(k.pos).setY(k.pos.y + 1.5), P.hum.chest(_d));
        if (seen) npcFire(k, P.hum.chest(_d).clone(), Math.random() < STORES.KEEPER_ACCURACY * (d < 8 ? 1.3 : 1), dir => P.hum.damage(STORES.KEEPER_DAMAGE, { dir, force: 5, by: k, from: k.pos.clone(), point: P.hum.chest(new THREE.Vector3()) }), 'shotgun');
      }
      if ((g.angryT -= dt) <= 0 || !P.alive || d > 60) { g.state = 'open'; k.anim.setAim(false); k.setWeaponModel(null); k.anim.setHands('relaxed'); }
    } else {
      const want = d < 14 ? Math.atan2(p.x - k.pos.x, p.z - k.pos.z) : 0;
      k.facing = turnToward(k.facing, want, dt * 4);
      if (inside && atCounter(g) && P.alive && !P.vehicle) {
        game.prompt = { text: 'Press E to shop', touch: 'USE' };
        if (input.interact) {
          if (wanted.stars > 0) { if (game.time - g.warned > 2) { g.warned = game.time; bus.emit('toast', "Shopkeeper: Lose the heat first. I've got a license to keep."); sfx('deny'); } }
          else bus.emit('openShop', g);
        }
      }
    }
    k.update(dt, 0, false);
  }
  input.interact = false;
}
function aimedAtKeeper(g) {
  camera.getWorldDirection(_d); g.keeper.chest(_c);
  const to = _c.clone().sub(camera.position), len = to.length();
  return to.dot(_d) / len > 0.985;
}

// ---------------------------- PURCHASES -----------------------------
export function itemInfo(it) {
  const a = game.arsenal, P = game.player;
  const out = { name: '', owned: false, can: true, why: '' };
  if (it.kind === 'weapon') {
    out.name = WEAPONS[it.id].name; out.owned = a.owned.includes(it.id) && it.id !== 'grenade';
    if (it.id === 'grenade' && a.owned.includes('grenade')) out.owned = true;
    if (out.owned) { out.can = false; out.why = 'Owned'; }
  } else if (it.kind === 'ammo') {
    out.name = WEAPONS[it.weapon].name + (it.weapon === 'grenade' ? ' ×' + it.amount : ' ammo ×' + it.amount);
    if (!a.owned.includes(it.weapon)) { out.can = false; out.why = 'Buy the ' + WEAPONS[it.weapon].name.toLowerCase() + ' first'; }
    else if ((a.ammo[it.weapon].reserve + a.ammo[it.weapon].mag) >= SHOP.MAX_RESERVE) { out.can = false; out.why = 'Full'; }
  } else {
    out.name = 'Body armor';
    if (P.armor >= PLAYER.MAX_ARMOR) { out.can = false; out.why = 'Fully armored'; }
  }
  if (out.can && P.money < it.price) { out.can = false; out.why = "Can't afford"; }
  return out;
}
export function buyItem(it) {
  const info = itemInfo(it), a = game.arsenal, P = game.player;
  if (!info.can) { sfx('deny'); return false; }
  P.spend(it.price);
  if (it.kind === 'weapon') { a.give(it.id, SHOP.WEAPON_AMMO[it.id] || 0); }
  else if (it.kind === 'ammo') a.addAmmo(it.weapon, it.amount);
  else P.armor = PLAYER.MAX_ARMOR;
  sfx('buy');
  bus.emit('purchase', it);
  return true;
}

function clerkHurt(st, amount, info) {
  const hum = st.clerk, byPlayer = info.by && info.by === game.player?.hum;
  hum.health -= amount;
  if (hum.health <= 0) {
    hum.vel.set(0, 0, 0); hum.kill(info);
    st.state = 'dead';
    if (byPlayer) bus.emit('crime', { type: 'kill', pos: hum.pos.clone() });
    bus.emit('death', { pos: hum.pos.clone(), kind: 'clerk' });
  } else {
    hum.anim.flinch(); sfx('hurt', hum.pos);
    if (byPlayer) bus.emit('crime', { type: 'assault', pos: hum.pos.clone() });
    if (st.state === 'open' || st.state === 'robbing') alarm(st);
  }
}
function alarm(st) {
  st.state = 'alarm'; st.cool = STORES.COOLDOWN; st.progress = 0;
  st.clerk.anim.setSpecial('cower');
  sfx('alarm', st.clerk.pos);
  bus.emit('crime', { type: 'alarm', pos: st.clerk.pos.clone() });
  bus.emit('toast', 'The clerk hit the alarm!');
}
// Is the player's crosshair on the clerk? (falls back to an angle test so the counter can't block it)
function aimingAt(st, d) {
  const P = game.player, a = game.arsenal;
  if (!P.alive || !P.aiming || !a.isGun || d > STORES.ROB_RANGE) return false;
  if (game.aimTarget === st.clerk) return true;
  camera.getWorldDirection(_d);
  st.clerk.chest(_c);
  const to = _c.clone().sub(camera.position), len = to.length();
  return to.dot(_d) / len > 0.985 && lineOfSight(camera.position, _c);
}
export function updateStores(dt) {
  const P = game.player; if (!P) return;
  const p = P.hum.pos;
  updateGunStores(dt, P);
  for (const st of stations) {
    const L = st.L, c = st.clerk, d = Math.hypot(p.x - L.clerk.x, p.z - L.clerk.z);
    if (st.state === 'dead' && d > STORES.RESET_DIST) { c.deactivate(); st.state = 'open'; st.cool = 0; }
    if (!c.active && st.state !== 'dead' && d < STORES.ACTIVATE_DIST) {
      c.activate(L.clerk.x, CURB_H, L.clerk.z, 0); c.health = STORES.CLERK_HEALTH; c.anim.reset();
      if (st.state === 'alarm' || st.state === 'robbed') c.anim.setSpecial('cower');
    }
    if (c.active && st.state !== 'dead' && d > STORES.ACTIVATE_DIST + 20) c.deactivate();
    if (!c.active) continue;
    if (st.state === 'dead') { c.update(dt); continue; }
    const inside = p.x > L.store.x0 && p.x < L.store.x1 && p.z > L.store.z0 && p.z < L.store.z1 && !P.vehicle;
    if (inside && !st.inside && st.state === 'open' && !P.aiming && wanted.stars === 0)
      bus.emit('toast', game.arsenal.isGun ? 'Clerk: Hey, welcome to Sunspot!' : 'Clerk: Hey, welcome to Sunspot! (pull a gun with Tab and aim at the clerk to rob the till)');
    st.inside = inside;
    const aimed = aimingAt(st, d);
    switch (st.state) {
      case 'open':
        if (aimed) {
          st.state = 'robbing'; st.progress = 0; st.grace = 0;
          c.anim.setSpecial('handsUp');
          bus.emit('toast', "Clerk: Okay, okay! Don't shoot!");
        }
        break;
      case 'robbing':
        if (aimed) { st.grace = 0; st.progress += dt / STORES.ROB_TIME * (d < 5 ? 1.25 : 1); }
        else if ((st.grace += dt) > STORES.GRACE || !P.alive) { alarm(st); break; }
        if (st.progress >= 1) {
          st.state = 'robbed'; st.cool = STORES.COOLDOWN; st.progress = 0;
          spawnCash(new THREE.Vector3(L.bag.x, 0, L.bag.z), Math.round(rand(...STORES.CASH)), { bag: true, y: L.bag.y });
          bus.emit('crime', { type: 'robbery', pos: c.pos.clone() });
          bus.emit('toast', 'Clerk: Take it! Just take it! (grab the bag on the counter)');
          c.anim.setSpecial('cower');
        }
        break;
      case 'alarm': case 'robbed':
        if ((st.cool -= dt) <= 0 && d > 30) { st.state = 'open'; c.anim.setSpecial(null); }
        break;
    }
    // the clerk watches you while you're in the shop
    const want = d < 12 && st.state !== 'alarm' && st.state !== 'robbed' ? Math.atan2(p.x - c.pos.x, p.z - c.pos.z) : 0;
    c.facing = turnToward(c.facing, want, dt * 4);
    c.update(dt, 0, false);
  }
}
// Robbery progress 0..1 while a robbery is under way, else -1 (for the HUD).
export function robberyProgress() {
  for (const st of stations) if (st.state === 'robbing') return st.progress;
  return -1;
}
export function nearestGunStore(x, z) {
  let best = null, bd = Infinity;
  for (const g of gunStores) { const d = Math.hypot(g.L.cx - x, g.L.store.z1 - z); if (d < bd) { bd = d; best = g; } }
  return best ? { g: best, d: bd, x: best.L.cx, z: best.L.store.z1 + 1.5 } : null;
}
export function nearestStation(x, z) {
  let best = null, bd = Infinity;
  for (const st of stations) { const d = Math.hypot(st.L.cx - x, st.L.store.z1 - z); if (d < bd) { bd = d; best = st; } }
  return best ? { st: best, d: bd, x: best.L.cx, z: best.L.store.z1 + 2 } : null;
}
