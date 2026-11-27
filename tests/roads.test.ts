import { describe, expect, it } from 'vitest';
import { hashN, seedFromString } from '../src/core/hash';
import { CHUNK_SIZE, REGION_SIZE } from '../src/world/constants';
import { MIN_ROAD_Y } from '../src/world/regions';
import { meshHeightAt } from '../src/world/chunkGeometry';
import { buildRoadGeometry } from '../src/world/roadGeometry';
import { ROAD_SPECS, SAMPLE_SPACING } from '../src/world/roads';
import { createWorld } from '../src/world/world';

const world = createWorld(seedFromString('mazury'));
const grid = world.roads.grid;
const key = (i: number, j: number) => `${i},${j}`;

describe('sieć regionów', () => {
  it('połączenia są symetryczne', () => {
    for (let j = -15; j <= 15; j++) {
      for (let i = -15; i <= 15; i++) {
        for (const l of grid.links(i, j)) {
          const back = grid.links(l.i, l.j).find((b) => b.i === i && b.j === j);
          expect(back, `${i},${j} → ${l.i},${l.j}`).toBeDefined();
          expect(back!.kind).toBe(l.kind);
        }
      }
    }
  });

  it('każdy węzeł ma co najmniej jedno połączenie', () => {
    for (let j = -20; j <= 20; j++) for (let i = -20; i <= 20; i++) expect(grid.links(i, j).length).toBeGreaterThan(0);
  });

  it('sieć jest spójna: z każdego węzła da się dojechać do każdego innego', () => {
    // BFS po większym oknie, sprawdzamy węzły wewnętrznego okna 20 × 20.
    const LIMIT = 30;
    const start = key(0, 0);
    const seen = new Set([start]);
    const queue: [number, number][] = [[0, 0]];
    while (queue.length) {
      const [i, j] = queue.shift()!;
      for (const l of grid.links(i, j)) {
        if (Math.abs(l.i) > LIMIT || Math.abs(l.j) > LIMIT) continue;
        const k = key(l.i, l.j);
        if (!seen.has(k)) {
          seen.add(k);
          queue.push([l.i, l.j]);
        }
      }
    }
    for (let j = -10; j < 10; j++) for (let i = -10; i < 10; i++) expect(seen.has(key(i, j)), key(i, j)).toBe(true);
  });

  it('w każdym paśmie 6 wierszy i 5 kolumn jest autostrada', () => {
    for (let s = -60; s < 60; s++) {
      expect([0, 1, 2, 3, 4, 5].some((d) => grid.isHighwayRow(s * 6 + d))).toBe(true);
      expect([0, 1, 2, 3, 4].some((d) => grid.isHighwayCol(s * 5 + d))).toBe(true);
    }
  });

  it('przekątne w jednym bloku się nie krzyżują', () => {
    for (let j = -20; j <= 20; j++) {
      for (let i = -20; i <= 20; i++) {
        const d1 = grid.links(i, j).some((l) => l.i === i + 1 && l.j === j + 1);
        const d2 = grid.links(i + 1, j).some((l) => l.i === i && l.j === j + 1);
        expect(d1 && d2).toBe(false);
      }
    }
  });

  it('węzły leżą w swojej komórce i nie w wodzie', () => {
    for (let j = -8; j <= 8; j++) {
      for (let i = -8; i <= 8; i++) {
        const n = grid.node(i, j);
        expect(Math.floor(n.x / REGION_SIZE)).toBe(i);
        expect(Math.floor(n.z / REGION_SIZE)).toBe(j);
        expect(n.y).toBeGreaterThanOrEqual(MIN_ROAD_Y);
      }
    }
  });
});

