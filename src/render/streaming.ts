import * as THREE from 'three';
import { CHUNK_SIZE } from '../world/constants';
import type { ChunkResponse } from '../worker/protocol';
import type { Footprint } from '../vehicle/ground';
import { FOOTPRINT_STRIDE } from '../world/objectGeometry';
import type { ChunkWorkerPool } from './workerPool';

/** Domyślny promień widoczności w chunkach (od kamery do środka chunku). */
export const VIEW_RADIUS = 8;
/** Największy promień dostępny w ustawieniach jakości. */
export const MAX_VIEW_RADIUS = 10;
/** Chunki zwalniamy dopiero dalej niż promień widoczności: histereza przy krawędzi. */
const UNLOAD_MARGIN = 1.5;
/** Granice LOD w chunkach: < 1.6 → LOD 0, < 4.2 → LOD 1, dalej LOD 2. */
const LOD_DISTANCES = [1.6, 4.2];
/** Strefa wokół granicy LOD, w której trzymamy obecny LOD (bez migotania). */
const LOD_HYSTERESIS = 0.3;
/** Ile gotowych chunków wolno wgrać do GPU w jednej klatce. */
const MAX_UPLOADS_PER_FRAME = 4;
/** Ile zwolnionych chunków trzymamy na wypadek zawracania. */
const LRU_CAPACITY = 64;

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  mesh: THREE.Object3D | null;
  lod: number;
  pendingLod: number;
  token: number;
}

interface Candidate {
  entry: ChunkEntry;
  lod: number;
  priority: number;
}

export interface StreamerStats {
  loaded: number;
  inFlight: number;
  waiting: number;
  avgGenMs: number;
}

function lodFor(dist: number, current: number): number {
  let lod = LOD_DISTANCES.findIndex((d) => dist < d);
  if (lod === -1) lod = LOD_DISTANCES.length;
  if (current >= 0 && Math.abs(current - lod) === 1) {
    const boundary = LOD_DISTANCES[Math.min(current, lod)]!;
    if (Math.abs(dist - boundary) < LOD_HYSTERESIS) return current;
  }
  return lod;
}

/** Przesunięcia (dx, dz) wokół chunku kamery, posortowane od najbliższych. */
function buildOffsets(radius: number): [number, number][] {
  const r = Math.ceil(radius) + 1;
  const offsets: [number, number][] = [];
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) offsets.push([dx, dz]);
  return offsets.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
}

/**
 * Wczytuje i zwalnia chunki terenu wokół kamery: wybiera LOD według
 * odległości, zleca generację workerom (najpierw to, co przed maską),
 * wgrywa wyniki z limitem na klatkę i trzyma ostatnio zwolnione chunki w LRU.
 *
 * Współrzędne świata są liczone w double; siatki leżą względem „origin”
 * (floating origin), żeby float32 na GPU nie drgał daleko od (0, 0).
 */
export class ChunkStreamer {
  readonly group = new THREE.Group();

  private readonly entries = new Map<string, ChunkEntry>();
  private readonly lru = new Map<string, { mesh: THREE.Object3D; lod: number }>();
  private readonly offsets = buildOffsets(MAX_VIEW_RADIUS);
  /** Promień widoczności w chunkach (ustawienie jakości). */
  viewRadius = VIEW_RADIUS;
  private ready: { entry: ChunkEntry; response: ChunkResponse; token: number }[] = [];
  private seed = 0;
  private generation = 0;
  private nextToken = 1;
  private originX = 0;
  private originZ = 0;
  private avgGenMs = 0;
  private waiting = 0;

  constructor(
    private readonly pool: ChunkWorkerPool,
    private readonly terrainMaterial: THREE.Material,
    private readonly roadMaterial: THREE.Material,
    private readonly objectMaterial: THREE.Material,
  ) {}

  /** Nowy świat: zwalnia wszystko i ignoruje spóźnione wyniki starego seeda. */
  reset(seed: number): void {
    // Siatki starego świata trzeba też zdjąć ze sceny: samo dispose() zwalnia bufory GPU,
    // ale three.js wgrałby je ponownie przy następnym renderze i stary świat nakładałby
    // się na nowy (drogi pod terenem, „podwójne” chunki po zmianie seeda).
    for (const entry of this.entries.values()) {
      if (!entry.mesh) continue;
      this.group.remove(entry.mesh);
      this.disposeMesh(entry.mesh);
    }
    for (const cached of this.lru.values()) this.disposeMesh(cached.mesh);
    this.group.clear();
    this.entries.clear();
    this.lru.clear();
    this.ready = [];
    this.generation++;
    this.seed = seed;
  }

