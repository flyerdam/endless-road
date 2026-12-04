/**
 * Parametry pojazdów w jednostkach SI: m, kg, s, m/s, N, N·m, rad.
 * Typy pojazdów (auto, motocykl, tir, terenówka) różnią się tymi liczbami,
 * a nie kodem fizyki (vehicle.ts). Wartości są dobrane do realnych pojazdów:
 * masa, rozstaw osi, wysokość środka masy, moment silnika i przełożenia.
 */

/** Punkt krzywej momentu: obroty (obr/min) i ułamek momentu szczytowego. */
export type TorquePoint = readonly [rpm: number, fraction: number];

/**
 * Układ cylindrów: od niego zależy kolejność i odstępy zapłonów, czyli brzmienie
 * (rzędowa czwórka i szóstka, widlasta ósemka z wałem krzyżowym, widlasta dwójka 90°).
 */
export type EngineLayout = 'R4' | 'R6' | 'V8' | 'V2';

/** Turbosprężarka: doładowanie narasta z opóźnieniem i dopiero od pewnych obrotów. */
export interface TurboSpec {
  /** Obroty, od których przy pełnym gazie jest pełne doładowanie. */
  spoolRpm: number;
  /** Stała czasowa narastania doładowania (s); spada kilka razy szybciej. */
  lag: number;
  /** Ułamek momentu pochodzący z doładowania (bez niego silnik ma tylko resztę). */
  share: number;
}

