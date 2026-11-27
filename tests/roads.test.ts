import { describe, expect, it } from 'vitest';
import { hashN, seedFromString } from '../src/core/hash';
import { CHUNK_SIZE, REGION_SIZE } from '../src/world/constants';
import { MID, MIN_ROAD_Y } from '../src/world/regions';
import { meshHeightAt } from '../src/world/chunkGeometry';
import { buildRoadGeometry } from '../src/world/roadGeometry';
import { ROAD_SPECS, SAMPLE_SPACING, type RoadEdge } from '../src/world/roads';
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

  it('w każdej makrokomórce jest jedno duże miasto, a w każdej komórce MID jedno miasto', () => {
    let metros = 0;
    for (let j = -20; j < 20; j++) for (let i = -20; i < 20; i++) if (grid.tier(i, j) === 'metro') metros++;
    // Okno 40 × 40 komórek to 4 × 4 makrokomórki.
    expect(metros).toBe(16);
    for (let MJ = -4; MJ < 4; MJ++) {
      for (let MI = -4; MI < 4; MI++) {
        const [i, j] = grid.midRep(MI, MJ);
        expect(Math.floor(i / MID)).toBe(MI);
        expect(Math.floor(j / MID)).toBe(MJ);
        expect(['metro', 'city', 'town']).toContain(grid.tier(i, j));
      }
    }
  });

  it('duże miasta leżą co kilkadziesiąt km i każde ma autostradę', () => {
    for (let MJ = -3; MJ <= 3; MJ++) {
      for (let MI = -3; MI <= 3; MI++) {
        const [i, j] = grid.metro(MI, MJ);
        const a = grid.node(i, j);
        expect(grid.links(i, j).some((l) => l.kind === 'highway'), `${i},${j}`).toBe(true);
        const [ni, nj] = grid.metro(MI + 1, MJ);
        const b = grid.node(ni, nj);
        const km = Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2) / 1000;
        expect(km).toBeGreaterThan(15);
        expect(km).toBeLessThan(70);
      }
    }
  });

  it('autostrady łączą duże miasta w jedną sieć', () => {
    const start = grid.metro(0, 0);
    const seen = new Set([key(...start)]);
    const queue: [number, number][] = [start];
    const LIMIT = 45;
    while (queue.length) {
      const [i, j] = queue.shift()!;
      for (const l of grid.links(i, j)) {
        if (l.kind !== 'highway' || Math.abs(l.i) > LIMIT || Math.abs(l.j) > LIMIT) continue;
        const k = key(l.i, l.j);
        if (!seen.has(k)) {
          seen.add(k);
          queue.push([l.i, l.j]);
        }
      }
    }
    for (let MJ = -1; MJ <= 1; MJ++) for (let MI = -1; MI <= 1; MI++) expect(seen.has(key(...grid.metro(MI, MJ))), `${MI},${MJ}`).toBe(true);
  });

  it('drogi sieci nie przecinają się poza węzłami (cięciwy grafu są planarne)', () => {
    const segs: [number, number, number, number, string, string][] = [];
    for (let j = -8; j <= 8; j++) {
      for (let i = -8; i <= 8; i++) {
        const a = grid.node(i, j);
        for (const l of grid.links(i, j)) {
          if (l.j < j || (l.j === j && l.i < i)) continue;
          const b = grid.node(l.i, l.j);
          segs.push([a.x, a.z, b.x, b.z, key(i, j), key(l.i, l.j)]);
        }
      }
    }
    const cross = (p: readonly (number | string)[], q: readonly (number | string)[]) => {
      const n = (v: number | string | undefined) => v as number;
      const d = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      const d1 = d(n(p[0]), n(p[1]), n(p[2]), n(p[3]), n(q[0]), n(q[1]));
      const d2 = d(n(p[0]), n(p[1]), n(p[2]), n(p[3]), n(q[2]), n(q[3]));
      const d3 = d(n(q[0]), n(q[1]), n(q[2]), n(q[3]), n(p[0]), n(p[1]));
      const d4 = d(n(q[0]), n(q[1]), n(q[2]), n(q[3]), n(p[2]), n(p[3]));
      return d1 * d2 < 0 && d3 * d4 < 0;
    };
    let crossings = 0;
    for (let a = 0; a < segs.length; a++) {
      for (let b = a + 1; b < segs.length; b++) {
        const p = segs[a]!;
        const q = segs[b]!;
        if (p[4] === q[4] || p[4] === q[5] || p[5] === q[4] || p[5] === q[5]) continue;
        if (cross(p, q)) crossings++;
      }
    }
    expect(crossings).toBe(0);
  });

  it('klasy dróg mają sensowne proporcje', () => {
    const count = { highway: 0, national: 0, regional: 0 };
    for (let j = -10; j <= 10; j++) for (let i = -10; i <= 10; i++) for (const l of grid.links(i, j)) count[l.kind]++;
    const all = count.highway + count.national + count.regional;
    expect(count.highway / all).toBeGreaterThan(0.04);
    expect(count.highway / all).toBeLessThan(0.25);
    expect(count.national / all).toBeGreaterThan(0.1);
    expect(count.regional / all).toBeGreaterThan(0.35);
  });

  it('edgesAround zawiera każdą drogę, która przechodzi przez region', () => {
    for (const [I, J] of [
      [0, 0],
      [3, -2],
      [-5, 4],
    ] as const) {
      const near = new Set(world.roads.edgesAround(I, J).map((e) => e.id));
      const wide = new Map<string, RoadEdge>();
      for (let j = J - 3; j <= J + 3; j++) for (let i = I - 3; i <= I + 3; i++) for (const e of world.roads.edgesOfNode(i, j)) wide.set(e.id, e);
      for (const e of wide.values()) {
        let touches = false;
        for (let k = 0; k < e.count && !touches; k++) {
          const x = e.xs[k]! / REGION_SIZE;
          const z = e.zs[k]! / REGION_SIZE;
          touches = x >= I - 0.02 && x <= I + 1.02 && z >= J - 0.02 && z <= J + 1.02;
        }
        if (touches) expect(near.has(e.id), `${I},${J}: ${e.id}`).toBe(true);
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
  const edges = world.roads.edgesAround(0, 0);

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
      // Droga trzyma się cięciwy między węzłami.
      const margin = 400;
      expect(e.minX).toBeGreaterThan(Math.min(e.a.x, e.b.x) - margin);
      expect(e.maxX).toBeLessThan(Math.max(e.a.x, e.b.x) + margin);
      expect(e.minZ).toBeGreaterThan(Math.min(e.a.z, e.b.z) - margin);
      expect(e.maxZ).toBeLessThan(Math.max(e.a.z, e.b.z) + margin);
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
    const e = world.roads.edgesOfNode(...grid.metro(0, 0)).find((x) => x.kind === 'highway')!;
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
      for (const e of world.roads.edgesAround(0, 0)) {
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
