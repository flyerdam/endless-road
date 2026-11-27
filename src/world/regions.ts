import { BoundedCache } from '../core/cache';
import { hash1, hash2, hash3, subSeed, toUnitFloat } from '../core/hash';
import { REGION_SIZE } from './constants';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Warstwa regionów: siatka komórek REGION_SIZE × REGION_SIZE, w każdej
 * jeden węzeł sieci dróg, oraz reguły, które węzły są połączone.
 *
 * Każda decyzja jest czystą funkcją (seed, współrzędne), więc obie strony
 * połączenia zgadzają się bez komunikacji, a sieć można liczyć lokalnie
 * w dowolnym miejscu nieskończonego świata.
 *
 * Spójność sieci jest gwarantowana konstrukcyjnie:
 * 1. W każdym paśmie ROW_BAND wierszy jest dokładnie jeden „wiersz autostrady”
 *    (cały wiersz połączony autostradą), analogicznie dla kolumn. Wiersze
 *    i kolumny autostrad przecinają się, więc tworzą jedną spójną kratę.
 * 2. Każdy inny węzeł ma „rodzica”: sąsiada bliższego najbliższej autostradzie.
 *    Połączenie z rodzicem zawsze istnieje, więc z każdego węzła da się
 *    dojechać do autostrady.
 * Pozostałe połączenia są losowe i nadają sieci nieregularny charakter.
 */

const ROW_BAND = 6;
const COL_BAND = 5;
const P_EXTRA_H = 0.35;
const P_EXTRA_V = 0.35;
const P_DIAGONAL = 0.1;
/** Maksymalne przesunięcie węzła od środka komórki (ułamek REGION_SIZE). */
const NODE_JITTER = 0.25;
const NODE_CANDIDATES = 5;

/** Najniższa wysokość jezdni: drogi przez jeziora idą groblą. */
export const MIN_ROAD_Y = WATER_LEVEL + 1.2;

export type LinkKind = 'highway' | 'national';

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
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

export class RegionGrid {
  private readonly sRow: number;
  private readonly sCol: number;
  private readonly sNode: number;
  private readonly sLink: number;
  private readonly sParent: number;
  private readonly nodes = new BoundedCache<string, RegionNode>(1024);

  constructor(private readonly terrain: Terrain) {
    const s = terrain.seed;
    this.sRow = subSeed(s, 'roads.highwayRows');
    this.sCol = subSeed(s, 'roads.highwayCols');
    this.sNode = subSeed(s, 'roads.nodes');
    this.sLink = subSeed(s, 'roads.links');
    this.sParent = subSeed(s, 'roads.parent');
  }

  isHighwayRow(j: number): boolean {
    return mod(j, ROW_BAND) === hash1(this.sRow, Math.floor(j / ROW_BAND)) % ROW_BAND;
  }

  isHighwayCol(i: number): boolean {
    return mod(i, COL_BAND) === hash1(this.sCol, Math.floor(i / COL_BAND)) % COL_BAND;
  }

  /** Odległość (w komórkach) i kierunek do najbliższego wiersza/kolumny autostrady. */
  private nearest(isHighway: (k: number) => boolean, k: number, band: number): { dist: number; dir: number } {
    if (isHighway(k)) return { dist: 0, dir: 0 };
    for (let d = 1; d < band * 2; d++) {
      if (isHighway(k + d)) return { dist: d, dir: 1 };
      if (isHighway(k - d)) return { dist: d, dir: -1 };
    }
    throw new Error('Brak autostrady w paśmie: naruszona gwarancja konstrukcji');
  }

  /** Rodzic węzła (sąsiad bliżej autostrady) albo null dla węzła na autostradzie. */
  parent(i: number, j: number): [number, number] | null {
    const r = this.nearest((k) => this.isHighwayRow(k), j, ROW_BAND);
    const c = this.nearest((k) => this.isHighwayCol(k), i, COL_BAND);
    if (r.dist === 0 || c.dist === 0) return null;
    let vertical: boolean;
    if (r.dist !== c.dist) vertical = r.dist < c.dist;
    else vertical = (hash2(this.sParent, i, j) & 1) === 0;
    return vertical ? [i, j + r.dir] : [i + c.dir, j];
  }

