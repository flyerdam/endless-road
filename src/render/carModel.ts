import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import { surfaceFor } from '../vehicle/specs';

/**
 * Low-poly pojazdy czterokołowe: auto osobowe i terenówka. Wspólna baza
 * (koła, przechył nadwozia, światła stopu, cień), a bryłę i detale
 * (nadkola, słupki, lusterka, tablice, kierunkowskazy, felgi ze szprychami,
 * kierownica widoczna z kabiny) składa osobna funkcja dla każdego modelu.
 *
 * Układ: środek między osiami na ziemi, przód w −z, x w prawo.
 * Profile boczne zapisujemy jako (u: do przodu, v: w górę), więc punkt (u, v) leży w z = −u, y = v.
 */

type P = [number, number];

const lambert = (color: THREE.ColorRepresentation) => new THREE.MeshLambertMaterial({ color, flatShading: true });

/** Bryła z profilu bocznego wytłoczonego na szerokość. */
function sideProfile(points: P[], width: number): THREE.BufferGeometry {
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

/** Belka między dwoma punktami profilu (słupek, rama szyby) na wysokości bocznej x. */
function beam(a: P, b: P, x: number, thick: number, wide: number): THREE.BufferGeometry {
  const dz = -(b[0] - a[0]);
  const dy = b[1] - a[1];
  const len = Math.hypot(dz, dy);
  return new THREE.BoxGeometry(wide, thick, len)
    .rotateX(Math.atan2(-dy, dz))
    .translate(x, (a[1] + b[1]) / 2, -(a[0] + b[0]) / 2);
}

/**
 * Dolna krawędź nadwozia od tyłu do przodu z wycięciami nadkoli
 * (łuki o promieniu r wokół osi kół na wysokości hub).
 */
function underside(rear: number, front: number, bottom: number, axles: number[], hub: number, r: number): P[] {
  const pts: P[] = [[rear, bottom]];
  const d = Math.asin(Math.min(1, Math.max(-1, (hub - bottom) / r)));
  for (const c of [...axles].sort((p, q) => p - q)) {
    const steps = 9;
    for (let i = 0; i <= steps; i++) {
      const a = Math.PI + d - ((Math.PI + 2 * d) * i) / steps;
      pts.push([c + r * Math.cos(a), hub + r * Math.sin(a)]);
    }
  }
  pts.push([front, bottom]);
  return pts;
}

/** Koło: opona, ciemna tarcza felgi, srebrne szprychy i kołpak (obracają się razem z oponą). */
function wheelMesh(radius: number, width: number, mats: Mats, spokes: number, rimShare = 0.62): THREE.Mesh {
  const tyre = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 14).rotateZ(Math.PI / 2), mats.tyre);
  // Bieżnik: lekko szerszy, ciemniejszy pierścień w środku opony.
  tyre.add(new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.01, radius * 1.01, width * 0.6, 14, 1, true).rotateZ(Math.PI / 2), mats.tread));
  const rim = radius * rimShare;
  tyre.add(new THREE.Mesh(new THREE.CylinderGeometry(rim, rim, width + 0.01, 14).rotateZ(Math.PI / 2), mats.rimDark));
  for (let k = 0; k < spokes; k++) {
    tyre.add(new THREE.Mesh(box(width + 0.03, 0.065, rim * 0.95, 0, 0, rim * 0.5).rotateX((k * Math.PI * 2) / spokes), mats.rim));
  }
  tyre.add(new THREE.Mesh(new THREE.CylinderGeometry(rim * 0.28, rim * 0.28, width + 0.05, 8).rotateZ(Math.PI / 2), mats.rim));
  return tyre;
}

interface Mats {
  paint: THREE.Material;
  glass: THREE.Material;
  dark: THREE.Material;
  trim: THREE.Material;
  chrome: THREE.Material;
  tyre: THREE.Material;
  tread: THREE.Material;
  rim: THREE.Material;
  rimDark: THREE.Material;
  head: THREE.Material;
  indicator: THREE.Material;
  plate: THREE.Material;
  tail: THREE.MeshBasicMaterial;
  interior: THREE.Material;
}

