// Shared climb-target & ledge extraction for both game runtime (js/game.js) and
// level editor visualization (js/editor.js).
//
// Supports:
//   - Auto-generated box/circle/eave ledges from colliders & buildingProfiles
//   - Per-instance `noClimb` face masks (['N','S','E','W','eaves','all']) to
//     restrict damaged or slick building sides in the editor
//   - Custom 3D segment ledges (`traversal.ledge` -> world.ledges):
//       * `block: false, mantle: true`  -> climb-up ledge on arbitrary geometry
//       * `block: false, mantle: false` -> mid-wall shimmy handhold (no mantle)
//       * `block: true`                 -> no-climb damage zone that slices
//                                          overlapping auto-generated ledges
import { colliderLocalToWorldPoint, colliderLocalToWorldDir } from './collision.js';

function hasNoClimb(list, tag) {
  return Array.isArray(list) && (list.includes('all') || list.includes(tag));
}

function roofWorldPoint(pr, lx, lz) {
  const ry = pr.ry || 0;
  const c = Math.cos(ry), s = Math.sin(ry);
  return { x: pr.x + lx * c + lz * s, z: pr.z - lx * s + lz * c };
}

function makeSegment(x1, z1, x2, z2, topY, nx, nz, extra = {}) {
  const dx = x2 - x1, dz = z2 - z1;
  const width = Math.hypot(dx, dz);
  if (width < 0.2) return null;
  return {
    kind: extra.kind || 'ledge',
    topY,
    ox: x1, oz: z1,
    tx: dx / width, tz: dz / width,
    nx, nz,
    width,
    mantle: extra.mantle !== false,
    custom: !!extra.custom,
    sourceCollider: extra.sourceCollider || null,
  };
}

// Convert a rectangular collider's 4 top edges (N=-Z, S=+Z, E=+X, W=-X) into
// oriented ledge segments, honoring its `noClimb` face list.
function rectFaceSegments(c) {
  const faces = [
    { tag: 'N', x1: -c.hw, z1: -c.hd, x2:  c.hw, z2: -c.hd, nlx:  0, nlz: -1 },
    { tag: 'E', x1:  c.hw, z1: -c.hd, x2:  c.hw, z2:  c.hd, nlx:  1, nlz:  0 },
    { tag: 'S', x1:  c.hw, z1:  c.hd, x2: -c.hw, z2:  c.hd, nlx:  0, nlz:  1 },
    { tag: 'W', x1: -c.hw, z1:  c.hd, x2: -c.hw, z2: -c.hd, nlx: -1, nlz:  0 },
  ];
  const active = [];
  const blocked = [];
  for (const f of faces) {
    const p1 = colliderLocalToWorldPoint(c, f.x1, f.z1);
    const p2 = colliderLocalToWorldPoint(c, f.x2, f.z2);
    const n = colliderLocalToWorldDir(c, f.nlx, f.nlz);
    const seg = makeSegment(p1.x, p1.z, p2.x, p2.z, c.topY, n.x, n.z, {
      kind: 'ledge', mantle: true, custom: false, sourceCollider: c,
    });
    if (!seg) continue;
    if (hasNoClimb(c.noClimb, f.tag)) blocked.push(seg);
    else active.push(seg);
  }
  return { active, blocked };
}

// Check whether a blocker segment sits close enough in Y & XZ to slice `seg`.
function blockerIntervalOnSegment(seg, blk) {
  if (Math.abs(seg.topY - blk.topY) > 1.05) return null;
  const bx1 = blk.ox, bz1 = blk.oz;
  const bx2 = blk.ox + blk.tx * blk.width, bz2 = blk.oz + blk.tz * blk.width;
  // Project both blocker endpoints onto `seg`'s tangent (u) and normal (v) axes.
  const u1 = (bx1 - seg.ox) * seg.tx + (bz1 - seg.oz) * seg.tz;
  const v1 = (bx1 - seg.ox) * seg.nx + (bz1 - seg.oz) * seg.nz;
  const u2 = (bx2 - seg.ox) * seg.tx + (bz2 - seg.oz) * seg.tz;
  const v2 = (bx2 - seg.ox) * seg.nx + (bz2 - seg.oz) * seg.nz;
  const minU = Math.min(u1, u2) - 0.25;
  const maxU = Math.max(u1, u2) + 0.25;
  if (maxU <= 0 || minU >= seg.width) return null;
  // Closest lateral distance between the blocker line and `seg` over the overlap.
  const perpDist = (v1 * v2 <= 0) ? 0 : Math.min(Math.abs(v1), Math.abs(v2));
  if (perpDist > 0.92) return null;
  return [Math.max(0, minU), Math.min(seg.width, maxU)];
}

