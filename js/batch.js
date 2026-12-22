// Static world batcher (game runtime only; the editor keeps individual meshes
// so picking/selection still works on each prefab group).
//
// The prefab catalog is intentionally made of many small boxes/cylinders so
// authors can tweak anything. Rendering hundreds of separate draw calls with
// full PBR shaders is what bottlenecks mobile and integrated GPUs. Before the
// first frame we:
//   1. Downgrade matte static MeshStandardMaterials (roughness >= 0.7,
//      metalness <= 0.12) to MeshLambertMaterial (same diffuse BRDF, ~2-3x
//      cheaper fragment shader on Mali/Adreno/Intel).
//   2. Bake per-mesh diffuse colors into vertex colors so differently-colored
//      opaque props share ONE draw call per (chunk, texture/shader, shadow).
//   3. Merge geometries into spatial chunks so frustum & shadow culling stay tight.
//
// Animated descendants (flag cloth pivots) are excluded from geometry merging.

import * as THREE from 'three';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';

const _center = new THREE.Vector3();

function canConvertToLambert(mat) {
  if (!mat || !mat.isMeshStandardMaterial) return false;
  return !mat.metalnessMap && !mat.roughnessMap && !mat.normalMap && !mat.bumpMap && !mat.envMap;
}

function effectiveDiffuseColor(mat) {
  const c = mat.color ? mat.color.clone() : new THREE.Color(0xffffff);
  // Without an environment map, metallic PBR surfaces darken their diffuse term
  // by (1 - metalness). Apply a matching attenuation so iron/metal stays rich dark.
  const met = mat.metalness ?? 0;
  if (met > 0.05) c.multiplyScalar(Math.max(0.32, 1 - met * 0.65));
  return c;
}

function hasEmissive(mat) {
  return !!(mat.emissive && mat.emissive.getHex() !== 0 && (mat.emissiveIntensity ?? 1) > 0);
}

// Can this opaque material be merged across different diffuse colors by baking
// `mat.color` into vertex colors?
function canVertexColorMerge(mat) {
  if (!mat || mat.transparent || mat.vertexColors) return false;
  if (!(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial || mat.isMeshBasicMaterial)) return false;
  return true;
}

function materialKey(mat, useVertexColor) {
  const toLambert = canConvertToLambert(mat);
  const effectiveType = toLambert ? 'MeshLambertMaterial' : mat.type;
  return [
    effectiveType,
    useVertexColor ? 'VC' : (mat.color ? mat.color.getHexString() : ''),
    mat.map ? mat.map.uuid : '',
    mat.emissive ? mat.emissive.getHexString() : '',
    hasEmissive(mat) ? (mat.emissiveIntensity ?? 1) : 0,
    toLambert ? '' : (mat.roughness ?? ''),
    toLambert ? '' : (mat.metalness ?? ''),
    mat.transparent ? 1 : 0,
    mat.opacity ?? 1,
    mat.side ?? 0,
    mat.depthWrite ? 1 : 0,
    mat.depthTest ? 1 : 0,
    mat.alphaTest ?? 0,
    mat.blending ?? 1,
    mat.polygonOffset ? 1 : 0,
    mat.polygonOffsetFactor ?? 0,
    mat.polygonOffsetUnits ?? 0,
    useVertexColor ? 1 : (mat.vertexColors ? 1 : 0),
    mat.flatShading ? 1 : 0,
    mat.wireframe ? 1 : 0,
  ].join('|');
}

function buildBatchMaterial(src, useVertexColor) {
  const toLambert = canConvertToLambert(src);
  if (!toLambert && !useVertexColor) return src;
  const common = {
    color: useVertexColor ? new THREE.Color(0xffffff) : effectiveDiffuseColor(src),
    map: src.map || null,
    transparent: !!src.transparent,
    opacity: src.opacity ?? 1,
    side: src.side ?? THREE.FrontSide,
    depthWrite: src.depthWrite !== false,
    depthTest: src.depthTest !== false,
    alphaTest: src.alphaTest ?? 0,
    blending: src.blending ?? THREE.NormalBlending,
    polygonOffset: !!src.polygonOffset,
    polygonOffsetFactor: src.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: src.polygonOffsetUnits ?? 0,
    vertexColors: useVertexColor ? true : !!src.vertexColors,
    flatShading: !!src.flatShading,
    wireframe: !!src.wireframe,
    fog: src.fog !== false,
  };
  if (src.isMeshBasicMaterial) {
    return new THREE.MeshBasicMaterial(common);
  }
  if (toLambert || src.isMeshLambertMaterial) {
    if (src.emissive) {
      common.emissive = src.emissive.clone();
      common.emissiveIntensity = src.emissiveIntensity ?? 1;
    }
    return new THREE.MeshLambertMaterial(common);
  }
  const cloned = src.clone();
  if (useVertexColor) {
    cloned.color.setHex(0xffffff);
    cloned.vertexColors = true;
  }
  return cloned;
}

