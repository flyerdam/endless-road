import { hashN, subSeed } from '../core/hash';
import type { RoadEdge } from './roads';

export interface RoadLabel {
  /** Np. „A4”, „DK 37”; pusty dla ulic. */
  text: string;
  kind: RoadEdge['kind'];
}

/**
 * Numery dróg: cała linia autostrady (wiersz albo kolumna regionów) ma jeden
 * numer, parzysty dla linii wschód–zachód i nieparzysty dla północ–południe.
 * Droga krajowa ma numer z hasha swoich węzłów.
 */
export function roadLabel(seed: number, e: RoadEdge): RoadLabel {
  const s = subSeed(seed, 'road.numbers');
  if (e.kind === 'highway') {
    const eastWest = e.a.j === e.b.j;
    const line = eastWest ? e.a.j : e.a.i;
    const n = (hashN(s, eastWest ? 1 : 2, line) % 45) * 2 + (eastWest ? 2 : 1);
    return { text: `A${n}`, kind: e.kind };
  }
  if (e.kind === 'national') return { text: `DK ${(hashN(s, 3, e.a.i, e.a.j, e.b.i, e.b.j) % 89) + 10}`, kind: e.kind };
  return { text: '', kind: e.kind };
}
