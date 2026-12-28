import { AppError } from '../http/AppError.js';
import { evaluateRuntimeCompatibility } from '../runtime/RuntimeCompatibility.js';

const PYTHON_COMMAND_RE = /^python(?:3(?:\.\d+)?)?$/i;

/** Whether the tutorial declares a Python need (language, packages, command, or notebook). */
export function tutorialUsesPython(tutorial) {
  if (!tutorial || typeof tutorial !== 'object') return false;
  const language = String(tutorial.language || '').trim().toLowerCase();
  if (language === 'python' || language === 'python3') return true;
  const requirements = tutorial.runtime_requirements || {};
  const pythonPackages = requirements.packages?.python;
  if (
    pythonPackages
    && typeof pythonPackages === 'object'
    && !Array.isArray(pythonPackages)
    && Object.keys(pythonPackages).length > 0
  ) {
    return true;
  }
  const commands = requirements.commands;
  if (commands && typeof commands === 'object'
    && Object.keys(commands).some(name => PYTHON_COMMAND_RE.test(String(name).trim()))) {
    return true;
  }
  for (const step of Array.isArray(tutorial.steps) ? tutorial.steps : []) {
    if (typeof step?.notebook_file === 'string' && step.notebook_file.trim()) return true;
  }
  return false;
}

function checkIssue(check, kind) {
  if (!check || check.satisfied !== false) return null;
  const name = String(check.name || '').trim();
  if (!name) return null;
  const manager = kind === 'package' && typeof check.manager === 'string' ? check.manager.trim() : '';
  const found = Boolean(check.found);
  return {
    code: found ? 'version_mismatch' : (kind === 'package' ? 'package_missing' : 'tool_missing'),
    kind,
    name,
    ...(manager ? { manager } : {}),
    ...(check.requirement ? { requirement: check.requirement } : {}),
  };
}

function probeIssues(probe) {
  if (!probe) return [{ code: 'probe_failed' }];
  if (probe.ok !== false) return [];
  const details = probe.details && typeof probe.details === 'object' ? probe.details : null;
  if (!details) return [{ code: 'probe_failed' }];
  const issues = [];
  for (const check of Array.isArray(details.checks) ? details.checks : []) {
    const issue = checkIssue(check, 'tool');
    if (issue) issues.push(issue);
  }
  for (const check of Array.isArray(details.package_checks) ? details.package_checks : []) {
    const issue = checkIssue(check, 'package');
    if (issue) issues.push(issue);
  }
  if (!issues.length) issues.push({ code: 'probe_failed' });
  return issues;
}

function compatibilityIssues(compatibility) {
  const issues = [];
  for (const warning of Array.isArray(compatibility?.warnings) ? compatibility.warnings : []) {
    if (warning?.code === 'platform_mismatch') {
      issues.push({
        code: 'platform_mismatch',
        required: warning.required || '',
        actual: warning.actual || '',
      });
    } else if (warning?.code === 'capability_unsupported') {
      issues.push({ code: 'capability_unsupported', name: String(warning.capability || '') });
    } else if (warning?.code === 'capability_unknown') {
      issues.push({ code: 'capability_unknown', name: String(warning.capability || '') });
    }
  }
  return issues;
}

/** Whether the current tutorial can run in the probed environment. */
export function evaluateRuntimeReadiness({ sessionReady = false, probe = null, compatibility = null } = {}) {
  if (!sessionReady) {
    return { ready: false, status: 'offline', issues: [{ code: 'offline' }] };
  }
  const issues = [...probeIssues(probe), ...compatibilityIssues(compatibility)];
  return {
    ready: issues.length === 0,
    status: issues.length ? 'blocked' : 'ready',
    issues,
  };
}

function summarizePythonEnvironment(selection) {
  if (!selection || typeof selection !== 'object') return null;
  const key = typeof selection.key === 'string' ? selection.key.trim() : '';
  if (!key) return null;
  return {
    key,
    type: typeof selection.type === 'string' ? selection.type : null,
    name: typeof selection.name === 'string' ? selection.name : null,
    python: typeof selection.python === 'string' ? selection.python : null,
    bin_dir: typeof selection.binDir === 'string' ? selection.binDir : null,
    version: typeof selection.version === 'string' && selection.version ? selection.version : null,
    ipykernel: Boolean(selection.ipykernel),
    jupyter_client: Boolean(selection.jupyterClient),
  };
}

export class DiagnosticsService {
  constructor({
    packageService,
    runtimeManager,
    workspaceService,
    sshRuntimeProvider,
    playerPayload,
    simulatedSsh = false,
    simulatedSshLatencyMs = 0,
    devTools = false,
    getDevState = null,
    pythonEnvironment = null,
  }) {
    this.packageService = packageService;
    this.runtimeManager = runtimeManager;
    this.workspaceService = workspaceService;
    this.sshRuntimeProvider = sshRuntimeProvider;
    this.playerPayload = playerPayload;
    this.simulatedSsh = Boolean(simulatedSsh);
    this.simulatedSshLatencyMs = Number(simulatedSshLatencyMs) || 0;
    this.devTools = Boolean(devTools);
    this.getDevState = getDevState || null;
    this.pythonEnvironment = pythonEnvironment;
  }

