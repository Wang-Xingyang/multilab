import { localLabSupported as defaultLocalLabSupported } from '../platform.js';
import { AppError } from '../http/AppError.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

export function connectionFromBody(body = {}) {
  const out = {};
  for (const key of ['host', 'port', 'username']) {
    if (Object.prototype.hasOwnProperty.call(body, key)) out[key] = body[key];
  }
  if (Object.prototype.hasOwnProperty.call(body, 'password')) out.password = body.password;
  return out;
}

export class RuntimeCoordinator {
  constructor({
    packageService,
    saveService,
    workspaceService,
    runtimeManager,
    sshRuntimeProvider,
    environmentStore = null,
    localLabSupported = defaultLocalLabSupported,
    livePreview = null,
    notebookKernel = null,
    eventBus = null,
  }) {
    if (!saveService) throw new Error('RuntimeCoordinator requires saveService');
    this.packageService = packageService;
    this.saveService = saveService;
    this.workspaceService = workspaceService;
    this.runtimeManager = runtimeManager;
    this.sshRuntimeProvider = sshRuntimeProvider;
    this.environmentStore = environmentStore;
    this.localLabSupported = localLabSupported;
    this.livePreview = livePreview;
    this.notebookKernel = notebookKernel;
    this.eventBus = eventBus;
  }

