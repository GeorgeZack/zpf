import * as THREE from 'three';
import { makeCanvas, mulberry32 } from './textures.js';

const PALETTES = [
  { skin: '#93a870', skinDark: '#6f8352', skinLight: '#b3c48d', shirt: '#776a56', shirtDark: '#5d5244', pants: '#4c3d2d', boots: '#2e2118', hair: '#33261a' },
  { skin: '#a9b183', skinDark: '#828c62', skinLight: '#c4cf9f', shirt: '#7a5540', shirtDark: '#5f4130', pants: '#40392f', boots: '#241a13', hair: '#17120e' },
  { skin: '#82966e', skinDark: '#61754e', skinLight: '#a2b586', shirt: '#66604c', shirtDark: '#4e4a3c', pants: '#54432f', boots: '#2a1e15', hair: '#4a3a28' },
];

function limb(x, x1, y1, x2, y2, w, color) {
  x.strokeStyle = color; x.lineWidth = w; x.lineCap = 'round';
  x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke();
}

function clawHand(x, cx, cy, s, pal, flip, spread = 1) {
  // palm, presented toward the viewer (foreshortened reaching hand)
  x.fillStyle = pal.skinDark;
  x.beginPath(); x.ellipse(cx, cy, 17 * s, 20 * s, flip * 0.25, 0, 7); x.fill();
  x.fillStyle = pal.skin;
  x.beginPath(); x.ellipse(cx - flip * 3 * s, cy - 4 * s, 13 * s, 16 * s, flip * 0.25, 0, 7); x.fill();
  // fingers curling down/inward with pale claw nails
  const fingers = [-13, -4.5, 4, 12.5];
  fingers.forEach((off, i) => {
    const fx = cx + off * s * spread;
    const fy = cy + (12 + (i % 2) * 4) * s;
    x.strokeStyle = pal.skinDark; x.lineWidth = 6.5 * s; x.lineCap = 'round';
    x.beginPath(); x.moveTo(cx + off * s * 0.7, cy + 8 * s);
    x.quadraticCurveTo(fx, fy + 8 * s, fx + flip * (i - 1.5) * 2.4 * s, fy + 17 * s);
    x.stroke();
    x.fillStyle = '#d9d2b8';
    x.beginPath(); x.moveTo(fx - 3 * s, fy + 15 * s); x.lineTo(fx + 3.4 * s, fy + 15 * s); x.lineTo(fx + flip * (i - 1.5) * 2.4 * s, fy + 24 * s); x.closePath(); x.fill();
  });
  // thumb on the inner side
  x.strokeStyle = pal.skin; x.lineWidth = 7 * s; x.lineCap = 'round';
  x.beginPath(); x.moveTo(cx - flip * 13 * s, cy - 2 * s);
  x.quadraticCurveTo(cx - flip * 22 * s, cy + 8 * s, cx - flip * 19 * s, cy + 18 * s); x.stroke();
}

