import { BoundedCache } from '../core/cache';
import { REGION_SIZE } from './constants';
import { EDGE_REACH, MIN_ROAD_Y, RegionGrid, segmentRectDist2, type LinkKind, type RegionNode } from './regions';
import { MAX_ROUTE_DEVIATION, ROUTING, routeEdge, type Chord } from './edgeRouting';
import { computeLayout, LEVEL_HEIGHT, pairOf, RAMP_REACH, rampApproach, STEM_CUT, type NodeLayout, type ThroughPair } from './junctions';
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

/** Klasy dróg: sieć regionów (autostrady, krajowe, wojewódzkie), zjazdy z autostrad i ulice osad (lokalne). */
export type RoadKind = LinkKind | 'ramp' | 'local';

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
  ramp: {
    halfWidth: 4.25,
    flatMargin: 2.5,
    embankment: 14,
    smoothRadius: 30,
    maxGrade: 0.08,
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

/** Długość przewężenia autostrady do przekroju drogi krajowej (m). */
export const TAPER_LENGTH = 90;

/**
 * Szerokość przekroju w miejscu s jako ułamek pełnej (1 = autostrada,
 * halfWidth drogi krajowej / autostrady = koniec autostrady).
 */
export function widthFactor(e: RoadEdge, s: number): number {
  if (e.taperA === undefined && e.taperB === undefined) return 1;
  const narrow = ROAD_SPECS.national.halfWidth / ROAD_SPECS.highway.halfWidth;
  let f = 1;
  if (e.taperA !== undefined) f = Math.min(f, narrow + (1 - narrow) * Math.max(0, Math.min(1, (s - e.taperA) / TAPER_LENGTH)));
  if (e.taperB !== undefined) f = Math.min(f, narrow + (1 - narrow) * Math.max(0, Math.min(1, (e.taperB - s) / TAPER_LENGTH)));
  return f;
}

/** Czy miejsce s drogi leży na płycie mostu (końce przy węzłach albo most w środku). */
export function onDeck(e: RoadEdge, s: number): boolean {
  if (s <= e.deckA || s >= e.deckB) return true;
  if (e.bridges) for (const [a, b] of e.bridges) if (s >= a && s <= b) return true;
  return false;
}

/** Skrajnia pod mostem łącznicy: jezdnia łącznicy co najmniej tyle nad drogą pod spodem (m). */
const BRIDGE_CLEARANCE = 8.2;

/**
 * Przecięcia osi (xs, zs) z drogami `others`: miejsce s na osi, wysokość
 * drogi przecinanej, jej połowa szerokości i sinus kąta przecięcia.
 */
function crossingsOf(xs: Float64Array, zs: Float64Array, ss: Float64Array, others: readonly RoadEdge[]) {
  const out: { s: number; y: number; half: number; sin: number }[] = [];
  const n = xs.length;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < n; k++) {
    minX = Math.min(minX, xs[k]!);
    maxX = Math.max(maxX, xs[k]!);
    minZ = Math.min(minZ, zs[k]!);
    maxZ = Math.max(maxZ, zs[k]!);
  }
  for (const o of others) {
    if (o.maxX < minX || o.minX > maxX || o.maxZ < minZ || o.minZ > maxZ) continue;
    for (let b = 0; b + 1 < o.count; b++) {
      const cx = o.xs[b]!;
      const cz = o.zs[b]!;
      const s1 = o.xs[b + 1]! - cx;
      const s2 = o.zs[b + 1]! - cz;
      if (Math.max(cx, cx + s1) < minX || Math.min(cx, cx + s1) > maxX || Math.max(cz, cz + s2) < minZ || Math.min(cz, cz + s2) > maxZ) continue;
      for (let a = 0; a + 1 < n; a++) {
        const ax = xs[a]!;
        const az = zs[a]!;
        const r1 = xs[a + 1]! - ax;
        const r2 = zs[a + 1]! - az;
        const den = r1 * s2 - r2 * s1;
        if (den === 0) continue;
        const t = ((cx - ax) * s2 - (cz - az) * s1) / den;
        const u = ((cx - ax) * r2 - (cz - az) * r1) / den;
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        const sin = Math.abs(den) / (Math.sqrt(r1 * r1 + r2 * r2) * Math.sqrt(s1 * s1 + s2 * s2) || 1);
        out.push({ s: ss[a]! + (ss[a + 1]! - ss[a]!) * t, y: o.ys[b]! + (o.ys[b + 1]! - o.ys[b]!) * u, half: ROAD_SPECS[o.kind].halfWidth, sin });
      }
    }
  }
  return out;
}

/** Odstęp próbek wzdłuż drogi (m). */
export const SAMPLE_SPACING = 5;
/** Na tej długości od węzła profil drogi łagodnie dochodzi do wysokości skrzyżowania. */
const END_RAMP = 150;
/**
 * Długość płaskiego odcinka jezdni za placem skrzyżowania (m): obejmuje
 * wyokrąglenia krawędzi i oznakowanie wlotu (patrz junctionGeometry.ts).
 */
const FLAT_END = 36;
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
  /**
   * Płyta mostu: odcinek s ≤ deckA i odcinek s ≥ deckB biegną nad terenem
   * (wiadukt nad węzłem), bez nasypu pod spodem. Bez mostu: 0 i Infinity.
   */
  deckA: number;
  deckB: number;
  /** Dodatkowe płyty mostów w środku drogi: przedziały [s0, s1] (łącznica nad drogą naziemną). */
  bridges?: readonly (readonly [number, number])[];
  /** Dla zjazdów: węzeł, autostrada, do której prowadzą, i miejsce styku z nią. */
  ramp?: RampInfo;
  /** Jezdnię rysujemy od trimA do trimB metrów długości (place, wloty ulic). */
  trimA: number;
  trimB: number;
  /**
   * Koniec drogi dochodzący do jezdni innej drogi (skrzyżowanie T): jezdnia
   * kończy się dokładnie na jej krawędzi (half m od osi), każdy pas osobno,
   * więc ukośny wlot nie zachodzi narożnikiem na jezdnię nadrzędną.
   */
  capA?: EndCap;
  capB?: EndCap;
  /**
   * Autostrada kończąca się w węźle bez innej autostrady: na odcinku s < taperA
   * (albo s > taperB) ma przekrój drogi krajowej, a przed nim zwęża się na
   * długości TAPER_LENGTH (koniec autostrady zamiast pasa rozdziału na placu).
   */
  taperA?: number;
  taperB?: number;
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

