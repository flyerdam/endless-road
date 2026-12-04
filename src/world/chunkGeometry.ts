import { hash3, toUnitFloat } from '../core/hash';
import { CHUNK_SIZE, LOD_RESOLUTION } from './constants';
import { terrainColor, type Rgb } from './terrainColors';
import { cropsForChunk } from './fields';
import { portalsNear, tunnelRoofFloor, type Portal } from './tunnelPortals';
import type { World } from './world';

export { CHUNK_SIZE, LOD_RESOLUTION };

/** Funkcja wysokości gruntu w punkcie świata. */
export type HeightFn = (x: number, z: number) => number;

/**
 * Głębokość „fartucha” w metrach: pionowego pasa wzdłuż krawędzi chunku.
 * Zasłania szczeliny między sąsiadami o różnym LOD.
 */
export const SKIRT_DEPTH = 40;

export function chunkResolution(lod: number): number {
  const res = LOD_RESOLUTION[lod];
  if (res === undefined) throw new Error(`Nieznany LOD: ${lod}`);
  return res;
}

/**
 * Wysokości w węzłach siatki chunku, (res + 1)² wartości, wiersz po wierszu (z, potem x).
 * Węzły leżą na globalnej siatce: krawędź chunku (cx, cz) ma dokładnie te same
 * współrzędne co krawędź sąsiada, więc sąsiedzi o tym samym LOD nie mają szwów.
 */
export function sampleChunkHeights(heightAt: HeightFn, cx: number, cz: number, res: number): Float32Array {
  const n = res + 1;
  const step = CHUNK_SIZE / res;
  const ox = cx * CHUNK_SIZE;
  const oz = cz * CHUNK_SIZE;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      heights[j * n + i] = heightAt(ox + i * step, oz + j * step);
    }
  }
  return heights;
}

/**
 * Wysokość powierzchni siatki terenu najbliższego LOD w punkcie (x, z):
 * interpolacja w tym samym trójkącie, który rysuje buildChunkGeometry.
 * Dzięki temu koła pojazdu stoją dokładnie na tym, co widać, a nie na
 * „prawdziwej” wysokości, która między węzłami siatki może być inna.
 */
export function meshHeightAt(heightAt: HeightFn, x: number, z: number, lod = 0): number {
  const step = CHUNK_SIZE / chunkResolution(lod);
  const gi = Math.floor(x / step);
  const gj = Math.floor(z / step);
  const fx = x / step - gi;
  const fz = z / step - gj;
  const x0 = gi * step;
  const z0 = gj * step;
  const h00 = heightAt(x0, z0);
  const h10 = heightAt(x0 + step, z0);
  const h01 = heightAt(x0, z0 + step);
  const h11 = heightAt(x0 + step, z0 + step);
  if (((gi + gj) & 1) === 0) {
    // Przekątna (i, j+1) – (i+1, j).
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }
  // Przekątna (i, j) – (i+1, j+1).
  if (fz >= fx) return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
  return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
}

export interface ChunkGeometryData {
  /** Pozycje wierzchołków (x, y, z) względem narożnika chunku; geometria nieindeksowana. */
  positions: Float32Array;
  /** Kolory wierzchołków RGB 0–255 (atrybut znormalizowany). */
  colors: Uint8Array;
  vertexCount: number;
  minY: number;
  maxY: number;
}

/**
 * Wysokość gruntu (teren spłaszczony pod drogami) dla punktów chunku (cx, cz)
 * na danym LOD. Rzadsze siatki mają szerszy pas terenu obniżonego do jezdni,
 * bo ich większe trójkąty inaczej przecinałyby krawędź drogi.
 */
export function chunkHeightFn(world: World, cx: number, cz: number, lod = 0): HeightFn {
  const field = world.fieldForChunk(cx, cz);
  return (x, z) => field.heightAt(x, z, world.terrain.heightAt(x, z), lod);
}

/**
 * Buduje siatkę terenu chunku: trójkąty z kolorem per trójkąt (low-poly)
 * plus fartuchy na krawędziach. Czysta funkcja: ten sam świat i współrzędne
 * dają bajt w bajt te same tablice.
 */
