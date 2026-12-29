import { currentRuntimeTraceReason } from './RuntimeTrace.js';
import { toFileBytes } from '../util/fileContent.js';

const TRACED_OPS = new Set([
  'prepareSession',
  'prepareWorkspaceDir',
  'exec',
  'writeFiles',
  'readFiles',
  'uploadScript',
  'runCaptured',
  'attachTerminal',
  'attachCommand',
  'probeTools',
  'pointWorkspace',
  'exportWorkspaceArchive',
  'preparePreviewOutput',
  'statPreviewOutput',
  'readPreviewOutput',
  'openPreviewTunnel',
  'openProcess',
  'setPythonEnvironment',
  'setTutorialDataId',
  'dispose',
]);

// Simulated SSH latency is added at the logical transport boundary only;
// methods that internally call another session method do not double-delay.
const DELAYED_OPS = new Set([
  'exec',
  'writeFiles',
  'readFiles',
  'uploadScript',
  'runCaptured',
  'attachTerminal',
  'attachCommand',
  'probeTools',
  'openProcess',
]);

const instrumentedSessions = new WeakSet();
const sessionProviders = new WeakMap();

export function runtimeProviderForSession(session, fallback = 'unknown') {
  return sessionProviders.get(session) || fallback;
}

function preview(value, max = 180) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function contentBytes(value) {
  return toFileBytes(value).length;
}

function totalFileBytes(files) {
  let total = 0;
  for (const file of files || []) {
    if (file && file.type !== 'dir') total += toFileBytes(file.content, file.encoding).length;
  }
  return total;
}

function inlineScriptDetail(opts) {
  return opts?.scriptContent === null || opts?.scriptContent === undefined
    ? ''
    : ` inline-script=${contentBytes(opts.scriptContent)} B`;
}

function describeCall(op, args = []) {
  switch (op) {
    case 'exec': {
      const cmd = Array.isArray(args[0]) ? args[0].join(' ') : String(args[0] ?? '');
      const opts = args[1] || {};
      return preview(`cwd=${opts.cwd || '-'} cmd=${cmd}`);
    }
    case 'writeFiles': {
      const files = Array.isArray(args[0]) ? args[0] : [];
      const opts = args[1] || {};
      return `${files.length} file(s), ${totalFileBytes(files)} B${opts.clear === false ? ', no-clear' : ''}`;
    }
    case 'readFiles':
      return 'read workspace files';
    case 'uploadScript': {
      const script = args[0];
      const remotePath = args[1];
      return `${preview(remotePath, 140)} (${contentBytes(script)} B)`;
    }
    case 'runCaptured': {
      const remoteScript = args[0];
      const opts = args[1] || {};
      const env = opts.env ? ` env=${Object.keys(opts.env).join(',')}` : '';
      return `${preview(remoteScript, 140)} timeout=${opts.timeoutMs ?? 'default'}ms${env}${inlineScriptDetail(opts)}`;
    }
    case 'openProcess': {
      const cmd = Array.isArray(args[0]) ? args[0].join(' ') : String(args[0] ?? '');
      return preview(cmd, 160);
    }
    case 'preparePreviewOutput':
      return 'prepare preview output';
    case 'statPreviewOutput':
    case 'readPreviewOutput':
      return preview(args[0], 140);
    case 'openPreviewTunnel': {
      const opts = args[0] || {};
      return `${opts.host || '-'}:${opts.port ?? '-'}`;
    }
    case 'attachTerminal':
      return 'interactive bash';
    case 'attachCommand':
      return `${preview(args[0], 140)}${inlineScriptDetail(args[1])}`;
    case 'probeTools': {
      const names = Array.isArray(args[0]) ? args[0] : [];
      return names.join(', ') || 'bash';
    }
    case 'setTutorialDataId':
      return preview(args[0] ?? '(none)', 80);
    case 'prepareSession':
      return 'prepare session';
    case 'prepareWorkspaceDir':
      return 'prepare workspace directory';
    case 'pointWorkspace':
      return preview(args[0], 140);
    case 'exportWorkspaceArchive':
      return 'workspace archive';
    case 'dispose':
      return 'dispose session';
    default:
      return op;
  }
}

