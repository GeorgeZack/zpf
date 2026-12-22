// ZPF Heightmap / Terrain Editor
// Dedicated 2D heightfield authoring page: PNG import/export, advanced sculpt
// brushes (raise/lower/smooth/flatten/noise/terrace/erode/grade line),
// contour + hillshade preview, tunnel footprint overlay and terrain texture
// painting stored in map.groundPaint (draped over terrain in-game).

import {
  MAPS, normalizeMapId, resolveBuiltinMapId,
  loadDraftMap, saveDraftMap, deleteDraftMap, listDraftMapIds,
} from './map.js';
import {
  GROUND_TEXTURE_INFO, texturePreviewDataUrl, renderGroundPaint,
  drawPaintDab, paintRect,
} from './ground-paint.js';

// ---------------------------------------------------------------- utilities
const $ = (id) => document.getElementById(id);
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round3 = (n) => Math.round(n * 1000) / 1000;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TERRAIN_MIN = -16, TERRAIN_MAX = 48;
const forceDraftFromUrl = new URLSearchParams(location.search).get('draft') === '1';

let toastTimer = 0;
function showToast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 3400 : 2200);
}

function downloadFile(filename, textOrUrl, mime, isUrl = false) {
  const a = document.createElement('a');
  a.download = filename;
  let url = textOrUrl;
  if (!isUrl) {
    const blob = new Blob([textOrUrl], { type: mime || 'application/octet-stream' });
    url = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  a.href = url;
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------------------------------------------------------------- DOM
const canvas = $('terrainCanvas');
const viewport = $('viewport');
const mapSelect = $('mapSelect');
const saveStateEl = $('saveState');
const statusCursor = $('statusCursor');
const statusStats = $('statusStats');
const statusZoom = $('statusZoom');
const terrainInfoEl = $('terrainInfo');

// ---------------------------------------------------------------- state
let currentMapId = normalizeMapId(new URLSearchParams(location.search).get('map') || 'market-town');
let map = null;
let terrain = null;
let savedSnapshot = '';
let dirty = false;

let tool = 'sculpt';
let brushMode = 'raise';
const brush = { size: 8, strength: 3.5, falloff: 0.6, terraceStep: 1 };
const paintBrush = { tex: 'dirt', size: 3, opacity: 0.85 };

let view = { cx: 0, cz: 0, scale: 4, w: 800, h: 600 };
let pointerWorld = { x: 0, z: 0 };
let pointerInside = false;
let spaceHeld = false;
const moveKeys = new Set();

let history = [];
let historyIdx = -1;

let sculptState = null;
let gradeState = null;
let paintState = null;
let panState = null;
let lastFrame = 0;

let rasterCanvas = null;
let rasterDirty = true;
let contoursDirty = true;
let contours = { minor: [], major: [] };
let paintCanvas = null;
let renderDirty = true;
let showContours = true, showHillshade = true, showGrid = true, showTunnels = true;
let displayMin = -4, displayMax = 12;
let contourStep = 2;

// ---------------------------------------------------------------- map shape / drafts
function ensureMapShape(m) {
  if (!Array.isArray(m.objects)) m.objects = [];
  if (!Array.isArray(m.zombieSpawns)) m.zombieSpawns = [];
  if (!m.bounds) m.bounds = { minX: -30, maxX: 30, minZ: -24, maxZ: 34 };
  if (!m.playerSpawn) m.playerSpawn = { x: 0, z: 8, yaw: 0 };
  if (!m.groundPaint) m.groundPaint = { strokes: [] };
  if (!Array.isArray(m.groundPaint.strokes)) m.groundPaint.strokes = [];
  return m;
}

function ensureTerrain() {
  if (terrain && Array.isArray(terrain.heights) && terrain.nx > 1 && terrain.nz > 1) {
    if (terrain.heights.length !== terrain.nx * terrain.nz) {
      const old = terrain.heights;
      terrain.heights = new Array(terrain.nx * terrain.nz).fill(0);
      for (let i = 0; i < Math.min(old.length, terrain.heights.length); i++) terrain.heights[i] = Number.isFinite(old[i]) ? old[i] : 0;
    }
    return terrain;
  }
  const b = map.bounds;
  const cell = 1;
  const nx = Math.max(2, Math.round((b.maxX - b.minX) / cell) + 1);
  const nz = Math.max(2, Math.round((b.maxZ - b.minZ) / cell) + 1);
  terrain = {
    minX: b.minX, minZ: b.minZ,
    maxX: b.minX + (nx - 1) * cell, maxZ: b.minZ + (nz - 1) * cell,
    nx, nz, cell, heights: new Array(nx * nz).fill(0),
  };
  map.terrain = terrain;
  return terrain;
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
    opts.push({ id, label: `${id} — ${m?.name || id}${valid ? '  (draft)' : stale ? '  (older draft ignored)' : '  (built-in)'}` });
  }
  for (const id of custom) {
    const m = loadDraftMap(id);
    opts.push({ id, label: `${id} — ${m?.name || id}  (custom draft)` });
  }
  if (!opts.some((o) => o.id === currentMapId)) opts.push({ id: currentMapId, label: currentMapId });
  mapSelect.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.id)}"${o.id === currentMapId ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

function snapshotString() {
  return JSON.stringify({ terrain: terrain ? { ...terrain, heights: terrain.heights } : null, strokes: map?.groundPaint?.strokes || [] });
}

function updateSaveState() {
  dirty = snapshotString() !== savedSnapshot;
  saveStateEl.textContent = dirty ? '● Unsaved' : 'Saved';
  saveStateEl.classList.toggle('dirty', dirty);
  saveStateEl.classList.toggle('saved', !dirty);
  $('undoBtn').disabled = historyIdx <= 0;
  $('redoBtn').disabled = historyIdx >= history.length - 1;
}

function snapState() {
  return { terrain: terrain ? { ...terrain, heights: terrain.heights.slice() } : null, strokes: clone(map.groundPaint?.strokes || []) };
}

function applySnapshot(snap) {
  if (!snap) return;
  if (snap.terrain) {
    terrain = { ...snap.terrain, heights: snap.terrain.heights.slice() };
    map.terrain = terrain;
  }
  map.groundPaint = map.groundPaint || { strokes: [] };
  map.groundPaint.strokes = clone(snap.strokes || []);
  afterTerrainChange({ contours: true, paint: true, info: true });
}

function resetHistory() {
  history = [snapState()];
  historyIdx = 0;
  updateSaveState();
}

function pushHistory() {
  if (!terrain) return;
  history = history.slice(0, historyIdx + 1);
  history.push(snapState());
  if (history.length > 50) history.shift();
  historyIdx = history.length - 1;
  updateSaveState();
}

function undo() {
  if (historyIdx <= 0 || sculptState || paintState || gradeState) return;
  historyIdx--;
  applySnapshot(history[historyIdx]);
  updateSaveState();
  showToast('Undo');
}

function redo() {
  if (historyIdx >= history.length - 1 || sculptState || paintState || gradeState) return;
  historyIdx++;
  applySnapshot(history[historyIdx]);
  updateSaveState();
  showToast('Redo');
}

