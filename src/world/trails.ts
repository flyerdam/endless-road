import { BoundedCache } from '../core/cache';
import { hashN, hashString, subSeed } from '../core/hash';
import { Rng } from '../core/prng';
import { REGION_SIZE } from './constants';
import { MIN_ROAD_Y, type RegionNode } from './regions';
import { clampGrade, inTunnel, onDeck, halfWidthOf, ROAD_SPECS, sampleHermite, SAMPLE_SPACING, smooth, type RoadEdge, type RoadNetwork } from './roads';
import { pointAt, type Settlement, type SettlementLayer } from './settlements';
import { placePuddles } from './puddles';
import { routeLattice } from './trailRouting';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Trasy terenowe: gęsta sieć gruntowych dróg leśnych i górskich. Pnie odchodzą z pobocza dróg
 * regionalnych i krajowych (co kilkaset metrów, na przemian po obu stronach), a od nich odgałęziają
 * się kolejne trasy. Każda prowadzi w stronę celu (wysokiego albo leśnego miejsca), omija inne
 * drogi, osady i wodę, a kończy się przy celu, na ślepym końcu albo gdy dalej nie da się jechać.
 *
 * Determinizm: trasy należą do komórki (regionu), w której się zaczynają, i nie wychodzą z niej
 * (z zapasem CELL_INSET od granicy). Trasy sąsiednich komórek nie mogą się więc spotkać, a w obrębie
 * komórki budujemy je po kolei w stałej kolejności — wynik nie zależy od kolejności ładowania.
 *
 * Trasy nie należą do grafu sieci, więc cruise ich nie wybiera. Są tylko w roadsAround:
 * stąd trafiają do wysokości terenu, geometrii, kolizji i nawierzchni (gruntowa).
 */

/** Odstęp kandydatów na pień wzdłuż drogi-gospodarza (m) i szansa, że w danym miejscu coś odchodzi. */
const ROOT_SPACING = 380;
const ROOT_CHANCE = 0.75;
/** Pień nie odchodzi bliżej niż tyle od końca drogi-gospodarza (plac skrzyżowania, wloty) (m). */
const ROOT_END_GAP = 200;
/** Próby odgałęzień od gotowych tras na komórkę. */
const BRANCH_TRIES = 48;
/** Odgałęzienie odchodzi co najmniej tyle od początku trasy-rodzica i od jej końca (m). */
const BRANCH_FROM = 100;
const BRANCH_TO_END = 60;
/**
 * Magistrale: długie trasy przez pustki, w komórkach TRUNK_REGIONS × TRUNK_REGIONS regionów
 * (powstają przed trasami regionów, które je omijają i od nich odchodzą).
 */
const TRUNK_REGIONS = 2;
/** Kandydaci na końce magistral co tyle metrów wzdłuż dróg i wcześniejszych magistral. */
const TRUNK_SPACING = 300;
/** Długość cięciwy magistrali (m). */
const TRUNK_MIN_CHORD = 1200;
const TRUNK_MAX_CHORD = 5500;
/**
 * Cięciwa magistrali musi wejść w pustkę na co najmniej VOID_MIN od dróg i osad (m), a poza
 * odcinkami VOID_END przy końcach nie zbliżać się do nich na mniej niż VOID_CROSS (nie przecina
 * innej drogi).
 */
const VOID_MIN = 600;
const VOID_END = 250;
const VOID_CROSS = 150;
/** Głębsza pustka bez połączenia dostaje ślepą magistralę (m), najwyżej DEAD_TRIES prób. */
const VOID_DEAD = 800;
const DEAD_TRIES = 6;
/** Ślepa magistrala celuje w pustkę co najmniej tyle od granicy komórki (m). */
const VOID_EDGE = 500;
/** Najwięcej prób połączeń przez pustki na komórkę (każda to jedno wyszukiwanie A*). */
const TRUNK_TRIES = 20;
/** Najwięcej magistral na komórkę i najkrótsza magistrala, która nie dojechała do drogi (m). */
const TRUNK_MAX = 12;
const TRUNK_DEAD_MIN = 600;
/** Bliżej celu niż ARRIVE (m) drogę docelową mierzymy ciasno (trasa może na nią wjechać). */
const ARRIVE = 150;
/** Prosty wyjazd magistrali z pobocza i wjazd na pobocze drogi docelowej (m). */
const LEAVE_STRAIGHT = 40;
/** Siatka A* magistral: odstęp węzłów (m), zapas obszaru wokół cięciwy (m), limit rozwinięć. */
const LATTICE_STEP = 40;
const TRUNK_CORRIDOR = 600;
const LATTICE_EXPAND = 12000;
/** Krok mapy odległości od dróg (m). */
const DF_STEP = 100;
/** Długość trasy (m): pnie co najmniej TRAIL_MIN, odgałęzienia BRANCH_MIN, nie dłużej niż MAX. */
const TRAIL_MIN = 400;
const BRANCH_MIN = 250;
const TRAIL_MAX = 2200;
/** Krok prowadzenia (m). */
const STEP = 20;
/** Największe nachylenie trasy (0,2 = 20%). */
const MAX_GRADE = 0.2;
/** Odstęp od dróg sieci i ulic osad, od innych tras oraz od osad (m). */
const ROAD_CLEARANCE = 40;
const TRAIL_CLEARANCE = 45;
const SETTLEMENT_CLEARANCE = 60;
/**
 * Odstęp tras od granicy komórki (m). Trasy sąsiednich komórek dzieli więc co najmniej
 * 2 × CELL_INSET, więcej niż zasięg jezdni gruntowej ze skarpą.
 */
const CELL_INSET = 30;
/**
 * Bliżej granicy komórki niż BORDER_NEAR trasa płaci (jak przy innych drogach), a cel leży co
 * najmniej tyle od granicy: inaczej trasa dochodzi do granicy i sunie wzdłuż niej prosto.
 */
const BORDER_NEAR = 150;
/**
 * Pierwsze metry trasy wyjeżdżają z pobocza drogi-gospodarza: przez ten odcinek wystarcza
 * mały odstęp od jej osi (m). Dłuższy niż wymuszony odjazd (FORCE_STEPS × STEP), żeby trasa
 * nie mogła potem biec tuż obok gospodarza.
 */
