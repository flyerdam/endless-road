import { hashN, toUnitFloat } from '../core/hash';
import type { MeshBuilder } from './meshBuilder';
import { ROAD_SPECS, type RoadEdge } from './roads';
import { pointAt, YARD_GATE, type Settlement, type Yard } from './settlements';
import type { MarketKind } from './streetPlan';
import type { Rgb } from './terrainColors';
import { emitTree } from './vegetation';
import type { World } from './world';

/**
 * Miejska infrastruktura (krok realizmu miast): chodniki z krawężnikami
 * wzdłuż zabudowanych ulic, przystanki autobusowe przy drogach przez
 * miejscowości i wybrukowany rynek z drzewami i ławkami. Wszystko wynika
 * z planu osady, więc jest deterministyczne.
 */

const SIDEWALK: Rgb = [176, 174, 168];
const CURB: Rgb = [150, 150, 146];
const PAVING: Rgb = [164, 156, 146];
const SHELTER_FRAME: Rgb = [70, 86, 96];
const GLASS: Rgb = [150, 190, 205];
const BENCH: Rgb = [120, 90, 60];
const SIGN_YELLOW: Rgb = [240, 196, 40];
const SIGN_GREEN: Rgb = [40, 140, 80];

/** Szerokość chodnika i wysokość krawężnika (m). */
export const SIDEWALK_WIDTH = 2.0;
const CURB_HEIGHT = 0.12;

/** Czy osada ma miejską infrastrukturę (chodniki, przystanki). */
export function isUrban(s: Settlement): boolean {
  return s.tier === 'town' || s.tier === 'city' || s.tier === 'metro';
}

/** Odcinki [s0, s1] drogi z chodnikami: zabudowane odcinki dróg w miejscowości i całe ulice. */
function sidewalkRanges(s: Settlement): { edge: RoadEdge; s0: number; s1: number }[] {
  // Przy drogach gruntowych nie ma chodników.
  return s.frontages
    .filter((f) => f.edge.surface !== 'dirt')
    .map((f) => (f.edge.kind === 'local' ? { edge: f.edge, s0: f.edge.trimA, s1: f.edge.trimB } : { edge: f.edge, s0: f.s0 - 8, s1: f.s1 + 8 }));
}

/** Chodniki w chunku (x0, z0): pas po obu stronach jezdni, z krawężnikiem; przerwany tam, gdzie przecina go inna jezdnia. */
export function emitSidewalks(mb: MeshBuilder, world: World, settlements: readonly Settlement[], x0: number, z0: number, size: number, yOff: number): void {
  for (const s of settlements) {
    if (!isUrban(s)) continue;
    if (s.maxX < x0 || s.minX > x0 + size || s.maxZ < z0 || s.minZ > z0 + size) continue;
    for (const r of sidewalkRanges(s)) {
      const e = r.edge;
      const half = ROAD_SPECS[e.kind].halfWidth;
      if (e.maxX + half + 3 < x0 || e.minX - half - 3 > x0 + size || e.maxZ + half + 3 < z0 || e.minZ - half - 3 > z0 + size) continue;
      for (let k = 0; k + 1 < e.count; k++) {
        if (e.ss[k + 1]! < r.s0 || e.ss[k]! > r.s1) continue;
        const mx = (e.xs[k]! + e.xs[k + 1]!) / 2;
        const mz = (e.zs[k]! + e.zs[k + 1]!) / 2;
        if (mx < x0 || mx >= x0 + size || mz < z0 || mz >= z0 + size) continue;
        const tx = e.xs[k + 1]! - e.xs[k]!;
        const tz = e.zs[k + 1]! - e.zs[k]!;
        const tl = Math.sqrt(tx * tx + tz * tz) || 1;
        // Prawa normalna osi to (−tz, tx).
        const nx = -tz / tl;
        const nz = tx / tl;
        for (const side of [1, -1]) {
          const mid = half + SIDEWALK_WIDTH / 2;
          const a = half * side;
          const b = (half + SIDEWALK_WIDTH) * side;
          // Punkt na chodniku w ułamku t odcinka, o metrów od osi.
          const P = (t: number, o: number, lift: number): [number, number, number] => [
            e.xs[k]! + (e.xs[k + 1]! - e.xs[k]!) * t + nx * o - x0,
            e.ys[k]! + (e.ys[k + 1]! - e.ys[k]!) * t + yOff + CURB_HEIGHT + lift,
            e.zs[k]! + (e.zs[k + 1]! - e.zs[k]!) * t + nz * o - z0,
          ];
          // Kawałki ok. 1 m: chodnik kończy się na krawędzi jezdni, która go przecina.
          const pieces = Math.max(1, Math.ceil(tl / 1.2));
          for (let q = 0; q < pieces; q++) {
            const t0 = q / pieces;
            const t1 = (q + 1) / pieces;
            const c = P((t0 + t1) / 2, mid * side, 0);
            const hit = world.roadAt(c[0] + x0, c[2] + z0, c[1]);
            if (hit && hit.inside > -0.3) continue;
            mb.color(SIDEWALK);
            mb.quadUp([P(t0, a, 0), P(t0, b, 0), P(t1, b, 0), P(t1, a, 0)]);
            mb.color(CURB);
            mb.quad([P(t0, a, -CURB_HEIGHT - 0.1), P(t1, a, -CURB_HEIGHT - 0.1), P(t1, a, 0), P(t0, a, 0)]);
          }
        }
      }
    }
  }
}

