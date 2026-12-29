import path from 'path';
import { AppError } from '../http/AppError.js';
import { ExclusiveRunner } from './ExclusiveRunner.js';
import {
  DEFAULT_WORKSPACE_LOCATION,
  resolveWorkspaceStrategy,
  usesHostFilesystem,
} from '../workspace/WorkspaceStrategy.js';
import { WorkspaceWatcher } from '../workspace/WorkspaceWatcher.js';
import {
  writeHostWorkspaceFiles,
  clearHostDirContents,
} from '../workspace/HostWorkspace.js';
import { hashWorkspaceFiles, normalizeWorkspaceEntry, writeHostFiles } from './HostSaveFiles.js';
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON, isWorkspaceChangeReason } from '../../shared/event-contract.js';

/**
 * Owns the lab workspace: init, file IO, snapshot, tree listing,
 * and watch. Does not own package templates, save identity/progress, or
 * command execution.
 *
 * Physical placement is described by a WorkspaceStrategy chosen by the
 * runtime provider. Host-local (this computer) points the workspace symlink
 * at the current step save directory and reads/writes that path directly.
 * SSH copies the current step through RuntimeSession.
 */
export class WorkspaceService {
  #flushPromise = null;

  constructor({
    runtimeManager = null,
    runtimeSession = null,
    workspaceDir = DEFAULT_WORKSPACE_LOCATION,
    eventBus = null,
    runExclusive = null,
  } = {}) {
    this.runtimeManager = runtimeManager;
    this.runtimeSession = runtimeSession;
    this.workspaceDir = workspaceDir;
    this.eventBus = eventBus;
    this.attachedHostPath = null;
    this.labWorkspace = null;
    const ownRunner = runExclusive ? null : new ExclusiveRunner();
    this.runExclusive = runExclusive || (fn => ownRunner.run(fn));
    this.watcher = new WorkspaceWatcher({
      eventBus,
      getStrategy: () => this.describe(),
      getSession: () => this.getSession(),
      hasSession: () => Boolean(this.#tryGetSession()),
      getWorkspaceDir: () => this.workspaceDir,
      onExternalChange: (change, meta) => this.#handleExternalChange(change, meta),
    });
  }

  #handleExternalChange(change, meta = {}) {
    const detectedAdoptEpoch = meta?.adoptEpoch;
    const apply = () => {
      // A watcher poll may finish and queue this callback before a server-side
      // flush adopts a newer snapshot, which already contains that change.
      if (typeof detectedAdoptEpoch === 'number' && detectedAdoptEpoch !== this.watcher.adoptEpoch()) {
        return;
      }
      const lab = this.labWorkspace;
      if (lab && !usesHostFilesystem(this.describe())) {
        lab.labDirty = true;
        lab.labDirtyEpoch = (lab.labDirtyEpoch || 0) + 1;
      }
      this.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.EXTERNAL, this.#labScope(), change);
    };
    try {
      const result = this.runExclusive(apply);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // Watcher errors must not break the polling loop.
    }
  }

  getFindPollIntervalMs() {
    return this.watcher.getFindPollIntervalMs();
  }

  setFindPollIntervalMs(value) {
    return this.watcher.setFindPollIntervalMs(value);
  }

  /**
   * Start the shared watcher for server-owned external workspace changes.
   * The server runtime owns its lifetime; events are published on the
   * tutorial event bus like every other workspace change.
   */
  startExternalWatch(opts = {}) {
    this.watcher.startExternalWatch(opts);
  }

  stopExternalWatch() {
    this.watcher.stopExternalWatch();
  }

