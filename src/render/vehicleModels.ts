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

/** Koło szprychowe z oponą z kostką (motocykl ADV): obręcz, szprychy, piasta i klocki bieżnika. */
function spokedWheel(radius: number, width: number, mats: { tyre: THREE.Material; rim: THREE.Material; hub: THREE.Material }): THREE.Mesh {
  const tyre = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 16).rotateZ(Math.PI / 2), mats.tyre);
  // Kostki bieżnika: dwa przesunięte rzędy klocków na obwodzie.
  const knobs = 18;
  for (let i = 0; i < knobs; i++) {
    const a = (i * Math.PI * 2) / knobs;
    const x = (i % 2 ? 0.22 : -0.22) * width;
    add(tyre, box(width * 0.42, 0.035, 0.06, x, radius + 0.01, 0).rotateX(a), mats.tyre);
  }
  const rim = radius * 0.78;
  add(tyre, new THREE.TorusGeometry(rim, 0.018, 4, 18).rotateY(Math.PI / 2), mats.rim);
  for (let i = 0; i < 12; i++) {
    const side = i % 2 ? 1 : -1;
    add(tyre, box(0.008, rim * 0.95, 0.008, side * width * 0.2, rim * 0.48, 0).rotateZ(side * 0.08).rotateX((i * Math.PI * 2) / 12), mats.rim);
  }
  add(tyre, new THREE.CylinderGeometry(0.06, 0.06, width * 0.9, 8).rotateZ(Math.PI / 2), mats.hub);
  add(tyre, new THREE.CylinderGeometry(0.11, 0.11, 0.01, 10).rotateZ(Math.PI / 2).translate(width * 0.36, 0, 0), mats.rim);
  return tyre;
}

/**
 * Motocykl turystyczno-terenowy (ADV) z motocyklistą; całość składa się w zakręty (lean).
 * Wysoki, z długim skokiem: koło 21″ z przodu, dziób błotnika, owiewka z wysoką szybą,
 * widlasta dwójka za osłoną, gmole, kufry boczne i centralny.
 */
export class MotorcycleModel implements VehicleModel {
  readonly root = new THREE.Group();
  private readonly lean = new THREE.Group();
  private readonly fork = new THREE.Group();
  private readonly wheels: { mesh: THREE.Mesh; radius: number }[] = [];
  private readonly tail = new THREE.MeshBasicMaterial({ color: '#8e1f22' });
  private spin = 0;

