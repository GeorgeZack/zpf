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
import { woodTexture, makeCanvas } from './textures.js';

// Wall path styles & smart node types (shared between prefabs.js runtime builder
// and editor UI). Every style shares the exact same polyline node model
// `points: [[x, z, nodeType?], ...]` so authors can draw a footprint once,
// swap architectural patterns at will, and customize corners/ends/towers.
export const WALL_PATH_STYLES = {
  stone:      { label: 'Stone wall',        h: 2.3, thick: 0.7,  color: '#6e6a64' },
  battlement: { label: 'Castle battlement', h: 3.4, thick: 1.05, color: '#78746c' },
  palisade:   { label: 'Palisade wall',     h: 2.2, thick: 0.58, color: '#80694b' },
  ruined:     { label: 'Ruined stone wall', h: 2.2, thick: 0.72, color: '#736f68' },
  quay:       { label: 'Harbor / canal quay', h: 1.1, thick: 1.4, color: '#7a7770' },
  fence:      { label: 'Wooden fence',      h: 0.95, thick: 0.22, color: '#7d6346' },
  barricade:  { label: 'Barricade (spikes)', h: 1.15, thick: 1.0, color: '#7c6244' },
};

export const WALL_NODE_TYPES = {
  auto:     'Auto',
  outer:    'Outer corner',
  inner:    'Inner corner',
  end:      'End cap',
  tower:    'Corner turret',
  buttress: 'Buttress pier',
  flush:    'Flush seam',
};

// Classify every vertex along a polyline into geometric roles (end / outer /
// inner / straight) plus its outward bisector / tangent angle for clean
// corner-piece orientation.
export function classifyWallPathNodes(points, closed = false) {
  const n = Array.isArray(points) ? points.length : 0;
  const out = [];
  if (n < 2) return out;
  const isClosed = !!closed && n >= 3;

  const segDir = (a, b) => {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    return len > 1e-4 ? { x: dx / len, z: dz / len, len } : { x: 1, z: 0, len: 0 };
  };

  for (let i = 0; i < n; i++) {
    const rawOverride = typeof points[i]?.[2] === 'string' && WALL_NODE_TYPES[points[i][2]] ? points[i][2] : 'auto';
    const hasIn = isClosed || i > 0;
    const hasOut = isClosed || i < n - 1;
    const uIn = hasIn ? segDir(points[(i - 1 + n) % n], points[i]) : null;
    const uOut = hasOut ? segDir(points[i], points[(i + 1) % n]) : null;

    let autoKind = 'end';
    let dirX = 1, dirZ = 0; // local +X tangent / outward-pointing end direction
    let outX = 0, outZ = 1; // local +Z outward normal (right-hand side of path)
    let bendAngle = 0;

    if (!hasIn && uOut) {
      // Open start cap: tangent points along wall, end-face points backward (-uOut)
      autoKind = 'end';
      dirX = -uOut.x; dirZ = -uOut.z;
      outX = -uOut.z; outZ = uOut.x;
    } else if (!hasOut && uIn) {
      // Open end cap: end-face points forward (+uIn)
      autoKind = 'end';
      dirX = uIn.x; dirZ = uIn.z;
      outX = -uIn.z; outZ = uIn.x;
    } else if (uIn && uOut) {
      const dot = Math.max(-1, Math.min(1, uIn.x * uOut.x + uIn.z * uOut.z));
      const cross = uIn.x * uOut.z - uIn.z * uOut.x;
      bendAngle = Math.acos(dot);
      // Right-hand outward normals of incoming & outgoing segments
      const nInX = -uIn.z, nInZ = uIn.x;
      const nOutX = -uOut.z, nOutZ = uOut.x;
      let bx = nInX + nOutX, bz = nInZ + nOutZ;
      const bl = Math.hypot(bx, bz);
      if (bl > 1e-4) { bx /= bl; bz /= bl; }
      else { bx = nInX; bz = nInZ; }
      outX = bx; outZ = bz;
      // Tangent perpendicular to bisector (pointing roughly along wall flow)
      dirX = bz; dirZ = -bx;

      if (bendAngle < 0.24) {
        autoKind = 'straight';
      } else if (cross < 0) {
        // Right-hand (+Z) face wraps around the outside of this bend
        autoKind = 'outer';
      } else {
        // Right-hand (+Z) face forms an inside pocket at this bend
        autoKind = 'inner';
      }
    }

    const kind = rawOverride === 'auto' ? autoKind : rawOverride;
    const ry = -Math.atan2(dirZ, dirX);
    out.push({
      index: i,
      autoKind,
      override: rawOverride,
      kind,
      isStart: !isClosed && i === 0,
      isEnd: !isClosed && i === n - 1,
      dirX, dirZ, outX, outZ,
      bendAngle,
      ry,
    });
  }
  return out;
}

// Cache solid-colour materials per catalog build. Prefabs create hundreds of
// same-coloured boxes/cylinders; sharing the material lets the runtime
// static batcher merge them into a handful of draw calls. Textured/object
// option values (maps, colors) stay uncached since their textures are unique.
let stdCache = new Map();
function std(opts = {}) {
  for (const v of Object.values(opts)) {
    if (v && typeof v === 'object') {
      return new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, ...opts });
    }
  }
  const key = Object.keys(opts).sort().map((k) => `${k}:${String(opts[k])}`).join('|');
  let m = stdCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, ...opts });
    stdCache.set(key, m);
  }
  return m;
}

function cloneTex(base, rx, ry) {
  const t = base.clone();
  t.needsUpdate = true;
  t.repeat.set(rx, ry);
  return t;
}

const leaf = (id, label, defaults, build) => ({ id, label, defaults, build });

