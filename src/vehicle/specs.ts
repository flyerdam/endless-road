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
  /** Współczynnik przyczepności opon na asfalcie (μ): powyżej μ·g bocznego przyspieszenia pojazd sunie bokiem. */
  grip: number;
  /** Zdolności terenowe 0–1: jak bardzo kara gruntu i trawy (prędkość, opory, przyczepność, bujanie) jest mniejsza. */
  offroad?: number;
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
  grip: 1.0,
  camera: { distance: 6.6, height: 1.3, cab: [-0.38, 1.17, 0.1] },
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
  grip: 1.15,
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
  grip: 0.7,
  trailer: { hitch: 1.6, length: 9.5 },
  camera: { distance: 22, height: 5.2, cab: [-0.6, 2.75, -1.6] },
};

/** Terenówka: wolniejsza na asfalcie, ale na gruncie i trawie traci dużo mniej. */
export const OFFROAD: VehicleSpec = {
  name: 'terenówka',
  maxSpeed: 140 / 3.6,
  maxReverse: 22 / 3.6,
  accel: 3.7,
  reverseAccel: 2.5,
  brake: 7.5,
  handbrake: 9,
  rolling: 0.14,
  drag: 0.0007,
  wheelbase: 2.6,
  track: 1.7,
  halfWidth: 1.02,
  halfLength: 2.25,
  maxSteer: 0.6,
  maxLateralAccel: 6,
  steerRate: 2.4,
  steerReturn: 4.5,
  wheels: 4,
  grip: 0.95,
  offroad: 0.6,
  camera: { distance: 7.2, height: 1.8, cab: [-0.42, 1.52, 0.15] },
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
  grip: 1.8,
  steerRate: 3.2,
};

export const VEHICLES: readonly VehicleSpec[] = [CAR, MOTORCYCLE, TRUCK, OFFROAD, SUPER];

export type SurfaceKind = 'asphalt' | 'dirt' | 'grass' | 'water';

export interface SurfaceSpec {
  label: string;
  /** Mnożnik prędkości maksymalnej. */
  speedFactor: number;
  /** Mnożnik oporów toczenia. */
  rolling: number;
  /** Siła wizualnego bujania (0–1). */
  bump: number;
  /** Przyczepność opon względem asfaltu (poślizg, patrz Vehicle). */
  grip: number;
  /** Kurz spod kół (0–1): na gruncie i trawie, nie na asfalcie. */
  dust: number;
}

export const SURFACES: Record<SurfaceKind, SurfaceSpec> = {
  asphalt: { label: 'asfalt', speedFactor: 1, rolling: 1, bump: 0, grip: 1, dust: 0 },
  dirt: { label: 'droga gruntowa', speedFactor: 0.75, rolling: 2.2, bump: 0.45, grip: 0.62, dust: 1 },
  grass: { label: 'trawa', speedFactor: 0.45, rolling: 6, bump: 1, grip: 0.45, dust: 0.6 },
  water: { label: 'woda', speedFactor: 0.12, rolling: 25, bump: 0.3, grip: 0.3, dust: 0 },
};

/** Nawierzchnia tak, jak czuje ją dany pojazd (terenówka łagodzi karę gruntu i trawy; woda zostaje wodą). */
export function surfaceFor(spec: VehicleSpec, kind: SurfaceKind): SurfaceSpec {
  const base = SURFACES[kind];
  const k = spec.offroad ?? 0;
  if (k === 0 || kind === 'asphalt' || kind === 'water') return base;
  return {
    ...base,
    speedFactor: base.speedFactor + (1 - base.speedFactor) * k,
    rolling: 1 + (base.rolling - 1) * (1 - k),
    grip: base.grip + (1 - base.grip) * k * 0.6,
    bump: base.bump * (1 - 0.5 * k),
  };
}
