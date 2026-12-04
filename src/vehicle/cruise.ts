import { LANE_OFFSETS } from '../world/roadProfile';
import type { RoadEdge } from '../world/roads';
import type { World } from '../world/world';
import type { RouteTracker } from './route';
import { forwardOf, wrapAngle, yawOf, type DriveInput, type Vehicle } from './vehicle';

/** Ograniczenia prędkości (m/s): autostrada, krajowa, teren zabudowany. */
export const SPEED_LIMITS = { highway: 140 / 3.6, national: 90 / 3.6, regional: 90 / 3.6, ramp: 70 / 3.6, local: 50 / 3.6, builtUp: 50 / 3.6 };
/** Komfortowe przyspieszenie boczne i opóźnienie w trybie cruise (m/s²). */
const COMFORT_LATERAL = 2.6;
const COMFORT_BRAKE = 1.8;
/**
 * Hamulec proporcjonalnie do nadwyżki prędkości: 0,1 na każdy 1 m/s, czyli ok. 0,8 m/s² opóźnienia
 * na każdy 1 m/s błędu (pełny hamulec to ok. 1 g). Poprzednie 0,25 dawało 1,0 już przy kilku m/s
 * różnicy, a motocykl przy skręcie i pełnym hamulcu tracił przyczepność.
 */
const BRAKE_GAIN = 0.1;

/** Prawy (zewnętrzny) pas: spokojna jazda. Wąska droga gruntowa ma jeden ślad pośrodku. */
export function cruiseLane(e: RoadEdge): number {
  if (e.surface === 'dirt') return 0;
  const lanes = LANE_OFFSETS[e.kind];
  return lanes[lanes.length - 1]!;
}

/**
 * Tryb cruise: auto samo jedzie prawym pasem wybraną trasą, trzyma
 * ustawioną prędkość (nie więcej niż ograniczenie), zwalnia przed zakrętami
 * i skrzyżowaniami. Steruje tym samym modelem jazdy co gracz: zwraca DriveInput.
 */
export class Cruise {
  active = false;
  /** Prędkość ustawiona przez gracza (m/s). */
  speed = 90 / 3.6;
  /** Prędkość, do której cruise właśnie dąży (m/s), do HUD. */
  target = 0;

  constructor(
    /** Czy punkt leży w terenie zabudowanym (ograniczenie 50 km/h). */
    private readonly builtUp: (x: number, z: number) => boolean = () => false,
  ) {}

  /** Włącza cruise z prędkością bliską obecnej (zaokrągloną do 10 km/h). */
  engage(car: Vehicle): void {
    this.active = true;
    const kmh = Math.round((Math.max(car.speed, 50 / 3.6) * 3.6) / 10) * 10;
    this.speed = Math.min(kmh / 3.6, car.spec.maxSpeed);
  }

  adjust(deltaKmh: number, maxSpeed: number): void {
    this.speed = Math.max(30, Math.min(Math.round(maxSpeed * 3.6), Math.round(this.speed * 3.6 + deltaKmh))) / 3.6;
  }

  input(world: World, car: Vehicle, route: RouteTracker): DriveInput {
    const v = Math.max(0, car.speed);
    const f = forwardOf(car.yaw);

    // Kierownica: pure pursuit do punktu na pasie przed autem.
    const look = Math.max(9, v * 0.85 + 4);
    const aim = route.pointAhead(world, look, cruiseLane);
    let steer = 0;
    if (aim) {
      const gx = aim.x - car.x;
      const gz = aim.z - car.z;
      const dist = Math.sqrt(gx * gx + gz * gz) || 1;
      const alpha = wrapAngle(yawOf(gx, gz) - car.yaw);
      const curvature = (2 * Math.sin(alpha)) / dist;
      const wheel = Math.atan(curvature * car.spec.wheelbase);
      steer = Math.max(-1, Math.min(1, -wheel / car.steerLimit(v)));
    }

    // Prędkość: ustawiona, ograniczenie drogi i miejscowości, zakręty przed nami.
    let target = this.speed;
    const here = route.leg?.edge;
    if (here) target = Math.min(target, SPEED_LIMITS[here.kind]);
    // Krzywiznę liczymy od stycznej drogi, nie od kursu auta: chwilowe znoszenie nie może być brane za zakręt,
    // bo hamowanie w pochyleniu pogłębia znoszenie (motocykl wpadał tak w poślizg boczny).
    const start = route.pointAhead(world, 0, cruiseLane);
    let prevYaw = start ? yawOf(start.tx, start.tz) : yawOf(f.x, f.z);
    for (let d = 10; d <= 220; d += 10) {
      const p = route.pointAhead(world, d, cruiseLane);
      if (!p) break;
      const yaw = yawOf(p.tx, p.tz);
      // Krzywizna na odcinku 10 m i prędkość, przy której przyspieszenie boczne jest komfortowe.
      const kappa = Math.abs(wrapAngle(yaw - prevYaw)) / 10;
      prevYaw = yaw;
      let limit = kappa > 1e-4 ? Math.sqrt(COMFORT_LATERAL / kappa) : Infinity;
      limit = Math.min(limit, SPEED_LIMITS[p.edge.kind]);
      if (this.builtUp(p.x, p.z)) limit = Math.min(limit, SPEED_LIMITS.builtUp);
      // Ile możemy jechać teraz, żeby spokojnie wyhamować do limitu w odległości d.
      target = Math.min(target, Math.sqrt(limit * limit + 2 * COMFORT_BRAKE * Math.max(0, d - 10)));
    }
    if (this.builtUp(car.x, car.z)) target = Math.min(target, SPEED_LIMITS.builtUp);
    this.target = target;

    const err = target - v;
    return {
      throttle: err > 0 ? Math.min(1, err * 0.35 + 0.08) : 0,
      // Koło tarcia: im mocniejszy skręt, tym mniej przyczepności zostaje na hamowanie (motocykl przy skręcie i pełnym hamulcu traci tył).
      brake: err < -1.2 ? Math.min(1, -err * BRAKE_GAIN) * (1 - 0.5 * Math.abs(steer)) : 0,
      steer,
      handbrake: false,
      analogSteer: true,
      autopilot: true,
    };
  }
}
