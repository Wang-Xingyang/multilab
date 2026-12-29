import { describeCopyStrategy } from '../workspace/WorkspaceStrategy.js';
import { createFindPollingWatcher } from '../workspace/FindPollingWatcher.js';
import { describeCapabilities } from './RuntimeContract.js';
import { AppError } from '../http/AppError.js';
import { normalizePythonEnvironment } from './PythonEnvironment.js';
import { normalizeTutorialDataId } from './localShellEnv.js';

/**
 * RuntimeProvider / RuntimeSession contract.
 *
 * Required on every provider:
 *   capabilities(), probe(), workspaceStrategy(env),
 *   planSession(env), applySession(env), startSession()
 *
 * Required on every session (RuntimeSession provides explicit defaults for
 * capabilities a runtime cannot supply; callers never probe for methods):
 *   prepareSession, prepareWorkspaceDir, exec, writeFiles, readFiles, uploadScript,
 *   runCaptured(script, { timeoutMs }), attachTerminal, attachCommand,
 *   interrupt, resize, tempScriptPath, watchFilesystem,
 *   pointWorkspace (retarget workspace at a save dir), exportWorkspaceArchive,
 *   setPythonEnvironment, setTutorialDataId, preparePreviewOutput,
 *   statPreviewOutput, readPreviewOutput, openPreviewTunnel, openProcess,
 *   onLifecycle, dispose
 *
 * Session readiness: prepareSession() idempotently establishes and initializes
 * the transport/session (connection, rcfile, protocol setup, tool probing).
 * prepareWorkspaceDir() only materializes the workspace directory and requires
 * a prepared session. Higher-level callers prepare the session explicitly and
 * then the workspace directory before workspace IO. Session operations do not
 * prepare implicitly: they either run directly or fail with
 * runtime_session_not_ready when the session was not prepared.
 *
 * Generated-preview sidecar API (outside the learner workspace):
 *   previewDir, preparePreviewOutput() -> dir | null,
 *   statPreviewOutput(relPath) -> { size } | null (null when absent), readPreviewOutput(relPath).
 *   Preview commands receive the sidecar path via MULTILAB_PREVIEW_DIR; only
 *   safe relative allowlisted files are served. Defaults: no sidecar (null)
 *   and preview_output_unsupported when reading.
 *
 * Live-preview forwarding API:
 *   openPreviewTunnel({ host, port }) -> { host, port, close() } | null.
 *   Sessions that need remote access (SSH and simulated SSH) bind a
 *   127.0.0.1-only local ephemeral port and forward to a loopback URL printed
 *   by an interactive preview command. Default is null (no forwarding; a
 *   loopback URL is opened directly). The tunnel is closed when the command
 *   ends, the WebSocket closes, the step switches/resets, or the session
 *   disposes.
 *
 * Raw process API for the notebook kernel bridge:
 *   openProcess(cmdArray, { cwd, env, onStdout, onStderr, onExit })
 *     -> { write(data), close() }. Local sessions spawn a child process;
 *   SSH sessions open a non-PTY exec channel. The bridge is owned by
 *   NotebookKernelService and runs the standard Jupyter kernel protocol via
 *   the lab's Python jupyter_client/ipykernel. Default throws
 *   notebook_kernel_unavailable.
 *
 * Lifecycle events API:
 *   onLifecycle(listener) -> unsubscribe | null. Returns null when the runtime
 *   has no lifecycle events (the default). SSH emits ready/disconnect.
 *
 * Selected Python environment API:
 *   setPythonEnvironment(env) applies a lab-side Python environment
 *   descriptor (system/conda/venv/kernelspec) to commands, terminals, probes,
 *   and the notebook kernel bridge by prepending its bin directory to PATH.
 *   pythonEnv is null when the lab's default python3 is used. Session exec
 *   accepts `{ cwd, env, timeoutMs, skipPythonEnv }`; `skipPythonEnv` runs the
 *   command without applying the selected environment (environment discovery
 *   uses it so the probe sees the lab's default PATH, not the selected env).
 *
 * Tool probe cache API:
 *   clearToolProbeCache() drops any cached probe results tied to the
 *   session's environment (SSH caches them in remoteTools). Local providers
 *   cache tool versions on the provider and expose clearToolVersionCache();
 *   RuntimeManager.invalidateToolCaches(kind) notifies provider and sessions.
 *
 * Per-tutorial data directory API:
 *   setTutorialDataId(id) selects the active tutorial's persistent lab-side
 *   data directory (~/.multilab/data/<id>) and exposes it as
 *   MULTILAB_DATA_DIR to commands, terminals, probes, and the notebook kernel
 *   bridge. The directory is created on demand, lives outside the workspace
 *   and preview sidecar, and is not cleared by step switches, resets,
 *   solutions, progress clearing, or preview runs.
 *
 * Interactive declared commands run through attachCommand: a dedicated
 * exec PTY whose completion is its exit event, not stdout markers. The
 * persistent shell's generated bash rcfile writes `start`/`prompt` lifecycle
 * events to an explicit sideband path (MULTILAB_SHELL_EVENT_FILE); providers
 * forward them to attachTerminal's onShellEvent callback so TerminalConnection
 * can drive the shell gate and trace without parsing terminal output.
 *
 * Inline script API: when `inlineScriptMaxBytes` > 0 and a script fits that
 * limit, runCaptured/attachCommand accept `{ scriptContent }` and deploy the
 * script to the given path in the same call that runs it. Default 0 means
 * callers deploy with uploadScript first.
 *
 * CommandService / SaveService must not import provider-specific clients.
 *
 * File content contract: writeFiles(files, opts) accepts entries whose
 * `content` is a Buffer/Uint8Array (or UTF-8 string) and writes the exact
 * bytes; readFiles() returns entries with `content: Buffer`. Neither method
 * interprets file content as text. Text/binary classification belongs to the
 * upper file model (server/util/fileContent.js).
 */
