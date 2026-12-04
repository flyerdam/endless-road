import { emitBuilding, emitLamp, settlementLamps } from './buildings';
import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { emitJunctionFurniture, junctionShape } from './junctionGeometry';
import { emitBusStops, emitMonument, emitSquare, emitYard, FENCE_HEIGHT, yardFence } from './streetFurniture';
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
  /** Obrysy do kolizji: x, z (względem narożnika chunku), ux, uz, vx, vz, w, d, dół i góra (y). */
  footprints: Float32Array;
}

export const FOOTPRINT_STRIDE = 10;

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
      footprints.push(b.x - x0, b.z - z0, b.ux, b.uz, b.vx, b.vz, b.w, b.d, b.base, b.floor + b.walls + b.roof);
    }
    emitSquare(mb, world, s, x0, z0, CHUNK_SIZE, lod);
    if (s.yard) {
      emitYard(mb, world, s.yard, x0, z0, CHUNK_SIZE, lod);
      // Ogrodzenie zatrzymuje pojazd (wjazd tylko przez bramę): cienkie prostokąty wzdłuż odcinków.
      if (s.yard.x >= x0 && s.yard.x < x1 && s.yard.z >= z0 && s.yard.z < z1) {
        for (const [ax, az, bx, bz] of yardFence(s.yard)) {
          const len = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)) || 1;
          const fx = (bx - ax) / len;
          const fz = (bz - az) / len;
          const lo = Math.min(world.heightAt(ax, az), world.heightAt(bx, bz), world.heightAt((ax + bx) / 2, (az + bz) / 2));
          const hi = Math.max(world.heightAt(ax, az), world.heightAt(bx, bz), world.heightAt((ax + bx) / 2, (az + bz) / 2));
          footprints.push((ax + bx) / 2 - x0, (az + bz) / 2 - z0, fx, fz, -fz, fx, len, 0.4, lo - 2, hi + FENCE_HEIGHT);
        }
      }
    }
    if (lod < 2) {
      emitBusStops(mb, world, s, x0, z0, CHUNK_SIZE);
      for (const l of settlementLamps(world, s)) {
        if (l.x >= x0 && l.x < x1 && l.z >= z0 && l.z < z1) emitLamp(mb, l, x0, z0);
      }
    }
  }

  // Znaki i sygnalizacja przy skrzyżowaniach w tym chunku.
  if (lod < 2) {
    const seen = new Set<string>();
    for (const e of world.roadsAround(I, J)) {
      if (e.kind === 'local') continue;
      for (const n of [e.a, e.b]) {
        if (!Number.isFinite(n.i) || n.x < x0 || n.x >= x1 || n.z < z0 || n.z >= z1) continue;
        const key = `${n.i},${n.j}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const shape = junctionShape(world.roads, n.i, n.j);
        if (shape) emitJunctionFurniture(mb, shape, x0, z0);
        // Wyspa ronda: okrągła przeszkoda. Wysokość krawężnika ogranicza kolizję do poziomu
        // ronda (wiadukt nad nim jej nie czuje).
        const rb = shape?.roundabout;
        // Rondo jako centrum miasta: pomnik na wyspie.
        if (rb && world.settlements.town(n.i, n.j).market?.kind === 'roundabout') emitMonument(mb, n.x, shape.y + 0.2, n.z, x0, z0, rb.island > 10 ? 1.2 : 0.9);
        // Wyspa jest okręgiem (osie zerowe: patrz Footprint), krawężnik o promieniu island + 0,4.
        if (rb) footprints.push(n.x - x0, n.z - z0, 0, 0, 0, 0, 2 * (rb.island + 0.4), 2 * (rb.island + 0.4), shape.y - 1, shape.y + 0.4);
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
