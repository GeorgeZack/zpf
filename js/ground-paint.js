// Shared world-space ground paint engine for the level editor and in-game
// runtime. Strokes are stored in map data as world-space dabs so they can be
// replayed deterministically and later reused for surface decals (e.g. blood
// splatters projected onto buildings as well as the ground).
//
// Map schema:
//   map.groundPaint = {
//     strokes: [
//       { tex: 'dirt'|'cobble'|'grass'|'mud'|'blood'|'ash'|null,
//         mode: 'paint'|'erase',
//         dabs: [ [x, z, radius, rotation, alpha], ... ]  // x/z in world metres
//       }
//     ]
//   }

import { groundTexture, dirtTexture, grassTexture, makeCanvas, mulberry32 } from './textures.js';

export const GROUND_TEXTURE_INFO = {
  cobble: { label: 'Cobble', tileM: 2.0 },
  dirt: { label: 'Dirt road', tileM: 2.8 },
  grass: { label: 'Grass', tileM: 2.1 },
  mud: { label: 'Mud', tileM: 2.4 },
  ash: { label: 'Ash', tileM: 2.6 },
  blood: { label: 'Blood', tileM: 1.8 },
  rock: { label: 'Rock', tileM: 2.6 },
  moss: { label: 'Moss', tileM: 2.2 },
  sand: { label: 'Sand', tileM: 2.4 },
  snow: { label: 'Snow', tileM: 2.8 },
};

const tileCache = new Map();
const stampCache = new Map();
const STAMP_SIZE = 160;

function tileCanvas(name) {
  if (tileCache.has(name)) return tileCache.get(name);
  let c;
  if (name === 'cobble') c = groundTexture().image;
  else if (name === 'dirt') c = dirtTexture().image;
  else if (name === 'grass') c = grassTexture().image;
  else if (name === 'mud') c = makeCustomTile('mud');
  else if (name === 'ash') c = makeCustomTile('ash');
  else if (name === 'blood') c = makeCustomTile('blood');
  else if (name === 'rock') c = makeCustomTile('rock');
  else if (name === 'moss') c = makeCustomTile('moss');
  else if (name === 'sand') c = makeCustomTile('sand');
  else if (name === 'snow') c = makeCustomTile('snow');
  else c = makeCustomTile('dirt');
  tileCache.set(name, c);
  return c;
}

