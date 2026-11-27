import { BoundedCache } from '../core/cache';
import { REGION_SIZE } from './constants';
import { EDGE_REACH, MIN_ROAD_Y, RegionGrid, segmentRectDist2, type LinkKind, type RegionNode } from './regions';
import { MAX_ROUTE_DEVIATION, ROUTING, routeEdge, type Chord } from './edgeRouting';
import { JUNCTION_TRIM } from './roadProfile';
import type { Terrain } from './terrain';

/**
 * Kształt dróg między węzłami regionów.
 *
 * Przebieg w planie wyznacza trasowanie w korytarzu wokół prostej A–B
 * (edgeRouting.ts): doliny zamiast wzgórz, łuki zależne od klasy drogi.
 * Przez wybrane punkty prowadzimy krzywą Hermite'a, próbkujemy ją co
 * SAMPLE_SPACING metrów, a wysokość jezdni wygładzamy i ograniczamy
 * nachylenie (przekopy i nasypy). Używamy tylko +, −, ×, ÷ i sqrt, więc wynik
 * jest identyczny w każdej przeglądarce.
 */

export interface RoadSpec {
  /** Połowa szerokości jezdni z poboczem (m). */
  halfWidth: number;
  /** Płaski pas terenu poza jezdnią (m). */
  flatMargin: number;
  /** Szerokość skarpy, na której teren wraca do naturalnej wysokości (m). */
  embankment: number;
  /** Promień wygładzania profilu wysokości (m). */
  smoothRadius: number;
  /** Maksymalne nachylenie jezdni (np. 0.06 = 6%). Teren zostaje przekopany albo nasypany. */
  maxGrade: number;
}

/** Klasy dróg: sieć regionów (autostrady, krajowe, wojewódzkie) i ulice osad (lokalne). */
export type RoadKind = LinkKind | 'local';

export const ROAD_SPECS: Record<RoadKind, RoadSpec> = {
  highway: {
    halfWidth: 11.5,
    flatMargin: 5,
    embankment: 35,
    smoothRadius: 250,
    maxGrade: 0.06,
  },
  national: {
    halfWidth: 4.5,
    flatMargin: 4,
    embankment: 20,
    smoothRadius: 100,
    maxGrade: 0.1,
  },
  regional: {
    halfWidth: 3.75,
    flatMargin: 3,
    embankment: 16,
    smoothRadius: 70,
    maxGrade: 0.11,
  },
  local: {
    halfWidth: 3,
    flatMargin: 3,
    embankment: 14,
    smoothRadius: 40,
    maxGrade: 0.12,
  },
};

/**
 * Zapas wokół regionu przy wyborze dróg do edgesAround: największe odejście
 * od cięciwy plus pobocze, skarpa i rdzeń terenu (m).
 */
const EDGE_MARGIN = MAX_ROUTE_DEVIATION + 100;

/** Odstęp próbek wzdłuż drogi (m). */
export const SAMPLE_SPACING = 5;
/** Na tej długości od węzła profil drogi łagodnie dochodzi do wysokości skrzyżowania. */
const END_RAMP = 150;
/** Długość płaskiego odcinka jezdni za placem skrzyżowania (m). */
const FLAT_END = 8;
/** Promień (w próbkach) zaokrąglenia załamań profilu po ograniczeniu nachylenia. */
const PROFILE_ROUNDING = 3;

