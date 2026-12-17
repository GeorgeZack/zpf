import * as THREE from 'three';
import { buildVillage } from './world.js';
import { makeZombieMaterials, fistTexture } from './sprites.js';
import { moonTexture, mulberry32 } from './textures.js';
import { Sfx } from './audio.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo') || params.has('autostart');
const rand = mulberry32(4242);

// ---------------------------------------------------------------- renderer
const container = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x241b33);
scene.fog = new THREE.Fog(0x2b2135, 17, 58);

const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.05, 160);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ---------------------------------------------------------------- sky dressing
{
  const starGeo = new THREE.BufferGeometry();
  const pts = [];
  const r = mulberry32(777);
  for (let i = 0; i < 420; i++) {
    const a = r() * Math.PI * 2, e = 0.12 + r() * 1.25, d = 95;
    pts.push(Math.cos(a) * Math.cos(e) * d, Math.sin(e) * d, Math.sin(a) * Math.cos(e) * d);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
    color: 0xd6ddff, size: 0.7, map: dotTexture(), sizeAttenuation: true, transparent: true, opacity: 0.85, fog: false, depthWrite: false, alphaTest: 0.02,
  }));
  scene.add(stars);

  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), transparent: true, fog: false, depthWrite: false }));
  moon.position.set(-34, 26, -62);
  moon.scale.set(13, 13, 1);
  scene.add(moon);
}

// ---------------------------------------------------------------- lights
scene.add(new THREE.HemisphereLight(0x8a7bb8, 0x3a2d20, 0.55));
const sun = new THREE.DirectionalLight(0xffb37a, 1.6);
sun.position.set(-22, 26, -14);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -28; sun.shadow.camera.right = 28;
sun.shadow.camera.top = 28; sun.shadow.camera.bottom = -28;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);
const moonFill = new THREE.DirectionalLight(0x7a8fd0, 0.35);
moonFill.position.set(18, 30, 20);
scene.add(moonFill);

// ---------------------------------------------------------------- world
const world = buildVillage(scene);
const sfx = new Sfx();

// drifting dust motes over the square
let dust;
{
  const n = 170;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = (rand() - 0.5) * 36;
    pos[i * 3 + 1] = 0.3 + rand() * 3.2;
    pos[i * 3 + 2] = (rand() - 0.5) * 24;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  dust = new THREE.Points(g, new THREE.PointsMaterial({
    color: 0xffcf99, size: 0.05, map: dotTexture(), transparent: true, opacity: 0.35, depthWrite: false, alphaTest: 0.02,
  }));
  dust.frustumCulled = false;
  scene.add(dust);
}

// ---------------------------------------------------------------- particles (blood, dust, embers)
function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(16, 16, 1, 16, 16, 15);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  return t;
}
const PMAX = 420;
const pPos = new Float32Array(PMAX * 3).fill(-999);
const pCol = new Float32Array(PMAX * 3);
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const points = new THREE.Points(pGeo, new THREE.PointsMaterial({
  size: 0.085, map: dotTexture(), vertexColors: true, transparent: true,
  depthWrite: false, sizeAttenuation: true,
}));
points.frustumCulled = false;
points.renderOrder = 6;
scene.add(points);
const particles = Array.from({ length: PMAX }, () => ({ life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, grav: 7 }));
let pCursor = 0;
const _c = new THREE.Color();

function spawnParticle(x, y, z, vx, vy, vz, life, colorHex, grav = 7) {
  const p = particles[pCursor];
  const i = pCursor;
  pCursor = (pCursor + 1) % PMAX;
  p.life = p.maxLife = life; p.vx = vx; p.vy = vy; p.vz = vz; p.grav = grav;
  pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
  _c.setHex(colorHex);
  pCol[i * 3] = _c.r; pCol[i * 3 + 1] = _c.g; pCol[i * 3 + 2] = _c.b;
}

function burst(x, y, z, count, colors, speed, life, grav = 7, upBias = 1.2) {
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2, e = (rand() - 0.3) * 2.2;
    const sp = speed * (0.35 + rand() * 0.85);
    spawnParticle(
      x, y, z,
      Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp + upBias * rand(), Math.sin(a) * Math.cos(e) * sp,
      life * (0.5 + rand() * 0.8), colors[(rand() * colors.length) | 0], grav,
    );
  }
}

function updateParticles(dt) {
  for (let i = 0; i < PMAX; i++) {
    const p = particles[i];
    if (p.life <= 0) continue;
    p.life -= dt;
    if (p.life <= 0) { pPos[i * 3 + 1] = -999; continue; }
    p.vy -= p.grav * dt;
    let x = pPos[i * 3] + p.vx * dt;
    let y = pPos[i * 3 + 1] + p.vy * dt;
    let z = pPos[i * 3 + 2] + p.vz * dt;
    if (y < 0.03 && p.vy < 0) { y = 0.03; p.vy *= -0.3; p.vx *= 0.6; p.vz *= 0.6; }
    pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// ---------------------------------------------------------------- fists (sprite viewmodel planes, Doom-style)
const fistTexR = fistTexture();
const fistTexL = fistTexR.clone();
fistTexL.wrapS = THREE.RepeatWrapping;
fistTexL.repeat.x = -1;
fistTexL.needsUpdate = true;

function makeFist(side) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    map: side > 0 ? fistTexR : fistTexL,
    transparent: true, depthWrite: false, color: 0xb3a08e, toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.29, 0.29), mat);
  mesh.renderOrder = 20;
  g.add(mesh);
  return { group: g, hand: mesh };
}

