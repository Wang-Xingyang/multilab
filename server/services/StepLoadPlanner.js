import { stepInheritMode } from './PackageManifest.js';
import {
  STEP_EVENT,
  applyStepEvent,
  stepNeedsEdit,
  isCommandsAllowed,
} from '../../shared/step-state-machine.js';
import { defaultStepUi } from './StepSaveRepository.js';
import {
  readHostFiles,
  writeHostFiles,
  fileExists,
  dirExists,
} from './HostSaveFiles.js';

/**
 * Resolves editable/access state and the host-save or template files for a
 * step load, including unlock/enter-archive metadata side effects.
 */
export class StepLoadPlanner {
  constructor({ repository, archives }) {
    this.repository = repository;
    this.archives = archives;
  }

  async #writeStepEvent(cfg, metadata, type, stepId) {
    return this.repository.writeSaveMetadata(cfg, applyStepEvent(metadata, {
      type,
      stepId,
    }));
  }

  async plan(cfg, step) {
    const editableState = await this.#loadEditableState(cfg, step);
    const resolved = await this.#resolveStepFiles(cfg, step, editableState);
    return {
      mode: editableState.mode,
      editable: editableState.editable,
      commandsAllowed: editableState.commandsAllowed,
      files: resolved.files,
      sourceStep: resolved.sourceStep,
      hasOwnSave: resolved.hasOwnSave,
      saveDir: resolved.hasOwnSave ? this.repository.saveDir(cfg, step.id) : null,
    };
  }

  async #loadEditableState(cfg, step) {
    const mode = stepInheritMode(step);
    const needsEdit = stepNeedsEdit(step);
    let metadata = await this.repository.readSaveMetadata(cfg);
    const previousComplete = await this.archives.arePreviousStepsComplete(cfg, step, metadata);
    const wasEditable = Boolean(metadata.editable?.[step.id]);
    let editable = needsEdit
      ? await this.archives.isStepEditable(cfg, step, metadata, { previousComplete })
      : false;
    if (needsEdit && editable && !wasEditable) {
      metadata = await this.#writeStepEvent(cfg, metadata, STEP_EVENT.UNLOCK, step.id);
    }
    if (!needsEdit && previousComplete) {
      metadata = await this.#writeStepEvent(cfg, metadata, STEP_EVENT.LECTURE_COMPLETE, step.id);
    }
    if (needsEdit && editable && !metadata.entered_editable[step.id]) {
      metadata = await this.#writeStepEvent(cfg, metadata, STEP_EVENT.ENTER_EDITABLE, step.id);
    }
    const commandsAllowed = isCommandsAllowed({ step, editable, previousComplete });
    return { mode, needsEdit, metadata, previousComplete, wasEditable, editable, commandsAllowed };
  }

  async #resolveStepFiles(cfg, step, {
    needsEdit,
    editable,
    previousComplete,
    wasEditable,
    metadata,
  }) {
    let files;
    let sourceStep = step.id;
    let hasOwnSave = false;
    if (needsEdit && editable) {
      const ownSaveDir = this.repository.saveDir(cfg, step.id);
      const dirThere = await dirExists(ownSaveDir);
      const justUnlocked = !wasEditable && previousComplete;
      if (previousComplete && (!dirThere || justUnlocked)) {
        const built = await this.archives.constructArchiveFiles(cfg, step);
        files = built.files;
        sourceStep = built.sourceStep;
        await writeHostFiles(ownSaveDir, files);
        if (!(await fileExists(this.repository.stepUiPath(cfg, step.id)))) {
          await this.repository.writeStepUi(
            this.repository.stepUiPath(cfg, step.id),
            defaultStepUi(step)
          );
        }
        metadata = await this.archives.markArchiveBuilt(cfg, metadata, step.id);
        hasOwnSave = true;
      } else if (dirThere) {
        files = await readHostFiles(ownSaveDir);
        hasOwnSave = true;
        if (!metadata.archive_built?.[step.id]) {
          metadata = await this.archives.markArchiveBuilt(cfg, metadata, step.id);
        }
      }
    }
    if (!hasOwnSave) {
      files = this.archives.cloneFiles(step.files);
    }
    return { files, sourceStep, hasOwnSave };
  }
}
