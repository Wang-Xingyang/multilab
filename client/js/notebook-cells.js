import { state, currentStepObj, stepEditorWritable } from './state.js';
import { t } from './messages.js';
import { toast } from './ui.js';
import { markdownToSafeHtml, applyTutorialDomRewrites } from './content-renderer.js';
import { renderErrorStateHtml } from './views/stateView.js';
import { cellSourceText } from '../../shared/notebook.js';
import {
  view,
  cellElements,
  editingCells,
  kernel,
  isKernelBusy,
  isKernelLocked,
} from './notebook-state.js';
import { runNotebookCell } from './notebook-kernel.js';
import { createOutputBudget, renderOutputs } from './notebook-output.js';
import {
  disposeEditors,
  disposeCellEditors,
  scheduleEditorLayout,
  createCodeEditor,
} from './notebook-editors.js';
import { updateNotebookChrome, renderToolbar, makeToolbarButton } from './notebook-chrome.js';
import {
  cellRenderContext,
  cellElementFor,
  syncCellIndices,
  setCellRunningState,
  updateCellGutter,
} from './notebook-cell-dom.js';

function markDirtyFromEdit() {
  const nb = state.currentNotebook;
  if (!nb || nb.error) return;
  if (nb.dirty) return;
  nb.dirty = true;
  updateNotebookChrome();
  renderToolbar();
}

export function markNotebookDirty() {
  const nb = state.currentNotebook;
  if (!nb || nb.error) return;
  nb.dirty = true;
  updateNotebookChrome();
  renderToolbar();
}

function renderMarkdownInto(container, source) {
  container.innerHTML = markdownToSafeHtml(String(source || ''));
  applyTutorialDomRewrites(container, {});
}

