import type { EngineLayout, EngineSpec } from '../vehicle/specs';

/**
 * Syntezator silnika spalinowego, próbka po próbce (bez Web Audio: działa w AudioWorklecie i w testach).
 *
 * Model: wał korbowy obraca się z obrotami silnika; w cyklu pracy (720°) każdy cylinder zapala raz,
 * w kącie zależnym od układu i kolejności zapłonu. Każdy zapłon to impuls spalin (krótki szum
 * z obwiednią), który pobudza rezonatory kolektora wydechowego. Brzmienie wynika z odstępów zapłonów:
 * rzędowa czwórka i szóstka mają równe odstępy, widlasta ósemka z wałem krzyżowym zapala na przemian
 * bankami nierówno (L-P-L-L-P-L-P-P), a każdy bank ma własny kolektor, więc słychać „bulgot”.
 * Dwójka 90° ma odstępy 270° i 450°: charakterystyczne „pa-tam”.
 *
 * Diesel dokłada stukot spalania (ostre kliknięcie przy każdym zapłonie), turbo: gwizd turbiny
 * rosnący z doładowaniem, szum sprężarki i syk upustu po zdjęciu gazu.
 */

/** Konfiguracja głosu silnika (wysyłana do workletu przy zmianie pojazdu). */
export interface EngineVoice {
  /** Kąty zapłonu w cyklu 0…1 (ułamek 720°) i kolektor (bank), do którego trafia impuls. */
  fires: readonly (readonly [angle: number, bank: number])[];
  /** Rezonanse kolektora każdego banku: niski (rura) i wysoki (chrapliwość), Hz. */
  banks: readonly (readonly [low: number, high: number])[];
  /** Opóźnienie impulsów kolejnych banków (s): różne długości rur. */
  bankDelay: number;
  diesel: boolean;
  turbo: boolean;
  /** Obroty biegu jałowego i ogranicznika (do normalizacji). */
  idleRpm: number;
  redlineRpm: number;
  /** Głośność względna (większy silnik: głośniej). */
  loudness: number;
}

/** Bieżący stan silnika (co klatkę). */
export interface EngineState {
  rpm: number;
  /** Przepustnica 0…1 (po regulatorze biegu jałowego). */
  throttle: number;
  /** Doładowanie 0…1. */
  boost: number;
  /** Silnik na ograniczniku obrotów. */
  limiter: boolean;
}

/** Kolejność zapłonu jako kąty (stopnie w cyklu 720°) i banki. */
const FIRING: Record<EngineLayout, readonly (readonly [number, number])[]> = {
  // 1-3-4-2, wspólny kolektor 4-1.
  R4: [
    [0, 0],
    [180, 0],
    [360, 0],
    [540, 0],
  ],
  // 1-5-3-6-2-4, dwa kolektory 3-1 (cylindry 1–3 i 4–6).
  R6: [
    [0, 0],
    [120, 1],
    [240, 0],
    [360, 1],
    [480, 0],
    [600, 1],
  ],
  // 1-5-4-2-6-3-7-8 (cylindry 1–4 bank prawy, 5–8 lewy), wał krzyżowy: zapłon co 90°.
  V8: [
    [0, 0],
    [90, 1],
    [180, 0],
    [270, 0],
    [360, 1],
    [450, 0],
    [540, 1],
    [630, 1],
  ],
  // Widlasta 90°: drugi cylinder 270° po pierwszym, potem przerwa 450°.
  V2: [
    [0, 0],
    [270, 0],
  ],
};

/** Rezonanse kolektora dla układu (Hz) przy silniku „średniej” wielkości. */
const RESONANCE: Record<EngineLayout, readonly (readonly [number, number])[]> = {
  R4: [[190, 640]],
  R6: [
    [150, 720],
    [158, 760],
  ],
  V8: [
    [150, 480],
    [166, 540],
  ],
  V2: [[115, 420]],
};

