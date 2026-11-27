/** Zlecenie wygenerowania chunku (wątek główny → worker). */
export interface ChunkRequest {
  id: number;
  seed: number;
  cx: number;
  cz: number;
  lod: number;
}

/** Wynik generacji (worker → wątek główny). Tablice są przekazywane bez kopiowania. */
export interface ChunkResponse {
  id: number;
  cx: number;
  cz: number;
  lod: number;
  /** Teren. */
  positions: Float32Array;
  colors: Uint8Array;
  vertexCount: number;
  minY: number;
  maxY: number;
  /** Drogi (puste tablice, jeśli w chunku nie ma dróg). */
  roadPositions: Float32Array;
  roadColors: Uint8Array;
  roadVertexCount: number;
  /** Obiekty: budynki i drzewa; glow = 255 dla okien. */
  objectPositions: Float32Array;
  objectColors: Uint8Array;
  objectGlow: Uint8Array;
  objectVertexCount: number;
  /** Obrysy budynków (FOOTPRINT_STRIDE liczb na budynek), do kolizji na wątku głównym. */
  objectFootprints: Float32Array;
  /** Czas generacji w ms (do statystyk). */
  ms: number;
}
