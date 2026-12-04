import type { Exit } from '../vehicle/route';
import type { RoadLabel } from '../world/roadNames';

/** Drogowskazy pokazujemy tyle metrów przed skrzyżowaniem. */
export const SIGNPOST_DISTANCE = 900;

/**
 * Panel drogowskazów przed skrzyżowaniem: strzałka, numer drogi, cel
 * i odległość. Zielone tło dla autostrad, niebieskie dla pozostałych dróg
 * (jak na polskich drogowskazach). Wybrany wylot jest podświetlony.
 */
export class SignpostView {
  private readonly root: HTMLDivElement;
  private lastKey = '';

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'signpost';
    this.root.hidden = true;
    parent.appendChild(this.root);
  }

  hide(): void {
    this.root.hidden = true;
    this.lastKey = '';
  }

  render(current: RoadLabel | null, exits: Exit[], selectedId: string | null, remaining: number, cruise: boolean): void {
    if (exits.length === 0 || remaining > SIGNPOST_DISTANCE || remaining < 12) {
      this.hide();
      return;
    }
    const dist = remaining > 100 ? `${Math.round(remaining / 50) * 50} m` : `${Math.round(remaining)} m`;
    const key = `${current?.text}|${dist}|${selectedId}|${cruise}|${exits.map((x) => x.leg.edge.id).join(',')}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.root.hidden = false;
    this.root.replaceChildren();

    const head = document.createElement('div');
    head.className = 'signpost-head';
    // Na autostradzie decyzja zapada na początku zjazdu, przed samym węzłem.
    head.textContent = exits.some((x) => x.branch > 0) ? `Zjazd za ${dist}` : `Skrzyżowanie za ${dist}`;
    this.root.append(head);

    for (const x of exits) {
      const row = document.createElement('div');
      row.className = `signpost-row ${x.label.kind}${x.leg.edge.id === selectedId ? ' selected' : ''}`;
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = x.leg.edge.ramp?.exit ? '↗' : x.arrow;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = x.label.text;
      const dest = document.createElement('span');
      dest.className = 'dest';
      dest.textContent = x.destination;
      const km = document.createElement('span');
      km.className = 'km';
      km.textContent = `${(x.distance / 1000).toFixed(x.distance < 10000 ? 1 : 0)} km`;
      row.append(arrow, badge, dest, km);
      this.root.append(row);
    }
    if (cruise && exits.length > 1) {
      const foot = document.createElement('div');
      foot.className = 'signpost-head';
      foot.textContent = document.body.classList.contains('touch') ? '◀/▶ wybór kierunku' : '←/→ wybór kierunku';
      this.root.append(foot);
    }
  }
}
