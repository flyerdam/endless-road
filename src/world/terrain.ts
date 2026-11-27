import { subSeed } from '../core/hash';
import { smoothstep } from '../core/math';
import { createFbm2D, createRidged2D } from '../core/noise';

/** Poziom wody w metrach. Wszystko poniżej to jezioro. */
export const WATER_LEVEL = 0;

export interface Terrain {
  /** Seed świata, z którego powstał teren. */
  readonly seed: number;
  /** Wysokość terenu w metrach w punkcie (x, z) świata. */
  heightAt(x: number, z: number): number;
}

/**
 * Wstępna wersja terenu (M1/M2): niziny, pagórki, pasma górskie i jeziora.
 * Drogi będą go później spłaszczać (M3).
 */
export function createTerrain(worldSeed: number): Terrain {
  const continent = createFbm2D(subSeed(worldSeed, 'terrain.continent'), { octaves: 3, frequency: 1 / 6000 });
  const hills = createFbm2D(subSeed(worldSeed, 'terrain.hills'), { octaves: 4, frequency: 1 / 650 });
  const mountainMask = createFbm2D(subSeed(worldSeed, 'terrain.mountainMask'), { octaves: 2, frequency: 1 / 9000 });
  const mountains = createRidged2D(subSeed(worldSeed, 'terrain.mountains'), { octaves: 5, frequency: 1 / 2500 });
  const detail = createFbm2D(subSeed(worldSeed, 'terrain.detail'), { octaves: 2, frequency: 1 / 160 });

  return {
    seed: worldSeed,
    heightAt(x, z) {
      const c = continent(x, z);
      const m = smoothstep(0.05, 0.5, mountainMask(x, z));
      return 22 + c * 35 + hills(x, z) * 30 + m * mountains(x, z) * 240 + detail(x, z) * 4;
    },
  };
}