/** Droga nadrzędna, na której krawędzi kończy się jezdnia (patrz RoadEdge.capA). */
export interface EndCap {
  edge: RoadEdge;
  half: number;
}

/** Zjazd albo wjazd: z którym węzłem i którą autostradą się łączy. */
export interface RampInfo {
  i: number;
  j: number;
  exit: boolean;
  highway: RoadEdge;
  /** Miejsce styku na autostradzie (m od jej początku) i odległość od węzła wzdłuż niej. */
  attachS: number;
  reach: number;
  /** Kierunek jazdy po autostradzie w miejscu styku (+1: od a do b). */
  highwayDir: 1 | -1;
  /** Skrzyżowanie T na drodze naziemnej (zamiast placu w węźle) albo null. */
  road: { edge: RoadEdge; s: number } | null;
  /** Łącznica autostrada–autostrada: autostrada docelowa, miejsce styku i kierunek jazdy po niej. */
  target?: { highway: RoadEdge; attachS: number; dir: 1 | -1 };
}

/** Dalsza droga po dojechaniu do końca bieżącej (albo zjazd przed nim). */
export interface Continuation {
  edge: RoadEdge;
  dir: 1 | -1;
  /** Skąd zaczynamy na nowej drodze (m od jej początku). */
  startS: number;
  /** Ile metrów przed końcem bieżącej drogi trzeba na nią zjechać (0: na końcu). */
  branch: number;
}

