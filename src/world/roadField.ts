import { smoothstep } from '../core/math';
import { CHUNK_SIZE, LOD_RESOLUTION } from './constants';
import { ROAD_SPECS, type RoadEdge, type RoadKind, type RoadNetwork } from './roads';

/** Bok kubełka indeksu przestrzennego (m). */
const BUCKET = 32;
/** Dodatkowy płaski margines wokół placu skrzyżowania (m). */
const PAD_MARGIN = 4;
const PAD_EMBANKMENT = 25;

/**
 * Zasięg „rdzenia” drogi poza krawędzią nawierzchni dla każdego LOD: przekątna
 * oczka siatki (+ zapas). Wierzchołek siatki w tym zasięgu nie może leżeć wyżej
 * niż jezdnia, więc żaden trójkąt dotykający jezdni nie wystaje ponad nią.
 */
const CORE_EXTRA = LOD_RESOLUTION.map((res) => (CHUNK_SIZE / res) * 1.4143 + 0.5);
const MAX_CORE_EXTRA = Math.max(...CORE_EXTRA);

const KIND_CODE = { national: 0, highway: 1, junction: 2, local: 3, regional: 4 } as const;
const KIND_OF_CODE = ['national', 'highway', 'junction', 'local', 'regional'] as const;

export type RoadHitKind = RoadKind | 'junction';

/** Najbliższa droga w danym punkcie (dla fizyki pojazdu i asystenta pasa). */
export interface RoadHit {
  kind: RoadHitKind;
  /** Odległość od krawędzi nawierzchni do punktu: dodatnia = na jezdni (m). */
  inside: number;
  /** Odległość od osi, dodatnia w prawo od kierunku tx, tz (0 na placu). */
  offset: number;
  /** Kierunek osi (jednostkowy, a → b); 0, 0 na placu skrzyżowania. */
  tx: number;
  tz: number;
  /** Wysokość osi jezdni w rzucie punktu (bez ROAD_SURFACE_OFFSET). */
  y: number;
  halfWidth: number;
  /** Czy w tym miejscu stoi bariera w pasie rozdziału. */
  barrier: boolean;
}

/**
 * „Pole dróg” dla prostokątnego obszaru (zwykle jednego chunku): mówi, jak
 * bardzo i do jakiej wysokości drogi spłaszczają teren w danym punkcie.
 *
 * Odcinki osi dróg (i place skrzyżowań jako odcinki zerowej długości) są
 * rozłożone do kubełków 32 × 32 m, więc zapytanie sprawdza tylko kilka-
 * dziesiąt odcinków. Wynik nie zależy od kolejności odcinków (pełny porządek
 * przy remisach), dzięki czemu sąsiednie chunki liczą na wspólnej krawędzi
 * identyczne wysokości.
 */
export class RoadField {
  /** ax, az, bx, bz, ay, by, inner, outer, halfWidth, kind, barrier, drogaId dla każdego odcinka. */
  private readonly segs: number[] = [];
  /** Bufory robocze heightAt: najbliższy punkt rdzenia każdej drogi. */
  private readonly capIds: number[] = [];
  private readonly capD: number[] = [];
  private readonly capY: number[] = [];
  private nextRoadId = 0;
  private readonly buckets: number[][];
  private readonly nb: number;

  constructor(
    readonly x0: number,
    readonly z0: number,
    readonly size: number,
    edges: readonly RoadEdge[],
    roads: RoadNetwork,
  ) {
    this.nb = Math.ceil(size / BUCKET);
    this.buckets = Array.from({ length: this.nb * this.nb }, () => []);
    const x1 = x0 + size;
    const z1 = z0 + size;

    const pads = new Map<string, { x: number; z: number; y: number; i: number; j: number }>();
    for (const e of edges) {
      if (e.kind !== 'local') {
        pads.set(`${e.a.i},${e.a.j}`, e.a);
        pads.set(`${e.b.i},${e.b.j}`, e.b);
      }

      const spec = ROAD_SPECS[e.kind];
      const inner = spec.halfWidth + spec.flatMargin;
      const outer = inner + spec.embankment;
      if (e.maxX + outer < x0 || e.minX - outer > x1 || e.maxZ + outer < z0 || e.minZ - outer > z1) continue;
      // Bariera kończy się tam, gdzie geometria przycina jezdnię przy placu.
      const { trimA, trimB } = e;
      const id = this.nextRoadId++;
      for (let k = 0; k < e.count - 1; k++) {
        const barrier = e.kind === 'highway' && e.ss[k + 1]! > trimA && e.ss[k]! < trimB;
        this.add(e.xs[k]!, e.zs[k]!, e.xs[k + 1]!, e.zs[k + 1]!, e.ys[k]!, e.ys[k + 1]!, inner, outer, spec.halfWidth, KIND_CODE[e.kind], barrier, id);
      }
    }
    for (const p of pads.values()) {
      const r = roads.junctionRadius(p.i, p.j);
      const inner = r + PAD_MARGIN;
      this.add(p.x, p.z, p.x, p.z, p.y, p.y, inner, inner + PAD_EMBANKMENT, r, KIND_CODE.junction, false, this.nextRoadId++);
    }
  }

