import { emitBuilding, emitLamp, settlementLamps } from './buildings';
import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { MeshBuilder, type MeshData } from './meshBuilder';
import { chunkTrees, emitTree } from './vegetation';
import type { World } from './world';

/**
 * Obiekty chunku w jednej siatce (jeden draw call): budynki, których środek
 * leży w chunku, i drzewa. Na najdalszym LOD rysujemy co trzecie drzewo,
 * odpowiednio większe, żeby las z daleka wyglądał podobnie.
 */
export interface ObjectGeometry {
  mesh: MeshData;
  /** Obrysy budynków do kolizji: x, z (względem narożnika chunku), ux, uz, vx, vz, w, d. */
  footprints: Float32Array;
}

export const FOOTPRINT_STRIDE = 8;

export function buildObjectGeometry(world: World, cx: number, cz: number, lod: number): ObjectGeometry {
  const x0 = cx * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  const x1 = x0 + CHUNK_SIZE;
  const z1 = z0 + CHUNK_SIZE;
  const mb = new MeshBuilder();
  const footprints: number[] = [];
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);

  for (const s of world.settlements.around(I, J)) {
    if (s.maxX < x0 || s.minX > x1 || s.maxZ < z0 || s.minZ > z1) continue;
    for (const b of world.buildingsOf(s)) {
      if (b.x < x0 || b.x >= x1 || b.z < z0 || b.z >= z1) continue;
      emitBuilding(mb, b, x0, z0, lod === 0);
      footprints.push(b.x - x0, b.z - z0, b.ux, b.uz, b.vx, b.vz, b.w, b.d);
    }
    if (lod < 2) {
      for (const l of settlementLamps(world, s)) {
        if (l.x >= x0 && l.x < x1 && l.z >= z0 && l.z < z1) emitLamp(mb, l, x0, z0);
      }
    }
  }

  const trees = chunkTrees(world, cx, cz);
  for (let k = 0; k < trees.length; k++) {
    if (lod === 2 && k % 3 !== 0) continue;
    emitTree(mb, trees[k]!, x0, z0, lod, lod === 2 ? 1.25 : 1);
  }
  return { mesh: mb.build(true), footprints: Float32Array.from(footprints) };
}
