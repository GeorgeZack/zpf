// ZPF hand-authored map layout.
//
// Every entry is { prefab: '<category>.<...>', ...options }. Prefab ids are
// listed in the catalog tree in prefabs.js (and at runtime via
// window.__zpf.catalog). To grow the map: copy an entry, change x/z (add ry
// for circular props/stalls/flags), and add options shown in the catalog
// defaults or README. Buildings are axis-aligned; positions are in metres,
// y=0 is ground level.
//
// Objects are built in category order (buildings -> structures -> props ->
// traversal -> pickups), so a flag or tightrope placed on a roof automatically
// finds that roof's height even if it sits further down this list.

import { MARKET_TOWN } from './maps/market-town.js';
import { GHOST_COAST, GHOST_COAST_PORT, GHOST_COAST_CASTLE } from './maps/ghost-coast/index.js';
import { normalizeNeighborEntry, stitchMapCells } from './stitch.js';

const VILLAGE = {
  name: 'Zombie Power Fantasy village',
  revision: 1,

  bounds: { minX: -30, maxX: 30, minZ: -24, maxZ: 34 },
  playerSpawn: { x: 0, z: 9.8, yaw: 0 },

  objects: [
    // ============================================================ BUILDINGS
    // -- houses (timber / stone / wood / stone2) ----------------------------
    { prefab: 'buildings.house.timber', x: -13, z: -8, w: 8, d: 6, h: 3.9, roofH: 1.7 },
    { prefab: 'buildings.house.stone', x: 13, z: -8, w: 8, d: 6, h: 3.5, roofH: 1.5 },
    { prefab: 'buildings.church.nave', x: -0.5, z: -9.5, w: 7, d: 5, h: 6, roofH: 2.2 },
    { prefab: 'buildings.church.tower', x: 2.3, z: -7.4, w: 1.9, d: 1.9, h: 8.2 },
    { prefab: 'buildings.house.wood', x: -14.5, z: 1.5, w: 6, d: 5, h: 3.1, roofH: 1.3 },
    { prefab: 'buildings.tavern', x: 13.5, z: 0.5, w: 8, d: 6, h: 4.1, roofH: 1.8 },
    { prefab: 'buildings.house.stone2', x: -13, z: 8.5, w: 8, d: 5, h: 3.6, roofH: 1.6 },
    { prefab: 'buildings.house.wood', x: 13, z: 8.5, w: 8, d: 5, h: 3.3, roofH: 1.4 },
    { prefab: 'buildings.house.wood', x: -5.5, z: -4, w: 4.5, d: 4, h: 2.7, roofH: 1.1 },
    { prefab: 'buildings.house.stone', x: 5, z: 9.8, w: 5, d: 4, h: 3.0, roofH: 1.2 },

    // ============================================================ STRUCTURES
    // -- perimeter wall + gate -----------------------------------------------
    { prefab: 'structures.fortification.wall', x: 0, z: -13, len: 40, axis: 'x' },
    { prefab: 'structures.fortification.wall', x: -10.9, z: 13, len: 17.8, axis: 'x' },
    { prefab: 'structures.fortification.wall', x: 10.9, z: 13, len: 17.8, axis: 'x' },
    { prefab: 'structures.fortification.wall', x: -19.7, z: 0, len: 26, axis: 'z' },
    { prefab: 'structures.fortification.wall', x: 19.7, z: 0, len: 26, axis: 'z' },
    { prefab: 'structures.fortification.gate', x: 0, z: 13 },

    // -- market square -------------------------------------------------------
    { prefab: 'structures.market.well', x: 0, z: 1 },
    // Booths use rectangular colliders; keep ry to quarter turns (0, ±PI/2, PI)
    // so the axis-aligned box matches the booth exactly.
    { prefab: 'structures.market.stall', x: -5.2, z: -1.8, ry: Math.PI, tone: 'red' },   // faces north
    { prefab: 'structures.market.stall', x: 5.2, z: -1.8, ry: Math.PI, tone: 'green' },  // faces north
    { prefab: 'structures.market.stall', x: -5.2, z: 4.2, ry: 0, tone: 'green' },        // faces south
    { prefab: 'structures.market.stall', x: 5.2, z: 4.2, ry: 0, tone: 'red' },           // faces south
    { prefab: 'structures.market.cart', x: 8.2, z: 4.6, ry: -0.55 },
    { prefab: 'structures.market.table', x: 8.6, z: -1.2, ry: 0.15 },
    { prefab: 'structures.market.table', x: 8.6, z: 2.2, ry: 0.15 },

    // -- churchyard fence + gravestones --------------------------------------
    { prefab: 'structures.yard.fence', x1: -9.2, z1: -12.2, x2: -4.2, z2: -12.2 },
    { prefab: 'structures.yard.fence', x1: -9.2, z1: -12.2, x2: -9.2, z2: -7.2 },
    { prefab: 'structures.yard.fence', x1: -4.2, z1: -12.2, x2: -4.2, z2: -8.8 },
    { prefab: 'structures.yard.fence', x1: -9.2, z1: -7.2, x2: -6.0, z2: -7.2 },
    { prefab: 'structures.yard.gravestone', x: -8.4, z: -11.2 },
    { prefab: 'structures.yard.gravestone', x: -7.2, z: -11.4 },
    { prefab: 'structures.yard.gravestone', x: -6.0, z: -11.1 },
    { prefab: 'structures.yard.gravestone', x: -4.9, z: -11.4 },
    { prefab: 'structures.yard.gravestone', x: -8.2, z: -9.6 },
    { prefab: 'structures.yard.gravestone', x: -6.8, z: -9.8 },
    { prefab: 'structures.yard.gravestone', x: -5.4, z: -9.5 },
    { prefab: 'structures.yard.gravestone', x: -8.5, z: -8.2 },
    { prefab: 'structures.yard.gravestone', x: -5.9, z: -8.4 },

    // -- lamp posts (climbable poles) ----------------------------------------
    { prefab: 'structures.poles.lampPost', x: -8.9, z: -1.5 },
    { prefab: 'structures.poles.lampPost', x: 7.4, z: -3.6 },
    { prefab: 'structures.poles.lampPost', x: -8.0, z: 7.0 },
    { prefab: 'structures.poles.lampPost', x: 7.5, z: 7.2 },

    // ============================================================ PROPS
    { prefab: 'props.barrel', x: -8.6, z: -4.6, s: 1.0 },
    { prefab: 'props.barrel', x: -8.0, z: -4.2, s: 0.95 },
    { prefab: 'props.crate', x: -8.8, z: -3.8, s: 0.8, ry: 0.4 },
    { prefab: 'props.barrel', x: 8.7, z: -4.4, s: 1.0 },
    { prefab: 'props.sack', x: 8.1, z: -4.8 },
    { prefab: 'props.crate', x: 8.9, z: 5.6, s: 0.85, ry: 0.3 },
    { prefab: 'props.barrel', x: -9.4, z: 5.4, s: 1.05 },
    { prefab: 'props.barrel', x: -9.0, z: 6.1, s: 0.95 },
    { prefab: 'props.crate', x: -9.2, z: 4.7, s: 0.75, ry: 0.6 },
    { prefab: 'props.crate', x: 2.2, z: -6.2, s: 0.8, ry: 0.2 },
    { prefab: 'props.barrel', x: 2.7, z: -6.4, s: 1.0 },
    { prefab: 'props.sack', x: -2.4, z: -6.3 },
    { prefab: 'props.hayBale', x: -7.5, z: 10.8, ry: 0.4 },
    { prefab: 'props.hayBale', x: 8.4, z: 10.6, ry: 1.1 },
    { prefab: 'props.barrel', x: -17.8, z: 4.8, s: 1.0 },
    { prefab: 'props.crate', x: 18.0, z: -4.6, s: 0.8, ry: 0.5 },
    { prefab: 'props.barrel', x: 17.8, z: 5.2, s: 1.0 },
    { prefab: 'props.sack', x: -3.4, z: 11.4 },
    { prefab: 'props.crate', x: 3.8, z: 11.2, s: 0.78, ry: 0.25 },

    // ============================================================ TRAVERSAL
    // -- tightropes: taut purple ropes strung across alley gaps between roof
    //    edges. Walk onto one from either endpoint to balance across it.
    //    Jump into it mid-span to hang beneath and inch along slowly.
    //    from/to are anchor points just above each roof surface (endpoints).
    { prefab: 'traversal.tightrope', from: [-9.6, 4.004, -4.5], to: [-11.6, 3.201, -1.5] },
    { prefab: 'traversal.tightrope', from: [9.2, 3.601, -4.5], to: [16.6, 4.205, -3.0] },

    // -- flags: a climbable pole with a banner. Jump at the banner cloth to
    //    catch it, wrap around the pole and swing; jump again to fly off.
    //    baseY is optional — omitted means "rest on whatever is underneath".
    { prefab: 'traversal.flag', x: -3.2, z: 1.0, poleH: 4.8, color: 0xc23b32 },
    { prefab: 'traversal.flag', x: 3.0, z: -8.1, poleH: 4.6, color: 0xd9b44a },

    // ============================================================ PICKUPS
    { prefab: 'pickups.herb', x: -13, z: -6.6 },   // NW timber roof slope
    { prefab: 'pickups.herb', x: -0.5, z: -8.1 },  // church roof slope
    { prefab: 'pickups.herb', x: 13.5, z: 1.9 },   // tavern roof slope
    { prefab: 'pickups.herb', x: -5.5, z: -2.9 },  // shed roof slope
    { prefab: 'pickups.herb', x: 0, z: 13 },       // gate lintel / wall top
    { prefab: 'pickups.herb', x: 2.3, z: -7.4 },   // church tower top
  ],

  zombieSpawns: [
    { x: -8.0, z: -6.6 }, { x: 8.0, z: -6.6 }, { x: 0.0, z: -5.2 },
    { x: -18.2, z: 5.0 }, { x: 18.3, z: 6.2 }, { x: 18.3, z: -10.8 },
    { x: -18.2, z: -11.8 }, { x: 0.0, z: 12.0 }, { x: -8.0, z: 11.4 },
    { x: 8.6, z: 11.2 }, { x: -8.2, z: 0.5 }, { x: 8.2, z: 0.2 },
    { x: -6.5, z: -9.2 }, { x: 0.0, z: 16.5 },
  ],
};

