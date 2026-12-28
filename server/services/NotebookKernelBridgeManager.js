import fs from 'fs/promises';
import {
  BRIDGE_SCRIPT_PATH,
  NotebookBridge,
  isAlive,
} from './NotebookBridge.js';
import { NotebookKernelCleanup } from './NotebookKernelCleanup.js';

/**
 * Owns the single notebook kernel bridge process and its lifecycle: reusing it
 * for the same session/tutorial/step/generation, closing it on session
 * disconnect or exit, and scheduling orphan ipykernel cleanup.
 */
export class NotebookKernelBridgeManager {
  #bridge = null;
  #context = null;
  #lifecycle = Promise.resolve();

  constructor({
    runtimeManager,
    notebookPython = 'python3',
    trace = null,
    getSimulatedLatencyMs = null,
    onEvent = null,
    onError = null,
    onExit = null,
  }) {
    this.runtimeManager = runtimeManager;
    this.getNotebookPython = typeof notebookPython === 'function'
      ? notebookPython
      : () => notebookPython;
    this.trace = trace;
    this.getSimulatedLatencyMs = getSimulatedLatencyMs;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.onError = typeof onError === 'function' ? onError : null;
    this.onExit = typeof onExit === 'function' ? onExit : null;
    this.cleanup = new NotebookKernelCleanup({
      onSessionDisconnect: session => this.closeForSession(session),
    });
  }

  get context() {
    return this.#context ? { ...this.#context } : null;
  }

  isAlive() {
    return isAlive(this.#bridge);
  }

  async interrupt() {
    if (!this.isAlive()) return false;
    try {
      return Boolean(await this.#bridge.interrupt());
    } catch {
      return false;
    }
  }

  updateContext(patch) {
    if (!this.#bridge) return;
    this.#context = { ...this.#context, ...patch };
  }

  #serialize(fn) {
    const run = this.#lifecycle.then(fn, fn);
    this.#lifecycle = run.then(() => undefined, () => undefined);
    return run;
  }

  restart(job) {
    return this.#serialize(async () => {
      const bridge = await this.#ensure(job);
      await bridge.restart();
    });
  }

  ensure(job) {
    return this.#serialize(() => this.#ensure(job));
  }

  async #ensure(job) {
    const session = this.runtimeManager.getSession();
    this.cleanup.watchSession(session);
    this.cleanup.flushPending();
    await session.setTutorialDataId(job.packageId || job.tutorial);
    const context = {
      session,
      tutorial: job.tutorial,
      step: job.step,
      generation: job.generation,
      notebook: job.notebook || null,
    };
    if (isAlive(this.#bridge) && this.#context
      && this.#context.session === context.session
      && this.#context.tutorial === context.tutorial
      && this.#context.step === context.step
      && this.#context.generation === context.generation) {
      this.#context = { ...this.#context, notebook: context.notebook };
      this.#bridge.onEvent = (event) => this.#forwardEvent(event);
      this.#bridge.onErrorEvent = (error) => this.#forwardError(error);
      return this.#bridge;
    }
    await this.#close();
    const script = await fs.readFile(BRIDGE_SCRIPT_PATH, 'utf8');
    const scriptPath = session.tempScriptPath('multilab-notebook', `bridge-${process.pid}`);
    await session.uploadScript(script, scriptPath);
    const bridge = new NotebookBridge({
      session,
      scriptPath,
      python: session.pythonEnv?.python || session.python || this.getNotebookPython() || 'python3',
      cwd: session.workspaceLink || undefined,
      trace: this.trace,
      getSimulatedLatencyMs: this.getSimulatedLatencyMs,
      onEvent: (event) => this.#forwardEvent(event),
      onExit: (error) => this.#handleExit(bridge, error),
      onErrorEvent: (error) => this.#forwardError(error),
    });
    this.#bridge = bridge;
    this.#context = context;
    try {
      await bridge.start();
    } catch (error) {
      if (this.#bridge === bridge) {
        this.#bridge = null;
        this.#context = null;
      }
      await bridge.close({ force: true }).catch(() => {});
      throw error;
    }
    return bridge;
  }

  closeForSession(session) {
    if (!this.#bridge || this.#context?.session !== session) return;
    this.close().catch(() => {});
  }

  close() {
    return this.#serialize(() => this.#close());
  }

  async #close() {
    const bridge = this.#bridge;
    const context = this.#context;
    this.#bridge = null;
    this.#context = null;
    if (!bridge) return;
    try {
      await bridge.close();
    } catch {
      try { await bridge.close({ force: true }); } catch { /* ignore */ }
    }
    const pid = bridge.kernelPid;
    bridge.kernelPid = null;
    if (pid) this.cleanup.schedule(context?.session || bridge.session, pid);
  }

  #forwardEvent(event) {
    this.onEvent?.(event);
  }

  #forwardError(error) {
    this.onError?.(error);
  }

  #handleExit(bridge, error) {
    if (this.#bridge !== bridge) return;
    this.#bridge = null;
    const context = this.#context;
    this.#context = null;
    const pid = bridge.kernelPid;
    bridge.kernelPid = null;
    if (pid) this.cleanup.schedule(context?.session || bridge.session, pid);
    this.onExit?.(context, error);
  }
}
