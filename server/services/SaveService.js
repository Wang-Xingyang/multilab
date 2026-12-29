import { StepSaveRepository } from './StepSaveRepository.js';
import { StepSessionService } from './StepSessionService.js';
import { StepArchiveService } from './StepArchiveService.js';
import { StepLifecycleService } from './StepLifecycleService.js';
import { StepProgressService } from './StepProgressService.js';
import { StepSnapshotView } from './StepSnapshotView.js';
import { StepLoadPlanner } from './StepLoadPlanner.js';
import { StepStatePresenter } from './StepStatePresenter.js';
import { SaveBundleService } from './SaveBundleService.js';
import { ActiveStepInvalidator } from './ActiveStepInvalidator.js';
import { ExclusiveRunner } from './ExclusiveRunner.js';
import { AppError } from '../http/AppError.js';
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON } from '../../shared/event-contract.js';

export class SaveService {
  constructor({
    runtimeStateDir,
    workspaceService,
    packageService,
    runtimeAccess,
    livePreview = null,
    eventBus = null,
    exclusiveRunner = new ExclusiveRunner(),
    shutdownNotebookKernel = async () => {},
  }) {
    if (!runtimeAccess) throw new Error('SaveService requires runtimeAccess');
    this.runtimeStateDir = runtimeStateDir;
    this.runtimeAccess = runtimeAccess;
    this.packageService = packageService;
    this.workspaceService = workspaceService;
    this.shutdownNotebookKernel = shutdownNotebookKernel;
    this.repository = new StepSaveRepository({ runtimeStateDir });
    this.session = new StepSessionService({
      isRuntimeAvailable: () => this.runtimeAccess.isAvailable(),
      exclusiveRunner,
    });
    this.activeStepInvalidator = new ActiveStepInvalidator({
      session: this.session,
      workspaceService,
      livePreview,
      shutdownNotebookKernel: reason => this.#shutdownNotebookKernel(reason),
    });
    this.archives = new StepArchiveService({ repository: this.repository });
    this.loadPlanner = new StepLoadPlanner({
      repository: this.repository,
      archives: this.archives,
    });
    this.statePresenter = new StepStatePresenter({
      session: this.session,
      repository: this.repository,
      archives: this.archives,
      runtimeAccess,
      workspaceService,
    });
    this.progress = new StepProgressService({
      packageService,
      session: this.session,
      repository: this.repository,
      archives: this.archives,
      workspaceService,
      activeStepInvalidator: this.activeStepInvalidator,
      eventBus,
    });
    this.lifecycle = new StepLifecycleService({
      packageService,
      session: this.session,
      repository: this.repository,
      archives: this.archives,
      workspaceService,
      progress: this.progress,
      loadPlanner: this.loadPlanner,
      statePresenter: this.statePresenter,
      activeStepInvalidator: this.activeStepInvalidator,
      eventBus,
    });
    this.views = new StepSnapshotView({
      session: this.session,
      workspaceService,
      repository: this.repository,
      archives: this.archives,
    });
    this.bundles = new SaveBundleService({
      packageService,
      workspaceService,
      repository: this.repository,
      session: this.session,
      activeStepInvalidator: this.activeStepInvalidator,
      decorateProgress: (cfg, metadata) => this.archives.decorateProgress(cfg, metadata),
    });
    this.stopExternalProgressWatch = eventBus
      ? eventBus.subscribe(event => this.#handleExternalWorkspaceChange(event))
      : null;
  }

  #handleExternalWorkspaceChange(event) {
    if (!event || event.type !== TUTORIAL_EVENT.WORKSPACE_CHANGED) return;
    if (event.data?.reason !== WORKSPACE_CHANGE_REASON.EXTERNAL) return;
    const active = this.session.activeStep;
    if (!active) return;
    if (event.tutorialId && event.tutorialId !== active.tutorialKey) return;
    if (event.stepId && event.stepId !== active.stepId) return;
    if (event.generation != null && event.generation !== active.generation) return;
    // Avoid flushing a half-written workspace while a shell command, declared
    // command, or notebook job is still mutating files; the command completion
    // path publishes progress once idle again.
    if (this.session.isBusy()) return;
    this.syncActiveProgress({
      tutorial: active.tutorialKey,
      step: active.stepId,
      generation: active.generation,
    }).catch(() => {});
  }

