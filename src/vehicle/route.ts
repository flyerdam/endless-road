import { REGION_SIZE } from '../world/constants';
import type { RegionNode } from '../world/regions';
import { roadLabel, type RoadLabel } from '../world/roadNames';
import { ROAD_SPECS, type RoadEdge } from '../world/roads';
import { pointAt } from '../world/settlements';
import type { World } from '../world/world';
import { forwardOf, wrapAngle, yawOf } from './vehicle';

/** Droga sieci przejeżdżana w danym kierunku (+1: od a do b). */
export interface Leg {
  edge: RoadEdge;
  dir: 1 | -1;
}

/** Wylot ze skrzyżowania przed autem. */
export interface Exit {
  leg: Leg;
  /** Kąt skrętu (rad), dodatni w lewo. */
  angle: number;
  arrow: string;
  label: RoadLabel;
  /** Miasteczko na końcu tej drogi i odległość do niego (m). */
  destination: string;
  distance: number;
}

/** Punkt trasy przed autem: pozycja na pasie i kierunek jazdy. */
export interface RoutePoint {
  x: number;
  z: number;
  tx: number;
  tz: number;
  edge: RoadEdge;
}

/** Ile próbek (5 m) od skrzyżowania mierzymy kierunek wlotu i wylotu. */
const TANGENT_SAMPLES = 8;

function arrowFor(angle: number): string {
  const deg = (angle * 180) / Math.PI;
  if (Math.abs(deg) < 25) return '↑';
  if (Math.abs(deg) > 150) return '↓';
  if (deg > 0) return deg < 70 ? '↖' : '←';
  return deg > -70 ? '↗' : '→';
}

/**
 * Pozycja auta w grafie dróg: bieżąca droga, kierunek, odległość do
 * następnego skrzyżowania i wybrany wylot. Zasila tryb cruise i drogowskazy.
 */
export class RouteTracker {
  leg: Leg | null = null;
  /** Odległość do skrzyżowania przed autem (m wzdłuż drogi). */
  remaining = Infinity;
  /** Pozycja auta wzdłuż bieżącej drogi (m od jej początku a). */
  private s = 0;
  private k = 0;
  private chosen: string | null = null;

  reset(): void {
    this.leg = null;
    this.chosen = null;
    this.remaining = Infinity;
  }

  /** Węzeł, do którego jedziemy. */
  nodeAhead(): RegionNode | null {
    if (!this.leg) return null;
    return this.leg.dir === 1 ? this.leg.edge.b : this.leg.edge.a;
  }

  update(world: World, x: number, z: number, yaw: number): void {
    if (!this.leg || !this.project(x, z)) this.locate(world, x, z, yaw);
    const leg = this.leg;
    if (!leg) return;

    // Zawrócenie: jedziemy pod prąd względem zapamiętanego kierunku.
    const f = forwardOf(yaw);
    const p = pointAt(leg.edge, this.s);
    // Przy skrzyżowaniu (ostry skręt) kurs auta jeszcze nie pasuje do nowej drogi.
    const nearEnd = this.s < 30 || this.s > leg.edge.length - 30;
    if (!nearEnd && (p.tx * f.x + p.tz * f.z) * leg.dir < -0.5) {
      leg.dir = leg.dir === 1 ? -1 : 1;
      this.chosen = null;
    }
    this.remaining = leg.dir === 1 ? leg.edge.length - this.s : this.s;

    // Minęliśmy skrzyżowanie: przechodzimy na wybrany wylot.
    if (this.remaining < 2.5) {
      const next = this.next(world);
      if (next) {
        this.leg = { ...next.leg };
        this.k = next.leg.dir === 1 ? 0 : next.leg.edge.count - 1;
        this.chosen = null;
        if (!this.project(x, z)) this.locate(world, x, z, yaw);
        if (this.leg) this.remaining = this.leg.dir === 1 ? this.leg.edge.length - this.s : this.s;
      }
    }
  }

  /** Wyloty ze skrzyżowania przed autem, od lewej do prawej. */
  exits(world: World): Exit[] {
    const leg = this.leg;
    const node = this.nodeAhead();
    if (!leg || !node) return [];
    const e = leg.edge;
    const n = e.count;
    const m = Math.min(TANGENT_SAMPLES, n - 1);
    const inYaw =
      leg.dir === 1 ? yawOf(e.xs[n - 1]! - e.xs[n - 1 - m]!, e.zs[n - 1]! - e.zs[n - 1 - m]!) : yawOf(e.xs[0]! - e.xs[m]!, e.zs[0]! - e.zs[m]!);
    const out: Exit[] = [];
    const edges = world.roads.edgesOfNode(node.i, node.j);
    for (const e2 of edges) {
      if (e2.id === e.id && edges.length > 1) continue;
      const fromA = e2.a.i === node.i && e2.a.j === node.j;
      const n2 = e2.count;
      const m2 = Math.min(TANGENT_SAMPLES, n2 - 1);
      const outYaw = fromA
        ? yawOf(e2.xs[m2]! - e2.xs[0]!, e2.zs[m2]! - e2.zs[0]!)
        : yawOf(e2.xs[n2 - 1 - m2]! - e2.xs[n2 - 1]!, e2.zs[n2 - 1 - m2]! - e2.zs[n2 - 1]!);
      const angle = wrapAngle(outYaw - inYaw);
      const far = fromA ? e2.b : e2.a;
      out.push({
        leg: { edge: e2, dir: fromA ? 1 : -1 },
        angle,
        arrow: arrowFor(angle),
        label: roadLabel(world.seed, e2),
        destination: world.settlements.townName(far.i, far.j),
        distance: this.remaining + e2.length,
      });
    }
    return out.sort((a, b) => b.angle - a.angle);
  }