  /** Przesuwa punkt odniesienia siatek (floating origin). */
  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
    for (const entry of this.entries.values()) if (entry.mesh) this.placeMesh(entry.mesh, entry.cx, entry.cz);
  }

  /**
   * Wywoływane co klatkę z pozycją kamery w świecie (wx, wz) i poziomym
   * kierunkiem patrzenia (fx, fz) — chunki przed kamerą mają pierwszeństwo.
   */
  update(wx: number, wz: number, fx: number, fz: number): void {
    this.uploadReady();

    const camCx = wx / CHUNK_SIZE;
    const camCz = wz / CHUNK_SIZE;
    const baseX = Math.floor(camCx);
    const baseZ = Math.floor(camCz);
    const candidates: Candidate[] = [];

    for (const [dx, dz] of this.offsets) {
      const cx = baseX + dx;
      const cz = baseZ + dz;
      const ox = cx + 0.5 - camCx;
      const oz = cz + 0.5 - camCz;
      const dist = Math.hypot(ox, oz);
      if (dist > this.viewRadius) continue;

      const entry = this.getOrCreate(cx, cz);
      const want = lodFor(dist, entry.lod);
      if (entry.lod === want || entry.pendingLod === want) continue;

      const facing = (ox * fx + oz * fz) / Math.max(dist, 1e-3);
      // Brakujące chunki przed chunkami do podmiany LOD, a bliższe i te
      // przed kamerą przed dalszymi.
      const priority = dist - facing * 1.5 + (entry.mesh ? 3 : 0);
      candidates.push({ entry, lod: want, priority });
    }

    this.unloadFar(camCx, camCz);

    candidates.sort((a, b) => a.priority - b.priority);
    const maxInFlight = this.pool.size * 2;
    let i = 0;
    for (; i < candidates.length && this.pool.inFlight < maxInFlight; i++) {
      const c = candidates[i]!;
      this.request(c.entry, c.lod);
    }
    this.waiting = candidates.length - i;
  }

  /** Obrysy budynków z wczytanych chunków w promieniu r od punktu świata (x, z). */
  footprintsNear(x: number, z: number, r: number): Footprint[] {
    const out: Footprint[] = [];
    const c0x = Math.floor((x - r - 40) / CHUNK_SIZE);
    const c1x = Math.floor((x + r + 40) / CHUNK_SIZE);
    const c0z = Math.floor((z - r - 40) / CHUNK_SIZE);
    const c1z = Math.floor((z + r + 40) / CHUNK_SIZE);
    for (let cz = c0z; cz <= c1z; cz++) {
      for (let cx = c0x; cx <= c1x; cx++) {
        const f = this.entries.get(`${cx},${cz}`)?.mesh?.userData.footprints as Float32Array | undefined;
        if (!f) continue;
        for (let o = 0; o < f.length; o += FOOTPRINT_STRIDE) {
          const bx = f[o]! + cx * CHUNK_SIZE;
          const bz = f[o + 1]! + cz * CHUNK_SIZE;
          const w = f[o + 6]!;
          const d = f[o + 7]!;
          const reach = r + 0.5 * Math.sqrt(w * w + d * d);
          if ((bx - x) * (bx - x) + (bz - z) * (bz - z) > reach * reach) continue;
          out.push({ x: bx, z: bz, ux: f[o + 2]!, uz: f[o + 3]!, vx: f[o + 4]!, vz: f[o + 5]!, w, d, base: f[o + 8]!, top: f[o + 9]! });
        }
      }
    }
    return out;
  }

  /** Czy chunki wokół punktu (x, z) (±1 w każdą stronę) mają już geometrię. */
  readyAround(x: number, z: number): boolean {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!this.entries.get(`${cx + dx},${cz + dz}`)?.mesh) return false;
      }
    }
    return true;
  }

  stats(): StreamerStats {
    let loaded = 0;
    for (const entry of this.entries.values()) if (entry.mesh) loaded++;
    return { loaded, inFlight: this.pool.inFlight, waiting: this.waiting + this.ready.length, avgGenMs: this.avgGenMs };
  }

  private getOrCreate(cx: number, cz: number): ChunkEntry {
    const key = `${cx},${cz}`;
    let entry = this.entries.get(key);
    if (entry) return entry;

    entry = { key, cx, cz, mesh: null, lod: -1, pendingLod: -1, token: 0 };
    const cached = this.lru.get(key);
    if (cached) {
      this.lru.delete(key);
      entry.mesh = cached.mesh;
      entry.lod = cached.lod;
      this.placeMesh(cached.mesh, cx, cz);
      this.group.add(cached.mesh);
    }
    this.entries.set(key, entry);
    return entry;
  }

  private request(entry: ChunkEntry, lod: number): void {
    const token = this.nextToken++;
    const generation = this.generation;
    entry.token = token;
    entry.pendingLod = lod;
    this.pool.request(this.seed, entry.cx, entry.cz, lod, (response) => {
      this.avgGenMs = this.avgGenMs === 0 ? response.ms : this.avgGenMs * 0.95 + response.ms * 0.05;
      if (generation !== this.generation) return;
      this.ready.push({ entry, response, token });
    });
  }

  private uploadReady(): void {
    let uploads = 0;
    while (this.ready.length > 0 && uploads < MAX_UPLOADS_PER_FRAME) {
      const { entry, response, token } = this.ready.shift()!;
      // Wynik jest nieaktualny, jeśli chunk zwolniono albo zlecono inny LOD.
      if (entry.token !== token || this.entries.get(entry.key) !== entry) continue;

      const mesh = this.createMesh(response);
      if (entry.mesh) {
        this.group.remove(entry.mesh);
        this.disposeMesh(entry.mesh);
      }
      entry.mesh = mesh;
      entry.lod = response.lod;
      entry.pendingLod = -1;
      this.placeMesh(mesh, entry.cx, entry.cz);
      this.group.add(mesh);
      uploads++;
    }
  }

  private unloadFar(camCx: number, camCz: number): void {
    for (const [key, entry] of this.entries) {
      const dist = Math.hypot(entry.cx + 0.5 - camCx, entry.cz + 0.5 - camCz);
      if (dist <= this.viewRadius + UNLOAD_MARGIN) continue;
      this.entries.delete(key);
      if (!entry.mesh) continue;
      this.group.remove(entry.mesh);
      this.lru.set(key, { mesh: entry.mesh, lod: entry.lod });
      if (this.lru.size > LRU_CAPACITY) {
        const [oldestKey, oldest] = this.lru.entries().next().value!;
        this.lru.delete(oldestKey);
        this.disposeMesh(oldest.mesh);
      }
    }
  }

  /** Obiekt chunku: siatka terenu i (jeśli są) siatka dróg. */
  private createMesh(r: ChunkResponse): THREE.Object3D {
    // Granice znamy z workera, więc nie liczymy ich na wątku głównym.
    const box = new THREE.Box3(new THREE.Vector3(0, r.minY, 0), new THREE.Vector3(CHUNK_SIZE, r.maxY + 2, CHUNK_SIZE));
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.userData.footprints = r.objectFootprints;
    group.add(this.meshFrom(r.positions, r.colors, box, this.terrainMaterial));
    if (r.roadVertexCount > 0) {
      const roads = this.meshFrom(r.roadPositions, r.roadColors, box, this.roadMaterial);
      roads.renderOrder = 1;
      group.add(roads);
    }
    if (r.objectVertexCount > 0) {
      // Budynki i drzewa sięgają wyżej niż teren.
      const tall = new THREE.Box3(new THREE.Vector3(0, r.minY - 5, 0), new THREE.Vector3(CHUNK_SIZE, r.maxY + 60, CHUNK_SIZE));
      const objects = this.meshFrom(r.objectPositions, r.objectColors, tall, this.objectMaterial);
      objects.geometry.setAttribute('glow', new THREE.BufferAttribute(r.objectGlow, 1, true));
      group.add(objects);
    }
    return group;
  }

  private meshFrom(positions: Float32Array, colors: Uint8Array, box: THREE.Box3, material: THREE.Material): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
    geometry.boundingBox = box.clone();
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  private placeMesh(mesh: THREE.Object3D, cx: number, cz: number): void {
    mesh.position.set(cx * CHUNK_SIZE - this.originX, 0, cz * CHUNK_SIZE - this.originZ);
    mesh.updateMatrix();
  }

  private disposeMesh(object: THREE.Object3D): void {
    object.traverse((child) => {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    });
  }
}
