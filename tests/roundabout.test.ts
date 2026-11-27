import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { junctionShape } from '../src/world/junctionGeometry';
import { createWorld } from '../src/world/world';
import { Cruise } from '../src/vehicle/cruise';
import { worldGround } from '../src/vehicle/ground';
import { poseOnEdge } from '../src/vehicle/placement';
import { RouteTracker } from '../src/vehicle/route';
import { CAR } from '../src/vehicle/specs';
import { Vehicle } from '../src/vehicle/vehicle';

const world = createWorld(seedFromString('mazury'));
const ground = worldGround(world);
const DT = 1 / 60;

function findRoundabout(): [number, number] {
  for (let r = 0; r < 12; r++) {
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        if (junctionShape(world.roads, i, j)?.roundabout) return [i, j];
      }
    }
  }
  throw new Error('brak ronda');
}

describe('ronda', () => {
  const [i, j] = findRoundabout();
  const shape = junctionShape(world.roads, i, j)!;
  const rb = shape.roundabout!;
  const entries = shape.approaches.filter((a) => a.kind !== 'ramp');

  it('wszystkie wloty ustępują pierwszeństwa, a plac obejmuje jezdnię okrężną', () => {
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expect(shape.approaches.every((a) => !a.major)).toBe(true);
    for (const a of entries) expect(a.extent).toBeGreaterThan(rb.outer);
    const hit = world.roadAt(shape.x + rb.lane, shape.z)!;
    expect(hit.kind).toBe('junction');
    expect(hit.inside).toBeGreaterThan(0);
  });

  for (let pick = 0; pick < 3; pick++) {
    it(`cruise objeżdża wyspę i wyjeżdża ${pick + 1}. wylotem`, () => {
      const a = entries[0]!;
      const e = a.edge;
      const atA = e.a.i === i && e.a.j === j;
      const k = Math.round(Math.min(250, e.length * 0.4) / 5);
      const pose = poseOnEdge(world, e, atA ? k : e.count - 1 - k, atA ? -1 : 1);
      const car = new Vehicle(CAR);
      car.place(pose.x, pose.z, pose.yaw, ground);
      const route = new RouteTracker();
      const cruise = new Cruise(() => true);
      cruise.active = true;
      cruise.speed = 50 / 3.6;
      let target: string | null = null;
      let minR = Infinity;
      let onAsphalt = 0;
      let steps = 0;
      let left = false;
      for (let t = 0; t < 90; t += DT) {
        route.update(world, car.x, car.z, car.yaw, car.y);
        if (!target && route.leg?.edge.id === e.id) {
          const options = route.exits(world).filter((x) => x.branch === 0);
          const choice = options[pick % options.length]!;
          target = choice.leg.edge.id;
          const cur = options.findIndex((x) => x.leg.edge.id === route.next(world)?.leg.edge.id);
          const idx = options.indexOf(choice);
          for (let n = 0; n < Math.abs(idx - cur); n++) route.select(world, idx > cur ? 1 : -1);
        }
        car.update(DT, cruise.input(world, car, route), ground);
        steps++;
        if (car.surface === 'asphalt') onAsphalt++;
        const r = Math.hypot(car.x - shape.x, car.z - shape.z);
        minR = Math.min(minR, r);
        if (route.leg?.edge.id === target && r > rb.outer + 40) {
          left = true;
          break;
        }
      }
      expect(left).toBe(true);
      // Auto nie wjeżdża na wyspę środkową.
      expect(minR).toBeGreaterThan(rb.island + 0.5);
      expect(onAsphalt / steps).toBeGreaterThan(0.99);
    }, 60_000);
  }
});
