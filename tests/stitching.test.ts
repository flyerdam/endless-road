import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { chunkHeightFn, CHUNK_SIZE, meshHeightAt } from '../src/world/chunkGeometry';
import { inTunnel, onDeck, samplePoint, type RoadEdge } from '../src/world/roads';
import { createWorld, type World } from '../src/world/world';

/** Przecięcia osi dwóch dróg: miejsca s na obu i wysokości jezdni. */
function crossings(a: RoadEdge, b: RoadEdge) {
  const out: { x: number; z: number; sa: number; sb: number; ya: number; yb: number }[] = [];
  if (a.maxX < b.minX || b.maxX < a.minX || a.maxZ < b.minZ || b.maxZ < a.minZ) return out;
  for (let p = 0; p + 1 < a.count; p++) {
    const ax = a.xs[p]!;
    const az = a.zs[p]!;
    const r1 = a.xs[p + 1]! - ax;
    const r2 = a.zs[p + 1]! - az;
    if (Math.max(ax, ax + r1) < b.minX || Math.min(ax, ax + r1) > b.maxX || Math.max(az, az + r2) < b.minZ || Math.min(az, az + r2) > b.maxZ) continue;
    for (let q = 0; q + 1 < b.count; q++) {
      const cx = b.xs[q]!;
      const cz = b.zs[q]!;
      const s1 = b.xs[q + 1]! - cx;
      const s2 = b.zs[q + 1]! - cz;
      const den = r1 * s2 - r2 * s1;
      if (den === 0) continue;
      const t = ((cx - ax) * s2 - (cz - az) * s1) / den;
      const u = ((cx - ax) * r2 - (cz - az) * r1) / den;
      if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
      out.push({
        x: ax + r1 * t,
        z: az + r2 * t,
        sa: a.ss[p]! + (a.ss[p + 1]! - a.ss[p]!) * t,
        sb: b.ss[q]! + (b.ss[q + 1]! - b.ss[q]!) * u,
        ya: a.ys[p]! + (a.ys[p + 1]! - a.ys[p]!) * t,
        yb: b.ys[q]! + (b.ys[q + 1]! - b.ys[q]!) * u,
      });
    }
  }
  return out;
}

/** Drogi w oknie regionów (bez nieistniejących części trzonów węzłów trąbkowych). */
function roadsIn(w: World, I0: number, J0: number, I1: number, J1: number): RoadEdge[] {
  const seen = new Map<string, RoadEdge>();
  for (let J = J0; J <= J1; J++) for (let I = I0; I <= I1; I++) for (const e of w.roadsAround(I, J)) seen.set(e.id, e);
  return [...seen.values()];
}

