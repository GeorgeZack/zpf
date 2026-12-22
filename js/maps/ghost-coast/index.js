// Ghost Coast — 1:1 Scale Baltic Hanseatic Penal Colony (Modular Multi-District City).
//
// Each district lives in its own editable module using shared 1:1 world metres:
//   - ghost-coast-port   : The Port, Old City & Harbor Quarter (456 x 400 m)
//   - ghost-coast-castle : Diamond Citadel, Moonway Hill & West Green (480 x 512 m)
//   - ghost-coast        : Seamless stitched ~1 km vertical slice combining both districts
//
// Districts link to each other via `neighbors` so you can edit one cell at a time
// on a laptop and click "Play World" (or load `?map=<cell>&multi=1`) to walk
// seamlessly across connected cells using each cell's latest saved draft.

import { GHOST_COAST_PORT } from './port-old-city.js';
import { GHOST_COAST_CASTLE } from './castle-parks.js';
import { stitchMapCells } from '../../stitch.js';

if (!Array.isArray(GHOST_COAST_PORT.neighbors)) {
  GHOST_COAST_PORT.neighbors = [{ id: 'ghost-coast-castle', dx: 0, dz: 0 }];
}
if (!Array.isArray(GHOST_COAST_CASTLE.neighbors)) {
  GHOST_COAST_CASTLE.neighbors = [{ id: 'ghost-coast-port', dx: 0, dz: 0 }];
}

export { GHOST_COAST_PORT, GHOST_COAST_CASTLE };

export const GHOST_COAST_CELLS = ['ghost-coast-port', 'ghost-coast-castle'];

export const GHOST_COAST = stitchMapCells(
  [
    { id: 'ghost-coast-port', map: GHOST_COAST_PORT, dx: 0, dz: 0 },
    { id: 'ghost-coast-castle', map: GHOST_COAST_CASTLE, dx: 0, dz: 0 },
  ],
  {
    name: 'Ghost Coast — Baltic Penal Colony (1:1 Slice)',
    revision: 2,
    fogFar: 175,
    playerSpawn: GHOST_COAST_PORT.playerSpawn,
    defaultZombies: 500,
    water: { y: -1.25, color: 0x214858, opacity: 0.87, seaEast: true },
    terrainCell: 4,
    seaEastX: -195,
    seaBedY: -2.8,
    cells: GHOST_COAST_CELLS,
    primaryCell: 'ghost-coast-port',
  }
);
