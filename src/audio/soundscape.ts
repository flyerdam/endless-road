import type { SurfaceKind, VehicleSpec } from '../vehicle/specs';

/** Stan jazdy, z którego powstaje dźwięk. */
export interface SoundState {
  spec: VehicleSpec;
  speed: number;
  throttle: number;
  surface: SurfaceKind;
  /** 0 w dzień, 1 nocą. */
  night: number;
  /** Poślizg kół 0–1 (pisk opon na asfalcie). */
  skid?: number;
}

/** Brzmienie silnika: częstotliwość na biegu jałowym i przy maksymalnych obrotach (Hz). */
const ENGINE: Record<string, { idle: number; top: number; gear: number; wave: OscillatorType }> = {
  auto: { idle: 32, top: 110, gear: 28, wave: 'sawtooth' },
  motocykl: { idle: 48, top: 190, gear: 32, wave: 'square' },
  tir: { idle: 22, top: 62, gear: 16, wave: 'sawtooth' },
  terenówka: { idle: 26, top: 92, gear: 24, wave: 'sawtooth' },
};

/**
 * Dźwięk syntezowany w Web Audio (bez plików): silnik zależny od obrotów
 * (z prostymi biegami), szum opon zależny od nawierzchni, wiatr rosnący
 * z prędkością i tło: ptaki za dnia, świerszcze nocą. Kontekst audio
 * powstaje dopiero po pierwszej interakcji (wymóg przeglądarek).
 */
export class Soundscape {
  muted = false;
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineA!: OscillatorNode;
  private engineB!: OscillatorNode;
  private engineFilter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private rollFilter!: BiquadFilterNode;
  private squealGain!: GainNode;
  private squealFilter!: BiquadFilterNode;
  private rollGain!: GainNode;
  private windGain!: GainNode;
  private cricketGain!: GainNode;
  private nextChirp = 0;
  private state: SoundState | null = null;

  /** Wywołać z obsługi zdarzenia użytkownika (klawisz, klik). */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.6;
    this.master.connect(ctx.destination);

    // Silnik: dwa lekko rozstrojone oscylatory przez filtr dolnoprzepustowy.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.Q.value = 2;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.engineA = ctx.createOscillator();
    this.engineB = ctx.createOscillator();
    this.engineB.detune.value = 9;
    this.engineA.connect(this.engineFilter);
    this.engineB.connect(this.engineFilter);
    this.engineA.start();
    this.engineB.start();

    const noise = this.noiseBuffer(ctx);
    // Opony: szum pasmowy (asfalt) albo niski i głośniejszy (trawa).
    const roll = ctx.createBufferSource();
    roll.buffer = noise;
    roll.loop = true;
    this.rollFilter = ctx.createBiquadFilter();
    this.rollFilter.type = 'bandpass';
    this.rollGain = ctx.createGain();
    this.rollGain.gain.value = 0;
    roll.connect(this.rollFilter).connect(this.rollGain).connect(this.master);
    roll.start();

    // Pisk opon: wąskie pasmo szumu, słychać je tylko w poślizgu na asfalcie.
    const squeal = ctx.createBufferSource();
    squeal.buffer = noise;
    squeal.loop = true;
    squeal.playbackRate.value = 1.3;
    this.squealFilter = ctx.createBiquadFilter();
    this.squealFilter.type = 'bandpass';
    this.squealFilter.frequency.value = 1700;
    this.squealFilter.Q.value = 14;
    this.squealGain = ctx.createGain();
    this.squealGain.gain.value = 0;
    squeal.connect(this.squealFilter).connect(this.squealGain).connect(this.master);
    squeal.start();

    // Wiatr: niski szum, głośność rośnie z kwadratem prędkości.
    const wind = ctx.createBufferSource();
    wind.buffer = noise;
    wind.loop = true;
    wind.playbackRate.value = 0.7;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(windFilter).connect(this.windGain).connect(this.master);
    wind.start();

