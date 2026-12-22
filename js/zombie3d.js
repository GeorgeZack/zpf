import * as THREE from 'three';
import { computeLimbSegment } from './rig.js';

// GPU-instanced articulated humanoid zombie renderer.
// Renders all zombies in at most 3 draw calls total (one InstancedMesh per LOD tier):
//   - LOD0 (near): 11 articulated parts (pelvis, torso, head, 2x upper/forearm, 2x thigh/shin)
//   - LOD1 (mid) :  6 articulated parts (torso, head, 2x arm, 2x leg)
//   - LOD2 (far) :  2 parts (body silhouette + head)

const LOD_SPECS = [
  { w: 9, h: 7, parts: 11 }, // L0 near (full jointed humanoid)
  { w: 7, h: 5, parts: 6  }, // L1 mid  (simplified limbed humanoid)
  { w: 6, h: 4, parts: 2  }, // L2 far  (fast crowd silhouette)
];

const ZOMBIE_FAMILIES = ['green', 'black', 'yellow', 'brown'];

function frac(x) { return x - Math.floor(x); }

// Deterministic unique shade generator across green, black, yellow, and brown.
// Returns 4 harmonious part shades (torso, head, arms, legs) in the same unique family shade.
export function makeZombieColors(id) {
  const n = (Math.abs(id | 0) + 1);
  const famIdx = (n - 1) & 3;
  const family = ZOMBIE_FAMILIES[famIdx];
  const k = Math.floor((n - 1) / 4) + 1;

  // R3 additive low-discrepancy sequence (3D golden-ratio equivalents)
  const u = frac(0.5 + k * 0.8191725133961644);
  const v = frac(0.5 + k * 0.6710436067037893);
  const w = frac(0.5 + k * 0.5497004779019703);
  const micro = (((n * 2654435761) >>> 0) & 255) / 255;

  let h = 0, s = 0, l = 0;
  if (family === 'green') {
    // Moss, olive, chartreuse, swamp, pine, sage, lichen, forest (pure greens, no teal)
    h = 0.21 + u * 0.145;
    s = 0.26 + v * 0.48;
    l = 0.15 + w * 0.30;
  } else if (family === 'black') {
    // Pitch, charcoal, obsidian, soot, dark ash, tar
    h = frac(u + micro * 0.15);
    s = 0.02 + v * 0.11;
    l = 0.035 + w * 0.115;
  } else if (family === 'yellow') {
    // Ochre, mustard, sulfur, bone-yellow, straw, brass, amber-gold
    h = 0.114 + u * 0.056;
    s = 0.42 + v * 0.44;
    l = 0.34 + w * 0.30;
  } else {
    // Brown: umber, sienna, chestnut, peat, rust-mud, clay, walnut, bark
    h = 0.032 + u * 0.068;
    s = 0.26 + v * 0.40;
    l = 0.13 + w * 0.26;
  }

  const torso = new THREE.Color().setHSL(frac(h), THREE.MathUtils.clamp(s, 0, 1), THREE.MathUtils.clamp(l, 0.035, 0.78));

  const headDeltaL = family === 'black'
    ? (0.04 + micro * 0.035)
    : (l < 0.26 ? (0.055 + micro * 0.035) : (micro < 0.5 ? -0.04 : 0.06));
  const head = new THREE.Color().setHSL(
    frac(h + (micro - 0.5) * 0.02),
    THREE.MathUtils.clamp(s + (family === 'black' ? 0.01 : -0.04), 0.01, 0.92),
    THREE.MathUtils.clamp(l + headDeltaL, 0.065, 0.84),
  );

  const armDeltaL = family === 'black' ? (0.02 + micro * 0.02) : (l < 0.24 ? 0.03 : -0.035);
  const arms = new THREE.Color().setHSL(
    frac(h + (0.5 - micro) * 0.015),
    THREE.MathUtils.clamp(s * 0.92, 0.01, 0.90),
    THREE.MathUtils.clamp(l + armDeltaL, 0.045, 0.80),
  );

  const legDeltaL = family === 'black' ? -0.015 : -0.065;
  const legs = new THREE.Color().setHSL(
    frac(h - 0.008),
    THREE.MathUtils.clamp(s * 0.88, 0.01, 0.88),
    THREE.MathUtils.clamp(l + legDeltaL, 0.028, 0.72),
  );

  return { family, body: torso, torso, head, arms, legs };
}

