// ZPF Level Editor
// A lightweight top-down Three.js editor for the ZPF prefab maps.
//
// Features: drag/drop prefabs, select/move/rotate/duplicate/delete, live
// inspector, snap-to-grid, undo/redo, ground texture painting, player/zombie
// spawn handles, localStorage drafts (also loaded by the game via map.js),
// JSON/JS import & export, and playtest launch.

import * as THREE from 'three';
import {
  MAPS, getMap, getSingleMap, normalizeMapId, resolveBuiltinMapId,
  loadDraftMap, saveDraftMap, deleteDraftMap, listDraftMapIds, listAllMapIds,
  getCellNeighbors, getConnectedCells, isCompositeMap,
} from './map.js';
import { normalizeNeighborEntry } from './stitch.js';
import { buildVillage } from './world.js';
import { WALL_PATH_STYLES, WALL_NODE_TYPES, classifyWallPathNodes } from './prefabs.js';
import { buildClimbTargets } from './ledges.js';
import { colliderLocalToWorldPoint } from './collision.js';
import {
  GROUND_TEXTURE_INFO, texturePreviewDataUrl, drawPaintDab,
} from './ground-paint.js';
import { prefabMeta, PREFAB_CATEGORY_META } from './prefab-manifest.js';

// ---------------------------------------------------------------- utilities
const $ = (id) => document.getElementById(id);
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const normAngle = (a) => {
  a = a % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a <= -Math.PI) a += Math.PI * 2;
  return a;
};
const deg = (rad) => rad * 180 / Math.PI;
const rad = (d) => d * Math.PI / 180;
const round3 = (n) => Math.round(n * 1000) / 1000;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const prettyKey = (k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

let toastTimer = 0;
function showToast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 3200 : 2000);
}

function downloadFile(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------------------------------------------------------------- DOM refs
const canvas = $('editorCanvas');
const viewport = $('viewport');
const mapSelect = $('mapSelect');
const paletteEl = $('palette');
const paletteSearch = $('paletteSearch');
const inspectorEl = $('inspector');
const inspectorHint = $('inspectorHint');
const statusCursor = $('statusCursor');
const statusSel = $('statusSel');
const statusZoom = $('statusZoom');
const saveStateEl = $('saveState');
const toastEl = $('toast');

// ---------------------------------------------------------------- three setup
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b232c);

const EDITOR_FOV = 48;
const camera = new THREE.PerspectiveCamera(EDITOR_FOV, 1, 0.15, 4500);

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
} catch (err) {
  document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;color:#eee">WebGL could not be initialised: ' + escapeHtml(err.message) + '</div>';
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.outputColorSpace = THREE.SRGBColorSpace;
let editorNeedsRender = true;
let lastRenderT = 0;
function markDirtyRender() { editorNeedsRender = true; }

const hemi = new THREE.HemisphereLight(0xdce8ff, 0x3a3226, 1.15);
scene.add(hemi);
const ambient = new THREE.AmbientLight(0xffffff, 0.55);
scene.add(ambient);
const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
sun.position.set(-35, 70, 22);
scene.add(sun);
const fill = new THREE.DirectionalLight(0xbcd4ff, 0.35);
fill.position.set(30, 40, -20);
scene.add(fill);

let container = new THREE.Group();
container.name = 'EditorWorld';
scene.add(container);
const markersRoot = new THREE.Group();
markersRoot.name = 'Markers';
scene.add(markersRoot);
const herbRoot = new THREE.Group();
herbRoot.name = 'HerbMarkers';
scene.add(herbRoot);
const selectionRoot = new THREE.Group();
selectionRoot.name = 'SelectionOverlay';
scene.add(selectionRoot);
const gridGroup = new THREE.Group();
gridGroup.name = 'EditorGrid';
scene.add(gridGroup);
const ledgesOverlayGroup = new THREE.Group();
ledgesOverlayGroup.name = 'LedgesOverlay';
ledgesOverlayGroup.visible = false;
scene.add(ledgesOverlayGroup);
let showLedges = false;
const neighborsOverlayGroup = new THREE.Group();
neighborsOverlayGroup.name = 'NeighborsOverlay';
neighborsOverlayGroup.visible = true;
scene.add(neighborsOverlayGroup);
let showNeighbors = true;
const brushGroup = new THREE.Group();
brushGroup.name = 'BrushRing';
brushGroup.visible = false;
scene.add(brushGroup);
const ghostRoot = new THREE.Group();
ghostRoot.name = 'PlacementGhost';
scene.add(ghostRoot);
const drawRoot = new THREE.Group();
drawRoot.name = 'DrawPreview';
scene.add(drawRoot);
const pathDrawRoot = new THREE.Group();
pathDrawRoot.name = 'PathDrawPreview';
scene.add(pathDrawRoot);
const pathHandlesRoot = new THREE.Group();
pathHandlesRoot.name = 'PathHandles';
scene.add(pathHandlesRoot);
const scatterRoot = new THREE.Group();
scatterRoot.name = 'ScatterPreview';
scene.add(scatterRoot);

// ---------------------------------------------------------------- editor state
let currentMapId = normalizeMapId(new URLSearchParams(location.search).get('map') || 'market-town');
let map = null;
let world = null;
let catalogIndex = {};
let catalogTree = null;

let history = [];
let historyIdx = -1;
let savedSnapshot = '';
let dirty = false;

let selection = new Set();
let selectedHandle = null; // { kind: 'playerSpawn' } | { kind: 'zombie', index }
let groupByIndex = new Map(); // map object index -> Three group (herbs use editor markers)

const forceDraftFromUrl = new URLSearchParams(location.search).get('draft') === '1';

let tool = 'select';
let snapToGrid = true;
let gridSize = 0.5;
let showGrid = true;
let rotSnapDeg = 15;
const terrainBrush = { mode: 'raise', size: 6, strength: 3 };
let terrainState = null;

let panX = 0, panZ = 0;
let camYaw = 0.68, camPitch = 0.96, camDist = 95;
let camTargetY = 0;
let topView = false;
let interiorFocus = null;
let paintCtx = null, paintTexture = null, paintDirty = false;
let brush = { tex: 'dirt', size: 2.4, opacity: 0.85 };

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const pointerNDC = new THREE.Vector2();
let pointerWorld = { x: 0, z: 0 };

// interaction state
let spaceHeld = false;
let panState = null;
let orbitState = null;
let boxSelectState = null;
const moveKeys = new Set();
let shiftHeld = false;
let dragState = null;
let paintState = null;
let paletteDragActive = false;
const TERRAIN_MIN = -8, TERRAIN_MAX = 30;

// --- expanded map tools state
let paletteCategoryFilter = 'all';
let clipboard = null;
let drawMode = 'wallpath';
let drawState = null;
let pathDrawState = null; // { mode: 'wallpath', style, points: [[x,z],...], extendIdx: null|number, lastClickT, lastClickPt }
let drawPathStyle = 'stone';
let scatterPrefab = null;
let scatterState = null;
const scatterBrush = { size: 6, density: 0.45, randomRotation: true, randomScale: false };
let ghost = null;
let drawPreviewLine = null;
let playWindow = null;
let playWindowMulti = false;
const layerVisibility = { buildings: true, structures: true, tunnels: true, interior: true, props: true, traversal: true, pickups: true };

// shared marker geometries / materials (owned by the editor)
const markerGeos = {
  ring: new THREE.RingGeometry(0.32, 0.5, 28),
  inner: new THREE.CircleGeometry(0.12, 16),
  arrow: new THREE.ConeGeometry(0.3, 0.85, 3),
  zombieRing: new THREE.RingGeometry(0.24, 0.38, 20),
  herbRing: new THREE.RingGeometry(0.2, 0.36, 18),
  herbCore: new THREE.OctahedronGeometry(0.17, 0),
};
const markerMats = {
  player: new THREE.MeshBasicMaterial({ color: 0x7fe28a, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.95 }),
  playerArrow: new THREE.MeshBasicMaterial({ color: 0xd8ffe0, depthTest: false, transparent: true, opacity: 0.95 }),
  zombie: new THREE.MeshBasicMaterial({ color: 0xff6b58, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }),
  herb: new THREE.MeshBasicMaterial({ color: 0x86efac, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }),
  herbCore: new THREE.MeshBasicMaterial({ color: 0xbef7c9, depthTest: false }),
  selHandle: new THREE.MeshBasicMaterial({ color: 0xf2c14e, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.95 }),
};

const brushRingMat = new THREE.MeshBasicMaterial({ color: 0xf2e8d0, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 });
const brushRing = new THREE.Mesh(new THREE.RingGeometry(0.94, 1.0, 64), brushRingMat);
brushRing.rotation.x = -Math.PI / 2;
brushRing.renderOrder = 950;
brushGroup.add(brushRing);
const brushDot = new THREE.Mesh(new THREE.CircleGeometry(0.035, 12), brushRingMat);
brushDot.rotation.x = -Math.PI / 2;
brushDot.position.y = 0.01;
brushRing.add(brushDot);

const gridMatMinor = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.07, depthWrite: false });
const gridMatMajor = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false });
const gridMatBorder = new THREE.LineBasicMaterial({ color: 0xb071ff, transparent: true, opacity: 0.65, depthWrite: false });

// ---------------------------------------------------------------- selection helpers
function clearChildren(group) {
  while (group.children.length) group.remove(group.children[0]);
}

function disposeTree(root) {
  const mats = new Set();
  root.traverse((o) => {
    if (o.geometry && o.geometry.dispose) o.geometry.dispose();
    if (o.material) {
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) mats.add(m);
    }
  });
  for (const m of mats) {
    for (const k of ['map', 'alphaMap', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap']) {
      if (m[k] && m[k].dispose) m[k].dispose();
    }
    if (m.dispose) m.dispose();
  }
}

function ensureMapShape(m) {
  if (!Array.isArray(m.objects)) m.objects = [];
  if (!Array.isArray(m.zombieSpawns)) m.zombieSpawns = [];
  if (!m.bounds) m.bounds = { minX: -30, maxX: 30, minZ: -24, maxZ: 34 };
  if (!m.playerSpawn) m.playerSpawn = { x: 0, z: 8, yaw: 0 };
  if (!m.groundPaint) m.groundPaint = { strokes: [] };
  if (!Array.isArray(m.groundPaint.strokes)) m.groundPaint.strokes = [];
  if (m.neighbors != null) {
    if (Array.isArray(m.neighbors)) {
      m.neighbors = m.neighbors.map(normalizeNeighborEntry).filter(Boolean);
      if (!m.neighbors.length) delete m.neighbors;
    } else {
      delete m.neighbors;
    }
  }
  if (m.terrain && (!Array.isArray(m.terrain.heights) || !(m.terrain.nx > 1) || !(m.terrain.nz > 1))) delete m.terrain;
  return m;
}

// ---------------------------------------------------------------- catalog
function flattenCatalog(tree) {
  const idx = {};
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.id && node.defaults) { idx[node.id] = node; return; }
    if (node.children) Object.values(node.children).forEach(walk);
  };
  if (tree) Object.values(tree).forEach(walk);
  return idx;
}

const CATEGORY_GLYPHS = {
  house: 'HS', timber: 'HS', stone: 'HS', stone2: 'HS', wood: 'HS',
  church: 'CH', tower: 'TW', nave: 'CH', tavern: 'TN', castle: 'CS',
  civic: 'CV', military: 'ML', farm: 'FM', wonder: 'WD',
  fortification: 'WL', wall: 'WL', gate: 'GT', market: 'MK',
  well: 'WL', stall: 'ST', cart: 'CT', table: 'TB',
  yard: 'YD', fence: 'FN', gravestone: 'GS', poles: 'LP',
  lampPost: 'LP', siege: 'SG', camp: 'CP',
  props: 'PR', containers: 'CN', workshop: 'WS',
  barrel: 'BR', crate: 'CR', sack: 'SK', hayBale: 'HY',
  interior: 'IN', walls: 'WL', floor: 'FL', floors: 'FL', stairs: 'ST',
  tunnels: 'TN', tunnel: 'TN', portal: 'TN', straight: 'TN', corner: 'TN', junction: 'TN',
  railing: 'RL', furniture: 'FR', hearth: 'HR',
  traversal: 'TR', tightrope: 'RP', flag: 'FL', ledge: 'LG', pickups: 'PK', herb: 'HB',
};

function glyphForPrefab(id) {
  const parts = id.split('.');
  const leaf = parts[parts.length - 1];
  const sub = parts.length > 2 ? parts[2] : parts[1];
  return CATEGORY_GLYPHS[leaf] || CATEGORY_GLYPHS[sub] || parts[0].slice(0, 2).toUpperCase();
}

function buildPalette() {
  const tree = world?.catalog || {};
  const sections = [];
  for (const [catKey, catNode] of Object.entries(tree)) {
    const leaves = [];
    const walk = (node) => {
      if (!node) return;
      if (node.id && node.defaults) { leaves.push(node); return; }
      if (node.children) Object.values(node.children).forEach(walk);
    };
    if (catNode?.children) Object.values(catNode.children).forEach(walk);
    if (leaves.length) sections.push({ key: catKey, label: catNode.label || catKey, leaves });
  }
  let total = 0;
  paletteEl.innerHTML = '';
  for (const sec of sections) {
    const details = document.createElement('details');
    details.open = true;
    details.dataset.section = sec.key;
    const summary = document.createElement('summary');
    summary.innerHTML = `<span>${escapeHtml(sec.label)}</span><span class="count">${sec.leaves.length}</span>`;
    details.appendChild(summary);
    const items = document.createElement('div');
    items.className = 'palette-items';
    for (const leaf of sec.leaves) {
      total++;
      const pmeta = prefabMeta(leaf.id);
      const card = document.createElement('div');
      card.className = 'prefab-card';
      card.draggable = true;
      card.dataset.prefab = leaf.id;
      card.dataset.category = sec.key;
      card.dataset.search = `${leaf.label} ${leaf.id} ${pmeta.tags.join(' ')}`.toLowerCase();
      card.title = `${leaf.label}\n${leaf.id}\nTags: ${pmeta.tags.join(', ')}\nDrag onto the map (double-click to place at view centre)`;
      const thumbHtml = pmeta.thumbnail ? `<img class="thumb" src="${pmeta.thumbnail}" alt="">` : `<span class="glyph">${glyphForPrefab(leaf.id)}</span>`;
      card.innerHTML = `${thumbHtml}<span class="txt"><div class="label">${escapeHtml(leaf.label || leaf.id)}</div><div class="id">${escapeHtml(leaf.id)}</div></span>`;
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', leaf.id);
        e.dataTransfer.effectAllowed = 'copy';
        card.classList.add('dragging');
        paletteDragActive = true;
        document.body.dataset.draggingPrefab = leaf.id;
        ensureGhost(leaf.id);
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        paletteDragActive = false;
        delete document.body.dataset.draggingPrefab;
        $('dropHint').classList.add('hidden');
        hideGhost();
      });
      card.addEventListener('dblclick', () => addPrefabAt(leaf.id, panX, panZ));
      items.appendChild(card);
    }
    details.appendChild(items);
    paletteEl.appendChild(details);
  }
  $('prefabCount').textContent = `${total} prefabs`;
  buildPaletteFilters(sections);
  filterPalette();
}

function buildPaletteFilters(sections) {
  const root = $('paletteFilters');
  if (!root) return;
  root.innerHTML = '';
  const add = (key, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'palette-filter' + (paletteCategoryFilter === key ? ' active' : '');
    b.textContent = label;
    b.dataset.filter = key;
    b.addEventListener('click', () => {
      paletteCategoryFilter = key;
      for (const el of root.querySelectorAll('.palette-filter')) el.classList.toggle('active', el.dataset.filter === key);
      filterPalette();
    });
    root.appendChild(b);
  };
  add('all', 'All');
  for (const sec of sections) add(sec.key, sec.label.split(' ')[0]);
}

function filterPalette() {
  const q = paletteSearch.value.trim().toLowerCase();
  for (const details of paletteEl.querySelectorAll('details')) {
    let visible = 0;
    const catOk = paletteCategoryFilter === 'all' || details.dataset.section === paletteCategoryFilter;
    for (const card of details.querySelectorAll('.prefab-card')) {
      const match = catOk && (!q || card.dataset.search.includes(q));
      card.style.display = match ? '' : 'none';
      if (match) visible++;
    }
    details.style.display = visible ? '' : 'none';
    if ((q || paletteCategoryFilter !== 'all') && visible) details.open = true;
  }
}

// ---------------------------------------------------------------- world rebuild
function buildGrid() {
  for (const child of gridGroup.children) child.geometry?.dispose();
  clearChildren(gridGroup);
  const b = map.bounds;
  const step = Math.max(0.1, gridSize);
  const minor = [];
  const major = [];
  const eps = 1e-4;
  const isMajor = (v) => Math.abs(v / 5 - Math.round(v / 5)) < 1e-6;
  const addLine = (arr, x1, z1, x2, z2) => { arr.push(x1, 0.1, z1, x2, 0.1, z2); };
  for (let x = Math.ceil(b.minX / step) * step; x <= b.maxX + eps; x += step) {
    addLine(isMajor(x) ? major : minor, x, b.minZ, x, b.maxZ);
  }
  for (let z = Math.ceil(b.minZ / step) * step; z <= b.maxZ + eps; z += step) {
    addLine(isMajor(z) ? major : minor, b.minX, z, b.maxX, z);
  }
  const mk = (arr, mat) => {
    if (!arr.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = 4;
    gridGroup.add(lines);
  };
  mk(minor, gridMatMinor);
  mk(major, gridMatMajor);
  const border = [
    b.minX, 0.11, b.minZ, b.maxX, 0.11, b.minZ,
    b.maxX, 0.11, b.minZ, b.maxX, 0.11, b.maxZ,
    b.maxX, 0.11, b.maxZ, b.minX, 0.11, b.maxZ,
    b.minX, 0.11, b.maxZ, b.minX, 0.11, b.minZ,
  ];
  const bgeo = new THREE.BufferGeometry();
  bgeo.setAttribute('position', new THREE.Float32BufferAttribute(border, 3));
  const blines = new THREE.LineSegments(bgeo, gridMatBorder);
  blines.renderOrder = 4;
  gridGroup.add(blines);
  gridGroup.visible = showGrid;
}

function surfaceYAt(x, z) {
  if (!world) return 0;
  const rc = new THREE.Raycaster(new THREE.Vector3(x, 150, z), new THREE.Vector3(0, -1, 0), 0, 300);
  const hits = rc.intersectObject(container, true);
  for (const h of hits) {
    // ignore the huge outer backdrop and the transparent paint plane
    if (h.object.name === 'ground-outer' || h.object.name === 'ground-paint') continue;
    return h.point.y;
  }
  return 0;
}

function rebuildHerbMarkers() {
  clearChildren(herbRoot);
  if (!world) return;
  container.updateMatrixWorld(true);
  map.objects.forEach((o, i) => {
    if (o.prefab !== 'pickups.herb') return;
    const x = o.x ?? 0, z = o.z ?? 0;
    const y = surfaceYAt(x, z) + 0.16;
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const ring = new THREE.Mesh(markerGeos.herbRing, markerMats.herb);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 900;
    g.add(ring);
    const core = new THREE.Mesh(markerGeos.herbCore, markerMats.herbCore);
    core.position.y = 0.22;
    core.renderOrder = 900;
    g.add(core);
    g.userData.mapIndex = i;
    g.userData.editorMarker = 'herb';
    herbRoot.add(g);
    groupByIndex.set(i, g);
  });
}

function rebuildSpawnMarkers() {
  clearChildren(markersRoot);
  const sp = map.playerSpawn;
  const pg = new THREE.Group();
  pg.position.set(sp.x ?? 0, 0.16, sp.z ?? 0);
  pg.rotation.y = sp.yaw ?? 0;
  const pr = new THREE.Mesh(markerGeos.ring, markerMats.player);
  pr.rotation.x = -Math.PI / 2;
  pr.renderOrder = 910;
  pg.add(pr);
  const inner = new THREE.Mesh(markerGeos.inner, markerMats.player);
  inner.rotation.x = -Math.PI / 2;
  inner.renderOrder = 910;
  pg.add(inner);
  const arrow = new THREE.Mesh(markerGeos.arrow, markerMats.playerArrow);
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.set(0, 0.08, -0.32);
  arrow.renderOrder = 910;
  pg.add(arrow);
  pg.userData.editorHandle = { kind: 'playerSpawn' };
  pg.name = 'PlayerSpawnMarker';
  markersRoot.add(pg);

  (map.zombieSpawns || []).forEach((zs, i) => {
    const zg = new THREE.Group();
    zg.position.set(zs.x ?? 0, 0.15, zs.z ?? 0);
    const ring = new THREE.Mesh(markerGeos.zombieRing, markerMats.zombie);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 905;
    zg.add(ring);
    const dot = new THREE.Mesh(markerGeos.inner, markerMats.zombie);
    dot.rotation.x = -Math.PI / 2;
    dot.scale.setScalar(0.75);
    dot.renderOrder = 905;
    zg.add(dot);
    zg.userData.editorHandle = { kind: 'zombie', index: i };
    zg.name = `ZombieSpawnMarker_${i}`;
    markersRoot.add(zg);
  });
}

function rebuildWorld() {
  ensureMapShape(map);
  if (container) {
    scene.remove(container);
    disposeTree(container);
  }
  if (world?.paint?.texture) world.paint.texture.dispose();
  container = new THREE.Group();
  container.name = 'EditorWorld';
  scene.add(container);

  world = buildVillage(container, {
    map, mapId: currentMapId, ignoreDraft: true, forcePaintCanvas: true, paintMaxDim: 1024,
  });
  // Downgrade matte PBR materials to MeshLambertMaterial in the editor so
  // integrated laptop GPUs skip GGX specular math across hundreds of buildings.
  const lambertCache = new Map();
  const toLambert = (m) => {
    if (!m || !m.isMeshStandardMaterial || m.metalnessMap || m.roughnessMap || m.normalMap || m.bumpMap || m.envMap) return m;
    if ((m.roughness ?? 0.9) < 0.7 || (m.metalness ?? 0) > 0.15) return m;
    let lm = lambertCache.get(m);
    if (!lm) {
      lm = new THREE.MeshLambertMaterial({
        color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
        map: m.map || null,
        emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0x000000),
        emissiveIntensity: m.emissiveIntensity ?? 1,
        transparent: !!m.transparent,
        opacity: m.opacity ?? 1,
        side: m.side ?? THREE.FrontSide,
        depthWrite: m.depthWrite !== false,
        polygonOffset: !!m.polygonOffset,
        polygonOffsetFactor: m.polygonOffsetFactor ?? 0,
        polygonOffsetUnits: m.polygonOffsetUnits ?? 0,
      });
      lambertCache.set(m, lm);
    }
    return lm;
  };
  container.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    if (Array.isArray(obj.material)) obj.material = obj.material.map(toLambert);
    else obj.material = toLambert(obj.material);
  });
  markDirtyRender();
  if (!catalogIndex || Object.keys(catalogIndex).length === 0) {
    catalogTree = world.catalog;
    catalogIndex = flattenCatalog(world.catalog);
  }
  groupByIndex = new Map();
  for (const inst of world.instances) groupByIndex.set(inst.mapIndex, inst.group);

  paintCtx = world.paint ? world.paint.canvas.getContext('2d') : null;
  paintTexture = world.paint?.texture || null;
  paintDirty = false;

  rebuildHerbMarkers();
  rebuildSpawnMarkers();
  rebuildLedgesOverlay();
  rebuildNeighborsOverlay();
  buildGrid();
  applyLayerVisibility();
  refreshSelectionOutline();
  if (interiorFocus) {
    const fo = map.objects[interiorFocus.idx];
    if (!isHollowBuilding(fo)) exitInteriorFocus(true);
    else {
      applyInteriorFocusVisibility();
      updateInteriorFocusCutaway();
    }
  }
}

function setShowLedges(on) {
  showLedges = !!on;
  const el = $('ledgesToggle');
  if (el) el.checked = showLedges;
  ledgesOverlayGroup.visible = showLedges;
  if (showLedges) rebuildLedgesOverlay();
}

function rebuildLedgesOverlay() {
  while (ledgesOverlayGroup.children.length) {
    const ch = ledgesOverlayGroup.children.pop();
    disposeTree(ch);
  }
  if (!world || !showLedges) return;
  const { targets, blockedSegments } = buildClimbTargets(world);
  const autoPts = [], customMantlePts = [], handholdPts = [], blockedPts = [];
  const pushSegWithTick = (arr, x1, z1, x2, z2, y, nx, nz, tickLen = 0.42) => {
    arr.push(x1, y, z1, x2, y, z2);
    const mx = (x1 + x2) * 0.5, mz = (z1 + z2) * 0.5;
    arr.push(mx, y, mz, mx + nx * tickLen, y, mz + nz * tickLen);
  };
  for (const t of targets) {
    if (t.kind === 'ledge' || t.kind === 'eave') {
      const x1 = t.ox, z1 = t.oz, x2 = t.ox + t.tx * t.width, z2 = t.oz + t.tz * t.width;
      const dst = !t.custom ? autoPts : (t.mantle === false ? handholdPts : customMantlePts);
      pushSegWithTick(dst, x1, z1, x2, z2, t.topY + 0.05, t.nx, t.nz, t.custom ? 0.55 : 0.35);
    } else if (t.kind === 'rect') {
      const y = t.topY + 0.05;
      const p0 = colliderLocalToWorldPoint(t, -t.hw, -t.hd);
      const p1 = colliderLocalToWorldPoint(t,  t.hw, -t.hd);
      const p2 = colliderLocalToWorldPoint(t,  t.hw,  t.hd);
      const p3 = colliderLocalToWorldPoint(t, -t.hw,  t.hd);
      autoPts.push(p0.x, y, p0.z, p1.x, y, p1.z, p1.x, y, p1.z, p2.x, y, p2.z,
        p2.x, y, p2.z, p3.x, y, p3.z, p3.x, y, p3.z, p0.x, y, p0.z);
    } else if (t.kind === 'circle') {
      const y = t.topY + 0.05;
      const segs = 16;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
        autoPts.push(
          t.cx + Math.cos(a0) * t.r, y, t.cz + Math.sin(a0) * t.r,
          t.cx + Math.cos(a1) * t.r, y, t.cz + Math.sin(a1) * t.r,
        );
      }
    }
  }
  for (const b of blockedSegments) {
    const x1 = b.ox, z1 = b.oz, x2 = b.ox + b.tx * b.width, z2 = b.oz + b.tz * b.width;
    const y = b.topY + 0.08;
    blockedPts.push(x1, y, z1, x2, y, z2);
    // Cross-ticks along blocked/damaged spans so they stand out clearly.
    const steps = Math.max(1, Math.floor(b.width / 1.5));
    for (let k = 1; k <= steps; k++) {
      const u = (k / (steps + 1)) * b.width;
      const px = x1 + b.tx * u, pz = z1 + b.tz * u;
      blockedPts.push(px - b.nx * 0.22, y, pz - b.nz * 0.22, px + b.nx * 0.22, y, pz + b.nz * 0.22);
    }
  }
  const addLines = (pts, color, opacity = 0.9, order = 910) => {
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color, transparent: true, opacity, depthTest: false, depthWrite: false,
    }));
    ls.renderOrder = order;
    ledgesOverlayGroup.add(ls);
  };
  addLines(autoPts, 0x38f2ff, 0.72, 910);
  addLines(customMantlePts, 0x52ff9a, 0.96, 912);
  addLines(handholdPts, 0xffb838, 0.96, 913);
  addLines(blockedPts, 0xff4646, 0.95, 914);
}

// ---------------------------------------------------------------- multi-cell neighbor helpers & seam overlay
function getLiveNeighborOpts() {
  return { preferDraft: true, overrideMaps: map ? { [currentMapId]: map } : undefined };
}

function setShowNeighbors(on) {
  showNeighbors = !!on;
  const el = $('neighborsToggle');
  if (el) el.checked = showNeighbors;
  neighborsOverlayGroup.visible = showNeighbors;
  rebuildNeighborsOverlay();
  markDirtyRender();
}

function makeNeighborLabelSprite(title, sub) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(13, 21, 30, 0.78)';
  ctx.strokeStyle = 'rgba(99, 210, 255, 0.72)';
  ctx.lineWidth = 4;
  ctx.fillRect(6, 6, c.width - 12, c.height - 12);
  ctx.strokeRect(6, 6, c.width - 12, c.height - 12);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#d8f1ff';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.fillText(title, c.width / 2, 48);
  ctx.fillStyle = '#8ec5df';
  ctx.font = '24px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(sub, c.width / 2, 90);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 930;
  return sp;
}

