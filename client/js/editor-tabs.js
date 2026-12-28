/**
 * Monaco buffer/tab coordination.
 * Owns open file buffers, active tab switching, editor sync and tab rendering.
 */
import { state, currentStepObj, captureStepIdentity, isSameStepIdentity, isFileDirty } from './state.js';
import { t } from './messages.js';
import { panelDeclared } from './panel-layout.js';
import { refreshFileTree } from './file-tree.js';
import { apiJson } from './api.js';
import { toast } from './ui.js';
import {
  clearStepEditorViews,
} from './editor-views.js';
import { languageForFileName } from '../../shared/language.js';
import { renderFileTabsView } from './views/fileTabsView.js';
import { applyEditorReadOnly } from './progress.js';
import { isNotebookPath } from '../../shared/notebook.js';
import {
  notebookActiveName,
  syncNotebookDiskUpdate,
} from './notebook.js';

function langForName(name) {
  return languageForFileName(name, state.currentTutorial?.language || 'plaintext');
}

function syncActiveEditor() {
  if (state.editor && state.currentFiles[state.activeFileIndex]) {
    state.currentFiles[state.activeFileIndex].content = state.editor.getValue();
  }
}

let stepHasEditableFiles = false;

function defaultEmptyEditorMessage() {
  if (!stepHasEditableFiles) return t('files.emptyEditor');
  if (panelDeclared('editor')) return t('files.noOpenFilesWithTree');
  return t('files.noOpenFiles');
}

function setEditorEmpty(message = defaultEmptyEditorMessage()) {
  if (!state.editor) return;
  state.suppressModified = true;
  state.editor.setValue(message);
  monaco.editor.setModelLanguage(state.editor.getModel(), state.currentTutorial?.language || 'plaintext');
  applyEditorReadOnly();
  state.suppressModified = false;
}

function currentStepUi() {
  const open_files = state.currentFiles.map(f => f.name);
  const active = state.currentFiles[state.activeFileIndex]?.name || open_files[0] || null;
  return { open_files, active_file: active };
}

function renderFileTabs() {
  const container = document.getElementById('file-tabs');
  renderFileTabsView(container, {
    files: state.currentFiles,
    activeIndex: state.activeFileIndex,
    modified: state.currentFiles.map(file => isFileDirty(file)),
    onSelect: switchFile,
    onClose: closeFile,
    onReorder: reorderFile,
  });
}

function reorderFile(fromIndex, toIndex) {
  if (fromIndex < 0 || fromIndex >= state.currentFiles.length) return;
  if (toIndex < 0 || toIndex >= state.currentFiles.length) return;
  if (fromIndex === toIndex) return;
  syncActiveEditor();
  const activeName = state.currentFiles[state.activeFileIndex]?.name || null;
  const [file] = state.currentFiles.splice(fromIndex, 1);
  state.currentFiles.splice(toIndex, 0, file);
  state.activeFileIndex = activeName
    ? state.currentFiles.findIndex(item => item.name === activeName)
    : -1;
  renderFileTabs();
}

function switchFile(idx, force = false) {
  if (idx < 0 || idx >= state.currentFiles.length) return;
  if (!force && idx === state.activeFileIndex) return;
  if (!force) syncActiveEditor();
  state.activeFileIndex = idx;
  const f = state.currentFiles[idx];
  if (state.editor) {
    state.suppressModified = true;
    state.editor.setValue(f.content);
    monaco.editor.setModelLanguage(state.editor.getModel(), f.language || state.currentTutorial?.language || 'c');
    state.suppressModified = false;
    applyEditorReadOnly();
  }
  renderFileTabs();
}

function closeFile(idx) {
  if (idx < 0 || idx >= state.currentFiles.length) return;
  syncActiveEditor();
  state.currentFiles.splice(idx, 1);
  if (state.currentFiles.length === 0) {
    state.activeFileIndex = -1;
    renderFileTabs();
    setEditorEmpty();
    return;
  }
  if (state.activeFileIndex > idx) state.activeFileIndex--;
  state.activeFileIndex = Math.min(state.activeFileIndex, state.currentFiles.length - 1);
  const newIdx = state.activeFileIndex;
  state.activeFileIndex = -1;
  switchFile(newIdx, true);
}