function describeResult(op, result) {
  if (op === 'exec' && result && typeof result === 'object') {
    const bytes = contentBytes(result.stdout || '') + contentBytes(result.stderr || '');
    const exit = result.exitCode === undefined ? 'exit=?' : `exit=${result.exitCode}`;
    return { bytes, detail: `${exit}, ${bytes} B` };
  }
  if (op === 'writeFiles' || op === 'uploadScript' || op === 'readFiles') {
    if (Array.isArray(result)) {
      return { bytes: totalFileBytes(result), detail: `${result.length} file(s)` };
    }
    if (result && typeof result === 'object' && op === 'uploadScript') {
      return { detail: preview(result.path, 140) };
    }
  }
  if (op === 'readPreviewOutput' && result && typeof result === 'object') {
    const bytes = Number(result.size) || result.data?.length || 0;
    return { bytes, detail: `${bytes} B` };
  }
  if (op === 'statPreviewOutput') {
    if (!result) return { detail: 'missing' };
    if (typeof result === 'object') return { detail: `${Number(result.size) || 0} B` };
  }
  if (op === 'openPreviewTunnel' && result && typeof result === 'object') {
    return { detail: `${result.host || '127.0.0.1'}:${Number(result.port) || 0}` };
  }
  return {};
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Wrap a RuntimeSession so every logical IO/command call is traced and (only
 * when explicitly enabled for simulated SSH) delayed by a fixed latency.
 * Internal provider calls still run on the original session object, avoiding
 * duplicate entries for nested helper calls.
 */
function resolveSimulatedDelay(source) {
  const raw = typeof source === 'function' ? source() : source;
  return Math.max(0, Number(raw) || 0);
}

export function instrumentRuntimeSession(session, {
  trace = null,
  provider = 'local',
  simulateDelayMs = 0,
} = {}) {
  if (!session || typeof session !== 'object') return session;
  if (instrumentedSessions.has(session)) return session;
  const dynamicDelay = typeof simulateDelayMs === 'function';
  const initialDelayMs = resolveSimulatedDelay(simulateDelayMs);
  if (!trace?.enabled && !dynamicDelay && initialDelayMs <= 0) return session;

  const cache = new Map();
  const proxy = new Proxy(session, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function' || !TRACED_OPS.has(prop)) return value;
      let wrapped = cache.get(prop);
      if (!wrapped) {
        const op = String(prop);
        wrapped = function tracedRuntimeCall(...args) {
          const reason = currentRuntimeTraceReason(`session:${op}`);
          const simulatedMs = DELAYED_OPS.has(op) ? resolveSimulatedDelay(simulateDelayMs) : 0;
          const started = performance.now();
          const baseDetail = describeCall(op, args);
          const invoke = async () => {
            if (simulatedMs > 0) await wait(simulatedMs);
            return value.apply(target, args);
          };
          return invoke().then(
            (result) => {
              const durationMs = performance.now() - started;
              const extra = describeResult(op, result);
              trace?.record({
                provider,
                op,
                reason,
                durationMs,
                simulatedMs,
                ok: true,
                detail: extra.detail ? `${baseDetail} → ${extra.detail}` : baseDetail,
                ...(extra.bytes !== undefined ? { bytes: extra.bytes } : {}),
              });
              return result;
            },
            (error) => {
              const durationMs = performance.now() - started;
              trace?.record({
                provider,
                op,
                reason,
                durationMs,
                simulatedMs,
                ok: false,
                detail: baseDetail,
                error: preview(error?.message || error || 'error', 160),
              });
              throw error;
            }
          );
        };
        cache.set(prop, wrapped);
      }
      return wrapped;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
    has(target, prop) {
      return prop in target;
    },
    ownKeys(target) {
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, prop) {
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  instrumentedSessions.add(session);
  instrumentedSessions.add(proxy);
  sessionProviders.set(session, provider);
  sessionProviders.set(proxy, provider);
  return proxy;
}
