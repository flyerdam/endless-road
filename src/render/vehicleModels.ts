import * as THREE from 'three';
import { SURFACES } from '../vehicle/specs';
import type { Vehicle } from '../vehicle/vehicle';

/** Wspólny interfejs modeli pojazdów (auto ma własny plik carModel.ts). */
export interface VehicleModel {
  readonly root: THREE.Object3D;
  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void;
}

const lambert = (color: THREE.ColorRepresentation) => new THREE.MeshLambertMaterial({ color, flatShading: true });

function box(w: number, h: number, l: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, l).translate(x, y, z);
}

function add(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  parent.add(mesh);
  return mesh;
}

let shadowTex: THREE.Texture | null = null;
/** Miękki cień pod pojazdem (prostokąt o rozmytych brzegach). */
function shadow(w: number, l: number): THREE.Mesh {
  if (!shadowTex) {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.18, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    shadowTex = new THREE.CanvasTexture(canvas);
  }
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    }),
  );
  mesh.position.y = 0.03;
  mesh.renderOrder = 2;
  return mesh;
}

function wheel(radius: number, width: number, tyre: THREE.Material, hub: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 10).rotateZ(Math.PI / 2), tyre);
  add(mesh, new THREE.CylinderGeometry(radius * 0.5, radius * 0.5, width + 0.01, 6).rotateZ(Math.PI / 2), hub);
  return mesh;
}

/** Motocykl z motocyklistą; całość składa się w zakręty (lean). */
export class MotorcycleModel implements VehicleModel {
  readonly root = new THREE.Group();
  private readonly lean = new THREE.Group();
  private readonly fork = new THREE.Group();
  private readonly wheels: THREE.Mesh[] = [];
  private readonly tail = new THREE.MeshBasicMaterial({ color: '#8e1f22' });
  private spin = 0;

  constructor() {
    this.root.rotation.order = 'YXZ';
    const paint = lambert('#2f6f8f');
    const dark = lambert('#26282b');
    const metal = lambert('#9aa0a4');
    const jacket = lambert('#3b3f46');
    const jeans = lambert('#34495e');
    const helmet = lambert('#e9e6df');
    const tyre = lambert('#1f1f21');

    // Rama, silnik, bak, siedzenie.
    add(this.lean, box(0.34, 0.34, 0.6, 0, 0.45, 0.05), metal);
    add(this.lean, box(0.36, 0.26, 0.55, 0, 0.82, -0.25), paint);
    add(this.lean, box(0.3, 0.12, 0.62, 0, 0.84, 0.32), dark);
    add(this.lean, box(0.22, 0.12, 0.5, 0, 0.78, 0.7), paint);
    add(this.lean, box(0.16, 0.08, 0.04, 0, 0.82, 0.96), this.tail);
    // Motocyklista: nogi, tułów pochylony do przodu, ręce, kask.
    for (const x of [-0.17, 0.17]) {
      add(this.lean, box(0.13, 0.42, 0.13, x, 0.62, 0.05).rotateX(-0.6), jeans);
      add(this.lean, box(0.12, 0.12, 0.5, x, 1.18, -0.28).rotateX(-0.35), jacket);
    }
    const torso = add(this.lean, box(0.42, 0.62, 0.26, 0, 0, 0), jacket);
    torso.position.set(0, 1.2, 0.18);
    torso.rotation.x = -0.45;
    const head = add(this.lean, new THREE.IcosahedronGeometry(0.16, 0), helmet);
    head.position.set(0, 1.62, -0.04);

    // Przód: widelec z kołem i reflektorem skręca razem.
    this.fork.position.set(0, 0, -0.62);
    add(this.fork, box(0.08, 0.7, 0.08, -0.1, 0.62, -0.08).rotateX(0.35), metal);
    add(this.fork, box(0.08, 0.7, 0.08, 0.1, 0.62, -0.08).rotateX(0.35), metal);
    add(this.fork, box(0.62, 0.05, 0.05, 0, 1.0, 0.05), dark);
    add(this.fork, box(0.2, 0.18, 0.1, 0, 0.92, -0.18), new THREE.MeshBasicMaterial({ color: '#fff4d6' }));
    const front = wheel(0.32, 0.12, tyre, metal);
    front.position.set(0, 0.32, -0.1);
    this.fork.add(front);
    this.lean.add(this.fork);
    const rear = wheel(0.32, 0.16, tyre, metal);
    rear.position.set(0, 0.32, 0.72);
    this.lean.add(rear);
    this.wheels.push(front, rear);

    this.root.add(this.lean);
    this.root.add(shadow(0.9, 2.4));
  }

  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void {
    this.root.position.set(car.x - ox, car.y, car.z - oz);
    this.root.rotation.set(car.pitch, car.yaw, 0);
    this.lean.rotation.z = car.lean;
    const bump = SURFACES[car.surface].bump * Math.min(1, Math.abs(car.speed) / 8);
    this.lean.position.y = bump * 0.02 * Math.sin(car.distance * 3.1);
    this.spin = (this.spin + (car.speed * dt) / 0.32) % (Math.PI * 2);
    for (const w of this.wheels) w.rotation.x = -this.spin;
    this.fork.rotation.y = car.wheelAngle;
    this.tail.color.set(braking ? '#ff3b30' : '#8e1f22');
  }
}

