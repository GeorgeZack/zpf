// ZPF hand-authored map: a large medieval market town built as a parkour
// showcase. Load it with `?map=market-town` (aliases: `?map=town`,
// `?map=market`). The original test village stays the default map.
//
// Layout (north = -z, south = +z; ground y = 0, 176 x 158 m bounds):
//   - Old walled core (x -56..56, z -44..46): market square, ten stalls, well,
//     church close, artisans' yard, livery corral, 11 tightropes, 4 corner
//     watchtowers, and four gates (N/S + new E/W high-street gates).
//   - South fairground (z 49..76): stalls, fountains, market cross, camp of
//     tents/pavilion, supply wagon, building rows, and a civic justice corner
//     (gallows, gibbet, stocks, pillory, execution block, bell frame).
//   - North-west cathedral/abbey close: cathedral, abbey, monastery, chapel,
//     tall tower, bell tower, crypt + graveyard of wooden crosses.
//   - North-east castle: walled bailey with 4 corner towers, gatehouse +
//     drawbridge, keep, great hall, castle tower, barbican, armory, guardhouse,
//     watchtower, and a siege yard (trebuchet, mangonel, bombard, scorpion,
//     battering ram, siege tower, mantlet).
//   - East guild/merchant quarter (x 59..85): siege workshop, barracks,
//     archery range, hollow enterable guildhall with interior furniture,
//     university, bathhouse, exchange, blacksmith, townhouses.
//   - West farm quarter (x -86..-60): windmill, parish church, barn, silo,
//     dovecote, stables, farmhouse, cottage/hovel/longhouse, palisade, crops
//     and farm props.
//   - Under-city tunnel: slope portals at (-30, 63) and (-30, -57) drop 3.58 m;
//     18 straight galleries + timber supports + a treasure chamber beneath the
//     old town at x = -30, low-floor elevation -3.58 m (terrain cutouts).
//   - 550 objects total, including 86 herbs, 18 flags, 11 tightropes, 92 zombie
//     spawns across all districts.
//
// Objects build in category order (buildings -> structures -> tunnels ->
// interior -> props -> traversal -> pickups), so roof-aware props auto-place.

// 1 m heightfield covering the full map bounds (flat until sculpted).
function flatTerrain(minX, maxX, minZ, maxZ, cell = 1) {
  const nx = Math.round((maxX - minX) / cell) + 1;
  const nz = Math.round((maxZ - minZ) / cell) + 1;
  return { minX, minZ, nx, nz, cell, heights: new Array(nx * nz).fill(0) };
}