function loadMap(id, opts = {}) {
  const key = normalizeMapId(id);
  const builtin = resolveBuiltinMapId(key);
  const canonical = builtin || key;
  const draft = opts.preferDraft === false ? null : loadDraftMap(canonical);
  const forceDraft = opts.forceDraft ?? forceDraftFromUrl;
  const draftUsable = !!(draft && (!builtin || forceDraft || draft._baseRevision === MAPS[builtin].revision));
  let staleDraft = false;
  if (draftUsable) {
    map = ensureMapShape(clone(draft));
    delete map._baseRevision;
  } else if (builtin) {
    staleDraft = !!draft;
    map = ensureMapShape(clone(MAPS[builtin]));
  } else {
    map = ensureMapShape(clone(draft || makeBlankMap(canonical)));
  }
  currentMapId = canonical;
  terrain = map.terrain && Array.isArray(map.terrain.heights) ? map.terrain : null;
  const hadTerrain = !!terrain;
  ensureTerrain();
  map.terrain = terrain;
  savedSnapshot = snapshotString();
  if (!hadTerrain) showToast('Created a flat 1 m heightfield for this map');
  else if (staleDraft) showToast(`Loaded source: ${map.name} (ignored older local draft)`);
  resetHistory();
  view.cx = terrain.minX + (terrain.nx - 1) * terrain.cell / 2;
  view.cz = terrain.minZ + (terrain.nz - 1) * terrain.cell / 2;
  fitView();
  buildPaintCanvas();
  rasterDirty = contoursDirty = true;
  afterTerrainChange({ contours: true, paint: true, info: true });
  refreshMapSelect();
  updateSaveState();
  $('displayMin').value = displayMin;
  $('displayMax').value = displayMax;
  $('pngMin').value = displayMin;
  $('pngMax').value = displayMax;
}

function makeBlankMap(id) {
  return {
    name: id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    bounds: { minX: -30, maxX: 30, minZ: -24, maxZ: 34 },
    playerSpawn: { x: 0, z: 8, yaw: 0 },
    ground: { outerRadius: 90, outerRepeat: 32, base: { tex: 'cobble', x: 0, z: 5, w: 60, h: 58 }, overlays: [] },
    groundPaint: { strokes: [] },
    objects: [], zombieSpawns: [],
  };
}

function saveCurrent() {
  try {
    if (terrain) {
      terrain.heights = terrain.heights.map((v) => round3(Number.isFinite(v) ? v : 0));
      map.terrain = terrain;
    }
    const builtin = resolveBuiltinMapId(currentMapId);
    const saved = { ...map, _baseRevision: builtin ? MAPS[builtin].revision : undefined };
    saveDraftMap(currentMapId, saved);
    savedSnapshot = snapshotString();
    updateSaveState();
    refreshMapSelect();
    showToast(`Saved terrain draft: ${currentMapId}`);
    return true;
  } catch (err) {
    showToast('Save failed: ' + err.message, true);
    return false;
  }
}

function exportJs() {
  if (terrain) { terrain.heights = terrain.heights.map((v) => round3(Number.isFinite(v) ? v : 0)); map.terrain = terrain; }
  const constName = currentMapId === 'village' ? 'VILLAGE'
    : currentMapId === 'market-town' ? 'MARKET_TOWN'
      : 'MAP_' + currentMapId.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const out = { ...map };
  delete out._baseRevision;
  const header = `// ${map.name || currentMapId} — terrain updated with the ZPF heightmap editor.\n// Save as js/maps/${currentMapId}.js and register it in js/map.js, or keep the editor draft.\n`;
  downloadFile(`${currentMapId}.js`, header + `export const ${constName} = ${JSON.stringify(out, null, 2)};\n`, 'text/javascript');
  showToast(`Exported ${currentMapId}.js`);
}

function revertMap() {
  const builtin = resolveBuiltinMapId(currentMapId);
  if (builtin) {
    if (!confirm(`Delete the local draft and restore "${currentMapId}" from source?`)) return;
    deleteDraftMap(currentMapId);
    loadMap(currentMapId, { preferDraft: false });
  } else {
    const draft = loadDraftMap(currentMapId);
    if (!draft) { showToast('No saved draft to revert to', true); return; }
    if (!confirm(`Revert to the last saved draft of "${currentMapId}"?`)) return;
    loadMap(currentMapId, { preferDraft: true, forceDraft: true });
  }
}

function openLevelEditor() {
  if (!saveCurrent()) return;
  window.open(`./editor.html?map=${encodeURIComponent(currentMapId)}&draft=1`, '_blank', 'noopener');
}

function playMap() {
  if (!saveCurrent()) return;
  window.open(`./?map=${encodeURIComponent(currentMapId)}&draft=1`, '_blank', 'noopener');
}

// ---------------------------------------------------------------- sampling
function heightAtCell(ix, iz) {
  if (!terrain) return 0;
  ix = clamp(ix, 0, terrain.nx - 1); iz = clamp(iz, 0, terrain.nz - 1);
  const v = terrain.heights[iz * terrain.nx + ix];
  return Number.isFinite(v) ? v : 0;
}