function loadFilesIntoEditor(files, { ui, entryFile } = {}) {
  const all = (files || []).filter(f => f.type !== 'dir' && !f.binary && !isNotebookPath(f.name));
  stepHasEditableFiles = all.length > 0;
  const byName = new Map(all.map(f => [f.name, f]));
  const requested = Array.isArray(ui?.open_files) ? ui.open_files : null;
  let names;
  if (requested) {
    names = requested.filter(name => byName.has(name));
    if (names.length === 0 && requested.length > 0) {
      names = entryFile && byName.has(entryFile) ? [entryFile] : (all[0] ? [all[0].name] : []);
    }
  } else if (entryFile && byName.has(entryFile)) {
    names = [entryFile];
  } else {
    names = all[0] ? [all[0].name] : [];
  }

  state.currentFiles = names.map(name => {
    const f = byName.get(name);
    return {
      name: f.name,
      language: f.language || langForName(f.name),
      content: f.content || '',
      originalContent: f.content || '',
      version: f.version || null,
      externalVersion: null,
    };
  });
  const activeName = (ui?.active_file && names.includes(ui.active_file))
    ? ui.active_file
    : (names[0] || null);
  state.activeFileIndex = activeName ? names.indexOf(activeName) : -1;
  clearStepEditorViews();
  renderFileTabs();
  if (state.activeFileIndex >= 0) {
    switchFile(state.activeFileIndex, true);
  } else {
    setEditorEmpty();
  }
  applyEditorReadOnly(state.editor);
  if (panelDeclared('editor')) refreshFileTree(true);
}

// Monaco may finish loading after step files are ready; backfill the active buffer.
function syncEditorToCurrentFile() {
  if (!state.editor) return;
  renderFileTabs();
  if (state.activeFileIndex >= 0 && state.currentFiles[state.activeFileIndex]) {
    switchFile(state.activeFileIndex, true);
  } else {
    setEditorEmpty();
  }
}

function removeOpenFileAt(idx) {
  if (idx < 0 || idx >= state.currentFiles.length) return;
  state.currentFiles.splice(idx, 1);
  if (state.currentFiles.length === 0) {
    state.activeFileIndex = -1;
    renderFileTabs();
    setEditorEmpty();
    return;
  }
  if (state.activeFileIndex > idx) state.activeFileIndex -= 1;
  if (state.activeFileIndex >= idx) {
    const next = Math.min(state.activeFileIndex, state.currentFiles.length - 1);
    state.activeFileIndex = -1;
    switchFile(next, true);
  } else {
    renderFileTabs();
  }
}

function applyDiskFileUpdate(update) {
  const idx = state.currentFiles.findIndex(f => f.name === update?.name);
  if (idx < 0) return false;
  if (update.exists === false || update.binary) {
    removeOpenFileAt(idx);
    if (update.binary) toast(t('files.binaryUnsupported', { file: update.name }), true);
    return true;
  }
  const file = state.currentFiles[idx];
  const content = update.content ?? '';
  file.content = content;
  file.originalContent = content;
  file.version = update.version ?? null;
  file.externalVersion = null;
  if (idx === state.activeFileIndex && state.editor) {
    state.suppressModified = true;
    state.editor.setValue(content);
    monaco.editor.setModelLanguage(state.editor.getModel(), file.language || state.currentTutorial?.language || 'c');
    state.suppressModified = false;
    applyEditorReadOnly();
  }
  return true;
}

const OPEN_FILES_SYNC_COALESCE_MS = 80;
let openFilesSync = null;
let openFilesSyncTimer = null;
let openFilesSyncQueued = null;

