import {
  stepInheritMode,
  stepChain,
} from './PackageManifest.js';
import {
  STEP_EVENT,
  applyStepEvent,
  stepNeedsEdit,
  stepHasTest,
  deriveStepEditable,
  stepCompleteFromState,
  isCommandsAllowed,
} from '../../shared/step-state-machine.js';
import { listStepIds, defaultStepUi } from './StepSaveRepository.js';
import { dirExists, hashWorkspaceFiles } from './HostSaveFiles.js';
import { toFileBytes } from '../util/fileContent.js';

export { listStepIds };

export class StepArchiveService {
  constructor({ repository }) {
    this.repository = repository;
    this.progressRevision = 0;
  }

  nextProgressRevision() {
    this.progressRevision += 1;
    return this.progressRevision;
  }

  cloneFiles(files) {
    return (files || []).map(file => (
      file.type === 'dir'
        ? { name: file.name, type: 'dir' }
        : {
          name: file.name,
          type: 'file',
          content: toFileBytes(file.content, file.encoding),
          language: file.language,
        }
    ));
  }

  async constructArchiveFiles(cfg, step) {
    const mode = stepInheritMode(step);
    const template = this.cloneFiles(step.files);
    if (mode === 'template' || !stepChain(step)) {
      return { files: template, sourceStep: step.id };
    }

    const previous = await this.findPreviousChainArchive(cfg, step);
    if (!previous) {
      return { files: template, sourceStep: step.id };
    }
    let files = previous.files;
    if (mode === 'overlay_template') {
      const byName = new Map(files.map(f => [f.name, f]));
      for (const templateFile of template) {
        if (!byName.has(templateFile.name)) byName.set(templateFile.name, templateFile);
      }
      files = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
    }
    return { files, sourceStep: previous.stepId };
  }

  async findPreviousChainArchive(cfg, step) {
    const chain = stepChain(step);
    if (!chain) return null;
    const steps = cfg.steps || [];
    const idx = steps.findIndex(item => item.id === step.id);
    for (let i = idx - 1; i >= 0; i--) {
      if (stepChain(steps[i]) !== chain) continue;
      const dir = this.repository.saveDir(cfg, steps[i].id);
      if (await dirExists(dir)) {
        return { stepId: steps[i].id, files: await this.repository.readHostFiles(dir) };
      }
    }
    return null;
  }

  async writeResetFiles(cfg, step) {
    const built = await this.constructArchiveFiles(cfg, step);
    const dest = this.repository.saveDir(cfg, step.id);
    await this.repository.writeHostFiles(dest, built.files);
    await this.repository.writeStepUi(this.repository.stepUiPath(cfg, step.id), defaultStepUi(step));
    return built;
  }

  solutionFiles(step) {
    return this.cloneFiles(step.solution_files);
  }

  async isStepEditable(cfg, step, metadata, { previousComplete: knownPrevious } = {}) {
    if (!stepNeedsEdit(step)) return false;
    if (metadata.editable?.[step.id]) return true;
    const steps = cfg.steps || [];
    const idx = steps.findIndex(item => item.id === step.id);
    const previousComplete = knownPrevious !== undefined
      ? knownPrevious
      : idx > 0
        ? await this.arePreviousStepsComplete(cfg, step, metadata)
        : false;
    return deriveStepEditable(step, idx, metadata, previousComplete);
  }

  async arePreviousStepsComplete(cfg, step, metadata, hashCache = null) {
    const steps = cfg.steps || [];
    const idx = steps.findIndex(item => item.id === step.id);
    if (idx <= 0) return true;
    for (let i = 0; i < idx; i++) {
      if (!(await this.isStepComplete(cfg, steps[i], metadata, hashCache))) return false;
    }
    return true;
  }

  async #filesHashForStep(cfg, step, cache) {
    if (cache?.has(step.id)) return cache.get(step.id);
    let hash = null;
    const dir = this.repository.saveDir(cfg, step.id);
    if (await dirExists(dir)) {
      const files = await this.repository.readHostFiles(dir);
      hash = hashWorkspaceFiles(files);
    }
    cache?.set(step.id, hash);
    return hash;
  }

  async isStepComplete(cfg, step, metadata, hashCache = null) {
    if (!stepNeedsEdit(step)) return stepCompleteFromState(step, metadata);
    if (stepHasTest(step)) {
      let hashMatches = false;
      if (metadata.test_passed?.[step.id] === true) {
        const filesHash = await this.#filesHashForStep(cfg, step, hashCache);
        hashMatches = filesHash !== null && filesHash === metadata.test_hash?.[step.id];
      }
      return stepCompleteFromState(step, metadata, { hashMatches });
    }
    return stepCompleteFromState(step, metadata);
  }

  async decorateProgress(cfg, metadata) {
    const completed = { ...(metadata.completed || {}) };
    const editable = { ...(metadata.editable || {}) };
    const steps = cfg.steps || [];
    const hashCache = new Map();
    let previousComplete = true;
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const complete = await this.isStepComplete(cfg, step, metadata, hashCache);
      if (complete) completed[step.id] = true;
      else delete completed[step.id];
      if (stepNeedsEdit(step)) {
        const stepEditable = metadata.editable?.[step.id]
          ? true
          : deriveStepEditable(step, index, metadata, previousComplete);
        if (stepEditable) editable[step.id] = true;
      }
      previousComplete = previousComplete && Boolean(complete);
    }
    return {
      ...metadata,
      completed,
      editable,
      revision: this.nextProgressRevision(),
    };
  }

  computeCommandsAllowed(step, editable, previousComplete) {
    return isCommandsAllowed({ step, editable, previousComplete });
  }

  async markArchiveBuilt(cfg, metadata, stepId) {
    if (metadata.archive_built?.[stepId]) return metadata;
    return this.repository.writeSaveMetadata(cfg, applyStepEvent(metadata, {
      type: STEP_EVENT.ARCHIVE_BUILT,
      stepId,
    }));
  }
}
