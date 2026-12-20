# ZPF — Zombie Power Fantasy

A tiny Doom-flavoured first-person parkour brawler-in-the-making: **2D sprite
characters shambling through a real 3D medieval test village**, built with
[Three.js](https://threejs.org) (WebGL2). No build step, no asset files —
textures and sprites are drawn procedurally in code at startup.

![The village square in daylight](docs/screenshot.png)

## Run it

You need a local HTTP server (ES modules + pointer lock don't work from
`file://`), and Three.js is loaded from the jsDelivr CDN (pinned to
`three@0.160.0`), so the first load needs internet access.

```sh
./run.sh            # or: python3 -m http.server 8000
# then open http://localhost:8000/
```

Add `?demo=1` for an autopilot scene (camera drifts, fists swing at wandering
zombies) — handy for screenshots or a quick look.

Open **`?fly=1`** (aliases `?flying=1`, `?flight=1`) for free-flight mode:
you start hovering 8 m above the spawn with no gravity or collision. `WASD`
flies relative to your view, `Space` rises, `C` / `Ctrl` descends, and holding
**`Shift` boosts speed from 14 m/s to 90 m/s** for extremely fast travel
across the map. Click the canvas to capture the mouse for look (click-drag
also works; `Esc` releases/pauses as usual).

## Maps

The default is the compact test village (`js/map.js`). A second, much larger
parkour showcase map is available at:

```
http://localhost:8317/?map=market-town     # aliases: ?map=town, ?map=market
```

**Market town of Highcross** is a sprawling **176 × 158 m** medieval market town
(the old 112 × 90 m walled core plus extramural districts and an under-city
tunnel) built to exercise every traversal mechanic and prefab family:

- **Old walled core** — market square with ten climbable stall booths, well,
  carts, tables, church close, artisans' yard, livery corral, craft props, 11
  tightropes, four corner watchtowers, and four gates (N/S plus new E/W
  high-street gates).
- **South fairground** — rows of stalls and goods, market cross, two fountains,
  camp of tents/pavilion/campfires/cauldron/supply wagon, longhouses, cottages,
  manor, barns, stable, and a civic justice corner (gallows, gibbet, stocks,
  pillory, execution block, bell frame).
- **North-west cathedral & abbey close** — cathedral, abbey, monastery, chapel,
  tall tower, bell tower, crypt, wooden grave crosses and fenced graveyard.
- **North-east castle & siege yard** — walled bailey with four corner towers,
  gatehouse and drawbridge, keep, great hall, castle tower, barbican, armory,
  guardhouse, watchtower, plus a siege yard with trebuchet, mangonel, bombard,
  scorpion, battering ram, siege tower and mantlet.
- **East guild quarter** — siege workshop, barracks, archery range, a hollow
  enterable guildhall furnished with interior pieces, university, bathhouse,
  merchant exchange, blacksmith, townhouses, workshops and market clutter.
- **West farm quarter** — windmill, parish church, barn, silo, dovecote,
  stables, farmhouse, cottage, hovel, longhouse, palisade gate, troughs, plow,
  scarecrow, beehives, haystacks, quern, millstone and firewood.
- **Under-city tunnel** — two surface slope portals at `x = -30` (south `z=63`,
  north `z=-57`, drop 3.58 m) connected by 18 straight galleries, timber
  supports, lanterns and a treasure chamber beneath the old town; built on the
  flat terrain heightfield so ground meshes are cut cleanly at the entrances.
- **Route rewards** — 86 herbs on roofs, awnings, towers, gate lintels and wall
  tops; 92 ground zombie spawns spread across every district; 18 flags and 11
  tightropes. **550 objects total.**

Map selection lives in `js/map.js` (`MAPS`, `getMap`) and wire-up in
`js/world.js` reads `?map=` (unknown names fall back to the village). Maps can
optionally define a `ground` block (base cobble plane + dirt/grass overlays) for
larger footprints; the village keeps its original hard-coded ground.

### Observation test mode (`?test=1`)

Open `http://localhost:8317/?test=1` (it **always forces the built-in
market-town map**, ignoring `?map=` and saved drafts):

- **Top-down camera 32 m above the church tower** (FOV 78), starting straight
  down over the tower with the normal HUD hidden; a small top-left test status
  panel shows the bait countdown, zombie/horde/pack/loner counts, the current
  phase and live tower-climb stats (`on tower`, zombie-pyramid piled/size,
  active climbers, dissipating notice). Press `F1` for the normal debug stats
  overlay.
- The camera **turns with the normal look controls**: click the canvas to
  capture the mouse and move it like normal FPS look (yaw spins the overhead
  view, pitch tilts from straight down up toward the horizon so you can look
  across the map), or click-drag without capturing; on touch, drag the right
  side. `Esc` releases the mouse without pausing, and clicking recaptures it.
  The camera stays anchored 32 m above the church tower (falling back to the
  map centre if no tower is present).
- Spawns a **1,000-zombie natural horde** (not a debug horde) around the map; it
  converges on the church tower.
- A visible **bait avatar** (the normal player body rig, with **no camera
  attached**) **starts perched on top of the church tower** (market-town
  `(-7.8, 9.29, -32.5)`, the nearest tall church tower) and holds there for
  the whole run until it disappears. This is the extreme horde/stacking test:
  the 9.2 m tower forces the maximum **8-tier zombie pyramid** (rows
  8-7-6-5-4-3-2-1 = **36 base zombies**) before climbers can crawl over the
  pile and reach the tiny tower top.
- At **90 s** the bait disappears (rig hidden, removed from zombie
  senses/attacks). The horde searches the last bait spot, loses interest after
  the search timeout, resumes sweeping, and then **dissipates gradually**:
  outer packs peel off one at a time while the rest of the horde keeps moving
  (the HUD shows `horde dissipating`), rather than all packs snapping to idle
  in one frame.
- Console helpers: `__zpf.testInfo()` (includes phase/tower/pyramid/stacking
  counts, dissipating hordes and camera look yaw/pitch), `__zpf.ladderInfo()`
  (active pyramid anchors, layers, base/climber counts and totals) and
  `__zpf.setTestTime(seconds)` for scripting/skipping time in tests.
- Camera position is independent of the bait and stays anchored above the
  church tower while its look direction follows the test player's look input;
  the sun/shadow frustum also stays centred on the tower.
- The test camera renders zombies with the baked **top-down overhead sprite
  band** (all 8 yaw views) aligned to screen axes. Top-down billboards are
  lifted ~0.14 units above the ground to prevent z-fighting with the ground
  mesh, so sprites no longer flash in/out or pop between side/top bands.
  Overlapping sprite depth is deterministic too: the zombie batch uses strict
  `LessDepth` testing with stable instance order (equal-depth overlaps keep the
  same winner every frame) and high/overhead bands skip vertical bob, which
  could otherwise swap layer order in dense crowds.

## Level editor

Open **`/editor.html`** (e.g. `http://localhost:8317/editor.html?map=market-town`).

- **Drag & drop prefabs** from the left palette onto the map, or double-click a
  prefab to place it at the view centre. Click an object to select it, drag to
  rearrange, Shift+click to toggle multiple, or **left-drag empty space to
  box-select** (Shift+drag adds). Dragging any selected object or using the
  arrow keys moves the whole selection together.
- **Palette**: category filters + tag-aware search, and procedurally drawn
  prefab thumbnails/tooltips from `js/prefab-manifest.js`. Layer visibility
  toggles in the map Inspector hide whole categories while authoring.
- **Rotate / duplicate / delete** with the toolbar or `Q` / `E`, `Ctrl+D`,
  `Delete`. Buildings and interior pieces rotate freely in **1° steps** — their
  oriented colliders (OBB), roof slopes and eave climb lips rotate with them
  in-game. Stalls, gates and siege engines use 90° steps; props and flags use
  configurable steps; walls toggle axis; fence runs and tightrope endpoints
  rotate around their midpoint. **Alt+Q / Alt+E** (or Pivot L/R) rotates the
  whole selection around its group pivot.
- **Copy/paste** — `Ctrl+C` copies the selection; `Ctrl+V` pastes it at the
  cursor with relative offsets preserved.
- **Draw tool (`B`)** — drag to create axis-aligned walls or fences, tightropes
  anchored to the surface under each endpoint, or a texture-painted road strip
  using the current Paint brush settings.
- **Scatter brush (`N`)** — pick an asset with **Use selected prefab**, then
  drag to scatter copies inside the brush with adjustable size, density, random
  rotation and optional random scale. Collisions and tunnel openings are
  skipped automatically; each stroke is one undo step.
- **Validation (`Validate`)** — map lint modal checks blocked player/zombie
  spawns, building footprint overlaps, out-of-bounds objects, tunnel entries
  without flat/valid terrain and ground reachability (flood-fill from spawn);
  results are clickable to select the offending object/spawn.
- **Named snapshots & camera views** — save/restore up to 12 in-browser
  snapshots of the map and bookmark camera angles from the map Inspector.
- **Interior focus (dollhouse cutaway)**: with a hollow building selected, press
  `I`, the **Edit interior (dollhouse)** Inspector button, or pick it from the
  toolbar flow. Exterior objects/ground/markers are hidden, the roof and
  camera-facing walls are cut away dynamically as you orbit (`right-drag`), and
  the camera frames the interior; `WASD` moves, wheel zooms in/out, `PageUp` /
  `PageDown` raise/lower the camera target, and `I` / `Esc` / **Exit** restores
  the full map and previous camera.
- **Hollow / enterable buildings**: select any building (except the windmill)
  and tick **Hollow / enterable shell** in the Inspector, then choose the door
  side (`S/N/E/W`) and optional window openings. The builder emits real-thickness
  wall segments, doorway/window gaps, a raised floor slab and matching
  per-wall colliders while keeping the roof/eave parkour profile. Furnish the
  interior with the **Interior** palette (walls/doorways/arches/windows, loft
  floors, stairs/ladder, railing, hearth, bed, table, bench, stool, cupboard,
  barrel rack, cellar hatch).
- **Inspector** (right) edits position, rotation and every prefab option
  (building `w/d/h/roofH`, hollow/door/windows, wall length/axis, flag
  colour/pole height, tightrope endpoints, spawn positions, map bounds/name).
- **Terrain sculpting**: press `R` (or the Terrain button) for a heightfield
  sculpt tool. The first stroke creates a 1 m grid covering the map bounds
  (`map.terrain`); use Raise, Lower, Smooth or Flatten brushes with adjustable
  size/strength. The ground mesh updates live during the stroke, and prefabs
  snap to the terrain height at their position (use the Inspector **Elevation**
  field for an explicit override, e.g. tunnel/furniture floors). Base ground,
  overlays and the ground-paint layer are draped over the heightfield. Reset
  with **Reset terrain flat**.
- **Tunnels**: the Tunnels palette contains earth-covered masonry pieces
  (`portal`, `straight`, `slopeDown`, `slopePortal`, `corner`, `junction`,
  `chamber`, `support`) that cut an opening in the terrain heightfield and
  provide their own floor/wall/ceiling colliders. Connect portal/straight
  pieces for a passage, use corners/junctions to branch, or a chamber for a
  larger room. `slopeDown` / `slopePortal` descend in stepped levels from their
  high **+Z** end (terrain level) to a low **−Z** end (`drop` metres down,
  default 2.8 m) — connect a flat tunnel at the low end with its Inspector
  **Elevation** set to `surface − drop`. Terrain heightfield must exist (use the
  Terrain tool) so the ground mesh is cut for below-ground passages. Flatten
  terrain under a tunnel footprint first for clean entrances.
- **Ground texture painting**: press `P` (or the Paint button) and brush
  Cobble, Dirt, Grass, Mud, Ash, Blood, Rock, Moss, Sand, Snow or Eraser onto
  the ground with adjustable size and opacity. Strokes are stored in world
  space in `map.groundPaint` and replay identically in the editor and in-game
  (draped over the terrain when a heightfield exists). The same brush engine in
  `js/ground-paint.js` is designed to be reused later for projected building
  decals (e.g. blood splatters wrapping onto walls and ground).
- **Spawns**: drag the green player-spawn arrow and red zombie-spawn markers,
  add/delete zombie spawns from the inspector.
- **Save / load**: `Save` (`Ctrl+S`) writes a local draft to `localStorage`;
  `map.js` automatically loads saved drafts over built-in maps (use `?source=1`
  to ignore drafts, or Revert in the editor to restore the source).
  `Export JS` downloads a ready-to-use `js/maps/<id>.js` module; `Export JSON`
  / `Import` exchange editable JSON/modules. `Play` saves and reuses/reloads a
  game preview tab for quick live playtesting.
- **3D view**: the editor uses a perspective orbit camera by default. `W A S D`
  moves the camera across the ground (`Shift` faster), right-drag orbits around
  the target, middle-drag / `Shift+right-drag` / `Space+drag` pans, wheel zooms
  toward the cursor, `F` fits the map, and `T` toggles top-down/3D view (toolbar
  `Top`/`3D` button). Picking, dragging, painting and dropping all raycast
  against the ground in 3D.
- **QoL**: undo/redo (`Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y`), grid + snap sizes,
  arrow-key nudge, palette search, unsaved indicator, and a `?` shortcuts
  panel. Inspector edits keep input focus while the world updates live.
- Debug hooks are exposed at `window.__editor` for scripting/tests.

## Heightmap / terrain editor

Open **`/terrain.html`** (e.g. `http://localhost:8317/terrain.html?map=market-town`),
or click **Heightmap →** in the level editor. It is a dedicated 2D heightfield
authoring tool sharing the same maps, drafts and Export JS format:

- **Sculpt brushes:** Raise, Lower, Smooth, Flatten, Noise (random roughing),
  Terrace (quantized steps), Erode (thermal-style relaxation) and **Grade line**
  (drag a start→end strip to flatten roads/ramps/tunnel approaches to a linear
  grade between endpoint heights). Adjustable brush size, strength, falloff and
  terrace step.
- **PNG heightmap import/export:** 8-bit grayscale PNG brightness maps linearly
  onto a configurable min/max height range (default −4…12 m), resampled to the
  map grid; export uses the same range and writes `<map>-heightmap.png`.
  Height grids can also be exported as JSON with full metadata.
- **Preview:** hypsometric colour ramp with hillshade, slope rock tint,
  contour lines (configurable interval), grid, and orange tunnel-footprint
  overlays (with high-end markers for slopes/portals) so entrances align.
- **Terrain texture painting:** brush Grass, Dirt, Cobble, Mud, Ash, Rock, Moss,
  Sand, Snow or Erase into `map.groundPaint`; **Auto rock on slopes** blankets
  cells steeper than the configurable slope threshold with rock texture.
- **Undo/redo**, reset flat, smooth all, fit height range, live stats (min/max/
  mean, non-zero cells, max slope), Save draft, Export JS, Open in Level Editor
  and Play.
- Map drafts are revision-aware: stale drafts from before a source update are
  ignored automatically (use `?draft=1` to force one).

## Controls

| Input | Action |
|-------|--------|
| `W A S D` / arrows | move (mouse-look with pointer lock) |
| Mouse | look around |
| `Space` | jump / wall-jump — jump is also what starts every grab |
| Hold right-click / `G` | grappling hook (reel in, swing, release to fly) |
| Click / `F` / `E` | punch / kick |
| `Shift` | sprint |
| `C` | hold to sneak — quiet crouch-walk, softer landings, lower camera |
| `M` / `R` / `Esc` | minimap / reset / pause |
| `B` | toggle collision wireframes (debug) |
| `T` | toggle third-person debug camera (`Esc`-friendly; wheel zooms) |
| `F1` | toggle the live debug stats overlay (FPS, frame ms, draw calls, memory, batches, zombies/swarms, player motion/stealth/noise, wave/HP, map) |

**Traversal — purple means usable.** Jump into a purple-marked surface heading
toward it to catch it; running or falling past never snags you.

- **Walls / buildings / church tower:** jump at the handholds, hang, shimmy
  sideways along walls and around corners, push toward the wall to climb
  hand-over-hand, push away to drop, `Space` to leap to the next ledge.
- **Roof overhang eave lips:** the purple grip strips along the overhanging
  south/north eave edges can be grabbed directly from below/outside — jump at
  the lip and you hang from the overhang, then climb over onto the roof slope.
  Gable-end sheer sides are not overhang-grabbable (the wall handholds remain
  the way up those faces).
- **Market stalls / lamp posts / flag poles:** same jump-grab; each is a
  climbable target (stall awnings top out at 2.45 m, lamp posts at 3.0 m).
- **Tightropes (purple ropes strung between roof edges across alley gaps):**
  - **Walk onto a rope only at its origin/end points** — stand on either roof
    near the endpoint and move along the rope's direction; you step onto it
    and balance-walk across at a careful pace (`W/S` along, `Space` hops off).
    You cannot climb onto the middle of the rope to start walking.
  - **Collide with the rope mid-span** while jumping/falling (away from the
    ends) and you catch it, hanging beneath with the rope above you, then inch
    along very slowly. Reaching an endpoint pulls you up onto its roof edge;
    `Space` lets go with a hop.
- **Flags (colored banner + purple update rungs):** jump at the flag *cloth* to
  catch it — the cloth wraps around the pole toward you and you swing as a
  pendulum. Steer with WASD, `Space` to fly off with a boost. The pole itself
  is climbable too.
- **Low props** (barrels, crates, sacks, hay, tables, gravestones, well rim,
  cart, fences): solid and jump-on-able; they block walking instead of being
  ghosted through.

**Touch devices** (auto-detected): tap anywhere on the left half of the screen
to place the floating movement stick under your thumb (full tilt = sprint); drag
the right side to look. `SNEAK` / `JUMP` / `HOOK` / `PUNCH` buttons and a pause
button sit on the right. Hold `SNEAK` for quiet footsteps and softer landings.
Climbing is initiated by `JUMP`: stick into a purple surface and tap `JUMP` to
grab. On a ledge, a neutral stick climbs, sideways shimmies, down drops and
`JUMP` leaps. Tightropes: push onto a rope from a roof endpoint to walk it;
hit the middle to hang beneath and drift slowly along; `JUMP` lets go. Flags
work the same as on desktop — tap `JUMP` at the banner to catch, again to fly.

## Debug tools

![Third-person debug camera with collision wireframes, player capsule and collider cylinder](docs/debug.png)

- **`B` / `?boxes=1`** — toggles collision wireframes drawn on top of the world:
  - **green boxes** = rectangular colliders (buildings, walls, poles, gate...)
  - **magenta cylinders** = circular colliders (barrels, crates, well, cart...)
  - stalls are rectangular boxes matching their booth footprint
  - **gold outlines** = walkable roof-slope collision surfaces
- **`T` / `?tp=1`** — third-person debug camera. Shows a translucent player body
  with a gold facing nose and the player's collision cylinder (radius `0.34`,
  height `1.62`) as a green wireframe. Camera pulls in automatically when
  blocked by colliders/roofs; mouse wheel zooms 2.2–9 m. Fists hide in this view.
