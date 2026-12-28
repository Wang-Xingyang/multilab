import { AppError } from '../http/AppError.js';
import { SCRIPT_DEPLOY_MODES } from './CommandScriptDeployment.js';

export const DEV_LATENCY_MAX_MS = 5000;
export const DEV_TOOL_CACHE_MAX_MS = 3_600_000;

function invalid(field, message) {
  return new AppError('invalid_request', message, { statusCode: 400, field });
}

function readBoolean(raw, field) {
  if (typeof raw !== 'boolean') {
    throw invalid(field, `${field} must be a boolean`);
  }
  return raw;
}

function readInteger(raw, field, { min, max }) {
  const value = Number(raw);
  if (raw === null || raw === '' || !Number.isFinite(value) || !Number.isInteger(value)
    || value < min || value > max) {
    throw invalid(field, `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/**
 * Development-only runtime settings shared by the trace panel and services.
 * Values apply to the current process and are not persisted; startup still
 * follows environment variables until the panel changes them.
 */
export class DevRuntimeSettings {
  constructor({
    devState,
    runtimeTrace,
    runtimeManager,
    runtimeCoordinator,
    workspaceService,
    scriptDeployment,
    nativeLocalProvider,
    simulatedLocalProvider,
    localLabSupported = () => true,
  }) {
    this.devState = devState;
    this.runtimeTrace = runtimeTrace;
    this.runtimeManager = runtimeManager;
    this.runtimeCoordinator = runtimeCoordinator;
    this.workspaceService = workspaceService;
    this.scriptDeployment = scriptDeployment;
    this.nativeLocalProvider = nativeLocalProvider;
    this.simulatedLocalProvider = simulatedLocalProvider;
    this.localLabSupported = localLabSupported;
  }

  snapshot() {
    const localProvider = this.runtimeManager.findProvider('local');
    const workspace = this.workspaceService?.describe?.() || null;
    return {
      dev_tools: true,
      simulate_ssh: Boolean(this.devState.simulateSsh),
      simulated_ssh_latency_ms: Math.max(0, Number(this.devState.simulatedSshLatencyMs) || 0),
      latency_max_ms: DEV_LATENCY_MAX_MS,
      local_lab_supported: Boolean(this.localLabSupported()),
      active_provider: this.runtimeManager?.getActiveProviderKind?.() || null,
      selected_environment: this.runtimeManager?.getSelectedProviderKind?.() || null,
      active_local_provider: localProvider === this.simulatedLocalProvider ? 'simulated-ssh' : 'local',
      workspace: workspace ? { kind: workspace.kind || null, watch: workspace.watch || null } : null,
      script_deploy_mode: this.scriptDeployment.mode,
      tool_version_cache_ttl_ms: Math.max(0, Number(this.nativeLocalProvider.toolVersionCacheTtlMs) || 0),
      find_poll_interval_ms: this.workspaceService?.getFindPollIntervalMs?.() ?? null,
      trace_capacity: Number(this.runtimeTrace?.capacity) || 400,
    };
  }

  async update(patch = {}) {
    const body = patch && typeof patch === 'object' ? patch : {};
    const has = key => Object.prototype.hasOwnProperty.call(body, key);
    const next = {
      simulateSsh: Boolean(this.devState.simulateSsh),
      simulatedSshLatencyMs: Math.max(0, Number(this.devState.simulatedSshLatencyMs) || 0),
      scriptDeployMode: this.scriptDeployment.mode,
      toolVersionCacheTtlMs: Math.max(0, Number(this.nativeLocalProvider.toolVersionCacheTtlMs) || 0),
      findPollIntervalMs: this.workspaceService?.getFindPollIntervalMs?.() ?? null,
    };

    if (has('simulate_ssh')) {
      next.simulateSsh = readBoolean(body.simulate_ssh, 'simulate_ssh');
    }
    if (has('simulated_ssh_latency_ms')) {
      next.simulatedSshLatencyMs = readInteger(body.simulated_ssh_latency_ms, 'simulated_ssh_latency_ms', {
        min: 0,
        max: DEV_LATENCY_MAX_MS,
      });
    }
    if (has('script_deploy_mode')) {
      if (body.script_deploy_mode !== SCRIPT_DEPLOY_MODES.ON_EXEC
        && body.script_deploy_mode !== SCRIPT_DEPLOY_MODES.SESSION_CACHE) {
        throw invalid(
          'script_deploy_mode',
          `script_deploy_mode must be ${SCRIPT_DEPLOY_MODES.ON_EXEC} or ${SCRIPT_DEPLOY_MODES.SESSION_CACHE}`
        );
      }
      next.scriptDeployMode = body.script_deploy_mode;
    }
    if (has('tool_version_cache_ttl_ms')) {
      next.toolVersionCacheTtlMs = readInteger(body.tool_version_cache_ttl_ms, 'tool_version_cache_ttl_ms', {
        min: 0,
        max: DEV_TOOL_CACHE_MAX_MS,
      });
    }
    if (has('find_poll_interval_ms')) {
      const raw = body.find_poll_interval_ms;
      next.findPollIntervalMs = raw === null || raw === ''
        ? null
        : readInteger(raw, 'find_poll_interval_ms', { min: 250, max: 60_000 });
    }

    if (has('simulate_ssh') && next.simulateSsh && !this.localLabSupported()) {
      throw new AppError('local_unsupported', 'Local lab is not supported on this player', {
        statusCode: 409,
      });
    }

    if (next.scriptDeployMode !== this.scriptDeployment.mode) {
      this.scriptDeployment.setMode(next.scriptDeployMode);
    }
    if (next.toolVersionCacheTtlMs !== this.nativeLocalProvider.toolVersionCacheTtlMs) {
      this.nativeLocalProvider.setToolVersionCacheTtlMs(next.toolVersionCacheTtlMs);
    }
    if (next.toolVersionCacheTtlMs !== this.simulatedLocalProvider.toolVersionCacheTtlMs) {
      this.simulatedLocalProvider.setToolVersionCacheTtlMs(next.toolVersionCacheTtlMs);
    }
    const currentPoll = this.workspaceService?.getFindPollIntervalMs?.() ?? null;
    if (next.findPollIntervalMs !== currentPoll) {
      this.workspaceService.setFindPollIntervalMs(next.findPollIntervalMs);
    }

    const simulateChanged = next.simulateSsh !== Boolean(this.devState.simulateSsh);
    const latencyChanged = next.simulatedSshLatencyMs !== Number(this.devState.simulatedSshLatencyMs);
    this.devState.simulateSsh = next.simulateSsh;
    this.devState.simulatedSshLatencyMs = next.simulatedSshLatencyMs;
    if (simulateChanged || latencyChanged) {
      this.runtimeTrace.setSimulation({
        enabled: this.devState.simulateSsh,
        delayMs: this.devState.simulateSsh ? this.devState.simulatedSshLatencyMs : 0,
      });
    }

    let switchResult = null;
    if (simulateChanged) {
      const nextProvider = this.devState.simulateSsh
        ? this.simulatedLocalProvider
        : this.nativeLocalProvider;
      const tutorial = typeof body.tutorial === 'string' && body.tutorial ? body.tutorial : null;
      const stepId = typeof body.step === 'string' && body.step ? body.step : null;
      switchResult = await this.runtimeCoordinator.switchLocalProvider(nextProvider, {
        tutorial,
        stepId,
      });
    }

    return {
      dev: this.snapshot(),
      runtime_changed: Boolean(switchResult?.switched),
      step: switchResult?.step || null,
      provider: this.runtimeManager?.getActiveProviderKind?.() || null,
      selected_environment: this.runtimeManager?.getSelectedProviderKind?.() || null,
    };
  }
}