  /** Backend-owned "workspace may have changed" event. */
  publishWorkspaceChanged(reason = WORKSPACE_CHANGE_REASON.CHANGED, scope = {}, detail = {}) {
    const resolvedReason = reason || WORKSPACE_CHANGE_REASON.CHANGED;
    if (!isWorkspaceChangeReason(resolvedReason)) {
      throw new TypeError(`unknown workspace change reason: ${resolvedReason}`);
    }
    const lab = this.labWorkspace;
    const added = Array.isArray(detail?.added) ? detail.added : null;
    const removed = Array.isArray(detail?.removed) ? detail.removed : null;
    const changed = Array.isArray(detail?.changed) ? detail.changed : null;
    const changes = added || removed || changed
      ? {
          added: (added || []).slice(0, 200),
          removed: (removed || []).slice(0, 200),
          ...(changed?.length ? { changed: changed.slice(0, 200) } : {}),
          ...(detail?.truncated || added?.length > 200 || removed?.length > 200 || changed?.length > 200
            ? { truncated: true }
            : {}),
        }
      : null;
    const event = {
      type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
      tutorialId: scope.tutorialId ?? lab?.tutorialId ?? null,
      stepId: scope.stepId ?? lab?.stepId ?? null,
      generation: scope.generation ?? lab?.generation ?? null,
      data: {
        reason: resolvedReason,
        ...(changes ? { changes } : {}),
      },
    };
    if (!this.eventBus) return event;
    return this.eventBus.publish(event);
  }