- **`F1`** — toggles the live debug stats overlay (hidden by default) updated
  four times a second: FPS + frame ms, render draw calls/triangles, geometry/
  texture memory and pixel ratio, static batch chunks/source meshes, live/total
  zombies, active/hunting/flow-ready hordes + lone-zombie count, player position + speed,
  motion state (`grounded`, `airborne`, `hanging`, `climbing`, `wall-run`,
  `rope-hang`, `flag-swing`, `grapple`, `tightrope`), velocity/yaw/pitch,
  stealth/sneak/noise/crouch, mode/invincible/wave/HP and map/viewport
  size. The overlay is purely
  observational (`pointer-events: none`) and F1 is suppressed from browser help.
- **From the console** (`window.__zpf`):
  - `setCollisionDebug(true)`, `toggleCollisionDebug()`
  - `setThirdPerson(true)`, `setThirdPersonDistance(6)`
  - `setDebugInfo(true)`, `toggleDebugInfo()`
  - `debugState()`, `physics()`, `catalog`, `instances`, `ropes`, `flags`
  - `setMode('playing')`, `groundHeightAt(x,z)`, `jump()`, `tryPunch()`, `tryKick()`
  - `perf()`, `invincible()`, `stealth()`, `swarmInfo()`, `hordeInfo()`, `packInfo()`, `ladderInfo()`, `hordeCheck()`
  - `flowGridInfo()`, `flowProbe(tx,tz,ty, x,z,y)` (layer/doorway path diagnostics)
  - `testInfo()`, `setTestTime(seconds)` (`?test=1` observation mode)

