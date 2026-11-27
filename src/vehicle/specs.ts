/**
 * Parametry pojazdu. Typy pojazdów (auto, motocykl, tir) różnią się tylko
 * tymi liczbami, a nie kodem. Jednostki SI: m, s, m/s, m/s², rad.
 */
export interface VehicleSpec {
  name: string;
  /** Prędkość maksymalna na asfalcie (m/s). */
  maxSpeed: number;
  maxReverse: number;
  /** Przyspieszenie z miejsca (m/s²); maleje z prędkością. */
  accel: number;
  reverseAccel: number;
  brake: number;
  handbrake: number;
  /** Opory toczenia (m/s²) i aerodynamiczne (m/s² na (m/s)²). */
  rolling: number;
  drag: number;
  wheelbase: number;
  track: number;
  /** Połowa szerokości i długości nadwozia (kolizje, cień). */
  halfWidth: number;
  halfLength: number;
  /** Maksymalny kąt skrętu kół przy małej prędkości. */
  maxSteer: number;
  /** Przy większych prędkościach kąt skrętu jest ograniczony tak, żeby nie przekroczyć tego przyspieszenia bocznego. */
  maxLateralAccel: number;
  /** Jak szybko kierownica dochodzi do pełnego skrętu i wraca do zera (1/s). */
  steerRate: number;
  steerReturn: number;
  /** Dwa koła (motocykl: przechył w zakrętach) albo cztery. */
  wheels: 2 | 4;
  /** Naczepa: odległość sworznia za środkiem pojazdu i od sworznia do osi naczepy (m). */
  trailer?: { hitch: number; length: number };
  /** Kamera z tyłu: odległość i wysokość; z kabiny: pozycja oka względem środka pojazdu (x w prawo, y w górę, z do tyłu). */
  camera: { distance: number; height: number; cab: [number, number, number] };
}

export const CAR: VehicleSpec = {
  name: 'auto',
  maxSpeed: 160 / 3.6,
  maxReverse: 25 / 3.6,
  accel: 4.2,
  reverseAccel: 2.5,
  brake: 8,
  handbrake: 10,
  rolling: 0.12,
  drag: 0.00045,
  wheelbase: 2.7,
  track: 1.6,
  halfWidth: 0.95,
  halfLength: 2.25,
  maxSteer: 0.55,
  maxLateralAccel: 7,
  steerRate: 2.6,
  steerReturn: 5,
  wheels: 4,
  camera: { distance: 6.6, height: 1.3, cab: [-0.38, 1.2, 0.05] },
};

export const MOTORCYCLE: VehicleSpec = {
  name: 'motocykl',
  maxSpeed: 180 / 3.6,
  maxReverse: 6 / 3.6,
  accel: 5.6,
  reverseAccel: 1.5,
  brake: 9,
  handbrake: 7,
  rolling: 0.1,
  drag: 0.00042,
  wheelbase: 1.45,
  track: 0.2,
  halfWidth: 0.45,
  halfLength: 1.1,
  maxSteer: 0.5,
  maxLateralAccel: 8.5,
  steerRate: 3.6,
  steerReturn: 6,
  wheels: 2,
  camera: { distance: 4.4, height: 0.9, cab: [0, 1.45, 0.25] },
};

export const TRUCK: VehicleSpec = {
  name: 'tir',
  maxSpeed: 90 / 3.6,
  maxReverse: 10 / 3.6,
  accel: 1.5,
  reverseAccel: 1.2,
  brake: 5,
  handbrake: 6,
  rolling: 0.16,
  drag: 0.0011,
  wheelbase: 3.8,
  track: 2,
  halfWidth: 1.25,
  halfLength: 3,
  maxSteer: 0.6,
  maxLateralAccel: 3.5,
  steerRate: 1.7,
  steerReturn: 3.5,
  wheels: 4,
  trailer: { hitch: 1.6, length: 9.5 },
  camera: { distance: 22, height: 5.2, cab: [-0.6, 2.75, -1.6] },
};

/** Super auto do debugowania (klawisz 4): 500 km/h, mocne hamulce i przyczepność. */
export const SUPER: VehicleSpec = {
  ...CAR,
  name: 'super auto',
  maxSpeed: 500 / 3.6,
  accel: 14,
  brake: 20,
  drag: 0.00008,
  maxLateralAccel: 16,
  steerRate: 3.2,
};

export const VEHICLES: readonly VehicleSpec[] = [CAR, MOTORCYCLE, TRUCK, SUPER];

export type SurfaceKind = 'asphalt' | 'grass' | 'water';

export interface SurfaceSpec {
  label: string;
  /** Mnożnik prędkości maksymalnej. */
  speedFactor: number;
  /** Mnożnik oporów toczenia. */
  rolling: number;
  /** Siła wizualnego bujania (0–1). */
  bump: number;
}

export const SURFACES: Record<SurfaceKind, SurfaceSpec> = {
  asphalt: { label: 'asfalt', speedFactor: 1, rolling: 1, bump: 0 },
  grass: { label: 'trawa', speedFactor: 0.45, rolling: 6, bump: 1 },
  water: { label: 'woda', speedFactor: 0.12, rolling: 25, bump: 0.3 },
};
