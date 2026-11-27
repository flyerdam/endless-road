import { fmix32 } from './hash';

/**
 * PRNG sfc32 (Small Fast Counting): 128-bitowy stan i długi okres.
 * Daje identyczny ciąg w każdej przeglądarce.
 *
 * Używaj go lokalnie, do decyzji wewnątrz jednej komórki lub chunku,
 * zawsze z seedem pochodzącym z hasha współrzędnych:
 *   const rng = new Rng(hash2(seed, cellX, cellZ));
 * Nigdy nie współdziel jednej instancji między komórkami, bo wtedy wynik
 * zależałby od kolejności generowania.
 */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    // Rozkładamy 32-bitowy seed na 4 słowa stanu, żeby bliskie seedy
    // (np. sąsiednie komórki) dawały od początku niezależne ciągi.
    this.a = fmix32(seed ^ 0x9e3779b9);
    this.b = fmix32(seed ^ 0x243f6a88);
    this.c = fmix32(seed ^ 0xb7e15162);
    this.d = 1;
    for (let i = 0; i < 12; i++) this.nextUint32();
  }

  /** Następna liczba całkowita z przedziału [0, 2^32). */
  nextUint32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Liczba zmiennoprzecinkowa z przedziału [0, 1). */
  float(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Liczba zmiennoprzecinkowa z przedziału [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.float();
  }

  /** Liczba całkowita z przedziału [min, max], z obydwoma końcami włącznie. */
  int(min: number, max: number): number {
    return min + Math.floor(this.float() * (max - min + 1));
  }

  /** true z prawdopodobieństwem p. */
  chance(p: number): boolean {
    return this.float() < p;
  }

  /** Losowy element niepustej tablicy. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick: pusta tablica');
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Wybór elementu z wagami: weights[i] >= 0, suma > 0. */
  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    let total = 0;
    for (const w of weights) total += w;
    let r = this.float() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i] ?? 0;
      if (r < 0) return items[i] as T;
    }
    return items[items.length - 1] as T;
  }

  /** Tasowanie Fishera–Yatesa w miejscu. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  }
}
