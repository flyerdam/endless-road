import { hash3, toUnitFloat } from '../core/hash';
import { Rng } from '../core/prng';
import type { MeshBuilder } from './meshBuilder';
import { ROAD_SPECS } from './roads';
import { pointAt, type Frontage, type Settlement } from './settlements';
import { WATER_LEVEL } from './terrain';
import type { Rgb } from './terrainColors';
import type { World } from './world';

/**
 * Budynki: rozstawienie wzdłuż dróg osady (czysta funkcja świata) i ich
 * geometria low-poly. Okna są oznaczone jako „świecące”, żeby nocą (M8)
 * zapalić je bez prawdziwych świateł.
 */

export type BuildingType = 'house' | 'tenement' | 'shop' | 'block' | 'church' | 'hall' | 'barn' | 'silo' | 'chimney';

export interface Building {
  type: BuildingType;
  /** Środek podstawy i kierunek „wzdłuż frontu” (jednostkowy); „w głąb” to (−uz, ux)·side. */
  x: number;
  z: number;
  ux: number;
  uz: number;
  /** Kierunek od drogi w głąb działki (jednostkowy). */
  vx: number;
  vz: number;
  /** Wymiary: wzdłuż frontu, w głąb, wysokość ścian. */
  w: number;
  d: number;
  walls: number;
  roof: number;
  storeys: number;
  /** Dół fundamentu (pod najniższym narożnikiem) i poziom parteru. */
  base: number;
  floor: number;
  wall: Rgb;
  roofColor: Rgb;
}

const HOUSE_WALLS: Rgb[] = [
  [236, 228, 208],
  [245, 240, 230],
  [232, 214, 170],
  [226, 200, 190],
  [205, 210, 205],
  [222, 196, 156],
  [196, 206, 214],
];
const ROOFS: Rgb[] = [
  [150, 62, 46],
  [122, 72, 52],
  [82, 82, 88],
  [172, 92, 62],
  [102, 56, 46],
  [62, 66, 72],
];
/** Kamienice: pastelowe elewacje śródmieścia. */
const TENEMENT_WALLS: Rgb[] = [
  [232, 206, 160],
  [214, 186, 168],
  [196, 208, 190],
  [236, 222, 196],
  [210, 196, 214],
  [224, 176, 140],
  [200, 214, 222],
];
const BLOCK_WALLS: Rgb[] = [
  [226, 226, 220],
  [212, 216, 226],
  [232, 222, 202],
];
const HALL_WALLS: Rgb[] = [
  [190, 195, 200],
  [172, 176, 182],
  [206, 200, 190],
];
const BARN_WALLS: Rgb[] = [
  [140, 92, 62],
  [122, 82, 56],
  [158, 120, 82],
];
const WINDOW: Rgb = [58, 72, 88];
const DOOR: Rgb = [96, 68, 48];
const STOREY = 2.9;

interface Ctx {
  world: World;
  rng: Rng;
  placed: Building[];
  /** Indeks przestrzenny postawionych budynków (komórki GRID m). */
  grid: Map<string, Building[]>;
  /** Rynek osady (bez zwykłej zabudowy). */
  square: [number, number][] | null;
}

const GRID = 32;

/** Strefa zabudowy w miejscu (x, z) osady. */
type Zone = 'core' | 'mid' | 'outer' | 'industry' | 'rural';

function zoneOf(s: Settlement, x: number, z: number): Zone {
  if (s.tier === null || s.tier === 'village') return 'rural';
  const dx = x - s.x;
  const dz = z - s.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  const d = dist / s.radius;
  if (d > 0.45 && dist > 0) {
    for (const [ix, iz] of s.industry) if ((dx * ix + dz * iz) / dist > 0.8) return 'industry';
  }
  const core = s.tier === 'metro' ? 0.25 : s.tier === 'city' ? 0.22 : 0.18;
  const mid = s.tier === 'metro' ? 0.6 : s.tier === 'city' ? 0.5 : 0.35;
  return d < core ? 'core' : d < mid ? 'mid' : 'outer';
}

