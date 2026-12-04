import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { buildChunkGeometry, CHUNK_SIZE, meshHeightAt } from '../src/world/chunkGeometry';
import { BARRIER_HALF } from '../src/world/roadProfile';
import { createWorld } from '../src/world/world';
import { worldGround, type Ground } from '../src/vehicle/ground';
import { poseOnEdge, spawnPose } from '../src/vehicle/placement';
import { CAR, MOTORCYCLE, OFFROAD, TRUCK, type SurfaceKind } from '../src/vehicle/specs';
import { NO_INPUT, Vehicle, type DriveInput } from '../src/vehicle/vehicle';

const world = createWorld(seedFromString('mazury'));
const DT = 1 / 60;

/** Sztuczny grunt: płaszczyzna y = slope · (−z) z jedną nawierzchnią i bez dróg. */
function flatGround(surface: SurfaceKind = 'asphalt', slope = 0): Ground {
  return { sample: (_x, z) => ({ y: -z * slope, surface }), road: () => null };
}

function drive(car: Vehicle, ground: Ground, input: DriveInput, seconds: number, each?: () => void) {
  for (let t = 0; t < seconds; t += DT) {
    car.update(DT, input, ground);
    each?.();
  }
}

const FULL: DriveInput = { ...NO_INPUT, throttle: 1 };

describe('powierzchnia terenu', () => {
  it('meshHeightAt leży na trójkątach rysowanej siatki', () => {
    const cx = 1;
    const cz = 1;
    const g = buildChunkGeometry(world, cx, cz, 0);
    const triangles = 64 * 64 * 2;
    for (let t = 0; t < triangles; t += 97) {
      const o = t * 9;
      const p = g.positions;
      const x = (p[o]! + p[o + 3]! + p[o + 6]!) / 3 + cx * CHUNK_SIZE;
      const y = (p[o + 1]! + p[o + 4]! + p[o + 7]!) / 3;
      const z = (p[o + 2]! + p[o + 5]! + p[o + 8]!) / 3 + cz * CHUNK_SIZE;
      expect(meshHeightAt(world.heightAt, x, z)).toBeCloseTo(y, 3);
    }
  });
});

describe('zapytanie o drogę', () => {
  const e = world.roads.edgesOfNode(...world.roads.grid.metro(0, 0)).find((x) => x.kind === 'highway')!;
  const k = Math.floor(e.count / 2);
  const tx = e.xs[k + 1]! - e.xs[k]!;
  const tz = e.zs[k + 1]! - e.zs[k]!;
  const len = Math.sqrt(tx * tx + tz * tz);

  it('na osi autostrady: jezdnia, bariera, zerowe przesunięcie', () => {
    const hit = world.roadAt(e.xs[k]!, e.zs[k]!)!;
    expect(hit.kind).toBe('highway');
    expect(Math.abs(hit.offset)).toBeLessThan(0.01);
    expect(hit.inside).toBeCloseTo(11.5, 1);
    expect(hit.barrier).toBe(true);
    expect(hit.y).toBeCloseTo(e.ys[k]!, 3);
  });

  it('przesunięcie w prawo od kierunku osi jest dodatnie', () => {
    // Prawa normalna (−tz, tx).
    const hit = world.roadAt(e.xs[k]! - (tz / len) * 5, e.zs[k]! + (tx / len) * 5)!;
    expect(hit.offset).toBeCloseTo(5, 1);
    expect(hit.tx * tx + hit.tz * tz).toBeGreaterThan(0);
  });

  it('daleko od drogi nie ma jezdni', () => {
    const hit = world.roadAt(e.xs[k]! - (tz / len) * 60, e.zs[k]! + (tx / len) * 60);
    expect(hit === null || hit.inside < 0).toBe(true);
  });
});

