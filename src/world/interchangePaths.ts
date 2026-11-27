/**
 * Geometria łącznic i zjazdów (silnik świata v2, generator v9): ścieżki
 * złożone z łuków o zadanym promieniu i odcinków prostych (krzywe Dubinsa),
 * więc łącznica nigdy nie ma ostrego załamania, a pętle mają stały promień.
 *
 * Bez funkcji trygonometrycznych (determinizm): obrót o stały kąt liczymy
 * ze stałych cos/sin, a styczne między okręgami tylko z +, −, ×, ÷ i sqrt.
 *
 * Kierunki: „prawa” strona kierunku (hx, hz) to (−hz, hx), jak w całym
 * generatorze dróg.
 */

/** Położenie i kierunek jazdy (jednostkowy). */
export interface Pose {
  x: number;
  z: number;
  hx: number;
  hz: number;
}

/** Krok obrotu przy próbkowaniu łuku: 5°. */
const STEP_COS = 0.9961946980917455;
const STEP_SIN = 0.08715574274765817;

/** Rodzaj łuku: +1 skręt w prawo (środek okręgu po prawej), −1 w lewo. */
export type Turn = 1 | -1;

export interface DubinsSpec {
  first: Turn;
  second: Turn;
  r1: number;
  r2: number;
  /** Narzucony środek pierwszego okręgu (np. współśrodkowo z pętlą), zamiast wynikającego z r1. */
  c1?: [number, number];
}

export interface PathResult {
  pts: [number, number][];
  length: number;
}

function rightOf(hx: number, hz: number): [number, number] {
  return [-hz, hx];
}

/**
 * Punkty łuku okręgu o środku (cx, cz) od punktu a do b (bez a, z b), jadąc
 * w stronę `turn` (+1 w prawo). Zwraca też długość łuku.
 */
function arc(cx: number, cz: number, ax: number, az: number, bx: number, bz: number, turn: Turn): PathResult {
  let vx = ax - cx;
  let vz = az - cz;
  const r = Math.sqrt(vx * vx + vz * vz);
  const wx = bx - cx;
  const wz = bz - cz;
  // Obrót wektora promienia o kąt δ w stronę sense: (x, z) → (x cos − sense·z sin, sense·x sin + z cos).
  // Przy skręcie w prawo (środek po prawej) promień obraca się tak, że cross(v, kierunek) > 0, czyli sense = +1.
  const sense = turn;
  const pts: [number, number][] = [];
  let length = 0;
  for (let k = 0; k < 80; k++) {
    const cross = (vx * wz - vz * wx) * sense;
    const dot = (vx * wx + vz * wz) / (r * r || 1);
    // Zostało mniej niż jeden krok (i jesteśmy przed celem, nie za nim).
    if (cross >= -1e-9 && dot >= STEP_COS) break;
    const nx = vx * STEP_COS - sense * vz * STEP_SIN;
    const nz = sense * vx * STEP_SIN + vz * STEP_COS;
    vx = nx;
    vz = nz;
    pts.push([cx + vx, cz + vz]);
    length += r * 0.0872664626;
  }
  // Ostatni kawałek do punktu b (cięciwa ≈ łuk dla kąta < 5°).
  const last: [number, number] = pts.length > 0 ? pts[pts.length - 1]! : [ax, az];
  length += Math.sqrt((bx - last[0]) * (bx - last[0]) + (bz - last[1]) * (bz - last[1]));
  pts.push([bx, bz]);
  return { pts, length };
}

/**
 * Krzywa Dubinsa: łuk, odcinek prosty, łuk, od pozy a do pozy b. Zwraca null,
 * gdy okręgi są za blisko siebie dla danego typu.
 */
export function dubins(a: Pose, b: Pose, spec: DubinsSpec): PathResult | null {
  const [arx, arz] = rightOf(a.hx, a.hz);
  const [brx, brz] = rightOf(b.hx, b.hz);
  const c1: [number, number] = spec.c1 ?? [a.x + arx * spec.r1 * spec.first, a.z + arz * spec.r1 * spec.first];
  const r1 = spec.c1 ? Math.sqrt((a.x - c1[0]) * (a.x - c1[0]) + (a.z - c1[1]) * (a.z - c1[1])) : spec.r1;
  const c2: [number, number] = [b.x + brx * spec.r2 * spec.second, b.z + brz * spec.r2 * spec.second];
  const dx = c2[0] - c1[0];
  const dz = c2[1] - c1[1];
  const L = Math.sqrt(dx * dx + dz * dz);
  // Styczna: d = t·u + k·prawa(u), k = σ2·r2 − σ1·r1 (σ = +1 dla łuku w prawo).
  const k = spec.second * spec.r2 - spec.first * r1;
  // Oba łuki na tym samym okręgu: sam łuk, bez odcinka prostego.
  if (L < 1e-6 && Math.abs(k) < 1e-6 && spec.first === spec.second) return arc(c1[0], c1[1], a.x, a.z, b.x, b.z, spec.first);
  if (L <= Math.abs(k) + 1e-6) return null;
  const t = Math.sqrt(L * L - k * k);
  const dhx = dx / L;
  const dhz = dz / L;
  const [rdx, rdz] = rightOf(dhx, dhz);
  const ux = (t * dhx - k * rdx) / L;
  const uz = (t * dhz - k * rdz) / L;
  const [urx, urz] = rightOf(ux, uz);
  const t1: [number, number] = [c1[0] - urx * r1 * spec.first, c1[1] - urz * r1 * spec.first];
  const t2: [number, number] = [c2[0] - urx * spec.r2 * spec.second, c2[1] - urz * spec.r2 * spec.second];
  const p1 = arc(c1[0], c1[1], a.x, a.z, t1[0], t1[1], spec.first);
  const p2 = arc(c2[0], c2[1], t2[0], t2[1], b.x, b.z, spec.second);
  const pts: [number, number][] = [...p1.pts];
  // Odcinek prosty próbkowany co ok. 10 m (gładka krzywa Hermite'a przez punkty).
  const steps = Math.max(1, Math.ceil(t / 10));
  for (let q = 1; q < steps; q++) pts.push([t1[0] + ux * ((t * q) / steps), t1[1] + uz * ((t * q) / steps)]);
  pts.push(...p2.pts);
  return { pts, length: p1.length + t + p2.length };
}

/** Najkrótsza z dopuszczonych krzywych Dubinsa (pełny porządek: przy remisie kolejność listy). */
export function shortestDubins(a: Pose, b: Pose, specs: readonly DubinsSpec[]): PathResult | null {
  let best: PathResult | null = null;
  for (const spec of specs) {
    const p = dubins(a, b, spec);
    if (p && (!best || p.length < best.length - 1e-6)) best = p;
  }
  return best;
}

/** Wszystkie cztery typy krzywej (prawo/lewo na początku i na końcu) o jednym promieniu. */
export function anyTurn(r: number): DubinsSpec[] {
  return [
    { first: 1, second: 1, r1: r, r2: r },
    { first: -1, second: -1, r1: r, r2: r },
    { first: 1, second: -1, r1: r, r2: r },
    { first: -1, second: 1, r1: r, r2: r },
  ];
}

/**
 * Pierwsza grupa (zwykle: największy promień), w której jakaś krzywa istnieje,
 * i w niej najkrótsza: łuk ma możliwie duży promień, a mniejszy dopiero, gdy się nie mieści.
 */
export function firstDubins(a: Pose, b: Pose, groups: readonly (readonly DubinsSpec[])[]): PathResult | null {
  for (const g of groups) {
    const p = shortestDubins(a, b, g);
    if (p) return p;
  }
  return null;
}