function materials(paint: THREE.ColorRepresentation): Mats {
  return {
    paint: lambert(paint),
    glass: lambert('#2c3d48'),
    dark: lambert('#2a2b2d'),
    trim: lambert('#3a3c3f'),
    chrome: lambert('#b9bec2'),
    tyre: lambert('#1f1f21'),
    tread: lambert('#161617'),
    rim: lambert('#aab0b4'),
    rimDark: lambert('#45484b'),
    head: new THREE.MeshBasicMaterial({ color: '#fff4d6' }),
    indicator: new THREE.MeshBasicMaterial({ color: '#e8922e' }),
    plate: lambert('#eeeeea'),
    tail: new THREE.MeshBasicMaterial({ color: '#8e1f22' }),
    interior: lambert('#34363a'),
  };
}

let shadowTex: THREE.Texture | null = null;
/** Miękki cień pod autem: prostokąt z rozmytymi brzegami. */
function shadowMesh(w: number, l: number): THREE.Mesh {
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
    shadowTex.colorSpace = THREE.SRGBColorSpace;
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

interface Layout {
  /** Osie (z) i rozstaw kół (x środka opony). */
  axles: [number, number];
  wheelX: number;
  radius: number;
  tyreWidth: number;
  spokes: number;
  rimShare?: number;
  shadow: [number, number];
  /** Jak mocno nadwozie buja się na nierównościach (zawieszenie). */
  softness: number;
}

/** Wspólna część modeli czterokołowych: koła, przechył nadwozia, światła stopu. */
abstract class FourWheeler {
  readonly root = new THREE.Group();
  protected readonly body = new THREE.Group();
  protected readonly mats: Mats;
  private readonly wheels: THREE.Mesh[] = [];
  private readonly frontPivots: THREE.Group[] = [];
  private spin = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;

  constructor(
    paint: THREE.ColorRepresentation,
    private readonly layout: Layout,
  ) {
    this.root.rotation.order = 'YXZ';
    this.mats = materials(paint);
    this.root.add(this.body);
    const [front, rear] = layout.axles;
    for (const z of [front, rear]) {
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(side * layout.wheelX, layout.radius, z);
        const w = wheelMesh(layout.radius, layout.tyreWidth, this.mats, layout.spokes, layout.rimShare);
        pivot.add(w);
        this.wheels.push(w);
        if (z === front) this.frontPivots.push(pivot);
        this.root.add(pivot);
      }
    }
    this.root.add(shadowMesh(layout.shadow[0], layout.shadow[1]));
  }

  protected add(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    this.body.add(mesh);
    return mesh;
  }

  /** Para elementów symetrycznych względem osi auta (x i −x). */
  protected pair(make: (side: number) => THREE.BufferGeometry, material: THREE.Material): void {
    this.add(make(-1), material);
    this.add(make(1), material);
  }

  /** Kierownica przed kierowcą (widać ją z kabiny). */
  protected steeringWheel(x: number, y: number, z: number, tilt: number): void {
    const g = new THREE.TorusGeometry(0.17, 0.022, 5, 14).rotateX(tilt).translate(x, y, z);
    this.add(g, this.mats.dark);
    this.add(box(0.05, 0.05, 0.3, x, y - 0.04, z + 0.08), this.mats.dark);
  }

  /** Ustawia model według stanu pojazdu; (ox, oz) to floating origin. */
  update(car: Vehicle, ox: number, oz: number, dt: number, braking: boolean): void {
    this.root.position.set(car.x - ox, car.y, car.z - oz);
    this.root.rotation.set(car.pitch, car.yaw, car.roll);

    // Przechył nadwozia: przy przyspieszaniu przód się unosi, w zakręcie nadwozie wychyla się na zewnątrz.
    const soft = this.layout.softness;
    const k = 1 - Math.exp(-dt * 6);
    const targetPitch = THREE.MathUtils.clamp(car.longAccel * 0.005 * soft, -0.05, 0.04);
    const targetRoll = THREE.MathUtils.clamp(-car.latAccel * 0.008 * soft, -0.07, 0.07);
    this.bodyPitch += (targetPitch - this.bodyPitch) * k;
    this.bodyRoll += (targetRoll - this.bodyRoll) * k;

    // Nierówności nawierzchni: drobne podskoki zależne od przebytej drogi.
    const bump = surfaceFor(car.spec, car.surface).bump * Math.min(1, Math.abs(car.speed) / 8) * soft;
    const d = car.distance;
    const lift = bump * (0.025 * Math.sin(d * 2.3) + 0.015 * Math.sin(d * 5.7 + 1));
    const wobble = bump * 0.012 * Math.sin(d * 1.7 + 0.5);

    this.body.position.y = lift;
    this.body.rotation.set(this.bodyPitch, 0, this.bodyRoll + wobble);

    this.spin = (this.spin + (car.speed * dt) / this.layout.radius) % (Math.PI * 2);
    for (const w of this.wheels) w.rotation.x = -this.spin;
    for (const p of this.frontPivots) p.rotation.y = car.wheelAngle;

    this.mats.tail.color.set(braking ? '#ff3b30' : '#8e1f22');
  }
}

