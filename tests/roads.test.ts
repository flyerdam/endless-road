import { describe, expect, it } from 'vitest';
import { hashN, seedFromString } from '../src/core/hash';
import { CHUNK_SIZE, REGION_SIZE } from '../src/world/constants';
import { MID, MIN_ROAD_Y } from '../src/world/regions';
import { meshHeightAt } from '../src/world/chunkGeometry';
import { buildRoadGeometry } from '../src/world/roadGeometry';
import { MAX_ROUTE_DEVIATION } from '../src/world/edgeRouting';
import { ROAD_SPECS, SAMPLE_SPACING, type RoadEdge, inTunnel, onDeck, widthFactor } from '../src/world/roads';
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
      // Droga trzyma się korytarza wokół cięciwy między węzłami.
      const margin = MAX_ROUTE_DEVIATION;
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

  describe('trasowanie w terenie', () => {
    const all: RoadEdge[] = [];
    for (let j = -4; j <= 4; j++) {
      for (let i = -4; i <= 4; i++) {
        for (const l of grid.links(i, j)) {
          if (l.j < j || (l.j === j && l.i < i)) continue;
          all.push(world.roads.edge(i, j, l.i, l.j, l.kind, l.routes));
        }
      }
    }
    const roughness = (e: RoadEdge) => {
      let sum = 0;
      let prev = world.terrain.heightAt(e.a.x, e.a.z);
      for (let t = 1; t <= 40; t++) {
        const h = world.terrain.heightAt(e.a.x + ((e.b.x - e.a.x) * t) / 40, e.a.z + ((e.b.z - e.a.z) * t) / 40);
        sum += Math.abs(h - prev);
        prev = h;
      }
      return sum / Math.hypot(e.b.x - e.a.x, e.b.z - e.a.z);
    };
    const sinuosity = (e: RoadEdge) => e.length / Math.hypot(e.b.x - e.a.x, e.b.z - e.a.z);

    it('wytrasowane drogi nie przecinają się poza węzłami', () => {
      const side = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      let crossings = 0;
      for (let a = 0; a < all.length; a++) {
        for (let b = a + 1; b < all.length; b++) {
          const A = all[a]!;
          const B = all[b]!;
          if (A.maxX < B.minX || B.maxX < A.minX || A.maxZ < B.minZ || B.maxZ < A.minZ) continue;
          const shared = [A.a, A.b].some((n) => (n.i === B.a.i && n.j === B.a.j) || (n.i === B.b.i && n.j === B.b.j));
          for (let p = 0; p + 4 < A.count; p += 4) {
            // Wspólny węzeł: tam drogi się spotykają (plac skrzyżowania).
            if (shared && (A.ss[p]! < 40 || A.ss[p]! > A.length - 40)) continue;
            const [ax, az, bx, bz] = [A.xs[p]!, A.zs[p]!, A.xs[p + 4]!, A.zs[p + 4]!];
            for (let q = 0; q + 4 < B.count; q += 4) {
              const [cx, cz, dx, dz] = [B.xs[q]!, B.zs[q]!, B.xs[q + 4]!, B.zs[q + 4]!];
              if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) continue;
              if (Math.max(az, bz) < Math.min(cz, dz) || Math.max(cz, dz) < Math.min(az, bz)) continue;
              if (side(ax, az, bx, bz, cx, cz) * side(ax, az, bx, bz, dx, dz) < 0 && side(cx, cz, dx, dz, ax, az) * side(cx, cz, dx, dz, bx, bz) < 0) crossings++;
            }
          }
        }
      }
      expect(crossings).toBe(0);
    });

    it('na trudnym terenie drogi kluczą, na płaskim są prawie proste', () => {
      const local = all.filter((e) => e.kind !== 'highway').map((e) => ({ r: roughness(e), s: sinuosity(e) }));
      local.sort((p, q) => p.r - q.r);
      const third = Math.floor(local.length / 3);
      const mean = (xs: { s: number }[]) => xs.reduce((sum, x) => sum + x.s, 0) / xs.length;
      const flat = mean(local.slice(0, third));
      const rough = mean(local.slice(-third));
      expect(flat).toBeLessThan(1.06);
      expect(rough).toBeGreaterThan(flat + 0.02);
    });

    it('drogi krajowe i wojewódzkie omijają wzniesienia zamiast je przekopywać', () => {
      const depth: number[] = [];
      for (const e of all) {
        if (e.kind === 'highway') continue;
        for (let k = 0; k < e.count; k += 6) depth.push(Math.abs(world.terrain.heightAt(e.xs[k]!, e.zs[k]!) - e.ys[k]!));
      }
      depth.sort((p, q) => p - q);
      expect(depth[Math.floor(depth.length * 0.95)]).toBeLessThan(10);
    });

    it('autostrady między węzłami są prawie proste i mają łagodne łuki', () => {
      for (const e of all) {
        if (e.kind !== 'highway') continue;
        expect(sinuosity(e)).toBeLessThan(1.06);
        for (let k = 4; k + 4 < e.count; k += 4) {
          if (e.ss[k]! < 300 || e.ss[k]! > e.length - 300) continue;
          const [ax, az] = [e.xs[k]! - e.xs[k - 4]!, e.zs[k]! - e.zs[k - 4]!];
          const [bx, bz] = [e.xs[k + 4]! - e.xs[k]!, e.zs[k + 4]! - e.zs[k]!];
          const la = Math.hypot(ax, az);
          const lb = Math.hypot(bx, bz);
          const angle = Math.acos(Math.min(1, (ax * bx + az * bz) / (la * lb)));
          if (angle > 1e-6) expect((la + lb) / 2 / angle, `${e.id} @${e.ss[k]!.toFixed(0)}`).toBeGreaterThan(250);
        }
      }
    });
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
          // W tunelu nad jezdnią jest góra (tak ma być).
          if (inTunnel(e, e.ss[k]!)) continue;
          const tx = e.xs[k + 1]! - e.xs[k - 1]!;
          const tz = e.zs[k + 1]! - e.zs[k - 1]!;
          const len = Math.sqrt(tx * tx + tz * tz);
          // Pas wyłączenia i włączenia łącznicy jest węższy (od zera przy autostradzie).
          const w = hw * widthFactor(e, e.ss[k]!);
          for (let o = -w; o <= w + 1e-9; o += Math.max(w, 0.01) / 3) {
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

describe('generator v10: zjazdy przy jezdni, wiadukty zamiast nasypów', () => {
  const w = createWorld(seedFromString('polska'));
  const ramps = new Map<string, RoadEdge>();
  const roads = new Map<string, RoadEdge>();
  for (let J = 4; J <= 8; J++) {
    for (let I = 2; I <= 6; I++) {
      for (const e of w.roads.edgesAround(I, J)) roads.set(e.id, e);
      for (let j = J - 1; j <= J + 1; j++) for (let i = I - 1; i <= I + 1; i++) for (const r of w.roads.rampsOf(i, j)) ramps.set(r.id, r);
    }
  }

  it('pas wyłączenia i włączenia leży na jezdni autostrady (jedna bryła), a profil zjazdu nie ma progów', () => {
    let onLane = 0;
    for (const r of ramps.values()) {
      // Autostrada i koniec łącznicy, który do niej przylega (zjazd: początek, wjazd: koniec).
      const hws: [RoadEdge, boolean][] = [[r.ramp!.highway, r.ramp!.exit], ...(r.ramp!.target ? [[r.ramp!.target.highway, false] as [RoadEdge, boolean]] : [])];
      for (let k = 0; k < r.count; k++) {
        for (const [h, atStart] of hws) {
          // Tylko końce z pasem wyłączenia/włączenia (trzon węzła trąbkowego przechodzi w łącznicę bez pasa).
          if (!(atStart ? r.growA : r.growB)) continue;
          // Najbliższy punkt osi autostrady.
          let best = Infinity;
          let hy = 0;
          for (let q = 0; q + 1 < h.count; q++) {
            // Tylko istniejąca jezdnia (trzon węzła trąbkowego kończy się przed węzłem).
            if (h.ss[q + 1]! < h.trimA || h.ss[q]! > h.trimB) continue;
            const ax = h.xs[q]!;
            const az = h.zs[q]!;
            const dx = h.xs[q + 1]! - ax;
            const dz = h.zs[q + 1]! - az;
            const l2 = dx * dx + dz * dz;
            const t = l2 > 0 ? Math.max(0, Math.min(1, ((r.xs[k]! - ax) * dx + (r.zs[k]! - az) * dz) / l2)) : 0;
            const d = Math.hypot(ax + dx * t - r.xs[k]!, az + dz * t - r.zs[k]!);
            if (d < best) {
              best = d;
              hy = h.ys[q]! + (h.ys[q + 1]! - h.ys[q]!) * t;
            }
          }
          // Oś łącznicy na pasie przy jezdni autostrady (do 14 m od jej osi): ta sama wysokość.
          if (best < 14 && (atStart ? r.ss[k]! < 200 : r.ss[k]! > r.length - 200)) {
            expect(Math.abs(r.ys[k]! - hy), `${r.id} s=${r.ss[k]!.toFixed(0)}`).toBeLessThan(0.1);
            onLane++;
          }
        }
        if (k > 0) {
          const grade = Math.abs(r.ys[k]! - r.ys[k - 1]!) / Math.max(0.5, r.ss[k]! - r.ss[k - 1]!);
          expect(grade, `${r.id} s=${r.ss[k]!.toFixed(0)}`).toBeLessThan(ROAD_SPECS.ramp.maxGrade * 1.6);
        }
      }
    }
    expect(onLane).toBeGreaterThan(500);
  }, 120_000);

  it('drogi krajowe i wojewódzkie nie biegną na wielkich nasypach: nad głęboką doliną jest wiadukt', () => {
    let viaducts = 0;
    for (const e of roads.values()) {
      if (e.kind !== 'national' && e.kind !== 'regional') continue;
      viaducts += e.bridges?.length ?? 0;
      for (let k = 0; k < e.count; k += 3) {
        const s = e.ss[k]!;
        if (onDeck(e, s) || inTunnel(e, s)) continue;
        const fill = e.ys[k]! - w.terrain.heightAt(e.xs[k]!, e.zs[k]!);
        const nearNode = Math.min(s, e.length - s) < 700;
        expect(fill, `${e.id} s=${s.toFixed(0)}`).toBeLessThan(nearNode ? 16.5 : 9.5);
      }
    }
    expect(viaducts).toBeGreaterThan(0);
    // Zbocze z ekranu (polska 14002, 24975): estakada zamiast 20-metrowego nasypu.
    const e = roads.get('3,5|3,6')!;
    expect(onDeck(e, 3050)).toBe(true);
  }, 120_000);
});