function makeCustomTile(kind) {
  const c = makeCanvas(256, 256);
  const x = c.getContext('2d');
  const r = mulberry32(kind === 'mud' ? 211 : kind === 'ash' ? 223 : 227);
  if (kind === 'mud') {
    x.fillStyle = '#3a2c20'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 220; i++) {
      x.globalAlpha = 0.18 + r() * 0.28;
      x.fillStyle = ['#2a2018', '#4a3828', '#33271d', '#55412d'][(r() * 4) | 0];
      x.beginPath();
      x.ellipse(r() * 256, r() * 256, 5 + r() * 30, 3 + r() * 18, r() * Math.PI, 0, Math.PI * 2);
      x.fill();
    }
    x.globalAlpha = 0.22; x.strokeStyle = '#6d5a40'; x.lineWidth = 1.4;
    for (let i = 0; i < 60; i++) {
      const px = r() * 256, py = r() * 256;
      x.beginPath(); x.ellipse(px, py, 3 + r() * 9, 1.2 + r() * 2.5, r() * 3, 0, 7); x.stroke();
    }
    x.globalAlpha = 1;
  } else if (kind === 'ash') {
    x.fillStyle = '#5e5c58'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 260; i++) {
      x.globalAlpha = 0.12 + r() * 0.22;
      x.fillStyle = ['#3a3836', '#77746c', '#4d4b47', '#8a867c'][(r() * 4) | 0];
      x.beginPath(); x.arc(r() * 256, r() * 256, 1 + r() * 7, 0, 7); x.fill();
    }
    x.globalAlpha = 1;
  } else if (kind === 'blood') {
    // Transparent tile of splats + droplets so the brush reads as a splatter
    // rather than a flat red blob.
    x.clearRect(0, 0, 256, 256);
    const tones = ['#5c0d0d', '#7a1210', '#941813', '#4a0909', '#a31c16'];
    const splat = (cx, cy, rad) => {
      x.globalAlpha = 0.55 + r() * 0.4;
      x.fillStyle = tones[(r() * tones.length) | 0];
      for (let k = 0; k < 6; k++) {
        const a = r() * Math.PI * 2, d = r() * rad * 0.5;
        x.beginPath();
        x.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rad * (0.35 + r() * 0.55), rad * (0.25 + r() * 0.45), r() * 3, 0, 7);
        x.fill();
      }
      for (let k = 0; k < 10; k++) {
        const a = r() * Math.PI * 2, d = rad * (0.75 + r() * 0.9);
        x.beginPath();
        x.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 1.2 + r() * rad * 0.13, 0, 7);
        x.fill();
      }
    };
    // tile-wrap helper so repeated stamps stay reasonably seamless
    for (let i = 0; i < 10; i++) {
      const cx = 24 + r() * 208, cy = 24 + r() * 208, rad = 10 + r() * 30;
      for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) splat(cx + ox, cy + oy, rad);
    }
    x.globalAlpha = 1;
  } else if (kind === 'rock') {
    x.fillStyle = '#5c5a55'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 160; i++) {
      x.globalAlpha = 0.18 + r() * 0.3;
      x.fillStyle = ['#46443f', '#77756e', '#3a3935', '#8a877d', '#65635c'][(r() * 5) | 0];
      x.beginPath();
      const w = 8 + r() * 42, h = 5 + r() * 24;
      x.roundRect(r() * 256 - 20, r() * 256 - 12, w, h, 2 + r() * 4);
      x.fill();
    }
    x.globalAlpha = 0.35; x.strokeStyle = '#2e2c29'; x.lineWidth = 1.5;
    for (let i = 0; i < 30; i++) {
      const px = r() * 256, py = r() * 256;
      x.beginPath(); x.moveTo(px, py);
      x.lineTo(px + (r() - 0.5) * 34, py + (r() - 0.5) * 28);
      x.stroke();
    }
    x.globalAlpha = 1;
  } else if (kind === 'moss') {
    x.fillStyle = '#4d5f3c'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 280; i++) {
      x.globalAlpha = 0.16 + r() * 0.32;
      x.fillStyle = ['#3a4a2c', '#657a45', '#566b3b', '#74894e'][(r() * 4) | 0];
      x.beginPath(); x.arc(r() * 256, r() * 256, 2 + r() * 12, 0, 7); x.fill();
    }
    x.globalAlpha = 1;
  } else if (kind === 'sand') {
    x.fillStyle = '#a8956c'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 240; i++) {
      x.globalAlpha = 0.12 + r() * 0.22;
      x.fillStyle = ['#bfae84', '#94815b', '#c7b78f', '#887650'][(r() * 4) | 0];
      x.beginPath(); x.ellipse(r() * 256, r() * 256, 5 + r() * 24, 2 + r() * 7, r() * 3, 0, 7); x.fill();
    }
    x.globalAlpha = 1;
  } else if (kind === 'snow') {
    x.fillStyle = '#d7dde2'; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 220; i++) {
      x.globalAlpha = 0.15 + r() * 0.3;
      x.fillStyle = ['#eef2f5', '#c3cdd5', '#ffffff', '#b9c5cf'][(r() * 4) | 0];
      x.beginPath(); x.arc(r() * 256, r() * 256, 3 + r() * 16, 0, 7); x.fill();
    }
    x.globalAlpha = 1;
  }
  return c;
}

