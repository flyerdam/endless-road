import { hash3, subSeed, toUnitFloat } from '../core/hash';
import type { Building } from './buildings';
import { CHUNK_SIZE, REGION_SIZE } from './constants';
import type { MeshBuilder } from './meshBuilder';
import type { Rgb } from './terrainColors';
import type { World } from './world';

/**
 * Drzewa: lasy z maski szumu (world.forestAt) i pojedyncze drzewa na łąkach.
 * Każde drzewo wynika z hasha swojej komórki na globalnej siatce, więc
 * sąsiednie chunki nigdy się nie dublują ani nie gubią drzew na granicy.
 */

const CELL = 8;

export interface Tree {
  x: number;
  z: number;
  y: number;
  height: number;
  radius: number;
  conifer: boolean;
  /** 0–1: odcień zieleni. */
  shade: number;
}

/** Drzewa, których pień stoi w chunku (cx, cz). */
export function chunkTrees(world: World, cx: number, cz: number): Tree[] {
  const seed = subSeed(world.seed, 'trees');
  const x0 = cx * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);

  // Osady i budynki, które mogą sięgać chunku: drzewa omijają zabudowę.
  const settlements = world.settlements
    .around(I, J)
    .filter((s) => s.maxX > x0 && s.minX < x0 + CHUNK_SIZE && s.maxZ > z0 && s.minZ < z0 + CHUNK_SIZE);
  const buildings: Building[] = settlements.flatMap((s) => world.buildingsOf(s));

  const out: Tree[] = [];
  const gi0 = Math.floor(x0 / CELL);
  const gj0 = Math.floor(z0 / CELL);
  const gi1 = Math.floor((x0 + CHUNK_SIZE) / CELL);
  const gj1 = Math.floor((z0 + CHUNK_SIZE) / CELL);
  for (let gj = gj0; gj <= gj1; gj++) {
    for (let gi = gi0; gi <= gi1; gi++) {
      const x = (gi + 0.1 + 0.8 * toUnitFloat(hash3(seed, gi, gj, 1))) * CELL;
      const z = (gj + 0.1 + 0.8 * toUnitFloat(hash3(seed, gi, gj, 2))) * CELL;
      if (x < x0 || x >= x0 + CHUNK_SIZE || z < z0 || z >= z0 + CHUNK_SIZE) continue;
      const roll = toUnitFloat(hash3(seed, gi, gj, 3));
      // Las: gęsto tam, gdzie maska; poza lasem rzadkie pojedyncze drzewa.
      let p = world.forestAt(x, z) * 0.88 + 0.012;
      for (const s of settlements) {
        const dx = x - s.x;
        const dz = z - s.z;
        // Zakład i polana leśniczówki są wykarczowane.
        if (dx * dx + dz * dz < s.radius * s.radius) p = Math.min(p, s.kind === 'factory' || s.kind === 'lodge' || s.kind === 'cabin' || s.kind === 'cottages' ? 0 : 0.08);
      }
      if (roll >= p) continue;
      const hit = world.roadAt(x, z);
      if (hit && hit.inside > -4) continue;
      if (buildings.some((b) => near(b, x, z))) continue;
      const y = world.heightAt(x, z);
      const size = toUnitFloat(hash3(seed, gi, gj, 4));
      const conifer = y > 75 ? size > 0.15 : toUnitFloat(hash3(seed, gi, gj, 5)) < 0.35;
      out.push({
        x,
        z,
        y,
        height: conifer ? 8 + size * 9 : 6 + size * 6,
        radius: conifer ? 2 + size * 1.5 : 2.4 + size * 2,
        conifer,
        shade: toUnitFloat(hash3(seed, gi, gj, 6)),
      });
    }
  }
  return out;
}

function near(b: Building, x: number, z: number): boolean {
  const r = 0.5 * Math.sqrt(b.w * b.w + b.d * b.d) + 3;
  const dx = x - b.x;
  const dz = z - b.z;
  return dx * dx + dz * dz < r * r;
}