  async #shutdownNotebookKernel(reason) {
    try {
      await this.shutdownNotebookKernel(reason);
    } catch {
      // Kernel cleanup must never block step transitions or saves.
    }
  }

  get activeStep() {
    return this.session.activeStep;
  }

  get activeCommand() {
    return this.session.activeCommand;
  }

  get activeShellCommand() {
    return this.session.activeShellCommand;
  }

  get activeNotebook() {
    return this.session.activeNotebook;
  }

  assertNoCommandInProgress() {
    return this.session.assertNoCommandInProgress();
  }

  isBusy() {
    return this.session.isBusy();
  }

  runExclusive(fn) {
    return this.session.runExclusive(fn);
  }

  assertActiveStep(tutorial, step, generation) {
    return this.session.assertActiveStep(tutorial, step, generation);
  }

  assertStepCommand(tutorial, step, opts) {
    return this.session.assertStepCommand(tutorial, step, opts);
  }

  assertShellInput(tutorial, step, opts) {
    return this.session.assertShellInput(tutorial, step, opts);
  }

  beginCommand(spec) {
    return this.session.beginCommand(spec);
  }

  finishCommand(token) {
    return this.session.finishCommand(token);
  }

  beginShellCommand(spec) {
    return this.session.beginShellCommand(spec);
  }

  finishShellCommand(token) {
    return this.session.finishShellCommand(token);
  }

  beginNotebook(spec) {
    return this.session.beginNotebook(spec);
  }

  finishNotebook(token) {
    return this.session.finishNotebook(token);
  }

  loadStepState(tutorialId, stepId) {
    return this.runExclusive(() => this.lifecycle.loadStepState(tutorialId, stepId));
  }

  activateActiveStepWorkspace({ tutorial = null, step = null, generation, reuseReady = false } = {}) {
    return this.runExclusive(() => this.lifecycle.activateActiveStepWorkspace({
      tutorial,
      step,
      generation,
      reuseReady,
    }));
  }

  needsWorkspaceActivation({ tutorial = null, step = null, generation } = {}) {
    return this.workspaceService.needsActivation({
      tutorialId: tutorial,
      stepId: step,
      generation,
    });
  }

  listActiveStepFiles(opts) {
    return this.runExclusive(() => this.views.listActiveStepFiles(opts));
  }

  listActiveStepTree(opts) {
    return this.runExclusive(() => this.views.listActiveStepTree(opts));
  }

  readActiveStepFile(filePath) {
    return this.runExclusive(() => this.views.readActiveStepFile(filePath));
  }

  notifyWorkspaceChanged({
    tutorial = null,
    step = null,
    generation = undefined,
    reason = WORKSPACE_CHANGE_REASON.HOST_FILES_CHANGED,
  } = {}) {
    const tutorialId = tutorial || this.session.activeStep?.tutorialKey;
    const stepId = step || this.session.activeStep?.stepId;
    if (!tutorialId || !stepId) return null;
    return this.workspaceService.publishWorkspaceChanged(reason, {
      tutorialId,
      stepId,
      generation,
    });
  }

  markLabDirty({ tutorial = null, step = null, generation = undefined } = {}) {
    const tutorialId = tutorial || this.session.activeStep?.tutorialKey;
    const stepId = step || this.session.activeStep?.stepId;
    if (!tutorialId || !stepId) return false;
    return this.runExclusive(() => this.workspaceService.markLabDirty({
      tutorialId,
      stepId,
      generation,
    }));
  }

  checkStepFiles(tutorialId, stepId, names = [], opts = {}) {
    return this.runExclusive(() => this.views.checkStepFiles(tutorialId, stepId, names, opts));
  }

  saveStepState(tutorialId, stepId, files, opts) {
    return this.runExclusive(() => this.lifecycle.saveStepState(tutorialId, stepId, files, opts));
  }

  resetStepState(tutorialId, stepId, opts) {
    return this.runExclusive(() => this.lifecycle.resetStepState(tutorialId, stepId, opts));
  }

  applySolution(tutorialId, stepId, opts) {
    return this.runExclusive(() => this.lifecycle.applySolution(tutorialId, stepId, opts));
  }

  runtimeAvailable() {
    return this.runtimeAccess.isAvailable();
  }

  recordStepVisit(cfg, stepId) {
    return this.progress.recordStepVisit(cfg, stepId);
  }

  getProgress(cfg) {
    return this.runExclusive(() => this.progress.getProgress(cfg));
  }

  syncActiveProgress({ tutorial = null, step = null, generation = undefined, publish = true } = {}) {
    const tutorialId = tutorial || this.session.activeStep?.tutorialKey;
    const stepId = step || this.session.activeStep?.stepId;
    if (!tutorialId || !stepId) {
      return Promise.reject(new AppError('step_inactive', 'this step is not the active workspace', {
        statusCode: 409,
      }));
    }
    return this.runExclusive(() => this.progress.syncActiveProgress({
      tutorialId,
      stepId,
      generation,
      publish,
    }));
  }

  /**
   * Single completion path for declared commands and free-shell cycles:
   * mark dirty, flush progress (or run an explicit work step), then release
   * the matching execution token even when the flush fails. Callers surface
   * the returned error instead of publishing completion as if it succeeded.
   */
  async completeCommand({
    tutorial = null,
    step = null,
    generation = undefined,
    commandToken = null,
    shellToken = null,
    work = null,
  } = {}) {
    let error = null;
    let value;
    try {
      await this.runExclusive(async () => {
        await this.markLabDirty({ tutorial, step, generation });
        value = typeof work === 'function'
          ? await work()
          : await this.syncActiveProgress({ tutorial, step, generation });
      });
    } catch (caught) {
      error = caught;
    } finally {
      if (commandToken) this.finishCommand(commandToken);
      if (shellToken) this.finishShellCommand(shellToken);
    }
    return { ok: !error, error, value };
  }

  recordTestResult(tutorialId, stepId, passed) {
    return this.runExclusive(() => this.progress.recordTestResult(tutorialId, stepId, passed));
  }

  clearTutorialProgress(tutorialId) {
    return this.runExclusive(() => this.progress.clearTutorialProgress(tutorialId));
  }

  collectSaveBundle(tutorialKey) {
    return this.runExclusive(() => this.bundles.collectSaveBundle(tutorialKey));
  }

  applySaveBundle(input) {
    return this.runExclusive(() => this.bundles.applySaveBundle(input));
  }
}