const fistL = makeFist(-1);
const fistR = makeFist(1);
camera.add(fistL.group, fistR.group);

// ---------------------------------------------------------------- DOM refs
const $ = (id) => document.getElementById(id);
const healthFill = $('healthFill'), healthText = $('healthText');
const waveText = $('waveText'), killsText = $('killsText');
const hitmarker = $('hitmarker'), damageFlash = $('damageFlash'), toastEl = $('toast');
const overlay = $('overlay'), overlayTitle = $('overlayTitle'), overlayText = $('overlayText'), overlayBtn = $('overlayBtn');
const minimapCanvas = $('minimap');
const mctx = minimapCanvas.getContext('2d');

let toastTimer = null;
function showToast(title, sub = '', dur = 2800) {
  $('toastTitle').textContent = title;
  $('toastSub').textContent = sub;
  toastEl.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, dur);
}

// ---------------------------------------------------------------- game state
let mode = DEMO ? 'playing' : 'menu'; // menu | playing | paused | dead
let locked = false;
let hp = 100, lastHurtT = 99, kills = 0, wave = 1;
let bobPhase = 0, bobBlend = 0, shakeAmt = 0, hitT = 0, damageFlashAmt = 0;
let waveClearT = 0, waveAnnounced = false;
let stepAlt = false, elapsed = 0;
let minimapOn = true;

const player = {
  pos: new THREE.Vector3(world.playerSpawn.x, 1.62, world.playerSpawn.z),
  vel: new THREE.Vector3(),
  yaw: world.playerSpawn.yaw,
  pitch: -0.02,
};
const keys = new Set();
const mouse = { down: false };
const sway = { x: 0, y: 0, vx: 0, vy: 0 };

// punch state
let punchSide = 1;
let punchT = 0, punchCooldown = 0, punchHitDone = true;
const PUNCH_DUR = 0.24;

// ---------------------------------------------------------------- collision helpers
const { colliders, circles, bounds } = world;

function collideMove(pos, radius, dx, dz) {
  if (dx !== 0) {
    pos.x += dx;
    for (const c of colliders) {
      if (pos.x > c.minX - radius && pos.x < c.maxX + radius && pos.z > c.minZ - radius && pos.z < c.maxZ + radius) {
        pos.x = dx > 0 ? c.minX - radius : c.maxX + radius;
      }
    }
  }
  if (dz !== 0) {
    pos.z += dz;
    for (const c of colliders) {
      if (pos.x > c.minX - radius && pos.x < c.maxX + radius && pos.z > c.minZ - radius && pos.z < c.maxZ + radius) {
        pos.z = dz > 0 ? c.minZ - radius : c.maxZ + radius;
      }
    }
  }
  for (const c of circles) {
    const ddx = pos.x - c.x, ddz = pos.z - c.z;
    const rr = radius + c.r;
    const d2 = ddx * ddx + ddz * ddz;
    if (d2 < rr * rr && d2 > 1e-6) {
      const d = Math.sqrt(d2), push = (rr - d) / d;
      pos.x += ddx * push; pos.z += ddz * push;
    }
  }
  pos.x = Math.max(bounds.minX, Math.min(bounds.maxX, pos.x));
  pos.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, pos.z));
}

