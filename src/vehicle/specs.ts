/**
 * Parametry pojazdów w jednostkach SI: m, kg, s, m/s, N, N·m, rad.
 * Typy pojazdów (auto, motocykl, tir, terenówka) różnią się tymi liczbami,
 * a nie kodem fizyki (vehicle.ts). Wartości są dobrane do realnych pojazdów:
 * masa, rozstaw osi, wysokość środka masy, moment silnika i przełożenia.
 */

export interface EngineSpec {
  /** Maksymalny moment silnika (N·m) przy obrotach peakRpm. */
  peakTorque: number;
  peakRpm: number;
  idleRpm: number;
  /** Ogranicznik obrotów: powyżej nie ma momentu. */
  redlineRpm: number;
  /** Całkowite przełożenia od silnika do kół (skrzynia razy przekładnia główna), od pierwszego biegu. */
  gears: readonly number[];
  /** Całkowite przełożenie biegu wstecznego (dodatnie; kierunek ustala pojazd). */
  reverse: number;
  /** Sprawność napędu (0–1). */
  efficiency: number;
}

export interface SuspensionSpec {
  /** Częstotliwość drgań nadwozia na sprężynach (Hz). Typowe auto: 1–1,5 Hz. */
  frequency: number;
  /** Tłumienie przy ściskaniu (ułamek tłumienia krytycznego). */
  damping: number;
  /** Tłumienie przy odbijaniu się (ułamek krytycznego), zwykle większe. */
  rebound: number;
  /** Skok zawieszenia w górę (wyciąg) i w dół (ściśnięcie) od położenia statycznego (m). */
  travelUp: number;
  travelDown: number;
}

export interface VehicleSpec {
  name: string;
  /** Masa własna z kierowcą (kg). */
  mass: number;
  /** Dwa koła (motocykl: przechył kontroluje kierowca) albo cztery. */
  wheels: 2 | 4;
  /** Rozstaw osi i rozstaw kół (m). Motocykl ma track 0. */
  wheelbase: number;
  track: number;
  /** Połowa szerokości i długości nadwozia (m), wysokość całkowita (m). */
  halfWidth: number;
  halfLength: number;
  height: number;
  /** Wysokość środka masy nad jezdnią w spoczynku (m). Też wysokość zawieszenia w spoczynku. */
  cgHeight: number;
  /** Udział masy na przedniej osi (0–1). */
  frontShare: number;
  /** Promień toczny koła (m). */
  wheelRadius: number;
  /** Współczynnik oporu powietrza razy powierzchnia czołowa Cd·A (m²). */
  dragArea: number;
  /** Ogranicznik prędkości (m/s), jak w autach z elektroniką; cofanie ma osobny limit. */
  maxSpeed: number;
  maxReverse: number;
  engine: EngineSpec;
  /** Maksymalny moment hamulca na jedno koło (N·m) i ręcznego na tylne koła. */
  brakeTorque: number;
  handbrakeTorque: number;
  /** Które koła napędzane: tylne, przednie albo wszystkie. */
  driven: 'rear' | 'front' | 'all';
  /** Zawieszenie kół (ta sama konstrukcja dla wszystkich kół pojazdu). */
  suspension: SuspensionSpec;
  /** System ABS: przy blokowaniu koła zmniejsza moment hamowania. */
  abs: boolean;
  /** Maksymalny kąt skrętu kół przy małej prędkości (rad). */
  maxSteer: number;
  /**
   * Przy większych prędkościach kąt skrętu jest ograniczony tak, żeby nie
   * przekroczyć tego przyspieszenia bocznego (kierowca nie skręca ostrzej).
   */
  maxLateralAccel: number;
  /** Jak szybko kierownica dochodzi do pełnego skrętu i wraca do zera (1/s). */
  steerRate: number;
  steerReturn: number;
  /** Współczynnik przyczepności opon (mnożnik μ nawierzchni). */
  grip: number;
  /** Zdolności terenowe 0–1: mniejsze opory i lepsza przyczepność na gruncie i trawie. */
  offroad?: number;
  /** Naczepa: sworzeń za środkiem ciągnika, odległość sworznia od osi naczepy, masa i wysokość środka masy. */
  trailer?: { hitch: number; length: number; mass: number; cgHeight: number };
  /** Kamera z tyłu: odległość i wysokość; z kabiny: pozycja oka względem środka pojazdu (x w prawo, y w górę, z do tyłu). */
  camera: { distance: number; height: number; cab: [number, number, number] };
}

