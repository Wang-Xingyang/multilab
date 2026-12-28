/**
 * Step workspace actions: save/reset/solution and opening workspace files.
 */
import { state, currentStepObj, captureStepIdentity, isSameStepIdentity, isFileDirty, stepCommandsAllowed, stepEditorWritable, runtimeBusy } from './state.js';
import { apiJson } from './api.js';
import { status, toast } from './ui.js';
import { t } from './messages.js';
import { appendSessionLog } from './session-log.js';
import { applyStepAccess } from './progress.js';
import { handleError, errorMessage } from './errors.js';
import { applyProgress } from './panel-layout.js';
import { closeFilePicker } from './file-picker.js';
import { highlightFileTreePath } from './file-tree.js';
import { confirmDialog } from './dialog.js';
import { cancelScheduledPreview, waitForCommandsIdle } from './command-lifecycle.js';
import {
  langForName,
  syncActiveEditor,
  currentStepUi,
  renderFileTabs,
  switchFile,
  applyDiskFileUpdate,
} from './editor-tabs.js';
import { isNotebookPath } from '../../shared/notebook.js';
import {
  getNotebookSaveEntry,
  applyNotebookSaveResult,
  applyNotebookDiskUpdate,
  isNotebookDirty,
  revealNotebookPanel,
} from './notebook.js';
import { applyStepFilesSnapshot } from './step-view.js';
import { createKeyedQueue } from './keyed-queue.js';

// Persist this step: sync editor buffers and write the host save archive.
async function resolveSaveConflict(conflicts = []) {
  syncActiveEditor();
  const cleanEditorConflicts = [];
  const dirtyConflicts = [];
  let cleanNotebookConflict = null;
  let dirtyNotebookConflict = null;
  const notebookName = state.currentNotebook?.name || null;
  for (const conflict of conflicts) {
    const idx = state.currentFiles.findIndex(f => f.name === conflict.name);
    if (idx >= 0) {
      const file = state.currentFiles[idx];
      const dirty = isFileDirty(file);
      if (dirty) dirtyConflicts.push({ conflict, file });
      else cleanEditorConflicts.push(conflict);
      continue;
    }
    if (notebookName && conflict.name === notebookName) {
      if (isNotebookDirty()) dirtyNotebookConflict = conflict;
      else cleanNotebookConflict = conflict;
      continue;
    }
    cleanEditorConflicts.push(conflict);
  }
  for (const conflict of cleanEditorConflicts) applyDiskFileUpdate(conflict);
  if (cleanNotebookConflict) applyNotebookDiskUpdate(cleanNotebookConflict);
  const dirtyFiles = dirtyConflicts.map(item => item.conflict.name);
  if (dirtyNotebookConflict) dirtyFiles.push(dirtyNotebookConflict.name);
  if (dirtyFiles.length === 0) {
    renderFileTabs();
    return 'retry';
  }
  renderFileTabs();
  const files = dirtyFiles.join(', ');
  const overwrite = await confirmDialog({
    title: t('save.conflictTitle'),
    body: t('save.conflictBody', { files }),
    confirmText: t('save.conflictOverwrite'),
    cancelText: t('save.conflictReload'),
    danger: true,
  });
  if (overwrite) {
    for (const item of dirtyConflicts) item.file.externalVersion = null;
    if (dirtyNotebookConflict && state.currentNotebook) state.currentNotebook.externalVersion = null;
    return 'overwrite';
  }
  for (const item of dirtyConflicts) applyDiskFileUpdate(item.conflict);
  if (dirtyNotebookConflict) applyNotebookDiskUpdate(dirtyNotebookConflict);
  renderFileTabs();
  return 'reload';
}

// Saves for the same loaded step identity serialize; step switches advance
// stepLoadSeq so the final save of the old step does not block navigation.
const saveQueue = createKeyedQueue();

