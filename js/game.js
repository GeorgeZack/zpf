import * as THREE from 'three';
import { buildVillage } from './world.js';
import { batchStaticWorld } from './batch.js';
import { makeZombieMaterials, fistTexture, kickFootTexture, glowMaterial } from './sprites.js';
import { mulberry32 } from './textures.js';
import { Sfx } from './audio.js';
import { colliderLocalPoint, colliderLocalToWorldPoint, colliderLocalToWorldDir, pointInCollider, colliderCirclePush, segmentColliderT } from './collision.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo') || params.has('autostart');
const TEST_MODE = params.get('test') !== null && params.get('test') !== '0';
// Free-fly mode (`?fly=1`, aliases `?flying=1` / `?flight=1`): no gravity or
// collision, WASD flies relative to the view, Space/C rise & descend, and
// holding Shift boosts movement to FLY_SHIFT_SPEED.
const flyParam = params.get('fly') ?? params.get('flying') ?? params.get('flight');
const FLY_MODE = !TEST_MODE && !DEMO && flyParam !== null && flyParam !== '0';
// Debug tools: collision wireframes (B / ?boxes=1) and third-person camera (T / ?tp=1).
let debugBoxes = params.get('boxes') === '1' || params.get('debug') === '1';
let thirdPerson = params.get('tp') === '1' || params.get('thirdperson') === '1';
let thirdPersonDist = 4.8;
// Touch UI mode: coarse-pointer devices (phones/tablets) get the virtual
// joystick + buttons and skip pointer lock entirely; anything that receives
// a touch also switches into it (touchscreen laptops included).
let touchUI = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (touchUI) document.body.classList.add('touch-ui');
function activateTouchUI() {
  if (!touchUI) { touchUI = true; document.body.classList.add('touch-ui'); }
}
document.addEventListener('touchstart', activateTouchUI, { once: true, passive: true });
const rand = mulberry32(4242);

// ---------------------------------------------------------------- renderer
const container = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, touchUI ? 1.25 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;
// Subtle Source-style color correction: muted saturation, slightly firmer contrast.
canvas.style.filter = 'saturate(0.84) contrast(1.015)';

const FOG_COLOR = 0xbdb8aa;
const scene = new THREE.Scene();
scene.background = new THREE.Color(FOG_COLOR);
scene.fog = new THREE.Fog(FOG_COLOR, 16, 112);

const camera = new THREE.PerspectiveCamera(innerWidth < innerHeight ? 84 : 68, innerWidth / innerHeight, 0.05, 340);
const BASE_FOV = () => (camera.aspect < 1 ? 84 : 68);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ---------------------------------------------------------------- lights (overcast late-afternoon mood)
scene.add(new THREE.HemisphereLight(0xa9bccb, 0x62594b, 1.2));
const sun = new THREE.DirectionalLight(0xffd9b0, 2.15);
sun.position.set(-30, 24, -18);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(touchUI ? 1024 : 2048);
sun.shadow.camera.left = -30; sun.shadow.camera.right = 30;
sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 95;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);
const coolFill = new THREE.DirectionalLight(0x93afd0, 0.42);
coolFill.position.set(24, 20, 22);
scene.add(coolFill);

// ---------------------------------------------------------------- world
const world = buildVillage(scene, TEST_MODE ? { mapKey: 'market-town', ignoreDraft: true } : undefined);
// Merge static prefab meshes into spatial chunks for the game runtime (the
// editor keeps loose meshes for picking/selection). Flag cloth pivots remain
// dynamic and are excluded from batching.
const batchInfo = batchStaticWorld(world, scene, { chunk: 96 });
const sfx = new Sfx();

// ---------------------------------------------------------------- distance culling + perf stats
// Three.js frustum-culls every mesh/line/sprite by default. On top of that,
// hide whole prefab instances once their bounding sphere is completely past
// the fog far plane (they are already 100% fog-coloured at that distance).
const instanceCullEntries = world.instances.map((inst) => {
  const g = inst.group;
  g.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(g);
  const sphere = new THREE.Sphere();
  if (box.isEmpty()) {
    sphere.center.set(g.position.x, 1, g.position.z);
    sphere.radius = 1;
  } else {
    box.getBoundingSphere(sphere);
  }
  return { inst, center: sphere.center.clone(), radius: sphere.radius };
});
// Batched chunks are culled by distance just like whole prefab instances.
for (const mesh of batchInfo.chunks) {
  const sphere = mesh.geometry.boundingSphere;
  if (!sphere) continue;
  instanceCullEntries.push({
    inst: { group: mesh },
    center: sphere.center.clone(),
    radius: sphere.radius,
  });
}
let cullTimer = 0;
let visibleInstanceCount = instanceCullEntries.length;
function updateDistanceCulling(dt, force = false) {
  cullTimer -= dt;
  if (!force && cullTimer > 0) return;
  cullTimer = 0.16;
  const cam = camera.position;
  const limit = (scene.fog?.far ?? 120) + 4;
  let visible = 0;
  for (const e of instanceCullEntries) {
    const dx = e.center.x - cam.x, dy = e.center.y - cam.y, dz = e.center.z - cam.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const show = dist <= limit + e.radius;
    if (e.inst.group.visible !== show) e.inst.group.visible = show;
    if (show) visible++;
  }
  visibleInstanceCount = visible;
}

// ---------------------------------------------------------------- sky dome + distant silhouettes
// A gradient overcast-dusk dome, a hazy low sun glow, and a ring of distant
// hills/towers/treeline outside the playable bounds for Source-like depth.
const skyAnchor = new THREE.Group();
skyAnchor.name = 'Sky';
scene.add(skyAnchor);
let skyRadius = 160;
{
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const halfW = (b.maxX - b.minX) / 2, halfD = (b.maxZ - b.minZ) / 2;
  const maxHalf = Math.max(halfW, halfD);
  skyRadius = Math.max(150, maxHalf + 95);
  camera.far = skyRadius + 120;
  camera.updateProjectionMatrix();

  const skyGeo = new THREE.SphereGeometry(skyRadius, 32, 20);
  const pos = skyGeo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const zen = new THREE.Color(0x46566b), mid = new THREE.Color(0x82929e), hor = new THREE.Color(0xd6cbb7);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, pos.getY(i) / skyRadius);
    if (t < 0.42) tmp.copy(hor).lerp(mid, Math.pow(t / 0.42, 0.8));
    else tmp.copy(mid).lerp(zen, (t - 0.42) / 0.58);
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b;
  }
  skyGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false,
  }));
  sky.renderOrder = -10;
  skyAnchor.add(sky);

  // hazy low sun glow, matched to the directional key light direction
  const sunDir = new THREE.Vector3(-30, 24, -18).normalize();
  const sunSpr = new THREE.Sprite(glowMaterial('rgba(255,220,175,0.55)'));
  sunSpr.position.copy(sunDir).multiplyScalar(skyRadius * 0.86);
  sunSpr.scale.set(skyRadius * 0.34, skyRadius * 0.34, 1);
  skyAnchor.add(sunSpr);

  // Distant skyline ring: hill silhouettes, dead treeline spikes, and a couple
  // of far tower silhouettes — flat hazy colors, unaffected by fog.
  const sil = new THREE.Group();
  sil.name = 'DistantSilhouettes';
  sil.position.set(cx, 0, cz);
  scene.add(sil);
  const srand = mulberry32(9173);
  const silR = maxHalf + 30;
  const farMat = new THREE.MeshBasicMaterial({ color: 0xa7ada8, fog: false });
  const nearMat = new THREE.MeshBasicMaterial({ color: 0x979f9c, fog: false });
  const hillCount = 26;
  for (let i = 0; i < hillCount; i++) {
    const a = (i / hillCount) * Math.PI * 2 + (srand() - 0.5) * 0.14;
    const rr = silR + srand() * 26;
    const h = 6 + srand() * 9 + maxHalf * 0.06;
    const rad = Math.max(10, maxHalf * (0.16 + srand() * 0.14));
    const hill = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 6), farMat);
    hill.position.set(Math.cos(a) * rr, h / 2 - 1, Math.sin(a) * rr);
    hill.rotation.y = srand() * 3;
    sil.add(hill);
  }
  // ragged distant treeline / pines around the ring
  for (let i = 0; i < 42; i++) {
    const a = srand() * Math.PI * 2;
    const rr = silR + 2 + srand() * 18;
    const h = 3.5 + srand() * 4.5;
    const tree = new THREE.Mesh(new THREE.ConeGeometry(1.4 + srand() * 1.5, h, 5), nearMat);
    tree.position.set(Math.cos(a) * rr, h / 2 + 1.5, Math.sin(a) * rr);
    sil.add(tree);
  }
  // a pair of distant towers / abbey silhouette on the horizon
  const towerSpots = [[0.55, silR + 10], [3.6, silR + 16]];
  for (const [a, rr] of towerSpots) {
    const tx = Math.cos(a) * rr, tz = Math.sin(a) * rr;
    const bodyH = 14 + srand() * 6;
    const body = new THREE.Mesh(new THREE.BoxGeometry(4.5, bodyH, 4.5), nearMat);
    body.position.set(tx, bodyH / 2, tz); sil.add(body);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.4, 8, 4), nearMat);
    spire.position.set(tx, bodyH + 4, tz); spire.rotation.y = Math.PI / 4; sil.add(spire);
  }
}

// Building roof profiles store local dimensions (ridge along local X, slope
// along local Z) plus an optional quarter-turn ry. These helpers convert
// between world XZ and a profile's local roof space.
function roofLocalPoint(pr, x, z) {
  const ry = pr.ry || 0;
  const dx = x - pr.x, dz = z - pr.z;
  const c = Math.cos(ry), s = Math.sin(ry);
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}
function roofWorldPoint(pr, lx, lz) {
  const ry = pr.ry || 0;
  const c = Math.cos(ry), s = Math.sin(ry);
  return { x: pr.x + lx * c + lz * s, z: pr.z - lx * s + lz * c };
}

// ---------------------------------------------------------------- debug tools
// Collision wireframes: green = rect colliders, magenta = circular colliders,
// gold = walkable roof collision surfaces. Drawn on top (no depth test) so they
// can be inspected from inside/outside geometry.
const debugGroup = new THREE.Group();
debugGroup.name = 'DebugColliders';
debugGroup.visible = debugBoxes;
scene.add(debugGroup);
{
  const mkLineMat = (color, opacity = 0.85) => new THREE.LineBasicMaterial({
    color, transparent: true, opacity, depthTest: false, depthWrite: false,
  });
  const rectMat = mkLineMat(0x00e5a8);
  const circleMat = mkLineMat(0xff5ad0);
  const roofMat = mkLineMat(0xffd24a, 0.75);
  const addEdges = (geo, mat, x, y, z) => {
    const ls = new THREE.LineSegments(new THREE.EdgesGeometry(geo), mat);
    ls.position.set(x, y, z);
    ls.renderOrder = 30;
    debugGroup.add(ls);
  };
  for (const c of world.colliders) {
    const top = Number.isFinite(c.topY) ? c.topY : 8;
    const minY = c.minY || 0;
    const h = Math.max(0.05, top - minY);
    const geo = new THREE.BoxGeometry(c.hw * 2, h, c.hd * 2);
    const ls = new THREE.LineSegments(new THREE.EdgesGeometry(geo), rectMat);
    ls.position.set(c.cx, minY + h / 2, c.cz);
    ls.rotation.y = c.ry || 0;
    ls.renderOrder = 30;
    debugGroup.add(ls);
  }
  for (const c of world.circles) {
    const top = Number.isFinite(c.topY) ? c.topY : 8;
    const ls = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.CylinderGeometry(c.r, c.r, top, 12, 1, false)), circleMat);
    ls.position.set(c.x, top / 2, c.z);
    ls.renderOrder = 30;
    debugGroup.add(ls);
  }
  // Walkable roof slopes + wall tops from building profiles (gold outlines).
  const rp = [];
  for (const pr of world.buildingProfiles) {
    // Roof outlines use the overhanging roof extents, matching the visible roof.
    const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
    const e = pr.wallH, r = pr.wallH + pr.roofH;
    const W = (lx, lz) => roofWorldPoint(pr, lx, lz);
    const c1 = W(-hw, -hd), c2 = W(hw, -hd), c3 = W(hw, hd), c4 = W(-hw, hd);
    const r1 = W(-hw, 0), r2 = W(hw, 0);
    // eaves rectangle
    rp.push(c1.x, e, c1.z, c2.x, e, c2.z, c2.x, e, c2.z, c3.x, e, c3.z);
    rp.push(c3.x, e, c3.z, c4.x, e, c4.z, c4.x, e, c4.z, c1.x, e, c1.z);
    // ridge + slope edges
    rp.push(r1.x, r, r1.z, r2.x, r, r2.z);
    rp.push(c1.x, e, c1.z, r1.x, r, r1.z, r1.x, r, r1.z, c4.x, e, c4.z);
    rp.push(c2.x, e, c2.z, r2.x, r, r2.z, r2.x, r, r2.z, c3.x, e, c3.z);
  }
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3));
  const roofLines = new THREE.LineSegments(roofGeo, roofMat);
  roofLines.renderOrder = 30;
  debugGroup.add(roofLines);
}

// Third-person debug avatar: translucent body + gold facing nose + the
// player's collision cylinder (radius 0.34, height 1.62) as a wireframe.
const playerRig = new THREE.Group();
playerRig.name = 'PlayerDebugAvatar';
playerRig.visible = thirdPerson;
scene.add(playerRig);
{
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3fd6b0, roughness: 0.6, transparent: true, opacity: 0.55, depthWrite: false });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.0, 4, 12), bodyMat);
  body.position.y = 0.92; body.castShadow = true; playerRig.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), bodyMat);
  head.position.y = 1.52; head.castShadow = true; playerRig.add(head);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.36, 8), new THREE.MeshStandardMaterial({ color: 0xffd24a, emissive: 0x554400, roughness: 0.5 }));
  nose.rotation.x = -Math.PI / 2; nose.position.set(0, 1.22, -0.46); playerRig.add(nose);
  const colWire = new THREE.LineSegments(
    new THREE.WireframeGeometry(new THREE.CylinderGeometry(0.34, 0.34, 1.62, 12, 1, false)),
    new THREE.LineBasicMaterial({ color: 0x00e5a8, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }),
  );
  colWire.position.y = 0.81; colWire.renderOrder = 31; playerRig.add(colWire);
}

const _tpTarget = new THREE.Vector3();
function pointBlockedForCamera(x, y, z, pad = 0.18) {
  if (y < 0.22) return true; // below ground
  for (const c of world.colliders) {
    if (pointInCollider(c, x, z, pad)) {
      const top = Number.isFinite(c.topY) ? c.topY : 8;
      const minY = c.minY || 0;
      if (y > minY - pad && y < top + pad) return true;
    }
  }
  for (const c of world.circles) {
    const top = Number.isFinite(c.topY) ? c.topY : 8;
    if (y > -pad && y < top + pad) {
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < (c.r + pad) * (c.r + pad)) return true;
    }
  }
  for (const pr of world.buildingProfiles) {
    const rw = (pr.roofW ?? pr.w) / 2, rd = (pr.roofD ?? pr.d) / 2;
    const { lx, lz } = roofLocalPoint(pr, x, z);
    if (Math.abs(lx) < rw + pad && Math.abs(lz) < rd + pad) {
      const t = Math.max(0, 1 - Math.abs(lz) / rd);
      const roofTop = pr.wallH + pr.roofH * t;
      if (y > pr.wallH - pad && y < roofTop + pad) return true;
    }
  }
  return false;
}

function updateThirdPersonCamera(dt) {
  const f = eyeDir();
  _tpTarget.set(player.pos.x, player.pos.y + 1.5, player.pos.z);
  const ox = -f.x * thirdPersonDist, oy = -f.y * thirdPersonDist, oz = -f.z * thirdPersonDist;
  let t = 1;
  const steps = 18;
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    if (pointBlockedForCamera(_tpTarget.x + ox * k, _tpTarget.y + oy * k, _tpTarget.z + oz * k, 0.18)) {
      t = (i - 1) / steps;
      break;
    }
  }
  t = Math.max(0.06, t * 0.94);
  camera.position.set(_tpTarget.x + ox * t, _tpTarget.y + oy * t, _tpTarget.z + oz * t);
  camera.lookAt(_tpTarget);
  void dt;
}

function updatePlayerRig() {
  const show = thirdPerson || (TEST_MODE && testBaitActive);
  playerRig.visible = show;
  if (!show) return;
  playerRig.position.copy(player.pos);
  playerRig.rotation.y = player.yaw;
}

function setThirdPerson(on) {
  thirdPerson = !!on;
  playerRig.visible = thirdPerson;
  fistL.group.visible = !thirdPerson;
  fistR.group.visible = !thirdPerson;
}

function setCollisionDebug(on) {
  debugBoxes = !!on;
  debugGroup.visible = debugBoxes;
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
    // Hands flipped L<->R: the unmirrored hand art sits on the left, its
    // mirror on the right.
    map: side > 0 ? fistTexL : fistTexR,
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

// Kick viewmodel: a boot/leg sprite that swings up from below the view.
const footGroup = new THREE.Group();
{
  const footMat = new THREE.MeshBasicMaterial({
    map: kickFootTexture(), transparent: true, depthWrite: false, color: 0xcfc0ae, toneMapped: false,
  });
  const footMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.40, 0.50), footMat);
  footMesh.renderOrder = 21;
  footGroup.add(footMesh);
}
footGroup.visible = false;
camera.add(footGroup);

// ---------------------------------------------------------------- DOM refs
const $ = (id) => document.getElementById(id);
const healthFill = $('healthFill'), healthText = $('healthText');
const waveText = $('waveText');
const hitmarker = $('hitmarker'), damageFlash = $('damageFlash');
const overlay = $('overlay'), overlayTitle = $('overlayTitle'), overlayBtn = $('overlayBtn');
const minimapCanvas = $('minimap');
const mctx = minimapCanvas.getContext('2d');
const debugPanel = $('debugPanel'), debugText = $('debugText');
const soundFill = $('soundFill'), soundState = $('soundState');
const interestFill = $('interestFill'), interestState = $('interestState');
const testHud = $('testHud');
function setOverlay(show, controls = false) {
  overlay.style.display = show ? 'flex' : 'none';
  overlay.classList.toggle('show-controls', !!show && !!controls);
  document.body.classList.toggle('overlay-open', !!show);
}

// ---------------------------------------------------------------- ?test=1 observation mode
const TEST_CENTER = { x: (world.bounds.minX + world.bounds.maxX) / 2, z: (world.bounds.minZ + world.bounds.maxZ) / 2 };
const TEST_CAM_HEIGHT = 32;      // 32 m above the map centre (~105 ft)
const TEST_CAM_FOV = 78;
const TEST_CAM_PITCH_MIN = -Math.PI / 2; // straight down
const TEST_CAM_PITCH_MAX = 0.35;         // tilt up toward the horizon to look across the map
const TEST_BAIT_LIFETIME = 90;   // bait disappears after 90 s
let testBaitActive = false;
let testTime = 0;
let testHudTimer = 0;
let testTower = null;            // church tower target { x, z, y, wallH, profile, tower }
// Detached observation camera look angles (normal FPS yaw/pitch controls).
// Starts aimed at the church tower; mouse/touch look turns it freely.
let testCamYaw = 0;
let testCamPitch = TEST_CAM_PITCH_MIN;
let testLookDragging = false;
let testLookLastX = 0, testLookLastY = 0;
function findTestTowerTarget() {
  // The tallest church tower nearest the map centre is the extreme stacking
  // target for ?test=1 (market-town: the church tower at (-7.8, 9.29, -32.5)).
  let best = null, bestD = Infinity;
  for (const pr of world.buildingProfiles) {
    if (!pr.tower || pr.wallH < 7.0) continue;
    const d = Math.hypot(pr.x - TEST_CENTER.x, pr.z - TEST_CENTER.z);
    if (d < bestD) { bestD = d; best = pr; }
  }
  if (best) {
    return { x: best.x, z: best.z, y: best.wallH, wallH: best.wallH, profile: best, tower: true };
  }
  const x = -7.8, z = -32.5;
  const g = groundHeightAt(x, z, 1000);
  const y = Number.isFinite(g) ? g : 9.29;
  return { x, z, y, wallH: y, profile: null, tower: true };
}
function updateTestCameraLook() {
  // Anchor the observation camera directly above the church tower while the
  // tower-extreme test is running (fallback to the map centre if no tower).
  const ax = testTower ? testTower.x : TEST_CENTER.x;
  const az = testTower ? testTower.z : TEST_CENTER.z;
  camera.position.set(ax, TEST_CAM_HEIGHT, az);
  camera.up.set(0, 1, 0);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(testCamPitch, testCamYaw, 0);
  camera.updateMatrixWorld();
}
function applyTestCamera() {
  camera.fov = TEST_CAM_FOV;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  updateTestCameraLook();
}
function applyTestLook(dx, dy, sens = 0.0021) {
  if (!TEST_MODE || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  testCamYaw -= dx * sens;
  // Keep the angle bounded without snapping while spinning around.
  if (testCamYaw > Math.PI) testCamYaw -= Math.PI * 2;
  else if (testCamYaw < -Math.PI) testCamYaw += Math.PI * 2;
  testCamPitch = THREE.MathUtils.clamp(
    testCamPitch - dy * sens,
    TEST_CAM_PITCH_MIN,
    TEST_CAM_PITCH_MAX,
  );
  updateTestCameraLook();
}
function testPhase() {
  if (!TEST_MODE) return 'normal';
  if (testTime >= TEST_BAIT_LIFETIME) return 'observe';
  return 'tower';
}
function testTowerStats() {
  let towerZ = 0, base = 0, baseCount = 0, layers = 0;
  let climbers = 0, ladderHordes = 0, totalClimbs = 0, roofCap = 0;
  const wallH = testTower ? testTower.wallH : 0;
  for (const z of zombies) {
    if (z.dead || z.ladderRole === 'base' || z.ladderRole === 'climb') continue;
    if (testTower && z.y > wallH - 0.55
      && Math.hypot(z.x - testTower.x, z.z - testTower.z) < 8) towerZ++;
  }
  for (const h of hordes) {
    const ly = h.ladder;
    if (!ly) continue;
    ladderHordes++;
    baseCount += ly.baseCount || 0;
    layers = Math.max(layers, ly.layers || 0);
    totalClimbs += ly.totalClimbs || 0;
    roofCap += ly.roofCap || 0;
    for (const slot of ly.baseSlots) if (slot) base++;
    for (const pk of h.packs) {
      for (const z of pk.zombies) {
        if (z && !z.dead && z.ladderRole === 'climb' && z.ladderH === ly) climbers++;
      }
    }
  }
  return { towerZ, base, baseCount, layers, climbers, ladderHordes, totalClimbs, roofCap };
}
function updateTestHud() {
  if (!testHud || !TEST_MODE) return;
  let alive = 0, loners = 0, activePacks = 0, activeHordes = 0, dissipating = 0;
  for (const z of zombies) if (!z.dead) { alive++; if (!z.pack) loners++; }
  for (const pk of packs) if (packAliveCount(pk) > 0) activePacks++;
  for (const h of hordes) {
    if (hordeAliveCount(h) > 0) activeHordes++;
    if (h.dissipating) dissipating++;
  }
  const left = Math.max(0, TEST_BAIT_LIFETIME - testTime);
  const mm = Math.floor(left / 60), ss = String(Math.floor(left % 60)).padStart(2, '0');
  const stateTxt = dissipating ? 'BAIT GONE · horde dissipating' : 'BAIT GONE · observing dispersal';
  const status = testBaitActive ? `BAIT ACTIVE · disappears in ${mm}:${ss}` : stateTxt;
  const st = testTowerStats();
  const ladderTxt = st.ladderHordes
    ? (st.base ? `zombie pyramid ${st.base}/${st.baseCount} piled · ${st.climbers} climbing` : `zombie pyramid forming · 0/${st.baseCount} piled`)
    : 'no pyramid';
  const camHint = touchUI ? 'drag right side to turn' : (locked ? 'mouse look active' : 'click/drag to turn camera');
  testHud.textContent = `TEST MODE · ${status}\n${alive} zombies · ${activeHordes} horde(s) · ${activePacks} pack(s) · ${loners} loner(s)\n${testPhase().toUpperCase()} · ${st.towerZ} on tower · ${ladderTxt}\nTop-down camera · ${camHint} · F1 stats`;
}
function setupTestMode() {
  document.body.classList.add('test-mode');
  setOverlay(false);
  mode = 'playing';
  minimapOn = false;
  testBaitActive = true; testTime = 0; testHudTimer = 0;
  testCamYaw = 0; testCamPitch = TEST_CAM_PITCH_MIN;
  testLookDragging = false;
  testTower = findTestTowerTarget();
  // Start the extreme test with the bait perched on the church tower.
  player.pos.set(testTower.x, testTower.y, testTower.z);
  player.vel.set(0, 0, 0);
  player.yaw = Math.atan2(-(TEST_CENTER.x - testTower.x), -(TEST_CENTER.z - testTower.z));
  player.pitch = 0;
  fistL.group.visible = false; fistR.group.visible = false; footGroup.visible = false;
  removeZombieSprites();
  // A pre-formed natural horde (not a debug horde) so it naturally splits and
  // dissolves after the bait vanishes.
  triggerDebugSwarm(1000, { debug: false, natural: true });
  applyTestCamera();
  updateHUD(true);
  updateTestHud();
}
function updateTestMode(dt) {
  testTime += dt;
  if (testBaitActive) {
    if (testTime >= TEST_BAIT_LIFETIME) {
      testBaitActive = false;
      // Hide bait from surface senses/attacks while keeping its last XZ so
      // hordes search around that spot before giving up.
      player.pos.y = -3;
      for (const pk of packs) { pk.sawPlayer = false; pk.senseTimer = 0; }
      for (const h of hordes) { h.sawPlayer = false; }
    } else if (testTower) {
      // Bait holds its ground on top of the church tower for the whole run.
      player.pos.set(testTower.x, testTower.y, testTower.z);
      player.vel.set(0, 0, 0);
      player.yaw = Math.atan2(-(TEST_CENTER.x - testTower.x), -(TEST_CENTER.z - testTower.z));
    }
  }
  testHudTimer -= dt;
  if (testHudTimer <= 0) { testHudTimer = 0.1; updateTestHud(); }
}

if (touchUI) {
  overlayBtn.textContent = 'Tap to play';
  const ctl = document.querySelector('.panel .controls');
  if (ctl) ctl.innerHTML = '<span><b>Left side</b> move stick (full tilt = sprint)</span><span><b>Right side</b> look</span><span><b>SNEAK</b> quiet</span><span><b>JUMP</b> jump / climb</span><span><b>HOOK</b> grapple</span><span><b>PUNCH</b> punch</span><span><b>Purple</b> grab &amp; use</span>';
}

// ---------------------------------------------------------------- game state
let mode = DEMO ? 'playing' : 'menu'; // menu | playing | paused | dead
// Temporary god mode for tuning/tests: no zombie hits, falls, or knockback.
// Flip to false when real damage is wanted again.
const PLAYER_INVINCIBLE = true;
let locked = false;
let hp = 100, lastHurtT = 99;
let bobPhase = 0, bobBlend = 0, shakeAmt = 0, hitT = 0, damageFlashAmt = 0, landDip = 0;
let stepAlt = false, elapsed = 0;
let minimapOn = true;
// F1 debug overlay (hidden by default; cheap counters only accumulate while on).
let debugInfoOn = false;
let dbgFrames = 0, dbgTime = 0, dbgFps = 0, dbgMs = 0;
// Stealth: hold C/Ctrl (or the SNEAK touch button) to crouch-walk quietly.
const SNEAK_SPEED = 1.55;
const NOISE_GAUGE_RADIUS = 11;
let touchSneak = false;
let moveSneak = false, moveSprint = false;
let crouchBlend = 0;
let soundPulse = 0, soundLevel = 0;
let lastSoundPct = -1, lastSoundTxt = '', lastInterestPct = -1, lastInterestTxt = '';

const player = {
  pos: new THREE.Vector3(world.playerSpawn.x, 0, world.playerSpawn.z), // pos.y = feet height
  vel: new THREE.Vector3(),
  yaw: world.playerSpawn.yaw,
  pitch: -0.02,
};
const keys = new Set();
const mouse = { down: false, right: false };
const sway = { x: 0, y: 0, vx: 0, vy: 0 };
const touch = { joyId: null, lookId: null, lx: 0, ly: 0, x: 0, y: 0, mag: 0, joyCx: 0, joyCy: 0 };

// punch state
let punchSide = 1;
let punchT = 0, punchCooldown = 0, punchHitDone = true, punchDur = 0.24, punchKick = false;
const PUNCH_DUR = 0.24;

// parkour state
let onGround = true, coyoteT = 0, jumpBufT = 0;
let climb = null, climbCooldown = 0;
const parkour = { wishX: 0, wishZ: 0 };
const wallRun = { active: false, nx: 0, nz: 0, cool: 0, dustT: 0, rollTarget: 0 };
let wallRunRoll = 0;
let hang = null, hangCooldownT = 0, hangCooldownRect = null;
let climbArmed = false; // only a jump action arms ledge-grabbing — never plain running/falling
// Traversal routes from the map prefabs (tightropes + swingable flags).
const ropes = world.ropes || [];
const flags = world.flags || [];
let ropeWalk = null;                         // tightrope walking: { rope, s }
let ropeHang = null;                         // slow hang under mid-rope: { rope, s }
let ropeCooldownT = 0, ropeCooldownObj = null;
let flagSwing = null;                        // { flag, anchor, L }
let flagCooldownT = 0, flagCooldownObj = null;
const ROPE_WALK_SPEED = 1.35;                // measured tightrope stroll (m/s)
const ROPE_HANG_SPEED = 0.32;                // very slow hand-over-hand hang drift
const ROPE_WALK_OFFSET = 0.04;               // feet rest on top of the rope
const ROPE_HANG_DROP = 1.55;                 // feet hang below the rope
const ROPE_ENTER_RADIUS = 0.95;              // walk on only near origin/end points
const ROPE_ENTER_VERT = 0.85;
const ROPE_MID_MARGIN = 0.9;                 // mid-span hang excludes rope ends
const ROPE_BODY_RADIUS = 0.48;               // body-vs-rope collision for mid-span catch
const FLAG_CATCH = 1.1;
let grappleKey = false;
const grapple = {
  active: false, held: false, anchor: new THREE.Vector3(), visualPoint: new THREE.Vector3(),
  ropeLen: 0, cool: 0, visualT: 0, visualDur: 0.22,
};
const GRAV = 22, JUMP_VEL = 7.4;
// Flight: comfortable cruise speed and a very fast Shift boost.
const FLY_SPEED = 14;
const FLY_SHIFT_SPEED = 90;
const FLY_START_ALT = 8;
const FLY_MIN_Y = -12, FLY_MAX_Y = 160, FLY_BOUNDS_PAD = 24;
let flyLookDragging = false, flyLookLastX = 0, flyLookLastY = 0;
const FALL_SAFE_SPEED = 11.0;      // impact speed below this (~2.75m drop) is safe
const FALL_DAMAGE_PER_SPEED = 4.5; // HP per m/s above the safe landing speed

// ---------------------------------------------------------------- collision helpers
const { colliders, circles, bounds } = world;

// Static spatial hash for colliders/circles/roof profiles. Rebuilt lazily once
// after the map is built; queries only touch nearby cells instead of scanning
// the whole town for every zombie (critical with 1000+ zombies).
const NAV_CELL = 4.0;
const NAV_PAD = 0.72; // >= largest moving radius (zombie 0.60) + margin
let navGrid = null;
function ensureNavGrid() {
  if (navGrid) return navGrid;
  const cell = NAV_CELL;
  const minX = bounds.minX, minZ = bounds.minZ;
  const cols = Math.max(1, Math.ceil((bounds.maxX - minX) / cell));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - minZ) / cell));
  const rectCells = new Array(cols * rows);
  const circleCells = new Array(cols * rows);
  const profileCells = new Array(cols * rows);
  const insert = (cells, x0, x1, z0, z1, item) => {
    let ix0 = Math.floor((x0 - minX) / cell), ix1 = Math.floor((x1 - minX) / cell);
    let iz0 = Math.floor((z0 - minZ) / cell), iz1 = Math.floor((z1 - minZ) / cell);
    if (ix1 < 0 || iz1 < 0 || ix0 >= cols || iz0 >= rows) return;
    if (ix0 < 0) ix0 = 0; if (iz0 < 0) iz0 = 0;
    if (ix1 >= cols) ix1 = cols - 1; if (iz1 >= rows) iz1 = rows - 1;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const idx = iz * cols + ix;
        (cells[idx] || (cells[idx] = [])).push(item);
      }
    }
  };
  for (const c of colliders) {
    insert(rectCells, c.minX - NAV_PAD, c.maxX + NAV_PAD, c.minZ - NAV_PAD, c.maxZ + NAV_PAD, c);
  }
  for (const c of circles) {
    insert(circleCells, c.x - c.r - NAV_PAD, c.x + c.r + NAV_PAD, c.z - c.r - NAV_PAD, c.z + c.r + NAV_PAD, c);
  }
  for (const pr of world.buildingProfiles) {
    const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
    const ry = pr.ry || 0;
    const co = Math.cos(ry), si = Math.sin(ry);
    const ex = Math.abs(co) * hw + Math.abs(si) * hd;
    const ez = Math.abs(si) * hw + Math.abs(co) * hd;
    insert(profileCells, pr.x - ex, pr.x + ex, pr.z - ez, pr.z + ez, pr);
  }
  navGrid = { cell, cols, rows, minX, minZ, rectCells, circleCells, profileCells };
  return navGrid;
}
function navCellIndex(g, x, z) {
  const ix = Math.floor((x - g.minX) / g.cell);
  const iz = Math.floor((z - g.minZ) / g.cell);
  if (ix < 0 || iz < 0 || ix >= g.cols || iz >= g.rows) return -1;
  return iz * g.cols + ix;
}

function collideMove(pos, radius, dx, dz, feetY = null, stepUp = 0.55) {
  if (dx === 0 && dz === 0) return;
  pos.x += dx; pos.z += dz;
  const g = ensureNavGrid();
  for (let pass = 0; pass < 2; pass++) {
    const ci = navCellIndex(g, pos.x, pos.z);
    const rects = ci >= 0 ? g.rectCells[ci] : colliders;
    if (rects) {
      for (const c of rects) {
        if (feetY !== null) {
          // Vertical-aware zombie collision: can climb shallow steps/floors,
          // vault low props (stepUp), passes under overhead ceilings/lintels,
          // and ignores geometry entirely below or above its current level.
          const cmin = c.minY ?? 0;
          const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
          if (feetY + 1.62 <= cmin + 0.02) continue;
          if (feetY + stepUp >= ctop) continue;
        } else if ((c.minY || 0) > 1.5) continue;
        if (pos.x < c.minX - radius || pos.x > c.maxX + radius || pos.z < c.minZ - radius || pos.z > c.maxZ + radius) continue;
        const push = colliderCirclePush(c, pos.x, pos.z, radius);
        if (push) { pos.x += push.nx * push.pen; pos.z += push.nz * push.pen; }
      }
    }
  }
  const ci2 = navCellIndex(g, pos.x, pos.z);
  const circs = ci2 >= 0 ? g.circleCells[ci2] : circles;
  if (circs) {
    for (const c of circs) {
      if (feetY !== null && Number.isFinite(c.topY) && c.topY <= feetY + stepUp) continue;
      const ddx = pos.x - c.x, ddz = pos.z - c.z;
      const rr = radius + c.r;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 < rr * rr && d2 > 1e-6) {
        const d = Math.sqrt(d2), push = (rr - d) / d;
        pos.x += ddx * push; pos.z += ddz * push;
      }
    }
  }
  pos.x = Math.max(bounds.minX, Math.min(bounds.maxX, pos.x));
  pos.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, pos.z));
}

// Walkable height at a point: roof slopes (ridge along X), wall tops, fences,
// crates, stall awnings, well rim — whatever you can land on.
function groundHeightAt(x, z, feetY = Infinity) {
  let g = 0;
  if (world.terrainHeightAt) {
    const th = world.terrainHeightAt(x, z);
    g = th === null ? -Infinity : th;
  }
  const consider = (h) => { if (h <= feetY + 0.6 && h > g) g = h; };
  // Walkable roof slopes cover the full roof footprint including the overhang;
  // only surfaces at/below your feet (+ a small step) count, so the eave
  // overhead never snaps a grounded player up onto the roof.
  const nav = ensureNavGrid();
  const ci = navCellIndex(nav, x, z);
  const profiles = ci >= 0 ? nav.profileCells[ci] : world.buildingProfiles;
  if (profiles) {
    for (const pr of profiles) {
      const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
      const { lx, lz } = roofLocalPoint(pr, x, z);
      if (Math.abs(lx) < hw && Math.abs(lz) < hd) {
        const t = Math.max(0, 1 - Math.abs(lz) / hd);
        const roofY = pr.wallH + pr.roofH * t;
        // A hollow building's roof is a ceiling from inside: never consider it
        // as a floor to snap up onto unless the player is already on/above it.
        if (pr.hollow && Math.abs(lx) < pr.w / 2 && Math.abs(lz) < pr.d / 2 && feetY < roofY - 0.25) continue;
        consider(roofY);
      }
    }
  }
  const rects = ci >= 0 ? nav.rectCells[ci] : colliders;
  if (rects) {
    for (const c of rects) {
      if (Number.isFinite(c.topY) && pointInCollider(c, x, z)) consider(c.topY);
    }
  }
  const circs = ci >= 0 ? nav.circleCells[ci] : circles;
  if (circs) {
    for (const c of circs) {
      if (Number.isFinite(c.topY)) {
        const dx = x - c.x, dz = z - c.z;
        if (dx * dx + dz * dz < c.r * c.r) consider(c.topY);
      }
    }
  }
  return g;
}