export const MARKET_TOWN = {
  name: 'Market town of Highcross',
  revision: 2,

  bounds: { minX: -88, maxX: 88, minZ: -78, maxZ: 80 },
  // Start perched on the South Gate cottage rooftop (y ≈ 4.4 m) with tightropes
  // leading West and East, looking out over the Market Square below.
  playerSpawn: { x: 8.5, z: 40.5, yaw: 0.18 },
  defaultZombies: 1000,

  // Flat 1 m heightfield covering the expanded bounds. Required for the
  // modular tunnel cutouts under the city (world.js drapes ground over it).
  terrain: flatTerrain(-88, 88, -78, 80, 1),

  // Ground planes are sized for the full walled town (world.js reads this
  // block when present; the original village keeps its hard-coded ground).
  ground: {
    outerRadius: 195,
    outerRepeat: 68,
    base: { tex: 'cobble', x: 0, z: 1, w: 116, h: 96 },
    overlays: [
      // Old-town greens
      { tex: 'grass', x: -15.5, z: -20.75, w: 12, h: 10.5 },
      { tex: 'grass', x: 44.5, z: -2.5, w: 17, h: 8 },
      // North-west cathedral / abbey close cobble (plus abbey lawn)
      { tex: 'grass', x: -77, z: -63, w: 16, h: 28 },
      { tex: 'cobble', x: -42, z: -62, w: 62, h: 28 },
      // North-east castle bailey / military cobble
      { tex: 'cobble', x: 44, z: -62, w: 62, h: 30 },
      { tex: 'dirt', x: 45, z: -60.5, w: 38, h: 15 },
      // East guild quarter cobble
      { tex: 'cobble', x: 72, z: 1, w: 27, h: 88 },
      // West farm quarter grass + lanes
      { tex: 'grass', x: -73, z: 1, w: 27, h: 88 },
      { tex: 'dirt', x: -64, z: -10, w: 3.6, h: 72 },
      { tex: 'dirt', x: -73, z: -38, w: 23, h: 3.4 },
      // South fairground dirt plaza + green west corner
      { tex: 'dirt', x: 0, z: 62, w: 148, h: 27 },
      { tex: 'grass', x: -78, z: 68, w: 17, h: 22 },
      { tex: 'grass', x: 76, z: 67, w: 20, h: 22 },
      // Main roads on top (north-south avenue + east-west high street)
      { tex: 'dirt', x: 0, z: 1, w: 5.6, h: 152 },
      { tex: 'dirt', x: 0, z: 5, w: 174, h: 5.6 },
    ],
  },

  objects: [
    // ============================================================ BUILDINGS
    // -- church close (NW) ---------------------------------------------------
    { prefab: 'buildings.church.nave', x: -15, z: -31, w: 13, d: 7, h: 6.2, roofH: 2.4 },
    { prefab: 'buildings.church.tower', x: -7.8, z: -32.5, w: 2.3, d: 2.3, h: 9.2 },
    { prefab: 'buildings.house.stone2', x: -15, z: -39, w: 10, d: 5, h: 3.5, roofH: 1.5 },

    // -- NW houses -----------------------------------------------------------
    { prefab: 'buildings.house.timber', x: -31, z: -20.5, w: 10, d: 6.5, h: 4.0, roofH: 1.8 },
    { prefab: 'buildings.house.stone2', x: -44, z: -20, w: 11, d: 6, h: 3.8, roofH: 1.6 },
    { prefab: 'buildings.house.timber', x: -31.5, z: -33, w: 10, d: 6, h: 4.2, roofH: 1.8 },
    { prefab: 'buildings.house.wood', x: -45, z: -33, w: 9, d: 6, h: 3.4, roofH: 1.4 },

    // -- NE market framing + tavern quarter ----------------------------------
    { prefab: 'buildings.house.timber', x: 10, z: -19.5, w: 9, d: 6, h: 3.9, roofH: 1.7 },
    { prefab: 'buildings.house.stone', x: 21.5, z: -19.5, w: 10, d: 6, h: 3.5, roofH: 1.5 },
    { prefab: 'buildings.tavern', x: 15, z: -28.5, w: 12, d: 7, h: 4.4, roofH: 1.9 },
    { prefab: 'buildings.house.stone2', x: 30, z: -29, w: 10, d: 6, h: 3.7, roofH: 1.6 },
    { prefab: 'buildings.house.wood', x: 43, z: -30, w: 10, d: 5.5, h: 3.3, roofH: 1.4 },
    { prefab: 'buildings.house.timber', x: 22, z: -37.5, w: 10, d: 5, h: 3.2, roofH: 1.4 },
    { prefab: 'buildings.house.stone', x: 36, z: -37.5, w: 10, d: 5, h: 3.4, roofH: 1.5 },
    { prefab: 'buildings.house.wood', x: 47, z: -38, w: 7, d: 4.5, h: 2.9, roofH: 1.2 },

    // -- east of market square -----------------------------------------------
    { prefab: 'buildings.house.stone2', x: 28, z: -10.5, w: 10, d: 6.5, h: 3.8, roofH: 1.6 },
    { prefab: 'buildings.house.timber', x: 40.5, z: -10.5, w: 11, d: 6.5, h: 4.0, roofH: 1.8 },
    { prefab: 'buildings.house.wood', x: 29, z: -2.75, w: 9, d: 5, h: 3.0, roofH: 1.3 },
    { prefab: 'buildings.house.timber', x: 29, z: 14, w: 10, d: 6.5, h: 4.0, roofH: 1.8 },
    { prefab: 'buildings.house.stone', x: 41, z: 14, w: 10, d: 6.5, h: 3.6, roofH: 1.6 },
    { prefab: 'buildings.house.wood', x: 29, z: 23, w: 9, d: 5.5, h: 3.2, roofH: 1.4 },
    { prefab: 'buildings.house.stone2', x: 41, z: 23, w: 10, d: 5.5, h: 3.7, roofH: 1.6 },

    // -- south-east quarter --------------------------------------------------
    { prefab: 'buildings.house.timber', x: 30, z: 32.5, w: 11, d: 6.5, h: 3.9, roofH: 1.7 },
    { prefab: 'buildings.house.stone', x: 43, z: 32.5, w: 11, d: 6.5, h: 3.5, roofH: 1.5 },
    { prefab: 'buildings.house.wood', x: 8.5, z: 40.5, w: 8, d: 5, h: 3.1, roofH: 1.3 },
    { prefab: 'buildings.house.stone', x: 21, z: 40.5, w: 10, d: 5, h: 3.4, roofH: 1.5 },
    { prefab: 'buildings.house.wood', x: 36, z: 40.5, w: 10, d: 5, h: 3.0, roofH: 1.3 },
    { prefab: 'buildings.house.stone2', x: 47.5, z: 40.5, w: 7, d: 5, h: 3.2, roofH: 1.4 },

    // -- west of market square -----------------------------------------------
    { prefab: 'buildings.house.stone2', x: -27.5, z: -8.5, w: 8.5, d: 7, h: 3.8, roofH: 1.7 },
    { prefab: 'buildings.house.timber', x: -39, z: -8.5, w: 10, d: 7, h: 4.1, roofH: 1.8 },
    { prefab: 'buildings.house.wood', x: -49.5, z: -8.5, w: 6.5, d: 6, h: 3.2, roofH: 1.4 },
    { prefab: 'buildings.house.stone', x: -28, z: 15, w: 10, d: 6, h: 3.5, roofH: 1.5 },
    { prefab: 'buildings.house.timber', x: -40.5, z: 15, w: 11, d: 6, h: 4.0, roofH: 1.8 },
    { prefab: 'buildings.house.wood', x: -30, z: 23.5, w: 10, d: 6, h: 3.2, roofH: 1.4 },
    { prefab: 'buildings.house.stone2', x: -42, z: 23, w: 10, d: 6, h: 3.7, roofH: 1.6 },

    // -- south-west quarter --------------------------------------------------
    { prefab: 'buildings.house.timber', x: -29, z: 32, w: 10, d: 6.5, h: 4.0, roofH: 1.8 },
    { prefab: 'buildings.house.stone', x: -41, z: 32.5, w: 10, d: 6.5, h: 3.6, roofH: 1.5 },
    { prefab: 'buildings.house.timber', x: -8.5, z: 40.5, w: 8, d: 5, h: 3.3, roofH: 1.4 },
    { prefab: 'buildings.house.stone', x: -21, z: 40.5, w: 10, d: 5, h: 3.5, roofH: 1.5 },
    { prefab: 'buildings.house.wood', x: -34, z: 40.5, w: 10, d: 5, h: 3.0, roofH: 1.3 },
    { prefab: 'buildings.house.stone2', x: -46, z: 40.5, w: 8, d: 5, h: 3.2, roofH: 1.4 },

    // -- corner watchtowers (climbable flat tops) ----------------------------
    { prefab: 'buildings.church.tower', x: -56, z: -44, w: 2.6, d: 2.6, h: 6.8 },
    { prefab: 'buildings.church.tower', x: 56, z: -44, w: 2.6, d: 2.6, h: 6.8 },
    { prefab: 'buildings.church.tower', x: -56, z: 46, w: 2.6, d: 2.6, h: 6.8 },
    { prefab: 'buildings.church.tower', x: 56, z: 46, w: 2.6, d: 2.6, h: 6.8 },

    // ============================================================ STRUCTURES
    // -- town wall ring (walkable, climbable tops) ---------------------------
    { prefab: 'structures.fortification.wall', x: -29.45, z: 46, len: 53.1, axis: 'x', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: 29.45, z: 46, len: 53.1, axis: 'x', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: -29.45, z: -44, len: 53.1, axis: 'x', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: 29.45, z: -44, len: 53.1, axis: 'x', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: -56, z: -21.1, len: 45.8, axis: 'z', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: -56, z: 27.1, len: 37.8, axis: 'z', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: 56, z: -21.1, len: 45.8, axis: 'z', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: 56, z: 27.1, len: 37.8, axis: 'z', h: 3.0 },

    // -- gates: outer north/south gates + market square north/south arches ----
    { prefab: 'structures.fortification.gate', x: 0, z: 46 },
    { prefab: 'structures.fortification.gate', x: 0, z: -44 },
    { prefab: 'structures.fortification.gate', x: 0, z: 28.5 },
    { prefab: 'structures.fortification.gate', x: 0, z: -15.5 },
    // new east/west gates through the old town wall on the high street
    { prefab: 'structures.fortification.gate', x: -56, z: 5, ry: Math.PI / 2 },
    { prefab: 'structures.fortification.gate', x: 56, z: 5, ry: Math.PI / 2 },

    // -- market square: well, ten stall awnings, carts, tables ---------------
    { prefab: 'structures.market.well', x: 0, z: 5 },

    // Booths use rectangular colliders; keep ry to quarter turns (0, +-PI/2, PI)
    // so the axis-aligned box matches the rotated booth exactly.
    { prefab: 'structures.market.stall', x: -13, z: -8, ry: 0, tone: 'red' },              // north row, faces south
    { prefab: 'structures.market.stall', x: -6.5, z: -9.5, ry: 0, tone: 'green' },         // north row, faces south
    { prefab: 'structures.market.stall', x: 7.5, z: -9, ry: 0, tone: 'red' },              // north row, faces south
    { prefab: 'structures.market.stall', x: 14, z: -7, ry: -Math.PI / 2, tone: 'green' },  // north-east, faces west
    { prefab: 'structures.market.stall', x: -15, z: 7, ry: Math.PI / 2, tone: 'green' },   // west side, faces east
    { prefab: 'structures.market.stall', x: 15, z: 8.5, ry: -Math.PI / 2, tone: 'red' },   // east side, faces west
    { prefab: 'structures.market.stall', x: -11, z: 19, ry: Math.PI / 2, tone: 'red' },    // south-west, faces east
    { prefab: 'structures.market.stall', x: 11, z: 19, ry: -Math.PI / 2, tone: 'green' },  // south-east, faces west
    { prefab: 'structures.market.stall', x: -4.5, z: 21.5, ry: Math.PI, tone: 'green' },   // south gate, faces north
    { prefab: 'structures.market.stall', x: 4.5, z: 21.5, ry: Math.PI, tone: 'red' },      // south gate, faces north

    { prefab: 'structures.market.cart', x: -17.5, z: 14.5, ry: 0.7 },
    { prefab: 'structures.market.cart', x: 17.5, z: 15.5, ry: -0.6 },
    { prefab: 'structures.market.table', x: -8.5, z: -13, ry: 0.1 },
    { prefab: 'structures.market.table', x: 9.5, z: -13, ry: -0.15 },
    { prefab: 'structures.market.table', x: -18.5, z: 4.5, ry: 0.3 },
    { prefab: 'structures.market.table', x: 18.5, z: 4, ry: 0.2 },
    { prefab: 'structures.market.table', x: -8.5, z: 25, ry: 0.15 },
    { prefab: 'structures.market.table', x: 8.5, z: 24.5, ry: -0.1 },

    // -- churchyard fence (gate gap on the south side at x -17..-15) ---------
    { prefab: 'structures.yard.fence', x1: -21.5, z1: -25.5, x2: -10.5, z2: -25.5 },
    { prefab: 'structures.yard.fence', x1: -21.5, z1: -25.5, x2: -21.5, z2: -16.5 },
    { prefab: 'structures.yard.fence', x1: -10.5, z1: -25.5, x2: -10.5, z2: -16.5 },
    { prefab: 'structures.yard.fence', x1: -21.5, z1: -16.5, x2: -17.0, z2: -16.5 },
    { prefab: 'structures.yard.fence', x1: -15.0, z1: -16.5, x2: -10.5, z2: -16.5 },

    // -- churchyard gravestones (low hop platforms around the banner) --------
    { prefab: 'structures.yard.gravestone', x: -19.5, z: -24 },
    { prefab: 'structures.yard.gravestone', x: -17.5, z: -24 },
    { prefab: 'structures.yard.gravestone', x: -13.5, z: -24 },
    { prefab: 'structures.yard.gravestone', x: -11.8, z: -24 },
    { prefab: 'structures.yard.gravestone', x: -19.5, z: -20.8 },
    { prefab: 'structures.yard.gravestone', x: -17.8, z: -20.6 },
    { prefab: 'structures.yard.gravestone', x: -13.2, z: -20.8 },
    { prefab: 'structures.yard.gravestone', x: -11.6, z: -20.5 },
    { prefab: 'structures.yard.gravestone', x: -19.3, z: -18.3 },
    { prefab: 'structures.yard.gravestone', x: -17.4, z: -18.2 },
    { prefab: 'structures.yard.gravestone', x: -13.4, z: -18.4 },
    { prefab: 'structures.yard.gravestone', x: -11.8, z: -18.2 },

    // -- artisan yard fences (hop rails, openings between runs) --------------
    { prefab: 'structures.yard.fence', x1: -48.5, z1: 0.4, x2: -42.0, z2: 0.4 },
    { prefab: 'structures.yard.fence', x1: -38.0, z1: 0.45, x2: -31.5, z2: 0.45 },
    { prefab: 'structures.yard.fence', x1: -27.5, z1: 0.4, x2: -24.0, z2: 0.4 },

    // -- livery corral fences (opening in the south side at x 44..47) --------
    { prefab: 'structures.yard.fence', x1: 38, z1: -5.5, x2: 51, z2: -5.5 },
    { prefab: 'structures.yard.fence', x1: 38, z1: -5.5, x2: 38, z2: -1.0 },
    { prefab: 'structures.yard.fence', x1: 51, z1: -5.5, x2: 51, z2: 0.5 },
    { prefab: 'structures.yard.fence', x1: 38, z1: 0.5, x2: 44, z2: 0.5 },
    { prefab: 'structures.yard.fence', x1: 47, z1: 0.5, x2: 51, z2: 0.5 },

    // -- lamp posts (climbable poles) ----------------------------------------
    { prefab: 'structures.poles.lampPost', x: -19.5, z: -12.5 },
    { prefab: 'structures.poles.lampPost', x: 19.5, z: -12.5 },
    { prefab: 'structures.poles.lampPost', x: -19.5, z: 24.5 },
    { prefab: 'structures.poles.lampPost', x: 19.5, z: 24.5 },
    { prefab: 'structures.poles.lampPost', x: -4.7, z: 26.5 },
    { prefab: 'structures.poles.lampPost', x: 4.7, z: 26.5 },
    { prefab: 'structures.poles.lampPost', x: -32, z: 9.2 },
    { prefab: 'structures.poles.lampPost', x: 32, z: 9.2 },
    { prefab: 'structures.poles.lampPost', x: -48, z: 1.0 },
    { prefab: 'structures.poles.lampPost', x: 48, z: 1.0 },
    { prefab: 'structures.poles.lampPost', x: 4.7, z: -24.5 },
    { prefab: 'structures.poles.lampPost', x: -4.7, z: 34.5 },

    // ============================================================ PROPS
    // -- market square: stall-side stepping stones and dressing ---------------
    { prefab: 'props.crate', x: -15.8, z: -7.0, s: 0.9, ry: 0.3 },
    { prefab: 'props.crate', x: -16.6, z: -9.6, s: 0.78, ry: 0.7 },
    { prefab: 'props.barrel', x: -10.2, z: -10.3, s: 1.0 },
    { prefab: 'props.barrel', x: -14.6, z: -10.2, s: 0.95 },
    { prefab: 'props.sack', x: -9.2, z: -11.4 },
    { prefab: 'props.crate', x: -4.0, z: -8.2, s: 0.8, ry: 0.2 },
    { prefab: 'props.barrel', x: -8.5, z: -7.8, s: 1.0 },
    { prefab: 'props.hayBale', x: 10.8, z: -5.8, ry: 0.4 },
    { prefab: 'props.barrel', x: 16.2, z: -9.4, s: 1.0 },
    { prefab: 'props.crate', x: 12.6, z: 9.8, s: 0.8, ry: 0.5 },
    { prefab: 'props.crate', x: -13.8, z: 20.5, s: 0.9, ry: 0.2 },
    { prefab: 'props.sack', x: -9.2, z: 22.3 },
    { prefab: 'props.barrel', x: -6.5, z: 24.4, s: 1.0 },
    { prefab: 'props.crate', x: 13.8, z: 20.8, s: 0.8, ry: 0.4 },
    { prefab: 'props.hayBale', x: 8.2, z: 22.6, ry: 1.0 },
    { prefab: 'props.barrel', x: 2.2, z: 24.7, s: 0.9 },
    { prefab: 'props.sack', x: 16.8, z: 18.5 },
    { prefab: 'props.barrel', x: 2.4, z: 3.2, s: 1.0 },
    { prefab: 'props.sack', x: -2.6, z: 3.4 },
    { prefab: 'props.crate', x: 2.9, z: 7.0, s: 0.85, ry: 0.2 },
    { prefab: 'props.barrel', x: -19.0, z: 1.0, s: 1.0 },
    { prefab: 'props.crate', x: 18.8, z: -3.0, s: 0.85, ry: 0.4 },

    // -- church tower base stepping props ------------------------------------
    { prefab: 'props.crate', x: -5.5, z: -31.0, s: 0.85, ry: 0.3 },
    { prefab: 'props.barrel', x: -5.4, z: -33.8, s: 1.0 },
    { prefab: 'props.sack', x: -5.6, z: -29.4 },

    // -- artisans' yard: hopping line + storage ------------------------------
    { prefab: 'props.hayBale', x: -47.0, z: -1.6, ry: 0.4 },
    { prefab: 'props.crate', x: -44.2, z: -1.2, s: 0.9, ry: 0.2 },
    { prefab: 'props.barrel', x: -41.6, z: -1.9, s: 1.0 },
    { prefab: 'props.hayBale', x: -38.8, z: -1.4, ry: 1.1 },
    { prefab: 'props.crate', x: -36.0, z: -1.8, s: 0.8, ry: 0.5 },
    { prefab: 'props.barrel', x: -33.4, z: -1.3, s: 0.9 },
    { prefab: 'props.hayBale', x: -23.0, z: -1.8, ry: 0.6 },
    { prefab: 'props.crate', x: -35.0, z: -2.6, s: 0.95, ry: 0.3 },
    { prefab: 'props.barrel', x: -50.5, z: -3.2, s: 1.05 },
    { prefab: 'props.crate', x: -49.0, z: -1.0, s: 0.78, ry: 0.6 },
    { prefab: 'props.sack', x: -24.6, z: -2.0 },

    // -- livery corral: cart, hay and barrels --------------------------------
    { prefab: 'props.barrel', x: 40.0, z: -4.3, s: 1.0 },
    { prefab: 'props.crate', x: 40.4, z: -2.0, s: 0.9, ry: 0.4 },
    { prefab: 'props.barrel', x: 42.2, z: -4.4, s: 1.0 },
    { prefab: 'props.hayBale', x: 47.5, z: -4.0, ry: 0.3 },
    { prefab: 'props.hayBale', x: 48.6, z: -1.5, ry: 1.2 },
    { prefab: 'props.sack', x: 49.6, z: -2.9 },
    { prefab: 'props.crate', x: 40.8, z: -0.5, s: 0.8, ry: 0.3 },

    // -- north-east lanes ----------------------------------------------------
    { prefab: 'props.crate', x: 6.0, z: -15.3, s: 0.8, ry: 0.2 },
    { prefab: 'props.barrel', x: 14.2, z: -15.4, s: 0.95 },
    { prefab: 'props.hayBale', x: 23.0, z: -15.3, ry: 0.4 },
    { prefab: 'props.crate', x: 7.6, z: -24.0, s: 0.85, ry: 0.3 },
    { prefab: 'props.barrel', x: 22.5, z: -23.5, s: 1.0 },
    { prefab: 'props.hayBale', x: 25.0, z: -33.5, ry: 0.5 },
    { prefab: 'props.crate', x: 31.5, z: -33.5, s: 0.8, ry: 0.5 },
    { prefab: 'props.barrel', x: 42.0, z: -34.4, s: 1.0 },
    { prefab: 'props.barrel', x: 51.5, z: -31.0, s: 1.0 },
    { prefab: 'props.hayBale', x: 52.5, z: -22.0, ry: 0.5 },
    { prefab: 'props.crate', x: 23.0, z: -3.5, s: 0.8, ry: 0.4 },
    { prefab: 'props.barrel', x: 27.5, z: -42.0, s: 1.0 },
    { prefab: 'props.crate', x: 41.5, z: -41.8, s: 0.85, ry: 0.2 },

    // -- south-east lanes ----------------------------------------------------
    { prefab: 'props.barrel', x: 28.5, z: 36.9, s: 1.0 },
    { prefab: 'props.crate', x: 40.5, z: 36.9, s: 0.8, ry: 0.3 },
    { prefab: 'props.hayBale', x: 48.0, z: 37.0, ry: 0.4 },
    { prefab: 'props.crate', x: 3.9, z: 31.5, s: 0.85, ry: 0.2 },
    { prefab: 'props.crate', x: 14.2, z: 40.5, s: 0.8, ry: 0.5 },
    { prefab: 'props.crate', x: 15.0, z: 44.3, s: 0.8, ry: 0.4 },

    // -- south-west lanes ----------------------------------------------------
    { prefab: 'props.barrel', x: -35.0, z: 36.9, s: 1.0 },
    { prefab: 'props.crate', x: -44.5, z: 36.9, s: 0.85, ry: 0.4 },
    { prefab: 'props.barrel', x: -3.9, z: 36.0, s: 1.0 },
    { prefab: 'props.barrel', x: -14.2, z: 40.5, s: 1.0 },
    { prefab: 'props.barrel', x: -35.5, z: 44.3, s: 1.0 },
    { prefab: 'props.barrel', x: -52.0, z: 2.0, s: 1.0 },
    { prefab: 'props.hayBale', x: -25.0, z: 3.2, ry: 0.6 },

    // -- north-west lanes ----------------------------------------------------
    { prefab: 'props.crate', x: -24.5, z: -14.0, s: 0.8, ry: 0.2 },
    { prefab: 'props.hayBale', x: -38.5, z: -26.0, ry: 0.7 },
    { prefab: 'props.barrel', x: -49.0, z: -26.0, s: 1.0 },

    // ============================================================ TRAVERSAL
    // -- tightropes ----------------------------------------------------------
    // Endpoints sit just inside the roof edge facing the gap (y = roof surface
    // + 0.08), so the rope leaves the roof immediately instead of clipping it.
    // NW: timber roof across the north-south lane to the stone2 roof
    { prefab: 'traversal.tightrope', from: [-29.5, 4.108, -16.76], to: [-29.5, 3.905, -12.49] },
    // NW back row: timber down to wooden roof across the east-west alley
    { prefab: 'traversal.tightrope', from: [-36.98, 6.08, -33], to: [-40.02, 4.88, -33] },
    // NE: tavern roof across the lane to the stone2 roof
    { prefab: 'traversal.tightrope', from: [21.45, 6.145, -29], to: [24.55, 5.38, -29] },
    // NE back row: timber roof across the alley to the stone roof
    { prefab: 'traversal.tightrope', from: [27.45, 4.68, -37.5], to: [30.55, 4.98, -37.5] },
    // East high street: 10 m rope spanning the road between two roofs
    { prefab: 'traversal.tightrope', from: [29, 3.106, 0.24], to: [29, 4.108, 10.26] },
    // East of market: rope between two south-facing roofs
    { prefab: 'traversal.tightrope', from: [29, 4.108, 17.74], to: [29, 3.305, 19.76] },
    // South main street: 8 m rope spanning the road just north of the gate
    { prefab: 'traversal.tightrope', from: [-4.01, 4.78, 40.5], to: [4.01, 4.48, 40.5] },
    // South-east row: rope across the alley between two roofs
    { prefab: 'traversal.tightrope', from: [12.95, 4.48, 40.5], to: [15.55, 4.98, 40.5] },
    // South-west row: rope across the alley between two roofs
    { prefab: 'traversal.tightrope', from: [-12.95, 4.78, 40.5], to: [-15.55, 5.08, 40.5] },
    // SW corner watchtower edge down to the stone2 roof on the south wall lane
    { prefab: 'traversal.tightrope', from: [-54.74, 6.97, 45.31], to: [-50.45, 3.555, 42.95] },
    // SE corner watchtower edge down to the south-east roof
    { prefab: 'traversal.tightrope', from: [54.74, 6.97, 45.24], to: [50.95, 3.555, 42.95] },

    // -- flags (ground banners in square + streets; two rooftop banners) -----
    { prefab: 'traversal.flag', x: -11.5, z: 12, poleH: 4.8, color: 0xc23b32, ry: 0 },
    { prefab: 'traversal.flag', x: 11.5, z: 12, poleH: 4.8, color: 0xd9b44a, ry: Math.PI },
    { prefab: 'traversal.flag', x: 0, z: -3.5, poleH: 5.0, color: 0xc23b32, ry: Math.PI / 2 },
    { prefab: 'traversal.flag', x: -16.5, z: 20.5, poleH: 4.6, color: 0x4d6a44, ry: -Math.PI / 2 },
    { prefab: 'traversal.flag', x: 16.5, z: 21, poleH: 4.6, color: 0xd9b44a, ry: Math.PI },
    { prefab: 'traversal.flag', x: -35, z: 5, poleH: 4.6, color: 0x4d6a44, ry: 0 },
    { prefab: 'traversal.flag', x: 35, z: 5, poleH: 4.6, color: 0xc23b32, ry: Math.PI },
    { prefab: 'traversal.flag', x: -15.5, z: -22, poleH: 4.8, color: 0xd9b44a, ry: Math.PI / 2 },
    { prefab: 'traversal.flag', x: 0, z: 34, poleH: 5.0, color: 0xc23b32, ry: 0 },
    // Rooftop banners (baseY auto-detected on the ridge; cloth hangs over roof)
    { prefab: 'traversal.flag', x: 12, z: -19.5, poleH: 4.6, color: 0xd9b44a, ry: Math.PI },
    { prefab: 'traversal.flag', x: 18, z: -28.5, poleH: 4.6, color: 0xc23b32, ry: Math.PI },

    // ============================================================ PICKUPS
    // -- herbs: church, towers, gates, walls ---------------------------------
    { prefab: 'pickups.herb', x: -7.8, z: -32.5 },   // church tower top
    { prefab: 'pickups.herb', x: -15, z: -31 },      // church nave ridge
    { prefab: 'pickups.herb', x: -18.5, z: -29.5 },  // church nave slope
    { prefab: 'pickups.herb', x: -56, z: -44 },      // NW watchtower
    { prefab: 'pickups.herb', x: 56, z: -44 },       // NE watchtower
    { prefab: 'pickups.herb', x: -56, z: 46 },       // SW watchtower
    { prefab: 'pickups.herb', x: 56, z: 46 },        // SE watchtower
    { prefab: 'pickups.herb', x: 0, z: 46 },         // south gate lintel
    { prefab: 'pickups.herb', x: 0, z: -44 },        // north gate lintel
    { prefab: 'pickups.herb', x: 0, z: 28.5 },       // square south arch
    { prefab: 'pickups.herb', x: 0, z: -15.5 },      // square north arch
    { prefab: 'pickups.herb', x: -28, z: 46 },       // south wall west
    { prefab: 'pickups.herb', x: 28, z: 46 },        // south wall east
    { prefab: 'pickups.herb', x: -28, z: -44 },      // north wall west
    { prefab: 'pickups.herb', x: 28, z: -44 },       // north wall east
    { prefab: 'pickups.herb', x: -56, z: 18 },       // west wall
    { prefab: 'pickups.herb', x: 56, z: -18 },       // east wall

    // -- herbs: stall awnings -------------------------------------------------
    { prefab: 'pickups.herb', x: -13, z: -8 },       // stall awning NW
    { prefab: 'pickups.herb', x: 14, z: -7 },        // stall awning NE
    { prefab: 'pickups.herb', x: -15, z: 7 },        // stall awning W
    { prefab: 'pickups.herb', x: 11, z: 19 },        // stall awning SE
    { prefab: 'pickups.herb', x: 4.5, z: 21.5 },     // stall awning S

    // -- herbs: rooftops along the parkour routes ----------------------------
    { prefab: 'pickups.herb', x: -31, z: -20.5 },    // NW timber ridge (rope A)
    { prefab: 'pickups.herb', x: -44, z: -20 },      // NW stone2 ridge (rope B)
    { prefab: 'pickups.herb', x: -31.5, z: -33 },    // NW timber ridge (rope C)
    { prefab: 'pickups.herb', x: -45, z: -33 },      // NW wood ridge (rope D)
    { prefab: 'pickups.herb', x: -15, z: -39 },      // NW stone2 ridge near wall
    { prefab: 'pickups.herb', x: 8, z: -19.5 },      // NE timber ridge (rooftop flag)
    { prefab: 'pickups.herb', x: 15, z: -28.5 },     // tavern ridge
    { prefab: 'pickups.herb', x: 30, z: -29 },       // NE stone2 ridge
    { prefab: 'pickups.herb', x: 43, z: -30 },       // NE wood ridge
    { prefab: 'pickups.herb', x: 22, z: -37.5 },     // NE timber ridge
    { prefab: 'pickups.herb', x: 36, z: -37.5 },     // NE stone ridge
    { prefab: 'pickups.herb', x: 28, z: -10.5 },     // E stone2 ridge
    { prefab: 'pickups.herb', x: 40.5, z: -10.5 },   // E timber ridge
    { prefab: 'pickups.herb', x: 29, z: 14 },        // E timber ridge
    { prefab: 'pickups.herb', x: 30, z: 32.5 },      // SE timber ridge
    { prefab: 'pickups.herb', x: 8.5, z: 40.5 },     // S wood ridge (street rope)
    { prefab: 'pickups.herb', x: -27.5, z: -8.5 },   // W stone2 ridge
    { prefab: 'pickups.herb', x: -39, z: -8.5 },     // W timber ridge
    { prefab: 'pickups.herb', x: -28, z: 15 },       // W stone ridge
    { prefab: 'pickups.herb', x: -40.5, z: 15 },     // W timber ridge
    { prefab: 'pickups.herb', x: -29, z: 32 },       // SW timber ridge
    { prefab: 'pickups.herb', x: -41, z: 32.5 },     // SW stone ridge
    { prefab: 'pickups.herb', x: -8.5, z: 40.5 },    // S timber ridge
    { prefab: 'pickups.herb', x: -21, z: 40.5 },     // S stone ridge
    // ==================== EXPANSION: NEW BUILDINGS ====================
    { prefab: 'buildings.church.cathedral', x: -54, z: -63, w: 14, d: 24, h: 10.5, roofH: 4.4 },
    { prefab: 'buildings.church.abbey', x: -73, z: -62, w: 11, d: 21, h: 8.8, roofH: 3.6 },
    { prefab: 'buildings.church.monastery', x: -21, z: -64, w: 10, d: 16, h: 6.2, roofH: 2.4 },
    { prefab: 'buildings.church.chapel', x: -12, z: -55, w: 5, d: 7, h: 4.2, roofH: 1.8 },
    { prefab: 'buildings.church.tallTower', x: -44.5, z: -70, w: 4, d: 4, h: 14.5 },
    { prefab: 'buildings.church.bellTower', x: -37, z: -74, w: 3, d: 3, h: 11.5 },
    { prefab: 'buildings.castle.keep', x: 54, z: -64, w: 12, d: 10, h: 6.5, roofH: 2.8 },
    { prefab: 'buildings.castle.greatHall', x: 38, z: -68, w: 14, d: 8, h: 5.4, roofH: 2.7 },
    { prefab: 'buildings.castle.cornerTower', x: 25, z: -73, w: 3.6, d: 3.6, h: 8.4 },
    { prefab: 'buildings.castle.cornerTower', x: 67, z: -73, w: 3.6, d: 3.6, h: 8.4 },
    { prefab: 'buildings.castle.cornerTower', x: 25, z: -51, w: 3.6, d: 3.6, h: 8.4 },
    { prefab: 'buildings.castle.cornerTower', x: 67, z: -51, w: 3.6, d: 3.6, h: 8.4 },
    { prefab: 'buildings.castle.tower', x: 21, z: -58, w: 4.4, d: 4.4, h: 10.5 },
    { prefab: 'buildings.castle.barbican', x: 13.5, z: -69, w: 9, d: 6, h: 5.2, roofH: 2.2 },
    { prefab: 'buildings.military.armory', x: 13.5, z: -59, w: 7, d: 5, h: 3.9, roofH: 1.6 },
    { prefab: 'buildings.military.guardhouse', x: 13, z: -50.5, w: 6, d: 5, h: 4, roofH: 1.8 },
    { prefab: 'buildings.military.siegeWorkshop', x: 72, z: -42, w: 11, d: 8, h: 4.2, roofH: 1.9 },
    { prefab: 'buildings.military.barracks', x: 72, z: -33, w: 11, d: 6, h: 3.8, roofH: 1.8 },
    { prefab: 'buildings.military.archeryRange', x: 72, z: -24, w: 12, d: 5, h: 3, roofH: 1.4 },
    { prefab: 'buildings.civic.guildhall', x: 72, z: -14, w: 9, d: 7, h: 5, roofH: 2.2, hollow: true, doorSide: 'S' },
    { prefab: 'buildings.civic.university', x: 72, z: -4.5, w: 11, d: 8, h: 6, roofH: 2.4 },
    { prefab: 'buildings.civic.bathhouse', x: 66, z: 15, w: 8, d: 6, h: 3.8, roofH: 1.8 },
    { prefab: 'buildings.market.exchange', x: 77, z: 23, w: 9, d: 6.5, h: 5, roofH: 2 },
    { prefab: 'buildings.civic.blacksmith', x: 83, z: 14, w: 6, d: 5, h: 3.2, roofH: 1.6 },
    { prefab: 'buildings.house.townhouse', x: 65, z: 33, w: 4.6, d: 7, h: 5.4, roofH: 2.2 },
    { prefab: 'buildings.house.townhouse', x: 71.5, z: 34, w: 4.6, d: 7, h: 5.4, roofH: 2.2 },
    { prefab: 'buildings.house.townhouse', x: 79.5, z: 34, w: 4.6, d: 7, h: 5.4, roofH: 2.2 },
    { prefab: 'buildings.farm.windmill', x: -73, z: -34, r: 2.2, h: 6.4 },
    { prefab: 'buildings.church.parish', x: -75, z: -14, w: 9, d: 16, h: 7.2, roofH: 3 },
    { prefab: 'buildings.house.cottage', x: -64, z: -33, w: 5.2, d: 4.2, h: 2.5, roofH: 1.6 },
    { prefab: 'buildings.house.hovel', x: -62, z: -26, w: 4.2, d: 3.5, h: 2.2, roofH: 1.2 },
    { prefab: 'buildings.house.longhouse', x: -64, z: 11.5, w: 9, d: 5.2, h: 2.8, roofH: 1.8 },
    { prefab: 'buildings.farm.dovecote', x: -63, z: 18.5, w: 3, d: 3, h: 5.4 },
    { prefab: 'buildings.farm.farmhouse', x: -74, z: 15, w: 7, d: 5, h: 3, roofH: 1.6 },
    { prefab: 'buildings.farm.barn', x: -73, z: 27, w: 9, d: 6, h: 3.8, roofH: 2.2 },
    { prefab: 'buildings.farm.silo', x: -66.5, z: 28, w: 3.4, d: 3.4, h: 5 },
    { prefab: 'buildings.military.stable', x: -73, z: 39, w: 10, d: 6, h: 3.2, roofH: 1.6 },
    { prefab: 'buildings.house.cottage', x: -63, z: 38, w: 5.2, d: 4.2, h: 2.5, roofH: 1.6 },
    { prefab: 'buildings.civic.townHall', x: -47, z: 57, w: 12, d: 8, h: 5.5, roofH: 2.6 },
    { prefab: 'buildings.civic.blacksmith', x: -13, z: 59, w: 6, d: 5, h: 3.2, roofH: 1.6 },
    { prefab: 'buildings.market.hall', x: -47, z: 72, w: 11, d: 7, h: 4.8, roofH: 2.2 },
    { prefab: 'buildings.market.granary', x: -13, z: 72, w: 7, d: 5, h: 4.2, roofH: 1.8 },
    { prefab: 'buildings.farm.farmhouse', x: -63, z: 68, w: 7, d: 5, h: 3, roofH: 1.6 },
    { prefab: 'buildings.house.longhouse', x: 23, z: 72, w: 9, d: 5.2, h: 2.8, roofH: 1.8 },
    { prefab: 'buildings.house.cottage', x: 33, z: 73, w: 5.2, d: 4.2, h: 2.5, roofH: 1.6 },
    { prefab: 'buildings.house.hovel', x: 42, z: 72, w: 4.2, d: 3.5, h: 2.2, roofH: 1.2 },
    { prefab: 'buildings.farm.barn', x: 56, z: 72, w: 9, d: 6, h: 3.8, roofH: 2.2 },
    { prefab: 'buildings.house.manor', x: 56, z: 60, w: 10, d: 7.5, h: 4.8, roofH: 2.2 },
    { prefab: 'buildings.military.stable', x: 68, z: 57, w: 10, d: 6, h: 3.2, roofH: 1.6 },

    // ==================== EXPANSION: STRUCTURES ====================
    { prefab: 'structures.fortification.wall', x: 46, z: -73, len: 42, axis: 'x', h: 3 },
    { prefab: 'structures.fortification.wall', x: 25, z: -62, len: 22, axis: 'z', h: 3 },
    { prefab: 'structures.fortification.wall', x: 67, z: -62, len: 22, axis: 'z', h: 3 },
    { prefab: 'structures.fortification.wall', x: 33.9, z: -51, len: 17.8, axis: 'x', h: 3 },
    { prefab: 'structures.fortification.wall', x: 58.1, z: -51, len: 17.8, axis: 'x', h: 3 },
    { prefab: 'structures.fortification.gatehouse', x: 46, z: -51, h: 6.4 },
    { prefab: 'structures.fortification.drawbridge', x: 46, z: -47.5, len: 4.2, width: 2.6 },
    { prefab: 'structures.fortification.watchtower', x: 20, z: -50, h: 4.6 },
    { prefab: 'structures.fortification.roundTower', x: 76, z: 71, r: 2.1, h: 6.5 },
    { prefab: 'structures.fortification.barricade', x: 64, z: 9.6 },
    { prefab: 'structures.fortification.ruinedWall', x: -83, z: -47.5, len: 6, h: 2.2, axis: 'x' },
    { prefab: 'structures.fortification.ruinedWall', x: -84, z: -2, len: 6, h: 2.2, axis: 'x' },
    { prefab: 'structures.fortification.palisadeWall', x: -85, z: 18, len: 24, axis: 'z', h: 2.2 },
    { prefab: 'structures.fortification.palisadeGate', x: -85, z: 34, ry: 1.5708 },
    { prefab: 'structures.fortification.palisadeWall', x: -85, z: 39.5, len: 7, axis: 'z', h: 2.2 },
    { prefab: 'structures.siege.trebuchet', x: 79, z: -72, s: 1 },
    { prefab: 'structures.siege.mangonel', x: 79, z: -65, s: 1 },
    { prefab: 'structures.siege.bombard', x: 79, z: -58, s: 1 },
    { prefab: 'structures.siege.scorpion', x: 73, z: -72, s: 1 },
    { prefab: 'structures.siege.batteringRam', x: 72.5, z: -62, s: 1 },
    { prefab: 'structures.siege.siegeTower', x: 73, z: -56, s: 1, h: 7.2 },
    { prefab: 'structures.siege.mantlet', x: 73, z: -67, s: 1 },
    { prefab: 'structures.market.stall', x: -12, z: 53, ry: 0, tone: 'red' },
    { prefab: 'structures.market.stall', x: -17, z: 53, ry: 0, tone: 'green' },
    { prefab: 'structures.market.stall', x: -22, z: 53, ry: 0, tone: 'red' },
    { prefab: 'structures.market.stall', x: 10, z: 53, ry: 0, tone: 'green' },
    { prefab: 'structures.market.stall', x: 15, z: 53, ry: 0, tone: 'red' },
    { prefab: 'structures.market.stall', x: 20, z: 53, ry: 0, tone: 'green' },
    { prefab: 'structures.market.stall', x: 25, z: 53, ry: 0, tone: 'red' },
    { prefab: 'structures.market.cross', x: -22, z: 60 },
    { prefab: 'structures.market.fountain', x: -24, z: 68, r: 1.35 },
    { prefab: 'structures.market.fountain', x: 20, z: 61, r: 1.35 },
    { prefab: 'structures.market.table', x: -19, z: 63, ry: 0.1 },
    { prefab: 'structures.market.table', x: -20, z: 66, ry: -0.2 },
    { prefab: 'structures.market.table', x: 17, z: 62, ry: 0.2 },
    { prefab: 'structures.market.table', x: 31, z: 68, ry: -0.1 },
    { prefab: 'structures.market.table', x: 49, z: 61, ry: 0.15 },
    { prefab: 'structures.camp.pavilion', x: 37, z: 59, s: 1, color: 9321010 },
    { prefab: 'structures.camp.tent', x: 30, z: 56, s: 1 },
    { prefab: 'structures.camp.tent', x: 30, z: 64, s: 1, color: 10194288 },
    { prefab: 'structures.camp.tent', x: 44, z: 56, s: 1, color: 10522477 },
    { prefab: 'structures.camp.tent', x: 45, z: 64, s: 1 },
    { prefab: 'structures.camp.tent', x: 40, z: 66.5, s: 1, color: 10194288 },
    { prefab: 'structures.camp.campfire', x: 36, z: 63.5, s: 1 },
    { prefab: 'structures.camp.cauldron', x: 43, z: 60, s: 1 },
    { prefab: 'structures.camp.supplyWagon', x: 48, z: 68, s: 1 },
    { prefab: 'structures.camp.hitchingPost', x: 64, z: 62 },
    { prefab: 'structures.camp.hitchingPost', x: 59, z: 66 },
    { prefab: 'structures.civic.gallows', x: -78, z: 72 },
    { prefab: 'structures.civic.gibbet', x: -78, z: 66 },
    { prefab: 'structures.civic.stocks', x: -78, z: 62 },
    { prefab: 'structures.civic.pillory', x: -73, z: 75 },
    { prefab: 'structures.civic.executionBlock', x: -71, z: 64 },
    { prefab: 'structures.civic.bellFrame', x: -74, z: 60 },
    { prefab: 'structures.yard.crypt', x: -9.5, z: -69 },
    { prefab: 'structures.yard.graveCross', x: -13.5, z: -73 },
    { prefab: 'structures.yard.graveCross', x: -10.5, z: -74 },
    { prefab: 'structures.yard.graveCross', x: -6.5, z: -73 },
    { prefab: 'structures.yard.graveCross', x: -13.8, z: -66 },
    { prefab: 'structures.yard.graveCross', x: -11, z: -63.5 },
    { prefab: 'structures.yard.graveCross', x: -7.5, z: -64 },
    { prefab: 'structures.yard.graveCross', x: -6.5, z: -69.5 },
    { prefab: 'structures.yard.fence', x1: -15.5, z1: -75.5, x2: -5, z2: -75.5 },
    { prefab: 'structures.yard.fence', x1: -15.5, z1: -75.5, x2: -15.5, z2: -68 },
    { prefab: 'structures.yard.fence', x1: -5, z1: -75.5, x2: -5, z2: -71 },
    { prefab: 'structures.market.well', x: 34, z: -57.5 },
    { prefab: 'structures.poles.torchPost', x: -8, z: 50.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 8, z: 50.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: -36, z: 70, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 56, z: 68, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: -40, z: -45.2, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: -18, z: -45.2, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 59.5, z: 10.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 59.5, z: -1.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: -60, z: -1.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 40, z: -45.5, h: 2.7 },
    { prefab: 'structures.poles.torchPost', x: 56, z: -45.5, h: 2.7 },
    { prefab: 'structures.poles.signpost', x: -7, z: 49.2 },
    { prefab: 'structures.poles.signpost', x: 7, z: -45.5 },
    { prefab: 'structures.poles.signpost', x: 59.5, z: 8.6 },
    { prefab: 'structures.poles.signpost', x: -59.5, z: 8.6 },
    { prefab: 'structures.poles.signpost', x: 52, z: -49 },

    // ==================== EXPANSION: UNDER-CITY TUNNEL ====================
    { prefab: 'tunnels.slopePortal', x: -30, z: 63, w: 3.2, h: 2.8, len: 6, drop: 3.58, steps: 11, elev: 0 },
    { prefab: 'tunnels.slopePortal', x: -30, z: -57, w: 3.2, h: 2.8, len: 6, drop: 3.58, steps: 11, elev: 0, ry: 3.1416 },
    { prefab: 'tunnels.straight', x: -30, z: -51, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -45, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -39, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -33, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -27, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -21, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -15, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -9, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: -3, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 3, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 9, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 15, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 27, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 33, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 39, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 45, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 51, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.straight', x: -30, z: 57, w: 3.2, len: 6, h: 2.8, elev: -3.58 },
    { prefab: 'tunnels.chamber', x: -30, z: 21, w: 6, d: 6, h: 3, elev: -3.58 },
    { prefab: 'tunnels.support', x: -30, z: 57, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: 45, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: 33, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: 15, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: -3, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: -15, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: -27, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: -39, w: 3, h: 2.6, elev: -3.42 },
    { prefab: 'tunnels.support', x: -30, z: -51, w: 3, h: 2.6, elev: -3.42 },

    // ==================== EXPANSION: INTERIOR (guildhall) ====================
    { prefab: 'interior.hearth.fireplace', x: 72, z: -16.5 },
    { prefab: 'interior.furniture.longTable', x: 69.9, z: -14.8, w: 2.4, d: 1 },
    { prefab: 'interior.furniture.bench', x: 69.9, z: -13.7, w: 1.8, d: 0.46 },
    { prefab: 'interior.furniture.cupboard', x: 75.4, z: -12.3 },
    { prefab: 'interior.furniture.barrelShelf', x: 75.3, z: -15.2 },
    { prefab: 'interior.furniture.stool', x: 73.4, z: -16.4 },

    // ==================== EXPANSION: PROPS ====================
    { prefab: 'props.container.chest', x: -31.8, z: 22.8, elev: -3.42, s: 1 },
    { prefab: 'props.container.strongbox', x: -31.8, z: 20.4, elev: -3.42, s: 0.8 },
    { prefab: 'props.crate', x: -28.2, z: 22.6, elev: -3.42, s: 0.85, ry: 0.3 },
    { prefab: 'props.barrel', x: -28.3, z: 19.4, elev: -3.42, s: 1 },
    { prefab: 'props.container.amphora', x: -31.5, z: 19.2, elev: -3.42, s: 1 },
    { prefab: 'props.workshop.brazier', x: -28.6, z: 21, elev: -3.42 },
    { prefab: 'props.barrel', x: -31.1, z: 51, elev: -3.42, s: 1 },
    { prefab: 'props.crate', x: -28.95, z: 39, elev: -3.42, s: 0.8, ry: 0.3 },
    { prefab: 'props.container.chest', x: -31.08, z: -9, elev: -3.42, s: 0.8 },
    { prefab: 'props.container.amphora', x: -28.95, z: -27, elev: -3.42, s: 1 },
    { prefab: 'props.barrel', x: -31.1, z: 9, elev: -3.42, s: 0.9 },
    { prefab: 'props.crate', x: -28.95, z: -39, elev: -3.42, s: 0.85, ry: 0.2 },
    { prefab: 'props.market.goodsStack', x: -14.5, z: 53.5 },
    { prefab: 'props.market.goodsStack', x: 12.5, z: 53.5 },
    { prefab: 'props.market.produceBasket', x: -9.5, z: 51.5 },
    { prefab: 'props.market.produceBasket', x: 8.2, z: 51.5 },
    { prefab: 'props.market.breadTray', x: 16.5, z: 51.6 },
    { prefab: 'props.market.fishRack', x: 23.5, z: 51.5 },
    { prefab: 'props.barrel', x: -25, z: 55.5, s: 0.9 },
    { prefab: 'props.crate', x: -8.7, z: 56, s: 0.8, ry: 0.2 },
    { prefab: 'props.sack', x: 8.7, z: 56.2 },
    { prefab: 'props.container.basket', x: 17.5, z: 55.8, s: 1 },
    { prefab: 'props.container.tub', x: -18.5, z: 57.5, s: 1 },
    { prefab: 'props.hayBale', x: -60.5, z: 72.6, ry: 0.4 },
    { prefab: 'props.farm.haystack', x: -57, z: 72.8 },
    { prefab: 'props.farm.haystack', x: 48.5, z: 73.2 },
    { prefab: 'props.farm.trough', x: -72.2, z: 33 },
    { prefab: 'props.hayBale', x: 62.5, z: 61.8, ry: 1.1 },
    { prefab: 'props.container.grainSacks', x: 62, z: 64, s: 1 },
    { prefab: 'props.container.chest', x: 30, z: 56.8, s: 1 },
    { prefab: 'props.camp.bedroll', x: 31.2, z: 58.2 },
    { prefab: 'props.camp.bedroll', x: 45.4, z: 65.6, ry: 0.4 },
    { prefab: 'props.container.chest', x: 66.5, z: 65.5, s: 1 },
    { prefab: 'props.container.chest', x: -55, z: 58.2, s: 1 },
    { prefab: 'props.workshop.weaponRack', x: 60.2, z: -54.4 },
    { prefab: 'props.workshop.shieldRack', x: 63.2, z: -54.4 },
    { prefab: 'props.workshop.armorStand', x: 57.2, z: -54.4 },
    { prefab: 'props.workshop.trainingDummy', x: 40, z: -56 },
    { prefab: 'props.workshop.archeryTarget', x: 37, z: -56 },
    { prefab: 'props.workshop.brazier', x: 50, z: -54.5 },
    { prefab: 'props.workshop.brazier', x: 38, z: -54 },
    { prefab: 'props.container.grainSacks', x: 30.8, z: -56, s: 1 },
    { prefab: 'props.crate', x: 29, z: -56.2, s: 0.8, ry: 0.2 },
    { prefab: 'props.workshop.brazier', x: -38, z: -50.5 },
    { prefab: 'props.workshop.brazier', x: -18, z: -50.5 },
    { prefab: 'props.container.amphora', x: -67, z: -51, s: 1 },
    { prefab: 'props.container.amphora', x: -68, z: -51.2, s: 0.9 },
    { prefab: 'props.container.basket', x: -41, z: -50, s: 1 },
    { prefab: 'props.container.chest', x: -62.5, z: -49.8, s: 1 },
    { prefab: 'props.farm.plow', x: -63, z: 30.8 },
    { prefab: 'props.farm.scarecrow', x: -64, z: 24.2 },
    { prefab: 'props.farm.beehive', x: -59, z: 32 },
    { prefab: 'props.farm.quern', x: -60, z: 26 },
    { prefab: 'props.farm.millstone', x: -58.2, z: 21 },
    { prefab: 'props.farm.firewoodPile', x: -58.2, z: 34.5 },
    { prefab: 'props.farm.trough', x: -62, z: 33.2 },
    { prefab: 'props.hayBale', x: -64.8, z: 23.2, ry: 0.6 },
    { prefab: 'props.hayBale', x: -61, z: 42, ry: 0.2 },
    { prefab: 'props.container.grainSacks', x: -69.6, z: 15.6, s: 1 },
    { prefab: 'props.crate', x: -60.2, z: 15.6, s: 0.8, ry: 0.2 },
    { prefab: 'props.barrel', x: -58.3, z: 13.6, s: 1 },
    { prefab: 'props.workshop.anvil', x: 82.5, z: 18.2 },
    { prefab: 'props.workshop.bellows', x: 84.3, z: 18.2 },
    { prefab: 'props.workshop.forgeHearth', x: 83, z: 9.4 },
    { prefab: 'props.workshop.grindstone', x: 60.6, z: -36.5 },
    { prefab: 'props.workshop.workbench', x: 60.4, z: -34 },
    { prefab: 'props.workshop.weaponRack', x: 60.8, z: -30.5 },
    { prefab: 'props.workshop.shieldRack', x: 60.8, z: -28.2 },
    { prefab: 'props.workshop.trainingDummy', x: 60.8, z: -26.4 },
    { prefab: 'props.workshop.archeryTarget', x: 60.6, z: -23.2 },
    { prefab: 'props.workshop.archeryTarget', x: 61.6, z: -21 },
    { prefab: 'props.market.goodsStack', x: 70.8, z: 18.2 },
    { prefab: 'props.market.produceBasket', x: 66.8, z: 20.5 },
    { prefab: 'props.market.breadTray', x: 69.5, z: 20.5 },
    { prefab: 'props.market.fishRack', x: 63.5, z: 20 },
    { prefab: 'props.barrel', x: 70.6, z: 11.2, s: 1 },
    { prefab: 'props.crate', x: 71.8, z: 11.2, s: 0.8, ry: 0.3 },
    { prefab: 'props.sack', x: 70, z: 21 },
    { prefab: 'props.container.tub', x: 62.2, z: 11.3, s: 1 },
    { prefab: 'props.container.chest', x: 83.2, z: 26.5, s: 1 },
    { prefab: 'props.container.strongbox', x: 75, z: 29, s: 0.8 },

    // ==================== EXPANSION: FLAGS ====================
    { prefab: 'traversal.flag', x: -8, z: 51.8, poleH: 4.8, color: 12729138, ry: 0 },
    { prefab: 'traversal.flag', x: 47, z: 50.5, poleH: 4.8, color: 14267466, ry: Math.PI },
    { prefab: 'traversal.flag', x: -6, z: -48, poleH: 4.8, color: 5073476, ry: Math.PI / 2 },
    { prefab: 'traversal.flag', x: -45, z: -49.5, poleH: 4.8, color: 14267466, ry: 0 },
    { prefab: 'traversal.flag', x: 7, z: -56, poleH: 5, color: 12729138, ry: Math.PI / 2 },
    { prefab: 'traversal.flag', x: 60.5, z: 27, poleH: 4.8, color: 5073476, ry: 0 },
    { prefab: 'traversal.flag', x: -60.5, z: 23, poleH: 4.8, color: 12729138, ry: 0 },

    // ==================== EXPANSION: PICKUPS ====================
    { prefab: 'pickups.herb', x: -54, z: -63 },
    { prefab: 'pickups.herb', x: -73, z: -62 },
    { prefab: 'pickups.herb', x: -21, z: -64 },
    { prefab: 'pickups.herb', x: -44.5, z: -70 },
    { prefab: 'pickups.herb', x: -37, z: -74 },
    { prefab: 'pickups.herb', x: -12, z: -55 },
    { prefab: 'pickups.herb', x: 54, z: -64 },
    { prefab: 'pickups.herb', x: 38, z: -68 },
    { prefab: 'pickups.herb', x: 25, z: -73 },
    { prefab: 'pickups.herb', x: 67, z: -73 },
    { prefab: 'pickups.herb', x: 25, z: -51 },
    { prefab: 'pickups.herb', x: 67, z: -51 },
    { prefab: 'pickups.herb', x: 46, z: -51 },
    { prefab: 'pickups.herb', x: 13.5, z: -69 },
    { prefab: 'pickups.herb', x: 13.5, z: -59 },
    { prefab: 'pickups.herb', x: 13, z: -50.5 },
    { prefab: 'pickups.herb', x: 21, z: -58 },
    { prefab: 'pickups.herb', x: 72, z: -42 },
    { prefab: 'pickups.herb', x: 72, z: -33 },
    { prefab: 'pickups.herb', x: 72, z: -24 },
    { prefab: 'pickups.herb', x: 72, z: -14 },
    { prefab: 'pickups.herb', x: 72, z: -4.5 },
    { prefab: 'pickups.herb', x: 66, z: 15 },
    { prefab: 'pickups.herb', x: 77, z: 23 },
    { prefab: 'pickups.herb', x: 65, z: 33 },
    { prefab: 'pickups.herb', x: 68, z: 57 },
    { prefab: 'pickups.herb', x: -73, z: -34 },
    { prefab: 'pickups.herb', x: -75, z: -14 },
    { prefab: 'pickups.herb', x: -74, z: 15 },
    { prefab: 'pickups.herb', x: -73, z: 27 },
    { prefab: 'pickups.herb', x: -66.5, z: 28 },
    { prefab: 'pickups.herb', x: -73, z: 39 },
    { prefab: 'pickups.herb', x: -64, z: 11.5 },
    { prefab: 'pickups.herb', x: -47, z: 57 },
    { prefab: 'pickups.herb', x: -13, z: 59 },
    { prefab: 'pickups.herb', x: -47, z: 72 },
    { prefab: 'pickups.herb', x: -13, z: 72 },
    { prefab: 'pickups.herb', x: 23, z: 72 },
    { prefab: 'pickups.herb', x: 56, z: 60 },
    { prefab: 'pickups.herb', x: 56, z: 72 },

  ],

  zombieSpawns: [
    // market square / main roads
    { x: -8, z: 12 }, { x: 8, z: 10 }, { x: 0, z: 15 }, { x: -13, z: 4 },
    { x: 12, z: 2 }, { x: -2, z: -7 }, { x: 0, z: 31 }, { x: -2, z: 38 },
    { x: 37.5, z: 5 }, { x: -37.5, z: 5 }, { x: 3, z: 6 }, { x: -17, z: 12 },
    // north-east / tavern quarter
    { x: 6, z: -25 }, { x: 20, z: -24 }, { x: 28, z: -18 }, { x: 38, z: -22 },
    { x: 30, z: -34 }, { x: 38, z: -33.5 }, { x: 50, z: -12 }, { x: 27, z: 5 },
    // north-west / church close
    { x: -8.8, z: -17.5 }, { x: -5.2, z: -27.8 }, { x: -26.5, z: -14.5 }, { x: -22, z: -27 },
    { x: -41, z: -13 }, { x: -24, z: -4 }, { x: -7, z: -24 }, { x: -15, z: -14 },
    // south-east / south-west
    { x: 18, z: 36 }, { x: 26.2, z: 36.8 }, { x: 42, z: 37 }, { x: 2.5, z: 39.5 },
    { x: -19, z: 36 }, { x: -21, z: 36.8 }, { x: -48, z: 36 }, { x: -20, z: 14 },
    { x: -48, z: 14 }, { x: -36, z: 5 },
    // expansion districts / castle / under-city streets
    { x: -10, z: 50.5 }, { x: 10, z: 50.5 }, { x: -21.5, z: 57 }, { x: -38, z: 58 }, { x: -60, z: 62 }, { x: -48, z: 64 }, { x: -22, z: 64 }, { x: 12, z: 60 },
    { x: 26, z: 62 }, { x: 34, z: 56 }, { x: 46, z: 60 }, { x: 56.5, z: 65 }, { x: 66, z: 68 }, { x: 70, z: 63 }, { x: -20, z: 73 }, { x: 0, z: 70 },
    { x: 14, z: 70 }, { x: 38, z: 69 }, { x: 0, z: -50 }, { x: -36, z: -49.5 }, { x: -54, z: -49 }, { x: -68, z: -50 }, { x: -36, z: -53 }, { x: -24, z: -50 },
    { x: -8, z: -60 }, { x: -3, z: -52 }, { x: 6, z: -63 }, { x: 22, z: -52 }, { x: 32, z: -56 }, { x: 36, z: -47.5 }, { x: 54, z: -47.5 }, { x: 60, z: -47 },
    { x: 80, z: -55 }, { x: 84, z: -70 }, { x: 60, z: 5 }, { x: 75, z: 5 }, { x: 60, z: -5 }, { x: 72, z: -19.5 }, { x: 80, z: 8 }, { x: 64, z: 26 },
    { x: 75, z: 28 }, { x: 74, z: 40 }, { x: 62, z: 21 }, { x: 83, z: 38 }, { x: -59, z: 5 }, { x: -70, z: 5 }, { x: -62, z: -8 }, { x: -66, z: -20 },
    { x: -71, z: 21.5 }, { x: -62, z: 28 }, { x: -71, z: 34 }, { x: -58, z: 40 }, { x: -69, z: 43.5 }, { x: -82, z: 28 },
  ],
};
