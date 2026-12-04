import { smoothstep } from '../core/math';
import { CHUNK_SIZE, LOD_RESOLUTION } from './constants';
import { junctionShape } from './junctionGeometry';
import { DIRT_HALF_WIDTH, inTunnel, onDeck, ROAD_SPECS, samplePoint, widthFactor, type RoadEdge, type RoadKind, type RoadNetwork } from './roads';
import type { Yard } from './settlements';

/** Skarpa wokół wyrównanego placu zakładu (m). */
const YARD_EMBANKMENT = 14;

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

const KIND_CODE = { national: 0, highway: 1, junction: 2, local: 3, regional: 4, ramp: 5 } as const;
const KIND_OF_CODE = ['national', 'highway', 'junction', 'local', 'regional', 'ramp'] as const;

/**
 * Wybór poziomu przy zapytaniu z wysokością: jezdnia liczy się, jeśli leży
 * najwyżej LEVEL_UP m nad pytającym i najwyżej LEVEL_DOWN m pod nim.
 * Poziomy wiaduktów różnią się o 7,5 m, więc wybór jest jednoznaczny.
 */
const LEVEL_UP = 4;
const LEVEL_DOWN = 4.5;

/** Bufory robocze mieszania wpływu kilku dróg (wspólne: heightAt nie jest współbieżne). */
const fQ: number[] = [];
const order: number[] = [];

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
  /** Płyta mostu: pod nią nie ma gruntu, a po bokach stoją bariery. */
  deck: boolean;
  /** Tunel: nad jezdnią jest góra (teren wyżej niż droga), po bokach ściany. */
  tunnel: boolean;
  /** Droga gruntowa (polny albo leśny dojazd). */
  dirt: boolean;
  /** Punkt leży w kałuży na drodze gruntowej. */
  puddle: boolean;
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
  /** ax, az, bx, bz, ay, by, inner, outer, halfWidth, kind, barrier, drogaId, most dla każdego odcinka. */
  private readonly segs: number[] = [];
  /** Bufory robocze heightAt: najbliższy punkt rdzenia każdej drogi. */
  private readonly capIds: number[] = [];
  private readonly capD: number[] = [];
  private readonly capY: number[] = [];
  /** Bufory robocze heightAt: najsilniejszy wpływ (nasyp, wykop) każdej drogi. */
  private readonly fillIds: number[] = [];
  private readonly fillW: number[] = [];
  private readonly fillD: number[] = [];
  private readonly fillY: number[] = [];
  private readonly fillE: number[] = [];
  private nextRoadId = 0;
  /** Kałuże w obszarze: środek x, z, kierunek osi tx, tz, połowa długości i szerokości. */
  private readonly puddles: number[] = [];
  private readonly buckets: number[][];
  private readonly nb: number;

  constructor(
    readonly x0: number,
    readonly z0: number,
    readonly size: number,
    edges: readonly RoadEdge[],
    roads: RoadNetwork,
    yards: readonly Yard[] = [],
  ) {
    this.nb = Math.ceil(size / BUCKET);
    this.buckets = Array.from({ length: this.nb * this.nb }, () => []);
    const x1 = x0 + size;
    const z1 = z0 + size;

    const pads = new Map<string, { x: number; z: number; y: number; i: number; j: number }>();
    for (const e of edges) {
      // Place tylko w prawdziwych węzłach z drogami naziemnymi (nie na końcu zjazdu przy autostradzie).
      if (e.kind !== 'local') {
        for (const n of [e.a, e.b]) if (Number.isFinite(n.i) && roads.junctionRadius(n.i, n.j) > 0) pads.set(`${n.i},${n.j}`, n);
      }

      // Teren kształtuje klasa drogi (ROAD_SPECS), także pod wąską gruntówką: ma ona szersze, trawiaste
      // pobocze, a grubsza siatka dalszych LOD nie wystaje nad jezdnię. Węższą nawierzchnię uwzględnia pick.
      const spec = ROAD_SPECS[e.kind];
      const hw = spec.halfWidth;
      const inner = hw + spec.flatMargin;
      const outer = inner + spec.embankment;
      if (e.maxX + outer < x0 || e.minX - outer > x1 || e.maxZ + outer < z0 || e.minZ - outer > z1) continue;
      for (const p of e.puddles ?? []) {
        const q = samplePoint(e, p.s);
        const r = p.half + p.width;
        const cx = q.x - q.tz * p.offset;
        const cz = q.z + q.tx * p.offset;
        if (cx + r >= x0 && cx - r <= x1 && cz + r >= z0 && cz - r <= z1) this.puddles.push(cx, cz, q.tx, q.tz, p.half, p.width);
      }
      // Bariera kończy się tam, gdzie geometria przycina jezdnię przy placu.
      const { trimA, trimB } = e;
      const id = this.nextRoadId++;
      for (let k = 0; k < e.count - 1; k++) {
        // Trzon węzła trąbkowego za miejscem, w którym się kończy, nie istnieje.
        if (e.kind === 'highway' && (e.ss[k + 1]! <= trimA - 2 || e.ss[k]! >= trimB + 2)) continue;
        const mid = (e.ss[k]! + e.ss[k + 1]!) / 2;
        // Przewężenie na końcu autostrady: węższa jezdnia, bez bariery.
        const wf = widthFactor(e, mid);
        const barrier = e.kind === 'highway' && wf === 1 && e.ss[k + 1]! > trimA && e.ss[k]! < trimB;
        // 1: płyta mostu, 2: tunel (teren nad drogą zostaje nietknięty).
        const deck = inTunnel(e, mid) ? 2 : onDeck(e, mid) ? 1 : 0;
        const half = hw * wf;
        // Odcinek tuż przed tunelem nie spłaszcza terenu za swoim końcem (w głębi góry, w tunelu).
        // (Wszystkie odcinki, których wpływ sięga za portal: zasięg nasypu i rdzenia.)
        let endMask = 0;
        if (deck !== 2 && e.tunnels) {
          const reach = Math.max(outer, half + MAX_CORE_EXTRA) + 5;
          for (const [ta, tb] of e.tunnels) {
            if (ta >= e.ss[k + 1]! && ta - e.ss[k + 1]! < reach) endMask |= 2;
            if (tb <= e.ss[k]! && e.ss[k]! - tb < reach) endMask |= 1;
          }
        }
        // Flaga: 1 bariera w pasie rozdziału, 2 droga gruntowa.
        const flag = barrier ? 1 : e.surface === 'dirt' ? 2 : 0;
        this.add(e.xs[k]!, e.zs[k]!, e.xs[k + 1]!, e.zs[k + 1]!, e.ys[k]!, e.ys[k + 1]!, inner - hw + half, outer - hw + half, half, KIND_CODE[e.kind], flag, id, deck, endMask);
      }
    }
    for (const y of yards) this.addYard(y);
    for (const p of pads.values()) {
      // Na rondzie „skrzyżowanie” obejmuje całą jezdnię okrężną.
      const r = junctionShape(roads, p.i, p.j)?.roundabout?.outer ?? roads.junctionRadius(p.i, p.j);
      // Teren spłaszczamy pod całym placem (z wyokrągleniami), a „skrzyżowanie” dla pojazdu to sam plac.
      const inner = (junctionShape(roads, p.i, p.j)?.radius ?? r) + PAD_MARGIN;
      this.add(p.x, p.z, p.x, p.z, p.y, p.y, inner, inner + PAD_EMBANKMENT, r, KIND_CODE.junction, 0, this.nextRoadId++, 0);
    }
  }

  /**
   * Plac zakładu jako „plac skrzyżowania” w kształcie stadionu: odcinek wzdłuż
   * dłuższego boku z promieniem pół krótszego. Teren pod nim jest płaski na
   * wysokości końca dojazdu, a pojazd jedzie po betonie.
   */
  private addYard(y: Yard): void {
    const vx = y.ux;
    const vz = y.uz;
    const ux = -vz;
    const uz = vx;
    const long = Math.max(y.w, y.d);
    const short = Math.min(y.w, y.d);
    const [lx, lz] = y.w >= y.d ? [ux, uz] : [vx, vz];
    const half = (long - short) / 2;
    const r = short / 2 + 2;
    this.add(y.x - lx * half, y.z - lz * half, y.x + lx * half, y.z + lz * half, y.y, y.y, r, r + YARD_EMBANKMENT, r, KIND_CODE.junction, 0, this.nextRoadId++, 0);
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
    flag: number,
    roadId: number,
    deck: number,
    endMask = 0,
  ) {
    const reach = Math.max(outer, halfWidth + MAX_CORE_EXTRA);
    const minX = Math.min(ax, bx) - reach;
    const maxX = Math.max(ax, bx) + reach;
    const minZ = Math.min(az, bz) - reach;
    const maxZ = Math.max(az, bz) + reach;
    if (maxX < this.x0 || minX > this.x0 + this.size || maxZ < this.z0 || minZ > this.z0 + this.size) return;

    const index = this.segs.length;
    this.segs.push(ax, az, bx, bz, ay, by, inner, outer, halfWidth, kind, flag, roadId, deck, endMask);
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
    const fIds = this.fillIds;
    const fW = this.fillW;
    const fD = this.fillD;
    const fY = this.fillY;
    const fE = this.fillE;
    let roads = 0;
    let fills = 0;

    for (const o of bucket) {
      const ax = s[o]!;
      const az = s[o + 1]!;
      const dx = s[o + 2]! - ax;
      const dz = s[o + 3]! - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      // Koniec odcinka przy portalu tunelu: za płaszczyzną portalu odcinek nie działa.
      const mask = s[o + 13]!;
      if (mask !== 0 && ((t < 0 && (mask & 1) !== 0) || (t > 1 && (mask & 2) !== 0))) continue;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x - (ax + dx * t);
      const pz = z - (az + dz * t);
      const d = Math.sqrt(px * px + pz * pz);
      const y = s[o + 4]! + (s[o + 5]! - s[o + 4]!) * t;
      const id = s[o + 11]!;
      // Tunel nie przycina ani nie nasypuje terenu.
      if (s[o + 12] === 2) continue;
      if (d <= s[o + 8]! + extra) {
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
      // Płyta mostu nie nasypuje terenu (pod nią jest wolna przestrzeń).
      if (d >= outer || s[o + 12]! >= 1) continue;
      const inner = s[o + 6]!;
      const w = d <= inner ? 1 : 1 - smoothstep(inner, outer, d);
      // Dla każdej drogi jej najsilniejszy wpływ (pełny porządek: wynik nie zależy od kolejności odcinków).
      let r = 0;
      while (r < fills && fIds[r] !== id) r++;
      if (r === fills) {
        fIds[r] = id;
        fW[r] = w;
        fD[r] = d;
        fY[r] = y;
        fE[r] = d - s[o + 8]!;
        fills++;
      } else if (w > fW[r]! || (w === fW[r]! && (d < fD[r]! || (d === fD[r]! && y < fY[r]!)))) {
        fW[r] = w;
        fD[r] = d;
        fY[r] = y;
        fE[r] = d - s[o + 8]!;
      }
    }
    let h = raw;
    if (fills === 1) h = raw + (fY[0]! - raw) * fW[0]!;
    else if (fills > 1) {
      // Kilka dróg: wysokość docelowa to średnia ich wysokości ważona wpływem i bliskością
      // nawierzchni, więc teren między nimi łagodnie przechodzi z jednej w drugą, zamiast
      // tworzyć uskok tam, gdzie zaczyna wygrywać inna droga (np. ulica wychodząca z placu).
      let maxW = 0;
      for (let r = 0; r < fills; r++) {
        const e = fE[r]! > 0 ? 1 + fE[r]! : 1;
        fQ[r] = fW[r]! / (e * e * e);
        if (fW[r]! > maxW) maxW = fW[r]!;
      }
      // Sumujemy w ustalonej kolejności (po wadze i wysokości): ten sam wynik w każdym chunku.
      order.length = fills;
      for (let r = 0; r < fills; r++) order[r] = r;
      order.sort((p, q) => fQ[p]! - fQ[q]! || fY[p]! - fY[q]!);
      let sq = 0;
      let sy = 0;
      for (const r of order) {
        sq += fQ[r]!;
        sy += fQ[r]! * fY[r]!;
      }
      if (sq > 0) h = raw + (sy / sq - raw) * maxW;
    }
    for (let r = 0; r < roads; r++) if (capY[r]! < h) h = capY[r]!;
    return h;
  }

  /** Czy punkt leży w którejś kałuży (elipsa wzdłuż osi drogi). */
  private inPuddle(x: number, z: number): boolean {
    const p = this.puddles;
    for (let i = 0; i < p.length; i += 6) {
      const dx = x - p[i]!;
      const dz = z - p[i + 1]!;
      const a = (dx * p[i + 2]! + dz * p[i + 3]!) / p[i + 4]!;
      const b = (dz * p[i + 2]! - dx * p[i + 3]!) / p[i + 5]!;
      if (a * a + b * b <= 1) return true;
    }
    return false;
  }

  private bucketAt(x: number, z: number): number[] {
    return this.buckets[this.bucketOf(z - this.z0) * this.nb + this.bucketOf(x - this.x0)]!;
  }

  /**
   * Droga, na której (lub najbliżej której) leży punkt: ta, na której nawierzchni
   * punkt jest najgłębiej. Zwraca null, gdy w promieniu wpływu nie ma żadnej drogi.
   * Nie wpływa na generację świata, więc remisy nie muszą mieć pełnego porządku.
   */
  roadAt(x: number, z: number, y?: number): RoadHit | null {
    // Z wysokością pytającego: najpierw jezdnie na jego poziomie (most nad nim albo pod nim się nie liczy).
    return y !== undefined && Number.isFinite(y) ? this.pick(x, z, y) : this.pick(x, z);
  }

  private pick(x: number, z: number, level?: number): RoadHit | null {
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
      if (level !== undefined) {
        const ry = s[o + 4]! + (s[o + 5]! - s[o + 4]!) * t;
        if (ry - level > LEVEL_UP || level - ry > LEVEL_DOWN) continue;
      }
      // Nawierzchnia gruntówki jest węższa niż pas, który droga spłaszcza.
      const inside = (s[o + 10]! === 2 ? Math.min(s[o + 8]!, DIRT_HALF_WIDTH) : s[o + 8]!) - d;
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
      halfWidth: s[best + 10]! === 2 ? Math.min(s[best + 8]!, DIRT_HALF_WIDTH) : s[best + 8]!,
      barrier: s[best + 10]! === 1,
      // W tunelu, jak na moście, po obu stronach jezdni są ściany.
      deck: s[best + 12]! >= 1,
      tunnel: s[best + 12]! === 2,
      dirt: s[best + 10]! === 2,
      puddle: s[best + 10]! === 2 && this.inPuddle(x, z),
    };
  }
}