const TRUNK: Rgb = [104, 78, 56];
const CONIFER: Rgb[] = [
  [52, 92, 58],
  [44, 82, 54],
  [62, 104, 62],
];
const LEAVES: Rgb[] = [
  [86, 132, 62],
  [104, 146, 70],
  [72, 118, 56],
  [122, 150, 66],
];
// Sześciokąt (bryły drzew). Tylko geometria wizualna.
const HEX: [number, number][] = Array.from({ length: 6 }, (_, k) => {
  const a = (k / 6) * Math.PI * 2;
  // eslint-disable-next-line no-restricted-properties
  return [Math.cos(a), Math.sin(a)];
});

/** Rysuje drzewo; lod > 0 bez pnia. */
export function emitTree(mb: MeshBuilder, t: Tree, ox: number, oz: number, lod: number, scale = 1): void {
  const x = t.x - ox;
  const z = t.z - oz;
  const h = t.height * scale;
  const r = t.radius * scale;
  const trunk = t.conifer ? h * 0.18 : h * 0.35;
  // Pień zaczyna się pod ziemią: na dalszych LOD teren bywa niżej niż na najbliższym.
  const y0 = t.y - 3;
  if (lod === 0) {
    mb.color(TRUNK);
    const tw = 0.25 * scale + h * 0.015;
    for (let k = 0; k < 6; k += 2) {
      const p = HEX[k]!;
      const q = HEX[(k + 2) % 6]!;
      mb.quad([
        [x + p[0] * tw, y0, z + p[1] * tw],
        [x + q[0] * tw, y0, z + q[1] * tw],
        [x + q[0] * tw, t.y + trunk + 0.5, z + q[1] * tw],
        [x + p[0] * tw, t.y + trunk + 0.5, z + p[1] * tw],
      ]);
    }
  }
  const shade = 0.9 + t.shade * 0.2;
  if (t.conifer) {
    // Dwa stożki jeden nad drugim.
    const palette = CONIFER[Math.floor(t.shade * CONIFER.length)]!;
    const tiers: [number, number, number][] = [
      [t.y + trunk, t.y + trunk + (h - trunk) * 0.65, r],
      [t.y + trunk + (h - trunk) * 0.38, t.y + h, r * 0.68],
    ];
    for (const [ya, yb, rr] of tiers) {
      mb.color(palette, shade);
      for (let k = 0; k < 6; k++) {
        const p = HEX[k]!;
        const q = HEX[(k + 1) % 6]!;
        mb.triangle(x + p[0] * rr, ya, z + p[1] * rr, x + q[0] * rr, ya, z + q[1] * rr, x, yb, z);
      }
      if (lod === 0) {
        mb.color(palette, shade * 0.75);
        for (let k = 0; k < 6; k++) {
          const p = HEX[k]!;
          const q = HEX[(k + 1) % 6]!;
          mb.triangle(x + p[0] * rr, ya, z + p[1] * rr, x + q[0] * rr, ya, z + q[1] * rr, x, ya, z);
        }
      }
    }
    return;
  }
  // Liściaste: korona jako bryła z dwóch sześciokątnych piramid.
  const palette = LEAVES[Math.floor(t.shade * LEAVES.length)]!;
  const yb = t.y + trunk;
  const ym = yb + (h - trunk) * 0.45;
  const yt = t.y + h;
  for (let k = 0; k < 6; k++) {
    const p = HEX[k]!;
    const q = HEX[(k + 1) % 6]!;
    mb.color(palette, shade);
    mb.triangle(x + p[0] * r, ym, z + p[1] * r, x + q[0] * r, ym, z + q[1] * r, x, yt, z);
    mb.color(palette, shade * 0.78);
    mb.triangle(x + p[0] * r, ym, z + p[1] * r, x + q[0] * r, ym, z + q[1] * r, x, yb, z);
  }
}