function sqrtLen(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

export class RoadNetwork {
  readonly grid: RegionGrid;
  private readonly edges = new BoundedCache<string, RoadEdge>(1024);
  private readonly windows = new BoundedCache<string, RoadEdge[]>(64);
  private readonly layouts = new BoundedCache<string, NodeLayout>(4096);
  private readonly rampCache = new BoundedCache<string, RoadEdge[]>(1024);

  constructor(private readonly terrain: Terrain) {
    this.grid = new RegionGrid(terrain);
  }

  /** Układ węzła na poziomach: autostrady przelotowe, drogi naziemne, zjazdy. */
  layout(i: number, j: number): NodeLayout {
    return this.layouts.getOrCreate(`${i},${j}`, () => computeLayout(this.grid, i, j));
  }

  /**
   * Promień „placu” skrzyżowania na poziomie terenu: zależy od najszerszej
   * drogi naziemnej (0, gdy w węźle są tylko autostrady przelotowe).
   */
  junctionRadius(i: number, j: number): number {
    return this.layout(i, j).plaza;
  }

  /** Zjazdy i wjazdy węzła (i, j). */
  rampsOf(i: number, j: number): RoadEdge[] {
    return this.rampCache.getOrCreate(`${i},${j}`, () => {
      const ramps = this.buildRamps(i, j);
      return [...ramps, ...this.buildConnectors(i, j, ramps)];
    });
  }

  /**
   * Gdzie można pojechać po dojechaniu drogą `from` (w kierunku dir) do jej
   * końca. Z autostrady przelotowej: dalej autostradą albo zjazdem (z
   * wyprzedzeniem). Z placu: drogami naziemnymi albo wjazdami na autostradę.
   * Z wjazdu: autostradą od miejsca styku.
   */
  next(from: RoadEdge, dir: 1 | -1): Continuation[] {
    const end = dir === 1 ? from.b : from.a;
    // Łącznica: dalej autostradą docelową od miejsca styku.
    if (from.ramp?.target && dir === 1) {
      const t = from.ramp.target;
      return [{ edge: t.highway, dir: t.dir, startS: t.attachS, branch: 0 }];
    }
    if (from.ramp && !from.ramp.exit && dir === 1) {
      const r = from.ramp;
      return [{ edge: r.highway, dir: r.highwayDir, startS: r.attachS, branch: 0 }];
    }
    // Koniec zjazdu na drodze poprzecznej: skręt w lewo albo w prawo.
    if (from.ramp?.exit && from.ramp.road && dir === 1) {
      const { edge, s } = from.ramp.road;
      return [
        { edge, dir: 1, startS: s, branch: 0 },
        { edge, dir: -1, startS: s, branch: 0 },
      ];
    }
    if (!Number.isFinite(end.i)) return [];
    const { i, j } = end;
    const L = this.layout(i, j);
    const away = (e: RoadEdge): 1 | -1 => (e.a.i === i && e.a.j === j ? 1 : -1);
    const startOf = (e: RoadEdge, d: 1 | -1) => (d === 1 ? 0 : e.length);
    // Zjazdy i łącznice odchodzące od bieżącej autostrady w kierunku jazdy (przy
    // węźle przed nami albo, dla pętli koniczyny, tuż za węzłem, z którego jedziemy).
    const branches: Continuation[] = [];
    if (from.kind === 'highway') {
      for (const n of [from.a, from.b]) {
        if (!Number.isFinite(n.i)) continue;
        for (const r of this.rampsOf(n.i, n.j)) {
          const info = r.ramp!;
          if (!info.exit || info.highway.id !== from.id || info.highwayDir !== dir) continue;
          branches.push({ edge: r, dir: 1, startS: 0, branch: dir === 1 ? from.length - info.attachS : info.attachS });
        }
      }
    }
    if (from.kind === 'highway') {
      const other = from.a.i === i && from.a.j === j ? from.b : from.a;
      const p = pairOf(L, other.i, other.j);
      if (p) {
        const fromSideA = p.a[0] === other.i && p.a[1] === other.j;
        const nb = fromSideA ? p.b : p.a;
        const link = this.grid.links(i, j).find((l) => l.i === nb[0] && l.j === nb[1])!;
        const e2 = this.edge(i, j, nb[0], nb[1], link.kind, link.routes);
        return [{ edge: e2, dir: away(e2), startS: startOf(e2, away(e2)), branch: 0 }, ...branches];
      }
      // Trzon węzła trąbkowego nie dochodzi do placu: dalej tylko łącznicami.
      if (L.stems.some((t) => t.link.i === other.i && t.link.j === other.j)) return branches;
    }
    const out: Continuation[] = [...branches];
    for (const l of L.ground) {
      const e = this.edge(i, j, l.i, l.j, l.kind, l.routes);
      if (e.id === from.id && L.ground.length > 1) continue;
      out.push({ edge: e, dir: away(e), startS: startOf(e, away(e)), branch: 0 });
    }
    for (const r of this.rampsOf(i, j)) if (!r.ramp!.exit && !r.ramp!.road) out.push({ edge: r, dir: 1, startS: 0, branch: 0 });
    // Wjazdy na autostradę odchodzące od bieżącej drogi (przed jej końcem).
    for (const n of [from.a, from.b]) {
      if (!Number.isFinite(n.i) || from.kind === 'highway' || from.kind === 'ramp') continue;
      for (const r of this.rampsOf(n.i, n.j)) {
        const info = r.ramp!;
        if (info.exit || !info.road || info.road.edge.id !== from.id) continue;
        const branch = dir === 1 ? from.length - info.road.s : info.road.s;
        out.push({ edge: r, dir: 1, startS: 0, branch });
      }
    }
    return out;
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
          // Zjazdy leżą najwyżej ok. RAMP_REACH od węzła.
          if (p.x + RAMP_REACH + 100 < x0 || p.x - RAMP_REACH - 100 > x1 || p.z + RAMP_REACH + 100 < z0 || p.z - RAMP_REACH - 100 > z1) continue;
          const lay = this.layout(i, j);
          if (!lay.pairs.some((pr) => pr.ramps.length > 0) && this.grid.links(i, j).filter((l) => l.kind === 'highway').length < 3) continue;
          for (const r of this.rampsOf(i, j)) {
            if (r.maxX < x0 || r.minX > x1 || r.maxZ < z0 || r.minZ > z1) continue;
            seen.set(r.id, r);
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

    // Autostrada przelotowa biegnie przez węzeł bez załamania: styczna w węźle
    // wskazuje od drugiego sąsiada pary do pierwszego (oś pary).
    const LA = this.layout(i1, j1);
    const LB = this.layout(i2, j2);
    const pairA = kind === 'highway' ? pairOf(LA, i2, j2) : null;
    const pairB = kind === 'highway' ? pairOf(LB, i1, j1) : null;
    let tA: [number, number] | null = null;
    let tB: [number, number] | null = null;
    if (pairA) {
      const sideA = pairA.a[0] === i2 && pairA.a[1] === j2 ? -1 : 1;
      tA = [pairA.tx * sideA, pairA.tz * sideA];
    }
    if (pairB) {
      const sideB = pairB.a[0] === i1 && pairB.a[1] === j1 ? -1 : 1;
      tB = [-pairB.tx * sideB, -pairB.tz * sideB];
    }
    // Wysokość końców: autostrada przelotowa na swoim poziomie nad placem.
    const yA = a.y + (pairA ? LEVEL_HEIGHT[pairA.level]! : 0);
    const yB = b.y + (pairB ? LEVEL_HEIGHT[pairB.level]! : 0);
    const spanOf = (p: ThroughPair | null, ni: number, nj: number) => (p ? (p.a[0] === ni && p.a[1] === nj ? p.spanA : p.spanB) : 0);
    const spanA = spanOf(pairA, i2, j2);
    const spanB = spanOf(pairB, i1, j1);
    // Trzon węzła trąbkowego (autostrada bez pary) kończy się przed węzłem.
    const stemA = kind === 'highway' && LA.stems.some((t) => t.link.i === i2 && t.link.j === j2);
    const stemB = kind === 'highway' && LB.stems.some((t) => t.link.i === i1 && t.link.j === j1);
    // Płaski odcinek przy węźle: plac, płyta mostu albo przejazd pod mostem.
    const flatEnd = (L: NodeLayout, pair: ThroughPair | null, span: number, ri: number, rj: number, stem: boolean) => {
      if (pair) return pair.level > 0 ? span + 6 : 0;
      // Trzon dochodzi do miejsca rozejścia łącznic na wysokości węzła (łącznice wznoszą się nad węzeł).
      if (stem) return STEM_CUT + 40;
      return Math.max(this.junctionRadius(ri, rj) + FLAT_END, L.maxSpan > 0 ? L.maxSpan + 25 : 0);
    };
    const flatA = flatEnd(LA, pairA, spanA, i1, j1, stemA);
    const flatB = flatEnd(LB, pairB, spanB, i2, j2, stemB);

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
      ys[k] = ys[k]! + (yA - y0) * Math.max(0, 1 - s / END_RAMP) + (yB - y1) * Math.max(0, 1 - (length - s) / END_RAMP);
      if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;
    }
    // Przy skrzyżowaniu jezdnia jest płaska na wysokości placu: teren wokół placu
    // jest przycinany do jego wysokości, więc wznosząca się droga by nad nim wisiała.
    limitGrade(ys, ss, spec.maxGrade, yA, yB, flatA, flatB);
    // Ogranicznik zostawia ostre załamania („V” z −10% na +10%). Średnia ruchoma
    // ich nie przekracza limitu (średnia różnic ≤ limit), a zaokrągla profil, więc
    // jazda jest płynna i siatka terenu nie wystaje ponad załamanie jezdni.
    const profile = smooth(ys, PROFILE_ROUNDING);
    profile[0] = yA;
    profile[n - 1] = yB;
    // Próbki nie są rozstawione idealnie równo, więc średnia może minimalnie
    // przekroczyć limit; jedno przejście w każdą stronę to poprawia.
    // Gdy węzły różnią się wysokością bardziej, niż pozwala limit, nadwyżka jest
    // już rozłożona wzdłuż drogi i przejście by przesunęło końce, więc je pomijamy.
    if (Math.abs(yA - yB) < spec.maxGrade * length * 0.9) clampGrade(profile, ss, spec.maxGrade);
    // Płyta mostu jest pozioma: po wygładzeniu wracamy do wysokości poziomu.
    for (let k = 0; k < n; k++) {
      if (pairA && pairA.level > 0 && ss[k]! <= spanA) profile[k] = yA;
      if (pairB && pairB.level > 0 && ss[k]! >= length - spanB) profile[k] = yB;
    }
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

    // Autostrada przelotowa nie kończy się na placu: obie krawędzie stykają się w węźle.
    // Trzon węzła trąbkowego kończy się STEM_CUT m przed węzłem (dalej łącznice).
    const trimA = stemA ? STEM_CUT : pairA ? 0 : this.junctionRadius(i1, j1) * JUNCTION_TRIM;
    const trimB = length - (stemB ? STEM_CUT : pairB ? 0 : this.junctionRadius(i2, j2) * JUNCTION_TRIM);
    // Autostrada bez pary i bez trzonu (jedyna autostrada w węźle) przechodzi przed nim w drogę krajową.
    const endA = kind === 'highway' && !pairA && !stemA;
    const endB = kind === 'highway' && !pairB && !stemB;
    const deckA = pairA && pairA.level > 0 ? spanA : 0;
    const deckB = pairB && pairB.level > 0 ? length - spanB : Infinity;
    return {
      id,
      kind,
      a,
      b,
      routes,
      deckA,
      deckB,
      trimA,
      trimB,
      ...(endA ? { taperA: Math.min(STEM_CUT, length * 0.3) } : {}),
      ...(endB ? { taperB: length - Math.min(STEM_CUT, length * 0.3) } : {}),
      xs: path.xs,
      zs: path.zs,
      ys: profile,
      ss,
      count: n,
      length,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }

  /**
   * Zjazdy i wjazdy węzła (romb): w każdej wolnej ćwiartce pary przelotowej
   * droga odchodzi od zewnętrznego pasa autostrady ok. RAMP_REACH przed
   * węzłem, odsuwa się od niej, schodzi do poziomu terenu i dochodzi do placu
   * po dwusiecznej ćwiartki (pod płytą mostu). Wjazd to lustrzana droga
   * w przeciwnym kierunku.
   */
  private buildRamps(i: number, j: number): RoadEdge[] {
    const L = this.layout(i, j);
    const N = this.grid.node(i, j);
    const R = L.plaza;
    const out: RoadEdge[] = [];
    L.pairs.forEach((p, pi) => {
      for (const slot of p.ramps) {
        const nb = slot.side < 0 ? p.a : p.b;
        const link = this.grid.links(i, j).find((l) => l.i === nb[0] && l.j === nb[1])!;
        const E = this.edge(i, j, nb[0], nb[1], link.kind, link.routes);
        const fromA = E.a.i === i && E.a.j === j;
        const reach = Math.min(RAMP_REACH, E.length * 0.32);
        const rx = -p.tz;
        const rz = p.tx;
        // Punkt autostrady `dist` m od węzła, przesunięty w bok o `lat` po stronie zjazdu.
        const onHighway = (dist: number, lat: number): [number, number] => {
          const q = samplePoint(E, fromA ? dist : E.length - dist);
          let nx = -q.tz;
          let nz = q.tx;
          if (nx * rx + nz * rz < 0) {
            nx = -nx;
            nz = -nz;
          }
          return [q.x + nx * lat * slot.lateral, q.z + nz * lat * slot.lateral];
        };
        const [bx, bz] = rampApproach(p, slot);
        // Koniec zjazdu: skrzyżowanie T na drodze poprzecznej po stronie zjazdu
        // (jak w prawdziwym węźle typu romb), a gdy takiej nie ma, plac w węźle.
        const terminal = this.rampTerminal(i, j, p, slot);
        const pts: [number, number][] = [onHighway(reach, 7.3), onHighway(reach - 110, 19), onHighway(reach - 230, 31)];
        if (terminal) {
          const t = terminal.point;
          // Punkty przy autostradzie liczymy względem jej rzeczywistego przebiegu (para może
          // być wygięta), żeby zjazd nigdy nie wszedł pod nią poza płytą mostu.
          pts.push(onHighway(120, 46), [t.x + p.tx * slot.side * 22, t.z + p.tz * slot.side * 22], [t.x, t.z]);
        } else {
          pts.push(onHighway(95, 40), [N.x + bx * (R + 16), N.z + bz * (R + 16)], [N.x + bx * R * JUNCTION_TRIM, N.z + bz * R * JUNCTION_TRIM]);
        }
        if (!slot.exit) pts.reverse();
        const path = sampleHermite(pts, null, null);
        const n = path.xs.length;
        const ss = new Float64Array(n);
        for (let k = 1; k < n; k++) ss[k] = ss[k - 1]! + sqrtLen(path.xs[k]! - path.xs[k - 1]!, path.zs[k]! - path.zs[k - 1]!);
        const length = ss[n - 1]!;
        const attachS = fromA ? reach : E.length - reach;
        const yHigh = samplePoint(E, attachS).y;
        const yLow = terminal ? terminal.point.y : N.y;
        const y0 = slot.exit ? yHigh : yLow;
        const y1 = slot.exit ? yLow : yHigh;
        // Przy autostradzie zjazd biegnie razem z jej jezdnią, dalej liniowo do placu.
        const ys = new Float64Array(n);
        for (let k = 0; k < n; k++) {
          const lin = y0 + (y1 - y0) * (ss[k]! / length);
          const fromHigh = slot.exit ? ss[k]! : length - ss[k]!;
          const w = Math.max(0, 1 - fromHigh / 140);
          const along = (path.xs[k]! - N.x) * p.tx * slot.side + (path.zs[k]! - N.z) * p.tz * slot.side;
          const hy = samplePoint(E, fromA ? Math.max(0, Math.min(E.length, along)) : E.length - Math.max(0, Math.min(E.length, along))).y;
          ys[k] = w * hy + (1 - w) * lin;
        }
        const spec = ROAD_SPECS.ramp;
        limitGrade(ys, ss, spec.maxGrade, y0, y1, slot.exit ? 0 : 30, slot.exit ? 30 : 0);
        // Inna droga naziemna na drodze zjazdu: przejazd mostem (stożek wokół przecięcia),
        // a gdy most się nie mieści, zjazdu w tej ćwiartce nie ma (bez skrzyżowania w poziomie).
        const others = L.ground
          .filter((l) => l.kind !== 'highway')
          .map((l) => this.edge(i, j, l.i, l.j, l.kind, l.routes))
          .filter((e) => !terminal || e.id !== terminal.edge.id);
        const bridges: [number, number][] = [];
        let blocked = false;
        for (const c of crossingsOf(path.xs, path.zs, ss, others)) {
          // Przecięcia na samym placu (koniec zjazdu w węźle) nie liczymy.
          const fromPlaza = terminal ? Infinity : slot.exit ? length - c.s : c.s;
          if (fromPlaza < R + 20) continue;
          const need = c.y + BRIDGE_CLEARANCE;
          for (let k = 0; k < n; k++) ys[k] = Math.max(ys[k]!, need - spec.maxGrade * Math.abs(ss[k]! - c.s));
          const w = (c.half + 4) / Math.max(c.sin, 0.35) + 3;
          bridges.push([c.s - w, c.s + w]);
          if (ys[0]! > y0 + 0.05 || ys[n - 1]! > y1 + 0.05) blocked = true;
        }
        if (blocked) continue;
        const profile = smooth(ys, PROFILE_ROUNDING);
        profile[0] = y0;
        profile[n - 1] = y1;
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
        const highEnd: RegionNode = { i: NaN, j: NaN, x: slot.exit ? path.xs[0]! : path.xs[n - 1]!, z: slot.exit ? path.zs[0]! : path.zs[n - 1]!, y: yHigh };
        const lowEnd: RegionNode = terminal
          ? { i: NaN, j: NaN, x: terminal.point.x, z: terminal.point.z, y: terminal.point.y }
          : N;
        const roadHalf = terminal ? ROAD_SPECS[terminal.edge.kind].halfWidth : 0;
        // Kierunek jazdy autostradą w miejscu styku: od węzła (wjazd) albo do węzła (zjazd).
        const awayFromNode: 1 | -1 = fromA ? 1 : -1;
        out.push({
          id: `ramp:${i},${j}:${pi}:${slot.side}${slot.lateral}`,
          kind: 'ramp',
          a: slot.exit ? highEnd : lowEnd,
          b: slot.exit ? lowEnd : highEnd,
          routes: E.routes,
          deckA: 0,
          deckB: Infinity,
          ramp: {
            i,
            j,
            exit: slot.exit,
            highway: E,
            attachS,
            reach,
            highwayDir: slot.exit ? (-awayFromNode as 1 | -1) : awayFromNode,
            road: terminal ? { edge: terminal.edge, s: terminal.s } : null,
          },
          bridges: bridges.length > 0 ? bridges : undefined,
          // Pierwsze metry zjazdu (i ostatnie wjazdu) leżą na poboczu autostrady;
          // przy drodze poprzecznej jezdnia zjazdu zaczyna się od jej krawędzi.
          trimA: slot.exit ? 45 : roadHalf,
          trimB: slot.exit ? length - roadHalf : length - 45,
          ...(terminal ? (slot.exit ? { capB: { edge: terminal.edge, half: roadHalf } } : { capA: { edge: terminal.edge, half: roadHalf } }) : {}),
          xs: path.xs,
          zs: path.zs,
          ys: profile,
          ss,
          count: n,
          length,
          minX,
          maxX,
          minZ,
          maxZ,
        });
      }
    });
    return out;
  }


  /**
   * Łącznice autostrada–autostrada w węźle (i, j): z każdego ramienia
   * autostrady (wjazd do węzła) na każde ramię innej autostrady (wyjazd).
   * Skręt w prawo to łącznica w klinie między ramionami; skręt w lewo to
   * pętla (jak w węźle typu koniczyna) w klinie po prawej stronie ramienia
   * wjazdowego, dość daleko od autostrad, żeby ich nie dotknąć.
   */
  private buildConnectors(i: number, j: number, ramps: readonly RoadEdge[]): RoadEdge[] {
    const L = this.layout(i, j);
    const N = this.grid.node(i, j);
    const hwLinks = this.grid.links(i, j).filter((l) => l.kind === 'highway');
    if (hwLinks.length < 3) return [];
    // Drogi naziemne węzła i zjazdy: łącznica przechodzi nad nimi mostem.
    const under = [...L.ground.filter((l) => l.kind !== 'highway').map((l) => this.edge(i, j, l.i, l.j, l.kind, l.routes)), ...ramps];
    const arms = hwLinks.map((l) => {
        const e = this.edge(i, j, l.i, l.j, l.kind, l.routes);
        const fromA = e.a.i === i && e.a.j === j;
        const q = samplePoint(e, fromA ? Math.min(e.length, 200) : Math.max(0, e.length - 200));
        const dx = q.x - N.x;
        const dz = q.z - N.z;
        const len = Math.sqrt(dx * dx + dz * dz) || 1;
      return { l, e, fromA, dx: dx / len, dz: dz / len, pair: pairOf(L, l.i, l.j) };
    });
    const out: RoadEdge[] = [];
    // Punkt na autostradzie ramienia `a`, `dist` m od węzła, `lat` m w prawo od kierunku jazdy `away` (od węzła: +1).
    const onArm = (a: (typeof arms)[number], dist: number, lat: number, away: 1 | -1): [number, number, number] => {
      const s = a.fromA ? dist : a.e.length - dist;
      const q = samplePoint(a.e, Math.max(0, Math.min(a.e.length, s)));
      // Kierunek od węzła wzdłuż ramienia.
      const tx = a.fromA ? q.tx : -q.tx;
      const tz = a.fromA ? q.tz : -q.tz;
      // Prawa strona kierunku jazdy (tx, tz)·away to (−tz, tx)·away.
      return [q.x - tz * away * lat, q.z + tx * away * lat, q.y];
    };
    type Arm = (typeof arms)[number];
    /** Koniec łącznicy na autostradzie: ramię, odległość od węzła, kierunek jazdy (−1: do węzła, +1: od węzła). */
    interface End {
      arm: Arm;
      dist: number;
      away: 1 | -1;
    }
    const partner = (a: Arm) => arms.find((b) => b !== a && a.pair !== null && b.pair === a.pair) ?? null;
    /** Para przelotowa, do której prowadzi trzon węzła trąbkowego (null, gdy ramię nie jest trzonem). */
    const stemPair = (a: Arm): ThroughPair | null => {
      const t = L.stems.find((st) => st.link.i === a.l.i && st.link.j === a.l.j);
      return t ? L.pairs[t.pair]! : null;
    };
    // Autostrady przelotowe i plac: łącznice węzła trąbkowego przechodzą nad nimi.
    const through = arms.filter((a) => a.pair !== null).map((a) => a.e);
    // Promień placu z zapasem na rondo (wyspa do 12 m + jezdnia okrężna; junctionGeometry.ts).
    const plazaR = L.plaza > 0 ? Math.max(L.plaza, 20) : 0;
    // Nad placem i płytami mostów w węźle łącznica biegnie po moście.
    const deckR = Math.max(L.maxSpan, plazaR + 40) + 30;
    const R = 65;
    /** Środek pętli w ćwiartce między kierunkami (ax, az) i (bx, bz) wychodzącymi z węzła. */
    const loopCenter = (ax: number, az: number, bx: number, bz: number): { C: [number, number]; along: number } => {
      const cos = ax * bx + az * bz;
      const sinHalf = Math.sqrt(Math.max(0, (1 - cos) / 2));
      const cosHalf = Math.sqrt(Math.max(0, (1 + cos) / 2));
      const dist = Math.min(280, (R + 48) / Math.max(sinHalf, 0.3));
      let cx = ax + bx;
      let cz = az + bz;
      const cl = Math.sqrt(cx * cx + cz * cz) || 1;
      cx /= cl;
      cz /= cl;
      return { C: [N.x + cx * dist, N.z + cz * dist], along: dist * cosHalf };
    };
    /** Pięć punktów pętli (5 × 45°) wokół C, zaczynając od kierunku jazdy e0 → e1. */
    const loopPoints = (C: [number, number], e0: [number, number, number], e1: [number, number, number]): [number, number][] => {
      let ux = e1[0] - C[0];
      let uz = e1[1] - C[1];
      const ul = Math.sqrt(ux * ux + uz * uz) || 1;
      ux /= ul;
      uz /= ul;
      // Kierunek obrotu: pierwszy krok po okręgu kontynuuje jazdę od e0 do e1.
      const sense = -uz * (e1[0] - e0[0]) + ux * (e1[1] - e0[1]) > 0 ? 1 : -1;
      const out: [number, number][] = [];
      for (let k = 1; k <= 5; k++) {
        // Obrót o 45°: (u + u⊥)·√½, bez funkcji trygonometrycznych.
        const px = -uz * sense;
        const pz = ux * sense;
        const nx = (ux + px) * Math.SQRT1_2;
        const nz = (uz + pz) * Math.SQRT1_2;
        ux = nx;
        uz = nz;
        out.push([C[0] + ux * R, C[1] + uz * R]);
      }
      return out;
    };
    for (const X of arms) {
      for (const Y of arms) {
        if (X === Y || (X.pair && X.pair === Y.pair)) continue;
        const stemX = stemPair(X);
        const stemY = stemPair(Y);
        // Trzon łączy się tylko ze swoją parą (dalej jej łącznicami).
        if ((stemX && Y.pair !== stemX) || (stemY && X.pair !== stemY) || (stemX && stemY)) continue;
        if (X.e.length < 1000 || Y.e.length < 1000) continue;
        // Skręt w prawo: Y leży po prawej stronie jazdy do węzła (kierunek −dX).
        const right = Y.dx * X.dz + Y.dz * -X.dx > 0;
        let S: End;
        let T: End;
        const middle: [number, number][] = [];
        // Łącznica węzła trąbkowego zaczyna się (albo kończy) jako przedłużenie jezdni trzonu.
        let stemStart = false;
        let stemEnd = false;
        let tee = false;
        if (right) {
          // Łącznica zewnętrzna w klinie między X a Y, z dala od pętli.
          S = { arm: X, dist: Math.min(RAMP_REACH, X.e.length * 0.32), away: -1 };
          T = { arm: Y, dist: Math.min(RAMP_REACH, Y.e.length * 0.32), away: 1 };
          const bx = X.dx + Y.dx;
          const bz = X.dz + Y.dz;
          const bl = Math.sqrt(bx * bx + bz * bz) || 1;
          middle.push([N.x + (bx / bl) * 300, N.z + (bz / bl) * 300]);
        } else if (stemX) {
          // Trzon → autostrada po lewej (węzeł trąbkowy): jezdnia trzonu biegnie dalej
          // prosto, mostem nad autostradą przelotową i placem, potem skręca w lewo
          // szerokim łukiem wokół pętli i włącza się do autostrady Y za węzłem.
          tee = true;
          stemStart = true;
          const ux = X.dx;
          const uz = X.dz;
          // Prawa strona jazdy do węzła (kierunek −u).
          const rx = uz;
          const rz = -ux;
          const lc = loopCenter(Y.dx, Y.dz, -ux, -uz);
          const far = lc.along + R + 70;
          S = { arm: X, dist: STEM_CUT, away: -1 };
          T = { arm: Y, dist: lc.along + R + 330, away: 1 };
          const cx = lc.C[0] - N.x;
          const cz = lc.C[1] - N.z;
          const cl = Math.sqrt(cx * cx + cz * cz) || 1;
          const side = onArm(Y, lc.along + R + 120, 45, 1);
          middle.push(
            [N.x + ux * 60 + rx * 8, N.z + uz * 60 + rz * 8],
            [N.x - ux * 60 + rx * 8, N.z - uz * 60 + rz * 8],
            [N.x - ux * far + rx * 8, N.z - uz * far + rz * 8],
            [lc.C[0] + (cx / cl) * (R + 95), lc.C[1] + (cz / cl) * (R + 95)],
            [side[0], side[1]],
          );
        } else if (stemY) {
          // Autostrada X → trzon (lewy skręt): przez węzeł na ramię Xp, zjazd w prawo
          // i pętla w ćwiartce między Xp a przedłużeniem trzonu, dalej prosto mostem
          // nad autostradą i placem na jezdnię trzonu.
          const Xp = partner(X);
          if (!Xp) continue;
          tee = true;
          stemEnd = true;
          const ux = Y.dx;
          const uz = Y.dz;
          // Prawa strona jazdy od węzła wzdłuż trzonu (kierunek +u).
          const rx = -uz;
          const rz = ux;
          S = { arm: Xp, dist: 150, away: 1 };
          T = { arm: Y, dist: STEM_CUT, away: 1 };
          const lc = loopCenter(Xp.dx, Xp.dz, -ux, -uz);
          middle.push(...loopPoints(lc.C, onArm(Xp, 150, 7.3, 1), onArm(Xp, 240, 22, 1)));
          middle.push(
            [N.x - ux * 120 + rx * 8, N.z - uz * 120 + rz * 8],
            [N.x - ux * 40 + rx * 8, N.z - uz * 40 + rz * 8],
            [N.x + ux * 60 + rx * 8, N.z + uz * 60 + rz * 8],
          );
        } else {
          // Skręt w lewo jak w koniczynie: za węzłem zjazd w prawo z autostrady X
          // (ramię przelotowe Xp), pętla 270° w ćwiartce między Xp a Yp i włączenie
          // do autostrady Y przed węzłem (ramię Yp), dalej przez węzeł na Y.
          const Xp = partner(X);
          const Yp = partner(Y);
          if (!Xp || !Yp) continue;
          S = { arm: Xp, dist: 150, away: 1 };
          T = { arm: Yp, dist: 150, away: -1 };
          const lc = loopCenter(Xp.dx, Xp.dz, Yp.dx, Yp.dz);
          middle.push(...loopPoints(lc.C, onArm(Xp, 150, 7.3, 1), onArm(Xp, 240, 22, 1)));
        }
        // Jezdnia trzonu przechodzi w łącznicę na środku pasa ruchu (6 m od osi).
        const start = onArm(S.arm, S.dist, stemStart ? 6 : 7.3, S.away);
        // Drugi punkt: 130 m dalej w kierunku jazdy po autostradzie źródłowej.
        const second = stemStart
          ? onArm(S.arm, S.dist - 110, 7, S.away)
          : onArm(S.arm, S.dist + (S.away === -1 ? -130 : 90), S.away === -1 ? 24 : 22, S.away);
        const end = onArm(T.arm, T.dist, stemEnd ? 6 : 7.3, T.away);
        const before = stemEnd
          ? onArm(T.arm, T.dist - 110, 7, T.away)
          : onArm(T.arm, T.dist + (T.away === 1 ? -130 : 90), T.away === 1 ? 24 : 22, T.away);
        const pts: [number, number][] = [[start[0], start[1]], [second[0], second[1]], ...middle, [before[0], before[1]], [end[0], end[1]]];
        const reachX = S.dist;
        const reachY = T.dist;
        const srcY = (s: number) => onArm(S.arm, Math.max(0, S.dist + (S.away === -1 ? -s : s)), 0, S.away)[2];
        const dstY = (sBack: number) => onArm(T.arm, Math.max(0, T.dist + (T.away === 1 ? -sBack : sBack)), 0, T.away)[2];
        const path = sampleHermite(pts, null, null);
        const n = path.xs.length;
        const ss = new Float64Array(n);
        for (let k = 1; k < n; k++) ss[k] = ss[k - 1]! + sqrtLen(path.xs[k]! - path.xs[k - 1]!, path.zs[k]! - path.zs[k - 1]!);
        const length = ss[n - 1]!;
        const y0 = start[2];
        const y1 = end[2];
        const ys = new Float64Array(n);
        for (let k = 0; k < n; k++) {
          // Na pierwszych i ostatnich 140 m łącznica biegnie przy jezdni autostrady (jej wysokość).
          const lin = y0 + (y1 - y0) * (ss[k]! / length);
          const w0 = Math.max(0, 1 - ss[k]! / 140);
          const w1 = Math.max(0, 1 - (length - ss[k]!) / 140);
          const yX = srcY(ss[k]!);
          const yY = dstY(length - ss[k]!);
          ys[k] = lin * (1 - w0 - w1) + yX * w0 + yY * w1;
        }
        limitGrade(ys, ss, ROAD_SPECS.ramp.maxGrade, y0, y1, 0, 0);
        // Nad drogą naziemną łącznica wznosi się na most (stożek o nachyleniu łącznicy wokół przecięcia).
        const bridges: [number, number][] = [];
        const grade = ROAD_SPECS.ramp.maxGrade;
        const crossings = crossingsOf(path.xs, path.zs, ss, tee ? [...under, ...through] : under);
        if (tee) {
          // Plac w węźle (nie jest drogą, więc dodajemy go osobno) i most nad całym środkiem węzła.
          let kMin = 0;
          let dMin = Infinity;
          for (let k = 0; k < n; k++) {
            const d = sqrtLen(path.xs[k]! - N.x, path.zs[k]! - N.z);
            if (d < dMin) {
              dMin = d;
              kMin = k;
            }
          }
          if (plazaR > 0 && dMin < plazaR + 10) crossings.push({ s: ss[kMin]!, y: N.y, half: plazaR, sin: 1 });
        }
        for (const c of crossings) {
          const need = c.y + BRIDGE_CLEARANCE;
          for (let k = 0; k < n; k++) ys[k] = Math.max(ys[k]!, need - grade * Math.abs(ss[k]! - c.s));
          const w = (c.half + 4) / Math.max(c.sin, 0.35) + 3;
          bridges.push([c.s - w, c.s + w]);
        }
        // Gdy most nie mieści się między końcami (przecięcie tuż przy autostradzie), łącznicy nie ma.
        if (ys[0]! > y0 + 0.05 || ys[n - 1]! > y1 + 0.05) continue;
        const profile = smooth(ys, PROFILE_ROUNDING);
        profile[0] = y0;
        profile[n - 1] = y1;
        for (let k = 0; k < n; k++) if (profile[k]! < MIN_ROAD_Y) profile[k] = MIN_ROAD_Y;
        if (tee) {
          // Nad środkiem węzła (plac, płyty mostów, drogi naziemne) łącznica biegnie po
          // moście wszędzie tam, gdzie jest wyraźnie nad terenem: bez nasypu w mieście.
          let s0 = Infinity;
          let s1 = -Infinity;
          for (let k = 0; k < n; k++) {
            const d = sqrtLen(path.xs[k]! - N.x, path.zs[k]! - N.z);
            if (d < deckR && profile[k]! - this.terrain.heightAt(path.xs[k]!, path.zs[k]!) > 3) {
              s0 = Math.min(s0, ss[k]!);
              s1 = Math.max(s1, ss[k]!);
            }
          }
          if (s1 > s0) bridges.push([s0, s1]);
        }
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
        const attachX = S.arm.fromA ? reachX : S.arm.e.length - reachX;
        const attachY = T.arm.fromA ? reachY : T.arm.e.length - reachY;
        const dirOn = (e: End): 1 | -1 => ((e.arm.fromA ? 1 : -1) * e.away) as 1 | -1;
        out.push({
          id: `link:${i},${j}:${X.l.i},${X.l.j}>${Y.l.i},${Y.l.j}`,
          kind: 'ramp',
          a: { i: NaN, j: NaN, x: path.xs[0]!, z: path.zs[0]!, y: y0 },
          b: { i: NaN, j: NaN, x: path.xs[n - 1]!, z: path.zs[n - 1]!, y: y1 },
          routes: T.arm.e.routes,
          deckA: 0,
          deckB: Infinity,
          bridges: bridges.length > 0 ? bridges : undefined,
          ramp: {
            i,
            j,
            exit: true,
            highway: S.arm.e,
            attachS: attachX,
            reach: reachX,
            highwayDir: dirOn(S),
            road: null,
            target: { highway: T.arm.e, attachS: attachY, dir: dirOn(T) },
          },
          trimA: stemStart ? 0 : 45,
          trimB: stemEnd ? length : length - 45,
          xs: path.xs,
          zs: path.zs,
          ys: profile,
          ss,
          count: n,
          length,
          minX,
          maxX,
          minZ,
          maxZ,
        });
      }
    }
    return out;
  }

  /**
   * Droga naziemna, na której kończy się zjazd w ćwiartce `slot` pary p:
   * najbardziej poprzeczna do autostrady po stronie zjazdu. Punkt styku leży
   * kawałek za placem skrzyżowania, wysokość to wysokość tej drogi.
   */
  private rampTerminal(i: number, j: number, p: ThroughPair, slot: { side: -1 | 1; lateral: -1 | 1 }) {
    const L = this.layout(i, j);
    const N = this.grid.node(i, j);
    const rx = -p.tz;
    const rz = p.tx;
    let best: { edge: RoadEdge; s: number; score: number } | null = null;
    for (const l of L.ground) {
      if (l.kind === 'highway') continue;
      const e = this.edge(i, j, l.i, l.j, l.kind, l.routes);
      const fromA = e.a.i === i && e.a.j === j;
      const dist = Math.min(e.length * 0.3, L.plaza + 58);
      const s = fromA ? dist : e.length - dist;
      const q = samplePoint(e, s);
      const dx = q.x - N.x;
      const dz = q.z - N.z;
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      const lat = ((dx * rx + dz * rz) / len) * slot.lateral;
      if (lat < 0.5) continue;
      const score = lat - Math.abs((dx * p.tx + dz * p.tz) / len) * 0.1;
      if (!best || score > best.score) best = { edge: e, s, score };
    }
    if (!best) return null;
    return { edge: best.edge, s: best.s, point: samplePoint(best.edge, best.s) };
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

/** Punkt osi drogi w odległości s od początku: położenie, wysokość i kierunek (a → b). */
export function samplePoint(e: RoadEdge, s: number): { x: number; z: number; y: number; tx: number; tz: number } {
  let lo = 0;
  let hi = e.count - 1;
  if (s <= 0) hi = 1;
  else if (s >= e.length) lo = e.count - 2;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (e.ss[mid]! <= s) lo = mid;
      else hi = mid;
    }
  }
  const span = e.ss[hi]! - e.ss[lo]!;
  const t = span > 0 ? Math.max(0, Math.min(1, (s - e.ss[lo]!) / span)) : 0;
  const dx = e.xs[hi]! - e.xs[lo]!;
  const dz = e.zs[hi]! - e.zs[lo]!;
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  return { x: e.xs[lo]! + dx * t, z: e.zs[lo]! + dz * t, y: e.ys[lo]! + (e.ys[hi]! - e.ys[lo]!) * t, tx: dx / len, tz: dz / len };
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