function drawHead(x, pal, cx, cy, tilt, mouthOpen, pain, rng) {
  x.save();
  x.translate(cx, cy); x.rotate(tilt);
  // ears
  x.fillStyle = pal.skinDark;
  x.beginPath(); x.ellipse(-33, 4, 7, 11, 0.2, 0, 7); x.fill();
  x.beginPath(); x.ellipse(33, 4, 7, 11, -0.2, 0, 7); x.fill();
  // skull
  const grad = x.createLinearGradient(-34, -40, 30, 44);
  grad.addColorStop(0, pal.skinLight); grad.addColorStop(0.55, pal.skin); grad.addColorStop(1, pal.skinDark);
  x.fillStyle = grad;
  x.beginPath(); x.ellipse(0, 0, 34, 42, 0, 0, 7); x.fill();
  x.strokeStyle = 'rgba(30,36,18,0.55)'; x.lineWidth = 2.5; x.stroke();
  // jaw shading
  x.fillStyle = 'rgba(52,60,34,0.35)';
  x.beginPath(); x.ellipse(2, 26, 24, 16, 0.08, 0, 7); x.fill();
  // hair: dark ragged fringe, bald patches
  x.fillStyle = pal.hair;
  x.beginPath();
  x.moveTo(-34, -8);
  x.lineTo(-30, -30); x.lineTo(-20, -20); x.lineTo(-13, -34); x.lineTo(-6, -22);
  x.lineTo(4, -36); x.lineTo(12, -24); x.lineTo(22, -32); x.lineTo(28, -18); x.lineTo(34, -26);
  x.lineTo(34, -4); x.lineTo(24, -10); x.lineTo(16, -2); x.lineTo(6, -9); x.lineTo(-6, -2); x.lineTo(-16, -9); x.lineTo(-26, -1);
  x.closePath(); x.fill();
  // side hair tufts
  x.beginPath(); x.ellipse(-31, 8, 6, 14, 0.3, 0, 7); x.fill();
  x.beginPath(); x.ellipse(31, 6, 6, 12, -0.3, 0, 7); x.fill();
  // forehead scar with stitches
  x.strokeStyle = '#7d3b2e'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(-18, -24); x.lineTo(-6, -19); x.stroke();
  x.strokeStyle = '#cfc4a4'; x.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    const sx = -16 + i * 3.4, sy = -23 + i * 1.3;
    x.beginPath(); x.moveTo(sx - 2, sy - 3); x.lineTo(sx + 2, sy + 3); x.stroke();
  }
  // heavy brow + sunken sockets
  x.fillStyle = pal.skinDark;
  x.beginPath(); x.ellipse(-13, -2, 11, 10, 0.15, 0, 7); x.fill();
  x.beginPath(); x.ellipse(14, -3, 11, 10, -0.15, 0, 7); x.fill();
  if (!pain) {
    // milky eyes staring out of the sockets
    x.fillStyle = '#e3e8b8';
    x.beginPath(); x.ellipse(-13, -1, 5.2, 6, 0, 0, 7); x.fill();
    x.beginPath(); x.ellipse(14, -2, 5.2, 6, 0, 0, 7); x.fill();
    x.fillStyle = '#22241a';
    x.beginPath(); x.arc(-12, 0, 2.1, 0, 7); x.fill();
    x.beginPath(); x.arc(15, -1, 2.1, 0, 7); x.fill();
  }
  x.strokeStyle = 'rgba(38,44,24,0.8)'; x.lineWidth = 3.4; x.lineCap = 'round';
  x.beginPath(); x.moveTo(-24, -11); x.lineTo(-3, -8); x.stroke();
  x.beginPath(); x.moveTo(24, -12); x.lineTo(4, -9); x.stroke();
  // nose: shadow triangle + nostrils
  x.fillStyle = 'rgba(52,60,34,0.5)';
  x.beginPath(); x.moveTo(1, 2); x.lineTo(8, 18); x.lineTo(-3, 18); x.closePath(); x.fill();
  x.fillStyle = '#39422a';
  x.beginPath(); x.ellipse(-4, 20, 3, 2.2, 0.4, 0, 7); x.fill();
  x.beginPath(); x.ellipse(7, 20, 3, 2.2, -0.4, 0, 7); x.fill();
  // sunken cheeks: hatch shading
  x.strokeStyle = 'rgba(52,60,34,0.5)'; x.lineWidth = 2.4;
  for (let i = 0; i < 3; i++) {
    x.beginPath(); x.moveTo(-24 + i * 3, 12 + i * 4); x.lineTo(-13 + i * 3, 20 + i * 4); x.stroke();
    x.beginPath(); x.moveTo(24 - i * 3, 12 + i * 4); x.lineTo(14 - i * 3, 20 + i * 4); x.stroke();
  }
  // cheek wound + drip
  x.fillStyle = '#7d2e22';
  x.beginPath(); x.ellipse(19, 14, 5.5, 7, 0.4, 0, 7); x.fill();
  x.strokeStyle = '#7d2e22'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(19, 20); x.quadraticCurveTo(21, 30, 19, 38); x.stroke();
  // mouth
  if (mouthOpen > 0.6) {
    x.fillStyle = '#2c0f0c';
    x.beginPath(); x.ellipse(1, 33, 15, 13 * mouthOpen, 0.05, 0, 7); x.fill();
    x.fillStyle = '#8f3a30';
    x.beginPath(); x.ellipse(1, 40, 9, 5, 0, 0, 7); x.fill();
    x.fillStyle = '#ddd6bc';
    for (let i = -2; i <= 2; i++) x.fillRect(1 + i * 5.4 - 1.8, 23, 3.6, 7 - Math.abs(i));
    for (let i = -1; i <= 1; i++) x.fillRect(1 + i * 5.4 - 1.6, 41, 3.2, 5);
    x.strokeStyle = '#7d2e22'; x.lineWidth = 2.6;
    x.beginPath(); x.moveTo(6, 44); x.lineTo(8, 52); x.stroke();
  } else {
    x.fillStyle = '#33231d';
    x.beginPath(); x.roundRect(-13, 29, 28, 9, 4); x.fill();
    x.fillStyle = '#ddd6bc';
    for (let i = -2; i <= 2; i++) x.fillRect(1 + i * 5.2 - 1.7, 29.5, 3.4, 5.5);
    x.strokeStyle = 'rgba(60,44,30,0.8)'; x.lineWidth = 2;
    x.beginPath(); x.moveTo(-16, 34); x.quadraticCurveTo(1, 40, 18, 33); x.stroke();
  }
  void rng;
  x.restore();
}

