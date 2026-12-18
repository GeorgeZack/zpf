// Bakes the CC0 Quaternius zombie GLB into directional animation sprite atlases.
// Run via tools/bake-zombie.mjs (headless Chromium) or open this page through
// the local dev server and call window.__bake.downloadAtlas() in the console.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/addons/loaders/GLTFLoader.js';

const CELL_W = 128, CELL_H = 192;
const MODEL_URL = '../assets/zombies/quaternius_zombie_cc0.glb';
const VIEW_H = 2.35, VIEW_CENTER_Y = 0.98;

const statusEl = document.getElementById('status');
const preview = document.getElementById('preview');
const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(CELL_W, CELL_H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const aspect = CELL_W / CELL_H;
const camera = new THREE.OrthographicCamera(-VIEW_H * aspect / 2, VIEW_H * aspect / 2, VIEW_H / 2, -VIEW_H / 2, 0.1, 40);
scene.add(camera);
const hemi = new THREE.HemisphereLight(0xd7e2ec, 0x4a4038, 1.35);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xffe8d2, 2.25);
const keyTarget = new THREE.Object3D();
scene.add(keyTarget);
camera.add(key);
key.position.set(-2.2, 2.8, 1.2);
key.target = keyTarget;
const rim = new THREE.DirectionalLight(0x8fa6bd, 0.65);
rim.position.set(3, 2.5, -3);
scene.add(rim);

let gltf = null, holder = null, mixer = null, clips = [], currentAction = null;
const clipCache = new Map();

function findClip(base) {
  const exact = clips.find(c => c.name === base);
  if (exact) return exact;
  return clips.find(c => c.name.endsWith('|' + base) || c.name.toLowerCase() === base.toLowerCase()) || null;
}

function initModel() {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(MODEL_URL, (g) => {
      gltf = g;
      clips = g.animations;
      holder = new THREE.Group();
      scene.add(holder);
      // Normalize model: feet at y=0, centered on x/z, ~1.8m tall.
      const root = g.scene;
      holder.add(root);
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const scale = 1.8 / Math.max(0.01, size.y);
      root.scale.setScalar(scale);
      root.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(root);
      const c = box2.getCenter(new THREE.Vector3());
      root.position.x -= c.x;
      root.position.z -= c.z;
      root.position.y -= box2.min.y;
      root.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = false; o.receiveShadow = false;
          o.frustumCulled = false;
          if (o.material) {
            o.material.metalness = Math.min(0.15, o.material.metalness ?? 0);
            o.material.roughness = Math.max(0.72, o.material.roughness ?? 0.9);
            if (o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace;
          }
        }
      });
      mixer = new THREE.AnimationMixer(root);
      statusEl.textContent = `loaded: ${clips.length} clips · height ${(size.y * scale).toFixed(2)}m`;
      resolve();
    }, undefined, (e) => { statusEl.textContent = 'load failed'; reject(e); });
  });
}

function setPose(clipBase, time) {
  const clip = findClip(clipBase);
  if (!clip) return false;
  if (currentAction) { currentAction.stop(); mixer.uncacheAction?.(clip, gltf.scene); }
  const action = mixer.clipAction(clip);
  action.reset();
  action.play();
  currentAction = action;
  mixer.setTime(time % Math.max(0.001, clip.duration));
  gltf.scene.updateMatrixWorld(true);
  return true;
}

function setView(elevDeg, yawDeg, modelYawOffset = 0) {
  const elev = THREE.MathUtils.degToRad(elevDeg);
  const dist = 10;
  const ty = VIEW_CENTER_Y;
  // Keep camera/lights fixed; rotate the model around Y for directional views.
  camera.position.set(0, ty + Math.sin(elev) * dist, Math.cos(elev) * dist);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, ty, 0);
  camera.updateMatrixWorld(true);
  keyTarget.position.set(0, 0.95, 0);
  if (gltf) gltf.scene.rotation.y = THREE.MathUtils.degToRad(yawDeg) + modelYawOffset;
}