  async getEnvironmentSummary(tutorialId) {
    if (!tutorialId) {
      throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
    }
    const tutorial = await this.packageService.loadTutorial(tutorialId);
    const requirements = tutorial.runtime_requirements || null;
    const usesPython = tutorialUsesPython(tutorial);
    if (this.pythonEnvironment) {
      await this.pythonEnvironment.applyForTutorial(tutorialId).catch(() => {});
    }
    const { session_ready: sessionReady } = this.runtimeManager.describeSession();
    const activeProviderKind = this.runtimeManager.getActiveProviderKind();
    const probe = await this.runtimeManager.probe(undefined, {
      requirements,
    }).catch(() => null);
    const compatibility = evaluateRuntimeCompatibility(requirements, {
      platform: sessionReady ? probe?.details?.platform ?? null : null,
      capabilities: sessionReady ? probe?.capabilities ?? null : null,
    });
    const readiness = evaluateRuntimeReadiness({ sessionReady, probe, compatibility });
    const details = probe?.details && typeof probe.details === 'object' ? probe.details : {};
    let pythonSelection = null;
    if (usesPython && this.pythonEnvironment) {
      pythonSelection = await this.pythonEnvironment.getSelection(tutorialId).catch(() => null);
    }
    return {
      provider: activeProviderKind || null,
      selected_environment: this.runtimeManager.getSelectedProviderKind() || null,
      session_ready: sessionReady,
      platform: sessionReady ? (details.platform ?? null) : null,
      ready: readiness.ready,
      status: readiness.status,
      issues: readiness.issues,
      checks: Array.isArray(details.checks) ? details.checks : [],
      package_checks: Array.isArray(details.package_checks) ? details.package_checks : [],
      uses_python: usesPython,
      python_environment: summarizePythonEnvironment(pythonSelection),
    };
  }

  async getDiagnostics(tutorialId) {
    if (!tutorialId) {
      throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
    }
    const tutorial = await this.packageService.loadTutorial(tutorialId);
    const requirements = tutorial.runtime_requirements || null;
    const usesPython = tutorialUsesPython(tutorial);
    if (this.pythonEnvironment) {
      await this.pythonEnvironment.applyForTutorial(tutorialId).catch(() => {});
    }
    const probe = await this.runtimeManager.probe(undefined, {
      requirements,
    }).catch(() => null);
    const pythonEnvironments = usesPython && this.pythonEnvironment
      ? await this.pythonEnvironment.listEnvironments(tutorialId).catch(() => null)
      : null;
    const { session_ready: sessionReady } = this.runtimeManager.describeSession();
    const activeProviderKind = this.runtimeManager.getActiveProviderKind();
    const activeProvider = this.runtimeManager.getActiveProvider();
    const compatibility = evaluateRuntimeCompatibility(requirements, {
      platform: sessionReady ? probe?.details?.platform ?? null : null,
      capabilities: sessionReady ? probe?.capabilities ?? null : null,
    });
    const readiness = evaluateRuntimeReadiness({ sessionReady, probe, compatibility });
    const devState = this.getDevState?.() || {
      simulateSsh: this.simulatedSsh,
      simulatedSshLatencyMs: this.simulatedSshLatencyMs,
    };
    const simulatedSsh = activeProviderKind === 'local'
      && activeProvider?.kind === 'local'
      && activeProvider?.simulatedSsh === true;
    let connection = this.sshRuntimeProvider.describeConnection();
    if (activeProviderKind !== 'ssh' && (connection.connected || connection.ready)) {
      connection = { ...connection, connected: false, ready: false };
    }
    return {
      package: {
        id: tutorial.id,
        version: tutorial.version,
        digest: tutorial.package_digest,
        source_key: tutorial.source_key,
        source_type: tutorial.source_type,
        tutorials_dir: tutorial.source_type === 'development'
          ? this.packageService.tutorialsDir || null
          : null,
      },
      runtime: {
        provider: activeProviderKind,
        session_ready: sessionReady,
        selected_environment: this.runtimeManager.getSelectedProviderKind(),
        probe,
        requirements,
        uses_python: usesPython,
        python_environments: pythonEnvironments,
        compatibility,
        readiness,
        workspace: this.workspaceService.describe(),
        simulated_ssh: simulatedSsh,
        simulated_ssh_latency_ms: simulatedSsh
          ? Math.max(0, Number(devState.simulatedSshLatencyMs) || 0)
          : 0,
        dev_tools: this.devTools,
      },
      connection,
      player: this.playerPayload(),
    };
  }
}