// 2D segment vs AABB (slab test) — returns entry t in [0,1] or null
function segmentRectT(x1, z1, x2, z2, r) {
  const dx = x2 - x1, dz = z2 - z1;
  let tmin = 0, tmax = 1;
  if (Math.abs(dx) < 1e-9) { if (x1 < r.minX || x1 > r.maxX) return null; }
  else {
    let t1 = (r.minX - x1) / dx, t2 = (r.maxX - x1) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (Math.abs(dz) < 1e-9) { if (z1 < r.minZ || z1 > r.maxZ) return null; }
  else {
    let t1 = (r.minZ - z1) / dz, t2 = (r.maxZ - z1) / dz;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}

function hasLOS(x1, z1, x2, z2) {
  for (const c of colliders) {
    if (segmentRectT(x1, z1, x2, z2, c) !== null) return false;
  }
  return true;
}

function rayWallDist(x, z, dirX, dirZ, maxDist) {
  let best = null;
  for (const c of colliders) {
    const t = segmentRectT(x, z, x + dirX * maxDist, z + dirZ * maxDist, c);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best === null ? null : best * maxDist;
}

const fwdVec = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });
const angleDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

// ---------------------------------------------------------------- zombies
const zombieMats = makeZombieMaterials();
const ZOMBIE_W = 0.95, ZOMBIE_H = 1.42;
let zombies = [];

function pointFree(x, z, r = 0.4) {
  for (const c of colliders) if (x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r) return false;
  for (const c of circles) { const dx = x - c.x, dz = z - c.z; if (dx * dx + dz * dz < (r + c.r) ** 2) return false; }
  return true;
}

function createZombie(x, z, hpVal) {
  const variant = (rand() * zombieMats.length) | 0;
  const sprite = new THREE.Sprite(zombieMats[variant].idle);
  sprite.center.set(0.5, 0);
  sprite.position.set(x, 0, z);
  sprite.scale.set(ZOMBIE_W, ZOMBIE_H, 1);
  scene.add(sprite);
  const zb = {
    sprite, variant,
    x, z, homeX: x, homeZ: z,
    vx: 0, vz: 0, kvx: 0, kvz: 0,
    hp: hpVal, maxHp: hpVal,
    animT: rand() * 10, speed: 1.45 + rand() * 0.4 + (wave - 1) * 0.06,
    attackTimer: 0, attackCd: 0.4 + rand() * 0.8, attackHitDone: false,
    painT: 0, flashT: 0, groanT: 2 + rand() * 6,
    wanderT: rand() * 2, tx: null, tz: null, idlePause: 0,
    dead: false, deathT: 0, matKey: '',
  };
  zombies.push(zb);
  return zb;
}

function removeZombieSprites() {
  for (const z of zombies) scene.remove(z.sprite);
  zombies = [];
}

function spawnWave(n, announce = true) {
  // clear old corpses from the previous wave
  zombies = zombies.filter(z => {
    if (z.dead) { scene.remove(z.sprite); return false; }
    return true;
  });
  const count = 4 + n * 2;
  const spots = [...world.zombieSpawns]
    .map(s => ({ ...s, d: Math.hypot(s.x - player.pos.x, s.z - player.pos.z) + rand() * 4 }))
    .sort((a, b) => b.d - a.d);
  const hpVal = 100 + (n - 1) * 20;
  let created = 0, attempts = 0;
  while (created < count && attempts < count * 4 + spots.length) {
    const s = spots[attempts % spots.length];
    attempts++;
    const jx = (rand() - 0.5) * 1.6, jz = (rand() - 0.5) * 1.6;
    let x = s.x + jx, z = s.z + jz;
    if (!pointFree(x, z)) { x = s.x; z = s.z; }
    if (!pointFree(x, z, 0.2)) continue; // blocked spot — fall through to the next one
    createZombie(x, z, hpVal);
    created++;
  }
  // one zombie always comes for you right away — action first, questions later
  if (zombies.length) {
    const first = zombies[0];
    first.x = first.homeX = 2.3; first.z = first.homeZ = 5.0;
    first.sprite.position.set(first.x, 0, first.z);
    first.tx = null;
  }
  if (announce && !DEMO) {
    showToast(`Wave ${n}`, n === 1 ? 'They\'re coming out of the fog…' : 'More of them… hold the square!');
    sfx.waveHorn();
  }
  waveAnnounced = announce;
  updateHUD(true);
}

function damageZombie(z, amount, dirX, dirZ) {
  z.hp -= amount * (0.9 + rand() * 0.3);
  z.flashT = 0.14;
  z.painT = 0.3;
  if (z.attackTimer > 0) z.attackTimer = 0; // pain interrupts the lunge
  z.kvx += dirX * 3.6;
  z.kvz += dirZ * 3.6;
  const bloodCols = [0x8f1d12, 0xa82514, 0x6e130c, 0xbf3520];
  burst(z.x + dirX * 0.35, 1.18, z.z + dirZ * 0.35, 18, bloodCols, 2.6, 0.7, 7.5, 1.8);
  burst(z.x, 0.9, z.z, 6, bloodCols, 1.2, 0.5, 7, 0.8);
  hitT = 0.14;
  const killed = z.hp <= 0 && !z.dead;
  hitmarker.style.color = killed ? '#ff5040' : '#ffffff';
  if (killed) {
    z.dead = true;
    z.deathT = 0;
    kills++;
    hp = Math.min(100, hp + 4); // adrenaline: every kill feeds the fantasy
    sfx.zombieDie();
    burst(z.x, 1.0, z.z, 22, bloodCols, 3.2, 0.9, 7.5, 2.2);
    updateHUD(true);
  }
}

function damagePlayer(amount, fromX, fromZ) {
  if (DEMO || mode !== 'playing') return;
  hp -= amount;
  lastHurtT = 0;
  damageFlashAmt = 0.85;
  shakeAmt = Math.min(1, shakeAmt + 0.45);
  const dx = player.pos.x - fromX, dz = player.pos.z - fromZ;
  const d = Math.hypot(dx, dz) || 1;
  player.vel.x += (dx / d) * 3.2;
  player.vel.z += (dz / d) * 3.2;
  sfx.hurt();
  updateHUD(true);
  if (hp <= 0) {
    hp = 0;
    mode = 'dead';
    document.exitPointerLock?.();
    overlayTitle.textContent = 'YOU DIED';
    overlayText.innerHTML = `The village square belongs to them now.<br>Slept: <b>${kills}</b> corpses... er, zombies.`;
    overlayBtn.textContent = 'Rise & retry';
    overlay.style.display = 'flex';
    updateHUD(true);
  }
}

function pickWanderTarget(z) {
  for (let i = 0; i < 10; i++) {
    const a = rand() * Math.PI * 2, d = 1.5 + rand() * 4.5;
    const x = z.homeX + Math.cos(a) * d, z2 = z.homeZ + Math.sin(a) * d;
    if (pointFree(x, z2)) { z.tx = x; z.tz = z2; return; }
  }
  z.tx = null; z.tz = null; z.idlePause = 1 + rand() * 2;
}

const _sv = new THREE.Vector3();
function updateZombie(z, dt) {
  const mats = zombieMats[z.variant];
  if (z.dead) {
    z.deathT += dt;
    const p = Math.min(1, z.deathT / 0.5);
    _sv.set(z.x, 0, z.z);
    // knockback slide while collapsing
    const slide = Math.exp(-4 * dt);
    z.kvx *= slide; z.kvz *= slide;
    const holder = { x: z.x, z: z.z };
    collideMove(holder, 0.3, z.kvx * dt, z.kvz * dt);
    z.x = holder.x; z.z = holder.z;
    if (z.deathT < 0.5) {
      z.sprite.material = mats.pain;
      z.sprite.scale.set(ZOMBIE_W * (1 + 0.22 * p), ZOMBIE_H * (1 - 0.6 * p), 1);
    } else {
      z.sprite.material = mats.corpse;
      z.sprite.scale.set(1.4, 0.62, 1);
    }
    z.sprite.position.set(z.x, 0, z.z);
    return;
  }

  z.flashT = Math.max(0, z.flashT - dt);
  z.painT = Math.max(0, z.painT - dt);
  z.attackCd = Math.max(0, z.attackCd - dt);

  const dxP = player.pos.x - z.x, dzP = player.pos.z - z.z;
  const distP = Math.hypot(dxP, dzP);
  const seesPlayer = distP < 13 && (distP < 4 || hasLOS(z.x, z.z, player.pos.x, player.pos.z));

  let desX = 0, desZ = 0, moving = false;
  const attacking = z.attackTimer > 0;

  if (attacking) {
    z.attackTimer -= dt;
    if (!z.attackHitDone && z.attackTimer < 0.19) {
      z.attackHitDone = true;
      if (distP < 1.75) damagePlayer(8 + rand() * 7, z.x, z.z);
    }
    if (z.attackTimer <= 0) z.attackTimer = 0;
  } else if (z.painT > 0) {
    // staggered — knockback only
  } else if (seesPlayer) {
    const inv = 1 / (distP || 1);
    desX = dxP * inv; desZ = dzP * inv; moving = true;
    if (distP < 1.35 && z.attackCd <= 0) {
      z.attackTimer = 0.38;
      z.attackHitDone = false;
      z.attackCd = 1.0;
    }
  } else {
    // wander the neighbourhood, pause, shamble on
    if (z.idlePause > 0) {
      z.idlePause -= dt;
    } else {
      if (z.tx === null) pickWanderTarget(z);
      if (z.tx !== null) {
        const dx = z.tx - z.x, dz = z.tz - z.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.35) { z.tx = null; z.idlePause = 0.5 + rand() * 2.5; }
        else { desX = dx / d; desZ = dz / d; moving = true; }
      }
    }
    z.wanderT -= dt;
    if (z.wanderT <= 0) { z.wanderT = 5 + rand() * 5; if (rand() > 0.4) z.tx = null; }
  }

  // separation from other zombies so the horde doesn't stack into one sprite
  let sepX = 0, sepZ = 0;
  for (const o of zombies) {
    if (o === z || o.dead) continue;
    const ox = z.x - o.x, oz = z.z - o.z;
    const od = Math.hypot(ox, oz);
    if (od > 0.01 && od < 0.7) { sepX += (ox / od) * (0.7 - od); sepZ += (oz / od) * (0.7 - od); }
  }

  const speedNow = z.speed * (attacking ? 0.12 : moving ? (seesPlayer ? 1 : 0.45) : 0);
  const wishX = desX * speedNow + sepX * 1.4;
  const wishZ = desZ * speedNow + sepZ * 1.4;
  const blend = 1 - Math.exp(-6 * dt);
  z.vx += (wishX - z.vx) * blend;
  z.vz += (wishZ - z.vz) * blend;

  const kk = Math.exp(-5 * dt);
  z.kvx *= kk; z.kvz *= kk;
  const holder = { x: z.x, z: z.z };
  collideMove(holder, 0.34, (z.vx + z.kvx) * dt, 0);
  collideMove(holder, 0.34, 0, (z.vz + z.kvz) * dt);
  z.x = holder.x; z.z = holder.z;
  z.sprite.position.set(z.x, 0, z.z);

  const realSpeed = Math.hypot(z.vx, z.vz);
  if (realSpeed > 0.15) z.animT += dt * (realSpeed / 1.5);
  else z.animT += dt * 0.35; // idle sway

  // groans drifting out of the fog
  z.groanT -= dt;
  if (z.groanT <= 0) {
    z.groanT = 4 + rand() * 7;
    if (distP < 11) sfx.groan(distP);
  }

  // pick sprite frame
  let key, mat;
  const set = zombieMats[z.variant];
  if (z.flashT > 0) {
    if (attacking) { key = 'f-attack'; mat = set.flash.attack; }
    else if (z.painT > 0) { key = 'f-pain'; mat = set.flash.pain; }
    else {
      const wi = Math.floor(z.animT / 0.28) % 2;
      key = 'f-walk' + wi; mat = realSpeed > 0.2 ? set.flash.walk[wi] : set.flash.idle;
    }
  } else if (attacking) { key = 'attack'; mat = set.attack; }
  else if (z.painT > 0) { key = 'pain'; mat = set.pain; }
  else if (realSpeed > 0.2) {
    const wi = Math.floor(z.animT / 0.28) % 2;
    key = 'walk' + wi; mat = set.walk[wi];
  } else { key = 'idle'; mat = set.idle; }
  if (z.matKey !== key) { z.sprite.material = mat; z.matKey = key; }
  // subtle shambling bob
  const bobY = realSpeed > 0.2 ? Math.abs(Math.sin(z.animT * 5.6)) * 0.045 : Math.sin(z.animT * 1.7) * 0.015;
  z.sprite.position.y = bobY;
  z.sprite.scale.set(ZOMBIE_W, ZOMBIE_H, 1);
}

