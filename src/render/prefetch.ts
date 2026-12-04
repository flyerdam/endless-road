import { REGION_SIZE } from '../world/constants';
import { junctionShape } from '../world/junctionGeometry';
import type { World } from '../world/world';

/** Jak daleko przed pojazdem przygotowujemy dane (m). */
const LOOK_AHEAD = 2500;
/** Budżet czasu na klatkę (ms): po jego przekroczeniu kolejne zadania czekają na następną klatkę. */
const FRAME_BUDGET = 3;

/**
 * Wyprzedzające liczenie danych świata na wątku głównym: trasy sieci,
 * drogi węzłów, osady i trasy terenowe regionów, do których auto zaraz wjedzie. Bez tego pierwsze
 * zapytanie (HUD, drogowskazy, cruise) liczyłoby wszystko naraz i klatka
 * trwałaby kilkadziesiąt ms. Tu każde zadanie jest małe (jeden węzeł albo
 * jedna droga), a na klatkę wykonujemy ich tyle, ile mieści się w budżecie.
 */
export class Prefetcher {
  private queue: (() => void)[] = [];
  private lastKey = '';

  reset(): void {
    this.queue = [];
    this.lastKey = '';
  }

  /** Planuje zadania dla regionu przed pojazdem; wywoływać co klatkę. */
  update(world: World, x: number, z: number, fx: number, fz: number): void {
    const I = Math.floor((x + fx * LOOK_AHEAD) / REGION_SIZE);
    const J = Math.floor((z + fz * LOOK_AHEAD) / REGION_SIZE);
    const key = `${I},${J}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.plan(world, I, J);
    }
    // Przy długiej kolejce (wjazd w nowy obszar) budżet rośnie, żeby zdążyć przed autem.
    const budget = FRAME_BUDGET + Math.min(5, this.queue.length / 60);
    const start = performance.now();
    while (this.queue.length > 0 && performance.now() - start < budget) this.queue.shift()!();
  }

  get pending(): number {
    return this.queue.length;
  }

  private plan(world: World, I: number, J: number) {
    const q: (() => void)[] = [];
    // 0. Sieć szkieletowa (trasy autostrad i dróg krajowych) w drobnych kawałkach.
    world.roads.grid.warmup(I, J, q);
    // 1. Drogi węzłów w oknie 5 × 5 (potrzebne dalej do wszystkiego).
    // Każda droga osobno (kształt jednej drogi to kilka–kilkanaście ms), od razu po połączeniach węzła.
    for (let j = J - 2; j <= J + 2; j++) {
      for (let i = I - 2; i <= I + 2; i++) {
        q.push(() => {
          for (const l of world.roads.grid.links(i, j)) this.queue.unshift(() => void world.roads.edge(i, j, l.i, l.j, l.kind, l.routes));
        });
      }
    }
    // Zjazdy i kształty skrzyżowań tych węzłów (osobno: każde to kilka ms).
    for (let j = J - 2; j <= J + 2; j++) {
      for (let i = I - 2; i <= I + 2; i++) {
        q.push(() => void world.roads.rampsOf(i, j));
        q.push(() => void junctionShape(world.roads, i, j));
      }
    }
    // 2. Miasteczka (ulice) w oknie 3 × 3 i nazwy dalszych (drogowskazy).
    for (let j = J - 1; j <= J + 1; j++) for (let i = I - 1; i <= I + 1; i++) q.push(() => void world.settlements.town(i, j));
    // 3. Wsie, zakłady i gospodarstwa przy drogach regionu, po jednej drodze na zadanie.
    q.push(() => {
      for (const e of world.roads.edgesAround(I, J)) this.queue.unshift(() => void world.settlements.onEdge(e));
    });
    // 4. Trasy terenowe: magistrale po jednej na zadanie, potem trasy regionów okna.
    world.trails.warmup(I, J, q);
    // 5. Na końcu złożenie okna (już tanie, bo części są w pamięci podręcznej).
    q.push(() => void world.settlements.around(I, J));
    q.push(() => void world.roadsAround(I, J));
    this.queue = q;
  }
}
