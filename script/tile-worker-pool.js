// Distributes tile generation across several dedicated Worker threads so
// panning/zooming never blocks on a single busy worker or the UI thread.
const DEFAULT_POOL_SIZE = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));

export default class TileWorkerPool {
  constructor(workerUrl, size = DEFAULT_POOL_SIZE) {
    this.onTile = null;
    this.onError = null;
    this.nextWorker = 0;
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker(workerUrl);
      worker.onmessage = (event) => this._handleMessage(event.data);
      return worker;
    });
  }

  _handleMessage(data) {
    if (data.type === "tile") this.onTile?.(data);
    else if (data.type === "error") this.onError?.(data);
  }

  // Round-robin dispatch spreads consecutive tile requests across workers/cores
  requestTile(params) {
    const worker = this.workers[this.nextWorker];
    this.nextWorker = (this.nextWorker + 1) % this.workers.length;
    worker.postMessage(params);
  }

  terminate() {
    for (const worker of this.workers) worker.terminate();
  }
}