/** Auto osobowe: sedan z wyciętymi nadkolami, słupkami, lusterkami i tablicami. */
export class CarModel extends FourWheeler {
  constructor() {
    const R = 0.34;
    super('#d0623f', { axles: [-1.35, 1.35], wheelX: 0.8, radius: R, tyreWidth: 0.24, spokes: 5, shadow: [2.3, 4.9], softness: 1 });
    const m = this.mats;
    const W = 1.84;
    const hw = W / 2;

    // Nadwozie: maska opada do przodu, bagażnik lekko do tyłu; nadkola wycięte nad kołami.
    this.add(
      sideProfile(
        [
          ...underside(-2.2, 2.2, 0.3, [-1.35, 1.35], R, R + 0.08),
          [2.22, 0.66],
          [2.05, 0.84],
          [0.95, 0.97],
          [-1.7, 0.99],
          [-2.18, 0.9],
          [-2.24, 0.62],
        ],
        W,
      ),
      m.paint,
    );
    // Podszybie wnęk kół: między kołami, żeby przez nadkola nie było widać na wylot.
    for (const z of [-1.35, 1.35]) this.add(box(2 * (0.8 - 0.12) - 0.02, 0.36, 0.8, 0, R + 0.14, z), m.dark);
    // Progi pod drzwiami.
    this.pair((s) => box(0.06, 0.1, 1.7, s * (hw - 0.02), 0.33, 0), m.trim);

    // Kabina: szyby i słupki (A, B, C) w kolorze nadwozia, dach.
    const cab: P[] = [
      [0.95, 0.96],
      [0.25, 1.42],
      [-1.05, 1.42],
      [-1.62, 0.96],
    ];
    this.add(sideProfile(cab, 1.62), m.glass);
    this.add(box(1.6, 0.06, 1.36, 0, 1.44, 0.4), m.paint);
    const px = 0.805;
    this.pair((s) => beam(cab[0]!, cab[1]!, s * px, 0.09, 0.05), m.paint);
    this.pair((s) => beam(cab[2]!, cab[3]!, s * px, 0.16, 0.05), m.paint);
    this.pair((s) => box(0.05, 0.46, 0.1, s * px, 1.19, 0.32), m.paint);
    // Uszczelki ramy szyb i listwa pod szybami.
    this.pair((s) => beam([0.95, 0.975], [-1.62, 0.975], s * (hw - 0.01), 0.04, 0.03), m.trim);
    // Antena na dachu.
    this.add(box(0.02, 0.28, 0.02, 0.3, 1.6, 1.0).rotateX(0.5), m.dark);

    // Szczeliny drzwi i klamki.
    for (const u of [0.9, -0.32, -1.5]) this.pair((s) => box(0.012, 0.56, 0.02, s * (hw + 0.002), 0.66, -u), m.dark);
    for (const u of [0.15, -1.0]) this.pair((s) => box(0.03, 0.04, 0.16, s * (hw + 0.01), 0.84, -u), m.trim);
    // Lusterka na wysokości słupka A.
    this.pair((s) => box(0.16, 0.04, 0.05, s * (hw + 0.06), 1.0, -0.85), m.dark);
    this.pair((s) => box(0.08, 0.12, 0.16, s * (hw + 0.14), 1.04, -0.85), m.paint);

    // Przód: zderzak, grill z listwami, reflektory w chromowej oprawie, kierunkowskazy, tablica.
    this.add(box(1.92, 0.2, 0.18, 0, 0.38, -2.2), m.dark);
    this.add(box(0.8, 0.18, 0.04, 0, 0.62, -2.215), m.dark);
    for (const y of [0.58, 0.64, 0.7]) this.add(box(0.76, 0.015, 0.02, 0, y, -2.24), m.chrome);
    this.pair((s) => box(0.42, 0.15, 0.03, s * 0.64, 0.66, -2.212), m.chrome);
    this.pair((s) => box(0.36, 0.11, 0.04, s * 0.64, 0.66, -2.22), m.head);
    this.pair((s) => box(0.1, 0.08, 0.04, s * 0.88, 0.6, -2.205), m.indicator);
    this.add(box(0.52, 0.12, 0.02, 0, 0.4, -2.3), m.plate);
    this.add(box(0.06, 0.12, 0.022, -0.23, 0.4, -2.3), lambert('#2b4fa0'));

    // Tył: zderzak, lampy (stop i kierunkowskazy), tablica, rura wydechowa.
    this.add(box(1.92, 0.2, 0.18, 0, 0.38, 2.22), m.dark);
    this.pair((s) => box(0.42, 0.14, 0.04, s * 0.6, 0.76, 2.2), m.tail);
    this.pair((s) => box(0.12, 0.14, 0.04, s * 0.86, 0.76, 2.19), m.indicator);
    this.add(box(0.52, 0.12, 0.02, 0, 0.6, 2.25), m.plate);
    this.add(new THREE.CylinderGeometry(0.04, 0.04, 0.2, 6).rotateX(Math.PI / 2).translate(-0.55, 0.27, 2.25), m.chrome);

    // Wnętrze: deska rozdzielcza (z zewnątrz jej nie widać, z kabiny zasłania wnętrze nadwozia) i kierownica.
    this.add(box(1.7, 0.62, 0.5, 0, 0.64, -0.75), m.interior);
    this.add(box(0.5, 0.08, 0.06, -0.38, 0.93, -0.66), m.dark);
    this.steeringWheel(-0.38, 0.8, -0.46, -0.45);
  }
}