function rawHeightAt(x, z) {
  if (!terrain) return 0;
  const { nx, nz, cell, minX, minZ, heights } = terrain;
  const fx = clamp((x - minX) / cell, 0, nx - 1);
  const fz = clamp((z - minZ) / cell, 0, nz - 1);
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const ix1 = Math.min(nx - 1, ix + 1), iz1 = Math.min(nz - 1, iz + 1);
  const tx = fx - ix, tz = fz - iz;
  const at = (a, b) => { const v = heights[b * nx + a]; return Number.isFinite(v) ? v : 0; };
  const h00 = at(ix, iz), h10 = at(ix1, iz), h01 = at(ix, iz1), h11 = at(ix1, iz1);
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

function slopeAtCell(ix, iz) {
  const c = terrain?.cell || 1;
  const dx = (heightAtCell(ix + 1, iz) - heightAtCell(ix - 1, iz)) / (2 * c);
  const dz = (heightAtCell(ix, iz + 1) - heightAtCell(ix, iz - 1)) / (2 * c);
  return Math.hypot(dx, dz);
}

function terrainStats() {
  if (!terrain) return { min: 0, max: 0, mean: 0, nonzero: 0, maxSlope: 0 };
  let min = Infinity, max = -Infinity, sum = 0, nonzero = 0, maxSlope = 0;
  for (const v of terrain.heights) {
    const h = Number.isFinite(v) ? v : 0;
    if (h < min) min = h; if (h > max) max = h; sum += h; if (Math.abs(h) > 0.001) nonzero++;
  }
  for (let iz = 0; iz < terrain.nz; iz += 2) for (let ix = 0; ix < terrain.nx; ix += 2) {
    const s = slopeAtCell(ix, iz); if (s > maxSlope) maxSlope = s;
  }
  return { min, max, mean: sum / terrain.heights.length, nonzero, maxSlope };
}

// ---------------------------------------------------------------- view / render
function fitView() {
  if (!terrain) return;
  const w = viewport.clientWidth || 1, h = viewport.clientHeight || 1;
  view.w = w; view.h = h;
  const bw = (terrain.nx - 1) * terrain.cell, bh = (terrain.nz - 1) * terrain.cell;
  view.scale = clamp(Math.min(w / Math.max(1, bw), h / Math.max(1, bh)) * 0.92, 0.4, 80);
  view.cx = terrain.minX + bw / 2;
  view.cz = terrain.minZ + bh / 2;
  statusZoom.textContent = `${view.scale.toFixed(1)} px/m`;
  renderDirty = true;
}

function w2s(x, z) {
  return { x: view.w / 2 + (x - view.cx) * view.scale, y: view.h / 2 + (z - view.cz) * view.scale };
}
function s2w(px, py) {
  return { x: view.cx + (px - view.w / 2) / view.scale, z: view.cz + (py - view.h / 2) / view.scale };
}

const RAMP = [
  [0.00, 63, 86, 64],
  [0.22, 96, 122, 74],
  [0.44, 140, 124, 88],
  [0.62, 143, 134, 119],
  [0.82, 184, 182, 175],
  [1.00, 240, 244, 248],
];
function rampColor(t) {
  t = clamp(t, 0, 1);
  for (let i = 1; i < RAMP.length; i++) {
    if (t <= RAMP[i][0]) {
      const a = RAMP[i - 1], b = RAMP[i];
      const k = (t - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
    }
  }
  return [240, 244, 248];
}

function buildRaster() {
  if (!terrain) return;
  const { nx, nz, cell, heights } = terrain;
  if (!rasterCanvas) rasterCanvas = document.createElement('canvas');
  if (rasterCanvas.width !== nx) rasterCanvas.width = nx;
  if (rasterCanvas.height !== nz) rasterCanvas.height = nz;
  const ctx = rasterCanvas.getContext('2d');
  const img = ctx.createImageData(nx, nz);
  const data = img.data;
  const span = Math.max(0.5, displayMax - displayMin);
  const lx = -0.55, ly = 0.55, lz = 0.62;
  const ll = Math.hypot(lx, ly, lz);
  const Lx = lx / ll, Ly = ly / ll, Lz = lz / ll;
  let p = 0;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = iz * nx + ix;
      const h = Number.isFinite(heights[idx]) ? heights[idx] : 0;
      let t = (h - displayMin) / span;
      if (!Number.isFinite(t)) t = 0.25;
      let [r, g, b] = rampColor(t);
      if (showHillshade) {
        const dx = (heightAtCell(ix + 1, iz) - heightAtCell(ix - 1, iz)) / (2 * cell);
        const dz = (heightAtCell(ix, iz + 1) - heightAtCell(ix, iz - 1)) / (2 * cell);
        const nlen = Math.hypot(dx, 1, dz);
        const nxv = -dx / nlen, nyv = 1 / nlen, nzv = -dz / nlen;
        const dot = clamp(nxv * Lx + nyv * Ly + nzv * Lz, 0, 1);
        const shade = 0.58 + 0.72 * dot;
        const sl = Math.hypot(dx, dz);
        if (sl > 0.85) {
          // subtle exposed-rock tint on steep ground (visual only)
          const k = clamp((sl - 0.85) * 0.5, 0, 0.45);
          r = r * (1 - k) + 132 * k; g = g * (1 - k) + 128 * k; b = b * (1 - k) + 118 * k;
        }
        r *= shade; g *= shade; b *= shade;
      }
      data[p++] = clamp(r, 0, 255);
      data[p++] = clamp(g, 0, 255);
      data[p++] = clamp(b, 0, 255);
      data[p++] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rasterDirty = false;
}

function buildContours() {
  contours = { minor: [], major: [] };
  if (!terrain) return;
  const { nx, nz, cell, minX, minZ, heights } = terrain;
  const step = Math.max(0.25, contourStep);
  const at = (ix, iz) => { const v = heights[iz * nx + ix]; return Number.isFinite(v) ? v : 0; };
  const cross = (x1, z1, h1, x2, z2, h2, level) => {
    const d = h2 - h1;
    const t = Math.abs(d) < 1e-9 ? 0.5 : clamp((level - h1) / d, 0, 1);
    return { x: x1 + (x2 - x1) * t, z: z1 + (z2 - z1) * t };
  };
  for (let iz = 0; iz < nz - 1; iz++) {
    const wz = minZ + iz * cell;
    for (let ix = 0; ix < nx - 1; ix++) {
      const wx = minX + ix * cell;
      const h00 = at(ix, iz), h10 = at(ix + 1, iz), h01 = at(ix, iz + 1), h11 = at(ix + 1, iz + 1);
      const cmin = Math.min(h00, h10, h01, h11), cmax = Math.max(h00, h10, h01, h11);
      if (cmax - cmin < 1e-5) continue;
      const l0 = Math.ceil(cmin / step) * step;
      for (let level = l0; level <= cmax + 1e-6; level += step) {
        if (level < cmin - 1e-6) continue;
        const pts = [];
        if ((h00 < level) !== (h10 < level)) pts.push(cross(wx, wz, h00, wx + cell, wz, h10, level));
        if ((h10 < level) !== (h11 < level)) pts.push(cross(wx + cell, wz, h10, wx + cell, wz + cell, h11, level));
        if ((h11 < level) !== (h01 < level)) pts.push(cross(wx + cell, wz + cell, h11, wx, wz + cell, h01, level));
        if ((h01 < level) !== (h00 < level)) pts.push(cross(wx, wz + cell, h01, wx, wz, h00, level));
        if (pts.length < 2) continue;
        const major = Math.abs(level / (step * 5) - Math.round(level / (step * 5))) < 1e-4;
        const arr = major ? contours.major : contours.minor;
        arr.push([pts[0].x, pts[0].z, pts[1].x, pts[1].z]);
        if (pts.length === 4) arr.push([pts[2].x, pts[2].z, pts[3].x, pts[3].z]);
      }
    }
  }
  contoursDirty = false;
}

function buildPaintCanvas() {
  map.groundPaint = map.groundPaint || { strokes: [] };
  if (!Array.isArray(map.groundPaint.strokes)) map.groundPaint.strokes = [];
  paintCanvas = renderGroundPaint(map, map.groundPaint.strokes, { maxDim: 1024 });
}

function afterTerrainChange(opts = {}) {
  if (opts.paint) buildPaintCanvas();
  if (opts.contours !== false) contoursDirty = true;
  rasterDirty = true;
  renderDirty = true;
  if (opts.info !== false) updateInfo();
  updateStatusStats();
}

function updateStatusStats() {
  if (!terrain) { statusStats.textContent = ''; return; }
  const st = terrainStats();
  statusStats.textContent = `${terrain.nx}×${terrain.nz} · h ${st.min.toFixed(1)}…${st.max.toFixed(1)} m · mean ${st.mean.toFixed(2)}`;
}

function drawGrid(ctx) {
  if (!terrain || !showGrid) return;
  const { nx, nz, cell, minX, minZ } = terrain;
  const pixelsPerCell = cell * view.scale;
  const lw = 1 / view.scale;
  ctx.lineWidth = lw;
  if (pixelsPerCell >= 5) {
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.beginPath();
    for (let ix = 0; ix < nx; ix += 1) { const x = minX + ix * cell; ctx.moveTo(x, minZ); ctx.lineTo(x, minZ + (nz - 1) * cell); }
    for (let iz = 0; iz < nz; iz += 1) { const z = minZ + iz * cell; ctx.moveTo(minX, z); ctx.lineTo(minX + (nx - 1) * cell, z); }
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  for (let ix = 0; ix < nx; ix += 5) { const x = minX + ix * cell; ctx.moveTo(x, minZ); ctx.lineTo(x, minZ + (nz - 1) * cell); }
  for (let iz = 0; iz < nz; iz += 5) { const z = minZ + iz * cell; ctx.moveTo(minX, z); ctx.lineTo(minX + (nx - 1) * cell, z); }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(176,113,255,0.65)';
  ctx.lineWidth = 1.5 / view.scale;
  ctx.strokeRect(minX, minZ, (nx - 1) * cell, (nz - 1) * cell);
}

function drawContours(ctx) {
  if (!terrain || !showContours) return;
  const lw = 1 / view.scale;
  if (contours.minor.length) {
    ctx.strokeStyle = 'rgba(24,22,18,0.28)';
    ctx.lineWidth = lw * 0.9;
    ctx.beginPath();
    for (const s of contours.minor) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
    ctx.stroke();
  }
  if (contours.major.length) {
    ctx.strokeStyle = 'rgba(20,18,14,0.55)';
    ctx.lineWidth = lw * 1.6;
    ctx.beginPath();
    for (const s of contours.major) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
    ctx.stroke();
  }
}

function drawTunnelOverlay(ctx) {
  if (!showTunnels || !map) return;
  const tunnels = map.objects.map((o, i) => ({ o, i })).filter(({ o }) => o.prefab.startsWith('tunnels.'));
  if (!tunnels.length) return;
  const lw = 1 / view.scale;
  for (const { o } of tunnels) {
    const w0 = (o.w ?? 3.2) + 0.84;
    const d0 = (o.prefab === 'tunnels.slopeDown' || o.prefab === 'tunnels.slopePortal')
      ? (o.len ?? 6) : (o.prefab === 'tunnels.straight' || o.prefab === 'tunnels.portal') ? (o.len ?? 6) : (o.d ?? o.w ?? 3.2) + 0.84;
    const ry = o.ry || 0;
    const c = Math.cos(ry), s = Math.sin(ry);
    const corners = [[-w0 / 2, -d0 / 2], [w0 / 2, -d0 / 2], [w0 / 2, d0 / 2], [-w0 / 2, d0 / 2]]
      .map(([lx, lz]) => [o.x + lx * c + lz * s, o.z - lx * s + lz * c]);
    ctx.fillStyle = 'rgba(255,170,60,0.16)';
    ctx.strokeStyle = 'rgba(255,190,90,0.85)';
    ctx.lineWidth = lw * 1.4;
    ctx.beginPath();
    corners.forEach(([x, z], k) => k ? ctx.lineTo(x, z) : ctx.moveTo(x, z));
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    if (o.prefab.includes('slope') || o.prefab.includes('portal')) {
      // mark the high (+Z local) end with a bright dot
      const hx = o.x + 0, hz = o.z + (o.len ?? 6) / 2 * Math.cos(ry);
      ctx.fillStyle = '#ffd28a';
      ctx.beginPath(); ctx.arc(hx, hz, 0.35, 0, 7); ctx.fill();
    }
  }
}

function drawBrushOverlay(ctx, cssW, cssH) {
  if (!pointerInside || !terrain) return;
  if (tool === 'sculpt' && brushMode === 'grade') {
    if (gradeState) {
      const a = w2s(gradeState.start.x, gradeState.start.z);
      const b = w2s(gradeState.end.x, gradeState.end.z);
      const r = Math.max(0.5, brush.size / 2) * view.scale;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,210,120,0.55)';
      ctx.lineWidth = r * 2;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = '#ffd27a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.restore();
      return;
    }
    const p = w2s(pointerWorld.x, pointerWorld.z);
    ctx.strokeStyle = '#ffd27a';
  } else if (tool === 'sculpt') {
    const p = w2s(pointerWorld.x, pointerWorld.z);
    ctx.strokeStyle = brushMode === 'lower' ? '#ff9d93' : brushMode === 'smooth' ? '#9fe3b0' : brushMode === 'erode' ? '#c9b8ff' : '#f2e8d0';
  } else {
    const p = w2s(pointerWorld.x, pointerWorld.z);
    ctx.strokeStyle = paintBrush.tex === 'erase' ? '#ff9d93' : '#f2e8d0';
  }
  const p = w2s(pointerWorld.x, pointerWorld.z);
  const r = (tool === 'sculpt' ? Math.max(0.5, brush.size / 2) : Math.max(0.25, paintBrush.size / 2)) * view.scale;
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(p.x - 5, p.y); ctx.lineTo(p.x + 5, p.y); ctx.moveTo(p.x, p.y - 5); ctx.lineTo(p.x, p.y + 5); ctx.stroke();
  ctx.restore();
}

function render() {
  if (!terrain) return;
  const rect = viewport.getBoundingClientRect();
  const cssW = Math.max(1, rect.width), cssH = Math.max(1, rect.height);
  view.w = cssW; view.h = cssH;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(1, Math.round(cssW * dpr)), ch = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  if (rasterDirty) buildRaster();
  if (contoursDirty) buildContours();
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#14171c';
  ctx.fillRect(0, 0, cssW, cssH);

  const spanX = (terrain.nx - 1) * terrain.cell;
  const spanZ = (terrain.nz - 1) * terrain.cell;
  ctx.save();
  ctx.translate(cssW / 2, cssH / 2);
  ctx.scale(view.scale, view.scale);
  ctx.translate(-view.cx, -view.cz);

  // backdrop below terrain bounds
  ctx.fillStyle = '#1a2028';
  ctx.fillRect(terrain.minX, terrain.minZ, spanX, spanZ);
  if (rasterCanvas) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(rasterCanvas, terrain.minX, terrain.minZ, spanX, spanZ);
  }
  if (paintCanvas) {
    const pr = paintRect(map);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(paintCanvas, pr.minX, pr.minZ, pr.maxX - pr.minX, pr.maxZ - pr.minZ);
  }
  drawGrid(ctx);
  drawContours(ctx);
  drawTunnelOverlay(ctx);
  ctx.restore();

  drawBrushOverlay(ctx, cssW, cssH);
  renderDirty = false;
  statusZoom.textContent = `${view.scale.toFixed(1)} px/m`;
}

// ---------------------------------------------------------------- terrain painting
function startPaintStroke(w) {
  map.groundPaint = map.groundPaint || { strokes: [] };
  const mode = paintBrush.tex === 'erase' ? 'erase' : 'paint';
  const stroke = { tex: mode === 'erase' ? null : paintBrush.tex, mode, dabs: [] };
  map.groundPaint.strokes.push(stroke);
  paintState = { stroke, last: { x: w.x, z: w.z } };
  stampPaint(w.x, w.z);
}

function stampPaint(x, z) {
  if (!paintState || !paintCanvas) return;
  const b = map.bounds;
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return;
  const stroke = paintState.stroke;
  const rect = paintRect(map);
  const r = Math.max(0.2, paintBrush.size / 2);
  const rot = Math.random() * Math.PI * 2;
  const dab = [round3(x), round3(z), round3(r), round3(rot), round3(paintBrush.opacity)];
  stroke.dabs.push(dab);
  drawPaintDab(paintCanvas.getContext('2d'), rect, paintCanvas.width, paintCanvas.height, dab, stroke.tex, stroke.mode);
  renderDirty = true;
}

function movePaintStroke(w) {
  if (!paintState) return;
  const r = Math.max(0.2, paintBrush.size / 2);
  const spacing = Math.max(0.1, r * 0.28);
  const dx = w.x - paintState.last.x, dz = w.z - paintState.last.z;
  const dist = Math.hypot(dx, dz);
  if (dist > 0) {
    const steps = Math.min(300, Math.max(1, Math.ceil(dist / spacing)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      stampPaint(paintState.last.x + dx * t, paintState.last.z + dz * t);
    }
  }
  paintState.last = { x: w.x, z: w.z };
}

function endPaintStroke() {
  if (!paintState) return;
  const st = paintState.stroke;
  paintState = null;
  if (!st.dabs.length) {
    const i = map.groundPaint.strokes.lastIndexOf(st);
    if (i >= 0) map.groundPaint.strokes.splice(i, 1);
    return;
  }
  pushHistory();
  updateInfo();
  renderDirty = true;
}

function autoRockOnSlopes() {
  if (!terrain) return;
  const slopeThreshold = Math.max(0.05, parseFloat($('rockSlope').value) || 0.55);
  const { nx, nz, cell, minX, minZ } = terrain;
  const dabs = [];
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    if (slopeAtCell(ix, iz) >= slopeThreshold) {
      const x = minX + ix * cell, z = minZ + iz * cell;
      dabs.push([round3(x), round3(z), round3(cell * 1.35), round3(Math.random() * Math.PI * 2), 0.92]);
    }
  }
  if (!dabs.length) { showToast('No slopes over rock threshold', true); return; }
  map.groundPaint = map.groundPaint || { strokes: [] };
  map.groundPaint.strokes.push({ tex: 'rock', mode: 'paint', dabs });
  buildPaintCanvas();
  pushHistory();
  updateInfo();
  renderDirty = true;
  showToast(`Painted rock on ${dabs.length} steep cells`);
}

function clearTerrainPaint() {
  if (!map.groundPaint?.strokes?.length) { showToast('Terrain paint is already empty'); return; }
  map.groundPaint.strokes = [];
  buildPaintCanvas();
  pushHistory();
  updateInfo();
  renderDirty = true;
  showToast('Cleared terrain paint');
}

// ---------------------------------------------------------------- sculpting
function brushFalloff(d, r) {
  if (d >= r) return 0;
  const f = 1 - d / r;
  const exp = 2.6 - 2.0 * brush.falloff;
  return Math.pow(f, exp);
}

function applySculptAt(x, z, dt) {
  if (!terrain) return false;
  const t = terrain;
  const { nx, nz, cell, minX, minZ, heights } = t;
  const r = Math.max(0.5, brush.size / 2);
  const ix0 = Math.max(0, Math.floor((x - r - minX) / cell));
  const ix1 = Math.min(nx - 1, Math.ceil((x + r - minX) / cell));
  const iz0 = Math.max(0, Math.floor((z - r - minZ) / cell));
  const iz1 = Math.min(nz - 1, Math.ceil((z + r - minZ) / cell));
  let touched = false;
  const mode = brushMode;
  const strength = brush.strength;
  const terraceStep = Math.max(0.1, brush.terraceStep);
  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = minZ + iz * cell;
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = minX + ix * cell;
      const d = Math.hypot(wx - x, wz - z);
      const w = brushFalloff(d, r);
      if (w <= 0) continue;
      const idx = iz * nx + ix;
      let h = Number.isFinite(heights[idx]) ? heights[idx] : 0;
      if (mode === 'raise') h += strength * dt * w;
      else if (mode === 'lower') h -= strength * dt * w;
      else if (mode === 'flatten') h += ((sculptState?.flattenTarget ?? h) - h) * Math.min(1, dt * 4.5 * w);
      else if (mode === 'noise') h += (Math.random() * 2 - 1) * strength * dt * 0.9 * w;
      else if (mode === 'terrace') {
        const target = Math.round(h / terraceStep) * terraceStep;
        h += (target - h) * Math.min(1, dt * 3.2 * w);
      } else if (mode === 'smooth' || mode === 'erode') {
        let sum = 0, n = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          const v = heights[jz * nx + jx];
          sum += Number.isFinite(v) ? v : 0; n++;
        }
        const avg = n ? sum / n : h;
        if (mode === 'smooth') h += (avg - h) * Math.min(1, dt * 4.5 * w);
        else {
          // thermal erosion-ish: relax peaks strongly and slightly raise valleys
          const rate = avg < h ? Math.min(1, dt * strength * 0.55 * w) : Math.min(0.25, dt * strength * 0.12 * w);
          h += (avg - h) * rate;
        }
      }
      heights[idx] = clamp(h, TERRAIN_MIN, TERRAIN_MAX);
      touched = true;
    }
  }
  if (touched) {
    rasterDirty = true;
    renderDirty = true;
  }
  return touched;
}

