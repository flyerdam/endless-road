import * as THREE from 'three';
import type { SurfaceKind } from '../vehicle/specs';
import type { Vehicle } from '../vehicle/vehicle';

/**
 * Ślady opon: ciemne pasy za kołami, które buksują, blokują się albo ślizgają bokiem
 * (Vehicle.wheelViews). Każde koło prowadzi własną wstęgę czworokątów, zapisywaną do
 * bufora cyklicznego, więc najstarsze ślady znikają, gdy bufor się zapełni.
 *
 * Wierzchołki są liczone względem kotwicy (punktu świata), a siatka jest przesuwana
 * o (kotwica − początek układu), więc ślady nie drżą przy przesunięciu floating origin.
 * Daleko od kotwicy ślady są kasowane (precyzja Float32), a nowe zakotwiczone przy aucie.
 * To tylko efekt wizualny: nie wpływa na świat.
 */

const MAX_QUADS = 6000;
const MAX_WHEELS = 8;
/** Najmniejszy odstęp (m) między kolejnymi punktami wstęgi. */
const STEP = 0.4;
/** Skok większy niż tyle metrów (teleport) zrywa wstęgę. */
const BREAK = 6;
/** Poniżej tego poślizgu koło nie zostawia śladu. */
const MIN_SLIP = 0.25;
/** Ślad leży nad podłożem o tyle metrów, żeby nie migotał z jezdnią. */
const LIFT = 0.04;
/** Odległość od kotwicy (m), po której ślady są kasowane i kotwica przenosi się do auta. */
const REANCHOR = 4000;
/** Długość ogona (m), którym ślad wygasa po utracie poślizgu. */
const TAIL = 0.5;

interface Look {
  color: [number, number, number];
  alpha: number;
}

/** Wygląd śladu zależnie od nawierzchni; woda nie zostawia śladów. */
const LOOKS: Record<SurfaceKind, Look | null> = {
  asphalt: { color: [0.03, 0.03, 0.035], alpha: 0.6 },
  dirt: { color: [0.2, 0.14, 0.09], alpha: 0.45 },
  grass: { color: [0.13, 0.17, 0.07], alpha: 0.35 },
  water: null,
  puddle: null,
};

/** Wstęga jednego koła: ostatni punkt i krawędzie ostatniego czworokąta. */
interface Strip {
  active: boolean;
  /** Po pierwszym punkcie nie ma jeszcze kierunku, więc ani krawędzi. */
  started: boolean;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  leftX: number;
  leftZ: number;
  rightX: number;
  rightZ: number;
  alpha: number;
  look: Look;
}

const FALLBACK: Look = { color: [0, 0, 0], alpha: 0 };