/** Ile kościołów może mieć osada. */
function churchLimit(s: Settlement): number {
  return s.tier === 'metro' ? 3 : s.tier === 'city' ? 2 : 1;
}

/** Budynki osady: wzdłuż jej dróg, a dla zakładów i gospodarstw na działce. */
export function settlementBuildings(world: World, s: Settlement): Building[] {
  const ctx: Ctx = { world, rng: new Rng(s.seed ^ 0x6b1d), placed: [], grid: new Map(), square: s.square };
  if (s.kind === 'factory' && s.lot) placeFactory(ctx, s.lot);
  else if (s.kind === 'farm' && s.lot) placeFarm(ctx, s.lot);
  else {
    if (s.square) placeSquare(ctx, s.square);
    let churches = churchLimit(s);
    for (const f of s.frontages) {
      for (const side of [1, -1]) churches = placeAlong(ctx, s, f, side, churches);
    }
  }
  return ctx.placed;
}

/** Ratusz pośrodku rynku. */
function placeSquare(ctx: Ctx, sq: [number, number][]): void {
  let cx = 0;
  let cz = 0;
  for (const [x, z] of sq) {
    cx += x / sq.length;
    cz += z / sq.length;
  }
  const ex = sq[1]![0] - sq[0]![0];
  const ez = sq[1]![1] - sq[0]![1];
  const len = Math.sqrt(ex * ex + ez * ez) || 1;
  const ux = ex / len;
  const uz = ez / len;
  const b = makeBuilding('shop', ctx.rng);
  b.w = 18;
  b.d = 12;
  b.storeys = 2;
  b.walls = b.storeys * STOREY + 0.3;
  b.wall = [232, 214, 178];
  const saved = ctx.square;
  ctx.square = null;
  tryPlace(ctx, b, cx, cz, ux, uz, -uz, ux);
  ctx.square = saved;
}

function insideQuad(q: [number, number][], x: number, z: number): boolean {
  let sign = 0;
  for (let k = 0; k < q.length; k++) {
    const [ax, az] = q[k]!;
    const [bx, bz] = q[(k + 1) % q.length]!;
    const c = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (c === 0) continue;
    if (sign === 0) sign = c > 0 ? 1 : -1;
    else if ((c > 0 ? 1 : -1) !== sign) return false;
  }
  return true;
}

/** Typ, odstęp od drogi i przerwa za budynkiem dla strefy (null = luka w zabudowie). */
function pick(zone: Zone, s: Settlement, rng: Rng, churchOk: boolean): { type: BuildingType; setback: number; gap: number } | null {
  const roll = rng.float();
  const big = s.tier === 'metro' || s.tier === 'city';
  switch (zone) {
    case 'core':
      if (churchOk && roll < 0.05) return { type: 'church', setback: rng.range(6, 12), gap: rng.range(6, 14) };
      // Kamienice i sklepy stoją w pierzei, za chodnikiem (ok. 3 m).
      if (roll < 0.62) return { type: 'tenement', setback: rng.range(3, 3.8), gap: rng.range(0, 1.5) };
      if (roll < 0.92) return { type: 'shop', setback: rng.range(3, 4.5), gap: rng.range(0.5, 3) };
      return big ? { type: 'block', setback: rng.range(6, 10), gap: rng.range(4, 10) } : { type: 'tenement', setback: 3.5, gap: 1 };
    case 'mid':
      if (churchOk && roll < 0.03) return { type: 'church', setback: rng.range(8, 14), gap: rng.range(8, 16) };
      if (big ? roll < 0.5 : roll < 0.15) return { type: 'block', setback: rng.range(8, 12), gap: rng.range(5, 12) };
      if (roll < 0.62) return { type: 'shop', setback: rng.range(3.5, 6), gap: rng.range(1.5, 4) };
      if (roll < 0.7) return { type: 'tenement', setback: rng.range(3, 5), gap: rng.range(0.5, 3) };
      return roll < 0.96 ? { type: 'house', setback: rng.range(4, 8), gap: rng.range(3, 8) } : null;
    case 'outer':
      if (roll < 0.12) return null;
      if (roll < 0.16) return { type: 'shop', setback: rng.range(3.5, 6), gap: rng.range(4, 10) };
      return { type: 'house', setback: rng.range(4, 9), gap: rng.range(3, 10) };
    case 'industry':
      if (roll < 0.6) return { type: 'hall', setback: rng.range(10, 18), gap: rng.range(10, 24) };
      if (roll < 0.68) return { type: 'chimney', setback: rng.range(14, 24), gap: rng.range(6, 14) };
      if (roll < 0.76) return { type: 'silo', setback: rng.range(10, 18), gap: rng.range(4, 10) };
      return null;
    case 'rural':
      if (churchOk && roll < 0.12) return { type: 'church', setback: rng.range(5, 10), gap: rng.range(4, 10) };
      if (roll < 0.3) return null;
      return { type: 'house', setback: rng.range(4, 9), gap: rng.range(3, 10) };
  }
}

