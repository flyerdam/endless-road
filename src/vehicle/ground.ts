import { meshHeightAt } from '../world/chunkGeometry';
import type { RoadHit } from '../world/roadField';
import { ROAD_SURFACE_OFFSET } from '../world/roadProfile';
import { WATER_LEVEL } from '../world/terrain';
import type { World } from '../world/world';
import type { SurfaceKind } from './specs';

export interface GroundSample {
  /** Wysokość powierzchni, na której stoi koło. */
  y: number;
  surface: SurfaceKind;
}

/**
 * Obrys przeszkody: środek, osie (jednostkowe), wymiary wzdłuż nich i zakres
 * wysokości. Zerowe osie oznaczają okrąg o średnicy w (np. wyspa ronda).
 */
export interface Footprint {
  x: number;
  z: number;
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  w: number;
  d: number;
  /** Dół i góra przeszkody (y): pojazd nad nią (na wiadukcie) albo głęboko pod nią jej nie dotyka. */
  base: number;
  top: number;
}

/** To, co pojazd wie o świecie: powierzchnia pod kołem i najbliższa droga. */
export interface Ground {
  /** y: obecna wysokość pojazdu (wybór poziomu na wiaduktach). */
  sample(x: number, z: number, y?: number): GroundSample;
  road(x: number, z: number, y?: number): RoadHit | null;
  /** Budynki w pobliżu (kolizje); opcjonalne. */
  buildings?(x: number, z: number, r: number): Footprint[];
}

/** Na takiej głębokości pod lustrem wody pojazd „brodzi” zamiast tonąć. */
export const WADE_DEPTH = 0.8;

/**
 * Grunt z prawdziwego świata: jezdnia, siatka terenu najbliższego LOD i woda.
 * buildings: skąd brać obrysy budynków (domyślnie liczone ze świata; w grze
 * podajemy gotowe obrysy z wczytanych chunków, żeby nie liczyć ich drugi raz).
 */
export function worldGround(
  world: World,
  buildings: (x: number, z: number, r: number) => Footprint[] = (x, z, r) => world.buildingsNear(x, z, r).map((b) => ({ ...b, top: b.floor + b.walls + b.roof })),
): Ground {
  return {
    sample(x, z, y) {
      const hit = world.roadAt(x, z, y);
      if (hit && hit.inside >= 0) return { y: hit.y + ROAD_SURFACE_OFFSET, surface: hit.puddle ? 'puddle' : hit.dirt ? 'dirt' : 'asphalt' };
      // W tunelu (ściany przy krawędzi jezdni) nad głową jest góra, a nie grunt pod kołami.
      if (hit && hit.tunnel && hit.inside > -3) return { y: hit.y + ROAD_SURFACE_OFFSET, surface: 'asphalt' };
      const h = meshHeightAt(world.heightAt, x, z);
      if (h < WATER_LEVEL - WADE_DEPTH) return { y: WATER_LEVEL - WADE_DEPTH, surface: 'water' };
      return { y: h, surface: 'grass' };
    },
    road: (x, z, y) => world.roadAt(x, z, y),
    buildings,
  };
}
