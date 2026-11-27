import * as THREE from 'three';

/** Długość pełnej doby w sekundach gry. */
export const DAY_LENGTH = 20 * 60;

/** Stan oświetlenia dla danej pory dnia. */
export interface Lighting {
  /** Kierunek DO słońca (jednostkowy). */
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  /** Kolor nieba w zenicie i przy horyzoncie (horyzont = kolor mgły). */
  zenith: THREE.Color;
  horizon: THREE.Color;
  water: THREE.Color;
  /** 0 w dzień, 1 w pełni nocy: okna, latarnie, reflektory, gwiazdy. */
  night: number;
}

interface Key {
  t: number;
  zenith: string;
  horizon: string;
  sun: string;
  sunI: number;
  hemiSky: string;
  hemiGround: string;
  hemiI: number;
  water: string;
  night: number;
}

// Klucze doby: 0 = północ, 0.25 = świt, 0.5 = południe, 0.75 = zmierzch.
const KEYS: Key[] = [
  { t: 0, zenith: '#060b18', horizon: '#141d30', sun: '#7d8fc0', sunI: 0.12, hemiSky: '#3a4a70', hemiGround: '#151820', hemiI: 0.35, water: '#0e1a28', night: 1 },
  { t: 0.2, zenith: '#0b1428', horizon: '#26304a', sun: '#8090c0', sunI: 0.15, hemiSky: '#46557a', hemiGround: '#1a1c22', hemiI: 0.4, water: '#13202e', night: 0.95 },
  { t: 0.255, zenith: '#3f5a86', horizon: '#f0a070', sun: '#ffb27a', sunI: 1.0, hemiSky: '#9fb1cc', hemiGround: '#4a4436', hemiI: 0.8, water: '#3c6680', night: 0.35 },
  { t: 0.32, zenith: '#6f9cc8', horizon: '#c4d6e0', sun: '#fff0d8', sunI: 2.0, hemiSky: '#d6e8f2', hemiGround: '#5b5a3c', hemiI: 1.05, water: '#4c88a2', night: 0 },
  { t: 0.5, zenith: '#6fa0cc', horizon: '#a9c8d8', sun: '#fff1d6', sunI: 2.2, hemiSky: '#dfeef5', hemiGround: '#5b5a3c', hemiI: 1.1, water: '#4f8fa8', night: 0 },
  { t: 0.68, zenith: '#6b94c0', horizon: '#c9d3d8', sun: '#ffe6c0', sunI: 2.0, hemiSky: '#d8e2ea', hemiGround: '#5b5a3c', hemiI: 1.0, water: '#4c86a0', night: 0 },
  { t: 0.745, zenith: '#46598a', horizon: '#f08a5a', sun: '#ff9a5a', sunI: 1.0, hemiSky: '#a49cb8', hemiGround: '#4a3e34', hemiI: 0.75, water: '#3b5a76', night: 0.35 },
  { t: 0.8, zenith: '#0e1730', horizon: '#2c2f4a', sun: '#8a90c0', sunI: 0.15, hemiSky: '#4a5278', hemiGround: '#1a1a22', hemiI: 0.4, water: '#14202e', night: 0.95 },
  { t: 1, zenith: '#060b18', horizon: '#141d30', sun: '#7d8fc0', sunI: 0.12, hemiSky: '#3a4a70', hemiGround: '#151820', hemiI: 0.35, water: '#0e1a28', night: 1 },
];

const tmpA = new THREE.Color();
const tmpB = new THREE.Color();

function mixColor(out: THREE.Color, a: string, b: string, t: number): THREE.Color {
  tmpA.set(a);
  tmpB.set(b);
  return out.copy(tmpA).lerp(tmpB, t);
}

/** Oświetlenie dla pory dnia t ∈ [0, 1) (0 = północ, 0.5 = południe). */
export function lightingAt(t: number, out?: Lighting): Lighting {
  const time = ((t % 1) + 1) % 1;
  let k = 0;
  while (k < KEYS.length - 2 && KEYS[k + 1]!.t <= time) k++;
  const a = KEYS[k]!;
  const b = KEYS[k + 1]!;
  const f = (time - a.t) / (b.t - a.t);
  const s = f * f * (3 - 2 * f);
  const res: Lighting = out ?? {
    sunDir: new THREE.Vector3(),
    sunColor: new THREE.Color(),
    sunIntensity: 0,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 0,
    zenith: new THREE.Color(),
    horizon: new THREE.Color(),
    water: new THREE.Color(),
    night: 0,
  };
  // Słońce wschodzi na wschodzie (+x), góruje na południu (+z), zachodzi na zachodzie.
  // Nocą „słońcem” jest księżyc po przeciwnej stronie nieba.
  const angle = (time - 0.25) * Math.PI * 2;
  const elev = Math.sin(angle);
  const day = elev > -0.05;
  const dir = day ? 1 : -1;
  res.sunDir.set(Math.cos(angle) * dir, Math.max(0.08, Math.abs(elev)) * 0.9 + 0.1, 0.45).normalize();
  mixColor(res.sunColor, a.sun, b.sun, s);
  res.sunIntensity = a.sunI + (b.sunI - a.sunI) * s;
  mixColor(res.hemiSky, a.hemiSky, b.hemiSky, s);
  mixColor(res.hemiGround, a.hemiGround, b.hemiGround, s);
  res.hemiIntensity = a.hemiI + (b.hemiI - a.hemiI) * s;
  mixColor(res.zenith, a.zenith, b.zenith, s);
  mixColor(res.horizon, a.horizon, b.horizon, s);
  mixColor(res.water, a.water, b.water, s);
  res.night = a.night + (b.night - a.night) * s;
  return res;
}

/** Zegar doby: płynie w czasie gry, można go zatrzymać i przestawić. */
export class DayClock {
  /** Pora dnia 0–1; start rano. */
  time = 0.34;
  paused = false;

  update(dt: number): void {
    if (!this.paused) this.time = (this.time + dt / DAY_LENGTH) % 1;
  }

  /** Przesuwa zegar o podaną liczbę godzin. */
  skip(hours: number): void {
    this.time = (((this.time + hours / 24) % 1) + 1) % 1;
  }

  /** „HH:MM”. */
  label(): string {
    const minutes = Math.floor(this.time * 24 * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }
}