// Overhead clearance: hollow roofs and overhead colliders (tunnel ceilings,
// lintels, loft floors) block upward motion instead of letting a jump snap
// through to the roof/top surface above.
function ceilingHeightAt(x, z, feetY) {
  let ceil = Infinity;
  for (const pr of world.buildingProfiles) {
    if (!pr.hollow) continue;
    const hw = pr.w / 2 - 0.18, hd = pr.d / 2 - 0.18;
    const { lx, lz } = roofLocalPoint(pr, x, z);
    if (Math.abs(lx) > hw || Math.abs(lz) > hd) continue;
    const rhd = (pr.roofD ?? pr.d) / 2;
    const t = Math.max(0, 1 - Math.abs(lz) / rhd);
    const under = pr.wallH + pr.roofH * t - 0.14;
    if (under > feetY + 0.15 && under < ceil) ceil = under;
  }
  for (const c of colliders) {
    // Compare relative to the player's feet, not world y > 0: tunnel ceilings
    // and support beams sit at negative world heights and were being ignored.
    const cmin = c.minY ?? 0;
    if (!Number.isFinite(cmin)) continue;
    if (cmin > feetY + 0.05 && cmin < ceil && pointInCollider(c, x, z)) ceil = cmin;
  }
  return ceil;
}

// True when a climb target's top surface is buried inside another solid
// collider (e.g. a tunnel support beam whose top pokes into the ceiling slab).
// Such an edge has no exposed landing surface and must never be grabbable.
function topSurfaceEmbedded(x, z, topY) {
  for (const o of colliders) {
    if (!Number.isFinite(o.topY)) continue;
    const omin = o.minY ?? 0;
    if (topY > omin + 0.03 && topY < o.topY - 0.03 && pointInCollider(o, x, z)) return true;
  }
  for (const o of circles) {
    if (!Number.isFinite(o.topY) || topY > o.topY - 0.03) continue;
    const dx = x - o.x, dz = z - o.z;
    if (dx * dx + dz * dz < o.r * o.r) return true;
  }
  return false;
}

// Cushioning factor of the surface at (x,z) whose top matches targetY:
// 1 = hard, lower = softer (canvas/straw). Still leaves damage > 0.
function surfaceSoftnessAt(x, z, targetY) {
  let soft = 1;
  for (const c of colliders) {
    if (!c.soft || !Number.isFinite(c.topY) || Math.abs(c.topY - targetY) > 0.12) continue;
    if (pointInCollider(c, x, z)) soft = Math.min(soft, c.soft);
  }
  for (const c of circles) {
    if (!c.soft || !Number.isFinite(c.topY) || Math.abs(c.topY - targetY) > 0.12) continue;
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz <= c.r * c.r) soft = Math.min(soft, c.soft);
  }
  return soft;
}

// Climb targets: any tall enough collider — boxes (buildings, walls, poles)
// and circles (market stalls, lamp posts). Hang + shimmy works around both.
const climbTargets = [
  ...colliders.filter(c => Number.isFinite(c.topY) && c.topY >= 1.6)
    .map(c => ({ kind: 'rect', topY: c.topY, minY: c.minY || 0, cx: c.cx, cz: c.cz, hw: c.hw, hd: c.hd, cos: c.cos, sin: c.sin, ry: c.ry })),
  ...circles.filter(c => Number.isFinite(c.topY) && c.topY >= 1.6)
    .map(c => ({ kind: 'circle', topY: c.topY, cx: c.x, cz: c.z, r: c.r })),
  // Overhanging roof EAVE lips (the two sloping-roof edges, local +/-Z faces).
  // Gable ends (local +/-X) are sheer sides and deliberately get no lip target.
  ...world.buildingProfiles.flatMap(pr => {
    const rw = pr.roofW ?? pr.w, rd = pr.roofD ?? pr.d;
    if (rd <= (pr.d ?? rd) + 0.05) return [];
    const ry = pr.ry || 0;
    const c = Math.cos(ry), s = Math.sin(ry);
    // local +X maps to world (c, -s); local +Z maps to world (s, c)
    return [1, -1].map(sign => {
      const start = roofWorldPoint(pr, -rw / 2, sign * rd / 2);
      return {
        kind: 'eave', topY: pr.wallH,
        ox: start.x, oz: start.z,
        tx: c, tz: -s,
        nx: sign * s, nz: sign * c,
        width: rw,
      };
    });
  }),
];

// Player horizontal move with vertical awareness: obstacles block you only if
// their top is above a step-up allowance; stepping onto crates/fences and
// walking up roof slopes just works, walls and houses still stop you cold.
function collideMove3(pos, radius, dx, dz) {
  const feet = pos.y;
  const stepUp = 0.55;
  const g = ensureNavGrid();
  const step = (mx, mz) => {
    if (mx === 0 && mz === 0) return;
    pos.x += mx; pos.z += mz;
    const candG = groundHeightAt(pos.x, pos.z, feet);
    for (let pass = 0; pass < 2; pass++) {
      const ci = navCellIndex(g, pos.x, pos.z);
      const rects = ci >= 0 ? g.rectCells[ci] : colliders;
      if (!rects) continue;
      for (const c of rects) {
        if (pos.x < c.minX - radius || pos.x > c.maxX + radius || pos.z < c.minZ - radius || pos.z > c.maxZ + radius) continue;
        if (feet + 1.62 <= (c.minY || 0)) continue;
        const barrier = Math.max(Number.isFinite(c.topY) ? c.topY : Infinity, candG);
        if (feet + stepUp >= barrier) continue;
        const push = colliderCirclePush(c, pos.x, pos.z, radius);
        if (push) { pos.x += push.nx * push.pen; pos.z += push.nz * push.pen; }
      }
    }
    const ci2 = navCellIndex(g, pos.x, pos.z);
    const circs = ci2 >= 0 ? g.circleCells[ci2] : circles;
    if (circs) {
      for (const c of circs) {
        const ddx = pos.x - c.x, ddz = pos.z - c.z;
        const rr = radius + c.r;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < rr * rr && d2 > 1e-6) {
          const barrier = Number.isFinite(c.topY) ? c.topY : Infinity;
          if (feet + stepUp < barrier) {
            const d = Math.sqrt(d2), push = (rr - d) / d;
            pos.x += ddx * push; pos.z += ddz * push;
          }
        }
      }
    }
    pos.x = Math.max(bounds.minX, Math.min(bounds.maxX, pos.x));
    pos.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, pos.z));
  };
  step(dx, 0);
  step(0, dz);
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
  const g = ensureNavGrid();
  const ix0 = Math.max(0, Math.floor((Math.min(x1, x2) - g.minX) / g.cell));
  const ix1 = Math.min(g.cols - 1, Math.floor((Math.max(x1, x2) - g.minX) / g.cell));
  const iz0 = Math.max(0, Math.floor((Math.min(z1, z2) - g.minZ) / g.cell));
  const iz1 = Math.min(g.rows - 1, Math.floor((Math.max(z1, z2) - g.minZ) / g.cell));
  if (ix0 > ix1 || iz0 > iz1) return true;
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const rects = g.rectCells[iz * g.cols + ix];
      if (!rects) continue;
      for (const c of rects) {
        if ((c.minY || 0) >= 2) continue; // overhead lintels don't block sight at eye level
        if (segmentColliderT(x1, z1, x2, z2, c) !== null) return false;
      }
    }
  }
  return true;
}

function rayWallDist(x, z, dirX, dirZ, maxDist) {
  const x2 = x + dirX * maxDist, z2 = z + dirZ * maxDist;
  const g = ensureNavGrid();
  const ix0 = Math.max(0, Math.floor((Math.min(x, x2) - g.minX) / g.cell));
  const ix1 = Math.min(g.cols - 1, Math.floor((Math.max(x, x2) - g.minX) / g.cell));
  const iz0 = Math.max(0, Math.floor((Math.min(z, z2) - g.minZ) / g.cell));
  const iz1 = Math.min(g.rows - 1, Math.floor((Math.max(z, z2) - g.minZ) / g.cell));
  let best = null;
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const rects = g.rectCells[iz * g.cols + ix];
      if (!rects) continue;
      for (const c of rects) {
        if ((c.minY || 0) >= 2) continue;
        const t = segmentColliderT(x, z, x2, z2, c);
        if (t !== null && (best === null || t < best)) best = t;
      }
    }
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

// ---------------------------------------------------------------- grapple + climb + wall-run
const solids3d = world.solids3d || [];
const _eye = new THREE.Vector3(), _dir = new THREE.Vector3(), _body = new THREE.Vector3();
const _to = new THREE.Vector3(), _hv = new THREE.Vector3(), _upv = new THREE.Vector3(0, 1, 0), _corr = new THREE.Vector3();
const _anchor = new THREE.Vector3(), _clothPos = new THREE.Vector3(), _rvec = new THREE.Vector3();

function eyeDir() {
  const cp = Math.cos(player.pitch);
  return _dir.set(-Math.sin(player.yaw) * cp, Math.sin(player.pitch), -Math.cos(player.yaw) * cp).normalize();
}

function rayAABB3(o, d, b, maxT) {
  let t0 = 0, t1 = maxT;
  const axes = ['x', 'y', 'z'];
  for (const ax of axes) {
    const lo = b['min' + ax.toUpperCase()], hi = b['max' + ax.toUpperCase()];
    if (Math.abs(d[ax]) < 1e-9) { if (o[ax] < lo || o[ax] > hi) return null; }
    else {
      let ta = (lo - o[ax]) / d[ax], tb = (hi - o[ax]) / d[ax];
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) return null;
    }
  }
  return t0;
}

function raySolid3(o, d, b, maxT) {
  if (!b.obb) return rayAABB3(o, d, b, maxT);
  const cos = b.cos ?? 1, sin = b.sin ?? 0;
  const px = o.x - b.cx, pz = o.z - b.cz;
  const lo = { x: px * cos - pz * sin, y: o.y, z: px * sin + pz * cos };
  const ld = { x: d.x * cos - d.z * sin, y: d.y, z: d.x * sin + d.z * cos };
  return rayAABB3(lo, ld, { minX: -b.hw, maxX: b.hw, minY: b.minY, maxY: b.maxY, minZ: -b.hd, maxZ: b.hd }, maxT);
}

function tryFireGrapple() {
  if (FLY_MODE || mode !== 'playing' || DEMO || grapple.active || grapple.cool > 0 || climb || hang) return;
  const o = _eye.set(player.pos.x, player.pos.y + 1.62, player.pos.z);
  const d = eyeDir();
  let bestT = 36, hit = false;
  for (const b of solids3d) {
    const t = raySolid3(o, d, b, 36);
    if (t !== null && t < bestT) { bestT = t; hit = true; }
  }
  grapple.held = true;
  sfx.grappleFire();
  if (hit) {
    grapple.anchor.copy(o).addScaledVector(d, bestT);
    grapple.ropeLen = THREE.MathUtils.clamp(bestT, 2.3, 32);
    grapple.active = true;
    grapple.visualT = 0;
    sfx.grappleHit();
    burst(grapple.anchor.x, grapple.anchor.y, grapple.anchor.z, 8, [0xffc46b, 0x9a8a72], 1.4, 0.35, 4, 0.8);
  } else {
    // whiffed into the sky — brief retract animation, no anchor
    grapple.visualPoint.copy(o).addScaledVector(d, 14);
    grapple.anchor.copy(grapple.visualPoint);
    grapple.active = false;
    grapple.visualT = grapple.visualDur = 0.22;
  }
}

function releaseGrapple(withVisual = true) {
  if (grapple.active && withVisual) {
    grapple.visualPoint.copy(grapple.anchor);
    grapple.visualT = grapple.visualDur = 0.16;
  }
  grapple.active = false;
  grapple.held = false;
  grapple.cool = 0.18;
}

function applyGrappleConstraint() {
  if (onGround) return; // grounded: the rope tugs but never teleports you
  _body.set(player.pos.x, player.pos.y + 1.3, player.pos.z);
  _to.copy(_body).sub(grapple.anchor);
  const d = _to.length();
  if (d <= grapple.ropeLen || d < 1e-4) return;
  _to.divideScalar(d);
  // Cap the positional correction per frame so no lag spike can yank you
  // across the map toward the anchor ("transported to the end of the wall").
  _corr.set(
    (grapple.anchor.x + _to.x * grapple.ropeLen) - _body.x,
    (grapple.anchor.y + _to.y * grapple.ropeLen) - _body.y,
    (grapple.anchor.z + _to.z * grapple.ropeLen) - _body.z,
  );
  const cl = _corr.length();
  if (cl > 0.4) _corr.multiplyScalar(0.4 / cl);
  player.pos.x += _corr.x; player.pos.y += _corr.y; player.pos.z += _corr.z;
  const vr = player.vel.x * _to.x + player.vel.y * _to.y + player.vel.z * _to.z;
  if (vr > 0) { player.vel.x -= vr * _to.x; player.vel.y -= vr * _to.y; player.vel.z -= vr * _to.z; }
}

// rope + grapple head visuals
const grappleGroup = new THREE.Group();
grappleGroup.visible = false;
scene.add(grappleGroup);
const ropeMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(0.018, 0.018, 1, 6).translate(0, 0.5, 0),
  new THREE.MeshStandardMaterial({ color: 0xb09a72, roughness: 0.9 }),
);
const ropeHead = new THREE.Mesh(
  new THREE.ConeGeometry(0.07, 0.24, 8),
  new THREE.MeshStandardMaterial({ color: 0x8f8f98, metalness: 0.7, roughness: 0.35 }),
);
ropeMesh.castShadow = false; ropeHead.castShadow = false;
grappleGroup.add(ropeMesh, ropeHead);

function updateGrappleVisual(dt) {
  if (grapple.visualT > 0) grapple.visualT -= dt;
  const show = grapple.active || grapple.visualT > 0;
  grappleGroup.visible = show;
  if (!show) return;
  camera.updateMatrixWorld();
  _hv.set(0.26, -0.2, -0.55);
  camera.localToWorld(_hv);
  let tx, ty, tz;
  if (grapple.active) { tx = grapple.anchor.x; ty = grapple.anchor.y; tz = grapple.anchor.z; }
  else {
    const k = Math.max(0, grapple.visualT / grapple.visualDur);
    tx = _hv.x + (grapple.visualPoint.x - _hv.x) * k;
    ty = _hv.y + (grapple.visualPoint.y - _hv.y) * k;
    tz = _hv.z + (grapple.visualPoint.z - _hv.z) * k;
  }
  _to.set(tx - _hv.x, ty - _hv.y, tz - _hv.z);
  const len = _to.length() || 0.001;
  _to.divideScalar(len);
  ropeMesh.position.copy(_hv);
  ropeMesh.scale.set(1, len, 1);
  ropeMesh.quaternion.setFromUnitVectors(_upv, _to);
  ropeHead.position.set(tx, ty, tz);
  ropeHead.quaternion.setFromUnitVectors(_upv, _to);
}

// Ledge mantle: airborne near a wall top, pressing toward it (or reeled in by
// the grapple) -> scramble up onto the roof/wall.
// Perimeter parameterization so you can hang and shimmy around corners.
function perimeterPoint(rect, s) {
  if (rect.kind === 'eave') {
    const ux = THREE.MathUtils.clamp(s, 0, rect.width);
    return {
      x: rect.ox + rect.tx * ux, z: rect.oz + rect.tz * ux,
      nx: rect.nx, nz: rect.nz, tx: rect.tx, tz: rect.tz,
    };
  }
  if (rect.kind === 'circle') {
    const r = rect.r, P = 2 * Math.PI * r;
    const theta = ((s % P) + P) % P / r;
    const c = Math.cos(theta), sn = Math.sin(theta);
    return { x: rect.cx + c * r, z: rect.cz + sn * r, nx: c, nz: sn, tx: -sn, tz: c };
  }
  const W = rect.hw * 2, D = rect.hd * 2, P = 2 * (W + D);
  let u = ((s % P) + P) % P;
  let lx, lz, nlx, nlz, tlx, tlz;
  if (u < W) { lx = -rect.hw + u; lz = -rect.hd; nlx = 0; nlz = -1; tlx = 1; tlz = 0; }
  else {
    u -= W;
    if (u < D) { lx = rect.hw; lz = -rect.hd + u; nlx = 1; nlz = 0; tlx = 0; tlz = 1; }
    else {
      u -= D;
      if (u < W) { lx = rect.hw - u; lz = rect.hd; nlx = 0; nlz = 1; tlx = -1; tlz = 0; }
      else { u -= W; lx = -rect.hw; lz = rect.hd - u; nlx = -1; nlz = 0; tlx = 0; tlz = -1; }
    }
  }
  const wp = colliderLocalToWorldPoint(rect, lx, lz);
  const wn = colliderLocalToWorldDir(rect, nlx, nlz);
  const wt = colliderLocalToWorldDir(rect, tlx, tlz);
  return { x: wp.x, z: wp.z, nx: wn.x, nz: wn.z, tx: wt.x, tz: wt.z };
}
function perimeterS(rect, px, pz) {
  if (rect.kind === 'eave') {
    return THREE.MathUtils.clamp((px - rect.ox) * rect.tx + (pz - rect.oz) * rect.tz, 0, rect.width);
  }
  if (rect.kind === 'circle') {
    let theta = Math.atan2(pz - rect.cz, px - rect.cx);
    if (theta < 0) theta += Math.PI * 2;
    return theta * rect.r;
  }
  const { lx, lz } = colliderLocalPoint(rect, px, pz);
  const W = rect.hw * 2, D = rect.hd * 2;
  const cands = [
    { s: lx + rect.hw, d: Math.abs(lz + rect.hd) },
    { s: W + (lz + rect.hd), d: Math.abs(lx - rect.hw) },
    { s: W + D + (rect.hw - lx), d: Math.abs(lz - rect.hd) },
    { s: 2 * W + D + (rect.hd - lz), d: Math.abs(lx + rect.hw) },
  ];
  cands.sort((a, b) => a.d - b.d);
  return cands[0].s;
}

// Grab a ledge: airborne near a wall top, moving/pressing toward it (or
// reeled in by the grapple). You hang there — methodical, not a teleport up.
function tryGrabLedge() {
  if (!climbArmed || hang || climb || climbCooldown > 0 || hangCooldownT > 0) return false;
  // No ledge grabs while there's a ceiling overhead (inside a tunnel, hollow
  // building, or under a lintel/loft). Otherwise jumping next to an interior
  // wall grabbed a climb target and mantled straight through the roof/out
  // onto a rooftop ledge above ground.
  if (Number.isFinite(ceilingHeightAt(player.pos.x, player.pos.z, player.pos.y))) return false;
  let best = null;
  for (const c of climbTargets) {
    // Cooldowns are time-based (climbCooldown / hangCooldownT checked above).
    // Never permanently blacklist the last target — walls/poles must stay
    // climbable on later attempts after dropping or falling.
    let bx, bz, dist, ix, iz;
    if (c.kind === 'eave') {
      // Grab the overhanging eave lip from below/outside when it's within reach.
      const u = THREE.MathUtils.clamp(
        (player.pos.x - c.ox) * c.tx + (player.pos.z - c.oz) * c.tz, 0, c.width);
      bx = c.ox + c.tx * u; bz = c.oz + c.tz * u;
      const dx = player.pos.x - bx, dz = player.pos.z - bz;
      dist = Math.hypot(dx, dz);
      if (dist > (touchUI ? 0.9 : 0.68)) continue;
      const outward = dx * c.nx + dz * c.nz;
      if (outward < -0.45) continue;               // don't grab from deep under/inside the roof
      if (player.pos.y > c.topY - 0.2) continue;   // not from on top of the roof / at lip height
      ix = -c.nx; iz = -c.nz; // inward toward the roof
    } else if (c.kind === 'circle') {
      const ddx = player.pos.x - c.cx, ddz = player.pos.z - c.cz;
      const dc = Math.hypot(ddx, ddz);
      if (dc < 0.01 || dc <= c.r) continue; // must approach a circle target from outside
      const ux = ddx / dc, uz = ddz / dc;
      bx = c.cx + ux * c.r; bz = c.cz + uz * c.r;
      dist = dc - c.r;
      if (dist > (touchUI ? 0.85 : 0.62)) continue;
      ix = -ux; iz = -uz; // toward the surface
    } else {
      const loc = colliderLocalPoint(c, player.pos.x, player.pos.z);
      const clx = THREE.MathUtils.clamp(loc.lx, -c.hw, c.hw);
      const clz = THREE.MathUtils.clamp(loc.lz, -c.hd, c.hd);
      const dlx = loc.lx - clx, dlz = loc.lz - clz;
      dist = Math.hypot(dlx, dlz);
      if (dist < 0.05 || dist > (touchUI ? 0.85 : 0.62)) continue;
      const wp = colliderLocalToWorldPoint(c, clx, clz);
      bx = wp.x; bz = wp.z;
      const wd = colliderLocalToWorldDir(c, -dlx / dist, -dlz / dist);
      ix = wd.x; iz = wd.z;
    }
    if (player.pos.y > c.topY + 0.35) continue;
    // Never grab a top edge that is embedded in another solid volume — there
    // is nowhere to land and it would teleport onto/through the blocker.
    if (topSurfaceEmbedded(bx, bz, c.topY)) continue;
    // Elevated colliders (gate lintel, rooftop poles): only grabbable once
    // you're actually up at their level — no grabbing an overhead beam from below.
    if (c.kind === 'rect' && c.minY > 0.5 && player.pos.y < c.minY - 0.5) continue;
    const wishIn = parkour.wishX * ix + parkour.wishZ * iz;
    const velToward = player.vel.x * ix + player.vel.z * iz;
    // Only after a jump, and only when heading into the surface — so sprinting
    // past a corner never snags you onto the holds.
    if (wishIn < 0.25 && velToward < 1.2) continue;
    if (player.vel.y > 4.5) continue;
    if (!best || dist < best.dist) best = { c, bx, bz, dist, ix, iz, wishIn };
  }
  if (!best) return false;
  const s0 = perimeterS(best.c, best.bx, best.bz);
  const P = perimeterPoint(best.c, s0);
  if (Math.hypot(P.x - player.pos.x, P.z - player.pos.z) > 1.2) return false; // paranoia: never teleport to a ledge
  hang = {
    rect: best.c, s: s0,
    feetY: THREE.MathUtils.clamp(player.pos.y, 0.25, best.c.topY - 0.95),
    shim: 0, age: 0, scrapeT: 0, prevInward: Math.max(0, best.wishIn),
  };
  player.pos.set(P.x + P.nx * 0.34, hang.feetY, P.z + P.nz * 0.34);
  player.vel.set(0, 0, 0);
  climbArmed = false;
  wallRun.active = false;
  if (grapple.active) releaseGrapple(false);
  sfx.mantle();
  burst(P.x, best.c.topY - 0.15, P.z, 4, [0x9a8a72], 0.8, 0.3, 3, 0.4);
  return true;
}

function startClimbFromHang(P) {
  climbArmed = false;
  hangCooldownRect = hang.rect; hangCooldownT = 0.35; // don't instantly re-grab after mantling
  // Land on top of the target: step inward, but for narrow targets (poles)
  // clamp to their footprint instead of stepping clear across to the far side.
  const tgt = hang.rect;
  let tx = P.x - P.nx * 0.55, tz = P.z - P.nz * 0.55;
  if (tgt.kind === 'circle') { tx = tgt.cx; tz = tgt.cz; }
  else if (tgt.kind === 'eave') {
    // Mantle inward from the overhang lip onto the roof slope.
    const u = THREE.MathUtils.clamp(
      (P.x - tgt.ox) * tgt.tx + (P.z - tgt.oz) * tgt.tz, 0.05, tgt.width - 0.05);
    tx = tgt.ox + tgt.tx * u - tgt.nx * 0.55;
    tz = tgt.oz + tgt.tz * u - tgt.nz * 0.55;
  } else {
    const loc = colliderLocalPoint(tgt, tx, tz);
    const limX = Math.max(0.02, tgt.hw - 0.05), limZ = Math.max(0.02, tgt.hd - 0.05);
    const clx = THREE.MathUtils.clamp(loc.lx, -limX, limX);
    const clz = THREE.MathUtils.clamp(loc.lz, -limZ, limZ);
    const wp = colliderLocalToWorldPoint(tgt, clx, clz);
    tx = wp.x; tz = wp.z;
  }
  climb = {
    t: 0, dur: 0.55,
    fx: player.pos.x, fz: player.pos.z, fy: player.pos.y,
    tx, tz, ty: groundHeightAt(tx, tz),
  };
  hang = null;
  player.vel.set(0, 0, 0);
  sfx.mantle();
}

function dropFromHang(P) {
  climbArmed = false;
  player.vel.set(P.nx * 1.4 + P.tx * hang.shim * 1.2, 0, P.nz * 1.4 + P.tz * hang.shim * 1.2);
  hangCooldownRect = hang.rect; hangCooldownT = 0.45;
  hang = null;
  onGround = false;
}

function leapFromHang(P) {
  climbArmed = true; // the leap is a jump action — it can catch the next ledge
  const f = fwdVec(player.yaw);
  player.vel.set(
    f.x * 3.0 + P.nx * 0.9 + P.tx * hang.shim * 2.0,
    6.8,
    f.z * 3.0 + P.nz * 0.9 + P.tz * hang.shim * 2.0,
  );
  hangCooldownRect = hang.rect; hangCooldownT = 0.25;
  hang = null;
  onGround = false;
  sfx.jump();
  burst(P.x, player.pos.y + 1.2, P.z, 5, [0x9a8a72], 0.9, 0.35, 3, 0.5);
}

// Hanging on a ledge: shimmy sideways, push in (fresh press, or held a
// moment) to climb up, push away to drop, Space to leap to the next ledge.
function updateHang(dt) {
  jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; hangCooldownT -= dt;
  hang.age += dt;
  const { wx, wz } = readWish();
  let P = perimeterPoint(hang.rect, hang.s);
  const move = wx * P.tx + wz * P.tz;
  const inward = -(wx * P.nx + wz * P.nz);
  hang.s += move * 1.15 * dt;
  if (hang.rect.kind === 'eave') hang.s = THREE.MathUtils.clamp(hang.s, 0, hang.rect.width);
  hang.shim = move;
  P = perimeterPoint(hang.rect, hang.s);
  player.pos.set(P.x + P.nx * 0.34, hang.feetY, P.z + P.nz * 0.34);
  player.vel.set(0, 0, 0);
  if (Math.abs(move) > 0.2) {
    hang.scrapeT -= dt;
    if (hang.scrapeT <= 0) { hang.scrapeT = 0.22; sfx.wallScrape(); }
  }
  if (jumpBufT > 0) { leapFromHang(P); jumpBufT = 0; return; }
  if (inward < -0.55) { dropFromHang(P); return; }
  const atTop = hang.feetY >= hang.rect.topY - 1.55;
  const climbFace = () => {
    if (atTop) { startClimbFromHang(P); return true; }
    hang.feetY = Math.min(hang.rect.topY - 1.55, hang.feetY + 1.15 * dt);
    player.pos.y = hang.feetY;
    return false;
  };
  if (touchUI) {
    // Mobile: shimmy with a sideways stick; anything else (neutral or
    // pushing in) climbs the holds. Stick down (above) drops.
    if (Math.abs(move) <= 0.3) climbFace();
  } else if (inward > 0.55) {
    climbFace();
  }

}

// ---------------------------------------------------------------- tightropes + flags
function ropePoint(rope, s) {
  return { x: rope.a.x + rope.u.x * s, y: rope.a.y + rope.u.y * s, z: rope.a.z + rope.u.z * s };
}
function ropeUnitH(rope) {
  const l = Math.hypot(rope.u.x, rope.u.z) || 1;
  return { x: rope.u.x / l, z: rope.u.z / l };
}
function setRopeCooldown(rope, t = 0.55) { ropeCooldownObj = rope; ropeCooldownT = t; }

// Tightrope walking can only begin at a rope's origin/end point, on foot,
// while moving along the rope's direction. You cannot hop onto the middle.
function tryEnterTightrope() {
  if (!onGround || jumpBufT > 0 || wallRun.active || hang || climb || ropeWalk || ropeHang) return false;
  const wx = parkour.wishX, wz = parkour.wishZ;
  if (wx * wx + wz * wz < 0.0025) return false;
  for (const rope of ropes) {
    if (ropeCooldownT > 0 && ropeCooldownObj === rope) continue;
    const h = ropeUnitH(rope);
    const along = wx * h.x + wz * h.z;
    if (Math.abs(along) < 0.25) continue;
    const atA = along > 0.25
      && Math.hypot(player.pos.x - rope.a.x, player.pos.z - rope.a.z) <= ROPE_ENTER_RADIUS
      && Math.abs(player.pos.y - rope.a.y) <= ROPE_ENTER_VERT;
    const atB = along < -0.25
      && Math.hypot(player.pos.x - rope.b.x, player.pos.z - rope.b.z) <= ROPE_ENTER_RADIUS
      && Math.abs(player.pos.y - rope.b.y) <= ROPE_ENTER_VERT;
    if (!atA && !atB) continue;
    ropeWalk = { rope, s: atA ? 0 : rope.length };
    ropeHang = null;
    if (grapple.active) releaseGrapple(false);
    climbArmed = false; onGround = true; wallRun.active = false;
    player.vel.set(0, 0, 0);
    const pt = ropePoint(rope, ropeWalk.s);
    player.pos.set(pt.x, pt.y + ROPE_WALK_OFFSET, pt.z);
    sfx.footstep(false);
    return true;
  }
  return false;
}

// Step off an endpoint back onto the roof edge (or fall, if the end floats).
function leaveRopeAtEndpoint(rope, end) {
  const E = end === 'a' ? rope.a : rope.b;
  ropeWalk = null;
  setRopeCooldown(rope, 0.35);
  const support = groundHeightAt(E.x, E.z, Infinity);
  if (Math.abs(support - E.y) <= 2.4) {
    player.pos.set(E.x, support, E.z);
    player.vel.set(0, 0, 0);
    onGround = true; coyoteT = 0.1; climbArmed = false;
    sfx.land(false);
  } else {
    player.pos.set(E.x, E.y, E.z);
    player.vel.set(0, 0, 0);
    onGround = false; climbArmed = false;
  }
}

// Balance-walk along the top of the rope. Movement input is projected onto the
// rope axis: W along, S back, A/D lean toward the side. Space hops off.
function updateRopeWalk(dt) {
  jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; hangCooldownT -= dt; ropeCooldownT -= dt; flagCooldownT -= dt;
  const rw = ropeWalk;
  if (!rw) return;
  const rope = rw.rope, h = ropeUnitH(rope);
  const { wx, wz } = readWish();
  parkour.wishX = wx; parkour.wishZ = wz;
  if (jumpBufT > 0) {
    jumpBufT = 0;
    const f = fwdVec(player.yaw);
    const along = wx * h.x + wz * h.z;
    player.vel.set(f.x * 1.4 + h.x * along * 2.2, 5.0, f.z * 1.4 + h.z * along * 2.2);
    ropeWalk = null; setRopeCooldown(rope, 0.55);
    onGround = false; climbArmed = true;
    sfx.jump();
    burst(player.pos.x, player.pos.y + 0.05, player.pos.z, 4, [0xa8c8ff, 0xffffff], 0.7, 0.3, 2, 0.4);
    return;
  }
  const along = wx * h.x + wz * h.z;
  const speed = along * ROPE_WALK_SPEED;
  rw.s += speed * dt;
  if (rw.s <= 0) {
    if (along < -0.15) { leaveRopeAtEndpoint(rope, 'a'); return; }
    rw.s = 0;
  } else if (rw.s >= rope.length) {
    if (along > 0.15) { leaveRopeAtEndpoint(rope, 'b'); return; }
    rw.s = rope.length;
  }
  const pt = ropePoint(rope, rw.s);
  player.pos.set(pt.x, pt.y + ROPE_WALK_OFFSET, pt.z);
  player.vel.set(h.x * speed, 0, h.z * speed);
  onGround = true; climbArmed = false;
}

// Body-vs-rope collision while airborne away from the ends: catch the rope
// and drop into a slow hang beneath it, with the rope above the character.
function tryCatchRopeMid() {
  if (onGround || wallRun.active || hang || climb || ropeWalk || ropeHang || flagSwing) return false;
  const heights = [0.25, 0.78, 1.3, 1.62];
  for (const rope of ropes) {
    if (ropeCooldownT > 0 && ropeCooldownObj === rope) continue;
    const { a, u, length } = rope;
    let best = null;
    for (const hy of heights) {
      const hx = player.pos.x, hz = player.pos.z, yy = player.pos.y + hy;
      const s = THREE.MathUtils.clamp((hx - a.x) * u.x + (yy - a.y) * u.y + (hz - a.z) * u.z, 0, length);
      if (s <= ROPE_MID_MARGIN || s >= length - ROPE_MID_MARGIN) continue; // ends are for walking only
      const pt = ropePoint(rope, s);
      const d = Math.hypot(hx - pt.x, yy - pt.y, hz - pt.z);
      if (d <= ROPE_BODY_RADIUS && (!best || d < best.d)) best = { s, d };
    }
    if (!best) continue;
    ropeHang = { rope, s: best.s };
    const pt = ropePoint(rope, best.s);
    player.pos.set(pt.x, pt.y - ROPE_HANG_DROP, pt.z);
    player.vel.set(0, 0, 0);
    if (grapple.active) releaseGrapple(false);
    climbArmed = false; onGround = false; wallRun.active = false;
    sfx.mantle();
    burst(pt.x, pt.y, pt.z, 5, [0x9a4dff, 0xd8c8ff], 0.8, 0.3, 2, 0.5);
    return true;
  }
  return false;
}

// Hanging beneath the rope: input along the rope axis inches you along at
// ROPE_HANG_SPEED (very slowly). Reaching an endpoint pulls you up onto its
// roof edge; Space lets go with a hop.
function updateRopeHang(dt) {
  jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; hangCooldownT -= dt; ropeCooldownT -= dt; flagCooldownT -= dt;
  const rh = ropeHang;
  if (!rh) return;
  const rope = rh.rope, h = ropeUnitH(rope);
  const { wx, wz } = readWish();
  parkour.wishX = wx; parkour.wishZ = wz;
  const along = wx * h.x + wz * h.z;
  if (jumpBufT > 0) {
    jumpBufT = 0;
    const f = fwdVec(player.yaw);
    player.vel.set(f.x * 1.6 + h.x * along * 1.4, 4.6, f.z * 1.6 + h.z * along * 1.4);
    ropeHang = null; setRopeCooldown(rope, 0.55);
    onGround = false; climbArmed = true;
    sfx.jump();
    burst(player.pos.x, player.pos.y + 1.6, player.pos.z, 5, [0x9a4dff, 0xd8c8ff], 0.8, 0.3, 2, 0.5);
    return;
  }
  const velS = along * ROPE_HANG_SPEED;
  rh.s += velS * dt;
  if (rh.s <= 0.05 || rh.s >= rope.length - 0.05) {
    const atA = rh.s <= 0.05;
    const E = atA ? rope.a : rope.b;
    const support = groundHeightAt(E.x, E.z, Infinity);
    ropeHang = null; setRopeCooldown(rope, 0.4);
    if (Math.abs(support - E.y) <= 2.4) {
      // pull up onto the roof at the endpoint
      player.pos.set(E.x, support, E.z);
      player.vel.set(0, 0, 0);
      onGround = true; coyoteT = 0.1; climbArmed = false;
      sfx.land(false);
      burst(E.x, support + 0.05, E.z, 4, [0x9a8a72], 0.8, 0.3, 3, 0.5);
    } else {
      player.pos.set(E.x, E.y - ROPE_HANG_DROP, E.z);
      player.vel.set(rope.u.x * (atA ? -1 : 1), 0, rope.u.z * (atA ? -1 : 1));
      onGround = false; climbArmed = false;
    }
    return;
  }
  rh.s = THREE.MathUtils.clamp(rh.s, 0, rope.length);
  const pt = ropePoint(rope, rh.s);
  player.pos.set(pt.x, pt.y - ROPE_HANG_DROP, pt.z);
  player.vel.set(h.x * velS, 0, h.z * velS);
  onGround = false; climbArmed = false;
}

// Flag grab: jump at the banner cloth (climbArmed), then the cloth wraps
// around the pole toward you and becomes a spherical-pendulum swing.
function tryCatchFlag() {
  if (!climbArmed || onGround || wallRun.active || hang || climb || flagSwing) return false;
  const hx = player.pos.x, hy = player.pos.y + 1.85, hz = player.pos.z;
  for (const flag of flags) {
    if (flagCooldownT > 0 && flagCooldownObj === flag) continue;
    flag.clothPivot.updateWorldMatrix(true, false);
    _clothPos.set(flag.clothOffset.x, flag.clothOffset.y, flag.clothOffset.z);
    flag.clothPivot.localToWorld(_clothPos);
    if (Math.hypot(hx - _clothPos.x, hy - _clothPos.y, hz - _clothPos.z) > FLAG_CATCH) continue;
    _anchor.set(flag.anchor.x, flag.anchor.y, flag.anchor.z);
    _body.set(player.pos.x, player.pos.y + 1.3, player.pos.z);
    _rvec.copy(_body).sub(_anchor);
    const rl = _rvec.length();
    if (rl < 0.2) continue;
    const L = THREE.MathUtils.clamp(rl, 1.4, 2.7);
    _rvec.divideScalar(rl);
    const vr = player.vel.x * _rvec.x + player.vel.y * _rvec.y + player.vel.z * _rvec.z;
    player.vel.x -= _rvec.x * vr; player.vel.y -= _rvec.y * vr; player.vel.z -= _rvec.z * vr;
    player.pos.set(_anchor.x + _rvec.x * L, _anchor.y + _rvec.y * L - 1.3, _anchor.z + _rvec.z * L);
    flagSwing = { flag, anchor: _anchor.clone(), L };
    if (grapple.active) releaseGrapple(false);
    climbArmed = false; onGround = false; wallRun.active = false;
    sfx.grappleHit();
    burst(_clothPos.x, _clothPos.y, _clothPos.z, 6, [0xff5a4a, 0x9a4dff], 1.3, 0.35, 3, 0.6);
    return true;
  }
  return false;
}

