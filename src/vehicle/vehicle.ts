import type { RoadHit } from '../world/roadField';
import { BARRIER_HALF, LANE_OFFSETS } from '../world/roadProfile';
import type { Ground } from './ground';
import {
  add,
  cross,
  dot,
  normalize,
  quatFromYPR,
  quatMul,
  quatNormalize,
  rotate,
  rotateInverse,
  scale,
  sub,
  UP,
  yprOf,
  ZERO,
  type Quat,
  type V3,
  type YPR,
} from './math3';
import { Powertrain } from './engine';
import { surfaceFor, type SurfaceKind, type SurfaceSpec, type VehicleSpec } from './specs';
import { capForce, tireForce } from './tire';

/** Sterowanie w jednej klatce. steer: −1 lewo … +1 prawo. */
export interface DriveInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  /** Analogowa kierownica (gamepad, autopilot): skręt bez wygładzania. */
  analogSteer?: boolean;
  /** Steruje autopilot (cruise): asystent pasa się nie wtrąca. */
  autopilot?: boolean;
}

export const NO_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

const GRAVITY = 9.81;
const AIR_DENSITY = 1.2;
/** Krok całkowania: sztywne zawieszenie i opony wymagają krótkich kroków. */
const SUBSTEP = 1 / 240;
/** Najwięcej kroków w jednej klatce; dłuższa klatka (np. po zakłóceniu) jest dzielona na mniej kroków, każdy dłuższy. */
const MAX_SUBSTEPS = 24;
/** Ograniczenie prędkości kątowej (rad/s), żeby błąd numeryczny nie rozsadził pojazdu. */
const MAX_SPIN = 40;
/** Po tylu sekundach bez skręcania włącza się asystent pasa… */
const ASSIST_DELAY = 0.6;
/** …i w tym czasie dochodzi do pełnej siły. */
const ASSIST_FADE_IN = 0.8;
/** Asystent działa od tej prędkości (m/s). */
const ASSIST_MIN_SPEED = 8;
/** Sztywność i tłumienie sprzęgu naczepy (miękkie wiązanie sworznia). */
const HITCH_STIFFNESS = 4e5;
const HITCH_DAMPING_RATIO = 0.7;
/** Sztywność odbojów: po przekroczeniu skoku ściskania zawieszenie twardnieje. */
const BUMP_STOP_FACTOR = 4;
/** ABS: poślizg, przy którym zmniejsza moment hamowania, i mnożnik tego momentu. */
/** Kontrola trakcji: poślizg wzdłużny κ, powyżej którego zaczyna ciąć moment (tuż za szczytem krzywej opony). */
const TC_KAPPA = 0.14;
/** Czułość przyczepności na obciążenie: siła rośnie z obciążeniem wolniej niż liniowo (Fz^0,9), co stabilizuje pojazd przy przenoszeniu ciężaru. */
const LOAD_EXPONENT = 0.9;
/** Cel poślizgu kół napędowych w poślizgu bocznym (drift). */
const TC_KAPPA_SLIDE = 0.35;
/** Ogranicznik wheelie i stoppie: udział odciążonej osi w obciążeniu, przy którym napęd (hamulec przedni) maleje do zera, i szerokość pasma do pełnej mocy. */
const LIFT_SHARE = 0.01;
const LIFT_BAND = 0.1;
const ABS_SLIP = -0.15;
const ABS_FACTOR = 0.35;
/** Odległość (m), na której liczymy nachylenie podłoża pod kołem. */
const NORMAL_PROBE = 0.5;
/** Prędkość kątowa koła (rad/s), poniżej której hamulec przestaje być przełącznikiem i tłumi koło liniowo. */
const BRAKE_SMOOTH = 0.3;
/** Kontakt nadwozia z podłożem: ugięcie (m) pod ciężarem na punkt i tłumienie (ułamek krytycznego). */
const HULL_SAG = 0.07;
const HULL_DAMPING = 0.5;
/** Największe uwzględniane zagłębienie punktu obrysu (m): teleport w głąb terenu nie wystrzeli auta. */
const HULL_MAX_DEPTH = 0.4;
/** Tarcie blachy o podłoże (mnożnik μ nawierzchni) i o ścianę. */
const HULL_FRICTION = 0.65;
const WALL_FRICTION = 0.25;
const WALL_RESTITUTION = 0.12;
/** Przechylenie (składowa pionowa osi „w górę” pojazdu) poniżej której koła tracą kontakt z podłożem i zostaje sama blacha. */
const WHEELS_OFF = 0.12;
const WHEELS_FULL = 0.45;
/** Po tylu sekundach nieruchomego leżenia na boku lub dachu włącza się pomoc w stawianiu auta na koła. */
const RIGHTING_DELAY = 1.8;
/** Największa uwzględniana prędkość ściskania zawieszenia (m/s) i dodatkowy skok ponad odbój (m). */
const MAX_WHEEL_SPEED = 15;
const BUMP_OVERRUN = 0.06;

/** Bufory robocze stepWheels (najwyżej 8 kół na bryłę): bez alokacji w podkroku fizyki. */
const MOUNTS: V3[] = [];
const ELLS = new Float64Array(8);
const COMP = new Float64Array(8);
const FORCE = new Float64Array(8);

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Prześwit karoserii nad podłożem w spoczynku (m): tyle, żeby pełne ugięcie zawieszenia jej nie dotknęło. */
function hullClearance(cgHeight: number, travelDown: number): number {
  return Math.max(0.12, cgHeight - travelDown - 0.1);
}
/** Kierowca motocykla: częstotliwość (rad/s) i tłumienie regulatora równowagi, największy przechył (rad). */
const RIDER_FREQUENCY = 10;
const RIDER_DAMPING = 0.8;
const RIDER_MAX_LEAN = 0.75;
/** Kierowca motocykla kontruje obroty wokół pionu (1/s): bez tego hamowanie w zakręcie odciąża tył i motocykl się wykręca. */
const RIDER_YAW_DAMPING = 2.5;

