import { fileURLToPath } from 'url';
import { AppError } from '../http/AppError.js';
import { currentRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { runtimeProviderForSession } from '../runtime/RuntimeInstrumentation.js';
import { NOTEBOOK_OUTPUT_LIMITS } from './NotebookOutput.js';

export const BRIDGE_SCRIPT_PATH = fileURLToPath(new URL('../runtime/notebook_bridge.py', import.meta.url));
const BRIDGE_START_TIMEOUT_MS = 15_000;
const BRIDGE_RESTART_TIMEOUT_MS = 45_000;
const BRIDGE_SHUTDOWN_TIMEOUT_MS = 2_000;

function appErrorFromBridge(message, code = 'notebook_kernel_unavailable') {
  return new AppError(code, String(message || 'notebook kernel unavailable'), { statusCode: 503 });
}

export function isAlive(bridge) {
  return Boolean(bridge && !bridge.closed && bridge.process && !bridge.exited);
}

/**
 * Shell snippet that terminates a leftover ipykernel process only when the
 * pid still belongs to a process whose command line looks like a Jupyter
 * kernel. Guarding by command line avoids killing an unrelated reused pid.
 */
export function buildOrphanKernelCleanupScript(pid) {
  const safePid = Number(pid);
  if (!Number.isInteger(safePid) || safePid <= 0) return null;
  return [
    `pid=${safePid}`,
    'args=$(ps -p "$pid" -o args= 2>/dev/null || true)',
    'case "$args" in',
    '  *ipykernel*) kill -TERM "$pid" 2>/dev/null || true; sleep 0.2; kill -KILL "$pid" 2>/dev/null || true;;',
    'esac',
  ].join('\n');
}

export function sessionCanCleanup(session) {
  if (!session) return false;
  if (Object.prototype.hasOwnProperty.call(session, 'client') && session.client == null) return false;
  if (session.ready === false) return false;
  return true;
}

export class NotebookBridge {
  constructor({
    session,
    scriptPath,
    python,
    cwd,
    trace = null,
    getSimulatedLatencyMs = null,
    onEvent,
    onExit,
    onErrorEvent,
  }) {
    this.session = session;
    this.scriptPath = scriptPath;
    this.python = python || 'python3';
    this.cwd = cwd || null;
    this.trace = trace;
    this.getSimulatedLatencyMs = getSimulatedLatencyMs;
    this.onEvent = onEvent;
    this.onExit = onExit;
    this.onErrorEvent = onErrorEvent;
    this.process = null;
    this.closed = false;
    this.exited = false;
    this.ready = false;
    this.stderr = '';
    this.lineBuffer = '';
    this.pending = new Map();
    this.controlWaiters = new Map();
    this.seq = 0;
    this.startPromise = null;
    this.kernelPid = null;
  }

  async start() {
    if (this.ready) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      if (!this.session) {
        throw appErrorFromBridge('runtime session does not support notebook kernel process', 'notebook_kernel_unavailable');
      }
      let readyResolve;
      let readyReject;
      const readyPromise = new Promise((resolve, reject) => {
        readyResolve = resolve;
        readyReject = reject;
      });
      this.readyResolve = readyResolve;
      this.readyReject = readyReject;
      try {
        this.process = await this.session.openProcess(
          [this.python, '-u', this.scriptPath],
          {
            cwd: this.cwd,
            onStdout: data => this.#onStdout(data),
            onStderr: data => { this.stderr += String(data || ''); },
            onExit: (code, signal) => this.#onExit(code, signal),
          }
        );
      } catch (error) {
        this.closed = true;
        this.exited = true;
        const wrapped = error instanceof AppError
          ? error
          : appErrorFromBridge(error?.message || 'failed to start notebook kernel bridge', 'notebook_kernel_unavailable');
        throw wrapped;
      }
      const timer = setTimeout(() => {
        this.readyReject?.(appErrorFromBridge(
          this.stderr.trim() || 'notebook kernel bridge did not start in time',
          'notebook_kernel_unavailable'
        ));
      }, BRIDGE_START_TIMEOUT_MS);
      timer.unref?.();
      try {
        await readyPromise;
        this.ready = true;
      } catch (error) {
        clearTimeout(timer);
        await this.close({ force: true });
        throw error;
      }
      clearTimeout(timer);
    })().finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  #onStdout(data) {
    this.lineBuffer += String(data || '');
    let index;
    while ((index = this.lineBuffer.indexOf('\n')) >= 0) {
      const line = this.lineBuffer.slice(0, index).replace(/\r$/, '');
      this.lineBuffer = this.lineBuffer.slice(index + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#handleMessage(message);
    }
  }

  #handleMessage(message) {
    const type = message?.type;
    if (type === 'ready') {
      this.readyResolve?.();
      return;
    }
    if (type === 'kernel_started') {
      const pid = Number(message.pid);
      this.kernelPid = Number.isInteger(pid) && pid > 0 ? pid : null;
      return;
    }
    if (type === 'shutdown') {
      this.kernelPid = null;
      return;
    }
    if (type === 'bridge_error') {
      const error = appErrorFromBridge(message.message, message.code || 'notebook_kernel_unavailable');
      if (message.id && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        entry.reject(error);
      } else if (message.id && this.controlWaiters.has(message.id)) {
        const waiter = this.controlWaiters.get(message.id);
        this.controlWaiters.delete(message.id);
        waiter.reject(error);
      } else if (!this.ready) {
        this.readyReject?.(error);
      } else {
        this.onErrorEvent?.(error);
      }
      return;
    }
    if (type === 'restarted' || type === 'started' || type === 'pong') {
      const id = message.id;
      if (id && this.controlWaiters.has(id)) {
        const waiter = this.controlWaiters.get(id);
        this.controlWaiters.delete(id);
        waiter.resolve(message);
      }
      return;
    }
    if (type === 'kernel_status') {
      if (message.status === 'restarting' || message.status === 'dead') {
        this.kernelPid = null;
      }
      this.onEvent?.({ event: 'kernel_status', status: message.status });
      return;
    }
    if (type === 'stream' || type === 'display' || type === 'clear_output'
      || type === 'execute_input' || type === 'cell_started' || type === 'cell_done') {
      const entry = message.id ? this.pending.get(message.id) : null;
      if (type === 'cell_done') {
        if (entry) {
          this.pending.delete(message.id);
          entry.resolve(message);
        }
        return;
      }
      if (entry) {
        entry.onEvent?.({ ...message, event: message.type }, entry);
      }
      return;
    }
    if (type === 'interrupted' || type === 'interrupt_sent') {
      return;
    }
  }

  #onExit(code, signal) {
    if (this.exited) return;
    this.exited = true;
    this.ready = false;
    const detail = this.stderr.trim();
    const error = appErrorFromBridge(
      detail
        ? `notebook kernel bridge exited (${code ?? signal ?? 'unknown'}): ${detail}`
        : `notebook kernel bridge exited (${code ?? signal ?? 'unknown'})`,
      'notebook_kernel_exited'
    );
    if (!this.ready && this.readyReject) {
      const reject = this.readyReject;
      this.readyReject = null;
      reject(error);
    }
    for (const [id, entry] of [...this.pending.entries()]) {
      this.pending.delete(id);
      entry.reject(error);
    }
    for (const [id, waiter] of [...this.controlWaiters.entries()]) {
      this.controlWaiters.delete(id);
      waiter.reject(error);
    }
    this.onExit?.(error);
  }

  #simulatedDelayMs() {
    const raw = typeof this.getSimulatedLatencyMs === 'function'
      ? this.getSimulatedLatencyMs()
      : this.getSimulatedLatencyMs;
    return Math.max(0, Number(raw) || 0);
  }

  async #delayControl() {
    const simulatedMs = this.#simulatedDelayMs();
    if (simulatedMs > 0) await new Promise(resolve => setTimeout(resolve, simulatedMs));
    return simulatedMs;
  }

  #recordControl(op, reason, started, simulatedMs, detail, error = null) {
    this.trace?.record({
      provider: runtimeProviderForSession(this.session, 'unknown'),
      op,
      reason,
      durationMs: performance.now() - started,
      simulatedMs,
      ok: !error,
      detail,
      ...(error ? { error: String(error?.message || error).slice(0, 160) } : {}),
    });
  }

  #write(payload) {
    if (this.closed || this.exited || !this.process) return false;
    let ok = false;
    try {
      ok = this.process.write(`${JSON.stringify(payload)}\n`) !== false;
    } catch {
      ok = false;
    }
    if (!ok) {
      this.#onExit(null, null);
    }
    return ok;
  }

  async execute({ id, code, limits, onEvent }) {
    await this.start();
    if (!isAlive(this)) {
      throw appErrorFromBridge('notebook kernel bridge is not running', 'notebook_kernel_exited');
    }
    const cellId = id || `cell-${++this.seq}`;
    const reason = currentRuntimeTraceReason('notebook:execute');
    const started = performance.now();
    const detail = `cell ${cellId} (${Buffer.byteLength(String(code ?? ''), 'utf8')} B)`;
    const simulatedMs = await this.#delayControl();
    if (!isAlive(this)) {
      const error = appErrorFromBridge('notebook kernel bridge is not running', 'notebook_kernel_exited');
      this.#recordControl('notebookExecute', reason, started, simulatedMs, detail, error);
      throw error;
    }
    return new Promise((resolve, reject) => {
      const record = error => this.#recordControl('notebookExecute', reason, started, simulatedMs, detail, error);
      this.pending.set(cellId, {
        resolve: (value) => { record(null); resolve(value); },
        reject: (error) => { record(error); reject(error); },
        onEvent,
      });
      const sent = this.#write({
        op: 'execute',
        id: cellId,
        code: String(code ?? ''),
        limits: limits || NOTEBOOK_OUTPUT_LIMITS,
      });
      if (!sent && this.pending.has(cellId)) {
        this.pending.delete(cellId);
        const error = appErrorFromBridge('failed to send notebook execute request', 'notebook_kernel_exited');
        record(error);
        reject(error);
      }
    });
  }

  async interrupt() {
    if (!isAlive(this)) return false;
    const reason = currentRuntimeTraceReason('notebook:interrupt');
    const started = performance.now();
    const simulatedMs = await this.#delayControl();
    const sent = this.#write({ op: 'interrupt' });
    this.#recordControl(
      'notebookInterrupt',
      reason,
      started,
      simulatedMs,
      'interrupt kernel',
      sent ? null : appErrorFromBridge('failed to send notebook interrupt request', 'notebook_kernel_exited')
    );
    return sent;
  }

  async restart() {
    if (!this.process || this.exited) {
      await this.start();
      return;
    }
    const id = `restart-${++this.seq}`;
    const reason = currentRuntimeTraceReason('notebook:restart');
    const started = performance.now();
    const simulatedMs = await this.#delayControl();
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.controlWaiters.delete(id);
          reject(appErrorFromBridge('notebook kernel restart timed out', 'notebook_kernel_dead'));
        }, BRIDGE_RESTART_TIMEOUT_MS);
        timer.unref?.();
        this.controlWaiters.set(id, {
          resolve: (message) => { clearTimeout(timer); resolve(message); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        });
        if (!this.#write({ op: 'restart', id })) {
          clearTimeout(timer);
          this.controlWaiters.delete(id);
          reject(appErrorFromBridge('failed to send notebook restart request', 'notebook_kernel_exited'));
        }
      });
      this.#recordControl('notebookRestart', reason, started, simulatedMs, 'restart kernel');
    } catch (error) {
      this.#recordControl('notebookRestart', reason, started, simulatedMs, 'restart kernel', error);
      throw error;
    }
  }

  async close({ force = false } = {}) {
    if (this.closed) return;
    this.closed = true;
    const process = this.process;
    if (process && !this.exited) {
      if (!force) {
        try { process.write(`${JSON.stringify({ op: 'shutdown' })}\n`); } catch { /* ignore */ }
        await new Promise(resolve => {
          const timer = setTimeout(resolve, BRIDGE_SHUTDOWN_TIMEOUT_MS);
          timer.unref?.();
          const previous = this.onExit;
          this.onExit = (error) => {
            clearTimeout(timer);
            previous?.(error);
            resolve();
          };
        });
      }
      try { process.close?.(); } catch { /* already gone */ }
    }
    const error = appErrorFromBridge('notebook kernel was shut down', 'notebook_kernel_exited');
    for (const [id, entry] of [...this.pending.entries()]) {
      this.pending.delete(id);
      entry.reject(error);
    }
    for (const [id, waiter] of [...this.controlWaiters.entries()]) {
      this.controlWaiters.delete(id);
      waiter.reject(error);
    }
    this.ready = false;
    this.exited = true;
  }
}
