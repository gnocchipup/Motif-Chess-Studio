import PositionWorker from './positions.worker?worker&inline';
import type { ExerciseSqliteStore } from './exerciseDb';

type Operations = Pick<ExerciseSqliteStore, 'init' | 'page' | 'getExercise' | 'exportFens' | 'summary' |
  'appendExercises' | 'deleteExercise' | 'getExistingFenKeys' | 'appendSqliteFile' | 'loadSqliteFile' | 'exportSqliteBytes'>;

export class PositionClient {
  private worker?: Worker;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  close(message = 'Database closed') {
    this.worker?.terminate();
    this.worker = undefined;
    for (const task of this.pending.values()) task.reject(new Error(message));
    this.pending.clear();
  }

  private connect() {
    const worker = new PositionWorker();
    worker.onmessage = ({ data: { id, value, error } }) => {
      const task = this.pending.get(id);
      this.pending.delete(id);
      if (error) task?.reject(new Error(error));
      else task?.resolve(value);
    };
    worker.onerror = event => this.close(event.message || 'Database worker failed');
    return worker;
  }

  call<K extends keyof Operations>(method: K, ...args: Parameters<Operations[K]>) {
    type Result = Awaited<ReturnType<Operations[K]>>;
    return new Promise<Result>((resolve, reject) => {
      const worker = this.worker ??= this.connect();
      const id = ++this.sequence;
      worker.postMessage({ id, method, args }, args[0] instanceof ArrayBuffer ? [args[0]] : []);
      this.pending.set(id, { resolve: value => resolve(value as Result), reject });
    });
  }
}