const LEAVE_HOST = 70;
/**
 * Trasa nie zbliża się do własnego wcześniejszego odcinka bliżej niż SELF_CLEAR (m). Inaczej dwie
 * części tej samej drogi leżą w zasięgu tej samej jezdni i teren między nimi „skacze” między ich
 * wysokościami (zasłania to ścianka jezdni). Ostatnie odcinki (wokół bieżącego punktu) pomijamy.
 */
const SELF_CLEAR = 24;
/** Zbliżenie do własnego wcześniejszego odcinka na mniej niż SELF_NEAR kosztuje (jak NEAR_COST). */
const SELF_NEAR = 90;
/** Pierwsze kroki odchodzą prostopadle od gospodarza: cosinus największego odchylenia od normalnej. */
const FORCE_STEPS = 3;
const FORCE_COS = 0.75;
/** Cel leży po stronie wyjazdu: cosinus największego odchylenia kierunku do celu od normalnej. */
const GOAL_COS = 0.35;
/** Najostrzejszy skręt między kolejnymi krokami: 45° (cosinus). Ostrzejszy daje pętlę w splajnie. */
const TURN_COS = 0.7071;
/** Gdy trasa wraca w pobliże siebie (po co najmniej LOOP_GAP metrach trasy), odrzucamy ją (m). */
const LOOP_GAP = 20;
const LOOP_CLEAR = 12;
/**
 * Krok bliżej niż NEAR_SCALE × odstęp od przeszkody kosztuje do NEAR_COST (tym więcej, im bliżej):
 * trasa może przejść obok drogi czy innej trasy, ale odsuwa się od niej zamiast biec wzdłuż na
 * granicy odstępu (dwie równoległe nitki).
 */
const NEAR_SCALE = 2;
const NEAR_COST = 3;
/** Promień (w próbkach) zaokrąglenia załamań profilu, jak przy drogach sieci. */
const PROFILE_ROUNDING = 3;
/** Bok kubełka siatki przeszkód (m): większy niż największy odstęp od drogi razy NEAR_SCALE. */
const GRID = 112;
/** Margines wokół regionu, w którym trasa jeszcze „wchodzi” w okno (m). */
const WINDOW_MARGIN = 400;
const TRAIL_HALF = ROAD_SPECS.local.halfWidth;

/**
 * 16 kierunków jednostkowych (x, z). Stałe, bo generator nie może używać Math.sin/cos
 * (ich ostatni bit różni się między silnikami JS).
 */
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.9238795325, 0.3826834324],
  [0.7071067812, 0.7071067812],
  [0.3826834324, 0.9238795325],
  [0, 1],
  [-0.3826834324, 0.9238795325],
  [-0.7071067812, 0.7071067812],
  [-0.9238795325, 0.3826834324],
  [-1, 0],
  [-0.9238795325, -0.3826834324],
  [-0.7071067812, -0.7071067812],
  [-0.3826834324, -0.9238795325],
  [0, -1],
  [0.3826834324, -0.9238795325],
  [0.7071067812, -0.7071067812],
  [0.9238795325, -0.3826834324],
];

/** Kwadrat odległości punktu (px, pz) od odcinka AB. */
function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px;
  const ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

/** 0 od soft wzwyż, rośnie liniowo do 1 przy hard (kara za bliskość). */
function ramp(d: number, hard: number, soft: number): number {
  return d >= soft ? 0 : (soft - d) / (soft - hard);
}