/** Kierunek „do przodu” dla kąta yaw (konwencja three.js: yaw 0 = −z, dodatni = w lewo). */
export function forwardOf(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

export function yawOf(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

export function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function approach(value: number, target: number, delta: number): number {
  return value < target ? Math.min(target, value + delta) : Math.max(target, value - delta);
}

/**
 * Moment hamulca koła przeciwny do obrotu. Przy małej prędkości kątowej hamulec
 * jest liniowo tłumiący (a nie przełącznikiem), więc krok niejawny go nie rozsadza.
 * Zwraca moment i tłumienie, które wchodzi do kroku niejawnego.
 */
function brakeStep(omega: number, torque: number): { torque: number; damping: number } {
  const s = Math.max(-1, Math.min(1, omega / BRAKE_SMOOTH));
  return { torque: torque * s, damping: Math.abs(omega) < BRAKE_SMOOTH ? torque / BRAKE_SMOOTH : 0 };
}

/** Kąt skrętu koła przy kącie kierownicy delta (rad, dodatni w lewo) i położeniu koła x (m, w prawo). Zasada Ackermanna. */
function ackermann(delta: number, wheelbase: number, x: number): number {
  if (Math.abs(delta) < 1e-5) return delta;
  const radius = wheelbase / Math.tan(delta);
  return Math.atan(wheelbase / (x + radius));
}

/** Pozycja pojazdu i obraz widziany przez resztę gry (kamera, mapa, drogowskazy). */
export interface TrailerView {
  x: number;
  z: number;
  y: number;
  yaw: number;
  pitch: number;
  roll: number;
}

interface WheelDef {
  /** Punkt mocowania w układzie pojazdu (m): x w prawo, z do tyłu. */
  x: number;
  z: number;
  steer: boolean;
  driven: boolean;
  /** Udział w momencie hamulca (1 = pełny moment `brakeTorque`). */
  brakeShare: number;
  /** Czy koło blokuje je ręczny. */
  handbrake: boolean;
}

/** Obciążenie opony po uwzględnieniu czułości przyczepności: ref · (Fz/ref)^0,9, gdzie ref to obciążenie statyczne koła. */
function tireLoad(load: number, ref: number): number {
  return load > 0 ? ref * Math.pow(load / ref, LOAD_EXPONENT) : 0;
}

/** Koło z zawieszeniem: stałe (sprężyna, tłumik, skoki) i stan (prędkość kątowa, siły). */
class Wheel {
  readonly k: number;
  readonly cComp: number;
  readonly cReb: number;
  /** Długość zawieszenia przy swobodnym wysunięciu (m, od mocowania do podłoża). */
  readonly lFree: number;
  /** Najdłuższa długość, przy której koło jeszcze dotyka podłoża (dalej wisi w powietrzu). */
  readonly lMax: number;
  /** Ściśnięcie, od którego działa odbój. */
  readonly compMax: number;
  readonly kBump: number;
  readonly inertia: number;
  readonly radius: number;

  omega = 0;
  steerAngle = 0;
  driveTorque = 0;
  brakeTorque = 0;
  /** Moment ręcznego (N·m). Nie podlega ABS, więc może zablokować koło. */
  handTorque = 0;
  /** Bezwładność silnika sprowadzona do tego koła, gdy sprzęgło jest zamknięte (kg·m²). */
  reflected = 0;
  /** Długość zawieszenia w poprzednim kroku (do tłumienia). */
  ellPrev = 0;
  /** Nacisk na koło (N). 0: koło w powietrzu. */
  load = 0;
  surface: SurfaceKind = 'asphalt';
  /** Normalna nawierzchni pod kołem (liczona raz na klatkę). */
  normal: V3 = UP;
  kappa = 0;
  alpha = 0;
  usage = 0;
  /** Punkt styku opony z podłożem we współrzędnych świata (ostatni krok z kontaktem). */
  contact: V3 = ZERO;
  /** Prędkość punktu styku w świecie (m/s). */
  contactVelocity: V3 = ZERO;
  /** Nacisk na kole w spoczynku (N): odniesienie do oceny, jak mocno koło jest obciążone. */
  readonly restLoad: number;

  constructor(
    readonly def: WheelDef,
    mass: number,
    radius: number,
    cgHeight: number,
    susp: { frequency: number; damping: number; rebound: number; travelUp: number; travelDown: number },
    driven: boolean,
  ) {
    const wn = 2 * Math.PI * susp.frequency;
    this.k = mass * wn * wn;
    const crit = 2 * Math.sqrt(this.k * mass);
    this.cComp = susp.damping * crit;
    this.cReb = susp.rebound * crit;
    // Ugięcie statyczne: g / ω². Długość swobodna dobrana tak, żeby w spoczynku koło miało cgHeight.
    const sag = GRAVITY / (wn * wn);
    this.lFree = cgHeight + sag;
    this.lMax = cgHeight + susp.travelUp;
    this.compMax = sag + susp.travelDown;
    this.kBump = this.k * BUMP_STOP_FACTOR;
    this.radius = radius;
    this.inertia = driven ? 2.2 : 1.2;
    this.restLoad = mass * GRAVITY;
  }

  /** Bezwładność koła razem z odbitą bezwładnością silnika. */
  get totalInertia(): number {
    return this.inertia + this.reflected;
  }
}

/** Stan koła dla reszty gry (dym, ślady opon, dźwięk). Obiekty są wspólne i nadpisywane co klatkę. */
export interface WheelView {
  /** Czy koło dotyka podłoża. */
  grounded: boolean;
  /** Punkt styku we współrzędnych świata. */
  x: number;
  y: number;
  z: number;
  /** Prędkość punktu styku (m/s). */
  vx: number;
  vz: number;
  /** Nawierzchnia pod kołem. */
  surface: SurfaceKind;
  /** Obciążenie względem spoczynku (0 = w powietrzu, 1 = stoi, >1 = dociążone). */
  load: number;
  /** Poślizg wzdłużny κ i kąt znoszenia α (rad). */
  kappa: number;
  alpha: number;
  /** Czy koło jest napędzane. */
  driven: boolean;
  /** Intensywność poślizgu 0…1: buksowanie, blokada albo znoszenie, przeskalowane obciążeniem koła. */
  slip: number;
  /** Rodzaj poślizgu dominujący na kole: −1 blokada, 0 brak, +1 buksowanie, 2 znoszenie boczne. */
  kind: -1 | 0 | 1 | 2;
  /** Prędkość obwodowa koła (m/s). */
  rim: number;
}

/** Ciało sztywne: nadwozie albo naczepa. Stan we współrzędnych świata (m, m/s, rad/s). */
class Chassis {
  pos: V3 = ZERO;
  vel: V3 = ZERO;
  /** Orientacja: kwaternion układ pojazdu → świat. */
  q: Quat = { w: 1, x: 0, y: 0, z: 0 };
  /** Prędkość kątowa w układzie pojazdu (rad/s). */
  w: V3 = ZERO;
  /** Siły i momenty z bieżącego kroku (siły w świecie, moment względem środka masy w świecie). */
  force: V3 = ZERO;
  torque: V3 = ZERO;
  /** Moment bezwładności wokół osi pojazdu: x (pitch), y (yaw), z (roll). */
  readonly I: V3;
  readonly wheels: Wheel[];
  /** Punkty obrysu karoserii w układzie pojazdu (od środka masy): kontakt z podłożem i przeszkodami. */
  readonly hull: V3[];
  /** Ile pierwszych punktów to dolne punkty obrysu (reszta to dach i pokrywy: sprawdzamy je tylko przy przechyle). */
  readonly hullLow: number;
  /** Stan kontaktu karoserii z podłożem, do dźwięku uderzeń i pomocy w stawianiu auta. */
  hullContacts = 0;

  constructor(
    readonly mass: number,
    readonly cgHeight: number,
    size: { width: number; length: number; height: number },
    wheels: Wheel[],
    clearance: number,
    narrow = false,
  ) {
    const { width: w, length: l, height: h } = size;
    // Bryła prostopadłościenna: I = m·(a² + b²)/12 dla osi, które przecinają w środku.
    const Ix = (mass * (l * l + h * h)) / 12;
    const Iy = (mass * (w * w + l * l)) / 12;
    const Iz = Math.max(1, (mass * (w * w + h * h)) / 12);
    this.I = { x: Math.max(1, Ix), y: Math.max(1, Iy), z: Iz };
    this.wheels = wheels;
    // Obrys: progi i zderzaki (dolne punkty), krawędzie pokryw i dach. Dach jest węższy i krótszy od podłogi.
    const hw = (narrow ? 0.6 : 1) * (w / 2);
    const hl = l / 2;
    const yb = -(cgHeight - clearance);
    const yt = h - cgHeight;
    const yd = yb + (yt - yb) * 0.45;
    const low: V3[] = [];
    const high: V3[] = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        low.push({ x: sx * hw, y: yb, z: sz * hl * 0.62 });
        low.push({ x: sx * hw, y: yb + 0.2, z: sz * hl });
        high.push({ x: sx * hw * 0.98, y: yd, z: sz * hl * 0.98 });
        high.push({ x: sx * hw * 0.8, y: yt, z: sz * hl * 0.45 });
      }
    }
    this.hull = [...low, ...high];
    this.hullLow = low.length;
  }

  /** Prędkość punktu ciała położonego r (świat) od środka masy. */
  pointVelocity(r: V3): V3 {
    return add(this.vel, cross(rotate(this.q, this.w), r));
  }
}

/**
 * Model jazdy z dynamiką bryły sztywnej.
 *
 * Nadwozie ma masę, moment bezwładności i orientację (kwaternion). Każde koło
 * ma zawieszenie sprężynowo-tłumiące: sprężyna działa, gdy koło dotyka
 * podłoża, a więc przy najeździe na garb albo przy zjeździe z górki auto
 * w locie traci kontakt z ziemią i leci balistycznie, dopóki nie spadnie.
 * Opony dają siły wzdłużne (napęd i hamowanie, poślizg κ) i boczne
 * (skręt, poślizg α) z magic formula, ograniczone elipsą tarcia μ·Fz.
 * Prędkość obrotowa koła całkuje się osobno, więc buksowanie i blokada
 * wynikają z momentów napędu i hamowania, a nie z ustalonej reguły.
 * Silnik ma charakterystykę momentu, skrzynię biegów (automatyczną) i
 * ogranicznik obrotów; ABS i ręczny blokują koła. Naczepa to drugie ciało
 * sztywne z czterema kołami, połączone sprzęgiem sprężynowym w sworzniu.
 *
 * Stan jest we współrzędnych świata (double), niezależnie od floating origin.
 * Wysokość zgłaszana na zewnątrz (y) to wysokość nadwozia nad jezdnią
 * w spoczynku, więc renderer dalej stawia model na podłożu.
 */
export class Vehicle {
  /** Przebyta droga (m), do dziennika i statystyk. */
  distance = 0;
  /** Położenie kierownicy: −1 lewo … +1 prawo. */
  steer = 0;
  laneAssist = true;
  /** Czy asystent pasa właśnie prowadzi pojazd. */
  assistActive = false;
  /** Pas, do którego ciągnie asystent (m od osi, w prawo od kierunku jazdy). */
  assistLane: number | null = null;
  /** Czy pojazd ociera się o barierę lub budynek. */
  touching = false;
  /** Czy żadne koło nie dotyka podłoża (skok, lot z górki). */
  airborne = false;
  /** Nawierzchnia pod kołami (dla dźwięku, kurzu, HUD). */
  surface: SurfaceKind = 'asphalt';
  /** Pisk opon 0–1: poślizg wzdłużny (buksowanie, blokada) i boczny (dym, dźwięk). */
  skid = 0;
  /** Przyspieszenie wzdłuż i w bok pojazdu (m/s², dodatnie w lewo przy skręcie w lewo). */
  longAccel = 0;
  latAccel = 0;
  /** Kąt skrętu przednich kół (rad, dodatni w lewo). */
  wheelAngle = 0;
  /** Przechył motocykla (rad, dodatni = prawa strona w górę); dla aut 0. */
  lean = 0;
  /** Naczepa tira: punkt osi i kierunek; null dla pojazdów bez naczepy. */
  trailer: TrailerView | null = null;
  /** Stan kół (tylko ciągnik/pojazd): dla dymu, śladów opon i dźwięku. */
  readonly wheelViews: WheelView[] = [];
  /** Pojazd leży na boku albo dachu (nadwozie przechylone ponad ~70°). */
  overturned = false;
  /** Siła ostatniego uderzenia karoserii o podłoże lub przeszkodę (m/s zmiany prędkości), do dźwięku i efektów. */
  impact = 0;