describe('model jazdy', () => {
  it('auto rozpędza się do 100 km/h w rozsądnym czasie i osiąga ok. 160 km/h', () => {
    const car = new Vehicle(CAR);
    const ground = flatGround();
    car.place(0, 0, 0, ground);
    let t100 = 0;
    for (let t = 0; t < 90; t += DT) {
      car.update(DT, FULL, ground);
      if (!t100 && car.speed * 3.6 >= 100) t100 = t;
    }
    expect(t100).toBeGreaterThan(6);
    expect(t100).toBeLessThan(11);
    expect(car.speed * 3.6).toBeGreaterThan(155);
    expect(car.speed * 3.6).toBeLessThan(161);
  });

  it('hamuje ze 100 km/h na mniej niż 60 m i nie zaczyna cofać sama', () => {
    const car = new Vehicle(CAR);
    const ground = flatGround();
    car.place(0, 0, 0, ground);
    car.speed = 100 / 3.6;
    const start = car.z;
    drive(car, ground, { ...NO_INPUT, brake: 1 }, 5, () => {
      if (car.speed === 0) car.speed = 0;
    });
    expect(car.speed).toBeLessThanOrEqual(0);
    // Po zatrzymaniu S cofa, więc sprawdzamy drogę hamowania z osobnego przejazdu.
    const car2 = new Vehicle(CAR);
    car2.place(0, 0, 0, ground);
    car2.speed = 100 / 3.6;
    while (car2.speed > 0) car2.update(DT, { ...NO_INPUT, brake: 1 }, ground);
    expect(start - car2.z).toBeLessThan(60);
    // Po puszczeniu hamulca auto stoi (bez pełzania, ok. 1 cm/s).
    drive(car2, ground, NO_INPUT, 3);
    expect(Math.abs(car2.speed)).toBeLessThan(0.05);
  });

  it('skręca w prawo klawiszem w prawo, z ograniczonym przyspieszeniem bocznym', () => {
    const car = new Vehicle(CAR);
    const ground = flatGround();
    car.place(0, 0, 0, ground);
    car.speed = 90 / 3.6;
    let worst = 0;
    drive(car, ground, { ...FULL, steer: 1 }, 3, () => (worst = Math.max(worst, Math.abs(car.latAccel))));
    // yaw rośnie w lewo, więc skręt w prawo go zmniejsza; jedziemy w stronę +x.
    expect(car.yaw).toBeLessThan(-0.3);
    expect(car.x).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(CAR.maxLateralAccel + 1e-6);
  });

  it('terenówka: na asfalcie wolniejsza od auta, na trawie wyraźnie szybsza, na gruncie daje radę', () => {
    const top = (spec: typeof CAR, surface: SurfaceKind) => {
      const v = new Vehicle(spec);
      const g = flatGround(surface);
      v.place(0, 0, 0, g);
      drive(v, g, FULL, 90);
      return v.speed * 3.6;
    };
    expect(top(OFFROAD, 'asphalt')).toBeLessThan(top(CAR, 'asphalt'));
    expect(top(OFFROAD, 'grass')).toBeGreaterThan(top(CAR, 'grass') + 20);
    // Na gruncie o prędkości decyduje opór powietrza, więc terenówka nie jest szybsza, tylko nie wolniejsza o wiele.
    expect(top(OFFROAD, 'dirt')).toBeGreaterThan(top(CAR, 'dirt') - 10);
  });

  it('na trawie jedzie wolniej, a pod górę przyspiesza wyraźnie wolniej', () => {
    const grass = new Vehicle(CAR);
    const g = flatGround('grass');
    grass.place(0, 0, 0, g);
    drive(grass, g, FULL, 60);
    expect(grass.speed * 3.6).toBeGreaterThan(35);
    expect(grass.speed * 3.6).toBeLessThan(60);

    // Jedziemy w stronę −z, a teren wznosi się w tę stronę (6%).
    const hill = flatGround('asphalt', 0.06);
    const to100 = (ground: Ground) => {
      const car = new Vehicle(CAR);
      car.place(0, 0, 0, ground);
      for (let t = 0; t < 30; t += DT) {
        car.update(DT, FULL, ground);
        if (car.speed * 3.6 >= 100) return t;
      }
      return Infinity;
    };
    expect(to100(hill)).toBeGreaterThan(to100(flatGround()) * 1.1);
    const climb = new Vehicle(CAR);
    climb.place(0, 0, 0, hill);
    drive(climb, hill, FULL, 90);
    expect(climb.pitch).toBeGreaterThan(0.05);
  });

  it('bez gazu auto stacza się z zbocza, a hamulec ręczny je trzyma', () => {
    const hill = flatGround('asphalt', 0.15);
    const rolling = new Vehicle(CAR);
    rolling.place(0, 0, 0, hill);
    drive(rolling, hill, NO_INPUT, 5);
    // Zbocze opada ku +z, więc bez hamulca auto jedzie w dół.
    expect(rolling.z).toBeGreaterThan(1);
    const parked = new Vehicle(CAR);
    parked.place(0, 0, 0, hill);
    drive(parked, hill, { ...NO_INPUT, handbrake: true }, 8);
    expect(Math.abs(parked.z)).toBeLessThan(0.5);
  });
});