function applyGrade(start, end) {
  if (!terrain) return;
  const t = terrain;
  const { nx, nz, cell, minX, minZ, heights } = t;
  const dx = end.x - start.x, dz = end.z - start.z;
  const len2 = dx * dx + dz * dz;
  if (len2 < 0.01) return;
  const h0 = rawHeightAt(start.x, start.z), h1 = rawHeightAt(end.x, end.z);
  const halfW = Math.max(0.75, brush.size / 2);
  const reach = halfW;
  const ix0 = Math.max(0, Math.floor((Math.min(start.x, end.x) - reach - minX) / cell));
  const ix1 = Math.min(nx - 1, Math.ceil((Math.max(start.x, end.x) + reach - minX) / cell));
  const iz0 = Math.max(0, Math.floor((Math.min(start.z, end.z) - reach - minZ) / cell));
  const iz1 = Math.min(nz - 1, Math.ceil((Math.max(start.z, end.z) + reach - minZ) / cell));
  for (let iz = iz0; iz <= iz1; iz++) {
    const wz = minZ + iz * cell;
    for (let ix = ix0; ix <= ix1; ix++) {
      const wx = minX + ix * cell;
      const tProj = clamp(((wx - start.x) * dx + (wz - start.z) * dz) / len2, 0, 1);
      const px = start.x + dx * tProj, pz = start.z + dz * tProj;
      const d = Math.hypot(wx - px, wz - pz);
      const w = brushFalloff(d, halfW);
      if (w <= 0) continue;
      const target = h0 + (h1 - h0) * tProj;
      const idx = iz * nx + ix;
      const h = Number.isFinite(heights[idx]) ? heights[idx] : 0;
      heights[idx] = clamp(h + (target - h) * w, TERRAIN_MIN, TERRAIN_MAX);
    }
  }
  rasterDirty = true;
  contoursDirty = true;
  renderDirty = true;
  updateInfo();
}

