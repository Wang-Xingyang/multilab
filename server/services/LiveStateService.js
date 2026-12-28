import { AppError } from '../http/AppError.js';
import { validateSafePath } from './PathPolicy.js';
import { withRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { usesHostFilesystem } from '../workspace/WorkspaceStrategy.js';
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON } from '../../shared/event-contract.js';
import { buildLiveStateErrorData, LiveStateProbe } from './LiveStateProbe.js';
import {
  LIVE_STATE_TRIGGER_REASONS,
  LiveStateScheduler,
  liveStateScopeKey,
} from './LiveStateScheduler.js';

/**
 * Produces tutorial-declared, read-only live state from scripts or built-in
 * workspace/environment summaries. Triggers are debounced/coalesced by the
 * scheduler, results are scoped to the active step generation, and identical
 * states are not republished.
 */
export class LiveStateService {
  constructor({
    packageService,
    runtimeManager,
    securityPolicyService = null,
    saveService,
    workspaceService = null,
    scriptDeployment = null,
    pythonEnvironment = null,
    diagnosticsService = null,
    eventBus = null,
  } = {}) {
    if (!saveService) throw new Error('LiveStateService requires saveService');
    this.saveService = saveService;
    this.workspaceService = workspaceService;
    this.eventBus = eventBus;
    this.lastKey = null;
    this.armedScopeKey = null;
    this.disposed = false;
    this.probe = new LiveStateProbe({
      packageService,
      runtimeManager,
      securityPolicyService,
      workspaceService,
      scriptDeployment,
      pythonEnvironment,
      diagnosticsService,
    });
    this.scheduler = new LiveStateScheduler({
      execute: task => this.#execute(task),
    });
    this.unsubscribe = eventBus
      ? eventBus.subscribe(event => this.#handleEvent(event))
      : null;
  }

  dispose() {
    this.disposed = true;
    this.scheduler.dispose();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  #executionBusy() {
    return this.saveService.isBusy();
  }

  #activeStepForEvent(event) {
    const active = this.saveService.activeStep || null;
    if (!active || !active.step) return null;
    if (event.tutorialId && event.tutorialId !== active.tutorialKey) return null;
    if (event.stepId && event.stepId !== active.stepId) return null;
    if (event.generation != null && event.generation !== active.generation) return null;
    return active;
  }