// Hand-authored maps selectable with `?map=<name>`. The original village stays
// the default when no map is requested.
export const MAPS = {
  village: VILLAGE,
  'market-town': MARKET_TOWN,
  'ghost-coast': GHOST_COAST,
  'ghost-coast-port': GHOST_COAST_PORT,
  'ghost-coast-castle': GHOST_COAST_CASTLE,
};

export const DRAFT_PREFIX = 'zpf.map.draft.v1.';

export function normalizeMapId(name) {
  return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'village';
}

export function resolveBuiltinMapId(name) {
  const key = normalizeMapId(name);
  if (key === 'town' || key === 'market') return 'market-town';
  if (key === 'ghost' || key === 'coast' || key === 'ghostcoast') return 'ghost-coast';
  if (key === 'port' || key === 'old-city') return 'ghost-coast-port';
  if (key === 'castle' || key === 'citadel') return 'ghost-coast-castle';
  return MAPS[key] ? key : null;
}

export function loadDraftMap(id) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(DRAFT_PREFIX + normalizeMapId(id));
    if (!raw) return null;
    const m = JSON.parse(raw);
    return (m && Array.isArray(m.objects)) ? m : null;
  } catch {
    return null;
  }
}

export function saveDraftMap(id, map) {
  localStorage.setItem(DRAFT_PREFIX + normalizeMapId(id), JSON.stringify(map));
}