function drawZombieFrame(pal, mode, seed) {
  const c = makeCanvas(256, 384);
  const x = c.getContext('2d');
  const rng = mulberry32(seed);

  // pose parameters per mode — the two walk frames alternate leg/arm swing
  const P = {
    footL: [102, 370], footR: [158, 370], lean: 0, headTilt: 0.06, headDy: 0,
    handL: [38, 248], handR: [220, 240], elbowL: [44, 198], elbowR: [214, 192],
    mouth: 0.25, pain: false, torsoBob: 0,
  };
  if (mode === 'walkA') { P.footL = [86, 368]; P.footR = [174, 346]; P.lean = -3; P.handL = [40, 258]; P.handR = [218, 232]; P.elbowL = [46, 204]; P.elbowR = [212, 186]; }
  if (mode === 'walkB') { P.footL = [118, 348]; P.footR = [166, 370]; P.lean = 3; P.handL = [36, 236]; P.handR = [222, 252]; P.elbowL = [42, 190]; P.elbowR = [216, 200]; }
  if (mode === 'attack') {
    P.footL = [88, 372]; P.footR = [172, 372]; P.lean = 10; P.headDy = 8; P.headTilt = -0.05;
    P.handL = [56, 58]; P.handR = [206, 42]; P.elbowL = [46, 124]; P.elbowR = [212, 112]; P.mouth = 1;
  }
  if (mode === 'pain') {
    P.footL = [96, 370]; P.footR = [166, 360]; P.lean = -8; P.headTilt = -0.34; P.headDy = -6;
    P.handL = [108, 238]; P.handR = [228, 178]; P.elbowL = [52, 196]; P.elbowR = [216, 168]; P.pain = true;
  }

  const hipY = 238, hipL = [106, hipY], hipR = [152, hipY];
  const shL = [84 + P.lean, 138 + P.torsoBob], shR = [174 + P.lean, 132 + P.torsoBob];

  // --- legs (far leg first, darker) ---
  const knee = (hip, foot) => [(hip[0] + foot[0]) / 2 + (foot[0] > hip[0] ? 5 : -5), (hip[1] + foot[1]) / 2 + 4];
  const kR = knee(hipR, P.footR), kL = knee(hipL, P.footL);
  limb(x, hipR[0], hipR[1], kR[0], kR[1], 26, pal.pants);
  limb(x, kR[0], kR[1], P.footR[0], P.footR[1] - 8, 21, pal.pants);
  // torn trouser cuff showing skin
  if (mode !== 'walkA') limb(x, kR[0], kR[1], kR[0] + (P.footR[0] - kR[0]) * 0.35, kR[1] + (P.footR[1] - kR[1]) * 0.35, 17, pal.skinDark);
  limb(x, hipL[0], hipL[1], kL[0], kL[1], 27, pal.pants);
  limb(x, kL[0], kL[1], P.footL[0], P.footL[1] - 8, 22, pal.pants);
  if (mode !== 'walkB') limb(x, kL[0], kL[1], kL[0] + (P.footL[0] - kL[0]) * 0.35, kL[1] + (P.footL[1] - kL[1]) * 0.35, 18, pal.skinDark);
  // boots
  const boot = (foot, dir) => {
    x.fillStyle = pal.boots;
    x.beginPath(); x.ellipse(foot[0] + dir * 6, foot[1] - 4, 19, 10, dir * 0.12, 0, 7); x.fill();
    x.fillStyle = 'rgba(255,255,255,0.10)';
    x.beginPath(); x.ellipse(foot[0] + dir * 2, foot[1] - 8, 11, 4, 0, 0, 7); x.fill();
  };
  boot(P.footR, 1); boot(P.footL, -1);

  // --- far arm (right) behind torso ---
  limb(x, shR[0], shR[1], P.elbowR[0], P.elbowR[1], 27, pal.shirtDark);
  limb(x, P.elbowR[0], P.elbowR[1], P.handR[0], P.handR[1], 19, pal.skinDark);

  // --- torso: hunched, tattered shirt ---
  x.fillStyle = pal.shirt;
  x.beginPath();
  x.moveTo(shL[0] - 8, shL[1] + 6);
  x.quadraticCurveTo((shL[0] + shR[0]) / 2 + P.lean, shL[1] - 18, shR[0] + 8, shR[1] + 4);
  x.lineTo(168 + P.lean, hipY + 8);
  x.lineTo(90 + P.lean, hipY + 10);
  x.closePath(); x.fill();
  x.strokeStyle = 'rgba(28,20,12,0.6)'; x.lineWidth = 3; x.stroke();
  // shadow side + stains
  x.fillStyle = 'rgba(0,0,0,0.16)';
  x.beginPath(); x.moveTo(150 + P.lean, shR[1] + 8); x.lineTo(168 + P.lean, hipY + 8); x.lineTo(150 + P.lean, hipY + 10); x.closePath(); x.fill();
  for (let i = 0; i < 9; i++) {
    x.fillStyle = 'rgba(52,44,30,0.35)';
    x.beginPath(); x.ellipse(100 + rng() * 60 + P.lean, 150 + rng() * 80, 5 + rng() * 11, 4 + rng() * 8, rng() * 3, 0, 7); x.fill();
  }
  // patches
  x.fillStyle = pal.pants; x.globalAlpha = 0.75;
  x.beginPath(); x.roundRect(104 + P.lean, 196, 26, 20, 3); x.fill();
  x.globalAlpha = 1;
  // chest wound for pain/attack frames
  if (P.pain || mode === 'attack') {
    x.fillStyle = '#7d2e22';
    x.beginPath(); x.ellipse(140 + P.lean, 168, 13, 10, 0.4, 0, 7); x.fill();
    x.strokeStyle = '#7d2e22'; x.lineWidth = 4; x.lineCap = 'round';
    x.beginPath(); x.moveTo(140 + P.lean, 176); x.lineTo(146 + P.lean, 198); x.stroke();
  }
  // torn hem: skin triangles poking out at the waist
  x.fillStyle = pal.skinDark;
  [[98, 0], [122, 6], [150, -2]].forEach(([tx, dy]) => {
    x.beginPath();
    x.moveTo(tx + P.lean, hipY + 6 + dy); x.lineTo(tx + 12 + P.lean, hipY + 8 + dy); x.lineTo(tx + 6 + P.lean, hipY + 22 + dy);
    x.closePath(); x.fill();
  });
  // rope belt
  x.strokeStyle = '#8a6f47'; x.lineWidth = 7; x.lineCap = 'round';
  x.beginPath(); x.moveTo(90 + P.lean, hipY - 4); x.quadraticCurveTo(129 + P.lean, hipY + 6, 168 + P.lean, hipY - 6); x.stroke();
  x.strokeStyle = '#6d5738'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(158 + P.lean, hipY - 2); x.lineTo(166 + P.lean, hipY + 14); x.stroke();
  x.beginPath(); x.moveTo(158 + P.lean, hipY - 2); x.lineTo(150 + P.lean, hipY + 12); x.stroke();

  // --- neck + head ---
  x.fillStyle = pal.skinDark;
  x.beginPath(); x.roundRect(122 + P.lean, 104 + P.headDy, 26, 34, 8); x.fill();
  drawHead(x, pal, 135 + P.lean, 74 + P.headDy, P.headTilt, P.mouth, P.pain, rng);

  // --- near arm (left) reaching toward viewer ---
  limb(x, shL[0], shL[1], P.elbowL[0], P.elbowL[1], 28, pal.shirt);
  limb(x, P.elbowL[0], P.elbowL[1], P.handL[0], P.handL[1], 20, pal.skin);
  // torn sleeve cuff
  x.strokeStyle = pal.shirtDark; x.lineWidth = 26; x.lineCap = 'round';
  x.beginPath();
  const cuffT = 0.62;
  x.moveTo(P.elbowL[0] + (P.handL[0] - P.elbowL[0]) * (cuffT - 0.14), P.elbowL[1] + (P.handL[1] - P.elbowL[1]) * (cuffT - 0.14));
  x.lineTo(P.elbowL[0] + (P.handL[0] - P.elbowL[0]) * cuffT, P.elbowL[1] + (P.handL[1] - P.elbowL[1]) * cuffT);
  x.stroke();

  // hands over everything, big and close
  clawHand(x, P.handR[0], P.handR[1], mode === 'attack' ? 1.15 : 1, pal, 1);
  clawHand(x, P.handL[0], P.handL[1], mode === 'attack' ? 1.15 : 1, pal, -1);

  return c;
}

