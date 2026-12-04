import type { EngineSpec } from './specs';

/**
 * Napęd: silnik spalinowy z krzywą momentu, sprzęgło, skrzynia biegów.
 *
 * Silnik to wirująca bryła (bezwładność `inertia`) z momentem z tabeli
 * obrotów (pełny gaz) i oporem własnym (tarcie, pompowanie), który przy
 * zamkniętej przepustnicy daje hamowanie silnikiem. Poniżej biegu jałowego
 * trzyma obroty regulator, a na ograniczniku odcinane jest paliwo.
 *
 * Sprzęgło ma ograniczoną nośność momentu. Gdy jest zamknięte i nie
 * poślizguje się, silnik jest sztywno związany z kołami napędowymi: jego
 * bezwładność dodaje się do bezwładności kół (przez kwadrat przełożenia), więc
 * w niskim biegu auto przyspiesza wolniej niż w wysokim. Przy ruszaniu
 * i zmianie biegu sprzęgło się ślizga i silnik kręci się niezależnie, dzięki
 * czemu obroty rosną przy ruszaniu i spadają po zmianie biegu, a silnik nie gaśnie.
 * Podczas ruszania nośnością steruje regulator, który trzyma obroty silnika
 * zależnie od gazu (jak kierowca puszczający sprzęgło), więc nie ma szarpnięcia.
 *
 * Skrzynia jest automatyczna (próg zmiany biegu zależy od gazu, jest kick-down)
 * albo ręczna (`shift`). Zmiana biegu trwa ułamek sekundy z przerwą w napędzie.
 */

/** rad/s przypadające na 1 obr/min. */
export const RPM = Math.PI / 30;

/** Czas zmiany biegu (s). */
const SHIFT_TIME = 0.32;
/** Nośność sprzęgła jako wielokrotność momentu szczytowego silnika. */
const CLUTCH_CAPACITY = 1.7;
/** Zakres (rad/s), w którym sprzęgło przechodzi z poślizgu w zamknięcie; poniżej działa jak tłumik. */
const SLIP_BAND = 6;
/** Czas (s), w jakim regulator ruszania sprowadza obroty silnika do zadanych. */
const LAUNCH_RESPONSE = 0.1;
/** O ile pełny hamulec osłabia hamowanie silnikiem (ułamek). */
const ENGINE_BRAKE_FADE = 0.8;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Moment przy pełnym gazie z tabeli (interpolacja liniowa), w N·m. */
export function fullThrottleTorque(e: EngineSpec, rpm: number): number {
  const c = e.curve;
  if (rpm <= c[0]![0]) return c[0]![1] * e.peakTorque;
  for (let i = 1; i < c.length; i++) {
    const [r1, f1] = c[i]!;
    if (rpm <= r1) {
      const [r0, f0] = c[i - 1]!;
      return (f0 + ((f1 - f0) * (rpm - r0)) / (r1 - r0)) * e.peakTorque;
    }
  }
  return c[c.length - 1]![1] * e.peakTorque;
}

/** Opór własny silnika (tarcie i pompowanie): hamowanie silnikiem przy zamkniętej przepustnicy (N·m). */
export function frictionTorque(e: EngineSpec, rpm: number): number {
  return e.peakTorque * (0.055 + 0.1 * (rpm / e.redlineRpm));
}

/**
 * Moment netto silnika (N·m) przy obrotach rpm i położeniu przepustnicy 0…1.
 * Na ograniczniku paliwo jest odcinane, więc zostaje sam opór. drag (0…1) skaluje hamowanie silnikiem.
 * boost (0…1): doładowanie turbo; bez pełnego doładowania silnik ma tylko część momentu.
 */
