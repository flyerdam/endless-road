import { BoundedCache } from '../core/cache';
import { REGION_SIZE } from './constants';
import { EDGE_REACH, MIN_ROAD_Y, RegionGrid, segmentRectDist2, type LinkKind, type RegionNode } from './regions';
import { MAX_ROUTE_DEVIATION, ROUTING, routeEdge, type Chord } from './edgeRouting';
import { computeLayout, LEVEL_HEIGHT, pairOf, RAMP_REACH, rampApproach, type NodeLayout, type ThroughPair } from './junctions';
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
    halfWidth: 3.5,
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
  /** Dla zjazdów: węzeł, autostrada, do której prowadzą, i miejsce styku z nią. */
  ramp?: RampInfo;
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
    return this.rampCache.getOrCreate(`${i},${j}`, () => this.buildRamps(i, j));
  }

  /**
   * Gdzie można pojechać po dojechaniu drogą `from` (w kierunku dir) do jej
   * końca. Z autostrady przelotowej: dalej autostradą albo zjazdem (z
   * wyprzedzeniem). Z placu: drogami naziemnymi albo wjazdami na autostradę.
   * Z wjazdu: autostradą od miejsca styku.
   */
  next(from: RoadEdge, dir: 1 | -1): Continuation[] {
    const end = dir === 1 ? from.b : from.a;
    if (from.ramp && !from.ramp.exit && dir === 1) {
      const r = from.ramp;
      return [{ edge: r.highway, dir: r.highwayDir, startS: r.attachS, branch: 0 }];
    }
    if (!Number.isFinite(end.i)) return [];
    const { i, j } = end;
    const L = this.layout(i, j);
    const away = (e: RoadEdge): 1 | -1 => (e.a.i === i && e.a.j === j ? 1 : -1);
    const startOf = (e: RoadEdge, d: 1 | -1) => (d === 1 ? 0 : e.length);
    if (from.kind === 'highway') {
      const other = from.a.i === i && from.a.j === j ? from.b : from.a;
      const p = pairOf(L, other.i, other.j);
      if (p) {
        const fromSideA = p.a[0] === other.i && p.a[1] === other.j;
        const nb = fromSideA ? p.b : p.a;
        const link = this.grid.links(i, j).find((l) => l.i === nb[0] && l.j === nb[1])!;
        const e2 = this.edge(i, j, nb[0], nb[1], link.kind, link.routes);
        const out: Continuation[] = [{ edge: e2, dir: away(e2), startS: startOf(e2, away(e2)), branch: 0 }];
        for (const r of this.rampsOf(i, j)) {
          const info = r.ramp!;
          if (info.exit && info.highway.id === from.id) out.push({ edge: r, dir: 1, startS: 0, branch: info.reach });
        }
        return out;
      }
    }
    const out: Continuation[] = [];
    for (const l of L.ground) {
      const e = this.edge(i, j, l.i, l.j, l.kind, l.routes);
      if (e.id === from.id && L.ground.length > 1) continue;
      out.push({ edge: e, dir: away(e), startS: startOf(e, away(e)), branch: 0 });
    }
    for (const r of this.rampsOf(i, j)) if (!r.ramp!.exit) out.push({ edge: r, dir: 1, startS: 0, branch: 0 });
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
          if (!this.layout(i, j).pairs.some((pr) => pr.ramps.length > 0)) continue;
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
    // Płaski odcinek przy węźle: plac, płyta mostu albo przejazd pod mostem.
    const flatEnd = (L: NodeLayout, pair: ThroughPair | null, span: number, ri: number, rj: number) => {
      if (pair) return pair.level > 0 ? span + 6 : 0;
      return Math.max(this.junctionRadius(ri, rj) + FLAT_END, L.maxSpan > 0 ? L.maxSpan + 25 : 0);
    };
    const flatA = flatEnd(LA, pairA, spanA, i1, j1);
    const flatB = flatEnd(LB, pairB, spanB, i2, j2);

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
    const trimA = pairA ? 0 : this.junctionRadius(i1, j1) * JUNCTION_TRIM;
    const trimB = length - (pairB ? 0 : this.junctionRadius(i2, j2) * JUNCTION_TRIM);
    const deckA = pairA && pairA.level > 0 ? spanA : 0;
    const deckB = pairB && pairB.level > 0 ? length - spanB : Infinity;
    return { id, kind, a, b, routes, deckA, deckB, trimA, trimB, xs: path.xs, zs: path.zs, ys: profile, ss, count: n, length, minX, maxX, minZ, maxZ };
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
        const local = (along: number, lat: number): [number, number] => [
          N.x + p.tx * along * slot.side + rx * lat * slot.lateral,
          N.z + p.tz * along * slot.side + rz * lat * slot.lateral,
        ];
        const [bx, bz] = rampApproach(p, slot);
        const pts: [number, number][] = [
          onHighway(reach, 7.3),
          onHighway(reach - 110, 19),
          onHighway(reach - 230, 31),
          local(95, 40),
          [N.x + bx * (R + 16), N.z + bz * (R + 16)],
          [N.x + bx * R * JUNCTION_TRIM, N.z + bz * R * JUNCTION_TRIM],
        ];
        if (!slot.exit) pts.reverse();
        const path = sampleHermite(pts, null, null);
        const n = path.xs.length;
        const ss = new Float64Array(n);
        for (let k = 1; k < n; k++) ss[k] = ss[k - 1]! + sqrtLen(path.xs[k]! - path.xs[k - 1]!, path.zs[k]! - path.zs[k - 1]!);
        const length = ss[n - 1]!;
        const attachS = fromA ? reach : E.length - reach;
        const yHigh = samplePoint(E, attachS).y;
        const y0 = slot.exit ? yHigh : N.y;
        const y1 = slot.exit ? N.y : yHigh;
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
        // Kierunek jazdy autostradą w miejscu styku: od węzła (wjazd) albo do węzła (zjazd).
        const awayFromNode: 1 | -1 = fromA ? 1 : -1;
        out.push({
          id: `ramp:${i},${j}:${pi}:${slot.side}${slot.lateral}`,
          kind: 'ramp',
          a: slot.exit ? highEnd : N,
          b: slot.exit ? N : highEnd,
          routes: E.routes,
          deckA: 0,
          deckB: Infinity,
          ramp: { i, j, exit: slot.exit, highway: E, attachS, reach, highwayDir: slot.exit ? (-awayFromNode as 1 | -1) : awayFromNode },
          // Pierwsze metry zjazdu (i ostatnie wjazdu) leżą na poboczu autostrady.
          trimA: slot.exit ? 45 : 0,
          trimB: slot.exit ? length : length - 45,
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
