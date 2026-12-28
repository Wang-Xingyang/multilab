import { state } from './state.js';
import { applyStepCommands } from './panel-layout.js';

export const view = {
  initialized: false,
  rendered: false,
  needsRender: true,
  editors: [],
};

export const cellElements = new WeakMap();
export const editingCells = new Set();

export const kernel = {
  status: 'idle',
  activeRun: null,
  live: null,
  restarting: false,
  pendingRun: false,
  needsCountReset: false,
  requestSeq: 0,
  autoSave: Promise.resolve(),
};

export function isKernelBusy() {
  return Boolean(kernel.activeRun);
}

export function isKernelLocked() {
  return isKernelBusy() || kernel.restarting || kernel.pendingRun;
}

export function newRequestId(prefix = 'nb') {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch { /* fall through */ }
  kernel.requestSeq += 1;
  return `${prefix}-${Date.now()}-${kernel.requestSeq}`;
}

export function setNotebookBusy(busy) {
  const next = Boolean(busy);
  if (state.notebookBusy === next) return;
  state.notebookBusy = next;
  applyStepCommands();
}

export function resetClientKernelState(status = 'idle') {
  kernel.status = status;
  kernel.activeRun = null;
  kernel.live = null;
  kernel.restarting = false;
  kernel.pendingRun = false;
  kernel.needsCountReset = true;
  setNotebookBusy(false);
}
