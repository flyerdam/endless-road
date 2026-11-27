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
  /** Krawędzie jezdni na placu: łamane od lewej krawędzi wlotu po wyokrągleniu do prawej krawędzi następnego. */
  edges: [number, number][][];
  approaches: Approach[];
  /** Miejscowość większa niż wieś: przejścia dla pieszych. */
  builtUp: boolean;
  /** Duże miasto albo miasto: sygnalizacja świetlna zamiast znaków. */
  signals: boolean;
  /** Rondo: promień wyspy środkowej i środka jezdni okrężnej (m), albo null. */
  roundabout: { island: number; lane: number; outer: number } | null;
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
  // Zjazdy z końcem na placu (te z końcem na drodze poprzecznej mają własne skrzyżowanie T).
  // Łącznice autostrada–autostrada nie dochodzą do placu.
  for (const r of net.rampsOf(i, j)) if (!r.ramp!.road && !r.ramp!.target) edges.push(r);
  const approaches: Approach[] = edges.map((e) => {
    const atNode = Number.isFinite(e.a.i) && e.a.i === i && e.a.j === j;
    const p = samplePoint(e, atNode ? Math.min(e.length, 18) : Math.max(0, e.length - 18));
    const dx = p.x - node.x;
    const dz = p.z - node.z;
    const len = Math.sqrt(dx * dx + dz * dz) || 1;
    // Zjazd wjeżdża na plac (kończy się w węźle), wjazd tylko z niego wyjeżdża.
    const inbound = e.kind !== 'ramp' || e.ramp!.exit;
    // Autostrada dochodzi do placu tylko jako przewężenie do drogi krajowej (RoadEdge.taperA/taperB).
    const kind = e.kind === 'highway' ? 'national' : e.kind;
    return { edge: e, kind, dx: dx / len, dz: dz / len, half: ROAD_SPECS[kind].halfWidth, extent: L.plaza + 1, major: false, inbound };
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

  // Rondo: w miejscowości (nie we wsi) przy czterech wlotach albo w mieście
  // przy trzech, z których co najmniej dwa to drogi krajowe.
  const tierHere = net.grid.tier(i, j);
  const surface = approaches.filter((a) => a.kind !== 'ramp');
  const nationals = surface.filter((a) => a.kind === 'national').length;
  const isRound =
    tierHere !== 'village' && (surface.length >= 4 || (surface.length === 3 && nationals >= 2 && (tierHere === 'metro' || tierHere === 'city')));
  const roundabout = isRound ? { island: tierHere === 'town' ? 8 : 12, lane: 0, outer: 0 } : null;
  if (roundabout) {
    roundabout.lane = roundabout.island + 3.6;
    roundabout.outer = roundabout.island + 7.2;
    // Na rondzie pierwszeństwo ma jadący po rondzie: każdy wlot ustępuje.
    for (const a of approaches) {
      a.major = false;
      a.extent = Math.max(a.extent, roundabout.outer + 4);
    }
  }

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
  const edgeLines: [number, number][][] = [];
  const corner = (A: Approach, side: 1 | -1): [number, number] => [
    node.x + A.dx * A.extent - A.dz * A.half * side,
    node.z + A.dz * A.extent + A.dx * A.half * side,
  ];
  for (let k = 0; k < n; k++) {
    const A = approaches[k]!;
    outline.push(corner(A, -1), corner(A, 1));
    for (const p of fillets[k]!) outline.push(p);
    // Linia krawędziowa: lewa krawędź wlotu A → wyokrąglenie → prawa krawędź wlotu B.
    if (n >= 2 && fillets[k]!.length > 0) edgeLines.push([corner(A, 1), ...fillets[k]!, corner(approaches[(k + 1) % n]!, -1)]);
  }
  let radius = L.plaza;
  for (const [x, z] of outline) radius = Math.max(radius, Math.sqrt((x - node.x) * (x - node.x) + (z - node.z) * (z - node.z)));

  const tier = net.grid.tier(i, j);
  const signals = !roundabout && (tier === 'metro' || tier === 'city') && approaches.filter((a) => a.kind !== 'ramp').length >= 3;
  if (roundabout) radius = Math.max(radius, roundabout.outer + 2);
  return {
    x: node.x,
    z: node.z,
    y: node.y,
    radius: radius + 1,
    outline,
    edges: roundabout ? [] : edgeLines,
    approaches,
    builtUp: tier !== 'village',
    signals,
    roundabout,
  };
}

const LINE: Rgb = [234, 234, 226];
const CURB: Rgb = [176, 176, 170];
const ISLAND_GRASS: Rgb = [104, 150, 70];

/** Okrąg jednostkowy (tylko geometria wizualna). */
const SEG = 24;
const UNIT: [number, number][] = Array.from({ length: SEG }, (_, k) => {
  const a = (k / SEG) * Math.PI * 2;
  // eslint-disable-next-line no-restricted-properties
  return [Math.cos(a), Math.sin(a)];
});

function disc(mb: MeshBuilder, cx: number, cz: number, y: number, r: number): void {
  for (let k = 0; k < SEG; k++) {
    const [ax, az] = UNIT[k]!;
    const [bx, bz] = UNIT[(k + 1) % SEG]!;
    mb.triangleUp(cx, y, cz, cx + ax * r, y, cz + az * r, cx + bx * r, y, cz + bz * r);
  }
}

function ring(mb: MeshBuilder, cx: number, cz: number, y: number, r0: number, r1: number): void {
  for (let k = 0; k < SEG; k++) {
    const [ax, az] = UNIT[k]!;
    const [bx, bz] = UNIT[(k + 1) % SEG]!;
    mb.quadUp([
      [cx + ax * r0, y, cz + az * r0],
      [cx + bx * r0, y, cz + bz * r0],
      [cx + bx * r1, y, cz + bz * r1],
      [cx + ax * r1, y, cz + az * r1],
    ]);
  }
}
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
  // Rondo: jezdnia okrężna (dysk) i wyspa środkowa z krawężnikiem i trawą.
  const rb = sh.roundabout;
  if (rb) {
    mb.color(asphalt);
    disc(mb, cx, cz, y, rb.outer);
    mb.color(CURB);
    ring(mb, cx, cz, y + 0.18, rb.island, rb.island + 0.4);
    for (let k = 0; k < SEG; k++) {
      const [ax, az] = UNIT[k]!;
      const [bx, bz] = UNIT[(k + 1) % SEG]!;
      const r0 = rb.island + 0.4;
      mb.quad([
        [cx + ax * r0, y, cz + az * r0],
        [cx + bx * r0, y, cz + bz * r0],
        [cx + bx * r0, y + 0.18, cz + bz * r0],
        [cx + ax * r0, y + 0.18, cz + az * r0],
      ]);
    }
    mb.color(ISLAND_GRASS);
    disc(mb, cx, cz, y + 0.2, rb.island);
    if (detail) {
      mb.color(LINE);
      ring(mb, cx, cz, y + 0.016, rb.island + 0.9, rb.island + 1.05);
      ring(mb, cx, cz, y + 0.016, rb.outer - 0.6, rb.outer - 0.45);
    }
  }
  if (!detail) return;

  const yl = y + 0.015;
  // Linie krawędziowe wzdłuż wyokrągleń (0,15 m od krawędzi jezdni w stronę węzła).
  mb.color(LINE);
  const strip = (pts: [number, number][], inset: number, width: number, dashed = false) => {
    let run = 0;
    for (let q = 0; q + 1 < pts.length; q++) {
      const [ax, az] = pts[q]!;
      const [bx, bz] = pts[q + 1]!;
      const ex = bx - ax;
      const ez = bz - az;
      const el = Math.sqrt(ex * ex + ez * ez);
      if (el < 1e-6) continue;
      // Normalna w stronę węzła: wybieramy tę z dwóch, która wskazuje bliżej środka.
      let nx = -ez / el;
      let nz = ex / el;
      if ((sh.x - (ax + bx) / 2) * nx + (sh.z - (az + bz) / 2) * nz < 0) {
        nx = -nx;
        nz = -nz;
      }
      const steps = dashed ? Math.max(1, Math.round(el / 1)) : 1;
      for (let t = 0; t < steps; t++) {
        const u0 = t / steps;
        const u1 = (t + 1) / steps;
        if (dashed && Math.floor((run + el * u0) / 1.5) % 2 === 1) continue;
        const p0x = ax + ex * u0 + nx * inset;
        const p0z = az + ez * u0 + nz * inset;
        const p1x = ax + ex * u1 + nx * inset;
        const p1z = az + ez * u1 + nz * inset;
        mb.quadUp([
          [p0x - x0, yl, p0z - z0],
          [p1x - x0, yl, p1z - z0],
          [p1x + nx * width - x0, yl, p1z + nz * width - z0],
          [p0x + nx * width - x0, yl, p0z + nz * width - z0],
        ]);
      }
      run += el;
    }
  };
  for (const line of sh.edges) strip(line, 0.85, 0.15);
  // Linie prowadzące drogi z pierwszeństwem: przerywana oś przez skrzyżowanie.
  const major = sh.approaches.filter((a) => a.major && a.kind !== 'ramp');
  if (major.length === 2) {
    const [A, B] = major as [Approach, Approach];
    const pa: [number, number] = [sh.x + A.dx * A.extent, sh.z + A.dz * A.extent];
    const pb: [number, number] = [sh.x + B.dx * B.extent, sh.z + B.dz * B.extent];
    const curve: [number, number][] = [];
    for (let q = 0; q <= 8; q++) {
      const u = q / 8;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      curve.push([w0 * pa[0] + w1 * sh.x + w2 * pb[0], w0 * pa[1] + w1 * sh.z + w2 * pb[1]]);
    }
    strip(curve, -0.075, 0.15, true);
  }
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
