import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { chunkHeightFn, CHUNK_SIZE, meshHeightAt } from '../src/world/chunkGeometry';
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
