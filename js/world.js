import * as THREE from 'three';
import { groundTexture, grassTexture, dirtTexture, mulberry32 } from './textures.js';
import { createCatalog } from './prefabs.js';
import { MAPS, getMap } from './map.js';
import { renderGroundPaint, paintRect } from './ground-paint.js';
import { pointInCollider } from './collision.js';

const std = (opts) => new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, ...opts });

function cloneTex(base, rx, ry) {
  const t = base.clone();
  t.needsUpdate = true;
  t.repeat.set(rx, ry);
  return t;
}

// Collect prefab leaves from the nested catalog tree.
function indexTree(node, index) {
  if (typeof node.build === 'function') { index[node.id] = node; return; }
  if (node.children) for (const child of Object.values(node.children)) indexTree(child, index);
}

// Metadata-only copy of the catalog (safe to expose at runtime for map authoring).
function metaTree(node) {
  if (typeof node.build === 'function') return { id: node.id, label: node.label, defaults: node.defaults };
  const out = {};
  if (node.label) out.label = node.label;
  if (node.children) {
    out.children = {};
    for (const [key, child] of Object.entries(node.children)) out.children[key] = metaTree(child);
  }
  return out;
}

export function buildVillage(scene, opts = {}) {
  const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const mapKey = opts.mapKey ?? (params ? params.get('map') : null);
  const ignoreDraft = !!opts.ignoreDraft || (params ? params.get('source') === '1' : false);
  const map = opts.map || getMap(mapKey, { ignoreDraft });
  const mapId = opts.mapId || Object.keys(MAPS).find((k) => MAPS[k] === map) || 'village';
  const rand = mulberry32(2026);
  const colliders = [];        // OBBs: {cx,cz,hw,hd,cos,sin,ry,minX..maxX,minZ..maxZ (broadphase),topY,minY}
  const circles = [];          // {x,z,r,topY}
  const buildingProfiles = []; // {x,z,w,d,wallH,roofH} — roof slopes are walkable
  const minimapRects = [];
  const ropes = [];            // tightropes {a,b,length,u}
  const flags = [];            // {x,z,baseY,poleH,anchor,clothPivot,clothMesh,...}
  const pickupsXZ = [];
  const instances = [];        // {prefab, group, options}

  // ---------- scene hierarchy: World -> category roots -> prefab instance groups
  const worldRoot = new THREE.Group();
  worldRoot.name = 'World';
  scene.add(worldRoot);
  const roots = {};
  for (const cat of ['buildings', 'structures', 'interior', 'props', 'traversal', 'pickups']) {
    const g = new THREE.Group();
    g.name = cat;
    roots[cat] = g;
    worldRoot.add(g);
  }

  // ---------- builder context (world-space registration helpers) ----------
  const addCollider = (x, z, w, d, topY = Infinity, minY = 0, ry = 0) => {
    const hw = w / 2, hd = d / 2;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const ex = Math.abs(cos) * hw + Math.abs(sin) * hd;
    const ez = Math.abs(sin) * hw + Math.abs(cos) * hd;
    const c = {
      cx: x, cz: z, hw, hd, ry, cos, sin,
      minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez,
      topY, minY,
    };
    colliders.push(c);
    return c;
  };
  const addCircle = (x, z, r, topY = Infinity) => {
    const c = { x, z, r, topY };
    circles.push(c);
    return c;
  };

  // Highest standable surface at (x,z) using everything registered so far.
  // Used by roof-aware prefabs (flags / tightrope anchors) to find their base.
  function surfaceHeightAt(x, z) {
    let g = 0;
    for (const pr of buildingProfiles) {
      const ry = pr.ry || 0;
      const dx = x - pr.x, dz = z - pr.z;
      const c = Math.cos(ry), s = Math.sin(ry);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      const hw = (pr.roofW ?? pr.w) / 2, hd = (pr.roofD ?? pr.d) / 2;
      if (Math.abs(lx) < hw && Math.abs(lz) < hd) {
        const t = Math.max(0, 1 - Math.abs(lz) / hd);
        g = Math.max(g, pr.wallH + pr.roofH * t);
      }
    }
    for (const c of colliders) {
      if (Number.isFinite(c.topY) && pointInCollider(c, x, z)) g = Math.max(g, c.topY);
    }
    for (const c of circles) {
      if (Number.isFinite(c.topY)) {
        const dx = x - c.x, dz = z - c.z;
        if (dx * dx + dz * dz < c.r * c.r) g = Math.max(g, c.topY);
      }
    }
    return g;
  }

  const ctx = {
    scene, rand, roots,
    colliders, circles, buildingProfiles, minimapRects, ropes, flags, pickupsXZ, instances,
    addCollider, addCircle, surfaceHeightAt,
    addRope(a, b, length, dir) {
      const line = {
        a: { x: a.x, y: a.y, z: a.z },
        b: { x: b.x, y: b.y, z: b.z },
        length,
        u: { x: dir.x, y: dir.y, z: dir.z },
      };
      ropes.push(line);
      return line;
    },
    addFlag(flag) { flags.push(flag); return flag; },
    addPickup(x, z) { pickupsXZ.push({ x, z }); },
  };

  const catalogTree = createCatalog(ctx);
  const index = {};
  const publicCatalog = {};
  for (const [cat, node] of Object.entries(catalogTree)) {
    indexTree(node, index);
    publicCatalog[cat] = metaTree(node); // root-level category nodes
  }

  // ---------- instantiate the hand-authored map ----------
  // Build in category order so roofs exist before traversal prefabs auto-place
  // their bases on top of them, regardless of list order in map.js.
  const CATEGORY_ORDER = { buildings: 0, structures: 1, interior: 2, props: 3, traversal: 4, pickups: 5 };
  const sorted = map.objects
    .map((obj, i) => ({ obj, i, cat: obj.prefab.split('.')[0] }))
    .sort((a, b) => (CATEGORY_ORDER[a.cat] ?? 9) - (CATEGORY_ORDER[b.cat] ?? 9) || a.i - b.i);

  for (const { obj, cat, i } of sorted) {
    const def = index[obj.prefab];
    if (!def) { console.warn(`[zpf] unknown prefab "${obj.prefab}" — skipped`); continue; }
    const o = { ...def.defaults, ...obj };
    const g = new THREE.Group();
    g.name = obj.prefab;
    g.position.set(o.x ?? 0, 0, o.z ?? 0);
    g.rotation.y = o.ry ?? 0;
    g.userData = { prefab: obj.prefab, category: cat, options: o, mapIndex: i };
    (roots[cat] || roots.props).add(g);
    def.build(o, g);
    instances.push({ prefab: obj.prefab, group: g, options: o, mapIndex: i });
  }

  // ---------- ground / backdrop (terrain context for the test area) ----------
  if (map.ground) {
    // Data-driven ground for larger maps: grass outer circle + cobble base
    // plane + arbitrary dirt/grass overlays. Texture repeats scale with size.
    const g = map.ground;
    const groundMat = (tex, w, d) => {
      if (tex === 'grass') {
        const t = grassTexture(); t.repeat.set(Math.max(1, w / 2.1), Math.max(1, d / 2.1));
        return std({ map: t, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 });
      }
      if (tex === 'dirt') {
        const t = dirtTexture(); t.repeat.set(Math.max(1, w / 2.8), Math.max(1, d / 2.8));
        return std({ map: t, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 });
      }
      const t = groundTexture(); t.repeat.set(Math.max(1, w / 2.05), Math.max(1, d / 2.0));
      return std({ map: t, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 });
    };
    const outerTex = grassTexture();
    outerTex.repeat.setScalar(g.outerRepeat ?? 50);
    const outer = new THREE.Mesh(new THREE.CircleGeometry(g.outerRadius ?? 80, 64), std({ map: outerTex, roughness: 1 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
    outer.name = 'ground-outer';
    scene.add(outer);
    if (g.base) {
      const b = g.base;
      const bh = b.h ?? b.d;
      const base = new THREE.Mesh(new THREE.PlaneGeometry(b.w, bh), groundMat(b.tex, b.w, bh));
      base.rotation.x = -Math.PI / 2; base.position.set(b.x ?? 0, 0.01, b.z ?? 0); base.receiveShadow = true;
      base.name = 'ground-town';
      scene.add(base);
    }
    (g.overlays || []).forEach((ov, i) => {
      const oh = ov.h ?? ov.d;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(ov.w, oh), groundMat(ov.tex, ov.w, oh));
      m.rotation.x = -Math.PI / 2;
      m.position.set(ov.x ?? 0, 0.03 + i * 0.004, ov.z ?? 0);
      m.receiveShadow = true;
      scene.add(m);
    });
  } else {
    const outer = new THREE.Mesh(new THREE.CircleGeometry(80, 48), std({ map: grassTexture(), roughness: 1 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
    outer.name = 'ground-outer';
    scene.add(outer);

    const town = new THREE.Mesh(new THREE.PlaneGeometry(41, 28), std({ map: groundTexture(), roughness: 1 }));
    town.rotation.x = -Math.PI / 2; town.position.y = 0.01; town.receiveShadow = true;
    town.name = 'ground-town';
    scene.add(town);

    const dirtTexNS = cloneTex(dirtTexture(), 1.2, 9);
    const dirtTexEW = cloneTex(dirtTexture(), 13, 1.2);
    const pathNS = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 27), std({ map: dirtTexNS, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    pathNS.rotation.x = -Math.PI / 2; pathNS.position.set(0, 0.03, 0.5); pathNS.receiveShadow = true; scene.add(pathNS);
    const pathEW = new THREE.Mesh(new THREE.PlaneGeometry(39, 3.2), std({ map: dirtTexEW, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    pathEW.rotation.x = -Math.PI / 2; pathEW.position.set(0, 0.03, 1); pathEW.receiveShadow = true; scene.add(pathEW);

    const yard = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 5.5), std({ map: cloneTex(grassTexture(), 3, 3), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    yard.rotation.x = -Math.PI / 2; yard.position.set(-6.8, 0.03, -9.5); yard.receiveShadow = true; scene.add(yard);
  }

  // ---------- editor-painted ground layer (optional world-space paint strokes) ----------
  let paint = null;
  const paintStrokes = map.groundPaint?.strokes || [];
  if (paintStrokes.length > 0 || opts.forcePaintCanvas) {
    const rect = paintRect(map);
    const canvas = renderGroundPaint(map, paintStrokes, { maxDim: opts.paintMaxDim || 1024 });
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    const material = std({
      map: texture, roughness: 1, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(rect.maxX - rect.minX, rect.maxZ - rect.minZ),
      material,
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((rect.minX + rect.maxX) / 2, 0.06, (rect.minZ + rect.maxZ) / 2);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.name = 'ground-paint';
    scene.add(mesh);
    paint = { canvas, texture, material, mesh, rect };
  }

  // ---------- grapple solids: every standable box/cylinder top + roof ridges ----------
  const solids3d = [];
  for (const c of colliders) {
    if (!Number.isFinite(c.topY)) continue;
    solids3d.push({
      obb: true, cx: c.cx, cz: c.cz, hw: c.hw, hd: c.hd, cos: c.cos, sin: c.sin,
      minY: c.minY || 0, maxY: c.topY,
    });
  }
  for (const c of circles) {
    if (!Number.isFinite(c.topY)) continue;
    solids3d.push({ minX: c.x - c.r, maxX: c.x + c.r, minY: 0, maxY: c.topY, minZ: c.z - c.r, maxZ: c.z + c.r });
  }
  for (const pr of buildingProfiles) {
    const rw = pr.roofW ?? pr.w, rd = pr.roofD ?? pr.d;
    const ry = pr.ry || 0;
    solids3d.push({
      obb: true, cx: pr.x, cz: pr.z, hw: rw / 2, hd: rd / 2,
      cos: Math.cos(ry), sin: Math.sin(ry),
      minY: pr.wallH, maxY: pr.wallH + pr.roofH,
    });
  }

  return {
    colliders,
    circles,
    buildingProfiles,
    solids3d,
    pickupsXZ,
    ropes,
    flags,
    instances,
    roots,
    paint,
    torches: [],
    flameMats: [],
    minimapRects,
    catalog: publicCatalog,
    mapName: map.name,
    mapId,
    bounds: map.bounds,
    playerSpawn: map.playerSpawn,
    zombieSpawns: map.zombieSpawns,
  };
}
