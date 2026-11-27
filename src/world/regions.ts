import { BoundedCache } from '../core/cache';
import { hash2, hash3, hashN, subSeed, toUnitFloat } from '../core/hash';
import { REGION_SIZE } from './constants';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Warstwa regionów i sieć szkieletowa dróg (silnik świata v2).
 *
 * 1. W każdej komórce REGION_SIZE (4 km) leży jeden węzeł: miejscowość
 *    i skrzyżowanie. Węzły są mocno przesunięte, więc nie tworzą kraty.
 * 2. Hierarchia osad: w każdej makrokomórce (MACRO × MACRO komórek, ok. 40 km)
 *    jest jedno duże miasto, w każdej komórce MID × MID (ok. 20 km) jedno
 *    miasto albo większe miasteczko. Reszta węzłów to miasteczka i wsie.
 * 3. Graf bazowy to graf Gabriela węzłów: planarny, więc drogi poprowadzone
 *    po jego krawędziach nigdy nie krzyżują się poza węzłami.
 * 4. Autostrady łączą duże miasta będące sąsiadami w grafie RNG (relative
 *    neighborhood graph) dużych miast. Drogi krajowe tak samo łączą miasta.
 *    Trasa każdej takiej drogi to najtańsza ścieżka (A*) po grafie bazowym
 *    w korytarzu wokół odcinka A–B; koszt rośnie z nachyleniem i wodą.
 * 5. Drogi wojewódzkie to krawędzie RNG wszystkich węzłów. RNG jest spójny,
 *    więc z każdego węzła da się dojechać wszędzie.
 *
 * Wszystko jest czystą funkcją (seed, współrzędne) z ograniczonym
 * sąsiedztwem, liczoną tylko działaniami +, −, ×, ÷ i sqrt, więc każdy
 * wątek i każda przeglądarka liczy tę samą sieć.
 */

/** Maksymalne przesunięcie węzła od środka komórki (ułamek REGION_SIZE). */
const NODE_JITTER = 0.4;
const NODE_CANDIDATES = 4;
/** Bok makrokomórki dużego miasta (w komórkach regionu). */
export const MACRO = 10;
/** Duże miasto leży w komórce o przesunięciu [METRO_LO, METRO_HI] w makrokomórce. */
const METRO_LO = 2;
const METRO_HI = 7;
/** Bok komórki miasta średniego (w komórkach regionu, ok. 20 km); MACRO jest jej wielokrotnością. */
export const MID = 5;
/**
 * Krawędź grafu bazowego ma najwyżej ok. 2,55 komórki: większe koło
 * Gabriela zawsze zawiera węzeł innej komórki. Stąd zasięg szukania sąsiadów.
 */
const GG_REACH = 3;
const GG_MAX = 2.6 * REGION_SIZE;
/**
 * Drogi przechodzące przez region (I, J) wychodzą z węzłów w oknie ±EDGE_REACH
 * (dwa końce poza tym oknem są dalej od siebie niż najdłuższa krawędź).
 */
export const EDGE_REACH = 2;
/**
 * Zasięg wyprzedzającego liczenia połączeń wokół regionu: drogi węzłów ±EDGE_REACH
 * sięgają do ±3 komórek, a ich kształt zależy od cięciw węzłów kolejne ±3 dalej.
 */
const WARM_REACH = EDGE_REACH + 6;
/** Okno (w komórkach siatki miast danej klasy), z którego bierzemy pary miast tras. */
const ROUTE_WINDOW = 4;
/**
 * Kara (w metrach drogi) za skręt trasy w węźle: × (1 − cos kąta skrętu).
 * Autostrada prawie nie skręca w węzłach; droga krajowa może, ale niechętnie.
 */
const TURN_COST = { highway: 6000, national: 900 } as const;
/** Szerokość korytarza trasy: ułamek długości A–B, ale nie mniej niż minimum. */
const CORRIDOR_FRACTION = 0.22;
const CORRIDOR_MIN = 1.6 * REGION_SIZE;
/** Jeśli w korytarzu nie ma ścieżki, próbujemy szerszego (tyle razy szerszego). */
const CORRIDOR_RETRY = 1.6;

/** Najwięcej dróg naziemnych w jednym węźle (więcej to nieczytelny „kalafior”). */
const MAX_SURFACE = 4;

/** Najniższa wysokość jezdni: drogi przez jeziora idą groblą. */
export const MIN_ROAD_Y = WATER_LEVEL + 1.2;

