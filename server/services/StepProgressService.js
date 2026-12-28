import { findStep } from './PackageManifest.js';
import { validateSafePath } from './PathPolicy.js';
import { STEP_EVENT, applyStepEvent } from '../../shared/step-state-machine.js';
import {
  hashWorkspaceFiles,
  readHostFiles,
} from './HostSaveFiles.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

/**
 * Owns step progress metadata: visit records, test results, progress reads
 * and clearing a tutorial's saved progress.
 */
export class StepProgressService {
  constructor({
    packageService,
    session,
    repository,
    archives,
    workspaceService,
    activeStepInvalidator,
    eventBus = null,
  }) {
    this.packageService = packageService;
    this.session = session;
    this.repository = repository;
    this.archives = archives;
    this.workspaceService = workspaceService;
    this.activeStepInvalidator = activeStepInvalidator;
    this.eventBus = eventBus;
  }

  publishProgressChanged({ tutorialId = null, stepId = null, generation = null, progress }) {
    if (!this.eventBus || !progress) return null;
    return this.eventBus.publish({
      type: TUTORIAL_EVENT.PROGRESS_CHANGED,
      tutorialId,
      stepId,
      generation,
      data: { progress },
    });
  }

  async recordStepVisit(cfg, stepId, { publish = true } = {}) {
    const step = validateSafePath(stepId);
    const metadata = await this.repository.readSaveMetadata(cfg);
    const written = await this.repository.writeSaveMetadata(cfg, applyStepEvent(metadata, {
      type: STEP_EVENT.VISIT,
      stepId: step,
    }));
    const progress = await this.archives.decorateProgress(cfg, written);
    if (publish) {
      const active = this.session.activeStep;
      const tutorialId = cfg.source_key || cfg.id;
      const generation = active && active.tutorialKey === tutorialId && active.stepId === step
        ? active.generation
        : null;
      this.publishProgressChanged({ tutorialId, stepId: step, generation, progress });
    }
    return progress;
  }

  async getProgress(cfg) {
    const metadata = await this.repository.readSaveMetadata(cfg);
    return this.archives.decorateProgress(cfg, metadata);
  }

  /**
   * Recompute the active step's progress from the host snapshot after syncing
   * pending lab workspace changes and push it to clients.
   */
  async syncActiveProgress({ tutorialId, stepId, generation, publish = true } = {}) {
    validateSafePath(tutorialId);
    validateSafePath(stepId);
    this.session.assertActiveStep(tutorialId, stepId, generation);
    await this.workspaceService.flushLabToHost({ tutorialId, stepId });
    const cfg = await this.packageService.loadTutorial(tutorialId);
    const metadata = await this.repository.readSaveMetadata(cfg);
    const progress = await this.archives.decorateProgress(cfg, metadata);
    if (publish) {
      this.publishProgressChanged({
        tutorialId,
        stepId,
        generation: generation ?? this.session.activeStep?.generation ?? null,
        progress,
      });
    }
    return progress;
  }

  async recordTestResult(tutorialId, stepId, passed) {
    validateSafePath(tutorialId);
    validateSafePath(stepId);
    this.session.assertRuntimeAvailable();
    const cfg = await this.packageService.loadTutorial(tutorialId);
    await this.repository.preparePackageSave(cfg);
    const step = findStep(cfg, stepId);
    this.session.assertStepWritable(tutorialId, step.id);
    await this.workspaceService.flushLabToHost({ tutorialId, stepId: step.id });
    const dest = this.repository.saveDir(cfg, step.id);
    const files = await readHostFiles(dest);
    await this.recordStepVisit(cfg, step.id, { publish: false });
    const metadata = await this.repository.readSaveMetadata(cfg);
    const written = await this.repository.writeSaveMetadata(cfg, applyStepEvent(metadata, {
      type: STEP_EVENT.TEST_RESULT,
      stepId: step.id,
      passed,
      hash: hashWorkspaceFiles(files),
    }));
    const progress = await this.archives.decorateProgress(cfg, written);
    const active = this.session.activeStep;
    this.publishProgressChanged({
      tutorialId,
      stepId: step.id,
      generation: active && active.tutorialKey === tutorialId && active.stepId === step.id
        ? active.generation
        : null,
      progress,
    });
    return progress;
  }

  async clearTutorialProgress(tutorialId) {
    this.session.assertNoCommandInProgress();
    await this.activeStepInvalidator.stopRuntimes('progress-cleared');
    validateSafePath(tutorialId);
    await this.repository.ensureSaveRootDirs();
    const cfg = await this.packageService.loadTutorial(tutorialId);
    await this.repository.removePackageSave(cfg);
    this.activeStepInvalidator.forgetActiveStep();
    this.eventBus?.publish({
      type: TUTORIAL_EVENT.PROGRESS_CLEARED,
      tutorialId,
      data: {},
    });
    const metadata = await this.repository.readSaveMetadata(cfg);
    return {
      cleared: true,
      tutorial: cfg.source_key || cfg.id,
      progress: await this.archives.decorateProgress(cfg, metadata),
    };
  }
}
