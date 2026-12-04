import { hashN, toUnitFloat } from '../core/hash';
import type { Noise2D } from '../core/noise';
import { MIN_ROAD_Y, type RegionNode, type SettlementTier } from './regions';
import { limitGrade, onDeck, ROAD_SPECS, sampleHermite, smooth, type RoadEdge } from './roads';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Generator ulic miejscowości (generator v10): miasto rośnie od rynku i dróg
 * wylotowych na zewnątrz, jak w rzeczywistości, zamiast losowej siatki.
 *
 * 1. Rynek: kwartał przy głównym skrzyżowaniu, przylegający do najważniejszej
 *    drogi przez miejscowość (plac z parkiem, z pomnikiem albo z ratuszem).
 *    Gdy w centrum jest rondo, często to ono jest sercem miasta (pomnik na wyspie).
 * 2. Kręgosłupy: drogi sieci wychodzące z węzła. Wzdłuż każdej, po obu stronach,
 *    co długość kwartału odchodzą ulice prostopadłe, a ich kolejne węzły
 *    („pokolenia”) leżą coraz dalej od drogi. Ulice poprzeczne łączą węzły
 *    jednego pokolenia, więc kwartały są czworokątami wzdłuż drogi, która
 *    je wytworzyła. W centrum siatka jest pełna, na obrzeżach rzednie:
 *    zostają ślepe uliczki dojazdowe do domów.
 * 3. Węzeł zbyt blisko węzła innej siatki zostaje z nim połączony (siatki
 *    sąsiednich dróg się zszywają); ulica przecinająca drogę sieci tworzy
 *    na niej skrzyżowanie, a ulica przecinająca inną ulicę poza węzłem,
 *    autostradę albo łącznicę nie powstaje.
 * 4. Zostaje tylko to, co łączy się z siecią dróg (BFS od skrzyżowań z nią).
 * 5. Ulice to ciągi odcinków wzdłuż jednej linii. Wysokości węzłów są wspólne
 *    dla wszystkich ulic, które się w nich spotykają.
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
  /** Oś u (jednostkowa), zwykle wzdłuż głównej drogi (zachowane dla zgodności). */
  ux: number;
  uz: number;
  /** Drogi sieci w okolicy: kręgosłupy, do których podłączamy ulice, i przeszkody. */
  roads: readonly RoadEdge[];
  terrain: Terrain;
  /** Szum kształtu miejscowości, ok. −1…1. */
  shape: Noise2D;
  /** Plac skrzyżowania w centrum (węzeł sieci): wysokość i promień; null dla wsi poza węzłami. */
  plaza: { y: number; radius: number } | null;
  /** Czy skrzyżowanie w centrum jest rondem. */
  roundabout?: boolean;
  /** Liczniki odrzuceń (diagnostyka, tylko testy). */
  stats?: Record<string, number>;
}

/** Rodzaj rynku: plac z parkiem, z pomnikiem, z ratuszem, rondo jako centrum albo brak. */
export type MarketKind = 'park' | 'monument' | 'hall' | 'roundabout' | 'none';

export interface StreetPlan {
  streets: RoadEdge[];
  /** Rynek: cztery narożniki placu (już bez jezdni i chodników) albo null. */
  square: [number, number][] | null;
  /** Parki osiedlowe: kwartały bez zabudowy (cztery narożniki, już bez jezdni). */
  parks: [number, number][][];
  /** Rodzaj rynku i jego środek (od niego liczymy strefy zabudowy). */
  market: { kind: MarketKind; x: number; z: number };
}

interface TownParams {
  /** Długość kwartału wzdłuż drogi w centrum i na obrzeżach (m). */
  along: number;
  alongOuter: number;
  /** Głębokość kwartału (odstęp kolejnych ulic równoległych do drogi) w centrum i na obrzeżach. */
  depth: number;
  depthOuter: number;
  /** Do tej części promienia ulice są wszystkie, dalej coraz rzadsze. */
  full: number;
  /** Najmniejsze prawdopodobieństwo ulicy na skraju. */
  sparse: number;
  /** Bok rynku (m). */
  square: number;
  /** Szansa, że kwartał w pierścieniu śródmieścia jest parkiem, i najwięcej parków. */
  parkChance: number;
  parks: number;
  /** Największe wygięcie linii ulic (przesunięcie wzdłuż drogi na skraju miasta, część promienia). */
  bend: number;
}

