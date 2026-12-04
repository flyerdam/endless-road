import type { DriveInput } from '../vehicle/vehicle';

const THROTTLE = ['KeyW', 'ArrowUp'];
const BRAKE = ['KeyS', 'ArrowDown'];
const LEFT = ['KeyA', 'ArrowLeft'];
const RIGHT = ['KeyD', 'ArrowRight'];
const HANDBRAKE = ['Space'];
const DEAD_ZONE = 0.12;

/**
 * Sterowanie jazdą: klawiatura (WASD / strzałki, spacja), przyciski dotykowe
 * (jako wirtualne klawisze) i podstawowy
 * gamepad (lewa gałka: skręt, prawy spust: gaz, lewy spust: hamulec, A: ręczny).
 * Gamepad wygrywa, gdy jest w użyciu.
 */
export class DriveControls {
  enabled = true;
  private readonly keys = new Set<string>();

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (!this.enabled) return;
      if ([...THROTTLE, ...BRAKE, ...LEFT, ...RIGHT, ...HANDBRAKE].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** Wirtualny klawisz (przyciski dotykowe): przytrzymany albo puszczony. */
  hold(code: string, down: boolean): void {
    if (down && this.enabled) this.keys.add(code);
    else this.keys.delete(code);
  }

  private any(codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }

  read(): DriveInput {
    if (!this.enabled) return { throttle: 0, brake: 0, steer: 0, handbrake: false };
    const pad = this.readGamepad();
    if (pad) return pad;
    return {
      throttle: this.any(THROTTLE) ? 1 : 0,
      brake: this.any(BRAKE) ? 1 : 0,
      steer: (this.any(RIGHT) ? 1 : 0) - (this.any(LEFT) ? 1 : 0),
      handbrake: this.any(HANDBRAKE),
    };
  }

  private readGamepad(): DriveInput | null {
    const pads = navigator.getGamepads?.() ?? [];
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      const axis = pad.axes[0] ?? 0;
      const steer = Math.abs(axis) < DEAD_ZONE ? 0 : (axis - Math.sign(axis) * DEAD_ZONE) / (1 - DEAD_ZONE);
      const throttle = pad.buttons[7]?.value ?? 0;
      const brake = pad.buttons[6]?.value ?? 0;
      const handbrake = pad.buttons[0]?.pressed ?? false;
      if (steer === 0 && throttle < 0.02 && brake < 0.02 && !handbrake) continue;
      return { throttle, brake, steer, handbrake, analogSteer: true };
    }
    return null;
  }
}