// ---------------------------------------------------------------- punching
function tryPunch() {
  if (mode !== 'playing' || punchCooldown > 0 || punchT > 0) return;
  punchSide *= -1;
  punchT = PUNCH_DUR;
  punchCooldown = 0.3;
  punchHitDone = false;
  sfx.swing();
}

function resolvePunchHit() {
  const f = fwdVec(player.yaw);
  let bestZ = null, bestScore = -1;
  for (const z of zombies) {
    if (z.dead) continue;
    const dx = z.x - player.pos.x, dz = z.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > 1.85 || d < 0.05) continue;
    const dot = (dx / d) * f.x + (dz / d) * f.z;
    if (dot < 0.72) continue;
    if (!hasLOS(player.pos.x, player.pos.z, z.x, z.z)) continue;
    const score = dot * 2 - d * 0.4;
    if (score > bestScore) { bestScore = score; bestZ = z; }
  }
  const wallD = rayWallDist(player.pos.x, player.pos.z, f.x, f.z, 1.7);
  if (bestZ) {
    const dx = bestZ.x - player.pos.x, dz = bestZ.z - player.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    damageZombie(bestZ, 46, dx / d, dz / d);
    sfx.hitFlesh();
    shakeAmt = Math.min(1, shakeAmt + 0.14);
  } else if (wallD !== null) {
    const hx = player.pos.x + f.x * wallD, hz = player.pos.z + f.z * wallD;
    burst(hx, 1.3, hz, 9, [0x9a8a72, 0x7d6c56, 0xb0a086], 1.1, 0.45, 4.5, 0.5);
    sfx.hitWall();
    shakeAmt = Math.min(1, shakeAmt + 0.08);
  }
}

