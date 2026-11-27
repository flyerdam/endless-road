import type { RoadKind } from './roads';

/**
 * Wspólne wymiary przekroju jezdni: z nich korzysta geometria dróg
 * (to, co widać) i fizyka pojazdu (to, po czym się jedzie).
 * Odległości liczone od osi drogi; dodatnie w prawo od kierunku a → b.
 */

/** Środki pasów ruchu po prawej stronie osi (lewa strona to lustro). */
export const LANE_OFFSETS: Record<RoadKind, readonly number[]> = {
  highway: [3.825, 7.325],
  national: [1.7375],
  regional: [1.5375],
  // Zjazd jest jednokierunkowy i ma jeden pas pośrodku.
  ramp: [0],
  local: [1.5],
};

/** Połowa grubości betonowej bariery w pasie rozdziału autostrady (m). */
export const BARRIER_HALF = 0.3;
export const BARRIER_HEIGHT = 0.9;

/** Jezdnię (i barierę) kończymy w tej części promienia placu skrzyżowania. */
export const JUNCTION_TRIM = 0.85;

/** O ile jezdnia na najbliższym LOD leży nad spłaszczonym terenem (m). */
export const ROAD_SURFACE_OFFSET = 0.06;