/** Terenówka: wysoka, kanciasta, duże koła z poszerzeniami, bagażnik dachowy, koło zapasowe, orurowanie. */
export class OffroadModel extends FourWheeler {
  constructor() {
    const R = 0.44;
    super('#56704a', { axles: [-1.3, 1.3], wheelX: 0.85, radius: R, tyreWidth: 0.34, spokes: 6, rimShare: 0.55, shadow: [2.5, 5], softness: 1.5 });
    const m = this.mats;
    const W = 1.9;
    const hw = W / 2;
    const bottom = 0.52;

    // Nadwozie: prawie pionowy przód i tył, płaska maska.
    this.add(
      sideProfile(
        [
          ...underside(-2.05, 2.1, bottom, [-1.3, 1.3], R, R + 0.12),
          [2.14, 1.0],
          [2.06, 1.17],
          [1.1, 1.22],
          [-2.0, 1.22],
          [-2.08, 0.6],
        ],
        W,
      ),
      m.paint,
    );
    for (const z of [-1.3, 1.3]) this.add(box(2 * (0.85 - 0.17) - 0.02, 0.4, 1.0, 0, R + 0.2, z), m.dark);
    // Poszerzenia nadkoli (czarny plastik) nad kołami.
    for (const c of [-1.3, 1.3]) {
      const arch: P[] = [];
      const r1 = R + 0.12;
      const r2 = R + 0.24;
      for (let i = 0; i <= 8; i++) arch.push([c + r1 * Math.cos((Math.PI * i) / 8), R + r1 * Math.sin((Math.PI * i) / 8)]);
      for (let i = 8; i >= 0; i--) arch.push([c + r2 * Math.cos((Math.PI * i) / 8), R + r2 * Math.sin((Math.PI * i) / 8)]);
      this.pair((s) => sideProfile(arch, 0.12).translate(s * (hw + 0.04), 0, 0), m.dark);
    }
    // Stopnie boczne.
    this.pair((s) => box(0.22, 0.05, 1.3, s * (hw + 0.06), 0.5, 0), m.dark);

    // Kabina: wysoka, kanciasta szyba przednia, pionowe boki i tył.
    const cab: P[] = [
      [1.1, 1.2],
      [0.72, 1.86],
      [-1.92, 1.86],
      [-1.98, 1.2],
    ];
    this.add(sideProfile(cab, 1.78), m.glass);
    this.add(box(1.82, 0.07, 2.66, 0, 1.885, 0.6), m.paint);
    const px = 0.895;
    this.pair((s) => beam(cab[0]!, cab[1]!, s * px, 0.1, 0.05), m.paint);
    this.pair((s) => box(0.05, 0.66, 0.12, s * px, 1.53, 0.35), m.paint);
    this.pair((s) => box(0.05, 0.66, 0.12, s * px, 1.53, 1.3), m.paint);
    this.pair((s) => box(0.05, 0.66, 0.16, s * px, 1.53, 1.9), m.paint);
    this.add(box(1.82, 0.1, 0.07, 0, 1.25, 1.97), m.paint);
    // Bagażnik dachowy: relingi i poprzeczki.
    this.pair((s) => box(0.05, 0.05, 2.5, s * 0.82, 1.98, 0.6), m.dark);
    for (const z of [-0.5, 0.2, 0.9, 1.6]) this.add(box(1.7, 0.04, 0.05, 0, 2.02, z), m.dark);
    for (const z of [-0.5, 1.6]) this.pair((s) => box(0.05, 0.1, 0.05, s * 0.82, 1.94, z), m.dark);
    // Szczeliny drzwi, klamki, lusterka.
    for (const u of [1.05, -0.32, -1.3]) this.pair((s) => box(0.012, 0.66, 0.02, s * (hw + 0.002), 0.88, -u), m.dark);
    for (const u of [0.25, -0.95]) this.pair((s) => box(0.03, 0.045, 0.18, s * (hw + 0.01), 1.08, -u), m.trim);
    this.pair((s) => box(0.18, 0.04, 0.05, s * (hw + 0.07), 1.3, -1.0), m.dark);
    this.pair((s) => box(0.1, 0.18, 0.2, s * (hw + 0.17), 1.34, -1.0), m.dark);

    // Przód: stalowy zderzak, orurowanie, kratka z pionowymi szczelinami, okrągłe reflektory, halogeny.
    this.add(box(2.0, 0.24, 0.22, 0, 0.62, -2.18), m.dark);
    this.add(box(1.0, 0.36, 0.04, 0, 0.98, -2.15), m.dark);
    for (let i = -3; i <= 3; i++) this.add(box(0.05, 0.3, 0.03, i * 0.13, 0.98, -2.17), m.paint);
    this.pair((s) => new THREE.CylinderGeometry(0.13, 0.13, 0.04, 10).rotateX(Math.PI / 2).translate(s * 0.68, 0.98, -2.16), m.chrome);
    this.pair((s) => new THREE.CylinderGeometry(0.1, 0.1, 0.05, 10).rotateX(Math.PI / 2).translate(s * 0.68, 0.98, -2.17), m.head);
    this.pair((s) => box(0.1, 0.06, 0.04, s * 0.88, 0.86, -2.15), m.indicator);
    this.pair((s) => box(0.06, 0.5, 0.06, s * 0.45, 0.92, -2.36), m.dark);
    this.add(box(0.96, 0.06, 0.06, 0, 1.16, -2.36), m.dark);
    this.add(box(0.96, 0.06, 0.06, 0, 0.8, -2.36), m.dark);
    this.pair((s) => new THREE.CylinderGeometry(0.07, 0.07, 0.05, 8).rotateX(Math.PI / 2).translate(s * 0.62, 0.62, -2.31), m.head);
    this.add(box(0.52, 0.12, 0.02, 0, 0.62, -2.3), m.plate);
    this.add(box(0.06, 0.12, 0.022, -0.23, 0.62, -2.31), lambert('#2b4fa0'));
    // Lampy na dachu.
    for (const x of [-0.45, -0.15, 0.15, 0.45]) this.add(box(0.16, 0.1, 0.06, x, 2.06, -0.56), m.head);

    // Tył: zderzak, lampy, tablica, koło zapasowe na klapie.
    this.add(box(2.0, 0.22, 0.2, 0, 0.6, 2.06), m.dark);
    this.pair((s) => box(0.14, 0.3, 0.04, s * 0.86, 1.0, 2.07), m.tail);
    this.pair((s) => box(0.14, 0.1, 0.04, s * 0.86, 0.78, 2.07), m.indicator);
    this.add(box(0.52, 0.12, 0.02, 0, 0.6, 2.17), m.plate);
    const spare = wheelMesh(R, 0.3, m, 6, 0.55);
    spare.rotation.y = Math.PI / 2;
    spare.position.set(0, 1.1, 2.26);
    this.body.add(spare);
    this.add(new THREE.CylinderGeometry(0.045, 0.045, 0.24, 6).rotateX(Math.PI / 2).translate(0.62, 0.48, 2.1), m.chrome);

    // Wnętrze: deska i kierownica.
    this.add(box(1.8, 0.5, 0.5, 0, 1.0, -0.88), m.interior);
    this.add(box(0.5, 0.08, 0.06, -0.42, 1.2, -0.76), m.dark);
    this.steeringWheel(-0.42, 1.22, -0.62, -0.5);
  }
}

