import { state, stepEditorWritable } from './state.js';
import { t } from './messages.js';
import {
  view,
  cellElements,
  kernel,
  isKernelLocked,
} from './notebook-state.js';
import { createOutputBudget, renderOutputs } from './notebook-output.js';

export function cellRenderContext() {
  return {
    writable: stepEditorWritable(),
    locked: isKernelLocked(),
    budget: createOutputBudget(),
    alt: t('notebook.outputImageAlt'),
  };
}

export function cellElementFor(cell) {
  const el = cellElements.get(cell);
  if (el && el.isConnected) return el;
  const cells = state.currentNotebook?.notebook?.cells;
  const index = Array.isArray(cells) ? cells.indexOf(cell) : -1;
  if (index < 0) return null;
  return document.querySelector(`#notebook-cells .nb-cell[data-cell-index="${index}"]`);
}

export function cellElementAt(index) {
  return document.querySelector(`#notebook-cells .nb-cell[data-cell-index="${index}"]`);
}

export function getCellByIndex(index) {
  const cells = state.currentNotebook?.notebook?.cells;
  if (!Array.isArray(cells)) return null;
  return cells[index] || null;
}

export function updateCellGutter(cellEl, cell, index) {
  if (!cellEl || !cell) return;
  const gutter = cellEl.querySelector('.nb-cell-gutter');
  if (!gutter) return;
  const position = gutter.querySelector('.nb-cell-position');
  if (position) {
    position.textContent = `#${index + 1}`;
    position.title = t('notebook.cellPosition');
  }
  const status = gutter.querySelector('.nb-cell-status');
  if (!status) return;
  if (cell.cell_type === 'code') {
    const running = Boolean(kernel.live && kernel.live.cellIndex === index);
    const count = cell.execution_count;
    const hasCount = count !== null && count !== undefined;
    status.textContent = running && !hasCount ? '[*]:' : (hasCount ? `[${count}]:` : '[ ]:');
    status.title = t('notebook.executionCount');
  } else {
    status.textContent = cell.cell_type === 'markdown' ? 'md' : 'raw';
    status.removeAttribute('title');
  }
}

export function setCellRunningState(cellEl, running) {
  if (!cellEl) return;
  cellEl.classList.toggle('is-running', Boolean(running));
  if (running) cellEl.setAttribute('aria-busy', 'true');
  else cellEl.removeAttribute('aria-busy');
}

export function replaceCellOutputs(cellEl, outputs, ctx = cellRenderContext()) {
  if (!cellEl) return;
  const main = cellEl.querySelector('.nb-cell-main');
  if (!main) return;
  for (const existing of [...main.children]) {
    if (existing.classList?.contains('nb-outputs')) existing.remove();
  }
  const host = renderOutputs(outputs, ctx);
  if (host) main.appendChild(host);
}

export function syncCellLockState() {
  const nb = state.currentNotebook;
  const cells = Array.isArray(nb?.notebook?.cells) ? nb.notebook.cells : [];
  if (!cells.length) return;
  const writable = stepEditorWritable();
  const locked = isKernelLocked();
  const editorByCell = new Map(view.editors.map(entry => [entry.cell, entry]));
  cells.forEach((cell, index) => {
    const cellEl = cellElementFor(cell);
    if (!cellEl) return;
    const typeSelect = cellEl.querySelector('select.nb-cell-type');
    if (typeSelect) typeSelect.disabled = locked;
    for (const button of cellEl.querySelectorAll('.nb-cell-actions [data-action]')) {
      const action = button.dataset.action;
      let disabled = locked;
      if (action === 'move-up') disabled = locked || index === 0;
      else if (action === 'move-down') disabled = locked || index === cells.length - 1;
      button.disabled = disabled;
    }
    const textarea = cellEl.querySelector('textarea.nb-code-fallback, textarea.nb-md-source, textarea.nb-raw-source');
    if (textarea) textarea.readOnly = locked || !writable;
    const entry = editorByCell.get(cell);
    if (entry?.editor) {
      const desired = !writable || locked;
      if (entry.readOnly !== desired) {
        try {
          entry.editor.updateOptions({ readOnly: desired });
          entry.readOnly = desired;
        } catch { /* editor disposed */ }
      }
    }
    updateCellGutter(cellEl, cell, index);
  });
}

export function syncCellIndices() {
  const nb = state.currentNotebook;
  const cells = Array.isArray(nb?.notebook?.cells) ? nb.notebook.cells : [];
  cells.forEach((cell, index) => {
    const cellEl = cellElementFor(cell);
    if (cellEl) {
      cellEl.dataset.cellIndex = String(index);
      cellEl.setAttribute('aria-label', t('notebook.cellAria', { index: index + 1 }));
    }
  });
  syncCellLockState();
}