function sliceSegmentByBlockers(seg, blockers) {
  if (!blockers.length) return [seg];
  const cuts = [];
  for (const blk of blockers) {
    const iv = blockerIntervalOnSegment(seg, blk);
    if (iv) cuts.push(iv);
  }
  if (!cuts.length) return [seg];
  cuts.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const iv of cuts) {
    if (!merged.length || iv[0] > merged[merged.length - 1][1]) merged.push([iv[0], iv[1]]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
  }
  const out = [];
  let cursor = 0;
  for (const [a, b] of merged) {
    if (a - cursor >= 0.45) {
      out.push({
        ...seg,
        ox: seg.ox + seg.tx * cursor,
        oz: seg.oz + seg.tz * cursor,
        width: a - cursor,
      });
    }
    cursor = Math.max(cursor, b);
  }
  if (seg.width - cursor >= 0.45) {
    out.push({
      ...seg,
      ox: seg.ox + seg.tx * cursor,
      oz: seg.oz + seg.tz * cursor,
      width: seg.width - cursor,
    });
  }
  return out;
}

function rectNearAnyBlocker(c, blockers) {
  if (!blockers.length) return false;
  for (const blk of blockers) {
    if (Math.abs(c.topY - blk.topY) > 1.05) continue;
    const x1 = blk.ox, z1 = blk.oz;
    const x2 = blk.ox + blk.tx * blk.width, z2 = blk.oz + blk.tz * blk.width;
    const bMinX = Math.min(x1, x2) - 1.1, bMaxX = Math.max(x1, x2) + 1.1;
    const bMinZ = Math.min(z1, z2) - 1.1, bMaxZ = Math.max(z1, z2) + 1.1;
    if (bMaxX >= c.minX && bMinX <= c.maxX && bMaxZ >= c.minZ && bMinZ <= c.maxZ) return true;
  }
  return false;
}

export function buildClimbTargets(world) {
  const colliders = world.colliders || [];
  const circles = world.circles || [];
  const buildingProfiles = world.buildingProfiles || [];
  const rawLedges = world.ledges || [];

  const targets = [];
  const blockedSegments = [];
  const blockers = [];

  // 1) Parse editor-authored custom ledges & no-climb damage blockers first.
  for (const l of rawLedges) {
    const dx = l.x2 - l.x1, dz = l.z2 - l.z1;
    const width = Math.hypot(dx, dz);
    if (width < 0.25) continue;
    const tx = dx / width, tz = dz / width;
    // Outward normal: right-hand perpendicular of A->B (flipped when l.flip is true).
    const nx = l.flip ? -tz : tz;
    const nz = l.flip ? tx : -tx;
    const seg = {
      kind: 'ledge',
      topY: l.topY,
      ox: l.x1, oz: l.z1,
      tx, tz, nx, nz, width,
      mantle: l.mantle !== false,
      custom: true,
      block: !!l.block,
    };
    if (l.block) {
      blockers.push(seg);
      blockedSegments.push(seg);
    } else {
      targets.push(seg);
    }
  }

  // 2) Rectangular colliders (buildings, walls, towers, poles).
  for (const c of colliders) {
    if (!Number.isFinite(c.topY) || c.topY < 1.6) continue;
    const hasMask = Array.isArray(c.noClimb) && c.noClimb.length > 0;
    const allBlocked = hasNoClimb(c.noClimb, 'all');
    if (allBlocked) {
      const { active, blocked } = rectFaceSegments(c);
      blockedSegments.push(...active, ...blocked);
      continue;
    }
    if (hasMask || rectNearAnyBlocker(c, blockers)) {
      const { active, blocked } = rectFaceSegments(c);
      blockedSegments.push(...blocked);
      for (const seg of active) {
        const sliced = sliceSegmentByBlockers(seg, blockers);
        for (const s of sliced) targets.push(s);
      }
    } else {
      targets.push({
        kind: 'rect',
        topY: c.topY, minY: c.minY || 0,
        cx: c.cx, cz: c.cz, hw: c.hw, hd: c.hd,
        cos: c.cos, sin: c.sin, ry: c.ry,
      });
    }
  }

  // 3) Circular colliders (market stalls, lamp posts, silos).
  for (const c of circles) {
    if (!Number.isFinite(c.topY) || c.topY < 1.6) continue;
    if (hasNoClimb(c.noClimb, 'all')) continue;
    targets.push({ kind: 'circle', topY: c.topY, cx: c.x, cz: c.z, r: c.r });
  }

  // 4) Overhanging roof eave lips (local +/-Z faces of sloped roofs).
  for (const pr of buildingProfiles) {
    const rw = pr.roofW ?? pr.w, rd = pr.roofD ?? pr.d;
    if (rd <= (pr.d ?? rd) + 0.05) continue;
    const ry = pr.ry || 0;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const eavesBlocked = hasNoClimb(pr.noClimb, 'eaves');
    for (const sign of [1, -1]) {
      const faceTag = sign > 0 ? 'S' : 'N';
      const start = roofWorldPoint(pr, -rw / 2, sign * rd / 2);
      const seg = {
        kind: 'eave',
        topY: pr.wallH,
        ox: start.x, oz: start.z,
        tx: cos, tz: -sin,
        nx: sign * sin, nz: sign * cos,
        width: rw,
        mantle: true,
        custom: false,
      };
      if (eavesBlocked || hasNoClimb(pr.noClimb, faceTag)) {
        blockedSegments.push(seg);
      } else {
        const sliced = sliceSegmentByBlockers(seg, blockers);
        for (const s of sliced) targets.push(s);
      }
    }
  }

  return { targets, blockedSegments };
}