function saveKey(identity) {
  return [
    identity.tutorialKey ?? '',
    identity.stepId ?? '',
    identity.generation ?? '',
    identity.stepLoadSeq ?? '',
  ].join('\u0000');
}

function saveCurrentStep(opts = {}) {
  const identity = captureStepIdentity();
  return saveQueue.enqueue(saveKey(identity), () => {
    if (!isSameStepIdentity(identity)) return;
    return performSaveCurrentStep(opts, identity);
  });
}

async function performSaveCurrentStep(opts, identity) {
  const step = currentStepObj();
  if (!state.currentTutorial || !step) return;
  if (!stepEditorWritable()) return;
  if (runtimeBusy() && !opts.explicit) return;
  syncActiveEditor();
  const hasDirty = state.currentFiles.some(isFileDirty)
    || isNotebookDirty()
    || Boolean(getNotebookSaveEntry());
  if (!hasDirty && !opts.explicit) return;
  const { tutorialKey, stepId, generation } = identity;
  let overwrite = Boolean(opts.overwrite);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    syncActiveEditor();
    const sentContents = state.currentFiles.map(f => f.content);
    const notebookEntry = getNotebookSaveEntry();
    const filesPayload = state.currentFiles.map(f => ({
      name: f.name,
      content: f.content,
      baseVersion: f.version ?? null,
    }));
    if (notebookEntry) filesPayload.push(notebookEntry);
    let result;
    try {
      result = await apiJson('/api/steps/save', {
        tutorial: tutorialKey,
        step: stepId,
        files: filesPayload,
        ui: currentStepUi(),
        generation,
        ...(overwrite ? { overwrite: true } : {}),
      });
    } catch (e) {
      if (e?.code === 'file_conflict' && attempt === 0) {
        if (!isSameStepIdentity(identity)) return;
        const outcome = await resolveSaveConflict(e.payload?.conflicts || []);
        if (!isSameStepIdentity(identity)) return;
        if (outcome === 'overwrite') {
          overwrite = true;
          continue;
        }
        if (outcome === 'retry') continue;
        status(t('save.conflictReloaded'));
        return;
      }
      throw e;
    }
    if (!isSameStepIdentity(identity)) return;
    const serverFiles = new Map(
      (result.files || []).filter(f => f.type !== 'dir').map(f => [f.name, f])
    );
    state.currentFiles.forEach((f, index) => {
      const latest = serverFiles.get(f.name);
      if (latest && Object.prototype.hasOwnProperty.call(latest, 'version')) {
        f.version = latest.version;
        f.externalVersion = null;
      }
      if (f.content === sentContents[index]) {
        f.originalContent = sentContents[index];
      }
    });
    if (notebookEntry) applyNotebookSaveResult(result.files || [], notebookEntry);
    renderFileTabs();
    applyProgress(result.progress);
    if (!opts.silent) status(t('save.saved'));
    return;
  }
}