/** Przystanki: na każdej drodze krajowej i wojewódzkiej przez miejscowość, po obu stronach, blisko środka. */
export function emitBusStops(mb: MeshBuilder, world: World, s: Settlement, x0: number, z0: number, size: number): void {
  if (!isUrban(s)) return;
  s.frontages.forEach((f, idx) => {
    if (f.edge.kind !== 'national' && f.edge.kind !== 'regional') return;
    const half = ROAD_SPECS[f.edge.kind].halfWidth;
    const len = f.s1 - f.s0;
    if (len < 80) return;
    const roll = toUnitFloat(hashN(s.seed, idx, 41));
    for (const [side, shift] of [
      [1, 0],
      [-1, 28],
    ] as const) {
      const sv = f.s0 + len * (0.35 + roll * 0.3) + shift;
      const p = pointAt(f.edge, sv);
      const nx = -p.tz * side;
      const nz = p.tx * side;
      const x = p.x + nx * (half + 1.3);
      const z = p.z + nz * (half + 1.3);
      if (x < x0 || x >= x0 + size || z < z0 || z >= z0 + size) continue;
      const hit = world.roadAt(x, z);
      if (hit && hit.inside > -0.6) continue;
      emitShelter(mb, x - x0, p.y + CURB_HEIGHT, z - z0, p.tx * side, p.tz * side, nx, nz);
    }
  });
}