  private isParentLink(i1: number, j1: number, i2: number, j2: number): boolean {
    const p1 = this.parent(i1, j1);
    if (p1 && p1[0] === i2 && p1[1] === j2) return true;
    const p2 = this.parent(i2, j2);
    return p2 !== null && p2[0] === i1 && p2[1] === j1;
  }

  /** Połączenie (i, j) — (i + 1, j). */
  hLink(i: number, j: number): LinkKind | null {
    if (this.isHighwayRow(j)) return 'highway';
    if (this.isParentLink(i, j, i + 1, j) || toUnitFloat(hash3(this.sLink, i, j, 0)) < P_EXTRA_H) return 'national';
    return null;
  }

  /** Połączenie (i, j) — (i, j + 1). */
  vLink(i: number, j: number): LinkKind | null {
    if (this.isHighwayCol(i)) return 'highway';
    if (this.isParentLink(i, j, i, j + 1) || toUnitFloat(hash3(this.sLink, i, j, 1)) < P_EXTRA_V) return 'national';
    return null;
  }

  /**
   * Przekątna w bloku (i, j)…(i + 1, j + 1): 0 brak, 1 łączy (i, j)–(i + 1, j + 1),
   * 2 łączy (i + 1, j)–(i, j + 1). Najwyżej jedna na blok, więc przekątne się nie krzyżują.
   */
  diagonal(i: number, j: number): 0 | 1 | 2 {
    const r = toUnitFloat(hash3(this.sLink, i, j, 2));
    if (r < P_DIAGONAL) return 1;
    if (r < P_DIAGONAL * 2) return 2;
    return 0;
  }

  /** Wszyscy sąsiedzi połączeni z węzłem (i, j). */
  links(i: number, j: number): NodeLink[] {
    const out: NodeLink[] = [];
    const add = (di: number, dj: number, kind: LinkKind | null) => {
      if (kind) out.push({ i: i + di, j: j + dj, kind });
    };
    add(1, 0, this.hLink(i, j));
    add(-1, 0, this.hLink(i - 1, j));
    add(0, 1, this.vLink(i, j));
    add(0, -1, this.vLink(i, j - 1));
    add(1, 1, this.diagonal(i, j) === 1 ? 'national' : null);
    add(-1, -1, this.diagonal(i - 1, j - 1) === 1 ? 'national' : null);
    add(1, -1, this.diagonal(i, j - 1) === 2 ? 'national' : null);
    add(-1, 1, this.diagonal(i - 1, j) === 2 ? 'national' : null);
    return out;
  }

  /**
   * Węzeł komórki (i, j). Spośród kilku losowych pozycji wybiera tę
   * najlepszą pod skrzyżowanie: nie w wodzie, możliwie płasko i nisko.
   */
  node(i: number, j: number): RegionNode {
    return this.nodes.getOrCreate(`${i},${j}`, () => {
      const t = this.terrain;
      let best: RegionNode | null = null;
      let bestCost = Infinity;
      for (let k = 0; k < NODE_CANDIDATES; k++) {
        const ox = (toUnitFloat(hash3(this.sNode, i, j, k * 2)) - 0.5) * 2 * NODE_JITTER;
        const oz = (toUnitFloat(hash3(this.sNode, i, j, k * 2 + 1)) - 0.5) * 2 * NODE_JITTER;
        const x = (i + 0.5 + ox) * REGION_SIZE;
        const z = (j + 0.5 + oz) * REGION_SIZE;
        const h = t.heightAt(x, z);
        const slope =
          (Math.abs(t.heightAt(x + 40, z) - t.heightAt(x - 40, z)) + Math.abs(t.heightAt(x, z + 40) - t.heightAt(x, z - 40))) / 80;
        const cost = (h < WATER_LEVEL + 2 ? 1000 : 0) + slope * 200 + Math.max(0, h) * 0.02;
        if (cost < bestCost) {
          bestCost = cost;
          best = { i, j, x, z, y: Math.max(h, MIN_ROAD_Y) };
        }
      }
      return best!;
    });
  }
}