/** Głos silnika ze specyfikacji: układ cylindrów, rodzaj paliwa, turbo i wielkość. */
export function engineVoice(e: EngineSpec): EngineVoice {
  const diesel = e.kind === 'diesel' || e.kind === 'turboDiesel';
  // Większy silnik (więcej momentu) brzmi niżej: rezonanse skalowane czwartym pierwiastkiem.
  const scale = Math.min(1.3, Math.max(0.7, Math.pow(320 / e.peakTorque, 0.2)));
  return {
    fires: FIRING[e.layout].map(([deg, bank]) => [deg / 720, bank] as const),
    banks: RESONANCE[e.layout].map(([lo, hi]) => [lo * scale, hi * scale] as const),
    bankDelay: e.layout === 'V8' ? 0.0005 : 0.0003,
    diesel,
    turbo: e.turbo !== undefined,
    idleRpm: e.idleRpm,
    redlineRpm: e.redlineRpm,
    loudness: e.layout === 'V8' ? 0.9 : diesel ? 1.3 : e.layout === 'V2' ? 1.05 : 0.9,
  };
}

/** Rezonator dwubiegunowy (filtr pasmowy) pobudzany impulsami. */
class Resonator {
  private a1 = 0;
  private a2 = 0;
  private b0 = 0;
  private y1 = 0;
  private y2 = 0;

  set(freq: number, bandwidth: number, sampleRate: number): void {
    const r = Math.exp((-Math.PI * bandwidth) / sampleRate);
    this.a1 = -2 * r * Math.cos((2 * Math.PI * freq) / sampleRate);
    this.a2 = r * r;
    this.b0 = 1 - r;
  }