function updatePunch(dt) {
  punchCooldown = Math.max(0, punchCooldown - dt);
  if (punchT > 0) {
    punchT -= dt;
    const elapsedP = PUNCH_DUR - punchT;
    if (!punchHitDone && elapsedP >= PUNCH_DUR * 0.45) {
      punchHitDone = true;
      resolvePunchHit();
    }
  }
  if (mouse.down) tryPunch();
}

// fist viewmodel animation --------------------------------------------------
const fistBaseX = () => (camera.aspect < 1 ? 0.22 : 0.315);
function applyFist(fist, side, ext, bobOffX, bobOffY) {
  const bx = side * fistBaseX();
  const g = fist.group;
  const punchX = side * 0.05, punchY = -0.17, punchZ = -0.82;
  g.position.set(
    bx + (punchX - bx) * ext + bobOffX - sway.x * 0.55,
    -0.305 + (punchY + 0.305) * ext + bobOffY + sway.y * 0.4,
    -0.55 + (punchZ + 0.55) * ext,
  );
  const s = 1 + ext * 0.5;
  g.scale.setScalar(s);
  g.rotation.set(0, -side * 0.1 * (1 - ext), side * 0.03 * (1 - ext));
  fist.hand.rotation.z = -side * ext * 0.16;
}

function updateFists(dt, speedFactor) {
  // sway spring (look lag)
  const k = 110, damp = 13;
  sway.vx += (-k * sway.x - damp * sway.vx) * dt;
  sway.vy += (-k * sway.y - damp * sway.vy) * dt;
  sway.x += sway.vx * dt;
  sway.y += sway.vy * dt;

  let extL = 0, extR = 0;
  if (punchT > 0) {
    const p = 1 - punchT / PUNCH_DUR;
    const ext = p < 0.45
      ? 1 - Math.pow(1 - p / 0.45, 3)
      : 1 - Math.pow((p - 0.45) / 0.55, 2) * 0.9;
    if (punchSide < 0) extL = ext; else extR = ext;
    if (punchSide < 0) extR = ext * 0.25; else extL = ext * 0.25;
  }
  const bobA = Math.sin(bobPhase) * 0.014 * speedFactor;
  const bobB = Math.sin(bobPhase + Math.PI) * 0.014 * speedFactor;
  const bobYA = -Math.abs(Math.sin(bobPhase)) * 0.016 * speedFactor + Math.sin(elapsed * 1.4) * 0.0035;
  const bobYB = -Math.abs(Math.sin(bobPhase + Math.PI)) * 0.016 * speedFactor + Math.sin(elapsed * 1.4 + 0.6) * 0.0035;
  applyFist(fistL, -1, extL, bobB * 0.6, bobYB);
  applyFist(fistR, 1, extR, bobA * 0.6, bobYA);
}

