# ZPF — Zombie Power Fantasy

A tiny Doom-flavoured first-person brawler-in-the-making: **2D sprite characters
shambling through a real 3D medieval village**, built with
[Three.js](https://threejs.org) (WebGL2). No build step, no assets — every
texture and sprite is drawn procedurally in code at startup.

![The village square at dusk](docs/screenshot.png)

## Run it

You need a local HTTP server (ES modules + pointer lock don't work from
`file://`), and Three.js is loaded from the jsDelivr CDN (pinned to
`three@0.160.0`), so the first load needs internet access.

```sh
./run.sh            # or: python3 -m http.server 8000
# then open http://localhost:8000/
```

Add `?demo=1` to the URL for an autopilot scene (camera drifts, the demo
throws hands when zombies wander up) — good for a quick look without clicking
anything, or for screenshots.

## Controls

| Input            | Action                              |
|------------------|-------------------------------------|
| `W A S D` / arrows | move (mouse-look with pointer lock) |
| Mouse            | look around                         |
| `Space`          | jump / wall-jump (buffered, coyote-time) |
| Hold right-click / `G` | grapple: latch to a building, swing & reel in, release to fly |
| Jump at a purple wall (heading into it) | grab holds & climb — the only way to start climbing |
| Click / `F`      | punch (hold click to keep swinging) |
| `E`              | kick — less damage, big knockback   |
| `Shift`          | sprint (with a little FOV kick)     |
| `M`              | toggle minimap                      |
| `R`              | reset                               |
| `Esc`            | pause / release mouse               |

**Touch devices** (auto-detected, no pointer lock needed): left virtual
stick to move (push it fully to sprint), drag anywhere else to look,
on-screen `JUMP` / `HOOK` / `PUNCH` buttons, and a pause button top-left.
Tap the menu to start. Portrait screens get a wider FOV and smaller
fists; render scale/shadows are reduced to keep phones smooth. Climbing
is initiated by the jump button: stick into a purple-marked wall and
tap `JUMP` to grab the holds (walking into a wall never snags you).
Once hanging, a neutral stick climbs the face hand-over-hand (sideways
stick shimmies, stick down drops, `JUMP` leaps).

## What's in the demo

- **Smooth movement** — acceleration/friction velocity model with per-axis
  collision (circle-vs-AABB plus prop circles), head-bob, strafe lean,
  look-lag fist sway, sprint FOV kick.
- **Parkour & grappling** — gravity, jumping with coyote-time and input
  buffering, wall-runs (gravity mostly ignored, camera tilts, `Space`
  wall-jumps you off), a grappling hook (raycast latch to walls/ridges/
  rooftops: pendulums, reel-in climbing, release-to-fly momentum), and
  ledge climbing onto roofs, the perimeter wall and stall awnings. Roof
  slopes are walkable surfaces. Healing herbs (+30 HP) grow on rooftops,
  rewarding the high road.
- **Ledge hanging (Black-Masses-style)** — jump at a ledge and you *grab*
  it and hang: shimmy sideways along the wall (around corners) at a
  deliberate pace, push toward the wall to climb up, push away to drop,
  or leap to the next ledge. Grabbing is only ever initiated by a jump
  action (Space / JUMP) — walking, running or falling past a wall never
  starts a climb. Movement overall is tuned slower and more methodical
  than a pure arcade parkour game. Every building is climbable this way
  — jump-grab a facade, hang, shimmy, climb (or grapple up, then jump at
  the holds) — including the church tower (roof → tower face → top). Purple handhold trails and ledge
  strips mark the routes; buildings are plain untextured volumes in a
  daytime skybox test area focused on movement.
- **Sprite zombies** — billboarded 2D canvas sprites with idle/shamble,
  pain-flash and squash-then-corpse death animations, three palette
  variants, knockback, separation steering, and ambient groans. For now
  they're *passive* — set dressing and punch/kick targets that shamble
  around their home patch. No chasing, no attacks (the AI returns later).
- **Fists** — Doom-style sprite viewmodel (alternating left/right punches,
  wind-up/extend/recover easing), plus an `E` kick with huge knockback;
  blood bursts on connect, dust puffs when you punch architecture,
  hitmarkers, and a small heal-on-kill so it stays a power fantasy.
- **The village** — a stripped movement test area: plain box houses with
  gabled roofs, church with tower, tavern block, market stalls, well
  (just the base), cart, crates/barrels/sacks/hay, tavern tables,
  churchyard fence with plain slab gravestones, and the perimeter wall
  with gate. Only geometry you can collide with, stand on, hang from, or
  grapple — no decorative clutter, windows, or dressing.
- **Waves** — punch/kick every target down and the next, slightly larger
  batch shambles in.
- **Procedural everything** — timber-frame plaster, stone, wood planks,
  shingles, cobbles, stained glass, the moon: all painted on `<canvas>` at
  boot with a seeded RNG, so the village is identical every load.
- **Sound** — a tiny WebAudio synth (whooshes, flesh thuds, groans,
  footsteps, wave horns). No audio files.

## Layout

```
index.html          page shell, HUD DOM, import map (three@0.160.0 CDN)
css/style.css       HUD / overlay / crosshair styling
js/game.js          renderer, player controller, zombies, combat, waves, loop
js/world.js         village construction (buildings, props, lights, colliders)
js/textures.js      procedural canvas textures (walls, roofs, ground, doors…)
js/sprites.js       procedural zombie frames, corpse, fists, flames, trees…
js/audio.js         WebAudio synth SFX
run.sh              python3 -m http.server 8317 (or your port of choice)
```

## Hacking notes / next steps

Ideas waiting in the wings, roughly in order of fun-per-effort:

- Weapons beyond fists (a woodcutter's axe is right there in the village).
- Chargeable heavy punch; block/parry zombie lunges.
- A couple more enemy types reusing the sprite pipeline (fast "runner",
  fat brute, headless monk…).
- Day/night cycle and weather; crows.
- Interiors for the tavern/church (the buildings are solid boxes for now,
  so this needs hollow wall construction).
- Save high-wave/best-kills to `localStorage`.

`window.__zpf` is exposed for poking at state from the devtools console
(scene, camera, player, zombies, `tryPunch()`, `resetGame()`).

## License

MIT — see `LICENSE`. Punch freely.