function buildCellActions(cell, index, total, ctx) {
  const row = document.createElement('div');
  row.className = 'nb-cell-actions';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', t('notebook.cellActions'));
  const locked = Boolean(ctx.locked);

  const typeSelect = document.createElement('select');
  typeSelect.className = 'nb-cell-type';
  typeSelect.title = t('notebook.cellType');
  typeSelect.setAttribute('aria-label', t('notebook.cellType'));
  typeSelect.disabled = locked;
  for (const [value, key] of [
    ['code', 'notebook.typeCode'],
    ['markdown', 'notebook.typeMarkdown'],
    ['raw', 'notebook.typeRaw'],
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = t(key);
    typeSelect.appendChild(option);
  }
  typeSelect.value = cell.cell_type;
  typeSelect.addEventListener('change', () => convertCell(cell, typeSelect.value));
  row.appendChild(typeSelect);

  if (cell.cell_type === 'code') {
    row.appendChild(makeToolbarButton({
      label: t('notebook.runCellLabel'),
      title: t('notebook.runCellTitle'),
      action: 'run-cell',
      disabled: locked,
      onClick: () => runNotebookCell(cell),
    }));
  }

  if (cell.cell_type === 'markdown' || cell.cell_type === 'raw') {
    const editing = editingCells.has(cell);
    row.appendChild(makeToolbarButton({
      label: t(editing ? 'notebook.doneEditing' : 'notebook.editCell'),
      title: t(editing ? 'notebook.doneEditing' : 'notebook.editCell'),
      action: 'toggle-edit',
      disabled: locked,
      onClick: () => {
        if (locked) return;
        const nextEditing = !editingCells.has(cell);
        if (nextEditing) editingCells.add(cell);
        else editingCells.delete(cell);
        const nextEl = rebuildCellElement(cell);
        if (nextEditing) nextEl?.querySelector('textarea')?.focus();
        else nextEl?.querySelector('[data-action="toggle-edit"]')?.focus();
      },
    }));
  }
  row.appendChild(makeToolbarButton({
    label: '↑',
    title: t('notebook.moveUp'),
    action: 'move-up',
    disabled: locked || index === 0,
    onClick: () => moveCell(cell, -1),
  }));
  row.appendChild(makeToolbarButton({
    label: '↓',
    title: t('notebook.moveDown'),
    action: 'move-down',
    disabled: locked || index === total - 1,
    onClick: () => moveCell(cell, 1),
  }));
  row.appendChild(makeToolbarButton({
    label: '×',
    title: t('notebook.deleteCell'),
    action: 'delete-cell',
    disabled: locked,
    onClick: () => deleteCell(cell),
  }));
  return row;
}

export function buildCell(cell, index, total, ctx) {
  const cellEl = document.createElement('div');
  cellEl.className = 'nb-cell';
  cellEl.dataset.cellType = cell.cell_type;
  cellEl.dataset.cellIndex = String(index);
  cellEl.setAttribute('role', 'listitem');
  cellEl.setAttribute('aria-label', t('notebook.cellAria', { index: index + 1 }));
  setCellRunningState(cellEl, Boolean(kernel.live && kernel.live.cellIndex === index));

  const gutter = document.createElement('div');
  gutter.className = 'nb-cell-gutter';
  const position = document.createElement('span');
  position.className = 'nb-cell-position';
  gutter.appendChild(position);
  const status = document.createElement('span');
  status.className = 'nb-cell-status';
  gutter.appendChild(status);
  cellEl.appendChild(gutter);
  updateCellGutter(cellEl, cell, index);
  cellElements.set(cell, cellEl);

  const main = document.createElement('div');
  main.className = 'nb-cell-main';
  if (ctx.writable) main.appendChild(buildCellActions(cell, index, total, ctx));

  if (cell.cell_type === 'code') {
    const source = cellSourceText(cell);
    if (ctx.writable) {
      if (hasMonaco()) {
        const editorHost = document.createElement('div');
        editorHost.className = 'nb-code-editor';
        main.appendChild(editorHost);
        createCodeEditor(editorHost, cell, { onChange: markDirtyFromEdit });
      } else {
        const textarea = document.createElement('textarea');
        textarea.className = 'nb-code-fallback';
        textarea.spellcheck = false;
        textarea.readOnly = Boolean(ctx.locked);
        textarea.value = source;
        textarea.setAttribute('aria-label', t('notebook.typeCode'));
        textarea.addEventListener('input', () => {
          if (isKernelBusy()) return;
          cell.source = textarea.value;
          markDirtyFromEdit();
        });
        main.appendChild(textarea);
      }
    } else {
      const pre = document.createElement('pre');
      pre.className = 'nb-code-static';
      pre.textContent = source || t('notebook.emptyCode');
      main.appendChild(pre);
    }
    const outputs = renderOutputs(cell.outputs, ctx);
    if (outputs) main.appendChild(outputs);
  } else if (cell.cell_type === 'markdown') {
    if (ctx.writable && editingCells.has(cell)) {
      const textarea = document.createElement('textarea');
      textarea.className = 'nb-md-source';
      textarea.spellcheck = false;
      textarea.readOnly = Boolean(ctx.locked);
      textarea.value = cellSourceText(cell);
      textarea.setAttribute('aria-label', t('notebook.typeMarkdown'));
      textarea.addEventListener('input', () => {
        if (isKernelBusy()) return;
        cell.source = textarea.value;
        markDirtyFromEdit();
      });
      main.appendChild(textarea);
    } else {
      const rendered = document.createElement('div');
      rendered.className = 'nb-md-rendered';
      renderMarkdownInto(rendered, cellSourceText(cell));
      main.appendChild(rendered);
    }
  } else {
    const source = cellSourceText(cell);
    if (ctx.writable && editingCells.has(cell)) {
      const textarea = document.createElement('textarea');
      textarea.className = 'nb-raw-source';
      textarea.spellcheck = false;
      textarea.readOnly = Boolean(ctx.locked);
      textarea.value = source;
      textarea.setAttribute('aria-label', t('notebook.typeRaw'));
      textarea.addEventListener('input', () => {
        if (isKernelBusy()) return;
        cell.source = textarea.value;
        markDirtyFromEdit();
      });
      main.appendChild(textarea);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'nb-raw-static';
      pre.textContent = source;
      main.appendChild(pre);
    }
  }

  cellEl.appendChild(main);
  return cellEl;
}

function hasMonaco() {
  return Boolean(globalThis.monaco?.editor?.create);
}

export function renderCells() {
  const host = document.getElementById('notebook-cells');
  if (!host) return;
  disposeEditors();
  host.replaceChildren();
  host.setAttribute('role', 'list');
  host.setAttribute('aria-label', t('notebook.cellsAria'));
  const nb = state.currentNotebook;
  if (!nb) {
    const empty = document.createElement('div');
    empty.className = 'nb-empty';
    empty.textContent = t('notebook.empty');
    host.appendChild(empty);
    return;
  }
  if (nb.error || !nb.notebook) {
    const empty = document.createElement('div');
    empty.className = 'nb-empty';
    empty.innerHTML = renderErrorStateHtml({
      title: t('notebook.loadFailedTitle'),
      desc: t('notebook.loadFailedHint'),
      detail: nb.error || '',
    });
    host.appendChild(empty);
    return;
  }
  const step = currentStepObj();
  if (!step || step.notebook_file !== nb.name) {
    const empty = document.createElement('div');
    empty.className = 'nb-empty';
    empty.textContent = t('notebook.empty');
    host.appendChild(empty);
    return;
  }
  const ctx = {
    writable: stepEditorWritable(),
    locked: isKernelLocked(),
    budget: createOutputBudget(),
    alt: t('notebook.outputImageAlt'),
  };
  const cells = Array.isArray(nb.notebook.cells) ? nb.notebook.cells : [];
  cells.forEach((cell, index) => {
    host.appendChild(buildCell(cell, index, cells.length, ctx));
  });
}

function rebuildCellElement(cell) {
  const nb = state.currentNotebook;
  const cells = Array.isArray(nb?.notebook?.cells) ? nb.notebook.cells : null;
  if (!cells) return null;
  const index = cells.indexOf(cell);
  if (index < 0) return null;
  const oldEl = cellElements.get(cell);
  disposeCellEditors(cell);
  const nextEl = buildCell(cell, index, cells.length, cellRenderContext());
  if (oldEl && oldEl.isConnected) oldEl.replaceWith(nextEl);
  else document.getElementById('notebook-cells')?.appendChild(nextEl);
  syncCellIndices();
  updateNotebookChrome();
  renderToolbar();
  scheduleEditorLayout();
  return nextEl;
}

export function focusCell(cell) {
  const nb = state.currentNotebook;
  if (!nb?.notebook) return;
  const index = nb.notebook.cells.indexOf(cell);
  if (index < 0) return;
  const cellEl = cellElementFor(cell);
  cellEl?.scrollIntoView({ block: 'nearest' });
  const editorEntry = view.editors.find(item => item.cell === cell);
  if (editorEntry) {
    editorEntry.editor.focus();
    return;
  }
  cellEl?.querySelector('textarea')?.focus();
}

function deleteCell(cell) {
  const nb = state.currentNotebook;
  if (!nb?.notebook || !stepEditorWritable()) return;
  if (isKernelLocked()) {
    toast(t('notebook.editWhileBusy'), true);
    return;
  }
  const cells = nb.notebook.cells;
  const index = cells.indexOf(cell);
  if (index < 0) return;
  const oldEl = cellElementFor(cell);
  const hadFocus = Boolean(oldEl && document.activeElement && oldEl.contains(document.activeElement));
  disposeCellEditors(cell);
  cells.splice(index, 1);
  editingCells.delete(cell);
  oldEl?.remove();
  syncCellIndices();
  markNotebookDirty();
  if (hadFocus && cells.length) focusCell(cells[Math.min(index, cells.length - 1)]);
}

function moveCell(cell, delta) {
  const nb = state.currentNotebook;
  if (!nb?.notebook || !stepEditorWritable()) return;
  if (isKernelLocked()) {
    toast(t('notebook.editWhileBusy'), true);
    return;
  }
  const cells = nb.notebook.cells;
  const index = cells.indexOf(cell);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= cells.length) return;
  const oldEl = cellElementFor(cell);
  const hadFocus = Boolean(oldEl && document.activeElement && oldEl.contains(document.activeElement));
  const [item] = cells.splice(index, 1);
  cells.splice(target, 0, item);
  const host = document.getElementById('notebook-cells');
  if (host) {
    for (const cellItem of cells) {
      const el = cellElements.get(cellItem);
      if (el?.isConnected) host.appendChild(el);
    }
  }
  syncCellIndices();
  markNotebookDirty();
  scheduleEditorLayout();
  if (hadFocus) focusCell(cell);
}

function convertCell(cell, nextType) {
  const nb = state.currentNotebook;
  if (!nb?.notebook || !stepEditorWritable()) return;
  if (isKernelLocked()) {
    toast(t('notebook.editWhileBusy'), true);
    return;
  }
  if (!['code', 'markdown', 'raw'].includes(nextType) || cell.cell_type === nextType) return;
  const source = cellSourceText(cell);
  cell.cell_type = nextType;
  cell.source = source;
  if (nextType === 'code') {
    if (!Array.isArray(cell.outputs)) cell.outputs = [];
    if (cell.execution_count === undefined) cell.execution_count = null;
  } else {
    delete cell.outputs;
    delete cell.execution_count;
  }
  editingCells.delete(cell);
  markNotebookDirty();
  rebuildCellElement(cell);
}