export type LinkKind = 'highway' | 'national' | 'regional';

/** Wielkość miejscowości w węźle. */
export type SettlementTier = 'metro' | 'city' | 'town' | 'village';

export interface RegionNode {
  i: number;
  j: number;
  x: number;
  z: number;
  /** Wysokość skrzyżowania (teren, ale nie niżej niż MIN_ROAD_Y). */
  y: number;
}

export interface NodeLink {
  i: number;
  j: number;
  kind: LinkKind;
  /** Trasy (autostrad albo dróg krajowych), które biegną tą krawędzią; puste dla wojewódzkich. */
  routes: number[];
}

/** Trasa autostrady albo drogi krajowej: ciąg węzłów od miasta A do miasta B. */
export interface Route {
  id: number;
  kind: 'highway' | 'national';
  path: [number, number][];
  /** Indeks węzła na trasie, klucz `i,j`. */
  index: Map<string, number>;
}

const key = (i: number, j: number) => `${i},${j}`;

function pointSegmentDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const ex = ax + dx * t - px;
  const ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

function pointRectDist2(px: number, pz: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = Math.max(x0 - px, 0, px - x1);
  const dz = Math.max(z0 - pz, 0, pz - z1);
  return dx * dx + dz * dz;
}

/** Kwadrat odległości odcinka A–B od prostokąta (0, gdy się przecinają). */
export function segmentRectDist2(ax: number, az: number, bx: number, bz: number, x0: number, z0: number, x1: number, z1: number): number {
  // Odcięcie odcinka do prostokąta (Liang–Barsky): jeśli coś zostaje, przecina go.
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dz, az - z0) && clip(dz, z1 - az) && t0 <= t1) return 0;
  return Math.min(
    pointRectDist2(ax, az, x0, z0, x1, z1),
    pointRectDist2(bx, bz, x0, z0, x1, z1),
    pointSegmentDist2(x0, z0, ax, az, bx, bz),
    pointSegmentDist2(x1, z0, ax, az, bx, bz),
    pointSegmentDist2(x0, z1, ax, az, bx, bz),
    pointSegmentDist2(x1, z1, ax, az, bx, bz),
  );
}

function floorDiv(a: number, n: number): number {
  return Math.floor(a / n);
}

/** Kolejka priorytetowa (kopiec binarny) z rozstrzyganiem remisów po kluczu. */
class Heap {
  private readonly f: number[] = [];
  private readonly k: string[] = [];

  get size(): number {
    return this.f.length;
  }

  push(f: number, k: string): void {
    this.f.push(f);
    this.k.push(k);
    let c = this.f.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (!this.less(c, p)) break;
      this.swap(c, p);
      c = p;
    }
  }

  pop(): string {
    const top = this.k[0]!;
    const lastF = this.f.pop()!;
    const lastK = this.k.pop()!;
    if (this.f.length > 0) {
      this.f[0] = lastF;
      this.k[0] = lastK;
      let p = 0;
      for (;;) {
        const l = p * 2 + 1;
        const r = l + 1;
        let m = p;
        if (l < this.f.length && this.less(l, m)) m = l;
        if (r < this.f.length && this.less(r, m)) m = r;
        if (m === p) break;
        this.swap(p, m);
        p = m;
      }
    }
    return top;
  }

  private less(a: number, b: number): boolean {
    return this.f[a]! < this.f[b]! || (this.f[a] === this.f[b] && this.k[a]! < this.k[b]!);
  }

  private swap(a: number, b: number): void {
    [this.f[a], this.f[b]] = [this.f[b]!, this.f[a]!];
    [this.k[a], this.k[b]] = [this.k[b]!, this.k[a]!];
  }
}

export class RegionGrid {
  private readonly sNode: number;
  private readonly sMetro: number;
  private readonly sMid: number;
  private readonly sTier: number;
  private readonly sRoute: number;
  private readonly nodes = new BoundedCache<string, RegionNode>(8192);
  private readonly gg = new BoundedCache<string, [number, number][]>(8192);
  private readonly rng = new BoundedCache<string, [number, number][]>(4096);
  private readonly metros = new BoundedCache<string, [number, number]>(1024);
  private readonly mids = new BoundedCache<string, [number, number]>(2048);
  private readonly metroRngs = new BoundedCache<string, [number, number][]>(512);
  private readonly midRngs = new BoundedCache<string, [number, number][]>(1024);
  private readonly routes = new BoundedCache<string, Route | null>(1024);
  private readonly highwayNear = new BoundedCache<string, Route[]>(64);
  private readonly nationalNear = new BoundedCache<string, Route[]>(256);
  private readonly linkCache = new BoundedCache<string, NodeLink[]>(4096);
  private readonly prunedCache = new BoundedCache<string, NodeLink[]>(4096);
  private readonly edgeCosts = new BoundedCache<string, number>(16384);