export class RuntimeProvider {
  constructor({ id, kind }) {
    this.id = id;
    this.kind = kind;
  }

  capabilities() {
    return describeCapabilities({ implemented: true });
  }

  async probe() {
    throw new AppError('provider_unimplemented', 'RuntimeProvider.probe() must be implemented', {
      statusCode: 501,
    });
  }

  /**
   * Describe how this provider places the lab workspace.
   * Default is copy into the session.
   */
  workspaceStrategy(env = {}) {
    return describeCopyStrategy({
      location: env?.workspace || this.workspaceDir,
    });
  }

  planSession(env = {}) {
    throw new AppError(
      'provider_unimplemented',
      'RuntimeProvider.planSession() must be implemented',
      { statusCode: 501 }
    );
  }

  async applySession() {
    // Optional. Update provider state before startSession().
  }

  async startSession() {
    throw new AppError(
      'provider_unimplemented',
      'RuntimeProvider.startSession() must be implemented',
      { statusCode: 501 }
    );
  }
}

export class RuntimeSession {
  constructor() {
    this.lifecycleEpoch = 1;
    this.pythonEnv = null;
    this.tutorialDataId = null;
    this.dataDir = null;
    this.inlineScriptMaxBytes = 0;
  }

  setPythonEnvironment(env = null) {
    this.pythonEnv = normalizePythonEnvironment(env);
    return this.pythonEnv;
  }

  /** Drop any tool probe results cached against the session environment. */
  clearToolProbeCache() {
    // Default: sessions without a cached probe table have nothing to drop.
  }

  setTutorialDataId(id = null) {
    this.tutorialDataId = normalizeTutorialDataId(id);
    return this.dataDir;
  }

  async prepareSession() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.prepareSession() must be implemented', {
      statusCode: 501,
    });
  }

  async prepareWorkspaceDir() {
    // Optional. Ensure the workspace directory exists for a prepared session.
  }

  async exec() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.exec() must be implemented', {
      statusCode: 501,
    });
  }

  /**
   * Write file entries to the workspace. `content` is raw bytes (Buffer/
   * Uint8Array) or UTF-8 text; implementations must preserve bytes exactly.
   */
  async writeFiles() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.writeFiles() must be implemented', {
      statusCode: 501,
    });
  }

  /**
   * Read workspace file entries with `content: Buffer` raw bytes.
   */
  async readFiles() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.readFiles() must be implemented', {
      statusCode: 501,
    });
  }

  async uploadScript() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.uploadScript() must be implemented', {
      statusCode: 501,
    });
  }

  async runCaptured() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.runCaptured() must be implemented', {
      statusCode: 501,
    });
  }

  async attachTerminal() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.attachTerminal() must be implemented', {
      statusCode: 501,
    });
  }

  async attachCommand() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.attachCommand() must be implemented', {
      statusCode: 501,
    });
  }

  async interrupt() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.interrupt() must be implemented', {
      statusCode: 501,
    });
  }

  async resize() {
    throw new AppError('provider_unimplemented', 'RuntimeSession.resize() must be implemented', {
      statusCode: 501,
    });
  }

  tempScriptPath(stepId, commandId) {
    return `/tmp/${stepId}.${commandId}.sh`;
  }

  async pointWorkspace() {
    // Optional. Retarget the session workspace at the current step files/ dir.
  }

  /**
   * Watch the workspace filesystem for structural changes. Default is the
   * find-polling fallback owned by WorkspaceService. Providers with native
   * watch should override this method; the contract (return { stop }) stays
   * the same.
   *
   * @returns {{ stop: () => void }}
   */
  watchFilesystem(onChange, opts = {}) {
    return createFindPollingWatcher(this, onChange, {
      ...opts,
      workspaceDir: opts.workspaceDir || this.workspaceDir,
    });
  }

  async exportWorkspaceArchive() {
    throw new AppError(
      'workspace_export_unsupported',
      'workspace export is not supported by this runtime',
      { statusCode: 501 }
    );
  }

  /**
   * Register a session lifecycle observer. Returns an unsubscribe function,
   * or null when this runtime has no lifecycle events.
   */
  onLifecycle(listener) {
    if (typeof listener !== 'function') return null;
    return null;
  }

  async preparePreviewOutput() {
    return null;
  }

  async statPreviewOutput() {
    return null;
  }

  async readPreviewOutput() {
    throw new AppError(
      'preview_output_unsupported',
      'this runtime cannot serve generated preview assets',
      { statusCode: 501 }
    );
  }

  async openPreviewTunnel() {
    return null;
  }

  async openProcess() {
    throw new AppError(
      'notebook_kernel_unavailable',
      'runtime session does not support notebook kernel process',
      { statusCode: 501 }
    );
  }

  async dispose() {
    // Optional.
  }
}