function orient(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

/** Czy odcinki AB i CD przecinają się właściwie (dotknięcie końcem się nie liczy). */
function segmentsCross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const o1 = orient(ax, az, bx, bz, cx, cz);
  const o2 = orient(ax, az, bx, bz, dx, dz);
  const o3 = orient(cx, cz, dx, dz, ax, az);
  const o4 = orient(cx, cz, dx, dz, bx, bz);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/**
 * Próbki osi dróg w pobliżu komórki, rozłożone w kubełki GRID × GRID m: sprawdzenie odstępu punktu
 * od wszystkich dróg to kilka kubełków zamiast przeglądania każdej drogi (trasy są gęste, a każdy
 * krok prowadzenia sprawdza 16 kierunków).
 */
class Obstacles {
  private readonly n: number;
  /** W kubełku trójki: x, z, numer drogi. */
  private readonly buckets: number[][];
  /** Odstęp od drogi (m) i mniejszy odstęp przy wyjeździe z jej pobocza albo wjeździe na nią. */
  private readonly lims: number[] = [];
  private readonly tights: number[] = [];

  constructor(
    private readonly x0: number,
    private readonly z0: number,
    size: number,
  ) {
    this.n = Math.ceil(size / GRID);
    this.buckets = Array.from({ length: this.n * this.n }, () => []);
  }

  /** Dodaje drogę i zwraca jej numer. */
  add(e: RoadEdge, lim: number, tight: number): number {
    const id = this.lims.length;
    this.lims.push(lim);
    this.tights.push(tight);
    for (let k = 0; k < e.count; k++) {
      const x = e.xs[k]!;
      const z = e.zs[k]!;
      const gx = Math.floor((x - this.x0) / GRID);
      const gz = Math.floor((z - this.z0) / GRID);
      if (gx < 0 || gz < 0 || gx >= this.n || gz >= this.n) continue;
      this.buckets[gz * this.n + gx]!.push(x, z, id);
    }
    return id;
  }

  /**
   * Ścisk w punkcie: najmniejszy kwadrat ilorazu odległość / odstęp po drogach w zasięgu
   * (poniżej 1: za blisko). Drogi z listy tight mierzymy mniejszym odstępem.
   */
  crowding(x: number, z: number, tight: readonly number[]): number {
    let best = Infinity;
    const gx = Math.floor((x - this.x0) / GRID);
    const gz = Math.floor((z - this.z0) / GRID);
    for (let j = Math.max(0, gz - 1); j <= Math.min(this.n - 1, gz + 1); j++) {
      for (let i = Math.max(0, gx - 1); i <= Math.min(this.n - 1, gx + 1); i++) {
        const b = this.buckets[j * this.n + i]!;
        for (let k = 0; k < b.length; k += 3) {
          const id = b[k + 2]!;
          const lim = tight.includes(id) ? this.tights[id]! : this.lims[id]!;
          const dx = b[k]! - x;
          const dz = b[k + 1]! - z;
          best = Math.min(best, (dx * dx + dz * dz) / (lim * lim));
        }
      }
    }
    return best;
  }
}

/**
 * Odległość (m) od najbliższej drogi lub osady na siatce DF_STEP m, liczona dwoma przebiegami
 * (transformata odległości, przybliżenie ośmiokierunkowe). Wskazuje pustki, przez które ma
 * przejść magistrala.
 */
class DistanceField {
  readonly n: number;
  private readonly d: Float64Array;

  constructor(
    private readonly x0: number,
    private readonly z0: number,
    size: number,
  ) {
    this.n = Math.ceil(size / DF_STEP);
    this.d = new Float64Array(this.n * this.n).fill(Infinity);
  }

  private index(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / DF_STEP);
    const j = Math.floor((z - this.z0) / DF_STEP);
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i;
  }

  markEdge(e: RoadEdge): void {
    for (let k = 0; k < e.count; k++) {
      const c = this.index(e.xs[k]!, e.zs[k]!);
      if (c >= 0) this.d[c] = 0;
    }
  }

  markDisc(x: number, z: number, r: number): void {
    for (let dz = -r; dz <= r; dz += DF_STEP / 2) {
      for (let dx = -r; dx <= r; dx += DF_STEP / 2) {
        if (dx * dx + dz * dz > r * r) continue;
        const c = this.index(x + dx, z + dz);
        if (c >= 0) this.d[c] = 0;
      }
    }
  }

  solve(): void {
    const n = this.n;
    const d = this.d;
    const S = DF_STEP;
    const D = DF_STEP * 1.41421356;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let v = d[j * n + i]!;
        if (i > 0) v = Math.min(v, d[j * n + i - 1]! + S);
        if (j > 0) {
          v = Math.min(v, d[(j - 1) * n + i]! + S);
          if (i > 0) v = Math.min(v, d[(j - 1) * n + i - 1]! + D);
          if (i < n - 1) v = Math.min(v, d[(j - 1) * n + i + 1]! + D);
        }
        d[j * n + i] = v;
      }
    }
    for (let j = n - 1; j >= 0; j--) {
      for (let i = n - 1; i >= 0; i--) {
        let v = d[j * n + i]!;
        if (i < n - 1) v = Math.min(v, d[j * n + i + 1]! + S);
        if (j < n - 1) {
          v = Math.min(v, d[(j + 1) * n + i]! + S);
          if (i < n - 1) v = Math.min(v, d[(j + 1) * n + i + 1]! + D);
          if (i > 0) v = Math.min(v, d[(j + 1) * n + i - 1]! + D);
        }
        d[j * n + i] = v;
      }
    }
  }

  at(x: number, z: number): number {
    const c = this.index(x, z);
    return c < 0 ? 0 : this.d[c]!;
  }

  /** Środek komórki siatki o numerze c. */
  center(c: number): [number, number] {
    return [this.x0 + ((c % this.n) + 0.5) * DF_STEP, this.z0 + (Math.floor(c / this.n) + 0.5) * DF_STEP];
  }

  /** Najgłębszy punkt pustki co najmniej margin od brzegu (pierwszy przy remisie); pomija skip. */
  deepest(skip: ReadonlySet<number>, margin: number): { c: number; d: number } {
    const m = Math.ceil(margin / DF_STEP);
    let best = { c: -1, d: -Infinity };
    for (let j = m; j < this.n - m; j++) {
      for (let i = m; i < this.n - m; i++) {
        const c = j * this.n + i;
        if (!skip.has(c) && this.d[c]! > best.d) best = { c, d: this.d[c]! };
      }
    }
    return best;
  }
}

/** Wszystko, co ogranicza trasy jednej komórki (regionu albo komórki magistral). */
interface Cell {
  x0: number;
  z0: number;
  size: number;
  obstacles: Obstacles;
  towns: Settlement[];
}

/** Droga (z numerem w siatce przeszkód), od której trasa odchodzi albo na którą wjeżdża. */
interface Anchor {
  edge: RoadEdge;
  own: number;
}

/** Miejsce na drodze: kandydat na koniec magistrali. */
interface End extends Anchor {
  s: number;
  x: number;
  z: number;
  /** Prawa normalna osi drogi w tym miejscu. */
  nx: number;
  nz: number;
}

interface GrowOptions {
  minLen: number;
  maxLen: number;
  /** Stały cel zamiast wybieranego (głąb pustki). */
  goal?: [number, number];
  /** Droga, na którą trasa ma wjechać (miejsce s, strona side); bez niej trasa kończy się ślepo. */
  target?: Anchor & { s: number; side: number };
}

/** Przebieg trasy przed wygładzeniem: punkty, długość, czy wjechała na drogę docelową. */
interface Route {
  pts: [number, number][];
  len: number;
  arrived: boolean;
}

const byId = <T extends { id: string }>(p: T, q: T) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0);

export class TrailLayer {
  private readonly seed: number;
  private readonly trunkCells = new BoundedCache<string, RoadEdge[]>(16);
  /** Magistrale w trakcie budowy (warmup liczy je po kroku). */
  private readonly trunkJobs = new Map<string, { steps: Generator<void, void, void>; out: RoadEdge[] }>();
  private readonly regionCells = new BoundedCache<string, RoadEdge[]>(64);
  private readonly windows = new BoundedCache<string, RoadEdge[]>(64);

  constructor(
    worldSeed: number,
    private readonly terrain: Terrain,
    private readonly roads: RoadNetwork,
    private readonly settlements: SettlementLayer,
    private readonly forestAt: (x: number, z: number) => number,
  ) {
    this.seed = subSeed(worldSeed, 'trails');
  }

  /** Trasy, które mogą leżeć w regionie (I, J) (z marginesem). Kolejność stała (po id). */
  around(I: number, J: number): RoadEdge[] {
    return this.windows.getOrCreate(`${I},${J}`, () => {
      const x0 = I * REGION_SIZE - WINDOW_MARGIN;
      const x1 = (I + 1) * REGION_SIZE + WINDOW_MARGIN;
      const z0 = J * REGION_SIZE - WINDOW_MARGIN;
      const z1 = (J + 1) * REGION_SIZE + WINDOW_MARGIN;
      const out = new Map<string, RoadEdge>();
      for (let j = J - 1; j <= J + 1; j++) {
        for (let i = I - 1; i <= I + 1; i++) {
          for (const t of this.cell(i, j)) if (t.maxX >= x0 && t.minX <= x1 && t.maxZ >= z0 && t.minZ <= z1) out.set(t.id, t);
        }
      }
      return [...out.values()].sort(byId);
    });
  }