function describeNeighborRelation(cb, nb, dx, dz) {
  const tol = 2.0;
  const xOverlap = Math.min(cb.maxX, nb.maxX) - Math.max(cb.minX, nb.minX);
  const zOverlap = Math.min(cb.maxZ, nb.maxZ) - Math.max(cb.minZ, nb.minZ);
  if (zOverlap > 1 && Math.abs(nb.maxX - cb.minX) <= tol) return `West seam @ x=${round3(cb.minX)}`;
  if (zOverlap > 1 && Math.abs(nb.minX - cb.maxX) <= tol) return `East seam @ x=${round3(cb.maxX)}`;
  if (xOverlap > 1 && Math.abs(nb.maxZ - cb.minZ) <= tol) return `North seam @ z=${round3(cb.minZ)}`;
  if (xOverlap > 1 && Math.abs(nb.minZ - cb.maxZ) <= tol) return `South seam @ z=${round3(cb.maxZ)}`;
  if (xOverlap > 0 && zOverlap > 0) return `Overlaps (${Math.round(xOverlap)}×${Math.round(zOverlap)} m)`;
  if (dx || dz) return `Offset (${round3(dx)}, ${round3(dz)})`;
  return `${Math.round(nb.maxX - nb.minX)}×${Math.round(nb.maxZ - nb.minZ)} m`;
}

function rebuildNeighborsOverlay() {
  while (neighborsOverlayGroup.children.length) {
    const ch = neighborsOverlayGroup.children.pop();
    disposeTree(ch);
  }
  if (!showNeighbors || !map || isCompositeMap(map)) return;
  const connected = getConnectedCells(currentMapId, getLiveNeighborOpts());
  if (connected.length <= 1) return;

  const cb = map.bounds;
  const borderPts = [];
  const seamPts = [];
  const footprintPts = [];
  const roadPts = [];
  const BORDER_BAND = 52; // metres outside current cell to preview neighbor geometry

  const pushRect = (arr, x0, z0, x1, z1, y) => {
    arr.push(x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0);
  };
  const pushRotRect = (arr, cx, cz, hw, hd, ry, y) => {
    const c = Math.cos(ry || 0), s = Math.sin(ry || 0);
    const pt = (lx, lz) => [cx + lx * c + lz * s, cz - lx * s + lz * c];
    const p0 = pt(-hw, -hd), p1 = pt(hw, -hd), p2 = pt(hw, hd), p3 = pt(-hw, hd);
    arr.push(
      p0[0], y, p0[1], p1[0], y, p1[1],
      p1[0], y, p1[1], p2[0], y, p2[1],
      p2[0], y, p2[1], p3[0], y, p3[1],
      p3[0], y, p3[1], p0[0], y, p0[1],
    );
  };
  const nearCurrent = (x, z, pad = BORDER_BAND) => (
    x >= cb.minX - pad && x <= cb.maxX + pad && z >= cb.minZ - pad && z <= cb.maxZ + pad
  );

  for (let ci = 1; ci < connected.length; ci++) {
    const entry = connected[ci];
    const nm = entry.map;
    if (!nm?.bounds) continue;
    const dx = entry.dx || 0, dz = entry.dz || 0;
    const nb = {
      minX: nm.bounds.minX + dx,
      maxX: nm.bounds.maxX + dx,
      minZ: nm.bounds.minZ + dz,
      maxZ: nm.bounds.maxZ + dz,
    };
    const yBase = 0.35;
    pushRect(borderPts, nb.minX, nb.minZ, nb.maxX, nb.maxZ, yBase);

    // Highlight shared seam segment(s) with current cell in bright green
    const tol = 2.0;
    const x0 = Math.max(cb.minX, nb.minX), x1 = Math.min(cb.maxX, nb.maxX);
    const z0 = Math.max(cb.minZ, nb.minZ), z1 = Math.min(cb.maxZ, nb.maxZ);
    let labelX = (nb.minX + nb.maxX) * 0.5;
    let labelZ = (nb.minZ + nb.maxZ) * 0.5;
    if (z1 > z0 + 1 && Math.abs(nb.maxX - cb.minX) <= tol) {
      seamPts.push(cb.minX, yBase + 0.25, z0, cb.minX, yBase + 0.25, z1);
      labelX = cb.minX - Math.min(28, (nb.maxX - nb.minX) * 0.25);
      labelZ = (z0 + z1) * 0.5;
    } else if (z1 > z0 + 1 && Math.abs(nb.minX - cb.maxX) <= tol) {
      seamPts.push(cb.maxX, yBase + 0.25, z0, cb.maxX, yBase + 0.25, z1);
      labelX = cb.maxX + Math.min(28, (nb.maxX - nb.minX) * 0.25);
      labelZ = (z0 + z1) * 0.5;
    } else if (x1 > x0 + 1 && Math.abs(nb.maxZ - cb.minZ) <= tol) {
      seamPts.push(x0, yBase + 0.25, cb.minZ, x1, yBase + 0.25, cb.minZ);
      labelX = (x0 + x1) * 0.5;
      labelZ = cb.minZ - Math.min(28, (nb.maxZ - nb.minZ) * 0.25);
    } else if (x1 > x0 + 1 && Math.abs(nb.minZ - cb.maxZ) <= tol) {
      seamPts.push(x0, yBase + 0.25, cb.maxZ, x1, yBase + 0.25, cb.maxZ);
      labelX = (x0 + x1) * 0.5;
      labelZ = cb.maxZ + Math.min(28, (nb.maxZ - nb.minZ) * 0.25);
    }

    // Label sprite near the shared seam
    const label = makeNeighborLabelSprite(
      entry.id,
      `${Math.round(nb.maxX - nb.minX)}×${Math.round(nb.maxZ - nb.minZ)} m · ${(nm.objects || []).length} obj`
    );
    const labelW = clamp(Math.min(nb.maxX - nb.minX, nb.maxZ - nb.minZ) * 0.22, 18, 46);
    label.scale.set(labelW, labelW * 0.25, 1);
    label.position.set(labelX, 4.5, labelZ);
    neighborsOverlayGroup.add(label);

    // Lightweight wireframe footprints of neighbor objects near the shared border
    for (const o of (nm.objects || [])) {
      if (Array.isArray(o.points) && o.points.length >= 2) {
        const segN = (o.closed && o.points.length >= 3) ? o.points.length : o.points.length - 1;
        for (let si = 0; si < segN; si++) {
          const pa = o.points[si], pb = o.points[(si + 1) % o.points.length];
          const ax = pa[0] + dx, az = pa[1] + dz, bx = pb[0] + dx, bz = pb[1] + dz;
          if (nearCurrent(ax, az) || nearCurrent(bx, bz)) {
            footprintPts.push(ax, yBase + 0.15, az, bx, yBase + 0.15, bz);
          }
        }
        continue;
      }
      if (o.prefab === 'structures.yard.fence') {
        const ax = (o.x1 ?? 0) + dx, az = (o.z1 ?? 0) + dz;
        const bx = (o.x2 ?? 0) + dx, bz = (o.z2 ?? 0) + dz;
        if (nearCurrent(ax, az) || nearCurrent(bx, bz)) {
          footprintPts.push(ax, yBase + 0.1, az, bx, yBase + 0.1, bz);
        }
        continue;
      }
      if (o.prefab === 'traversal.tightrope' || o.prefab === 'traversal.ledge') {
        if (Array.isArray(o.from) && Array.isArray(o.to)) {
          const ax = o.from[0] + dx, az = o.from[2] + dz;
          const bx = o.to[0] + dx, bz = o.to[2] + dz;
          if (nearCurrent(ax, az) || nearCurrent(bx, bz)) {
            footprintPts.push(ax, o.from[1] || 3, az, bx, o.to[1] || 3, bz);
          }
        }
        continue;
      }
      const ox = (o.x ?? 0) + dx, oz = (o.z ?? 0) + dz;
      if (!nearCurrent(ox, oz)) continue;
      const cat = o.prefab.split('.')[0];
      if (cat !== 'buildings' && cat !== 'structures' && cat !== 'tunnels') continue;
      const def = catalogIndex[o.prefab]?.defaults || {};
      const w = o.w ?? def.w ?? (o.axis === 'z' ? (o.thick ?? def.thick ?? 1.2) : (o.len ?? def.len ?? 4));
      const d = o.d ?? def.d ?? (o.axis === 'z' ? (o.len ?? def.len ?? 4) : (o.thick ?? def.thick ?? 1.2));
      const ry = Number.isFinite(o.ry) ? o.ry : 0;
      const oy = Number.isFinite(o.elev) ? o.elev + 0.25 : yBase + 0.15;
      pushRotRect(footprintPts, ox, oz, w * 0.5, d * 0.5, ry, oy);
    }

    // Neighbor road ribbons near the border (for seamless road alignment!)
    if (nm.groundShapes?.ribbons) {
      for (const rib of nm.groundShapes.ribbons) {
        const pts = rib.pts;
        if (!Array.isArray(pts) || pts.length < 2) continue;
        for (let i = 0; i < pts.length - 1; i++) {
          const ax = pts[i][0] + dx, az = pts[i][1] + dz;
          const bx = pts[i + 1][0] + dx, bz = pts[i + 1][1] + dz;
          if (nearCurrent(ax, az, BORDER_BAND + 12) || nearCurrent(bx, bz, BORDER_BAND + 12)) {
            roadPts.push(ax, yBase + 0.12, az, bx, yBase + 0.12, bz);
          }
        }
      }
    }
  }

  const addLines = (pts, color, opacity, order) => {
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color, transparent: true, opacity, depthTest: false, depthWrite: false,
    }));
    ls.renderOrder = order;
    neighborsOverlayGroup.add(ls);
  };
  addLines(borderPts, 0x63d2ff, 0.72, 902);
  addLines(footprintPts, 0x8adfff, 0.42, 903);
  addLines(roadPts, 0xf5c96e, 0.55, 904);
  addLines(seamPts, 0x52ff9a, 0.96, 906);
}

function connectNeighborCell(targetId, dx = 0, dz = 0) {
  const canonical = resolveBuiltinMapId(targetId) || normalizeMapId(targetId);
  if (!canonical || canonical === currentMapId) return;
  if (isCompositeMap(canonical)) {
    showToast('Cannot connect a stitched composite map — connect individual cells instead', true);
    return;
  }
  if (!Array.isArray(map.neighbors)) map.neighbors = [];
  const nx = Number.isFinite(Number(dx)) ? round3(Number(dx)) : 0;
  const nz = Number.isFinite(Number(dz)) ? round3(Number(dz)) : 0;
  const existing = map.neighbors.find((n) => (resolveBuiltinMapId(n.id) || normalizeMapId(n.id)) === canonical);
  if (existing) {
    existing.id = canonical; existing.dx = nx; existing.dz = nz;
  } else {
    map.neighbors.push({ id: canonical, dx: nx, dz: nz });
  }
  if (!showNeighbors) setShowNeighbors(true);
  else rebuildNeighborsOverlay();
  refreshInspector();
  updateTopbar();
  pushHistory(`Connect cell ${canonical}`);
  showToast(`Connected cell: ${canonical}`);
}

function unlinkNeighborCell(targetId) {
  const canonical = resolveBuiltinMapId(targetId) || normalizeMapId(targetId);
  let changedSelf = false;
  if (Array.isArray(map.neighbors)) {
    const before = map.neighbors.length;
    map.neighbors = map.neighbors.filter((n) => (resolveBuiltinMapId(n.id) || normalizeMapId(n.id)) !== canonical);
    if (!map.neighbors.length) delete map.neighbors;
    changedSelf = (map.neighbors?.length || 0) !== before;
  }
  // If the neighbor cell also holds a reciprocal link to currentMapId, remove
  // it from that cell's draft so the unlink actually disconnects both directions.
  const other = getSingleMap(canonical, { preferDraft: true });
  if (other && Array.isArray(other.neighbors)) {
    const filtered = other.neighbors
      .map(normalizeNeighborEntry)
      .filter((n) => n && (resolveBuiltinMapId(n.id) || normalizeMapId(n.id)) !== currentMapId);
    if (filtered.length !== other.neighbors.length) {
      const updated = clone(other);
      if (filtered.length) updated.neighbors = filtered;
      else delete updated.neighbors;
      const otherBuiltin = resolveBuiltinMapId(canonical);
      updated._baseRevision = otherBuiltin ? MAPS[otherBuiltin].revision : undefined;
      saveDraftMap(canonical, updated);
    }
  }
  rebuildNeighborsOverlay();
  refreshInspector();
  updateTopbar();
  if (changedSelf) pushHistory(`Unlink cell ${canonical}`);
  showToast(`Disconnected cell: ${canonical}`);
}

function jumpToNeighborCell(targetId) {
  const canonical = resolveBuiltinMapId(targetId) || normalizeMapId(targetId);
  if (!canonical || canonical === currentMapId) return;
  if (dirty) {
    if (!confirm(`Save changes to "${currentMapId}" and switch to "${canonical}"?`)) return;
    if (!saveCurrent()) return;
  }
  loadMap(canonical);
}

function applyLayerVisibility() {
  if (!map) return;
  map.objects.forEach((o, i) => {
    const g = groupByIndex.get(i);
    if (!g) return;
    const cat = o.prefab.split('.')[0];
    g.visible = layerVisibility[cat] !== false;
  });
  if (herbRoot) herbRoot.visible = layerVisibility.pickups !== false;
}

function selectedMarkerGroup() {
  if (!selectedHandle) return null;
  if (selectedHandle.kind === 'playerSpawn') return markersRoot.getObjectByName('PlayerSpawnMarker');
  if (selectedHandle.kind === 'zombie') {
    const g = markersRoot.getObjectByName(`ZombieSpawnMarker_${selectedHandle.index}`);
    return g || null;
  }
  return null;
}

function refreshSelectionOutline() {
  clearChildren(selectionRoot);
  for (const idx of selection) {
    const g = groupByIndex.get(idx);
    if (!g || !isVisibleChain(g)) continue;
    if (interiorFocus && idx === interiorFocus.idx) continue; // cutaway shell: skip bulky roof AABB outline
    g.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(g);
    if (box.isEmpty()) continue;
    box.expandByScalar(0.06);
    const helper = new THREE.Box3Helper(box, 0xffd24a);
    helper.material.depthTest = false;
    helper.material.transparent = true;
    helper.material.opacity = 0.95;
    helper.renderOrder = 990;
    selectionRoot.add(helper);
  }
  const mg = selectedMarkerGroup();
  if (mg) {
    const ring = new THREE.Mesh(markerGeos.ring, markerMats.selHandle);
    ring.rotation.x = -Math.PI / 2;
    ring.scale.setScalar(1.35);
    ring.position.copy(mg.position);
    ring.position.y += 0.02;
    ring.renderOrder = 995;
    selectionRoot.add(ring);
  }
  rebuildPathHandles();
}

// ---------------------------------------------------------------- polyline path handles (SVG-style nodes)
const pathNodeGeo = new THREE.SphereGeometry(0.45, 10, 8);
const pathMidGeo = new THREE.OctahedronGeometry(0.32, 0);
const pathHandleMats = {
  start: new THREE.MeshBasicMaterial({ color: 0x52ff9a, depthTest: false, transparent: true, opacity: 0.96 }),
  node: new THREE.MeshBasicMaterial({ color: 0xffd24a, depthTest: false, transparent: true, opacity: 0.95 }),
  inner: new THREE.MeshBasicMaterial({ color: 0xff9154, depthTest: false, transparent: true, opacity: 0.95 }),
  tower: new THREE.MeshBasicMaterial({ color: 0xc078ff, depthTest: false, transparent: true, opacity: 0.96 }),
  straight: new THREE.MeshBasicMaterial({ color: 0xb8d8ff, depthTest: false, transparent: true, opacity: 0.92 }),
  mid: new THREE.MeshBasicMaterial({ color: 0x38f2ff, depthTest: false, transparent: true, opacity: 0.92 }),
  line: new THREE.LineBasicMaterial({ color: 0xffd24a, depthTest: false, transparent: true, opacity: 0.95 }),
  dir: new THREE.LineBasicMaterial({ color: 0x52ff9a, depthTest: false, transparent: true, opacity: 0.92 }),
};

function isPolylineObj(o) {
  return !!(o && Array.isArray(o.points));
}

function pathNodeScale() {
  return clamp(camDist * 0.014, 0.55, 2.8);
}

function scalePathHandles() {
  if (!pathHandlesRoot.children.length) return;
  const s = pathNodeScale();
  for (const ch of pathHandlesRoot.children) {
    if (ch.userData?.isPathHandleMesh) ch.scale.setScalar(s);
  }
}

function rebuildPathHandles() {
  while (pathHandlesRoot.children.length) {
    const ch = pathHandlesRoot.children.pop();
    if (ch.isLine || ch.isLineSegments) ch.geometry?.dispose?.();
  }
  if (!map || selection.size !== 1 || selectedHandle) return;
  const idx = [...selection][0];
  const o = map.objects[idx];
  if (!isPolylineObj(o) || o.points.length < 2) return;

  const pts = o.points;
  const closed = !!o.closed && pts.length >= 3;
  const styleSpec = WALL_PATH_STYLES[o.style] || WALL_PATH_STYLES.stone;
  const yOff = (Number.isFinite(o.h) ? o.h : styleSpec.h) + 0.45;
  const fixedElev = Number.isFinite(o.elev) ? o.elev : null;
  const yAt = (x, z) => (fixedElev !== null ? fixedElev : rawTerrainH(x, z)) + yOff;
  const s = pathNodeScale();

  // Centerline + direction arrows & right-hand (+Z outward face) ticks
  const segCount = closed ? pts.length : pts.length - 1;
  const linePos = [];
  const dirPos = [];
  for (let i = 0; i < segCount; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ay = yAt(a[0], a[1]), by = yAt(b[0], b[1]);
    linePos.push(a[0], ay, a[1], b[0], by, b[1]);
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len > 0.6) {
      const ux = dx / len, uz = dz / len;
      // Right-hand side of travel (+Z in local segment coords) = (-uz, ux)
      const rx = -uz, rz = ux;
      const mx = (a[0] + b[0]) * 0.5, mz = (a[1] + b[1]) * 0.5;
      const my = (ay + by) * 0.5 + 0.06;
      const aw = Math.min(0.65, len * 0.16);
      // Forward arrowhead chevron
      const tipX = mx + ux * aw * 0.6, tipZ = mz + uz * aw * 0.6;
      const backX = mx - ux * aw * 0.4, backZ = mz - uz * aw * 0.4;
      dirPos.push(
        tipX, my, tipZ, backX + rx * aw * 0.48, my, backZ + rz * aw * 0.48,
        tipX, my, tipZ, backX - rx * aw * 0.48, my, backZ - rz * aw * 0.48,
      );
      // Short outward-facing normal tick on right (+Z) side
      dirPos.push(mx, my, mz, mx + rx * (aw * 0.9), my, mz + rz * (aw * 0.9));

      // Midpoint '+' insert handle
      const midMesh = new THREE.Mesh(pathMidGeo, pathHandleMats.mid);
      midMesh.position.set(mx, my, mz);
      midMesh.scale.setScalar(s);
      midMesh.renderOrder = 996;
      midMesh.userData = { isPathHandleMesh: true, handle: { kind: 'pathMid', mapIndex: idx, afterIndex: i } };
      pathHandlesRoot.add(midMesh);
    }
  }
  if (linePos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
    const ls = new THREE.LineSegments(geo, pathHandleMats.line);
    ls.renderOrder = 994;
    pathHandlesRoot.add(ls);
  }
  if (dirPos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(dirPos, 3));
    const ls = new THREE.LineSegments(geo, pathHandleMats.dir);
    ls.renderOrder = 995;
    pathHandlesRoot.add(ls);
  }

  // Vertex node handles (color-coded by smart node role: end / outer / inner / tower / straight)
  const nodeInfos = classifyWallPathNodes(pts, closed);
  for (let vi = 0; vi < pts.length; vi++) {
    const [vx, vz] = pts[vi];
    const info = nodeInfos[vi];
    const kind = info?.kind || 'outer';
    const mat = kind === 'end' ? pathHandleMats.start
      : kind === 'inner' ? pathHandleMats.inner
      : kind === 'tower' ? pathHandleMats.tower
      : (kind === 'straight' || kind === 'flush') ? pathHandleMats.straight
      : pathHandleMats.node;
    const m = new THREE.Mesh(pathNodeGeo, mat);
    m.position.set(vx, yAt(vx, vz) + 0.08, vz);
    m.scale.setScalar(kind === 'tower' ? s * 1.25 : s);
    m.renderOrder = 998;
    m.userData = { isPathHandleMesh: true, handle: { kind: 'pathNode', mapIndex: idx, nodeIndex: vi } };
    pathHandlesRoot.add(m);
  }
}

// ---------------------------------------------------------------- history / save
function updateSaveState() {
  saveStateEl.textContent = dirty ? '● Unsaved' : 'Saved';
  saveStateEl.classList.toggle('dirty', dirty);
  saveStateEl.classList.toggle('saved', !dirty);
}

function markDirtyFromSnapshot() {
  dirty = savedSnapshot !== JSON.stringify(map);
  updateSaveState();
}

function pushHistory(label = 'Edit') {
  history = history.slice(0, historyIdx + 1);
  history.push(clone(map));
  if (history.length > 120) history.shift();
  historyIdx = history.length - 1;
  markDirtyFromSnapshot();
  updateTopbar();
  updateStatus();
  void label;
}

function resetHistory() {
  history = [clone(map)];
  historyIdx = 0;
  updateTopbar();
}

function restoreSelectionAfterHistory(prevSel) {
  const next = new Set();
  for (const [idx, prefab] of prevSel) {
    if (map.objects[idx] && map.objects[idx].prefab === prefab) next.add(idx);
  }
  selection = next;
  selectedHandle = null;
}

function undo() {
  if (pathDrawState) {
    if (pathDrawState.points.length > 1) {
      pathDrawState.points.pop();
      updatePathDrawPreview(pointerWorld, shiftHeld);
    } else {
      cancelPathDraw();
    }
    return;
  }
  if (historyIdx <= 0) return;
  if (paintState) return;
  const prevSel = [...selection].map((i) => [i, map.objects[i]?.prefab]);
  historyIdx--;
  map = ensureMapShape(clone(history[historyIdx]));
  restoreSelectionAfterHistory(prevSel);
  rebuildWorld();
  refreshInspector();
  markDirtyFromSnapshot();
  updateTopbar();
  updateStatus();
}

function redo() {
  if (pathDrawState) return;
  if (historyIdx >= history.length - 1) return;
  if (paintState) return;
  const prevSel = [...selection].map((i) => [i, map.objects[i]?.prefab]);
  historyIdx++;
  map = ensureMapShape(clone(history[historyIdx]));
  restoreSelectionAfterHistory(prevSel);
  rebuildWorld();
  refreshInspector();
  markDirtyFromSnapshot();
  updateTopbar();
  updateStatus();
}

function updateTopbar() {
  $('undoBtn').disabled = historyIdx <= 0;
  $('redoBtn').disabled = historyIdx >= history.length - 1;
  const pwBtn = $('playWorldBtn');
  if (pwBtn && map) {
    const connected = getConnectedCells(currentMapId, getLiveNeighborOpts());
    const n = connected.length;
    pwBtn.textContent = n > 1 ? `Play World (${n})` : 'Play World';
    pwBtn.classList.toggle('has-neighbors', n > 1);
    pwBtn.title = n > 1
      ? `Save draft and play ${n} connected cells together: ${connected.map((c) => c.id).join(', ')}`
      : 'Save draft and play in multi-cell mode (connect neighbors in the Map Inspector)';
  }
  updateSaveState();
}

function updateStatus() {
  const selCount = selection.size;
  if (selectedHandle?.kind === 'zombie') statusSel.textContent = `Zombie spawn #${selectedHandle.index + 1}`;
  else if (selectedHandle?.kind === 'playerSpawn') statusSel.textContent = 'Player spawn';
  else if (selCount === 0) statusSel.textContent = `No selection · ${map?.objects?.length ?? 0} objects`;
  else if (selCount === 1) {
    const o = map.objects[[...selection][0]];
    statusSel.textContent = `Selected: ${o?.prefab ?? '?'}`;
  } else statusSel.textContent = `${selCount} objects selected`;
  updateZoomLabel();
  updateInspectorHint();
}

function updateInspectorHint() {
  if (selectedHandle) { inspectorHint.textContent = 'spawn'; return; }
  if (selection.size === 0) { inspectorHint.textContent = 'map'; return; }
  inspectorHint.textContent = selection.size === 1 ? '1 object' : `${selection.size} objects`;
}

// ---------------------------------------------------------------- map loading / drafts
function makeBlankMap(id) {
  return {
    name: id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    bounds: { minX: -30, maxX: 30, minZ: -24, maxZ: 34 },
    playerSpawn: { x: 0, z: 8, yaw: 0 },
    ground: {
      outerRadius: 90,
      outerRepeat: 32,
      base: { tex: 'cobble', x: 0, z: 5, w: 60, h: 58 },
      overlays: [
        { tex: 'dirt', x: 0, z: 5, w: 5, h: 58 },
        { tex: 'dirt', x: 0, z: 5, w: 60, h: 5 },
      ],
    },
    groundPaint: { strokes: [] },
    objects: [],
    zombieSpawns: [],
  };
}

function refreshMapSelect() {
  const builtins = Object.keys(MAPS);
  const drafts = listDraftMapIds();
  const custom = drafts.filter((d) => !builtins.includes(d)).sort();
  const opts = [];
  for (const id of builtins) {
    const d = drafts.includes(id) ? loadDraftMap(id) : null;
    const valid = !!(d && d._baseRevision === MAPS[id].revision);
    const stale = !!(d && !valid);
    const m = valid ? d : MAPS[id];
    const suffix = valid ? '  (draft)' : stale ? '  (older draft ignored)' : '  (built-in)';
    opts.push({ id, label: `${id} — ${m?.name || id}${suffix}` });
  }
  for (const id of custom) {
    const m = loadDraftMap(id);
    opts.push({ id, label: `${id} — ${m?.name || id}  (custom draft)` });
  }
  if (!opts.some((o) => o.id === currentMapId)) {
    opts.push({ id: currentMapId, label: `${currentMapId} — ${map?.name || currentMapId}` });
  }
  mapSelect.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.id)}"${o.id === currentMapId ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

function loadMap(id, opts = {}) {
  if (interiorFocus) exitInteriorFocus(true);
  if (pathDrawState) { pathDrawState = null; clearPathDrawPreview(); }
  const key = normalizeMapId(id);
  const builtin = resolveBuiltinMapId(key);
  const canonical = builtin || key;
  const draft = opts.preferDraft === false ? null : loadDraftMap(canonical);
  const forceDraft = opts.forceDraft ?? forceDraftFromUrl;
  let loadedDraft = false;
  let staleDraft = false;
  const draftUsable = !!(draft && (!builtin || forceDraft || draft._baseRevision === MAPS[builtin].revision));
  if (draftUsable) {
    map = ensureMapShape(clone(draft));
    delete map._baseRevision;
    loadedDraft = true;
  } else if (builtin) {
    staleDraft = !!draft;
    map = ensureMapShape(clone(MAPS[builtin]));
  } else {
    map = ensureMapShape(makeBlankMap(canonical));
    saveDraftMap(canonical, map);
  }
  currentMapId = canonical;
  savedSnapshot = JSON.stringify(map);
  dirty = false;
  selection.clear();
  selectedHandle = null;
  resetHistory();
  rebuildWorld();
  fitView();
  refreshInspector();
  refreshMapSelect();
  updateTopbar();
  updateStatus();
  if (!opts.silent) {
    if (loadedDraft) showToast(`Loaded draft: ${map.name}`);
    else if (staleDraft) showToast(`Loaded source: ${map.name} (ignored older local draft)`);
    else showToast(`Loaded ${map.name}`);
  }
}

function saveCurrent() {
  try {
    ensureMapShape(map);
    const builtin = resolveBuiltinMapId(currentMapId);
    const saved = { ...map, _baseRevision: builtin ? MAPS[builtin].revision : undefined };
    saveDraftMap(currentMapId, saved);
    savedSnapshot = JSON.stringify(map);
    dirty = false;
    updateTopbar();
    refreshMapSelect();
    if (playWindow && !playWindow.closed) {
      const multiQ = playWindowMulti ? '&multi=1' : '';
      try { playWindow.location.href = `./?map=${encodeURIComponent(currentMapId)}&draft=1${multiQ}&t=${Date.now()}`; } catch { /* ignore */ }
    }
    showToast(`Saved draft: ${currentMapId}`);
    return true;
  } catch (err) {
    showToast('Save failed: ' + err.message, true);
    return false;
  }
}