  step(x: number): number {
    const y = this.b0 * x - this.a1 * this.y1 - this.a2 * this.y2;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** Filtr jednobiegunowy (dolnoprzepustowy; górnoprzepustowy jako x − dolny). */
class OnePole {
  private y = 0;
  private a = 0;

  set(cutoff: number, sampleRate: number): void {
    this.a = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  }

  step(x: number): number {
    this.y += this.a * (x - this.y);
    return this.y;
  }
}

/** Kolektor jednego banku: obwiednia impulsów, rezonatory i opóźnione wyzwalanie. */
class Bank {
  env = 0;
  readonly low = new Resonator();
  readonly high = new Resonator();
  readonly body = new OnePole();
  /** Impuls czekający na opóźnienie rury: próbki do wyzwolenia i siła. */
  wait = -1;
  pending = 0;
}

export class EngineSynth {
  private voice: EngineVoice | null = null;
  private banks: Bank[] = [];
  /** Położenie w cyklu pracy 0…1. */
  private phase = 0;
  private rpm = 0;
  private throttle = 0;
  private boost = 0;
  private limiter = false;
  private target: EngineState = { rpm: 0, throttle: 0, boost: 0, limiter: false };
  /** Stukot diesla, gwizd turbiny i syk upustu. */
  private knock = 0;
  private turbinePhase = 0;
  private blowoff = 0;
  private flutterPhase = 0;
  private lastThrottle = 0;
  private readonly knockHp = new OnePole();
  private readonly whoosh = new Resonator();
  private readonly hiss = new Resonator();
  private readonly intake = new Resonator();
  private readonly muffler = new OnePole();
  private seed = 0x2545f491;

  constructor(private readonly sampleRate: number) {
    this.knockHp.set(1800, sampleRate);
    this.whoosh.set(3800, 1800, sampleRate);
    this.hiss.set(2600, 2400, sampleRate);
  }

  configure(voice: EngineVoice): void {
    this.voice = voice;
    this.banks = voice.banks.map(([lo, hi]) => {
      const b = new Bank();
      b.low.set(lo, lo * 0.7, this.sampleRate);
      b.high.set(hi, hi * 0.5, this.sampleRate);
      b.body.set(160, this.sampleRate);
      return b;
    });
    this.intake.set(420, 300, this.sampleRate);
  }

  setState(s: EngineState): void {
    this.target = s;
  }

  /** Szum biały −1…1 (xorshift: dźwięk nie musi być deterministyczny, ale tak jest prościej testować). */
  private noise(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return (this.seed / 0xffffffff) * 2 - 1;
  }

  /** Wypełnia bufor próbkami (mono). */
  render(out: Float32Array): void {
    const v = this.voice;
    if (!v) {
      out.fill(0);
      return;
    }
    const sr = this.sampleRate;
    // Wygładzanie parametrów: kilka ms dla obrotów, dłużej dla gazu (bez trzasków przy skokach).
    const kr = 1 - Math.exp(-1 / (0.03 * sr));
    const kt = 1 - Math.exp(-1 / (0.05 * sr));
    const t = this.target;
    this.limiter = t.limiter;
    // Zdjęcie gazu przy wysokim doładowaniu: syk upustu.
    if (v.turbo && this.lastThrottle > 0.6 && t.throttle < 0.2 && this.boost > 0.4) this.blowoff = this.boost;
    this.lastThrottle = t.throttle;
    const span = Math.max(1, v.redlineRpm - v.idleRpm);
    this.muffler.set(2600 + 4500 * this.throttle + 3000 * Math.min(1, this.rpm / v.redlineRpm), sr);
    const blowDecay = Math.exp(-1 / (0.45 * sr));
    const knockDecay = Math.exp(-1 / (0.00045 * sr));
    const envDecay = Math.exp(-1 / ((v.diesel ? 0.0011 : 0.0016) * sr));

    for (let i = 0; i < out.length; i++) {
      this.rpm += (t.rpm - this.rpm) * kr;
      this.throttle += (t.throttle - this.throttle) * kt;
      this.boost += (t.boost - this.boost) * kt;
      const load = this.throttle;
      const rpmNorm = Math.max(0, Math.min(1, (this.rpm - v.idleRpm) / span));

      // Wał: cykl pracy (2 obroty) na sekundę = rpm / 120.
      const prev = this.phase;
      this.phase += this.rpm / 120 / sr;
      const wrapped = this.phase >= 1;
      if (wrapped) this.phase -= 1;
      for (const [angle, bank] of v.fires) {
        const crossed = wrapped ? angle > prev || angle <= this.phase : angle > prev && angle <= this.phase;
        if (!crossed) continue;
        // Odcięcie paliwa na ograniczniku: część zapłonów wypada.
        if (this.limiter && this.noise() > -0.2) continue;
        // Siła impulsu: zależna od obciążenia, z rozrzutem między spalaniami (nierówna praca na jałowym).
        const spread = 1 + this.noise() * (0.08 + 0.12 * (1 - rpmNorm));
        const strength = (0.28 + 0.72 * load) * spread;
        const b = this.banks[bank] ?? this.banks[0]!;
        const delay = Math.round(bank * v.bankDelay * sr);
        if (delay <= 0 || b.wait >= 0) b.env += strength;
        else {
          b.wait = delay;
          b.pending = strength;
        }
        if (v.diesel) this.knock += (0.5 + 0.5 * load) * (1 - 0.5 * rpmNorm);
      }

      let sum = 0;
      for (const b of this.banks) {
        if (b.wait >= 0 && b.wait-- === 0) b.env += b.pending;
        const exc = b.env * (0.55 + 0.45 * this.noise());
        b.env *= envDecay;
        sum += b.low.step(exc) * 1.5 + b.high.step(exc) * 1.0 + b.body.step(exc) * 0.5;
      }
      // Ssanie: szum w paśmie dolotu, głośniejszy przy otwartej przepustnicy i wysokich obrotach.
      sum += this.intake.step(this.noise()) * 0.25 * load * (0.3 + rpmNorm);
      let s = this.muffler.step(sum);

      if (v.diesel) {
        const n = this.noise() * this.knock;
        this.knock *= knockDecay;
        s += (n - this.knockHp.step(n)) * 0.35;
      }
      if (v.turbo) {
        const shaft = 1800 + 9500 * this.boost;
        this.turbinePhase += shaft / sr;
        if (this.turbinePhase >= 1) this.turbinePhase -= 1;
        s += Math.sin(2 * Math.PI * this.turbinePhase) * 0.035 * this.boost * this.boost;
        s += this.whoosh.step(this.noise()) * 0.5 * this.boost * (0.2 + 0.8 * load);
        if (this.blowoff > 0.001) {
          // Diesel nie ma zaworu upustowego: sprężarka „trzepocze” (flutter); benzyna syczy.
          this.flutterPhase += 22 / sr;
          if (this.flutterPhase >= 1) this.flutterPhase -= 1;
          const flutter = v.diesel ? 0.5 + 0.5 * Math.sin(2 * Math.PI * this.flutterPhase) : 1;
          s += this.hiss.step(this.noise()) * 1.4 * this.blowoff * flutter;
          this.blowoff *= blowDecay;
        }
      }
      // Miękkie nasycenie: głośne impulsy nie przesterowują się ostro (wzmocnienie dobrane na RMS ok. 0,2).
      const x = s * 0.15 * v.loudness;
      out[i] = x / (1 + Math.abs(x));
    }
  }
}
