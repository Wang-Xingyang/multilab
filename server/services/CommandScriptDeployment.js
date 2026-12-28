import crypto from 'node:crypto';
import { currentRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { runtimeProviderForSession } from '../runtime/RuntimeInstrumentation.js';

export const SCRIPT_DEPLOY_MODES = Object.freeze({
  ON_EXEC: 'on-exec',
  SESSION_CACHE: 'session-cache',
});

function scriptDigest(script, remotePath) {
  return crypto.createHash('sha256')
    .update(String(script ?? ''))
    .update('\0')
    .update(String(remotePath ?? ''))
    .digest('hex');
}

/**
 * Decides how declared command scripts reach the runtime workspace.
 *
 * Default `on-exec` matches the original behavior: every command execution
 * deploys the script to its stable temp path. Opt-in `session-cache` skips
 * re-uploading when the same session already deployed the same content to the
 * same path; session replacement or content/path changes miss the cache.
 * Remote temp files are assumed to live for the lifetime of the session.
 */
export class CommandScriptDeployment {
  constructor({ mode = SCRIPT_DEPLOY_MODES.ON_EXEC, trace = null } = {}) {
    this.mode = mode === SCRIPT_DEPLOY_MODES.SESSION_CACHE
      ? SCRIPT_DEPLOY_MODES.SESSION_CACHE
      : SCRIPT_DEPLOY_MODES.ON_EXEC;
    this.trace = trace;
    this.deployments = new WeakMap();
  }

  setMode(mode) {
    const next = mode === SCRIPT_DEPLOY_MODES.SESSION_CACHE
      ? SCRIPT_DEPLOY_MODES.SESSION_CACHE
      : SCRIPT_DEPLOY_MODES.ON_EXEC;
    if (next !== this.mode) {
      this.mode = next;
      this.invalidate();
    }
    return this.mode;
  }

  async ensureScript({ session, stepId, commandId, script }) {
    const remotePath = session.tempScriptPath(stepId, commandId);
    if (this.mode !== SCRIPT_DEPLOY_MODES.SESSION_CACHE) {
      await session.uploadScript(script, remotePath);
      return { path: remotePath, uploaded: true, skipped: false };
    }
    const epoch = Number(session.lifecycleEpoch) || 1;
    const digest = scriptDigest(script, remotePath);
    const deployed = this.deployments.get(session);
    const cached = deployed?.get(remotePath);
    if (cached && cached.digest === digest && cached.epoch === epoch) {
      this.trace?.record({
        provider: runtimeProviderForSession(session, 'unknown'),
        op: 'uploadScript',
        reason: currentRuntimeTraceReason('command:script'),
        durationMs: 0,
        simulatedMs: 0,
        ok: true,
        skipped: true,
        bytes: Buffer.byteLength(String(script ?? ''), 'utf8'),
        detail: `${remotePath} (session cache hit)`,
      });
      return { path: remotePath, uploaded: false, skipped: true };
    }
    await session.uploadScript(script, remotePath);
    const next = deployed || new Map();
    next.set(remotePath, { digest, epoch });
    this.deployments.set(session, next);
    return { path: remotePath, uploaded: true, skipped: false };
  }

  invalidate(session = null) {
    if (session && typeof session === 'object') this.deployments.delete(session);
    else this.deployments = new WeakMap();
  }
}
