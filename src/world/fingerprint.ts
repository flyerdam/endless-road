import { hashN, seedFromString } from '../core/hash';
import { buildChunkGeometry } from './chunkGeometry';
import { buildObjectGeometry } from './objectGeometry';
import { buildRoadGeometry } from './roadGeometry';
import { createWorld } from './world';

/** Seed i chunki użyte do porównania światów między przeglądarkami. */
export const FINGERPRINT_SEED = 'mazury';
/**
 * Oczekiwany odcisk (hex) dla FINGERPRINT_SEED. Zmienia się tylko razem
 * z GENERATOR_VERSION, czyli przy świadomej zmianie generatora.
 */
export const EXPECTED_FINGERPRINT = '4bb4c712';
const CHUNKS: readonly [number, number, number][] = [
  [0, 0, 0],
  [3, -2, 0],
  [-7, 5, 1],
  [16, 16, 2],
  [-40, 31, 0],
];

function mix(h: number, data: ArrayLike<number>, asFloat: boolean): number {
  const words: number[] = [];
  for (let i = 0; i < data.length; i++) {
    // Pozycje porównujemy z dokładnością do 1 mm (bity float32 i tak są identyczne,
    // ale tak wynik jest czytelny także przy liczbach z różnych typów tablic).
    words.push(asFloat ? Math.round(data[i]! * 1000) : data[i]!);
    if (words.length === 1024) {
      h = hashN(h, ...words);
      words.length = 0;
    }
  }
  return words.length ? hashN(h, ...words) : h;
}

/**
 * Odcisk świata: hash geometrii terenu, dróg i obiektów kilku chunków.
 * Każda przeglądarka musi dać tę samą liczbę (test w tests/fingerprint.test.ts
 * zamraża ją w Node; strona ?check=determinism pokazuje ją w przeglądarce).
 */
export function worldFingerprint(seedText = FINGERPRINT_SEED): number {
  const world = createWorld(seedFromString(seedText));
  let h = 0;
  for (const [cx, cz, lod] of CHUNKS) {
    const t = buildChunkGeometry(world, cx, cz, lod);
    const r = buildRoadGeometry(world, cx, cz, lod);
    const o = buildObjectGeometry(world, cx, cz, lod);
    h = mix(h, t.positions, true);
    h = mix(h, t.colors, false);
    h = mix(h, r.positions, true);
    h = mix(h, o.mesh.positions, true);
    h = mix(h, o.footprints, true);
  }
  return h >>> 0;
}