  /** Silnik, sprzęgło i skrzynia biegów. */
  readonly powertrain: Powertrain;
  private readonly body: Chassis;
  private readonly tow: Chassis | null;
  private readonly hitchZ: number;
  private readonly trailerKingpin: number;
  private readonly trailerAxle: number;
  private ypr: YPR = { yaw: 0, pitch: 0, roll: 0 };
  private sinceSteer = 10;
  private barrierSide = 0;
  /** Dodatkowy obrót od asystenta pasa (rad/s), liczony raz na klatkę. */
  private assistRate = 0;
  private lastVelocity: V3 = ZERO;
  /** Jak długo pojazd leży nieruchomo przechylony (s); po RIGHTING_DELAY włącza się pomoc w stawianiu. */
  private fallenFor = 0;
  private righting = false;
  /** Kontrola trakcji: 0 = jedzie prosto, 1 = poślizg boczny albo ręczny (wyższy dozwolony poślizg kół). */
  private tcFactor = 0;
  /** Kontrola trakcji: ułamek przyczepności, jaki wolno wykorzystać napędem (sprzężenie od poślizgu kół). */
  private tcScale = 1;

  constructor(readonly spec: VehicleSpec) {
    this.powertrain = new Powertrain(spec.engine);
    this.body = new Chassis(
      spec.mass,
      spec.cgHeight,
      { width: spec.halfWidth * 2, length: spec.halfLength * 2, height: spec.height },
      this.wheelsFor(spec),
      hullClearance(spec.cgHeight, spec.suspension.travelDown),
      spec.wheels === 2,
    );
    const t = spec.trailer;
    // Naczepa: sworzeń (kingpin) jest przed środkiem masy o 0,45 długości, oś grupy o resztę.
    this.trailerKingpin = t ? 0.45 * t.length : 0;
    this.trailerAxle = t ? t.length - this.trailerKingpin : 0;
    this.hitchZ = t ? t.hitch : 0;
    if (t) {
      const size = { width: spec.halfWidth * 2, length: t.length + 1, height: spec.height + 0.6 };
      this.tow = new Chassis(t.mass, t.cgHeight, size, this.trailerWheels(spec), hullClearance(t.cgHeight, spec.suspension.travelDown));
    } else {
      this.tow = null;
    }
    for (const w of this.body.wheels) {
      this.wheelViews.push({ grounded: false, x: 0, y: 0, z: 0, vx: 0, vz: 0, surface: 'asphalt', load: 0, kappa: 0, alpha: 0, driven: w.def.driven, slip: 0, kind: 0, rim: 0 });
    }
  }

  /** Bieg (0 = pierwszy) i obroty silnika (obr/min). */
  get gear(): number {
    return this.powertrain.gear;
  }
  set gear(g: number) {
    this.powertrain.gear = Math.max(0, Math.min(this.spec.engine.gears.length - 1, Math.round(g)));
  }
  /** Stan silnika dla dźwięku: obroty, przepustnica po regulatorze, doładowanie i ogranicznik. */
  get engineSound(): { rpm: number; throttle: number; boost: number; limiter: boolean } {
    const p = this.powertrain;
    return { rpm: p.rpm, throttle: p.throttle, boost: p.boost, limiter: p.limiter };
  }

  get rpm(): number {
    return this.powertrain.rpm;
  }
  /** Czy włączony jest bieg wsteczny (hamowanie w miejscu cofa pojazd). */
  reversing = false;

  /** Położenie (m) i wysokość względem jezdni (dla kamery i modelu). */
  get x(): number {
    return this.body.pos.x;
  }
  get z(): number {
    return this.body.pos.z;
  }
  get y(): number {
    return this.body.pos.y - this.spec.cgHeight;
  }
  get yaw(): number {
    return this.ypr.yaw;
  }
  get pitch(): number {
    return this.ypr.pitch;
  }
  get roll(): number {
    return this.spec.wheels === 2 ? 0 : this.ypr.roll;
  }

  /** Prędkość wzdłuż poziomego kierunku jazdy (m/s), ujemna przy cofaniu. */
  get speed(): number {
    const f = forwardOf(this.yaw);
    return this.body.vel.x * f.x + this.body.vel.z * f.z;
  }

  set speed(v: number) {
    const f = forwardOf(this.yaw);
    const side = this.side;
    const r = { x: -f.z, z: f.x };
    this.body.vel = { x: f.x * v + r.x * side, y: this.body.vel.y, z: f.z * v + r.z * side };
    for (const w of this.body.wheels) w.omega = v / w.radius;
    for (const w of this.tow?.wheels ?? []) w.omega = v / w.radius;
  }

