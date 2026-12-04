import type { Quality } from '../save';

export interface MenuHandlers {
  onContinue(): void;
  onNewSeed(seed: string): void;
  onVehicle(index: number): void;
  onQuality(q: Quality): void;
  onSound(on: boolean): void;
  onShare(): Promise<string>;
  onJournal(): void;
  /** Zaczyna bieżący świat od nowa (start, pusty dziennik i licznik). */
  onReset(): void;
}

/** Stan pokazywany w menu. */
export interface MenuState {
  seed: string;
  vehicle: number;
  quality: Quality;
  sound: boolean;
  continueLabel: string;
  /** Krótka informacja o bieżącym świecie (km, odkrycia). */
  info: string;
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
  private readonly worldInfo = $<HTMLParagraphElement>('#menu-world-info');
  private readonly resetButton = $<HTMLButtonElement>('#menu-reset');
  private continueLabel = 'Ruszaj';
  private loading = true;
  private statusTimer = 0;
  private resetTimer = 0;
  /** Seed bieżącego świata i informacja o nim. */
  private seed = '';
  private info = '';

  constructor(h: MenuHandlers) {
    // Jeden główny przycisk (i Enter w polu seeda): jeśli wpisany seed różni się
    // od bieżącego, rusza w nowy świat; inaczej wraca do jazdy.
    $<HTMLFormElement>('#seed-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.seedInput.blur();
      if (this.pendingSeed() !== null) h.onNewSeed(this.seedInput.value);
      else h.onContinue();
    });
    this.seedInput.addEventListener('input', () => this.showContinue());
    $<HTMLButtonElement>('#seed-random').addEventListener('click', () => {
      // UI może używać Math.random: losujemy tylko *wybór* seeda, nie świat.
      const word = RANDOM_WORDS[Math.floor(Math.random() * RANDOM_WORDS.length)]!;
      this.seedInput.value = `${word}-${Math.floor(Math.random() * 10000)}`;
      this.showContinue();
    });
    // Reset wymaga drugiego kliknięcia w ciągu kilku sekund.
    this.resetButton.addEventListener('click', () => {
      if (!this.resetButton.classList.contains('armed')) {
        this.armReset(true);
        this.resetTimer = window.setTimeout(() => this.armReset(false), 4000);
        return;
      }
      this.armReset(false);
      h.onReset();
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
  sync(state: MenuState): void {
    this.seed = state.seed;
    this.info = state.info;
    this.seedInput.value = state.seed;
    this.mark('#menu-vehicle', String(state.vehicle));
    this.mark('#menu-quality', state.quality);
    this.sound.checked = state.sound;
    this.continueLabel = state.continueLabel;
    this.armReset(false);
    this.showContinue();
  }

  /** Świat wokół auta jeszcze się wczytuje: przycisk startu czeka. */
  setLoading(on: boolean): void {
    this.loading = on;
    this.showContinue();
  }

  /** Wpisany seed, jeśli różni się od bieżącego świata (inaczej null). */
  private pendingSeed(): string | null {
    const v = this.seedInput.value.trim();
    return v !== '' && v !== this.seed ? v : null;
  }

  private showContinue(): void {
    const pending = this.pendingSeed();
    this.worldInfo.classList.toggle('pending', pending !== null);
    this.worldInfo.textContent = pending !== null ? `Nowy świat: „${pending}”. Obecna podróż zostaje zapisana i można do niej wrócić, wpisując „${this.seed}”.` : this.info;
    if (pending !== null) {
      // Nowy seed można zatwierdzić od razu, nawet gdy obecny świat jeszcze się wczytuje.
      this.continueButton.disabled = false;
      this.continueButton.textContent = `Ruszaj w świat „${pending}”`;
      return;
    }
    this.continueButton.disabled = this.loading;
    this.continueButton.textContent = this.loading ? 'Wczytywanie świata…' : this.continueLabel;
  }

  private armReset(on: boolean): void {
    window.clearTimeout(this.resetTimer);
    this.resetButton.classList.toggle('armed', on);
    this.resetButton.textContent = on ? 'Na pewno? Kliknij jeszcze raz' : 'Zacznij ten świat od nowa';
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