describe('jazda po prawdziwej autostradzie', () => {
  const ground = worldGround(world);

  it('z samym gazem asystent pasa prowadzi auto po jezdni przez kilka kilometrów', () => {
    const car = new Vehicle(CAR);
    const pose = spawnPose(world);
    car.place(pose.x, pose.z, pose.yaw, ground);
    let onAsphalt = 0;
    let steps = 0;
    let assisted = 0;
    drive(car, ground, FULL, 150, () => {
      steps++;
      if (car.surface === 'asphalt') onAsphalt++;
      if (car.assistActive) assisted++;
    });
    expect(car.distance).toBeGreaterThan(4000);
    expect(onAsphalt / steps).toBeGreaterThan(0.99);
    expect(assisted / steps).toBeGreaterThan(0.6);
  });

  it('bariera w pasie rozdziału nie daje się przejechać', () => {
    const e = world.roads.edgesOfNode(...world.roads.grid.metro(0, 0)).find((x) => x.kind === 'highway' && x.count > 200)!;
    const pose = poseOnEdge(world, e, Math.floor(e.count / 2), 1);
    const car = new Vehicle(CAR);
    car.place(pose.x, pose.z, pose.yaw, ground);
    car.speed = 100 / 3.6;
    const side = Math.sign(world.roadAt(car.x, car.z)!.offset);
    let touched = false;
    drive(car, ground, { ...FULL, steer: -1 }, 4, () => {
      const hit = world.roadAt(car.x, car.z);
      if (!hit || hit.kind !== 'highway' || !hit.barrier) return;
      expect(Math.sign(hit.offset)).toBe(side);
      expect(Math.abs(hit.offset)).toBeGreaterThan(BARRIER_HALF + CAR.halfWidth - 0.05);
      touched ||= car.touching;
    });
    expect(touched).toBe(true);
  });
});

describe('motocykl i tir', () => {
  it('każdy pojazd ma inną prędkość maksymalną i przyspieszenie', () => {
    const result = (spec: typeof CAR) => {
      const v = new Vehicle(spec);
      const g = flatGround();
      v.place(0, 0, 0, g);
      let t100 = Infinity;
      for (let t = 0; t < 120; t += DT) {
        v.update(DT, FULL, g);
        if (t100 === Infinity && v.speed * 3.6 >= 80) t100 = t;
      }
      return { top: v.speed * 3.6, t80: t100 };
    };
    const car = result(CAR);
    const bike = result(MOTORCYCLE);
    const truck = result(TRUCK);
    expect(bike.top).toBeGreaterThan(car.top + 10);
    expect(truck.top).toBeGreaterThan(85);
    expect(truck.top).toBeLessThan(91);
    expect(bike.t80).toBeLessThan(car.t80);
    expect(truck.t80).toBeGreaterThan(car.t80 * 2);
  });

  it('motocykl składa się w stronę zakrętu i nie przewraca się', () => {
    const bike = new Vehicle(MOTORCYCLE);
    const g = flatGround();
    bike.place(0, 0, 0, g);
    bike.speed = 20;
    // Start na 4. biegu: na 1. przednie koło by się oderwało (wheelie) i motocykl nie skręca.
    bike.gear = 3;
    const gentle: DriveInput = { ...NO_INPUT, throttle: 0.6 };
    drive(bike, g, { ...gentle, steer: -1 }, 2.5);
    // Skręt w lewo: dodatni roll (prawa strona w górę).
    expect(bike.lean).toBeGreaterThan(0.1);
    drive(bike, g, { ...gentle, steer: 1 }, 3);
    // Kierunek przechyłu jest w prawo. Przechył zależy od przyspieszenia bocznego: przy największym
    // (8,5 m/s²) to atan(a/g) ≈ 0,71 rad, z przeregulowaniem przy zmianie kierunku do ok. 0,9.
    // Motocykl nie leży, dopóki przechył nie zbliża się do π/2.
    expect(bike.lean).toBeLessThan(0);
    expect(Math.abs(bike.lean)).toBeLessThan(0.95);
    expect(bike.roll).toBe(0);
  });

  it('naczepa tira idzie za ciągnikiem i po zakręcie się prostuje', () => {
    const truck = new Vehicle(TRUCK);
    const g = flatGround();
    truck.place(0, 0, 0, g);
    // Naczepę odczytujemy za każdym razem: obiekt widoku jest nowy po każdej klatce.
    const trailer = () => truck.trailer!;
    const dist = () => Math.hypot(trailer().x - truck.x, trailer().z - truck.z);
    const expected = TRUCK.trailer!.hitch + TRUCK.trailer!.length;
    expect(dist()).toBeCloseTo(expected, 5);
    truck.speed = 10;
    drive(truck, g, { ...NO_INPUT, throttle: 0.3, steer: 1 }, 4);
    // W zakręcie naczepa ma inny kurs niż ciągnik (przegub).
    expect(Math.abs(truck.yaw - trailer().yaw)).toBeGreaterThan(0.1);
    drive(truck, g, { ...NO_INPUT, throttle: 0.3 }, 20);
    expect(Math.abs(truck.yaw - trailer().yaw)).toBeLessThan(0.02);
    expect(dist()).toBeLessThanOrEqual(expected + 1e-6);
  });
});

