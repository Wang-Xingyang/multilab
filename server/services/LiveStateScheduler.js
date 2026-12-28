import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

export const LIVE_STATE_DEBOUNCE_MS = 200;

export const LIVE_STATE_TRIGGER_REASONS = Object.freeze({
  [TUTORIAL_EVENT.STEP_LOADED]: 'step-loaded',
  [TUTORIAL_EVENT.COMMAND_FINISHED]: 'command-finished',
  [TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED]: 'terminal-command-completed',
  [TUTORIAL_EVENT.WORKSPACE_CHANGED]: 'workspace-changed',
  [TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED]: 'runtime-session-changed',
});

const REASON_PRIORITY = Object.freeze({
  'step-loaded': 1,
  'workspace-changed': 1,
  'runtime-session-changed': 2,
  'command-finished': 3,
  'terminal-command-completed': 3,
  refresh: 4,
});

export function liveStateScopeKey(scope) {
  return `${scope.tutorialId ?? ''}\u0000${scope.stepId ?? ''}\u0000${scope.generation ?? ''}`;
}

/**
 * Debounces and coalesces live-state triggers into one pending task, then
 * runs tasks serially. A scope change cancels the previous pending task; a
 * higher-priority reason upgrades the pending reason.
 */
export class LiveStateScheduler {
  constructor({ execute, debounceMs = LIVE_STATE_DEBOUNCE_MS }) {
    this.execute = execute;
    this.debounceMs = debounceMs;
    this.timer = null;
    this.pending = null;
    this.queue = Promise.resolve();
    this.disposed = false;
  }

  dispose() {
    this.disposed = true;
    this.clearPending();
  }

  clearPending() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }

  schedule(scope, reason) {
    if (this.disposed) return;
    const key = liveStateScopeKey(scope);
    if (this.pending && this.pending.scopeKey !== key) {
      this.pending = null;
    }
    if (this.pending) {
      const previous = this.pending.reason;
      if ((REASON_PRIORITY[reason] || 0) >= (REASON_PRIORITY[previous] || 0)) {
        this.pending.reason = reason;
      }
    } else {
      this.pending = {
        scopeKey: key,
        tutorialId: scope.tutorialId,
        stepId: scope.stepId,
        generation: scope.generation,
        reason,
        source: scope.source || 'script',
      };
    }
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(0, Number(this.debounceMs) || 0);
    this.timer = setTimeout(() => {
      this.timer = null;
      const task = this.pending;
      this.pending = null;
      if (!task || this.disposed) return;
      this.enqueue(task).catch(() => {});
    }, delay);
    this.timer.unref?.();
  }

  enqueue(task) {
    const run = this.queue.then(() => this.execute(task));
    this.queue = run.then(() => null, () => null);
    return run;
  }
}
