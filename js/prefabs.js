// ZPF prefab catalog.
//
// Every placeable thing in the world lives here as a leaf in a category tree:
//
//   buildings   houses / church / tavern
//   structures  fortifications / market / yard / poles
//   props       barrel / crate / sack / hayBale
//   traversal   tightrope / flag      (player-usable routes)
//   pickups     herb
//
// Each leaf is { id, label, defaults, build(opts, group) }. The world builder
// walks the map, merges defaults, creates an instance group in the matching
// category root, and calls build(opts, group). Builders close over ctx, add
// local-space meshes to that group (it is already positioned at x/z and
// rotated by ry), and register world-space colliders / traversal data through
// ctx helpers.
//
// Metadata-only copy of this tree (ids, labels, defaults) is returned by
// buildCatalog so it can be exposed at runtime for map authoring.

import * as THREE from 'three';
import { woodTexture } from './textures.js';

const std = (opts) => new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, ...opts });

function cloneTex(base, rx, ry) {
  const t = base.clone();
  t.needsUpdate = true;
  t.repeat.set(rx, ry);
  return t;
}

const leaf = (id, label, defaults, build) => ({ id, label, defaults, build });

export function createCatalog(ctx) {
  const rand = ctx.rand;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // ---------- shared materials ----------
  const woodPropMat = std({ map: cloneTex(woodTexture(37), 3, 1), roughness: 0.95 });
  const darkWoodMat = std({ color: 0x3a2a1a, roughness: 0.95 });
  const poleWoodMat = std({ color: 0x6b5440, roughness: 0.85 });
  // Purple = "player-usable": handholds, ledge strips, pole rungs, rope, grips.
  const climbGuideMat = std({ color: 0x8b3dff, emissive: 0x5a1fd0, emissiveIntensity: 0.55, roughness: 0.45 });
  const ropeMat = std({ color: 0x9a4dff, emissive: 0x5a1fd0, emissiveIntensity: 0.45, roughness: 0.4 });
  const ironMat = std({ color: 0x232329, roughness: 0.55, metalness: 0.6 });
  const stoneDarkMat = std({ color: 0x4c463e, roughness: 1 });
  const capMat = std({ color: 0x241a12, roughness: 1 });

  const WALL_COLORS = { timber: 0xc4b493, stone: 0x8d8b84, stone2: 0x7d807c, wood: 0x766149, church: 0xa19d90, tavern: 0xb9a787 };
  const MINIMAP_COLORS = { timber: '#c8a86a', stone: '#9a958c', stone2: '#8f8a82', wood: '#9a7450', church: '#b0a696', tavern: '#c8a86a' };
  const ROOF_TINTS = [0x5e4c45, 0x554f4c, 0x4d5760, 0x64524a, 0x58504a];
  const ROOF_OVERHANG = 0.55; // eave/gable overhang included in the roof collision profile

  function styleWall(style) {
    const mat = std({ color: WALL_COLORS[style] ?? 0x999999, roughness: 0.95 });
    mat.color.offsetHSL(0, 0, (rand() - 0.5) * 0.04);
    return mat;
  }
  function roofMat() {
    return std({ color: ROOF_TINTS[(rand() * ROOF_TINTS.length) | 0], roughness: 0.95 });
  }
  function grimeMat(style) {
    const c = new THREE.Color(WALL_COLORS[style] ?? 0x999999).multiplyScalar(0.58);
    c.offsetHSL(0, -0.05, 0);
    return std({ color: c, roughness: 1 });
  }

  function addBox(parent, w, h, d, mat, x, y, z, opts = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    if (opts.ry) m.rotation.y = opts.ry;
    if (opts.rx) m.rotation.x = opts.rx;
    if (opts.rz) m.rotation.z = opts.rz;
    m.castShadow = opts.cast !== false;
    m.receiveShadow = opts.receive !== false;
    parent.add(m);
    return m;
  }
  function addCyl(parent, rt, rb, h, mat, x, y, z, seg = 10) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // ============================================================ BUILDINGS
  // Roof geometry overhangs the walls by ROOF_OVERHANG on every side, and the
  // collision profile (buildingProfiles roofW/roofD) covers that same full
  // footprint, so the visible roof, walkable slopes and gold debug outline match.
  function addRoofLocal(g, w, d, roofH, baseY, gableMat, rMat) {
    const rw = w + ROOF_OVERHANG * 2, rd = d + ROOF_OVERHANG * 2;
    const shape = new THREE.Shape();
    shape.moveTo(-rd / 2, 0); shape.lineTo(rd / 2, 0); shape.lineTo(0, roofH); shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: rw, bevelEnabled: false });
    geo.translate(0, 0, -rw / 2);
    const mesh = new THREE.Mesh(geo, [gableMat, rMat]);
    mesh.position.set(0, baseY, 0);
    mesh.rotation.y = Math.PI / 2; // ridge along local/world X
    mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    const ridge = addBox(g, rw, 0.14, 0.16, darkWoodMat, 0, baseY + roofH + 0.02, 0);
    ridge.castShadow = false;
  }

  // Purple climb markings. When the roof overhangs (overhang > 0) the lip
  // strips sit along the two eave overhang edges (the grabbable overhangs);
  // gable-end strips stay on the sheer gable walls and are not overhang grabs.
  // Purple zigzag handholds stay on the south & east wall faces.
  function addClimbGuidesLocal(g, w, d, h, overhang = ROOF_OVERHANG) {
    const rw = w + overhang * 2, rd = d + overhang * 2;
    if (overhang > 0.01) {
      // Eave overhang grip lips (south / north)
      addBox(g, rw * 0.94, 0.08, 0.1, climbGuideMat, 0, h - 0.05, rd / 2 + 0.03, { cast: false });
      addBox(g, rw * 0.94, 0.08, 0.1, climbGuideMat, 0, h - 0.05, -rd / 2 - 0.03, { cast: false });
    } else {
      // No overhang (e.g. flat tower cap): strips sit on the wall faces.
      addBox(g, w * 0.98, 0.13, 0.1, climbGuideMat, 0, h - 0.1, d / 2 + 0.05, { cast: false });
      addBox(g, w * 0.98, 0.13, 0.1, climbGuideMat, 0, h - 0.1, -d / 2 - 0.05, { cast: false });
    }
    // Gable-wall top strips (sheer sides)
    addBox(g, 0.1, 0.13, d * 0.98, climbGuideMat, w / 2 + 0.05, h - 0.1, 0, { cast: false });
    addBox(g, 0.1, 0.13, d * 0.98, climbGuideMat, -w / 2 - 0.05, h - 0.1, 0, { cast: false });
    // Purple handholds on the south & east wall faces
    const offS = Math.min(w * 0.25, 1.8), offE = Math.min(d * 0.25, 1.8);
    for (let y = 0.75, i = 0; y < h - 0.3; y += 0.55, i++) {
      const zig = (i % 2) ? 0.2 : -0.2;
      addBox(g, 0.38, 0.13, 0.09, climbGuideMat, offS + zig, y, d / 2 + 0.06, { cast: false, rz: zig });
      addBox(g, 0.09, 0.13, 0.38, climbGuideMat, w / 2 + 0.06, y, offE + zig, { cast: false, rx: zig });
    }
  }

  // Buildings and gates support quarter-turn rotation (0, 90, 180, 270 deg):
  // collider footprints and roof profiles swap w/d on odd turns and store ry
  // so the game's roof/eave math can rotate with the visual geometry.
  function quarterTurn(o) {
    const q = Math.round((o.ry || 0) / (Math.PI / 2));
    const n = ((q % 4) + 4) % 4;
    return { ry: n * Math.PI / 2, odd: (n % 2) === 1 };
  }

  function buildHouse(style, o, g) {
    const w = o.w, d = o.d, h = o.h, roofH = o.roofH;
    const wallM = styleWall(style);
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallM);
    body.position.y = h / 2;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    // damp/grime plinth band around the base — cheap grounding + material mood
    addBox(g, w + 0.04, 0.5, d + 0.04, grimeMat(style), 0, 0.25, 0, { cast: false });
    addRoofLocal(g, w, d, roofH, h, wallM, roofMat());
    addClimbGuidesLocal(g, w, d, h);
    const qt = quarterTurn(o);
    const footW = qt.odd ? d : w, footD = qt.odd ? w : d;
    ctx.addCollider(o.x, o.z, footW, footD, h);
    ctx.buildingProfiles.push({
      x: o.x, z: o.z, w: footW, d: footD,
      roofW: w + ROOF_OVERHANG * 2, roofD: d + ROOF_OVERHANG * 2,
      wallH: h, roofH, ry: qt.ry,
    });
    ctx.minimapRects.push({ x: o.x, z: o.z, w: footW, d: footD, color: MINIMAP_COLORS[style] || '#aa9' });
  }

  function buildTower(o, g) {
    const w = o.w, d = o.d, h = o.h;
    const wallM = styleWall('church');
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallM);
    body.position.y = h / 2;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    addBox(g, w + 0.04, 0.6, d + 0.04, grimeMat('church'), 0, 0.3, 0, { cast: false });
    addClimbGuidesLocal(g, w, d, h, 0);
    // flat roof cap (no decorative spire: the top is the playable platform)
    addBox(g, w, 0.12, d, roofMat(), 0, h + 0.03, 0);
    const qt = quarterTurn(o);
    const footW = qt.odd ? d : w, footD = qt.odd ? w : d;
    ctx.addCollider(o.x, o.z, footW, footD, h + 0.09);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: footW, d: footD, color: '#b0a696' });
  }

  // ============================================================ STRUCTURES
  function buildWall(o, g) {
    const len = o.len, h = o.h ?? 2.3, thick = 0.7;
    const alongZ = o.axis === 'z';
    if (alongZ) g.rotation.y = Math.PI / 2; // local X runs along world Z
    const wallM = styleWall('stone');
    addBox(g, len, h, thick, wallM, 0, h / 2, 0);
    const cap = addBox(g, len, 0.22, 1.0, stoneDarkMat, 0, h + 0.1, 0);
    cap.castShadow = false;
    // purple top ledge strip — run/climb along the wall
    addBox(g, len, 0.09, 0.24, climbGuideMat, 0, h + 0.26, 0, { cast: false });
    // purple handholds up the inner face for jumping onto the wall
    for (let x = -len / 2 + 1.2, i = 0; x < len / 2 - 0.8; x += 3.2, i++) {
      const side = i % 2 ? 1 : -1;
      const y = 0.75 + (i % 3) * 0.45;
      addBox(g, 0.38, 0.13, 0.09, climbGuideMat, x, y, side * (thick / 2 + 0.06), { cast: false, rz: 0.2 * side });
    }
    ctx.addCollider(o.x, o.z, alongZ ? thick : len, alongZ ? len : thick, h + 0.2);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: alongZ ? thick : len, d: alongZ ? len : thick, color: '#6e6a64' });
  }

  function buildGate(o, g) {
    const postH = 3.3;
    [-2.3, 2.3].forEach(gx => {
      addBox(g, 0.9, postH, 0.9, styleWall('stone'), gx, postH / 2, 0);
      addBox(g, 1.2, 0.3, 1.2, stoneDarkMat, gx, postH + 0.1, 0);
      addBox(g, 0.7, 0.06, 0.7, climbGuideMat, gx, postH + 0.28, 0, { cast: false }); // purple post-top marker
    });
    addBox(g, 5.6, 0.55, 0.8, darkWoodMat, 0, 3.35, 0);
    addBox(g, 5.6, 0.07, 0.6, climbGuideMat, 0, 3.65, 0, { cast: false }); // purple lintel top
    const qt = quarterTurn(o);
    const c = Math.cos(qt.ry), s = Math.sin(qt.ry);
    [-2.3, 2.3].forEach(lx => {
      // local +X rotates to (cos, -sin) in world XZ
      ctx.addCollider(o.x + lx * c, o.z - lx * s, 0.9, 0.9, postH + 0.25);
    });
    // Lintel: solid overhead beam (minY), walk under it freely, run across the top.
    ctx.addCollider(o.x, o.z, qt.odd ? 0.8 : 5.6, qt.odd ? 5.6 : 0.8, 3.62, 3.07);
  }

  function buildWell(o, g) {
    const stoneMat = styleWall('stone');
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.26, 1.05, 18), [stoneMat, stoneDarkMat, stoneDarkMat]);
    base.position.y = 0.52; base.castShadow = true; base.receiveShadow = true;
    g.add(base);
    ctx.addCircle(o.x, o.z, 1.45, 1.05);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.4, d: 2.4, color: '#8f8a82' });
  }

  function buildStall(o, g) {
    addBox(g, 2.7, 0.95, 0.95, woodPropMat, 0, 0.48, 0.55);
    addBox(g, 2.85, 0.08, 1.1, darkWoodMat, 0, 0.99, 0.55);
    [[-1.3, -0.7], [1.3, -0.7], [-1.3, 1.05], [1.3, 1.05]].forEach(([px, pz]) => {
      addCyl(g, 0.055, 0.065, 2.45, darkWoodMat, px, 1.22, pz, 7);
    });
    // Flat awning top: visually matches the flat 2.45m rectangular collider
    // top exactly, so standing/walking on the booth top has no float/sink.
    addBox(g, 3.1, 0.07, 2.3, std({ color: o.tone === 'green' ? 0x4d6a44 : 0xa04030, roughness: 0.95 }), 0, 2.415, 0.15);
    // Purple handholds on the front corner posts + a purple grip line along the awning front.
    [[-1.3, 1.05], [1.3, 1.05]].forEach(([px, pz]) => {
      [0.65, 1.15, 1.65, 2.1].forEach((y, i) => {
        addBox(g, 0.16, 0.12, 0.06, climbGuideMat, px + (i % 2 ? 0.05 : -0.05), y, pz + 0.07, { cast: false });
      });
    });
    addBox(g, 3.0, 0.07, 0.12, climbGuideMat, 0, 2.3, 1.28, { cast: false });
    // Rectangular booth collider matching the awning/counter footprint:
    // local footprint 3.10 wide (X) x 2.30 deep (Z), centred at local z=0.16.
    // Stalls snap to the nearest quarter turn (0, ±PI/2, PI) for BOTH the
    // visual group and the collider, so an arbitrary map ry can never leave
    // the booth rotated away from its axis-aligned collision box.
    const ry = Math.round((o.ry || 0) / (Math.PI / 2)) * (Math.PI / 2);
    g.rotation.y = ry;
    const sin = Math.sin(ry), cos = Math.cos(ry);
    const cx = o.x + 0.16 * sin, cz = o.z + 0.16 * cos;
    const alongX = Math.abs(sin) < 0.5;
    const worldW = alongX ? 3.10 : 2.30, worldD = alongX ? 2.30 : 3.10;
    ctx.addCollider(cx, cz, worldW, worldD, 2.45); // awning is a standable, climbable platform
  }

  function buildCart(o, g) {
    addBox(g, 2.5, 0.16, 1.45, woodPropMat, 0, 0.92, 0);
    [-0.68, 0.68].forEach(off => addBox(g, 2.5, 0.5, 0.08, woodPropMat, 0, 1.22, off));
    [-0.8, 0.8].forEach(off => {
      const wheel = addCyl(g, 0.56, 0.56, 0.09, darkWoodMat, -0.2, 0.56, off, 14);
      wheel.rotation.x = Math.PI / 2;
      const hub = addCyl(g, 0.13, 0.13, 0.16, ironMat, -0.2, 0.56, off, 8);
      hub.rotation.x = Math.PI / 2;
    });
    [-0.35, 0.35].forEach(off => {
      const shaft = addCyl(g, 0.045, 0.045, 1.9, darkWoodMat, 2.0, 0.62, off, 7);
      shaft.rotation.z = Math.PI / 2 - 0.22;
    });
    ctx.addCircle(o.x, o.z, 1.7, 1.0);
  }

  function buildTable(o, g) {
    addBox(g, 1.5, 0.09, 0.95, darkWoodMat, 0, 0.78, 0);
    [[-0.6, -0.35], [0.6, -0.35], [-0.6, 0.35], [0.6, 0.35]].forEach(([ox, oz]) =>
      addBox(g, 0.09, 0.78, 0.09, darkWoodMat, ox, 0.39, oz, { cast: false }));
    ctx.addCircle(o.x, o.z, 0.85, 0.82);
  }

  function buildFence(o, g) {
    const x1 = o.x1, z1 = o.z1, x2 = o.x2, z2 = o.z2;
    const len = Math.hypot(x2 - x1, z2 - z1);
    const ang = Math.atan2(z2 - z1, x2 - x1);
    [0.55, 0.82].forEach(hy => {
      addBox(g, len, 0.07, 0.05, darkWoodMat, (x1 + x2) / 2, hy, (z1 + z2) / 2, { ry: -ang, cast: false });
    });
    ctx.addCollider((x1 + x2) / 2, (z1 + z2) / 2, Math.abs(x2 - x1) || 0.2, Math.abs(z2 - z1) || 0.2, 0.95);
  }

  function buildGravestone(o, g) {
    if (o.ry === undefined) g.rotation.y = rand() * 1.4 - 0.7;
    addBox(g, 0.72, 0.82, 0.09, std({ color: 0x8a857a, roughness: 1 }), 0, 0.41, 0);
    ctx.addCircle(o.x, o.z, 0.4, 0.82); // low standable hop-platform
  }

  function buildLampPost(o, g) {
    addCyl(g, 0.16, 0.22, 0.35, ironMat, 0, 0.17, 0, 8);
    addCyl(g, 0.055, 0.075, 2.5, std({ color: 0x2a2320, roughness: 0.6, metalness: 0.4 }), 0, 1.5, 0, 8);
    addCyl(g, 0.09, 0.05, 0.22, ironMat, 0, 2.82, 0, 8);
    // purple grip bands mark the climbable pole
    [0.75, 1.25, 1.75, 2.25].forEach(y => addBox(g, 0.17, 0.09, 0.17, climbGuideMat, 0, y, 0, { cast: false }));
    ctx.addCollider(o.x, o.z, 0.5, 0.5, 3.0);
  }

  // ============================================================ PROPS
  function buildBarrel(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    addCyl(g, 0.3, 0.3, 0.82, woodPropMat, 0, 0.41, 0, 12);
    [0.16, 0.42, 0.68].forEach(hy => {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.315, 0.022, 6, 18), ironMat);
      hoop.rotation.x = Math.PI / 2; hoop.position.y = hy; g.add(hoop);
    });
    const top = new THREE.Mesh(new THREE.CircleGeometry(0.29, 12), woodPropMat);
    top.rotation.x = -Math.PI / 2; top.position.y = 0.825; g.add(top);
    ctx.addCircle(o.x, o.z, 0.42 * s, 0.82 * s);
  }

  function buildCrate(o, g) {
    const s = o.s ?? 0.78;
    g.scale.setScalar(s);
    addBox(g, 1, 1, 1, woodPropMat, 0, 0.5, 0);
    addBox(g, 1.04, 0.14, 1.04, darkWoodMat, 0, 0.8, 0, { cast: false });
    ctx.addCircle(o.x, o.z, 0.62 * s, s);
  }

  function buildSack(o, g) {
    const sack = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), std({ color: 0xa88f63, roughness: 1 }));
    sack.scale.set(1, 0.78, 1); sack.position.y = 0.26; sack.castShadow = true; sack.receiveShadow = true;
    g.add(sack);
    addCyl(g, 0.07, 0.1, 0.18, std({ color: 0x8a7350, roughness: 1 }), 0, 0.55, 0, 7);
    ctx.addCircle(o.x, o.z, 0.4, 0.55);
  }

  function buildHayBale(o, g) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.85, 14), std({ color: 0xa8904e, roughness: 1 }));
    m.rotation.x = Math.PI / 2; m.position.y = 0.52; m.castShadow = true; m.receiveShadow = true;
    g.add(m);
    ctx.addCircle(o.x, o.z, 0.6, 1.04);
  }

  // ============================================================ TRAVERSAL
  // A taut purple tightrope between two roof edges. Endpoints are roof-level
  // (just above the surface) so you can step onto the rope from either end;
  // catching it mid-span drops you into a slow hand-over-hand hang below.
  function buildTightrope(o, g) {
    const A = V3(o.from[0], o.from[1], o.from[2]);
    const B = V3(o.to[0], o.to[1], o.to[2]);
    const len = A.distanceTo(B);
    if (len < 0.5) return;
    const dir = B.clone().sub(A).divideScalar(len);
    ctx.addRope(A, B, len, dir);

    const mid = A.clone().add(B).multiplyScalar(0.5);
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, len, 8), ropeMat);
    rope.position.copy(mid);
    rope.quaternion.setFromUnitVectors(V3(0, 1, 0), dir);
    rope.castShadow = true;
    g.add(rope);
    [A, B].forEach(P => {
      const knot = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), climbGuideMat);
      knot.position.copy(P); g.add(knot);
    });
    // tiny anchor pegs from the roof surface up to each endpoint
    [A, B].forEach(P => {
      const base = ctx.surfaceHeightAt(P.x, P.z);
      const ph = Math.max(0.14, P.y - base);
      addCyl(g, 0.06, 0.08, ph, poleWoodMat, P.x, base + ph / 2, P.z, 7);
    });
    // Small purple marker at the rope midpoint on the minimap.
    ctx.minimapRects.push({ x: (A.x + B.x) / 2, z: (A.z + B.z) / 2, w: 0.5, d: 0.5, color: '#8b3dff' });
  }

  function buildFlag(o, g) {
    const x = o.x, z = o.z;
    const baseY = o.baseY !== undefined ? o.baseY : ctx.surfaceHeightAt(x, z);
    g.position.y = baseY;
    const H = o.poleH ?? 4.8;
    addCyl(g, 0.2, 0.26, 0.22, ironMat, 0, 0.11, 0, 8);
    addCyl(g, 0.07, 0.09, H, poleWoodMat, 0, H / 2, 0, 8);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), climbGuideMat);
    finial.position.y = H + 0.09; g.add(finial);
    // purple climb rungs up the pole
    for (let y = 0.7, i = 0; y < H - 0.25; y += 0.55, i++) {
      addBox(g, 0.19, 0.09, 0.19, climbGuideMat, 0, y, 0, { cast: false });
    }
    // Flag cloth on a pivot at the pole top — rotates around the pole as the
    // player grabs and swings on it.
    const pivot = new THREE.Group();
    pivot.position.set(0, H - 0.35, 0);
    g.add(pivot);
    const clothMat = std({ color: o.color ?? 0xc23b32, roughness: 0.88 });
    const cloth = addBox(pivot, 1.7, 1.15, 0.06, clothMat, 1.15, -0.68, 0);
    addBox(pivot, 0.14, 1.15, 0.07, climbGuideMat, 1.92, -0.68, 0, { cast: false }); // purple grab edge

    ctx.addCollider(x, z, 0.55, 0.55, baseY + H, baseY);
    ctx.addFlag({
      x, z, baseY, poleH: H,
      anchor: { x, y: baseY + H - 0.35, z },
      clothPivot: pivot, clothMesh: cloth,
      clothOffset: { x: 1.15, y: -0.68, z: 0 },
      yaw: o.ry || 0, group: g,
    });
    ctx.minimapRects.push({ x, z, w: 0.6, d: 0.6, color: '#c23b32' });
  }

  function buildPickupHerb(o) {
    ctx.addPickup(o.x, o.z);
  }

  // ============================================================ CATALOG TREE
  const tree = {
    buildings: {
      label: 'Buildings',
      children: {
        house: {
          label: 'Houses',
          children: {
            timber: leaf('buildings.house.timber', 'Timber-framed house', { w: 8, d: 6, h: 3.9, roofH: 1.7 }, (o, g) => buildHouse('timber', o, g)),
            stone: leaf('buildings.house.stone', 'Stone house', { w: 8, d: 6, h: 3.5, roofH: 1.5 }, (o, g) => buildHouse('stone', o, g)),
            wood: leaf('buildings.house.wood', 'Wooden house', { w: 6, d: 5, h: 3.1, roofH: 1.3 }, (o, g) => buildHouse('wood', o, g)),
            stone2: leaf('buildings.house.stone2', 'Weathered stone house', { w: 8, d: 5, h: 3.6, roofH: 1.6 }, (o, g) => buildHouse('stone2', o, g)),
          },
        },
        church: {
          label: 'Church',
          children: {
            nave: leaf('buildings.church.nave', 'Church nave', { w: 7, d: 5, h: 6, roofH: 2.2 }, (o, g) => buildHouse('church', o, g)),
            tower: leaf('buildings.church.tower', 'Church tower (flat climbable top)', { w: 1.9, d: 1.9, h: 8.2 }, (o, g) => buildTower(o, g)),
          },
        },
        tavern: leaf('buildings.tavern', 'Tavern', { w: 8, d: 6, h: 4.1, roofH: 1.8 }, (o, g) => buildHouse('tavern', o, g)),
      },
    },
    structures: {
      label: 'Structures',
      children: {
        fortification: {
          label: 'Fortifications',
          children: {
            wall: leaf('structures.fortification.wall', 'Stone wall segment (climbable top)', { len: 10, h: 2.3, axis: 'x' }, buildWall),
            gate: leaf('structures.fortification.gate', 'Gate (walk under lintel, climb posts)', {}, buildGate),
          },
        },
        market: {
          label: 'Market',
          children: {
            well: leaf('structures.market.well', 'Well (standable rim)', {}, buildWell),
            stall: leaf('structures.market.stall', 'Market stall (climbable awning)', { ry: 0, tone: 'red' }, buildStall),
            cart: leaf('structures.market.cart', 'Hand cart (standable)', { ry: -0.55 }, buildCart),
            table: leaf('structures.market.table', 'Tavern table (standable)', { ry: 0 }, buildTable),
          },
        },
        yard: {
          label: 'Churchyard',
          children: {
            fence: leaf('structures.yard.fence', 'Fence run', { x1: 0, z1: 0, x2: 4, z2: 0 }, buildFence),
            gravestone: leaf('structures.yard.gravestone', 'Gravestone slab (hop platform)', {}, buildGravestone),
          },
        },
        poles: {
          label: 'Poles',
          children: {
            lampPost: leaf('structures.poles.lampPost', 'Lamp post (climbable pole)', {}, buildLampPost),
          },
        },
      },
    },
    props: {
      label: 'Props',
      children: {
        barrel: leaf('props.barrel', 'Barrel', { s: 1 }, buildBarrel),
        crate: leaf('props.crate', 'Crate', { s: 0.8, ry: 0 }, buildCrate),
        sack: leaf('props.sack', 'Sack', {}, buildSack),
        hayBale: leaf('props.hayBale', 'Hay bale', { ry: 0 }, buildHayBale),
      },
    },
    traversal: {
      label: 'Traversal',
      children: {
        tightrope: leaf('traversal.tightrope', 'Tightrope between two roof edges (walk from ends, slow-hang from middle)', { from: [0, 3.2, 0], to: [0, 3.0, 4] }, buildTightrope),
        flag: leaf('traversal.flag', 'Flag pole + swingable banner', { poleH: 4.8, color: 0xc23b32 }, buildFlag),
      },
    },
    pickups: {
      label: 'Pickups',
      children: {
        herb: leaf('pickups.herb', 'Healing herb pickup', {}, buildPickupHerb),
      },
    },
  };

  return tree;
}
