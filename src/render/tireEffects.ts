import * as THREE from 'three';
import { SURFACES, type SurfaceKind } from '../vehicle/specs';
import { forwardOf, type Vehicle } from '../vehicle/vehicle';

/**
 * Dym spod opon (poślizg, ręczny, buksowanie) i kurz spod kół na drodze
 * gruntowej i trawie. Każde koło emituje osobno, zależnie od własnego poślizgu,
 * obciążenia i nawierzchni (Vehicle.wheelViews): dymi to koło, które buksuje,
 * blokuje się albo ślizga bokiem. Miękkie, okrągłe cząstki (THREE.Points z własnym
 * shaderem: rozmiar w metrach, przezroczystość i kolor na cząstkę, mgła sceny).
 * To tylko efekt wizualny: losowość nie wpływa na świat.
 */

const MAX = 2600;
/** Najwięcej kół, które mogą emitować jednocześnie (wystarczy na każdy pojazd z gry). */
const MAX_WHEELS = 8;
/** Cząstek na sekundę z koła ślizgającego się z pełną siłą: dym na asfalcie, kurz na gruncie. */
const SMOKE_RATE = 85;
const SLIP_DUST_RATE = 70;
/** Kurz z koła toczącego się po gruncie przy dużej prędkości (cząstek na sekundę). */
const ROLL_DUST_RATE = 16;

interface Kind {
  life: [number, number];
  size: [number, number];
  alpha: number;
  rise: [number, number];
  /** Jaka część prędkości pojazdu przechodzi na cząstkę. */
  carry: number;
}

const SMOKE: Kind = { life: [1.3, 2.6], size: [0.9, 4.6], alpha: 0.36, rise: [0.5, 1.3], carry: 0.3 };
const DUST: Kind = { life: [1, 2.2], size: [0.9, 4], alpha: 0.5, rise: [0.3, 0.9], carry: 0.1 };

const SMOKE_TINT: [number, number, number] = [0.9, 0.9, 0.88];
const DIRT_TINT: [number, number, number] = [0.66, 0.55, 0.4];
const GRASS_TINT: [number, number, number] = [0.6, 0.57, 0.44];

const vertexShader = /* glsl */ `
  attribute float size;
  attribute float alpha;
  attribute vec3 tint;
  uniform float scale;
  varying float vAlpha;
  varying vec3 vTint;
  #include <fog_pars_vertex>
  void main() {
    vAlpha = alpha;
    vTint = tint;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * scale / max(0.1, -mvPosition.z);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform float light;
  varying float vAlpha;
  varying vec3 vTint;
  #include <fog_pars_fragment>
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c) * 4.0;
    if (d > 1.0) discard;
    gl_FragColor = vec4(vTint * light, vAlpha * (1.0 - d) * (1.0 - d));
    #include <fog_fragment>
  }
`;

/** Bryzgi z kałuży: mętna woda. */
const SPLASH_TINT: [number, number, number] = [0.62, 0.64, 0.6];

function dustTint(surface: SurfaceKind): [number, number, number] {
  return surface === 'grass' ? GRASS_TINT : surface === 'puddle' ? SPLASH_TINT : DIRT_TINT;
}

export class TireEffects {
  readonly points: THREE.Points;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  /** Stan cząstek we współrzędnych świata (double), niezależnie od floating origin. */
  private readonly px = new Float64Array(MAX);
  private readonly py = new Float64Array(MAX);
  private readonly pz = new Float64Array(MAX);
  private readonly vx = new Float32Array(MAX);
  private readonly vy = new Float32Array(MAX);
  private readonly vz = new Float32Array(MAX);
  private readonly age = new Float32Array(MAX);
  private readonly life = new Float32Array(MAX);
  private readonly s0 = new Float32Array(MAX);
  private readonly s1 = new Float32Array(MAX);
  private readonly a0 = new Float32Array(MAX);
  private readonly position = new Float32Array(MAX * 3);
  private readonly size = new Float32Array(MAX);
  private readonly alpha = new Float32Array(MAX);
  private readonly tint = new Float32Array(MAX * 3);
  private next = 0;
  /** Ułamek cząstki, którego koło jeszcze nie wyemitowało (osobno na każde koło). */
  private readonly smokeDebt = new Float32Array(MAX_WHEELS);
  private readonly dustDebt = new Float32Array(MAX_WHEELS);