function exportJs() {
  const constName = currentMapId === 'village' ? 'VILLAGE'
    : currentMapId === 'market-town' ? 'MARKET_TOWN'
      : 'MAP_' + currentMapId.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const header = `// ${map.name || currentMapId} — generated by the ZPF level editor.\n// Save as js/maps/${currentMapId}.js and register it in js/map.js, or keep the editor draft (loaded automatically by map.js).\n`;
  const out = { ...map };
  delete out._baseRevision;
  const body = `export const ${constName} = ${JSON.stringify(out, null, 2)};\n`;
  downloadFile(`${currentMapId}.js`, header + body, 'text/javascript');
  showToast(`Exported ${currentMapId}.js`);
}

function exportJson() {
  const out = { ...map };
  delete out._baseRevision;
  downloadFile(`${currentMapId}.json`, JSON.stringify(out, null, 2), 'application/json');
  showToast(`Exported ${currentMapId}.json`);
}

function importText(text, filename) {
  if (interiorFocus) exitInteriorFocus(true);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    try {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start < 0 || end <= start) throw new Error('no object found');
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch (err) {
      showToast('Import failed: ' + err.message, true);
      return;
    }
  }
  if (!parsed || !Array.isArray(parsed.objects)) {
    showToast('Import failed: file has no objects array', true);
    return;
  }
  map = ensureMapShape(clone(parsed));
  dirty = true;
  selection.clear(); selectedHandle = null;
  resetHistory();
  rebuildWorld();
  fitView();
  refreshInspector();
  markDirtyFromSnapshot();
  updateTopbar();
  updateStatus();
  showToast(`Imported ${filename || 'map'} — remember to Save`);
}

function playMap() {
  playWindowMulti = false;
  if (!saveCurrent()) return;
  const url = `./?map=${encodeURIComponent(currentMapId)}&draft=1&t=${Date.now()}`;
  if (playWindow && !playWindow.closed) {
    try { playWindow.location.href = url; playWindow.focus(); return; } catch { /* reopen below */ }
  }
  playWindow = window.open(url, '_blank');
}

function playWorld() {
  playWindowMulti = true;
  if (!saveCurrent()) return;
  const connected = getConnectedCells(currentMapId, getLiveNeighborOpts());
  if (connected.length <= 1) {
    showToast('No neighbor cells linked yet — launching single cell (connect neighbors in Map Inspector)');
  }
  const url = `./?map=${encodeURIComponent(currentMapId)}&draft=1&multi=1&t=${Date.now()}`;
  if (playWindow && !playWindow.closed) {
    try { playWindow.location.href = url; playWindow.focus(); return; } catch { /* reopen below */ }
  }
  playWindow = window.open(url, '_blank');
}

function newMap() {
  if (interiorFocus) exitInteriorFocus(true);
  const raw = prompt('New map id (letters, numbers, dashes):', 'my-market');
  if (raw == null) return;
  const id = normalizeMapId(raw);
  if (!id) return;
  if (MAPS[id] || loadDraftMap(id)) {
    if (!confirm(`"${id}" already exists. Create it anyway and overwrite its draft?`)) return;
  }
  map = ensureMapShape(makeBlankMap(id));
  currentMapId = id;
  saveDraftMap(id, map);
  savedSnapshot = JSON.stringify(map);
  dirty = false;
  selection.clear(); selectedHandle = null;
  resetHistory();
  rebuildWorld();
  fitView();
  refreshInspector();
  refreshMapSelect();
  updateTopbar();
  updateStatus();
  showToast(`Created new map: ${id}`);
}

function revertMap() {
  const builtin = resolveBuiltinMapId(currentMapId);
  if (builtin) {
    if (!confirm(`Delete the local draft and restore "${currentMapId}" from source?`)) return;
    deleteDraftMap(currentMapId);
    loadMap(currentMapId, { preferDraft: false });
  } else {
    const draft = loadDraftMap(currentMapId);
    if (!confirm(`Revert to the last saved draft of "${currentMapId}"?`)) return;
    if (draft) {
      map = ensureMapShape(clone(draft));
      savedSnapshot = JSON.stringify(map);
      dirty = false;
      selection.clear(); selectedHandle = null;
      resetHistory();
      rebuildWorld();
      fitView();
      refreshInspector();
      updateTopbar();
      updateStatus();
      showToast('Reverted to saved draft');
    } else {
      showToast('No saved draft to revert to', true);
    }
  }
}

// ---------------------------------------------------------------- object helpers
function rotationRule(prefab) {
  if (prefab === 'structures.path.wall') return 'polyline';
  if (prefab.startsWith('buildings.')) return 'fine';
  if (prefab.startsWith('interior.')) return 'fine';
  if (prefab.startsWith('tunnels.')) return 'fine';
  if (prefab.startsWith('structures.fortification.')) {
    if (prefab === 'structures.fortification.wall'
      || prefab.endsWith('Wall')
      || prefab === 'structures.fortification.gate'
      || prefab === 'structures.fortification.palisadeGate'
      || prefab === 'structures.fortification.gatehouse'
      || prefab === 'structures.fortification.drawbridge'
      || prefab === 'structures.fortification.pier') return 'fine';
    return 'quarter';
  }
  if (prefab.startsWith('structures.siege.')) return 'quarter';
  if (prefab.startsWith('structures.civic.')) return 'quarter';
  if (prefab === 'structures.market.stall' || prefab === 'structures.market.cross') return 'quarter';
  if (prefab === 'structures.yard.crypt') return 'quarter';
  if (prefab === 'structures.yard.fence') return 'fence';
  if (prefab === 'traversal.tightrope' || prefab === 'traversal.ledge') return 'points';
  if (prefab === 'pickups.herb') return 'none';
  return 'free';
}

function objectCenter(o) {
  if (Array.isArray(o.points) && o.points.length) {
    let sx = 0, sz = 0;
    for (const p of o.points) { sx += p[0]; sz += p[1]; }
    return { x: sx / o.points.length, z: sz / o.points.length };
  }
  if (o.prefab === 'structures.yard.fence') {
    return { x: ((o.x1 ?? 0) + (o.x2 ?? 0)) / 2, z: ((o.z1 ?? 0) + (o.z2 ?? 0)) / 2 };
  }
  if ((o.prefab === 'traversal.tightrope' || o.prefab === 'traversal.ledge') && Array.isArray(o.from) && Array.isArray(o.to)) {
    return { x: (o.from[0] + o.to[0]) / 2, z: (o.from[2] + o.to[2]) / 2 };
  }
  return { x: o.x ?? 0, z: o.z ?? 0 };
}

function translateObject(o, dx, dz) {
  if (dx === 0 && dz === 0) return;
  if (Array.isArray(o.points)) {
    o.points = o.points.map((p) => [round3(p[0] + dx), round3(p[1] + dz), ...p.slice(2)]);
  } else if (o.prefab === 'structures.yard.fence') {
    o.x1 = round3((o.x1 ?? 0) + dx); o.z1 = round3((o.z1 ?? 0) + dz);
    o.x2 = round3((o.x2 ?? 0) + dx); o.z2 = round3((o.z2 ?? 0) + dz);
  } else if ((o.prefab === 'traversal.tightrope' || o.prefab === 'traversal.ledge') && Array.isArray(o.from) && Array.isArray(o.to)) {
    o.from = [round3(o.from[0] + dx), o.from[1], round3(o.from[2] + dz)];
    o.to = [round3(o.to[0] + dx), o.to[1], round3(o.to[2] + dz)];
  } else {
    o.x = round3((o.x ?? 0) + dx);
    o.z = round3((o.z ?? 0) + dz);
  }
}

function rotatePointAround(px, pz, cx, cz, angle) {
  const dx = px - cx, dz = pz - cz;
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: cx + dx * c + dz * s, z: cz - dx * s + dz * c };
}

function rotateObject(o, direction) {
  const rule = rotationRule(o.prefab);
  if (rule === 'none') return false;
  if (rule === 'axis') {
    o.axis = (o.axis === 'z') ? 'x' : 'z';
    delete o.ry;
    return true;
  }
  if (rule === 'fence') {
    const cx = ((o.x1 ?? 0) + (o.x2 ?? 0)) / 2, cz = ((o.z1 ?? 0) + (o.z2 ?? 0)) / 2;
    const a = rotatePointAround(o.x1 ?? 0, o.z1 ?? 0, cx, cz, direction * Math.PI / 2);
    const b = rotatePointAround(o.x2 ?? 0, o.z2 ?? 0, cx, cz, direction * Math.PI / 2);
    o.x1 = round3(a.x); o.z1 = round3(a.z); o.x2 = round3(b.x); o.z2 = round3(b.z);
    return true;
  }
  if (rule === 'polyline' && Array.isArray(o.points) && o.points.length) {
    const c = objectCenter(o);
    const angle = direction * rad(rotSnapDeg);
    o.points = o.points.map((p) => {
      const r = rotatePointAround(p[0], p[1], c.x, c.z, angle);
      return [round3(r.x), round3(r.z), ...p.slice(2)];
    });
    return true;
  }
  if (rule === 'points' && Array.isArray(o.from) && Array.isArray(o.to)) {
    const cx = (o.from[0] + o.to[0]) / 2, cz = (o.from[2] + o.to[2]) / 2;
    const angle = direction * rad(rotSnapDeg);
    const a = rotatePointAround(o.from[0], o.from[2], cx, cz, angle);
    const b = rotatePointAround(o.to[0], o.to[2], cx, cz, angle);
    o.from = [round3(a.x), o.from[1], round3(a.z)];
    o.to = [round3(b.x), o.to[1], round3(b.z)];
    return true;
  }
  if (rule === 'quarter') {
    const step = Math.PI / 2;
    const q = Math.round((o.ry || 0) / step) + direction;
    o.ry = normAngle(((q % 4) + 4) % 4 * step);
    return true;
  }
  if (rule === 'fine') {
    const baseRy = Number.isFinite(o.ry) ? o.ry : (o.axis === 'z' ? Math.PI / 2 : 0);
    o.ry = normAngle(baseRy + direction * rad(1));
    delete o.axis;
    return true;
  }
  const step = rad(rotSnapDeg);
  o.ry = normAngle((o.ry || 0) + direction * step);
  return true;
}

function snapValue(v) {
  if (!snapToGrid) return round3(v);
  return round3(Math.round(v / gridSize) * gridSize);
}

function clampToBounds(x, z) {
  const b = map.bounds;
  return { x: clamp(x, b.minX, b.maxX), z: clamp(z, b.minZ, b.maxZ) };
}

function createObjectAt(prefabId, x, z, alreadySnapped = false) {
  const meta = catalogIndex[prefabId];
  if (!meta) { showToast(`Unknown prefab: ${prefabId}`, true); return null; }
  const def = clone(meta.defaults || {});
  const p = alreadySnapped ? { x, z } : clampToBounds(snapValue(x), snapValue(z));
  const o = { prefab: prefabId };
  if (prefabId === 'structures.path.wall') {
    const basePts = Array.isArray(def.points) ? def.points : [[-6, 0], [0, 0], [6, 4]];
    o.style = def.style || drawPathStyle || 'stone';
    o.points = basePts.map((pt) => [round3(p.x + pt[0]), round3(p.z + pt[1])]);
    o.closed = !!def.closed;
    o.cornerPosts = def.cornerPosts !== false;
  } else if (prefabId === 'structures.yard.fence') {
    const cx = ((def.x1 ?? 0) + (def.x2 ?? 4)) / 2;
    const cz = ((def.z1 ?? 0) + (def.z2 ?? 0)) / 2;
    o.x1 = round3(p.x + (def.x1 ?? 0) - cx);
    o.z1 = round3(p.z + (def.z1 ?? 0) - cz);
    o.x2 = round3(p.x + (def.x2 ?? 4) - cx);
    o.z2 = round3(p.z + (def.z2 ?? 0) - cz);
  } else if (prefabId === 'traversal.tightrope' || prefabId === 'traversal.ledge') {
    const f = def.from || [0, 3.2, 0];
    const t = def.to || [prefabId === 'traversal.ledge' ? 4 : 0, 3.2, prefabId === 'traversal.ledge' ? 0 : 4];
    for (const [k, v] of Object.entries(def)) {
      if (k === 'from' || k === 'to') continue;
      o[k] = v;
    }
    o.from = [round3(p.x + f[0]), f[1], round3(p.z + f[2])];
    o.to = [round3(p.x + t[0]), t[1], round3(p.z + t[2])];
  } else {
    // merge defaults except any default coordinate-ish entries; prefab defaults
    // use x1/z1 etc only for fences/tightropes which are handled above.
    for (const [k, v] of Object.entries(def)) {
      if (k === 'x' || k === 'z') continue;
      o[k] = v;
    }
    o.x = p.x;
    o.z = p.z;
  }
  return o;
}

function addPrefabAt(prefabId, x, z, alreadySnapped = false) {
  const o = createObjectAt(prefabId, x, z, alreadySnapped);
  if (!o) return;
  map.objects.push(o);
  const idx = map.objects.length - 1;
  selection = new Set([idx]);
  selectedHandle = null;
  rebuildWorld();
  refreshInspector();
  pushHistory(`Add ${prefabId}`);
  const meta = catalogIndex[prefabId];
  showToast(`Placed ${meta?.label || prefabId}`);
}

function deleteSelection() {
  if (selectedHandle?.kind === 'zombie') {
    const idx = selectedHandle.index;
    if (idx >= 0 && idx < map.zombieSpawns.length) {
      map.zombieSpawns.splice(idx, 1);
      selectedHandle = null;
      rebuildWorld();
      refreshInspector();
      pushHistory('Delete zombie spawn');
    }
    return;
  }
  if (selectedHandle?.kind === 'playerSpawn') {
    showToast('Player spawn cannot be deleted (drag it instead)');
    return;
  }
  if (!selection.size) return;
  const indices = [...selection].sort((a, b) => b - a);
  for (const i of indices) map.objects.splice(i, 1);
  selection.clear();
  rebuildWorld();
  refreshInspector();
  pushHistory('Delete');
}

function duplicateSelection() {
  if (selectedHandle) { showToast('Spawns cannot be duplicated'); return; }
  if (!selection.size) return;
  const offset = (snapToGrid ? gridSize : 0.5) * 2;
  const newSel = new Set();
  for (const i of [...selection]) {
    const copy = clone(map.objects[i]);
    translateObject(copy, offset, offset);
    map.objects.push(copy);
    newSel.add(map.objects.length - 1);
  }
  selection = newSel;
  selectedHandle = null;
  rebuildWorld();
  refreshInspector();
  pushHistory('Duplicate');
}

function rotateSelection(direction) {
  let changed = false;
  if (selectedHandle) { showToast('Spawns cannot be rotated'); return; }
  for (const i of selection) {
    const o = map.objects[i];
    if (!o) continue;
    if (rotateObject(o, direction)) changed = true;
  }
  if (!changed) return;
  rebuildWorld();
  refreshInspector();
  pushHistory(direction > 0 ? 'Rotate left' : 'Rotate right');
}

function rotateSelectionAroundPivot(direction) {
  if (selectedHandle || !selection.size) { showToast('Select objects to pivot-rotate', true); return; }
  const items = [...selection].map((i) => ({ o: map.objects[i], c: objectCenter(map.objects[i]) })).filter((it) => it.o);
  if (!items.length) return;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const it of items) {
    minX = Math.min(minX, it.c.x); maxX = Math.max(maxX, it.c.x);
    minZ = Math.min(minZ, it.c.z); maxZ = Math.max(maxZ, it.c.z);
  }
  const pivot = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
  const angle = direction * Math.PI / 2;
  for (const it of items) {
    const rule = rotationRule(it.o.prefab);
    if (rule === 'fine') rotateObject(it.o, direction * 90);
    else if (rule === 'free') rotateObject(it.o, direction * Math.max(1, Math.round(90 / Math.max(1, rotSnapDeg))));
    else rotateObject(it.o, direction);
    const nc = rotatePointAround(it.c.x, it.c.z, pivot.x, pivot.z, angle);
    translateObject(it.o, nc.x - it.c.x, nc.z - it.c.z);
  }
  rebuildWorld();
  refreshInspector();
  pushHistory(direction > 0 ? 'Pivot rotate left' : 'Pivot rotate right');
}

function copySelection() {
  if (!selection.size || selectedHandle) { showToast('Select objects to copy', true); return; }
  const items = [...selection].map((i) => map.objects[i]).filter(Boolean);
  if (!items.length) return;
  const base = objectCenter(items[0]);
  clipboard = items.map((o) => {
    const c = objectCenter(o);
    return { o: clone(o), dx: c.x - base.x, dz: c.z - base.z };
  });
  showToast(`Copied ${items.length} object${items.length === 1 ? '' : 's'}`);
}

function pasteClipboard() {
  if (!clipboard || !clipboard.length) { showToast('Clipboard is empty', true); return; }
  const target = clampToBounds(snapValue(pointerWorld.x), snapValue(pointerWorld.z));
  const newSel = new Set();
  for (const item of clipboard) {
    const copy = clone(item.o);
    const c = objectCenter(copy);
    translateObject(copy, target.x + item.dx - c.x, target.z + item.dz - c.z);
    map.objects.push(copy);
    newSel.add(map.objects.length - 1);
  }
  selection = newSel;
  selectedHandle = null;
  rebuildWorld();
  refreshInspector();
  pushHistory('Paste');
  showToast(`Pasted ${clipboard.length} object${clipboard.length === 1 ? '' : 's'}`);
}

function nudgeSelection(dx, dz) {
  if (selectedHandle?.kind === 'playerSpawn') {
    const b = map.bounds;
    map.playerSpawn.x = round3(clamp((map.playerSpawn.x ?? 0) + dx, b.minX, b.maxX));
    map.playerSpawn.z = round3(clamp((map.playerSpawn.z ?? 0) + dz, b.minZ, b.maxZ));
    rebuildWorld();
    refreshInspector();
    pushHistory('Nudge player spawn');
    return true;
  }
  if (selectedHandle?.kind === 'zombie') {
    const zs = map.zombieSpawns[selectedHandle.index];
    if (!zs) return false;
    const b = map.bounds;
    zs.x = round3(clamp((zs.x ?? 0) + dx, b.minX, b.maxX));
    zs.z = round3(clamp((zs.z ?? 0) + dz, b.minZ, b.maxZ));
    rebuildWorld();
    refreshInspector();
    pushHistory('Nudge zombie spawn');
    return true;
  }
  if (!selection.size) return false;
  for (const i of selection) translateObject(map.objects[i], dx, dz);
  rebuildWorld();
  refreshInspector();
  pushHistory('Nudge');
  return true;
}

// ---------------------------------------------------------------- inspector
function fieldNumber(label, prop, value, opts = {}) {
  const step = opts.step ?? 0.1;
  const val = typeof value === 'number' && Number.isFinite(value) ? round3(value) : '';
  return `<div class="field${opts.wide ? ' wide' : ''}"><label>${escapeHtml(label)}</label><input type="number" step="${step}" data-prop="${prop}" data-type="number" value="${val}"></div>`;
}

function fieldArray(label, prop, value) {
  const arr = Array.isArray(value) ? value : [0, 0, 0];
  return `<div class="field wide"><label>${escapeHtml(label)}</label><div class="range-pair">${[0, 1, 2].map((i) => `<input type="number" step="0.1" data-prop="${prop}" data-arr="${i}" data-type="number" value="${typeof arr[i] === 'number' ? round3(arr[i]) : ''}">`).join('')}</div></div>`;
}

// ---------------------------------------------------------------- snapshots & camera views
function snapStorageKey() { return `zpf.editor.snaps.v1.${currentMapId}`; }
function viewStorageKey() { return `zpf.editor.views.v1.${currentMapId}`; }
function loadSnaps() {
  try { const raw = localStorage.getItem(snapStorageKey()); const arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr : []; } catch { return []; }
}
function storeSnaps(list) {
  try { localStorage.setItem(snapStorageKey(), JSON.stringify(list.slice(0, 12))); return true; }
  catch (err) { showToast('Snapshot storage full: ' + err.message, true); return false; }
}
function saveSnapshotNamed(name) {
  const list = loadSnaps();
  const clean = (name || '').trim() || `Snapshot ${list.length + 1}`;
  const out = clone(map);
  delete out._baseRevision;
  list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: clean, time: Date.now(), map: out });
  if (storeSnaps(list)) { showToast(`Saved snapshot: ${clean}`); refreshInspector(); }
}
function restoreSnapshot(id) {
  const snap = loadSnaps().find((x) => x.id === id);
  if (!snap) return;
  if (!confirm(`Restore snapshot "${snap.name}"? Current unsaved changes will be replaced.`)) return;
  map = ensureMapShape(clone(snap.map));
  delete map._baseRevision;
  selection.clear(); selectedHandle = null;
  resetHistory();
  rebuildWorld();
  fitView();
  refreshInspector();
  markDirtyFromSnapshot();
  updateTopbar();
  updateStatus();
  showToast(`Restored snapshot: ${snap.name}`);
}
function deleteSnapshot(id) {
  const list = loadSnaps();
  const next = list.filter((x) => x.id !== id);
  storeSnaps(next);
  refreshInspector();
}
function loadViews() {
  try { const raw = localStorage.getItem(viewStorageKey()); const arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr : []; } catch { return []; }
}
function storeViews(list) {
  try { localStorage.setItem(viewStorageKey(), JSON.stringify(list.slice(0, 12))); return true; } catch { return false; }
}
function saveCurrentView() {
  const name = prompt('Camera view name:', `View ${loadViews().length + 1}`);
  if (name == null) return;
  const list = loadViews();
  list.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || `View ${list.length + 1}`,
    panX, panZ, camYaw, camPitch, camDist, camTargetY, topView,
  });
  if (storeViews(list)) { showToast('Saved camera view'); refreshInspector(); }
}
function restoreView(id) {
  const v = loadViews().find((x) => x.id === id);
  if (!v) return;
  panX = v.panX; panZ = v.panZ; camYaw = v.camYaw; camPitch = v.camPitch;
  camDist = v.camDist; camTargetY = v.camTargetY ?? 0; topView = !!v.topView;
  const btn = $('viewBtn'); if (btn) btn.textContent = topView ? '3D' : 'Top';
  updateCamera();
  showToast(`Restored view: ${v.name}`);
}
function deleteView(id) {
  storeViews(loadViews().filter((x) => x.id !== id));
  refreshInspector();
}

function renderMapInspector() {
  const b = map.bounds;
  const sp = map.playerSpawn;
  const strokes = map.groundPaint?.strokes || [];
  const dabs = strokes.reduce((n, s) => n + (s.dabs?.length || 0), 0);
  const hasDraft = !!loadDraftMap(currentMapId);
  const builtin = resolveBuiltinMapId(currentMapId);
  const snaps = loadSnaps();
  const views = loadViews();
  const layerKeys = ['buildings', 'structures', 'tunnels', 'interior', 'props', 'traversal', 'pickups'];
  const composite = isCompositeMap(map);
  const directNeighbors = composite ? [] : getCellNeighbors(currentMapId, getLiveNeighborOpts());
  const connectedCells = getConnectedCells(currentMapId, getLiveNeighborOpts());
  const linkedIds = new Set([currentMapId, ...directNeighbors.map((n) => n.id)]);
  const availableToLink = listAllMapIds()
    .map((id) => resolveBuiltinMapId(id) || normalizeMapId(id))
    .filter((id, idx, arr) => arr.indexOf(id) === idx && !linkedIds.has(id) && !isCompositeMap(id));
  const neighborsSectionHtml = composite
    ? `
    <div class="insp-section">
      <div class="insp-section-title">Composite World Cells (${(map.cells || []).length})</div>
      <div class="field-note" style="margin-top:0;margin-bottom:6px">This is a stitched world map. Edit its individual cells for fast laptop editing — your drafts auto-stitch into this map and into Play World.</div>
      <div class="snapshot-list">
        ${(map.cells || []).map((cid) => {
          const cm = getSingleMap(cid, { preferDraft: true });
          return `<div class="neighbor-row"><div class="neighbor-info"><span class="neighbor-id">${escapeHtml(cid)}</span><span class="neighbor-meta">${escapeHtml(cm?.name || cid)}</span></div><button data-action="open-neighbor" data-cell-id="${escapeHtml(cid)}">Edit cell</button></div>`;
        }).join('')}
      </div>
    </div>`
    : `
    <div class="insp-section">
      <div class="insp-section-title">Connected Cells (World · ${connectedCells.length})</div>
      <div class="snapshot-list">
        ${directNeighbors.length ? directNeighbors.map((nb) => {
          const nm = getSingleMap(nb.id, { preferDraft: true });
          const nbBounds = nm?.bounds ? {
            minX: nm.bounds.minX + nb.dx, maxX: nm.bounds.maxX + nb.dx,
            minZ: nm.bounds.minZ + nb.dz, maxZ: nm.bounds.maxZ + nb.dz,
          } : null;
          const rel = nbBounds ? describeNeighborRelation(b, nbBounds, nb.dx, nb.dz) : '';
          const tag = nb.implicit ? ' · linked from neighbor' : '';
          return `<div class="neighbor-row"><div class="neighbor-info"><span class="neighbor-id" title="${escapeHtml(nm?.name || nb.id)}">${escapeHtml(nb.id)}</span><span class="neighbor-meta">${escapeHtml(rel + tag)}</span></div><button data-action="open-neighbor" data-cell-id="${escapeHtml(nb.id)}" title="Save &amp; switch editor to this cell">Open</button><button data-action="unlink-neighbor" data-cell-id="${escapeHtml(nb.id)}" class="danger-ghost" title="Disconnect cell">✕</button></div>`;
        }).join('') : '<span class="lint-empty">No connected neighbor cells yet.</span>'}
      </div>
      ${availableToLink.length ? `
      <div class="neighbor-add-grid">
        <div class="field wide"><label>Add neighbor cell</label><select id="neighborAddSelect">${availableToLink.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('')}</select></div>
        <div class="field"><label>Offset X (m)</label><input id="neighborAddDx" type="number" step="1" value="0"></div>
        <div class="field"><label>Offset Z (m)</label><input id="neighborAddDz" type="number" step="1" value="0"></div>
      </div>
      <div class="insp-actions" style="margin-top:6px">
        <button data-action="connect-neighbor">+ Connect cell</button>
        ${connectedCells.length > 1 ? `<button data-action="play-world">Play World (${connectedCells.length})</button>` : ''}
      </div>` : (connectedCells.length > 1 ? `<div class="insp-actions" style="margin-top:6px"><button data-action="play-world">Play World (${connectedCells.length})</button></div>` : '')}
      <div class="field-note">Edit one cell at a time, then click <b>Play World</b> to walk seamlessly across connected cells using each cell's latest draft. Leave offsets at 0 when cells share world metres.</div>
    </div>`;
  inspectorEl.innerHTML = `
    <div class="insp-section">
      <div class="insp-pill">Map</div>
      <div class="insp-title">${escapeHtml(map.name || currentMapId)}</div>
      <div class="insp-sub">${escapeHtml(currentMapId)} · ${map.objects.length} objects · ${map.zombieSpawns.length} zombie spawns · ${strokes.length} paint strokes (${dabs} dabs)</div>
      <div class="field-grid">
        <div class="field wide"><label>Map name</label><input type="text" data-map-field="name" value="${escapeHtml(map.name || '')}"></div>
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Bounds (metres)</div>
      <div class="field-grid">
        <div class="field"><label>Min X</label><input type="number" step="1" data-map-field="minX" value="${b.minX}"></div>
        <div class="field"><label>Max X</label><input type="number" step="1" data-map-field="maxX" value="${b.maxX}"></div>
        <div class="field"><label>Min Z</label><input type="number" step="1" data-map-field="minZ" value="${b.minZ}"></div>
        <div class="field"><label>Max Z</label><input type="number" step="1" data-map-field="maxZ" value="${b.maxZ}"></div>
      </div>
      <div class="field-note">Changing bounds resizes the editable ground paint canvas. Existing strokes stay in world space.</div>
    </div>
    ${neighborsSectionHtml}
    <div class="insp-section">
      <div class="insp-section-title">Player spawn</div>
      <div class="field-grid">
        <div class="field"><label>X</label><input type="number" step="0.5" data-spawn-field="x" value="${round3(sp.x ?? 0)}"></div>
        <div class="field"><label>Z</label><input type="number" step="0.5" data-spawn-field="z" value="${round3(sp.z ?? 0)}"></div>
        <div class="field"><label>Yaw (deg)</label><input type="number" step="5" data-spawn-field="yaw" value="${Math.round(deg(sp.yaw ?? 0))}"></div>
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Spawns</div>
      <div class="insp-actions">
        <button data-action="add-zombie-spawn">+ Zombie spawn here</button>
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Layers (viewport visibility)</div>
      <div class="layer-grid">
        ${layerKeys.map((k) => `<label class="toggle"><input type="checkbox" data-layer="${k}" ${layerVisibility[k] !== false ? 'checked' : ''}><span>${escapeHtml(PREFAB_CATEGORY_META[k]?.label || k)}</span></label>`).join('')}
      </div>
      <div class="field-note">Hidden layers stay in the saved map; use this to declutter while authoring.</div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Ground paint</div>
      <div class="field-note" style="margin-top:0;margin-bottom:8px">Use the Paint tool (<kbd>P</kbd>) to brush cobble, dirt, grass, mud, ash, blood, rock, moss, sand or snow onto the ground. Strokes are saved in world space and also display in-game.</div>
      <div class="insp-actions">
        <button data-action="clear-paint" class="danger-ghost">Clear paint layer</button>
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Named snapshots</div>
      <div class="field-grid">
        <div class="field wide"><label>New snapshot name</label><input id="snapNameInput" type="text" placeholder="e.g. before castle pass"></div>
      </div>
      <div class="insp-actions"><button data-action="save-snapshot">Save snapshot</button></div>
      <div class="snapshot-list">
        ${snaps.length ? snaps.map((sn) => `<div class="snapshot-row"><span class="snap-name" title="${escapeHtml(new Date(sn.time).toLocaleString())}">${escapeHtml(sn.name)}</span><button data-action="restore-snapshot" data-snap-id="${escapeHtml(sn.id)}">Restore</button><button data-action="delete-snapshot" data-snap-id="${escapeHtml(sn.id)}" class="danger-ghost">✕</button></div>`).join('') : '<span class="lint-empty">No snapshots yet.</span>'}
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Camera views</div>
      <div class="insp-actions"><button data-action="save-view">Save current view</button></div>
      <div class="snapshot-list">
        ${views.length ? views.map((v) => `<div class="snapshot-row"><span class="snap-name">${escapeHtml(v.name)}</span><button data-action="restore-view" data-view-id="${escapeHtml(v.id)}">Go</button><button data-action="delete-view" data-view-id="${escapeHtml(v.id)}" class="danger-ghost">✕</button></div>`).join('') : '<span class="lint-empty">No saved views yet.</span>'}
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">File</div>
      <div class="insp-actions">
        <button data-action="export-json">Export JSON</button>
        <button data-action="copy-play-url">Copy play URL</button>
        ${hasDraft ? '<button data-action="delete-draft" class="danger-ghost">Delete draft</button>' : ''}
      </div>
      <div class="field-note">${builtin ? 'Built-in map. Saved drafts are tied to this source revision (older drafts are ignored after the map updates); Revert deletes the draft and restores the source.' : 'Custom draft map. Export a JS module to add it permanently to the project.'}</div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Quick help</div>
      <div class="help-text">Drag prefabs from the left onto the map (ghost shows placement validity). Click to select, drag to rearrange. Q/E rotate, Alt+Q/E pivot-rotate, Ctrl+C/V copy &amp; paste, Ctrl+D duplicate, Delete removes. Use Draw (B) for wall/fence/tightrope/road runs, Scatter (N) to paint prefab clusters, and Validate to lint the map.</div>
    </div>
  `;
}