const VIEWS = [];
// low: 8 yaw directions at camera elevation ~8deg
for (let i = 0; i < 8; i++) VIEWS.push({ band: 'low', idx: i, elev: 8, yaw: i * 45 });
// high: 8 yaw directions at camera elevation ~38deg
for (let i = 0; i < 8; i++) VIEWS.push({ band: 'high', idx: i, elev: 38, yaw: i * 45 });
// overhead: 8 yaw directions looking straight down
for (let i = 0; i < 8; i++) VIEWS.push({ band: 'overhead', idx: i, elev: 89.5, yaw: i * 45 });

const CLIPS = [
  { key: 'idle', clip: 'Idle', times: [0.1, 0.6] },
  { key: 'walk', clip: 'Walk', times: [0.0, 0.22, 0.44, 0.66, 0.88, 1.10] },
  { key: 'attack', clip: 'Punch', times: [0.08, 0.30, 0.55] },
  { key: 'pain', clip: 'HitReact', times: [0.15] },
];

function renderCell(clipBase, time, view, modelYawOffset = 0) {
  setPose(clipBase, time);
  setView(view.elev, view.yaw, modelYawOffset);
  renderer.render(scene, camera);
  return renderer.domElement;
}

async function renderPreviewSheet(modelYawOffset = 0) {
  // 8 yaw directions at low elevation + high elevation, idle first frame
  const cols = 8, rows = 2;
  const sheet = document.createElement('canvas');
  sheet.width = cols * CELL_W; sheet.height = rows * CELL_H;
  const ctx = sheet.getContext('2d');
  ctx.clearRect(0, 0, sheet.width, sheet.height);
  for (let row = 0; row < rows; row++) {
    for (let i = 0; i < 8; i++) {
      const v = { elev: row === 0 ? 8 : 38, yaw: i * 45 };
      const src = renderCell('Idle', 0.1, v, modelYawOffset);
      ctx.drawImage(src, i * CELL_W, row * CELL_H);
    }
  }
  preview.width = sheet.width; preview.height = sheet.height;
  preview.getContext('2d').drawImage(sheet, 0, 0);
  return sheet.toDataURL('image/png');
}

async function bakeAtlas(modelYawOffset = 0) {
  const rows = [];
  for (const c of CLIPS) for (const t of c.times) rows.push({ clip: c.clip, key: c.key, time: t });
  const sheet = document.createElement('canvas');
  sheet.width = VIEWS.length * CELL_W;
  sheet.height = rows.length * CELL_H;
  const ctx = sheet.getContext('2d');
  ctx.clearRect(0, 0, sheet.width, sheet.height);
  for (let r = 0; r < rows.length; r++) {
    for (let v = 0; v < VIEWS.length; v++) {
      const src = renderCell(rows[r].clip, rows[r].time, VIEWS[v], modelYawOffset);
      ctx.drawImage(src, v * CELL_W, r * CELL_H);
    }
  }
  preview.width = Math.min(1600, sheet.width);
  preview.height = Math.round(sheet.height * preview.width / sheet.width);
  preview.getContext('2d').drawImage(sheet, 0, 0, preview.width, preview.height);
  return {
    dataUrl: sheet.toDataURL('image/png'),
    meta: {
      cellW: CELL_W, cellH: CELL_H,
      views: VIEWS,
      rows: rows.map(r => ({ key: r.key, clip: r.clip, time: r.time })),
    },
  };
}

function downloadAtlas(modelYawOffset = 0) {
  return bakeAtlas(modelYawOffset).then(({ dataUrl, meta }) => {
    const a = document.createElement('a');
    a.href = dataUrl; a.download = 'zombie-atlas-preview.png'; a.click();
    console.log('atlas meta', JSON.stringify(meta));
    return meta;
  });
}

window.__bake = {
  ready: initModel(),
  renderPreviewSheet, bakeAtlas, downloadAtlas,
  get clips() { return clips.map(c => ({ name: c.name, duration: c.duration })); },
  get model() { return gltf?.scene; },
  CELL_W, CELL_H, VIEWS, CLIPS,
};
window.__bake.ready.then(() => { statusEl.textContent += ' · ready'; }).catch(() => {});
