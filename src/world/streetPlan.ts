import { hashN, toUnitFloat } from '../core/hash';
import type { Noise2D } from '../core/noise';
import { MIN_ROAD_Y, type RegionNode, type SettlementTier } from './regions';
import { limitGrade, onDeck, ROAD_SPECS, sampleHermite, smooth, type RoadEdge } from './roads';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Generator ulic miejscowości (silnik świata v2, krok 2.4): jeden mechanizm
 * dla dużego miasta, miasta, miasteczka i wsi, różniący się parametrami.
 *
 * 1. Siatka w lokalnym układzie (u wzdłuż głównej drogi, v w poprzek):
 *    kwartały rosną od centrum (zwarte śródmieście) ku obrzeżom, a węzły
 *    siatki są przesunięte losowo, tym mocniej, im dalej od centrum.
 * 2. Kształt: węzeł zostaje, jeśli leży w promieniu zmienionym szumem, nie
 *    w wodzie, nie na stromym zboczu i nie przy autostradzie. Węzeł tuż przy
 *    drodze sieci zostaje do niej „przyklejony” (skrzyżowanie T).
 * 3. Odcinki siatki: w środku wszystkie, dalej coraz rzadziej. Odcinek, który
 *    przecina drogę sieci, dzielimy na dwa kończące się na niej; odcinki
 *    przecinające autostradę albo biegnące tuż wzdłuż drogi odrzucamy.
 * 4. Zostaje tylko to, co łączy się z siecią dróg (BFS od skrzyżowań z nią).
 * 5. Ulice to ciągi odcinków wzdłuż jednej linii siatki. Wysokości węzłów
 *    siatki są wspólne dla wszystkich ulic, które się w nich spotykają, więc
 *    na skrzyżowaniach jezdnie leżą dokładnie na tej samej wysokości.
 *
 * Wszystkie decyzje wynikają z hashy i terenu (+, −, ×, ÷, sqrt).
 */

export interface StreetPlanOptions {
  id: string;
  seed: number;
  /** Centrum (węzeł sieci albo środek wsi). */
  x: number;
  z: number;
  radius: number;
  tier: SettlementTier;
  /** Oś u siatki (jednostkowa), zwykle wzdłuż głównej drogi. */
  ux: number;
  uz: number;
  /** Drogi sieci w okolicy: arterie, do których podłączamy ulice, i przeszkody. */
  roads: readonly RoadEdge[];
  terrain: Terrain;
  /** Szum kształtu miejscowości, ok. −1…1. */
  shape: Noise2D;
  /**
   * Plac skrzyżowania w centrum (węzeł sieci): wysokość i promień. Ulice mogą
   * do niego dochodzić między drogami sieci, więc każdy sektor miasta (także
   * odcięty autostradami) ma połączenie. null dla wsi poza węzłami.
   */
  plaza: { y: number; radius: number } | null;
  /** Liczniki odrzuceń (diagnostyka, tylko testy). */
  stats?: Record<string, number>;
}

export interface StreetPlan {
  streets: RoadEdge[];
  /** Rynek: cztery narożniki kwartału bez zabudowy w centrum (albo null). */
  square: [number, number][] | null;
}

interface GridParams {
  /** Długość kwartału w centrum (w poprzek osi u) i na obrzeżach (m). */
  block: number;
  outer: number;
  /** Ile razy kwartał jest dłuższy wzdłuż osi u niż w poprzek. */
  aspect: number;
  /** Przesunięcie węzłów siatki: ułamek kwartału w centrum i na obrzeżach. */
  jitter: number;
  outerJitter: number;
  /** Do tej części promienia ulice są wszystkie, dalej coraz rzadsze. */
  full: number;
  /** Najmniejsze prawdopodobieństwo odcinka na skraju. */
  sparse: number;
}

const GRID: Record<SettlementTier, GridParams> = {
  metro: { block: 85, outer: 200, aspect: 1.4, jitter: 0.08, outerJitter: 0.3, full: 0.6, sparse: 0.4 },
  city: { block: 85, outer: 180, aspect: 1.35, jitter: 0.1, outerJitter: 0.3, full: 0.55, sparse: 0.35 },
  town: { block: 90, outer: 160, aspect: 1.3, jitter: 0.12, outerJitter: 0.3, full: 0.5, sparse: 0.3 },
  village: { block: 70, outer: 100, aspect: 1.9, jitter: 0.18, outerJitter: 0.3, full: 0.35, sparse: 0.35 },
};

/** Odległość od autostrady, w której nie ma ulic (m poza krawędzią jezdni). */
const HIGHWAY_CLEARANCE = 35;
/** Węzeł siatki bliżej drogi sieci niż tyle metrów przyklejamy do niej. */
const SNAP = 32;
/** Odcinek, którego środek jest tak blisko drogi sieci, biegnie wzdłuż niej: odrzucamy. */
const PARALLEL = 24;
const MIN_SEGMENT = 30;
const BUCKET = 64;

