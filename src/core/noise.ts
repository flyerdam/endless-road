import { hash2, hash1 } from './hash';

/**
 * Deterministyczny szum simplex 2D (wariant Gustavsona) bez tablicy permutacji.
 *
 * Gradient w węźle siatki wybieramy hashem (seed, i, j), więc szum nie ma
 * okresu i działa dla dowolnie dużych współrzędnych. Używamy wyłącznie
 * +, -, *, Math.floor i stałych: te operacje IEEE 754 dają ten sam wynik
 * w każdym silniku JS (bez sin/cos/exp).
 */

// F2 = (sqrt(3) - 1) / 2, G2 = (3 - sqrt(3)) / 6, zapisane jako literały.
const F2 = 0.36602540378443865;
const G2 = 0.21132486540518713;

// 12 gradientów Gustavsona (rzuty krawędzi sześcianu na płaszczyznę).
const GRAD_X = [1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0];
const GRAD_Y = [1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1];

export type Noise2D = (x: number, y: number) => number;

function corner(seed: number, i: number, j: number, x: number, y: number): number {
  let t = 0.5 - x * x - y * y;
  if (t < 0) return 0;
  const g = hash2(seed, i, j) % 12;
  t *= t;
  return t * t * ((GRAD_X[g] as number) * x + (GRAD_Y[g] as number) * y);
}

/** Szum simplex 2D. Wynik w przybliżeniu w przedziale [-1, 1]. */
export function simplex2(seed: number, x: number, y: number): number {
  const s = (x + y) * F2;
  const i = Math.floor(x + s);
  const j = Math.floor(y + s);
  const t = (i + j) * G2;
  const x0 = x - (i - t);
  const y0 = y - (j - t);

  const i1 = x0 > y0 ? 1 : 0;
  const j1 = 1 - i1;

  const x1 = x0 - i1 + G2;
  const y1 = y0 - j1 + G2;
  const x2 = x0 - 1 + 2 * G2;
  const y2 = y0 - 1 + 2 * G2;

  const n =
    corner(seed, i, j, x0, y0) + corner(seed, i + i1, j + j1, x1, y1) + corner(seed, i + 1, j + 1, x2, y2);

  return 70 * n;
}

/** Fabryka szumu z zaszytym seedem. */
export function createNoise2D(seed: number): Noise2D {
  return (x, y) => simplex2(seed, x, y);
}

export interface FbmOptions {
  /** Liczba oktaw (warstw szczegółu). */
  octaves?: number;
  /** Częstotliwość pierwszej oktawy (1 / długość fali w metrach). */
  frequency?: number;
  /** Mnożnik częstotliwości między oktawami. */
  lacunarity?: number;
  /** Mnożnik amplitudy między oktawami. */
  gain?: number;
}

/**
 * Fractional Brownian motion: suma oktaw szumu. Każda oktawa ma własny
 * seed, a wynik jest znormalizowany do ~[-1, 1].
 */
export function createFbm2D(seed: number, options: FbmOptions = {}): Noise2D {
  const octaves = options.octaves ?? 5;
  const frequency = options.frequency ?? 1;
  const lacunarity = options.lacunarity ?? 2;
  const gain = options.gain ?? 0.5;

  const seeds: number[] = [];
  let norm = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    seeds.push(hash1(seed, o));
    norm += amp;
    amp *= gain;
  }
  const invNorm = 1 / norm;

  return (x, y) => {
    let sum = 0;
    let a = 1;
    let f = frequency;
    for (let o = 0; o < octaves; o++) {
      sum += a * simplex2(seeds[o] as number, x * f, y * f);
      f *= lacunarity;
      a *= gain;
    }
    return sum * invNorm;
  };
}

/**
 * Szum „grzbietowy” (ridged): ostre granie, dobre na góry. Wynik ~[0, 1].
 */
export function createRidged2D(seed: number, options: FbmOptions = {}): Noise2D {
  const octaves = options.octaves ?? 5;
  const frequency = options.frequency ?? 1;
  const lacunarity = options.lacunarity ?? 2;
  const gain = options.gain ?? 0.5;

  const seeds: number[] = [];
  let norm = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    seeds.push(hash1(seed, o));
    norm += amp;
    amp *= gain;
  }
  const invNorm = 1 / norm;

  return (x, y) => {
    let sum = 0;
    let a = 1;
    let f = frequency;
    for (let o = 0; o < octaves; o++) {
      const r = 1 - Math.abs(simplex2(seeds[o] as number, x * f, y * f));
      sum += a * r * r;
      f *= lacunarity;
      a *= gain;
    }
    return sum * invNorm;
  };
}