function endSculpt() {
  if (!sculptState) return;
  const st = sculptState;
  sculptState = null;
  if (st.dirty) {
    terrain.heights = terrain.heights.map((v) => round3(v));
    contoursDirty = true;
    pushHistory();
    updateInfo();
    updateStatusStats();
  }
  renderDirty = true;
}

// ---------------------------------------------------------------- PNG import/export
function exportPngDataUrl(minV, maxV) {
  const c = document.createElement('canvas');
  c.width = terrain.nx; c.height = terrain.nz;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(terrain.nx, terrain.nz);
  const span = Math.max(0.001, maxV - minV);
  for (let i = 0; i < terrain.heights.length; i++) {
    const h = terrain.heights[i] || 0;
    const g = Math.round(clamp((h - minV) / span, 0, 1) * 255);
    img.data[i * 4] = g; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = g; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

async function importPngFile(file) {
  const minV = parseFloat($('pngMin').value) || 0;
  const maxV = parseFloat($('pngMax').value) || 1;
  const invert = $('pngInvert').checked;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const c = document.createElement('canvas');
    c.width = terrain.nx; c.height = terrain.nz;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, terrain.nx, terrain.nz);
    const data = ctx.getImageData(0, 0, terrain.nx, terrain.nz).data;
    for (let i = 0; i < terrain.heights.length; i++) {
      let lum = (data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722) / 255;
      if (invert) lum = 1 - lum;
      terrain.heights[i] = round3(minV + lum * (maxV - minV));
    }
    contoursDirty = true;
    rasterDirty = true;
    afterTerrainChange({ contours: true, paint: true, info: true });
    pushHistory();
    showToast(`Imported heightmap (${terrain.nx}×${terrain.nz}, ${minV}…${maxV} m)`);
  } catch (err) {
    showToast('PNG import failed: ' + err.message, true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function exportHeightsJson() {
  const st = terrainStats();
  const data = {
    minX: terrain.minX, minZ: terrain.minZ, maxX: terrain.maxX, maxZ: terrain.maxZ,
    nx: terrain.nx, nz: terrain.nz, cell: terrain.cell,
    minHeight: st.min, maxHeight: st.max,
    heights: terrain.heights.map((v) => round3(v)),
  };
  downloadFile(`${currentMapId}-heights.json`, JSON.stringify(data), 'application/json');
  showToast(`Exported ${currentMapId}-heights.json`);
}

// ---------------------------------------------------------------- UI / info
function updateInfo() {
  if (!terrain) return;
  const st = terrainStats();
  const tunnels = map.objects.filter((o) => o.prefab.startsWith('tunnels.'));
  const portals = tunnels.filter((o) => /portal|slope/i.test(o.prefab));
  const strokes = map.groundPaint?.strokes || [];
  const dabs = strokes.reduce((n, s) => n + (s.dabs?.length || 0), 0);
  $('gridInfo').textContent = `${terrain.nx}×${terrain.nz} cells @ ${terrain.cell} m`;
  terrainInfoEl.innerHTML = `
    <div class="te-info">
      <h3>Heightfield</h3>
      <dl>
        <dt>Grid</dt><dd>${terrain.nx} × ${terrain.nz} (${terrain.cell} m cells)</dd>
        <dt>World size</dt><dd>${((terrain.nx - 1) * terrain.cell).toFixed(0)} × ${((terrain.nz - 1) * terrain.cell).toFixed(0)} m</dd>
        <dt>Origin</dt><dd>${terrain.minX}, ${terrain.minZ}</dd>
        <dt>Heights</dt><dd>${st.min.toFixed(2)} … ${st.max.toFixed(2)} m (mean ${st.mean.toFixed(2)})</dd>
        <dt>Non-zero</dt><dd>${st.nonzero} / ${terrain.heights.length} cells</dd>
        <dt>Max slope</dt><dd>${st.maxSlope.toFixed(2)}</dd>
      </dl>
      <div class="te-action-row"><button id="fitRangeBtn">Fit height range to terrain</button></div>
      <h3>Tunnels &amp; openings</h3>
      <dl>
        <dt>Pieces</dt><dd>${tunnels.length}</dd>
        <dt>Portals/slopes</dt><dd>${portals.length ? portals.map((p) => `${p.x},${p.z}`).join(' · ') : 'none'}</dd>
      </dl>
      <p>Orange overlays show tunnel footprints. Tunnel prefabs cut matching openings in the terrain heightfield; keep portal lips flat for clean entrances.</p>
      <h3>Terrain paint</h3>
      <dl>
        <dt>Strokes</dt><dd>${strokes.length}</dd>
        <dt>Dabs</dt><dd>${dabs}</dd>
      </dl>
      <p>Texture strokes are stored in <code>map.groundPaint</code> and draped over the sculpted terrain in-game.</p>
      <h3>Workflow</h3>
      <p>Sculpt or import a heightmap, paint terrain textures, then <b>Save</b> to store the draft or open the Level Editor to place prefabs on top.</p>
      <button class="link-btn" id="infoEditorBtn">Open in Level Editor →</button>
      <button class="link-btn" id="infoPlayBtn">Save &amp; Play in Game</button>
      <h3>Tips</h3>
      <p>• <b>Grade line</b> flattens roads, ramps or tunnel approaches to a linear slope.<br>
         • <b>Erode</b> softens harsh ridges; <b>Terrace</b> creates stepped hills.<br>
         • PNG import/export is 8-bit grayscale mapped linearly onto the PNG min/max range.</p>
    </div>
  `;
  const fit = $('fitRangeBtn');
  if (fit) fit.addEventListener('click', () => {
    const lo = Math.floor(Math.min(st.min, 0)) - 1;
    const hi = Math.ceil(Math.max(st.max, 1)) + 1;
    displayMin = pngMinVal = lo; displayMax = pngMaxVal = hi;
    $('displayMin').value = lo; $('displayMax').value = hi;
    $('pngMin').value = lo; $('pngMax').value = hi;
    rasterDirty = true; renderDirty = true;
  });
  const eb = $('infoEditorBtn'); if (eb) eb.addEventListener('click', openLevelEditor);
  const pb = $('infoPlayBtn'); if (pb) pb.addEventListener('click', playMap);
  updateStatusStats();
}
let pngMinVal = -4, pngMaxVal = 12;

function updateCursorStatus() {
  if (!terrain) return;
  if (!pointerInside) { statusCursor.textContent = 'move over the map'; return; }
  const h = rawHeightAt(pointerWorld.x, pointerWorld.z);
  const c = terrain.cell;
  const ddx = rawHeightAt(pointerWorld.x + c, pointerWorld.z) - rawHeightAt(pointerWorld.x - c, pointerWorld.z);
  const ddz = rawHeightAt(pointerWorld.x, pointerWorld.z + c) - rawHeightAt(pointerWorld.x, pointerWorld.z - c);
  const slope = Math.hypot(ddx, ddz) / (2 * c);
  statusCursor.textContent = `x ${pointerWorld.x.toFixed(2)} · z ${pointerWorld.z.toFixed(2)} · h ${h.toFixed(2)} m · slope ${slope.toFixed(2)}`;
}

function setupPaintSwatches() {
  const root = $('paintSwatches');
  root.innerHTML = '';
  const add = (tex, label, bg) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (paintBrush.tex === tex ? ' active' : '') + (tex === 'erase' ? ' eraser' : '');
    if (bg) b.style.backgroundImage = `url(${bg})`;
    b.title = label;
    b.dataset.tex = tex;
    b.innerHTML = `<span>${label}</span>`;
    b.addEventListener('click', () => {
      paintBrush.tex = tex;
      for (const s of root.querySelectorAll('.swatch')) s.classList.toggle('active', s.dataset.tex === tex);
    });
    root.appendChild(b);
  };
  for (const [key, info] of Object.entries(GROUND_TEXTURE_INFO)) add(key, info.label, texturePreviewDataUrl(key));
  add('erase', 'Erase', null);
}

function setTool(next) {
  tool = next === 'paint' ? 'paint' : 'sculpt';
  $('tabSculpt').classList.toggle('active', tool === 'sculpt');
  $('tabPaint').classList.toggle('active', tool === 'paint');
  $('sculptPanel').classList.toggle('hidden', tool !== 'sculpt');
  $('paintPanel').classList.toggle('hidden', tool !== 'paint');
  canvas.classList.toggle('grade', tool === 'sculpt' && brushMode === 'grade');
  renderDirty = true;
}

function setBrushMode(mode) {
  brushMode = mode;
  for (const m of ['raise', 'lower', 'smooth', 'flatten', 'noise', 'terrace', 'erode', 'grade']) {
    $(`mode_${m}`).classList.toggle('active', m === mode);
  }
  canvas.classList.toggle('grade', tool === 'sculpt' && mode === 'grade');
  renderDirty = true;
}

// ---------------------------------------------------------------- pointer events
function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY };
}
function updatePointer(e) {
  const p = eventPos(e);
  const w = s2w(p.x, p.y);
  pointerWorld.x = w.x; pointerWorld.z = w.z;
  pointerInside = true;
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerenter', () => { pointerInside = true; });
canvas.addEventListener('pointerleave', () => { pointerInside = false; renderDirty = true; });

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  updatePointer(e);
  if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceHeld)) {
    panState = { lastX: e.clientX, lastY: e.clientY };
    canvas.classList.add('panning');
    e.preventDefault();
    return;
  }
  if (e.button !== 0) return;
  if (tool === 'paint') {
    startPaintStroke(pointerWorld);
    e.preventDefault();
    return;
  }
  if (brushMode === 'grade') {
    gradeState = { start: { x: pointerWorld.x, z: pointerWorld.z }, end: { x: pointerWorld.x, z: pointerWorld.z } };
    renderDirty = true;
    e.preventDefault();
    return;
  }
  sculptState = {
    x: pointerWorld.x, z: pointerWorld.z,
    flattenTarget: rawHeightAt(pointerWorld.x, pointerWorld.z),
    dirty: false, lastX: pointerWorld.x, lastZ: pointerWorld.z,
  };
  applySculptAt(pointerWorld.x, pointerWorld.z, 0.05);
  sculptState.dirty = true;
  e.preventDefault();
});