    // Świerszcze: wysoki ton pulsujący kilkanaście razy na sekundę.
    const cricket = ctx.createOscillator();
    cricket.frequency.value = 4400;
    const pulse = ctx.createOscillator();
    pulse.frequency.value = 14;
    const pulseDepth = ctx.createGain();
    pulseDepth.gain.value = 0.5;
    const cricketAm = ctx.createGain();
    cricketAm.gain.value = 0.5;
    pulse.connect(pulseDepth).connect(cricketAm.gain);
    this.cricketGain = ctx.createGain();
    this.cricketGain.gain.value = 0;
    cricket.connect(cricketAm).connect(this.cricketGain).connect(this.master);
    cricket.start();
    pulse.start();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.6, this.ctx.currentTime, 0.1);
  }

  update(state: SoundState): void {
    this.state = state;
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const tone = ENGINE[state.spec.name] ?? ENGINE.auto!;
    const v = Math.abs(state.speed);

    // Proste biegi: obroty rosną w obrębie biegu i spadają po zmianie.
    const gearSpan = tone.gear / 3.6;
    const gear = Math.floor(v / gearSpan);
    const inGear = (v - gear * gearSpan) / gearSpan;
    const rpm = v < 0.5 ? 0 : Math.min(1, 0.25 + inGear * 0.6 + Math.min(gear, 6) * 0.03);
    const freq = tone.idle + (tone.top - tone.idle) * rpm;
    this.engineA.type = tone.wave;
    this.engineB.type = tone.wave;
    this.engineA.frequency.setTargetAtTime(freq, t, 0.06);
    this.engineB.frequency.setTargetAtTime(freq * 0.5, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(220 + 900 * state.throttle + 500 * rpm, t, 0.08);
    this.engineGain.gain.setTargetAtTime(0.05 + 0.07 * state.throttle + 0.04 * rpm, t, 0.1);

    const speedFactor = Math.min(1, v / 40);
    const grass = state.surface !== 'asphalt';
    this.rollFilter.frequency.setTargetAtTime(grass ? 260 : 900, t, 0.2);
    this.rollFilter.Q.value = grass ? 0.6 : 1.2;
    this.rollGain.gain.setTargetAtTime(speedFactor * (grass ? 0.35 : 0.12), t, 0.15);
    this.windGain.gain.setTargetAtTime(speedFactor * speedFactor * 0.25, t, 0.3);
    const skid = state.surface === 'asphalt' && v > 1 ? Math.max(0, (state.skid ?? 0) - 0.15) : 0;
    this.squealGain.gain.setTargetAtTime(skid * 0.9, t, 0.06);
    this.squealFilter.frequency.setTargetAtTime(1500 + 500 * Math.min(1, v / 25), t, 0.1);
    this.cricketGain.gain.setTargetAtTime(state.night > 0.5 ? 0.012 : 0, t, 1.5);

    // Ptaki za dnia: krótkie ćwierknięcia w losowych odstępach (losowość dźwięku, nie świata).
    if (state.night < 0.4 && t > this.nextChirp) {
      this.chirp(ctx);
      this.nextChirp = t + 1.5 + Math.random() * 5;
    }
  }

  private chirp(ctx: AudioContext) {
    const t = ctx.currentTime;
    const notes = 2 + Math.floor(Math.random() * 3);
    const base = 2600 + Math.random() * 1800;
    const vol = 0.02 * (1 - Math.min(1, Math.abs(this.state?.speed ?? 0) / 30) * 0.6);
    for (let i = 0; i < notes; i++) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const start = t + i * 0.13;
      osc.frequency.setValueAtTime(base, start);
      osc.frequency.exponentialRampToValueAtTime(base * (1.3 + Math.random() * 0.3), start + 0.08);
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(vol, start + 0.02);
      g.gain.linearRampToValueAtTime(0, start + 0.1);
      osc.connect(g).connect(this.master);
      osc.start(start);
      osc.stop(start + 0.12);
    }
  }

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }
}
