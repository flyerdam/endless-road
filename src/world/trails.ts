import { BoundedCache } from '../core/cache';
import { hashN, hashString, subSeed } from '../core/hash';
import { Rng } from '../core/prng';
import { REGION_SIZE } from './constants';
import { MIN_ROAD_Y, type RegionNode } from './regions';
import { clampGrade, inTunnel, onDeck, ROAD_SPECS, sampleHermite, SAMPLE_SPACING, smooth, type RoadEdge, type RoadNetwork } from './roads';
import { pointAt, type Settlement, type SettlementLayer } from './settlements';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Trasy terenowe: gruntowe drogi leśne i górskie odchodzące od dróg regionalnych i krajowych.
 * Każda zaczyna się na poboczu drogi, prowadzi w stronę celu (wysokiego albo leśnego miejsca),
 * omija inne drogi, osady i wodę, a kończy się przy celu, na ślepym końcu albo gdy dalej nie da
 * się jechać (zbyt strome zbocze). Wszystko jest deterministyczne z seeda.
 *
 * Trasy nie należą do grafu sieci, więc cruise ich nie wybiera. Są tylko w roadsAround:
 * stąd trafiają do wysokości terenu, geometrii, kolizji i nawierzchni (gruntowa).
 */

/** Odsetek dróg regionalnych i krajowych, z których odchodzi trasa. */
const TRAIL_CHANCE = 0.6;
/** Długość trasy (m): co najmniej MIN, nie dłużej niż MAX. */
const TRAIL_MIN = 700;
const TRAIL_MAX = 2600;
/** Krok prowadzenia (m). */
const STEP = 20;
/** Największe nachylenie trasy (0,2 = 20%). */
const MAX_GRADE = 0.2;
/**
 * Odstęp od obcej drogi i od osady (m). Próbki dróg są co 10 m (co drugą), więc odstęp jest
 * zawyżony o 5 m: po zaokrągleniu wciąż ponad 35 m, a wloty ulic na tej samej drodze mijają się
 * z zapasem ponad 30 m.
 */
const ROAD_CLEARANCE = 40;
const SETTLEMENT_CLEARANCE = 60;
/**
 * Pierwsze metry trasy wyjeżdżają z pobocza drogi-gospodarza: przez ten odcinek wystarcza
 * mały odstęp od jej osi (m).
 */
const LEAVE_HOST = 120;
/**
 * Trasa nie zbliża się do własnego wcześniejszego odcinka bliżej niż SELF_CLEAR (m). Inaczej dwie
 * części tej samej drogi leżą w zasięgu tej samej jezdni i teren między nimi „skacze” między ich
 * wysokościami (zasłania to ścianka jezdni). Ostatnie odcinki (wokół bieżącego punktu) pomijamy.
 */
const SELF_CLEAR = 24;
/** Pierwsze kroki odchodzą prostopadle od gospodarza: cosinus największego odchylenia od normalnej. */
const FORCE_STEPS = 3;
const FORCE_COS = 0.75;
/** Najostrzejszy skręt między kolejnymi krokami: 45° (cosinus). Ostrzejszy daje pętlę w splajnie. */
const TURN_COS = 0.7071;
/** Gdy trasa wraca w pobliże siebie (po co najmniej LOOP_GAP metrach trasy), odrzucamy ją (m). */
const LOOP_GAP = 20;
const LOOP_CLEAR = 12;
/** Zasięg (w regionach) przy szukaniu dróg-gospodarzy dla okna. */
const HEAD_REACH = 3;
/** Margines wokół regionu, w którym trasa jeszcze „wchodzi” w okno (m). */
const WINDOW_MARGIN = 400;

/**
 * 16 kierunków jednostkowych (x, z). Stałe, bo generator nie może używać Math.sin/cos
 * (ich ostatni bit różni się między silnikami JS).
 */
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.9238795325, 0.3826834324],
  [0.7071067812, 0.7071067812],
  [0.3826834324, 0.9238795325],
  [0, 1],
  [-0.3826834324, 0.9238795325],
  [-0.7071067812, 0.7071067812],
  [-0.9238795325, 0.3826834324],
  [-1, 0],
  [-0.9238795325, -0.3826834324],
  [-0.7071067812, -0.7071067812],
  [-0.3826834324, -0.9238795325],
  [0, -1],
  [0.3826834324, -0.9238795325],
  [0.7071067812, -0.7071067812],
  [0.9238795325, -0.3826834324],
];