export function deleteDraftMap(id) {
  try { localStorage.removeItem(DRAFT_PREFIX + normalizeMapId(id)); } catch { /* ignore */ }
}

export function listDraftMapIds() {
  const out = [];
  try {
    if (typeof localStorage === 'undefined') return out;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DRAFT_PREFIX)) out.push(k.slice(DRAFT_PREFIX.length));
    }
  } catch { /* ignore */ }
  return out;
}

export function listAllMapIds() {
  const seen = new Set(Object.keys(MAPS));
  for (const id of listDraftMapIds()) seen.add(id);
  return [...seen];
}

export function isCompositeMap(idOrMap) {
  const m = typeof idOrMap === 'string' ? MAPS[resolveBuiltinMapId(idOrMap) || normalizeMapId(idOrMap)] : idOrMap;
  return !!(m && Array.isArray(m.cells) && m.cells.length > 0);
}

function hasUsableDraft(id, opts = {}) {
  if (opts.ignoreDraft) return false;
  const canonical = resolveBuiltinMapId(id) || normalizeMapId(id);
  const draft = loadDraftMap(canonical);
  if (!draft) return false;
  const builtin = MAPS[canonical];
  if (!builtin) return true;
  return !!(opts.preferDraft || draft._baseRevision === builtin.revision);
}

