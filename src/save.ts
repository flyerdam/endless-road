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

/** Wczytuje zapis; przy braku, błędzie albo starej wersji zwraca domyślny. */
export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultSave();
    const data = JSON.parse(raw) as Partial<SaveData>;
    if (data.version !== 1) return defaultSave();
    const merged = { ...defaultSave(), ...data } as SaveData;
    // Inna wersja generatora to inny świat: pozycja traci sens, dziennik zostaje.
    if (merged.generator !== GENERATOR_VERSION) {
      merged.x = NaN;
      merged.z = NaN;
      merged.generator = GENERATOR_VERSION;
    }
    return merged;
  } catch {
    return defaultSave();
  }
}

export function writeSave(data: SaveData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Pełny albo zablokowany localStorage: gra działa dalej bez zapisu.
  }
}