export async function createZombie3DSystem(scene, opts = {}) {
  const t0 = performance.now();
  const mobile = !!opts.mobile;
  let maxZombies = Math.max(64, opts.maxCount || 1100);
  const lodDists = opts.lodDists || (mobile ? [18, 42] : [25, 58]);
  let lodDistSq0 = lodDists[0] * lodDists[0];
  let lodDistSq1 = lodDists[1] * lodDists[1];
  // Per-frame LOD budgets keep dense close-up hordes (e.g. 500+ zombies in one alley)
  // well within laptop triangle budgets while keeping the closest zombies full 11-part.
  const maxLod0Zombies = opts.maxLod0 || (mobile ? 60 : 120);
  const maxLod1Zombies = opts.maxLod1 || (mobile ? 160 : 260);

  const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const geometries = LOD_SPECS.map((sp) => new THREE.SphereGeometry(1, sp.w, sp.h));
  const trisPerPart = geometries.map((g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3));

  const white = new THREE.Color(0xffffff);
  let lodMeshes = [];
  let lodPartCaps = [0, 0, 0];
  let lodPartCounts = [0, 0, 0];
  const lodCounts = [0, 0, 0];

  function buildMeshes(zCap) {
    for (const m of lodMeshes) scene.remove(m);
    // LOD0 and LOD1 emit at most their per-frame budgets, so never allocate
    // capacity for all zombies on every tier (saves ~4x buffer memory/upload).
    const zombieCaps = [
      Math.max(1, Math.min(zCap, maxLod0Zombies)),
      Math.max(1, Math.min(zCap, maxLod1Zombies)),
      zCap,
    ];
    lodMeshes = geometries.map((geo, li) => {
      const cap = zombieCaps[li] * LOD_SPECS[li].parts;
      lodPartCaps[li] = cap;
      const m = new THREE.InstancedMesh(geo, material, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, white);
      if (m.instanceColor) m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = false;
      // Far silhouettes skip the shadow-receive sample.
      m.receiveShadow = li < 2;
      scene.add(m);
      return m;
    });
  }
  buildMeshes(maxZombies);

  function ensureCapacity(needZombies) {
    if (needZombies <= maxZombies) return;
    while (maxZombies < needZombies) maxZombies = Math.ceil(maxZombies * 1.5);
    buildMeshes(maxZombies);
  }

  function setLodDistances(d0, d1) {
    lodDistSq0 = d0 * d0;
    lodDistSq1 = d1 * d1;
  }

  function beginFrame(needZombies = 0) {
    if (needZombies > maxZombies) ensureCapacity(needZombies);
    lodPartCounts[0] = 0; lodPartCounts[1] = 0; lodPartCounts[2] = 0;
    lodCounts[0] = 0; lodCounts[1] = 0; lodCounts[2] = 0;
  }

  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3();
  const _mat = new THREE.Matrix4();
  const _midFoot = new THREE.Vector3();

  function writeColor(mesh, idx, color) {
    const arr = mesh.instanceColor.array;
    const o = idx * 3;
    arr[o] = color.r; arr[o + 1] = color.g; arr[o + 2] = color.b;
  }

  function emitPart(mesh, idx, pos, quat, scale, color) {
    _mat.compose(pos, quat, scale);
    _mat.toArray(mesh.instanceMatrix.array, idx * 16);
    writeColor(mesh, idx, color);
  }

  function emitLimb(mesh, idx, pA, pB, rx, rz, color, pad = 1.15) {
    computeLimbSegment(pA, pB, rx, rz, _pos, _quat, _scale, pad);
    _mat.compose(_pos, _quat, _scale);
    _mat.toArray(mesh.instanceMatrix.array, idx * 16);
    writeColor(mesh, idx, color);
  }

  function chooseLod(distSq = 0) {
    let li = distSq < lodDistSq0 ? 0 : (distSq < lodDistSq1 ? 1 : 2);
    if (li === 0 && lodCounts[0] >= maxLod0Zombies) li = 1;
    if (li === 1 && lodCounts[1] >= maxLod1Zombies) li = 2;
    return li;
  }

  // Pushes an articulated humanoid skeleton into the appropriate LOD InstancedMesh.
  function pushHumanoid(skel, colors, distSq = 0, forcedLod = -1) {
    let li = forcedLod >= 0 ? forcedLod : chooseLod(distSq);
    if (li === 0 && lodCounts[0] >= maxLod0Zombies) li = 1;
    if (li === 1 && lodCounts[1] >= maxLod1Zombies) li = 2;
    const need = LOD_SPECS[li].parts;
    const idx = lodPartCounts[li];
    if (idx + need > lodPartCaps[li]) return;
    const mesh = lodMeshes[li];
    const sc = skel.scale || 1;
    const bw = skel.buildW || 1;
    const cTorso = colors.torso;
    const cHead = colors.head;
    const cArms = colors.arms;
    const cLegs = colors.legs;

    if (li === 0) {
      // Full 11-part articulated humanoid: pelvis, torso, head, 4 arm segments, 4 leg segments
      _scale.set(0.185 * bw * sc, 0.142 * sc, 0.142 * bw * sc);
      emitPart(mesh, idx, skel.pelvis, skel.pelvisQ, _scale, cLegs);

      _scale.set(0.215 * bw * sc, 0.26 * sc, 0.148 * bw * sc);
      emitPart(mesh, idx + 1, skel.chest, skel.spineQ, _scale, cTorso);

      _scale.set(0.138 * sc, 0.168 * sc, 0.152 * sc);
      emitPart(mesh, idx + 2, skel.head, skel.headQ, _scale, cHead);

      const uaR = 0.068 * bw * sc;
      const faR = 0.056 * bw * sc;
      emitLimb(mesh, idx + 3, skel.shL, skel.elL, uaR, uaR, cArms, 1.22);
      emitLimb(mesh, idx + 4, skel.elL, skel.handL, faR, faR, cArms, 1.20);
      emitLimb(mesh, idx + 5, skel.shR, skel.elR, uaR, uaR, cArms, 1.22);
      emitLimb(mesh, idx + 6, skel.elR, skel.handR, faR, faR, cArms, 1.20);

      const thR = 0.092 * bw * sc;
      const shR = 0.072 * bw * sc;
      emitLimb(mesh, idx + 7, skel.hipL, skel.kneeL, thR, thR * 1.05, cLegs, 1.22);
      emitLimb(mesh, idx + 8, skel.kneeL, skel.footL, shR, shR * 1.05, cLegs, 1.18);
      emitLimb(mesh, idx + 9, skel.hipR, skel.kneeR, thR, thR * 1.05, cLegs, 1.22);
      emitLimb(mesh, idx + 10, skel.kneeR, skel.footR, shR, shR * 1.05, cLegs, 1.18);
    } else if (li === 1) {
      // Mid-range 6-part humanoid: torso, head, 2 full arms, 2 full legs
      emitLimb(mesh, idx, skel.pelvis, skel.neck, 0.21 * bw * sc, 0.145 * bw * sc, cTorso, 1.24);

      _scale.set(0.145 * sc, 0.172 * sc, 0.155 * sc);
      emitPart(mesh, idx + 1, skel.head, skel.headQ, _scale, cHead);

      const aR = 0.065 * bw * sc;
      const lR = 0.084 * bw * sc;
      emitLimb(mesh, idx + 2, skel.shL, skel.handL, aR, aR, cArms, 1.12);
      emitLimb(mesh, idx + 3, skel.shR, skel.handR, aR, aR, cArms, 1.12);
      emitLimb(mesh, idx + 4, skel.hipL, skel.footL, lR, lR, cLegs, 1.10);
      emitLimb(mesh, idx + 5, skel.hipR, skel.footR, lR, lR, cLegs, 1.10);
    } else {
      // Far 2-part silhouette: full body + head
      _midFoot.addVectors(skel.footL, skel.footR).multiplyScalar(0.5);
      emitLimb(mesh, idx, _midFoot, skel.neck, 0.24 * bw * sc, 0.18 * bw * sc, cTorso, 1.08);

      _scale.set(0.165 * sc, 0.19 * sc, 0.165 * sc);
      emitPart(mesh, idx + 1, skel.head, skel.headQ, _scale, cHead);
    }

    lodPartCounts[li] = idx + need;
    lodCounts[li]++;
  }

  function endFrame() {
    for (let li = 0; li < lodMeshes.length; li++) {
      const m = lodMeshes[li];
      const n = lodPartCounts[li];
      m.count = n;
      m.visible = n > 0;
      if (n > 0) {
        const mat = m.instanceMatrix;
        if (mat.clearUpdateRanges) {
          mat.clearUpdateRanges();
          mat.addUpdateRange(0, n * 16);
        }
        mat.needsUpdate = true;
        const col = m.instanceColor;
        if (col) {
          if (col.clearUpdateRanges) {
            col.clearUpdateRanges();
            col.addUpdateRange(0, n * 3);
          }
          col.needsUpdate = true;
        }
      }
    }
  }

  function hide() {
    for (let li = 0; li < lodMeshes.length; li++) {
      lodPartCounts[li] = 0;
      lodCounts[li] = 0;
      lodMeshes[li].count = 0;
      lodMeshes[li].visible = false;
    }
  }

  const bakeMs = +(performance.now() - t0).toFixed(2);
  const stats = {
    mode: 'humanoid-rig',
    tris: trisPerPart[0] * LOD_SPECS[0].parts,
    lods: LOD_SPECS.map((sp, i) => ({ tris: trisPerPart[i] * sp.parts, parts: sp.parts })),
    bakeMs,
  };

  return {
    mesh: lodMeshes[0],
    lodMeshes,
    lodCounts,
    clips: ['stand', 'walk', 'run', 'lean', 'stumble', 'climb', 'crawl', 'crouch', 'sit', 'fall', 'attack', 'ragdoll'],
    stats,
    setLodDistances,
    ensureCapacity,
    beginFrame,
    chooseLod,
    pushHumanoid,
    endFrame,
    hide,
  };
}
