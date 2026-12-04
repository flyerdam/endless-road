import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { REGION_SIZE } from '../src/world/constants';
import { DIRT_HALF_WIDTH, samplePoint, type RoadEdge } from '../src/world/roads';
import { createWorld } from '../src/world/world';

/** Okno 2 × 2 regionów (64 km²) świata „polska”. */
const CELLS: readonly [number, number][] = [
  [4, 5],
  [5, 5],
  [4, 6],
  [5, 6],
];

describe('trasy terenowe (polska)', () => {
  const w = createWorld(seedFromString('polska'));
  const cells = CELLS.map(([I, J]) => ({ I, J, trails: w.trails.cell(I, J) }));
  const trails = cells.flatMap((c) => c.trails);

  it('tworzą gęstą sieć: co najmniej 0,5 km tras na km², także odgałęzienia od tras', () => {
    const km = trails.reduce((sum, t) => sum + t.length, 0) / 1000;
    const area = (CELLS.length * REGION_SIZE * REGION_SIZE) / 1e6;
    expect(km / area).toBeGreaterThan(0.5);
    expect(trails.filter((t) => t.capA?.edge.id.startsWith('trail:')).length).toBeGreaterThan(10);
  });

  it('są gruntowe i co najmniej 240 m długie', () => {
    for (const t of trails) {
      expect(t.surface, t.id).toBe('dirt');
      expect(t.length, t.id).toBeGreaterThanOrEqual(240);
    }
  });

  it('magistrale przecinają pustki: długie, część dojeżdża do drogi po drugiej stronie', () => {
    const trunks = [...new Map(trails.filter((t) => t.id.startsWith('trail:M')).map((t) => [t.id, t])).values()];
    expect(trunks.length).toBeGreaterThan(5);
    const linked = trunks.filter((t) => t.capB);
    expect(linked.length).toBeGreaterThan(3);
    expect(Math.max(...linked.map((t) => t.length))).toBeGreaterThan(2500);
    for (const t of linked) {
      const end = t.capB!.edge;
      expect(end.kind === 'regional' || end.kind === 'national' || end.id.startsWith('trail:M'), `${t.id} → ${end.id}`).toBe(true);
    }
  });

  it('odchodzą z pobocza drogi regionalnej, krajowej, magistrali albo innej trasy regionu', () => {
    for (const { I, J, trails: own } of cells) {
      for (const t of own) {
        const host = t.capA!.edge;
        const ok = host.kind === 'regional' || host.kind === 'national' || own.includes(host);
        expect(ok, `${t.id} ← ${host.id}`).toBe(true);
        expect(t.id.startsWith(`trail:${I},${J}:`) || t.id.startsWith('trail:M'), t.id).toBe(true);
      }
    }
  });

  it('nie wychodzą poza swoją komórkę: trasy regionu poza region, magistrale poza 2 × 2 regiony', () => {
    for (const { I, J, trails: own } of cells) {
      for (const t of own) {
        const trunk = t.id.startsWith('trail:M');
        const size = trunk ? 2 * REGION_SIZE : REGION_SIZE;
        const x0 = trunk ? Math.floor(I / 2) * size : I * size;
        const z0 = trunk ? Math.floor(J / 2) * size : J * size;
        expect(t.minX, t.id).toBeGreaterThan(x0 + 20);
        expect(t.maxX, t.id).toBeLessThan(x0 + size - 20);
        expect(t.minZ, t.id).toBeGreaterThan(z0 + 20);
        expect(t.maxZ, t.id).toBeLessThan(z0 + size - 20);
      }
    }
  });

  it('trasy trzymają odstęp od siebie (poza wylotem i wjazdem na inną trasę)', () => {
    const minDist = (a: RoadEdge, b: RoadEdge): number => {
      let d2 = Infinity;
      for (let i = 0; i < b.count; i++) {
        // Wylot odgałęzienia i wjazd magistrali leżą przy drugiej trasie z założenia.
        if (b.capA?.edge === a && b.ss[i]! < 80) continue;
        if (b.capB?.edge === a && b.ss[i]! > b.length - 80) continue;
        const x = b.xs[i]!;
        const z = b.zs[i]!;
        if (x < a.minX - 50 || x > a.maxX + 50 || z < a.minZ - 50 || z > a.maxZ + 50) continue;
        for (let k = 0; k < a.count; k++) {
          const dx = a.xs[k]! - x;
          const dz = a.zs[k]! - z;
          d2 = Math.min(d2, dx * dx + dz * dz);
        }
      }
      return Math.sqrt(d2);
    };
    for (const { trails: own } of cells) {
      for (let i = 0; i < own.length; i++) {
        for (let j = i + 1; j < own.length; j++) {
          const a = own[i]!;
          const b = own[j]!;
          // Trasa, od której b odchodzi albo na którą wjeżdża, jest zawsze wcześniej na liście
          // (magistrale przed trasami regionu, każda trasa po swoim rodzicu).
          expect(minDist(a, b), `${a.id} / ${b.id}`).toBeGreaterThan(35);
        }
      }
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

  it('wynik nie zależy od kolejności liczenia (ten sam seed, inna kolejność komórek)', () => {
    const again = createWorld(seedFromString('polska'));
    // Najpierw okno sąsiada (liczy też komórki wokół), potem komórki w odwrotnej kolejności.
    again.roadsAround(6, 7);
    const reversed = [...CELLS].reverse().flatMap(([I, J]) => again.trails.cell(I, J));
    const key = (t: RoadEdge) => [t.id, t.count, t.length, t.ys[t.count - 1]];
    expect(reversed.map(key).sort()).toEqual(trails.map(key).sort());
  });

  it('warmup liczy po kawałku to samo co bezpośrednie zapytanie', () => {
    const lazy = createWorld(seedFromString('polska'));
    const q: (() => void)[] = [];
    lazy.trails.warmup(4, 5, q);
    for (const task of q) task();
    const key = (t: RoadEdge) => [t.id, t.count, t.length];
    expect(lazy.trails.cell(5, 6).map(key)).toEqual(w.trails.cell(5, 6).map(key));
  });

  it('mają kałuże: mieszczą się na jezdni, a fizyka widzi je pod kołem', () => {
    const all = trails.flatMap((t) => (t.puddles ?? []).map((p) => ({ t, p })));
    expect(all.length).toBeGreaterThan(20);
    for (const { t, p } of all.slice(0, 40)) {
      expect(Math.abs(p.offset) + p.width, t.id).toBeLessThanOrEqual(DIRT_HALF_WIDTH);
      const q = samplePoint(t, p.s);
      const hit = w.roadAt(q.x - q.tz * p.offset, q.z + q.tx * p.offset, q.y);
      expect(hit?.puddle, `${t.id} s=${p.s.toFixed(0)}`).toBe(true);
    }
  });

  it('roadsAround zawiera trasy okolicznych komórek', () => {
    const ids = new Set(w.roadsAround(4, 5).map((e) => e.id));
    for (const t of w.trails.cell(4, 5)) expect(ids.has(t.id), t.id).toBe(true);
  });
});
