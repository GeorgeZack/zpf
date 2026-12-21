import * as THREE from 'three';

// Shared articulated 11-part humanoid skeleton (pelvis, torso, head,
// 2x upper arms, 2x forearms, 2x thighs, 2x shins) used by both the
// player's 3rd-person avatar and all GPU-instanced zombies.
//
// Unified local convention: +Y = up, +Z = forward, +X = left.
// All functions write into pre-allocated structs (zero per-frame allocations).

export const RIG_DIMS = {
  pelvisY: 0.86,
  spineBaseY: 0.08,
  chestY: 0.24,
  neckY: 0.45,
  headOffY: 0.155,
  headOffZ: 0.018,
  shoulderX: 0.215,
  shoulderY: 0.39,
  hipX: 0.112,
  hipY: -0.04,
  upperArm: 0.30,
  foreArm: 0.28,
  thigh: 0.43,
  shin: 0.42,
};

export function createHumanoidSkeleton() {
  return {
    scale: 1,
    buildW: 1,
    pelvis: new THREE.Vector3(),
    spineBase: new THREE.Vector3(),
    chest: new THREE.Vector3(),
    neck: new THREE.Vector3(),
    head: new THREE.Vector3(),
    shL: new THREE.Vector3(),
    elL: new THREE.Vector3(),
    handL: new THREE.Vector3(),
    shR: new THREE.Vector3(),
    elR: new THREE.Vector3(),
    handR: new THREE.Vector3(),
    hipL: new THREE.Vector3(),
    kneeL: new THREE.Vector3(),
    footL: new THREE.Vector3(),
    hipR: new THREE.Vector3(),
    kneeR: new THREE.Vector3(),
    footR: new THREE.Vector3(),
    pelvisQ: new THREE.Quaternion(),
    spineQ: new THREE.Quaternion(),
    headQ: new THREE.Quaternion(),
  };
}

export function createPoseParams() {
  return {
    pelvisX: 0, pelvisY: RIG_DIMS.pelvisY, pelvisZ: 0,
    pelvisPitch: 0, pelvisRoll: 0, pelvisYaw: 0,
    spinePitch: 0, spineRoll: 0, spineYaw: 0,
    headPitch: 0, headRoll: 0, headYaw: 0,
    legFramePitch: 0,
    armLPitch: 0.06, armLRoll: 0.11, armLElbow: 0.22,
    armRPitch: 0.06, armRRoll: 0.11, armRElbow: 0.22,
    legLPitch: 0, legLRoll: 0.04, legLKnee: 0.06,
    legRPitch: 0, legRRoll: 0.04, legRKnee: 0.06,
    squash: 0,
  };
}

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _rootQ = new THREE.Quaternion();
const _tmpQ = new THREE.Quaternion();
const _legQ = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