export interface RoadEdge {
  id: string;
  kind: RoadKind;
  /**
   * Końce drogi. Dla dróg sieci to węzły regionów w kolejności kanonicznej
   * (a przed b); dla ulic lokalnych punkty bez sensownego i, j (NaN).
   */
  a: RegionNode;
  b: RegionNode;
  /** Trasy (autostrad, dróg krajowych), których częścią jest ta droga; puste dla pozostałych. */
  routes: readonly number[];
  /** Jezdnię rysujemy od trimA do trimB metrów długości (place, wloty ulic). */
  trimA: number;
  trimB: number;
  /** Próbki osi drogi: x, z, wysokość jezdni, przebyta długość. */
  xs: Float64Array;
  zs: Float64Array;
  ys: Float64Array;
  ss: Float64Array;
  count: number;
  length: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function sqrtLen(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

export class RoadNetwork {
  readonly grid: RegionGrid;
  private readonly edges = new BoundedCache<string, RoadEdge>(1024);
  private readonly windows = new BoundedCache<string, RoadEdge[]>(64);

  constructor(private readonly terrain: Terrain) {
    this.grid = new RegionGrid(terrain);
  }

  /** Promień „placu” skrzyżowania w węźle: zależy od najszerszej drogi. */
  junctionRadius(i: number, j: number): number {
    let half = 0;
    for (const link of this.grid.links(i, j)) half = Math.max(half, ROAD_SPECS[link.kind].halfWidth);
    return half + 2;
  }

  /** Wszystkie drogi wychodzące z węzła (i, j). */
  edgesOfNode(i: number, j: number): RoadEdge[] {
    return this.grid.links(i, j).map((l) => this.edge(i, j, l.i, l.j, l.kind, l.routes));
  }

  /**
   * Wszystkie drogi, które przechodzą przez okno regionów ±(radius − EDGE_REACH)
   * wokół (I, J), czyli dla domyślnego promienia przez sam region (I, J).
   * Szukamy ich wśród dróg węzłów w oknie ±radius: to na pewno komplet
   * (patrz regions.ts), bo odejście drogi od cięciwy jest niewielkie.
   */
  edgesAround(I: number, J: number, radius = EDGE_REACH): RoadEdge[] {
    return this.windows.getOrCreate(`${I},${J},${radius}`, () => {
      const seen = new Map<string, RoadEdge>();
      // Budujemy tylko drogi, których cięciwa (z zapasem na odejście od niej)
      // w ogóle zbliża się do regionu: kształt drogi to najdroższa część.
      const pad = Math.max(0, radius - EDGE_REACH);
      const x0 = (I - pad) * REGION_SIZE - EDGE_MARGIN;
      const z0 = (J - pad) * REGION_SIZE - EDGE_MARGIN;
      const x1 = (I + 1 + pad) * REGION_SIZE + EDGE_MARGIN;
      const z1 = (J + 1 + pad) * REGION_SIZE + EDGE_MARGIN;
      for (let j = J - radius; j <= J + radius; j++) {
        for (let i = I - radius; i <= I + radius; i++) {
          const p = this.grid.node(i, j);
          for (const l of this.grid.links(i, j)) {
            const q = this.grid.node(l.i, l.j);
            if (segmentRectDist2(p.x, p.z, q.x, q.z, x0, z0, x1, z1) > 0) continue;
            const e = this.edge(i, j, l.i, l.j, l.kind, l.routes);
            seen.set(e.id, e);
          }
        }
      }
      return [...seen.values()].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
    });
  }

  /** Droga między sąsiednimi węzłami. Kolejność argumentów nie ma znaczenia. */
  edge(i1: number, j1: number, i2: number, j2: number, kind: LinkKind, routes: readonly number[] = []): RoadEdge {
    // Kolejność kanoniczna: najpierw mniejsze j, potem mniejsze i.
    if (j2 < j1 || (j2 === j1 && i2 < i1)) {
      [i1, i2] = [i2, i1];
      [j1, j2] = [j2, j1];
    }
    const id = `${i1},${j1}|${i2},${j2}`;
    return this.edges.getOrCreate(id, () => this.buildEdge(id, i1, j1, i2, j2, kind, routes));
  }

  private buildEdge(id: string, i1: number, j1: number, i2: number, j2: number, kind: LinkKind, routes: readonly number[]): RoadEdge {
    const a = this.grid.node(i1, j1);
    const b = this.grid.node(i2, j2);
    const spec = ROAD_SPECS[kind];

    // Autostrada biegnie przez węzeł bez załamania: styczna w węźle wskazuje
    // od poprzedniego do następnego węzła tej samej trasy.
    let tA: [number, number] | null = null;
    let tB: [number, number] | null = null;
    if (kind === 'highway') {
      const prev = this.grid.continuation(i1, j1, i2, j2);
      const next = this.grid.continuation(i2, j2, i1, j1);
      if (prev) {
        const p = this.grid.node(prev[0], prev[1]);
        tA = [b.x - p.x, b.z - p.z];
      }
      if (next) {
        const q = this.grid.node(next[0], next[1]);
        tB = [q.x - a.x, q.z - a.z];
      }
    }

    const ctrl = routeEdge(this.terrain, a.x, a.z, b.x, b.z, spec.maxGrade, ROUTING[kind], this.chordsNear(i1, j1, i2, j2));
    const path = sampleHermite(ctrl, tA, tB);
    const n = path.xs.length;

    // Profil: wysokość terenu wygładzona średnią ruchomą.
    const raw = new Float64Array(n);
    for (let k = 0; k < n; k++) raw[k] = this.terrain.heightAt(path.xs[k]!, path.zs[k]!);
    const ys = smooth(raw, Math.max(1, Math.round(spec.smoothRadius / SAMPLE_SPACING)));

    const ss = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      ss[k] = ss[k - 1]! + sqrtLen(path.xs[k]! - path.xs[k - 1]!, path.zs[k]! - path.zs[k - 1]!);
    }
    const length = ss[n - 1]!;

    // Końce dokładnie na wysokości skrzyżowań, z łagodnym przejściem.
    const y0 = ys[0]!;
    const y1 = ys[n - 1]!;
    for (let k = 0; k < n; k++) {
      const s = ss[k]!;
      ys[k] = ys[k]! + (a.y - y0) * Math.max(0, 1 - s / END_RAMP) + (b.y - y1) * Math.max(0, 1 - (length - s) / END_RAMP);
      if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;
    }
    // Przy skrzyżowaniu jezdnia jest płaska na wysokości placu: teren wokół placu
    // jest przycinany do jego wysokości, więc wznosząca się droga by nad nim wisiała.
    limitGrade(ys, ss, spec.maxGrade, a.y, b.y, this.junctionRadius(i1, j1) + FLAT_END, this.junctionRadius(i2, j2) + FLAT_END);
    // Ogranicznik zostawia ostre załamania („V” z −10% na +10%). Średnia ruchoma
    // ich nie przekracza limitu (średnia różnic ≤ limit), a zaokrągla profil, więc
    // jazda jest płynna i siatka terenu nie wystaje ponad załamanie jezdni.
    const profile = smooth(ys, PROFILE_ROUNDING);
    profile[0] = a.y;
    profile[n - 1] = b.y;
    // Próbki nie są rozstawione idealnie równo, więc średnia może minimalnie
    // przekroczyć limit; jedno przejście w każdą stronę to poprawia.
    // Gdy węzły różnią się wysokością bardziej, niż pozwala limit, nadwyżka jest
    // już rozłożona wzdłuż drogi i przejście by przesunęło końce, więc je pomijamy.
    if (Math.abs(a.y - b.y) < spec.maxGrade * length * 0.9) clampGrade(profile, ss, spec.maxGrade);
    for (let k = 0; k < n; k++) if (profile[k]! < MIN_ROAD_Y) profile[k] = MIN_ROAD_Y;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      minX = Math.min(minX, path.xs[k]!);
      maxX = Math.max(maxX, path.xs[k]!);
      minZ = Math.min(minZ, path.zs[k]!);
      maxZ = Math.max(maxZ, path.zs[k]!);
    }

    const trimA = this.junctionRadius(i1, j1) * JUNCTION_TRIM;
    const trimB = length - this.junctionRadius(i2, j2) * JUNCTION_TRIM;
    return { id, kind, a, b, routes, trimA, trimB, xs: path.xs, zs: path.zs, ys: profile, ss, count: n, length, minX, maxX, minZ, maxZ };
  }