  /**
   * Trasy regionu (I, J): jego własne (leżą w całości w regionie) i magistrale, które przez niego
   * przechodzą (ta sama magistrala należy do kilku regionów).
   */
  cell(I: number, J: number): RoadEdge[] {
    const x0 = I * REGION_SIZE;
    const z0 = J * REGION_SIZE;
    const trunks = this.trunks(Math.floor(I / TRUNK_REGIONS), Math.floor(J / TRUNK_REGIONS)).filter(
      (t) => t.maxX >= x0 && t.minX <= x0 + REGION_SIZE && t.maxZ >= z0 && t.minZ <= z0 + REGION_SIZE,
    );
    return [...trunks, ...this.regionTrails(I, J)];
  }

  /** Sieć i ulice osad z okna regionów oraz osady (bez powtórek), jako przeszkody komórki. */
  private makeCell(I0: number, J0: number, regions: number): { cell: Cell; hosts: Anchor[]; edges: RoadEdge[] } {
    const x0 = I0 * REGION_SIZE;
    const z0 = J0 * REGION_SIZE;
    const size = regions * REGION_SIZE;
    const edges = new Map<string, RoadEdge>();
    const towns = new Map<string, Settlement>();
    for (let j = J0; j < J0 + regions; j++) {
      for (let i = I0; i < I0 + regions; i++) {
        // Sieć i ulice osad (wloty na drogi, łącznice) to osobne zbiory: trasy omijają oba.
        for (const e of [...this.roads.edgesAround(i, j), ...this.settlements.streetsAround(i, j)]) edges.set(e.id, e);
        for (const t of this.settlements.around(i, j)) towns.set(t.id, t);
      }
    }
    const cell: Cell = { x0, z0, size, obstacles: new Obstacles(x0 - GRID, z0 - GRID, size + 2 * GRID), towns: [...towns.values()].sort(byId) };
    const hosts: Anchor[] = [];
    const sorted = [...edges.values()].sort(byId);
    for (const e of sorted) {
      const half = halfWidthOf(e);
      const own = cell.obstacles.add(e, half + ROAD_CLEARANCE, half + 1);
      if (e.kind === 'regional' || e.kind === 'national') hosts.push({ edge: e, own });
    }
    return { cell, hosts, edges: sorted };
  }

  /**
   * Magistrale komórki TRUNK_REGIONS × TRUNK_REGIONS regionów: długie trasy przez pustki.
   * Mapa odległości wskazuje parę miejsc na drogach (albo na wcześniejszych magistralach), której
   * cięciwa przechodzi najgłębiej przez pustkę; prowadzimy między nimi trasę i powtarzamy, aż pustek
   * nie zostanie. Gdy po drugiej stronie pustki nie ma drogi, magistrala wjeżdża w nią ślepo.
   * Generator: krok to przygotowanie albo jedna próba magistrali (kilkadziesiąt ms), żeby wątek
   * główny mógł liczyć je po kawałku (warmup). Gotowe magistrale trafiają do out.
   */
  private *trunkSteps(BI: number, BJ: number, out: RoadEdge[]): Generator<void, void, void> {
    const { cell, hosts, edges } = this.makeCell(BI * TRUNK_REGIONS, BJ * TRUNK_REGIONS, TRUNK_REGIONS);
    const field = new DistanceField(cell.x0, cell.z0, cell.size);
    for (const e of edges) field.markEdge(e);
    for (const t of cell.towns) field.markDisc(t.x, t.z, t.radius + SETTLEMENT_CLEARANCE);
    field.solve();

    const ends: End[] = [];
    const addEnds = (a: Anchor, from: number, to: number) => {
      for (let s = from; s <= to; s += TRUNK_SPACING) {
        const p = pointAt(a.edge, s);
        if (this.border(cell, p.x, p.z) < BORDER_NEAR || onDeck(a.edge, s) || inTunnel(a.edge, s)) continue;
        ends.push({ ...a, s, x: p.x, z: p.z, nx: -p.tz, nz: p.tx });
      }
    };
    for (const h of hosts) addEnds(h, ROOT_END_GAP, h.edge.length - ROOT_END_GAP);

    const trunks = out;
    yield;
    const rng = new Rng(hashN(this.seed, BI, BJ, 0x7a11));
    const accept = (t: RoadEdge | null): boolean => {
      if (!t) return false;
      const own = cell.obstacles.add(t, TRAIL_HALF + TRAIL_CLEARANCE, TRAIL_HALF + 1);
      field.markEdge(t);
      field.solve();
      addEnds({ edge: t, own }, BRANCH_FROM, t.length - BRANCH_TO_END);
      trunks.push(t);
      return true;
    };
    const nextId = () => `trail:M${BI},${BJ}:${trunks.length}`;
    // Strona wyjazdu z końca e w stronę punktu (x, z): 0, gdy kierunek biegnie prawie wzdłuż drogi.
    const sideTo = (e: End, x: number, z: number): number => {
      const dx = x - e.x;
      const dz = z - e.z;
      const c = (dx * e.nx + dz * e.nz) / (Math.sqrt(dx * dx + dz * dz) || 1);
      return c >= GOAL_COS ? 1 : c <= -GOAL_COS ? -1 : 0;
    };

    // Połączenia przez pustki.
    const tried = new Set<string>();
    for (let tries = 0; tries < TRUNK_TRIES && trunks.length < TRUNK_MAX; tries++) {
      let best = { i: -1, j: -1, score: VOID_MIN };
      for (let i = 0; i < ends.length; i++) {
        const a = ends[i]!;
        for (let j = i + 1; j < ends.length; j++) {
          const b = ends[j]!;
          if (a.edge === b.edge && Math.abs(a.s - b.s) < TRUNK_MIN_CHORD) continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const L = Math.sqrt(dx * dx + dz * dz);
          if (L < TRUNK_MIN_CHORD || L > TRUNK_MAX_CHORD || tried.has(`${i},${j}`)) continue;
          if (sideTo(a, b.x, b.z) === 0 || sideTo(b, a.x, a.z) === 0) continue;
          // Ocena: najgłębszy punkt pustki na cięciwie; cięciwa przecinająca drogę odpada.
          let score = 0;
          for (let t = VOID_END / L; t <= 1 - VOID_END / L; t += DF_STEP / L) {
            const d = field.at(a.x + dx * t, a.z + dz * t);
            if (d < VOID_CROSS) {
              score = 0;
              break;
            }
            score = Math.max(score, d);
          }
          if (score > best.score) best = { i, j, score };
        }
      }
      if (best.i < 0) break;
      tried.add(`${best.i},${best.j}`);
      const a = ends[best.i]!;
      const b = ends[best.j]!;
      const L = Math.sqrt((b.x - a.x) ** 2 + (b.z - a.z) ** 2);
      accept(
        this.grow(cell, a, a.s, sideTo(a, b.x, b.z), rng, nextId(), {
          minLen: TRUNK_DEAD_MIN,
          maxLen: 2.5 * L,
          target: { edge: b.edge, own: b.own, s: b.s, side: sideTo(b, a.x, a.z) },
        }),
      );
      yield;
    }

    // Pustki bez drogi po drugiej stronie: ślepa magistrala od najbliższej drogi w głąb.
    // (Pustka przy granicy komórki bywa pozorna: drogi za granicą nie są na mapie odległości.)
    const skip = new Set<number>();
    const failed = new Set<End>();
    for (let k = 0; k < DEAD_TRIES && trunks.length < TRUNK_MAX; k++) {
      const deep = field.deepest(skip, VOID_EDGE);
      if (deep.d < VOID_DEAD) break;
      skip.add(deep.c);
      const [vx, vz] = field.center(deep.c);
      let pick: End | null = null;
      let pickD = TRUNK_MAX_CHORD;
      for (const e of ends) {
        const d = Math.sqrt((vx - e.x) ** 2 + (vz - e.z) ** 2);
        if (d < pickD && !failed.has(e) && sideTo(e, vx, vz) !== 0) {
          pick = e;
          pickD = d;
        }
      }
      if (!pick) continue;
      const dead = this.grow(cell, pick, pick.s, sideTo(pick, vx, vz), rng, nextId(), { minLen: Math.min(TRUNK_DEAD_MIN, 0.5 * pickD), maxLen: 1.5 * pickD, goal: [vx, vz] });
      if (!accept(dead)) failed.add(pick);
      yield;
    }
  }