  #labScope() {
    const lab = this.labWorkspace;
    if (!lab) return {};
    return {
      tutorialId: lab.tutorialId,
      stepId: lab.stepId,
      generation: lab.generation,
    };
  }

  /** Drop the lab workspace binding without flushing. Used before an environment switch. */
  forgetLabWorkspace() {
    this.attachedHostPath = null;
    this.labWorkspace = null;
    this.#flushPromise = null;
  }

  isActiveFor({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const lab = this.labWorkspace;
    if (!lab) return false;
    if (tutorialId && lab.tutorialId !== tutorialId) return false;
    if (stepId && lab.stepId !== stepId) return false;
    if (generation !== undefined && generation !== null && lab.generation !== generation) return false;
    const session = this.#tryGetSession();
    if (lab.session && session && lab.session !== session) return false;
    return true;
  }

  #matchesScope(lab, { tutorialId = null, stepId = null, generation = undefined } = {}) {
    if (!lab) return false;
    if (tutorialId && lab.tutorialId !== tutorialId) return false;
    if (stepId && lab.stepId !== stepId) return false;
    if (generation !== undefined && generation !== null && lab.generation !== generation) return false;
    const session = this.#tryGetSession();
    if (!session) return false;
    if (lab.session && lab.session !== session) return false;
    return true;
  }

  /**
   * Whether the lab workspace needs preparation before running something on
   * the lab: different step/session/generation, unflushed lab changes, or a
   * host archive whose content differs from what is currently in the lab.
   */
  needsActivation({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const lab = this.labWorkspace;
    if (!lab) return true;
    if (tutorialId && lab.tutorialId !== tutorialId) return true;
    if (stepId && lab.stepId !== stepId) return true;
    if (generation !== undefined && generation !== null && lab.generation !== generation) return true;
    const session = this.#tryGetSession();
    if (!session || (lab.session && lab.session !== session)) return true;
    if (usesHostFilesystem(this.describe())) return false;
    return Boolean(lab.labDirty || lab.hostHash !== lab.labHash);
  }

  /**
   * Confirm, without touching the lab workspace, that it is still ready for
   * this step. The session is resolved first so a dropped connection is
   * re-established; a new session lifecycle always needs full activation.
   */
  async reuseReadyWorkspace({ tutorialId, stepId, generation, hostPath }) {
    const session = await this.resolveSession();
    const lab = this.labWorkspace;
    if (!lab || lab.session !== session) return false;
    if (lab.hostWritePending) return false;
    if (lab.hostPath !== path.resolve(hostPath) || lab.generation !== generation) return false;
    if (lab.sessionEpoch !== (Number(session.lifecycleEpoch) || 0)) return false;
    return !this.needsActivation({ tutorialId, stepId, generation });
  }

  /**
   * Call before writing host files. Until markHostFilesChanged() records the
   * result, the workspace cannot be reused, so a write that fails midway is
   * still picked up by the next activation.
   */
  beginHostWrite({ tutorialId, stepId }) {
    const lab = this.labWorkspace;
    if (lab && lab.tutorialId === tutorialId && lab.stepId === stepId) lab.hostWritePending = true;
  }

  /**
   * True when the host archive has content the lab workspace has not received
   * yet. Workspace views should then read the host archive snapshot.
   */
  needsHostPush({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const lab = this.labWorkspace;
    if (!this.#matchesScope(lab, { tutorialId, stepId, generation })) return false;
    if (usesHostFilesystem(this.describe())) return false;
    return lab.hostHash !== lab.labHash;
  }

  /**
   * True when the lab workspace may hold changes that are not yet copied back
   * into the host archive. Workspace views should prefer the lab filesystem.
   */
  isLabDirty({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const lab = this.labWorkspace;
    if (!this.#matchesScope(lab, { tutorialId, stepId, generation })) return false;
    if (usesHostFilesystem(this.describe())) return false;
    return Boolean(lab.labDirty);
  }

  describe() {
    const base = resolveWorkspaceStrategy({
      provider: this.runtimeManager?.getActiveProvider?.() || null,
      session: this.#tryGetSession(),
      workspaceDir: this.workspaceDir,
    });
    if (this.attachedHostPath && usesHostFilesystem(base)) {
      return {
        ...base,
        hostPath: this.attachedHostPath,
      };
    }
    return base;
  }

  workspaceRoot() {
    return this.describe().location || this.workspaceDir || DEFAULT_WORKSPACE_LOCATION;
  }

  validatePath(input) {
    const root = this.workspaceRoot();
    const raw = input || root;
    const joined = String(raw).startsWith('/') ? raw : path.posix.join(root, raw);
    const resolved = path.posix.resolve(joined);
    if (resolved !== root && !resolved.startsWith(`${root}/`)) {
      throw new AppError('access_denied', 'Access denied', { statusCode: 403 });
    }
    return resolved;
  }

  /** Resolve a workspace path against the active root. */
  resolveTarget(dir) {
    const root = this.workspaceRoot();
    const target = this.validatePath(dir || root);
    const relative = target === root ? '' : target.slice(root.length + 1);
    return { root, target, relative };
  }

  /**
   * Make this step's host save directory the lab workspace, lazily.
   * Host-local: point the workspace symlink at that directory.
   * Copy (SSH): write the step's host save files into the session workspace.
   */
  async activateStepWorkspace({
    tutorialId = null,
    stepId = null,
    generation = null,
    hostPath,
    files = [],
  } = {}) {
    if (!hostPath) {
      throw new AppError('runtime_config_error', 'activateStepWorkspace requires hostPath', { statusCode: 500 });
    }
    const nextHost = path.resolve(hostPath);
    const session = await this.resolveSession();
    await session.prepareWorkspaceDir();
    const strategy = this.describe();
    const lab = this.labWorkspace;
    const sameStep = Boolean(
      lab
      && lab.tutorialId === tutorialId
      && lab.stepId === stepId
      && lab.hostPath === nextHost
      && lab.session === session
    );

    if (usesHostFilesystem(strategy)) {
      if (!sameStep) {
        await session.pointWorkspace(nextHost);
        this.attachedHostPath = nextHost;
        this.labWorkspace = {
          tutorialId,
          stepId,
          generation,
          hostPath: nextHost,
          session,
          sessionEpoch: Number(session.lifecycleEpoch) || 0,
          labDirty: false,
          labDirtyEpoch: 0,
          labHash: null,
          hostHash: null,
        };
        this.watcher.restart();
        this.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.STEP_ACTIVATED, { tutorialId, stepId, generation });
        return { activated: true, written: false, strategyKind: strategy.kind };
      }
      lab.generation = generation;
      lab.sessionEpoch = Number(session.lifecycleEpoch) || 0;
      lab.hostWritePending = false;
      this.attachedHostPath = nextHost;
      return { activated: false, written: false, strategyKind: strategy.kind };
    }

    const filesHash = hashWorkspaceFiles(files);
    if (!sameStep) {
      await this.syncActiveWorkspaceToHost();
      await this.#writeStepFiles(files, {
        clear: true,
        tutorialId,
        stepId,
        generation,
        reason: WORKSPACE_CHANGE_REASON.STEP_ACTIVATED,
        session,
      });
      this.attachedHostPath = nextHost;
      this.labWorkspace = {
        tutorialId,
        stepId,
        generation,
        hostPath: nextHost,
        session,
        sessionEpoch: Number(session.lifecycleEpoch) || 0,
        labDirty: false,
        labDirtyEpoch: 0,
        labHash: filesHash,
        hostHash: filesHash,
      };
      this.watcher.restart();
      return { activated: true, written: true, strategyKind: strategy.kind };
    }
    if (lab.labDirty) {
      lab.generation = generation;
      return { activated: false, written: false, strategyKind: strategy.kind };
    }
    let written = false;
    if (lab.labHash !== filesHash) {
      await this.#writeStepFiles(files, {
        clear: true,
        tutorialId,
        stepId,
        generation,
        reason: WORKSPACE_CHANGE_REASON.STEP_ACTIVATED,
        session,
      });
      written = true;
    }
    lab.labHash = filesHash;
    lab.hostHash = filesHash;
    lab.generation = generation;
    lab.sessionEpoch = Number(session.lifecycleEpoch) || 0;
    lab.hostWritePending = false;
    this.attachedHostPath = nextHost;
    return { activated: false, written, strategyKind: strategy.kind };
  }

  /**
   * Record that the host save archive for a step changed. This never forces a
   * lab write: activation compares the latest host content hash with labHash.
   * Passing filesHash lets a no-op save skip publishing a workspace change.
   */
  markHostFilesChanged({
    tutorialId = null,
    stepId = null,
    generation = undefined,
    filesHash = undefined,
    files = null,
    changed = true,
  } = {}) {
    const lab = this.labWorkspace;
    if (lab && lab.tutorialId === tutorialId && lab.stepId === stepId) lab.hostWritePending = false;
    if (usesHostFilesystem(this.describe())) {
      if (Array.isArray(files)) this.watcher.adoptSnapshot(files);
      if (!changed) return true;
      if (!tutorialId || !stepId) return false;
      const resolvedGeneration = generation ?? (
        lab && lab.tutorialId === tutorialId && lab.stepId === stepId ? lab.generation : undefined
      );
      this.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.HOST_FILES_CHANGED, {
        tutorialId,
        stepId,
        generation: resolvedGeneration,
      });
      return true;
    }
    if (!lab) {
      if (!changed || !tutorialId || !stepId) return false;
      this.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.HOST_FILES_CHANGED, { tutorialId, stepId, generation });
      return true;
    }
    if (tutorialId && lab.tutorialId !== tutorialId) return false;
    if (stepId && lab.stepId !== stepId) return false;
    let shouldPublish = changed;
    const session = this.#tryGetSession();
    if (!session || (lab.session && lab.session !== session)) return false;
    const previousHostHash = lab.hostHash;
    if (filesHash !== undefined) {
      lab.hostHash = filesHash;
      if (previousHostHash === filesHash) shouldPublish = false;
    } else {
      lab.hostHash = null;
    }
    if (!shouldPublish) return true;
    this.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.HOST_FILES_CHANGED, {
      tutorialId: lab.tutorialId,
      stepId: lab.stepId,
      generation: lab.generation,
    });
    return true;
  }

  markLabDirty({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const lab = this.labWorkspace;
    if (!lab) return false;
    if (usesHostFilesystem(this.describe())) return false;
    if (tutorialId && lab.tutorialId !== tutorialId) return false;
    if (stepId && lab.stepId !== stepId) return false;
    if (generation !== undefined && generation !== null && lab.generation !== generation) return false;
    const session = this.#tryGetSession();
    if (!session || (lab.session && lab.session !== session)) return false;
    lab.labDirty = true;
    lab.labDirtyEpoch = (lab.labDirtyEpoch || 0) + 1;
    return true;
  }

  /**
   * Read external changes back from the active copy-strategy workspace into
   * its host save directory. No-op for host-local workspaces or clean state.
   */
  async syncActiveWorkspaceToHost({ tutorialId = null, stepId = null } = {}) {
    const lab = this.labWorkspace;
    if (!lab) return { skipped: true, reason: 'no-lab' };
    if (tutorialId && lab.tutorialId !== tutorialId) return { skipped: true, reason: 'step-mismatch' };
    if (stepId && lab.stepId !== stepId) return { skipped: true, reason: 'step-mismatch' };
    if (usesHostFilesystem(this.describe())) return { skipped: true, reason: 'host-local' };
    if (!lab.labDirty) return { skipped: true, reason: 'clean' };
    const session = this.#tryGetSession();
    if (!session || (lab.session && lab.session !== session)) {
      return { skipped: true, reason: 'session-replaced' };
    }
    if (this.#flushPromise) return this.#flushPromise;
    const startLabDirtyEpoch = lab.labDirtyEpoch || 0;
    const promise = (async () => {
      try {
        const files = await session.readFiles();
        if (this.labWorkspace !== lab) return { skipped: true, reason: 'lab-changed' };
        await writeHostFiles(lab.hostPath, files);
        this.watcher.adoptSnapshot(files);
        const filesHash = hashWorkspaceFiles(files);
        if ((lab.labDirtyEpoch || 0) === startLabDirtyEpoch) lab.labDirty = false;
        lab.labHash = filesHash;
        lab.hostHash = filesHash;
        return { skipped: false, files };
      } finally {
        if (this.#flushPromise === promise) this.#flushPromise = null;
      }
    })();
    this.#flushPromise = promise;
    return promise;
  }

  /**
   * Copy the lab workspace back onto a host save directory.
   * No-op on host-local (the lab workspace is already that directory) or clean copy state.
   */
  async flushLabToHost(opts = {}) {
    return this.syncActiveWorkspaceToHost(opts);
  }

  /**
   * Wait for an in-flight lab-to-host flush for this scope to finish, if one
   * exists. Workspace views use this to reuse the readFiles snapshot instead
   * of issuing a second remote tree/read request.
   */
  async waitForLabFlush({ tutorialId = null, stepId = null, generation = undefined } = {}) {
    const pending = this.#flushPromise;
    if (!pending) return;
    if (!this.#matchesScope(this.labWorkspace, { tutorialId, stepId, generation })) return;
    await pending;
  }

  async #writeStepFiles(files, opts = {}) {
    const { session: providedSession = null, ...writeOpts } = opts;
    const strategy = this.describe();
    const scope = {
      tutorialId: writeOpts.tutorialId ?? null,
      stepId: writeOpts.stepId ?? null,
      generation: writeOpts.generation ?? undefined,
    };
    if (usesHostFilesystem(strategy)) {
      if (writeOpts.clear !== false) {
        await clearHostDirContents(strategy.hostPath);
      }
      await writeHostWorkspaceFiles(strategy, files, { clear: false });
      this.watcher.adoptSnapshot(files);
      this.publishWorkspaceChanged(writeOpts.reason || WORKSPACE_CHANGE_REASON.FILES_WRITTEN, scope);
      return;
    }
    const session = providedSession || await this.resolveSession();
    const normalized = (files || []).map(file => normalizeWorkspaceEntry(file));
    await session.writeFiles(normalized, writeOpts);
    this.watcher.adoptSnapshot(normalized);
    this.publishWorkspaceChanged(writeOpts.reason || WORKSPACE_CHANGE_REASON.FILES_WRITTEN, scope);
  }

  async exportArchive() {
    const session = await this.resolveSession();
    return session.exportWorkspaceArchive();
  }

  async resolveSession() {
    if (this.runtimeManager) {
      const ensured = await this.runtimeManager.ensureActiveSession();
      return ensured.session;
    }
    if (!this.runtimeSession) {
      throw new AppError('runtime_session_not_ready', 'runtime session is not ready', {
        statusCode: 503,
      });
    }
    await this.runtimeSession.prepareSession();
    return this.runtimeSession;
  }

  getSession() {
    if (this.runtimeManager) return this.runtimeManager.getSession();
    if (!this.runtimeSession) {
      throw new AppError('runtime_session_not_ready', 'runtime session is not ready', {
        statusCode: 503,
      });
    }
    return this.runtimeSession;
  }

  #tryGetSession() {
    try {
      return this.getSession();
    } catch {
      return null;
    }
  }
}
