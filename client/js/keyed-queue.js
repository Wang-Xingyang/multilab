/**
 * Serialize async work per key without blocking unrelated keys.
 * Each key's tasks run in submission order; failures do not poison later tasks.
 */
export function createKeyedQueue() {
  const tails = new Map();
  return {
    enqueue(key, task) {
      if (typeof task !== 'function') throw new TypeError('keyed queue task must be a function');
      const previous = tails.get(key) || Promise.resolve();
      const run = previous.catch(() => {}).then(task);
      const tail = run.catch(() => {});
      tails.set(key, tail);
      tail.finally(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return run;
    },
  };
}
