/**
 * Wektory i kwaterniony dla fizyki pojazdu. Bez three.js, żeby model jazdy
 * dało się testować i używać poza renderem.
 *
 * Konwencja: x w prawo, y w górę, z do tyłu pojazdu (przód to −z). Kwaternion
 * q przeprowadza układ pojazdu w świat. Kąty Eulera w kolejności YXZ
 * (jak w three.js): yaw wokół pionu, pitch wokół osi x, roll wokół osi przodu.
 * Dodatni pitch to nos w górę, dodatni roll to prawa strona w górę.
 */

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

export const ZERO: V3 = { x: 0, y: 0, z: 0 };
export const UP: V3 = { x: 0, y: 1, z: 0 };
export const FORWARD: V3 = { x: 0, y: 0, z: -1 };
export const RIGHT: V3 = { x: 1, y: 0, z: 0 };

export function v3(x: number, y: number, z: number): V3 {
  return { x, y, z };
}

export function add(a: V3, b: V3): V3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a: V3, b: V3): V3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a: V3, s: number): V3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot(a: V3, b: V3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

export function length(a: V3): number {
  return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
}

/** Wektor jednostkowy; dla zerowego zwraca zero (bez dzielenia przez zero). */
export function normalize(a: V3): V3 {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : { x: 0, y: 0, z: 0 };
}

/** Obrót wektora kwaternionem (v' = v + 2w·(u×v) + 2u×(u×v)). */
export function rotate(q: Quat, v: V3): V3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/** Obrót odwrotny (z układu świata do układu pojazdu). */
export function rotateInverse(q: Quat, v: V3): V3 {
  return rotate({ w: q.w, x: -q.x, y: -q.y, z: -q.z }, v);
}

export function quatMul(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export function quatNormalize(q: Quat): Quat {
  const l = Math.sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z) || 1;
  return { w: q.w / l, x: q.x / l, y: q.y / l, z: q.z / l };
}

/** Kwaternion dla kątów yaw (YXZ): q = qY(yaw) · qX(pitch) · qZ(roll). */
export function quatFromYPR(yaw: number, pitch: number, roll: number): Quat {
  const hy = yaw / 2;
  const hx = pitch / 2;
  const hz = roll / 2;
  const qy: Quat = { w: Math.cos(hy), x: 0, y: Math.sin(hy), z: 0 };
  const qx: Quat = { w: Math.cos(hx), x: Math.sin(hx), y: 0, z: 0 };
  const qz: Quat = { w: Math.cos(hz), x: 0, y: 0, z: Math.sin(hz) };
  return quatNormalize(quatMul(quatMul(qy, qx), qz));
}

export interface YPR {
  yaw: number;
  pitch: number;
  roll: number;
}

/** Kąty yaw, pitch, roll (YXZ) z kwaternionu. Dla pitch bliskiego ±90° yaw jest nieokreślony, ale nie ma tam jazdy. */
export function yprOf(q: Quat): YPR {
  const f = rotate(q, FORWARD);
  const r = rotate(q, RIGHT);
  const u = rotate(q, UP);
  return {
    yaw: Math.atan2(-f.x, -f.z),
    pitch: Math.asin(Math.max(-1, Math.min(1, f.y))),
    roll: Math.atan2(r.y, u.y),
  };
}