canvas.addEventListener('pointermove', (e) => {
  updatePointer(e);
  if (panState) {
    const dx = e.clientX - panState.lastX, dy = e.clientY - panState.lastY;
    panState.lastX = e.clientX; panState.lastY = e.clientY;
    view.cx -= dx / view.scale;
    view.cz -= dy / view.scale;
    renderDirty = true;
    return;
  }
  if (gradeState) {
    gradeState.end.x = pointerWorld.x; gradeState.end.z = pointerWorld.z;
    renderDirty = true;
    updateCursorStatus();
    return;
  }
  if (sculptState) {
    // stamp intermediate points so fast pointer moves don't leave gaps
    const dx = pointerWorld.x - sculptState.lastX, dz = pointerWorld.z - sculptState.lastZ;
    const dist = Math.hypot(dx, dz);
    const spacing = Math.max(0.35, brush.size * 0.1);
    const steps = Math.min(24, Math.max(1, Math.ceil(dist / spacing)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      sculptState.x = sculptState.lastX + dx * t;
      sculptState.z = sculptState.lastZ + dz * t;
      applySculptAt(sculptState.x, sculptState.z, 0.025 / steps * Math.max(1, steps * 0.4));
    }
    sculptState.x = pointerWorld.x; sculptState.z = pointerWorld.z;
    sculptState.lastX = pointerWorld.x; sculptState.lastZ = pointerWorld.z;
    sculptState.dirty = true;
    renderDirty = true;
  } else if (paintState) {
    movePaintStroke(pointerWorld);
  }
  updateCursorStatus();
  renderDirty = true;
});

function finishPointer(e) {
  try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  if (panState) { panState = null; canvas.classList.remove('panning'); }
  if (gradeState) {
    const st = gradeState; gradeState = null;
    const dist = Math.hypot(st.end.x - st.start.x, st.end.z - st.start.z);
    if (dist >= 0.5) {
      applyGrade(st.start, st.end);
      terrain.heights = terrain.heights.map((v) => round3(v));
      pushHistory();
      showToast(`Graded ${dist.toFixed(1)} m strip`);
    }
    renderDirty = true;
    return;
  }
  if (sculptState) endSculpt();
  if (paintState) endPaintStroke();
}
canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = eventPos(e);
  const before = s2w(p.x, p.y);
  const factor = Math.exp(-e.deltaY * 0.0012);
  view.scale = clamp(view.scale * factor, 0.4, 80);
  const after = s2w(p.x, p.y);
  view.cx += before.x - after.x;
  view.cz += before.z - after.z;
  renderDirty = true;
}, { passive: false });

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
  if (e.code === 'Space' && !typing) { spaceHeld = true; e.preventDefault(); return; }
  if (e.key === 'Escape') {
    if (!$('helpModal').classList.contains('hidden')) { $('helpModal').classList.add('hidden'); return; }
    if (typing || (e.target && e.target.tagName === 'SELECT')) { e.target.blur(); return; }
    if (gradeState) { gradeState = null; renderDirty = true; }
    return;
  }
  if (typing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveCurrent(); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  const modes = ['raise', 'lower', 'smooth', 'flatten', 'noise', 'terrace', 'erode', 'grade'];
  if (!mod && /^[1-8]$/.test(e.key)) { setBrushMode(modes[parseInt(e.key, 10) - 1]); setTool('sculpt'); return; }
  if (e.key === 'q' || e.key === 'Q') { brush.size = clamp(round3(brush.size - 1), 1, 48); $('brushSize').value = brush.size; $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`; renderDirty = true; return; }
  if (e.key === 'e' || e.key === 'E') { brush.size = clamp(round3(brush.size + 1), 1, 48); $('brushSize').value = brush.size; $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`; renderDirty = true; return; }
  if (e.key === '[' || e.key === ']') {
    const d = e.key === ']' ? 0.5 : -0.5;
    if (tool === 'paint') {
      paintBrush.size = clamp(round3(paintBrush.size + d), 0.5, 24);
      $('paintSize').value = paintBrush.size; $('paintSizeVal').textContent = `${paintBrush.size.toFixed(1)} m`;
    } else {
      brush.size = clamp(round3(brush.size + d), 1, 48);
      $('brushSize').value = brush.size; $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`;
    }
    renderDirty = true;
    return;
  }
  if (e.key === 'f' || e.key === 'F') { fitView(); return; }
  if (e.key === 'g' || e.key === 'G') { showGrid = !showGrid; $('chkGrid').checked = showGrid; renderDirty = true; return; }
  if (e.key === 'c' || e.key === 'C') { showContours = !showContours; $('chkContours').checked = showContours; renderDirty = true; return; }
  const wasd = !mod ? wasdKeyFromEvent(e) : null;
  if (wasd) {
    if (e.target && e.target.tagName === 'SELECT') e.target.blur();
    moveKeys.add(wasd);
    e.preventDefault();
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') spaceHeld = false;
  const wasd = wasdKeyFromEvent(e);
  if (wasd) moveKeys.delete(wasd);
  moveKeys.delete((e.key || '').toLowerCase());
});
window.addEventListener('blur', () => { spaceHeld = false; moveKeys.clear(); });

// ---------------------------------------------------------------- UI bindings
$('tabSculpt').addEventListener('click', () => setTool('sculpt'));
$('tabPaint').addEventListener('click', () => setTool('paint'));
for (const m of ['raise', 'lower', 'smooth', 'flatten', 'noise', 'terrace', 'erode', 'grade']) {
  $(`mode_${m}`).addEventListener('click', () => { setTool('sculpt'); setBrushMode(m); });
}
$('brushSize').addEventListener('input', (e) => {
  brush.size = parseFloat(e.target.value) || 8;
  $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`;
  renderDirty = true;
});
$('brushStrength').addEventListener('input', (e) => {
  brush.strength = parseFloat(e.target.value) || 3.5;
  $('brushStrengthVal').textContent = `${brush.strength.toFixed(1)} m/s`;
});
$('brushFalloff').addEventListener('input', (e) => {
  brush.falloff = parseFloat(e.target.value) || 0.6;
  $('brushFalloffVal').textContent = `${Math.round(brush.falloff * 100)}%`;
});
$('terraceStep').addEventListener('input', (e) => {
  brush.terraceStep = parseFloat(e.target.value) || 1;
  $('terraceStepVal').textContent = `${brush.terraceStep.toFixed(2)} m`;
});
$('displayMin').addEventListener('change', (e) => { displayMin = parseFloat(e.target.value) || -4; rasterDirty = true; renderDirty = true; });
$('displayMax').addEventListener('change', (e) => { displayMax = parseFloat(e.target.value) || 12; if (displayMax <= displayMin) displayMax = displayMin + 1; rasterDirty = true; renderDirty = true; });
$('contourStep').addEventListener('change', (e) => { contourStep = Math.max(0.25, parseFloat(e.target.value) || 2); contoursDirty = true; renderDirty = true; });
$('chkContours').addEventListener('change', (e) => { showContours = e.target.checked; renderDirty = true; });
$('chkHillshade').addEventListener('change', (e) => { showHillshade = e.target.checked; rasterDirty = true; renderDirty = true; });
$('chkGrid').addEventListener('change', (e) => { showGrid = e.target.checked; renderDirty = true; });
$('chkTunnels').addEventListener('change', (e) => { showTunnels = e.target.checked; renderDirty = true; });
$('paintSize').addEventListener('input', (e) => {
  paintBrush.size = parseFloat(e.target.value) || 3;
  $('paintSizeVal').textContent = `${paintBrush.size.toFixed(1)} m`;
  renderDirty = true;
});
$('paintOpacity').addEventListener('input', (e) => {
  paintBrush.opacity = parseFloat(e.target.value) || 0.85;
  $('paintOpacityVal').textContent = `${Math.round(paintBrush.opacity * 100)}%`;
});
$('clearPaintBtn').addEventListener('click', clearTerrainPaint);
$('autoRockBtn').addEventListener('click', autoRockOnSlopes);
$('importPngBtn').addEventListener('click', () => $('pngFile').click());
$('pngFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) importPngFile(f);
  e.target.value = '';
});
$('exportPngBtn').addEventListener('click', () => {
  const minV = parseFloat($('pngMin').value) || 0;
  const maxV = parseFloat($('pngMax').value) || 12;
  if (maxV <= minV) { showToast('PNG max must be above min', true); return; }
  const url = exportPngDataUrl(minV, maxV);
  downloadFile(`${currentMapId}-heightmap.png`, url, 'image/png', true);
  showToast(`Exported ${currentMapId}-heightmap.png (${minV}…${maxV} m)`);
});
$('exportHeightsBtn').addEventListener('click', exportHeightsJson);
$('smoothAllBtn').addEventListener('click', () => {
  if (!terrain) return;
  const { nx, nz, heights } = terrain;
  const out = heights.slice();
  for (let iz = 1; iz < nz - 1; iz++) for (let ix = 1; ix < nx - 1; ix++) {
    let sum = 0, n = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const v = heights[(iz + dz) * nx + (ix + dx)];
      sum += Number.isFinite(v) ? v : 0; n++;
    }
    out[iz * nx + ix] = sum / n;
  }
  terrain.heights = out.map((v) => round3(v));
  afterTerrainChange({ contours: true, paint: true, info: true });
  pushHistory();
  showToast('Smoothed entire terrain');
});
$('resetTerrainBtn').addEventListener('click', () => {
  if (!terrain) return;
  if (!confirm('Reset the entire heightfield to 0 m?')) return;
  terrain.heights.fill(0);
  afterTerrainChange({ contours: true, paint: true, info: true });
  pushHistory();
  showToast('Reset terrain flat');
});

