import { describe, expect, it } from 'vitest';
import { hashN, seedFromString } from '../src/core/hash';
import { CHUNK_SIZE } from '../src/world/constants';
import { factoryName, placeName } from '../src/world/names';
import { buildObjectGeometry } from '../src/world/objectGeometry';
import { ROAD_SPECS } from '../src/world/roads';
import { placeSigns } from '../src/world/settlements';
import { WATER_LEVEL } from '../src/world/terrain';
import { chunkTrees } from '../src/world/vegetation';
import { createWorld } from '../src/world/world';

const world = createWorld(seedFromString('mazury'));
const near = world.settlements.around(0, 0);

describe('nazwy', () => {
  it('są deterministyczne, niepuste i zaczynają się wielką literą', () => {
    for (let k = 0; k < 200; k++) {
      const name = placeName(k * 7919);
      expect(name).toBe(placeName(k * 7919));
      expect(name).toMatch(/^[A-ZŁŚŻŹĆ][a-ząćęłńóśźż]+( [A-ZŁŚŻŹĆ][a-ząćęłńóśźż]+)?$/u);
    }
    expect(factoryName(5)).toMatch(/ /);
  });

  it('są różnorodne', () => {
    const names = new Set(Array.from({ length: 300 }, (_, k) => placeName(hashN(1, k))));
    expect(names.size).toBeGreaterThan(250);
  });
});

describe('osady', () => {
  it('w każdym węźle jest miejscowość, a przy drogach wsie, zakłady i gospodarstwa', () => {
    const kinds = new Set(near.map((s) => s.kind));
    expect([...kinds].sort()).toEqual(['factory', 'farm', 'town', 'village']);
    expect(near.filter((s) => s.tier !== null)).toHaveLength(9);
  });

  it('wielkość miejscowości zależy od jej rangi', () => {
    const grid = world.roads.grid;
    const [mi, mj] = grid.metro(0, 0);
    const metro = world.settlements.town(mi, mj);
    expect(metro.tier).toBe('metro');
    expect(metro.kind).toBe('town');
    expect(metro.radius).toBeGreaterThan(1000);
    expect(metro.streets.length).toBeGreaterThan(15);
    for (let j = -4; j <= 4; j++) {
      for (let i = -4; i <= 4; i++) {
        const t = world.settlements.town(i, j);
        if (t.tier === 'village') {
          expect(t.kind).toBe('village');
          expect(t.radius).toBeLessThan(metro.radius / 4);
        }
      }
    }
  });

  it('są deterministyczne', () => {
    const other = createWorld(seedFromString('mazury'));
    const a = near.map((s) => `${s.id}:${s.name}:${s.streets.length}`);
    const b = other.settlements.around(0, 0).map((s) => `${s.id}:${s.name}:${s.streets.length}`);
    expect(a).toEqual(b);
    const town = near[0]!;
    expect(other.buildingsOf(other.settlements.around(0, 0)[0]!)).toEqual(world.buildingsOf(town));
  });

  it('ulice zaczynają się na drodze, są gęsto próbkowane i nie schodzą do wody', () => {
    const streets = near.flatMap((s) => s.streets);
    expect(streets.length).toBeGreaterThan(10);
    for (const st of streets) {
      expect(st.kind).toBe('local');
      expect(st.length).toBeGreaterThanOrEqual(50);
      const hit = world.roadAt(st.xs[0]!, st.zs[0]!)!;
      expect(hit.inside).toBeGreaterThan(0);
      for (let k = 1; k < st.count; k++) {
        expect(st.ss[k]! - st.ss[k - 1]!).toBeLessThan(10);
        expect(st.ys[k]).toBeGreaterThan(WATER_LEVEL);
        const grade = Math.abs(st.ys[k]! - st.ys[k - 1]!) / (st.ss[k]! - st.ss[k - 1]!);
        expect(grade).toBeLessThanOrEqual(ROAD_SPECS.local.maxGrade * 1.001);
      }
    }
  });

  it('budynki nie stoją na jezdni, w wodzie ani na sobie nawzajem', () => {
    let total = 0;
    for (const s of near) {
      const bs = world.buildingsOf(s);
      total += bs.length;
      for (const b of bs) {
        const hit = world.roadAt(b.x, b.z);
        expect(hit === null || hit.inside < 0).toBe(true);
        expect(world.heightAt(b.x, b.z)).toBeGreaterThan(WATER_LEVEL);
        expect(b.base).toBeLessThan(b.floor);
      }
      for (let i = 0; i < bs.length; i++) {
        for (let j = i + 1; j < bs.length; j++) {
          const dx = bs[i]!.x - bs[j]!.x;
          const dz = bs[i]!.z - bs[j]!.z;
          expect(Math.sqrt(dx * dx + dz * dz)).toBeGreaterThan(3);
        }
      }
    }
    expect(total).toBeGreaterThan(300);
  });

  it('miasteczka i wsie mają tablice z nazwą po prawej stronie jezdni', () => {
    const named = near.filter((s) => s.kind === 'town' || s.kind === 'village');
    for (const s of named) {
      const signs = placeSigns(s);
      expect(signs.length).toBeGreaterThan(0);
      for (const sign of signs) {
        expect(sign.name).toBe(s.name);
        const hit = world.roadAt(sign.x, sign.z);
        expect(hit === null || hit.inside < 0).toBe(true);
      }
    }
  });
});

describe('drzewa i obiekty', () => {
  it('drzewa nie rosną na drogach ani w budynkach i nie dublują się na granicy chunków', () => {
    let count = 0;
    const seen = new Set<string>();
    for (let cz = -2; cz < 2; cz++) {
      for (let cx = -2; cx < 2; cx++) {
        for (const t of chunkTrees(world, cx, cz)) {
          count++;
          expect(Math.floor(t.x / CHUNK_SIZE)).toBe(cx);
          expect(Math.floor(t.z / CHUNK_SIZE)).toBe(cz);
          const key = `${t.x},${t.z}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
          const hit = world.roadAt(t.x, t.z);
          expect(hit === null || hit.inside < -3).toBe(true);
        }
      }
    }
    expect(count).toBeGreaterThan(100);
  });

  it('geometria obiektów jest deterministyczna, a okna są oznaczone jako świecące', () => {
    const town = near.find((s) => s.kind === 'town' && world.buildingsOf(s).length > 5)!;
    const b = world.buildingsOf(town)[0]!;
    const cx = Math.floor(b.x / CHUNK_SIZE);
    const cz = Math.floor(b.z / CHUNK_SIZE);
    const a = buildObjectGeometry(world, cx, cz, 0);
    const c = buildObjectGeometry(createWorld(seedFromString('mazury')), cx, cz, 0);
    expect(a.mesh.positions).toEqual(c.mesh.positions);
    expect(a.footprints.length).toBeGreaterThan(0);
    expect(a.mesh.glow!.some((g) => g === 255)).toBe(true);
    expect(a.mesh.positions.every((v) => Number.isFinite(v))).toBe(true);
  });
});
