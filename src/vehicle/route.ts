import { REGION_SIZE } from '../world/constants';
import type { RegionNode } from '../world/regions';
import { roadLabel, type RoadLabel } from '../world/roadNames';
import { junctionShape } from '../world/junctionGeometry';
import { ROAD_SPECS, samplePoint, type RoadEdge } from '../world/roads';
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
  /** Skąd zaczynamy na nowej drodze (m od jej początku). */
  startS: number;
  /** Ile metrów przed końcem bieżącej drogi trzeba skręcić (zjazd z autostrady), 0: na końcu. */
  branch: number;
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

/** Próbka drogi najbliższa odległości s od jej początku. */
function indexAt(e: RoadEdge, s: number): number {
  let lo = 0;
  let hi = e.count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.ss[mid]! <= s) lo = mid;
    else hi = mid;
  }
  return s - e.ss[lo]! < e.ss[hi]! - s ? lo : hi;
}

/** Oznaczenie wylotu na drogowskazie: zjazd, wjazd na autostradę (jej numer) albo numer drogi. */
function exitLabel(world: World, e: RoadEdge): RoadLabel {
  if (e.ramp?.target) return roadLabel(world.seed, e.ramp.target.highway);
  if (e.ramp) return e.ramp.exit ? { text: 'zjazd', kind: 'ramp' } : roadLabel(world.seed, e.ramp.highway);
  return roadLabel(world.seed, e);
}

