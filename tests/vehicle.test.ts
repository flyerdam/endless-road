import { describe, expect, it } from 'vitest';
import { seedFromString } from '../src/core/hash';
import { buildChunkGeometry, CHUNK_SIZE, meshHeightAt } from '../src/world/chunkGeometry';
import { BARRIER_HALF } from '../src/world/roadProfile';
import { createWorld } from '../src/world/world';
import { worldGround, type Ground } from '../src/vehicle/ground';
import { poseOnEdge, spawnPose } from '../src/vehicle/placement';
import { engineTorque, fullThrottleTorque } from '../src/vehicle/engine';
import { CAR, DEBUG, MOTORCYCLE, OFFROAD, TRUCK, VEHICLES, type SurfaceKind } from '../src/vehicle/specs';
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
  it('auto rozpędza się do 100 km/h w rozsądnym czasie i osiąga ok. 200 km/h', () => {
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
    expect(car.speed * 3.6).toBeGreaterThan(195);
    expect(car.speed * 3.6).toBeLessThan(201);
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

  it('skręca w prawo klawiszem w prawo, aż do granicy przyczepności opon (nie dalej)', () => {
    const car = new Vehicle(CAR);
    const ground = flatGround();
    car.place(0, 0, 0, ground);
    car.speed = 90 / 3.6;
    let worst = 0;
    drive(car, ground, { ...FULL, steer: 1 }, 3, () => (worst = Math.max(worst, Math.abs(car.latAccel))));
    // yaw rośnie w lewo, więc skręt w prawo go zmniejsza; jedziemy w stronę +x.
    expect(car.yaw).toBeLessThan(-0.3);
    expect(car.x).toBeGreaterThan(0);
    // Pełny skręt przy tej prędkości sięga przyczepności (ok. μ·g), ale opony nie dają więcej.
    expect(worst).toBeGreaterThan(CAR.maxLateralAccel * 0.9);
    expect(worst).toBeLessThan(9.81 * CAR.grip * 1.1);
  });

  it('terenówka: na asfalcie wolniejsza od auta, na trawie wyraźnie szybsza, na gruncie daje radę', () => {
    const speedAfter = (spec: typeof CAR, surface: SurfaceKind, seconds: number) => {
      const v = new Vehicle(spec);
      const g = flatGround(surface);
      v.place(0, 0, 0, g);
      drive(v, g, FULL, seconds);
      return v.speed * 3.6;
    };
    const top = (spec: typeof CAR, surface: SurfaceKind) => speedAfter(spec, surface, 90);
    expect(top(OFFROAD, 'asphalt')).toBeLessThan(top(CAR, 'asphalt'));
    // Na trawie obie dochodzą w końcu do oporów, więc różnicę widać w rozpędzaniu (opony terenowe, większy docisk).
    expect(speedAfter(OFFROAD, 'grass', 10)).toBeGreaterThan(speedAfter(CAR, 'grass', 10) + 20);
    // Na gruncie o prędkości decyduje opór powietrza, więc terenówka nie jest szybsza, tylko nie wolniejsza o wiele.
    expect(top(OFFROAD, 'dirt')).toBeGreaterThan(top(CAR, 'dirt') - 25);
  });

  it('na trawie jedzie wolniej, a pod górę przyspiesza wyraźnie wolniej', () => {
    const grass = new Vehicle(CAR);
    const g = flatGround('grass');
    grass.place(0, 0, 0, g);
    drive(grass, g, FULL, 60);
    // Trawa spowalnia wyraźnie, ale auto nie grzęźnie: prędkość końcowa to ok. 80% asfaltu (200 km/h).
    expect(grass.speed * 3.6).toBeGreaterThan(110);
    expect(grass.speed * 3.6).toBeLessThan(170);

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
    // Zwykły zakręt: lekko skręcona kierownica (ok. 0,3 g); pełny skręt przy tej prędkości to już jazda za granicą przyczepności.
    drive(car, g, { ...FULL, throttle: 0.5, steer: 0.1 }, 4, () => (worst = Math.max(worst, Math.abs(car.side))));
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
    // Sprzęgło rusza łagodnie, więc koła zaczynają buksować po chwili, nie w pierwszej klatce.
    let skid = 0;
    drive(car, flatGround('grass'), FULL, 1.5, () => (skid = Math.max(skid, car.skid)));
    expect(skid).toBeGreaterThan(0.3);
  });

  it('ręczny trzymany w zakręcie wprowadza w drift: duży kąt znoszenia, auto nie wybucha', () => {
    const car = place();
    const g = flatGround('asphalt');
    for (let t = 0; t < 30 && car.speed < 20; t += DT) car.update(DT, FULL, g);
    let angle = 0;
    drive(car, g, { ...NO_INPUT, throttle: 0.8, steer: -1, handbrake: true }, 3, () => {
      angle = Math.max(angle, Math.atan2(Math.abs(car.side), Math.max(1, Math.abs(car.speed))));
    });
    expect(angle).toBeGreaterThan(0.5);
    expect(Math.abs(car.speed)).toBeLessThan(25);
    expect(Number.isFinite(car.x + car.z + car.yaw)).toBe(true);
  });

  it('stan kół: buksują tylko napędzane, z nawierzchnią i obciążeniem do dymu i śladów', () => {
    const car = place();
    drive(car, flatGround('grass'), FULL, 1.5);
    expect(car.wheelViews).toHaveLength(4);
    for (const w of car.wheelViews) {
      expect(w.grounded).toBe(true);
      expect(w.surface).toBe('grass');
      expect(w.load).toBeGreaterThan(0.5);
    }
    const driven = car.wheelViews.filter((w) => w.driven);
    expect(driven.length).toBeGreaterThan(0);
    for (const w of car.wheelViews) {
      if (w.driven) {
        expect(w.kind).toBe(1);
        expect(w.slip).toBeGreaterThan(0.5);
      } else {
        expect(w.kind).toBe(0);
      }
    }
  });
});

