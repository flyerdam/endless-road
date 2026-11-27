import { buildChunkGeometry } from '../world/chunkGeometry';
import { buildObjectGeometry } from '../world/objectGeometry';
import { buildRoadGeometry } from '../world/roadGeometry';
import { createWorld, type World } from '../world/world';
import type { ChunkRequest, ChunkResponse } from './protocol';

// Projekt kompiluje się z lib DOM, więc opisujemy zakres workera ręcznie.
interface WorkerScope {
  onmessage: ((event: MessageEvent<ChunkRequest>) => void) | null;
  postMessage(message: ChunkResponse, transfer: Transferable[]): void;
}
const ctx = self as unknown as WorkerScope;

let world: World | null = null;

ctx.onmessage = (event) => {
  const req = event.data;
  if (!world || world.seed !== req.seed) world = createWorld(req.seed);

  const t0 = performance.now();
  const terrain = buildChunkGeometry(world, req.cx, req.cz, req.lod);
  const roads = buildRoadGeometry(world, req.cx, req.cz, req.lod);
  const { mesh: objects, footprints } = buildObjectGeometry(world, req.cx, req.cz, req.lod);
  const objectGlow = objects.glow ?? new Uint8Array(objects.vertexCount);
  const response: ChunkResponse = {
    id: req.id,
    cx: req.cx,
    cz: req.cz,
    lod: req.lod,
    ...terrain,
    roadPositions: roads.positions,
    roadColors: roads.colors,
    roadVertexCount: roads.vertexCount,
    objectPositions: objects.positions,
    objectColors: objects.colors,
    objectGlow,
    objectVertexCount: objects.vertexCount,
    objectFootprints: footprints,
    ms: performance.now() - t0,
  };
  ctx.postMessage(response, [
    terrain.positions.buffer,
    terrain.colors.buffer,
    roads.positions.buffer,
    roads.colors.buffer,
    objects.positions.buffer,
    objects.colors.buffer,
    objectGlow.buffer,
    footprints.buffer,
  ]);
};