const SUSPENSION: SuspensionSpec = { frequency: 1.3, damping: 0.35, rebound: 0.5, travelUp: 0.12, travelDown: 0.14 };

export const CAR: VehicleSpec = {
  name: 'auto',
  mass: 1350,
  wheels: 4,
  wheelbase: 2.7,
  track: 1.6,
  halfWidth: 0.95,
  halfLength: 2.25,
  height: 1.45,
  cgHeight: 0.5,
  frontShare: 0.6,
  wheelRadius: 0.32,
  dragArea: 0.68,
  maxSpeed: 160 / 3.6,
  maxReverse: 25 / 3.6,
  engine: { peakTorque: 230, peakRpm: 4000, idleRpm: 800, redlineRpm: 6800, gears: [14.0, 8.2, 5.7, 4.3, 3.3], reverse: 14, efficiency: 0.9 },
  brakeTorque: 2200,
  handbrakeTorque: 1200,
  driven: 'rear',
  suspension: SUSPENSION,
  abs: true,
  maxSteer: 0.55,
  maxLateralAccel: 7,
  steerRate: 2.6,
  steerReturn: 5,
  grip: 1.0,
  camera: { distance: 6.6, height: 1.3, cab: [-0.38, 1.17, 0.1] },
};

export const MOTORCYCLE: VehicleSpec = {
  name: 'motocykl',
  mass: 290,
  wheels: 2,
  wheelbase: 1.45,
  track: 0,
  halfWidth: 0.45,
  halfLength: 1.1,
  height: 1.3,
  cgHeight: 0.62,
  frontShare: 0.5,
  wheelRadius: 0.31,
  dragArea: 0.55,
  maxSpeed: 180 / 3.6,
  maxReverse: 6 / 3.6,
  engine: { peakTorque: 115, peakRpm: 7000, idleRpm: 1100, redlineRpm: 10000, gears: [13, 9.2, 7.2, 6.0, 5.5], reverse: 12, efficiency: 0.92 },
  brakeTorque: 1000,
  handbrakeTorque: 0,
  driven: 'rear',
  suspension: { frequency: 1.6, damping: 0.45, rebound: 0.6, travelUp: 0.12, travelDown: 0.12 },
  abs: true,
  maxSteer: 0.5,
  maxLateralAccel: 8.5,
  steerRate: 3.6,
  steerReturn: 6,
  grip: 1.15,
  camera: { distance: 4.4, height: 0.9, cab: [0, 1.45, 0.25] },
};

export const TRUCK: VehicleSpec = {
  name: 'tir',
  mass: 7200,
  wheels: 4,
  wheelbase: 3.8,
  track: 2,
  halfWidth: 1.25,
  halfLength: 3,
  height: 3.2,
  cgHeight: 1.05,
  frontShare: 0.3,
  wheelRadius: 0.5,
  dragArea: 6,
  maxSpeed: 90 / 3.6,
  maxReverse: 10 / 3.6,
  engine: {
    peakTorque: 1800,
    peakRpm: 1300,
    idleRpm: 600,
    redlineRpm: 2200,
    gears: [15, 10.5, 7.6, 5.4, 4.2, 3.4],
    reverse: 14,
    efficiency: 0.9,
  },
  brakeTorque: 15000,
  handbrakeTorque: 6000,
  driven: 'rear',
  suspension: { frequency: 1.2, damping: 0.4, rebound: 0.55, travelUp: 0.16, travelDown: 0.16 },
  abs: true,
  maxSteer: 0.6,
  maxLateralAccel: 3.5,
  steerRate: 1.7,
  steerReturn: 3.5,
  grip: 0.7,
  trailer: { hitch: 0.9, length: 9.5, mass: 9000, cgHeight: 1.25 },
  camera: { distance: 22, height: 5.2, cab: [-0.6, 2.75, -1.6] },
};

