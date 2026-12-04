import { hashN, seedFromString } from '../core/hash';
import { buildChunkGeometry } from './chunkGeometry';
import { CHUNK_SIZE, REGION_SIZE } from './constants';
import { buildObjectGeometry } from './objectGeometry';
import { buildRoadGeometry } from './roadGeometry';
import { createWorld } from './world';

/** Seed i chunki użyte do porównania światów między przeglądarkami. */
export const FINGERPRINT_SEED = 'mazury';
/**
 * Oczekiwany odcisk (hex) dla FINGERPRINT_SEED. Zmienia się tylko razem
 * z GENERATOR_VERSION, czyli przy świadomej zmianie generatora.
 */
export const EXPECTED_FINGERPRINT = '1d842239';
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
  // Graf sieci dróg: klasy połączeń węzłów w oknie wokół (0, 0).
  const grid = world.roads.grid;
  const KIND = { highway: 1, national: 2, regional: 3 } as const;
  for (let j = -4; j <= 4; j++) {
    for (let i = -4; i <= 4; i++) {
      const tier = grid.tier(i, j);
      h = hashN(h, i, j, tier === 'metro' ? 4 : tier === 'city' ? 3 : tier === 'town' ? 2 : 1, ...grid.links(i, j).flatMap((l) => [l.i, l.j, KIND[l.kind]]));
    }
  }
  // Oprócz stałych chunków także te, w których na pewno są drogi i zabudowa:
  // duże miasto, środek autostrady wychodzącej z niego i węzeł (0, 0).
  const [mi, mj] = grid.metro(0, 0);
  const metro = grid.node(mi, mj);
  const highway = world.roads.edgesOfNode(mi, mj).find((e) => e.kind === 'highway');
  const node0 = grid.node(0, 0);
  const chunkOf = (x: number, z: number): [number, number, number] => [Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE), 0];
  const chunks = [...CHUNKS, chunkOf(metro.x, metro.z), chunkOf(node0.x, node0.z)];
  if (highway) {
    const k = Math.floor(highway.count / 2);
    chunks.push(chunkOf(highway.xs[k]!, highway.zs[k]!));
  }
  // Środek pierwszej trasy terenowej z okolicy węzła (0, 0): trasy też muszą wyjść wszędzie tak samo.
  const trail = world.roadsAround(Math.floor(node0.x / REGION_SIZE), Math.floor(node0.z / REGION_SIZE)).find((e) => e.id.startsWith('trail:'));
  if (trail) {
    const k = Math.floor(trail.count / 2);
    chunks.push(chunkOf(trail.xs[k]!, trail.zs[k]!));
  }
  for (const [cx, cz, lod] of chunks) {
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