async function performOpenFilesSync(opts = {}) {
  if (!state.currentTutorial || state.stepLoading) return;
  if (!currentStepObj()) return;
  syncActiveEditor();
  const identity = captureStepIdentity();
  const { tutorialKey, stepId, generation } = identity;
  const notebookName = notebookActiveName();
  const names = state.currentFiles.map(f => f.name);
  if (notebookName && !names.includes(notebookName)) names.push(notebookName);
  if (!names.length) return;
  let result;
  try {
    result = await apiJson('/api/steps/check-files', {
      tutorial: tutorialKey,
      step: stepId,
      generation,
      files: names,
    });
  } catch (e) {
    if (e?.code === 'step_stale' || e?.code === 'step_inactive' || e?.code === 'not_editable') return;
    return;
  }
  if (!isSameStepIdentity(identity)) return;
  syncActiveEditor();
  let reloaded = 0;
  const conflicts = [];
  for (const update of result.files || []) {
    if (notebookName && update.name === notebookName) {
      const outcome = syncNotebookDiskUpdate(update);
      if (outcome.reloaded) reloaded += 1;
      else if (outcome.conflict && !outcome.repeated) conflicts.push(update.name);
      continue;
    }
    const idx = state.currentFiles.findIndex(f => f.name === update.name);
    if (idx < 0) continue;
    const file = state.currentFiles[idx];
    if (update.exists && file.version === update.version) continue;
    const dirty = isFileDirty(file);
    if (!dirty) {
      applyDiskFileUpdate(update);
      reloaded += 1;
    } else if (file.externalVersion !== update.version) {
      file.externalVersion = update.version;
      conflicts.push(update.name);
    }
  }
  if (reloaded > 0) renderFileTabs();
  if (conflicts.length > 0) {
    toast(t('files.externalConflict', { files: conflicts.join(', ') }), true);
  }
}

function scheduleOpenFilesSyncFlush() {
  if (openFilesSyncTimer) return;
  openFilesSyncTimer = setTimeout(() => {
    openFilesSyncTimer = null;
    if (openFilesSync || !openFilesSyncQueued) return;
    const queued = openFilesSyncQueued;
    openFilesSyncQueued = null;
    openFilesSync = performOpenFilesSync(queued.opts)
      .catch(() => {})
      .finally(() => {
        openFilesSync = null;
        for (const resolve of queued.waiters) resolve();
        if (openFilesSyncQueued) scheduleOpenFilesSyncFlush();
      });
  }, OPEN_FILES_SYNC_COALESCE_MS);
}

function syncOpenFilesFromDisk(opts = {}) {
  return new Promise((resolve) => {
    if (openFilesSyncQueued) {
      openFilesSyncQueued.opts = { ...openFilesSyncQueued.opts, ...opts };
      openFilesSyncQueued.waiters.push(resolve);
    } else {
      openFilesSyncQueued = { opts: { ...opts }, waiters: [resolve] };
    }
    scheduleOpenFilesSyncFlush();
  });
}

function externalChangeTouchesOpenFiles(changes, files = state.currentFiles) {
  if (!changes) return true;
  if (changes.truncated) return true;
  const removed = Array.isArray(changes.removed) ? changes.removed : [];
  const added = Array.isArray(changes.added) ? changes.added : [];
  const changed = Array.isArray(changes.changed) ? changes.changed : [];
  const touchedPaths = [...removed, ...added, ...changed];
  if (!touchedPaths.length) return false;
  const names = [
    ...(files || []).map(file => file?.name),
    notebookActiveName(),
  ].filter(Boolean);
  return touchedPaths.some(path => (
    names.some(name => name === path || name.startsWith(`${path}/`) || path.startsWith(`${name}/`))
  ));
}

export {
  langForName,
  syncActiveEditor,
  setEditorEmpty,
  currentStepUi,
  loadFilesIntoEditor,
  renderFileTabs,
  closeFile,
  switchFile,
  syncEditorToCurrentFile,
  applyDiskFileUpdate,
  syncOpenFilesFromDisk,
  externalChangeTouchesOpenFiles,
};