for (const name of ['podlasie-8094', 'polska', 'xyz-77', 'r-55021']) {
  describe(`zszywanie dróg (${name})`, () => {
    const w = createWorld(seedFromString(name));
    const edges = roadsIn(w, 4, 5, 8, 8);

    it('drogi przecinają się tylko na skrzyżowaniach albo mostem z prześwitem', () => {
      let bridges = 0;
      const exists = (e: RoadEdge, s: number) => !(e.kind === 'highway' && (s < e.trimA || s > e.trimB));
      for (let x = 0; x < edges.length; x++) {
        for (let y = x + 1; y < edges.length; y++) {
          const a = edges[x]!;
          const b = edges[y]!;
          for (const c of crossings(a, b)) {
            if (!exists(a, c.sa) || !exists(b, c.sb)) continue;
            // Końce dróg (place, wloty, styki łącznic) to skrzyżowania.
            const endA = c.sa < a.trimA + 1 || c.sa > a.trimB - 1 || c.sa < 12 || c.sa > a.length - 12;
            const endB = c.sb < b.trimA + 1 || c.sb > b.trimB - 1 || c.sb < 12 || c.sb > b.length - 12;
            if (endA || endB) continue;
            const label = `${a.id} × ${b.id} (${c.x.toFixed(0)}, ${c.z.toFixed(0)})`;
            if (Math.abs(c.ya - c.yb) < 1) {
              // W poziomie krzyżują się tylko ulice we wspólnym węźle siatki.
              expect(a.kind === 'local' && b.kind === 'local', label).toBe(true);
              let shared = false;
              for (let p = 0; p < a.count && !shared; p++) {
                if (Math.hypot(a.xs[p]! - c.x, a.zs[p]! - c.z) > 4) continue;
                for (let q = 0; q < b.count && !shared; q++) shared = Math.hypot(a.xs[p]! - b.xs[q]!, a.zs[p]! - b.zs[q]!) < 0.5;
              }
              expect(shared, label).toBe(true);
            } else {
              const [upper, s] = c.ya > c.yb ? [a, c.sa] : [b, c.sb];
              expect(onDeck(upper, s), label).toBe(true);
              expect(Math.abs(c.ya - c.yb), label).toBeGreaterThan(6);
              bridges++;
            }
          }
        }
      }
      expect(bridges).toBeGreaterThan(0);
    }, 120_000);

    it('teren na żadnym LOD nie wystaje ponad oś jezdni (brak „drugiego świata” nad drogą)', () => {
      const yOff = [0.06, 0.3, 1.0];
      for (const lod of [0, 1, 2]) {
        let n = 0;
        for (const e of edges) {
          for (let k = 0; k < e.count; k += 4) {
            const s = e.ss[k]!;
            if (s < e.trimA + 2 || s > e.trimB - 2 || onDeck(e, s) || inTunnel(e, s)) continue;
            // Przy portalu tunelu rzadsza siatka dalekich LOD przechodzi w górę na długości dwóch oczek.
            const cell = 256 / [64, 32, 16][lod]!;
            if (lod > 0 && (e.tunnels ?? []).some(([a, b]) => s > a - 2 * cell && s < b + 2 * cell)) continue;
            const x = e.xs[k]!;
            const z = e.zs[k]!;
            const h = meshHeightAt(chunkHeightFn(w, Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE), lod), x, z, lod);
            // Inna droga w tym miejscu (np. pod mostem) może być niżej: liczy się najniższa.
            const hit = w.roadAt(x, z, e.ys[k]!);
            const ry = Math.min(e.ys[k]!, hit ? hit.y : Infinity);
            // Na stromej ulicy trójkąt siatki może wystawać o kilkanaście cm (nachylenie × pół oczka).
            expect(h - (ry + yOff[lod]!), `${e.id} s=${s.toFixed(0)} LOD ${lod}`).toBeLessThan(0.25);
            n++;
          }
        }
        expect(n).toBeGreaterThan(1000);
      }
    }, 120_000);

    it('ulice dochodzą do dróg sieci pod rozsądnym kątem i nie tuż obok siebie', () => {
      const entries = new Map<string, { s: number; side: number }[]>();
      for (const e of edges) {
        if (e.kind !== 'local') continue;
        for (const [cap, atB] of [
          [e.capA, false],
          [e.capB, true],
        ] as const) {
          if (!cap || cap.edge.kind === 'local') continue;
          const h = cap.edge;
          const x = atB ? e.xs[e.count - 1]! : e.xs[0]!;
          const z = atB ? e.zs[e.count - 1]! : e.zs[0]!;
          let best = 0;
          let bd = Infinity;
          for (let q = 0; q < h.count; q++) {
            const d = Math.hypot(h.xs[q]! - x, h.zs[q]! - z);
            if (d < bd) {
              bd = d;
              best = q;
            }
          }
          const p = samplePoint(h, h.ss[best]!);
          // Kierunek ulicy od drogi (pierwsze ~15 m).
          const k2 = atB ? Math.max(0, e.count - 4) : Math.min(e.count - 1, 3);
          const dx = e.xs[k2]! - x;
          const dz = e.zs[k2]! - z;
          const len = Math.hypot(dx, dz) || 1;
          const sin = Math.abs((dx * p.tz - dz * p.tx) / len);
          expect(sin, e.id).toBeGreaterThan(0.55);
          const list = entries.get(h.id) ?? [];
          list.push({ s: h.ss[best]!, side: dx * -p.tz + dz * p.tx > 0 ? 1 : -1 });
          entries.set(h.id, list);
        }
      }
      let checked = 0;
      for (const list of entries.values()) {
        list.sort((p, q) => p.s - q.s);
        for (let k = 1; k < list.length; k++) {
          const gap = list[k]!.s - list[k - 1]!.s;
          // Krzyżówka (wloty z przeciwnych stron w jednym miejscu) albo wloty oddalone.
          if (gap < 3 && list[k]!.side !== list[k - 1]!.side) continue;
          expect(gap).toBeGreaterThan(30);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(10);
    }, 120_000);
  });
}