/** Ciągnik siodłowy z naczepą; naczepa ma własną pozycję i kurs z fizyki. */
export class TruckModel implements VehicleModel {
  readonly root = new THREE.Group();
  private readonly tractor = new THREE.Group();
  private readonly trailer = new THREE.Group();
  private readonly frontPivots: THREE.Group[] = [];
  private readonly wheels: THREE.Mesh[] = [];
  private readonly tail = new THREE.MeshBasicMaterial({ color: '#8e1f22' });
  private spin = 0;

  constructor() {
    const cabPaint = lambert('#e2e4e6');
    const stripe = lambert('#2c6e9b');
    const dark = lambert('#2a2b2d');
    const glass = lambert('#2c3d48');
    const tyre = lambert('#1f1f21');
    const hub = lambert('#9aa0a4');
    const box1 = lambert('#d8d2c4');
    const head = new THREE.MeshBasicMaterial({ color: '#fff4d6' });

    // Ciągnik: środek między osiami, przód w −z.
    this.tractor.rotation.order = 'YXZ';
    add(this.tractor, box(2.3, 0.35, 6.2, 0, 0.75, 0.2), dark);
    add(this.tractor, box(2.5, 2.4, 2.3, 0, 2.15, -2.15), cabPaint);
    add(this.tractor, box(2.52, 0.35, 2.32, 0, 1.4, -2.15), stripe);
    add(this.tractor, box(2.3, 1.0, 0.05, 0, 2.55, -3.31), glass);
    add(this.tractor, box(2.4, 0.3, 0.2, 0, 0.75, -3.35), dark);
    add(this.tractor, box(0.4, 0.18, 0.05, -0.9, 1.0, -3.33), head);
    add(this.tractor, box(0.4, 0.18, 0.05, 0.9, 1.0, -3.33), head);
    add(this.tractor, box(0.3, 0.12, 0.05, -1.0, 0.8, 3.32), this.tail);
    add(this.tractor, box(0.3, 0.12, 0.05, 1.0, 0.8, 3.32), this.tail);
    for (const [z, front] of [
      [-1.9, true],
      [1.9, false],
      [3.0, false],
    ] as const) {
      for (const x of [-1.0, 1.0]) {
        const pivot = new THREE.Group();
        pivot.position.set(x, 0.52, z);
        const w = wheel(0.52, 0.4, tyre, hub);
        pivot.add(w);
        this.wheels.push(w);
        if (front) this.frontPivots.push(pivot);
        this.tractor.add(pivot);
      }
    }
    this.tractor.add(shadow(2.8, 7.2));

    // Naczepa: początek układu w osi naczepy, sworzeń 9,5 m przed nią.
    this.trailer.rotation.order = 'YXZ';
    add(this.trailer, box(2.5, 2.8, 13.2, 0, 2.65, -4.6), box1);
    add(this.trailer, box(2.3, 0.3, 13.0, 0, 1.1, -4.6), dark);
    add(this.trailer, box(0.4, 0.12, 0.05, -0.95, 1.05, 2.03), this.tail);
    add(this.trailer, box(0.4, 0.12, 0.05, 0.95, 1.05, 2.03), this.tail);
    for (const z of [-1.3, 0, 1.3]) {
      for (const x of [-1.0, 1.0]) {
        const w = wheel(0.5, 0.4, tyre, hub);
        w.position.set(x, 0.5, z);
        this.wheels.push(w);
        this.trailer.add(w);
      }
    }
    this.trailer.add(shadow(2.9, 13.6));
    this.trailer.children[this.trailer.children.length - 1]!.position.z = -4.6;

    this.root.add(this.tractor, this.trailer);
  }

  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void {
    this.tractor.position.set(car.x - ox, car.y, car.z - oz);
    this.tractor.rotation.set(car.pitch, car.yaw, car.roll);
    const t = car.trailer;
    if (t) {
      this.trailer.position.set(t.x - ox, t.y, t.z - oz);
      this.trailer.rotation.set(t.pitch, t.yaw, t.roll);
    }
    this.spin = (this.spin + (car.speed * dt) / 0.52) % (Math.PI * 2);
    for (const w of this.wheels) w.rotation.x = -this.spin;
    for (const p of this.frontPivots) p.rotation.y = car.wheelAngle;
    this.tail.color.set(braking ? '#ff3b30' : '#8e1f22');
  }
}
