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
const waveText = $('waveText'), killsText = $('killsText');
const hitmarker = $('hitmarker'), damageFlash = $('damageFlash');
const overlay = $('overlay'), overlayTitle = $('overlayTitle'), overlayBtn = $('overlayBtn');
const minimapCanvas = $('minimap');
const mctx = minimapCanvas.getContext('2d');
const debugPanel = $('debugPanel'), debugText = $('debugText');
const soundFill = $('soundFill'), soundState = $('soundState');
const interestFill = $('interestFill'), interestState = $('interestState');
const testHud = $('testHud');

// ---------------------------------------------------------------- ?test=1 observation mode
const TEST_CENTER = { x: (world.bounds.minX + world.bounds.maxX) / 2, z: (world.bounds.minZ + world.bounds.maxZ) / 2 };
const TEST_CAM_HEIGHT = 32;      // 32 m above the map centre (~105 ft)
const TEST_CAM_FOV = 78;
const TEST_BAIT_LIFETIME = 90;   // bait disappears after 90 s
const TEST_HOLD = 8;             // linger at the map centre before circling
const TEST_CIRCLE_RADIUS = 12;
const TEST_CIRCLE_PERIOD = 72;   // seconds per wide circle
let testBaitActive = false;
let testTime = 0;
let testHudTimer = 0;
function applyTestCamera() {
  camera.up.set(0, 0, -1);
  camera.position.set(TEST_CENTER.x, TEST_CAM_HEIGHT, TEST_CENTER.z);
  camera.lookAt(TEST_CENTER.x, 0, TEST_CENTER.z);
  camera.fov = TEST_CAM_FOV;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
function updateTestHud() {
  if (!testHud || !TEST_MODE) return;
  let alive = 0, hordes = 0, loners = 0;
  for (const z of zombies) if (!z.dead) { alive++; if (!z.swarm) loners++; }
  for (const sw of swarms) if (swarmAliveCount(sw) > 0) hordes++;
  const left = Math.max(0, TEST_BAIT_LIFETIME - testTime);
  const mm = Math.floor(left / 60), ss = String(Math.floor(left % 60)).padStart(2, '0');
  const status = testBaitActive ? `BAIT ACTIVE · disappears in ${mm}:${ss}` : 'BAIT GONE · observing dispersal';
  testHud.textContent = `TEST MODE · ${status}\n${alive} zombies · ${hordes} horde(s) · ${loners} loner(s)\nTop-down camera · F1 stats`;
}
function setupTestMode() {
  document.body.classList.add('test-mode');
  overlay.style.display = 'none';
  mode = 'playing';
  minimapOn = false;
  testBaitActive = true; testTime = 0; testHudTimer = 0;
  player.pos.set(TEST_CENTER.x, 0, TEST_CENTER.z);
  player.vel.set(0, 0, 0); player.yaw = 0; player.pitch = 0;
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
    } else {
      const t = Math.max(0, testTime - TEST_HOLD);
      const ang = t * (Math.PI * 2 / TEST_CIRCLE_PERIOD);
      const ramp = Math.min(1, t / 10);
      const r = TEST_CIRCLE_RADIUS * (ramp * ramp * (3 - 2 * ramp));
      player.pos.set(
        TEST_CENTER.x + Math.cos(ang) * r,
        0,
        TEST_CENTER.z + Math.sin(ang) * r,
      );
      player.yaw = Math.PI - ang;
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
let hp = 100, lastHurtT = 99, kills = 0, wave = 1;
let bobPhase = 0, bobBlend = 0, shakeAmt = 0, hitT = 0, damageFlashAmt = 0, landDip = 0;
let waveClearT = 0, waveAnnounced = false;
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

function collideMove(pos, radius, dx, dz, feetY = null) {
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
          // passes under overhead ceilings/lintels, and ignores geometry
          // entirely below or above its current level.
          const cmin = c.minY ?? 0;
          const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
          if (feetY + 1.62 <= cmin + 0.02) continue;
          if (feetY + 0.55 >= ctop) continue;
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
      if (feetY !== null && Number.isFinite(c.topY) && c.topY <= feetY + 0.55) continue;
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
  if (mode !== 'playing' || DEMO || grapple.active || grapple.cool > 0 || climb || hang) return;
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
const HORDE_SPLIT_QUIET = 8.0;      // idle horde splits into smaller hordes
const HORDE_DISSOLVE_QUIET = 14.0;  // idle horde dissolves into loners
const HORDE_REFORM_COOLDOWN = 16.0; // loners stay independent before regrouping
const HORDE_SPLIT_MERGE_GRACE = 12.0;
// Natural horde rules: individuals stay independent until 12+ zombies cluster
// together. Formed hordes move with one shared mind, recruit nearby loners and
// merge with other hordes on contact (snowballing over time).
const HORDE_MIN = 12;
const HORDE_FORM_LINK = 3.2;     // max gap between neighbouring solos in a cluster
const HORDE_RECRUIT_DIST = 4.4;  // a horde absorbs lone zombies this close
const HORDE_MERGE_DIST = 5.0;    // two hordes touching within this combine
const HORDE_TICK = 0.45;         // seconds between organisation passes
const HORDE_GRID_CELL = 5.5;     // spatial hash cell (> merge distance)
const HORDE_ROAM_SCENT = 60;     // max distance to pick up a lone zombie as a roam goal
const HORDE_STATE_RANK = { idle: 0, intrigued: 1, aggressive: 2 };
let hordeTickT = 0;
let hordeCols = 0, hordeRows = 0, hordeHead = null, hordeNext = null;
let zombies = [];
let swarms = [];
let swarmSeq = 1;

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
const FLOW_FIELD_CACHE_MAX = 12;
// Lone aggressive zombies all path toward the player through this shared
// field (not a horde; just reuse one Dijkstra field for solo movement).
const soloFlow = {
  flowDist: null, flowDirX: null, flowDirZ: null,
  flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
  flowTargetX: 0, flowTargetZ: 0, flowTimer: 0, flowReady: false,
  aimX: NaN, aimZ: NaN,
};
function updateSoloFlow(dt) {
  let need = false;
  for (const z of zombies) {
    if (!z.dead && !z.swarm && z.state === 'aggressive') { need = true; break; }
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
    if (z.dead) continue;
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

function createZombie(x, z, hpVal, swarm = null) {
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
    hordeCooldown: 0,
    steerX: 0, steerZ: 0,
    aggressiveSpeed: 2.45 + rand() * 0.55 + Math.min(0.45, (wave - 1) * 0.05),
    intriguedSpeed: 1.05 + rand() * 0.35,
    viewBand: 'low', viewDir: 0,
    animT: rand() * 10,
    // Per-zombie steering personality: herd slot around a shared goal, weave
    // phase, and response rate keep horde members from moving in lockstep.
    slotA: rand() * Math.PI * 2, slotR: 0.55 + rand() * 1.15,
    weavePhase: rand() * Math.PI * 2, steerRate: 4.8 + rand() * 2.4,
    wanderT: rand() * 2.0, wanderX: 0, wanderZ: 0,
    renderKind: 'live', renderAnim: 'idle', renderFrame: 0, renderBand: 'low', renderDir: 0,
    renderFlash: false, renderY: startY, renderScaleX: ZOMBIE_W, renderScaleY: ZOMBIE_H,
    renderCenterY: zombieMats.meta.bandGroundCenter.low,
    attackTimer: 0, attackCd: 0.7 + rand() * 1.0, attackHitDone: true,
    painT: 0, flashT: 0, groanT: 2 + rand() * 6,
    dead: false, deathT: 0, matKey: '',
    swarm,
  };
  const wa = rand() * Math.PI * 2;
  zb.wanderX = Math.cos(wa); zb.wanderZ = Math.sin(wa);
  zombies.push(zb);
  if (swarm) swarm.zombies.push(zb);
  return zb;
}

// ---------------------------------------------------------------- swarms + flow fields
function createSwarm(opts = {}) {
  const sw = {
    id: swarmSeq++,
    debug: !!opts.debug,
    natural: !!opts.natural,
    zombies: [],
    state: 'idle', stateT: 0, interest: 0, alertT: 0, loseT: 0,
    sawPlayer: false, nearestDist: Infinity, nearestY: 0, senseTimer: 0,
    lastSeenX: player.pos.x, lastSeenY: player.pos.y, lastSeenZ: player.pos.z,
    // Hordes share a goal/object, never a single movement vector:
    // members steer individually toward this goal via the shared flow field.
    roamGoalX: player.pos.x, roamGoalY: 0, roamGoalZ: player.pos.z,
    roamTarget: null, roamKind: 'point', roamT: rand() * 1.4,
    aimX: NaN, aimZ: NaN, // smoothed targeting node
    searchGoalX: player.pos.x, searchGoalZ: player.pos.z, searchT: 0,
    quietT: 0, mergeGrace: 0,
    flowDist: null, flowDirX: null, flowDirZ: null,
    flowCols: 0, flowRows: 0,
    flowGoalLayer: -1, flowGoalIx: -1, flowGoalIz: -1,
    flowTargetX: 0, flowTargetZ: 0, flowTimer: 0, flowReady: false,
  };
  swarms.push(sw);
  return sw;
}

function scatterZombieIdle(z) {
  const a = rand() * Math.PI * 2;
  z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
  z.wanderT = 1.2 + rand() * 2.8;
}

// When interest is lost, fan the crowd outward instead of leaving everyone
// frozen in a central clump: each idle zombie gets a biased outward wander
// direction (plus separation), then keeps slowly meandering and re-scattering.
function scatterSwarmIdle(sw) {
  let sx = 0, sz = 0, n = 0;
  for (const z of sw.zombies) {
    if (z.dead) continue;
    sx += z.x; sz += z.z; n++;
  }
  const cx = n ? sx / n : 0, cz = n ? sz / n : 0;
  for (const z of sw.zombies) {
    if (z.dead) continue;
    const dx = z.x - cx, dz = z.z - cz;
    let a;
    if (dx * dx + dz * dz > 0.25) a = Math.atan2(dz, dx) + (rand() - 0.5) * 1.05;
    else a = rand() * Math.PI * 2;
    z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
    z.wanderT = 1.2 + rand() * 2.8;
  }
}

function setSwarmState(sw, state) {
  if (!sw || sw.state === state) return;
  sw.state = state;
  sw.stateT = 0;
  for (const z of sw.zombies) {
    if (z.dead) continue;
    z.state = state;
    z.stateT = 0;
  }
  if (state === 'intrigued') {
    sw.interest = Math.min(sw.interest || 0, 0.12);
    sw.loseT = 0;
  } else if (state === 'aggressive') {
    sw.interest = 1;
    sw.loseT = 0;
    sw.searchT = 0;
    sw.flowTimer = 0;
    sw.flowReady = false;
    sw.senseTimer = 0;
  } else if (state === 'idle') {
    sw.interest = 0;
    sw.alertT = 0;
    sw.loseT = 0;
    sw.flowReady = false;
    sw.roamT = 0;
    for (const z of sw.zombies) {
      if (z.dead) continue;
      z.lookT = 1.2 + rand() * 2.8;
      z.lookTarget = z.face + (rand() - 0.5) * 2.0;
    }
    scatterSwarmIdle(sw);
  }
}

function alertSwarm(sw, x, z, opts = {}) {
  if (!sw) return false;
  sw.lastSeenX = x; sw.lastSeenZ = z;
  sw.lastSeenY = Number.isFinite(opts.y) ? opts.y : player.pos.y;
  sw.loseT = 0; sw.searchT = 0;
  sw.alertT = Math.max(sw.alertT, opts.duration ?? 5.5);
  if (opts.aggressive) {
    sw.flowTimer = 0; sw.flowReady = false;
    setSwarmState(sw, 'aggressive');
  } else if (sw.state === 'idle') {
    setSwarmState(sw, 'intrigued');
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
    markCollider(c, 0);
  }
  for (const c of circles) {
    if (Number.isFinite(c.topY) && c.topY < -0.35) continue;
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
    markCollider(c, 1);
  }
  for (const c of circles) {
    if (!(Number.isFinite(c.topY) && c.topY < -0.5)) continue;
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

// Pick one shared goal for an idle horde: preferably a nearby lone zombie
// ("object" to converge on — hill), otherwise a wandering point. Members all
// steer toward this same goal, but as a flock with individual slots/steering.
function chooseHordeRoamGoal(sw) {
  let cx = 0, cz = 0, n = 0;
  for (const z of sw.zombies) {
    if (z.dead) continue;
    cx += z.x; cz += z.z; n++;
  }
  if (!n) return;
  cx /= n; cz /= n;
  let cy = 0, anyY = false;
  for (const z of sw.zombies) { if (!z.dead) { cy += z.y || 0; anyY = true; } }
  cy = anyY ? cy / n : 0;
  let best = null, bestD2 = HORDE_ROAM_SCENT * HORDE_ROAM_SCENT;
  for (const z of zombies) {
    if (z.dead || z.swarm || z.hordeCooldown > 0) continue;
    const dx = z.x - cx, dz = z.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) { bestD2 = d2; best = z; }
  }
  if (best && bestD2 > HORDE_RECRUIT_DIST * HORDE_RECRUIT_DIST) {
    sw.roamTarget = best; sw.roamKind = 'zombie';
    sw.roamGoalX = best.x; sw.roamGoalZ = best.z; sw.roamGoalY = best.y || 0;
  } else {
    sw.roamTarget = null; sw.roamKind = 'point';
    const a = rand() * Math.PI * 2;
    const r = 10 + rand() * 18;
    sw.roamGoalX = THREE.MathUtils.clamp(cx + Math.cos(a) * r, bounds.minX + 0.8, bounds.maxX - 0.8);
    sw.roamGoalZ = THREE.MathUtils.clamp(cz + Math.sin(a) * r, bounds.minZ + 0.8, bounds.maxZ - 0.8);
    sw.roamGoalY = cy < -0.9 ? cy : 0;
  }
  sw.roamT = 4.5 + rand() * 4.0;
  sw.flowReady = false; sw.flowTimer = 0;
}

// Horde members share a goal, not a movement vector. Each zombie samples the
// shared flow field at its own position, blends toward a persistent personal
// slot around the goal when close, and adds its own gentle weave. This keeps
// a flock moving toward the same target without synchronized lockstep jitter.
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

function steerTowardGoal(z, sw, goalX, goalZ, soloCarrier = null) {
  let dx = 0, dz = 0;
  const flow = sw
    ? sampleFlowDir(sw, z.x, z.z, z.y || 0)
    : (soloCarrier ? sampleFlowDir(soloCarrier, z.x, z.z, z.y || 0) : null);
  if (flow) { dx = flow.x; dz = flow.z; }
  else {
    const gx = goalX - z.x, gz = goalZ - z.z;
    const gl = Math.hypot(gx, gz);
    if (gl > 0.05) { dx = gx / gl; dz = gz / gl; }
  }
  let ptx = goalX, ptz = goalZ;
  if (sw) {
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

function updateSwarms(dt) {
  for (const sw of swarms) {
    let alive = false;
    for (const z of sw.zombies) { if (!z.dead) { alive = true; break; } }
    if (!alive) continue;
    sw.stateT += dt;
    sw.alertT = Math.max(0, sw.alertT - dt);
    if (sw.mergeGrace > 0) sw.mergeGrace = Math.max(0, sw.mergeGrace - dt);
    if (sw.state === 'idle') {
      sw.roamT -= dt;
      if (sw.roamTarget && (sw.roamTarget.dead || sw.roamTarget.swarm)) {
        sw.roamTarget = null; sw.roamT = 0;
      }
      if (sw.roamT <= 0 || sw.roamKind === 'point' && !Number.isFinite(sw.roamGoalX)) {
        chooseHordeRoamGoal(sw);
      }
      if (sw.roamTarget && !sw.roamTarget.dead) {
        sw.roamGoalX = sw.roamTarget.x;
        sw.roamGoalZ = sw.roamTarget.z;
        sw.roamGoalY = sw.roamTarget.y || 0;
      }
    }
    sw.senseTimer -= dt;
    if (sw.senseTimer <= 0) {
      sw.senseTimer = 0.16;
      let nearest = Infinity, nearestZ = null;
      for (const z of sw.zombies) {
        if (z.dead) continue;
        const d = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
        if (d < nearest) { nearest = d; nearestZ = z; }
      }
      let canSee = false;
      if (nearestZ) {
        const dy = player.pos.y - nearestZ.y;
        const pUnder = player.pos.y < -0.9, zUnder = (nearestZ.y || 0) < -0.9;
        const vertical = dy < 7.5 && dy > -4 && pUnder === zUnder;
        const visRange = sw.state === 'idle' ? 15 : 24;
        if (vertical && nearest < visRange && hasLOS(nearestZ.x, nearestZ.z, player.pos.x, player.pos.z)) canSee = true;
        if (!canSee && vertical && nearest < visRange + 6) {
          const stride = Math.max(1, Math.floor(sw.zombies.length / 12));
          let checked = 0;
          for (let i = 0; i < sw.zombies.length && checked < 12; i += stride) {
            const z = sw.zombies[i];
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
        // In the observation scene the invisible-camera bait deliberately
        // holds the whole horde's attention, even through buildings.
        canSee = true;
        sw.lastSeenX = player.pos.x; sw.lastSeenY = player.pos.y; sw.lastSeenZ = player.pos.z;
      } else if (TEST_MODE && !testBaitActive) {
        canSee = false;
      }
      sw.sawPlayer = canSee;
      sw.nearestDist = nearest;
      sw.nearestY = nearestZ ? (nearestZ.y || 0) : 0;
    }

    if (sw.state === 'idle') {
      if (sw.alertT > 0 || sw.sawPlayer) {
        sw.lastSeenX = player.pos.x; sw.lastSeenY = player.pos.y; sw.lastSeenZ = player.pos.z;
        setSwarmState(sw, 'intrigued');
      }
    } else if (sw.state === 'intrigued') {
      if (sw.sawPlayer) {
        sw.interest += dt * 0.55;
        sw.lastSeenX = player.pos.x; sw.lastSeenY = player.pos.y; sw.lastSeenZ = player.pos.z;
      } else if (sw.alertT > 0) sw.interest += dt * 0.15;
      else sw.interest = Math.max(0, sw.interest - dt * 0.22);
      if (sw.stateT > 0.65 && sw.sawPlayer && (sw.nearestDist < 7 || sw.interest >= 0.65)) {
        setSwarmState(sw, 'aggressive');
        sw.searchT = 0;
        if (sw.nearestDist < 26) playZombieGroan(Math.max(4, sw.nearestDist * 0.4), 0.35);
      } else if (!sw.sawPlayer && sw.alertT <= 0 && sw.stateT > 5.5) {
        setSwarmState(sw, 'idle');
      }
    } else if (sw.state === 'aggressive') {
      if (sw.sawPlayer) {
        sw.loseT = 0; sw.interest = 1; sw.searchT = 0;
        sw.lastSeenX = player.pos.x; sw.lastSeenY = player.pos.y; sw.lastSeenZ = player.pos.z;
      } else {
        sw.loseT += dt;
        const gone = sw.nearestDist > ZOMBIE_GIVEUP_DIST
          || (player.pos.y - sw.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
        const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
        if (sw.loseT > limit) {
          sw.alertT = 0;
          setSwarmState(sw, 'idle');
        } else {
          // No omniscience: search around the last seen/heard location.
          sw.searchT -= dt;
          if (sw.searchT <= 0) {
            sw.searchT = ZOMBIE_SEARCH_RETARGET * (0.7 + rand() * 0.6);
            const a = rand() * Math.PI * 2;
            const r = Math.sqrt(rand()) * ZOMBIE_SEARCH_RADIUS;
            sw.searchGoalX = THREE.MathUtils.clamp(sw.lastSeenX + Math.cos(a) * r, bounds.minX + 0.5, bounds.maxX - 0.5);
            sw.searchGoalZ = THREE.MathUtils.clamp(sw.lastSeenZ + Math.sin(a) * r, bounds.minZ + 0.5, bounds.maxZ - 0.5);
            sw.searchGoalY = sw.lastSeenY;
          }
        }
      }
    }
    if (sw.state === 'idle') {
      if (!sw.debug) sw.quietT += dt;
    } else {
      sw.quietT = 0;
    }
    // Shared goal per state: last known/search point, heard point, or roam goal.
    let tx, tz, targetY;
    if (sw.state === 'aggressive') {
      if (sw.sawPlayer) { tx = sw.lastSeenX; tz = sw.lastSeenZ; targetY = sw.lastSeenY; }
      else { tx = sw.searchGoalX; tz = sw.searchGoalZ; targetY = sw.searchGoalY ?? sw.lastSeenY; }
    } else if (sw.state === 'intrigued') {
      tx = sw.lastSeenX; tz = sw.lastSeenZ; targetY = sw.lastSeenY;
    } else {
      tx = sw.roamGoalX; tz = sw.roamGoalZ; targetY = sw.roamGoalY ?? 0;
    }
    if (Number.isFinite(tx) && Number.isFinite(tz)) {
      // Smooth the directing node so it glides instead of jumping grid cells.
      if (!Number.isFinite(sw.aimX)) {
        sw.aimX = tx; sw.aimZ = tz;
      } else {
        const ak = 1 - Math.exp(-4.2 * dt);
        sw.aimX += (tx - sw.aimX) * ak;
        sw.aimZ += (tz - sw.aimZ) * ak;
      }
      sw.flowTimer -= dt;
      const moved = !sw.flowReady || Math.hypot(sw.aimX - sw.flowTargetX, sw.aimZ - sw.flowTargetZ) > 0.7;
      if (!sw.flowReady || (sw.flowTimer <= 0 && moved)) {
        if (computeFlowField(sw, sw.aimX, sw.aimZ, targetY)) {
          sw.flowTargetX = sw.aimX; sw.flowTargetZ = sw.aimZ;
          sw.flowTimer = 0.35; sw.flowReady = true;
        }
      }
    } else {
      sw.flowReady = false;
    }
  }
}

// ---------------------------------------------------------------- natural hordes
// Lone zombies are independent. When enough of them naturally bunch together
// (12+ linked within HORDE_FORM_LINK), they form a horde sharing one goal
// (player / last noise / roam point or lone-zombie object) and flow field.
// Members still steer independently with personal slots/weave/response rates.
// Hordes absorb nearby loners (recruit) and merge when two hordes meet.
function swarmAliveCount(sw) {
  let n = 0;
  for (const z of sw.zombies) if (!z.dead) n++;
  return n;
}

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

function assignHordeSlots(sw) {
  let i = 0;
  for (const z of sw.zombies) {
    if (z.dead) continue;
    z.slotA = i * 2.39996323; // golden-angle distribution around the shared goal
    z.slotR = 0.55 + ((i * 0.61803398875) % 1) * 1.15;
    i++;
  }
}

function dissolveSwarm(sw) {
  for (const z of sw.zombies) {
    if (z.swarm === sw) z.swarm = null;
    if (!z.dead) {
      z.senseTimer = 0;
      z.sawPlayer = false;
      z.stateT = 0;
      z.hordeCooldown = HORDE_REFORM_COOLDOWN;
      if (z.state === 'idle') scatterZombieIdle(z);
    }
  }
  sw.zombies.length = 0;
}

function setHordePointGoal(sw, cx, cz, angle, dist, y) {
  sw.roamTarget = null; sw.roamKind = 'point';
  sw.roamGoalX = THREE.MathUtils.clamp(cx + Math.cos(angle) * dist, bounds.minX + 0.8, bounds.maxX - 0.8);
  sw.roamGoalZ = THREE.MathUtils.clamp(cz + Math.sin(angle) * dist, bounds.minZ + 0.8, bounds.maxZ - 0.8);
  sw.roamGoalY = y;
  sw.roamT = 5.5 + rand() * 3.0;
  sw.flowReady = false; sw.flowTimer = 0;
}

// An idle natural horde breaks into two smaller hordes that roam apart in
// opposite directions (with a merge grace period so they don't instantly rejoin).
function splitHorde(sw) {
  const alive = [], dead = [];
  for (const z of sw.zombies) (z.dead ? dead : alive).push(z);
  if (alive.length < HORDE_MIN * 2) return null;
  const cut = Math.floor(alive.length / 2);
  const grpA = alive.slice(0, cut), grpB = alive.slice(cut);
  sw.zombies = dead.concat(grpA);
  const sw2 = createSwarm({ natural: true, debug: false });
  sw2.zombies = grpB;
  let cx = 0, cz = 0, cy = 0;
  for (const z of alive) { cx += z.x; cz += z.z; cy += z.y || 0; }
  cx /= alive.length; cz /= alive.length; cy /= alive.length;
  for (const g of [sw, sw2]) {
    g.state = 'idle'; g.stateT = 0; g.alertT = 0; g.interest = 0; g.loseT = 0;
    g.sawPlayer = false; g.senseTimer = 0; g.quietT = 0;
    g.flowReady = false; g.flowTimer = 0; g.aimX = NaN; g.aimZ = NaN;
    g.mergeGrace = HORDE_SPLIT_MERGE_GRACE;
    for (const z of g.zombies) {
      if (z.dead) continue;
      z.swarm = g; z.state = 'idle'; z.stateT = 0; z.alertT = 0;
      z.interest = 0; z.loseT = 0; z.senseTimer = 0;
    }
    assignHordeSlots(g);
  }
  const a = rand() * Math.PI * 2;
  const y = cy < -0.9 ? cy : 0;
  setHordePointGoal(sw, cx, cz, a, 17 + rand() * 8, y);
  setHordePointGoal(sw2, cx, cz, a + Math.PI + (rand() - 0.5) * 0.8, 17 + rand() * 8, y);
  return sw2;
}

function combineSwarmInto(base, other) {
  if (!base || !other || base === other) return;
  const best = stateRank(other.state) > stateRank(base.state) ? other.state : base.state;
  if (stateRank(other.state) > stateRank(base.state)) {
    base.lastSeenX = other.lastSeenX; base.lastSeenY = other.lastSeenY; base.lastSeenZ = other.lastSeenZ;
    base.searchGoalX = other.searchGoalX; base.searchGoalZ = other.searchGoalZ;
  }
  base.debug = base.debug || other.debug;
  base.natural = base.natural && other.natural;
  base.alertT = Math.max(base.alertT, other.alertT);
  base.interest = Math.max(base.interest || 0, other.interest || 0);
  base.quietT = 0; base.mergeGrace = 0;
  for (const z of other.zombies) {
    z.swarm = base;
    base.zombies.push(z);
  }
  other.zombies.length = 0;
  assignHordeSlots(base);
  base.state = best; base.stateT = 0;
  base.flowReady = false; base.flowTimer = 0; base.senseTimer = 0; base.sawPlayer = false;
  if (best === 'aggressive') { base.interest = 1; base.loseT = 0; }
  else if (best === 'intrigued') { base.interest = Math.min(0.8, Math.max(0.15, base.interest || 0)); base.loseT = 0; }
  else { base.interest = 0; base.alertT = 0; base.loseT = 0; base.roamT = 0; }
  for (const z of base.zombies) {
    if (z.dead) continue;
    z.state = best; z.stateT = 0; z.senseTimer = 0;
    if (best === 'aggressive') { z.interest = 1; z.loseT = 0; }
  }
}

function joinHorde(sw, z) {
  if (!sw || !z || z.swarm === sw) return;
  const zr = stateRank(z.state), sr = stateRank(sw.state);
  z.swarm = sw;
  const slotIdx = sw.zombies.length;
  z.slotA = slotIdx * 2.39996323;
  z.slotR = 0.55 + ((slotIdx * 0.61803398875) % 1) * 1.15;
  sw.zombies.push(z);
  z.senseTimer = 0; z.hordeCooldown = 0;
  sw.quietT = 0;
  if (zr > sr) {
    sw.state = z.state; sw.stateT = 0;
    sw.flowReady = false; sw.flowTimer = 0; sw.senseTimer = 0;
    sw.lastSeenX = z.lastSeenX; sw.lastSeenY = z.lastSeenY; sw.lastSeenZ = z.lastSeenZ;
    sw.alertT = Math.max(sw.alertT, z.alertT);
    sw.interest = sw.state === 'aggressive' ? 1 : Math.max(0.15, z.interest || 0);
    if (sw.state === 'aggressive') sw.loseT = 0;
    for (const m of sw.zombies) {
      if (m.dead) continue;
      m.state = sw.state; m.stateT = 0;
    }
  } else {
    z.state = sw.state; z.stateT = 0;
    if (sw.state === 'aggressive') { z.interest = 1; z.loseT = 0; z.alertT = Math.max(z.alertT, sw.alertT); }
    else if (sw.state === 'intrigued') { z.loseT = 0; z.alertT = Math.max(z.alertT, sw.alertT); }
  }
}

function formHordeFrom(indices) {
  if (indices.length < HORDE_MIN) return null;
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
  const sw = createSwarm({ natural: true, debug: false });
  sw.state = bestState; sw.stateT = 0; sw.alertT = bestAlert;
  sw.interest = bestState === 'aggressive' ? 1 : (bestState === 'intrigued' ? Math.max(0.15, Math.min(0.8, bestInterest)) : 0);
  sw.loseT = 0; sw.roamT = 0; sw.flowReady = false; sw.flowTimer = 0; sw.senseTimer = 0;
  if (leader) { sw.lastSeenX = leader.lastSeenX; sw.lastSeenY = leader.lastSeenY; sw.lastSeenZ = leader.lastSeenZ; sw.searchGoalX = leader.searchGoalX; sw.searchGoalZ = leader.searchGoalZ; }
  for (const i of indices) {
    const z = zombies[i];
    if (!z || z.dead) continue;
    z.swarm = sw; sw.zombies.push(z);
    z.state = bestState; z.stateT = 0; z.senseTimer = 0;
    if (bestState === 'aggressive') { z.interest = 1; z.loseT = 0; }
  }
  assignHordeSlots(sw);
  return sw;
}

function organizeHordes() {
  // Inactivity: split big idle hordes into smaller roaming hordes, then let
  // idle hordes dissolve back into independent loners.
  const quietSplit = [], quietDissolve = [];
  for (const sw of swarms) {
    if (sw.debug || !sw.natural || sw.state !== 'idle') continue;
    const n = swarmAliveCount(sw);
    if (!n) continue;
    if (sw.quietT >= HORDE_DISSOLVE_QUIET) quietDissolve.push(sw);
    else if (sw.quietT >= HORDE_SPLIT_QUIET && n >= HORDE_MIN * 2) quietSplit.push(sw);
  }
  for (const sw of quietSplit) splitHorde(sw);
  if (quietDissolve.length) {
    for (const sw of quietDissolve) dissolveSwarm(sw);
    swarms = swarms.filter((sw) => !quietDissolve.includes(sw));
  }
  // Dissolve natural hordes that have fallen below the dozen minimum.
  const active = [];
  const toDissolve = [];
  for (const sw of swarms) {
    const n = swarmAliveCount(sw);
    if (!n) continue;
    if (!sw.debug && sw.natural && n < HORDE_MIN) toDissolve.push(sw);
    else active.push(sw);
  }
  if (toDissolve.length) {
    for (const sw of toDissolve) dissolveSwarm(sw);
    swarms = swarms.filter((sw) => !toDissolve.includes(sw));
  }
  swarms = swarms.filter((sw) => swarmAliveCount(sw) > 0);
  rebuildHordeGrid();

  // 1) Combine hordes whose members touch within HORDE_MERGE_DIST.
  const n = active.length;
  if (n > 1) {
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    const union = (a, b) => {
      a = find(a); b = find(b);
      if (a !== b) parent[b] = a;
    };
    const swIdx = new Map();
    active.forEach((sw, i) => swIdx.set(sw, i));
    for (let i = 0; i < zombies.length; i++) {
      const z = zombies[i];
      if (!z || z.dead || !z.swarm) continue;
      const ai = swIdx.get(z.swarm);
      if (ai === undefined) continue;
      forHordeNeighbors(i, HORDE_MERGE_DIST, (j, o) => {
        if (!o.swarm) return;
        const bi = swIdx.get(o.swarm);
        if (bi === undefined || bi === ai) return;
        if (active[ai].mergeGrace > 0 || active[bi].mergeGrace > 0) return;
        union(ai, bi);
      });
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let arr = groups.get(r);
      if (!arr) { arr = []; groups.set(r, arr); }
      arr.push(active[i]);
    }
    const mergedAway = new Set();
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      arr.sort((a, b) => swarmAliveCount(b) - swarmAliveCount(a));
      const base = arr[0];
      for (let k = 1; k < arr.length; k++) {
        combineSwarmInto(base, arr[k]);
        mergedAway.add(arr[k]);
      }
    }
    if (mergedAway.size) swarms = swarms.filter((sw) => !mergedAway.has(sw));
  }

  // 2) Snowball: any horde member close to a lone zombie recruits it.
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || z.dead || z.swarm || z.hordeCooldown > 0) continue;
    let best = null, bestD = HORDE_RECRUIT_DIST;
    forHordeNeighbors(i, HORDE_RECRUIT_DIST, (j, o, d) => {
      if (o.swarm && d < bestD) { bestD = d; best = o.swarm; }
    });
    if (best) joinHorde(best, z);
  }

  // 3) Spontaneous formation: connected clusters of 12+ lone zombies.
  const visited = new Uint8Array(zombies.length);
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || z.dead || z.swarm || z.hordeCooldown > 0 || visited[i]) continue;
    visited[i] = 1;
    const comp = [i];
    for (let qi = 0; qi < comp.length; qi++) {
      forHordeNeighbors(comp[qi], HORDE_FORM_LINK, (j, o) => {
        if (!visited[j] && !o.dead && !o.swarm && o.hordeCooldown <= 0) { visited[j] = 1; comp.push(j); }
      });
    }
    if (comp.length >= HORDE_MIN) formHordeFrom(comp);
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
      overlay.style.display = 'none';
      mode = 'playing';
    } else if (mode === 'menu' || mode === 'paused') {
      try { const pr = canvas.requestPointerLock(); if (pr && pr.catch) pr.catch(() => {}); } catch { /* ignore */ }
    }
  }
  return r;
}

function triggerDebugSwarm(count = 100, opts = {}) {
  // Additive stress-test swarm: each call adds `count` more zombies to the
  // existing horde (nothing cleared/set) so the button can be pressed
  // repeatedly to keep piling on pressure.
  const debug = opts.debug !== false;
  const natural = opts.natural ?? !debug;
  const swarm = createSwarm({ debug, natural });
  const spots = (world.zombieSpawns && world.zombieSpawns.length) ? world.zombieSpawns : [{ x: player.pos.x, z: player.pos.z }];
  const hpVal = 100;
  const spotCount = Math.max(1, spots.length);
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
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
    // Don't spawn a new wave on top of existing bodies; fan it out instead.
    if (!zombieSpotFree(x, z, ZOMBIE_SEP_DIST * 0.84)) continue;
    const zb = createZombie(x, z, hpVal, swarm);
    zb.debug = debug;
    created++;
  }
  assignHordeSlots(swarm);
  swarm.lastSeenX = player.pos.x; swarm.lastSeenY = player.pos.y; swarm.lastSeenZ = player.pos.z;
  swarm.alertT = 12;
  setSwarmState(swarm, 'aggressive');
  if (computeFlowField(swarm, player.pos.x, player.pos.z, player.pos.y)) {
    swarm.flowTargetX = player.pos.x; swarm.flowTargetZ = player.pos.z;
    swarm.flowReady = true; swarm.flowTimer = 0.35;
  }
  updateHUD(true);
  let total = 0;
  for (const z of zombies) if (!z.dead) total++;
  return { created, swarm, total };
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
  for (const sw of swarms) {
    let alive = false;
    for (const z of sw.zombies) if (!z.dead) { alive = true; break; }
    if (!alive) continue;
    if (sw.state === 'aggressive') { aggro++; maxInterest = 1; }
    else if (sw.state === 'intrigued') {
      curious++;
      const v = Math.min(0.8, 0.3 + Math.min(1, sw.interest || 0) * 0.5);
      if (v > maxInterest) maxInterest = v;
    } else if (sw.alertT > 0) {
      stirring++;
      if (maxInterest < 0.2) maxInterest = 0.2;
    }
  }
  // Lone zombies have individual interest/state too.
  for (const z of zombies) {
    if (z.dead || z.swarm) continue;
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

// Noise/intrigue propagation: nearby idle zombies become intrigued; aggressive
// alerts (attacks/hits) send them straight to the aggressive state.
function alertZombies(x, z, radius, opts = {}) {
  const seen = new Set();
  let any = false;
  const noiseY = Number.isFinite(opts.y) ? opts.y : player.pos.y;
  // Vertical falloff: tunnel vs surface sound is muted unless it is a loud event.
  const hearV = Math.max(2.2, radius * 0.8);
  for (const zb of zombies) {
    if (zb.dead || seen.has(zb.swarm)) continue;
    // Group entity: if any member is in the alert radius, its whole swarm reacts.
    const members = zb.swarm ? zb.swarm.zombies : [zb];
    let inRange = false;
    for (const m of members) {
      if (m.dead) continue;
      if (Math.abs((m.y || 0) - noiseY) > hearV) continue;
      if (Math.hypot(m.x - x, m.z - z) <= radius) { inRange = true; break; }
    }
    if (!inRange) continue;
    any = true;
    if (zb.swarm) {
      seen.add(zb.swarm);
      for (const m of members) if (!m.dead) {
        m.lastSeenX = x; m.lastSeenZ = z; m.lastSeenY = noiseY;
        m.alertT = Math.max(m.alertT, opts.duration ?? 5.5);
      }
      alertSwarm(zb.swarm, x, z, { ...opts, y: noiseY });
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
  swarms = [];
  hordeTickT = 0;
  soloFlow.flowReady = false; soloFlow.flowTimer = 0;
  soloFlow.flowGoalLayer = -1; soloFlow.flowGoalIx = -1; soloFlow.flowGoalIz = -1;
  soloFlow.flowDist = null; soloFlow.flowDirX = null; soloFlow.flowDirZ = null;
  soloFlow.aimX = NaN; soloFlow.aimZ = NaN;
}

function spawnWave(n, announce = true) {
  // clear old corpses from the previous wave
  zombies = zombies.filter(z => {
    if (z.dead) { if (z.sprite) scene.remove(z.sprite); return false; }
    return true;
  });
  swarms = swarms.filter(sw => sw.zombies.some(z => !z.dead && zombies.includes(z)));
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
    if (!pointFree(x, z, ZOMBIE_COLLIDE_R + 0.04)) { x = s.x; z = s.z; }
    if (!pointFree(x, z, ZOMBIE_COLLIDE_R)) continue; // blocked spot — fall through to the next one
    // Wave zombies spawn as independent individuals — they only form a horde
    // naturally once a dozen of them end up clustered together.
    createZombie(x, z, hpVal);
    created++;
  }
  // one zombie always comes for you right away — action first, questions later
  if (zombies.length) {
    const first = zombies[0];
    first.x = first.homeX = 2.3; first.z = first.homeZ = 5.0;
    const gy = groundHeightAt(first.x, first.z, 1000);
    first.y = Number.isFinite(gy) ? gy : 0;
    if (first.sprite) first.sprite.position.set(first.x, first.y, first.z);
    first.face = Math.atan2(player.pos.x - first.x, player.pos.z - first.z);
    first.state = 'aggressive'; first.stateT = 0; first.interest = 1;
    first.loseT = 0; first.alertT = 8; first.senseTimer = 0;
    first.lastSeenX = player.pos.x; first.lastSeenY = player.pos.y; first.lastSeenZ = player.pos.z;
  }
  if (announce && !DEMO) sfx.waveHorn();
  waveAnnounced = announce;
  respawnPickups();
  updateHUD(true);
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
    if (z.swarm) alertSwarm(z.swarm, player.pos.x, player.pos.z, { aggressive: true, duration: 8, y: player.pos.y });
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
    kills++;
    hp = Math.min(100, hp + 4); // adrenaline: every kill feeds the fantasy
    sfx.zombieDie();
    burst(z.x, 1.0, z.z, 22, bloodCols, 3.2, 0.9, 7.5, 2.2);
    updateHUD(true);
  }
  alertZombies(z.x, z.z, 8, { aggressive: false, duration: 4.5, y: z.y || 0 });
}

function damagePlayer(amount, fromX, fromZ) {
  if (DEMO || mode !== 'playing' || PLAYER_INVINCIBLE) return;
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
    overlay.style.display = 'flex';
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
    z.deathT += dt;
    const p = Math.min(1, z.deathT / 0.5);
    const slide = Math.exp(-4 * dt);
    z.kvx *= slide; z.kvz *= slide;
    const holder = { x: z.x, z: z.z };
    collideMove(holder, ZOMBIE_CORPSE_R, z.kvx * dt, z.kvz * dt, z.y || 0);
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

  const sw = z.swarm;
  z.flashT = Math.max(0, z.flashT - dt);
  z.painT = Math.max(0, z.painT - dt);
  z.attackCd = Math.max(0, z.attackCd - dt);
  z.alertT = Math.max(0, z.alertT - dt);
  if (z.hordeCooldown > 0) z.hordeCooldown = Math.max(0, z.hordeCooldown - dt);
  z.stateT += dt;
  if (!sw) updateSoloMind(z, dt);
  const state = sw ? sw.state : z.state;
  if (z.state !== state) z.state = state;

  const dxP = player.pos.x - z.x, dzP = player.pos.z - z.z;
  const distP = Math.hypot(dxP, dzP);
  const dyP = player.pos.y - z.y;

  // --- attack timing (local hit check per member; swarm state drives intent) ---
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
    // Lone idle zombies meander individually. Horde members instead share the
    // swarm's roam vector so the whole pack shambles together as one entity.
    if (!sw) {
      z.wanderT -= dt;
      if (z.wanderT <= 0) {
        z.wanderT = 1.8 + rand() * 3.0;
        const a = rand() * Math.PI * 2;
        z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
      }
    }
  }

  // --- desired movement: horde members share a goal, but steer as individuals ---
  let desX = 0, desZ = 0, speed = 0;
  let flowTargetX = player.pos.x, flowTargetZ = player.pos.z;
  if (z.painT > 0 || z.attackTimer > 0) {
    speed = 0;
  } else if (state === 'intrigued' || state === 'aggressive') {
    let tx, tz, carrier = null;
    if (state === 'aggressive') {
      if (sw) {
        if (sw.sawPlayer) { tx = sw.lastSeenX; tz = sw.lastSeenZ; }
        else { tx = sw.searchGoalX; tz = sw.searchGoalZ; }
      } else if (z.sawPlayer) {
        tx = z.lastSeenX; tz = z.lastSeenZ; carrier = soloFlow;
      } else {
        tx = z.searchGoalX; tz = z.searchGoalZ;
        carrier = getSoloTargetFlow(z, tx, tz, z.searchGoalY);
      }
    } else if (sw) {
      tx = sw.lastSeenX; tz = sw.lastSeenZ;
    } else {
      tx = z.lastSeenX; tz = z.lastSeenZ;
      carrier = getSoloTargetFlow(z, tx, tz, z.lastSeenY);
    }
    flowTargetX = tx; flowTargetZ = tz;
    const steer = steerTowardGoal(z, sw, tx, tz, carrier);
    const targetDist = Math.hypot(tx - z.x, tz - z.z);
    if (state === 'intrigued') {
      if (targetDist > 0.85) {
        desX = steer.x; desZ = steer.z; speed = z.intriguedSpeed;
      }
    } else {
      const canReach = Math.abs(dyP) < 1.65 || !(sw ? sw.sawPlayer : z.sawPlayer);
      if (targetDist > 1.05) {
        desX = steer.x; desZ = steer.z;
        speed = canReach ? z.aggressiveSpeed : z.aggressiveSpeed * 0.55;
      }
    }
  } else if (state === 'idle') {
    if (sw) {
      const tx = sw.roamGoalX, tz = sw.roamGoalZ;
      flowTargetX = tx; flowTargetZ = tz;
      const steer = steerTowardGoal(z, sw, tx, tz, false);
      const pd = Math.hypot(steer.ptx - z.x, steer.ptz - z.z);
      if (pd > 0.7) {
        desX = steer.x; desZ = steer.z; speed = z.intriguedSpeed * 0.42;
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
      const sk = 1 - Math.exp(-(sw ? (z.steerRate || 6) * 0.7 : (z.steerRate || 6)) * dt);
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
          if (!o || o.dead) continue;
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
  collideMove(holder, ZOMBIE_COLLIDE_R, (z.vx + z.kvx) * dt, 0, z.y || 0);
  collideMove(holder, ZOMBIE_COLLIDE_R, 0, (z.vz + z.kvz) * dt, z.y || 0);
  z.x = holder.x; z.z = holder.z;
  if (state === 'idle' && speed > 0.05 && !sw) {
    const moved = Math.hypot(z.x - preX, z.z - preZ);
    if (moved < speed * dt * 0.35) z.wanderT = 0; // lone wall/bounds: turn next frame
  }

  // follow terrain / floor height (works on sculpted heightfields)
  const gy = groundHeightAt(z.x, z.z, (z.y ?? 0) + 0.95);
  if (Number.isFinite(gy)) {
    if (Math.abs(gy - z.y) < 1.3) z.y = gy;
    else if (gy < z.y) z.y += (gy - z.y) * Math.min(1, dt * 5);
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

  // groans drifting out of the fog (less frequent in big swarms)
  z.groanT -= dt;
  if (z.groanT <= 0) {
    z.groanT = state === 'aggressive' ? (2.8 + rand() * 5) : (4.5 + rand() * 7);
    if (distP < 12 && (sw ? sw.zombies.length < 20 || rand() < 0.35 : true)) playZombieGroan(distP, 0.30);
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
  // Batch minimap markers into two fills so stacked stress-test swarms don't
  // pay for hundreds of individual arc/fill calls every frame.
  mctx.fillStyle = '#6a6a6a';
  mctx.beginPath();
  for (const z of zombies) if (z.dead) mctx.rect(mx(z.x) - 1.5, mz(z.z) - 1.5, 3, 3);
  mctx.fill();
  mctx.fillStyle = '#d8382a';
  mctx.beginPath();
  for (const z of zombies) if (!z.dead) mctx.rect(mx(z.x) - 2, mz(z.z) - 2, 4, 4);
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
  let alive = 0;
  for (const z of zombies) if (!z.dead) alive++;
  let activeSwarms = 0, aggressiveSwarms = 0, flowReadySwarms = 0, soloAlive = 0;
  for (const z of zombies) if (!z.dead && !z.swarm) soloAlive++;
  for (const sw of swarms) {
    let hasAlive = false;
    for (const z of sw.zombies) if (!z.dead) { hasAlive = true; break; }
    if (!hasAlive) continue;
    activeSwarms++;
    if (sw.state === 'aggressive') aggressiveSwarms++;
    if (sw.flowReady) flowReadySwarms++;
  }
  let motion = onGround ? 'grounded' : 'airborne';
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
    row('Zombies', `${alive} alive / ${zombies.length} total`),
    row('Hordes', `${activeSwarms} active · ${aggressiveSwarms} hunting · ${flowReadySwarms} flow · ${soloAlive} loners`),
    row('Player', `${player.pos.x.toFixed(1)}, ${player.pos.y.toFixed(2)}, ${player.pos.z.toFixed(1)} · ${spd.toFixed(2)} m/s`),
    row('Motion', `${motion} · vy ${player.vel.y.toFixed(2)} · yaw ${yawDeg.toFixed(0)}° · pitch ${pitchDeg.toFixed(0)}°`),
    row('Stealth', `${moveSneak ? 'sneaking' : 'normal'} · noise ${Math.round(soundLevel * 100)}% · crouch ${(crouchBlend * 100).toFixed(0)}%`),
    row('Status', `${mode}${DEMO ? ' (demo)' : ''}${PLAYER_INVINCIBLE ? ' · invincible' : ''} · wave ${wave} · HP ${Math.ceil(hp)} · kills ${kills}`),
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

// ---------------------------------------------------------------- reset / waves
function resetGame() {
  removeZombieSprites();
  hp = 100; lastHurtT = 99; kills = 0; wave = 1;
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
  punchT = 0; punchCooldown = 0; punchKick = false; shakeAmt = 0; damageFlashAmt = 0; landDip = 0;
  waveClearT = 0; lastZombieGroanAt = -99;
  soundPulse = 0; soundLevel = 0; crouchBlend = 0; moveSneak = false; moveSprint = false;
  for (let i = 0; i < PMAX; i++) { particles[i].life = 0; pPos[i * 3 + 1] = -999; }
  spawnWave(1, false);
  updateHUD(true);
  updateStealthHUD();
}

function checkWaveClear(dt) {
  const alive = zombies.some(z => !z.dead);
  if (!alive && zombies.length) {
    waveClearT += dt;
    if (waveClearT > 1.8) {
      waveClearT = 0;
      wave++;
      spawnWave(wave, !DEMO);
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
  if (touchUI) {
    // No pointer lock on touch — just play. Look is drag-based instead.
    overlay.style.display = 'none';
    if (mode === 'menu' || mode === 'paused') mode = 'playing';
    return;
  }
  try {
    const r = canvas.requestPointerLock();
    if (r && r.catch) r.catch(() => {});
  } catch { /* pointer lock unavailable — stay in menu */ }
  if (DEMO) { overlay.style.display = 'none'; mode = 'playing'; }
}

overlay.addEventListener('click', startFromOverlay);
{
  const dbgBtn = document.getElementById('swarmDebugBtn');
  if (dbgBtn) dbgBtn.addEventListener('click', (e) => { e.stopPropagation(); triggerSwarmDebugUI(); });
}

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (DEMO) { overlay.style.display = 'none'; if (mode !== 'dead') mode = 'playing'; return; }
  if (locked) {
    overlay.style.display = 'none';
    if (mode === 'menu' || mode === 'paused') mode = 'playing';
  } else if (mode === 'playing') {
    mode = 'paused';
    mouse.down = false; mouse.right = false; grappleKey = false; releaseGrapple(false);
    overlayTitle.textContent = 'Paused';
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
  if (!locked) return;
  if (e.button === 0) { mouse.down = true; tryPunch(); }
  if (e.button === 2) { mouse.right = true; tryFireGrapple(); }
});
addEventListener('mouseup', (e) => {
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
    if (mode === 'playing' && locked) jumpBufT = 0.12;
    else if (overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  }
  if (e.code === 'KeyG' && mode === 'playing' && locked) { grappleKey = true; tryFireGrapple(); }
  if (e.code === 'Enter' && overlay.style.display !== 'none' && !DEMO) startFromOverlay();
  if (e.code === 'KeyR' && (mode === 'playing' || mode === 'dead')) {
    resetGame();
    if (mode === 'dead') { mode = 'menu'; overlay.style.display = 'flex'; }
  }
});
addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyG') { grappleKey = false; releaseGrapple(); }
});
addEventListener('blur', () => { keys.clear(); mouse.down = false; mouse.right = false; grappleKey = false; touchSneak = false; releaseGrapple(false); });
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
      player.yaw -= dx * 0.0042;
      player.pitch = THREE.MathUtils.clamp(player.pitch - dy * 0.0042, -1.35, 1.35);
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
  overlay.style.display = 'flex';
});

// ---------------------------------------------------------------- main loop
resetGame();
if (TEST_MODE) {
  setupTestMode();
} else if (DEMO) {
  overlay.style.display = 'none';
  mode = 'playing';
} else {
  overlay.style.display = 'flex';
  mode = 'menu';
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(0.05, rawDt);
  elapsed += dt;

  if (TEST_MODE) {
    // Observation scene: camera is detached overhead; bait moves on its own.
    updateTestMode(dt);
    updateSwarms(dt);
    updateSoloFlow(dt);
    rebuildSepGrid();
    for (let zi = 0; zi < zombies.length; zi++) updateZombie(zombies[zi], dt, zi);
    updateHordeOrganization(dt);
    updateHUD();
    updateStealthHUD();
  } else if (mode === 'playing') {
    updatePlayer(dt);
    updatePunch(dt);
    updateSwarms(dt);
    updateSoloFlow(dt);
    rebuildSepGrid();
    for (let zi = 0; zi < zombies.length; zi++) updateZombie(zombies[zi], dt, zi);
    updateHordeOrganization(dt);
    checkWaveClear(dt);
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
    sun.target.position.set(TEST_CENTER.x, 0, TEST_CENTER.z);
    sun.position.set(TEST_CENTER.x - 30, 24, TEST_CENTER.z - 18);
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
  testInfo: () => {
    let alive = 0, hordes = 0, loners = 0;
    for (const z of zombies) if (!z.dead) { alive++; if (!z.swarm) loners++; }
    for (const sw of swarms) if (swarmAliveCount(sw) > 0) hordes++;
    return {
      testMode: TEST_MODE, time: +testTime.toFixed(1), baitActive: testBaitActive,
      bait: player.pos.toArray().map((v) => +v.toFixed(2)),
      camera: camera.position.toArray().map((v) => +v.toFixed(2)),
      alive, hordes, loners,
    };
  },
  setTestTime: (t) => { testTime = Math.max(0, Number(t) || 0); },
  triggerSwarm: (n = 100) => { const r = triggerDebugSwarm(n); return { created: r.created, swarmId: r.swarm.id, total: r.total }; },
  swarmInfo: () => swarms.map(sw => ({
    id: sw.id, debug: sw.debug, natural: sw.natural, state: sw.state, stateT: +sw.stateT.toFixed(2),
    alive: sw.zombies.filter(z => !z.dead).length,
    flowReady: sw.flowReady, flowTarget: [sw.flowTargetX, sw.flowTargetZ].map((v) => Number.isFinite(v) ? +v.toFixed(2) : null),
    flowGoal: sw.flowGoalIx >= 0 ? [sw.flowGoalLayer, sw.flowGoalIx, sw.flowGoalIz] : null,
    aim: Number.isFinite(sw.aimX) ? [+sw.aimX.toFixed(2), +sw.aimZ.toFixed(2)] : null,
    quietT: +sw.quietT.toFixed(1),
  })),
  hordeCheck: () => { organizeHordes(); return swarms.length; },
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