export interface EngineSpec {
  /** Charakter (benzynowy, diesel, motocyklowy, sportowy) i układ cylindrów. */
  kind: EngineKind;
  layout: EngineLayout;
  turbo?: TurboSpec;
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
  /**
   * Zapas kąta skrętu ponad limit przyspieszenia bocznego (rad): pozwala kierowcy dojść
   * do szczytu przyczepności przednich opon (i za niego) także przy dużej prędkości.
   */
  steerMargin: number;
  /** Kontrola trakcji: tnie gaz, gdy koła napędowe buksują. Wyłącza się w poślizgu bocznym i z ręcznym, więc driftować nadal można. */
  tractionControl?: boolean;
  /** Które koła napędzane: tylne, przednie albo wszystkie. */
  driven: 'rear' | 'front' | 'all';
  /** Zawieszenie kół (ta sama konstrukcja dla wszystkich kół pojazdu). */
  suspension: SuspensionSpec;
  /**
   * Stabilizatory przedniej i tylnej osi jako ułamek sztywności sprężyny koła (tylko cztery koła).
   * Przewaga przodu daje podsterowność na granicy przyczepności; tył bardziej sztywny to nadsterowność.
   */
  antiRoll?: readonly [front: number, rear: number];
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
export type EngineKind = 'petrol' | 'turboPetrol' | 'diesel' | 'turboDiesel' | 'bike' | 'v8' | 'race';

/**
 * low: ułamek momentu przy zerowych obrotach, fall: na ograniczniku, plateau: jaka część zakresu
 * między szczytem a ogranicznikiem trzyma pełny moment (turbo: „stół” momentu od niskich obrotów).
 */
const KIND: Record<EngineKind, { low: number; fall: number; plateau: number }> = {
  petrol: { low: 0.58, fall: 0.8, plateau: 0 },
  turboPetrol: { low: 0.5, fall: 0.72, plateau: 0.55 },
  diesel: { low: 0.8, fall: 0.38, plateau: 0 },
  turboDiesel: { low: 0.5, fall: 0.55, plateau: 0.45 },
  bike: { low: 0.5, fall: 0.74, plateau: 0 },
  v8: { low: 0.72, fall: 0.82, plateau: 0.15 },
  race: { low: 0.55, fall: 0.93, plateau: 0 },
};

/** Krzywa momentu: gładki wzrost od `low` do 1 przy peakRpm, płaski odcinek, potem kwadratowy spadek do `fall` na ograniczniku. */
export function torqueCurve(kind: EngineKind, peakRpm: number, redlineRpm: number): TorquePoint[] {
  const { low, fall, plateau } = KIND[kind];
  const flatEnd = peakRpm + (redlineRpm - peakRpm) * plateau;
  const top = redlineRpm * 1.06;
  const rpms = new Set<number>([0, peakRpm, Math.round(flatEnd), redlineRpm, top]);
  for (let i = 1; i < 16; i++) rpms.add(Math.round((top * i) / 16));
  return [...rpms]
    .sort((a, b) => a - b)
    .map((rpm): TorquePoint => {
      if (rpm <= peakRpm) {
        const x = rpm / peakRpm;
        return [rpm, low + (1 - low) * (1 - (1 - x) * (1 - x))];
      }
      if (rpm <= flatEnd) return [rpm, 1];
      const t = (rpm - flatEnd) / (redlineRpm - flatEnd);
      return [rpm, Math.max(0, 1 - (1 - fall) * t * t)];
    });
}

interface EngineInput {
  kind: EngineKind;
  layout: EngineLayout;
  turbo?: TurboSpec;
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
    kind: o.kind,
    layout: o.layout,
    ...(o.turbo ? { turbo: o.turbo } : {}),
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

/** Sedan z rzędową czwórką 2.0 turbo i napędem na tył: mocny dół, a pełny gaz z miejsca zrywa przyczepność. */
export const CAR: VehicleSpec = {
  name: 'auto',
  mass: 1420,
  wheels: 4,
  wheelbase: 2.75,
  track: 1.6,
  halfWidth: 0.95,
  halfLength: 2.3,
  height: 1.45,
  cgHeight: 0.5,
  frontShare: 0.54,
  wheelRadius: 0.32,
  dragArea: 0.68,
  maxSpeed: 200 / 3.6,
  maxReverse: 25 / 3.6,
  // Sześciobiegowa skrzynia (3,8·2,2·1,5·1,15·0,9·0,74) i przekładnia główna 3,6.
  engine: engine({
    kind: 'turboPetrol',
    layout: 'R4',
    turbo: { spoolRpm: 2200, lag: 0.35, share: 0.45 },
    peakTorque: 350,
    peakRpm: 2000,
    idleRpm: 800,
    redlineRpm: 6500,
    inertia: 0.16,
    gears: [13.7, 7.9, 5.4, 4.15, 3.25, 2.65],
    reverse: 13.5,
  }),
  brakeTorque: 2400,
  handbrakeTorque: 1300,
  driven: 'rear',
  suspension: SUSPENSION,
  antiRoll: [1.5, 0.2],
  abs: true,
  maxSteer: 0.55,
  maxLateralAccel: 8,
  steerMargin: 0.1,
  steerRate: 2.8,
  steerReturn: 5,
  grip: 1.0,
  camera: { distance: 6.6, height: 1.3, cab: [-0.38, 1.17, 0.1] },
};

/** Motocykl turystyczno-terenowy (ADV) z widlastą dwójką 90°: wysoki, długi skok zawieszenia, dobrze radzi sobie na szutrze. */
export const MOTORCYCLE: VehicleSpec = {
  name: 'motocykl',
  mass: 320,
  wheels: 2,
  wheelbase: 1.52,
  track: 0,
  halfWidth: 0.5,
  halfLength: 1.15,
  height: 1.45,
  cgHeight: 0.68,
  frontShare: 0.5,
  wheelRadius: 0.34,
  dragArea: 0.65,
  maxSpeed: 220 / 3.6,
  maxReverse: 6 / 3.6,
  engine: engine({
    kind: 'bike',
    layout: 'V2',
    peakTorque: 140,
    peakRpm: 6500,
    idleRpm: 1200,
    redlineRpm: 9500,
    inertia: 0.08,
    gears: [12.6, 8.9, 7.0, 5.85, 5.05, 4.45],
    reverse: 12,
    efficiency: 0.92,
  }),
  brakeTorque: 1050,
  handbrakeTorque: 0,
  driven: 'rear',
  suspension: { frequency: 1.4, damping: 0.45, rebound: 0.6, travelUp: 0.18, travelDown: 0.18 },
  abs: true,
  maxSteer: 0.5,
  maxLateralAccel: 8.5,
  steerMargin: 0,
  steerRate: 3.6,
  steerReturn: 6,
  grip: 1.1,
  offroad: 0.4,
  camera: { distance: 4.6, height: 1.0, cab: [0, 1.6, 0.25] },
};

/** Ciągnik siodłowy z naczepą; rzędowa szóstka turbodiesel. */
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
    kind: 'turboDiesel',
    layout: 'R6',
    turbo: { spoolRpm: 1150, lag: 0.9, share: 0.55 },
    peakTorque: 2400,
    peakRpm: 1000,
    idleRpm: 600,
    redlineRpm: 2100,
    inertia: 1.6,
    gears: [17, 12.2, 8.9, 6.6, 5.0, 3.9, 3.1, 2.55],
    reverse: 15,
  }),
  brakeTorque: 15000,
  handbrakeTorque: 6000,
  driven: 'rear',
  suspension: { frequency: 1.2, damping: 0.4, rebound: 0.55, travelUp: 0.16, travelDown: 0.16 },
  antiRoll: [1.0, 0.3],
  abs: true,
  maxSteer: 0.6,
  maxLateralAccel: 3.5,
  steerMargin: 0.05,
  steerRate: 1.7,
  steerReturn: 3.5,
  grip: 0.7,
  trailer: { hitch: 0.9, length: 9.5, mass: 9000, cgHeight: 1.25 },
  camera: { distance: 22, height: 5.2, cab: [-0.6, 2.75, -1.6] },
};