// ---------------------------------------------------------------- player update
function updatePlayer(dt) {
  if (DEMO) {
    player.yaw = Math.sin(elapsed * 0.32) * 0.5;
    player.pitch = Math.sin(elapsed * 0.5) * 0.035 - 0.02;
    player.vel.set(0, 0, 0);
    player.pos.x = world.playerSpawn.x;
    player.pos.z = world.playerSpawn.z;
    bobBlend += (0.12 - bobBlend) * Math.min(1, dt * 3);
    bobPhase += dt * 1.2;
    // the demo throws hands on its own
    let near = false;
    for (const z of zombies) {
      if (!z.dead && Math.hypot(z.x - player.pos.x, z.z - player.pos.z) < 1.9) { near = true; break; }
    }
    if (near) tryPunch();
  } else {
    const f = fwdVec(player.yaw);
    const r = { x: Math.cos(player.yaw), z: -Math.sin(player.yaw) };
    let fIn = 0, sIn = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fIn += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fIn -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) sIn += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) sIn -= 1;
    let wx = f.x * fIn + r.x * sIn;
    let wz = f.z * fIn + r.z * sIn;
    const wl = Math.hypot(wx, wz);
    if (wl > 0.001) { wx /= wl; wz /= wl; }
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const maxSpeed = sprint ? 6.6 : 4.3;
    const tvx = wx * maxSpeed, tvz = wz * maxSpeed;
    const rate = wl > 0.001 ? 11 : 9;
    const blend = 1 - Math.exp(-rate * dt);
    player.vel.x += (tvx - player.vel.x) * blend;
    player.vel.z += (tvz - player.vel.z) * blend;

    const holder = { x: player.pos.x, z: player.pos.z };
    collideMove(holder, 0.34, player.vel.x * dt, 0);
    collideMove(holder, 0.34, 0, player.vel.z * dt);
    player.pos.x = holder.x; player.pos.z = holder.z;

    // sprint FOV kick
    const speedNow = Math.hypot(player.vel.x, player.vel.z);
    const targetFov = sprint && speedNow > 4.5 && fIn > 0 ? 79 : 72;
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 7);
      camera.updateProjectionMatrix();
    }
    // health regen after a breather
    lastHurtT += dt;
    if (lastHurtT > 4 && hp > 0 && hp < 100) { hp = Math.min(100, hp + 3 * dt); updateHUD(); }
  }

  const speed = Math.hypot(player.vel.x, player.vel.z);
  const speedFactor = Math.min(1, speed / 4.3);
  bobBlend += ((speed > 0.4 ? 1 : 0) - bobBlend) * Math.min(1, dt * 6);
  if (!DEMO) {
    const prevSin = Math.sin(bobPhase * 2);
    bobPhase += speed * dt * 1.55;
    const curSin = Math.sin(bobPhase * 2);
    if (prevSin > 0 && curSin <= 0 && speed > 1) { stepAlt = !stepAlt; sfx.footstep(stepAlt); }
  }

  shakeAmt *= Math.exp(-5.5 * dt);
  const shX = (rand() - 0.5) * shakeAmt * 0.03;
  const shY = (rand() - 0.5) * shakeAmt * 0.045;
  const bobY = Math.sin(bobPhase * 2) * 0.038 * bobBlend + Math.sin(elapsed * 1.3) * 0.004;
  camera.position.set(player.pos.x, 1.62 + bobY + shY, player.pos.z);
  // strafe lean into movement
  const r2 = { x: Math.cos(player.yaw), z: -Math.sin(player.yaw) };
  const strafeVel = player.vel.x * r2.x + player.vel.z * r2.z;
  const roll = THREE.MathUtils.clamp(-strafeVel * 0.008, -0.04, 0.04)
    + Math.sin(bobPhase) * 0.005 * bobBlend + shX * 0.6;
  camera.rotation.set(player.pitch + shX * 0.4, player.yaw, roll);

  updateFists(dt, speedFactor);
  return speedFactor;
}