interface Vertex {
  x: number;
  z: number;
  y: number;
  /** Indeksy siatki (NaN dla punktów podziału na drogach sieci). */
  k: number;
  l: number;
  /** Droga sieci, na której leży węzeł (skrzyżowanie T), i połowa jej szerokości. */
  host: RoadEdge | null;
  hostHalf: number;
  /** Miejsce węzła na drodze sieci (m od jej początku), gdy host != null. */
  hs?: number;
  /** Plac skrzyżowania w centrum (też koniec ulicy, jak droga sieci). */
  plaza?: boolean;
}

/** Płaski wlot ulicy za krawędzią drogi, z której odchodzi (m). */
const LANDING = 6;
/** Płaski odcinek ulicy po obu stronach skrzyżowania ulic (m). */
const KNOT_FLAT = 4;

/** Długość płaskiego odcinka ulicy przy węźle v: skrzyżowanie leży na jednej wysokości. */
function flatOf(v: Vertex): number {
  return v.host || v.plaza ? v.hostHalf + LANDING : KNOT_FLAT;
}

interface Segment {
  a: number;
  b: number;
  /** 0: wzdłuż osi u (linia l stała), 1: wzdłuż v, 2: wylot z placu w centrum. */
  dir: 0 | 1 | 2;
  line: number;
  /** Pozycja na linii (do porządkowania w ciągi). */
  order: number;
}

/** Indeks przestrzenny próbek dróg sieci. */
class RoadIndex {
  private readonly buckets = new Map<string, [RoadEdge, number][]>();

  constructor(roads: readonly RoadEdge[], x0: number, z0: number, x1: number, z1: number) {
    for (const e of roads) {
      if (e.maxX < x0 || e.minX > x1 || e.maxZ < z0 || e.minZ > z1) continue;
      for (let k = 0; k < e.count - 1; k++) {
        // Autostrada istnieje tylko między miejscami przycięcia (trzon węzła trąbkowego).
        if (e.kind === 'highway' && (e.ss[k + 1]! <= e.trimA || e.ss[k]! >= e.trimB)) continue;
        // Pod mostem łącznicy ulica może przejść (most nie jest dla niej przeszkodą).
        if (e.kind === 'ramp' && onDeck(e, (e.ss[k]! + e.ss[k + 1]!) / 2)) continue;
        const mx = (e.xs[k]! + e.xs[k + 1]!) / 2;
        const mz = (e.zs[k]! + e.zs[k + 1]!) / 2;
        if (mx < x0 || mx > x1 || mz < z0 || mz > z1) continue;
        const key = `${Math.floor(mx / BUCKET)},${Math.floor(mz / BUCKET)}`;
        let list = this.buckets.get(key);
        if (!list) this.buckets.set(key, (list = []));
        list.push([e, k]);
      }
    }
  }

  /** Najbliższy punkt dróg sieci w promieniu r: droga, s, odległość od osi. */
  nearest(x: number, z: number, r: number, filter: (e: RoadEdge) => boolean): { e: RoadEdge; s: number; d: number; px: number; pz: number } | null {
    let best: { e: RoadEdge; s: number; d: number; px: number; pz: number } | null = null;
    const b0 = Math.floor((x - r) / BUCKET);
    const b1 = Math.floor((x + r) / BUCKET);
    const c0 = Math.floor((z - r) / BUCKET);
    const c1 = Math.floor((z + r) / BUCKET);
    for (let c = c0; c <= c1; c++) {
      for (let b = b0; b <= b1; b++) {
        for (const [e, k] of this.buckets.get(`${b},${c}`) ?? []) {
          if (!filter(e)) continue;
          const ax = e.xs[k]!;
          const az = e.zs[k]!;
          const dx = e.xs[k + 1]! - ax;
          const dz = e.zs[k + 1]! - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
          const px = ax + dx * t;
          const pz = az + dz * t;
          const d = Math.sqrt((px - x) * (px - x) + (pz - z) * (pz - z));
          if (d <= r && (!best || d < best.d || (d === best.d && e.id < best.e.id))) {
            best = { e, s: e.ss[k]! + (e.ss[k + 1]! - e.ss[k]!) * t, d, px, pz };
          }
        }
      }
    }
    return best;
  }

