import type { Quality } from '../save';

export interface MenuHandlers {
  onContinue(): void;
  onNewSeed(seed: string): void;
  onVehicle(index: number): void;
  onQuality(q: Quality): void;
  onSound(on: boolean): void;
  onShare(): Promise<string>;
  onJournal(): void;
}

const RANDOM_WORDS = ['mazury', 'bieszczady', 'kaszuby', 'roztocze', 'podlasie', 'jura', 'pieniny', 'warmia', 'suwalszczyzna', 'beskidy', 'kurpie', 'żuławy'];

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

/** Menu startowe i menu pauzy (Esc): seed, pojazd, jakość, dźwięk, link, dziennik. */
export class Menu {
  private readonly root = $<HTMLDivElement>('#menu');
  private readonly seedInput = $<HTMLInputElement>('#seed-input');
  private readonly status = $<HTMLParagraphElement>('#menu-status');
  private readonly sound = $<HTMLInputElement>('#menu-sound');
  private readonly continueButton = $<HTMLButtonElement>('#menu-continue');
  private continueLabel = 'Ruszaj';
  private loading = true;
  private statusTimer = 0;

  constructor(h: MenuHandlers) {
    this.continueButton.addEventListener('click', () => h.onContinue());
    $<HTMLFormElement>('#seed-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.seedInput.blur();
      h.onNewSeed(this.seedInput.value);
    });
    $<HTMLButtonElement>('#seed-random').addEventListener('click', () => {
      // UI może używać Math.random: losujemy tylko *wybór* seeda, nie świat.
      const word = RANDOM_WORDS[Math.floor(Math.random() * RANDOM_WORDS.length)]!;
      this.seedInput.value = `${word}-${Math.floor(Math.random() * 10000)}`;
    });
    this.choice('#menu-vehicle', (v) => h.onVehicle(Number(v)));
    this.choice('#menu-quality', (v) => h.onQuality(v as Quality));
    this.sound.addEventListener('change', () => h.onSound(this.sound.checked));
    $<HTMLButtonElement>('#menu-share').addEventListener('click', () => {
      void h.onShare().then((msg) => this.say(msg));
    });
    $<HTMLButtonElement>('#menu-journal').addEventListener('click', () => h.onJournal());
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.root.hidden = false;
  }

  close(): void {
    this.root.hidden = true;
  }

  /** Odświeża stan kontrolek (po wczytaniu zapisu albo zmianie z klawiatury). */
  sync(state: { seed: string; vehicle: number; quality: Quality; sound: boolean; continueLabel: string }): void {
    this.seedInput.value = state.seed;
    this.mark('#menu-vehicle', String(state.vehicle));
    this.mark('#menu-quality', state.quality);
    this.sound.checked = state.sound;
    this.continueLabel = state.continueLabel;
    this.showContinue();
  }

  /** Świat wokół auta jeszcze się wczytuje: przycisk startu czeka. */
  setLoading(on: boolean): void {
    this.loading = on;
    this.showContinue();
  }

  private showContinue(): void {
    this.continueButton.disabled = this.loading;
    this.continueButton.textContent = this.loading ? 'Wczytywanie świata…' : this.continueLabel;
  }

  say(text: string, ms = 4000): void {
    this.status.textContent = text;
    window.clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => (this.status.textContent = ''), ms);
  }

  private choice(sel: string, cb: (value: string) => void) {
    $<HTMLDivElement>(sel).addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest('button');
      if (!button?.dataset.value) return;
      this.mark(sel, button.dataset.value);
      cb(button.dataset.value);
    });
  }

  private mark(sel: string, value: string) {
    for (const b of $<HTMLDivElement>(sel).querySelectorAll('button')) b.classList.toggle('active', b.dataset.value === value);
  }
}