function drawCorpse(pal, seed) {
  const c = makeCanvas(256, 128);
  const x = c.getContext('2d');
  const rng = mulberry32(seed);
  // blood pool
  x.fillStyle = 'rgba(96,22,16,0.75)';
  x.beginPath(); x.ellipse(128, 108, 112, 16, 0, 0, 7); x.fill();
  x.fillStyle = 'rgba(70,14,10,0.8)';
  x.beginPath(); x.ellipse(105, 104, 66, 11, 0.05, 0, 7); x.fill();
  // legs sprawled to the left
  limb(x, 78, 92, 30, 104, 24, pal.pants);
  limb(x, 82, 84, 52, 66, 23, pal.pants);
  x.fillStyle = pal.boots;
  x.beginPath(); x.ellipse(24, 106, 17, 9, 0.3, 0, 7); x.fill();
  x.beginPath(); x.ellipse(48, 60, 16, 9, -0.5, 0, 7); x.fill();
  // torso mound
  x.fillStyle = pal.shirt;
  x.beginPath(); x.ellipse(122, 92, 58, 26, -0.08, 0, 7); x.fill();
  x.fillStyle = pal.shirtDark;
  x.beginPath(); x.ellipse(140, 100, 40, 15, -0.05, 0, 7); x.fill();
  for (let i = 0; i < 7; i++) {
    x.fillStyle = 'rgba(52,44,30,0.4)';
    x.beginPath(); x.ellipse(92 + rng() * 64, 82 + rng() * 20, 5 + rng() * 9, 3 + rng() * 5, rng() * 3, 0, 7); x.fill();
  }
  // chest wound
  x.fillStyle = '#7d2e22';
  x.beginPath(); x.ellipse(138, 88, 14, 9, 0.4, 0, 7); x.fill();
  // arm sprawled across the ground
  limb(x, 158, 84, 196, 104, 19, pal.skin);
  clawHand(x, 204, 106, 0.75, pal, 1);
  // head resting on its side, eyes shut
  x.save(); x.translate(198, 84); x.rotate(1.25);
  const grad = x.createLinearGradient(-34, -40, 30, 44);
  grad.addColorStop(0, pal.skinLight); grad.addColorStop(1, pal.skinDark);
  x.fillStyle = grad;
  x.beginPath(); x.ellipse(0, 0, 32, 40, 0, 0, 7); x.fill();
  x.fillStyle = pal.hair;
  x.beginPath(); x.ellipse(0, -30, 30, 14, 0, Math.PI, 0); x.fill();
  x.strokeStyle = 'rgba(38,44,24,0.9)'; x.lineWidth = 3; x.lineCap = 'round';
  // X eyes
  [[-13, -2], [14, -3]].forEach(([ex, ey]) => {
    x.beginPath();
    x.moveTo(ex - 5, ey - 5); x.lineTo(ex + 5, ey + 5);
    x.moveTo(ex + 5, ey - 5); x.lineTo(ex - 5, ey + 5);
    x.stroke();
  });
  x.fillStyle = '#2c0f0c';
  x.beginPath(); x.ellipse(1, 30, 11, 9, 0, 0, 7); x.fill();
  x.fillStyle = '#7d2e22';
  x.beginPath(); x.ellipse(20, 12, 5, 8, 0.4, 0, 7); x.fill();
  x.restore();
  return c;
}

function toSpriteTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Baked 3D zombie atlas metadata (generated by tools/bake-zombie.mjs from the
// CC0 Quaternius zombie model): 24 columns = 8 low + 8 high + 8 overhead yaw
// views, 12 rows = idle[2], walk[6], attack[3], pain[1].
const ZOMBIE_ATLAS_URL = new URL('../assets/zombies/zombie-atlas.png', import.meta.url).href;
export const ZOMBIE_ATLAS = {
  cellW: 128, cellH: 192,
  bands: { low: 0, high: 8, overhead: 16 },
  anims: {
    idle: { start: 0, count: 2 },
    walk: { start: 2, count: 6 },
    attack: { start: 8, count: 3 },
    pain: { start: 11, count: 1 },
  },
  // Normalized screen heights of the model's ground point in each band cell.
  bandGroundCenter: { low: 0.0870, high: 0.1705, overhead: 0.4964 },
  variantTints: [0xffffff, 0xdccbb8, 0xb8c9c4],
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not load ' + url));
    img.src = url;
  });
}