  constructor(private readonly terrain: Terrain) {
    const s = terrain.seed;
    this.sNode = subSeed(s, 'roads.nodes');
    this.sMetro = subSeed(s, 'roads.metro');
    this.sMid = subSeed(s, 'roads.mid');
    this.sTier = subSeed(s, 'roads.tier');
    this.sRoute = subSeed(s, 'roads.routes');
  }

  /**
   * Węzeł komórki (i, j). Spośród kilku losowych pozycji wybiera tę
   * najlepszą pod skrzyżowanie: nie w wodzie, możliwie płasko i nisko.
   */
  node(i: number, j: number): RegionNode {
    return this.nodes.getOrCreate(key(i, j), () => {
      const t = this.terrain;
      let best: RegionNode | null = null;
      let bestCost = Infinity;
      for (let k = 0; k < NODE_CANDIDATES; k++) {
        const ox = (toUnitFloat(hash3(this.sNode, i, j, k * 2)) - 0.5) * 2 * NODE_JITTER;
        const oz = (toUnitFloat(hash3(this.sNode, i, j, k * 2 + 1)) - 0.5) * 2 * NODE_JITTER;
        const x = (i + 0.5 + ox) * REGION_SIZE;
        const z = (j + 0.5 + oz) * REGION_SIZE;
        const h = t.heightAt(x, z);
        const slope = (Math.abs(t.heightAt(x + 40, z) - h) + Math.abs(t.heightAt(x, z + 40) - h)) / 40;
        const cost = (h < WATER_LEVEL + 2 ? 1000 : 0) + slope * 200 + Math.max(0, h) * 0.02;
        if (cost < bestCost) {
          bestCost = cost;
          best = { i, j, x, z, y: Math.max(h, MIN_ROAD_Y) };
        }
      }
      return best!;
    });
  }

  // --- Hierarchia osad ---

  /** Tani koszt komórki jako miejsca na miasto: niziny tak, woda i góry nie. */
  private cityCost(seed: number, i: number, j: number): number {
    const h = this.terrain.heightAt((i + 0.5) * REGION_SIZE, (j + 0.5) * REGION_SIZE);
    return (h < WATER_LEVEL + 3 ? 1000 : 0) + Math.max(0, h) * 0.3 + toUnitFloat(hash2(seed, i, j)) * 25;
  }

  /** Komórka dużego miasta w makrokomórce (MI, MJ). */
  metro(MI: number, MJ: number): [number, number] {
    return this.metros.getOrCreate(key(MI, MJ), () => {
      let best: [number, number] = [MI * MACRO + METRO_LO, MJ * MACRO + METRO_LO];
      let bestCost = Infinity;
      for (let dj = METRO_LO; dj <= METRO_HI; dj++) {
        for (let di = METRO_LO; di <= METRO_HI; di++) {
          const i = MI * MACRO + di;
          const j = MJ * MACRO + dj;
          const c = this.cityCost(this.sMetro, i, j);
          if (c < bestCost) {
            bestCost = c;
            best = [i, j];
          }
        }
      }
      return best;
    });
  }

  /** Komórka miasta w komórce MID (MI, MJ); jeśli leży w niej duże miasto, to ono. */
  midRep(MI: number, MJ: number): [number, number] {
    return this.mids.getOrCreate(key(MI, MJ), () => {
      const i0 = MI * MID;
      const j0 = MJ * MID;
      for (let mj = floorDiv(j0, MACRO); mj <= floorDiv(j0 + MID - 1, MACRO); mj++) {
        for (let mi = floorDiv(i0, MACRO); mi <= floorDiv(i0 + MID - 1, MACRO); mi++) {
          const [ci, cj] = this.metro(mi, mj);
          if (ci >= i0 && ci < i0 + MID && cj >= j0 && cj < j0 + MID) return [ci, cj];
        }
      }
      let best: [number, number] = [i0, j0];
      let bestCost = Infinity;
      for (let dj = 0; dj < MID; dj++) {
        for (let di = 0; di < MID; di++) {
          const c = this.cityCost(this.sMid, i0 + di, j0 + dj);
          if (c < bestCost) {
            bestCost = c;
            best = [i0 + di, j0 + dj];
          }
        }
      }
      return best;
    });
  }

