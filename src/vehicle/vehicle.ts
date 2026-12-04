import type { RoadHit } from '../world/roadField';
import { BARRIER_HALF, LANE_OFFSETS } from '../world/roadProfile';
import type { Ground } from './ground';
import { surfaceFor, type SurfaceKind, type VehicleSpec } from './specs';

/** Sterowanie w jednej klatce. steer: −1 lewo … +1 prawo. */
export interface DriveInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  /** Analogowa kierownica (gamepad): skręt bez wygładzania. */
  analogSteer?: boolean;
  /** Steruje autopilot (cruise): asystent pasa się nie wtrąca. */
  autopilot?: boolean;
}

export const NO_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

const GRAVITY = 9.81;
/** Najdłuższy krok fizyki; dłuższa klatka dzieli się na kilka kroków. */
const MAX_SUBSTEP = 1 / 90;
/** Po tylu sekundach bez skręcania włącza się asystent pasa… */
const ASSIST_DELAY = 0.6;
/** …i w tym czasie dochodzi do pełnej siły. */
const ASSIST_FADE_IN = 0.8;
/** Asystent działa od tej prędkości (m/s). */
const ASSIST_MIN_SPEED = 8;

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
 * Model jazdy: prędkość wzdłuż osi pojazdu i prędkość boczna (poślizg),
 * skręt jak w modelu rowerowym z limitem przyspieszenia bocznego,
 * opory zależne od nawierzchni i grawitacja na zboczach. Opony utrzymują
 * pojazd na torze do μ·g przyspieszenia bocznego (μ zależy od opon
 * i nawierzchni); ponad to i po zaciągnięciu ręcznego pojazd sunie bokiem.
 * Wysokość i nachylenie nadwozia biorą się z czterech kół.
 *
 * Stan jest we współrzędnych świata (double), niezależnie od floating origin.
 */
export class Vehicle {
  x = 0;
  z = 0;
  y = 0;
  yaw = 0;
  /** Prędkość wzdłuż osi pojazdu, ujemna przy cofaniu (m/s). */
  speed = 0;
  /** Położenie kierownicy: −1 lewo … +1 prawo. */
  steer = 0;
  /** Kąt skrętu przednich kół (rad, dodatni w lewo). */
  wheelAngle = 0;
  pitch = 0;
  roll = 0;
  surface: SurfaceKind = 'asphalt';
  distance = 0;
  /** Przyspieszenia do efektów wizualnych (przechył nadwozia). */
  longAccel = 0;
  latAccel = 0;
  /** Prędkość boczna (poślizg) w prawo od kierunku nadwozia (m/s). */
  side = 0;
  /** Pisk opon 0–1: poślizg boczny, ręczny w ruchu albo buksowanie przy ruszaniu (dym, dźwięk). */
  skid = 0;

  laneAssist = true;
  /** Czy asystent pasa właśnie prowadzi pojazd. */
  assistActive = false;
  /** Pas, do którego ciągnie asystent (m od osi, w prawo od kierunku jazdy). */
  assistLane: number | null = null;
  /** Czy pojazd ociera się o barierę. */
  touching = false;
  /** Przechył motocykla w zakręcie (rad, dodatni = w prawo jak roll). */
  lean = 0;
  /** Naczepa tira: pozycja osi, kurs i wysokości (null dla pojazdów bez naczepy). */
  trailer: { x: number; z: number; y: number; yaw: number; pitch: number; roll: number } | null = null;

  private sinceSteer = 10;
  private barrierSide = 0;

  constructor(readonly spec: VehicleSpec) {}

