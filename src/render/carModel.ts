import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import { SURFACES } from '../vehicle/specs';

const WHEEL_RADIUS = 0.34;
const PAINT = '#d0623f';

/** Bryła z profilu bocznego (u: do przodu, v: w górę) wytłoczonego na szerokość. */
function sideProfile(points: [number, number][], width: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(points.map(([u, v]) => new THREE.Vector2(u, v)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
  // Profil leży w XY, a tłoczenie idzie wzdłuż +Z; obracamy tak, by przód wskazywał −z.
  g.rotateY(Math.PI / 2);
  g.translate(-width / 2, 0, 0);
  return g;
}

function box(w: number, h: number, l: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, l).translate(x, y, z);
}

/** Miękki cień pod autem: prostokąt z rozmytymi brzegami. */
function shadowTexture(): THREE.Texture {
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
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Low-poly model auta z prostych brył. Nadwozie lekko kołysze się
 * (przyspieszanie, zakręty, nierówna trawa), koła się toczą i skręcają.
 */
export class CarModel {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly wheels: THREE.Mesh[] = [];
  private readonly frontPivots: THREE.Group[] = [];
  private readonly tailMaterial = new THREE.MeshBasicMaterial({ color: '#8e1f22' });
  private spin = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;

  constructor() {
    this.root.rotation.order = 'YXZ';
    const lambert = (color: THREE.ColorRepresentation) => new THREE.MeshLambertMaterial({ color, flatShading: true });
    const paint = lambert(PAINT);
    const glass = lambert('#2c3d48');
    const dark = lambert('#2a2b2d');
    const tyre = lambert('#1f1f21');
    const hub = lambert('#9aa0a4');

    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.Mesh(geometry, material);
      parent.add(mesh);
      return mesh;
    };

    // Dolna część nadwozia: maska opada do przodu, bagażnik lekko do tyłu.
    add(
      this.body,
      sideProfile(
        [
          [-2.2, 0.3],
          [2.2, 0.3],
          [2.22, 0.66],
          [2.05, 0.84],
          [0.95, 0.97],
          [-1.7, 0.99],
          [-2.18, 0.9],
          [-2.24, 0.62],
        ],
        1.84,
      ),
      paint,
    );
    // Kabina (szyby) i dach.
    add(
      this.body,
      sideProfile(
        [
          [0.95, 0.96],
          [0.25, 1.42],
          [-1.05, 1.42],
          [-1.62, 0.96],
        ],
        1.62,
      ),
      glass,
    );
    add(this.body, box(1.58, 0.06, 1.36, 0, 1.44, 0.4), paint);
    // Deska rozdzielcza: z zewnątrz jej nie widać, a w widoku z kabiny zasłania wnętrze nadwozia.
    add(this.body, box(1.7, 0.62, 0.5, 0, 0.64, -0.75), dark);
    // Zderzaki, grill, światła.
    add(this.body, box(1.9, 0.16, 0.16, 0, 0.38, -2.2), dark);
    add(this.body, box(1.9, 0.16, 0.16, 0, 0.38, 2.22), dark);
    add(this.body, box(0.72, 0.12, 0.04, 0, 0.62, -2.21), dark);
    const head = new THREE.MeshBasicMaterial({ color: '#fff4d6' });
    add(this.body, box(0.36, 0.11, 0.04, -0.62, 0.66, -2.215), head);
    add(this.body, box(0.36, 0.11, 0.04, 0.62, 0.66, -2.215), head);
    add(this.body, box(0.4, 0.1, 0.04, -0.6, 0.76, 2.2), this.tailMaterial);
    add(this.body, box(0.4, 0.1, 0.04, 0.6, 0.76, 2.2), this.tailMaterial);
    this.root.add(this.body);

    // Koła: osie wzdłuż x, przednie na osobnych przegubach (skręt).
    const tyreGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.24, 10).rotateZ(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.25, 6).rotateZ(Math.PI / 2);
    for (const z of [-1.35, 1.35]) {
      for (const x of [-0.8, 0.8]) {
        const pivot = new THREE.Group();
        pivot.position.set(x, WHEEL_RADIUS, z);
        const wheel = add(pivot, tyreGeo, tyre);
        add(wheel, hubGeo, hub);
        this.wheels.push(wheel);
        if (z < 0) this.frontPivots.push(pivot);
        this.root.add(pivot);
      }
    }

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.3, 4.9).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: shadowTexture(),
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      }),
    );
    shadow.position.y = 0.03;
    shadow.renderOrder = 2;
    this.root.add(shadow);
  }

  /** Ustawia model według stanu pojazdu; (ox, oz) to floating origin. */
  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void {
    this.root.position.set(car.x - ox, car.y, car.z - oz);
    this.root.rotation.set(car.pitch, car.yaw, car.roll);

    // Przechył nadwozia: przy przyspieszaniu przód się unosi, w zakręcie nadwozie wychyla się na zewnątrz.
    const k = 1 - Math.exp(-dt * 6);
    const targetPitch = THREE.MathUtils.clamp(car.longAccel * 0.005, -0.04, 0.03);
    const targetRoll = THREE.MathUtils.clamp(-car.latAccel * 0.008, -0.05, 0.05);
    this.bodyPitch += (targetPitch - this.bodyPitch) * k;
    this.bodyRoll += (targetRoll - this.bodyRoll) * k;

    // Nierówności nawierzchni (trawa): drobne podskoki zależne od przebytej drogi.
    const bump = SURFACES[car.surface].bump * Math.min(1, Math.abs(car.speed) / 8);
    const d = car.distance;
    const lift = bump * (0.025 * Math.sin(d * 2.3) + 0.015 * Math.sin(d * 5.7 + 1));
    const wobble = bump * 0.012 * Math.sin(d * 1.7 + 0.5);

    this.body.position.y = lift;
    this.body.rotation.set(this.bodyPitch, 0, this.bodyRoll + wobble);

    this.spin = (this.spin + (car.speed * dt) / WHEEL_RADIUS) % (Math.PI * 2);
    for (const w of this.wheels) w.rotation.x = -this.spin;
    for (const p of this.frontPivots) p.rotation.y = car.wheelAngle;

    this.tailMaterial.color.set(braking ? '#ff3b30' : '#8e1f22');
  }
}
