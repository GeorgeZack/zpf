// ZPF hand-authored map: a large medieval market town built as a parkour
// showcase. Load it with `?map=market-town` (aliases: `?map=town`,
// `?map=market`). The original test village stays the default map.
//
// Layout (north = -z, south = +z; ground y = 0):
//   - Wall ring: 112 x 90 m fortified town wall with gates north/south,
//     ceremonial arches into the market square, and four climbable watchtowers.
//   - Market square (x -21..21, z -14..26): well, ten climbable stalls, flags,
//     awnings, carts, tables and a chain of low props for hop routes.
//   - Church close (north-west): a 6.2 m nave + 9.2 m tower, a fenced
//     graveyard of gravestone hop-platforms, and a banner pole.
//   - Artisans' yard (west): hay/crate/barrel hopping line, balance-beam
//     fences and a storage cluster.
//   - Livery corral (east): fenced paddock with cart, hay and barrels.
//   - Rooftop network: 40 roofed buildings whose roofs are linked by 11
//     tightropes, including 8-10 m ropes across the main/high streets and
//     ropes off the corner watchtowers.
//
// Objects still build in category order (buildings -> structures -> props ->
// traversal -> pickups), so traversal anchors find roofs/walls automatically.

export const MARKET_TOWN = {
  name: 'Market town of Highcross',

  bounds: { minX: -62, maxX: 62, minZ: -50, maxZ: 52 },
  playerSpawn: { x: 0, z: 41.5, yaw: 0 },

  // Ground planes are sized for the full walled town (world.js reads this
  // block when present; the original village keeps its hard-coded ground).
  ground: {
    outerRadius: 145,
    outerRepeat: 50,
    base: { tex: 'cobble', x: 0, z: 1, w: 116, h: 96 },
    overlays: [
      // Broad dirt main roads (north-south avenue + east-west high street)
      { tex: 'dirt', x: 0, z: 1, w: 5.6, h: 96 },
      { tex: 'dirt', x: 0, z: 5, w: 114, h: 5.6 },
      // Churchyard green
      { tex: 'grass', x: -15.5, z: -20.75, w: 12, h: 10.5 },
      // Livery paddock
      { tex: 'grass', x: 44.5, z: -2.5, w: 17, h: 8 },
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
    { prefab: 'structures.fortification.wall', x: -56, z: 1, len: 90, axis: 'z', h: 3.0 },
    { prefab: 'structures.fortification.wall', x: 56, z: 1, len: 90, axis: 'z', h: 3.0 },

    // -- gates: outer north/south gates + market square north/south arches ----
    { prefab: 'structures.fortification.gate', x: 0, z: 46 },
    { prefab: 'structures.fortification.gate', x: 0, z: -44 },
    { prefab: 'structures.fortification.gate', x: 0, z: 28.5 },
    { prefab: 'structures.fortification.gate', x: 0, z: -15.5 },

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
    { prefab: 'props.hayBale', x: -30.8, z: -1.8, ry: 0.6 },
    { prefab: 'props.crate', x: -28.2, z: -1.4, s: 0.95, ry: 0.3 },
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
    { prefab: 'props.barrel', x: -31.5, z: 36.9, s: 1.0 },
    { prefab: 'props.crate', x: -44.5, z: 36.9, s: 0.85, ry: 0.4 },
    { prefab: 'props.barrel', x: -3.9, z: 36.0, s: 1.0 },
    { prefab: 'props.barrel', x: -14.2, z: 40.5, s: 1.0 },
    { prefab: 'props.barrel', x: -30.5, z: 44.3, s: 1.0 },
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
    { x: -10, z: -17.5 }, { x: -5.2, z: -27.8 }, { x: -26.5, z: -14.5 }, { x: -28, z: -27 },
    { x: -41, z: -13 }, { x: -30, z: -4 }, { x: -7, z: -24 }, { x: -15, z: -14 },
    // south-east / south-west
    { x: 18, z: 36 }, { x: 26.2, z: 36.8 }, { x: 42, z: 37 }, { x: 2.5, z: 39.5 },
    { x: -19, z: 36 }, { x: -28, z: 38 }, { x: -48, z: 36 }, { x: -20, z: 14 },
    { x: -48, z: 14 }, { x: -36, z: 5 },
  ],
};
