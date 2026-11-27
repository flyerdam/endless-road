import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { LEVEL_HEIGHT } from '../src/world/junctions';
import { samplePoint, type RoadEdge } from '../src/world/roads';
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

/** Pierwszy węzeł (spiralnie od (0, 0)) z autostradą nad placem i czterema zjazdami. */
function findInterchange(): { i: number; j: number } {
  for (let r = 0; r < 12; r++) {
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        const L = world.roads.layout(i, j);
        if (L.pairs.some((p) => p.level > 0 && p.ramps.length === 4)) return { i, j };
      }
    }
  }
  throw new Error('brak węzła ze zjazdami');
}

describe('węzły autostradowe', () => {
  const { i, j } = findInterchange();
  const L = world.roads.layout(i, j);
  const pair = L.pairs.find((p) => p.ramps.length === 4)!;
  const node = world.roads.grid.node(i, j);
  const highwayTo = (nb: [number, number]) => world.roads.edgesOfNode(i, j).find((e) => e.kind === 'highway' && (e.a.i === nb[0] && e.a.j === nb[1] || e.b.i === nb[0] && e.b.j === nb[1]))!;

  it('autostrada przechodzi nad placem wiaduktem, a drogi naziemne pod nią', () => {
    const e = highwayTo(pair.a);
    const fromA = e.a.i === i && e.a.j === j;
    const yNode = fromA ? e.ys[0]! : e.ys[e.count - 1]!;
    expect(yNode).toBeCloseTo(node.y + LEVEL_HEIGHT[pair.level]!, 6);
    // Nad samym węzłem jest płyta mostu.
    const top = world.roadAt(node.x, node.z, yNode)!;
    expect(top.kind).toBe('highway');
    expect(top.deck).toBe(true);
    // Na poziomie placu: plac skrzyżowania, a teren nie jest nasypany do poziomu autostrady.
    const below = world.roadAt(node.x, node.z, node.y)!;
    expect(below.kind).toBe('junction');
    expect(world.heightAt(node.x, node.z)).toBeLessThan(node.y + 1);
  });

  it('pojazd przejeżdża drogą naziemną pod wiaduktem bez wskakiwania na most', () => {
    const e = L.ground.map((l) => world.roads.edge(i, j, l.i, l.j, l.kind, l.routes))[0]!;
    const fromA = e.a.i === i && e.a.j === j;
    const pose = poseOnEdge(world, e, fromA ? 14 : e.count - 15, fromA ? -1 : 1);
    const car = new Vehicle(CAR);
    car.place(pose.x, pose.z, pose.yaw, ground);
    let maxY = -Infinity;
    let near = 0;
    // Jedziemy prosto do węzła i kończymy na placu (dalej na wprost może nie być drogi).
    for (let t = 0; t < 12; t += DT) {
      car.update(DT, { steer: 0, throttle: 0.5, brake: 0, handbrake: false, autopilot: false }, ground);
      const d = Math.hypot(car.x - node.x, car.z - node.z);
      if (d < 30) {
        near++;
        maxY = Math.max(maxY, car.y);
      }
      if (d < 4) break;
    }
    expect(near).toBeGreaterThan(0);
    expect(maxY).toBeLessThan(node.y + 2);
  });

  it('ma cztery zjazdy i wjazdy łączące autostradę z drogą poprzeczną (skrzyżowania T) albo z placem', () => {
    const ramps = world.roads.rampsOf(i, j);
    expect(ramps.length).toBe(4);
    for (const r of ramps) {
      const info = r.ramp!;
      const atHighway = samplePoint(info.highway, info.attachS);
      const end = info.exit ? 0 : r.count - 1;
      const other = info.exit ? r.count - 1 : 0;
      expect(Math.hypot(r.xs[end]! - atHighway.x, r.zs[end]! - atHighway.z)).toBeLessThan(10);
      expect(r.ys[end]).toBeCloseTo(atHighway.y, 3);
      if (info.road) {
        // Koniec na osi drogi poprzecznej, na jej wysokości, kawałek od placu.
        const p = samplePoint(info.road.edge, info.road.s);
        expect(Math.hypot(r.xs[other]! - p.x, r.zs[other]! - p.z)).toBeLessThan(0.01);
        expect(r.ys[other]).toBeCloseTo(p.y, 6);
        expect(Math.hypot(p.x - node.x, p.z - node.z)).toBeGreaterThan(L.plaza + 20);
      } else {
        expect(Math.hypot(r.xs[other]! - node.x, r.zs[other]! - node.z)).toBeLessThan(L.plaza + 1);
        expect(r.ys[other]).toBeCloseTo(node.y, 6);
      }
    }
    // Na placu nie kończy się żaden zjazd, jeśli są drogi poprzeczne po obu stronach.
    expect(ramps.some((r) => r.ramp!.road)).toBe(true);
  });

  it('cruise zjeżdża z autostrady, przejeżdża plac pod wiaduktem i wraca na autostradę', () => {
    // Start: autostrada od strony a, 1,6 km przed węzłem, w stronę węzła.
    const e = highwayTo(pair.a);
    const fromA = e.a.i === i && e.a.j === j;
    const k = Math.round(1600 / 5);
    const pose = poseOnEdge(world, e, fromA ? k : e.count - 1 - k, fromA ? -1 : 1);
    const car = new Vehicle(CAR);
    car.place(pose.x, pose.z, pose.yaw, ground);
    const route = new RouteTracker();
    const cruise = new Cruise(() => false);
    cruise.active = true;
    cruise.speed = 110 / 3.6;
    const seen: RoadEdge['kind'][] = [];
    const wantRamp = (exit: boolean) => {
      const options = route.exits(world);
      const idx = options.findIndex((x) => x.leg.edge.kind === 'ramp' && x.leg.edge.ramp!.exit === exit);
      if (idx < 0) return;
      const current = route.next(world)!;
      const cur = options.findIndex((x) => x.leg.edge.id === current.leg.edge.id);
      for (let n = 0; n < Math.abs(idx - cur); n++) route.select(world, idx > cur ? 1 : -1);
    };
    let onAsphalt = 0;
    let steps = 0;
    for (let t = 0; t < 150; t += DT) {
      route.update(world, car.x, car.z, car.yaw, car.y);
      const leg = route.leg;
      if (leg && seen[seen.length - 1] !== leg.edge.kind) {
        seen.push(leg.edge.kind);
      }
      if (leg?.edge.kind === 'highway' && !seen.includes('ramp')) wantRamp(true);
      // Na końcu zjazdu (na placu) wybieramy wjazd z powrotem na autostradę.
      if (leg?.edge.ramp?.exit || (leg && leg.edge.kind !== 'highway' && leg.edge.kind !== 'ramp')) wantRamp(false);
      car.update(DT, cruise.input(world, car, route), ground);
      steps++;
      if (car.surface === 'asphalt') onAsphalt++;
      if (seen.length >= 4 && leg?.edge.kind === 'highway' && route.remaining < leg.edge.length - 300) break;
    }
    // Autostrada → zjazd → droga przez plac (albo od razu wjazd) → … → autostrada.
    expect(seen[0]).toBe('highway');
    expect(seen[1]).toBe('ramp');
    expect(seen[seen.length - 1]).toBe('highway');
    expect(onAsphalt / steps).toBeGreaterThan(0.99);
  }, 60_000);
});