// Returns the baked 3D→sprite zombie material set:
//   material(anim, frame, band, dir, variant, flash)
//   corpse(variant)
// Falls back to procedural 2D zombie textures if the atlas image fails to load.
export async function makeZombieMaterials() {
  let img = null;
  try { img = await loadImage(ZOMBIE_ATLAS_URL); }
  catch (err) { console.warn('[zpf] zombie atlas missing, using procedural fallback', err); }

  const cellTextures = new Map();
  const materials = new Map();
  const fallbackMats = new Map();
  const corpseCanvases = PALETTES.map((pal, vi) => drawCorpse(pal, 500 + vi));
  const corpseMats = corpseCanvases.map((c) => new THREE.SpriteMaterial({
    map: toSpriteTexture(c), transparent: true, alphaTest: 0.06,
  }));

  // Full-atlas texture + packed corpse strip for the instanced zombie renderer
  // (one draw call for any number of live zombies, one for all corpses).
  let atlasTexture = null, corpseAtlasTexture = null;
  if (img) {
    atlasTexture = new THREE.Texture(img);
    atlasTexture.colorSpace = THREE.SRGBColorSpace;
    atlasTexture.minFilter = THREE.LinearFilter;
    atlasTexture.magFilter = THREE.LinearFilter;
    atlasTexture.generateMipmaps = false;
    atlasTexture.anisotropy = 4;
    atlasTexture.needsUpdate = true;
  }
  {
    const cw = 256, ch = 128;
    const ca = makeCanvas(cw * PALETTES.length, ch);
    const cx = ca.getContext('2d');
    corpseCanvases.forEach((c, vi) => cx.drawImage(c, vi * cw, 0));
    corpseAtlasTexture = new THREE.CanvasTexture(ca);
    corpseAtlasTexture.colorSpace = THREE.SRGBColorSpace;
    corpseAtlasTexture.minFilter = THREE.LinearFilter;
    corpseAtlasTexture.magFilter = THREE.LinearFilter;
    corpseAtlasTexture.generateMipmaps = false;
    corpseAtlasTexture.needsUpdate = true;
  }

  function getCellTexture(row, col) {
    const key = row * 24 + col;
    let tex = cellTextures.get(key);
    if (tex) return tex;
    const c = makeCanvas(ZOMBIE_ATLAS.cellW, ZOMBIE_ATLAS.cellH);
    const x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(
      img,
      col * ZOMBIE_ATLAS.cellW, row * ZOMBIE_ATLAS.cellH, ZOMBIE_ATLAS.cellW, ZOMBIE_ATLAS.cellH,
      0, 0, ZOMBIE_ATLAS.cellW, ZOMBIE_ATLAS.cellH,
    );
    tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    cellTextures.set(key, tex);
    return tex;
  }

  function fallbackMaterial(anim, frame, band, dir, variant, flash) {
    const vi = ((variant | 0) % PALETTES.length + PALETTES.length) % PALETTES.length;
    let mode = 'idle';
    if (anim === 'walk') mode = (frame & 1) ? 'walkB' : 'walkA';
    else if (anim === 'attack') mode = 'attack';
    else if (anim === 'pain') mode = 'pain';
    const key = `${anim}:${mode}:${frame}:${vi}:${flash ? 1 : 0}`;
    let mat = fallbackMats.get(key);
    if (!mat) {
      const tex = toSpriteTexture(drawZombieFrame(PALETTES[vi], mode, 1000 + vi * 97 + (frame | 0) * 13));
      mat = new THREE.SpriteMaterial({ map: tex, transparent: true, alphaTest: 0.06, color: flash ? 0xff5a4a : 0xffffff });
      fallbackMats.set(key, mat);
    }
    return mat;
  }

  function material(anim, frame, band, dir, variant = 0, flash = false) {
    if (!img) return fallbackMaterial(anim, frame, band, dir, variant, flash);
    const a = ZOMBIE_ATLAS.anims[anim] || ZOMBIE_ATLAS.anims.idle;
    const f = (((Math.floor(frame) % a.count) + a.count) % a.count);
    const row = a.start + f;
    const col = (ZOMBIE_ATLAS.bands[band] ?? 0) + (((dir | 0) & 7));
    const vi = ((variant | 0) % ZOMBIE_ATLAS.variantTints.length + ZOMBIE_ATLAS.variantTints.length) % ZOMBIE_ATLAS.variantTints.length;
    const key = `${row}:${col}:${vi}:${flash ? 1 : 0}`;
    let mat = materials.get(key);
    if (!mat) {
      const tex = getCellTexture(row, col);
      mat = new THREE.SpriteMaterial({
        map: tex, transparent: true, alphaTest: 0.06,
        color: flash ? 0xff5a4a : ZOMBIE_ATLAS.variantTints[vi],
      });
      materials.set(key, mat);
    }
    return mat;
  }

  function corpse(variant = 0) {
    const vi = ((variant | 0) % corpseMats.length + corpseMats.length) % corpseMats.length;
    return corpseMats[vi];
  }

  return {
    usesAtlas: !!img, meta: ZOMBIE_ATLAS, material, corpse,
    atlasTexture, corpseAtlasTexture, corpseCellW: 256, corpseCellH: 128,
  };
}

export function flameTextures() {
  return [0, 1].map((f) => {
    const c = makeCanvas(128, 160);
    const x = c.getContext('2d');
    const lean = f ? 7 : -5;
    const grad = x.createLinearGradient(0, 150, 0, 10);
    grad.addColorStop(0, 'rgba(255,90,10,0.95)');
    grad.addColorStop(0.45, 'rgba(255,150,25,0.95)');
    grad.addColorStop(0.8, 'rgba(255,205,70,0.9)');
    grad.addColorStop(1, 'rgba(255,240,170,0.0)');
    x.fillStyle = grad;
    x.beginPath();
    x.moveTo(30, 150);
    x.quadraticCurveTo(26 + lean, 95, 52 + lean * 1.6, 55);
    x.quadraticCurveTo(70 + lean * 2, 26, 64 + lean * 2.4, 8);
    x.quadraticCurveTo(84 + lean, 45, 92, 78);
    x.quadraticCurveTo(102 + lean * 0.4, 118, 96, 150);
    x.closePath(); x.fill();
    // hot core
    const core = x.createRadialGradient(64, 130, 2, 64, 125, 34);
    core.addColorStop(0, 'rgba(255,246,200,0.95)');
    core.addColorStop(1, 'rgba(255,180,60,0)');
    x.fillStyle = core;
    x.beginPath(); x.ellipse(64, 126, 26, 34, 0, 0, 7); x.fill();
    const tex = toSpriteTexture(c);
    return new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false,
    });
  });
}

