import {
  state,
  currentStepObj,
  captureStepIdentity,
  isSameStepIdentity,
  stepEditorWritable,
} from './state.js';
import { t } from './messages.js';
import { apiJson } from './api.js';
import { status, toast } from './ui.js';
import { errorMessage } from './errors.js';
import { confirmDialog } from './dialog.js';
import { isPanelVisible, togglePanelVisibility } from './panel-layout.js';
import { parseNotebook } from '../../shared/notebook.js';
import {
  view,
  editingCells,
  isKernelLocked,
} from './notebook-state.js';
import { requestKernelShutdown } from './notebook-kernel.js';
import { serializeNotebook, createEmptyCell } from './notebook-model.js';
import {
  disposeEditors,
  layoutEditors,
  scheduleEditorLayout,
} from './notebook-editors.js';
import { updateNotebookChrome, renderToolbar } from './notebook-chrome.js';
import {
  cellRenderContext,
  syncCellIndices,
} from './notebook-cell-dom.js';
import {
  buildCell,
  markNotebookDirty,
  focusCell,
  renderCells,
} from './notebook-cells.js';

function isNotebookPanelVisible() {
  if (!state.currentTutorial) return false;
  if (document.body.classList.contains('panels-pending')) return false;
  const panel = document.getElementById('notebook-panel');
  if (!panel || panel.style.display === 'none') return false;
  return isPanelVisible('notebook');
}

export function refreshNotebookPanel({ force = false } = {}) {
  const panel = document.getElementById('notebook-panel');
  if (!panel) return;
  if (!isNotebookPanelVisible()) {
    disposeEditors();
    view.rendered = false;
    view.needsRender = true;
    document.getElementById('notebook-toolbar')?.replaceChildren();
    document.getElementById('notebook-cells')?.replaceChildren();
    updateNotebookChrome();
    return;
  }
  updateNotebookChrome();
  if (!force && view.rendered && !view.needsRender) {
    layoutEditors();
    return;
  }
  renderToolbar();
  renderCells();
  view.rendered = true;
  view.needsRender = false;
  scheduleEditorLayout();
}

export function addCell(cellType) {
  const nb = state.currentNotebook;
  if (!nb?.notebook || !stepEditorWritable()) return;
  if (isKernelLocked()) {
    toast(t('notebook.editWhileBusy'), true);
    return;
  }
  const cell = createEmptyCell(nb.notebook, cellType);
  nb.notebook.cells.push(cell);
  if (cellType !== 'code') editingCells.add(cell);
  const host = document.getElementById('notebook-cells');
  if (host && view.rendered) {
    const index = nb.notebook.cells.length - 1;
    host.appendChild(buildCell(cell, index, nb.notebook.cells.length, cellRenderContext()));
    syncCellIndices();
    markNotebookDirty();
    scheduleEditorLayout();
  } else {
    view.needsRender = true;
    markNotebookDirty();
    refreshNotebookPanel();
  }
  focusCell(cell);
}

export function applyDiskContent(update) {
  const nb = state.currentNotebook;
  if (!nb) return;
  nb.externalVersion = null;
  if (update?.exists === false) {
    nb.notebook = null;
    nb.baseline = '';
    nb.dirty = false;
    nb.version = null;
    nb.error = t('notebook.missingFile', { file: nb.name });
  } else {
    nb.version = update?.version ?? nb.version ?? null;
    const parsed = parseNotebook(update?.content ?? '');
    if (!parsed.ok) {
      nb.notebook = null;
      nb.baseline = '';
      nb.error = parsed.error;
    } else {
      nb.notebook = parsed.notebook;
      nb.error = null;
      nb.baseline = serializeNotebook(nb);
    }
    nb.dirty = false;
  }
  editingCells.clear();
  view.needsRender = true;
  refreshNotebookPanel();
}

export async function reloadNotebookFromDisk() {
  const nb = state.currentNotebook;
  const step = currentStepObj();
  if (!nb || !step) return;
  if (stepEditorWritable() && isKernelLocked()) return;
  if (nb.dirty && stepEditorWritable()) {
    const ok = await confirmDialog({
      title: t('notebook.reloadDirtyTitle'),
      body: t('notebook.reloadDirtyBody'),
      confirmText: t('notebook.reload'),
      cancelText: t('dialog.cancel'),
      danger: true,
    });
    if (!ok) return;
  }
  if (stepEditorWritable()) requestKernelShutdown();
  const identity = captureStepIdentity();
  const { tutorialKey, stepId, generation } = identity;
  try {
    const res = await apiJson('/api/steps/check-files', {
      tutorial: tutorialKey,
      step: stepId,
      generation,
      files: [nb.name],
    });
    if (!isSameStepIdentity(identity)) return;
    const update = (res.files || []).find(file => file.name === nb.name);
    if (!update || update.exists === false || typeof update.content !== 'string') {
      throw new Error(t('notebook.missingFile', { file: nb.name }));
    }
    applyDiskContent(update);
    status(t('notebook.reloaded'));
  } catch (error) {
    toast(t('notebook.reloadFailed', { error: errorMessage(error) }), true);
  }
}

export function revealNotebookPanel() {
  const step = currentStepObj();
  if (!step?.notebook_file) return false;
  if (!isPanelVisible('notebook')) togglePanelVisibility('notebook');
  view.needsRender = true;
  refreshNotebookPanel();
  return isPanelVisible('notebook');
}
