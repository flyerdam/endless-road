import { REGION_SIZE } from '../world/constants';
import { inTunnel, onDeck, SAMPLE_SPACING, type RoadEdge } from '../world/roads';
import type { World } from '../world/world';
import { cruiseLane } from './cruise';
import { forwardOf, yawOf } from './vehicle';

/** Miejsce i kierunek, w którym stawiamy pojazd. */
export interface Pose {
  x: number;
  z: number;
  yaw: number;
}

/** Ile próbek od końca drogi trzymamy się z dala od placu skrzyżowania. */
function endMargin(world: World, e: RoadEdge): number {
  const r = Math.max(world.roads.junctionRadius(e.a.i, e.a.j), world.roads.junctionRadius(e.b.i, e.b.j));
  return Math.ceil((r + 25) / SAMPLE_SPACING);
}

/**
 * Pozycja na prawym (zewnętrznym) pasie drogi `e` w próbce k.
 * dir = +1 jedzie od a do b, −1 od b do a.
 */
export function poseOnEdge(world: World, e: RoadEdge, k: number, dir: 1 | -1): Pose {
  const m = endMargin(world, e);
  if (e.count > 2 * m + 1) k = Math.max(m, Math.min(e.count - 1 - m, k));
  const k0 = Math.max(0, k - 1);
  const k1 = Math.min(e.count - 1, k + 1);
  let tx = e.xs[k1]! - e.xs[k0]!;
  let tz = e.zs[k1]! - e.zs[k0]!;
  const len = Math.sqrt(tx * tx + tz * tz) || 1;
  tx = (tx / len) * dir;
  tz = (tz / len) * dir;
  const lane = cruiseLane(e);
  // Ruch prawostronny: pas po prawej od kierunku jazdy, prawa normalna to (−tz, tx).
  return { x: e.xs[k]! - tz * lane, z: e.zs[k]! + tx * lane, yaw: yawOf(tx, tz) };
}

/**
 * Najbliższe miejsce na drodze (dowolnej, także gruntowej). Jeśli podano yaw, jedziemy w tę stronę
 * drogi, która jest bliższa temu kierunkowi.
 */
export function nearestRoadPose(world: World, x: number, z: number, yaw?: number): Pose | null {
  const I = Math.floor(x / REGION_SIZE);
  const J = Math.floor(z / REGION_SIZE);
  let best: RoadEdge | null = null;
  let bestK = 0;
  let bestD = Infinity;
  // Wszystkie drogi okolicy: sieć, ulice osad i trasy terenowe (reset wraca na najbliższą, także gruntową).
  for (const e of world.roadsAround(I, J)) {
    if (e.maxX < x - bestD || e.minX > x + bestD || e.maxZ < z - bestD || e.minZ > z + bestD) continue;
    for (let k = 0; k < e.count; k++) {
      const dx = e.xs[k]! - x;
      const dz = e.zs[k]! - z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < bestD) {
        bestD = d;
        best = e;
        bestK = k;
      }
    }
  }
  if (!best) return null;
  let dir: 1 | -1 = 1;
  if (yaw !== undefined) {
    const f = forwardOf(yaw);
    const k1 = Math.min(best.count - 1, bestK + 1);
    const k0 = Math.max(0, bestK - 1);
    const dot = (best.xs[k1]! - best.xs[k0]!) * f.x + (best.zs[k1]! - best.zs[k0]!) * f.z;
    dir = dot < 0 ? -1 : 1;
  }
  return poseOnEdge(world, best, bestK, dir);
}

/** Pozycja startowa świata: autostrada wychodząca z dużego miasta najbliżej (0, 0). */
/**
 * Fragment drogi, na którym pojazd o długości `span` (m) stoi płasko: bez mostu,
 * tunelu i większej różnicy wysokości niż ok. 4% spadku. Szukamy od `start` w stronę `dir`.
 * Długi zestaw (tir z naczepą) na krawędzi wiaduktu zwisa nad dołem i spadłby, więc takie miejsca omijamy.
 */
function flatSpan(e: RoadEdge, start: number, dir: 1 | -1, span: number): number | null {
  const m = Math.ceil((span / 2 + 2) / SAMPLE_SPACING);
  const limit = Math.floor(e.count * 0.4);
  for (let t = 0; t <= limit; t++) {
    const k = start + dir * t;
    if (k - m < 0 || k + m >= e.count) return null;
    let lo = Infinity;
    let hi = -Infinity;
    let ok = true;
    for (let i = k - m; i <= k + m && ok; i++) {
      const s = e.ss[i]!;
      if (onDeck(e, s) || inTunnel(e, s)) ok = false;
      lo = Math.min(lo, e.ys[i]!);
      hi = Math.max(hi, e.ys[i]!);
    }
    if (ok && hi - lo <= 0.1 + 0.04 * span) return k;
  }
  return null;
}

/** Miejsce startu: kawałek autostrady za miastem, płaski na całej długości `span` (m) pojazdu. */
export function spawnPose(world: World, span = 0): Pose {
  const [i, j] = world.roads.grid.metro(0, 0);
  const e = world.roads.edgesOfNode(i, j).find((x) => x.kind === 'highway');
  if (e) {
    // Kawałek za miastem, w stronę od niego.
    const fromA = e.a.i === i && e.a.j === j;
    const start = Math.floor(e.count * (fromA ? 0.3 : 0.7));
    const k = flatSpan(e, start, fromA ? 1 : -1, span) ?? start;
    return poseOnEdge(world, e, k, fromA ? 1 : -1);
  }
  const n = world.roads.grid.node(i, j);
  return nearestRoadPose(world, n.x, n.z) ?? { x: n.x, z: n.z, yaw: 0 };
}

/** Wyjazd ze skrzyżowania (i, j) wybraną drogą, najchętniej autostradą. */
export function junctionExitPose(world: World, i: number, j: number, pick = 0): Pose | null {
  const edges = world.roads.edgesOfNode(i, j);
  if (!edges.length) return null;
  const sorted = [...edges].sort((p, q) => (p.kind === q.kind ? 0 : p.kind === 'highway' ? -1 : 1));
  const e = sorted[pick % sorted.length]!;
  const fromA = e.a.i === i && e.a.j === j;
  return fromA ? poseOnEdge(world, e, 0, 1) : poseOnEdge(world, e, e.count - 1, -1);
}