export function glowMaterial(color = 'rgba(255,160,60,0.55)') {
  const c = makeCanvas(128, 128);
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, color);
  g.addColorStop(0.4, color.replace(/[\d.]+\)$/, '0.18)'));
  g.addColorStop(1, 'rgba(255,150,50,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return new THREE.SpriteMaterial({
    map: toSpriteTexture(c), transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, fog: false, opacity: 0.75,
  });
}

export function deadTreeTexture(seed = 5) {
  const c = makeCanvas(256, 384);
  const x = c.getContext('2d');
  const r = mulberry32(seed);
  const bark = '#2b2119';
  const branch = (bx, by, len, ang, wdt, depth) => {
    if (depth <= 0 || len < 10) return;
    const ex = bx + Math.cos(ang) * len, ey = by + Math.sin(ang) * len;
    x.strokeStyle = bark; x.lineWidth = Math.max(1.5, wdt); x.lineCap = 'round';
    x.beginPath(); x.moveTo(bx, by);
    x.quadraticCurveTo(bx + Math.cos(ang) * len * 0.5, by + Math.sin(ang) * len * 0.5 - len * 0.06, ex, ey);
    x.stroke();
    const n = depth > 2 ? 2 : (r() > 0.4 ? 2 : 1);
    for (let i = 0; i < n; i++) {
      branch(ex, ey, len * (0.55 + r() * 0.25), ang + (r() - 0.5) * 1.5 - 0.25, wdt * 0.62, depth - 1);
    }
  };
  // gnarled trunk leaning
  x.strokeStyle = bark; x.lineCap = 'round';
  x.beginPath();
  x.moveTo(118, 384);
  x.quadraticCurveTo(108, 290, 122, 215);
  x.quadraticCurveTo(130, 165, 120, 120);
  x.stroke();
  x.lineWidth = 34;
  x.beginPath(); x.moveTo(118, 384); x.quadraticCurveTo(110, 300, 122, 225); x.stroke();
  x.lineWidth = 20;
  x.beginPath(); x.moveTo(122, 225); x.quadraticCurveTo(130, 175, 122, 125); x.stroke();
  branch(122, 200, 74, -2.2, 11, 4);
  branch(124, 165, 66, -0.8, 9, 4);
  branch(121, 135, 58, -1.8, 8, 3);
  branch(128, 95, 44, -0.5, 6, 3);
  branch(120, 125, 40, -2.7, 6, 3);
  // exposed roots
  x.lineWidth = 9;
  [[84, 376], [150, 378], [104, 382]].forEach(([rx, ry]) => {
    x.beginPath(); x.moveTo(118, 366); x.quadraticCurveTo(100, 372, rx, ry); x.stroke();
  });
  return toSpriteTexture(c);
}

export function gravestoneTexture(seed = 9) {
  const c = makeCanvas(128, 160);
  const x = c.getContext('2d');
  const r = mulberry32(seed);
  x.fillStyle = '#7c766a';
  x.beginPath();
  x.moveTo(16, 158); x.lineTo(16, 58);
  x.arc(64, 58, 48, Math.PI, 0);
  x.lineTo(112, 158);
  x.closePath(); x.fill();
  x.strokeStyle = 'rgba(30,28,24,0.7)'; x.lineWidth = 4; x.stroke();
  x.fillStyle = 'rgba(255,255,255,0.10)';
  x.beginPath(); x.arc(52, 42, 26, Math.PI, 0); x.fill();
  // cracks + moss
  x.strokeStyle = 'rgba(30,28,24,0.65)'; x.lineWidth = 2.2;
  x.beginPath(); x.moveTo(84, 22); x.lineTo(78, 52); x.lineTo(88, 74); x.stroke();
  x.beginPath(); x.moveTo(30, 100); x.lineTo(44, 112); x.stroke();
  for (let i = 0; i < 12; i++) {
    x.fillStyle = 'rgba(77,96,52,0.55)';
    x.beginPath(); x.ellipse(20 + r() * 88, 120 + r() * 36, 3 + r() * 6, 2 + r() * 4, 0, 0, 7); x.fill();
  }
  x.fillStyle = 'rgba(34,30,24,0.85)';
  x.font = 'bold 26px Georgia, serif'; x.textAlign = 'center';
  x.fillText('R I P', 64, 96);
  x.font = '15px Georgia, serif';
  x.fillText('here lies', 64, 122);
  x.fillText('the village', 64, 142);
  return toSpriteTexture(c);
}