export function getSingleMap(name, opts = {}) {
  if (!name) name = 'village';
  const key = normalizeMapId(name);
  const canonical = resolveBuiltinMapId(key) || key;
  if (opts.overrideMaps && opts.overrideMaps[canonical]) return opts.overrideMaps[canonical];
  const builtin = MAPS[canonical];
  if (!opts.ignoreDraft) {
    const draft = loadDraftMap(canonical);
    if (draft) {
      if (!builtin) return draft;
      if (opts.preferDraft || draft._baseRevision === builtin.revision) return draft;
    }
  }
  if (builtin) return builtin;
  return null;
}

// Resolve direct neighbors of `mapId`, combining explicit `map.neighbors`
// entries with reverse links from any other built-in or draft map that lists
// `mapId` as a neighbor (with negated dx/dz).
export function getCellNeighbors(mapId, opts = {}) {
  const canonical = resolveBuiltinMapId(mapId) || normalizeMapId(mapId);
  const selfMap = getSingleMap(canonical, opts);
  if (!selfMap || isCompositeMap(selfMap)) return [];

  const byId = new Map();
  if (Array.isArray(selfMap.neighbors)) {
    for (const raw of selfMap.neighbors) {
      const n = normalizeNeighborEntry(raw);
      if (!n) continue;
      const nid = resolveBuiltinMapId(n.id) || normalizeMapId(n.id);
      if (nid === canonical || isCompositeMap(nid)) continue;
      if (!getSingleMap(nid, opts)) continue;
      byId.set(nid, { id: nid, dx: n.dx, dz: n.dz, implicit: false });
    }
  }

  for (const otherId of listAllMapIds()) {
    const oCanon = resolveBuiltinMapId(otherId) || normalizeMapId(otherId);
    if (oCanon === canonical || byId.has(oCanon) || isCompositeMap(oCanon)) continue;
    const otherMap = getSingleMap(oCanon, opts);
    if (!otherMap || !Array.isArray(otherMap.neighbors)) continue;
    for (const raw of otherMap.neighbors) {
      const n = normalizeNeighborEntry(raw);
      if (!n) continue;
      const targetId = resolveBuiltinMapId(n.id) || normalizeMapId(n.id);
      if (targetId === canonical) {
        byId.set(oCanon, { id: oCanon, dx: -n.dx, dz: -n.dz, implicit: true });
        break;
      }
    }
  }

  return [...byId.values()];
}