// Grabbing a flag wraps the cloth around the pole toward you and turns it
// into a spherical-pendulum swing: gravity + steering, jump to fly off.
function updateFlagSwing(dt) {
  jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; hangCooldownT -= dt; flagCooldownT -= dt;
  const fs = flagSwing;
  if (!fs) return;
  if (jumpBufT > 0) {
    jumpBufT = 0;
    player.vel.y += 3.2; // release boost
    flagSwing = null; flagCooldownT = 0.45; flagCooldownObj = fs.flag;
    onGround = false; climbArmed = true;
    sfx.jump();
    burst(player.pos.x, player.pos.y + 1.6, player.pos.z, 6, [0xff5a4a, 0x9a4dff], 1.1, 0.3, 2, 0.6);
    return;
  }
  const { wx, wz } = readWish();
  parkour.wishX = wx; parkour.wishZ = wz;
  const anchor = fs.anchor, L = fs.L;
  _rvec.set(player.pos.x - anchor.x, (player.pos.y + 1.3) - anchor.y, player.pos.z - anchor.z);
  const rl = _rvec.length() || 1;
  _rvec.divideScalar(rl);
  // gravity pulls the swing down; steering accelerates along the tangent plane
  player.vel.y -= 17 * dt;
  player.vel.x += wx * 5.0 * dt;
  player.vel.z += wz * 5.0 * dt;
  const vr = player.vel.x * _rvec.x + player.vel.y * _rvec.y + player.vel.z * _rvec.z;
  player.vel.x -= _rvec.x * vr; player.vel.y -= _rvec.y * vr; player.vel.z -= _rvec.z * vr;
  player.vel.multiplyScalar(Math.exp(-0.18 * dt));
  // advance on the sphere of radius L around the anchor
  _to.set(_rvec.x * L + player.vel.x * dt, _rvec.y * L + player.vel.y * dt, _rvec.z * L + player.vel.z * dt).normalize();
  const prevFeetY = player.pos.y;
  player.pos.set(anchor.x + _to.x * L, anchor.y + _to.y * L - 1.3, anchor.z + _to.z * L);
  onGround = false; climbArmed = false;
  const gY = groundHeightAt(player.pos.x, player.pos.z, prevFeetY);
  if (player.pos.y <= gY + 0.02) {
    // brushed the ground — step off the swing
    player.pos.y = gY;
    player.vel.x *= 0.3; player.vel.z *= 0.3; player.vel.y = 0;
    flagSwing = null; flagCooldownT = 0.45; flagCooldownObj = fs.flag;
    onGround = true; coyoteT = 0.1; climbArmed = false;
    sfx.land(false);
    burst(player.pos.x, gY + 0.05, player.pos.z, 5, [0x9a8a72], 1.0, 0.35, 3, 0.6);
  }
}

// Animate flag cloth wrapping around the pole toward a swinging player,
// easing back to rest when nobody is holding it.
function updateFlagsVisual(dt) {
  for (const f of flags) {
    let target = 0;
    if (flagSwing && flagSwing.flag === f) {
      target = -Math.atan2(player.pos.z - f.anchor.z, player.pos.x - f.anchor.x) - (f.yaw || 0);
    }
    let diff = target - f.clothPivot.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    f.clothPivot.rotation.y += diff * Math.min(1, dt * 9);
  }
}

function detectWallRun(dt) {
  wallRun.rollTarget = 0;
  if (onGround || climb || wallRun.cool > 0) { wallRun.active = false; return; }
  const feet = player.pos.y;
  let best = null;
  for (const pr of world.buildingProfiles) {
    if (feet < 0.4 || feet > pr.wallH - 0.15) continue;
    const ry = pr.ry || 0, c = Math.cos(ry), s = Math.sin(ry);
    const dx0 = player.pos.x - pr.x, dz0 = player.pos.z - pr.z;
    const lx = dx0 * c - dz0 * s, lz = dx0 * s + dz0 * c;
    const hw = pr.w / 2, hd = pr.d / 2;
    if (Math.abs(lx) < hw && Math.abs(lz) < hd) continue;
    const clx = THREE.MathUtils.clamp(lx, -hw, hw), clz = THREE.MathUtils.clamp(lz, -hd, hd);
    const dlx = lx - clx, dlz = lz - clz;
    const dist = Math.hypot(dlx, dlz);
    if (dist < 0.05 || dist > 0.55) continue;
    const nlx = dlx / dist, nlz = dlz / dist;
    const nx = nlx * c + nlz * s, nz = -nlx * s + nlz * c;
    const tx = -nz, tz = nx;
    const par = player.vel.x * tx + player.vel.z * tz;
    if (Math.abs(par) < 2.4) continue;
    const towardWall = -(player.vel.x * nx + player.vel.z * nz);
    const wishIn = -(parkour.wishX * nx + parkour.wishZ * nz);
    if (towardWall < -1.2 && wishIn < 0.3) continue;
    if (!best || dist < best.dist) best = { nx, nz, dist };
  }
  if (!best) { wallRun.active = false; return; }
  wallRun.active = true;
  wallRun.nx = best.nx; wallRun.nz = best.nz;
  const rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
  const side = Math.sign(best.nx * rx + best.nz * rz) || 1;
  wallRun.rollTarget = side * 0.34;
  if (wallRun.dustT <= 0) {
    wallRun.dustT = 0.06;
    burst(player.pos.x + best.nx * 0.3, player.pos.y + 0.15, player.pos.z + best.nz * 0.3, 1, [0x9a8a72], 0.4, 0.3, 2, 0.3);
    sfx.wallScrape();
  }
}

function doWallJump() {
  const tx = -wallRun.nz, tz = wallRun.nx;
  const par = player.vel.x * tx + player.vel.z * tz;
  player.vel.y = 8.6;
  player.vel.x += wallRun.nx * 4.4 + tx * par * 0.25;
  player.vel.z += wallRun.nz * 4.4 + tz * par * 0.25;
  onGround = false; coyoteT = 0;
  wallRun.active = false; wallRun.cool = 0.3;
  sfx.jump();
  burst(player.pos.x + wallRun.nx * 0.3, player.pos.y + 0.2, player.pos.z + wallRun.nz * 0.3, 6, [0x9a8a72, 0x7d6c56], 1.2, 0.4, 3, 0.6);
}

// Herb pickups: glowing bundles stashed on roofs and wall tops
const pickups = [];
{
  const coreGeo = new THREE.SphereGeometry(0.13, 10, 8);
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x7dd87d, emissive: 0x2e8f2e, emissiveIntensity: 1.4, roughness: 0.4 });
  const glowMat = glowMaterial('rgba(140,255,140,0.55)');
  for (const xz of world.pickupsXZ) {
    const y = groundHeightAt(xz.x, xz.z) + 0.55;
    const grp = new THREE.Group();
    grp.position.set(xz.x, y, xz.z);
    scene.add(grp);
    const core = new THREE.Mesh(coreGeo, coreMat);
    grp.add(core);
    const glow = new THREE.Sprite(glowMat);
    glow.scale.set(1.5, 1.5, 1);
    grp.add(glow);
    pickups.push({ grp, core, x: xz.x, z: xz.z, y, taken: false, seed: rand() * 10 });
  }
}

function respawnPickups() {
  for (const pk of pickups) { pk.taken = false; pk.grp.visible = true; }
}

function updatePickups(dt) {
  for (const pk of pickups) {
    if (pk.taken) continue;
    pk.grp.position.y = pk.y + Math.sin(elapsed * 2 + pk.seed) * 0.09;
    pk.core.rotation.y += dt * 2;
    if (mode !== 'playing') continue;
    const dx = player.pos.x - pk.x, dz = player.pos.z - pk.z;
    if (dx * dx + dz * dz < 1.21 && Math.abs((player.pos.y + 1) - pk.y) < 1.5) {
      pk.taken = true;
      pk.grp.visible = false;
      hp = Math.min(100, hp + 30);
      burst(pk.x, pk.y, pk.z, 12, [0x7dd87d, 0xd8e88a, 0x4da84d], 1.6, 0.6, 2, 1.4);
      sfx.pickup();
      updateHUD(true);
    }
  }
}

// ---------------------------------------------------------------- zombies
const zombieMats = await makeZombieMaterials();
// Bigger, broader silhouettes for an imposing horde. Collision + separation
// radii are wider too so a packed swarm fans out instead of collapsing into a
// single overlapping blob.
const ZOMBIE_W = 1.56, ZOMBIE_H = 2.34;
const ZOMBIE_CENTER_H = 0.98;
const ZOMBIE_COLLIDE_R = 0.60;  // world wall/prop collision radius (diameter 1.20)
const ZOMBIE_CORPSE_R = 0.46;
const ZOMBIE_SEP_DIST = 1.60;   // preferred center-to-center spacing (wide bodies)
const ZOMBIE_SEP_CELL = 2.0;    // spatial-hash cell for O(N) separation queries
const ZOMBIE_SEP_MAX = 1.8;     // clamp summed separation displacement
const ZOMBIE_SEP_FORCE = 1.9;
const ZOMBIE_CLIMB_STEP = 1.15; // max prop height a zombie can climb/vault over
// Horde ant-pyramid: a large horde piles up in tiers against a roof edge so
// the rest can crawl over them onto the roof. Small hordes cannot do this.
const HORDE_LADDER_MIN_ALIVE = 72; // 6 full packs' worth of zombies
const HORDE_LADDER_MIN_PACKS = 6;
const LADDER_STACK_STEP = 0.95;    // vertical tier spacing of the pile
const LADDER_PYRAMID_SPACING = 0.85; // side-by-side spacing along the wall
const LADDER_PYRAMID_RESERVE = 3.2; // keep the widest (8-tier) bottom row on the wall
const LADDER_PILE_RADIUS = 5.5;    // base zombies must gather near the wall to pile up
const LADDER_PYRAMID_MAX_LAYERS = 8;
const LADDER_MAX_CLIMBERS = 2;     // concurrent climbers crawling over the pile
const LADDER_LAUNCH_DIST = 2.8;    // climber must be this close to the ladder foot
const LADDER_ROOF_CAP_MIN = 8;
const LADDER_ROOF_CAP_MAX = 24;
const LADDER_CLIMB_DUR = 1.35;
// Aggro lock: once a swarm has engaged, it only gives up when the player has
// genuinely escaped (far away or high out of vertical reach) for a sustained
// period — never just because a stationary player is briefly out of sight.
const ZOMBIE_GIVEUP_DIST = 42;
const ZOMBIE_GIVEUP_HEIGHT = 6.5;
const ZOMBIE_GIVEUP_TIME = 6.0;
// Last-known-position search (no omniscience): zombies only know where the
// player was last seen/heard and search around that spot; if nothing turns up
// for this long they give up.
const ZOMBIE_SEARCH_TIME = 16.0;
const ZOMBIE_SEARCH_RADIUS = 7.5;
const ZOMBIE_SEARCH_RETARGET = 2.2;
const MAX_CORPSES = 180;

// Three-tier social hierarchy: Loner -> Pack -> Horde.
// - Packs are spatially coherent groups of 6..12 zombies acting as one
//   individual with many parts. Zombies never leave a pack except through
//   inactivity edge-shedding (at which point another pack can adopt them).
// - Hordes form when 3+ packs come together. Virus swells make hordes
//   automatically aggressive and sweep across the map in multi-pack flanks.
//   A swell naturally dies down over time unless prey is active & known.
const PACK_MIN = 6;
const PACK_CAP = 12;
const PACK_FORM_LINK = 3.6;        // max gap between neighbouring loners forming a pack
const PACK_RECRUIT_DIST = 4.8;     // pack (< cap) adopts a nearby loner
const PACK_ROAM_SCENT = 56;        // max distance to drift toward a loner or neighbour pack
const PACK_SHED_START = 9.0;       // idle pack seconds before outer members start breaking off
const PACK_SHED_INTERVAL = 2.6;    // seconds between shedding one outer/trailing member
const PACK_REJOIN_COOLDOWN = 14.0; // cannot rejoin the pack it shed from; other packs can adopt it
const PACK_DISSOLVE_FORM_CD = 8.0; // brief anti-re-clump cooldown on full dissolve

const HORDE_MIN_PACKS = 3;         // packs required to form/sustain a horde
const HORDE_TOUCH_DIST = 6.5;      // member-to-member contact distance linking packs into a horde
const HORDE_LINK_DIST = 11.5;      // pack centroid proximity linking/absorbing packs into a horde
const HORDE_MERGE_DIST = 12.5;     // two hordes within this combine
const HORDE_REFORM_COOLDOWN = 18.0;// packs stay independent after a horde swell subsides
const HORDE_SWELL_MIN = 30.0;      // natural virus swell duration (seconds without prey awareness)
const HORDE_SWELL_MAX = 48.0;
// Gradual horde breakup: when a swell expires (or attrition weakens it), outer
// packs peel away one at a time while the remaining horde keeps sweeping.
const HORDE_DISSIPATE_TARGET = 14.0;     // target seconds to peel all packs
const HORDE_DISSIPATE_MIN_INTERVAL = 0.35;
const HORDE_DISSIPATE_MAX_INTERVAL = 1.4;
const HORDE_FLANK_OFFSET = 8.5;    // lateral spread of left/right packs during map sweeps
const HORDE_HUNT_FLANK = 5.5;      // lateral flanking offset when surrounding known prey
const HORDE_TICK = 0.45;           // seconds between pack/horde organisation passes
const HORDE_GRID_CELL = 7.0;       // spatial hash cell (>= HORDE_TOUCH_DIST)
const HORDE_STATE_RANK = { idle: 0, intrigued: 1, aggressive: 2 };

let hordeTickT = 0;
let hordeCols = 0, hordeRows = 0, hordeHead = null, hordeNext = null;
let zombies = [];
let packs = [];
let hordes = [];
let packSeq = 1;
let hordeSeq = 1;

// ---------------------------------------------------------------- instanced zombie rendering
// Instead of one THREE.Sprite (one draw call + scene object) per zombie, all
// live zombies render as one camera-facing InstancedMesh sampling cells from
// the baked zombie atlas; corpses use a second instanced mesh over a packed
// 3-variant corpse strip. Per-instance UV cell + tint are updated each frame.
const useZombieBatches = !!zombieMats.atlasTexture && !!zombieMats.corpseAtlasTexture;
const zombieTints = zombieMats.meta.variantTints.map((c) => new THREE.Color(c));
const zombieFlashColor = new THREE.Color(0xff5a4a);
const zombieWhite = new THREE.Color(0xffffff);
const _zDummy = new THREE.Object3D();
const _zCamUp = new THREE.Vector3();
const _zCamFwd = new THREE.Vector3();
const _zVisible = [];

function createBillboardBatch(map, cols, rows, cellW, cellH, capacity, name) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const cellAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
  cellAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aCell', cellAttr);
  // Opaque alpha-tested cutout instead of blended transparency. Close hordes
  // used to stack many full-screen alpha-blended quads and tank fill rate;
  // writing depth in the opaque pass is much cheaper under heavy overdraw.
  const material = new THREE.MeshBasicMaterial({
    map, transparent: false, alphaTest: 0.35, depthWrite: true, depthTest: true,
    // Strict depth: when several billboards sit on the same plane (crowded
    // top-down or side-by-side sprites), the first stable instance wins
    // instead of later equal-depth instances z-fighting/popping over it.
    depthFunc: THREE.LessDepth,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uAtlasSize = { value: new THREE.Vector2(cols, rows) };
    shader.uniforms.uCellInset = { value: new THREE.Vector2(0.5 / cellW, 0.5 / cellH) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aCell;\nuniform vec2 uAtlasSize;\nuniform vec2 uCellInset;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_MAP
  vec2 cellUv = mix(uCellInset, vec2(1.0) - uCellInset, uv);
  vMapUv = vec2((aCell.x + cellUv.x) / uAtlasSize.x, 1.0 - (aCell.y + 1.0 - cellUv.y) / uAtlasSize.y);
#endif`);
  };
  material.customProgramCacheKey = () => `zpf-billboard-${cols}x${rows}-${cellW}x${cellH}`;
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.visible = false;
  mesh.frustumCulled = false; // one draw call anyway; no giant-map bounds to update
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  scene.add(mesh);
  return { mesh, cellAttr, capacity, cols, rows, cellW, cellH, map };
}

function growBillboardBatch(batch, needed) {
  if (needed <= batch.capacity) return batch;
  let cap = batch.capacity;
  while (cap < needed) cap *= 2;
  const next = createBillboardBatch(batch.map, batch.cols, batch.rows, batch.cellW, batch.cellH, cap, batch.mesh.name);
  if (batch.mesh.parent) batch.mesh.parent.remove(batch.mesh);
  batch.mesh.geometry.dispose();
  batch.mesh.material.dispose();
  return next;
}

let zombieBatches = useZombieBatches ? {
  live: createBillboardBatch(zombieMats.atlasTexture, 24, 12, zombieMats.meta.cellW, zombieMats.meta.cellH, 512, 'ZombieLiveBatch'),
  corpse: createBillboardBatch(zombieMats.corpseAtlasTexture, 3, 1, zombieMats.corpseCellW, zombieMats.corpseCellH, 256, 'ZombieCorpseBatch'),
} : null;

function finalizeBillboardBatch(batch, count) {
  const mesh = batch.mesh;
  mesh.count = count;
  mesh.visible = count > 0;
  if (count <= 0) return;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  batch.cellAttr.needsUpdate = true;
}

function syncZombieBatches() {
  if (!useZombieBatches || !zombieBatches) return;
  camera.updateMatrixWorld();
  const cam = camera.position;
  _zCamFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
  const steepTopDown = _zCamFwd.y < -0.75;
  const cullR2 = ((scene.fog?.far ?? 120) + 4) ** 2;
  const vis = _zVisible;
  vis.length = 0;
  let liveN = 0, corpseN = 0;
  for (const z of zombies) {
    // Skip zombies fully past the fog far plane or well behind the camera:
    // they wouldn't contribute pixels, but still cost instance upload/vertices.
    const dx = z.x - cam.x, dy = (z.renderY || 0) - cam.y, dz = z.z - cam.z;
    if (dx * dx + dz * dz > cullR2) continue;
    if (dx * _zCamFwd.x + dy * _zCamFwd.y + dz * _zCamFwd.z < -3.5) continue;
    // Stable array-order instance indices: equal-depth overlaps resolve to the
    // same winner every frame instead of swapping sort order and flickering.
    vis.push(z);
    if (z.renderKind === 'corpse') corpseN++; else liveN++;
  }
  zombieBatches.live = growBillboardBatch(zombieBatches.live, liveN);
  zombieBatches.corpse = growBillboardBatch(zombieBatches.corpse, corpseN);
  const live = zombieBatches.live, corpse = zombieBatches.corpse;
  _zCamUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  const meta = zombieMats.meta;
  const liveCells = live.cellAttr.array, corpseCells = corpse.cellAttr.array;
  let li = 0, ci = 0;
  for (const z of vis) {
    let batch, idx, cells, sx, sy, centerY, col, row, color;
    if (z.renderKind === 'corpse') {
      batch = corpse; idx = ci++; cells = corpseCells;
      sx = z.renderScaleX; sy = z.renderScaleY; centerY = z.renderCenterY;
      col = ((z.variant | 0) % 3 + 3) % 3; row = 0;
      color = zombieWhite;
    } else {
      batch = live; idx = li++; cells = liveCells;
      const animDef = meta.anims[z.renderAnim] || meta.anims.idle;
      const f = (((z.renderFrame | 0) % animDef.count) + animDef.count) % animDef.count;
      col = (meta.bands[z.renderBand] ?? 0) + (((z.renderDir | 0) & 7));
      row = animDef.start + f;
      sx = z.renderScaleX; sy = z.renderScaleY; centerY = z.renderCenterY;
      const vi = ((z.variant | 0) % zombieTints.length + zombieTints.length) % zombieTints.length;
      color = z.renderFlash ? zombieFlashColor : zombieTints[vi];
    }
    const shift = (0.5 - centerY) * sy;
    // Overhead/top-down billboards lie flat in the XZ plane; lift them a few
    // centimetres to avoid z-fighting with the ground plane.
    const flatTopDown = steepTopDown || (z.renderKind !== 'corpse' && z.renderBand === 'overhead');
    const lift = flatTopDown ? 0.14 : 0;
    _zDummy.position.set(
      z.x + _zCamUp.x * shift,
      z.renderY + lift + _zCamUp.y * shift,
      z.z + _zCamUp.z * shift,
    );
    _zDummy.quaternion.copy(camera.quaternion);
    _zDummy.scale.set(sx, sy, 1);
    _zDummy.updateMatrix();
    batch.mesh.setMatrixAt(idx, _zDummy.matrix);
    batch.mesh.setColorAt(idx, color);
    cells[idx * 2] = col;
    cells[idx * 2 + 1] = row;
  }
  finalizeBillboardBatch(live, li);
  finalizeBillboardBatch(corpse, ci);
}

const FLOW_CELL = 1.0;
let flowGrid = null;
let flowHeapI = null, flowHeapC = null;
const flowFieldCache = new Map();
const FLOW_FIELD_CACHE_MAX = 24;
const FLOW_COMPUTE_BUDGET_PER_FRAME = 3;
let flowComputesLeft = FLOW_COMPUTE_BUDGET_PER_FRAME;
// Lone aggressive zombies all path toward the player through this shared
// field (not a pack; just reuse one Dijkstra field for solo movement).
const soloFlow = {
  flowDist: null, flowDirX: null, flowDirZ: null,
  flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
  flowTargetX: 0, flowTargetZ: 0, flowTimer: 0, flowReady: false,
  aimX: NaN, aimZ: NaN,
};
function updateSoloFlow(dt) {
  let need = false;
  for (const z of zombies) {
    if (!z.dead && !z.pack && z.state === 'aggressive') { need = true; break; }
  }
  if (!need) { soloFlow.flowReady = false; return; }
  // Smooth the solo directing node too so it glides instead of snapping cells.
  if (!Number.isFinite(soloFlow.aimX)) {
    soloFlow.aimX = player.pos.x; soloFlow.aimZ = player.pos.z;
  } else {
    const k = 1 - Math.exp(-4.2 * dt);
    soloFlow.aimX += (player.pos.x - soloFlow.aimX) * k;
    soloFlow.aimZ += (player.pos.z - soloFlow.aimZ) * k;
  }
  const tx = soloFlow.aimX, tz = soloFlow.aimZ;
  soloFlow.flowTimer -= dt;
  const moved = !soloFlow.flowReady || Math.hypot(tx - soloFlow.flowTargetX, tz - soloFlow.flowTargetZ) > 0.7;
  if (!soloFlow.flowReady || (soloFlow.flowTimer <= 0 && moved)) {
    if (computeFlowField(soloFlow, tx, tz, player.pos.y)) {
      soloFlow.flowTargetX = tx; soloFlow.flowTargetZ = tz;
      soloFlow.flowTimer = 0.35; soloFlow.flowReady = true;
    }
  }
}
function stateRank(state) { return HORDE_STATE_RANK[state] ?? 0; }

// Spatial hash rebuilt each frame for zombie/zombie separation. Avoids the
// old O(N^2) all-pairs loop so stacking several 100-zombie swarms stays fast.
let sepCols = 0, sepRows = 0, sepHead = null, sepNext = null;
function rebuildSepGrid() {
  const b = bounds;
  const cols = Math.max(1, Math.ceil((b.maxX - b.minX) / ZOMBIE_SEP_CELL));
  const rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / ZOMBIE_SEP_CELL));
  if (cols !== sepCols || rows !== sepRows || !sepHead) {
    sepCols = cols; sepRows = rows;
    sepHead = new Int32Array(cols * rows);
  }
  sepHead.fill(-1);
  if (!sepNext || sepNext.length < zombies.length) {
    sepNext = new Int32Array(Math.max(256, zombies.length * 2));
  }
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (z.dead || z.ladderRole) continue; // ladder stack/climbers are scripted
    let cx = Math.floor((z.x - b.minX) / ZOMBIE_SEP_CELL);
    let cz = Math.floor((z.z - b.minZ) / ZOMBIE_SEP_CELL);
    if (cx < 0) cx = 0; else if (cx >= cols) cx = cols - 1;
    if (cz < 0) cz = 0; else if (cz >= rows) cz = rows - 1;
    const ci = cz * cols + cx;
    sepNext[i] = sepHead[ci];
    sepHead[ci] = i;
  }
}

function zombieSpotFree(x, z, minDist) {
  const md2 = minDist * minDist;
  for (const o of zombies) {
    if (o.dead) continue;
    const dx = o.x - x, dz = o.z - z;
    if (dx * dx + dz * dz < md2) return false;
  }
  return true;
}

function pointFree(x, z, r = 0.4) {
  for (const c of colliders) if (pointInCollider(c, x, z, r)) return false;
  for (const c of circles) { const dx = x - c.x, dz = z - c.z; if (dx * dx + dz * dz < (r + c.r) ** 2) return false; }
  return true;
}

function createZombie(x, z, hpVal = 100, pack = null) {
  const variants = zombieMats.meta.variantTints.length;
  const variant = (rand() * variants) | 0;
  const gy = groundHeightAt(x, z, 1000);
  const startY = Number.isFinite(gy) ? gy : 0;
  let sprite = null;
  if (!useZombieBatches) {
    sprite = new THREE.Sprite(zombieMats.material('idle', 0, 'low', 0, variant, false));
    sprite.center.set(0.5, zombieMats.meta.bandGroundCenter.low);
    sprite.position.set(x, startY, z);
    sprite.scale.set(ZOMBIE_W, ZOMBIE_H, 1);
    scene.add(sprite);
  }
  const zb = {
    sprite, variant,
    x, z, y: startY, homeX: x, homeZ: z,
    vx: 0, vz: 0, kvx: 0, kvz: 0,
    hp: hpVal, maxHp: hpVal,
    face: rand() * Math.PI * 2,
    lookTarget: rand() * Math.PI * 2, lookT: 1 + rand() * 3.5,
    state: 'idle', stateT: 0, interest: 0, alertT: 0, loseT: 0,
    senseTimer: rand() * 0.16, sawPlayer: false, nearestDist: Infinity, nearestY: startY,
    lastSeenX: x, lastSeenY: startY, lastSeenZ: z,
    searchT: 0, searchGoalX: x, searchGoalY: startY, searchGoalZ: z,
    _flow: null,
    shedPackId: 0,
    shedCooldown: 0,
    formCooldown: 0,
    steerX: 0, steerZ: 0,
    aggressiveSpeed: 2.50 + rand() * 0.58,
    intriguedSpeed: 1.08 + rand() * 0.35,
    viewBand: 'low', viewDir: 0,
    animT: rand() * 10,
    // Per-zombie steering personality: herd slot around a shared goal, weave
    // phase, and response rate keep pack members from moving in lockstep.
    slotA: rand() * Math.PI * 2, slotR: 0.55 + rand() * 1.15,
    weavePhase: rand() * Math.PI * 2, steerRate: 4.8 + rand() * 2.4,
    wanderT: rand() * 2.0, wanderX: 0, wanderZ: 0,
    renderKind: 'live', renderAnim: 'idle', renderFrame: 0, renderBand: 'low', renderDir: 0,
    renderFlash: false, renderY: startY, renderScaleX: ZOMBIE_W, renderScaleY: ZOMBIE_H,
    renderCenterY: zombieMats.meta.bandGroundCenter.low,
    attackTimer: 0, attackCd: 0.7 + rand() * 1.0, attackHitDone: true,
    painT: 0, flashT: 0, groanT: 2 + rand() * 6,
    dead: false, deathT: 0, matKey: '',
    // Ant-ladder roles: 'base' (stacked against the wall) or 'climb' (crawling
    // over the stack onto the roof).
    ladderRole: null, ladderSlot: -1, ladderH: null, ladderT: 0, ladderDur: 1.2,
    ladderSX: 0, ladderSY: 0, ladderSZ: 0, climbCd: 0,
    pack,
  };
  const wa = rand() * Math.PI * 2;
  zb.wanderX = Math.cos(wa); zb.wanderZ = Math.sin(wa);
  zombies.push(zb);
  if (pack) pack.zombies.push(zb);
  return zb;
}

// ---------------------------------------------------------------- packs, hordes & flow fields
function createFlowCarrier() {
  return {
    flowDist: null, flowDirX: null, flowDirZ: null,
    flowCols: 0, flowRows: 0,
    flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
    flowTargetX: NaN, flowTargetZ: NaN, flowTimer: 0, flowReady: false,
    aimX: NaN, aimZ: NaN,
  };
}

function createPack(opts = {}) {
  const pk = {
    id: packSeq++,
    debug: !!opts.debug,
    natural: opts.natural !== false,
    zombies: [],
    horde: null,
    lane: 0, // -1 left flank, 0 center vanguard, +1 right flank when in a horde
    cx: player.pos.x, cy: 0, cz: player.pos.z, radius: 1.5,
    state: 'idle', stateT: 0, interest: 0, alertT: 0, loseT: 0,
    sawPlayer: false, nearestDist: Infinity, nearestY: 0, senseTimer: rand() * 0.12,
    lastSeenX: player.pos.x, lastSeenY: player.pos.y, lastSeenZ: player.pos.z,
    // Independent packs share one roam goal, never one rigid vector.
    roamGoalX: player.pos.x, roamGoalY: 0, roamGoalZ: player.pos.z,
    roamTarget: null, roamKind: 'point', roamT: rand() * 1.4,
    aimX: NaN, aimZ: NaN,
    searchGoalX: player.pos.x, searchGoalY: 0, searchGoalZ: player.pos.z, searchT: 0,
    quietT: 0, shedT: 0, hordeCooldown: 0,
    flowDist: null, flowDirX: null, flowDirZ: null,
    flowCols: 0, flowRows: 0,
    flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
    flowTargetX: NaN, flowTargetZ: NaN, flowTimer: 0, flowReady: false,
  };
  packs.push(pk);
  return pk;
}

function createHorde(opts = {}) {
  const h = {
    id: hordeSeq++,
    debug: !!opts.debug,
    natural: opts.natural !== false,
    directorSpawned: !!opts.directorSpawned,
    packs: [],
    // Hordes are automatically aggressive virus swells: sweeping -> hunting -> searching -> sweeping -> dissolve.
    mode: 'sweeping', // 'sweeping' | 'hunting' | 'searching'
    state: 'aggressive',
    stateT: 0,
    swellT: 0,
    swellDuration: opts.swellDuration ?? (HORDE_SWELL_MIN + rand() * (HORDE_SWELL_MAX - HORDE_SWELL_MIN)),
    cx: player.pos.x, cy: 0, cz: player.pos.z,
    sawPlayer: false,
    nearestDist: Infinity,
    nearestY: 0,
    alertT: 0,
    loseT: 0,
    lastSeenX: player.pos.x, lastSeenY: player.pos.y, lastSeenZ: player.pos.z,
    // Sweeping route across the map
    waypoints: [],
    wpIdx: 0,
    wpStuckT: 0,
    sweepDirX: 1, sweepDirZ: 0,
    // Three shared flow-field lanes (0 = center, 1 = left flank, 2 = right flank)
    // so even an 80-pack horde solves at most 3 Dijkstra fields.
    lanes: [createFlowCarrier(), createFlowCarrier(), createFlowCarrier()],
    laneSearchGoals: [
      { x: player.pos.x, y: 0, z: player.pos.z, t: 0 },
      { x: player.pos.x, y: 0, z: player.pos.z, t: 0 },
      { x: player.pos.x, y: 0, z: player.pos.z, t: 0 },
    ],
    ladder: null,
    ladderCheckT: 0,
    dissipating: false,
    dissipateT: 0,
    dissipateInterval: 1,
    dissipateNextT: 0,
    dissipateReleased: 0,
  };
  hordes.push(h);
  return h;
}

// Roof surface height for a building profile at world (x,z), or -Infinity
// outside its roof footprint (including the eave overhang).
function roofSurfaceYAt(pr, x, z) {
  const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
  const { lx, lz } = roofLocalPoint(pr, x, z);
  if (Math.abs(lx) > hw + 1e-4 || Math.abs(lz) > hd + 1e-4) return -Infinity;
  return pr.wallH + pr.roofH * Math.max(0, 1 - Math.abs(lz) / hd);
}

function findRoofProfileAt(x, z, y) {
  const nav = ensureNavGrid();
  const ci = navCellIndex(nav, x, z);
  const list = ci >= 0 ? nav.profileCells[ci] : world.buildingProfiles;
  if (!list) return null;
  let best = null, bestD = Infinity;
  for (const pr of list) {
    const ry = roofSurfaceYAt(pr, x, z);
    if (!Number.isFinite(ry)) continue;
    // The target must be on (or just above) this roof, not standing on the
    // ground beside the wall.
    if (y < pr.wallH - 0.55 || y > ry + 2.4) continue;
    const d = Math.abs(y - ry);
    if (d < bestD) { bestD = d; best = pr; }
  }
  return best;
}

// Choose the most convenient wall side for an ant-pyramid: close to the
// horde, with a clear foot wide enough for the pile's bottom row and a
// landing spot just inside the eave. Eave sides (+/- local Z) are preferred
// because their roof is lower.
function pickLadderSpot(pr, hx, hz) {
  const hw = pr.w / 2, hd = pr.d / 2;
  const off = ZOMBIE_COLLIDE_R + 0.12; // pyramid foot clear of the wall face
  const inset = 0.95;                  // roof landing spot inside the wall
  const reserve = LADDER_PYRAMID_RESERVE;
  const loc = roofLocalPoint(pr, hx, hz);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ry = pr.ry || 0, cr = Math.cos(ry), sr = Math.sin(ry);
  // Distance available along each wall face after keeping the pyramid's
  // bottom row inside the wall's ends.
  const xRange = Math.max(0, hw - reserve); // along local X for +/-Z eave walls
  const zRange = Math.max(0, hd - reserve); // along local Z for +/-X gable walls
  const xSamples = [clamp(loc.lx, -xRange, xRange), 0, xRange * 0.6, -xRange * 0.6];
  const zSamples = [clamp(loc.lz, -zRange, zRange), 0, zRange * 0.6, -zRange * 0.6];
  const defs = [];
  for (const s of [1, -1]) for (const lx of xSamples) defs.push({ sideZ: true, sign: s, lx, lz: s * (hd + off) });
  for (const s of [1, -1]) for (const lz of zSamples) defs.push({ sideZ: false, sign: s, lx: s * (hw + off), lz });
  let best = null, bestScore = Infinity;
  for (const d of defs) {
    const a = roofWorldPoint(pr, d.lx, d.lz);
    if (!pointFree(a.x, a.z, ZOMBIE_COLLIDE_R * 0.85)) continue; // blocked by another prop/building
    // Wall-normal inward direction (not the diagonal toward the building centre)
    // so the pyramid tiers lean squarely into the wall.
    const inwardX = d.sideZ ? -d.sign * sr : -d.sign * cr;
    const inwardZ = d.sideZ ? -d.sign * cr : d.sign * sr;
    let landLx = d.lx, landLz = d.lz;
    if (d.sideZ) {
      landLx = clamp(d.lx, -hw + 0.7, hw - 0.7);
      landLz = d.lz - d.sign * (off + inset);
    } else {
      landLx = d.lx - d.sign * (off + inset);
      landLz = clamp(d.lz, -hd + 0.7, hd - 0.7);
    }
    const land = roofWorldPoint(pr, landLx, landLz);
    const landY = roofSurfaceYAt(pr, land.x, land.z);
    if (!Number.isFinite(landY)) continue;
    const g = groundHeightAt(a.x, a.z, 1.1);
    const baseY = Number.isFinite(g) ? g : 0;
    const dist = Math.hypot(a.x - hx, a.z - hz);
    const score = dist + (d.sideZ ? 0 : 2.25) + Math.max(0, landY - baseY - pr.wallH) * 0.4;
    if (score < bestScore) {
      bestScore = score;
      best = {
        anchorX: a.x, anchorZ: a.z, baseY,
        landX: land.x, landZ: land.z, landY,
        inwardX, inwardZ, eaveSide: d.sideZ,
      };
    }
  }
  if (best) {
    // The climbing column hugs the wall face after approaching the pile foot.
    best.climbX = best.anchorX + best.inwardX * 0.42;
    best.climbZ = best.anchorZ + best.inwardZ * 0.42;
  }
  return best;
}

function releaseLadderRole(z, dropToGround = false) {
  const wasBase = z.ladderRole === 'base';
  const ly = z.ladderH;
  z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
  z.climbCd = Math.max(z.climbCd || 0, 0.8);
  if (dropToGround && wasBase && !z.dead && ly) {
    const g = groundHeightAt(z.x, z.z, ly.baseY + 0.55);
    if (Number.isFinite(g)) z.y = g;
  }
}

function clearHordeLadder(h) {
  const ly = h && h.ladder;
  if (!ly) return;
  for (const z of zombies) {
    if (!z || z.ladderH !== ly) continue;
    releaseLadderRole(z, true);
  }
  h.ladder = null;
  h.ladderCheckT = 0.35;
}

