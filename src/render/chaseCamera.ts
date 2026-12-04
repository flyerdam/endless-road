import * as THREE from 'three';
import { wrapAngle } from '../vehicle/vehicle';
import type { Vehicle } from '../vehicle/vehicle';

export type DriveView = 'chase' | 'cab';

/** Wysokość gruntu w punkcie świata. */
type GroundFn = (x: number, z: number) => number;

const BASE_FOV = 60;
/** Po tylu sekundach od puszczenia myszy kamera wraca za auto. */
const ORBIT_HOLD = 1.5;

/**
 * Kamera jazdy: z tyłu (wygładzone podążanie) albo z kabiny.
 * Przeciąganie myszą (albo palcem) obraca kamerę wokół auta; po puszczeniu wraca na miejsce.
 */
export class ChaseCamera {
  view: DriveView = 'chase';
  active = true;

  private yaw = 0;
  private y = 0;
  private fov = BASE_FOV;
  private orbitYaw = 0;
  private orbitPitch = 0;
  private sinceDrag = ORBIT_HOLD;
  private dragging = false;
  private snap = true;
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly v = new THREE.Vector3();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    dom: HTMLElement,
  ) {
    // Obrót śledzi jeden wskaźnik (mysz albo palec na ekranie); przesunięcie
    // liczymy z położenia, bo movementX bywa zerowe dla dotyku.
    let pointer: number | null = null;
    let lastX = 0;
    let lastY = 0;
    dom.addEventListener('pointerdown', (e) => {
      if (pointer !== null) return;
      pointer = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
      this.dragging = true;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      this.dragging = false;
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointer) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!this.active) return;
      this.orbitYaw = wrapAngle(this.orbitYaw - dx * 0.005);
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.004, -0.35, 0.9);
      this.sinceDrag = 0;
    });
  }

  /** Następne ujęcie przeskoczy na miejsce zamiast dojeżdżać. */
  reset(): void {
    this.snap = true;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
  }

  toggleView(): DriveView {
    this.view = this.view === 'chase' ? 'cab' : 'chase';
    this.reset();
    return this.view;
  }

  update(dt: number, car: Vehicle, ox: number, oz: number, ground: GroundFn): void {
    const cam = this.camera;
    const speed = Math.abs(car.speed);

    // Odchylenie od myszy wraca do zera po chwili bez przeciągania.
    if (!this.dragging) this.sinceDrag += dt;
    if (this.sinceDrag > ORBIT_HOLD) {
      const back = 1 - Math.exp(-dt * 2.5);
      this.orbitYaw -= this.orbitYaw * back;
      this.orbitPitch -= this.orbitPitch * back;
    }

    // Kąt widzenia rośnie lekko z prędkością: poczucie ruchu bez szarpania.
    const targetFov = BASE_FOV + 10 * Math.min(1, speed / 45);
    this.fov += (targetFov - this.fov) * (1 - Math.exp(-dt * 2));
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }

    if (this.view === 'cab') {
      this.updateCab(car, ox, oz);
      this.snap = false;
      return;
    }

    // Kierunek kamery dogania kierunek auta z opóźnieniem.
    const follow = this.snap ? 1 : 1 - Math.exp(-dt * (2.5 + speed * 0.04));
    this.yaw = wrapAngle(this.yaw + wrapAngle(car.yaw - this.yaw) * follow);
    const yaw = this.yaw + this.orbitYaw;
    const pitch = 0.2 + this.orbitPitch;

    const cfg = car.spec.camera;
    const dist = cfg.distance + speed * 0.035;
    const horiz = dist * Math.cos(pitch);
    const wx = car.x + Math.sin(yaw) * horiz;
    const wz = car.z + Math.cos(yaw) * horiz;
    // Wysokość wygładzona (amortyzuje podskoki), ale nigdy pod ziemią.
    const targetY = car.y + cfg.height + dist * Math.sin(pitch);
    this.y = this.snap ? targetY : this.y + (targetY - this.y) * (1 - Math.exp(-dt * 8));
    const floor = ground(wx, wz) + 0.8;
    const y = Math.max(this.y, floor);

    cam.position.set(wx - ox, y, wz - oz);
    // Kamera patrzy na środek pojazdu (nie na punkt przed maską), więc auto zostaje w centrum kadru także przy obrocie myszą.
    this.v.set(car.x - ox, car.y + car.spec.height * 0.5, car.z - oz);
    cam.lookAt(this.v);
    this.snap = false;
  }

  /** Widok z miejsca kierowcy (lewa strona auta), razem z pochyleniem nadwozia. */
  private updateCab(car: Vehicle, ox: number, oz: number): void {
    const cam = this.camera;
    const roll = car.roll * 0.6 + car.lean;
    this.e.set(car.pitch, car.yaw, roll);
    this.q.setFromEuler(this.e);
    const [cx, cy, cz] = car.spec.camera.cab;
    this.v.set(cx, cy, cz).applyQuaternion(this.q);
    cam.position.set(car.x - ox + this.v.x, car.y + this.v.y, car.z - oz + this.v.z);
    this.e.set(car.pitch - 0.04 - this.orbitPitch * 0.5, car.yaw + this.orbitYaw, roll * 0.7);
    cam.quaternion.setFromEuler(this.e);
    this.yaw = car.yaw;
    this.y = car.y + 2;
  }
}