// Solves all 17 world-space joints + orientations of the articulated humanoid.
export function solveHumanoidFK(out, x, y, z, yaw, scale, buildW, pose) {
  const sc = scale || 1;
  const bw = buildW || 1;
  const sqY = THREE.MathUtils.clamp(1 + (pose.squash || 0), 0.78, 1.24);
  out.scale = sc;
  out.buildW = bw;

  // Root facing quaternion (+Z forward)
  _euler.set(0, yaw || 0, 0, 'YXZ');
  _rootQ.setFromEuler(_euler);

  // Pelvis frame
  _euler.set(pose.pelvisPitch || 0, pose.pelvisYaw || 0, pose.pelvisRoll || 0, 'YXZ');
  _tmpQ.setFromEuler(_euler);
  out.pelvisQ.copy(_rootQ).multiply(_tmpQ);

  _v.set((pose.pelvisX || 0) * sc, (pose.pelvisY ?? RIG_DIMS.pelvisY) * sc * sqY, (pose.pelvisZ || 0) * sc);
  _v.applyQuaternion(_rootQ);
  out.pelvis.set(x + _v.x, y + _v.y, z + _v.z);

  // Spine / Chest frame
  _v.set(0, RIG_DIMS.spineBaseY * sc * sqY, 0).applyQuaternion(out.pelvisQ);
  out.spineBase.copy(out.pelvis).add(_v);

  _euler.set(pose.spinePitch || 0, pose.spineYaw || 0, pose.spineRoll || 0, 'YXZ');
  _tmpQ.setFromEuler(_euler);
  out.spineQ.copy(out.pelvisQ).multiply(_tmpQ);

  _v.set(0, RIG_DIMS.chestY * sc * sqY, 0).applyQuaternion(out.spineQ);
  out.chest.copy(out.spineBase).add(_v);

  _v.set(0, RIG_DIMS.neckY * sc * sqY, 0).applyQuaternion(out.spineQ);
  out.neck.copy(out.spineBase).add(_v);

  // Head frame
  _euler.set(pose.headPitch || 0, pose.headYaw || 0, pose.headRoll || 0, 'YXZ');
  _tmpQ.setFromEuler(_euler);
  out.headQ.copy(out.spineQ).multiply(_tmpQ);

  _v.set(0, RIG_DIMS.headOffY * sc, RIG_DIMS.headOffZ * sc).applyQuaternion(out.headQ);
  out.head.copy(out.neck).add(_v);

  // Shoulders
  const shX = RIG_DIMS.shoulderX * bw * sc;
  const shY = RIG_DIMS.shoulderY * sc * sqY;
  _v.set(shX, shY, 0).applyQuaternion(out.spineQ);
  out.shL.copy(out.spineBase).add(_v);
  _v.set(-shX, shY, 0).applyQuaternion(out.spineQ);
  out.shR.copy(out.spineBase).add(_v);

  // Arms (hinged from shoulders in spine space)
  const uaLen = RIG_DIMS.upperArm * sc;
  const faLen = RIG_DIMS.foreArm * sc;
  solveArm(out.shL, out.elL, out.handL, out.spineQ, +1, pose.armLPitch || 0, pose.armLRoll || 0, pose.armLElbow || 0, uaLen, faLen);
  solveArm(out.shR, out.elR, out.handR, out.spineQ, -1, pose.armRPitch || 0, pose.armRRoll || 0, pose.armRElbow || 0, uaLen, faLen);

  // Hips & Legs
  const hipX = RIG_DIMS.hipX * bw * sc;
  const hipY = RIG_DIMS.hipY * sc;
  _v.set(hipX, hipY, 0).applyQuaternion(out.pelvisQ);
  out.hipL.copy(out.pelvis).add(_v);
  _v.set(-hipX, hipY, 0).applyQuaternion(out.pelvisQ);
  out.hipR.copy(out.pelvis).add(_v);

  _euler.set(pose.legFramePitch || 0, (pose.pelvisYaw || 0) * 0.35, (pose.pelvisRoll || 0) * 0.45, 'YXZ');
  _tmpQ.setFromEuler(_euler);
  _legQ.copy(_rootQ).multiply(_tmpQ);

  const thLen = RIG_DIMS.thigh * sc;
  const shLen = RIG_DIMS.shin * sc;
  solveLeg(out.hipL, out.kneeL, out.footL, _legQ, +1, pose.legLPitch || 0, pose.legLRoll || 0, pose.legLKnee || 0, thLen, shLen);
  solveLeg(out.hipR, out.kneeR, out.footR, _legQ, -1, pose.legRPitch || 0, pose.legRRoll || 0, pose.legRKnee || 0, thLen, shLen);

  return out;
}

function solveArm(sh, el, hand, spineQ, side, pitch, roll, elbowBend, uaLen, faLen) {
  const cr = Math.cos(roll), sr = Math.sin(roll);
  _dir.set(side * sr, -Math.cos(pitch) * cr, Math.sin(pitch) * cr).applyQuaternion(spineQ);
  el.copy(sh).addScaledVector(_dir, uaLen);

  const p2 = pitch + Math.max(0, elbowBend);
  const r2 = roll * 0.62;
  const cr2 = Math.cos(r2), sr2 = Math.sin(r2);
  _dir.set(side * sr2, -Math.cos(p2) * cr2, Math.sin(p2) * cr2).applyQuaternion(spineQ);
  hand.copy(el).addScaledVector(_dir, faLen);
}

