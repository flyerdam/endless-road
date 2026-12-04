/**
 * Wyszukiwanie ścieżki (A*) po siatce kwadratowej dla długich tras terenowych (magistral).
 * Zachłanny marsz krok po kroku zakleszcza się przy jeziorach i stokach; A* obchodzi je, bo widzi
 * cały obszar między końcami.
 *
 * Siatka ma węzły co step metrów, zaczepione w punkcie startu. Ruchy w 16 kierunkach (także
 * „skoczkiem” 2:1), więc ścieżka nie składa się wyłącznie z kątów 45°. Wszystkie działania to
 * +, −, ×, ÷ i sqrt, a remisy w kolejce rozstrzyga numer węzła: wynik jest deterministyczny.
 */

export interface LatticeOptions {
  /** Odstęp węzłów (m). */
  step: number;
  /** Obszar, poza który ścieżka nie wychodzi. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Największe nachylenie terenu między sąsiednimi węzłami. */
  maxGrade: number;
  /** Kara za nachylenie: × długość ruchu × nachylenie. */
  gradeCost: number;
  /** Najwięcej rozwiniętych węzłów (ogranicza koszt w złym terenie). */
  maxExpand: number;
  /**
   * Waga heurystyki (≥ 1). Powyżej 1 A* idzie śmielej w stronę celu: rozwija wielokrotnie mniej
   * węzłów kosztem ścieżki dłuższej najwyżej o ten czynnik (dla trasy w lesie bez znaczenia).
   */
  greed: number;
  /** Wysokość terenu w punkcie. */
  height: (x: number, z: number) => number;
  /** Dodatkowy koszt metra drogi w punkcie (≥ 0) albo NaN, gdy punkt jest niedostępny. */
  penalty: (x: number, z: number) => number;
}

/** Ruchy: (di, dj) dla 16 kierunków. */
const MOVES: readonly (readonly [number, number])[] = [
  [1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1],
  [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1],
];

/** Kopiec binarny węzłów po kluczu f (remis: mniejszy numer węzła). */
class Heap {
  private readonly nodes: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  private less(a: number, b: number): boolean {
    return this.keys[a]! < this.keys[b]! || (this.keys[a] === this.keys[b] && this.nodes[a]! < this.nodes[b]!);
  }

  private swap(a: number, b: number): void {
    [this.nodes[a], this.nodes[b]] = [this.nodes[b]!, this.nodes[a]!];
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
  }

  push(node: number, key: number): void {
    this.nodes.push(node);
    this.keys.push(key);
    let i = this.nodes.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }

  pop(): number {
    const top = this.nodes[0]!;
    const last = this.nodes.length - 1;
    this.swap(0, last);
    this.nodes.pop();
    this.keys.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < this.nodes.length && this.less(l, m)) m = l;
      if (r < this.nodes.length && this.less(r, m)) m = r;
      if (m === i) break;
      this.swap(i, m);
      i = m;
    }
    return top;
  }
}

/**
 * Ścieżka z (ax, az) do (bx, bz): lista punktów od startu. Kończy się w (bx, bz), gdy cel jest
 * osiągalny; inaczej w rozwiniętym węźle najbliższym celu (ślepy koniec). Pusta, gdy start
 * jest niedostępny.
 */
export function routeLattice(ax: number, az: number, bx: number, bz: number, o: LatticeOptions): [number, number][] {
  const st = o.step;
  const i0 = Math.ceil((o.minX - ax) / st);
  const i1 = Math.floor((o.maxX - ax) / st);
  const j0 = Math.ceil((o.minZ - az) / st);
  const j1 = Math.floor((o.maxZ - az) / st);
  const W = i1 - i0 + 1;
  const H = j1 - j0 + 1;
  if (W <= 0 || H <= 0 || i0 > 0 || i1 < 0 || j0 > 0 || j1 < 0) return [];
  const N = W * H;
  const xOf = (c: number) => ax + ((c % W) + i0) * st;
  const zOf = (c: number) => az + (Math.floor(c / W) + j0) * st;
  // Wysokość i kara węzła liczone raz, przy pierwszym użyciu (NaN: jeszcze nie liczone).
  const hs = new Float64Array(N).fill(NaN);
  const ps = new Float64Array(N).fill(NaN);
  const probe = (c: number): number => {
    if (Number.isNaN(hs[c]!)) {
      const x = xOf(c);
      const z = zOf(c);
      hs[c] = o.height(x, z);
      const p = o.penalty(x, z);
      ps[c] = Number.isNaN(p) ? Infinity : p;
    }
    return ps[c]!;
  };
  const g = new Float64Array(N).fill(Infinity);
  const from = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const dist = (c: number) => {
    const dx = bx - xOf(c);
    const dz = bz - zOf(c);
    return Math.sqrt(dx * dx + dz * dz);
  };

  const start = -j0 * W - i0;
  if (probe(start) === Infinity) return [];
  g[start] = 0;
  const heap = new Heap();
  heap.push(start, o.greed * dist(start));
  let best = start;
  let bestD = dist(start);
  let reached = false;
  for (let expanded = 0; heap.size > 0 && expanded < o.maxExpand; ) {
    const c = heap.pop();
    if (closed[c]) continue;
    closed[c] = 1;
    expanded++;
    const d = dist(c);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
    if (d < st) {
      reached = true;
      break;
    }
    const ci = c % W;
    const cj = Math.floor(c / W);
    for (const [di, dj] of MOVES) {
      const ni = ci + di;
      const nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const n = nj * W + ni;
      if (closed[n]) continue;
      const pen = probe(n);
      if (pen === Infinity) continue;
      const len = st * Math.sqrt(di * di + dj * dj);
      const grade = Math.abs(hs[n]! - hs[c]!) / len;
      if (grade > o.maxGrade) continue;
      const cost = g[c]! + len * (1 + o.gradeCost * grade + pen);
      if (cost < g[n]!) {
        g[n] = cost;
        from[n] = c;
        heap.push(n, cost + o.greed * dist(n));
      }
    }
  }

  const path: [number, number][] = [];
  for (let c = best; c >= 0; c = from[c]!) path.push([xOf(c), zOf(c)]);
  path.reverse();
  if (reached && bestD > 0) path.push([bx, bz]);
  return path;
}
