import * as THREE from 'three';
import { buildVillage } from './world.js';
import { batchStaticWorld } from './batch.js';
import { fistTexture, kickFootTexture, glowMaterial } from './sprites.js';
import { createZombie3DSystem, makeZombieColors } from './zombie3d.js';
import { RIG_DIMS, createHumanoidSkeleton, createPoseParams, solveHumanoidFK, solveHumanoidLOD, solveTwoBoneMid, computeLimbSegment, orientFromDir } from './rig.js';
import { mulberry32 } from './textures.js';
import { Sfx } from './audio.js';
import { colliderLocalPoint, colliderLocalToWorldPoint, colliderLocalToWorldDir, pointInCollider, colliderCirclePush, segmentColliderT, segmentColliderRange } from './collision.js';
import { buildClimbTargets } from './ledges.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo') || params.has('autostart');
const testParam = params.get('test');
const TEST_MODE = testParam !== null && testParam !== '0';
const TEST_VARIANT = !TEST_MODE ? 0 : (testParam === '2' ? 2 : 1);
const TEST_ORBIT = TEST_VARIANT === 2;
// Free-fly mode (`?fly=1`, aliases `?flying=1` / `?flight=1`): no gravity or
// collision, WASD flies relative to the view, Space/C rise & descend, and
// holding Shift boosts movement to FLY_SHIFT_SPEED.
const flyParam = params.get('fly') ?? params.get('flying') ?? params.get('flight');
const FLY_MODE = !TEST_MODE && !DEMO && flyParam !== null && flyParam !== '0';
// Debug tools: collision wireframes (B / ?boxes=1), sector grid (V / ?grid=1), sightlines (K / ?sight=1), third-person (T / ?tp=1).
let debugBoxes = params.get('boxes') === '1' || params.get('debug') === '1';
let debugGrid = params.get('grid') === '1';
let debugSight = params.get('sight') === '1';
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
const dprOverride = params.has('dpr') ? Math.max(0.5, Math.min(2, Number(params.get('dpr')) || 1)) : 0;
const DPR_MAX = Math.min(devicePixelRatio || 1, touchUI ? 1.15 : 1.35);
const DPR_MIN = touchUI ? 0.68 : 0.85;
// High-resolution mobile screens (e.g. 2000x1200 tablets) start slightly below 1x
// so fill rate stays comfortably inside the 16.6 ms budget; adaptive DPR scales up/down.
const screenPx = Math.max(1, innerWidth * innerHeight);
let currentDpr = dprOverride || (touchUI && screenPx > 900000 ? Math.min(DPR_MAX, 0.9) : Math.min(DPR_MAX, touchUI ? 1.0 : 1.25));
const renderer = new THREE.WebGLRenderer({ antialias: !touchUI, powerPreference: 'high-performance' });
renderer.setPixelRatio(currentDpr);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = touchUI ? THREE.BasicShadowMap : THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.01;
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;

// Dynamic pixel-ratio scaler: nudges DPR down if frame time stays above 19.5 ms
// (< 51 fps) and slowly recovers after a sustained lock near 60 fps.
let dprSampleT = 0, dprSampleFrames = 0, dprCalmT = 0, dprHoldT = 0;
function updateAdaptiveDpr(rawDt) {
  if (dprOverride || !(rawDt > 0) || rawDt > 0.5) return;
  dprSampleT += rawDt;
  dprSampleFrames++;
  if (dprHoldT > 0) dprHoldT = Math.max(0, dprHoldT - rawDt);
  if (dprSampleT < 1.1) return;
  const avgMs = (dprSampleT * 1000) / Math.max(1, dprSampleFrames);
  dprSampleT = 0; dprSampleFrames = 0;
  if (avgMs > 19.5 && currentDpr > DPR_MIN + 0.005) {
    currentDpr = Math.max(DPR_MIN, +(currentDpr - 0.08).toFixed(2));
    renderer.setPixelRatio(currentDpr);
    dprCalmT = 0;
    dprHoldT = 8.0;
  } else if (avgMs <= 17.5 && currentDpr < DPR_MAX - 0.005 && dprHoldT <= 0) {
    dprCalmT += 1.1;
    if (dprCalmT >= 4.4) {
      currentDpr = Math.min(DPR_MAX, +(currentDpr + 0.05).toFixed(2));
      renderer.setPixelRatio(currentDpr);
      dprCalmT = 0;
    }
  } else {
    dprCalmT = 0;
  }
}

const FOG_COLOR = 0xbdb8aa;
const scene = new THREE.Scene();
scene.background = new THREE.Color(FOG_COLOR);
scene.fog = new THREE.Fog(FOG_COLOR, 16, 112);

const camera = new THREE.PerspectiveCamera(innerWidth < innerHeight ? 84 : 68, innerWidth / innerHeight, 0.05, 340);
const BASE_FOV = () => (camera.aspect < 1 ? 84 : 68);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ---------------------------------------------------------------- lights (overcast late-afternoon mood)
const hemi = new THREE.HemisphereLight(0xa9bccb, 0x62594b, 1.2);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffd9b0, 2.15);
sun.position.set(-30, 24, -18);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(touchUI ? 768 : 1024);
sun.shadow.camera.left = -30; sun.shadow.camera.right = 30;
sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 95;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);
let lastShadowX = NaN, lastShadowZ = NaN, shadowRefreshT = 0;
const coolFill = new THREE.DirectionalLight(0x93afd0, 0.42);
coolFill.position.set(24, 20, 22);
scene.add(coolFill);

// ---------------------------------------------------------------- world
const world = buildVillage(scene, TEST_MODE ? { mapKey: 'market-town', ignoreDraft: true } : undefined);
if (world.fogFar && scene.fog) scene.fog.far = world.fogFar;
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

// ---------------------------------------------------------------- sky dome
// A gradient overcast-dusk dome and a hazy low sun glow (placeholder until a
// proper matte skybox is added).
const skyAnchor = new THREE.Group();
skyAnchor.name = 'Sky';
scene.add(skyAnchor);
let skyRadius = 160;
{
  const b = world.bounds;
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
}

// Building roof profiles store local dimensions (ridge along local X, slope
// along local Z) plus an optional quarter-turn ry. These helpers convert
// between world XZ and a profile's local roof space.
function roofBasis(pr) {
  if (pr._roofC === undefined) {
    const ry = pr.ry || 0;
    pr._roofC = Math.cos(ry);
    pr._roofS = Math.sin(ry);
  }
}
function roofLocalPoint(pr, x, z) {
  roofBasis(pr);
  const dx = x - pr.x, dz = z - pr.z;
  const c = pr._roofC, s = pr._roofS;
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}
function roofWorldPoint(pr, lx, lz) {
  roofBasis(pr);
  const c = pr._roofC, s = pr._roofS;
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

// Sector density grid overlay (8x8 tactical outlines + live density heat tint).
const debugGridGroup = new THREE.Group();
debugGridGroup.name = 'DebugDensityGrid';
debugGridGroup.visible = debugGrid;
scene.add(debugGridGroup);
let debugGridTiles = null;
{
  const b = world.bounds;
  const gN = 8;
  const minX = b.minX + 3.0, maxX = b.maxX - 3.0;
  const minZ = b.minZ + 3.0, maxZ = b.maxZ - 3.0;
  const cellW = Math.max(1, (maxX - minX) / gN);
  const cellD = Math.max(1, (maxZ - minZ) / gN);
  const yLine = 0.16;

  // Major 8x8 sector grid lines (visible through geometry so it reads from overhead & street level).
  const majorPts = [];
  for (let i = 0; i <= gN; i++) {
    const x = minX + i * cellW;
    majorPts.push(x, yLine, minZ, x, yLine, maxZ);
    const z = minZ + i * cellD;
    majorPts.push(minX, yLine, z, maxX, yLine, z);
  }
  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  const majorLines = new THREE.LineSegments(majorGeo, new THREE.LineBasicMaterial({
    color: 0x6ce8ff, transparent: true, opacity: 0.58, depthTest: false, depthWrite: false,
  }));
  majorLines.renderOrder = 28;
  debugGridGroup.add(majorLines);

  // Subtle 2x2 sub-cell ticks inside each sector.
  const subPts = [];
  for (let i = 0; i < gN; i++) {
    const x = minX + (i + 0.5) * cellW;
    subPts.push(x, yLine, minZ, x, yLine, maxZ);
    const z = minZ + (i + 0.5) * cellD;
    subPts.push(minX, yLine, z, maxX, yLine, z);
  }
  const subGeo = new THREE.BufferGeometry();
  subGeo.setAttribute('position', new THREE.Float32BufferAttribute(subPts, 3));
  const subLines = new THREE.LineSegments(subGeo, new THREE.LineBasicMaterial({
    color: 0xa0f0ff, transparent: true, opacity: 0.18, depthTest: false, depthWrite: false,
  }));
  subLines.renderOrder = 27;
  debugGridGroup.add(subLines);

  // 64 instanced translucent sector tiles tinted by live zombie density.
  const tileGeo = new THREE.PlaneGeometry(Math.max(1, cellW - 0.35), Math.max(1, cellD - 0.35));
  tileGeo.rotateX(-Math.PI / 2);
  const tileMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false,
  });
  debugGridTiles = new THREE.InstancedMesh(tileGeo, tileMat, gN * gN);
  debugGridTiles.renderOrder = 26;
  debugGridTiles.frustumCulled = false;
  const dummy = new THREE.Object3D();
  const baseCol = new THREE.Color(0x2ad4ff);
  for (let cz = 0; cz < gN; cz++) {
    for (let cx = 0; cx < gN; cx++) {
      const idx = cz * gN + cx;
      dummy.position.set(minX + (cx + 0.5) * cellW, 0.09, minZ + (cz + 0.5) * cellD);
      dummy.updateMatrix();
      debugGridTiles.setMatrixAt(idx, dummy.matrix);
      debugGridTiles.setColorAt(idx, baseCol);
    }
  }
  debugGridTiles.instanceMatrix.needsUpdate = true;
  if (debugGridTiles.instanceColor) debugGridTiles.instanceColor.needsUpdate = true;
  debugGridGroup.add(debugGridTiles);
}

// Zombie sightline debug overlay:
//   Red   = zombie currently has clear sight on you (+ overhead head diamond)
//   Amber = broken sightline from zombie eye to exact cover hit point (+ lastSeen beacons)
//   Green = occluded half from cover hit point to you (confirms cover broke LOS)
const SIGHT_MAX_VERTS = 4096;
const debugSightGroup = new THREE.Group();
debugSightGroup.name = 'DebugSightlines';
debugSightGroup.visible = debugSight;
scene.add(debugSightGroup);
function makeDynamicLines(color, opacity, order) {
  const arr = new Float32Array(SIGHT_MAX_VERTS * 3);
  const geo = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(arr, 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', attr);
  geo.setDrawRange(0, 0);
  const mat = new THREE.LineBasicMaterial({
    color, transparent: true, opacity, depthTest: false, depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.renderOrder = order;
  debugSightGroup.add(lines);
  return { lines, geo, attr, arr, count: 0 };
}
const sightActiveBuf = makeDynamicLines(0xff3838, 0.92, 34);
const sightBrokenBuf = makeDynamicLines(0xffb830, 0.85, 33);
const sightCoverBuf  = makeDynamicLines(0x38f2a8, 0.55, 32);
const sightStats = { watching: 0, broken: 0, chasing: 0 };
function pushSightSeg(buf, x1, y1, z1, x2, y2, z2) {
  if (buf.count + 2 > SIGHT_MAX_VERTS) return;
  const o = buf.count * 3;
  buf.arr[o]     = x1; buf.arr[o + 1] = y1; buf.arr[o + 2] = z1;
  buf.arr[o + 3] = x2; buf.arr[o + 4] = y2; buf.arr[o + 5] = z2;
  buf.count += 2;
}
function flushSightBuf(buf) {
  buf.geo.setDrawRange(0, buf.count);
  buf.lines.visible = buf.count > 0;
  if (buf.count > 0) buf.attr.needsUpdate = true;
}

// Third-person articulated humanoid player rig (11 jointed body parts:
// pelvis, torso, head + facing visor, 2x upper arm/forearm, 2x thigh/shin).
// Uses the same shared FK skeleton solver as the zombies (js/rig.js).
const playerRig = new THREE.Group();
playerRig.name = 'PlayerHumanoidRig';
playerRig.visible = thirdPerson;
scene.add(playerRig);
let rigColWire;
const playerRigParts = {};
const _playerSkel = createHumanoidSkeleton();
const _playerPose = createPoseParams();
const _pSegPos = new THREE.Vector3();
const _pSegQuat = new THREE.Quaternion();
const _pSegScale = new THREE.Vector3();
const _pHeadOff = new THREE.Vector3();
{
  const limbGeo = new THREE.SphereGeometry(1, 12, 9);
  const jacketMat = new THREE.MeshLambertMaterial({ color: 0x2f9b8c });
  const pantsMat  = new THREE.MeshLambertMaterial({ color: 0x2b3642 });
  const skinMat   = new THREE.MeshLambertMaterial({ color: 0xe0b592 });
  const sleeveMat = new THREE.MeshLambertMaterial({ color: 0x288477 });
  const visorMat  = new THREE.MeshLambertMaterial({ color: 0xffd24a, emissive: 0x4a3800 });

  const makePart = (mat) => {
    const m = new THREE.Mesh(limbGeo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    playerRig.add(m);
    return m;
  };
  playerRigParts.pelvis = makePart(pantsMat);
  playerRigParts.torso  = makePart(jacketMat);
  playerRigParts.head   = makePart(skinMat);
  playerRigParts.armLU  = makePart(sleeveMat);
  playerRigParts.armLL  = makePart(skinMat);
  playerRigParts.armRU  = makePart(sleeveMat);
  playerRigParts.armRL  = makePart(skinMat);
  playerRigParts.legLU  = makePart(pantsMat);
  playerRigParts.legLL  = makePart(pantsMat);
  playerRigParts.legRU  = makePart(pantsMat);
  playerRigParts.legRL  = makePart(pantsMat);

  // Subtle visor/brow bar on the front of the head so facing reads cleanly in 3rd-person.
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.055, 0.08), visorMat);
  visor.castShadow = true;
  playerRig.add(visor);
  playerRigParts.visor = visor;

  rigColWire = new THREE.LineSegments(
    new THREE.WireframeGeometry(new THREE.CylinderGeometry(1, 1, 1, 12, 1, false)),
    new THREE.LineBasicMaterial({ color: 0x00e5a8, transparent: true, opacity: 0.42, depthTest: false, depthWrite: false }),
  );
  rigColWire.renderOrder = 30;
  rigColWire.visible = false;
  playerRig.add(rigColWire);
}
const rigAnim = {
  crouchW: 0, proneW: 0, climbW: 0, hangW: 0, ropeW: 0, airW: 0,
  leanPitch: 0, leanRoll: 0, twistYaw: 0,
  squash: 0, stridePhase: 0,
};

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
  const focusY = Math.max(0.42, currentEyeY - 0.1);
  _tpTarget.set(player.pos.x, player.pos.y + focusY, player.pos.z);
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

function setPlayerLimbMesh(mesh, pA, pB, rx, rz, pad = 1.15) {
  computeLimbSegment(pA, pB, rx, rz, _pSegPos, _pSegQuat, _pSegScale, pad);
  mesh.position.copy(_pSegPos);
  mesh.quaternion.copy(_pSegQuat);
  mesh.scale.copy(_pSegScale);
}

function updatePlayerRig(dt = 0.016) {
  const show = thirdPerson || (TEST_MODE && testBaitActive);
  playerRig.visible = show;
  if (!show) return;

  const spec = STANCE_SPECS[stance] || STANCE_SPECS.stand;
  const r = spec.radius;
  const h = spec.height;
  const sc = 1.0, bw = 1.0;

  // Smooth state weights (stand / crouch / prone / climb / hang / ropeWalk / airborne)
  const isHang = !!(hang || ropeHang || flagSwing);
  const isClimb = !!climb;
  const isRopeWalk = !!ropeWalk;
  const isAir = !onGround && !isHang && !isClimb && !isRopeWalk && !wallRun.active;
  const kPose = 1 - Math.exp(-11 * dt);
  rigAnim.crouchW += ((stance === 'crouch' && !isHang && !isClimb ? 1 : 0) - rigAnim.crouchW) * kPose;
  rigAnim.proneW  += ((stance === 'prone'  && !isHang && !isClimb ? 1 : 0) - rigAnim.proneW)  * kPose;
  rigAnim.climbW  += ((isClimb ? 1 : 0) - rigAnim.climbW) * kPose;
  rigAnim.hangW   += ((isHang ? 1 : 0) - rigAnim.hangW) * kPose;
  rigAnim.ropeW   += ((isRopeWalk ? 1 : 0) - rigAnim.ropeW) * kPose;
  rigAnim.airW    += ((isAir ? 1 : 0) - rigAnim.airW) * kPose;

  const cw = rigAnim.crouchW;
  const pw = rigAnim.proneW;
  const clw = rigAnim.climbW;
  const hgw = rigAnim.hangW;
  const rpw = rigAnim.ropeW;
  const airw = rigAnim.airW;
  const sw = Math.max(0, 1 - Math.min(1, cw + pw + clw + hgw));

  // Project velocity onto player forward & left axes
  const f = fwdVec(player.yaw);
  const lx = -Math.cos(player.yaw), lz = Math.sin(player.yaw); // player left (+X in rig local when yaw = player.yaw + PI)
  const fwdSpd = player.vel.x * f.x + player.vel.z * f.z;
  const sideSpd = player.vel.x * lx + player.vel.z * lz;
  const horizSpd = Math.hypot(player.vel.x, player.vel.z);

  const strideRate = horizSpd > 0.2 ? Math.min(14, 3.8 + horizSpd * 1.45) : 1.6;
  rigAnim.stridePhase += dt * strideRate;
  const moveBlend = Math.min(1, horizSpd / 2.6) * (1 - hgw);
  const sprintBlend = Math.min(1, Math.max(0, (horizSpd - 3.6) / 3.0));

  // Dynamic movement lean & squash
  const uprightF = Math.max(0.15, 1 - pw * 0.88);
  let targetPitch = THREE.MathUtils.clamp(fwdSpd * 0.045, -0.18, 0.30) * uprightF;
  let targetRoll = THREE.MathUtils.clamp(-sideSpd * 0.042, -0.24, 0.24) * uprightF;
  if (wallRun.active) targetRoll += wallRun.rollTarget * 2.3;
  if (isHang) targetPitch = THREE.MathUtils.clamp(-fwdSpd * 0.06, -0.22, 0.28);

  let targetTwist = 0;
  let punchFrac = 0, kickFrac = 0;
  if (punchT > 0) {
    const u = Math.sin(Math.min(1, punchT / Math.max(0.05, punchDur)) * Math.PI);
    if (punchKick) {
      kickFrac = u;
      targetPitch -= 0.24 * u;
      targetTwist = 0.28 * u;
    } else {
      punchFrac = u;
      targetTwist = (punchSide || 1) * 0.45 * u;
      targetPitch += 0.14 * u;
    }
  }
  const targetSquash = !onGround && !isHang && !isClimb
    ? THREE.MathUtils.clamp(player.vel.y * 0.016, -0.09, 0.11)
    : -Math.min(0.14, landDip * 0.95);

  const kLean = 1 - Math.exp(-12 * dt);
  rigAnim.leanPitch += (targetPitch - rigAnim.leanPitch) * kLean;
  rigAnim.leanRoll  += (targetRoll  - rigAnim.leanRoll)  * kLean;
  rigAnim.twistYaw  += (targetTwist - rigAnim.twistYaw)  * (1 - Math.exp(-18 * dt));
  rigAnim.squash    += (targetSquash - rigAnim.squash)   * (1 - Math.exp(-14 * dt));

  const ph = rigAnim.stridePhase;
  const sWalk = Math.sin(ph);
  const cWalk = Math.cos(ph);
  const bounce = Math.abs(sWalk) * 0.048 * moveBlend * (1 - pw);
  const breath = Math.sin(elapsed * 2.1) * 0.012 * (1 - moveBlend * 0.7);

  // Fill shared FK pose struct (local +Z = forward, so yaw = player.yaw + PI)
  const p = _playerPose;
  p.pelvisX = sWalk * 0.024 * moveBlend * (1 - pw);
  p.pelvisY = sw * (0.86 + bounce) + cw * (0.58 + bounce * 0.5) + pw * 0.21 + clw * 0.80 + hgw * 0.84;
  p.pelvisZ = cw * -0.06 + pw * -0.18 + clw * -0.08;
  p.pelvisPitch = pw * 1.44 + clw * 0.22 + rigAnim.leanPitch * 0.35;
  p.pelvisRoll  = rigAnim.leanRoll * 0.75 + rpw * Math.sin(elapsed * 2.6) * 0.08;
  p.pelvisYaw   = -sWalk * 0.12 * moveBlend * (1 - pw) + rigAnim.twistYaw * 0.35;
  p.legFramePitch = pw * 1.44 + clw * 0.25;

  p.spinePitch = rigAnim.leanPitch * 0.65 + cw * 0.36 + pw * -0.12 + clw * 0.14 + hgw * -0.10 + breath * 1.2;
  p.spineRoll  = rigAnim.leanRoll * 0.35 + sWalk * 0.05 * moveBlend;
  p.spineYaw   = sWalk * (0.14 + sprintBlend * 0.10) * moveBlend * (1 - pw) + rigAnim.twistYaw * 0.65;

  p.headPitch  = THREE.MathUtils.clamp(-player.pitch * 0.55, -0.45, 0.45) - pw * 1.05 - cw * 0.25;
  p.headRoll   = -rigAnim.leanRoll * 0.35;
  p.headYaw    = -p.spineYaw * 0.5;
  p.squash     = rigAnim.squash;

  // Base gait arm & leg angles
  const legAmp = (0.48 + sprintBlend * 0.42) * moveBlend * (1 - pw);
  const armAmp = (0.45 + sprintBlend * 0.55) * moveBlend * (1 - pw);
  const legLBase = sWalk * legAmp;
  const legRBase = -sWalk * legAmp;
  const kneeLBase = Math.max(0.06, -cWalk * (0.55 + sprintBlend * 0.55) * moveBlend + (0.18 + sprintBlend * 0.15) * moveBlend);
  const kneeRBase = Math.max(0.06,  cWalk * (0.55 + sprintBlend * 0.55) * moveBlend + (0.18 + sprintBlend * 0.15) * moveBlend);

  const armLBase = -sWalk * armAmp + 0.08;
  const armRBase =  sWalk * armAmp + 0.08;
  const elLBase  = 0.25 + (0.45 + sprintBlend * 0.55) * moveBlend + Math.max(0, -sWalk) * 0.45 * moveBlend;
  const elRBase  = 0.25 + (0.45 + sprintBlend * 0.55) * moveBlend + Math.max(0,  sWalk) * 0.45 * moveBlend;

  // Blend across crouch, prone crawl, climb, hang, tightrope, airborne
  const crawlS = Math.sin(ph * 0.85) * (0.15 + 0.85 * moveBlend);
  const climbS = Math.sin(elapsed * 7.5);
  const hangSway = Math.sin(elapsed * 2.4) * 0.18;

  p.legLPitch = legLBase * (1 - cw * 0.5 - pw - hgw - airw * 0.5) + cw * (0.88 + legLBase * 0.45) + pw * (0.12 + crawlS * 0.28) + clw * (0.55 + climbS * 0.55) + hgw * (-0.08 + hangSway) + airw * (0.42 - Math.min(0.4, player.vel.y * 0.05));
  p.legRPitch = legRBase * (1 - cw * 0.5 - pw - hgw - airw * 0.5) + cw * (0.88 + legRBase * 0.45) + pw * (0.12 - crawlS * 0.28) + clw * (0.55 - climbS * 0.55) + hgw * (-0.08 - hangSway * 0.7) + airw * (0.24 - Math.min(0.3, player.vel.y * 0.04));
  p.legLRoll  = 0.04 + cw * 0.10 + pw * 0.12 + clw * 0.16;
  p.legRRoll  = 0.04 + cw * 0.10 + pw * 0.12 + clw * 0.16;
  p.legLKnee  = kneeLBase * (1 - cw - pw - hgw) + cw * (1.52 + Math.max(0, -sWalk) * 0.25 * moveBlend) + pw * (0.24 + Math.max(0, crawlS) * 0.35) + clw * (0.95 + Math.max(0, climbS) * 0.55) + hgw * 0.32 + airw * 0.72;
  p.legRKnee  = kneeRBase * (1 - cw - pw - hgw) + cw * (1.52 + Math.max(0,  sWalk) * 0.25 * moveBlend) + pw * (0.24 + Math.max(0, -crawlS) * 0.35) + clw * (0.95 + Math.max(0, -climbS) * 0.55) + hgw * 0.28 + airw * 0.52;

  p.armLPitch = armLBase * (1 - pw - clw - hgw) + cw * 0.35 + pw * (1.35 + crawlS * 0.55) + clw * (2.50 - climbS * 0.55) + hgw * 2.95 + airw * 0.55;
  p.armRPitch = armRBase * (1 - pw - clw - hgw) + cw * 0.35 + pw * (1.35 - crawlS * 0.55) + clw * (2.50 + climbS * 0.55) + hgw * 2.95 + airw * 0.55;
  p.armLRoll  = 0.12 + cw * 0.16 + pw * 0.30 + clw * 0.24 + hgw * 0.18 + rpw * 1.25 + airw * 0.42;
  p.armRRoll  = 0.12 + cw * 0.16 + pw * 0.30 + clw * 0.24 + hgw * 0.18 + rpw * 1.25 + airw * 0.42;
  p.armLElbow = elLBase * (1 - pw - hgw - rpw) + cw * 0.85 + pw * (0.65 - crawlS * 0.35) + clw * (0.65 + Math.max(0, climbS) * 0.5) + hgw * 0.22 + rpw * 0.14;
  p.armRElbow = elRBase * (1 - pw - hgw - rpw) + cw * 0.85 + pw * (0.65 + crawlS * 0.35) + clw * (0.65 + Math.max(0, -climbS) * 0.5) + hgw * 0.22 + rpw * 0.14;

  // Grapple right arm extends toward anchor
  if (grapple.active) {
    p.armRPitch = 2.15;
    p.armRRoll = 0.15;
    p.armRElbow = 0.10;
  }

  // Combat overlays: Punch jab-cross & Kick snap
  if (punchFrac > 0.01) {
    if ((punchSide || 1) > 0) {
      p.armRPitch = THREE.MathUtils.lerp(p.armRPitch, 1.56, punchFrac);
      p.armRRoll  = THREE.MathUtils.lerp(p.armRRoll,  0.04, punchFrac);
      p.armRElbow = THREE.MathUtils.lerp(p.armRElbow, 0.08, punchFrac);
      p.armLPitch = THREE.MathUtils.lerp(p.armLPitch, 0.55, punchFrac);
      p.armLElbow = THREE.MathUtils.lerp(p.armLElbow, 1.45, punchFrac);
    } else {
      p.armLPitch = THREE.MathUtils.lerp(p.armLPitch, 1.56, punchFrac);
      p.armLRoll  = THREE.MathUtils.lerp(p.armLRoll,  0.04, punchFrac);
      p.armLElbow = THREE.MathUtils.lerp(p.armLElbow, 0.08, punchFrac);
      p.armRPitch = THREE.MathUtils.lerp(p.armRPitch, 0.55, punchFrac);
      p.armRElbow = THREE.MathUtils.lerp(p.armRElbow, 1.45, punchFrac);
    }
  }
  if (kickFrac > 0.01) {
    p.legRPitch = THREE.MathUtils.lerp(p.legRPitch, 1.58, kickFrac);
    p.legRKnee  = THREE.MathUtils.lerp(p.legRKnee,  0.08, kickFrac);
    p.armLRoll  = THREE.MathUtils.lerp(p.armLRoll,  0.65, kickFrac);
    p.armRRoll  = THREE.MathUtils.lerp(p.armRRoll,  0.55, kickFrac);
  }

  // Solve skeleton in world space (player.yaw faces -Z; rig +Z is forward -> yaw = player.yaw + PI)
  playerRig.position.set(0, 0, 0);
  playerRig.rotation.set(0, 0, 0);
  solveHumanoidFK(_playerSkel, player.pos.x, player.pos.y, player.pos.z, player.yaw + Math.PI, sc, bw, p);

  const sqY = THREE.MathUtils.clamp(1 + rigAnim.squash, 0.82, 1.20);
  const sqXZ = THREE.MathUtils.clamp(1 - rigAnim.squash * 0.35, 0.85, 1.15);

  playerRigParts.pelvis.position.copy(_playerSkel.pelvis);
  playerRigParts.pelvis.quaternion.copy(_playerSkel.pelvisQ);
  playerRigParts.pelvis.scale.set(0.185 * sqXZ, 0.142 * sqY, 0.142 * sqXZ);

  playerRigParts.torso.position.copy(_playerSkel.chest);
  playerRigParts.torso.quaternion.copy(_playerSkel.spineQ);
  playerRigParts.torso.scale.set(0.215 * sqXZ, 0.26 * sqY, 0.148 * sqXZ);

  playerRigParts.head.position.copy(_playerSkel.head);
  playerRigParts.head.quaternion.copy(_playerSkel.headQ);
  playerRigParts.head.scale.set(0.138, 0.165, 0.150);

  _pHeadOff.set(0, 0.025, 0.135).applyQuaternion(_playerSkel.headQ);
  playerRigParts.visor.position.copy(_playerSkel.head).add(_pHeadOff);
  playerRigParts.visor.quaternion.copy(_playerSkel.headQ);

  setPlayerLimbMesh(playerRigParts.armLU, _playerSkel.shL, _playerSkel.elL, 0.068, 0.068, 1.22);
  setPlayerLimbMesh(playerRigParts.armLL, _playerSkel.elL, _playerSkel.handL, 0.056, 0.056, 1.20);
  setPlayerLimbMesh(playerRigParts.armRU, _playerSkel.shR, _playerSkel.elR, 0.068, 0.068, 1.22);
  setPlayerLimbMesh(playerRigParts.armRL, _playerSkel.elR, _playerSkel.handR, 0.056, 0.056, 1.20);

  setPlayerLimbMesh(playerRigParts.legLU, _playerSkel.hipL, _playerSkel.kneeL, 0.092, 0.096, 1.22);
  setPlayerLimbMesh(playerRigParts.legLL, _playerSkel.kneeL, _playerSkel.footL, 0.072, 0.075, 1.18);
  setPlayerLimbMesh(playerRigParts.legRU, _playerSkel.hipR, _playerSkel.kneeR, 0.092, 0.096, 1.22);
  setPlayerLimbMesh(playerRigParts.legRL, _playerSkel.kneeR, _playerSkel.footR, 0.072, 0.075, 1.18);

  // Collision cylinder wireframe only appears when F2 collision debug is toggled on.
  rigColWire.visible = debugBoxes;
  if (debugBoxes) {
    rigColWire.position.set(player.pos.x, player.pos.y + h * 0.5, player.pos.z);
    rigColWire.scale.set(r, h, r);
  }
}

function setThirdPerson(on) {
  thirdPerson = !!on;
  playerRig.visible = thirdPerson;
  fistL.group.visible = !thirdPerson;
  fistR.group.visible = !thirdPerson;
  syncDebugToolButtons();
}

function setCollisionDebug(on) {
  debugBoxes = !!on;
  debugGroup.visible = debugBoxes;
  syncDebugToolButtons();
}

function setGridDebug(on) {
  debugGrid = !!on;
  debugGridGroup.visible = debugGrid;
  if (debugGrid) updateDensityGrid(0, true);
  syncDebugToolButtons();
}

function setSightDebug(on) {
  debugSight = !!on;
  debugSightGroup.visible = debugSight;
  syncDebugToolButtons();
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
const debugToggleBtn = $('debugToggleBtn'), debugSubMenu = $('debugSubMenu');
const btnDbgGrid = $('btnDbgGrid'), btnDbgBoxes = $('btnDbgBoxes'), btnDbgSight = $('btnDbgSight'), btnDbgCam = $('btnDbgCam');
const testSpeedBtn = $('testSpeedBtn');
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
const TEST_CAM_OFFSET = 10;      // horizontal offset (m) away from directly overhead the bait
const TEST_CAM_FOV = 78;
const TEST2_ORBIT_RADIUS = 44;   // ?test=2 slow orbit radius around map centre
const TEST_SPEED_STEPS = [1, 2, 4, 10];
let testSpeedIdx = 0;
let testSpeed = 1;
function syncTestSpeedBtn() {
  if (!testSpeedBtn) return;
  testSpeedBtn.textContent = `${testSpeed}×`;
  testSpeedBtn.classList.toggle('active', testSpeed > 1);
}
function setTestSpeed(mult) {
  const idx = TEST_SPEED_STEPS.indexOf(mult);
  testSpeedIdx = idx >= 0 ? idx : 0;
  testSpeed = TEST_SPEED_STEPS[testSpeedIdx];
  syncTestSpeedBtn();
  updateTestHud();
}
function cycleTestSpeed() {
  testSpeedIdx = (testSpeedIdx + 1) % TEST_SPEED_STEPS.length;
  testSpeed = TEST_SPEED_STEPS[testSpeedIdx];
  syncTestSpeedBtn();
  updateTestHud();
}
const TEST2_CAM_HEIGHT = 28;     // ?test=2 elevated bird's-eye height
const TEST2_ORBIT_SPEED = 0.065; // rad/s (~96 s per full lap)
const TEST_CAM_PITCH_MIN = -Math.PI / 2; // straight down
const TEST_CAM_PITCH_MAX = 0.35;         // tilt up toward the horizon to look across the map
const TEST_BAIT_LIFETIME = 90;   // bait disappears after 90 s
let testBaitActive = false;
let testTime = 0;
let testHudTimer = 0;
let testTower = null;            // church tower target { x, z, y, wallH, profile, tower }
// Detached observation camera look angles (normal FPS yaw/pitch controls).
// In ?test=1 starts aimed at the church tower; in ?test=2 orbits the town with
// optional manual look offset via mouse/touch drag.
let testCamYaw = 0;
let testCamPitch = TEST_CAM_PITCH_MIN;
let testOrbitAngle = 0.4;
let testOrbitYawOff = 0;
let testOrbitPitchOff = 0;
let testFreeCam = false;
const testCamPos = new THREE.Vector3();
const TEST_FREE_CAM_SPEED = 18;
const TEST_FREE_CAM_BOOST = 46;
const TEST_FREE_CAM_PITCH_MAX = Math.PI / 2 - 0.05;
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
function getTestCameraAnchor() {
  const tx = testTower ? testTower.x : TEST_CENTER.x;
  const tz = testTower ? testTower.z : TEST_CENTER.z;
  const dx = TEST_CENTER.x - tx, dz = TEST_CENTER.z - tz;
  const dl = Math.hypot(dx, dz);
  const ox = dl > 0.5 ? (dx / dl) * TEST_CAM_OFFSET : TEST_CAM_OFFSET;
  const oz = dl > 0.5 ? (dz / dl) * TEST_CAM_OFFSET : 0;
  return { x: tx + ox, z: tz + oz, tx, tz };
}
function resetTestFreeCam() {
  testFreeCam = false;
  testOrbitYawOff = 0;
  testOrbitPitchOff = 0;
}
function updateTestCameraLook(dt = 0) {
  let fwd = 0, strafe = 0, up = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;
  if (keys.has('Space') || keys.has('KeyE')) up += 1;
  if (keys.has('KeyC') || keys.has('KeyQ')) up -= 1;

  if ((fwd || strafe || up) && !testFreeCam) {
    testFreeCam = true;
    testCamPos.copy(camera.position);
  }

  if (testFreeCam) {
    if (dt > 0 && (fwd || strafe || up)) {
      const boost = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? TEST_FREE_CAM_BOOST : TEST_FREE_CAM_SPEED;
      const fx = -Math.sin(testCamYaw), fz = -Math.cos(testCamYaw);
      const rx = Math.cos(testCamYaw), rz = -Math.sin(testCamYaw);
      let mx = fx * fwd + rx * strafe;
      let mz = fz * fwd + rz * strafe;
      const horizLen = Math.hypot(mx, mz);
      if (horizLen > 1e-4) { mx /= horizLen; mz /= horizLen; }
      testCamPos.x += mx * boost * dt;
      testCamPos.z += mz * boost * dt;
      testCamPos.y += up * boost * 0.75 * dt;
      const gAt = groundHeightAt(testCamPos.x, testCamPos.z, testCamPos.y + 4);
      const minY = (Number.isFinite(gAt) ? gAt : 0) + 1.6;
      testCamPos.y = THREE.MathUtils.clamp(testCamPos.y, minY, 180);
    }
    camera.position.copy(testCamPos);
    camera.up.set(0, 1, 0);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(testCamPitch, testCamYaw, 0);
    camera.updateMatrixWorld();
    return;
  }

  if (TEST_ORBIT) {
    const cx = TEST_CENTER.x + Math.cos(testOrbitAngle) * TEST2_ORBIT_RADIUS;
    const cz = TEST_CENTER.z + Math.sin(testOrbitAngle) * TEST2_ORBIT_RADIUS;
    const dx = TEST_CENTER.x - cx, dz = TEST_CENTER.z - cz;
    const dy = 2.0 - TEST2_CAM_HEIGHT;
    const baseYaw = Math.atan2(-dx, -dz);
    const basePitch = Math.atan2(dy, Math.hypot(dx, dz));
    testCamYaw = baseYaw + testOrbitYawOff;
    testCamPitch = THREE.MathUtils.clamp(basePitch + testOrbitPitchOff, TEST_CAM_PITCH_MIN, TEST_CAM_PITCH_MAX);
    camera.position.set(cx, TEST2_CAM_HEIGHT, cz);
    camera.up.set(0, 1, 0);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(testCamPitch, testCamYaw, 0);
    camera.updateMatrixWorld();
    return;
  }
  // Offset the observation camera 10 m from directly above the bait so the
  // tower wall & rising 3D mound are visible at an angle instead of flat down.
  const a = getTestCameraAnchor();
  camera.position.set(a.x, TEST_CAM_HEIGHT, a.z);
  camera.up.set(0, 1, 0);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(testCamPitch, testCamYaw, 0);
  camera.updateMatrixWorld();
}
function applyTestCamera() {
  camera.fov = TEST_CAM_FOV;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  updateTestCameraLook(0);
}
function applyTestLook(dx, dy, sens = 0.0021) {
  if (!TEST_MODE || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  if (TEST_ORBIT && !testFreeCam) {
    testOrbitYawOff -= dx * sens;
    testOrbitPitchOff = THREE.MathUtils.clamp(testOrbitPitchOff - dy * sens, -0.85, 0.85);
    updateTestCameraLook(0);
    return;
  }
  testCamYaw -= dx * sens;
  // Keep the angle bounded without snapping while spinning around.
  if (testCamYaw > Math.PI) testCamYaw -= Math.PI * 2;
  else if (testCamYaw < -Math.PI) testCamYaw += Math.PI * 2;
  testCamPitch = THREE.MathUtils.clamp(
    testCamPitch - dy * sens,
    TEST_CAM_PITCH_MIN,
    testFreeCam ? TEST_FREE_CAM_PITCH_MAX : TEST_CAM_PITCH_MAX,
  );
  updateTestCameraLook(0);
}
function testPhase() {
  if (!TEST_MODE) return 'normal';
  if (TEST_ORBIT) return 'orbit';
  if (testTime >= TEST_BAIT_LIFETIME) return 'observe';
  return 'tower';
}
function testTowerStats() {
  let towerZ = 0, base = 0, baseCount = 0, layers = 0;
  let climbers = 0, ladderHordes = 0, totalClimbs = 0, roofCap = 0;
  let pyramidCount = 0, readyPyramids = 0, stalledPyramids = 0;
  let bridgeCount = 0, bridgeSpan = 0, bridgeSpanCount = 0, bridgeCrossing = 0, totalCrosses = 0;
  let transferRate = 0, idealFlowRate = 0;
  const wallH = testTower ? testTower.wallH : 0;
  for (const z of zombies) {
    if (z.dead || z.ladderRole === 'base' || z.ladderRole === 'climb' || z.bridgeRole) continue;
    if (testTower && z.y > wallH - 0.55
      && Math.hypot(z.x - testTower.x, z.z - testTower.z) < 8) towerZ++;
  }
  for (const h of hordes) {
    const list = h.ladders && h.ladders.length ? h.ladders : (h.ladder ? [h.ladder] : []);
    const blist = h.bridges || [];
    if (!list.length && !blist.length) continue;
    if (list.length) ladderHordes++;
    transferRate += h.totalTransferRate || 0;
    idealFlowRate = Math.max(idealFlowRate, h.idealTransferRate || 0);
    if (list.length) roofCap += list[0].roofCap || 0;
    for (const ly of list) {
      pyramidCount++;
      if (ly.moundReady) readyPyramids++;
      if (ly.stalled) stalledPyramids++;
      baseCount += ly.baseCount || 0;
      layers = Math.max(layers, ly.layers || 0);
      totalClimbs += ly.totalClimbs || 0;
      for (const slot of ly.baseSlots) if (slot) base++;
      for (const pk of h.packs) {
        for (const z of pk.zombies) {
          if (z && !z.dead && z.ladderRole === 'climb' && z.ladderH === ly) climbers++;
        }
      }
    }
    for (const br of blist) {
      bridgeCount++;
      bridgeSpanCount += br.slotCount || 0;
      totalCrosses += br.totalCrosses || 0;
      for (const slot of br.spanSlots) if (slot) bridgeSpan++;
      bridgeCrossing += br.activeCrossers || 0;
    }
  }
  return {
    towerZ, base, baseCount, layers, climbers, ladderHordes, totalClimbs, roofCap,
    pyramidCount, readyPyramids, stalledPyramids,
    bridgeCount, bridgeSpan, bridgeSpanCount, bridgeCrossing, totalCrosses,
    transferRate: +transferRate.toFixed(2),
    idealFlowRate: +idealFlowRate.toFixed(2),
  };
}
function updateTestHud() {
  if (!testHud || !TEST_MODE) return;
  let alive = 0, loners = 0, migrating = 0, activePacks = 0, activeHordes = 0, dissipating = 0;
  let restPacks = 0, roamPacks = 0, dispersePacks = 0, sheepPacks = 0, excitedPacks = 0, minPk = Infinity, maxPk = 0;
  for (const z of zombies) {
    if (z.dead) continue;
    alive++;
    if (!z.pack) {
      loners++;
      if ((z.migrateT || 0) > 0 && Number.isFinite(z.migrateX)) migrating++;
    }
  }
  for (const pk of packs) {
    const n = packAliveCount(pk);
    if (n <= 0) continue;
    activePacks++;
    if (n < minPk) minPk = n;
    if (n > maxPk) maxPk = n;
    if (pk.horde || pk.state === 'aggressive') excitedPacks++;
    else if (pk.roamKind === 'commotion') sheepPacks++;
    else if (pk.roamKind === 'disperse') dispersePacks++;
    else if (pk.roamKind === 'rest') restPacks++;
    else roamPacks++;
  }
  for (const h of hordes) {
    if (hordeAliveCount(h) > 0) activeHordes++;
    if (h.dissipating) dissipating++;
  }
  const camHint = touchUI ? 'drag right side to turn' : (locked ? 'mouse look active' : 'click/drag to turn camera');
  const statsHint = touchUI ? 'STATS btn' : 'F1 stats';
  if (TEST_ORBIT) {
    const mm = Math.floor(testTime / 60), ss = String(Math.floor(testTime % 60)).padStart(2, '0');
    const sizeTxt = activePacks ? `sizes ${minPk}–${maxPk}` : 'no packs';
    const hordeTxt = activeHordes
      ? `${activeHordes} storm horde(s)${dissipating ? ` (${dissipating} dissipating)` : ''}`
      : (hordeIgniteCooldown > 0.5 ? `calm (storm cd ${Math.ceil(hordeIgniteCooldown)}s)` : 'calm (gathering…)');
    const spdTag = testSpeed > 1 ? ` · ${testSpeed}×` : '';
    const camMode = testFreeCam ? 'Free cam (O orbit)' : 'Orbit cam';
    testHud.textContent = `TEST 2 · 1000-ZOMBIE PACK & SNOWBALL STRESS TEST · ${mm}:${ss}${spdTag}\n${alive} zombies · ${activePacks} pack(s) (${sizeTxt}) · ${loners} loner(s) (${migrating} drifting)\n${restPacks} resting · ${roamPacks} roaming · ${dispersePacks} dispersing · ${sheepPacks} sheep · ${excitedPacks} in-horde · ${hordeTxt}\n${camMode} · WASD move · Space/C height · ${camHint} · ${statsHint}`;
    return;
  }
  const left = Math.max(0, TEST_BAIT_LIFETIME - testTime);
  const mm = Math.floor(left / 60), ss = String(Math.floor(left % 60)).padStart(2, '0');
  const stateTxt = dissipating ? 'BAIT GONE · horde dissipating' : 'BAIT GONE · observing dispersal';
  const status = testBaitActive ? `BAIT ACTIVE · disappears in ${mm}:${ss}` : stateTxt;
  const st = testTowerStats();
  const pWord = st.pyramidCount === 1 ? 'pyramid' : 'pyramids';
  const flowTxt = st.pyramidCount ? ` · ${st.transferRate.toFixed(1)}/${st.idealFlowRate.toFixed(1)}/s` : '';
  const stallTxt = st.stalledPyramids ? ` · ${st.stalledPyramids} stalled` : '';
  const brTxt = st.bridgeCount ? ` · ${st.bridgeCount} bridge (${st.bridgeSpan}/${st.bridgeSpanCount} span · ${st.bridgeCrossing} crossing)` : '';
  const ladderTxt = st.pyramidCount
    ? (st.base ? `${st.pyramidCount} ${pWord} (${st.base}/${st.baseCount} piled · ${st.climbers} climbing${flowTxt}${stallTxt})${brTxt}` : `${st.pyramidCount} ${pWord} forming · 0/${st.baseCount} piled${brTxt}`)
    : (st.bridgeCount ? `${st.bridgeCount} ant bridge (${st.bridgeSpan}/${st.bridgeSpanCount} span · ${st.bridgeCrossing} crossing)` : 'no pyramid');
  testHud.textContent = `TEST MODE · ${status}\n${alive} zombies · ${activeHordes} horde(s) · ${activePacks} pack(s) · ${loners} loner(s)\n${testPhase().toUpperCase()} · ${st.towerZ} on tower · ${ladderTxt}\n${testFreeCam ? 'Free cam (O reset)' : 'Observer cam'} · WASD move · Space/C height · ${camHint} · ${statsHint}`;
}
function populateTownZombies(totalTarget = 1000, opts = {}) {
  // Fast spatial occupancy hash so placing up to 1,000 spaced-out zombies across
  // the entire town as independent idle packs + loners takes only ~20 ms.
  const avoidDist = opts.avoidPlayerDist || 0;
  const avoidDist2 = avoidDist * avoidDist;
  const px = player.pos.x, pz = player.pos.z;
  const occCell = 1.0;
  const occ = new Map();
  const minSep = ZOMBIE_SHOULDER_DIST * 1.08;
  const minSep2 = minSep * minSep;
  const keyOf = (cx, cz) => cx * 4096 + cz;
  const spotClear = (x, z) => {
    if (avoidDist2 > 0) {
      const dx = x - px, dz = z - pz;
      if (dx * dx + dz * dz < avoidDist2) return false;
    }
    const gy = groundHeightAt(x, z, 1000);
    if (Number.isFinite(gy) && gy > 1.5) return false; // keep spawns on streets, not rooftops
    const cx = Math.floor(x / occCell), cz = Math.floor(z / occCell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = occ.get(keyOf(cx + dx, cz + dz));
        if (!list) continue;
        for (let i = 0; i < list.length; i += 2) {
          const ox = list[i] - x, oz = list[i + 1] - z;
          if (ox * ox + oz * oz < minSep2) return false;
        }
      }
    }
    return true;
  };
  const reserveSpot = (x, z) => {
    const k = keyOf(Math.floor(x / occCell), Math.floor(z / occCell));
    let list = occ.get(k);
    if (!list) { list = []; occ.set(k, list); }
    list.push(x, z);
  };

  let spawnedTotal = 0;
  const packAnchors = [];
  const targetPacks = Math.min(65, Math.max(4, Math.round(totalTarget * 0.065)));
  const minX = bounds.minX + 3.5, maxX = bounds.maxX - 3.5;
  const minZ = bounds.minZ + 3.5, maxZ = bounds.maxZ - 3.5;
  const spanX = maxX - minX, spanZ = maxZ - minZ;

  const candAnchors = (world.zombieSpawns && world.zombieSpawns.length) ? [...world.zombieSpawns] : [];
  for (let i = candAnchors.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const tmp = candAnchors[i]; candAnchors[i] = candAnchors[j]; candAnchors[j] = tmp;
  }
  for (let k = 0; k < 260; k++) {
    candAnchors.push({ x: minX + rand() * spanX, z: minZ + rand() * spanZ });
  }

  for (const s of candAnchors) {
    if (packAnchors.length >= targetPacks || spawnedTotal >= totalTarget - Math.round(totalTarget * 0.25)) break;
    if (!pointFree(s.x, s.z, ZOMBIE_COLLIDE_R + 0.15)) continue;
    if (avoidDist2 > 0 && (s.x - px) ** 2 + (s.z - pz) ** 2 < avoidDist2) continue;
    let tooClose = false;
    for (const a of packAnchors) {
      if (Math.hypot(a.x - s.x, a.z - s.z) < 11.5) { tooClose = true; break; }
    }
    if (tooClose) continue;
    const desired = 6 + Math.floor(rand() * 4);
    const members = [];
    let tries = 0;
    while (members.length < desired && tries < desired * 28 + 30) {
      tries++;
      const ang = rand() * Math.PI * 2;
      const rad = 0.5 + Math.sqrt(rand()) * (2.6 + tries * 0.03);
      const pt = clampToMap(s.x + Math.cos(ang) * rad, s.z + Math.sin(ang) * rad, 1.5);
      if (!pointFree(pt.x, pt.z, ZOMBIE_COLLIDE_R + 0.05)) continue;
      if (!spotClear(pt.x, pt.z)) continue;
      reserveSpot(pt.x, pt.z);
      const zb = createZombie(pt.x, pt.z, 100, null);
      members.push(zb);
      spawnedTotal++;
    }
    if (members.length >= PACK_MIN) {
      const pk = createPack({ natural: true, debug: false });
      for (const zb of members) { zb.pack = pk; pk.zombies.push(zb); }
      assignPackSlots(pk);
      updatePackCentroid(pk);
      if (rand() < 0.45) {
        pk.roamKind = 'rest'; pk.roamTarget = null;
        pk.roamGoalX = pk.cx; pk.roamGoalZ = pk.cz; pk.roamGoalY = 0;
        pk.roamT = 3.0 + rand() * 8.0;
      } else {
        choosePackRoamGoal(pk);
        pk.roamT = 4.0 + rand() * 8.0;
      }
      packAnchors.push(s);
    }
  }

  let tries = 0;
  const maxTries = (totalTarget - spawnedTotal) * 35 + 1000;
  while (spawnedTotal < totalTarget && tries < maxTries) {
    tries++;
    const x = minX + rand() * spanX;
    const z = minZ + rand() * spanZ;
    if (!pointFree(x, z, ZOMBIE_COLLIDE_R + 0.05)) continue;
    if (!spotClear(x, z)) continue;
    reserveSpot(x, z);
    const zb = createZombie(x, z, 100, null);
    zb.loiterT = rand() < 0.5 ? (2.5 + rand() * 7.0) : 0;
    spawnedTotal++;
  }
  hordeIgniteCooldown = opts.igniteCooldown ?? 12.0;
}
function setupTest2Population(totalTarget = 1000) {
  populateTownZombies(totalTarget, { avoidPlayerDist: 0, igniteCooldown: 12.0 });
}
function setupTestMode() {
  document.body.classList.add('test-mode');
  setOverlay(false);
  mode = 'playing';
  minimapOn = false;
  testTime = 0; testHudTimer = 0;
  testLookDragging = false;
  fistL.group.visible = false; fistR.group.visible = false; footGroup.visible = false;
  removeZombieSprites();
  testFreeCam = false;
  if (TEST_ORBIT) {
    document.body.classList.add('test2-mode');
    syncTestSpeedBtn();
    testBaitActive = false;
    testTower = null;
    testOrbitAngle = 0.4;
    testOrbitYawOff = 0;
    testOrbitPitchOff = 0;
    // Keep the invisible observer far out of sight/hearing so zombies stay purely organic.
    player.pos.set(TEST_CENTER.x, -30, TEST_CENTER.z);
    player.vel.set(0, 0, 0);
    if (scene.fog) scene.fog.far = 165;
    setupTest2Population();
  } else {
    testBaitActive = true;
    testTower = findTestTowerTarget();
    const camA = getTestCameraAnchor();
    const lookY = testTower ? testTower.y * 0.5 : 0;
    const ldx = camA.tx - camA.x, ldz = camA.tz - camA.z, ldy = lookY - TEST_CAM_HEIGHT;
    testCamYaw = Math.atan2(-ldx, -ldz);
    testCamPitch = THREE.MathUtils.clamp(Math.atan2(ldy, Math.hypot(ldx, ldz)), TEST_CAM_PITCH_MIN, TEST_CAM_PITCH_MAX);
    // Start the extreme test with the bait perched on the church tower.
    player.pos.set(testTower.x, testTower.y, testTower.z);
    player.vel.set(0, 0, 0);
    player.yaw = Math.atan2(-(TEST_CENTER.x - testTower.x), -(TEST_CENTER.z - testTower.z));
    player.pitch = 0;
    // A pre-formed natural horde (not a debug horde) so it naturally splits and
    // dissolves after the bait vanishes.
    triggerDebugSwarm(1000, { debug: false, natural: true });
  }
  applyTestCamera();
  updateHUD(true);
  updateTestHud();
}
function updateTestMode(dt) {
  testTime += dt;
  if (TEST_ORBIT) {
    if (!testFreeCam) testOrbitAngle = (testOrbitAngle + TEST2_ORBIT_SPEED * dt) % (Math.PI * 2);
    updateTestCameraLook(0);
  } else if (testBaitActive) {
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
  if (ctl) ctl.innerHTML = '<span><b>Left side</b> move stick (full tilt = sprint)</span><span><b>Right side</b> look</span><span><b>SNEAK</b> crouch / prone</span><span><b>JUMP</b> jump / climb</span><span><b>HOOK</b> grapple</span><span><b>PUNCH</b> punch</span><span><b>Purple</b> grab &amp; use</span>';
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
// Stealth stances: toggle crouch (C) and prone (Z / Ctrl), or tap SNEAK on touch.
// Standing uses 2 stacked collision spheres (h=1.62, r=0.34); crouching drops the
// top sphere (h=0.92, r=0.27); prone flattens low to hide from hordes (h=0.48, r=0.23).
const STANCE_SPECS = {
  stand:  { height: 1.62, radius: 0.34, eyeY: 1.62, visEyeY: 1.48, speed: 3.7,  stepNoise: 1.8,  contBase: 0.12,  contScale: 0.05,  visMove: 1.0,  visStill: 0.92, bumpStill: 1.85 },
  crouch: { height: 0.92, radius: 0.27, eyeY: 0.94, visEyeY: 0.84, speed: 1.75, stepNoise: 0.24, contBase: 0.04,  contScale: 0.02,  visMove: 0.62, visStill: 0.44, bumpStill: 1.35 },
  prone:  { height: 0.48, radius: 0.23, eyeY: 0.38, visEyeY: 0.34, speed: 0.92, stepNoise: 0.08, contBase: 0.015, contScale: 0.01,  visMove: 0.36, visStill: 0.22, bumpStill: 1.00 },
};
const SNEAK_SPEED = STANCE_SPECS.crouch.speed;
const NOISE_GAUGE_RADIUS = 11;
let stance = 'stand'; // 'stand' | 'crouch' | 'prone'
let currentEyeY = STANCE_SPECS.stand.eyeY;
let moveSneak = false, moveSprint = false;
let crouchBlend = 0;
let soundPulse = 0, soundLevel = 0;
let lastSoundPct = -1, lastSoundTxt = '', lastInterestPct = -1, lastInterestTxt = '';
const btnSneakEl = $('btnSneak');

function playerRadius() { return (STANCE_SPECS[stance] || STANCE_SPECS.stand).radius; }
function playerHeight() { return (STANCE_SPECS[stance] || STANCE_SPECS.stand).height; }
function playerVisEyeY() { return (STANCE_SPECS[stance] || STANCE_SPECS.stand).visEyeY; }

function canEnterStance(next) {
  const cur = STANCE_SPECS[stance] || STANCE_SPECS.stand;
  const tgt = STANCE_SPECS[next] || STANCE_SPECS.stand;
  if (tgt.height <= cur.height) return true;
  const r = tgt.radius * 0.65;
  const offsets = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]];
  for (const [ox, oz] of offsets) {
    const ceil = ceilingHeightAt(player.pos.x + ox, player.pos.z + oz, player.pos.y);
    if (Number.isFinite(ceil) && player.pos.y + tgt.height + 0.05 > ceil) return false;
  }
  return true;
}

function syncSneakButton() {
  if (!btnSneakEl) return;
  btnSneakEl.textContent = stance === 'prone' ? 'PRONE' : (stance === 'crouch' ? 'CROUCH' : 'SNEAK');
  btnSneakEl.classList.toggle('crouch-on', stance === 'crouch');
  btnSneakEl.classList.toggle('prone-on', stance === 'prone');
}

function setStance(next, force = false) {
  if (!STANCE_SPECS[next] || next === stance) return true;
  if (!force && !canEnterStance(next)) return false;
  stance = next;
  moveSneak = stance !== 'stand';
  syncSneakButton();
  return true;
}

function toggleCrouch() {
  if (stance === 'stand') setStance('crouch');
  else if (stance === 'crouch') setStance('stand');
  else if (!setStance('crouch')) setStance('prone');
}

function toggleProne() {
  if (stance !== 'prone') setStance('prone');
  else if (!setStance('stand')) setStance('crouch');
}

function cycleTouchStance() {
  if (stance === 'stand') setStance('crouch');
  else if (stance === 'crouch') setStance('prone');
  else if (!setStance('stand')) setStance('crouch');
}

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
const poles = world.poles || [];
for (const p of poles) {
  p._origTopY = p.collider ? p.collider.topY : (p.circle ? p.circle.topY : (p.baseY + p.h));
  p._origMinY = p.collider ? (p.collider.minY || 0) : 0;
  p._origQuat = p.group ? p.group.quaternion.clone() : new THREE.Quaternion();
}
let ropeWalk = null;                         // tightrope walking: { rope, s }
let ropeHang = null;                         // slow hang under mid-rope: { rope, s }
let ropeCooldownT = 0, ropeCooldownObj = null;
let flagSwing = null;                        // { flag, anchor, L }
let flagCooldownT = 0, flagCooldownObj = null;
const ROPE_WALK_SPEED = 2.65;                // agile tightrope stroll (slower than 3.7 m/s walk)
const ROPE_HANG_SPEED = 2.05;                // brisk hand-over-hand shimmy (usable to escape hordes)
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
    for (let pi = 0; pi < profiles.length; pi++) {
      const pr = profiles[pi];
      roofBasis(pr);
      const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
      const dx = x - pr.x, dz = z - pr.z;
      const lx = dx * pr._roofC - dz * pr._roofS;
      const lz = dx * pr._roofS + dz * pr._roofC;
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

const _gColQ = [], _gCirQ = [], _gProfQ = [];

// Overhead clearance: hollow roofs and overhead colliders (tunnel ceilings,
// lintels, loft floors) block upward motion instead of letting a jump snap
// through to the roof/top surface above.
function ceilingHeightAt(x, z, feetY) {
  let ceil = Infinity;
  const profs = world.queryProfiles ? world.queryProfiles(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gProfQ) : world.buildingProfiles;
  for (let i = 0; i < profs.length; i++) {
    const pr = profs[i];
    if (!pr.hollow) continue;
    const hw = pr.w / 2 - 0.18, hd = pr.d / 2 - 0.18;
    roofBasis(pr);
    const dx = x - pr.x, dz = z - pr.z;
    const lx = dx * pr._roofC - dz * pr._roofS;
    const lz = dx * pr._roofS + dz * pr._roofC;
    if (Math.abs(lx) > hw || Math.abs(lz) > hd) continue;
    const rhd = (pr.roofD ?? pr.d) / 2;
    const t = Math.max(0, 1 - Math.abs(lz) / rhd);
    const under = pr.wallH + pr.roofH * t - 0.14;
    if (under > feetY + 0.15 && under < ceil) ceil = under;
  }
  const cols = world.queryColliders ? world.queryColliders(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gColQ) : colliders;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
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
  const cols = world.queryColliders ? world.queryColliders(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gColQ) : colliders;
  for (let i = 0; i < cols.length; i++) {
    const o = cols[i];
    if (!Number.isFinite(o.topY)) continue;
    const omin = o.minY ?? 0;
    if (topY > omin + 0.03 && topY < o.topY - 0.03 && pointInCollider(o, x, z)) return true;
  }
  const cirs = world.queryCircles ? world.queryCircles(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gCirQ) : circles;
  for (let i = 0; i < cirs.length; i++) {
    const o = cirs[i];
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
  const cols = world.queryColliders ? world.queryColliders(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gColQ) : colliders;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (!c.soft || !Number.isFinite(c.topY) || Math.abs(c.topY - targetY) > 0.12) continue;
    if (pointInCollider(c, x, z)) soft = Math.min(soft, c.soft);
  }
  const cirs = world.queryCircles ? world.queryCircles(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _gCirQ) : circles;
  for (let i = 0; i < cirs.length; i++) {
    const c = cirs[i];
    if (!c.soft || !Number.isFinite(c.topY) || Math.abs(c.topY - targetY) > 0.12) continue;
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz <= c.r * c.r) soft = Math.min(soft, c.soft);
  }
  return soft;
}

// Climb targets: built by shared js/ledges.js from colliders, roof eaves,
// per-building `noClimb` face restrictions, custom `traversal.ledge` segments,
// and `block: true` no-climb damage strips.
const { targets: climbTargets, blockedSegments: climbBlockedSegments } = buildClimbTargets(world);
{
  const ledgePts = [], handholdPts = [], blockedPts = [];
  for (const t of climbTargets) {
    if (t.kind !== 'ledge' && t.kind !== 'eave') continue;
    if (!t.custom && t.kind !== 'ledge') continue;
    const dst = t.mantle === false ? handholdPts : ledgePts;
    const x1 = t.ox, z1 = t.oz, x2 = t.ox + t.tx * t.width, z2 = t.oz + t.tz * t.width;
    const mx = (x1 + x2) * 0.5, mz = (z1 + z2) * 0.5;
    dst.push(x1, t.topY, z1, x2, t.topY, z2);
    dst.push(mx, t.topY, mz, mx + t.nx * 0.45, t.topY, mz + t.nz * 0.45);
  }
  for (const b of climbBlockedSegments) {
    const x1 = b.ox, z1 = b.oz, x2 = b.ox + b.tx * b.width, z2 = b.oz + b.tz * b.width;
    blockedPts.push(x1, b.topY + 0.04, z1, x2, b.topY + 0.04, z2);
  }
  const addDebugSegs = (pts, color, opacity = 0.9) => {
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color, transparent: true, opacity, depthTest: false, depthWrite: false,
    }));
    ls.renderOrder = 32;
    debugGroup.add(ls);
  };
  addDebugSegs(ledgePts, 0x38f2ff, 0.95);
  addDebugSegs(handholdPts, 0xffb838, 0.95);
  addDebugSegs(blockedPts, 0xff4646, 0.9);
}

// Player horizontal move with vertical awareness: obstacles block you only if
// their top is above a step-up allowance; stepping onto crates/fences and
// walking up roof slopes just works, walls and houses still stop you cold.
function collideMove3(pos, radius, dx, dz, height = 1.62) {
  const feet = pos.y;
  const stepUp = stance === 'prone' ? 0.30 : (stance === 'crouch' ? 0.44 : 0.55);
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
        if (feet + height <= (c.minY || 0)) continue;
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

// Scratch storage for LOS tests (no per-call allocations on the hot path).
const _losRange = { tmin: 0, tmax: 0 };
const _losRoofBox = { cx: 0, cz: 0, hw: 0, hd: 0, cos: 1, sin: 0 };
const _losResult = { t: 0, x: 0, y: 0, z: 0 };

// 3D line-of-sight trace against walls/crates (colliders), barrels/stalls/wells
// (circles), and sloped roof ridges (buildingProfiles). Returns null when clear,
// or a shared `{ t, x, y, z }` scratch result at the earliest cover hit.
function losTrace(x1, z1, x2, z2, y1 = 0, y2 = y1, eyeH1 = 1.45, eyeH2 = 1.45) {
  const g = ensureNavGrid();
  const ix0 = Math.max(0, Math.floor((Math.min(x1, x2) - g.minX) / g.cell));
  const ix1 = Math.min(g.cols - 1, Math.floor((Math.max(x1, x2) - g.minX) / g.cell));
  const iz0 = Math.max(0, Math.floor((Math.min(z1, z2) - g.minZ) / g.cell));
  const iz1 = Math.min(g.rows - 1, Math.floor((Math.max(z1, z2) - g.minZ) / g.cell));
  if (ix0 > ix1 || iz0 > iz1) return null;
  const eye1 = y1 + eyeH1, eye2 = y2 + eyeH2;
  const minEye = Math.min(eye1, eye2), maxEye = Math.max(eye1, eye2);
  const dx = x2 - x1, dz = z2 - z1, dy = eye2 - eye1;
  const segLen2 = dx * dx + dz * dz;
  let bestT = Infinity;

  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const ci = iz * g.cols + ix;
      const rects = g.rectCells[ci];
      if (rects) {
        for (const c of rects) {
          if (c.navFloor || c.navCeil) continue;
          const cmin = c.minY ?? 0;
          const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
          if (ctop <= minEye - 0.12) continue;
          if (cmin >= maxEye + 0.12) continue;
          const hit = segmentColliderRange(x1, z1, x2, z2, c, _losRange);
          if (!hit || hit.tmin >= bestT) continue;
          const yA = eye1 + dy * hit.tmin;
          const yB = eye1 + dy * hit.tmax;
          if (Math.max(yA, yB) > cmin + 0.05 && Math.min(yA, yB) < ctop - 0.05) {
            bestT = hit.tmin;
          }
        }
      }
      // Circular obstacles (barrels, hay bales, sacks, pillars, wells) break
      // crouched & prone sightlines too.
      const circs = g.circleCells[ci];
      if (circs && segLen2 > 1e-6) {
        for (const c of circs) {
          const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
          if (ctop <= minEye - 0.08) continue;
          const fx = x1 - c.x, fz = z1 - c.z;
          const b = fx * dx + fz * dz;
          const cVal = fx * fx + fz * fz - c.r * c.r;
          const disc = b * b - segLen2 * cVal;
          if (disc < 0) continue;
          const sq = Math.sqrt(disc);
          const t0 = Math.max(0, (-b - sq) / segLen2);
          const t1 = Math.min(1, (-b + sq) / segLen2);
          if (t0 > t1 || t0 >= bestT) continue;
          const yA = eye1 + dy * t0, yB = eye1 + dy * t1;
          if (Math.min(yA, yB) < ctop - 0.04 && Math.max(yA, yB) > 0.05) {
            bestT = t0;
          }
        }
      }
      // Sloped roof ridges above wallH block sightlines across pitched roofs.
      const profs = g.profileCells[ci];
      if (profs && maxEye > 2.2) {
        for (const pr of profs) {
          if (!(pr.roofH > 0.15)) continue;
          const topPeak = pr.wallH + pr.roofH;
          if (topPeak <= minEye - 0.05 || pr.wallH >= maxEye + 0.05) continue;
          const rw = (pr.roofW ?? pr.w) / 2, rd = (pr.roofD ?? pr.d) / 2;
          roofBasis(pr);
          _losRoofBox.cx = pr.x; _losRoofBox.cz = pr.z;
          _losRoofBox.hw = rw; _losRoofBox.hd = rd;
          _losRoofBox.cos = pr._roofC; _losRoofBox.sin = pr._roofS;
          const hit = segmentColliderRange(x1, z1, x2, z2, _losRoofBox, _losRange);
          if (!hit || hit.tmin >= bestT) continue;
          const steps = 4;
          for (let s = 0; s <= steps; s++) {
            const t = hit.tmin + (hit.tmax - hit.tmin) * (s / steps);
            if (t >= bestT) break;
            const px = x1 + dx * t, pz = z1 + dz * t, py = eye1 + dy * t;
            const ldx = px - pr.x, ldz = pz - pr.z;
            const lz = ldx * pr._roofS + ldz * pr._roofC;
            const roofY = pr.wallH + pr.roofH * Math.max(0, 1 - Math.abs(lz) / rd);
            if (py > pr.wallH - 0.05 && py < roofY - 0.04) {
              bestT = t;
              break;
            }
          }
        }
      }
    }
  }
  if (!Number.isFinite(bestT)) return null;
  _losResult.t = bestT;
  _losResult.x = x1 + dx * bestT;
  _losResult.y = eye1 + dy * bestT;
  _losResult.z = z1 + dz * bestT;
  return _losResult;
}

function hasLOS(x1, z1, x2, z2, y1 = 0, y2 = y1, eyeH1 = 1.45, eyeH2 = 1.45) {
  return losTrace(x1, z1, x2, z2, y1, y2, eyeH1, eyeH2) === null;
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
  if (rect.kind === 'eave' || rect.kind === 'ledge') {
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
  if (rect.kind === 'eave' || rect.kind === 'ledge') {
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
    if (c.kind === 'eave' || c.kind === 'ledge') {
      // Grab an overhanging eave lip, face segment, or custom handhold ledge.
      const u = THREE.MathUtils.clamp(
        (player.pos.x - c.ox) * c.tx + (player.pos.z - c.oz) * c.tz, 0, c.width);
      bx = c.ox + c.tx * u; bz = c.oz + c.tz * u;
      const dx = player.pos.x - bx, dz = player.pos.z - bz;
      dist = Math.hypot(dx, dz);
      if (dist > (touchUI ? 0.9 : 0.68)) continue;
      const outward = dx * c.nx + dz * c.nz;
      if (outward < -0.45) continue;               // don't grab from deep behind/inside the wall
      if (player.pos.y > c.topY - 0.15) continue;  // not from on top of the lip
      if (c.kind === 'ledge' && c.custom && player.pos.y < c.topY - 2.4) continue; // within reach vertically
      ix = -c.nx; iz = -c.nz; // inward toward the wall/roof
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
    // Never grab a top edge that is embedded in another solid volume — except
    // mid-wall shimmy handholds (mantle === false), which sit flush on a wall.
    if (c.mantle !== false && topSurfaceEmbedded(bx, bz, c.topY)) continue;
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
  else if (tgt.kind === 'eave' || tgt.kind === 'ledge') {
    // Mantle inward from the eave or custom ledge lip onto the surface behind it.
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

function findConnectedLedge(cur, ex, ez) {
  let best = null, bestD = 0.85;
  for (const c of climbTargets) {
    if (c === cur || (c.kind !== 'ledge' && c.kind !== 'eave')) continue;
    if (Math.abs(c.topY - cur.topY) > 0.55) continue;
    const d0 = Math.hypot(c.ox - ex, c.oz - ez);
    if (d0 < bestD) { bestD = d0; best = { target: c, s: Math.min(0.12, c.width * 0.25) }; }
    const x2 = c.ox + c.tx * c.width, z2 = c.oz + c.tz * c.width;
    const d1 = Math.hypot(x2 - ex, z2 - ez);
    if (d1 < bestD) { bestD = d1; best = { target: c, s: Math.max(0, c.width - 0.12) }; }
  }
  return best;
}

// Hanging on a ledge: shimmy sideways (including seamless corner transfers
// across chained custom ledges), push in to climb up (when mantle !== false),
// push away to drop, Space to leap to the next ledge.
function updateHang(dt) {
  jumpBufT -= dt; climbCooldown -= dt; grapple.cool -= dt; hangCooldownT -= dt;
  hang.age += dt;
  const { wx, wz } = readWish();
  let P = perimeterPoint(hang.rect, hang.s);
  const move = wx * P.tx + wz * P.tz;
  const inward = -(wx * P.nx + wz * P.nz);
  hang.s += move * 1.15 * dt;
  if (hang.rect.kind === 'eave' || hang.rect.kind === 'ledge') {
    if (hang.s < 0 || hang.s > hang.rect.width) {
      const atEnd = hang.s > hang.rect.width;
      const ex = atEnd ? (hang.rect.ox + hang.rect.tx * hang.rect.width) : hang.rect.ox;
      const ez = atEnd ? (hang.rect.oz + hang.rect.tz * hang.rect.width) : hang.rect.oz;
      const next = findConnectedLedge(hang.rect, ex, ez);
      if (next) {
        hang.rect = next.target;
        hang.s = next.s;
        hang.feetY = THREE.MathUtils.clamp(hang.feetY, 0.25, hang.rect.topY - 0.95);
      } else {
        hang.s = THREE.MathUtils.clamp(hang.s, 0, hang.rect.width);
      }
    }
  }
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
    if (atTop) {
      if (hang.rect.mantle !== false) { startClimbFromHang(P); return true; }
      return false; // mid-wall shimmy handhold: hang here, jump or shimmy off
    }
    hang.feetY = Math.min(hang.rect.topY - 1.55, hang.feetY + 1.15 * dt);
    player.pos.y = hang.feetY;
    return false;
  };
  if (touchUI) {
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
    if (flag.toppled) continue;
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

const _poleAxis = new THREE.Vector3();
const _poleTiltQ = new THREE.Quaternion();
function isPlayerOnPole(p) {
  if (!p || p.toppled) return false;
  if (flagSwing && flagSwing.flag === p.flag) return true;
  const dx = player.pos.x - p.x, dz = player.pos.z - p.z;
  return (dx * dx + dz * dz < 1.25 * 1.25)
    && player.pos.y >= p.baseY + 1.05
    && player.pos.y <= p.baseY + p.h + 1.35;
}

// Poles (flag poles, lamp posts, torch posts, signposts) are no longer safe perches:
//   1) Zombies near the base can shimmy/grapple up the shaft to grab & bite your feet.
//   2) A big enough crowd pressing against the base shakes, tilts, and TOPPLES the pole!
function updatePoles(dt) {
  if (!poles.length) return;
  for (const p of poles) {
    if (p.toppled) {
      if (p.fallAng < Math.PI * 0.48) {
        p.fallVel = Math.min(8.5, (p.fallVel || 0.8) + 7.2 * dt);
        p.fallAng = Math.min(Math.PI * 0.48, p.fallAng + p.fallVel * dt);
        if (p.group) {
          _poleAxis.set(-p.fallDirZ, 0, p.fallDirX).normalize();
          _poleTiltQ.setFromAxisAngle(_poleAxis, p.fallAng);
          p.group.quaternion.copy(_poleTiltQ).multiply(p._origQuat);
        }
        if (p.fallAng >= Math.PI * 0.48) {
          burst(p.x + p.fallDirX * (p.h * 0.65), p.baseY + 0.15, p.z + p.fallDirZ * (p.h * 0.65), 14, [0x9a8a72, 0x7d6c56, 0x554738], 2.2, 0.7, 5, 0.9);
          shakeAmt = Math.min(1, shakeAmt + 0.25);
        }
      }
      continue;
    }

    const onPole = isPlayerOnPole(p);
    let crowd = 0, pushX = 0, pushZ = 0, climbers = 0;
    let climbCand = null, climbCandD2 = 1.95 * 1.95;
    // Count pole-climbers only when it matters (nearby crowd is queried spatially).
    if (onPole) {
      for (const z of zombies) {
        if (z && !z.dead && z.poleClimb && z.poleClimb.pole === p) climbers++;
      }
    }
    const PUSH_R = 2.65, PUSH_R2 = PUSH_R * PUSH_R;
    if (sepHead && sepNext && sepCols > 0 && sepRows > 0) {
      const invCell = 1 / ZOMBIE_SEP_CELL;
      const pcx = Math.floor((p.x - bounds.minX) * invCell);
      const pcz = Math.floor((p.z - bounds.minZ) * invCell);
      const cellReach = Math.ceil(PUSH_R * invCell);
      for (let dzCell = -cellReach; dzCell <= cellReach; dzCell++) {
        const iz = pcz + dzCell;
        if (iz < 0 || iz >= sepRows) continue;
        for (let dxCell = -cellReach; dxCell <= cellReach; dxCell++) {
          const ix = pcx + dxCell;
          if (ix < 0 || ix >= sepCols) continue;
          for (let zi = sepHead[iz * sepCols + ix]; zi !== -1; zi = sepNext[zi]) {
            const z = zombies[zi];
            if (!z || z.dead) continue;
            if (z.ladderRole || z.bridgeRole || z.hop || z.ropeCrawl || z.poleClimb) continue;
            if (Math.abs((z.y || 0) - p.baseY) > 1.35) continue;
            const dx = z.x - p.x, dz = z.z - p.z;
            const d2 = dx * dx + dz * dz;
            if (d2 >= PUSH_R2) continue;
            if (z.state !== 'aggressive' && !(z.pack && z.pack.horde)) continue;
            crowd++;
            const d = Math.sqrt(d2) || 1;
            pushX += (-dx / d);
            pushZ += (-dz / d);
            if (onPole && !z.isCrawler && (z.poleCd || 0) <= 0 && z.painT <= 0 && d2 < climbCandD2) {
              climbCandD2 = d2; climbCand = z;
            }
          }
        }
      }
    } else {
      for (const z of zombies) {
        if (!z || z.dead) continue;
        if (z.poleClimb && z.poleClimb.pole === p) { climbers++; continue; }
        if (z.ladderRole || z.bridgeRole || z.hop || z.ropeCrawl) continue;
        if (Math.abs((z.y || 0) - p.baseY) > 1.35) continue;
        const dx = z.x - p.x, dz = z.z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < PUSH_R2 && (z.state === 'aggressive' || (z.pack && z.pack.horde))) {
          crowd++;
          const d = Math.sqrt(d2) || 1;
          pushX += (-dx / d);
          pushZ += (-dz / d);
          if (onPole && !z.isCrawler && (z.poleCd || 0) <= 0 && z.painT <= 0 && d2 < climbCandD2) {
            climbCandD2 = d2; climbCand = z;
          }
        }
      }
    }

    // 1) Launch up to 3 pole-climbing zombies to grapple up & bite the player's feet!
    if (onPole && climbers < 3 && climbCand) {
      const ang = (climbers * (Math.PI * 2 / 3)) + rand() * 0.4;
      climbCand.poleClimb = { pole: p, y: p.baseY + 0.18, ang };
      climbCand.vx = 0; climbCand.vz = 0; climbCand.kvx = 0; climbCand.kvz = 0;
      climbCand.attackTimer = 0; climbCand.attackHitDone = true;
    }

    // 2) Big crowd pushing the pole base shakes, tilts, and topples the pole!
    const pushThresh = onPole ? 7 : 12;
    if (crowd >= pushThresh) {
      const pLen = Math.hypot(pushX, pushZ);
      if (pLen > 0.1) {
        p.fallDirX = pushX / pLen;
        p.fallDirZ = pushZ / pLen;
      } else {
        p.fallDirX = 1; p.fallDirZ = 0;
      }
      p.stress = Math.min(1, (p.stress || 0) + (crowd - pushThresh + 2) * 0.030 * dt);
      p.shakeT = (p.shakeT || 0) + dt;
      if (p.shakeT > 0.42) {
        p.shakeT = 0;
        burst(p.x, p.baseY + 0.12, p.z, 4, [0x9a8a72, 0x7d6c56], 1.1, 0.35, 3, 0.45);
      }
    } else if (p.stress > 0) {
      p.stress = Math.max(0, p.stress - 0.16 * dt);
    }

    if (p.stress >= 1) {
      // TIMBER! Topple the pole and throw anyone on it down into the horde!
      p.toppled = true;
      p.fallAng = 0.28;
      p.fallVel = 1.1;
      if (p.collider) { p.collider.topY = p.baseY - 10; p.collider.minY = p.baseY - 11; }
      if (p.circle) { p.circle.topY = p.baseY - 10; }
      if (p.flag) p.flag.toppled = true;
      if (flagSwing && flagSwing.flag === p.flag) {
        flagSwing = null; flagCooldownT = 0.8; flagCooldownObj = p.flag;
        onGround = false;
      }
      if (onPole) {
        onGround = false;
        player.vel.x += p.fallDirX * 3.0;
        player.vel.z += p.fallDirZ * 3.0;
        player.vel.y = Math.max(player.vel.y, 1.5);
        shakeAmt = Math.min(1, shakeAmt + 0.45);
      }
      for (const z of zombies) {
        if (z && !z.dead && z.poleClimb && z.poleClimb.pole === p) {
          z.poleClimb = null; z.poleCd = 2.0; z.fallVy = -1.2;
          z.kvx += p.fallDirX * 2.2; z.kvz += p.fallDirZ * 2.2;
        }
      }
      burst(p.x, p.baseY + 0.3, p.z, 12, [0x9a8a72, 0x7d6c56], 2.0, 0.6, 4.5, 0.8);
    } else if (p.group) {
      const lean = p.stress > 0.01 ? (p.stress * 0.28 + Math.sin(elapsed * 22) * 0.045 * p.stress) : 0;
      if (lean > 0.002) {
        _poleAxis.set(-p.fallDirZ, 0, p.fallDirX).normalize();
        _poleTiltQ.setFromAxisAngle(_poleAxis, lean);
        p.group.quaternion.copy(_poleTiltQ).multiply(p._origQuat);
      } else {
        p.group.quaternion.copy(p._origQuat);
      }
    }
  }
}

function resetPoles() {
  for (const p of poles) {
    p.stress = 0; p.toppled = false; p.fallAng = 0; p.fallVel = 0; p.shakeT = 0;
    if (p.collider) { p.collider.topY = p._origTopY; p.collider.minY = p._origMinY; }
    if (p.circle) { p.circle.topY = p._origTopY; }
    if (p.flag) p.flag.toppled = false;
    if (p.group && p._origQuat) p.group.quaternion.copy(p._origQuat);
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

// Herb pickups: glowing bundles stashed on roofs and wall tops.
// Instanced core mesh + one Points glow batch keeps all pickups at 2 draw calls.
const pickups = [];
let pickupCoreMesh = null, pickupGlowPoints = null, pickupGlowPos = null, pickupDummy = null;
{
  const coreGeo = new THREE.SphereGeometry(0.13, 10, 8);
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x7dd87d, emissive: 0x2e8f2e, emissiveIntensity: 1.4, roughness: 0.4 });
  const glowSrc = glowMaterial('rgba(140,255,140,0.55)');
  const n = world.pickupsXZ.length;
  pickupCoreMesh = new THREE.InstancedMesh(coreGeo, coreMat, Math.max(1, n));
  pickupCoreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pickupCoreMesh.frustumCulled = false;
  pickupCoreMesh.count = n;
  pickupCoreMesh.visible = n > 0;
  scene.add(pickupCoreMesh);
  pickupGlowPos = new Float32Array(Math.max(1, n) * 3);
  const glowGeo = new THREE.BufferGeometry();
  glowGeo.setAttribute('position', new THREE.BufferAttribute(pickupGlowPos, 3).setUsage(THREE.DynamicDrawUsage));
  const glowMat = new THREE.PointsMaterial({
    map: glowSrc.map, size: 1.6, sizeAttenuation: true, transparent: true,
    opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
  pickupGlowPoints = new THREE.Points(glowGeo, glowMat);
  pickupGlowPoints.frustumCulled = false;
  pickupGlowPoints.visible = n > 0;
  scene.add(pickupGlowPoints);
  pickupDummy = new THREE.Object3D();
  for (const xz of world.pickupsXZ) {
    const y = groundHeightAt(xz.x, xz.z) + 0.55;
    pickups.push({ x: xz.x, z: xz.z, y, taken: false, seed: rand() * 10, rot: rand() * 6 });
  }
}

function syncPickupInstances(dt = 0) {
  if (!pickupCoreMesh) return;
  const arr = pickupCoreMesh.instanceMatrix.array;
  for (let i = 0; i < pickups.length; i++) {
    const pk = pickups[i];
    const active = !pk.taken;
    if (active) {
      pk.rot += dt * 2;
      pk.curY = pk.y + Math.sin(elapsed * 2 + pk.seed) * 0.09;
    }
    pickupDummy.position.set(pk.x, active ? pk.curY : -999, pk.z);
    pickupDummy.rotation.set(0, pk.rot, 0);
    pickupDummy.scale.setScalar(active ? 1 : 0);
    pickupDummy.updateMatrix();
    pickupDummy.matrix.toArray(arr, i * 16);
    const o = i * 3;
    pickupGlowPos[o] = pk.x;
    pickupGlowPos[o + 1] = active ? pk.curY : -999;
    pickupGlowPos[o + 2] = pk.z;
  }
  pickupCoreMesh.instanceMatrix.needsUpdate = true;
  pickupGlowPoints.geometry.attributes.position.needsUpdate = true;
}

function respawnPickups() {
  for (const pk of pickups) pk.taken = false;
  syncPickupInstances(0);
}

function updatePickups(dt) {
  for (let i = 0; i < pickups.length; i++) {
    const pk = pickups[i];
    if (pk.taken) continue;
    if (mode !== 'playing') continue;
    const dx = player.pos.x - pk.x, dz = player.pos.z - pk.z;
    if (dx * dx + dz * dz < 1.21 && Math.abs((player.pos.y + 1) - pk.y) < 1.5) {
      pk.taken = true;
      hp = Math.min(100, hp + 30);
      burst(pk.x, pk.y, pk.z, 12, [0x7dd87d, 0xd8e88a, 0x4da84d], 1.6, 0.6, 2, 1.4);
      sfx.pickup();
      updateHUD(true);
    }
  }
  syncPickupInstances(dt);
}

// ---------------------------------------------------------------- zombies
const z3dTrisParam = params.has('z3dtris') ? Math.max(60, Number(params.get('z3dtris')) || 420) : 0;
const zombie3D = await createZombie3DSystem(scene, {
  mobile: touchUI,
  lodTris: z3dTrisParam ? [z3dTrisParam, Math.max(80, Math.round(z3dTrisParam * 0.4)), Math.max(60, Math.round(z3dTrisParam * 0.18))] : undefined,
  lights: {
    sunDir: new THREE.Vector3(-30, 24, -18),
    sunCol: sun.color,
    sunIntensity: sun.intensity,
    fillDir: new THREE.Vector3(24, 20, 22),
    fillCol: coolFill.color,
    fillIntensity: coolFill.intensity,
    hemiSky: hemi.color,
    hemiGround: hemi.groundColor,
    hemiIntensity: hemi.intensity,
  },
});
// Bigger, broader silhouettes for an imposing horde. Collision + separation
// radii are wider too so a packed swarm fans out instead of collapsing into a
// single overlapping blob.
const ZOMBIE_W = 1.56, ZOMBIE_H = 2.34;
const ZOMBIE_CENTER_H = 0.98;
const ZOMBIE_COLLIDE_R = 0.46;     // world wall/prop collision radius (fits alleys & shoulders)
const ZOMBIE_CORPSE_R = 0.42;
const ZOMBIE_SHOULDER_DIST = 0.88; // physical shoulder-to-shoulder contact distance
const ZOMBIE_SEP_DIST = 1.24;      // soft crowd personal-space drift radius
const ZOMBIE_SEP_CELL = 1.5;       // spatial-hash cell for O(N) crowd neighbor queries
const ZOMBIE_SEP_MAX = 0.75;       // clamp soft crowd drift (no spring-bouncing)
const ZOMBIE_SEP_FORCE = 0.55;     // gentle viscous crowd pressure
const ZOMBIE_CLIMB_STEP = 0.55;    // step up curbs & tunnel stairs, walk around crates/barrels
// Horde rising mound: a large enough horde builds a slow, heavy 3D buttress
// mound tier-by-tier against a roof edge, physically clambering over lower
// bodies until the wave crests the eave. Minimum horde size scales with height.
const HORDE_LADDER_MIN_ALIVE = 26; // floor for a low cottage roof (scales up for tall towers)
const HORDE_LADDER_MIN_PACKS = 3;  // floor for a low roof (scales up to 6 for tall towers)
const LADDER_STACK_STEP = 0.88;    // vertical tier spacing of the 3D mound
const LADDER_PYRAMID_SPACING = 0.86; // side-by-side spacing along the wall
const LADDER_DEPTH_SPACING = 0.78; // outward buttress row depth away from wall
const LADDER_PYRAMID_RESERVE = 2.6; // keep the mound core anchored inside wall ends
const LADDER_PILE_RADIUS = 2.4;    // zombies must walk up to the mound base before grabbing on
const LADDER_PYRAMID_MAX_LAYERS = 9;
const LADDER_MAX_CLIMBERS = 3;     // concurrent climbers hauling slowly up the ramp
const LADDER_LAUNCH_DIST = 2.1;    // climber must reach the mound's outer toe before climbing
const LADDER_ROOF_CAP_MIN = 8;
const LADDER_ROOF_CAP_MAX = 24;
const LADDER_CLIMB_DUR = 4.6;      // base climb time (+ height scaling) for slow, heavy ascent
const LADDER_HOLD_GRACE = 3.2;     // seconds mound holds when player drops to ground
const LADDER_ROOF_HOLD_GRACE = 8.5;// longer grace for built pyramids while player is still on rooftops
// Multi-pyramid flow & stall scaling: hordes measure ground->roof transfer rate
// and keep opening flanking pyramids until ideal flow is achieved (or zombies/walls run out).
const LADDER_MAX_PER_HORDE = 6;       // max simultaneous pyramids per horde on one building
const LADDER_IDEAL_FLOW_BASE = 0.85;  // target rooftop transfer rate (zombies/sec)
const LADDER_IDEAL_FLOW_MAX = 1.65;   // scaled target for massive hordes
const LADDER_FLOW_WINDOW = 12.0;      // rolling seconds window for transfer rate
const LADDER_FLOW_EVAL_DELAY = 6.5;   // grace seconds after completion before judging flow rate
const LADDER_STALL_TIME = 9.0;        // seconds without net build progress -> stalled
const LADDER_COMBAT_STALL_TIME = 3.5; // faster stall trigger when player disrupts the pyramid
const LADDER_COMBAT_STALL_LOSSES = 3; // recent kills/knockoffs on a pyramid triggering combat stall
const LADDER_SPAWN_COOLDOWN = 3.0;    // minimum seconds between opening successive pyramids
// Zombie rooftop / small-gap hop: lets shamblers clumsily lunge-step across tiny roof cracks
// instead of tumbling down into the street. Wider/higher gaps trigger living ant bridges.
const ZOMBIE_HOP_MAX_GAP = 1.15;      // max edge-to-edge gap a shambler can lunge-step across
const ZOMBIE_HOP_MAX_UP = 0.55;       // max upward vertical gain for a zombie hop
const ZOMBIE_HOP_MAX_DN = 2.2;        // max downward drop for a zombie hop
const ZOMBIE_HOP_CD = 1.65;           // cooldown between zombie hops
// Living rooftop ant-bridges: when the player flees across a rooftop gap too wide/high to hop,
// zombies on the source roof link bodies into a sagging catenary arch so others
// scramble across their backs from roof to roof.
const BRIDGE_MIN_GAP = 1.05;          // gaps <= ZOMBIE_HOP_MAX_GAP are hopped unless too high
const BRIDGE_MAX_GAP = 6.8;           // max rooftop gap span for a living ant bridge
const BRIDGE_MAX_DY = 3.2;            // max height difference between bridged roof edges
const BRIDGE_STEP = 0.84;             // body-to-body spacing along the bridge arch
const BRIDGE_TWO_WIDE_GAP = 1.6;      // braid 2 zombies wide for gaps >= 1.6 m
const BRIDGE_MAX_CROSSERS = 4;        // concurrent zombies running across the bridge backs
const BRIDGE_LAUNCH_DIST = 1.45;      // roof zombies must walk right up to the eave before bridging/crossing
const BRIDGE_HOLD_GRACE = 3.2;        // seconds bridge holds before snapping when player leaves
const BRIDGE_MAX_PER_HORDE = 3;       // supports chained rooftop-to-rooftop bridges
// Aggro & escape balance: regular zombies are duller and lose interest once
// you break sight, gain distance, or climb onto a roof; full hordes hold on a
// little longer so stampedes stay dangerous without clinging forever.
const ZOMBIE_GIVEUP_DIST = 24;
const ZOMBIE_GIVEUP_HEIGHT = 3.0;
const ZOMBIE_GIVEUP_TIME = 3.2;
const ZOMBIE_SEARCH_TIME = 8.5;
const HORDE_SEARCH_TIME = 11.5;
const ZOMBIE_SEARCH_RADIUS = 6.5;
const ZOMBIE_SEARCH_RETARGET = 2.4;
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
const PACK_FORM_LINK = 3.5;        // max gap between neighbouring loners forming a pack
const PACK_RECRUIT_DIST = 4.5;     // pack (< cap) adopts a nearby loner
const PACK_ROAM_SCENT = 28;        // local distance to drift toward a nearby loner
const PACK_SHED_START = 16.0;      // idle pack seconds before outer members start breaking off
const PACK_SHED_INTERVAL = 4.5;    // seconds between shedding one outer/trailing member
const PACK_REJOIN_COOLDOWN = 18.0; // cannot rejoin the pack it shed from
const PACK_DISSOLVE_FORM_CD = 14.0;// anti-re-clump cooldown on full dissolve
const LONER_RECRUIT_COOLDOWN = 45.0;// weary/dispersed loners resist passive pack vacuuming
const HORDE_SPLINTER_CHANCE = 0.50; // fraction of dissipating packs that shatter directly into loners

const HORDE_MIN_PACKS = 3;         // packs required to sustain a horde (or ignite during an active hunt)
const HORDE_IDLE_MIN_PACKS = 3;    // packs required for a spontaneous unprovoked storm swell
const HORDE_TOUCH_DIST = 5.0;      // member-to-member contact distance linking idle packs
const HORDE_LINK_DIST = 9.0;       // pack centroid proximity linking idle packs into a horde
const HORDE_AGGRO_LINK_DIST = 15.5;// wider proximity when excited/chasing packs coalesce
const PACK_CONTAGION_DIST = 15.5;  // chasing pack pulls nearby packs straight into the hunt
const HORDE_MERGE_DIST = 11.5;     // two hordes within this combine
const HORDE_REFORM_COOLDOWN = 150.0;// former storm packs stay independent for 2.5 min while town recovers
const HORDE_IGNITE_COOLDOWN = 135.0;// long calm between spontaneous storm swells (>2 min)
const HORDE_POST_DISSIPATE_CD = 85.0;// long post-storm breather after a horde finishes blowing out
const HORDE_MIN_SPREAD_DIST = 85.0;// minimum distance from any existing horde to spark an organic storm
const HORDE_IGNITE_PRESSURE = 9.0; // sustained gathering before an organic storm breaks
const HORDE_MAX_NATURAL = 1;       // one fearsome organic storm sweeping the town at a time
const HORDE_SWELL_MIN = 50.0;      // long, relentless storm sweep across multiple districts
const HORDE_SWELL_MAX = 75.0;
// Gradual horde breakup: when a storm finally loses steam, outer packs peel
// away slowly layer by layer while the dying core keeps pushing on.
const HORDE_DISSIPATE_TARGET = 28.0;     // slow, heavy crumbling tail
const HORDE_DISSIPATE_MIN_INTERVAL = 0.35;
const HORDE_DISSIPATE_MAX_INTERVAL = 1.4;
const HORDE_FLANK_OFFSET = 8.5;    // lateral spread of left/right packs during map sweeps
const HORDE_HUNT_FLANK = 5.5;      // lateral flanking offset when surrounding known prey
const HORDE_TICK = 0.55;           // seconds between pack/horde organisation passes
const HORDE_GRID_CELL = 7.0;       // spatial hash cell (>= HORDE_TOUCH_DIST)
const HORDE_STATE_RANK = { idle: 0, intrigued: 1, aggressive: 2 };

let hordeTickT = 0;
let hordeIgniteCooldown = 0;
let hordeCols = 0, hordeRows = 0, hordeHead = null, hordeNext = null;
let zombies = [];
let packs = [];
let hordes = [];
let packSeq = 1;
let hordeSeq = 1;
let zombieSeq = 1;

// ---------------------------------------------------------------- instanced articulated humanoid zombie rig
// Every zombie renders as an 11-part articulated humanoid (LOD0: 11 parts, LOD1: 6 parts,
// LOD2: 2 parts) in 3 draw calls total, with unique green/black/yellow/brown palettes,
// dynamic procedural animations (lean, stumble, climb, crawl, crouch, sit, fall, attack),
// and 7-node physics ragdolls with analytic 2-bone bent elbows & knees.
const zombieFlashColor = new THREE.Color(0xff5a4a);
const _zFlashCols = {
  torso: new THREE.Color(),
  head: new THREE.Color(),
  arms: new THREE.Color(),
  legs: new THREE.Color(),
};
let lastRendered3D = 0;
const _zFrustum = new THREE.Frustum();
const _zProjScreen = new THREE.Matrix4();
const _zSphere = new THREE.Sphere(new THREE.Vector3(), 1.65);

const _zSkel = createHumanoidSkeleton();
const _zPose = createPoseParams();
const _ragSpineDir = new THREE.Vector3();
const _ragHeadDir = new THREE.Vector3();
const _ragRight = new THREE.Vector3();
const _ragFwd = new THREE.Vector3();
const _ragPole = new THREE.Vector3();
const _ragUp = new THREE.Vector3(0, 1, 0);

// 7-node articulated ragdoll: 0=pelvis, 1=chest, 2=head, 3=handL, 4=handR, 5=footL, 6=footR
function makeRagNode(v, vx, vy, vz, r, invM) {
  return { x: v.x, y: v.y, z: v.z, vx, vy, vz, r, invM };
}

function solveZombieLiveSkeleton(z, dt, outSkel, lod = 0) {
  const rig = z._rig;
  const sc = z.scale || 1.04;
  const bw = z.buildW || 1.0;
  const yaw = z.face || 0;
  const vx = z.vx || 0, vz = z.vz || 0;
  const kvx = z.kvx || 0, kvz = z.kvz || 0;
  const moveSpd = Math.hypot(vx, vz);
  const knockSpd = Math.hypot(kvx, kvz);
  const fallVy = z.fallVy || 0;
  const isBridgeSpan = z.bridgeRole === 'span' && !!z.bridgeH;
  const isBridgeCross = z.bridgeRole === 'cross' && !!z.bridgeH;
  const isHop = !!z.hop;
  const isRope = !!z.ropeCrawl;
  const isPoleClimb = !!z.poleClimb;
  const isClimb = (z.ladderRole === 'climb' || z.ladderRole === 'base') && !!z.ladderH;
  const isAirborne = !isClimb && !isBridgeSpan && !isBridgeCross && !isHop && !isRope && !isPoleClimb && fallVy < -0.75;

  // Detect landing from a fall -> landing knee-absorb + stumble recovery.
  if (rig.wasAirborne && !isAirborne && !isClimb && !isBridgeSpan && !isBridgeCross && !isHop && !isRope && !isPoleClimb) {
    rig.landSquash = -0.20;
    rig.stumblePitch += 0.30;
    rig.stumbleRoll += (Math.sin((z.id || 1) * 1.7 + elapsed * 3) >= 0 ? 1 : -1) * 0.34;
    rig.stumbleT = Math.max(rig.stumbleT, 0.36);
  }
  rig.wasAirborne = !isClimb && !isBridgeSpan && !isBridgeCross && !isHop && !isRope && !isPoleClimb && fallVy < -1.8;

  // Dedicated pole-shimmy climbing pose: arms hugging the shaft pulling hand-over-hand, knees gripping.
  if (isPoleClimb) {
    const pcT = (z.animT || 0) * 1.15 + (z.gaitPhase || 0);
    const sP = Math.sin(pcT);
    const atk = z.attackTimer > 0 ? Math.sin(Math.min(1, z.attackTimer / 0.5) * Math.PI) : 0;
    const p = _zPose;
    p.pelvisX = 0;
    p.pelvisY = 0.78;
    p.pelvisZ = -0.06;
    p.pelvisPitch = 0.22;
    p.pelvisRoll = sP * 0.12;
    p.pelvisYaw = 0;
    p.legFramePitch = 0.12;
    p.spinePitch = 0.18 + atk * 0.24;
    p.spineRoll = -sP * 0.10;
    p.spineYaw = sP * 0.12;
    p.headPitch = -0.45;
    p.headRoll = sP * 0.10;
    p.headYaw = 0;
    p.squash = 0;
    p.legLPitch = 0.85 + sP * 0.42;
    p.legRPitch = 0.85 - sP * 0.42;
    p.legLRoll = 0.32;
    p.legRRoll = 0.32;
    p.legLKnee = 1.42 + Math.max(0, sP) * 0.35;
    p.legRKnee = 1.42 + Math.max(0, -sP) * 0.35;
    p.armLPitch = 2.05 - sP * 0.48 + atk * 0.45;
    p.armRPitch = 2.05 + sP * 0.48 + atk * 0.45;
    p.armLRoll = 0.28;
    p.armRRoll = 0.28;
    p.armLElbow = 0.95 - atk * 0.55;
    p.armRElbow = 0.95 - atk * 0.55;
    rig.pose = 'poleClimb';
    return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
  }

  // Dedicated tightrope shuffle pose: arms spread wide wobbling for balance, creeping along rope.
  if (isRope) {
    const rPh = (z.animT || 0) * 1.1 + (z.gaitPhase || 0);
    const sR = Math.sin(rPh), wob = Math.sin(elapsed * 2.2 + (z.gaitPhase || 0));
    const p = _zPose;
    p.pelvisX = wob * 0.04;
    p.pelvisY = 0.80 + Math.abs(sR) * 0.03;
    p.pelvisZ = 0;
    p.pelvisPitch = 0.14;
    p.pelvisRoll = wob * 0.18;
    p.pelvisYaw = -sR * 0.10;
    p.legFramePitch = 0;
    p.spinePitch = 0.22;
    p.spineRoll = -wob * 0.14;
    p.spineYaw = sR * 0.12;
    p.headPitch = -0.10;
    p.headRoll = wob * 0.16;
    p.headYaw = 0;
    p.squash = 0;
    p.legLPitch = 0.25 + sR * 0.34;
    p.legRPitch = 0.25 - sR * 0.34;
    p.legLRoll = 0.04;
    p.legRRoll = 0.04;
    p.legLKnee = 0.38 + Math.max(0, -sR) * 0.30;
    p.legRKnee = 0.38 + Math.max(0, sR) * 0.30;
    p.armLPitch = 0.35 + wob * 0.25;
    p.armRPitch = 0.35 - wob * 0.25;
    p.armLRoll = 1.25 + wob * 0.15;
    p.armRRoll = 1.25 - wob * 0.15;
    p.armLElbow = 0.22;
    p.armRElbow = 0.22;
    rig.pose = 'rope';
    return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
  }

  // Dedicated clumsy shambler gap-lunge pose: heavy forward reach & stumble across a narrow crack.
  if (isHop) {
    const hp = Math.min(1, (z.hop.t || 0) / Math.max(0.25, z.hop.dur || 0.6));
    const apex = Math.sin(hp * Math.PI);
    const takeoff = Math.max(0, 1 - hp * 2.2);
    const landPrep = Math.max(0, (hp - 0.62) / 0.38);
    const p = _zPose;
    p.pelvisX = 0;
    p.pelvisY = 0.82 + apex * 0.03;
    p.pelvisZ = 0;
    p.pelvisPitch = 0.30 * apex + 0.14 * takeoff - 0.06 * landPrep;
    p.pelvisRoll = Math.sin(hp * Math.PI * 1.6 + (z.gaitPhase || 0)) * 0.14;
    p.pelvisYaw = 0;
    p.legFramePitch = 0.16 * apex;
    p.spinePitch = 0.38 * apex + 0.22 * takeoff;
    p.spineRoll = 0;
    p.spineYaw = 0.12 * apex;
    p.headPitch = -0.14 * apex;
    p.headRoll = (z.armAsym || 0) * 0.16;
    p.headYaw = 0;
    p.squash = 0.06 * apex - 0.08 * takeoff;
    p.legLPitch = 0.62 * apex + 0.45 * landPrep - 0.18 * takeoff;
    p.legRPitch = -0.38 * apex + 0.34 * landPrep - 0.28 * takeoff;
    p.legLRoll = 0.14;
    p.legRRoll = 0.14;
    p.legLKnee = 0.78 * apex + 0.35 * landPrep;
    p.legRKnee = 0.42 * apex + 0.45 * landPrep;
    p.armLPitch = 1.68 * apex + 1.25 * takeoff + 0.92 * landPrep;
    p.armRPitch = 1.54 * apex + 1.15 * takeoff + 0.88 * landPrep;
    p.armLRoll = 0.28 * apex + 0.18;
    p.armRRoll = 0.28 * apex + 0.18;
    p.armLElbow = 0.32 + 0.34 * landPrep;
    p.armRElbow = 0.36 + 0.34 * landPrep;
    rig.pose = 'hop';
    return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
  }

  // Dedicated living ant-bridge suspended span pose: horizontal catenary body chain
  // gripping forward with both arms and bracing legs behind, flexing under crossers.
  if (isBridgeSpan) {
    const br = z.bridgeH;
    const slot = br.spanSlots[z.bridgeSlot];
    const archPitch = slot ? (slot.archPitch || 0) : 0;
    const locked = !!(slot && slot.locked);
    const approachFrac = locked ? 1 : Math.min(1, (z.bridgeT || 0) / Math.max(0.45, z.bridgeDur || 0.9));
    const archBlend = locked ? 1 : THREE.MathUtils.smoothstep(approachFrac, 0.12, 0.38);
    const strain = Math.sin(elapsed * 3.4 + (z.bridgePhase || 0));
    const crawlT = (z.bridgeT || 0) * 3.6 + (z.bridgePhase || 0);
    const p = _zPose;
    p.pelvisX = 0;
    p.pelvisY = THREE.MathUtils.lerp(0.48, 0.08, archBlend);
    p.pelvisZ = 0;
    p.pelvisPitch = THREE.MathUtils.lerp(0.65, 1.48 - archPitch, archBlend);
    p.pelvisRoll = locked ? strain * 0.06 : Math.sin(crawlT) * 0.16;
    p.pelvisYaw = 0;
    p.legFramePitch = THREE.MathUtils.lerp(0.45, 1.48 - archPitch, archBlend);
    p.spinePitch = locked ? (0.04 + (br.crossLoad || 0) * 0.10) : THREE.MathUtils.lerp(0.35, -0.10, archBlend);
    p.spineRoll = locked ? strain * 0.05 : -Math.sin(crawlT) * 0.14;
    p.spineYaw = 0;
    p.headPitch = THREE.MathUtils.lerp(-0.28, -0.82, archBlend) + strain * 0.06;
    p.headRoll = strain * 0.08;
    p.headYaw = 0;
    p.squash = -(br.crossLoad || 0) * 0.08;
    p.armLPitch = locked ? (2.78 + strain * 0.06) : THREE.MathUtils.lerp(1.35, 2.52, archBlend) + Math.sin(crawlT) * 0.42;
    p.armRPitch = locked ? (2.78 - strain * 0.06) : THREE.MathUtils.lerp(1.35, 2.52, archBlend) - Math.sin(crawlT) * 0.42;
    p.armLRoll = locked ? 0.22 : 0.30;
    p.armRRoll = locked ? 0.22 : 0.30;
    p.armLElbow = locked ? 0.24 : (0.50 - Math.sin(crawlT) * 0.25);
    p.armRElbow = locked ? 0.24 : (0.50 + Math.sin(crawlT) * 0.25);
    p.legLPitch = locked ? -0.10 : (0.12 + Math.sin(crawlT) * 0.26);
    p.legRPitch = locked ? -0.10 : (0.12 - Math.sin(crawlT) * 0.26);
    p.legLRoll = 0.12;
    p.legRRoll = 0.12;
    p.legLKnee = locked ? 0.24 : THREE.MathUtils.lerp(1.1, 0.30, archBlend) + Math.max(0, Math.sin(crawlT)) * 0.35;
    p.legRKnee = locked ? 0.24 : THREE.MathUtils.lerp(1.1, 0.30, archBlend) + Math.max(0, -Math.sin(crawlT)) * 0.35;
    rig.pose = 'bridge';
    return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
  }

  // Dedicated bridge-crossing scramble pose: heavy hunched crawl over teammates' backs.
  if (isBridgeCross) {
    const crPhase = (z.bridgeT || 0) * 5.6 + (z.bridgePhase || 0);
    const sC = Math.sin(crPhase), cC = Math.cos(crPhase);
    const p = _zPose;
    p.pelvisX = sC * 0.05;
    p.pelvisY = 0.58 + Math.abs(sC) * 0.05;
    p.pelvisZ = -0.05;
    p.pelvisPitch = 0.28;
    p.pelvisRoll = sC * 0.16;
    p.pelvisYaw = -sC * 0.18;
    p.legFramePitch = 0.14;
    p.spinePitch = 0.48;
    p.spineRoll = -sC * 0.10;
    p.spineYaw = sC * 0.22;
    p.headPitch = -0.32;
    p.headRoll = sC * 0.10;
    p.headYaw = 0;
    p.squash = 0;
    p.legLPitch = 0.72 + sC * 0.62;
    p.legRPitch = 0.72 - sC * 0.62;
    p.legLRoll = 0.16;
    p.legRRoll = 0.16;
    p.legLKnee = 1.25 + Math.max(0, -cC) * 0.45;
    p.legRKnee = 1.25 + Math.max(0, cC) * 0.45;
    p.armLPitch = 1.15 - sC * 0.65;
    p.armRPitch = 1.15 + sC * 0.65;
    p.armLRoll = 0.38;
    p.armRRoll = 0.38;
    p.armLElbow = 0.68 + Math.max(0, sC) * 0.42;
    p.armRElbow = 0.68 + Math.max(0, -sC) * 0.42;
    rig.pose = 'bridgeCross';
    return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
  }

  // Pose target weights
  const pk = z.pack;
  const targetClimb = isClimb ? 1 : 0;
  const targetFall = isAirborne ? 1 : 0;
  const targetCrawl = (!isClimb && !isAirborne && z.isCrawler) ? 1 : 0;
  const canRestPose = !isClimb && !isAirborne && !z.isCrawler && z.state === 'idle'
    && z.painT <= 0 && z.attackTimer <= 0 && moveSpd < 0.16 && knockSpd < 0.3;
  const targetSit = canRestPose && (
    (pk && pk.roamKind === 'rest' && z.sitPref) ||
    (!pk && (z.loiterT || 0) > 1.2 && z.sitPref)
  ) ? 1 : 0;
  const targetCrouch = (!isClimb && !isAirborne && !z.isCrawler && !targetSit && z.painT <= 0 && z.attackTimer <= 0 && (
    z.state === 'intrigued' ||
    (canRestPose && !pk && z.crouchPref)
  )) ? 1 : 0;

  if (dt > 0) {
    const kSit = 1 - Math.exp(-(targetSit > rig.sitW ? 4.2 : 9.5) * dt);
    const kPose = 1 - Math.exp(-8.5 * dt);
    const kFast = 1 - Math.exp(-12.5 * dt);
    rig.sitW += (targetSit - rig.sitW) * kSit;
    rig.crouchW += (targetCrouch - rig.crouchW) * kPose;
    rig.crawlW += (targetCrawl - rig.crawlW) * kPose;
    rig.climbW += (targetClimb - rig.climbW) * kFast;
    rig.fallW += (targetFall - rig.fallW) * kFast;
  }

  const sumSpecial = rig.crouchW + rig.crawlW + rig.sitW + rig.climbW + rig.fallW;
  const norm = sumSpecial > 1 ? 1 / sumSpecial : 1;
  const nCrouch = rig.crouchW * norm;
  const nCrawl = rig.crawlW * norm;
  const nSit = rig.sitW * norm;
  const nClimb = rig.climbW * norm;
  const nFall = rig.fallW * norm;
  const nStand = Math.max(0, 1 - (nCrouch + nCrawl + nSit + nClimb + nFall));

  // Local velocity & smoothed turn banking (filtered so crowd bumps don't cause jerky spasms)
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const lx = Math.cos(yaw), lz = -Math.sin(yaw);
  const fwdSpd = (vx + kvx * 0.6) * fx + (vz + kvz * 0.6) * fz;
  const sideSpd = (vx + kvx * 0.6) * lx + (vz + kvz * 0.6) * lz;
  const rawYawRate = dt > 0 ? THREE.MathUtils.clamp(angleDiff(yaw, rig.prevYaw) / Math.max(0.012, dt), -4.0, 4.0) : 0;
  rig.prevYaw = yaw;
  rig.yawRate = (rig.yawRate || 0) + (rawYawRate - (rig.yawRate || 0)) * (dt > 0 ? (1 - Math.exp(-7.5 * dt)) : 1);
  const yawRate = rig.yawRate;

  // Spontaneous heavy shambler lurch/limp while trudging forward
  if (dt > 0 && moveSpd > 0.38 && !z.isCrawler && !isClimb && !isAirborne) {
    z.lurchTimer = (z.lurchTimer ?? 2.0) - dt;
    if (z.lurchTimer <= 0) {
      z.lurchTimer = 1.7 + rand() * 3.2;
      const sign = rand() < 0.5 ? 1 : -1;
      rig.stumbleRoll += sign * (0.18 + rand() * 0.18);
      rig.stumblePitch += 0.10 + rand() * 0.14;
      rig.stumbleT = Math.max(rig.stumbleT, 0.32);
    }
  }

  const uprightF = Math.max(0.12, 1 - nCrawl * 0.88 - nSit * 0.72);
  let targetPitch = THREE.MathUtils.clamp(fwdSpd * 0.088, -0.22, 0.34) * uprightF;
  if (z.state === 'aggressive' && nStand > 0.3) targetPitch += 0.12 * nStand;
  let targetRoll = THREE.MathUtils.clamp(-sideSpd * 0.072 - yawRate * 0.068, -0.34, 0.34) * uprightF;
  let targetTwist = THREE.MathUtils.clamp(yawRate * 0.09, -0.28, 0.28);
  let targetSquash = rig.landSquash;

  // Attack windup -> twin-arm lunge swipe
  let atkWind = 0, atkStrike = 0;
  if (z.attackTimer > 0) {
    const ap = 1 - Math.min(1, z.attackTimer / 0.5);
    if (ap < 0.38) {
      atkWind = Math.sin((ap / 0.38) * Math.PI * 0.5);
      targetPitch -= 0.24 * atkWind;
      targetTwist -= 0.34 * atkWind;
      targetSquash -= 0.10 * atkWind;
    } else if (ap < 0.76) {
      atkStrike = Math.sin(((ap - 0.38) / 0.38) * Math.PI);
      targetPitch += 0.44 * atkStrike;
      targetTwist += 0.42 * atkStrike;
      targetSquash += 0.10 * atkStrike;
    }
  }

  if (dt > 0) {
    if (rig.stumbleT > 0) rig.stumbleT = Math.max(0, rig.stumbleT - dt);
    const stDecay = Math.exp(-5.4 * dt);
    rig.stumblePitch *= stDecay;
    rig.stumbleRoll *= stDecay;
    rig.landSquash *= Math.exp(-9.5 * dt);
    const kLean = 1 - Math.exp(-10.5 * dt);
    rig.leanPitch += (targetPitch - rig.leanPitch) * kLean;
    rig.leanRoll += (targetRoll - rig.leanRoll) * kLean;
    rig.twistYaw += (targetTwist - rig.twistYaw) * (1 - Math.exp(-15 * dt));
    rig.squash += (targetSquash - rig.squash) * (1 - Math.exp(-13 * dt));
  }

  const stumbleW = Math.min(1, (rig.stumbleT * 2.2) + (z.painT > 0 ? 0.9 : 0));
  const wobble = rig.stumbleT > 0 ? Math.sin(rig.stumbleT * 19 + (z.gaitPhase || 0)) * 0.14 * Math.min(1, rig.stumbleT * 2.2) : 0;

  const phase = (z.animT || 0) * 1.15 + (z.gaitPhase || 0);
  const sWalk = Math.sin(phase);
  const cWalk = Math.cos(phase);
  const moveBlend = Math.min(1, moveSpd / 0.95);
  // Keep runBlend capped low so zombies lumber and shamble like a relentless tide instead of sprinting
  const runBlend = Math.min(0.35, Math.max(0, (moveSpd - 1.35) / 1.8));
  const aggroReach = (z.state === 'aggressive' ? 1 : 0) * (1 - nSit - nCrawl - nClimb);
  const asym = z.armAsym || 0;
  const breath = Math.sin(elapsed * 1.55 + (z.gaitPhase || 0)) * 0.025 * (1 - moveBlend * 0.5);

  // Heavy, grinding climb cycle
  const climbCycle = (z.ladderT || 0) * 3.3 + (z.ladderPhase || 0);
  const isBaseRow0 = z.ladderRole === 'base' && z.ladderH && z.ladderH.baseSlots[z.ladderSlot]?.locked && z.ladderH.baseSlots[z.ladderSlot]?.row === 0;
  const climbPitch = isBaseRow0 ? 0.32 : 0.56;
  const climbS = Math.sin(climbCycle);

  // Crawl cycle
  const crawlS = Math.sin(phase * 1.25) * (0.25 + 0.75 * moveBlend);
  // Fall flail
  const flailS = Math.sin(elapsed * 11 + (z.gaitPhase || 0));

  const bounce = Math.abs(sWalk) * 0.045 * moveBlend * (nStand + nCrouch * 0.55);
  const p = _zPose;

  p.pelvisX = sWalk * 0.048 * moveBlend * (nStand + nCrouch * 0.6) + crawlS * 0.05 * nCrawl;
  p.pelvisY = nStand * (0.83 + bounce * 0.72)
    + nCrouch * (0.58 + bounce * 0.45)
    + nCrawl * 0.19
    + nSit * 0.23
    + nClimb * (0.76 + Math.abs(climbS) * 0.05)
    + nFall * 0.88;
  p.pelvisZ = nCrouch * -0.07 + nCrawl * -0.18 + nSit * -0.04 + nClimb * -0.14;
  p.pelvisPitch = nCrawl * 1.44 + nClimb * climbPitch + nFall * THREE.MathUtils.clamp(-fallVy * 0.055, -0.35, 0.55) + (rig.leanPitch + rig.stumblePitch) * 0.38;
  p.pelvisRoll = (rig.leanRoll + rig.stumbleRoll + wobble) * 0.68 + sWalk * 0.11 * moveBlend * nStand + nClimb * climbS * 0.16 + nFall * flailS * 0.32;
  p.pelvisYaw = -sWalk * 0.18 * moveBlend * (nStand + nCrouch * 0.6) + rig.twistYaw * 0.35;
  p.legFramePitch = nCrawl * 1.44 + nClimb * (climbPitch * 0.82) + nFall * 0.28;

  // Spine hunched heavily like a relentless shambler, deeper in crouch/sit/aggro
  p.spinePitch = (0.22 + asym * 0.08) * nStand
    + (rig.leanPitch + rig.stumblePitch) * 0.65
    + nCrouch * 0.44
    + nSit * (0.24 + breath * 1.5)
    + nCrawl * -0.14
    + nClimb * 0.16;
  p.spineRoll = (rig.leanRoll + rig.stumbleRoll + wobble) * 0.48 + asym * 0.16 * nStand + nSit * Math.sin(elapsed * 0.75 + (z.gaitPhase || 0)) * 0.12 + sWalk * 0.11 * moveBlend;
  p.spineYaw = sWalk * 0.20 * moveBlend * (nStand + nCrouch * 0.5) + rig.twistYaw * 0.65 + nClimb * Math.cos(climbCycle) * 0.16;

  // Head drooping/craning/snapping back in pain
  p.headPitch = nStand * (0.14 + Math.sin(elapsed * 0.95 + (z.gaitPhase || 0)) * 0.07)
    + nSit * (0.34 + Math.sin(elapsed * 1.0 + (z.gaitPhase || 0)) * 0.10)
    + nCrouch * -0.22
    + nCrawl * -1.05
    + nClimb * -0.52
    + (z.painT > 0 ? -0.45 : 0)
    + rig.stumblePitch * 0.45;
  p.headRoll = asym * 0.22 + Math.sin(elapsed * 0.85 + (z.gaitPhase || 0)) * 0.11 + rig.stumbleRoll * 0.4;
  p.headYaw = -p.spineYaw * 0.45 + Math.sin(elapsed * 0.65 + (z.gaitPhase || 0)) * 0.14 * (1 - moveBlend * 0.6);
  p.squash = rig.squash;

  // Legs: heavy dragging shamble with per-zombie limp asymmetry
  const legAmp = (0.34 + runBlend * 0.26) * moveBlend;
  const limpL = 1 + asym * 0.26;
  const limpR = 1 - asym * 0.26;
  const legLWalk = sWalk * legAmp * limpL + (z.painT > 0 ? 0.25 : 0);
  const legRWalk = -sWalk * legAmp * limpR - (z.painT > 0 ? 0.18 : 0);
  const kneeLWalk = Math.max(0.10, -cWalk * (0.38 + runBlend * 0.28) * moveBlend * limpL + 0.18 * moveBlend);
  const kneeRWalk = Math.max(0.10,  cWalk * (0.38 + runBlend * 0.28) * moveBlend * limpR + 0.18 * moveBlend);

  p.legLPitch = nStand * legLWalk
    + nCrouch * (0.90 + legLWalk * 0.45)
    + nSit * 1.42
    + nCrawl * (0.12 + crawlS * 0.28)
    + nClimb * (0.52 + climbS * 0.55)
    + nFall * (0.32 + flailS * 0.45);
  p.legRPitch = nStand * legRWalk
    + nCrouch * (0.90 + legRWalk * 0.45)
    + nSit * 1.36
    + nCrawl * (0.12 - crawlS * 0.28)
    + nClimb * (0.52 - climbS * 0.55)
    + nFall * (0.28 - flailS * 0.45);
  p.legLRoll = 0.05 + nCrouch * 0.12 + nSit * 0.22 + nCrawl * 0.14 + nClimb * 0.16 + stumbleW * 0.16;
  p.legRRoll = 0.05 + nCrouch * 0.12 + nSit * 0.20 + nCrawl * 0.14 + nClimb * 0.16 + stumbleW * 0.16;
  p.legLKnee = nStand * kneeLWalk
    + nCrouch * (1.56 + Math.max(0, -sWalk) * 0.25 * moveBlend)
    + nSit * 1.18
    + nCrawl * (0.25 + Math.max(0, crawlS) * 0.38)
    + nClimb * (0.92 + Math.max(0, climbS) * 0.52)
    + nFall * (0.65 + Math.max(0, flailS) * 0.45);
  p.legRKnee = nStand * kneeRWalk
    + nCrouch * (1.56 + Math.max(0,  sWalk) * 0.25 * moveBlend)
    + nSit * 1.24
    + nCrawl * (0.25 + Math.max(0, -crawlS) * 0.38)
    + nClimb * (0.92 + Math.max(0, -climbS) * 0.52)
    + nFall * (0.65 + Math.max(0, -flailS) * 0.45);

  // Arms: slack zombie dangle when idle, outstretched reaching when chasing,
  // flailing on stumble/fall, reaching overhead on climb, pulling on crawl, resting on sit!
  const armSwing = (0.38 + runBlend * 0.35) * moveBlend;
  const reachPitchL = 1.28 + asym * 0.18 + sWalk * 0.18 * moveBlend;
  const reachPitchR = 1.22 - asym * 0.18 - sWalk * 0.18 * moveBlend;
  const idlePitchL = 0.22 + asym * 0.14 - sWalk * armSwing;
  const idlePitchR = 0.16 - asym * 0.14 + sWalk * armSwing;

  const standArmL = THREE.MathUtils.lerp(idlePitchL, reachPitchL, aggroReach);
  const standArmR = THREE.MathUtils.lerp(idlePitchR, reachPitchR, aggroReach);

  p.armLPitch = nStand * standArmL
    + nCrouch * (0.65 - sWalk * 0.28 * moveBlend)
    + nSit * 0.72
    + nCrawl * (2.48 + crawlS * 0.48)
    + nClimb * (isBaseRow0 ? 1.55 : (1.96 - climbS * 0.36))
    + nFall * (1.85 + flailS * 0.65);
  p.armRPitch = nStand * standArmR
    + nCrouch * (0.58 + sWalk * 0.28 * moveBlend)
    + nSit * 0.68
    + nCrawl * (2.48 - crawlS * 0.48)
    + nClimb * (isBaseRow0 ? 1.55 : (1.96 + climbS * 0.36))
    + nFall * (1.85 - flailS * 0.65);

  p.armLRoll = 0.14 + nCrouch * 0.18 + nSit * 0.18 + nCrawl * 0.32 + nClimb * 0.22 + nFall * 0.78 + stumbleW * 0.62;
  p.armRRoll = 0.14 + nCrouch * 0.18 + nSit * 0.18 + nCrawl * 0.32 + nClimb * 0.22 + nFall * 0.78 + stumbleW * 0.62;

  const standElL = THREE.MathUtils.lerp(0.38 + Math.max(0, -sWalk) * 0.35 * moveBlend, 0.34, aggroReach);
  const standElR = THREE.MathUtils.lerp(0.34 + Math.max(0,  sWalk) * 0.35 * moveBlend, 0.38, aggroReach);
  p.armLElbow = nStand * standElL
    + nCrouch * 0.75
    + nSit * 0.62
    + nCrawl * (0.52 - crawlS * 0.28)
    + nClimb * (0.76 + Math.max(0, climbS) * 0.34)
    + nFall * 0.45;
  p.armRElbow = nStand * standElR
    + nCrouch * 0.75
    + nSit * 0.58
    + nCrawl * (0.52 + crawlS * 0.28)
    + nClimb * (0.76 + Math.max(0, -climbS) * 0.34)
    + nFall * 0.45;

  // Attack twin-arm clawing lunge overlay
  if (atkWind > 0.01) {
    p.armLPitch = THREE.MathUtils.lerp(p.armLPitch, 1.95, atkWind);
    p.armRPitch = THREE.MathUtils.lerp(p.armRPitch, 1.85, atkWind);
    p.armLRoll  = THREE.MathUtils.lerp(p.armLRoll,  0.58, atkWind);
    p.armRRoll  = THREE.MathUtils.lerp(p.armRRoll,  0.58, atkWind);
    p.armLElbow = THREE.MathUtils.lerp(p.armLElbow, 1.05, atkWind);
    p.armRElbow = THREE.MathUtils.lerp(p.armRElbow, 1.05, atkWind);
  } else if (atkStrike > 0.01) {
    p.armLPitch = THREE.MathUtils.lerp(p.armLPitch, 1.48, atkStrike);
    p.armRPitch = THREE.MathUtils.lerp(p.armRPitch, 1.56, atkStrike);
    p.armLRoll  = THREE.MathUtils.lerp(p.armLRoll,  0.08, atkStrike);
    p.armRRoll  = THREE.MathUtils.lerp(p.armRRoll,  0.08, atkStrike);
    p.armLElbow = THREE.MathUtils.lerp(p.armLElbow, 0.16, atkStrike);
    p.armRElbow = THREE.MathUtils.lerp(p.armRElbow, 0.14, atkStrike);
  }

  // Record dominant active pose label for debugging / inspection
  if (nClimb > 0.45) rig.pose = 'climb';
  else if (nFall > 0.45) rig.pose = 'fall';
  else if (rig.stumbleT > 0.05 || z.painT > 0) rig.pose = 'stumble';
  else if (z.attackTimer > 0) rig.pose = 'attack';
  else if (nCrawl > 0.45) rig.pose = 'crawl';
  else if (nSit > 0.45) rig.pose = 'sit';
  else if (nCrouch > 0.45) rig.pose = 'crouch';
  else if (moveSpd > 2.0) rig.pose = 'run';
  else if (moveSpd > 0.25) rig.pose = 'walk';
  else rig.pose = 'stand';

  return solveHumanoidLOD(outSkel, lod, z.x, z.y || 0, z.z, yaw, sc, bw, p);
}

function initZombieRagdoll(z, dirX = 0, dirZ = 0, knock = 3.6) {
  const sc = z.scale || 1.04;
  const bw = z.buildW || 1.0;
  // Evaluate the zombie's exact live skeleton so the ragdoll spawns with ZERO pop!
  solveZombieLiveSkeleton(z, 0, _zSkel);

  const dLen = Math.hypot(dirX, dirZ);
  const nx = dLen > 0.01 ? dirX / dLen : -Math.sin(z.face || 0);
  const nz = dLen > 0.01 ? dirZ / dLen : -Math.cos(z.face || 0);
  const sideSign = rand() < 0.5 ? 1 : -1;
  const tx = -nz * sideSign, tz = nx * sideSign;
  const kImp = Math.max(1.8, knock || 3.6);
  const bVx = (z.vx || 0) * 0.7 + (z.kvx || 0) * 0.42;
  const bVz = (z.vz || 0) * 0.7 + (z.kvz || 0) * 0.42;
  const bVy = z.fallVy || 0;

  // 7 articulated ragdoll nodes: pelvis, chest, head, handL, handR, footL, footR
  const nodes = [
    makeRagNode(_zSkel.pelvis, bVx + nx * kImp * 0.55 + tx * 0.4, Math.max(bVy, 0.7 + kImp * 0.14), bVz + nz * kImp * 0.55 + tz * 0.4, 0.15 * sc, 0.75),
    makeRagNode(_zSkel.chest,  bVx + nx * kImp * 0.80 - tx * 0.3, Math.max(bVy, 1.0 + kImp * 0.18), bVz + nz * kImp * 0.80 - tz * 0.3, 0.16 * sc, 0.70),
    makeRagNode(_zSkel.head,   bVx + nx * kImp * 1.05 - tx * 0.7, Math.max(bVy, 1.4 + kImp * 0.24), bVz + nz * kImp * 1.05 - tz * 0.7, 0.15 * sc, 1.00),
    makeRagNode(_zSkel.handL,  bVx + nx * kImp * 0.85 + tx * 1.2, Math.max(bVy, 1.2 + kImp * 0.20), bVz + nz * kImp * 0.85 + tz * 1.2, 0.08 * sc, 1.35),
    makeRagNode(_zSkel.handR,  bVx + nx * kImp * 0.85 - tx * 1.2, Math.max(bVy, 1.1 + kImp * 0.18), bVz + nz * kImp * 0.85 - tz * 1.2, 0.08 * sc, 1.35),
    makeRagNode(_zSkel.footL,  bVx + nx * kImp * 0.35 + tx * 0.6, Math.max(bVy, 0.4 + kImp * 0.08), bVz + nz * kImp * 0.35 + tz * 0.6, 0.09 * sc, 1.15),
    makeRagNode(_zSkel.footR,  bVx + nx * kImp * 0.35 - tx * 0.6, Math.max(bVy, 0.3 + kImp * 0.08), bVz + nz * kImp * 0.35 - tz * 0.6, 0.09 * sc, 1.15),
  ];

  // Anatomical constraints: [nodeA, nodeB, minDist, maxDist]
  const links = [
    [0, 1, 0.30 * sc, 0.36 * sc], // pelvis <-> chest
    [1, 2, 0.30 * sc, 0.38 * sc], // chest  <-> head
    [0, 2, 0.52 * sc, 0.78 * sc], // pelvis <-> head (anti-fold spine brace)
    [1, 3, 0.26 * sc, 0.60 * sc], // chest  <-> handL
    [1, 4, 0.26 * sc, 0.60 * sc], // chest  <-> handR
    [0, 5, 0.36 * sc, 0.84 * sc], // pelvis <-> footL
    [0, 6, 0.36 * sc, 0.84 * sc], // pelvis <-> footR
    [5, 6, 0.20 * sc, 1.25 * sc], // footL  <-> footR (anti-tangle)
    [3, 4, 0.26 * sc, 1.35 * sc], // handL  <-> handR (anti-tangle)
  ];

  z._ragdoll = {
    nodes, links, sc, bw,
    yawHint: z.face || 0,
    age: 0, sleepT: 0, asleep: false,
  };
  if (z._rig) z._rig.pose = 'ragdoll';
}

function stepZombieRagdoll(z, dt) {
  const rg = z._ragdoll;
  if (!rg || rg.asleep) return;
  const stepDt = Math.min(0.036, dt);
  rg.age += stepDt;
  const nodes = rg.nodes;
  const G = 18.5;

  // 1) Gravity & horizontal move (wall collision on torso/pelvis/head)
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    n.vy = Math.max(-20, n.vy - G * stepDt);
    const dx = n.vx * stepDt, dz = n.vz * stepDt;
    if (i <= 2) {
      const h = { x: n.x, z: n.z };
      collideMove(h, n.r, dx, 0, Math.max(0, n.y - n.r), 0.24);
      collideMove(h, n.r, 0, dz, Math.max(0, n.y - n.r), 0.24);
      if (Math.abs(h.x - (n.x + dx)) > 0.002) n.vx *= -0.32;
      if (Math.abs(h.z - (n.z + dz)) > 0.002) n.vz *= -0.32;
      n.x = h.x; n.z = h.z;
    } else {
      n.x += dx; n.z += dz;
    }
    n.y += n.vy * stepDt;
  }

  // 2) Distance constraints (2 PBD iterations)
  const links = rg.links;
  for (let it = 0; it < 2; it++) {
    for (let li = 0; li < links.length; li++) {
      const [ia, ib, minD, maxD] = links[li];
      const a = nodes[ia], b = nodes[ib];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.hypot(dx, dy, dz) || 0.001;
      let err = 0;
      if (d > maxD) err = d - maxD;
      else if (d < minD) err = d - minD;
      if (err === 0) continue;
      const wSum = a.invM + b.invM;
      const wa = a.invM / wSum, wb = b.invM / wSum;
      const nx = dx / d, ny = dy / d, nz = dz / d;
      a.x += nx * err * wa; a.y += ny * err * wa; a.z += nz * err * wa;
      b.x -= nx * err * wb; b.y -= ny * err * wb; b.z -= nz * err * wb;
      const relV = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
      const corr = relV * 0.45;
      a.vx += nx * corr * wa; a.vy += ny * corr * wa; a.vz += nz * corr * wa;
      b.vx -= nx * corr * wb; b.vy -= ny * corr * wb; b.vz -= nz * corr * wb;
    }
  }

  // 3) Ground / roof contact + bounce + friction
  let allSlow = true;
  let coreGrounded = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const gy = groundHeightAt(n.x, n.z, n.y + 0.35);
    const floorY = (Number.isFinite(gy) ? gy : 0) + n.r * 0.85;
    if (n.y <= floorY) {
      n.y = floorY;
      if (n.vy < -1.2) {
        n.vy = -n.vy * 0.24;
        n.vx *= 0.72; n.vz *= 0.72;
      } else {
        n.vy = 0;
        if (i <= 2) coreGrounded++;
        const fr = Math.exp(-7.8 * stepDt);
        n.vx *= fr; n.vz *= fr;
      }
    } else {
      const airDamp = Math.exp(-0.7 * stepDt);
      n.vx *= airDamp; n.vz *= airDamp;
    }
    if (Math.hypot(n.vx, n.vy, n.vz) > 0.09) allSlow = false;
  }

  // Keep zombie anchor synced with ragdoll pelvis for culling & minimap.
  const pel = nodes[0];
  z.x = pel.x; z.z = pel.z;
  z.y = Math.max(0, pel.y - pel.r * 0.85);

  // Auto-sleep once settled so corpses cost 0 CPU.
  if (coreGrounded >= 2 && allSlow) {
    rg.sleepT += stepDt;
    if (rg.sleepT > 0.32) {
      rg.asleep = true;
      for (const n of nodes) { n.vx = n.vy = n.vz = 0; }
    }
  } else {
    rg.sleepT = 0;
  }
  if (rg.age > 3.6) {
    rg.asleep = true;
    for (const n of nodes) { n.vx = n.vy = n.vz = 0; }
  }
}

// Reconstructs a full 11-part articulated skeleton from the 7 ragdoll nodes
// using analytic 2-bone IK for naturally bent elbows and knees.
function ragdollToSkeleton(rg, out) {
  const [nPel, nCh, nHd, nHL, nHR, nFL, nFR] = rg.nodes;
  const sc = rg.sc, bw = rg.bw;
  out.scale = sc;
  out.buildW = bw;
  out.pelvis.set(nPel.x, nPel.y, nPel.z);
  out.chest.set(nCh.x, nCh.y, nCh.z);
  out.head.set(nHd.x, nHd.y, nHd.z);
  out.handL.set(nHL.x, nHL.y, nHL.z);
  out.handR.set(nHR.x, nHR.y, nHR.z);
  out.footL.set(nFL.x, nFL.y, nFL.z);
  out.footR.set(nFR.x, nFR.y, nFR.z);

  _ragSpineDir.subVectors(out.chest, out.pelvis);
  if (_ragSpineDir.lengthSq() < 1e-5) _ragSpineDir.set(0, 1, 0);
  else _ragSpineDir.normalize();

  // Derive consistent lateral (left) and forward axes for shoulders/hips & bend poles
  _ragRight.subVectors(out.handL, out.handR);
  _ragRight.addScaledVector(_ragSpineDir, -_ragRight.dot(_ragSpineDir));
  if (_ragRight.lengthSq() < 1e-4) {
    _ragRight.set(Math.cos(rg.yawHint), 0, -Math.sin(rg.yawHint));
    _ragRight.addScaledVector(_ragSpineDir, -_ragRight.dot(_ragSpineDir));
  }
  if (_ragRight.lengthSq() < 1e-4) _ragRight.set(1, 0, 0);
  else _ragRight.normalize(); // points toward Left (+X local)
  _ragFwd.crossVectors(_ragSpineDir, _ragRight).normalize();

  orientFromDir(_ragSpineDir, out.spineQ);
  out.pelvisQ.copy(out.spineQ);
  _ragHeadDir.subVectors(out.head, out.chest);
  if (_ragHeadDir.lengthSq() < 1e-5) _ragHeadDir.copy(_ragSpineDir);
  orientFromDir(_ragHeadDir, out.headQ);

  out.spineBase.copy(out.pelvis).addScaledVector(_ragSpineDir, 0.08 * sc);
  out.neck.copy(out.chest).addScaledVector(_ragSpineDir, 0.18 * sc);

  const shOff = RIG_DIMS.shoulderX * bw * sc;
  out.shL.copy(out.chest).addScaledVector(_ragSpineDir, 0.11 * sc).addScaledVector(_ragRight, shOff);
  out.shR.copy(out.chest).addScaledVector(_ragSpineDir, 0.11 * sc).addScaledVector(_ragRight, -shOff);

  const hipOff = RIG_DIMS.hipX * bw * sc;
  out.hipL.copy(out.pelvis).addScaledVector(_ragRight, hipOff);
  out.hipR.copy(out.pelvis).addScaledVector(_ragRight, -hipOff);

  // Elbows bend outward + slightly upward/backward; knees bend outward + slightly upward/forward
  _ragPole.copy(_ragRight).multiplyScalar(0.6).addScaledVector(_ragUp, 0.5).addScaledVector(_ragFwd, -0.4).normalize();
  solveTwoBoneMid(out.shL, out.handL, RIG_DIMS.upperArm * sc, RIG_DIMS.foreArm * sc, _ragPole, out.elL);
  _ragPole.copy(_ragRight).multiplyScalar(-0.6).addScaledVector(_ragUp, 0.5).addScaledVector(_ragFwd, -0.4).normalize();
  solveTwoBoneMid(out.shR, out.handR, RIG_DIMS.upperArm * sc, RIG_DIMS.foreArm * sc, _ragPole, out.elR);

  _ragPole.copy(_ragRight).multiplyScalar(0.45).addScaledVector(_ragUp, 0.65).addScaledVector(_ragFwd, 0.55).normalize();
  solveTwoBoneMid(out.hipL, out.footL, RIG_DIMS.thigh * sc, RIG_DIMS.shin * sc, _ragPole, out.kneeL);
  _ragPole.copy(_ragRight).multiplyScalar(-0.45).addScaledVector(_ragUp, 0.65).addScaledVector(_ragFwd, 0.55).normalize();
  solveTwoBoneMid(out.hipR, out.footR, RIG_DIMS.thigh * sc, RIG_DIMS.shin * sc, _ragPole, out.kneeR);

  return out;
}

function pushZombie3DInstance(z, distSq = 0, dt = 0.016, lod = 0) {
  const flashMix = z.flashT > 0 ? Math.min(1, z.flashT / 0.14) : 0;
  let cols = z.colorPalette;
  if (flashMix > 0) {
    _zFlashCols.torso.copy(cols.torso).lerp(zombieFlashColor, flashMix * 0.82);
    _zFlashCols.head.copy(cols.head).lerp(zombieFlashColor, flashMix * 0.88);
    _zFlashCols.arms.copy(cols.arms).lerp(zombieFlashColor, flashMix * 0.82);
    _zFlashCols.legs.copy(cols.legs).lerp(zombieFlashColor, flashMix * 0.72);
    cols = _zFlashCols;
  }

  if (z.dead) {
    if (!z._ragdoll) initZombieRagdoll(z, z._lastHitX || 0, z._lastHitZ || 0, z._lastHitKnock || 2.5);
    ragdollToSkeleton(z._ragdoll, _zSkel);
    zombie3D.pushHumanoid(_zSkel, cols, distSq, lod);
    return;
  }

  solveZombieLiveSkeleton(z, dt, _zSkel, lod);
  zombie3D.pushHumanoid(_zSkel, cols, distSq, lod);
}

function syncZombieBatches(dt = 0.016) {
  if (!zombie3D) return;
  camera.updateMatrixWorld();
  const cam = camera.position;
  _zProjScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _zFrustum.setFromProjectionMatrix(_zProjScreen);
  const cullR2 = ((scene.fog?.far ?? 120) + 4) ** 2;
  // Dynamically tighten LOD distances when huge crowds pack directly in front of
  // the camera (e.g. 500+ zombies under a tightrope) so the closest zombies stay
  // full 11-part articulated while laptop FPS stays locked near 60.
  const baseD0 = touchUI ? 18 : 25;
  const baseD1 = touchUI ? 42 : 58;
  const crowdScale = lastRendered3D > 130 ? Math.max(0.34, Math.sqrt(120 / lastRendered3D)) : 1.0;
  zombie3D.setLodDistances(baseD0 * crowdScale, baseD1 * crowdScale);
  zombie3D.beginFrame(zombies.length);
  let count3D = 0;
  for (const z of zombies) {
    const ry = z.y || 0;
    const dx = z.x - cam.x, dz = z.z - cam.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > cullR2) continue;
    _zSphere.center.set(z.x, ry + 0.95, z.z);
    if (!_zFrustum.intersectsSphere(_zSphere)) continue;
    const lod = zombie3D.chooseLod(d2);
    pushZombie3DInstance(z, d2, dt, lod);
    count3D++;
  }
  zombie3D.endFrame();
  lastRendered3D = count3D;
}

const FLOW_CELL = 1.0;
let flowGrid = null;
let flowHeapI = null, flowHeapC = null;
const flowFieldCache = new Map();
const FLOW_FIELD_CACHE_MAX = 24;
const FLOW_COMPUTE_BUDGET_PER_FRAME = 3;
const FLOW_TIME_BUDGET_MS = 2.4; // hard per-frame ms cap for Dijkstra refreshes
let flowComputesLeft = FLOW_COMPUTE_BUDGET_PER_FRAME;
let flowBudgetEnd = 0;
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
    // Keep 'base' pyramid zombies in the spatial hash so free ground zombies flow
    // cleanly around the solid mound base instead of running straight through it!
    if (z.dead || z.ladderRole === 'climb' || z.bridgeRole || z.hop || z.ropeCrawl || z.poleClimb) continue;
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

function pointFree(x, z, r = 0.4, feetY = 0) {
  const pad = r + 0.5;
  const cols = world.queryColliders ? world.queryColliders(x - pad, z - pad, x + pad, z + pad, _gColQ) : colliders;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.navFloor || c.navCeil) continue;
    const cmin = c.minY ?? 0;
    const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
    if (feetY + 1.62 <= cmin + 0.02) continue;
    if (ctop <= feetY + 0.45) continue;
    if (pointInCollider(c, x, z, r)) return false;
  }
  const cirs = world.queryCircles ? world.queryCircles(x - pad, z - pad, x + pad, z + pad, _gCirQ) : circles;
  for (let i = 0; i < cirs.length; i++) {
    const c = cirs[i];
    if (Number.isFinite(c.topY) && c.topY <= feetY + 0.45) continue;
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz < (r + c.r) ** 2) return false;
  }
  return true;
}

// Coarse 8x8 sector density grid: lets freshly dispersed zombies & packs
// migrate back into the quiet districts that passing hordes emptied, creating
// a natural tidal cycle (clean wake right after a horde, gradual re-scatter).
const DENSITY_N = 8;
const DENSITY_CELLS = DENSITY_N * DENSITY_N;
const densityCounts = new Uint16Array(DENSITY_CELLS);
const densityAnchors = Array.from({ length: DENSITY_CELLS }, () => []);
let densityBuilt = false;
let densityTimer = 0;

function ensureDensityAnchors() {
  if (densityBuilt) return;
  densityBuilt = true;
  const minX = bounds.minX + 3.0, maxX = bounds.maxX - 3.0;
  const minZ = bounds.minZ + 3.0, maxZ = bounds.maxZ - 3.0;
  const cellW = Math.max(1, (maxX - minX) / DENSITY_N);
  const cellD = Math.max(1, (maxZ - minZ) / DENSITY_N);
  for (let cz = 0; cz < DENSITY_N; cz++) {
    for (let cx = 0; cx < DENSITY_N; cx++) {
      const list = densityAnchors[cz * DENSITY_N + cx];
      const bx = minX + cx * cellW, bz = minZ + cz * cellD;
      // Probe a 3x3 sub-grid inside the sector and keep up to 4 verified walkable spots.
      for (let sz = 0; sz < 3 && list.length < 4; sz++) {
        for (let sx = 0; sx < 3 && list.length < 4; sx++) {
          const px = bx + (sx + 0.5) * (cellW / 3);
          const pz = bz + (sz + 0.5) * (cellD / 3);
          if (pointFree(px, pz, ZOMBIE_COLLIDE_R + 0.15, 0)) list.push({ x: px, z: pz });
        }
      }
    }
  }
}

function updateDensityGrid(dt, force = false) {
  ensureDensityAnchors();
  densityTimer -= dt;
  if (!force && densityTimer > 0) return;
  densityTimer = 2.0;
  densityCounts.fill(0);
  const minX = bounds.minX + 3.0, maxX = bounds.maxX - 3.0;
  const minZ = bounds.minZ + 3.0, maxZ = bounds.maxZ - 3.0;
  const invW = DENSITY_N / Math.max(1, maxX - minX);
  const invD = DENSITY_N / Math.max(1, maxZ - minZ);
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (z.dead) continue;
    let cx = Math.floor((z.x - minX) * invW);
    let cz = Math.floor((z.z - minZ) * invD);
    if (cx < 0) cx = 0; else if (cx >= DENSITY_N) cx = DENSITY_N - 1;
    if (cz < 0) cz = 0; else if (cz >= DENSITY_N) cz = DENSITY_N - 1;
    densityCounts[cz * DENSITY_N + cx]++;
  }
  if (debugGrid && debugGridTiles) updateDebugGridColors();
}

const _gridColEmpty = new THREE.Color(0x28c8ff);
const _gridColLow = new THREE.Color(0x52c878);
const _gridColMed = new THREE.Color(0xf5aa32);
const _gridColHot = new THREE.Color(0xff3e34);
const _gridColTmp = new THREE.Color();
function updateDebugGridColors() {
  if (!debugGridTiles) return;
  let total = 0;
  for (let i = 0; i < DENSITY_CELLS; i++) total += densityCounts[i];
  const avg = Math.max(1.5, total / DENSITY_CELLS);
  for (let i = 0; i < DENSITY_CELLS; i++) {
    const c = densityCounts[i];
    if (c === 0) _gridColTmp.copy(_gridColEmpty);
    else if (c <= avg) _gridColTmp.copy(_gridColEmpty).lerp(_gridColLow, c / avg);
    else if (c <= avg * 2.2) _gridColTmp.copy(_gridColLow).lerp(_gridColMed, (c - avg) / (avg * 1.2));
    else _gridColTmp.copy(_gridColMed).lerp(_gridColHot, Math.min(1, (c - avg * 2.2) / (avg * 1.8)));
    debugGridTiles.setColorAt(i, _gridColTmp);
  }
  if (debugGridTiles.instanceColor) debugGridTiles.instanceColor.needsUpdate = true;
}

// Pick a walkable point in one of the sparsest sectors within [minDist, maxDist].
function pickSparseWorldPoint(fromX, fromZ, opts = {}) {
  ensureDensityAnchors();
  const minD = opts.minDist ?? 26;
  const maxD = opts.maxDist ?? 115;
  const minD2 = minD * minD, maxD2 = maxD * maxD;
  const avoidPlayer = !!opts.avoidPlayer;
  const cands = [];
  for (let ci = 0; ci < DENSITY_CELLS; ci++) {
    const anchors = densityAnchors[ci];
    if (!anchors.length) continue;
    const a = anchors[(rand() * anchors.length) | 0];
    const dx = a.x - fromX, dz = a.z - fromZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < minD2 || d2 > maxD2) continue;
    if (avoidPlayer) {
      const pdx = a.x - player.pos.x, pdz = a.z - player.pos.z;
      if (pdx * pdx + pdz * pdz < 18 * 18) continue;
    }
    cands.push({ a, count: densityCounts[ci] });
  }
  if (!cands.length) {
    const ang = rand() * Math.PI * 2;
    const r = Math.min(maxD, Math.max(14, minD)) + rand() * 14;
    return clampToMap(fromX + Math.cos(ang) * r, fromZ + Math.sin(ang) * r, 2.5);
  }
  cands.sort((u, v) => u.count - v.count);
  const pool = Math.min(cands.length, Math.max(5, Math.ceil(cands.length * 0.25)));
  const pick = cands[(rand() * pool) | 0].a;
  const jx = pick.x + (rand() - 0.5) * 6.0;
  const jz = pick.z + (rand() - 0.5) * 6.0;
  const cl = clampToMap(jx, jz, 2.2);
  return pointFree(cl.x, cl.z, ZOMBIE_COLLIDE_R + 0.1, 0) ? cl : { x: pick.x, z: pick.z };
}

function startZombieMigration(z, opts = {}) {
  const cd = opts.recruitCd ?? (LONER_RECRUIT_COOLDOWN * (0.75 + rand() * 0.5));
  z.recruitCooldown = Math.max(z.recruitCooldown || 0, cd);
  z.formCooldown = Math.max(z.formCooldown || 0, cd);
  const pt = pickSparseWorldPoint(z.x, z.z, {
    minDist: opts.minDist ?? 28,
    maxDist: opts.maxDist ?? 110,
    avoidPlayer: !!opts.avoidPlayer,
  });
  z.migrateX = pt.x;
  z.migrateZ = pt.z;
  z.migrateT = opts.duration ?? (26.0 + rand() * 24.0);
  z.migrateDetourT = 0;
  z.migrateDetourSign = rand() < 0.5 ? 1 : -1;
  z.loiterT = 0;
}

function createZombie(x, z, hpVal = 100, pack = null) {
  const id = zombieSeq++;
  const palette = makeZombieColors(id);
  const gy = groundHeightAt(x, z, 1000);
  const startY = Number.isFinite(gy) ? gy : 0;
  const face = rand() * Math.PI * 2;
  const scale = 0.96 + rand() * 0.20;
  const buildW = 0.92 + rand() * 0.18;
  const isCrawler = rand() < 0.06;
  const zb = {
    id, sprite: null, variant: id & 3,
    colorFamily: palette.family, colorPalette: palette,
    colorBody: palette.body, colorHead: palette.head,
    scale, buildW, isCrawler,
    armAsym: (rand() - 0.5) * 1.4,
    sitPref: rand() < 0.62,
    crouchPref: rand() < 0.35,
    gaitPhase: rand() * Math.PI * 2,
    lurchTimer: 1.8 + rand() * 4.6,
    x, z, y: startY, homeX: x, homeZ: z,
    vx: 0, vz: 0, kvx: 0, kvz: 0,
    hp: hpVal, maxHp: hpVal,
    face,
    lookTarget: rand() * Math.PI * 2, lookT: 1 + rand() * 3.5,
    state: 'idle', stateT: 0, interest: 0, alertT: 0, loseT: 0,
    senseTimer: rand() * 0.16, sawPlayer: false, nearestDist: Infinity, nearestY: startY,
    lastSeenX: x, lastSeenY: startY, lastSeenZ: z,
    lastVelX: 0, lastVelZ: 0, searchAng: rand() * Math.PI * 2,
    searchT: 0, searchGoalX: x, searchGoalY: startY, searchGoalZ: z,
    _flow: null, _3dClip: 'idle',
    _rig: {
      crouchW: 0, crawlW: isCrawler ? 1 : 0, sitW: 0, climbW: 0, fallW: 0,
      leanPitch: 0, leanRoll: 0, twistYaw: 0, squash: 0,
      stumblePitch: 0, stumbleRoll: 0, stumbleT: 0,
      landSquash: 0, wasAirborne: false,
      prevYaw: face,
      bx: x, by: startY + 0.44 * scale, bz: z,
      hx: x, hy: startY + 1.20 * scale, hz: z,
      pose: isCrawler ? 'crawl' : 'stand',
    },
    _ragdoll: null, _lastHitX: 0, _lastHitZ: 0, _lastHitKnock: 0,
    shedPackId: 0,
    shedCooldown: 0,
    formCooldown: 0,
    recruitCooldown: 0,
    migrateX: NaN, migrateZ: NaN, migrateT: 0,
    migrateDetourT: 0, migrateDetourSign: 1,
    steerX: 0, steerZ: 0, curSpeed: 0,
    aggressiveSpeed: 1.78 + rand() * 0.48,
    intriguedSpeed: 0.92 + rand() * 0.30,
    accelRate: 1.35 + rand() * 0.70,
    commotionX: NaN, commotionZ: NaN, commotionY: startY, commotionT: 0, commotionPull: 0,
    animT: rand() * 10,
    // Per-zombie steering personality: herd slot around a shared goal, weave
    // phase, and response rate keep pack members from moving in lockstep.
    slotA: rand() * Math.PI * 2, slotR: 0.55 + rand() * 1.15,
    weavePhase: rand() * Math.PI * 2, steerRate: 1.85 + rand() * 0.85,
    wanderT: 2.5 + rand() * 5.0, loiterT: rand() < 0.6 ? (3.0 + rand() * 8.0) : 0, wanderX: 0, wanderZ: 0,
    renderY: startY, renderFlash: false,
    attackTimer: 0, attackCd: 0.7 + rand() * 1.0, attackHitDone: true,
    painT: 0, flashT: 0, groanT: 2 + rand() * 6,
    dead: false, deathT: 0,
    // Ant-ladder roles: 'base' (stacked against the wall) or 'climb' (crawling
    // over the stack onto the roof).
    ladderRole: null, ladderSlot: -1, ladderH: null, ladderT: 0, ladderDur: 1.2,
    ladderSX: 0, ladderSY: 0, ladderSZ: 0, ladderPhase: rand() * Math.PI * 2,
    // Living rooftop ant-bridge roles: 'span' (suspended body chain across gap)
    // or 'cross' (scrambling over the backs from roof to roof).
    bridgeRole: null, bridgeSlot: -1, bridgeH: null, bridgeT: 0, bridgeDur: 1.2,
    bridgeSX: 0, bridgeSY: 0, bridgeSZ: 0, bridgePhase: rand() * Math.PI * 2,
    bridgeCd: 0,
    hop: null, hopCd: 0,
    ropeCrawl: null, ropeCd: 0,
    poleClimb: null, poleCd: 0,
    climbCd: 0, fallVy: 0,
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
    vx: 0, vz: 0, avgSpeed: 0, commotion: 0, commotionCheckT: rand() * 0.4,
    state: 'idle', stateT: 0, interest: 0, alertT: 0, loseT: 0,
    sawPlayer: false, nearestDist: Infinity, nearestY: 0, senseTimer: rand() * 0.12,
    lastSeenX: player.pos.x, lastSeenY: player.pos.y, lastSeenZ: player.pos.z,
    lastVelX: 0, lastVelZ: 0, searchAng: rand() * Math.PI * 2,
    // Independent packs share one roam goal, never one rigid vector.
    roamGoalX: player.pos.x, roamGoalY: 0, roamGoalZ: player.pos.z,
    roamTarget: null, roamKind: 'point', roamT: rand() * 1.4, commotionPull: 0,
    aimX: NaN, aimZ: NaN,
    searchGoalX: player.pos.x, searchGoalY: 0, searchGoalZ: player.pos.z, searchT: 0,
    quietT: 0, shedT: 0, hordeCooldown: 0, hordePressure: 0,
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
    vx: 0, vz: 0, avgSpeed: 0, commotion: 0,
    sawPlayer: false,
    nearestDist: Infinity,
    nearestY: 0,
    alertT: 0,
    loseT: 0,
    lastSeenX: player.pos.x, lastSeenY: player.pos.y, lastSeenZ: player.pos.z,
    lastVelX: 0, lastVelZ: 0, searchAng: rand() * Math.PI * 2,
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
    ladders: [],
    ladder: null,
    bridges: [],
    bridgeCheckT: 0,
    ladderCheckT: 0,
    ladderSpawnCd: 0,
    ladderAssignT: 0,
    idealTransferRate: LADDER_IDEAL_FLOW_BASE,
    totalTransferRate: 0,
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
  roofBasis(pr);
  const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
  const dx = x - pr.x, dz = z - pr.z;
  const lx = dx * pr._roofC - dz * pr._roofS;
  const lz = dx * pr._roofS + dz * pr._roofC;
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

// Verify straight ground-level clearance between two points (no wall/house between them).
function groundPathClear(x1, z1, x2, z2, y = 0) {
  const d = Math.hypot(x2 - x1, z2 - z1);
  if (d < 0.35) return true;
  const steps = Math.min(5, Math.max(2, Math.ceil(d / 0.8)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (!pointFree(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, 0.30, y)) return false;
  }
  return true;
}

// Choose the most convenient wall side for an ant-pyramid: close to the
// horde, with a clear foot wide enough for the pile's bottom row and a
// landing spot just inside the eave. When existingLadders are provided, avoids
// overlapping them and strongly prefers an unoccupied flanking wall face
// (especially away from any stalled pyramid).
function pickLadderSpot(pr, hx, hz, existingLadders = null) {
  const hw = pr.w / 2, hd = pr.d / 2;
  const off = ZOMBIE_COLLIDE_R + 0.12; // pyramid foot clear of the wall face
  const inset = 0.95;                  // roof landing spot inside the wall
  const reserve = LADDER_PYRAMID_RESERVE;
  const loc = roofLocalPoint(pr, hx, hz);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ry = pr.ry || 0, cr = Math.cos(ry), sr = Math.sin(ry);
  const activeExisting = existingLadders ? existingLadders.filter((l) => l && !l.collapsing) : [];
  const usedSides = new Set(activeExisting.map((l) => l.sideKey).filter(Boolean));
  // Distance available along each wall face after keeping the pyramid's
  // bottom row inside the wall's ends.
  const xRange = Math.max(0, hw - reserve); // along local X for +/-Z eave walls
  const zRange = Math.max(0, hd - reserve); // along local Z for +/-X gable walls
  const xSamples = [clamp(loc.lx, -xRange, xRange), 0, xRange * 0.65, -xRange * 0.65];
  const zSamples = [clamp(loc.lz, -zRange, zRange), 0, zRange * 0.65, -zRange * 0.65];
  if (xRange > 4.5) xSamples.push(xRange, -xRange, xRange * 0.33, -xRange * 0.33);
  if (zRange > 4.5) zSamples.push(zRange, -zRange, zRange * 0.33, -zRange * 0.33);
  const defs = [];
  for (const s of [1, -1]) for (const lx of xSamples) defs.push({ sideZ: true, sign: s, lx, lz: s * (hd + off), sideKey: s > 0 ? 'Z+' : 'Z-' });
  for (const s of [1, -1]) for (const lz of zSamples) defs.push({ sideZ: false, sign: s, lx: s * (hw + off), lz, sideKey: s > 0 ? 'X+' : 'X-' });
  let best = null, bestScore = Infinity;
  for (const d of defs) {
    const a = roofWorldPoint(pr, d.lx, d.lz);
    const g = groundHeightAt(a.x, a.z, 1.1);
    const baseY = Number.isFinite(g) ? g : 0;
    if (!pointFree(a.x, a.z, ZOMBIE_COLLIDE_R * 0.9, baseY)) continue; // blocked by another prop/building
    // Reject spots that would physically overlap an existing pyramid on this building.
    let overlaps = false;
    let stallFarBonus = 0;
    for (const ex of activeExisting) {
      const sameSide = ex.sideKey === d.sideKey;
      const minSep = sameSide
        ? Math.max(5.0, (ex.moundHalfW || 2.1) * 2 + 1.0)
        : 2.0;
      const sep = Math.hypot(a.x - ex.anchorX, a.z - ex.anchorZ);
      if (sep < minSep) { overlaps = true; break; }
      if (ex.stalled) stallFarBonus += Math.min(6.0, sep * 0.45);
    }
    if (overlaps) continue;
    // Wall-normal inward direction (not the diagonal toward the building centre)
    // so the pyramid tiers lean squarely into the wall.
    const inwardX = d.sideZ ? -d.sign * sr : -d.sign * cr;
    const inwardZ = d.sideZ ? -d.sign * cr : d.sign * sr;
    const tanX = -inwardZ, tanZ = inwardX;
    // Require clear outward space (~1.7 m free in front of wall) so pyramids NEVER
    // form squeezed inside narrow alleys clipping into opposing homes!
    if (!pointFree(a.x - inwardX * 0.85, a.z - inwardZ * 0.85, 0.42, baseY)) continue;
    if (!pointFree(a.x - inwardX * 1.65, a.z - inwardZ * 1.65, 0.42, baseY)) continue;
    const leftFree = pointFree(a.x + tanX * 1.0 - inwardX * 0.65, a.z + tanZ * 1.0 - inwardZ * 0.65, 0.36, baseY);
    const rightFree = pointFree(a.x - tanX * 1.0 - inwardX * 0.65, a.z - tanZ * 1.0 - inwardZ * 0.65, 0.36, baseY);
    if (!leftFree && !rightFree) continue;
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
    const dist = Math.hypot(a.x - hx, a.z - hz);
    const freshSideBonus = (activeExisting.length > 0 && !usedSides.has(d.sideKey)) ? -14.0 : 0;
    const score = dist + (d.sideZ ? 0 : 2.25) + Math.max(0, landY - baseY - pr.wallH) * 0.4 + freshSideBonus - stallFarBonus;
    if (score < bestScore) {
      bestScore = score;
      best = {
        anchorX: a.x, anchorZ: a.z, baseY,
        landX: land.x, landZ: land.z, landY,
        inwardX, inwardZ, eaveSide: d.sideZ, sideKey: d.sideKey,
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

function releaseLadderRole(z, dropToGround = false, tumbleOut = false) {
  const wasBase = z.ladderRole === 'base';
  const ly = z.ladderH;
  if (wasBase && ly && z.ladderSlot >= 0 && ly.baseSlots[z.ladderSlot]?.zombie === z) {
    ly.baseSlots[z.ladderSlot] = null;
  }
  z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
  z.climbCd = Math.max(z.climbCd || 0, 1.1);
  if (wasBase && !z.dead && ly) {
    if (tumbleOut) {
      // Spill outward away from the wall and let gravity drop them smoothly.
      const out = 1.4 + rand() * 1.4;
      z.kvx -= ly.inwardX * out;
      z.kvz -= ly.inwardZ * out;
      z.fallVy = Math.min(z.fallVy || 0, -0.8);
    } else if (dropToGround) {
      const g = groundHeightAt(z.x, z.z, ly.baseY + 0.55);
      if (Number.isFinite(g)) z.y = g;
      z.fallVy = 0;
    }
  }
}

function clearHordeLadder(h, instant = false) {
  clearHordeBridges(h, instant);
  const list = h && h.ladders && h.ladders.length ? h.ladders : (h && h.ladder ? [h.ladder] : []);
  if (!list.length) return;
  const set = new Set(list);
  for (const z of zombies) {
    if (!z || !set.has(z.ladderH)) continue;
    releaseLadderRole(z, instant, !instant);
  }
  for (const pk of h.packs) pk._targetLadder = null;
  h.ladders = [];
  h.ladder = null;
  h.totalTransferRate = 0;
  h.ladderCheckT = 0.45;
  h.ladderSpawnCd = 0;
}

function computeIdealTransferRate(groundAlive) {
  return Math.min(
    LADDER_IDEAL_FLOW_MAX,
    LADDER_IDEAL_FLOW_BASE + Math.max(0, groundAlive - 120) * 0.0022,
  );
}

function pickNearestActiveLadder(h, x, z) {
  const list = h.ladders;
  if (!list || !list.length) return null;
  let best = null, bestD2 = Infinity;
  for (const ly of list) {
    if (!ly || ly.collapsing) continue;
    const fx = ly.footX ?? ly.anchorX, fz = ly.footZ ?? ly.anchorZ;
    const d2 = (x - fx) * (x - fx) + (z - fz) * (z - fz);
    if (d2 < bestD2) { bestD2 = d2; best = ly; }
  }
  return best;
}

// Balance horde packs across multiple active pyramids by urgency & proximity:
// newly forming non-stalled pyramids pull high priority, healthy completed ones
// get steady climber feed, and stalled pyramids keep lighter harassment while
// diverting surplus packs to build flanking pyramids.
function assignPacksToLadders(h) {
  const active = h.ladders.filter((ly) => ly && !ly.collapsing);
  if (!active.length) {
    for (const pk of h.packs) pk._targetLadder = null;
    return;
  }
  if (active.length === 1) {
    for (const pk of h.packs) pk._targetLadder = active[0];
    return;
  }
  const weights = active.map((ly) => {
    if (ly.stalled) return 0.42;
    if (!ly.moundReady) return 1.65;
    return 1.0;
  });
  let totalW = 0;
  for (const w of weights) totalW += w;
  let totalGround = 0;
  const packInfo = [];
  for (const pk of h.packs) {
    let gCount = 0;
    const wallCutoff = active[0].baseY + active[0].profile.wallH - 0.62;
    for (const z of pk.zombies) {
      if (!z || z.dead || z.ladderRole) continue;
      if (z.y <= wallCutoff) gCount++;
    }
    totalGround += gCount;
    packInfo.push({ pk, gCount });
  }
  const desired = weights.map((w) => Math.max(6, (totalGround * w) / Math.max(0.01, totalW)));
  const assigned = new Float64Array(active.length);
  // Assign larger packs first so quotas fill smoothly with minimal crisscrossing.
  packInfo.sort((a, b) => b.gCount - a.gCount);
  for (const item of packInfo) {
    const pk = item.pk;
    let bestI = 0, bestScore = -Infinity;
    for (let i = 0; i < active.length; i++) {
      const ly = active[i];
      const fx = ly.footX ?? ly.anchorX, fz = ly.footZ ?? ly.anchorZ;
      const dist = Math.hypot((pk.cx || 0) - fx, (pk.cz || 0) - fz);
      const deficit = Math.max(0.15, (desired[i] - assigned[i]) / desired[i]);
      const sticky = pk._targetLadder === ly ? 1.12 : 1.0;
      const score = (deficit * weights[i] * sticky) / (dist + 7.5);
      if (score > bestScore) { bestScore = score; bestI = i; }
    }
    pk._targetLadder = active[bestI];
    assigned[bestI] += Math.max(1, item.gCount);
  }
}

function createPyramidForSpot(pr, spot, layers, slotPositions, rowTotals, roofCap) {
  const baseCount = slotPositions.length;
  let footOut = Math.min(2.0, 0.95 + (layers >= 5 ? 0.75 : 0.40));
  let footX = spot.anchorX - spot.inwardX * footOut;
  let footZ = spot.anchorZ - spot.inwardZ * footOut;
  while (footOut > 0.45 && !pointFree(footX, footZ, 0.38, spot.baseY)) {
    footOut -= 0.35;
    footX = spot.anchorX - spot.inwardX * footOut;
    footZ = spot.anchorZ - spot.inwardZ * footOut;
  }
  const pileRadius = Math.min(3.0, Math.max(LADDER_PILE_RADIUS, 2.0 + layers * 0.12));
  let maxLat = 1.6;
  for (const s of slotPositions) if (Math.abs(s.lat) > maxLat) maxLat = Math.abs(s.lat);
  const ly = {
    profile: pr, ...spot, footX, footZ, footOut,
    layers, baseCount, pileRadius, slotPositions, rowTotals,
    moundHalfW: maxLat + 0.45,
    baseSlots: new Array(baseCount).fill(null),
    flow: createFlowCarrier(), launchT: 0, claimT: 0.35, tickT: 0,
    totalClimbs: 0, roofCap, activeClimbers: 0, onRoofCount: 0, lockedCount: 0,
    highestTier: -1, invalidT: 0, collapsing: false, collapseT: 0,
    // Multi-pyramid flow & stall metrics
    age: 0, readyAt: null, moundReady: false,
    peakLocked: 0, lastProgressT: 0,
    stalled: false, stallReason: null,
    recentLosses: [], climbArrivals: [],
    transferRate: 0,
  };
  updateFlowCarrier(ly.flow, ly.footX, ly.footZ, ly.baseY, 0);
  return ly;
}

// Build a deep, imposing 3D buttress mound layout against the chosen wall:
// bottom tiers brace 2-3 rows deep away from the wall and taper upward in both
// width and depth with subtle organic jitter so it reads like a surging heap.
function buildMoundSlots(spot, pr, layers) {
  const wallSpan = spot.eaveSide ? pr.w : pr.d;
  const maxBaseCols = Math.max(4, Math.min(6, Math.ceil(wallSpan / 1.35) + 1));
  const tanX = -spot.inwardZ, tanZ = spot.inwardX;
  const face = Math.atan2(spot.inwardX, spot.inwardZ);
  const maxSlotY = Math.max(spot.baseY + 0.5, spot.landY - 0.85);
  const slotPositions = [];
  const rowTotals = new Int32Array(layers);
  for (let r = 0; r < layers; r++) {
    const depthRows = r === 0 ? (layers >= 5 ? 3 : 2) : (r < layers - 2 ? 2 : 1);
    const tierBaseW = Math.min(maxBaseCols, Math.max(1, Math.ceil((layers - r) * 0.85)));
    for (let d = 0; d < depthRows; d++) {
      const rowWidth = Math.max(1, tierBaseW - d);
      for (let k = 0; k < rowWidth; k++) {
        const hash = Math.sin((r + 1) * 12.9898 + (d + 1) * 78.233 + (k + 1) * 37.719) * 43758.5453;
        const frac = hash - Math.floor(hash);
        const frac2 = ((hash * 1.37) - Math.floor(hash * 1.37));
        const lateral = (k - (rowWidth - 1) / 2) * LADDER_PYRAMID_SPACING + (frac - 0.5) * 0.22;
        // +0.26 m outward clearance keeps mound bodies leaning cleanly against
        // the exterior wall instead of clipping into the fascia/purple eave trim.
        const outDist = 0.26 + d * LADDER_DEPTH_SPACING - r * 0.04 + (frac2 - 0.5) * 0.14;
        const yOff = (frac - 0.5) * 0.08;
        const rawY = spot.baseY + r * LADDER_STACK_STEP + yOff;
        const sx = spot.anchorX + tanX * lateral - spot.inwardX * outDist;
        const sy = Math.min(maxSlotY, rawY);
        const sz = spot.anchorZ + tanZ * lateral - spot.inwardZ * outDist;
        if (!pointFree(sx, sz, 0.34, sy)) continue;
        slotPositions.push({
          x: sx, y: sy, z: sz,
          face, row: r, depth: d, lat: lateral, out: outDist,
        });
        rowTotals[r]++;
      }
    }
  }
  return { slotPositions, rowTotals };
}

// Free-standing conical 3D human spire built directly underneath a player perched
// on a tightrope, hanging from a rope/flag, or standing on a pole!
function buildOpenAirSpireSlots(cx, cz, baseY, targetY) {
  const span = Math.max(1.8, (targetY - 0.45) - baseY);
  const layers = Math.max(2, Math.min(LADDER_PYRAMID_MAX_LAYERS, Math.ceil(span / 0.85)));
  const maxSlotY = Math.max(baseY + 0.5, targetY - 0.55);
  const slotPositions = [];
  const rowTotals = new Int32Array(layers);
  for (let r = 0; r < layers; r++) {
    const fracR = layers > 1 ? r / (layers - 1) : 1;
    const radius = Math.max(0, (1 - fracR) * (0.95 + layers * 0.14));
    const count = radius < 0.35 ? 1 : Math.max(3, Math.round((2 * Math.PI * radius) / 0.96));
    for (let k = 0; k < count; k++) {
      const ang = (k / count) * Math.PI * 2 + r * 0.65;
      const sx = cx + Math.cos(ang) * radius;
      const sz = cz + Math.sin(ang) * radius;
      const face = radius < 0.1 ? 0 : Math.atan2(cx - sx, cz - sz);
      slotPositions.push({
        x: sx,
        y: Math.min(maxSlotY, baseY + r * 0.85),
        z: sz,
        face, row: r, depth: 0, lat: Math.cos(ang) * radius, out: Math.sin(ang) * radius,
      });
      rowTotals[r]++;
    }
  }
  return { layers, slotPositions, rowTotals };
}

let ladderScanStamp = 0, bridgeScanStamp = 0;
function updateHordeLadders(dt) {
  for (const h of hordes) {
    if (!h.ladders) h.ladders = h.ladder ? [h.ladder] : [];
    const alive = hordeAliveCount(h);
    const tx = h.sawPlayer ? player.pos.x : h.lastSeenX;
    const tz = h.sawPlayer ? player.pos.z : h.lastSeenZ;
    const ty = h.sawPlayer ? player.pos.y : h.lastSeenY;

    // Hard cleanup if horde is empty.
    if (alive <= 0 || h.packs.length === 0) {
      clearHordeLadder(h, true);
      continue;
    }

    h.ladderSpawnCd = Math.max(0, (h.ladderSpawnCd || 0) - dt);
    h.ladderAssignT = Math.max(0, (h.ladderAssignT || 0) - dt);

    // 1) Update all existing pyramids belonging to this horde.
    const validStamp = ++ladderScanStamp;
    for (let li = 0; li < h.ladders.length; li++) h.ladders[li]._scanStamp = validStamp;
    // Clean any zombie holding a stale ladder reference not in h.ladders.
    let sharedRoofCount = 0;
    const primaryPr = h.ladders.length ? h.ladders[0].profile : null;
    const primaryCutoff = primaryPr ? (h.ladders[0].baseY + primaryPr.wallH - 0.62) : Infinity;
    let groundAliveTotal = 0;
    for (const pk of h.packs) {
      for (const z of pk.zombies) {
        if (!z || z.dead) continue;
        if (z.ladderRole && (!z.ladderH || z.ladderH._scanStamp !== validStamp)) {
          releaseLadderRole(z, false, false);
        }
        if (primaryPr && !z.ladderRole && z.y > primaryCutoff) {
          sharedRoofCount++;
        } else {
          groundAliveTotal++;
        }
      }
    }

    let listChanged = false;
    let totalTransferRate = 0;
    const kept = [];
    const curTargetPrPre = ty > 1.8 ? findRoofProfileAt(tx, tz, ty) : null;

    for (let li = 0; li < h.ladders.length; li++) {
      const ly = h.ladders[li];
      const pr = ly.profile;
      let directTarget = false;
      let feedingBridge = null;
      let roofRelayStep = null;
      let claimedNow = 0;
      for (const s of ly.baseSlots) if (s) claimedNow++;
      const hasProgress = ly.moundReady || (ly.lockedCount || 0) >= 2 || claimedNow >= 3;
      if (ly.isOpenAir) {
        // Open-air conical spire under a tightrope / pole / hanging player stays valid
        // while the player remains elevated within ~4.6 m horizontally of the spire!
        const horizD = Math.hypot(tx - ly.anchorX, tz - ly.anchorZ);
        directTarget = ty > ly.baseY + 1.45 && horizD < 4.6;
      } else {
        const roofY = roofSurfaceYAt(pr, tx, tz);
        feedingBridge = (h.bridges || []).find((br) => br && !br.collapsing && br.fromProfile === pr);
        directTarget = Number.isFinite(roofY)
          && ty > ly.baseY + pr.wallH - 0.85
          && ty <= Math.max(roofY, pr.wallH) + 2.5;
        roofRelayStep = (!directTarget && !feedingBridge && hasProgress && curTargetPrPre && curTargetPrPre !== pr)
          ? findRoofRouteStep(pr, curTargetPrPre)
          : null;
      }
      const isRelayFeeder = !!feedingBridge || !!roofRelayStep;
      const targetValid = !h.dissipating
        && (h.mode === 'hunting' || h.mode === 'searching')
        && (directTarget || isRelayFeeder);

      if (targetValid && !ly.collapsing) {
        ly.invalidT = 0;
      } else {
        ly.invalidT = (ly.invalidT || 0) + dt;
        const grace = (ty > 1.8 && hasProgress) ? LADDER_ROOF_HOLD_GRACE : LADDER_HOLD_GRACE;
        if (h.dissipating || ly.invalidT >= grace) {
          ly.collapsing = true;
        }
      }

      if (ly.collapsing) {
        ly.collapseT = (ly.collapseT || 0) - dt;
        if (ly.collapseT <= 0) {
          ly.collapseT = 0.24;
          let topRow = -1;
          for (let i = ly.baseSlots.length - 1; i >= 0; i--) {
            const s = ly.baseSlots[i];
            if (s && s.zombie && !s.zombie.dead) { topRow = s.row; break; }
          }
          let peeled = 0;
          if (topRow >= 0) {
            for (let i = ly.baseSlots.length - 1; i >= 0 && peeled < 3; i--) {
              const s = ly.baseSlots[i];
              if (!s || s.row !== topRow) continue;
              const bz = s.zombie;
              ly.baseSlots[i] = null;
              if (bz && bz.ladderH === ly) {
                releaseLadderRole(bz, false, true);
                if (peeled === 0) {
                  burst(bz.x, bz.y + 0.3, bz.z, 5, [0x9a8a72, 0x7d6c56], 1.4, 0.5, 4, 0.4);
                }
              }
              peeled++;
            }
          }
          let rem = 0;
          for (const s of ly.baseSlots) if (s) rem++;
          for (const pk of h.packs) for (const z of pk.zombies) {
            if (z && !z.dead && z.ladderH === ly && z.ladderRole === 'climb') rem++;
          }
          if (rem === 0) {
            listChanged = true;
            continue; // drop finished collapsed pyramid
          }
        }
        ly.transferRate = 0;
        kept.push(ly);
        continue;
      }

      // Active (non-collapsing) pyramid tick
      ly.age = (ly.age || 0) + dt;
      updateFlowCarrier(ly.flow, ly.footX, ly.footZ, ly.baseY, dt);
      ly.launchT = Math.max(0, (ly.launchT || 0) - dt);
      ly.claimT = Math.max(0, (ly.claimT || 0) - dt);
      ly.tickT = (ly.tickT || 0) - dt;

      // Prune rolling windows for arrivals & combat disruptions
      const winStart = elapsed - LADDER_FLOW_WINDOW;
      while (ly.climbArrivals.length && ly.climbArrivals[0] < winStart) ly.climbArrivals.shift();
      while (ly.recentLosses.length && ly.recentLosses[0] < winStart) ly.recentLosses.shift();

      if (ly.tickT <= 0) {
        ly.tickT = 0.16;
        // Drop dead/detached base zombies out of the stack (record loss if died on stack).
        for (let i = 0; i < ly.baseSlots.length; i++) {
          const slot = ly.baseSlots[i];
          if (!slot) continue;
          const bz = slot.zombie;
          if (!bz || bz.dead || !bz.pack || bz.pack.horde !== h
            || bz.ladderRole !== 'base' || bz.ladderSlot !== i || bz.ladderH !== ly) {
            if (bz && bz.ladderH === ly) releaseLadderRole(bz, false, true);
            ly.baseSlots[i] = null;
          }
        }
        // Count locked slots per tier for strict bottom-up tier gating.
        let rowLocked = ly._rowLocked;
        if (!rowLocked || rowLocked.length < ly.layers) rowLocked = ly._rowLocked = new Int32Array(LADDER_PYRAMID_MAX_LAYERS);
        else rowLocked.fill(0, 0, ly.layers);
        let totalLocked = 0;
        let totalClaimed = 0;
        for (let i = 0; i < ly.baseSlots.length; i++) {
          const s = ly.baseSlots[i];
          if (!s) continue;
          totalClaimed++;
          if (s.locked) { rowLocked[s.row]++; totalLocked++; }
        }
        let activeClimbers = 0;
        for (const pk of h.packs) {
          for (const z of pk.zombies) {
            if (!z || z.dead) continue;
            if (z.ladderRole === 'climb' && z.ladderH === ly) activeClimbers++;
          }
        }
        ly.activeClimbers = activeClimbers;
        ly.onRoofCount = sharedRoofCount;
        ly.lockedCount = totalLocked;

        // Track net build progress for stall detection.
        if (totalLocked > ly.peakLocked) {
          ly.peakLocked = totalLocked;
          ly.lastProgressT = ly.age;
        } else if (totalClaimed > 0 && ly.peakLocked === 0 && ly.age < 2.0 && ly.recentLosses.length === 0) {
          ly.lastProgressT = ly.age;
        }

        // Slow, deliberate tier-by-tier construction.
        if (targetValid && ly.claimT <= 0) {
          let pickSi = -1;
          for (let si = 0; si < ly.baseSlots.length; si++) {
            if (ly.baseSlots[si]) continue;
            const pos = ly.slotPositions[si];
            if (pos.row > 0) {
              const prevReq = Math.ceil(ly.rowTotals[pos.row - 1] * 0.72);
              if (rowLocked[pos.row - 1] < prevReq) continue;
            }
            pickSi = si;
            break;
          }
          if (pickSi >= 0) {
            const pileR = ly.pileRadius || LADDER_PILE_RADIUS;
            let bestZ = null;
            let bestD2 = pileR * pileR;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.ladderRole || z.bridgeRole || z.hop || z.ropeCrawl || z.poleClimb) continue;
                if (z.y > ly.baseY + 1.35) continue;
                const dx = z.x - ly.footX, dz = z.z - ly.footZ;
                const d2 = dx * dx + dz * dz;
                if (d2 >= bestD2) continue;
                if (!groundPathClear(z.x, z.z, ly.footX, ly.footZ, ly.baseY)) continue;
                bestD2 = d2; bestZ = z;
              }
            }
            if (bestZ) {
              const pos = ly.slotPositions[pickSi];
              bestZ.ladderRole = 'base'; bestZ.ladderSlot = pickSi; bestZ.ladderH = ly;
              bestZ.ladderT = 0;
              bestZ.ladderDur = pos.row === 0
                ? (1.55 + rand() * 0.45)
                : (2.45 + pos.row * 0.62 + rand() * 0.55);
              bestZ.ladderSX = bestZ.x; bestZ.ladderSY = bestZ.y; bestZ.ladderSZ = bestZ.z;
              bestZ.vx = 0; bestZ.vz = 0; bestZ.kvx = 0; bestZ.kvz = 0;
              bestZ.steerX = 0; bestZ.steerZ = 0; bestZ.curSpeed = 0;
              bestZ.attackTimer = 0; bestZ.attackHitDone = true; bestZ.painT = 0;
              ly.baseSlots[pickSi] = {
                zombie: bestZ,
                x: pos.x, y: pos.y, z: pos.z, face: pos.face,
                row: pos.row, depth: pos.depth, lat: pos.lat, out: pos.out,
                locked: false,
              };
              ly.claimT = ly.isOpenAir
                ? (0.34 + rand() * 0.18)
                : (ly.layers >= 7 ? (0.42 + rand() * 0.24) : (0.62 + rand() * 0.32));
            }
          }
        }

        // Mound readiness & climber launching.
        const topLocked = rowLocked[ly.layers - 1] > 0;
        const moundReady = topLocked && totalLocked >= Math.ceil(ly.baseCount * 0.90);
        ly.moundReady = moundReady;
        if (moundReady && ly.readyAt === null) ly.readyAt = elapsed;

        const effRoofCap = feedingBridge
          ? Math.max(ly.roofCap, (feedingBridge.slotCount || 6) + 10)
          : (roofRelayStep ? Math.max(ly.roofCap, 14) : ly.roofCap);
        // Count zombies specifically on THIS pyramid's roof when feeding a bridge or roof relay.
        let thisRoofCount = ly.isOpenAir ? 0 : sharedRoofCount;
        if (isRelayFeeder && pr) {
          thisRoofCount = 0;
          for (const pk of h.packs) {
            for (const z of pk.zombies) {
              if (!z || z.dead || z.ladderRole || z.bridgeRole) continue;
              if (z.y > ly.baseY + pr.wallH - 0.62 && Number.isFinite(roofSurfaceYAt(pr, z.x, z.z))) {
                thisRoofCount++;
              }
            }
          }
        }
        if (targetValid && moundReady
          && activeClimbers < LADDER_MAX_CLIMBERS
          && thisRoofCount < effRoofCap
          && ly.launchT <= 0) {
          let cand = null, bestD2 = LADDER_LAUNCH_DIST * LADDER_LAUNCH_DIST;
          for (const pk of h.packs) {
            for (const z of pk.zombies) {
              if (!z || z.dead || z.ladderRole || z.bridgeRole || z.hop || z.ropeCrawl || z.poleClimb || (z.climbCd || 0) > 0) continue;
              if (z.y > ly.baseY + 1.35) continue;
              const dx = z.x - ly.footX, dz = z.z - ly.footZ;
              const d2 = dx * dx + dz * dz;
              if (d2 >= bestD2) continue;
              if (!groundPathClear(z.x, z.z, ly.footX, ly.footZ, ly.baseY)) continue;
              bestD2 = d2; cand = z;
            }
          }
          if (cand) {
            cand.ladderRole = 'climb'; cand.ladderSlot = -1; cand.ladderH = ly;
            cand.ladderT = 0;
            cand.ladderDur = (LADDER_CLIMB_DUR + ly.layers * 0.58) * (0.9 + rand() * 0.22);
            cand.ladderSX = cand.x; cand.ladderSY = cand.y; cand.ladderSZ = cand.z;
            cand.vx = 0; cand.vz = 0; cand.kvx = 0; cand.kvz = 0;
            cand.steerX = 0; cand.steerZ = 0; cand.curSpeed = 0;
            cand.attackTimer = 0; cand.attackHitDone = true; cand.painT = 0;
            ly.launchT = 1.35 + rand() * 0.55;
            ly.totalClimbs = (ly.totalClimbs || 0) + 1;
          }
        }

        // Compute rolling transfer rate (roof arrivals per second) & stall status.
        const readyAge = ly.readyAt !== null ? Math.max(0, elapsed - ly.readyAt) : 0;
        if (ly.readyAt !== null && readyAge > 0.5) {
          const effWin = Math.min(LADDER_FLOW_WINDOW, Math.max(2.5, readyAge));
          ly.transferRate = ly.climbArrivals.length / effWin;
        } else {
          ly.transferRate = 0;
        }

        const noProgressDur = ly.age - (ly.lastProgressT || 0);
        const recentLossCount = ly.recentLosses.length;
        const regressed = ly.peakLocked > 0 && totalLocked < ly.peakLocked;
        let stalled = false;
        let stallReason = null;
        if (!moundReady) {
          if (recentLossCount >= LADDER_COMBAT_STALL_LOSSES
            && (noProgressDur >= LADDER_COMBAT_STALL_TIME || regressed || recentLossCount >= LADDER_COMBAT_STALL_LOSSES + 1)) {
            stalled = true; stallReason = 'combat';
          } else if (ly.age >= LADDER_STALL_TIME && noProgressDur >= LADDER_STALL_TIME) {
            stalled = true; stallReason = 'progress';
          }
        } else if (readyAge >= LADDER_FLOW_EVAL_DELAY && sharedRoofCount < ly.roofCap) {
          if (recentLossCount >= LADDER_COMBAT_STALL_LOSSES && ly.transferRate < 0.22) {
            stalled = true; stallReason = 'combat';
          }
        }
        ly.stalled = stalled;
        ly.stallReason = stallReason;
      }

      totalTransferRate += ly.transferRate || 0;
      kept.push(ly);
    }

    h.ladders = kept;
    h.ladder = kept[0] || null;
    // Include active rooftop ant-bridge arrivals delivering onto the player's roof.
    const curTargetPr = ty > 1.8 ? findRoofProfileAt(tx, tz, ty) : null;
    if (curTargetPr && h.bridges && h.bridges.length) {
      for (const br of h.bridges) {
        if (br && !br.collapsing && br.toProfile === curTargetPr) {
          totalTransferRate += br.transferRate || 0;
        }
      }
    }
    const idealRate = computeIdealTransferRate(groundAliveTotal);
    h.idealTransferRate = idealRate;
    h.totalTransferRate = totalTransferRate;

    // 2) Decide whether to start the first pyramid OR open an additional flanking pyramid.
    const activeLadders = kept.filter((ly) => !ly.collapsing);
    const directLadders = curTargetPr ? activeLadders.filter((ly) => ly.profile === curTargetPr) : activeLadders;
    if (activeLadders.length < LADDER_MAX_PER_HORDE && h.ladderSpawnCd <= 0) {
      h.ladderCheckT = Math.max(0, (h.ladderCheckT || 0) - dt);
      if (h.ladderCheckT <= 0) {
        h.ladderCheckT = 0.28;
        const canSiege = !h.dissipating
          && (h.mode === 'hunting' || h.mode === 'searching')
          && h.packs.length >= HORDE_LADDER_MIN_PACKS
          && alive >= HORDE_LADDER_MIN_ALIVE
          && ty > 1.8;
        if (canSiege) {
          let wantNew = false;
          let targetPr = curTargetPr;
          if (directLadders.length === 0) {
            // If an active rooftop bridge is already delivering >= idealRate onto targetPr,
            // no need to open a ground pyramid on targetPr yet; otherwise open one!
            const activeBridgeToTarget = (h.bridges || []).some((br) => br && !br.collapsing && br.toProfile === targetPr);
            if (targetPr && (!activeBridgeToTarget || totalTransferRate < idealRate)) {
              wantNew = true;
            }
          } else {
            // Existing pyramid(s) active on targetPr: open another if roof needs more
            // and all existing direct pyramids are either completed (flow < ideal) or stalled.
            targetPr = directLadders[0].profile;
            const roofCap = directLadders[0].roofCap || LADDER_ROOF_CAP_MIN;
            let onTargetRoof = 0;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.ladderRole || z.bridgeRole) continue;
                if (z.y > targetPr.wallH - 0.62 && Number.isFinite(roofSurfaceYAt(targetPr, z.x, z.z))) onTargetRoof++;
              }
            }
            if (onTargetRoof < roofCap) {
              let anyFreshBuilding = false;
              let healthyReadyCount = 0;
              let newestReadyAge = Infinity;
              for (const ly of directLadders) {
                if (ly.stalled) continue;
                if (!ly.moundReady) {
                  anyFreshBuilding = true;
                } else {
                  healthyReadyCount++;
                  const rAge = ly.readyAt !== null ? Math.max(0, elapsed - ly.readyAt) : 0;
                  if (rAge < newestReadyAge) newestReadyAge = rAge;
                }
              }
              if (!anyFreshBuilding) {
                const allStalled = healthyReadyCount === 0;
                const flowTooSlow = healthyReadyCount > 0
                  && newestReadyAge >= LADDER_FLOW_EVAL_DELAY
                  && totalTransferRate < idealRate;
                if (allStalled || flowTooSlow) wantNew = true;
              }
            }
          }

            if (wantNew && targetPr) {
              const spot = pickLadderSpot(targetPr, h.cx, h.cz, directLadders);
              if (spot) {
                const span = Math.max(2.0, spot.landY - spot.baseY);
                const layers = Math.max(3, Math.min(LADDER_PYRAMID_MAX_LAYERS, Math.ceil(span / 0.92)));
                const { slotPositions, rowTotals } = buildMoundSlots(spot, targetPr, layers);
                const baseCount = slotPositions.length;
                if (baseCount < 4 || rowTotals[0] < 2) continue;
                const reqPacks = layers <= 4 ? 3 : layers <= 6 ? 4 : 6;
                let committedSlots = 0;
                for (const ly of activeLadders) committedSlots += ly.baseCount;
                const uncommittedGround = Math.max(0, groundAliveTotal - committedSlots);
                const reqAlive = activeLadders.length === 0
                  ? Math.max(HORDE_LADDER_MIN_ALIVE, Math.round(baseCount * 1.4))
                  : Math.max(HORDE_LADDER_MIN_ALIVE, Math.round(baseCount * 1.25));
                const hasEnough = activeLadders.length === 0
                  ? (h.packs.length >= reqPacks && alive >= reqAlive)
                  : (uncommittedGround >= reqAlive);

                if (hasEnough) {
                  const roofArea = Math.max(1, targetPr.w * targetPr.d);
                  const roofCap = Math.max(LADDER_ROOF_CAP_MIN, Math.min(LADDER_ROOF_CAP_MAX, Math.floor(roofArea / 3)));
                  const newLy = createPyramidForSpot(targetPr, spot, layers, slotPositions, rowTotals, roofCap);
                  h.ladders.push(newLy);
                  h.ladder = h.ladders[0];
                  h.ladderSpawnCd = LADDER_SPAWN_COOLDOWN;
                  listChanged = true;
                }
              }
            } else if (!targetPr && ty > 1.85) {
              // Player is elevated OFF any building roof (tightrope, hanging on rope/flag,
              // perched on pole/wall): raise a free-standing conical human spire directly
              // underneath them so the horde surges up to pull them down!
              const hasNearbySpire = activeLadders.some((ly) => ly.isOpenAir && Math.hypot(ly.anchorX - tx, ly.anchorZ - tz) < 4.0);
              if (!hasNearbySpire) {
                const g = groundHeightAt(tx, tz, 1.4);
                const baseY = Number.isFinite(g) ? g : 0;
                if (ty - baseY >= 1.55 && pointFree(tx, tz, 0.35, baseY)) {
                  const { layers, slotPositions, rowTotals } = buildOpenAirSpireSlots(tx, tz, baseY, ty);
                  const baseCount = slotPositions.length;
                  let committedSlots = 0;
                  for (const ly of activeLadders) committedSlots += ly.baseCount;
                  const uncommittedGround = Math.max(0, groundAliveTotal - committedSlots);
                  const reqAlive = Math.max(18, Math.round(baseCount * 1.15));
                  if (uncommittedGround >= reqAlive) {
                    const spot = {
                      anchorX: tx, anchorZ: tz, baseY,
                      landX: tx, landZ: tz, landY: ty - 0.45,
                      climbX: tx, climbZ: tz,
                      inwardX: 0, inwardZ: 1, eaveSide: true, sideKey: 'SPIRE',
                    };
                    const newLy = createPyramidForSpot(
                      { x: tx, z: tz, w: 3, d: 3, wallH: ty - baseY, roofH: 0, ry: 0 },
                      spot, layers, slotPositions, rowTotals, 8,
                    );
                    newLy.isOpenAir = true;
                    newLy.footX = tx; newLy.footZ = tz; newLy.footOut = 0.6;
                    newLy.pileRadius = Math.min(3.4, Math.max(LADDER_PILE_RADIUS, 2.2 + layers * 0.2));
                    updateFlowCarrier(newLy.flow, newLy.footX, newLy.footZ, newLy.baseY, 0);
                    h.ladders.push(newLy);
                    h.ladder = h.ladders[0];
                    h.ladderSpawnCd = LADDER_SPAWN_COOLDOWN;
                    listChanged = true;
                  }
                }
              }
            }
        }
      }
    }

    if (listChanged || h.ladderAssignT <= 0) {
      h.ladderAssignT = 0.65;
      assignPacksToLadders(h);
    }
  }
}

// ---------------------------------------------------------------- living rooftop ant-bridges & hops
// Unified rooftop gap finder between two distinct buildings (handles rotated
// buildings as well as axis-aligned medieval houses). Classifies the gap as:
//   - canHop   : narrow enough for agile zombies to leap directly across (<= 1.85 m)
//   - canBridge: wide or steep enough to warrant a living catenary ant-bridge (<= 6.8 m)
function findRooftopGap(fromPr, toPr) {
  if (!fromPr || !toPr || fromPr === toPr) return null;
  const hwA = (fromPr.roofW ?? fromPr.w) / 2 - 0.22;
  const hdA = (fromPr.roofD ?? fromPr.d) / 2 - 0.22;
  const hwB = (toPr.roofW ?? toPr.w) / 2 - 0.22;
  const hdB = (toPr.roofD ?? toPr.d) / 2 - 0.22;
  if (hwA <= 0.3 || hdA <= 0.3 || hwB <= 0.3 || hdB <= 0.3) return null;
  const radA = Math.hypot(hwA, hdA), radB = Math.hypot(hwB, hdB);
  if (Math.hypot(fromPr.x - toPr.x, fromPr.z - toPr.z) > radA + radB + BRIDGE_MAX_GAP + 1.0) return null;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fracs = [-0.75, -0.35, 0, 0.35, 0.75];
  const samples = [];
  for (const s of [1, -1]) {
    for (const f of fracs) samples.push({ lx: f * hwA, lz: s * hdA });
    for (const f of fracs) samples.push({ lx: s * hwA, lz: f * hdA });
  }

  let best = null, bestScore = Infinity;
  for (const sm of samples) {
    const pA = roofWorldPoint(fromPr, sm.lx, sm.lz);
    const yA = roofSurfaceYAt(fromPr, pA.x, pA.z);
    if (!Number.isFinite(yA)) continue;

    const locB = roofLocalPoint(toPr, pA.x, pA.z);
    let bLx = clamp(locB.lx, -hwB, hwB);
    let bLz = clamp(locB.lz, -hdB, hdB);
    if (Math.abs(locB.lx) < hwB && Math.abs(locB.lz) < hdB) {
      if (hwB - Math.abs(locB.lx) < hdB - Math.abs(locB.lz)) bLx = locB.lx >= 0 ? hwB : -hwB;
      else bLz = locB.lz >= 0 ? hdB : -hdB;
    }
    const pB = roofWorldPoint(toPr, bLx, bLz);
    const yB = roofSurfaceYAt(toPr, pB.x, pB.z);
    if (!Number.isFinite(yB)) continue;

    const dx = pB.x - pA.x, dz = pB.z - pA.z;
    const gap = Math.hypot(dx, dz);
    if (gap < 0.08 || gap > BRIDGE_MAX_GAP) continue;
    const signedDy = yB - yA;
    const dy = Math.abs(signedDy);
    if (dy > BRIDGE_MAX_DY) continue;
    if (gap > ZOMBIE_HOP_MAX_GAP && dy / Math.max(1.0, gap) > 0.85) continue;

    const mx = (pA.x + pB.x) * 0.5, mz = (pA.z + pB.z) * 0.5;
    const midY = (yA + yB) * 0.5;
    let blocked = false;
    const nearProfs = world.queryProfiles
      ? world.queryProfiles(mx - 1, mz - 1, mx + 1, mz + 1, [])
      : world.buildingProfiles;
    for (const other of nearProfs) {
      if (other === fromPr || other === toPr) continue;
      const oy = roofSurfaceYAt(other, mx, mz);
      if (Number.isFinite(oy) && oy > midY - 0.5) { blocked = true; break; }
    }
    if (blocked) continue;

    const score = gap + dy * 0.55;
    if (score < bestScore) {
      bestScore = score;
      const dirX = dx / gap, dirZ = dz / gap;
      let startX = pA.x - dirX * 0.65, startZ = pA.z - dirZ * 0.65;
      let startY = roofSurfaceYAt(fromPr, startX, startZ);
      if (!Number.isFinite(startY)) { startX = pA.x; startZ = pA.z; startY = yA; }
      let endX = pB.x + dirX * 0.72, endZ = pB.z + dirZ * 0.72;
      let endY = roofSurfaceYAt(toPr, endX, endZ);
      if (!Number.isFinite(endY)) { endX = pB.x; endZ = pB.z; endY = yB; }
      const canHop = gap <= ZOMBIE_HOP_MAX_GAP
        && signedDy <= ZOMBIE_HOP_MAX_UP
        && signedDy >= -ZOMBIE_HOP_MAX_DN;
      const canBridge = !canHop
        && (gap >= BRIDGE_MIN_GAP || signedDy > ZOMBIE_HOP_MAX_UP)
        && gap <= BRIDGE_MAX_GAP
        && dy <= BRIDGE_MAX_DY;
      if (!canHop && !canBridge) continue;
      best = {
        fromProfile: fromPr, toProfile: toPr,
        pAx: pA.x, pAy: yA, pAz: pA.z,
        pBx: pB.x, pBy: yB, pBz: pB.z,
        startX, startY, startZ,
        endX, endY, endZ,
        dirX, dirZ, gap, dy, signedDy,
        canHop, canBridge,
        sagMax: Math.min(0.72, gap * 0.14),
      };
    }
  }
  return best;
}

function findRooftopBridgeSpan(fromPr, toPr) {
  const g = findRooftopGap(fromPr, toPr);
  return g && g.canBridge ? g : null;
}

// Cached multi-hop rooftop connectivity BFS (max 3 hops/bridges) so zombies on
// Roof A know whether to hop or bridge toward Roof B/C — and so half-built
// pyramids on Roof A aren't abandoned when the player parkours to Roof B!
const _roofGapCache = new Map();
const _roofRouteCache = new Map();
function getRoofNeighborEdges(pr) {
  let edges = _roofGapCache.get(pr);
  if (edges) return edges;
  edges = [];
  const rad = Math.hypot((pr.roofW ?? pr.w) / 2, (pr.roofD ?? pr.d) / 2) + BRIDGE_MAX_GAP + 6;
  const near = world.queryProfiles
    ? world.queryProfiles(pr.x - rad, pr.z - rad, pr.x + rad, pr.z + rad, [])
    : world.buildingProfiles;
  for (const other of near) {
    if (!other || other === pr) continue;
    const span = findRooftopGap(pr, other);
    if (!span) continue;
    edges.push({ nextPr: other, span, kind: span.canHop ? 'hop' : 'bridge' });
  }
  _roofGapCache.set(pr, edges);
  return edges;
}

function findRoofRouteStep(fromPr, toPr, maxDepth = 3) {
  if (!fromPr || !toPr || fromPr === toPr) return null;
  let sub = _roofRouteCache.get(fromPr);
  if (sub && sub.has(toPr)) return sub.get(toPr);
  if (!sub) { sub = new Map(); _roofRouteCache.set(fromPr, sub); }

  const direct = findRooftopGap(fromPr, toPr);
  if (direct) {
    const res = { nextPr: toPr, span: direct, kind: direct.canHop ? 'hop' : 'bridge', hops: 1 };
    sub.set(toPr, res);
    return res;
  }

  // BFS up to maxDepth rooftops
  const visited = new Set([fromPr]);
  const queue = [];
  for (const e of getRoofNeighborEdges(fromPr)) {
    visited.add(e.nextPr);
    queue.push({ pr: e.nextPr, first: e, depth: 1 });
  }
  let found = null;
  while (queue.length) {
    const cur = queue.shift();
    if (cur.pr === toPr) {
      found = { nextPr: cur.first.nextPr, span: cur.first.span, kind: cur.first.kind, hops: cur.depth };
      break;
    }
    if (cur.depth >= maxDepth) continue;
    for (const e of getRoofNeighborEdges(cur.pr)) {
      if (visited.has(e.nextPr)) continue;
      visited.add(e.nextPr);
      queue.push({ pr: e.nextPr, first: cur.first, depth: cur.depth + 1 });
    }
  }
  sub.set(toPr, found);
  return found;
}

function startZombieHop(z, ex, ey, ez) {
  const dist = Math.hypot(ex - z.x, ez - z.z);
  const dy = ey - (z.y || 0);
  const dur = THREE.MathUtils.clamp(0.44 + dist * 0.26, 0.46, 0.92);
  const arcH = Math.max(0.28, Math.max(0, dy) * 0.35 + dist * 0.16);
  z.hop = {
    sx: z.x, sy: z.y || 0, sz: z.z,
    ex, ey, ez,
    t: 0, dur, arcH,
  };
  z.face = Math.atan2(ex - z.x, ez - z.z);
  z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.fallVy = 0;
  z.attackTimer = 0; z.attackHitDone = true;
}

// Build outward-ordered catenary arch slots (col 0 at Roof A -> col N-1 grabbing Roof B).
function buildBridgeSlots(span) {
  const cols = Math.max(2, Math.ceil(span.gap / BRIDGE_STEP));
  const rows = span.gap >= BRIDGE_TWO_WIDE_GAP ? 2 : 1;
  const tanX = -span.dirZ, tanZ = span.dirX;
  const face = Math.atan2(span.dirX, span.dirZ);
  const slotPositions = [];
  const colTotals = new Int32Array(cols);
  for (let c = 0; c < cols; c++) {
    const t = (c + 0.5) / cols;
    const sag = Math.sin(t * Math.PI) * span.sagMax;
    const baseY = span.pAy + (span.pBy - span.pAy) * t - sag + 0.16;
    const dYdt = (span.pBy - span.pAy) - Math.cos(t * Math.PI) * Math.PI * span.sagMax;
    const archPitch = Math.atan2(dYdt / Math.max(0.6, span.gap), 1);
    for (let r = 0; r < rows; r++) {
      const hash = Math.sin((c + 1) * 19.31 + (r + 1) * 53.17) * 43758.5453;
      const frac = hash - Math.floor(hash);
      const lat = rows === 2 ? ((r === 0 ? -0.34 : 0.34) + (frac - 0.5) * 0.10) : (frac - 0.5) * 0.12;
      slotPositions.push({
        x: span.pAx + (span.pBx - span.pAx) * t + tanX * lat,
        y: baseY + (frac - 0.5) * 0.06,
        z: span.pAz + (span.pBz - span.pAz) * t + tanZ * lat,
        face, archPitch, col: c, row: r, lat, t,
      });
      colTotals[c]++;
    }
  }
  return { cols, rows, slotPositions, colTotals };
}

function releaseBridgeRole(z, tumble = false) {
  const wasSpan = z.bridgeRole === 'span';
  const br = z.bridgeH;
  if (wasSpan && br && z.bridgeSlot >= 0 && br.spanSlots[z.bridgeSlot]?.zombie === z) {
    br.spanSlots[z.bridgeSlot] = null;
  }
  z.bridgeRole = null; z.bridgeSlot = -1; z.bridgeH = null; z.bridgeT = 0;
  z.bridgeCd = Math.max(z.bridgeCd || 0, 1.0);
  if (tumble && !z.dead) {
    z.fallVy = Math.min(z.fallVy || 0, -1.2);
    z.kvx += (rand() - 0.5) * 1.8;
    z.kvz += (rand() - 0.5) * 1.8;
  }
}

function clearHordeBridges(h, instant = false) {
  const list = h && h.bridges;
  if (!list || !list.length) return;
  const set = new Set(list);
  for (const z of zombies) {
    if (!z || !set.has(z.bridgeH)) continue;
    releaseBridgeRole(z, !instant);
  }
  h.bridges = [];
  h.bridgeCheckT = 0.45;
}

function updateHordeBridges(dt) {
  for (const h of hordes) {
    if (!h.bridges) h.bridges = [];
    const alive = hordeAliveCount(h);
    if (alive <= 0 || h.packs.length === 0) {
      clearHordeBridges(h, true);
      continue;
    }

    const tx = h.sawPlayer ? player.pos.x : h.lastSeenX;
    const tz = h.sawPlayer ? player.pos.z : h.lastSeenZ;
    const ty = h.sawPlayer ? player.pos.y : h.lastSeenY;
    const targetPr = ty > 1.8 ? findRoofProfileAt(tx, tz, ty) : null;
    const validStamp = ++bridgeScanStamp;
    for (let bi = 0; bi < h.bridges.length; bi++) h.bridges[bi]._scanStamp = validStamp;
    for (const pk of h.packs) {
      for (const z of pk.zombies) {
        if (z && !z.dead && z.bridgeRole && (!z.bridgeH || z.bridgeH._scanStamp !== validStamp)) {
          releaseBridgeRole(z, true);
        }
      }
    }

    // 1) Tick all existing bridges
    const kept = [];
    for (let bi = 0; bi < h.bridges.length; bi++) {
      const br = h.bridges[bi];
      const feedsChain = h.bridges.some((other) => other !== br && !other.collapsing && other.fromProfile === br.toProfile);
      const targetValid = !h.dissipating
        && (h.mode === 'hunting' || h.mode === 'searching')
        && (targetPr === br.toProfile || feedsChain);

      if (targetValid && !br.collapsing) {
        br.invalidT = 0;
      } else {
        br.invalidT = (br.invalidT || 0) + dt;
        if (h.dissipating || br.invalidT >= BRIDGE_HOLD_GRACE) br.collapsing = true;
      }

      if (br.collapsing) {
        br.collapseT = (br.collapseT || 0) - dt;
        if (br.collapseT <= 0) {
          br.collapseT = 0.18;
          // Snap from the middle of the arch outward so bodies drop into the alley!
          let bestIdx = -1, bestMid = Infinity;
          for (let i = 0; i < br.spanSlots.length; i++) {
            const s = br.spanSlots[i];
            if (!s) continue;
            const md = Math.abs(s.t - 0.5);
            if (md < bestMid) { bestMid = md; bestIdx = i; }
          }
          if (bestIdx >= 0) {
            const s = br.spanSlots[bestIdx];
            br.spanSlots[bestIdx] = null;
            if (s.zombie && s.zombie.bridgeH === br) releaseBridgeRole(s.zombie, true);
          }
          // Drop any remaining crossers when the span snaps
          for (const pk of h.packs) {
            for (const z of pk.zombies) {
              if (z && !z.dead && z.bridgeH === br && z.bridgeRole === 'cross') releaseBridgeRole(z, true);
            }
          }
          let rem = 0;
          for (const s of br.spanSlots) if (s) rem++;
          if (rem === 0) continue;
        }
        br.transferRate = 0;
        kept.push(br);
        continue;
      }

      br.age = (br.age || 0) + dt;
      br.claimT = Math.max(0, (br.claimT || 0) - dt);
      br.launchT = Math.max(0, (br.launchT || 0) - dt);
      br.tickT = (br.tickT || 0) - dt;

      const winStart = elapsed - LADDER_FLOW_WINDOW;
      while (br.crossArrivals.length && br.crossArrivals[0] < winStart) br.crossArrivals.shift();
      while (br.recentLosses.length && br.recentLosses[0] < winStart) br.recentLosses.shift();

      if (br.tickT <= 0) {
        br.tickT = 0.14;
        // Drop dead/detached span zombies
        for (let i = 0; i < br.spanSlots.length; i++) {
          const slot = br.spanSlots[i];
          if (!slot) continue;
          const bz = slot.zombie;
          if (!bz || bz.dead || !bz.pack || bz.pack.horde !== h
            || bz.bridgeRole !== 'span' || bz.bridgeSlot !== i || bz.bridgeH !== br) {
            if (bz && bz.bridgeH === br) releaseBridgeRole(bz, true);
            br.spanSlots[i] = null;
          }
        }

        let colLocked = br._colLocked;
        if (!colLocked || colLocked.length !== br.cols) colLocked = br._colLocked = new Int32Array(br.cols);
        else colLocked.fill(0);
        let totalLocked = 0;
        for (let i = 0; i < br.spanSlots.length; i++) {
          const s = br.spanSlots[i];
          if (s && s.locked) { colLocked[s.col]++; totalLocked++; }
        }
        br.lockedCount = totalLocked;

        let activeCrossers = 0;
        let onToRoof = 0;
        for (const pk of h.packs) {
          for (const z of pk.zombies) {
            if (!z || z.dead) continue;
            if (z.bridgeRole === 'cross' && z.bridgeH === br) activeCrossers++;
            else if (!z.ladderRole && !z.bridgeRole && z.y > br.toProfile.wallH - 0.62
              && Number.isFinite(roofSurfaceYAt(br.toProfile, z.x, z.z))) onToRoof++;
          }
        }
        br.activeCrossers = activeCrossers;
        br.crossLoad = Math.min(1, activeCrossers / 2.5);

        // If the bridge was previously complete and player cut a whole column out,
        // drop any crosser currently unsupported over the broken void!
        let brokenCol = -1;
        if (br.wasReady) {
          for (let c = 0; c < br.cols; c++) {
            if (colLocked[c] === 0) { brokenCol = c; break; }
          }
          if (brokenCol >= 0) {
            const breakT = brokenCol / br.cols;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.bridgeH !== br || z.bridgeRole !== 'cross') continue;
                const p = (z.bridgeT || 0) / Math.max(0.8, z.bridgeDur || 1.6);
                if (p >= breakT * 0.85 && p < 0.92) releaseBridgeRole(z, true);
              }
            }
          }
        }

        // Extend the living chain outward column-by-column from Roof A -> Roof B
        if (targetValid && br.claimT <= 0) {
          let pickSi = -1;
          for (let si = 0; si < br.spanSlots.length; si++) {
            if (br.spanSlots[si]) continue;
            const pos = br.slotPositions[si];
            if (pos.col > 0 && colLocked[pos.col - 1] < 1) continue;
            pickSi = si;
            break;
          }
          if (pickSi >= 0) {
            let bestZ = null, bestD2 = BRIDGE_LAUNCH_DIST * BRIDGE_LAUNCH_DIST;
            const fromCutoff = br.fromProfile.wallH - 0.65;
            for (const pk of h.packs) {
              for (const z of pk.zombies) {
                if (!z || z.dead || z.ladderRole || z.bridgeRole) continue;
                if (z.y < fromCutoff) continue;
                if (!Number.isFinite(roofSurfaceYAt(br.fromProfile, z.x, z.z))) continue;
                const dx = z.x - br.startX, dz = z.z - br.startZ;
                const d2 = dx * dx + dz * dz;
                if (d2 < bestD2) { bestD2 = d2; bestZ = z; }
              }
            }
            if (bestZ) {
              const pos = br.slotPositions[pickSi];
              bestZ.bridgeRole = 'span'; bestZ.bridgeSlot = pickSi; bestZ.bridgeH = br;
              bestZ.bridgeT = 0;
              bestZ.bridgeDur = 1.15 + pos.col * 0.42 + rand() * 0.28;
              bestZ.bridgeSX = bestZ.x; bestZ.bridgeSY = bestZ.y; bestZ.bridgeSZ = bestZ.z;
              bestZ.vx = 0; bestZ.vz = 0; bestZ.kvx = 0; bestZ.kvz = 0;
              bestZ.steerX = 0; bestZ.steerZ = 0; bestZ.curSpeed = 0;
              bestZ.attackTimer = 0; bestZ.attackHitDone = true; bestZ.painT = 0;
              br.spanSlots[pickSi] = {
                zombie: bestZ,
                x: pos.x, y: pos.y, z: pos.z, face: pos.face,
                archPitch: pos.archPitch, col: pos.col, row: pos.row, lat: pos.lat, t: pos.t,
                locked: false,
              };
              br.claimT = 0.42 + rand() * 0.22;
            }
          }
        }

        // Bridge readiness: every column has >= 1 locked body and >= 80% of span locked!
        let allColsLinked = true;
        for (let c = 0; c < br.cols; c++) if (colLocked[c] === 0) { allColsLinked = false; break; }
        const bridgeReady = allColsLinked && totalLocked >= Math.ceil(br.slotCount * 0.80);
        br.bridgeReady = bridgeReady;
        if (bridgeReady) {
          br.wasReady = true;
          if (br.readyAt === null) br.readyAt = elapsed;
        }

        // Launch rooftop zombies scrambling across the backs of the living bridge!
        const toArea = Math.max(1, br.toProfile.w * br.toProfile.d);
        const toCap = Math.max(LADDER_ROOF_CAP_MIN, Math.min(LADDER_ROOF_CAP_MAX, Math.floor(toArea / 3)));
        if (targetValid && bridgeReady
          && activeCrossers < BRIDGE_MAX_CROSSERS
          && onToRoof < toCap
          && br.launchT <= 0) {
          let cand = null, bestD2 = BRIDGE_LAUNCH_DIST * BRIDGE_LAUNCH_DIST;
          const fromCutoff = br.fromProfile.wallH - 0.65;
          for (const pk of h.packs) {
            for (const z of pk.zombies) {
              if (!z || z.dead || z.ladderRole || z.bridgeRole || (z.bridgeCd || 0) > 0) continue;
              if (z.y < fromCutoff) continue;
              if (!Number.isFinite(roofSurfaceYAt(br.fromProfile, z.x, z.z))) continue;
              const dx = z.x - br.startX, dz = z.z - br.startZ;
              const d2 = dx * dx + dz * dz;
              if (d2 < bestD2) { bestD2 = d2; cand = z; }
            }
          }
          if (cand) {
            cand.bridgeRole = 'cross'; cand.bridgeSlot = -1; cand.bridgeH = br;
            cand.bridgeT = 0;
            cand.bridgeDur = Math.max(1.8, (br.gap / 1.15) * (0.9 + rand() * 0.22));
            cand.bridgeSX = cand.x; cand.bridgeSY = cand.y; cand.bridgeSZ = cand.z;
            cand.vx = 0; cand.vz = 0; cand.kvx = 0; cand.kvz = 0;
            cand.steerX = 0; cand.steerZ = 0; cand.curSpeed = 0;
            cand.attackTimer = 0; cand.attackHitDone = true; cand.painT = 0;
            br.launchT = 0.95 + rand() * 0.45;
            br.totalCrosses = (br.totalCrosses || 0) + 1;
          }
        }

        const readyAge = br.readyAt !== null ? Math.max(0, elapsed - br.readyAt) : 0;
        if (br.readyAt !== null && readyAge > 0.5) {
          br.transferRate = br.crossArrivals.length / Math.min(LADDER_FLOW_WINDOW, Math.max(2.0, readyAge));
        } else {
          br.transferRate = 0;
        }
      }

      kept.push(br);
    }
    h.bridges = kept;

    // 2) Discover new rooftop ant-bridges whenever the player is on targetPr and
    //    zombies are already massed on (or climbing onto) a neighboring roof!
    if (targetPr && !h.dissipating && (h.mode === 'hunting' || h.mode === 'searching')
      && h.bridges.length < BRIDGE_MAX_PER_HORDE) {
      h.bridgeCheckT = Math.max(0, (h.bridgeCheckT || 0) - dt);
      if (h.bridgeCheckT <= 0) {
        h.bridgeCheckT = 0.25;
        // Count live free zombies on each neighboring rooftop
        const roofCounts = new Map();
        for (const pk of h.packs) {
          for (const z of pk.zombies) {
            if (!z || z.dead || z.ladderRole || z.bridgeRole) continue;
            if (z.y < 1.8) continue;
            const rp = findRoofProfileAt(z.x, z.z, z.y);
            if (!rp || rp === targetPr) continue;
            roofCounts.set(rp, (roofCounts.get(rp) || 0) + 1);
          }
        }
        // Also consider roofs that already have an active pyramid feeding them!
        for (const ly of (h.ladders || [])) {
          if (ly && !ly.collapsing && ly.profile && ly.profile !== targetPr && !roofCounts.has(ly.profile)) {
            roofCounts.set(ly.profile, 0);
          }
        }
        for (const [fromPr, countOnRoof] of roofCounts.entries()) {
          if (h.bridges.length >= BRIDGE_MAX_PER_HORDE) break;
          // Follow rooftop route graph: only build a bridge if the next step is
          // genuinely a bridge (small <= 1.85 m gaps are hopped directly!).
          const step = findRoofRouteStep(fromPr, targetPr);
          if (!step || step.kind !== 'bridge') continue;
          const destPr = step.nextPr;
          if (h.bridges.some((b) => !b.collapsing && b.fromProfile === fromPr && b.toProfile === destPr)) continue;
          const span = step.span;
          const layout = buildBridgeSlots(span);
          const slotCount = layout.slotPositions.length;
          const hasFeederPyramid = (h.ladders || []).some((ly) => ly && !ly.collapsing && ly.profile === fromPr);
          const minToStart = hasFeederPyramid ? 2 : Math.max(3, Math.ceil(slotCount * 0.6));
          if (countOnRoof < minToStart) continue;

          h.bridges.push({
            ...span, ...layout, slotCount,
            spanSlots: new Array(slotCount).fill(null),
            age: 0, claimT: 0.15, launchT: 0, tickT: 0,
            lockedCount: 0, activeCrossers: 0, crossLoad: 0,
            bridgeReady: false, wasReady: false, readyAt: null,
            totalCrosses: 0, transferRate: 0,
            crossArrivals: [], recentLosses: [],
            invalidT: 0, collapsing: false, collapseT: 0,
          });
        }
      }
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
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const windowed = span > 360;
  const cell = windowed ? 1.5 : FLOW_CELL;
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
    const cmin = c.minY ?? 0;
    const ctop = Number.isFinite(c.topY) ? c.topY : Infinity;
    // Anything at or below walkable step/vault height (buried tunnel berms,
    // tunnel caps/walls/floors with topY <= 0, and low vaultable props) is
    // passable above ground and must not block the surface flow layer.
    if (ctop <= ZOMBIE_CLIMB_STEP + 0.04) continue;
    if (cmin > 1.62) continue; // overhead lintels/beams above head height
    markCollider(c, 0);
  }
  for (const c of circles) {
    if (Number.isFinite(c.topY) && c.topY <= ZOMBIE_CLIMB_STEP + 0.04) continue;
    markCircle(c, 0);
  }
  // Block deep coastal/river water cells on the surface layer unless covered
  // by a walkable bridge or pier deck collider.
  if (world.water && world.rawTerrainHeightAt) {
    const wy = world.water.y - 0.35;
    const decks = colliders.filter((c) => c.bridgeDeck);
    for (let iz = 0; iz < rows; iz++) {
      const cz = minZ + (iz + 0.5) * cell;
      for (let ix = 0; ix < cols; ix++) {
        const idx = iz * cols + ix;
        if (blocked[idx]) continue;
        const cx = minX + (ix + 0.5) * cell;
        if (world.rawTerrainHeightAt(cx, cz) < wy) {
          let onDeck = false;
          for (const d of decks) {
            if (pointInCollider(d, cx, cz, 0.1)) { onDeck = true; break; }
          }
          if (!onDeck) blocked[idx] = 1;
        }
      }
    }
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
  flowGrid = { cell, minX, minZ, cols, rows, n0, blocked, ramp, windowed };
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
  const { cols, rows, blocked, ramp, cell, minX, minZ, n0, windowed } = g;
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
  // Local window for large kilometre maps (constant O(1) RAM & CPU).
  const winR = windowed ? Math.ceil(140 / cell) : Math.max(cols, rows);
  const wx0 = windowed ? Math.max(0, gix - winR) : 0;
  const wx1 = windowed ? Math.min(cols - 1, gix + winR) : cols - 1;
  const wz0 = windowed ? Math.max(0, giz - winR) : 0;
  const wz1 = windowed ? Math.min(rows - 1, giz + winR) : rows - 1;
  const wcols = wx1 - wx0 + 1, wrows = wz1 - wz0 + 1;
  const wn0 = wcols * wrows;
  const wN = wn0 * 2;
  const wBase = targetLayer * wn0;
  const ti = wBase + (giz - wz0) * wcols + (gix - wx0);
  // When targeting an elevated rooftop, seed Dijkstra along the whole walkable
  // perimeter of that building (gently biased toward the player's XZ) so packs
  // converge from every side instead of detouring around neighboring houses.
  const roofProfile = (targetLayer === 0 && rawBlocked && targetY > 1.5)
    ? findRoofProfileAt(tx, tz, targetY) : null;
  const roofIdx = roofProfile ? world.buildingProfiles.indexOf(roofProfile) : -1;
  // Share one Dijkstra field between swarms chasing the same goal cell/layer.
  const cacheKey = roofIdx >= 0 ? `R${roofIdx}:${gix}:${giz}` : `${targetLayer}:${gix}:${giz}`;
  let field = flowFieldCache.get(cacheKey);
  if (field && (field.wx0 !== wx0 || field.wz0 !== wz0 || field.wcols !== wcols || field.wrows !== wrows)) field = null;
  if (field) {
    flowFieldCache.delete(cacheKey);
    flowFieldCache.set(cacheKey, field);
    sw.flowField = field;
    sw.flowDist = field.dist; sw.flowDirX = field.dirX; sw.flowDirZ = field.dirZ;
    sw.flowCols = wcols; sw.flowRows = wrows;
    return true;
  }
  if (flowComputesLeft <= 0) return false;
  if (flowBudgetEnd > 0 && performance.now() >= flowBudgetEnd) return false;
  flowComputesLeft--;
  if (flowFieldCache.size >= FLOW_FIELD_CACHE_MAX) {
    flowFieldCache.delete(flowFieldCache.keys().next().value);
  }
  field = {
    wx0, wz0, wcols, wrows, wn0,
    dist: new Float32Array(wN), dirX: new Float32Array(wN), dirZ: new Float32Array(wN),
  };
  flowFieldCache.set(cacheKey, field);
  sw.flowField = field;
  sw.flowDist = field.dist; sw.flowDirX = field.dirX; sw.flowDirZ = field.dirZ;
  sw.flowCols = wcols; sw.flowRows = wrows;
  const dist = field.dist;
  const dirX = field.dirX, dirZ = field.dirZ;
  dist.fill(Infinity);
  dirX.fill(0); dirZ.fill(0);

  // Dijkstra integration field over both layers (8-way horizontal, connected
  // across layers only at ramp cells).
  if (!flowHeapI || flowHeapI.length < wN * 9 + 32) {
    flowHeapI = new Int32Array(wN * 9 + 32);
    flowHeapC = new Float32Array(wN * 9 + 32);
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
  if (roofProfile) {
    const hw = roofProfile.w / 2, hd = roofProfile.d / 2;
    const ry = roofProfile.ry || 0;
    const co = Math.abs(Math.cos(ry)), si = Math.abs(Math.sin(ry));
    const ex = co * hw + si * hd + 1.8;
    const ez = si * hw + co * hd + 1.8;
    const sx0 = Math.max(wx0, Math.floor((roofProfile.x - ex - minX) / cell));
    const sx1 = Math.min(wx1, Math.floor((roofProfile.x + ex - minX) / cell));
    const sz0 = Math.max(wz0, Math.floor((roofProfile.z - ez - minZ) / cell));
    const sz1 = Math.min(wz1, Math.floor((roofProfile.z + ez - minZ) / cell));
    let seeded = 0;
    for (let iz = sz0; iz <= sz1; iz++) {
      const cz = minZ + (iz + 0.5) * cell;
      for (let ix = sx0; ix <= sx1; ix++) {
        const gci = iz * cols + ix;
        if (blocked[gci]) continue;
        const cx = minX + (ix + 0.5) * cell;
        const { lx, lz } = roofLocalPoint(roofProfile, cx, cz);
        // Open cells within one step of the building's walls form its siege perimeter.
        if (Math.abs(lx) > hw + 1.55 || Math.abs(lz) > hd + 1.55) continue;
        let touchesWall = false;
        if ((ix > 0 && blocked[gci - 1]) || (ix + 1 < cols && blocked[gci + 1])
          || (iz > 0 && blocked[gci - cols]) || (iz + 1 < rows && blocked[gci + cols])) {
          touchesWall = true;
        }
        if (!touchesWall) continue;
        const wci = (iz - wz0) * wcols + (ix - wx0);
        const seedCost = Math.hypot(cx - tx, cz - tz) * 0.16;
        if (seedCost < dist[wci]) {
          dist[wci] = seedCost;
          hpush(wci, seedCost);
          seeded++;
        }
      }
    }
    if (!seeded) {
      dist[ti] = 0;
      hpush(ti, 0);
    }
  } else {
    dist[ti] = 0;
    hpush(ti, 0);
  }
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
    const layer = idx >= wn0 ? 1 : 0;
    const baseW = layer * wn0;
    const baseG = layer * n0;
    const wCell = idx - baseW;
    const lix = wCell % wcols, liz = (wCell / wcols) | 0;
    const gixC = wx0 + lix, gizC = wz0 + liz;
    const gCell = gizC * cols + gixC;
    if (ramp[gCell]) {
      const otherW = (1 - layer) * wn0 + wCell;
      const otherG = (1 - layer) * n0 + gCell;
      if (!blocked[otherG] && cost < dist[otherW]) {
        dist[otherW] = cost;
        hpush(otherW, cost);
      }
    }
    for (let dz = -1; dz <= 1; dz++) {
      const ljz = liz + dz;
      if (ljz < 0 || ljz >= wrows) continue;
      const gjz = wz0 + ljz;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const ljx = lix + dx;
        if (ljx < 0 || ljx >= wcols) continue;
        const gjx = wx0 + ljx;
        const gni = baseG + gjz * cols + gjx;
        if (blocked[gni]) continue;
        if (dx && dz && (blocked[baseG + gizC * cols + gjx] || blocked[baseG + gjz * cols + gixC])) continue;
        const wni = baseW + ljz * wcols + ljx;
        const nc = cost + (dx && dz ? D : 1);
        if (nc < dist[wni]) {
          dist[wni] = nc;
          hpush(wni, nc);
        }
      }
    }
  }
  // Direction vectors: point toward the lowest-cost horizontal neighbour.
  for (let idx = 0; idx < wN; idx++) {
    if (!Number.isFinite(dist[idx])) continue;
    const layer = idx >= wn0 ? 1 : 0;
    const baseW = layer * wn0;
    const baseG = layer * n0;
    const wCell = idx - baseW;
    const lix = wCell % wcols, liz = (wCell / wcols) | 0;
    const gixC = wx0 + lix, gizC = wz0 + liz;
    if (blocked[baseG + gizC * cols + gixC]) continue;
    let best = dist[idx], bx = 0, bz = 0;
    for (let dz = -1; dz <= 1; dz++) {
      const ljz = liz + dz;
      if (ljz < 0 || ljz >= wrows) continue;
      const gjz = wz0 + ljz;
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const ljx = lix + dx;
        if (ljx < 0 || ljx >= wcols) continue;
        const gjx = wx0 + ljx;
        if (blocked[baseG + gjz * cols + gjx]) continue;
        if (dx && dz && (blocked[baseG + gizC * cols + gjx] || blocked[baseG + gjz * cols + gixC])) continue;
        const wni = baseW + ljz * wcols + ljx;
        if (dist[wni] < best) { best = dist[wni]; bx = dx; bz = dz; }
      }
    }
    if (bx || bz) {
      const l = Math.hypot(bx, bz);
      dirX[idx] = bx / l; dirZ[idx] = bz / l;
    }
  }
  return true;
}

function flowDistBilinearWin(dist, lfx, lfz, wcols, wrows, wx0, wz0, cols, blocked, baseW, baseG) {
  const ix0 = Math.floor(lfx), iz0 = Math.floor(lfz);
  const tx = lfx - ix0, tz = lfz - iz0;
  let sum = 0, wsum = 0;
  for (let dz = 0; dz < 2; dz++) {
    const jz = iz0 + dz;
    if (jz < 0 || jz >= wrows) continue;
    const wz = dz ? tz : 1 - tz;
    for (let dx = 0; dx < 2; dx++) {
      const jx = ix0 + dx;
      if (jx < 0 || jx >= wcols) continue;
      if (blocked[baseG + (wz0 + jz) * cols + (wx0 + jx)]) continue;
      const d = dist[baseW + jz * wcols + jx];
      if (!Number.isFinite(d)) continue;
      const w = (dx ? tx : 1 - tx) * wz;
      sum += d * w; wsum += w;
    }
  }
  return wsum > 0.05 ? sum / wsum : Infinity;
}

const _flowDirScratch = { x: 0, z: 0 };
function sampleFlowDir(sw, x, z, y = 0) {
  if (!sw || !sw.flowField || !flowGrid) return null;
  const g = flowGrid;
  const f = sw.flowField;
  const { cell, minX, minZ, cols, blocked, n0 } = g;
  const { wx0, wz0, wcols, wrows, wn0, dirX: arrX, dirZ: arrZ } = f;
  const layer = y < -0.9 ? 1 : 0;
  const baseW = layer * wn0;
  const baseG = layer * n0;
  const lfx = (x - minX) / cell - 0.5 - wx0;
  const lfz = (z - minZ) / cell - 0.5 - wz0;
  const out = _flowDirScratch;

  // Outside the local Dijkstra window on huge maps: steer smoothly toward the goal.
  if (lfx < 0 || lfz < 0 || lfx > wcols - 1 || lfz > wrows - 1) {
    if (Number.isFinite(sw.flowTargetX) && Number.isFinite(sw.flowTargetZ)) {
      const dx = sw.flowTargetX - x, dz = sw.flowTargetZ - z;
      const l = Math.hypot(dx, dz);
      if (l > 0.5) { out.x = dx / l; out.z = dz / l; return out; }
    }
    return null;
  }

  // Bilinear blend of the precomputed direction grid (4 cell reads instead of
  // five distance-bilinear gradient samples).
  const ix0 = Math.floor(lfx), iz0 = Math.floor(lfz);
  const tx = lfx - ix0, tz = lfz - iz0;
  let vx = 0, vz = 0, wsum = 0;
  for (let dz = 0; dz < 2; dz++) {
    const jz = iz0 + dz;
    if (jz < 0 || jz >= wrows) continue;
    const wz = dz ? tz : 1 - tz;
    for (let dx = 0; dx < 2; dx++) {
      const jx = ix0 + dx;
      if (jx < 0 || jx >= wcols) continue;
      if (blocked[baseG + (wz0 + jz) * cols + (wx0 + jx)]) continue;
      const j = baseW + jz * wcols + jx;
      const w = (dx ? tx : 1 - tx) * wz;
      vx += arrX[j] * w; vz += arrZ[j] * w; wsum += w;
    }
  }
  if (wsum > 0.05) {
    const l = Math.hypot(vx, vz);
    if (l > 0.05) { out.x = vx / l; out.z = vz / l; return out; }
  }
  const lix = Math.floor((x - minX) / cell) - wx0, liz = Math.floor((z - minZ) / cell) - wz0;
  if (lix < 0 || liz < 0 || lix >= wcols || liz >= wrows) return null;
  const wi = baseW + liz * wcols + lix;
  if (!blocked[baseG + (wz0 + liz) * cols + (wx0 + lix)] && (arrX[wi] || arrZ[wi])) {
    out.x = arrX[wi]; out.z = arrZ[wi]; return out;
  }
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const jx = lix + dx, jz = liz + dz;
    if (jx < 0 || jz < 0 || jx >= wcols || jz >= wrows) continue;
    if (blocked[baseG + (wz0 + jz) * cols + (wx0 + jx)]) continue;
    const j = baseW + jz * wcols + jx;
    if (arrX[j] || arrZ[j]) { out.x = arrX[j]; out.z = arrZ[j]; return out; }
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
  let sx = 0, sy = 0, sz = 0, vx = 0, vz = 0, spd = 0, n = 0;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    sx += z.x; sy += z.y || 0; sz += z.z;
    vx += z.vx || 0; vz += z.vz || 0;
    spd += Math.hypot(z.vx || 0, z.vz || 0);
    n++;
  }
  pk._frameAlive = n;
  if (!n) return 0;
  pk.cx = sx / n; pk.cy = sy / n; pk.cz = sz / n;
  pk.vx = vx / n; pk.vz = vz / n; pk.avgSpeed = spd / n;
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
  let sx = 0, sy = 0, sz = 0, vx = 0, vz = 0, spd = 0, w = 0;
  for (const pk of h.packs) {
    const n = updatePackCentroid(pk);
    if (!n) continue;
    sx += pk.cx * n; sy += pk.cy * n; sz += pk.cz * n;
    vx += (pk.vx || 0) * n; vz += (pk.vz || 0) * n;
    spd += (pk.avgSpeed || 0) * n;
    w += n;
  }
  if (!w) return 0;
  h.cx = sx / w; h.cy = sy / w; h.cz = sz / w;
  h.vx = vx / w; h.vz = vz / w; h.avgSpeed = spd / w;
  return w;
}

// Sheep-like commotion field: every excited/moving pack or stampeding horde
// radiates an attraction pull proportional to its size, speed, and aggression.
// Idle packs and loners naturally turn toward and merge into large excited
// movement, so a single chasing pack snowballs nearby packs into a horde.
const commotionSources = [];
let commotionCount = 0;
function rebuildCommotionSources() {
  commotionCount = 0;
  for (const h of hordes) {
    if (h.dissipating) continue;
    const alive = hordeAliveCount(h);
    if (alive <= 0) continue;
    const hunting = h.mode === 'hunting' || h.mode === 'searching';
    // A rare sweeping storm radiates a heavy gravitational pull that swells as it
    // rolls through town, sweeping up packs & loners in its path and leaving an
    // eerie empty wake behind it.
    const excite = h.mode === 'hunting' ? 1.45 : h.mode === 'searching' ? 1.1 : 0.85;
    const speedF = Math.max(0.45, Math.min(1.4, (h.avgSpeed || 0) / 1.75));
    const strength = alive * excite * speedF;
    const radius = hunting
      ? Math.min(54, 24 + Math.sqrt(alive) * 3.6)
      : Math.min(46, 20 + Math.sqrt(alive) * 3.0);
    const vl = Math.hypot(h.vx || 0, h.vz || 0);
    const dirX = vl > 0.35 ? h.vx / vl : (h.sweepDirX || 0);
    const dirZ = vl > 0.35 ? h.vz / vl : (h.sweepDirZ || 0);
    h.commotion = strength;
    const src = commotionSources[commotionCount] || (commotionSources[commotionCount] = {});
    commotionCount++;
    src.kind = 'horde'; src.source = h; src.hunting = hunting;
    src.x = h.cx; src.y = h.cy; src.z = h.cz; src.dirX = dirX; src.dirZ = dirZ;
    src.strength = strength; src.radius = radius; src.alive = alive;
    src.lastSeenX = h.lastSeenX; src.lastSeenY = h.lastSeenY; src.lastSeenZ = h.lastSeenZ;
    src.lastVelX = h.lastVelX || 0; src.lastVelZ = h.lastVelZ || 0;
  }
  for (const pk of packs) {
    if (pk.horde) continue;
    const alive = packAliveCount(pk);
    if (alive < 3) { pk.commotion = 0; continue; }
    const aggro = pk.state === 'aggressive';
    const excited = aggro || (pk.state === 'intrigued' && (pk.avgSpeed || 0) > 0.65);
    if (!excited) { pk.commotion = 0; continue; }
    const excite = aggro ? 1.25 : 0.45;
    const speedF = Math.max(0.5, Math.min(1.45, (pk.avgSpeed || 0) / 1.65));
    const strength = alive * excite * speedF;
    const radius = aggro ? Math.min(38, 20 + Math.sqrt(alive) * 4.2) : 17;
    const vl = Math.hypot(pk.vx || 0, pk.vz || 0);
    let dirX = 0, dirZ = 0;
    if (vl > 0.35) { dirX = pk.vx / vl; dirZ = pk.vz / vl; }
    else {
      const lx = pk.lastSeenX - pk.cx, lz = pk.lastSeenZ - pk.cz;
      const ll = Math.hypot(lx, lz);
      if (ll > 0.2) { dirX = lx / ll; dirZ = lz / ll; }
    }
    pk.commotion = strength;
    const src = commotionSources[commotionCount] || (commotionSources[commotionCount] = {});
    commotionCount++;
    src.kind = 'pack'; src.source = pk; src.hunting = aggro;
    src.x = pk.cx; src.y = pk.cy; src.z = pk.cz; src.dirX = dirX; src.dirZ = dirZ;
    src.strength = strength; src.radius = radius; src.alive = alive;
    src.lastSeenX = pk.lastSeenX; src.lastSeenY = pk.lastSeenY; src.lastSeenZ = pk.lastSeenZ;
    src.lastVelX = pk.lastVelX || 0; src.lastVelZ = pk.lastVelZ || 0;
  }
}

const _commotionHit = { src: null, dist: 0, pull: 0 };
function findStrongestCommotion(x, y, z, ignoreSource = null, allowSweepingHorde = true) {
  let best = null, bestScore = 0, bestDist = Infinity;
  const under = y < -0.9;
  for (let ci = 0; ci < commotionCount; ci++) {
    const src = commotionSources[ci];
    if (src.source === ignoreSource) continue;
    if (!allowSweepingHorde && src.kind === 'horde' && !src.hunting) continue;
    if ((src.y < -0.9) !== under) continue;
    const d = Math.hypot(src.x - x, src.z - z);
    if (d > src.radius) continue;
    const falloff = 1 - d / src.radius;
    const score = (src.strength * falloff) / (d + 5.5);
    if (score > bestScore) { bestScore = score; best = src; bestDist = d; }
  }
  if (!best) return null;
  _commotionHit.src = best; _commotionHit.dist = bestDist; _commotionHit.pull = Math.min(1, bestScore * 0.7);
  return _commotionHit;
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
  // Sort packs by their current lateral coordinate with mild hysteresis toward
  // their existing lane so packs don't flip-flop flow fields mid-stride.
  living.sort((a, b) => {
    const la = (a.cx - h.cx) * lx + (a.cz - h.cz) * lz + (a.lane || 0) * 2.4;
    const lb = (b.cx - h.cx) * lx + (b.cz - h.cz) * lz + (b.lane || 0) * 2.4;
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
  // Keep existing smoothed aimX/aimZ so the horde arcs smoothly into the new route.
  for (const lane of h.lanes) { lane.flowReady = false; lane.flowTimer = 0; }
}

// Pick one shared roam goal for an independent idle pack:
// - Post-horde fatigued packs disperse into distant sparse sectors so the map re-scatters
// - Otherwise frequently rest in place, or drift calmly down the street.
function choosePackRoamGoal(pk) {
  const n = updatePackCentroid(pk);
  if (!n) return;
  // Post-horde fatigue: march away into an emptier district instead of piling up.
  if (pk.hordeCooldown > 0 && rand() < 0.78) {
    const pt = pickSparseWorldPoint(pk.cx, pk.cz, { minDist: 32, maxDist: 85 });
    pk.roamTarget = null; pk.roamKind = 'disperse';
    pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
    pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
    pk.roamT = 14.0 + rand() * 10.0;
    pk.flowReady = false; pk.flowTimer = 0;
    return;
  }
  // ~35% of cycles: pause briefly to mill in place; otherwise roam actively.
  if (pk.roamKind !== 'rest' && rand() < 0.35) {
    pk.roamTarget = null; pk.roamKind = 'rest';
    pk.roamGoalX = pk.cx; pk.roamGoalZ = pk.cz;
    pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
    pk.roamT = 5.0 + rand() * 6.0;
    pk.flowReady = false; pk.flowTimer = 0;
    return;
  }
  const hasRoom = n < PACK_CAP;
  let bestLoner = null, bestLonerD2 = PACK_ROAM_SCENT * PACK_ROAM_SCENT;
  if (hasRoom && rand() < 0.55) {
    for (const z of zombies) {
      if (z.dead || z.pack) continue;
      if (z.recruitCooldown > 0) continue;
      if (z.shedCooldown > 0 && z.shedPackId === pk.id) continue;
      const dx = z.x - pk.cx, dz = z.z - pk.cz;
      const d2 = dx * dx + dz * dz;
      // Torpid loitering loners don't attract calm packs from across the street.
      if ((z.loiterT || 0) > 0 && d2 > 11 * 11) continue;
      if (d2 < bestLonerD2 && d2 > PACK_RECRUIT_DIST * PACK_RECRUIT_DIST) {
        bestLonerD2 = d2; bestLoner = z;
      }
    }
  }
  // Drift toward a nearby independent pack often enough that swells spark organically.
  let bestPack = null, bestPackD2 = 36 * 36;
  if (pk.hordeCooldown <= 0 && rand() < 0.38) {
    for (const o of packs) {
      if (o === pk || o.horde || o.hordeCooldown > 0) continue;
      if (packAliveCount(o) < PACK_MIN) continue;
      const dx = o.cx - pk.cx, dz = o.cz - pk.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestPackD2 && d2 > 42) { bestPackD2 = d2; bestPack = o; }
    }
  }
  if (bestPack && (!bestLoner || bestPackD2 < bestLonerD2 * 1.25)) {
    pk.roamTarget = bestPack; pk.roamKind = 'pack';
    pk.roamGoalX = bestPack.cx; pk.roamGoalZ = bestPack.cz; pk.roamGoalY = bestPack.cy < -0.9 ? bestPack.cy : 0;
  } else if (bestLoner) {
    pk.roamTarget = bestLoner; pk.roamKind = 'zombie';
    pk.roamGoalX = bestLoner.x; pk.roamGoalZ = bestLoner.z; pk.roamGoalY = bestLoner.y || 0;
  } else {
    pk.roamTarget = null; pk.roamKind = 'point';
    const a = rand() * Math.PI * 2;
    const r = 10 + rand() * 14;
    const pt = clampToMap(pk.cx + Math.cos(a) * r, pk.cz + Math.sin(a) * r, 2.0);
    pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
    pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
  }
  pk.roamT = 7.5 + rand() * 6.5;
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
    if (side === 0 || h.lastSeenY > 1.6 || h.lastSeenY < -0.9) {
      return { x: h.lastSeenX, y: h.lastSeenY, z: h.lastSeenZ };
    }
    // Flanking packs offset around the prey's last seen position on open streets.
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

const _steerScratch = { x: 0, z: 0, ptx: 0, ptz: 0 };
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
  _steerScratch.x = dx; _steerScratch.z = dz; _steerScratch.ptx = ptx; _steerScratch.ptz = ptz;
  return _steerScratch;
}

// Directional, short-sighted zombie vision: zombies look forward in a cone
// (~130 deg idle, ~160 deg alert) instead of having 360-degree radar, struggle
// to spot players perched up on rooftops, and only notice movement behind them
// if you practically brush past them.
function zombieCanSeePlayer(z, visRange, isAlert = false) {
  const dx = player.pos.x - z.x, dz = player.pos.z - z.z;
  const dist = Math.hypot(dx, dz);
  const zy = z.y || 0;
  const dy = player.pos.y - zy;
  const pUnder = player.pos.y < -0.9, zUnder = zy < -0.9;
  if (pUnder !== zUnder || dy > 6.5 || dy < -4.0) return { saw: false, dist };

  const spec = STANCE_SPECS[stance] || STANCE_SPECS.stand;
  const pSpeed = Math.hypot(player.vel.x, player.vel.z);
  const moving = pSpeed > 0.25;
  const stanceVis = moving ? spec.visMove : spec.visStill;
  const pEyeH = spec.visEyeY;

  // Rooftop vertical blindness + crouch/prone stealth silhouette reduction:
  // lying still behind low cover lets a patient player hide from passing hordes.
  let effRange = visRange * stanceVis;
  if (dy > 2.4) effRange *= 0.62;
  if (dist < effRange) {
    const inv = dist > 1e-4 ? 1 / dist : 0;
    const dot = dist > 1e-4 ? (dx * Math.sin(z.face) + dz * Math.cos(z.face)) * inv : 1;
    const minCos = isAlert ? 0.15 : (stance === 'prone' ? 0.55 : stance === 'crouch' ? 0.48 : 0.40);
    if (dot >= minCos && hasLOS(z.x, z.z, player.pos.x, player.pos.z, zy, player.pos.y, 1.45, pEyeH)) {
      z._sightSeenAt = elapsed;
      return { saw: true, dist };
    }
  }
  // Very close bump/motion awareness behind or beside a zombie (shrunk when crouched/prone).
  if (Math.abs(dy) < 2.2) {
    const bumpD = spec.bumpStill;
    const slowD = stance === 'prone' ? 1.55 : (stance === 'crouch' ? 2.1 : 2.8);
    if (dist < bumpD || (pSpeed > 4.6 && dist < 5.2) || (pSpeed > 1.1 && dist < slowD)) {
      if (hasLOS(z.x, z.z, player.pos.x, player.pos.z, zy, player.pos.y, 1.45, pEyeH)) {
        z._sightSeenAt = elapsed;
        return { saw: true, dist };
      }
    }
  }
  return { saw: false, dist };
}

let sightDebugT = 0;
function updateSightDebug(dt = 0.016) {
  if (!debugSight && !debugInfoOn) return;
  if (!debugSight) {
    sightDebugT -= dt;
    if (sightDebugT > 0) return;
    sightDebugT = 0.25;
  }
  if (TEST_MODE && !testBaitActive) {
    sightStats.watching = 0; sightStats.broken = 0; sightStats.chasing = 0;
    if (debugSight) {
      sightActiveBuf.count = 0; sightBrokenBuf.count = 0; sightCoverBuf.count = 0;
      flushSightBuf(sightActiveBuf); flushSightBuf(sightBrokenBuf); flushSightBuf(sightCoverBuf);
    }
    return;
  }
  sightActiveBuf.count = 0;
  sightBrokenBuf.count = 0;
  sightCoverBuf.count = 0;

  const px = player.pos.x, py = player.pos.y, pz = player.pos.z;
  const spec = STANCE_SPECS[stance] || STANCE_SPECS.stand;
  const pEyeH = spec.visEyeY;
  const pEyeY = py + pEyeH;
  const pSpeed = Math.hypot(player.vel.x, player.vel.z);
  const stanceVis = pSpeed > 0.25 ? spec.visMove : spec.visStill;

  let watching = 0, broken = 0, chasing = 0;
  const maxCheckD2 = 28 * 28;
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (z.dead) continue;
    const pk = z.pack;
    const h = pk ? pk.horde : null;
    const st = h ? 'aggressive' : (pk ? pk.state : z.state);
    const isHunting = h ? (h.mode === 'hunting' || h.mode === 'searching') : (st === 'aggressive' || st === 'intrigued');
    if (isHunting) chasing++;
    const dx = px - z.x, dz = pz - z.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > maxCheckD2) continue;

    const zy = z.y || 0;
    const dy = py - zy;
    if ((py < -0.9) !== (zy < -0.9) || dy > 6.5 || dy < -4.0) continue;
    const dist = Math.sqrt(d2);
    const isAlert = isHunting;
    const baseRange = pk ? (isAlert ? 15.5 : 10.5) : (isAlert ? 15.0 : 10.0);
    let effRange = baseRange * stanceVis;
    if (dy > 2.4) effRange *= 0.62;
    const inv = dist > 1e-4 ? 1 / dist : 0;
    const dot = dist > 1e-4 ? (dx * Math.sin(z.face) + dz * Math.cos(z.face)) * inv : 1;
    const minCos = isAlert ? 0.15 : (stance === 'prone' ? 0.55 : stance === 'crouch' ? 0.48 : 0.40);
    const inCone = dist < effRange && dot >= minCos;
    const bumpD = spec.bumpStill;
    const slowD = stance === 'prone' ? 1.55 : (stance === 'crouch' ? 2.1 : 2.8);
    const inClose = Math.abs(dy) < 2.2 && (dist < bumpD || (pSpeed > 4.6 && dist < 5.2) || (pSpeed > 1.1 && dist < slowD));
    const recentlySaw = (elapsed - (z._sightSeenAt ?? -99)) <= 3.5;

    if (!inCone && !inClose && !recentlySaw && !(isHunting && dist < 22)) continue;
    const hit = losTrace(z.x, z.z, px, pz, zy, py, 1.45, pEyeH);
    const zEyeY = zy + 1.45;
    if (!hit && (inCone || inClose)) {
      watching++;
      z._sightSeenAt = elapsed;
      if (debugSight) {
        pushSightSeg(sightActiveBuf, z.x, zEyeY, z.z, px, pEyeY, pz);
        // Red head diamond so you can immediately spot who has eyes on you.
        const hy = zy + 2.18, s = 0.22;
        pushSightSeg(sightActiveBuf, z.x - s, hy, z.z, z.x + s, hy, z.z);
        pushSightSeg(sightActiveBuf, z.x, hy, z.z - s, z.x, hy, z.z + s);
        pushSightSeg(sightActiveBuf, z.x, hy - s, z.z, z.x, hy + s, z.z);
      }
    } else if (hit && (inCone || inClose || recentlySaw || isHunting)) {
      broken++;
      if (debugSight) {
        pushSightSeg(sightBrokenBuf, z.x, zEyeY, z.z, hit.x, hit.y, hit.z);
        pushSightSeg(sightCoverBuf, hit.x, hit.y, hit.z, px, pEyeY, pz);
        // Small amber cross right at the wall/crate/roof point that broke LOS.
        const s = 0.16;
        pushSightSeg(sightBrokenBuf, hit.x - s, hit.y, hit.z, hit.x + s, hit.y, hit.z);
        pushSightSeg(sightBrokenBuf, hit.x, hit.y - s, hit.z, hit.x, hit.y + s, hit.z);
        pushSightSeg(sightBrokenBuf, hit.x, hit.y, hit.z - s, hit.x, hit.y, hit.z + s);
      }
    }
  }

  // Draw amber vertical beacons at searching packs/hordes' lastSeen spots when LOS is broken.
  if (debugSight) {
    for (const h of hordes) {
      if (h.mode !== 'searching' && !(h.mode === 'hunting' && !h.sawPlayer)) continue;
      if (!Number.isFinite(h.lastSeenX)) continue;
      const ly = h.lastSeenY || 0;
      pushSightSeg(sightBrokenBuf, h.lastSeenX, ly, h.lastSeenZ, h.lastSeenX, ly + 2.6, h.lastSeenZ);
    }
    for (const pk of packs) {
      if (pk.horde || pk.state !== 'aggressive' || pk.sawPlayer) continue;
      if (!Number.isFinite(pk.lastSeenX)) continue;
      const ly = pk.lastSeenY || 0;
      pushSightSeg(sightBrokenBuf, pk.lastSeenX, ly, pk.lastSeenZ, pk.lastSeenX, ly + 2.0, pk.lastSeenZ);
    }
    flushSightBuf(sightActiveBuf);
    flushSightBuf(sightBrokenBuf);
    flushSightBuf(sightCoverBuf);
  }
  sightStats.watching = watching;
  sightStats.broken = broken;
  sightStats.chasing = chasing;
}

function sensePack(pk, visIdle = 10.5, visAlert = 15.5) {
  let nearest = Infinity, nearestZ = null;
  for (const z of pk.zombies) {
    if (z.dead) continue;
    const d = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
    if (d < nearest) { nearest = d; nearestZ = z; }
  }
  let canSee = false;
  if (nearestZ) {
    const isAlert = pk.state !== 'idle';
    const visRange = isAlert ? visAlert : visIdle;
    if (zombieCanSeePlayer(nearestZ, visRange, isAlert).saw) canSee = true;
    if (!canSee && nearest < visRange + 5) {
      const stride = Math.max(1, Math.floor(pk.zombies.length / 5));
      let checked = 0;
      for (let i = 0; i < pk.zombies.length && checked < 5; i += stride) {
        const z = pk.zombies[i];
        if (z.dead || z === nearestZ) continue;
        checked++;
        const r = zombieCanSeePlayer(z, visRange, isAlert);
        if (r.saw) { canSee = true; nearest = Math.min(nearest, r.dist); break; }
      }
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
    const ak = 1 - Math.exp(-2.6 * dt);
    carrier.aimX += (tx - carrier.aimX) * ak;
    carrier.aimZ += (tz - carrier.aimZ) * ak;
  }
  carrier.flowTimer -= dt;
  const moved = !carrier.flowReady || Math.hypot(carrier.aimX - carrier.flowTargetX, carrier.aimZ - carrier.flowTargetZ) > 1.15;
  if (!carrier.flowReady || (carrier.flowTimer <= 0 && moved)) {
    if (computeFlowField(carrier, carrier.aimX, carrier.aimZ, targetY)) {
      carrier.flowTargetX = carrier.aimX; carrier.flowTargetZ = carrier.aimZ;
      carrier.flowTimer = 0.65; carrier.flowReady = true;
    }
  }
}

// Project a chase/search target with escape momentum: right after losing sight,
// push forward past lastSeen along the player's last velocity (crucial in
// tunnels and alleys so hordes keep barreling after you instead of U-turning).
// After the momentum window, drift gradually forward/outward instead of
// snapping 180 degrees to random points.
function computeSearchGoal(originX, originZ, originY, velX, velZ, fallbackX, fallbackZ, loseT, prevAng, radius, laneBias = 0) {
  const spd = Math.hypot(velX || 0, velZ || 0);
  let hx = fallbackX || 0, hz = fallbackZ || 0;
  if (spd > 0.55) { hx = velX / spd; hz = velZ / spd; }
  else {
    const fl = Math.hypot(hx, hz);
    if (fl > 0.1) { hx /= fl; hz /= fl; }
    else { hx = Math.cos(prevAng || 0); hz = Math.sin(prevAng || 0); }
  }
  const underground = originY < -0.9;
  const momentumDur = underground ? 5.2 : 2.8;
  if (loseT < momentumDur) {
    const lead = underground
      ? Math.min(22, Math.max(8.5, spd * 3.0))
      : Math.min(13, Math.max(3.8, spd * 2.1));
    // Slight lateral fan for multi-lane hordes on the surface; straight down tunnels.
    const lat = underground ? 0 : laneBias * 3.2;
    const lx = -hz, lz = hx;
    const pt = clampToMap(originX + hx * lead + lx * lat, originZ + hz * lead + lz * lat, 1.0);
    return { x: pt.x, z: pt.z, y: originY, ang: Math.atan2(hz, hx), retarget: 1.6 };
  }
  const baseAng = Math.atan2(hz, hx);
  let ang;
  if (underground) {
    // Keep probing forward down the tunnel corridor rather than doubling back.
    ang = baseAng + (rand() - 0.5) * 0.55;
  } else {
    const cur = Number.isFinite(prevAng) ? prevAng : baseAng;
    ang = cur + (rand() - 0.5) * 1.55 + laneBias * 0.35;
  }
  const r = underground
    ? (10 + rand() * 12)
    : (3.0 + Math.sqrt(rand()) * radius);
  const pt = clampToMap(originX + Math.cos(ang) * r, originZ + Math.sin(ang) * r, 1.0);
  return { x: pt.x, z: pt.z, y: originY, ang, retarget: 3.6 + rand() * 1.4 };
}

function updatePacksAndHordes(dt) {
  updateDensityGrid(dt);
  // Refresh centroids/velocities and build the commotion attraction field first
  // so idle packs and loners react smoothly to stampeding hordes & hunting packs.
  for (const pk of packs) if (!pk.horde) updatePackCentroid(pk);
  for (const h of hordes) updateHordeCentroid(h);
  rebuildCommotionSources();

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
        pk.senseTimer = 0.20 + rand() * 0.08;
        sensePack(pk, 14, 18);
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
      const vk = 1 - Math.exp(-5 * dt);
      h.lastVelX += (player.vel.x - h.lastVelX) * vk;
      h.lastVelZ += (player.vel.z - h.lastVelZ) * vk;
      h.swellT = Math.max(0, h.swellT - dt * 0.6);
      for (const g of h.laneSearchGoals) g.t = 0;
      const dx = h.lastSeenX - h.cx, dz = h.lastSeenZ - h.cz;
      const dl = Math.hypot(dx, dz);
      if (dl > 0.5) {
        h.sweepDirX = dx / dl; h.sweepDirZ = dz / dl;
        h.searchAng = Math.atan2(h.sweepDirZ, h.sweepDirX);
      }
    } else if (!h.dissipating && (h.mode === 'hunting' || h.mode === 'searching')) {
      // Prey out of sight — push along escape momentum first, then smoothly fan out.
      h.mode = 'searching';
      h.loseT += dt;
      const underground = h.lastSeenY < -0.9;
      const distToLast = Math.hypot(h.lastSeenX - h.cx, h.lastSeenZ - h.cz);
      const gone = (h.nearestDist > ZOMBIE_GIVEUP_DIST && (!underground || distToLast < 6))
        || (player.pos.y - h.nearestY) > ((h.ladder || (h.bridges && h.bridges.length)) ? 8.5 : ZOMBIE_GIVEUP_HEIGHT + 1.5);
      const limit = gone ? (underground ? ZOMBIE_GIVEUP_TIME + 2.5 : ZOMBIE_GIVEUP_TIME) : HORDE_SEARCH_TIME;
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
            const side = li === 1 ? -1 : li === 2 ? 1 : 0;
            const res = computeSearchGoal(
              h.lastSeenX, h.lastSeenZ, h.lastSeenY,
              h.lastVelX, h.lastVelZ,
              h.sweepDirX, h.sweepDirZ,
              h.loseT, g.ang ?? h.searchAng,
              ZOMBIE_SEARCH_RADIUS + 2.0, side,
            );
            g.x = res.x; g.z = res.z; g.y = res.y; g.ang = res.ang;
            g.t = res.retarget;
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
    const alive = pk._frameAlive ?? updatePackCentroid(pk);
    pk._frameAlive = undefined;
    if (!alive) continue;
    pk.stateT += dt;
    pk.alertT = Math.max(0, pk.alertT - dt);
    if (pk.hordeCooldown > 0) pk.hordeCooldown = Math.max(0, pk.hordeCooldown - dt);

    if (pk.state === 'idle' || pk.state === 'intrigued') {
      // Sheep-like attraction to large/excited nearby movement: idle & intrigued
      // packs naturally converge on stampeding hordes or chasing packs, and catch
      // the chase fever once they close in on a hunting pack!
      pk.commotionCheckT = (pk.commotionCheckT || 0) - dt;
      if (pk.commotionCheckT <= 0) {
        pk.commotionCheckT = 0.42 + rand() * 0.14;
        const hit = findStrongestCommotion(pk.cx, pk.cy, pk.cz, pk, pk.hordeCooldown <= 0);
        if (hit) {
          const { src, dist, pull } = hit;
          const lead = Math.min(9.5, Math.max(2.5, dist * 0.34));
          const pt = clampToMap(src.x + src.dirX * lead, src.z + src.dirZ * lead, 1.5);
          pk.roamKind = 'commotion';
          pk.roamTarget = src.source;
          pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
          pk.roamGoalY = src.y < -0.9 ? src.y : 0;
          pk.roamT = 2.2;
          pk.commotionPull = Math.max(0.35, pull);
          pk.quietT = 0; pk.shedT = 0;
          // Contagious hunt: a chasing pack or hunting horde pulls nearby packs
          // directly into the chase so a single pursuit snowballs across town.
          if (src.hunting && dist <= PACK_CONTAGION_DIST && (pk.hordeCooldown <= 0 || dist < 9.5)) {
            pk.lastSeenX = src.lastSeenX; pk.lastSeenY = src.lastSeenY; pk.lastSeenZ = src.lastSeenZ;
            pk.lastVelX = src.lastVelX; pk.lastVelZ = src.lastVelZ;
            pk.alertT = Math.max(pk.alertT, 6.0);
            pk.loseT = 0; pk.searchT = 0;
            setPackState(pk, 'aggressive');
            if (dist < 28) playZombieGroan(Math.max(5, dist * 0.5), 0.45);
          }
        } else if (pk.roamKind === 'commotion') {
          pk.roamKind = 'point'; pk.roamTarget = null;
          pk.commotionPull = 0; pk.roamT = 0.5;
        } else {
          pk.commotionPull = 0;
        }
      }
    } else {
      pk.commotionPull = 0;
    }

    if (pk.state === 'idle') {
      pk.roamT -= dt;
      if (pk.roamKind === 'zombie' && pk.roamTarget && (pk.roamTarget.dead || pk.roamTarget.pack)) {
        pk.roamTarget = null; pk.roamT = 0;
      } else if (pk.roamKind === 'pack' && pk.roamTarget && (pk.roamTarget.horde || packAliveCount(pk.roamTarget) < PACK_MIN)) {
        pk.roamTarget = null; pk.roamT = 0;
      } else if (pk.roamKind === 'commotion' && !pk.roamTarget) {
        pk.roamT = 0;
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
      pk.senseTimer = 0.20 + rand() * 0.07;
      sensePack(pk, 10.5, 15.5);
    }

    if (pk.state === 'idle') {
      if (pk.alertT > 0 || pk.sawPlayer) {
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
        setPackState(pk, 'intrigued');
      }
    } else if (pk.state === 'intrigued') {
      if (pk.sawPlayer) {
        pk.interest += dt * 0.36;
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
      } else if (pk.alertT > 0) pk.interest += dt * 0.08;
      else pk.interest = Math.max(0, pk.interest - dt * 0.30);
      if (pk.stateT > 0.85 && pk.sawPlayer && (pk.nearestDist < 5.0 || pk.interest >= 0.72)) {
        setPackState(pk, 'aggressive');
        pk.searchT = 0;
        if (pk.nearestDist < 22) playZombieGroan(Math.max(4, pk.nearestDist * 0.4), 0.35);
      } else if (!pk.sawPlayer && pk.alertT <= 0 && pk.stateT > 3.2) {
        setPackState(pk, 'idle');
      }
    } else if (pk.state === 'aggressive') {
      if (pk.sawPlayer) {
        pk.loseT = 0; pk.interest = 1; pk.searchT = 0;
        pk.lastSeenX = player.pos.x; pk.lastSeenY = player.pos.y; pk.lastSeenZ = player.pos.z;
        const vk = 1 - Math.exp(-5 * dt);
        pk.lastVelX += (player.vel.x - pk.lastVelX) * vk;
        pk.lastVelZ += (player.vel.z - pk.lastVelZ) * vk;
      } else {
        pk.loseT += dt;
        const underground = pk.lastSeenY < -0.9;
        const gone = (pk.nearestDist > ZOMBIE_GIVEUP_DIST && !underground)
          || (player.pos.y - pk.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
        const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
        if (pk.loseT > limit) {
          pk.alertT = 0;
          setPackState(pk, 'idle');
        } else {
          pk.searchT -= dt;
          if (pk.searchT <= 0) {
            const res = computeSearchGoal(
              pk.lastSeenX, pk.lastSeenZ, pk.lastSeenY,
              pk.lastVelX, pk.lastVelZ,
              pk.lastSeenX - pk.cx, pk.lastSeenZ - pk.cz,
              pk.loseT, pk.searchAng, ZOMBIE_SEARCH_RADIUS, 0,
            );
            pk.searchGoalX = res.x; pk.searchGoalZ = res.z; pk.searchGoalY = res.y;
            pk.searchAng = res.ang; pk.searchT = res.retarget;
          }
        }
      }
    }

    // Inactivity edge-shedding: idle packs slowly lose their outermost / trailing
    // members one by one ("like sheep caught in the middle moving without thought").
    // Fatigued post-horde packs shed faster so they leave a sparse trail as they disperse.
    if (pk.state === 'idle' && !pk.debug && pk.natural) {
      const shedRate = pk.hordeCooldown > 0 ? 1.7 : 1.0;
      pk.quietT += dt * shedRate;
      if (pk.quietT >= PACK_SHED_START) {
        pk.shedT += dt * shedRate;
        if (pk.shedT >= PACK_SHED_INTERVAL) {
          pk.shedT = 0;
          shedOneFromPack(pk);
        }
      }
    } else {
      pk.quietT = 0;
      pk.shedT = 0;
    }

    if (pk.state === 'idle' && pk.roamKind === 'rest') {
      pk.flowReady = false;
      continue;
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
// The shed zombie becomes a weary drifter migrating toward a quiet/empty sector,
// immune to passive re-recruitment while it wanders back out into town.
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
  if (farZ.bridgeRole) releaseBridgeRole(farZ, true);
  farZ.pack = null;
  farZ.shedPackId = pk.id;
  farZ.shedCooldown = PACK_REJOIN_COOLDOWN;
  farZ.senseTimer = 0;
  farZ.sawPlayer = false;
  farZ.state = 'idle';
  farZ.stateT = 0;
  startZombieMigration(farZ, { recruitCd: 24 + rand() * 18, minDist: 22, maxDist: 95 });
  if (aliveN - 1 >= PACK_MIN) assignPackSlots(pk);
  return farZ;
}

function dissolvePack(pk, opts = {}) {
  if (pk.horde) {
    const h = pk.horde;
    clearHordeLadder(h);
    const idx = h.packs.indexOf(pk);
    if (idx >= 0) h.packs.splice(idx, 1);
    pk.horde = null;
  }
  for (const z of pk.zombies) {
    if (z.ladderRole) releaseLadderRole(z, true);
    if (z.bridgeRole) releaseBridgeRole(z, true);
  }
  for (const z of pk.zombies) {
    if (z.pack === pk) z.pack = null;
    if (!z.dead) {
      z.senseTimer = 0;
      z.sawPlayer = false;
      z.stateT = 0;
      z.shedPackId = pk.id;
      z.shedCooldown = PACK_REJOIN_COOLDOWN;
      z.formCooldown = PACK_DISSOLVE_FORM_CD;
      if (z.state === 'idle') {
        if (opts.migrate) startZombieMigration(z, { recruitCd: opts.recruitCd, minDist: 24, maxDist: 112 });
        else scatterZombieIdle(z);
      }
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
  const splintered = new Set();
  for (let i = 0; i < h.packs.length; i++) {
    const pk = h.packs[i];
    pk.horde = null;
    pk.lane = 0;
    pk.hordeCooldown = HORDE_REFORM_COOLDOWN;
    pk.aimX = NaN; pk.aimZ = NaN;
    pk.flowReady = false; pk.flowTimer = 0;
    pk.sawPlayer = false; pk.alertT = 0; pk.nearestDist = Infinity;
    setPackState(pk, 'idle');
    if (pk.natural && !pk.debug && rand() < HORDE_SPLINTER_CHANCE) {
      dissolvePack(pk, { migrate: true });
      splintered.add(pk);
    } else {
      pk.quietT = PACK_SHED_START * 0.55; pk.shedT = 0;
      const pt = pickSparseWorldPoint(pk.cx, pk.cz, { minDist: 34, maxDist: 90 });
      pk.roamTarget = null; pk.roamKind = 'disperse';
      pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
      pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
      pk.roamT = 16.0 + rand() * 10.0;
    }
  }
  if (splintered.size) packs = packs.filter((pk) => !splintered.has(pk));
  h.packs.length = 0;
  h.dissipating = false;
}

// Detach one pack from a dissipating horde. Roughly half of peeled packs
// splinter directly into weary loners migrating toward quiet/empty districts;
// the rest break off as fatigued independent packs marching into sparse zones.
function releasePackFromHorde(h, pk) {
  const idx = h.packs.indexOf(pk);
  if (idx >= 0) h.packs.splice(idx, 1);
  for (const z of pk.zombies) {
    if (z.ladderRole) releaseLadderRole(z, true);
    if (z.bridgeRole) releaseBridgeRole(z, true);
  }
  pk.horde = null;
  pk.lane = 0;
  pk.hordeCooldown = HORDE_REFORM_COOLDOWN;
  pk.aimX = NaN; pk.aimZ = NaN;
  pk.flowReady = false; pk.flowTimer = 0;
  pk.sawPlayer = false; pk.alertT = 0; pk.nearestDist = Infinity;
  setPackState(pk, 'idle');
  for (const z of pk.zombies) {
    if (z.dead) continue;
    z.sawPlayer = false; z.alertT = 0; z.loseT = 0; z.searchT = 0;
  }
  if (pk.natural && !pk.debug && rand() < HORDE_SPLINTER_CHANCE) {
    dissolvePack(pk, { migrate: true });
    const pIdx = packs.indexOf(pk);
    if (pIdx >= 0) packs.splice(pIdx, 1);
    return;
  }
  pk.quietT = PACK_SHED_START * 0.55; pk.shedT = 0;
  const pt = pickSparseWorldPoint(pk.cx, pk.cz, { minDist: 34, maxDist: 90 });
  pk.roamTarget = null; pk.roamKind = 'disperse';
  pk.roamGoalX = pt.x; pk.roamGoalZ = pt.z;
  pk.roamGoalY = pk.cy < -0.9 ? pk.cy : 0;
  pk.roamT = 16.0 + rand() * 10.0;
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
  z.recruitCooldown = 0; z.migrateT = 0; z.migrateX = NaN; z.migrateZ = NaN;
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
    for (const pk of deadPacks) dissolvePack(pk, { migrate: pk.natural && !pk.debug, recruitCd: 22 + rand() * 16 });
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
      if (h.natural && !h.debug) {
        hordeIgniteCooldown = Math.max(hordeIgniteCooldown, HORDE_POST_DISSIPATE_CD);
      }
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
  //    - Fatigued/dispersing loners (recruitCooldown > 0) resist passive pickup
  //      so they can re-scatter into empty districts (active hunts still sweep them up).
  //    - Torpid/loitering loners act as sticky street obstacles and ignore calm
  //      passing packs unless bumping shoulders (< 1.85 m) or roused by commotion/horde.
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || z.dead || z.pack) continue;
    const weary = (z.recruitCooldown || 0) > 0;
    const torpid = (z.loiterT || 0) > 0 && z.commotionT <= 0 && z.state === 'idle';
    let bestPk = null, bestD = PACK_RECRUIT_DIST;
    forHordeNeighbors(i, PACK_RECRUIT_DIST, (j, o, d) => {
      const pk = o.pack;
      if (!pk || d >= bestD) return;
      if (z.shedCooldown > 0 && z.shedPackId === pk.id) return;
      if (packAliveCount(pk) >= PACK_CAP) return;
      const huntingHorde = !!(pk.horde && pk.horde.mode === 'hunting');
      if (weary && !huntingHorde) return;
      const calmPack = !pk.horde && pk.state === 'idle' && pk.roamKind !== 'commotion';
      if (torpid && calmPack && d > 1.85) return;
      bestD = d; bestPk = pk;
    });
    if (bestPk) {
      z.recruitCooldown = 0;
      z.migrateT = 0; z.migrateX = NaN; z.migrateZ = NaN;
      joinPack(bestPk, z);
    }
  }

  // 3) Spontaneous Pack formation: connected clusters of PACK_MIN (6+) active
  //    loners form spatially coherent Packs (capped at PACK_CAP = 12 each).
  //    Weary dispersing loners and torpid loiterers stay scattered obstacles.
  const canCluster = (u) => !u.dead && !u.pack
    && (u.formCooldown || 0) <= 0
    && (u.recruitCooldown || 0) <= 0
    && !((u.loiterT || 0) > 0 && u.commotionT <= 0 && u.state === 'idle');
  const visited = new Uint8Array(zombies.length);
  for (let i = 0; i < zombies.length; i++) {
    const z = zombies[i];
    if (!z || visited[i] || !canCluster(z)) continue;
    visited[i] = 1;
    const comp = [i];
    for (let qi = 0; qi < comp.length; qi++) {
      forHordeNeighbors(comp[qi], PACK_FORM_LINK, (j, o) => {
        if (!visited[j] && canCluster(o)) {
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
  //    nearby independent pack (respecting hordeCooldown). Excited/hunting packs
  //    latch on from slightly farther out so stampedes snowball smoothly.
  if (hordes.length) {
    for (const pk of packs) {
      if (pk.horde || pk.hordeCooldown > 0 || packAliveCount(pk) < PACK_MIN) continue;
      const maxLink = (pk.state === 'aggressive' || pk.roamKind === 'commotion')
        ? HORDE_AGGRO_LINK_DIST : HORDE_LINK_DIST;
      let bestH = null, bestD = maxLink;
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

  // 6) Spontaneous Horde formation:
  //    - Active chases (any aggressive pack in the cluster): 3+ packs ignite immediately.
  //    - Idle packs crowding together: require HORDE_IDLE_MIN_PACKS staying crowded for
  //      HORDE_IGNITE_PRESSURE (~5 s), spaced well apart in time (HORDE_IGNITE_COOLDOWN
  //      + post-dissipation breather) AND in space (HORDE_MIN_SPREAD_DIST from any
  //      active or dissipating horde) so swells feel spread out with time to re-scatter.
  const freePacks = packs.filter((pk) => !pk.horde && pk.hordeCooldown <= 0 && packAliveCount(pk) >= PACK_MIN);
  const fn = freePacks.length;
  const naturalHordesCount = hordes.filter((h) => !h.debug && h.natural).length;
  if (fn >= HORDE_MIN_PACKS) {
    const parent = new Int32Array(fn);
    for (let i = 0; i < fn; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    const pkIdx = new Map();
    freePacks.forEach((pk, i) => pkIdx.set(pk, i));
    for (let a = 0; a < fn; a++) {
      for (let b = a + 1; b < fn; b++) {
        const d = Math.hypot(freePacks[a].cx - freePacks[b].cx, freePacks[a].cz - freePacks[b].cz);
        const linkR = (freePacks[a].state === 'aggressive' || freePacks[b].state === 'aggressive')
          ? HORDE_AGGRO_LINK_DIST : HORDE_LINK_DIST;
        if (d <= linkR) union(a, b);
      }
    }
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
    let naturalFormedThisTick = 0;
    for (const arr of groups.values()) {
      const anyAggro = arr.some((pk) => pk.state === 'aggressive');
      if (anyAggro) {
        if (arr.length >= HORDE_MIN_PACKS) {
          formHordeFromPacks(arr, { natural: true, debug: false });
        }
        continue;
      }
      if (arr.length >= HORDE_IDLE_MIN_PACKS) {
        let maxP = 0, gcx = 0, gcz = 0;
        for (const pk of arr) {
          pk.hordePressure = (pk.hordePressure || 0) + HORDE_TICK;
          if (pk.hordePressure > maxP) maxP = pk.hordePressure;
          gcx += pk.cx; gcz += pk.cz;
        }
        gcx /= arr.length; gcz /= arr.length;
        // Enforce spatial separation from every active or dissipating horde.
        let farEnough = true;
        for (const h of hordes) {
          if (hordeAliveCount(h) <= 0) continue;
          if (Math.hypot(h.cx - gcx, h.cz - gcz) < HORDE_MIN_SPREAD_DIST) {
            farEnough = false; break;
          }
        }
        if (farEnough
          && maxP >= HORDE_IGNITE_PRESSURE
          && hordeIgniteCooldown <= 0
          && (naturalHordesCount + naturalFormedThisTick) < HORDE_MAX_NATURAL) {
          for (const pk of arr) pk.hordePressure = 0;
          formHordeFromPacks(arr, { natural: true, debug: false });
          hordeIgniteCooldown = HORDE_IGNITE_COOLDOWN;
          naturalFormedThisTick++;
        }
      } else {
        for (const pk of arr) pk.hordePressure = Math.max(0, (pk.hordePressure || 0) - HORDE_TICK * 0.7);
      }
    }
  } else {
    for (const pk of freePacks) pk.hordePressure = Math.max(0, (pk.hordePressure || 0) - HORDE_TICK);
  }
}

function updateHordeOrganization(dt) {
  if (hordeIgniteCooldown > 0) hordeIgniteCooldown = Math.max(0, hordeIgniteCooldown - dt);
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

let stealthHudT = 0;
function updateStealthHUD(dt = 0.1) {
  if (TEST_MODE || !soundFill || !interestFill) return;
  stealthHudT -= dt;
  if (stealthHudT > 0) return;
  stealthHudT = 0.10;
  const pct = Math.round(Math.max(0, Math.min(1, soundLevel)) * 100);
  let sTxt = 'QUIET';
  if (stance === 'prone') sTxt = 'PRONE';
  else if (stance === 'crouch') sTxt = 'CROUCHING';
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
    z.senseTimer = 0.20 + rand() * 0.08;
    const isAlert = z.state !== 'idle';
    const visRange = isAlert ? 15.0 : 10.0;
    const res = zombieCanSeePlayer(z, visRange, isAlert);
    const canSee = (TEST_MODE && !testBaitActive) ? false : res.saw;
    const dist = res.dist;
    z.sawPlayer = canSee;
    z.nearestDist = dist;
    z.nearestY = z.y || 0;
    // Sheep-like commotion response for lone zombies: drift toward passing
    // stampedes and get swept into chasing packs. Fatigued/migrating loners
    // ignore calm sweeping hordes so they finish re-scattering, but active
    // player hunts still rouse them immediately.
    if (z.state === 'idle' && !canSee) {
      const hit = findStrongestCommotion(z.x, z.y || 0, z.z, null, (z.recruitCooldown || 0) <= 0);
      if (hit && hit.dist < hit.src.radius * 0.9) {
        const { src, dist: cd, pull } = hit;
        const lead = Math.min(6, Math.max(2, cd * 0.25));
        const pt = clampToMap(src.x + src.dirX * lead, src.z + src.dirZ * lead, 1.0);
        z.commotionX = pt.x; z.commotionZ = pt.z;
        z.commotionY = src.y < -0.9 ? src.y : 0;
        z.commotionT = 1.6;
        z.commotionPull = Math.max(0.35, pull);
        if (src.hunting) {
          z.recruitCooldown = 0;
          z.migrateT = 0; z.migrateX = NaN; z.migrateZ = NaN;
          z.loiterT = 0;
        }
        if (src.hunting && cd < 11.5) {
          z.lastSeenX = src.lastSeenX; z.lastSeenY = src.lastSeenY; z.lastSeenZ = src.lastSeenZ;
          z.lastVelX = src.lastVelX; z.lastVelZ = src.lastVelZ;
          z.alertT = Math.max(z.alertT, 4.5);
          setZombieState(z, 'intrigued');
        }
      }
    }
  }
  if (z.commotionT > 0) z.commotionT = Math.max(0, z.commotionT - dt);
  if (z.state === 'idle') {
    if (z.alertT > 0 || z.sawPlayer) {
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
      setZombieState(z, 'intrigued');
    }
  } else if (z.state === 'intrigued') {
    if (z.sawPlayer) {
      z.interest = Math.min(1, (z.interest || 0) + dt * 0.36);
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
    } else if (z.alertT > 0) z.interest = Math.min(1, (z.interest || 0) + dt * 0.08);
    else z.interest = Math.max(0, (z.interest || 0) - dt * 0.30);
    if (z.stateT > 0.85 && z.sawPlayer && (z.nearestDist < 5.0 || (z.interest || 0) >= 0.72)) {
      setZombieState(z, 'aggressive');
      z.searchT = 0;
      if (z.nearestDist < 22) playZombieGroan(Math.max(4, z.nearestDist * 0.4), 0.35);
    } else if (!z.sawPlayer && z.alertT <= 0 && z.stateT > 3.2) {
      setZombieState(z, 'idle');
    }
  } else if (z.state === 'aggressive') {
    if (z.sawPlayer) {
      z.loseT = 0; z.interest = 1; z.searchT = 0;
      z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
      const vk = 1 - Math.exp(-5 * dt);
      z.lastVelX += (player.vel.x - z.lastVelX) * vk;
      z.lastVelZ += (player.vel.z - z.lastVelZ) * vk;
    } else {
      z.loseT = (z.loseT || 0) + dt;
      const underground = z.lastSeenY < -0.9;
      const gone = (z.nearestDist > ZOMBIE_GIVEUP_DIST && !underground)
        || (player.pos.y - z.nearestY) > ZOMBIE_GIVEUP_HEIGHT;
      const limit = gone ? ZOMBIE_GIVEUP_TIME : ZOMBIE_SEARCH_TIME;
      if (z.loseT > limit) {
        z.alertT = 0;
        setZombieState(z, 'idle');
      } else {
        z.searchT = (z.searchT || 0) - dt;
        if (z.searchT <= 0) {
          const res = computeSearchGoal(
            z.lastSeenX, z.lastSeenZ, z.lastSeenY,
            z.lastVelX, z.lastVelZ,
            z.lastSeenX - z.x, z.lastSeenZ - z.z,
            z.loseT, z.searchAng, ZOMBIE_SEARCH_RADIUS, 0,
          );
          z.searchGoalX = res.x; z.searchGoalZ = res.z; z.searchGoalY = res.y;
          z.searchAng = res.ang; z.searchT = res.retarget;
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
  const hearV = Math.max(1.8, radius * 0.65);
  for (const zb of zombies) {
    if (zb.dead) continue;
    const pk = zb.pack;
    if (pk) {
      if (pk.horde && seenHordes.has(pk.horde)) continue;
      if (!pk.horde && seenPacks.has(pk)) continue;
    }
    if (Math.abs((zb.y || 0) - noiseY) > hearV) continue;
    const dNoise = Math.hypot(zb.x - x, zb.z - z);
    if (dNoise > radius) continue;
    any = true;
    const dur = opts.duration ?? (pk && pk.horde ? 4.2 : 3.0);
    if (pk) {
      if (pk.horde) {
        seenHordes.add(pk.horde);
        for (const hp of pk.horde.packs) {
          for (const m of hp.zombies) if (!m.dead) {
            m.lastSeenX = x; m.lastSeenZ = z; m.lastSeenY = noiseY;
            m.alertT = Math.max(m.alertT, dur);
          }
        }
        alertHorde(pk.horde, x, z, { ...opts, duration: dur, y: noiseY });
      } else {
        seenPacks.add(pk);
        for (const m of pk.zombies) if (!m.dead) {
          m.lastSeenX = x; m.lastSeenZ = z; m.lastSeenY = noiseY;
          m.alertT = Math.max(m.alertT, dur);
        }
        alertPack(pk, x, z, { ...opts, duration: dur, y: noiseY });
      }
    } else {
      zb.lastSeenX = x; zb.lastSeenZ = z; zb.lastSeenY = noiseY;
      zb.alertT = Math.max(zb.alertT, dur);
      if (opts.aggressive) setZombieState(zb, 'aggressive');
      else if (zb.state === 'idle') setZombieState(zb, 'intrigued');
      else if (zb.state === 'aggressive' && dNoise < radius * 0.75) { zb.loseT = Math.min(zb.loseT, 1.5); zb.searchT = 0; }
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
  hordeIgniteCooldown = 0;
  densityTimer = 0;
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
  const fixedPop = world.defaultZombies > 0 ? world.defaultZombies : 0;
  return {
    scale,
    ambientTarget: fixedPop || Math.round(18 + scale * 38),
    maxAlive: fixedPop ? fixedPop + 60 : Math.round(64 + scale * 96),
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
    const occluded = !hasLOS(c.x, c.z, player.pos.x, player.pos.z, 0, player.pos.y);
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

function spawnLonersAt(cx, cz, count, opts = {}) {
  let made = 0, attempts = 0;
  while (made < count && attempts < count * 22 + 20) {
    attempts++;
    const a = rand() * Math.PI * 2;
    const r = 1.5 + rand() * 8.5;
    const pt = clampToMap(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 1.0);
    if (!pointFree(pt.x, pt.z, ZOMBIE_COLLIDE_R + 0.05)) continue;
    if (!zombieSpotFree(pt.x, pt.z, ZOMBIE_SEP_DIST * 0.9)) continue;
    const zb = createZombie(pt.x, pt.z, 100, null);
    if (opts.migrate) {
      startZombieMigration(zb, { recruitCd: 24 + rand() * 18, minDist: 22, maxDist: 95, avoidPlayer: true });
    }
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

  if (world.defaultZombies > 0) {
    // Full living town population (e.g. 1,000 zombies on market-town) with a calm
    // 30 s window on the rooftop before the first organic storm gathers.
    director.swellCooldown = 75 + rand() * 35;
    populateTownZombies(world.defaultZombies, { avoidPlayerDist: 10, igniteCooldown: 30.0 });
    respawnPickups();
    updateHUD(true);
    return;
  }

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

let dirScanT = 0, dirAlive = 0, dirLoners = 0, dirCloseAggro = 0, dirHuntingHordes = 0;
function updateDirector(dt) {
  if (TEST_MODE) return;
  const cfg = getDirectorConfig();
  director.phaseT += dt;
  director.ambientT -= dt;
  director.herbRespawnT -= dt;

  // Measure live combat pressure & decay intensity when safe/quiet.
  dirScanT -= dt;
  if (dirScanT <= 0) {
    dirScanT = 0.2;
    let alive = 0, loners = 0, closeAggro = 0, huntingHordes = 0;
    const px = player.pos.x, pz = player.pos.z;
    for (const z of zombies) {
      if (z.dead) continue;
      alive++;
      if (!z.pack) loners++;
      if (z.state === 'aggressive') {
        const dx = z.x - px, dz = z.z - pz;
        if (dx * dx + dz * dz < 324) closeAggro++;
      }
    }
    for (const h of hordes) {
      if (h.mode === 'hunting' || h.mode === 'searching') huntingHordes++;
    }
    dirAlive = alive; dirLoners = loners; dirCloseAggro = closeAggro; dirHuntingHordes = huntingHordes;
  }
  const alive = dirAlive, loners = dirLoners, closeAggro = dirCloseAggro, huntingHordes = dirHuntingHordes;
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
    // Maintain ambient roaming packs & scattered singular obstacles out of sight.
    if (director.ambientT > 3.4 && alive < cfg.ambientTarget) {
      const anchor = findHiddenSpawnAnchor(cfg.minSpawnDist, cfg.maxSpawnDist);
      const needLoners = loners < Math.round(cfg.ambientTarget * 0.45);
      if (!needLoners && alive + PACK_MIN <= cfg.ambientTarget && rand() < 0.52) {
        spawnPackAt(anchor.x, anchor.z, 6 + Math.floor(rand() * 3));
      } else {
        spawnLonersAt(anchor.x, anchor.z, 3, { migrate: true });
      }
      updateHUD(true);
    }
    if (director.swellCooldown <= 0 && alive < cfg.maxAlive && hordes.length < 1) {
      const h = spawnDirectorHorde();
      if (h) {
        director.phase = 'sustain';
        director.phaseT = 0;
      } else {
        director.swellCooldown = 18;
      }
    }
  } else if (director.phase === 'sustain') {
    // Let the active horde storm play out; move to breather once it blows over.
    const hordeDone = hordes.length === 0;
    const quietLongEnough = huntingHordes === 0 && director.phaseT > 48;
    const peakHit = director.intensity >= 0.85 && director.phaseT > 28;
    if (hordeDone || quietLongEnough || peakHit) {
      director.phase = 'relax';
      director.phaseT = 0;
      director.relaxDur = 36 + rand() * 24;
    }
  } else if (director.phase === 'relax') {
    // During post-horde breather, gently trickle lone zombies from hidden alleys
    // toward sparse sectors so the town gradually repopulates after the quiet wake.
    if (director.ambientT > 3.4 && director.phaseT > 14 && alive < cfg.ambientTarget && loners < Math.round(cfg.ambientTarget * 0.4)) {
      const anchor = findHiddenSpawnAnchor(cfg.minSpawnDist, cfg.maxSpawnDist);
      spawnLonersAt(anchor.x, anchor.z, 2, { migrate: true });
      updateHUD(true);
    }
    if (director.herbRespawnT <= 0) {
      respawnPickups();
      director.herbRespawnT = 55;
    }
    if (director.phaseT >= director.relaxDur && director.intensity < 0.45) {
      director.phase = 'build';
      director.phaseT = 0;
      director.swellCooldown = 65 + rand() * 40;
    }
  }
}

function damageZombie(z, amount, dirX, dirZ, knock = 3.6) {
  z.hp -= amount * (0.9 + rand() * 0.3);
  z.flashT = 0.14;
  z.painT = 0.3;
  z._lastHitX = dirX; z._lastHitZ = dirZ; z._lastHitKnock = knock;
  if (z.attackTimer > 0) { z.attackTimer = 0; z.attackHitDone = true; } // pain interrupts the lunge
  z.kvx += dirX * knock;
  z.kvz += dirZ * knock;
  if (z._rig && !z.dead) {
    const fx = Math.sin(z.face || 0), fz = Math.cos(z.face || 0);
    const lx = Math.cos(z.face || 0), lz = -Math.sin(z.face || 0);
    const hitFwd = dirX * fx + dirZ * fz;
    const hitSide = dirX * lx + dirZ * lz;
    const kickMul = knock > 5 ? 1.45 : 1.0;
    z._rig.stumblePitch = THREE.MathUtils.clamp(hitFwd * 0.62 * kickMul, -0.72, 0.72);
    z._rig.stumbleRoll = THREE.MathUtils.clamp(-hitSide * 0.56 * kickMul + (rand() - 0.5) * 0.28, -0.72, 0.72);
    z._rig.stumbleT = 0.45 + (knock > 5 ? 0.26 : 0);
    z._rig.squash = -0.18 * kickMul;
  }
  if (!z.dead) {
    z.alertT = 8;
    z.lastSeenX = player.pos.x; z.lastSeenY = player.pos.y; z.lastSeenZ = player.pos.z;
    z.loseT = 0; z.searchT = 0;
    if (z.pack) alertPack(z.pack, player.pos.x, player.pos.z, { aggressive: true, duration: 8, y: player.pos.y });
    else setZombieState(z, 'aggressive');
  }
  const bloodCols = [0x8f1d12, 0xa82514, 0x6e130c, 0xbf3520];
  burst(z.x + dirX * 0.35, (z.y || 0) + 1.18, z.z + dirZ * 0.35, 18, bloodCols, 2.6, 0.7, 7.5, 1.8);
  burst(z.x, (z.y || 0) + 0.9, z.z, 6, bloodCols, 1.2, 0.5, 7, 0.8);
  hitT = 0.14;
  const killed = z.hp <= 0 && !z.dead;
  if (!killed && !z.dead && !z.isCrawler && !z.ladderRole && z.hp > 0 && z.hp <= z.maxHp * 0.36) {
    if (z.hp <= z.maxHp * 0.24 || (knock > 5 && rand() < 0.75) || rand() < 0.55) {
      z.isCrawler = true;
    }
  }
  hitmarker.style.color = killed ? '#ff5040' : '#ffffff';
  // Record combat disruption on any pyramid this zombie is helping build or climb,
  // and let heavy kicks/hits knock climbers or elevated base zombies off the pile.
  if (z.ladderRole && z.ladderH) {
    const ly = z.ladderH;
    if (killed || knock >= 5.5 || z.hp <= z.maxHp * 0.5) {
      if (ly.recentLosses) ly.recentLosses.push(elapsed);
    }
    if (!killed && knock >= 6.5 && (z.ladderRole === 'climb' || (z.ladderSlot >= 0 && ly.slotPositions[z.ladderSlot]?.row > 0))) {
      releaseLadderRole(z, false, true);
    }
  }
  if (z.bridgeRole && z.bridgeH) {
    const br = z.bridgeH;
    if (killed || knock >= 5.5 || z.hp <= z.maxHp * 0.5) {
      if (br.recentLosses) br.recentLosses.push(elapsed);
    }
    if (!killed && knock >= 6.0) {
      releaseBridgeRole(z, true);
    }
  }
  if (z.poleClimb) {
    z.poleClimb = null;
    z.poleCd = 2.0;
    z.fallVy = -1.6;
  }
  if (z.ropeCrawl) {
    // Hit on a tightrope -> knock zombie right off the rope into the alley!
    z.ropeCrawl = null;
    z.ropeCd = 2.0;
    z.fallVy = -1.6;
  }
  if (killed) {
    z.dead = true;
    z.deathT = 0;
    if (z.ladderRole) {
      if (z.ladderRole === 'base' && z.ladderH && z.ladderSlot >= 0 && z.ladderH.baseSlots[z.ladderSlot]?.zombie === z) {
        z.ladderH.baseSlots[z.ladderSlot] = null;
      }
      z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
    }
    if (z.bridgeRole) {
      if (z.bridgeRole === 'span' && z.bridgeH && z.bridgeSlot >= 0 && z.bridgeH.spanSlots[z.bridgeSlot]?.zombie === z) {
        z.bridgeH.spanSlots[z.bridgeSlot] = null;
      }
      z.bridgeRole = null; z.bridgeSlot = -1; z.bridgeH = null; z.bridgeT = 0;
    }
    if (z.hop) {
      // Preserve mid-air leap velocity into the ragdoll when blasted out of the air!
      const hDur = Math.max(0.2, z.hop.dur || 0.45);
      z.vx = (z.hop.ex - z.hop.sx) / hDur;
      z.vz = (z.hop.ez - z.hop.sz) / hDur;
      const u = Math.min(1, z.hop.t / hDur);
      z.fallVy = ((z.hop.ey - z.hop.sy) + 4 * z.hop.arcH * (1 - 2 * u)) / hDur;
      z.hop = null;
    }
    initZombieRagdoll(z, dirX, dirZ, knock);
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
  // Getting swiped while balancing/hanging on a tightrope knocks you off!
  if (ropeWalk || ropeHang) {
    const rObj = (ropeWalk && ropeWalk.rope) || (ropeHang && ropeHang.rope);
    ropeWalk = null; ropeHang = null;
    if (rObj) setRopeCooldown(rObj, 0.75);
    onGround = false;
    player.vel.y = Math.max(player.vel.y, 1.4);
  }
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

function updateZombieSprite(z) {
  z.renderFlash = z.flashT > 0;
  z.renderY = z.y || 0;
}

function updateZombie(z, dt, idx = -1) {
  if (z.dead) {
    z.hop = null;
    z.ropeCrawl = null;
    z.poleClimb = null;
    if (z.ladderRole) {
      z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
    }
    if (z.bridgeRole) {
      z.bridgeRole = null; z.bridgeSlot = -1; z.bridgeH = null; z.bridgeT = 0;
    }
    if (!z._ragdoll) initZombieRagdoll(z, z._lastHitX || 0, z._lastHitZ || 0, z._lastHitKnock || 2.5);
    if (z._ragdoll.asleep) return;
    z.deathT += dt;
    stepZombieRagdoll(z, dt);
    z.renderFlash = false;
    z.renderY = z.y || 0;
    return;
  }

  const pk = z.pack;
  const h = pk ? pk.horde : null;
  const ly = h && z.ladderH && h.ladders && h.ladders.includes(z.ladderH) ? z.ladderH : null;
  if (z.ladderRole && !ly) {
    z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
  }
  const br = h && z.bridgeH && h.bridges && h.bridges.includes(z.bridgeH) ? z.bridgeH : null;
  if (z.bridgeRole && !br) {
    releaseBridgeRole(z, true);
  }

  // --- living rooftop ant-bridge span: crawl out along chain, lock horizontally across void ---
  if (z.bridgeRole === 'span' && br) {
    const slot = br.spanSlots[z.bridgeSlot];
    if (slot && slot.zombie === z) {
      z.flashT = Math.max(0, z.flashT - dt);
      z.painT = 0;
      if (!slot.locked) {
        z.bridgeT += dt;
        const dur = Math.max(0.45, z.bridgeDur || 0.9);
        const p = Math.min(1, z.bridgeT / dur);
        const sm = (v) => v * v * (3 - 2 * v);
        if (p < 0.22) {
          const q = sm(p / 0.22);
          z.x = z.bridgeSX + (br.pAx - z.bridgeSX) * q;
          z.z = z.bridgeSZ + (br.pAz - z.bridgeSZ) * q;
          z.y = z.bridgeSY + (br.pAy + 0.16 - z.bridgeSY) * q;
        } else {
          const q = sm((p - 0.22) / 0.78);
          const tCur = slot.t * q;
          const sag = Math.sin(tCur * Math.PI) * br.sagMax;
          const tanX = -br.dirZ, tanZ = br.dirX;
          z.x = br.pAx + (br.pBx - br.pAx) * tCur + tanX * slot.lat * q;
          z.z = br.pAz + (br.pBz - br.pAz) * tCur + tanZ * slot.lat * q;
          z.y = br.pAy + (br.pBy - br.pAy) * tCur - sag + 0.16 + (1 - q) * 0.18;
        }
        if (p >= 1) {
          slot.locked = true;
          z.x = slot.x; z.y = slot.y; z.z = slot.z;
          burst(slot.x, slot.y, slot.z, 3, [0x9a8a72, 0x7d6c56], 0.8, 0.35, 3, 0.3);
        }
      } else {
        const ph = z.bridgePhase || 0;
        const sway = Math.sin(elapsed * 2.4 + ph) * 0.035 * Math.sin(slot.t * Math.PI);
        const loadDip = (br.crossLoad || 0) * 0.08 * Math.sin(slot.t * Math.PI);
        const tanX = -br.dirZ, tanZ = br.dirX;
        z.x = slot.x + tanX * sway;
        z.y = slot.y - loadDip + Math.sin(elapsed * 3.8 + ph) * 0.015;
        z.z = slot.z + tanZ * sway;
      }
      z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0; z.curSpeed = 0;
      z.attackTimer = 0; z.attackHitDone = true;
      z.face += angleDiff(slot.face, z.face) * Math.min(1, dt * 8);
      z.state = 'aggressive';
      z.animT += dt * (slot.locked ? 1.4 : 2.8);
      updateZombieSprite(z);
      return;
    }
    releaseBridgeRole(z, true);
  }

  // --- living rooftop ant-bridge crosser: lumber heavily across teammates' backs ---
  if (z.bridgeRole === 'cross' && br) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = 0;
    z.bridgeT += dt;
    const dur = Math.max(1.4, z.bridgeDur || 2.6);
    const p = Math.min(1, z.bridgeT / dur);
    const sm = (u) => u * u * (3 - 2 * u);
    const tanX = -br.dirZ, tanZ = br.dirX;
    const ph = z.bridgePhase || 0;
    let px, py, pz;
    if (p < 0.14) {
      const q = sm(p / 0.14);
      px = z.bridgeSX + (br.pAx - z.bridgeSX) * q;
      py = z.bridgeSY + (br.pAy + 0.36 - z.bridgeSY) * q;
      pz = z.bridgeSZ + (br.pAz - z.bridgeSZ) * q;
    } else if (p < 0.86) {
      const t = (p - 0.14) / 0.72;
      const sag = Math.sin(t * Math.PI) * br.sagMax;
      const sway = Math.sin(t * Math.PI * 5 + ph) * 0.14;
      px = br.pAx + (br.pBx - br.pAx) * t + tanX * sway;
      pz = br.pAz + (br.pBz - br.pAz) * t + tanZ * sway;
      py = br.pAy + (br.pBy - br.pAy) * t - sag + 0.44 + Math.abs(Math.sin(t * Math.PI * 6 + ph)) * 0.05;
    } else {
      const q = sm((p - 0.86) / 0.14);
      px = br.pBx + (br.endX - br.pBx) * q;
      pz = br.pBz + (br.endZ - br.pBz) * q;
      py = (br.pBy + 0.36) + (br.endY - (br.pBy + 0.36)) * q;
    }
    z.x = px; z.y = py; z.z = pz;
    z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0; z.curSpeed = 0;
    z.attackTimer = 0; z.attackHitDone = true;
    const faceTarget = Math.atan2(br.dirX, br.dirZ);
    z.face += angleDiff(faceTarget, z.face) * Math.min(1, dt * 8);
    if (p < 1) {
      z.state = 'aggressive';
      z.animT += dt * 3.0;
      updateZombieSprite(z);
      return;
    }
    z.x = br.endX; z.y = br.endY; z.z = br.endZ;
    if (br.crossArrivals) br.crossArrivals.push(elapsed);
    z.bridgeRole = null; z.bridgeSlot = -1; z.bridgeH = null; z.bridgeT = 0;
    z.bridgeCd = 1.4;
    burst(br.endX, br.endY + 0.1, br.endZ, 4, [0x9a8a72, 0x7d6c56], 1.1, 0.4, 3.5, 0.4);
  }

  // --- rooftop / small-gap parabolic hop ---
  if (z.hop) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = Math.max(0, z.painT - dt);
    const hp = z.hop;
    hp.t += dt;
    const u = Math.min(1, hp.t / Math.max(0.2, hp.dur));
    z.x = hp.sx + (hp.ex - hp.sx) * u;
    z.z = hp.sz + (hp.ez - hp.sz) * u;
    z.y = hp.sy + (hp.ey - hp.sy) * u + 4 * u * (1 - u) * hp.arcH;
    z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.fallVy = 0;
    const faceT = Math.atan2(hp.ex - hp.sx, hp.ez - hp.sz);
    z.face += angleDiff(faceT, z.face) * Math.min(1, dt * 12);
    if (u < 1) {
      z.state = 'aggressive';
      z.animT += dt * 2.6;
      updateZombieSprite(z);
      return;
    }
    z.x = hp.ex; z.y = hp.ey; z.z = hp.ez;
    z.hop = null;
    z.hopCd = ZOMBIE_HOP_CD;
    if (z._rig) z._rig.landSquash = -0.20;
    burst(hp.ex, hp.ey + 0.08, hp.ez, 4, [0x9a8a72, 0x7d6c56], 1.1, 0.35, 3.5, 0.4);
  }

  // --- rising 3D mound base stack: physically clamber up lower tiers, then brace ---
  if (z.ladderRole === 'base' && ly) {
    const slot = ly.baseSlots[z.ladderSlot];
    if (slot && slot.zombie === z) {
      z.flashT = Math.max(0, z.flashT - dt);
      z.painT = 0;
      const tanX = -ly.inwardZ, tanZ = ly.inwardX;
      if (!slot.locked) {
        z.ladderT += dt;
        const dur = Math.max(0.6, z.ladderDur || 1.4);
        const p = Math.min(1, z.ladderT / dur);
        const sm = (u) => u * u * (3 - 2 * u);
        if (slot.row === 0 || ly.isOpenAir) {
          const u = sm(p);
          z.x = z.ladderSX + (slot.x - z.ladderSX) * u;
          z.z = z.ladderSZ + (slot.z - z.ladderSZ) * u;
          z.y = z.ladderSY + (slot.y - z.ladderSY) * u;
        } else {
          // Physically crawl up the sloped outer face of the existing mound.
          const footOut = (ly.footOut || 1.5) + slot.row * 0.08;
          const fx = ly.anchorX + tanX * (slot.lat * 0.85) - ly.inwardX * footOut;
          const fz = ly.anchorZ + tanZ * (slot.lat * 0.85) - ly.inwardZ * footOut;
          if (p < 0.24) {
            const q = sm(p / 0.24);
            z.x = z.ladderSX + (fx - z.ladderSX) * q;
            z.z = z.ladderSZ + (fz - z.ladderSZ) * q;
            z.y = z.ladderSY + (ly.baseY - z.ladderSY) * q;
          } else {
            const q = sm((p - 0.24) / 0.76);
            const bow = Math.sin(q * Math.PI) * 0.42;
            const sway = Math.sin(q * Math.PI * 3 + (z.ladderPhase || 0)) * 0.14;
            z.x = fx + (slot.x - fx) * q - ly.inwardX * bow + tanX * sway;
            z.z = fz + (slot.z - fz) * q - ly.inwardZ * bow + tanZ * sway;
            z.y = ly.baseY + (slot.y - ly.baseY) * q;
          }
        }
        if (p >= 1) {
          slot.locked = true;
          z.x = slot.x; z.y = slot.y; z.z = slot.z;
          burst(slot.x, slot.y + 0.18, slot.z, 4, [0x9a8a72, 0x7d6c56], 1.1, 0.45, 3.5, 0.45);
          if (slot.row > (ly.highestTier ?? -1)) {
            ly.highestTier = slot.row;
            const dP = Math.hypot(player.pos.x - ly.anchorX, player.pos.z - ly.anchorZ);
            if (!DEMO && !TEST_MODE && dP < 42) {
              sfx.moundRise(slot.row / Math.max(1, ly.layers - 1), dP);
            }
            burst(ly.anchorX, slot.y + 0.35, ly.anchorZ, 8, [0x9a8a72, 0x6f6250], 1.5, 0.65, 3.8, 0.7);
          }
        }
      } else {
        // Locked in the mound: living, out-of-phase writhing/straining upward.
        const ph = z.ladderPhase || 0;
        const sway = Math.sin(elapsed * 2.1 + ph) * 0.055;
        const heave = Math.sin(elapsed * 1.65 + ph * 1.3) * 0.045;
        const k = 1 - Math.exp(-8 * dt);
        z.x += (slot.x + tanX * sway - z.x) * k;
        z.z += (slot.z + tanZ * sway - z.z) * k;
        z.y += (slot.y + heave - z.y) * k;
      }
      z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0; z.curSpeed = 0;
      z.attackCd = Math.max(0, (z.attackCd || 0) - dt);
      if (z.attackTimer > 0) z.attackTimer = Math.max(0, z.attackTimer - dt);
      // On an open-air spire under a tightrope/pole, upper-tier locked zombies actively
      // reach up & swipe at the player overhead!
      if (ly.isOpenAir && slot.locked && slot.row >= ly.layers - 2) {
        const dP = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
        const dyP = Math.abs(player.pos.y - z.y);
        if (dP < 1.95 && dyP < 2.05 && z.attackCd <= 0) {
          z.attackTimer = 0.5;
          z.attackCd = 1.25 + rand() * 0.4;
          damagePlayer(11, z.x, z.z);
        }
        z.face += angleDiff(Math.atan2(player.pos.x - z.x, player.pos.z - z.z), z.face) * Math.min(1, dt * 6);
      } else {
        z.attackTimer = 0; z.attackHitDone = true;
        z.face += angleDiff(slot.face, z.face) * Math.min(1, dt * 6);
      }
      z.animT += dt * (slot.locked ? 1.6 : 2.8);
      updateZombieSprite(z, 'walk', Math.floor(z.animT) % 6, dt, slot.locked ? 0.5 : 1.0);
      return;
    }
    releaseLadderRole(z, false, true);
  }

  // --- rising mound climber: haul heavily up the sloped ramp of bodies and heave over eave ---
  if (z.ladderRole === 'climb' && ly) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = 0;
    z.ladderT += dt;
    const dur = Math.max(1.2, z.ladderDur || 3.2);
    const p = Math.min(1, z.ladderT / dur);
    const sm = (u) => u * u * (3 - 2 * u);
    const tanX = -ly.inwardZ, tanZ = ly.inwardX;
    const ph = z.ladderPhase || 0;
    const toeOut = (ly.footOut || 1.5) + 0.35;
    const toeX = ly.anchorX - ly.inwardX * toeOut + tanX * Math.sin(ph) * 0.45;
    const toeZ = ly.anchorZ - ly.inwardZ * toeOut + tanZ * Math.sin(ph) * 0.45;
    let px, py, pz;
    if (p < 0.16) {
      const q = sm(p / 0.16);
      px = z.ladderSX + (toeX - z.ladderSX) * q;
      py = z.ladderSY + (ly.baseY - z.ladderSY) * q;
      pz = z.ladderSZ + (toeZ - z.ladderSZ) * q;
    } else if (p < 0.78) {
      // Crawl up the angled outer surface of the 3D buttress toward the eave.
      const q = sm((p - 0.16) / 0.62);
      const sway = Math.sin(q * Math.PI * 4 + ph) * 0.16;
      const bow = Math.sin(q * Math.PI) * 0.38;
      px = toeX + (ly.climbX - toeX) * q - ly.inwardX * bow + tanX * sway;
      pz = toeZ + (ly.climbZ - toeZ) * q - ly.inwardZ * bow + tanZ * sway;
      const topY = ly.landY + 0.22;
      py = ly.baseY + (topY - ly.baseY) * q;
    } else {
      // Heavy heave over the roof eave lip onto the roof surface.
      const q = sm((p - 0.78) / 0.22);
      px = ly.climbX + (ly.landX - ly.climbX) * q;
      pz = ly.climbZ + (ly.landZ - ly.climbZ) * q;
      py = (ly.landY + 0.22) - 0.22 * q;
    }
    z.x = px; z.y = py; z.z = pz;
    z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.steerX = 0; z.steerZ = 0; z.curSpeed = 0;
    z.attackCd = Math.max(0, (z.attackCd || 0) - dt);
    if (ly.isOpenAir) {
      const dP = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
      const dyP = Math.abs(player.pos.y - z.y);
      if (dP < 1.95 && dyP < 2.05 && z.attackCd <= 0) {
        z.attackTimer = 0.5;
        z.attackCd = 1.2 + rand() * 0.35;
        damagePlayer(11, z.x, z.z);
      }
      z.face += angleDiff(Math.atan2(player.pos.x - z.x, player.pos.z - z.z), z.face) * Math.min(1, dt * 7);
    } else {
      z.attackTimer = 0; z.attackHitDone = true;
      const faceTarget = Math.atan2(ly.inwardX, ly.inwardZ);
      z.face += angleDiff(faceTarget, z.face) * Math.min(1, dt * 7);
    }
    if (p < 1) {
      z.state = 'aggressive';
      z.animT += dt * 2.5;
      updateZombieSprite(z, 'walk', Math.floor(z.animT) % 6, dt, 0.9);
      return;
    }
    if (ly.isOpenAir) {
      // Spire climber lunged at the top -> tumble cleanly back off the cone so fresh climbers cycle up.
      releaseLadderRole(z, false, true);
      z.fallVy = -1.2;
      return;
    }
    z.x = ly.landX; z.y = ly.landY; z.z = ly.landZ;
    if (ly.climbArrivals) ly.climbArrivals.push(elapsed);
    z.ladderRole = null; z.ladderSlot = -1; z.ladderH = null; z.ladderT = 0;
    z.climbCd = 1.6;
    burst(ly.landX, ly.landY + 0.1, ly.landZ, 5, [0x9a8a72, 0x7d6c56], 1.2, 0.45, 4, 0.5);
  }

  // --- pole shimmy: grapple up flag/lamp/torch pole and bite the player's feet! ---
  if (z.poleClimb) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = Math.max(0, z.painT - dt);
    z.attackCd = Math.max(0, (z.attackCd || 0) - dt);
    if (z.attackTimer > 0) z.attackTimer = Math.max(0, z.attackTimer - dt);
    const pc = z.poleClimb;
    const pole = pc.pole;
    if (!pole || pole.toppled || !isPlayerOnPole(pole)) {
      z.poleClimb = null;
      z.poleCd = 1.4;
      z.fallVy = -1.0;
      return;
    }
    const maxY = Math.min(pole.baseY + pole.h - 0.55, player.pos.y - 0.45);
    if (pc.y < maxY) {
      pc.y = Math.min(maxY, pc.y + 0.62 * dt);
    }
    const hugR = (pole.r || 0.25) + 0.22;
    z.x = pole.x + Math.cos(pc.ang) * hugR;
    z.z = pole.z + Math.sin(pc.ang) * hugR;
    z.y = pc.y;
    z.vx = 0; z.vz = 0; z.kvx = 0; z.kvz = 0; z.fallVy = 0;
    z.face = Math.atan2(pole.x - z.x, pole.z - z.z);
    const dP = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
    if (dP < 1.65 && Math.abs(player.pos.y - z.y) < 1.85 && z.attackCd <= 0) {
      z.attackTimer = 0.5;
      z.attackCd = 1.15 + rand() * 0.35;
      damagePlayer(11, z.x, z.z);
      if (!PLAYER_INVINCIBLE && flagSwing && flagSwing.flag === pole.flag) {
        flagSwing = null; flagCooldownT = 0.65; flagCooldownObj = pole.flag;
      }
    }
    z.state = 'aggressive';
    z.animT += dt * 2.4;
    updateZombieSprite(z);
    return;
  }

  // --- tightrope zombie shuffle: slowly creep along a rope toward a rope-walking player ---
  if (z.ropeCrawl) {
    z.flashT = Math.max(0, z.flashT - dt);
    z.painT = Math.max(0, z.painT - dt);
    z.attackCd = Math.max(0, (z.attackCd || 0) - dt);
    if (z.attackTimer > 0) z.attackTimer = Math.max(0, z.attackTimer - dt);
    const rc = z.ropeCrawl;
    const rope = rc.rope;
    const activeRope = (ropeWalk && ropeWalk.rope) || (ropeHang && ropeHang.rope) || null;
    const targetS = activeRope === rope
      ? ((ropeWalk && ropeWalk.s) ?? (ropeHang && ropeHang.s) ?? rope.length * 0.5)
      : (rc.s < rope.length * 0.5 ? 0 : rope.length);
    const deltaS = targetS - rc.s;
    const dirSign = deltaS >= 0 ? 1 : -1;
    if (Math.abs(deltaS) > 0.85) {
      rc.s = THREE.MathUtils.clamp(rc.s + dirSign * 0.85 * dt, 0, rope.length);
    }
    const pt = ropePoint(rope, rc.s);
    const hVec = ropeUnitH(rope);
    z.x = pt.x; z.y = pt.y + 0.05; z.z = pt.z;
    z.vx = hVec.x * dirSign * 0.8; z.vz = hVec.z * dirSign * 0.8;
    z.kvx = 0; z.kvz = 0; z.fallVy = 0;
    const faceT = Math.atan2(hVec.x * dirSign, hVec.z * dirSign);
    z.face += angleDiff(faceT, z.face) * Math.min(1, dt * 6);
    // Swipe at player on the rope!
    const dP = Math.hypot(player.pos.x - z.x, player.pos.z - z.z);
    if (dP < 1.75 && Math.abs(player.pos.y - z.y) < 1.9 && z.attackCd <= 0) {
      z.attackTimer = 0.5;
      z.attackCd = 1.15 + rand() * 0.35;
      damagePlayer(11, z.x, z.z);
    }
    // Step back off the rope if player left it and we reached an endpoint
    if (activeRope !== rope && (rc.s <= 0.15 || rc.s >= rope.length - 0.15)) {
      z.ropeCrawl = null;
      z.ropeCd = 1.6;
      return;
    }
    z.state = 'aggressive';
    z.animT += dt * 2.2;
    updateZombieSprite(z);
    return;
  }

  z.flashT = Math.max(0, z.flashT - dt);
  z.painT = Math.max(0, z.painT - dt);
  z.attackCd = Math.max(0, z.attackCd - dt);
  z.alertT = Math.max(0, z.alertT - dt);
  if (z.climbCd > 0) z.climbCd = Math.max(0, z.climbCd - dt);
  if (z.bridgeCd > 0) z.bridgeCd = Math.max(0, z.bridgeCd - dt);
  if (z.hopCd > 0) z.hopCd = Math.max(0, z.hopCd - dt);
  if (z.ropeCd > 0) z.ropeCd = Math.max(0, z.ropeCd - dt);
  if (z.poleCd > 0) z.poleCd = Math.max(0, z.poleCd - dt);
  if (z.shoveT > 0) z.shoveT = Math.max(0, z.shoveT - dt);
  // If the player is on a tightrope, let chasing zombies standing near either rope
  // endpoint step out onto the rope to flank them from both ends!
  const activePlayerRope = (ropeWalk && ropeWalk.rope) || (ropeHang && ropeHang.rope) || null;
  if (activePlayerRope && !z.isCrawler && (z.ropeCd || 0) <= 0 && z.painT <= 0
    && (h || z.state === 'aggressive') && z.y > 1.5) {
    const dA = Math.hypot(z.x - activePlayerRope.a.x, z.z - activePlayerRope.a.z);
    const dB = Math.hypot(z.x - activePlayerRope.b.x, z.z - activePlayerRope.b.z);
    const nearA = dA < 2.3 && Math.abs(z.y - activePlayerRope.a.y) < 1.8;
    const nearB = dB < 2.3 && Math.abs(z.y - activePlayerRope.b.y) < 1.8;
    if (nearA || nearB) {
      let onThisRope = 0;
      for (const o of zombies) if (!o.dead && o.ropeCrawl && o.ropeCrawl.rope === activePlayerRope) onThisRope++;
      if (onThisRope < 3) {
        z.ropeCrawl = { rope: activePlayerRope, s: nearA ? 0.15 : Math.max(0.15, activePlayerRope.length - 0.15) };
        return;
      }
    }
  }
  if (z.shedCooldown > 0) {
    z.shedCooldown = Math.max(0, z.shedCooldown - dt);
    if (z.shedCooldown === 0) z.shedPackId = 0;
  }
  if (z.formCooldown > 0) z.formCooldown = Math.max(0, z.formCooldown - dt);
  if (z.recruitCooldown > 0) z.recruitCooldown = Math.max(0, z.recruitCooldown - dt);
  z.stateT += dt;
  if (!pk) updateSoloMind(z, dt);
  const state = h ? 'aggressive' : (pk ? pk.state : z.state);
  if (z.state !== state) z.state = state;
  if (state !== 'idle') {
    z.recruitCooldown = 0;
    z.migrateT = 0; z.migrateX = NaN; z.migrateZ = NaN;
  }

  const dxP = player.pos.x - z.x, dzP = player.pos.z - z.z;
  const distP = Math.hypot(dxP, dzP);
  const dyP = player.pos.y - z.y;

  // --- attack timing (local hit check per member; pack/horde state drives intent) ---
  if (z.attackTimer > 0) {
    z.attackTimer = Math.max(0, z.attackTimer - dt);
    if (!z.attackHitDone && z.attackTimer <= 0.24) {
      z.attackHitDone = true;
      if (distP < 1.85 && Math.abs(dyP) < 1.8 && hasLOS(z.x, z.z, player.pos.x, player.pos.z, z.y || 0, player.pos.y)) {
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
      z.lookT = 2.6 + rand() * 5.2;
      z.lookTarget = z.face + (rand() - 0.5) * 2.2;
    }
    // Lone idle zombies alternate between pausing as street obstacles and wandering.
    if (!pk) {
      if ((z.loiterT || 0) > 0) {
        z.loiterT -= dt;
        if (z.loiterT <= 0) {
          z.wanderT = 3.5 + rand() * 5.0;
          const a = z.face + (rand() - 0.5) * 2.4;
          z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
        }
      } else {
        z.wanderT -= dt;
        if (z.wanderT <= 0) {
          if (rand() < 0.48) {
            z.loiterT = 3.5 + rand() * 5.5;
          } else {
            z.wanderT = 3.5 + rand() * 5.0;
            const a = rand() * Math.PI * 2;
            z.wanderX = Math.cos(a); z.wanderZ = Math.sin(a);
          }
        }
      }
    }
  }

  // --- desired movement: pack/horde members share a goal, but steer as individuals ---
  let desX = 0, desZ = 0, speed = 0;
  let flowTargetX = player.pos.x, flowTargetZ = player.pos.z;
  let roofBridgeHold = null;
  if (z.painT > 0 || z.attackTimer > 0) {
    speed = 0;
  } else if (state === 'intrigued' || state === 'aggressive') {
    let tx, tz, carrier = null;
    let roofHopStep = null;
    if (h) {
      // Check if this zombie is standing on a rooftop that has an outgoing living ant-bridge!
      let outBridge = null;
      if (z.y > 1.8 && h.bridges && h.bridges.length) {
        for (const b of h.bridges) {
          if (!b || b.collapsing) continue;
          if (z.y > b.fromProfile.wallH - 0.65 && Number.isFinite(roofSurfaceYAt(b.fromProfile, z.x, z.z))) {
            outBridge = b; break;
          }
        }
      }
      if (outBridge) {
        // Surge straight to the rooftop launch edge to link onto or cross the ant bridge!
        tx = outBridge.startX; tz = outBridge.startZ;
        carrier = null;
        roofBridgeHold = outBridge.fromProfile;
      } else {
        const hasLadders = h.ladders && h.ladders.length > 0;
        const zRoof = z.y > 1.8 ? findRoofProfileAt(z.x, z.z, z.y) : null;
        if (zRoof) {
          const ptx = h.sawPlayer ? player.pos.x : h.lastSeenX;
          const ptz = h.sawPlayer ? player.pos.z : h.lastSeenZ;
          const pty = h.sawPlayer ? player.pos.y : h.lastSeenY;
          const targetRoof = pty > 1.8 ? findRoofProfileAt(ptx, ptz, pty) : null;
          if (targetRoof && targetRoof !== zRoof) {
            // Player is on another rooftop: route toward the narrowest hop or bridge edge
            // instead of blindly walking off a corner into the alley!
            const step = findRoofRouteStep(zRoof, targetRoof);
            if (step) {
              tx = step.span.startX; tz = step.span.startZ;
              carrier = null;
              roofBridgeHold = zRoof;
              if (step.kind === 'hop') roofHopStep = step;
            } else {
              tx = ptx; tz = ptz; carrier = null;
            }
          } else {
            tx = ptx; tz = ptz; carrier = null;
          }
        } else if (hasLadders) {
          const targetLy = (pk && pk._targetLadder && !pk._targetLadder.collapsing && h.ladders.includes(pk._targetLadder))
            ? pk._targetLadder
            : pickNearestActiveLadder(h, z.x, z.z);
          if (targetLy) {
            tx = targetLy.footX ?? targetLy.anchorX; tz = targetLy.footZ ?? targetLy.anchorZ;
            carrier = targetLy.flow;
          } else {
            const li = laneIndexForPack(pk);
            const g = getHordeLaneGoal(h, li);
            tx = g.x; tz = g.z;
            carrier = h.lanes[li];
          }
        } else {
          const li = laneIndexForPack(pk);
          const g = getHordeLaneGoal(h, li);
          tx = g.x; tz = g.z;
          carrier = h.lanes[li];
        }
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
    // If this zombie reached a rooftop hop launch point, leap cleanly across to the next roof!
    if (roofHopStep && !z.isCrawler && (z.hopCd || 0) <= 0) {
      const sp = roofHopStep.span;
      const dStart = Math.hypot(sp.startX - z.x, sp.startZ - z.z);
      const dEdge = Math.hypot(sp.pAx - z.x, sp.pAz - z.z);
      if (dStart < 1.35 || dEdge < 1.25) {
        // Spread landings slightly along the eave tangent so a crowd doesn't stack on one pixel
        const tanX = -sp.dirZ, tanZ = sp.dirX;
        const jitter = (rand() - 0.5) * 0.7;
        let lx = sp.endX + tanX * jitter, lz = sp.endZ + tanZ * jitter;
        let ly = roofSurfaceYAt(sp.toProfile, lx, lz);
        if (!Number.isFinite(ly)) { lx = sp.endX; lz = sp.endZ; ly = sp.endY; }
        startZombieHop(z, lx, ly, lz);
        return;
      }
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
      const canReach = Math.abs(dyP) < 1.65 || !huntingNow || !!roofBridgeHold;
      const stopD = roofBridgeHold ? 0.35 : 1.05;
      if (targetDist > stopD) {
        desX = steer.x; desZ = steer.z;
        // Sweeping hordes march steadily; active hunts push full sprint.
        const hordeBoost = h && h.mode === 'sweeping' ? 0.84 : 1.0;
        speed = (canReach ? z.aggressiveSpeed : z.aggressiveSpeed * 0.55) * hordeBoost;
      }
    }
  } else if (state === 'idle') {
    if (pk) {
      if (pk.roamKind === 'rest') {
        // Resting pack mills softly around its centroid instead of marching.
        const rx = pk.cx + Math.cos(z.slotA) * (z.slotR + 0.5) - z.x;
        const rz = pk.cz + Math.sin(z.slotA) * (z.slotR + 0.5) - z.z;
        const rd = Math.hypot(rx, rz);
        if (rd > 2.2) {
          desX = rx / rd; desZ = rz / rd;
          speed = z.intriguedSpeed * 0.28;
        }
      } else {
        const tx = pk.roamGoalX, tz = pk.roamGoalZ;
        flowTargetX = tx; flowTargetZ = tz;
        const steer = steerTowardGoal(z, pk, tx, tz, true);
        const pd = Math.hypot(steer.ptx - z.x, steer.ptz - z.z);
        if (pd > 0.85) {
          desX = steer.x; desZ = steer.z;
          // Packs drawn to excited movement hurry like sheep joining a stampede;
          // post-horde dispersing packs walk briskly out to empty districts;
          // normal idle roaming is a steady zombie shamble.
          const sheepMult = pk.roamKind === 'commotion'
            ? (0.72 + 0.65 * (pk.commotionPull || 0.45))
            : pk.roamKind === 'disperse' ? 0.66 : 0.50;
          speed = z.intriguedSpeed * sheepMult;
        }
      }
    } else if (z.commotionT > 0 && Number.isFinite(z.commotionX)) {
      const tx = z.commotionX, tz = z.commotionZ;
      flowTargetX = tx; flowTargetZ = tz;
      const carrier = getSoloTargetFlow(z, tx, tz, z.commotionY ?? 0);
      const steer = steerTowardGoal(z, carrier, tx, tz, false);
      desX = steer.x; desZ = steer.z;
      speed = z.intriguedSpeed * (0.66 + 0.58 * (z.commotionPull || 0.4));
    } else if ((z.migrateT || 0) > 0 && Number.isFinite(z.migrateX)) {
      // Weary dispersed loner shambling back into an empty/quiet sector (zero
      // Dijkstra cost: direct heading + soft weave + wall-slide detour).
      z.migrateT -= dt;
      const mdx = z.migrateX - z.x, mdz = z.migrateZ - z.z;
      const md = Math.hypot(mdx, mdz);
      if (md < 5.5 || z.migrateT <= 0) {
        z.migrateT = 0; z.migrateX = NaN; z.migrateZ = NaN;
        z.loiterT = 6.0 + rand() * 7.0;
      } else {
        let dirX = mdx / md, dirZ = mdz / md;
        if ((z.migrateDetourT || 0) > 0) {
          z.migrateDetourT = Math.max(0, z.migrateDetourT - dt);
          const sgn = z.migrateDetourSign || 1;
          const tx = -dirZ * sgn, tz = dirX * sgn;
          dirX = dirX * 0.25 + tx * 0.97;
          dirZ = dirZ * 0.25 + tz * 0.97;
        } else {
          const wv = Math.sin(elapsed * 0.55 + (z.weavePhase || 0)) * 0.24;
          const c = Math.cos(wv), s = Math.sin(wv);
          const rx = dirX * c - dirZ * s, rz = dirX * s + dirZ * c;
          dirX = rx; dirZ = rz;
        }
        desX = dirX; desZ = dirZ;
        speed = z.intriguedSpeed * 0.68;
      }
    } else if (!((z.loiterT || 0) > 0)) {
      desX = z.wanderX; desZ = z.wanderZ;
      speed = z.intriguedSpeed * 0.46;
    }
  }

  // Crawlers move at a relentless low drag speed.
  if (z.isCrawler) speed *= 0.52;

  // Per-zombie steering & speed inertia: desired headings and speeds ease into
  // state changes, flow refreshes, and target switches instead of snapping.
  const spdRate = speed > z.curSpeed ? (z.accelRate || 2.1) : 2.7;
  z.curSpeed += (speed - z.curSpeed) * (1 - Math.exp(-spdRate * dt));
  if (desX !== 0 || desZ !== 0) {
    const prevLen = Math.hypot(z.steerX, z.steerZ);
    if (prevLen < 0.05) {
      z.steerX = desX; z.steerZ = desZ;
    } else {
      const sk = 1 - Math.exp(-(pk ? (z.steerRate || 3.2) * 0.78 : (z.steerRate || 3.2)) * dt);
      z.steerX += (desX - z.steerX) * sk;
      z.steerZ += (desZ - z.steerZ) * sk;
      const sl = Math.hypot(z.steerX, z.steerZ);
      if (sl > 0.001) { z.steerX /= sl; z.steerZ /= sl; }
    }
    desX = z.steerX; desZ = z.steerZ;
  } else {
    const dec = Math.exp(-3.5 * dt);
    z.steerX *= dec; z.steerZ *= dec;
  }

  // --- viscous crowd shoulder-bumping & soft flow (spatial hash, O(N)) ---
  // Instead of spring-bouncing like pinballs from 1.6 m away, zombies pack
  // shoulder-to-shoulder (0.88 m), resolve direct overlap with overdamped
  // positional jostling + inelastic velocity damping, and use gentle lateral
  // drift in the 0.88..1.24 m zone so crowds flow thickly around each other.
  let softX = 0, softZ = 0;
  let bumpX = 0, bumpZ = 0;
  let dampVx = 0, dampVz = 0;
  const zKnockSpd = z.shoveT > 0 ? Math.hypot(z.kvx, z.kvz) : 0;
  const zShoveActive = zKnockSpd > 2.4;
  const zKdx = zShoveActive ? z.kvx / zKnockSpd : 0;
  const zKdz = zShoveActive ? z.kvz / zKnockSpd : 0;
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
          if (!o || o.dead || o.ladderRole === 'climb' || o.bridgeRole || o.hop || o.ropeCrawl || o.poleClimb) continue;
          if (Math.abs((o.y || 0) - (z.y || 0)) > 1.5) continue;
          const ox = z.x - o.x, oz = z.z - o.z;
          const od2 = ox * ox + oz * oz;
          if (od2 <= 0.0001 || od2 >= sepR2) continue;
          const od = Math.sqrt(od2);
          const nx = ox / od, nz = oz / od;
          // Bowling-pin crowd shove: a kicked zombie slamming backward into teammates knocks them back too!
          if (zShoveActive && od < 1.05 && o.shoveHitId !== z.shoveHitId) {
            const toOx = -nx, toOz = -nz;
            const align = toOx * zKdx + toOz * zKdz;
            if (align > 0.18) {
              o.shoveHitId = z.shoveHitId;
              const transfer = Math.min(8.2, zKnockSpd * (0.58 + align * 0.28));
              const pDirX = toOx * 0.42 + zKdx * 0.58;
              const pDirZ = toOz * 0.42 + zKdz * 0.58;
              const pLen = Math.hypot(pDirX, pDirZ) || 1;
              const ux = pDirX / pLen, uz = pDirZ / pLen;
              o.kvx += ux * transfer;
              o.kvz += uz * transfer;
              o.painT = Math.max(o.painT, 0.36);
              if (o.attackTimer > 0) { o.attackTimer = 0; o.attackHitDone = true; }
              o.shoveT = Math.max(o.shoveT || 0, z.shoveT * 0.74);
              if (o._rig) {
                const ofx = Math.sin(o.face || 0), ofz = Math.cos(o.face || 0);
                const olx = Math.cos(o.face || 0), olz = -Math.sin(o.face || 0);
                o._rig.stumblePitch = THREE.MathUtils.clamp((ux * ofx + uz * ofz) * 0.68, -0.72, 0.72);
                o._rig.stumbleRoll = THREE.MathUtils.clamp(-(ux * olx + uz * olz) * 0.62 + (rand() - 0.5) * 0.25, -0.72, 0.72);
                o._rig.stumbleT = Math.max(o._rig.stumbleT || 0, 0.52);
                o._rig.squash = -0.18;
              }
              if (o.ladderRole === 'base' && o.ladderH && o.ladderSlot >= 0 && o.ladderH.slotPositions[o.ladderSlot]?.row > 0 && transfer > 4.6) {
                releaseLadderRole(o, false, true);
              }
              z.kvx *= 0.78; z.kvz *= 0.78;
            }
          }
          if (od < ZOMBIE_SHOULDER_DIST) {
            // Smooth viscous shoulder separation (avoids jerky positional ping-pong in dense alleys).
            const pen = ZOMBIE_SHOULDER_DIST - od;
            softX += nx * pen * 2.4;
            softZ += nz * pen * 2.4;
            bumpX += nx * pen * 0.16;
            bumpZ += nz * pen * 0.16;
            const relVn = (z.vx - (o.vx || 0)) * nx + (z.vz - (o.vz || 0)) * nz;
            if (relVn < 0) {
              dampVx -= nx * relVn * 0.28;
              dampVz -= nz * relVn * 0.28;
              const sideSign = ((idx + j) & 1) ? 1 : -1;
              softX += -nz * sideSign * 0.16;
              softZ += nx * sideSign * 0.16;
            }
          } else {
            const t = (ZOMBIE_SEP_DIST - od) / (ZOMBIE_SEP_DIST - ZOMBIE_SHOULDER_DIST);
            softX += nx * t * 0.45;
            softZ += nz * t * 0.45;
          }
        }
      }
    }
  }
  const softLen = Math.hypot(softX, softZ);
  if (softLen > ZOMBIE_SEP_MAX * 1.45) {
    softX *= (ZOMBIE_SEP_MAX * 1.45) / softLen;
    softZ *= (ZOMBIE_SEP_MAX * 1.45) / softLen;
  }
  const maxBump = 0.75 * dt;
  const bumpLen = Math.hypot(bumpX, bumpZ);
  if (bumpLen > maxBump && bumpLen > 1e-6) {
    bumpX *= maxBump / bumpLen;
    bumpZ *= maxBump / bumpLen;
  }

  const wishX = desX * z.curSpeed + softX * ZOMBIE_SEP_FORCE;
  const wishZ = desZ * z.curSpeed + softZ * ZOMBIE_SEP_FORCE;
  const blend = 1 - Math.exp(-(z.steerRate || 3.0) * 1.05 * dt);
  z.vx += (wishX - z.vx) * blend + dampVx;
  z.vz += (wishZ - z.vz) * blend + dampVz;

  const kk = Math.exp(-5 * dt);
  z.kvx *= kk; z.kvz *= kk;
  const preX = z.x, preZ = z.z;
  const moveX = (z.vx + z.kvx) * dt + bumpX;
  const moveZ = (z.vz + z.kvz) * dt + bumpZ;
  const holder = { x: z.x, z: z.z };
  collideMove(holder, ZOMBIE_COLLIDE_R, moveX, 0, z.y || 0, ZOMBIE_CLIMB_STEP);
  collideMove(holder, ZOMBIE_COLLIDE_R, 0, moveZ, z.y || 0, ZOMBIE_CLIMB_STEP);
  // Cancel velocity into walls so crowds slide smoothly along building faces
  // instead of hammering and bouncing off corners.
  const pushX = holder.x - (preX + moveX);
  const pushZ = holder.z - (preZ + moveZ);
  const pushLen = Math.hypot(pushX, pushZ);
  if (pushLen > 1e-4) {
    const wnx = pushX / pushLen, wnz = pushZ / pushLen;
    const vn = z.vx * wnx + z.vz * wnz;
    if (vn < 0) { z.vx -= wnx * vn; z.vz -= wnz * vn; }
  }
  z.x = holder.x; z.z = holder.z;
  // Opportunistic ledge gap-hop: if a chasing elevated zombie is about to step off
  // a roof/wall/stall ledge across a small gap, leap onto the far elevated surface!
  if (state === 'aggressive' && !z.isCrawler && !z.hop && (z.hopCd || 0) <= 0 && (z.y || 0) > 1.35) {
    const nextGy = groundHeightAt(z.x, z.z, (z.y || 0) + 0.12);
    if (Number.isFinite(nextGy) && nextGy < (z.y || 0) - 0.85) {
      const mLen = Math.hypot(z.x - preX, z.z - preZ);
      const dirX = mLen > 1e-4 ? (z.x - preX) / mLen : Math.sin(z.face || 0);
      const dirZ = mLen > 1e-4 ? (z.z - preZ) / mLen : Math.cos(z.face || 0);
      for (let probeD = 0.55; probeD <= ZOMBIE_HOP_MAX_GAP + 0.35; probeD += 0.30) {
        const px = preX + dirX * probeD, pz = preZ + dirZ * probeD;
        const py = groundHeightAt(px, pz, (z.y || 0) + ZOMBIE_HOP_MAX_UP + 0.25);
        if (!Number.isFinite(py)) continue;
        if (py >= (z.y || 0) - ZOMBIE_HOP_MAX_DN && py <= (z.y || 0) + ZOMBIE_HOP_MAX_UP) {
          // Ensure we actually crossed a gap (not still on the same spot)
          if (py > nextGy + 0.6) {
            z.x = preX; z.z = preZ;
            startZombieHop(z, px, py, pz);
            return;
          }
        }
      }
    }
  }
  // Keep rooftop bridge/hop-bound zombies from getting shoved off the eave into the alley.
  if (roofBridgeHold && z.y > 1.8) {
    if (Number.isFinite(roofSurfaceYAt(roofBridgeHold, preX, preZ)) && !Number.isFinite(roofSurfaceYAt(roofBridgeHold, z.x, z.z))) {
      z.x = preX; z.z = preZ; z.vx *= 0.2; z.vz *= 0.2;
    }
  } else if (h && h.bridges && h.bridges.length && z.y > 1.8) {
    for (const b of h.bridges) {
      if (!b || b.collapsing) continue;
      if (Number.isFinite(roofSurfaceYAt(b.fromProfile, preX, preZ)) && !Number.isFinite(roofSurfaceYAt(b.fromProfile, z.x, z.z))) {
        z.x = preX; z.z = preZ; z.vx *= 0.2; z.vz *= 0.2;
        break;
      }
    }
  }
  if (state === 'idle' && speed > 0.05 && !pk) {
    const moved = Math.hypot(z.x - preX, z.z - preZ);
    if (moved < speed * dt * 0.35) {
      if ((z.migrateT || 0) > 0 && Number.isFinite(z.migrateX)) {
        if ((z.migrateDetourT || 0) <= 0) {
          z.migrateDetourSign = rand() < 0.5 ? 1 : -1;
          z.migrateDetourT = 2.2 + rand() * 1.4;
        } else {
          // Still blocked while detouring: pick a fresh sparse sector or flip side.
          z.migrateDetourSign = -(z.migrateDetourSign || 1);
          z.migrateDetourT = 2.0;
        }
      } else {
        z.wanderT = 0; // lone wall/bounds: turn next frame
      }
    }
  }

  // Smooth ground height following (no sudden vertical snapping onto barrels/walls!).
  const gy = groundHeightAt(z.x, z.z, (z.y ?? 0) + 0.12);
  if (Number.isFinite(gy)) {
    const dy = gy - z.y;
    if (dy > 0.005 && dy <= ZOMBIE_CLIMB_STEP + 0.18) {
      z.y += Math.min(dy, 1.45 * dt);
      z.fallVy = 0;
    } else if (dy < -0.04) {
      z.fallVy = Math.max(-18, (z.fallVy || 0) - 18 * dt);
      z.y = Math.max(gy, z.y + z.fallVy * dt);
      if (z.y <= gy + 0.01) { z.y = gy; z.fallVy = 0; }
    } else if (Math.abs(dy) <= 0.05) {
      z.y = gy;
      z.fallVy = 0;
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
    z.face += angleDiff(turnTarget, z.face) * Math.min(1, dt * (moving ? 3.2 : 1.5));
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
  } else if (realSpeed > 0.18) {
    anim = 'walk';
    const fps = Math.max(2.6, Math.min(6.0, realSpeed * 2.35));
    z.animT += dt * fps;
    frame = Math.floor(z.animT) % 6;
  } else {
    anim = 'idle';
    z.animT += dt * 1.15;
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
  emitNoise(5.0, { aggressive: false, duration: 2.5 });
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
  emitNoise(6.5, { aggressive: false, duration: 3.0 });
}

let kickSeq = 1;
function resolvePunchHit() {
  const f = fwdVec(player.yaw);
  let bestZ = null, bestMetric = Infinity;
  const range = punchKick ? 2.35 : 1.90;
  const minDot = punchKick ? 0.56 : 0.70;
  for (const z of zombies) {
    if (z.dead) continue;
    const dy = (z.y || 0) - player.pos.y;
    if (Math.abs(dy) > 2.15) continue;
    const dx = z.x - player.pos.x, dz = z.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > range || d < 0.05) continue;
    const dot = (dx / d) * f.x + (dz / d) * f.z;
    // Always catch an enemy right in your face (d < 0.95 m) even slightly off-center.
    const reqDot = d < 0.95 ? Math.min(minDot, 0.35) : minDot;
    if (dot < reqDot) continue;
    if (!hasLOS(player.pos.x, player.pos.z, z.x, z.z, player.pos.y, z.y || 0)) continue;
    // Closest valid enemy wins (tiny dot tie-break only for nearly equidistant foes).
    const metric = d - dot * 0.15;
    if (metric < bestMetric) { bestMetric = metric; bestZ = z; }
  }
  const wallD = rayWallDist(player.pos.x, player.pos.z, f.x, f.z, 1.7);
  if (bestZ) {
    const dx = bestZ.x - player.pos.x, dz = bestZ.z - player.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    if (punchKick) {
      // Drive the closest enemy back along the kick vector and bowl through the crowd behind them!
      const rawKx = (dx / d) * 0.45 + f.x * 0.55;
      const rawKz = (dz / d) * 0.45 + f.z * 0.55;
      const kLen = Math.hypot(rawKx, rawKz) || 1;
      const kx = rawKx / kLen, kz = rawKz / kLen;
      const hitId = kickSeq++;
      bestZ.shoveHitId = hitId;
      bestZ.shoveT = 0.44;
      damageZombie(bestZ, 30, kx, kz, 10.4);
      // Immediate crowd-shove cone: anyone clustered beside or behind the primary target gets knocked back too.
      let extraHits = 0;
      for (const o of zombies) {
        if (o === bestZ || o.dead) continue;
        if (Math.abs((o.y || 0) - (bestZ.y || 0)) > 1.85) continue;
        const rx = o.x - bestZ.x, rz = o.z - bestZ.z;
        const along = rx * kx + rz * kz;
        const lat = Math.abs(-rx * kz + rz * kx);
        // Catch enemies packed shoulder-to-shoulder (-0.45 m) through 2.3 m behind the kicked target.
        if (along < -0.45 || along > 2.30 || lat > 1.15) continue;
        const falloff = THREE.MathUtils.clamp(1 - Math.max(0, along) / 2.65 - lat * 0.28, 0.36, 0.92);
        const sdx = rx * 0.25 + kx * 0.75, sdz = rz * 0.25 + kz * 0.75;
        const sLen = Math.hypot(sdx, sdz) || 1;
        const ux = sdx / sLen, uz = sdz / sLen;
        o.shoveHitId = hitId;
        o.shoveT = 0.34 * falloff;
        damageZombie(o, Math.round(14 * falloff), ux, uz, 8.6 * falloff);
        extraHits++;
      }
      sfx.hitFlesh();
      shakeAmt = Math.min(1, shakeAmt + (extraHits > 0 ? 0.24 : 0.16));
    } else {
      damageZombie(bestZ, 46, dx / d, dz / d, 3.6);
      sfx.hitFlesh();
      shakeAmt = Math.min(1, shakeAmt + 0.14);
    }
  } else if (wallD !== null) {
    const hx = player.pos.x + f.x * wallD, hz = player.pos.z + f.z * wallD;
    burst(hx, (player.pos.y || 0) + 1.3, hz, 9, [0x9a8a72, 0x7d6c56, 0xb0a086], 1.1, 0.45, 4.5, 0.5);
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
  if (DEMO || mode !== 'playing') {
    if (stance !== 'stand') setStance('stand', true);
  }
  moveSneak = !DEMO && mode === 'playing' && stance !== 'stand';
  moveSprint = false;
  if (DEMO) {
    player.yaw = (world.playerSpawn.yaw || 0) + Math.sin(elapsed * 0.32) * 0.5;
    player.pitch = Math.sin(elapsed * 0.5) * 0.035 - 0.06;
    player.vel.set(0, 0, 0);
    const sy = groundHeightAt(world.playerSpawn.x, world.playerSpawn.z, 1000);
    player.pos.set(world.playerSpawn.x, Number.isFinite(sy) ? sy : 0, world.playerSpawn.z);
    bobBlend += (0.12 - bobBlend) * Math.min(1, dt * 3);
    bobPhase += dt * 1.2;
    // the demo throws hands on its own
    let near = false;
    for (const z of zombies) {
      if (!z.dead && Math.hypot(z.x - player.pos.x, z.z - player.pos.z) < 1.9) { near = true; break; }
    }
    if (near) tryPunch();
  } else if (ropeWalk) {
    if (stance !== 'stand') setStance('stand', true);
    updateRopeWalk(dt);
  } else if (ropeHang) {
    if (stance !== 'stand') setStance('stand', true);
    updateRopeHang(dt);
  } else if (flagSwing) {
    if (stance !== 'stand') setStance('stand', true);
    updateFlagSwing(dt);
  } else if (hang) {
    if (stance !== 'stand') setStance('stand', true);
    updateHang(dt);
  } else if (climb) {
    if (stance !== 'stand') setStance('stand', true);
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
    if (onGround && jumpBufT <= 0 && stance === 'stand' && tryEnterTightrope()) return;

    // Shift while crouched pops you up to stand-sprint if headroom allows;
    // while prone, Shift stays prone so you don't accidentally blow cover.
    const wantSprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || (touchUI && touch.mag > 0.92);
    if (wantSprint && wl > 0.1 && stance === 'crouch' && onGround && canEnterStance('stand')) {
      setStance('stand');
    }
    const spec = STANCE_SPECS[stance] || STANCE_SPECS.stand;
    moveSneak = stance !== 'stand';
    const sprint = stance === 'stand' && wantSprint;
    moveSprint = sprint;
    const maxSpeed = sprint ? 5.8 : spec.speed;

    // grapple pull + reel-in
    if (grapple.active) {
      _body.set(player.pos.x, player.pos.y + Math.min(1.3, spec.height * 0.8), player.pos.z);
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

    // buffered jump: from prone, Space rises out of prone; from crouch, Space
    // pops up to stand & jumps (if clear); otherwise wall-jump / jump / grab.
    if (jumpBufT > 0) {
      if (stance === 'prone' && onGround) {
        jumpBufT = 0;
        if (!setStance('crouch')) setStance('prone');
      } else if (wallRun.active) { doWallJump(); jumpBufT = 0; climbArmed = true; }
      else if (onGround || coyoteT > 0) {
        if (stance === 'crouch' && !setStance('stand')) {
          jumpBufT = 0; // blocked by low ceiling overhead
        } else {
          player.vel.y = JUMP_VEL;
          onGround = false; coyoteT = 0; jumpBufT = 0;
          climbArmed = true;
          sfx.jump();
          burst(player.pos.x, player.pos.y + 0.05, player.pos.z, 4, [0x9a8a72], 0.8, 0.35, 3, 0.5);
        }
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

    // integrate: horizontal (stance-sized collision box), vertical, grapple constraint
    const curR = playerRadius();
    const curH = playerHeight();
    collideMove3(player.pos, curR, player.vel.x * dt, 0, curH);
    collideMove3(player.pos, curR, 0, player.vel.z * dt, curH);
    const prevY = player.pos.y;
    player.pos.y += player.vel.y * dt;
    if (grapple.active) applyGrappleConstraint();
    if (player.vel.y > 0) {
      const ceil = ceilingHeightAt(player.pos.x, player.pos.z, prevY);
      if (Number.isFinite(ceil) && player.pos.y + curH > ceil) {
        player.pos.y = Math.max(prevY, ceil - curH);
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
        const landNoise = (3.2 + impact * 0.32) * (moveSneak ? 0.35 : 1);
        emitNoise(landNoise, { aggressive: false, duration: 2.5 });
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

  const curSpec = STANCE_SPECS[stance] || STANCE_SPECS.stand;
  const speed = Math.hypot(player.vel.x, player.vel.z);
  const speedFactor = Math.min(1, speed / 4.3);
  bobBlend += ((speed > 0.4 && (onGround || DEMO) ? 1 : 0) - bobBlend) * Math.min(1, dt * 6);
  if (!DEMO && onGround) {
    const prevSin = Math.sin(bobPhase * 2);
    bobPhase += speed * dt * (stance === 'prone' ? 1.05 : 1.55);
    const curSin = Math.sin(bobPhase * 2);
    if (prevSin > 0 && curSin <= 0 && speed > (stance === 'prone' ? 0.5 : 1.0)) {
      stepAlt = !stepAlt;
      const th = world.terrainHeightAt ? world.terrainHeightAt(player.pos.x, player.pos.z) : 0;
      const onTerrain = th !== null && Math.abs(player.pos.y - th) < 0.14;
      if (stance !== 'prone') sfx.footstep(stepAlt, onTerrain ? 'grass' : (player.pos.y > 0.35 ? 'wood' : 'stone'));
      const stepNoise = moveSprint ? 4.4 : curSpec.stepNoise;
      emitNoise(stepNoise, { aggressive: false, duration: moveSneak ? 0.6 : 1.2 });
    }
  }

  shakeAmt *= Math.exp(-5.5 * dt);
  landDip *= Math.exp(-6.5 * dt);
  soundPulse *= Math.exp(-3.5 * dt);
  const targetCrouch = stance === 'prone' ? 1 : (stance === 'crouch' ? 0.55 : 0);
  crouchBlend += (targetCrouch - crouchBlend) * Math.min(1, dt * 10);
  currentEyeY += (curSpec.eyeY - currentEyeY) * Math.min(1, dt * 11);
  // Sound meter: slow baseline tied to ground speed/sprint/stance + event pulses.
  const movingGround = onGround && speed > 0.30;
  let contNoise = 0;
  if (movingGround) {
    if (moveSprint) contNoise = 0.32 + Math.min(0.42, speed * 0.065);
    else contNoise = curSpec.contBase + Math.min(0.35, speed * curSpec.contScale);
  }
  const targetNoise = Math.min(1, Math.max(contNoise, soundPulse));
  soundLevel += (targetNoise - soundLevel) * Math.min(1, dt * (targetNoise > soundLevel ? 12 : 5));
  const shX = (rand() - 0.5) * shakeAmt * 0.03;
  const shY = (rand() - 0.5) * shakeAmt * 0.045;
  const bobAmp = stance === 'prone' ? 0.016 : (stance === 'crouch' ? 0.028 : 0.045);
  const bobY = Math.sin(bobPhase * 2) * bobAmp * bobBlend + Math.sin(elapsed * 1.3) * 0.004;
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
    camera.position.set(player.pos.x, player.pos.y + currentEyeY + bobY + shY - landDip, player.pos.z);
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

let minimapT = 0;
let minimapBg = null;
function buildMinimapBackground(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const b = world.bounds;
  const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
  const pad = 6;
  const s = Math.min((w - pad * 2) / bw, (h - pad * 2) / bd);
  const ox = (w - bw * s) / 2, oz = (h - bd * s) / 2;
  const mx = (x) => ox + (x - b.minX) * s;
  const mz = (z) => oz + (z - b.minZ) * s;
  g.fillStyle = 'rgba(18,14,10,0.82)';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#241d18';
  g.fillRect(mx(b.minX), mz(b.minZ), bw * s, bd * s);
  if (world.water && world.rawTerrainHeightAt) {
    g.fillStyle = '#1f4455';
    const step = Math.max(2, Math.ceil(Math.max(bw, bd) / 68));
    for (let wz = b.minZ; wz < b.maxZ; wz += step) {
      for (let wx = b.minX; wx < b.maxX; wx += step) {
        if (world.rawTerrainHeightAt(wx + step * 0.5, wz + step * 0.5) < world.water.y) {
          g.fillRect(mx(wx), mz(wz), Math.ceil(step * s) + 0.5, Math.ceil(step * s) + 0.5);
        }
      }
    }
  }
  for (const r of world.minimapRects) {
    g.fillStyle = r.color;
    const rw = Math.max(2, r.w * s);
    const rd = Math.max(2, r.d * s);
    if (r.ry) {
      g.save();
      g.translate(mx(r.x), mz(r.z));
      g.rotate(-r.ry);
      g.fillRect(-rw / 2, -rd / 2, rw, rd);
      g.restore();
    } else {
      g.fillRect(mx(r.x) - rw / 2, mz(r.z) - rd / 2, rw, rd);
    }
  }
  g.fillStyle = '#ffb054';
  for (const t of world.torches) { g.beginPath(); g.arc(mx(t.x), mz(t.z), 1.4, 0, 7); g.fill(); }
  return c;
}
function drawMinimap(dt = 0.1) {
  if (!minimapOn) return;
  minimapT -= dt;
  if (minimapT > 0) return;
  minimapT = 0.083;
  const w = minimapCanvas.width, h = minimapCanvas.height;
  if (!minimapBg) minimapBg = buildMinimapBackground(w, h);
  mctx.clearRect(0, 0, w, h);
  mctx.drawImage(minimapBg, 0, 0);
  const b = world.bounds;
  const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
  const pad = 6;
  const s = Math.min((w - pad * 2) / bw, (h - pad * 2) / bd);
  const ox = (w - bw * s) / 2, oz = (h - bd * s) / 2;
  const mx = (x) => ox + (x - b.minX) * s;
  const mz = (z) => oz + (z - b.minZ) * s;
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
  const lc = zombie3D.lodCounts || [lastRendered3D, 0, 0];
  const ls = zombie3D.stats.lods;
  const lodTxt = ls ? `${lc[0]}/${lc[1]}/${lc[2]} (${ls[0].tris}/${ls[1].tris}/${ls[2].tris}t)` : `${zombie3D.stats.tris}t`;
  const zModeTxt = `Humanoid Rig (${lastRendered3D} vis · L0/1/2 ${lodTxt})`;
  debugText.textContent = [
    row('FPS', fpsLine),
    row('Render', `${info.render.calls} calls · ${fmtStatInt(info.render.triangles)} tris`),
    row('Z-Mesh', zModeTxt),
    row('Memory', `${fmtStatInt(info.memory.geometries)} geo · ${info.memory.textures} tex · ${renderer.getPixelRatio().toFixed(2)}x`),
    row('Batch', `${batchInfo.batches} chunks · ${fmtStatInt(batchInfo.sourceMeshes)} src meshes`),
    row('Zombies', `${alive} alive / ${zombies.length} total · ${soloAlive} loners`),
    row('Packs', `${activePacks} total · ${freePacks} free · ${huntingPacks} aggro (6–12 cap)`),
    row('Hordes', `${activeHordes} active · ${dissipatingHordes} dissipating · ${sweepingHordes} sweeping · ${huntingHordes} hunting`),
    row('Director', `${director.phase} · int ${Math.round(director.intensity * 100)}% · next ${Math.max(0, director.swellCooldown).toFixed(0)}s · swells ${director.hordesTriggered}`),
    row('Player', `${player.pos.x.toFixed(1)}, ${player.pos.y.toFixed(2)}, ${player.pos.z.toFixed(1)} · ${spd.toFixed(2)} m/s`),
    row('Motion', `${motion} · vy ${player.vel.y.toFixed(2)} · yaw ${yawDeg.toFixed(0)}° · pitch ${pitchDeg.toFixed(0)}°`),
    row('Stealth', `${stance} (r=${playerRadius().toFixed(2)} h=${playerHeight().toFixed(2)}) · noise ${Math.round(soundLevel * 100)}%`),
    row('Sight', sightStats.watching > 0
      ? `SPOTTED by ${sightStats.watching} · ${sightStats.broken} blocked · ${sightStats.chasing} hunting`
      : (sightStats.chasing > 0 ? `LOS BROKEN (0 watching · ${sightStats.broken} cover-blocked · ${sightStats.chasing} searching)` : `HIDDEN (0 watching${sightStats.broken ? ` · ${sightStats.broken} blocked` : ''})`)),
    row('Status', `${mode}${FLY_MODE ? ' · FLY' : ''}${DEMO ? ' (demo)' : ''}${PLAYER_INVINCIBLE ? ' · invincible' : ''} · HP ${Math.ceil(hp)}`),
    row('Map', (() => {
      const base = world.mapName || world.mapId || 'unknown';
      if (world.cells && world.cells.length > 1) {
        const cur = currentCellAt(player.pos.x, player.pos.z);
        return `${cur ? cur.id : world.mapId} (${world.cells.length}-cell world) · ${innerWidth}×${innerHeight}`;
      }
      return `${base} · ${innerWidth}×${innerHeight}`;
    })()),
  ].join('\n');
}

// Multi-cell region tracking & Morrowind-style crossing toast
const cellBannerEl = document.getElementById('cellBanner');
let activeCellId = null;
let cellBannerT = 0;
let cellSwitchCooldown = 0;
function currentCellAt(x, z) {
  const cells = world.cells;
  if (!cells || !cells.length) return null;
  let best = null;
  let bestDist2 = Infinity;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const b = c.bounds;
    if (!b) continue;
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return c;
    const cx = Math.max(b.minX, Math.min(b.maxX, x));
    const cz = Math.max(b.minZ, Math.min(b.maxZ, z));
    const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
    if (d2 < bestDist2) { bestDist2 = d2; best = c; }
  }
  return best || cells[0];
}
function updateCellBanner(dt) {
  if (!world.cells || world.cells.length < 2) return;
  if (cellSwitchCooldown > 0) cellSwitchCooldown = Math.max(0, cellSwitchCooldown - dt);
  if (cellBannerT > 0) {
    cellBannerT = Math.max(0, cellBannerT - dt);
    if (cellBannerT <= 0 && cellBannerEl) cellBannerEl.classList.remove('visible');
  }
  const cur = currentCellAt(player.pos.x, player.pos.z);
  if (!cur) return;
  if (activeCellId === null) {
    activeCellId = cur.id;
    return;
  }
  if (cur.id !== activeCellId && cellSwitchCooldown <= 0) {
    // Require 1.5 m clearance inside the new cell so standing right on the seam won't flicker.
    const b = cur.bounds;
    const margin = 1.5;
    const insideWell = b
      && player.pos.x >= b.minX + margin && player.pos.x <= b.maxX - margin
      && player.pos.z >= b.minZ + margin && player.pos.z <= b.maxZ - margin;
    if (insideWell) {
      activeCellId = cur.id;
      cellSwitchCooldown = 1.8;
      if (cellBannerEl) {
        cellBannerEl.textContent = cur.name || cur.id;
        cellBannerEl.classList.add('visible');
        cellBannerT = 2.8;
      }
    }
  }
}
function syncDebugToolButtons() {
  if (typeof btnDbgGrid !== 'undefined' && btnDbgGrid) {
    btnDbgGrid.classList.toggle('active', debugGrid);
    btnDbgGrid.setAttribute('aria-pressed', String(debugGrid));
  }
  if (typeof btnDbgBoxes !== 'undefined' && btnDbgBoxes) {
    btnDbgBoxes.classList.toggle('active', debugBoxes);
    btnDbgBoxes.setAttribute('aria-pressed', String(debugBoxes));
  }
  if (typeof btnDbgSight !== 'undefined' && btnDbgSight) {
    btnDbgSight.classList.toggle('active', debugSight);
    btnDbgSight.setAttribute('aria-pressed', String(debugSight));
  }
  if (typeof btnDbgCam !== 'undefined' && btnDbgCam) {
    const lbl = btnDbgCam.querySelector('.dbg-lbl');
    if (lbl) lbl.textContent = thirdPerson ? '3RD' : '1ST';
    else btnDbgCam.textContent = thirdPerson ? '3RD' : '1ST';
    btnDbgCam.classList.toggle('active', thirdPerson);
    btnDbgCam.setAttribute('aria-pressed', String(thirdPerson));
  }
}
function setDebugInfo(on) {
  debugInfoOn = !!on;
  document.body.classList.toggle('debug-open', debugInfoOn);
  if (debugPanel) {
    debugPanel.classList.toggle('visible', debugInfoOn);
    debugPanel.setAttribute('aria-hidden', String(!debugInfoOn));
  }
  if (debugToggleBtn) {
    debugToggleBtn.classList.toggle('active', debugInfoOn);
    debugToggleBtn.setAttribute('aria-pressed', String(debugInfoOn));
  }
  if (debugSubMenu) {
    debugSubMenu.classList.toggle('open', debugInfoOn);
    debugSubMenu.setAttribute('aria-hidden', String(!debugInfoOn));
  }
  syncDebugToolButtons();
  dbgFrames = 0; dbgTime = 0; dbgFps = 0; dbgMs = 0;
  if (debugInfoOn) renderDebugInfo();
  else if (debugText) debugText.textContent = '';
}
function bindTopBtn(el, fn) {
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
  });
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
}
bindTopBtn(debugToggleBtn, () => setDebugInfo(!debugInfoOn));
bindTopBtn(btnDbgGrid, () => setGridDebug(!debugGrid));
bindTopBtn(btnDbgBoxes, () => setCollisionDebug(!debugBoxes));
bindTopBtn(btnDbgSight, () => setSightDebug(!debugSight));
bindTopBtn(btnDbgCam, () => setThirdPerson(!thirdPerson));
bindTopBtn(testSpeedBtn, () => cycleTestSpeed());
syncDebugToolButtons();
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
  resetPoles();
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
  setStance('stand', true);
  currentEyeY = STANCE_SPECS.stand.eyeY;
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
  if (e.code === 'KeyV') setGridDebug(!debugGrid);
  if (e.code === 'KeyK') setSightDebug(!debugSight);
  if (e.code === 'KeyX' && TEST_ORBIT) cycleTestSpeed();
  if (e.code === 'KeyO' && TEST_MODE) { resetTestFreeCam(); updateTestCameraLook(0); }
  if (e.code === 'KeyC' && mode === 'playing' && !TEST_MODE && !DEMO && !FLY_MODE) toggleCrouch();
  if ((e.code === 'KeyZ' || e.code === 'ControlLeft') && mode === 'playing' && !TEST_MODE && !DEMO && !FLY_MODE) {
    e.preventDefault();
    toggleProne();
  }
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
addEventListener('blur', () => { keys.clear(); mouse.down = false; mouse.right = false; grappleKey = false; testLookDragging = false; flyLookDragging = false; releaseGrapple(false); });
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
bindTouchBtn('btnSneak', () => { if (mode === 'playing') cycleTouchStance(); });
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

// Distance-based AI/physics time-slicing: nearby, climbing, and combat zombies
// run at full 60 Hz; mid-range zombies run at 30 Hz; far idle zombies run at 20 Hz
// (accumulating dt cleanly so movement speed stays identical while cutting CPU ~55%).
let simFrame = 0;
function updateAllZombies(dt) {
  simFrame++;
  const camX = camera.position.x, camZ = camera.position.z;
  const px = player.pos.x, pz = player.pos.z;
  const nearCamD2 = touchUI ? 22 * 22 : 28 * 28;
  const midCamD2 = touchUI ? 44 * 44 : 56 * 56;
  const nearPlayerD2 = 24 * 24;
  for (let zi = 0; zi < zombies.length; zi++) {
    const z = zombies[zi];
    if (z.dead) {
      if (!z._ragdoll || !z._ragdoll.asleep) {
        updateZombie(z, dt, zi);
      }
      continue;
    }
    let stride = 1;
    if (!z.ladderRole && !z.bridgeRole && !z.hop && !z.ropeCrawl && !z.poleClimb && z.painT <= 0 && z.attackTimer <= 0 && z.flashT <= 0) {
      const cdx = z.x - camX, cdz = z.z - camZ;
      const cd2 = cdx * cdx + cdz * cdz;
      const pdx = z.x - px, pdz = z.z - pz;
      const pd2 = pdx * pdx + pdz * pdz;
      if (cd2 > nearCamD2 && pd2 > nearPlayerD2) {
        // Far from both camera and player: run at 20 Hz (idle) or 30 Hz.
        // TEST_MODE now uses the same slicing as gameplay so 1,000-zombie
        // observation runs don't force every brain through 60 Hz.
        if (cd2 > midCamD2 && pd2 > nearPlayerD2) stride = 3;
        else stride = 2;
      }
    }
    if (stride === 1 || ((simFrame + zi) % stride) === 0) {
      const stepDt = Math.min(0.10, (z._accDt || 0) + dt);
      z._accDt = 0;
      updateZombie(z, stepDt, zi);
    } else {
      z._accDt = (z._accDt || 0) + dt;
      const spd = Math.hypot(z.vx || 0, z.vz || 0);
      z.animT += dt * (spd > 0.2 ? Math.min(4.0, spd * 1.1) : 0.7);
    }
  }
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(0.05, rawDt);
  elapsed += dt;

  flowComputesLeft = FLOW_COMPUTE_BUDGET_PER_FRAME;
  flowBudgetEnd = performance.now() + FLOW_TIME_BUDGET_MS;
  hudPollT = Math.max(0, hudPollT - dt);

  if (TEST_MODE) {
    // Observation scene: camera orbits smoothly at 1x real-time while ?test=2
    // simulation can run at 1x / 2x / 4x / 10x via wall-safe substeps.
    if (TEST_ORBIT && testSpeed > 1) {
      if (!testFreeCam) testOrbitAngle = (testOrbitAngle + TEST2_ORBIT_SPEED * dt) % (Math.PI * 2);
      updateTestCameraLook(dt);
      const subSteps = testSpeed >= 10 ? 5 : testSpeed;
      const subDt = Math.min(0.045, dt * (testSpeed / subSteps));
      for (let s = 0; s < subSteps; s++) {
        elapsed += s === 0 ? Math.max(0, subDt - dt) : subDt;
        testTime += subDt;
        flowComputesLeft = FLOW_COMPUTE_BUDGET_PER_FRAME;
        updatePacksAndHordes(subDt);
        updateHordeLadders(subDt);
        updateHordeBridges(subDt);
        updateSoloFlow(subDt);
        rebuildSepGrid();
        updateAllZombies(subDt);
        updateHordeOrganization(subDt);
      }
      testHudTimer -= dt;
      if (testHudTimer <= 0) { testHudTimer = 0.1; updateTestHud(); }
      updateHUD();
    } else {
      updateTestCameraLook(dt);
      updateTestMode(dt);
      updatePacksAndHordes(dt);
      updateHordeLadders(dt);
      updateHordeBridges(dt);
      updateSoloFlow(dt);
      rebuildSepGrid();
      updateAllZombies(dt);
      updateHordeOrganization(dt);
      updateHUD();
    }
  } else if (mode === 'playing') {
    updatePlayer(dt);
    updatePunch(dt);
    updatePacksAndHordes(dt);
    updateHordeLadders(dt);
    updateHordeBridges(dt);
    updateSoloFlow(dt);
    rebuildSepGrid();
    updateAllZombies(dt);
    updateHordeOrganization(dt);
    updateDirector(dt);
    updateHUD();
    updateStealthHUD(dt);
    updateCellBanner(dt);
  } else if (mode === 'dead') {
    // crumple to the surface
    camera.position.y += (player.pos.y + 0.55 - camera.position.y) * Math.min(1, dt * 3);
    camera.rotation.z += (0.55 - camera.rotation.z) * Math.min(1, dt * 3);
    for (const z of zombies) { if (!z.dead) { z.animT += dt * 0.4; } }
  } else if (mode === 'paused') {
    // Freeze the view exactly where the player paused — no camera jump or pan.
  } else {
    // start menu attract camera: slow pan across the town from the player's perch
    const targetYaw = (world.playerSpawn.yaw || 0) + Math.sin(elapsed * 0.16) * 0.55;
    player.yaw += (targetYaw - player.yaw) * Math.min(1, dt * 2);
    player.pitch = -0.10 + Math.sin(elapsed * 0.23) * 0.02;
    if (thirdPerson) {
      updateThirdPersonCamera(dt);
    } else {
      camera.position.set(player.pos.x, player.pos.y + 1.62 + Math.sin(elapsed * 1.3) * 0.005, player.pos.z);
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
  // Pole crowd simulation needs the per-frame zombie separation grid; only
  // active gameplay/test frames need it (menu/pause/death freeze poles).
  if (TEST_MODE || mode === 'playing') updatePoles(dt);
  updatePlayerRig(dt);
  updateParticles(dt);
  syncZombieBatches(dt);
  updateSightDebug(dt);

  // Sky dome follows the camera; key light + shadow frustum follow the player
  // on demand (re-baked only when anchor moves >= 1.5 m, avoiding 45+ static
  // shadow draw calls every frame when orbiting or standing still).
  skyAnchor.position.set(camera.position.x, 0, camera.position.z);
  const sx = TEST_MODE ? (testTower ? testTower.x : TEST_CENTER.x) : Math.round(player.pos.x * 0.5) * 2;
  const sz = TEST_MODE ? (testTower ? testTower.z : TEST_CENTER.z) : Math.round(player.pos.z * 0.5) * 2;
  shadowRefreshT += dt;
  const shadowMoved = !Number.isFinite(lastShadowX) || Math.hypot(sx - lastShadowX, sz - lastShadowZ) >= 1.5;
  const dynPlayerShadow = !TEST_MODE && thirdPerson && shadowRefreshT >= 0.08;
  if (shadowMoved || dynPlayerShadow) {
    lastShadowX = sx; lastShadowZ = sz;
    shadowRefreshT = 0;
    sun.target.position.set(sx, 0, sz);
    sun.position.set(sx - 30, 24, sz - 18);
    sun.target.updateMatrixWorld();
    renderer.shadowMap.needsUpdate = true;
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

  drawMinimap(dt);
  renderer.render(scene, camera);
  updateAdaptiveDpr(rawDt);
  updateDebugInfo(rawDt);
  flowBudgetEnd = 0;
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
      testMode: TEST_MODE, testVariant: TEST_VARIANT, time: +testTime.toFixed(1), baitActive: testBaitActive,
      phase: testPhase(),
      bait: player.pos.toArray().map((v) => +v.toFixed(2)),
      camera: camera.position.toArray().map((v) => +v.toFixed(2)),
      cameraLook: { yaw: +testCamYaw.toFixed(3), pitch: +testCamPitch.toFixed(3), locked },
      tower: testTower ? [+testTower.x.toFixed(1), +testTower.y.toFixed(2), +testTower.z.toFixed(1)] : null,
      towerZombies: st.towerZ, ladderHordes: st.ladderHordes,
      pyramidCount: st.pyramidCount, readyPyramids: st.readyPyramids, stalledPyramids: st.stalledPyramids,
      bridgeCount: st.bridgeCount, bridgeSpan: st.bridgeSpan, bridgeCrossing: st.bridgeCrossing, totalCrosses: st.totalCrosses,
      transferRate: st.transferRate, idealFlowRate: st.idealFlowRate,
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
    pyramids: (h.ladders || []).map((ly) => ({
      sideKey: ly.sideKey,
      foot: [+ly.anchorX.toFixed(1), +ly.anchorZ.toFixed(1)],
      land: [+ly.landX.toFixed(1), +ly.landY.toFixed(2), +ly.landZ.toFixed(1)],
      layers: ly.layers, baseCount: ly.baseCount,
      baseFilled: ly.baseSlots.reduce((n, s) => n + (s ? 1 : 0), 0),
      lockedCount: ly.lockedCount || 0,
      ready: !!ly.moundReady,
      stalled: !!ly.stalled, stallReason: ly.stallReason || null,
      collapsing: !!ly.collapsing,
      climbers: ly.activeClimbers || 0,
      transferRate: +(ly.transferRate || 0).toFixed(2),
      totalClimbs: ly.totalClimbs || 0,
    })),
    totalTransferRate: +(h.totalTransferRate || 0).toFixed(2),
    idealTransferRate: +(h.idealTransferRate || 0).toFixed(2),
    bridges: (h.bridges || []).map((br) => ({
      gap: +br.gap.toFixed(2),
      cols: br.cols, rows: br.rows, slotCount: br.slotCount,
      spanFilled: br.spanSlots.reduce((n, s) => n + (s ? 1 : 0), 0),
      lockedCount: br.lockedCount || 0,
      ready: !!br.bridgeReady,
      collapsing: !!br.collapsing,
      crossers: br.activeCrossers || 0,
      totalCrosses: br.totalCrosses || 0,
      transferRate: +(br.transferRate || 0).toFixed(2),
      start: [+br.startX.toFixed(1), +br.startY.toFixed(2), +br.startZ.toFixed(1)],
      end: [+br.endX.toFixed(1), +br.endY.toFixed(2), +br.endZ.toFixed(1)],
    })),
  })),
  bridgeInfo: () => hordes.map((h) => ({
    hordeId: h.id,
    bridgeCount: (h.bridges || []).length,
    bridges: (h.bridges || []).map((br) => ({
      gap: +br.gap.toFixed(2),
      cols: br.cols, rows: br.rows, slotCount: br.slotCount,
      spanFilled: br.spanSlots.reduce((n, s) => n + (s ? 1 : 0), 0),
      lockedCount: br.lockedCount || 0,
      ready: !!br.bridgeReady,
      collapsing: !!br.collapsing,
      crossers: br.activeCrossers || 0,
      totalCrosses: br.totalCrosses || 0,
      transferRate: +(br.transferRate || 0).toFixed(2),
      start: [+br.startX.toFixed(2), +br.startY.toFixed(2), +br.startZ.toFixed(2)],
      end: [+br.endX.toFixed(2), +br.endY.toFixed(2), +br.endZ.toFixed(2)],
    })),
  })),
  ladderInfo: () => hordes.map((h) => {
    const list = h.ladders && h.ladders.length ? h.ladders : (h.ladder ? [h.ladder] : []);
    if (!list.length) return { hordeId: h.id, ladder: null, pyramids: [] };
    const pyramids = list.map((ly) => {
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
        sideKey: ly.sideKey,
        foot: [+ly.anchorX.toFixed(2), +ly.baseY.toFixed(2), +ly.anchorZ.toFixed(2)],
        land: [+ly.landX.toFixed(2), +ly.landY.toFixed(2), +ly.landZ.toFixed(2)],
        eaveSide: ly.eaveSide, layers: ly.layers, baseCount: ly.baseCount, baseFilled: base,
        lockedCount: ly.lockedCount || 0,
        ready: !!ly.moundReady, stalled: !!ly.stalled, stallReason: ly.stallReason || null,
        collapsing: !!ly.collapsing,
        climbers, roof, roofCap: ly.roofCap,
        transferRate: +(ly.transferRate || 0).toFixed(2),
        totalClimbs: ly.totalClimbs || 0,
      };
    });
    const first = pyramids[0];
    return {
      hordeId: h.id, mode: h.mode,
      pyramidCount: pyramids.length,
      totalTransferRate: +(h.totalTransferRate || 0).toFixed(2),
      idealTransferRate: +(h.idealTransferRate || 0).toFixed(2),
      ...first,
      pyramids,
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
  catalog: world.catalog || {}, instances: world.instances || [], ropes, flags, poles,
  poleInfo: () => poles.map((p, idx) => ({
    idx, kind: p.kind, x: +p.x.toFixed(2), z: +p.z.toFixed(2), h: +p.h.toFixed(2),
    stress: +(p.stress || 0).toFixed(2), toppled: !!p.toppled, fallAng: +(p.fallAng || 0).toFixed(2),
    climbers: zombies.filter((z) => !z.dead && z.poleClimb && z.poleClimb.pole === p).length,
  })),
  setCollisionDebug, toggleCollisionDebug: () => setCollisionDebug(!debugBoxes),
  setGridDebug, toggleGridDebug: () => setGridDebug(!debugGrid),
  setSightDebug, toggleSightDebug: () => setSightDebug(!debugSight),
  setTestSpeed, cycleTestSpeed,
  zombie3DStats: () => {
    const poses = {};
    const families = {};
    const uniqueHex = new Set();
    for (const z of zombies) {
      const p = z._rig ? z._rig.pose : (z.dead ? 'ragdoll' : 'stand');
      poses[p] = (poses[p] || 0) + 1;
      if (z.colorFamily) families[z.colorFamily] = (families[z.colorFamily] || 0) + 1;
      if (z.colorBody) uniqueHex.add(z.colorBody.getHex());
    }
    return {
      rendered3D: lastRendered3D,
      stats: zombie3D.stats,
      poses,
      families,
      uniqueBodyShades: uniqueHex.size,
      totalZombies: zombies.length,
    };
  },
  setThirdPerson, setThirdPersonDistance: (d) => { thirdPersonDist = THREE.MathUtils.clamp(d, 2.2, 9); },
  setDebugInfo, toggleDebugInfo: () => setDebugInfo(!debugInfoOn),
  debugState: () => ({ boxes: debugBoxes, grid: debugGrid, sight: debugSight, sightStats: { ...sightStats }, thirdPerson, thirdPersonDist, info: debugInfoOn, testSpeed }),
  stealth: () => ({
    stance, height: playerHeight(), radius: playerRadius(),
    sneaking: moveSneak, sprinting: moveSprint,
    sound: +soundLevel.toFixed(2), pulse: +soundPulse.toFixed(2),
    crouch: +crouchBlend.toFixed(2),
  }),
  setStance, toggleCrouch, toggleProne,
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