  /** Wylot, którym pojedziemy: wybrany przez gracza albo najbardziej na wprost. */
  next(world: World): Exit | null {
    const exits = this.exits(world);
    if (exits.length === 0) return null;
    const chosen = exits.find((x) => x.leg.edge.id === this.chosen);
    if (chosen) return chosen;
    return exits.reduce((best, x) => (Math.abs(x.angle) < Math.abs(best.angle) ? x : best));
  }

  /** Zmienia wybrany wylot: −1 w lewo, +1 w prawo, 0 prosto. */
  select(world: World, delta: -1 | 0 | 1): void {
    if (delta === 0) {
      this.chosen = null;
      return;
    }
    const exits = this.exits(world);
    const current = this.next(world);
    if (!current) return;
    const idx = exits.indexOf(exits.find((x) => x.leg.edge.id === current.leg.edge.id)!);
    const target = exits[Math.max(0, Math.min(exits.length - 1, idx + delta))]!;
    this.chosen = target.leg.edge.id;
  }

  label(world: World): RoadLabel | null {
    return this.leg ? roadLabel(world.seed, this.leg.edge) : null;
  }

  /**
   * Punkt trasy `dist` metrów przed autem, przesunięty na pas `lane(edge)`
   * (m w prawo od kierunku jazdy). Za skrzyżowaniem idzie wybranym wylotem.
   */
  pointAhead(world: World, dist: number, lane: (e: RoadEdge) => number): RoutePoint | null {
    const leg = this.leg;
    if (!leg) return null;
    let target: Leg = leg;
    let s = this.s + dist * leg.dir;
    if (dist > this.remaining) {
      const next = this.next(world);
      if (next) {
        target = next.leg;
        const over = dist - this.remaining;
        s = next.leg.dir === 1 ? over : next.leg.edge.length - over;
      }
    }
    const p = pointAt(target.edge, Math.max(0, Math.min(target.edge.length, s)));
    const tx = p.tx * target.dir;
    const tz = p.tz * target.dir;
    const off = lane(target.edge);
    // Prawa strona kierunku jazdy (tx, tz) to (−tz, tx).
    return { x: p.x - tz * off, z: p.z + tx * off, tx, tz, edge: target.edge };
  }

  /** Rzut auta na bieżącą drogę w okolicy poprzedniej próbki; false, gdy auto z niej zjechało. */
  private project(x: number, z: number): boolean {
    const e = this.leg!.edge;
    let best = this.k;
    let bestD = Infinity;
    const lo = Math.max(0, this.k - 40);
    const hi = Math.min(e.count - 1, this.k + 40);
    for (let k = lo; k <= hi; k++) {
      const dx = e.xs[k]! - x;
      const dz = e.zs[k]! - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    this.k = best;
    // Dokładniej: rzut na sąsiedni odcinek.
    const k2 = best < e.count - 1 ? best + 1 : best - 1;
    const sx = e.xs[k2]! - e.xs[best]!;
    const sz = e.zs[k2]! - e.zs[best]!;
    const len2 = sx * sx + sz * sz || 1;
    const t = ((x - e.xs[best]!) * sx + (z - e.zs[best]!) * sz) / len2;
    this.s = Math.max(0, Math.min(e.length, e.ss[best]! + (e.ss[k2]! - e.ss[best]!) * Math.max(-1, Math.min(1, t))));
    return Math.sqrt(bestD) < ROAD_SPECS[e.kind].halfWidth + 15;
  }

  /** Szuka najbliższej drogi sieci (do 40 m) i ustala kierunek jazdy z kursu auta. */
  private locate(world: World, x: number, z: number, yaw: number): void {
    const I = Math.floor(x / REGION_SIZE);
    const J = Math.floor(z / REGION_SIZE);
    let best: RoadEdge | null = null;
    let bestK = 0;
    let bestD = 40;
    for (const e of world.roads.edgesAround(I, J, 1)) {
      if (x < e.minX - bestD || x > e.maxX + bestD || z < e.minZ - bestD || z > e.maxZ + bestD) continue;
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
    this.chosen = null;
    if (!best) {
      this.leg = null;
      this.remaining = Infinity;
      return;
    }
    const f = forwardOf(yaw);
    const k1 = Math.min(best.count - 1, bestK + 1);
    const k0 = Math.max(0, bestK - 1);
    const dot = (best.xs[k1]! - best.xs[k0]!) * f.x + (best.zs[k1]! - best.zs[k0]!) * f.z;
    this.leg = { edge: best, dir: dot < 0 ? -1 : 1 };
    this.k = bestK;
    this.s = best.ss[bestK]!;
  }
}
