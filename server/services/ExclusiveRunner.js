import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Serializes host-save-mutating work and re-enters queued work from the same
 * transaction without deadlocking. SaveService and WorkspaceService share one
 * instance so watcher callbacks and host-snapshot reads run inside the same
 * exclusive transaction.
 */
export class ExclusiveRunner {
  #queue = Promise.resolve();
  #context = new AsyncLocalStorage();

  run(fn) {
    if (this.#context.getStore() === this) {
      return Promise.resolve().then(fn);
    }
    const run = this.#queue.then(
      () => this.#context.run(this, fn),
      () => this.#context.run(this, fn)
    );
    this.#queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
