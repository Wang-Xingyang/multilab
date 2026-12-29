import { findStep, stepInheritMode } from './PackageManifest.js';
import { validateSafePath } from './PathPolicy.js';
import {
  STEP_EVENT,
  applyStepEvent,
} from '../../shared/step-state-machine.js';
import { AppError } from '../http/AppError.js';
import { normalizeStepUi } from './StepSaveRepository.js';
import {
  hashWorkspaceFiles,
  normalizeWorkspaceEntry,
  readHostFiles,
  writeHostFiles,
  dirExists,
  fileContentVersion,
  presentVersionedFiles,
} from './HostSaveFiles.js';
import { presentFileContent } from '../util/fileContent.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

/**
 * Owns step state transitions: load, save, reset, solution and workspace
 * activation. Load planning lives in StepLoadPlanner; response shaping lives
 * in StepStatePresenter; progress bookkeeping lives in StepProgressService;
 * host snapshot views live in StepSnapshotView.
 */
export class StepLifecycleService {
  constructor({
    packageService,
    session,
    repository,
    archives,
    workspaceService,
    progress,
    loadPlanner,
    statePresenter,
    activeStepInvalidator,
    eventBus = null,
  }) {
    this.packageService = packageService;
    this.session = session;
    this.repository = repository;
    this.archives = archives;
    this.workspaceService = workspaceService;
    this.progress = progress;
    this.loadPlanner = loadPlanner;
    this.statePresenter = statePresenter;
    this.activeStepInvalidator = activeStepInvalidator;
    this.eventBus = eventBus;
  }