function updateHordeLadders(dt) {
  for (const h of hordes) {
    let ly = h.ladder;
    if (ly) {
      const alive = hordeAliveCount(h);
      const tx = h.sawPlayer ? player.pos.x : h.lastSeenX;
      const tz = h.sawPlayer ? player.pos.z : h.lastSeenZ;
      const ty = h.sawPlayer ? player.pos.y : h.lastSeenY;
      const pr = ly.profile;
      const roofY = roofSurfaceYAt(pr, tx, tz);
      const targetValid = alive > 0 && h.packs.length > 0 && !h.dissipating
        && (h.mode === 'hunting' || h.mode === 'searching')
        && Number.isFinite(roofY)
        && ty > ly.baseY + pr.wallH - 0.85
        && ty <= Math.max(roofY, pr.wallH) + 2.5;
      if (!targetValid) {
        clearHordeLadder(h);
        ly = null;
      } else {
        updateFlowCarrier(ly.flow, ly.anchorX, ly.anchorZ, ly.baseY, dt);
        ly.launchT = Math.max(0, (ly.launchT || 0) - dt);
        ly.tickT = (ly.tickT || 0) - dt;
        if (ly.tickT <= 0) {
          ly.tickT = 0.2;
          // Drop dead/detached base zombies out of the stack.
          for (let i = 0; i < ly.baseSlots.length; i++) {
            const slot = ly.baseSlots[i];
            if (!slot) continue;
            const bz = slot.zombie;
            if (!bz || bz.dead || !bz.pack || bz.pack.horde !== h
              || bz.ladderRole !== 'base' || bz.ladderSlot !== i || bz.ladderH !== ly) {
              if (bz && bz.ladderH === ly) releaseLadderRole(bz, true);
              ly.baseSlots[i] = null;
            }
          }
          let activeClimbers = 0, onRoofCount = 0;
          for (const pk of h.packs) {
            for (const z of pk.zombies) {
              if (!z || z.dead) continue;
              if (z.ladderRole === 'climb') {
                if (z.ladderH !== ly) releaseLadderRole(z, false);
                else activeClimbers++;
                continue;
              }
              if (z.ladderRole === 'base') {
                if (z.ladderH !== ly) releaseLadderRole(z, false);
                continue;
              }
              if (z.y > ly.baseY + pr.wallH - 0.62) onRoofCount++;
            }
          }
          ly.activeClimbers = activeClimbers;
          ly.onRoofCount = onRoofCount;
          // Fill any missing pyramid positions with ground members that have
          // actually gathered near the wall; the pile grows bottom row first.
          for (let si = 0; si < ly.baseSlots.length; si++) {
            if (ly.baseSlots[si]) continue;
            const pileR = ly.pileRadius || LADDER_PILE_RADIUS;
            let bestZ = null;
            let bestD2 = pileR * pileR;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.ladderRole) continue;
                if (z.y > ly.baseY + 1.35) continue;
                const dx = z.x - ly.anchorX, dz = z.z - ly.anchorZ;
                const d2 = dx * dx + dz * dz;
                if (d2 < bestD2) { bestD2 = d2; bestZ = z; }
              }
            }
            if (!bestZ) break;
            const pos = ly.slotPositions[si];
            bestZ.ladderRole = 'base'; bestZ.ladderSlot = si; bestZ.ladderH = ly;
            bestZ.vx = 0; bestZ.vz = 0; bestZ.kvx = 0; bestZ.kvz = 0;
            bestZ.steerX = 0; bestZ.steerZ = 0;
            bestZ.attackTimer = 0; bestZ.attackHitDone = true; bestZ.painT = 0;
            ly.baseSlots[si] = { zombie: bestZ, x: pos.x, y: pos.y, z: pos.z, face: pos.face };
          }
          // Only once the whole pyramid is assembled may climbers crawl over it.
          const baseFilled = ly.baseSlots.reduce((n, s) => n + (s ? 1 : 0), 0);
          if (baseFilled >= ly.baseCount
            && activeClimbers < LADDER_MAX_CLIMBERS
            && onRoofCount < ly.roofCap
            && ly.launchT <= 0) {
            let cand = null, bestD2 = LADDER_LAUNCH_DIST * LADDER_LAUNCH_DIST;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.ladderRole || (z.climbCd || 0) > 0) continue;
                if (z.y > ly.baseY + 1.35) continue;
                const dx = z.x - ly.anchorX, dz = z.z - ly.anchorZ;
                const d2 = dx * dx + dz * dz;
                if (d2 < bestD2) { bestD2 = d2; cand = z; }
              }
            }
            if (cand) {
              cand.ladderRole = 'climb'; cand.ladderSlot = -1; cand.ladderH = ly;
              cand.ladderT = 0; cand.ladderDur = LADDER_CLIMB_DUR * (0.86 + rand() * 0.28);
              cand.ladderSX = cand.x; cand.ladderSY = cand.y; cand.ladderSZ = cand.z;
              cand.vx = 0; cand.vz = 0; cand.kvx = 0; cand.kvz = 0;
              cand.steerX = 0; cand.steerZ = 0;
              cand.attackTimer = 0; cand.attackHitDone = true; cand.painT = 0;
              ly.launchT = 0.46 + rand() * 0.24;
              ly.totalClimbs = (ly.totalClimbs || 0) + 1;
            }
          }
        }
      }
    }
    if (!h.ladder) {
      h.ladderCheckT = Math.max(0, (h.ladderCheckT || 0) - dt);
      if (h.ladderCheckT > 0) continue;
      h.ladderCheckT = 0.25;
      const alive = hordeAliveCount(h);
      if (h.dissipating
        || (h.mode !== 'hunting' && h.mode !== 'searching')
        || h.packs.length < HORDE_LADDER_MIN_PACKS
        || alive < HORDE_LADDER_MIN_ALIVE) continue;
      const txT = h.sawPlayer ? player.pos.x : h.lastSeenX;
      const tzT = h.sawPlayer ? player.pos.z : h.lastSeenZ;
      const ty = h.sawPlayer ? player.pos.y : h.lastSeenY;
      if (!(ty > 1.8)) continue;
      const pr = findRoofProfileAt(txT, tzT, ty);
      if (!pr) continue;
      const spot = pickLadderSpot(pr, h.cx, h.cz);
      if (!spot) continue;
      const span = Math.max(2.0, spot.landY - spot.baseY);
      // A triangular pile scaled to the roof height: e.g. a low house needs
      // 4 layers (4+3+2+1 = 10 zombies), while the 9.2 m church tower needs
      // the maximum 8 layers (8+7+...+1 = 36 zombies) for an extreme pile.
      const layers = Math.max(3, Math.min(LADDER_PYRAMID_MAX_LAYERS, Math.ceil(span / 1.15)));
      const baseCount = layers * (layers + 1) / 2;
      const pileRadius = Math.max(LADDER_PILE_RADIUS, 2.2 + layers * 0.55);
      const tanX = -spot.inwardZ, tanZ = spot.inwardX;
      const face = Math.atan2(spot.inwardX, spot.inwardZ);
      const slotPositions = [];
      for (let r = 0; r < layers; r++) {
        const rowCount = layers - r;
        for (let k = 0; k < rowCount; k++) {
          const lateral = (k - (rowCount - 1) / 2) * LADDER_PYRAMID_SPACING;
          const lean = 0.12 * r;
          slotPositions.push({
            x: spot.anchorX + tanX * lateral + spot.inwardX * lean,
            y: spot.baseY + r * LADDER_STACK_STEP,
            z: spot.anchorZ + tanZ * lateral + spot.inwardZ * lean,
            face, row: r,
          });
        }
      }
      const roofArea = Math.max(1, pr.w * pr.d);
      const roofCap = Math.max(LADDER_ROOF_CAP_MIN, Math.min(LADDER_ROOF_CAP_MAX, Math.floor(roofArea / 3)));
      h.ladder = {
        profile: pr, ...spot, layers, baseCount, pileRadius, slotPositions,
        baseSlots: new Array(baseCount).fill(null),
        flow: createFlowCarrier(), launchT: 0, tickT: 0, totalClimbs: 0, roofCap,
        activeClimbers: 0, onRoofCount: 0,
      };
      updateFlowCarrier(h.ladder.flow, h.ladder.anchorX, h.ladder.anchorZ, h.ladder.baseY, 0);
    }
  }
}

function scatterZombieIdle(z) {
  const a = rand() * Math.PI * 2;
  z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
  z.wanderT = 1.2 + rand() * 2.8;
}

function scatterPackIdle(pk) {
  let sx = 0, sz = 0, n = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    sx += z.x; sz += z.z; n++;
  }
  const cx = n ? sx / n : 0, cz = n ? sz / n : 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    const dx = z.x - cx, dz = z.z - cz;
    let a;
    if (dx * dx + dz * dz > 0.25) a = Math.atan2(dz, dx) + (rand() - 0.5) * 1.05;
    else a = rand() * Math.PI * 2;
    z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
    z.wanderT = 1.2 + rand() * 2.8;
  }
}

function setPackState(pk, state) {
  if (!pk || pk.state === state) return;
  pk.state = state;
  pk.stateT = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    z.state = state;
    z.stateT = 0;
  }
  if (state === 'intrigued') {
    pk.interest = Math.min(pk.interest || 0, 0.12);
    pk.loseT = 0;
    pk.quietT = 0; pk.shedT = 0;
  } else if (state === 'aggressive') {
    pk.interest = 1;
    pk.loseT = 0;
    pk.searchT = 0;
    pk.quietT = 0; pk.shedT = 0;
    pk.flowTimer = 0;
    pk.flowReady = false;
    pk.senseTimer = 0;
  } else if (state === 'idle') {
    pk.interest = 0;
    pk.alertT = 0;
    pk.loseT = 0;
    pk.flowReady = false;
    pk.roamT = 0;
    for (const z of pk.zombies) {
      if (z.dead) continue;
      z.lookT = 1.2 + rand() * 2.8;
      z.lookTarget = z.face + (rand() - 0.5) * 2.0;
    }
    scatterPackIdle(pk);
  }
}

function alertHorde(h, x, z, opts = {}) {
  if (!h) return false;
  const y = Number.isFinite(opts.y) ? opts.y : player.pos.y;
  h.lastSeenX = x; h.lastSeenZ = z; h.lastSeenY = y;
  h.loseT = 0;
  h.alertT = Math.max(h.alertT, opts.duration ?? 6.5);
  h.mode = 'hunting';
  // Active prey keeps the virus swell alive — reset swell pressure back slightly.
  h.swellT = Math.max(0, h.swellT - 4.0);
  for (const g of h.laneSearchGoals) g.t = 0;
  for (const pk of h.packs) {
    pk.lastSeenX = x; pk.lastSeenZ = z; pk.lastSeenY = y;
    pk.alertT = Math.max(pk.alertT, opts.duration ?? 6.5);
    pk.loseT = 0; pk.quietT = 0; pk.shedT = 0;
    setPackState(pk, 'aggressive');
  }
  return true;
}

function alertPack(pk, x, z, opts = {}) {
  if (!pk) return false;
  if (pk.horde) return alertHorde(pk.horde, x, z, opts);
  pk.lastSeenX = x; pk.lastSeenZ = z;
  pk.lastSeenY = Number.isFinite(opts.y) ? opts.y : player.pos.y;
  pk.loseT = 0; pk.searchT = 0; pk.quietT = 0; pk.shedT = 0;
  pk.alertT = Math.max(pk.alertT, opts.duration ?? 5.5);
  if (opts.aggressive) {
    pk.flowTimer = 0; pk.flowReady = false;
    setPackState(pk, 'aggressive');
  } else if (pk.state === 'idle') {
    setPackState(pk, 'intrigued');
  }
  return true;
}

function buildFlowGrid() {
  if (flowGrid) return flowGrid;
  const cell = FLOW_CELL;
  const minX = bounds.minX, minZ = bounds.minZ;
  const cols = Math.max(2, Math.ceil((bounds.maxX - bounds.minX) / cell));
  const rows = Math.max(2, Math.ceil((bounds.maxZ - bounds.minZ) / cell));
  const n0 = cols * rows;
  // Two navigation layers: 0 = surface (including hollow interiors),
  // 1 = underground tunnels. Connected at tagged ramp cells.
  const blocked = new Uint8Array(n0 * 2);
  const ramp = new Uint8Array(n0);
  const openings = world.terrainOpenings || [];
  const inOpening = (x, z) => {
    for (const op of openings) {
      const dx = x - op.cx, dz = z - op.cz;
      const lx = dx * op.cos - dz * op.sin;
      const lz = dx * op.sin + dz * op.cos;
      if (Math.abs(lx) <= op.hw && Math.abs(lz) <= op.hd) return true;
    }
    return false;
  };
  const FLOW_PAD = 0.18; // narrow enough to pass hollow-building doorways
  const markCollider = (c, layer, pad = FLOW_PAD) => {
    const thick = Number.isFinite(c.topY) ? c.topY - (c.minY || 0) : Infinity;
    // Ignore thin floors/platforms and overhead beams/ceiling slabs.
    if (thick < 0.7 || ((c.minY || 0) > 0.8 && thick < 1.4)) return;
    const base = layer * n0;
    const ix0 = Math.max(0, Math.floor((c.minX - pad - minX) / cell));
    const ix1 = Math.min(cols - 1, Math.floor((c.maxX + pad - minX) / cell));
    const iz0 = Math.max(0, Math.floor((c.minZ - pad - minZ) / cell));
    const iz1 = Math.min(rows - 1, Math.floor((c.maxZ + pad - minZ) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      const cz = minZ + (iz + 0.5) * cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const cx = minX + (ix + 0.5) * cell;
        if (pointInCollider(c, cx, cz, pad)) blocked[base + iz * cols + ix] = 1;
      }
    }
  };
  const markCircle = (c, layer, pad = 0.24) => {
    const base = layer * n0;
    const rr = c.r + pad;
    const ix0 = Math.max(0, Math.floor((c.x - rr - minX) / cell));
    const ix1 = Math.min(cols - 1, Math.floor((c.x + rr - minX) / cell));
    const iz0 = Math.max(0, Math.floor((c.z - rr - minZ) / cell));
    const iz1 = Math.min(rows - 1, Math.floor((c.z + rr - minZ) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      const cz = minZ + (iz + 0.5) * cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const cx = minX + (ix + 0.5) * cell;
        const dx = cx - c.x, dz = cz - c.z;
        if (dx * dx + dz * dz < rr * rr) blocked[base + iz * cols + ix] = 1;
      }
    }
  };
  // ---- surface layer (y ~ 0, interiors included)
  for (const c of colliders) {
    if (c.navFloor || c.navCeil) continue;
    if (Number.isFinite(c.topY) && c.topY < -0.35) continue; // underground-only geometry
    if ((c.minY ?? 0) > 1.7) continue; // overhead lintels/beams above head height
    // Low props (barrels, crates, carts, fences, tables...) are vaulted by
    // zombies instead of being treated as impassable walls in the flow grid.
    const cmin = c.minY ?? 0;
    if (Number.isFinite(c.topY) && cmin >= -0.35 && c.topY - Math.max(0, cmin) <= ZOMBIE_CLIMB_STEP + 0.04) continue;
    markCollider(c, 0);
  }
  for (const c of circles) {
    if (Number.isFinite(c.topY) && c.topY < -0.35) continue;
    if (Number.isFinite(c.topY) && c.topY <= ZOMBIE_CLIMB_STEP + 0.04) continue; // low vaultable prop
    markCircle(c, 0);
  }
  // ---- underground layer: only inside tunnel terrain openings
  blocked.fill(1, n0, n0 * 2);
  for (let iz = 0; iz < rows; iz++) {
    const cz = minZ + (iz + 0.5) * cell;
    for (let ix = 0; ix < cols; ix++) {
      const cx = minX + (ix + 0.5) * cell;
      if (inOpening(cx, cz)) blocked[n0 + iz * cols + ix] = 0;
    }
  }
  for (const c of colliders) {
    if (c.navFloor || c.navCeil) continue;
    const thick = Number.isFinite(c.topY) ? c.topY - (c.minY || 0) : Infinity;
    if (thick < 0.7 || ((c.minY || 0) > 0.8 && thick < 1.4)) continue;
    if ((c.minY ?? 0) >= -0.5) continue; // surface building/prop above tunnel
    if (Number.isFinite(c.topY) && c.topY <= -2.15) continue; // low tunnel-interior prop
    markCollider(c, 1);
  }
  for (const c of circles) {
    if (!(Number.isFinite(c.topY) && c.topY < -0.5)) continue;
    if (c.topY <= -2.15) continue; // low tunnel-interior prop
    markCircle(c, 1);
  }
  // Vertical layer transitions on tunnel slope ramps (both layers open).
  for (const c of colliders) {
    if (!c.navRamp) continue;
    const pad = 0.05;
    const ix0 = Math.max(0, Math.floor((c.minX - pad - minX) / cell));
    const ix1 = Math.min(cols - 1, Math.floor((c.maxX + pad - minX) / cell));
    const iz0 = Math.max(0, Math.floor((c.minZ - pad - minZ) / cell));
    const iz1 = Math.min(rows - 1, Math.floor((c.maxZ + pad - minZ) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      const cz = minZ + (iz + 0.5) * cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const cx = minX + (ix + 0.5) * cell;
        if (!pointInCollider(c, cx, cz, pad)) continue;
        const idx = iz * cols + ix;
        if (!blocked[idx] && !blocked[n0 + idx]) ramp[idx] = 1;
      }
    }
  }
  // Keep cells whose centers fall outside map bounds blocked.
  for (let iz = 0; iz < rows; iz++) {
    const cz = minZ + (iz + 0.5) * cell;
    for (let ix = 0; ix < cols; ix++) {
      const cx = minX + (ix + 0.5) * cell;
      if (cx < bounds.minX || cx > bounds.maxX || cz < bounds.minZ || cz > bounds.maxZ) {
        const idx = iz * cols + ix;
        blocked[idx] = 1; blocked[n0 + idx] = 1; ramp[idx] = 0;
      }
    }
  }
  flowGrid = { cell, minX, minZ, cols, rows, n0, blocked, ramp };
  return flowGrid;
}

function findNearestOpenCell(g, layer, ix, iz) {
  const { cols, rows, blocked, n0 } = g;
  const base = layer * n0;
  ix = Math.max(0, Math.min(cols - 1, ix));
  iz = Math.max(0, Math.min(rows - 1, iz));
  if (!blocked[base + iz * cols + ix]) return iz * cols + ix;
  for (let r = 1; r <= 18; r++) {
    let best = -1, bestD = Infinity;
    for (let dz = -r; dz <= r; dz++) {
      const jz = iz + dz;
      if (jz < 0 || jz >= rows) continue;
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const jx = ix + dx;
        if (jx < 0 || jx >= cols) continue;
        const idx = jz * cols + jx;
        if (blocked[base + idx]) continue;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = idx; }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

function computeFlowField(sw, tx, tz, targetY = 0) {
  const g = buildFlowGrid();
  const { cols, rows, blocked, ramp, cell, minX, minZ, n0 } = g;
  const N = n0 * 2;
  const targetLayer = targetY < -0.9 ? 1 : 0;
  const base = targetLayer * n0;
  const rawIx = Math.max(0, Math.min(cols - 1, Math.floor((tx - minX) / cell)));
  const rawIz = Math.max(0, Math.min(rows - 1, Math.floor((tz - minZ) / cell)));
  const rawIdx = rawIz * cols + rawIx;
  const rawBlocked = !!blocked[base + rawIdx];
  let nix = rawIx, niz = rawIz;
  if (rawBlocked) {
    const nearest = findNearestOpenCell(g, targetLayer, rawIx, rawIz);
    if (nearest < 0) return false;
    nix = nearest % cols; niz = (nearest / cols) | 0;
  }
  let gix = nix, giz = niz;
  // Goal-cell hysteresis (for roofs/props, and a gentler margin even on open
  // ground) keeps the directing node from jumping back and forth.
  if (sw.flowGoalLayer === targetLayer && sw.flowGoalIx >= 0
    && sw.flowGoalIx < cols && sw.flowGoalIz >= 0 && sw.flowGoalIz < rows) {
    const oldIdx = sw.flowGoalIz * cols + sw.flowGoalIx;
    if (!blocked[base + oldIdx]) {
      const oldX = minX + (sw.flowGoalIx + 0.5) * cell;
      const oldZ = minZ + (sw.flowGoalIz + 0.5) * cell;
      const newX = minX + (nix + 0.5) * cell;
      const newZ = minZ + (niz + 0.5) * cell;
      const dOld = Math.hypot(tx - oldX, tz - oldZ);
      const dNew = Math.hypot(tx - newX, tz - newZ);
      const margin = rawBlocked ? 1.6 : 0.85;
      if (dOld <= dNew + margin) { gix = sw.flowGoalIx; giz = sw.flowGoalIz; }
    }
  }
  sw.flowGoalLayer = targetLayer;
  sw.flowGoalIx = gix; sw.flowGoalIz = giz;
  const ti = base + giz * cols + gix;
  // Share one Dijkstra field between swarms chasing the same goal cell/layer.
  const cacheKey = `${targetLayer}:${gix}:${giz}`;
  let field = flowFieldCache.get(cacheKey);
  if (field && (field.cols !== cols || field.rows !== rows || field.cells !== n0)) field = null;
  if (field) {
    flowFieldCache.delete(cacheKey);
    flowFieldCache.set(cacheKey, field);
    sw.flowDist = field.dist; sw.flowDirX = field.dirX; sw.flowDirZ = field.dirZ;
    sw.flowCols = cols; sw.flowRows = rows;
    return true;
  }
  if (flowComputesLeft <= 0) return false;
  flowComputesLeft--;
  if (flowFieldCache.size >= FLOW_FIELD_CACHE_MAX) {
    flowFieldCache.delete(flowFieldCache.keys().next().value);
  }
  field = {
    cols, rows, cells: n0,
    dist: new Float32Array(N), dirX: new Float32Array(N), dirZ: new Float32Array(N),
  };
  flowFieldCache.set(cacheKey, field);
  sw.flowDist = field.dist; sw.flowDirX = field.dirX; sw.flowDirZ = field.dirZ;
  sw.flowCols = cols; sw.flowRows = rows;
  const dist = field.dist;
  const dirX = field.dirX, dirZ = field.dirZ;
  dist.fill(Infinity);
  dirX.fill(0); dirZ.fill(0);

  // Dijkstra integration field over both layers (8-way horizontal, connected
  // across layers only at ramp cells).
  if (!flowHeapI || flowHeapI.length < N * 9 + 32) {
    flowHeapI = new Int32Array(N * 9 + 32);
    flowHeapC = new Float32Array(N * 9 + 32);
  }
  const heapI = flowHeapI, heapC = flowHeapC;
  let hsize = 0;
  const hpush = (idx, cost) => {
    let k = ++hsize;
    while (k > 1) {
      const p = k >> 1;
      if (heapC[p] <= cost) break;
      heapI[k] = heapI[p]; heapC[k] = heapC[p];
      k = p;
    }
    heapI[k] = idx; heapC[k] = cost;
  };
  dist[ti] = 0;
  hpush(ti, 0);
  const D = 1.41421356;
  while (hsize > 0) {
    const idx = heapI[1];
    const cost = heapC[1];
    // pop
    const li = heapI[hsize], lc = heapC[hsize];
    hsize--;
    let k = 1;
    while (k * 2 <= hsize) {
      let ch = k * 2;
      if (ch + 1 <= hsize && heapC[ch + 1] < heapC[ch]) ch++;
      if (heapC[ch] >= lc) break;
      heapI[k] = heapI[ch]; heapC[k] = heapC[ch];
      k = ch;
    }
    heapI[k] = li; heapC[k] = lc;
    if (cost > dist[idx] + 1e-5) continue;
    const layer = idx >= n0 ? 1 : 0;
    const baseL = layer * n0;
    const cellIdx = idx - baseL;
    const ix = cellIdx % cols, iz = (cellIdx / cols) | 0;
    if (ramp[cellIdx]) {
      const other = (1 - layer) * n0 + cellIdx;
      if (!blocked[other] && cost < dist[other]) {
        dist[other] = cost;
        hpush(other, cost);
      }
    }
    for (let dz = -1; dz <= 1; dz++) {
      const jz = iz + dz;
      if (jz < 0 || jz >= rows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const jx = ix + dx;
        if (jx < 0 || jx >= cols) continue;
        const ni = baseL + jz * cols + jx;
        if (blocked[ni]) continue;
        if (dx && dz && (blocked[baseL + iz * cols + jx] || blocked[baseL + jz * cols + ix])) continue;
        const nc = cost + (dx && dz ? D : 1);
        if (nc < dist[ni]) {
          dist[ni] = nc;
          hpush(ni, nc);
        }
      }
    }
  }
  // Direction vectors: point toward the lowest-cost horizontal neighbour.
  for (let idx = 0; idx < N; idx++) {
    if (blocked[idx] || !Number.isFinite(dist[idx])) continue;
    const layer = idx >= n0 ? 1 : 0;
    const baseL = layer * n0;
    const cellIdx = idx - baseL;
    const ix = cellIdx % cols, iz = (cellIdx / cols) | 0;
    let best = dist[idx], bx = 0, bz = 0;
    for (let dz = -1; dz <= 1; dz++) {
      const jz = iz + dz;
      if (jz < 0 || jz >= rows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const jx = ix + dx;
        if (jx < 0 || jx >= cols) continue;
        const ni = baseL + jz * cols + jx;
        if (blocked[ni]) continue;
        if (dx && dz && (blocked[baseL + iz * cols + jx] || blocked[baseL + jz * cols + ix])) continue;
        if (dist[ni] < best) { best = dist[ni]; bx = dx; bz = dz; }
      }
    }
    if (bx || bz) {
      const l = Math.hypot(bx, bz);
      dirX[idx] = bx / l; dirZ[idx] = bz / l;
    }
  }
  return true;
}

function flowDistBilinear(dist, fx, fz, cols, rows, blocked, base) {
  const ix0 = Math.floor(fx), iz0 = Math.floor(fz);
  const tx = fx - ix0, tz = fz - iz0;
  let sum = 0, wsum = 0;
  for (let dz = 0; dz < 2; dz++) {
    const jz = iz0 + dz;
    if (jz < 0 || jz >= rows) continue;
    const wz = dz ? tz : 1 - tz;
    for (let dx = 0; dx < 2; dx++) {
      const jx = ix0 + dx;
      if (jx < 0 || jx >= cols) continue;
      const j = base + jz * cols + jx;
      if (blocked[j]) continue;
      const d = dist[j];
      if (!Number.isFinite(d)) continue;
      const w = (dx ? tx : 1 - tx) * wz;
      sum += d * w; wsum += w;
    }
  }
  return wsum > 0.05 ? sum / wsum : Infinity;
}

function sampleFlowDir(sw, x, z, y = 0) {
  if (!sw || !sw.flowDirX || !sw.flowDist || !flowGrid) return null;
  const g = flowGrid;
  const { cell, minX, minZ, cols, rows, blocked, n0 } = g;
  const layer = y < -0.9 ? 1 : 0;
  const base = layer * n0;
  const arrX = sw.flowDirX, arrZ = sw.flowDirZ;
  const fx = (x - minX) / cell - 0.5;
  const fz = (z - minZ) / cell - 0.5;

  // Smooth steering: sample the gradient of the Dijkstra distance field.
  // Discrete 8-way direction vectors can cancel near an obstacle (e.g. a
  // barrel) and make zombies jitter/backtrack; the continuous gradient gives
  // a clean curve around blockers.
  const dC = flowDistBilinear(sw.flowDist, fx, fz, cols, rows, blocked, base);
  if (Number.isFinite(dC)) {
    const e = 0.45;
    const dL = flowDistBilinear(sw.flowDist, fx - e, fz, cols, rows, blocked, base);
    const dR = flowDistBilinear(sw.flowDist, fx + e, fz, cols, rows, blocked, base);
    const dD = flowDistBilinear(sw.flowDist, fx, fz - e, cols, rows, blocked, base);
    const dU = flowDistBilinear(sw.flowDist, fx, fz + e, cols, rows, blocked, base);
    let gx = 0, gz = 0;
    if (Number.isFinite(dL) && Number.isFinite(dR)) gx = dL - dR;
    else if (Number.isFinite(dR)) gx = dC - dR;
    else if (Number.isFinite(dL)) gx = dL - dC;
    if (Number.isFinite(dD) && Number.isFinite(dU)) gz = dD - dU;
    else if (Number.isFinite(dU)) gz = dC - dU;
    else if (Number.isFinite(dD)) gz = dD - dC;
    const gl = Math.hypot(gx, gz);
    if (gl > 0.015) return { x: gx / gl, z: gz / gl };
  }

  // Fallback: bilinear 8-way direction directions near the goal/edge.
  const ix0 = Math.floor(fx), iz0 = Math.floor(fz);
  const tx = fx - ix0, tz = fz - iz0;
  let vx = 0, vz = 0, wsum = 0;
  for (let dz = 0; dz < 2; dz++) {
    const jz = iz0 + dz;
    if (jz < 0 || jz >= rows) continue;
    const wz = dz ? tz : 1 - tz;
    for (let dx = 0; dx < 2; dx++) {
      const jx = ix0 + dx;
      if (jx < 0 || jx >= cols) continue;
      const ci = jz * cols + jx;
      const j = base + ci;
      if (blocked[j]) continue;
      const w = (dx ? tx : 1 - tx) * wz;
      vx += arrX[j] * w; vz += arrZ[j] * w; wsum += w;
    }
  }
  if (wsum > 0.05) {
    const l = Math.hypot(vx, vz);
    if (l > 0.05) return { x: vx / l, z: vz / l };
  }
  // Fallback: nearest cell (or 3x3 neighbour) with a valid direction.
  const ix = Math.floor((x - minX) / cell), iz = Math.floor((z - minZ) / cell);
  if (ix < 0 || iz < 0 || ix >= cols || iz >= rows) return null;
  const ci = iz * cols + ix;
  if (!blocked[base + ci] && (arrX[base + ci] || arrZ[base + ci])) return { x: arrX[base + ci], z: arrZ[base + ci] };
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const jx = ix + dx, jz = iz + dz;
    if (jx < 0 || jz < 0 || jx >= cols || jz >= rows) continue;
    const j = base + jz * cols + jx;
    if (!blocked[j] && (arrX[j] || arrZ[j])) return { x: arrX[j], z: arrZ[j] };
  }
  return null;
}

// ---------------------------------------------------------------- packs & hordes brain
function packAliveCount(pk) {
  let n = 0;
  for (const z of pk.zombies) if (!z.dead) n++;
  return n;
}

function hordeLivingPacks(h) {
  let n = 0;
  for (const pk of h.packs) if (packAliveCount(pk) > 0) n++;
  return n;
}

function hordeAliveCount(h) {
  let n = 0;
  for (const pk of h.packs) n += packAliveCount(pk);
  return n;
}

function updatePackCentroid(pk) {
  let sx = 0, sy = 0, sz = 0, n = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    sx += z.x; sy += z.y || 0; sz += z.z; n++;
  }
  if (!n) return 0;
  pk.cx = sx / n; pk.cy = sy / n; pk.cz = sz / n;
  let maxD2 = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    const dx = z.x - pk.cx, dz = z.z - pk.cz;
    const d2 = dx * dx + dz * dz;
    if (d2 > maxD2) maxD2 = d2;
  }
  pk.radius = Math.max(1.4, Math.sqrt(maxD2));
  return n;
}

function updateHordeCentroid(h) {
  let sx = 0, sy = 0, sz = 0, w = 0;
  for (const pk of h.packs) {
    const n = updatePackCentroid(pk);
    if (!n) continue;
    sx += pk.cx * n; sy += pk.cy * n; sz += pk.cz * n; w += n;
  }
  if (!w) return 0;
  h.cx = sx / w; h.cy = sy / w; h.cz = sz / w;
  return w;
}

function assignPackSlots(pk) {
  let i = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    z.slotA = i * 2.39996323; // golden-angle distribution around the pack's shared goal
    z.slotR = 0.55 + ((i * 0.61803398875) % 1) * 1.25;
    i++;
  }
}

function assignHordeLanes(h) {
  const living = h.packs.filter((pk) => packAliveCount(pk) > 0);
  if (!living.length) return;
  const fx = h.sweepDirX || 1, fz = h.sweepDirZ || 0;
  const lx = -fz, lz = fx;
  // Sort packs by their current lateral coordinate so left packs take left flank,
  // center packs take vanguard, and right packs take right flank without crossing.
  living.sort((a, b) => {
    const la = (a.cx - h.cx) * lx + (a.cz - h.cz) * lz;
    const lb = (b.cx - h.cx) * lx + (b.cz - h.cz) * lz;
    return la - lb;
  });
  const m = living.length;
  for (let i = 0; i < m; i++) {
    if (m === 1) living[i].lane = 0;
    else if (m === 2) living[i].lane = i === 0 ? -1 : 1;
    else {
      const frac = i / (m - 1);
      living[i].lane = frac < 0.30 ? -1 : frac > 0.70 ? 1 : 0;
    }
  }
}

function clampToMap(x, z, margin = 3.5) {
  return {
    x: THREE.MathUtils.clamp(x, bounds.minX + margin, bounds.maxX - margin),
    z: THREE.MathUtils.clamp(z, bounds.minZ + margin, bounds.maxZ - margin),
  };
}

// Build a sweeping multi-waypoint trajectory across map sectors so a Horde
// relentlessly sweeps streets and squares instead of pacing in one spot.
function pickHordeSweepRoute(h, biasPlayer = false) {
  updateHordeCentroid(h);
  const minX = bounds.minX + 6, maxX = bounds.maxX - 6;
  const minZ = bounds.minZ + 6, maxZ = bounds.maxZ - 6;
  const midX = (minX + maxX) * 0.5, midZ = (minZ + maxZ) * 0.5;
  const spanX = Math.max(12, maxX - minX), spanZ = Math.max(12, maxZ - minZ);
  const wps = [];
  if (biasPlayer) {
    // Head through the player's general sector (non-omniscient jitter), then sweep across.
    const ja = rand() * Math.PI * 2;
    const jr = 7 + rand() * 11;
    const p1 = clampToMap(player.pos.x + Math.cos(ja) * jr, player.pos.z + Math.sin(ja) * jr, 5);
    wps.push({ x: p1.x, z: p1.z, y: 0 });
  }
  // Pick a sweeping loop across four quadrants starting opposite the horde centroid.
  const baseAng = Math.atan2(midZ - h.cz, midX - h.cx) + (rand() - 0.5) * 0.7;
  const spin = rand() < 0.5 ? 1 : -1;
  for (let k = 0; k < 4; k++) {
    const a = baseAng + spin * (k * Math.PI * 0.52 + (rand() - 0.5) * 0.35);
    const rx = spanX * (0.28 + rand() * 0.16);
    const rz = spanZ * (0.28 + rand() * 0.16);
    const pt = clampToMap(midX + Math.cos(a) * rx, midZ + Math.sin(a) * rz, 5);
    wps.push({ x: pt.x, z: pt.z, y: 0 });
  }
  h.waypoints = wps;
  h.wpIdx = 0;
  h.wpStuckT = 0;
  const first = wps[0];
  const dx = first.x - h.cx, dz = first.z - h.cz;
  const dl = Math.hypot(dx, dz) || 1;
  h.sweepDirX = dx / dl; h.sweepDirZ = dz / dl;
  assignHordeLanes(h);
  for (const lane of h.lanes) { lane.flowReady = false; lane.flowTimer = 0; lane.aimX = NaN; lane.aimZ = NaN; }
}

// Pick one shared roam goal for an independent idle pack:
// - If under cap, gravitate toward a nearby adoptable loner (snowballing up to 12)
// - Or drift toward a neighbouring independent pack to organically build Hordes
// - Otherwise pick a smooth roaming point across the map
function choosePackRoamGoal(pk) {
  const n = updatePackCentroid(pk);
  if (!n) return;
  const hasRoom = n < PACK_CAP;
  let bestLoner = null, bestLonerD2 = PACK_ROAM_SCENT * PACK_ROAM_SCENT;
  if (hasRoom) {
    for (const z of zombies) {
      if (z.dead || z.pack) continue;
      if (z.shedCooldown > 0 && z.shedPackId === pk.id) continue;
      const dx = z.x - pk.cx, dz = z.z - pk.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestLonerD2 && d2 > PACK_RECRUIT_DIST * PACK_RECRUIT_DIST) {
        bestLonerD2 = d2; bestLoner = z;
      }
    }
  }
  // Occasionally gravitate toward another independent pack so packs meet and spark Hordes.
  let bestPack = null, bestPackD2 = 48 * 48;
  if (pk.hordeCooldown <= 0 && (!bestLoner || rand() < 0.35)) {
    for (const o of packs) {
      if (o === pk || o.horde || o.hordeCooldown > 0) continue;
      if (packAliveCount(o) < PACK_MIN) continue;
      const dx = o.cx - pk.cx, dz = o.cz - pk.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestPackD2 && d2 > 36) { bestPackD2 = d2; bestPack = o; }
    }
  }
  if (bestPack && (!bestLoner || bestPackD2 < bestLonerD2 * 1.4)) {
    pk.roamTarget = bestPack; pk.roamKind = 'pack';
    pk.roamGoalX = bestPack.cx; pk.roamGoalZ = bestPack.cz; pk.roamGoalY = bestPack.cy < -0.9 ? bestPack.cy : 0;
  } else if (bestLoner) {
    pk.roamTarget = bestLoner; pk.roamKind = 'zombie';
    pk.roamGoalX = bestLoner.x; pk.roamGoalZ = bestLoner.z; pk.roamGoalY = bestLoner.y || 0;
  } else {
    pk.roamTarget = null; pk.roamKind = 'point';
    const a = rand() * Math.PI * 2;
    const r = 12 + rand() * 20;
    const pt = clampToMap(pk.cx + Math.cos(a) * r, pk.cz + Math.sin(a) * r, 2.0);
    pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
    pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
  }
  pk.roamT = 5.0 + rand() * 4.5;
  pk.flowReady = false; pk.flowTimer = 0;
}