describe('poślizg', () => {
  const place = (spec = CAR) => {
    const car = new Vehicle(spec);
    car.laneAssist = false;
    car.place(0, 0, 0, flatGround());
    return car;
  };

  it('na asfalcie zwykły zakręt nie wywołuje poślizgu', () => {
    const car = place();
    const g = flatGround('asphalt');
    drive(car, g, FULL, 6);
    let worst = 0;
    // Zwykły zakręt: kierownica do połowy (ok. 0,3 g), bo pełny skręt przy tej prędkości to już granica przyczepności.
    drive(car, g, { ...FULL, throttle: 0.5, steer: 0.4 }, 4, () => (worst = Math.max(worst, Math.abs(car.side))));
    expect(car.speed).toBeGreaterThan(15);
    // Próg 0,5 m/s to kąt znoszenia ok. 1° przy ok. 27 m/s.
    expect(worst).toBeLessThan(0.5);
    expect(car.skid).toBe(0);
  });

  it('na trawie ostry skręt przy dużej prędkości: auto sunie bokiem', () => {
    const car = place();
    drive(car, flatGround('asphalt'), FULL, 8);
    let worst = 0;
    drive(car, flatGround('grass'), { ...NO_INPUT, steer: 1 }, 1.5, () => (worst = Math.max(worst, Math.abs(car.side))));
    expect(worst).toBeGreaterThan(1);
  });

  it('ręczny w zakręcie: tył ucieka, opony piszczą, auto zwalnia', () => {
    const car = place();
    const g = flatGround('asphalt');
    drive(car, g, FULL, 6);
    const v0 = car.speed;
    const yaw0 = car.yaw;
    let skid = 0;
    drive(car, g, { ...NO_INPUT, steer: -1, handbrake: true }, 2, () => {
      skid = Math.max(skid, car.skid);
    });
    expect(skid).toBeGreaterThan(0.5);
    // Zablokowany tył traci przyczepność i auto się obraca (ponad 0,5 rad w 2 s).
    expect(Math.abs(car.yaw - yaw0)).toBeGreaterThan(0.5);
    expect(car.speed).toBeLessThan(v0);
  });

  it('ostre ruszanie z miejsca na trawie: buksowanie (dym spod opon)', () => {
    // Na asfalcie 230 N·m w 1. biegu jest na granicy przyczepności; na trawie koła buksują wyraźnie.
    const car = place();
    car.update(DT, FULL, flatGround('grass'));
    expect(car.skid).toBeGreaterThan(0.3);
  });
});