  /** Stawia pojazd w miejscu (x, z) z kierunkiem yaw, w bezruchu. */
  place(x: number, z: number, yaw: number, ground: Ground): void {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.speed = 0;
    this.steer = 0;
    this.wheelAngle = 0;
    this.longAccel = 0;
    this.latAccel = 0;
    this.side = 0;
    this.skid = 0;
    this.sinceSteer = 10;
    this.barrierSide = 0;
    this.touching = false;
    this.assistLane = null;
    this.lean = 0;
    // Bez znanej wysokości: pierwsze osadzenie bierze najbliższą jezdnię w planie.
    this.y = NaN;
    this.settle(ground);
    if (this.spec.trailer) {
      const { hitch, length } = this.spec.trailer;
      const f = forwardOf(yaw);
      this.trailer = { x: x - f.x * (hitch + length), z: z - f.z * (hitch + length), y: this.y, yaw, pitch: 0, roll: 0 };
      this.settleTrailer(ground);
    }
  }

  forward(): { x: number; z: number } {
    return forwardOf(this.yaw);
  }

  /** Największy kąt skrętu kół przy prędkości v (m/s): przy dużej prędkości ograniczony przyspieszeniem bocznym. */
  steerLimit(v: number): number {
    const { maxSteer, maxLateralAccel, wheelbase } = this.spec;
    const av = Math.abs(v);
    return av > 0.1 ? Math.min(maxSteer, Math.atan((maxLateralAccel * wheelbase) / (av * av))) : maxSteer;
  }

  update(dt: number, input: DriveInput, ground: Ground): void {
    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
    for (let i = 0; i < steps; i++) this.step(dt / steps, input, ground);
  }

