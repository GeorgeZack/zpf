// Tiny procedural WebAudio synth — no audio assets needed.
export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.lastGroan = 0;
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.45;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1.2;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    } catch { /* audio is optional */ }
  }

  tone(type, f0, f1, dur, vol, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(this.master);
    osc.start(t); osc.stop(t + dur + 0.05);
  }

  noise(dur, vol, filterType, f0, f1, q = 1, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const filt = this.ctx.createBiquadFilter();
    filt.type = filterType; filt.Q.value = q;
    filt.frequency.setValueAtTime(f0, t);
    filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filt); filt.connect(g); g.connect(this.master);
    src.start(t, Math.random() * 0.8); src.stop(t + dur + 0.05);
  }

  swing() {
    this.noise(0.16, 0.16, 'bandpass', 900, 220, 1.4);
  }

  hitFlesh() {
    this.tone('sine', 150, 42, 0.2, 0.85);
    this.noise(0.14, 0.5, 'lowpass', 900, 220, 0.8);
    this.noise(0.06, 0.3, 'highpass', 1800, 3200, 0.7);
  }

  hitWall() {
    this.tone('sine', 110, 50, 0.13, 0.5);
    this.noise(0.1, 0.3, 'lowpass', 700, 200, 0.8);
  }

  hurt() {
    this.tone('sawtooth', 120, 55, 0.22, 0.4);
    this.noise(0.16, 0.3, 'lowpass', 800, 240, 0.8);
  }

  groan(dist = 5) {
    if (!this.ctx) return;
    const now = performance.now();
    if (now - this.lastGroan < 700) return;
    this.lastGroan = now;
    const vol = Math.max(0.03, 0.34 - dist * 0.028);
    const base = 62 + Math.random() * 36;
    const dur = 0.7 + Math.random() * 0.7;
    // wobbling saw growl through a lowpass — crude zombie voice
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.linearRampToValueAtTime(base * 0.72, t + dur);
    const vib = this.ctx.createOscillator();
    vib.frequency.value = 9 + Math.random() * 6;
    const vibGain = this.ctx.createGain();
    vibGain.gain.value = base * 0.07;
    vib.connect(vibGain); vibGain.connect(osc.frequency);
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass'; filt.frequency.value = 340;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.3);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    osc.connect(filt); filt.connect(g); g.connect(this.master);
    osc.start(t); vib.start(t); osc.stop(t + dur + 0.05); vib.stop(t + dur + 0.05);
  }

  zombieDie() {
    this.tone('sawtooth', 140, 38, 0.65, 0.35);
    this.noise(0.4, 0.3, 'lowpass', 900, 180, 0.8, 0.05);
  }

  footstep(alt) {
    this.noise(0.07, 0.05, 'lowpass', alt ? 420 : 340, 160, 0.7);
  }

  waveHorn() {
    [98, 147, 196].forEach((f, i) => this.tone('sawtooth', f, f * 0.99, 0.9, 0.1 + i * 0.02, i * 0.04));
  }

  jump() {
    this.noise(0.13, 0.1, 'bandpass', 520, 180, 1.2);
  }

  land(hard) {
    this.tone('sine', hard ? 170 : 120, 48, hard ? 0.16 : 0.1, hard ? 0.5 : 0.22);
    this.noise(0.1, hard ? 0.35 : 0.15, 'lowpass', 600, 180, 0.8);
  }

  grappleFire() {
    this.tone('square', 320, 90, 0.12, 0.14);
    this.noise(0.09, 0.18, 'bandpass', 1700, 500, 2);
  }

  grappleHit() {
    this.tone('triangle', 900, 480, 0.07, 0.2);
    this.noise(0.05, 0.2, 'highpass', 2600, 3600, 0.7);
  }

  mantle() {
    this.noise(0.18, 0.24, 'bandpass', 720, 240, 1.1);
    this.tone('sine', 145, 70, 0.13, 0.18);
  }

  wallScrape() {
    this.noise(0.07, 0.07, 'bandpass', 900, 420, 1.4);
  }

  pickup() {
    this.tone('sine', 659, 659, 0.09, 0.14);
    this.tone('sine', 880, 880, 0.14, 0.14, 0.07);
  }
}
