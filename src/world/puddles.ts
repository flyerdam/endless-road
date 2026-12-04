import { Rng } from '../core/prng';
import { DIRT_HALF_WIDTH } from './roads';

/**
 * Kałuża na drodze gruntowej: elipsa leżąca na jezdni. s: środek wzdłuż osi drogi,
 * offset: przesunięcie środka w prawo od osi, half: połowa długości (wzdłuż drogi),
 * width: połowa szerokości (w poprzek).
 */
export interface Puddle {
  s: number;
  offset: number;
  half: number;
  width: number;
}

/** Średni odstęp kałuż (m) i szansa, że w danym miejscu kałuża faktycznie jest. */
const PUDDLE_SPACING = 150;
const PUDDLE_CHANCE = 0.55;
/** Woda zbiera się tylko na prawie płaskim odcinku (największe nachylenie). */
const PUDDLE_GRADE = 0.04;
/** Odstęp od końców jezdni (wylot z drogi, wjazd na inną). */
const END_GAP = 25;

/**
 * Kałuże drogi gruntowej o profilu (ss, ys), deterministycznie z seeda drogi.
 * Kolejne miejsca co ok. PUDDLE_SPACING; kałuża zawsze mieści się na jezdni.
 */
export function placePuddles(seed: number, ss: Float64Array, ys: Float64Array, from: number, to: number): Puddle[] {
  const rng = new Rng(seed);
  const out: Puddle[] = [];
  const n = ss.length;
  let k = 0;
  for (let s = from + END_GAP + rng.range(0, PUDDLE_SPACING); s < to - END_GAP; s += PUDDLE_SPACING * rng.range(0.5, 1.5)) {
    const here = rng.chance(PUDDLE_CHANCE);
    const half = rng.range(1.2, 3.6);
    const width = rng.range(0.7, 1.7);
    const offset = rng.range(-1, 1) * (DIRT_HALF_WIDTH - 0.15 - width);
    if (!here) continue;
    while (k + 1 < n && ss[k + 1]! < s) k++;
    // Nachylenie na całej długości kałuży (próbki co kilka metrów).
    let flat = true;
    for (let i = Math.max(0, k - 1); i < n - 1 && ss[i]! < s + half; i++) {
      if (ss[i + 1]! < s - half) continue;
      const run = ss[i + 1]! - ss[i]!;
      if (run > 0 && Math.abs(ys[i + 1]! - ys[i]!) / run > PUDDLE_GRADE) flat = false;
    }
    if (flat) out.push({ s, offset, half, width });
  }
  return out;
}