  isMetro(i: number, j: number): boolean {
    const [ci, cj] = this.metro(floorDiv(i, MACRO), floorDiv(j, MACRO));
    return ci === i && cj === j;
  }

  isMidRep(i: number, j: number): boolean {
    const [ci, cj] = this.midRep(floorDiv(i, MID), floorDiv(j, MID));
    return ci === i && cj === j;
  }

  /** Deterministyczna liczba z [0, 1) dla węzła (i, j) i celu `salt` (decyzje zależne od seeda). */
  roll(i: number, j: number, salt: number): number {
    return toUnitFloat(hash3(this.sTier, i, j, salt));
  }

  /** Wielkość miejscowości w węźle (i, j). */
  tier(i: number, j: number): SettlementTier {
    if (this.isMetro(i, j)) return 'metro';
    const u = toUnitFloat(hash2(this.sTier, i, j));
    if (this.isMidRep(i, j)) return u < 0.7 ? 'city' : 'town';
    return u < 0.28 ? 'town' : 'village';
  }

  // --- Graf bazowy (Gabriel) i RNG węzłów ---

  private dist2(a: RegionNode, b: RegionNode): number {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    return dx * dx + dz * dz;
  }

  /** Sąsiedzi węzła w grafie Gabriela (planarny graf bazowy wszystkich dróg sieci). */
  gabriel(i: number, j: number): [number, number][] {
    return this.gg.getOrCreate(key(i, j), () => {
      const p = this.node(i, j);
      const out: [number, number][] = [];
      for (let qj = j - GG_REACH; qj <= j + GG_REACH; qj++) {
        for (let qi = i - GG_REACH; qi <= i + GG_REACH; qi++) {
          if (qi === i && qj === j) continue;
          const q = this.node(qi, qj);
          const d2 = this.dist2(p, q);
          if (d2 > GG_MAX * GG_MAX) continue;
          const mx = (p.x + q.x) / 2;
          const mz = (p.z + q.z) / 2;
          const r2 = d2 / 4;
          const ci = Math.floor(mx / REGION_SIZE);
          const cj = Math.floor(mz / REGION_SIZE);
          let empty = true;
          for (let wj = cj - 2; wj <= cj + 2 && empty; wj++) {
            for (let wi = ci - 2; wi <= ci + 2; wi++) {
              if ((wi === i && wj === j) || (wi === qi && wj === qj)) continue;
              const w = this.node(wi, wj);
              const dx = w.x - mx;
              const dz = w.z - mz;
              if (dx * dx + dz * dz < r2) {
                empty = false;
                break;
              }
            }
          }
          if (empty) out.push([qi, qj]);
        }
      }
      return out;
    });
  }

  /** Sąsiedzi węzła w grafie RNG (podgraf Gabriela, kąty między krawędziami ≥ 60°). */
  relative(i: number, j: number): [number, number][] {
    return this.rng.getOrCreate(key(i, j), () => {
      const p = this.node(i, j);
      return this.gabriel(i, j).filter(([qi, qj]) => {
        const q = this.node(qi, qj);
        const d2 = this.dist2(p, q);
        for (let wj = j - GG_REACH; wj <= j + GG_REACH; wj++) {
          for (let wi = i - GG_REACH; wi <= i + GG_REACH; wi++) {
            if ((wi === i && wj === j) || (wi === qi && wj === qj)) continue;
            const w = this.node(wi, wj);
            if (this.dist2(p, w) < d2 && this.dist2(q, w) < d2) return false;
          }
        }
        return true;
      });
    });
  }

  /**
   * Sąsiedzi w RNG zbioru miast rozłożonych po jeden na komórkę siatki
   * `cell`: rep(MI, MJ) daje komórkę regionu miasta.
   */
  private cityNeighbors(MI: number, MJ: number, rep: (MI: number, MJ: number) => [number, number]): [number, number][] {
    const R = 3;
    const [ai, aj] = rep(MI, MJ);
    const a = this.node(ai, aj);
    const out: [number, number][] = [];
    for (let NJ = MJ - R; NJ <= MJ + R; NJ++) {
      for (let NI = MI - R; NI <= MI + R; NI++) {
        if (NI === MI && NJ === MJ) continue;
        const [bi, bj] = rep(NI, NJ);
        const b = this.node(bi, bj);
        const d2 = this.dist2(a, b);
        let ok = true;
        for (let WJ = MJ - R; WJ <= MJ + R && ok; WJ++) {
          for (let WI = MI - R; WI <= MI + R; WI++) {
            if ((WI === MI && WJ === MJ) || (WI === NI && WJ === NJ)) continue;
            const [wi, wj] = rep(WI, WJ);
            const w = this.node(wi, wj);
            if (this.dist2(a, w) < d2 && this.dist2(b, w) < d2) {
              ok = false;
              break;
            }
          }
        }
        if (ok) out.push([NI, NJ]);
      }
    }
    return out;
  }

