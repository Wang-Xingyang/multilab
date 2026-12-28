import { buildOrphanKernelCleanupScript, sessionCanCleanup } from './NotebookBridge.js';

/**
 * Tracks orphaned kernel processes and cleans them up once their runtime
 * session can execute commands again. Session lifecycle errors are forwarded
 * to the owning kernel service so it can close local bridge state.
 */
export class NotebookKernelCleanup {
  constructor({ onSessionDisconnect = null } = {}) {
    this.onSessionDisconnect = typeof onSessionDisconnect === 'function'
      ? onSessionDisconnect
      : null;
    this.tasks = new Set();
    this.pending = [];
    this.watchedSessions = new WeakSet();
    this.flushing = false;
  }

  watchSession(session) {
    if (!session || this.watchedSessions.has(session)) return;
    const unsubscribe = session.onLifecycle((event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'ready') {
        this.flushPending();
      } else if (event.type === 'disconnect') {
        this.onSessionDisconnect?.(session);
      }
    });
    if (typeof unsubscribe === 'function') this.watchedSessions.add(session);
  }

  schedule(session, pid) {
    const script = buildOrphanKernelCleanupScript(pid);
    if (!script) return;
    this.watchSession(session);
    if (!sessionCanCleanup(session)) {
      if (this.watchedSessions.has(session) && this.pending.length < 50) {
        this.pending.push({ session, pid: Number(pid) });
      }
      return;
    }
    this.#launch(session, Number(pid));
  }

  #launch(session, pid) {
    const script = buildOrphanKernelCleanupScript(pid);
    if (!script || !sessionCanCleanup(session)) return;
    const task = (async () => {
      try {
        await session.exec(['sh', '-c', script], {
          cwd: session.workspaceLink || session.remoteHome || undefined,
        });
      } catch {
        // Orphan cleanup is best effort and must not affect kernel lifecycle.
      }
    })();
    this.tasks.add(task);
    task.then(
      () => this.tasks.delete(task),
      () => this.tasks.delete(task)
    );
  }

  flushPending() {
    if (this.flushing || !this.pending.length) return;
    this.flushing = true;
    try {
      const pending = this.pending;
      this.pending = [];
      for (const item of pending) {
        if (sessionCanCleanup(item.session)) {
          this.#launch(item.session, item.pid);
        } else if (this.watchedSessions.has(item.session)) {
          this.pending.push(item);
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