export function createCatalog(ctx) {
  stdCache = new Map(); // editor rebuilds dispose old materials; don't reuse them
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
  // Extra solid-colour materials for the medieval catalog (no new textures).
  const clayMat = std({ color: 0x9a6d4f, roughness: 1 });
  const canvasMat = std({ color: 0xb8ad8e, roughness: 1 });
  const strawMat = std({ color: 0xa89355, roughness: 1 });
  const waterMat = std({ color: 0x2f4f58, roughness: 0.25, metalness: 0.1 });
  const clothRedMat = std({ color: 0x8e332c, roughness: 0.95 });
  const clothBlueMat = std({ color: 0x394b66, roughness: 0.95 });
  const bronzeMat = std({ color: 0x8b6a35, roughness: 0.45, metalness: 0.55 });
  const goldMat = std({ color: 0xb99345, roughness: 0.4, metalness: 0.6 });
  const flameMat = std({ color: 0xff9a35, emissive: 0xff5a12, emissiveIntensity: 1.5, roughness: 0.6 });
  const emberMat = std({ color: 0x3a1d12, emissive: 0xff4a10, emissiveIntensity: 0.8, roughness: 1 });
  const darkGlassMat = std({ color: 0x1c2228, roughness: 0.35, metalness: 0.1, emissive: 0x0b1520, emissiveIntensity: 0.4 });
  const brownWoodMat = std({ color: 0x6d5439, roughness: 0.95 });
  const greyStoneMat = std({ color: 0x85837c, roughness: 1 });
  // 1600s/1700s Dutch / Scandinavian / Baltic Hanseatic palette
  const copperMat = std({ color: 0x4e8070, roughness: 0.55, metalness: 0.25 });
  const copperDarkMat = std({ color: 0x3b6357, roughness: 0.65, metalness: 0.22 });
  const sandstoneMat = std({ color: 0xc8bfa8, roughness: 0.92 });
  const terracottaRoofMat = std({ color: 0x8a422e, roughness: 0.92 });
  const dutchSlateRoofMat = std({ color: 0x343b42, roughness: 0.88 });
  const HANSA_TONES = {
    brick: 0x8c4536,
    ochre: 0xc6a35a,
    sage: 0x64786a,
    slate: 0x556470,
    cream: 0xc9bfaa,
    terracotta: 0xa5583c,
  };
  const HANSA_MINIMAP = {
    brick: '#a05544',
    ochre: '#c9a964',
    sage: '#6d8273',
    slate: '#637380',
    cream: '#cec5b2',
    terracotta: '#b36648',
  };

  const WALL_COLORS = {
    timber: 0xc4b493, stone: 0x8d8b84, stone2: 0x7d807c, wood: 0x766149,
    church: 0xa19d90, monastery: 0xa9a69a, tavern: 0xb9a787,
    daub: 0xb6a98c, brick: 0x8a6654, castle: 0x86847d, civic: 0xa89a80,
    market: 0xb09c78, farm: 0x88775d, military: 0x7f7d76,
  };
  const MINIMAP_COLORS = {
    timber: '#c8a86a', stone: '#9a958c', stone2: '#8f8a82', wood: '#9a7450',
    church: '#b0a696', monastery: '#aaa79a', tavern: '#c8a86a',
    daub: '#c0ad88', brick: '#9b7a66', castle: '#8f8d86', civic: '#b0a184',
    market: '#b7a27d', farm: '#958366', military: '#8a8880',
  };
  const ROOF_TINTS = [0x5e4c45, 0x554f4c, 0x4d5760, 0x64524a, 0x58504a];
  const ROOF_OVERHANG = 0.55; // eave/gable overhang included in the roof collision profile

  const wallMats = new Map();
  function styleWall(style) {
    rand(); // preserve the historical RNG stream for procedural placements
    let mat = wallMats.get(style);
    if (!mat) {
      mat = std({ color: WALL_COLORS[style] ?? 0x999999, roughness: 0.95 });
      wallMats.set(style, mat);
    }
    return mat;
  }
  const roofMats = ROOF_TINTS.map((c) => std({ color: c, roughness: 0.95 }));
  function roofMat() {
    return roofMats[(rand() * roofMats.length) | 0];
  }
  const grimeMats = new Map();
  function grimeMat(style) {
    let mat = grimeMats.get(style);
    if (!mat) {
      const c = new THREE.Color(WALL_COLORS[style] ?? 0x999999).multiplyScalar(0.58);
      c.offsetHSL(0, -0.05, 0);
      mat = std({ color: c.getHex(), roughness: 1 });
      grimeMats.set(style, mat);
    }
    return mat;
  }

  const _unitBox = new THREE.BoxGeometry(1, 1, 1);
  const _ubPos = _unitBox.attributes.position.array;
  const _ubNorm = _unitBox.attributes.normal.array;
  const _ubUv = _unitBox.attributes.uv.array;
  const _ubIdx = _unitBox.index.array;
  const _tmpM4 = new THREE.Matrix4();
  const _tmpQ = new THREE.Quaternion();
  const _tmpE = new THREE.Euler();
  const _tmpP = new THREE.Vector3();
  const _tmpS = new THREE.Vector3();
  const _tmpV = new THREE.Vector3();
  const _tmpN = new THREE.Vector3();

  // Pack multiple boxes into a single BufferGeometry & Mesh so large 1:1 cities
  // render in 10-20x fewer draw calls in both the editor and game runtime.
  function addMergedBoxes(parent, specs, mat, opts = {}) {
    if (!specs.length) return null;
    const vPer = 24, iPer = 36;
    const n = specs.length;
    const pos = new Float32Array(n * vPer * 3);
    const norm = new Float32Array(n * vPer * 3);
    const uv = new Float32Array(n * vPer * 2);
    const idx = n * vPer > 65535 ? new Uint32Array(n * iPer) : new Uint16Array(n * iPer);
    for (let b = 0; b < n; b++) {
      const s = specs[b];
      _tmpE.set(s.rx || 0, s.ry || 0, s.rz || 0);
      _tmpQ.setFromEuler(_tmpE);
      _tmpP.set(s.x || 0, s.y || 0, s.z || 0);
      _tmpS.set(s.w, s.h, s.d);
      _tmpM4.compose(_tmpP, _tmpQ, _tmpS);
      const vOff = b * vPer;
      for (let v = 0; v < vPer; v++) {
        _tmpV.set(_ubPos[v * 3], _ubPos[v * 3 + 1], _ubPos[v * 3 + 2]).applyMatrix4(_tmpM4);
        const o3 = (vOff + v) * 3;
        pos[o3] = _tmpV.x; pos[o3 + 1] = _tmpV.y; pos[o3 + 2] = _tmpV.z;
        _tmpN.set(_ubNorm[v * 3], _ubNorm[v * 3 + 1], _ubNorm[v * 3 + 2]).applyQuaternion(_tmpQ);
        norm[o3] = _tmpN.x; norm[o3 + 1] = _tmpN.y; norm[o3 + 2] = _tmpN.z;
        const o2 = (vOff + v) * 2;
        uv[o2] = _ubUv[v * 2]; uv[o2 + 1] = _ubUv[v * 2 + 1];
      }
      const iOff = b * iPer;
      for (let k = 0; k < iPer; k++) idx[iOff + k] = _ubIdx[k] + vOff;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = opts.cast !== false;
    m.receiveShadow = opts.receive !== false;
    if (opts.userData) Object.assign(m.userData, opts.userData);
    parent.add(m);
    return m;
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
    mesh.userData.cutawayRoof = true;
    g.add(mesh);
    const ridge = addBox(g, rw, 0.14, 0.16, darkWoodMat, 0, baseY + roofH + 0.02, 0);
    ridge.castShadow = false;
    ridge.userData.cutawayRoof = true;
  }

  // Purple climb markings packed into ONE single merged mesh per building.
  function addClimbGuidesLocal(g, w, d, h, overhang = ROOF_OVERHANG) {
    const boxes = [];
    const rw = w + overhang * 2, rd = d + overhang * 2;
    if (overhang > 0.01) {
      boxes.push({ w: rw * 0.94, h: 0.08, d: 0.1, x: 0, y: h - 0.05, z: rd / 2 + 0.03 });
      boxes.push({ w: rw * 0.94, h: 0.08, d: 0.1, x: 0, y: h - 0.05, z: -rd / 2 - 0.03 });
    } else {
      boxes.push({ w: w * 0.98, h: 0.13, d: 0.1, x: 0, y: h - 0.1, z: d / 2 + 0.05 });
      boxes.push({ w: w * 0.98, h: 0.13, d: 0.1, x: 0, y: h - 0.1, z: -d / 2 - 0.05 });
    }
    boxes.push({ w: 0.1, h: 0.13, d: d * 0.98, x: w / 2 + 0.05, y: h - 0.1, z: 0 });
    boxes.push({ w: 0.1, h: 0.13, d: d * 0.98, x: -w / 2 - 0.05, y: h - 0.1, z: 0 });
    const offS = Math.min(w * 0.25, 1.8), offE = Math.min(d * 0.25, 1.8);
    for (let y = 0.75, i = 0; y < h - 0.3; y += 0.55, i++) {
      const zig = (i % 2) ? 0.2 : -0.2;
      boxes.push({ w: 0.38, h: 0.13, d: 0.09, x: offS + zig, y, z: d / 2 + 0.06, rz: zig });
      boxes.push({ w: 0.09, h: 0.13, d: 0.38, x: w / 2 + 0.06, y, z: offE + zig, rx: zig });
    }
    addMergedBoxes(g, boxes, climbGuideMat, { cast: false, userData: { cutawayGuides: true } });
  }

  // Buildings and gates support quarter-turn rotation (0, 90, 180, 270 deg):
  // collider footprints and roof profiles swap w/d on odd turns and store ry
  // so the game's roof/eave math can rotate with the visual geometry.
  function quarterTurn(o) {
    const q = Math.round((o.ry || 0) / (Math.PI / 2));
    const n = ((q % 4) + 4) % 4;
    return { ry: n * Math.PI / 2, odd: (n % 2) === 1 };
  }

  // Extra primitive helpers used by the medieval catalog.
  function addSphere(parent, r, mat, x, y, z, seg = 10) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.max(6, seg - 2)), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
    parent.add(m); return m;
  }
  function addCone(parent, r, h, mat, x, y, z, seg = 8) {
    const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, seg), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
    parent.add(m); return m;
  }
  function addBeam(parent, x1, y1, z1, x2, y2, z2, thick, mat, thickZ = thick) {
    const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1;
    const len = Math.hypot(dx, dy, dz) || 0.001;
    const m = new THREE.Mesh(new THREE.BoxGeometry(len, thick, thickZ), mat);
    m.position.set((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m); return m;
  }
  // World-space AABB collider for a local offset on a quarter-turned prefab.
  function addQuarterCollider(o, lx, lz, lw, ld, topY, minY = 0) {
    const qt = quarterTurn(o);
    const c = Math.cos(qt.ry), s = Math.sin(qt.ry);
    const wx = o.x + lx * c + lz * s;
    const wz = o.z - lx * s + lz * c;
    return ctx.addCollider(wx, wz, qt.odd ? ld : lw, qt.odd ? lw : ld, topY, minY);
  }
  function snapQuarter(o, g) {
    const qt = quarterTurn(o);
    g.rotation.y = qt.ry;
    return qt;
  }
  function addRoofChimney(g, o, lx = o.w * 0.2, lz = o.d * 0.14) {
    const rd = o.d + ROOF_OVERHANG * 2;
    const t = Math.max(0, 1 - Math.abs(lz) / (rd / 2));
    const top = o.h + o.roofH * t;
    addBox(g, 0.55, 1.5, 0.55, greyStoneMat, lx, top + 0.35, lz).userData.cutawayRoof = true;
    addBox(g, 0.72, 0.15, 0.72, stoneDarkMat, lx, top + 1.15, lz, { cast: false }).userData.cutawayRoof = true;
  }
  function addRoofCross(g, o, lx = 0, lz = 0) {
    const top = o.h + o.roofH;
    addBox(g, 0.12, 1.1, 0.12, bronzeMat, lx, top + 0.55, lz).userData.cutawayRoof = true;
    addBox(g, 0.55, 0.12, 0.12, bronzeMat, lx, top + 0.65, lz).userData.cutawayRoof = true;
  }
  // Simple facade read: dark door + merged window mesh in solid colours.
  function addFacadeDetails(g, w, d, h, style) {
    const church = style === 'church' || style === 'monastery';
    const castle = style === 'castle' || style === 'military';
    const doorW = church ? Math.min(1.7, w * 0.28) : 1.0;
    const doorH = Math.min(church ? 2.6 : 1.95, h * 0.62);
    addBox(g, doorW, doorH, 0.08, darkWoodMat, 0, doorH / 2, d / 2 + 0.02, { cast: false });
    if (church) addBox(g, doorW * 1.25, 0.16, 0.1, stoneDarkMat, 0, doorH + 0.08, d / 2 + 0.02, { cast: false });
    const winW = church ? 0.42 : castle ? 0.2 : 0.62;
    const winH = church ? Math.min(2.0, h * 0.34) : castle ? 0.58 : Math.min(1.0, h * 0.25);
    const winY = h * (church ? 0.62 : 0.58);
    const winBoxes = [];
    const frontN = Math.max(1, Math.floor((w - 1.6) / 2.4));
    for (let i = 0; i < frontN; i++) {
      const x = frontN === 1 ? 0 : -w * 0.32 + (i / (frontN - 1)) * w * 0.64;
      if (Math.abs(x) > doorW * 0.7) {
        winBoxes.push({ w: winW, h: winH, d: 0.07, x, y: winY, z: d / 2 + 0.015 });
        winBoxes.push({ w: winW, h: winH, d: 0.07, x, y: winY, z: -d / 2 - 0.015 });
      } else if (!church) {
        winBoxes.push({ w: winW, h: winH, d: 0.07, x: x + winW * 1.2, y: winY + winH * 0.45, z: d / 2 + 0.015 });
      }
    }
    const sideN = Math.max(1, Math.floor((d - 1.6) / 2.6));
    for (let i = 0; i < sideN; i++) {
      const z = sideN === 1 ? 0 : -d * 0.3 + (i / (sideN - 1)) * d * 0.6;
      winBoxes.push({ w: 0.07, h: winH, d: winW, x: w / 2 + 0.015, y: winY, z });
      winBoxes.push({ w: 0.07, h: winH, d: winW, x: -w / 2 - 0.015, y: winY, z });
    }
    addMergedBoxes(g, winBoxes, darkGlassMat, { cast: false });
  }

  // Local-offset oriented collider (arbitrary yaw) for buildings/interiors.
  function addLocalObbCollider(o, lx, lz, lw, ld, topY, minY = 0) {
    const ry = o.ry || 0;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const wx = o.x + lx * cos + lz * sin;
    const wz = o.z - lx * sin + lz * cos;
    return ctx.addCollider(wx, wz, lw, ld, topY, minY, ry);
  }

  // Hollow enterable shell: floor slab + four real-thickness walls with a
  // walk-through doorway (doorSide: S/N/E/W) and optional window openings.
  // Every wall piece registers an exact OBB collider (same rotation as group).
  function buildHollowShell(g, o, wallM, h, style) {
    const w = o.w, d = o.d;
    const t = Math.min(0.45, Math.max(0.18, o.wallT ?? 0.34));
    const doorSide = ['S', 'N', 'E', 'W'].includes(o.doorSide) ? o.doorSide : 'S';
    const floorMat = std({ color: 0x6b5238, roughness: 1 });
    // Floor slab (top 0.08 m; walkable step)
    const floorMesh = addBox(g, w - t * 2, 0.08, d - t * 2, floorMat, 0, 0.04, 0, { cast: false });
    floorMesh.userData.interiorFloor = true;
    ctx.addGroundPick(floorMesh);
    addLocalObbCollider(o, 0, 0, w - t * 2, d - t * 2, 0.08, 0);

    const sides = [
      { key: 'N', axis: 'x', len: w, sgn: -1 },
      { key: 'S', axis: 'x', len: w, sgn: 1 },
      { key: 'W', axis: 'z', len: d, sgn: -1 },
      { key: 'E', axis: 'z', len: d, sgn: 1 },
    ];
    for (const side of sides) {
      const len = side.len;
      const openings = [];
      if (side.key === doorSide) {
        const dw = Math.min(o.doorW ?? 1.6, len * 0.46);
        const dh = Math.min(o.doorH ?? 2.25, Math.max(1.7, h - 0.2));
        openings.push({ t0: -dw / 2, t1: dw / 2, y0: 0, y1: dh, door: true });
      }
      if (o.windows !== false && h >= 2.35 && len >= 3.0) {
        const nWin = len >= 6.5 ? 2 : 1;
        const ww = Math.min(0.86, len * 0.22);
        const sill = Math.min(1.08, h * 0.44);
        const top = Math.min(h - 0.32, sill + 0.82);
        if (top - sill > 0.4) {
          for (let i = 0; i < nWin; i++) {
            const c = nWin === 1 ? 0 : -len * 0.24 + i * len * 0.48;
            const t0 = c - ww / 2, t1 = c + ww / 2;
            const conflict = openings.some(op => !(t1 < op.t0 - 0.3 || t0 > op.t1 + 0.3));
            if (!conflict) openings.push({ t0, t1, y0: sill, y1: top, window: true });
          }
        }
      }
      openings.sort((a, b) => a.t0 - b.t0);
      const addWallPiece = (t0, t1, y0, y1) => {
        if (t1 - t0 < 0.035 || y1 - y0 < 0.035) return;
        const midT = (t0 + t1) / 2, pieceLen = t1 - t0, pieceH = y1 - y0, midY = (y0 + y1) / 2;
        let lx, lz, bw, bd;
        if (side.axis === 'x') {
          lx = midT; lz = side.sgn * (d / 2 - t / 2);
          bw = pieceLen; bd = t;
        } else {
          lx = side.sgn * (w / 2 - t / 2); lz = midT;
          bw = t; bd = pieceLen;
        }
        const wallMesh = addBox(g, bw, pieceH, bd, wallM, lx, midY, lz);
        wallMesh.userData.interiorWallSide = side.key;
        wallMesh.userData.interiorShell = true;
        addLocalObbCollider(o, lx, lz, bw, bd, y1, y0);
      };
      let cursor = -len / 2;
      for (const op of openings) {
        if (op.t0 > cursor) addWallPiece(cursor, op.t0, 0, h);
        if (op.y0 > 0.03) addWallPiece(op.t0, op.t1, 0, op.y0);
        if (op.y1 < h - 0.03) addWallPiece(op.t0, op.t1, op.y1, h);
        cursor = Math.max(cursor, op.t1);
      }
      if (cursor < len / 2) addWallPiece(cursor, len / 2, 0, h);
    }
  }

  function rotatedFootprint(o, w, d) {
    const ry = o.ry || 0;
    const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
    return { w: c * w + s * d, d: s * w + c * d };
  }

  function buildHouse(style, o, g) {
    const w = o.w, d = o.d, h = o.h, roofH = o.roofH;
    const ry = o.ry || 0;
    const wallM = styleWall(style);
    if (o.hollow) {
      buildHollowShell(g, o, wallM, h, style);
    } else {
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallM);
      body.position.y = h / 2;
      body.castShadow = true; body.receiveShadow = true;
      g.add(body);
      // damp/grime plinth band around the base — cheap grounding + material mood
      addBox(g, w + 0.04, 0.5, d + 0.04, grimeMat(style), 0, 0.25, 0, { cast: false });
      if (o.details !== false) addFacadeDetails(g, w, d, h, style);
    }
    addRoofLocal(g, w, d, roofH, h, wallM, roofMat());
    addClimbGuidesLocal(g, w, d, h);
    if (!o.hollow) ctx.addCollider(o.x, o.z, w, d, h, 0, ry);
    ctx.buildingProfiles.push({
      x: o.x, z: o.z, w, d,
      roofW: w + ROOF_OVERHANG * 2, roofD: d + ROOF_OVERHANG * 2,
      wallH: g.position.y + h, roofH, ry, hollow: !!o.hollow,
    });
    const fp = rotatedFootprint(o, w, d);
    ctx.minimapRects.push({ x: o.x, z: o.z, w, d, ry, color: MINIMAP_COLORS[style] || '#aa9' });
  }

  function buildTower(o, g, style = 'church') {
    const w = o.w, d = o.d, h = o.h;
    const ry = o.ry || 0;
    const wallM = styleWall(style);
    if (o.hollow) {
      buildHollowShell(g, o, wallM, h, style);
    } else {
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallM);
      body.position.y = h / 2;
      body.castShadow = true; body.receiveShadow = true;
      g.add(body);
      addBox(g, w + 0.04, 0.6, d + 0.04, grimeMat(style), 0, 0.3, 0, { cast: false });
      addFacadeDetails(g, w, d, h, style === 'church' ? 'church' : 'castle');
    }
    addClimbGuidesLocal(g, w, d, h, 0);
    // flat roof cap (no decorative spire: the top is the playable platform)
    addBox(g, w, 0.12, d, roofMat(), 0, h + 0.03, 0).userData.cutawayRoof = true;
    if (o.hollow) {
      // overhead roof slab so hollow tower interiors keep a ceiling/platform
      ctx.addCollider(o.x, o.z, w, d, h + 0.09, h - 0.06, ry);
    } else {
      ctx.addCollider(o.x, o.z, w, d, h + 0.09, 0, ry);
    }
    // Flat tower cap is a walkable roof target too (used by horde pyramids and
    // the ?test=1 church-tower extreme stacking scenario).
    ctx.buildingProfiles.push({
      x: o.x, z: o.z, w, d,
      roofW: w, roofD: d,
      wallH: g.position.y + h + 0.09, roofH: 0, ry,
      hollow: !!o.hollow, tower: true,
    });
    const fp = rotatedFootprint(o, w, d);
    ctx.minimapRects.push({ x: o.x, z: o.z, w, d, ry, color: MINIMAP_COLORS[style] || '#b0a696' });
  }

  // ============================================================ STRUCTURES
  function wallAngle(o) {
    if (Number.isFinite(o.ry)) return o.ry;
    return o.axis === 'z' ? Math.PI / 2 : 0;
  }

  function buildWall(o, g) {
    const len = o.len, h = o.h ?? 2.3, thick = o.thick ?? 0.7;
    const ry = wallAngle(o);
    g.rotation.y = ry;
    const wallM = styleWall('stone');
    addBox(g, len, h, thick, wallM, 0, h / 2, 0);
    const cap = addBox(g, len, 0.22, thick + 0.3, stoneDarkMat, 0, h + 0.1, 0);
    cap.castShadow = false;
    // purple top ledge strip + handholds merged into 1 single mesh
    const guides = [{ w: len, h: 0.09, d: 0.24, x: 0, y: h + 0.26, z: 0 }];
    for (let x = -len / 2 + 1.2, i = 0; x < len / 2 - 0.8; x += 3.2, i++) {
      const side = i % 2 ? 1 : -1;
      const y = 0.75 + (i % 3) * 0.45;
      guides.push({ w: 0.38, h: 0.13, d: 0.09, x, y, z: side * (thick / 2 + 0.06), rz: 0.2 * side });
    }
    addMergedBoxes(g, guides, climbGuideMat, { cast: false });
    ctx.addCollider(o.x, o.z, len, thick, h + 0.2, 0, ry);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: thick, ry, color: '#6e6a64' });
  }

  function buildGate(o, g) {
    const postH = 3.3;
    const ry = o.ry || 0;
    g.rotation.y = ry;
    [-2.3, 2.3].forEach(gx => {
      addBox(g, 0.9, postH, 0.9, styleWall('stone'), gx, postH / 2, 0);
      addBox(g, 1.2, 0.3, 1.2, stoneDarkMat, gx, postH + 0.1, 0);
      addBox(g, 0.7, 0.06, 0.7, climbGuideMat, gx, postH + 0.28, 0, { cast: false }); // purple post-top marker
    });
    addBox(g, 5.6, 0.55, 0.8, darkWoodMat, 0, 3.35, 0);
    addBox(g, 5.6, 0.07, 0.6, climbGuideMat, 0, 3.65, 0, { cast: false }); // purple lintel top
    [-2.3, 2.3].forEach(lx => {
      addLocalObbCollider(o, lx, 0, 0.9, 0.9, postH + 0.25, 0);
    });
    // Lintel: solid overhead beam (minY), walk under it freely, run across the top.
    addLocalObbCollider(o, 0, 0, 5.6, 0.8, 3.62, 3.07);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 5.6, d: 0.9, ry, color: '#7a756d' });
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
    const c = ctx.addCollider(cx, cz, worldW, worldD, 2.45); // awning is a standable, climbable platform
    c.soft = 0.42; // canvas top cushions falls but does not negate them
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
    ctx.addCollider((x1 + x2) / 2, (z1 + z2) / 2, Math.max(0.2, len), 0.2, 0.95, 0, -ang);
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
    const col = ctx.colliders[ctx.colliders.length - 1];
    ctx.addPole?.({ x: o.x, z: o.z, baseY: col?.minY || 0, h: 3.0, r: 0.25, kind: 'lamp', group: g, collider: col });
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
    const c = ctx.addCircle(o.x, o.z, 0.4, 0.55); c.soft = 0.45;
  }

  function buildHayBale(o, g) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.85, 14), std({ color: 0xa8904e, roughness: 1 }));
    m.rotation.x = Math.PI / 2; m.position.y = 0.52; m.castShadow = true; m.receiveShadow = true;
    g.add(m);
    const c = ctx.addCircle(o.x, o.z, 0.6, 1.04); c.soft = 0.34;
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

  // Editor-authored climbable ledge / mid-wall handhold OR no-climb damage strip.
  // Works on arbitrary building geometry (walls, curved towers, trim, windowsills).
  function buildLedge(o, g) {
    const f = o.from || [0, 3.2, 0];
    const t = o.to || [4, 3.2, 0];
    const x1 = f[0], z1 = f[2], x2 = t[0], z2 = t[2];
    const topY = Number.isFinite(f[1]) ? f[1] : 3.2;
    const dx = x2 - x1, dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) return;
    const flip = !!o.flip;
    const mantle = o.mantle !== false;
    const block = !!o.block;
    ctx.addLedge({ x1, z1, x2, z2, topY, flip, mantle, block });

    // Optional architectural handhold trim in-game (hidden when block=true or visible=false).
    const yaw = Math.atan2(-dz, dx);
    const mx = (x1 + x2) * 0.5, mz = (z1 + z2) * 0.5;
    if (!block && o.visible !== false) {
      const beam = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.11, 0.14),
        mantle ? climbGuideMat : poleWoodMat,
      );
      beam.position.set(mx, topY - 0.055, mz);
      beam.rotation.y = yaw;
      beam.castShadow = true;
      beam.receiveShadow = true;
      g.add(beam);
      // Small brackets at ends so handholds read naturally on masonry/wood walls.
      const tx = dx / len, tz = dz / len;
      for (const u of [0.12, Math.max(0.12, len - 0.12)]) {
        const br = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.18), ironMat);
        br.position.set(x1 + tx * u, topY - 0.08, z1 + tz * u);
        br.rotation.y = yaw;
        g.add(br);
      }
    } else {
      // Invisible functional hit proxy so the editor can still raycast/select it easily.
      const proxy = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.18, 0.22),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      proxy.position.set(mx, topY, mz);
      proxy.rotation.y = yaw;
      proxy.userData.editorPickProxy = true;
      g.add(proxy);
    }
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
    const col = ctx.colliders[ctx.colliders.length - 1];
    const flagObj = ctx.addFlag({
      x, z, baseY, poleH: H,
      anchor: { x, y: baseY + H - 0.35, z },
      clothPivot: pivot, clothMesh: cloth,
      clothOffset: { x: 1.15, y: -0.68, z: 0 },
      yaw: o.ry || 0, group: g,
    });
    ctx.addPole?.({ x, z, baseY, h: H, r: 0.28, kind: 'flag', group: g, collider: col, flag: flagObj });
    ctx.minimapRects.push({ x, z, w: 0.6, d: 0.6, color: '#c23b32' });
  }

  function buildPickupHerb(o) {
    ctx.addPickup(o.x, o.z);
  }

  // ============================================================ HANSEATIC / BALTIC RENAISSANCE PREFABS
  // Single shared grayscale Hanseatic facade texture (tinted via mat.color!)
  // so batchStaticWorld folds ALL 6 brick/ochre/sage/slate/cream/terracotta
  // tones into ONE vertex-colored draw call per chunk!
  const hansaBaseTex = {};
  function getHansaFacadeTex(isWarehouse) {
    const k = isWarehouse ? 'w' : 'h';
    if (hansaBaseTex[k]) return hansaBaseTex[k];
    const c = makeCanvas(256, 256);
    const x = c.getContext('2d');
    // Light neutral base so mat.color tints cleanly to brick/ochre/sage/etc.
    x.fillStyle = '#ecebe6';
    x.fillRect(0, 0, 256, 256);
    // Subtle masonry courses
    x.fillStyle = 'rgba(0,0,0,0.09)';
    for (let y = 0; y < 232; y += 8) x.fillRect(0, y, 256, 1.5);
    x.fillStyle = 'rgba(255,255,255,0.12)';
    for (let y = 4; y < 232; y += 16) x.fillRect(0, y, 256, 1.5);
    // Pale plinth & floor stringcourses
    x.fillStyle = '#ffffff';
    x.fillRect(0, 232, 256, 24);
    x.fillStyle = 'rgba(0,0,0,0.22)';
    x.fillRect(0, 231, 256, 2);
    for (const fy of [78, 154]) {
      x.fillStyle = '#ffffff';
      x.fillRect(0, fy, 256, 5);
      x.fillStyle = 'rgba(0,0,0,0.18)';
      x.fillRect(0, fy + 5, 256, 2);
    }
    // 3 storeys x 4 columns of tall Dutch/Nordic windows (or warehouse shutters)
    const cols = [26, 86, 146, 206];
    const rows = [16, 94, 170];
    for (let r = 0; r < rows.length; r++) {
      for (let col = 0; col < cols.length; col++) {
        const wx = cols[col], wy = rows[r];
        const isDoor = r === 2 && col === 1;
        const isLoad = isWarehouse && col === 2;
        if (isDoor) {
          x.fillStyle = '#ffffff';
          x.fillRect(wx - 4, wy - 4, 34, 66);
          x.fillStyle = '#3a2d24';
          x.fillRect(wx, wy, 26, 62);
          continue;
        }
        if (isLoad) {
          x.fillStyle = '#473629';
          x.fillRect(wx - 3, wy, 32, 50);
          x.strokeStyle = '#221a14';
          x.lineWidth = 2;
          x.strokeRect(wx - 2, wy + 1, 30, 48);
          x.beginPath(); x.moveTo(wx + 13, wy); x.lineTo(wx + 13, wy + 50); x.stroke();
          continue;
        }
        x.fillStyle = '#ffffff';
        x.fillRect(wx - 3, wy - 4, 30, 4);
        x.fillRect(wx - 3, wy + 44, 30, 5);
        x.fillStyle = '#232c36';
        x.fillRect(wx, wy, 24, 44);
        x.strokeStyle = '#d8d5cc';
        x.lineWidth = 1.6;
        x.beginPath();
        x.moveTo(wx + 12, wy); x.lineTo(wx + 12, wy + 44);
        x.moveTo(wx, wy + 22); x.lineTo(wx + 24, wy + 22);
        x.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 2;
    hansaBaseTex[k] = tex;
    return tex;
  }

  const hansaFacadeMats = new Map();
  function hansaFacadeMat(toneKey, isWarehouse = false) {
    const key = `${toneKey}:${isWarehouse ? 1 : 0}`;
    let m = hansaFacadeMats.get(key);
    if (m) return m;
    const hex = HANSA_TONES[toneKey] ?? HANSA_TONES.brick;
    m = new THREE.MeshStandardMaterial({
      color: hex,
      map: getHansaFacadeTex(isWarehouse),
      roughness: 0.92,
      metalness: 0.0,
    });
    hansaFacadeMats.set(key, m);
    return m;
  }

  // Stepped gables packed into just 2 merged meshes (wall steps + sandstone caps)
  function addSteppedGablesLocal(g, w, d, h, roofH, wallM, trimM) {
    const steps = 4;
    const thick = 0.28;
    const wallBoxes = [];
    const capBoxes = [];
    for (const sx of [-1, 1]) {
      const gx = sx * (w / 2 - thick * 0.35);
      for (let i = 0; i < steps; i++) {
        const f0 = i / steps;
        const sw = (d + 0.3) * (1 - f0 * 0.82);
        const sh = (roofH / steps) + 0.38;
        const sy = h + f0 * roofH + sh * 0.44;
        wallBoxes.push({ w: thick, h: sh, d: sw, x: gx, y: sy, z: 0 });
        capBoxes.push({ w: thick + 0.08, h: 0.1, d: sw + 0.08, x: gx, y: sy + sh / 2 + 0.04, z: 0 });
      }
      capBoxes.push({ w: thick + 0.1, h: 0.32, d: 0.55, x: gx, y: h + roofH + 0.32, z: 0 });
    }
    addMergedBoxes(g, wallBoxes, wallM, { cast: true, userData: { cutawayRoof: true } });
    addMergedBoxes(g, capBoxes, trimM, { cast: false, userData: { cutawayRoof: true } });
  }

  function buildHansaHouse(o, g, opts = {}) {
    const w = o.w, d = o.d, h = o.h, roofH = o.roofH;
    const ry = o.ry || 0;
    const toneKey = HANSA_TONES[o.tone] ? o.tone : 'brick';
    const wallM = std({ color: HANSA_TONES[toneKey], roughness: 0.92 });
    const facadeM = hansaFacadeMat(toneKey, !!opts.warehouse);
    const rMat = opts.copperRoof ? copperMat
      : (toneKey === 'ochre' || toneKey === 'cream' || toneKey === 'sage') ? terracottaRoofMat
        : dutchSlateRoofMat;

    if (o.hollow) {
      buildHollowShell(g, o, wallM, h, 'brick');
    } else {
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), facadeM);
      body.position.y = h / 2;
      body.castShadow = true; body.receiveShadow = true;
      g.add(body);
    }
    addRoofLocal(g, w, d, roofH, h, wallM, rMat);
    if (opts.steppedGables !== false) addSteppedGablesLocal(g, w, d, h, roofH, wallM, sandstoneMat);
    if (opts.warehouse) {
      // Projecting Hanseatic timber hoist beams merged cleanly
      const beams = [], grips = [];
      for (const sx of [-1, 1]) {
        beams.push({ w: 1.75, h: 0.18, d: 0.18, x: sx * (w / 2 + 0.8), y: h + roofH * 0.72, z: 0 });
        grips.push({ w: 0.24, h: 0.24, d: 0.24, x: sx * (w / 2 + 1.6), y: h + roofH * 0.72, z: 0 });
        grips.push({ w: 0.06, h: 1.5, d: 0.06, x: sx * (w / 2 + 1.55), y: h + roofH * 0.72 - 0.8, z: 0 });
      }
      addMergedBoxes(g, beams, darkWoodMat, { cast: false, userData: { cutawayRoof: true } });
      addMergedBoxes(g, grips, climbGuideMat, { cast: false, userData: { cutawayRoof: true } });
    }
    if (opts.cupola) {
      const baseTop = h + roofH;
      addCyl(g, 1.35, 1.45, 1.6, sandstoneMat, 0, baseTop + 0.7, 0, 8).userData.cutawayRoof = true;
      addCyl(g, 0.95, 1.05, 1.4, darkGlassMat, 0, baseTop + 1.9, 0, 8).userData.cutawayRoof = true;
      addCone(g, 1.45, 2.2, copperMat, 0, baseTop + 3.55, 0, 8).userData.cutawayRoof = true;
      addCyl(g, 0.05, 0.09, 1.8, goldMat, 0, baseTop + 5.2, 0, 6).userData.cutawayRoof = true;
    }
    if (opts.onionDome) {
      const baseTop = h + roofH;
      addCyl(g, 1.15, 1.25, 1.8, wallM, 0, baseTop + 0.8, 0, 10).userData.cutawayRoof = true;
      const bulb = addSphere(g, 1.45, copperMat, 0, baseTop + 2.45, 0, 10);
      bulb.scale.set(1, 0.92, 1);
      bulb.userData.cutawayRoof = true;
      addCone(g, 1.15, 1.7, copperDarkMat, 0, baseTop + 3.65, 0, 10).userData.cutawayRoof = true;
      addCyl(g, 0.05, 0.07, 1.35, goldMat, 0, baseTop + 4.9, 0, 6).userData.cutawayRoof = true;
      addMergedBoxes(g, [
        { w: 0.62, h: 0.09, d: 0.09, x: 0, y: baseTop + 5.05, z: 0 },
        { w: 0.42, h: 0.08, d: 0.08, x: 0, y: baseTop + 4.65, z: 0, rz: 0.35 },
      ], goldMat, { cast: false, userData: { cutawayRoof: true } });
    }
    addClimbGuidesLocal(g, w, d, h);
    if (!o.hollow) ctx.addCollider(o.x, o.z, w, d, h, 0, ry);
    ctx.buildingProfiles.push({
      x: o.x, z: o.z, w, d,
      roofW: w + ROOF_OVERHANG * 2, roofD: d + ROOF_OVERHANG * 2,
      wallH: g.position.y + h, roofH, ry, hollow: !!o.hollow,
    });
    ctx.minimapRects.push({ x: o.x, z: o.z, w, d, ry, color: opts.copperRoof ? '#4e8070' : (HANSA_MINIMAP[toneKey] || '#a05544') });
  }

  function buildQuayWall(o, g) {
    const len = o.len ?? 12, h = o.h ?? 1.2, thick = o.thick ?? 1.4;
    const ry = wallAngle(o);
    g.rotation.y = ry;
    const stoneM = styleWall('stone2');
    const subDepth = 2.6;
    const totH = h + subDepth;
    addBox(g, len, totH, thick, stoneM, 0, h - totH / 2, 0);
    addBox(g, len, 0.2, thick + 0.16, stoneDarkMat, 0, h + 0.06, 0, { cast: false });
    if (o.bollards !== false) {
      const nB = Math.max(2, Math.floor(len / 6.5) + 1);
      const bSpecs = [];
      for (let i = 0; i < nB; i++) {
        const bx = -len / 2 + 1.0 + (len - 2.0) * (nB === 1 ? 0.5 : i / (nB - 1));
        bSpecs.push({ w: 0.34, h: 0.55, d: 0.34, x: bx, y: h + 0.32, z: 0 });
      }
      addMergedBoxes(g, bSpecs, ironMat, { cast: false });
    }
    const c = ctx.addCollider(o.x, o.z, len, thick, h + 0.16, -subDepth, ry);
    c.navFloor = h <= 0.55;
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: thick, ry, color: '#7a7770' });
  }

  // ============================================================ MEDIEVAL CATALOG BUILDERS
  // Solid-colour geometry pass: recognisable silhouettes + matching collision
  // primitives. No new textures are introduced here.

  function addWheel(g, r, x, y, z, mat, thick = 0.12) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(r, r, thick, 12), mat);
    w.rotation.x = Math.PI / 2; w.position.set(x, y, z);
    w.castShadow = true; w.receiveShadow = true; g.add(w);
    addCyl(g, r * 0.24, r * 0.24, thick + 0.06, ironMat, x, y, z, 8).rotation.x = Math.PI / 2;
    return w;
  }

  function buildWindmill(o, g) {
    const r = o.r ?? 2.2, h = o.h ?? 6.4;
    const wallM = styleWall('castle');
    addCyl(g, r * 0.84, r, h, wallM, 0, h / 2, 0, 16);
    addBox(g, r * 1.3, 0.55, 0.55, grimeMat('castle'), 0, 0.28, r * 0.86, { cast: false });
    addCyl(g, r * 0.9, r * 0.98, 0.18, stoneDarkMat, 0, h + 0.09, 0, 16);
    addBox(g, 0.72, 1.45, 0.08, darkWoodMat, 0, 0.95, r * 0.93, { cast: false });
    for (let y = 0.6, i = 0; y < h - 0.4; y += 0.62, i++) {
      addBox(g, 0.22, 0.13, 0.1, climbGuideMat, i % 2 ? 0.15 : -0.15, y, r * 0.9 + 0.05, { cast: false });
    }
    // Four sail spars + solid-colour canvas panels on the front (+Z).
    const hubY = h * 0.68, hubZ = r + 0.22, len = r * 1.5;
    const hub = addCyl(g, 0.2, 0.2, 0.45, darkWoodMat, 0, hubY, hubZ, 8);
    hub.rotation.x = Math.PI / 2;
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      const px = Math.cos(a), py = Math.sin(a);
      addBeam(g, 0, hubY, hubZ, px * len, hubY + py * len, hubZ, 0.11, poleWoodMat);
      addBox(g, len * 0.62, 0.07, 0.72, canvasMat, px * len * 0.58, hubY + py * len * 0.58, hubZ + 0.16, { rz: a });
    }
    ctx.addCircle(o.x, o.z, r, h + 0.18);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: r * 2, d: r * 2, color: '#9a958c' });
  }

  const houseBuilder = (style) => (o, g) => buildHouse(style, o, g);
  const chimneyHouseBuilder = (style) => (o, g) => { buildHouse(style, o, g); addRoofChimney(g, o); };
  const churchBuilder = (style, cross = true) => (o, g) => {
    buildHouse(style, o, g);
    if (cross) addRoofCross(g, o, 0, 0);
  };
  const towerBuilder = (style) => (o, g) => buildTower(o, g, style);

  // ---------- fortifications ----------
  function buildPalisadeWall(o, g) {
    const len = o.len ?? 10, h = o.h ?? 2.2, thick = 0.58;
    const ry = wallAngle(o);
    g.rotation.y = ry;
    const n = Math.max(2, Math.floor(len / 0.72));
    const step = len / n;
    for (let i = 0; i < n; i++) {
      const x = -len / 2 + step * (i + 0.5);
      const lh = h * (0.9 + rand() * 0.15);
      addCyl(g, 0.13, 0.17, lh, poleWoodMat, x, lh / 2, 0, 6);
      addCone(g, 0.17, 0.32, poleWoodMat, x, lh + 0.15, 0, 6);
    }
    addBox(g, len, 0.12, 0.12, darkWoodMat, 0, h * 0.32, thick * 0.45);
    addBox(g, len, 0.12, 0.12, darkWoodMat, 0, h * 0.32, -thick * 0.45);
    addBox(g, len * 0.94, 0.08, 0.12, climbGuideMat, 0, h + 0.04, 0, { cast: false });
    ctx.addCollider(o.x, o.z, len, thick, h + 0.05, 0, ry);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: thick, ry, color: '#80694b' });
  }

  function buildPalisadeGate(o, g) {
    const ry = o.ry || 0;
    g.rotation.y = ry;
    for (const sx of [-1.8, 1.8]) {
      addCyl(g, 0.24, 0.3, 3.4, poleWoodMat, sx, 1.7, 0, 8);
      addCone(g, 0.26, 0.45, poleWoodMat, sx, 3.63, 0, 8);
      for (let y = 0.8; y < 2.4; y += 0.55) addBox(g, 0.18, 0.12, 0.18, climbGuideMat, sx, y, 0, { cast: false });
      addLocalObbCollider(o, sx, 0, 0.62, 0.62, 3.45, 0);
    }
    addBox(g, 4.6, 0.36, 0.48, darkWoodMat, 0, 2.95, 0);
    addBox(g, 4.82, 0.1, 0.12, poleWoodMat, 0, 3.22, 0, { cast: false });
    addBox(g, 3.6, 0.48, 0.12, woodPropMat, 0, 3.25, 0.04);
    addBox(g, 4.4, 0.08, 0.14, climbGuideMat, 0, 3.53, 0, { cast: false });
    addLocalObbCollider(o, 0, 0, 4.6, 0.5, 3.3, 2.76);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 4.6, d: 0.6, ry, color: '#80694b' });
  }

  function buildGatehouse(o, g) {
    const ry = o.ry || 0;
    g.rotation.y = ry;
    const H = o.h ?? 6.4;
    const towerX = 2.4, towerW = 1.8, towerD = 2.6;
    const gapW = towerX * 2 - towerW;
    const stoneM = styleWall('castle');
    for (const sx of [-towerX, towerX]) {
      addBox(g, towerW, H, towerD, stoneM, sx, H / 2, 0);
      addBox(g, towerW + 0.12, 0.18, towerD + 0.12, stoneDarkMat, sx, H + 0.09, 0);
      addBox(g, towerW * 0.9, 0.5, towerD + 0.05, grimeMat('castle'), sx, 0.25, 0, { cast: false });
      addBox(g, 0.25, 1.2, 0.1, darkGlassMat, sx, H * 0.55, towerD / 2 + 0.03, { cast: false });
      for (let y = 0.7; y < H - 0.4; y += 0.65) {
        addBox(g, 0.2, 0.13, 0.1, climbGuideMat, sx + (y % 1.3 < 0.65 ? 0.14 : -0.14), y, towerD / 2 + 0.06, { cast: false });
      }
      addLocalObbCollider(o, sx, 0, towerW, towerD, H + 0.2, 0);
    }
    // central arch overhead: walk under (clearance 3.15 m), walk across top
    const overH = H - 3.15;
    addBox(g, gapW, overH, 1.9, stoneM, 0, 3.15 + overH / 2, 0);
    addBox(g, gapW + 0.05, 0.14, 2.02, stoneDarkMat, 0, H + 0.07, 0, { cast: false });
    addBox(g, gapW * 0.92, 0.09, 0.15, climbGuideMat, 0, H + 0.17, 0.8, { cast: false });
    // raised portcullis teeth hint
    for (let x = -gapW / 2 + 0.35; x <= gapW / 2 - 0.35; x += 0.5) {
      addBox(g, 0.06, 0.45, 0.08, ironMat, x, 3.05, 0.86, { cast: false });
    }
    addLocalObbCollider(o, 0, 0, gapW, 1.9, H + 0.14, 3.15);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: towerX * 2 + towerW, d: towerD, ry, color: '#74726b' });
  }

  function buildRoundTower(o, g) {
    const r = o.r ?? 2.1, h = o.h ?? 6.5;
    const wallM = styleWall('castle');
    addCyl(g, r * 0.92, r, h, wallM, 0, h / 2, 0, 16);
    addCyl(g, r * 1.01, r * 1.04, 0.55, grimeMat('castle'), 0, 0.27, 0, 16);
    addCyl(g, r * 1.0, r * 1.03, 0.16, stoneDarkMat, 0, h + 0.08, 0, 16);
    for (let y = 0.8, i = 0; y < h - 0.4; y += 0.62, i++) {
      addBox(g, 0.22, 0.13, 0.14, climbGuideMat, (i % 2 ? 0.18 : -0.18), y, r * 0.97, { cast: false });
    }
    addBox(g, 0.36, 1.0, 0.08, darkGlassMat, 0, h * 0.58, r * 0.93, { cast: false });
    ctx.addCircle(o.x, o.z, r, h + 0.16);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: r * 2, d: r * 2, color: '#7d7b75' });
  }

  function buildWatchtower(o, g) {
    snapQuarter(o, g);
    const h = o.h ?? 4.6, w = 2.4;
    for (const sx of [-0.9, 0.9]) for (const sz of [-0.9, 0.9]) {
      addBeam(g, sx, 0, sz, sx * 0.78, h - 0.15, sz * 0.78, 0.2, poleWoodMat);
    }
    addBeam(g, -0.86, 1.0, -0.86, 0.86, 2.4, -0.86, 0.12, darkWoodMat);
    addBeam(g, 0.86, 1.0, 0.86, -0.86, 2.4, 0.86, 0.12, darkWoodMat);
    addBox(g, w, 0.16, w, woodPropMat, 0, h - 0.08, 0);
    addBox(g, w, 0.45, 0.12, darkWoodMat, 0, h + 0.22, w / 2 - 0.08);
    addBox(g, w, 0.45, 0.12, darkWoodMat, 0, h + 0.22, -w / 2 + 0.08);
    addBox(g, 0.12, 0.45, w, darkWoodMat, w / 2 - 0.08, h + 0.22, 0);
    addBox(g, 0.12, 0.45, w, darkWoodMat, -w / 2 + 0.08, h + 0.22, 0);
    for (let y = 0.55, i = 0; y < h - 0.3; y += 0.5, i++) {
      addBox(g, 0.55, 0.12, 0.14, climbGuideMat, 0, y, w / 2 + 0.06, { cast: false, rz: i % 2 ? 0.12 : -0.12 });
    }
    addBox(g, w * 0.9, 0.08, 0.12, climbGuideMat, 0, h + 0.45, 0, { cast: false });
    addQuarterCollider(o, 0, 0, w, w, h + 0.16);
    ctx.minimapRects.push({ x: o.x, z: o.z, w, d: w, color: '#927a59' });
  }

  function buildDrawbridge(o, g) {
    const ry = o.ry || 0;
    g.rotation.y = ry;
    const len = o.len ?? 4.2, width = o.width ?? 2.6;
    for (let i = 0; i < 7; i++) {
      const z = -len / 2 + (i + 0.5) * (len / 7);
      addBox(g, width, 0.16, len / 7 - 0.04, i % 2 ? woodPropMat : brownWoodMat, 0, 0.14, z);
    }
    for (const sx of [-width / 2 + 0.12, width / 2 - 0.12]) {
      addBox(g, 0.18, 0.16, len, darkWoodMat, sx, 0.24, 0, { cast: false });
      addCyl(g, 0.09, 0.12, 1.8, poleWoodMat, sx, 0.9, -len / 2 + 0.25, 7);
      addBeam(g, sx, 1.65, -len / 2 + 0.25, sx * 0.95, 0.35, len / 2 - 0.1, 0.07, ironMat);
    }
    const c = addLocalObbCollider(o, 0, 0, width, len, 0.24, 0);
    c.navFloor = true;
    c.bridgeDeck = true;
    ctx.minimapRects.push({ x: o.x, z: o.z, w: width, d: len, ry, color: '#7b6244' });
  }

  // Timber harbor pier or river canal bridge deck with pilings descending into
  // the water/riverbed and walkable deck collision. Local X runs along `len`.
  function buildPier(o, g) {
    const ry = o.ry || 0;
    g.rotation.y = ry;
    const len = o.len ?? 8.0, width = o.width ?? 2.8, deckY = o.h ?? 0.22;
    const deck = addBox(g, len, 0.22, width, woodPropMat, 0, deckY - 0.11, 0);
    ctx.addGroundPick(deck);
    const darkParts = [];
    const pileParts = [];
    for (const sz of [-width / 2 + 0.12, width / 2 - 0.12]) {
      darkParts.push({ w: len, h: 0.12, d: 0.14, x: 0, y: deckY + 0.06, z: sz });
    }
    const nPairs = Math.max(2, Math.min(10, Math.round(len / 4.2) + 1));
    const pileH = 3.2;
    for (let i = 0; i < nPairs; i++) {
      const px = -len / 2 + 0.4 + (len - 0.8) * (nPairs === 1 ? 0.5 : i / (nPairs - 1));
      for (const sz of [-width / 2 + 0.16, width / 2 - 0.16]) {
        const isEnd = i === 0 || i === nPairs - 1;
        const postTop = deckY + (o.rails ? 0.78 : (isEnd ? 0.58 : 0.26));
        const hTot = postTop + pileH;
        pileParts.push({ w: 0.24, h: hTot, d: 0.24, x: px, y: postTop - hTot / 2, z: sz });
      }
      darkParts.push({ w: 0.2, h: 0.18, d: width - 0.1, x: px, y: deckY - 0.28, z: 0 });
    }
    if (o.rails) {
      for (const sz of [-width / 2 + 0.16, width / 2 - 0.16]) {
        darkParts.push({ w: len - 0.4, h: 0.09, d: 0.09, x: 0, y: deckY + 0.72, z: sz });
        darkParts.push({ w: len - 0.4, h: 0.07, d: 0.07, x: 0, y: deckY + 0.38, z: sz });
      }
    }
    addMergedBoxes(g, darkParts, darkWoodMat, { cast: false });
    addMergedBoxes(g, pileParts, poleWoodMat, { cast: true });
    const c = ctx.addCollider(o.x, o.z, len, width, deckY, deckY - 0.28, ry);
    c.navFloor = true;
    c.bridgeDeck = true;
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: width, ry, color: '#9c7b53' });
  }

  const foliageDarkMat = std({ color: 0x3b5932, roughness: 0.96 });
  const foliageMidMat = std({ color: 0x4b6e3b, roughness: 0.96 });
  const foliageLightMat = std({ color: 0x5d8244, roughness: 0.96 });
  const pineDarkMat = std({ color: 0x2c4730, roughness: 0.96 });
  const pineMidMat = std({ color: 0x385a3a, roughness: 0.96 });

  function buildTree(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    const trunkH = 2.6;
    addCyl(g, 0.22, 0.34, trunkH, poleWoodMat, 0, trunkH / 2, 0, 7);
    addSphere(g, 1.55, foliageMidMat, 0, 3.65, 0, 8);
    addSphere(g, 1.18, foliageDarkMat, -0.78, 3.2, 0.52, 7);
    addSphere(g, 1.15, foliageLightMat, 0.75, 3.45, -0.45, 7);
    addSphere(g, 1.05, foliageLightMat, 0.15, 4.55, 0.2, 7);
    ctx.addCircle(o.x, o.z, 0.38 * s, 2.2 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.2 * s, d: 2.2 * s, color: '#476b39' });
  }

  function buildPine(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    addCyl(g, 0.16, 0.26, 2.2, poleWoodMat, 0, 1.1, 0, 7);
    addCone(g, 1.55, 2.4, pineDarkMat, 0, 2.8, 0, 7);
    addCone(g, 1.25, 2.2, pineMidMat, 0, 4.1, 0, 7);
    addCone(g, 0.85, 1.8, foliageMidMat, 0, 5.25, 0, 7);
    ctx.addCircle(o.x, o.z, 0.32 * s, 2.0 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 1.8 * s, d: 1.8 * s, color: '#355739' });
  }

  function buildBarricade(o, g) {
    snapQuarter(o, g);
    const len = o.len ?? 3.2;
    for (const sx of [-len / 2 + 0.25, 0, len / 2 - 0.25]) {
      addBeam(g, sx - 0.18, 0.1, -0.45, sx + 0.18, 1.05, 0.45, 0.12, poleWoodMat);
      addBeam(g, sx + 0.18, 0.1, -0.45, sx - 0.18, 1.05, 0.45, 0.12, poleWoodMat);
    }
    addCyl(g, 0.15, 0.15, len, poleWoodMat, 0, 0.55, 0, 8).rotation.z = Math.PI / 2;
    for (let x = -len / 2 + 0.2; x <= len / 2 - 0.15; x += 0.55) {
      addCone(g, 0.11, 0.45, ironMat, x, 0.82, 0, 5).rotation.x = Math.PI / 2;
    }
    addQuarterCollider(o, 0, 0, len, 1.05, 1.12);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: 1.0, color: '#7c6244' });
  }

  function buildRuinedWall(o, g) {
    const len = o.len ?? 6, h = o.h ?? 2.2, thick = 0.72;
    const ry = wallAngle(o);
    g.rotation.y = ry;
    const stoneM = styleWall('stone');
    const segs = Math.max(2, Math.round(len / 1.7));
    let maxH = 0;
    for (let i = 0; i < segs; i++) {
      const sw = len / segs - 0.08;
      const x = -len / 2 + (i + 0.5) * (len / segs);
      const sh = h * (0.38 + rand() * 0.6);
      if (i % 3 === 1) continue;
      maxH = Math.max(maxH, sh);
      addBox(g, sw, sh, thick, stoneM, x, sh / 2, 0);
      addBox(g, sw * 0.8, 0.15, thick + 0.08, stoneDarkMat, x, sh + 0.07, 0, { cast: false });
    }
    maxH = Math.max(maxH, 0.8);
    ctx.addCollider(o.x, o.z, len * 0.72, thick, maxH, 0, ry);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: len, d: thick, ry, color: '#736f68' });
  }

  // Deterministic lightweight hash for procedural variation along path nodes so
  // editing one vertex never reshuffles the rest of a ruined wall or palisade.
  function pathHash(a, b, i) {
    let n = Math.imul(Math.round(a * 17) ^ Math.imul(Math.round(b * 31), 0x45d9f3b) ^ (i * 2654435761), 0x27d4eb2d);
    n = (n ^ (n >>> 15)) >>> 0;
    return (n % 10000) / 10000;
  }

  // ---------- linear wall path (modular repeating bays + smart corner/end nodes) ----------
  function nodeInsetFor(info, styleKey, thick, cornerPosts) {
    if (!info) return 0;
    const k = info.kind;
    if (k === 'flush') return 0;
    if (!cornerPosts && info.override === 'auto') return 0;
    if (k === 'tower') return Math.max(0.75, thick * 0.95);
    if (styleKey === 'fence' || styleKey === 'barricade') {
      if (k === 'end') return 0.08;
      if (k === 'outer' || k === 'inner') return 0.1;
      return 0;
    }
    if (k === 'outer') return thick * 0.42;
    if (k === 'inner') return thick * 0.34;
    if (k === 'end') return styleKey === 'ruined' ? thick * 0.2 : thick * 0.36;
    if (k === 'buttress') return thick * 0.32;
    return 0; // straight seams stay continuous with pilaster overlay
  }

  function buildWallPathNode(vg, vx, vz, vy, info, styleKey, h, thick, stoneM, postSkirt, vi) {
    const kind = info.kind;
    if (kind === 'flush') return;
    vg.rotation.y = info.ry;

    // 1) Special override: climbable mini corner turret / watch-redoubt
    if (kind === 'tower') {
      if (styleKey === 'palisade' || styleKey === 'fence' || styleKey === 'barricade') {
        const tw = Math.max(1.85, thick + 1.2);
        const th = Math.max(h + 1.4, 3.4);
        const legH = th + postSkirt;
        for (const sx of [-tw * 0.42, tw * 0.42]) for (const sz of [-tw * 0.42, tw * 0.42]) {
          addCyl(vg, 0.14, 0.17, legH, poleWoodMat, sx, th - legH / 2, sz, 7);
          addCone(vg, 0.16, 0.28, poleWoodMat, sx, th + 0.14, sz, 7);
        }
        addBox(vg, tw, 0.16, tw, woodPropMat, 0, th - 0.55, 0);
        const rails = [
          { w: tw, h: 0.48, d: 0.12, x: 0, y: th - 0.24, z: tw / 2 - 0.06 },
          { w: tw, h: 0.48, d: 0.12, x: 0, y: th - 0.24, z: -tw / 2 + 0.06 },
          { w: 0.12, h: 0.48, d: tw, x: tw / 2 - 0.06, y: th - 0.24, z: 0 },
          { w: 0.12, h: 0.48, d: tw, x: -tw / 2 + 0.06, y: th - 0.24, z: 0 },
        ];
        addMergedBoxes(vg, rails, darkWoodMat, { cast: false });
        // Climb rungs on inner (-Z) face
        const rungs = [];
        for (let y = 0.65; y < th - 0.55; y += 0.52) {
          rungs.push({ w: 0.56, h: 0.11, d: 0.12, x: 0, y, z: -(tw / 2 + 0.04) });
        }
        rungs.push({ w: tw * 0.85, h: 0.08, d: 0.14, x: 0, y: th + 0.04, z: 0 });
        addMergedBoxes(vg, rungs, climbGuideMat, { cast: false });
        ctx.addCollider(vx, vz, tw, tw, vy + th - 0.45, vy - postSkirt, info.ry);
        return;
      }
      const r = Math.max(1.15, thick * 1.05 + 0.35);
      const th = styleKey === 'quay' ? h + 1.8 : h + 1.45;
      const subD = styleKey === 'quay' ? Math.max(2.8, postSkirt) : postSkirt;
      const bodyH = th + subD;
      addCyl(vg, r * 0.94, r * 1.04, bodyH, stoneM, 0, th - bodyH / 2, 0, 12);
      addCyl(vg, r * 1.06, r * 1.08, 0.48, stoneDarkMat, 0, 0.24, 0, 12); // plinth ring
      addCyl(vg, r * 1.06, r * 1.04, 0.22, stoneDarkMat, 0, th + 0.11, 0, 12); // parapet cornice
      // Crenellated mini turret crown (6 merlons around rim)
      const crown = [];
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        crown.push({ w: 0.56, h: 0.52, d: 0.3, x: Math.cos(a) * (r * 0.88), y: th + 0.46, z: Math.sin(a) * (r * 0.88), ry: -a + Math.PI / 2 });
      }
      addMergedBoxes(vg, crown, stoneM, { cast: true });
      const rungs = [];
      for (let y = 0.75, k = 0; y < th - 0.25; y += 0.6, k++) {
        rungs.push({ w: 0.24, h: 0.12, d: 0.12, x: k % 2 ? 0.14 : -0.14, y, z: -(r * 0.97) });
      }
      addMergedBoxes(vg, rungs, climbGuideMat, { cast: false });
      ctx.addCircle(vx, vz, r * 1.02, vy + th + 0.22);
      return;
    }

    // 2) Straight seam (collinear vertex): subtle inline pilaster / splice only
    if (kind === 'straight') {
      if (styleKey === 'stone' || styleKey === 'battlement') {
        const pw = 0.42, pd = thick + 0.2;
        const bh = h + postSkirt;
        addBox(vg, pw, bh, pd, stoneDarkMat, 0, h - bh / 2, 0, { cast: false });
        addBox(vg, pw + 0.08, 0.24, pd + 0.1, stoneDarkMat, 0, h + 0.12, 0, { cast: false });
      } else if (styleKey === 'palisade') {
        const bh = h * 1.05 + postSkirt;
        addCyl(vg, 0.19, 0.22, bh, poleWoodMat, 0, h * 1.05 - bh / 2, 0, 7);
        addCone(vg, 0.21, 0.34, poleWoodMat, 0, h * 1.05 + 0.16, 0, 7);
      } else if (styleKey === 'fence') {
        const bh = h + 0.06 + postSkirt;
        addBox(vg, 0.14, bh, 0.14, darkWoodMat, 0, h + 0.06 - bh / 2, 0, { cast: false });
      }
      return;
    }

    // 3) Open endpoint cap (stepped gate-pier / ruined taper / pierhead / braced end-post)
    if (kind === 'end') {
      // Local +X points AWAY from the wall run (outward tip), local +Z is right-hand face
      if (styleKey === 'stone') {
        const pw = thick + 0.32;
        const ph = h + 0.34;
        const bh = ph + postSkirt;
        const parts = [
          { w: pw, h: bh, d: pw, x: 0, y: ph - bh / 2, z: 0 },
          { w: pw + 0.22, h: 0.45 + postSkirt, d: pw + 0.22, x: 0.05, y: 0.45 - (0.45 + postSkirt) / 2, z: 0 },
        ];
        addMergedBoxes(vg, parts, stoneM, { cast: true });
        const caps = [
          { w: pw + 0.24, h: 0.22, d: pw + 0.24, x: 0, y: ph + 0.11, z: 0 },
          { w: pw * 0.56, h: 0.26, d: pw * 0.56, x: 0, y: ph + 0.34, z: 0 }, // pyramidal finial cap
        ];
        addMergedBoxes(vg, caps, stoneDarkMat, { cast: false });
        addBox(vg, pw * 0.72, 0.07, pw * 0.72, climbGuideMat, 0, ph + 0.24, 0, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + ph + 0.22, vy - postSkirt, info.ry);
      } else if (styleKey === 'battlement') {
        const pw = thick + 0.42;
        const ph = h + 0.96;
        const bh = ph + postSkirt;
        addBox(vg, pw, bh, pw, stoneM, 0, ph - bh / 2, 0);
        addBox(vg, pw + 0.26, 0.55 + postSkirt, pw + 0.26, stoneDarkMat, 0.06, 0.55 - (0.55 + postSkirt) / 2, 0, { cast: false });
        addBox(vg, pw + 0.28, 0.22, pw + 0.28, stoneDarkMat, 0, ph + 0.11, 0, { cast: false });
        // Flanking outer merlon wrap on the end pier
        addBox(vg, pw * 0.9, 0.48, 0.34, stoneM, 0.08, ph + 0.44, pw * 0.34);
        ctx.addCollider(vx, vz, pw, pw, vy + ph + 0.22, vy - postSkirt, info.ry);
      } else if (styleKey === 'palisade') {
        const ph = h * 1.18;
        const bh = ph + postSkirt;
        addCyl(vg, 0.24, 0.28, bh, poleWoodMat, 0, ph - bh / 2, 0, 8);
        addCone(vg, 0.26, 0.42, poleWoodMat, 0, ph + 0.2, 0, 8);
        addCyl(vg, 0.29, 0.29, 0.12, ironMat, 0, h * 0.78, 0, 8); // iron binding collar
        // Angled timber back-brace strut on inner (-X) side
        addBeam(vg, -0.1, h * 0.65, -0.1, -0.85, 0.05, -0.65, 0.13, darkWoodMat);
        ctx.addCircle(vx, vz, 0.32, vy + ph + 0.15);
      } else if (styleKey === 'ruined') {
        // Tapered crumbled ruin tail: 3 stepped falling stone blocks + loose rubble
        const tail = [];
        const tailCaps = [];
        for (let k = 0; k < 3; k++) {
          const sh = h * (0.68 - k * 0.22);
          const sw = 0.78 - k * 0.12;
          const x = k * 0.66;
          const bh = sh + postSkirt;
          tail.push({ w: sw, h: bh, d: thick * (1 - k * 0.12), x, y: sh - bh / 2, z: (k % 2 ? 0.06 : -0.05) });
          tailCaps.push({ w: sw * 0.85, h: 0.12, d: thick * 0.9, x, y: sh + 0.05, z: (k % 2 ? 0.06 : -0.05) });
        }
        // Fallen rubble stones ahead of the tail
        tail.push({ w: 0.42, h: 0.26, d: 0.36, x: 2.05, y: 0.13, z: 0.28, ry: 0.5 });
        tail.push({ w: 0.34, h: 0.2, d: 0.32, x: 1.72, y: 0.1, z: -0.34, ry: -0.4 });
        addMergedBoxes(vg, tail, stoneM, { cast: true });
        addMergedBoxes(vg, tailCaps, stoneDarkMat, { cast: false });
        ctx.addCollider(vx, vz, thick + 0.3, thick, vy + h * 0.65, vy - postSkirt, info.ry);
      } else if (styleKey === 'quay') {
        const r = thick * 0.56;
        const subD = Math.max(2.8, postSkirt);
        const bh = h + subD;
        addCyl(vg, r, r * 1.04, bh, stoneM, 0, h - bh / 2, 0, 12);
        addCyl(vg, r + 0.08, r + 0.08, 0.2, stoneDarkMat, 0, h + 0.06, 0, 12);
        addCyl(vg, 0.18, 0.21, 0.55, ironMat, 0.12, h + 0.32, 0, 8);
        ctx.addCircle(vx, vz, r, vy + h + 0.16);
      } else if (styleKey === 'fence') {
        const bh = h + 0.16 + postSkirt;
        addBox(vg, 0.18, bh, 0.18, darkWoodMat, 0, h + 0.16 - bh / 2, 0, { cast: false });
        addBeam(vg, -0.06, h * 0.72, 0, -0.68, 0.05, 0, 0.07, poleWoodMat);
      } else if (styleKey === 'barricade') {
        addCone(vg, 0.11, 0.55, ironMat, 0.22, h * 0.65, 0.15, 5).rotation.z = -Math.PI / 3;
        addCone(vg, 0.11, 0.55, ironMat, 0.22, h * 0.45, -0.15, 5).rotation.z = -Math.PI / 2.6;
      }
      return;
    }

    // 4) Outer convex corner (bastion quoin / wrap-around battlement / bullnose quay)
    if (kind === 'outer' || kind === 'buttress') {
      const isButtress = kind === 'buttress';
      if (styleKey === 'stone') {
        const pw = thick + (isButtress ? 0.34 : 0.46);
        const ph = h + (isButtress ? 0.18 : 0.26);
        const bh = ph + postSkirt;
        const parts = [
          { w: pw, h: bh, d: pw, x: 0, y: ph - bh / 2, z: 0 },
          // Stepped outer quoin plinth projecting along +Z (outward bisector)
          { w: pw + 0.22, h: 0.55 + postSkirt, d: pw + 0.28, x: 0, y: 0.55 - (0.55 + postSkirt) / 2, z: 0.08 },
        ];
        addMergedBoxes(vg, parts, stoneM, { cast: true });
        addBox(vg, pw + 0.22, 0.24, pw + 0.22, stoneDarkMat, 0, ph + 0.12, 0, { cast: false });
        addBox(vg, pw * 0.75, 0.08, pw * 0.75, climbGuideMat, 0, ph + 0.26, 0, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + ph + 0.24, vy - postSkirt, info.ry);
      } else if (styleKey === 'battlement') {
        const pw = thick + (isButtress ? 0.38 : 0.62);
        const ph = h + 0.22;
        const bh = ph + postSkirt;
        const parts = [
          { w: pw, h: bh, d: pw, x: 0, y: ph - bh / 2, z: 0 },
          // Heavy corner plinth batter on outer (+Z) corner
          { w: pw + 0.28, h: 0.75 + postSkirt, d: pw + 0.34, x: 0, y: 0.75 - (0.75 + postSkirt) / 2, z: 0.1 },
          // Wrap-around outer corner bastion merlon (L-shaped crown on +Z outward face!)
          { w: pw + 0.08, h: 0.88, d: 0.38, x: 0, y: ph + 0.44, z: pw * 0.5 - 0.16 },
          { w: 0.36, h: 0.88, d: pw * 0.58, x: -pw * 0.5 + 0.16, y: ph + 0.44, z: pw * 0.16 },
          { w: 0.36, h: 0.88, d: pw * 0.58, x: pw * 0.5 - 0.16, y: ph + 0.44, z: pw * 0.16 },
        ];
        addMergedBoxes(vg, parts, stoneM, { cast: true });
        const caps = [
          { w: pw + 0.26, h: 0.2, d: pw + 0.26, x: 0, y: ph + 0.04, z: 0 },
          { w: pw + 0.16, h: 0.14, d: 0.46, x: 0, y: ph + 0.94, z: pw * 0.5 - 0.16 },
        ];
        addMergedBoxes(vg, caps, stoneDarkMat, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + ph + 0.22, vy - postSkirt, info.ry);
      } else if (styleKey === 'palisade') {
        const ph = h * 1.15;
        const bh = ph + postSkirt;
        // Central stout king-post + twin outer guard logs
        addCyl(vg, 0.23, 0.27, bh, poleWoodMat, 0, ph - bh / 2, 0.06, 7);
        addCone(vg, 0.25, 0.4, poleWoodMat, 0, ph + 0.19, 0.06, 7);
        for (const sx of [-0.3, 0.3]) {
          addCyl(vg, 0.15, 0.18, bh * 0.94, poleWoodMat, sx, ph * 0.94 - bh * 0.47, 0.18, 6);
          addCone(vg, 0.17, 0.3, poleWoodMat, sx, ph * 0.94 + 0.14, 0.18, 6);
        }
        addBeam(vg, 0, h * 0.65, -0.08, 0, 0.05, -0.78, 0.13, darkWoodMat);
        ctx.addCircle(vx, vz, 0.42, vy + ph + 0.15);
      } else if (styleKey === 'ruined') {
        const pw = thick + 0.34;
        const ph = h * (0.68 + pathHash(vx, vz, vi + 91) * 0.32);
        const bh = ph + postSkirt;
        const parts = [
          { w: pw, h: bh, d: pw, x: 0, y: ph - bh / 2, z: 0 },
          { w: 0.44, h: 0.32, d: 0.38, x: 0.45, y: 0.16, z: pw * 0.65, ry: 0.35 },
          { w: 0.36, h: 0.24, d: 0.32, x: -0.4, y: 0.12, z: pw * 0.6, ry: -0.5 },
        ];
        addMergedBoxes(vg, parts, stoneM, { cast: true });
        addBox(vg, pw + 0.12, 0.16, pw + 0.12, stoneDarkMat, 0, ph + 0.08, 0, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + ph + 0.14, vy - postSkirt, info.ry);
      } else if (styleKey === 'quay') {
        // Rounded granite corner bullnose pierhead + heavy bollard
        const r = thick * 0.66;
        const subD = Math.max(2.8, postSkirt);
        const bh = h + subD;
        addCyl(vg, r, r * 1.05, bh, stoneM, 0, h - bh / 2, 0, 12);
        addCyl(vg, r + 0.08, r + 0.08, 0.2, stoneDarkMat, 0, h + 0.06, 0, 12);
        addCyl(vg, 0.19, 0.22, 0.58, ironMat, 0, h + 0.34, r * 0.35, 8);
        ctx.addCircle(vx, vz, r, vy + h + 0.16);
      } else if (styleKey === 'fence') {
        const bh = h + 0.14 + postSkirt;
        addBox(vg, 0.18, bh, 0.18, darkWoodMat, 0, h + 0.14 - bh / 2, 0, { cast: false });
      } else if (styleKey === 'barricade') {
        addCyl(vg, 0.18, 0.22, h + 0.2 + postSkirt, poleWoodMat, 0, (h + 0.2 - postSkirt) / 2, 0, 7);
        for (const a of [-0.5, 0, 0.5]) {
          addCone(vg, 0.11, 0.52, ironMat, Math.sin(a) * 0.32, h * 0.7, 0.24 + Math.cos(a) * 0.16, 5).rotation.x = Math.PI / 2.2;
        }
        ctx.addCircle(vx, vz, 0.45, vy + h);
      }
      return;
    }

    // 5) Inner concave corner (recessed diagonal gusset — seals pocket cleanly without jutting out)
    if (kind === 'inner') {
      if (styleKey === 'stone' || styleKey === 'battlement') {
        const pw = thick + 0.12;
        const bh = h + postSkirt;
        // Flush core block rotated to the diagonal bisector so the inside corner has a clean chamfered bevel
        addBox(vg, pw * 1.15, bh, pw, stoneM, 0, h - bh / 2, -0.05);
        addBox(vg, pw * 1.15 + 0.18, 0.22, pw + 0.18, stoneDarkMat, 0, h + 0.11, -0.05, { cast: false });
        // Stepped inner masonry gusset tucked into the concave pocket (+Z side)
        addBox(vg, pw * 0.65, h * 0.55 + postSkirt, 0.36, stoneDarkMat, 0, h * 0.55 - (h * 0.55 + postSkirt) / 2, pw * 0.46, { cast: false });
        if (styleKey === 'battlement') {
          // Single recessed corner merlon on the inner parapet face
          addBox(vg, 0.85, 0.78, 0.34, stoneM, 0, h + 0.6, pw * 0.35);
          addBox(vg, 0.92, 0.12, 0.4, stoneDarkMat, 0, h + 1.04, pw * 0.35, { cast: false });
        }
        ctx.addCollider(vx, vz, pw * 1.1, pw, vy + h + 0.2, vy - postSkirt, info.ry);
      } else if (styleKey === 'palisade') {
        const ph = h * 1.02;
        const bh = ph + postSkirt;
        addCyl(vg, 0.2, 0.23, bh, poleWoodMat, 0, ph - bh / 2, 0, 7);
        addCone(vg, 0.22, 0.32, poleWoodMat, 0, ph + 0.15, 0, 7);
        // Inner diagonal tie-beam locking both palisade runs together
        addBox(vg, 0.85, 0.14, 0.14, darkWoodMat, 0, h * 0.35, -0.18, { cast: false });
        ctx.addCircle(vx, vz, 0.28, vy + ph + 0.1);
      } else if (styleKey === 'ruined') {
        const pw = thick + 0.08;
        const ph = h * 0.48;
        const bh = ph + postSkirt;
        addBox(vg, pw, bh, pw, stoneM, 0, ph - bh / 2, 0);
        addBox(vg, 0.42, 0.24, 0.36, stoneDarkMat, 0, 0.12, pw * 0.48, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + ph, vy - postSkirt, info.ry);
      } else if (styleKey === 'quay') {
        const pw = thick + 0.08;
        const subD = Math.max(2.8, postSkirt);
        const bh = h + subD;
        addBox(vg, pw, bh, pw, stoneM, 0, h - bh / 2, 0);
        addBox(vg, pw + 0.12, 0.2, pw + 0.12, stoneDarkMat, 0, h + 0.06, 0, { cast: false });
        ctx.addCollider(vx, vz, pw, pw, vy + h + 0.16, vy - subD, info.ry);
      } else if (styleKey === 'fence') {
        const bh = h + 0.08 + postSkirt;
        addBox(vg, 0.15, bh, 0.15, darkWoodMat, 0, h + 0.08 - bh / 2, 0, { cast: false });
      } else if (styleKey === 'barricade') {
        addCyl(vg, 0.15, 0.18, h + postSkirt, darkWoodMat, 0, (h - postSkirt) / 2, 0, 6);
      }
    }
  }

  function buildWallPath(o, g) {
    const rawPts = Array.isArray(o.points) ? o.points : [];
    const pts = [];
    for (const p of rawPts) {
      if (Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
        pts.push(p.length >= 3 ? [p[0], p[1], p[2]] : [p[0], p[1]]);
      }
    }
    if (pts.length < 2) return;

    const styleKey = WALL_PATH_STYLES[o.style] ? o.style : 'stone';
    const spec = WALL_PATH_STYLES[styleKey];
    const h = Number.isFinite(o.h) && o.h > 0.2 ? o.h : spec.h;
    const thick = Number.isFinite(o.thick) && o.thick > 0.1 ? o.thick : spec.thick;
    const closed = !!o.closed && pts.length >= 3;
    const cornerPosts = o.cornerPosts !== false;
    const fixedElev = Number.isFinite(o.elev) ? o.elev : null;
    const sampleY = (x, z) => (fixedElev !== null ? fixedElev : (ctx.terrainHeightAt ? ctx.terrainHeightAt(x, z) : 0));

    const nodeInfos = classifyWallPathNodes(pts, closed);
    const segCount = closed ? pts.length : pts.length - 1;
    const stoneM = styleWall(styleKey === 'battlement' ? 'castle' : 'stone');
    const vertBaseY = pts.map(([x, z]) => sampleY(x, z));

    // 1) Build modular repeating bays along each trimmed linear segment
    for (let si = 0; si < segCount; si++) {
      const idxA = si;
      const idxB = (si + 1) % pts.length;
      const a = pts[idxA];
      const b = pts[idxB];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const fullLen = Math.hypot(dx, dz);
      if (fullLen < 0.15) continue;

      const ux = dx / fullLen, uz = dz / fullLen;
      let trimA = nodeInsetFor(nodeInfos[idxA], styleKey, thick, cornerPosts);
      let trimB = nodeInsetFor(nodeInfos[idxB], styleKey, thick, cornerPosts);
      const maxTrim = Math.max(0, fullLen - 0.35);
      if (trimA + trimB > maxTrim) {
        const k = maxTrim / Math.max(1e-4, trimA + trimB);
        trimA *= k; trimB *= k;
      }

      const len = fullLen - trimA - trimB;
      if (len < 0.12) continue;

      const ax = a[0] + ux * trimA, az = a[1] + uz * trimA;
      const bx = b[0] - ux * trimB, bz = b[1] - uz * trimB;
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const ry = -Math.atan2(dz, dx);
      const yA = sampleY(ax, az), yB = sampleY(bx, bz), yM = sampleY(mx, mz);
      const segBaseY = fixedElev !== null ? fixedElev : ((yA + yB + yM) / 3);
      const minGround = Math.min(yA, yB, yM);
      const skirt = fixedElev !== null ? 0 : Math.max(0, segBaseY - minGround) + 0.45;

      const sg = new THREE.Group();
      sg.position.set(mx, segBaseY, mz);
      sg.rotation.y = ry;
      g.add(sg);

      if (styleKey === 'stone') {
        const bodyH = h + skirt;
        const stoneParts = [{ w: len, h: bodyH, d: thick, x: 0, y: h - bodyH / 2, z: 0 }];
        const darkParts = [
          // Ground plinth course + beveled top coping
          { w: len, h: 0.42 + skirt, d: thick + 0.14, x: 0, y: 0.42 - (0.42 + skirt) / 2, z: 0 },
          { w: len, h: 0.22, d: thick + 0.28, x: 0, y: h + 0.1, z: 0 },
        ];
        // Repeating modular pilaster buttresses every ~3.2 m for rhythmic masonry relief
        const nBays = Math.max(1, Math.round(len / 3.2));
        for (let k = 1; k < nBays; k++) {
          const px = -len / 2 + (k / nBays) * len;
          stoneParts.push({ w: 0.44, h: bodyH - 0.04, d: thick + 0.18, x: px, y: h - bodyH / 2, z: 0 });
          darkParts.push({ w: 0.52, h: 0.24, d: thick + 0.32, x: px, y: h + 0.11, z: 0 });
        }
        addMergedBoxes(sg, stoneParts, stoneM, { cast: true });
        addMergedBoxes(sg, darkParts, stoneDarkMat, { cast: false });
        const guides = [{ w: len, h: 0.09, d: 0.24, x: 0, y: h + 0.25, z: 0 }];
        for (let x = -len / 2 + 1.2, k = 0; x < len / 2 - 0.8; x += 3.2, k++) {
          const side = k % 2 ? 1 : -1;
          const gy = 0.75 + (k % 3) * 0.45;
          if (gy < h - 0.2) {
            guides.push({ w: 0.38, h: 0.13, d: 0.09, x, y: gy, z: side * (thick / 2 + 0.07), rz: 0.2 * side });
          }
        }
        addMergedBoxes(sg, guides, climbGuideMat, { cast: false });
        ctx.addCollider(mx, mz, len, thick, segBaseY + h + 0.2, segBaseY - skirt, ry);
      } else if (styleKey === 'battlement') {
        const bodyH = h + skirt;
        const stoneParts = [{ w: len, h: bodyH, d: thick, x: 0, y: h - bodyH / 2, z: 0 }];
        const darkParts = [
          // Battered lower plinth + overhanging cornice
          { w: len, h: 0.62 + skirt, d: thick + 0.2, x: 0, y: 0.62 - (0.62 + skirt) / 2, z: 0.05 },
          { w: len, h: 0.22, d: thick + 0.28, x: 0, y: h + 0.11, z: 0.04 },
        ];
        // Repeating modular stone buttresses & machicolation corbels along outer (+Z) face
        const nBays = Math.max(1, Math.round(len / 3.6));
        for (let k = 1; k < nBays; k++) {
          const px = -len / 2 + (k / nBays) * len;
          stoneParts.push({ w: 0.52, h: bodyH - 0.15, d: 0.26, x: px, y: h - 0.15 - (bodyH - 0.15) / 2, z: thick / 2 + 0.08 });
        }
        // Crenellation bays (merlons + corbel brackets) along outer (+Z) parapet
        const merlonW = 1.02, gapW = 0.74, pitch = merlonW + gapW;
        const merlonH = 0.8, merlonD = Math.min(0.42, thick * 0.44);
        const merlonZ = thick / 2 - merlonD / 2 + 0.08;
        const nM = Math.max(1, Math.floor((len - 0.2) / pitch));
        const span = nM * pitch - gapW;
        const startX = -span / 2 + merlonW / 2;
        for (let k = 0; k < nM; k++) {
          const x = startX + k * pitch;
          stoneParts.push({ w: merlonW, h: merlonH, d: merlonD, x, y: h + 0.22 + merlonH / 2, z: merlonZ });
          darkParts.push({ w: merlonW + 0.08, h: 0.12, d: merlonD + 0.08, x, y: h + 0.22 + merlonH + 0.06, z: merlonZ });
          // Twin machicolation corbel brackets below each merlon
          darkParts.push({ w: 0.18, h: 0.34, d: 0.24, x: x - merlonW * 0.32, y: h - 0.12, z: thick / 2 + 0.12 });
          darkParts.push({ w: 0.18, h: 0.34, d: 0.24, x: x + merlonW * 0.32, y: h - 0.12, z: thick / 2 + 0.12 });
        }
        addMergedBoxes(sg, stoneParts, stoneM, { cast: true });
        addMergedBoxes(sg, darkParts, stoneDarkMat, { cast: false });
        // Inner walkway climb lip (-Z side)
        const guides = [{ w: len, h: 0.09, d: 0.22, x: 0, y: h + 0.25, z: -thick / 2 + 0.18 }];
        for (let x = -len / 2 + 1.4, k = 0; x < len / 2 - 1.0; x += 3.4, k++) {
          const gy = 0.8 + (k % 3) * 0.65;
          if (gy < h - 0.25) guides.push({ w: 0.4, h: 0.13, d: 0.09, x, y: gy, z: -(thick / 2 + 0.06), rz: -0.18 });
        }
        addMergedBoxes(sg, guides, climbGuideMat, { cast: false });
        ctx.addCollider(mx, mz, len, thick, segBaseY + h + 0.22, segBaseY - skirt, ry);
      } else if (styleKey === 'palisade') {
        const n = Math.max(2, Math.floor(len / 0.68));
        const step = len / n;
        for (let k = 0; k < n; k++) {
          const x = -len / 2 + step * (k + 0.5);
          const isBayPost = k > 0 && k < n - 1 && k % 4 === 0;
          const lh = h * (isBayPost ? 1.08 : (0.88 + pathHash(mx, mz, k) * 0.16));
          const rTop = isBayPost ? 0.17 : 0.13;
          const rBot = isBayPost ? 0.2 : 0.165;
          const totalL = lh + skirt;
          addCyl(sg, rTop, rBot, totalL, poleWoodMat, x, lh - totalL / 2, 0, 6);
          addCone(sg, rBot, isBayPost ? 0.36 : 0.3, poleWoodMat, x, lh + 0.15, 0, 6);
          // Interior diagonal timber strut brace every modular bay (-Z inside face)
          if (isBayPost) {
            addBeam(sg, x, h * 0.62, -thick * 0.32, x, 0.05, -(thick * 0.5 + 0.62), 0.11, darkWoodMat);
          }
        }
        const rails = [
          { w: len, h: 0.13, d: 0.12, x: 0, y: h * 0.3, z: thick * 0.44 },
          { w: len, h: 0.13, d: 0.12, x: 0, y: h * 0.3, z: -thick * 0.44 },
          { w: len, h: 0.11, d: 0.11, x: 0, y: h * 0.72, z: -thick * 0.44 },
        ];
        addMergedBoxes(sg, rails, darkWoodMat, { cast: false });
        addBox(sg, len * 0.94, 0.08, 0.12, climbGuideMat, 0, h + 0.04, 0, { cast: false });
        ctx.addCollider(mx, mz, len, thick, segBaseY + h + 0.05, segBaseY - skirt, ry);
      } else if (styleKey === 'ruined') {
        const segs = Math.max(2, Math.round(len / 1.55));
        let maxH = 0.7;
        const blocks = [];
        const caps = [];
        for (let k = 0; k < segs; k++) {
          const sw = len / segs - 0.06;
          const x = -len / 2 + (k + 0.5) * (len / segs);
          const r = pathHash(a[0] + b[0], a[1] + b[1], k + si * 37);
          const isGap = k % 3 === 1 && segs >= 3;
          const sh = isGap ? h * (0.16 + r * 0.22) : h * (0.44 + r * 0.56);
          maxH = Math.max(maxH, sh);
          const bh = sh + skirt;
          blocks.push({ w: sw, h: bh, d: thick, x, y: sh - bh / 2, z: 0 });
          caps.push({ w: sw * 0.85, h: 0.13, d: thick + 0.08, x, y: sh + 0.06, z: 0 });
          // Scattered fallen masonry rubble blocks beside broken gaps
          if (isGap) {
            const side = r > 0.5 ? 1 : -1;
            blocks.push({ w: 0.38, h: 0.24, d: 0.32, x: x + (r - 0.5) * 0.5, y: 0.12, z: side * (thick * 0.68), ry: r * 2.5 });
            caps.push({ w: 0.28, h: 0.16, d: 0.24, x: x - (r - 0.5) * 0.4, y: 0.08, z: -side * (thick * 0.62), ry: -r * 1.8 });
          }
        }
        addMergedBoxes(sg, blocks, stoneM, { cast: true });
        addMergedBoxes(sg, caps, stoneDarkMat, { cast: false });
        ctx.addCollider(mx, mz, len, thick, segBaseY + maxH, segBaseY - skirt, ry);
      } else if (styleKey === 'quay') {
        const subDepth = Math.max(2.8, skirt);
        const bodyH = h + subDepth;
        const stoneParts = [{ w: len, h: bodyH, d: thick, x: 0, y: h - bodyH / 2, z: 0 }];
        const darkParts = [
          { w: len, h: 0.2, d: thick + 0.18, x: 0, y: h + 0.06, z: 0 },
          // Waterline dressed granite band
          { w: len, h: 0.35, d: thick + 0.12, x: 0, y: Math.min(h - 0.4, 0.05), z: 0.04 },
        ];
        // Repeating vertical timber fenders along outer (+Z water) face + stone buttress ribs
        const nFenders = Math.max(1, Math.floor(len / 3.4));
        const fenderSpecs = [];
        for (let k = 1; k <= nFenders; k++) {
          const fx = -len / 2 + (k / (nFenders + 1)) * len;
          fenderSpecs.push({ w: 0.22, h: h + 1.8, d: 0.18, x: fx, y: h - (h + 1.8) / 2, z: thick / 2 + 0.09 });
        }
        addMergedBoxes(sg, stoneParts, stoneM, { cast: true });
        addMergedBoxes(sg, darkParts, stoneDarkMat, { cast: false });
        if (fenderSpecs.length) addMergedBoxes(sg, fenderSpecs, darkWoodMat, { cast: false });
        if (o.bollards !== false) {
          const nB = Math.max(1, Math.floor(len / 6.0) + 1);
          const bSpecs = [];
          for (let k = 0; k < nB; k++) {
            const bx = nB === 1 ? 0 : -len / 2 + 1.0 + (len - 2.0) * (k / (nB - 1));
            bSpecs.push({ w: 0.34, h: 0.55, d: 0.34, x: bx, y: h + 0.32, z: thick * 0.28 });
            bSpecs.push({ w: 0.44, h: 0.1, d: 0.44, x: bx, y: h + 0.54, z: thick * 0.28 });
          }
          addMergedBoxes(sg, bSpecs, ironMat, { cast: false });
        }
        const c = ctx.addCollider(mx, mz, len, thick, segBaseY + h + 0.16, segBaseY - subDepth, ry);
        c.navFloor = h <= 0.55;
      } else if (styleKey === 'fence') {
        const rails = [
          { w: len, h: 0.07, d: 0.05, x: 0, y: h * 0.54, z: 0 },
          { w: len, h: 0.07, d: 0.05, x: 0, y: h * 0.86, z: 0 },
        ];
        const nBays = Math.max(1, Math.round(len / 2.2));
        const bayW = len / nBays;
        for (let k = 1; k < nBays; k++) {
          const x = -len / 2 + k * bayW;
          rails.push({ w: 0.12, h: h + 0.06 + skirt, d: 0.12, x, y: h + 0.06 - (h + 0.06 + skirt) / 2, z: 0 });
        }
        // Subtle alternating diagonal cross-braces inside modular fence panels
        for (let k = 0; k < nBays; k++) {
          const x0 = -len / 2 + k * bayW + 0.1;
          const x1 = -len / 2 + (k + 1) * bayW - 0.1;
          if (x1 - x0 > 0.7 && k % 2 === 0) {
            addBeam(sg, x0, h * 0.2, 0, x1, h * 0.82, 0, 0.045, poleWoodMat);
          }
        }
        addMergedBoxes(sg, rails, darkWoodMat, { cast: false });
        ctx.addCollider(mx, mz, Math.max(0.2, len), thick, segBaseY + h, segBaseY - skirt, ry);
      } else if (styleKey === 'barricade') {
        const nFrames = Math.max(2, Math.round(len / 1.45) + 1);
        for (let k = 0; k < nFrames; k++) {
          const sx = nFrames === 1 ? 0 : -len / 2 + 0.22 + (len - 0.44) * (k / (nFrames - 1));
          addBeam(sg, sx - 0.15, 0.06, -thick * 0.44, sx + 0.15, h * 0.92, thick * 0.44, 0.12, poleWoodMat);
          addBeam(sg, sx + 0.15, 0.06, -thick * 0.44, sx - 0.15, h * 0.92, thick * 0.44, 0.12, poleWoodMat);
        }
        addCyl(sg, 0.15, 0.15, len, poleWoodMat, 0, h * 0.48, 0, 8).rotation.z = Math.PI / 2;
        addBox(sg, len * 0.95, 0.22, 0.28, darkWoodMat, 0, 0.11, -thick * 0.18, { cast: false });
        // Outward iron spikes point toward +Z (right-hand side of path direction!)
        for (let x = -len / 2 + 0.25; x <= len / 2 - 0.2; x += 0.52) {
          addCone(sg, 0.11, 0.48, ironMat, x, h * 0.72, thick * 0.2, 5).rotation.x = Math.PI / 2;
        }
        ctx.addCollider(mx, mz, len, thick, segBaseY + h, segBaseY - skirt, ry);
      }

      ctx.minimapRects.push({ x: mx, z: mz, w: len, d: Math.max(0.45, thick), ry, color: spec.color });
    }

    // 2) Build smart corner / end / turret nodes at every vertex
    for (let vi = 0; vi < pts.length; vi++) {
      const info = nodeInfos[vi];
      if (!info) continue;
      if (!cornerPosts && info.override === 'auto') continue;
      const [vx, vz] = pts[vi];
      const vy = vertBaseY[vi];
      const vg = new THREE.Group();
      vg.position.set(vx, vy, vz);
      g.add(vg);
      const postSkirt = fixedElev !== null ? 0 : 0.45;
      buildWallPathNode(vg, vx, vz, vy, info, styleKey, h, thick, stoneM, postSkirt, vi);
    }
  }

  // ---------- civic / market / yard ----------
  function buildMarketCross(o, g) {
    snapQuarter(o, g);
    addBox(g, 1.9, 0.26, 1.9, greyStoneMat, 0, 0.13, 0);
    addBox(g, 1.5, 0.26, 1.5, greyStoneMat, 0, 0.39, 0);
    addBox(g, 1.12, 0.26, 1.12, stoneDarkMat, 0, 0.65, 0);
    addCyl(g, 0.13, 0.18, 2.7, greyStoneMat, 0, 2.0, 0, 8);
    addBox(g, 0.62, 0.12, 0.12, bronzeMat, 0, 3.28, 0);
    addBox(g, 0.12, 0.78, 0.12, bronzeMat, 0, 3.28, 0);
    addQuarterCollider(o, 0, 0, 1.9, 1.9, 0.79);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 1.2, d: 1.2, color: '#d0c9b8' });
  }

  function buildFountain(o, g) {
    const r = o.r ?? 1.35;
    addCyl(g, r, r * 1.05, 0.55, greyStoneMat, 0, 0.275, 0, 16);
    addCyl(g, r * 0.88, r * 0.88, 0.05, waterMat, 0, 0.57, 0, 16);
    addCyl(g, 0.22, 0.3, 1.35, greyStoneMat, 0, 1.1, 0, 10);
    addCyl(g, 0.42, 0.34, 0.16, stoneDarkMat, 0, 1.85, 0, 12);
    addSphere(g, 0.16, bronzeMat, 0, 2.02, 0, 8);
    ctx.addCircle(o.x, o.z, r * 1.05, 0.58);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: r * 2, d: r * 2, color: '#6f8d92' });
  }

  function buildGallows(o, g) {
    snapQuarter(o, g);
    // low platform + surrounding posts + tall twin uprights and crossbeam
    for (const sx of [-1.0, 1.0]) for (const sz of [-0.8, 0.8]) addBox(g, 0.14, 0.95, 0.14, poleWoodMat, sx, 0.48, sz);
    addBox(g, 2.4, 0.16, 2.0, woodPropMat, 0, 1.05, 0);
    addBeam(g, -1.05, 1.12, -0.58, 1.05, 4.15, -0.58, 0.2, poleWoodMat);
    addBeam(g, 1.05, 1.12, -0.58, -1.05, 4.15, -0.58, 0.2, poleWoodMat);
    addBox(g, 2.6, 0.18, 0.2, darkWoodMat, 0, 4.18, -0.58);
    addBox(g, 2.3, 0.08, 0.14, climbGuideMat, 0, 4.34, -0.58, { cast: false });
    addCyl(g, 0.035, 0.035, 1.1, ropeMat, 0, 3.55, -0.58, 6);
    const noose = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.035, 6, 14), ropeMat);
    noose.position.set(0, 2.98, -0.58); noose.castShadow = true; g.add(noose);
    addQuarterCollider(o, 0, 0, 2.4, 2.0, 1.14);
    addQuarterCollider(o, -1.05, -0.58, 0.26, 0.26, 4.3);
    addQuarterCollider(o, 1.05, -0.58, 0.26, 0.26, 4.3);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.0, d: 1.0, color: '#b08a55' });
  }

  function buildStocks(o, g) {
    snapQuarter(o, g);
    for (const sz of [-0.36, 0.36]) {
      addBox(g, 1.9, 0.1, 0.1, darkWoodMat, 0, 0.42, sz);
      addBox(g, 1.9, 0.1, 0.1, darkWoodMat, 0, 0.64, sz);
    }
    for (const sx of [-0.82, 0.82]) {
      addBox(g, 0.16, 0.62, 0.72, poleWoodMat, sx, 0.31, 0);
    }
    addBox(g, 1.56, 0.22, 0.5, woodPropMat, 0, 0.54, 0);
    for (const hx of [-0.38, 0.38]) addCyl(g, 0.11, 0.11, 0.26, capMat, hx, 0.56, 0, 8);
    addQuarterCollider(o, 0, 0, 1.9, 0.9, 0.72);
  }

  function buildPillory(o, g) {
    snapQuarter(o, g);
    addBox(g, 0.24, 2.0, 0.24, poleWoodMat, 0, 1.0, 0);
    addBox(g, 0.9, 0.12, 0.6, darkWoodMat, 0, 0.06, 0);
    addBox(g, 1.45, 0.3, 0.16, woodPropMat, 0, 1.46, 0.04);
    addBox(g, 1.55, 0.08, 0.2, darkWoodMat, 0, 1.64, 0.04, { cast: false });
    for (const hx of [-0.4, 0, 0.4]) addCyl(g, 0.105, 0.105, 0.22, capMat, hx, 1.46, 0, 8);
    addQuarterCollider(o, 0, 0, 1.5, 0.6, 1.72);
  }

  function buildExecutionBlock(o, g) {
    addCyl(g, 0.48, 0.54, 0.7, poleWoodMat, 0, 0.35, 0, 12);
    addCyl(g, 0.5, 0.5, 0.05, darkWoodMat, 0, 0.72, 0, 12);
    // axe planted in the block
    addCyl(g, 0.035, 0.04, 1.15, darkWoodMat, 0.32, 1.08, -0.18, 6).rotation.z = -0.35;
    addBox(g, 0.5, 0.34, 0.08, ironMat, 0.12, 1.38, -0.18, { rz: -0.35 });
    ctx.addCircle(o.x, o.z, 0.62, 0.74);
  }

  function buildBellFrame(o, g) {
    snapQuarter(o, g);
    for (const sx of [-1.0, 1.0]) {
      addBeam(g, sx, 0, -0.55, sx * 0.85, 3.05, 0, 0.16, poleWoodMat);
      addBeam(g, sx, 0, 0.55, sx * 0.85, 3.05, 0, 0.16, poleWoodMat);
      addQuarterCollider(o, sx, 0, 0.34, 0.9, 3.0);
    }
    addBox(g, 2.35, 0.26, 0.28, darkWoodMat, 0, 3.08, 0);
    addBox(g, 2.0, 0.08, 0.14, climbGuideMat, 0, 3.28, 0, { cast: false });
    addCyl(g, 0.04, 0.04, 0.55, ironMat, 0, 2.72, 0, 6);
    const bell = addCyl(g, 0.28, 0.46, 0.62, bronzeMat, 0, 2.16, 0, 12);
    bell.castShadow = true;
    addSphere(g, 0.12, ironMat, 0, 1.83, 0, 8);
    addQuarterCollider(o, 0, 0, 2.35, 0.5, 3.25, 2.85);
  }

  function buildGibbet(o, g) {
    snapQuarter(o, g);
    addBox(g, 0.28, 4.1, 0.28, poleWoodMat, -0.85, 2.05, 0);
    addBox(g, 2.1, 0.2, 0.2, darkWoodMat, 0.1, 3.95, 0);
    addBeam(g, -0.85, 2.8, 0, 0.35, 3.9, 0, 0.14, poleWoodMat);
    addCyl(g, 0.025, 0.025, 0.5, ironMat, 0.72, 3.6, 0, 6);
    // iron cage
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2;
      addBeam(g, 0.72 + Math.cos(a) * 0.24, 3.1, Math.sin(a) * 0.24, 0.72 + Math.cos(a) * 0.24, 2.35, Math.sin(a) * 0.24, 0.04, ironMat);
    }
    addCyl(g, 0.26, 0.26, 0.05, ironMat, 0.72, 2.34, 0, 12);
    addQuarterCollider(o, 0, 0, 2.1, 0.55, 4.05);
  }

  function buildCrypt(o, g) {
    snapQuarter(o, g);
    const stoneM = styleWall('stone');
    addBox(g, 2.6, 2.2, 3.2, stoneM, 0, 1.1, 0);
    addBox(g, 2.76, 0.5, 3.36, grimeMat('stone'), 0, 0.25, 0, { cast: false });
    addBox(g, 2.85, 0.2, 3.45, stoneDarkMat, 0, 2.28, 0);
    addBox(g, 1.0, 1.5, 0.1, capMat, 0, 0.78, 1.62, { cast: false });
    addBox(g, 0.5, 0.12, 0.1, bronzeMat, 0, 1.75, 1.64, { cast: false });
    addQuarterCollider(o, 0, 0, 2.86, 3.46, 2.33);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.8, d: 3.4, color: '#8f8b82' });
  }

  function buildGraveCross(o, g) {
    addBox(g, 0.14, 1.1, 0.1, poleWoodMat, 0, 0.55, 0);
    addBox(g, 0.62, 0.13, 0.1, poleWoodMat, 0, 0.78, 0);
    ctx.addCircle(o.x, o.z, 0.34, 1.1);
  }

  // ---------- camp ----------
  function buildTent(o, g, pavilion = false) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    const w = o.w ?? (pavilion ? 5.0 : 3.2);
    const d = o.d ?? (pavilion ? 6.0 : 4.0);
    const h = o.h ?? (pavilion ? 3.2 : 2.2);
    const canvas = std({ color: o.color ?? (pavilion ? 0x8e3a32 : 0xb8ad8e), roughness: 1 });
    const slope = Math.hypot(d / 2, h);
    const ang = Math.atan2(h, d / 2);
    addBox(g, w, 0.07, slope, canvas, 0, h / 2, d / 4, { rx: ang });
    addBox(g, w, 0.07, slope, canvas, 0, h / 2, -d / 4, { rx: -ang });
    // triangular end panels
    const triShape = new THREE.Shape();
    triShape.moveTo(-d / 2, 0); triShape.lineTo(d / 2, 0); triShape.lineTo(0, h); triShape.closePath();
    const triGeo = new THREE.ExtrudeGeometry(triShape, { depth: 0.05, bevelEnabled: false });
    for (const sx of [-w / 2, w / 2 - 0.05]) {
      const end = new THREE.Mesh(triGeo, canvas);
      end.rotation.y = Math.PI / 2; end.position.set(sx, 0, 0);
      end.castShadow = true; end.receiveShadow = true; g.add(end);
    }
    addCyl(g, 0.055, 0.07, w + 0.5, poleWoodMat, 0, h + 0.03, 0, 6).rotation.z = Math.PI / 2;
    for (const sx of [-w / 2, w / 2]) {
      addBeam(g, sx, h, 0, sx, 0, 0, 0.06, poleWoodMat);
      // guy ropes
      addBeam(g, sx, h, 0, sx + Math.sign(sx) * 0.9, 0.05, d / 2 + 0.8, 0.025, ropeMat);
      addBeam(g, sx, h, 0, sx + Math.sign(sx) * 0.9, 0.05, -d / 2 - 0.8, 0.025, ropeMat);
    }
    if (pavilion) {
      addCyl(g, 0.04, 0.04, h + 1.1, poleWoodMat, 0, h + 0.55, 0, 6);
      addBox(g, 0.85, 0.5, 0.03, clothRedMat, 0.47, h + 0.85, 0, { cast: false });
    }
    // Little pennant on smaller tents too
    if (!pavilion) addBox(g, 0.5, 0.25, 0.03, clothRedMat, 0.32, h + 0.32, 0, { cast: false });
    const c = ctx.addCircle(o.x, o.z, Math.max(w, d) * 0.42 * s, h * 0.82 * s);
    c.soft = 0.45;
    ctx.minimapRects.push({ x: o.x, z: o.z, w: w * 0.7 * s, d: d * 0.7 * s, color: '#b8a78a' });
  }

  function buildCampfire(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2;
      addSphere(g, 0.16, i % 2 ? stoneDarkMat : greyStoneMat, Math.cos(a) * 0.55, 0.12, Math.sin(a) * 0.55, 6);
    }
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + 0.4;
      addBeam(g, Math.cos(a) * 0.38, 0.12, Math.sin(a) * 0.38, -Math.cos(a) * 0.38, 0.36, -Math.sin(a) * 0.38, 0.11, darkWoodMat);
    }
    addCone(g, 0.24, 0.62, flameMat, 0, 0.62, 0, 7);
    addCone(g, 0.14, 0.42, emberMat, 0.08, 0.54, 0.04, 6);
    ctx.addCircle(o.x, o.z, 0.72 * s, 0.36 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 0.7, d: 0.7, color: '#e08a32' });
  }

  function buildCauldron(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    for (let i = 0; i < 3; i++) {
      const a = i / 3 * Math.PI * 2;
      const fx = Math.cos(a) * 0.55, fz = Math.sin(a) * 0.55;
      addBeam(g, 0, 1.75, 0, fx, 0.05, fz, 0.07, poleWoodMat);
      addBeam(g, 0, 1.75, 0, fx, 0.05, fz, 0.05, ironMat);
    }
    addCyl(g, 0.03, 0.03, 0.5, ironMat, 0, 1.5, 0, 6);
    const pot = addSphere(g, 0.38, ironMat, 0, 0.92, 0, 12); pot.scale.set(1, 0.85, 1);
    addCyl(g, 0.2, 0.2, 0.18, capMat, 0, 0.72, 0, 10);
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2;
      addSphere(g, 0.11, greyStoneMat, Math.cos(a) * 0.38, 0.08, Math.sin(a) * 0.38, 6);
    }
    addBeam(g, -0.22, 0.12, -0.14, 0.22, 0.2, 0.14, 0.09, darkWoodMat);
    addCone(g, 0.15, 0.34, flameMat, 0, 0.36, 0, 6);
    ctx.addCircle(o.x, o.z, 0.66 * s, 1.18 * s);
  }

  function buildSupplyWagon(o, g) {
    const s = o.s ?? 1;
    g.scale.setScalar(s);
    addBox(g, 3.1, 0.22, 1.5, woodPropMat, 0, 0.98, 0);
    for (const sx of [-0.95, 0.95]) for (const sz of [-0.82, 0.82]) addWheel(g, 0.56, sx, 0.56, sz, darkWoodMat);
    for (const sx of [-1.0, 0, 1.0]) {
      addBeam(g, sx, 1.15, -0.72, sx, 2.25, -0.42, 0.1, poleWoodMat);
      addBeam(g, sx, 1.15, 0.72, sx, 2.25, 0.42, 0.1, poleWoodMat);
    }
    const cover = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.82, 2.7, 12, 1, false, 0, Math.PI), canvasMat);
    cover.rotation.z = Math.PI / 2; cover.rotation.y = 0; cover.scale.set(1, 1, 0.95);
    cover.position.set(0, 1.62, 0); cover.castShadow = true; cover.receiveShadow = true; g.add(cover);
    addBox(g, 1.9, 0.1, 0.12, darkWoodMat, 2.25, 0.78, 0.42);
    addBox(g, 1.9, 0.1, 0.12, darkWoodMat, 2.25, 0.78, -0.42);
    const c = ctx.addCircle(o.x, o.z, 1.85 * s, 2.2 * s);
    c.soft = 0.5;
  }

  function buildHitchingPost(o, g) {
    addCyl(g, 0.09, 0.12, 1.25, poleWoodMat, -1.0, 0.62, 0, 7);
    addCyl(g, 0.09, 0.12, 1.25, poleWoodMat, 1.0, 0.62, 0, 7);
    addBox(g, 2.5, 0.12, 0.14, darkWoodMat, 0, 1.16, 0);
    addCyl(g, 0.03, 0.03, 0.6, ropeMat, 0.4, 0.95, 0.22, 6).rotation.z = 0.25;
    addCyl(g, 0.08, 0.12, 0.55, poleWoodMat, -1.0, 0.25, 0.32, 7);
    addCyl(g, 0.08, 0.12, 0.55, poleWoodMat, 1.0, 0.25, 0.32, 7);
    ctx.addCircle(o.x, o.z, 1.2, 1.22);
  }

  // ---------- siege engines ----------
  function buildTrebuchet(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    const L = 4.2;
    for (const sz of [-0.75, 0.75]) {
      addBox(g, L, 0.22, 0.24, brownWoodMat, 0, 0.38, sz);
      addBox(g, 0.25, 0.2, 1.8, brownWoodMat, -L * 0.35, 0.38, 0);
      addBox(g, 0.25, 0.2, 1.8, brownWoodMat, L * 0.35, 0.38, 0);
    }
    for (const sx of [-1.35, 1.35]) for (const sz of [-0.88, 0.88]) addWheel(g, 0.45, sx, 0.45, sz, darkWoodMat);
    for (const sz of [-0.72, 0.72]) {
      addBeam(g, -0.55, 0.45, sz, -0.2, 2.55, 0, 0.17, poleWoodMat);
      addBeam(g, 0.45, 0.45, sz, -0.2, 2.55, 0, 0.17, poleWoodMat);
    }
    addBeam(g, 0, 2.55, -0.85, 0, 2.55, 0.85, 0.16, darkWoodMat);
    // throwing arm: short counterweight end at -X, long arm raised to +X
    addBeam(g, -1.55, 1.45, 0, 2.35, 3.35, 0, 0.16, poleWoodMat);
    addBox(g, 0.92, 0.84, 0.92, greyStoneMat, -1.55, 1.08, 0);
    addBox(g, 0.98, 0.1, 0.98, ironMat, -1.55, 1.54, 0, { cast: false });
    addCyl(g, 0.02, 0.02, 0.9, ropeMat, 2.62, 2.95, 0, 5).rotation.z = 0.45;
    addSphere(g, 0.18, clayMat, 2.96, 2.46, 0, 8);
    addQuarterCollider(o, 0, 0, L * s, 2.0 * s, 1.1 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 3.0, d: 1.8, color: '#8b6a45' });
  }

  function buildMangonel(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    addBox(g, 2.7, 0.24, 1.35, brownWoodMat, 0, 0.72, 0);
    for (const sx of [-0.85, 0.85]) for (const sz of [-0.78, 0.78]) addWheel(g, 0.52, sx, 0.52, sz, darkWoodMat);
    for (const sz of [-0.55, 0.55]) {
      addBeam(g, -0.2, 0.82, sz, -0.35, 1.85, 0, 0.14, poleWoodMat);
      addBeam(g, 0.45, 0.82, sz, -0.35, 1.85, 0, 0.14, poleWoodMat);
    }
    addBeam(g, -1.15, 1.18, 0, 1.05, 1.85, 0, 0.15, poleWoodMat);
    addBox(g, 0.56, 0.42, 0.62, darkWoodMat, 1.18, 1.94, 0);
    addSphere(g, 0.17, greyStoneMat, 1.18, 2.25, 0, 8);
    addBeam(g, -0.35, 1.86, 0, -1.0, 0.95, 0.45, 0.06, ropeMat);
    addQuarterCollider(o, 0, 0, 2.8 * s, 1.55 * s, 1.1 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.2, d: 1.4, color: '#8b6a45' });
  }

  function buildScorpion(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    addBox(g, 1.2, 0.18, 1.0, brownWoodMat, 0, 0.75, 0);
    for (const sz of [-0.55, 0.55]) {
      addBeam(g, -0.15, 0.85, sz, 0.18, 1.12, 0, 0.12, poleWoodMat);
      addBeam(g, 0.4, 0.85, sz, 0.18, 1.12, 0, 0.12, poleWoodMat);
    }
    addBeam(g, -0.75, 1.15, 0, 1.05, 1.15, 0, 0.16, poleWoodMat);
    addBeam(g, 0.45, 1.15, 0, 0.95, 1.42, 0, 0.08, darkWoodMat);
    addBeam(g, 0.45, 1.15, 0, 0.95, 0.88, 0, 0.08, darkWoodMat);
    addBeam(g, 0.55, 1.42, 0, 0.55, 0.88, 0, 0.03, ropeMat);
    addBeam(g, 0.2, 1.16, 0, 1.45, 1.16, 0, 0.055, darkWoodMat);
    addCone(g, 0.075, 0.22, ironMat, 1.55, 1.16, 0, 6).rotation.z = -Math.PI / 2;
    addQuarterCollider(o, 0, 0, 1.9 * s, 1.2 * s, 0.86 * s);
  }

  function buildBatteringRam(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    addBox(g, 3.1, 0.22, 1.25, brownWoodMat, 0, 0.68, 0);
    for (const sx of [-1.05, 1.05]) for (const sz of [-0.72, 0.72]) addWheel(g, 0.46, sx, 0.46, sz, darkWoodMat);
    for (const sx of [-1.2, 1.2]) for (const sz of [-0.62, 0.62]) addBox(g, 0.16, 1.25, 0.16, poleWoodMat, sx, 1.25, sz);
    for (const sz of [-0.42, 0.42]) addBox(g, 2.9, 0.07, 0.9, canvasMat, 0, 1.95, sz * 1.2, { rx: sz > 0 ? -0.55 : 0.55 });
    addBox(g, 2.8, 0.12, 0.12, darkWoodMat, 0, 2.35, 0);
    const log = addCyl(g, 0.22, 0.22, 2.9, darkWoodMat, 0.1, 1.08, 0, 10); log.rotation.z = Math.PI / 2;
    addCyl(g, 0.3, 0.2, 0.55, ironMat, 1.78, 1.08, 0, 10).rotation.z = -Math.PI / 2;
    addBox(g, 0.08, 0.65, 1.1, ironMat, 1.55, 1.08, 0);
    addQuarterCollider(o, 0, 0, 3.3 * s, 1.55 * s, 1.35 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 3.2, d: 1.4, color: '#8b6a45' });
  }

  function buildSiegeTower(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1, h = o.h ?? 7.2; g.scale.setScalar(s);
    const w = 2.6, d = 2.4;
    addBox(g, w, 0.22, d, woodPropMat, 0, 0.78, 0);
    for (const sx of [-w / 2 + 0.18, w / 2 - 0.18]) for (const sz of [-d / 2 + 0.18, d / 2 - 0.18]) {
      addBox(g, 0.18, h, 0.18, poleWoodMat, sx, h / 2, sz);
    }
    for (let y = 1.8; y < h; y += 1.45) {
      addBox(g, w, 0.13, 0.15, darkWoodMat, 0, y, d / 2 - 0.18);
      addBox(g, w, 0.13, 0.15, darkWoodMat, 0, y, -d / 2 + 0.18);
      addBeam(g, -w / 2 + 0.18, y - 0.9, -d / 2 + 0.18, w / 2 - 0.18, y + 0.4, -d / 2 + 0.18, 0.1, brownWoodMat);
    }
    addBox(g, w, 0.18, d, woodPropMat, 0, h - 0.09, 0);
    addBox(g, w, 0.62, 0.14, canvasMat, 0, h + 0.34, d / 2 - 0.08);
    addBox(g, w, 0.08, 0.16, climbGuideMat, 0, h + 0.68, d / 2 - 0.08, { cast: false });
    for (const sx of [-0.85, 0.85]) for (const sz of [-0.85, 0.85]) addWheel(g, 0.44, sx, 0.44, sz, darkWoodMat);
    for (let y = 0.6, i = 0; y < h - 0.4; y += 0.62, i++) {
      addBox(g, 0.5, 0.12, 0.12, climbGuideMat, 0, y, -d / 2 - 0.08, { cast: false, rz: i % 2 ? 0.14 : -0.14 });
    }
    addQuarterCollider(o, 0, 0, w * s, d * s, h * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.2, d: 2.0, color: '#8b6a45' });
  }

  function buildBombard(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    addBox(g, 2.1, 0.28, 1.05, brownWoodMat, 0, 0.55, 0);
    for (const sx of [-0.55, 0.55]) for (const sz of [-0.62, 0.62]) addWheel(g, 0.42, sx, 0.42, sz, darkWoodMat);
    const b = addCyl(g, 0.2, 0.32, 2.15, ironMat, 0, 1.2, 0, 12);
    b.rotation.z = -Math.PI / 2 + 0.13;
    addCyl(g, 0.34, 0.34, 0.18, darkWoodMat, 0.95, 1.36, 0, 12).rotation.z = -Math.PI / 2 + 0.13;
    addCyl(g, 0.24, 0.24, 0.36, ironMat, -0.95, 1.12, 0, 10).rotation.z = -Math.PI / 2 + 0.13;
    addSphere(g, 0.17, greyStoneMat, -1.15, 0.34, 0.58, 8);
    addQuarterCollider(o, 0, 0, 2.3 * s, 1.4 * s, 0.98 * s);
    ctx.minimapRects.push({ x: o.x, z: o.z, w: 2.0, d: 1.2, color: '#6f6d68' });
  }

  function buildMantlet(o, g) {
    snapQuarter(o, g);
    const s = o.s ?? 1; g.scale.setScalar(s);
    for (const sx of [-0.78, 0.78]) addWheel(g, 0.36, sx, 0.36, 0.35, darkWoodMat);
    addBox(g, 2.15, 1.9, 0.16, woodPropMat, 0, 1.25, 0, { rx: -0.12 });
    addBox(g, 2.25, 0.16, 0.28, ironMat, 0, 2.18, 0.02);
    addBox(g, 2.25, 0.14, 0.26, ironMat, 0, 0.38, 0.05);
    addBeam(g, -0.9, 1.4, -0.15, 0.55, 0.28, 1.05, 0.11, poleWoodMat);
    addBeam(g, 0.9, 1.4, -0.15, -0.55, 0.28, 1.05, 0.11, poleWoodMat);
    addQuarterCollider(o, 0, 0, 2.25 * s, 0.95 * s, 2.18 * s);
  }

  // ---------- poles ----------
  function buildTorchPost(o, g) {
    const h = o.h ?? 2.7;
    addCyl(g, 0.06, 0.09, h, poleWoodMat, 0, h / 2, 0, 7);
    addCyl(g, 0.18, 0.24, 0.28, ironMat, 0, 0.14, 0, 8);
    addCyl(g, 0.17, 0.09, 0.26, ironMat, 0, h + 0.1, 0, 8);
    addCone(g, 0.13, 0.42, flameMat, 0, h + 0.42, 0, 6);
    for (let y = 0.65; y < h - 0.3; y += 0.55) addBox(g, 0.18, 0.09, 0.18, climbGuideMat, 0, y, 0, { cast: false });
    ctx.addCircle(o.x, o.z, 0.45, h + 0.3);
    const cir = ctx.circles[ctx.circles.length - 1];
    ctx.addPole?.({ x: o.x, z: o.z, baseY: g.position.y || 0, h: h + 0.3, r: 0.24, kind: 'torch', group: g, circle: cir });
  }

  function buildSignpost(o, g) {
    addCyl(g, 0.07, 0.1, 2.6, poleWoodMat, 0, 1.3, 0, 7);
    addBox(g, 1.15, 0.34, 0.08, woodPropMat, 0.48, 2.0, 0.02, { ry: 0.25 });
    addBox(g, 0.95, 0.3, 0.08, darkWoodMat, -0.38, 1.6, -0.02, { ry: -0.3 });
    addBox(g, 0.8, 0.26, 0.08, woodPropMat, 0.3, 1.2, 0.04, { ry: -0.12 });
    addBox(g, 0.25, 0.1, 0.25, ironMat, 0, 2.7, 0, { cast: false });
    ctx.addCircle(o.x, o.z, 0.45, 2.7);
    const cir = ctx.circles[ctx.circles.length - 1];
    ctx.addPole?.({ x: o.x, z: o.z, baseY: g.position.y || 0, h: 2.7, r: 0.24, kind: 'sign', group: g, circle: cir });
  }

  // ---------- props: containers ----------
  function buildChest(o, g) {
    const s = o.s ?? 1; g.scale.setScalar(s);
    addBox(g, 1.0, 0.58, 0.62, woodPropMat, 0, 0.31, 0);
    const lid = addBox(g, 1.02, 0.18, 0.64, darkWoodMat, 0, 0.68, 0);
    for (const x of [-0.32, 0.32]) addBox(g, 0.08, 0.6, 0.66, ironMat, x, 0.38, 0, { cast: false });
    addBox(g, 0.14, 0.16, 0.08, goldMat, 0, 0.56, 0.33, { cast: false });
    ctx.addCircle(o.x, o.z, 0.62 * s, 0.78 * s);
  }
  function buildStrongbox(o, g) {
    const s = o.s ?? 0.8; g.scale.setScalar(s);
    addBox(g, 0.78, 0.48, 0.52, ironMat, 0, 0.26, 0);
    addBox(g, 0.8, 0.12, 0.54, darkWoodMat, 0, 0.52, 0);
    addBox(g, 0.16, 0.14, 0.06, goldMat, 0, 0.41, 0.28, { cast: false });
    ctx.addCircle(o.x, o.z, 0.46 * s, 0.6 * s);
  }
  function buildAmphora(o, g) {
    const s = o.s ?? 1; g.scale.setScalar(s);
    addSphere(g, 0.3, clayMat, 0, 0.42, 0, 12).scale.set(1, 1.25, 1);
    addCyl(g, 0.1, 0.15, 0.28, clayMat, 0, 0.82, 0, 8);
    addCyl(g, 0.15, 0.12, 0.08, clayMat, 0, 0.98, 0, 8);
    for (const sx of [-0.25, 0.25]) addBeam(g, sx * 0.6, 0.82, 0, sx, 0.64, 0, 0.06, clayMat);
    ctx.addCircle(o.x, o.z, 0.34 * s, 1.0 * s);
  }
  function buildBasket(o, g) {
    const s = o.s ?? 1; g.scale.setScalar(s);
    addCyl(g, 0.42, 0.34, 0.42, strawMat, 0, 0.21, 0, 10);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.04, 6, 14), darkWoodMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.43; g.add(rim);
    for (let i = 0; i < 5; i++) {
      const a = i / 5 * Math.PI * 2;
      addSphere(g, 0.11, i % 2 ? clothRedMat : goldMat, Math.cos(a) * 0.2, 0.45, Math.sin(a) * 0.2, 7);
    }
    ctx.addCircle(o.x, o.z, 0.46 * s, 0.52 * s);
  }
  function buildTub(o, g) {
    const s = o.s ?? 1; g.scale.setScalar(s);
    addCyl(g, 0.6, 0.52, 0.58, woodPropMat, 0, 0.29, 0, 14);
    addCyl(g, 0.51, 0.51, 0.04, waterMat, 0, 0.59, 0, 14);
    for (const y of [0.18, 0.45]) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.57, 0.025, 6, 16), ironMat);
      hoop.rotation.x = Math.PI / 2; hoop.position.y = y; g.add(hoop);
    }
    ctx.addCircle(o.x, o.z, 0.64 * s, 0.62 * s);
  }
  function buildGrainSacks(o, g) {
    const s = o.s ?? 1; g.scale.setScalar(s);
    for (const [x, z, r] of [[-0.26, 0.08, 0.32], [0.26, 0.04, 0.32], [0, -0.14, 0.34], [0.02, 0.02, 0.31]]) {
      addSphere(g, r, std({ color: 0xa88f63, roughness: 1 }), x, r * 0.78, z, 8).scale.set(1, 0.78, 1);
    }
    addCyl(g, 0.06, 0.09, 0.18, std({ color: 0x8a7350, roughness: 1 }), 0, 0.72, 0, 6);
    const c = ctx.addCircle(o.x, o.z, 0.72 * s, 0.88 * s); c.soft = 0.4;
  }

  // ---------- props: workshop ----------
  function buildAnvil(o, g) {
    addBox(g, 0.72, 0.46, 0.58, darkWoodMat, 0, 0.23, 0);
    addBox(g, 0.56, 0.16, 0.3, ironMat, 0, 0.55, 0);
    addBox(g, 0.82, 0.14, 0.24, ironMat, 0.06, 0.67, 0);
    addBox(g, 0.16, 0.1, 0.2, ironMat, 0.47, 0.67, 0);
    ctx.addCircle(o.x, o.z, 0.48, 0.76);
  }
  function buildForgeHearth(o, g) {
    addBox(g, 1.5, 0.8, 1.1, greyStoneMat, 0, 0.4, 0);
    addBox(g, 1.32, 0.1, 0.92, emberMat, 0, 0.83, 0, { cast: false });
    addBox(g, 0.28, 1.4, 0.28, stoneDarkMat, 0.45, 1.5, -0.25);
    addBox(g, 0.55, 0.2, 0.55, stoneDarkMat, 0.45, 2.25, -0.25, { cast: false });
    addCone(g, 0.14, 0.4, flameMat, -0.2, 1.05, 0.05, 6);
    ctx.addCircle(o.x, o.z, 0.95, 0.86);
  }
  function buildBellows(o, g) {
    addBox(g, 0.55, 0.16, 0.42, darkWoodMat, 0, 0.3, 0);
    addBox(g, 0.5, 0.22, 0.36, clayMat, 0.08, 0.5, 0, { rz: 0.12 });
    addBeam(g, -0.2, 0.38, 0, -0.52, 0.2, 0, 0.05, poleWoodMat);
    addCyl(g, 0.03, 0.04, 0.42, ironMat, 0.44, 0.52, 0, 6);
    ctx.addCircle(o.x, o.z, 0.45, 0.58);
  }
  function buildGrindstone(o, g) {
    addBox(g, 0.75, 0.1, 0.55, darkWoodMat, 0, 0.55, 0);
    for (const sx of [-0.3, 0.3]) addBox(g, 0.1, 0.6, 0.5, poleWoodMat, sx, 0.3, 0);
    const stone = addCyl(g, 0.4, 0.4, 0.13, greyStoneMat, 0, 0.78, 0, 16);
    stone.rotation.x = Math.PI / 2;
    addCyl(g, 0.05, 0.05, 0.5, ironMat, 0, 0.78, 0, 6).rotation.x = Math.PI / 2;
    ctx.addCircle(o.x, o.z, 0.55, 0.98);
  }
  function buildWorkbench(o, g) {
    addBox(g, 1.5, 0.1, 0.78, darkWoodMat, 0, 0.84, 0);
    for (const sx of [-0.62, 0.62]) for (const sz of [-0.28, 0.28]) addBox(g, 0.1, 0.82, 0.1, poleWoodMat, sx, 0.41, sz);
    addBox(g, 0.35, 0.08, 0.22, ironMat, 0.35, 0.93, 0.05);
    addCyl(g, 0.04, 0.05, 0.32, poleWoodMat, -0.42, 1.04, -0.1, 6).rotation.z = 0.55;
    ctx.addCircle(o.x, o.z, 0.86, 0.92);
  }
  function buildWeaponRack(o, g) {
    addBox(g, 1.7, 0.12, 0.45, woodPropMat, 0, 0.35, 0);
    addBox(g, 1.7, 0.1, 0.4, darkWoodMat, 0, 1.55, 0);
    for (const sx of [-0.75, 0.75]) addBox(g, 0.12, 1.65, 0.12, poleWoodMat, sx, 0.85, 0);
    const y1 = 0.2, y2 = 1.9;
    for (let i = 0; i < 5; i++) {
      const x = -0.56 + i * 0.28;
      addCyl(g, 0.028, 0.04, 1.85, poleWoodMat, x, 1.08, 0, 6);
      if (i % 2 === 0) addBox(g, 0.24, 0.16, 0.05, ironMat, x, 1.95, 0, { rz: i % 4 ? 0.35 : -0.35 });
      else addBox(g, 0.06, 0.32, 0.05, ironMat, x, 1.94, 0, { rz: 0.55 });
    }
    ctx.addCircle(o.x, o.z, 0.9, 1.8);
  }
  function buildShieldRack(o, g) {
    addBox(g, 1.25, 0.12, 0.4, woodPropMat, 0, 0.32, 0);
    addBox(g, 1.25, 0.1, 0.38, darkWoodMat, 0, 1.45, 0);
    for (const sx of [-0.56, 0.56]) addBox(g, 0.12, 1.5, 0.12, poleWoodMat, sx, 0.75, 0);
    for (const [x, mat] of [[-0.34, clothRedMat], [0.34, clothBlueMat], [0, clayMat]]) {
      const sh = addCyl(g, 0.32, 0.32, 0.09, mat, x, 0.92, 0.25, 12);
      sh.rotation.x = Math.PI / 2;
      addSphere(g, 0.08, ironMat, x, 0.92, 0.31, 8);
    }
    ctx.addCircle(o.x, o.z, 0.7, 1.55);
  }
  function buildArmorStand(o, g) {
    addCyl(g, 0.28, 0.34, 0.1, darkWoodMat, 0, 0.05, 0, 10);
    addCyl(g, 0.05, 0.07, 1.45, poleWoodMat, 0, 0.78, 0, 7);
    addBox(g, 0.58, 0.62, 0.32, ironMat, 0, 1.12, 0);
    addBox(g, 0.95, 0.16, 0.24, ironMat, 0, 1.38, 0);
    addSphere(g, 0.19, greyStoneMat, 0, 1.68, 0, 10);
    addBox(g, 0.28, 0.1, 0.3, ironMat, 0, 1.78, 0);
    ctx.addCircle(o.x, o.z, 0.42, 1.82);
  }
  function buildTrainingDummy(o, g) {
    addCyl(g, 0.06, 0.09, 2.05, poleWoodMat, 0, 1.02, 0, 7);
    addBox(g, 1.25, 0.1, 0.1, darkWoodMat, 0, 1.52, 0);
    addSphere(g, 0.33, canvasMat, 0, 1.22, 0, 10).scale.set(0.85, 1.15, 0.72);
    addSphere(g, 0.2, canvasMat, 0, 1.82, 0, 10);
    for (const sx of [-0.5, 0.5]) addCyl(g, 0.09, 0.12, 0.45, strawMat, sx, 1.35, 0, 7);
    const sh = addCyl(g, 0.26, 0.26, 0.07, clothRedMat, 0.2, 1.25, 0.24, 10); sh.rotation.x = Math.PI / 2;
    ctx.addCircle(o.x, o.z, 0.55, 1.95);
  }
  function buildArcheryTarget(o, g) {
    for (let i = 0; i < 3; i++) {
      const a = i / 3 * Math.PI * 2;
      addBeam(g, Math.cos(a) * 0.42, 0, Math.sin(a) * 0.42, 0, 1.45, 0, 0.08, poleWoodMat);
    }
    const back = addCyl(g, 0.52, 0.52, 0.11, strawMat, 0, 1.25, 0, 16); back.rotation.x = Math.PI / 2;
    const mid = addCyl(g, 0.34, 0.34, 0.13, canvasMat, 0, 1.25, 0.01, 16); mid.rotation.x = Math.PI / 2;
    const bull = addCyl(g, 0.14, 0.14, 0.15, clothRedMat, 0, 1.25, 0.02, 14); bull.rotation.x = Math.PI / 2;
    addBeam(g, 0.1, 1.25, 0.15, 0.12, 1.25, 0.42, 0.025, darkWoodMat);
    ctx.addCircle(o.x, o.z, 0.58, 1.5);
  }
  function buildBrazier(o, g) {
    for (let i = 0; i < 3; i++) {
      const a = i / 3 * Math.PI * 2;
      addBeam(g, 0, 0.9, 0, Math.cos(a) * 0.34, 0.03, Math.sin(a) * 0.34, 0.06, ironMat);
    }
    addCyl(g, 0.34, 0.24, 0.22, ironMat, 0, 1.0, 0, 10);
    addCyl(g, 0.27, 0.27, 0.05, emberMat, 0, 1.12, 0, 10);
    addCone(g, 0.18, 0.42, flameMat, 0, 1.32, 0, 6);
    ctx.addCircle(o.x, o.z, 0.48, 1.12);
  }

  // ---------- props: farm / market ----------
  function buildTrough(o, g) {
    addBox(g, 2.1, 0.62, 0.72, woodPropMat, 0, 0.34, 0);
    addBox(g, 1.86, 0.06, 0.52, waterMat, 0, 0.66, 0, { cast: false });
    for (const sx of [-0.82, 0.82]) addBox(g, 0.16, 0.12, 0.82, darkWoodMat, sx, 0.2, 0);
    ctx.addCircle(o.x, o.z, 1.08, 0.67);
  }
  function buildPlow(o, g) {
    addBox(g, 1.7, 0.12, 0.14, poleWoodMat, 0, 0.48, 0);
    addBeam(g, -0.7, 0.5, 0, -0.95, 0.85, 0, 0.13, darkWoodMat);
    addBeam(g, 0.2, 0.48, 0, 0.45, 0.2, 0.34, 0.14, darkWoodMat);
    addBeam(g, 0.2, 0.48, 0, 0.45, 0.2, -0.34, 0.14, darkWoodMat);
    addBox(g, 0.14, 0.3, 0.68, ironMat, 0.55, 0.22, 0, { rz: 0.4 });
    ctx.addCircle(o.x, o.z, 0.95, 0.62);
  }
  function buildScarecrow(o, g) {
    addCyl(g, 0.06, 0.09, 2.1, poleWoodMat, 0, 1.05, 0, 7);
    addBox(g, 1.25, 0.09, 0.09, darkWoodMat, 0, 1.45, 0);
    addBox(g, 0.7, 0.62, 0.3, clothBlueMat, 0, 1.35, 0);
    addSphere(g, 0.2, canvasMat, 0, 1.84, 0, 9);
    addCone(g, 0.32, 0.28, strawMat, 0, 2.07, 0, 10);
    for (const sx of [-0.55, 0.55]) addCyl(g, 0.07, 0.1, 0.38, strawMat, sx, 1.33, 0, 6);
    ctx.addCircle(o.x, o.z, 0.48, 2.12);
  }
  function buildBeehive(o, g) {
    addBox(g, 0.62, 0.12, 0.62, darkWoodMat, 0, 0.06, 0);
    addCyl(g, 0.29, 0.36, 0.38, strawMat, 0, 0.31, 0, 12);
    addCyl(g, 0.21, 0.29, 0.3, strawMat, 0, 0.65, 0, 12);
    addCone(g, 0.21, 0.26, strawMat, 0, 0.93, 0, 12);
    addCyl(g, 0.07, 0.07, 0.05, capMat, 0, 0.18, 0.34, 8).rotation.x = Math.PI / 2;
    ctx.addCircle(o.x, o.z, 0.42, 1.0);
  }
  function buildHaystack(o, g) {
    addCyl(g, 0.95, 1.3, 1.45, strawMat, 0, 0.72, 0, 14);
    addCone(g, 1.12, 1.25, strawMat, 0, 2.08, 0, 14);
    addCyl(g, 0.04, 0.04, 0.8, poleWoodMat, 0, 2.9, 0, 5);
    const c = ctx.addCircle(o.x, o.z, 1.32, 1.6); c.soft = 0.32;
  }
  function buildQuern(o, g) {
    addCyl(g, 0.42, 0.46, 0.45, greyStoneMat, 0, 0.23, 0, 12);
    addCyl(g, 0.34, 0.38, 0.26, greyStoneMat, 0, 0.58, 0, 12);
    addCyl(g, 0.04, 0.05, 0.55, darkWoodMat, 0.32, 0.68, 0, 6).rotation.z = Math.PI / 2;
    ctx.addCircle(o.x, o.z, 0.48, 0.74);
  }
  function buildMillstone(o, g) {
    const m = addCyl(g, 0.72, 0.72, 0.24, greyStoneMat, 0, 0.14, 0, 16);
    addCyl(g, 0.12, 0.12, 0.28, stoneDarkMat, 0, 0.16, 0, 10);
    addCyl(g, 0.72, 0.72, 0.2, greyStoneMat, 0.7, 0.78, -0.1, 16).rotation.z = Math.PI / 2;
    ctx.addCircle(o.x, o.z, 0.78, 0.3);
  }
  function buildFirewoodPile(o, g) {
    for (let row = 0; row < 3; row++) {
      const n = 4 - row;
      for (let i = 0; i < n; i++) {
        const x = -(n - 1) * 0.18 + i * 0.36;
        const log = addCyl(g, 0.13, 0.15, 1.3, poleWoodMat, x, 0.14 + row * 0.26, 0, 7);
        log.rotation.x = Math.PI / 2;
      }
    }
    ctx.addCircle(o.x, o.z, 0.88, 0.82);
  }
  function buildFishRack(o, g) {
    for (const sx of [-0.5, 0.5]) {
      addBeam(g, sx, 0, -0.45, sx, 1.6, 0, 0.09, poleWoodMat);
      addBeam(g, sx, 1.6, 0, sx, 0, 0.45, 0.08, poleWoodMat);
    }
    addBox(g, 1.25, 0.09, 0.09, darkWoodMat, 0, 1.58, 0);
    for (let i = 0; i < 4; i++) {
      const x = -0.42 + i * 0.28;
      addSphere(g, 0.12, std({ color: 0x8a9694, roughness: 0.8 }), x, 1.26, 0, 7).scale.set(0.65, 1.6, 0.5);
      addCone(g, 0.08, 0.2, std({ color: 0x76827f, roughness: 0.8 }), x, 1.02, 0, 5);
    }
    ctx.addCircle(o.x, o.z, 0.72, 1.62);
  }
  function buildProduceBasket(o, g) {
    addCyl(g, 0.44, 0.34, 0.4, strawMat, 0, 0.2, 0, 10);
    const col = [0xb24b32, 0x71823d, 0xc4a23a, 0x8c503b, 0x6a7f42];
    for (let i = 0; i < 7; i++) {
      const a = i / 7 * Math.PI * 2;
      addSphere(g, 0.11, std({ color: col[i % col.length], roughness: 1 }), Math.cos(a) * 0.21, 0.43, Math.sin(a) * 0.21, 7);
    }
    addSphere(g, 0.12, std({ color: col[0], roughness: 1 }), 0, 0.5, 0, 7);
    ctx.addCircle(o.x, o.z, 0.48, 0.58);
  }
  function buildBreadTray(o, g) {
    addBox(g, 0.85, 0.08, 0.55, darkWoodMat, 0, 0.35, 0);
    for (const sx of [-0.32, 0.32]) addBox(g, 0.1, 0.34, 0.4, poleWoodMat, sx, 0.17, 0);
    for (const [x, z, r] of [[-0.2, 0.05, 0.15], [0.12, -0.06, 0.14], [0.2, 0.1, 0.13]]) {
      addSphere(g, r, std({ color: 0xb98a4f, roughness: 1 }), x, 0.47, z, 8).scale.set(1.2, 0.65, 0.85);
    }
    ctx.addCircle(o.x, o.z, 0.55, 0.6);
  }
  function buildGoodsStack(o, g) {
    addBox(g, 0.85, 0.72, 0.75, woodPropMat, -0.24, 0.36, 0.14);
    addCyl(g, 0.26, 0.32, 0.68, clayMat, 0.42, 0.34, -0.1, 10);
    addCyl(g, 0.16, 0.2, 0.55, clayMat, 0.38, 0.72, -0.05, 8);
    addSphere(g, 0.3, canvasMat, -0.18, 0.92, -0.05, 8).scale.set(0.9, 0.8, 0.85);
    ctx.addCircle(o.x, o.z, 0.92, 0.95);
  }

  // ---------- props: camp ----------
  function buildBedroll(o, g) {
    addBox(g, 1.35, 0.16, 0.65, canvasMat, 0, 0.12, 0);
    const roll = addCyl(g, 0.16, 0.16, 0.62, clothBlueMat, 0.62, 0.26, 0, 10);
    roll.rotation.x = Math.PI / 2;
    addSphere(g, 0.26, canvasMat, -0.45, 0.26, 0.1, 8);
    const c = ctx.addCircle(o.x, o.z, 0.72, 0.44); c.soft = 0.35;
  }

  // ============================================================ INTERIOR KIT BUILDERS
  // Modular interior pieces (phase 2): walls/doorways/windows, loft floor,
  // stairs/ladder, railing, hearth and furniture. All use exact OBB colliders
  // rotated with ry so they line up inside 1-degree-rotated buildings.
  function buildInteriorWall(style, variant = 'solid') {
    return (o, g) => {
      const len = o.len ?? 3.0, h = o.h ?? 2.6, thick = o.thick ?? 0.24;
      const mat = styleWall(style);
      const trim = style === 'timber' ? darkWoodMat : stoneDarkMat;
      const addPiece = (x0, x1, y0, y1) => {
        if (x1 - x0 < 0.03 || y1 - y0 < 0.03) return;
        addBox(g, x1 - x0, y1 - y0, thick, mat, (x0 + x1) / 2, (y0 + y1) / 2, 0);
        addLocalObbCollider(o, (x0 + x1) / 2, 0, x1 - x0, thick, y1, y0);
      };
      if (variant === 'window') {
        const ww = Math.min(0.95, len * 0.34);
        const sill = Math.min(1.05, h * 0.42);
        const top = Math.min(h - 0.3, sill + 0.85);
        addPiece(-len / 2, -ww / 2, 0, h);
        addPiece(ww / 2, len / 2, 0, h);
        addPiece(-ww / 2, ww / 2, 0, sill);
        addPiece(-ww / 2, ww / 2, top, h);
        addBox(g, ww + 0.16, 0.08, thick + 0.06, trim, 0, sill - 0.04, 0, { cast: false });
        addBox(g, ww + 0.16, 0.08, thick + 0.06, trim, 0, top + 0.04, 0, { cast: false });
        addBox(g, 0.08, top - sill, thick + 0.05, trim, 0, (sill + top) / 2, 0, { cast: false });
        return;
      }
      if (variant === 'door' || variant === 'arch') {
        const ow = Math.min(variant === 'arch' ? 1.45 : 1.2, len * 0.46);
        const oh = Math.min(variant === 'arch' ? 2.3 : 2.12, h - 0.22);
        addPiece(-len / 2, -ow / 2, 0, h);
        addPiece(ow / 2, len / 2, 0, h);
        addPiece(-ow / 2, ow / 2, oh, h);
        addBox(g, 0.12, oh, thick + 0.07, trim, -ow / 2 - 0.06, oh / 2, 0, { cast: false });
        addBox(g, 0.12, oh, thick + 0.07, trim, ow / 2 + 0.06, oh / 2, 0, { cast: false });
        addBox(g, ow + 0.24, 0.16, thick + 0.08, trim, 0, oh + 0.08, 0, { cast: false });
        if (variant === 'arch') addBox(g, ow * 0.92, 0.1, thick + 0.06, trim, 0, oh - 0.32, 0, { cast: false });
        return;
      }
      addPiece(-len / 2, len / 2, 0, h);
      addBox(g, len, 0.12, thick + 0.05, trim, 0, 0.12, 0, { cast: false });
    };
  }

  function buildInteriorFloor(o, g, stone = false) {
    const w = o.w ?? 3.0, d = o.d ?? 3.0, th = o.thick ?? 0.18, baseY = o.baseY ?? 2.6;
    const m = addBox(g, w, th, d, stone ? greyStoneMat : brownWoodMat, 0, baseY + th / 2, 0);
    ctx.addGroundPick(m);
    ctx.addCollider(o.x, o.z, w, d, baseY + th, baseY, o.ry || 0);
  }

  function buildInteriorStairs(o, g, ladder = false) {
    const w = o.w ?? (ladder ? 0.9 : 1.2);
    const len = o.len ?? (ladder ? 1.25 : 3.0);
    const height = o.height ?? 2.4;
    const steps = Math.max(2, Math.min(24, Math.round(o.steps ?? 8)));
    const stepH = height / steps;
    const stepD = len / steps;
    if (ladder) {
      for (const sx of [-w / 2, w / 2]) addBeam(g, sx, 0, -len / 2, sx, height, len / 2, 0.09, poleWoodMat);
      for (let i = 0; i < steps; i++) {
        const top = (i + 1) * stepH;
        const z = -len / 2 + (i + 0.5) * stepD;
        addBox(g, w, 0.07, 0.1, woodPropMat, 0, top, z);
        addLocalObbCollider(o, 0, z, w, stepD, top, 0);
      }
    } else {
      for (let i = 0; i < steps; i++) {
        const top = (i + 1) * stepH;
        const z = -len / 2 + (i + 0.5) * stepD;
        addBox(g, w, top, stepD, i % 2 ? brownWoodMat : woodPropMat, 0, top / 2, z);
        addLocalObbCollider(o, 0, z, w, stepD, top, 0);
      }
      for (const sx of [-w / 2 - 0.05, w / 2 + 0.05]) {
        addBeam(g, sx, 0.12, -len / 2, sx, height - 0.05, len / 2, 0.1, darkWoodMat);
      }
    }
  }

  function buildInteriorRailing(o, g) {
    const len = o.len ?? 2.4, h = o.h ?? 1.0;
    const mat = o.stone ? greyStoneMat : darkWoodMat;
    addBox(g, len, 0.1, 0.14, mat, 0, h - 0.05, 0);
    addBox(g, len, 0.08, 0.1, mat, 0, 0.35, 0);
    const n = Math.max(2, Math.round(len / 0.75) + 1);
    for (let i = 0; i < n; i++) {
      const x = -len / 2 + i * (len / (n - 1));
      addBox(g, 0.12, h, 0.14, mat, x, h / 2, 0);
    }
    ctx.addCollider(o.x, o.z, len, 0.18, h, 0, o.ry || 0);
  }

  function buildInteriorHearth(o, g) {
    const w = o.w ?? 1.8, d = o.d ?? 0.8, h = o.h ?? 2.35;
    const stoneM = styleWall('stone');
    addBox(g, w, h, d, stoneM, 0, h / 2, 0);
    addBox(g, w + 0.14, 0.14, d + 0.18, stoneDarkMat, 0, h + 0.05, 0, { cast: false });
    addBox(g, w * 0.52, h * 0.5, 0.12, capMat, 0, h * 0.29, d / 2 + 0.02, { cast: false });
    addBox(g, w * 0.46, 0.08, 0.24, emberMat, 0, 0.2, d / 2 + 0.06, { cast: false });
    addCone(g, w * 0.13, 0.34, flameMat, 0, 0.42, d / 2 + 0.04, 6);
    addBox(g, w * 0.72, 0.13, 0.3, darkWoodMat, 0, h * 0.55, d / 2 + 0.08, { cast: false });
    ctx.addCollider(o.x, o.z, w + 0.14, d + 0.16, h + 0.12, 0, o.ry || 0);
  }

  function buildInteriorBed(o, g) {
    const w = o.w ?? 1.15, d = o.d ?? 2.15;
    addBox(g, w, 0.28, d, brownWoodMat, 0, 0.24, 0);
    addBox(g, w - 0.12, 0.24, d - 0.16, canvasMat, 0, 0.5, 0);
    addBox(g, w - 0.16, 0.09, d * 0.55, clothRedMat, 0, 0.63, d * 0.19, { cast: false });
    addBox(g, w * 0.72, 0.16, 0.42, canvasMat, 0, 0.67, -d / 2 + 0.35, { cast: false });
    addBox(g, w, 0.9, 0.12, darkWoodMat, 0, 0.55, -d / 2 + 0.05);
    addBox(g, w, 0.5, 0.1, darkWoodMat, 0, 0.55, d / 2 - 0.05);
    const c = ctx.addCollider(o.x, o.z, w, d, 0.68, 0, o.ry || 0); c.soft = 0.38;
  }

  function buildInteriorLongTable(o, g) {
    const w = o.w ?? 2.4, d = o.d ?? 1.0;
    addBox(g, w, 0.12, d, darkWoodMat, 0, 0.88, 0);
    for (const sx of [-w * 0.4, w * 0.4]) for (const sz of [-d * 0.34, d * 0.34]) {
      addBox(g, 0.12, 0.82, 0.12, poleWoodMat, sx, 0.41, sz);
    }
    addBox(g, w * 0.78, 0.08, 0.14, poleWoodMat, 0, 0.3, 0);
    addBox(g, 0.28, 0.06, 0.28, canvasMat, -w * 0.2, 0.97, 0, { cast: false });
    addCyl(g, 0.08, 0.1, 0.22, clayMat, w * 0.22, 1.06, 0.08, 8);
    ctx.addCollider(o.x, o.z, w, d, 0.94, 0, o.ry || 0);
  }

  function buildInteriorBench(o, g) {
    const w = o.w ?? 1.8, d = o.d ?? 0.46;
    addBox(g, w, 0.12, d, woodPropMat, 0, 0.48, 0);
    for (const sx of [-w * 0.36, w * 0.36]) for (const sz of [-d * 0.3, d * 0.3]) {
      addBox(g, 0.12, 0.44, 0.12, darkWoodMat, sx, 0.22, sz);
    }
    ctx.addCollider(o.x, o.z, w, d, 0.54, 0, o.ry || 0);
  }

  function buildInteriorStool(o, g) {
    const w = o.w ?? 0.48, d = o.d ?? 0.48;
    addCyl(g, w * 0.5, w * 0.44, 0.1, woodPropMat, 0, 0.48, 0, 10);
    for (const sx of [-0.15, 0.15]) for (const sz of [-0.15, 0.15]) addBox(g, 0.08, 0.44, 0.08, darkWoodMat, sx, 0.22, sz);
    ctx.addCircle(o.x, o.z, Math.max(w, d) * 0.52, 0.53);
  }

  function buildInteriorCupboard(o, g) {
    const w = o.w ?? 1.3, d = o.d ?? 0.56, h = o.h ?? 2.05;
    addBox(g, w, h, d, brownWoodMat, 0, h / 2, 0);
    addBox(g, w * 0.42, h * 0.78, 0.06, darkWoodMat, -w * 0.24, h * 0.52, d / 2 + 0.035, { cast: false });
    addBox(g, w * 0.42, h * 0.78, 0.06, darkWoodMat, w * 0.24, h * 0.52, d / 2 + 0.035, { cast: false });
    addBox(g, 0.06, 0.28, 0.06, ironMat, -0.05, h * 0.52, d / 2 + 0.08, { cast: false });
    addBox(g, 0.06, 0.28, 0.06, ironMat, 0.05, h * 0.52, d / 2 + 0.08, { cast: false });
    addBox(g, w + 0.08, 0.1, d + 0.08, darkWoodMat, 0, h + 0.05, 0, { cast: false });
    ctx.addCollider(o.x, o.z, w + 0.08, d + 0.06, h + 0.1, 0, o.ry || 0);
  }

  function buildInteriorBarrelShelf(o, g) {
    const w = o.w ?? 1.65, d = o.d ?? 0.56, h = o.h ?? 1.8;
    for (const sx of [-w / 2, w / 2]) addBox(g, 0.12, h, d, poleWoodMat, sx, h / 2, 0);
    for (const y of [0.18, 0.86, h - 0.04]) addBox(g, w, 0.11, d, darkWoodMat, 0, y, 0);
    for (const [x, r, sc] of [[-0.48, 0.24, 0.8], [0.38, 0.22, 0.72]]) {
      addCyl(g, r, r * 0.92, 0.58 * sc, woodPropMat, x, 0.96 + 0.29 * sc, 0, 10);
    }
    addBox(g, w, 0.1, d, woodPropMat, 0, h - 0.06, 0);
    ctx.addCollider(o.x, o.z, w, d, h, 0, o.ry || 0);
  }

  function buildInteriorCellarHatch(o, g) {
    const w = o.w ?? 1.35, d = o.d ?? 1.35;
    addBox(g, w, 0.12, d, brownWoodMat, 0, 0.14, 0);
    addBox(g, w + 0.16, 0.08, 0.16, darkWoodMat, 0, 0.2, -d / 2);
    addBox(g, w + 0.16, 0.08, 0.16, darkWoodMat, 0, 0.2, d / 2);
    addBox(g, 0.16, 0.08, d + 0.16, darkWoodMat, -w / 2, 0.2, 0);
    addBox(g, 0.16, 0.08, d + 0.16, darkWoodMat, w / 2, 0.2, 0);
    for (const x of [-w * 0.28, w * 0.28]) addBox(g, 0.07, 0.06, d, ironMat, x, 0.22, 0, { cast: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.03, 6, 14), ironMat);
    ring.rotation.x = Math.PI / 2; ring.position.set(0, 0.24, 0); g.add(ring);
    ctx.addCollider(o.x, o.z, w + 0.16, d + 0.16, 0.23, 0, o.ry || 0);
  }

  // ============================================================ MODULAR TUNNEL KIT
  // Earth-covered masonry galleries that cut holes in the terrain heightfield
  // (ctx.addTerrainOpening) and provide their own floor/walls/ceiling colliders.
  const tunnelEarthMat = std({ color: 0x566147, roughness: 1 });
  const tunnelStoneMat = std({ color: 0x86837b, roughness: 1 });
  const tunnelInnerMat = std({ color: 0x969184, roughness: 0.95, emissive: 0x2b261d, emissiveIntensity: 0.45 });
  const tunnelFloorMat = std({ color: 0x7e796e, roughness: 1, emissive: 0x1c1914, emissiveIntensity: 0.35 });
  const tunnelLampMat = std({ color: 0xffd28a, emissive: 0xffa64a, emissiveIntensity: 1.5, roughness: 0.6 });

  function tunnelDims(o) {
    const w = o.w ?? 3.2, d = o.d ?? w, h = o.h ?? 2.8;
    const wallT = 0.42, floorT = 0.16, roofT = 0.34, capT = 0.28, cover = 0.7;
    const outerW = w + wallT * 2, outerD = d + wallT * 2;
    const clearTop = floorT + h;
    const totalH = clearTop + roofT + capT;
    return { w, d, h, wallT, floorT, roofT, capT, cover, outerW, outerD, clearTop, totalH };
  }

  function buildTunnelStraight(o, g, portal = false) {
    const dim = tunnelDims(o);
    const { w, h, len: rawLen, wallT, floorT, roofT, capT, cover, outerW, clearTop, totalH } = { ...dim, len: o.len ?? 6 };
    const len = rawLen;
    // exterior earth/berm shell (covers the ragged heightfield opening)
    addBox(g, outerW + cover * 2, capT, len + cover * 2, tunnelEarthMat, 0, clearTop + roofT + capT / 2, 0);
    for (const sx of [-1, 1]) {
      addBox(g, cover, totalH, len + cover * 2, tunnelEarthMat, sx * (outerW / 2 + cover / 2), totalH / 2, 0);
    }
    // floor
    const floorMesh = addBox(g, outerW, floorT, len, tunnelFloorMat, 0, floorT / 2, 0);
    ctx.addGroundPick(floorMesh);
    addLocalObbCollider(o, 0, 0, outerW, len, floorT, 0);
    // interior side walls
    for (const sx of [-1, 1]) {
      const x = sx * (w / 2 + wallT / 2);
      addBox(g, wallT, h, len, tunnelInnerMat, x, floorT + h / 2, 0);
      addLocalObbCollider(o, x, 0, wallT, len, clearTop, 0);
      addBox(g, wallT * 0.55, 0.28, len, tunnelStoneMat, sx * (outerW / 2 + 0.02), 0.14, 0, { cast: false });
    }
    // small emissive lantern strips along the walls so tunnels stay readable
    for (const sx of [-1, 1]) for (const lz of [-len * 0.28, len * 0.28]) {
      addBox(g, 0.1, 0.22, 0.3, tunnelLampMat, sx * (w / 2 - 0.07), floorT + 1.85, lz, { cast: false });
      addBox(g, 0.06, 0.08, 0.44, ironMat, sx * (w / 2 - 0.11), floorT + 1.98, lz, { cast: false });
    }
    // ceiling slab
    addBox(g, outerW, roofT, len, tunnelInnerMat, 0, clearTop + roofT / 2, 0);
    // ceiling + earth cap overhead collider, plus berm side colliders
    addLocalObbCollider(o, 0, 0, outerW + cover * 2, len + cover * 2, totalH, clearTop);
    for (const sx of [-1, 1]) {
      addLocalObbCollider(o, sx * (outerW / 2 + cover / 2), 0, cover, len + cover * 2, totalH, 0);
    }
    if (portal) {
      const zFace = len / 2 + 0.2;
      const pillarW = 0.8, pillarX = w / 2 + pillarW / 2 - 0.02;
      for (const sx of [-1, 1]) {
        addBox(g, pillarW, totalH + 0.25, 0.8, tunnelStoneMat, sx * pillarX, (totalH + 0.25) / 2, zFace);
        addBox(g, pillarW + 0.18, 0.22, 0.95, stoneDarkMat, sx * pillarX, totalH + 0.3, zFace, { cast: false });
        addLocalObbCollider(o, sx * pillarX, zFace, pillarW, 0.8, totalH + 0.25, 0);
      }
      addBox(g, w + pillarW * 2 + 0.8, 0.72, 0.9, tunnelStoneMat, 0, clearTop + 0.34, zFace);
      addBox(g, w + pillarW * 2 + 1.0, 0.16, 1.05, stoneDarkMat, 0, clearTop + 0.73, zFace, { cast: false });
      addLocalObbCollider(o, 0, zFace, w + pillarW * 2 + 0.8, 0.9, totalH + 0.1, clearTop);
    }
    ctx.addTerrainOpening(o.x, o.z, outerW, len, o.ry || 0);
  }

  function buildTunnelCorner(o, g) {
    const dim = tunnelDims(o);
    const { w, h, wallT, floorT, roofT, capT, cover, outerW, clearTop, totalH } = dim;
    addBox(g, outerW + cover * 2, capT, outerW + cover * 2, tunnelEarthMat, 0, clearTop + roofT + capT / 2, 0);
    addBox(g, cover, totalH, outerW + cover * 2, tunnelEarthMat, -(outerW / 2 + cover / 2), totalH / 2, 0);
    addBox(g, outerW + cover * 2, totalH, cover, tunnelEarthMat, 0, totalH / 2, -(outerW / 2 + cover / 2));
    const floorMesh = addBox(g, outerW, floorT, outerW, tunnelFloorMat, 0, floorT / 2, 0);
    ctx.addGroundPick(floorMesh);
    addLocalObbCollider(o, 0, 0, outerW, outerW, floorT, 0);
    // closed sides: -X and -Z; open toward +X and +Z
    const wx = -(w / 2 + wallT / 2), wz = -(w / 2 + wallT / 2);
    addBox(g, wallT, h, outerW, tunnelInnerMat, wx, floorT + h / 2, 0);
    addLocalObbCollider(o, wx, 0, wallT, outerW, clearTop, 0);
    addBox(g, outerW, h, wallT, tunnelInnerMat, 0, floorT + h / 2, wz);
    addLocalObbCollider(o, 0, wz, outerW, wallT, clearTop, 0);
    addBox(g, outerW, roofT, outerW, tunnelInnerMat, 0, clearTop + roofT / 2, 0);
    addBox(g, 0.12, 0.24, 0.12, tunnelLampMat, -w / 2 + 0.08, floorT + 1.85, w / 2 - 0.08, { cast: false });
    addLocalObbCollider(o, 0, 0, outerW + cover * 2, outerW + cover * 2, totalH, clearTop);
    addLocalObbCollider(o, -(outerW / 2 + cover / 2), 0, cover, outerW + cover * 2, totalH, 0);
    addLocalObbCollider(o, 0, -(outerW / 2 + cover / 2), outerW + cover * 2, cover, totalH, 0);
    ctx.addTerrainOpening(o.x, o.z, outerW, outerW, o.ry || 0);
  }

  function buildTunnelJunction(o, g) {
    const dim = tunnelDims(o);
    const { d, w, h, wallT, floorT, roofT, capT, cover, outerW, outerD, clearTop, totalH } = dim;
    addBox(g, outerW + cover * 2, capT, outerD + cover * 2, tunnelEarthMat, 0, clearTop + roofT + capT / 2, 0);
    const floorMesh = addBox(g, outerW, floorT, outerD, tunnelFloorMat, 0, floorT / 2, 0);
    ctx.addGroundPick(floorMesh);
    addLocalObbCollider(o, 0, 0, outerW, outerD, floorT, 0);
    // corner piers (open on all four sides)
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const px = sx * (outerW / 2 - wallT / 2);
      const pz = sz * (outerD / 2 - wallT / 2);
      addBox(g, wallT, h, wallT, tunnelInnerMat, px, floorT + h / 2, pz);
      addLocalObbCollider(o, px, pz, wallT, wallT, clearTop, 0);
      addBox(g, wallT + 0.2, totalH - clearTop, wallT + 0.2, tunnelStoneMat, px, clearTop + (totalH - clearTop) / 2, pz, { cast: false });
    }
    addBox(g, outerW, roofT, outerD, tunnelInnerMat, 0, clearTop + roofT / 2, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      addBox(g, 0.12, 0.22, 0.12, tunnelLampMat, sx * (w / 2 - 0.04), floorT + 1.85, sz * (d / 2 - 0.04), { cast: false });
    }
    addLocalObbCollider(o, 0, 0, outerW + cover * 2, outerD + cover * 2, totalH, clearTop);
    ctx.addTerrainOpening(o.x, o.z, outerW, outerD, o.ry || 0);
  }

  function buildTunnelSlope(o, g, portal = false) {
    const dim = tunnelDims(o);
    const w = dim.w, h = dim.h, wallT = dim.wallT, floorT = dim.floorT, roofT = dim.roofT;
    const capT = dim.capT, cover = dim.cover;
    const len = o.len ?? 6.0;
    const drop = Math.max(0.5, Math.min(12, o.drop ?? 2.8));
    const steps = Math.max(Math.ceil(drop / 0.48) + 1, Math.min(24, Math.round(o.steps ?? 8)));
    const outerW = dim.outerW;
    const clearTop = dim.clearTop;
    const totalH = dim.totalH;
    const stepD = len / steps;
    const stepH = drop / (steps - 1);
    // high end at +Z (shift 0), low end at -Z (floor shifted by -drop)
    for (let i = 0; i < steps; i++) {
      const shift = -drop * (i / (steps - 1));
      const zc = len / 2 - (i + 0.5) * stepD;
      const floorTop = shift + floorT;
      const clear = shift + clearTop;
      const top = shift + totalH;
      // solid stepped floor (filled down below the lowest step so no gaps/void show)
      const stepBottom = -drop - 0.6;
      const stepHgt = floorTop - stepBottom;
      const floorMesh = addBox(g, outerW, stepHgt, stepD + 0.015, tunnelFloorMat, 0, (floorTop + stepBottom) / 2, zc);
      ctx.addGroundPick(floorMesh);
      const stepFloorCol = addLocalObbCollider(o, 0, zc, outerW, stepD + 0.015, floorTop, stepBottom);
      stepFloorCol.navFloor = true;   // walkable ramp, not a flow obstacle
      stepFloorCol.navRamp = true;    // connects surface <-> tunnel navigation layers
      // inner side walls + colliders
      for (const sx of [-1, 1]) {
        const x = sx * (w / 2 + wallT / 2);
        addBox(g, wallT, h, stepD + 0.015, tunnelInnerMat, x, floorTop + h / 2, zc);
        addLocalObbCollider(o, x, zc, wallT, stepD + 0.015, clear, floorTop);
        // exterior earth berm skirts
        const bx = sx * (outerW / 2 + cover / 2);
        addBox(g, cover, totalH, stepD + 0.015, tunnelEarthMat, bx, shift + totalH / 2, zc);
        addLocalObbCollider(o, bx, zc, cover, stepD + 0.015, top, shift);
      }
      // ceiling slab + earth cap
      addBox(g, outerW, roofT, stepD + 0.015, tunnelInnerMat, 0, clear + roofT / 2, zc);
      addBox(g, outerW + cover * 2, capT, stepD + 0.015, tunnelEarthMat, 0, clear + roofT + capT / 2, zc);
      addLocalObbCollider(o, 0, zc, outerW + cover * 2, stepD + 0.015, top, clear);
      // warm lantern every couple of steps on alternating walls
      if (i % 2 === 0) {
        const sx = i % 4 === 0 ? -1 : 1;
        addBox(g, 0.1, 0.22, 0.3, tunnelLampMat, sx * (w / 2 - 0.07), floorTop + 1.85, zc, { cast: false });
        addBox(g, 0.06, 0.08, 0.44, ironMat, sx * (w / 2 - 0.11), floorTop + 1.98, zc, { cast: false });
      }
    }
    if (portal) {
      // surface arch facade at the high (+Z) end
      const zFace = len / 2 + 0.2;
      const pillarW = 0.8, pillarX = w / 2 + pillarW / 2 - 0.02;
      for (const sx of [-1, 1]) {
        addBox(g, pillarW, totalH + 0.25, 0.8, tunnelStoneMat, sx * pillarX, (totalH + 0.25) / 2, zFace);
        addBox(g, pillarW + 0.18, 0.22, 0.95, stoneDarkMat, sx * pillarX, totalH + 0.3, zFace, { cast: false });
        addLocalObbCollider(o, sx * pillarX, zFace, pillarW, 0.8, totalH + 0.25, 0);
      }
      addBox(g, w + pillarW * 2 + 0.8, 0.72, 0.9, tunnelStoneMat, 0, clearTop + 0.34, zFace);
      addBox(g, w + pillarW * 2 + 1.0, 0.16, 1.05, stoneDarkMat, 0, clearTop + 0.73, zFace, { cast: false });
      addLocalObbCollider(o, 0, zFace, w + pillarW * 2 + 0.8, 0.9, totalH + 0.1, clearTop);
    }
    ctx.addTerrainOpening(o.x, o.z, outerW, len, o.ry || 0);
  }

  function buildTunnelSupport(o, g) {
    const w = o.w ?? 3.0, h = o.h ?? 2.6;
    for (const sx of [-1, 1]) {
      addBox(g, 0.24, h, 0.24, darkWoodMat, sx * w / 2, h / 2, 0);
      addLocalObbCollider(o, sx * w / 2, 0, 0.28, 0.28, h, 0);
    }
    addBox(g, w + 0.5, 0.24, 0.28, darkWoodMat, 0, h + 0.12, 0);
    addBox(g, w + 0.1, 0.16, 0.2, poleWoodMat, 0, h - 0.12, 0.04, { cast: false });
    addLocalObbCollider(o, 0, 0, w + 0.5, 0.32, h + 0.24, h);
    addBox(g, 0.12, 0.9, 0.12, poleWoodMat, w / 2 + 0.18, h - 0.45, 0, { rz: -0.55, cast: false });
  }

  // ============================================================ CATALOG TREE
  const tree = {
    buildings: {
      label: 'Buildings',
      children: {
        house: {
          label: 'Houses',
          children: {
            timber: leaf('buildings.house.timber', 'Timber-framed house', { w: 8, d: 6, h: 3.9, roofH: 1.7 }, houseBuilder('timber')),
            stone: leaf('buildings.house.stone', 'Stone house', { w: 8, d: 6, h: 3.5, roofH: 1.5 }, houseBuilder('stone')),
            wood: leaf('buildings.house.wood', 'Wooden house', { w: 6, d: 5, h: 3.1, roofH: 1.3 }, houseBuilder('wood')),
            stone2: leaf('buildings.house.stone2', 'Weathered stone house', { w: 8, d: 5, h: 3.6, roofH: 1.6 }, houseBuilder('stone2')),
            longhouse: leaf('buildings.house.longhouse', 'Longhouse (wide thatched hall)', { w: 9, d: 5.2, h: 2.8, roofH: 1.8 }, houseBuilder('timber')),
            townhouse: leaf('buildings.house.townhouse', 'Townhouse (narrow, tall)', { w: 4.6, d: 7, h: 5.4, roofH: 2.2 }, houseBuilder('brick')),
            manor: leaf('buildings.house.manor', 'Manor house', { w: 10, d: 7.5, h: 4.8, roofH: 2.2 }, houseBuilder('stone')),
            hovel: leaf('buildings.house.hovel', 'Peasant hovel', { w: 4.2, d: 3.5, h: 2.2, roofH: 1.2 }, houseBuilder('wood')),
            cottage: leaf('buildings.house.cottage', 'Thatched cottage', { w: 5.2, d: 4.2, h: 2.5, roofH: 1.6 }, houseBuilder('daub')),
          },
        },
        church: {
          label: 'Churches & Abbeys',
          children: {
            nave: leaf('buildings.church.nave', 'Church nave', { w: 7, d: 5, h: 6, roofH: 2.2 }, churchBuilder('church')),
            tower: leaf('buildings.church.tower', 'Church tower (flat climbable top)', { w: 1.9, d: 1.9, h: 8.2 }, towerBuilder('church')),
            chapel: leaf('buildings.church.chapel', 'Small chapel', { w: 5, d: 7, h: 4.2, roofH: 1.8 }, churchBuilder('church')),
            parish: leaf('buildings.church.parish', 'Parish church (large nave)', { w: 9, d: 16, h: 7.2, roofH: 3.0 }, churchBuilder('church')),
            cathedral: leaf('buildings.church.cathedral', 'Cathedral', { w: 14, d: 24, h: 10.5, roofH: 4.4 }, churchBuilder('church')),
            abbey: leaf('buildings.church.abbey', 'Abbey church', { w: 11, d: 21, h: 8.8, roofH: 3.6 }, churchBuilder('monastery')),
            monastery: leaf('buildings.church.monastery', 'Monastery', { w: 10, d: 16, h: 6.2, roofH: 2.4 }, churchBuilder('monastery')),
            bellTower: leaf('buildings.church.bellTower', 'Bell tower (flat top)', { w: 3.0, d: 3.0, h: 11.5 }, towerBuilder('church')),
            tallTower: leaf('buildings.church.tallTower', 'Tall church tower (flat top)', { w: 4, d: 4, h: 14.5 }, towerBuilder('church')),
          },
        },
        castle: {
          label: 'Castles',
          children: {
            keep: leaf('buildings.castle.keep', 'Castle keep', { w: 12, d: 10, h: 6.5, roofH: 2.8 }, houseBuilder('castle')),
            greatHall: leaf('buildings.castle.greatHall', 'Castle great hall', { w: 14, d: 8, h: 5.4, roofH: 2.7 }, houseBuilder('castle')),
            tower: leaf('buildings.castle.tower', 'Castle tower (flat top)', { w: 4.4, d: 4.4, h: 10.5 }, towerBuilder('castle')),
            cornerTower: leaf('buildings.castle.cornerTower', 'Castle corner tower (flat top)', { w: 3.6, d: 3.6, h: 8.4 }, towerBuilder('castle')),
            barbican: leaf('buildings.castle.barbican', 'Castle barbican hall', { w: 9, d: 6, h: 5.2, roofH: 2.2 }, houseBuilder('castle')),
          },
        },
        civic: {
          label: 'Civic & Craft Buildings',
          children: {
            tavern: leaf('buildings.tavern', 'Tavern', { w: 8, d: 6, h: 4.1, roofH: 1.8 }, houseBuilder('tavern')),
            townHall: leaf('buildings.civic.townHall', 'Town hall / Town Center', { w: 12, d: 8, h: 5.5, roofH: 2.6 }, chimneyHouseBuilder('civic')),
            guildhall: leaf('buildings.civic.guildhall', 'Guildhall', { w: 9, d: 7, h: 5, roofH: 2.2 }, houseBuilder('brick')),
            blacksmith: leaf('buildings.civic.blacksmith', 'Blacksmith (forge chimney)', { w: 6, d: 5, h: 3.2, roofH: 1.6 }, chimneyHouseBuilder('stone2')),
            university: leaf('buildings.civic.university', 'University / scriptorium', { w: 11, d: 8, h: 6, roofH: 2.4 }, houseBuilder('stone')),
            bathhouse: leaf('buildings.civic.bathhouse', 'Bathhouse', { w: 8, d: 6, h: 3.8, roofH: 1.8 }, houseBuilder('brick')),
          },
        },
        market: {
          label: 'Market Buildings',
          children: {
            hall: leaf('buildings.market.hall', 'Market hall', { w: 11, d: 7, h: 4.8, roofH: 2.2 }, houseBuilder('market')),
            granary: leaf('buildings.market.granary', 'Town granary', { w: 7, d: 5, h: 4.2, roofH: 1.8 }, houseBuilder('timber')),
            exchange: leaf('buildings.market.exchange', 'Merchant exchange', { w: 9, d: 6.5, h: 5, roofH: 2 }, houseBuilder('market')),
          },
        },
        military: {
          label: 'Military Buildings',
          children: {
            barracks: leaf('buildings.military.barracks', 'Barracks', { w: 11, d: 6, h: 3.8, roofH: 1.8 }, houseBuilder('military')),
            archeryRange: leaf('buildings.military.archeryRange', 'Archery range', { w: 12, d: 5, h: 3, roofH: 1.4 }, houseBuilder('wood')),
            stable: leaf('buildings.military.stable', 'Stable', { w: 10, d: 6, h: 3.2, roofH: 1.6 }, houseBuilder('timber')),
            siegeWorkshop: leaf('buildings.military.siegeWorkshop', 'Siege workshop', { w: 11, d: 8, h: 4.2, roofH: 1.9 }, houseBuilder('wood')),
            guardhouse: leaf('buildings.military.guardhouse', 'Guardhouse', { w: 6, d: 5, h: 4, roofH: 1.8 }, houseBuilder('military')),
            armory: leaf('buildings.military.armory', 'Armory', { w: 7, d: 5, h: 3.9, roofH: 1.6 }, houseBuilder('castle')),
          },
        },
        farm: {
          label: 'Farm Buildings',
          children: {
            farmhouse: leaf('buildings.farm.farmhouse', 'Farmhouse', { w: 7, d: 5, h: 3, roofH: 1.6 }, chimneyHouseBuilder('daub')),
            barn: leaf('buildings.farm.barn', 'Barn', { w: 9, d: 6, h: 3.8, roofH: 2.2 }, houseBuilder('farm')),
            silo: leaf('buildings.farm.silo', 'Grain silo (flat top)', { w: 3.4, d: 3.4, h: 5 }, towerBuilder('farm')),
            windmill: leaf('buildings.farm.windmill', 'Windmill', { r: 2.2, h: 6.4 }, buildWindmill),
            dovecote: leaf('buildings.farm.dovecote', 'Dovecote (flat top)', { w: 3, d: 3, h: 5.4 }, towerBuilder('farm')),
          },
        },
        wonder: {
          label: 'Wonders',
          children: {
            monument: leaf('buildings.wonder.monument', 'Wonder — great cathedral-monument', { w: 18, d: 14, h: 8.5, roofH: 4.2 }, churchBuilder('church')),
          },
        },
        renaissance: {
          label: 'Hanseatic / Baltic (1600s-1700s)',
          children: {
            canalHouse: leaf('buildings.renaissance.canalHouse', 'Hanseatic stepped-gable canal house', { w: 9.5, d: 5.5, h: 7.4, roofH: 2.6, tone: 'brick' }, (o, g) => buildHansaHouse(o, g, { steppedGables: true })),
            warehouse: leaf('buildings.renaissance.warehouse', 'Hanseatic harbor warehouse (Pakhuis / Speicher)', { w: 11.0, d: 7.5, h: 8.6, roofH: 2.8, tone: 'brick' }, (o, g) => buildHansaHouse(o, g, { steppedGables: true, warehouse: true })),
            weighHouse: leaf('buildings.renaissance.weighHouse', 'Weigh House / Hanseatic Kontor (copper cupola)', { w: 13.0, d: 10.0, h: 6.6, roofH: 2.8, tone: 'brick' }, (o, g) => buildHansaHouse(o, g, { steppedGables: true, cupola: true })),
            palaceWing: leaf('buildings.renaissance.palaceWing', 'Baltic Renaissance citadel palace wing (copper roof)', { w: 16.0, d: 9.0, h: 7.6, roofH: 3.2, tone: 'brick' }, (o, g) => buildHansaHouse(o, g, { steppedGables: true, copperRoof: true })),
            onionChapel: leaf('buildings.renaissance.onionChapel', 'Baltic / Russian trading chapel (onion dome)', { w: 7.8, d: 7.8, h: 5.4, roofH: 1.8, tone: 'cream' }, (o, g) => buildHansaHouse(o, g, { steppedGables: false, onionDome: true })),
          },
        },
      },
    },
    structures: {
      label: 'Structures',
      children: {
        path: {
          label: 'Linear Paths',
          children: {
            wall: leaf(
              'structures.path.wall',
              'Wall path (polyline — swap stone / battlement / palisade / quay / fence)',
              { style: 'stone', points: [[-6, 0], [0, 0], [6, 4]], closed: false, cornerPosts: true },
              buildWallPath,
            ),
          },
        },
        fortification: {
          label: 'Fortifications',
          children: {
            wall: leaf('structures.fortification.wall', 'Stone wall segment (climbable top)', { len: 10, h: 2.3, axis: 'x' }, buildWall),
            gate: leaf('structures.fortification.gate', 'Gate (walk under lintel, climb posts)', {}, buildGate),
            palisadeWall: leaf('structures.fortification.palisadeWall', 'Palisade wall (sharpened logs)', { len: 10, h: 2.2, axis: 'x' }, buildPalisadeWall),
            palisadeGate: leaf('structures.fortification.palisadeGate', 'Palisade gate', {}, buildPalisadeGate),
            gatehouse: leaf('structures.fortification.gatehouse', 'Castle gatehouse (twin towers, walk-under arch)', { h: 6.4 }, buildGatehouse),
            roundTower: leaf('structures.fortification.roundTower', 'Stone round tower (flat top)', { r: 2.1, h: 6.5 }, buildRoundTower),
            watchtower: leaf('structures.fortification.watchtower', 'Wooden watchtower (flat platform)', { h: 4.6 }, buildWatchtower),
            drawbridge: leaf('structures.fortification.drawbridge', 'Drawbridge deck with chains', { len: 4.2, width: 2.6 }, buildDrawbridge),
            pier: leaf('structures.fortification.pier', 'Timber pier / canal bridge deck', { len: 8.0, width: 2.8, h: 0.22, rails: false }, buildPier),
            quayWall: leaf('structures.fortification.quayWall', 'Stone harbor / canal quay embankment', { len: 12.0, h: 1.1, thick: 1.4, bollards: true }, buildQuayWall),
            barricade: leaf('structures.fortification.barricade', 'Cheval-de-frise barricade', { len: 3.2 }, buildBarricade),
            ruinedWall: leaf('structures.fortification.ruinedWall', 'Ruined stone wall run', { len: 6, h: 2.2, axis: 'x' }, buildRuinedWall),
          },
        },
        market: {
          label: 'Market Square',
          children: {
            well: leaf('structures.market.well', 'Well (standable rim)', {}, buildWell),
            stall: leaf('structures.market.stall', 'Market stall (climbable awning)', { ry: 0, tone: 'red' }, buildStall),
            cart: leaf('structures.market.cart', 'Hand cart (standable)', { ry: -0.55 }, buildCart),
            table: leaf('structures.market.table', 'Tavern table (standable)', { ry: 0 }, buildTable),
            cross: leaf('structures.market.cross', 'Market cross (stepped plinth)', {}, buildMarketCross),
            fountain: leaf('structures.market.fountain', 'Stone fountain', { r: 1.35 }, buildFountain),
          },
        },
        civic: {
          label: 'Civic / Punishment',
          children: {
            gallows: leaf('structures.civic.gallows', 'Gallows (climbable platform)', {}, buildGallows),
            stocks: leaf('structures.civic.stocks', 'Foot stocks', {}, buildStocks),
            pillory: leaf('structures.civic.pillory', 'Standing pillory', {}, buildPillory),
            executionBlock: leaf('structures.civic.executionBlock', 'Executioner\'s block & axe', {}, buildExecutionBlock),
            bellFrame: leaf('structures.civic.bellFrame', 'Town bell frame', {}, buildBellFrame),
            gibbet: leaf('structures.civic.gibbet', 'Gibbet with iron cage', {}, buildGibbet),
          },
        },
        yard: {
          label: 'Churchyard',
          children: {
            fence: leaf('structures.yard.fence', 'Fence run', { x1: 0, z1: 0, x2: 4, z2: 0 }, buildFence),
            gravestone: leaf('structures.yard.gravestone', 'Gravestone slab (hop platform)', {}, buildGravestone),
            crypt: leaf('structures.yard.crypt', 'Stone crypt / mausoleum', {}, buildCrypt),
            graveCross: leaf('structures.yard.graveCross', 'Wooden grave cross', {}, buildGraveCross),
          },
        },
        poles: {
          label: 'Poles & Signs',
          children: {
            lampPost: leaf('structures.poles.lampPost', 'Lamp post (climbable pole)', {}, buildLampPost),
            torchPost: leaf('structures.poles.torchPost', 'Torch post (climbable)', { h: 2.7 }, buildTorchPost),
            signpost: leaf('structures.poles.signpost', 'Wooden signpost', {}, buildSignpost),
          },
        },
        siege: {
          label: 'Siege Engines',
          children: {
            trebuchet: leaf('structures.siege.trebuchet', 'Trebuchet', { s: 1 }, buildTrebuchet),
            mangonel: leaf('structures.siege.mangonel', 'Mangonel / onager', { s: 1 }, buildMangonel),
            scorpion: leaf('structures.siege.scorpion', 'Scorpion / ballista', { s: 1 }, buildScorpion),
            batteringRam: leaf('structures.siege.batteringRam', 'Battering ram', { s: 1 }, buildBatteringRam),
            siegeTower: leaf('structures.siege.siegeTower', 'Siege tower (climbable top)', { s: 1, h: 7.2 }, buildSiegeTower),
            bombard: leaf('structures.siege.bombard', 'Bombard cannon', { s: 1 }, buildBombard),
            mantlet: leaf('structures.siege.mantlet', 'Wheeled mantlet shield', { s: 1 }, buildMantlet),
          },
        },
        camp: {
          label: 'Camps',
          children: {
            tent: leaf('structures.camp.tent', 'Soldier\'s tent', { s: 1, w: 3.2, d: 4.0, h: 2.2, color: 0xb8ad8e }, (o, g) => buildTent(o, g, false)),
            pavilion: leaf('structures.camp.pavilion', 'Command pavilion', { s: 1, w: 5.0, d: 6.0, h: 3.2, color: 0x8e3a32 }, (o, g) => buildTent(o, g, true)),
            campfire: leaf('structures.camp.campfire', 'Campfire (stone ring)', { s: 1 }, buildCampfire),
            cauldron: leaf('structures.camp.cauldron', 'Cooking tripod & cauldron', { s: 1 }, buildCauldron),
            supplyWagon: leaf('structures.camp.supplyWagon', 'Covered supply wagon', { s: 1 }, buildSupplyWagon),
            hitchingPost: leaf('structures.camp.hitchingPost', 'Hitching post', {}, buildHitchingPost),
          },
        },
      },
    },
    tunnels: {
      label: 'Tunnels',
      children: {
        portal: leaf('tunnels.portal', 'Tunnel portal (stone arch, open both ends)', { w: 3.2, len: 3.6, h: 2.8 }, (o, g) => buildTunnelStraight(o, g, true)),
        straight: leaf('tunnels.straight', 'Tunnel straight (earth-covered gallery)', { w: 3.2, len: 6.0, h: 2.8 }, (o, g) => buildTunnelStraight(o, g, false)),
        slopeDown: leaf('tunnels.slopeDown', 'Tunnel slope down (high +Z entry → low -Z)', { w: 3.2, len: 6.0, h: 2.8, drop: 2.8, steps: 8 }, (o, g) => buildTunnelSlope(o, g, false)),
        slopePortal: leaf('tunnels.slopePortal', 'Tunnel slope portal (arch +Z entry, descends to -Z)', { w: 3.2, len: 6.0, h: 2.8, drop: 2.8, steps: 8 }, (o, g) => buildTunnelSlope(o, g, true)),
        corner: leaf('tunnels.corner', 'Tunnel corner (open +X / +Z sides)', { w: 3.2, h: 2.8 }, buildTunnelCorner),
        junction: leaf('tunnels.junction', 'Tunnel junction (4-way)', { w: 3.2, d: 3.2, h: 2.8 }, buildTunnelJunction),
        chamber: leaf('tunnels.chamber', 'Tunnel chamber (6 m, open all sides)', { w: 6.0, d: 6.0, h: 3.0 }, buildTunnelJunction),
        support: leaf('tunnels.support', 'Timber tunnel support frame', { w: 3.0, h: 2.6 }, buildTunnelSupport),
      },
    },
    interior: {
      label: 'Interior',
      children: {
        walls: {
          label: 'Walls & Doorways',
          children: {
            timber: leaf('interior.wall.timber', 'Timber interior wall', { len: 3.0, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('timber', 'solid')),
            plaster: leaf('interior.wall.plaster', 'Plaster interior wall', { len: 3.0, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('daub', 'solid')),
            stone: leaf('interior.wall.stone', 'Stone interior wall', { len: 3.0, h: 2.6, thick: 0.28, ry: 0 }, buildInteriorWall('stone', 'solid')),
            brick: leaf('interior.wall.brick', 'Brick interior wall', { len: 3.0, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('brick', 'solid')),
            timberDoorway: leaf('interior.wall.timberDoorway', 'Timber wall with doorway', { len: 3.2, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('timber', 'door')),
            plasterDoorway: leaf('interior.wall.plasterDoorway', 'Plaster wall with doorway', { len: 3.2, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('daub', 'door')),
            stoneArch: leaf('interior.wall.stoneArch', 'Stone wall with archway', { len: 3.6, h: 2.8, thick: 0.32, ry: 0 }, buildInteriorWall('stone', 'arch')),
            plasterWindow: leaf('interior.wall.plasterWindow', 'Wall with window opening', { len: 3.0, h: 2.6, thick: 0.24, ry: 0 }, buildInteriorWall('daub', 'window')),
          },
        },
        floors: {
          label: 'Floors, Stairs & Openings',
          children: {
            woodFloor: leaf('interior.floor.wood', 'Wood loft / floor platform', { w: 3.0, d: 3.0, thick: 0.18, baseY: 2.6, ry: 0 }, (o, g) => buildInteriorFloor(o, g, false)),
            stoneFloor: leaf('interior.floor.stone', 'Stone floor / loft platform', { w: 3.0, d: 3.0, thick: 0.22, baseY: 2.6, ry: 0 }, (o, g) => buildInteriorFloor(o, g, true)),
            stairs: leaf('interior.stairs.wood', 'Wood stairs (stepped, climbable)', { w: 1.2, len: 3.0, height: 2.4, steps: 8, ry: 0 }, (o, g) => buildInteriorStairs(o, g, false)),
            ladder: leaf('interior.stairs.ladder', 'Wooden ladder-stair', { w: 0.9, len: 1.25, height: 2.4, steps: 8, ry: 0 }, (o, g) => buildInteriorStairs(o, g, true)),
            railing: leaf('interior.railing.wood', 'Wood railing segment', { len: 2.4, h: 1.0, ry: 0 }, buildInteriorRailing),
            cellarHatch: leaf('interior.furniture.cellarHatch', 'Cellar hatch (low platform)', { w: 1.35, d: 1.35, ry: 0 }, buildInteriorCellarHatch),
          },
        },
        furniture: {
          label: 'Furniture & Fixtures',
          children: {
            hearth: leaf('interior.hearth.fireplace', 'Stone hearth / fireplace', { w: 1.8, d: 0.8, h: 2.35, ry: 0 }, buildInteriorHearth),
            bed: leaf('interior.furniture.bed', 'Wooden bed', { w: 1.15, d: 2.15, ry: 0 }, buildInteriorBed),
            longTable: leaf('interior.furniture.longTable', 'Long table', { w: 2.4, d: 1.0, ry: 0 }, buildInteriorLongTable),
            bench: leaf('interior.furniture.bench', 'Wood bench', { w: 1.8, d: 0.46, ry: 0 }, buildInteriorBench),
            stool: leaf('interior.furniture.stool', 'Wooden stool', { w: 0.48, d: 0.48 }, buildInteriorStool),
            cupboard: leaf('interior.furniture.cupboard', 'Wooden cupboard', { w: 1.3, d: 0.56, h: 2.05, ry: 0 }, buildInteriorCupboard),
            barrelShelf: leaf('interior.furniture.barrelShelf', 'Barrel rack / shelf', { w: 1.65, d: 0.56, h: 1.8, ry: 0 }, buildInteriorBarrelShelf),
          },
        },
      },
    },
    props: {
      label: 'Props',
      children: {
        containers: {
          label: 'Containers & Clutter',
          children: {
            barrel: leaf('props.barrel', 'Barrel', { s: 1 }, buildBarrel),
            crate: leaf('props.crate', 'Crate', { s: 0.8, ry: 0 }, buildCrate),
            sack: leaf('props.sack', 'Sack', {}, buildSack),
            hayBale: leaf('props.hayBale', 'Hay bale', { ry: 0 }, buildHayBale),
            chest: leaf('props.container.chest', 'Wooden chest', { s: 1 }, buildChest),
            strongbox: leaf('props.container.strongbox', 'Iron-bound strongbox', { s: 0.8 }, buildStrongbox),
            amphora: leaf('props.container.amphora', 'Clay amphora', { s: 1 }, buildAmphora),
            basket: leaf('props.container.basket', 'Produce basket', { s: 1 }, buildBasket),
            tub: leaf('props.container.tub', 'Wooden water tub', { s: 1 }, buildTub),
            grainSacks: leaf('props.container.grainSacks', 'Pile of grain sacks', { s: 1 }, buildGrainSacks),
          },
        },
        workshop: {
          label: 'Workshop & Training',
          children: {
            anvil: leaf('props.workshop.anvil', 'Anvil on block', {}, buildAnvil),
            forgeHearth: leaf('props.workshop.forgeHearth', 'Forge hearth', {}, buildForgeHearth),
            bellows: leaf('props.workshop.bellows', 'Blacksmith bellows', {}, buildBellows),
            grindstone: leaf('props.workshop.grindstone', 'Grindstone', {}, buildGrindstone),
            workbench: leaf('props.workshop.workbench', 'Workbench', {}, buildWorkbench),
            weaponRack: leaf('props.workshop.weaponRack', 'Weapon rack', {}, buildWeaponRack),
            shieldRack: leaf('props.workshop.shieldRack', 'Shield rack', {}, buildShieldRack),
            armorStand: leaf('props.workshop.armorStand', 'Armor stand', {}, buildArmorStand),
            trainingDummy: leaf('props.workshop.trainingDummy', 'Training dummy', {}, buildTrainingDummy),
            archeryTarget: leaf('props.workshop.archeryTarget', 'Archery target', {}, buildArcheryTarget),
            brazier: leaf('props.workshop.brazier', 'Iron brazier', {}, buildBrazier),
          },
        },
        farm: {
          label: 'Farm & Yard',
          children: {
            trough: leaf('props.farm.trough', 'Water trough', {}, buildTrough),
            plow: leaf('props.farm.plow', 'Wooden plow', {}, buildPlow),
            scarecrow: leaf('props.farm.scarecrow', 'Scarecrow', {}, buildScarecrow),
            beehive: leaf('props.farm.beehive', 'Straw beehive', {}, buildBeehive),
            haystack: leaf('props.farm.haystack', 'Haystack', {}, buildHaystack),
            quern: leaf('props.farm.quern', 'Hand quern', {}, buildQuern),
            millstone: leaf('props.farm.millstone', 'Millstones', {}, buildMillstone),
            firewoodPile: leaf('props.farm.firewoodPile', 'Firewood pile', {}, buildFirewoodPile),
          },
        },
        market: {
          label: 'Market Goods',
          children: {
            fishRack: leaf('props.market.fishRack', 'Fish drying rack', {}, buildFishRack),
            produceBasket: leaf('props.market.produceBasket', 'Produce basket', {}, buildProduceBasket),
            breadTray: leaf('props.market.breadTray', 'Bread tray', {}, buildBreadTray),
            goodsStack: leaf('props.market.goodsStack', 'Merchant goods stack', {}, buildGoodsStack),
          },
        },
        camp: {
          label: 'Camp Clutter',
          children: {
            bedroll: leaf('props.camp.bedroll', 'Bedroll & pack', {}, buildBedroll),
          },
        },
        nature: {
          label: 'Nature & Trees',
          children: {
            tree: leaf('props.nature.tree', 'Oak / park tree', { s: 1 }, buildTree),
            pine: leaf('props.nature.pine', 'Coastal pine tree', { s: 1 }, buildPine),
          },
        },
      },
    },
    traversal: {
      label: 'Traversal',
      children: {
        tightrope: leaf('traversal.tightrope', 'Tightrope between two roof edges (walk from ends, slow-hang from middle)', { from: [0, 3.2, 0], to: [0, 3.0, 4] }, buildTightrope),
        flag: leaf('traversal.flag', 'Flag pole + swingable banner', { poleH: 4.8, color: 0xc23b32 }, buildFlag),
        ledge: leaf('traversal.ledge', 'Custom climbable ledge / handhold or no-climb damage strip', { from: [0, 3.2, 0], to: [4, 3.2, 0], flip: false, mantle: true, block: false, visible: true }, buildLedge),
      },
    },
    pickups: {
      label: 'Pickups',
      children: {
        herb: leaf('pickups.herb', 'Healing herb pickup', {}, buildPickupHerb),
      },
    },
  };

  // Every buildHouse/buildTower building gets hollow-shell options; windmill
  // is the only building prefab without the wall-shell builder.
  const markBuildingInteriors = (node) => {
    if (node.build) {
      if (node.id !== 'buildings.farm.windmill') {
        node.defaults = { hollow: false, doorSide: 'S', windows: true, ...node.defaults };
      }
      return;
    }
    if (node.children) Object.values(node.children).forEach(markBuildingInteriors);
  };
  markBuildingInteriors(tree.buildings);

  return tree;
}