  constructor() {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('tint', new THREE.BufferAttribute(this.tint, 3).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { scale: { value: 800 }, light: { value: 1 } }]),
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    // Cząstki są rozrzucone wokół pojazdu; bez liczenia granic przy każdej klatce.
    this.points.frustumCulled = false;
    this.life.fill(0);
  }

  /** Czyści wszystkie cząstki (np. po teleporcie). */
  clear(): void {
    this.life.fill(0);
    this.alpha.fill(0);
  }

  /**
   * Klatka: emisja spod kół pojazdu (gdy jedzie) i ruch cząstek.
   * scale: wysokość bufora rysowania / (2·tg(fov/2)); light: jasność sceny 0–1.
   */
  update(dt: number, car: Vehicle | null, originX: number, originZ: number, scale: number, light: number): void {
    this.material.uniforms.scale!.value = scale;
    this.material.uniforms.light!.value = light;
    if (car && dt > 0) this.emit(dt, car);
    for (let i = 0; i < MAX; i++) {
      if (this.life[i]! <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      const age = (this.age[i] = this.age[i]! + dt);
      const t = age / this.life[i]!;
      if (t >= 1) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        continue;
      }
      // Opór powietrza: cząstka szybko zwalnia, potem dryfuje do góry.
      const drag = Math.max(0, 1 - dt * 2.2);
      this.vx[i] = this.vx[i]! * drag;
      this.vz[i] = this.vz[i]! * drag;
      this.vy[i] = this.vy[i]! * Math.max(0, 1 - dt * 0.6);
      this.px[i] = this.px[i]! + this.vx[i]! * dt;
      this.py[i] = this.py[i]! + this.vy[i]! * dt;
      this.pz[i] = this.pz[i]! + this.vz[i]! * dt;
      this.size[i] = this.s0[i]! + (this.s1[i]! - this.s0[i]!) * Math.sqrt(t);
      // Szybkie pojawienie się i powolne zanikanie.
      this.alpha[i] = this.a0[i]! * Math.min(1, t * 8) * (1 - t);
    }
    for (let i = 0; i < MAX; i++) {
      this.position[i * 3] = this.px[i]! - originX;
      this.position[i * 3 + 1] = this.py[i]!;
      this.position[i * 3 + 2] = this.pz[i]! - originZ;
    }
    for (const name of ['position', 'size', 'alpha', 'tint']) this.geometry.getAttribute(name).needsUpdate = true;
  }

  private emit(dt: number, car: Vehicle): void {
    const f = forwardOf(car.yaw);
    const speed = Math.abs(car.speed);
    const views = car.wheelViews;
    for (let i = 0; i < views.length && i < MAX_WHEELS; i++) {
      const w = views[i]!;
      if (!w.grounded) {
        this.smokeDebt[i] = 0;
        this.dustDebt[i] = 0;
        continue;
      }
      const dust = SURFACES[w.surface].dust;
      const slip = w.kind === 0 ? 0 : w.slip;
      // Dym tylko na twardej nawierzchni; na gruncie poślizg wzbija kurz. Zablokowane koło dymi najgęściej.
      if (w.surface === 'asphalt') this.smokeDebt[i]! += slip ** 1.2 * SMOKE_RATE * (w.kind === -1 ? 1.25 : 1) * dt;
      else if (dust > 0 && (speed > 2.5 || slip > 0.2)) {
        const rolling = Math.min(1, speed / 16) * ROLL_DUST_RATE;
        this.dustDebt[i]! += dust * (rolling + slip * SLIP_DUST_RATE) * Math.min(1, w.load) * dt;
      }
      if (this.smokeDebt[i]! < 1 && this.dustDebt[i]! < 1) continue;
      // Buksujące koło wyrzuca dym do tyłu; koło ślizgające się bokiem i blokujące niesie go razem z poślizgiem.
      const kick = w.kind === 1 ? Math.min(5, Math.abs(w.rim - car.speed) * 0.12) : 0;
      const vx = w.vx - f.x * kick;
      const vz = w.vz - f.z * kick;
      while (this.smokeDebt[i]! >= 1) {
        this.smokeDebt[i]! -= 1;
        this.spawn(SMOKE, SMOKE_TINT, w.x, w.y + 0.2, w.z, vx, vz, Math.max(0.4, slip));
      }
      while (this.dustDebt[i]! >= 1) {
        this.dustDebt[i]! -= 1;
        this.spawn(DUST, dustTint(w.surface), w.x, w.y + 0.3, w.z, vx, vz, 0.5 + 0.5 * Math.min(1, Math.max(slip, speed / 20)));
      }
    }
  }

  private spawn(k: Kind, tint: [number, number, number], x: number, y: number, z: number, wvx: number, wvz: number, strength: number): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    const r = (a: number, b: number) => a + (b - a) * Math.random();
    this.px[i] = x + r(-0.3, 0.3);
    this.py[i] = y;
    this.pz[i] = z + r(-0.3, 0.3);
    this.vx[i] = wvx * k.carry + r(-0.8, 0.8);
    this.vy[i] = r(k.rise[0], k.rise[1]);
    this.vz[i] = wvz * k.carry + r(-0.8, 0.8);
    this.age[i] = 0;
    this.life[i] = r(k.life[0], k.life[1]);
    this.s0[i] = k.size[0] * r(0.8, 1.2);
    this.s1[i] = k.size[1] * r(0.8, 1.2) * (0.6 + 0.4 * strength);
    this.a0[i] = k.alpha * strength;
    const shade = r(0.92, 1.05);
    this.tint[i * 3] = tint[0] * shade;
    this.tint[i * 3 + 1] = tint[1] * shade;
    this.tint[i * 3 + 2] = tint[2] * shade;
  }
}