function getSoloTargetFlow(z, tx, tz, ty) {
  let c = z._flow;
  if (!c) {
    c = z._flow = {
      flowDist: null, flowDirX: null, flowDirZ: null,
      flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
      flowTargetX: NaN, flowTargetY: NaN, flowTargetZ: NaN,
      flowTimer: 0, flowReady: false,
    };
  }
  if (!c.flowReady || c.flowTargetX !== tx || c.flowTargetZ !== tz || c.flowTargetY !== ty) {
    if (computeFlowField(c, tx, tz, ty)) {
      c.flowTargetX = tx; c.flowTargetY = ty; c.flowTargetZ = tz;
      c.flowReady = true;
    }
  }
  return c;
}

function laneIndexForPack(pk) {
  return pk.lane < 0 ? 1 : pk.lane > 0 ? 2 : 0;
}

function getHordeLaneGoal(h, laneIdx) {
  const fx = h.sweepDirX || 1, fz = h.sweepDirZ || 0;
  const lx = -fz, lz = fx;
  const side = laneIdx === 1 ? -1 : laneIdx === 2 ? 1 : 0;
  if (h.mode === 'hunting') {
    if (side === 0) return { x: h.lastSeenX, y: h.lastSeenY, z: h.lastSeenZ };
    // Flanking packs offset around the prey's last seen position to cut off escape lanes.
    const ax = h.lastSeenX - h.cx, az = h.lastSeenZ - h.cz;
    const al = Math.hypot(ax, az) || 1;
    const flx = -az / al, flz = ax / al;
    const pt = clampToMap(h.lastSeenX + flx * side * HORDE_HUNT_FLANK, h.lastSeenZ + flz * side * HORDE_HUNT_FLANK, 1.5);
    return { x: pt.x, y: h.lastSeenY, z: pt.z };
  }
  if (h.mode === 'searching') {
    const g = h.laneSearchGoals[laneIdx];
    return { x: g.x, y: g.y, z: g.z };
  }
  // Sweeping mode: vanguard + left/right flanks spread across streets & alleys.
  const wp = h.waypoints[h.wpIdx] || { x: h.cx, z: h.cz, y: 0 };
  if (side === 0) return { x: wp.x, y: wp.y || 0, z: wp.z };
  const pt = clampToMap(wp.x + lx * side * HORDE_FLANK_OFFSET, wp.z + lz * side * HORDE_FLANK_OFFSET, 2.5);
  return { x: pt.x, y: wp.y || 0, z: pt.z };
}

function steerTowardGoal(z, carrier, goalX, goalZ, isPackMember = false) {
  let dx = 0, dz = 0;
  const flow = carrier ? sampleFlowDir(carrier, z.x, z.z, z.y || 0) : null;
  if (flow) { dx = flow.x; dz = flow.z; }
  else {
    const gx = goalX - z.x, gz = goalZ - z.z;
    const gl = Math.hypot(gx, gz);
    if (gl > 0.05) { dx = gx / gl; dz = gz / gl; }
  }
  let ptx = goalX, ptz = goalZ;
  if (isPackMember) {
    ptx += Math.cos(z.slotA) * z.slotR;
    ptz += Math.sin(z.slotA) * z.slotR;
    const pdx = ptx - z.x, pdz = ptz - z.z;
    const pd = Math.hypot(pdx, pdz);
    if (pd > 0.05) {
      const gd = Math.hypot(goalX - z.x, goalZ - z.z);
      // Close to the goal, steer purely for the personal slot (raw goal is
      // continuous); far away rely on the shared flow around obstacles.
      const w = Math.min(1, Math.max(0, (7.5 - gd) / 4.5));
      dx = dx * (1 - w) + (pdx / pd) * w;
      dz = dz * (1 - w) + (pdz / pd) * w;
      const dl = Math.hypot(dx, dz);
      if (dl > 0.001) { dx /= dl; dz /= dl; }
    }
    const weave = Math.sin(elapsed * (0.9 + z.slotR * 0.25) + z.weavePhase) * 0.14;
    const lx = dx - dz * weave, lz = dz + dx * weave;
    const ll = Math.hypot(lx, lz);
    if (ll > 0.001) { dx = lx / ll; dz = lz / ll; }
  }
  return { x: dx, z: dz, ptx, ptz };
}

function sensePack(pk, visIdle = 15, visAlert = 24) {
  let nearest = Infinity, nearestZ = null;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    const d = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
    if (d < nearest) { nearest = d; nearestZ = z; }
  }
  let canSee = false;
  if (nearestZ) {
    const dy = player.pos.y - nearestZ.y;
    const pUnder = player.pos.y < -0.9, zUnder = (nearestZ.y || 0) < -0.9;
    const vertical = dy < 7.5 && dy > -4 && pUnder === zUnder;
    const visRange = pk.state === 'idle' ? visIdle : visAlert;
    if (vertical && nearest < visRange && hasLOS(nearestZ.x, nearestZ.z, player.pos.x, player.pos.z)) canSee = true;
    if (!canSee && vertical && nearest < visRange + 6) {
      const stride = Math.max(1, Math.floor(pk.zombies.length / 6));
      let checked = 0;
      for (let i = 0; i < pk.zombies.length && checked < 6; i += stride) {
        const z = pk.zombies[i];
        if (z.dead) continue;
        checked++;
        const zy = z.y || 0;
        if ((player.pos.y < -0.9) !== (zy < -0.9)) continue;
        const d = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
        if (d < visRange && hasLOS(z.x, z.z, player.pos.x, player.pos.z)) { canSee = true; nearest = Math.min(nearest, d); break; }
      }
    }
    const pSpeed = Math.hypot(player.vel.x, player.vel.z);
    if (vertical && Math.abs(dy) < 2.8) {
      if ((pSpeed > 4.3 && nearest < 10.5) || (pSpeed > 0.8 && nearest < 6.2)) canSee = true;
    }
  }
  if (TEST_MODE && testBaitActive) {
    canSee = true;
  } else if (TEST_MODE && !testBaitActive) {
    canSee = false;
  }
  pk.sawPlayer = canSee;
  pk.nearestDist = nearest;
  pk.nearestY = nearestZ ? (nearestZ.y || 0) : 0;
  return canSee;
}

function updateFlowCarrier(carrier, tx, tz, targetY, dt) {
  if (!Number.isFinite(tx) || !Number.isFinite(tz)) {
    carrier.flowReady = false;
    return;
  }
  if (!Number.isFinite(carrier.aimX)) {
    carrier.aimX = tx; carrier.aimZ = tz;
  } else {
    const ak = 1 - Math.exp(-4.2 * dt);
    carrier.aimX += (tx - carrier.aimX) * ak;
    carrier.aimZ += (tz - carrier.aimZ) * ak;
  }
  carrier.flowTimer -= dt;
  const moved = !carrier.flowReady || Math.hypot(carrier.aimX - carrier.flowTargetX, carrier.aimZ - carrier.flowTargetZ) > 0.8;
  if (!carrier.flowReady || (carrier.flowTimer <= 0 && moved)) {
    if (computeFlowField(carrier, carrier.aimX, carrier.aimZ, targetY)) {
      carrier.flowTargetX = carrier.aimX; carrier.flowTargetZ = carrier.aimZ;
      carrier.flowTimer = 0.38; carrier.flowReady = true;
    }
  }
}

function updatePacksAndHordes(dt) {
  // 1) Update Hordes first (multi-pack virus swells)
  for (const h of hordes) {
    if (!updateHordeCentroid(h)) continue;
    h.stateT += dt;
    h.alertT = Math.max(0, h.alertT - dt);
    // Winding-down hordes peel outer packs off gradually while the rest sweep on.
    if (h.dissipating) {
      updateHordeDissipation(h, dt);
      if (!h.packs.length) continue;
    }

    // Aggregate senses across member packs (throttled per pack).
    let anySaw = false, nearest = Infinity, nearestY = 0;
    for (const pk of h.packs) {
      if (packAliveCount(pk) === 0) continue;
      pk.stateT += dt;
      pk.alertT = Math.max(0, pk.alertT - dt);
      pk.quietT = 0; pk.shedT = 0;
      if (pk.state !== 'aggressive') setPackState(pk, 'aggressive');
      pk.senseTimer -= dt;
      if (pk.senseTimer <= 0) {
        pk.senseTimer = 0.18 + rand() * 0.06;
        sensePack(pk, 22, 26);
      }
      if (pk.sawPlayer) anySaw = true;
      if (pk.nearestDist < nearest) { nearest = pk.nearestDist; nearestY = pk.nearestY; }
    }
    h.sawPlayer = anySaw;
    h.nearestDist = nearest;
    h.nearestY = nearestY;

    if (anySaw && !h.dissipating) {
      // Prey active & spotted! Virus swell locks onto the hunt and does NOT wind down.
      h.mode = 'hunting';
      h.loseT = 0;
      h.lastSeenX = player.pos.x; h.lastSeenY = player.pos.y; h.lastSeenZ = player.pos.z;
      h.swellT = Math.max(0, h.swellT - dt * 0.6);
      for (const g of h.laneSearchGoals) g.t = 0;
      const dx = h.lastSeenX - h.cx, dz = h.lastSeenZ - h.cz;
      const dl = Math.hypot(dx, dz);
      if (dl > 0.5) { h.sweepDirX = dx / dl; h.sweepDirZ = dz / dl; }
    } else if (!h.dissipating && (h.mode === 'hunting' || h.mode === 'searching')) {
      // Prey out of sight — search around last-known position (packs fan out per lane).
      h.mode = 'searching';
      h.loseT += dt;
      const gone = h.nearestDist > ZOMBIE_GIVEUP_DIST
        || (player.pos.y - h.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
      const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
      if (h.loseT > limit) {
        // Prey snuck away and confused the horde! Resume sweeping so normal
        // virus swell deactivation can occur over time.
        h.mode = 'sweeping';
        h.alertT = 0;
        h.loseT = 0;
        pickHordeSweepRoute(h, false);
      } else {
        for (let li = 0; li < 3; li++) {
          const g = h.laneSearchGoals[li];
          g.t -= dt;
          if (g.t <= 0) {
            g.t = ZOMBIE_SEARCH_RETARGET * (0.75 + rand() * 0.55);
            const a = rand() * Math.PI * 2;
            const r = Math.sqrt(rand()) * (ZOMBIE_SEARCH_RADIUS + 2.0);
            const pt = clampToMap(h.lastSeenX + Math.cos(a) * r, h.lastSeenZ + Math.sin(a) * r, 1.0);
            g.x = pt.x; g.z = pt.z; g.y = h.lastSeenY;
          }
        }
      }
    } else {
      // Sweeping mode: move relentlessly through map waypoints while the virus swell ticks down.
      if (h.dissipating) h.mode = 'sweeping';
      if (!h.debug && !h.dissipating) h.swellT += dt;
      if (!h.waypoints.length) pickHordeSweepRoute(h, false);
      const wp = h.waypoints[h.wpIdx];
      if (wp) {
        const dx = wp.x - h.cx, dz = wp.z - h.cz;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.5) { h.sweepDirX = dx / dist; h.sweepDirZ = dz / dist; }
        h.wpStuckT += dt;
        if (dist < 10.5 || h.wpStuckT > 18.0) {
          h.wpIdx = (h.wpIdx + 1) % h.waypoints.length;
          h.wpStuckT = 0;
          if (h.wpIdx === 0) pickHordeSweepRoute(h, false);
          else assignHordeLanes(h);
        }
      }
    }

    // Update at most 3 shared flow-field lanes for the whole horde.
    for (let li = 0; li < 3; li++) {
      const g = getHordeLaneGoal(h, li);
      updateFlowCarrier(h.lanes[li], g.x, g.z, g.y, dt);
    }
    for (const pk of h.packs) {
      pk.lastSeenX = h.lastSeenX; pk.lastSeenY = h.lastSeenY; pk.lastSeenZ = h.lastSeenZ;
    }
  }

  // 2) Update Independent Packs (not part of a horde)
  for (const pk of packs) {
    if (pk.horde) continue;
    const alive = updatePackCentroid(pk);
    if (!alive) continue;
    pk.stateT += dt;
    pk.alertT = Math.max(0, pk.alertT - dt);
    if (pk.hordeCooldown > 0) pk.hordeCooldown = Math.max(0, pk.hordeCooldown - dt);

    if (pk.state === 'idle') {
      pk.roamT -= dt;
      if (pk.roamKind === 'zombie' && pk.roamTarget && (pk.roamTarget.dead || pk.roamTarget.pack)) {
        pk.roamTarget = null; pk.roamT = 0;
      } else if (pk.roamKind === 'pack' && pk.roamTarget && (pk.roamTarget.horde || packAliveCount(pk.roamTarget) < PACK_MIN)) {
        pk.roamTarget = null; pk.roamT = 0;
      }
      if (pk.roamT <= 0 || (pk.roamKind === 'point' && !Number.isFinite(pk.roamGoalX))) {
        choosePackRoamGoal(pk);
      }
      if (pk.roamKind === 'zombie' && pk.roamTarget && !pk.roamTarget.dead) {
        pk.roamGoalX = pk.roamTarget.x; pk.roamGoalZ = pk.roamTarget.z; pk.roamGoalY = pk.roamTarget.y || 0;
      } else if (pk.roamKind === 'pack' && pk.roamTarget) {
        pk.roamGoalX = pk.roamTarget.cx; pk.roamGoalZ = pk.roamTarget.cz; pk.roamGoalY = pk.roamTarget.cy < -0.9 ? pk.roamTarget.cy : 0;
      }
    }

    pk.senseTimer -= dt;
    if (pk.senseTimer <= 0) {
      pk.senseTimer = 0.16 + rand() * 0.05;
      sensePack(pk, 15, 24);
    }

    if (pk.state === 'idle') {
      if (pk.alertT > 0 || pk.sawPlayer) {
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
        setPackState(pk, 'intrigued');
      }
    } else if (pk.state === 'intrigued') {
      if (pk.sawPlayer) {
        pk.interest += dt * 0.55;
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
      } else if (pk.alertT > 0) pk.interest += dt * 0.15;
      else pk.interest = Math.max(0, pk.interest - dt * 0.22);
      if (pk.stateT > 0.65 && pk.sawPlayer && (pk.nearestDist < 7.5 || pk.interest >= 0.65)) {
        setPackState(pk, 'aggressive');
        pk.searchT = 0;
        if (pk.nearestDist < 26) playZombieGroan(Math.max(4, pk.nearestDist * 0.4), 0.35);
      } else if (!pk.sawPlayer && pk.alertT <= 0 && pk.stateT > 5.5) {
        setPackState(pk, 'idle');
      }
    } else if (pk.state === 'aggressive') {
      if (pk.sawPlayer) {
        pk.loseT = 0; pk.interest = 1; pk.searchT = 0;
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
      } else {
        pk.loseT += dt;
        const gone = pk.nearestDist > ZOMBIE_GIVEUP_DIST
          || (player.pos.y - pk.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
        const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
        if (pk.loseT > limit) {
          pk.alertT = 0;
          setPackState(pk, 'idle');
        } else {
          pk.searchT -= dt;
          if (pk.searchT <= 0) {
            pk.searchT = ZOMBIE_SEARCH_RETARGET * (0.7 + rand() * 0.6);
            const a = rand() * Math.PI * 2;
            const r = Math.sqrt(rand()) * ZOMBIE_SEARCH_RADIUS;
            const pt = clampToMap(pk.lastSeenX + Math.cos(a) * r, pk.lastSeenZ + Math.sin(a) * r, 0.8);
            pk.searchGoalX = pt.x; pk.searchGoalZ = pt.z; pk.searchGoalY = pk.lastSeenY;
          }
        }
      }
    }

    // Inactivity edge-shedding: idle packs slowly lose their outermost / trailing
    // members one by one ("like sheep caught in the middle moving without thought").
    if (pk.state === 'idle' && !pk.debug && pk.natural) {
      pk.quietT += dt;
      if (pk.quietT >= PACK_SHED_START) {
        pk.shedT += dt;
        if (pk.shedT >= PACK_SHED_INTERVAL) {
          pk.shedT = 0;
          shedOneFromPack(pk);
        }
      }
    } else {
      pk.quietT = 0;
      pk.shedT = 0;
    }

    let tx, tz, targetY;
    if (pk.state === 'aggressive') {
      if (pk.sawPlayer) { tx = pk.lastSeenX; tz = pk.lastSeenZ; targetY = pk.lastSeenY; }
      else { tx = pk.searchGoalX; tz = pk.searchGoalZ; targetY = pk.searchGoalY ?? pk.lastSeenY; }
    } else if (pk.state === 'intrigued') {
      tx = pk.lastSeenX; tz = pk.lastSeenZ; targetY = pk.lastSeenY;
    } else {
      tx = pk.roamGoalX; tz = pk.roamGoalZ; targetY = pk.roamGoalY ?? 0;
    }
    updateFlowCarrier(pk, tx, tz, targetY, dt);
  }
}

// ---------------------------------------------------------------- spatial pack & horde organization
function rebuildHordeGrid() {
  const cell = HORDE_GRID_CELL;
  const b = bounds;
  const cols = Math.max(1, Math.ceil((b.maxX - b.minX) / cell));
  const rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / cell));
  if (cols !== hordeCols || rows !== hordeRows || !hordeHead) {
    hordeCols = cols; hordeRows = rows;
    hordeHead = new Int32Array(cols * rows);
  }
  hordeHead.fill(-1);
  if (!hordeNext || hordeNext.length < zombies.length) {
    hordeNext = new Int32Array(Math.max(256, zombies.length * 2));
  }
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (z.dead) continue;
    let cx = Math.floor((z.x - b.minX) / cell);
    let cz = Math.floor((z.z - b.minZ) / cell);
    if (cx < 0) cx = 0; else if (cx >= cols) cx = cols - 1;
    if (cz < 0) cz = 0; else if (cz >= rows) cz = rows - 1;
    const ci = cz * cols + cx;
    hordeNext[i] = hordeHead[ci];
    hordeHead[ci] = i;
  }
}

function forHordeNeighbors(i, radius, cb) {
  const z = zombies[i];
  if (!z) return;
  const b = bounds, cell = HORDE_GRID_CELL;
  let cx = Math.floor((z.x - b.minX) / cell);
  let cz = Math.floor((z.z - b.minZ) / cell);
  if (cx < 0) cx = 0; else if (cx >= hordeCols) cx = hordeCols - 1;
  if (cz < 0) cz = 0; else if (cz >= hordeRows) cz = hordeRows - 1;
  const r2 = radius * radius;
  for (let dz = -1; dz <= 1; dz++) {
    const iz = cz + dz;
    if (iz < 0 || iz >= hordeRows) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const ix = cx + dx;
      if (ix < 0 || ix >= hordeCols) continue;
      for (let j = hordeHead[iz * hordeCols + ix]; j !== -1; j = hordeNext[j]) {
        if (j === i) continue;
        const o = zombies[j];
        if (!o || o.dead) continue;
        const ox = o.x - z.x, oz = o.z - z.z;
        const d2 = ox * ox + oz * oz;
        if (d2 <= r2) cb(j, o, Math.sqrt(d2));
      }
    }
  }
}

// Shed the single outermost / trailing living member from an idle pack.
// It cannot immediately rejoin this same pack, but another pack can adopt it right away.
function shedOneFromPack(pk) {
  let farZ = null, farD2 = -1, aliveN = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    aliveN++;
    const dx = z.x - pk.cx, dz = z.z - pk.cz;
    const d2 = dx * dx + dz * dz;
    if (d2 > farD2) { farD2 = d2; farZ = z; }
  }
  if (!farZ) return null;
  const idx = pk.zombies.indexOf(farZ);
  if (idx >= 0) pk.zombies.splice(idx, 1);
  if (farZ.ladderRole) releaseLadderRole(farZ, true);
  farZ.pack = null;
  farZ.shedPackId = pk.id;
  farZ.shedCooldown = PACK_REJOIN_COOLDOWN;
  farZ.formCooldown = 0; // free to be adopted or cluster with other loners
  farZ.senseTimer = 0;
  farZ.sawPlayer = false;
  farZ.state = 'idle';
  farZ.stateT = 0;
  // Bias its wander gently outward away from the pack it just peeled off from.
  const dx = farZ.x - pk.cx, dz = farZ.z - pk.cz;
  const a = (dx * dx + dz * dz > 0.1) ? Math.atan2(dz, dx) + (rand() - 0.5) * 1.1 : rand() * Math.PI * 2;
  farZ.wanderX = Math.cos(a); farZ.wanderZ = Math.sin(a);
  farZ.wanderT = 2.0 + rand() * 3.0;
  if (aliveN - 1 >= PACK_MIN) assignPackSlots(pk);
  return farZ;
}

function dissolvePack(pk) {
  if (pk.horde) {
    const h = pk.horde;
    clearHordeLadder(h);
    const idx = h.packs.indexOf(pk);
    if (idx >= 0) h.packs.splice(idx, 1);
    pk.horde = null;
  }
  for (const z of pk.zombies) if (z.ladderRole) releaseLadderRole(z, true);
  for (const z of pk.zombies) {
    if (z.pack === pk) z.pack = null;
    if (!z.dead) {
      z.senseTimer = 0;
      z.sawPlayer = false;
      z.stateT = 0;
      z.shedPackId = pk.id;
      z.shedCooldown = PACK_REJOIN_COOLDOWN;
      z.formCooldown = PACK_DISSOLVE_FORM_CD;
      if (z.state === 'idle') scatterZombieIdle(z);
    }
  }
  pk.zombies.length = 0;
}

function setPackPointGoal(pk, cx, cz, angle, dist, y) {
  pk.roamTarget = null; pk.roamKind = 'point';
  const pt = clampToMap(cx + Math.cos(angle) * dist, cz + Math.sin(angle) * dist, 1.2);
  pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z; pk.roamGoalY = y;
  pk.roamT = 6.5 + rand() * 3.5;
  pk.flowReady = false; pk.flowTimer = 0;
}

function dissolveHorde(h) {
  clearHordeLadder(h);
  updateHordeCentroid(h);
  const baseA = rand() * Math.PI * 2;
  const count = Math.max(1, h.packs.length);
  for (let i = 0; i < h.packs.length; i++) {
    const pk = h.packs[i];
    pk.horde = null;
    pk.lane = 0;
    pk.hordeCooldown = HORDE_REFORM_COOLDOWN;
    pk.quietT = 0; pk.shedT = 0;
    pk.aimX = NaN; pk.aimZ = NaN;
    pk.flowReady = false; pk.flowTimer = 0;
    pk.sawPlayer = false; pk.alertT = 0; pk.nearestDist = Infinity;
    setPackState(pk, 'idle');
    // Send dispersing packs outward in different directions so the dying swell spreads out.
    const a = baseA + (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    setPackPointGoal(pk, pk.cx, pk.cz, a, 16 + rand() * 14, pk.cy < -0.9 ? pk.cy : 0);
  }
  h.packs.length = 0;
  h.dissipating = false;
}

// Detach one pack from a dissipating horde as a normal idle pack drifting
// outward. Released packs keep a reformation cooldown and later idle-shed
// individual members, so the horde thins out layer by layer.
function releasePackFromHorde(h, pk) {
  const idx = h.packs.indexOf(pk);
  if (idx >= 0) h.packs.splice(idx, 1);
  for (const z of pk.zombies) if (z.ladderRole) releaseLadderRole(z, true);
  pk.horde = null;
  pk.lane = 0;
  pk.hordeCooldown = HORDE_REFORM_COOLDOWN;
  pk.quietT = 0; pk.shedT = 0;
  pk.aimX = NaN; pk.aimZ = NaN;
  pk.flowReady = false; pk.flowTimer = 0;
  pk.sawPlayer = false; pk.alertT = 0; pk.nearestDist = Infinity;
  setPackState(pk, 'idle');
  for (const z of pk.zombies) {
    if (z.dead) continue;
    z.sawPlayer = false; z.alertT = 0; z.loseT = 0; z.searchT = 0;
  }
  const dx = pk.cx - h.cx, dz = pk.cz - h.cz;
  const dist = Math.hypot(dx, dz);
  const a = dist > 0.4 ? Math.atan2(dz, dx) + (rand() - 0.5) * 0.6 : rand() * Math.PI * 2;
  setPackPointGoal(pk, pk.cx, pk.cz, a, 9 + rand() * 11, pk.cy < -0.9 ? pk.cy : 0);
}

function startHordeDissipation(h) {
  if (!h || h.dissipating) return;
  h.dissipating = true;
  h.dissipateT = 0;
  h.dissipateReleased = 0;
  const count = Math.max(1, h.packs.length);
  h.dissipateInterval = Math.max(
    HORDE_DISSIPATE_MIN_INTERVAL,
    Math.min(HORDE_DISSIPATE_MAX_INTERVAL, HORDE_DISSIPATE_TARGET / count),
  );
  h.dissipateNextT = h.dissipateInterval;
  clearHordeLadder(h);
  h.mode = 'sweeping';
  h.loseT = 0;
  if (!h.waypoints.length) pickHordeSweepRoute(h, false);
}

function updateHordeDissipation(h, dt) {
  if (!h.dissipating || !h.packs.length) return;
  h.dissipateT += dt;
  h.dissipateNextT -= dt;
  if (h.dissipateNextT > 0) return;
  // Peel off the farthest outer pack first so the edges crumble inward.
  let pickIdx = 0, maxD2 = -1;
  for (let i = 0; i < h.packs.length; i++) {
    const pk = h.packs[i];
    const dx = pk.cx - h.cx, dz = pk.cz - h.cz;
    const d2 = dx * dx + dz * dz;
    if (d2 > maxD2) { maxD2 = d2; pickIdx = i; }
  }
  const pk = h.packs[pickIdx];
  releasePackFromHorde(h, pk);
  h.dissipateReleased++;
  if (h.packs.length) assignHordeLanes(h);
  h.dissipateNextT = h.dissipateInterval * (0.85 + rand() * 0.3);
  if (!h.packs.length) h.dissipateNextT = Infinity;
}

function addPackToHorde(h, pk) {
  if (!h || h.dissipating || !pk || pk.horde === h) return;
  if (pk.horde) {
    const old = pk.horde;
    const idx = old.packs.indexOf(pk);
    if (idx >= 0) old.packs.splice(idx, 1);
  }
  pk.horde = h;
  pk.hordeCooldown = 0;
  pk.quietT = 0; pk.shedT = 0;
  h.packs.push(pk);
  const pkHot = pk.state === 'aggressive' || pk.alertT > 0;
  setPackState(pk, 'aggressive');
  if (pkHot && h.mode === 'sweeping' && pk.sawPlayer) {
    alertHorde(h, pk.lastSeenX, pk.lastSeenZ, { y: pk.lastSeenY, aggressive: true });
  }
  assignHordeLanes(h);
}

function mergeHordes(base, other) {
  if (!base || !other || base === other) return;
  clearHordeLadder(base);
  clearHordeLadder(other);
  base.debug = base.debug || other.debug;
  base.natural = base.natural && other.natural;
  base.alertT = Math.max(base.alertT, other.alertT);
  base.swellT = Math.min(base.swellT, other.swellT);
  base.swellDuration = Math.max(base.swellDuration, other.swellDuration);
  if (other.mode === 'hunting' && base.mode !== 'hunting') {
    base.mode = 'hunting';
    base.lastSeenX = other.lastSeenX; base.lastSeenY = other.lastSeenY; base.lastSeenZ = other.lastSeenZ;
    base.loseT = 0;
  } else if (other.mode === 'searching' && base.mode === 'sweeping') {
    base.mode = 'searching';
    base.lastSeenX = other.lastSeenX; base.lastSeenY = other.lastSeenY; base.lastSeenZ = other.lastSeenZ;
    base.loseT = other.loseT;
  }
  for (const pk of other.packs) {
    pk.horde = base;
    base.packs.push(pk);
  }
  other.packs.length = 0;
  updateHordeCentroid(base);
  assignHordeLanes(base);
}

function formHordeFromPacks(packList, opts = {}) {
  if (packList.length < HORDE_MIN_PACKS && !opts.debug) return null;
  const h = createHorde(opts);
  let sawAny = false, hotPack = null;
  for (const pk of packList) {
    pk.horde = h;
    pk.hordeCooldown = 0;
    pk.quietT = 0; pk.shedT = 0;
    h.packs.push(pk);
    if (pk.sawPlayer || pk.state === 'aggressive') {
      if (pk.sawPlayer) sawAny = true;
      if (!hotPack || pk.sawPlayer) hotPack = pk;
    }
    setPackState(pk, 'aggressive');
  }
  updateHordeCentroid(h);
  pickHordeSweepRoute(h, !!opts.biasPlayer);
  if (sawAny && hotPack) {
    h.mode = 'hunting';
    h.lastSeenX = hotPack.lastSeenX; h.lastSeenY = hotPack.lastSeenY; h.lastSeenZ = hotPack.lastSeenZ;
    h.loseT = 0;
  }
  if (!opts.silent && !DEMO && !TEST_MODE) {
    const d = Math.hypot(player.pos.x - h.cx, player.pos.z - h.cz);
    if (d < 85) sfx.hordeSwell();
  }
  return h;
}

function joinPack(pk, z) {
  if (!pk || !z || z.pack === pk) return false;
  if (packAliveCount(pk) >= PACK_CAP) return false;
  if (z.shedCooldown > 0 && z.shedPackId === pk.id) return false;
  const zr = stateRank(z.state), pr = stateRank(pk.state);
  z.pack = pk;
  const slotIdx = pk.zombies.length;
  z.slotA = slotIdx * 2.39996323;
  z.slotR = 0.55 + ((slotIdx * 0.61803398875) % 1) * 1.25;
  pk.zombies.push(z);
  z.senseTimer = 0;
  z.shedCooldown = 0; z.shedPackId = 0; z.formCooldown = 0;
  pk.quietT = 0; pk.shedT = 0;
  if (pk.horde) {
    z.state = 'aggressive'; z.stateT = 0; z.interest = 1; z.loseT = 0;
    if (z.sawPlayer || z.state === 'aggressive') {
      alertHorde(pk.horde, z.lastSeenX, z.lastSeenZ, { y: z.lastSeenY, aggressive: true });
    }
  } else if (zr > pr) {
    pk.state = z.state; pk.stateT = 0;
    pk.flowReady = false; pk.flowTimer = 0; pk.senseTimer = 0;
    pk.lastSeenX = z.lastSeenX; pk.lastSeenY = z.lastSeenY; pk.lastSeenZ = z.lastSeenZ;
    pk.alertT = Math.max(pk.alertT, z.alertT);
    pk.interest = pk.state === 'aggressive' ? 1 : Math.max(0.15, z.interest || 0);
    if (pk.state === 'aggressive') pk.loseT = 0;
    for (const m of pk.zombies) {
      if (m.dead) continue;
      m.state = pk.state; m.stateT = 0;
    }
  } else {
    z.state = pk.state; z.stateT = 0;
    if (pk.state === 'aggressive') { z.interest = 1; z.loseT = 0; z.alertT = Math.max(z.alertT, pk.alertT); }
    else if (pk.state === 'intrigued') { z.loseT = 0; z.alertT = Math.max(z.alertT, pk.alertT); }
  }
  return true;
}

function formSinglePackFrom(indices, opts = {}) {
  if (indices.length < PACK_MIN && !opts.allowSmall) return null;
  let bestRank = -1, bestState = 'idle', leader = null, bestAlert = 0, bestInterest = 0;
  for (const i of indices) {
    const z = zombies[i];
    if (!z || z.dead) continue;
    const r = stateRank(z.state);
    if (r > bestRank || (r === bestRank && z.alertT > bestAlert)) {
      bestRank = r; bestState = z.state; leader = z;
    }
    if (z.alertT > bestAlert) bestAlert = z.alertT;
    if ((z.interest || 0) > bestInterest) bestInterest = z.interest || 0;
  }
  const pk = createPack({ natural: opts.natural !== false, debug: !!opts.debug });
  pk.state = bestState; pk.stateT = 0; pk.alertT = bestAlert;
  pk.interest = bestState === 'aggressive' ? 1 : (bestState === 'intrigued' ? Math.max(0.15, Math.min(0.8, bestInterest)) : 0);
  pk.loseT = 0; pk.roamT = 0; pk.flowReady = false; pk.flowTimer = 0; pk.senseTimer = 0;
  if (leader) {
    pk.lastSeenX = leader.lastSeenX; pk.lastSeenY = leader.lastSeenY; pk.lastSeenZ = leader.lastSeenZ;
    pk.searchGoalX = leader.searchGoalX; pk.searchGoalZ = leader.searchGoalZ;
  }
  for (const i of indices) {
    const z = zombies[i];
    if (!z || z.dead) continue;
    z.pack = pk; pk.zombies.push(z);
    z.state = bestState; z.stateT = 0; z.senseTimer = 0;
    z.shedCooldown = 0; z.shedPackId = 0; z.formCooldown = 0;
    if (bestState === 'aggressive') { z.interest = 1; z.loseT = 0; }
  }
  assignPackSlots(pk);
  updatePackCentroid(pk);
  return pk;
}

// Split a large spatial cluster of loners into clean packs respecting PACK_MIN..PACK_CAP (6..12).
function formPacksFromCluster(indices) {
  if (indices.length < PACK_MIN) return [];
  if (indices.length <= PACK_CAP) {
    const pk = formSinglePackFrom(indices);
    return pk ? [pk] : [];
  }
  // Sort spatially around cluster centroid so each slice is a compact spatial group.
  let cx = 0, cz = 0;
  for (const i of indices) { cx += zombies[i].x; cz += zombies[i].z; }
  cx /= indices.length; cz /= indices.length;
  const sorted = [...indices].sort((a, b) =>
    Math.atan2(zombies[a].z - cz, zombies[a].x - cx) - Math.atan2(zombies[b].z - cz, zombies[b].x - cx));
  const numPacks = Math.floor(sorted.length / PACK_MIN);
  const targetPacks = Math.max(1, Math.min(numPacks, Math.ceil(sorted.length / PACK_CAP)));
  const created = [];
  let cursor = 0;
  for (let p = 0; p < targetPacks; p++) {
    const remaining = sorted.length - cursor;
    const packsLeft = targetPacks - p;
    const size = Math.min(PACK_CAP, Math.ceil(remaining / packsLeft));
    if (size < PACK_MIN) break;
    const pk = formSinglePackFrom(sorted.slice(cursor, cursor + size));
    if (pk) created.push(pk);
    cursor += size;
  }
  return created;
}

function organizeHordes() {
  // 0) Clean up dead zombie references inside packs, dissolve packs below PACK_MIN (6).
  const deadPacks = [];
  for (const pk of packs) {
    const n = packAliveCount(pk);
    if (!n) {
      if (pk.horde) {
        const idx = pk.horde.packs.indexOf(pk);
        if (idx >= 0) pk.horde.packs.splice(idx, 1);
        pk.horde = null;
      }
      deadPacks.push(pk);
    } else if (!pk.debug && pk.natural && n < PACK_MIN) {
      deadPacks.push(pk);
    }
  }
  if (deadPacks.length) {
    for (const pk of deadPacks) dissolvePack(pk);
    packs = packs.filter((pk) => !deadPacks.includes(pk));
  }

  // 1) Horde lifecycle: wind down natural virus swells once swellDuration expires
  //    (only while sweeping — never while hunting/searching active prey) OR when
  //    attrition drops a horde below HORDE_MIN_PACKS (3). Rather than snapping
  //    apart all at once, enter a dissipating phase that peels outer packs away
  //    one at a time while the remaining horde keeps sweeping.
  const endingHordes = [];
  for (const h of hordes) {
    h.packs = h.packs.filter((pk) => packAliveCount(pk) > 0);
    const livingP = h.packs.length;
    if (livingP === 0) {
      endingHordes.push(h);
    } else if (!h.dissipating && !h.debug && livingP < HORDE_MIN_PACKS) {
      startHordeDissipation(h);
    } else if (!h.dissipating && !h.debug && h.natural && h.mode === 'sweeping' && h.swellT >= h.swellDuration) {
      startHordeDissipation(h);
    }
  }
  if (endingHordes.length) {
    for (const h of endingHordes) {
      clearHordeLadder(h);
      h.packs.length = 0;
      h.dissipating = false;
    }
    hordes = hordes.filter((h) => !endingHordes.includes(h));
  }

  for (const pk of packs) updatePackCentroid(pk);
  for (const h of hordes) updateHordeCentroid(h);
  rebuildHordeGrid();

  // 2) Pack adoption: packs below PACK_CAP (12) absorb nearby loners.
  //    A zombie shed from pack P cannot rejoin P during its cooldown,
  //    but ANY other pack with room can adopt it immediately!
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || z.dead || z.pack) continue;
    let bestPk = null, bestD = PACK_RECRUIT_DIST;
    forHordeNeighbors(i, PACK_RECRUIT_DIST, (j, o, d) => {
      const pk = o.pack;
      if (!pk || d >= bestD) return;
      if (z.shedCooldown > 0 && z.shedPackId === pk.id) return;
      if (packAliveCount(pk) >= PACK_CAP) return;
      bestD = d; bestPk = pk;
    });
    if (bestPk) joinPack(bestPk, z);
  }

  // 3) Spontaneous Pack formation: connected clusters of PACK_MIN (6+) loners
  //    form spatially coherent Packs (capped at PACK_CAP = 12 each).
  const visited = new Uint8Array(zombies.length);
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || z.dead || z.pack || z.formCooldown > 0 || visited[i]) continue;
    visited[i] = 1;
    const comp = [i];
    for (let qi = 0; qi < comp.length; qi++) {
      forHordeNeighbors(comp[qi], PACK_FORM_LINK, (j, o) => {
        if (!visited[j] && !o.dead && !o.pack && o.formCooldown <= 0) {
          visited[j] = 1; comp.push(j);
        }
      });
    }
    if (comp.length >= PACK_MIN) formPacksFromCluster(comp);
  }

  // 4) Horde merging: two active hordes whose packs come within HORDE_MERGE_DIST combine.
  if (hordes.length > 1) {
    const mergedAway = new Set();
    for (let a = 0; a < hordes.length; a++) {
      const ha = hordes[a];
      if (mergedAway.has(ha) || ha.dissipating) continue;
      for (let b = a + 1; b < hordes.length; b++) {
        const hb = hordes[b];
        if (mergedAway.has(hb) || hb.dissipating) continue;
        let close = false;
        for (const pa of ha.packs) {
          for (const pb of hb.packs) {
            const d = Math.hypot(pa.cx - pb.cx, pa.cz - pb.cz);
            if (d <= HORDE_MERGE_DIST) { close = true; break; }
          }
          if (close) break;
        }
        if (close) {
          if (hordeAliveCount(ha) >= hordeAliveCount(hb)) {
            mergeHordes(ha, hb); mergedAway.add(hb);
          } else {
            mergeHordes(hb, ha); mergedAway.add(ha); break;
          }
        }
      }
    }
    if (mergedAway.size) hordes = hordes.filter((h) => !mergedAway.has(h));
  }

  // 5) Horde pack-absorption: an active sweeping/hunting horde absorbs any
  //    nearby independent pack (respecting hordeCooldown).
  if (hordes.length) {
    for (const pk of packs) {
      if (pk.horde || pk.hordeCooldown > 0 || packAliveCount(pk) < PACK_MIN) continue;
      let bestH = null, bestD = HORDE_LINK_DIST;
      for (const h of hordes) {
        if (h.dissipating) continue; // dying hordes don't recruit fresh packs
        for (const hp of h.packs) {
          const d = Math.hypot(pk.cx - hp.cx, pk.cz - hp.cz);
          if (d < bestD) { bestD = d; bestH = h; }
        }
      }
      if (bestH) addPackToHorde(bestH, pk);
    }
  }

  // 6) Spontaneous Horde formation: 3+ independent packs within proximity
  //    lock together into an aggressive sweeping Horde!
  const freePacks = packs.filter((pk) => !pk.horde && pk.hordeCooldown <= 0 && packAliveCount(pk) >= PACK_MIN);
  const fn = freePacks.length;
  if (fn >= HORDE_MIN_PACKS) {
    const parent = new Int32Array(fn);
    for (let i = 0; i < fn; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    const pkIdx = new Map();
    freePacks.forEach((pk, i) => pkIdx.set(pk, i));
    // Link by centroid proximity
    for (let a = 0; a < fn; a++) {
      for (let b = a + 1; b < fn; b++) {
        const d = Math.hypot(freePacks[a].cx - freePacks[b].cx, freePacks[a].cz - freePacks[b].cz);
        if (d <= HORDE_LINK_DIST) union(a, b);
      }
    }
    // Also link by member-to-member contact within HORDE_TOUCH_DIST
    for (let i = 0; i < zombies.length; i++) {
      const z = zombies[i];
      if (!z || z.dead || !z.pack) continue;
      const ai = pkIdx.get(z.pack);
      if (ai === undefined) continue;
      forHordeNeighbors(i, HORDE_TOUCH_DIST, (j, o) => {
        if (!o.pack) return;
        const bi = pkIdx.get(o.pack);
        if (bi !== undefined && bi !== ai) union(ai, bi);
      });
    }
    const groups = new Map();
    for (let i = 0; i < fn; i++) {
      const r = find(i);
      let arr = groups.get(r);
      if (!arr) { arr = []; groups.set(r, arr); }
      arr.push(freePacks[i]);
    }
    for (const arr of groups.values()) {
      if (arr.length >= HORDE_MIN_PACKS) {
        formHordeFromPacks(arr, { natural: true, debug: false });
      }
    }
  }
}

