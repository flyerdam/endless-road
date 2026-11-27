import { hashN, subSeed } from '../core/hash';
import type { RoadEdge } from './roads';

export interface RoadLabel {
  /** Np. „A4”, „DK 37”, „DW 512”; pusty dla ulic. */
  text: string;
  kind: RoadEdge['kind'];
}

/**
 * Numery dróg. Autostrada i droga krajowa mają numer swojej trasy (miasto A –
 * miasto B), więc numer nie zmienia się na kolejnych odcinkach. Gdy jedną
 * krawędzią biegnie kilka tras, liczy się ta o najmniejszym identyfikatorze.
 * Droga wojewódzka ma numer z hasha swoich węzłów.
 */
export function roadLabel(seed: number, e: RoadEdge): RoadLabel {
  const s = subSeed(seed, 'road.numbers');
  const route = e.routes[0];
  if (e.kind === 'highway') return { text: `A${route !== undefined ? (hashN(s, 1, route) % 50) + 1 : 1}`, kind: e.kind };
  if (e.kind === 'national') return { text: `DK ${route !== undefined ? (hashN(s, 2, route) % 89) + 10 : 10}`, kind: e.kind };
  if (e.kind === 'ramp') return { text: e.ramp?.exit ? 'zjazd' : 'wjazd', kind: e.kind };
  if (e.kind === 'regional') return { text: `DW ${(hashN(s, 3, e.a.i, e.a.j, e.b.i, e.b.j) % 800) + 100}`, kind: e.kind };
  return { text: '', kind: e.kind };
}
