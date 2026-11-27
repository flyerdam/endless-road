import { BoundedCache } from '../core/cache';
import type { MeshBuilder } from './meshBuilder';
import { ROAD_SPECS, samplePoint, type RoadEdge, type RoadKind, type RoadNetwork } from './roads';
import type { Rgb } from './terrainColors';

/**
 * Skrzyżowanie dróg na poziomie terenu (krok 2.5): kształt placu
 * z wyokrągleniami krawędzi między wlotami, oznakowanie poziome (linie
 * „zęby rekina”, przejścia dla pieszych, malowane wysepki) i pionowe (znaki,
 * sygnalizacja w miastach).
 *
 * Główna droga skrzyżowania to para wlotów najwyższej klasy biegnąca możliwie
 * prosto; pozostałe wloty są podporządkowane.
 */

export interface Approach {
  edge: RoadEdge;
  kind: RoadKind;
  /** Kierunek od węzła w głąb drogi (jednostkowy) i lewa normalna (−dz, dx). */
  dx: number;
  dz: number;
  half: number;
  /** Odległość od węzła, na której kończy się plac (wyokrąglenia), m. */
  extent: number;
  major: boolean;
  /** Czy z tej drogi można wjechać na skrzyżowanie (zjazd do węzła albo droga dwukierunkowa). */
  inbound: boolean;
}

export interface JunctionShape {
  x: number;
  z: number;
  y: number;
  /** Największa odległość obrysu od węzła (do spłaszczenia terenu). */
  radius: number;
  /** Obrys placu (wierzchołki dookoła węzła). */
  outline: [number, number][];
  approaches: Approach[];
  /** Miejscowość większa niż wieś: przejścia dla pieszych. */
  builtUp: boolean;
  /** Duże miasto albo miasto: sygnalizacja świetlna zamiast znaków. */
  signals: boolean;
}

const RANK: Record<RoadKind, number> = { highway: 0, national: 1, regional: 2, ramp: 3, local: 4 };
const FILLET: Record<RoadKind, number> = { highway: 14, national: 12, regional: 9, ramp: 10, local: 6 };
const MAX_EXTENT = 42;

/** Monotoniczna funkcja kąta kierunku (bez trygonometrii): do sortowania dookoła węzła. */
function pseudoAngle(dx: number, dz: number): number {
  const s = Math.abs(dx) + Math.abs(dz) || 1;
  return dz >= 0 ? 1 - dx / s : 3 + dx / s;
}

const caches = new WeakMap<RoadNetwork, BoundedCache<string, JunctionShape | null>>();

/** Kształt skrzyżowania w węźle (i, j) albo null, gdy nie ma tam placu w terenie. */
export function junctionShape(net: RoadNetwork, i: number, j: number): JunctionShape | null {
  let cache = caches.get(net);
  if (!cache) caches.set(net, (cache = new BoundedCache(2048)));
  return cache.getOrCreate(`${i},${j}`, () => computeShape(net, i, j));
}