  /** Prędkość w bok (m/s), dodatnia w prawo: poślizg nadwozia. */
  get side(): number {
    const r = { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    return this.body.vel.x * r.x + this.body.vel.z * r.z;
  }

  /** Wektor „do przodu” w poziomie. */
  forward(): { x: number; z: number } {
    return forwardOf(this.yaw);
  }

  /** Największy kąt skrętu kół przy prędkości v (m/s): przy dużej prędkości ograniczony przyspieszeniem bocznym plus zapas na kąt znoszenia opon. */
  steerLimit(v: number): number {
    const { maxSteer, maxLateralAccel, wheelbase, steerMargin } = this.spec;
    const av = Math.abs(v);
    return av > 0.1 ? Math.min(maxSteer, Math.atan((maxLateralAccel * wheelbase) / (av * av)) + steerMargin) : maxSteer;
  }

  /** Stawia pojazd w miejscu (x, z) z kierunkiem yaw, w bezruchu, na podłożu. */
  place(x: number, z: number, yaw: number, ground: Ground): void {
    this.settleChassis(this.body, x, z, yaw, ground);
    if (this.tow && this.spec.trailer) {
      const q = quatFromYPR(yaw, 0, 0);
      const back = rotate(q, { x: 0, y: 0, z: this.hitchZ + this.trailerKingpin });
      // Naczepa stoi na poziomie ciągnika: wiadukt nad drogą nie może wziąć jej kół na swój poziom.
      const level = this.body.pos.y - this.body.cgHeight;
      this.settleChassis(this.tow, this.body.pos.x + back.x, this.body.pos.z + back.z, yaw, ground, level);
    }
    this.steer = 0;
    this.sinceSteer = 10;
    this.barrierSide = 0;
    this.assistLane = null;
    this.touching = false;
    this.skid = 0;
    this.longAccel = 0;
    this.latAccel = 0;
    this.overturned = false;
    this.righting = false;
    this.fallenFor = 0;
    this.impact = 0;
    this.reversing = false;
    this.powertrain.reset();
    this.lastVelocity = this.body.vel;
    this.refreshOutputs();
  }

  /** Jeden krok z czasem dt (s). Wewnątrz dzieli go na podkroki fizyki. */
  update(dt: number, input: DriveInput, ground: Ground): void {
    if (!(dt > 0)) return;
    this.updateSteer(dt, input);
    this.assistRate = this.laneAssistRate(input, ground);
    this.refreshNormals(ground);
    this.updatePowertrain(dt, input);
    this.updateFallen(dt);
    this.impact = 0;
    const n = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(dt / SUBSTEP)));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.step(h, ground);
    this.refreshOutputs(dt);
    this.lastVelocity = this.body.vel;
  }

  /** Ręczna zmiana biegu (±1). Włącza skrzynię ręczną. */
  shiftGear(delta: number): void {
    this.powertrain.shift(delta);
  }

  /** Przełącza skrzynię automatyczną i ręczną. */
  toggleManual(): void {
    this.powertrain.toggleManual();
  }

  get manual(): boolean {
    return this.powertrain.manual;
  }

  /** Najmniejszy z limitów momentu napędowego na kołach (kontrola trakcji, ogranicznik wheelie) albo undefined. */
  private torqueLimit(dt: number, input: DriveInput, driven: Wheel[]): number | undefined {
    const traction = this.tractionLimit(dt, input, driven);
    const wheelie = this.wheelieLimit(driven);
    if (traction === undefined) return wheelie;
    return wheelie === undefined ? traction : Math.min(traction, wheelie);
  }

  /**
   * Ogranicznik wheelie: gdy przód traci nacisk (mały udział przednich kół w całym obciążeniu),
   * moment napędowy maleje do zera. Pierwszy bieg motocykla bez tego stawia go dęba na całym rozpędzie.
   */
  private wheelieLimit(driven: Wheel[]): number | undefined {
    const share = this.liftShare('front');
    if (share === null || share >= LIFT_SHARE + LIFT_BAND) return undefined;
    let capacity = 0;
    for (const w of driven) capacity += surfaceFor(this.spec, w.surface).mu * this.spec.grip * w.load * w.radius;
    return capacity * Math.max(0, (share - LIFT_SHARE) / LIFT_BAND);
  }

  /** Udział przednich albo tylnych kół w obciążeniu pojazdu (null, gdy pojazd prawie nie dotyka podłoża). */
  private liftShare(axle: 'front' | 'rear'): number | null {
    let part = 0;
    let total = 0;
    for (const w of this.body.wheels) {
      total += w.load;
      if (w.def.steer === (axle === 'front')) part += w.load;
    }
    return total < 0.3 * this.spec.mass * GRAVITY ? null : part / total;
  }

  /**
   * Kontrola trakcji (tylko pojazdy z tractionControl): moment napędowy na kołach nie przekracza tego,
   * co opony mogą przenieść, więc moc idzie na drogę zamiast w dym. Limit jest korygowany sprzężeniem:
   * gdy koło buksuje poza cel (κ), limit szybko maleje; gdy chwyta, powoli rośnie. W poślizgu bocznym
   * (drift) i z ręcznym cel rośnie do TC_KAPPA_SLIDE: moc nadal kręci kołami i podtrzymuje poślizg,
   * ale nie wykręca tyłu (przy kilku megawatach pełne buksowanie kończyłoby się bączkiem).
   * Zwraca limit momentu (N·m) albo undefined, gdy kontrola nie działa.
   */
  private tractionLimit(dt: number, input: DriveInput, driven: Wheel[]): number | undefined {
    if (!this.spec.tractionControl) return undefined;
    const slide = Math.abs(this.side) / Math.max(3, Math.abs(this.speed));
    // 0 = jedzie prosto, 1 = w poślizgu; płynne przejście 8°…18°.
    const target = input.handbrake ? 1 : Math.max(0, Math.min(1, (slide - 0.14) / 0.18));
    this.tcFactor += (target - this.tcFactor) * Math.min(1, dt * 10);
    let limit = 0;
    let kappa = 0;
    for (const w of driven) {
      limit += surfaceFor(this.spec, w.surface).mu * this.spec.grip * w.load * w.radius;
      kappa = Math.max(kappa, Math.abs(w.kappa));
    }
    const aim = TC_KAPPA + (TC_KAPPA_SLIDE - TC_KAPPA) * this.tcFactor;
    // Poniżej celu limit odzyskuje 1,5/s; powyżej spada tym szybciej, im większy poślizg.
    const rate = kappa > aim ? -(kappa - aim) * 80 : 1.5;
    this.tcScale = Math.max(0.05, Math.min(1, this.tcScale + rate * dt));
    return limit * this.tcScale;
  }

  /** Pomoc w stawianiu: pojazd leży (na boku lub dachu) i się prawie nie rusza, więc po chwili sam wraca na koła. */
  private updateFallen(dt: number): void {
    const u = rotate(this.body.q, UP);
    const v = this.body.vel;
    const slow = v.x * v.x + v.y * v.y + v.z * v.z < 9;
    this.overturned = u.y < 0.3;
    if (this.overturned && slow) this.fallenFor += dt;
    else if (u.y > 0.75) this.fallenFor = 0;
    this.righting = this.fallenFor > RIGHTING_DELAY && u.y < 0.85;
  }

  // --- Budowa ---

  private wheelsFor(spec: VehicleSpec): Wheel[] {
    const mass = spec.mass;
    const b = spec.frontShare * spec.wheelbase;
    const a = spec.wheelbase - b;
    const half = spec.track / 2;
    const defs: WheelDef[] = [];
    const frontDriven = spec.driven === 'front' || spec.driven === 'all';
    const rearDriven = spec.driven === 'rear' || spec.driven === 'all';
    if (spec.wheels === 2) {
      defs.push({ x: 0, z: -a, steer: true, driven: frontDriven, brakeShare: 0.7, handbrake: false });
      defs.push({ x: 0, z: b, steer: false, driven: rearDriven, brakeShare: 0.3, handbrake: true });
    } else {
      for (const s of [-1, 1]) {
        defs.push({ x: s * half, z: -a, steer: true, driven: frontDriven, brakeShare: 0.6, handbrake: false });
        defs.push({ x: s * half, z: b, steer: false, driven: rearDriven, brakeShare: 0.4, handbrake: true });
      }
    }
    return defs.map((d) => {
      const share = d.z < 0 ? spec.frontShare : 1 - spec.frontShare;
      const perWheel = mass * (share / (spec.wheels === 2 ? 1 : 2));
      return new Wheel(d, perWheel, spec.wheelRadius, spec.cgHeight, spec.suspension, d.driven);
    });
  }

  private trailerWheels(spec: VehicleSpec): Wheel[] {
    const t = spec.trailer!;
    const half = spec.track / 2;
    const defs: WheelDef[] = [];
    for (const z of [this.trailerAxle - 0.65, this.trailerAxle + 0.65]) {
      for (const s of [-1, 1]) defs.push({ x: s * half, z, steer: false, driven: false, brakeShare: 0.4, handbrake: false });
    }
    return defs.map((d) => new Wheel(d, t.mass / 4, spec.wheelRadius, t.cgHeight, spec.suspension, false));
  }

  /**
   * Ustawia ciało na podłożu: wysokość ze środka kół, pochylenie i przechył z różnic wysokości.
   * refY: wysokość, na której stoi pojazd (bez niej most nad drogą mógłby „podnieść” koło na swój poziom).
   */
  private settleChassis(b: Chassis, x: number, z: number, yaw: number, ground: Ground, refY = NaN): void {
    b.vel = ZERO;
    b.w = ZERO;
    b.force = ZERO;
    b.torque = ZERO;
    const flat = quatFromYPR(yaw, 0, 0);
    b.pos = { x, y: 0, z };
    b.q = flat;
    const g = b.wheels.map((w) => {
      const m = add(b.pos, rotate(flat, { x: w.def.x, y: 0, z: w.def.z }));
      return ground.sample(m.x, m.z, refY).y;
    });
    const meanOf = (ws: Wheel[]) => ws.reduce((s, w) => s + g[b.wheels.indexOf(w)]!, 0) / Math.max(1, ws.length);
    const meanZ = (ws: Wheel[]) => ws.reduce((s, w) => s + w.def.z, 0) / Math.max(1, ws.length);
    // Ciągnik dzieli koła na przód i tył wokół środka. Naczepa ma wszystkie osie za sworzniem,
    // więc dzielimy ją w połowie rozstawu jej kół, a rozstaw bierzemy z tych kół (nie z ciągnika).
    const zs = b.wheels.map((w) => w.def.z);
    const split = zs.some((z) => z < 0) && zs.some((z) => z >= 0) ? 0 : (Math.min(...zs) + Math.max(...zs)) / 2;
    const front = b.wheels.filter((w) => w.def.z < split);
    const rear = b.wheels.filter((w) => w.def.z >= split);
    const base = b === this.body ? this.spec.wheelbase : meanZ(rear) - meanZ(front);
    const pitch = Math.atan2(meanOf(front) - meanOf(rear), base);
    const right = b.wheels.filter((w) => w.def.x > 0);
    const left = b.wheels.filter((w) => w.def.x < 0);
    const roll = this.spec.track > 0 ? Math.atan2(meanOf(right) - meanOf(left), this.spec.track) : 0;
    const mean = g.reduce((s, v) => s + v, 0) / g.length;
    b.q = quatFromYPR(yaw, pitch, roll);
    b.pos = { x, y: mean + b.cgHeight, z };
    for (const w of b.wheels) {
      const m = add(b.pos, rotate(b.q, { x: w.def.x, y: 0, z: w.def.z }));
      const s = ground.sample(m.x, m.z, m.y);
      const u = rotate(b.q, UP);
      w.ellPrev = (m.y - s.y) / Math.max(u.y, 0.2);
      w.omega = 0;
      w.load = 0;
    }
  }

  // --- Sterowanie ---

  private updateSteer(dt: number, input: DriveInput): void {
    if (Math.abs(input.steer) > 0.05) this.sinceSteer = 0;
    else this.sinceSteer += dt;
    if (input.analogSteer) {
      this.steer = input.steer;
    } else {
      const outward = Math.abs(input.steer) > Math.abs(this.steer) && input.steer * this.steer >= 0;
      this.steer = approach(this.steer, input.steer, (outward ? this.spec.steerRate : this.spec.steerReturn) * dt);
    }
    // Kąt kierownicy (lewo dodatnie): kierownica razy ograniczenie prędkości, plus poprawka asystenta pasa.
    const v = Math.max(1, Math.abs(this.speed));
    let delta = -this.steer * this.steerLimit(this.speed);
    if (this.assistRate !== 0) delta += Math.atan((this.assistRate * this.spec.wheelbase) / v);
    this.wheelAngle = delta;
    for (const w of this.body.wheels) w.steerAngle = w.def.steer ? ackermann(delta, this.spec.wheelbase, w.def.x) : 0;
  }

  /** Asystent pasa (pure pursuit): zwraca dodatkową prędkość obrotu (rad/s) albo 0. */
  private laneAssistRate(input: DriveInput, ground: Ground): number {
    this.assistActive = false;
    const v = this.speed;
    if (this.laneAssist && !input.autopilot && this.sinceSteer > ASSIST_DELAY && v > ASSIST_MIN_SPEED && this.surface === 'asphalt') {
      const assist = this.pursuit(ground, v);
      if (assist !== null) {
        this.assistActive = true;
        return assist * Math.min(1, (this.sinceSteer - ASSIST_DELAY) / ASSIST_FADE_IN);
      }
    } else if (this.sinceSteer <= ASSIST_DELAY) {
      this.assistLane = null;
    }
    return 0;
  }

  /**
   * Asystent pasa (pure pursuit): celuje w środek pasa kawałek przed
   * pojazdem. Zwraca dodatkową prędkość obrotu albo null, gdy nie ma
   * czego się trzymać. Jego siła jest ograniczona, więc kierowca zawsze wygrywa.
   */
  private pursuit(ground: Ground, v: number): number | null {
    const f = forwardOf(this.yaw);
    const here = ground.road(this.x, this.z, this.y);
    if (here && here.inside >= 0 && here.kind !== 'junction') {
      const s0 = Math.sign(here.tx * f.x + here.tz * f.z) || 1;
      if (Math.abs(here.tx * f.x + here.tz * f.z) > 0.85) {
        this.assistLane = nearestLane(here, here.offset * s0);
      }
    }
    if (this.assistLane === null) return null;

    const look = Math.max(12, v * 1.1);
    const px = this.x + f.x * look;
    const pz = this.z + f.z * look;
    let gx: number;
    let gz: number;
    const ahead = ground.road(px, pz, this.y);
    const dot = ahead ? ahead.tx * f.x + ahead.tz * f.z : 0;
    if (ahead && ahead.kind !== 'junction' && Math.abs(dot) > 0.8) {
      const s = Math.sign(dot);
      const lane = nearestLane(ahead, this.assistLane);
      // Rzut punktu na oś i przesunięcie na pas; prawa normalna osi to (−tz, tx).
      const ox = px + ahead.tz * ahead.offset;
      const oz = pz - ahead.tx * ahead.offset;
      gx = ox - ahead.tz * s * lane - this.x;
      gz = oz + ahead.tx * s * lane - this.z;
    } else if (here && here.kind !== 'junction' && Math.abs(here.tx * f.x + here.tz * f.z) > 0.85) {
      // Przed nami plac skrzyżowania: trzymamy kierunek obecnej osi.
      const s = Math.sign(here.tx * f.x + here.tz * f.z);
      const shift = s * this.assistLane - here.offset;
      gx = here.tx * s * look - here.tz * shift;
      gz = here.tz * s * look + here.tx * shift;
    } else {
      return null;
    }

    const alpha = wrapAngle(yawOf(gx, gz) - this.yaw);
    if (Math.abs(alpha) > 0.5) return null;
    const rate = (2 * v * Math.sin(alpha)) / Math.sqrt(gx * gx + gz * gz);
    const maxRate = Math.min(0.35, (this.spec.maxLateralAccel * 0.85) / v);
    return Math.max(-maxRate, Math.min(maxRate, rate));
  }

  // --- Napęd i hamulce ---

  /** Silnik, skrzynia i hamulce: momenty na koła na ten krok. */
  private updatePowertrain(dt: number, input: DriveInput): void {
    const spec = this.spec;
    const v = this.speed;
    const driven = this.body.wheels.filter((w) => w.def.driven);
    const wAvg = driven.length ? driven.reduce((s, w) => s + w.omega, 0) / driven.length : 0;
    // Hamowanie przy zatrzymaniu i S = cofanie (jak w starym modelu).
    const reversing = input.brake > 0 && input.throttle === 0 && v < 0.5;
    this.reversing = reversing;

    const throttle = reversing ? Math.min(1, input.brake * 0.6) : input.throttle;
    // Ogranicznik prędkości: powyżej limitu moment maleje do zera w ciągu 0,4 m/s.
    const limit = reversing ? spec.maxReverse : spec.maxSpeed;
    const over = Math.abs(v) - limit;
    const limiter = over > 0 ? Math.max(0, 1 - over / 0.4) : 1;
    // Hamowanie silnikiem, obroty, zmiany biegów i poślizg sprzęgła liczy napęd (engine.ts).
    const out = this.powertrain.update(dt, {
      throttle: throttle * limiter,
      wheelOmega: wAvg,
      reverse: reversing,
      groundOmega: v / spec.wheelRadius,
      brake: reversing ? 0 : input.brake,
      maxWheelTorque: this.torqueLimit(dt, input, driven),
    });
    for (const w of this.body.wheels) {
      const share = w.def.driven && driven.length ? 1 / driven.length : 0;
      w.driveTorque = out.wheelTorque * share;
      w.reflected = out.reflectedInertia * share;
    }
    for (const w of this.tow?.wheels ?? []) w.driveTorque = 0;

    // Hamulce: pedał rozdziela moment po kołach, ręczny blokuje tylne koła.
    const brake = reversing ? 0 : Math.max(input.brake, v < -0.5 ? input.throttle : 0);
    // Ogranicznik stoppie (tylko jednoślady): gdy tył traci nacisk, hamulec przedni słabnie, bo bez obciążonego tyłu opona nie trzyma w zakręcie.
    const lift = spec.wheels === 2 ? this.liftShare('rear') : null;
    const frontBrake = lift === null ? 1 : Math.max(0.15, Math.min(1, (lift - LIFT_SHARE) / LIFT_BAND));
    for (const w of this.body.wheels) {
      w.brakeTorque = brake * spec.brakeTorque * w.def.brakeShare * (w.def.steer ? frontBrake : 1);
      w.handTorque = input.handbrake && w.def.handbrake ? spec.handbrakeTorque : 0;
    }
    for (const w of this.tow?.wheels ?? []) {
      w.brakeTorque = brake * spec.brakeTorque * w.def.brakeShare;
    }
  }

  // --- Podłoże ---

  /** Nachylenie podłoża pod każdym kołem (jeden raz na klatkę wystarcza do opon). */
  private refreshNormals(ground: Ground): void {
    for (const b of [this.body, this.tow]) {
      if (!b) continue;
      const flat = b.q;
      for (const w of b.wheels) {
        const m = add(b.pos, rotate(flat, { x: w.def.x, y: 0, z: w.def.z }));
        const e = NORMAL_PROBE;
        const gx = (ground.sample(m.x + e, m.z, m.y).y - ground.sample(m.x - e, m.z, m.y).y) / (2 * e);
        const gz = (ground.sample(m.x, m.z + e, m.y).y - ground.sample(m.x, m.z - e, m.y).y) / (2 * e);
        w.normal = normalize({ x: -gx, y: 1, z: -gz });
      }
    }
  }

  // --- Krok fizyki ---

  private step(h: number, ground: Ground): void {
    const a = this.body;
    const t = this.tow;
    a.force = ZERO;
    a.torque = ZERO;
    if (t) {
      t.force = ZERO;
      t.torque = ZERO;
    }

    this.stepWheels(a, h, ground, true);
    if (t) this.stepWheels(t, h, ground, false);
    this.stepHull(a, ground);
    if (t) this.stepHull(t, ground);
    if (t && this.spec.trailer) this.stepHitch(a, t);
    if (this.spec.wheels === 2) this.riderBalance(a);
    if (this.righting) this.rightBody(a);

    // Opór powietrza działa na całe ciało; grawitację dodajemy przy całkowaniu.
    for (const b of t ? [a, t] : [a]) {
      const s = Math.sqrt(dot(b.vel, b.vel));
      b.force = add(b.force, scale(b.vel, -0.5 * AIR_DENSITY * this.spec.dragArea * s));
    }
    // Docisk aerodynamiczny rośnie z kwadratem prędkości i znika, gdy auto leży na boku.
    const cl = this.spec.downforce ?? 0;
    if (cl > 0) {
      const up = Math.max(0, rotate(a.q, UP).y);
      const v2 = a.vel.x * a.vel.x + a.vel.z * a.vel.z;
      a.force = add(a.force, { x: 0, y: -0.5 * AIR_DENSITY * cl * v2 * up, z: 0 });
    }

    integrate(a, h);
    if (t) integrate(t, h);
    this.collideWalls(ground);
  }

  /** Zawieszenie i opony wszystkich kół ciała. */
  private stepWheels(b: Chassis, h: number, ground: Ground, tractor: boolean): void {
    const u = rotate(b.q, UP);
    const uy = Math.max(u.y, 0.2);
    // Przy dużym przechyle koła nie sięgają podłoża: ich siły wygasają, a kontakt przejmuje karoseria (stepHull).
    const gate = clamp01((u.y - WHEELS_OFF) / (WHEELS_FULL - WHEELS_OFF));
    const grip = this.spec.grip;
    const n = b.wheels.length;
    // Najpierw ściśnięcie każdego zawieszenia, potem stabilizatory (potrzebują obu kół osi), na końcu siły.
    for (let i = 0; i < n; i++) {
      const w = b.wheels[i]!;
      const mount = rotate(b.q, { x: w.def.x, y: 0, z: w.def.z });
      const m = add(b.pos, mount);
      const g = ground.sample(m.x, m.z, m.y);
      // Długość zawieszenia: od mocowania do podłoża wzdłuż osi zawieszenia.
      const ell = (m.y - g.y) / uy;
      const vc = Math.max(-MAX_WHEEL_SPEED, Math.min(MAX_WHEEL_SPEED, (w.ellPrev - ell) / h));
      w.ellPrev = ell;
      w.surface = g.surface;
      MOUNTS[i] = mount;
      ELLS[i] = ell;
      // Ściśnięcie ma twardy kres: mocowanie pod ziemią (teren, przewrócone auto) nie daje nieskończonej siły.
      const x = Math.min(w.lFree - ell, w.compMax + BUMP_OVERRUN);
      COMP[i] = gate > 0 && ell <= w.lMax ? x : NaN;
      let f = w.k * x + (vc > 0 ? w.cComp : w.cReb) * vc;
      if (x > w.compMax) f += w.kBump * (x - w.compMax);
      FORCE[i] = f;
    }
    // Stabilizator: para kół jednej osi (w wheelsFor: i to koło lewe, i + 2 prawe tej samej osi). Sztywniejszy przód przenosi
    // w zakręcie więcej obciążenia na zewnętrzne przednie koło, przód traci przyczepność pierwszy
    // i auto przy granicy jest lekko podsterowne zamiast wpadać w obrót.
    const roll = tractor ? this.spec.antiRoll : undefined;
    if (roll && b.wheels.length === 4) {
      for (let i = 0; i < 2; i++) {
        if (Number.isNaN(COMP[i]!) || Number.isNaN(COMP[i + 2]!)) continue;
        const w = b.wheels[i]!;
        const k = (w.def.steer ? roll[0] : roll[1]) * w.k;
        const t = k * (COMP[i]! - COMP[i + 2]!);
        FORCE[i]! += t;
        FORCE[i + 2]! -= t;
      }
    }
    let contact = false;
    for (let i = 0; i < n; i++) {
      const w = b.wheels[i]!;
      // Zawieszenie tylko pcha w górę; ciągnąć nie może, więc przy rozciągnięciu koło puszcza.
      const load = Number.isNaN(COMP[i]!) ? 0 : Math.max(0, FORCE[i]!) * gate;
      w.load = load;
      if (load > 0) {
        contact = true;
        const mount = MOUNTS[i]!;
        const susp = scale(u, load);
        b.force = add(b.force, susp);
        b.torque = add(b.torque, cross(mount, susp));
        this.tireStep(b, w, h, add(b.pos, mount), ELLS[i]!, grip);
      } else {
        // W powietrzu koło swobodnie się kręci: tylko napęd i hamulec zmieniają jego obroty.
        const bw = brakeStep(w.omega, w.brakeTorque + w.handTorque);
        w.omega += (w.driveTorque - bw.torque) / (w.totalInertia / h + bw.damping);
        w.kappa = 0;
        w.alpha = 0;
        w.usage = 0;
      }
    }
    if (tractor) this.airborne = !contact;
  }

  /**
   * Karoseria jako punkty obrysu (progi, zderzaki, krawędzie pokryw, dach), które mogą dotknąć podłoża.
   * W zwykłej jeździe nie dotykają go wcale, więc nic nie zmieniają. Gdy auto się przewraca, kładzie
   * się na dachu albo na boku i ślizga się na blasze, a nie zapada pod teren. Każdy punkt to
   * sprężyna z tłumikiem w pionie i tarcie suche w poziomie.
   */
  private stepHull(b: Chassis, ground: Ground): void {
    const u = rotate(b.q, UP);
    // Dach i pokrywy sprawdzamy tylko przy przechyle: wcześniej nie mają jak dotknąć ziemi.
    const count = u.y > 0.8 ? b.hullLow : b.hull.length;
    const k = (b.mass * GRAVITY) / (4 * HULL_SAG);
    const c = 2 * HULL_DAMPING * Math.sqrt((k * b.mass) / 4);
    let contacts = 0;
    for (let i = 0; i < count; i++) {
      const r = rotate(b.q, b.hull[i]!);
      const py = b.pos.y + r.y;
      const g = ground.sample(b.pos.x + r.x, b.pos.z + r.z, py);
      const depth = Math.min(HULL_MAX_DEPTH, g.y - py);
      if (depth <= 0) continue;
      contacts++;
      const v = b.pointVelocity(r);
      const fn = Math.max(0, k * depth - c * v.y);
      const mu = HULL_FRICTION * surfaceFor(this.spec, g.surface).mu;
      const vt = Math.sqrt(v.x * v.x + v.z * v.z);
      // Tarcie suche wygładzone poniżej 0,3 m/s, żeby leżące auto nie drgało.
      const slide = vt > 1e-6 ? (mu * fn * Math.min(1, vt / 0.3)) / vt : 0;
      const f: V3 = { x: -v.x * slide, y: fn, z: -v.z * slide };
      b.force = add(b.force, f);
      b.torque = add(b.torque, cross(r, f));
      if (b === this.body && v.y < -1) this.impact = Math.max(this.impact, -v.y);
    }
    b.hullContacts = contacts;
  }

  /** Pomoc w stawianiu: moment wokół osi, która obraca „górę” pojazdu ku górze świata, z tłumieniem obrotu. */
  private rightBody(b: Chassis): void {
    const u = rotate(b.q, UP);
    let axis = cross(u, UP);
    const len = Math.sqrt(axis.x * axis.x + axis.y * axis.y + axis.z * axis.z);
    if (len < 0.25) {
      // Dachem do dołu: kierunek obrotu jest dowolny, więc przewracamy wokół osi wzdłużnej.
      const f = rotate(b.q, { x: 0, y: 0, z: -1 });
      axis = normalize({ x: f.x, y: 0, z: f.z });
      if (axis.x === 0 && axis.z === 0) axis = { x: 1, y: 0, z: 0 };
    } else {
      axis = scale(axis, 1 / len);
    }
    const spin = dot(rotate(b.q, b.w), axis);
    const push = b.mass * GRAVITY * Math.max(0.4, this.spec.halfWidth) * 1.8 * Math.max(-0.5, Math.min(1, 1 - spin / 2.5));
    b.torque = add(b.torque, scale(axis, push));
  }

  /** Siły opony jednego koła w kroku h (ślizg wzdłużny i boczny, elipsa tarcia, opór toczenia). */
  private tireStep(b: Chassis, w: Wheel, h: number, m: V3, ell: number, grip: number): void {
    const surf: SurfaceSpec = surfaceFor(this.spec, w.surface);
    const u = rotate(b.q, UP);
    // Punkt styku opony: w dół od mocowania wzdłuż osi zawieszenia.
    const contact = sub(m, scale(u, ell));
    const rC = sub(contact, b.pos);
    const n = w.normal;
    const steer = w.steerAngle;
    const heading = rotate(b.q, { x: -Math.sin(steer), y: 0, z: -Math.cos(steer) });
    const ft = normalize(sub(heading, scale(n, dot(heading, n))));
    const rt = normalize(cross(ft, n));
    const vC = b.pointVelocity(rC);
    const vx = dot(vC, ft);
    const vy = dot(vC, rt);
    const R = w.radius;
    const wr = w.omega * R;
    // Skala poślizgu: przy prawie zatrzymanym kole nie mniejsza niż 0,3 m/s, żeby auto na hamulcu nie pełzało.
    const D = Math.max(Math.abs(vx), Math.abs(wr), 0.3);
    const kappa = (wr - vx) / D;
    const tanAlpha = vy / Math.max(Math.abs(vx), 0.5);
    const limit = surf.mu * grip * tireLoad(w.load, (b.mass * GRAVITY) / b.wheels.length);
    const slip = tireForce(kappa, tanAlpha);
    const fx0 = limit * slip.fx;
    const fy0 = limit * slip.fy;
    // Nachylenie krzywej wzdłużnej w punkcie pracy: pozwala całkować obroty koła niejawnie (stabilnie).
    const dk = 1e-3;
    const tangent = (limit * (tireForce(kappa + dk, tanAlpha).fx - tireForce(kappa - dk, tanAlpha).fx)) / (2 * dk);
    // Za szczytem krzywej styczna spada do zera i krok byłby jawny: koło przeskakiwałoby przez zerowy poślizg
    // (chaotyczne drgania κ przy małych prędkościach). Nachylenie sieczne (siła / poślizg) to utrzymuje w ryzach.
    const secant = Math.abs(kappa) > 0.02 ? fx0 / kappa : 0;
    const K = Math.max(0, tangent, secant);

    // Moment hamulca przeciwny do obrotu; ABS zmniejsza go przy blokowaniu.
    // ABS obniża tylko hamulec roboczy; ręczny blokuje tylne koła, jak w prawdziwym aucie.
    let brake = w.brakeTorque;
    if (this.spec.abs && w.kappa < ABS_SLIP && brake > 0) brake *= ABS_FACTOR;
    const bw = brakeStep(w.omega, brake + w.handTorque);
    const dw = (w.driveTorque - bw.torque - R * fx0) / (w.totalInertia / h + bw.damping + (R * R * K) / D);
    w.omega += dw;
    const dK = (R / D) * dw;
    const capped = capForce(fx0 + K * dK, fy0, limit);
    // Opór toczenia: opona kosztuje energię, a na miękkim gruncie i trawie znacznie więcej.
    // Przy małych prędkościach działa jak tarcie suche (saturuje po kilku cm/s), więc stojące auto się nie chwieje.
    const roll = -(surf.crr + surf.crrSpeed * Math.abs(vx)) * w.load * Math.max(-1, Math.min(1, vx / 0.05));
    const force = add(scale(ft, capped.fx + roll), scale(rt, capped.fy));
    b.force = add(b.force, force);
    b.torque = add(b.torque, cross(rC, force));

    w.kappa = kappa;
    w.alpha = Math.atan(tanAlpha);
    w.usage = slip.usage;
    w.contact = contact;
    w.contactVelocity = vC;
  }

  /**
   * Kierowca motocykla utrzymuje równowagę. Docelowy przechył to kąt, przy którym siła
   * odśrodkowa z zakrętu równoważy ciężar (tg φ = v²·tg δ / (L·g), δ to kąt skrętu przedniego koła).
   * Regulator PD dąży do niego momentem wokół osi jazdy. Bez niego motocykl przewróciłby się na pierwszym zakręcie.
   */
  private riderBalance(b: Chassis): void {
    const v = this.speed;
    // Cel z geometrii, a nie ze zmierzonej prędkości obrotu: ta drga przy hamowaniu i przechyle.
    const delta = b.wheels[0]!.steerAngle;
    const target = Math.max(-RIDER_MAX_LEAN, Math.min(RIDER_MAX_LEAN, Math.atan((v * v * Math.tan(delta)) / (this.spec.wheelbase * GRAVITY))));
    const roll = yprOf(b.q).roll;
    const I = b.I.z;
    const wn = RIDER_FREQUENCY;
    const tau = -(I * wn * wn * (roll - target) + 2 * RIDER_DAMPING * wn * I * b.w.z);
    const yaw = -b.I.y * RIDER_YAW_DAMPING * b.w.y;
    b.torque = add(b.torque, rotate(b.q, { x: 0, y: yaw, z: tau }));
  }

  /** Sprzęg naczepy: sprężyna i tłumik w sworzniu, siła na ciągnik i naczepę w punkcie sworznia. */
  private stepHitch(a: Chassis, t: Chassis): void {
    const ha = add(a.pos, rotate(a.q, { x: 0, y: 0, z: this.hitchZ }));
    const ht = add(t.pos, rotate(t.q, { x: 0, y: 0, z: -this.trailerKingpin }));
    const e = sub(ha, ht);
    const ev = sub(a.pointVelocity(sub(ha, a.pos)), t.pointVelocity(sub(ht, t.pos)));
    const mEff = (a.mass * t.mass) / (a.mass + t.mass);
    const c = 2 * HITCH_DAMPING_RATIO * Math.sqrt(HITCH_STIFFNESS * mEff);
    const f = add(scale(e, -HITCH_STIFFNESS), scale(ev, -c));
    a.force = add(a.force, f);
    a.torque = add(a.torque, cross(sub(ha, a.pos), f));
    t.force = sub(t.force, f);
    t.torque = sub(t.torque, cross(sub(ht, t.pos), f));
  }

  // --- Przeszkody ---

  /** Punkty obrysu w świecie: położenie bezwzględne i wektor od środka masy. */
  private hullWorld(b: Chassis): { p: V3; r: V3 }[] {
    return b.hull.map((local) => {
      const r = rotate(b.q, local);
      return { p: add(b.pos, r), r };
    });
  }

  /**
   * Bariery w pasie rozdziału, krawędzie mostów i budynki. Przeszkodę sprawdzamy punktami obrysu
   * karoserii (a nie okręgiem wokół środka), więc auto uderza narożnikiem, a nie niewidzialnym kołem:
   * impuls działa w prawdziwym punkcie styku i daje obrót, a tarcie o ścianę hamuje przy ocieraniu.
   */
  private collideWalls(ground: Ground): void {
    const b = this.body;
    let hitAny = false;
    const hit = ground.road(b.pos.x, b.pos.z, this.y);
    const pts = this.hullWorld(b);
    // Największy zasięg obrysu od środka (m): w tym oknie bariera może jeszcze dotknąć karoserii.
    const reach = Math.sqrt(this.spec.halfWidth * this.spec.halfWidth + this.spec.halfLength * this.spec.halfLength) + 0.3;

    // Płyta mostu: bariery po obu krawędziach, z płyty nie da się zjechać.
    if (hit && hit.deck) {
      const side = Math.sign(hit.offset) || 1;
      const edge = hit.halfWidth - 0.4;
      const n: V3 = { x: hit.tz * side, y: 0, z: -hit.tx * side };
      const depths = pts.map(({ p }) => side * (hit.offset + (p.x - b.pos.x) * -hit.tz + (p.z - b.pos.z) * hit.tx) - edge);
      if (this.bump(b, n, pts, depths)) hitAny = true;
    }

    if (hit && hit.kind === 'highway' && hit.barrier && Math.abs(hit.offset) < BARRIER_HALF + reach) {
      // Strona jest zapamiętana z chwili, gdy środek był jeszcze daleko od bariery (szybki pojazd nie przeskoczy).
      const side = this.barrierSide || Math.sign(hit.offset) || 1;
      const n: V3 = { x: -hit.tz * side, y: 0, z: hit.tx * side };
      const depths = pts.map(({ p }) => BARRIER_HALF - side * (hit.offset + (p.x - b.pos.x) * -hit.tz + (p.z - b.pos.z) * hit.tx));
      if (this.bump(b, n, pts, depths)) hitAny = true;
    } else if (hit && hit.kind === 'highway') {
      this.barrierSide = Math.sign(hit.offset);
    } else {
      this.barrierSide = 0;
    }

    for (const f of ground.buildings?.(b.pos.x, b.pos.z, this.spec.halfLength + 2) ?? []) {
      // Przeszkoda na innym poziomie (np. wyspa ronda pod wiaduktem) nie blokuje.
      if (this.y > f.top + 0.3 || this.y < f.base - 4) continue;
      if (f.ux === 0 && f.uz === 0) {
        // Walec (pień, słup): normalna od osi do punktu.
        let n: V3 = { x: 1, y: 0, z: 0 };
        let deepest = 0;
        const depths = pts.map(({ p }) => {
          const dx = p.x - f.x;
          const dz = p.z - f.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          return f.w / 2 - dist;
        });
        for (let i = 0; i < pts.length; i++) {
          if (depths[i]! > deepest) {
            deepest = depths[i]!;
            const dx = pts[i]!.p.x - f.x;
            const dz = pts[i]!.p.z - f.z;
            const dist = Math.sqrt(dx * dx + dz * dz);
            n = dist > 1e-6 ? { x: dx / dist, y: 0, z: dz / dist } : n;
          }
        }
        if (deepest > 0 && this.bump(b, n, pts, depths)) hitAny = true;
        continue;
      }
      // Prostokąt obrócony: dla każdego punktu płytsza z dwóch osi wyznacza ścianę, o którą uderza.
      let best = 0;
      let n: V3 = { x: f.ux, y: 0, z: f.uz };
      for (const { p } of pts) {
        const dx = p.x - f.x;
        const dz = p.z - f.z;
        const a = dx * f.ux + dz * f.uz;
        const c = dx * f.vx + dz * f.vz;
        const pa = f.w / 2 - Math.abs(a);
        const pc = f.d / 2 - Math.abs(c);
        if (pa <= 0 || pc <= 0) continue;
        const depth = Math.min(pa, pc);
        if (depth > best) {
          best = depth;
          n = pa < pc ? { x: f.ux * (Math.sign(a) || 1), y: 0, z: f.uz * (Math.sign(a) || 1) } : { x: f.vx * (Math.sign(c) || 1), y: 0, z: f.vz * (Math.sign(c) || 1) };
        }
      }
      if (best <= 0) continue;
      // Głębokość każdego punktu liczona wzdłuż wybranej normalnej (pozostałe punkty tej samej ściany).
      const alongU = Math.abs(n.x * f.ux + n.z * f.uz) > 0.5;
      const half = alongU ? f.w / 2 : f.d / 2;
      const latHalf = alongU ? f.d / 2 : f.w / 2;
      const lx = alongU ? f.vx : f.ux;
      const lz = alongU ? f.vz : f.uz;
      const depths = pts.map(({ p }) => {
        const dx = p.x - f.x;
        const dz = p.z - f.z;
        const along = dx * n.x + dz * n.z;
        const lat = dx * lx + dz * lz;
        return Math.abs(lat) < latHalf && Math.abs(along) < half ? half - along : 0;
      });
      if (this.bump(b, n, pts, depths)) hitAny = true;
    }
    this.touching = hitAny;
  }

  /**
   * Zderzenie z pionową ścianą o normalnej n (pozioma, ze ściany do pojazdu). depths[i] to zagłębienie
   * i-tego punktu obrysu w ścianie. Pojazd jest odsuwany o największe zagłębienie, a w każdym punkcie, który
   * wbija się w ścianę, zmieniamy prędkość impulsem (odbicie z małym współczynnikiem) i tarciem stycznym.
   */
  private bump(b: Chassis, n: V3, pts: { p: V3; r: V3 }[], depths: number[]): boolean {
    let deepest = 0;
    for (const d of depths) deepest = Math.max(deepest, d);
    if (!(deepest > 0)) return false;
    b.pos = add(b.pos, scale(n, deepest));
    for (let i = 0; i < pts.length; i++) {
      if (!(depths[i]! > 0)) continue;
      const r = pts[i]!.r;
      const v = b.pointVelocity(r);
      const vn = dot(v, n);
      if (vn >= 0) continue;
      const rnB = rotateInverse(b.q, cross(r, n));
      const invMass = 1 / b.mass + (rnB.x * rnB.x) / b.I.x + (rnB.y * rnB.y) / b.I.y + (rnB.z * rnB.z) / b.I.z;
      const j = (-(1 + WALL_RESTITUTION) * vn) / invMass;
      this.applyImpulse(b, r, scale(n, j));
      // Tarcie o ścianę: hamuje ślizg wzdłuż niej, nie więcej niż potrzeba do zatrzymania punktu.
      const vt = sub(v, scale(n, vn));
      const vtLen = Math.sqrt(vt.x * vt.x + vt.y * vt.y + vt.z * vt.z);
      if (vtLen > 1e-3) {
        const jt = Math.min(WALL_FRICTION * j, b.mass * vtLen * 0.5);
        this.applyImpulse(b, r, scale(vt, -jt / vtLen));
      }
      if (b === this.body) this.impact = Math.max(this.impact, -vn);
    }
    return true;
  }

  /** Impuls J (świat) w punkcie o wektorze r od środka masy: zmienia pęd i prędkość kątową. */
  private applyImpulse(b: Chassis, r: V3, J: V3): void {
    b.vel = add(b.vel, scale(J, 1 / b.mass));
    const dw = rotateInverse(b.q, cross(r, J));
    b.w = { x: clampSpin(b.w.x + dw.x / b.I.x), y: clampSpin(b.w.y + dw.y / b.I.y), z: clampSpin(b.w.z + dw.z / b.I.z) };
  }

  // --- Wyjście dla reszty gry ---

  private refreshOutputs(dt = 0): void {
    this.ypr = yprOf(this.body.q);
    this.lean = this.spec.wheels === 2 ? this.ypr.roll : 0;
    const f = forwardOf(this.yaw);
    const v = this.body.vel;
    const horizontal = Math.sqrt(v.x * v.x + v.z * v.z);
    if (dt > 0) {
      this.distance += horizontal * dt;
      const accel = scale(sub(v, this.lastVelocity), 1 / dt);
      this.longAccel = accel.x * f.x + accel.z * f.z;
      this.latAccel = -(accel.x * -f.z + accel.z * f.x);
    }
    // Poślizg: buksowanie i blokada wzdłużne, ślizg boczny.
    let skid = 0;
    let surfaceWeight = -1;
    const wheels = this.body.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i]!;
      const view = this.wheelViews[i]!;
      view.grounded = w.load > 0;
      view.driven = w.def.driven;
      view.load = w.load / w.restLoad;
      view.surface = w.surface;
      view.rim = w.omega * w.radius;
      if (w.load <= 0) {
        view.slip = 0;
        view.kind = 0;
        view.kappa = 0;
        view.alpha = 0;
        continue;
      }
      const longitudinal = Math.min(1, Math.max(0, (Math.abs(w.kappa) - 0.15) / 0.2));
      const lateral = Math.min(1, Math.max(0, (Math.abs(w.alpha) - 0.1) / 0.15));
      skid = Math.max(skid, longitudinal, lateral);
      if (w.load > surfaceWeight) {
        surfaceWeight = w.load;
        this.surface = w.surface;
      }
      view.x = w.contact.x;
      view.y = w.contact.y;
      view.z = w.contact.z;
      view.vx = w.contactVelocity.x;
      view.vz = w.contactVelocity.z;
      view.kappa = w.kappa;
      view.alpha = w.alpha;
      // Każde koło ma własny poślizg, ważony tym, jak mocno jest dociśnięte: koło odciążone prawie nie dymi.
      const weight = Math.min(1.4, view.load);
      const burn = Math.max(0, w.kappa - 0.12) / 0.3;
      const lock = Math.max(0, -w.kappa - 0.2) / 0.4;
      const side = Math.max(0, Math.abs(w.alpha) - 0.1) / 0.17;
      const strongest = Math.max(burn, lock, side);
      view.kind = strongest <= 0.02 ? 0 : burn >= lock && burn >= side ? 1 : lock >= side ? -1 : 2;
      view.slip = Math.min(1, strongest) * Math.min(1, weight);
    }
    this.skid = skid;
    // Nawierzchnia dla pojazdu w powietrzu zostaje ta sprzed skoku.
    this.airborne = this.body.wheels.every((w) => w.load <= 0);
    this.updateTrailerView();
  }

  private updateTrailerView(): void {
    const t = this.tow;
    if (!t || !this.spec.trailer) {
      this.trailer = null;
      return;
    }
    const origin = add(t.pos, rotate(t.q, { x: 0, y: 0, z: this.trailerAxle }));
    const ypr = yprOf(t.q);
    this.trailer = { x: origin.x, z: origin.z, y: origin.y - t.cgHeight, yaw: ypr.yaw, pitch: ypr.pitch, roll: ypr.roll };
  }
}