const TOWN: Record<Exclude<SettlementTier, 'village'>, TownParams> = {
  metro: { along: 86, alongOuter: 150, depth: 76, depthOuter: 128, full: 0.72, sparse: 0.55, square: 100, parkChance: 0.09, parks: 5, bend: 0.2 },
  city: { along: 84, alongOuter: 140, depth: 74, depthOuter: 120, full: 0.64, sparse: 0.48, square: 80, parkChance: 0.07, parks: 3, bend: 0.18 },
  town: { along: 84, alongOuter: 130, depth: 72, depthOuter: 112, full: 0.45, sparse: 0.32, square: 62, parkChance: 0.04, parks: 1, bend: 0.12 },
};

/** Odległość od autostrady, w której nie ma ulic (m poza krawędzią jezdni). */
const HIGHWAY_CLEARANCE = 35;
/** Odcinek, którego środek jest tak blisko drogi sieci, biegnie wzdłuż niej: odrzucamy. */
const PARALLEL = 24;
const MIN_SEGMENT = 30;
const BUCKET = 64;
/** Węzeł bliżej niż tyle metrów od węzła innej linii łączymy z nim (zszywanie siatek). */
const MERGE = 13;
/** Najmniejszy odstęp ulicy od innej ulicy, z którą nie ma wspólnego węzła (m). */
const STREET_GAP = 14;

interface Vertex {
  x: number;
  z: number;
  y: number;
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
  /** Linia (ciąg odcinków jednej ulicy) i pozycja na niej. */
  key: string;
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

/** Odległość punktu od odcinka A–B. */
function pointSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return dist(px, pz, ax + dx * t, az + dz * t);
}

/** Droga sieci wychodząca z węzła w centrum: wzdłuż niej rośnie miasto. */
interface Spine {
  e: RoadEdge;
  fromA: boolean;
  /** Zakres odległości od węzła (wzdłuż drogi), w którym odchodzą ulice. */
  d0: number;
  d1: number;
  half: number;
}

