import { describe, expect, it } from 'vitest';
import { EngineSynth, engineVoice } from '../src/audio/engineSynth';
import { CAR, FASTBACK, MOTORCYCLE, OFFROAD, type VehicleSpec } from '../src/vehicle/specs';

const SR = 22050;

/** Amplituda składowej o częstotliwości f (transformata dla jednej częstotliwości). */
function magnitude(x: Float32Array, f: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < x.length; i++) {
    re += x[i]! * Math.cos((2 * Math.PI * f * i) / SR);
    im += x[i]! * Math.sin((2 * Math.PI * f * i) / SR);
  }
  return Math.hypot(re, im) / x.length;
}

/** Sekunda dźwięku przy stałych obrotach i pełnym gazie (po rozbiegu filtrów). */
function render(spec: VehicleSpec, rpm: number): Float32Array {
  const s = new EngineSynth(SR);
  s.configure(engineVoice(spec.engine));
  s.setState({ rpm, throttle: 1, boost: 1, limiter: false });
  s.render(new Float32Array(SR / 2));
  const x = new Float32Array(SR);
  s.render(x);
  return x;
}

/** Amplitudy rzędów (wielokrotności obrotów wału) przy 3000 obr/min. */
function orders(spec: VehicleSpec, list: number[]): number[] {
  const x = render(spec, 3000);
  return list.map((o) => magnitude(x, (3000 / 60) * o));
}

describe('dźwięk silnika (kolejność zapłonu)', () => {
  it('rzędowa czwórka i szóstka: dominuje rząd zapłonu (2. i 3.)', () => {
    const [h1, r4] = orders(CAR, [1, 2]);
    expect(r4!).toBeGreaterThan(10 * h1!);
    const [o2, r6] = orders(OFFROAD, [2, 3]);
    expect(r6!).toBeGreaterThan(10 * o2!);
  });

  it('V8 z wałem krzyżowym: rząd 4. plus słyszalne rzędy połówkowe (bulgot banków)', () => {
    const [half, firing] = orders(FASTBACK, [1.5, 4]);
    expect(firing!).toBeGreaterThan(half!);
    expect(half!).toBeGreaterThan(firing! * 0.1);
  });

  it('V2 90°: nierówne zapłony dają silne rzędy poniżej rzędu zapłonu', () => {
    const [half, firing] = orders(MOTORCYCLE, [0.5, 1]);
    expect(half!).toBeGreaterThan(firing! * 0.2);
  });

  it('wyjście mieści się w zakresie −1…1, a bez konfiguracji jest cisza', () => {
    const x = render(FASTBACK, 7000);
    expect(Math.max(...x.map(Math.abs))).toBeLessThan(1);
    const silent = new Float32Array(256);
    new EngineSynth(SR).render(silent);
    expect(silent.every((v) => v === 0)).toBe(true);
  });
});