  /** Magistrale komórki (BI, BJ); liczy brakujące kroki od razu. */
  private trunks(BI: number, BJ: number): RoadEdge[] {
    for (;;) {
      const done = this.stepTrunks(BI, BJ);
      if (done) return done;
    }
  }

  /** Jeden krok budowy magistral komórki (BI, BJ); zwraca magistrale, gdy są gotowe. */
  private stepTrunks(BI: number, BJ: number): RoadEdge[] | null {
    const key = `${BI},${BJ}`;
    const done = this.trunkCells.get(key);
    if (done) return done;
    let job = this.trunkJobs.get(key);
    if (!job) {
      const out: RoadEdge[] = [];
      job = { steps: this.trunkSteps(BI, BJ, out), out };
      this.trunkJobs.set(key, job);
    }
    if (!job.steps.next().done) return null;
    this.trunkJobs.delete(key);
    this.trunkCells.set(key, job.out);
    return job.out;
  }

  /**
   * Zadania (do Prefetcher) liczące z wyprzedzeniem trasy okna regionu (I, J): każde to jeden
   * krok magistral albo trasy jednego regionu, a nie całe okno naraz (to byłyby setki ms).
   */
  warmup(I: number, J: number, q: (() => void)[]): void {
    const cells = new Set<string>();
    for (let j = J - 1; j <= J + 1; j++) {
      for (let i = I - 1; i <= I + 1; i++) {
        const BI = Math.floor(i / TRUNK_REGIONS);
        const BJ = Math.floor(j / TRUNK_REGIONS);
        if (cells.has(`${BI},${BJ}`)) continue;
        cells.add(`${BI},${BJ}`);
        // Przygotowanie, próby połączeń i ślepe magistrale: nadmiarowe kroki nic nie robią.
        for (let k = 0; k < 2 + TRUNK_TRIES + DEAD_TRIES; k++) q.push(() => void this.stepTrunks(BI, BJ));
      }
    }
    for (let j = J - 1; j <= J + 1; j++) for (let i = I - 1; i <= I + 1; i++) q.push(() => void this.cell(i, j));
  }

