import * as THREE from 'three';

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Small deterministic RNG so the village looks the same on every load.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toTexture(canvas, repeatX = 1, repeatY = 1) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  return tex;
}

function blotches(ctx, w, h, rand, colors, n, rMin, rMax, alpha) {
  for (let i = 0; i < n; i++) {
    ctx.globalAlpha = alpha * (0.4 + rand() * 0.6);
    ctx.fillStyle = colors[(rand() * colors.length) | 0];
    ctx.beginPath();
    ctx.ellipse(rand() * w, rand() * h, rMin + rand() * (rMax - rMin), rMin + rand() * (rMax - rMin) * 0.7, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function stoneBase(ctx, w, h, rand, baseY) {
  ctx.fillStyle = '#57504a';
  ctx.fillRect(0, baseY, w, h - baseY);
  const bh = 22;
  for (let y = baseY; y < h; y += bh) {
    let x = -((y / bh) % 2) * 26;
    while (x < w) {
      const sw = 38 + rand() * 30;
      const g = 88 + ((rand() * 40) | 0);
      ctx.fillStyle = `rgb(${g},${g - 4},${g - 12})`;
      ctx.beginPath();
      ctx.roundRect(x + 2, y + 2, sw - 4, bh - 4, 5);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(x + 4, y + 3, sw - 8, 4);
      x += sw;
    }
  }
  ctx.fillStyle = 'rgba(20,14,10,0.55)';
  ctx.fillRect(0, baseY - 3, w, 4);
}

export function timberTexture() {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(11);
  x.fillStyle = '#d7c39a'; x.fillRect(0, 0, 256, 256);
  blotches(x, 256, 256, r, ['#c8ae7e', '#e6d5b0', '#bfa678'], 90, 6, 30, 0.25);
  // plaster cracks
  x.strokeStyle = 'rgba(90,70,45,0.35)'; x.lineWidth = 1.5;
  for (let i = 0; i < 8; i++) {
    x.beginPath(); let px = r() * 256, py = r() * 180; x.moveTo(px, py);
    for (let s = 0; s < 5; s++) { px += (r() - 0.5) * 30; py += r() * 22; x.lineTo(px, py); }
    x.stroke();
  }
  // timber frame
  const beam = '#4a3320';
  x.fillStyle = beam;
  [0, 58, 124, 190, 246].forEach(bx => x.fillRect(bx, 0, 11, 256));
  [0, 62, 128, 196].forEach(by => x.fillRect(0, by, 256, 11));
  // diagonal braces
  x.save(); x.translate(92, 96); x.rotate(0.7); x.fillRect(-46, -6, 92, 12); x.restore();
  x.save(); x.translate(164, 96); x.rotate(-0.7); x.fillRect(-46, -6, 92, 12); x.restore();
  x.save(); x.translate(92, 162); x.rotate(-0.7); x.fillRect(-46, -6, 92, 12); x.restore();
  x.save(); x.translate(164, 162); x.rotate(0.7); x.fillRect(-46, -6, 92, 12); x.restore();
  // beam shading + pegs
  x.fillStyle = 'rgba(255,235,200,0.13)';
  [0, 58, 124, 190, 246].forEach(bx => x.fillRect(bx, 0, 3, 256));
  x.fillStyle = '#2c1d10';
  for (const bx of [5, 63, 129, 195, 251]) for (const by of [8, 70, 136, 204]) { x.beginPath(); x.arc(bx, by, 3, 0, 7); x.fill(); }
  stoneBase(x, 256, 256, r, 210);
  return toTexture(c);
}

export function stoneTexture(seed = 23) {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#6a6257'; x.fillRect(0, 0, 256, 256);
  const bh = 32;
  for (let row = 0; row < 8; row++) {
    let px = (row % 2) ? -30 : 0;
    while (px < 256) {
      const sw = 52 + r() * 34;
      const g = 112 + ((r() * 46) | 0);
      x.fillStyle = `rgb(${g},${g - 3},${g - 14})`;
      x.beginPath(); x.roundRect(px + 3, row * bh + 3, sw - 6, bh - 6, 7); x.fill();
      x.fillStyle = 'rgba(255,255,255,0.10)'; x.fillRect(px + 8, row * bh + 4, sw - 16, 5);
      x.fillStyle = 'rgba(0,0,0,0.16)'; x.fillRect(px + 8, (row + 1) * bh - 9, sw - 16, 5);
      blotches(x, 256, 256, r, ['#584f42'], 2, 4, 12, 0.18);
      px += sw;
    }
  }
  // moss near the bottom, damp streaks
  blotches(x, 256, 256, r, ['#4d6034', '#5d7038', '#3e4f2a'], 46, 5, 20, 0.3);
  x.globalAlpha = 0.16; x.fillStyle = '#2e2a22';
  for (let i = 0; i < 6; i++) x.fillRect(r() * 256, 0, 3 + r() * 5, 90 + r() * 160);
  x.globalAlpha = 1;
  // cracks
  x.strokeStyle = 'rgba(30,26,20,0.55)'; x.lineWidth = 1.6;
  for (let i = 0; i < 5; i++) {
    x.beginPath(); let px = r() * 256, py = r() * 120; x.moveTo(px, py);
    for (let s = 0; s < 6; s++) { px += (r() - 0.5) * 24; py += 18 + r() * 20; x.lineTo(px, py); } x.stroke();
  }
  return toTexture(c);
}

export function woodTexture(seed = 37) {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#6d4f31'; x.fillRect(0, 0, 256, 256);
  for (let px = 0; px < 256; px += 32) {
    const tone = 96 + ((r() * 40) | 0);
    x.fillStyle = `rgb(${tone + 22},${tone - 8},${tone - 44})`;
    x.fillRect(px + 1, 0, 30, 256);
    // grain
    x.strokeStyle = 'rgba(46,29,15,0.35)'; x.lineWidth = 1.2;
    for (let gline = 0; gline < 4; gline++) {
      x.beginPath(); const gx = px + 5 + r() * 22; x.moveTo(gx, 0);
      x.bezierCurveTo(gx + (r() - 0.5) * 6, 80, gx + (r() - 0.5) * 6, 170, gx, 256); x.stroke();
    }
    // knots
    if (r() > 0.45) {
      const kx = px + 16, ky = r() * 256;
      x.strokeStyle = 'rgba(40,25,11,0.7)';
      x.beginPath(); x.ellipse(kx, ky, 4 + r() * 3, 6 + r() * 4, 0, 0, 7); x.stroke();
      x.fillStyle = 'rgba(40,25,11,0.8)'; x.beginPath(); x.ellipse(kx, ky, 2, 3, 0, 0, 7); x.fill();
    }
    x.fillStyle = 'rgba(20,12,5,0.65)'; x.fillRect(px, 0, 2, 256);
  }
  // weather streaks + horizontal brace
  blotches(x, 256, 256, r, ['#57402a', '#7d5f3c'], 36, 6, 22, 0.2);
  x.fillStyle = 'rgba(52,34,17,0.9)'; x.fillRect(0, 118, 256, 14);
  x.fillStyle = '#1d1d22';
  for (let px = 16; px < 256; px += 32) { x.beginPath(); x.arc(px, 125, 3.4, 0, 7); x.fill(); }
  return toTexture(c);
}

export function churchTexture() {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(51);
  x.fillStyle = '#7a7264'; x.fillRect(0, 0, 256, 256);
  const bh = 30;
  for (let row = 0; row < 9; row++) {
    let px = (row % 2) ? -26 : 0;
    while (px < 256) {
      const sw = 48 + r() * 30; const g = 122 + ((r() * 36) | 0);
      x.fillStyle = `rgb(${g},${g - 2},${g - 16})`;
      x.beginPath(); x.roundRect(px + 3, row * bh + 3, sw - 6, bh - 6, 6); x.fill();
      px += sw;
    }
  }
  blotches(x, 256, 256, r, ['#4d6034', '#5d7038'], 26, 5, 16, 0.25);
  // tall arched stained window
  const win = (cx, cy, w, h) => {
    x.save();
    x.beginPath();
    x.moveTo(cx - w / 2, cy + h / 2);
    x.lineTo(cx - w / 2, cy - h / 2 + w / 2);
    x.arc(cx, cy - h / 2 + w / 2, w / 2, Math.PI, 0);
    x.lineTo(cx + w / 2, cy + h / 2);
    x.closePath();
    const grad = x.createLinearGradient(cx, cy - h / 2, cx, cy + h / 2);
    grad.addColorStop(0, '#7a4fb5'); grad.addColorStop(0.45, '#d98a2b'); grad.addColorStop(1, '#8a3324');
    x.fillStyle = grad; x.fill();
    x.strokeStyle = '#2c2620'; x.lineWidth = 5; x.stroke();
    x.clip();
    x.strokeStyle = 'rgba(24,18,12,0.8)'; x.lineWidth = 3;
    x.beginPath(); x.moveTo(cx, cy - h / 2); x.lineTo(cx, cy + h / 2); x.stroke();
    x.beginPath(); x.moveTo(cx - w / 2, cy); x.lineTo(cx + w / 2, cy); x.stroke();
    x.restore();
  };
  win(128, 128, 62, 130);
  // rose window near top
  x.save(); x.translate(128, 40);
  x.fillStyle = '#5a3d8f'; x.beginPath(); x.arc(0, 0, 20, 0, 7); x.fill();
  x.strokeStyle = '#2c2620'; x.lineWidth = 4; x.stroke();
  x.fillStyle = '#e8a83c'; x.beginPath(); x.arc(0, 0, 8, 0, 7); x.fill();
  x.strokeStyle = '#2c2620'; x.lineWidth = 2.5;
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; x.beginPath(); x.arc(Math.cos(a) * 14, Math.sin(a) * 14, 4.5, 0, 7); x.stroke(); }
  x.restore();
  return toTexture(c);
}

export function roofTexture(seed = 67) {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#4c3428'; x.fillRect(0, 0, 256, 256);
  const tones = ['#6e4433', '#7d4f38', '#5e3a2c', '#75503c'];
  for (let row = 0; row < 8; row++) {
    let px = (row % 2) ? -18 : 0;
    while (px < 256) {
      const sw = 38;
      x.fillStyle = tones[(r() * tones.length) | 0];
      x.beginPath();
      x.moveTo(px + 2, row * 32 + 30);
      x.lineTo(px + 2, row * 32 + 4);
      x.arc(px + sw / 2, row * 32 + 6, sw / 2 - 2, Math.PI, 0);
      x.lineTo(px + sw - 2, row * 32 + 30);
      x.closePath(); x.fill();
      x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(px + 3, row * 32 + 27, sw - 6, 4);
      px += sw;
    }
  }
  blotches(x, 256, 256, r, ['#3d2b20', '#86604a'], 30, 5, 16, 0.2);
  return toTexture(c);
}

export function groundTexture(seed = 83) {
  const c = makeCanvas(512, 512); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#55432e'; x.fillRect(0, 0, 512, 512);
  blotches(x, 512, 512, r, ['#635136', '#483822', '#6d5a3d'], 320, 8, 46, 0.35);
  // cobblestones
  const cw = 64, ch = 46;
  for (let row = 0; row < 12; row++) {
    for (let col = -1; col < 9; col++) {
      const cx = col * cw + (row % 2) * 30 + (r() - 0.5) * 8;
      const cy = row * ch + (r() - 0.5) * 6;
      const g = 96 + ((r() * 44) | 0);
      x.fillStyle = `rgb(${g},${g - 3},${g - 14})`;
      x.beginPath(); x.ellipse(cx, cy, 24 + r() * 7, 16 + r() * 5, (r() - 0.5) * 0.5, 0, 7); x.fill();
      x.fillStyle = 'rgba(255,255,255,0.10)';
      x.beginPath(); x.ellipse(cx - 6, cy - 5, 12 + r() * 5, 7, -0.3, 0, 7); x.fill();
      x.fillStyle = 'rgba(0,0,0,0.18)';
      x.beginPath(); x.ellipse(cx + 5, cy + 7, 14, 6, 0.2, 0, 7); x.fill();
    }
  }
  // straw + grass flecks between stones
  x.strokeStyle = 'rgba(122,110,52,0.8)'; x.lineWidth = 2;
  for (let i = 0; i < 140; i++) {
    const px = r() * 512, py = r() * 512;
    x.beginPath(); x.moveTo(px, py); x.lineTo(px + (r() - 0.5) * 10, py - 5 - r() * 7); x.stroke();
  }
  blotches(x, 512, 512, r, ['#46532c'], 60, 4, 14, 0.3);
  const tex = toTexture(c); tex.repeat.set(20, 14);
  return tex;
}

export function grassTexture(seed = 97) {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#37402a'; x.fillRect(0, 0, 256, 256);
  blotches(x, 256, 256, r, ['#2e3822', '#43512f', '#4d5c34', '#3a4630'], 260, 6, 30, 0.4);
  x.strokeStyle = 'rgba(96,118,58,0.8)'; x.lineWidth = 1.6;
  for (let i = 0; i < 500; i++) {
    const px = r() * 256, py = r() * 256;
    x.beginPath(); x.moveTo(px, py); x.lineTo(px + (r() - 0.5) * 6, py - 4 - r() * 6); x.stroke();
  }
  const tex = toTexture(c); tex.repeat.set(28, 28);
  return tex;
}

export function dirtTexture(seed = 103) {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(seed);
  x.fillStyle = '#5d4630'; x.fillRect(0, 0, 256, 256);
  blotches(x, 256, 256, r, ['#6b543a', '#4e3b28', '#756040'], 200, 6, 34, 0.4);
  x.fillStyle = 'rgba(140,128,104,0.5)';
  for (let i = 0; i < 260; i++) { x.beginPath(); x.arc(r() * 256, r() * 256, 1 + r() * 2.6, 0, 7); x.fill(); }
  const tex = toTexture(c); tex.repeat.set(3, 3);
  return tex;
}

export function doorTexture() {
  const c = makeCanvas(128, 256); const x = c.getContext('2d'); const r = mulberry32(7);
  x.fillStyle = '#4e3620'; x.fillRect(0, 0, 128, 256);
  for (let px = 0; px < 128; px += 26) {
    const t = 84 + ((r() * 30) | 0);
    x.fillStyle = `rgb(${t + 20},${t - 16},${t - 48})`; x.fillRect(px + 1, 0, 24, 256);
    x.fillStyle = 'rgba(16,9,4,0.7)'; x.fillRect(px, 0, 2, 256);
  }
  // arched top shading
  const grad = x.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(0,0,0,0.35)'); grad.addColorStop(0.25, 'rgba(0,0,0,0)');
  x.fillStyle = grad; x.fillRect(0, 0, 128, 256);
  // iron bands + studs
  x.fillStyle = '#232329';
  [36, 118, 204].forEach(by => x.fillRect(0, by, 128, 16));
  x.fillStyle = '#0f0f12';
  [36, 118, 204].forEach(by => { for (let px = 12; px < 128; px += 26) { x.beginPath(); x.arc(px, by + 8, 3.4, 0, 7); x.fill(); } });
  // ring handle
  x.strokeStyle = '#15151a'; x.lineWidth = 6;
  x.beginPath(); x.arc(102, 138, 13, 0, 7); x.stroke();
  x.fillStyle = '#15151a'; x.beginPath(); x.arc(102, 122, 6, 0, 7); x.fill();
  // hinge straps
  x.fillStyle = '#1b1b20'; x.fillRect(0, 44, 52, 9); x.fillRect(0, 200, 52, 9);
  return toTexture(c);
}

export function tavernSignTexture() {
  const c = makeCanvas(256, 160); const x = c.getContext('2d');
  x.fillStyle = '#3d2a18'; x.fillRect(0, 0, 256, 160);
  x.strokeStyle = '#7d5f3c'; x.lineWidth = 2;
  for (let px = 6; px < 256; px += 8) { x.beginPath(); x.moveTo(px, 0); x.lineTo(px, 160); x.stroke(); }
  x.strokeStyle = '#c9a35c'; x.lineWidth = 5; x.strokeRect(10, 10, 236, 140);
  // little tankard
  x.save(); x.translate(128, 62);
  x.fillStyle = '#b8b0a0';
  x.beginPath(); x.roundRect(-20, -18, 40, 40, 5); x.fill();
  x.strokeStyle = '#b8b0a0'; x.lineWidth = 7;
  x.beginPath(); x.arc(30, 2, 13, -1.2, 1.2); x.stroke();
  x.fillStyle = '#e9e2cf';
  x.beginPath(); x.ellipse(0, -18, 20, 8, 0, 0, 7); x.fill();
  x.beginPath(); x.ellipse(-12, -24, 9, 7, 0, 0, 7); x.fill();
  x.beginPath(); x.ellipse(10, -25, 10, 7, 0, 0, 7); x.fill();
  x.restore();
  x.fillStyle = '#e8c874'; x.font = 'bold 34px Georgia, serif'; x.textAlign = 'center';
  x.fillText('TAVERN', 128, 128);
  return toTexture(c);
}

export function stripesTexture(c1 = '#8a3b2e', c2 = '#d8c9a8', seed = 113) {
  const c = makeCanvas(256, 128); const x = c.getContext('2d'); const r = mulberry32(seed);
  for (let px = 0; px < 256; px += 32) { x.fillStyle = (px / 32) % 2 ? c2 : c1; x.fillRect(px, 0, 32, 128); }
  blotches(x, 256, 128, r, ['#5a4630', '#9a8a68'], 40, 4, 16, 0.16);
  x.fillStyle = 'rgba(0,0,0,0.18)'; x.fillRect(0, 112, 256, 16);
  return toTexture(c);
}

export function stainedGlassTexture() {
  const c = makeCanvas(128, 192); const x = c.getContext('2d');
  x.clearRect(0, 0, 128, 192);
  x.beginPath();
  x.moveTo(14, 188); x.lineTo(14, 62); x.arc(64, 62, 50, Math.PI, 0); x.lineTo(114, 188); x.closePath();
  const cols = ['#28418f', '#b53a5e', '#d99b2b', '#3d7d5a', '#6b46b8', '#b53a2e'];
  x.save(); x.clip();
  for (let row = 0; row < 5; row++) for (let col = 0; col < 3; col++) {
    x.fillStyle = cols[(row * 3 + col) % cols.length];
    x.fillRect(14 + col * 34, 20 + row * 36, 34, 36);
  }
  x.fillStyle = '#e8b73c'; x.beginPath(); x.arc(64, 78, 15, 0, 7); x.fill();
  x.restore();
  x.strokeStyle = '#211a14'; x.lineWidth = 7;
  x.beginPath();
  x.moveTo(14, 188); x.lineTo(14, 62); x.arc(64, 62, 50, Math.PI, 0); x.lineTo(114, 188); x.stroke();
  x.lineWidth = 4;
  x.beginPath(); x.moveTo(64, 12); x.lineTo(64, 188); x.stroke();
  x.beginPath(); x.moveTo(14, 92); x.lineTo(114, 92); x.stroke();
  x.beginPath(); x.moveTo(14, 140); x.lineTo(114, 140); x.stroke();
  const tex = toTexture(c); tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export function moonTexture() {
  const c = makeCanvas(256, 256); const x = c.getContext('2d'); const r = mulberry32(131);
  const halo = x.createRadialGradient(128, 128, 20, 128, 128, 128);
  halo.addColorStop(0, 'rgba(230,235,255,0.35)'); halo.addColorStop(0.45, 'rgba(180,190,240,0.12)'); halo.addColorStop(1, 'rgba(160,170,230,0)');
  x.fillStyle = halo; x.fillRect(0, 0, 256, 256);
  const body = x.createRadialGradient(108, 104, 8, 128, 128, 78);
  body.addColorStop(0, '#f4f6ff'); body.addColorStop(0.75, '#cfd6ee'); body.addColorStop(1, '#a7b0cf');
  x.fillStyle = body; x.beginPath(); x.arc(128, 128, 72, 0, 7); x.fill();
  x.fillStyle = 'rgba(150,160,195,0.35)';
  for (let i = 0; i < 14; i++) {
    const a = r() * 7, d = r() * 52;
    x.beginPath(); x.arc(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 3 + r() * 9, 0, 7); x.fill();
  }
  const tex = toTexture(c); tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}