  /** Makrokomórki dużych miast połączonych autostradą z miastem makrokomórki (MI, MJ). */
  metroNeighbors(MI: number, MJ: number): [number, number][] {
    return this.metroRngs.getOrCreate(key(MI, MJ), () => this.cityNeighbors(MI, MJ, (a, b) => this.metro(a, b)));
  }

  /** Komórki MID miast połączonych drogą krajową z miastem komórki MID (MI, MJ). */
  midNeighbors(MI: number, MJ: number): [number, number][] {
    return this.midRngs.getOrCreate(key(MI, MJ), () => this.cityNeighbors(MI, MJ, (a, b) => this.midRep(a, b)));
  }

  // --- Trasy ---

  /** Szacunkowy koszt przejazdu krawędzią grafu bazowego: długość, wzniesienia, woda. */
  private edgeCost(ai: number, aj: number, bi: number, bj: number): number {
    const k = aj < bj || (aj === bj && ai < bi) ? `${ai},${aj}|${bi},${bj}` : `${bi},${bj}|${ai},${aj}`;
    return this.edgeCosts.getOrCreate(k, () => {
      const a = this.node(ai, aj);
      const b = this.node(bi, bj);
      const len = Math.sqrt(this.dist2(a, b));
      // Próbki wzdłuż cięciwy; ta sama kolejność niezależnie od kierunku.
      const [p, q] = k.startsWith(`${ai},${aj}|`) ? [a, b] : [b, a];
      const SAMPLES = 6;
      let prev = p.y;
      let climb = 0;
      let wet = 0;
      for (let s = 1; s <= SAMPLES; s++) {
        const t = s / SAMPLES;
        const h = s === SAMPLES ? q.y : this.terrain.heightAt(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t);
        climb += Math.abs(h - prev);
        if (h < WATER_LEVEL + 0.5) wet++;
        prev = h;
      }
      return len * (1 + (climb / len) * 12 + wet * 0.35);
    });
  }

  /** Czy krawędź jest częścią którejś autostrady (bez liczenia dróg krajowych). */
  private isHighwayEdge(ai: number, aj: number, bi: number, bj: number): boolean {
    for (const r of this.highwayRoutesNear(floorDiv(ai, MACRO), floorDiv(aj, MACRO))) {
      const ka = r.index.get(key(ai, aj));
      const kb = r.index.get(key(bi, bj));
      if (ka !== undefined && kb !== undefined && Math.abs(ka - kb) === 1) return true;
    }
    return false;
  }

