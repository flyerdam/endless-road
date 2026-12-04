import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import type { RoadEdge } from '../src/world/roads';
import { createWorld, type World } from '../src/world/world';

/** Trasy terenowe w oknie regionów (bez pozostałych dróg). */
function trailsIn(w: World, I0: number, J0: number, I1: number, J1: number): RoadEdge[] {
  const seen = new Map<string, RoadEdge>();
  for (let J = J0; J <= J1; J++) {
    for (let I = I0; I <= I1; I++) {
      for (const e of w.roadsAround(I, J)) if (e.id.startsWith('trail:')) seen.set(e.id, e);
    }
  }
  return [...seen.values()];
}

describe('trasy terenowe (polska)', () => {
  const w = createWorld(seedFromString('polska'));
  const trails = trailsIn(w, 4, 5, 8, 8);

  it('istnieją, są gruntowe i co najmniej 700 m długie', () => {
    expect(trails.length).toBeGreaterThan(3);
    for (const t of trails) {
      expect(t.surface, t.id).toBe('dirt');
      expect(t.length, t.id).toBeGreaterThanOrEqual(675);
    }
  });

  it('odchodzą z pobocza drogi regionalnej albo krajowej', () => {
    for (const t of trails) {
      const host = t.capA?.edge;
      expect(host?.kind === 'regional' || host?.kind === 'national', t.id).toBe(true);
      expect(t.id, t.id).toBe(`trail:${host!.id}`);
    }
  });

  it('nachylenie nie przekracza 20%', () => {
    for (const t of trails) {
      for (let k = 0; k + 1 < t.count; k++) {
        const run = t.ss[k + 1]! - t.ss[k]!;
        if (run <= 0) continue;
        const grade = Math.abs(t.ys[k + 1]! - t.ys[k]!) / run;
        expect(grade, `${t.id} k=${k}`).toBeLessThanOrEqual(0.2 + 1e-6);
      }
    }
  });

  it('ten sam seed daje te same trasy', () => {
    const again = trailsIn(createWorld(seedFromString('polska')), 4, 5, 8, 8);
    expect(again.map((t) => [t.id, t.count, t.length])).toEqual(trails.map((t) => [t.id, t.count, t.length]));
  });
});