$('saveBtn').addEventListener('click', saveCurrent);
$('exportJsBtn').addEventListener('click', exportJs);
$('levelEditorBtn').addEventListener('click', openLevelEditor);
$('playBtn').addEventListener('click', playMap);
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
$('revertBtn').addEventListener('click', revertMap);
$('mapSelect').addEventListener('change', (e) => {
  const next = e.target.value;
  if (dirty && !confirm(`Discard unsaved terrain edits to "${currentMapId}" and load "${next}"?`)) {
    refreshMapSelect();
    return;
  }
  loadMap(next);
});
$('helpBtn').addEventListener('click', () => $('helpModal').classList.remove('hidden'));
$('helpCloseBtn').addEventListener('click', () => $('helpModal').classList.add('hidden'));
$('helpModal').addEventListener('click', (e) => { if (e.target === $('helpModal')) $('helpModal').classList.add('hidden'); });

window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------------------------------------------------------------- loop / init
let lastTime = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;
  if (map && terrain) {
    const panSpeed = (moveKeys.has('shift') ? 2 : 1) * (420 / view.scale) * dt;
    if (moveKeys.size) {
      let dx = 0, dz = 0;
      if (moveKeys.has('a')) dx -= 1;
      if (moveKeys.has('d')) dx += 1;
      if (moveKeys.has('w')) dz -= 1;
      if (moveKeys.has('s')) dz += 1;
      if (dx || dz) {
        const len = Math.hypot(dx, dz) || 1;
        const boost = keysShift() ? 2.4 : 1;
        view.cx += dx / len * (520 / view.scale) * dt * boost;
        view.cz += dz / len * (520 / view.scale) * dt * boost;
        renderDirty = true;
      }
    }
    if (sculptState && tool === 'sculpt' && brushMode !== 'grade') {
      applySculptAt(sculptState.x, sculptState.z, dt);
      sculptState.dirty = true;
      renderDirty = true;
    }
    if (renderDirty) render();
  }
}
function keysShift() { return shiftHeldGlobal; }
let shiftHeldGlobal = false;
window.addEventListener('keydown', (e) => { if (e.key === 'Shift') shiftHeldGlobal = true; });
window.addEventListener('keyup', (e) => { if (e.key === 'Shift') shiftHeldGlobal = false; });

