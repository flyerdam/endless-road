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
      expect(st.length).toBeGreaterThanOrEqual(30);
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

describe('ulice miast (generator siatki)', () => {
  const grid = world.roads.grid;
  const [mi, mj] = grid.metro(0, 0);
  const metro = world.settlements.town(mi, mj);
  const network = world.roads.edgesAround(mi, mj, 3).filter((e) => e.kind !== 'local');
  const distToEdge = (e: (typeof network)[number], x: number, z: number) => {
    let best = Infinity;
    for (let k = 0; k < e.count - 1; k++) {
      const ax = e.xs[k]!;
      const az = e.zs[k]!;
      const dx = e.xs[k + 1]! - ax;
      const dz = e.zs[k + 1]! - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
    }
    return best;
  };

  it('duże miasto ma gęstą sieć ulic i rynek', () => {
    const km = metro.streets.reduce((sum, st) => sum + st.length, 0) / 1000;
    expect(km).toBeGreaterThan(15);
    expect(metro.square).not.toBeNull();
    const towns = [];
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) towns.push(world.settlements.town(i, j));
    const smaller = towns.filter((t) => t.tier === 'town');
    expect(smaller.length).toBeGreaterThan(0);
    for (const t of smaller) expect(t.streets.reduce((sum, st) => sum + st.length, 0) / 1000).toBeLessThan(km / 2);
  });

  it('ulice nie dochodzą do autostrad', () => {
    const highways = network.filter((e) => e.kind === 'highway');
    for (const st of metro.streets) {
      for (let k = 0; k < st.count; k += 3) {
        for (const h of highways) {
          expect(distToEdge(h, st.xs[k]!, st.zs[k]!), st.id).toBeGreaterThan(ROAD_SPECS.highway.halfWidth + ROAD_SPECS.local.halfWidth);
        }
      }
    }
  });

  it('na skrzyżowaniach ulic jezdnie leżą na tej samej wysokości, a nachylenie mieści się w limicie', () => {
    const at = new Map<string, number>();
    let shared = 0;
    for (const st of metro.streets) {
      for (let k = 0; k < st.count; k++) {
        const key = `${st.xs[k]!.toFixed(3)},${st.zs[k]!.toFixed(3)}`;
        const y = at.get(key);
        if (y === undefined) at.set(key, st.ys[k]!);
        else {
          shared++;
          expect(Math.abs(y - st.ys[k]!)).toBeLessThan(1e-6);
        }
        if (k > 0) {
          const grade = Math.abs(st.ys[k]! - st.ys[k - 1]!) / (st.ss[k]! - st.ss[k - 1]!);
          expect(grade).toBeLessThanOrEqual(ROAD_SPECS.local.maxGrade * 1.001);
        }
      }
    }
    expect(shared).toBeGreaterThan(20);
  });

  it('wlot ulicy przy drodze jest płaski na wysokości tej drogi (bez progu na krawędzi jezdni)', () => {
    let checked = 0;
    for (const st of metro.streets) {
      if (st.trimA <= 0 || st.length < 80) continue;
      checked++;
      for (let k = 0; k < st.count && st.ss[k]! <= st.trimA + 5; k++) expect(Math.abs(st.ys[k]! - st.ys[0]!), st.id).toBeLessThan(0.05);
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('każda ulica jest połączona z siecią dróg', () => {
    const node = grid.node(mi, mj);
    const owners = new Map<string, number[]>();
    metro.streets.forEach((st, i) => {
      for (let k = 0; k < st.count; k++) {
        const key = `${st.xs[k]!.toFixed(3)},${st.zs[k]!.toFixed(3)}`;
        const list = owners.get(key) ?? [];
        list.push(i);
        owners.set(key, list);
      }
    });
    const reached = new Set<number>();
    const queue: number[] = [];
    metro.streets.forEach((st, i) => {
      const ends = [
        [st.xs[0]!, st.zs[0]!],
        [st.xs[st.count - 1]!, st.zs[st.count - 1]!],
      ] as const;
      const rooted = ends.some(([x, z]) => Math.hypot(x - node.x, z - node.z) < 1 || network.some((e) => distToEdge(e, x, z) < 0.5));
      if (rooted) {
        reached.add(i);
        queue.push(i);
      }
    });
    while (queue.length) {
      const i = queue.shift()!;
      const st = metro.streets[i]!;
      for (let k = 0; k < st.count; k++) {
        for (const o of owners.get(`${st.xs[k]!.toFixed(3)},${st.zs[k]!.toFixed(3)}`) ?? []) {
          if (!reached.has(o)) {
            reached.add(o);
            queue.push(o);
          }
        }
      }
    }
    expect(reached.size).toBe(metro.streets.length);
  });

  it('zabudowa zależy od strefy: kamienice w centrum, domy na obrzeżach, hale w strefie przemysłowej', () => {
    const buildings = world.buildingsOf(metro);
    const share = (pred: (d: number) => boolean, type: string) => {
      const inZone = buildings.filter((b) => pred(Math.hypot(b.x - metro.x, b.z - metro.z) / metro.radius));
      return inZone.filter((b) => b.type === type).length / Math.max(1, inZone.length);
    };
    expect(share((d) => d < 0.25, 'tenement')).toBeGreaterThan(0.3);
    expect(share((d) => d > 0.7, 'house')).toBeGreaterThan(0.3);
    expect(share((d) => d < 0.25, 'house')).toBeLessThan(0.1);
    if (metro.industry.length) expect(buildings.some((b) => b.type === 'hall')).toBe(true);
    // Na rynku stoi tylko ratusz.
    const sq = metro.square!;
    const cx = sq.reduce((s, p) => s + p[0], 0) / 4;
    const cz = sq.reduce((s, p) => s + p[1], 0) / 4;
    const onSquare = buildings.filter((b) => Math.hypot(b.x - cx, b.z - cz) < 20);
    expect(onSquare.length).toBeLessThanOrEqual(1);
  });
});