  /**
   * Najtańsza ścieżka po grafie bazowym od węzła A do B w korytarzu wokół
   * odcinka A–B (A*, remisy rozstrzygane po kluczu węzła).
   */
  private findPath(ai: number, aj: number, bi: number, bj: number, width: number, kind: 'highway' | 'national'): [number, number][] | null {
    const a = this.node(ai, aj);
    const b = this.node(bi, bj);
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const ab2 = abx * abx + abz * abz;
    const inCorridor = (n: RegionNode) => {
      let t = ((n.x - a.x) * abx + (n.z - a.z) * abz) / ab2;
      t = Math.max(0, Math.min(1, t));
      const dx = a.x + abx * t - n.x;
      const dz = a.z + abz * t - n.z;
      return dx * dx + dz * dz <= width * width;
    };
    const h = (n: RegionNode) => Math.sqrt(this.dist2(n, b));
    // Stan to (skąd, gdzie): kara za skręt w węźle zależy od poprzedniej krawędzi.
    const turnCost = TURN_COST[kind];
    const startK = `|${key(ai, aj)}`;
    const goalK = key(bi, bj);
    const g = new Map<string, number>([[startK, 0]]);
    const from = new Map<string, string>();
    const closed = new Set<string>();
    const open = new Heap();
    open.push(h(a), startK);
    while (open.size > 0) {
      const sk = open.pop();
      if (closed.has(sk)) continue;
      const bar = sk.indexOf('|');
      const ck = sk.slice(bar + 1);
      if (ck === goalK) {
        const path: [number, number][] = [];
        for (let k: string | undefined = sk; k !== undefined; k = from.get(k)) {
          const [x, y] = k.slice(k.indexOf('|') + 1).split(',');
          path.push([Number(x), Number(y)]);
        }
        return path.reverse();
      }
      closed.add(sk);
      const [cs, cz] = ck.split(',');
      const ci = Number(cs);
      const cj = Number(cz);
      const c = this.node(ci, cj);
      const pk = sk.slice(0, bar);
      let px = 0;
      let pz = 0;
      let pl = 0;
      if (pk) {
        const [ps, pzs] = pk.split(',');
        const p = this.node(Number(ps), Number(pzs));
        px = c.x - p.x;
        pz = c.z - p.z;
        pl = Math.sqrt(px * px + pz * pz);
      }
      const gc = g.get(sk)!;
      for (const [ni, nj] of this.gabriel(ci, cj)) {
        const nk = key(ni, nj);
        if (nk === pk) continue;
        const n = this.node(ni, nj);
        if (!inCorridor(n)) continue;
        const next = `${ck}|${nk}`;
        if (closed.has(next)) continue;
        let cost = this.edgeCost(ci, cj, ni, nj);
        // Droga krajowa nie chce jechać autostradą: woli równoległe krawędzie.
        if (kind === 'national' && this.isHighwayEdge(ci, cj, ni, nj)) cost *= 3;
        if (pl > 0) {
          const qx = n.x - c.x;
          const qz = n.z - c.z;
          const cos = (px * qx + pz * qz) / (pl * Math.sqrt(qx * qx + qz * qz));
          cost += turnCost * (1 - cos);
        }
        const gn = gc + cost;
        const old = g.get(next);
        if (old === undefined || gn < old) {
          g.set(next, gn);
          from.set(next, sk);
          open.push(gn + h(n), next);
        }
      }
    }
    return null;
  }

  private corridorWidth(ai: number, aj: number, bi: number, bj: number): number {
    return Math.max(CORRIDOR_MIN, Math.sqrt(this.dist2(this.node(ai, aj), this.node(bi, bj))) * CORRIDOR_FRACTION);
  }

  /** Trasa między miastami A i B (kolejność argumentów nie ma znaczenia). */
  route(ai: number, aj: number, bi: number, bj: number, kind: 'highway' | 'national'): Route | null {
    if (bj < aj || (bj === aj && bi < ai)) [ai, aj, bi, bj] = [bi, bj, ai, aj];
    return this.routes.getOrCreate(`${kind}:${ai},${aj}|${bi},${bj}`, () => {
      const width = this.corridorWidth(ai, aj, bi, bj);
      const path = this.findPath(ai, aj, bi, bj, width, kind) ?? this.findPath(ai, aj, bi, bj, width * CORRIDOR_RETRY, kind);
      if (!path) return null;
      const index = new Map<string, number>();
      path.forEach(([i, j], k) => index.set(key(i, j), k));
      return { id: hashN(this.sRoute, kind === 'highway' ? 1 : 2, ai, aj, bi, bj), kind, path, index };
    });
  }

  /** Czy węzły trasy A–B (także z szerszego korytarza) mogą leżeć w prostokącie [x0, x1] × [z0, z1]. */
  private mayTouch(ai: number, aj: number, bi: number, bj: number, x0: number, z0: number, x1: number, z1: number): boolean {
    const a = this.node(ai, aj);
    const b = this.node(bi, bj);
    // Węzły trasy leżą w korytarzu, a z tych list korzystamy tylko po to, by
    // sprawdzić, czy dany węzeł leży na trasie: wystarczy szerokość korytarza.
    const w = this.corridorWidth(ai, aj, bi, bj) * CORRIDOR_RETRY;
    return segmentRectDist2(a.x, a.z, b.x, b.z, x0, z0, x1, z1) <= w * w;
  }