/** Terenówka: wyżej zawieszona i z większym skokiem, na gruncie i trawie traci dużo mniej. */
export const OFFROAD: VehicleSpec = {
  name: 'terenówka',
  mass: 1650,
  wheels: 4,
  wheelbase: 2.6,
  track: 1.7,
  halfWidth: 1.02,
  halfLength: 2.25,
  height: 1.85,
  cgHeight: 0.62,
  frontShare: 0.52,
  wheelRadius: 0.36,
  dragArea: 0.95,
  maxSpeed: 140 / 3.6,
  maxReverse: 22 / 3.6,
  engine: { peakTorque: 260, peakRpm: 3500, idleRpm: 800, redlineRpm: 6200, gears: [15.2, 9.4, 6.2, 4.5, 3.5], reverse: 14.9, efficiency: 0.9 },
  brakeTorque: 2200,
  handbrakeTorque: 1200,
  driven: 'all',
  suspension: { frequency: 1.1, damping: 0.4, rebound: 0.55, travelUp: 0.2, travelDown: 0.2 },
  abs: true,
  maxSteer: 0.6,
  maxLateralAccel: 6,
  steerRate: 2.4,
  steerReturn: 4.5,
  grip: 0.95,
  offroad: 0.6,
  camera: { distance: 7.2, height: 1.8, cab: [-0.42, 1.52, 0.15] },
};

/** Super auto do debugowania (klawisz 4): mocny silnik, mocne hamulce i przyczepność. */
export const SUPER: VehicleSpec = {
  ...CAR,
  name: 'super auto',
  maxSpeed: 500 / 3.6,
  engine: { ...CAR.engine, peakTorque: 2200, peakRpm: 5000, redlineRpm: 9000, gears: [11, 7.4, 5.2, 4.0, 3.2, 2.6, 2.2], reverse: 10 },
  brakeTorque: 4000,
  dragArea: 0.6,
  maxLateralAccel: 16,
  grip: 1.8,
  steerRate: 3.2,
};

export const VEHICLES: readonly VehicleSpec[] = [CAR, MOTORCYCLE, TRUCK, OFFROAD, SUPER];

export type SurfaceKind = 'asphalt' | 'dirt' | 'grass' | 'water';

export interface SurfaceSpec {
  label: string;
  /** Współczynnik tarcia opon μ (1 = asfalt suchy). */
  mu: number;
  /** Opór toczenia (współczynnik: siła = (crr + crrSpeed·|v|) · nacisk). */
  crr: number;
  /** Przyrost oporu na 1 m/s: na miękkim gruncie koła grzęzną coraz bardziej, im szybciej jadą. */
  crrSpeed: number;
  /** Siła wizualnego bujania (0–1). */
  bump: number;
  /** Kurz spod kół (0–1): na gruncie i trawie, nie na asfalcie. */
  dust: number;
}

/**
 * Nawierzchnie. Trawa i grunt mają duży opór toczenia (koła grzęzną i trzeba
 * przez to mocniej gazować), ale wyższy niż asfalt poziom poślizgu.
 */
export const SURFACES: Record<SurfaceKind, SurfaceSpec> = {
  asphalt: { label: 'asfalt', mu: 1, crr: 0.012, crrSpeed: 0, bump: 0, dust: 0 },
  dirt: { label: 'droga gruntowa', mu: 0.75, crr: 0.12, crrSpeed: 0.003, bump: 0.45, dust: 1 },
  grass: { label: 'trawa', mu: 0.6, crr: 0.12, crrSpeed: 0.005, bump: 1, dust: 0.6 },
  water: { label: 'woda', mu: 0.4, crr: 0.1, crrSpeed: 0.02, bump: 0.3, dust: 0 },
};

/** Nawierzchnia tak, jak czuje ją dany pojazd: terenówka lepiej trzyma na gruncie i trawie, woda zostaje wodą. */
export function surfaceFor(spec: VehicleSpec, kind: SurfaceKind): SurfaceSpec {
  const base = SURFACES[kind];
  const k = spec.offroad ?? 0;
  if (k === 0 || kind === 'asphalt' || kind === 'water') return base;
  return {
    ...base,
    mu: base.mu + (1 - base.mu) * k * 0.5,
    crr: base.crr * (1 - 0.25 * k),
    crrSpeed: base.crrSpeed * (1 - 0.25 * k),
    bump: base.bump * (1 - 0.5 * k),
  };
}
