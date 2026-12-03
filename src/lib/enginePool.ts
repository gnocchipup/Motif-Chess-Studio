import { BrowserEngine } from './engine';

/** A fixed set of Stockfish workers so several games can run in parallel. */
export class EnginePool {
  private all: BrowserEngine[] = [];
  private idle: BrowserEngine[] = [];
  private waiters: Array<(engine: BrowserEngine) => void> = [];

  constructor(size: number) {
    for (let i = 0; i < Math.max(1, size); i++) {
      const engine = new BrowserEngine();
      this.all.push(engine);
      this.idle.push(engine);
    }
  }

  /** Load every worker up front so the first games are not delayed by WASM start-up. Best effort. */
  async warm(): Promise<void> {
    await Promise.all(this.all.map((engine) => engine.start().catch(() => undefined)));
  }

  acquire(): Promise<BrowserEngine> {
    const engine = this.idle.pop();
    if (engine) return Promise.resolve(engine);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  release(engine: BrowserEngine) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(engine); else this.idle.push(engine);
  }

  dispose() {
    this.all.forEach((engine) => engine.dispose());
    this.all = []; this.idle = []; this.waiters = [];
  }
}