export function buildChunkGeometry(world: World, cx: number, cz: number, lod: number): ChunkGeometryData {
  const res = chunkResolution(lod);
  const n = res + 1;
  const step = CHUNK_SIZE / res;
  const heights = sampleChunkHeights(chunkHeightFn(world, cx, cz, lod), cx, cz, res);
  const ox = cx * CHUNK_SIZE;
  const oz = cz * CHUNK_SIZE;
  const H = (i: number, j: number) => heights[j * n + i] as number;
  const fieldAt = cropsForChunk(world, ox, oz, CHUNK_SIZE);

  const triangles = res * res * 2 + 4 * res * 2;
  const positions = new Float32Array(triangles * 9);
  const colors = new Uint8Array(triangles * 9);
  let p = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  const setColor = (rgb: Rgb, shade: number) => {
    r = Math.min(255, Math.round(rgb[0] * shade));
    g = Math.min(255, Math.round(rgb[1] * shade));
    b = Math.min(255, Math.round(rgb[2] * shade));
  };

  const vert = (x: number, y: number, z: number) => {
    positions[p] = x;
    positions[p + 1] = y;
    positions[p + 2] = z;
    colors[p] = r;
    colors[p + 1] = g;
    colors[p + 2] = b;
    p += 3;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  // Portale tuneli: trójkąt przecinający płaszczyznę portalu dzielimy na nią
  // (przed nią dno przekopu, za nią góra), zamiast zasłaniać wlot skosem.
  const portals = portalsNear(world, ox - 1, oz - 1, ox + CHUNK_SIZE + 1, oz + CHUNK_SIZE + 1);
  const heightFn = portals.length > 0 ? chunkHeightFn(world, cx, cz, lod) : null;
  /** Dodatkowe trójkąty z dzielenia na portalach (x, y, z i kolor dla każdego wierzchołka). */
  const extra: number[] = [];
  const extraCol: number[] = [];
  const splitAtPortal = (pts: [number, number, number][]): boolean => {
    for (const P of portals) {
      const along = pts.map(([x, , z]) => (x + ox - P.x) * P.ix + (z + oz - P.z) * P.iz);
      if (Math.min(...along) >= 0 || Math.max(...along) <= 0) continue;
      const lat = pts.map(([x, , z]) => (x + ox - P.x) * P.rx + (z + oz - P.z) * P.rz);
      if (Math.min(...lat) > P.reach || Math.max(...lat) < -P.reach) continue;
      const outside: [number, number, number][] = [];
      const inside: [number, number, number][] = [];
      for (let q = 0; q < 3; q++) {
        const a = pts[q]!;
        const b = pts[(q + 1) % 3]!;
        const da = along[q]!;
        const db = along[(q + 1) % 3]!;
        if (da <= 0) outside.push(a);
        if (da >= 0) inside.push(a);
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
          const t = da / (da - db);
          const x = a[0] + (b[0] - a[0]) * t;
          const z = a[2] + (b[2] - a[2]) * t;
          // Ta sama wysokość co dół i góra ściany czołowej portalu (portalEdgeHeights).
          const [lo, hi] = portalEdgeHeights(heightFn!, P, x + ox, z + oz);
          outside.push([x, lo, z]);
          inside.push([x, hi, z]);
        }
      }
      for (const poly of [outside, inside]) {
        for (let q = 1; q + 1 < poly.length; q++) {
          for (const v of [poly[0]!, poly[q]!, poly[q + 1]!]) {
            extra.push(v[0], v[1], v[2]);
            extraCol.push(r, g, b);
            if (v[1] < minY) minY = v[1];
            if (v[1] > maxY) maxY = v[1];
          }
        }
      }
      return true;
    }
    return false;
  };

  const tri = (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number, rand: number, forest: number) => {
    const h0 = H(i0, j0);
    const h1 = H(i1, j1);
    const h2 = H(i2, j2);
    const slope = (Math.max(h0, h1, h2) - Math.min(h0, h1, h2)) / step;
    // Losowe przesunięcie progu wysokości daje poszarpane, naturalne granice
    // stref, a drobna zmiana jasności podkreśla fasety.
    setColor(terrainColor((h0 + h1 + h2) / 3 + (rand - 0.5) * 8, slope, forest + (rand - 0.5) * 0.2, fieldAt(ox + ((i0 + i1 + i2) / 3) * step, oz + ((j0 + j1 + j2) / 3) * step)), 0.95 + rand * 0.1);
    if (portals.length > 0 && splitAtPortal([
      [i0 * step, h0, j0 * step],
      [i1 * step, h1, j1 * step],
      [i2 * step, h2, j2 * step],
    ])) {
      // Zdegenerowany trójkąt w miejscu podzielonego (stała liczba wierzchołków bufora).
      vert(i0 * step, h0, j0 * step);
      vert(i0 * step, h0, j0 * step);
      vert(i0 * step, h0, j0 * step);
      return;
    }
    vert(i0 * step, h0, j0 * step);
    vert(i1 * step, h1, j1 * step);
    vert(i2 * step, h2, j2 * step);
  };

  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const gi = cx * res + i;
      const gj = cz * res + j;
      const r0 = toUnitFloat(hash3(world.seed, gi, gj, lod * 2));
      const r1 = toUnitFloat(hash3(world.seed, gi, gj, lod * 2 + 1));
      // Maska lasu raz na oczko siatki (ciemniejsze podłoże pod drzewami).
      const hc = (H(i, j) + H(i + 1, j) + H(i, j + 1) + H(i + 1, j + 1)) / 4;
      const forest = world.forestAt(ox + (i + 0.5) * step, oz + (j + 0.5) * step, hc);
      // Przekątne naprzemiennie w szachownicę: ładniejszy wzór faset.
      // Kolejność wierzchołków jest przeciwna do ruchu wskazówek zegara patrząc z góry.
      if (((gi + gj) & 1) === 0) {
        tri(i, j, i, j + 1, i + 1, j, r0, forest);
        tri(i + 1, j, i, j + 1, i + 1, j + 1, r1, forest);
      } else {
        tri(i, j, i, j + 1, i + 1, j + 1, r0, forest);
        tri(i, j, i + 1, j + 1, i + 1, j, r1, forest);
      }
    }
  }

  // Fartuch na odcinku krawędzi p→q; kolejność p→q wybiera stronę zewnętrzną.
  // Nad tunelem fartuch kończy się nad sklepieniem (inaczej przecinałby tunel w głębi góry).
  const roof = tunnelRoofFloor(world, ox, oz, ox + CHUNK_SIZE, oz + CHUNK_SIZE, step);
  const bottom = (x: number, y: number, z: number) => (roof ? Math.min(y, Math.max(y - SKIRT_DEPTH, roof(ox + x, oz + z))) : y - SKIRT_DEPTH);
  const skirt = (pi: number, pj: number, qi: number, qj: number) => {
    const py = H(pi, pj);
    const qy = H(qi, qj);
    setColor(terrainColor((py + qy) / 2, 0), 0.7);
    const px = pi * step;
    const pz = pj * step;
    const qx = qi * step;
    const qz = qj * step;
    const pb = bottom(px, py, pz);
    const qb = bottom(qx, qy, qz);
    vert(px, py, pz);
    vert(qx, qy, qz);
    vert(px, pb, pz);
    vert(qx, qy, qz);
    vert(qx, qb, qz);
    vert(px, pb, pz);
  };

  for (let k = 0; k < res; k++) {
    skirt(k, 0, k + 1, 0); // północ (−z)
    skirt(k + 1, res, k, res); // południe (+z)
    skirt(0, k + 1, 0, k); // zachód (−x)
    skirt(res, k, res, k + 1); // wschód (+x)
  }

  if (extra.length === 0) return { positions, colors, vertexCount: p / 3, minY, maxY };
  const allPos = new Float32Array(p + extra.length);
  allPos.set(positions.subarray(0, p));
  allPos.set(extra, p);
  const allCol = new Uint8Array(p + extra.length);
  allCol.set(colors.subarray(0, p));
  allCol.set(extraCol, p);
  return { positions: allPos, colors: allCol, vertexCount: allPos.length / 3, minY, maxY };
}

/**
 * Wysokość terenu tuż przed płaszczyzną portalu (dno przekopu) i tuż za nią (góra
 * nad tunelem) w punkcie (x, z) leżącym na tej płaszczyźnie.
 */
export function portalEdgeHeights(heightAt: HeightFn, P: Portal, x: number, z: number): [number, number] {
  const e = 0.02;
  return [heightAt(x - P.ix * e, z - P.iz * e), heightAt(x + P.ix * e, z + P.iz * e)];
}
