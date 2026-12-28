/**
 * Notebook workbench panel (nbformat 4 .ipynb).
 *
 * This module owns the public notebook API and coordinates the lower layers:
 * notebook-state (shared panel/kernel state),
 * notebook-model (notebook document helpers), notebook-output (saved output
 * rendering), notebook-editors (Monaco editor lifecycle), notebook-chrome
 * (toolbar and status chrome), notebook-cells (cell DOM and edits),
 * notebook-panel (panel rendering and disk sync) and notebook-kernel
 * (execution protocol and live output).
 */
import { state, currentStepObj, currentTutorialKey } from './state.js';
import { t } from './messages.js';
import { editorThemeFor } from './editor-themes.js';
import { parseNotebook } from '../../shared/notebook.js';
import {
  view,
  editingCells,
} from './notebook-state.js';
import { serializeNotebook } from './notebook-model.js';
import { disposeEditors } from './notebook-editors.js';
import { updateNotebookChrome, renderToolbar } from './notebook-chrome.js';
import {
  addCell,
  refreshNotebookPanel,
  applyDiskContent,
  reloadNotebookFromDisk,
} from './notebook-panel.js';
import {
  runNotebookAll,
  interruptNotebookRun,
  restartNotebookKernel,
  resetNotebookKernelSession,
} from './notebook-kernel.js';
import {
  configureNotebookHost,
  saveFileFromNotebook,
} from './notebook-host.js';

export { revealNotebookPanel } from './notebook-panel.js';
export { handleNotebookEvent, handleNotebookSocketClosed } from './notebook-kernel.js';

// ========== Public API used by step flow / sync ==========

function handleToolbarClick(event) {
  const button = event.target?.closest?.('#notebook-toolbar [data-action]');
  if (!button || button.disabled) return;
  switch (button.dataset.action) {
    case 'add-code':
      addCell('code');
      break;
    case 'add-markdown':
      addCell('markdown');
      break;
    case 'run-all':
      runNotebookAll();
      break;
    case 'interrupt':
      interruptNotebookRun();
      break;
    case 'restart-kernel':
      restartNotebookKernel();
      break;
    case 'save':
      saveFileFromNotebook();
      break;
    case 'reload':
      reloadNotebookFromDisk();
      break;
    default:
      break;
  }
}

export function initNotebook({ saveCurrentStep, saveFile } = {}) {
  configureNotebookHost({ saveCurrentStep, saveFile });
  if (view.initialized) return;
  view.initialized = true;
  document.addEventListener('click', handleToolbarClick);
  document.addEventListener('ml-editor-ready', () => {
    if (!state.currentNotebook?.notebook) return;
    view.needsRender = true;
    refreshNotebookPanel();
  });
  document.addEventListener('ml-theme-change', (event) => {
    const theme = editorThemeFor(event?.detail || state.theme);
    for (const entry of view.editors) {
      try { entry.editor?.updateOptions?.({ theme }); } catch { /* ignore */ }
    }
  });
}

export function handleNotebookLayoutApplied() {
  const nb = state.currentNotebook;
  const step = currentStepObj();
  if (nb && (nb.tutorialKey !== currentTutorialKey() || nb.stepId !== step?.id)) {
    state.currentNotebook = null;
    editingCells.clear();
    resetNotebookKernelSession();
  }
  refreshNotebookPanel();
}

export function loadNotebookFromStep(step, files = []) {
  resetNotebookKernelSession();
  editingCells.clear();
  disposeEditors();
  const name = typeof step?.notebook_file === 'string' && step.notebook_file
    ? step.notebook_file
    : null;
  if (!name) {
    state.currentNotebook = null;
    view.needsRender = true;
    refreshNotebookPanel();
    return;
  }
  const file = (files || []).find(item => item.type !== 'dir' && item.name === name) || null;
  const nb = {
    tutorialKey: currentTutorialKey(),
    stepId: step.id,
    name,
    notebook: null,
    baseline: '',
    version: file?.version ?? null,
    externalVersion: null,
    dirty: false,
    error: null,
  };
  if (!file) {
    nb.error = t('notebook.missingFile', { file: name });
  } else if (file.binary) {
    nb.error = t('files.binaryUnsupported', { file: name });
  } else {
    const parsed = parseNotebook(file.content || '');
    if (!parsed.ok) {
      nb.error = parsed.error;
    } else {
      nb.notebook = parsed.notebook;
      nb.baseline = serializeNotebook(nb);
    }
  }
  state.currentNotebook = nb;
  view.needsRender = true;
  refreshNotebookPanel();
}

export function notebookActiveName() {
  return state.currentNotebook?.name || null;
}

export function isNotebookDirty() {
  return Boolean(state.currentNotebook?.dirty);
}

export function getNotebookSaveEntry() {
  const nb = state.currentNotebook;
  if (!nb || nb.error || !nb.notebook) return null;
  const content = serializeNotebook(nb);
  if (content === nb.baseline) {
    if (nb.dirty) {
      nb.dirty = false;
      updateNotebookChrome();
      renderToolbar();
    }
    return null;
  }
  return { name: nb.name, content, baseVersion: nb.version ?? null };
}

export function applyNotebookSaveResult(files = [], sentEntry = null) {
  const nb = state.currentNotebook;
  if (!nb || !sentEntry || nb.name !== sentEntry.name) return;
  const latest = (files || []).find(file => file.type !== 'dir' && file.name === nb.name);
  if (latest && Object.prototype.hasOwnProperty.call(latest, 'version')) {
    nb.version = latest.version;
  }
  nb.externalVersion = null;
  nb.baseline = sentEntry.content;
  nb.dirty = serializeNotebook(nb) !== sentEntry.content;
  updateNotebookChrome();
  renderToolbar();
}

export function applyNotebookDiskUpdate(update) {
  const nb = state.currentNotebook;
  if (!nb || !update || nb.name !== update.name) return false;
  applyDiskContent(update);
  return true;
}

/**
 * Reconcile the open notebook with a disk update.
 * Returns { matched, unchanged, reloaded, conflict, repeated }.
 */
export function syncNotebookDiskUpdate(update) {
  const nb = state.currentNotebook;
  if (!nb || !update || nb.name !== update.name) return { matched: false };
  if (update.exists === false) {
    if (!nb.dirty) {
      applyDiskContent(update);
      return { matched: true, reloaded: true };
    }
    if (nb.externalVersion !== update.version) {
      nb.externalVersion = update.version;
      return { matched: true, conflict: true };
    }
    return { matched: true, conflict: true, repeated: true };
  }
  if (update.version && nb.version === update.version) {
    return { matched: true, unchanged: true };
  }
  if (!nb.dirty) {
    applyDiskContent(update);
    return { matched: true, reloaded: true };
  }
  if (nb.externalVersion !== update.version) {
    nb.externalVersion = update.version;
    return { matched: true, conflict: true };
  }
  return { matched: true, conflict: true, repeated: true };
}
