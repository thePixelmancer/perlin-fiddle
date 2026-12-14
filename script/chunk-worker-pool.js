// Distributes chunk generation across several dedicated Worker threads so
// panning/orbiting never blocks on a single busy worker or the UI thread.
const DEFAULT_POOL_SIZE = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));

export default class ChunkWorkerPool {
  constructor(workerUrl, size = DEFAULT_POOL_SIZE) {
    this.onChunk = null;
    this.onError = null;
    this.nextWorker = 0;
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker(workerUrl);
      worker.onmessage = (event) => this._handleMessage(event.data);
      return worker;
    });
  }

  get size() {
    return this.workers.length;
  }

  _handleMessage(data) {
    if (data.type === "chunk") this.onChunk?.(data);
    else if (data.type === "error") this.onError?.(data);
  }

  // Round-robin dispatch spreads consecutive chunk requests across workers/cores
  requestChunk(params) {
    const worker = this.workers[this.nextWorker];
    this.nextWorker = (this.nextWorker + 1) % this.workers.length;
    worker.postMessage(params);
  }

  terminate() {
    for (const worker of this.workers) worker.terminate();
  }
}