function optionKeysFor(o) {
  const def = catalogIndex[o.prefab]?.defaults || {};
  const keys = new Set([...Object.keys(def), ...Object.keys(o)]);
  keys.delete('prefab');
  keys.delete('x'); keys.delete('z'); keys.delete('ry');
  keys.delete('x1'); keys.delete('z1'); keys.delete('x2'); keys.delete('z2');
  keys.delete('axis'); keys.delete('elev');
  keys.delete('noClimb'); keys.delete('climbable');
  if (o.prefab === 'structures.path.wall') {
    keys.delete('points'); keys.delete('style'); keys.delete('closed');
    keys.delete('cornerPosts'); keys.delete('h'); keys.delete('thick');
  }
  if (o.prefab === 'traversal.ledge') {
    keys.delete('flip'); keys.delete('mantle'); keys.delete('block'); keys.delete('visible');
  }
  if (o.prefab.startsWith('buildings.')) {
    keys.delete('hollow'); keys.delete('doorSide'); keys.delete('windows');
  }
  return [...keys];
}

function renderObjectInspector(idx) {
  const o = map.objects[idx];
  if (!o) { selection.delete(idx); renderMapInspector(); return; }
  const meta = catalogIndex[o.prefab] || { label: o.prefab, defaults: {} };
  const def = meta.defaults || {};
  const rule = rotationRule(o.prefab);
  const cat = o.prefab.split('.')[0];
  const hasXY = !['structures.yard.fence', 'structures.path.wall', 'traversal.tightrope', 'traversal.ledge'].includes(o.prefab);
  const LEGACY_WALL_STYLE_MAP = {
    'structures.fortification.wall': 'stone',
    'structures.fortification.palisadeWall': 'palisade',
    'structures.fortification.ruinedWall': 'ruined',
    'structures.fortification.quayWall': 'quay',
    'structures.fortification.barricade': 'barricade',
    'structures.yard.fence': 'fence',
  };
  const canConvertToPath = !!LEGACY_WALL_STYLE_MAP[o.prefab];
  let html = `
    <div class="insp-section">
      <div class="insp-pill">${escapeHtml(cat)}</div>
      <div class="insp-title">${escapeHtml(meta.label || o.prefab)}</div>
      <div class="insp-sub">${escapeHtml(o.prefab)} · index ${idx}</div>
      <div class="insp-actions">
        <button data-action="duplicate" title="Ctrl+D">Duplicate</button>
        <button data-action="rotate-left" title="Q">Rotate L</button>
        <button data-action="rotate-right" title="E">Rotate R</button>
        <button data-action="delete" class="danger-ghost" title="Delete">Delete</button>
      </div>
      ${canConvertToPath ? `<div class="insp-actions" style="margin-top:6px"><button data-action="convert-to-wall-path" title="Convert this segment into an editable SVG-style polyline wall">Convert to Wall Path</button></div>` : ''}
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Transform</div>
      <div class="field-grid">
  `;
  if (hasXY) {
    html += fieldNumber('X', 'x', o.x ?? 0, { step: 0.5 });
    html += fieldNumber('Z', 'z', o.z ?? 0, { step: 0.5 });
    const elevVal = Number.isFinite(o.elev) ? round3(o.elev) : '';
    html += `<div class="field wide"><label>Elevation (m, blank = terrain)</label><input type="number" step="0.5" data-prop="elev" data-type="elev" value="${elevVal}"></div>`;
  } else if (o.prefab === 'structures.path.wall') {
    const elevVal = Number.isFinite(o.elev) ? round3(o.elev) : '';
    html += `<div class="field wide"><label>Elevation (m, blank = follow terrain)</label><input type="number" step="0.5" data-prop="elev" data-type="elev" value="${elevVal}"></div>`;
  } else if (o.prefab === 'structures.yard.fence') {
    html += fieldNumber('X1', 'x1', o.x1 ?? 0, { step: 0.5 });
    html += fieldNumber('Z1', 'z1', o.z1 ?? 0, { step: 0.5 });
    html += fieldNumber('X2', 'x2', o.x2 ?? 0, { step: 0.5 });
    html += fieldNumber('Z2', 'z2', o.z2 ?? 0, { step: 0.5 });
  }
  if (rule !== 'none') {
    if (rule === 'quarter') {
      const degVal = Math.round((((deg(o.ry ?? 0) % 360) + 360) % 360));
      html += `<div class="field"><label>Rotation (90° steps)</label><input type="number" step="90" data-prop="ry" data-type="rydeg" value="${degVal}"></div>`;
    } else if (rule === 'fine') {
      const curRy = Number.isFinite(o.ry) ? o.ry : (o.axis === 'z' ? Math.PI / 2 : 0);
      const degVal = Math.round((((deg(curRy) % 360) + 360) % 360) * 10) / 10;
      html += `<div class="field"><label>Rotation (deg, 1° steps)</label><input type="number" step="1" data-prop="ry" data-type="rydeg" value="${degVal}"></div>`;
    } else if (rule === 'free') {
      const degVal = Math.round(deg(o.ry ?? 0) * 10) / 10;
      html += `<div class="field"><label>Rotation (deg)</label><input type="number" step="${rotSnapDeg}" data-prop="ry" data-type="rydeg" value="${degVal}"></div>`;
    } else if (rule === 'axis') {
      html += `<div class="field wide"><label>Rotation axis</label><select data-prop="axis" data-type="text"><option value="x"${o.axis === 'x' ? ' selected' : ''}>Along X (east-west)</option><option value="z"${o.axis === 'z' ? ' selected' : ''}>Along Z (north-south)</option></select></div>`;
    }
  }
  html += `</div>`;
  if (rule === 'fine' && o.prefab.startsWith('buildings.')) {
    html += `<div class="field-note">Buildings rotate freely in 1° steps; oriented colliders, roof slopes and eave climb lips rotate with the mesh.</div>`;
  } else if (rule === 'fine') {
    html += `<div class="field-note">Interior pieces rotate in 1° steps with matching oriented colliders — align them to any rotated building.</div>`;
  } else if (rule === 'quarter') {
    html += `<div class="field-note">Rotates in 90° steps so the footprint collider stays aligned with the visual geometry.</div>`;
  } else if (rule === 'fence') {
    html += `<div class="field-note">Fence runs rotate in 90° steps around their midpoint so colliders stay axis-aligned.</div>`;
  } else if (rule === 'polyline') {
    html += `<div class="field-note">Drag gold node handles to reshape, drag cyan midpoint handles to insert bends, Alt-click a node to delete it. Green arrows show path direction &amp; outer face.</div>`;
  } else if (rule === 'points') {
    html += `<div class="field-note">Tightrope endpoints rotate around their midpoint in ${rotSnapDeg}° steps. Y heights are preserved.</div>`;
  } else if (rule === 'none') {
    html += `<div class="field-note">This prefab has no rotation.</div>`;
  }
  html += `</div>`;

  if (o.prefab === 'structures.path.wall') {
    const styleKey = WALL_PATH_STYLES[o.style] ? o.style : 'stone';
    const spec = WALL_PATH_STYLES[styleKey];
    const pts = Array.isArray(o.points) ? o.points : [];
    const curH = Number.isFinite(o.h) ? round3(o.h) : spec.h;
    const curThick = Number.isFinite(o.thick) ? round3(o.thick) : spec.thick;
    let totalLen = 0;
    const segN = (o.closed && pts.length >= 3) ? pts.length : Math.max(0, pts.length - 1);
    for (let si = 0; si < segN; si++) {
      const pa = pts[si], pb = pts[(si + 1) % pts.length];
      totalLen += Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    }
    const nodeInfos = classifyWallPathNodes(pts, !!o.closed);
    const shortAutoLabel = (k) => ({ end: 'End', outer: 'Outer', inner: 'Inner', straight: 'Flat' }[k] || k);
    html += `<div class="insp-section">
      <div class="insp-section-title">Linear Wall Path (${pts.length} nodes · ${totalLen.toFixed(1)} m)</div>
      <div class="field-grid">
        <div class="field wide">
          <label>Pattern / Structure</label>
          <select data-path-style="1">
            ${Object.entries(WALL_PATH_STYLES).map(([k, v]) => `<option value="${escapeHtml(k)}"${k === styleKey ? ' selected' : ''}>${escapeHtml(v.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Height (m)</label><input type="number" step="0.1" data-prop="h" data-type="number" value="${curH}"></div>
        <div class="field"><label>Thickness (m)</label><input type="number" step="0.05" data-prop="thick" data-type="number" value="${curThick}"></div>
        <div class="field"><label><input type="checkbox" data-prop="closed" data-type="bool" ${o.closed ? 'checked' : ''}> Closed loop</label></div>
        <div class="field"><label><input type="checkbox" data-prop="cornerPosts" data-type="bool" ${o.cornerPosts !== false ? 'checked' : ''}> Smart corners/ends</label></div>
      </div>
      <div class="insp-actions" style="margin-top:6px">
        <button data-action="path-extend" title="Continue clicking to append nodes onto the end of this wall">Extend path</button>
        <button data-action="path-reverse" title="Flip start→end direction (reverses outer/inner corners, battlements &amp; spikes)">Reverse dir</button>
        <button data-action="path-add-node" title="Append a new node past the end">+ Node</button>
      </div>
      <div class="path-node-list">
        ${pts.map((p, vi) => {
          const ni = nodeInfos[vi];
          const curOv = ni?.override || 'auto';
          const autoTag = shortAutoLabel(ni?.autoKind || 'end');
          return `<div class="path-node-row">
          <span class="path-node-idx" title="Node #${vi + 1} (${escapeHtml(ni?.kind || 'end')})">${vi + 1}</span>
          <input type="number" step="0.5" data-path-node="${vi}" data-axis="0" value="${round3(p[0])}" title="Node #${vi + 1} X">
          <input type="number" step="0.5" data-path-node="${vi}" data-axis="1" value="${round3(p[1])}" title="Node #${vi + 1} Z">
          <select data-path-node-type="${vi}" title="Corner / end cap type for node #${vi + 1}">
            ${Object.entries(WALL_NODE_TYPES).map(([tk, tv]) => `<option value="${escapeHtml(tk)}"${tk === curOv ? ' selected' : ''}>${escapeHtml(tk === 'auto' ? `Auto (${autoTag})` : tv)}</option>`).join('')}
          </select>
          <button data-action="path-del-node" data-node-idx="${vi}" class="danger-ghost" title="Delete node"${pts.length <= 2 ? ' disabled' : ''}>✕</button>
        </div>`;
        }).join('')}
      </div>
      <div class="field-note">Handles: green = end cap, gold = outer corner, orange = inner corner, purple = corner turret, sky = straight seam.</div>
    </div>`;
  }

  if (o.prefab === 'traversal.ledge') {
    const ly = Array.isArray(o.from) && Number.isFinite(o.from[1]) ? o.from[1] : 3.2;
    const isBlock = !!o.block;
    const canMantle = o.mantle !== false;
    const showVis = o.visible !== false;
    html += `<div class="insp-section">
      <div class="insp-section-title">Ledge / Handhold</div>
      <div class="field-grid">
        <div class="field wide"><label>Height Y (m)</label><input type="number" step="0.1" data-prop="ledgeY" data-type="ledgeY" value="${round3(ly)}"></div>
        <div class="field wide"><label><input type="checkbox" data-prop="block" data-type="bool" ${isBlock ? 'checked' : ''}> Damaged / No-Climb Blocker (cuts walls &amp; eaves)</label></div>`;
    if (!isBlock) {
      html += `
        <div class="field wide"><label><input type="checkbox" data-prop="mantle" data-type="bool" ${canMantle ? 'checked' : ''}> Allow Mantle onto top (uncheck = mid-wall handhold)</label></div>
        <div class="field wide"><label><input type="checkbox" data-prop="visible" data-type="bool" ${showVis ? 'checked' : ''}> Show timber trim mesh</label></div>`;
    }
    html += `</div>
      <div class="insp-actions" style="margin-top:6px">
        <button data-action="flip-ledge">Flip Grab Side (${o.flip ? 'Flipped' : 'Default'})</button>
      </div>
      <div class="field-note">Toggle Ledges (L) to see cyan climbable lips, amber mid-wall handholds, and red damaged/blocked edges with grab-side arrows.</div>
    </div>`;
  }

  if (o.prefab.startsWith('buildings.') || o.prefab.startsWith('structures.')) {
    const nc = Array.isArray(o.noClimb) ? o.noClimb : (o.climbable === false ? ['all'] : []);
    const allOff = nc.includes('all');
    const faceOn = (tag) => !allOff && !nc.includes(tag);
    const isBldg = o.prefab.startsWith('buildings.');
    html += `<div class="insp-section">
      <div class="insp-section-title">Climbable Ledges</div>
      <div class="field-grid">
        <div class="field"><label><input type="checkbox" data-noclmb="N" ${faceOn('N') ? 'checked' : ''}> North (-Z)</label></div>
        <div class="field"><label><input type="checkbox" data-noclmb="S" ${faceOn('S') ? 'checked' : ''}> South (+Z)</label></div>
        <div class="field"><label><input type="checkbox" data-noclmb="E" ${faceOn('E') ? 'checked' : ''}> East (+X)</label></div>
        <div class="field"><label><input type="checkbox" data-noclmb="W" ${faceOn('W') ? 'checked' : ''}> West (-X)</label></div>
        ${isBldg ? `<div class="field wide"><label><input type="checkbox" data-noclmb="eaves" ${faceOn('eaves') ? 'checked' : ''}> Roof Eaves</label></div>` : ''}
      </div>
      <div class="insp-actions" style="margin-top:6px">
        <button data-action="noclmb-all">Restrict All (Damaged)</button>
        <button data-action="noclmb-none">Enable All</button>
      </div>
      <div class="field-note">Uncheck damaged or slick faces to prevent climbing them. Toggle Ledges (L) to preview restricted edges in red.</div>
    </div>`;
  }

  if (o.prefab.startsWith('buildings.') && o.prefab !== 'buildings.farm.windmill') {
    const doorSide = o.doorSide ?? def.doorSide ?? 'S';
    const winOn = o.windows !== false;
    html += `<div class="insp-section">
      <div class="insp-section-title">Interior</div>
      <div class="field-grid">
        <div class="field wide"><label><input type="checkbox" data-prop="hollow" data-type="bool" ${o.hollow ? 'checked' : ''}> Hollow / enterable shell</label></div>`;
    if (o.hollow) {
      html += `<div class="field wide"><label>Door side</label><select data-prop="doorSide" data-type="text">
        <option value="S"${doorSide === 'S' ? ' selected' : ''}>South (+Z)</option>
        <option value="N"${doorSide === 'N' ? ' selected' : ''}>North (-Z)</option>
        <option value="E"${doorSide === 'E' ? ' selected' : ''}>East (+X)</option>
        <option value="W"${doorSide === 'W' ? ' selected' : ''}>West (-X)</option>
      </select></div>
      <div class="field wide"><label><input type="checkbox" data-prop="windows" data-type="bool" ${winOn ? 'checked' : ''}> Window openings</label></div>`;
    }
    if (o.hollow) {
      const active = interiorFocus && interiorFocus.idx === idx;
      html += `<div class="insp-actions"><button data-action="focus-interior" class="primary">${active ? 'Exit interior focus' : 'Edit interior (dollhouse)'}</button></div>`;
    }
    html += `</div><div class="field-note">${o.hollow
      ? 'Walls are built as separate colliders with a walk-through doorway and optional window openings. Interior focus hides exterior objects and cuts away the roof/camera-facing walls.'
      : 'Solid prefab. Enable to carve real wall segments, doorway and window openings with matching collision.'}</div></div>`;
  }

  // prefab options
  const keys = optionKeysFor(o);
  const optionHtml = [];
  for (const key of keys) {
    const val = o[key] !== undefined ? o[key] : def[key];
    if (val === undefined) continue;
    if (Array.isArray(val) && val.length === 3) {
      optionHtml.push(fieldArray(prettyKey(key), key, val));
    } else if (key === 'color') {
      const num = typeof val === 'number' ? val : parseInt(String(val).replace('#', ''), 16) || 0;
      const hex = '#' + (num & 0xffffff).toString(16).padStart(6, '0');
      optionHtml.push(`<div class="field"><label>${escapeHtml(prettyKey(key))}</label><input type="color" data-prop="${key}" data-type="color" value="${hex}"></div>`);
    } else if (key === 'axis') {
      optionHtml.push(`<div class="field"><label>Axis</label><select data-prop="axis" data-type="text"><option value="x"${val === 'x' || !val ? ' selected' : ''}>X</option><option value="z"${val === 'z' ? ' selected' : ''}>Z</option></select></div>`);
    } else if (key === 'tone') {
      if (o.prefab.startsWith('buildings.renaissance.')) {
        const tones = [['brick', 'Brick red'], ['ochre', 'Stockholm ochre'], ['sage', 'Nordic sage'], ['slate', 'Dutch slate'], ['cream', 'Baltic cream'], ['terracotta', 'Terracotta']];
        optionHtml.push(`<div class="field"><label>Facade tone</label><select data-prop="tone" data-type="text">${tones.map(([tv, tl]) => `<option value="${tv}"${val === tv ? ' selected' : ''}>${tl}</option>`).join('')}</select></div>`);
      } else {
        optionHtml.push(`<div class="field"><label>Tone</label><select data-prop="tone" data-type="text"><option value="red"${val === 'red' ? ' selected' : ''}>Red</option><option value="green"${val === 'green' ? ' selected' : ''}>Green</option></select></div>`);
      }
    } else if (typeof val === 'number') {
      const step = Number.isInteger(def[key]) && Math.abs(def[key]) >= 1 ? 1 : 0.1;
      optionHtml.push(fieldNumber(prettyKey(key), key, val, { step }));
    } else if (typeof val === 'boolean') {
      optionHtml.push(`<div class="field wide"><label><input type="checkbox" data-prop="${key}" data-type="bool" ${val ? 'checked' : ''}> ${escapeHtml(prettyKey(key))}</label></div>`);
    } else if (typeof val === 'string') {
      optionHtml.push(`<div class="field wide"><label>${escapeHtml(prettyKey(key))}</label><input type="text" data-prop="${key}" data-type="text" value="${escapeHtml(val)}"></div>`);
    }
  }
  if (optionHtml.length) {
    html += `<div class="insp-section"><div class="insp-section-title">Prefab options</div><div class="field-grid">${optionHtml.join('')}</div></div>`;
  }
  html += `<div class="insp-section"><div class="insp-section-title">Tips</div><div class="help-text">Drag the object on the map to move it. Arrow keys nudge by the grid size. Prefab coordinates and sizes update the live collision and roof data in-game.</div></div>`;
  inspectorEl.innerHTML = html;
}

function renderMultiInspector() {
  const list = [...selection].map((i) => map.objects[i]).filter(Boolean);
  const counts = {};
  for (const o of list) counts[o.prefab] = (counts[o.prefab] || 0) + 1;
  const rows = Object.entries(counts).map(([k, v]) => `<div><kbd>${v}×</kbd> ${escapeHtml(k)}</div>`).join('');
  inspectorEl.innerHTML = `
    <div class="insp-section">
      <div class="insp-pill">Selection</div>
      <div class="insp-title">${list.length} objects selected</div>
      <div class="insp-sub">Move the group by dragging any selected object.</div>
      <div class="insp-actions">
        <button data-action="duplicate">Duplicate</button>
        <button data-action="rotate-left">Rotate L</button>
        <button data-action="rotate-right">Rotate R</button>
        <button data-action="delete" class="danger-ghost">Delete</button>
      </div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Contents</div>
      <div class="shortcut-list">${rows || '<span class="muted">None</span>'}</div>
    </div>
    <div class="insp-section">
      <div class="insp-section-title">Tips</div>
      <div class="help-text">Drag any selected object (or use arrow keys) to move the whole group. Shift+click toggles individual objects; left-drag on empty space box-selects (hold Shift to add). Q / E rotate each selected object around its own centre.</div>
    </div>
  `;
}

function renderSpawnInspector() {
  if (selectedHandle.kind === 'playerSpawn') {
    const sp = map.playerSpawn;
    inspectorEl.innerHTML = `
      <div class="insp-section">
        <div class="insp-pill">Spawn</div>
        <div class="insp-title">Player spawn</div>
        <div class="insp-sub">Drag the green arrow on the map to move it. Yaw 0 faces north.</div>
      </div>
      <div class="insp-section">
        <div class="insp-section-title">Transform</div>
        <div class="field-grid">
          <div class="field"><label>X</label><input type="number" step="0.5" data-handle-field="x" value="${round3(sp.x ?? 0)}"></div>
          <div class="field"><label>Z</label><input type="number" step="0.5" data-handle-field="z" value="${round3(sp.z ?? 0)}"></div>
          <div class="field"><label>Yaw (deg)</label><input type="number" step="5" data-handle-field="yaw" value="${round3(deg(sp.yaw ?? 0))}"></div>
        </div>
      </div>
      <div class="insp-section"><div class="insp-section-title">Tips</div><div class="help-text">The player spawn is not an object in the prefab list; it is saved as map.playerSpawn.</div></div>
    `;
  } else if (selectedHandle.kind === 'zombie') {
    const idx = selectedHandle.index;
    const zs = map.zombieSpawns[idx] || { x: 0, z: 0 };
    inspectorEl.innerHTML = `
      <div class="insp-section">
        <div class="insp-pill">Spawn</div>
        <div class="insp-title">Zombie spawn #${idx + 1}</div>
        <div class="insp-sub">Drag the red marker to move it.</div>
        <div class="insp-actions">
          <button data-action="delete" class="danger-ghost">Delete spawn</button>
        </div>
      </div>
      <div class="insp-section">
        <div class="insp-section-title">Position</div>
        <div class="field-grid">
          <div class="field"><label>X</label><input type="number" step="0.5" data-handle-field="x" value="${round3(zs.x ?? 0)}"></div>
          <div class="field"><label>Z</label><input type="number" step="0.5" data-handle-field="z" value="${round3(zs.z ?? 0)}"></div>
        </div>
      </div>
    `;
  }
}

function captureInspectorFocus() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !inspectorEl.contains(el)) return null;
  let selStart = null, selEnd = null;
  try { selStart = el.selectionStart; selEnd = el.selectionEnd; } catch { /* number inputs */ }
  return {
    id: el.id || '',
    prop: el.dataset?.prop ?? '',
    mapField: el.dataset?.mapField ?? '',
    spawnField: el.dataset?.spawnField ?? '',
    handleField: el.dataset?.handleField ?? '',
    type: el.dataset?.type ?? '',
    tag: el.tagName,
    selStart, selEnd,
    scrollTop: inspectorEl.scrollTop,
  };
}
function restoreInspectorFocus(f) {
  if (!f) return;
  const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'));
  let target = null;
  if (f.prop) target = inspectorEl.querySelector(`[data-prop="${esc(f.prop)}"]${f.type ? `[data-type="${esc(f.type)}"]` : ''}`);
  if (!target && f.mapField) target = inspectorEl.querySelector(`[data-map-field="${esc(f.mapField)}"]`);
  if (!target && f.spawnField) target = inspectorEl.querySelector(`[data-spawn-field="${esc(f.spawnField)}"]`);
  if (!target && f.handleField) target = inspectorEl.querySelector(`[data-handle-field="${esc(f.handleField)}"]`);
  if (!target && f.id) target = document.getElementById(f.id);
  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
    try {
      if (f.selStart != null && typeof target.setSelectionRange === 'function') {
        target.setSelectionRange(f.selStart, f.selEnd ?? f.selStart);
      }
    } catch { /* unsupported on number inputs */ }
  }
  inspectorEl.scrollTop = f.scrollTop;
}

function refreshInspector() {
  const focus = captureInspectorFocus();
  if (selectedHandle) renderSpawnInspector();
  else if (selection.size === 0) renderMapInspector();
  else if (selection.size === 1) renderObjectInspector([...selection][0]);
  else renderMultiInspector();
  updateInspectorHint();
  restoreInspectorFocus(focus);
}

// inspector delegated events
inspectorEl.addEventListener('change', (e) => {
  const el = e.target;
  if (!(el instanceof HTMLElement)) return;
  const layerKey = el.dataset.layer;
  if (layerKey) {
    layerVisibility[layerKey] = el.checked;
    applyLayerVisibility();
    refreshSelectionOutline();
    if (interiorFocus) applyInteriorFocusVisibility();
    return;
  }
  const mapField = el.dataset.mapField;
  if (mapField) {
    const old = JSON.stringify(map);
    if (mapField === 'name') {
      map.name = el.value.trim() || currentMapId;
    } else if (['minX', 'maxX', 'minZ', 'maxZ'].includes(mapField)) {
      const v = parseFloat(el.value);
      if (Number.isFinite(v)) map.bounds[mapField] = v;
      if (map.bounds.minX >= map.bounds.maxX) map.bounds.maxX = map.bounds.minX + 1;
      if (map.bounds.minZ >= map.bounds.maxZ) map.bounds.maxZ = map.bounds.minZ + 1;
    }
    if (JSON.stringify(map) !== old) {
      if (mapField !== 'name') rebuildWorld();
      refreshInspector(); refreshMapSelect(); pushHistory('Map ' + mapField);
    }
    return;
  }
  const spawnField = el.dataset.spawnField;
  if (spawnField) {
    const sp = map.playerSpawn;
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) {
      if (spawnField === 'x') sp.x = round3(clamp(v, map.bounds.minX, map.bounds.maxX));
      else if (spawnField === 'z') sp.z = round3(clamp(v, map.bounds.minZ, map.bounds.maxZ));
      else if (spawnField === 'yaw') sp.yaw = normAngle(rad(v));
      rebuildWorld(); refreshInspector(); pushHistory('Player spawn');
    }
    return;
  }
  const handleField = el.dataset.handleField;
  if (handleField && selectedHandle) {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    if (selectedHandle.kind === 'playerSpawn') {
      const sp = map.playerSpawn;
      if (handleField === 'x') sp.x = round3(clamp(v, map.bounds.minX, map.bounds.maxX));
      else if (handleField === 'z') sp.z = round3(clamp(v, map.bounds.minZ, map.bounds.maxZ));
      else if (handleField === 'yaw') sp.yaw = normAngle(rad(v));
    } else if (selectedHandle.kind === 'zombie') {
      const zs = map.zombieSpawns[selectedHandle.index];
      if (zs) {
        if (handleField === 'x') zs.x = round3(clamp(v, map.bounds.minX, map.bounds.maxX));
        else if (handleField === 'z') zs.z = round3(clamp(v, map.bounds.minZ, map.bounds.maxZ));
      }
    }
    rebuildWorld(); refreshInspector(); pushHistory('Edit spawn');
    return;
  }
  if (el.dataset.pathStyle && selection.size === 1 && !selectedHandle) {
    const targetObj = map.objects[[...selection][0]];
    if (!targetObj || targetObj.prefab !== 'structures.path.wall') return;
    const prevSpec = WALL_PATH_STYLES[targetObj.style] || WALL_PATH_STYLES.stone;
    const nextKey = WALL_PATH_STYLES[el.value] ? el.value : 'stone';
    const nextSpec = WALL_PATH_STYLES[nextKey];
    const hWasDefault = !Number.isFinite(targetObj.h) || Math.abs(targetObj.h - prevSpec.h) < 1e-3;
    const tWasDefault = !Number.isFinite(targetObj.thick) || Math.abs(targetObj.thick - prevSpec.thick) < 1e-3;
    targetObj.style = nextKey;
    if (hWasDefault) delete targetObj.h;
    if (tWasDefault) delete targetObj.thick;
    drawPathStyle = nextKey;
    const ds = $('drawPathStyle'); if (ds) ds.value = nextKey;
    el.blur();
    rebuildWorld();
    refreshInspector();
    pushHistory(`Change wall style to ${nextSpec.label}`);
    return;
  }
  if (el.dataset.pathNodeType !== undefined && selection.size === 1 && !selectedHandle) {
    const targetObj = map.objects[[...selection][0]];
    const vi = parseInt(el.dataset.pathNodeType, 10);
    if (!targetObj || !Array.isArray(targetObj.points) || !targetObj.points[vi]) return;
    const nextType = WALL_NODE_TYPES[el.value] ? el.value : 'auto';
    const cur = targetObj.points[vi];
    targetObj.points[vi] = nextType === 'auto' ? [cur[0], cur[1]] : [cur[0], cur[1], nextType];
    el.blur();
    rebuildWorld();
    refreshInspector();
    pushHistory(`Set node #${vi + 1} type to ${WALL_NODE_TYPES[nextType]}`);
    return;
  }
  if (el.dataset.pathNode !== undefined && selection.size === 1 && !selectedHandle) {
    const targetObj = map.objects[[...selection][0]];
    const vi = parseInt(el.dataset.pathNode, 10);
    const axis = parseInt(el.dataset.axis, 10);
    const v = parseFloat(el.value);
    if (!targetObj || !Array.isArray(targetObj.points) || !targetObj.points[vi] || !Number.isFinite(v)) return;
    const b = map.bounds;
    targetObj.points[vi][axis] = round3(axis === 0 ? clamp(v, b.minX, b.maxX) : clamp(v, b.minZ, b.maxZ));
    rebuildWorld();
    refreshInspector();
    pushHistory('Edit path node');
    return;
  }
  if (el.dataset.noclmb && selection.size === 1 && !selectedHandle) {
    const targetObj = map.objects[[...selection][0]];
    if (!targetObj) return;
    const tag = el.dataset.noclmb;
    const ALL_TAGS = targetObj.prefab.startsWith('buildings.') ? ['N', 'S', 'E', 'W', 'eaves'] : ['N', 'S', 'E', 'W'];
    let cur = Array.isArray(targetObj.noClimb) ? [...targetObj.noClimb] : (targetObj.climbable === false ? ['all'] : []);
    if (cur.includes('all')) cur = [...ALL_TAGS];
    delete targetObj.climbable;
    if (el.checked) cur = cur.filter((t) => t !== tag);
    else if (!cur.includes(tag)) cur.push(tag);
    if (cur.length === 0) delete targetObj.noClimb;
    else if (ALL_TAGS.every((t) => cur.includes(t))) targetObj.noClimb = ['all'];
    else targetObj.noClimb = cur;
    if (!showLedges) setShowLedges(true);
    rebuildWorld();
    refreshInspector();
    pushHistory('Edit climbable faces');
    return;
  }
  const prop = el.dataset.prop;
  if (!prop) return;
  let targetObj = null;
  if (selectedHandle) return;
  if (selection.size === 1) targetObj = map.objects[[...selection][0]];
  if (!targetObj) return;
  const oldVal = Array.isArray(targetObj[prop]) ? clone(targetObj[prop]) : targetObj[prop];
  const type = el.dataset.type;
  if (type === 'ledgeY') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) { refreshInspector(); return; }
    const rv = round3(v);
    if (Array.isArray(targetObj.from)) targetObj.from = [targetObj.from[0], rv, targetObj.from[2]];
    if (Array.isArray(targetObj.to)) targetObj.to = [targetObj.to[0], rv, targetObj.to[2]];
    rebuildWorld();
    refreshInspector();
    pushHistory('Edit ledge height');
    return;
  }
  if (type === 'number') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) { refreshInspector(); return; }
    if (el.dataset.arr !== undefined) {
      const arr = Array.isArray(targetObj[prop]) ? clone(targetObj[prop]) : [0, 0, 0];
      arr[parseInt(el.dataset.arr, 10)] = round3(v);
      targetObj[prop] = arr;
    } else {
      targetObj[prop] = round3(v);
    }
  } else if (type === 'rydeg') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) { refreshInspector(); return; }
    const rule = rotationRule(targetObj.prefab);
    let r = rad(v);
    if (rule === 'quarter') r = Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
    else if (rule === 'fine') r = rad(Math.round(v));
    targetObj.ry = normAngle(r);
  } else if (type === 'color') {
    targetObj[prop] = parseInt(el.value.slice(1), 16) || 0;
  } else if (type === 'bool') {
    targetObj[prop] = !!el.checked;
  } else if (type === 'elev') {
    const raw = el.value.trim();
    if (raw === '') delete targetObj[prop];
    else {
      const v = parseFloat(raw);
      if (!Number.isFinite(v)) { refreshInspector(); return; }
      targetObj[prop] = round3(v);
    }
  } else {
    targetObj[prop] = el.value;
  }
  if (JSON.stringify(targetObj[prop]) === JSON.stringify(oldVal)) return;
  rebuildWorld();
  refreshInspector();
  pushHistory(`Edit ${prop}`);
});