export function engineTorque(e: EngineSpec, rpm: number, throttle: number, drag = 1, boost = 1): number {
  const fuel = clamp((e.redlineRpm + 40 - rpm) / 120, 0, 1);
  const open = throttle * fuel;
  const charge = e.turbo ? 1 - e.turbo.share * (1 - clamp(boost, 0, 1)) : 1;
  return fullThrottleTorque(e, rpm) * charge * open - frictionTorque(e, rpm) * (1 - open) * drag;
}

/**
 * Obroty, które przy pełnym gazie trzyma sprzęgło przy ruszaniu: w zakresie mocnego momentu,
 * a w silniku turbo powyżej progu doładowania (inaczej auto rusza „na pustej” turbinie).
 */
export function launchRpm(e: EngineSpec): number {
  return Math.max(e.peakRpm * 0.7, e.idleRpm * 2.2, e.turbo ? e.turbo.spoolRpm * 1.1 : 0);
}

/** Doładowanie, do którego dąży turbo przy obrotach rpm i gazie throttle (0…1). */
export function boostTarget(e: EngineSpec, rpm: number, throttle: number): number {
  if (!e.turbo) return 0;
  return clamp(throttle, 0, 1) * clamp((rpm - e.idleRpm) / (e.turbo.spoolRpm - e.idleRpm), 0, 1);
}

export interface PowertrainInput {
  /** Przepustnica 0…1 po uwzględnieniu ogranicznika prędkości. */
  throttle: number;
  /** Średnia prędkość kątowa kół napędowych (rad/s), dodatnia przy toczeniu się do przodu. */
  wheelOmega: number;
  /** Jazda do tyłu (bieg wsteczny). */
  reverse: boolean;
  /**
   * Prędkość kątowa koła, które toczyłoby się bez poślizgu z prędkością pojazdu (rad/s): prędkość / promień.
   * Skrzynia decyduje o biegu po prędkości pojazdu, a nie po kołach, które mogą buksować.
   */
  groundOmega: number;
  /** Pedał hamulca 0…1: przy hamowaniu hamowanie silnikiem słabnie, żeby nie przeciążać odciążonej osi napędowej. */
  brake?: number;
  /** Największy dozwolony moment napędowy na kołach napędowych razem (N·m); kontrola trakcji i ogranicznik wheelie. Brak = bez limitu. */
  maxWheelTorque?: number;
}

export interface PowertrainOutput {
  /** Moment na kołach napędowych razem (N·m), ze znakiem względem kierunku jazdy auta. */
  wheelTorque: number;
  /** Bezwładność silnika sprowadzona do kół napędowych (kg·m², razem), gdy sprzęgło jest zamknięte. */
  reflectedInertia: number;
}

export class Powertrain {
  /** Bieg (0 = pierwszy) i obroty silnika (obr/min). */
  gear = 0;
  rpm: number;
  /** Prędkość kątowa silnika (rad/s). */
  omega: number;
  /** Silnik sztywno związany z kołami (sprzęgło zamknięte, bez poślizgu). */
  locked = false;
  /** Skrzynia ręczna: biegi zmienia kierowca. */
  manual = false;
  /** Przepustnica po regulatorze biegu jałowego (do dźwięku i wskaźników). */
  throttle = 0;
  /** Silnik pracuje na ograniczniku obrotów (odcięte paliwo). */
  limiter = false;
  /** Doładowanie turbo 0…1 (0 bez turbo); narasta z opóźnieniem (turbo lag). */
  boost = 0;
  /** Zostało czasu zmiany biegu (s); 0 = bieg wrzucony. */
  private shiftLeft = 0;
  private shiftTarget = 0;

  constructor(private readonly engine: EngineSpec) {
    this.omega = engine.idleRpm * RPM;
    this.rpm = engine.idleRpm;
  }

  reset(): void {
    this.gear = 0;
    this.locked = false;
    this.shiftLeft = 0;
    this.omega = this.engine.idleRpm * RPM;
    this.rpm = this.engine.idleRpm;
    this.throttle = 0;
    this.limiter = false;
    this.boost = 0;
  }

