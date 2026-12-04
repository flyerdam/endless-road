import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { emitJunctionSurface, junctionShape } from './junctionGeometry';
import { emitSidewalks } from './streetFurniture';
import { MeshBuilder, type MeshData } from './meshBuilder';
import { BARRIER_HALF, BARRIER_HEIGHT, ROAD_SURFACE_OFFSET } from './roadProfile';
import type { Puddle } from './puddles';
import { DIRT_HALF_WIDTH, halfWidthOf, inTunnel, onDeck, samplePoint, widthFactor, type RoadEdge, type RoadKind } from './roads';

/** Szerokość drogi krajowej względem autostrady (koniec przewężenia). */
const NARROW = 4.5 / 11.5;
import type { Rgb } from './terrainColors';
import type { World } from './world';
import { portalOf, TUNNEL_HEIGHT } from './tunnelPortals';
import { portalEdgeHeights } from './chunkGeometry';

const ASPHALT_HIGHWAY: Rgb = [74, 77, 82];
const ASPHALT_NATIONAL: Rgb = [88, 90, 94];
const ASPHALT_REGIONAL: Rgb = [94, 95, 97];
const ASPHALT_LOCAL: Rgb = [100, 100, 101];
/** Łącznica ma kolor jezdni autostrady: pas wyłączenia i włączenia to jedna nawierzchnia. */
const ASPHALT_RAMP: Rgb = ASPHALT_HIGHWAY;
const SHOULDER: Rgb = [116, 116, 111];
const LINE: Rgb = [234, 234, 226];
const MEDIAN: Rgb = [111, 154, 69];
const BARRIER: Rgb = [186, 183, 175];
const EMBANKMENT: Rgb = [112, 104, 88];
const CONCRETE: Rgb = [168, 166, 160];
const CONCRETE_DARK: Rgb = [128, 127, 124];

/** Tunel: wysokość wnętrza nad jezdnią, zapas ścian poza krawędzią jezdni i portal wokół wlotu (m). */
const TUNNEL_SIDE = 0.6;
const PORTAL_WIDE = 5;
const PORTAL_TOP = 5;
const TUNNEL_WALL: Rgb = [118, 116, 110];
const TUNNEL_CEILING: Rgb = [70, 70, 72];
const TUNNEL_LAMP: Rgb = [236, 214, 150];

/** Grubość płyty mostu, wysokość barierek i rozstaw filarów (m). */
const SLAB = 1.3;
const PARAPET = 1.0;
const PARAPET_HALF = 0.2;
const PILLAR_SPACING = 25;
const PILLAR_HALF = 0.6;
/** Głębokość przyczółka (ściany na końcu płyty) poniżej jezdni. */
const ABUTMENT = 11;

/** Pas przekroju drogi: od–do (m od osi, dodatnie w prawo od kierunku a → b), kolor, opcjonalne przerywane linie. */
interface Strip {
  from: number;
  to: number;
  color: Rgb;
  dash?: Rgb;
}

/** Przekrój jednej połowy (od osi w prawo); lewa połowa to lustro. */
function mirrored(half: Strip[]): Strip[] {
  const left = half.map((s) => ({ ...s, from: -s.to, to: -s.from })).reverse();
  return [...left, ...half];
}

const HIGHWAY_STRIPS = mirrored([
  { from: 0, to: 2, color: MEDIAN },
  { from: 2, to: 2.15, color: LINE },
  { from: 2.15, to: 5.5, color: ASPHALT_HIGHWAY },
  { from: 5.5, to: 5.65, color: ASPHALT_HIGHWAY, dash: LINE },
  { from: 5.65, to: 9, color: ASPHALT_HIGHWAY },
  { from: 9, to: 9.15, color: LINE },
  { from: 9.15, to: 11.5, color: SHOULDER },
]);

/** Przewężenie autostrady: pas rozdziału staje się asfaltem z linią, jak na drodze krajowej. */
const HIGHWAY_TAPER = mirrored([
  { from: 0, to: 0.2, color: ASPHALT_HIGHWAY, dash: LINE },
  { from: 0.2, to: 9, color: ASPHALT_HIGHWAY },
  { from: 9, to: 9.15, color: LINE },
  { from: 9.15, to: 11.5, color: SHOULDER },
]);

const NATIONAL_STRIPS: Strip[] = [
  { from: -4.5, to: -3.55, color: SHOULDER },
  { from: -3.55, to: -3.4, color: LINE },
  { from: -3.4, to: -0.075, color: ASPHALT_NATIONAL },
  { from: -0.075, to: 0.075, color: ASPHALT_NATIONAL, dash: LINE },
  { from: 0.075, to: 3.4, color: ASPHALT_NATIONAL },
  { from: 3.4, to: 3.55, color: LINE },
  { from: 3.55, to: 4.5, color: SHOULDER },
];

/** Droga wojewódzka: węższa, bez szerokiego pobocza. */
const REGIONAL_STRIPS: Strip[] = [
  { from: -3.75, to: -3.15, color: SHOULDER },
  { from: -3.15, to: -3.0, color: LINE },
  { from: -3.0, to: -0.075, color: ASPHALT_REGIONAL },
  { from: -0.075, to: 0.075, color: ASPHALT_REGIONAL, dash: LINE },
  { from: 0.075, to: 3.0, color: ASPHALT_REGIONAL },
  { from: 3.0, to: 3.15, color: LINE },
  { from: 3.15, to: 3.75, color: SHOULDER },
];

const LOCAL_STRIPS: Strip[] = [{ from: -3, to: 3, color: ASPHALT_LOCAL }];

/**
 * Zjazd: jeden pas. Lewa strona (od autostrady, ruch prawostronny) jest cała
 * w kolorze jezdni: pas wyłączenia zachodzi na pobocze autostrady i nie może
 * mieć jasnego paska. Prawa krawędź ma linię i wąskie pobocze w kolorze jezdni.
 */
const RAMP_STRIPS: Strip[] = [
  { from: -4.25, to: 2.95, color: ASPHALT_RAMP },
  { from: 2.95, to: 3.1, color: LINE },
  { from: 3.1, to: 4.25, color: ASPHALT_RAMP },
];