function finishGeometry(src, matrixWorld, bakeColor) {
  for (const name of Object.keys(src.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') src.deleteAttribute(name);
  }
  if (!src.attributes.normal) src.computeVertexNormals();
  const count = src.attributes.position.count;
  if (!src.attributes.uv) {
    src.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (bakeColor) {
    const colArr = new Float32Array(count * 3);
    const r = bakeColor.r, g = bakeColor.g, b = bakeColor.b;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      colArr[o] = r; colArr[o + 1] = g; colArr[o + 2] = b;
    }
    src.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  }
  src.morphAttributes = {};
  src.clearGroups();
  src.applyMatrix4(matrixWorld);
  src.computeBoundingBox();
  return src;
}

function normalizedGeometry(mesh, bakeColor) {
  const src = mesh.geometry;
  return finishGeometry(src.index ? src.toNonIndexed() : src.clone(), mesh.matrixWorld, bakeColor);
}

// Split a multi-material mesh (roofs, well rim) into one normalized geometry
// per material group so those pieces can join the regular material batches
// instead of costing a separate draw call per group.
function splitMaterialParts(mesh) {
  const src = mesh.geometry;
  const mats = mesh.material;
  const allMat = Array.isArray(mats) ? mats : [mats];
  const groups = src.groups.length
    ? src.groups
    : [{ start: 0, count: src.index ? src.index.count : src.attributes.position.count, materialIndex: 0 }];
  const parts = [];
  for (const grp of groups) {
    const mat = allMat[grp.materialIndex] || allMat[0];
    if (!mat || !(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial || mat.isMeshBasicMaterial)) continue;
    const idx = [];
    if (src.index) {
      for (let i = grp.start; i < grp.start + grp.count; i++) idx.push(src.index.getX(i));
    } else {
      for (let i = grp.start; i < grp.start + grp.count; i++) idx.push(i);
    }
    if (!idx.length) continue;
    const sub = src.clone();
    sub.setIndex(idx);
    const flat = sub.toNonIndexed();
    const useVC = canVertexColorMerge(mat);
    const bakeCol = useVC ? effectiveDiffuseColor(mat) : null;
    parts.push({ mat, useVC, geo: finishGeometry(flat, mesh.matrixWorld, bakeCol) });
  }
  return parts;
}

export function batchStaticWorld(world, scene, opts = {}) {
  const CHUNK = opts.chunk ?? 32;
  const roots = world.roots || {};
  const rootList = Object.values(roots);
  if (!rootList.length) return { group: null, chunks: [], sourceMeshes: 0, batches: 0 };

  const dynamicRoots = new Set();
  for (const f of world.flags || []) {
    if (f.clothPivot) dynamicRoots.add(f.clothPivot);
  }
  for (const p of world.poles || []) {
    if (p.group) dynamicRoots.add(p.group);
  }
  const isDynamic = (obj) => {
    for (let o = obj; o; o = o.parent) if (dynamicRoots.has(o)) return true;
    return false;
  };

  scene.updateMatrixWorld(true);
  const b = world.bounds || { minX: 0, minZ: 0 };

  const meshes = [];
  for (const root of rootList) {
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || !obj.material) return;
      if (obj.isSkinnedMesh || obj.userData?.editorPickProxy || isDynamic(obj)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (mats.every((m) => !m || m.visible === false)) return;
      if (!mats.some((m) => m && (m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshBasicMaterial))) return;
      meshes.push(obj);
    });
  }

  // Canonicalize materials with identical render properties (with diffuse colors
  // folded into vertex colors) so hundreds of colored props merge into a handful
  // of Lambert draw calls per chunk.
  const matCache = new Map();
  const canonicalMaterial = (mat, useVC) => {
    const key = materialKey(mat, useVC);
    let m = matCache.get(key);
    if (!m) { m = buildBatchMaterial(mat, useVC); matCache.set(key, m); }
    return { key, mat: m };
  };

  const batches = new Map();
  const partCounts = new Map();
  const mergedCounts = new Map();
  for (const mesh of meshes) {
    let parts;
    if (Array.isArray(mesh.material)) {
      parts = splitMaterialParts(mesh);
    } else {
      const useVC = canVertexColorMerge(mesh.material);
      const bakeCol = useVC ? effectiveDiffuseColor(mesh.material) : null;
      parts = [{ mat: mesh.material, useVC, geo: normalizedGeometry(mesh, bakeCol) }];
    }
    if (!parts.length) continue;
    partCounts.set(mesh, parts.length);
    for (const part of parts) {
      const { key: mKey, mat } = canonicalMaterial(part.mat, part.useVC);
      const geo = part.geo;
      const c = geo.boundingBox.getCenter(_center);
      const cx = Math.floor((c.x - (b.minX ?? 0)) / CHUNK);
      const cz = Math.floor((c.z - (b.minZ ?? 0)) / CHUNK);
      const key = `${cx}:${cz}|${mKey}|${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder || 0}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = {
          mat, geos: [], owners: [],
          castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow,
          renderOrder: mesh.renderOrder || 0, frustumCulled: mesh.frustumCulled !== false,
        };
        batches.set(key, batch);
      }
      batch.geos.push(geo);
      batch.owners.push(mesh);
    }
  }

  const group = new THREE.Group();
  group.name = 'StaticBatches';
  scene.add(group);
  const chunks = [];
  let mergedBatches = 0;

  for (const batch of batches.values()) {
    const geo = mergeGeometries(batch.geos, false);
    for (const g of batch.geos) g.dispose();
    if (!geo) continue; // leave originals untouched if a merge ever fails
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const mesh = new THREE.Mesh(geo, batch.mat);
    mesh.name = 'static-batch';
    mesh.castShadow = batch.castShadow;
    mesh.receiveShadow = batch.receiveShadow;
    mesh.renderOrder = batch.renderOrder;
    mesh.frustumCulled = batch.frustumCulled;
    group.add(mesh);
    chunks.push(mesh);
    mergedBatches++;
    for (const owner of batch.owners) {
      mergedCounts.set(owner, (mergedCounts.get(owner) || 0) + 1);
    }
  }

  // Remove a source mesh only once every one of its material parts merged.
  for (const mesh of meshes) {
    if (mergedCounts.get(mesh) === partCounts.get(mesh) && mesh.parent) mesh.parent.remove(mesh);
  }

  // Dynamic roots (toppleable pole groups and flag cloth pivots) stay separate
  // for transforms, but each group can still be collapsed from 5-12 child
  // meshes down to 1-2 merged meshes (per material/shadow config). This cuts
  // hundreds of individual draw calls on market-town/ghost-coast.
  const dynamicMergeRoots = new Set();
  const clothPivots = new Set();
  for (const f of world.flags || []) if (f.clothPivot) clothPivots.add(f.clothPivot);
  for (const p of world.poles || []) if (p.group) dynamicMergeRoots.add(p.group);
  for (const cp of clothPivots) dynamicMergeRoots.add(cp);
  const _invRoot = new THREE.Matrix4();
  const _localMeshMatrix = new THREE.Matrix4();
  let dynamicMerged = 0;
  for (const root of dynamicMergeRoots) {
    root.updateWorldMatrix(true, true);
    _invRoot.copy(root.matrixWorld).invert();
    const skipSet = clothPivots.has(root) ? null : clothPivots;
    const source = [];
    root.traverse((obj) => {
      if (!obj.isMesh || obj.isSkinnedMesh || !obj.geometry || !obj.material) return;
      if (obj.userData?.editorPickProxy) return;
      if (skipSet) {
        for (let p = obj.parent; p && p !== root; p = p.parent) {
          if (skipSet.has(p)) return;
        }
      }
      source.push(obj);
    });
    if (source.length < 2) continue;
    const localBatches = new Map();
    for (const mesh of source) {
      let parts;
      if (Array.isArray(mesh.material)) {
        parts = splitMaterialParts(mesh);
      } else {
        const useVC = canVertexColorMerge(mesh.material);
        const bakeCol = useVC ? effectiveDiffuseColor(mesh.material) : null;
        parts = [{ mat: mesh.material, useVC, geo: normalizedGeometry(mesh, bakeCol) }];
      }
      if (!parts || !parts.length) continue;
      for (const part of parts) {
        part.geo.applyMatrix4(_invRoot);
        const { key: mKey, mat } = canonicalMaterial(part.mat, part.useVC);
        const key = `${mKey}|${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder || 0}`;
        let b = localBatches.get(key);
        if (!b) {
          b = { mat, geos: [], castShadow: !!mesh.castShadow, receiveShadow: !!mesh.receiveShadow, renderOrder: mesh.renderOrder || 0 };
          localBatches.set(key, b);
        }
        b.geos.push(part.geo);
      }
    }
    if (!localBatches.size) continue;
    for (const b of localBatches.values()) {
      const merged = mergeGeometries(b.geos, false);
      for (const g of b.geos) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const mergedMesh = new THREE.Mesh(merged, b.mat);
      mergedMesh.name = 'dynamic-group-merged';
      mergedMesh.castShadow = b.castShadow;
      mergedMesh.receiveShadow = b.receiveShadow;
      mergedMesh.renderOrder = b.renderOrder;
      root.add(mergedMesh);
      dynamicMerged++;
    }
    for (const mesh of source) if (mesh.parent) mesh.parent.remove(mesh);
  }

  // Downgrade remaining matte PBR meshes (ground planes, flag cloth, walls) to
  // MeshLambertMaterial so full-screen terrain pixels skip GGX microfacet math.
  const lambertCache = new Map();
  const convertMat = (m) => {
    if (!canConvertToLambert(m)) return m;
    let l = lambertCache.get(m);
    if (!l) {
      l = buildBatchMaterial(m, false);
      lambertCache.set(m, l);
    }
    return l;
  };
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.material || obj.name === 'static-batch') return;
    if (Array.isArray(obj.material)) obj.material = obj.material.map(convertMat);
    else obj.material = convertMat(obj.material);
  });

  return { group, chunks, sourceMeshes: meshes.length, batches: mergedBatches, dynamicMerged };
}
