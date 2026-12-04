import { describe, expect, it } from 'vitest';
import { SkidMarks } from '../src/render/skidMarks';
import { TireEffects } from '../src/render/tireEffects';
import type { Ground } from '../src/vehicle/ground';
import { CAR, type SurfaceKind } from '../src/vehicle/specs';
import { NO_INPUT, Vehicle, type DriveInput } from '../src/vehicle/vehicle';

const DT = 1 / 60;

function flatGround(surface: SurfaceKind): Ground {
  return { sample: () => ({ y: 0, surface }), road: () => null };
}

function newCar(ground: Ground): Vehicle {
  const car = new Vehicle(CAR);
  car.laneAssist = false;
  car.place(0, 0, 0, ground);
  return car;
}

function drive(car: Vehicle, ground: Ground, input: DriveInput, seconds: number, each: () => void) {
  for (let t = 0; t < seconds; t += DT) {
    car.update(DT, input, ground);
    each();
  }
}

/** Ile czworokątów śladu jest narysowanych. */
const quads = (marks: SkidMarks) => marks.mesh.geometry.drawRange.count / 6;
/** Ile cząstek jest teraz widocznych. */
const visible = (fx: TireEffects) => Array.from(fx.points.geometry.getAttribute('alpha').array).filter((a) => a > 0).length;

describe('ślady opon', () => {
  const asphalt = flatGround('asphalt');

  it('zwykła jazda nie zostawia śladów', () => {
    const car = newCar(asphalt);
    const marks = new SkidMarks();
    drive(car, asphalt, { ...NO_INPUT, throttle: 0.6 }, 8, () => marks.update(car, 0, 0, 1));
    expect(quads(marks)).toBe(0);
  });

  it('ręczny w zakręcie zostawia ślady za kołami, skończone i w pobliżu auta', () => {
    const car = newCar(asphalt);
    const marks = new SkidMarks();
    drive(car, asphalt, { ...NO_INPUT, throttle: 1 }, 6, () => marks.update(car, 0, 0, 1));
    drive(car, asphalt, { ...NO_INPUT, throttle: 0.6, steer: -1, handbrake: true }, 2.5, () => marks.update(car, 0, 0, 1));
    marks.update(null, 0, 0, 1);
    const n = quads(marks);
    expect(n).toBeGreaterThan(5);

    const pos = marks.mesh.geometry.getAttribute('position').array;
    const col = marks.mesh.geometry.getAttribute('color').array;
    const offset = marks.mesh.position;
    for (let i = 0; i < n * 12; i++) expect(Number.isFinite(pos[i]!)).toBe(true);
    for (let q = 0; q < n * 4; q++) {
      const alpha = col[q * 4 + 3]!;
      expect(alpha).toBeGreaterThanOrEqual(0);
      expect(alpha).toBeLessThanOrEqual(0.61);
      // Wierzchołki leżą tuż przy drodze auta (kotwica + przesunięcie siatki daje współrzędne świata).
      const wx = pos[q * 3]! + offset.x;
      const wz = pos[q * 3 + 2]! + offset.z;
      expect(Math.abs(wx)).toBeLessThan(200);
      expect(Math.abs(wz)).toBeLessThan(300);
      expect(pos[q * 3 + 1]).toBeGreaterThan(0);
      expect(pos[q * 3 + 1]).toBeLessThan(0.2);
    }
    // Ślad wygasa na końcach: są wierzchołki bez krycia i z kryciem.
    const alphas = Array.from({ length: n * 4 }, (_, q) => col[q * 4 + 3]!);
    expect(Math.min(...alphas)).toBe(0);
    expect(Math.max(...alphas)).toBeGreaterThan(0.2);
  });

  it('siatka podąża za przesunięciem początku układu (floating origin)', () => {
    const car = newCar(asphalt);
    const marks = new SkidMarks();
    drive(car, asphalt, { ...NO_INPUT, throttle: 1 }, 5, () => marks.update(car, 0, 0, 1));
    drive(car, asphalt, { ...NO_INPUT, steer: -1, handbrake: true }, 1.5, () => marks.update(car, 0, 0, 1));
    const before = { x: marks.mesh.position.x, z: marks.mesh.position.z };
    marks.update(car, 4096, -8192, 1);
    expect(marks.mesh.position.x).toBeCloseTo(before.x - 4096, 6);
    expect(marks.mesh.position.z).toBeCloseTo(before.z + 8192, 6);
  });

  it('clear() usuwa ślady, a woda ich nie zostawia', () => {
    const car = newCar(asphalt);
    const marks = new SkidMarks();
    drive(car, asphalt, { ...NO_INPUT, throttle: 1 }, 5, () => marks.update(car, 0, 0, 1));
    drive(car, asphalt, { ...NO_INPUT, steer: -1, handbrake: true }, 1.5, () => marks.update(car, 0, 0, 1));
    expect(quads(marks)).toBeGreaterThan(0);
    marks.clear();
    expect(quads(marks)).toBe(0);

    const water = flatGround('water');
    const boat = newCar(water);
    const wet = new SkidMarks();
    drive(boat, water, { ...NO_INPUT, throttle: 1 }, 5, () => wet.update(boat, 0, 0, 1));
    drive(boat, water, { ...NO_INPUT, steer: -1, handbrake: true }, 1.5, () => wet.update(boat, 0, 0, 1));
    expect(quads(wet)).toBe(0);
  });
});