  /** Trasy zaczynające się w regionie (I, J); leżą w całości w jego obrębie. */
  private regionTrails(I: number, J: number): RoadEdge[] {
    return this.regionCells.getOrCreate(`${I},${J}`, () => {
      const { cell, hosts } = this.makeCell(I, J, 1);
      // Magistrale powstają wcześniej (nie zależą od tras regionów): trasy je omijają i od nich odchodzą.
      const parents: Anchor[] = [];
      for (const t of this.trunks(Math.floor(I / TRUNK_REGIONS), Math.floor(J / TRUNK_REGIONS))) {
        parents.push({ edge: t, own: cell.obstacles.add(t, TRAIL_HALF + TRAIL_CLEARANCE, TRAIL_HALF + 1) });
      }
      const trails: RoadEdge[] = [];
      const accept = (t: RoadEdge | null) => {
        if (!t) return;
        trails.push(t);
        parents.push({ edge: t, own: cell.obstacles.add(t, TRAIL_HALF + TRAIL_CLEARANCE, TRAIL_HALF + 1) });
      };
      const nextId = () => `trail:${I},${J}:${trails.length}`;

      // Pnie: kandydaci co ROOT_SPACING wzdłuż całej drogi; los zależy od drogi i numeru kandydata,
      // a region bierze tych, których początek leży w nim.
      for (const host of hosts) {
        const hostSeed = hashN(this.seed, hashString(host.edge.id));
        for (let k = 1; k * ROOT_SPACING <= host.edge.length - ROOT_END_GAP; k++) {
          const rng = new Rng(hashN(hostSeed, k));
          const s = (k + rng.range(-0.35, 0.35)) * ROOT_SPACING;
          if (s < ROOT_END_GAP || s > host.edge.length - ROOT_END_GAP || !rng.chance(ROOT_CHANCE)) continue;
          const p = pointAt(host.edge, s);
          if (!this.inside(cell, p.x, p.z)) continue;
          // Gdy z jednej strony nie da się wyjechać (stok, zabudowa), próbujemy z drugiej.
          const side = rng.chance(0.5) ? 1 : -1;
          const opts = { minLen: TRAIL_MIN, maxLen: TRAIL_MAX };
          accept(this.grow(cell, host, s, side, rng, nextId(), opts) ?? this.grow(cell, host, s, -side, rng, nextId(), opts));
        }
      }

      // Odgałęzienia od magistral i gotowych tras (także od innych odgałęzień): z pni robi się sieć.
      const rng = new Rng(hashN(this.seed, I, J));
      for (let b = 0; b < BRANCH_TRIES && parents.length > 0; b++) {
        const parent = parents[rng.int(0, parents.length - 1)]!;
        const s = rng.range(BRANCH_FROM, parent.edge.length - BRANCH_TO_END);
        const branchRng = new Rng(rng.nextUint32());
        if (s < BRANCH_FROM) continue;
        const side = branchRng.chance(0.5) ? 1 : -1;
        accept(this.grow(cell, parent, s, side, branchRng, nextId(), { minLen: BRANCH_MIN, maxLen: TRAIL_MAX }));
      }
      return trails;
    });
  }

  /**
   * Krótka trasa: zachłanny marsz krokami STEP od (sx, sz) w stronę celu (gx, gz); n: normalna
   * wyjazdu z pobocza gospodarza (own). Kończy się przy celu, na przeszkodzie albo za długością.
   */
  private walk(
    cell: Cell,
    own: number,
    sx: number,
    sz: number,
    nx: number,
    nz: number,
    gx: number,
    gz: number,
    opts: GrowOptions,
    rng: Rng,
    open: (x: number, z: number) => boolean,
  ): Route {
      // Prowadzenie: w każdym kroku najtańszy z 16 kierunków (zgodny z celem i z kierunkiem jazdy),
      // odrzucamy wodę, zbyt strome zbocza i bliskość obcych dróg i osad.
      const pts: [number, number][] = [[sx, sz]];
      // Kwadrat odległości punktu (qx, qz) od wcześniejszych odcinków trasy (bez kilku ostatnich).
      const selfDist2 = (qx: number, qz: number, upto: number): number => {
        let d2 = Infinity;
        for (let j = 0; j < upto; j++) {
          const a = pts[j]!;
          const b = pts[j + 1]!;
          d2 = Math.min(d2, segDist2(qx, qz, a[0], a[1], b[0], b[1]));
        }
        return d2;
      };
      let x = sx;
      let z = sz;
      let y = this.terrain.heightAt(x, z);
      let hx = 0;
      let hz = 0;
      let len = 0;
      const maxSteps = Math.ceil(opts.maxLen / STEP);
      for (let step = 0; step < maxSteps; step++) {
        const dgx = gx - x;
        const dgz = gz - z;
        const dg = Math.sqrt(dgx * dgx + dgz * dgz);
        if (dg < 80) break;
        const ux = dgx / dg;
        const uz = dgz / dg;
        // Cel za plecami (minięty albo za przeszkodą): zawracanie dałoby pętlę, więc tu ślepy koniec.
        if (len >= opts.minLen && ux * hx + uz * hz < 0) break;
        // Gospodarza przy wyjeździe mierzymy ciasno.
        const tight = len < LEAVE_HOST ? [own] : [];
        const forced = step < FORCE_STEPS;
        let bestK = -1;
        let bestCost = Infinity;
        let bestY = y;
        for (let k = 0; k < DIRS.length; k++) {
          const dx = DIRS[k]![0];
          const dz = DIRS[k]![1];
          if (forced && dx * nx + dz * nz < FORCE_COS) continue;
          if (len > 0 && dx * hx + dz * hz < TURN_COS) continue;
          const qx = x + dx * STEP;
          const qz = z + dz * STEP;
          const qy = this.terrain.heightAt(qx, qz);
          const grade = Math.abs(qy - y) / STEP;
          if (grade > MAX_GRADE) continue;
          if (!open(qx, qz)) continue;
          const crowd = cell.obstacles.crowding(qx, qz, tight);
          if (crowd < 1) continue;
          const self2 = selfDist2(qx, qz, pts.length - 4);
          if (self2 < SELF_CLEAR * SELF_CLEAR) continue;
          // Skręt kosztuje więcej niż odrobina losowości: trasa wije się łagodnie, bez zygzaków.
          const cost =
            1.5 * (1 - (dx * ux + dz * uz)) +
            1.5 * (1 - (dx * hx + dz * hz)) +
            4 * grade +
            0.12 * rng.float() +
            NEAR_COST * (ramp(Math.sqrt(crowd), 1, NEAR_SCALE) + ramp(Math.sqrt(self2), SELF_CLEAR, SELF_NEAR) + ramp(this.border(cell, qx, qz), CELL_INSET, BORDER_NEAR));
          if (cost < bestCost) {
            bestCost = cost;
            bestK = k;
            bestY = qy;
          }
        }
        if (bestK < 0) break;
        const dx = DIRS[bestK]![0];
        const dz = DIRS[bestK]![1];
        x += dx * STEP;
        z += dz * STEP;
        y = bestY;
        hx = dx;
        hz = dz;
        pts.push([x, z]);
        len += STEP;
        if (len >= opts.maxLen) break;
      }
      return { pts, len, arrived: false };
  }