## Catalog & hand-authored map

The world is no longer hard-coded in one builder — it is **prefabs + a map
file**:

- **`js/prefabs.js`** — the catalog tree. Every placeable thing is a leaf here
  with an `id`, human label, default options and builder. The same tree is
  returned by `world.catalog` and exposed at `window.__zpf.catalog`:

```
buildings
  house
    timber        buildings.house.timber     defaults: w 8, d 6, h 3.9, roofH 1.7
    stone         buildings.house.stone      defaults: w 8, d 6, h 3.5, roofH 1.5
    wood          buildings.house.wood       defaults: w 6, d 5, h 3.1, roofH 1.3
    stone2        buildings.house.stone2     defaults: w 8, d 5, h 3.6, roofH 1.6
  church
    nave          buildings.church.nave      defaults: w 7, d 5, h 6,   roofH 2.2
    tower         buildings.church.tower     defaults: w 1.9, d 1.9, h 8.2
  tavern          buildings.tavern           defaults: w 8, d 6, h 4.1, roofH 1.8
structures
  fortification
    wall          structures.fortification.wall   defaults: len 10, h 2.3, axis 'x'
    gate          structures.fortification.gate   (posts + walk-under lintel)
  market
    well          structures.market.well
    stall         structures.market.stall       defaults: ry 0 (quarter-turn), tone 'red' | 'green'
    cart          structures.market.cart        defaults: ry -0.55
    table         structures.market.table       defaults: ry 0
  yard
    fence         structures.yard.fence           options: x1, z1, x2, z2
    gravestone    structures.yard.gravestone
  poles
    lampPost      structures.poles.lampPost       climbable 3.0 m pole
props
  barrel          props.barrel                 options: s
  crate           props.crate                  options: s, ry
  sack            props.sack
  hayBale         props.hayBale                options: ry
traversal
  tightrope       traversal.tightrope          options: from [x,y,z], to [x,y,z]
  flag            traversal.flag               options: poleH, color, baseY?, ry
pickups
  herb            pickups.herb                 options: x, z
```

