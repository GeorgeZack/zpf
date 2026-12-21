// Tiny procedural WebAudio synth — no audio assets needed.
// Audio is intentionally disabled for now: no AudioContext is created and
// every Sfx call below stays a no-op while this flag is false.
const AUDIO_ENABLED = false;

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.lastGroan = 0;
    this.ambience = null;
  }

  ensure() {
    if (!AUDIO_ENABLED) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.42;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1.2;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.startAmbience();
    } catch { /* audio is optional */ }
  }

  // Layered Source-style soundscape: a looping wind bed + low drone, plus
  // randomized distant one-shots (bell, crows, creaks, far groans, gusts).
  startAmbience() {
    if (!this.ctx || this.ambience) return;
    const ctx = this.ctx;
    try {
      // Wind bed: looped noise through a slowly wandering lowpass, with a
      // slow amplitude LFO so the wind breathes.
      const wind = ctx.createBufferSource();
      wind.buffer = this.noiseBuf; wind.loop = true; wind.playbackRate.value = 0.42;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'lowpass'; windFilter.frequency.value = 250; windFilter.Q.value = 0.55;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.05;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.065;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.024;
      lfo.connect(lfoGain); lfoGain.connect(windGain.gain);
      const flfo = ctx.createOscillator(); flfo.frequency.value = 0.043;
      const flfoGain = ctx.createGain(); flfoGain.gain.value = 70;
      flfo.connect(flfoGain); flfoGain.connect(windFilter.frequency);
      wind.connect(windFilter); windFilter.connect(windGain); windGain.connect(this.master);
      wind.start(); lfo.start(); flfo.start();

      // Low distant drone (detuned sines, very quiet).
      const droneGain = ctx.createGain(); droneGain.gain.value = 0.026;
      const droneFilter = ctx.createBiquadFilter();
      droneFilter.type = 'lowpass'; droneFilter.frequency.value = 180;
      [49, 73.4, 98.2].forEach((f, i) => {
        const o = ctx.createOscillator();
        o.type = i === 0 ? 'sine' : 'triangle';
        o.frequency.value = f;
        const g = ctx.createGain(); g.gain.value = i === 0 ? 0.55 : 0.22;
        o.connect(g); g.connect(droneFilter); o.start();
      });
      droneFilter.connect(droneGain); droneGain.connect(this.master);

      this.ambience = { nextEvent: 1600 + Math.random() * 3000 };
      this.ambienceTimer = setInterval(() => this.ambienceEvent(), 3200);
    } catch { /* ambience is optional */ }
  }

  ambienceEvent() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const r = Math.random();
    if (r < 0.17) this.distantBell();
    else if (r < 0.38) this.crow();
    else if (r < 0.56) this.creak();
    else if (r < 0.72) this.distantGroan();
    else if (r < 0.86) this.gust();
  }

  distantBell() {
    // lonely off-screen church bell: a few inharmonic decaying partials
    const base = 392 + Math.floor(Math.random() * 3) * 16;
    this.tone('sine', base, base, 2.6, 0.032);
    this.tone('sine', base * 2.01, base * 2.01, 1.5, 0.018, 0.01);
    this.tone('triangle', base * 2.72, base * 2.72, 0.9, 0.01, 0.02);
  }

  crow() {
    const n = Math.random() < 0.4 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const f = 760 + Math.random() * 220;
      this.tone('sawtooth', f, f * 0.62, 0.16, 0.018, i * 0.24);
      this.noise(0.1, 0.012, 'bandpass', 1500, 1100, 2.2, i * 0.24);
    }
  }

  creak() {
    const f = 120 + Math.random() * 60;
    this.tone('sawtooth', f, f * 0.58, 0.7 + Math.random() * 0.5, 0.022);
    this.noise(0.5, 0.022, 'bandpass', 520, 200, 3.4);
  }

  distantGroan() {
    this.tone('sawtooth', 72 + Math.random() * 26, 44 + Math.random() * 16, 0.9 + Math.random() * 0.5, 0.03);
  }

  gust() {
    this.noise(1.2 + Math.random() * 0.8, 0.06, 'bandpass', 180, 520, 0.8);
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

  footstep(alt, surface = 'stone') {
    if (surface === 'wood') {
      this.tone('sine', alt ? 135 : 118, 62, 0.07, 0.12);
      this.noise(0.07, 0.09, 'lowpass', 420, 190, 0.8);
    } else if (surface === 'grass') {
      this.noise(0.1, 0.055, 'lowpass', 300, 130, 0.6);
    } else {
      this.noise(0.055, 0.07, 'bandpass', alt ? 1050 : 860, alt ? 620 : 480, 1.3);
      this.noise(0.04, 0.04, 'lowpass', 280, 150, 0.7);
    }
  }

  waveHorn() {
    [98, 147, 196].forEach((f, i) => this.tone('sawtooth', f, f * 0.99, 0.9, 0.1 + i * 0.02, i * 0.04));
  }

  hordeSwell() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // Ominous low dissonant brass/virus drone + layered distant chorus growl
    [55, 61.7, 82.4, 110].forEach((f, i) => {
      const osc = this.ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f * 0.94, t + i * 0.06);
      osc.frequency.linearRampToValueAtTime(f * 1.03, t + 0.75 + i * 0.06);
      osc.frequency.linearRampToValueAtTime(f * 0.86, t + 1.85);
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.setValueAtTime(220, t);
      filt.frequency.linearRampToValueAtTime(520, t + 0.65);
      filt.frequency.linearRampToValueAtTime(180, t + 1.85);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + i * 0.06);
      g.gain.linearRampToValueAtTime(0.08 + i * 0.012, t + 0.48 + i * 0.06);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.9);
      osc.connect(filt); filt.connect(g); g.connect(this.master);
      osc.start(t + i * 0.06); osc.stop(t + 1.95);
    });
    this.noise(1.15, 0.14, 'bandpass', 380, 190, 2.2, 0.15);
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

  moundRise(progress = 0.5, dist = 10) {
    if (!this.ctx) return;
    const atten = Math.max(0.08, Math.min(1, 1 - dist / 42));
    const base = 44 + progress * 24;
    // Heavy sub-thud of bodies bracing + rough stone/flesh scrape + rising dread groan
    this.tone('sine', base * 1.4, base * 0.72, 0.45, 0.24 * atten);
    this.tone('sawtooth', base * 1.5, base * 1.12, 0.85, 0.09 * atten, 0.04);
    this.noise(0.42, 0.14 * atten, 'bandpass', 320 + progress * 220, 150, 1.8, 0.02);
  }

  pickup() {
    this.tone('sine', 659, 659, 0.09, 0.14);
    this.tone('sine', 880, 880, 0.14, 0.14, 0.07);
  }
}