// ---------------------------------------------------------------- torches / embers
function updateTorches(dt) {
  const flameMats = world.flameMats;
  for (const t of world.torches) {
    const fi = Math.floor(elapsed * 9 + t.seed * 7) % 2;
    if (t.flame.material !== flameMats[fi]) t.flame.material = flameMats[fi];
    const flick = 1 + Math.sin(elapsed * 13 + t.seed * 20) * 0.09 + Math.sin(elapsed * 29 + t.seed) * 0.05;
    const baseW = t.y > 3.4 ? 0.42 : 0.5;
    const baseH = t.y > 3.4 ? 0.6 : 0.74;
    t.flame.scale.set(baseW * flick, baseH * (2 - flick) * 0.5 + baseH * 0.5, 1);
    const gs = (t.y > 3.4 ? 2.0 : 2.5) * (1 + Math.sin(elapsed * 11 + t.seed * 13) * 0.07);
    t.glow.scale.set(gs, gs, 1);
    if (t.light) t.light.intensity = 15 + Math.sin(elapsed * 12 + t.seed * 17) * 2.4 + Math.sin(elapsed * 23 + t.seed) * 1.2;
    // drifting embers
    const dp = Math.hypot(player.pos.x - t.x, player.pos.z - t.z);
    if (dp < 11 && rand() < dt * 1.6) {
      spawnParticle(
        t.x + (rand() - 0.5) * 0.15, t.y + 0.15, t.z + (rand() - 0.5) * 0.15,
        (rand() - 0.5) * 0.3, 0.5 + rand() * 0.5, (rand() - 0.5) * 0.3,
        0.6 + rand() * 0.7, 0xffa040, -0.4,
      );
    }
  }
}

// ---------------------------------------------------------------- HUD / minimap
let lastHudHp = -1, lastHudWave = -1, lastHudKills = -1;
function updateHUD(force = false) {
  const hpInt = Math.ceil(hp);
  if (force || hpInt !== lastHudHp) {
    lastHudHp = hpInt;
    healthFill.style.width = `${Math.max(0, hp)}%`;
    healthFill.style.background = hp > 55 ? 'linear-gradient(180deg,#b8543c,#8f2f20)' : hp > 28 ? 'linear-gradient(180deg,#d98a3c,#b35c1e)' : 'linear-gradient(180deg,#e0483a,#a81f14)';
    healthText.textContent = `${hpInt}`;
  }
  if (force || wave !== lastHudWave) {
    lastHudWave = wave;
    const alive = zombies.filter(z => !z.dead).length;
    waveText.textContent = `Wave ${wave} · ${alive} left`;
  }
  if (force || kills !== lastHudKills) {
    lastHudKills = kills;
    killsText.textContent = `☠ ${kills}`;
  }
}

function drawMinimap() {
  if (!minimapOn) return;
  const w = minimapCanvas.width, h = minimapCanvas.height;
  const mx = (x) => ((x + 20.5) / 41) * (w - 8) + 4;
  const mz = (z) => ((z + 13.8) / 27.6) * (h - 8) + 4;
  mctx.clearRect(0, 0, w, h);
  mctx.fillStyle = 'rgba(18,14,10,0.82)';
  mctx.fillRect(0, 0, w, h);
  mctx.fillStyle = '#241d18';
  mctx.fillRect(mx(-20), mz(-13.5), mx(20) - mx(-20), mz(13.5) - mz(-13.5));
  for (const r of world.minimapRects) {
    mctx.fillStyle = r.color;
    mctx.fillRect(mx(r.x - r.w / 2), mz(r.z - r.d / 2), Math.max(2, mx(r.x + r.w / 2) - mx(r.x - r.w / 2)), Math.max(2, mz(r.z + r.d / 2) - mz(r.z - r.d / 2)));
  }
  mctx.fillStyle = '#ffb054';
  for (const t of world.torches) { mctx.beginPath(); mctx.arc(mx(t.x), mz(t.z), 1.4, 0, 7); mctx.fill(); }
  for (const z of zombies) {
    mctx.fillStyle = z.dead ? '#6a6a6a' : '#d8382a';
    mctx.beginPath(); mctx.arc(mx(z.x), mz(z.z), z.dead ? 1.6 : 2.4, 0, 7); mctx.fill();
  }
  // player arrow
  const f = fwdVec(player.yaw);
  const px = mx(player.pos.x), pz = mz(player.pos.z);
  const ang = Math.atan2(f.z, f.x);
  mctx.save();
  mctx.translate(px, pz); mctx.rotate(ang);
  mctx.fillStyle = '#f2e8d0';
  mctx.beginPath(); mctx.moveTo(6, 0); mctx.lineTo(-4, -3.6); mctx.lineTo(-4, 3.6); mctx.closePath(); mctx.fill();
  mctx.restore();
}

// ---------------------------------------------------------------- reset / waves
function resetGame() {
  removeZombieSprites();
  hp = 100; lastHurtT = 99; kills = 0; wave = 1;
  player.pos.set(world.playerSpawn.x, 1.62, world.playerSpawn.z);
  player.vel.set(0, 0, 0);
  player.yaw = world.playerSpawn.yaw;
  player.pitch = -0.02;
  punchT = 0; punchCooldown = 0; shakeAmt = 0; damageFlashAmt = 0;
  waveClearT = 0;
  for (let i = 0; i < PMAX; i++) { particles[i].life = 0; pPos[i * 3 + 1] = -999; }
  spawnWave(1, false);
  updateHUD(true);
}