/** Wiata przystankowa: rama, szyby z tyłu i z boków, dach, ławka i słupek ze znakiem. */
function emitShelter(mb: MeshBuilder, x: number, y: number, z: number, ux: number, uz: number, vx: number, vz: number) {
  // u: wzdłuż drogi, v: od jezdni w głąb chodnika.
  const P = (a: number, c: number, h: number): [number, number, number] => [x + ux * a + vx * c, y + h, z + uz * a + vz * c];
  const box = (a0: number, a1: number, c0: number, c1: number, h0: number, h1: number) => {
    mb.quad([P(a0, c0, h0), P(a1, c0, h0), P(a1, c0, h1), P(a0, c0, h1)]);
    mb.quad([P(a1, c0, h0), P(a1, c1, h0), P(a1, c1, h1), P(a1, c0, h1)]);
    mb.quad([P(a1, c1, h0), P(a0, c1, h0), P(a0, c1, h1), P(a1, c1, h1)]);
    mb.quad([P(a0, c1, h0), P(a0, c0, h0), P(a0, c0, h1), P(a0, c1, h1)]);
    mb.quad([P(a0, c0, h1), P(a1, c0, h1), P(a1, c1, h1), P(a0, c1, h1)]);
  };
  mb.glow(false);
  mb.color(SHELTER_FRAME);
  for (const a of [-1.6, 1.6]) box(a - 0.05, a + 0.05, 0.2, 1.3, 0, 2.4);
  box(-1.75, 1.75, 0.0, 1.45, 2.4, 2.55);
  mb.color(GLASS);
  mb.quad([P(-1.6, 1.3, 0.2), P(1.6, 1.3, 0.2), P(1.6, 1.3, 2.3), P(-1.6, 1.3, 2.3)]);
  for (const a of [-1.6, 1.6]) mb.quad([P(a, 0.4, 0.2), P(a, 1.3, 0.2), P(a, 1.3, 2.3), P(a, 0.4, 2.3)]);
  mb.color(BENCH);
  box(-1.2, 1.2, 0.85, 1.25, 0.42, 0.5);
  // Słupek przystanku z żółto-zielonym znakiem.
  mb.color(SHELTER_FRAME);
  box(2.3, 2.38, 0.3, 0.38, 0, 2.6);
  mb.color(SIGN_YELLOW);
  mb.quad([P(2.0, 0.27, 2.2), P(2.7, 0.27, 2.2), P(2.7, 0.27, 2.75), P(2.0, 0.27, 2.75)]);
  mb.color(SIGN_GREEN);
  mb.quad([P(2.12, 0.26, 2.32), P(2.58, 0.26, 2.32), P(2.58, 0.26, 2.63), P(2.12, 0.26, 2.63)]);
}

const PARK_GRASS: Rgb = [112, 160, 74];
const STONE: Rgb = [178, 172, 160];
const BRONZE: Rgb = [92, 104, 88];

/**
 * Pomnik: cokół na stopniu i postać z brązu (prosta bryła). (x, y, z) to
 * środek podstawy w układzie świata, (x0, z0) narożnik chunku.
 */
export function emitMonument(mb: MeshBuilder, x: number, y: number, z: number, x0: number, z0: number, scale = 1): void {
  const box = (hw: number, hd: number, y0: number, y1: number, c: Rgb) => {
    mb.color(c);
    const P = (a: number, b: number, h: number): [number, number, number] => [x + a - x0, h, z + b - z0];
    mb.quadUp([P(-hw, -hd, y1), P(hw, -hd, y1), P(hw, hd, y1), P(-hw, hd, y1)]);
    mb.quad([P(-hw, -hd, y0), P(hw, -hd, y0), P(hw, -hd, y1), P(-hw, -hd, y1)]);
    mb.quad([P(hw, -hd, y0), P(hw, hd, y0), P(hw, hd, y1), P(hw, -hd, y1)]);
    mb.quad([P(hw, hd, y0), P(-hw, hd, y0), P(-hw, hd, y1), P(hw, hd, y1)]);
    mb.quad([P(-hw, hd, y0), P(-hw, -hd, y0), P(-hw, -hd, y1), P(-hw, hd, y1)]);
  };
  const k = scale;
  box(2.4 * k, 2.4 * k, y - 0.5, y + 0.4 * k, STONE);
  box(1.3 * k, 1.3 * k, y + 0.4 * k, y + 3.2 * k, STONE);
  box(1.5 * k, 1.5 * k, y + 3.2 * k, y + 3.5 * k, STONE);
  box(0.45 * k, 0.35 * k, y + 3.5 * k, y + 5.0 * k, BRONZE);
  box(0.28 * k, 0.28 * k, y + 5.0 * k, y + 5.6 * k, BRONZE);
}

/**
 * Rynek: kwartał między drogą a ulicami (narożniki już odsunięte od jezdni).
 * Park: trawnik z alejkami na krzyż i drzewami; plac z pomnikiem: bruk,
 * pomnik pośrodku, drzewa w narożnikach; rynek z ratuszem: bruk, drzewa
 * i ławki (ratusz stawia buildings.ts).
 */