  /**
   * Pary miast (komórki regionu A i B), których trasa danej klasy może mieć
   * węzły w komórce (MI, MJ) siatki tej klasy (makro dla autostrad, MID dla
   * dróg krajowych). Para jest brana z obu końców: wystarczy, że jeden leży w oknie.
   */
  private routePairs(kind: 'highway' | 'national', MI: number, MJ: number): [number, number, number, number][] {
    const size = kind === 'highway' ? MACRO : MID;
    const rep = kind === 'highway' ? (a: number, b: number) => this.metro(a, b) : (a: number, b: number) => this.midRep(a, b);
    const neighbors = kind === 'highway' ? (a: number, b: number) => this.metroNeighbors(a, b) : (a: number, b: number) => this.midNeighbors(a, b);
    const span = size * REGION_SIZE;
    const x0 = MI * span;
    const z0 = MJ * span;
    const seen = new Set<string>();
    const out: [number, number, number, number][] = [];
    for (let AJ = MJ - ROUTE_WINDOW; AJ <= MJ + ROUTE_WINDOW; AJ++) {
      for (let AI = MI - ROUTE_WINDOW; AI <= MI + ROUTE_WINDOW; AI++) {
        const [ai, aj] = rep(AI, AJ);
        for (const [BI, BJ] of neighbors(AI, AJ)) {
          const [bi, bj] = rep(BI, BJ);
          const k = aj < bj || (aj === bj && ai < bi) ? `${ai},${aj}|${bi},${bj}` : `${bi},${bj}|${ai},${aj}`;
          if (seen.has(k)) continue;
          seen.add(k);
          if (this.mayTouch(ai, aj, bi, bj, x0, z0, x0 + span, z0 + span)) out.push([ai, aj, bi, bj]);
        }
      }
    }
    return out;
  }

  private routesNear(kind: 'highway' | 'national', MI: number, MJ: number): Route[] {
    const found = new Map<number, Route>();
    for (const [ai, aj, bi, bj] of this.routePairs(kind, MI, MJ)) {
      const r = this.route(ai, aj, bi, bj, kind);
      if (r) found.set(r.id, r);
    }
    return [...found.values()].sort((p, q) => p.id - q.id);
  }

  /** Autostrady, które mogą mieć węzły w makrokomórce (MI, MJ). */
  private highwayRoutesNear(MI: number, MJ: number): Route[] {
    return this.highwayNear.getOrCreate(key(MI, MJ), () => this.routesNear('highway', MI, MJ));
  }

  /** Drogi krajowe, które mogą mieć węzły w komórce MID (MI, MJ). */
  private nationalRoutesNear(MI: number, MJ: number): Route[] {
    return this.nationalNear.getOrCreate(key(MI, MJ), () => this.routesNear('national', MI, MJ));
  }

  /**
   * Rozbija liczenie sieci w okolicy regionu (I, J) na drobne zadania
   * dopisywane do kolejki `queue` (wyprzedzające liczenie na wątku głównym:
   * każde zadanie trwa najwyżej kilkanaście ms). Zadania mogą dopisywać kolejne.
   */
  warmup(I: number, J: number, queue: (() => void)[]): void {
    for (const kind of ['highway', 'national'] as const) {
      const size = kind === 'highway' ? MACRO : MID;
      const cells = new Set<string>();
      // Okno takie jak dla połączeń niżej: kształty dróg sięgają po cięciwy dalszych węzłów.
      for (let dj = -WARM_REACH; dj <= WARM_REACH; dj++) {
        for (let di = -WARM_REACH; di <= WARM_REACH; di++) cells.add(key(floorDiv(I + di, size), floorDiv(J + dj, size)));
      }
      for (const c of cells) {
        const [MI, MJ] = c.split(',').map(Number) as [number, number];
        for (let AJ = MJ - ROUTE_WINDOW; AJ <= MJ + ROUTE_WINDOW; AJ++) {
          for (let AI = MI - ROUTE_WINDOW; AI <= MI + ROUTE_WINDOW; AI++) {
            queue.push(() => void (kind === 'highway' ? this.metroNeighbors(AI, AJ) : this.midNeighbors(AI, AJ)));
          }
        }
        queue.push(() => {
          // Trasy wstawiamy na początek kolejki: muszą być gotowe przed liczeniem połączeń węzłów.
          const tasks = this.routePairs(kind, MI, MJ).map(([ai, aj, bi, bj]) => () => void this.route(ai, aj, bi, bj, kind));
          tasks.push(() => void (kind === 'highway' ? this.highwayRoutesNear(MI, MJ) : this.nationalRoutesNear(MI, MJ)));
          queue.unshift(...tasks);
        });
      }
    }
    // Połączenia węzłów także w szerszym oknie: kształt drogi zależy od cięciw sąsiednich dróg.
    for (let j = J - WARM_REACH; j <= J + WARM_REACH; j++) {
      for (let i = I - WARM_REACH; i <= I + WARM_REACH; i++) queue.push(() => void this.links(i, j));
    }
  }