describe('dym i kurz spod kół', () => {
  it('jazda prosto po asfalcie nie dymi i nie kurzy', () => {
    const g = flatGround('asphalt');
    const car = newCar(g);
    const fx = new TireEffects();
    drive(car, g, { ...NO_INPUT, throttle: 0.6 }, 8, () => fx.update(DT, car, 0, 0, 800, 1));
    expect(visible(fx)).toBe(0);
  });

  it('ręczny w zakręcie na asfalcie: dym z kół, tuż przy aucie', () => {
    const g = flatGround('asphalt');
    const car = newCar(g);
    const fx = new TireEffects();
    drive(car, g, { ...NO_INPUT, throttle: 1 }, 6, () => fx.update(DT, car, 0, 0, 800, 1));
    let peak = 0;
    drive(car, g, { ...NO_INPUT, throttle: 0.6, steer: -1, handbrake: true }, 2, () => {
      fx.update(DT, car, 0, 0, 800, 1);
      peak = Math.max(peak, visible(fx));
    });
    expect(peak).toBeGreaterThan(40);
    // Cząstki powstają przy kołach: żadna nie jest daleko od auta (poza chwilowym znoszeniem przez wiatr i pęd).
    const pos = fx.points.geometry.getAttribute('position').array;
    const alpha = fx.points.geometry.getAttribute('alpha').array;
    for (let i = 0; i < alpha.length; i++) {
      if (alpha[i]! <= 0) continue;
      expect(Math.hypot(pos[i * 3]! - car.x, pos[i * 3 + 2]! - car.z)).toBeLessThan(60);
    }
  });

  it('ruszanie na trawie: buksujące koła napędzane wzbijają kurz', () => {
    const g = flatGround('grass');
    const car = newCar(g);
    const fx = new TireEffects();
    let peak = 0;
    drive(car, g, { ...NO_INPUT, throttle: 1 }, 2, () => {
      fx.update(DT, car, 0, 0, 800, 1);
      peak = Math.max(peak, visible(fx));
    });
    expect(peak).toBeGreaterThan(20);
  });

  it('clear() usuwa wszystkie cząstki', () => {
    const g = flatGround('grass');
    const car = newCar(g);
    const fx = new TireEffects();
    drive(car, g, { ...NO_INPUT, throttle: 1 }, 2, () => fx.update(DT, car, 0, 0, 800, 1));
    expect(visible(fx)).toBeGreaterThan(0);
    fx.clear();
    expect(visible(fx)).toBe(0);
  });
});
