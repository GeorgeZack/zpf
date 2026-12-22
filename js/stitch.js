// Pure multi-cell map stitching utilities shared by map.js and composite maps.
//
// Each cell in a multi-cell world is a normal ZPF map object with its own
// bounds, objects, terrain, groundShapes, groundPaint, and spawns. Cells may
// already share 1:1 world metres (dx=0, dz=0) or specify a world offset
// { id, dx, dz } relative to their neighbor.

export function normalizeNeighborEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    const id = entry.trim().toLowerCase();
    return id ? { id, dx: 0, dz: 0 } : null;
  }
  if (typeof entry === 'object' && typeof entry.id === 'string') {
    const id = entry.id.trim().toLowerCase();
    if (!id) return null;
    const dx = Number.isFinite(Number(entry.dx)) ? Number(entry.dx) : 0;
    const dz = Number.isFinite(Number(entry.dz)) ? Number(entry.dz) : 0;
    return { id, dx, dz };
  }
  return null;
}

export function translateMapObject(o, dx, dz) {
  if (!dx && !dz) return o;
  if (Array.isArray(o.points)) {
    return {
      ...o,
      points: o.points.map((p) => (Array.isArray(p) ? [p[0] + dx, p[1] + dz, ...p.slice(2)] : p)),
    };
  }
  if (o.prefab === 'structures.yard.fence') {
    return {
      ...o,
      x1: (o.x1 ?? 0) + dx,
      z1: (o.z1 ?? 0) + dz,
      x2: (o.x2 ?? 0) + dx,
      z2: (o.z2 ?? 0) + dz,
    };
  }
  if (o.prefab === 'traversal.tightrope' || o.prefab === 'traversal.ledge') {
    const out = { ...o };
    if (Array.isArray(o.from)) out.from = [o.from[0] + dx, o.from[1], o.from[2] + dz];
    if (Array.isArray(o.to)) out.to = [o.to[0] + dx, o.to[1], o.to[2] + dz];
    return out;
  }
  return {
    ...o,
    x: (o.x ?? 0) + dx,
    z: (o.z ?? 0) + dz,
  };
}