export function emitSquare(mb: MeshBuilder, world: World, s: Settlement, x0: number, z0: number, size: number, lod: number): void {
  if (s.square && s.square.length === 4) emitGreen(mb, world, s.square, s.market?.kind ?? 'hall', s.seed, x0, z0, size, lod);
  // Parki osiedlowe: trawa z alejkami i drzewami, bez pomnika.
  s.parks.forEach((q, n) => emitGreen(mb, world, q, 'garden', s.seed + n * 7919, x0, z0, size, lod));
}

/** Rynek albo park na czworokącie sq (rysowany w chunku, w którym leży jego środek). */
function emitGreen(mb: MeshBuilder, world: World, sq: [number, number][], kind: MarketKind | 'garden', seed: number, x0: number, z0: number, size: number, lod: number): void {
  let cx = 0;
  let cz = 0;
  for (const [x, z] of sq) {
    cx += x / sq.length;
    cz += z / sq.length;
  }
  if (cx < x0 || cx >= x0 + size || cz < z0 || cz >= z0 + size) return;
  const green = kind === 'park' || kind === 'garden';
  const [a, b, c, d] = sq as [[number, number], [number, number], [number, number], [number, number]];
  const xz = (u: number, v: number): [number, number] => [
    (1 - u) * (1 - v) * a[0] + u * (1 - v) * b[0] + u * v * c[0] + (1 - u) * v * d[0],
    (1 - u) * (1 - v) * a[1] + u * (1 - v) * b[1] + u * v * c[1] + (1 - u) * v * d[1],
  ];
  const at = (u: number, v: number, lift = 0.12): [number, number, number] => {
    const [x, z] = xz(u, v);
    return [x - x0, world.heightAt(x, z) + lift, z - z0];
  };
  // Nawierzchnia: siatka 16 × 16 na wysokości terenu; w parku trawa z alejkami
  // (pas wzdłuż obu osi i obwód).
  const N = 16;
  for (let q = 0; q < N; q++) {
    for (let r = 0; r < N; r++) {
      const path = q === N / 2 - 1 || q === N / 2 || r === N / 2 - 1 || r === N / 2 || q === 0 || r === 0 || q === N - 1 || r === N - 1;
      mb.color(green && !path ? PARK_GRASS : PAVING);
      mb.quadUp([at(q / N, r / N), at((q + 1) / N, r / N), at((q + 1) / N, (r + 1) / N), at(q / N, (r + 1) / N)]);
    }
  }
  if (kind === 'monument' || kind === 'park') {
    const [mx, mz] = xz(0.5, 0.5);
    emitMonument(mb, mx, world.heightAt(mx, mz) + 0.12, mz, x0, z0, kind === 'park' ? 0.7 : 1);
  }
  if (lod > 1) return;
  // Drzewa: w parku w każdej ćwiartce trawnika, na placu w narożnikach.
  const spots: [number, number][] =
    green
      ? [0.18, 0.32, 0.68, 0.82].flatMap((u) => [0.18, 0.32, 0.68, 0.82].map((v) => [u, v] as [number, number])).filter((_, k) => toUnitFloat(hashN(seed, k, 78)) < 0.7)
      : [
          [0.15, 0.15],
          [0.85, 0.15],
          [0.85, 0.85],
          [0.15, 0.85],
        ];
  spots.forEach(([u, v], q) => {
    const [tx, tz] = xz(u, v);
    const shade = toUnitFloat(hashN(seed, q, 77));
    emitTree(mb, { x: tx, z: tz, y: world.heightAt(tx, tz), height: 7 + shade * 4, radius: 2.4 + shade, conifer: false, shade }, x0, z0, lod, 1);
  });
  // Ławki przy alejkach, zwrócone do środka.
  const ex = b[0] - a[0];
  const ez = b[1] - a[1];
  const el = Math.sqrt(ex * ex + ez * ez) || 1;
  for (const [u, v, along] of [
    [0.5, 0.3, true],
    [0.5, 0.7, true],
    [0.3, 0.5, false],
    [0.7, 0.5, false],
  ] as [number, number, boolean][]) {
    const [bx, bz] = xz(u + (along ? 0.06 : 0), v + (along ? 0 : 0.06));
    const by = world.heightAt(bx, bz) + 0.12;
    const ux = along ? ex / el : -ez / el;
    const uz = along ? ez / el : ex / el;
    mb.color(BENCH);
    const B = (p: number, q: number, h: number): [number, number, number] => [bx + ux * p - uz * q - x0, by + h, bz + uz * p + ux * q - z0];
    mb.quadUp([B(-1, -0.25, 0.45), B(1, -0.25, 0.45), B(1, 0.25, 0.45), B(-1, 0.25, 0.45)]);
    mb.quad([B(-1, 0.25, 0.45), B(1, 0.25, 0.45), B(1, 0.3, 0.9), B(-1, 0.3, 0.9)]);
  }
}