inspectorEl.addEventListener('click', (e) => {
  const btn = e.target instanceof HTMLElement ? e.target.closest('button[data-action]') : null;
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'duplicate') duplicateSelection();
  else if (action === 'delete') deleteSelection();
  else if (action === 'rotate-left') rotateSelection(1);
  else if (action === 'rotate-right') rotateSelection(-1);
  else if (action === 'focus-interior') {
    const idx = selection.size === 1 ? [...selection][0] : interiorFocus?.idx;
    if (interiorFocus) exitInteriorFocus();
    else if (idx !== undefined) enterInteriorFocus(idx);
  }
  else if (action === 'flip-ledge' && selection.size === 1) {
    const o = map.objects[[...selection][0]];
    if (o && o.prefab === 'traversal.ledge') {
      o.flip = !o.flip;
      if (!showLedges) setShowLedges(true);
      rebuildWorld(); refreshInspector(); pushHistory('Flip ledge grab side');
    }
  } else if ((action === 'noclmb-all' || action === 'noclmb-none') && selection.size === 1) {
    const o = map.objects[[...selection][0]];
    if (o) {
      delete o.climbable;
      if (action === 'noclmb-all') o.noClimb = ['all'];
      else delete o.noClimb;
      if (!showLedges) setShowLedges(true);
      rebuildWorld(); refreshInspector();
      pushHistory(action === 'noclmb-all' ? 'Restrict all ledges' : 'Enable all ledges');
    }
  } else if (action === 'pivot-left') rotateSelectionAroundPivot(1);
  else if (action === 'pivot-right') rotateSelectionAroundPivot(-1);
  else if (action === 'save-snapshot') saveSnapshotNamed($('snapNameInput')?.value || '');
  else if (action === 'restore-snapshot') restoreSnapshot(btn.dataset.snapId);
  else if (action === 'delete-snapshot') deleteSnapshot(btn.dataset.snapId);
  else if (action === 'save-view') saveCurrentView();
  else if (action === 'restore-view') restoreView(btn.dataset.viewId);
  else if (action === 'delete-view') deleteView(btn.dataset.viewId);
  else if (action === 'clear-paint') clearGroundPaint();
  else if (action === 'export-json') exportJson();
  else if (action === 'delete-draft') {
    if (!confirm(`Delete the saved local draft for "${currentMapId}"?`)) return;
    deleteDraftMap(currentMapId);
    showToast('Deleted local draft');
    refreshMapSelect(); refreshInspector();
  } else if (action === 'copy-play-url') {
    const url = new URL(`./?map=${encodeURIComponent(currentMapId)}`, location.href).href;
    navigator.clipboard?.writeText(url).then(() => showToast('Play URL copied'), () => showToast('Clipboard unavailable', true));
  } else if (action === 'add-zombie-spawn') {
    const p = clampToBounds(snapValue(panX), snapValue(panZ));
    map.zombieSpawns.push({ x: p.x, z: p.z });
    selectedHandle = { kind: 'zombie', index: map.zombieSpawns.length - 1 };
    selection.clear();
    rebuildWorld(); refreshInspector(); pushHistory('Add zombie spawn');
  } else if (action === 'connect-neighbor') {
    const sel = $('neighborAddSelect');
    const dx = parseFloat($('neighborAddDx')?.value || '0') || 0;
    const dz = parseFloat($('neighborAddDz')?.value || '0') || 0;
    if (sel?.value) connectNeighborCell(sel.value, dx, dz);
  } else if (action === 'unlink-neighbor') {
    if (btn.dataset.cellId) unlinkNeighborCell(btn.dataset.cellId);
  } else if (action === 'open-neighbor') {
    if (btn.dataset.cellId) jumpToNeighborCell(btn.dataset.cellId);
  } else if (action === 'play-world') {
    playWorld();
  } else if (action === 'convert-to-wall-path' && selection.size === 1) {
    convertSelectedToWallPath();
  } else if (action === 'path-reverse' && selection.size === 1) {
    const o = map.objects[[...selection][0]];
    if (o && Array.isArray(o.points) && o.points.length >= 2) {
      o.points = o.points.slice().reverse();
      rebuildWorld(); refreshInspector(); pushHistory('Reverse wall path direction');
      showToast('Reversed path direction');
    }
  } else if (action === 'path-add-node' && selection.size === 1) {
    const o = map.objects[[...selection][0]];
    if (o && Array.isArray(o.points) && o.points.length >= 2) {
      const a = o.points[o.points.length - 2], b = o.points[o.points.length - 1];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len = Math.hypot(dx, dz) || 1;
      const np = clampToBounds(snapValue(b[0] + (dx / len) * 6), snapValue(b[1] + (dz / len) * 6));
      o.points.push([np.x, np.z]);
      rebuildWorld(); refreshInspector(); pushHistory('Append wall path node');
    }
  } else if (action === 'path-del-node' && selection.size === 1) {
    const o = map.objects[[...selection][0]];
    const vi = parseInt(btn.dataset.nodeIdx, 10);
    if (o && Array.isArray(o.points) && o.points.length > 2 && vi >= 0 && vi < o.points.length) {
      o.points.splice(vi, 1);
      if (o.points.length < 3) o.closed = false;
      rebuildWorld(); refreshInspector(); pushHistory('Delete wall path node');
    }
  } else if (action === 'path-extend' && selection.size === 1) {
    startExtendWallPath([...selection][0]);
  }
});

// ---------------------------------------------------------------- camera (3D orbit)
function updateZoomLabel() {
  statusZoom.textContent = `${topView ? 'Top' : '3D'} · ${camDist.toFixed(camDist < 30 ? 1 : 0)} m`;
}

function updateCamera() {
  const w = viewport.clientWidth || 1, h = viewport.clientHeight || 1;
  camera.aspect = w / h;
  camera.fov = EDITOR_FOV;
  camera.updateProjectionMatrix();
  const cp = Math.cos(camPitch), sp = Math.sin(camPitch);
  camera.position.set(
    panX + camDist * cp * Math.sin(camYaw),
    camTargetY + camDist * sp,
    panZ + camDist * cp * Math.cos(camYaw),
  );
  camera.up.set(0, 1, 0);
  camera.lookAt(panX, camTargetY, panZ);
  camera.updateMatrixWorld();
  updateEditorLod();
  scalePathHandles();
  updateZoomLabel();
  markDirtyRender();
}

// Lightweight editor LOD & distance culling so huge 1:1 cities stay responsive
// on integrated laptop GPUs (hides tiny props & climb guides when zoomed way out,
// and culls far-off districts when zoomed in close to edit a street).
function updateEditorLod() {
  if (!world?.instances || interiorFocus) return;
  const total = world.instances.length;
  if (total < 220) return;
  const hideFarProps = camDist > 260;
  const cullR = camDist < 340 ? (camDist * 2.3 + 150) : Infinity;
  const cullR2 = cullR * cullR;
  for (let i = 0; i < total; i++) {
    const inst = world.instances[i];
    const g = inst.group;
    if (!g) continue;
    const cat = g.userData?.category;
    let vis = true;
    if (hideFarProps && (cat === 'props' || cat === 'interior' || cat === 'pickups') && !selection.has(inst.mapIndex)) {
      vis = false;
    } else if (Number.isFinite(cullR2) && !selection.has(inst.mapIndex)) {
      const dx = g.position.x - panX, dz = g.position.z - panZ;
      if (dx * dx + dz * dz > cullR2) vis = false;
    }
    if (g.visible !== vis) g.visible = vis;
  }
}

function fitView() {
  if (interiorFocus) { frameInteriorFocus(); return; }
  camTargetY = 0;
  const b = map.bounds;
  const bw = Math.max(1, b.maxX - b.minX), bd = Math.max(1, b.maxZ - b.minZ);
  const w = viewport.clientWidth || 1, h = viewport.clientHeight || 1;
  const aspect = w / h;
  const vFov = rad(EDITOR_FOV);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const radius = Math.hypot(bw, bd) * 0.54;
  camDist = clamp(Math.max(radius / Math.sin(vFov / 2), radius / Math.sin(hFov / 2)), 4, 900);
  panX = (b.minX + b.maxX) / 2;
  panZ = (b.minZ + b.maxZ) / 2;
  updateCamera();
}

function toggleTopView(force) {
  topView = force !== undefined ? !!force : !topView;
  if (topView) {
    camYaw = 0; camPitch = 1.46;
  } else {
    camYaw = 0.68; camPitch = 0.96;
  }
  const btn = $('viewBtn');
  if (btn) btn.textContent = topView ? '3D' : 'Top';
  fitView();
}

// ---------------------------------------------------------------- interior focus / dollhouse cutaway
function isHollowBuilding(o) {
  return !!o && typeof o.prefab === 'string' && o.prefab.startsWith('buildings.')
    && o.prefab !== 'buildings.farm.windmill' && o.hollow === true;
}

function buildingDims(o) {
  const def = catalogIndex[o.prefab]?.defaults || {};
  return {
    w: Number(o.w ?? def.w ?? 8),
    d: Number(o.d ?? def.d ?? 6),
    h: Number(o.h ?? def.h ?? 3.6),
    ry: o.ry ?? def.ry ?? 0,
  };
}

function objectInsideBuildingFootprint(obj, b, idx, buildingIdx) {
  if (idx === buildingIdx) return true;
  if (!Number.isFinite(obj.x) || !Number.isFinite(obj.z)) return false;
  const dx = obj.x - b.x, dz = obj.z - b.z;
  const c = Math.cos(b.ry), s = Math.sin(b.ry);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.abs(lx) <= b.w / 2 + 0.65 && Math.abs(lz) <= b.d / 2 + 0.65;
}

function interiorObjectSet(idx) {
  const o = map.objects[idx];
  const d = buildingDims(o);
  const b = { x: o.x ?? 0, z: o.z ?? 0, w: d.w, d: d.d, ry: d.ry };
  const set = new Set([idx]);
  map.objects.forEach((obj, i) => {
    if (i !== idx && objectInsideBuildingFootprint(obj, b, i, idx)) set.add(i);
  });
  return set;
}

function updateFocusBanner() {
  const el = $('focusBanner');
  if (!el) return;
  if (interiorFocus) {
    const o = map.objects[interiorFocus.idx];
    $('focusLabel').textContent = `Interior focus · ${o?.prefab || 'building'} · orbit/WASD · wheel zoom · PgUp/PgDn height`;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

function frameInteriorFocus() {
  if (!interiorFocus) return;
  const idx = interiorFocus.idx;
  const o = map.objects[idx];
  if (!o) return;
  const d = buildingDims(o);
  const g = groupByIndex.get(idx);
  const elev = g ? g.position.y : 0;
  panX = o.x ?? 0;
  panZ = o.z ?? 0;
  camTargetY = elev + Math.min(1.4, d.h * 0.38);
  const lx = 0.65, lz = 1.0;
  const wx = lx * Math.cos(d.ry) + lz * Math.sin(d.ry);
  const wz = -lx * Math.sin(d.ry) + lz * Math.cos(d.ry);
  camYaw = Math.atan2(wx, wz);
  camPitch = 0.72;
  camDist = clamp(Math.max(d.w, d.d) * 1.28, 6.5, 42);
  topView = false;
  const btn = $('viewBtn');
  if (btn) btn.textContent = 'Top';
  updateCamera();
  updateInteriorFocusCutaway();
}

function enterInteriorFocus(idx) {
  const o = map.objects[idx];
  if (!isHollowBuilding(o)) {
    showToast('Enable Hollow / enterable shell first, then select the building', true);
    return;
  }
  if (interiorFocus && interiorFocus.idx === idx) { exitInteriorFocus(); return; }
  if (interiorFocus) exitInteriorFocus(true);
  interiorFocus = {
    idx,
    entry: { panX, panZ, camYaw, camPitch, camDist, camTargetY, topView },
  };
  applyInteriorFocusVisibility();
  frameInteriorFocus();
  refreshSelectionOutline();
  refreshInspector();
  updateStatus();
  showToast('Interior focus: roof + camera-facing walls cut away. I or Esc exits.');
}

function exitInteriorFocus(silent = false) {
  if (!interiorFocus) return;
  const entry = interiorFocus.entry;
  interiorFocus = null;
  if (entry) {
    panX = entry.panX; panZ = entry.panZ;
    camYaw = entry.camYaw; camPitch = entry.camPitch; camDist = entry.camDist;
    camTargetY = entry.camTargetY; topView = entry.topView;
    const btn = $('viewBtn');
    if (btn) btn.textContent = topView ? '3D' : 'Top';
  }
  applyInteriorFocusVisibility();
  applyLayerVisibility();
  updateCamera();
  refreshSelectionOutline();
  refreshInspector();
  updateStatus();
  if (!silent) showToast('Exited interior focus');
}

function applyInteriorFocusVisibility() {
  if (!container) return;
  if (interiorFocus) {
    const o = map.objects[interiorFocus.idx];
    if (!isHollowBuilding(o)) { exitInteriorFocus(true); return; }
    const set = interiorObjectSet(interiorFocus.idx);
    interiorFocus.indices = set;
    for (const [i, g] of groupByIndex) g.visible = set.has(i);
    for (const ch of container.children) {
      if (ch.isMesh || ch.isLine) ch.visible = false;
    }
    markersRoot.visible = false;
    herbRoot.visible = false;
    gridGroup.visible = false;
    scene.background.setHex(0x10141c);
    const fg = groupByIndex.get(interiorFocus.idx);
    if (fg) {
      fg.visible = true;
      for (const ch of fg.children) {
        if (ch.userData.cutawayRoof || ch.userData.cutawayGuides) ch.visible = false;
      }
    }
  } else {
    for (const [, g] of groupByIndex) {
      g.visible = true;
      for (const ch of g.children) {
        if (ch.userData.cutawayRoof || ch.userData.cutawayGuides || ch.userData.interiorWallSide) ch.visible = true;
      }
    }
    for (const ch of container.children) {
      if (ch.isMesh || ch.isLine) ch.visible = true;
    }
    markersRoot.visible = true;
    herbRoot.visible = true;
    gridGroup.visible = showGrid;
    scene.background.setHex(0x1b232c);
    brushGroup.visible = false;
  }
  updateFocusBanner();
}

function updateInteriorFocusCutaway() {
  if (!interiorFocus) return;
  const idx = interiorFocus.idx;
  const o = map.objects[idx];
  const fg = groupByIndex.get(idx);
  if (!o || !fg) return;
  const d = buildingDims(o);
  const c = Math.cos(d.ry), s = Math.sin(d.ry);
  const dx = camera.position.x - fg.position.x;
  const dz = camera.position.z - fg.position.z;
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const insideFoot = Math.abs(lx) < d.w / 2 - 0.15 && Math.abs(lz) < d.d / 2 - 0.15;
  const horiz = Math.hypot(lx, lz);
  for (const ch of fg.children) {
    const side = ch.userData.interiorWallSide;
    if (!side) continue;
    let hide = false;
    if (!insideFoot && horiz > 0.05) {
      const nx = lx / horiz, nz = lz / horiz;
      if (side === 'S') hide = nz > 0.18;
      else if (side === 'N') hide = -nz > 0.18;
      else if (side === 'E') hide = nx > 0.18;
      else if (side === 'W') hide = -nx > 0.18;
    }
    ch.visible = !hide;
  }
}

function isVisibleChain(obj) {
  let o = obj;
  while (o) {
    if (o.visible === false) return false;
    o = o.parent;
  }
  return true;
}

function eventNDC(e) {
  const r = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  return pointerNDC;
}

const _ewHit = new THREE.Vector3();
const _ewPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function eventWorld(e) {
  eventNDC(e);
  raycaster.setFromCamera(pointerNDC, camera);
  // In interior focus mode, raycast exact interior floor/loft meshes.
  if (interiorFocus && world?.groundPickMeshes?.length) {
    const picks = [];
    for (const m of world.groundPickMeshes) {
      if (!m.userData?.interiorFloor || !isVisibleChain(m)) continue;
      m.updateWorldMatrix(true, false);
      picks.push(m);
    }
    if (picks.length) {
      const hits = raycaster.intersectObjects(picks, false);
      if (hits.length) {
        const h = hits[0].point;
        return { x: h.x, y: h.y, z: h.z };
      }
    }
  }
  // Fast analytic plane + heightfield refinement (O(1) instead of raycasting
  // 50,000+ terrain triangles on every pointermove!).
  if (raycaster.ray.intersectPlane(groundPlane, _ewHit)) {
    let x = _ewHit.x, z = _ewHit.z, y = 0;
    if (world?.rawTerrainHeightAt && map?.terrain) {
      for (let it = 0; it < 3; it++) {
        y = world.rawTerrainHeightAt(x, z);
        _ewPlane.constant = -y;
        if (!raycaster.ray.intersectPlane(_ewPlane, _ewHit)) break;
        x = _ewHit.x; z = _ewHit.z;
      }
      y = world.rawTerrainHeightAt(x, z);
    }
    return { x, y, z };
  }
  return { x: panX, y: 0, z: panZ };
}

// ---------------------------------------------------------------- heightfield terrain
function ensureTerrain() {
  ensureMapShape(map);
  if (map.terrain) return false;
  const b = map.bounds;
  const cell = 1;
  const nx = Math.max(2, Math.round((b.maxX - b.minX) / cell) + 1);
  const nz = Math.max(2, Math.round((b.maxZ - b.minZ) / cell) + 1);
  map.terrain = {
    minX: b.minX, minZ: b.minZ,
    maxX: b.minX + (nx - 1) * cell, maxZ: b.minZ + (nz - 1) * cell,
    cell, nx, nz,
    heights: new Array(nx * nz).fill(0),
  };
  return true;
}

function rawTerrainH(x, z) {
  if (world?.rawTerrainHeightAt) return world.rawTerrainHeightAt(x, z);
  return 0;
}

function applyTerrainBrush(dt) {
  if (!terrainState || !map.terrain) return;
  const t = map.terrain;
  const { nx, nz, cell, minX, minZ, heights } = t;
  const r = Math.max(0.5, terrainBrush.size / 2);
  const x = terrainState.x, z = terrainState.z;
  const ix0 = Math.max(0, Math.floor((x - r - minX) / cell));
  const ix1 = Math.min(nx - 1, Math.ceil((x + r - minX) / cell));
  const iz0 = Math.max(0, Math.floor((z - r - minZ) / cell));
  const iz1 = Math.min(nz - 1, Math.ceil((z + r - minZ) / cell));
  const mode = terrainBrush.mode;
  const strength = terrainBrush.strength;
  let touched = false;
  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = minZ + iz * cell;
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = minX + ix * cell;
      const d = Math.hypot(wx - x, wz - z);
      if (d >= r) continue;
      const f = 1 - d / r;
      const w = f * f * (3 - 2 * f);
      const idx = iz * nx + ix;
      let h = heights[idx] || 0;
      if (mode === 'raise') h += strength * dt * w;
      else if (mode === 'lower') h -= strength * dt * w;
      else if (mode === 'flatten') h += ((terrainState.flattenTarget ?? 0) - h) * Math.min(1, dt * 4 * w);
      else if (mode === 'smooth') {
        let sum = 0, n = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          sum += heights[jz * nx + jx] || 0; n++;
        }
        const avg = n ? sum / n : h;
        h += (avg - h) * Math.min(1, dt * 5 * w);
      }
      heights[idx] = Math.max(TERRAIN_MIN, Math.min(TERRAIN_MAX, h));
      touched = true;
    }
  }
  if (touched) {
    terrainState.dirty = true;
    if (world?.updateTerrainMeshes) world.updateTerrainMeshes();
  }
}

function resize() {
  const w = viewport.clientWidth || 1, h = viewport.clientHeight || 1;
  renderer.setSize(w, h, false);
  updateCamera();
}

// ---------------------------------------------------------------- picking
function findMapIndex(obj) {
  let o = obj;
  while (o) {
    if (o.userData && o.userData.mapIndex !== undefined) return o.userData.mapIndex;
    o = o.parent;
  }
  return undefined;
}

function findHandle(obj) {
  let o = obj;
  while (o) {
    if (o.userData && o.userData.editorHandle) return o.userData.editorHandle;
    o = o.parent;
  }
  return null;
}

