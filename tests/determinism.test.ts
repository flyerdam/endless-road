import { describe, expect, it } from 'vitest';
import { hash1, hash2, hash3, hashN, hashString, seedFromString, subSeed, toUnitFloat } from '../src/core/hash';
import { Rng } from '../src/core/prng';
import { createFbm2D, createRidged2D, simplex2 } from '../src/core/noise';
import { createTerrain } from '../src/world/terrain';

/** Odcisk palca próbek: kwantyzujemy, żeby snapshot nie zależał od formatowania floatów. */
function fingerprint(values: number[]): number {
  return hashN(0, ...values.map((v) => Math.round(v * 1e6)));
}

describe('hash', () => {
  it('jest deterministyczny', () => {
    expect(hash2(42, 10, -7)).toBe(hash2(42, 10, -7));
    expect(hash3(1, 2, 3, 4)).toBe(hash3(1, 2, 3, 4));
    expect(hashString('mazury')).toBe(hashString('mazury'));
  });

  it('zwraca uint32', () => {
    for (let i = -50; i < 50; i++) {
      const h = hash2(123, i, i * 7);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(2 ** 32);
    }
  });

  it('rozróżnia kolejność argumentów i seed', () => {
    expect(hash2(1, 3, 4)).not.toBe(hash2(1, 4, 3));
    expect(hash2(1, 3, 4)).not.toBe(hash2(2, 3, 4));
    expect(hash1(0, 0)).not.toBe(hash1(0, 1));
  });

  it('ma w przybliżeniu jednorodny rozkład', () => {
    const n = 100_000;
    let sum = 0;
    const buckets = new Array<number>(16).fill(0);
    for (let i = 0; i < n; i++) {
      const f = toUnitFloat(hash2(7, i, 0));
      sum += f;
      buckets[Math.floor(f * 16)]! += 1;
    }
    expect(sum / n).toBeCloseTo(0.5, 2);
    for (const b of buckets) expect(Math.abs(b - n / 16)).toBeLessThan(n / 16 * 0.05);
  });

  it('seed tekstowy ignoruje wielkość liter i spacje na brzegach', () => {
    expect(seedFromString('  Mazury ')).toBe(seedFromString('mazury'));
    expect(seedFromString('mazury')).not.toBe(seedFromString('bieszczady'));
  });

  it('warstwy dostają niezależne seedy', () => {
    expect(subSeed(1, 'terrain')).not.toBe(subSeed(1, 'roads'));
  });

  it('wartości są zamrożone (zmiana = nowa GENERATOR_VERSION)', () => {
    expect([
      hash1(0, 0),
      hash2(1, 2, 3),
      hash3(-1, 100, -100, 5),
      hashString('endless road'),
      seedFromString('mazury'),
    ]).toMatchSnapshot();
  });
});

describe('Rng', () => {
  it('ten sam seed daje ten sam ciąg', () => {
    const a = new Rng(2026);
    const b = new Rng(2026);
    for (let i = 0; i < 1000; i++) expect(a.nextUint32()).toBe(b.nextUint32());
  });

  it('sąsiednie seedy dają różne ciągi', () => {
    const a = new Rng(hash2(9, 0, 0));
    const b = new Rng(hash2(9, 1, 0));
    const seqA = Array.from({ length: 8 }, () => a.nextUint32());
    const seqB = Array.from({ length: 8 }, () => b.nextUint32());
    expect(seqA).not.toEqual(seqB);
  });

  it('float jest w [0, 1), a int obejmuje oba końce', () => {
    const rng = new Rng(5);
    const seen = new Set<number>();
    for (let i = 0; i < 10_000; i++) {
      const f = rng.float();
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      const k = rng.int(-2, 2);
      expect(k).toBeGreaterThanOrEqual(-2);
      expect(k).toBeLessThanOrEqual(2);
      seen.add(k);
    }
    expect([...seen].sort()).toEqual([-1, -2, 0, 1, 2].sort());
  });

  it('weighted respektuje zerowe wagi', () => {
    const rng = new Rng(11);
    for (let i = 0; i < 1000; i++) expect(rng.weighted(['a', 'b', 'c'], [1, 0, 1])).not.toBe('b');
  });

  it('ciąg jest zamrożony', () => {
    const rng = new Rng(12345);
    expect(Array.from({ length: 6 }, () => rng.nextUint32())).toMatchSnapshot();
  });
});

describe('szum', () => {
  it('jest deterministyczny i ma zakres ~[-1, 1]', () => {
    for (let i = 0; i < 5000; i++) {
      const x = (i * 0.37) % 50;
      const y = (i * 0.91) % 50;
      const v = simplex2(3, x, y);
      expect(v).toBe(simplex2(3, x, y));
      expect(v).toBeGreaterThanOrEqual(-1.0001);
      expect(v).toBeLessThanOrEqual(1.0001);
    }
  });

  it('jest ciągły', () => {
    for (let i = 0; i < 1000; i++) {
      const x = i * 0.173;
      const y = i * 0.071;
      expect(Math.abs(simplex2(1, x, y) - simplex2(1, x + 0.001, y))).toBeLessThan(0.02);
    }
  });

  it('różne seedy dają różny szum', () => {
    let diff = 0;
    for (let i = 0; i < 100; i++) diff += Math.abs(simplex2(1, i * 0.5, 0.3) - simplex2(2, i * 0.5, 0.3));
    expect(diff).toBeGreaterThan(5);
  });

  it('działa daleko od początku układu i na ujemnych współrzędnych', () => {
    for (const [x, y] of [
      [1e6 + 0.5, -1e6 + 0.25],
      [-123456.7, 98765.4],
      [5e7, 5e7],
    ] as const) {
      const v = simplex2(7, x, y);
      expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(v)).toBeLessThanOrEqual(1.0001);
    }
  });

  it('fBm i ridged są zamrożone', () => {
    const fbm = createFbm2D(99, { octaves: 5, frequency: 0.01 });
    const ridged = createRidged2D(99, { octaves: 4, frequency: 0.01 });
    const samples: number[] = [];
    for (let z = -5; z <= 5; z++) for (let x = -5; x <= 5; x++) samples.push(fbm(x * 37.5, z * 41.25), ridged(x * 37.5, z * 41.25));
    expect(fingerprint(samples)).toMatchSnapshot();
  });
});

describe('teren', () => {
  it('ten sam seed daje ten sam teren, inny seed inny', () => {
    const a = createTerrain(seedFromString('mazury'));
    const b = createTerrain(seedFromString('mazury'));
    const c = createTerrain(seedFromString('bieszczady'));
    const pa: number[] = [];
    const pb: number[] = [];
    const pc: number[] = [];
    for (let i = 0; i < 400; i++) {
      const x = (i % 20) * 173 - 1700;
      const z = Math.floor(i / 20) * 211 - 2100;
      pa.push(a.heightAt(x, z));
      pb.push(b.heightAt(x, z));
      pc.push(c.heightAt(x, z));
    }
    expect(pa).toEqual(pb);
    expect(pa).not.toEqual(pc);
  });

  it('wysokości są zamrożone', () => {
    const t = createTerrain(seedFromString('mazury'));
    const samples: number[] = [];
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) samples.push(t.heightAt(x * 250 - 2000, z * 250 - 2000));
    expect(fingerprint(samples)).toMatchSnapshot();
  });
});
