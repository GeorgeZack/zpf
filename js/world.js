import * as THREE from 'three';
import {
  mulberry32, timberTexture, stoneTexture, woodTexture, churchTexture, roofTexture,
  groundTexture, grassTexture, dirtTexture, doorTexture, tavernSignTexture,
  stripesTexture, stainedGlassTexture,
} from './textures.js';
import { flameTextures, glowMaterial, deadTreeTexture, gravestoneTexture } from './sprites.js';

const std = (opts) => new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, ...opts });

function cloneTex(base, rx, ry) {
  const t = base.clone();
  t.needsUpdate = true;
  t.repeat.set(rx, ry);
  return t;
}

export function buildVillage(scene) {
  const rand = mulberry32(2026);
  const colliders = [];   // AABBs {minX,maxX,minZ,maxZ}
  const circles = [];     // {x,z,r}
  const torches = [];     // {flame, glow, light, x,y,z, seed}
  const minimapRects = [];
  const buildingProfiles = []; // {x,z,w,d,wallH,roofH} — roofs are walkable slopes

  // topY = height of the standable top (Infinity = blocks at any height)
  const addCollider = (x, z, w, d, topY = Infinity, minY = 0) => colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, topY, minY });
  const addCircle = (x, z, r, topY = Infinity) => circles.push({ x, z, r, topY });

  // ---------- shared textures / materials ----------
  const texTimber = timberTexture();
  const texStone = stoneTexture(23);
  const texStone2 = stoneTexture(71);
  const texWood = woodTexture(37);
  const texChurch = churchTexture();
  const texRoof = roofTexture(67);
  const texDoor = doorTexture();
  const darkWoodMat = std({ color: 0x3a2a1a, roughness: 0.95 });
  // Purple handhold trails + ledge strips mark every climbable route.
  const climbGuideMat = std({ color: 0x8b3dff, emissive: 0x5a1fd0, emissiveIntensity: 0.55, roughness: 0.45 });
  const ironMat = std({ color: 0x232329, roughness: 0.55, metalness: 0.6 });
  const stoneDarkMat = std({ color: 0x4c463e, roughness: 1 });

  function wallBase(type) {
    if (type === 'timber') return texTimber;
    if (type === 'wood') return texWood;
    if (type === 'church') return texChurch;
    if (type === 'stone2') return texStone2;
    return texStone;
  }

  // Buildings are plain, untextured test-area volumes now — flat colors only,
  // slightly varied per building so masses still read separately.
  const PLAIN_WALLS = { timber: 0xd9c69c, stone: 0x9a958c, stone2: 0x8f8a82, wood: 0x8a6a45, church: 0xb5ad9d };
  function wallMaterial(type, faceLen, height) {
    void faceLen; void height;
    const mat = std({ color: PLAIN_WALLS[type] ?? 0x999999, roughness: 0.95 });
    mat.color.offsetHSL(0, 0, (rand() - 0.5) * 0.04);
    return mat;
  }

  function roofMaterial() {
    const tints = [0x7a4a3a, 0x6b5a52, 0x5d6a7a, 0x8a5a44, 0x71584a];
    return std({ color: tints[(rand() * tints.length) | 0], roughness: 0.95 });
  }

  function box(w, h, d, mat, x, y, z, opts = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    if (opts.ry) m.rotation.y = opts.ry;
    if (opts.rx) m.rotation.x = opts.rx;
    if (opts.rz) m.rotation.z = opts.rz;
    m.castShadow = opts.cast !== false;
    m.receiveShadow = opts.receive !== false;
    (opts.parent || scene).add(m);
    return m;
  }

  // ---------- roofs (gabled prism: ExtrudeGeometry group 0 = gable caps, 1 = slopes) ----------
  function addRoof(cx, baseY, cz, w, d, h, wallType, ridgeAlongX = true) {
    const over = 0.55;
    const shapeW = (ridgeAlongX ? d : w) + over * 2;
    const shape = new THREE.Shape();
    shape.moveTo(-shapeW / 2, 0); shape.lineTo(shapeW / 2, 0); shape.lineTo(0, h); shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: (ridgeAlongX ? w : d) + over * 2, bevelEnabled: false });
    geo.translate(0, 0, -((ridgeAlongX ? w : d) + over * 2) / 2);
    const gableMat = wallMaterial(wallType, shapeW, h);
    const mesh = new THREE.Mesh(geo, [gableMat, roofMaterial()]);
    mesh.position.set(cx, baseY - 0.03, cz);
    if (ridgeAlongX) mesh.rotation.y = Math.PI / 2;
    mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);
    // ridge beam
    const ridgeLen = (ridgeAlongX ? w : d) + over * 2 - 0.1;
    const ridge = box(ridgeAlongX ? ridgeLen : 0.16, 0.14, ridgeAlongX ? 0.16 : ridgeLen, darkWoodMat, cx, baseY + h + 0.02, cz);
    ridge.castShadow = false;
    return mesh;
  }

  // ---------- doors & windows ----------
  const doorMat = std({ color: 0x5a4130, roughness: 0.9 });
  const frameMat = std({ color: 0x2e2013, roughness: 0.9 });
  const litGlassMat = new THREE.MeshStandardMaterial({
    color: 0x33506e, emissive: 0x1a2736, emissiveIntensity: 0.5, roughness: 0.18, metalness: 0.35,
  });
  const darkGlassMat = std({ color: 0x141210, roughness: 0.25, metalness: 0.3 });
  const shutterMat = std({ color: 0x4d5a3a, roughness: 0.95 });

  function facadeFrame(dir) {
    // returns rotationY so local +Z faces `dir`
    return { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }[dir];
  }

  function addDoor(b, dir, doorW = 1.15, doorH = 2.15) {
    const g = new THREE.Group();
    const ry = facadeFrame(dir);
    if (dir === 'south') g.position.set(b.x, 0, b.z + b.d / 2);
    if (dir === 'north') g.position.set(b.x, 0, b.z - b.d / 2);
    if (dir === 'east') g.position.set(b.x + b.w / 2, 0, b.z);
    if (dir === 'west') g.position.set(b.x - b.w / 2, 0, b.z);
    g.rotation.y = ry;
    scene.add(g);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(doorW, doorH), doorMat);
    door.position.set(0, doorH / 2 + 0.04, 0.045); door.receiveShadow = true; g.add(door);
    const jamb = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.1), frameMat); m.position.set(x, y, 0.03); m.castShadow = true; g.add(m); };
    jamb(0.16, doorH + 0.1, -doorW / 2 - 0.06, doorH / 2);
    jamb(0.16, doorH + 0.1, doorW / 2 + 0.06, doorH / 2);
    jamb(doorW + 0.45, 0.2, 0, doorH + 0.16);
    const step = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.5, 0.12, 0.55), stoneDarkMat);
    step.position.set(0, 0.06, 0.3); step.receiveShadow = true; g.add(step);
    return g;
  }

  function addWindow(x, y, z, ry, lit, w = 0.85, h = 1.05, stained = null) {
    const g = new THREE.Group();
    g.position.set(x, y, z); g.rotation.y = ry;
    scene.add(g);
    const fr = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, h + 0.16, 0.09), frameMat);
    fr.position.z = 0.02; fr.castShadow = true; g.add(fr);
    const glassMat = stained || (lit ? litGlassMat : darkGlassMat);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, h), glassMat);
    glass.position.z = 0.075; g.add(glass);
    if (!stained) {
      const barV = new THREE.Mesh(new THREE.BoxGeometry(0.05, h, 0.03), frameMat); barV.position.z = 0.09; g.add(barV);
      const barH = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, 0.03), frameMat); barH.position.z = 0.09; g.add(barH);
      // shutters
      [-1, 1].forEach(s => {
        const sh = new THREE.Mesh(new THREE.BoxGeometry(w * 0.42, h + 0.06, 0.04), shutterMat);
        sh.position.set(s * (w / 2 + w * 0.23), 0, 0.05); sh.castShadow = true; g.add(sh);
      });
      // little sill
      const sill = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.09, 0.16), stoneDarkMat);
      sill.position.set(0, -h / 2 - 0.1, 0.06); g.add(sill);
    }
    return g;
  }

  function facadeWindows(b, dir, count) {
    const len = (dir === 'south' || dir === 'north') ? b.w : b.d;
    const offs = count === 1 ? [0] : count === 2 ? [-0.28, 0.28] : [-0.34, 0.34];
    const wy = Math.min(b.h - 1.05, 2.15);
    offs.forEach(f => {
      const o = f * len;
      const lit = rand() > 0.28;
      if (dir === 'south') addWindow(b.x + o, wy, b.z + b.d / 2 + 0.02, 0, lit);
      if (dir === 'north') addWindow(b.x + o, wy, b.z - b.d / 2 - 0.02, Math.PI, lit);
      if (dir === 'east') addWindow(b.x + b.w / 2 + 0.02, wy, b.z + o, Math.PI / 2, lit);
      if (dir === 'west') addWindow(b.x - b.w / 2 - 0.02, wy, b.z + o, -Math.PI / 2, lit);
    });
  }

  // ---------- buildings ----------
  // Purple ledge strips on all four eaves + zigzag handhold trails up the
  // south and east faces: the visual "you can climb here" language.
  function addClimbGuides(b) {
    const stripY = b.h - 0.1;
    box(b.w * 0.98, 0.13, 0.1, climbGuideMat, b.x, stripY, b.z + b.d / 2 + 0.05, { cast: false });
    box(b.w * 0.98, 0.13, 0.1, climbGuideMat, b.x, stripY, b.z - b.d / 2 - 0.05, { cast: false });
    box(0.1, 0.13, b.d * 0.98, climbGuideMat, b.x + b.w / 2 + 0.05, stripY, b.z, { cast: false });
    box(0.1, 0.13, b.d * 0.98, climbGuideMat, b.x - b.w / 2 - 0.05, stripY, b.z, { cast: false });
    const offS = Math.min(b.w * 0.25, 1.8), offE = Math.min(b.d * 0.25, 1.8);
    for (let y = 0.75, i = 0; y < b.h - 0.3; y += 0.55, i++) {
      const zig = (i % 2) ? 0.2 : -0.2;
      box(0.38, 0.13, 0.09, climbGuideMat, b.x + offS + zig, y, b.z + b.d / 2 + 0.06, { cast: false, rz: zig });
      box(0.09, 0.13, 0.38, climbGuideMat, b.x + b.w / 2 + 0.06, y, b.z + offE + zig, { cast: false, rx: zig });
    }
  }

  const buildings = [
    { type: 'timber', x: -13, z: -8, w: 8, d: 6, h: 3.9, door: 'south', roofH: 1.7 },
    { type: 'stone', x: 13, z: -8, w: 8, d: 6, h: 3.5, door: 'south', roofH: 1.5 },
    { type: 'church', x: -0.5, z: -9.5, w: 7, d: 5, h: 6, door: 'south', roofH: 2.2 },
    { type: 'wood', x: -14.5, z: 1.5, w: 6, d: 5, h: 3.1, door: 'east', roofH: 1.3 },
    { type: 'tavern', x: 13.5, z: 0.5, w: 8, d: 6, h: 4.1, door: 'west', roofH: 1.8 },
    { type: 'stone2', x: -13, z: 8.5, w: 8, d: 5, h: 3.6, door: 'north', roofH: 1.6 },
    { type: 'wood', x: 13, z: 8.5, w: 8, d: 5, h: 3.3, door: 'north', roofH: 1.4 },
    { type: 'wood', x: -5.5, z: -4, w: 4.5, d: 4, h: 2.7, door: 'south', roofH: 1.1 },
    { type: 'stone', x: 5, z: 9.8, w: 5, d: 4, h: 3.0, door: 'north', roofH: 1.2 },
  ];

  for (const b of buildings) {
    const type = b.type === 'tavern' ? 'timber' : b.type;
    const sideX = wallMaterial(type, b.d, b.h);   // ±x faces (span d)
    const sideZ = wallMaterial(type, b.w, b.h);   // ±z faces (span w)
    const capMat = std({ color: 0x241a12, roughness: 1 });
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(b.w, b.h, b.d),
      [sideX, sideX, capMat, capMat, sideZ, sideZ],
    );
    mesh.position.set(b.x, b.h / 2, b.z);
    mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);

    addRoof(b.x, b.h, b.z, b.w, b.d, b.roofH, type, true);
    addClimbGuides(b);
    addDoor(b, b.door, b.type === 'church' ? 1.6 : 1.15, b.type === 'church' ? 2.9 : 2.15);
    facadeWindows(b, b.door, b.w >= 7 || b.d >= 7 ? 2 : 1);
    const opp = { south: 'north', north: 'south', east: 'west', west: 'east' }[b.door];
    facadeWindows(b, opp, 1);
    facadeWindows(b, b.door === 'east' || b.door === 'west' ? 'north' : 'east', 1);
    facadeWindows(b, b.door === 'east' || b.door === 'west' ? 'south' : 'west', 1);

    if (rand() > 0.35) {
      // chimney poking through the ridge
      const chx = b.x + (rand() - 0.5) * b.w * 0.5;
      box(0.55, 1.5, 0.55, wallMaterial('stone', 1, 1), chx, b.h + b.roofH * 0.72, b.z + (rand() - 0.5) * 0.6);
      box(0.75, 0.16, 0.75, stoneDarkMat, chx, b.h + b.roofH * 0.72 + 0.8, b.z);
    }
    buildingProfiles.push({ x: b.x, z: b.z, w: b.w, d: b.d, wallH: b.h, roofH: b.roofH });
    addCollider(b.x, b.z, b.w, b.d, b.h);
    const colors = { timber: '#c8a86a', stone: '#9a958c', stone2: '#8f8a82', wood: '#9a7450', church: '#b0a696', tavern: '#c8a86a' };
    minimapRects.push({ x: b.x, z: b.z, w: b.w, d: b.d, color: colors[b.type] || '#aa9' });
  }

  // church tower with little spire, front-right corner
  {
    const tx = 2.3, tz = -7.4;
    const tm = wallMaterial('church', 2, 8);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(1.9, 8.2, 1.9), tm);
    tower.position.set(tx, 4.1, tz); tower.castShadow = true; tower.receiveShadow = true;
    scene.add(tower);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(1.6, 2.1, 4), roofMaterial());
    spire.position.set(tx, 8.2 + 1.05, tz); spire.rotation.y = Math.PI / 4;
    spire.castShadow = true; scene.add(spire);
    addWindow(tx, 6.4, tz + 0.97, 0, true, 0.55, 1.1);
    addWindow(tx, 3.2, tz + 0.97, 0, false, 0.5, 0.9);
    // bell opening (dark recess with a hint of bronze)
    box(0.9, 1.1, 0.08, std({ color: 0x120e0a, roughness: 1 }), tx, 7.2, tz + 0.96, { cast: false });
    const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.3, 0.42, 10), std({ color: 0x8a6f35, metalness: 0.75, roughness: 0.4 }));
    bell.position.set(tx, 7.15, tz + 1.02); scene.add(bell);
    // purple handhold trails up the tower + ledge strips at its top
    for (let y = 0.75, i = 0; y < 7.9; y += 0.55, i++) {
      const zig = (i % 2) ? 0.18 : -0.18;
      box(0.38, 0.13, 0.09, climbGuideMat, tx + zig, y, tz + 1.01, { cast: false, rz: zig });
      box(0.09, 0.13, 0.38, climbGuideMat, tx + 1.01, y, tz + zig, { cast: false, rx: zig });
    }
    box(1.94, 0.13, 0.1, climbGuideMat, tx, 8.12, tz + 1.0, { cast: false });
    box(0.1, 0.13, 1.94, climbGuideMat, tx + 1.0, 8.12, tz, { cast: false });
    addCollider(tx, tz, 1.9, 1.9, 8.2);
    minimapRects.push({ x: tx, z: tz, w: 1.9, d: 1.9, color: '#b0a696' });
    // stained glass above the church door
    const stained = new THREE.MeshStandardMaterial({
      color: 0x6a4fd0, emissive: 0x3d2a80, emissiveIntensity: 0.55, roughness: 0.4, side: THREE.DoubleSide,
    });
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 2.0), stained);
    sg.position.set(-0.5, 4.35, -9.5 + 2.5 + 0.06); scene.add(sg);
  }

  // tavern sign hanging off the west facade by the door
  {
    const signTex = tavernSignTexture();
    const signMat = std({ color: 0x6e5233, roughness: 0.9, side: THREE.DoubleSide });
    const gx = 13.5 - 4 - 0.85, gz = 0.5 + 1.9;
    const bracket = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.15, 6), ironMat);
    bracket.rotation.z = Math.PI / 2; bracket.position.set(13.5 - 4 - 0.55, 3.15, gz);
    scene.add(bracket);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.95, 1.55), [signMat, signMat, darkWoodMat, darkWoodMat, darkWoodMat, darkWoodMat]);
    board.position.set(gx, 2.5, gz); board.castShadow = true; scene.add(board);
    [-0.55, 0.55].forEach(off => {
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.35, 5), ironMat);
      chain.position.set(gx, 3.05, gz + off); scene.add(chain);
    });
  }

  // ---------- perimeter wall + gate ----------
  function wallSegment(cx, cz, len, alongX) {
    const mat = wallMaterial('stone', len, 2.3);
    const m = alongX
      ? box(len, 2.3, 0.7, mat, cx, 1.15, cz)
      : box(0.7, 2.3, len, mat, cx, 1.15, cz);
    void m;
    const cap = alongX
      ? box(len, 0.22, 1.0, stoneDarkMat, cx, 2.4, cz)
      : box(1.0, 0.22, len, stoneDarkMat, cx, 2.4, cz);
    cap.castShadow = false;
    addCollider(cx, cz, alongX ? len : 0.7, alongX ? 0.7 : len, 2.5);
    box(alongX ? len : 0.24, 0.09, alongX ? 0.24 : len, climbGuideMat, cx, 2.56, cz, { cast: false });
    minimapRects.push({ x: cx, z: cz, w: alongX ? len : 0.7, d: alongX ? 0.7 : len, color: '#6e6a64' });
  }
  wallSegment(0, -13, 40, true);
  wallSegment(-10.9, 13, 17.8, true);
  wallSegment(10.9, 13, 17.8, true);
  wallSegment(-19.7, 0, 26, false);
  wallSegment(19.7, 0, 26, false);
  // gate posts + lintel
  [-2.3, 2.3].forEach(gx => {
    const p = box(0.9, 3.3, 0.9, wallMaterial('stone', 1, 3), gx, 1.65, 13);
    void p;
    box(1.2, 0.3, 1.2, stoneDarkMat, gx, 3.4, 13);
    addCollider(gx, 13, 0.9, 0.9, 3.55);
  });
  box(5.6, 0.55, 0.8, darkWoodMat, 0, 3.35, 13);
  addCollider(0, 13, 5.6, 0.8, 3.62, 3.07); // gate lintel — run across it, but walk UNDER it freely

  // ---------- ground ----------
  const outer = new THREE.Mesh(new THREE.CircleGeometry(80, 48), std({ map: grassTexture(), roughness: 1 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
  scene.add(outer);

  const town = new THREE.Mesh(new THREE.PlaneGeometry(41, 28), std({ map: groundTexture(), roughness: 1 }));
  town.rotation.x = -Math.PI / 2; town.position.y = 0.01; town.receiveShadow = true;
  scene.add(town);

  const dirtTexNS = cloneTex(dirtTexture(), 1.2, 9);
  const dirtTexEW = cloneTex(dirtTexture(), 13, 1.2);
  const pathNS = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 27), std({ map: dirtTexNS, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
  pathNS.rotation.x = -Math.PI / 2; pathNS.position.set(0, 0.03, 0.5); pathNS.receiveShadow = true; scene.add(pathNS);
  const pathEW = new THREE.Mesh(new THREE.PlaneGeometry(39, 3.2), std({ map: dirtTexEW, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
  pathEW.rotation.x = -Math.PI / 2; pathEW.position.set(0, 0.03, 1); pathEW.receiveShadow = true; scene.add(pathEW);

  // churchyard grass patch
  const yard = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 5.5), std({ map: cloneTex(grassTexture(), 3, 3), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
  yard.rotation.x = -Math.PI / 2; yard.position.set(-6.8, 0.03, -9.5); yard.receiveShadow = true; scene.add(yard);

  // ---------- the well ----------
  {
    const wx = 0, wz = 1;
    const stoneMat = wallMaterial('stone', 5, 1);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.26, 1.05, 18), [stoneMat, stoneDarkMat, stoneDarkMat]);
    base.position.set(wx, 0.52, wz); base.castShadow = true; base.receiveShadow = true; scene.add(base);
    const water = new THREE.Mesh(new THREE.CircleGeometry(0.95, 18), std({ color: 0x0d1420, roughness: 0.15, metalness: 0.5 }));
    water.rotation.x = -Math.PI / 2; water.position.set(wx, 0.84, wz); scene.add(water);
    // rim stones
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.14, 0.09, 8, 24), stoneDarkMat);
    rim.rotation.x = Math.PI / 2; rim.position.set(wx, 1.06, wz); rim.castShadow = true; scene.add(rim);
    [-1.08, 1.08].forEach(off => box(0.16, 2.1, 0.16, darkWoodMat, wx + off, 1.55, wz));
    const crank = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.3, 8), darkWoodMat);
    crank.rotation.z = Math.PI / 2; crank.position.set(wx, 2.15, wz); crank.castShadow = true; scene.add(crank);
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.15, 5), std({ color: 0x8a7350, roughness: 1 }));
    rope.position.set(wx, 1.6, wz); scene.add(rope);
    const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.13, 0.26, 10), wallMaterial('wood', 2, 1));
    bucket.position.set(wx, 1.05, wz); bucket.castShadow = true; scene.add(bucket);
    addRoof(wx, 2.55, wz, 2.4, 2.5, 0.75, 'wood', true);
    addCircle(wx, wz, 1.45, 1.05);
    minimapRects.push({ x: wx, z: wz, w: 2.4, d: 2.4, color: '#8f8a82' });
  }

  // ---------- props ----------
  const flameMats = flameTextures();
  const sharedGlow = glowMaterial();
  const woodPropMat = std({ map: cloneTex(texWood, 3, 1), roughness: 0.95 });

  function barrel(x, z, s = 1) {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); scene.add(g);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.82, 12), woodPropMat);
    body.scale.set(1, 1, 1); body.position.y = 0.41; body.castShadow = true; body.receiveShadow = true; g.add(body);
    // bulge: a squashed sphere section is overkill; add hoops instead
    [0.16, 0.42, 0.68].forEach(hy => {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.315, 0.022, 6, 18), ironMat);
      hoop.rotation.x = Math.PI / 2; hoop.position.y = hy; g.add(hoop);
    });
    const top = new THREE.Mesh(new THREE.CircleGeometry(0.29, 12), woodPropMat);
    top.rotation.x = -Math.PI / 2; top.position.y = 0.825; g.add(top);
    addCircle(x, z, 0.42 * s, 0.82 * s);
    return g;
  }

  function crate(x, z, s = 0.78, ry = 0, y = null) {
    const m = box(s, s, s, woodPropMat, x, y === null ? s / 2 : y, z, { ry });
    // corner battens
    const bat = box(s * 1.02, s * 0.14, s * 1.02, darkWoodMat, x, (y === null ? s / 2 : y) + s * 0.32, z, { ry, cast: false });
    void bat; void m;
    if (y === null) addCircle(x, z, s * 0.62, s);
    return m;
  }

  function sack(x, z) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), std({ color: 0xa88f63, roughness: 1 }));
    m.scale.set(1, 0.78, 1); m.position.set(x, 0.26, z); m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
    const tie = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 0.18, 7), std({ color: 0x8a7350, roughness: 1 }));
    tie.position.set(x, 0.55, z); scene.add(tie);
    addCircle(x, z, 0.4, 0.55);
  }

  function hayBale(x, z, ry) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.85, 14), std({ color: 0xa8904e, roughness: 1 }));
    m.rotation.x = Math.PI / 2; m.rotation.y = ry;
    m.position.set(x, 0.52, z); m.castShadow = true; m.receiveShadow = true; scene.add(m);
    addCircle(x, z, 0.6, 1.04);
  }

  function lampPost(x, z, withLight) {
    const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.35, 8), ironMat);
    base.position.y = 0.17; base.castShadow = true; g.add(base);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 2.5, 8), std({ color: 0x2a2320, roughness: 0.6, metalness: 0.4 }));
    post.position.y = 1.5; post.castShadow = true; g.add(post);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.05, 0.22, 8), ironMat);
    cup.position.y = 2.82; g.add(cup);
    const flame = new THREE.Sprite(flameMats[0]);
    flame.position.set(0, 3.2, 0); flame.scale.set(0.5, 0.72, 1); g.add(flame);
    const glow = new THREE.Sprite(sharedGlow);
    glow.position.set(0, 3.18, 0); glow.scale.set(2.4, 2.4, 1); g.add(glow);
    let light = null;
    if (withLight) {
      light = new THREE.PointLight(0xff8f3f, 16, 12, 2);
      light.position.set(0, 3.15, 0); g.add(light);
    }
    torches.push({ flame, glow, light, x, y: 3.15, z, seed: rand() * 100 });
    addCircle(x, z, 0.3);
  }

  function wallTorch(x, y, z, ry) {
    const flame = new THREE.Sprite(flameMats[0]);
    flame.position.set(x, y, z); flame.scale.set(0.42, 0.6, 1); scene.add(flame);
    const glow = new THREE.Sprite(sharedGlow);
    glow.position.set(x, y, z); glow.scale.set(1.9, 1.9, 1); scene.add(glow);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.04, 0.2, 7), ironMat);
    cup.position.set(x, y - 0.34, z); scene.add(cup);
    void ry;
    torches.push({ flame, glow, light: null, x, y, z, seed: rand() * 100 });
  }

  // market stalls ringing the well
  const awningTexA = stripesTexture('#8a3b2e', '#d8c9a8', 113);
  const awningTexB = stripesTexture('#3f5a3a', '#d8c9a8', 127);
  function stall(x, z, ry, tex) {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = ry; scene.add(g);
    const counter = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.95, 0.95), woodPropMat);
    counter.position.set(0, 0.48, 0.55); counter.castShadow = true; counter.receiveShadow = true; g.add(counter);
    const counterTop = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.08, 1.1), darkWoodMat);
    counterTop.position.set(0, 0.99, 0.55); counterTop.castShadow = true; g.add(counterTop);
    [[-1.3, -0.7], [1.3, -0.7], [-1.3, 1.05], [1.3, 1.05]].forEach(([px, pz]) => {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 2.45, 7), darkWoodMat);
      post.position.set(px, 1.22, pz); post.castShadow = true; g.add(post);
    });
    const awning = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.07, 2.3), std({ color: tex === awningTexA ? 0xa04030 : 0x4d6a44, roughness: 0.95 }));
    awning.position.set(0, 2.42, 0.15); awning.rotation.x = 0.16; awning.castShadow = true; g.add(awning);
    // goods: piles of apples/produce, cloth bolt, sacks behind
    const goodsCols = [0xb0402e, 0xd9822b, 0x7d9a3d];
    [-0.85, 0, 0.85].forEach((off, gi) => {
      const pile = new THREE.Group(); pile.position.set(off, 1.03, 0.55); g.add(pile);
      const colMat = std({ color: goodsCols[gi % 3], roughness: 0.6 });
      for (let i = 0; i < 7; i++) {
        const s = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 7), colMat);
        const a = (i / 7) * Math.PI * 2;
        s.position.set(Math.cos(a) * 0.16, i === 6 ? 0.2 : 0.07, Math.sin(a) * 0.16);
        pile.add(s);
      }
    });
    const cloth = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.1, 8), std({ color: 0x6b3d63, roughness: 0.9 }));
    cloth.rotation.z = Math.PI / 2; cloth.position.set(-0.9, 1.12, 0.8); g.add(cloth);
    const backTable = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 0.8), darkWoodMat);
    backTable.position.set(0, 0.78, -0.55); backTable.castShadow = true; g.add(backTable);
    [[-1.1, -0.85], [1.1, -0.85], [-1.1, -0.25], [1.1, -0.25]].forEach(([px, pz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.78, 0.09), darkWoodMat);
      leg.position.set(px, 0.39, pz); g.add(leg);
    });
    addCircle(x, z, 1.75, 2.45); // stall awning is a standable platform
  }
  stall(-5.2, -1.8, Math.PI * 0.78, awningTexA);
  stall(5.2, -1.8, -Math.PI * 0.78, awningTexB);
  stall(-5.2, 4.2, Math.PI * 0.22, awningTexB);
  stall(5.2, 4.2, -Math.PI * 0.22, awningTexA);

  // a hand cart by the tavern
  {
    const g = new THREE.Group(); g.position.set(8.2, 0, 4.6); g.rotation.y = -0.55; scene.add(g);
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.16, 1.45), woodPropMat);
    bed.position.y = 0.92; bed.castShadow = true; bed.receiveShadow = true; g.add(bed);
    [-0.68, 0.68].forEach(off => {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.5, 0.08), woodPropMat);
      rail.position.set(0, 1.22, off); rail.castShadow = true; g.add(rail);
    });
    [-0.8, 0.8].forEach(off => {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 0.09, 14), darkWoodMat);
      wheel.rotation.x = Math.PI / 2; wheel.position.set(-0.2, 0.56, off); wheel.castShadow = true; g.add(wheel);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.16, 8), ironMat);
      hub.rotation.x = Math.PI / 2; hub.position.set(-0.2, 0.56, off); g.add(hub);
    });
    [-0.35, 0.35].forEach(off => {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.9, 7), darkWoodMat);
      shaft.rotation.z = Math.PI / 2 - 0.22; shaft.position.set(2.0, 0.62, off); shaft.castShadow = true; g.add(shaft);
    });
    const sackM = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), std({ color: 0xa88f63, roughness: 1 }));
    sackM.scale.set(1.15, 0.7, 0.9); sackM.position.set(-0.4, 1.28, 0); sackM.castShadow = true; g.add(sackM);
    addCircle(8.2, 4.6, 1.7, 1.0);
  }

  // scattered barrels / crates / sacks / hay (visual clutter in believable spots)
  const scatter = [
    ['barrel', -8.6, -4.6], ['barrel', -8.0, -4.2], ['crate', -8.8, -3.8],
    ['barrel', 8.7, -4.4], ['sack', 8.1, -4.8], ['crate', 8.9, 5.6],
    ['barrel', -9.4, 5.4], ['barrel', -9.0, 6.1], ['crate', -9.2, 4.7],
    ['crate', 2.2, -6.2], ['barrel', 2.7, -6.4], ['sack', -2.4, -6.3],
    ['hay', -7.5, 10.8, 0.4], ['hay', 8.4, 10.6, 1.1],
    ['barrel', -17.8, 4.8], ['crate', 18.0, -4.6], ['barrel', 17.8, 5.2],
    ['sack', -3.4, 11.4], ['crate', 3.8, 11.2],
  ];
  for (const [kind, sx, sz, ry] of scatter) {
    if (kind === 'barrel') barrel(sx, sz, 0.95 + rand() * 0.15);
    if (kind === 'crate') crate(sx, sz, 0.72 + rand() * 0.2, rand() * 0.8);
    if (kind === 'sack') sack(sx, sz);
    if (kind === 'hay') hayBale(sx, sz, ry || 0);
  }
  crate(-8.6, -4.6, 0.7, 0.4, 1.18); // stacked crate on another (no extra collider)

  // tavern tables outside the west door
  [[8.6, -1.2], [8.6, 2.2]].forEach(([tx2, tz2]) => {
    box(1.5, 0.09, 0.95, darkWoodMat, tx2, 0.78, tz2, { ry: 0.15 });
    [[-0.6, -0.35], [0.6, -0.35], [-0.6, 0.35], [0.6, 0.35]].forEach(([ox, oz]) =>
      box(0.09, 0.78, 0.09, darkWoodMat, tx2 + ox, 0.39, tz2 + oz, { cast: false }));
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.13, 8), std({ color: 0x8a8578, roughness: 0.4, metalness: 0.6 }));
    mug.position.set(tx2 + 0.3, 0.89, tz2); scene.add(mug);
    addCircle(tx2, tz2, 0.85, 0.82);
  });

  // lampposts around the square + gate torches + church door lanterns
  lampPost(-6.5, -3.2, true);
  lampPost(6.5, -3.2, true);
  lampPost(-6.5, 5.6, true);
  lampPost(6.5, 5.6, true);
  wallTorch(-2.3, 3.75, 12.4, 0);
  wallTorch(2.3, 3.75, 12.4, 0);
  wallTorch(-1.7, 3.1, -6.9, 0);
  wallTorch(0.7, 3.1, -6.9, 0);

  // ---------- churchyard: fence + gravestones ----------
  {
    const fx0 = -9.2, fx1 = -4.2, fz0 = -12.2, fz1 = -7.2;
    const post = (x, z) => box(0.13, 0.95, 0.13, darkWoodMat, x, 0.47, z, { cast: false });
    const railRun = (x1, z1, x2, z2) => {
      const len = Math.hypot(x2 - x1, z2 - z1);
      const ang = Math.atan2(z2 - z1, x2 - x1);
      [0.55, 0.82].forEach(hy => {
        const r = box(len, 0.07, 0.05, darkWoodMat, (x1 + x2) / 2, hy, (z1 + z2) / 2, { ry: -ang, cast: false });
        void r;
      });
      addCollider((x1 + x2) / 2, (z1 + z2) / 2, Math.abs(x2 - x1) || 0.2, Math.abs(z2 - z1) || 0.2, 0.95);
    };
    for (let x = fx0; x <= fx1 + 0.01; x += 1.0) { post(x, fz0); post(x, fz1); }
    for (let z = fz0 + 1; z < fz1; z += 1.0) { post(fx0, z); post(fx1, z); }
    railRun(fx0, fz0, fx1, fz0);            // north
    railRun(fx0, fz0, fx0, fz1);            // west
    railRun(fx1, fz0, fx1, fz1 - 1.6);      // east (gap at south-east corner)
    railRun(fx0, fz1, fx1 - 1.8, fz1);      // south partial, gate gap

    const graveMat = new THREE.MeshStandardMaterial({
      map: gravestoneTexture(9), transparent: true, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1,
    });
    const graveGeo = new THREE.PlaneGeometry(0.72, 0.9);
    const rows = [
      [-8.4, -11.2, 0.15], [-7.2, -11.4, -0.2], [-6.0, -11.1, 0.3], [-4.9, -11.4, -0.1],
      [-8.2, -9.6, -0.25], [-6.8, -9.8, 0.1], [-5.4, -9.5, 0.35],
      [-8.5, -8.2, 0.2], [-5.9, -8.4, -0.15],
    ];
    for (const [gx, gz, tilt] of rows) {
      const m = new THREE.Mesh(graveGeo, graveMat);
      m.position.set(gx, 0.42, gz);
      m.rotation.set(-0.12 + (rand() - 0.5) * 0.1, (rand() - 0.5) * 0.5, tilt * 0.25);
      m.castShadow = true;
      scene.add(m);
      addCircle(gx, gz, 0.4, 0.5);
    }
  }

  // ---------- dead trees (crossed alpha planes) ----------
  const treeMat = new THREE.MeshStandardMaterial({
    map: deadTreeTexture(5), transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 1,
  });
  function deadTree(x, z, s = 1) {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); g.rotation.y = rand() * 3; scene.add(g);
    const geo = new THREE.PlaneGeometry(2.0, 3.0);
    [0, Math.PI / 2].forEach(ry => {
      const p = new THREE.Mesh(geo, treeMat);
      p.position.y = 1.48; p.rotation.y = ry; p.castShadow = true; g.add(p);
    });
    addCircle(x, z, 0.4 * s, 0.9 * s);
  }
  deadTree(-17.5, -11.5, 1.15);
  deadTree(17.8, -11.8, 1.0);
  deadTree(-3.4, 12.2, 0.9);
  deadTree(3.6, 12.0, 1.05);
  deadTree(-14, 12.2, 0.85);
  deadTree(15, -12.2, 0.8);
  deadTree(-9.8, -11.8, 0.95);

  // ---------- rocks + distant hills/forest ----------
  const rockGeo = new THREE.DodecahedronGeometry(0.4, 0);
  const rockMat = std({ color: 0x6b665c, roughness: 1, flatShading: true });
  let placed = 0, guard = 0;
  while (placed < 42 && guard++ < 600) {
    const x = (rand() - 0.5) * 70, z = (rand() - 0.5) * 55;
    const insideTown = Math.abs(x) < 20.5 && Math.abs(z) < 14;
    if (insideTown && rand() > 0.25) continue;
    let bad = false;
    for (const c of colliders) if (x > c.minX - 0.8 && x < c.maxX + 0.8 && z > c.minZ - 0.8 && z < c.maxZ + 0.8) { bad = true; break; }
    if (bad) continue;
    const s = 0.4 + rand() * 1.3;
    const m = new THREE.Mesh(rockGeo, rockMat);
    m.scale.set(s, s * (0.5 + rand() * 0.5), s);
    m.position.set(x, s * 0.12, z);
    m.rotation.set(rand() * 3, rand() * 3, rand() * 3);
    m.castShadow = insideTown; m.receiveShadow = true;
    scene.add(m);
    placed++;
  }

  const hillMat = std({ color: 0x66779a, roughness: 1, flatShading: true });
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + rand() * 0.3;
    const dist = 52 + rand() * 18;
    const h = 7 + rand() * 8;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(9 + rand() * 9, h, 7), hillMat);
    cone.position.set(Math.cos(a) * dist, h / 2 - 0.5, Math.sin(a) * dist);
    cone.rotation.y = rand() * 3;
    scene.add(cone);
  }
  const pineMat = std({ color: 0x2e4a2c, roughness: 1, flatShading: true });
  for (let i = 0; i < 46; i++) {
    const a = rand() * Math.PI * 2;
    const dist = 27 + rand() * 26;
    const x = Math.cos(a) * dist, z = Math.sin(a) * dist;
    if (Math.abs(x) < 24 && Math.abs(z) < 18) continue;
    const h = 3 + rand() * 3.5;
    const tree = new THREE.Mesh(new THREE.ConeGeometry(1.1 + rand(), h, 7), pineMat);
    tree.position.set(x, h / 2, z);
    scene.add(tree);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 1.0, 6), darkWoodMat);
    trunk.position.set(x, 0.5, z); scene.add(trunk);
  }

  // Grapple targets: every collidable box with a standable top becomes a solid
  // (walls/fences at their topY, buildings at eaves height), plus thin ridge
  // beams along each roof peak and the well roof — the fun stuff to latch onto.
  const solids3d = colliders
    .filter(c => Number.isFinite(c.topY))
    .map(c => ({ minX: c.minX, minY: c.minY || 0, maxX: c.maxX, maxY: c.topY, minZ: c.minZ, maxZ: c.maxZ }));
  for (const pr of buildingProfiles) {
    solids3d.push({
      minX: pr.x - pr.w / 2 - 0.55, maxX: pr.x + pr.w / 2 + 0.55,
      minY: pr.wallH, maxY: pr.wallH + pr.roofH, minZ: pr.z - 0.35, maxZ: pr.z + 0.35,
    });
  }
  solids3d.push({ minX: -1.35, maxX: 1.35, minY: 2.35, maxY: 3.35, minZ: 1 - 1.45, maxZ: 1 + 1.45 }); // well roof

  // Herb pickups up high — the parkour reward routes (y resolved in game.js)
  const pickupsXZ = [
    { x: -13, z: -6.6 },   // NW timber roof slope
    { x: -0.5, z: -8.1 },  // church roof slope
    { x: 13.5, z: 1.9 },   // tavern roof slope
    { x: -5.5, z: -2.9 },  // shed roof slope
    { x: 0, z: 13 },       // gate lintel / wall top
    { x: 2.3, z: -7.4 },   // church tower top
  ];

  return {
    colliders,
    circles,
    buildingProfiles,
    solids3d,
    pickupsXZ,
    torches,
    flameMats,
    minimapRects,
    bounds: { minX: -30, maxX: 30, minZ: -24, maxZ: 34 },
    playerSpawn: { x: 0, z: 9.8, yaw: 0 },
    zombieSpawns: [
      { x: -8.0, z: -6.6 }, { x: 8.0, z: -6.6 }, { x: 0.0, z: -5.2 },
      { x: -18.2, z: 5.0 }, { x: 18.3, z: 6.2 }, { x: 18.3, z: -10.8 },
      { x: -18.2, z: -11.8 }, { x: 0.0, z: 12.0 }, { x: -8.0, z: 11.4 },
      { x: 8.6, z: 11.2 }, { x: -8.2, z: 0.5 }, { x: 8.2, z: 0.2 },
      { x: -6.5, z: -9.2 }, { x: 0.0, z: 16.5 },
    ],
  };
}