function resizeCanvas() {
  const r = viewport.getBoundingClientRect();
  view.w = Math.max(1, r.width); view.h = Math.max(1, r.height);
  renderDirty = true;
}

function init() {
  setupPaintSwatches();
  $('brushSizeVal').textContent = `${brush.size.toFixed(1)} m`;
  $('brushStrengthVal').textContent = `${brush.strength.toFixed(1)} m/s`;
  $('brushFalloffVal').textContent = `${Math.round(brush.falloff * 100)}%`;
  $('terraceStepVal').textContent = `${brush.terraceStep.toFixed(2)} m`;
  $('paintSizeVal').textContent = `${paintBrush.size.toFixed(1)} m`;
  $('paintOpacityVal').textContent = `${Math.round(paintBrush.opacity * 100)}%`;
  $('teLegend').innerHTML = `<span>low</span><div class="ramp" style="background:linear-gradient(90deg, rgb(63,86,64), rgb(96,122,74), rgb(140,124,88), rgb(143,134,119), rgb(184,182,175), rgb(240,244,248))"></div><span>high</span>`;
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resizeCanvas).observe(viewport);
  window.addEventListener('resize', resizeCanvas);
  loadMap(currentMapId, { silent: true });
  setTool('sculpt');
  setBrushMode('raise');
  resizeCanvas();
  requestAnimationFrame(animate);
}

window.__terrainEditor = {
  get map() { return map; },
  get terrain() { return terrain; },
  get view() { return view; },
  get historyInfo() { return { index: historyIdx, length: history.length, dirty }; },
  loadMap, saveCurrent, exportJs, exportHeightsJson, importPngFile, exportPngDataUrl,
  applyGrade, autoRockOnSlopes, clearTerrainPaint, fitView, render,
  rawHeightAt, slopeAtCell, buildRaster, buildContours,
  setBrushMode, setTool, undo, redo,
  brush, paintBrush,
};

init();