- **`js/map.js`** — the hand-editable layout: `MAP.objects` is just a list of
  `{ prefab, ...options }` entries plus `playerSpawn`, `zombieSpawns`, `bounds`.
  To add a building, copy a line and change `x`/`z` (e.g.
  `{ prefab: 'buildings.house.stone', x: 24, z: 10, w: 8, d: 6, h: 3.5, roofH: 1.5 }`).
  - Buildings are axis-aligned boxes; `w/d` are x/z footprint. Stalls use
    rectangular colliders, so keep their `ry` to quarter turns (0, ±π/2, π)
    to match the booth exactly. Circular props and flags can take any `ry`.
  - Objects build in category order (buildings → structures → props → traversal
    → pickups), so flags/tightropes placed on roofs find the roof height
    automatically even if listed later. A flag's `baseY` can be omitted to rest
    on whatever is underneath it (roof/tower/ground).
  - Each placed object becomes an instance group in the scene graph under
    `World → <category> → <prefab id>`; `window.__zpf.instances` lists them.

- **`js/world.js`** — small builder: creates category roots, instantiates the
  map from the catalog, registers colliders / roof profiles / grapple solids /
  traversal data, and adds the ground planes.

Everything in the world is interactive now: buildings and the church tower are
climbable with purple handholds and walkable roofs, city walls and gate posts
can be climbed, stalls/lamp posts/flag poles are climb-grab targets, crates,
barrels, sacks, hay, tables, gravestones, cart, well and fences are solid
standable props, tightropes are walkable from their endpoints and slow-hangable from mid-span, flags swing, and herbs on roofs heal
+30 HP (respawn each wave). There are no purely decorative windows, doors,
chimneys, torches, trees or scenery left in the test area.

