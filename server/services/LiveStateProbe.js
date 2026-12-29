import fs from 'fs/promises';
import path from 'path';
import { findStep, resolveStepLiveState } from './PackageManifest.js';
import { resolvePackagePath } from './PathPolicy.js';
import { dirExists } from './HostSaveFiles.js';
import { usesHostFilesystem } from '../workspace/WorkspaceStrategy.js';
import {
  collectHostWorkspaceSummary,
  remoteWorkspaceSummaryCommand,
  parseRemoteWorkspaceSummary,
} from '../workspace/WorkspaceSummary.js';

export const LIVE_STATE_MAX_OUTPUT_BYTES = 32 * 1024;
export const LIVE_STATE_MAX_TEXT_CHARS = 4096;
export const LIVE_STATE_TIMEOUT_MS = 5000;

function boundedError(value, fallback = 'live state probe failed') {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  return text.length > 400 ? `${text.slice(0, 400)}...` : text;
}

export function buildLiveStateErrorData(spec, reason, error, exitCode, durationMs) {
  return {
    ok: false,
    source: spec.source || 'script',
    state: null,
    format: spec.format || 'json',
    reason,
    error: boundedError(error),
    exitCode,
    durationMs,
  };
}

/**
 * Resolves a step's live_state declaration and runs the matching read-only
 * producer: a package script, a host/remote workspace summary, or a built-in
 * environment summary.
 */
export class LiveStateProbe {
  constructor({
    packageService,
    runtimeManager,
    securityPolicyService = null,
    workspaceService = null,
    scriptDeployment = null,
    pythonEnvironment = null,
    diagnosticsService = null,
  }) {
    this.packageService = packageService;
    this.runtimeManager = runtimeManager;
    this.securityPolicyService = securityPolicyService;
    this.workspaceService = workspaceService;
    this.scriptDeployment = scriptDeployment;
    this.pythonEnvironment = pythonEnvironment;
    this.diagnosticsService = diagnosticsService;
    this.applyPythonEnvironment = pythonEnvironment
      ? tutorialId => pythonEnvironment.applyForTutorial(tutorialId).catch(() => {})
      : async () => {};
  }

  async run(task, current, context) {
    const { cfg: rawCfg, tutorialDir } = await this.packageService.loadTutorialConfig(current.tutorialId);
    const rawStep = findStep(rawCfg, current.stepId);
    const spec = await resolveStepLiveState(tutorialDir, rawStep.live_state);
    if (!spec) return null;
    if (spec.source === 'workspace') {
      return this.#runWorkspaceSummary(task, current, context, spec);
    }
    if (spec.source === 'environment') {
      return this.#runEnvironmentSummary(task, current, spec);
    }
    return this.#runScriptProbe(task, current, context, spec, { rawCfg, tutorialDir });
  }