function computeShape(net: RoadNetwork, i: number, j: number): JunctionShape | null {
  const L = net.layout(i, j);
  if (L.plaza <= 0) return null;
  const node = net.grid.node(i, j);
  const edges: RoadEdge[] = L.ground.map((l) => net.edge(i, j, l.i, l.j, l.kind, l.routes));
  for (const r of net.rampsOf(i, j)) edges.push(r);
  const approaches: Approach[] = edges.map((e) => {
    const atNode = Number.isFinite(e.a.i) && e.a.i === i && e.a.j === j;
    const p = samplePoint(e, atNode ? Math.min(e.length, 18) : Math.max(0, e.length - 18));
    const dx = p.x - node.x;
    const dz = p.z - node.z;
    const len = Math.sqrt(dx * dx + dz * dz) || 1;
    // Zjazd wjeżdża na plac (kończy się w węźle), wjazd tylko z niego wyjeżdża.
    const inbound = e.kind !== 'ramp' || e.ramp!.exit;
    return { edge: e, kind: e.kind, dx: dx / len, dz: dz / len, half: ROAD_SPECS[e.kind].halfWidth, extent: L.plaza + 1, major: false, inbound };
  });
  approaches.sort((p, q) => pseudoAngle(p.dx, p.dz) - pseudoAngle(q.dx, q.dz));

  // Droga główna: para wlotów najwyższej klasy, możliwie na wprost.
  let best: [Approach, Approach] | null = null;
  let bestScore = Infinity;
  for (let a = 0; a < approaches.length; a++) {
    for (let b = a + 1; b < approaches.length; b++) {
      const p = approaches[a]!;
      const q = approaches[b]!;
      if (p.kind === 'ramp' || q.kind === 'ramp') continue;
      const dot = p.dx * q.dx + p.dz * q.dz;
      if (dot > -0.3) continue;
      const score = RANK[p.kind] + RANK[q.kind] + (dot + 1) * 1.5;
      if (score < bestScore) {
        bestScore = score;
        best = [p, q];
      }
    }
  }
  if (best) {
    best[0].major = true;
    best[1].major = true;
  } else {
    const top = approaches.filter((a) => a.kind !== 'ramp').sort((p, q) => RANK[p.kind] - RANK[q.kind])[0];
    if (top) top.major = true;
  }
  // Skrzyżowanie dwóch dróg (zakręt) nie ma podporządkowania.
  if (approaches.length <= 2) for (const a of approaches) a.major = true;

  // Wyokrąglenia między kolejnymi wlotami: łuk stycznych do krawędzi jezdni.
  const n = approaches.length;
  const fillets: [number, number][][] = [];
  for (let k = 0; k < n; k++) {
    const A = approaches[k]!;
    const B = approaches[(k + 1) % n]!;
    fillets.push([]);
    if (n < 2) continue;
    // Lewa krawędź A: węzeł + dA·s + nA·hA; prawa krawędź B: węzeł + dB·t − nB·hB.
    const nAx = -A.dz;
    const nAz = A.dx;
    const nBx = -B.dz;
    const nBz = B.dx;
    const cross = A.dx * B.dz - A.dz * B.dx;
    const dot = A.dx * B.dx + A.dz * B.dz;
    // Tylko narożniki wypukłe (B jest na lewo od A, kąt 10–170°).
    if (cross < 0.17 || (n === 2 && dot < -0.98)) continue;
    const rx = -nBx * B.half - nAx * A.half;
    const rz = -nBz * B.half - nAz * A.half;
    // dA·s − dB·t = r  →  rozwiązanie układu 2 × 2.
    const det = A.dx * -B.dz - A.dz * -B.dx;
    const s = (rx * -B.dz - rz * -B.dx) / det;
    const t = (A.dx * rz - A.dz * rx) / det;
    if (s < 0 || t < 0 || s > MAX_EXTENT || t > MAX_EXTENT) continue;
    const R = Math.min(FILLET[A.kind], FILLET[B.kind]);
    const sin = cross;
    const T = Math.min(MAX_EXTENT, (R * (1 + dot)) / sin);
    const ix = node.x + A.dx * s + nAx * A.half;
    const iz = node.z + A.dz * s + nAz * A.half;
    const pax = ix + A.dx * T;
    const paz = iz + A.dz * T;
    const pbx = ix + B.dx * T;
    const pbz = iz + B.dz * T;
    A.extent = Math.max(A.extent, Math.min(MAX_EXTENT, s + T + 1));
    B.extent = Math.max(B.extent, Math.min(MAX_EXTENT, t + T + 1));
    const arc: [number, number][] = [];
    const STEPS = 6;
    for (let q = 0; q <= STEPS; q++) {
      const u = q / STEPS;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      arc.push([w0 * pax + w1 * ix + w2 * pbx, w0 * paz + w1 * iz + w2 * pbz]);
    }
    fillets[k] = arc;
  }

  // Obrys: dla każdego wlotu prawy i lewy narożnik u końca placu, potem łuk do następnego.
  const outline: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const A = approaches[k]!;
    const nx = -A.dz;
    const nz = A.dx;
    const ex = node.x + A.dx * A.extent;
    const ez = node.z + A.dz * A.extent;
    outline.push([ex - nx * A.half, ez - nz * A.half], [ex + nx * A.half, ez + nz * A.half]);
    for (const p of fillets[k]!) outline.push(p);
  }
  let radius = L.plaza;
  for (const [x, z] of outline) radius = Math.max(radius, Math.sqrt((x - node.x) * (x - node.x) + (z - node.z) * (z - node.z)));

  const tier = net.grid.tier(i, j);
  const signals = (tier === 'metro' || tier === 'city') && approaches.filter((a) => a.kind !== 'ramp').length >= 3;
  return { x: node.x, z: node.z, y: node.y, radius: radius + 1, outline, approaches, builtUp: tier !== 'village', signals };
}