  /**
   * Magistrala: ścieżka A* (trailRouting.ts) od (sx, sz) do celu (gx, gz), który przy opts.target
   * leży na poboczu drogi docelowej. Wyjazd i wjazd idą prosto (LEAVE_HOST) w poprzek dróg.
   * null, gdy nie da się nawet odjechać od gospodarza.
   */
  private routeLong(
    cell: Cell,
    host: Anchor,
    sx: number,
    sz: number,
    nx: number,
    nz: number,
    gx: number,
    gz: number,
    opts: GrowOptions,
    open: (x: number, z: number) => boolean,
  ): Route | null {
    const target = opts.target;
    // Ciasno mierzymy gospodarza przy wyjeździe i drogę docelową przy wjeździe.
    const tightAt = (x: number, z: number): number[] => {
      const tight: number[] = [];
      if ((x - sx) ** 2 + (z - sz) ** 2 < LEAVE_HOST * LEAVE_HOST) tight.push(host.own);
      if (target && (x - gx) ** 2 + (z - gz) ** 2 < ARRIVE * ARRIVE) tight.push(target.own);
      return tight;
    };
    const free = (x: number, z: number): boolean => open(x, z) && cell.obstacles.crowding(x, z, tightAt(x, z)) >= 1;
    // Odcinek prosty od pobocza w głąb (wyjazd) i, przy drodze docelowej, od jej pobocza (wjazd).
    const ax = sx + nx * LEAVE_STRAIGHT;
    const az = sz + nz * LEAVE_STRAIGHT;
    if (!free(ax, az)) return null;
    let bx = gx;
    let bz = gz;
    if (target) {
      const q = pointAt(target.edge, target.s);
      bx = gx - q.tz * target.side * LEAVE_STRAIGHT;
      bz = gz + q.tx * target.side * LEAVE_STRAIGHT;
    }
    const margin = Math.max(TRUNK_CORRIDOR, 0.5 * Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2));
    const lattice = routeLattice(ax, az, bx, bz, {
      step: LATTICE_STEP,
      minX: Math.max(cell.x0 + CELL_INSET, Math.min(ax, bx) - margin),
      maxX: Math.min(cell.x0 + cell.size - CELL_INSET, Math.max(ax, bx) + margin),
      minZ: Math.max(cell.z0 + CELL_INSET, Math.min(az, bz) - margin),
      maxZ: Math.min(cell.z0 + cell.size - CELL_INSET, Math.max(az, bz) + margin),
      // Zapas na wygładzenie: profil i tak ogranicza nachylenie do MAX_GRADE.
      maxGrade: 0.9 * MAX_GRADE,
      gradeCost: 6,
      maxExpand: LATTICE_EXPAND,
      greed: 1.3,
      height: (x, z) => this.terrain.heightAt(x, z),
      penalty: (x, z) => {
        if (!open(x, z)) return NaN;
        const crowd = cell.obstacles.crowding(x, z, tightAt(x, z));
        if (crowd < 1) return NaN;
        return NEAR_COST * (ramp(Math.sqrt(crowd), 1, NEAR_SCALE) + ramp(this.border(cell, x, z), CELL_INSET, BORDER_NEAR));
      },
    });
    if (lattice.length === 0) return null;
    const last = lattice[lattice.length - 1]!;
    const arrived = !!target && last[0] === bx && last[1] === bz && free((bx + gx) / 2, (bz + gz) / 2);
    // Co drugi węzeł siatki (ok. 80 m): splajn wygładza schodki ścieżki po siatce.
    const pts: [number, number][] = [[sx, sz]];
    for (let k = 0; k < lattice.length; k += 2) pts.push(lattice[k]!);
    if ((lattice.length - 1) % 2 !== 0) pts.push(last);
    if (arrived) pts.push([gx, gz]);
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.sqrt((pts[k]![0] - pts[k - 1]![0]) ** 2 + (pts[k]![1] - pts[k - 1]![1]) ** 2);
    return { pts, len, arrived };
  }

  /** Czy punkt leży w komórce z zapasem CELL_INSET od jej granic. */
  private inside(cell: Cell, x: number, z: number): boolean {
    return this.border(cell, x, z) >= CELL_INSET;
  }

  /** Odległość punktu od najbliższej granicy komórki (m). */
  private border(cell: Cell, x: number, z: number): number {
    return Math.min(x - cell.x0, cell.x0 + cell.size - x, z - cell.z0, cell.z0 + cell.size - z);
  }

  /**
   * Trasa odchodząca z pobocza drogi host w miejscu s, po stronie side (1: prawej, −1: lewej).
   * null, gdy nie da się poprowadzić co najmniej opts.minLen metrów.
   */
  private grow(cell: Cell, host: Anchor, s: number, side: number, rng: Rng, id: string, opts: GrowOptions): RoadEdge | null {
    if (onDeck(host.edge, s) || inTunnel(host.edge, s)) return null;
    const own = host.own;
    // Trasowanie i profil liczymy od pasa, który droga zajmuje w terenie (klasa drogi), a docięcie
    // wylotu od widocznej nawierzchni (gruntówka jest węższa).
    const hostHalf = ROAD_SPECS[host.edge.kind].halfWidth;
    const hostSurface = halfWidthOf(host.edge);
    const p = pointAt(host.edge, s);
    // Prawa normalna osi to (−tz, tx); trasa wjeżdża w las z pobocza.
    const off = (hostHalf + 1.5) * side;
    const sx = p.x - p.tz * off;
    const sz = p.z + p.tx * off;

    // Czy w punkcie może leżeć trasa (bez odstępu od dróg, liczonego osobno).
    const open = (x: number, z: number): boolean => {
      if (!this.inside(cell, x, z)) return false;
      if (this.terrain.heightAt(x, z) < WATER_LEVEL + 3) return false;
      for (const t of cell.towns) {
        const dx = x - t.x;
        const dz = z - t.z;
        const r = t.radius + SETTLEMENT_CLEARANCE;
        if (dx * dx + dz * dz < r * r) return false;
      }
      return true;
    };
    // Gospodarz w pierwszych metrach: tylko poboczem (ciasno), potem z pełnym odstępem.
    if (!open(sx, sz) || cell.obstacles.crowding(sx, sz, [own]) < 1) return null;
    // Normalna wyjazdu z pobocza (prawa strona osi, ze znakiem boku).
    const nx = -p.tz * side;
    const nz = p.tx * side;

    // Cel: pobocze drogi docelowej, zadany punkt albo najwyższe lub najbardziej leśne z kilku
    // losowych miejsc po stronie wyjazdu (cel za gospodarzem zawracałby trasę na niego).
    const target = opts.target;
    const tq = target ? pointAt(target.edge, target.s) : null;
    const targetHalf = target ? ROAD_SPECS[target.edge.kind].halfWidth : 0;
    const targetSurface = target ? halfWidthOf(target.edge) : 0;
    let gx = sx;
    let gz = sz;
    if (target && tq) {
      const toff = (targetHalf + 1.5) * target.side;
      gx = tq.x - tq.tz * toff;
      gz = tq.z + tq.tx * toff;
    } else if (opts.goal) {
      [gx, gz] = opts.goal;
    } else {
      const ahead = DIRS.filter((d) => d[0] * nx + d[1] * nz >= GOAL_COS);
      let best = -Infinity;
      for (let c = 0; c < 6; c++) {
        const d = ahead[rng.int(0, ahead.length - 1)]!;
        const L = rng.range(opts.minLen, opts.maxLen);
        const lo = BORDER_NEAR;
        const hi = cell.size - BORDER_NEAR;
        const x = cell.x0 + Math.max(lo, Math.min(hi, sx - cell.x0 + d[0] * L));
        const z = cell.z0 + Math.max(lo, Math.min(hi, sz - cell.z0 + d[1] * L));
        const h = this.terrain.heightAt(x, z);
        if (h < WATER_LEVEL + 3) continue;
        const score = h + 160 * this.forestAt(x, z);
        if (score > best) {
          best = score;
          gx = x;
          gz = z;
        }
      }
      if (best === -Infinity) return null;
    }

    const route = target || opts.goal ? this.routeLong(cell, host, sx, sz, nx, nz, gx, gz, opts, open) : this.walk(cell, own, sx, sz, nx, nz, gx, gz, opts, rng, open);
    if (!route || route.len < opts.minLen) return null;
    const { pts, len, arrived } = route;

    const hermite = sampleHermite(pts, null, null);
    const xs = hermite.xs;
    const zs = hermite.zs;
    const n = xs.length;
    const ss = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      const ddx = xs[k]! - xs[k - 1]!;
      const ddz = zs[k]! - zs[k - 1]!;
      ss[k] = ss[k - 1]! + Math.sqrt(ddx * ddx + ddz * ddz);
    }
    const length = ss[n - 1]!;
    // Profil: wygładzony teren w granicach nachylenia od płaskiego wlotu (na wysokości gospodarza)
    // i, przy połączeniu, od płaskiego wjazdu na drogę docelową. Granice zmieniają się o co najwyżej
    // MAX_GRADE na metr, więc ograniczenie nachylenia (clampGrade) z nich nie wyprowadza.
    const lo = new Float64Array(n);
    const hi = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const dA = Math.max(0, ss[k]! - (hostHalf + 8)) * MAX_GRADE;
      lo[k] = p.y - dA;
      hi[k] = p.y + dA;
      if (arrived && tq) {
        const dB = Math.max(0, length - ss[k]! - (targetHalf + 8)) * MAX_GRADE;
        lo[k] = Math.max(lo[k]!, tq.y - dB);
        hi[k] = Math.min(hi[k]!, tq.y + dB);
        // Różnica wysokości końców za duża jak na długość trasy.
        if (lo[k]! > hi[k]! + 1e-9) return null;
      }
    }
    const raw = new Float64Array(n);
    for (let k = 0; k < n; k++) raw[k] = this.terrain.heightAt(xs[k]!, zs[k]!);
    let ys = smooth(raw, Math.max(1, Math.round(40 / SAMPLE_SPACING)));
    const bound = () => {
      for (let k = 0; k < n; k++) ys[k] = Math.max(lo[k]!, Math.min(hi[k]!, ys[k]!));
    };
    bound();
    ys = smooth(ys, 2);
    bound();
    clampGrade(ys, ss, MAX_GRADE);
    // Zaokrąglenie załamań po ograniczeniu nachylenia: na ostrym załamaniu (−20% → +20%) płaski
    // trójkąt siatki terenu wystawałby ponad jezdnię. Średnia zachowuje limit nachylenia poza
    // skróconym oknem na końcach, które poprawia ostatnie clampGrade.
    ys = smooth(ys, PROFILE_ROUNDING);
    bound();
    clampGrade(ys, ss, MAX_GRADE);
    for (let k = 0; k < n; k++) if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;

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
    // Trasa nie może zapętlić się na sobie: dwie części w zasięgu tej samej jezdni mieszałyby teren.
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < i && ss[i]! - ss[j]! > LOOP_GAP; j++) {
        const ddx = xs[i]! - xs[j]!;
        const ddz = zs[i]! - zs[j]!;
        if (ddx * ddx + ddz * ddz < LOOP_CLEAR * LOOP_CLEAR) return null;
      }
    }
    // Trasa nie może przeciąć osi gospodarza ani drogi docelowej (także między próbkami):
    // byłoby to skrzyżowanie bez węzła.
    for (const e of target ? [host.edge, target.edge] : [host.edge]) {
      for (let m = 0; m + 1 < e.count; m++) {
        const ax = e.xs[m]!;
        const az = e.zs[m]!;
        const bx = e.xs[m + 1]!;
        const bz = e.zs[m + 1]!;
        if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX || Math.max(az, bz) < minZ || Math.min(az, bz) > maxZ) continue;
        for (let k = 0; k + 1 < n; k++) {
          if (segmentsCross(xs[k]!, zs[k]!, xs[k + 1]!, zs[k + 1]!, ax, az, bx, bz)) return null;
        }
      }
    }

    const a: RegionNode = { i: NaN, j: NaN, x: xs[0]!, z: zs[0]!, y: ys[0]! };
    const b: RegionNode = { i: NaN, j: NaN, x: xs[n - 1]!, z: zs[n - 1]!, y: ys[n - 1]! };
    return {
      id,
      kind: 'local',
      surface: 'dirt',
      a,
      b,
      routes: [],
      deckA: 0,
      deckB: Infinity,
      trimA: hostSurface,
      trimB: arrived ? length - targetSurface : len,
      capA: { edge: host.edge, half: hostSurface },
      ...(arrived && target ? { capB: { edge: target.edge, half: targetSurface } } : {}),
      puddles: placePuddles(hashN(this.seed, hashString(id), 0x9d1e), ss, ys, hostSurface, arrived ? length - targetSurface : len),
      xs,
      zs,
      ys,
      ss,
      count: n,
      length,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }
}
