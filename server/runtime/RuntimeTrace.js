import { AsyncLocalStorage } from 'node:async_hooks';

const traceContext = new AsyncLocalStorage();

/**
 * Tag a high-level operation so runtime IO trace entries can explain why a
 * transport call happened (route request, watcher poll, WebSocket command...).
 */
export function withRuntimeTraceReason(reason, fn) {
  if (typeof fn !== 'function') return fn;
  const label = String(reason || '').trim();
  if (!label) return fn();
  const parent = traceContext.getStore()?.reason || null;
  return traceContext.run({ reason: label, parent }, fn);
}

export function currentRuntimeTraceReason(fallback = 'operation') {
  const store = traceContext.getStore();
  return store?.reason || fallback;
}

function roundMs(value) {
  return Math.max(0, Math.round(Number(value) * 10) / 10);
}

/**
 * Bounded in-memory trace of logical runtime operations (exec, file copy,
 * script upload, command attach...). No file contents, passwords, or keys are
 * recorded; details are short summaries.
 */
export class RuntimeTrace {
  constructor({ enabled = false, capacity = 400 } = {}) {
    this.enabled = Boolean(enabled);
    this.capacity = Math.max(20, Number(capacity) || 400);
    this.seq = 0;
    this.entries = [];
    this.startedAt = Date.now();
    this.simulation = { enabled: false, delayMs: 0 };
  }

  setSimulation({ enabled = false, delayMs = 0 } = {}) {
    this.simulation = {
      enabled: Boolean(enabled),
      delayMs: Math.max(0, Number(delayMs) || 0),
    };
  }

  record(entry = {}) {
    if (!this.enabled) return null;
    this.seq += 1;
    const normalized = {
      seq: this.seq,
      at: Date.now(),
      provider: entry.provider || 'unknown',
      op: entry.op || 'operation',
      reason: entry.reason || 'operation',
      durationMs: roundMs(entry.durationMs || 0),
      simulatedMs: roundMs(entry.simulatedMs || 0),
      ok: entry.ok !== false,
      ...(entry.detail ? { detail: String(entry.detail).slice(0, 240) } : {}),
      ...(entry.bytes !== undefined ? { bytes: Number(entry.bytes) || 0 } : {}),
      ...(entry.skipped ? { skipped: true } : {}),
      ...(entry.error ? { error: String(entry.error).slice(0, 200) } : {}),
      ...(entry.parentReason ? { parentReason: String(entry.parentReason).slice(0, 120) } : {}),
    };
    this.entries.push(normalized);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
    return normalized;
  }

  clear() {
    this.entries = [];
    return { cleared: true };
  }

  stats() {
    const byProvider = {};
    const byOp = {};
    const byReason = {};
    let simulatedMs = 0;
    let durationMs = 0;
    for (const entry of this.entries) {
      durationMs += entry.durationMs || 0;
      simulatedMs += entry.simulatedMs || 0;
      const provider = entry.provider || 'unknown';
      const op = entry.op || 'operation';
      const reason = entry.reason || 'operation';
      const bump = (bucket, key) => {
        const item = bucket[key] || { count: 0, durationMs: 0, errors: 0, bytes: 0 };
        item.count += 1;
        item.durationMs = roundMs(item.durationMs + (entry.durationMs || 0));
        if (!entry.ok) item.errors += 1;
        item.bytes += entry.bytes || 0;
        bucket[key] = item;
      };
      bump(byProvider, provider);
      bump(byOp, op);
      bump(byReason, reason);
    }
    return {
      retained: this.entries.length,
      durationMs: roundMs(durationMs),
      simulatedMs: roundMs(simulatedMs),
      byProvider,
      byOp,
      byReason,
    };
  }

  snapshot({ since = 0, limit = 200 } = {}) {
    const max = Math.max(1, Math.min(this.capacity, Number(limit) || 200));
    const sinceSeq = Number(since) > 0 ? Number(since) : 0;
    const source = sinceSeq > 0
      ? this.entries.filter(entry => entry.seq > sinceSeq)
      : this.entries;
    return {
      enabled: this.enabled,
      seq: this.seq,
      capacity: this.capacity,
      startedAt: this.startedAt,
      simulation: { ...this.simulation },
      stats: this.stats(),
      entries: source.slice(-max),
    };
  }
}
