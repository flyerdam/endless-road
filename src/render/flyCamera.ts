import * as THREE from 'three';

/** Funkcja wysokości terenu we współrzędnych lokalnych sceny. */
export type GroundFn = (x: number, z: number) => number;

const MIN_SPEED = 10;
const MAX_SPEED = 600;
const CLEARANCE = 2;
const AUTO_ALTITUDE = 70;

/**
 * Debugowa, latająca kamera (tryb „lot swobodny”).
 * Mysz z przytrzymanym przyciskiem: rozglądanie. WASD: lot, E/Q: góra/dół,
 * Shift: ×4, kółko: prędkość bazowa, F: autopilot (lot prosto nad terenem).
 */
export class FlyCamera {
  yaw = 0;
  pitch = -0.2;
  /** Prędkość bazowa w m/s. */
  speed = 60;
  autoFly = false;
  /** Gdy wyłączona, nie reaguje na klawisz F (pozostałe klawisze i tak obsługuje tylko update()). */
  enabled = true;

  private readonly keys = new Set<string>();
  private dragging = false;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    dom: HTMLElement,
  ) {
    camera.rotation.order = 'YXZ';

    dom.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointerup', (e) => {
      this.dragging = false;
      dom.releasePointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw -= e.movementX * 0.003;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.003, -1.45, 1.45);
    });
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.speed = THREE.MathUtils.clamp(this.speed * (e.deltaY < 0 ? 1.2 : 1 / 1.2), MIN_SPEED, MAX_SPEED);
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === 'KeyF' && !e.repeat && this.enabled) this.autoFly = !this.autoFly;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** Poziomy wektor „do przodu” (jednostkowy). */
  forward(): { x: number; z: number } {
    return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
  }

  /** Aktualna prędkość w m/s (z uwzględnieniem Shift). */
  currentSpeed(): number {
    return this.speed * (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 4 : 1);
  }

  update(dt: number, ground: GroundFn): void {
    const pos = this.camera.position;
    const f = this.forward();
    const speed = this.currentSpeed();

    let mx = 0;
    let mz = 0;
    if (this.keys.has('KeyW') || this.autoFly) mz += 1;
    if (this.keys.has('KeyS')) mz -= 1;
    if (this.keys.has('KeyD')) mx += 1;
    if (this.keys.has('KeyA')) mx -= 1;
    const len = Math.hypot(mx, mz) || 1;
    // Prawo = (−f.z, f.x).
    pos.x += ((f.x * mz - f.z * mx) / len) * speed * dt;
    pos.z += ((f.z * mz + f.x * mx) / len) * speed * dt;

    if (this.keys.has('KeyE')) pos.y += speed * dt;
    if (this.keys.has('KeyQ')) pos.y -= speed * dt;

    if (this.autoFly) {
      // Patrzymy na teren przed kamerą, żeby wznosić się z wyprzedzeniem.
      const look = Math.max(80, speed * 2.5);
      const target =
        Math.max(ground(pos.x, pos.z), ground(pos.x + f.x * look, pos.z + f.z * look)) + AUTO_ALTITUDE;
      pos.y += (target - pos.y) * Math.min(1, dt * 1.5);
    }

    const floor = ground(pos.x, pos.z) + CLEARANCE;
    if (pos.y < floor) pos.y = floor;

    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }
}
