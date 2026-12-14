import { ExerciseSqliteStore } from './exerciseDb';

const db = new ExerciseSqliteStore();
const scope = self as unknown as { postMessage(value: unknown, transfer: Transferable[]): void };
let queue = Promise.resolve();

// Serialize requests across IndexedDB awaits. Reads only observe committed batches.
self.onmessage = ({ data: { id, method, args } }) => {
  queue = queue.then(async () => {
    try {
      const call = db[method as keyof ExerciseSqliteStore];
      if (typeof call !== 'function') throw new Error('Unknown position database operation');
      const value = await Reflect.apply(call, db, args);
      scope.postMessage({ id, value }, value instanceof Uint8Array ? [value.buffer] : []);
    } catch (error) {
      scope.postMessage({ id, error: String(error) }, []);
    }
  });
};