  /**
   * Cięciwy wszystkich innych dróg sieci, które mogą przechodzić w pobliżu
   * krawędzi (i1, j1)–(i2, j2): drogi węzłów w oknie wokół obu końców.
   */
  private chordsNear(i1: number, j1: number, i2: number, j2: number): Chord[] {
    const out: Chord[] = [];
    const R = EDGE_REACH + 1;
    for (let j = Math.min(j1, j2) - R; j <= Math.max(j1, j2) + R; j++) {
      for (let i = Math.min(i1, i2) - R; i <= Math.max(i1, i2) + R; i++) {
        const p = this.grid.node(i, j);
        for (const l of this.grid.links(i, j)) {
          // Każdą cięciwę raz (z mniejszego końca); pomijamy samą trasowaną krawędź.
          if (l.j < j || (l.j === j && l.i < i)) continue;
          if (i === i1 && j === j1 && l.i === i2 && l.j === j2) continue;
          const q = this.grid.node(l.i, l.j);
          out.push([p.x, p.z, q.x, q.z]);
        }
      }
    }
    return out;
  }
}

/**
 * Ogranicza nachylenie profilu: przejście w przód od węzła A, potem w tył
 * od węzła B. Po drugim przejściu każda para sąsiednich próbek spełnia limit.
 * Jeśli różnica wysokości węzłów przekracza limit na całej długości, brakującą
 * część rozkładamy liniowo (droga jest wtedy równomiernie nieco bardziej stroma).
 * Podnoszenie do MIN_ROAD_Y nie zwiększa nachylenia.
 */
