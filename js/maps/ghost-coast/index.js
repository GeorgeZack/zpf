// Ghost Coast — 1:1 Scale Baltic Hanseatic Penal Colony (Modular Multi-District City).
//
// Each district lives in its own editable module using shared 1:1 world metres:
//   - ghost-coast-port   : The Port, Old City & Harbor Quarter (456 x 372 m)
//   - ghost-coast-castle : Diamond Citadel, Moonway Hill & West Green (480 x 552 m)
//   - ghost-coast        : Seamless stitched ~1 km vertical slice combining both districts
//
// Future districts (Stonebloom North, Candlehill/Starwind South, Elm Bank, River West)
// plug directly into DISTRICTS below using the exact same shared coordinate grid.

import { GHOST_COAST_PORT } from './port-old-city.js';
import { GHOST_COAST_CASTLE } from './castle-parks.js';

export { GHOST_COAST_PORT, GHOST_COAST_CASTLE };

const DISTRICTS = [GHOST_COAST_CASTLE, GHOST_COAST_PORT];

function stitchTerrains(districts, bounds, cell = 4) {
  const nx = Math.round((bounds.maxX - bounds.minX) / cell) + 1;
  const nz = Math.round((bounds.maxZ - bounds.minZ) / cell) + 1;
  const heights = new Array(nx * nz).fill(0);
  // Sample each cell from the district terrain that covers it (sea east defaults to seabed)
  for (let iz = 0; iz < nz; iz++) {
    const wz = bounds.minZ + iz * cell;
    for (let ix = 0; ix < nx; ix++) {
      const wx = bounds.minX + ix * cell;
      let found = false;
      for (const d of districts) {
        const t = d.terrain;
        if (!t) continue;
        if (wx >= t.minX && wx <= t.maxX && wz >= t.minZ && wz <= t.maxZ) {
          const tx = Math.max(0, Math.min(t.nx - 1, Math.round((wx - t.minX) / t.cell)));
          const tz = Math.max(0, Math.min(t.nz - 1, Math.round((wz - t.minZ) / t.cell)));
          heights[iz * nx + ix] = t.heights[tz * t.nx + tx] ?? 0;
          found = true;
          break;
        }
      }
      if (!found && wx > -195) heights[iz * nx + ix] = -2.8; // open harbor sea east of Starwind coastline
    }
  }
  return { minX: bounds.minX, minZ: bounds.minZ, maxX: bounds.maxX, maxZ: bounds.maxZ, cell, nx, nz, heights };
}

function stitchGhostCoast(districts = DISTRICTS) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const objects = [];
  const zombieSpawns = [];
  const polygons = [];
  const ribbons = [];
  const strokes = [];
  for (const d of districts) {
    minX = Math.min(minX, d.bounds.minX);
    maxX = Math.max(maxX, d.bounds.maxX);
    minZ = Math.min(minZ, d.bounds.minZ);
    maxZ = Math.max(maxZ, d.bounds.maxZ);
    for (const o of d.objects) objects.push(o);
    for (const s of (d.zombieSpawns || [])) zombieSpawns.push(s);
    if (d.groundShapes?.polygons) polygons.push(...d.groundShapes.polygons);
    if (d.groundShapes?.ribbons) ribbons.push(...d.groundShapes.ribbons);
    if (d.groundPaint?.strokes) strokes.push(...d.groundPaint.strokes);
  }
  const bounds = { minX, maxX, minZ, maxZ };
  return {
    name: 'Ghost Coast — Baltic Penal Colony (1:1 Slice)',
    revision: 2,
    bounds,
    fogFar: 175,
    playerSpawn: GHOST_COAST_PORT.playerSpawn,
    defaultZombies: 500,
    water: { y: -1.25, color: 0x214858, opacity: 0.87, seaEast: true },
    terrain: stitchTerrains(districts, bounds, 4),
    groundShapes: { polygons, ribbons },
    groundPaint: { strokes },
    objects,
    zombieSpawns,
  };
}

export const GHOST_COAST = stitchGhostCoast(DISTRICTS);
