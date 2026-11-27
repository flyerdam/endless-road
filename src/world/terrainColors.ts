import { WATER_LEVEL } from './terrain';

export type Rgb = readonly [number, number, number];

// Paleta low-poly (0–255).
const SAND: Rgb = [216, 201, 154];
const GRASS: Rgb = [143, 179, 90];
const MEADOW: Rgb = [111, 154, 69];
const FOREST: Rgb = [79, 122, 58];
const FOREST_FLOOR: Rgb = [70, 106, 52];
const ROCK: Rgb = [138, 132, 120];
const SNOW: Rgb = [241, 243, 242];

/**
 * Kolor terenu na podstawie wysokości (m) i nachylenia (przyrost wysokości
 * na metr). Czysta funkcja bez Three.js, więc działa w workerze.
 */
export function terrainColor(height: number, slope: number, forest = 0): Rgb {
  if (height < WATER_LEVEL + 2) return SAND;
  if (slope > 0.9 || height > 170) return height > 210 ? SNOW : ROCK;
  if (forest > 0.4) return FOREST_FLOOR;
  if (height < 30) return GRASS;
  if (height < 70) return MEADOW;
  return FOREST;
}