describe('węzły autostrada–autostrada', () => {
  const w = createWorld(seedFromString('polska'));
  const g = worldGround(w);
  // Węzeł, w którym krzyżują się dwie autostrady przelotowe (koniczyna).
  let node: [number, number] = [0, 0];
  for (let j = -10; j <= 10; j++) for (let i = -10; i <= 10; i++) if (w.roads.layout(i, j).pairs.length >= 2) node = [i, j];
  const [i, j] = node;
  const links = w.roads.rampsOf(i, j).filter((r) => r.ramp?.target);

  it('ma łącznice na wszystkie skręty, które nie przecinają autostrad', () => {
    expect(links.length).toBe(8);
    const arms = w.roads.edgesOfNode(i, j).filter((e) => e.kind === 'highway');
    for (const c of links) {
      for (let k = 0; k < c.count; k += 3) {
        if (c.ss[k]! < 160 || c.ss[k]! > c.length - 160) continue;
        for (const a of arms) {
          for (let q = 0; q < a.count; q += 2) expect(Math.hypot(a.xs[q]! - c.xs[k]!, a.zs[q]! - c.zs[k]!), c.id).toBeGreaterThan(20);
        }
      }
    }
  });

  for (const kind of ['prawo', 'lewo (pętla)'] as const) {
    it(`cruise przejeżdża łącznicą z autostrady na autostradę: skręt w ${kind}`, () => {
      // Łącznica w prawo zaczyna się przed węzłem, pętla za nim (na ramieniu przelotowym).
      const c = links.find((r) => (kind === 'prawo' ? r.id.length > 0 && r.ramp!.reach > 300 : r.ramp!.reach < 300))!;
      const info = c.ramp!;
      const h = info.highway;
      // Start na ramieniu X (z identyfikatora łącznicy), 1 km przed węzłem, w stronę węzła.
      const [xi, xj] = /:(-?\d+),(-?\d+)>/.exec(c.id)!.slice(1).map(Number) as [number, number];
      const X = w.roads.edgesOfNode(i, j).find((e) => (e.a.i === xi && e.a.j === xj) || (e.b.i === xi && e.b.j === xj))!;
      const fromA = X.a.i === i && X.a.j === j;
      const k = Math.round(Math.min(1000, X.length * 0.4) / 5);
      const pose = poseOnEdge(w, X, fromA ? k : X.count - 1 - k, fromA ? -1 : 1);
      void h;
      const car = new Vehicle(CAR);
      car.place(pose.x, pose.z, pose.yaw, g);
      const route = new RouteTracker();
      const cruise = new Cruise(() => false);
      cruise.active = true;
      cruise.speed = 100 / 3.6;
      const seen: string[] = [];
      let onAsphalt = 0;
      let steps = 0;
      for (let t = 0; t < 150; t += DT) {
        route.update(w, car.x, car.z, car.yaw, car.y);
        const leg = route.leg;
        if (leg && seen[seen.length - 1] !== leg.edge.id) seen.push(leg.edge.id);
        const options = route.exits(w);
        const idx = options.findIndex((x) => x.leg.edge.id === c.id);
        if (idx >= 0) {
          const cur = options.findIndex((x) => x.leg.edge.id === route.next(w)?.leg.edge.id);
          for (let n = 0; n < Math.abs(idx - cur); n++) route.select(w, idx > cur ? 1 : -1);
        }
        car.update(DT, cruise.input(w, car, route), g);
        steps++;
        if (car.surface === 'asphalt') onAsphalt++;
        if (seen.includes(c.id) && leg?.edge.id === info.target!.highway.id) break;
      }
      expect(seen).toContain(c.id);
      // Po łącznicy jedziemy autostradą docelową.
      expect(seen.indexOf(info.target!.highway.id)).toBeGreaterThan(seen.indexOf(c.id));
      expect(onAsphalt / steps).toBeGreaterThan(0.99);
    }, 60_000);
  }
});