const _pickPt = new THREE.Vector3();
function pickAt(e) {
  eventNDC(e);
  raycaster.setFromCamera(pointerNDC, camera);
  // 0) Active polyline vertex & midpoint handles always win priority
  if (pathHandlesRoot.children.length) {
    const pHits = raycaster.intersectObjects(pathHandlesRoot.children, false);
    for (const h of pHits) {
      const handle = h.object?.userData?.handle;
      if (handle) return { handle };
    }
  }
  // 1) Lightweight editor markers & herb markers first
  const mHits = raycaster.intersectObjects([markersRoot, herbRoot], true);
  for (const h of mHits) {
    if (!isVisibleChain(h.object)) continue;
    const handle = findHandle(h.object);
    if (handle) return { handle };
    const idx = findMapIndex(h.object);
    if (idx !== undefined) return { mapIndex: idx };
  }
  // 2) Ray-proximity prefilter on prefab instances (checks ~5-15 nearby objects
  //    instead of traversing thousands of city & terrain meshes!)
  const candGroups = [];
  if (world?.instances) {
    const ray = raycaster.ray;
    for (let i = 0; i < world.instances.length; i++) {
      const inst = world.instances[i];
      const g = inst.group;
      if (!g || !g.visible || !isVisibleChain(g)) continue;
      const o = inst.options;
      let cx, cy, cz, rad;
      if (Array.isArray(o.points) && o.points.length) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const p of o.points) {
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
        }
        cx = (minX + maxX) * 0.5;
        cz = (minZ + maxZ) * 0.5;
        cy = rawTerrainH(cx, cz) + (o.h ? o.h * 0.5 : 1.5);
        rad = Math.hypot(maxX - minX, maxZ - minZ) * 0.5 + 4.0;
      } else if (o.from && o.to) {
        cx = (o.from[0] + o.to[0]) * 0.5;
        cy = (o.from[1] + o.to[1]) * 0.5;
        cz = (o.from[2] + o.to[2]) * 0.5;
        rad = Math.hypot(o.to[0] - o.from[0], o.to[2] - o.from[2]) * 0.5 + 3.0;
      } else if (o.x1 !== undefined && o.x2 !== undefined) {
        cx = (o.x1 + o.x2) * 0.5;
        cy = g.position.y + 1.0;
        cz = (o.z1 + o.z2) * 0.5;
        rad = Math.hypot(o.x2 - o.x1, o.z2 - o.z1) * 0.5 + 3.0;
      } else {
        cx = g.position.x;
        cy = g.position.y + (o.h ? o.h * 0.55 : 2.5);
        cz = g.position.z;
        const maxD = Math.max(o.w || 0, o.d || 0, o.len || 0, (o.r || 0) * 2, o.h || 0, 5);
        rad = maxD * 0.85 + 3.5;
      }
      _pickPt.set(cx, cy, cz);
      if (ray.distanceSqToPoint(_pickPt) <= rad * rad) candGroups.push(g);
    }
  }
  if (!candGroups.length) return null;
  const hits = raycaster.intersectObjects(candGroups, true);
  for (const h of hits) {
    if (!isVisibleChain(h.object)) continue;
    const handle = findHandle(h.object);
    if (handle) return { handle };
    const idx = findMapIndex(h.object);
    if (idx !== undefined) return { mapIndex: idx };
  }
  return null;
}

// ---------------------------------------------------------------- drag state
function startObjectDrag(e) {
  const world0 = eventWorld(e);
  const items = [];
  for (const i of selection) {
    const g = groupByIndex.get(i);
    if (!g) continue;
    items.push({ index: i, group: g, start: g.position.clone() });
  }
  const firstObj = map.objects[[...selection][0]];
  const c = objectCenter(firstObj);
  dragState = {
    kind: 'objects', startWorld: world0, initialCenter: c,
    items, moved: false, dx: 0, dz: 0,
  };
}

function snapPathPoint(pt, anchor, useAngleSnap) {
  const b = map.bounds;
  let x = clamp(snapValue(pt.x), b.minX, b.maxX);
  let z = clamp(snapValue(pt.z), b.minZ, b.maxZ);
  if (useAngleSnap && anchor) {
    const dx = pt.x - anchor[0], dz = pt.z - anchor[1];
    const dist = Math.hypot(dx, dz);
    if (dist > 0.1) {
      const ang = Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const sd = snapToGrid ? Math.max(gridSize, Math.round(dist / gridSize) * gridSize) : dist;
      x = clamp(round3(anchor[0] + Math.cos(ang) * sd), b.minX, b.maxX);
      z = clamp(round3(anchor[1] + Math.sin(ang) * sd), b.minZ, b.maxZ);
    }
  }
  return [round3(x), round3(z)];
}

function startPathNodeDrag(e, handle) {
  const o = map.objects[handle.mapIndex];
  if (!o || !Array.isArray(o.points)) return;
  let nodeIdx = handle.nodeIndex;
  let inserted = false;
  if (handle.kind === 'pathMid') {
    const a = o.points[handle.afterIndex];
    const b = o.points[(handle.afterIndex + 1) % o.points.length];
    const mx = round3((a[0] + b[0]) * 0.5);
    const mz = round3((a[1] + b[1]) * 0.5);
    nodeIdx = handle.afterIndex + 1;
    o.points.splice(nodeIdx, 0, [mx, mz]);
    inserted = true;
    rebuildPathHandles();
  }
  const orig = o.points[nodeIdx];
  if (!orig) return;
  dragState = {
    kind: 'pathNode',
    mapIndex: handle.mapIndex,
    nodeIndex: nodeIdx,
    inserted,
    startPt: [orig[0], orig[1]],
    moved: inserted,
  };
}

function startHandleDrag(e, handle) {
  if (handle.kind === 'pathNode' || handle.kind === 'pathMid') {
    startPathNodeDrag(e, handle);
    return;
  }
  const world0 = eventWorld(e);
  const mg = selectedMarkerGroup();
  dragState = {
    kind: handle.kind === 'playerSpawn' ? 'playerSpawn' : 'zombie',
    handle,
    startWorld: world0,
    marker: mg,
    startPos: mg ? mg.position.clone() : new THREE.Vector3(),
    startData: handle.kind === 'playerSpawn'
      ? { x: map.playerSpawn.x ?? 0, z: map.playerSpawn.z ?? 0 }
      : { x: map.zombieSpawns[handle.index]?.x ?? 0, z: map.zombieSpawns[handle.index]?.z ?? 0 },
    moved: false, dx: 0, dz: 0,
  };
}

function updateDrag(e) {
  if (!dragState) return;
  const w = eventWorld(e);
  const rawDx = w.x - dragState.startWorld.x;
  const rawDz = w.z - dragState.startWorld.z;
  let dx = rawDx, dz = rawDz;
  if (dragState.kind === 'pathNode') {
    const o = map.objects[dragState.mapIndex];
    if (!o || !Array.isArray(o.points) || !o.points[dragState.nodeIndex]) return;
    const prevIdx = dragState.nodeIndex > 0 ? dragState.nodeIndex - 1 : (o.closed ? o.points.length - 1 : -1);
    const anchor = prevIdx >= 0 ? o.points[prevIdx] : null;
    const np = snapPathPoint(w, anchor, !!e.shiftKey);
    const cur = o.points[dragState.nodeIndex];
    if (Math.abs(np[0] - cur[0]) > 1e-4 || Math.abs(np[1] - cur[1]) > 1e-4) {
      o.points[dragState.nodeIndex] = cur.length >= 3 ? [np[0], np[1], cur[2]] : np;
      dragState.moved = true;
      rebuildPathHandles();
      markDirtyRender();
    }
    statusCursor.textContent = `node #${dragState.nodeIndex + 1}: x ${np[0].toFixed(2)} · z ${np[1].toFixed(2)}`;
    return;
  }
  if (dragState.kind === 'objects') {
    const tx = dragState.initialCenter.x + rawDx;
    const tz = dragState.initialCenter.z + rawDz;
    const sx = snapValue(tx), sz = snapValue(tz);
    dx = sx - dragState.initialCenter.x;
    dz = sz - dragState.initialCenter.z;
    for (const it of dragState.items) {
      it.group.position.x = it.start.x + dx;
      it.group.position.z = it.start.z + dz;
    }
  } else {
    const sx = snapValue(dragState.startData.x + rawDx);
    const sz = snapValue(dragState.startData.z + rawDz);
    const p = clampToBounds(sx, sz);
    dx = p.x - dragState.startData.x;
    dz = p.z - dragState.startData.z;
    if (dragState.marker) {
      dragState.marker.position.x = dragState.startPos.x + dx;
      dragState.marker.position.z = dragState.startPos.z + dz;
    }
  }
  dragState.dx = dx; dragState.dz = dz;
  if (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4) dragState.moved = true;
  refreshSelectionOutline();
  statusCursor.textContent = `x ${round3((dragState.kind === 'objects' ? dragState.initialCenter.x : dragState.startData.x) + dx).toFixed(2)} · z ${round3((dragState.kind === 'objects' ? dragState.initialCenter.z : dragState.startData.z) + dz).toFixed(2)}`;
}

function endDrag() {
  if (!dragState) return;
  const d = dragState;
  dragState = null;
  if (!d.moved) { refreshSelectionOutline(); return; }
  if (d.kind === 'pathNode') {
    rebuildWorld();
    refreshInspector();
    pushHistory(d.inserted ? 'Insert wall path node' : 'Move wall path node');
    return;
  }
  if (d.kind === 'objects') {
    for (const i of selection) translateObject(map.objects[i], d.dx, d.dz);
    rebuildWorld();
    refreshInspector();
    pushHistory('Move');
  } else if (d.kind === 'playerSpawn') {
    map.playerSpawn.x = round3(d.startData.x + d.dx);
    map.playerSpawn.z = round3(d.startData.z + d.dz);
    rebuildWorld();
    refreshInspector();
    pushHistory('Move player spawn');
  } else if (d.kind === 'zombie') {
    const zs = map.zombieSpawns[d.handle.index];
    if (zs) {
      zs.x = round3(d.startData.x + d.dx);
      zs.z = round3(d.startData.z + d.dz);
    }
    rebuildWorld();
    refreshInspector();
    pushHistory('Move zombie spawn');
  }
}

// ---------------------------------------------------------------- painting
function brushRadius() { return brush.size / 2; }

function updateBrushRing(worldPt) {
  if (tool !== 'paint' && tool !== 'terrain' && tool !== 'scatter') { brushGroup.visible = false; return; }
  const b = map.bounds;
  if (worldPt.x < b.minX || worldPt.x > b.maxX || worldPt.z < b.minZ || worldPt.z > b.maxZ) {
    brushGroup.visible = false;
    return;
  }
  brushGroup.visible = true;
  brushGroup.position.set(worldPt.x, rawTerrainH(worldPt.x, worldPt.z) + 0.24, worldPt.z);
  brushRing.scale.setScalar(tool === 'terrain' ? Math.max(0.5, terrainBrush.size / 2)
    : tool === 'scatter' ? Math.max(0.5, scatterBrush.size / 2) : brushRadius());
  brushRingMat.color.set(tool === 'terrain'
    ? (terrainBrush.mode === 'lower' ? 0xffb4a0 : terrainBrush.mode === 'flatten' ? 0xf2c14e : 0x9be3b4)
    : tool === 'scatter' ? 0x8fe6a0
      : (brush.tex === 'erase' ? 0xffb4a0 : 0xf2e8d0));
}

function setupBrushSwatches() {
  const root = $('brushSwatches');
  root.innerHTML = '';
  const add = (tex, label, bg) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (brush.tex === tex ? ' active' : '') + (tex === 'erase' ? ' eraser' : '');
    if (bg) b.style.backgroundImage = `url(${bg})`;
    b.title = label;
    b.dataset.tex = tex;
    b.innerHTML = `<span>${label}</span>`;
    b.addEventListener('click', () => {
      brush.tex = tex;
      for (const s of root.querySelectorAll('.swatch')) s.classList.toggle('active', s.dataset.tex === tex);
      showToast(tex === 'erase' ? 'Eraser brush' : `Brush: ${label}`);
    });
    root.appendChild(b);
  };
  for (const [key, info] of Object.entries(GROUND_TEXTURE_INFO)) {
    add(key, info.label, texturePreviewDataUrl(key));
  }
  add('erase', 'Erase', null);
}

function clearTerrain() {
  if (!map.terrain) { showToast('Terrain is already flat'); return; }
  map.terrain.heights = new Array(map.terrain.nx * map.terrain.nz).fill(0);
  if (world?.updateTerrainMeshes) world.updateTerrainMeshes();
  rebuildWorld();
  refreshInspector();
  pushHistory('Reset terrain');
  showToast('Terrain reset to flat');
}

function clearGroundPaint() {
  if (!map.groundPaint?.strokes?.length) { showToast('Paint layer is already empty'); return; }
  map.groundPaint.strokes = [];
  if (paintCtx && world?.paint?.canvas) paintCtx.clearRect(0, 0, world.paint.canvas.width, world.paint.canvas.height);
  paintDirty = true;
  pushHistory('Clear ground paint');
  refreshInspector();
  showToast('Cleared ground paint layer');
}

function stampPaintDab(x, z, stroke, lastPoint) {
  const paint = world?.paint;
  if (!paint || !paintCtx) return;
  const rect = paint.rect;
  const b = map.bounds;
  // allow stroke endpoints slightly outside to feather toward the edge, but
  // skip dabs entirely outside the editable bounds.
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return;
  const r = brushRadius();
  const rot = Math.random() * Math.PI * 2;
  const a = brush.opacity;
  const dab = [round3(x), round3(z), round3(r), round3(rot), round3(a)];
  stroke.dabs.push(dab);
  drawPaintDab(paintCtx, rect, paint.canvas.width, paint.canvas.height, dab, stroke.tex, stroke.mode);
  paintDirty = true;
  void lastPoint;
}

function startPaint(e) {
  const w = eventWorld(e);
  ensureMapShape(map);
  const mode = brush.tex === 'erase' ? 'erase' : 'paint';
  const stroke = {
    tex: mode === 'erase' ? null : brush.tex,
    mode,
    dabs: [],
  };
  // append now so live dabs are part of the map data; undo snapshot happens on pointerup
  map.groundPaint.strokes.push(stroke);
  paintState = { stroke, last: { x: w.x, z: w.z } };
  stampPaintDab(w.x, w.z, stroke, null);
}

function movePaint(e) {
  if (!paintState) return;
  const w = eventWorld(e);
  const r = brushRadius();
  const spacing = Math.max(0.06, r * 0.28);
  const dx = w.x - paintState.last.x, dz = w.z - paintState.last.z;
  const dist = Math.hypot(dx, dz);
  if (dist > 0) {
    const steps = Math.min(240, Math.max(1, Math.ceil(dist / spacing)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      stampPaintDab(paintState.last.x + dx * t, paintState.last.z + dz * t, paintState.stroke, null);
    }
  }
  paintState.last = { x: w.x, z: w.z };
}

function endPaint() {
  if (!paintState) return;
  const st = paintState.stroke;
  paintState = null;
  if (!st.dabs.length) {
    const arr = map.groundPaint.strokes;
    const i = arr.lastIndexOf(st);
    if (i >= 0) arr.splice(i, 1);
    return;
  }
  pushHistory('Paint ground');
  if (!selection.size && !selectedHandle) refreshInspector();
}

// ---------------------------------------------------------------- box selection
const selectBoxEl = $('selectBox');
function updateBoxSelectOverlay() {
  if (!selectBoxEl) return;
  if (!boxSelectState || !boxSelectState.moved) {
    selectBoxEl.classList.add('hidden');
    return;
  }
  const vr = viewport.getBoundingClientRect();
  const x0 = Math.min(boxSelectState.startX, boxSelectState.curX) - vr.left;
  const y0 = Math.min(boxSelectState.startY, boxSelectState.curY) - vr.top;
  const x1 = Math.max(boxSelectState.startX, boxSelectState.curX) - vr.left;
  const y1 = Math.max(boxSelectState.startY, boxSelectState.curY) - vr.top;
  selectBoxEl.classList.remove('hidden');
  selectBoxEl.style.left = `${x0}px`;
  selectBoxEl.style.top = `${y0}px`;
  selectBoxEl.style.width = `${Math.max(1, x1 - x0)}px`;
  selectBoxEl.style.height = `${Math.max(1, y1 - y0)}px`;
}

function objectsInScreenRect(x0, y0, x1, y1) {
  const left = Math.min(x0, x1), right = Math.max(x0, x1);
  const top = Math.min(y0, y1), bottom = Math.max(y0, y1);
  const cr = canvas.getBoundingClientRect();
  const center = new THREE.Vector3();
  const hits = [];
  for (const [idx, g] of groupByIndex) {
    if (!isVisibleChain(g)) continue;
    g.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(g);
    if (box.isEmpty()) continue;
    box.getCenter(center);
    center.project(camera);
    if (center.z < -1 || center.z > 1) continue;
    const sx = cr.left + (center.x * 0.5 + 0.5) * cr.width;
    const sy = cr.top + (-center.y * 0.5 + 0.5) * cr.height;
    if (sx >= left && sx <= right && sy >= top && sy <= bottom) hits.push(idx);
  }
  return hits;
}

// ---------------------------------------------------------------- placement ghost
function prefabFootprint(prefabId) {
  const def = catalogIndex[prefabId]?.defaults || {};
  let w = Number(def.w ?? def.len ?? 1.6);
  let d = Number(def.d ?? def.len ?? w);
  let h = Number(def.h ?? 2.4);
  let round = false;
  if (Number.isFinite(def.r)) { w = d = def.r * 2; h = Number(def.h ?? 3.2); round = true; }
  if (prefabId === 'structures.market.stall') { w = 3.1; d = 2.3; h = 2.45; }
  else if (prefabId === 'structures.market.well') { w = d = 2.9; h = 1.05; round = true; }
  else if (prefabId === 'structures.market.fountain') { const r = (def.r ?? 1.35) * 1.05; w = d = r * 2; h = 2.0; round = true; }
  else if (prefabId === 'structures.market.cart') { w = d = 3.4; h = 1.4; round = true; }
  else if (prefabId === 'structures.market.table') { w = d = 1.7; h = 0.85; round = true; }
  else if (prefabId === 'traversal.flag') { w = d = 0.6; h = def.poleH ?? 4.8; }
  else if (prefabId === 'traversal.tightrope') { w = 6; d = 0.4; h = 3.2; }
  else if (prefabId === 'traversal.ledge') { w = 4; d = 0.3; h = 3.2; }
  else if (prefabId === 'structures.yard.fence') { w = 4; d = 0.3; h = 0.95; }
  else if (prefabId.includes('wall') || prefabId === 'structures.fortification.palisadeWall') { w = Number(def.len ?? 10); d = 0.8; h = Number(def.h ?? 3); }
  else if (prefabId === 'structures.fortification.gate') { w = 5.6; d = 0.9; h = 3.65; }
  else if (prefabId === 'structures.fortification.gatehouse') { w = 6.6; d = 2.6; h = 6.6; }
  else if (prefabId === 'structures.fortification.palisadeGate') { w = 4.2; d = 0.8; h = 3.5; }
  else if (prefabId === 'structures.fortification.drawbridge') { w = Number(def.width ?? 2.6); d = Number(def.len ?? 4.2); h = 0.3; }
  else if (prefabId.startsWith('tunnels.')) {
    w = (def.w ?? 3.2) + 1.4;
    d = prefabId === 'tunnels.chamber' ? (def.d ?? 6.8) : prefabId.includes('slope') || prefabId.includes('straight') || prefabId.includes('portal') ? (def.len ?? 6) + 1.4 : (def.d ?? def.w ?? 3.2) + 1.4;
    h = (def.h ?? 2.8) + 0.9;
  }
  else if (prefabId.startsWith('props.')) {
    const s0 = Number(def.s ?? 1);
    if (prefabId.includes('barrel')) { w = d = 0.9 * s0; h = 0.85 * s0; round = true; }
    else if (prefabId.includes('crate')) { w = d = 0.95 * s0; h = s0; }
    else if (prefabId.includes('hayBale')) { w = d = 1.1; h = 1.05; round = true; }
    else if (prefabId.includes('sack') || prefabId.includes('basket')) { w = d = 1.0 * s0; h = 0.7; round = true; }
    else { w = Math.max(0.8, 1.2 * s0); d = w; h = Math.max(0.7, 1.0 * s0); }
  }
  else if (prefabId.startsWith('pickups.')) { w = d = 0.6; h = 0.6; round = true; }
  else if (prefabId.startsWith('interior.')) { h = Math.max(0.6, Number(def.h ?? 2.2)); }
  return { w: Math.max(0.4, w), d: Math.max(0.4, d), h: Math.max(0.4, h), round };
}

function ghostBoundingRadius(prefabId) {
  const fp = prefabFootprint(prefabId);
  return Math.max(0.35, Math.min(fp.w, fp.d) * 0.45);
}

function pointInColliderLite(c, x, z, pad = 0) {
  const dx = x - c.cx, dz = z - c.cz;
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
  return Math.abs(lx) <= c.hw + pad && Math.abs(lz) <= c.hd + pad;
}

function isPlacementFree(prefabId, x, z, ignoreIdx = null) {
  if (!world) return true;
  const b = map.bounds;
  const fp = prefabFootprint(prefabId);
  const hw = fp.w / 2, hd = fp.d / 2;
  if (x - hw < b.minX || x + hw > b.maxX || z - hd < b.minZ || z + hd > b.maxZ) return false;
  const pts = [[x - hw, z - hd], [x + hw, z - hd], [x + hw, z + hd], [x - hw, z + hd], [x, z]];
  for (const c of world.colliders) {
    const minY = c.minY || 0, top = Number.isFinite(c.topY) ? c.topY : 99;
    if (minY > 1.4 || top <= 0.35) continue;
    for (const [px, pz] of pts) if (pointInColliderLite(c, px, pz, 0.04)) return false;
  }
  const r = Math.max(0.2, Math.min(hw, hd) * 0.8);
  for (const c of world.circles) {
    if (c.topY <= 0.35) continue;
    if (Math.hypot(x - c.x, z - c.z) < c.r + r) return false;
  }
  return true;
}

function disposeGhost() {
  if (!ghost) return;
  ghostRoot.remove(ghost.group);
  disposeTree(ghost.group);
  ghost = null;
}

function ensureGhost(prefabId) {
  if (ghost && ghost.id === prefabId) return ghost;
  disposeGhost();
  if (!catalogIndex[prefabId]) return null;
  const fp = prefabFootprint(prefabId);
  const color = (PREFAB_CATEGORY_META[prefabId.split('.')[0]]?.color || '#ffd24a');
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.38, depthWrite: false });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xa9ffd0, transparent: true, opacity: 0.85, depthTest: false });
  const group = new THREE.Group();
  let geo;
  if (fp.round) geo = new THREE.CylinderGeometry(Math.max(0.2, fp.w / 2), Math.max(0.2, fp.w / 2), fp.h, 18).translate(0, fp.h / 2, 0);
  else geo = new THREE.BoxGeometry(fp.w, fp.h, fp.d).translate(0, fp.h / 2, 0);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 900;
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
  edges.renderOrder = 901;
  group.add(mesh, edges);
  group.visible = false;
  ghostRoot.add(group);
  ghost = { id: prefabId, group, mat, edgeMat, mesh, edges };
  return ghost;
}

function updateGhost(w, prefabId) {
  const g = ensureGhost(prefabId);
  if (!g) return;
  const x = clamp(snapValue(w.x), map.bounds.minX, map.bounds.maxX);
  const z = clamp(snapValue(w.z), map.bounds.minZ, map.bounds.maxZ);
  // snap to raw terrain height so the ghost sits on hills/tunnels
  let y = w.y ?? 0;
  if (map.terrain && world?.rawTerrainHeightAt && world.terrainHeightAt && world.terrainHeightAt(x, z) !== null) {
    y = world.rawTerrainHeightAt(x, z);
  }
  g.group.position.set(x, y, z);
  g.group.visible = true;
  const free = isPlacementFree(prefabId, x, z);
  g.mat.color.set(free ? 0x6fe08a : 0xff6b58);
  g.mat.opacity = free ? 0.34 : 0.42;
  g.edgeMat.color.set(free ? 0xa9ffd0 : 0xffb0a0);
  const hint = $('dropHint');
  if (hint) hint.textContent = free ? 'Drop to place on the map' : 'Drop to place (overlaps existing geometry)';
}

function hideGhost() {
  if (ghost) ghost.group.visible = false;
}

// ---------------------------------------------------------------- draw tool (walls/fences/ropes/roads)
const drawPreviewMat = new THREE.LineBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.95, depthTest: false });
const drawPreviewDotMat = new THREE.MeshBasicMaterial({ color: 0xffd24a, depthTest: false });
const drawDotGeo = new THREE.SphereGeometry(0.16, 8, 6);
function initDrawPreview() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
  drawPreviewLine = new THREE.Line(geo, drawPreviewMat);
  drawPreviewLine.frustumCulled = false;
  drawPreviewLine.renderOrder = 940;
  const d1 = new THREE.Mesh(drawDotGeo, drawPreviewDotMat); d1.renderOrder = 941;
  const d2 = new THREE.Mesh(drawDotGeo, drawPreviewDotMat); d2.renderOrder = 941;
  drawRoot.add(drawPreviewLine, d1, d2);
  drawRoot.userData.dots = [d1, d2];
  drawRoot.visible = false;
}

function surfaceYWorld(x, z) {
  if (!container) return 0;
  const rc = new THREE.Raycaster(new THREE.Vector3(x, 180, z), new THREE.Vector3(0, -1, 0), 0, 360);
  container.updateMatrixWorld(true);
  const hits = rc.intersectObject(container, true);
  for (const h of hits) {
    if (!h.object.visible) continue;
    if (h.object.name === 'ground-paint' || h.object.userData?.editorPickProxy) continue;
    return h.point.y;
  }
  return map.terrain && world?.rawTerrainHeightAt ? world.rawTerrainHeightAt(x, z) : 0;
}

function drawAlignedEnd(start, cur, mode) {
  const b = map.bounds;
  if (mode === 'wall' || mode === 'fence') {
    const sx = clamp(snapValue(cur.x), b.minX, b.maxX);
    const sz = clamp(snapValue(cur.z), b.minZ, b.maxZ);
    if (Math.abs(sx - start.x) >= Math.abs(sz - start.z)) return { x: sx, z: start.z };
    return { x: start.x, z: sz };
  }
  return { x: clamp(snapValue(cur.x), b.minX, b.maxX), z: clamp(snapValue(cur.z), b.minZ, b.maxZ) };
}

function updateDrawPreview(worldPt) {
  if (!drawPreviewLine || !drawState) { if (drawRoot) drawRoot.visible = false; return; }
  const end = drawAlignedEnd(drawState.start, worldPt, drawState.mode);
  drawState.end = end;
  let y1, y2;
  if (drawState.mode === 'tightrope') {
    y1 = surfaceYWorld(drawState.start.x, drawState.start.z) + 0.08;
    y2 = surfaceYWorld(end.x, end.z) + 0.08;
  } else if (drawState.mode === 'ledge' || drawState.mode === 'noclmb') {
    const ly = Math.max(1.8, surfaceYWorld(drawState.start.x, drawState.start.z));
    y1 = ly; y2 = ly;
  } else {
    y1 = drawState.start.y + 0.18;
    y2 = (worldPt.y ?? drawState.start.y) + 0.18;
  }
  const pos = drawPreviewLine.geometry.attributes.position;
  pos.setXYZ(0, drawState.start.x, y1, drawState.start.z);
  pos.setXYZ(1, end.x, y2, end.z);
  pos.needsUpdate = true;
  drawPreviewLine.geometry.computeBoundingSphere();
  const dots = drawRoot.userData.dots || [];
  if (dots[0]) dots[0].position.set(drawState.start.x, y1, drawState.start.z);
  if (dots[1]) dots[1].position.set(end.x, y2, end.z);
  const pCol = drawState.mode === 'paintline' ? 0xb071ff
    : drawState.mode === 'ledge' ? 0x38f2ff
    : drawState.mode === 'noclmb' ? 0xff4646 : 0xffd24a;
  drawPreviewMat.color.set(pCol);
  drawPreviewDotMat.color.set(pCol);
  drawRoot.visible = true;
}