function solveLeg(hip, knee, foot, legQ, side, pitch, roll, kneeBend, thLen, shLen) {
  const cr = Math.cos(roll), sr = Math.sin(roll);
  _dir.set(side * sr, -Math.cos(pitch) * cr, Math.sin(pitch) * cr).applyQuaternion(legQ);
  knee.copy(hip).addScaledVector(_dir, thLen);

  const p2 = pitch - Math.max(0, kneeBend);
  const r2 = roll * 0.65;
  const cr2 = Math.cos(r2), sr2 = Math.sin(r2);
  _dir.set(side * sr2, -Math.cos(p2) * cr2, Math.sin(p2) * cr2).applyQuaternion(legQ);
  foot.copy(knee).addScaledVector(_dir, shLen);
}

// Analytic 2-bone IK midpoint solver (used for elbows & knees in ragdoll rendering).
const _ab = new THREE.Vector3();
const _ortho = new THREE.Vector3();
export function solveTwoBoneMid(pA, pC, len1, len2, poleDir, outMid) {
  _ab.subVectors(pC, pA);
  const rawD = _ab.length();
  const minD = Math.abs(len1 - len2) + 0.02;
  const maxD = (len1 + len2) - 0.005;
  const d = THREE.MathUtils.clamp(rawD, minD, maxD);
  if (rawD > 1e-5) _ab.multiplyScalar(1 / rawD);
  else _ab.set(0, -1, 0);

  // Law of cosines for distance along pA -> pC and perpendicular bend height
  const a = (len1 * len1 - len2 * len2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, len1 * len1 - a * a));

  // Orthogonalize pole hint against segment axis
  const dot = poleDir.dot(_ab);
  _ortho.copy(poleDir).addScaledVector(_ab, -dot);
  const oLen = _ortho.length();
  if (oLen > 1e-4) {
    _ortho.multiplyScalar(1 / oLen);
  } else {
    // Fallback perpendicular axis
    _ortho.set(Math.abs(_ab.y) < 0.9 ? 0 : 1, Math.abs(_ab.y) < 0.9 ? 1 : 0, 0).cross(_ab).normalize();
  }

  outMid.copy(pA).addScaledVector(_ab, a).addScaledVector(_ortho, h);
  return outMid;
}

// Computes world position, quaternion (+Y along pA->pB), and ellipsoid scale
// for a smooth capsule-like limb segment bridging two joints.
const _segVec = new THREE.Vector3();
export function computeLimbSegment(pA, pB, rx, rz, outPos, outQuat, outScale, pad = 1.15) {
  outPos.addVectors(pA, pB).multiplyScalar(0.5);
  _segVec.subVectors(pB, pA);
  const len = _segVec.length();
  if (len > 1e-5) {
    _segVec.multiplyScalar(1 / len);
    if (_segVec.y < -0.9999) {
      outQuat.set(1, 0, 0, 0);
    } else {
      outQuat.setFromUnitVectors(_up, _segVec);
    }
  } else {
    outQuat.identity();
  }
  outScale.set(rx, Math.max(rx * 0.75, len * 0.5 * pad), rz);
}

// Orient an ellipsoid from an axis direction (e.g. ragdoll spine pelvis->chest)
export function orientFromDir(dir, outQuat) {
  const len = dir.length();
  if (len < 1e-5) { outQuat.identity(); return; }
  _segVec.copy(dir).multiplyScalar(1 / len);
  if (_segVec.y < -0.9999) outQuat.set(1, 0, 0, 0);
  else outQuat.setFromUnitVectors(_up, _segVec);
}