function placeAlong(ctx: Ctx, s: Settlement, f: Frontage, side: number, churches: number): number {
  const { rng } = ctx;
  const hw = ROAD_SPECS[f.edge.kind].halfWidth;
  let sv = f.s0 + rng.range(0, 8);
  while (sv < f.s1) {
    const p = pointAt(f.edge, sv);
    const zone = zoneOf(s, p.x, p.z);
    const choice = pick(zone, s, rng, churches > 0);
    if (!choice) {
      sv += rng.range(8, 22);
      continue;
    }
    const { type, setback, gap } = choice;
    const b = makeBuilding(type, rng);
    if (type === 'tenement' && s.tier === 'metro') {
      b.storeys += 1;
      b.walls = b.storeys * STOREY + 0.3;
    }
    const q = pointAt(f.edge, Math.min(f.s1, sv + b.w / 2));
    // Prawa normalna osi to (−tz, tx).
    const vx = -q.tz * side;
    const vz = q.tx * side;
    const off = hw + setback + b.d / 2;
    if (tryPlace(ctx, b, q.x + vx * off, q.z + vz * off, q.tx, q.tz, vx, vz)) {
      if (type === 'church') churches--;
      // We wsi za domem często stoi stodoła.
      if (type === 'house' && zone === 'rural' && rng.chance(0.3)) {
        const barn = makeBuilding('barn', rng);
        const off2 = off + b.d / 2 + 6 + barn.d / 2;
        tryPlace(ctx, barn, q.x + vx * off2, q.z + vz * off2, q.tx, q.tz, vx, vz);
      }
    }
    sv += b.w + gap;
  }
  return churches;
}

function makeBuilding(type: BuildingType, rng: Rng): Building {
  const b: Building = {
    type,
    x: 0,
    z: 0,
    ux: 1,
    uz: 0,
    vx: 0,
    vz: 1,
    w: 10,
    d: 8,
    walls: 3,
    roof: 3,
    storeys: 1,
    base: 0,
    floor: 0,
    wall: rng.pick(HOUSE_WALLS),
    roofColor: rng.pick(ROOFS),
  };
  switch (type) {
    case 'house':
      b.w = rng.range(8, 12);
      b.d = rng.range(7, 10);
      b.storeys = rng.chance(0.4) ? 2 : 1;
      b.roof = rng.range(2.5, 3.6);
      break;
    case 'tenement':
      b.w = rng.range(11, 17);
      b.d = rng.range(11, 14);
      b.storeys = rng.int(3, 4);
      b.roof = rng.range(2.4, 3.4);
      b.wall = rng.pick(TENEMENT_WALLS);
      break;
    case 'shop':
      b.w = rng.range(10, 16);
      b.d = rng.range(9, 12);
      b.storeys = rng.int(2, 3);
      b.roof = 0;
      break;
    case 'block':
      b.w = rng.range(24, 40);
      b.d = rng.range(11, 13);
      b.storeys = rng.int(4, 5);
      b.roof = 0;
      b.wall = rng.pick(BLOCK_WALLS);
      break;
    case 'church':
      b.w = rng.range(10, 13);
      b.d = rng.range(20, 26);
      b.storeys = 3;
      b.roof = rng.range(5, 7);
      b.wall = rng.chance(0.5) ? [236, 230, 214] : [196, 120, 92];
      b.roofColor = rng.chance(0.5) ? [62, 66, 72] : [150, 62, 46];
      break;
    case 'barn':
      b.w = rng.range(12, 18);
      b.d = rng.range(9, 12);
      b.storeys = 2;
      b.roof = rng.range(3.5, 5);
      b.wall = rng.pick(BARN_WALLS);
      b.roofColor = rng.chance(0.5) ? [92, 88, 84] : [112, 62, 48];
      break;
    case 'hall':
      b.w = rng.range(36, 60);
      b.d = rng.range(22, 34);
      b.storeys = 3;
      b.roof = rng.range(2, 3);
      b.wall = rng.pick(HALL_WALLS);
      b.roofColor = rng.chance(0.5) ? [118, 124, 130] : [90, 100, 112];
      break;
    case 'silo':
      b.w = b.d = rng.range(5, 7);
      b.storeys = 4;
      b.roof = 2;
      b.wall = [200, 204, 206];
      b.roofColor = [140, 146, 150];
      break;
    case 'chimney':
      b.w = b.d = 3;
      b.storeys = Math.round(rng.range(9, 14));
      b.roof = 0;
      b.wall = [176, 70, 56];
      b.roofColor = [236, 234, 228];
      break;
  }
  b.walls = b.storeys * STOREY + 0.3;
  return b;
}

