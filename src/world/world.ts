import { BoundedCache } from '../core/cache';
import { createFbm2D } from '../core/noise';
import { smoothstep } from '../core/math';
import { subSeed } from '../core/hash';
import { settlementBuildings, type Building } from './buildings';
import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { RoadField, type RoadHit } from './roadField';
import { RoadNetwork, type RoadEdge } from './roads';
import { SettlementLayer, type Settlement } from './settlements';
import { createTerrain, WATER_LEVEL, type Terrain } from './terrain';
import { TrailLayer } from './trails';

/**
 * Cały świat dla jednego seeda: naturalny teren, sieć dróg, osady i końcowa
 * wysokość gruntu (teren spłaszczony pod drogami). Ten sam obiekt działa
 * w workerze (geometria chunków) i na wątku głównym (pojazd, mapa, HUD).
 */
export interface World {
  readonly seed: number;
  readonly terrain: Terrain;
  readonly roads: RoadNetwork;
  readonly settlements: SettlementLayer;
  /** Trasy terenowe (gruntowe drogi leśne i górskie). */
  readonly trails: TrailLayer;
  /** Drogi sieci, ulice osad i trasy terenowe, które mogą przechodzić przez region (I, J). */
  roadsAround(I: number, J: number): RoadEdge[];
  /** Pole dróg dla chunku (cachowane). */
  fieldForChunk(cx: number, cz: number): RoadField;
  /** Końcowa wysokość gruntu w punkcie świata (dla siatki danego LOD; 0 = to, po czym się jeździ). */
  heightAt(x: number, z: number, lod?: number): number;
  /** Najbliższa droga w punkcie świata albo null (patrz RoadField.roadAt); y: wysokość pytającego (wybór poziomu). */
  roadAt(x: number, z: number, y?: number): RoadHit | null;
  /** Budynki osady (cachowane). */
  buildingsOf(s: Settlement): Building[];
  /** Budynki, których obrys może leżeć w promieniu r od (x, z). */
  buildingsNear(x: number, z: number, r: number): Building[];
  /** Gęstość lasu 0–1 (bez uwzględnienia dróg i osad); h: wysokość terenu, jeśli już znana. */
  forestAt(x: number, z: number, h?: number): number;
}

export function createWorld(seed: number, fieldCacheSize = 32): World {
  const terrain = createTerrain(seed);
  const roads = new RoadNetwork(terrain);
  const forestNoise = createFbm2D(subSeed(seed, 'forest'), { octaves: 3, frequency: 1 / 1100 });
  const forestAt = (x: number, z: number, h = terrain.heightAt(x, z)) => {
    if (h < WATER_LEVEL + 2.5 || h > 168) return 0;
    const n = forestNoise(x, z);
    // Wyżej las rzednie, a tuż nad wodą go nie ma.
    return smoothstep(-0.06, 0.22, n) * (1 - smoothstep(130, 168, h)) * smoothstep(WATER_LEVEL + 2.5, WATER_LEVEL + 8, h);
  };
  const settlements = new SettlementLayer(terrain, roads, (x, z) => forestAt(x, z));
  const trails = new TrailLayer(seed, terrain, roads, settlements, (x, z) => forestAt(x, z));
  const fields = new BoundedCache<string, RoadField>(fieldCacheSize);
  const windows = new BoundedCache<string, RoadEdge[]>(32);
  const buildings = new BoundedCache<string, Building[]>(256);

  const roadsAround = (I: number, J: number) =>
    windows.getOrCreate(`${I},${J}`, () => [
      ...roads.edgesAround(I, J),
      ...settlements.streetsAround(I, J),
      ...trails.around(I, J),
    ]);

  const fieldForChunk = (cx: number, cz: number) =>
    fields.getOrCreate(`${cx},${cz}`, () => {
      const I = Math.floor((cx * CHUNK_SIZE) / REGION_SIZE);
      const J = Math.floor((cz * CHUNK_SIZE) / REGION_SIZE);
      return new RoadField(cx * CHUNK_SIZE, cz * CHUNK_SIZE, CHUNK_SIZE, roadsAround(I, J), roads, settlements.yardsAround(I, J));
    });

  const world: World = {
    seed,
    terrain,
    roads,
    settlements,
    trails,
    roadsAround,
    fieldForChunk,
    heightAt(x, z, lod = 0) {
      const field = fieldForChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
      return field.heightAt(x, z, terrain.heightAt(x, z), lod);
    },
    roadAt(x, z, y) {
      return fieldForChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)).roadAt(x, z, y);
    },
    buildingsOf(s) {
      return buildings.getOrCreate(s.id, () => settlementBuildings(world, s));
    },
    buildingsNear(x, z, r) {
      const out: Building[] = [];
      for (const s of settlements.around(Math.floor(x / REGION_SIZE), Math.floor(z / REGION_SIZE))) {
        if (x + r < s.minX || x - r > s.maxX || z + r < s.minZ || z - r > s.maxZ) continue;
        for (const b of world.buildingsOf(s)) {
          const reach = r + 0.5 * Math.sqrt(b.w * b.w + b.d * b.d);
          const dx = b.x - x;
          const dz = b.z - z;
          if (dx * dx + dz * dz < reach * reach) out.push(b);
        }
      }
      return out;
    },
    forestAt,
  };
  return world;
}
