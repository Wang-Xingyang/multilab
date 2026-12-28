import { state, stepEditorWritable } from './state.js';
import { t } from './messages.js';
import {
  kernel,
  isKernelBusy,
  isKernelLocked,
} from './notebook-state.js';
import { syncCellLockState } from './notebook-cell-dom.js';

const KERNEL_STATUS_COPY = {
  idle: 'notebook.kernelIdle',
  starting: 'notebook.kernelStarting',
  busy: 'notebook.kernelBusy',
  restarting: 'notebook.kernelRestarting',
  dead: 'notebook.kernelDead',
};

export function updateKernelChrome() {
  const el = document.getElementById('notebook-kernel-status');
  if (!el) return;
  const nb = state.currentNotebook;
  if (!nb || nb.error || !nb.notebook || !stepEditorWritable()) {
    el.hidden = true;
    el.textContent = '';
    el.title = '';
    el.className = 'notebook-kernel-status';
    return;
  }
  const status = kernel.restarting ? 'restarting' : kernel.status;
  el.hidden = false;
  el.textContent = t(KERNEL_STATUS_COPY[status] || KERNEL_STATUS_COPY.idle);
  el.title = t('notebook.kernelStatusTitle');
  el.className = `notebook-kernel-status${status === 'busy' || status === 'starting' ? ' is-busy' : ''}${status === 'dead' ? ' is-dead' : ''}`;
}

export function updateNotebookChrome() {
  const nb = state.currentNotebook;
  const fileEl = document.getElementById('notebook-head-file');
  const badge = document.getElementById('notebook-head-badge');
  if (fileEl) fileEl.textContent = nb?.name || '';
  updateKernelChrome();
  if (!badge) return;
  if (!nb) {
    badge.hidden = true;
    badge.className = 'notebook-head-badge';
    badge.textContent = '';
    badge.title = '';
    return;
  }
  badge.hidden = false;
  if (!stepEditorWritable()) {
    badge.textContent = t('notebook.readOnly');
    badge.title = t('notebook.readOnlyTitle');
    badge.className = 'notebook-head-badge';
    return;
  }
  if (nb.dirty) {
    badge.textContent = t('notebook.dirty');
    badge.title = t('notebook.dirtyTitle');
    badge.className = 'notebook-head-badge is-dirty';
    return;
  }
  badge.textContent = '';
  badge.title = '';
  badge.className = 'notebook-head-badge';
  badge.hidden = true;
}

export function makeToolbarButton({ label, title, action, primary = false, disabled = false, onClick }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `notebook-btn${primary ? ' primary' : ''}`;
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.dataset.action = action;
  button.disabled = Boolean(disabled);
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

export function updateKernelStateUi() {
  updateNotebookChrome();
  renderToolbar();
  syncCellLockState();
}

function notebookCodeCells() {
  const cells = state.currentNotebook?.notebook?.cells;
  if (!Array.isArray(cells)) return [];
  return cells.filter(cell => cell?.cell_type === 'code');
}

export function renderToolbar() {
  const host = document.getElementById('notebook-toolbar');
  if (!host) return;
  host.replaceChildren();
  const nb = state.currentNotebook;
  if (!nb || nb.error || !nb.notebook) return;
  const writable = stepEditorWritable();
  const busy = isKernelBusy();
  const locked = isKernelLocked();
  const hasCode = notebookCodeCells().length > 0;
  if (writable) {
    host.appendChild(makeToolbarButton({
      label: t('notebook.addCodeLabel'),
      title: t('notebook.addCode'),
      action: 'add-code',
      disabled: locked,
    }));
    host.appendChild(makeToolbarButton({
      label: t('notebook.addMarkdownLabel'),
      title: t('notebook.addMarkdown'),
      action: 'add-markdown',
      disabled: locked,
    }));
    host.appendChild(makeToolbarButton({
      label: t('notebook.runAll'),
      title: t('notebook.runAllTitle'),
      action: 'run-all',
      disabled: locked || !hasCode,
    }));
    host.appendChild(makeToolbarButton({
      label: t('notebook.interrupt'),
      title: t('notebook.interruptTitle'),
      action: 'interrupt',
      disabled: !busy,
    }));
    host.appendChild(makeToolbarButton({
      label: t('notebook.restartKernel'),
      title: t('notebook.restartKernelTitle'),
      action: 'restart-kernel',
      disabled: locked,
    }));
    const spacer = document.createElement('span');
    spacer.className = 'notebook-toolbar-spacer';
    host.appendChild(spacer);
    host.appendChild(makeToolbarButton({
      label: t('notebook.save'),
      title: t('notebook.saveTitle'),
      action: 'save',
      primary: true,
      disabled: !nb.dirty,
    }));
  }
  host.appendChild(makeToolbarButton({
    label: t('notebook.reload'),
    title: t('notebook.reloadTitle'),
    action: 'reload',
    disabled: writable && locked,
  }));
}
