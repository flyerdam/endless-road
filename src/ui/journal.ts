import type { Discovery } from '../save';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

/** Dziennik odkryć: odwiedzone miejscowości i zakłady w bieżącym świecie. */
export class JournalView {
  private readonly root = $<HTMLDivElement>('#journal');
  private readonly list = $<HTMLOListElement>('#journal-list');
  private readonly summary = $<HTMLParagraphElement>('#journal-summary');

  constructor(onClose: () => void) {
    $<HTMLButtonElement>('#journal-close').addEventListener('click', onClose);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  close(): void {
    this.root.hidden = true;
  }

  open(seed: string, entries: readonly Discovery[], km: number): void {
    this.root.hidden = false;
    const towns = entries.filter((d) => d.kind !== 'zakład').length;
    this.summary.textContent =
      `Świat „${seed}”: ${towns} ${plural(towns, 'miejscowość', 'miejscowości', 'miejscowości')}, ` +
      `${entries.length - towns} ${plural(entries.length - towns, 'zakład', 'zakłady', 'zakładów')}, przejechane ${km.toFixed(1)} km.`;
    this.list.replaceChildren();
    if (entries.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'Jeszcze nic. Wjedź do pierwszej miejscowości.';
      this.list.append(li);
      return;
    }
    for (const d of [...entries].reverse()) {
      const li = document.createElement('li');
      li.append(`${d.name} `);
      const kind = document.createElement('span');
      kind.className = 'kind';
      kind.textContent = `${d.kind} · ${d.km.toFixed(1)} km`;
      li.append(kind);
      this.list.append(li);
    }
  }
}

/** Polska odmiana liczebnika: 1 zakład, 2 zakłady, 5 zakładów. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}