function stampCanvas(name, radius) {
  const info = GROUND_TEXTURE_INFO[name] || GROUND_TEXTURE_INFO.dirt;
  const tilesAcross = Math.max(1, Math.min(8, Math.round((radius * 2) / info.tileM)));
  const key = `${name}:${tilesAcross}`;
  if (stampCache.has(key)) return stampCache.get(key);
  const tile = tileCanvas(name);
  const c = makeCanvas(STAMP_SIZE, STAMP_SIZE);
  const x = c.getContext('2d');
  const pat = x.createPattern(tile, 'repeat');
  const scale = (STAMP_SIZE / tilesAcross) / tile.width;
  if (pat && pat.setTransform && typeof DOMMatrix !== 'undefined') {
    pat.setTransform(new DOMMatrix([scale, 0, 0, scale, 0, 0]));
  }
  x.fillStyle = pat;
  x.fillRect(0, 0, STAMP_SIZE, STAMP_SIZE);
  // Feather the stamp into a soft circular brush.
  x.globalCompositeOperation = 'destination-in';
  const g = x.createRadialGradient(STAMP_SIZE / 2, STAMP_SIZE / 2, 0, STAMP_SIZE / 2, STAMP_SIZE / 2, STAMP_SIZE / 2);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.62, 'rgba(0,0,0,0.94)');
  g.addColorStop(0.86, 'rgba(0,0,0,0.48)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, STAMP_SIZE, STAMP_SIZE);
  stampCache.set(key, c);
  return c;
}

export function paintRect(map) {
  const b = map.bounds || { minX: -30, maxX: 30, minZ: -24, maxZ: 34 };
  return { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
}

export function paintCanvasSize(rect, maxDim = 1024) {
  const wm = Math.max(1, rect.maxX - rect.minX);
  const dm = Math.max(1, rect.maxZ - rect.minZ);
  const scale = Math.min(maxDim / wm, maxDim / dm);
  return {
    width: Math.max(64, Math.round(wm * scale)),
    height: Math.max(64, Math.round(dm * scale)),
  };
}

export function makePaintCanvas(map, maxDim = 1024) {
  const rect = paintRect(map);
  const { width, height } = paintCanvasSize(rect, maxDim);
  const c = makeCanvas(width, height);
  return c;
}

export function paintWorldToCanvas(rect, canvas, x, z) {
  return {
    x: (x - rect.minX) / (rect.maxX - rect.minX) * canvas.width,
    y: (z - rect.minZ) / (rect.maxZ - rect.minZ) * canvas.height,
  };
}

export function paintCanvasToWorld(rect, canvas, px, py) {
  return {
    x: rect.minX + (px / canvas.width) * (rect.maxX - rect.minX),
    z: rect.minZ + (py / canvas.height) * (rect.maxZ - rect.minZ),
  };
}

// Draw one world-space dab [x, z, radius, rotation, alpha] onto a paint canvas.
export function drawPaintDab(ctx, rect, canvasW, canvasH, dab, tex, mode) {
  const [x, z, radius, rot, alpha] = dab;
  const sx = canvasW / (rect.maxX - rect.minX);
  const sy = canvasH / (rect.maxZ - rect.minZ);
  const px = (x - rect.minX) * sx;
  const py = (z - rect.minZ) * sy;
  const rpx = Math.max(0.5, radius * (sx + sy) * 0.5);
  ctx.save();
  if (mode === 'erase' || !tex) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = alpha;
    const g = ctx.createRadialGradient(px, py, 0, px, py, rpx);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.9)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, rpx, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const stamp = stampCanvas(tex, radius);
    ctx.globalAlpha = alpha;
    ctx.translate(px, py);
    ctx.rotate(rot || 0);
    ctx.drawImage(stamp, -rpx, -rpx, rpx * 2, rpx * 2);
  }
  ctx.restore();
}

export function replayGroundPaint(canvas, rect, strokes = []) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const stroke of strokes) {
    const mode = stroke.mode === 'erase' ? 'erase' : 'paint';
    const tex = mode === 'erase' ? null : (stroke.tex || 'dirt');
    for (const dab of (stroke.dabs || [])) {
      drawPaintDab(ctx, rect, canvas.width, canvas.height, dab, tex, mode);
    }
  }
}

export function renderGroundPaint(map, strokes = null, opts = {}) {
  const rect = paintRect(map);
  const canvas = makePaintCanvas(map, opts.maxDim || 1024);
  const list = strokes || map.groundPaint?.strokes || [];
  replayGroundPaint(canvas, rect, list);
  return canvas;
}

export function texturePreviewDataUrl(name) {
  try { return tileCanvas(name).toDataURL('image/png'); } catch { return ''; }
}

export function paintDabCount(strokes = []) {
  let n = 0;
  for (const s of strokes) n += (s.dabs || []).length;
  return n;
}
