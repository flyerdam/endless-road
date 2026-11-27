import type { ChunkRequest, ChunkResponse } from '../worker/protocol';

type Callback = (response: ChunkResponse) => void;

interface PoolWorker {
  worker: Worker;
  busy: number;
}

/** Pula workerów generujących chunki. Zlecenie trafia do najmniej zajętego. */
export class ChunkWorkerPool {
  private readonly workers: PoolWorker[] = [];
  private readonly pending = new Map<number, { callback: Callback; owner: PoolWorker }>();
  private nextId = 1;

  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL('../worker/chunkWorker.ts', import.meta.url), { type: 'module' });
      const entry: PoolWorker = { worker, busy: 0 };
      worker.onmessage = (event: MessageEvent<ChunkResponse>) => {
        const job = this.pending.get(event.data.id);
        if (!job) return;
        this.pending.delete(event.data.id);
        job.owner.busy--;
        job.callback(event.data);
      };
      worker.onerror = (event) => console.error('Błąd workera chunków:', event.message);
      this.workers.push(entry);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  /** Liczba zleceń wysłanych, na które nie przyszła jeszcze odpowiedź. */
  get inFlight(): number {
    return this.pending.size;
  }

  request(seed: number, cx: number, cz: number, lod: number, callback: Callback): void {
    let owner = this.workers[0]!;
    for (const w of this.workers) if (w.busy < owner.busy) owner = w;
    const id = this.nextId++;
    owner.busy++;
    this.pending.set(id, { callback, owner });
    const request: ChunkRequest = { id, seed, cx, cz, lod };
    owner.worker.postMessage(request);
  }
}
