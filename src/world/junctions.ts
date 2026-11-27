import type { NodeLink, RegionGrid } from './regions';

/**
 * Układ węzła sieci na kilku poziomach (silnik świata v2, krok 2.6):
 * autostrady przechodzą nad skrzyżowaniem dróg naziemnych wiaduktem,
 * a zjazdy i wjazdy (węzeł typu „romb”) łączą je z placem pod spodem.
 *
 * - Pary przelotowe: dwie autostrady wchodzące do węzła z przeciwnych stron
 *   to jedna przelotowa autostrada. Najprostsza para dostaje poziom 1
 *   (+7,5 m), następna poziom 2 (+15 m). Gdy w węźle nie ma dróg naziemnych,
 *   pierwsza para zostaje w terenie (poziom 0).
 * - Drogi naziemne: krajowe, wojewódzkie i autostrady bez pary (koniec
 *   autostrady, np. w dużym mieście). Spotykają się na placu w terenie.
 * - Płyta mostu: autostrada nad węzłem jest mostem tak daleko, jak daleko
 *   pod nią biegną drogi niższego poziomu (także zjazdy).
 * - Zjazdy: w każdej z czterech ćwiartek przy parze przelotowej, chyba że
 *   ćwiartkę zajmuje inna droga biegnąca blisko autostrady.
 *
 * Wszystko to czysta funkcja węzła i jego połączeń.
 */

/** Wysokość jezdni autostrady nad placem dla kolejnych poziomów (m). */
export const LEVEL_HEIGHT: readonly number[] = [0, 7.5, 15];
/** Jak daleko od węzła zjazd odchodzi od autostrady (m wzdłuż niej). */
export const RAMP_REACH = 430;
/** Najkrótsza krawędź autostrady, przy której zmieści się zjazd. */
const RAMP_MIN_EDGE = 1000;
/** Połowa szerokości jezdni dróg (kopie wartości z ROAD_SPECS, bez cyklu importów). */
const HALF = { highway: 11.5, national: 4.5, regional: 3.75, ramp: 4.25 } as const;
/** Najdłuższa płyta mostu po jednej stronie węzła (m). */
const MAX_SPAN = 260;

/** Ćwiartka zjazdu: strona węzła wzdłuż osi pary (−1: w stronę a, +1: b) i strona w poprzek (±1 względem prawej osi). */
export interface RampSlot {
  side: -1 | 1;
  lateral: -1 | 1;
  /** Zjazd z autostrady (true) albo wjazd na nią. */
  exit: boolean;
}

export interface ThroughPair {
  /** Sąsiedzi węzła po obu stronach (komórki regionu). */
  a: [number, number];
  b: [number, number];
  level: number;
  /** Oś pary od strony a do strony b (jednostkowa). */
  tx: number;
  tz: number;
  /** Długość płyty mostu od węzła w stronę a i w stronę b (m; 0 = bez mostu). */
  spanA: number;
  spanB: number;
  ramps: RampSlot[];
}

export interface NodeLayout {
  pairs: ThroughPair[];
  /** Drogi na poziomie terenu (spotykają się na placu). */
  ground: NodeLink[];
  /** Promień placu na poziomie terenu (0, gdy nie ma dróg naziemnych). */
  plaza: number;
  /** Najdłuższa płyta mostu w węźle (do spłaszczenia dróg pod nim). */
  maxSpan: number;
}

/** Para przelotowa, do której należy połączenie z sąsiadem (ni, nj), albo null. */
export function pairOf(layout: NodeLayout, ni: number, nj: number): ThroughPair | null {
  for (const p of layout.pairs) {
    if ((p.a[0] === ni && p.a[1] === nj) || (p.b[0] === ni && p.b[1] === nj)) return p;
  }
  return null;
}

/** Kierunek ostatniej części zjazdu przy placu (jednostkowy): po dwusiecznej ćwiartki. */
export function rampApproach(p: ThroughPair, slot: RampSlot): [number, number] {
  const rx = -p.tz;
  const rz = p.tx;
  const x = p.tx * slot.side + rx * slot.lateral;
  const z = p.tz * slot.side + rz * slot.lateral;
  const len = Math.sqrt(x * x + z * z);
  return [x / len, z / len];
}

