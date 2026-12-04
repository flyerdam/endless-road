import { GENERATOR_VERSION } from './core/version';

/** Odwiedzone miejsce w dzienniku odkryć. */
export interface Discovery {
  id: string;
  name: string;
  kind: string;
  x: number;
  z: number;
  /** Przejechane km (w tym świecie) w chwili odkrycia. */
  km: number;
  /** Data odkrycia (ms od epoki). */
  at: number;
  /** Wersja generatora, w której miejsce odkryto (brak = 1, sprzed tego pola). */
  generator?: number;
}

/** Czy wpis dziennika pochodzi z bieżącej wersji świata. */
export function isCurrentDiscovery(d: Discovery): boolean {
  return (d.generator ?? 1) === GENERATOR_VERSION;
}

export type Quality = 'low' | 'medium' | 'high';

/** Stan gry zapisywany w localStorage (bez zapisu sieciowego). */
export interface SaveData {
  version: 1;
  generator: number;
  seed: string;
  x: number;
  z: number;
  yaw: number;
  vehicle: number;
  time: number;
  sound: boolean;
  quality: Quality;
  /** Dziennik i przejechane km osobno dla każdego seeda. */
  discoveries: Record<string, Discovery[]>;
  distance: Record<string, number>;
}

const KEY = 'endless-road:save';

export function defaultSave(): SaveData {
  return {
    version: 1,
    generator: GENERATOR_VERSION,
    seed: 'endless road',
    x: NaN,
    z: NaN,
    yaw: 0,
    vehicle: 0,
    time: 0.34,
    sound: true,
    quality: 'medium',
    discoveries: {},
    distance: {},
  };
}

/** Wynik wczytania zapisu. */
export interface LoadedSave {
  data: SaveData;
  /**
   * Zapis pochodzi z innej wersji generatora. Pozycja zostaje (gra stawia auto
   * na najbliższej drodze nowego świata), dziennik też, ale jego wpisy dotyczą
   * już nieistniejących miejsc.
   */
  worldChanged: boolean;
}

/** Zamienia surowy JSON z localStorage na poprawny zapis bieżącej wersji. */
export function migrateSave(raw: string | null): LoadedSave {
  if (!raw) return { data: defaultSave(), worldChanged: false };
  try {
    const data = JSON.parse(raw) as Partial<SaveData> | null;
    if (!data || typeof data !== 'object' || data.version !== 1) return { data: defaultSave(), worldChanged: false };
    const merged = { ...defaultSave(), ...data } as SaveData;
    if (!Number.isFinite(merged.x) || !Number.isFinite(merged.z)) {
      merged.x = NaN;
      merged.z = NaN;
    }
    const worldChanged = merged.generator !== GENERATOR_VERSION;
    merged.generator = GENERATOR_VERSION;
    return { data: merged, worldChanged };
  } catch {
    return { data: defaultSave(), worldChanged: false };
  }
}

/** Wczytuje zapis; przy braku, błędzie albo nieznanym formacie zwraca domyślny. */
export function loadSave(): LoadedSave {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Zablokowany localStorage: gra startuje od zera.
  }
  return migrateSave(raw);
}

/** Świat, dla którego zapisano jakiś postęp (dziennik albo kilometry). */
export interface SavedWorld {
  seed: string;
  km: number;
  discoveries: number;
  /** Ile bajtów w localStorage zajmuje postęp tego świata (szacunek z JSON). */
  bytes: number;
}

/**
 * Wszystkie światy z zapisanym postępem (choć 1 m przejechany albo jedno odkrycie),
 * od najdłużej jeżdżonego. Puste wpisy, np. po resecie, pomijamy.
 */
export function savedWorlds(data: SaveData): SavedWorld[] {
  const seeds = new Set([...Object.keys(data.discoveries), ...Object.keys(data.distance)]);
  const encoder = new TextEncoder();
  return [...seeds]
    .map((seed) => {
      const discoveries = data.discoveries[seed] ?? [];
      const km = (data.distance[seed] ?? 0) / 1000;
      const bytes = encoder.encode(JSON.stringify({ [seed]: { discoveries, km } })).length;
      return { seed, km, discoveries: discoveries.length, bytes };
    })
    .filter((w) => w.km > 0 || w.discoveries > 0)
    .sort((a, b) => b.km - a.km || a.seed.localeCompare(b.seed));
}

/** Usuwa postęp jednego świata (dziennik i kilometry). Zmienia `data` w miejscu. */
export function forgetWorld(data: SaveData, seed: string): void {
  delete data.discoveries[seed];
  delete data.distance[seed];
}

export function writeSave(data: SaveData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Pełny albo zablokowany localStorage: gra działa dalej bez zapisu.
  }
}