  /** Trwa zmiana biegu. */
  get shifting(): boolean {
    return this.shiftLeft > 0;
  }

  /** Ręczna zmiana biegu o delta (±1); włącza skrzynię ręczną. Zwraca true, gdy zmiana się zaczęła. */
  shift(delta: number): boolean {
    this.manual = true;
    const target = clamp(this.gear + delta, 0, this.engine.gears.length - 1);
    if (this.shifting || target === this.gear) return false;
    this.startShift(target);
    return true;
  }

  /** Przełącza skrzynię automatyczną i ręczną. */
  toggleManual(): void {
    this.manual = !this.manual;
  }

  private startShift(target: number): void {
    this.shiftTarget = target;
    this.shiftLeft = SHIFT_TIME;
    this.locked = false;
  }

  /** Jeden krok (dt w s, zwykle czas klatki). */
  update(dt: number, input: PowertrainInput): PowertrainOutput {
    const e = this.engine;
    const top = e.gears.length - 1;
    const dir = input.reverse ? -1 : 1;

    // Zmiana biegu: bieg wskakuje w środku, sprzęgło otwiera się i zamyka wokół niego.
    if (this.shiftLeft > 0) {
      const before = this.shiftLeft;
      this.shiftLeft = Math.max(0, this.shiftLeft - dt);
      if (before > SHIFT_TIME / 2 && this.shiftLeft <= SHIFT_TIME / 2) this.gear = this.shiftTarget;
    }
    const p = this.shiftLeft / SHIFT_TIME;
    const shiftClutch = this.shiftLeft > 0 ? clamp((Math.abs(2 * p - 1) - 0.25) / 0.55, 0, 1) : 1;

    const ratio = input.reverse ? e.reverse : (e.gears[this.gear] ?? e.gears[0]!);
    const omegaIn = ratio * dir * input.wheelOmega;
    const rpmIn = omegaIn / RPM;

    if (!this.manual && !input.reverse && this.shiftLeft === 0) this.autoShift((ratio * input.groundOmega) / RPM, input.throttle, top);

    // Regulator biegu jałowego: zapobiega gaśnięciu silnika.
    const idle = e.idleRpm;
    const governor = this.rpm < idle * 1.12 ? clamp(0.1 + ((idle - this.rpm) / idle) * 5, 0, 0.7) : 0;
    const lift = this.shiftLeft > 0 ? 0.15 : 1;
    this.throttle = Math.max(input.throttle * lift, governor);
    // Kontrola trakcji i ogranicznik wheelie tną moment przy źródle (jak odcięcie zapłonu), więc silnik nie wyrywa się na obroty.
    const tmax = input.maxWheelTorque === undefined ? Infinity : Math.max(0, input.maxWheelTorque) / (ratio * e.efficiency);
    const drag = 1 - ENGINE_BRAKE_FADE * clamp(input.brake ?? 0, 0, 1);
    if (e.turbo) {
      const target = boostTarget(e, this.rpm, this.throttle);
      const tau = target > this.boost ? e.turbo.lag : e.turbo.lag * 0.3;
      this.boost += (target - this.boost) * Math.min(1, dt / tau);
    }
    const torque = Math.min(engineTorque(e, this.rpm, this.throttle, drag, this.boost), tmax);
    this.limiter = this.rpm > e.redlineRpm;

    // Nośność sprzęgła. Przy ruszaniu (silnik szybszy od kół, wolne koła) regulator trzyma obroty
    // zależnie od gazu: nośność = moment silnika plus korekta obrotów, więc silnik nie ginie w chwili zamknięcia.
    const full = CLUTCH_CAPACITY * e.peakTorque * shiftClutch;
    let capacity = full;
    const launch = launchRpm(e);
    if (shiftClutch >= 1 && this.omega > omegaIn + 8 && rpmIn < launch * 1.3) {
      const want = idle + (launch - idle) * Math.pow(clamp(input.throttle, 0, 1), 1.2);
      // Moment kierowcy (bez regulatora biegu jałowego): przy puszczonym gazie sprzęgło nic nie przenosi, więc auto nie pełza.
      const driver = engineTorque(e, this.rpm, input.throttle * lift, 1, this.boost);
      capacity = clamp(driver + (e.inertia / LAUNCH_RESPONSE) * (this.omega - want * RPM), 0, full);
    }
    // Zamknąć sprzęgło można, gdy koła kręcą silnikiem nie wolniej niż na biegu jałowym.
    const canLock = shiftClutch >= 1 && omegaIn >= idle * 0.9 * RPM;

    capacity = Math.min(capacity, tmax);

    let transmitted: number;
    if (this.locked && canLock && Math.abs(torque) <= full) {
      // Sztywne połączenie: silnik kręci się razem z kołami, a jego moment idzie na koła w całości.
      this.omega = omegaIn;
      transmitted = torque;
    } else {
      // Poślizg sprzęgła: moment przenoszony ograniczony nośnością, silnik kręci się osobno.
      this.locked = false;
      const c = capacity / SLIP_BAND;
      // Niejawny krok: stabilny także przy małej bezwładności silnika.
      let next = (this.omega + (dt / e.inertia) * (torque + c * omegaIn)) / (1 + (dt * c) / e.inertia);
      transmitted = c * (next - omegaIn);
      if (Math.abs(transmitted) > capacity) {
        transmitted = Math.sign(transmitted) * capacity;
        next = this.omega + (dt / e.inertia) * (torque - transmitted);
      }
      next = clamp(next, idle * 0.85 * RPM, e.redlineRpm * 1.12 * RPM);
      // Obroty zrównały się z kołami i sprzęgło wytrzyma moment: zamykamy.
      if (canLock && Math.abs(next - omegaIn) < 3 && Math.abs(torque) <= full) this.locked = true;
      this.omega = next;
    }
    this.rpm = this.omega / RPM;

    return {
      wheelTorque: transmitted * ratio * dir * e.efficiency,
      reflectedInertia: this.locked ? e.inertia * ratio * ratio : 0,
    };
  }

