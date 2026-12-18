import type { EngineType, SurfaceType } from './types';

function makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 256;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    // Asymmetric soft-clip tube/exhaust saturation
    curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
  }
  return curve;
}

interface EngineVoiceProfile {
  cylinders: number;
  h1: number; // sub / crank
  h2: number; // firing fundamental
  h3: number; // harmonic howl
  h4: number; // high scream
  filterBase: number;
  filterTop: number;
  filterQ: number;
  hasTurbo: boolean;
}

const PROFILES: Record<EngineType, EngineVoiceProfile> = {
  v8: {
    cylinders: 8,
    h1: 0.5,
    h2: 1.0,
    h3: 1.5,
    h4: 2.0,
    filterBase: 240,
    filterTop: 2650,
    filterQ: 2.6,
    hasTurbo: false,
  },
  v10: {
    cylinders: 10,
    h1: 0.5,
    h2: 1.0,
    h3: 1.5,
    h4: 2.5,
    filterBase: 260,
    filterTop: 2900,
    filterQ: 2.8,
    hasTurbo: false,
  },
  v6tt: {
    cylinders: 6,
    h1: 0.5,
    h2: 1.0,
    h3: 2.0,
    h4: 3.0,
    filterBase: 200,
    filterTop: 1950,
    filterQ: 2.1,
    hasTurbo: true,
  },
  flat6: {
    cylinders: 6,
    h1: 0.5,
    h2: 1.0,
    h3: 1.5,
    h4: 2.0,
    filterBase: 250,
    filterTop: 3200,
    filterQ: 3.4,
    hasTurbo: false,
  },
  v12: {
    cylinders: 12,
    h1: 0.5,
    h2: 1.0,
    h3: 2.0,
    h4: 3.0,
    filterBase: 300,
    filterTop: 3800,
    filterQ: 3.2,
    hasTurbo: false,
  },
};