## What's in the demo

- **Smooth movement** — velocity acceleration/friction, per-axis collision,
  head-bob, strafe lean, look-lag fist sway, sprint FOV kick.
- **Parkour** — gravity, buffered jumps with coyote-time, wall-running and
  wall-jumps, ledge hanging/shimmying/climbing, a grapple hook with pendulums
  and reel-in, walkable tightropes with mid-span hanging, swingable flags.
- **Fall damage** — hard landings hurt, scaled by impact speed. Normal jumps
  and drops under ~2.75 m are safe; falling from a roof costs HP (about 12 HP
  from 4 m, ~62 HP from 14 m) and can kill you. Health still regenerates after
  a few seconds out of trouble. **Temporary god mode (`PLAYER_INVINCIBLE = true`
  in `js/game.js`) currently disables all player damage for tuning — flip it to
  `false` to restore normal hits/falls.**
- **Performance on the big map** — the game batches all static prefab meshes
  by spatial chunk/material at startup (`js/batch.js`), splitting multi-material
  roofs into the same batches; animated flag cloth and editor picking stay
  live. Shared solid-colour materials are cached per catalog build. On the
  176 × 158 m market town this cuts draw calls from ~3,700 to ~360–400, with a
  capped device pixel ratio (1.5 desktop / 1.25 touch) and cheaper shadow
  filtering. Static collision/circle/roof queries use a 4 m spatial hash
  instead of scanning the whole town per zombie. The large map's tunnel
  ceilings and support beams count for head clearance and block ledge grabs
  at negative elevations too; climb edges whose top surface is embedded inside
  another solid collider (e.g. a support beam poking into the ceiling slab)
  are rejected outright, so jumping under tunnel supports can no longer
  mantle onto a surface building ledge.