function finishDraw() {
  if (!drawState) return;
  const st = drawState;
  drawState = null;
  if (drawRoot) drawRoot.visible = false;
  const start = st.start, end = st.end;
  if (!end) return;
  const dx = end.x - start.x, dz = end.z - start.z;
  const dist = Math.hypot(dx, dz);
  if (st.mode === 'paintline') {
    if (dist < 0.25) return;
    const r = Math.max(0.2, brush.size / 2);
    const spacing = Math.max(0.12, r * 0.28);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    const dabs = [];
    const mode = brush.tex === 'erase' ? 'erase' : 'paint';
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      dabs.push([round3(start.x + dx * t), round3(start.z + dz * t), round3(r), round3(Math.random() * Math.PI * 2), round3(brush.opacity)]);
    }
    map.groundPaint = map.groundPaint || { strokes: [] };
    map.groundPaint.strokes.push({ tex: mode === 'erase' ? null : brush.tex, mode, dabs });
    rebuildWorld();
    pushHistory('Draw paint road');
    showToast(`Painted ${dist.toFixed(1)} m strip`);
    return;
  }
  if (dist < 0.8) return;
  let o = null;
  let label = '';
  if (st.mode === 'wall') {
    const axis = Math.abs(dx) >= Math.abs(dz) ? 'x' : 'z';
    o = { prefab: 'structures.fortification.wall', x: round3((start.x + end.x) / 2), z: round3((start.z + end.z) / 2), len: round3(dist), axis, h: 3 };
    label = 'Draw wall';
  } else if (st.mode === 'fence') {
    o = { prefab: 'structures.yard.fence', x1: round3(start.x), z1: round3(start.z), x2: round3(end.x), z2: round3(end.z) };
    label = 'Draw fence';
  } else if (st.mode === 'tightrope') {
    const y1 = round3(surfaceYWorld(start.x, start.z) + 0.08);
    const y2 = round3(surfaceYWorld(end.x, end.z) + 0.08);
    o = { prefab: 'traversal.tightrope', from: [round3(start.x), y1, round3(start.z)], to: [round3(end.x), y2, round3(end.z)] };
    label = 'Draw tightrope';
  } else if (st.mode === 'ledge' || st.mode === 'noclmb') {
    const sy = Math.max(1.8, surfaceYWorld(start.x, start.z));
    const ly = round3(sy);
    const isBlock = st.mode === 'noclmb';
    o = {
      prefab: 'traversal.ledge',
      from: [round3(start.x), ly, round3(start.z)],
      to: [round3(end.x), ly, round3(end.z)],
      flip: false,
      mantle: !isBlock,
      block: isBlock,
      visible: !isBlock,
    };
    label = isBlock ? 'Draw no-climb strip' : 'Draw custom ledge';
    if (!showLedges) setShowLedges(true);
  }
  if (!o) return;
  map.objects.push(o);
  const idx = map.objects.length - 1;
  selection = new Set([idx]);
  selectedHandle = null;
  rebuildWorld();
  refreshInspector();
  pushHistory(label);
  showToast(`${label.replace('Draw ', '')} ${dist.toFixed(1)} m`);
}

// ---------------------------------------------------------------- polyline wall path drawing & conversion
const pathDrawLineMat = new THREE.LineBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.96, depthTest: false });
const pathDrawRubberMat = new THREE.LineBasicMaterial({ color: 0x38f2ff, transparent: true, opacity: 0.9, depthTest: false });
const pathDrawCloseMat = new THREE.MeshBasicMaterial({ color: 0x52ff9a, depthTest: false });

function clearPathDrawPreview() {
  while (pathDrawRoot.children.length) {
    const ch = pathDrawRoot.children.pop();
    if (ch.isLine || ch.isLineSegments) ch.geometry?.dispose?.();
  }
  pathDrawRoot.visible = false;
  markDirtyRender();
}

function updatePathDrawPreview(curWorld, shiftSnap = false) {
  clearPathDrawPreview();
  if (!pathDrawState || !pathDrawState.points.length) return;
  const pts = pathDrawState.points;
  const last = pts[pts.length - 1];
  const nextPt = curWorld ? snapPathPoint(curWorld, last, shiftSnap) : null;
  const closeThreshold = clamp(camDist * 0.025, 1.0, 4.5);
  const canClose = !!(nextPt && pts.length >= 3 && Math.hypot(nextPt[0] - pts[0][0], nextPt[1] - pts[0][1]) <= closeThreshold);
  pathDrawState.hoverClose = canClose;
  pathDrawState.curPt = canClose ? [pts[0][0], pts[0][1]] : nextPt;

  const yAt = (x, z) => rawTerrainH(x, z) + 0.55;
  const s = pathNodeScale();

  // Placed segments
  if (pts.length >= 2) {
    const arr = [];
    for (let i = 0; i < pts.length; i++) arr.push(pts[i][0], yAt(pts[i][0], pts[i][1]), pts[i][1]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const ln = new THREE.Line(geo, pathDrawLineMat);
    ln.renderOrder = 950;
    pathDrawRoot.add(ln);
  }
  // Rubber-band preview from last placed node to cursor
  if (pathDrawState.curPt) {
    const cp = pathDrawState.curPt;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([
      last[0], yAt(last[0], last[1]), last[1],
      cp[0], yAt(cp[0], cp[1]), cp[1],
    ], 3));
    const rln = new THREE.Line(geo, canClose ? pathHandleMats.dir : pathDrawRubberMat);
    rln.renderOrder = 951;
    pathDrawRoot.add(rln);
  }
  // Node dots
  for (let i = 0; i < pts.length; i++) {
    const m = new THREE.Mesh(pathNodeGeo, i === 0 ? (canClose ? pathDrawCloseMat : pathHandleMats.start) : pathHandleMats.node);
    m.position.set(pts[i][0], yAt(pts[i][0], pts[i][1]) + 0.06, pts[i][1]);
    m.scale.setScalar(i === 0 && canClose ? s * 1.35 : s * 0.9);
    m.renderOrder = 952;
    pathDrawRoot.add(m);
  }
  pathDrawRoot.visible = true;
  markDirtyRender();
}

function commitPathDraw(closed = false) {
  if (!pathDrawState) return;
  const st = pathDrawState;
  pathDrawState = null;
  clearPathDrawPreview();
  if (st.points.length < 2) return;
  if (st.extendIdx !== null && map.objects[st.extendIdx]?.prefab === 'structures.path.wall') {
    const o = map.objects[st.extendIdx];
    o.points = st.points.map((p) => (p.length >= 3 ? [round3(p[0]), round3(p[1]), p[2]] : [round3(p[0]), round3(p[1])]));
    if (closed && o.points.length >= 3) o.closed = true;
    selection = new Set([st.extendIdx]);
    selectedHandle = null;
    rebuildWorld();
    refreshInspector();
    pushHistory('Extend wall path');
    showToast(`Extended wall path (${o.points.length} nodes)`);
    setTool('select');
    return;
  }
  const styleKey = WALL_PATH_STYLES[st.style] ? st.style : 'stone';
  const o = {
    prefab: 'structures.path.wall',
    style: styleKey,
    points: st.points.map((p) => [round3(p[0]), round3(p[1])]),
    closed: !!(closed && st.points.length >= 3),
    cornerPosts: true,
  };
  map.objects.push(o);
  const idx = map.objects.length - 1;
  selection = new Set([idx]);
  selectedHandle = null;
  rebuildWorld();
  refreshInspector();
  pushHistory(`Draw ${WALL_PATH_STYLES[styleKey].label.toLowerCase()} path`);
  showToast(`Created ${WALL_PATH_STYLES[styleKey].label} (${o.points.length} nodes${o.closed ? ', closed' : ''})`);
}

function cancelPathDraw() {
  if (!pathDrawState) return;
  pathDrawState = null;
  clearPathDrawPreview();
  showToast('Cancelled wall path');
}

function handlePathDrawClick(w, shiftSnap = false) {
  const now = performance.now();
  if (!pathDrawState) {
    const p0 = snapPathPoint(w, null, false);
    pathDrawState = {
      mode: 'wallpath',
      style: drawPathStyle,
      points: [p0],
      extendIdx: null,
      lastClickT: now,
      lastClickPt: p0,
      hoverClose: false,
      curPt: p0,
    };
    updatePathDrawPreview(w, shiftSnap);
    return;
  }
  const pts = pathDrawState.points;
  const last = pts[pts.length - 1];
  const np = snapPathPoint(w, last, shiftSnap);
  // Double-click near last node finishes open path
  const closeToLast = Math.hypot(np[0] - last[0], np[1] - last[1]) < Math.max(0.6, gridSize * 1.1);
  if (pts.length >= 2 && closeToLast && now - pathDrawState.lastClickT < 420) {
    commitPathDraw(false);
    return;
  }
  // Clicking back on start node closes the loop
  const closeThreshold = clamp(camDist * 0.025, 1.0, 4.5);
  if (pts.length >= 3 && Math.hypot(np[0] - pts[0][0], np[1] - pts[0][1]) <= closeThreshold) {
    commitPathDraw(true);
    return;
  }
  if (!closeToLast) {
    pts.push(np);
  }
  pathDrawState.lastClickT = now;
  pathDrawState.lastClickPt = np;
  updatePathDrawPreview(w, shiftSnap);
}

function startExtendWallPath(idx) {
  const o = map.objects[idx];
  if (!o || o.prefab !== 'structures.path.wall' || !Array.isArray(o.points) || !o.points.length) return;
  drawMode = 'wallpath';
  for (const k of DRAW_MODES) $('draw_' + k)?.classList.toggle('active', k === 'wallpath');
  setTool('draw');
  updateDrawPanelUI();
  pathDrawState = {
    mode: 'wallpath',
    style: o.style || 'stone',
    points: o.points.map((p) => (p.length >= 3 ? [p[0], p[1], p[2]] : [p[0], p[1]])),
    extendIdx: idx,
    lastClickT: 0,
    lastClickPt: o.points[o.points.length - 1],
    hoverClose: false,
    curPt: null,
  };
  updatePathDrawPreview(pointerWorld, false);
  showToast('Click to append nodes · Enter or double-click to finish');
}

function convertSelectedToWallPath() {
  if (selection.size !== 1) return;
  const idx = [...selection][0];
  const o = map.objects[idx];
  if (!o) return;
  const STYLE_BY_PREFAB = {
    'structures.fortification.wall': 'stone',
    'structures.fortification.palisadeWall': 'palisade',
    'structures.fortification.ruinedWall': 'ruined',
    'structures.fortification.quayWall': 'quay',
    'structures.fortification.barricade': 'barricade',
    'structures.yard.fence': 'fence',
  };
  const styleKey = STYLE_BY_PREFAB[o.prefab];
  if (!styleKey) return;
  let p0, p1;
  if (o.prefab === 'structures.yard.fence') {
    p0 = [round3(o.x1 ?? 0), round3(o.z1 ?? 0)];
    p1 = [round3(o.x2 ?? 4), round3(o.z2 ?? 0)];
  } else {
    const def = catalogIndex[o.prefab]?.defaults || {};
    const len = o.len ?? def.len ?? 10;
    const ry = Number.isFinite(o.ry) ? o.ry : (o.axis === 'z' ? Math.PI / 2 : 0);
    const ux = Math.cos(ry), uz = -Math.sin(ry);
    const cx = o.x ?? 0, cz = o.z ?? 0;
    p0 = [round3(cx - ux * len * 0.5), round3(cz - uz * len * 0.5)];
    p1 = [round3(cx + ux * len * 0.5), round3(cz + uz * len * 0.5)];
  }
  const converted = {
    prefab: 'structures.path.wall',
    style: styleKey,
    points: [p0, p1],
    closed: false,
    cornerPosts: true,
  };
  if (Number.isFinite(o.h)) converted.h = o.h;
  if (Number.isFinite(o.thick)) converted.thick = o.thick;
  if (Number.isFinite(o.elev)) converted.elev = o.elev;
  if (Array.isArray(o.noClimb)) converted.noClimb = [...o.noClimb];
  if (o.climbable === false) converted.climbable = false;
  map.objects[idx] = converted;
  rebuildWorld();
  refreshInspector();
  pushHistory('Convert to wall path');
  showToast(`Converted to editable ${WALL_PATH_STYLES[styleKey].label} path`);
}

function updateDrawPanelUI() {
  const isPath = drawMode === 'wallpath';
  const wrap = $('drawPathStyleWrap');
  if (wrap) wrap.classList.toggle('hidden', !isPath);
  const hint = $('drawHint');
  if (hint) {
    hint.textContent = isPath
      ? 'Wall Path: click to drop nodes (Shift = 45°/90° snap) · click start node to close loop · double-click or Enter to finish · Backspace removes last node.'
      : 'Left-drag start → end. Wall/fence snap to axis; tightrope & ledge/no-climb snap to the surface height below; toggle Ledges (L) to inspect climbable edges (cyan) and blocked faces (red).';
  }
}

// ---------------------------------------------------------------- scatter brush
function setScatterPrefab(prefabId) {
  scatterPrefab = prefabId && catalogIndex[prefabId] ? prefabId : null;
  const label = $('scatterPrefabLabel');
  if (label) label.textContent = scatterPrefab ? (catalogIndex[scatterPrefab]?.label || scatterPrefab) : 'none — select an object and click below';
  if (scatterPrefab) {
    const base = prefabMeta(scatterPrefab);
    showToast(`Scatter asset: ${catalogIndex[scatterPrefab]?.label || scatterPrefab}`);
  }
}

function scatterCanPlace(x, z, rad) {
  const b = map.bounds;
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return false;
  if (world?.terrainHeightAt && world.terrainHeightAt(x, z) === null) return false; // skip tunnel cutouts
  for (const c of world.colliders) {
    const minY = c.minY || 0, top = Number.isFinite(c.topY) ? c.topY : 99;
    if (minY > 1.4 || top <= 0.55) continue;
    if (pointInColliderLite(c, x, z, rad * 0.5 + 0.05)) return false;
  }
  for (const c of world.circles) {
    if (c.topY <= 0.25) continue;
    if (Math.hypot(x - c.x, z - c.z) < c.r + rad * 0.55) return false;
  }
  if (scatterState) {
    for (const p of scatterState.points) {
      if (Math.hypot(x - p.x, z - p.z) < (p.r + rad) * 0.72) return false;
    }
  }
  return true;
}

function clearScatterMarkers() {
  while (scatterRoot.children.length) scatterRoot.remove(scatterRoot.children[0]);
}

function scatterStampAt(x, z) {
  if (!scatterPrefab || !scatterState) return;
  const fp = prefabFootprint(scatterPrefab);
  const fpR = Math.min(2.6, Math.max(0.42, Math.min(fp.w, fp.d) * 0.45));
  const stampCount = Math.max(1, Math.round(scatterBrush.size * scatterBrush.size * scatterBrush.density * 0.09));
  for (let i = 0; i < stampCount; i++) {
    if (scatterState.added.length >= 220) break;
    const ang = Math.random() * Math.PI * 2;
    const dist = Math.sqrt(Math.random()) * scatterBrush.size / 2;
    let px = x + Math.cos(ang) * dist, pz = z + Math.sin(ang) * dist;
    if (!scatterCanPlace(px, pz, fpR)) {
      // try a few jittered candidates around the point
      let ok = false;
      for (let k = 0; k < 4 && !ok; k++) {
        const a2 = Math.random() * Math.PI * 2, d2 = Math.random() * Math.max(0.5, scatterBrush.size * 0.35);
        const nx = x + Math.cos(a2) * d2, nz = z + Math.sin(a2) * d2;
        if (scatterCanPlace(nx, nz, fpR)) { px = nx; pz = nz; ok = true; }
      }
      if (!ok) continue;
    }
    const o = createObjectAt(scatterPrefab, round3(px), round3(pz), true);
    if (!o) continue;
    if (scatterBrush.randomRotation) {
      const rule = rotationRule(scatterPrefab);
      if (rule === 'quarter') {
        const q = Math.floor(Math.random() * 4);
        if (q) o.ry = normAngle(q * Math.PI / 2);
      } else if (rule === 'free' || rule === 'fine') {
        const step = rule === 'fine' ? 1 : Math.max(1, rotSnapDeg);
        const maxSteps = Math.max(1, Math.floor(360 / step));
        o.ry = normAngle((o.ry || 0) + rad(Math.floor(Math.random() * maxSteps) * step));
      }
    }
    if (scatterBrush.randomScale && typeof o.s === 'number') {
      o.s = round3(clamp(o.s * (0.8 + Math.random() * 0.45), 0.35, 2.5));
    }
    map.objects.push(o);
    const idx = map.objects.length - 1;
    scatterState.added.push(idx);
    scatterState.points.push({ x: px, z: pz, r: fpR });
    // tiny marker so the user sees what was placed during the stroke
    const mk = new THREE.Mesh(drawDotGeo, new THREE.MeshBasicMaterial({ color: 0x7fe28a, depthTest: false }));
    mk.position.set(px, (world?.rawTerrainHeightAt ? world.rawTerrainHeightAt(px, pz) : 0) + 0.7, pz);
    mk.scale.setScalar(1.3);
    mk.renderOrder = 945;
    scatterRoot.add(mk);
  }
}

function finishScatter() {
  if (!scatterState) return;
  const st = scatterState;
  scatterState = null;
  clearScatterMarkers();
  if (st.added.length) {
    const firstNew = st.added[0];
    const count = st.added.length;
    rebuildWorld();
    // keep the whole scatter stroke selected so it can be moved/deleted as a group
    selection = new Set(st.added.map((oldIdx) => {
      // indices are stable after rebuild (objects appended, no reordering)
      return oldIdx;
    }));
    // object indices in map.objects never change on rebuild; guard against stale ones
    selection = new Set([...selection].filter((i) => i < map.objects.length));
    selectedHandle = null;
    refreshSelectionOutline();
    refreshInspector();
    updateStatus();
    pushHistory(`Scatter ${count}`);
    showToast(`Scattered ${count} × ${catalogIndex[scatterPrefab]?.label || scatterPrefab}`);
  }
}

// ---------------------------------------------------------------- map validation / lint
function buildingRectForLint(o) {
  const def = catalogIndex[o.prefab]?.defaults || {};
  const w = Number(o.w ?? def.w ?? 8), d = Number(o.d ?? def.d ?? 6);
  return { x: o.x ?? 0, z: o.z ?? 0, w, d, ry: o.ry ?? def.ry ?? 0 };
}
function rectCorners(r) {
  const c = Math.cos(r.ry || 0), s = Math.sin(r.ry || 0);
  const hw = r.w / 2, hd = r.d / 2;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => ({
    x: r.x + lx * c + lz * s,
    z: r.z - lx * s + lz * c,
  }));
}
function obbOverlapAmount(a, b) {
  const ca = rectCorners(a), cb = rectCorners(b);
  const axes = [];
  for (const r of [a, b]) {
    const c = Math.cos(r.ry || 0), s = Math.sin(r.ry || 0);
    axes.push({ x: c, z: -s }, { x: s, z: c });
  }
  let minOverlap = Infinity;
  for (const ax of axes) {
    let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
    for (const p of ca) { const d = p.x * ax.x + p.z * ax.z; amin = Math.min(amin, d); amax = Math.max(amax, d); }
    for (const p of cb) { const d = p.x * ax.x + p.z * ax.z; bmin = Math.min(bmin, d); bmax = Math.max(bmax, d); }
    const o = Math.min(amax, bmax) - Math.max(amin, bmin);
    if (o <= 0) return 0;
    minOverlap = Math.min(minOverlap, o);
  }
  return minOverlap;
}
function lintPointFree(x, z, r, ignoreMinY = false) {
  for (const c of world.colliders) {
    if (c.bridgeDeck || c.navFloor) continue;
    if (!ignoreMinY && (c.minY || 0) > 1.4) continue;
    if (pointInColliderLite(c, x, z, r)) return true;
  }
  for (const c of world.circles) {
    if (Math.hypot(x - c.x, z - c.z) < c.r + r) return true;
  }
  return false;
}
function runMapLint() {
  const issues = [];
  const add = (level, type, msg, extra = {}) => issues.push({ level, type, msg, ...extra });
  if (!map || !world) return issues;

  // spawn points (emulate game pointFree, which checks all colliders/circles)
  const ps = map.playerSpawn;
  if (lintPointFree(ps.x ?? 0, ps.z ?? 0, 0.34, true)) {
    add('error', 'spawn', `Player spawn (${ps.x}, ${ps.z}) is blocked by a collider or circle`, { spawn: 'player' });
  }
  map.zombieSpawns.forEach((s, i) => {
    if (lintPointFree(s.x, s.z, 0.4, true)) {
      add('error', 'zombie', `Zombie spawn #${i + 1} (${s.x}, ${s.z}) is blocked`, { zombieIndex: i });
    }
  });

  // out-of-bounds object centers
  const b = map.bounds;
  map.objects.forEach((o, i) => {
    if (o.x === undefined) return;
    if (o.x < b.minX || o.x > b.maxX || o.z < b.minZ || o.z > b.maxZ) {
      add('warn', 'bounds', `${o.prefab} at ${o.x}, ${o.z} is outside map bounds`, { objectIndex: i });
    }
  });

  // building footprint overlaps
  const bs = [];
  map.objects.forEach((o, i) => {
    if (o.prefab.startsWith('buildings.') && !o.prefab.includes('windmill')) bs.push({ i, o, r: buildingRectForLint(o) });
  });
  for (let a = 0; a < bs.length; a++) for (let c = a + 1; c < bs.length; c++) {
    const A = bs[a], B = bs[c];
    if (A.o.prefab.startsWith('buildings.church.') && B.o.prefab.startsWith('buildings.church.')) continue; // attached nave/tower
    const ov = obbOverlapAmount(A.r, B.r);
    if (ov > 0.12) {
      add('warn', 'overlap', `${A.o.prefab} and ${B.o.prefab} overlap by ${ov.toFixed(2)} m`, { objectIndex: A.i, objectIndex2: B.i });
    }
  }

  // tunnel checks
  const tunnels = map.objects.filter((o) => o.prefab.startsWith('tunnels.'));
  if (tunnels.length && !map.terrain) add('error', 'tunnel', `${tunnels.length} tunnel pieces exist but map.terrain heightfield is missing`);
  if (map.terrain) {
    for (const o of tunnels) {
      if (!/slope|portal/.test(o.prefab)) continue;
      const len = o.len ?? 6, ry = o.ry || 0;
      const lz = len / 2 + 0.4;
      const hx = (o.x ?? 0) + lz * Math.sin(ry);
      const hz = (o.z ?? 0) + lz * Math.cos(ry);
      const t = map.terrain;
      let minH = Infinity, maxH = -Infinity;
      for (const [ox, oz] of [[-1.4, 0], [1.4, 0], [0, -1.2], [0, 1.2]]) {
        const x = hx + ox * Math.cos(ry) + oz * Math.sin(ry);
        const z = hz - ox * Math.sin(ry) + oz * Math.cos(ry);
        const fx = clamp((x - t.minX) / t.cell, 0, t.nx - 1), fz = clamp((z - t.minZ) / t.cell, 0, t.nz - 1);
        const vx = Math.round(fx), vz = Math.round(fz);
        const h = Number.isFinite(t.heights[vz * t.nx + vx]) ? t.heights[vz * t.nx + vx] : 0;
        minH = Math.min(minH, h); maxH = Math.max(maxH, h);
      }
      if (maxH - minH > 1.5 || Math.abs(maxH - (o.elev ?? 0)) > 0.8) {
        add('warn', 'tunnel', `${o.prefab} portal at (${o.x}, ${o.z}) has rough terrain at its entry (${minH.toFixed(1)}…${maxH.toFixed(1)} m) — flatten/grade the approach`);
      }
    }
  }

  // ground reachability flood fill from player spawn (uses spatial hash for O(1) per cell!)
  const spanM = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  const step = Math.max(1, Math.ceil(spanM / 260));
  const nx = Math.ceil((b.maxX - b.minX) / step) + 1;
  const nz = Math.ceil((b.maxZ - b.minZ) / step) + 1;
  const blocked = new Uint8Array(nx * nz);
  const bridgeDecks = world.colliders.filter((c) => c.bridgeDeck);
  const waterCut = (world.water && world.rawTerrainHeightAt) ? world.water.y - 0.35 : -Infinity;
  const rr = 0.32;
  const qCols = [], qCirs = [];
  for (let ix = 0; ix < nx; ix++) {
    const x = b.minX + ix * step;
    for (let iz = 0; iz < nz; iz++) {
      const z = b.minZ + iz * step;
      let bl = 0;
      const colsHere = world.queryColliders ? world.queryColliders(x - rr, z - rr, x + rr, z + rr, qCols) : world.colliders;
      for (let i = 0; i < colsHere.length; i++) {
        const c = colsHere[i];
        if (c.bridgeDeck || c.navFloor || (c.minY || 0) >= 1.4 || !Number.isFinite(c.topY) || c.topY <= 0.55) continue;
        if (pointInColliderLite(c, x, z, rr)) { bl = 1; break; }
      }
      if (!bl) {
        const cirsHere = world.queryCircles ? world.queryCircles(x - rr, z - rr, x + rr, z + rr, qCirs) : world.circles;
        for (let i = 0; i < cirsHere.length; i++) {
          const c = cirsHere[i];
          if (c.topY <= 0.55) continue;
          if (Math.hypot(x - c.x, z - c.z) < c.r + rr) { bl = 1; break; }
        }
      }
      if (!bl && waterCut > -1e9 && world.rawTerrainHeightAt(x, z) < waterCut) {
        let onDeck = false;
        for (const d of bridgeDecks) if (pointInColliderLite(d, x, z, 0.1)) { onDeck = true; break; }
        if (!onDeck) bl = 1;
      }
      blocked[ix * nz + iz] = bl;
    }
  }
  const idxOf = (x, z) => {
    const ix = clamp(Math.round((x - b.minX) / step), 0, nx - 1);
    const iz = clamp(Math.round((z - b.minZ) / step), 0, nz - 1);
    return ix * nz + iz;
  };
  const startI = idxOf(ps.x ?? 0, ps.z ?? 0);
  const vis = new Uint8Array(nx * nz);
  if (!blocked[startI]) {
    const q = [startI]; vis[startI] = 1;
    while (q.length) {
      const cur = q.pop();
      const ix = Math.floor(cur / nz), iz = cur % nz;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
        const ni = jx * nz + jz;
        if (vis[ni] || blocked[ni]) continue;
        vis[ni] = 1; q.push(ni);
      }
    }
  } else {
    add('error', 'reach', 'Player spawn sits on a blocked ground cell — cannot flood-fill reachable ground');
  }
  const reachableNear = (x, z) => {
    const cx = Math.round((x - b.minX) / step), cz = Math.round((z - b.minZ) / step);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const ix = cx + dx, iz = cz + dz;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
      if (vis[ix * nz + iz]) return true;
    }
    return false;
  };
  map.zombieSpawns.forEach((s, i) => {
    if (!reachableNear(s.x, s.z)) add('warn', 'reach', `Zombie spawn #${i + 1} (${s.x}, ${s.z}) is not reachable on foot from the player spawn`, { zombieIndex: i });
  });

  return issues;
}

function renderLintResults(issues) {
  const body = $('lintBody');
  if (!body) return;
  const errors = issues.filter((i) => i.level === 'error');
  const warns = issues.filter((i) => i.level === 'warn');
  const summaryCls = issues.length ? (errors.length ? 'warn' : 'warn') : 'ok';
  const summaryTxt = issues.length
    ? `${errors.length} error${errors.length === 1 ? '' : 's'}, ${warns.length} warning${warns.length === 1 ? '' : 's'} — ${map.objects.length} objects · ${map.zombieSpawns.length} zombie spawns`
    : `All clear — ${map.objects.length} objects · ${map.zombieSpawns.length} zombie spawns · ${map.playerSpawn ? 'spawn OK' : ''}`;
  const itemHtml = (ik, i) => {
    const btn = i.objectIndex !== undefined
      ? `<button data-lint-object="${i.objectIndex}">Select</button>`
      : i.zombieIndex !== undefined ? `<button data-lint-zombie="${i.zombieIndex}">Select</button>`
        : i.spawn === 'player' ? `<button data-lint-player="1">Select</button>` : '';
    return `<div class="lint-item ${i.level === 'warn' ? 'warn' : ''}"><span class="badge">${i.level}</span><span class="msg">${escapeHtml(i.msg)}</span>${btn}</div>`;
  };
  body.innerHTML = `<div class="lint-summary ${summaryCls}">${escapeHtml(summaryTxt)}</div>` +
    (issues.length
      ? `<div class="lint-section-title">Issues</div>` + issues.map((i, k) => itemHtml(k, i)).join('')
      : `<div class="lint-empty">No blocked spawns, overlaps, tunnel entry problems, or unreachable zombie spawns detected.</div>`);
}

function openLint() {
  $('lintModal').classList.remove('hidden');
  renderLintResults(runMapLint());
}

function focusLintObject(idx) {
  if (!map.objects[idx]) return;
  const cat = map.objects[idx].prefab.split('.')[0];
  if (layerVisibility[cat] === false) {
    layerVisibility[cat] = true;
    applyLayerVisibility();
  }
  selection = new Set([idx]);
  selectedHandle = null;
  const c = objectCenter(map.objects[idx]);
  panX = c.x; panZ = c.z;
  camTargetY = 0;
  updateCamera();
  refreshSelectionOutline();
  refreshInspector();
  updateStatus();
}

// ---------------------------------------------------------------- heightmap editor link
function openTerrainEditor() {
  if (dirty) {
    if (!confirm('Save the current draft before opening the heightmap editor?')) return;
    if (!saveCurrent()) return;
  }
  window.open(`./terrain.html?map=${encodeURIComponent(currentMapId)}&draft=1`, '_blank', 'noopener');
}