  /** Przecięcia odcinka P–Q z drogami sieci (bez końców odcinka): parametr t na P–Q, droga, s. */
  crossings(px: number, pz: number, qx: number, qz: number): { t: number; e: RoadEdge; s: number }[] {
    const out: { t: number; e: RoadEdge; s: number }[] = [];
    const seen = new Set<string>();
    const b0 = Math.floor(Math.min(px, qx) / BUCKET);
    const b1 = Math.floor(Math.max(px, qx) / BUCKET);
    const c0 = Math.floor(Math.min(pz, qz) / BUCKET);
    const c1 = Math.floor(Math.max(pz, qz) / BUCKET);
    const rx = qx - px;
    const rz = qz - pz;
    for (let c = c0; c <= c1; c++) {
      for (let b = b0; b <= b1; b++) {
        for (const [e, k] of this.buckets.get(`${b},${c}`) ?? []) {
          const key = `${e.id}#${k}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const ax = e.xs[k]!;
          const az = e.zs[k]!;
          const sx = e.xs[k + 1]! - ax;
          const sz = e.zs[k + 1]! - az;
          const den = rx * sz - rz * sx;
          if (den === 0) continue;
          const t = ((ax - px) * sz - (az - pz) * sx) / den;
          const u = ((ax - px) * rz - (az - pz) * rx) / den;
          if (t > 0 && t < 1 && u >= 0 && u < 1) out.push({ t, e, s: e.ss[k]! + (e.ss[k + 1]! - e.ss[k]!) * u });
        }
      }
    }
    return out.sort((p, q) => p.t - q.t);
  }
}

function dist(ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  return Math.sqrt(dx * dx + dz * dz);
}

/** Czy odcinek P–Q przecina odcinek A–B (we wnętrzu obu, z zapasem kilku metrów na promień ulicy). */
function segmentsCross(px: number, pz: number, qx: number, qz: number, A: { x: number; z: number }, B: { x: number; z: number }): boolean {
  const rx = qx - px;
  const rz = qz - pz;
  const sx = B.x - A.x;
  const sz = B.z - A.z;
  const den = rx * sz - rz * sx;
  if (den === 0) return false;
  const t = ((A.x - px) * sz - (A.z - pz) * sx) / den;
  const u = ((A.x - px) * rz - (A.z - pz) * rx) / den;
  const lr = Math.sqrt(rx * rx + rz * rz) || 1;
  const ls = Math.sqrt(sx * sx + sz * sz) || 1;
  const m = 6;
  return t > -m / lr && t < 1 + m / lr && u > -m / ls && u < 1 + m / ls;
}

/** Wysokość jezdni drogi sieci w odległości s od początku. */
function roadY(e: RoadEdge, s: number): number {
  let lo = 0;
  let hi = e.count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.ss[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const span = e.ss[hi]! - e.ss[lo]!;
  const t = span > 0 ? (s - e.ss[lo]!) / span : 0;
  return e.ys[lo]! + (e.ys[hi]! - e.ys[lo]!) * t;
}

/** Pozycje linii siatki na jednej osi: ±pierwszy/2, a dalej coraz rzadziej. */
function axisLines(first: number, spacing: (p: number) => number, limit: number): number[] {
  const pos: number[] = [];
  for (let p = first / 2; p < limit; p += spacing(p)) pos.push(p);
  return [...pos.map((p) => -p).reverse(), ...pos];
}

export function planStreets(o: StreetPlanOptions): StreetPlan {
  const g = GRID[o.tier];
  const R = o.radius;
  const vx = -o.uz;
  const vz = o.ux;
  const reach = R * 1.4;
  const spacing = (p: number) => g.block + (g.outer - g.block) * Math.min(1, Math.abs(p) / R);
  const us = axisLines(g.block * g.aspect, (p) => spacing(p) * g.aspect, reach);
  const vs = axisLines(g.block, spacing, reach);
  const index = new RoadIndex(o.roads, o.x - reach - 300, o.z - reach - 300, o.x + reach + 300, o.z + reach + 300);
  // Zjazdy traktujemy jak autostradę: ulice ich nie dotykają.
  const isHighway = (e: RoadEdge) => e.kind === 'highway' || e.kind === 'ramp';
  const isArterial = (e: RoadEdge) => e.kind === 'national' || e.kind === 'regional';
  const HW = ROAD_SPECS.highway.halfWidth;

  // 1. Węzły siatki.
  const verts: Vertex[] = [];
  const at = new Int32Array(us.length * vs.length).fill(-1);
  for (let k = 0; k < us.length; k++) {
    for (let l = 0; l < vs.length; l++) {
      const u = us[k]!;
      const v = vs[l]!;
      const d0 = Math.sqrt(u * u + v * v) / R;
      const jit = g.jitter + (g.outerJitter - g.jitter) * Math.min(1, d0);
      const ju = (toUnitFloat(hashN(o.seed, k, l, 1)) - 0.5) * 2 * jit * spacing(u) * g.aspect;
      const jv = (toUnitFloat(hashN(o.seed, k, l, 2)) - 0.5) * 2 * jit * spacing(v);
      let x = o.x + o.ux * (u + ju) + vx * (v + jv);
      let z = o.z + o.uz * (u + ju) + vz * (v + jv);
      const dx = x - o.x;
      const dz = z - o.z;
      const d = Math.sqrt(dx * dx + dz * dz) / R;
      const why = (r: string) => {
        if (o.stats) o.stats[r] = (o.stats[r] ?? 0) + 1;
      };
      if (d > 1 + 0.3 * o.shape(x, z)) {
        why('v:shape');
        continue;
      }
      if (index.nearest(x, z, HW + HIGHWAY_CLEARANCE, isHighway)) {
        why('v:highway');
        continue;
      }
      const near = index.nearest(x, z, SNAP, isArterial);
      let y: number;
      let host: RoadEdge | null = null;
      let hs = 0;
      if (near) {
        x = near.px;
        z = near.pz;
        host = near.e;
        hs = near.s;
        y = roadY(near.e, near.s);
      } else {
        const t = o.terrain;
        const h = t.heightAt(x, z);
        // Suma spadków w dwóch kierunkach: 0,42 to ok. 20% w najgorszym kierunku.
        const slope = (Math.abs(t.heightAt(x + 20, z) - h) + Math.abs(t.heightAt(x, z + 20) - h)) / 20;
        if (h < WATER_LEVEL + 1.5 || slope > 0.42) {
          why(h < WATER_LEVEL + 1.5 ? 'v:water' : 'v:slope');
          continue;
        }
        why('v:ok');
        y = Math.max(h, MIN_ROAD_Y);
      }
      at[k * vs.length + l] = verts.length;
      verts.push({ x, z, y, k, l, host, hostHalf: host ? ROAD_SPECS[host.kind].halfWidth : 0, hs });
    }
  }

  // 2. Odcinki siatki (z podziałem na drogach sieci).
  const segs: Segment[] = [];
  const addVertexOnRoad = (e: RoadEdge, s: number, x: number, z: number) => {
    verts.push({ x, z, y: roadY(e, s), k: NaN, l: NaN, host: e, hostHalf: ROAD_SPECS[e.kind].halfWidth, hs: s });
    return verts.length - 1;
  };
  const length = (a: number, b: number) => dist(verts[a]!.x, verts[a]!.z, verts[b]!.x, verts[b]!.z);
  const consider = (ia: number, ib: number, dir: 0 | 1 | 2, line: number, order: number) => {
    const A = verts[ia]!;
    const B = verts[ib]!;
    if (A.host && B.host && A.host === B.host) return;
    const mx = (A.x + B.x) / 2;
    const mz = (A.z + B.z) / 2;
    const dm = Math.sqrt((mx - o.x) * (mx - o.x) + (mz - o.z) * (mz - o.z)) / R;
    const limit = 1 + 0.3 * o.shape(mx, mz);
    const p = dm < g.full ? 1 : Math.max(g.sparse, 1 - ((dm - g.full) / Math.max(0.05, limit - g.full)) * (1 - g.sparse));
    if (toUnitFloat(hashN(o.seed, dir, line, order, 3)) >= p) return;
    if (index.nearest(mx, mz, HW + HIGHWAY_CLEARANCE, isHighway)) return;
    if (o.terrain.heightAt(mx, mz) < WATER_LEVEL + 1) return;
    // Przecięcia z drogami sieci poza samymi końcami odcinka.
    const cuts = index.crossings(A.x, A.z, B.x, B.z).filter((c) => {
      const len = length(ia, ib);
      return c.t * len > 4 && (1 - c.t) * len > 4;
    });
    // Ulica nie przecina autostrady ani łącznicy (nie ma na nich skrzyżowań).
    if (cuts.some((c) => c.e.kind === 'highway' || c.e.kind === 'ramp') || cuts.length > 1) return;
    if (cuts.length === 1) {
      const c = cuts[0]!;
      const x = A.x + (B.x - A.x) * c.t;
      const z = A.z + (B.z - A.z) * c.t;
      const iv = addVertexOnRoad(c.e, c.s, x, z);
      if (length(ia, iv) >= MIN_SEGMENT) segs.push({ a: ia, b: iv, dir, line, order: order * 2 });
      if (length(iv, ib) >= MIN_SEGMENT) segs.push({ a: iv, b: ib, dir, line, order: order * 2 + 1 });
      return;
    }
    if (length(ia, ib) < MIN_SEGMENT) return;
    // Odcinek biegnący tuż obok drogi sieci (bez skrzyżowania z nią) dublowałby ją.
    const side = index.nearest(mx, mz, PARALLEL, isArterial);
    if (side) {
      // Dozwolone tylko, gdy odcinek odchodzi od tej drogi (skrzyżowanie T), a drugi koniec jest już od niej daleko.
      const free = A.host === side.e ? B : B.host === side.e ? A : null;
      if (!free || index.nearest(free.x, free.z, PARALLEL, (e) => e === side.e)) return;
    }
    segs.push({ a: ia, b: ib, dir, line, order: order * 2 });
  };
  for (let k = 0; k < us.length; k++) {
    for (let l = 0; l < vs.length; l++) {
      const ia = at[k * vs.length + l]!;
      if (ia < 0) continue;
      if (k + 1 < us.length && at[(k + 1) * vs.length + l]! >= 0) consider(ia, at[(k + 1) * vs.length + l]!, 0, l, k);
      if (l + 1 < vs.length && at[k * vs.length + l + 1]! >= 0) consider(ia, at[k * vs.length + l + 1]!, 1, k, l);
    }
  }

  // 2b. Wyloty z placu w centrum do najbliższych węzłów siatki w każdym sektorze.
  if (o.plaza) {
    const ip = verts.length;
    verts.push({ x: o.x, z: o.z, y: o.plaza.y, k: NaN, l: NaN, host: null, hostHalf: o.plaza.radius, plaza: true });
    // Kierunki dróg sieci przy węźle (ich pierwsze ~60 m).
    const dirs: [number, number][] = [];
    for (const e of o.roads) {
      if (e.kind === 'local') continue;
      for (const [nx, nz, far] of [
        [e.xs[0]!, e.zs[0]!, Math.min(e.count - 1, 12)],
        [e.xs[e.count - 1]!, e.zs[e.count - 1]!, Math.max(0, e.count - 13)],
      ] as const) {
        if (Math.abs(nx - o.x) > 1 || Math.abs(nz - o.z) > 1) continue;
        const dx = e.xs[far]! - o.x;
        const dz = e.zs[far]! - o.z;
        const len = Math.sqrt(dx * dx + dz * dz) || 1;
        dirs.push([dx / len, dz / len]);
      }
    }
    const reachPlaza = Math.max(g.block * g.aspect * 1.6, o.plaza.radius + 80);
    const cand = verts
      .map((v, i) => ({ v, i, d: dist(v.x, v.z, o.x, o.z) }))
      .filter(({ v, d }) => !v.host && !v.plaza && d < reachPlaza && d > o.plaza!.radius + 25)
      .sort((p, q) => p.d - q.d || p.i - q.i);
    const COS_GAP = 0.85;
    let spoke = 0;
    for (const { v, i, d } of cand) {
      const dx = (v.x - o.x) / d;
      const dz = (v.z - o.z) / d;
      if (dirs.some(([ax, az]) => ax * dx + az * dz > COS_GAP)) continue;
      // Bez przecinania dróg sieci (poza samym placem) i bez jazdy wzdłuż nich.
      const sx = o.x + dx * (o.plaza.radius + 6);
      const sz = o.z + dz * (o.plaza.radius + 6);
      if (index.crossings(sx, sz, v.x, v.z).length > 0) continue;
      // Wylot nie może przeciąć ulicy siatki poza węzłem (nie byłoby tam skrzyżowania).
      if (segs.some((sg) => sg.a !== i && sg.b !== i && segmentsCross(sx, sz, v.x, v.z, verts[sg.a]!, verts[sg.b]!))) continue;
      const mx = (sx + v.x) / 2;
      const mz = (sz + v.z) / 2;
      if (index.nearest(mx, mz, Math.max(PARALLEL, HW + 10), (e) => e.kind !== 'local')) continue;
      dirs.push([dx, dz]);
      segs.push({ a: ip, b: i, dir: 2, line: spoke++, order: 0 });
    }
  }

  // 2c. Zszywanie z drogami sieci: ulica dochodzi do drogi pod rozsądnym kątem,
  // nie tuż przy placu skrzyżowania, a wloty na jedną drogę są od siebie
  // oddalone; dwa wloty z przeciwnych stron tuż obok siebie łączymy w jedno
  // skrzyżowanie (zamiast „kalafiora” kilku skrzyżowań w jednym miejscu).
  stitchHosts(verts, segs);

  // 3. Tylko to, co łączy się z siecią dróg.
  const adj = verts.map(() => [] as number[]);
  segs.forEach((s, i) => {
    adj[s.a]!.push(i);
    adj[s.b]!.push(i);
  });
  const reached = new Uint8Array(verts.length);
  const queue: number[] = [];
  verts.forEach((v, i) => {
    if ((v.host || v.plaza) && adj[i]!.length > 0) {
      reached[i] = 1;
      queue.push(i);
    }
  });
  while (queue.length) {
    const v = queue.shift()!;
    for (const si of adj[v]!) {
      const s = segs[si]!;
      const w = s.a === v ? s.b : s.a;
      if (!reached[w]) {
        reached[w] = 1;
        queue.push(w);
      }
    }
  }
  const kept = segs.filter((s) => reached[s.a] && reached[s.b]);
  if (o.stats) {
    o.stats['s:all'] = segs.length;
    o.stats['s:kept'] = kept.length;
    o.stats['s:roots'] = verts.filter((v, i) => (v.host || v.plaza) && adj[i]!.length > 0).length;
  }

  // 3b. Wysokości węzłów: nachylenie między sąsiednimi węzłami nie większe niż
  // limit ulicy (wzniesienia ścinamy, doliny nasypujemy). Węzły na drogach
  // sieci i na placu mają wysokość tamtej jezdni i się nie ruszają.
  const maxGrade = ROAD_SPECS.local.maxGrade * 0.97;
  const fixed = (v: Vertex) => !!v.host || !!v.plaza;
  for (let iter = 0; iter < 24; iter++) {
    let moved = false;
    for (const sg of kept) {
      const A = verts[sg.a]!;
      const B = verts[sg.b]!;
      // Płaskie wloty przy obu węzłach skracają odcinek, na którym ulica może się wznosić.
      const allowed = maxGrade * Math.max(1, dist(A.x, A.z, B.x, B.z) - flatOf(A) - flatOf(B));
      const diff = B.y - A.y;
      const excess = Math.abs(diff) - allowed;
      if (excess <= 1e-9) continue;
      const dir = diff > 0 ? 1 : -1;
      if (fixed(A) && fixed(B)) continue;
      moved = true;
      if (fixed(A)) B.y -= dir * excess;
      else if (fixed(B)) A.y += dir * excess;
      else {
        A.y += (dir * excess) / 2;
        B.y -= (dir * excess) / 2;
      }
    }
    if (!moved) break;
  }

  // 4. Ciągi odcinków wzdłuż linii siatki → ulice.
  kept.sort((p, q) => p.dir - q.dir || p.line - q.line || p.order - q.order);
  const streets: RoadEdge[] = [];
  const chains: number[][] = [];
  let chain: number[] = [];
  let chainKey = '';
  const flush = () => {
    if (chain.length >= 2) {
      const st = buildStreet(`${o.id}/${chainKey}/${streets.length}`, chain.map((i) => verts[i]!), o.terrain);
      if (st) {
        streets.push(st);
        chains.push(chain);
      }
    }
    chain = [];
  };
  for (const s of kept) {
    const keyNow = `${s.dir}:${s.line}`;
    const last = chain[chain.length - 1];
    // Ulica ciągnie się dalej, jeśli następny odcinek zaczyna się tam, gdzie
    // skończył poprzedni, i nie jest to skrzyżowanie z drogą sieci.
    if (keyNow !== chainKey || last !== s.a || verts[s.a]!.host || verts[s.a]!.plaza) {
      flush();
      chainKey = keyNow;
      chain = [s.a];
    }
    chain.push(s.b);
  }
  flush();
  // Ulica kończąca się na innej ulicy (skrzyżowanie T): jezdnia do krawędzi tamtej.
  const through = new Map<number, RoadEdge>();
  chains.forEach((c, n) => {
    for (let q = 1; q < c.length - 1; q++) if (!through.has(c[q]!)) through.set(c[q]!, streets[n]!);
  });
  chains.forEach((c, n) => {
    const st = streets[n]!;
    const a = through.get(c[0]!);
    const b = through.get(c[c.length - 1]!);
    if (a && a !== st && !st.capA) st.capA = { edge: a, half: ROAD_SPECS.local.halfWidth };
    if (b && b !== st && !st.capB) st.capB = { edge: b, half: ROAD_SPECS.local.halfWidth };
  });

  // 5. Rynek: kwartał najbliżej centrum ze wszystkimi czterema ulicami.
  let square: [number, number][] | null = null;
  if (o.tier !== 'village') {
    const has = new Set(kept.map((s) => `${Math.min(s.a, s.b)}-${Math.max(s.a, s.b)}`));
    const edge = (a: number, b: number) => has.has(`${Math.min(a, b)}-${Math.max(a, b)}`);
    let bestD = R * 0.4;
    for (let k = 0; k + 1 < us.length; k++) {
      for (let l = 0; l + 1 < vs.length; l++) {
        const c = [at[k * vs.length + l]!, at[(k + 1) * vs.length + l]!, at[(k + 1) * vs.length + l + 1]!, at[k * vs.length + l + 1]!];
        if (c.some((i) => i < 0 || verts[i]!.host)) continue;
        if (!edge(c[0]!, c[1]!) || !edge(c[1]!, c[2]!) || !edge(c[2]!, c[3]!) || !edge(c[3]!, c[0]!)) continue;
        // Rynek tylko na płaskim kwartale.
        const ys = c.map((i) => verts[i]!.y);
        if (Math.max(...ys) - Math.min(...ys) > 5) continue;
        let cx = 0;
        let cz = 0;
        for (const i of c) {
          cx += verts[i]!.x / 4;
          cz += verts[i]!.z / 4;
        }
        const d = dist(cx, cz, o.x, o.z);
        if (d < bestD) {
          bestD = d;
          square = c.map((i) => [verts[i]!.x, verts[i]!.z] as [number, number]);
        }
      }
    }
  }
  return { streets, square };
}

/** Najmniejszy kąt wlotu ulicy na drogę sieci: sinus (ok. 40°). */
const MIN_ENTRY_SIN = 0.64;
/** Najmniejszy odstęp wlotów ulic na jedną drogę sieci (m wzdłuż niej). */
const ENTRY_SPACING = 45;
/** Wloty z przeciwnych stron bliżej niż tyle metrów to jedno skrzyżowanie (krzyżówka). */
const ENTRY_MERGE = 14;
/** Odstęp wlotu ulicy od końca jezdni drogi sieci przy placu (m). */
const PLAZA_KEEP_OUT = 35;

/** Kierunek osi drogi w miejscu s (jednostkowy). */
function tangentAt(e: RoadEdge, s: number): [number, number] {
  let lo = 0;
  let hi = e.count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.ss[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const tx = e.xs[hi]! - e.xs[lo]!;
  const tz = e.zs[hi]! - e.zs[lo]!;
  const len = Math.sqrt(tx * tx + tz * tz) || 1;
  return [tx / len, tz / len];
}

/** Punkt osi drogi w odległości s. */
function pointOn(e: RoadEdge, s: number): [number, number] {
  let lo = 0;
  let hi = e.count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.ss[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const span = e.ss[hi]! - e.ss[lo]!;
  const t = span > 0 ? (s - e.ss[lo]!) / span : 0;
  return [e.xs[lo]! + (e.xs[hi]! - e.xs[lo]!) * t, e.zs[lo]! + (e.zs[hi]! - e.zs[lo]!) * t];
}

/**
 * Porządkuje wloty ulic na drogi sieci (modyfikuje segs i węzły): odrzuca
 * wloty pod ostrym kątem i tuż przy placu, a z wlotów leżących blisko siebie
 * na jednej drodze zostawia jeden (albo łączy dwa z przeciwnych stron w krzyżówkę).
 */
function stitchHosts(verts: Vertex[], segs: Segment[]): void {
  const removed = new Set<Segment>();
  const other = (sg: Segment, v: number) => (sg.a === v ? sg.b : sg.a);
  /** Strona drogi (−1/+1), po której leży drugi koniec odcinka wychodzącego z węzła v. */
  const sideOf = (v: number, sg: Segment) => {
    const H = verts[v]!;
    const O = verts[other(sg, v)]!;
    const [tx, tz] = tangentAt(H.host!, H.hs!);
    return (O.x - H.x) * -tz + (O.z - H.z) * tx > 0 ? 1 : -1;
  };
  const byVertex = new Map<number, Segment[]>();
  for (const sg of segs) {
    for (const v of [sg.a, sg.b]) {
      const V = verts[v]!;
      if (!V.host || V.plaza || V.hs === undefined) continue;
      const O = verts[other(sg, v)]!;
      if (O.host === V.host) continue;
      // Kąt wlotu i odległość od placu na końcu drogi.
      const [tx, tz] = tangentAt(V.host, V.hs);
      const dx = O.x - V.x;
      const dz = O.z - V.z;
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      const sin = Math.abs((dx * tz - dz * tx) / len);
      const nearPlaza = (V.host.trimA > 0 && V.hs < V.host.trimA + PLAZA_KEEP_OUT) || (V.host.trimB < V.host.length && V.hs > V.host.trimB - PLAZA_KEEP_OUT);
      // Ani przy tunelu (wlot byłby w górze nad drogą).
      const nearTunnel = (V.host.tunnels ?? []).some(([a, b]) => V.hs! > a - 60 && V.hs! < b + 60);
      if (sin < MIN_ENTRY_SIN || nearPlaza || nearTunnel) {
        removed.add(sg);
        continue;
      }
      let list = byVertex.get(v);
      if (!list) byVertex.set(v, (list = []));
      list.push(sg);
    }
  }
  // Wloty na każdą drogę po kolei wzdłuż niej (pełny porządek: miejsce, potem indeks).
  const byHost = new Map<RoadEdge, number[]>();
  for (const [v, list] of byVertex) {
    if (list.every((sg) => removed.has(sg))) continue;
    const H = verts[v]!.host!;
    let arr = byHost.get(H);
    if (!arr) byHost.set(H, (arr = []));
    arr.push(v);
  }
  const hosts = [...byHost.keys()].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  for (const H of hosts) {
    const arr = byHost.get(H)!.sort((p, q) => verts[p]!.hs! - verts[q]!.hs! || p - q);
    const kept: { v: number; sides: Set<number>; merged: boolean }[] = [];
    for (const v of arr) {
      // Z jednego wlotu najwyżej jedna ulica po każdej stronie drogi (najbardziej prostopadła).
      const perSide = new Map<number, { sg: Segment; sin: number }>();
      for (const sg of byVertex.get(v)!) {
        if (removed.has(sg)) continue;
        const H = verts[v]!;
        const O = verts[other(sg, v)]!;
        const [tx, tz] = tangentAt(H.host!, H.hs!);
        const dx = O.x - H.x;
        const dz = O.z - H.z;
        const sin = Math.abs((dx * tz - dz * tx) / (Math.sqrt(dx * dx + dz * dz) || 1));
        const side = sideOf(v, sg);
        const cur = perSide.get(side);
        if (!cur || sin > cur.sin) {
          if (cur) removed.add(cur.sg);
          perSide.set(side, { sg, sin });
        } else removed.add(sg);
      }
      const live = byVertex.get(v)!.filter((sg) => !removed.has(sg));
      if (live.length === 0) continue;
      const sides = new Set(live.map((sg) => sideOf(v, sg)));
      const near = kept.find((k) => Math.abs(verts[k.v]!.hs! - verts[v]!.hs!) < ENTRY_SPACING);
      if (!near) {
        kept.push({ v, sides, merged: false });
        continue;
      }
      const disjoint = [...sides].every((sd) => !near.sides.has(sd));
      if (disjoint && !near.merged && Math.abs(verts[near.v]!.hs! - verts[v]!.hs!) < ENTRY_MERGE) {
        // Krzyżówka: oba wloty w jednym punkcie w połowie drogi między nimi.
        const A = verts[near.v]!;
        const s = (A.hs! + verts[v]!.hs!) / 2;
        const [px, pz] = pointOn(H, s);
        A.x = px;
        A.z = pz;
        A.hs = s;
        A.y = roadY(H, s);
        for (const sg of live) {
          if (sg.a === v) sg.a = near.v;
          else sg.b = near.v;
          near.sides.add(sideOf(near.v, sg));
        }
        near.merged = true;
      } else {
        for (const sg of live) removed.add(sg);
      }
    }
  }
  if (removed.size === 0) return;
  const keep = segs.filter((sg) => !removed.has(sg));
  segs.length = 0;
  segs.push(...keep);
}

/**
 * Ulica przez węzły siatki: krzywa Catmulla-Roma przechodząca dokładnie przez
 * węzły, wysokość przypięta do wspólnych wysokości węzłów, a między nimi
 * łagodnie podąża za terenem.
 */
function buildStreet(id: string, vs: Vertex[], terrain: Terrain): RoadEdge | null {
  const pts = vs.map((v) => [v.x, v.z] as [number, number]);
  const path = sampleHermite(pts, null, null);
  const n = path.xs.length;
  if (n < 3) return null;
  const xs = path.xs;
  const zs = path.zs;
  const ss = new Float64Array(n);
  for (let k = 1; k < n; k++) ss[k] = ss[k - 1]! + dist(xs[k - 1]!, zs[k - 1]!, xs[k]!, zs[k]!);
  const length = ss[n - 1]!;

  // Próbki odpowiadające węzłom (krzywa przechodzi przez nie w kolejności).
  const knots: number[] = [0];
  let k = 0;
  for (let v = 1; v < vs.length - 1; v++) {
    let best = k;
    let bestD = Infinity;
    for (let q = k; q < n; q++) {
      const d = dist(xs[q]!, zs[q]!, vs[v]!.x, vs[v]!.z);
      if (d < bestD) {
        bestD = d;
        best = q;
      } else if (d > bestD + 100) break;
    }
    knots.push(best);
    k = best;
  }
  knots.push(n - 1);

  // Profil: liniowo między węzłami + wygładzona część terenu, która znika przy węzłach.
  const linear = new Float64Array(n);
  const resid = new Float64Array(n);
  for (let s = 0; s < knots.length - 1; s++) {
    const k0 = knots[s]!;
    const k1 = knots[s + 1]!;
    const y0 = vs[s]!.y;
    const y1 = vs[s + 1]!.y;
    for (let q = k0; q <= k1; q++) {
      const t = k1 > k0 ? (ss[q]! - ss[k0]!) / (ss[k1]! - ss[k0]!) : 0;
      linear[q] = y0 + (y1 - y0) * t;
    }
  }
  for (let q = 0; q < n; q++) resid[q] = terrain.heightAt(xs[q]!, zs[q]!) - linear[q]!;
  const soft = smooth(resid, 6);
  const ys = new Float64Array(n);
  let next = 0;
  for (let q = 0; q < n; q++) {
    while (next < knots.length - 1 && knots[next]! < q) next++;
    const prevKnot = knots[Math.max(0, next - 1)]!;
    const nextKnot = knots[next]!;
    const dist = Math.min(Math.abs(ss[q]! - ss[prevKnot]!), Math.abs(ss[nextKnot]! - ss[q]!));
    const w = Math.min(1, dist / 30) * 0.7;
    ys[q] = Math.max(MIN_ROAD_Y, linear[q]! + soft[q]! * w);
  }
  for (let s = 0; s < knots.length; s++) ys[knots[s]!] = vs[s]!.y;
  // Nachylenie między węzłami nie większe niż limit ulicy (węzły zostają na miejscu).
  for (let s = 0; s < knots.length - 1; s++) {
    const k0 = knots[s]!;
    const k1 = knots[s + 1]!;
    if (k1 - k0 < 2) continue;
    const piece = ys.slice(k0, k1 + 1);
    const pss = new Float64Array(k1 - k0 + 1);
    for (let q = k0; q <= k1; q++) pss[q - k0] = ss[q]! - ss[k0]!;
    limitGrade(piece, pss, ROAD_SPECS.local.maxGrade, vs[s]!.y, vs[s + 1]!.y, flatOf(vs[s]!), flatOf(vs[s + 1]!));
    ys.set(piece, k0);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let q = 0; q < n; q++) {
    minX = Math.min(minX, xs[q]!);
    maxX = Math.max(maxX, xs[q]!);
    minZ = Math.min(minZ, zs[q]!);
    maxZ = Math.max(maxZ, zs[q]!);
  }
  const first = vs[0]!;
  const last = vs[vs.length - 1]!;
  const a: RegionNode = { i: NaN, j: NaN, x: xs[0]!, z: zs[0]!, y: ys[0]! };
  const b: RegionNode = { i: NaN, j: NaN, x: xs[n - 1]!, z: zs[n - 1]!, y: ys[n - 1]! };
  return {
    id,
    kind: 'local',
    a,
    b,
    routes: [],
    deckA: 0,
    deckB: Infinity,
    // Jezdnię ulicy rysujemy od krawędzi drogi sieci, na której się zaczyna albo kończy.
    trimA: first.host || first.plaza ? first.hostHalf : 0,
    trimB: last.host || last.plaza ? length - last.hostHalf : length,
    ...(first.host ? { capA: { edge: first.host, half: first.hostHalf } } : {}),
    ...(last.host ? { capB: { edge: last.host, half: last.hostHalf } } : {}),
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