/**
 * Droga gruntowa: cała szutrowa, z dwiema ledwie ciemniejszymi koleinami pod rozstawem kół
 * auta (środki ±0,85 m). Szerokość ze wspólnego DIRT_HALF_WIDTH.
 */
const DIRT: Rgb = [150, 124, 90];
const DIRT_RUT: Rgb = [139, 114, 83];
const DIRT_STRIPS: Strip[] = [
  { from: -DIRT_HALF_WIDTH, to: -1.2, color: DIRT },
  { from: -1.2, to: -0.5, color: DIRT_RUT },
  { from: -0.5, to: 0.5, color: DIRT },
  { from: 0.5, to: 1.2, color: DIRT_RUT },
  { from: 1.2, to: DIRT_HALF_WIDTH, color: DIRT },
];
const DIRT_FAR: Strip[] = [{ from: -DIRT_HALF_WIDTH, to: DIRT_HALF_WIDTH, color: DIRT }];

const FAR_STRIPS: Record<RoadKind, Strip[]> = {
  highway: [
    { from: -11.5, to: -2, color: ASPHALT_HIGHWAY },
    { from: -2, to: 2, color: MEDIAN },
    { from: 2, to: 11.5, color: ASPHALT_HIGHWAY },
  ],
  national: [{ from: -4.5, to: 4.5, color: ASPHALT_NATIONAL }],
  regional: [{ from: -3.75, to: 3.75, color: ASPHALT_REGIONAL }],
  ramp: [{ from: -4.25, to: 4.25, color: ASPHALT_RAMP }],
  local: LOCAL_STRIPS,
};

const NEAR_STRIPS: Record<RoadKind, Strip[]> = {
  highway: HIGHWAY_STRIPS,
  national: NATIONAL_STRIPS,
  regional: REGIONAL_STRIPS,
  ramp: RAMP_STRIPS,
  local: LOCAL_STRIPS,
};

/** Kałuża: woda i ciemniejsza, mokra obwódka. */
const PUDDLE_WATER: Rgb = [92, 102, 104];
const PUDDLE_MUD: Rgb = [118, 96, 70];
/** Ośmiokąt jednostkowy (bez trygonometrii: wierzchołki co 45°). */
const R2 = Math.sqrt(0.5);
const OCTAGON: readonly (readonly [number, number])[] = [
  [1, 0], [R2, R2], [0, 1], [-R2, R2], [-1, 0], [-R2, -R2], [0, -1], [R2, -R2],
];

/** Kałuża na jezdni gruntowej; należy do chunku, w którym leży jej środek. */
function emitPuddle(mb: MeshBuilder, e: RoadEdge, p: Puddle, yOff: number, x0: number, z0: number, x1: number, z1: number): void {
  const q = samplePoint(e, p.s);
  // Prawa normalna osi to (−tz, tx).
  const cx = q.x - q.tz * p.offset;
  const cz = q.z + q.tx * p.offset;
  if (cx < x0 || cx >= x1 || cz < z0 || cz >= z1) return;
  const ring = (grow: number, y: number, color: Rgb) => {
    mb.color(color);
    const pt = (i: number) => {
      const [u, v] = OCTAGON[i % OCTAGON.length]!;
      const a = u * (p.half + grow);
      const b = v * (p.width + grow);
      return [cx + q.tx * a - q.tz * b - x0, y, cz + q.tz * a + q.tx * b - z0] as const;
    };
    for (let i = 0; i < OCTAGON.length; i++) {
      const A = pt(i);
      const B = pt(i + 1);
      mb.triangleUp(cx - x0, y, cz - z0, A[0], A[1], A[2], B[0], B[1], B[2]);
    }
  };
  const y = q.y + yOff;
  ring(0.35, y + 0.01, PUDDLE_MUD);
  ring(0, y + 0.02, PUDDLE_WATER);
}

/**
 * Jezdnia unosi się nad spłaszczonym terenem. Dalsze LOD mają rzadszą
 * siatkę terenu, która potrafi „przebić” drogę na zboczu, więc tam
 * podnosimy ją wyżej; z daleka i we mgle tego nie widać.
 */
const Y_OFFSET = [ROAD_SURFACE_OFFSET, 0.3, 1.0];
/** Co ile próbek osi budujemy odcinek jezdni na danym LOD. */
const SAMPLE_STEP = [1, 2, 4];
/**
 * Głębokość ścianek wzdłuż krawędzi jezdni i placów. Teren przy drodze jest
 * przycinany do najniższej z pobliskich jezdni, więc wyższa może lekko wisieć;
 * ścianka wygląda wtedy jak bok nasypu, a zwykle chowa się w gruncie.
 */
const SIDE_DEPTH = [3, 6, 20];
/**
 * Geometria dróg w chunku (cx, cz): jezdnie z oznakowaniem, bariery
 * w pasie rozdziału autostrad i place skrzyżowań. Odcinek jezdni należy do
 * chunku, w którym leży jego środek, więc nic się nie dubluje na granicach.
 */