  step(dt: number, input: DriveInput, ground: Ground): void {
    const spec = this.spec;

    // --- Kierownica ---
    if (Math.abs(input.steer) > 0.05) this.sinceSteer = 0;
    else this.sinceSteer += dt;
    if (input.analogSteer) {
      this.steer = input.steer;
    } else {
      const outward = Math.abs(input.steer) > Math.abs(this.steer) && input.steer * this.steer >= 0;
      this.steer = approach(this.steer, input.steer, (outward ? spec.steerRate : spec.steerReturn) * dt);
    }

    // --- Ruch wzdłuż osi ---
    const surf = surfaceFor(spec, this.surface);
    const v = this.speed;
    const vmax = spec.maxSpeed * surf.speedFactor;
    const rolling = spec.rolling * surf.rolling;
    // Siła silnika maleje z prędkością tak, że przy vmax równoważy opory.
    const resistAtMax = rolling + spec.drag * vmax * vmax;
    const engine = (s: number) => {
      if (s >= vmax) return 0;
      const u = Math.max(0, s) / vmax;
      return spec.accel * (1 - u * u) + resistAtMax * u * u;
    };

    // drive: przyspieszenia, które mogą zmienić kierunek ruchu;
    // fric: hamujące, które co najwyżej zatrzymują pojazd.
    let drive = -GRAVITY * Math.sin(this.pitch);
    let fric = rolling + spec.drag * v * v;
    if (input.throttle > 0) {
      if (v > -0.5) drive += input.throttle * engine(v);
      else fric += input.throttle * spec.brake;
    }
    if (input.brake > 0) {
      if (v > 0.5) fric += input.brake * spec.brake;
      else if (input.throttle === 0 && v > -spec.maxReverse * surf.speedFactor) drive -= input.brake * spec.reverseAccel;
    }
    if (input.handbrake) fric += spec.handbrake;
    // Po zjechaniu z asfaltu nadmiar prędkości wytracamy łagodnie, a nie skokowo.
    if (Math.abs(v) > vmax) fric += (Math.abs(v) - vmax) * 0.8;

    let nv = v + drive * dt;
    nv = Math.abs(nv) <= fric * dt ? 0 : nv - Math.sign(nv) * fric * dt;
    // Bez gazu i hamulca pojazd przy małej prędkości stoi, także na zboczu.
    if (input.throttle === 0 && input.brake === 0 && Math.abs(nv) < 0.3 && Math.abs(this.pitch) < 0.35) nv = 0;

    // --- Skręt ---
    const av = Math.abs(nv);
    // Ręczny w ruchu blokuje tylne koła: tył traci przyczepność i ucieka (drift).
    const handbrakeSlide = input.handbrake && av > 4 && spec.wheels === 4;
    const limit = handbrakeSlide ? Math.min(spec.maxSteer, this.steerLimit(av) * 1.8) : this.steerLimit(av);
    this.wheelAngle = -this.steer * limit;
    let yawRate = (nv * Math.tan(this.wheelAngle)) / spec.wheelbase;
    if (handbrakeSlide) yawRate *= 1.4;

    this.assistActive = false;
    if (this.laneAssist && !input.autopilot && this.sinceSteer > ASSIST_DELAY && nv > ASSIST_MIN_SPEED && this.surface === 'asphalt') {
      const assist = this.pursuit(ground, nv);
      if (assist !== null) {
        yawRate += assist * Math.min(1, (this.sinceSteer - ASSIST_DELAY) / ASSIST_FADE_IN);
        this.assistActive = true;
      }
    } else if (this.sinceSteer <= ASSIST_DELAY) {
      this.assistLane = null;
    }

    // Prędkość w świecie przed obrotem nadwozia: wzdłuż i w poprzek starego kierunku.
    const f0 = forwardOf(this.yaw);
    const wx = f0.x * nv - f0.z * this.side;
    const wz = f0.z * nv + f0.x * this.side;
    this.yaw = wrapAngle(this.yaw + yawRate * dt);
    const f = forwardOf(this.yaw);
    // Rozkład tej samej prędkości na nowy kierunek: przód i bok (prawo to (−f.z, f.x)).
    let vf = wx * f.x + wz * f.z;
    let vl = -wx * f.z + wz * f.x;
    // Opony kasują prędkość boczną najwyżej z przyspieszeniem μ·g; nadmiar to poślizg.
    const grip = spec.grip * surf.grip * GRAVITY * (handbrakeSlide ? 0.3 : 1);
    const cut = grip * dt;
    vl = Math.abs(vl) <= cut ? 0 : vl - Math.sign(vl) * cut;
    // Sunięcie bokiem wytraca też prędkość jazdy (opony trą o nawierzchnię).
    if (vl !== 0) vf = approach(vf, 0, Math.min(Math.abs(vl), 6) * 0.35 * dt);
    this.x += (f.x * vf - f.z * vl) * dt;
    this.z += (f.z * vf + f.x * vl) * dt;
    this.distance += Math.sqrt(vf * vf + vl * vl) * dt;

    this.longAccel = (vf - v) / dt;
    this.latAccel = vf * yawRate;
    this.speed = vf;
    this.side = vl;
    // Pisk opon: poślizg boczny, ręczny w ruchu, buksowanie przy ostrym ruszaniu z miejsca.
    const sliding = Math.min(1, Math.max(0, Math.abs(vl) - 0.5) / 4);
    const locked = handbrakeSlide ? Math.min(1, av / 15) * 0.8 : 0;
    const spin = input.throttle > 0.9 && vf >= 0 && vf < 7 && spec.wheels === 4 && !spec.trailer ? (1 - vf / 7) * 0.6 : 0;
    this.skid = Math.max(sliding, locked, spin);

    this.collideBarrier(ground, dt);
    this.collideBuildings(ground);
    this.settle(ground);
    if (this.spec.wheels === 2) {
      // Motocykl składa się w zakręt tak, żeby siła wypadkowa szła przez koła.
      // Skręt w lewo (latAccel > 0) to przechył w lewo, czyli dodatni roll (prawa strona w górę).
      const target = Math.max(-0.75, Math.min(0.75, Math.atan(this.latAccel / GRAVITY)));
      this.lean += (target - this.lean) * Math.min(1, dt * 6);
    }
    if (this.trailer) this.stepTrailer(ground);
  }

