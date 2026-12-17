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

## Controls

| Input | Action |
|-------|--------|
| `W A S D` / arrows | move (mouse-look with pointer lock) |
| Mouse | look around |
| `Space` | jump / wall-jump — jump is also what starts every grab |
| Hold right-click / `G` | grappling hook (reel in, swing, release to fly) |
| Click / `F` / `E` | punch / kick |
| `Shift` | sprint |
| `M` / `R` / `Esc` | minimap / reset / pause |
| `B` | toggle collision wireframes (debug) |
| `T` | toggle third-person debug camera (`Esc`-friendly; wheel zooms) |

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

**Touch devices** (auto-detected): left stick moves (full tilt = sprint), drag
anywhere else to look, `JUMP` / `HOOK` / `PUNCH` buttons and a pause button.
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
- **From the console** (`window.__zpf`):
  - `setCollisionDebug(true)`, `toggleCollisionDebug()`
  - `setThirdPerson(true)`, `setThirdPersonDistance(6)`
  - `debugState()`, `physics()`, `catalog`, `instances`, `ropes`, `flags`
  - `setMode('playing')`, `groundHeightAt(x,z)`, `jump()`, `tryPunch()`, `tryKick()`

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
  a few seconds out of trouble.
- **Sprite zombies** — billboarded procedural canvas sprites with shambling,
  pain flash and squash death; passive for now (punch/kick targets, ambient
  groans) until the AI returns.
- **Fists and kick** — procedural sprite viewmodel punches plus kick with big
  knockback, blood/dust particles, hitmarkers, heal-on-kill.
- **Waves** — clear the targets and a slightly larger group shambles in.
- **Sound** — tiny WebAudio synth SFX, no audio files.

## Layout

```
index.html          page shell, HUD DOM, import map (three@0.160.0 CDN)
css/style.css       HUD / overlay / crosshair / touch controls
js/game.js          renderer, controller, climbing/grapple/traversal, combat, debug tools
js/prefabs.js       prefab catalog tree + builders (the object library)
js/map.js           hand-authored map layout (objects list, spawns, bounds)
js/world.js         map builder: instantiates catalog, registers colliders & traversal
js/textures.js      procedural canvas textures (ground, grass, wood, moon...)
js/sprites.js       procedural zombie frames, corpse, fists, flames...
js/audio.js         WebAudio synth SFX
run.sh              python3 -m http.server 8317 (loopback)
```

## Hacking notes / next steps

- Copy prefab ids from `window.__zpf.catalog` into `js/map.js` to expand the
  map; add new prefabs as leaves in the catalog tree under the right category.
- Weapons beyond fists; hostile zombie AI returns (keep roofs as escape routes).
- Interiors for tavern/church (buildings are solid boxes for now).
- Day/night cycle and weather; save high scores to `localStorage`.

## License

MIT — see `LICENSE`. Punch freely.