/** Całkowanie ciała: siły → przyspieszenie, moment → przyspieszenie kątowe (z członem żyroskopowym), kwaternion. */
function integrate(b: Chassis, h: number): void {
  const m = b.mass;
  const a = { x: b.force.x / m, y: b.force.y / m - GRAVITY, z: b.force.z / m };
  b.vel = add(b.vel, scale(a, h));
  b.pos = add(b.pos, scale(b.vel, h));

  const tb = rotateInverse(b.q, b.torque);
  const w = b.w;
  const I = b.I;
  // ω × Iω w układzie ciała (I diagonalne).
  const gx = (I.z - I.y) * w.y * w.z;
  const gy = (I.x - I.z) * w.z * w.x;
  const gz = (I.y - I.x) * w.x * w.y;
  const dwx = (tb.x - gx) / I.x;
  const dwy = (tb.y - gy) / I.y;
  const dwz = (tb.z - gz) / I.z;
  const nw = {
    x: clampSpin(w.x + dwx * h),
    y: clampSpin(w.y + dwy * h),
    z: clampSpin(w.z + dwz * h),
  };
  b.w = nw;
  // q' = ½ q ⊗ (0, ω).
  const dq = quatMul(b.q, { w: 0, x: nw.x, y: nw.y, z: nw.z });
  b.q = quatNormalize({ w: b.q.w + 0.5 * h * dq.w, x: b.q.x + 0.5 * h * dq.x, y: b.q.y + 0.5 * h * dq.y, z: b.q.z + 0.5 * h * dq.z });
  b.force = ZERO;
  b.torque = ZERO;
}

function clampSpin(v: number): number {
  return Math.max(-MAX_SPIN, Math.min(MAX_SPIN, v));
}

/** Środek pasa drogi `hit` najbliższy pozycji `offRight` (m w prawo od kierunku jazdy). */
function nearestLane(hit: RoadHit, offRight: number): number {
  if (hit.kind === 'junction') return offRight;
  const lanes = LANE_OFFSETS[hit.kind];
  // Na autostradzie nie przeskakujemy przez pas rozdziału.
  const sides = hit.kind === 'highway' ? [Math.sign(offRight) || 1] : [1, -1];
  let best = lanes[0]!;
  let bestD = Infinity;
  for (const side of sides) {
    for (const l of lanes) {
      const d = Math.abs(side * l - offRight);
      if (d < bestD) {
        bestD = d;
        best = side * l;
      }
    }
  }
  return best;
}