// A clenched fist seen from the front (the punching end), drawn for use as a
// Doom-style viewmodel sprite. Right hand; mirror shares the same canvas.
export function fistTexture() {
  const c = makeCanvas(256, 256);
  const x = c.getContext('2d');
  const r = mulberry32(21);
  const outline = 'rgba(62,36,18,0.75)';

  // sleeve (tunic) rising from the bottom of frame
  const sleeveGrad = x.createLinearGradient(0, 256, 0, 165);
  sleeveGrad.addColorStop(0, '#46321f'); sleeveGrad.addColorStop(1, '#73573a');
  x.fillStyle = sleeveGrad;
  x.beginPath();
  x.moveTo(74, 256); x.lineTo(92, 178); x.lineTo(166, 178); x.lineTo(184, 256);
  x.closePath(); x.fill();
  x.strokeStyle = outline; x.lineWidth = 3; x.stroke();
  // sleeve folds
  x.strokeStyle = 'rgba(30,19,10,0.55)'; x.lineWidth = 4; x.lineCap = 'round';
  [108, 128, 150].forEach((fx, i) => {
    x.beginPath(); x.moveTo(fx, 252); x.quadraticCurveTo(fx + (i - 1) * 4, 218, fx + (i - 1) * 2, 186); x.stroke();
  });
  x.strokeStyle = 'rgba(196,160,110,0.35)'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(102, 248); x.lineTo(116, 190); x.stroke();
  // cuff band
  x.fillStyle = '#33241a';
  x.beginPath();
  x.moveTo(90, 184); x.lineTo(168, 184); x.lineTo(163, 160); x.lineTo(95, 160);
  x.closePath(); x.fill();
  x.strokeStyle = outline; x.lineWidth = 3; x.stroke();
  x.fillStyle = 'rgba(220,180,130,0.28)'; x.fillRect(94, 161, 69, 4);

  // wrist / forearm skin bridging cuff to fist
  const wristGrad = x.createLinearGradient(0, 168, 0, 128);
  wristGrad.addColorStop(0, '#a87c52'); wristGrad.addColorStop(1, '#c08a5c');
  x.fillStyle = wristGrad;
  x.beginPath();
  x.moveTo(97, 164); x.lineTo(161, 164); x.lineTo(154, 124); x.lineTo(104, 124);
  x.closePath(); x.fill();
  x.strokeStyle = outline; x.lineWidth = 3; x.stroke();

  // main mass of the fist
  const fistGrad = x.createLinearGradient(0, 30, 0, 150);
  fistGrad.addColorStop(0, '#d9ad7d'); fistGrad.addColorStop(0.55, '#bd8757'); fistGrad.addColorStop(1, '#96683f');
  x.fillStyle = fistGrad;
  x.beginPath(); x.roundRect(50, 30, 156, 122, 30); x.fill();
  x.strokeStyle = outline; x.lineWidth = 4; x.stroke();

  // curled fingers: four vertical wraps down the front face
  const centers = [82, 116, 150, 184];
  centers.forEach((cx, i) => {
    const fg = x.createLinearGradient(cx, 62, cx, 132);
    fg.addColorStop(0, '#dcb27f'); fg.addColorStop(0.6, '#bd8858'); fg.addColorStop(1, '#96683f');
    x.fillStyle = fg;
    x.beginPath(); x.roundRect(cx - 15, 64, 30, 64, 13); x.fill();
    x.strokeStyle = 'rgba(84,50,24,0.8)'; x.lineWidth = 3; x.stroke();
    // fingertip pad
    x.fillStyle = '#a67c50';
    x.beginPath(); x.ellipse(cx, 122, 11, 8, 0, 0, 7); x.fill();
    x.fillStyle = 'rgba(232,196,150,0.55)';
    x.beginPath(); x.ellipse(cx - 4, 118, 6, 4, -0.4, 0, 7); x.fill();
    // soft knuckle highlight, top-left of each finger
    x.fillStyle = 'rgba(238,205,160,0.45)';
    x.beginPath(); x.ellipse(cx - 3, 56 - (i % 2) * 2, 9, 6, 0, 0, 7); x.fill();
    x.fillStyle = 'rgba(100,54,28,0.4)';
    x.beginPath(); x.ellipse(cx + 6, 62, 5, 6, 0.3, 0, 7); x.fill();
  });
  // grooves between fingers
  x.strokeStyle = 'rgba(74,44,22,0.8)'; x.lineWidth = 3.5; x.lineCap = 'round';
  [99, 133, 167].forEach(gx => {
    x.beginPath(); x.moveTo(gx, 70); x.quadraticCurveTo(gx + 2, 98, gx, 126); x.stroke();
  });

  // thumb wrapped diagonally across the inner-lower fingers
  x.save();
  x.translate(70, 112); x.rotate(0.62);
  const thumbGrad = x.createLinearGradient(-20, 0, 20, 0);
  thumbGrad.addColorStop(0, '#96683f'); thumbGrad.addColorStop(0.5, '#c1915f'); thumbGrad.addColorStop(1, '#a67c50');
  x.fillStyle = thumbGrad;
  x.beginPath(); x.roundRect(-19, -46, 38, 92, 18); x.fill();
  x.strokeStyle = outline; x.lineWidth = 3; x.stroke();
  x.fillStyle = 'rgba(240,204,160,0.65)';
  x.beginPath(); x.ellipse(-6, -26, 7, 16, 0.15, 0, 7); x.fill();
  // thumbnail
  x.fillStyle = '#e6d3ae';
  x.beginPath(); x.ellipse(2, -36, 9, 12, 0.1, 0, 7); x.fill();
  x.strokeStyle = 'rgba(110,74,42,0.7)'; x.lineWidth = 2; x.stroke();
  x.restore();

  // top light + side shadow for a bit of form
  const sheen = x.createLinearGradient(50, 0, 206, 0);
  sheen.addColorStop(0, 'rgba(255,235,200,0.12)'); sheen.addColorStop(0.35, 'rgba(255,235,200,0)');
  sheen.addColorStop(1, 'rgba(52,28,12,0.4)');
  x.fillStyle = sheen;
  x.beginPath(); x.roundRect(50, 30, 156, 122, 30); x.fill();
  // shadow pooled under the fingers
  x.fillStyle = 'rgba(62,36,16,0.4)';
  x.beginPath(); x.ellipse(128, 148, 66, 12, 0, 0, 7); x.fill();

  // dirt specks + a couple of skinned knuckles (it's been a long night)
  for (let i = 0; i < 30; i++) {
    x.fillStyle = `rgba(74,50,28,${0.35 + r() * 0.45})`;
    x.beginPath(); x.arc(58 + r() * 140, 40 + r() * 105, 1 + r() * 2.4, 0, 7); x.fill();
  }
  x.fillStyle = 'rgba(130,44,30,0.55)';
  x.beginPath(); x.ellipse(117, 57, 4, 2.8, 0.3, 0, 7); x.fill();
  x.beginPath(); x.ellipse(151, 54, 3.4, 2.4, -0.2, 0, 7); x.fill();

  const tex = toSpriteTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// Boot/leg seen from the front for the first-person kick viewmodel. The sole
// leads the kick (toe up), with a trouser leg trailing off the bottom edge.
export function kickFootTexture() {
  const c = makeCanvas(256, 320);
  const x = c.getContext('2d');
  const r = mulberry32(77);
  const outline = 'rgba(34,20,10,0.85)';

  // Trouser leg rising from the bottom of the frame behind the boot.
  const legGrad = x.createLinearGradient(0, 320, 0, 186);
  legGrad.addColorStop(0, '#3f2f20'); legGrad.addColorStop(0.55, '#5c4832'); legGrad.addColorStop(1, '#6b543a');
  x.fillStyle = legGrad;
  x.beginPath();
  x.moveTo(86, 320); x.lineTo(102, 190); x.lineTo(154, 190); x.lineTo(172, 320);
  x.closePath(); x.fill();
  x.strokeStyle = outline; x.lineWidth = 5; x.stroke();
  // trouser folds
  x.strokeStyle = 'rgba(24,15,8,0.55)'; x.lineWidth = 5; x.lineCap = 'round';
  [[104, 316, 112, 250, 116, 214], [128, 320, 130, 264, 131, 222], [152, 316, 146, 254, 143, 214]].forEach(([ax, ay, bx, by, cx, cy]) => {
    x.beginPath(); x.moveTo(ax, ay); x.quadraticCurveTo(bx, by, cx, cy); x.stroke();
  });
  x.strokeStyle = 'rgba(210,178,128,0.28)'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(96, 312); x.lineTo(108, 210); x.stroke();

  // Boot upper silhouette (dark leather) around the sole.
  const bootGrad = x.createLinearGradient(66, 44, 190, 232);
  bootGrad.addColorStop(0, '#74482a'); bootGrad.addColorStop(0.55, '#563318'); bootGrad.addColorStop(1, '#3a2010');
  x.fillStyle = bootGrad;
  x.beginPath(); x.roundRect(64, 44, 128, 188, 58); x.fill();
  x.strokeStyle = outline; x.lineWidth = 7; x.stroke();
  // boot upper rim highlight + stitched cuff near the ankle
  x.strokeStyle = 'rgba(214,166,110,0.4)'; x.lineWidth = 4;
  x.beginPath(); x.roundRect(72, 52, 112, 170, 50); x.stroke();
  x.strokeStyle = 'rgba(28,16,8,0.7)'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(82, 212); x.quadraticCurveTo(128, 230, 174, 212); x.stroke();

  // Sole pad facing the viewer (toe at the top, heel at the bottom).
  const soleGrad = x.createLinearGradient(84, 60, 172, 218);
  soleGrad.addColorStop(0, '#a88962'); soleGrad.addColorStop(0.45, '#8b6b48'); soleGrad.addColorStop(1, '#63462b');
  x.fillStyle = soleGrad;
  x.beginPath(); x.roundRect(82, 60, 92, 156, 40); x.fill();
  x.strokeStyle = '#29170b'; x.lineWidth = 6; x.stroke();

  // Inner stitched border
  x.strokeStyle = 'rgba(236,210,164,0.5)'; x.lineWidth = 2.5; x.setLineDash([6, 6]);
  x.beginPath(); x.roundRect(90, 68, 76, 140, 32); x.stroke();
  x.setLineDash([]);

  // Tread grooves: toe pad crease, forefoot grooves, heel crease.
  x.strokeStyle = 'rgba(44,26,13,0.72)'; x.lineWidth = 5; x.lineCap = 'round';
  x.beginPath(); x.moveTo(94, 108); x.quadraticCurveTo(128, 120, 162, 108); x.stroke();
  [128, 142, 156].forEach(y => { x.beginPath(); x.moveTo(95, y); x.lineTo(161, y); x.stroke(); });
  x.beginPath(); x.moveTo(97, 172); x.quadraticCurveTo(128, 182, 159, 172); x.stroke();
  x.beginPath(); x.moveTo(104, 194); x.lineTo(152, 194); x.stroke();

  // Toe highlight + sole edge shading
  x.fillStyle = 'rgba(240,212,166,0.32)';
  x.beginPath(); x.ellipse(112, 84, 24, 14, -0.25, 0, 7); x.fill();
  const shade = x.createLinearGradient(82, 0, 174, 0);
  shade.addColorStop(0, 'rgba(255,235,200,0.10)'); shade.addColorStop(0.45, 'rgba(255,235,200,0)'); shade.addColorStop(1, 'rgba(30,15,6,0.32)');
  x.fillStyle = shade;
  x.beginPath(); x.roundRect(82, 60, 92, 156, 40); x.fill();

  // Dirt + scuffs
  for (let i = 0; i < 22; i++) {
    x.fillStyle = `rgba(66,44,24,${0.25 + r() * 0.35})`;
    x.beginPath(); x.arc(92 + r() * 72, 72 + r() * 132, 1 + r() * 2.2, 0, 7); x.fill();
  }
  x.strokeStyle = 'rgba(52,32,16,0.6)'; x.lineWidth = 2.5;
  x.beginPath(); x.moveTo(148, 100); x.lineTo(157, 110); x.stroke();

  const tex = toSpriteTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}
