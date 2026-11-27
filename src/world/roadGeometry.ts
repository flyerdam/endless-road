import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { MeshBuilder, type MeshData } from './meshBuilder';
import { BARRIER_HALF, BARRIER_HEIGHT, ROAD_SURFACE_OFFSET } from './roadProfile';
import { ROAD_SPECS, type RoadEdge, type RoadKind } from './roads';
import type { Rgb } from './terrainColors';
import type { World } from './world';

const ASPHALT_HIGHWAY: Rgb = [74, 77, 82];
const ASPHALT_NATIONAL: Rgb = [88, 90, 94];
const ASPHALT_REGIONAL: Rgb = [94, 95, 97];
const ASPHALT_LOCAL: Rgb = [100, 100, 101];
const SHOULDER: Rgb = [116, 116, 111];
const LINE: Rgb = [234, 234, 226];
const MEDIAN: Rgb = [111, 154, 69];
const BARRIER: Rgb = [186, 183, 175];
const EMBANKMENT: Rgb = [112, 104, 88];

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

const FAR_STRIPS: Record<RoadKind, Strip[]> = {
  highway: [
    { from: -11.5, to: -2, color: ASPHALT_HIGHWAY },
    { from: -2, to: 2, color: MEDIAN },
    { from: 2, to: 11.5, color: ASPHALT_HIGHWAY },
  ],
  national: [{ from: -4.5, to: 4.5, color: ASPHALT_NATIONAL }],
  regional: [{ from: -3.75, to: 3.75, color: ASPHALT_REGIONAL }],
  local: LOCAL_STRIPS,
};

const NEAR_STRIPS: Record<RoadKind, Strip[]> = {
  highway: HIGHWAY_STRIPS,
  national: NATIONAL_STRIPS,
  regional: REGIONAL_STRIPS,
  local: LOCAL_STRIPS,
};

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
const DISC_SEGMENTS = 20;

// Okrąg jednostkowy dla placów skrzyżowań. To tylko geometria wizualna,
// więc różnica na ostatnim bicie między przeglądarkami nic tu nie zmienia.
const CIRCLE: [number, number][] = Array.from({ length: DISC_SEGMENTS }, (_, k) => {
  const a = (k / DISC_SEGMENTS) * Math.PI * 2;
  // eslint-disable-next-line no-restricted-properties
  return [Math.cos(a), Math.sin(a)];
});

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
      nodes.set(`${e.a.i},${e.a.j}`, e.a);
      nodes.set(`${e.b.i},${e.b.j}`, e.b);
    }

    const spec = ROAD_SPECS[e.kind];
    const m = spec.halfWidth + 1;
    if (e.maxX + m < x0 || e.minX - m > x1 || e.maxZ + m < z0 || e.minZ - m > z1) continue;

    const strips = lod === 0 ? NEAR_STRIPS[e.kind] : FAR_STRIPS[e.kind];
    // Jezdnię kończymy na placu skrzyżowania (lekko na niego zachodząc) albo na krawędzi drogi, z której odchodzi ulica.
    const { trimA, trimB } = e;

    let k = 0;
    while (k < e.count - 1) {
      const k2 = Math.min(k + step, e.count - 1);
      const mx = (e.xs[k]! + e.xs[k2]!) / 2;
      const mz = (e.zs[k]! + e.zs[k2]!) / 2;
      if (mx >= x0 && mx < x1 && mz >= z0 && mz < z1 && e.ss[k2]! > trimA && e.ss[k]! < trimB) {
        emitSegment(mb, e, k, k2, strips, lod, yOff, depth, x0, z0);
      }
      k = k2;
    }
  }

  // Place skrzyżowań leżące w tym chunku.
  for (const node of nodes.values()) {
    if (node.x < x0 || node.x >= x1 || node.z < z0 || node.z >= z1) continue;
    const r = roads.junctionRadius(node.i, node.j);
    const hasHighway = roads.grid.links(node.i, node.j).some((l) => l.kind === 'highway');
    mb.color(hasHighway ? ASPHALT_HIGHWAY : ASPHALT_NATIONAL);
    const cxl = node.x - x0;
    const czl = node.z - z0;
    const y = node.y + yOff + 0.02;
    for (let s = 0; s < DISC_SEGMENTS; s++) {
      const p = CIRCLE[s]!;
      const q = CIRCLE[(s + 1) % DISC_SEGMENTS]!;
      mb.triangleUp(cxl, y, czl, cxl + p[0] * r, y, czl + p[1] * r, cxl + q[0] * r, y, czl + q[1] * r);
    }
    mb.color(EMBANKMENT);
    for (let s = 0; s < DISC_SEGMENTS; s++) {
      const p = CIRCLE[s]!;
      const q = CIRCLE[(s + 1) % DISC_SEGMENTS]!;
      wall(mb, cxl + p[0] * r, y, czl + p[1] * r, cxl + q[0] * r, y, czl + q[1] * r, depth);
    }
  }

  return mb.build();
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
) {
  const [n1x, n1z] = normalAt(e, k);
  const [n2x, n2z] = normalAt(e, k2);
  const ax = e.xs[k]! - x0;
  const az = e.zs[k]! - z0;
  const bx = e.xs[k2]! - x0;
  const bz = e.zs[k2]! - z0;
  const ay = e.ys[k]! + yOff;
  const by = e.ys[k2]! + yOff;
  // Przerywane: 5 m linii, 10 m przerwy.
  const dashOn = Math.floor(e.ss[k]! / 5) % 3 === 0;

  for (const s of strips) {
    mb.color(s.dash && dashOn ? s.dash : s.color);
    mb.quadUp([
      [ax + n1x * s.from, ay, az + n1z * s.from],
      [ax + n1x * s.to, ay, az + n1z * s.to],
      [bx + n2x * s.to, by, bz + n2z * s.to],
      [bx + n2x * s.from, by, bz + n2z * s.from],
    ]);
  }

  mb.color(EMBANKMENT);
  for (const o of [strips[0]!.from, strips[strips.length - 1]!.to]) {
    wall(mb, ax + n1x * o, ay, az + n1z * o, bx + n2x * o, by, bz + n2z * o, depth);
  }

  if (e.kind === 'highway' && lod <= 1) {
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

/** Pionowa ścianka od odcinka p–q w dół o depth metrów. */
function wall(mb: MeshBuilder, px: number, py: number, pz: number, qx: number, qy: number, qz: number, depth: number) {
  mb.triangle(px, py, pz, qx, qy, qz, qx, qy - depth, qz);
  mb.triangle(px, py, pz, qx, qy - depth, qz, px, py - depth, pz);
}