export function limitGrade(
  ys: Float64Array,
  ss: Float64Array,
  grade: number,
  yA: number,
  yB: number,
  flatA: number,
  flatB: number,
): void {
  const n = ys.length;
  const length = ss[n - 1]!;
  // Płaskie końce tylko wtedy, gdy droga jest wystarczająco długa.
  if (flatA + flatB > length * 0.5) flatA = flatB = 0;
  ys[0] = yA;
  for (let k = 1; k < n; k++) {
    const d = (ss[k]! - ss[k - 1]!) * grade;
    ys[k] = ss[k]! <= flatA ? yA : Math.max(ys[k - 1]! - d, Math.min(ys[k - 1]! + d, ys[k]!));
  }
  ys[n - 1] = yB;
  for (let k = n - 2; k >= 0; k--) {
    const d = (ss[k + 1]! - ss[k]!) * grade;
    ys[k] = length - ss[k]! <= flatB ? yB : Math.max(ys[k + 1]! - d, Math.min(ys[k + 1]! + d, ys[k]!));
  }
  const miss = yA - ys[0]!;
  if (miss !== 0) {
    for (let k = 0; k < n; k++) ys[k] = ys[k]! + miss * (1 - ss[k]! / length);
  }
  for (let k = 0; k < n; k++) if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;
}

/** Przejście ogranicznika nachylenia w przód i w tył (bez przypinania końców). */
export function clampGrade(ys: Float64Array, ss: Float64Array, grade: number): void {
  const n = ys.length;
  for (let k = 1; k < n; k++) {
    const d = (ss[k]! - ss[k - 1]!) * grade;
    ys[k] = Math.max(ys[k - 1]! - d, Math.min(ys[k - 1]! + d, ys[k]!));
  }
  for (let k = n - 2; k >= 0; k--) {
    const d = (ss[k + 1]! - ss[k]!) * grade;
    ys[k] = Math.max(ys[k + 1]! - d, Math.min(ys[k + 1]! + d, ys[k]!));
  }
}

/** Średnia ruchoma o promieniu r próbek (okno przycinane na końcach). */
export function smooth(values: Float64Array, r: number): Float64Array {
  const n = values.length;
  const prefix = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) prefix[k + 1] = prefix[k]! + values[k]!;
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const lo = Math.max(0, k - r);
    const hi = Math.min(n - 1, k + r);
    out[k] = (prefix[hi + 1]! - prefix[lo]!) / (hi - lo + 1);
  }
  return out;
}

/**
 * Próbkuje krzywą Hermite'a przez punkty kontrolne co ok. SAMPLE_SPACING.
 * Styczne wewnątrz jak w Catmull-Rom; na końcach podane (kierunek) albo
 * skierowane do sąsiedniego punktu.
 */
export function sampleHermite(
  pts: [number, number][],
  tA: [number, number] | null,
  tB: [number, number] | null,
): { xs: Float64Array; zs: Float64Array } {
  const n = pts.length;
  const tangents: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const p = pts[k]!;
    if (k === 0 || k === n - 1) {
      const q = k === 0 ? pts[1]! : pts[n - 2]!;
      const span = sqrtLen(q[0] - p[0], q[1] - p[1]);
      const given = k === 0 ? tA : tB;
      if (given) {
        const gl = sqrtLen(given[0], given[1]);
        tangents.push([(given[0] / gl) * span, (given[1] / gl) * span]);
      } else {
        tangents.push(k === 0 ? [q[0] - p[0], q[1] - p[1]] : [p[0] - q[0], p[1] - q[1]]);
      }
    } else {
      const prev = pts[k - 1]!;
      const next = pts[k + 1]!;
      tangents.push([(next[0] - prev[0]) / 2, (next[1] - prev[1]) / 2]);
    }
  }

  const xs: number[] = [];
  const zs: number[] = [];
  for (let k = 0; k < n - 1; k++) {
    const p0 = pts[k]!;
    const p1 = pts[k + 1]!;
    const m0 = tangents[k]!;
    const m1 = tangents[k + 1]!;
    const steps = Math.max(1, Math.ceil(sqrtLen(p1[0] - p0[0], p1[1] - p0[1]) / SAMPLE_SPACING));
    for (let q = 0; q < steps; q++) {
      const t = q / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      xs.push(h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0]);
      zs.push(h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1]);
    }
  }
  const last = pts[n - 1]!;
  xs.push(last[0]);
  zs.push(last[1]);
  return { xs: Float64Array.from(xs), zs: Float64Array.from(zs) };
}