function checkWaveClear(dt) {
  const alive = zombies.some(z => !z.dead);
  if (!alive && zombies.length) {
    waveClearT += dt;
    if (waveClearT > 1.8) {
      waveClearT = 0;
      wave++;
      spawnWave(wave, !DEMO);
      if (DEMO) showToast(`Wave ${wave}`, '', 2000);
    }
  } else {
    waveClearT = 0;
  }
}

// ---------------------------------------------------------------- input
function startFromOverlay() {
  sfx.ensure();
  if (mode === 'dead') {
    resetGame();
    mode = 'menu';
  }
  try {
    const r = canvas.requestPointerLock();
    if (r && r.catch) r.catch(() => {});
  } catch { /* pointer lock unavailable — stay in menu */ }
  if (DEMO) { overlay.style.display = 'none'; mode = 'playing'; }
}

overlay.addEventListener('click', startFromOverlay);

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (DEMO) { overlay.style.display = 'none'; if (mode !== 'dead') mode = 'playing'; return; }
  if (locked) {
    overlay.style.display = 'none';
    if (mode === 'menu' || mode === 'paused') {
      const wasMenu = mode === 'menu';
      mode = 'playing';
      if (wasMenu) showToast(`Wave ${wave}`, 'Click to punch · WASD to move · Shift to sprint');
    }
  } else if (mode === 'playing') {
    mode = 'paused';
    mouse.down = false;
    overlayTitle.textContent = 'Paused';
    overlayText.innerHTML = 'The dead wait for no one.<br>(Well, except now.)';
    overlayBtn.textContent = 'Back to the fight';
    overlay.style.display = 'flex';
  }
});

document.addEventListener('mousemove', (e) => {
  if (!locked) return;
  player.yaw -= e.movementX * 0.0021;
  player.pitch -= e.movementY * 0.0021;
  player.pitch = Math.max(-1.35, Math.min(1.35, player.pitch));
  sway.vx = THREE.MathUtils.clamp(sway.vx + e.movementX * 0.11, -3.2, 3.2);
  sway.vy = THREE.MathUtils.clamp(sway.vy + e.movementY * 0.09, -2.6, 2.6);
});

canvas.addEventListener('mousedown', (e) => {
  if (locked && e.button === 0) { mouse.down = true; tryPunch(); }
});
addEventListener('mouseup', () => { mouse.down = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyM') {
    minimapOn = !minimapOn;
    minimapCanvas.style.display = minimapOn ? 'block' : 'none';
  }
  if (e.code === 'KeyF' || e.code === 'Space') {
    if (mode === 'playing' && locked) tryPunch();
    else if (overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  }
  if (e.code === 'Enter' && overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  if (e.code === 'KeyR' && (mode === 'playing' || mode === 'dead')) {
    resetGame();
    if (mode === 'dead') { mode = 'menu'; overlay.style.display = 'flex'; }
    showToast('Back to square one', '', 1600);
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); mouse.down = false; });

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- main loop
resetGame();
if (DEMO) {
  overlay.style.display = 'none';
  mode = 'playing';
} else {
  overlay.style.display = 'flex';
  mode = 'menu';
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());
  elapsed += dt;

  if (mode === 'playing') {
    updatePlayer(dt);
    updatePunch(dt);
    for (const z of zombies) updateZombie(z, dt);
    checkWaveClear(dt);
    updateHUD();
  } else if (mode === 'dead') {
    // crumple to the cobbles
    camera.position.y += (0.55 - camera.position.y) * Math.min(1, dt * 3);
    camera.rotation.z += (0.55 - camera.rotation.z) * Math.min(1, dt * 3);
    for (const z of zombies) { if (!z.dead) { z.animT += dt * 0.4; } }
  } else {
    // menu / paused attract camera: slow pan across the square
    const targetYaw = Math.sin(elapsed * 0.16) * 0.55;
    player.yaw += (targetYaw - player.yaw) * Math.min(1, dt * 2);
    player.pitch = -0.03 + Math.sin(elapsed * 0.23) * 0.02;
    camera.position.set(world.playerSpawn.x, 1.62 + Math.sin(elapsed * 1.3) * 0.005, world.playerSpawn.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
    bobBlend = 0;
    for (const z of zombies) {
      if (!z.dead) z.animT += dt * 0.7;
    }
    updateFists(dt, 0);
  }

  updateTorches(dt);
  updateParticles(dt);

  // hitmarker + damage flash decay
  if (hitT > 0) { hitT -= dt; hitmarker.style.opacity = String(Math.max(0, hitT / 0.14)); }
  else hitmarker.style.opacity = '0';
  if (damageFlashAmt > 0.01) {
    damageFlashAmt *= Math.exp(-4.5 * dt);
    damageFlash.style.opacity = String(damageFlashAmt * 0.8);
  } else if (damageFlash.style.opacity !== '0') {
    damageFlash.style.opacity = '0';
  }

  dust.rotation.y = elapsed * 0.006;
  drawMinimap();
  renderer.render(scene, camera);
}
animate();

window.__zpfReady = true;
window.__zpf = { scene, camera, player, zombies: () => zombies, damageZombie, tryPunch, resetGame, setMode: (m) => { mode = m; } };