export function buildRoadGeometry(world: World, cx: number, cz: number, lod: number): MeshData {
  const x0 = cx * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  const x1 = x0 + CHUNK_SIZE;
  const z1 = z0 + CHUNK_SIZE;
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);
  const roads = world.roads;
  const yOff = Y_OFFSET[lod] ?? 1;
  const step = SAMPLE_STEP[lod] ?? 4;
  const depth = SIDE_DEPTH[lod] ?? 12;
  const mb = new MeshBuilder();

  const nodes = new Map<string, RoadEdge['a']>();

  for (const e of world.roadsAround(I, J)) {
    if (e.kind !== 'local') {
      for (const n of [e.a, e.b]) if (Number.isFinite(n.i)) nodes.set(`${n.i},${n.j}`, n);
    }

    const m = halfWidthOf(e) + 1;
    if (e.maxX + m < x0 || e.minX - m > x1 || e.maxZ + m < z0 || e.minZ - m > z1) continue;

    const strips = e.surface === 'dirt' ? (lod === 0 ? DIRT_STRIPS : DIRT_FAR) : lod === 0 ? NEAR_STRIPS[e.kind] : FAR_STRIPS[e.kind];
    // Jezdnię kończymy na placu skrzyżowania (lekko na niego zachodząc) albo na krawędzi drogi, z której odchodzi ulica.
    // Koniec na krawędzi innej jezdni (skrzyżowanie T) docinamy osobno dla każdego pasa przekroju.
    const cutA = e.capA ? endCuts(e, false, strips) : null;
    const cutB = e.capB ? endCuts(e, true, strips) : null;
    const trimA = cutA ? Math.min(...cutA.values()) : e.trimA;
    const trimB = cutB ? Math.max(...cutB.values()) : e.trimB;

    let k = 0;
    while (k < e.count - 1) {
      const k2 = Math.min(k + step, e.count - 1);
      const mx = (e.xs[k]! + e.xs[k2]!) / 2;
      const mz = (e.zs[k]! + e.zs[k2]!) / 2;
      if (mx >= x0 && mx < x1 && mz >= z0 && mz < z1 && e.ss[k2]! > trimA && e.ss[k]! < trimB) {
        const mid = (e.ss[k]! + e.ss[k2]!) / 2;
        const tunnel = inTunnel(e, mid);
        // W tunelu, jak na moście, nie ma ścianek nasypu (jezdnię otacza tunel).
        const deck = tunnel || onDeck(e, mid);
        // Odcinek przecięty przez koniec jezdni rysujemy tylko do niego (ulica nie wchodzi na drogę, z której odchodzi).
        const span = e.ss[k2]! - e.ss[k]!;
        const s0 = e.ss[k]!;
        const fa = (o: number) => {
          const t = cutA ? cutA.get(o)! : trimA;
          return span > 0 && t > s0 ? (t - s0) / span : 0;
        };
        const fb = (o: number) => {
          const t = cutB ? cutB.get(o)! : trimB;
          return span > 0 && t < e.ss[k2]! ? (t - s0) / span : 1;
        };
        // Koniec autostrady zwęża się płynnie do drogi krajowej (bez bariery), a pas wyłączenia łącznicy rośnie od zera.
        const wA = widthFactor(e, e.ss[k]!);
        const wB = widthFactor(e, e.ss[k2]!);
        // Łącznice leżą minimalnie nad jezdnią autostrady, na którą zachodzi pas wyłączenia i włączenia.
        const y = e.kind === 'ramp' ? yOff + 0.03 : yOff;
        if (wA === 1 && wB === 1) emitSegment(mb, e, k, k2, strips, lod, y, depth, x0, z0, deck, fa, fb);
        else if (e.kind !== 'highway') emitSegment(mb, e, k, k2, strips, lod, y, depth, x0, z0, deck, fa, fb, false, wA, wB);
        else if (Math.max(wA, wB) <= NARROW + 1e-9) emitSegment(mb, e, k, k2, lod === 0 ? NEAR_STRIPS.national : FAR_STRIPS.national, lod, y, depth, x0, z0, deck, fa, fb, false);
        else emitSegment(mb, e, k, k2, lod === 0 ? HIGHWAY_TAPER : strips, lod, y, depth, x0, z0, deck, fa, fb, false, wA, wB);
        if (tunnel) {
          emitTunnel(mb, e, k, k2, strips, yOff, x0, z0);
          // Portal na końcu tunelu (sąsiedni odcinek jest już na zewnątrz).
          const kp = Math.max(0, k - step);
          const kn = Math.min(e.count - 1, k2 + step);
          if (!inTunnel(e, (e.ss[kp]! + e.ss[k]!) / 2) || k === 0) emitPortal(mb, world, e, k, true, strips, yOff, lod, x0, z0);
          if (!inTunnel(e, (e.ss[k2]! + e.ss[kn]!) / 2) || k2 === e.count - 1) emitPortal(mb, world, e, k2, false, strips, yOff, lod, x0, z0);
        } else if (deck) emitDeck(mb, world, e, k, k2, strips, lod, yOff, x0, z0);
        // Przyczółek: ściana pod końcem płyty, od strony nasypu.
        if (deck && !tunnel) {
          const isDeck = (s0: number, s1: number) => {
            return onDeck(e, (s0 + s1) / 2);
          };
          const kp = Math.max(0, k - step);
          const kn = Math.min(e.count - 1, k2 + step);
          if (k > 0 && !isDeck(e.ss[kp]!, e.ss[k]!)) emitAbutment(mb, e, k, strips, yOff, x0, z0);
          if (k2 < e.count - 1 && !isDeck(e.ss[k2]!, e.ss[kn]!)) emitAbutment(mb, e, k2, strips, yOff, x0, z0);
        }
      }
      k = k2;
    }
    // Wlot na drogę nadrzędną: zaokrąglone narożniki i przerwana linia krawędziowa.
    if (lod < 2) {
      if (cutA) emitMouth(mb, e, false, cutA, strips, yOff, x0, z0, lod);
      if (cutB) emitMouth(mb, e, true, cutB, strips, yOff, x0, z0, lod);
    }
    if (e.puddles && lod < 2) for (const p of e.puddles) emitPuddle(mb, e, p, yOff, x0, z0, x1, z1);
  }

  // Chodniki w miejscowościach (tylko z bliska).
  if (lod === 0) emitSidewalks(mb, world, world.settlements.around(I, J), x0, z0, CHUNK_SIZE, yOff);

  // Place skrzyżowań (na poziomie terenu) leżące w tym chunku.
  for (const node of nodes.values()) {
    if (node.x < x0 || node.x >= x1 || node.z < z0 || node.z >= z1) continue;
    const shape = junctionShape(roads, node.i, node.j);
    if (!shape) continue;
    const hasHighway = shape.approaches.some((a) => a.kind === 'highway');
    const y = node.y + yOff + 0.02;
    emitJunctionSurface(mb, shape, hasHighway ? ASPHALT_HIGHWAY : ASPHALT_NATIONAL, y, x0, z0, lod === 0);
    mb.color(EMBANKMENT);
    const o = shape.outline;
    for (let q = 0; q < o.length; q++) {
      const [ax, az] = o[q]!;
      const [bx, bz] = o[(q + 1) % o.length]!;
      wall(mb, ax - x0, y, az - z0, bx - x0, y, bz - z0, depth);
    }
  }

  return mb.build();
}

const cutCache = new WeakMap<RoadEdge, Map<string, Map<number, number>>>();

