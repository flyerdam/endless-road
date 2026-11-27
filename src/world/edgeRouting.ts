import { WATER_LEVEL, type Terrain } from './terrain';
import type { LinkKind } from './regions';

/**
 * Trasowanie drogi sieci w terenie (silnik świata v2, krok 2.3).
 *
 * Droga z węzła A do B przebiega przez korytarz wokół cięciwy A–B. Wzdłuż
 * cięciwy co `station` metrów stoją „stacje”, a na każdej kilkanaście
 * możliwych przesunięć w bok. Programowanie dynamiczne wybiera najtańszy
 * przebieg: koszt rośnie z długością, podjazdami (zwłaszcza powyżej limitu
 * nachylenia klasy drogi), wodą i nagłą zmianą przesunięcia (ciasny łuk).
 *
 * Skutek: na równinie droga jest prawie prosta, wśród wzgórz trzyma się dolin
 * i obchodzi wzniesienia, a pod stromą górę wspina się zakosami w poprzek
 * korytarza. Autostrada ma wąski korytarz i wysoką karę za łuki, więc teren
 * pokonuje głównie nasypami i przekopami (ogranicznik nachylenia profilu).
 *
 * Brak przecięć: punkt trasy musi leżeć wyraźnie bliżej własnej cięciwy niż
 * każdej innej cięciwy sieci w okolicy. Gdyby dwie drogi się przecięły,
 * punkt przecięcia byłby bliżej każdej z dwóch cięciw niż drugiej, co jest
 * niemożliwe. Wszystkie działania to +, −, ×, ÷ i sqrt, więc wynik jest
 * identyczny w każdej przeglądarce.
 */

export interface Routing {
  /** Odstęp stacji wzdłuż cięciwy (m). */
  station: number;
  /** Połowa szerokości korytarza jako ułamek długości cięciwy… */
  corridor: number;
  /** …ale nie więcej niż tyle metrów. */
  maxCorridor: number;
  /** Liczba przesunięć po każdej stronie cięciwy. */
  lanes: number;
  /** Kara za podjazd: × długość × nachylenie terenu. */
  gradeCost: number;
  /** Dodatkowa kara za nachylenie terenu powyżej limitu klasy drogi. */
  steepCost: number;
  /** Kara za zmianę przesunięcia między stacjami: × (Δ)² / station. */
  lateralCost: number;
  /** Kara za krzywiznę (druga różnica przesunięć): × (Δ²)² / station. */
  curveCost: number;
  /** Kara za odcinek nad wodą (grobla): × długość. */
  waterCost: number;
}

export const ROUTING: Record<LinkKind, Routing> = {
  highway: { station: 250, corridor: 0.08, maxCorridor: 600, lanes: 5, gradeCost: 3, steepCost: 25, lateralCost: 1, curveCost: 12, waterCost: 3 },
  national: { station: 150, corridor: 0.16, maxCorridor: 900, lanes: 8, gradeCost: 9, steepCost: 60, lateralCost: 0.2, curveCost: 2.5, waterCost: 2 },
  regional: { station: 120, corridor: 0.2, maxCorridor: 1000, lanes: 8, gradeCost: 12, steepCost: 80, lateralCost: 0.1, curveCost: 1.2, waterCost: 2 },
};

/** Największe możliwe odejście drogi sieci od cięciwy (m), z zapasem na wygładzenie łuków. */
export const MAX_ROUTE_DEVIATION = Math.max(...Object.values(ROUTING).map((r) => r.maxCorridor)) + 60;

/** Cięciwa innej drogi: ax, az, bx, bz. */
export type Chord = readonly [number, number, number, number];

/** O ile punkt trasy musi być bliżej własnej cięciwy niż cudzej (m): zapas na łuki i szerokość jezdni. */
const CLEARANCE = 70;
/**
 * Na tej części długości (od każdego końca) korytarz rozszerza się od zera do
 * pełnej szerokości, kwadratowo: droga wychodzi z węzła wzdłuż cięciwy (albo
 * stycznej autostrady) i dopiero dalej odchodzi w bok, bez ostrego łuku przy węźle.
 */
const TAPER = 0.3;

function pointSegmentDist2(px: number, pz: number, c: Chord): number {
  const dx = c[2] - c[0];
  const dz = c[3] - c[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - c[0]) * dx + (pz - c[1]) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const ex = c[0] + dx * t - px;
  const ez = c[1] + dz * t - pz;
  return ex * ex + ez * ez;
}

/**
 * Punkty kontrolne drogi od A do B (pierwszy to A, ostatni to B).
 * `others`: cięciwy innych dróg sieci, które mogą leżeć blisko korytarza.
 */