function sampleTerrainBilinear(t, wx, wz) {
  const cell = t.cell || 1;
  const fx = Math.max(0, Math.min(t.nx - 1, (wx - t.minX) / cell));
  const fz = Math.max(0, Math.min(t.nz - 1, (wz - t.minZ) / cell));
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const ix1 = Math.min(t.nx - 1, ix + 1), iz1 = Math.min(t.nz - 1, iz + 1);
  const tx = fx - ix, tz = fz - iz;
  const h = t.heights;
  const at = (a, b) => {
    const v = h[b * t.nx + a];
    return Number.isFinite(v) ? v : 0;
  };
  const h00 = at(ix, iz), h10 = at(ix1, iz), h01 = at(ix, iz1), h11 = at(ix1, iz1);
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

export function stitchTerrains(cellEntries, bounds, opts = {}) {
  const hasAnyTerrain = cellEntries.some(
    (e) => e.map?.terrain && Array.isArray(e.map.terrain.heights) && e.map.terrain.nx > 1 && e.map.terrain.nz > 1
  );
  if (!hasAnyTerrain) return undefined;

  let cell = opts.cell || 4;
  if (!opts.cell) {
    let minCell = Infinity;
    for (const e of cellEntries) {
      const c = e.map?.terrain?.cell;
      if (Number.isFinite(c) && c > 0) minCell = Math.min(minCell, c);
    }
    if (Number.isFinite(minCell)) cell = Math.max(1, Math.min(4, minCell));
  }
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
  while ((Math.round(spanX / cell) + 1) * (Math.round(spanZ / cell) + 1) > 160000 && cell < 16) {
    cell *= 2;
  }

  const nx = Math.round(spanX / cell) + 1;
  const nz = Math.round(spanZ / cell) + 1;
  const heights = new Array(nx * nz).fill(0);
  const seaEast = !!opts.seaEast;
  const seaEastX = Number.isFinite(opts.seaEastX) ? opts.seaEastX : -195;
  const seaBedY = Number.isFinite(opts.seaBedY) ? opts.seaBedY : -2.8;

  const layers = cellEntries.map((e) => {
    const t = e.map?.terrain;
    const valid = !!(t && Array.isArray(t.heights) && t.nx > 1 && t.nz > 1);
    const dx = e.dx || 0, dz = e.dz || 0;
    const b = e.map?.bounds || { minX: -30, maxX: 30, minZ: -24, maxZ: 34 };
    return {
      dx,
      dz,
      terrain: valid ? {
        ...t,
        minX: t.minX + dx,
        maxX: t.maxX + dx,
        minZ: t.minZ + dz,
        maxZ: t.maxZ + dz,
      } : null,
      bounds: {
        minX: b.minX + dx,
        maxX: b.maxX + dx,
        minZ: b.minZ + dz,
        maxZ: b.maxZ + dz,
      },
    };
  });

  for (let iz = 0; iz < nz; iz++) {
    const wz = bounds.minZ + iz * cell;
    for (let ix = 0; ix < nx; ix++) {
      const wx = bounds.minX + ix * cell;
      let sum = 0, count = 0;
      for (let li = 0; li < layers.length; li++) {
        const l = layers[li];
        if (l.terrain) {
          const t = l.terrain;
          if (wx >= t.minX - 1e-4 && wx <= t.maxX + 1e-4 && wz >= t.minZ - 1e-4 && wz <= t.maxZ + 1e-4) {
            sum += sampleTerrainBilinear(t, wx, wz);
            count++;
          }
        } else if (wx >= l.bounds.minX && wx <= l.bounds.maxX && wz >= l.bounds.minZ && wz <= l.bounds.maxZ) {
          count++; // flat cell contributes height 0 within its bounds
        }
      }
      if (count > 0) {
        heights[iz * nx + ix] = Math.round((sum / count) * 1000) / 1000;
      } else if (seaEast && wx > seaEastX) {
        heights[iz * nx + ix] = seaBedY;
      }
    }
  }

  return {
    minX: bounds.minX,
    minZ: bounds.minZ,
    maxX: bounds.maxX,
    maxZ: bounds.maxZ,
    cell,
    nx,
    nz,
    heights,
  };
}

export function stitchMapCells(cellEntries, opts = {}) {
  if (!Array.isArray(cellEntries) || !cellEntries.length) return null;
  const primaryEntry = cellEntries[0];
  const primary = primaryEntry.map;
  const pdx = primaryEntry.dx || 0;
  const pdz = primaryEntry.dz || 0;

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const objects = [];
  const zombieSpawns = [];
  const polygons = [];
  const ribbons = [];
  const strokes = [];
  const groundOverlays = [];
  const stitchedCells = [];
  let maxFogFar = opts.fogFar || 0;
  let waterCfg = opts.water ? { ...opts.water } : null;
  let anySeaEast = !!(waterCfg?.seaEast);
  let sumZombies = 0;
  let maxSingleZombies = 0;

  for (const entry of cellEntries) {
    const m = entry.map;
    if (!m) continue;
    const dx = entry.dx || 0;
    const dz = entry.dz || 0;
    const b = m.bounds || { minX: -30, maxX: 30, minZ: -24, maxZ: 34 };
    const tb = {
      minX: b.minX + dx,
      maxX: b.maxX + dx,
      minZ: b.minZ + dz,
      maxZ: b.maxZ + dz,
    };
    minX = Math.min(minX, tb.minX);
    maxX = Math.max(maxX, tb.maxX);
    minZ = Math.min(minZ, tb.minZ);
    maxZ = Math.max(maxZ, tb.maxZ);

    stitchedCells.push({
      id: entry.id,
      name: m.name || entry.id,
      bounds: tb,
      dx,
      dz,
    });

    if (m.fogFar && m.fogFar > maxFogFar) maxFogFar = m.fogFar;
    if (m.water && Number.isFinite(m.water.y)) {
      if (!waterCfg) waterCfg = { ...m.water };
      if (m.water.seaEast) anySeaEast = true;
    }
    if (Number.isFinite(m.defaultZombies) && m.defaultZombies > 0) {
      sumZombies += m.defaultZombies;
      maxSingleZombies = Math.max(maxSingleZombies, m.defaultZombies);
    }

    for (const o of (m.objects || [])) {
      objects.push(translateMapObject(o, dx, dz));
    }
    for (const s of (m.zombieSpawns || [])) {
      zombieSpawns.push(dx || dz ? { ...s, x: (s.x ?? 0) + dx, z: (s.z ?? 0) + dz } : s);
    }
    if (m.groundShapes?.polygons) {
      for (const poly of m.groundShapes.polygons) {
        polygons.push(dx || dz
          ? { ...poly, pts: (poly.pts || []).map(([x, z]) => [x + dx, z + dz]) }
          : poly);
      }
    }
    if (m.groundShapes?.ribbons) {
      for (const rib of m.groundShapes.ribbons) {
        ribbons.push(dx || dz
          ? { ...rib, pts: (rib.pts || []).map(([x, z]) => [x + dx, z + dz]) }
          : rib);
      }
    }
    if (m.groundPaint?.strokes) {
      for (const st of m.groundPaint.strokes) {
        strokes.push(dx || dz
          ? {
            ...st,
            dabs: (st.dabs || []).map((d) => (Array.isArray(d) ? [d[0] + dx, d[1] + dz, ...d.slice(2)] : d)),
          }
          : st);
      }
    }
    if (m.ground?.overlays) {
      for (const ov of m.ground.overlays) {
        groundOverlays.push(dx || dz ? { ...ov, x: (ov.x ?? 0) + dx, z: (ov.z ?? 0) + dz } : ov);
      }
    }
  }

  if (waterCfg) waterCfg.seaEast = anySeaEast;
  const bounds = { minX, maxX, minZ, maxZ };
  const terrain = stitchTerrains(cellEntries, bounds, {
    cell: opts.terrainCell,
    seaEast: anySeaEast,
    seaEastX: opts.seaEastX,
    seaBedY: opts.seaBedY,
  });

  const sp = opts.playerSpawn || primary.playerSpawn || { x: 0, z: 0, yaw: 0 };
  const playerSpawn = {
    ...sp,
    x: (sp.x ?? 0) + (opts.playerSpawn ? 0 : pdx),
    z: (sp.z ?? 0) + (opts.playerSpawn ? 0 : pdz),
  };

  let ground;
  if (!terrain && primary.ground) {
    const gw = bounds.maxX - bounds.minX;
    const gh = bounds.maxZ - bounds.minZ;
    ground = {
      ...primary.ground,
      outerRadius: Math.max(primary.ground.outerRadius || 90, Math.hypot(gw, gh) * 0.75 + 40),
      base: primary.ground.base ? {
        ...primary.ground.base,
        x: (bounds.minX + bounds.maxX) * 0.5,
        z: (bounds.minZ + bounds.maxZ) * 0.5,
        w: gw,
        h: gh,
      } : undefined,
      overlays: groundOverlays,
    };
  }

  const defaultZombies = opts.defaultZombies != null
    ? opts.defaultZombies
    : (sumZombies > 0 ? Math.max(maxSingleZombies, Math.min(600, sumZombies)) : 0);

  const out = {
    name: opts.name || (cellEntries.length > 1
      ? `${primary.name || primaryEntry.id} (+${cellEntries.length - 1} connected)`
      : (primary.name || primaryEntry.id)),
    revision: opts.revision ?? primary.revision ?? 1,
    bounds,
    playerSpawn,
    defaultZombies,
    objects,
    zombieSpawns,
    _stitchedCells: stitchedCells,
    _multiCell: cellEntries.length > 1,
    _primaryMapId: primaryEntry.id,
  };
  if (maxFogFar > 0) out.fogFar = maxFogFar;
  if (waterCfg) out.water = waterCfg;
  if (terrain) out.terrain = terrain;
  if (ground) out.ground = ground;
  if (polygons.length || ribbons.length) out.groundShapes = { polygons, ribbons };
  if (strokes.length) out.groundPaint = { strokes };
  if (opts.cells) out.cells = opts.cells;
  if (opts.primaryCell) out.primaryCell = opts.primaryCell;
  return out;
}