/**
 * Fastback w stylu amerykańskiego muscle cara: długa maska z wlotem powietrza, krótki kufer
 * z kaczym ogonem, dach opadający łagodnie aż do kufra, pasy przez środek, szeroki rozstaw.
 */
export class FastbackModel extends FourWheeler {
  constructor() {
    const R = 0.34;
    const A = 1.36;
    super('#1f3f73', { axles: [-A, A], wheelX: 0.82, radius: R, tyreWidth: 0.28, spokes: 5, rimShare: 0.66, shadow: [2.4, 5.1], softness: 0.8 });
    const m = this.mats;
    const stripe = lambert('#ecebe6');
    const W = 1.94;
    const hw = W / 2;

    // Nadwozie: nisko poprowadzony nos, maska wznosi się lekko do szyby, kufer kończy się podwiniętym spojlerem.
    const hood: P = [2.28, 0.8];
    const cowl: P = [0.72, 0.95];
    const deck: P = [-2.02, 0.93];
    const lip: P = [-2.34, 0.95];
    this.add(
      sideProfile(
        [...underside(-2.32, 2.3, 0.27, [-A, A], R, R + 0.07), [2.38, 0.42], [2.4, 0.66], hood, cowl, [-1.9, 0.93], deck, lip, [-2.4, 0.86], [-2.38, 0.42]],
        W,
      ),
      m.paint,
    );
    for (const z of [-A, A]) this.add(box(2 * (0.82 - 0.14) - 0.02, 0.36, 0.8, 0, R + 0.13, z), m.dark);
    // Progi i wlot powietrza w boku przed tylnym kołem.
    this.pair((s) => box(0.06, 0.1, 1.8, s * (hw - 0.02), 0.31, 0), m.dark);
    this.pair((s) => box(0.04, 0.12, 0.34, s * (hw + 0.005), 0.7, 0.72), m.dark);

    // Kabina: stroma szyba przednia, krótki dach i długa, płaska tylna szyba aż do kufra.
    const cab: P[] = [
      [0.72, 0.94],
      [0.02, 1.33],
      [-0.6, 1.33],
      [-1.9, 0.94],
    ];
    this.add(sideProfile(cab, 1.6), m.glass);
    this.add(box(1.58, 0.05, 0.64, 0, 1.345, 0.29), m.paint);
    const px = 0.795;
    this.pair((s) => beam(cab[0]!, cab[1]!, s * px, 0.08, 0.05), m.paint);
    // Szerokie słupki C fastbacka: od dachu po kufer, z boczną szybką przed nimi.
    this.pair((s) => beam(cab[2]!, cab[3]!, s * px, 0.22, 0.06), m.paint);
    this.pair((s) => box(0.05, 0.38, 0.08, s * px, 1.13, 0.22), m.paint);
    this.pair((s) => beam([0.72, 0.955], [-1.9, 0.955], s * (hw - 0.01), 0.04, 0.03), m.trim);

    // Pasy przez środek: maska, dach i kufer.
    for (const x of [-0.2, 0.2]) {
      this.add(beam([2.3, 0.802], hood, x, 0.012, 0.2), stripe);
      this.add(beam(hood, cowl, x, 0.012, 0.2), stripe);
      this.add(box(0.2, 0.012, 0.64, x, 1.375, 0.29), stripe);
      this.add(beam([-1.9, 0.937], lip, x, 0.012, 0.2), stripe);
    }
    // Wlot powietrza na masce.
    this.add(beam([1.6, 0.9], [1.0, 0.98], 0, 0.08, 0.5), m.paint);
    this.add(box(0.42, 0.06, 0.03, 0, 0.92, -1.62), m.dark);

    // Drzwi (jedne, długie), klamki, lusterka.
    for (const u of [0.95, -0.6]) this.pair((s) => box(0.012, 0.52, 0.02, s * (hw + 0.002), 0.64, -u), m.dark);
    this.pair((s) => box(0.03, 0.04, 0.14, s * (hw + 0.01), 0.82, 0.45), m.chrome);
    this.pair((s) => box(0.15, 0.04, 0.05, s * (hw + 0.06), 0.98, -0.62), m.dark);
    this.pair((s) => box(0.07, 0.1, 0.17, s * (hw + 0.13), 1.02, -0.62), m.paint);

    // Przód: szeroka czarna atrapa z reflektorami w narożnikach, dolny wlot i splitter.
    this.add(box(1.7, 0.24, 0.04, 0, 0.56, -2.37), m.dark);
    this.pair((s) => new THREE.CylinderGeometry(0.1, 0.1, 0.04, 10).rotateX(Math.PI / 2).translate(s * 0.62, 0.56, -2.39), m.chrome);
    this.pair((s) => new THREE.CylinderGeometry(0.08, 0.08, 0.05, 10).rotateX(Math.PI / 2).translate(s * 0.62, 0.56, -2.4), m.head);
    this.pair((s) => box(0.16, 0.04, 0.04, s * 0.88, 0.48, -2.37), m.indicator);
    this.add(box(1.86, 0.1, 0.12, 0, 0.36, -2.33), m.dark);
    this.add(box(1.9, 0.03, 0.2, 0, 0.29, -2.36), m.dark);
    this.add(box(0.52, 0.12, 0.02, 0, 0.42, -2.42), m.plate);
    this.add(box(0.06, 0.12, 0.022, -0.23, 0.42, -2.425), lambert('#2b4fa0'));

    // Tył: czarny pas z trzema pionowymi segmentami lamp po każdej stronie, tablica, dwie końcówki wydechu.
    this.add(box(1.8, 0.22, 0.03, 0, 0.74, 2.39), m.dark);
    for (const i of [0, 1, 2]) this.pair((s) => box(0.1, 0.17, 0.03, s * (0.5 + i * 0.13), 0.74, 2.405), m.tail);
    this.add(box(1.94, 0.18, 0.14, 0, 0.36, 2.34), m.dark);
    this.add(box(0.52, 0.12, 0.02, 0, 0.56, 2.41), m.plate);
    this.pair((s) => new THREE.CylinderGeometry(0.05, 0.05, 0.22, 8).rotateX(Math.PI / 2).translate(s * 0.6, 0.27, 2.36), m.chrome);

    // Wnętrze: deska i kierownica.
    this.add(box(1.72, 0.6, 0.5, 0, 0.62, -0.5), m.interior);
    this.add(box(0.5, 0.08, 0.06, -0.38, 0.9, -0.42), m.dark);
    this.steeringWheel(-0.38, 0.78, -0.22, -0.4);
  }
}
