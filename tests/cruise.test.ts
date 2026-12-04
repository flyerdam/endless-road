import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { Rng } from '../src/core/prng';
import { REGION_SIZE } from '../src/world/constants';
import { roadLabel } from '../src/world/roadNames';
import { placeAt } from '../src/world/settlements';
import { createWorld } from '../src/world/world';
import { Cruise } from '../src/vehicle/cruise';
import { worldGround } from '../src/vehicle/ground';
import { spawnPose } from '../src/vehicle/placement';
import { RouteTracker } from '../src/vehicle/route';
import { CAR, MOTORCYCLE, TRUCK, type VehicleSpec } from '../src/vehicle/specs';
import { Vehicle } from '../src/vehicle/vehicle';

const DT = 1 / 60;

/** Jazda w trybie cruise; na każdym skrzyżowaniu losowy wybór wylotu. */
function cruiseRun(seedText: string, minutes: number, spec: VehicleSpec = CAR) {
  const world = createWorld(seedFromString(seedText));
  const ground = worldGround(world);
  const car = new Vehicle(spec);
  // Długość pojazdu z naczepą: start musi być płaski na całej długości zestawu.
  const span = spec.halfLength * 2 + (spec.trailer ? spec.trailer.hitch + spec.trailer.length : 0);
  const pose = spawnPose(world, span);
  car.place(pose.x, pose.z, pose.yaw, ground);
  const route = new RouteTracker();
  const builtUp = (x: number, z: number) => {
    const s = placeAt(world.settlements, x, z, REGION_SIZE);
    return s !== null && s.kind !== 'factory';
  };
  const cruise = new Cruise(builtUp);
  cruise.active = true;
  cruise.speed = Math.min(130 / 3.6, spec.maxSpeed);
  const rng = new Rng(7);
  let steps = 0;
  let onAsphalt = 0;
  let junctions = 0;
  let lastEdge = '';
  let maxStop = 0;
  let stopped = 0;
  let decided = false;
  let turns = 0;
  let plannedTurn = false;
  for (let t = 0; t < minutes * 60; t += DT) {
    route.update(world, car.x, car.z, car.yaw, car.y);
    const id = route.leg?.edge.id ?? '';
    if (id !== lastEdge) {
      if (plannedTurn) turns++;
      plannedTurn = false;
      junctions++;
      lastEdge = id;
      decided = false;
    }
    // Decyzja przed miejscem rozwidlenia: przy autostradzie to początek zjazdu, nie sam węzeł.
    if (!decided && route.decision(world) < 400) {
      decided = true;
      // Zjazd z autostrady bierzemy zawsze (leży na prawo od jazdy prosto), dalej losowo.
      const rampAhead = route.exits(world).some((x) => x.leg.edge.ramp?.exit);
      route.select(world, rampAhead ? 1 : rng.pick([-1, 0, 1] as const));
      const next = route.next(world);
      plannedTurn = next !== null && (next.leg.edge.kind === 'ramp' || Math.abs(next.angle) > 0.6);
    }
    car.update(DT, cruise.input(world, car, route), ground);
    steps++;
    if (car.surface === 'asphalt') onAsphalt++;
    stopped = car.speed < 1 ? stopped + DT : 0;
    maxStop = Math.max(maxStop, stopped);
  }
  return { world, car, route, steps, onAsphalt, junctions, maxStop, turns };
}

describe('tryb cruise', () => {
  it('jedzie sam przez 10 minut po skrzyżowaniach wybieranych strzałkami i nie zjeżdża z jezdni', () => {
    const r = cruiseRun('mazury', 10);
    expect(r.onAsphalt / r.steps).toBeGreaterThan(0.995);
    // Odcinki autostrad między węzłami mają teraz po kilka km, więc skrzyżowań jest mniej niż w MVP.
    expect(r.junctions).toBeGreaterThanOrEqual(3);
    expect(r.turns).toBeGreaterThan(0);
    expect(r.car.distance).toBeGreaterThan(8000);
    expect(r.maxStop).toBeLessThan(1);
  }, 120_000);

  it('tirem i motocyklem też', () => {
    for (const spec of [TRUCK, MOTORCYCLE]) {
      const r = cruiseRun('endless road', 5, spec);
      expect(r.onAsphalt / r.steps, spec.name).toBeGreaterThan(0.99);
      expect(r.maxStop).toBeLessThan(1);
    }
  }, 120_000);

  it('na innym świecie też', () => {
    const r = cruiseRun('bieszczady', 6);
    expect(r.onAsphalt / r.steps).toBeGreaterThan(0.995);
    expect(r.junctions).toBeGreaterThan(2);
    expect(r.maxStop).toBeLessThan(1);
  }, 120_000);
});

describe('drogowskazy', () => {
  it('wyloty mają strzałki, numery dróg i cele', () => {
    const world = createWorld(seedFromString('mazury'));
    const route = new RouteTracker();
    const pose = spawnPose(world);
    route.update(world, pose.x, pose.z, pose.yaw);
    const exits = route.exits(world);
    expect(exits.length).toBeGreaterThan(0);
    for (const x of exits) {
      expect(x.arrow).toMatch(/[↑↖←↗→↓]/);
      expect(x.destination.length).toBeGreaterThan(2);
      // Zjazd odchodzi przed węzłem (gałąź), pozostałe wyloty zaczynają się za nim.
      if (x.branch > 0) expect(x.distance).toBeGreaterThan(0);
      else expect(x.distance).toBeGreaterThan(route.remaining);
    }
    // Wyloty są posortowane od lewej do prawej.
    for (let k = 1; k < exits.length; k++) expect(exits[k - 1]!.angle).toBeGreaterThanOrEqual(exits[k]!.angle);
    expect(roadLabel(world.seed, route.leg!.edge).text).toMatch(/^A\d+$/);
  });
});