- **Independent zombies & natural hordes + flow fields** — fresh wave zombies
  spawn as lone individuals; each has its own sight/noise senses, interest,
  state machine (idle/intrigued/aggressive) and tiny noise alert radius. They
  do not all hunt together by default. **Horde formation:** when 12+ lone
  zombies naturally bunch within a 3.2 m neighbour chain, they form a natural
  horde that shares one **goal/target object** and alert trigger (if any
  member sees/hears/is hit, the whole horde reacts) — never one rigid movement
  vector. Members independently steer toward that shared goal using the shared
  flow field (one Dijkstra field over a cached 1 m obstacle grid), each with
  a personal slot around the goal (golden-angle distribution), gentle weave,
  acceleration response, speed variation and local separation, so the pack
  moves like a flock/herd of sheep instead of moving in lockstep. The shared
  directing node and per-zombie headings are smoothed (aim point eases at
  ~4.2/s, headings ease independently) so direction changes ramp smoothly
  instead of snapping. Idle hordes pick the nearest lone zombie within 60 m as
  their goal object to herd toward (snowballing), else a roaming point; the
  goal follows a moving object until contact/recruitment. **Inactivity
  lifecycle:** a natural horde that drops below 12 living members dissolves
  into loners; an idle natural horde with no action for ~8 s splits into two
  smaller hordes (each ≥12) that roam in opposite directions with a 12 s
  merge grace period, and after ~14 s idle it dissolves fully into independent
  loners (16 s reform cooldown prevents immediate regrouping). **Snowballing:**
  a horde recruits any lone zombie within ~4.4 m (unless on reform cooldown),
  and two hordes whose members come within ~5 m merge into one larger horde
  (24 + 12 → 36, etc.). The **Swarm +100** debug button or `H` still injects
  a pre-formed 100-zombie aggressive debug horde (exempt from splitting) for
  stress testing.
  Members steer by the smooth bilinear gradient of the shared distance field
  (curving around barriers instead of jittering on discrete directions), with
  local separation and collision; no per-zombie A*/pathfinder. Goal cells and
  cached fields are shared, and the goal cell uses hysteresis so it stays on
  one side of roofs/props/barrels instead of flipping and sending the horde
  back and forth. **No omniscience:** zombies only know the player's **last
  seen or heard position** (including its elevation). If they lose sight they
  converge on that spot and search random points within ~7.5 m of it,
  re-targeting every ~2 s; they do not track the live player. They only keep
  chasing while they actually see/hear the player, and give up after ~16 s of
  unsuccessful search (or ~6 s once truly gone: >42 m away or >6.5 m out of
  vertical reach). Sight and noise do not cross between tunnel and surface
  levels; loud events can carry a bit further vertically. Separate hordes and
  loners are sorted with a coarse spatial hash each 0.45 s for
  formation/recruitment/merging. Separation uses a per-frame spatial hash (not
  all-pairs), loners chasing the same player share one solo flow field, and
  swarms chasing the same target share a cached flow field, so stacked waves
  stay fast. **Two-layer navigation:** the 1 m flow grid has a surface layer
  (including hollow-building interiors — doorways are passable) and an
  underground tunnel layer, connected only at tagged tunnel-ramp cells
  (`navRamp`). Zombie collision is vertical-aware (steps/floors, under
  ceilings/lintels), so hordes can follow the player down tunnel portals,
  through flat galleries and into furnished interiors. Zombies have broader
  collision/separation radii and larger sprites, spreading out into an
  imposing crowd instead of collapsing into one blob. **Prop vaulting:**
  low props up to ~1.15 m high (barrels, crates, sacks, hay bales, tables,
  carts, troughs, fences, gravestones and similar clutter) are ignored as
  walls by the surface flow grid; zombies step/collide onto their tops with a
  smooth short climb and drop down the far side, while taller obstacles
  (stalls, haystacks, walls, buildings) still block. **Horde ant-pyramids:**
  small hordes can no longer climb roofs: the pile requires a large active
  horde of **at least 6 packs / 72 living zombies** hunting or searching prey
  up on a roof or tower. It picks an unobstructed wall/eave foot near the
  horde wide enough for the pile's base, then zombies that have physically
  gathered near the wall (within ~5.5–6.6 m depending on pile size) pile into
  a **triangular zombie pyramid**. Tier count scales with the climb height:
  3 layers (6 zombies, rows 3-2-1) up to the maximum **8 layers (36 zombies,
  rows 8-7-6-5-4-3-2-1)** for the 9.2 m church tower, with 0.95 m tier height,
  0.85 m side-by-side spacing and higher tiers leaning 0.12 m per tier toward
  the wall. The pile grows bottom row first; **no climbers launch until the
  entire pyramid is assembled**. The rest of the ground horde flows to that
  foot, then nearby zombies climb up the pile and crawl over the roof edge
  (up to two concurrent climbers, with roof occupancy capped by roof area at
  8–24 so the roof doesn't overload), while roof zombies bypass the ground
  flow field and steer directly for the prey/last-seen roof spot. Pyramids
  are released cleanly when the horde starts dissipating, dissolves, merges,
  loses enough members, or the target leaves the roof. **Gradual horde
  breakup:** when a natural horde's virus swell expires (or attrition drops
  it below 3 packs), it does not snap apart all at once. It enters a
  **dissipating** phase: outer packs (farthest from the horde centroid) are
  peeled off one at a time while the remaining packs keep sweeping — interval
  is scaled to pack count (target ~14 s total, clamped 0.35–1.4 s with
  jitter). Each released pack becomes a normal idle pack drifting outward
  with an 18 s reformation cooldown, then resumes the existing idle shedding
  (one outer zombie every ~2.6 s after 9 s quiet) so the horde thins out
  layer by layer into independent packs and loners. Dissipating hordes do
  not hunt/alert, recruit packs, merge, or build pyramids, and the horde
  entry disappears once its last pack peels away.
  **Instanced zombie
  rendering**: all live/dying zombies render in ONE camera-facing
  `InstancedMesh` sampling the single zombie atlas texture (per-instance UV
  cell + tint/flash), and all corpses render in a second `InstancedMesh` over a
  packed 3-variant corpse strip. 1,000 zombies therefore add only ~3 draw calls
  instead of ~1,000 sprite draw calls. To keep close-crowd fill rate high, the
  zombie material is opaque alpha-tested cutout (no blending), instances are
  sorted nearest-first for early-depth rejection, fog-far/behind-camera
  zombies are culled from the instance buffer, and WebAudio groans are globally
  throttled (~0.3 s minimum gap) instead of firing hundreds per second.
  Zombies that lose interest scatter outward and keep slowly wandering when
  idle rather than freezing in a star-shaped clump, and separation keeps them
  spread out.