const LINE: Rgb = [234, 234, 226];
const ISLAND: Rgb = [196, 196, 190];

/** Plac (z obrysu) i oznakowanie poziome wlotów; y: wysokość nawierzchni placu. */
export function emitJunctionSurface(mb: MeshBuilder, sh: JunctionShape, asphalt: Rgb, y: number, x0: number, z0: number, detail: boolean): void {
  const cx = sh.x - x0;
  const cz = sh.z - z0;
  mb.color(asphalt);
  const o = sh.outline;
  for (let q = 0; q < o.length; q++) {
    const [ax, az] = o[q]!;
    const [bx, bz] = o[(q + 1) % o.length]!;
    mb.triangleUp(cx, y, cz, ax - x0, y, az - z0, bx - x0, y, bz - z0);
  }
  if (!detail) return;

  const yl = y + 0.015;
  for (const a of sh.approaches) {
    const nx = -a.dz;
    const nz = a.dx;
    // Punkt (wzdłuż s od węzła, w poprzek o w lewo) w układzie chunku.
    const P = (s: number, off: number, yy = yl): [number, number, number] => [sh.x + a.dx * s + nx * off - x0, yy, sh.z + a.dz * s + nz * off - z0];
    const L = a.extent;

    // „Zęby rekina” na pasie wjazdowym drogi podporządkowanej (pas wjazdowy jest po prawej
    // stronie jazdy do węzła, czyli po stronie −n; zjazd ma jeden pas na całej szerokości).
    if (!a.major && a.inbound) {
      const from = a.kind === 'ramp' ? -a.half + 0.8 : -a.half + 0.7;
      const to = a.kind === 'ramp' ? a.half - 0.8 : -0.3;
      mb.color(LINE);
      for (let off = from; off + 0.45 <= to; off += 0.75) {
        mb.triangleUp(...P(L + 0.3, off), ...P(L + 0.3, off + 0.45), ...P(L + 0.9, off + 0.225));
      }
    }

    // Przejście dla pieszych w miejscowości: pasy wzdłuż drogi, 4 m szerokości.
    if (sh.builtUp && a.kind !== 'ramp' && a.kind !== 'highway') {
      mb.color(LINE);
      for (let off = -a.half + 0.6; off + 0.5 <= a.half - 0.6; off += 1.0) {
        mb.quadUp([P(L + 1.6, off), P(L + 1.6, off + 0.5), P(L + 5.6, off + 0.5), P(L + 5.6, off)]);
      }
    }

    // Malowana wysepka na wlocie podporządkowanym przy drodze krajowej.
    const nearNational = sh.approaches.some((b) => b.major && b.kind === 'national');
    if (!a.major && nearNational && (a.kind === 'national' || a.kind === 'regional')) {
      const s0 = L + (sh.builtUp ? 6.5 : 1);
      const yi = y + 0.02;
      const pts = [P(s0, -0.9, yi), P(s0, 0.9, yi), P(s0 + 7, 0.9, yi), P(s0 + 22, 0, yi), P(s0 + 7, -0.9, yi)];
      mb.color(ISLAND);
      mb.triangleUp(...pts[0]!, ...pts[1]!, ...pts[2]!);
      mb.triangleUp(...pts[0]!, ...pts[2]!, ...pts[4]!);
      mb.triangleUp(...pts[4]!, ...pts[2]!, ...pts[3]!);
      mb.color(LINE);
      const yo = y + 0.025;
      for (let q = 0; q < pts.length; q++) {
        const p = pts[q]!;
        const r = pts[(q + 1) % pts.length]!;
        // Obwódka: wąski pas wzdłuż krawędzi wysepki.
        const ex = r[0] - p[0];
        const ez = r[2] - p[2];
        const el = Math.sqrt(ex * ex + ez * ez) || 1;
        const wx = (-ez / el) * 0.12;
        const wz = (ex / el) * 0.12;
        mb.quadUp([
          [p[0] - wx, yo, p[2] - wz],
          [r[0] - wx, yo, r[2] - wz],
          [r[0] + wx, yo, r[2] + wz],
          [p[0] + wx, yo, p[2] + wz],
        ]);
      }
    }
  }
}