async function saveFile() {
  try {
    await saveCurrentStep({ explicit: true });
  } catch (e) {
    handleError(e, {
      feature: 'files',
      message: t('save.saveFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

async function resetCurrentStep() {
  const step = currentStepObj();
  if (!state.currentTutorial || !step || !stepCommandsAllowed()) return;
  const identity = captureStepIdentity();
  const { tutorialKey, stepId, generation } = identity;
  const ok = await confirmDialog({
    title: t('save.resetTitle'),
    body: t('save.resetBody', { title: step.title || step.id }),
    danger: true,
  });
  if (!ok || !isSameStepIdentity(identity)) return;
  try {
    cancelScheduledPreview();
    await waitForCommandsIdle();
    if (!isSameStepIdentity(identity)) return;
    const result = await apiJson('/api/steps/reset', {
      tutorial: tutorialKey,
      step: stepId,
      generation,
    });
    if (!isSameStepIdentity(identity)) return;
    applyStepAccess(result);
    applyStepFilesSnapshot(step, result.files || [], { ui: result.ui });
    applyProgress(result.progress);
    appendSessionLog(t('save.resetLog', { id: stepId }), 'warn');
    status(t('save.resetDone'));
  } catch (e) {
    if (!isSameStepIdentity(identity)) return;
    handleError(e, {
      feature: 'files',
      message: t('save.resetFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

async function applySolution() {
  const step = currentStepObj();
  if (!state.currentTutorial || !step || !stepCommandsAllowed() || !state.currentStepAccess?.has_solution) return;
  const identity = captureStepIdentity();
  const { tutorialKey, stepId, generation } = identity;
  const ok = await confirmDialog({
    title: t('save.solutionTitle'),
    body: t('save.solutionBody', { title: step.title || step.id }),
    danger: true,
  });
  if (!ok || !isSameStepIdentity(identity)) return;
  try {
    cancelScheduledPreview();
    await waitForCommandsIdle();
    if (!isSameStepIdentity(identity)) return;
    const result = await apiJson('/api/steps/solution', {
      tutorial: tutorialKey,
      step: stepId,
      generation,
    });
    if (!isSameStepIdentity(identity)) return;
    applyStepAccess(result);
    applyStepFilesSnapshot(step, result.files || [], { ui: result.ui });
    applyProgress(result.progress);
    appendSessionLog(t('save.solutionLog', { id: stepId }), 'warn');
    status(t('save.solutionDone'));
  } catch (e) {
    if (!isSameStepIdentity(identity)) return;
    handleError(e, {
      feature: 'files',
      message: t('save.solutionFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

function workspaceRelativeName(filePath) {
  const root = `${state.workspaceRoot.replace(/\/$/, '')}/`;
  const abs = String(filePath || '');
  if (abs.startsWith(root)) return abs.slice(root.length);
  return abs.split('/').pop();
}

async function openFileFromContainer(filename) {
  const relativeName = workspaceRelativeName(filename);
  if (isNotebookPath(relativeName)) {
    const step = currentStepObj();
    if (step?.notebook_file === relativeName && revealNotebookPanel()) return;
    toast(t('notebook.unsupportedFile'), true);
    return;
  }
  const identity = captureStepIdentity();
  try {
    const name = workspaceRelativeName(filename);
    const existingIndex = state.currentFiles.findIndex(f => f.name === name || f.path === filename);
    if (existingIndex >= 0 && isFileDirty(state.currentFiles[existingIndex])) {
      state.activeFileIndex = existingIndex;
      renderFileTabs();
      switchFile(existingIndex, true);
      closeFilePicker();
      highlightFileTreePath(filename);
      return;
    }
    const { content, version, binary } = await apiJson('/api/fs/read', { path: filename });
    if (!isSameStepIdentity(identity)) return;
    if (binary) {
      toast(t('files.binaryUnsupported', { file: name }), true);
      closeFilePicker();
      return;
    }
    const existing = state.currentFiles.findIndex(f => f.name === name || f.path === filename);
    if (existing >= 0) {
      state.currentFiles[existing].content = content;
      state.currentFiles[existing].originalContent = content;
      state.currentFiles[existing].path = filename;
      state.currentFiles[existing].version = version ?? null;
      state.currentFiles[existing].externalVersion = null;
      state.activeFileIndex = existing;
    } else {
      state.currentFiles.push({
        name,
        path: filename,
        language: langForName(name),
        content,
        originalContent: content,
        version: version ?? null,
        externalVersion: null,
      });
      state.activeFileIndex = state.currentFiles.length - 1;
    }
    renderFileTabs();
    switchFile(state.activeFileIndex, true);
    closeFilePicker();
    highlightFileTreePath(filename);
  } catch (e) {
    handleError(e, {
      feature: 'files',
      message: t('files.openFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export {
  saveCurrentStep,
  saveFile,
  resetCurrentStep,
  applySolution,
  workspaceRelativeName,
  openFileFromContainer,
};