- **Stealth, sound & zombie interest** — hold `C` (or `SNEAK` on touch) to
  crouch-walk: movement drops to ~1.55 m/s, the camera lowers, and footsteps
  shrink to a ~0.7 m noise radius (walking ~3.2 m, sprinting ~6.8 m). Landing
  thuds are 55% quieter while sneaking; punches (~7 m) and kicks (~9 m) stay
  loud. The bottom-left HUD shows a live **SOUND** meter (`QUIET` / `SOFT` /
  `LOUD` / `DEAFENING` / `SNEAKING`) plus a **ZOMBIE INTEREST** meter
  (`UNAWARE` / `STIRRING` / `CURIOUS` / `HUNTING`) tracking nearby alerted,
  intrigued and aggressive lone zombies and hordes. Noise events alert idle
  zombies within their radius, so sneaking past or behind cover keeps the
  horde unaware.
- **Zombie sprites & behavior** — live zombies use a baked 3D Quaternius CC0
  zombie model (Poly Pizza) rendered into a 24-view directional sprite atlas:
  8 low-angle directions + 8 high-angle directions + 8 overhead directions,
  with idle (2), walk (6), attack (3) and pain frames. A per-zombie state
  machine runs **idle → intrigued → aggressive**: idle shamblers sway and look
  around until they see/hear the player; intrigued zombies turn toward the
  disturbance and walk over; aggressive zombies stumble forward at ~2.5–3.0 m/s,
  hammer into melee range and attack with their reach animation. Sight is
  line-of-sight based; movement, punches, kicks and hard landings make noise
  that draws nearby idle zombies. Sprites pick low/high/overhead bands and one
  of 8 facing views from the camera's relative direction, so rooftop views look
  down on the actual top-down pose. Killing still uses the old corpse art
  (batched into the corpse instancing strip).
