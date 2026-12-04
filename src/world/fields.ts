import { hashN, subSeed, toUnitFloat } from '../core/hash';
import { REGION_SIZE } from './constants';
import type { World } from './world';

/**
 * Pola uprawne: szachownica wąskich pasów (jak polskie pola „w kratkę”),
 * w blokach rozłożonych jak cegły w murze. Każdy blok ma własny kierunek
 * zagonów i ich szerokość, część bloków to łąki i ugory. Czy w danym miejscu
 * rzeczywiście widać pole, rozstrzyga terrainColor (las, stok, wysokość):
 * pola są tam, gdzie jest otwarta, płaska przestrzeń — a przy nich stoją
 * zagrody (settlements.ts). W miastach pól nie ma.
 */

/** Liczba rodzajów upraw (indeksy palety w terrainColors.ts). */
export const CROP_COUNT = 6;
const BLOCK = 280;
const BRICK_SHIFT = 140;

/** Funkcja (x, z) → rodzaj uprawy albo −1 dla chunku o narożniku (x0, z0). */
export function cropsForChunk(world: World, x0: number, z0: number, size: number): (x: number, z: number) => number {
  const seed = subSeed(world.seed, 'fields');
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);
  // Miasta (bez wsi) wycinają pola; margines na obrzeża.
  const towns = world.settlements
    .around(I, J)
    .filter((s) => s.tier !== null && s.tier !== 'village')
    .filter((s) => s.x + s.radius * 1.1 > x0 && s.x - s.radius * 1.1 < x0 + size && s.z + s.radius * 1.1 > z0 && s.z - s.radius * 1.1 < z0 + size);
  return (x, z) => {
    for (const s of towns) {
      const dx = x - s.x;
      const dz = z - s.z;
      if (dx * dx + dz * dz < s.radius * s.radius * 1.1) return -1;
    }
    const bj = Math.floor(z / BLOCK);
    const shift = toUnitFloat(hashN(seed, bj, 1)) * BRICK_SHIFT;
    const bi = Math.floor((x + shift) / BLOCK);
    if (toUnitFloat(hashN(seed, bi, bj, 2)) < 0.22) return -1;
    let a = toUnitFloat(hashN(seed, bi, bj, 3)) - 0.5;
    let b = toUnitFloat(hashN(seed, bi, bj, 4)) - 0.5;
    const l = Math.sqrt(a * a + b * b) || 1;
    a /= l;
    b /= l;
    const width = 16 + 26 * toUnitFloat(hashN(seed, bi, bj, 5));
    const k = Math.floor((x * a + z * b) / width);
    const c = Math.floor(toUnitFloat(hashN(seed, bi, bj, k, 6)) * (CROP_COUNT + 1)) - 1;
    return c;
  };
}