  /**
   * Naczepa: sworzeń jedzie za ciągnikiem, a oś naczepy ciągnie się za nim
   * (kinematyka przyczepy: kurs naczepy dąży do kierunku sworznia).
   */
  private stepTrailer(ground: Ground): void {
    const t = this.trailer!;
    const { hitch, length } = this.spec.trailer!;
    const f = forwardOf(this.yaw);
    const hx = this.x - f.x * hitch;
    const hz = this.z - f.z * hitch;
    // Nowy kurs naczepy: od osi (przesuniętej o ruch sworznia) do sworznia.
    const dx = hx - t.x;
    const dz = hz - t.z;
    const d = Math.sqrt(dx * dx + dz * dz) || 1;
    t.yaw = yawOf(dx, dz);
    t.x = hx - (dx / d) * length;
    t.z = hz - (dz / d) * length;
    this.settleTrailer(ground);
  }

  private settleTrailer(ground: Ground): void {
    const t = this.trailer!;
    const { hitch, length } = this.spec.trailer!;
    const f = forwardOf(this.yaw);
    const tf = forwardOf(t.yaw);
    const rx = -tf.z;
    const rz = tf.x;
    const half = this.spec.track / 2;
    const hy = ground.sample(this.x - f.x * hitch, this.z - f.z * hitch, this.y).y;
    const l = ground.sample(t.x - rx * half, t.z - rz * half, t.y).y;
    const r = ground.sample(t.x + rx * half, t.z + rz * half, t.y).y;
    const ay = (l + r) / 2;
    t.y = ay;
    t.pitch = Math.atan2(hy - ay, length);
    t.roll = Math.atan2(r - l, this.spec.track);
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

  /** Bariera w pasie rozdziału autostrady: nie da się jej przejechać, można się o nią otrzeć. */
  private collideBarrier(ground: Ground, dt: number): void {
    const hit = ground.road(this.x, this.z, this.y);
    // Na moście bariery stoją po obu krawędziach jezdni: z płyty nie da się zjechać.
    if (hit && hit.deck) {
      const edge = hit.halfWidth - this.spec.halfWidth - 0.4;
      if (Math.abs(hit.offset) > edge) {
        const push = Math.sign(hit.offset) * edge - hit.offset;
        this.x -= hit.tz * push;
        this.z += hit.tx * push;
        const f = forwardOf(this.yaw);
        const s = Math.sign(hit.tx * f.x + hit.tz * f.z) || 1;
        const diff = wrapAngle(yawOf(hit.tx * s, hit.tz * s) - this.yaw);
        this.yaw = wrapAngle(this.yaw + diff * Math.min(1, dt * 10));
        this.speed *= 1 - dt * 0.6;
        this.side *= 0.6;
      }
    }
    const limit = BARRIER_HALF + this.spec.halfWidth;
    if (!hit || hit.kind !== 'highway') {
      this.touching = false;
      return;
    }
    if (!hit.barrier || Math.abs(hit.offset) >= limit) {
      this.barrierSide = Math.sign(hit.offset);
      this.touching = false;
      return;
    }
    const side = this.barrierSide || Math.sign(hit.offset) || 1;
    const push = side * limit - hit.offset;
    this.x -= hit.tz * push;
    this.z += hit.tx * push;

    const f = forwardOf(this.yaw);
    const s = Math.sign(hit.tx * f.x + hit.tz * f.z) || 1;
    const diff = wrapAngle(yawOf(hit.tx * s, hit.tz * s) - this.yaw);
    if (!this.touching) this.speed *= Math.max(0.4, Math.cos(diff));
    this.yaw = wrapAngle(this.yaw + diff * Math.min(1, dt * 10));
    this.speed *= 1 - dt * 0.4;
    this.side *= 0.6;
    this.touching = true;
  }

  /**
   * Budynki: auto (jako okrąg) zatrzymuje się na ścianie. Wypychamy je wzdłuż
   * osi prostokąta budynku o najmniejszym wnikaniu i tracimy prędkość zależnie od kąta.
   */
  private collideBuildings(ground: Ground): void {
    if (!ground.buildings) return;
    const r = this.spec.halfWidth + 0.4;
    for (const b of ground.buildings(this.x, this.z, this.spec.halfLength + 1)) {
      // Przeszkoda na innym poziomie (np. wyspa ronda pod wiaduktem) nie blokuje.
      if (this.y > b.top + 0.3 || this.y < b.base - 4) continue;
      // Pozycja auta w układzie budynku: a wzdłuż (ux, uz), c wzdłuż (vx, vz).
      const dx = this.x - b.x;
      const dz = this.z - b.z;
      if (b.ux === 0 && b.uz === 0) {
        // Okrąg: wypychamy promieniowo.
        const dist = Math.sqrt(dx * dx + dz * dz);
        const depth = b.w / 2 + r - dist;
        if (depth <= 0) continue;
        const nx = dist > 1e-6 ? dx / dist : 1;
        const nz = dist > 1e-6 ? dz / dist : 0;
        this.push(nx, nz, depth);
        continue;
      }
      const a = dx * b.ux + dz * b.uz;
      const c = dx * b.vx + dz * b.vz;
      const pa = b.w / 2 + r - Math.abs(a);
      const pc = b.d / 2 + r - Math.abs(c);
      if (pa <= 0 || pc <= 0) continue;
      let nx: number;
      let nz: number;
      let depth: number;
      if (pa < pc) {
        const s = Math.sign(a) || 1;
        nx = b.ux * s;
        nz = b.uz * s;
        depth = pa;
      } else {
        const s = Math.sign(c) || 1;
        nx = b.vx * s;
        nz = b.vz * s;
        depth = pc;
      }
      this.push(nx, nz, depth);
    }
  }

  /** Wypchnięcie z przeszkody wzdłuż normalnej (nx, nz) i utrata prędkości zależnie od kąta uderzenia. */
  private push(nx: number, nz: number, depth: number): void {
    this.x += nx * depth;
    this.z += nz * depth;
    this.side *= 0.5;
    const f = forwardOf(this.yaw);
    const into = -(f.x * nx + f.z * nz) * Math.sign(this.speed);
    if (into > 0) this.speed *= Math.max(0, 1 - into * 1.2);
    this.touching = true;
  }

  /** Wysokość, pochylenie i przechył z czterech kół; nawierzchnia ze środka. */
  private settle(ground: Ground): void {
    const { wheelbase, track } = this.spec;
    const f = forwardOf(this.yaw);
    // Prawo względem kierunku jazdy: (−f.z, f.x).
    const hx = (f.x * wheelbase) / 2;
    const hz = (f.z * wheelbase) / 2;
    const rx = (-f.z * track) / 2;
    const rz = (f.x * track) / 2;
    // Wysokość z poprzedniego kroku wybiera poziom (most nad nami albo droga pod mostem się nie liczy).
    const y0 = this.y;
    const fl = ground.sample(this.x + hx - rx, this.z + hz - rz, y0).y;
    const fr = ground.sample(this.x + hx + rx, this.z + hz + rz, y0).y;
    const rl = ground.sample(this.x - hx - rx, this.z - hz - rz, y0).y;
    const rr = ground.sample(this.x - hx + rx, this.z - hz + rz, y0).y;
    this.y = (fl + fr + rl + rr) / 4;
    this.pitch = Math.atan2((fl + fr - rl - rr) / 2, wheelbase);
    // Motocykl nie przechyla się z terenem (dwa koła w jednej linii); przechył to lean.
    this.roll = this.spec.wheels === 2 ? 0 : Math.atan2((fr + rr - fl - rl) / 2, track);
    this.surface = ground.sample(this.x, this.z, this.y).surface;
  }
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