  constructor() {
    this.root.rotation.order = 'YXZ';
    const paint = lambert('#d9dcd8');
    const accent = lambert('#c2541f');
    const dark = lambert('#26282b');
    const black = lambert('#18191b');
    const metal = lambert('#9aa0a4');
    const alu = lambert('#b7bcbf');
    const gold = lambert('#c9a03c');
    const glass = new THREE.MeshLambertMaterial({ color: '#9fb6c4', transparent: true, opacity: 0.45, flatShading: true });
    const jacket = lambert('#55603f');
    const pants = lambert('#3d4334');
    const boots = lambert('#1d1d1f');
    const helmet = lambert('#e9e6df');
    const head = new THREE.MeshBasicMaterial({ color: '#fff4d6' });
    const indicator = new THREE.MeshBasicMaterial({ color: '#e8922e' });
    const tyre = lambert('#1f1f21');
    const L = this.lean;
    const FRONT = -0.76;
    const REAR = 0.76;

    // Silnik: skrzynia korbowa i dwa cylindry w V (przedni wysunięty do przodu, tylny w górę).
    add(L, box(0.3, 0.26, 0.46, 0, 0.42, 0.02), metal);
    add(L, box(0.22, 0.34, 0.18, 0, 0.62, -0.2).rotateX(-0.75), metal);
    add(L, box(0.26, 0.12, 0.2, 0, 0.78, -0.34).rotateX(-0.75), dark);
    add(L, box(0.22, 0.34, 0.18, 0, 0.66, 0.12).rotateX(0.55), metal);
    add(L, box(0.26, 0.12, 0.2, 0, 0.82, 0.2).rotateX(0.55), dark);
    // Osłona silnika (płyta pod spodem) i gmole po bokach.
    add(L, box(0.32, 0.03, 0.62, 0, 0.27, -0.02).rotateX(0.12), alu);
    for (const s of [-1, 1]) {
      add(L, box(0.03, 0.03, 0.5, s * 0.28, 0.52, -0.2).rotateX(0.5), black);
      add(L, box(0.03, 0.3, 0.03, s * 0.28, 0.5, -0.42), black);
      add(L, box(0.1, 0.03, 0.03, s * 0.23, 0.36, -0.42), black);
    }
    // Rama: belki od główki ramy do wahacza, wahacz do tylnego koła.
    for (const s of [-1, 1]) {
      add(L, box(0.04, 0.05, 0.75, s * 0.14, 0.82, -0.12).rotateX(0.3), black);
      add(L, box(0.04, 0.05, 0.62, s * 0.1, 0.42, 0.47).rotateX(-0.12), alu);
    }
    // Bak z osłonami bocznymi w kolorze akcentu, siedzenie dwupoziomowe.
    add(L, box(0.42, 0.26, 0.5, 0, 0.98, -0.2), paint);
    for (const s of [-1, 1]) add(L, box(0.06, 0.24, 0.42, s * 0.23, 0.9, -0.28).rotateY(s * 0.15), accent);
    add(L, box(0.32, 0.1, 0.42, 0, 0.97, 0.22), black);
    add(L, box(0.3, 0.1, 0.34, 0, 1.04, 0.55), black);
    // Ogon, bagażnik, lampa, tablica.
    add(L, box(0.24, 0.1, 0.4, 0, 0.98, 0.84), paint);
    add(L, box(0.36, 0.03, 0.4, 0, 1.06, 0.88), black);
    add(L, box(0.16, 0.06, 0.04, 0, 0.95, 1.05), this.tail);
    for (const s of [-1, 1]) add(L, box(0.04, 0.04, 0.04, s * 0.1, 0.9, 1.06), indicator);
    add(L, box(0.18, 0.12, 0.02, 0, 0.78, 1.08), lambert('#eeeeea'));
    // Kufry boczne (aluminiowe) i centralny.
    for (const s of [-1, 1]) {
      add(L, box(0.18, 0.4, 0.5, s * 0.36, 0.78, 0.68), alu);
      add(L, box(0.2, 0.05, 0.52, s * 0.36, 0.98, 0.68), black);
    }
    add(L, box(0.4, 0.32, 0.36, 0, 1.24, 0.9), alu);
    add(L, box(0.42, 0.04, 0.38, 0, 1.4, 0.9), black);
    // Wydech: kolektor pod silnikiem i wysoko poprowadzony tłumik po prawej.
    add(L, box(0.05, 0.05, 0.6, 0.12, 0.3, 0.2), metal);
    add(L, new THREE.CylinderGeometry(0.06, 0.07, 0.42, 8).rotateX(Math.PI / 2 - 0.25).translate(0.2, 0.74, 0.58), metal);
    add(L, new THREE.CylinderGeometry(0.04, 0.04, 0.02, 8).rotateX(Math.PI / 2 - 0.25).translate(0.2, 0.79, 0.79), black);

    // Motocyklista: postawa wyprostowana (ADV), nogi na podnóżkach, ręce na szerokiej kierownicy.
    for (const s of [-1, 1]) {
      add(L, box(0.14, 0.14, 0.42, s * 0.19, 1.02, 0.06).rotateX(0.12), pants);
      add(L, box(0.13, 0.44, 0.13, s * 0.21, 0.72, -0.08).rotateX(0.32), pants);
      add(L, box(0.13, 0.32, 0.18, s * 0.21, 0.48, -0.08), boots);
      add(L, box(0.11, 0.11, 0.44, s * 0.27, 1.38, -0.2).rotateX(-0.55), jacket);
      add(L, box(0.1, 0.08, 0.1, s * 0.34, 1.24, -0.42), boots);
    }
    const torso = add(L, box(0.46, 0.62, 0.3, 0, 0, 0), jacket);
    torso.position.set(0, 1.4, 0.06);
    torso.rotation.x = -0.18;
    add(L, box(0.34, 0.1, 0.24, 0, 1.12, 0.12), pants);
    const helm = add(L, new THREE.IcosahedronGeometry(0.17, 1), helmet);
    helm.position.set(0, 1.86, -0.04);
    // Daszek i szyba kasku.
    add(L, box(0.24, 0.02, 0.16, 0, 1.97, -0.2).rotateX(-0.25), accent);
    add(L, box(0.2, 0.1, 0.04, 0, 1.86, -0.2), black);

    // Przód skręca razem: widelec USD (złote goleni), dziób błotnika, owiewka, szyba, lampy, kierownica z handbarami.
    this.fork.position.set(0, 0, -0.62);
    const rake = 0.45;
    for (const s of [-1, 1]) {
      add(this.fork, box(0.06, 0.62, 0.06, s * 0.11, 0.72, -0.02).rotateX(rake), dark);
      add(this.fork, box(0.05, 0.34, 0.05, s * 0.11, 0.42, -0.14).rotateX(rake), gold);
    }
    add(this.fork, box(0.2, 0.03, 0.42, 0, 0.94, -0.36).rotateX(-0.25), paint);
    add(this.fork, box(0.38, 0.3, 0.14, 0, 1.12, -0.18).rotateX(0.35), paint);
    for (const s of [-1, 1]) add(this.fork, box(0.08, 0.07, 0.03, s * 0.06, 1.12, -0.26), head);
    add(this.fork, box(0.34, 0.36, 0.02, 0, 1.4, -0.08).rotateX(0.5), glass);
    add(this.fork, box(0.04, 0.04, 0.04, -0.22, 1.08, -0.18), indicator);
    add(this.fork, box(0.04, 0.04, 0.04, 0.22, 1.08, -0.18), indicator);
    add(this.fork, box(0.76, 0.03, 0.03, 0, 1.24, 0.1), black);
    for (const s of [-1, 1]) {
      add(this.fork, box(0.1, 0.06, 0.12, s * 0.38, 1.25, 0.04), black);
      add(this.fork, box(0.02, 0.18, 0.02, s * 0.3, 1.34, 0.08), black);
      add(this.fork, box(0.1, 0.03, 0.06, s * 0.3, 1.44, 0.08), black);
    }
    const front = spokedWheel(0.36, 0.09, { tyre, rim: metal, hub: alu });
    front.position.set(0, 0.36, FRONT + 0.62);
    this.fork.add(front);
    L.add(this.fork);
    const rear = spokedWheel(0.34, 0.15, { tyre, rim: metal, hub: alu });
    rear.position.set(0, 0.34, REAR);
    L.add(rear);
    this.wheels.push({ mesh: front, radius: 0.36 }, { mesh: rear, radius: 0.34 });
    // Tylny błotnik nad kołem.
    add(L, box(0.18, 0.03, 0.4, 0, 0.74, 0.98).rotateX(-0.4), black);

    this.root.add(L);
    this.root.add(shadow(1.0, 2.6));
  }

  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void {
    this.root.position.set(car.x - ox, car.y, car.z - oz);
    this.root.rotation.set(car.pitch, car.yaw, 0);
    this.lean.rotation.z = car.lean;
    const bump = SURFACES[car.surface].bump * Math.min(1, Math.abs(car.speed) / 8);
    this.lean.position.y = bump * 0.02 * Math.sin(car.distance * 3.1);
    this.spin = (this.spin + car.speed * dt) % 1e4;
    for (const w of this.wheels) w.mesh.rotation.x = -(this.spin / w.radius) % (Math.PI * 2);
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
    // Detale ciągnika: grill, osłona przeciwsłoneczna, lusterka, kominy wydechowe, zbiorniki paliwa, stopnie.
    const chrome = lambert('#b9bec2');
    add(this.tractor, box(1.3, 0.7, 0.04, 0, 1.55, -3.31), dark);
    for (const y of [1.3, 1.45, 1.6, 1.75]) add(this.tractor, box(1.24, 0.04, 0.03, 0, y, -3.34), chrome);
    add(this.tractor, box(2.4, 0.12, 0.35, 0, 3.12, -3.2), cabPaint);
    add(this.tractor, box(2.5, 0.5, 0.05, 0, 3.0, -1.0), stripe);
    for (const x of [-1, 1]) {
      add(this.tractor, box(0.3, 0.05, 0.05, x * 1.38, 2.3, -3.0), dark);
      add(this.tractor, box(0.08, 0.5, 0.2, x * 1.55, 2.3, -3.0), dark);
      add(this.tractor, new THREE.CylinderGeometry(0.08, 0.08, 1.6, 8).translate(x * 1.1, 3.1, -0.95), chrome);
      add(this.tractor, new THREE.CylinderGeometry(0.28, 0.28, 1.0, 10).rotateX(Math.PI / 2).translate(x * 1.1, 0.75, -0.3), chrome);
      add(this.tractor, box(0.3, 0.06, 0.4, x * 1.2, 0.5, -2.95), dark);
      add(this.tractor, box(0.3, 0.06, 0.4, x * 1.2, 0.85, -2.95), dark);
    }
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
    // Naczepa: osłony boczne, belki ramy na burcie, drzwi z zamkami na tyle, podpory.
    for (const x of [-1, 1]) {
      add(this.trailer, box(0.05, 0.25, 6.5, x * 1.15, 0.85, -6.0), stripe);
      for (const z of [-10.5, -7.5, -4.5, -1.5]) add(this.trailer, box(0.03, 2.6, 0.08, x * 1.265, 2.65, z), lambert('#b8b2a4'));
      add(this.trailer, box(0.12, 0.9, 0.12, x * 0.9, 0.55, -7.6), dark);
    }
    add(this.trailer, box(0.03, 2.6, 0.03, 0, 2.65, 2.01), dark);
    for (const x of [-0.6, -0.3, 0.3, 0.6]) add(this.trailer, box(0.04, 2.4, 0.04, x, 2.65, 2.02), lambert('#9aa0a4'));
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