  #writeStepEvent(cfg, metadata, type, stepId, extra = {}) {
    return this.repository.writeSaveMetadata(cfg, applyStepEvent(metadata, {
      type,
      stepId,
      ...extra,
    }));
  }

  async #prepareStepTransition(tutorialId, stepId, reason) {
    this.session.assertNoCommandInProgress();
    await this.activeStepInvalidator.stopRuntimes(reason);
    validateSafePath(tutorialId);
    validateSafePath(stepId);
  }

  async #prepareWriteContext(tutorialId, stepId, { generation }) {
    this.session.assertRuntimeAvailable();
    await this.repository.ensureSaveRootDirs();
    const cfg = await this.packageService.loadTutorial(tutorialId);
    await this.repository.preparePackageSave(cfg);
    const step = findStep(cfg, stepId);
    this.session.assertStepWritable(tutorialId, step.id, { generation });
    return { cfg, step };
  }

  async #prepareStepWrite(tutorialId, stepId, { reason, generation }) {
    await this.#prepareStepTransition(tutorialId, stepId, reason);
    return this.#prepareWriteContext(tutorialId, stepId, { generation });
  }

  async loadStepState(tutorialId, stepId) {
    await this.#prepareStepTransition(tutorialId, stepId, 'step-load');
    const cfg = await this.packageService.loadTutorial(tutorialId);
    await this.repository.ensureSaveRootDirs();
    await this.workspaceService.flushLabToHost();
    await this.repository.preparePackageSave(cfg);
    const step = findStep(cfg, stepId);
    const plan = await this.loadPlanner.plan(cfg, step);

    const generation = this.session.activateStep({
      tutorialKey: tutorialId,
      stepId: step.id,
      editable: plan.editable,
      commandsAllowed: plan.commandsAllowed,
      cfg,
      step,
      sourceStep: plan.sourceStep,
      inheritMode: plan.mode,
      hasOwnSave: plan.hasOwnSave,
      saveDir: plan.saveDir,
    });
    const progress = await this.progress.recordStepVisit(cfg, step.id, { publish: false });
    this.eventBus?.publish({
      type: TUTORIAL_EVENT.STEP_LOADED,
      tutorialId,
      stepId: step.id,
      generation,
      data: {
        editable: plan.editable,
        sourceStep: plan.sourceStep,
        inheritMode: plan.mode,
        hasOwnSave: plan.hasOwnSave,
      },
    });
    this.progress.publishProgressChanged({
      tutorialId,
      stepId: step.id,
      generation,
      progress,
    });
    return this.statePresenter.payload(cfg, step, {
      files: plan.files,
      sourceStep: plan.sourceStep,
      inheritMode: plan.mode,
      editable: plan.editable,
      commandsAllowed: plan.commandsAllowed,
      hasOwnSave: plan.hasOwnSave,
      generation,
      progress,
    });
  }

  async saveStepState(tutorialId, stepId, files, { ui, generation, overwrite = false } = {}) {
    this.session.assertNoCommandInProgress();
    validateSafePath(tutorialId);
    validateSafePath(stepId);
    const { cfg, step } = await this.#prepareWriteContext(tutorialId, stepId, { generation });
    const dest = this.repository.saveDir(cfg, step.id);
    await this.workspaceService.flushLabToHost({ tutorialId, stepId: step.id });
    const beforeFiles = await readHostFiles(dest);
    const beforeByName = new Map(
      beforeFiles.filter(file => file.type !== 'dir').map(file => [file.name, file])
    );
    const providedFiles = Array.isArray(files) ? files : null;
    const normalizedFiles = (providedFiles || []).map(f => normalizeWorkspaceEntry(f));
    if (providedFiles && !overwrite) {
      const conflicts = [];
      for (const raw of providedFiles) {
        if (!raw) continue;
        const entry = normalizeWorkspaceEntry(raw);
        if (entry.type === 'dir') continue;
        const current = beforeByName.get(entry.name);
        const actual = current === undefined
          ? null
          : fileContentVersion(current.content, current.encoding);
        const expected = raw.baseVersion ?? null;
        if (actual !== expected) {
          conflicts.push({
            name: entry.name,
            exists: current !== undefined,
            ...(current
              ? presentFileContent(current)
              : { content: null }),
            version: actual,
          });
        }
      }
      if (conflicts.length) {
        throw new AppError('file_conflict', 'files changed on disk', {
          statusCode: 409,
          conflicts,
        });
      }
    }
    if (providedFiles) {
      this.workspaceService.beginHostWrite({ tutorialId, stepId: step.id });
      await this.repository.mergeHostFiles(dest, normalizedFiles);
    }
    const nextUi = ui !== undefined
      ? normalizeStepUi(ui, step)
      : await this.repository.readStepUi(this.repository.stepUiPath(cfg, step.id), step);
    await this.repository.writeStepUi(this.repository.stepUiPath(cfg, step.id), nextUi);
    await this.archives.markArchiveBuilt(cfg, await this.repository.readSaveMetadata(cfg), step.id);
    const progress = await this.progress.recordStepVisit(cfg, step.id);
    const savedFiles = await readHostFiles(dest);
    this.workspaceService.markHostFilesChanged({
      tutorialId,
      stepId: step.id,
      generation: this.session.activeStep?.generation,
      filesHash: hashWorkspaceFiles(savedFiles),
      files: savedFiles,
      changed: hashWorkspaceFiles(beforeFiles) !== hashWorkspaceFiles(savedFiles),
    });
    return this.statePresenter.payload(cfg, step, {
      files: savedFiles,
      hasOwnSave: true,
      editable: true,
      commandsAllowed: this.session.activeStep?.commandsAllowed,
      progress,
      ui: nextUi,
    });
  }

  async resetStepState(tutorialId, stepId, { generation } = {}) {
    const { cfg, step } = await this.#prepareStepWrite(tutorialId, stepId, {
      reason: 'step-reset',
      generation,
    });
    await this.workspaceService.flushLabToHost({ tutorialId, stepId: step.id });
    this.workspaceService.beginHostWrite({ tutorialId, stepId: step.id });
    const built = await this.archives.writeResetFiles(cfg, step);
    const metadata = await this.repository.readSaveMetadata(cfg);
    await this.#writeStepEvent(cfg, metadata, STEP_EVENT.RESET, step.id);
    this.workspaceService.markHostFilesChanged({
      tutorialId,
      stepId: step.id,
      generation: this.session.activeStep?.generation,
      filesHash: hashWorkspaceFiles(built.files),
      files: built.files,
    });
    const progress = await this.progress.recordStepVisit(cfg, step.id);
    return this.statePresenter.payload(cfg, step, {
      files: built.files,
      sourceStep: built.sourceStep,
      inheritMode: stepInheritMode(step),
      hasOwnSave: true,
      editable: true,
      commandsAllowed: this.session.activeStep?.commandsAllowed,
      progress,
    });
  }

  async applySolution(tutorialId, stepId, { generation } = {}) {
    const { cfg, step } = await this.#prepareStepWrite(tutorialId, stepId, {
      reason: 'step-solution',
      generation,
    });
    if (!step.has_solution) {
      throw new AppError('no_solution', 'this step has no solution', { statusCode: 404 });
    }
    const dest = this.repository.saveDir(cfg, step.id);
    await this.workspaceService.flushLabToHost({ tutorialId, stepId: step.id });
    const files = this.archives.solutionFiles(step);
    this.workspaceService.beginHostWrite({ tutorialId, stepId: step.id });
    await writeHostFiles(dest, files);
    const metadata = await this.repository.readSaveMetadata(cfg);
    await this.#writeStepEvent(cfg, metadata, STEP_EVENT.SOLUTION, step.id);
    this.workspaceService.markHostFilesChanged({
      tutorialId,
      stepId: step.id,
      generation: this.session.activeStep?.generation,
      filesHash: hashWorkspaceFiles(files),
      files,
    });
    const progress = await this.progress.recordStepVisit(cfg, step.id);
    return this.statePresenter.payload(cfg, step, {
      files,
      hasOwnSave: true,
      editable: true,
      commandsAllowed: this.session.activeStep?.commandsAllowed,
      progress,
    });
  }

  /**
   * Make the active step's host save directory the lab workspace on demand.
   * Host-local links the workspace symlink at the host save; copy strategy
   * sessions receive the step files. With `reuseReady`, an already prepared
   * and in-sync workspace is reused and no `files` are returned.
   */
  async activateActiveStepWorkspace({ tutorial = null, step = null, generation, reuseReady = false } = {}) {
    const tutorialId = tutorial || this.session.activeStep?.tutorialKey;
    const stepId = step || this.session.activeStep?.stepId;
    if (!tutorialId || !stepId) {
      throw new AppError('step_inactive', 'this step is not the active workspace', { statusCode: 409 });
    }
    this.session.assertActiveStep(tutorialId, stepId, generation);
    const active = this.session.activeStep;
    this.session.assertRuntimeAvailable();
    if (!active?.editable) {
      throw new AppError('not_editable', 'this step cannot run commands yet', { statusCode: 403 });
    }
    const dest = this.repository.saveDir(active.cfg, stepId);
    if (reuseReady && await this.workspaceService.reuseReadyWorkspace({
      tutorialId,
      stepId,
      generation: active.generation,
      hostPath: dest,
    })) {
      return { activated: false, written: false, strategyKind: this.workspaceService.describe().kind };
    }
    await this.workspaceService.flushLabToHost({ tutorialId, stepId });
    let files;
    if (await dirExists(dest)) {
      files = await readHostFiles(dest);
    } else {
      const built = await this.archives.constructArchiveFiles(active.cfg, active.step);
      files = built.files;
      this.workspaceService.beginHostWrite({ tutorialId, stepId });
      await writeHostFiles(dest, files);
    }
    const result = await this.workspaceService.activateStepWorkspace({
      tutorialId,
      stepId,
      generation: active.generation,
      hostPath: dest,
      files,
    });
    return { ...result, files: presentVersionedFiles(files) };
  }
}