/** Kwadrat odległości punktu (px, pz) od odcinka AB. */
function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px;
  const ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

function orient(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

/** Czy odcinki AB i CD przecinają się właściwie (dotknięcie końcem się nie liczy). */
function segmentsCross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const o1 = orient(ax, az, bx, bz, cx, cz);
  const o2 = orient(ax, az, bx, bz, dx, dz);
  const o3 = orient(cx, cz, dx, dz, ax, az);
  const o4 = orient(cx, cz, dx, dz, bx, bz);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

export class TrailLayer {
  private readonly seed: number;
  /** Trasa odchodząca od drogi (albo null, gdy z niej nic nie odchodzi). */
  private readonly heads = new BoundedCache<string, RoadEdge | null>(2048);
  private readonly windows = new BoundedCache<string, RoadEdge[]>(64);

  constructor(
    worldSeed: number,
    private readonly terrain: Terrain,
    private readonly roads: RoadNetwork,
    private readonly settlements: SettlementLayer,
    private readonly forestAt: (x: number, z: number) => number,
  ) {
    this.seed = subSeed(worldSeed, 'trails');
  }

  /** Trasy, które mogą leżeć w regionie (I, J) (z marginesem). Kolejność stała (po id). */
  around(I: number, J: number): RoadEdge[] {
    return this.windows.getOrCreate(`${I},${J}`, () => {
      const x0 = I * REGION_SIZE - WINDOW_MARGIN;
      const x1 = (I + 1) * REGION_SIZE + WINDOW_MARGIN;
      const z0 = J * REGION_SIZE - WINDOW_MARGIN;
      const z1 = (J + 1) * REGION_SIZE + WINDOW_MARGIN;
      const out: RoadEdge[] = [];
      for (const host of this.roads.edgesAround(I, J, HEAD_REACH)) {
        const t = this.trailFrom(host);
        if (t && t.maxX >= x0 && t.minX <= x1 && t.maxZ >= z0 && t.minZ <= z1) out.push(t);
      }
      return out.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
    });
  }

  private trailFrom(host: RoadEdge): RoadEdge | null {
    if (host.kind !== 'regional' && host.kind !== 'national') return null;
    return this.heads.getOrCreate(host.id, () => this.build(host));
  }

  private build(host: RoadEdge): RoadEdge | null {
    if (host.length < TRAIL_MIN + 300) return null;
    const rng = new Rng(hashN(this.seed, hashString(host.id)));
    if (!rng.chance(TRAIL_CHANCE)) return null;
    const hostHalf = ROAD_SPECS[host.kind].halfWidth;
    const s = host.length * rng.range(0.25, 0.75);
    if (onDeck(host, s) || inTunnel(host, s)) return null;
    const side = rng.chance(0.5) ? 1 : -1;
    const p = pointAt(host, s);
    // Prawa normalna osi to (−tz, tx); trasa wjeżdża w las z pobocza.
    const off = (hostHalf + 1.5) * side;
    const sx = p.x - p.tz * off;
    const sz = p.z + p.tx * off;

    // Drogi i osady, które mogą przeszkodzić na całej długości trasy.
    const reach = TRAIL_MAX + ROAD_CLEARANCE + 60;
    const I = Math.floor(sx / REGION_SIZE);
    const J = Math.floor(sz / REGION_SIZE);
    // Sieć i ulice osad (wloty na drogi, łącznice) to osobne zbiory: trasa omija oba.
    const near = new Map<string, RoadEdge>();
    for (const e of this.roads.edgesAround(I, J, 2)) near.set(e.id, e);
    for (let j = J - 1; j <= J + 1; j++) for (let i = I - 1; i <= I + 1; i++) {
      for (const e of this.settlements.streetsAround(i, j)) near.set(e.id, e);
    }
    const roadsNear = [...near.values()].filter(
      (e) => e.maxX >= sx - reach && e.minX <= sx + reach && e.maxZ >= sz - reach && e.minZ <= sz + reach,
    );
    const towns = this.townsNear(I, J);

    const clear = (x: number, z: number, cone: boolean): boolean => {
      if (this.terrain.heightAt(x, z) < WATER_LEVEL + 3) return false;
      for (const t of towns) {
        const dx = x - t.x;
        const dz = z - t.z;
        const r = t.radius + SETTLEMENT_CLEARANCE;
        if (dx * dx + dz * dz < r * r) return false;
      }
      for (const e of roadsNear) {
        // Gospodarz w pierwszych metrach: tylko poboczem (ciasno), potem z pełnym odstępem.
        const own = e.id === host.id;
        const lim = own ? (cone ? hostHalf + 1 : hostHalf + ROAD_CLEARANCE) : ROAD_SPECS[e.kind].halfWidth + ROAD_CLEARANCE;
        if (x < e.minX - lim || x > e.maxX + lim || z < e.minZ - lim || z > e.maxZ + lim) continue;
        const l2 = lim * lim;
        // Co drugą próbkę (10 m) z zapasem ROAD_CLEARANCE to wystarcza; przy poboczu co próbkę.
        const stride = own && cone ? 1 : 2;
        for (let k = 0; k < e.count; k += stride) {
          const dx = e.xs[k]! - x;
          const dz = e.zs[k]! - z;
          if (dx * dx + dz * dz < l2) return false;
        }
      }
      return true;
    };
    if (!clear(sx, sz, true)) return null;
    // Normalna wyjazdu z pobocza (prawa strona osi, ze znakiem boku).
    const nx = -p.tz * side;
    const nz = p.tx * side;

    // Cel: najwyższy albo najbardziej leśny z kilku losowych punktów.
    let gx = sx;
    let gz = sz;
    let best = -Infinity;
    for (let c = 0; c < 6; c++) {
      const d = DIRS[rng.int(0, DIRS.length - 1)]!;
      const L = rng.range(TRAIL_MIN, TRAIL_MAX);
      const x = sx + d[0] * L;
      const z = sz + d[1] * L;
      const h = this.terrain.heightAt(x, z);
      if (h < WATER_LEVEL + 3) continue;
      const score = h + 160 * this.forestAt(x, z);
      if (score > best) {
        best = score;
        gx = x;
        gz = z;
      }
    }
    if (best === -Infinity) return null;

    // Prowadzenie: w każdym kroku najtańszy z 16 kierunków (zgodny z celem i z kierunkiem jazdy),
    // odrzucamy wodę, zbyt strome zbocza i bliskość obcych dróg i osad.
    const pts: [number, number][] = [[sx, sz]];
    // Czy punkt (qx, qz) leży blisko wcześniejszych odcinków trasy (bez kilku ostatnich).
    const selfNear = (qx: number, qz: number, upto: number): boolean => {
      for (let j = 0; j < upto; j++) {
        const a = pts[j]!;
        const b = pts[j + 1]!;
        if (segDist2(qx, qz, a[0], a[1], b[0], b[1]) < SELF_CLEAR * SELF_CLEAR) return true;
      }
      return false;
    };
    let x = sx;
    let z = sz;
    let y = this.terrain.heightAt(x, z);
    let hx = 0;
    let hz = 0;
    let len = 0;
    const maxSteps = Math.ceil(TRAIL_MAX / STEP);
    for (let step = 0; step < maxSteps; step++) {
      const dgx = gx - x;
      const dgz = gz - z;
      const dg = Math.sqrt(dgx * dgx + dgz * dgz);
      if (dg < 80) break;
      const ux = dgx / dg;
      const uz = dgz / dg;
      const cone = len < LEAVE_HOST;
      const forced = step < FORCE_STEPS;
      let bestK = -1;
      let bestCost = Infinity;
      let bestY = y;
      for (let k = 0; k < DIRS.length; k++) {
        const dx = DIRS[k]![0];
        const dz = DIRS[k]![1];
        if (forced && dx * nx + dz * nz < FORCE_COS) continue;
        if (len > 0 && dx * hx + dz * hz < TURN_COS) continue;
        const qx = x + dx * STEP;
        const qz = z + dz * STEP;
        const qy = this.terrain.heightAt(qx, qz);
        const grade = Math.abs(qy - y) / STEP;
        if (grade > MAX_GRADE) continue;
        if (!clear(qx, qz, cone)) continue;
        if (selfNear(qx, qz, pts.length - 4)) continue;
        const cost = 1.5 * (1 - (dx * ux + dz * uz)) + 0.6 * (1 - (dx * hx + dz * hz)) + 4 * grade + 0.3 * rng.float();
        if (cost < bestCost) {
          bestCost = cost;
          bestK = k;
          bestY = qy;
        }
      }
      if (bestK < 0) break;
      const dx = DIRS[bestK]![0];
      const dz = DIRS[bestK]![1];
      x += dx * STEP;
      z += dz * STEP;
      y = bestY;
      hx = dx;
      hz = dz;
      pts.push([x, z]);
      len += STEP;
      if (len >= TRAIL_MAX) break;
    }
    if (len < TRAIL_MIN) return null;

    // Profil: wygładzony teren, płaski wlot na wysokości drogi gospodarza, ograniczenie nachylenia.
    const hermite = sampleHermite(pts, null, null);
    const xs = hermite.xs;
    const zs = hermite.zs;
    const n = xs.length;
    const ss = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      const ddx = xs[k]! - xs[k - 1]!;
      const ddz = zs[k]! - zs[k - 1]!;
      ss[k] = ss[k - 1]! + Math.sqrt(ddx * ddx + ddz * ddz);
    }
    const raw = new Float64Array(n);
    for (let k = 0; k < n; k++) raw[k] = this.terrain.heightAt(xs[k]!, zs[k]!);
    let ys = smooth(raw, Math.max(1, Math.round(40 / SAMPLE_SPACING)));
    const flat = hostHalf + 8;
    const pinStart = () => {
      for (let k = 0; k < n && ss[k]! <= flat; k++) ys[k] = p.y;
    };
    const forward = () => {
      for (let k = 1; k < n; k++) {
        const d = (ss[k]! - ss[k - 1]!) * MAX_GRADE;
        ys[k] = Math.max(ys[k - 1]! - d, Math.min(ys[k - 1]! + d, ys[k]!));
      }
    };
    pinStart();
    forward();
    ys = smooth(ys, 2);
    pinStart();
    clampGrade(ys, ss, MAX_GRADE);
    pinStart();
    forward();
    for (let k = 0; k < n; k++) if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      minX = Math.min(minX, xs[k]!);
      maxX = Math.max(maxX, xs[k]!);
      minZ = Math.min(minZ, zs[k]!);
      maxZ = Math.max(maxZ, zs[k]!);
    }
    // Trasa nie może zapętlić się na sobie: dwie części w zasięgu tej samej jezdni mieszałyby teren.
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < i && ss[i]! - ss[j]! > LOOP_GAP; j++) {
        const ddx = xs[i]! - xs[j]!;
        const ddz = zs[i]! - zs[j]!;
        if (ddx * ddx + ddz * ddz < LOOP_CLEAR * LOOP_CLEAR) return null;
      }
    }
    // Trasa nie może przeciąć osi drogi-gospodarza (także między próbkami): byłoby to skrzyżowanie bez węzła.
    for (let m = 0; m + 1 < host.count; m++) {
      const ax = host.xs[m]!;
      const az = host.zs[m]!;
      const bx = host.xs[m + 1]!;
      const bz = host.zs[m + 1]!;
      if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX || Math.max(az, bz) < minZ || Math.min(az, bz) > maxZ) continue;
      for (let k = 0; k + 1 < n; k++) {
        if (segmentsCross(xs[k]!, zs[k]!, xs[k + 1]!, zs[k + 1]!, ax, az, bx, bz)) return null;
      }
    }

    const a: RegionNode = { i: NaN, j: NaN, x: xs[0]!, z: zs[0]!, y: ys[0]! };
    const b: RegionNode = { i: NaN, j: NaN, x: xs[n - 1]!, z: zs[n - 1]!, y: ys[n - 1]! };
    return {
      id: `trail:${host.id}`,
      kind: 'local',
      surface: 'dirt',
      a,
      b,
      routes: [],
      deckA: 0,
      deckB: Infinity,
      trimA: hostHalf,
      trimB: len,
      capA: { edge: host, half: hostHalf },
      xs,
      zs,
      ys,
      ss,
      count: n,
      length: ss[n - 1]!,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }

  /** Osady w pobliżu regionu (I, J) i jego sąsiadów (bez powtórek). */
  private townsNear(I: number, J: number): Settlement[] {
    const seen = new Map<string, Settlement>();
    for (let j = J - 1; j <= J + 1; j++) {
      for (let i = I - 1; i <= I + 1; i++) {
        for (const st of this.settlements.around(i, j)) seen.set(st.id, st);
      }
    }
    return [...seen.values()];
  }
}
