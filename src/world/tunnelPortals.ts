import { REGION_SIZE } from './constants';
import type { RoadEdge } from './roads';
import type { World } from './world';

/**
 * Portale tuneli: płaszczyzny, na których kończy się przekop drogi, a zaczyna
 * nietknięta góra nad tunelem. Teren nie może łączyć dna przekopu z górą jednym
 * trójkątem (zasłoniłby wlot), więc siatka terenu jest na tej płaszczyźnie
 * przecinana (chunkGeometry.ts), a pionowy uskok przykrywa ściana czołowa
 * portalu ze skrzydłami (roadGeometry.ts).
 */
export interface Portal {
  /** Punkt na osi drogi w płaszczyźnie portalu i wysokość jezdni. */
  x: number;
  z: number;
  y: number;
  /** Kierunek w głąb tunelu (jednostkowy) i prawa normalna płaszczyzny. */
  ix: number;
  iz: number;
  rx: number;
  rz: number;
  /** Połowa szerokości drogi. */
  half: number;
  /** Zasięg ściany w poprzek drogi (m od osi): dalej przekop już nie sięga. */
  reach: number;
}

/** Wysokość wnętrza tunelu nad jezdnią (sklepienie, m). */
export const TUNNEL_HEIGHT = 7;

/** Zasięg przekopu w poprzek drogi: jezdnia, płaski pas, skarpa i rdzeń najrzadszej siatki (m). */
export const PORTAL_REACH = 60;

const cache = new WeakMap<World, Map<string, Portal[]>>();

/** Portal na początku (s = a) albo końcu (s = b) tunelu na drodze e. */
export function portalOf(e: RoadEdge, s: number, entry: boolean): Portal {
  let k = 0;
  while (k < e.count - 1 && e.ss[k]! < s) k++;
  // Płaszczyzna końca przekopu jest prostopadła do odcinka poza tunelem (patrz RoadField).
  const k0 = entry ? Math.max(0, k - 1) : k;
  const k1 = entry ? k : Math.min(e.count - 1, k + 1);
  let dx = e.xs[k1]! - e.xs[k0]!;
  let dz = e.zs[k1]! - e.zs[k0]!;
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  dx /= len;
  dz /= len;
  const ix = entry ? dx : -dx;
  const iz = entry ? dz : -dz;
  return { x: e.xs[k]!, z: e.zs[k]!, y: e.ys[k]!, ix, iz, rx: -iz, rz: ix, half: halfOf(e), reach: PORTAL_REACH };
}

function halfOf(e: RoadEdge): number {
  return e.kind === 'highway' ? 11.5 : e.kind === 'national' ? 4.5 : e.kind === 'regional' ? 3.75 : e.kind === 'ramp' ? 4.25 : 3;
}

/** Portale tuneli dróg przechodzących przez region (I, J). */
export function portalsAround(world: World, I: number, J: number): Portal[] {
  let byRegion = cache.get(world);
  if (!byRegion) cache.set(world, (byRegion = new Map()));
  const key = `${I},${J}`;
  let out = byRegion.get(key);
  if (!out) {
    out = [];
    for (const e of world.roadsAround(I, J)) {
      if (!e.tunnels) continue;
      for (const [a, b] of e.tunnels) out.push(portalOf(e, a, true), portalOf(e, b, false));
    }
    byRegion.set(key, out);
  }
  return out;
}

/** Portale, których płaszczyzna może przecinać prostokąt [x0, x1] × [z0, z1]. */
export function portalsNear(world: World, x0: number, z0: number, x1: number, z1: number): Portal[] {
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);
  return portalsAround(world, I, J).filter((p) => p.x + p.reach >= x0 && p.x - p.reach <= x1 && p.z + p.reach >= z0 && p.z - p.reach <= z1);
}

/**
 * Najniższa wysokość, do której może sięgać pionowa ściana terenu (fartuch
 * chunku) w punkcie (x, z): nad tunelem kończy się nad sklepieniem, żeby nie
 * przecinać tunelu w głębi góry. Poza tunelami −∞. Funkcja dla prostokąta
 * [x0, x1] × [z0, z1]; null, gdy żaden tunel go nie dotyka. spacing to rozstaw
 * wierzchołków fartucha: pas nad tunelem jest o tyle szerszy, żeby żaden odcinek
 * fartucha nie przeskoczył nad tunelem między dwoma wierzchołkami.
 */
export function tunnelRoofFloor(world: World, x0: number, z0: number, x1: number, z1: number, spacing: number): ((x: number, z: number) => number) | null {
  const I = Math.floor(x0 / REGION_SIZE);
  const J = Math.floor(z0 / REGION_SIZE);
  // Odcinki osi tunelu: ax, az, bx, bz, wysokość sklepienia, zasięg w poprzek.
  const segs: number[] = [];
  for (const e of world.roadsAround(I, J)) {
    if (!e.tunnels) continue;
    const reach = halfOf(e) + 4 + spacing;
    if (e.maxX + reach < x0 || e.minX - reach > x1 || e.maxZ + reach < z0 || e.minZ - reach > z1) continue;
    for (const [a, b] of e.tunnels) {
      for (let k = 0; k < e.count - 1; k++) {
        if (e.ss[k + 1]! < a || e.ss[k]! > b) continue;
        const ax = e.xs[k]!;
        const az = e.zs[k]!;
        const bx = e.xs[k + 1]!;
        const bz = e.zs[k + 1]!;
        if (Math.max(ax, bx) + reach < x0 || Math.min(ax, bx) - reach > x1 || Math.max(az, bz) + reach < z0 || Math.min(az, bz) - reach > z1) continue;
        segs.push(ax, az, bx, bz, Math.max(e.ys[k]!, e.ys[k + 1]!) + TUNNEL_HEIGHT + 1, reach);
      }
    }
  }
  if (segs.length === 0) return null;
  return (x, z) => {
    let floor = -Infinity;
    for (let q = 0; q < segs.length; q += 6) {
      const ax = segs[q]!;
      const az = segs[q + 1]!;
      const dx = segs[q + 2]! - ax;
      const dz = segs[q + 3]! - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const ex = ax + dx * t - x;
      const ez = az + dz * t - z;
      const r = segs[q + 5]!;
      if (ex * ex + ez * ez < r * r) floor = Math.max(floor, segs[q + 4]!);
    }
    return floor;
  };
}