  /**
   * Wszyscy sąsiedzi połączeni z węzłem (i, j), z klasą drogi i trasami.
   * W węźle zostaje najwyżej MAX_SURFACE dróg naziemnych: nadmiarowe drogi
   * wojewódzkie znikają (o ile drugi koniec ma dość innych połączeń), a ruch
   * z nich przejmują drogi wyższej klasy (w rzeczywistości większość
   * skrzyżowań ma 3 wloty, rzadziej 4).
   */
  links(i: number, j: number): NodeLink[] {
    return this.prunedCache.getOrCreate(key(i, j), () =>
      this.rawLinks(i, j).filter((l) => l.kind !== 'regional' || !(this.wantsDrop(i, j, l.i, l.j) || this.wantsDrop(l.i, l.j, i, j))),
    );
  }

  /**
   * Czy węzeł (i, j) chce pozbyć się drogi wojewódzkiej do (ni, nj): przy więcej
   * niż MAX_SURFACE drogach naziemnych odpadają najdłuższe wojewódzkie, ale
   * tylko te, których drugi koniec ma dość innych dróg (bez ślepych końców).
   */
  private wantsDrop(i: number, j: number, ni: number, nj: number): boolean {
    const raw = this.rawLinks(i, j);
    const surface = raw.filter((l) => l.kind !== 'highway');
    if (surface.length <= MAX_SURFACE) return false;
    const p = this.node(i, j);
    const droppable = surface
      .filter((l) => l.kind === 'regional' && this.rawLinks(l.i, l.j).filter((m) => m.kind !== 'highway').length >= 3)
      .map((l) => ({ l, d: this.dist2(p, this.node(l.i, l.j)) }))
      .sort((u, v) => v.d - u.d || u.l.j - v.l.j || u.l.i - v.l.i);
    return droppable.slice(0, surface.length - MAX_SURFACE).some(({ l }) => l.i === ni && l.j === nj);
  }

  private rawLinks(i: number, j: number): NodeLink[] {
    return this.linkCache.getOrCreate(key(i, j), () => {
      const byNeighbor = new Map<string, NodeLink>();
      const claim = (ni: number, nj: number, kind: 'highway' | 'national', id: number) => {
        const k = key(ni, nj);
        let l = byNeighbor.get(k);
        if (!l) {
          l = { i: ni, j: nj, kind, routes: [] };
          byNeighbor.set(k, l);
        }
        if (kind === 'highway' && l.kind !== 'highway') {
          l.kind = 'highway';
          l.routes = [];
        }
        if (l.kind === kind && !l.routes.includes(id)) l.routes.push(id);
      };
      const self = key(i, j);
      const visit = (routes: Route[]) => {
        for (const r of routes) {
          const k = r.index.get(self);
          if (k === undefined) continue;
          if (k > 0) claim(r.path[k - 1]![0], r.path[k - 1]![1], r.kind, r.id);
          if (k < r.path.length - 1) claim(r.path[k + 1]![0], r.path[k + 1]![1], r.kind, r.id);
        }
      };
      visit(this.highwayRoutesNear(floorDiv(i, MACRO), floorDiv(j, MACRO)));
      visit(this.nationalRoutesNear(floorDiv(i, MID), floorDiv(j, MID)));
      for (const [ni, nj] of this.relative(i, j)) {
        if (!byNeighbor.has(key(ni, nj))) byNeighbor.set(key(ni, nj), { i: ni, j: nj, kind: 'regional', routes: [] });
      }
      // Stała kolejność niezależna od kolejności odkrywania tras.
      const out = [...byNeighbor.values()];
      for (const l of out) l.routes.sort((p, q) => p - q);
      out.sort((p, q) => p.j - q.j || p.i - q.i);
      return out;
    });
  }

  /**
   * Przedłużenie drogi przez węzeł (i, j) dla krawędzi z (fi, fj): sąsiad na
   * tej samej trasie po drugiej stronie węzła albo null (koniec trasy).
   */
  continuation(i: number, j: number, fi: number, fj: number): [number, number] | null {
    const links = this.links(i, j);
    const from = links.find((l) => l.i === fi && l.j === fj);
    if (!from || from.routes.length === 0) return null;
    for (const l of links) {
      if (l === from || l.kind !== from.kind) continue;
      if (l.routes.some((r) => from.routes.includes(r))) return [l.i, l.j];
    }
    return null;
  }
}