function updateHordeOrganization(dt) {
  hordeTickT -= dt;
  if (hordeTickT > 0) return;
  hordeTickT = HORDE_TICK;
  organizeHordes();
}

function triggerSwarmDebugUI() {
  if (mode === 'dead') { resetGame(); mode = 'menu'; }
  const r = triggerDebugSwarm(100);
  if (mode !== 'playing') {
    if (touchUI) {
      setOverlay(false);
      mode = 'playing';
    } else if (mode === 'menu' || mode === 'paused') {
      try { const pr = canvas.requestPointerLock(); if (pr && pr.catch) pr.catch(() => {}); } catch { /* ignore */ }
    }
  }
  return r;
}

function triggerDebugSwarm(count = 100, opts = {}) {
  // Spawns `count` zombies partitioned into spatial Packs (<= PACK_CAP = 12)
  // and united into a multi-pack sweeping/hunting Horde.
  const debug = opts.debug !== false;
  const natural = opts.natural ?? !debug;
  const spots = (world.zombieSpawns && world.zombieSpawns.length) ? world.zombieSpawns : [{ x: player.pos.x, z: player.pos.z }];
  const hpVal = 100;
  const spotCount = Math.max(1, spots.length);
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const spawned = [];
  let created = 0, attempts = 0;
  const maxAttempts = count * 140 + 600;
  while (created < count && attempts < maxAttempts) {
    attempts++;
    let x, z;
    if ((attempts % 3) !== 0 && attempts < count * 24) {
      const s = spots[(rand() * spotCount) | 0];
      const ring = Math.floor(attempts / spotCount);
      const a = rand() * Math.PI * 2;
      const r = ring === 0 ? rand() * 1.4 : 1.2 + rand() * Math.min(16, 1.5 + ring * 2.0);
      x = s.x + Math.cos(a) * r; z = s.z + Math.sin(a) * r;
    } else {
      const a = rand() * Math.PI * 2;
      const r = 8 + rand() * Math.min(58, Math.max(18, span * 0.44));
      x = player.pos.x + Math.cos(a) * r; z = player.pos.z + Math.sin(a) * r;
    }
    x = Math.max(bounds.minX + 0.8, Math.min(bounds.maxX - 0.8, x));
    z = Math.max(bounds.minZ + 0.8, Math.min(bounds.maxZ - 0.8, z));
    if (!pointFree(x, z, ZOMBIE_COLLIDE_R + 0.04)) continue;
    if (!zombieSpotFree(x, z, ZOMBIE_SEP_DIST * 0.84)) continue;
    const zb = createZombie(x, z, hpVal, null);
    zb.debug = debug;
    spawned.push(zb);
    created++;
  }
  // Group spawned zombies into balanced spatial packs (each within PACK_MIN..PACK_CAP = 6..12).
  spawned.sort((a, b) =>
    Math.atan2(a.z - player.pos.z, a.x - player.pos.x) - Math.atan2(b.z - player.pos.z, b.x - player.pos.x));
  const createdPacks = [];
  const numPacks = Math.max(1, Math.ceil(spawned.length / PACK_CAP));
  let cursor = 0;
  for (let p = 0; p < numPacks && cursor < spawned.length; p++) {
    const remaining = spawned.length - cursor;
    const packsLeft = numPacks - p;
    const size = Math.min(PACK_CAP, Math.ceil(remaining / packsLeft));
    const slice = spawned.slice(cursor, cursor + size);
    cursor += size;
    const pk = createPack({ debug, natural });
    for (const zb of slice) {
      zb.pack = pk;
      pk.zombies.push(zb);
    }
    assignPackSlots(pk);
    updatePackCentroid(pk);
    createdPacks.push(pk);
  }
  const swellDuration = opts.swellDuration ?? (TEST_MODE ? 18.0 : HORDE_SWELL_MIN + rand() * (HORDE_SWELL_MAX - HORDE_SWELL_MIN));
  const horde = formHordeFromPacks(createdPacks, {
    debug, natural, silent: !!opts.silent, biasPlayer: true, swellDuration,
  });
  if (horde) {
    alertHorde(horde, player.pos.x, player.pos.z, { aggressive: true, duration: 12, y: player.pos.y });
    for (let li = 0; li < 3; li++) {
      const g = getHordeLaneGoal(horde, li);
      flowComputesLeft = Math.max(flowComputesLeft, 3);
      if (computeFlowField(horde.lanes[li], g.x, g.z, g.y)) {
        horde.lanes[li].flowTargetX = g.x; horde.lanes[li].flowTargetZ = g.z;
        horde.lanes[li].flowReady = true; horde.lanes[li].flowTimer = 0.35;
      }
    }
  }
  updateHUD(true);
  let total = 0;
  for (const z of zombies) if (!z.dead) total++;
  return { created, horde, swarm: horde, packs: createdPacks.length, total };
}

// Player noise events feed both the HUD sound gauge and zombie alerting.
// Radius is in metres (how far the sound carries); sneak-scaled radii stay tiny.
function emitNoise(radius, opts = {}, x = player.pos.x, z = player.pos.z) {
  if (!(radius > 0)) return false;
  soundPulse = Math.min(1, Math.max(soundPulse, radius / NOISE_GAUGE_RADIUS));
  return alertZombies(x, z, radius, opts);
}

// In a close crowd hundreds of zombies would otherwise fire overlapping
// WebAudio groans every frame, which itself can tank FPS. Throttle globally.
let lastZombieGroanAt = -99;
function playZombieGroan(dist, minGap = 0.30) {
  if (elapsed - lastZombieGroanAt < minGap) return;
  lastZombieGroanAt = elapsed;
  sfx.groan(dist);
}

function updateStealthHUD() {
  if (!soundFill || !interestFill) return;
  const pct = Math.round(Math.max(0, Math.min(1, soundLevel)) * 100);
  let sTxt = 'QUIET';
  if (moveSneak) sTxt = 'SNEAKING';
  else if (pct >= 75) sTxt = 'DEAFENING';
  else if (pct >= 45) sTxt = 'LOUD';
  else if (pct >= 18) sTxt = 'SOFT';
  if (pct !== lastSoundPct) { soundFill.style.width = `${pct}%`; lastSoundPct = pct; }
  if (sTxt !== lastSoundTxt) { soundState.textContent = sTxt; lastSoundTxt = sTxt; }

  let maxInterest = 0, aggro = 0, curious = 0, stirring = 0;
  for (const h of hordes) {
    if (hordeAliveCount(h) === 0) continue;
    if (h.mode === 'hunting' || h.mode === 'searching') { aggro++; maxInterest = 1; }
    else {
      // Sweeping horde not yet aware of the player — show simmering tension.
      if (h.nearestDist < 36) {
        curious++;
        if (maxInterest < 0.55) maxInterest = 0.55;
      }
    }
  }
  for (const pk of packs) {
    if (pk.horde || packAliveCount(pk) === 0) continue;
    if (pk.state === 'aggressive') { aggro++; maxInterest = 1; }
    else if (pk.state === 'intrigued') {
      curious++;
      const v = Math.min(0.8, 0.3 + Math.min(1, pk.interest || 0) * 0.5);
      if (v > maxInterest) maxInterest = v;
    } else if (pk.alertT > 0) {
      stirring++;
      if (maxInterest < 0.2) maxInterest = 0.2;
    }
  }
  // Lone zombies have individual interest/state too.
  for (const z of zombies) {
    if (z.dead || z.pack) continue;
    if (z.state === 'aggressive') { aggro++; maxInterest = 1; }
    else if (z.state === 'intrigued') {
      curious++;
      const v = Math.min(0.8, 0.3 + Math.min(1, z.interest || 0) * 0.5);
      if (v > maxInterest) maxInterest = v;
    } else if (z.alertT > 0) {
      stirring++;
      if (maxInterest < 0.2) maxInterest = 0.2;
    }
  }
  const ipct = Math.round(maxInterest * 100);
  const iTxt = aggro > 0 ? 'HUNTING' : curious > 0 ? 'CURIOUS' : stirring > 0 ? 'STIRRING' : 'UNAWARE';
  if (ipct !== lastInterestPct) { interestFill.style.width = `${ipct}%`; lastInterestPct = ipct; }
  if (iTxt !== lastInterestTxt) { interestState.textContent = iTxt; lastInterestTxt = iTxt; }
}

function setZombieState(z, state) {
  if (z.state === state) return;
  z.state = state;
  z.stateT = 0;
  if (state === 'intrigued') {
    z.interest = Math.min(z.interest || 0, 0.15);
    z.loseT = 0;
  } else if (state === 'aggressive') {
    z.interest = 1;
    z.loseT = 0;
    z.searchT = 0;
  } else if (state === 'idle') {
    z.interest = 0;
    z.alertT = 0;
    z.loseT = 0;
    z.senseTimer = 0;
    z.lookT = 1.2 + rand() * 2.8;
    z.lookTarget = z.face + (rand() - 0.5) * 2.0;
    scatterZombieIdle(z);
  }
}

// Per-zombie mind for lone (non-horde) zombies: each one sees, gets curious,
// hunts and gives up entirely on its own schedule, independent of the pack.
function updateSoloMind(z, dt) {
  z.senseTimer -= dt;
  if (z.senseTimer <= 0) {
    z.senseTimer = 0.16 + rand() * 0.05;
    const dx = player.pos.x - z.x, dz = player.pos.z - z.z;
    const dist = Math.hypot(dx, dz);
    const dy = player.pos.y - z.y;
    const sameLevel = (player.pos.y < -0.9) === ((z.y || 0) < -0.9);
    const vertical = dy < 7.5 && dy > -4 && sameLevel;
    const visRange = z.state === 'idle' ? 15 : 24;
    let canSee = vertical && dist < visRange && hasLOS(z.x, z.z, player.pos.x, player.pos.z);
    if (!canSee && vertical && Math.abs(dy) < 2.8) {
      const pSpeed = Math.hypot(player.vel.x, player.vel.z);
      if ((pSpeed > 4.3 && dist < 10.5) || (pSpeed > 0.8 && dist < 6.2)) canSee = true;
    }
    z.sawPlayer = canSee;
    z.nearestDist = dist;
    z.nearestY = z.y || 0;
  }
  if (z.state === 'idle') {
    if (z.alertT > 0 || z.sawPlayer) {
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
      setZombieState(z, 'intrigued');
    }
  } else if (z.state === 'intrigued') {
    if (z.sawPlayer) {
      z.interest = Math.min(1, (z.interest || 0) + dt * 0.55);
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
    } else if (z.alertT > 0) z.interest = Math.min(1, (z.interest || 0) + dt * 0.15);
    else z.interest = Math.max(0, (z.interest || 0) - dt * 0.22);
    if (z.stateT > 0.65 && z.sawPlayer && (z.nearestDist < 7 || (z.interest || 0) >= 0.65)) {
      setZombieState(z, 'aggressive');
      z.searchT = 0;
      if (z.nearestDist < 26) playZombieGroan(Math.max(4, z.nearestDist * 0.4), 0.35);
    } else if (!z.sawPlayer && z.alertT <= 0 && z.stateT > 5.5) {
      setZombieState(z, 'idle');
    }
  } else if (z.state === 'aggressive') {
    if (z.sawPlayer) {
      z.loseT = 0; z.interest = 1; z.searchT = 0;
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
    } else {
      z.loseT = (z.loseT || 0) + dt;
      const gone = z.nearestDist > ZOMBIE_GIVEUP_DIST
        || (player.pos.y - z.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
      const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
      if (z.loseT > limit) {
        z.alertT = 0;
        setZombieState(z, 'idle');
      } else {
        z.searchT = (z.searchT || 0) - dt;
        if (z.searchT <= 0) {
          z.searchT = ZOMBIE_SEARCH_RETARGET * (0.7 + rand() * 0.6);
          const a = rand() * Math.PI * 2;
          const r = Math.sqrt(rand()) * ZOMBIE_SEARCH_RADIUS;
          z.searchGoalX = THREE.MathUtils.clamp(z.lastSeenX + Math.cos(a) * r, bounds.minX + 0.5, bounds.maxX - 0.5);
          z.searchGoalZ = THREE.MathUtils.clamp(z.lastSeenZ + Math.sin(a) * r, bounds.minZ + 0.5, bounds.maxZ - 0.5);
          z.searchGoalY = z.lastSeenY;
        }
      }
    }
  }
}

// Noise/intrigue propagation: nearby idle zombies/packs become intrigued;
// aggressive alerts (attacks/hits) send them straight to aggressive.
// If any member of a pack/horde hears a noise, its whole pack (or horde) reacts.
function alertZombies(x, z, radius, opts = {}) {
  const seenPacks = new Set();
  const seenHordes = new Set();
  let any = false;
  const noiseY = Number.isFinite(opts.y) ? opts.y : player.pos.y;
  // Vertical falloff: tunnel vs surface sound is muted unless it is a loud event.
  const hearV = Math.max(2.2, radius * 0.8);
  for (const zb of zombies) {
    if (zb.dead) continue;
    const pk = zb.pack;
    if (pk) {
      if (pk.horde && seenHordes.has(pk.horde)) continue;
      if (!pk.horde && seenPacks.has(pk)) continue;
    }
    if (Math.abs((zb.y || 0) - noiseY) > hearV) continue;
    if (Math.hypot(zb.x - x, zb.z - z) > radius) continue;
    any = true;
    if (pk) {
      if (pk.horde) {
        seenHordes.add(pk.horde);
        for (const hp of pk.horde.packs) {
          for (const m of hp.zombies) if (!m.dead) {
            m.lastSeenX = x; m.lastSeenZ = z; m.lastSeenY = noiseY;
            m.alertT = Math.max(m.alertT, opts.duration ?? 6.5);
          }
        }
        alertHorde(pk.horde, x, z, { ...opts, y: noiseY });
      } else {
        seenPacks.add(pk);
        for (const m of pk.zombies) if (!m.dead) {
          m.lastSeenX = x; m.lastSeenZ = z; m.lastSeenY = noiseY;
          m.alertT = Math.max(m.alertT, opts.duration ?? 5.5);
        }
        alertPack(pk, x, z, { ...opts, y: noiseY });
      }
    } else {
      zb.lastSeenX = x; zb.lastSeenZ = z; zb.lastSeenY = noiseY;
      zb.alertT = Math.max(zb.alertT, opts.duration ?? 5.5);
      if (opts.aggressive) setZombieState(zb, 'aggressive');
      else if (zb.state === 'idle') setZombieState(zb, 'intrigued');
      else if (zb.state === 'aggressive') { zb.loseT = 0; zb.searchT = 0; }
    }
  }
  return any;
}

function removeZombieSprites() {
  for (const z of zombies) if (z.sprite) scene.remove(z.sprite);
  zombies = [];
  packs = [];
  hordes = [];
  hordeTickT = 0;
  soloFlow.flowReady = false; soloFlow.flowTimer = 0;
  soloFlow.flowGoalLayer = -1; soloFlow.flowGoalIx = -1; soloFlow.flowGoalIz = -1;
  soloFlow.flowDist = null; soloFlow.flowDirX = null; soloFlow.flowDirZ = null;
  soloFlow.aimX = NaN; soloFlow.aimZ = NaN;
}

// ---------------------------------------------------------------- AI Director (Left 4 Dead style)
// Replaces static waves with dynamic intensity-driven pacing:
//   build   -> top up ambient packs & loners out of sight; loud noise hastens swells
//   sustain -> let a spawned sweeping Horde play out without piling on extras
//   relax   -> breather period after peak pressure; refreshes roof herbs
const director = {
  phase: 'build',
  phaseT: 0,
  relaxDur: 22,
  intensity: 0,
  swellCooldown: 30,
  ambientT: 0,
  herbRespawnT: 55,
  hordesTriggered: 0,
  lastHordeAt: -99,
};

function getDirectorConfig() {
  const bw = Math.max(10, bounds.maxX - bounds.minX);
  const bd = Math.max(10, bounds.maxZ - bounds.minZ);
  const area = bw * bd;
  const scale = THREE.MathUtils.clamp((area - 3200) / 22000, 0, 1);
  return {
    scale,
    ambientTarget: Math.round(18 + scale * 38),
    maxAlive: Math.round(64 + scale * 96),
    initialPacks: Math.round(2 + scale * 2),
    initialLoners: Math.round(6 + scale * 12),
    hordePacksMin: HORDE_MIN_PACKS,
    hordePacksMax: scale > 0.45 ? 5 : 4,
    minSpawnDist: Math.min(24, Math.max(14, Math.min(bw, bd) * 0.24)),
    maxSpawnDist: Math.min(78, Math.max(30, Math.max(bw, bd) * 0.55)),
  };
}

function pruneOldCorpses() {
  let deadCount = 0;
  for (const z of zombies) if (z.dead) deadCount++;
  if (deadCount <= MAX_CORPSES) return;
  let toDrop = deadCount - MAX_CORPSES;
  zombies = zombies.filter((z) => {
    if (z.dead && toDrop > 0) {
      toDrop--;
      if (z.sprite) scene.remove(z.sprite);
      return false;
    }
    return true;
  });
}

function findHiddenSpawnAnchor(minDist = 20, maxDist = 72) {
  const f = fwdVec(player.yaw);
  const candidates = [];
  if (world.zombieSpawns && world.zombieSpawns.length) {
    for (const s of world.zombieSpawns) candidates.push({ x: s.x, z: s.z });
  }
  // Supplement with perimeter ring samples so even sparse maps have hidden flanks.
  for (let k = 0; k < 12; k++) {
    const a = rand() * Math.PI * 2;
    const r = minDist + rand() * Math.max(6, maxDist - minDist);
    const pt = clampToMap(player.pos.x + Math.cos(a) * r, player.pos.z + Math.sin(a) * r, 3.0);
    if (pointFree(pt.x, pt.z, ZOMBIE_COLLIDE_R + 0.2)) candidates.push(pt);
  }
  let best = null, bestScore = -Infinity;
  for (const c of candidates) {
    const dx = c.x - player.pos.x, dz = c.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < minDist * 0.72) continue;
    const dot = (dx * f.x + dz * f.z) / (d || 1);
    const occluded = !hasLOS(c.x, c.z, player.pos.x, player.pos.z);
    let score = rand() * 8;
    if (occluded) score += 26;
    if (dot < 0.25) score += 16; // behind or to the flank of player view
    if (d >= minDist && d <= maxDist) score += 18;
    else if (d > maxDist) score -= (d - maxDist) * 0.35;
    else score -= (minDist - d) * 1.4;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best || clampToMap(player.pos.x - f.x * minDist, player.pos.z - f.z * minDist, 3.0);
}

function spawnPackAt(cx, cz, desiredCount, opts = {}) {
  const count = THREE.MathUtils.clamp(Math.round(desiredCount), PACK_MIN, PACK_CAP);
  const spawned = [];
  const hpVal = opts.hp ?? 100;
  let attempts = 0;
  while (spawned.length < count && attempts < count * 28 + 40) {
    attempts++;
    const a = rand() * Math.PI * 2;
    const r = 0.6 + Math.sqrt(rand()) * (2.6 + attempts * 0.04);
    const pt = clampToMap(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 1.0);
    if (!pointFree(pt.x, pt.z, ZOMBIE_COLLIDE_R + 0.05)) continue;
    if (!zombieSpotFree(pt.x, pt.z, ZOMBIE_SEP_DIST * 0.85)) continue;
    spawned.push(createZombie(pt.x, pt.z, hpVal, null));
  }
  if (spawned.length < PACK_MIN) return null;
  const pk = createPack({ natural: true, debug: false });
  for (const zb of spawned) {
    zb.pack = pk;
    pk.zombies.push(zb);
  }
  assignPackSlots(pk);
  updatePackCentroid(pk);
  choosePackRoamGoal(pk);
  return pk;
}

function spawnLonersAt(cx, cz, count) {
  let made = 0, attempts = 0;
  while (made < count && attempts < count * 22 + 20) {
    attempts++;
    const a = rand() * Math.PI * 2;
    const r = 1.5 + rand() * 8.5;
    const pt = clampToMap(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 1.0);
    if (!pointFree(pt.x, pt.z, ZOMBIE_COLLIDE_R + 0.05)) continue;
    if (!zombieSpotFree(pt.x, pt.z, ZOMBIE_SEP_DIST * 0.9)) continue;
    createZombie(pt.x, pt.z, 100, null);
    made++;
  }
  return made;
}

function spawnDirectorHorde(opts = {}) {
  const cfg = getDirectorConfig();
  const anchor = findHiddenSpawnAnchor(cfg.minSpawnDist, cfg.maxSpawnDist);
  const packTarget = opts.packs ?? (cfg.hordePacksMin + Math.floor(rand() * (cfg.hordePacksMax - cfg.hordePacksMin + 1)));
  // Compute lateral axis perpendicular to anchor -> player so packs spawn abreast.
  const dx = player.pos.x - anchor.x, dz = player.pos.z - anchor.z;
  const dl = Math.hypot(dx, dz) || 1;
  const lx = -dz / dl, lz = dx / dl;
  const createdPacks = [];
  for (let p = 0; p < packTarget; p++) {
    const spread = (p - (packTarget - 1) * 0.5) * 6.5;
    const pt = clampToMap(anchor.x + lx * spread + (rand() - 0.5) * 3, anchor.z + lz * spread + (rand() - 0.5) * 3, 2.5);
    const size = 7 + Math.floor(rand() * 4); // 7..10 zombies per pack (within 6..12)
    const pk = spawnPackAt(pt.x, pt.z, size);
    if (pk) createdPacks.push(pk);
  }
  if (createdPacks.length < HORDE_MIN_PACKS) return null;
  const h = formHordeFromPacks(createdPacks, {
    natural: true, debug: false, directorSpawned: true,
    biasPlayer: true, silent: true,
    swellDuration: HORDE_SWELL_MIN + rand() * (HORDE_SWELL_MAX - HORDE_SWELL_MIN),
  });
  if (h) {
    director.hordesTriggered++;
    director.lastHordeAt = elapsed;
    if (!opts.silent && !DEMO && !TEST_MODE) sfx.hordeSwell();
    updateHUD(true);
  }
  return h;
}

function initDirectorPopulation() {
  const cfg = getDirectorConfig();
  director.phase = 'build';
  director.phaseT = 0;
  director.relaxDur = 22;
  director.intensity = 0;
  director.swellCooldown = 26 + rand() * 14;
  director.ambientT = 3.0;
  director.herbRespawnT = 55;
  director.hordesTriggered = 0;
  director.lastHordeAt = -99;

  // Seed roaming packs around the town at spawn points away from player.
  const spots = (world.zombieSpawns && world.zombieSpawns.length)
    ? [...world.zombieSpawns].sort((a, b) =>
        Math.hypot(b.x - player.pos.x, b.z - player.pos.z) - Math.hypot(a.x - player.pos.x, a.z - player.pos.z))
    : [];
  for (let i = 0; i < cfg.initialPacks; i++) {
    const anchor = spots.length
      ? spots[(i * Math.max(1, Math.floor(spots.length / (cfg.initialPacks + 1))) + Math.floor(rand() * 3)) % spots.length]
      : findHiddenSpawnAnchor(cfg.minSpawnDist, cfg.maxSpawnDist);
    spawnPackAt(anchor.x, anchor.z, 6 + Math.floor(rand() * 4));
  }
  // Scatter independent loners across the map for packs to adopt & snowball.
  let lonersLeft = cfg.initialLoners;
  let tries = 0;
  while (lonersLeft > 0 && tries < 40) {
    tries++;
    const s = spots.length ? spots[(rand() * spots.length) | 0] : findHiddenSpawnAnchor(14, cfg.maxSpawnDist);
    if (Math.hypot(s.x - player.pos.x, s.z - player.pos.z) < 12) continue;
    lonersLeft -= spawnLonersAt(s.x, s.z, Math.min(2, lonersLeft));
  }
  // Place one intrigued/approaching lone zombie within sight down the lane for immediate action.
  const f = fwdVec(player.yaw);
  const nearPt = clampToMap(player.pos.x + f.x * 11, player.pos.z + f.z * 11, 1.2);
  if (pointFree(nearPt.x, nearPt.z, ZOMBIE_COLLIDE_R + 0.05)) {
    const first = createZombie(nearPt.x, nearPt.z, 100, null);
    first.face = Math.atan2(player.pos.x - first.x, player.pos.z - first.z);
    first.lastSeenX = player.pos.x; first.lastSeenY = player.pos.y; first.lastSeenZ = player.pos.z;
    setZombieState(first, 'intrigued');
  }
  respawnPickups();
  updateHUD(true);
}

function updateDirector(dt) {
  if (TEST_MODE) return;
  const cfg = getDirectorConfig();
  director.phaseT += dt;
  director.ambientT -= dt;
  director.herbRespawnT -= dt;

  // Measure live combat pressure & decay intensity when safe/quiet.
  let alive = 0, closeAggro = 0, huntingHordes = 0;
  for (const z of zombies) {
    if (z.dead) continue;
    alive++;
    if (z.state === 'aggressive' && Math.hypot(z.x - player.pos.x, z.z - player.pos.z) < 18) closeAggro++;
  }
  for (const h of hordes) {
    if (h.mode === 'hunting' || h.mode === 'searching') huntingHordes++;
  }
  const pressure = Math.min(1, closeAggro * 0.045 + huntingHordes * 0.35 + soundLevel * 0.12);
  if (pressure > director.intensity) {
    director.intensity = Math.min(1, director.intensity + (pressure - director.intensity) * Math.min(1, dt * 0.45));
  } else {
    director.intensity = Math.max(0, director.intensity - dt * 0.045);
  }

  if (director.ambientT <= 0) {
    director.ambientT = 3.5;
    pruneOldCorpses();
  }

  if (director.phase === 'build') {
    // Noise pulls the next horde swell sooner; quiet stealth buys extra time.
    const tempo = 1.0 + soundLevel * 0.8 + (director.intensity < 0.15 ? 0.2 : 0);
    director.swellCooldown -= dt * tempo;
    // Maintain ambient roaming packs & loners out of sight.
    if (director.ambientT > 3.4 && alive < cfg.ambientTarget) {
      const anchor = findHiddenSpawnAnchor(cfg.minSpawnDist, cfg.maxSpawnDist);
      if (alive + PACK_MIN <= cfg.ambientTarget && rand() < 0.62) {
        spawnPackAt(anchor.x, anchor.z, 6 + Math.floor(rand() * 3));
      } else {
        spawnLonersAt(anchor.x, anchor.z, 3);
      }
      updateHUD(true);
    }
    if (director.swellCooldown <= 0 && alive < cfg.maxAlive && hordes.length < 2) {
      const h = spawnDirectorHorde();
      if (h) {
        director.phase = 'sustain';
        director.phaseT = 0;
      } else {
        director.swellCooldown = 12;
      }
    }
  } else if (director.phase === 'sustain') {
    // Let the active horde swell sweep or hunt; move to breather once pressure peaks & eases.
    const hordeDone = hordes.length === 0;
    const quietLongEnough = huntingHordes === 0 && director.phaseT > 26;
    const peakHit = director.intensity >= 0.82 && director.phaseT > 18;
    if (hordeDone || quietLongEnough || peakHit) {
      director.phase = 'relax';
      director.phaseT = 0;
      director.relaxDur = 18 + rand() * 12;
    }
  } else if (director.phase === 'relax') {
    if (director.herbRespawnT <= 0) {
      respawnPickups();
      director.herbRespawnT = 55;
    }
    if (director.phaseT >= director.relaxDur && director.intensity < 0.45) {
      director.phase = 'build';
      director.phaseT = 0;
      director.swellCooldown = 24 + rand() * 20;
    }
  }
}

function damageZombie(z, amount, dirX, dirZ, knock = 3.6) {
  z.hp -= amount * (0.9 + rand() * 0.3);
  z.flashT = 0.14;
  z.painT = 0.3;
  if (z.attackTimer > 0) { z.attackTimer = 0; z.attackHitDone = true; } // pain interrupts the lunge
  z.kvx += dirX * knock;
  z.kvz += dirZ * knock;
  if (!z.dead) {
    z.alertT = 8;
    z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
    z.loseT = 0; z.searchT = 0;
    if (z.pack) alertPack(z.pack, player.pos.x, player.pos.z, { aggressive: true, duration: 8, y: player.pos.y });
    else setZombieState(z, 'aggressive');
  }
  const bloodCols = [0x8f1d12, 0xa82514, 0x6e130c, 0xbf3520];
  burst(z.x + dirX * 0.35, 1.18, z.z + dirZ * 0.35, 18, bloodCols, 2.6, 0.7, 7.5, 1.8);
  burst(z.x, 0.9, z.z, 6, bloodCols, 1.2, 0.5, 7, 0.8);
  hitT = 0.14;
  const killed = z.hp <= 0 && !z.dead;
  hitmarker.style.color = killed ? '#ff5040' : '#ffffff';
  if (killed) {
    z.dead = true;
    z.deathT = 0;
    director.intensity = Math.min(1, director.intensity + 0.05);
    hp = Math.min(100, hp + 4); // adrenaline: every kill feeds the fantasy
    sfx.zombieDie();
    burst(z.x, 1.0, z.z, 22, bloodCols, 3.2, 0.9, 7.5, 2.2);
    updateHUD(true);
  }
  alertZombies(z.x, z.z, 8, { aggressive: false, duration: 4.5, y: z.y || 0 });
}

function damagePlayer(amount, fromX, fromZ) {
  if (DEMO || mode !== 'playing') return;
  director.intensity = Math.min(1, director.intensity + 0.22);
  if (PLAYER_INVINCIBLE) return;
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
    overlayBtn.textContent = 'Rise & retry';
    setOverlay(true, false);
    updateHUD(true);
  }
}

const _zv = new THREE.Vector3();
const _cup = new THREE.Vector3();

function updateZombieSprite(z, anim, frame, dt, realSpeed) {
  // View direction relative to the camera: vector from zombie centre to camera.
  const centerY = z.y + ZOMBIE_CENTER_H;
  _zv.set(camera.position.x - z.x, camera.position.y - centerY, camera.position.z - z.z);
  const horiz = Math.hypot(_zv.x, _zv.z);
  const elev = Math.atan2(_zv.y, horiz) * 180 / Math.PI;
  const prev = z.viewBand || 'low';
  let band = prev;
  if (TEST_MODE) {
    // Top-down observation camera: always use the baked top-down sprites so
    // zombies never pop/flash between side-view and overhead bands.
    band = 'overhead';
  } else {
    if (prev === 'low') band = elev > 68 ? 'overhead' : (elev > 25 ? 'high' : 'low');
    else if (prev === 'high') band = elev > 72 ? 'overhead' : (elev < 20 ? 'low' : 'high');
    else band = elev < 60 ? (elev > 25 ? 'high' : 'low') : 'overhead';
  }
  z.viewBand = band;

  // Side-view bands are camera-facing billboards oriented relative to the
  // horizontal bearing toward the camera. Top-down sprites are baked straight
  // down, so they must instead align with the camera's screen-down axis —
  // otherwise their yaw (and visible pose) spins/flickers as they move.
  let refX = 0, refZ = 1;
  if (band === 'overhead' || horiz <= 0.14) {
    _cup.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const ul = Math.hypot(_cup.x, _cup.z);
    if (ul > 0.05) { refX = -_cup.x / ul; refZ = -_cup.z / ul; }
    else if (horiz > 0.14) { refX = _zv.x / horiz; refZ = _zv.z / horiz; }
  } else {
    refX = _zv.x / horiz; refZ = _zv.z / horiz;
  }
  const rel = angleDiff(z.face, Math.atan2(refX, refZ));
  let dir = Math.round(rel / (Math.PI / 4));
  dir = ((dir % 8) + 8) % 8;
  z.viewDir = dir;

  const flash = z.flashT > 0;
  // Only side-view sprites bob: for high/overhead bands the bob shifts depth
  // against the downward camera and can swap overlapping-sprite order; keeping
  // them level makes crowded overlaps depth-stable.
  const bob = band !== 'low' ? 0
    : (realSpeed > 0.2 ? Math.abs(Math.sin(z.animT * 2.1)) * 0.03 : Math.sin(elapsed * 1.5 + z.homeX) * 0.012);
  if (useZombieBatches) {
    z.renderKind = 'live';
    z.renderAnim = anim; z.renderFrame = frame;
    z.renderBand = band; z.renderDir = dir; z.renderFlash = flash;
    z.renderY = z.y + (band === 'overhead' ? bob * 0.25 : bob);
    z.renderScaleX = ZOMBIE_W; z.renderScaleY = ZOMBIE_H;
    z.renderCenterY = zombieMats.meta.bandGroundCenter[band];
    return;
  }
  const mat = zombieMats.material(anim, frame, band, dir, z.variant, flash);
  const key = `${anim}:${frame}:${band}:${dir}:${flash ? 1 : 0}`;
  if (z.matKey !== key) { z.sprite.material = mat; z.matKey = key; }
  z.sprite.center.set(0.5, zombieMats.meta.bandGroundCenter[band]);
  z.sprite.scale.set(ZOMBIE_W, ZOMBIE_H, 1);
  z.sprite.position.set(z.x, z.y + (band === 'overhead' ? bob * 0.25 : bob), z.z);
}