/** Miejscowość, do której prowadzi droga w danym kierunku (dla wjazdu: koniec autostrady). */
function destinationOf(world: World, e: RoadEdge, dir: 1 | -1): string {
  if (e.ramp?.target) {
    const t = e.ramp.target;
    const far = t.dir === 1 ? t.highway.b : t.highway.a;
    return world.settlements.townName(far.i, far.j);
  }
  if (e.ramp && !e.ramp.exit) {
    const h = e.ramp.highway;
    const far = e.ramp.highwayDir === 1 ? h.b : h.a;
    return world.settlements.townName(far.i, far.j);
  }
  // Zjazd prowadzi do miejscowości przy węźle.
  if (e.ramp) return world.settlements.townName(e.ramp.i, e.ramp.j);
  const far = dir === 1 ? e.b : e.a;
  return Number.isFinite(far.i) ? world.settlements.townName(far.i, far.j) : '';
}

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

  /** Ostatnia znana pozycja auta (łuk ronda liczony od niej). */
  private px: number | undefined;
  private pz: number | undefined;

  update(world: World, x: number, z: number, yaw: number, y?: number): void {
    this.px = x;
    this.pz = z;
    if (!this.leg || !this.project(x, z)) this.locate(world, x, z, yaw, y);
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

    // Minęliśmy skrzyżowanie (albo miejsce, w którym zjazd odchodzi od autostrady):
    // przechodzimy na wybrany wylot.
    const next = this.next(world);
    if (next && this.remaining < next.branch + 2.5) {
      this.leg = { ...next.leg };
      this.k = indexAt(next.leg.edge, next.startS);
      this.chosen = null;
      if (!this.project(x, z)) this.locate(world, x, z, yaw, y);
      if (this.leg) this.remaining = this.leg.dir === 1 ? this.leg.edge.length - this.s : this.s;
    }
  }

  /** Odległość do miejsca decyzji: skrzyżowania albo początku najwcześniejszego zjazdu. */
  decision(world: World): number {
    const exits = this.exits(world);
    const branch = exits.reduce((m, x) => Math.max(m, x.branch), 0);
    return Math.max(0, this.remaining - branch);
  }

  /** Wyloty ze skrzyżowania przed autem (i zjazdy przed nim), od lewej do prawej. */
  exits(world: World): Exit[] {
    const leg = this.leg;
    if (!leg) return [];
    const e = leg.edge;
    // Kierunek wlotu: przy samym końcu drogi albo w miejscu, gdzie odchodzi zjazd.
    const inYawAt = (before: number) => {
      const s1 = leg.dir === 1 ? e.length - before : before;
      const s0 = s1 - leg.dir * TANGENT_SAMPLES * 5;
      const p0 = samplePoint(e, Math.max(0, Math.min(e.length, s0)));
      const p1 = samplePoint(e, Math.max(0, Math.min(e.length, s1)));
      return yawOf(p1.x - p0.x, p1.z - p0.z);
    };
    const out: Exit[] = [];
    const conts = world.roads.next(e, leg.dir);
    for (const c of conts) {
      if (c.edge.id === e.id && conts.length > 1) continue;
      // Zjazd, którego początek już minęliśmy, nie wchodzi w grę.
      if (c.branch > 0 && this.remaining < c.branch - 5) continue;
      const p0 = samplePoint(c.edge, c.startS);
      const p1 = samplePoint(c.edge, Math.max(0, Math.min(c.edge.length, c.startS + c.dir * TANGENT_SAMPLES * 5)));
      const angle = wrapAngle(yawOf(p1.x - p0.x, p1.z - p0.z) - inYawAt(c.branch));
      const left = c.dir === 1 ? c.edge.length - c.startS : c.startS;
      out.push({
        leg: { edge: c.edge, dir: c.dir },
        angle,
        arrow: arrowFor(angle),
        label: exitLabel(world, c.edge),
        destination: destinationOf(world, c.edge, c.dir),
        distance: this.remaining - c.branch + left,
        startS: c.startS,
        branch: c.branch,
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
    // Bez wyboru jedziemy dalej drogą (zjazdy i łącznice odchodzące wcześniej tylko na życzenie).
    const atEnd = exits.filter((x) => x.branch === 0);
    const pool = atEnd.length > 0 ? atEnd : exits;
    return pool.reduce((best, x) => (Math.abs(x.angle) < Math.abs(best.angle) ? x : best));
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
    // Rondo: zamiast na przełaj przez wyspę jedziemy łukiem jezdni okrężnej.
    const ahead = this.roundaboutPath(world, dist, lane);
    if (ahead) return ahead;
    let target: Leg = leg;
    let s = this.s + dist * leg.dir;
    const next = this.next(world);
    if (next && dist > this.remaining - next.branch) {
      target = next.leg;
      const over = dist - (this.remaining - next.branch);
      s = next.startS + over * next.leg.dir;
    }
    const p = pointAt(target.edge, Math.max(0, Math.min(target.edge.length, s)));
    const tx = p.tx * target.dir;
    const tz = p.tz * target.dir;
    const off = lane(target.edge);
    // Prawa strona kierunku jazdy (tx, tz) to (−tz, tx).
    return { x: p.x - tz * off, z: p.z + tx * off, tx, tz, edge: target.edge };
  }

  /**
   * Punkt trasy na rondzie: przed rondem (wjazd, łuk, wylot) albo tuż za
   * nim (dokończenie łuku od miejsca, w którym jest auto). Ruch prawostronny:
   * wyspa po lewej, czyli kąt wokół środka maleje. null, gdy rondo nie dotyczy.
   */
  private roundaboutPath(world: World, dist: number, lane: (e: RoadEdge) => number): RoutePoint | null {
    const leg = this.leg!;
    const e = leg.edge;
    const around = (node: RegionNode) => {
      if (!Number.isFinite(node.i)) return null;
      const rb = junctionShape(world.roads, node.i, node.j)?.roundabout;
      return rb ? { cx: node.x, cz: node.z, R: rb.lane } : null;
    };
    const angleOf = (edge: RoadEdge, sNear: number, cx: number, cz: number) => {
      const q = samplePoint(edge, Math.max(0, Math.min(edge.length, sNear)));
      return Math.atan2(q.z - cz, q.x - cx);
    };
    const onArc = (cx: number, cz: number, R: number, th: number): RoutePoint => ({
      x: cx + Math.cos(th) * R,
      z: cz + Math.sin(th) * R,
      tx: Math.sin(th),
      tz: -Math.cos(th),
      edge: e,
    });
    const onLeg = (target: Leg, s: number): RoutePoint => {
      const p = pointAt(target.edge, Math.max(0, Math.min(target.edge.length, s)));
      const tx = p.tx * target.dir;
      const tz = p.tz * target.dir;
      const off = lane(target.edge);
      return { x: p.x - tz * off, z: p.z + tx * off, tx, tz, edge: target.edge };
    };
    const sweep = (from: number, to: number) => {
      let d = from - to;
      while (d <= 0.05) d += Math.PI * 2;
      while (d > Math.PI * 2 + 0.05) d -= Math.PI * 2;
      return d;
    };
    // 1. Rondo przed nami.
    const end = leg.dir === 1 ? e.b : e.a;
    const rbEnd = around(end);
    const next = rbEnd ? this.next(world) : null;
    if (rbEnd && next && next.branch === 0) {
      const entry = this.remaining - rbEnd.R;
      if (dist > entry) {
        const sEnd = leg.dir === 1 ? e.length : 0;
        const thIn = angleOf(e, sEnd - leg.dir * (rbEnd.R + 4), rbEnd.cx, rbEnd.cz);
        const thOut = angleOf(next.leg.edge, next.startS + next.leg.dir * (rbEnd.R + 4), rbEnd.cx, rbEnd.cz);
        const arc = sweep(thIn, thOut) * rbEnd.R;
        const u = dist - entry;
        if (u <= arc) return onArc(rbEnd.cx, rbEnd.cz, rbEnd.R, thIn - u / rbEnd.R);
        return onLeg(next.leg, next.startS + next.leg.dir * (rbEnd.R + u - arc));
      }
      return null;
    }
    // 2. Właśnie zjeżdżamy z ronda: auto jest jeszcze na jezdni okrężnej.
    const start = leg.dir === 1 ? e.a : e.b;
    const rbStart = around(start);
    const fromStart = leg.dir === 1 ? this.s : e.length - this.s;
    if (rbStart && fromStart < rbStart.R + 3 && this.px !== undefined) {
      const thCar = Math.atan2(this.pz! - rbStart.cz, this.px - rbStart.cx);
      const sStart = leg.dir === 1 ? 0 : e.length;
      const thOut = angleOf(e, sStart + leg.dir * (rbStart.R + 4), rbStart.cx, rbStart.cz);
      let d = thCar - thOut;
      while (d < -0.3) d += Math.PI * 2;
      while (d > Math.PI * 2 - 0.3) d -= Math.PI * 2;
      const arc = Math.max(0, d) * rbStart.R;
      if (dist <= arc) return onArc(rbStart.cx, rbStart.cz, rbStart.R, thCar - dist / rbStart.R);
      return onLeg(leg, sStart + leg.dir * (rbStart.R + dist - arc));
    }
    return null;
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
  private locate(world: World, x: number, z: number, yaw: number, y?: number): void {
    const I = Math.floor(x / REGION_SIZE);
    const J = Math.floor(z / REGION_SIZE);
    let best: RoadEdge | null = null;
    let bestK = 0;
    let bestD = 40;
    for (const e of world.roads.edgesAround(I, J)) {
      if (x < e.minX - bestD || x > e.maxX + bestD || z < e.minZ - bestD || z > e.maxZ + bestD) continue;
      for (let k = 0; k < e.count; k++) {
        const dx = e.xs[k]! - x;
        const dz = e.zs[k]! - z;
        // Na wiadukcie i pod nim liczy się też różnica wysokości.
        const dy = y !== undefined && Number.isFinite(y) ? (e.ys[k]! - y) * 3 : 0;
        const d = Math.sqrt(dx * dx + dz * dz + dy * dy);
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
