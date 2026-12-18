// Static world batcher (game runtime only; the editor keeps individual meshes
// so picking/selection still works on each prefab group).
//
// The prefab catalog is intentionally made of many small boxes/cylinders so
// authors can tweak anything. Rendering thousands of separate draw calls is
// what tanks FPS on the big market-town map, though. Before the first frame we
// bake all static prefab meshes into spatial chunks: one merged BufferGeometry
// per (chunk, material, shadow flags). Chunks stay independently frustum- and
// shadow-culled, so merging doesn't lose culling around the player.
//
// Animated descendants (flag cloth pivots) are excluded and left in place.

import * as THREE from 'three';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';

const _center = new THREE.Vector3();

function materialKey(mat) {
  return [
    mat.type,
    mat.color ? mat.color.getHexString() : '',
    mat.map ? mat.map.uuid : '',
    mat.emissive ? mat.emissive.getHexString() : '',
    mat.emissiveIntensity ?? '',
    mat.roughness ?? '',
    mat.metalness ?? '',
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
    mat.vertexColors ? 1 : 0,
    mat.flatShading ? 1 : 0,
    mat.wireframe ? 1 : 0,
  ].join('|');
}

function finishGeometry(src, matrixWorld) {
  for (const name of Object.keys(src.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') src.deleteAttribute(name);
  }
  if (!src.attributes.normal) src.computeVertexNormals();
  if (!src.attributes.uv) {
    const count = src.attributes.position.count;
    src.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  src.morphAttributes = {};
  src.clearGroups();
  src.applyMatrix4(matrixWorld);
  src.computeBoundingBox();
  return src;
}

function normalizedGeometry(mesh) {
  const src = mesh.geometry;
  return finishGeometry(src.index ? src.toNonIndexed() : src.clone(), mesh.matrixWorld);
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
    if (!mat || !(mat.isMeshStandardMaterial || mat.isMeshBasicMaterial)) continue;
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
    parts.push({ mat, geo: finishGeometry(flat, mesh.matrixWorld) });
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
      if (obj.isSkinnedMesh || isDynamic(obj)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (!mats.some((m) => m && (m.isMeshStandardMaterial || m.isMeshBasicMaterial))) return;
      meshes.push(obj);
    });
  }

  // Canonicalize materials with identical render properties so many
  // individually-constructed prefabs can share a single draw call.
  const matCache = new Map();
  const canonicalMaterial = (mat) => {
    const key = materialKey(mat);
    let m = matCache.get(key);
    if (!m) { m = mat; matCache.set(key, m); }
    return { key, mat: m };
  };

  const batches = new Map();
  const partCounts = new Map();
  const mergedCounts = new Map();
  for (const mesh of meshes) {
    const parts = Array.isArray(mesh.material) ? splitMaterialParts(mesh) : [{
      mat: mesh.material, geo: normalizedGeometry(mesh),
    }];
    if (!parts.length) continue;
    partCounts.set(mesh, parts.length);
    for (const part of parts) {
      const { key: mKey, mat } = canonicalMaterial(part.mat);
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

  return { group, chunks, sourceMeshes: meshes.length, batches: mergedBatches };
}