// ---------------------------------------------------------------- pointer events
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  canvas.setPointerCapture(e.pointerId);
  if (e.button === 2 && !e.shiftKey) {
    orbitState = { lastX: e.clientX, lastY: e.clientY };
    canvas.classList.add('orbiting');
    e.preventDefault();
    return;
  }
  if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceHeld)) {
    panState = { lastX: e.clientX, lastY: e.clientY };
    canvas.classList.add('panning');
    e.preventDefault();
    return;
  }
  if (e.button !== 0) return;
  if (tool === 'draw') {
    const w = eventWorld(e);
    pointerWorld = w;
    if (drawMode === 'wallpath') {
      handlePathDrawClick(w, !!e.shiftKey);
      e.preventDefault();
      return;
    }
    const sx = clamp(snapValue(w.x), map.bounds.minX, map.bounds.maxX);
    const sz = clamp(snapValue(w.z), map.bounds.minZ, map.bounds.maxZ);
    drawState = { mode: drawMode, start: { x: sx, z: sz, y: w.y ?? 0 }, cur: w, end: null };
    updateDrawPreview(w);
    e.preventDefault();
    return;
  }
  if (tool === 'scatter') {
    const w = eventWorld(e);
    pointerWorld = w;
    if (!scatterPrefab) {
      showToast('Scatter: select an object, then click "Use selected prefab" in the Scatter panel', true);
      return;
    }
    scatterState = { added: [], points: [], lastStamp: null };
    clearScatterMarkers();
    scatterStampAt(w.x, w.z);
    scatterState.lastStamp = { x: w.x, z: w.z };
    e.preventDefault();
    return;
  }
  if (tool === 'terrain') {
    if (ensureTerrain()) rebuildWorld();
    const w = eventWorld(e);
    pointerWorld = w;
    terrainState = { x: w.x, z: w.z, flattenTarget: rawTerrainH(w.x, w.z), dirty: false };
    updateBrushRing(w);
    e.preventDefault();
    return;
  }
  if (tool === 'paint') {
    startPaint(e);
    e.preventDefault();
    return;
  }
  const hit = pickAt(e);
  if (hit?.handle && (hit.handle.kind === 'pathNode' || hit.handle.kind === 'pathMid')) {
    if (hit.handle.kind === 'pathNode' && e.altKey) {
      const o = map.objects[hit.handle.mapIndex];
      if (o && Array.isArray(o.points) && o.points.length > 2) {
        o.points.splice(hit.handle.nodeIndex, 1);
        if (o.points.length < 3) o.closed = false;
        rebuildWorld();
        refreshInspector();
        pushHistory('Delete wall path node');
        showToast('Removed path node');
      } else {
        showToast('A wall path needs at least 2 nodes', true);
      }
      e.preventDefault();
      return;
    }
    selection = new Set([hit.handle.mapIndex]);
    selectedHandle = null;
    startPathNodeDrag(e, hit.handle);
    e.preventDefault();
    return;
  }
  if (hit?.handle) {
    selection.clear();
    selectedHandle = hit.handle;
    refreshSelectionOutline();
    refreshInspector();
    updateStatus();
    startHandleDrag(e, hit.handle);
  } else if (hit && hit.mapIndex !== undefined) {
    const idx = hit.mapIndex;
    if (e.shiftKey) {
      if (selection.has(idx)) selection.delete(idx);
      else selection.add(idx);
      selectedHandle = null;
      refreshSelectionOutline(); refreshInspector(); updateStatus();
    } else {
      if (!selection.has(idx)) { selection.clear(); selection.add(idx); }
      selectedHandle = null;
      refreshSelectionOutline(); refreshInspector(); updateStatus();
      startObjectDrag(e);
    }
  } else {
    // Left-drag on empty space starts a screen-space box selection.
    boxSelectState = {
      startX: e.clientX, startY: e.clientY,
      curX: e.clientX, curY: e.clientY,
      additive: e.shiftKey,
      moved: false,
    };
    updateBoxSelectOverlay();
  }
  e.preventDefault();
});

canvas.addEventListener('pointermove', (e) => {
  const w = eventWorld(e);
  pointerWorld = w;
  if (terrainState) { terrainState.x = w.x; terrainState.z = w.z; }
  if (boxSelectState) {
    boxSelectState.curX = e.clientX;
    boxSelectState.curY = e.clientY;
    if (Math.hypot(boxSelectState.curX - boxSelectState.startX, boxSelectState.curY - boxSelectState.startY) > 4) {
      boxSelectState.moved = true;
    }
    updateBoxSelectOverlay();
    return;
  }
  if (orbitState) {
    const dx = e.clientX - orbitState.lastX, dy = e.clientY - orbitState.lastY;
    orbitState.lastX = e.clientX; orbitState.lastY = e.clientY;
    camYaw -= dx * 0.0065;
    camPitch = clamp(camPitch + dy * 0.0065, 0.1, 1.5);
    topView = false;
    const btn = $('viewBtn');
    if (btn) btn.textContent = 'Top';
    updateCamera();
    return;
  }
  if (panState) {
    const dx = e.clientX - panState.lastX, dy = e.clientY - panState.lastY;
    panState.lastX = e.clientX; panState.lastY = e.clientY;
    const h = viewport.clientHeight || 1;
    const worldPerPx = (2 * camDist * Math.tan(rad(EDITOR_FOV) / 2)) / h;
    const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
    const dxz = Math.sin(camYaw), dzz = Math.cos(camYaw);
    panX -= (rx * dx + dxz * dy) * worldPerPx;
    panZ -= (rz * dx + dzz * dy) * worldPerPx;
    updateCamera();
    return;
  }
  if (!dragState && !paintState) {
    const b = map?.bounds;
    if (b && w.x >= b.minX && w.x <= b.maxX && w.z >= b.minZ && w.z <= b.maxZ) {
      const thTxt = map?.terrain ? ` · h ${rawTerrainH(w.x, w.z).toFixed(2)}` : '';
      statusCursor.textContent = `x ${w.x.toFixed(2)} · z ${w.z.toFixed(2)}${thTxt}`;
    } else {
      statusCursor.textContent = 'outside map bounds';
    }
  }
  if (pathDrawState) {
    updatePathDrawPreview(w, !!e.shiftKey);
    updateCursorStatusExt(w);
    return;
  }
  if (drawState) {
    drawState.cur = w;
    updateDrawPreview(w);
    updateCursorStatusExt(w);
    return;
  }
  if (scatterState) {
    const spacing = Math.max(0.45, scatterBrush.size * 0.18);
    const ls = scatterState.lastStamp;
    if (!ls || Math.hypot(w.x - ls.x, w.z - ls.z) >= spacing) {
      scatterStampAt(w.x, w.z);
      scatterState.lastStamp = { x: w.x, z: w.z };
    }
    updateBrushRing(w);
    updateCursorStatusExt(w);
    return;
  }
  updateBrushRing(w);
  if (paintState) { movePaint(e); return; }
  if (dragState) { updateDrag(e); return; }
});

function updateCursorStatusExt(w) {
  const b = map?.bounds;
  if (b && w.x >= b.minX && w.x <= b.maxX && w.z >= b.minZ && w.z <= b.maxZ) {
    const thTxt = map?.terrain ? ` · h ${rawTerrainH(w.x, w.z).toFixed(2)}` : '';
    statusCursor.textContent = `x ${w.x.toFixed(2)} · z ${w.z.toFixed(2)}${thTxt}`;
  } else statusCursor.textContent = 'outside map bounds';
}

function finishPointer(e) {
  try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  if (boxSelectState) {
    const bs = boxSelectState;
    boxSelectState = null;
    if (selectBoxEl) selectBoxEl.classList.add('hidden');
    if (bs.moved) {
      const picked = objectsInScreenRect(bs.startX, bs.startY, bs.curX, bs.curY);
      if (!bs.additive) selection.clear();
      for (const i of picked) {
        if (bs.additive && selection.has(i)) continue; // Shift+drag adds
        selection.add(i);
      }
      selectedHandle = null;
    } else if (!bs.additive) {
      selection.clear();
      selectedHandle = null;
    }
    refreshSelectionOutline(); refreshInspector(); updateStatus();
  }
  if (terrainState) {
    const st = terrainState;
    terrainState = null;
    if (st.dirty && map.terrain) {
      map.terrain.heights = map.terrain.heights.map(v => Math.round(v * 1000) / 1000);
      rebuildWorld();
      refreshInspector();
      pushHistory('Sculpt terrain');
    }
  }
  if (panState) {
    panState = null;
    canvas.classList.remove('panning');
  }
  if (orbitState) {
    orbitState = null;
    canvas.classList.remove('orbiting');
  }
  if (drawState) finishDraw();
  if (scatterState) finishScatter();
  if (paintState) endPaint();
  if (dragState) endDrag();
}
canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);
canvas.addEventListener('pointerleave', () => { brushGroup.visible = false; });

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = Math.exp(e.deltaY * 0.0011);
  const nextDist = clamp(camDist * factor, 2.5, 900);
  const actual = nextDist / camDist;
  const w = eventWorld(e);
  panX += (w.x - panX) * (1 - actual);
  panZ += (w.z - panZ) * (1 - actual);
  camDist = nextDist;
  updateCamera();
}, { passive: false });

// palette drag/drop
viewport.addEventListener('dragover', (e) => {
  if (!paletteDragActive && !e.dataTransfer?.types?.includes('text/plain')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  $('dropHint').classList.remove('hidden');
  const prefabId = document.body.dataset.draggingPrefab;
  if (prefabId && catalogIndex[prefabId]) updateGhost(eventWorld(e), prefabId);
});
viewport.addEventListener('dragleave', (e) => {
  if (!viewport.contains(e.relatedTarget)) {
    $('dropHint').classList.add('hidden');
    hideGhost();
  }
});
viewport.addEventListener('drop', (e) => {
  e.preventDefault();
  $('dropHint').classList.add('hidden');
  hideGhost();
  paletteDragActive = false;
  const prefabId = e.dataTransfer.getData('text/plain') || document.body.dataset.draggingPrefab;
  if (!prefabId || !catalogIndex[prefabId]) return;
  const w = eventWorld(e);
  const x = clamp(snapValue(w.x), map.bounds.minX, map.bounds.maxX);
  const z = clamp(snapValue(w.z), map.bounds.minZ, map.bounds.maxZ);
  addPrefabAt(prefabId, x, z, true);
});

// ---------------------------------------------------------------- keyboard
function isTypingTarget(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file'].includes(t);
  }
  return false;
}
function wasdKeyFromEvent(e) {
  if (e.code === 'KeyW') return 'w';
  if (e.code === 'KeyA') return 'a';
  if (e.code === 'KeyS') return 's';
  if (e.code === 'KeyD') return 'd';
  const k = (e.key || '').toLowerCase();
  return ['w', 'a', 's', 'd'].includes(k) ? k : null;
}
window.addEventListener('keydown', (e) => {
  const typing = isTypingTarget(e.target);
  if (e.code === 'Space' && !typing) {
    spaceHeld = true;
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    if (!$('helpModal').classList.contains('hidden')) { $('helpModal').classList.add('hidden'); return; }
    if (!$('lintModal').classList.contains('hidden')) { $('lintModal').classList.add('hidden'); return; }
    if (typing || (e.target && e.target.tagName === 'SELECT')) { e.target.blur(); return; }
    if (pathDrawState) { cancelPathDraw(); return; }
    if (drawState) { drawState = null; drawRoot.visible = false; return; }
    if (scatterState) { finishScatter(); return; }
    if (interiorFocus) { exitInteriorFocus(); return; }
    selection.clear(); selectedHandle = null;
    refreshSelectionOutline(); refreshInspector(); updateStatus();
    return;
  }
  if (typing) return;
  shiftHeld = !!e.shiftKey;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveCurrent(); return; }
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
  if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelection(); return; }
  if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClipboard(); return; }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    selection = new Set(map.objects.map((_, i) => i));
    selectedHandle = null;
    refreshSelectionOutline(); refreshInspector(); updateStatus();
    return;
  }
  if (e.key === 'Enter' && pathDrawState) {
    e.preventDefault();
    if (pathDrawState.points.length >= 2) commitPathDraw(false);
    else cancelPathDraw();
    return;
  }
  if (e.key === 'Backspace' && pathDrawState) {
    e.preventDefault();
    if (pathDrawState.points.length > 1) {
      pathDrawState.points.pop();
      updatePathDrawPreview(pointerWorld, shiftHeld);
    } else {
      cancelPathDraw();
    }
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
  const wasd = !mod ? wasdKeyFromEvent(e) : null;
  if (wasd) {
    if (e.target && e.target.tagName === 'SELECT') e.target.blur();
    moveKeys.add(wasd);
    e.preventDefault();
    return;
  }
  if (e.key === 'q' || e.key === 'Q') { if (e.altKey) rotateSelectionAroundPivot(1); else rotateSelection(1); e.preventDefault(); return; }
  if (e.key === 'e' || e.key === 'E') { if (e.altKey) rotateSelectionAroundPivot(-1); else rotateSelection(-1); e.preventDefault(); return; }
  if (e.key === 'v' || e.key === 'V') { setTool('select'); return; }
  if (e.key === 'b' || e.key === 'B') { setTool('draw'); return; }
  if (e.key === 'n' || e.key === 'N') { setTool('scatter'); return; }
  if (e.key === 'p' || e.key === 'P') { setTool('paint'); return; }
  if (e.key === 'r' || e.key === 'R') { setTool('terrain'); return; }
  if (e.key === 'g' || e.key === 'G') {
    showGrid = !showGrid;
    $('gridToggle').checked = showGrid;
    gridGroup.visible = showGrid;
    return;
  }
  if (e.key === 'l' || e.key === 'L') {
    setShowLedges(!showLedges);
    return;
  }
  if (e.key === 'f' || e.key === 'F') { fitView(); return; }
  if (e.key === 't' || e.key === 'T') { toggleTopView(); return; }
  if (e.key === 'i' || e.key === 'I') {
    if (interiorFocus) exitInteriorFocus();
    else if (selection.size === 1) enterInteriorFocus([...selection][0]);
    else showToast('Select a hollow building to edit its interior', true);
    return;
  }
  if (e.key === 'PageUp' || e.key === 'PageDown') {
    e.preventDefault();
    camTargetY += e.key === 'PageUp' ? 1 : -1;
    camTargetY = clamp(camTargetY, -8, 60);
    updateCamera();
    return;
  }
  if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
    $('helpModal').classList.toggle('hidden');
    return;
  }
  if (e.key === '[' || e.key === ']') {
    const delta = e.key === ']' ? 1 : -1;
    if (tool === 'scatter') {
      scatterBrush.size = clamp(round3(scatterBrush.size + delta), 1, 40);
      $('scatterSize').value = scatterBrush.size;
      $('scatterSizeVal').textContent = `${scatterBrush.size.toFixed(1)} m`;
    } else if (tool === 'terrain') {
      terrainBrush.size = clamp(round3(terrainBrush.size + delta * 1.5), 1, 24);
      $('terrainSize').value = terrainBrush.size;
      $('terrainSizeVal').textContent = `${terrainBrush.size.toFixed(1)} m`;
    } else {
      brush.size = clamp(round3(brush.size + delta * 0.4), 0.5, 12);
      $('brushSize').value = brush.size;
      $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`;
    }
    updateBrushRing(pointerWorld);
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    const step = snapToGrid ? gridSize : 0.5;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dz = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (selection.size || selectedHandle) {
      nudgeSelection(dx, dz);
    } else {
      panX += dx * 3; panZ += dz * 3;
      updateCamera();
    }
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') spaceHeld = false;
  shiftHeld = !!e.shiftKey;
  const wasd = wasdKeyFromEvent(e);
  if (wasd) moveKeys.delete(wasd);
  moveKeys.delete((e.key || '').toLowerCase());
});
window.addEventListener('blur', () => { spaceHeld = false; shiftHeld = false; moveKeys.clear(); });

// ---------------------------------------------------------------- tool / topbar UI
function setTool(next) {
  tool = ['paint', 'terrain', 'draw', 'scatter'].includes(next) ? next : 'select';
  $('toolSelect').classList.toggle('active', tool === 'select');
  $('toolDraw').classList.toggle('active', tool === 'draw');
  $('toolScatter').classList.toggle('active', tool === 'scatter');
  $('toolPaint').classList.toggle('active', tool === 'paint');
  $('toolTerrain').classList.toggle('active', tool === 'terrain');
  $('drawPanel').classList.toggle('hidden', tool !== 'draw');
  $('scatterPanel').classList.toggle('hidden', tool !== 'scatter');
  $('brushPanel').classList.toggle('hidden', tool !== 'paint');
  $('terrainPanel').classList.toggle('hidden', tool !== 'terrain');
  canvas.classList.toggle('tool-paint', tool === 'paint');
  canvas.classList.toggle('tool-terrain', tool === 'terrain');
  canvas.classList.toggle('tool-scatter', tool === 'scatter');
  if (pathDrawState) {
    if (pathDrawState.points.length >= 2) commitPathDraw(false);
    else clearPathDrawPreview();
    pathDrawState = null;
  }
  if (drawState) { drawState = null; if (drawRoot) drawRoot.visible = false; }
  if (tool === 'draw') updateDrawPanelUI();
  if (scatterState) finishScatter();
  if (tool !== 'paint' && tool !== 'terrain' && tool !== 'scatter') brushGroup.visible = false;
  else updateBrushRing(pointerWorld);
}

$('toolSelect').addEventListener('click', () => setTool('select'));
$('toolDraw').addEventListener('click', () => setTool('draw'));
$('toolScatter').addEventListener('click', () => setTool('scatter'));
$('toolPaint').addEventListener('click', () => setTool('paint'));
$('toolTerrain').addEventListener('click', () => setTool('terrain'));
const DRAW_MODES = ['wallpath', 'wall', 'fence', 'tightrope', 'ledge', 'noclmb', 'paintline'];
for (const m of DRAW_MODES) {
  $('draw_' + m).addEventListener('click', () => {
    if (pathDrawState) {
      if (pathDrawState.points.length >= 2) commitPathDraw(false);
      else clearPathDrawPreview();
      pathDrawState = null;
    }
    drawMode = m;
    for (const k of DRAW_MODES) $('draw_' + k).classList.toggle('active', k === m);
    updateDrawPanelUI();
    if ((m === 'ledge' || m === 'noclmb') && !showLedges) setShowLedges(true);
    showToast(`Draw mode: ${m === 'noclmb' ? 'no-climb' : m === 'wallpath' ? 'wall path' : m}`);
  });
}
$('drawPathStyle')?.addEventListener('change', (e) => {
  drawPathStyle = WALL_PATH_STYLES[e.target.value] ? e.target.value : 'stone';
  if (pathDrawState) pathDrawState.style = drawPathStyle;
  e.target.blur();
});
$('scatterUseSelected').addEventListener('click', () => {
  if (selection.size === 1) {
    const o = map.objects[[...selection][0]];
    if (o) setScatterPrefab(o.prefab);
  } else showToast('Select exactly one object to use as the scatter prefab', true);
});
$('scatterClearPrefab').addEventListener('click', () => setScatterPrefab(null));
$('scatterSize').addEventListener('input', (e) => {
  scatterBrush.size = parseFloat(e.target.value) || 6;
  $('scatterSizeVal').textContent = `${scatterBrush.size.toFixed(1)} m`;
  if (tool === 'scatter') updateBrushRing(pointerWorld);
});
$('scatterDensity').addEventListener('input', (e) => {
  scatterBrush.density = parseFloat(e.target.value) || 0.45;
  $('scatterDensityVal').textContent = scatterBrush.density.toFixed(2);
});
$('scatterRot').addEventListener('change', (e) => { scatterBrush.randomRotation = e.target.checked; });
$('scatterScale').addEventListener('change', (e) => { scatterBrush.randomScale = e.target.checked; });
$('pivotLBtn').addEventListener('click', () => rotateSelectionAroundPivot(1));
$('pivotRBtn').addEventListener('click', () => rotateSelectionAroundPivot(-1));
$('lintBtn').addEventListener('click', openLint);
$('lintCloseBtn').addEventListener('click', () => $('lintModal').classList.add('hidden'));
$('lintRunBtn').addEventListener('click', () => renderLintResults(runMapLint()));
$('lintModal').addEventListener('click', (e) => { if (e.target === $('lintModal')) $('lintModal').classList.add('hidden'); });
$('lintBody').addEventListener('click', (e) => {
  const btn = e.target instanceof HTMLElement ? e.target.closest('button') : null;
  if (!btn) return;
  $('lintModal').classList.add('hidden');
  if (btn.dataset.lintObject !== undefined) focusLintObject(parseInt(btn.dataset.lintObject, 10));
  else if (btn.dataset.lintZombie !== undefined) {
    const i = parseInt(btn.dataset.lintZombie, 10);
    selection.clear(); selectedHandle = { kind: 'zombie', index: i };
    refreshSelectionOutline(); refreshInspector(); updateStatus();
  } else if (btn.dataset.lintPlayer !== undefined) {
    selection.clear(); selectedHandle = { kind: 'playerSpawn' };
    refreshSelectionOutline(); refreshInspector(); updateStatus();
  }
});
$('terrainEditorBtn').addEventListener('click', openTerrainEditor);
for (const id of ['raise', 'lower', 'smooth', 'flatten']) {
  $(`terrain_${id}`).addEventListener('click', () => {
    terrainBrush.mode = id;
    for (const m of ['raise', 'lower', 'smooth', 'flatten']) {
      $(`terrain_${m}`).classList.toggle('active', m === id);
    }
    updateBrushRing(pointerWorld);
  });
}
$('terrainSize').addEventListener('input', (e) => {
  terrainBrush.size = parseFloat(e.target.value) || 6;
  $('terrainSizeVal').textContent = `${terrainBrush.size.toFixed(1)} m`;
  updateBrushRing(pointerWorld);
});
$('terrainStrength').addEventListener('input', (e) => {
  terrainBrush.strength = parseFloat(e.target.value) || 3;
  $('terrainStrengthVal').textContent = `${terrainBrush.strength.toFixed(1)} m/s`;
});
$('clearTerrainBtn').addEventListener('click', clearTerrain);
$('rotLBtn').addEventListener('click', () => rotateSelection(1));
$('rotRBtn').addEventListener('click', () => rotateSelection(-1));
$('dupBtn').addEventListener('click', duplicateSelection);
$('delBtn').addEventListener('click', deleteSelection);
$('fitBtn').addEventListener('click', fitView);
$('viewBtn').addEventListener('click', () => toggleTopView());
$('exitFocusBtn').addEventListener('click', () => exitInteriorFocus());

$('gridToggle').addEventListener('change', (e) => {
  showGrid = e.target.checked;
  gridGroup.visible = showGrid;
});
$('ledgesToggle').addEventListener('change', (e) => {
  setShowLedges(e.target.checked);
});
$('neighborsToggle').addEventListener('change', (e) => {
  setShowNeighbors(e.target.checked);
});
$('snapToggle').addEventListener('change', (e) => { snapToGrid = e.target.checked; });
$('gridSizeSelect').addEventListener('change', (e) => {
  gridSize = parseFloat(e.target.value) || 0.5;
  buildGrid();
});
$('rotSnapSelect').addEventListener('change', (e) => { rotSnapDeg = parseFloat(e.target.value) || 15; });

$('brushSize').addEventListener('input', (e) => {
  brush.size = parseFloat(e.target.value);
  $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`;
  updateBrushRing(pointerWorld);
});
$('brushOpacity').addEventListener('input', (e) => {
  brush.opacity = parseFloat(e.target.value);
  $('brushOpacityVal').textContent = `${Math.round(brush.opacity * 100)}%`;
});
$('clearPaintBtn').addEventListener('click', clearGroundPaint);

$('mapSelect').addEventListener('change', (e) => {
  const next = e.target.value;
  e.target.blur();
  if (dirty && !confirm(`Discard unsaved edits to "${currentMapId}" and load "${next}"?`)) {
    refreshMapSelect();
    return;
  }
  loadMap(next);
});
$('newMapBtn').addEventListener('click', newMap);
$('revertBtn').addEventListener('click', revertMap);
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
$('saveBtn').addEventListener('click', saveCurrent);
$('exportJsBtn').addEventListener('click', exportJs);
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => importText(String(reader.result || ''), file.name);
  reader.readAsText(file);
  e.target.value = '';
});
$('playBtn').addEventListener('click', playMap);
$('playWorldBtn').addEventListener('click', playWorld);

$('helpBtn').addEventListener('click', () => $('helpModal').classList.remove('hidden'));
$('helpCloseBtn').addEventListener('click', () => $('helpModal').classList.add('hidden'));
$('helpModal').addEventListener('click', (e) => { if (e.target === $('helpModal')) $('helpModal').classList.add('hidden'); });

paletteSearch.addEventListener('input', filterPalette);

window.addEventListener('beforeunload', (e) => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------- render loop / init
let lastFrameT = performance.now();
function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min(0.05, Math.max(0, (now - lastFrameT) / 1000));
  lastFrameT = now;
  if (moveKeys.size) {
    const speed = clamp(camDist * 0.28, 6, 60) * (shiftHeld ? 2.2 : 1);
    const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
    const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
    let mx = 0, mz = 0;
    if (moveKeys.has('w')) { mx += fx; mz += fz; }
    if (moveKeys.has('s')) { mx -= fx; mz -= fz; }
    if (moveKeys.has('d')) { mx += rx; mz += rz; }
    if (moveKeys.has('a')) { mx -= rx; mz -= rz; }
    const len = Math.hypot(mx, mz);
    if (len > 1e-5) {
      panX += (mx / len) * speed * dt;
      panZ += (mz / len) * speed * dt;
      updateCamera();
    }
  }
  if (terrainState) { applyTerrainBrush(dt); editorNeedsRender = true; }
  if (interiorFocus) { updateInteriorFocusCutaway(); editorNeedsRender = true; }
  if (paintDirty && paintTexture) {
    paintTexture.needsUpdate = true;
    paintDirty = false;
    editorNeedsRender = true;
  }
  if (dragState || drawState || paintState || scatterState || orbitState || panState || boxSelectState || moveKeys.size) {
    editorNeedsRender = true;
  }
  // Render immediately whenever active/dirty, plus gentle 4 Hz safety refresh
  // while idle so laptop fans stay quiet without ever showing a stale frame.
  if (editorNeedsRender || now - lastRenderT > 250) {
    editorNeedsRender = false;
    lastRenderT = now;
    renderer.render(scene, camera);
  }
}

function resizeObserverInit() {
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => resize()).observe(viewport);
  }
  window.addEventListener('resize', resize);
}

function init() {
  setupBrushSwatches();
  initDrawPreview();
  resizeObserverInit();
  resize();
  loadMap(currentMapId, { silent: true });
  buildPalette();
  refreshMapSelect();
  refreshInspector();
  setTool('select');
  updateTopbar();
  updateStatus();
  animate();
}

window.__editor = {
  get map() { return map; },
  get world() { return world; },
  get selection() { return selection; },
  get currentMapId() { return currentMapId; },
  get historyInfo() { return { index: historyIdx, length: history.length, dirty }; },
  addPrefabAt, rotateSelection, translateObject, rotateObject, objectCenter,
  undo, redo, saveCurrent, loadMap, setTool, rebuildWorld, refreshInspector,
  playMap, playWorld, connectNeighborCell, unlinkNeighborCell, jumpToNeighborCell,
  rebuildNeighborsOverlay, setShowNeighbors, convertSelectedToWallPath, startExtendWallPath,
  rebuildPathHandles, commitPathDraw, cancelPathDraw,
  fitView, exportJs, exportJson, importText, clearGroundPaint,
  copySelection, pasteClipboard, rotateSelectionAroundPivot, runMapLint, openLint,
  setScatterPrefab, setDrawMode: (m) => { drawMode = m; }, drawModeGet: () => drawMode,
  prefabFootprint, scatterCanPlace, scatterStampAt, finishScatter,
  get drawState() { return drawState; }, get scatterState() { return scatterState; },
  get clipboard() { return clipboard; }, get scatterPrefab() { return scatterPrefab; },
  get layerVisibility() { return layerVisibility; },
  brush, terrainBrush, scatterBrush, toggleTopView, clearTerrain, enterInteriorFocus, exitInteriorFocus,
  get interiorFocus() { return interiorFocus; }, get camera() { return camera; }, get scene() { return scene; },
  get viewState() { return { panX, panZ, camYaw, camPitch, camDist, topView }; },
  get container() { return container; },
  get paintState() { return paintState; },
};

init();