  private add(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    ay: number,
    by: number,
    inner: number,
    outer: number,
    halfWidth: number,
    kind: number,
    barrier: boolean,
    roadId: number,
  ) {
    const reach = Math.max(outer, halfWidth + MAX_CORE_EXTRA);
    const minX = Math.min(ax, bx) - reach;
    const maxX = Math.max(ax, bx) + reach;
    const minZ = Math.min(az, bz) - reach;
    const maxZ = Math.max(az, bz) + reach;
    if (maxX < this.x0 || minX > this.x0 + this.size || maxZ < this.z0 || minZ > this.z0 + this.size) return;

    const index = this.segs.length;
    this.segs.push(ax, az, bx, bz, ay, by, inner, outer, halfWidth, kind, barrier ? 1 : 0, roadId);
    const bx0 = this.bucketOf(minX - this.x0);
    const bx1 = this.bucketOf(maxX - this.x0);
    const bz0 = this.bucketOf(minZ - this.z0);
    const bz1 = this.bucketOf(maxZ - this.z0);
    for (let j = bz0; j <= bz1; j++) for (let i = bx0; i <= bx1; i++) this.buckets[j * this.nb + i]!.push(index);
  }

  private bucketOf(local: number): number {
    return Math.max(0, Math.min(this.nb - 1, Math.floor(local / BUCKET)));
  }

  /**
   * Wysokość terenu po spłaszczeniu przez drogi; raw to naturalna wysokość w (x, z).
   * Poza zwykłym spłaszczeniem (skarpy) teren w rdzeniu którejkolwiek drogi jest
   * przycinany do wysokości jej najbliższego punktu, a przy kilku drogach do
   * najniższej z nich: wyżej biegnąca droga może wtedy „wisieć” jak na nasypie
   * (zasłania to ścianka jezdni), ale nigdy nie znika pod ziemią.
   */
  heightAt(x: number, z: number, raw: number, lod = 0): number {
    const bucket = this.bucketAt(x, z);
    const s = this.segs;
    const extra = CORE_EXTRA[lod] ?? MAX_CORE_EXTRA;
    const ids = this.capIds;
    const capD = this.capD;
    const capY = this.capY;
    let roads = 0;
    let bestW = 0;
    let bestD = Infinity;
    let bestY = 0;

    for (const o of bucket) {
      const ax = s[o]!;
      const az = s[o + 1]!;
      const dx = s[o + 2]! - ax;
      const dz = s[o + 3]! - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x - (ax + dx * t);
      const pz = z - (az + dz * t);
      const d = Math.sqrt(px * px + pz * pz);
      const y = s[o + 4]! + (s[o + 5]! - s[o + 4]!) * t;
      if (d <= s[o + 8]! + extra) {
        const id = s[o + 11]!;
        let r = 0;
        while (r < roads && ids[r] !== id) r++;
        if (r === roads) {
          ids[r] = id;
          capD[r] = d;
          capY[r] = y;
          roads++;
        } else if (d < capD[r]! || (d === capD[r]! && y < capY[r]!)) {
          capD[r] = d;
          capY[r] = y;
        }
      }
      const outer = s[o + 7]!;
      if (d >= outer) continue;
      const inner = s[o + 6]!;
      const w = d <= inner ? 1 : 1 - smoothstep(inner, outer, d);
      if (w > bestW || (w === bestW && (d < bestD || (d === bestD && y < bestY)))) {
        bestW = w;
        bestD = d;
        bestY = y;
      }
    }
    let h = bestW === 0 ? raw : raw + (bestY - raw) * bestW;
    for (let r = 0; r < roads; r++) if (capY[r]! < h) h = capY[r]!;
    return h;
  }

  private bucketAt(x: number, z: number): number[] {
    return this.buckets[this.bucketOf(z - this.z0) * this.nb + this.bucketOf(x - this.x0)]!;
  }

  /**
   * Droga, na której (lub najbliżej której) leży punkt: ta, na której nawierzchni
   * punkt jest najgłębiej. Zwraca null, gdy w promieniu wpływu nie ma żadnej drogi.
   * Nie wpływa na generację świata, więc remisy nie muszą mieć pełnego porządku.
   */
  roadAt(x: number, z: number): RoadHit | null {
    const s = this.segs;
    let best = -1;
    let bestInside = -Infinity;
    let bestT = 0;
    let bestOffset = 0;
    let bestLen = 0;

    for (const o of this.bucketAt(x, z)) {
      const ax = s[o]!;
      const az = s[o + 1]!;
      const dx = s[o + 2]! - ax;
      const dz = s[o + 3]! - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x - (ax + dx * t);
      const pz = z - (az + dz * t);
      const d = Math.sqrt(px * px + pz * pz);
      if (d >= s[o + 7]!) continue;
      const inside = s[o + 8]! - d;
      if (inside > bestInside) {
        best = o;
        bestInside = inside;
        bestT = t;
        bestLen = Math.sqrt(len2);
        // Prawa normalna kierunku (dx, dz) to (−dz, dx).
        bestOffset = bestLen > 0 ? (px * -dz + pz * dx) / bestLen : 0;
      }
    }
    if (best < 0) return null;
    const kind = KIND_OF_CODE[s[best + 9]!]!;
    return {
      kind,
      inside: bestInside,
      offset: bestOffset,
      tx: bestLen > 0 ? (s[best + 2]! - s[best]!) / bestLen : 0,
      tz: bestLen > 0 ? (s[best + 3]! - s[best + 1]!) / bestLen : 0,
      y: s[best + 4]! + (s[best + 5]! - s[best + 4]!) * bestT,
      halfWidth: s[best + 8]!,
      barrier: s[best + 10]! === 1,
    };
  }
}
