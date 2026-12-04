/**
 * Sterowanie na telefonie i tablecie: przyciski na ekranie udające klawisze.
 * Lewa strona: skręt (◀ ▶), prawa: gaz, hamulec (po zatrzymaniu cofa) i ręczny.
 * U góry pasek akcji: cruise, kamera, mapa, światła, powrót na drogę.
 *
 * Każdy przycisk to wirtualny kod klawisza: przytrzymanie trafia do sterowania
 * jazdą (jak wciśnięty klawisz), a samo wciśnięcie do skrótów gry (jak keydown),
 * więc dotyk zachowuje się dokładnie tak jak klawiatura, także w trybie cruise.
 */
export interface TouchHandlers {
  /** Klawisz wciśnięty (true) albo puszczony (false). */
  hold(code: string, down: boolean): void;
  /** Jednorazowe wciśnięcie: skrót gry. */
  command(code: string): void;
}

interface ButtonDef {
  code: string;
  label: string;
  title: string;
  className: string;
}

const DRIVE: ButtonDef[] = [
  { code: 'KeyA', label: '◀', title: 'W lewo', className: 'tc-steer tc-left' },
  { code: 'KeyD', label: '▶', title: 'W prawo', className: 'tc-steer tc-right' },
  { code: 'Space', label: 'P', title: 'Ręczny', className: 'tc-handbrake' },
  { code: 'KeyS', label: 'Hamulec', title: 'Hamulec / wsteczny', className: 'tc-pedal tc-brake' },
  { code: 'KeyW', label: 'Gaz', title: 'Gaz', className: 'tc-pedal tc-gas' },
];

const ACTIONS: ButtonDef[] = [
  { code: 'KeyC', label: 'Cruise', title: 'Cruise: auto jedzie samo', className: 'tc-action tc-cruise' },
  { code: 'KeyV', label: '🎥', title: 'Kamera', className: 'tc-action' },
  { code: 'KeyM', label: '🗺', title: 'Mapa', className: 'tc-action' },
  { code: 'KeyL', label: '💡', title: 'Światła', className: 'tc-action' },
  { code: 'KeyR', label: '↺', title: 'Powrót na drogę', className: 'tc-action' },
];

/** Czy urządzenie ma ekran dotykowy jako główne wejście. */
export function prefersTouch(): boolean {
  if (new URLSearchParams(window.location.search).get('touch') === '1') return true;
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly cruiseButton: HTMLButtonElement;
  private enabled = false;
  private visible = true;
  private cruise = false;

  constructor(
    parent: HTMLElement,
    private readonly h: TouchHandlers,
  ) {
    this.root = document.createElement('div');
    this.root.id = 'touch-controls';
    this.root.hidden = true;

    const left = this.group('tc-left-group', DRIVE.slice(0, 2));
    const right = this.group('tc-right-group', DRIVE.slice(2));
    const actions = this.group('tc-actions', ACTIONS);
    this.cruiseButton = actions.querySelector('.tc-cruise')!;
    this.root.append(left, right, actions);
    parent.appendChild(this.root);

    // Długie przytrzymanie nie otwiera menu kontekstowego ani lupy.
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    // Ekran dotykowy w laptopie: sterowanie pojawia się przy pierwszym dotyku.
    window.addEventListener('touchstart', () => this.setEnabled(true), { passive: true, once: true });
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    document.body.classList.toggle('touch', on);
    this.root.hidden = !on;
  }

  /** Pokazuje przyciski jazdy (ukryte w menu i w locie swobodnym). */
  setVisible(on: boolean): void {
    if (this.visible === on) return;
    this.visible = on;
    this.root.classList.toggle('tc-idle', !on);
    if (!on) this.releaseAll();
  }

  setCruise(on: boolean): void {
    if (this.cruise === on) return;
    this.cruise = on;
    this.cruiseButton.classList.toggle('on', on);
    this.root.classList.toggle('tc-cruising', on);
  }

  private readonly held = new Map<number, HTMLButtonElement>();

  private releaseAll() {
    for (const [, b] of this.held) this.up(b);
    this.held.clear();
  }

  private up(b: HTMLButtonElement) {
    if (!b.classList.contains('down')) return;
    b.classList.remove('down');
    this.h.hold(b.dataset.code!, false);
  }

  private group(className: string, defs: ButtonDef[]): HTMLDivElement {
    const g = document.createElement('div');
    g.className = className;
    for (const d of defs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = d.className;
      b.textContent = d.label;
      b.title = d.title;
      b.setAttribute('aria-label', d.title);
      b.dataset.code = d.code;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        // Palec może zjechać z przycisku: puszczenie i tak trafi tutaj.
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          // Wskaźnik już zniknął: puszczenie i tak przyjdzie.
        }
        this.held.set(e.pointerId, b);
        b.classList.add('down');
        this.h.hold(d.code, true);
        this.h.command(d.code);
      });
      const release = (e: PointerEvent) => {
        if (this.held.get(e.pointerId) !== b) return;
        this.held.delete(e.pointerId);
        if (![...this.held.values()].includes(b)) this.up(b);
      };
      b.addEventListener('pointerup', release);
      b.addEventListener('pointercancel', release);
      g.appendChild(b);
    }
    return g;
  }
}