  #exclusive(fn) {
    return this.saveService.runExclusive(fn);
  }

  #publishSessionChanged(reason, { tutorial = null, stepId = null } = {}) {
    const active = this.saveService.activeStep || null;
    this.eventBus?.publish({
      type: TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED,
      tutorialId: tutorial || active?.tutorialKey || null,
      stepId: stepId || active?.stepId || null,
      data: {
        reason,
        provider: this.runtimeManager.getActiveProviderKind?.() || null,
        sessionReady: Boolean(this.runtimeManager.hasSession?.()),
      },
    });
  }

  async #prepareEnvironmentSwitch(reason = 'environment-switch') {
    await this.notebookKernel?.shutdown?.({ reason });
    await this.livePreview?.stopAll();
    await this.workspaceService.flushLabToHost();
    this.workspaceService.forgetLabWorkspace();
  }

  async #loadStepState(tutorial, stepId = null) {
    if (!tutorial) return null;
    const cfg = await this.packageService.loadTutorial(tutorial);
    const progress = await this.saveService.getProgress(cfg);
    const targetStep = stepId || progress.current_step;
    return targetStep ? this.saveService.loadStepState(tutorial, targetStep) : null;
  }

  async switchEnvironmentPreservingSaves(tutorial, providerKind, stepId = null) {
    return this.#exclusive(async () => {
      await this.#prepareEnvironmentSwitch('environment-switch');
      const selected = await this.runtimeManager.ensureForProvider(providerKind);
      const step = await this.#loadStepState(tutorial, stepId);
      this.#publishSessionChanged('environment-switch', {
        tutorial,
        stepId: stepId || step?.step || null,
      });
      return { selected, step };
    });
  }

  async dropActiveSession() {
    return this.#exclusive(async () => {
      await this.notebookKernel?.shutdown?.({ reason: 'session-drop' });
      await this.livePreview?.stopAll();
      await this.workspaceService.flushLabToHost();
      this.workspaceService.forgetLabWorkspace();
      await this.runtimeManager.clearSession?.();
      this.#publishSessionChanged('session-drop');
    });
  }

  async switchLocalProvider(nextProvider, { tutorial = null, stepId = null } = {}) {
    const hadLocalSession = this.runtimeManager.getActiveProviderKind?.() === 'local'
      && this.runtimeManager.hasSession?.();
    if (!hadLocalSession) {
      this.runtimeManager.registerProvider(nextProvider);
      return { switched: false, replaced: false, step: null };
    }
    return this.#exclusive(async () => {
      await this.#prepareEnvironmentSwitch('local-provider-switch');
      await this.runtimeManager.clearSession();
      this.runtimeManager.registerProvider(nextProvider);
      const ensured = await this.runtimeManager.ensureForProvider('local');
      await this.#dropInactiveSshSession();
      const step = await this.#loadStepState(tutorial, stepId);
      this.#publishSessionChanged('local-provider-switch', {
        tutorial,
        stepId: stepId || step?.step || null,
      });
      return { switched: true, replaced: Boolean(ensured?.replaced), step };
    });
  }

  async #clearSshCredentials() {
    if (!this.sshRuntimeProvider) return;
    await this.sshRuntimeProvider.disconnect().catch(() => {});
  }

  async #dropInactiveSshSession() {
    if (this.runtimeManager.getActiveProviderKind?.() === 'ssh') return;
    await this.#clearSshCredentials();
  }

  async selectLocal(tutorial = null, stepId = null) {
    if (!this.localLabSupported()) {
      throw new AppError('local_unsupported', 'Local lab is not supported on this player', {
        statusCode: 409,
      });
    }
    return this.#exclusive(async () => {
      try {
        const switched = tutorial
          ? await this.switchEnvironmentPreservingSaves(tutorial, 'local', stepId)
          : { selected: await this.runtimeManager.ensureForProvider('local'), step: null };
        await this.#dropInactiveSshSession();
        this.runtimeManager.setSelectedProviderKind?.('local');
        await this.environmentStore?.write('local');
        if (!tutorial) this.#publishSessionChanged('environment-switch', { stepId });
        return { selected: switched.selected, step: switched.step };
      } catch (error) {
        if (this.runtimeManager.getActiveProviderKind?.() === 'local') {
          await this.#dropInactiveSshSession();
          this.runtimeManager.setSelectedProviderKind?.('local');
          await this.environmentStore?.write('local').catch(() => {});
        }
        throw error;
      }
    });
  }

  async connectSsh(body = {}, tutorial = null) {
    return this.#exclusive(async () => {
      const input = connectionFromBody(body);
      if (!String(input.password ?? '').trim()) {
        const error = new AppError('ssh_auth_missing', 'SSH password is required', { statusCode: 400 });
        await this.sshRuntimeProvider.recordConnectionFailure?.(error, input);
        throw error;
      }
      const attempt = await this.sshRuntimeProvider.prepareConnection(input, {
        acceptHostKeyFingerprint: body.acceptHostKeyFingerprint ?? null,
      });
      try {
        await this.#prepareEnvironmentSwitch('environment-switch');
      } catch (error) {
        await attempt.discard?.().catch(() => {});
        await this.sshRuntimeProvider.recordConnectionFailure?.(error, attempt.connection);
        throw error;
      }
      let commitResult;
      try {
        commitResult = await attempt.commit();
      } catch (error) {
        await attempt.discard?.().catch(() => {});
        await this.sshRuntimeProvider.recordConnectionFailure?.(error, attempt.connection);
        throw error;
      }
      const previousWasActiveSsh = this.runtimeManager.getActiveProviderKind?.() === 'ssh'
        && Boolean(this.runtimeManager.hasSession?.());
      let ensured;
      try {
        ensured = await this.runtimeManager.ensureForProvider('ssh', {}, { fresh: true });
      } catch (error) {
        await attempt.rollback?.().catch(() => {});
        await this.sshRuntimeProvider.recordConnectionFailure?.(error, attempt.connection);
        throw error;
      }
      const previousSession = commitResult?.previousSession || null;
      if (previousSession && previousSession !== this.sshRuntimeProvider.session && !previousWasActiveSsh) {
        await previousSession.dispose?.().catch(() => {});
      }
      this.runtimeManager.setSelectedProviderKind?.('ssh');
      await this.environmentStore?.write('ssh');
      const step = await this.#loadStepState(tutorial, body.step || null);
      this.#publishSessionChanged('environment-switch', {
        tutorial,
        stepId: body.step || step?.step || null,
      });
      return {
        connection: this.sshRuntimeProvider.describeConnection(),
        selected: ensured,
        step,
      };
    });
  }

  /**
   * Update saved SSH connection settings. Changing the target while an SSH
   * session is active is an environment teardown: flush the dirty copy
   * workspace, stop background work and clear the active session before the
   * new target is persisted, so the session manager never keeps a disposed
   * session as active.
   */
  async updateSshConnection(body = {}) {
    return this.#exclusive(async () => {
      const input = connectionFromBody(body);
      const targetChanges = Boolean(this.sshRuntimeProvider.connectionTargetChanges?.(input));
      const activeSsh = this.runtimeManager.getActiveProviderKind?.() === 'ssh'
        && Boolean(this.runtimeManager.hasSession?.());
      if (activeSsh && targetChanges) {
        await this.#prepareEnvironmentSwitch('session-drop');
        await this.runtimeManager.clearSession?.();
        this.runtimeManager.setSelectedProviderKind?.(null);
        await this.environmentStore?.write(null);
        this.#publishSessionChanged('session-drop');
      }
      const connection = await this.sshRuntimeProvider.applyConnection(input);
      return { connection };
    });
  }

  /**
   * Disconnect the active environment and clear the saved selection. The player
   * returns to the offline state and the learner chooses an environment again.
   */
  async disconnectSsh(tutorial = null, stepId = null) {
    return this.#exclusive(async () => {
      if (this.runtimeManager.hasSession?.()) {
        await this.dropActiveSession();
      } else {
        await this.runtimeManager.clearSession?.();
        this.#publishSessionChanged('disconnect', { tutorial, stepId });
      }
      this.runtimeManager.setSelectedProviderKind?.(null);
      await this.environmentStore?.write(null);
      const step = await this.#loadStepState(tutorial, stepId);
      return {
        connection: await this.sshRuntimeProvider.disconnect(),
        provider: null,
        selected: null,
        step,
      };
    });
  }
}
