import { describe, expect, it } from 'vitest';
import { hashN, seedFromString } from '../src/core/hash';
import {
  buildChunkGeometry,
  CHUNK_SIZE,
  chunkHeightFn,
  LOD_RESOLUTION,
  sampleChunkHeights,
} from '../src/world/chunkGeometry';
import { REGION_SIZE } from '../src/world/constants';
import { createWorld } from '../src/world/world';

const world = createWorld(seedFromString('mazury'));

export function fingerprintBytes(positions: Float32Array, colors: Uint8Array): number {
  const words = new Int32Array(positions.buffer.slice(0));
  let h = hashN(0, words.length);
  for (let i = 0; i < words.length; i += 1024) h = hashN(h, ...words.subarray(i, i + 1024));
  for (let i = 0; i < colors.length; i += 1024) h = hashN(h, ...colors.subarray(i, i + 1024));
  return h;
}

/** Wysokości chunku liczone tak jak w workerze. */
function heights(cx: number, cz: number, res: number) {
  return sampleChunkHeights(chunkHeightFn(world, cx, cz, LOD_RESOLUTION.indexOf(res)), cx, cz, res);
}

/** Sprawdza, że chunk (cx, cz) ma te same wysokości na krawędziach co sąsiedzi E i S. */
function expectSeamless(cx: number, cz: number, res: number) {
  const n = res + 1;
  const a = heights(cx, cz, res);
  const east = heights(cx + 1, cz, res);
  const south = heights(cx, cz + 1, res);
  for (let k = 0; k < n; k++) {
    expect(a[k * n + res]).toBe(east[k * n + 0]);
    expect(a[res * n + k]).toBe(south[0 * n + k]);
  }
}

describe('siatka chunku', () => {
  it('sąsiedzi o tym samym LOD mają identyczne krawędzie (brak szwów)', () => {
    for (const res of LOD_RESOLUTION) expectSeamless(3, -2, res);
  });

  it('brak szwów także tam, gdzie przechodzi droga i na granicy regionów', () => {
    // Chunk ze środkiem drogi, oraz chunk na styku czterech regionów (16 chunków na region).
    const e = world.roads.edgesOfNode(0, 0)[0]!;
    const mid = Math.floor(e.count / 2);
    const cx = Math.floor(e.xs[mid]! / CHUNK_SIZE);
    const cz = Math.floor(e.zs[mid]! / CHUNK_SIZE);
    for (const res of LOD_RESOLUTION) {
      expectSeamless(cx, cz, res);
      expectSeamless(cx - 1, cz - 1, res);
      expectSeamless(15, 15, res);
      expectSeamless(-1, -1, res);
    }
  });

  it('wspólne węzły różnych LOD: z dala od dróg te same, przy drogach rzadszy LOD najwyżej niższy', () => {
    // „Przy drodze” to zasięg rdzenia drogi na LOD 2 (RoadField: krawędź jezdni z poboczem plus
    // przekątna oczka 16 m), czyli ok. 30 m od osi; próbki osi są co 5 m, stąd 35 m.
    const nearRoad = (x: number, z: number) =>
      world.roadAt(x, z) !== null ||
      world.roadsAround(Math.floor(x / REGION_SIZE), Math.floor(z / REGION_SIZE)).some((e) => {
        for (let k = 0; k < e.count; k++) if (Math.hypot(e.xs[k]! - x, e.zs[k]! - z) < 35) return true;
        return false;
      });
    for (const [cx, cz] of [
      [-5, 7],
      [3, -2],
    ] as const) {
      const fine = heights(cx, cz, 64);
      const coarse = sampleChunkHeights(chunkHeightFn(world, cx, cz, 2), cx, cz, 16);
      for (let j = 0; j <= 16; j++) {
        for (let i = 0; i <= 16; i++) {
          const x = cx * CHUNK_SIZE + i * 16;
          const z = cz * CHUNK_SIZE + j * 16;
          const c = coarse[j * 17 + i]!;
          const f = fine[j * 4 * 65 + i * 4]!;
          if (nearRoad(x, z)) expect(c).toBeLessThanOrEqual(f);
          else expect(c).toBe(f);
        }
      }
    }
  });

  it('ma oczekiwaną liczbę wierzchołków i współrzędne lokalne', () => {
    for (let lod = 0; lod < LOD_RESOLUTION.length; lod++) {
      const res = LOD_RESOLUTION[lod]!;
      const g = buildChunkGeometry(world, 1, 1, lod);
      expect(g.vertexCount).toBe((res * res * 2 + 4 * res * 2) * 3);
      expect(g.positions.length).toBe(g.vertexCount * 3);
      for (let i = 0; i < g.positions.length; i += 3) {
        expect(g.positions[i]).toBeGreaterThanOrEqual(0);
        expect(g.positions[i]).toBeLessThanOrEqual(CHUNK_SIZE);
        expect(Number.isFinite(g.positions[i + 1])).toBe(true);
      }
      expect(g.minY).toBeLessThan(g.maxY);
    }
  });

  it('trójkąty terenu są zwrócone w górę', () => {
    const g = buildChunkGeometry(world, 0, 0, 2);
    const res = LOD_RESOLUTION[2]!;
    const p = g.positions;
    for (let t = 0; t < res * res * 2; t++) {
      const o = t * 9;
      const e1x = p[o + 3]! - p[o]!;
      const e1z = p[o + 5]! - p[o + 2]!;
      const e2x = p[o + 6]! - p[o]!;
      const e2z = p[o + 8]! - p[o + 2]!;
      // Składowa y iloczynu wektorowego e1 × e2.
      expect(e1z * e2x - e1x * e2z).toBeGreaterThan(0);
    }
  });

  it('daleko od początku układu działa tak samo', () => {
    const g = buildChunkGeometry(world, 40_000, -39_000, 1);
    expect(g.positions.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('geometria jest deterministyczna i zamrożona', () => {
    const a = buildChunkGeometry(world, 2, -3, 1);
    const b = buildChunkGeometry(createWorld(seedFromString('mazury')), 2, -3, 1);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
    expect(fingerprintBytes(a.positions, a.colors)).toMatchSnapshot();
  });
});