const YARD_PAVING: Rgb = [150, 150, 144];
const FENCE: Rgb = [92, 106, 98];
const GATEHOUSE: Rgb = [210, 206, 196];
const BOOM_RED: Rgb = [196, 52, 44];
const BOOM_WHITE: Rgb = [236, 236, 230];
/** Wysokość ogrodzenia zakładu (m). */
export const FENCE_HEIGHT = 2.2;

/**
 * Odcinki ogrodzenia placu zakładu w świecie: obwód prostokąta bez bramy
 * (pośrodku boku od strony dojazdu). Wspólne dla geometrii i kolizji.
 */
export function yardFence(y: Yard): [number, number, number, number][] {
  const vx = y.ux;
  const vz = y.uz;
  const ux = -vz;
  const uz = vx;
  const P = (a: number, c: number): [number, number] => [y.x + ux * a + vx * c, y.z + uz * a + vz * c];
  const hw = y.w / 2;
  const hd = y.d / 2;
  const g = YARD_GATE / 2;
  const corners: [number, number][] = [
    [-g, -hd],
    [-hw, -hd],
    [-hw, hd],
    [hw, hd],
    [hw, -hd],
    [g, -hd],
  ];
  const out: [number, number, number, number][] = [];
  for (let k = 0; k + 1 < corners.length; k++) {
    const [a0, c0] = corners[k]!;
    const [a1, c1] = corners[k + 1]!;
    out.push([...P(a0, c0), ...P(a1, c1)]);
  }
  return out;
}

/**
 * Plac zakładu w chunku, w którym leży jego środek: betonowa nawierzchnia
 * po terenie, ogrodzenie z siatki na słupkach, brama z portiernią i szlabanem.
 */