- **Fists and kick** — procedural sprite viewmodel punches plus kick with big
  knockback, blood/dust particles, hitmarkers, heal-on-kill.
- **Waves** — clear the targets and a slightly larger band of independent
  zombies shambles in; whoever clusters together becomes a growing horde.
- **Menus & pause** — the start/pause/death overlay is intentionally minimal:
  title and action button, with the compact key list shown only on the pause
  screen (the always-on keybind reminder strip and the gameplay view are hidden
  while any overlay is open). Pausing freezes the camera exactly where the
  player was (no jump back to spawn or attract pan). The bottom-left HUD shows
  health, horde/pack status, sound and zombie-interest meters — no kill counter.
- **Audio disabled** — `js/audio.js` keeps `AUDIO_ENABLED = false`: no
  AudioContext is created and every `Sfx` method is a no-op (ambience, steps,
  groans, melee, horde swell, etc.).

## Layout

```
index.html          page shell, HUD DOM, import map (three@0.160.0 CDN)
editor.html         level editor page shell
terrain.html        dedicated heightmap / terrain editor page shell
css/style.css       HUD / overlay / crosshair / touch controls
css/editor.css      level editor UI styling
css/terrain-editor.css  heightmap editor styling
js/game.js          renderer, controller, climbing/grapple/traversal, combat, debug tools
js/batch.js         runtime static-mesh batching (chunk/material merges for game FPS)
js/editor.js        level editor (drag/drop, draw/scatter, transforms, lint, snapshots, save/load)
js/terrain-editor.js  heightfield editor (PNG I/O, advanced brushes, contour/hillshade, paint)
js/prefab-manifest.js  palette metadata, tags, category colours and thumbnails
js/ground-paint.js  shared world-space ground paint / decal brush engine
js/prefabs.js       prefab catalog tree + builders (the object library)
js/map.js           map registry + hand-authored village layout (spawns, bounds)
js/maps/market-town.js  large medieval market-town map (parkour showcase)
js/world.js         map builder: instantiates catalog, registers colliders & traversal
js/collision.js     shared 2D circle/OBB/ray collision helpers
js/textures.js      procedural canvas textures (ground, grass, wood, moon...)
js/sprites.js       baked zombie sprite atlas lookup, corpse, fists, flames...
js/audio.js         Sfx API (currently disabled/no-op)
assets/zombies/     Quaternius CC0 zombie GLB + license + baked sprite atlas
tools/bake-zombie.*  Three.js headless sprite baker (rebuilds the atlas)
vendor/addons/      vendored Three.js GLTFLoader/BufferGeometryUtils for baking
run.sh              python3 -m http.server 8317 (loopback)
```

## Hacking notes / next steps

- Copy prefab ids from `window.__zpf.catalog` into `js/map.js` to expand the
  map; add new prefabs as leaves in the catalog tree under the right category.
- Swarm polish: dynamic flow-field replanning budgets, door/roof chokepoint
  avoidance, and formation pressure for very large hordes.
- Weapons beyond fists; rooftop escape routes remain the counterplay to swarms.
- Re-bake the zombie atlas after changing the model/bake script:
  `node --experimental-websocket tools/bake-zombie.mjs` (local server on 8317).
- Multi-storey interior lofts/ceilings and a grid-based interior wall-drawing mode.
- Optional local voxel/SDF chunks for freeform cave digging; current terrain is a
  heightfield + modular tunnel cutouts (no arbitrary overhangs yet).
- Day/night cycle and weather; save high scores to `localStorage`.

## License

MIT — see `LICENSE`. Punch freely.