export function routeEdge(
  terrain: Terrain,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  maxGrade: number,
  r: Routing,
  others: readonly Chord[],
): [number, number][] {
  const dx = bx - ax;
  const dz = bz - az;
  const L = Math.sqrt(dx * dx + dz * dz);
  const ux = dx / L;
  const uz = dz / L;
  const nx = -uz;
  const nz = ux;
  const K = Math.max(2, Math.round(L / r.station));
  const H = r.lanes;
  const M = H * 2 + 1;
  const W = Math.min(L * r.corridor, r.maxCorridor);

  // Tylko cięciwy, które w ogóle mogą być blisko korytarza.
  const reach = W + CLEARANCE * 2;
  const minX = Math.min(ax, bx) - reach;
  const maxX = Math.max(ax, bx) + reach;
  const minZ = Math.min(az, bz) - reach;
  const maxZ = Math.max(az, bz) + reach;
  const near = others.filter((c) => Math.max(c[0], c[2]) >= minX && Math.min(c[0], c[2]) <= maxX && Math.max(c[1], c[3]) >= minZ && Math.min(c[1], c[3]) <= maxZ);

  const n = (K + 1) * M;
  const px = new Float64Array(n);
  const pz = new Float64Array(n);
  const ph = new Float64Array(n);
  const off = new Float64Array(n);
  const ok = new Uint8Array(n);
  for (let k = 0; k <= K; k++) {
    const t = k / K;
    const edge = Math.min(1, t / TAPER, (1 - t) / TAPER);
    const taper = edge * edge;
    const cx = ax + dx * t;
    const cz = az + dz * t;
    for (let m = 0; m < M; m++) {
      const s = k * M + m;
      const o = ((m - H) / H) * W * taper;
      // Na końcach (i na samej cięciwie) zawsze jest dozwolony punkt cięciwy.
      if ((k === 0 || k === K) && m !== H) continue;
      const x = cx + nx * o;
      const z = cz + nz * o;
      let valid = true;
      if (m !== H) {
        const need = Math.abs(o) + CLEARANCE;
        const need2 = need * need;
        for (const c of near) {
          if (pointSegmentDist2(x, z, c) <= need2) {
            valid = false;
            break;
          }
        }
      }
      if (!valid) continue;
      ok[s] = 1;
      px[s] = x;
      pz[s] = z;
      off[s] = o;
      ph[s] = terrain.heightAt(x, z);
    }
  }

  // Programowanie dynamiczne drugiego rzędu: stan to (stacja k, przesunięcie
  // na k−1, przesunięcie na k), żeby karać krzywiznę, a nie tylko odejście.
  const MM = M * M;
  const best = new Float64Array((K + 1) * MM).fill(Infinity);
  const prev = new Int32Array((K + 1) * MM).fill(-1);
  const segCost = (sa: number, sb: number) => {
    const ex = px[sb]! - px[sa]!;
    const ez = pz[sb]! - pz[sa]!;
    const len = Math.sqrt(ex * ex + ez * ez);
    const grade = Math.abs(ph[sb]! - ph[sa]!) / len;
    const wet = ph[sb]! < WATER_LEVEL + 0.5 ? r.waterCost : 0;
    const lat = off[sb]! - off[sa]!;
    return len * (1 + r.gradeCost * grade + r.steepCost * Math.max(0, grade - maxGrade) + wet) + (r.lateralCost * lat * lat) / r.station;
  };
  // Stacja 1: poprzednikiem jest zawsze środek (węzeł A).
  for (let b = 0; b < M; b++) {
    const sb = M + b;
    if (ok[sb]) best[1 * MM + H * M + b] = segCost(H, sb);
  }
  for (let k = 2; k <= K; k++) {
    for (let c = 0; c < M; c++) {
      const sc = k * M + c;
      if (!ok[sc]) continue;
      for (let b = 0; b < M; b++) {
        const sb = (k - 1) * M + b;
        if (!ok[sb]) continue;
        const step = segCost(sb, sc);
        for (let a = 0; a < M; a++) {
          const from = (k - 1) * MM + a * M + b;
          const base = best[from]!;
          if (base === Infinity) continue;
          const bend = off[sc]! - 2 * off[sb]! + off[(k - 2) * M + a]!;
          const cost = base + step + (r.curveCost * bend * bend) / r.station;
          const to = k * MM + b * M + c;
          if (cost < best[to]!) {
            best[to] = cost;
            prev[to] = from;
          }
        }
      }
    }
  }

  // Najlepszy stan kończący się w węźle B, potem cofanie po poprzednikach.
  let end = -1;
  for (let b = 0; b < M; b++) {
    const st = K * MM + b * M + H;
    if (best[st]! < Infinity && (end < 0 || best[st]! < best[end]!)) end = st;
  }
  const offs = new Array<number>(K + 1).fill(H);
  let st = end;
  for (let k = K; k >= 1 && st >= 0; k--) {
    const local = st - k * MM;
    offs[k] = local % M;
    offs[k - 1] = (local - (local % M)) / M;
    st = prev[st]!;
  }
  const pts: [number, number][] = [[ax, az]];
  for (let k = 1; k <= K; k++) {
    const m = offs[k]!;
    const st = k * M + m;
    pts.push([px[st]!, pz[st]!]);
  }
  // Końce dokładnie w węzłach (bez błędu zaokrąglenia ax + dx · 1).
  pts[0] = [ax, az];
  pts[pts.length - 1] = [bx, bz];
  return pts;
}