export class RacingAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private osc3: OscillatorNode | null = null;
  private osc4: OscillatorNode | null = null;
  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  private gearOsc: OscillatorNode | null = null;
  private gearGain: GainNode | null = null;

  private squealFilter: BiquadFilterNode | null = null;
  private squealGain: GainNode | null = null;
  private dirtFilter: BiquadFilterNode | null = null;
  private dirtGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private kerbOsc: OscillatorNode | null = null;
  private kerbGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private profile: EngineVoiceProfile = PROFILES.v10;
  private volume = 0.72;
  private muted = false;
  private active = false;
  private oppVoices: Array<{
    osc1: OscillatorNode;
    osc2: OscillatorNode;
    filter: BiquadFilterNode;
    gain: GainNode;
    pan: StereoPannerNode;
  }> = [];
  private turboSpool = 0;
  private prevThrottle = 0;
  private lastImpactTime = -1;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Create 2-second reusable white noise buffer
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;

    const master = ctx.createGain();
    master.gain.value = 0;
    // Gentle limiter compressor so high-RPM + skid + impact never clips harshly
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.12;
    master.connect(comp);
    comp.connect(ctx.destination);
    this.masterGain = master;

    // --- Engine harmonic bank ---
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDistortionCurve(28);
    shaper.oversample = '2x';

    const engFilter = ctx.createBiquadFilter();
    engFilter.type = 'lowpass';
    engFilter.frequency.value = 400;
    engFilter.Q.value = 2.6;

    const engGain = ctx.createGain();
    engGain.gain.value = 0.0;

    const mkOsc = (type: OscillatorType, gainVal: number): OscillatorNode => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      g.gain.value = gainVal;
      o.connect(g);
      g.connect(shaper);
      o.start();
      return o;
    };

    this.osc1 = mkOsc('triangle', 0.42);
    this.osc2 = mkOsc('sawtooth', 0.34);
    this.osc3 = mkOsc('sawtooth', 0.2);
    this.osc4 = mkOsc('triangle', 0.14);

    shaper.connect(engFilter);
    engFilter.connect(engGain);
    engGain.connect(master);
    this.engineFilter = engFilter;
    this.engineGain = engGain;

    // --- Turbo spool whistle (V6-TT) ---
    const tOsc = ctx.createOscillator();
    tOsc.type = 'sine';
    const tGain = ctx.createGain();
    tGain.gain.value = 0;
    tOsc.connect(tGain);
    tGain.connect(master);
    tOsc.start();
    this.turboOsc = tOsc;
    this.turboGain = tGain;

    // --- Subtle GT3 straight-cut transmission whine ---
    const gOsc = ctx.createOscillator();
    gOsc.type = 'triangle';
    const gGain = ctx.createGain();
    gGain.gain.value = 0;
    const gFilt = ctx.createBiquadFilter();
    gFilt.type = 'bandpass';
    gFilt.frequency.value = 1400;
    gFilt.Q.value = 3;
    gOsc.connect(gFilt);
    gFilt.connect(gGain);
    gGain.connect(master);
    gOsc.start();
    this.gearOsc = gOsc;
    this.gearGain = gGain;

    // Helper for looped filtered noise sources
    const mkNoise = (type: BiquadFilterType, freq: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f);
      f.connect(g);
      g.connect(master);
      src.start();
      return { f, g };
    };

    // Tire squeal, off-track gravel/grass rumble, high-speed wind rush
    const sq = mkNoise('bandpass', 1050, 9.5);
    this.squealFilter = sq.f;
    this.squealGain = sq.g;

    const dt = mkNoise('lowpass', 240, 1.4);
    this.dirtFilter = dt.f;
    this.dirtGain = dt.g;

    const wn = mkNoise('bandpass', 380, 0.7);
    this.windFilter = wn.f;
    this.windGain = wn.g;

    // Kerb rumble low thump oscillator
    const kOsc = ctx.createOscillator();
    kOsc.type = 'square';
    const kFilt = ctx.createBiquadFilter();
    kFilt.type = 'lowpass';
    kFilt.frequency.value = 120;
    const kGain = ctx.createGain();
    kGain.gain.value = 0;
    kOsc.connect(kFilt);
    kFilt.connect(kGain);
    kGain.connect(master);
    kOsc.start();
    this.kerbOsc = kOsc;
    this.kerbGain = kGain;

    this.active = true;
  }

  public setEngineType(type: EngineType): void {
    this.profile = PROFILES[type];
  }

  public setVolume(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
  }

  public update(params: {
    playing: boolean; // true during countdown/racing; false in menu/paused
    rpm: number;
    maxRpm: number;
    throttle: number;
    speedMs: number;
    slip: number;
    surface: SurfaceType;
    kerbRumble: number;
    dt: number;
    cockpit: boolean;
  }): void {
    if (!this.active || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const targetMaster = this.muted || !params.playing ? 0 : this.volume * 0.42;
    this.masterGain.gain.setTargetAtTime(targetMaster, now, 0.04);

    if (!params.playing || this.muted) return;

    const p = this.profile;
    // Firing frequency of a 4-stroke engine: (RPM / 60) * (cylinders / 2)
    const baseFreq = Math.max(24, (params.rpm / 60) * (p.cylinders / 2) * 0.48);
    const rpmNorm = Math.min(1.05, Math.max(0, params.rpm / params.maxRpm));
    const thr = params.throttle;

    this.osc1!.frequency.setTargetAtTime(baseFreq * p.h1, now, 0.02);
    this.osc2!.frequency.setTargetAtTime(baseFreq * p.h2, now, 0.02);
    this.osc3!.frequency.setTargetAtTime(baseFreq * p.h3, now, 0.02);
    this.osc4!.frequency.setTargetAtTime(baseFreq * p.h4, now, 0.02);

    const cutFreq =
      p.filterBase + (p.filterTop - p.filterBase) * (rpmNorm * 0.65 + thr * 0.45);
    this.engineFilter!.frequency.setTargetAtTime(
      params.cockpit ? cutFreq * 0.78 : cutFreq,
      now,
      0.03
    );
    this.engineFilter!.Q.setTargetAtTime(p.filterQ + thr * 1.1, now, 0.04);
    const engVol = 0.22 + rpmNorm * 0.24 + thr * 0.18;
    this.engineGain!.gain.setTargetAtTime(engVol, now, 0.025);

    // Turbo spool + subtle blow-off flutter on lift-off
    if (p.hasTurbo) {
      const targetSpool = Math.min(1, thr * rpmNorm * 1.35);
      this.turboSpool += (targetSpool - this.turboSpool) * Math.min(1, params.dt * 4.5);
      this.turboOsc!.frequency.setTargetAtTime(950 + this.turboSpool * 2600, now, 0.03);
      this.turboGain!.gain.setTargetAtTime(this.turboSpool * 0.045, now, 0.04);
      if (this.prevThrottle > 0.65 && thr < 0.15 && this.turboSpool > 0.48) {
        this.playTurboFlutter();
      }
    } else {
      this.turboGain!.gain.setTargetAtTime(0, now, 0.04);
    }
    this.prevThrottle = thr;

    // Straight-cut GT3 gearbox whine
    const spdNorm = Math.min(1, params.speedMs / 95);
    this.gearOsc!.frequency.setTargetAtTime(380 + spdNorm * 1850, now, 0.04);
    this.gearGain!.gain.setTargetAtTime(
      spdNorm * (0.015 + thr * 0.016) * (params.cockpit ? 1.45 : 0.85),
      now,
      0.04
    );

    // Tire squeal on asphalt/kerb vs loose dirt rumble on gravel/grass
    const offRoad = params.surface === 'grass' || params.surface === 'gravel';
    if (!offRoad && params.speedMs > 5) {
      const sqAmt = Math.min(1, Math.max(0, (params.slip - 0.14) / 0.48));
      this.squealGain!.gain.setTargetAtTime(sqAmt * 0.17, now, 0.035);
      this.squealFilter!.frequency.setTargetAtTime(860 + sqAmt * 460 + spdNorm * 180, now, 0.04);
      this.dirtGain!.gain.setTargetAtTime(0, now, 0.05);
    } else if (offRoad && params.speedMs > 2) {
      this.squealGain!.gain.setTargetAtTime(0, now, 0.05);
      const dAmt = Math.min(1, params.speedMs / 28) * (params.surface === 'gravel' ? 0.34 : 0.18);
      this.dirtGain!.gain.setTargetAtTime(dAmt, now, 0.04);
      this.dirtFilter!.frequency.setTargetAtTime(
        params.surface === 'gravel' ? 420 + spdNorm * 320 : 190 + spdNorm * 120,
        now,
        0.04
      );
    } else {
      this.squealGain!.gain.setTargetAtTime(0, now, 0.05);
      this.dirtGain!.gain.setTargetAtTime(0, now, 0.05);
    }

    // Wind rush
    const windAmt = Math.pow(spdNorm, 1.8) * (params.cockpit ? 0.09 : 0.18);
    this.windGain!.gain.setTargetAtTime(windAmt, now, 0.06);
    this.windFilter!.frequency.setTargetAtTime(260 + spdNorm * 680, now, 0.06);

    // Kerb rumble
    this.kerbOsc!.frequency.setTargetAtTime(26 + spdNorm * 42, now, 0.02);
    this.kerbGain!.gain.setTargetAtTime(params.kerbRumble * 0.19, now, 0.025);
  }

  public playShift(backfire: boolean): void {
    if (!this.active || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Crisp mechanical sequential shift thump
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(145, now);
    o.frequency.exponentialRampToValueAtTime(48, now + 0.07);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    o.connect(g);
    g.connect(this.masterGain);
    o.start(now);
    o.stop(now + 0.085);

    if (backfire && this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(340 + Math.random() * 180, now + 0.02);
      f.Q.value = 1.6;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, now + 0.015);
      ng.gain.linearRampToValueAtTime(0.32, now + 0.028);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      src.connect(f);
      f.connect(ng);
      ng.connect(this.masterGain);
      src.start(now + 0.015, Math.random() * 1.2, 0.16);
    }
  }

  private playTurboFlutter(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 2600;
    f.Q.value = 6;
    const g = this.ctx.createGain();
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.065;
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.08 * (1 - i * 0.25), t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    }
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random(), 0.24);
  }

  public playImpact(intensity: number): void {
    if (!this.active || !this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    // Prevent wall scrapes or multi-substep pileups from stacking dozens of Web Audio graphs
    if (now - this.lastImpactTime < 0.08) return;
    this.lastImpactTime = now;
    const vol = Math.min(1, Math.max(0.08, intensity));
    // Sub chassis thud
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, now);
    o.frequency.exponentialRampToValueAtTime(32, now + 0.16);
    g.gain.setValueAtTime(0.55 * vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    o.connect(g);
    g.connect(this.masterGain);
    o.start(now);
    o.stop(now + 0.22);

    // Metallic crunch burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 620 + vol * 520;
    f.Q.value = 1.2;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.38 * vol, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.masterGain);
    src.start(now, Math.random(), 0.25);
  }

  public playBeep(freq: number, duration: number, vol = 0.28): void {
    if (!this.ctx || this.muted) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const now = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol * this.volume * 0.5, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    o.connect(g);
    g.connect(this.ctx.destination);
    o.start(now);
    o.stop(now + duration + 0.02);
  }

  private ensureOpponentVoices(): void {
    if (!this.ctx || !this.masterGain || this.oppVoices.length > 0) return;
    for (let i = 0; i < 3; i++) {
      const ctx = this.ctx;
      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      const mix = ctx.createGain();
      mix.gain.value = 0.5;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 700;
      filter.Q.value = 1.6;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      pan.pan.value = 0;
      osc1.connect(mix);
      osc2.connect(mix);
      mix.connect(filter);
      filter.connect(gain);
      gain.connect(pan);
      pan.connect(this.masterGain);
      osc1.start();
      osc2.start();
      this.oppVoices.push({ osc1, osc2, filter, gain, pan });
    }
  }

  /**
   * Rival engine audio: up to 3 nearest opponents, panned by bearing, attenuated by
   * distance, with doppler-shifted firing frequency as they close or escape.
   */
  public updateOpponents(
    rivals: Array<{ pan: number; dist: number; freq: number; rpmFrac: number }>
  ): void {
    if (!this.active || !this.ctx || this.muted) return;
    this.ensureOpponentVoices();
    const now = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const v = this.oppVoices[i];
      if (!v) continue;
      const r = rivals[i];
      if (!r) {
        v.gain.gain.setTargetAtTime(0, now, 0.08);
        continue;
      }
      const prox = Math.pow(Math.max(0, 1 - r.dist / 65), 1.5);
      const targetGain = prox * 0.11 * this.volume;
      v.gain.gain.setTargetAtTime(targetGain, now, 0.06);
      v.pan.pan.setTargetAtTime(r.pan, now, 0.05);
      const f = Math.max(30, r.freq);
      v.osc1.frequency.setTargetAtTime(f, now, 0.04);
      v.osc2.frequency.setTargetAtTime(f * 0.5, now, 0.04);
      v.filter.frequency.setTargetAtTime(300 + r.rpmFrac * 1500 + prox * 400, now, 0.06);
    }
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.oppVoices = [];
    this.active = false;
  }
}
