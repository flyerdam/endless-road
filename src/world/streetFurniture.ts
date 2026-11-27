import { hashN, toUnitFloat } from '../core/hash';
import type { MeshBuilder } from './meshBuilder';
import { ROAD_SPECS, type RoadEdge } from './roads';
import { pointAt, type Settlement } from './settlements';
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
  return s.frontages.map((f) => (f.edge.kind === 'local' ? { edge: f.edge, s0: f.edge.trimA, s1: f.edge.trimB } : { edge: f.edge, s0: f.s0 - 8, s1: f.s1 + 8 }));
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

/** Wybrukowany rynek: nawierzchnia wewnątrz kwartału, drzewa w narożnikach i ławki. */
export function emitSquare(mb: MeshBuilder, world: World, s: Settlement, x0: number, z0: number, size: number, lod: number): void {
  const sq = s.square;
  if (!sq) return;
  let cx = 0;
  let cz = 0;
  for (const [x, z] of sq) {
    cx += x / sq.length;
    cz += z / sq.length;
  }
  if (cx < x0 || cx >= x0 + size || cz < z0 || cz >= z0 + size) return;
  // Narożniki odsunięte do środka o pół ulicy, chodnik i zapas.
  const inset = ROAD_SPECS.local.halfWidth + SIDEWALK_WIDTH + 0.5;
  const pts = sq.map(([x, z]) => {
    const dx = cx - x;
    const dz = cz - z;
    const d = Math.sqrt(dx * dx + dz * dz) || 1;
    const px = x + (dx / d) * inset * 1.41;
    const pz = z + (dz / d) * inset * 1.41;
    return [px, world.heightAt(px, pz) + 0.08, pz] as [number, number, number];
  });
  // Nawierzchnia: siatka 16 × 16 rozpięta na czterech narożnikach, na wysokości terenu.
  mb.color(PAVING);
  const N = 16;
  const at = (u: number, v: number): [number, number, number] => {
    const [a, b, c, d] = pts as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
    const x = (1 - u) * (1 - v) * a[0] + u * (1 - v) * b[0] + u * v * c[0] + (1 - u) * v * d[0];
    const z = (1 - u) * (1 - v) * a[2] + u * (1 - v) * b[2] + u * v * c[2] + (1 - u) * v * d[2];
    return [x - x0, world.heightAt(x, z) + 0.12, z - z0];
  };
  if (pts.length === 4) {
    for (let q = 0; q < N; q++) {
      for (let r = 0; r < N; r++) mb.quadUp([at(q / N, r / N), at((q + 1) / N, r / N), at((q + 1) / N, (r + 1) / N), at(q / N, (r + 1) / N)]);
    }
  }
  if (lod > 1) return;
  // Drzewa w narożnikach (w 2/3 drogi od środka) i ławki między nimi.
  pts.forEach((p, q) => {
    const tx = cx + (p[0] - cx) * 0.7;
    const tz = cz + (p[2] - cz) * 0.7;
    const shade = toUnitFloat(hashN(s.seed, q, 77));
    emitTree(mb, { x: tx, z: tz, y: world.heightAt(tx, tz), height: 7 + shade * 3, radius: 2.6, conifer: false, shade }, x0, z0, lod, 1);
    const n = pts[(q + 1) % pts.length]!;
    const bx = (p[0] + n[0]) / 2 * 0.6 + cx * 0.4;
    const bz = (p[2] + n[2]) / 2 * 0.6 + cz * 0.4;
    const by = world.heightAt(bx, bz);
    const ex = n[0] - p[0];
    const ez = n[2] - p[2];
    const el = Math.sqrt(ex * ex + ez * ez) || 1;
    const ux = ex / el;
    const uz = ez / el;
    mb.color(BENCH);
    const B = (a: number, c: number, h: number): [number, number, number] => [bx + ux * a - uz * c - x0, by + h, bz + uz * a + ux * c - z0];
    mb.quadUp([B(-1, -0.25, 0.45), B(1, -0.25, 0.45), B(1, 0.25, 0.45), B(-1, 0.25, 0.45)]);
    mb.quad([B(-1, 0.25, 0.45), B(1, 0.25, 0.45), B(1, 0.3, 0.9), B(-1, 0.3, 0.9)]);
  });
}