function newStrip(): Strip {
  return { active: false, started: false, x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, leftX: 0, leftZ: 0, rightX: 0, rightZ: 0, alpha: 0, look: FALLBACK };
}

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.MeshBasicMaterial;
  private readonly positions = new Float32Array(MAX_QUADS * 4 * 3);
  private readonly colors = new Float32Array(MAX_QUADS * 4 * 4);
  private readonly positionAttribute = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
  private readonly colorAttribute = new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage);
  private readonly strips = Array.from({ length: MAX_WHEELS }, newStrip);
  private anchorX = 0;
  private anchorZ = 0;
  /** Ile czworokątów zapisano (do pojemności bufora) i dokąd zapisujemy następny. */
  private filled = 0;
  private head = 0;
  /** Zakres czworokątów zapisanych w tej klatce (do częściowego wysłania bufora na GPU). */
  private dirtyFrom = Infinity;
  private dirtyTo = -1;
  /** Połowa szerokości śladu (m) ostatniego pojazdu: ogon wygasa też po zniknięciu auta (menu). */
  private half = 0.1;

  constructor() {
    const index = new Uint32Array(MAX_QUADS * 6);
    for (let q = 0; q < MAX_QUADS; q++) index.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 2, q * 4 + 1, q * 4 + 3], q * 6);
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setAttribute('position', this.positionAttribute);
    this.geometry.setAttribute('color', this.colorAttribute);
    this.geometry.setDrawRange(0, 0);
    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** Kasuje wszystkie ślady (np. po teleporcie). */
  clear(): void {
    this.filled = 0;
    this.head = 0;
    this.geometry.setDrawRange(0, 0);
    for (const s of this.strips) s.active = false;
  }

  /**
   * Klatka: dopisuje ślady za kołami auta (gdy jedzie) i ustawia siatkę względem początku układu.
   * light: jasność sceny 0–1 (ślady nie świecą nocą).
   */
  update(car: Vehicle | null, originX: number, originZ: number, light: number): void {
    this.material.color.setScalar(light);
    if (car && Math.hypot(car.x - this.anchorX, car.z - this.anchorZ) > REANCHOR) this.clear();
    if (this.filled === 0) {
      this.anchorX = car?.x ?? this.anchorX;
      this.anchorZ = car?.z ?? this.anchorZ;
    }
    this.mesh.position.set(this.anchorX - originX, 0, this.anchorZ - originZ);

    const views = car?.wheelViews ?? [];
    if (car) this.half = car.spec.wheels === 2 ? 0.075 : 0.06 + car.spec.wheelRadius * 0.17;
    const half = this.half;
    for (let i = 0; i < MAX_WHEELS; i++) {
      const strip = this.strips[i]!;
      const w = views[i];
      const look = w ? LOOKS[w.surface] : null;
      const marking = !!w && !!look && w.grounded && w.kind !== 0 && w.slip > MIN_SLIP && w.load > 0.2;
      if (marking) this.extend(strip, w.x, w.y + LIFT, w.z, Math.min(1, (w.slip - MIN_SLIP) / 0.5) * look.alpha, look, half);
      else if (strip.active) this.finish(strip, half);
    }
    this.flush();
  }

  private extend(s: Strip, x: number, y: number, z: number, alpha: number, look: Look, half: number): void {
    if (!s.active || look !== s.look) {
      // Nowa wstęga (albo zmiana nawierzchni): zaczyna się od jednego punktu.
      if (s.active) this.finish(s, half);
      s.active = true;
      s.started = false;
      s.x = x;
      s.y = y;
      s.z = z;
      s.look = look;
      s.alpha = alpha;
      return;
    }
    const dx = x - s.x;
    const dz = z - s.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < STEP) return;
    if (d > BREAK) {
      s.active = false;
      return;
    }
    s.dirX = dx / d;
    s.dirZ = dz / d;
    // Prostopadle do kierunku: lewa i prawa krawędź pasa opony.
    const px = -s.dirZ * half;
    const pz = s.dirX * half;
    if (!s.started) {
      // Początek wstęgi: pierwszy czworokąt wygasa od zera, więc ślad narasta łagodnie.
      s.leftX = s.x + px;
      s.leftZ = s.z + pz;
      s.rightX = s.x - px;
      s.rightZ = s.z - pz;
      s.alpha = 0;
      s.started = true;
    }
    const lx = x + px;
    const lz = z + pz;
    const rx = x - px;
    const rz = z - pz;
    this.write(s, s.y, y, lx, lz, rx, rz, alpha);
    s.leftX = lx;
    s.leftZ = lz;
    s.rightX = rx;
    s.rightZ = rz;
    s.x = x;
    s.y = y;
    s.z = z;
    s.alpha = alpha;
  }

  /** Kończy wstęgę krótkim ogonem, który wygasa do zera. */
  private finish(s: Strip, half: number): void {
    s.active = false;
    if (!s.started) return;
    const px = -s.dirZ * half;
    const pz = s.dirX * half;
    const x = s.x + s.dirX * TAIL;
    const z = s.z + s.dirZ * TAIL;
    this.write(s, s.y, s.y, x + px, z + pz, x - px, z - pz, 0);
  }

  /** Dopisuje czworokąt od ostatnich krawędzi wstęgi do nowych (współrzędne świata → względem kotwicy). */
  private write(s: Strip, y0: number, y1: number, leftX: number, leftZ: number, rightX: number, rightZ: number, alpha1: number): void {
    const q = this.head;
    this.head = (this.head + 1) % MAX_QUADS;
    this.filled = Math.min(MAX_QUADS, this.filled + 1);
    const p = q * 12;
    const ax = this.anchorX;
    const az = this.anchorZ;
    const pos = this.positions;
    pos[p] = s.leftX - ax;
    pos[p + 1] = y0;
    pos[p + 2] = s.leftZ - az;
    pos[p + 3] = s.rightX - ax;
    pos[p + 4] = y0;
    pos[p + 5] = s.rightZ - az;
    pos[p + 6] = leftX - ax;
    pos[p + 7] = y1;
    pos[p + 8] = leftZ - az;
    pos[p + 9] = rightX - ax;
    pos[p + 10] = y1;
    pos[p + 11] = rightZ - az;
    const [r, g, b] = s.look.color;
    const c = q * 16;
    const col = this.colors;
    for (let v = 0; v < 4; v++) {
      col[c + v * 4] = r;
      col[c + v * 4 + 1] = g;
      col[c + v * 4 + 2] = b;
      // Dwa pierwsze wierzchołki to koniec poprzedniego czworokąta, dwa ostatnie to nowy koniec.
      col[c + v * 4 + 3] = v < 2 ? s.alpha : alpha1;
    }
    this.dirtyFrom = Math.min(this.dirtyFrom, q);
    this.dirtyTo = Math.max(this.dirtyTo, q);
  }

  /** Wysyła na GPU tylko czworokąty zapisane w tej klatce i rozszerza zakres rysowania. */
  private flush(): void {
    if (this.dirtyTo < 0) return;
    const n = this.dirtyTo - this.dirtyFrom + 1;
    this.positionAttribute.addUpdateRange(this.dirtyFrom * 12, n * 12);
    this.colorAttribute.addUpdateRange(this.dirtyFrom * 16, n * 16);
    this.positionAttribute.needsUpdate = true;
    this.colorAttribute.needsUpdate = true;
    this.geometry.setDrawRange(0, this.filled * 6);
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
  }
}