export function computeLayout(grid: RegionGrid, i: number, j: number): NodeLayout {
  const n = grid.node(i, j);
  const links = grid.links(i, j);
  const dirOf = (l: NodeLink): [number, number] => {
    const q = grid.node(l.i, l.j);
    const dx = q.x - n.x;
    const dz = q.z - n.z;
    const len = Math.sqrt(dx * dx + dz * dz);
    return [dx / len, dz / len];
  };
  const lengthOf = (l: NodeLink) => {
    const q = grid.node(l.i, l.j);
    return Math.sqrt((q.x - n.x) * (q.x - n.x) + (q.z - n.z) * (q.z - n.z));
  };

  // 1. Pary przelotowe: najpierw dwie części tej samej trasy (autostrada może
  // w węźle skręcać, ale nigdy nie kończy się na skrzyżowaniu w poziomie),
  // potem najbardziej przeciwne autostrady różnych tras (kąt ponad ok. 127°).
  const hw = links.filter((l) => l.kind === 'highway');
  const candidates: { p: NodeLink; q: NodeLink; dot: number }[] = [];
  for (let x = 0; x < hw.length; x++) {
    for (let y = x + 1; y < hw.length; y++) {
      const [ax, az] = dirOf(hw[x]!);
      const [bx, bz] = dirOf(hw[y]!);
      const dot = ax * bx + az * bz;
      const sameRoute = hw[x]!.routes.some((r) => hw[y]!.routes.includes(r));
      // Ta sama trasa ma pierwszeństwo (−10), o ile nie zawraca ostrzej niż ok. 60°.
      if (sameRoute && dot < 0.5) candidates.push({ p: hw[x]!, q: hw[y]!, dot: dot - 10 });
      else if (dot < -0.6) candidates.push({ p: hw[x]!, q: hw[y]!, dot });
    }
  }
  candidates.sort((u, v) => u.dot - v.dot);
  const used = new Set<NodeLink>();
  const chosen: { p: NodeLink; q: NodeLink }[] = [];
  for (const c of candidates) {
    if (used.has(c.p) || used.has(c.q) || chosen.length >= 2) continue;
    used.add(c.p);
    used.add(c.q);
    chosen.push(c);
  }
  const ground = links.filter((l) => !used.has(l));

  // 2. Poziomy.
  const base = ground.length > 0 ? 1 : 0;
  // Zjazd w każdej miejscowości, przez którą autostrada przechodzi nad drogami naziemnymi.
  const exitWorthy = ground.length > 0;
  const pairs: ThroughPair[] = chosen.map(({ p, q }, k) => {
    // Oś od a do b, gdzie a to sąsiad o mniejszym kluczu: ta sama para zawsze ma tę samą orientację.
    const [first, second] = p.j < q.j || (p.j === q.j && p.i < q.i) ? [p, q] : [q, p];
    const fa = grid.node(first.i, first.j);
    const sb = grid.node(second.i, second.j);
    const dx = sb.x - fa.x;
    const dz = sb.z - fa.z;
    const len = Math.sqrt(dx * dx + dz * dz);
    return { a: [first.i, first.j], b: [second.i, second.j], level: base + k, tx: dx / len, tz: dz / len, spanA: 0, spanB: 0, ramps: [] };
  });

  // 3. Zjazdy w wolnych ćwiartkach par nad placem.
  // W węźle kilku autostrad są łącznice autostrada–autostrada (roads.ts): zjazd
  // do miasta dostają tylko ćwiartki, przez które nie biegnie żadna łącznica
  // (kierunki klinów łącznic w prawo i pętli skrętu w lewo, jak w roads.ts).
  const occupied: [number, number][] = [];
  if (hw.length >= 3) {
    const partnerDir = (l: NodeLink): [number, number] | null => {
      const c = chosen.find((c) => c.p === l || c.q === l);
      return c ? dirOf(c.p === l ? c.q : c.p) : null;
    };
    const norm = (x: number, z: number): [number, number] => {
      const len = Math.sqrt(x * x + z * z) || 1;
      return [x / len, z / len];
    };
    for (const X of hw) {
      for (const Y of hw) {
        if (X === Y || chosen.some((c) => (c.p === X && c.q === Y) || (c.p === Y && c.q === X))) continue;
        const [xx, xz] = dirOf(X);
        const [yx, yz] = dirOf(Y);
        if (yx * xz - yz * xx > 0) occupied.push(norm(xx + yx, xz + yz));
        else {
          const xp = partnerDir(X);
          const yp = partnerDir(Y);
          if (xp && yp) occupied.push(norm(xp[0] + yp[0], xp[1] + yp[1]));
        }
      }
    }
  }
  for (const p of pairs) {
    if (p.level === 0 || !exitWorthy) continue;
    const rx = -p.tz;
    const rz = p.tx;
    const own = (l: NodeLink) => (l.i === p.a[0] && l.j === p.a[1]) || (l.i === p.b[0] && l.j === p.b[1]);
    for (const side of [-1, 1] as const) {
      const edgeLink = links.find((l) => l.i === (side < 0 ? p.a : p.b)[0] && l.j === (side < 0 ? p.a : p.b)[1])!;
      if (lengthOf(edgeLink) < RAMP_MIN_EDGE) continue;
      for (const lateral of [-1, 1] as const) {
        const blocked = links.some((l) => {
          if (own(l)) return false;
          const [dx, dz] = dirOf(l);
          const c = dx * p.tx + dz * p.tz;
          const s = dx * rx + dz * rz;
          // Inna droga w tej ćwiartce biegnąca blisko autostrady przecięłaby zjazd.
          return side * c > 0 && lateral * s > 0 && Math.abs(s) < 0.57;
        }) || occupied.some(([dx, dz]) => side * (dx * p.tx + dz * p.tz) > -0.2 && lateral * (dx * rx + dz * rz) > -0.2);
        if (!blocked) p.ramps.push({ side, lateral, exit: side === -lateral });
      }
    }
  }

  const rampHalf = pairs.some((p) => p.ramps.length > 0) ? HALF.ramp : 0;
  const groundHalf = ground.reduce((m, l) => Math.max(m, HALF[l.kind]), rampHalf);
  const plaza = ground.length > 0 ? groundHalf + 2 : 0;

  // 4. Płyty mostów: nad wszystkim, co w węźle biegnie niżej.
  for (const p of pairs) {
    if (p.level === 0) continue;
    const rx = -p.tz;
    const rz = p.tx;
    const lower: { dx: number; dz: number; half: number }[] = [];
    for (const l of ground) {
      const [dx, dz] = dirOf(l);
      lower.push({ dx, dz, half: HALF[l.kind] });
    }
    for (const o of pairs) {
      if (o.level >= p.level) continue;
      lower.push({ dx: o.tx, dz: o.tz, half: HALF.highway }, { dx: -o.tx, dz: -o.tz, half: HALF.highway });
    }
    for (const o of pairs) {
      for (const slot of o.ramps) {
        const [dx, dz] = rampApproach(o, slot);
        lower.push({ dx, dz, half: HALF.ramp });
      }
    }
    let spanA = plaza > 0 ? plaza + 14 : 0;
    let spanB = spanA;
    for (const r of lower) {
      const c = r.dx * p.tx + r.dz * p.tz;
      const s = Math.abs(r.dx * rx + r.dz * rz);
      // Droga pod mostem jest w pasie autostrady na długości W / tg(kąta) (plus własna szerokość).
      const W = HALF.highway + r.half + 10;
      const along = Math.min(MAX_SPAN, (W * Math.abs(c) + r.half) / Math.max(s, 0.12) + 8);
      if (c < 0) spanA = Math.max(spanA, along);
      else spanB = Math.max(spanB, along);
    }
    p.spanA = spanA;
    p.spanB = spanB;
  }
  const maxSpan = pairs.reduce((m, p) => Math.max(m, p.spanA, p.spanB), 0);
  return { pairs, ground, plaza, maxSpan };
}