describe('dachowanie i uderzenia karoserii', () => {
  /** Rampa tylko po prawej stronie (x > 0): prawe koła wjeżdżają w górę, lewe jadą po płaskim, więc auto się przewraca. */
  const ramp: Ground = {
    sample: (x, z) => ({ y: x > 0 && z < -30 ? Math.min(1.5, (-z - 30) * 0.25) : 0, surface: 'grass' }),
    road: () => null,
  };

  it('auto przewraca się na rampie, ale fizyka zostaje stabilna i auto wraca na koła', () => {
    const car = new Vehicle(CAR);
    car.laneAssist = false;
    car.place(0, 0, 0, ramp);
    car.speed = 35;
    let maxRoll = 0;
    let maxSpeed = 0;
    let maxHeight = 0;
    let minHeight = 0;
    let finite = true;
    drive(car, ramp, NO_INPUT, 60, () => {
      finite &&= Number.isFinite(car.x + car.y + car.z + car.speed);
      maxRoll = Math.max(maxRoll, Math.abs(car.roll));
      maxSpeed = Math.max(maxSpeed, car.speed);
      maxHeight = Math.max(maxHeight, car.y);
      minHeight = Math.min(minHeight, car.y);
    });
    // Przewróciło się naprawdę (przechył ponad 90°), ale bez eksplozji: energia nie rośnie, nic nie wylatuje w górę.
    expect(finite).toBe(true);
    expect(maxRoll).toBeGreaterThan(Math.PI / 2);
    expect(maxSpeed).toBeLessThan(36);
    expect(maxHeight).toBeLessThan(5);
    // Nadwozie leżące na dachu nie zapada się w grunt.
    expect(minHeight).toBeGreaterThan(-0.5);
    // Po chwili leżenia pomoc w stawianiu stawia auto na koła.
    expect(car.overturned).toBe(false);
    expect(Math.abs(car.roll)).toBeLessThan(0.3);
  });
});

describe('silnik i skrzynia biegów', () => {
  const e = CAR.engine;

  it('krzywa momentu ma szczyt w środku zakresu, a po zdjęciu gazu silnik hamuje', () => {
    const peak = fullThrottleTorque(e, e.peakRpm);
    expect(peak).toBeCloseTo(e.peakTorque, 0);
    expect(fullThrottleTorque(e, e.idleRpm)).toBeLessThan(peak);
    expect(fullThrottleTorque(e, e.redlineRpm)).toBeLessThan(peak);
    expect(engineTorque(e, 4000, 0)).toBeLessThan(0);
  });

  it('automat rusza na 1. biegu i wchodzi kolejno wyżej, obroty zostają w zakresie', () => {
    const car = new Vehicle(CAR);
    const g = flatGround();
    car.place(0, 0, 0, g);
    const seq: number[] = [];
    let minRpm = Infinity;
    let maxRpm = 0;
    drive(car, g, FULL, 30, () => {
      if (seq[seq.length - 1] !== car.gear) seq.push(car.gear);
      maxRpm = Math.max(maxRpm, car.rpm);
      if (car.speed > 8) minRpm = Math.min(minRpm, car.rpm);
    });
    expect(seq[0]).toBe(0);
    expect(seq).toEqual([...seq].sort((a, b) => a - b));
    expect(seq.length).toBeGreaterThanOrEqual(5);
    expect(maxRpm).toBeLessThanOrEqual(e.redlineRpm * 1.02);
    expect(minRpm).toBeGreaterThan(e.idleRpm);
  });

  it('skrzynia ręczna: automat nie zmienia biegu, zmiana następuje na żądanie', () => {
    const car = new Vehicle(CAR);
    const g = flatGround();
    car.place(0, 0, 0, g);
    car.toggleManual();
    expect(car.manual).toBe(true);
    drive(car, g, { ...NO_INPUT, throttle: 0.5 }, 8);
    expect(car.gear).toBe(0);
    car.shiftGear(1);
    drive(car, g, { ...NO_INPUT, throttle: 0.5 }, 1);
    expect(car.gear).toBe(1);
  });
});

describe('auto debug', () => {
  it('jest na liście pojazdów i rozpędza się do 1000 km/h', () => {
    expect(VEHICLES).toContain(DEBUG);
    const car = new Vehicle(DEBUG);
    const g = flatGround();
    car.place(0, 0, 0, g);
    drive(car, g, FULL, 120);
    expect(car.speed * 3.6).toBeGreaterThan(990);
    expect(car.speed * 3.6).toBeLessThan(1010);
  });
});