function updateZombie(z, dt, idx = -1) {
  if (z.dead) {
    if (z.ladderRole) {
      const g = groundHeightAt(z.x, z.z, (z.y || 0) + 0.95);
      if (Number.isFinite(g) && g < z.y) z.y = g;
      z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
    }
    z.deathT += dt;
    const p = Math.min(1, z.deathT / 0.5);
    const slide = Math.exp(-4 * dt);
    z.kvx *= slide; z.kvz *= slide;
    const holder = { x: z.x, z: z.z };
    collideMove(holder, ZOMBIE_CORPSE_R, z.kvx * dt, z.kvz * dt, z.y || 0, 0.35);
    z.x = holder.x; z.z = holder.z;
    z.renderFlash = false;
    if (z.deathT < 0.5) {
      z.renderKind = 'dying';
      z.renderAnim = 'pain'; z.renderFrame = 0;
      z.renderBand = z.viewBand || 'low'; z.renderDir = z.viewDir || 0;
      z.renderScaleX = ZOMBIE_W * (1 + 0.22 * p);
      z.renderScaleY = ZOMBIE_H * (1 - 0.6 * p);
      z.renderCenterY = zombieMats.meta.bandGroundCenter[z.renderBand];
      if (z.sprite) {
        z.sprite.material = zombieMats.material('pain', 0, z.viewBand || 'low', z.viewDir || 0, z.variant, false);
        z.sprite.center.set(0.5, zombieMats.meta.bandGroundCenter[z.viewBand || 'low']);
        z.sprite.scale.set(ZOMBIE_W * (1 + 0.22 * p), ZOMBIE_H * (1 - 0.6 * p), 1);
      }
    } else {
      z.renderKind = 'corpse';
      z.renderScaleX = 1.5; z.renderScaleY = 0.78; z.renderCenterY = 0.04;
      if (z.sprite) {
        z.sprite.material = zombieMats.corpse(z.variant);
        z.sprite.center.set(0.5, 0.04);
        z.sprite.scale.set(1.5, 0.78, 1);
      }
    }
    z.renderY = z.y || 0;
    if (z.sprite) z.sprite.position.set(z.x, z.renderY, z.z);
    return;
  }

  const pk = z.pack;
  const h = pk ? pk.horde : null;
  const ly = h && z.ladderH && h.ladder === z.ladderH ? h.ladder : null;
  if (z.ladderRole && !ly) {
    z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
  }

  // --- ant-pyramid base stack: climb on each other against the wall ---
  if (z.ladderRole === 'base' && ly) {
    const slot = ly.baseSlots[z.ladderSlot];
    if (slot && slot.zombie === z) {
      z.flashT = Math.max(0, z.flashT - dt);
      z.painT = 0;
      const k = 1 - Math.exp(-12 * dt);
      z.x += (slot.x - z.x) * k;
      z.z += (slot.z - z.z) * k;
      z.y += (slot.y - z.y) * k;
      z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0;
      z.attackTimer = 0; z.attackHitDone = true;
      z.face += angleDiff(slot.face, z.face) * Math.min(1, dt * 8);
      z.animT += dt * 3.6;
      updateZombieSprite(z, 'walk', Math.floor(z.animT) % 6, dt, 1.2);
      return;
    }
    releaseLadderRole(z, false);
  }

  // --- ant-pyramid climber: crawl up the pile and over the roof edge ---
  if (z.ladderRole === 'climb' && ly) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = 0;
    z.ladderT += dt;
    const dur = Math.max(0.4, z.ladderDur || 1.2);
    const p = Math.min(1, z.ladderT / dur);
    const sm = (u) => u * u * (3 - 2 * u);
    let px, py, pz;
    if (p < 0.2) {
      const q = sm(p / 0.2);
      px = z.ladderSX + (ly.anchorX - z.ladderSX) * q;
      py = z.ladderSY + (ly.baseY - z.ladderSY) * q;
      pz = z.ladderSZ + (ly.anchorZ - z.ladderSZ) * q;
    } else if (p < 0.74) {
      const q = sm((p - 0.2) / 0.54);
      const qa = Math.min(1, q * 2);
      px = ly.anchorX + (ly.climbX - ly.anchorX) * qa;
      pz = ly.anchorZ + (ly.climbZ - ly.anchorZ) * qa;
      const topY = ly.landY + 0.28;
      py = ly.baseY + (topY - ly.baseY) * q;
    } else {
      const q = sm((p - 0.74) / 0.26);
      px = ly.climbX + (ly.landX - ly.climbX) * q;
      pz = ly.climbZ + (ly.landZ - ly.climbZ) * q;
      py = (ly.landY + 0.28) - 0.28 * q;
    }
    z.x = px; z.y = py; z.z = pz;
    z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0;
    z.attackTimer = 0; z.attackHitDone = true;
    const faceTarget = Math.atan2(ly.inwardX, ly.inwardZ);
    z.face += angleDiff(faceTarget, z.face) * Math.min(1, dt * 10);
    if (p < 1) {
      z.state = 'aggressive';
      z.animT += dt * 6.5;
      updateZombieSprite(z, 'walk', Math.floor(z.animT) % 6, dt, 2.2);
      return;
    }
    z.x = ly.landX; z.y = ly.landY; z.z = ly.landZ;
    z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
    z.climbCd = 1.2;
  }

  z.flashT = Math.max(0, z.flashT - dt);
  z.painT = Math.max(0, z.painT - dt);
  z.attackCd = Math.max(0, z.attackCd - dt);
  z.alertT = Math.max(0, z.alertT - dt);
  if (z.climbCd > 0) z.climbCd = Math.max(0, z.climbCd - dt);
  if (z.shedCooldown > 0) {
    z.shedCooldown = Math.max(0, z.shedCooldown - dt);
    if (z.shedCooldown === 0) z.shedPackId = 0;
  }
  if (z.formCooldown > 0) z.formCooldown = Math.max(0, z.formCooldown - dt);
  z.stateT += dt;
  if (!pk) updateSoloMind(z, dt);
  const state = h ? 'aggressive' : (pk ? pk.state : z.state);
  if (z.state !== state) z.state = state;

  const dxP = player.pos.x - z.x, dzP = player.pos.z - z.z;
  const distP = Math.hypot(dxP, dzP);
  const dyP = player.pos.y - z.y;

  // --- attack timing (local hit check per member; pack/horde state drives intent) ---
  if (z.attackTimer > 0) {
    z.attackTimer = Math.max(0, z.attackTimer - dt);
    if (!z.attackHitDone && z.attackTimer <= 0.24) {
      z.attackHitDone = true;
      if (distP < 1.85 && Math.abs(dyP) < 1.8 && hasLOS(z.x, z.z, player.pos.x, player.pos.z)) {
        damagePlayer(11, z.x, z.z);
      }
    }
  }

  // --- aggressive melee lunge trigger ---
  if (state === 'aggressive' && z.painT <= 0 && z.attackTimer <= 0 && z.attackCd <= 0
    && distP < 1.45 && Math.abs(dyP) < 1.7) {
    z.attackTimer = 0.5;
    z.attackCd = 1.05 + rand() * 0.35;
    z.attackHitDone = false;
    z.face = Math.atan2(dxP, dzP);
    if (distP < 12) playZombieGroan(distP, 0.32);
  }

  if (state === 'idle' && z.painT <= 0) {
    z.lookT -= dt;
    if (z.lookT <= 0) {
      z.lookT = 1.8 + rand() * 3.8;
      z.lookTarget = z.face + (rand() - 0.5) * 2.8;
    }
    // Lone idle zombies meander individually. Pack members share the pack's
    // roam goal so the pack moves as one individual with many parts.
    if (!pk) {
      z.wanderT -= dt;
      if (z.wanderT <= 0) {
        z.wanderT = 1.8 + rand() * 3.0;
        const a = rand() * Math.PI * 2;
        z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
      }
    }
  }

  // --- desired movement: pack/horde members share a goal, but steer as individuals ---
  let desX = 0, desZ = 0, speed = 0;
  let flowTargetX = player.pos.x, flowTargetZ = player.pos.z;
  if (z.painT > 0 || z.attackTimer > 0) {
    speed = 0;
  } else if (state === 'intrigued' || state === 'aggressive') {
    let tx, tz, carrier = null;
    if (h) {
      const ladder = h.ladder;
      if (ladder) {
        if (z.y > ladder.baseY + ladder.profile.wallH - 0.62) {
          // Already on the roof: ignore the ground flow field and go straight
          // for the prey (or its last seen spot on the roof).
          tx = h.sawPlayer ? player.pos.x : h.lastSeenX;
          tz = h.sawPlayer ? player.pos.z : h.lastSeenZ;
          carrier = null;
        } else {
          // Ground members converge on the ant-pyramid foot.
          tx = ladder.anchorX; tz = ladder.anchorZ; carrier = ladder.flow;
        }
      } else {
        const li = laneIndexForPack(pk);
        const g = getHordeLaneGoal(h, li);
        tx = g.x; tz = g.z;
        carrier = h.lanes[li];
      }
    } else if (state === 'aggressive') {
      if (pk) {
        carrier = pk;
        if (pk.sawPlayer) { tx = pk.lastSeenX; tz = pk.lastSeenZ; }
        else { tx = pk.searchGoalX; tz = pk.searchGoalZ; }
      } else if (z.sawPlayer) {
        tx = z.lastSeenX; tz = z.lastSeenZ; carrier = soloFlow;
      } else {
        tx = z.searchGoalX; tz = z.searchGoalZ;
        carrier = getSoloTargetFlow(z, tx, tz, z.searchGoalY);
      }
    } else if (pk) {
      tx = pk.lastSeenX; tz = pk.lastSeenZ; carrier = pk;
    } else {
      tx = z.lastSeenX; tz = z.lastSeenZ;
      carrier = getSoloTargetFlow(z, tx, tz, z.lastSeenY);
    }
    flowTargetX = tx; flowTargetZ = tz;
    const steer = steerTowardGoal(z, carrier, tx, tz, !!pk);
    const targetDist = Math.hypot(tx - z.x, tz - z.z);
    if (state === 'intrigued') {
      if (targetDist > 0.85) {
        desX = steer.x; desZ = steer.z; speed = z.intriguedSpeed;
      }
    } else {
      const huntingNow = h ? (h.mode === 'hunting' && h.sawPlayer) : (pk ? pk.sawPlayer : z.sawPlayer);
      const canReach = Math.abs(dyP) < 1.65 || !huntingNow;
      if (targetDist > 1.05) {
        desX = steer.x; desZ = steer.z;
        // Sweeping hordes surge forward aggressively; hunting/searching push full speed.
        const hordeBoost = h && h.mode === 'sweeping' ? 0.92 : 1.0;
        speed = (canReach ? z.aggressiveSpeed : z.aggressiveSpeed * 0.55) * hordeBoost;
      }
    }
  } else if (state === 'idle') {
    if (pk) {
      const tx = pk.roamGoalX, tz = pk.roamGoalZ;
      flowTargetX = tx; flowTargetZ = tz;
      const steer = steerTowardGoal(z, pk, tx, tz, true);
      const pd = Math.hypot(steer.ptx - z.x, steer.ptz - z.z);
      if (pd > 0.7) {
        desX = steer.x; desZ = steer.z; speed = z.intriguedSpeed * 0.48;
      }
    } else {
      desX = z.wanderX; desZ = z.wanderZ;
      speed = z.intriguedSpeed * 0.42;
    }
  }

  // Per-zombie steering smoothing: desired headings ease toward changes from
  // flow-field refreshes or target switches instead of snapping every frame.
  if (desX !== 0 || desZ !== 0) {
    const prevLen = Math.hypot(z.steerX, z.steerZ);
    if (prevLen < 0.05) {
      z.steerX = desX; z.steerZ = desZ;
    } else {
      const sk = 1 - Math.exp(-(pk ? (z.steerRate || 6) * 0.7 : (z.steerRate || 6)) * dt);
      z.steerX += (desX - z.steerX) * sk;
      z.steerZ += (desZ - z.steerZ) * sk;
      const sl = Math.hypot(z.steerX, z.steerZ);
      if (sl > 0.001) { z.steerX /= sl; z.steerZ /= sl; }
    }
    desX = z.steerX; desZ = z.steerZ;
  } else {
    const dec = Math.exp(-6 * dt);
    z.steerX *= dec; z.steerZ *= dec;
  }

  // --- local separation from nearby zombies (spatial hash, O(N)) ---
  let sepX = 0, sepZ = 0;
  if (idx >= 0 && sepHead && sepNext) {
    let cx = Math.floor((z.x - bounds.minX) / ZOMBIE_SEP_CELL);
    let cz = Math.floor((z.z - bounds.minZ) / ZOMBIE_SEP_CELL);
    if (cx < 0) cx = 0; else if (cx >= sepCols) cx = sepCols - 1;
    if (cz < 0) cz = 0; else if (cz >= sepRows) cz = sepRows - 1;
    const sepR2 = ZOMBIE_SEP_DIST * ZOMBIE_SEP_DIST;
    for (let dz = -1; dz <= 1; dz++) {
      const iz = cz + dz;
      if (iz < 0 || iz >= sepRows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx;
        if (ix < 0 || ix >= sepCols) continue;
        for (let j = sepHead[iz * sepCols + ix]; j !== -1; j = sepNext[j]) {
          if (j === idx) continue;
          const o = zombies[j];
          if (!o || o.dead || o.ladderRole) continue;
          if (Math.abs((o.y || 0) - (z.y || 0)) > 1.7) continue; // roof vs ground / stacked levels
          const ox = z.x - o.x, oz = z.z - o.z;
          const od2 = ox * ox + oz * oz;
          if (od2 > 0.0001 && od2 < sepR2) {
            const od = Math.sqrt(od2);
            const push = (ZOMBIE_SEP_DIST - od) / od;
            sepX += ox * push; sepZ += oz * push;
          }
        }
      }
    }
  }
  // Clamp the summed push so deep overlaps in a dense ring spread smoothly
  // instead of launching zombies across the square.
  const sepLen = Math.hypot(sepX, sepZ);
  if (sepLen > ZOMBIE_SEP_MAX) {
    sepX *= ZOMBIE_SEP_MAX / sepLen;
    sepZ *= ZOMBIE_SEP_MAX / sepLen;
  }

  const wishX = desX * speed + sepX * ZOMBIE_SEP_FORCE;
  const wishZ = desZ * speed + sepZ * ZOMBIE_SEP_FORCE;
  const blend = 1 - Math.exp(-(z.steerRate || 6) * dt);
  z.vx += (wishX - z.vx) * blend;
  z.vz += (wishZ - z.vz) * blend;

  const kk = Math.exp(-5 * dt);
  z.kvx *= kk; z.kvz *= kk;
  const preX = z.x, preZ = z.z;
  const holder = { x: z.x, z: z.z };
  collideMove(holder, ZOMBIE_COLLIDE_R, (z.vx + z.kvx) * dt, 0, z.y || 0, ZOMBIE_CLIMB_STEP);
  collideMove(holder, ZOMBIE_COLLIDE_R, 0, (z.vz + z.kvz) * dt, z.y || 0, ZOMBIE_CLIMB_STEP);
  z.x = holder.x; z.z = holder.z;
  if (state === 'idle' && speed > 0.05 && !pk) {
    const moved = Math.hypot(z.x - preX, z.z - preZ);
    if (moved < speed * dt * 0.35) z.wanderT = 0; // lone wall/bounds: turn next frame
  }

  // follow terrain / floor height (works on sculpted heightfields). Rising
  // onto a low prop is smoothed into a short climb/vault rather than a snap.
  const gy = groundHeightAt(z.x, z.z, (z.y ?? 0) + 0.95);
  if (Number.isFinite(gy)) {
    const dy = gy - z.y;
    if (dy > 0.04 && dy <= ZOMBIE_CLIMB_STEP + 0.4) {
      z.y += Math.min(dy, 2.8 * dt);
    } else if (Math.abs(dy) < 1.3) {
      z.y = gy;
    } else if (dy < 0) {
      z.y += dy * Math.min(1, dt * 5);
    }
  }

  // --- facing ---
  let turnTarget = z.lookTarget;
  const moving = speed > 0.05 || Math.hypot(z.vx, z.vz) > 0.25;
  if (z.attackTimer > 0) turnTarget = Math.atan2(dxP, dzP);
  else if (moving && (desX !== 0 || desZ !== 0)) turnTarget = Math.atan2(desX, desZ);
  else if (state === 'aggressive') turnTarget = Math.atan2(dxP, dzP);
  else if (state === 'intrigued') turnTarget = Math.atan2(flowTargetX - z.x, flowTargetZ - z.z);
  if (turnTarget !== null && Number.isFinite(turnTarget)) {
    z.face += angleDiff(turnTarget, z.face) * Math.min(1, dt * (moving ? 7 : 2.2));
  }

  const realSpeed = Math.hypot(z.vx, z.vz) + Math.hypot(z.kvx, z.kvz) * 0.25;
  // animation selection: pain > attack > walk > idle
  let anim = 'idle', frame = 0;
  if (z.painT > 0) {
    anim = 'pain'; frame = 0;
  } else if (z.attackTimer > 0) {
    anim = 'attack';
    const p = 1 - Math.min(1, z.attackTimer / 0.5);
    frame = Math.min(2, Math.floor(p * 3));
  } else if (realSpeed > 0.22) {
    anim = 'walk';
    const fps = Math.max(3.4, Math.min(9.0, realSpeed * 2.8));
    z.animT += dt * fps;
    frame = Math.floor(z.animT) % 6;
  } else {
    anim = 'idle';
    z.animT += dt * 1.35;
    frame = Math.floor(z.animT) % 2;
  }
  updateZombieSprite(z, anim, frame, dt, realSpeed);

  // groans drifting out of the fog (less frequent in big hordes/packs)
  z.groanT -= dt;
  if (z.groanT <= 0) {
    z.groanT = state === 'aggressive' ? (2.8 + rand() * 5) : (4.5 + rand() * 7);
    if (distP < 12 && (h ? rand() < 0.25 : pk ? rand() < 0.55 : true)) playZombieGroan(distP, 0.30);
  }
}

// ---------------------------------------------------------------- punching
function tryPunch() {
  if (mode !== 'playing' || punchCooldown > 0 || punchT > 0) return;
  punchSide *= -1;
  punchKick = false;
  punchDur = PUNCH_DUR;
  punchT = PUNCH_DUR;
  punchCooldown = 0.3;
  punchHitDone = false;
  sfx.swing();
  emitNoise(7, { aggressive: false, duration: 3.5 });
}

function tryKick() {
  if (mode !== 'playing' || punchCooldown > 0 || punchT > 0) return;
  punchSide = 1;
  punchKick = true;
  punchDur = 0.3;
  punchT = punchDur;
  punchCooldown = 0.55;
  punchHitDone = false;
  sfx.swing();
  emitNoise(9, { aggressive: false, duration: 4 });
}

function resolvePunchHit() {
  const f = fwdVec(player.yaw);
  let bestZ = null, bestScore = -1;
  const range = punchKick ? 2.15 : 1.85;
  for (const z of zombies) {
    if (z.dead) continue;
    const dx = z.x - player.pos.x, dz = z.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > range || d < 0.05) continue;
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
    damageZombie(bestZ, punchKick ? 30 : 46, dx / d, dz / d, punchKick ? 8.5 : 3.6);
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
    const elapsedP = punchDur - punchT;
    if (!punchHitDone && elapsedP >= punchDur * 0.45) {
      punchHitDone = true;
      resolvePunchHit();
    }
  }
  if (mouse.down) tryPunch();
}

// fist viewmodel animation --------------------------------------------------
const fistBaseX = () => (camera.aspect < 1 ? 0.15 : 0.325);
function applyFist(fist, side, ext, bobOffX, bobOffY) {
  const bx = side * fistBaseX();
  const g = fist.group;
  const punchX = side * 0.05, punchY = -0.18, punchZ = -0.82;
  g.position.set(
    bx + (punchX - bx) * ext + bobOffX - sway.x * 0.55,
    -0.325 + (punchY + 0.325) * ext + bobOffY + sway.y * 0.4,
    -0.55 + (punchZ + 0.55) * ext,
  );
  const s = (1 + ext * 0.5) * (camera.aspect < 1 ? 0.8 : 1);
  g.scale.setScalar(s);
  g.rotation.set(0, -side * 0.1 * (1 - ext), side * 0.03 * (1 - ext));
  fist.hand.rotation.z = -side * ext * 0.16;
}

function applyFoot(ext, side) {
  const aspectScale = camera.aspect < 1 ? 0.82 : 1;
  const restX = side * 0.16, kickX = side * 0.045;
  footGroup.position.set(
    restX + (kickX - restX) * ext - sway.x * 0.3,
    -0.72 + 0.42 * ext + sway.y * 0.22,
    -0.58 - 0.16 * ext,
  );
  footGroup.scale.setScalar((0.9 + ext * 0.34) * aspectScale);
  // Foot swings up from below, tilting upright as the boot drives forward.
  footGroup.rotation.set(-0.18 + ext * 0.28, -side * 0.18 * (1 - ext), side * 0.26 * (1 - ext) - side * 0.04 * ext);
}

function updateFists(dt, speedFactor) {
  // sway spring (look lag)
  const k = 88, damp = 11.5;
  sway.vx += (-k * sway.x - damp * sway.vx) * dt;
  sway.vy += (-k * sway.y - damp * sway.vy) * dt;
  sway.x += sway.vx * dt;
  sway.y += sway.vy * dt;

  let extL = 0, extR = 0, footExt = 0;
  if (punchT > 0) {
    const p = 1 - punchT / punchDur;
    const ext = p < 0.45
      ? 1 - Math.pow(1 - p / 0.45, 3)
      : 1 - Math.pow((p - 0.45) / 0.55, 2) * 0.9;
    if (punchKick) {
      footExt = ext; // kick drives the boot/leg viewmodel instead of a fist
    } else {
      if (punchSide < 0) extL = ext; else extR = ext;
      if (punchSide < 0) extR = ext * 0.25; else extL = ext * 0.25;
    }
  }
  if (grapple.active || grapple.visualT > 0) extR = Math.max(extR, 0.55);
  if (hang || ropeHang || flagSwing) { extL = Math.max(extL, 0.65); extR = Math.max(extR, 0.65); }
  const bobA = Math.sin(bobPhase) * 0.017 * speedFactor;
  const bobB = Math.sin(bobPhase + Math.PI) * 0.017 * speedFactor;
  const bobYA = -Math.abs(Math.sin(bobPhase)) * 0.019 * speedFactor + Math.sin(elapsed * 1.4) * 0.0035;
  const bobYB = -Math.abs(Math.sin(bobPhase + Math.PI)) * 0.019 * speedFactor + Math.sin(elapsed * 1.4 + 0.6) * 0.0035;
  applyFist(fistL, -1, extL, bobB * 0.6, bobYB);
  applyFist(fistR, 1, extR, bobA * 0.6, bobYA);
  const showFoot = punchKick && punchT > 0 && !thirdPerson;
  footGroup.visible = showFoot;
  if (showFoot) applyFoot(footExt, punchSide);
  fistL.group.visible = !thirdPerson;
  fistR.group.visible = !thirdPerson;
}

function updateFlyPlayer(dt) {
  // Free flight: detach from ground/climb/rope/grapple states, ignore gravity
  // and world collision, and move immediately in the view-relative direction.
  onGround = false; climbArmed = false; jumpBufT = 0; coyoteT = 0;
  climb = null; hang = null; ropeWalk = null; ropeHang = null; flagSwing = null;
  wallRun.active = false; wallRunRoll = 0;
  grapple.active = false; grapple.held = false; grapple.visualT = 0;
  const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') || (touchUI && touch.mag > 0.92);
  moveSprint = boost;
  moveSneak = false;
  const speed = boost ? FLY_SHIFT_SPEED : FLY_SPEED;

  let mf = 0, ms = 0, my = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) mf += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) mf -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) ms += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) ms -= 1;
  if (keys.has('Space')) my += 1;
  if (keys.has('KeyC') || keys.has('KeyZ') || keys.has('ControlLeft') || keys.has('ControlRight')) my -= 1;
  if (touchUI) { mf += -touch.y; ms += touch.x; }

  const f = fwdVec(player.yaw);
  const rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
  let wx = f.x * mf + rx * ms;
  let wz = f.z * mf + rz * ms;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) { wx /= wl; wz /= wl; }
  const total = Math.hypot(wx, wz, my);
  const n = total > 1 ? 1 / total : 1;
  const wishX = wx * n * speed;
  const wishY = my * n * speed;
  const wishZ = wz * n * speed;
  const k = 1 - Math.exp(-20 * dt);
  player.vel.x += (wishX - player.vel.x) * k;
  player.vel.y += (wishY - player.vel.y) * k;
  player.vel.z += (wishZ - player.vel.z) * k;

  player.pos.x += player.vel.x * dt;
  player.pos.y += player.vel.y * dt;
  player.pos.z += player.vel.z * dt;
  const minX = bounds.minX - FLY_BOUNDS_PAD, maxX = bounds.maxX + FLY_BOUNDS_PAD;
  const minZ = bounds.minZ - FLY_BOUNDS_PAD, maxZ = bounds.maxZ + FLY_BOUNDS_PAD;
  if (player.pos.x < minX) { player.pos.x = minX; if (player.vel.x < 0) player.vel.x = 0; }
  else if (player.pos.x > maxX) { player.pos.x = maxX; if (player.vel.x > 0) player.vel.x = 0; }
  if (player.pos.z < minZ) { player.pos.z = minZ; if (player.vel.z < 0) player.vel.z = 0; }
  else if (player.pos.z > maxZ) { player.pos.z = maxZ; if (player.vel.z > 0) player.vel.z = 0; }
  if (player.pos.y < FLY_MIN_Y) { player.pos.y = FLY_MIN_Y; if (player.vel.y < 0) player.vel.y = 0; }
  else if (player.pos.y > FLY_MAX_Y) { player.pos.y = FLY_MAX_Y; if (player.vel.y > 0) player.vel.y = 0; }
  player.pitch = THREE.MathUtils.clamp(player.pitch, -1.45, 1.45);

  // Level the viewmodel and silence footsteps/noise while airborne.
  bobBlend += (0 - bobBlend) * Math.min(1, dt * 8);
  crouchBlend += (0 - crouchBlend) * Math.min(1, dt * 8);
  landDip *= Math.exp(-6.5 * dt);
  shakeAmt *= Math.exp(-5.5 * dt);
  soundPulse *= Math.exp(-3.5 * dt);
  soundLevel += (0 - soundLevel) * Math.min(1, dt * 4);

  const baseFov = BASE_FOV();
  const targetFov = baseFov + (boost && total > 0.05 ? 12 : 0);
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 7);
    camera.updateProjectionMatrix();
  }
  if (thirdPerson) {
    updateThirdPersonCamera(dt);
  } else {
    const strafe = player.vel.x * rx + player.vel.z * rz;
    const roll = THREE.MathUtils.clamp(-strafe * 0.0007, -0.03, 0.03);
    camera.position.set(player.pos.x, player.pos.y + 1.62, player.pos.z);
    camera.rotation.set(player.pitch, player.yaw, roll);
  }
}

function readWish() {
  const f = fwdVec(player.yaw);
  const r = { x: Math.cos(player.yaw), z: -Math.sin(player.yaw) };
  let fIn = 0, sIn = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) fIn += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) fIn -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) sIn += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) sIn -= 1;
  if (touchUI) { fIn += -touch.y; sIn += touch.x; }
  let wx = f.x * fIn + r.x * sIn;
  let wz = f.z * fIn + r.z * sIn;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) { wx /= wl; wz /= wl; } else if (wl <= 0.001) { wx = 0; wz = 0; }
  return { wx, wz, fIn, sIn, wl };
}