/**
 * Miejsca końca jezdni (s) dla każdego brzegu pasów przekroju, gdy koniec drogi
 * dochodzi do jezdni drogi nadrzędnej (capA/capB): linia przesunięta o o metrów
 * od osi kończy się tam, gdzie jej odległość od osi drogi nadrzędnej osiąga half.
 */
function endCuts(e: RoadEdge, atB: boolean, strips: Strip[]): Map<number, number> {
  let byKey = cutCache.get(e);
  if (!byKey) cutCache.set(e, (byKey = new Map()));
  const key = `${atB ? 'b' : 'a'}:${strips.length}:${strips[0]!.from}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const cap = (atB ? e.capB : e.capA)!;
  const c = cap.edge;
  const fallback = atB ? e.trimB : e.trimA;
  const out = new Map<number, number>();
  // Odcinki osi drogi nadrzędnej w pobliżu końca.
  const jx = atB ? e.xs[e.count - 1]! : e.xs[0]!;
  const jz = atB ? e.zs[e.count - 1]! : e.zs[0]!;
  let q0 = 0;
  let best = Infinity;
  for (let q = 0; q < c.count; q++) {
    const d = (c.xs[q]! - jx) * (c.xs[q]! - jx) + (c.zs[q]! - jz) * (c.zs[q]! - jz);
    if (d < best) {
      best = d;
      q0 = q;
    }
  }
  const qa = Math.max(0, q0 - 14);
  const qb = Math.min(c.count - 1, q0 + 14);
  const distToCap = (x: number, z: number) => {
    let m = Infinity;
    for (let q = qa; q < qb; q++) {
      const ax = c.xs[q]!;
      const az = c.zs[q]!;
      const dx = c.xs[q + 1]! - ax;
      const dz = c.zs[q + 1]! - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      m = Math.min(m, px * px + pz * pz);
    }
    return Math.sqrt(m);
  };
  /** Punkt drogi e w odległości s od początku, przesunięty o o metrów w prawo. */
  const pointAt = (s: number, o: number): [number, number] => {
    let k = 0;
    while (k < e.count - 2 && e.ss[k + 1]! < s) k++;
    const span = e.ss[k + 1]! - e.ss[k]!;
    const f = span > 0 ? Math.max(0, Math.min(1, (s - e.ss[k]!) / span)) : 0;
    const [n1x, n1z] = normalAt(e, k);
    const [n2x, n2z] = normalAt(e, k + 1);
    const nx = n1x + (n2x - n1x) * f;
    const nz = n1z + (n2z - n1z) * f;
    return [e.xs[k]! + (e.xs[k + 1]! - e.xs[k]!) * f + nx * o, e.zs[k]! + (e.zs[k + 1]! - e.zs[k]!) * f + nz * o];
  };
  const offsets = new Set<number>([0]);
  for (const st of strips) {
    offsets.add(st.from);
    offsets.add(st.to);
  }
  const reach = Math.min(e.length, cap.half * 4 + 30);
  for (const o of offsets) {
    let cut = fallback;
    let prevS = atB ? e.length : 0;
    let prevD = -1;
    for (let d = 0; d <= reach; d += 0.5) {
      const s = atB ? e.length - d : d;
      const [x, z] = pointAt(s, o);
      const dist = distToCap(x, z);
      if (dist >= cap.half) {
        // Interpolacja między poprzednią próbką (jeszcze na jezdni nadrzędnej) a tą.
        const f = prevD >= 0 && dist > prevD ? (cap.half - prevD) / (dist - prevD) : 1;
        cut = prevD >= 0 ? prevS + (s - prevS) * f : s;
        break;
      }
      prevS = s;
      prevD = dist;
    }
    out.set(o, cut);
  }
  byKey.set(key, out);
  return out;
}

/** Punkt drogi e w odległości s od początku, przesunięty o o metrów w prawo, z wysokością jezdni. */
function offsetPoint(e: RoadEdge, s: number, o: number): [number, number, number] {
  let k = 0;
  while (k < e.count - 2 && e.ss[k + 1]! < s) k++;
  const span = e.ss[k + 1]! - e.ss[k]!;
  const f = span > 0 ? Math.max(0, Math.min(1, (s - e.ss[k]!) / span)) : 0;
  const [n1x, n1z] = normalAt(e, k);
  const [n2x, n2z] = normalAt(e, k + 1);
  const nx = n1x + (n2x - n1x) * f;
  const nz = n1z + (n2z - n1z) * f;
  return [e.xs[k]! + (e.xs[k + 1]! - e.xs[k]!) * f + nx * o, e.ys[k]! + (e.ys[k + 1]! - e.ys[k]!) * f, e.zs[k]! + (e.zs[k + 1]! - e.zs[k]!) * f + nz * o];
}

/** Najbliższe miejsce osi drogi c: s, punkt, kierunek (jednostkowy) i wysokość. */
function nearestOn(c: RoadEdge, x: number, z: number): { s: number; tx: number; tz: number; y: number; d: number } {
  let best = Infinity;
  let out = { s: 0, tx: 1, tz: 0, y: c.ys[0]!, d: Infinity };
  for (let q = 0; q < c.count - 1; q++) {
    const ax = c.xs[q]!;
    const az = c.zs[q]!;
    const dx = c.xs[q + 1]! - ax;
    const dz = c.zs[q + 1]! - az;
    const l2 = dx * dx + dz * dz;
    if (l2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const px = ax + dx * t - x;
    const pz = az + dz * t - z;
    const d = px * px + pz * pz;
    if (d < best) {
      best = d;
      const l = Math.sqrt(l2);
      out = { s: c.ss[q]! + (c.ss[q + 1]! - c.ss[q]!) * t, tx: dx / l, tz: dz / l, y: c.ys[q]! + (c.ys[q + 1]! - c.ys[q]!) * t, d: Math.sqrt(d) };
    }
  }
  return out;
}

/** Promień zaokrąglenia narożników wlotu (m) według klasy drogi podporządkowanej. */
const MOUTH_RADIUS: Record<RoadKind, number> = { local: 6, regional: 9, national: 10, ramp: 10, highway: 12 };

/**
 * Wlot drogi e na drogę nadrzędną (skrzyżowanie T, koniec capA/capB):
 * narożniki zaokrąglone łukiem (asfalt między krawędziami obu jezdni a łukiem,
 * ze ścianką w dół do terenu) oraz przerwa w linii krawędziowej i poboczu
 * drogi nadrzędnej na szerokość wlotu. Rysowane w chunku, w którym leży środek wlotu.
 */
function emitMouth(mb: MeshBuilder, e: RoadEdge, atB: boolean, cuts: Map<number, number>, strips: Strip[], yOff: number, x0: number, z0: number, lod: number) {
  const host = (atB ? e.capB : e.capA)!.edge;
  const half = Math.max(...strips.map((st) => Math.max(Math.abs(st.from), Math.abs(st.to))));
  const sc = cuts.get(0) ?? (atB ? e.trimB : e.trimA);
  const [mx, , mz] = offsetPoint(e, sc, 0);
  if (mx < x0 || mx >= x0 + CHUNK_SIZE || mz < z0 || mz >= z0 + CHUNK_SIZE) return;
  const hit = nearestOn(host, mx, mz);
  if (hit.d > halfWidthOf(host) + 3) return;
  // Wlot na moście albo w tunelu drogi nadrzędnej nie ma narożników na gruncie.
  if (onDeck(host, hit.s) || inTunnel(host, hit.s)) return;
  const R = MOUTH_RADIUS[e.kind];
  const back = atB ? -1 : 1;
  const color = e.surface === 'dirt' ? DIRT : (FAR_STRIPS[e.kind][0] ?? strips[0]!).color;
  const lift = yOff + (e.kind === 'ramp' ? 0.035 : 0.012);
  const hostHalf = halfWidthOf(host);
  const extent: number[] = [];
  for (const sg of [-1, 1]) {
    const o = sg * half;
    const so = cuts.get(o) ?? sc;
    const C = offsetPoint(e, so, o);
    const P1 = offsetPoint(e, so + back * R, o);
    // Kierunek wzdłuż krawędzi drogi nadrzędnej, od wlotu na zewnątrz.
    const h = nearestOn(host, C[0], C[2]);
    const away = (C[0] - mx) * h.tx + (C[2] - mz) * h.tz >= 0 ? 1 : -1;
    const P2: [number, number, number] = [C[0] + h.tx * away * R, h.y, C[2] + h.tz * away * R];
    extent.push(h.s + away * R);
    const N = lod === 0 ? 6 : 3;
    const arc: [number, number, number][] = [];
    for (let q = 0; q <= N; q++) {
      const t = q / N;
      const a = (1 - t) * (1 - t);
      const b = 2 * t * (1 - t);
      const c = t * t;
      arc.push([a * P1[0] + b * C[0] + c * P2[0], a * P1[1] + b * C[1] + c * P2[1], a * P1[2] + b * C[2] + c * P2[2]]);
    }
    mb.color(color);
    for (let q = 0; q < N; q++) {
      const A = arc[q]!;
      const B = arc[q + 1]!;
      mb.triangleUp(C[0] - x0, C[1] + lift, C[2] - z0, A[0] - x0, A[1] + lift, A[2] - z0, B[0] - x0, B[1] + lift, B[2] - z0);
    }
    mb.color(EMBANKMENT);
    for (let q = 0; q < N; q++) {
      const A = arc[q]!;
      const B = arc[q + 1]!;
      wall(mb, A[0] - x0, A[1] + lift, A[2] - z0, B[0] - x0, B[1] + lift, B[2] - z0, 2.5);
      wall(mb, B[0] - x0, B[1] + lift, B[2] - z0, A[0] - x0, A[1] + lift, A[2] - z0, 2.5);
    }
  }
  // Przerwa w linii krawędziowej i poboczu drogi nadrzędnej (po stronie wlotu).
  const hostStrips = NEAR_STRIPS[host.kind];
  const line = hostStrips.find((st) => st.color === LINE && st.from > 0);
  if (!line || lod > 0 || host.kind === 'highway') return;
  const [hx, hz] = normalAtS(host, hit.s);
  // Strona drogi nadrzędnej, po której jest wlot (+1 po prawej od kierunku a → b).
  const [ax, , az] = offsetPoint(host, hit.s, 0);
  const sideSign = (mx - ax) * hx + (mz - az) * hz >= 0 ? 1 : -1;
  const s0 = Math.min(...extent);
  const s1 = Math.max(...extent);
  const hostColor = (FAR_STRIPS[host.kind][0] ?? hostStrips[0]!).color;
  mb.color(hostColor);
  const n = Math.max(1, Math.ceil((s1 - s0) / 2));
  for (let q = 0; q < n; q++) {
    const sa = s0 + ((s1 - s0) * q) / n;
    const sb = s0 + ((s1 - s0) * (q + 1)) / n;
    const a0 = offsetPoint(host, sa, sideSign * (line.from - 0.02));
    const a1 = offsetPoint(host, sa, sideSign * hostHalf);
    const b0 = offsetPoint(host, sb, sideSign * (line.from - 0.02));
    const b1 = offsetPoint(host, sb, sideSign * hostHalf);
    const y = yOff + 0.01;
    mb.quadUp([
      [a0[0] - x0, a0[1] + y, a0[2] - z0],
      [a1[0] - x0, a1[1] + y, a1[2] - z0],
      [b1[0] - x0, b1[1] + y, b1[2] - z0],
      [b0[0] - x0, b0[1] + y, b0[2] - z0],
    ]);
  }
}

function normalAtS(e: RoadEdge, s: number): [number, number] {
  let k = 0;
  while (k < e.count - 2 && e.ss[k + 1]! < s) k++;
  return normalAt(e, k);
}

/** Wnętrze tunelu między próbkami k i k2: ściany po obu stronach jezdni, sklepienie i pas lamp. */
function emitTunnel(mb: MeshBuilder, e: RoadEdge, k: number, k2: number, strips: Strip[], yOff: number, x0: number, z0: number) {
  const [n1x, n1z] = normalAt(e, k);
  const [n2x, n2z] = normalAt(e, k2);
  const ax = e.xs[k]! - x0;
  const az = e.zs[k]! - z0;
  const bx = e.xs[k2]! - x0;
  const bz = e.zs[k2]! - z0;
  const ay = e.ys[k]! + yOff;
  const by = e.ys[k2]! + yOff;
  const lo = strips[0]!.from - TUNNEL_SIDE;
  const hi = strips[strips.length - 1]!.to + TUNNEL_SIDE;
  const H = TUNNEL_HEIGHT;
  const P = (x: number, nx: number, z: number, nz: number, o: number, y: number): [number, number, number] => [x + nx * o, y, z + nz * o];
  // Chodnik serwisowy między krawędzią jezdni a ścianą (bez szczeliny pod ścianą).
  mb.color(CONCRETE_DARK);
  for (const [o0, o1] of [
    [lo, lo + TUNNEL_SIDE + 0.05],
    [hi - TUNNEL_SIDE - 0.05, hi],
  ] as const) {
    mb.quadUp([P(ax, n1x, az, n1z, o0, ay + 0.15), P(ax, n1x, az, n1z, o1, ay + 0.15), P(bx, n2x, bz, n2z, o1, by + 0.15), P(bx, n2x, bz, n2z, o0, by + 0.15)]);
  }
  mb.color(TUNNEL_WALL);
  for (const o of [lo, hi]) {
    mb.quad([P(ax, n1x, az, n1z, o, ay - 0.3), P(bx, n2x, bz, n2z, o, by - 0.3), P(bx, n2x, bz, n2z, o, by + H - 1), P(ax, n1x, az, n1z, o, ay + H - 1)]);
  }
  // Sklepienie: skosy przy ścianach i płaski strop.
  mb.color(TUNNEL_CEILING);
  const inset = 1.5;
  mb.quad([P(ax, n1x, az, n1z, lo, ay + H - 1), P(bx, n2x, bz, n2z, lo, by + H - 1), P(bx, n2x, bz, n2z, lo + inset, by + H), P(ax, n1x, az, n1z, lo + inset, ay + H)]);
  mb.quad([P(ax, n1x, az, n1z, hi, ay + H - 1), P(bx, n2x, bz, n2z, hi, by + H - 1), P(bx, n2x, bz, n2z, hi - inset, by + H), P(ax, n1x, az, n1z, hi - inset, ay + H)]);
  mb.quad([P(ax, n1x, az, n1z, lo + inset, ay + H), P(bx, n2x, bz, n2z, lo + inset, by + H), P(bx, n2x, bz, n2z, hi - inset, by + H), P(ax, n1x, az, n1z, hi - inset, ay + H)]);
  // Lampy: jasny pas pod stropem co drugi odcinek.
  if (Math.floor(e.ss[k]! / 10) % 2 === 0) {
    mb.color(TUNNEL_LAMP);
    const m = (lo + hi) / 2;
    mb.quad([P(ax, n1x, az, n1z, m - 0.4, ay + H - 0.05), P(bx, n2x, bz, n2z, m - 0.4, by + H - 0.05), P(bx, n2x, bz, n2z, m + 0.4, by + H - 0.05), P(ax, n1x, az, n1z, m + 0.4, ay + H - 0.05)]);
  }
}

/**
 * Portal tunelu w próbce k: ściana czołowa wokół wlotu ze skrzydłami. Ściana stoi
 * w płaszczyźnie, na której kończy się przekop, i sięga od dna przekopu do terenu
 * nad tunelem (siatka terenu jest na tej płaszczyźnie przecięta, chunkGeometry.ts),
 * więc wlot jest zawsze odsłonięty, a uskok terenu przykryty betonem.
 */
function emitPortal(mb: MeshBuilder, world: World, e: RoadEdge, k: number, entry: boolean, strips: Strip[], yOff: number, lod: number, x0: number, z0: number) {
  const P = portalOf(e, e.ss[k]!, entry);
  const y = P.y + yOff;
  const lo = strips[0]!.from - TUNNEL_SIDE;
  const hi = strips[strips.length - 1]!.to + TUNNEL_SIDE;
  const H = TUNNEL_HEIGHT;
  const heightAt = (x: number, z: number) => world.heightAt(x, z, lod);
  // Strona a → b: prawa normalna płaszczyzny portalu względem osi drogi (lo/hi liczone od osi w prawo).
  const [nx, nz] = normalAt(e, k);
  const flip = nx * P.rx + nz * P.rz < 0 ? -1 : 1;
  const at = (o: number): [number, number] => [P.x + P.rx * o * flip, P.z + P.rz * o * flip];
  const STEP = 1;
  const samples: { o: number; bottom: number; top: number; need: boolean }[] = [];
  for (let o = -P.reach; o <= P.reach + 1e-9; o += STEP) {
    const [x, z] = at(o);
    const [bottom, top] = portalEdgeHeights(heightAt, P, x, z);
    const core = o > lo - PORTAL_WIDE && o < hi + PORTAL_WIDE;
    // Nad wlotem i przy nim ściana ma co najmniej wysokość portalu; dalej tylko tam, gdzie jest uskok terenu.
    samples.push({
      o,
      bottom: (core ? Math.min(bottom, y) : bottom) - 0.3,
      top: Math.max(top + 0.3, core ? y + H + PORTAL_TOP : -Infinity),
      need: core || top - bottom > 0.05,
    });
  }
  mb.color(CONCRETE);
  const P3 = (o: number, h: number): [number, number, number] => {
    const [x, z] = at(o);
    return [x - x0, h, z - z0];
  };
  for (let q = 0; q + 1 < samples.length; q++) {
    const a = samples[q]!;
    const b = samples[q + 1]!;
    if (!a.need && !b.need) continue;
    // Wlot: między ścianami tunelu ściana zaczyna się dopiero nad sklepieniem.
    const inA = a.o >= lo && a.o <= hi;
    const inB = b.o >= lo && b.o <= hi;
    const ba = inA ? y + H : a.bottom;
    const bb = inB ? y + H : b.bottom;
    if (inA !== inB) {
      // Krawędź wlotu dokładnie na ścianie tunelu.
      const edge = inA ? hi : lo;
      const t = (edge - a.o) / (b.o - a.o);
      const tTop = a.top + (b.top - a.top) * t;
      const tBottom = a.bottom + (b.bottom - a.bottom) * t;
      if (inA) {
        mb.quad([P3(a.o, ba), P3(edge, y + H), P3(edge, tTop), P3(a.o, a.top)]);
        mb.quad([P3(edge, tBottom), P3(b.o, bb), P3(b.o, b.top), P3(edge, tTop)]);
      } else {
        mb.quad([P3(a.o, ba), P3(edge, tBottom), P3(edge, tTop), P3(a.o, a.top)]);
        mb.quad([P3(edge, y + H), P3(b.o, bb), P3(b.o, b.top), P3(edge, tTop)]);
      }
      continue;
    }
    mb.quad([P3(a.o, ba), P3(b.o, bb), P3(b.o, b.top), P3(a.o, a.top)]);
  }
  // Gzyms nad wlotem.
  mb.color(CONCRETE_DARK);
  const top = Math.max(...samples.filter((s) => s.o >= lo - PORTAL_WIDE && s.o <= hi + PORTAL_WIDE).map((s) => s.top));
  const Q = (o: number, f: number): [number, number, number] => {
    const [x, z] = at(o);
    return [x - P.ix * f - x0, top, z - P.iz * f - z0];
  };
  mb.quadUp([Q(lo - PORTAL_WIDE, -1), Q(hi + PORTAL_WIDE, -1), Q(hi + PORTAL_WIDE, 1), Q(lo - PORTAL_WIDE, 1)]);
}

/** Prostopadła do osi w próbce k (w prawo od kierunku a → b), jednostkowa. */
function normalAt(e: RoadEdge, k: number): [number, number] {
  const a = Math.max(0, k - 1);
  const b = Math.min(e.count - 1, k + 1);
  const tx = e.xs[b]! - e.xs[a]!;
  const tz = e.zs[b]! - e.zs[a]!;
  const len = Math.sqrt(tx * tx + tz * tz) || 1;
  return [-tz / len, tx / len];
}

function emitSegment(
  mb: MeshBuilder,
  e: RoadEdge,
  k: number,
  k2: number,
  strips: Strip[],
  lod: number,
  yOff: number,
  depth: number,
  x0: number,
  z0: number,
  deck = false,
  faOf: (o: number) => number = () => 0,
  fbOf: (o: number) => number = () => 1,
  barrier = true,
  wA = 1,
  wB = 1,
) {
  // Końce odcinka: ułamki cięciwy k → k2 (przycięcie na końcu jezdni), osobno dla każdego przesunięcia od osi.
  const [m1x, m1z] = normalAt(e, k);
  const [m2x, m2z] = normalAt(e, k2);
  const lerp = (p: number, q: number, f: number) => p + (q - p) * f;
  /** Punkt przesunięty o o metrów od osi w ułamku f odcinka (współrzędne chunku). */
  const at = (f: number, o0: number): [number, number, number] => {
    const nx = lerp(m1x, m2x, f);
    const nz = lerp(m1z, m2z, f);
    // Przewężenie: przesunięcia od osi skalowane płynnie wzdłuż odcinka.
    const o = o0 * lerp(wA, wB, f);
    return [lerp(e.xs[k]!, e.xs[k2]!, f) - x0 + nx * o, lerp(e.ys[k]!, e.ys[k2]!, f) + yOff, lerp(e.zs[k]!, e.zs[k2]!, f) - z0 + nz * o];
  };
  const fa = faOf(0);
  const fb = fbOf(0);
  const n1x = lerp(m1x, m2x, fa);
  const n1z = lerp(m1z, m2z, fa);
  const n2x = lerp(m1x, m2x, fb);
  const n2z = lerp(m1z, m2z, fb);
  const ax = lerp(e.xs[k]!, e.xs[k2]!, fa) - x0;
  const az = lerp(e.zs[k]!, e.zs[k2]!, fa) - z0;
  const bx = lerp(e.xs[k]!, e.xs[k2]!, fb) - x0;
  const bz = lerp(e.zs[k]!, e.zs[k2]!, fb) - z0;
  const ay = lerp(e.ys[k]!, e.ys[k2]!, fa) + yOff;
  const by = lerp(e.ys[k]!, e.ys[k2]!, fb) + yOff;
  // Przerywane: 5 m linii, 10 m przerwy.
  const dashOn = Math.floor(e.ss[k]! / 5) % 3 === 0;

  for (const s of strips) {
    const a0 = Math.min(1, faOf(s.from));
    const a1 = Math.min(1, faOf(s.to));
    const b0 = Math.max(0, fbOf(s.from));
    const b1 = Math.max(0, fbOf(s.to));
    // Pas w całości poza końcem jezdni (po obu brzegach) pomijamy.
    if ((a0 >= b0 && a1 >= b1) || (b0 <= 0 && b1 <= 0) || (a0 >= 1 && a1 >= 1)) continue;
    mb.color(s.dash && dashOn ? s.dash : s.color);
    mb.quadUp([at(a0, s.from), at(a1, s.to), at(Math.max(a1, b1), s.to), at(Math.max(a0, b0), s.from)]);
  }

  // Na moście zamiast ścianek nasypu jest płyta (emitDeck).
  if (!deck) {
    mb.color(EMBANKMENT);
    for (const o of [strips[0]!.from, strips[strips.length - 1]!.to]) {
      const f0 = Math.min(1, faOf(o));
      const f1 = Math.max(f0, Math.min(1, fbOf(o)));
      if (f1 <= f0) continue;
      const p = at(f0, o);
      const q = at(f1, o);
      wall(mb, p[0], p[1], p[2], q[0], q[1], q[2], depth);
    }
  }

  if (e.kind === 'highway' && lod <= 1 && barrier) {
    // Betonowa bariera w pasie rozdziału: dwie ściany i wierzch.
    mb.color(BARRIER);
    const h = BARRIER_HEIGHT;
    for (const o of [-BARRIER_HALF, BARRIER_HALF]) {
      const p1x = ax + n1x * o;
      const p1z = az + n1z * o;
      const p2x = bx + n2x * o;
      const p2z = bz + n2z * o;
      mb.triangle(p1x, ay, p1z, p2x, by, p2z, p2x, by + h, p2z);
      mb.triangle(p1x, ay, p1z, p2x, by + h, p2z, p1x, ay + h, p1z);
    }
    mb.color(BARRIER, 1.1);
    mb.quadUp([
      [ax - n1x * BARRIER_HALF, ay + h, az - n1z * BARRIER_HALF],
      [ax + n1x * BARRIER_HALF, ay + h, az + n1z * BARRIER_HALF],
      [bx + n2x * BARRIER_HALF, by + h, bz + n2z * BARRIER_HALF],
      [bx - n2x * BARRIER_HALF, by + h, bz - n2z * BARRIER_HALF],
    ]);
  }
}

/**
 * Płyta mostu między próbkami k i k2: boki i spód płyty, barierki na obu
 * krawędziach i filary co PILLAR_SPACING metrów (nie na drodze pod spodem).
 */
function emitDeck(
  mb: MeshBuilder,
  world: World,
  e: RoadEdge,
  k: number,
  k2: number,
  strips: Strip[],
  lod: number,
  yOff: number,
  x0: number,
  z0: number,
) {
  const [n1x, n1z] = normalAt(e, k);
  const [n2x, n2z] = normalAt(e, k2);
  const ax = e.xs[k]! - x0;
  const az = e.zs[k]! - z0;
  const bx = e.xs[k2]! - x0;
  const bz = e.zs[k2]! - z0;
  const ay = e.ys[k]! + yOff;
  const by = e.ys[k2]! + yOff;
  const lo = strips[0]!.from;
  const hi = strips[strips.length - 1]!.to;
  const P = (x: number, nx: number, z: number, nz: number, o: number, y: number): [number, number, number] => [x + nx * o, y, z + nz * o];

  // Boki i spód płyty.
  mb.color(CONCRETE_DARK);
  for (const o of [lo, hi]) {
    mb.quad([P(ax, n1x, az, n1z, o, ay), P(bx, n2x, bz, n2z, o, by), P(bx, n2x, bz, n2z, o, by - SLAB), P(ax, n1x, az, n1z, o, ay - SLAB)]);
  }
  mb.quad([P(ax, n1x, az, n1z, lo, ay - SLAB), P(bx, n2x, bz, n2z, lo, by - SLAB), P(bx, n2x, bz, n2z, hi, by - SLAB), P(ax, n1x, az, n1z, hi, ay - SLAB)]);

  // Barierki: ścianki po obu krawędziach.
  mb.color(CONCRETE);
  for (const edge of [lo + PARAPET_HALF, hi - PARAPET_HALF]) {
    for (const o of [edge - PARAPET_HALF, edge + PARAPET_HALF]) {
      mb.quad([P(ax, n1x, az, n1z, o, ay), P(bx, n2x, bz, n2z, o, by), P(bx, n2x, bz, n2z, o, by + PARAPET), P(ax, n1x, az, n1z, o, ay + PARAPET)]);
    }
    mb.quad([
      P(ax, n1x, az, n1z, edge - PARAPET_HALF, ay + PARAPET),
      P(bx, n2x, bz, n2z, edge - PARAPET_HALF, by + PARAPET),
      P(bx, n2x, bz, n2z, edge + PARAPET_HALF, by + PARAPET),
      P(ax, n1x, az, n1z, edge + PARAPET_HALF, ay + PARAPET),
    ]);
  }

  // Filary pod płytą.
  if (lod > 1 || Math.floor(e.ss[k]! / PILLAR_SPACING) === Math.floor(e.ss[k2]! / PILLAR_SPACING)) return;
  const tx = e.xs[k2]! - e.xs[k]!;
  const tz = e.zs[k2]! - e.zs[k]!;
  const tl = Math.sqrt(tx * tx + tz * tz) || 1;
  const ux = tx / tl;
  const uz = tz / tl;
  const offsets = hi - lo > 12 ? [lo * 0.55, hi * 0.55] : [(lo + hi) / 2];
  for (const o of offsets) {
    const wx = e.xs[k2]! + n2x * o;
    const wz = e.zs[k2]! + n2z * o;
    const ground = world.heightAt(wx, wz, lod);
    const top = e.ys[k2]! + yOff - SLAB;
    if (top - ground < 2) continue;
    // Filar nie może stać na jezdni, która biegnie pod mostem.
    const below = world.roadAt(wx, wz, ground);
    if (below && below.inside > -1.5) continue;
    const cx = wx - x0;
    const cz = wz - z0;
    mb.color(CONCRETE);
    const c = (a: number, b: number, y: number): [number, number, number] => [cx + ux * a + n2x * b, y, cz + uz * a + n2z * b];
    const h = PILLAR_HALF;
    const corners: [number, number][] = [
      [-h, -h],
      [h, -h],
      [h, h],
      [-h, h],
    ];
    for (let q = 0; q < 4; q++) {
      const [a1, b1] = corners[q]!;
      const [a2, b2] = corners[(q + 1) % 4]!;
      mb.quad([c(a1, b1, ground - 0.5), c(a2, b2, ground - 0.5), c(a2, b2, top), c(a1, b1, top)]);
    }
  }
}

/** Przyczółek: pionowa ściana w poprzek jezdni pod końcem płyty mostu. */
function emitAbutment(mb: MeshBuilder, e: RoadEdge, k: number, strips: Strip[], yOff: number, x0: number, z0: number) {
  const [nx, nz] = normalAt(e, k);
  const x = e.xs[k]! - x0;
  const z = e.zs[k]! - z0;
  const y = e.ys[k]! + yOff;
  const lo = strips[0]!.from - 0.5;
  const hi = strips[strips.length - 1]!.to + 0.5;
  mb.color(CONCRETE_DARK);
  mb.quad([
    [x + nx * lo, y - SLAB, z + nz * lo],
    [x + nx * hi, y - SLAB, z + nz * hi],
    [x + nx * hi, y - ABUTMENT, z + nz * hi],
    [x + nx * lo, y - ABUTMENT, z + nz * lo],
  ]);
}

/** Pionowa ścianka od odcinka p–q w dół o depth metrów. */
function wall(mb: MeshBuilder, px: number, py: number, pz: number, qx: number, qy: number, qz: number, depth: number) {
  mb.triangle(px, py, pz, qx, qy, qz, qx, qy - depth, qz);
  mb.triangle(px, py, pz, qx, qy - depth, qz, px, py - depth, pz);
}
