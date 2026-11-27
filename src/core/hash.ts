/**
 * Deterministyczne hashowanie na 32-bitowych liczbach całkowitych.
 *
 * Wszystko opiera się na Math.imul i operacjach bitowych, więc wynik jest
 * identyczny w każdym silniku JS. To fundament „losowości adresowanej
 * współrzędnymi”: hash(seed, warstwa, x, z) zamiast sekwencyjnego PRNG.
 */

const C1 = 0xcc9e2d51;
const C2 = 0x1b873593;

/** Finalizator MurmurHash3: dobrze miesza wszystkie bity. Zwraca uint32. */
export function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function rotl(x: number, r: number): number {
  return (x << r) | (x >>> (32 - r));
}

/** Jeden blok MurmurHash3: dokłada 32-bitową wartość do stanu hasha. */
function mixBlock(h: number, k: number): number {
  k = Math.imul(k | 0, C1);
  k = rotl(k, 15);
  k = Math.imul(k, C2);
  h ^= k;
  h = rotl(h, 13);
  return (Math.imul(h, 5) + 0xe6546b64) | 0;
}

/** Hash jednej liczby całkowitej z seedem. */
export function hash1(seed: number, a: number): number {
  return fmix32(mixBlock(seed | 0, a) ^ 4);
}

/** Hash pary liczb całkowitych (np. współrzędnych komórki) z seedem. */
export function hash2(seed: number, a: number, b: number): number {
  let h = mixBlock(seed | 0, a);
  h = mixBlock(h, b);
  return fmix32(h ^ 8);
}

/** Hash trzech liczb całkowitych z seedem. */
export function hash3(seed: number, a: number, b: number, c: number): number {
  let h = mixBlock(seed | 0, a);
  h = mixBlock(h, b);
  h = mixBlock(h, c);
  return fmix32(h ^ 12);
}

/** Hash dowolnej liczby wartości całkowitych. W gorących pętlach lepiej użyć hash1/2/3. */
export function hashN(seed: number, ...values: number[]): number {
  let h = seed | 0;
  for (const v of values) h = mixBlock(h, v);
  return fmix32(h ^ (values.length * 4));
}

/** Hash napisu (jednostki UTF-16). Zamienia np. seed „mazury” na liczbę. */
export function hashString(str: string, seed = 0): number {
  let h = seed | 0;
  for (let i = 0; i < str.length; i++) h = mixBlock(h, str.charCodeAt(i));
  return fmix32(h ^ str.length);
}

/** Zamienia uint32 na liczbę z przedziału [0, 1). */
export function toUnitFloat(h: number): number {
  return (h >>> 0) / 4294967296;
}

/**
 * Wyprowadza niezależny seed dla nazwanej warstwy generatora, np.
 * subSeed(worldSeed, 'terrain'). Zmiana jednej warstwy nie przesuwa
 * losowości w innych.
 */
export function subSeed(seed: number, label: string): number {
  return hashString(label, seed);
}

/** Zamienia tekst wpisany przez gracza na 32-bitowy seed świata. */
export function seedFromString(input: string): number {
  return hashString(input.trim().toLowerCase(), 0x5eed);
}