  /**
   * Automat: próg zmiany biegu zależy od gazu (łagodnie: wcześnie, na pełnym gazie: przy wysokich obrotach),
   * z kick-downem przy gwałtownym gazie i histerezą, żeby skrzynia nie „polowała”.
   */
  private autoShift(rpmIn: number, throttle: number, top: number): void {
    const e = this.engine;
    const g = e.gears;
    const load = Math.pow(clamp(throttle, 0, 1), 0.7);
    const up = e.redlineRpm * (0.28 + 0.64 * load);
    const down = e.redlineRpm * (0.16 + 0.22 * load);
    const rpm = Math.max(0, rpmIn);
    if (this.gear < top && throttle > 0.02) {
      const next = (rpm * g[this.gear + 1]!) / g[this.gear]!;
      // Wyższy bieg jest zawsze lepszy niż odbijanie od ogranicznika.
      if ((rpm > up && next > e.idleRpm * 1.5) || rpm > e.redlineRpm * 0.985) {
        this.startShift(this.gear + 1);
        return;
      }
    }
    if (this.gear > 0) {
      const lower = (rpm * g[this.gear - 1]!) / g[this.gear]!;
      // Nie schodzimy niżej, jeśli niższy bieg od razu wymusiłby zmianę w górę.
      if (rpm < down && lower < up * 0.97) {
        this.startShift(this.gear - 1);
        return;
      }
      // Kick-down: gwałtowny gaz i obroty poniżej szczytu momentu, a niższy bieg jeszcze nie przekręci silnika.
      if (throttle > 0.85 && rpm < e.peakRpm * 0.7 && lower < e.redlineRpm * 0.9) this.startShift(this.gear - 1);
    }
  }
}
