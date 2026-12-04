/**
 * Parametry pojazdów w jednostkach SI: m, kg, s, m/s, N, N·m, rad.
 * Typy pojazdów (auto, motocykl, tir, terenówka) różnią się tymi liczbami,
 * a nie kodem fizyki (vehicle.ts). Wartości są dobrane do realnych pojazdów:
 * masa, rozstaw osi, wysokość środka masy, moment silnika i przełożenia.
 */

/** Punkt krzywej momentu: obroty (obr/min) i ułamek momentu szczytowego. */
export type TorquePoint = readonly [rpm: number, fraction: number];

export interface EngineSpec {
  /** Maksymalny moment silnika (N·m) przy obrotach peakRpm. */
  peakTorque: number;
  peakRpm: number;
  idleRpm: number;
  /** Ogranicznik obrotów: powyżej odcięte jest paliwo. */
  redlineRpm: number;
  /** Krzywa momentu przy pełnym gazie: punkty (obr/min, ułamek peakTorque), rosnąco po obrotach. */
  curve: readonly TorquePoint[];
  /** Moment bezwładności wirujących części silnika razem ze sprzęgłem (kg·m²). */
  inertia: number;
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
  /** Siła docisku aerodynamicznego: Cl·A (m²). Docisk rośnie z kwadratem prędkości (0 = brak). */
  downforce?: number;
  /** Ogranicznik prędkości (m/s), jak w autach z elektroniką; cofanie ma osobny limit. */
  maxSpeed: number;
  maxReverse: number;
  engine: EngineSpec;
  /** Maksymalny moment hamulca na jedno koło (N·m) i ręcznego na tylne koła. */
  brakeTorque: number;
  handbrakeTorque: number;
  /** Kontrola trakcji: tnie gaz, gdy koła napędowe buksują. Wyłącza się w poślizgu bocznym i z ręcznym, więc driftować nadal można. */
  tractionControl?: boolean;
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
   * Wartość większa od przyczepności opon pozwala wejść w poślizg samym skrętem.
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

/**
 * Charakter silnika: moment przy niskich obrotach (ułamek szczytu) i na ograniczniku.
 * Benzynowy ssący traci moment na górze, diesel ma go dużo od dołu i szybko opada,
 * motocyklowy kręci się wysoko, sportowy trzyma moment prawie do końca.
 */
export type EngineKind = 'petrol' | 'diesel' | 'bike' | 'race';

const KIND: Record<EngineKind, { low: number; fall: number }> = {
  petrol: { low: 0.58, fall: 0.8 },
  diesel: { low: 0.8, fall: 0.38 },
  bike: { low: 0.5, fall: 0.74 },
  race: { low: 0.55, fall: 0.93 },
};

/** Krzywa momentu: gładki wzrost od `low` do 1 przy peakRpm, potem kwadratowy spadek do `fall` na ograniczniku. */
export function torqueCurve(kind: EngineKind, peakRpm: number, redlineRpm: number): TorquePoint[] {
  const { low, fall } = KIND[kind];
  const top = redlineRpm * 1.06;
  const rpms = new Set<number>([0, peakRpm, redlineRpm, top]);
  for (let i = 1; i < 16; i++) rpms.add(Math.round((top * i) / 16));
  return [...rpms]
    .sort((a, b) => a - b)
    .map((rpm): TorquePoint => {
      if (rpm <= peakRpm) {
        const x = rpm / peakRpm;
        return [rpm, low + (1 - low) * (1 - (1 - x) * (1 - x))];
      }
      const t = (rpm - peakRpm) / (redlineRpm - peakRpm);
      return [rpm, Math.max(0, 1 - (1 - fall) * t * t)];
    });
}

interface EngineInput {
  kind: EngineKind;
  peakTorque: number;
  peakRpm: number;
  idleRpm: number;
  redlineRpm: number;
  inertia: number;
  gears: readonly number[];
  reverse: number;
  efficiency?: number;
}

function engine(o: EngineInput): EngineSpec {
  return {
    peakTorque: o.peakTorque,
    peakRpm: o.peakRpm,
    idleRpm: o.idleRpm,
    redlineRpm: o.redlineRpm,
    curve: torqueCurve(o.kind, o.peakRpm, o.redlineRpm),
    inertia: o.inertia,
    gears: o.gears,
    reverse: o.reverse,
    efficiency: o.efficiency ?? 0.9,
  };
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
  // Sześciobiegowa skrzynia (3,6·2,1·1,4·1,05·0,85·0,72) i przekładnia główna 3,9.
  engine: engine({
    kind: 'petrol',
    peakTorque: 230,
    peakRpm: 4200,
    idleRpm: 800,
    redlineRpm: 6800,
    inertia: 0.16,
    gears: [14.0, 8.2, 5.7, 4.3, 3.35, 2.85],
    reverse: 13.5,
  }),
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
  engine: engine({
    kind: 'bike',
    peakTorque: 115,
    peakRpm: 7500,
    idleRpm: 1100,
    redlineRpm: 10500,
    inertia: 0.07,
    gears: [13, 9.4, 7.5, 6.3, 5.5, 4.95],
    reverse: 12,
    efficiency: 0.92,
  }),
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
  engine: engine({
    kind: 'diesel',
    peakTorque: 1800,
    peakRpm: 1300,
    idleRpm: 600,
    redlineRpm: 2200,
    inertia: 1.6,
    gears: [17, 12.2, 8.9, 6.6, 5.0, 3.9, 3.1, 2.55],
    reverse: 15,
  }),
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
  engine: engine({
    kind: 'petrol',
    peakTorque: 260,
    peakRpm: 3600,
    idleRpm: 800,
    redlineRpm: 6200,
    inertia: 0.22,
    gears: [16.0, 10.2, 6.9, 4.9, 3.75, 3.05],
    reverse: 15,
  }),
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

/**
 * Auto do debugowania: bolid z napędem na tył, ogromną mocą (ok. 3 MW), dociskiem
 * aerodynamicznym i ogranicznikiem 1000 km/h. Przyczepność opon jest zwyczajna,
 * a skręt nie jest ograniczany przyspieszeniem bocznym, więc da się nim driftować.
 */
export const DEBUG: VehicleSpec = {
  ...CAR,
  name: 'debug',
  mass: 1500,
  dragArea: 0.17,
  downforce: 0.45,
  tractionControl: true,
  maxSpeed: 1000 / 3.6,
  maxReverse: 60 / 3.6,
  engine: engine({
    kind: 'race',
    peakTorque: 3300,
    peakRpm: 9000,
    idleRpm: 1200,
    redlineRpm: 13000,
    inertia: 0.45,
    gears: [11.4, 8.4, 6.2, 4.65, 3.5, 2.6, 1.95, 1.4],
    reverse: 11,
  }),
  brakeTorque: 4800,
  handbrakeTorque: 2400,
  suspension: { frequency: 2.4, damping: 0.5, rebound: 0.65, travelUp: 0.1, travelDown: 0.14 },
  maxLateralAccel: 25,
  steerRate: 3.2,
  grip: 1.1,
  camera: { distance: 7.6, height: 1.5, cab: [-0.38, 1.17, 0.1] },
};

export const VEHICLES: readonly VehicleSpec[] = [CAR, MOTORCYCLE, TRUCK, OFFROAD, DEBUG];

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
 * Nawierzchnie. Trawa i grunt mają większy opór toczenia niż asfalt i mniejszą
 * przyczepność, ale auto nadal rozpędza się na nich do przyzwoitych prędkości.
 */
export const SURFACES: Record<SurfaceKind, SurfaceSpec> = {
  asphalt: { label: 'asfalt', mu: 1, crr: 0.012, crrSpeed: 0, bump: 0, dust: 0 },
  dirt: { label: 'droga gruntowa', mu: 0.75, crr: 0.03, crrSpeed: 0.0006, bump: 0.45, dust: 1 },
  grass: { label: 'trawa', mu: 0.6, crr: 0.06, crrSpeed: 0.0028, bump: 1, dust: 0.6 },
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