// Walk the connected cell graph starting from `startId` (BFS) and return
// [{ id, map, dx, dz }] with `startId` first at (0, 0).
export function getConnectedCells(startId, opts = {}) {
  const canonical = resolveBuiltinMapId(startId) || normalizeMapId(startId);
  const maxCells = opts.maxCells ?? 16;
  const startMap = getSingleMap(canonical, opts);
  if (!startMap) return [];

  // If the starting map is a composite map (e.g. ghost-coast), expand its cells.
  if (Array.isArray(startMap.cells) && startMap.cells.length) {
    const out = [];
    for (const cid of startMap.cells) {
      const cCanon = resolveBuiltinMapId(cid) || normalizeMapId(cid);
      const cm = getSingleMap(cCanon, opts);
      if (cm) out.push({ id: cCanon, map: cm, dx: 0, dz: 0 });
    }
    return out;
  }

  const visited = new Map();
  const order = [];
  const queue = [{ id: canonical, map: startMap, dx: 0, dz: 0 }];
  visited.set(canonical, { dx: 0, dz: 0 });

  while (queue.length && order.length < maxCells) {
    const cur = queue.shift();
    order.push(cur);
    const neighbors = getCellNeighbors(cur.id, opts);
    for (const nb of neighbors) {
      if (visited.has(nb.id)) continue;
      const nm = getSingleMap(nb.id, opts);
      if (!nm) continue;
      const dx = cur.dx + nb.dx;
      const dz = cur.dz + nb.dz;
      visited.set(nb.id, { dx, dz });
      queue.push({ id: nb.id, map: nm, dx, dz });
    }
  }
  return order;
}

export function getConnectedMap(startId, opts = {}) {
  const canonical = resolveBuiltinMapId(startId) || normalizeMapId(startId);
  const entries = getConnectedCells(canonical, opts);
  if (!entries.length) return VILLAGE;
  if (entries.length === 1) {
    const only = entries[0];
    return {
      ...only.map,
      _stitchedCells: [{ id: only.id, name: only.map.name || only.id, bounds: only.map.bounds, dx: 0, dz: 0 }],
      _multiCell: false,
      _primaryMapId: only.id,
    };
  }
  return stitchMapCells(entries, opts);
}

export function getMap(name, opts = {}) {
  if (!name) name = 'village';
  const key = normalizeMapId(name);
  const canonical = resolveBuiltinMapId(key) || key;

  // Multi-cell world mode (`?multi=1`): stitch starting cell + all connected
  // neighbor cells live, pulling each cell's latest saved draft.
  if (opts.multi) {
    return getConnectedMap(canonical, opts);
  }

  const builtin = MAPS[canonical];

  // Direct draft on this map takes precedence when valid or explicitly preferred.
  if (!opts.ignoreDraft) {
    const draft = loadDraftMap(canonical);
    if (draft) {
      if (!builtin) return draft;
      if (opts.preferDraft || draft._baseRevision === builtin.revision) return draft;
    }
  }

  // Composite built-in maps (e.g. `ghost-coast`) dynamically re-stitch from
  // their child cells whenever any child cell has a usable local draft.
  if (builtin && Array.isArray(builtin.cells) && builtin.cells.length && !opts.ignoreDraft) {
    const anyChildDraft = builtin.cells.some((cid) => hasUsableDraft(cid, opts));
    if (anyChildDraft) {
      const entries = [];
      for (const cid of builtin.cells) {
        const cCanon = resolveBuiltinMapId(cid) || normalizeMapId(cid);
        const cm = getSingleMap(cCanon, opts);
        if (cm) entries.push({ id: cCanon, map: cm, dx: 0, dz: 0 });
      }
      if (entries.length) {
        const primaryEntry = entries.find((e) => e.id === builtin.primaryCell) || entries[0];
        return stitchMapCells(entries, {
          name: builtin.name,
          revision: builtin.revision,
          fogFar: builtin.fogFar,
          playerSpawn: primaryEntry.map.playerSpawn || builtin.playerSpawn,
          defaultZombies: builtin.defaultZombies,
          water: builtin.water,
          terrainCell: builtin.terrain?.cell || 4,
          cells: builtin.cells,
          primaryCell: builtin.primaryCell,
        });
      }
    }
  }

  if (builtin) return builtin;
  return VILLAGE;
}

export const MAP = VILLAGE;