const POLE: Rgb = [110, 114, 118];
const RED: Rgb = [196, 40, 36];
const WHITE: Rgb = [240, 240, 236];
const YELLOW: Rgb = [244, 196, 40];
const DARK: Rgb = [38, 40, 44];
const AMBER: Rgb = [250, 170, 40];
const GREEN: Rgb = [60, 210, 110];

/** Znaki przy wlotach (pierwszeństwo) albo sygnalizacja świetlna w miastach. */
export function emitJunctionFurniture(mb: MeshBuilder, sh: JunctionShape, x0: number, z0: number): void {
  for (const a of sh.approaches) {
    if (!a.inbound) continue;
    if (!sh.signals && a.major && sh.approaches.length <= 2) continue;
    const nx = -a.dz;
    const nz = a.dx;
    // Po prawej stronie jazdy do węzła (strona −n), kawałek przed placem.
    const s = a.extent + (sh.builtUp ? 7 : 4);
    const side = a.kind === 'ramp' ? a.half + 1.4 : a.half + 1.6;
    const bx = sh.x + a.dx * s - nx * side - x0;
    const bz = sh.z + a.dz * s - nz * side - z0;
    const y = sh.y;
    const top = y + (sh.signals ? 3.4 : 2.3);
    mb.color(POLE).glow(false);
    const r = 0.06;
    mb.quad([
      [bx - nx * r, y - 0.5, bz - nz * r],
      [bx + nx * r, y - 0.5, bz + nz * r],
      [bx + nx * r, top, bz + nz * r],
      [bx - nx * r, top, bz - nz * r],
    ]);
    // Tarcza zwrócona do nadjeżdżających (normalna +d), w płaszczyźnie (n, y).
    const F = (u: number, v: number, lift = 0): [number, number, number] => [bx + nx * u + a.dx * (0.08 + lift), top + v, bz + nz * u + a.dz * (0.08 + lift)];
    if (sh.signals) {
      mb.color(DARK);
      mb.quad([F(-0.18, -0.2), F(0.18, -0.2), F(0.18, 0.85), F(-0.18, 0.85)]);
      const lights: [Rgb, number, boolean][] = [
        [RED, 0.62, true],
        [AMBER, 0.33, false],
        [GREEN, 0.04, true],
      ];
      for (const [c, v, on] of lights) {
        mb.color(c).glow(on);
        mb.quad([F(-0.11, v, 0.01), F(0.11, v, 0.01), F(0.11, v + 0.2, 0.01), F(-0.11, v + 0.2, 0.01)]);
      }
      mb.glow(false);
    } else if (a.major) {
      // Droga z pierwszeństwem: żółty romb w białej obwódce.
      mb.color(WHITE);
      mb.quad([F(0, 0.05), F(0.42, 0.47), F(0, 0.89), F(-0.42, 0.47)]);
      mb.color(YELLOW);
      mb.quad([F(0, 0.17, 0.01), F(0.3, 0.47, 0.01), F(0, 0.77, 0.01), F(-0.3, 0.47, 0.01)]);
    } else {
      // Ustąp pierwszeństwa: odwrócony trójkąt, czerwona obwódka.
      mb.color(RED);
      mb.triangle(...F(-0.45, 0.8), ...F(0.45, 0.8), ...F(0, 0.02));
      mb.color(WHITE);
      mb.triangle(...F(-0.3, 0.7, 0.01), ...F(0.3, 0.7, 0.01), ...F(0, 0.2, 0.01));
    }
  }
}
