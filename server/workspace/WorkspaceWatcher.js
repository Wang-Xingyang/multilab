import { AppError } from '../http/AppError.js';
import {
  createFindPollingWatcher,
  DEFAULT_FIND_POLL_INTERVAL_MS,
} from './FindPollingWatcher.js';
import { createHostFsWatcher } from './HostFsWatcher.js';
import { usesHostFilesystem } from './WorkspaceStrategy.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

/**
 * Owns workspace filesystem watch handles: creates host-native or
 * find-polling watchers for the current strategy, restarts them when the
 * runtime session or poll interval changes, and tracks the server-lifetime
 * external watch. WorkspaceService supplies current state through callbacks
 * and receives external changes to mark the lab dirty and publish.
 */
export class WorkspaceWatcher {
  #watchers = [];
  #adoptEpoch = 0;

  constructor({
    eventBus = null,
    getStrategy,
    getSession,
    hasSession,
    getWorkspaceDir,
    onExternalChange = () => {},
  }) {
    this.getStrategy = getStrategy;
    this.getSession = getSession;
    this.hasSession = hasSession;
    this.getWorkspaceDir = getWorkspaceDir;
    this.onExternalChange = typeof onExternalChange === 'function'
      ? onExternalChange
      : () => {};
    this.externalWatcher = null;
    this.findPollIntervalMs = null;
    this.stopSessionWatch = eventBus
      ? eventBus.subscribe((event) => {
        if (event.type === TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED) this.restart();
      })
      : null;
  }

  adoptEpoch() {
    return this.#adoptEpoch;
  }

  /**
   * Adopt a known workspace snapshot as the watcher baseline. Used after the
   * server writes or flushes the lab workspace so its own change is not later
   * reported as an external change.
   */
  adoptSnapshot(files) {
    this.#adoptEpoch += 1;
    for (const entry of this.#watchers) {
      try {
        entry.handle?.adoptSnapshot?.(files);
      } catch {
        // watcher may already be stopped
      }
    }
  }

  getFindPollIntervalMs() {
    return this.findPollIntervalMs;
  }

  setFindPollIntervalMs(value) {
    if (value === null || value === undefined || value === '') {
      this.findPollIntervalMs = null;
    } else {
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms < 250 || ms > 60_000) {
        throw new AppError('invalid_request', 'find poll interval must be between 250 and 60000 ms', {
          statusCode: 400,
        });
      }
      this.findPollIntervalMs = Math.round(ms);
    }
    this.restart();
    return this.findPollIntervalMs;
  }

  startExternalWatch(opts = {}) {
    if (this.externalWatcher) return;
    this.externalWatcher = this.watch(
      (change, meta) => this.onExternalChange(change, meta),
      opts || {}
    );
  }

  stopExternalWatch() {
    if (!this.externalWatcher) return;
    try {
      this.externalWatcher.stop?.();
    } catch {
      // watcher may already be stopped
    }
    this.externalWatcher = null;
  }

  watch(onChange, opts = {}) {
    const started = this.#startWatch(onChange, opts);
    const entry = { onChange, opts, handle: started };
    this.#watchers.push(entry);
    return {
      stop: () => {
        entry.handle?.stop?.();
        this.#watchers = this.#watchers.filter(item => item !== entry);
      },
    };
  }

  restart() {
    for (const entry of this.#watchers) {
      try {
        entry.handle?.stop?.();
      } catch {
        // previous watcher may already be stopped
      }
      entry.handle = this.#startWatch(entry.onChange, entry.opts);
    }
  }

  #startWatch(onChange, opts) {
    const strategy = this.getStrategy();
    const handles = [];
    const stampedOnChange = (change) => onChange(change, { adoptEpoch: this.#adoptEpoch });
    if (usesHostFilesystem(strategy) && strategy.capabilities.nativeWatch) {
      try {
        handles.push(createHostFsWatcher(strategy, stampedOnChange, opts));
      } catch (error) {
        console.warn(`[workspace] host watch unavailable, using find-polling: ${error.message}`);
      }
    }
    try {
      const session = this.getSession();
      const findInterval = opts.intervalMs
        || this.findPollIntervalMs
        || DEFAULT_FIND_POLL_INTERVAL_MS;
      handles.push(createFindPollingWatcher(session, stampedOnChange, {
        ...opts,
        intervalMs: findInterval,
        workspaceDir: session.workspaceDir || this.getWorkspaceDir(),
      }));
    } catch (error) {
      if (!handles.length && this.hasSession()) {
        console.warn(`[workspace] find-polling unavailable: ${error.message}`);
      }
    }
    if (!handles.length) {
      return { stop() {} };
    }
    return {
      stop() {
        for (const handle of handles) {
          try { handle.stop?.(); } catch { /* already stopped */ }
        }
      },
      adoptSnapshot(files) {
        for (const handle of handles) {
          handle.adoptSnapshot?.(files);
        }
      },
    };
  }
}