/** Stawia budynek, jeśli nie wchodzi na drogę, do wody ani na inny budynek. */
function tryPlace(ctx: Ctx, b: Building, x: number, z: number, ux: number, uz: number, vx: number, vz: number): boolean {
  const { world, placed } = ctx;
  const hw = b.w / 2 + 1;
  const hd = b.d / 2 + 1;
  let lo = Infinity;
  let hi = -Infinity;
  // Środek i obwód co ok. 5 m: długi budynek nie może przykryć ulicy między narożnikami.
  const nw = Math.max(1, Math.ceil((2 * hw) / 5));
  const nd = Math.max(1, Math.ceil((2 * hd) / 5));
  const pts: [number, number][] = [[0, 0]];
  for (let q = 0; q <= nw; q++) {
    const a = -hw + (2 * hw * q) / nw;
    pts.push([a, -hd], [a, hd]);
  }
  for (let q = 1; q < nd; q++) {
    const c = -hd + (2 * hd * q) / nd;
    pts.push([-hw, c], [hw, c]);
  }
  for (const [a, c] of pts) {
    const px = x + ux * a + vx * c;
    const pz = z + uz * a + vz * c;
    const hit = world.roadAt(px, pz);
    if (hit && hit.inside > -1.5) return false;
    // W strefie autostrady i jej zjazdów (nasypy, węzły) nie stawiamy domów.
    if (hit && (hit.kind === 'highway' || hit.kind === 'ramp')) return false;
    const h = world.heightAt(px, pz);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  if (lo < WATER_LEVEL + 0.6 || hi - lo > 4) return false;
  if (ctx.square && insideQuad(ctx.square, x, z)) return false;
  const r = 0.5 * Math.sqrt(b.w * b.w + b.d * b.d);
  // Sąsiedzi z indeksu: największy budynek (hala) ma pół przekątnej ok. 35 m.
  const reach = Math.ceil((r + 35) / GRID);
  const gx = Math.floor(x / GRID);
  const gz = Math.floor(z / GRID);
  for (let cz = gz - reach; cz <= gz + reach; cz++) {
    for (let cx = gx - reach; cx <= gx + reach; cx++) {
      for (const q of ctx.grid.get(`${cx},${cz}`) ?? []) {
        const rq = 0.5 * Math.sqrt(q.w * q.w + q.d * q.d);
        const dx = q.x - x;
        const dz = q.z - z;
        if (dx * dx + dz * dz < (r + rq) * (r + rq) * 0.8) return false;
      }
    }
  }
  Object.assign(b, { x, z, ux, uz, vx, vz, base: lo - 3, floor: hi + 0.15 });
  placed.push(b);
  const key = `${gx},${gz}`;
  const cell = ctx.grid.get(key);
  if (cell) cell.push(b);
  else ctx.grid.set(key, [b]);
  return true;
}

function placeFactory(ctx: Ctx, lot: NonNullable<Settlement['lot']>) {
  const { rng } = ctx;
  // u: w głąb działki (od drogi dojazdowej), v: w poprzek.
  const vx = lot.ux;
  const vz = lot.uz;
  const ux = -vz;
  const uz = vx;
  const main = makeBuilding('hall', rng);
  tryPlace(ctx, main, lot.x, lot.z, ux, uz, vx, vz);
  const side = rng.chance(0.5) ? 1 : -1;
  if (rng.chance(0.7)) {
    const second = makeBuilding('hall', rng);
    second.w *= 0.6;
    second.walls *= 0.8;
    const off = main.w / 2 + 8 + second.w / 2;
    tryPlace(ctx, second, lot.x + ux * off * side, lot.z + uz * off * side, ux, uz, vx, vz);
  }
  const chimney = makeBuilding(rng.chance(0.6) ? 'chimney' : 'silo', rng);
  const off = -(main.w / 2 + 6) * side;
  tryPlace(ctx, chimney, lot.x + ux * off + vx * (main.d / 4), lot.z + uz * off + vz * (main.d / 4), ux, uz, vx, vz);
}

function placeFarm(ctx: Ctx, lot: NonNullable<Settlement['lot']>) {
  const { rng } = ctx;
  // lot.u wskazuje od drogi; front domu jest wzdłuż drogi.
  const vx = lot.ux;
  const vz = lot.uz;
  const ux = -vz;
  const uz = vx;
  const house = makeBuilding('house', rng);
  tryPlace(ctx, house, lot.x - vx * 6, lot.z - vz * 6, ux, uz, vx, vz);
  const barn = makeBuilding('barn', rng);
  const side = rng.chance(0.5) ? 1 : -1;
  const bx = lot.x + vx * 10 + ux * side * 6;
  const bz = lot.z + vz * 10 + uz * side * 6;
  tryPlace(ctx, barn, bx, bz, ux, uz, vx, vz);
  if (rng.chance(0.6)) {
    const silo = makeBuilding('silo', rng);
    const o = barn.w / 2 + 6;
    tryPlace(ctx, silo, bx + ux * side * o, bz + uz * side * o, ux, uz, vx, vz);
  }
}

// --- Geometria ---

/** Okrąg jednostkowy (8 boków) do silosów i kominów; to tylko geometria wizualna. */
const RING: [number, number][] = Array.from({ length: 8 }, (_, k) => {
  const a = (k / 8) * Math.PI * 2;
  // eslint-disable-next-line no-restricted-properties
  return [Math.cos(a), Math.sin(a)];
});

/** Rysuje budynek; (ox, oz) to narożnik chunku. detail = okna i drzwi. */
export function emitBuilding(mb: MeshBuilder, b: Building, ox: number, oz: number, detail: boolean): void {
  // Punkt w układzie budynku: a wzdłuż frontu, c w głąb (c < 0 bliżej drogi).
  const P = (a: number, c: number, y: number): [number, number, number] => [
    b.x + b.ux * a + b.vx * c - ox,
    y,
    b.z + b.uz * a + b.vz * c - oz,
  ];
  const box = (a0: number, a1: number, c0: number, c1: number, y0: number, y1: number, top = true) => {
    mb.quad([P(a0, c0, y0), P(a1, c0, y0), P(a1, c0, y1), P(a0, c0, y1)]);
    mb.quad([P(a1, c0, y0), P(a1, c1, y0), P(a1, c1, y1), P(a1, c0, y1)]);
    mb.quad([P(a1, c1, y0), P(a0, c1, y0), P(a0, c1, y1), P(a1, c1, y1)]);
    mb.quad([P(a0, c1, y0), P(a0, c0, y0), P(a0, c0, y1), P(a0, c1, y1)]);
    if (top) mb.quad([P(a0, c0, y1), P(a1, c0, y1), P(a1, c1, y1), P(a0, c1, y1)]);
  };
  /** Dach dwuspadowy; kalenica wzdłuż osi a (along = true) albo c. */
  const gable = (a0: number, a1: number, c0: number, c1: number, y: number, h: number, along: boolean, wall: Rgb) => {
    const o = 0.5;
    mb.color(b.roofColor);
    if (along) {
      const cm = (c0 + c1) / 2;
      mb.quad([P(a0 - o, c0 - o, y - 0.2), P(a1 + o, c0 - o, y - 0.2), P(a1 + o, cm, y + h), P(a0 - o, cm, y + h)]);
      mb.quad([P(a0 - o, c1 + o, y - 0.2), P(a1 + o, c1 + o, y - 0.2), P(a1 + o, cm, y + h), P(a0 - o, cm, y + h)]);
      mb.color(wall);
      mb.triangle(...P(a0, c0, y), ...P(a0, c1, y), ...P(a0, cm, y + h));
      mb.triangle(...P(a1, c0, y), ...P(a1, c1, y), ...P(a1, cm, y + h));
    } else {
      const am = (a0 + a1) / 2;
      mb.quad([P(a0 - o, c0 - o, y - 0.2), P(a0 - o, c1 + o, y - 0.2), P(am, c1 + o, y + h), P(am, c0 - o, y + h)]);
      mb.quad([P(a1 + o, c0 - o, y - 0.2), P(a1 + o, c1 + o, y - 0.2), P(am, c1 + o, y + h), P(am, c0 - o, y + h)]);
      mb.color(wall);
      mb.triangle(...P(a0, c0, y), ...P(a1, c0, y), ...P(am, c0, y + h));
      mb.triangle(...P(a0, c1, y), ...P(a1, c1, y), ...P(am, c1, y + h));
    }
  };
  // Nocą świeci tylko część okien; wybór zależy od położenia budynku.
  const bx = Math.floor(b.x * 4);
  const bz = Math.floor(b.z * 4);
  /** Rzędy okien na ścianach frontowej i tylnej. */
  const windows = (a0: number, a1: number, c0: number, c1: number, y0: number, storeys: number, spacing: number, skipDoor: boolean) => {
    mb.color(WINDOW);
    const count = Math.max(1, Math.floor((a1 - a0) / spacing));
    const step = (a1 - a0) / count;
    for (let st = 0; st < storeys; st++) {
      const wy = y0 + st * STOREY + 0.9;
      for (let k = 0; k < count; k++) {
        const am = a0 + step * (k + 0.5);
        if (skipDoor && st === 0 && k === Math.floor(count / 2)) continue;
        for (const [c, e] of [
          [c0, -0.06],
          [c1, 0.06],
        ] as const) {
          mb.glow(toUnitFloat(hash3(bx, bz, st * 128 + k * 2 + (e > 0 ? 1 : 0), 0x7a11)) < 0.55);
          mb.quad([P(am - 0.6, c + e, wy), P(am + 0.6, c + e, wy), P(am + 0.6, c + e, wy + 1.3), P(am - 0.6, c + e, wy + 1.3)]);
        }
      }
    }
    mb.glow(false);
  };
  const cylinder = (r0: number, r1: number, y0: number, y1: number) => {
    for (let k = 0; k < 8; k++) {
      const p = RING[k]!;
      const q = RING[(k + 1) % 8]!;
      mb.quad([P(p[0] * r0, p[1] * r0, y0), P(q[0] * r0, q[1] * r0, y0), P(q[0] * r1, q[1] * r1, y1), P(p[0] * r1, p[1] * r1, y1)]);
    }
  };

  const hw = b.w / 2;
  const hd = b.d / 2;
  const top = b.floor + b.walls;
  mb.glow(false);

  switch (b.type) {
    case 'house':
    case 'tenement':
    case 'barn':
    case 'hall': {
      mb.color(b.wall);
      box(-hw, hw, -hd, hd, b.base, top, false);
      gable(-hw, hw, -hd, hd, top, b.roof, true, b.wall);
      if (detail) {
        const homely = b.type === 'house' || b.type === 'tenement';
        if (homely) windows(-hw, hw, -hd, hd, b.floor, b.storeys, b.type === 'tenement' ? 2.6 : 3, true);
        mb.color(DOOR);
        const dw = homely ? 0.55 : b.type === 'barn' ? 2 : 3;
        const dh = homely ? 2.1 : 3.6;
        mb.quad([P(-dw, -hd - 0.06, b.floor), P(dw, -hd - 0.06, b.floor), P(dw, -hd - 0.06, b.floor + dh), P(-dw, -hd - 0.06, b.floor + dh)]);
        if (b.type === 'hall') {
          mb.color(WINDOW).glow(true);
          for (let a = -hw + 4; a < hw - 4; a += 6) {
            mb.quad([P(a, -hd - 0.06, top - 2.2), P(a + 3, -hd - 0.06, top - 2.2), P(a + 3, -hd - 0.06, top - 1), P(a, -hd - 0.06, top - 1)]);
          }
          mb.glow(false);
        }
      }
      break;
    }
    case 'shop':
    case 'block': {
      mb.color(b.wall);
      box(-hw, hw, -hd, hd, b.base, top);
      mb.color(b.wall, 0.82);
      box(-hw - 0.2, hw + 0.2, -hd - 0.2, hd + 0.2, top, top + 0.5);
      if (detail) windows(-hw + 1, hw - 1, -hd, hd, b.floor, b.storeys, b.type === 'block' ? 3.2 : 3, b.type === 'shop');
      if (b.type === 'shop' && detail) {
        // Witryna na parterze od strony drogi.
        mb.color([140, 170, 180]).glow(true);
        mb.quad([P(-hw + 1, -hd - 0.07, b.floor + 0.4), P(hw - 1, -hd - 0.07, b.floor + 0.4), P(hw - 1, -hd - 0.07, b.floor + 2.4), P(-hw + 1, -hd - 0.07, b.floor + 2.4)]);
        mb.glow(false);
      }
      break;
    }
    case 'church': {
      mb.color(b.wall);
      // Nawa: kalenica w głąb działki.
      box(-hw, hw, -hd + 4, hd, b.base, top, false);
      gable(-hw, hw, -hd + 4, hd, top, b.roof, false, b.wall);
      // Wieża od strony drogi.
      const t = 2.4;
      const tower = top + b.roof + 6;
      mb.color(b.wall);
      box(-t, t, -hd, -hd + 4.8, b.base, tower);
      mb.color(b.roofColor);
      const sp = tower + 7;
      for (const [p, q] of [
        [P(-t, -hd, tower), P(t, -hd, tower)],
        [P(t, -hd, tower), P(t, -hd + 4.8, tower)],
        [P(t, -hd + 4.8, tower), P(-t, -hd + 4.8, tower)],
        [P(-t, -hd + 4.8, tower), P(-t, -hd, tower)],
      ] as const) {
        mb.triangle(...p, ...q, ...P(0, -hd + 2.4, sp));
      }
      if (detail) {
        mb.color(WINDOW).glow(true);
        for (let c = -hd + 7; c < hd - 2; c += 4) {
          for (const a of [-hw - 0.06, hw + 0.06]) {
            mb.quad([P(a, c, b.floor + 2), P(a, c + 1.2, b.floor + 2), P(a, c + 1.2, b.floor + 5.5), P(a, c, b.floor + 5.5)]);
          }
        }
        mb.glow(false);
      }
      break;
    }
    case 'silo': {
      mb.color(b.wall);
      cylinder(hw, hw, b.base, top);
      mb.color(b.roofColor);
      for (let k = 0; k < 8; k++) {
        const p = RING[k]!;
        const q = RING[(k + 1) % 8]!;
        mb.triangle(...P(p[0] * hw, p[1] * hw, top), ...P(q[0] * hw, q[1] * hw, top), ...P(0, 0, top + b.roof));
      }
      break;
    }
    case 'chimney': {
      // Komin w biało-czerwone pasy, zwężający się ku górze.
      const bands = 6;
      for (let k = 0; k < bands; k++) {
        const y0 = k === 0 ? b.base : b.floor + (b.walls * k) / bands;
        const y1 = b.floor + (b.walls * (k + 1)) / bands;
        const r0 = 1.8 - (0.8 * k) / bands;
        const r1 = 1.8 - (0.8 * (k + 1)) / bands;
        mb.color(k % 2 === 0 ? b.wall : b.roofColor);
        cylinder(r0, r1, y0, y1);
      }
      break;
    }
  }
}

/** Latarnia przy drodze w osadzie: podstawa i kierunek do jezdni. */
export interface Lamp {
  x: number;
  z: number;
  y: number;
  /** Jednostkowy kierunek od latarni do osi drogi. */
  tx: number;
  tz: number;
}

/** Latarnie co ~32 m wzdłuż dróg miasteczek i wsi, na przemian po obu stronach. */
/** Latarnie liczone raz na osadę (chunki miasta pytają o nie wielokrotnie). */
const lampCache = new WeakMap<Settlement, Lamp[]>();

export function settlementLamps(world: World, s: Settlement): Lamp[] {
  let lamps = lampCache.get(s);
  if (!lamps) {
    lamps = computeLamps(world, s);
    lampCache.set(s, lamps);
  }
  return lamps;
}

function computeLamps(world: World, s: Settlement): Lamp[] {
  if (s.kind !== 'town' && s.kind !== 'village') return [];
  const out: Lamp[] = [];
  const buildings = world.buildingsOf(s);
  for (const f of s.frontages) {
    const hw = ROAD_SPECS[f.edge.kind].halfWidth;
    let side = 1;
    for (let sv = f.s0 + 10; sv < f.s1; sv += 32) {
      side = -side;
      const p = pointAt(f.edge, sv);
      // Prawa normalna osi to (−tz, tx).
      const nx = -p.tz * side;
      const nz = p.tx * side;
      const x = p.x + nx * (hw + 1.2);
      const z = p.z + nz * (hw + 1.2);
      const hit = world.roadAt(x, z);
      if (hit && hit.inside > -0.4) continue;
      if (buildings.some((b) => (b.x - x) * (b.x - x) + (b.z - z) * (b.z - z) < (b.w * b.w + b.d * b.d) * 0.3)) continue;
      out.push({ x, z, y: world.heightAt(x, z), tx: -nx, tz: -nz });
    }
  }
  return out;
}

const POLE: Rgb = [92, 96, 100];
const LAMP: Rgb = [250, 236, 200];

export function emitLamp(mb: MeshBuilder, l: Lamp, ox: number, oz: number): void {
  const x = l.x - ox;
  const z = l.z - oz;
  const r = 0.07;
  const top = l.y + 6.5;
  mb.color(POLE).glow(false);
  // Słup (dwie skrzyżowane ścianki wystarczą z daleka i z bliska) i wysięgnik nad jezdnię.
  mb.quad([
    [x - r, l.y - 1, z],
    [x + r, l.y - 1, z],
    [x + r, top, z],
    [x - r, top, z],
  ]);
  mb.quad([
    [x, l.y - 1, z - r],
    [x, l.y - 1, z + r],
    [x, top, z + r],
    [x, top, z - r],
  ]);
  const ax = x + l.tx * 1.6;
  const az = z + l.tz * 1.6;
  mb.quad([
    [x, top - 0.08, z],
    [ax, top - 0.08, az],
    [ax, top + 0.04, az],
    [x, top + 0.04, z],
  ]);
  mb.color(LAMP).glow(true);
  const px = -l.tz * 0.18;
  const pz = l.tx * 0.18;
  mb.quad([
    [x + l.tx * 1.2 - px, top - 0.12, z + l.tz * 1.2 - pz],
    [ax + l.tx * 0.3 - px, top - 0.12, az + l.tz * 0.3 - pz],
    [ax + l.tx * 0.3 + px, top - 0.12, az + l.tz * 0.3 + pz],
    [x + l.tx * 1.2 + px, top - 0.12, z + l.tz * 1.2 + pz],
  ]);
  mb.glow(false);
}
