import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { buildChunkGeometry, chunkHeightFn, CHUNK_SIZE, meshHeightAt } from '../src/world/chunkGeometry';
import { portalOf } from '../src/world/tunnelPortals';
import { inTunnel, type RoadEdge } from '../src/world/roads';
import { createWorld } from '../src/world/world';
import { Cruise } from '../src/vehicle/cruise';
import { worldGround } from '../src/vehicle/ground';
import { poseOnEdge } from '../src/vehicle/placement';
import { RouteTracker } from '../src/vehicle/route';
import { CAR } from '../src/vehicle/specs';
import { Vehicle } from '../src/vehicle/vehicle';

describe('tunele', () => {
  const w = createWorld(seedFromString('endless road'));
  const edges = new Map<string, RoadEdge>();
  for (let J = -3; J <= 3; J++) for (let I = 2; I <= 7; I++) for (const e of w.roads.edgesAround(I, J)) edges.set(e.id, e);
  const withTunnels = [...edges.values()].filter((e) => e.tunnels && e.tunnels.length > 0);

  it('są tam, gdzie przekop byłby głęboki, a góra nad tunelem przykrywa sklepienie', () => {
    expect(withTunnels.length).toBeGreaterThan(3);
    for (const e of withTunnels) {
      for (const [a, b] of e.tunnels!) {
        expect(b - a).toBeGreaterThanOrEqual(100);
        for (let k = 0; k < e.count; k++) {
          const s = e.ss[k]!;
          if (s < a + 20 || s > b - 20) continue;
          const x = e.xs[k]!;
          const z = e.zs[k]!;
          // Siatka terenu (LOD 0) nad osią tunelu leży nad sklepieniem (7 m).
          const h = meshHeightAt(chunkHeightFn(w, Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE), 0), x, z, 0);
          expect(h - e.ys[k]!, `${e.id} s=${s.toFixed(0)}`).toBeGreaterThan(7);
          // Pojazd w tunelu jedzie po jezdni (a nie po górze nad nią).
          const hit = w.roadAt(x, z, e.ys[k]!)!;
          expect(hit.tunnel).toBe(true);
          expect(hit.y).toBeCloseTo(e.ys[k]!, 3);
        }
      }
    }
  }, 120_000);

  it('wlot tunelu nie jest zasłonięty terenem (siatka jest przecięta na płaszczyźnie portalu)', () => {
    let checked = 0;
    for (const e of withTunnels) {
      for (const [a, b] of e.tunnels!) {
        for (const P of [portalOf(e, a, true), portalOf(e, b, false)]) {
          for (const lod of [0, 1]) {
            // Punkty przed portalem (1–6 m na zewnątrz), na szerokości jezdni, w świetle tunelu.
            const pts: [number, number][] = [];
            for (const out of [1, 3, 6]) for (const lat of [-P.half * 0.7, 0, P.half * 0.7]) pts.push([P.x - P.ix * out + P.rx * lat, P.z - P.iz * out + P.rz * lat]);
            const chunks = new Map<string, ReturnType<typeof buildChunkGeometry>>();
            for (const [x, z] of pts) {
              const kx = Math.floor(x / CHUNK_SIZE);
              const kz = Math.floor(z / CHUNK_SIZE);
              const key = `${kx},${kz}`;
              if (!chunks.has(key)) chunks.set(key, buildChunkGeometry(w, kx, kz, lod));
              const g = chunks.get(key)!;
              const lx = x - kx * CHUNK_SIZE;
              const lz = z - kz * CHUNK_SIZE;
              // Żaden trójkąt terenu nad tym punktem nie leży w świetle wlotu (od 1 m nad jezdnią do sklepienia).
              for (let t = 0; t < g.vertexCount; t += 3) {
                const ax = g.positions[t * 3]!;
                const ay = g.positions[t * 3 + 1]!;
                const az = g.positions[t * 3 + 2]!;
                const bx = g.positions[t * 3 + 3]!;
                const by = g.positions[t * 3 + 4]!;
                const bz = g.positions[t * 3 + 5]!;
                const qx = g.positions[t * 3 + 6]!;
                const qy = g.positions[t * 3 + 7]!;
                const qz = g.positions[t * 3 + 8]!;
                const den = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz);
                if (Math.abs(den) < 1e-9) continue;
                const u = ((bz - qz) * (lx - qx) + (qx - bx) * (lz - qz)) / den;
                const v = ((qz - az) * (lx - qx) + (ax - qx) * (lz - qz)) / den;
                if (u < 0 || v < 0 || u + v > 1) continue;
                const y = u * ay + v * by + (1 - u - v) * qy;
                expect(y > P.y + 1 && y < P.y + 6, `${e.id} portal LOD ${lod} (${x.toFixed(0)}, ${z.toFixed(0)}) y=${y.toFixed(1)} jezdnia ${P.y.toFixed(1)}`).toBe(false);
              }
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  }, 120_000);

  it('wnętrza tunelu nie przecina żaden trójkąt terenu (także pionowe fartuchy na granicach chunków)', () => {
    let rays = 0;
    for (const lod of [0, 1, 2]) {
      const chunks = new Map<string, ReturnType<typeof buildChunkGeometry>>();
      const geo = (kx: number, kz: number) => {
        const key = `${kx},${kz}`;
        if (!chunks.has(key)) chunks.set(key, buildChunkGeometry(w, kx, kz, lod));
        return chunks.get(key)!;
      };
      for (const e of withTunnels) {
        for (const [a, b] of e.tunnels!) {
          for (let k = 0; k < e.count - 1; k++) {
            // Z dala od portali (tam teren schodzi do przekopu i zasłania go ściana czołowa).
            if (e.ss[k]! < a + 15 || e.ss[k + 1]! > b - 15) continue;
            // Odcinek osi 3 m nad jezdnią; sprawdzamy chunki obu końców.
            const P = [e.xs[k]!, e.ys[k]! + 3, e.zs[k]!];
            const Q = [e.xs[k + 1]!, e.ys[k + 1]! + 3, e.zs[k + 1]!];
            const keys = new Set([`${Math.floor(P[0]! / CHUNK_SIZE)},${Math.floor(P[2]! / CHUNK_SIZE)}`, `${Math.floor(Q[0]! / CHUNK_SIZE)},${Math.floor(Q[2]! / CHUNK_SIZE)}`]);
            for (const key of keys) {
              const [kx, kz] = key.split(',').map(Number) as [number, number];
              const g = geo(kx, kz);
              const ox = kx * CHUNK_SIZE;
              const oz = kz * CHUNK_SIZE;
              const hit = segmentHitsMesh(g.positions, g.vertexCount, [P[0]! - ox, P[1]!, P[2]! - oz], [Q[0]! - ox, Q[1]!, Q[2]! - oz]);
              expect(hit, `${e.id} LOD ${lod} s=${e.ss[k]!.toFixed(0)} (${P[0]!.toFixed(0)}, ${P[2]!.toFixed(0)})`).toBe(false);
            }
            rays++;
          }
        }
      }
    }
    expect(rays).toBeGreaterThan(100);
  }, 300_000);

  it('cruise przejeżdża przez tunel po jezdni', () => {
    const e = withTunnels.sort((p, q) => (p.id < q.id ? -1 : 1))[0]!;
    const [a, b] = e.tunnels![0]!;
    const k0 = e.ss.findIndex((s) => s >= a - 150);
    const g = worldGround(w);
    const car = new Vehicle(CAR);
    const pose = poseOnEdge(w, e, k0, 1);
    car.place(pose.x, pose.z, pose.yaw, g);
    const route = new RouteTracker();
    const cruise = new Cruise(() => false);
    cruise.active = true;
    cruise.speed = 60 / 3.6;
    let inside = 0;
    for (let t = 0; t < 120; t += 1 / 60) {
      route.update(w, car.x, car.z, car.yaw, car.y);
      car.update(1 / 60, cruise.input(w, car, route), g);
      const hit = w.roadAt(car.x, car.z, car.y);
      if (hit?.tunnel) {
        inside++;
        expect(car.surface).toBe('asphalt');
        expect(Math.abs(car.y - hit.y)).toBeLessThan(0.6);
      }
      // Za tunelem kończymy.
      const s = route.leg?.edge.id === e.id ? e.length - route.remaining : NaN;
      if (inside > 0 && s > b + 30 && !inTunnel(e, s)) break;
    }
    expect(inside).toBeGreaterThan(60);
  }, 60_000);
});

/** Czy odcinek P→Q przecina któryś trójkąt siatki (Möller–Trumbore). */
function segmentHitsMesh(pos: Float32Array, count: number, P: number[], Q: number[]): boolean {
  const dx = Q[0]! - P[0]!;
  const dy = Q[1]! - P[1]!;
  const dz = Q[2]! - P[2]!;
  const minX = Math.min(P[0]!, Q[0]!);
  const maxX = Math.max(P[0]!, Q[0]!);
  const minZ = Math.min(P[2]!, Q[2]!);
  const maxZ = Math.max(P[2]!, Q[2]!);
  for (let t = 0; t < count; t += 3) {
    const o = t * 3;
    const ax = pos[o]!, ay = pos[o + 1]!, az = pos[o + 2]!;
    const bx = pos[o + 3]!, by = pos[o + 4]!, bz = pos[o + 5]!;
    const cx = pos[o + 6]!, cy = pos[o + 7]!, cz = pos[o + 8]!;
    if (Math.max(ax, bx, cx) < minX || Math.min(ax, bx, cx) > maxX || Math.max(az, bz, cz) < minZ || Math.min(az, bz, cz) > maxZ) continue;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const sx = P[0]! - ax, sy = P[1]! - ay, sz = P[2]! - az;
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const s = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (s >= 0 && s <= 1) return true;
  }
  return false;
}