export function planStreets(o: StreetPlanOptions): StreetPlan {
  const none: StreetPlan = { streets: [], square: null, parks: [], market: { kind: o.roundabout ? 'roundabout' : 'none', x: o.x, z: o.z } };
  if (o.tier === 'village') return none;
  const P = TOWN[o.tier];
  const R = o.radius;
  const index = new RoadIndex(o.roads, o.x - R * 1.5 - 300, o.z - R * 1.5 - 300, o.x + R * 1.5 + 300, o.z + R * 1.5 + 300);
  // Zjazdy traktujemy jak autostradę: ulice ich nie dotykają.
  const isHighway = (e: RoadEdge) => e.kind === 'highway' || e.kind === 'ramp';
  const isArterial = (e: RoadEdge) => e.kind === 'national' || e.kind === 'regional';
  const HW = ROAD_SPECS.highway.halfWidth;
  const why = (r: string) => {
    if (o.stats) o.stats[r] = (o.stats[r] ?? 0) + 1;
  };
  const limitAt = (x: number, z: number) => 1 + 0.3 * o.shape(x, z);
  const density = (x: number, z: number) => {
    const dm = dist(x, z, o.x, o.z) / R;
    const limit = limitAt(x, z);
    return dm < P.full ? 1 : Math.max(P.sparse, 1 - ((dm - P.full) / Math.max(0.05, limit - P.full)) * (1 - P.sparse));
  };

  const verts: Vertex[] = [];
  const segs: Segment[] = [];

  /** Wysokość wolnego miejsca na węzeł ulic albo NaN (poza miastem, woda, stok, autostrada, tuż przy drodze). */
  const freeY = (x: number, z: number): number => {
    if (dist(x, z, o.x, o.z) / R > limitAt(x, z)) return (why('v:shape'), NaN);
    if (index.nearest(x, z, HW + HIGHWAY_CLEARANCE, isHighway)) return (why('v:highway'), NaN);
    if (index.nearest(x, z, 16, isArterial)) return (why('v:road'), NaN);
    const t = o.terrain;
    const h = t.heightAt(x, z);
    // Suma spadków w dwóch kierunkach: 0,42 to ok. 20% w najgorszym kierunku.
    const slope = (Math.abs(t.heightAt(x + 20, z) - h) + Math.abs(t.heightAt(x, z + 20) - h)) / 20;
    if (h < WATER_LEVEL + 1.5 || slope > 0.42) return (why(h < WATER_LEVEL + 1.5 ? 'v:water' : 'v:slope'), NaN);
    why('v:ok');
    return Math.max(h, MIN_ROAD_Y);
  };
  const addFree = (x: number, z: number): number => {
    // Zszywanie: węzeł innej linii tuż obok staje się wspólnym skrzyżowaniem.
    let best = -1;
    let bd = MERGE;
    verts.forEach((v, i) => {
      if (v.host || v.plaza) return;
      const d = dist(v.x, v.z, x, z);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (best >= 0) return best;
    const y = freeY(x, z);
    if (Number.isNaN(y)) return -1;
    verts.push({ x, z, y, host: null, hostHalf: 0 });
    return verts.length - 1;
  };
  const addOnRoad = (e: RoadEdge, s: number): number => {
    const [x, z] = pointOn(e, s);
    verts.push({ x, z, y: roadY(e, s), host: e, hostHalf: ROAD_SPECS[e.kind].halfWidth, hs: s });
    return verts.length - 1;
  };
  const length = (a: number, b: number) => dist(verts[a]!.x, verts[a]!.z, verts[b]!.x, verts[b]!.z);
  /** Czy odcinek A–B koliduje z ulicą, z którą nie dzieli węzła (przecięcie albo biegnie tuż obok). */
  const clashes = (ia: number, ib: number): boolean => {
    const A = verts[ia]!;
    const B = verts[ib]!;
    for (const sg of segs) {
      const shared = sg.a === ia || sg.a === ib ? sg.a : sg.b === ia || sg.b === ib ? sg.b : -1;
      if (shared >= 0) {
        // Ten sam odcinek już jest albo nowy biegnie po istniejącym (wspólny węzeł, prawie ten sam kierunek).
        const o1 = shared === sg.a ? sg.b : sg.a;
        const o2 = shared === ia ? ib : ia;
        if (o1 === o2) return true;
        const S = verts[shared]!;
        const P1 = verts[o1]!;
        const P2 = verts[o2]!;
        const ax = P1.x - S.x;
        const az = P1.z - S.z;
        const bx = P2.x - S.x;
        const bz = P2.z - S.z;
        const cos = (ax * bx + az * bz) / (Math.sqrt((ax * ax + az * az) * (bx * bx + bz * bz)) || 1);
        if (cos > 0.9) return true;
        continue;
      }
      const C = verts[sg.a]!;
      const D = verts[sg.b]!;
      if (segmentsCross(A.x, A.z, B.x, B.z, C, D)) return true;
      for (const t of [0.25, 0.5, 0.75]) {
        if (pointSegDist(A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t, C.x, C.z, D.x, D.z) < STREET_GAP) return true;
        if (pointSegDist(C.x + (D.x - C.x) * t, C.z + (D.z - C.z) * t, A.x, A.z, B.x, B.z) < STREET_GAP) return true;
      }
    }
    return false;
  };
  /** Dodaje ulicę A–B (albo dwie, gdy przecina drogę sieci); false, gdy nie może powstać. */
  const link = (ia: number, ib: number, key: string, order: number): boolean => {
    if (ia < 0 || ib < 0 || ia === ib) return (why('s:none'), false);
    const A = verts[ia]!;
    const B = verts[ib]!;
    if (A.host && B.host) return (why('s:hosts'), false);
    const len = length(ia, ib);
    if (len < MIN_SEGMENT) return (why('s:short'), false);
    const mx = (A.x + B.x) / 2;
    const mz = (A.z + B.z) / 2;
    if (index.nearest(mx, mz, HW + HIGHWAY_CLEARANCE, isHighway)) return (why('s:highway'), false);
    if (o.terrain.heightAt(mx, mz) < WATER_LEVEL + 1) return (why('s:water'), false);
    // Przecięcia z drogami sieci poza samymi końcami odcinka.
    const cuts = index.crossings(A.x, A.z, B.x, B.z).filter((c) => c.t * len > 4 && (1 - c.t) * len > 4);
    // Ulica nie przecina autostrady ani łącznicy (nie ma na nich skrzyżowań).
    if (cuts.some((c) => isHighway(c.e)) || cuts.length > 1) return (why('s:cross'), false);
    // Ani skrzyżowania na wiadukcie lub w tunelu drogi sieci.
    if (cuts.some((c) => [...(c.e.tunnels ?? []), ...(c.e.bridges ?? [])].some(([a, b]) => c.s > a - 40 && c.s < b + 40))) return (why('s:deck'), false);
    if (clashes(ia, ib)) return (why('s:clash'), false);
    if (cuts.length === 1) {
      const c = cuts[0]!;
      if (c.t * len < MIN_SEGMENT || (1 - c.t) * len < MIN_SEGMENT) return (why('s:short'), false);
      const iv = addOnRoad(c.e, c.s);
      segs.push({ a: ia, b: iv, key, order: order * 2 }, { a: iv, b: ib, key, order: order * 2 + 1 });
      return true;
    }
    // Odcinek biegnący tuż obok drogi sieci (bez skrzyżowania z nią) dublowałby ją.
    const side = index.nearest(mx, mz, PARALLEL, isArterial);
    if (side) {
      // Dozwolone tylko, gdy odcinek odchodzi od tej drogi (skrzyżowanie T), a drugi koniec jest już od niej daleko.
      const free = A.host === side.e ? B : B.host === side.e ? A : null;
      if (!free || index.nearest(free.x, free.z, PARALLEL, (e) => e === side.e)) return (why('s:parallel'), false);
    }
    segs.push({ a: ia, b: ib, key, order: order * 2 });
    return true;
  };

  // 1. Kręgosłupy: drogi sieci wychodzące z węzła w centrum (najpierw krajowe).
  const spines: Spine[] = [];
  for (const e of o.roads) {
    if (!isArterial(e)) continue;
    const atA = Math.abs(e.xs[0]! - o.x) < 1 && Math.abs(e.zs[0]! - o.z) < 1;
    const atB = Math.abs(e.xs[e.count - 1]! - o.x) < 1 && Math.abs(e.zs[e.count - 1]! - o.z) < 1;
    if (!atA && !atB) continue;
    const trim = atA ? e.trimA : e.length - e.trimB;
    spines.push({ e, fromA: atA, d0: trim + PLAZA_KEEP_OUT + 4, d1: Math.min(R * 1.25, e.length * 0.45), half: ROAD_SPECS[e.kind].halfWidth });
  }
  spines.sort((p, q) => (p.e.kind === q.e.kind ? 0 : p.e.kind === 'national' ? -1 : 1) || (p.e.id < q.e.id ? -1 : p.e.id > q.e.id ? 1 : 0));
  /** Punkt kręgosłupa d m od węzła: położenie, s na drodze i kierunek od węzła. */
  const spineAt = (sp: Spine, d: number) => {
    const s = sp.fromA ? d : sp.e.length - d;
    const [x, z] = pointOn(sp.e, s);
    const [tx, tz] = tangentAt(sp.e, s);
    return { x, z, s, tx: sp.fromA ? tx : -tx, tz: sp.fromA ? tz : -tz };
  };

  // 2. Rynek: kwartał przy najważniejszej drodze tuż za skrzyżowaniem (bez innych dróg,
  // płaski, nie w wodzie). Przy rondzie w centrum często to ono jest rynkiem.
  const roll = toUnitFloat(hashN(o.seed, 91));
  let market: MarketKind = 'none';
  let sq: { spine: number; side: number; a0: number; depth: number } | null = null;
  // Duże miasto zawsze ma rynek (plac); rondo bywa sercem tylko miasteczka.
  if (!(o.roundabout && roll < 0.55 && o.tier === 'town')) {
    // Najbliżej skrzyżowania, a jeśli tam nie ma miejsca (autostrada, stok),
    // trochę dalej wzdłuż drogi: wtedy to rynek, a nie węzeł, jest centrum.
    for (let si = 0; si < spines.length && !sq; si++) {
      const sp = spines[si]!;
      for (const [a0, side] of [4, 40, 80, 120, 170, 230, 300, 380].flatMap((d) => [[spines[si]!.d0 + d, 1], [spines[si]!.d0 + d, -1]] as [number, number][])) {
        if (sq) break;
        if (a0 + P.square > sp.d1) {
          why('q:short');
          continue;
        }
        // Rynek nie przy wiadukcie ani tunelu kręgosłupa (tam nie ma wlotów ulic).
        const s0 = spineAt(sp, a0).s;
        const s1 = spineAt(sp, a0 + P.square).s;
        if ([...(sp.e.tunnels ?? []), ...(sp.e.bridges ?? [])].some(([a, b]) => Math.max(s0, s1) > a - 70 && Math.min(s0, s1) < b + 70)) {
          why('q:deck');
          continue;
        }
        const depth = sp.half + P.square * 0.82 + 6;
        const r0 = spineAt(sp, a0);
        const r1 = spineAt(sp, a0 + P.square);
        const corner = (r: typeof r0, off: number): [number, number] => [r.x - r.tz * side * off, r.z + r.tx * side * off];
        const pts = [corner(r0, depth), corner(r1, depth), corner(r0, depth * 0.5), corner(r1, depth * 0.5)];
        const [cx, cz] = [(pts[0]![0] + pts[1]![0] + r0.x + r1.x) / 4, (pts[0]![1] + pts[1]![1] + r0.z + r1.z) / 4];
        const hs = [...pts, [cx, cz] as [number, number]].map(([x, z]) => o.terrain.heightAt(x, z));
        // Ulice wokół rynku: środki odcinków nie przy autostradzie i nie w wodzie.
        const mids: [number, number][] = [
          corner(r0, depth * 0.5),
          corner(r1, depth * 0.5),
          [(pts[0]![0] + pts[1]![0]) / 2, (pts[0]![1] + pts[1]![1]) / 2],
        ];
        if (mids.some(([x, z]) => index.nearest(x, z, HW + HIGHWAY_CLEARANCE, isHighway) || o.terrain.heightAt(x, z) < WATER_LEVEL + 1)) {
          why('q:mid');
          continue;
        }
        if (pts.slice(0, 2).some(([x, z]) => Number.isNaN(freeY(x, z)))) {
          why('q:corner');
          continue;
        }
        if (Math.max(...hs) - Math.min(...hs) > 9 || Math.min(...hs) < WATER_LEVEL + 1.5) {
          why('q:relief');
          continue;
        }
        // Na kwartale rynku i tuż przy nim nie ma innej drogi sieci.
        if (index.nearest(cx, cz, P.square * 0.75 + 10, (e) => e !== sp.e)) {
          why('q:road');
          continue;
        }
        sq = { spine: si, side, a0, depth };
      }
    }
    if (sq) {
      const pick = toUnitFloat(hashN(o.seed, 92));
      market = pick < 0.4 ? 'park' : pick < 0.7 ? 'monument' : 'hall';
    }
  }
  if (!sq && o.roundabout) market = 'roundabout';

  // 3. Linie ulic wzdłuż kręgosłupów: po obu stronach każdej drogi.
  interface Line {
    sp: Spine;
    si: number;
    side: number;
    roots: { d: number; x: number; z: number; s: number; nx: number; nz: number; tx: number; tz: number }[];
    cols: number[][];
    alive: boolean[];
    /** Odsunięcie kolejnych pokoleń od osi drogi (m). */
    offs: number[];
    /** Indeks pierwszej ulicy rynku na tej linii albo −1. */
    sqI: number;
    /** Wygięcie linii: dalsze pokolenia przesuwają się wzdłuż drogi o bend·off²/R (dzielnice nie są szachownicą). */
    bend: number;
  }
  const lines: Line[] = [];
  spines.forEach((sp, si) => {
    // Ulice odchodzą po obu stronach drogi w tych samych miejscach
    // (krzyżówki zamiast przesuniętych skrzyżowań T).
    const ds: number[] = [];
    const stepAt = (d: number) => (P.along + (P.alongOuter - P.along) * Math.min(1, d / R)) * (0.9 + 0.2 * toUnitFloat(hashN(o.seed, si, Math.round(d), 6)));
    let d = sp.d0 + toUnitFloat(hashN(o.seed, si, 5)) * 16;
    const here = sq && sq.spine === si ? sq : null;
    while (d <= sp.d1) {
      if (here && d > here.a0 - P.along * 0.6) {
        ds.push(here.a0, here.a0 + P.square);
        d = here.a0 + P.square + stepAt(here.a0 + P.square);
        break;
      }
      ds.push(d);
      d += stepAt(d);
    }
    if (here && !ds.includes(here.a0)) ds.push(here.a0, here.a0 + P.square);
    while (d <= sp.d1) {
      ds.push(d);
      d += stepAt(d);
    }
    for (const side of [1, -1]) {
      const roots = ds.map((dd) => {
        const p = spineAt(sp, dd);
        // Prawa normalna kierunku od węzła to (−tz, tx).
        return { d: dd, x: p.x, z: p.z, s: p.s, nx: -p.tz * side, nz: p.tx * side, tx: p.tx, tz: p.tz };
      });
      // Pokolenia: pierwsze tuż za pierzeją drogi, kolejne coraz rzadziej (głębsze kwartały).
      const offs = [0];
      const first = sq && sq.spine === si && sq.side === side ? sq.depth : sp.half + P.depth;
      offs.push(first);
      while (offs[offs.length - 1]! < R * 1.4) {
        const last = offs[offs.length - 1]!;
        offs.push(last + P.depth + (P.depthOuter - P.depth) * Math.min(1, last / R));
      }
      const sqI = here && here.side === side ? ds.indexOf(here.a0) : -1;
      const bend = (toUnitFloat(hashN(o.seed, si, side, 11)) * 2 - 1) * P.bend;
      lines.push({ sp, si, side, roots, cols: roots.map(() => []), alive: roots.map(() => true), offs, sqI, bend });
    }
  });
  // Linia z rynkiem rośnie pierwsza (inne ulice dostosowują się do niej).
  lines.sort((p, q) => (q.sqI >= 0 ? 1 : 0) - (p.sqI >= 0 ? 1 : 0));
  /** Wspólny węzeł na drodze dla ulic po obu jej stronach. */
  const rootVerts = new Map<string, number>();
  const maxGen = Math.max(0, ...lines.map((l) => l.offs.length - 1));
  for (let g = 1; g <= maxGen; g++) {
    for (const L of lines) {
      if (g >= L.offs.length) continue;
      const tag = `${L.si}:${L.side}`;
      L.roots.forEach((r, i) => {
        if (!L.alive[i]) return;
        const isSquare = L.sqI >= 0 && (i === L.sqI || i === L.sqI + 1) && g === 1;
        // Pierwsze pokolenie stoi prostopadle do drogi (wloty pod dobrym kątem), dalsze
        // wyginają się wzdłuż niej i lekko rozjeżdżają: kwartały są nieregularne.
        const off = L.offs[g]!;
        const jitter = g > 1 ? (toUnitFloat(hashN(o.seed, L.si, L.side, i, g, 12)) - 0.5) * 0.18 * P.along : 0;
        const shift = isSquare || g === 1 ? 0 : (L.bend * off * off) / R + jitter;
        const x = r.x + r.nx * off + r.tx * shift;
        const z = r.z + r.nz * off + r.tz * shift;
        // Dalej od centrum część ulic prostopadłych się kończy (ślepe uliczki, pola).
        if (!isSquare && g > 1 && toUnitFloat(hashN(o.seed, L.si, L.side, i, g, 7)) >= density(x, z)) {
          L.alive[i] = false;
          return;
        }
        let prev = g === 1 ? -1 : L.cols[i]![g - 1]!;
        if (g === 1) {
          const key = `${L.si}:${i}`;
          prev = rootVerts.get(key) ?? addOnRoad(L.sp.e, r.s);
          rootVerts.set(key, prev);
        }
        const v = addFree(x, z);
        if (v < 0 || !link(prev, v, `b:${tag}:${i}`, g)) {
          L.alive[i] = false;
          return;
        }
        L.cols[i]![g] = v;
      });
      // Ulice poprzeczne łączą węzły tego pokolenia (w centrum wszystkie, dalej coraz mniej).
      for (let i = 0; i + 1 < L.roots.length; i++) {
        const a = L.cols[i]![g];
        const b = L.cols[i + 1]![g];
        if (a === undefined || b === undefined || a < 0 || b < 0) continue;
        const isSquare = L.sqI === i && g === 1;
        const A = verts[a]!;
        const B = verts[b]!;
        if (!isSquare && toUnitFloat(hashN(o.seed, L.si, L.side, i, g, 8)) >= density((A.x + B.x) / 2, (A.z + B.z) / 2)) continue;
        link(a, b, `c:${tag}:${g}`, i);
      }
    }
  }
  // Wierzchołki rynku (przed porządkowaniem wlotów, które może je przesunąć).
  let squareIdx: number[] | null = null;
  if (sq) {
    const L = lines.find((l) => l.sqI >= 0)!;
    const g0 = L.cols[L.sqI]![1];
    const g1 = L.cols[L.sqI + 1]![1];
    if (g0 !== undefined && g1 !== undefined && g0 >= 0 && g1 >= 0) squareIdx = [g0, g1];
  }

  // 4. Zszywanie z drogami sieci: ulica dochodzi do drogi pod rozsądnym kątem,
  // nie tuż przy placu skrzyżowania, a wloty na jedną drogę są od siebie
  // oddalone; dwa wloty z przeciwnych stron tuż obok siebie łączymy w jedno
  // skrzyżowanie (zamiast „kalafiora” kilku skrzyżowań w jednym miejscu).
  stitchHosts(verts, segs);

  // 5. Tylko to, co łączy się z siecią dróg.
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

  // 5b. Wysokości węzłów: nachylenie między sąsiednimi węzłami nie większe niż
  // limit ulicy (wzniesienia ścinamy, doliny nasypujemy). Węzły na drogach
  // sieci i na placu mają wysokość tamtej jezdni i się nie ruszają.
  const maxGrade = ROAD_SPECS.local.maxGrade * 0.97;
  const fixed = (v: Vertex) => !!v.host || !!v.plaza;
  for (let iter = 0; iter < 80; iter++) {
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

  // 6. Ciągi odcinków wzdłuż jednej linii → ulice.
  kept.sort((p, q) => (p.key < q.key ? -1 : p.key > q.key ? 1 : 0) || p.order - q.order);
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
    const last = chain[chain.length - 1];
    // Ulica ciągnie się dalej, jeśli następny odcinek zaczyna się tam, gdzie
    // skończył poprzedni, i nie jest to skrzyżowanie z drogą sieci.
    if (s.key !== chainKey || last !== s.a || verts[s.a]!.host || verts[s.a]!.plaza) {
      flush();
      chainKey = s.key;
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

  // 7. Rynek: kwartał między drogą, dwiema ulicami poprzecznymi i ulicą z tyłu,
  // pomniejszony o jezdnie i chodniki. Bez którejś z tych ulic rynku nie ma.
  let square: [number, number][] | null = null;
  let mx = o.x;
  let mz = o.z;
  if (sq && squareIdx) {
    const [g0, g1] = squareIdx as [number, number];
    const has = (a: number, b: number) => kept.some((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
    const rootOf = (g: number) => kept.find((s) => (s.b === g && verts[s.a]!.host) || (s.a === g && verts[s.b]!.host));
    const ra = rootOf(g0);
    const rb = rootOf(g1);
    if (!has(g0, g1)) why('q:nocross');
    if (!ra) why('q:noA');
    if (!rb) why('q:noB');
    if (has(g0, g1) && ra && rb) {
      const R0 = verts[ra.a === g0 ? ra.b : ra.a]!;
      const R1 = verts[rb.a === g1 ? rb.b : rb.a]!;
      const G0 = verts[g0]!;
      const G1 = verts[g1]!;
      const ux = R1.x - R0.x;
      const uz = R1.z - R0.z;
      const ul = Math.sqrt(ux * ux + uz * uz) || 1;
      const inset = ROAD_SPECS.local.halfWidth + 2.6;
      const roadInset = spines[sq.spine]!.half + 2.6;
      const toward = (A: Vertex, B: Vertex, d: number): [number, number] => {
        const dx = B.x - A.x;
        const dz = B.z - A.z;
        const l = Math.sqrt(dx * dx + dz * dz) || 1;
        return [A.x + (dx / l) * d, A.z + (dz / l) * d];
      };
      const along = (p: [number, number], sgn: number): [number, number] => [p[0] + (ux / ul) * inset * sgn, p[1] + (uz / ul) * inset * sgn];
      square = [along(toward(R0, G0, roadInset), 1), along(toward(R1, G1, roadInset), -1), along(toward(G1, R1, inset), -1), along(toward(G0, R0, inset), 1)];
      mx = (square[0]![0] + square[1]![0] + square[2]![0] + square[3]![0]) / 4;
      mz = (square[0]![1] + square[1]![1] + square[2]![1] + square[3]![1]) / 4;
    }
  }
  if (sq && !square) why(squareIdx ? 'q:lost' : 'q:nogen');
  if (!square) market = o.roundabout ? 'roundabout' : 'none';

  // 8. Parki osiedlowe: niektóre pełne kwartały (otoczone czterema ulicami) w pierścieniu
  // między śródmieściem a obrzeżami zostają zielenią z alejkami i drzewami.
  const parks: [number, number][][] = [];
  const has = (a: number | undefined, b: number | undefined) =>
    a !== undefined && b !== undefined && a >= 0 && b >= 0 && kept.some((sg) => (sg.a === a && sg.b === b) || (sg.a === b && sg.b === a));
  const inset = ROAD_SPECS.local.halfWidth + 2.6;
  for (const L of lines) {
    for (let g = 1; g + 1 < L.offs.length && parks.length < P.parks; g++) {
      for (let i = 0; i + 1 < L.roots.length && parks.length < P.parks; i++) {
        if (L.sqI === i && g === 1) continue;
        const q = [L.cols[i]![g], L.cols[i + 1]![g], L.cols[i + 1]![g + 1], L.cols[i]![g + 1]];
        if (!has(q[0], q[1]) || !has(q[1], q[2]) || !has(q[2], q[3]) || !has(q[3], q[0])) continue;
        const vs = q.map((k) => verts[k!]!);
        const cx = vs.reduce((a, v) => a + v.x / 4, 0);
        const cz = vs.reduce((a, v) => a + v.z / 4, 0);
        const dm = dist(cx, cz, mx, mz) / R;
        if (dm < 0.15 || dm > 0.75) continue;
        if (toUnitFloat(hashN(o.seed, L.si, L.side, i, g, 13)) >= P.parkChance) continue;
        // Narożniki przesunięte do środka kwartału o jezdnię i chodnik.
        const quad = vs.map((v) => {
          const dx = cx - v.x;
          const dz = cz - v.z;
          const l = Math.sqrt(dx * dx + dz * dz) || 1;
          return [v.x + (dx / l) * inset * 1.42, v.z + (dz / l) * inset * 1.42] as [number, number];
        });
        const hs = quad.map(([x, z]) => o.terrain.heightAt(x, z));
        if (Math.max(...hs) - Math.min(...hs) > 7 || Math.min(...hs) < WATER_LEVEL + 1.5) continue;
        parks.push(quad);
      }
    }
  }
  return { streets, square, parks, market: { kind: market, x: mx, z: mz } };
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
      const nearTunnel = [...(V.host.tunnels ?? []), ...(V.host.bridges ?? [])].some(([a, b]) => V.hs! > a - 60 && V.hs! < b + 60);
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
