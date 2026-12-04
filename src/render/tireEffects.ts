import * as THREE from 'three';
import { SURFACES } from '../vehicle/specs';
import { forwardOf, type Vehicle } from '../vehicle/vehicle';

/**
 * Dym spod opon (poślizg, ręczny, buksowanie) i kurz spod kół na drodze
 * gruntowej i trawie. Miękkie, okrągłe cząstki (THREE.Points z własnym
 * shaderem: rozmiar w metrach, przezroczystość i kolor na cząstkę, mgła sceny).
 * To tylko efekt wizualny: losowość nie wpływa na świat.
 */

const MAX = 700;

interface Kind {
  life: [number, number];
  size: [number, number];
  alpha: number;
  rise: [number, number];
  /** Jaka część prędkości pojazdu przechodzi na cząstkę. */
  carry: number;
}

const SMOKE: Kind = { life: [1.1, 2], size: [0.7, 3.4], alpha: 0.28, rise: [0.4, 1], carry: 0.25 };
const DUST: Kind = { life: [1, 2], size: [0.8, 3.6], alpha: 0.5, rise: [0.3, 0.9], carry: 0.1 };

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
  private smokeDebt = 0;
  private dustDebt = 0;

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
    const surf = SURFACES[car.surface];
    const v = Math.abs(car.speed);
    // Dym tylko na twardej nawierzchni; na gruncie poślizg wzbija kurz.
    const smokeRate = car.surface === 'asphalt' ? car.skid * 40 : 0;
    const dustRate = surf.dust * (Math.min(1, v / 16) * 40 + car.skid * 30) * (v > 2.5 || car.skid > 0.2 ? 1 : 0);
    this.smokeDebt += smokeRate * dt;
    this.dustDebt += dustRate * dt;
    if (this.smokeDebt < 1 && this.dustDebt < 1) return;
    const f = forwardOf(car.yaw);
    const rx = -f.z;
    const rz = f.x;
    const { wheelbase, track, wheels } = car.spec;
    const back = wheelbase / 2;
    const half = wheels === 2 ? 0 : track / 2;
    // Prędkość pojazdu w świecie (z poślizgiem bocznym).
    const wvx = f.x * car.speed + rx * car.side;
    const wvz = f.z * car.speed + rz * car.side;
    const tint = car.surface === 'grass' ? GRASS_TINT : DIRT_TINT;
    let wheel = 0;
    while (this.smokeDebt >= 1) {
      this.smokeDebt -= 1;
      const side = wheel++ % 2 === 0 ? 1 : -1;
      this.spawn(SMOKE, SMOKE_TINT, car.x - f.x * back + rx * half * side, car.y + 0.35, car.z - f.z * back + rz * half * side, wvx, wvz, Math.max(0.4, car.skid));
    }
    while (this.dustDebt >= 1) {
      this.dustDebt -= 1;
      const side = wheel++ % 2 === 0 ? 1 : -1;
      // Kurz głównie spod tylnych kół, część spod przednich.
      const along = Math.random() < 0.7 ? -back : back;
      this.spawn(DUST, tint, car.x + f.x * along + rx * half * side, car.y + 0.45, car.z + f.z * along + rz * half * side, wvx, wvz, 0.6 + 0.4 * Math.min(1, v / 20));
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