describe('drogi', () => {
  const edges = world.roads.edgesAround(0, 0, 2);

  it('zaczynają się i kończą w węzłach, na wysokości skrzyżowań', () => {
    for (const e of edges) {
      expect(e.xs[0]).toBeCloseTo(e.a.x, 6);
      expect(e.zs[0]).toBeCloseTo(e.a.z, 6);
      expect(e.xs[e.count - 1]).toBeCloseTo(e.b.x, 6);
      expect(e.zs[e.count - 1]).toBeCloseTo(e.b.z, 6);
      expect(e.ys[0]).toBeCloseTo(e.a.y, 6);
      expect(e.ys[e.count - 1]).toBeCloseTo(e.b.y, 6);
    }
  });

  it('są gęsto próbkowane, nie schodzą pod wodę i nie wychodzą daleko poza swoje komórki', () => {
    for (const e of edges) {
      for (let k = 1; k < e.count; k++) {
        expect(e.ss[k]! - e.ss[k - 1]!).toBeLessThan(SAMPLE_SPACING * 2);
        expect(e.ys[k]).toBeGreaterThanOrEqual(MIN_ROAD_Y);
      }
      const margin = 0.2 * REGION_SIZE;
      expect(e.minX).toBeGreaterThan(Math.min(e.a.i, e.b.i) * REGION_SIZE - margin);
      expect(e.maxX).toBeLessThan((Math.max(e.a.i, e.b.i) + 1) * REGION_SIZE + margin);
      expect(e.minZ).toBeGreaterThan(Math.min(e.a.j, e.b.j) * REGION_SIZE - margin);
      expect(e.maxZ).toBeLessThan((Math.max(e.a.j, e.b.j) + 1) * REGION_SIZE + margin);
    }
  });

  it('nachylenie jezdni nie przekracza limitu klasy drogi', () => {
    let worst = 0;
    for (const e of edges) {
      // Gdy węzły różnią się wysokością bardziej, niż pozwala limit, nadwyżka
      // jest rozłożona równo na całą drogę.
      const excess = Math.max(0, Math.abs(e.a.y - e.b.y) / e.length - ROAD_SPECS[e.kind].maxGrade);
      // 0,1% zapasu: próbki nie są rozstawione idealnie równo, a profil jest wygładzany.
      const limit = (ROAD_SPECS[e.kind].maxGrade + excess * 1.01) * 1.001;
      for (let k = 1; k < e.count; k++) {
        const grade = Math.abs(e.ys[k]! - e.ys[k - 1]!) / (e.ss[k]! - e.ss[k - 1]!);
        worst = Math.max(worst, grade);
        expect(grade, `${e.id} @${e.ss[k]!.toFixed(0)} m`).toBeLessThanOrEqual(limit);
      }
    }
    expect(worst).toBeGreaterThan(0);
  });

  it('teren pod osią drogi ma wysokość jezdni', () => {
    for (const e of edges.slice(0, 6)) {
      const spec = ROAD_SPECS[e.kind];
      for (let k = Math.floor(e.count * 0.3); k < e.count * 0.7; k += 37) {
        const h = world.heightAt(e.xs[k]!, e.zs[k]!);
        // Inna droga może przechodzić bardzo blisko; wtedy liczy się bliższa.
        expect(Math.abs(h - e.ys[k]!), `${e.id} k=${k}`).toBeLessThan(spec.halfWidth);
      }
    }
  });

  it('są deterministyczne i zamrożone', () => {
    const other = createWorld(seedFromString('mazury'));
    const e1 = world.roads.edgesOfNode(1, 1);
    const e2 = other.roads.edgesOfNode(1, 1);
    expect(e1.map((e) => e.id)).toEqual(e2.map((e) => e.id));
    for (let k = 0; k < e1.length; k++) {
      expect(e1[k]!.xs).toEqual(e2[k]!.xs);
      expect(e1[k]!.ys).toEqual(e2[k]!.ys);
    }
    const words = e1.flatMap((e) => [...e.xs, ...e.zs, ...e.ys].filter((_, i) => i % 17 === 0).map((v) => Math.round(v * 1000)));
    expect(hashN(0, ...words)).toMatchSnapshot();
  });

  it('geometria jezdni powstaje tylko tam, gdzie są drogi', () => {
    const e = edges.find((x) => x.kind === 'highway')!;
    const mid = Math.floor(e.count / 2);
    const g = buildRoadGeometry(world, Math.floor(e.xs[mid]! / CHUNK_SIZE), Math.floor(e.zs[mid]! / CHUNK_SIZE), 0);
    expect(g.vertexCount).toBeGreaterThan(0);
    expect(g.vertexCount % 3).toBe(0);
    expect(g.positions.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('teren na żadnym LOD nie wystaje ponad jezdnię ani plac skrzyżowania', () => {
    // Wysokość jezdni nad spłaszczonym terenem na kolejnych LOD (jak w roadGeometry).
    const yOff = [0.06, 0.3, 1.0];
    const step = [1, 2, 4];
    for (let lod = 0; lod < 3; lod++) {
      const ground = (x: number, z: number) => meshHeightAt((px, pz) => world.heightAt(px, pz, lod), x, z, lod);
      let worst = -Infinity;
      for (const e of world.roads.edgesAround(0, 0, 1)) {
        const hw = ROAD_SPECS[e.kind].halfWidth;
        const trimA = world.roads.junctionRadius(e.a.i, e.a.j) * 0.85;
        const trimB = e.length - world.roads.junctionRadius(e.b.i, e.b.j) * 0.85;
        for (let k = 1; k < e.count - 1; k += step[lod]! * 3) {
          if (e.ss[k]! < trimA || e.ss[k]! > trimB) continue;
          const tx = e.xs[k + 1]! - e.xs[k - 1]!;
          const tz = e.zs[k + 1]! - e.zs[k - 1]!;
          const len = Math.sqrt(tx * tx + tz * tz);
          for (let o = -hw; o <= hw + 1e-9; o += hw / 3) {
            const h = ground(e.xs[k]! - (tz / len) * o, e.zs[k]! + (tx / len) * o);
            worst = Math.max(worst, h - (e.ys[k]! + yOff[lod]!));
          }
        }
        for (const n of [e.a, e.b]) {
          const r = world.roads.junctionRadius(n.i, n.j) * 0.98;
          for (let a = 0; a < 16; a++) {
            const ang = (a / 16) * Math.PI * 2;
            worst = Math.max(worst, ground(n.x + Math.cos(ang) * r, n.z + Math.sin(ang) * r) - (n.y + yOff[lod]!));
          }
        }
      }
      expect(worst, `LOD ${lod}`).toBeLessThanOrEqual(0);
    }
  });
});
