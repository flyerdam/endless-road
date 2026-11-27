/** Bok chunku (jednostki streamingu i geometrii) w metrach. */
export const CHUNK_SIZE = 256;

/**
 * Bok komórki regionu w metrach. W każdej komórce leży jeden węzeł sieci
 * dróg (przyszłe miasto lub miasteczko). Wielokrotność CHUNK_SIZE, więc
 * chunk nigdy nie leży na dwóch regionach.
 */
/** Liczba komórek siatki terenu na bok chunku dla każdego poziomu LOD (0 = najdokładniejszy). */
export const LOD_RESOLUTION: readonly number[] = [64, 32, 16];

export const REGION_SIZE = 4096;