/** Terenówka 4 × 4 z rzędową szóstką turbodiesel: wyżej zawieszona i z większym skokiem, na gruncie i trawie traci dużo mniej. */
export const OFFROAD: VehicleSpec = {
  name: 'terenówka',
  mass: 2150,
  wheels: 4,
  wheelbase: 2.75,
  track: 1.7,
  halfWidth: 1.02,
  halfLength: 2.3,
  height: 1.85,
  cgHeight: 0.66,
  frontShare: 0.52,
  wheelRadius: 0.37,
  dragArea: 1.0,
  maxSpeed: 180 / 3.6,
  maxReverse: 22 / 3.6,
  engine: engine({
    kind: 'turboDiesel',
    layout: 'R6',
    turbo: { spoolRpm: 1800, lag: 0.55, share: 0.55 },
    peakTorque: 620,
    peakRpm: 1600,
    idleRpm: 700,
    redlineRpm: 4600,
    inertia: 0.3,
    gears: [17.4, 10.7, 7.0, 5.2, 3.7, 2.96],
    reverse: 16,
  }),
  brakeTorque: 2900,
  handbrakeTorque: 1500,
  driven: 'all',
  suspension: { frequency: 1.1, damping: 0.4, rebound: 0.55, travelUp: 0.2, travelDown: 0.2 },
  antiRoll: [1.5, 0.2],
  abs: true,
  maxSteer: 0.6,
  maxLateralAccel: 7,
  steerMargin: 0.1,
  steerRate: 2.6,
  steerReturn: 4.5,
  grip: 0.95,
  offroad: 0.6,
  camera: { distance: 7.2, height: 1.8, cab: [-0.42, 1.52, 0.15] },
};

/**
 * Fastback w stylu amerykańskiego muscle cara: widlasta ósemka 5.0 z wałem krzyżowym
 * (nierówny bulgot), napęd na tył i dużo momentu od dołu, więc tył łatwo ucieka.
 */
export const FASTBACK: VehicleSpec = {
  name: 'fastback',
  mass: 1720,
  wheels: 4,
  wheelbase: 2.72,
  track: 1.62,
  halfWidth: 0.97,
  halfLength: 2.4,
  height: 1.38,
  cgHeight: 0.5,
  frontShare: 0.53,
  wheelRadius: 0.34,
  dragArea: 0.72,
  maxSpeed: 250 / 3.6,
  maxReverse: 25 / 3.6,
  // Sześciobiegowa skrzynia (3,66·2,43·1,69·1,32·1,0·0,65) i przekładnia główna 3,55.
  engine: engine({
    kind: 'v8',
    layout: 'V8',
    peakTorque: 560,
    peakRpm: 4600,
    idleRpm: 700,
    redlineRpm: 7400,
    inertia: 0.24,
    gears: [13.0, 8.6, 6.0, 4.7, 3.55, 2.3],
    reverse: 12.5,
  }),
  brakeTorque: 2900,
  handbrakeTorque: 1500,
  driven: 'rear',
  suspension: { frequency: 1.45, damping: 0.4, rebound: 0.55, travelUp: 0.11, travelDown: 0.13 },
  antiRoll: [1.2, 0.25],
  abs: true,
  maxSteer: 0.55,
  maxLateralAccel: 8.5,
  steerMargin: 0.1,
  steerRate: 2.8,
  steerReturn: 5,
  grip: 1.05,
  camera: { distance: 6.8, height: 1.25, cab: [-0.38, 1.1, 0.15] },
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
    layout: 'V8',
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
  steerMargin: 0.05,
  steerRate: 3.2,
  grip: 1.1,
  camera: { distance: 7.6, height: 1.5, cab: [-0.38, 1.17, 0.1] },
};

/** Kolejność = numer w zapisie gry i klawisz 1–6 (nowe pojazdy tylko na końcu). */
export const VEHICLES: readonly VehicleSpec[] = [CAR, MOTORCYCLE, TRUCK, OFFROAD, DEBUG, FASTBACK];

export type SurfaceKind = 'asphalt' | 'dirt' | 'puddle' | 'grass' | 'water';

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
  // Kałuża na gruntowej: błoto pod wodą jest śliskie, a woda hamuje koła.
  puddle: { label: 'kałuża', mu: 0.5, crr: 0.06, crrSpeed: 0.012, bump: 0.3, dust: 1.5 },
  grass: { label: 'trawa', mu: 0.6, crr: 0.06, crrSpeed: 0.0028, bump: 1, dust: 0.6 },
  water: { label: 'woda', mu: 0.4, crr: 0.1, crrSpeed: 0.02, bump: 0.3, dust: 0 },
};

/** Nawierzchnia tak, jak czuje ją dany pojazd: terenówka lepiej trzyma na gruncie i trawie, woda zostaje wodą. */
export function surfaceFor(spec: VehicleSpec, kind: SurfaceKind): SurfaceSpec {
  const base = SURFACES[kind];
  const k = spec.offroad ?? 0;
  if (k === 0 || kind === 'asphalt' || kind === 'water' || kind === 'puddle') return base;
  return {
    ...base,
    mu: base.mu + (1 - base.mu) * k * 0.5,
    crr: base.crr * (1 - 0.25 * k),
    crrSpeed: base.crrSpeed * (1 - 0.25 * k),
    bump: base.bump * (1 - 0.5 * k),
  };
}