export function emitYard(mb: MeshBuilder, world: World, y: Yard, x0: number, z0: number, size: number, lod: number): void {
  if (y.x < x0 || y.x >= x0 + size || y.z < z0 || y.z >= z0 + size) return;
  const vx = y.ux;
  const vz = y.uz;
  const ux = -vz;
  const uz = vx;
  const hw = y.w / 2;
  const hd = y.d / 2;
  const at = (a: number, c: number, lift: number): [number, number, number] => {
    const x = y.x + ux * a + vx * c;
    const z = y.z + uz * a + vz * c;
    return [x - x0, world.heightAt(x, z) + lift, z - z0];
  };
  // Nawierzchnia: siatka co ok. 8 m na wysokości terenu.
  const na = Math.max(2, Math.round(y.w / (lod === 0 ? 8 : 16)));
  const nc = Math.max(2, Math.round(y.d / (lod === 0 ? 8 : 16)));
  mb.color(YARD_PAVING);
  for (let i = 0; i < na; i++) {
    for (let j = 0; j < nc; j++) {
      const a0 = -hw + (y.w * i) / na;
      const a1 = -hw + (y.w * (i + 1)) / na;
      const c0 = -hd + (y.d * j) / nc;
      const c1 = -hd + (y.d * (j + 1)) / nc;
      mb.quadUp([at(a0, c0, 0.1), at(a1, c0, 0.1), at(a1, c1, 0.1), at(a0, c1, 0.1)]);
    }
  }
  if (lod > 1) return;
  // Ogrodzenie: panel (dwustronny materiał) i słupki co ok. 4 m, krok co 2 m po terenie.
  for (const [ax, az, bx, bz] of yardFence(y)) {
    const len = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az));
    const n = Math.max(1, Math.ceil(len / 2));
    for (let k = 0; k < n; k++) {
      const p = (t: number): [number, number] => [ax + (bx - ax) * t, az + (bz - az) * t];
      const [px, pz] = p(k / n);
      const [qx, qz] = p((k + 1) / n);
      const py = world.heightAt(px, pz);
      const qy = world.heightAt(qx, qz);
      mb.color(FENCE);
      mb.quad([
        [px - x0, py + 0.15, pz - z0],
        [qx - x0, qy + 0.15, qz - z0],
        [qx - x0, qy + FENCE_HEIGHT, qz - z0],
        [px - x0, py + FENCE_HEIGHT, pz - z0],
      ]);
      if (lod === 0 && k % 2 === 0) {
        mb.color(FENCE, 0.7);
        const s = 0.07;
        mb.quad([
          [px - x0 - s, py, pz - z0 - s],
          [px - x0 + s, py, pz - z0 + s],
          [px - x0 + s, py + FENCE_HEIGHT + 0.1, pz - z0 + s],
          [px - x0 - s, py + FENCE_HEIGHT + 0.1, pz - z0 - s],
        ]);
      }
    }
  }
  // Portiernia przy bramie i podniesiony szlaban.
  const g = YARD_GATE / 2;
  const B = (a: number, c: number, h: number): [number, number, number] => {
    const x = y.x + ux * a + vx * c;
    const z = y.z + uz * a + vz * c;
    return [x - x0, world.heightAt(y.x + ux * (g + 2.5) + vx * (-hd + 2.5), y.z + uz * (g + 2.5) + vz * (-hd + 2.5)) + h, z - z0];
  };
  const box = (a0: number, a1: number, c0: number, c1: number, h0: number, h1: number) => {
    mb.quad([B(a0, c0, h0), B(a1, c0, h0), B(a1, c0, h1), B(a0, c0, h1)]);
    mb.quad([B(a1, c0, h0), B(a1, c1, h0), B(a1, c1, h1), B(a1, c0, h1)]);
    mb.quad([B(a1, c1, h0), B(a0, c1, h0), B(a0, c1, h1), B(a1, c1, h1)]);
    mb.quad([B(a0, c1, h0), B(a0, c0, h0), B(a0, c0, h1), B(a0, c1, h1)]);
    mb.quad([B(a0, c0, h1), B(a1, c0, h1), B(a1, c1, h1), B(a0, c1, h1)]);
  };
  mb.color(GATEHOUSE);
  box(g + 1, g + 4, -hd + 1, -hd + 4, -0.5, 2.8);
  mb.color([70, 74, 80]);
  box(g + 0.8, g + 4.2, -hd + 0.8, -hd + 4.2, 2.8, 3.1);
  if (lod === 0) {
    mb.color([58, 72, 88]).glow(true);
    mb.quad([B(g + 1.5, -hd + 0.94, 1.1), B(g + 3.5, -hd + 0.94, 1.1), B(g + 3.5, -hd + 0.94, 2.2), B(g + 1.5, -hd + 0.94, 2.2)]);
    mb.glow(false);
    // Szlaban: słupek przy portierni i ramię uniesione do góry.
    mb.color(BOOM_WHITE);
    box(g + 0.3, g + 0.7, -hd - 1.2, -hd - 0.8, -0.3, 1.1);
    for (let k = 0; k < 4; k++) {
      mb.color(k % 2 === 0 ? BOOM_RED : BOOM_WHITE);
      const t0 = k / 4;
      const t1 = (k + 1) / 4;
      // Ramię odchylone o ok. 70° od poziomu nad bramą.
      const a0 = g + 0.5 - t0 * 2.6;
      const a1 = g + 0.5 - t1 * 2.6;
      const h0 = 1.1 + t0 * 7.4;
      const h1 = 1.1 + t1 * 7.4;
      mb.quad([B(a0, -hd - 1.05, h0), B(a1, -hd - 1.05, h1), B(a1, -hd - 0.95, h1 + 0.12), B(a0, -hd - 0.95, h0 + 0.12)]);
    }
  }
}