// ---------------------------------------------------------------- player update
function updatePlayer(dt) {
  if (FLY_MODE && mode === 'playing') {
    updateFlyPlayer(dt);
    updateFists(dt, 0.15);
    updateGrappleVisual(dt);
    updatePickups(dt);
    return 0.15;
  }
  const sneakNow = !DEMO && mode === 'playing' && (keys.has('KeyC') || touchSneak);
  moveSneak = sneakNow;
  moveSprint = false;
  if (DEMO) {
    player.yaw = Math.sin(elapsed * 0.32) * 0.5;
    player.pitch = Math.sin(elapsed * 0.5) * 0.035 - 0.02;
    player.vel.set(0, 0, 0);
    player.pos.set(world.playerSpawn.x, 0, world.playerSpawn.z);
    bobBlend += (0.12 - bobBlend) * Math.min(1, dt * 3);
    bobPhase += dt * 1.2;
    // the demo throws hands on its own
    let near = false;
    for (const z of zombies) {
      if (!z.dead && Math.hypot(z.x - player.pos.x, z.z - player.pos.z) < 1.9) { near = true; break; }
    }
    if (near) tryPunch();
  } else if (ropeWalk) {
    updateRopeWalk(dt);
  } else if (ropeHang) {
    updateRopeHang(dt);
  } else if (flagSwing) {
    updateFlagSwing(dt);
  } else if (hang) {
    updateHang(dt);
  } else if (climb) {
    jumpBufT = Math.max(0, jumpBufT - dt);
    climb.t += dt / climb.dur;
    const t = Math.min(1, climb.t);
    const e = t * t * (3 - 2 * t);
    player.pos.x = climb.fx + (climb.tx - climb.fx) * e;
    player.pos.z = climb.fz + (climb.tz - climb.fz) * e;
    player.pos.y = climb.fy + (climb.ty - climb.fy) * e + Math.sin(e * Math.PI) * 0.1;
    player.vel.set(0, 0, 0);
    if (t >= 1) {
      player.pos.y = climb.ty;
      climb = null;
      climbCooldown = 0.4;
      climbArmed = false;
      onGround = true;
      coyoteT = 0.1;
      sfx.land(false);
    }
  } else {
    coyoteT -= dt; jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; wallRun.cool -= dt; hangCooldownT -= dt; ropeCooldownT -= dt; flagCooldownT -= dt;
    wallRun.dustT -= dt;

    const { wx, wz, fIn, wl } = readWish();
    parkour.wishX = wx; parkour.wishZ = wz;

    // Tightrope walking begins only on foot at an origin/end point.
    if (onGround && jumpBufT <= 0 && tryEnterTightrope()) return;

    const sprint = !moveSneak && (keys.has('ShiftLeft') || keys.has('ShiftRight') || (touchUI && touch.mag > 0.92));
    moveSprint = sprint;
    const maxSpeed = moveSneak ? SNEAK_SPEED : (sprint ? 5.8 : 3.7);

    // grapple pull + reel-in
    if (grapple.active) {
      _body.set(player.pos.x, player.pos.y + 1.3, player.pos.z);
      _to.copy(grapple.anchor).sub(_body);
      const d = _to.length() || 1;
      _to.divideScalar(d);
      if (onGround && d > grapple.ropeLen + 2.5) {
        releaseGrapple(); // rope slipped while grounded — let go cleanly
      } else {
        const pull = 5 + 22 * THREE.MathUtils.clamp((d - 1.6) / 3, 0, 1);
        player.vel.addScaledVector(_to, pull * dt);
        if (d > 2.3 && !onGround) grapple.ropeLen = Math.max(2.3, grapple.ropeLen - 1.9 * dt);
      }
    }

    // horizontal acceleration (snappy on ground, floaty in air — keep your momentum)
    const rate = onGround ? (wl > 0.001 ? 11 : 9) : 2.1;
    const blend = 1 - Math.exp(-rate * dt);
    player.vel.x += (wx * maxSpeed - player.vel.x) * blend;
    player.vel.z += (wz * maxSpeed - player.vel.z) * blend;

    // buffered jump: wall-jump beats ledge-climb beats plain jump
    if (jumpBufT > 0) {
      if (wallRun.active) { doWallJump(); jumpBufT = 0; climbArmed = true; }
      else if (onGround || coyoteT > 0) {
        player.vel.y = JUMP_VEL;
        onGround = false; coyoteT = 0; jumpBufT = 0;
        climbArmed = true;
        sfx.jump();
        burst(player.pos.x, player.pos.y + 0.05, player.pos.z, 4, [0x9a8a72], 0.8, 0.35, 3, 0.5);
      } else {
        climbArmed = true; // Space pressed mid-air also commits to a grab attempt
      }
    }
    // after a jump action: ropes/flags first, then ledge grabs
    if (!wallRun.active && climbArmed && tryCatchFlag()) return;
    if (!wallRun.active) tryGrabLedge();
    if (hang) return; // just grabbed — hang branch takes over next frame

    // gravity (wall-running mostly ignores it)
    const wasGround = onGround;
    if (!onGround) {
      player.vel.y -= GRAV * (wallRun.active ? 0.3 : 1) * dt;
      if (wallRun.active && player.vel.y < -1.4) player.vel.y = -1.4;
    }

    // integrate: horizontal (vertical-aware collision), vertical, grapple constraint
    collideMove3(player.pos, 0.34, player.vel.x * dt, 0);
    collideMove3(player.pos, 0.34, 0, player.vel.z * dt);
    const prevY = player.pos.y;
    player.pos.y += player.vel.y * dt;
    if (grapple.active) applyGrappleConstraint();
    if (player.vel.y > 0) {
      const ceil = ceilingHeightAt(player.pos.x, player.pos.z, prevY);
      if (Number.isFinite(ceil) && player.pos.y + 1.62 > ceil) {
        player.pos.y = Math.max(prevY, ceil - 1.62);
        player.vel.y = 0;
      }
    }

    // land / stick to slopes (never snap UP through a surface from below)
    const gY = groundHeightAt(player.pos.x, player.pos.z, prevY);
    if (player.pos.y < -30) {
      // Fell through an unfloored terrain opening: recover at the spawn point.
      const sy = groundHeightAt(world.playerSpawn.x, world.playerSpawn.z, 1000);
      player.pos.set(world.playerSpawn.x, Number.isFinite(sy) ? sy : 0, world.playerSpawn.z);
      player.vel.set(0, 0, 0);
      onGround = true; climbArmed = false;
      damagePlayer(10, player.pos.x, player.pos.z);
    } else if (player.pos.y <= gY) {
      if (!wasGround && player.vel.y < -7) {
        shakeAmt = Math.min(1, shakeAmt + 0.25);
        sfx.land(true);
        burst(player.pos.x, player.pos.y + 0.05, player.pos.z, 10, [0x9a8a72, 0x7d6c56], 1.6, 0.5, 3, 0.8);
      } else if (!wasGround && player.vel.y < -3) {
        sfx.land(false);
        burst(player.pos.x, player.pos.y + 0.05, player.pos.z, 5, [0x9a8a72], 1.1, 0.4, 3, 0.6);
      }
      // Fall damage: hard landings from height hurt, scaled by impact speed.
      // Soft tops (stall awnings, hay, tents, sacks, beds) reduce damage with
      // a surface multiplier, but hard falls always deal at least 1 damage.
      const impact = wasGround ? 0 : -player.vel.y;
      if (!wasGround && impact > 6) {
        const landNoise = (5 + impact * 0.45) * (moveSneak ? 0.45 : 1);
        emitNoise(landNoise, { aggressive: false, duration: 4 });
      }
      const softness = surfaceSoftnessAt(player.pos.x, player.pos.z, gY);
      if (!wasGround) landDip = Math.min(0.17, 0.025 + Math.max(0, impact) * 0.007);
      if (impact > FALL_SAFE_SPEED) {
        const dmg = Math.max(1, Math.round((impact - FALL_SAFE_SPEED) * FALL_DAMAGE_PER_SPEED * softness));
        damagePlayer(dmg, player.pos.x, player.pos.z);
      }
      player.pos.y = gY;
      if (player.vel.y < 0) player.vel.y = 0;
      onGround = true; coyoteT = 0.1; climbArmed = false;
    } else if (wasGround && player.vel.y <= 0.01 && gY >= player.pos.y - 0.6) {
      player.pos.y = gY;
      onGround = true; coyoteT = 0.1; climbArmed = false;
      if (player.vel.y < 0) player.vel.y = 0;
    } else {
      onGround = false;
    }

    detectWallRun(dt);
    // Mid-span rope collision: hang beneath and drift slowly along.
    if (!onGround && !wallRun.active && tryCatchRopeMid()) return;

    // sprint / grapple-speed FOV kick
    const speedNow = Math.hypot(player.vel.x, player.vel.z);
    const baseFov = BASE_FOV();
    const targetFov = ((sprint && speedNow > 4.5 && fIn > 0) || speedNow > 8.5) ? baseFov + 8 : baseFov;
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
  bobBlend += ((speed > 0.4 && (onGround || DEMO) ? 1 : 0) - bobBlend) * Math.min(1, dt * 6);
  if (!DEMO && onGround) {
    const prevSin = Math.sin(bobPhase * 2);
    bobPhase += speed * dt * 1.55;
    const curSin = Math.sin(bobPhase * 2);
    if (prevSin > 0 && curSin <= 0 && speed > 1) {
      stepAlt = !stepAlt;
      const th = world.terrainHeightAt ? world.terrainHeightAt(player.pos.x, player.pos.z) : 0;
      const onTerrain = th !== null && Math.abs(player.pos.y - th) < 0.14;
      sfx.footstep(stepAlt, onTerrain ? 'grass' : (player.pos.y > 0.35 ? 'wood' : 'stone'));
      const stepNoise = moveSneak ? 0.7 : (moveSprint ? 6.8 : 3.2);
      emitNoise(stepNoise, { aggressive: false, duration: moveSneak ? 1.2 : 1.8 });
    }
  }

  shakeAmt *= Math.exp(-5.5 * dt);
  landDip *= Math.exp(-6.5 * dt);
  soundPulse *= Math.exp(-3.5 * dt);
  crouchBlend += ((moveSneak ? 1 : 0) - crouchBlend) * Math.min(1, dt * 10);
  // Sound meter: slow baseline tied to ground speed/sprint/sneak + event pulses.
  const movingGround = onGround && speed > 0.35;
  let contNoise = 0;
  if (movingGround) {
    if (moveSneak) contNoise = 0.065 + Math.min(0.08, speed * 0.03);
    else contNoise = (moveSprint ? 0.32 : 0.12) + Math.min(0.42, speed * (moveSprint ? 0.065 : 0.05));
  }
  const targetNoise = Math.min(1, Math.max(contNoise, soundPulse));
  soundLevel += (targetNoise - soundLevel) * Math.min(1, dt * (targetNoise > soundLevel ? 12 : 5));
  const shX = (rand() - 0.5) * shakeAmt * 0.03;
  const shY = (rand() - 0.5) * shakeAmt * 0.045;
  const bobY = Math.sin(bobPhase * 2) * 0.045 * bobBlend + Math.sin(elapsed * 1.3) * 0.004;
  // strafe lean + wall-run tilt
  const r2 = { x: Math.cos(player.yaw), z: -Math.sin(player.yaw) };
  const strafeVel = player.vel.x * r2.x + player.vel.z * r2.z;
  wallRunRoll += ((wallRun.active ? wallRun.rollTarget : 0) - wallRunRoll) * Math.min(1, dt * 10);
  const roll = THREE.MathUtils.clamp(-strafeVel * 0.008, -0.04, 0.04)
    + Math.sin(bobPhase) * 0.005 * bobBlend + shX * 0.6 + wallRunRoll;
  const climbDip = climb ? Math.sin(Math.min(1, climb.t) * Math.PI) * -0.06 : 0;
  if (thirdPerson) {
    updateThirdPersonCamera(dt);
  } else {
    const eyeH = 1.62 - 0.48 * crouchBlend;
    camera.position.set(player.pos.x, player.pos.y + eyeH + bobY + shY - landDip, player.pos.z);
    camera.rotation.set(player.pitch + shX * 0.4 + climbDip, player.yaw, roll);
  }

  updateFists(dt, speedFactor);
  updateGrappleVisual(dt);
  updatePickups(dt);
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
let lastHudHp = -1, lastHudStatus = '', hudPollT = 0;
function updateHUD(force = false) {
  const hpInt = Math.ceil(hp);
  if (force || hpInt !== lastHudHp) {
    lastHudHp = hpInt;
    healthFill.style.width = `${Math.max(0, hp)}%`;
    healthFill.style.background = hp > 55 ? 'linear-gradient(180deg,#b8543c,#8f2f20)' : hp > 28 ? 'linear-gradient(180deg,#d98a3c,#b35c1e)' : 'linear-gradient(180deg,#e0483a,#a81f14)';
    healthText.textContent = `${hpInt}`;
  }
  if (force || hudPollT <= 0) {
    hudPollT = 0.25;
    let alive = 0, activePacks = 0, activeHordes = 0, huntingHordes = 0;
    for (const z of zombies) if (!z.dead) alive++;
    for (const pk of packs) if (packAliveCount(pk) > 0) activePacks++;
    for (const h of hordes) {
      if (hordeAliveCount(h) === 0) continue;
      activeHordes++;
      if (h.mode === 'hunting' || h.mode === 'searching') huntingHordes++;
    }
    let statusTxt;
    if (huntingHordes > 0) statusTxt = `HORDE HUNTING · ${alive}`;
    else if (activeHordes > 0) statusTxt = `HORDE SWEEP · ${alive}`;
    else if (activePacks > 0) statusTxt = `${activePacks} ${activePacks === 1 ? 'Pack' : 'Packs'} · ${alive}`;
    else statusTxt = `${alive} Roaming`;
    if (statusTxt !== lastHudStatus) {
      lastHudStatus = statusTxt;
      waveText.textContent = statusTxt;
      waveText.style.color = huntingHordes > 0 ? '#ff6454' : activeHordes > 0 ? '#f0a24a' : '';
    }
  }
}

function drawMinimap() {
  if (!minimapOn) return;
  const w = minimapCanvas.width, h = minimapCanvas.height;
  const b = world.bounds;
  const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
  const pad = 6;
  const s = Math.min((w - pad * 2) / bw, (h - pad * 2) / bd);
  const ox = (w - bw * s) / 2, oz = (h - bd * s) / 2;
  const mx = (x) => ox + (x - b.minX) * s;
  const mz = (z) => oz + (z - b.minZ) * s;
  mctx.clearRect(0, 0, w, h);
  mctx.fillStyle = 'rgba(18,14,10,0.82)';
  mctx.fillRect(0, 0, w, h);
  mctx.fillStyle = '#241d18';
  mctx.fillRect(mx(b.minX), mz(b.minZ), bw * s, bd * s);
  for (const r of world.minimapRects) {
    mctx.fillStyle = r.color;
    mctx.fillRect(mx(r.x - r.w / 2), mz(r.z - r.d / 2), Math.max(2, mx(r.x + r.w / 2) - mx(r.x - r.w / 2)), Math.max(2, mz(r.z + r.d / 2) - mz(r.z - r.d / 2)));
  }
  mctx.fillStyle = '#ffb054';
  for (const t of world.torches) { mctx.beginPath(); mctx.arc(mx(t.x), mz(t.z), 1.4, 0, 7); mctx.fill(); }
  // Faint horde rings so sweeping/hunting virus swells read clearly on the minimap.
  for (const hr of hordes) {
    if (hordeAliveCount(hr) === 0) continue;
    mctx.strokeStyle = hr.mode === 'hunting' ? 'rgba(255,48,48,0.55)' : 'rgba(255,150,48,0.45)';
    mctx.lineWidth = 1.4;
    mctx.beginPath();
    mctx.arc(mx(hr.cx), mz(hr.cz), Math.max(6, 10 * s), 0, Math.PI * 2);
    mctx.stroke();
  }
  // Batch minimap markers by tier: corpses (gray), loners (amber), packs (orange-red), hordes (bright crimson).
  mctx.fillStyle = '#6a6a6a';
  mctx.beginPath();
  for (const z of zombies) if (z.dead) mctx.rect(mx(z.x) - 1.5, mz(z.z) - 1.5, 3, 3);
  mctx.fill();
  mctx.fillStyle = '#c88238';
  mctx.beginPath();
  for (const z of zombies) if (!z.dead && !z.pack) mctx.rect(mx(z.x) - 1.8, mz(z.z) - 1.8, 3.6, 3.6);
  mctx.fill();
  mctx.fillStyle = '#e04c30';
  mctx.beginPath();
  for (const z of zombies) if (!z.dead && z.pack && !z.pack.horde) mctx.rect(mx(z.x) - 2, mz(z.z) - 2, 4, 4);
  mctx.fill();
  mctx.fillStyle = '#ff2030';
  mctx.beginPath();
  for (const z of zombies) if (!z.dead && z.pack && z.pack.horde) mctx.rect(mx(z.x) - 2.2, mz(z.z) - 2.2, 4.4, 4.4);
  mctx.fill();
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

// ---------------------------------------------------------------- F1 debug overlay
const fmtStatInt = (n) => Math.round(n).toLocaleString('en-US');
function renderDebugInfo() {
  if (!debugInfoOn || !debugText) return;
  const info = renderer.info;
  let alive = 0, soloAlive = 0;
  for (const z of zombies) if (!z.dead) { alive++; if (!z.pack) soloAlive++; }
  let activePacks = 0, freePacks = 0, huntingPacks = 0;
  for (const pk of packs) {
    if (packAliveCount(pk) === 0) continue;
    activePacks++;
    if (!pk.horde) freePacks++;
    if (pk.state === 'aggressive') huntingPacks++;
  }
  let activeHordes = 0, sweepingHordes = 0, huntingHordes = 0, dissipatingHordes = 0;
  for (const h of hordes) {
    if (hordeAliveCount(h) === 0) continue;
    activeHordes++;
    if (h.dissipating) dissipatingHordes++;
    else if (h.mode === 'sweeping') sweepingHordes++;
    else huntingHordes++;
  }
  let motion = FLY_MODE ? 'flying' : (onGround ? 'grounded' : 'airborne');
  if (hang) motion = 'hanging';
  else if (climb) motion = 'climbing';
  else if (ropeWalk) motion = 'tightrope';
  else if (ropeHang) motion = 'rope-hang';
  else if (flagSwing) motion = 'flag-swing';
  else if (wallRun.active) motion = 'wall-run';
  else if (grapple.active) motion = 'grapple';
  const spd = Math.hypot(player.vel.x, player.vel.z);
  const yawDeg = THREE.MathUtils.radToDeg(player.yaw);
  const pitchDeg = THREE.MathUtils.radToDeg(player.pitch);
  const row = (label, value) => label.padEnd(9) + value;
  const fpsLine = dbgFps > 0 ? `${dbgFps.toFixed(1)} fps (${dbgMs.toFixed(1)} ms)` : 'measuring…';
  debugText.textContent = [
    row('FPS', fpsLine),
    row('Render', `${info.render.calls} calls · ${fmtStatInt(info.render.triangles)} tris`),
    row('Memory', `${fmtStatInt(info.memory.geometries)} geo · ${info.memory.textures} tex · ${renderer.getPixelRatio().toFixed(2)}x`),
    row('Batch', `${batchInfo.batches} chunks · ${fmtStatInt(batchInfo.sourceMeshes)} src meshes`),
    row('Zombies', `${alive} alive / ${zombies.length} total · ${soloAlive} loners`),
    row('Packs', `${activePacks} total · ${freePacks} free · ${huntingPacks} aggro (6–12 cap)`),
    row('Hordes', `${activeHordes} active · ${dissipatingHordes} dissipating · ${sweepingHordes} sweeping · ${huntingHordes} hunting`),
    row('Director', `${director.phase} · int ${Math.round(director.intensity * 100)}% · next ${Math.max(0, director.swellCooldown).toFixed(0)}s · swells ${director.hordesTriggered}`),
    row('Player', `${player.pos.x.toFixed(1)}, ${player.pos.y.toFixed(2)}, ${player.pos.z.toFixed(1)} · ${spd.toFixed(2)} m/s`),
    row('Motion', `${motion} · vy ${player.vel.y.toFixed(2)} · yaw ${yawDeg.toFixed(0)}° · pitch ${pitchDeg.toFixed(0)}°`),
    row('Stealth', `${moveSneak ? 'sneaking' : 'normal'} · noise ${Math.round(soundLevel * 100)}% · crouch ${(crouchBlend * 100).toFixed(0)}%`),
    row('Status', `${mode}${FLY_MODE ? ' · FLY' : ''}${DEMO ? ' (demo)' : ''}${PLAYER_INVINCIBLE ? ' · invincible' : ''} · HP ${Math.ceil(hp)}`),
    row('Map', `${world.mapName || world.mapId || 'unknown'} · ${innerWidth}×${innerHeight}`),
  ].join('\n');
}
function setDebugInfo(on) {
  debugInfoOn = !!on;
  if (debugPanel) {
    debugPanel.classList.toggle('visible', debugInfoOn);
    debugPanel.setAttribute('aria-hidden', String(!debugInfoOn));
  }
  dbgFrames = 0; dbgTime = 0; dbgFps = 0; dbgMs = 0;
  if (debugInfoOn) renderDebugInfo();
  else if (debugText) debugText.textContent = '';
}
function updateDebugInfo(rawDt) {
  if (!debugInfoOn) return;
  if (!(rawDt > 0) || rawDt > 1) { dbgFrames = 0; dbgTime = 0; return; }
  dbgFrames++;
  dbgTime += rawDt;
  if (dbgTime < 0.25) return;
  dbgFps = dbgFrames / dbgTime;
  dbgMs = 1000 / dbgFps;
  dbgFrames = 0; dbgTime = 0;
  renderDebugInfo();
}

// ---------------------------------------------------------------- reset
function resetGame() {
  removeZombieSprites();
  hp = 100; lastHurtT = 99;
  const spawnY = groundHeightAt(world.playerSpawn.x, world.playerSpawn.z, 1000);
  player.pos.set(world.playerSpawn.x, Number.isFinite(spawnY) ? spawnY : 0, world.playerSpawn.z);
  player.vel.set(0, 0, 0);
  onGround = true; coyoteT = 0; jumpBufT = 0;
  climb = null; climbCooldown = 0;
  hang = null; hangCooldownT = 0; hangCooldownRect = null; climbArmed = false;
  ropeWalk = null; ropeHang = null; ropeCooldownT = 0; ropeCooldownObj = null;
  flagSwing = null; flagCooldownT = 0; flagCooldownObj = null;
  for (const f of flags) f.clothPivot.rotation.y = 0;
  wallRun.active = false; wallRunRoll = 0;
  grapple.active = false; grapple.visualT = 0; grapple.held = false;
  player.yaw = world.playerSpawn.yaw;
  player.pitch = -0.02;
  if (FLY_MODE) {
    player.pos.y += FLY_START_ALT;
    player.pitch = -0.18;
    onGround = false;
  }
  punchT = 0; punchCooldown = 0; punchKick = false; shakeAmt = 0; damageFlashAmt = 0; landDip = 0;
  lastZombieGroanAt = -99;
  soundPulse = 0; soundLevel = 0; crouchBlend = 0; moveSneak = false; moveSprint = false;
  for (let i = 0; i < PMAX; i++) { particles[i].life = 0; pPos[i * 3 + 1] = -999; }
  initDirectorPopulation();
  updateHUD(true);
  updateStealthHUD();
}

// ---------------------------------------------------------------- input
function startFromOverlay() {
  sfx.ensure();
  if (mode === 'dead') {
    resetGame();
    mode = 'menu';
  }
  if (touchUI) {
    // No pointer lock on touch — just play. Look is drag-based instead.
    setOverlay(false);
    if (mode === 'menu' || mode === 'paused') mode = 'playing';
    return;
  }
  try {
    const r = canvas.requestPointerLock();
    if (r && r.catch) r.catch(() => {});
  } catch { /* pointer lock unavailable — stay in menu */ }
  if (DEMO) { setOverlay(false); mode = 'playing'; }
}

overlay.addEventListener('click', startFromOverlay);
{
  const dbgBtn = document.getElementById('swarmDebugBtn');
  if (dbgBtn) dbgBtn.addEventListener('click', (e) => { e.stopPropagation(); triggerSwarmDebugUI(); });
}

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (TEST_MODE) {
    // Test mode never pauses or shows the menu on pointer-lock exit; the
    // observation camera simply stops capturing the mouse (click again to lock).
    setOverlay(false);
    if (mode !== 'dead') mode = 'playing';
    if (locked) testLookDragging = false;
    return;
  }
  if (DEMO) { setOverlay(false); if (mode !== 'dead') mode = 'playing'; return; }
  if (locked) {
    flyLookDragging = false;
    setOverlay(false);
    if (mode === 'menu' || mode === 'paused') mode = 'playing';
  } else if (mode === 'playing') {
    mode = 'paused';
    mouse.down = false; mouse.right = false; grappleKey = false; releaseGrapple(false);
    overlayTitle.textContent = 'Paused';
    overlayBtn.textContent = 'Back to the fight';
    setOverlay(true, true); // keybind reminders only on the pause screen
  }
});

document.addEventListener('mousemove', (e) => {
  if (TEST_MODE) {
    // Normal look controls for the detached test camera: pointer-lock mouse
    // look when captured, or click-drag fallback when pointer lock is absent.
    if (locked) {
      applyTestLook(e.movementX, e.movementY);
    } else if (testLookDragging) {
      const dx = e.clientX - testLookLastX;
      const dy = e.clientY - testLookLastY;
      testLookLastX = e.clientX; testLookLastY = e.clientY;
      applyTestLook(dx, dy);
    }
    return;
  }
  if (FLY_MODE && !locked) {
    if (flyLookDragging) {
      const dx = e.clientX - flyLookLastX, dy = e.clientY - flyLookLastY;
      flyLookLastX = e.clientX; flyLookLastY = e.clientY;
      player.yaw -= dx * 0.0021;
      player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - dy * 0.0021));
    }
    return;
  }
  if (!locked) return;
  player.yaw -= e.movementX * 0.0021;
  player.pitch -= e.movementY * 0.0021;
  player.pitch = Math.max(-1.35, Math.min(1.35, player.pitch));
  sway.vx = THREE.MathUtils.clamp(sway.vx + e.movementX * 0.11, -3.2, 3.2);
  sway.vy = THREE.MathUtils.clamp(sway.vy + e.movementY * 0.09, -2.6, 2.6);
});

canvas.addEventListener('mousedown', (e) => {
  if (TEST_MODE) {
    if (e.button === 0) {
      testLookDragging = true;
      testLookLastX = e.clientX; testLookLastY = e.clientY;
      if (!locked && !touchUI) {
        try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* drag fallback */ }
      }
    }
    return;
  }
  if (FLY_MODE) {
    if (e.button === 0 && !locked && !touchUI) {
      flyLookDragging = true;
      flyLookLastX = e.clientX; flyLookLastY = e.clientY;
      try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* drag fallback */ }
    }
    return;
  }
  if (!locked) return;
  if (e.button === 0) { mouse.down = true; tryPunch(); }
  if (e.button === 2) { mouse.right = true; tryFireGrapple(); }
});
addEventListener('mouseup', (e) => {
  if (TEST_MODE && e.button === 0) testLookDragging = false;
  if (FLY_MODE && e.button === 0) flyLookDragging = false;
  if (FLY_MODE) return;
  if (e.button === 0) mouse.down = false;
  if (e.button === 2) { mouse.right = false; releaseGrapple(); }
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => { if (locked) e.preventDefault(); });

addEventListener('keydown', (e) => {
  if (e.code === 'F1') {
    e.preventDefault();
    if (!e.repeat) setDebugInfo(!debugInfoOn);
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyM') {
    minimapOn = !minimapOn;
    minimapCanvas.style.display = minimapOn ? 'block' : 'none';
  }
  if (e.code === 'KeyB') setCollisionDebug(!debugBoxes);
  if (e.code === 'KeyT') setThirdPerson(!thirdPerson);
  if (e.code === 'KeyH') triggerSwarmDebugUI();
  if (e.code === 'KeyF') {
    if (mode === 'playing' && locked) tryPunch();
  }
  if (e.code === 'KeyE' && mode === 'playing' && locked) tryKick();
  if (e.code === 'Space') {
    if (mode === 'playing' && locked && !FLY_MODE) jumpBufT = 0.12;
    else if (overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  }
  if (e.code === 'KeyG' && mode === 'playing' && locked && !FLY_MODE) { grappleKey = true; tryFireGrapple(); }
  if (e.code === 'Enter' && overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  if (e.code === 'KeyR' && (mode === 'playing' || mode === 'dead')) {
    resetGame();
    if (mode === 'dead') { mode = 'menu'; setOverlay(true, false); }
  }
});
addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyG') { grappleKey = false; releaseGrapple(); }
});
addEventListener('blur', () => { keys.clear(); mouse.down = false; mouse.right = false; grappleKey = false; touchSneak = false; testLookDragging = false; flyLookDragging = false; releaseGrapple(false); });
addEventListener('wheel', (e) => {
  if (!thirdPerson) return;
  thirdPersonDist = THREE.MathUtils.clamp(thirdPersonDist + Math.sign(e.deltaY) * 0.5, 2.2, 9);
}, { passive: true });

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.fov = TEST_MODE ? TEST_CAM_FOV : BASE_FOV();
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  if (TEST_MODE) applyTestCamera();
});

// ---------------------------------------------------------------- touch controls
// The left half of the screen is a floating movement stick: touching anywhere
// on the left places the stick under your thumb, and dragging from there moves
// the player. Touches on the right half drag the camera/look direction.
const joyBase = $('joyBase'), joyKnob = $('joyKnob');
function moveJoy(t) {
  const maxR = joyBase.offsetWidth / 2 - 8;
  let dx = t.clientX - touch.joyCx, dy = t.clientY - touch.joyCy;
  const len = Math.hypot(dx, dy);
  if (len > maxR) { dx *= maxR / len; dy *= maxR / len; }
  joyKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  touch.x = dx / maxR; touch.y = dy / maxR; touch.mag = Math.min(1, len / maxR);
}
function startJoy(t) {
  touch.joyId = t.identifier;
  const r = joyBase.offsetWidth / 2 || 62;
  touch.joyCx = THREE.MathUtils.clamp(t.clientX, r + 4, Math.max(r + 4, innerWidth - r - 4));
  touch.joyCy = THREE.MathUtils.clamp(t.clientY, r + 4, Math.max(r + 4, innerHeight - r - 4));
  joyBase.style.left = `${touch.joyCx}px`;
  joyBase.style.top = `${touch.joyCy}px`;
  joyBase.classList.add('active');
  moveJoy(t);
}
function resetJoy() {
  touch.joyId = null; touch.x = 0; touch.y = 0; touch.mag = 0;
  joyBase.classList.remove('active');
  joyKnob.style.transform = 'translate(-50%, -50%)';
}

canvas.addEventListener('touchstart', (e) => {
  activateTouchUI();
  for (const t of e.changedTouches) {
    if (t.clientX < innerWidth * 0.5) {
      if (touch.joyId === null) startJoy(t);
      continue;
    }
    if (touch.lookId === null) { touch.lookId = t.identifier; touch.lx = t.clientX; touch.ly = t.clientY; }
  }
  e.preventDefault();
}, { passive: false });
canvas.addEventListener('touchmove', (e) => {
  for (const t of e.changedTouches) {
    if (t.identifier === touch.joyId) { moveJoy(t); continue; }
    if (t.identifier !== touch.lookId) continue;
    const dx = t.clientX - touch.lx, dy = t.clientY - touch.ly;
    touch.lx = t.clientX; touch.ly = t.clientY;
    if (mode === 'playing') {
      if (TEST_MODE) {
        applyTestLook(dx, dy, 0.0042);
      } else {
        player.yaw -= dx * 0.0042;
        player.pitch = THREE.MathUtils.clamp(player.pitch - dy * 0.0042, -1.35, 1.35);
      }
      sway.vx = THREE.MathUtils.clamp(sway.vx + dx * 0.05, -3.2, 3.2);
      sway.vy = THREE.MathUtils.clamp(sway.vy + dy * 0.04, -2.6, 2.6);
    }
  }
  e.preventDefault();
}, { passive: false });
const touchEnd = (e) => {
  for (const t of e.changedTouches) {
    if (t.identifier === touch.joyId) resetJoy();
    if (t.identifier === touch.lookId) touch.lookId = null;
  }
};
canvas.addEventListener('touchend', touchEnd);
canvas.addEventListener('touchcancel', touchEnd);

function bindTouchBtn(id, down, up) {
  const el = $(id);
  el.addEventListener('touchstart', (e) => { e.preventDefault(); activateTouchUI(); down(); }, { passive: false });
  if (up) {
    const end = (e) => { e.preventDefault(); up(); };
    el.addEventListener('touchend', end, { passive: false });
    el.addEventListener('touchcancel', end, { passive: false });
  }
}
bindTouchBtn('btnJump', () => { if (mode === 'playing') jumpBufT = 0.12; });
bindTouchBtn('btnPunch',
  () => { if (mode === 'playing') { mouse.down = true; tryPunch(); } },
  () => { mouse.down = false; });
bindTouchBtn('btnGrapple',
  () => { if (mode === 'playing') tryFireGrapple(); },
  () => releaseGrapple());
bindTouchBtn('btnSneak',
  () => { touchSneak = true; },
  () => { touchSneak = false; });
bindTouchBtn('btnPause', () => {
  if (mode !== 'playing') return;
  mode = 'paused';
  mouse.down = false; mouse.right = false; grappleKey = false;
  releaseGrapple(false);
  overlayTitle.textContent = 'Paused';
  overlayBtn.textContent = 'Back to the fight';
  setOverlay(true, true); // keybind reminders only on the pause screen
});

// ---------------------------------------------------------------- main loop
resetGame();
if (TEST_MODE) {
  setupTestMode();
} else if (FLY_MODE) {
  setOverlay(false);
  mode = 'playing';
} else if (DEMO) {
  setOverlay(false);
  mode = 'playing';
} else {
  setOverlay(true, false);
  mode = 'menu';
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(0.05, rawDt);
  elapsed += dt;

  flowComputesLeft = FLOW_COMPUTE_BUDGET_PER_FRAME;
  hudPollT = Math.max(0, hudPollT - dt);

  if (TEST_MODE) {
    // Observation scene: camera is detached overhead; bait moves on its own.
    updateTestCameraLook();
    updateTestMode(dt);
    updatePacksAndHordes(dt);
    updateHordeLadders(dt);
    updateSoloFlow(dt);
    rebuildSepGrid();
    for (let zi = 0; zi < zombies.length; zi++) updateZombie(zombies[zi], dt, zi);
    updateHordeOrganization(dt);
    updateHUD();
    updateStealthHUD();
  } else if (mode === 'playing') {
    updatePlayer(dt);
    updatePunch(dt);
    updatePacksAndHordes(dt);
    updateHordeLadders(dt);
    updateSoloFlow(dt);
    rebuildSepGrid();
    for (let zi = 0; zi < zombies.length; zi++) updateZombie(zombies[zi], dt, zi);
    updateHordeOrganization(dt);
    updateDirector(dt);
    updateHUD();
    updateStealthHUD();
  } else if (mode === 'dead') {
    // crumple to the cobbles
    camera.position.y += (0.55 - camera.position.y) * Math.min(1, dt * 3);
    camera.rotation.z += (0.55 - camera.rotation.z) * Math.min(1, dt * 3);
    for (const z of zombies) { if (!z.dead) { z.animT += dt * 0.4; } }
  } else if (mode === 'paused') {
    // Freeze the view exactly where the player paused — no camera jump or pan.
  } else {
    // start menu attract camera: slow pan across the square
    const targetYaw = Math.sin(elapsed * 0.16) * 0.55;
    player.yaw += (targetYaw - player.yaw) * Math.min(1, dt * 2);
    player.pitch = -0.03 + Math.sin(elapsed * 0.23) * 0.02;
    if (thirdPerson) {
      updateThirdPersonCamera(dt);
    } else {
      camera.position.set(world.playerSpawn.x, 1.62 + Math.sin(elapsed * 1.3) * 0.005, world.playerSpawn.z);
      camera.rotation.set(player.pitch, player.yaw, 0);
    }
    bobBlend = 0;
    for (const z of zombies) {
      if (!z.dead) z.animT += dt * 0.7;
    }
    updateFists(dt, 0);
  }

  updateTorches(dt);
  updateFlagsVisual(dt);
  updatePlayerRig();
  updateParticles(dt);
  syncZombieBatches();

  // Sky dome follows the camera; key light + shadow frustum follow the player
  // (or stay on the map centre in top-down ?test mode).
  skyAnchor.position.set(camera.position.x, 0, camera.position.z);
  if (TEST_MODE) {
    const sx = testTower ? testTower.x : TEST_CENTER.x;
    const sz = testTower ? testTower.z : TEST_CENTER.z;
    sun.target.position.set(sx, 0, sz);
    sun.position.set(sx - 30, 24, sz - 18);
  } else {
    sun.target.position.set(player.pos.x, 0, player.pos.z);
    sun.position.set(player.pos.x - 30, 24, player.pos.z - 18);
  }
  updateDistanceCulling(dt);

  // hitmarker + damage flash decay
  if (hitT > 0) { hitT -= dt; hitmarker.style.opacity = String(Math.max(0, hitT / 0.14)); }
  else hitmarker.style.opacity = '0';
  if (damageFlashAmt > 0.01) {
    damageFlashAmt *= Math.exp(-4.5 * dt);
    damageFlash.style.opacity = String(damageFlashAmt * 0.8);
  } else if (damageFlash.style.opacity !== '0') {
    damageFlash.style.opacity = '0';
  }

  drawMinimap();
  renderer.render(scene, camera);
  updateDebugInfo(rawDt);
}
animate();

window.__zpfReady = true;
window.__zpf = {
  scene, camera, player, zombies: () => zombies, damageZombie, tryPunch, tryKick, resetGame,
  setMode: (m) => { mode = m; },
  keys, touch, isTouchUI: () => touchUI, groundHeightAt, surfaceSoftnessAt, tryFireGrapple, releaseGrapple,
  invincible: () => PLAYER_INVINCIBLE,
  flyMode: () => FLY_MODE,
  flyInfo: () => ({
    enabled: FLY_MODE, pos: player.pos.toArray(), vel: player.vel.toArray(),
    baseSpeed: FLY_SPEED, shiftSpeed: FLY_SHIFT_SPEED,
    minY: FLY_MIN_Y, maxY: FLY_MAX_Y,
  }),
  testInfo: () => {
    let alive = 0, activeHordes = 0, activePacks = 0, loners = 0;
    for (const z of zombies) if (!z.dead) { alive++; if (!z.pack) loners++; }
    for (const pk of packs) if (packAliveCount(pk) > 0) activePacks++;
    for (const h of hordes) if (hordeAliveCount(h) > 0) activeHordes++;
    const st = testTowerStats();
    let dissipating = 0;
    for (const h of hordes) if (h.dissipating) dissipating++;
    return {
      testMode: TEST_MODE, time: +testTime.toFixed(1), baitActive: testBaitActive,
      phase: testPhase(),
      bait: player.pos.toArray().map((v) => +v.toFixed(2)),
      camera: camera.position.toArray().map((v) => +v.toFixed(2)),
      cameraLook: { yaw: +testCamYaw.toFixed(3), pitch: +testCamPitch.toFixed(3), locked },
      tower: testTower ? [+testTower.x.toFixed(1), +testTower.y.toFixed(2), +testTower.z.toFixed(1)] : null,
      towerZombies: st.towerZ, ladderHordes: st.ladderHordes,
      pyramidSize: st.baseCount, pyramidLayers: st.layers,
      stacked: st.base, climbing: st.climbers, totalClimbs: st.totalClimbs,
      dissipatingHordes: dissipating,
      alive, hordes: activeHordes, packs: activePacks, loners,
    };
  },
  setTestTime: (t) => { testTime = Math.max(0, Number(t) || 0); },
  triggerSwarm: (n = 100) => { const r = triggerDebugSwarm(n); return { created: r.created, hordeId: r.horde ? r.horde.id : null, packs: r.packs, total: r.total }; },
  triggerDirectorHorde: (opts = {}) => {
    const h = spawnDirectorHorde(opts);
    return h ? { hordeId: h.id, packs: h.packs.length, alive: hordeAliveCount(h), mode: h.mode } : null;
  },
  packInfo: () => packs.map(pk => ({
    id: pk.id, hordeId: pk.horde ? pk.horde.id : null, lane: pk.lane,
    debug: pk.debug, natural: pk.natural, state: pk.state, stateT: +pk.stateT.toFixed(2),
    alive: packAliveCount(pk),
    centroid: [+pk.cx.toFixed(1), +pk.cz.toFixed(1)],
    quietT: +pk.quietT.toFixed(1), shedT: +pk.shedT.toFixed(1),
    hordeCooldown: +pk.hordeCooldown.toFixed(1),
    flowReady: pk.flowReady,
  })),
  hordeInfo: () => hordes.map(h => ({
    id: h.id, debug: h.debug, natural: h.natural, directorSpawned: h.directorSpawned,
    mode: h.mode, packs: h.packs.length, alive: hordeAliveCount(h),
    centroid: [+h.cx.toFixed(1), +h.cz.toFixed(1)],
    swellT: +h.swellT.toFixed(1), swellDuration: +h.swellDuration.toFixed(1),
    sawPlayer: h.sawPlayer, loseT: +h.loseT.toFixed(1),
    dissipating: !!h.dissipating, dissipatedPacks: h.dissipateReleased || 0,
    dissipateInterval: +(h.dissipateInterval || 0).toFixed(2),
    waypoint: h.waypoints[h.wpIdx] ? [+h.waypoints[h.wpIdx].x.toFixed(1), +h.waypoints[h.wpIdx].z.toFixed(1)] : null,
    ladder: h.ladder ? {
      foot: [+h.ladder.anchorX.toFixed(1), +h.ladder.anchorZ.toFixed(1)],
      land: [+h.ladder.landX.toFixed(1), +h.ladder.landY.toFixed(2), +h.ladder.landZ.toFixed(1)],
      layers: h.ladder.layers, baseCount: h.ladder.baseCount,
      baseFilled: h.ladder.baseSlots.reduce((n, s) => n + (s ? 1 : 0), 0),
      climbers: h.ladder.activeClimbers, onRoof: h.ladder.onRoofCount,
      roofCap: h.ladder.roofCap, totalClimbs: h.ladder.totalClimbs || 0,
    } : null,
  })),
  ladderInfo: () => hordes.map(h => {
    const ly = h.ladder;
    if (!ly) return { hordeId: h.id, ladder: null };
    let base = 0, climbers = 0, roof = 0;
    for (const pk of h.packs) {
      for (const z of pk.zombies) {
        if (!z || z.dead) continue;
        if (z.ladderRole === 'base' && z.ladderH === ly) base++;
        else if (z.ladderRole === 'climb' && z.ladderH === ly) climbers++;
        else if (z.y > ly.baseY + ly.profile.wallH - 0.62) roof++;
      }
    }
    return {
      hordeId: h.id, mode: h.mode,
      foot: [+ly.anchorX.toFixed(2), +ly.baseY.toFixed(2), +ly.anchorZ.toFixed(2)],
      land: [+ly.landX.toFixed(2), +ly.landY.toFixed(2), +ly.landZ.toFixed(2)],
      eaveSide: ly.eaveSide, layers: ly.layers, baseCount: ly.baseCount, baseFilled: base,
      climbers, roof, roofCap: ly.roofCap, totalClimbs: ly.totalClimbs || 0,
    };
  }),
  directorInfo: () => ({
    phase: director.phase, phaseT: +director.phaseT.toFixed(1),
    intensity: +director.intensity.toFixed(2),
    swellCooldown: +director.swellCooldown.toFixed(1),
    hordesTriggered: director.hordesTriggered,
  }),
  swarmInfo: () => packs.map(pk => ({
    id: pk.id, hordeId: pk.horde ? pk.horde.id : null, debug: pk.debug, natural: pk.natural,
    state: pk.state, stateT: +pk.stateT.toFixed(2),
    alive: packAliveCount(pk),
    flowReady: pk.horde ? pk.horde.lanes[laneIndexForPack(pk)].flowReady : pk.flowReady,
    quietT: +pk.quietT.toFixed(1),
  })),
  hordeCheck: () => { organizeHordes(); return { packs: packs.length, hordes: hordes.length }; },
  flowGridInfo: () => {
    const g = buildFlowGrid();
    let surfaceOpen = 0, underOpen = 0, ramps = 0;
    for (let i = 0; i < g.n0; i++) {
      if (!g.blocked[i]) surfaceOpen++;
      if (!g.blocked[g.n0 + i]) underOpen++;
      if (g.ramp[i]) ramps++;
    }
    return { cols: g.cols, rows: g.rows, cells: g.n0, surfaceOpen, underOpen, ramps };
  },
  flowProbe: (tx, tz, ty, x, z, y = 0) => {
    const p = window.__zpfProbe || (window.__zpfProbe = {
      flowDist: null, flowDirX: null, flowDirZ: null,
      flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
      flowTargetX: 0, flowTargetZ: 0, flowTimer: 0, flowReady: false,
    });
    p.flowGoalLayer = -1; p.flowGoalIx = -1; p.flowGoalIz = -1; p.flowReady = false;
    if (!computeFlowField(p, tx, tz, ty)) return null;
    const d = sampleFlowDir(p, x, z, y);
    return d ? { x: +d.x.toFixed(2), z: +d.z.toFixed(2) } : null;
  },
  terrainHeightAt: (x, z) => (world.terrainHeightAt ? world.terrainHeightAt(x, z) : 0),
  rawTerrainHeightAt: (x, z) => (world.rawTerrainHeightAt ? world.rawTerrainHeightAt(x, z) : 0),
  jump: () => { jumpBufT = 0.12; },
  catalog: world.catalog || {}, instances: world.instances || [], ropes, flags,
  setCollisionDebug, toggleCollisionDebug: () => setCollisionDebug(!debugBoxes),
  setThirdPerson, setThirdPersonDistance: (d) => { thirdPersonDist = THREE.MathUtils.clamp(d, 2.2, 9); },
  setDebugInfo, toggleDebugInfo: () => setDebugInfo(!debugInfoOn),
  debugState: () => ({ boxes: debugBoxes, thirdPerson, thirdPersonDist, info: debugInfoOn }),
  stealth: () => ({
    sneaking: moveSneak, sprinting: moveSprint,
    sound: +soundLevel.toFixed(2), pulse: +soundPulse.toFixed(2),
    crouch: +crouchBlend.toFixed(2),
  }),
  perf: () => {
    let meshTotal = 0, frustumOff = 0, visibleMeshes = 0;
    scene.traverse((o) => {
      if (!o.isMesh && !o.isLine && !o.isSprite) return;
      if (o.isMesh) meshTotal++;
      if (o.frustumCulled === false) frustumOff++;
      if (o.visible) visibleMeshes++;
    });
    return {
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      lines: renderer.info.render.lines,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      instancesTotal: instanceCullEntries.length,
      instancesVisibleByDistance: visibleInstanceCount,
      instancesHiddenByDistance: instanceCullEntries.length - visibleInstanceCount,
      meshes: meshTotal,
      renderablesVisible: visibleMeshes,
      frustumCullingDisabled: frustumOff,
      fogFar: scene.fog?.far ?? null,
      batchedSourceMeshes: batchInfo.sourceMeshes,
      batchedChunks: batchInfo.batches,
    };
  },
  physics: () => ({
    y: player.pos.y, vy: player.vel.y, onGround,
    climbing: !!climb, hanging: !!hang, wallRunning: wallRun.active,
    ropeWalking: !!ropeWalk, ropeHanging: !!ropeHang, flagSwinging: !!flagSwing,
    ropeInfo: ropeWalk ? { s: +ropeWalk.s.toFixed(2), len: +ropeWalk.rope.length.toFixed(2) } : ropeHang ? { s: +ropeHang.s.toFixed(2), len: +ropeHang.rope.length.toFixed(2) } : null,
    hangInfo: hang ? { kind: hang.rect.kind || 'rect', s: +hang.s.toFixed(2), topY: hang.rect.topY,
      ...(hang.rect.kind === 'circle' ? { cx: hang.rect.cx, cz: hang.rect.cz, r: hang.rect.r }
        : hang.rect.kind === 'eave' ? { ox: hang.rect.ox, oz: hang.rect.oz, tx: hang.rect.tx, tz: hang.rect.tz, nx: hang.rect.nx, nz: hang.rect.nz, width: hang.rect.width }
        : { cx: hang.rect.cx, cz: hang.rect.cz, hw: hang.rect.hw, hd: hang.rect.hd, ry: hang.rect.ry }) } : null,
    grapple: { active: grapple.active, ropeLen: grapple.ropeLen, anchor: grapple.anchor.toArray() },
  }),
};