  #handleEvent(event) {
    if (this.disposed || !event || typeof event.type !== 'string') return;
    if (event.type === TUTORIAL_EVENT.PROGRESS_CLEARED) {
      this.scheduler.clearPending();
      this.lastKey = null;
      this.armedScopeKey = null;
      return;
    }
    if (event.type === TUTORIAL_EVENT.COMMAND_STARTED) {
      this.scheduler.clearPending();
      return;
    }
    if (event.type === TUTORIAL_EVENT.STEP_LOADED) {
      this.armedScopeKey = null;
    }
    if (
      event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
      && event.data?.reason === WORKSPACE_CHANGE_REASON.STEP_ACTIVATED
    ) {
      // Activation only mirrors host files into the lab; the host content
      // change already triggered a probe, and reacting to the activation that
      // the probe itself requested would run it twice.
      return;
    }
    const reason = LIVE_STATE_TRIGGER_REASONS[event.type];
    if (!reason) return;
    const active = this.#activeStepForEvent(event);
    if (!active) return;
    const liveState = active.step.live_state;
    if (!liveState) return;
    if (
      event.type === TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED
      || event.type === TUTORIAL_EVENT.STEP_LOADED
    ) {
      this.lastKey = null;
    }
    this.scheduler.schedule({
      tutorialId: active.tutorialKey,
      stepId: active.stepId,
      generation: active.generation,
      source: liveState.source || 'script',
    }, reason);
  }

  async refreshNow({ tutorial, step, generation } = {}) {
    validateSafePath(tutorial);
    validateSafePath(step);
    this.saveService.assertActiveStep(tutorial, step, generation);
    const active = this.saveService.activeStep || null;
    if (!active || !active.step || active.tutorialKey !== tutorial || active.stepId !== step) {
      throw new AppError('step_inactive', 'this step is not the active workspace', { statusCode: 409 });
    }
    if (!active.step.live_state) {
      return { supported: false, changed: false, event: null };
    }
    this.scheduler.clearPending();
    const scopeKey = liveStateScopeKey({ tutorialId: tutorial, stepId: step, generation: active.generation });
    this.armedScopeKey = scopeKey;
    const task = {
      scopeKey,
      tutorialId: tutorial,
      stepId: step,
      generation: active.generation,
      reason: 'refresh',
      source: active.step.live_state.source || 'script',
    };
    const event = await this.scheduler.enqueue(task);
    return { supported: true, changed: Boolean(event), event: event || null };
  }

  #scopeStillActive(task) {
    if (this.disposed) return null;
    const active = this.saveService.activeStep || null;
    if (!active || !active.step) return null;
    if (active.tutorialKey !== task.tutorialId || active.stepId !== task.stepId) return null;
    if (task.generation != null && active.generation !== task.generation) return null;
    if (!active.step.live_state) return null;
    return active;
  }

  #execute(task) {
    return withRuntimeTraceReason(
      `live-state:${task.reason || 'probe'}`,
      () => this.#executeTask(task)
    );
  }

  async #prepareWorkspaceForProbe(task, active, explicit) {
    const workspace = this.workspaceService;
    if (!workspace || !active?.editable) return;
    if (task.source === 'environment') return;
    const strategy = workspace.describe?.() || null;
    if (usesHostFilesystem(strategy)) return;
    const scope = {
      tutorialId: task.tutorialId,
      stepId: task.stepId,
      generation: active.generation,
    };
    const activeForScope = workspace.isActiveFor?.(scope) === true;
    if (!activeForScope && !explicit) return;
    if (activeForScope && workspace.isLabDirty?.(scope)) return;
    const hostPush = activeForScope && workspace.needsHostPush?.(scope) === true;
    if (activeForScope && !hostPush) return;
    try {
      await this.saveService.activateActiveStepWorkspace({
        tutorial: task.tutorialId,
        step: task.stepId,
        generation: active.generation,
      });
    } catch {
      // Activation is best-effort; the probe skips when no workspace is available.
    }
  }

  async #executeTask(task) {
    const initial = this.#scopeStillActive(task);
    if (!initial) return null;
    if (this.#executionBusy()) return null;
    const armed = task.reason === 'refresh' || this.armedScopeKey === task.scopeKey;
    await this.#prepareWorkspaceForProbe(task, initial, armed);
    if (!this.#scopeStillActive(task)) return null;
    if (this.#executionBusy()) return null;
    let data;
    try {
      data = await this.probe.run(
        task,
        {
          tutorialId: task.tutorialId,
          stepId: task.stepId,
          generation: initial.generation,
        },
        initial
      );
    } catch (error) {
      data = buildLiveStateErrorData(
        { source: task.source || 'script', format: 'json' },
        task.reason,
        error?.message,
        null,
        0
      );
    }
    if (!data) return null;
    const final = this.#scopeStillActive(task);
    if (!final) return null;
    if (this.#executionBusy()) return null;
    const dedupeKey = JSON.stringify([
      final.tutorialKey,
      final.stepId,
      data.source,
      data.ok,
      data.state,
      data.error,
      data.exitCode,
    ]);
    if (dedupeKey === this.lastKey) return null;
    this.lastKey = dedupeKey;
    if (!this.eventBus) return null;
    return this.eventBus.publish({
      type: TUTORIAL_EVENT.LIVE_STATE_CHANGED,
      tutorialId: final.tutorialKey,
      stepId: final.stepId,
      generation: final.generation,
      data,
    });
  }
}
