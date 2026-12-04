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
import { surfaceFor, type SurfaceKind, type SurfaceSpec, type VehicleSpec } from './specs';
import { frictionEllipse, LATERAL, LONGITUDINAL, magic } from './tire';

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
const ABS_SLIP = -0.15;
const ABS_FACTOR = 0.35;
/** Odległość (m), na której liczymy nachylenie podłoża pod kołem. */
const NORMAL_PROBE = 0.5;
/** Najkrótszy czas między zmianami biegu (s). */
const SHIFT_COOLDOWN = 0.6;
/** Prędkość kątowa koła (rad/s), poniżej której hamulec przestaje być przełącznikiem i tłumi koło liniowo. */
const BRAKE_SMOOTH = 0.3;
/** Kierowca motocykla: częstotliwość (rad/s) i tłumienie regulatora równowagi, największy przechył (rad). */
const RIDER_FREQUENCY = 10;
const RIDER_DAMPING = 0.8;
const RIDER_MAX_LEAN = 0.75;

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
  }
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

  constructor(
    readonly mass: number,
    readonly cgHeight: number,
    size: { width: number; length: number; height: number },
    wheels: Wheel[],
  ) {
    const { width: w, length: l, height: h } = size;
    // Bryła prostopadłościenna: I = m·(a² + b²)/12 dla osi, które przecinają w środku.
    const Ix = (mass * (l * l + h * h)) / 12;
    const Iy = (mass * (w * w + l * l)) / 12;
    const Iz = Math.max(1, (mass * (w * w + h * h)) / 12);
    this.I = { x: Math.max(1, Ix), y: Math.max(1, Iy), z: Iz };
    this.wheels = wheels;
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
  /** Bieg (0 = pierwszy) i obroty silnika (obr/min). */
  gear = 0;
  rpm = 0;
  /** Naczepa tira: punkt osi i kierunek; null dla pojazdów bez naczepy. */
  trailer: TrailerView | null = null;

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
  private shiftCooldown = 0;
  private lastVelocity: V3 = ZERO;

  constructor(readonly spec: VehicleSpec) {
    this.body = new Chassis(spec.mass, spec.cgHeight, { width: spec.halfWidth * 2, length: spec.halfLength * 2, height: spec.height }, this.wheelsFor(spec));
    const t = spec.trailer;
    // Naczepa: sworzeń (kingpin) jest przed środkiem masy o 0,45 długości, oś grupy o resztę.
    this.trailerKingpin = t ? 0.45 * t.length : 0;
    this.trailerAxle = t ? t.length - this.trailerKingpin : 0;
    this.hitchZ = t ? t.hitch : 0;
    if (t) {
      const size = { width: spec.halfWidth * 2, length: t.length + 1, height: spec.height + 0.6 };
      this.tow = new Chassis(t.mass, t.cgHeight, size, this.trailerWheels(spec));
    } else {
      this.tow = null;
    }
  }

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

  /** Największy kąt skrętu kół przy prędkości v (m/s): przy dużej prędkości ograniczony przyspieszeniem bocznym. */
  steerLimit(v: number): number {
    const { maxSteer, maxLateralAccel, wheelbase } = this.spec;
    const av = Math.abs(v);
    return av > 0.1 ? Math.min(maxSteer, Math.atan((maxLateralAccel * wheelbase) / (av * av))) : maxSteer;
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
    const n = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(dt / SUBSTEP)));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.step(h, ground);
    this.refreshOutputs(dt);
    this.lastVelocity = this.body.vel;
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
    const maxRate = Math.min(0.35, (this.spec.maxLateralAccel * 0.6) / v);
    return Math.max(-maxRate, Math.min(maxRate, rate));
  }

  // --- Napęd i hamulce ---

  /** Silnik, skrzynia i hamulce: momenty na koła na ten krok. */
  private updatePowertrain(dt: number, input: DriveInput): void {
    const spec = this.spec;
    const eng = spec.engine;
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    const v = this.speed;
    const driven = this.body.wheels.filter((w) => w.def.driven);
    const wAvg = driven.length ? driven.reduce((s, w) => s + w.omega, 0) / driven.length : 0;
    // Hamowanie przy zatrzymaniu i S = cofanie (jak w starym modelu).
    const reversing = input.brake > 0 && input.throttle === 0 && v < 0.5;

    if (!reversing && this.shiftCooldown === 0) {
      const top = eng.gears.length - 1;
      if (this.rpm > eng.redlineRpm * 0.93 && this.gear < top && input.throttle > 0.05) {
        this.gear++;
        this.shiftCooldown = SHIFT_COOLDOWN;
      } else if (this.gear > 0 && this.rpm < eng.idleRpm * 1.9 && v > -0.5) {
        this.gear--;
        this.shiftCooldown = SHIFT_COOLDOWN;
      }
    }
    const ratio = reversing ? eng.reverse : (eng.gears[this.gear] ?? eng.gears[0]!);
    const dir = reversing ? -1 : 1;
    this.rpm = Math.max(eng.idleRpm, Math.min(eng.redlineRpm * 1.05, (Math.abs(wAvg) * ratio * 60) / (2 * Math.PI)));

    const throttle = reversing ? Math.min(1, input.brake * 0.6) : input.throttle;
    // Ogranicznik prędkości: powyżej limitu moment maleje do zera w ciągu 0,4 m/s.
    const limit = reversing ? spec.maxReverse : spec.maxSpeed;
    const over = Math.abs(v) - limit;
    const limiter = over > 0 ? Math.max(0, 1 - over / 0.4) : 1;
    const curve = Math.max(0.3, 1 - 0.6 * Math.pow((this.rpm - eng.peakRpm) / eng.peakRpm, 2));
    const torque = this.rpm < eng.redlineRpm ? eng.peakTorque * curve * throttle * limiter : 0;
    let wheelTorque = torque * ratio * eng.efficiency * dir;
    // Hamowanie silnikiem, gdy gaz puszczony i pojazd jedzie do przodu.
    if (!reversing && input.throttle === 0 && v > 0.5) {
      wheelTorque -= 0.03 * eng.peakTorque * (this.rpm / eng.redlineRpm) * ratio * eng.efficiency;
    }
    for (const w of this.body.wheels) w.driveTorque = w.def.driven && driven.length ? wheelTorque / driven.length : 0;
    for (const w of this.tow?.wheels ?? []) w.driveTorque = 0;

    // Hamulce: pedał rozdziela moment po kołach, ręczny blokuje tylne koła.
    const brake = reversing ? 0 : Math.max(input.brake, v < -0.5 ? input.throttle : 0);
    for (const w of this.body.wheels) {
      w.brakeTorque = brake * spec.brakeTorque * w.def.brakeShare;
      w.handTorque = input.handbrake && w.def.handbrake ? spec.handbrakeTorque : 0;
    }
    for (const w of this.tow?.wheels ?? []) {
      w.brakeTorque = brake * spec.brakeTorque * w.def.brakeShare;
    }
    this.gear = Math.max(0, Math.min(eng.gears.length - 1, this.gear));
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
    if (t && this.spec.trailer) this.stepHitch(a, t);
    if (this.spec.wheels === 2) this.riderBalance(a);

    // Opór powietrza działa na całe ciało; grawitację dodajemy przy całkowaniu.
    for (const b of t ? [a, t] : [a]) {
      const s = Math.sqrt(dot(b.vel, b.vel));
      b.force = add(b.force, scale(b.vel, -0.5 * AIR_DENSITY * this.spec.dragArea * s));
    }

    integrate(a, h);
    if (t) integrate(t, h);
    this.collideWalls(ground, h);
  }

  /** Zawieszenie i opony wszystkich kół ciała. */
  private stepWheels(b: Chassis, h: number, ground: Ground, tractor: boolean): void {
    const u = rotate(b.q, UP);
    const uy = Math.max(u.y, 0.2);
    const grip = this.spec.grip;
    let contact = false;
    for (const w of b.wheels) {
      const mount = rotate(b.q, { x: w.def.x, y: 0, z: w.def.z });
      const m = add(b.pos, mount);
      const g = ground.sample(m.x, m.z, m.y);
      // Długość zawieszenia: od mocowania do podłoża wzdłuż osi zawieszenia.
      const ell = (m.y - g.y) / uy;
      const vc = (w.ellPrev - ell) / h;
      w.ellPrev = ell;
      let load = 0;
      if (ell <= w.lMax) {
        const x = w.lFree - ell;
        let f = w.k * x + (vc > 0 ? w.cComp : w.cReb) * vc;
        if (x > w.compMax) f += w.kBump * (x - w.compMax);
        // Zawieszenie tylko pcha w górę; ciągnąć nie może, więc przy rozciągnięciu koło puszcza.
        load = Math.max(0, f);
      }
      w.load = load;
      w.surface = g.surface;
      if (load > 0) {
        contact = true;
        const susp = scale(u, load);
        b.force = add(b.force, susp);
        b.torque = add(b.torque, cross(mount, susp));
        this.tireStep(b, w, h, m, ell, grip);
      } else {
        // W powietrzu koło swobodnie się kręci: tylko napęd i hamulec zmieniają jego obroty.
        const bw = brakeStep(w.omega, w.brakeTorque + w.handTorque);
        w.omega += (w.driveTorque - bw.torque) / (w.inertia / h + bw.damping);
        w.kappa = 0;
        w.alpha = 0;
        w.usage = 0;
      }
    }
    if (tractor) this.airborne = !contact;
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
    const alpha = Math.atan2(vy, Math.max(Math.abs(vx), 0.5));
    const limit = surf.mu * grip * w.load;
    const fx0 = limit * magic(kappa, LONGITUDINAL);
    const fy0 = -limit * magic(alpha, LATERAL);
    // Nachylenie krzywej wzdłużnej w punkcie pracy: pozwala całkować obroty koła niejawnie (stabilnie).
    const dk = 1e-3;
    const K = Math.max(0, (limit * (magic(kappa + dk, LONGITUDINAL) - magic(kappa - dk, LONGITUDINAL))) / (2 * dk));

    // Moment hamulca przeciwny do obrotu; ABS zmniejsza go przy blokowaniu.
    // ABS obniża tylko hamulec roboczy; ręczny blokuje tylne koła, jak w prawdziwym aucie.
    let brake = w.brakeTorque;
    if (this.spec.abs && w.kappa < ABS_SLIP && brake > 0) brake *= ABS_FACTOR;
    const bw = brakeStep(w.omega, brake + w.handTorque);
    const dw = (w.driveTorque - bw.torque - R * fx0) / (w.inertia / h + bw.damping + (R * R * K) / D);
    w.omega += dw;
    const dK = (R / D) * dw;
    const fxRaw = fx0 + K * dK;
    const ell2 = frictionEllipse(fxRaw, fy0, limit);
    // Opór toczenia: opona kosztuje energię, a na miękkim gruncie i trawie znacznie więcej.
    // Przy małych prędkościach działa jak tarcie suche (saturuje po kilku cm/s), więc stojące auto się nie chwieje.
    const roll = -(surf.crr + surf.crrSpeed * Math.abs(vx)) * w.load * Math.max(-1, Math.min(1, vx / 0.05));
    const force = add(scale(ft, ell2.fx + roll), scale(rt, ell2.fy));
    b.force = add(b.force, force);
    b.torque = add(b.torque, cross(rC, force));

    w.kappa = kappa;
    w.alpha = alpha;
    w.usage = ell2.usage;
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
    b.torque = add(b.torque, rotate(b.q, { x: 0, y: 0, z: tau }));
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

  /** Bariery w pasie rozdziału i budynki: wypychają pojazd i zmieniają jego pęd w punkcie zderzenia. */
  private collideWalls(ground: Ground, h: number): void {
    const b = this.body;
    let hitAny = false;
    const hit = ground.road(b.pos.x, b.pos.z, this.y);
    const limitBarrier = BARRIER_HALF + this.spec.halfWidth;

    // Płyta mostu: bariery po obu krawędziach, z płyty nie da się zjechać.
    if (hit && hit.deck) {
      const edge = hit.halfWidth - this.spec.halfWidth - 0.4;
      if (Math.abs(hit.offset) > edge) {
        const push = Math.sign(hit.offset) * edge - hit.offset;
        this.collide(b, -hit.tz * Math.sign(push), hit.tx * Math.sign(push), Math.abs(push), h);
        hitAny = true;
      }
    }

    if (hit && hit.kind === 'highway') {
      if (hit.barrier && Math.abs(hit.offset) < limitBarrier) {
        const side = this.barrierSide || Math.sign(hit.offset) || 1;
        const depth = limitBarrier - Math.abs(hit.offset);
        this.collide(b, -hit.tz * side, hit.tx * side, depth, h);
        hitAny = true;
      } else {
        this.barrierSide = Math.sign(hit.offset);
      }
    } else {
      this.barrierSide = 0;
    }

    for (const f of ground.buildings?.(b.pos.x, b.pos.z, this.spec.halfLength + 1) ?? []) {
      // Przeszkoda na innym poziomie (np. wyspa ronda pod wiaduktem) nie blokuje.
      if (this.y > f.top + 0.3 || this.y < f.base - 4) continue;
      const r = this.spec.halfWidth + 0.4;
      const dx = b.pos.x - f.x;
      const dz = b.pos.z - f.z;
      if (f.ux === 0 && f.uz === 0) {
        const dist = Math.sqrt(dx * dx + dz * dz);
        const depth = f.w / 2 + r - dist;
        if (depth <= 0) continue;
        const nx = dist > 1e-6 ? dx / dist : 1;
        const nz = dist > 1e-6 ? dz / dist : 0;
        this.collide(b, nx, nz, depth, h);
        hitAny = true;
        continue;
      }
      const a = dx * f.ux + dz * f.uz;
      const c = dx * f.vx + dz * f.vz;
      const pa = f.w / 2 + r - Math.abs(a);
      const pc = f.d / 2 + r - Math.abs(c);
      if (pa <= 0 || pc <= 0) continue;
      if (pa < pc) {
        const s = Math.sign(a) || 1;
        this.collide(b, f.ux * s, f.uz * s, pa, h);
      } else {
        const s = Math.sign(c) || 1;
        this.collide(b, f.vx * s, f.vz * s, pc, h);
      }
      hitAny = true;
    }
    this.touching = hitAny;
  }

  /**
   * Zderzenie z pionową ścianą o normalnej (nx, nz) skierowanej od ściany do pojazdu:
   * wypychamy środek, a prędkość w punkcie zderzenia (narożnik najbliżej ściany) odwracamy
   * z współczynnikiem odbicia 0,1. Impuls w narożniku daje też moment obrotu.
   */
  private collide(b: Chassis, nx: number, nz: number, depth: number, h: number): void {
    if (!(depth > 0)) return;
    const n = normalize({ x: nx, y: 0, z: nz });
    b.pos = add(b.pos, scale(n, depth));
    // Punkt zderzenia: narożnik po stronie ściany (w układzie pojazdu).
    const nb = rotateInverse(b.q, n);
    const local = { x: -nb.x * this.spec.halfWidth, y: 0, z: -nb.z * this.spec.halfLength };
    const r = rotate(b.q, local);
    const wv = rotate(b.q, b.w);
    const vn = dot(add(b.vel, cross(wv, r)), n);
    if (vn >= 0) return;
    const rn = cross(r, n);
    const rnB = rotateInverse(b.q, rn);
    const invMass = 1 / b.mass + rnB.x * rnB.x / b.I.x + rnB.y * rnB.y / b.I.y + rnB.z * rnB.z / b.I.z;
    const j = (-(1 + 0.1) * vn) / invMass;
    b.vel = add(b.vel, scale(n, j / b.mass));
    const dwB = rotateInverse(b.q, scale(cross(r, n), j));
    b.w = { x: b.w.x + dwB.x / b.I.x, y: b.w.y + dwB.y / b.I.y, z: b.w.z + dwB.z / b.I.z };
    void h;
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
    for (const w of this.body.wheels) {
      if (w.load <= 0) continue;
      const longitudinal = Math.min(1, Math.max(0, (Math.abs(w.kappa) - 0.15) / 0.2));
      const lateral = Math.min(1, Math.max(0, (Math.abs(w.alpha) - 0.1) / 0.15));
      skid = Math.max(skid, longitudinal, lateral);
      if (w.load > surfaceWeight) {
        surfaceWeight = w.load;
        this.surface = w.surface;
      }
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

