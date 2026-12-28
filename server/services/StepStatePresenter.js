import { stepInheritMode } from './PackageManifest.js';
import {
  stepNeedsEdit,
  isCommandsAllowed,
  gateStepAvailability,
  previousStepsComplete,
} from '../../shared/step-state-machine.js';
import { presentVersionedFiles } from './HostSaveFiles.js';

/**
 * Shapes the step-state response shared by load, save, reset, and solution
 * transitions, combining progress decoration with live access gating.
 */
export class StepStatePresenter {
  constructor({
    session,
    repository,
    archives,
    runtimeAccess,
    workspaceService,
  }) {
    this.session = session;
    this.repository = repository;
    this.archives = archives;
    this.runtimeAccess = runtimeAccess;
    this.workspaceService = workspaceService;
  }

  async payload(cfg, step, {
    files,
    sourceStep = step.id,
    inheritMode = stepInheritMode(step),
    editable,
    commandsAllowed,
    hasOwnSave,
    generation = this.session.activeStep?.generation || null,
    progress,
    ui,
  } = {}) {
    const decorated = progress || await this.archives.decorateProgress(
      cfg,
      await this.repository.readSaveMetadata(cfg)
    );
    const resolvedEditable = editable !== undefined
      ? Boolean(editable)
      : Boolean(decorated.editable[step.id]);
    const steps = cfg.steps || [];
    const stepIndex = steps.findIndex(item => item.id === step.id);
    const previousComplete = previousStepsComplete(
      steps,
      stepIndex,
      decorated.completed || {}
    );
    const resolvedCommandsAllowed = commandsAllowed !== undefined
      ? Boolean(commandsAllowed)
      : isCommandsAllowed({ step, editable: resolvedEditable, previousComplete });
    const runtimeAvailable = this.runtimeAccess.isAvailable();
    const tutorialKey = this.session.activeStep?.tutorialKey || cfg.source_key || cfg.id;
    const access = gateStepAvailability({
      runtimeAvailable,
      editable: resolvedEditable,
      commandsAllowed: resolvedCommandsAllowed,
    });
    return {
      tutorial: cfg.source_key || cfg.id,
      step: step.id,
      sourceStep,
      inheritMode,
      needs_edit: stepNeedsEdit(step),
      has_solution: Boolean(step.has_solution),
      ...access,
      complete: Boolean(decorated.completed[step.id]),
      hasOwnSave: Boolean(hasOwnSave),
      workspace_active: runtimeAvailable && this.workspaceService.isActiveFor({
        tutorialId: tutorialKey,
        stepId: step.id,
        generation,
      }),
      generation,
      files: presentVersionedFiles(files || []),
      ui: ui || await this.repository.readStepUi(this.repository.stepUiPath(cfg, step.id), step),
      progress: decorated,
    };
  }
}