  async #resolveWorkspaceCwd(context, current) {
    const strategy = this.workspaceService?.describe?.() || null;
    const hostLocal = usesHostFilesystem(strategy);
    if (!hostLocal) {
      const active = this.workspaceService?.isActiveFor?.({
        tutorialId: current.tutorialId,
        stepId: current.stepId,
        generation: current.generation,
      });
      if (!active) return { skip: true };
      return { cwd: null };
    }
    const saveDir = context.saveDir || null;
    if (saveDir && await dirExists(saveDir)) return { cwd: saveDir };
    try {
      const loaded = await this.packageService.loadTutorialConfig(current.tutorialId);
      if (loaded?.tutorialDir) {
        const templateDir = path.join(loaded.tutorialDir, 'steps', current.stepId, 'files');
        if (await dirExists(templateDir)) return { cwd: templateDir };
      }
    } catch {
      // Fall through to skip when no readable workspace root is available.
    }
    return { skip: true };
  }

  #getSession() {
    try {
      return this.runtimeManager?.getSession?.() || null;
    } catch {
      return null;
    }
  }

  async #runWorkspaceSummary(task, current, context, spec) {
    const startedAt = Date.now();
    try {
      const strategy = this.workspaceService?.describe?.() || null;
      const hostLocal = usesHostFilesystem(strategy);
      const cwdInfo = await this.#resolveWorkspaceCwd(context, current);
      if (cwdInfo.skip) return null;
      let summary;
      if (hostLocal) {
        if (!cwdInfo.cwd) return null;
        summary = await collectHostWorkspaceSummary(cwdInfo.cwd);
      } else {
        const session = this.#getSession();
        if (!session) return null;
        const root = this.workspaceService?.workspaceRoot?.() || session.workspaceLink || null;
        const target = this.workspaceService?.validatePath && root
          ? this.workspaceService.validatePath(root)
          : root;
        if (!target) return null;
        const result = await session.exec(remoteWorkspaceSummaryCommand(target), {
          cwd: '/',
          maxOutputBytes: LIVE_STATE_MAX_OUTPUT_BYTES,
        });
        if (result?.exitCode !== 0) {
          const message = String(result?.stderr || '').trim() || 'workspace summary failed';
          throw new Error(message);
        }
        summary = parseRemoteWorkspaceSummary(result?.stdout || '', result?.truncated);
      }
      return {
        ok: true,
        source: 'workspace',
        state: summary,
        format: 'json',
        reason: task.reason,
        error: null,
        exitCode: null,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      return buildLiveStateErrorData(
        spec,
        task.reason,
        error?.message,
        null,
        Date.now() - startedAt
      );
    }
  }

  async #runEnvironmentSummary(task, current, spec) {
    const startedAt = Date.now();
    if (!this.diagnosticsService) {
      return buildLiveStateErrorData(spec, task.reason, 'environment summary unavailable', null, 0);
    }
    try {
      const state = await this.diagnosticsService.getEnvironmentSummary(current.tutorialId);
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('invalid environment summary');
      }
      return {
        ok: true,
        source: 'environment',
        state,
        format: 'json',
        reason: task.reason,
        error: null,
        exitCode: null,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      return buildLiveStateErrorData(
        spec,
        task.reason,
        error?.message,
        null,
        Date.now() - startedAt
      );
    }
  }

  async #runScriptProbe(task, current, context, spec, { rawCfg, tutorialDir }) {
    const { tutorialId: tutorial, stepId } = current;
    await this.securityPolicyService?.authorizeCommand?.({ tutorial });
    await this.applyPythonEnvironment(tutorial);
    const scriptPath = resolvePackagePath(tutorialDir, spec.script);
    const script = await fs.readFile(scriptPath, 'utf8');
    const cwdInfo = await this.#resolveWorkspaceCwd(context, current);
    if (cwdInfo.skip) return null;
    const session = this.#getSession();
    if (!session) return null;
    await session.setTutorialDataId(rawCfg.id || tutorial).catch(() => {});
    let remoteScript;
    let inlineOpts = {};
    if (this.scriptDeployment) {
      const deployed = await this.scriptDeployment.ensureScript({
        session,
        stepId,
        commandId: 'live-state',
        script,
        allowInline: true,
      });
      remoteScript = deployed.path;
      if (typeof deployed.inlineContent === 'string') inlineOpts = { scriptContent: deployed.inlineContent };
    } else {
      remoteScript = session.tempScriptPath(stepId, 'live-state');
      await session.uploadScript(script, remoteScript);
    }
    const startedAt = Date.now();
    let result;
    try {
      result = await session.runCaptured(remoteScript, {
        timeoutMs: LIVE_STATE_TIMEOUT_MS,
        ...(cwdInfo.cwd ? { cwd: cwdInfo.cwd } : {}),
        maxOutputBytes: LIVE_STATE_MAX_OUTPUT_BYTES,
        ...inlineOpts,
      });
    } catch (error) {
      return buildLiveStateErrorData(
        spec,
        task.reason,
        error?.message,
        null,
        Date.now() - startedAt
      );
    }
    const durationMs = Date.now() - startedAt;
    const stdout = String(result?.stdout ?? '');
    const stderr = String(result?.stderr ?? '').trim();
    const exitCode = typeof result?.exitCode === 'number' ? result.exitCode : null;
    if (result?.truncated || Buffer.byteLength(stdout, 'utf8') > LIVE_STATE_MAX_OUTPUT_BYTES) {
      return buildLiveStateErrorData(spec, task.reason, 'state output too large', exitCode, durationMs);
    }
    if (exitCode !== 0) {
      const timedOut = exitCode === 124 || exitCode === 137;
      const error = timedOut
        ? 'state probe timed out'
        : (stderr ? boundedError(stderr) : `state probe exited with code ${exitCode}`);
      return buildLiveStateErrorData(spec, task.reason, error, exitCode, durationMs);
    }
    const trimmed = stdout.trim();
    if (spec.format === 'text') {
      if (trimmed.length > LIVE_STATE_MAX_TEXT_CHARS) {
        return buildLiveStateErrorData(spec, task.reason, 'state text too large', exitCode, durationMs);
      }
      return {
        ok: true,
        source: 'script',
        state: trimmed,
        format: 'text',
        reason: task.reason,
        error: null,
        exitCode,
        durationMs,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed || 'null');
    } catch {
      return buildLiveStateErrorData(spec, task.reason, 'invalid JSON state output', exitCode, durationMs);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return buildLiveStateErrorData(
        spec,
        task.reason,
        'JSON state must be an object',
        exitCode,
        durationMs
      );
    }
    return {
      ok: true,
      source: 'script',
      state: parsed,
      format: 'json',
      reason: task.reason,
      error: null,
      exitCode,
      durationMs,
    };
  }
}
