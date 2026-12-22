// Shared 2D collision helpers for axis-aligned and rotated (OBB) colliders.
// Collider shape: { cx, cz, hw, hd, cos, sin, ry, minX, maxX, minZ, maxZ }.
// Local +X maps to world (cos, -sin), local +Z maps to world (sin, cos).

export function colliderLocalPoint(c, x, z) {
  const dx = x - c.cx, dz = z - c.cz;
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  return { lx: dx * cos - dz * sin, lz: dx * sin + dz * cos };
}

export function colliderLocalToWorldPoint(c, lx, lz) {
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  return { x: c.cx + lx * cos + lz * sin, z: c.cz - lx * sin + lz * cos };
}

export function colliderLocalToWorldDir(c, lx, lz) {
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  return { x: lx * cos + lz * sin, z: -lx * sin + lz * cos };
}

export function colliderWorldToLocalDir(c, x, z) {
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  return { x: x * cos - z * sin, z: x * sin + z * cos };
}

export function pointInCollider(c, x, z, pad = 0) {
  const dx = x - c.cx, dz = z - c.cz;
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
  return Math.abs(lx) <= c.hw + pad && Math.abs(lz) <= c.hd + pad;
}

// Circle (px,pz,radius) versus OBB collider. Returns null or a world-space
// push-out vector { nx, nz, pen } that moves the circle out of the box.
export function colliderCirclePush(c, px, pz, radius) {
  const dx = px - c.cx, dz = pz - c.cz;
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
  let clx = lx, clz = lz;
  if (clx < -c.hw) clx = -c.hw; else if (clx > c.hw) clx = c.hw;
  if (clz < -c.hd) clz = -c.hd; else if (clz > c.hd) clz = c.hd;
  let dlx = lx - clx, dlz = lz - clz;
  const d2 = dlx * dlx + dlz * dlz;
  if (d2 >= radius * radius) return null;
  let nlx, nlz, pen;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2);
    nlx = dlx / d; nlz = dlz / d;
    pen = radius - d;
  } else {
    // Circle centre is inside the box: push out through the nearest face.
    const pxFace = c.hw - Math.abs(lx);
    const pzFace = c.hd - Math.abs(lz);
    if (pxFace < pzFace) {
      nlx = lx >= 0 ? 1 : -1; nlz = 0; pen = pxFace + radius;
    } else {
      nlx = 0; nlz = lz >= 0 ? 1 : -1; pen = pzFace + radius;
    }
  }
  return { nx: nlx * cos + nlz * sin, nz: -nlx * sin + nlz * cos, pen };
}

// 2D segment (world space) vs OBB; returns { tmin, tmax } in [0,1] or null.
// Optional `out` avoids per-call allocation in LOS scans.
export function segmentColliderRange(x1, z1, x2, z2, c, out = null) {
  const cos = c.cos ?? 1, sin = c.sin ?? 0;
  const adx = x1 - c.cx, adz = z1 - c.cz;
  const alx = adx * cos - adz * sin, alz = adx * sin + adz * cos;
  const bdx = x2 - c.cx, bdz = z2 - c.cz;
  const blx = bdx * cos - bdz * sin, blz = bdx * sin + bdz * cos;
  const dx = blx - alx, dz = blz - alz;
  let tmin = 0, tmax = 1;
  if (Math.abs(dx) < 1e-9) {
    if (alx < -c.hw || alx > c.hw) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (-c.hw - alx) * inv, t2 = (c.hw - alx) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (Math.abs(dz) < 1e-9) {
    if (alz < -c.hd || alz > c.hd) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (-c.hd - alz) * inv, t2 = (c.hd - alz) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  const res = out || { tmin: 0, tmax: 0 };
  res.tmin = tmin; res.tmax = tmax;
  return res;
}

const _segRangeScratch = { tmin: 0, tmax: 0 };
// 2D segment (world space) vs OBB; returns entry t in [0,1] or null.
export function segmentColliderT(x1, z1, x2, z2, c) {
  const r = segmentColliderRange(x1, z1, x2, z2, c, _segRangeScratch);
  return r ? r.tmin : null;
}

export function colliderAabbExtents(c, w, d) {
  const cos = Math.abs(Math.cos(c.ry || 0)), sin = Math.abs(Math.sin(c.ry || 0));
  return { ex: cos * w / 2 + sin * d / 2, ez: sin * w / 2 + cos * d / 2 };
}
