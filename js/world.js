import * as THREE from 'three';
import { groundTexture, grassTexture, dirtTexture, mulberry32 } from './textures.js';
import { createCatalog } from './prefabs.js';
import { MAPS, getMap, normalizeMapId } from './map.js';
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
  const preferDraft = !!opts.preferDraft || (params ? params.get('draft') === '1' : false);
  const multi = opts.multi ?? (params ? (params.get('multi') === '1' || params.get('world') === '1') : false);
  const map = opts.map || getMap(mapKey, { ignoreDraft, preferDraft, multi });
  const mapId = opts.mapId || map._primaryMapId || Object.keys(MAPS).find((k) => MAPS[k] === map) || (mapKey ? normalizeMapId(mapKey) : 'village');
  const rand = mulberry32(2026);
  const colliders = [];        // OBBs: {cx,cz,hw,hd,cos,sin,ry,minX..maxX,minZ..maxZ (broadphase),topY,minY}
  const circles = [];          // {x,z,r,topY}
  const buildingProfiles = []; // {x,z,w,d,wallH,roofH} — roof slopes are walkable
  const minimapRects = [];
  const ropes = [];            // tightropes {a,b,length,u}
  const flags = [];            // {x,z,baseY,poleH,anchor,clothPivot,clothMesh,...}
  const poles = [];            // climbable/toppleable poles {x,z,baseY,h,r,group,collider,circle,flag,...}
  const ledges = [];           // custom climb ledges & no-climb damage blockers
  const pickupsXZ = [];
  const instances = [];        // {prefab, group, options}
  const groundPickExtra = [];  // walkable meshes registered by prefabs (floors, tunnel decks)
  let currentBaseY = 0;
  let currentNoClimb = null;

  // ---------- heightfield terrain ----------
  const terrain = (map.terrain && Array.isArray(map.terrain.heights)
    && map.terrain.nx > 1 && map.terrain.nz > 1) ? map.terrain : null;
  const terrainOpenings = [];
  // Uniform heightfields (e.g. flat market-town) skip interpolation entirely.
  let terrainFlat = !!terrain;
  let terrainFlatY = 0;
  if (terrain) {
    const h = terrain.heights;
    terrainFlatY = Number.isFinite(h[0]) ? h[0] : 0;
    for (let i = 1; i < h.length; i++) {
      const v = Number.isFinite(h[i]) ? h[i] : 0;
      if (v !== terrainFlatY) { terrainFlat = false; break; }
    }
  }
  function rawTerrainHeightAt(x, z) {
    if (!terrain) return 0;
    if (terrainFlat) return terrainFlatY;
    const cell = terrain.cell || 1;
    const nx = terrain.nx, nz = terrain.nz;
    let fx = (x - terrain.minX) / cell;
    let fz = (z - terrain.minZ) / cell;
    if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
    if (fz < 0) fz = 0; else if (fz > nz - 1) fz = nz - 1;
    const ix = fx | 0, iz = fz | 0;
    const ix1 = ix + 1 < nx ? ix + 1 : nx - 1;
    const iz1 = iz + 1 < nz ? iz + 1 : nz - 1;
    const tx = fx - ix, tz = fz - iz;
    const h = terrain.heights;
    const r0 = iz * nx, r1 = iz1 * nx;
    let h00 = h[r0 + ix], h10 = h[r0 + ix1], h01 = h[r1 + ix], h11 = h[r1 + ix1];
    if (!Number.isFinite(h00)) h00 = 0;
    if (!Number.isFinite(h10)) h10 = 0;
    if (!Number.isFinite(h01)) h01 = 0;
    if (!Number.isFinite(h11)) h11 = 0;
    return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
  }
  function pointInTerrainOpening(x, z) {
    for (let i = 0; i < terrainOpenings.length; i++) {
      const op = terrainOpenings[i];
      const dx = x - op.cx, dz = z - op.cz;
      const lx = dx * op.cos - dz * op.sin;
      const lz = dx * op.sin + dz * op.cos;
      if (Math.abs(lx) <= op.hw && Math.abs(lz) <= op.hd) return true;
    }
    return false;
  }
  // Public terrain sampler: returns null inside a tunnel/terrain opening.
  function terrainHeightAt(x, z) {
    if (!terrain) return 0;
    if (terrainOpenings.length && pointInTerrainOpening(x, z)) return null;
    return terrainFlat ? terrainFlatY : rawTerrainHeightAt(x, z);
  }

  // ---------- scene hierarchy: World -> category roots -> prefab instance groups
  const worldRoot = new THREE.Group();
  worldRoot.name = 'World';
  scene.add(worldRoot);
  const roots = {};
  for (const cat of ['buildings', 'structures', 'tunnels', 'interior', 'props', 'traversal', 'pickups']) {
    const g = new THREE.Group();
    g.name = cat;
    roots[cat] = g;
    worldRoot.add(g);
  }

  // ---------- 2D spatial hash (O(1) lookups for large 1:1 kilometre maps) ----------
  const SPATIAL_CELL = 16;
  function makeSpatialHash() {
    const mapCells = new Map();
    let stamp = 0;
    const keyOf = (ix, iz) => ((ix + 32768) << 16) | ((iz + 32768) & 0xffff);
    return {
      insert(item, minX, minZ, maxX, maxZ) {
        const ix0 = Math.floor(minX / SPATIAL_CELL), ix1 = Math.floor(maxX / SPATIAL_CELL);
        const iz0 = Math.floor(minZ / SPATIAL_CELL), iz1 = Math.floor(maxZ / SPATIAL_CELL);
        for (let iz = iz0; iz <= iz1; iz++) {
          for (let ix = ix0; ix <= ix1; ix++) {
            const k = keyOf(ix, iz);
            let arr = mapCells.get(k);
            if (!arr) { arr = []; mapCells.set(k, arr); }
            arr.push(item);
          }
        }
      },
      query(minX, minZ, maxX, maxZ, out = []) {
        out.length = 0;
        stamp++;
        const ix0 = Math.floor(minX / SPATIAL_CELL), ix1 = Math.floor(maxX / SPATIAL_CELL);
        const iz0 = Math.floor(minZ / SPATIAL_CELL), iz1 = Math.floor(maxZ / SPATIAL_CELL);
        for (let iz = iz0; iz <= iz1; iz++) {
          for (let ix = ix0; ix <= ix1; ix++) {
            const arr = mapCells.get(keyOf(ix, iz));
            if (!arr) continue;
            for (let i = 0; i < arr.length; i++) {
              const it = arr[i];
              if (it._qStamp === stamp) continue;
              it._qStamp = stamp;
              out.push(it);
            }
          }
        }
        return out;
      },
    };
  }
  const colliderHash = makeSpatialHash();
  const circleHash = makeSpatialHash();
  const profileHash = makeSpatialHash();
  const _qCol = [], _qCir = [], _qProf = [];

  // ---------- builder context (world-space registration helpers) ----------
  const addCollider = (x, z, w, d, topY = Infinity, minY = 0, ry = 0) => {
    const hw = w / 2, hd = d / 2;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const ex = Math.abs(cos) * hw + Math.abs(sin) * hd;
    const ez = Math.abs(sin) * hw + Math.abs(cos) * hd;
    const by = currentBaseY || 0;
    const c = {
      cx: x, cz: z, hw, hd, ry, cos, sin,
      minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez,
      topY: Number.isFinite(topY) ? topY + by : topY,
      minY: (minY || 0) + by,
      noClimb: currentNoClimb ? [...currentNoClimb] : null,
    };
    colliders.push(c);
    colliderHash.insert(c, c.minX, c.minZ, c.maxX, c.maxZ);
    return c;
  };
  const addCircle = (x, z, r, topY = Infinity) => {
    const by = currentBaseY || 0;
    const c = {
      x, z, r,
      topY: Number.isFinite(topY) ? topY + by : topY,
      noClimb: currentNoClimb ? [...currentNoClimb] : null,
    };
    circles.push(c);
    circleHash.insert(c, x - r, z - r, x + r, z + r);
    return c;
  };

  // Highest standable surface at (x,z) using everything registered so far.
  // Used by roof-aware prefabs (flags / tightrope anchors) to find their base.
  function surfaceHeightAt(x, z) {
    let g = rawTerrainHeightAt(x, z);
    const profs = profileHash.query(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _qProf);
    for (let i = 0; i < profs.length; i++) {
      const pr = profs[i];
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
    const cols = colliderHash.query(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _qCol);
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (Number.isFinite(c.topY) && pointInCollider(c, x, z)) g = Math.max(g, c.topY);
    }
    const cirs = circleHash.query(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _qCir);
    for (let i = 0; i < cirs.length; i++) {
      const c = cirs[i];
      if (Number.isFinite(c.topY)) {
        const dx = x - c.x, dz = z - c.z;
        if (dx * dx + dz * dz < c.r * c.r) g = Math.max(g, c.topY);
      }
    }
    return g;
  }

  const ctx = {
    scene, rand, roots,
    colliders, circles, buildingProfiles, minimapRects, ropes, flags, ledges, pickupsXZ, instances,
    addCollider, addCircle, surfaceHeightAt, terrainHeightAt: rawTerrainHeightAt,
    addTerrainOpening(x, z, w, d, ry = 0) {
      terrainOpenings.push({ cx: x, cz: z, hw: w / 2, hd: d / 2, ry, cos: Math.cos(ry), sin: Math.sin(ry) });
    },
    addGroundPick(mesh) { if (mesh) groundPickExtra.push(mesh); return mesh; },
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
    addPole(pole) {
      const p = {
        tilt: 0, stress: 0, toppled: false, fallAng: 0, fallVel: 0,
        fallDirX: 1, fallDirZ: 0, shakeT: 0,
        ...pole,
      };
      poles.push(p);
      return p;
    },
    addLedge(ledge) { ledges.push(ledge); return ledge; },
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
  const CATEGORY_ORDER = { buildings: 0, structures: 1, tunnels: 2, interior: 3, props: 4, traversal: 5, pickups: 6 };
  const sorted = map.objects
    .map((obj, i) => ({ obj, i, cat: obj.prefab.split('.')[0] }))
    .sort((a, b) => (CATEGORY_ORDER[a.cat] ?? 9) - (CATEGORY_ORDER[b.cat] ?? 9) || a.i - b.i);

  for (const { obj, cat, i } of sorted) {
    const def = index[obj.prefab];
    if (!def) { console.warn(`[zpf] unknown prefab "${obj.prefab}" — skipped`); continue; }
    const o = { ...def.defaults, ...obj };
    const g = new THREE.Group();
    g.name = obj.prefab;
    const isPolyline = Array.isArray(o.points);
    const elevated = !isPolyline && cat !== 'traversal' && cat !== 'pickups';
    const elev = elevated
      ? (Number.isFinite(o.elev) ? o.elev : rawTerrainHeightAt(o.x ?? 0, o.z ?? 0))
      : 0;
    currentBaseY = elev;
    currentNoClimb = obj.climbable === false
      ? ['all']
      : (Array.isArray(obj.noClimb) && obj.noClimb.length ? obj.noClimb : null);
    const profStart = buildingProfiles.length;
    g.position.set(isPolyline ? 0 : (o.x ?? 0), elev, isPolyline ? 0 : (o.z ?? 0));
    g.rotation.y = isPolyline ? 0 : (o.ry ?? 0);
    g.userData = { prefab: obj.prefab, category: cat, options: o, mapIndex: i };
    (roots[cat] || roots.props).add(g);
    def.build(o, g);
    for (let pi = profStart; pi < buildingProfiles.length; pi++) {
      const pr = buildingProfiles[pi];
      if (currentNoClimb) pr.noClimb = [...currentNoClimb];
      const ry = pr.ry || 0;
      const rw = (pr.roofW ?? pr.w) / 2, rd = (pr.roofD ?? pr.d) / 2;
      const ex = Math.abs(Math.cos(ry)) * rw + Math.abs(Math.sin(ry)) * rd;
      const ez = Math.abs(Math.sin(ry)) * rw + Math.abs(Math.cos(ry)) * rd;
      profileHash.insert(pr, pr.x - ex, pr.z - ez, pr.x + ex, pr.z + ez);
    }
    currentBaseY = 0;
    currentNoClimb = null;
    instances.push({ prefab: obj.prefab, group: g, options: o, mapIndex: i });
  }

  // ---------- ground / backdrop (flat planes or displaced heightfield) ----------
  const terrainMeshes = [];
  const groundPickMeshes = [];
  const terrainCell = terrain ? (terrain.cell || 1) : 1;

  function makeTerrainMeshGeometry(x0, z0, x1, z1, yOff, skipOpenings) {
    const step = Math.max(0.5, terrainCell);
    const nx = Math.max(2, Math.ceil((x1 - x0) / step) + 1);
    const nz = Math.max(2, Math.ceil((z1 - z0) / step) + 1);
    const stepX = (x1 - x0) / (nx - 1), stepZ = (z1 - z0) / (nz - 1);
    const pos = new Float32Array(nx * nz * 3);
    const uv = new Float32Array(nx * nz * 2);
    let p = 0, u = 0;
    for (let iz = 0; iz < nz; iz++) {
      const wz = z0 + iz * stepZ;
      for (let ix = 0; ix < nx; ix++) {
        const wx = x0 + ix * stepX;
        pos[p++] = wx;
        pos[p++] = rawTerrainHeightAt(wx, wz) + yOff;
        pos[p++] = wz;
        uv[u++] = ix / (nx - 1);
        uv[u++] = iz / (nz - 1);
      }
    }
    const idx = [];
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        if (skipOpenings) {
          const cx = x0 + (ix + 0.5) * stepX, cz = z0 + (iz + 0.5) * stepZ;
          if (pointInTerrainOpening(cx, cz)) continue;
        }
        const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    return { geo, nx, nz, stepX, stepZ };
  }

  function addTerrainDrapedMesh(spec) {
    const built = makeTerrainMeshGeometry(spec.x0, spec.z0, spec.x1, spec.z1, spec.yOff, spec.skipOpenings);
    if (!built.geo.index || built.geo.index.count === 0) return null;
    const mesh = new THREE.Mesh(built.geo, spec.mat);
    mesh.receiveShadow = true;
    if (spec.name) mesh.name = spec.name;
    if (spec.renderOrder !== undefined) mesh.renderOrder = spec.renderOrder;
    scene.add(mesh);
    terrainMeshes.push({
      mesh, x0: spec.x0, z0: spec.z0, yOff: spec.yOff,
      nx: built.nx, nz: built.nz, stepX: built.stepX, stepZ: built.stepZ,
    });
    groundPickMeshes.push(mesh);
    return mesh;
  }

  function updateTerrainMeshes() {
    if (!terrain) return;
    for (const entry of terrainMeshes) {
      const pos = entry.mesh.geometry.attributes.position;
      let p = 0;
      for (let iz = 0; iz < entry.nz; iz++) {
        const wz = entry.z0 + iz * entry.stepZ;
        for (let ix = 0; ix < entry.nx; ix++) {
          const wx = entry.x0 + ix * entry.stepX;
          pos.array[p++] = wx;
          pos.array[p++] = rawTerrainHeightAt(wx, wz) + entry.yOff;
          pos.array[p++] = wz;
        }
      }
      pos.needsUpdate = true;
      entry.mesh.geometry.computeVertexNormals();
      entry.mesh.geometry.computeBoundingSphere();
      entry.mesh.geometry.computeBoundingBox();
    }
  }

  if (terrain) {
    const b = map.bounds;
    let minH = 0;
    for (const v of terrain.heights) if (Number.isFinite(v) && v < minH) minH = v;
    const makeMat = (tex, w, d) => {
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
    // Outer grass backdrop built as four strips outside map bounds so it can
    // never slice through descending tunnels or underground spaces.
    let minHedge = 0;
    for (const v of terrain.heights) if (Number.isFinite(v) && v < minHedge) minHedge = v;
    const hasWater = !!(map.water && Number.isFinite(map.water.y));
    const seaEast = hasWater && map.water.seaEast;
    const outerY = hasWater ? -0.05 : Math.min(-0.05, minHedge - 0.2);
    const addOuterStrip = (x0, z0, x1, z1, yLevel = outerY, texKind = 'grass') => {
      const sw = x1 - x0, sd = z1 - z0;
      if (sw <= 0.01 || sd <= 0.01) return;
      const tex = texKind === 'dirt' ? dirtTexture() : grassTexture();
      tex.repeat.set(Math.max(1, sw / 2.1), Math.max(1, sd / 2.1));
      const m = new THREE.Mesh(new THREE.PlaneGeometry(sw, sd), std({ map: tex, roughness: 1 }));
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, yLevel, (z0 + z1) / 2);
      m.receiveShadow = true;
      m.name = 'ground-outer';
      scene.add(m);
      groundPickMeshes.push(m);
    };
    const maxExt = Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minZ), Math.abs(b.maxZ));
    const FAR = Math.max(320, maxExt + 360);
    const landMaxX = seaEast ? b.maxX : FAR;
    addOuterStrip(-FAR, -FAR, landMaxX, b.minZ);           // north
    addOuterStrip(-FAR, b.maxZ, landMaxX, FAR);            // south
    addOuterStrip(-FAR, b.minZ, b.minX, b.maxZ);           // west
    if (seaEast) {
      addOuterStrip(b.maxX, -FAR, FAR, FAR, Math.min(map.water.y - 1.4, -2.2), 'dirt'); // seabed east
    } else {
      addOuterStrip(b.maxX, b.minZ, FAR, b.maxZ);          // east
    }

    // Grass terrain sheet covering the whole map bounds (also fills spaces
    // between cobbled town/overlay pieces).
    const bw = b.maxX - b.minX, bd = b.maxZ - b.minZ;
    addTerrainDrapedMesh({
      name: 'ground-terrain', x0: b.minX, z0: b.minZ, x1: b.maxX, z1: b.maxZ,
      mat: makeMat('grass', bw, bd), yOff: 0.0, skipOpenings: true,
    });
    if (map.ground) {
      const g = map.ground;
      if (g.base) {
        const base = g.base, bh = base.h ?? base.d;
        addTerrainDrapedMesh({
          name: 'ground-town',
          x0: (base.x ?? 0) - base.w / 2, z0: (base.z ?? 0) - bh / 2,
          x1: (base.x ?? 0) + base.w / 2, z1: (base.z ?? 0) + bh / 2,
          mat: makeMat(base.tex, base.w, bh), yOff: 0.015, skipOpenings: true,
        });
      }
      (g.overlays || []).forEach((ov, i) => {
        const oh = ov.h ?? ov.d;
        addTerrainDrapedMesh({
          x0: (ov.x ?? 0) - ov.w / 2, z0: (ov.z ?? 0) - oh / 2,
          x1: (ov.x ?? 0) + ov.w / 2, z1: (ov.z ?? 0) + oh / 2,
          mat: makeMat(ov.tex, ov.w, oh), yOff: 0.03 + i * 0.004, skipOpenings: true,
        });
      });
    } else {
      addTerrainDrapedMesh({
        name: 'ground-town', x0: -20.5, z0: -14, x1: 20.5, z1: 14,
        mat: makeMat('cobble', 41, 28), yOff: 0.015, skipOpenings: true,
      });
      addTerrainDrapedMesh({
        x0: -1.7, z0: -13, x1: 1.7, z1: 14,
        mat: std({ map: cloneTex(dirtTexture(), 1.2, 9), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }),
        yOff: 0.03, skipOpenings: true,
      });
      addTerrainDrapedMesh({
        x0: -19.5, z0: -0.6, x1: 19.5, z1: 2.6,
        mat: std({ map: cloneTex(dirtTexture(), 13, 1.2), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }),
        yOff: 0.03, skipOpenings: true,
      });
      addTerrainDrapedMesh({
        x0: -10.05, z0: -12.25, x1: -3.55, z1: -6.75,
        mat: std({ map: cloneTex(grassTexture(), 3, 3), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }),
        yOff: 0.03, skipOpenings: true,
      });
    }
  } else if (map.ground) {
    // Flat maps retain the original lightweight planar ground path.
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
    groundPickMeshes.push(outer);
    if (g.base) {
      const b = g.base;
      const bh = b.h ?? b.d;
      const base = new THREE.Mesh(new THREE.PlaneGeometry(b.w, bh), groundMat(b.tex, b.w, bh));
      base.rotation.x = -Math.PI / 2; base.position.set(b.x ?? 0, 0.01, b.z ?? 0); base.receiveShadow = true;
      base.name = 'ground-town';
      scene.add(base);
      groundPickMeshes.push(base);
    }
    (g.overlays || []).forEach((ov, i) => {
      const oh = ov.h ?? ov.d;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(ov.w, oh), groundMat(ov.tex, ov.w, oh));
      m.rotation.x = -Math.PI / 2;
      m.position.set(ov.x ?? 0, 0.03 + i * 0.004, ov.z ?? 0);
      m.receiveShadow = true;
      scene.add(m);
      groundPickMeshes.push(m);
    });
  } else {
    const outer = new THREE.Mesh(new THREE.CircleGeometry(80, 48), std({ map: grassTexture(), roughness: 1 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
    outer.name = 'ground-outer';
    scene.add(outer);
    groundPickMeshes.push(outer);

    const town = new THREE.Mesh(new THREE.PlaneGeometry(41, 28), std({ map: groundTexture(), roughness: 1 }));
    town.rotation.x = -Math.PI / 2; town.position.y = 0.01; town.receiveShadow = true;
    town.name = 'ground-town';
    scene.add(town);
    groundPickMeshes.push(town);

    const dirtTexNS = cloneTex(dirtTexture(), 1.2, 9);
    const dirtTexEW = cloneTex(dirtTexture(), 13, 1.2);
    const pathNS = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 27), std({ map: dirtTexNS, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    pathNS.rotation.x = -Math.PI / 2; pathNS.position.set(0, 0.03, 0.5); pathNS.receiveShadow = true; scene.add(pathNS);
    groundPickMeshes.push(pathNS);
    const pathEW = new THREE.Mesh(new THREE.PlaneGeometry(39, 3.2), std({ map: dirtTexEW, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    pathEW.rotation.x = -Math.PI / 2; pathEW.position.set(0, 0.03, 1); pathEW.receiveShadow = true; scene.add(pathEW);
    groundPickMeshes.push(pathEW);

    const yard = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 5.5), std({ map: cloneTex(grassTexture(), 3, 3), roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
    yard.rotation.x = -Math.PI / 2; yard.position.set(-6.8, 0.03, -9.5); yard.receiveShadow = true; scene.add(yard);
    groundPickMeshes.push(yard);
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
    let mesh;
    if (terrain) {
      mesh = addTerrainDrapedMesh({
        name: 'ground-paint', x0: rect.minX, z0: rect.minZ, x1: rect.maxX, z1: rect.maxZ,
        mat: material, yOff: 0.07, skipOpenings: true, renderOrder: 1,
      });
    } else {
      mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(rect.maxX - rect.minX, rect.maxZ - rect.minZ),
        material,
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set((rect.minX + rect.maxX) / 2, 0.06, (rect.minZ + rect.maxZ) / 2);
      mesh.receiveShadow = true;
      mesh.renderOrder = 1;
      mesh.name = 'ground-paint';
      scene.add(mesh);
      groundPickMeshes.push(mesh);
    }
    paint = { canvas, texture, material, mesh, rect };
  }
  // ---------- crisp draped vector roads & district ground shapes ----------
  // Stays razor-sharp at 1:1 kilometre scale (world-space tiled UVs instead of
  // stretching a single 1024 px paint canvas over multiple kilometres).
  if (map.groundShapes) {
    const gs = map.groundShapes;
    const shapeMatCache = new Map();
    const shapeMat = (texName) => {
      if (shapeMatCache.has(texName)) return shapeMatCache.get(texName);
      let t;
      if (texName === 'dirt') t = cloneTex(dirtTexture(), 1, 1);
      else if (texName === 'grass') t = cloneTex(grassTexture(), 1, 1);
      else t = cloneTex(groundTexture(), 1, 1);
      const m = std({ map: t, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      shapeMatCache.set(texName, m);
      return m;
    };
    const tileMOf = (texName) => (texName === 'dirt' ? 2.8 : texName === 'grass' ? 2.1 : 2.2);

    // 1) Draped polygon districts (e.g. cobble city core, market squares, parks)
    if (Array.isArray(gs.polygons) && gs.polygons.length) {
      const byTex = new Map();
      for (const poly of gs.polygons) {
        if (!Array.isArray(poly.pts) || poly.pts.length < 3) continue;
        const tex = poly.tex || 'cobble';
        if (!byTex.has(tex)) byTex.set(tex, { pos: [], uv: [], idx: [], base: 0 });
        const acc = byTex.get(tex);
        const yOff = poly.yOff ?? 0.03;
        const tileM = tileMOf(tex);
        const contour = poly.pts.map(([x, z]) => new THREE.Vector2(x, z));
        const tris = THREE.ShapeUtils.triangulateShape(contour, []);
        // Subdivide large triangles so they conform smoothly to sloped terrain
        const pushVert = (wx, wz) => {
          const id = acc.base++;
          acc.pos.push(wx, rawTerrainHeightAt(wx, wz) + yOff, wz);
          acc.uv.push(wx / tileM, wz / tileM);
          return id;
        };
        const emitTri = (ax, az, bx, bz, cx, cz, depth) => {
          const maxEdge = Math.max(
            Math.hypot(bx - ax, bz - az),
            Math.hypot(cx - bx, cz - bz),
            Math.hypot(ax - cx, az - cz),
          );
          if (terrain && depth < 4 && maxEdge > 18) {
            const abx = (ax + bx) * 0.5, abz = (az + bz) * 0.5;
            const bcx = (bx + cx) * 0.5, bcz = (bz + cz) * 0.5;
            const cax = (cx + ax) * 0.5, caz = (cz + az) * 0.5;
            emitTri(ax, az, abx, abz, cax, caz, depth + 1);
            emitTri(abx, abz, bx, bz, bcx, bcz, depth + 1);
            emitTri(cax, caz, bcx, bcz, cx, cz, depth + 1);
            emitTri(abx, abz, bcx, bcz, cax, caz, depth + 1);
            return;
          }
          const i0 = pushVert(ax, az), i1 = pushVert(bx, bz), i2 = pushVert(cx, cz);
          // Ensure upward normal (+Y)
          const crossY = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
          if (crossY < 0) acc.idx.push(i0, i2, i1);
          else acc.idx.push(i0, i1, i2);
        };
        for (const [a, b, c] of tris) {
          const pa = contour[a], pb = contour[b], pc = contour[c];
          emitTri(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y, 0);
        }
      }
      for (const [tex, acc] of byTex.entries()) {
        if (!acc.idx.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
        geo.setIndex(acc.idx);
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, shapeMat(tex));
        mesh.receiveShadow = true;
        mesh.name = `ground-poly-${tex}`;
        scene.add(mesh);
        groundPickMeshes.push(mesh);
      }
    }

    // 2) Draped road ribbons (crisp cobble/dirt avenues following exact polylines)
    if (Array.isArray(gs.ribbons) && gs.ribbons.length) {
      const byTex = new Map();
      for (const rib of gs.ribbons) {
        if (!Array.isArray(rib.pts) || rib.pts.length < 2) continue;
        const tex = rib.tex || 'dirt';
        if (!byTex.has(tex)) byTex.set(tex, { pos: [], uv: [], idx: [], base: 0 });
        const acc = byTex.get(tex);
        const hw = (rib.width ?? 4.5) * 0.5;
        const yOff = rib.yOff ?? 0.055;
        const tileM = tileMOf(tex);
        const pts = rib.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
          const dx = bx - ax, dz = bz - az;
          const len = Math.hypot(dx, dz);
          if (len < 0.2) continue;
          const nx = -dz / len, nz = dx / len;
          const segs = Math.max(1, Math.ceil(len / 6));
          for (let s = 0; s < segs; s++) {
            const t0 = s / segs, t1 = (s + 1) / segs;
            const x0 = ax + dx * t0, z0 = az + dz * t0;
            const x1 = ax + dx * t1, z1 = az + dz * t1;
            const v0x = x0 - nx * hw, v0z = z0 - nz * hw;
            const v1x = x0 + nx * hw, v1z = z0 + nz * hw;
            const v2x = x1 - nx * hw, v2z = z1 - nz * hw;
            const v3x = x1 + nx * hw, v3z = z1 + nz * hw;
            const h0 = rawTerrainHeightAt(v0x, v0z);
            const h1 = rawTerrainHeightAt(v1x, v1z);
            const h2 = rawTerrainHeightAt(v2x, v2z);
            const h3 = rawTerrainHeightAt(v3x, v3z);
            // Skip submerged road segments over rivers/sea (bridges span them)
            if (Math.min(h0, h1, h2, h3) < -0.55) continue;
            const bIdx = acc.base;
            acc.base += 4;
            acc.pos.push(
              v0x, h0 + yOff, v0z,
              v1x, h1 + yOff, v1z,
              v2x, h2 + yOff, v2z,
              v3x, h3 + yOff, v3z,
            );
            acc.uv.push(
              v0x / tileM, v0z / tileM,
              v1x / tileM, v1z / tileM,
              v2x / tileM, v2z / tileM,
              v3x / tileM, v3z / tileM,
            );
            acc.idx.push(bIdx, bIdx + 2, bIdx + 1, bIdx + 1, bIdx + 2, bIdx + 3);
          }
        }
      }
      for (const [tex, acc] of byTex.entries()) {
        if (!acc.idx.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
        geo.setIndex(acc.idx);
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, shapeMat(tex));
        mesh.receiveShadow = true;
        mesh.renderOrder = 1;
        mesh.name = `ground-roads-${tex}`;
        scene.add(mesh);
        groundPickMeshes.push(mesh);
      }
    }
  }

  // ---------- optional water plane (coastal harbors, rivers, canals) ----------
  let water = null;
  if (map.water && Number.isFinite(map.water.y)) {
    const wCfg = map.water;
    const b = map.bounds;
    const maxExtW = Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minZ), Math.abs(b.maxZ));
    const FAR_W = Math.max(320, maxExtW + 360);
    const waterMat = new THREE.MeshStandardMaterial({
      color: wCfg.color ?? 0x2b5d70,
      roughness: 0.24,
      metalness: 0.12,
      transparent: true,
      opacity: wCfg.opacity ?? 0.85,
      depthWrite: false,
    });
    const addWaterPlane = (x0, z0, x1, z1, name) => {
      const pw = x1 - x0, pd = z1 - z0;
      if (pw <= 0.1 || pd <= 0.1) return null;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd), waterMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, wCfg.y, (z0 + z1) / 2);
      m.receiveShadow = true;
      m.renderOrder = 2;
      m.name = name;
      scene.add(m);
      return m;
    };
    const meshes = [];
    const mainW = addWaterPlane(b.minX, b.minZ, b.maxX, b.maxZ, 'world-water');
    if (mainW) meshes.push(mainW);
    if (wCfg.seaEast) {
      const eastW = addWaterPlane(b.maxX, -FAR_W, FAR_W, FAR_W, 'world-water-east');
      if (eastW) meshes.push(eastW);
    }
    water = { y: wCfg.y, color: wCfg.color ?? 0x2b5d70, meshes };
  }

  for (const m of groundPickExtra) groundPickMeshes.push(m);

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
    poles,
    ledges,
    instances,
    roots,
    paint,
    torches: [],
    flameMats: [],
    minimapRects,
    catalog: publicCatalog,
    terrain,
    terrainHeightAt,
    rawTerrainHeightAt,
    terrainOpenings,
    terrainMeshes: terrainMeshes.map(e => e.mesh),
    updateTerrainMeshes,
    water,
    groundPickMeshes,
    queryColliders: (minX, minZ, maxX, maxZ, out) => colliderHash.query(minX, minZ, maxX, maxZ, out),
    queryCircles: (minX, minZ, maxX, maxZ, out) => circleHash.query(minX, minZ, maxX, maxZ, out),
    queryProfiles: (minX, minZ, maxX, maxZ, out) => profileHash.query(minX, minZ, maxX, maxZ, out),
    fogFar: map.fogFar || null,
    mapName: map.name,
    mapId,
    cells: map._stitchedCells || null,
    isMultiCell: !!map._multiCell,
    bounds: map.bounds,
    playerSpawn: map.playerSpawn,
    defaultZombies: map.defaultZombies || 0,
    zombieSpawns: map.zombieSpawns,
  };
}
