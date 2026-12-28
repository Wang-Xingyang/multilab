import { state, currentStepObj, captureStepIdentity, isSameStepIdentity, stepEditorWritable, runtimeBusy } from './state.js';
import { t } from './messages.js';
import { status, toast } from './ui.js';
import { errorMessage } from './errors.js';
import { cellSourceText } from '../../shared/notebook.js';
import {
  kernel,
  isKernelBusy,
  isKernelLocked,
  newRequestId,
  setNotebookBusy,
  resetClientKernelState,
} from './notebook-state.js';
import { saveCurrentStepFromNotebook } from './notebook-host.js';
import {
  createOutputBudget,
  outputNotice,
  renderSingleOutput,
  stripAnsi,
} from './notebook-output.js';
import {
  updateKernelChrome,
  updateNotebookChrome,
  updateKernelStateUi,
} from './notebook-chrome.js';
import {
  cellElementFor,
  cellElementAt,
  getCellByIndex,
  replaceCellOutputs,
  setCellRunningState,
  updateCellGutter,
} from './notebook-cell-dom.js';

function liveOutputHost(cellIndex, { create = true } = {}) {
  const live = kernel.live;
  if (live && live.cellIndex === cellIndex && live.host?.isConnected) return live.host;
  const main = cellElementAt(cellIndex)?.querySelector('.nb-cell-main');
  if (!main) return null;
  let host = main.querySelector('.nb-live-outputs');
  if (!host && create) {
    host = document.createElement('div');
    host.className = 'nb-outputs nb-live-outputs';
    main.appendChild(host);
  }
  if (host && live && live.cellIndex === cellIndex) live.host = host;
  return host;
}

function createLiveState(requestId, cellIndex) {
  return {
    requestId,
    cellIndex,
    lastStreamName: null,
    lastStreamPre: null,
    host: null,
    pending: [],
    flushHandle: null,
    flushKind: null,
    flushScheduled: false,
  };
}

function cancelLiveFlush(live) {
  if (!live) return;
  if (live.flushHandle != null) {
    if (live.flushKind === 'raf' && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(live.flushHandle);
    } else if (live.flushKind === 'timeout') {
      clearTimeout(live.flushHandle);
    }
  }
  live.flushHandle = null;
  live.flushKind = null;
  live.flushScheduled = false;
}

function discardLivePending(live) {
  if (!live) return;
  cancelLiveFlush(live);
  live.pending.length = 0;
}

function flushLivePending(live = kernel.live) {
  if (!live) return;
  cancelLiveFlush(live);
  if (!live.pending.length) return;
  const chunks = live.pending.splice(0);
  const host = liveOutputHost(live.cellIndex);
  if (!host) return;
  live.host = host;
  for (const chunk of chunks) {
    if (chunk.text) {
      if (!live.lastStreamPre || live.lastStreamName !== chunk.name || live.lastStreamPre.parentElement !== host) {
        const pre = document.createElement('pre');
        pre.className = `nb-output-stream${chunk.name === 'stderr' ? ' nb-output-stderr' : ''}`;
        pre.appendChild(document.createTextNode(chunk.text));
        host.appendChild(pre);
        live.lastStreamPre = pre;
        live.lastStreamName = chunk.name;
      } else {
        live.lastStreamPre.appendChild(document.createTextNode(chunk.text));
      }
    }
    if (chunk.truncated && !host.querySelector('.nb-output-notice')) {
      host.appendChild(outputNotice(t('notebook.outputTruncated')));
    }
  }
}

function appendLiveStream(cellIndex, name, text, truncated) {
  const live = kernel.live;
  if (!live || live.cellIndex !== cellIndex) return;
  const clean = stripAnsi(text);
  if (!clean && !truncated) return;
  live.pending.push({ name, text: clean, truncated: Boolean(truncated) });
  if (live.flushScheduled) return;
  live.flushScheduled = true;
  if (typeof requestAnimationFrame === 'function') {
    live.flushKind = 'raf';
    live.flushHandle = requestAnimationFrame(() => {
      live.flushHandle = null;
      live.flushKind = null;
      flushLivePending(live);
    });
  } else {
    live.flushKind = 'timeout';
    live.flushHandle = setTimeout(() => {
      live.flushHandle = null;
      live.flushKind = null;
      flushLivePending(live);
    }, 0);
  }
}

function appendLiveDisplay(cellIndex, output) {
  const live = kernel.live;
  if (!live || live.cellIndex !== cellIndex) return;
  flushLivePending(live);
  const host = liveOutputHost(cellIndex);
  if (!host) return;
  const row = renderSingleOutput(output, createOutputBudget(), {
    alt: t('notebook.outputImageAlt'),
  });
  if (!row) return;
  host.appendChild(row);
  live.lastStreamPre = null;
  live.lastStreamName = null;
}

function clearLiveOutputs(cellIndex) {
  const live = kernel.live;
  if (live) {
    discardLivePending(live);
    live.lastStreamPre = null;
    live.lastStreamName = null;
  }
  const host = liveOutputHost(cellIndex, { create: false });
  if (host) host.replaceChildren();
}

function detachLiveCell(live) {
  if (!live) return;
  discardLivePending(live);
  const cellEl = cellElementAt(live.cellIndex);
  const cell = getCellByIndex(live.cellIndex);
  if (!cellEl) return;
  setCellRunningState(cellEl, false);
  if (cell?.cell_type === 'code') {
    replaceCellOutputs(cellEl, cell.outputs || []);
    updateCellGutter(cellEl, cell, live.cellIndex);
  } else {
    cellEl.querySelectorAll('.nb-outputs').forEach(node => node.remove());
  }
}

function clearExecutionCountsForFreshSession() {
  const nb = state.currentNotebook;
  const cells = Array.isArray(nb?.notebook?.cells) ? nb.notebook.cells : [];
  let changed = false;
  cells.forEach((cell, index) => {
    if (!cell || cell.cell_type !== 'code') return;
    if (cell.execution_count === null || cell.execution_count === undefined) return;
    cell.execution_count = null;
    changed = true;
    const cellEl = cellElementFor(cell);
    if (cellEl) updateCellGutter(cellEl, cell, index);
  });
  if (!changed) return;
  nb.dirty = true;
  updateNotebookChrome();
}

function queueNotebookAutoSave() {
  const identity = captureStepIdentity();
  kernel.autoSave = kernel.autoSave.then(async () => {
    if (!isSameStepIdentity(identity)) return;
    if (!stepEditorWritable()) return;
    try {
      await saveCurrentStepFromNotebook({ silent: true });
    } catch (error) {
      toast(t('notebook.runSaveFailed', { error: errorMessage(error) }), true);
    }
  }).catch(() => {});
  return kernel.autoSave;
}

function wsIsOpen() {
  return Boolean(state.ws && state.ws.readyState === WebSocket.OPEN);
}

function sendNotebookSocketMessage(payload) {
  if (!wsIsOpen()) return false;
  try {
    state.ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

async function runNotebookCells(selection) {
  const nb = state.currentNotebook;
  const step = currentStepObj();
  if (!nb || nb.error || !nb.notebook || !step) return;
  if (!stepEditorWritable()) return;
  if (runtimeBusy()) return;
  if (isKernelLocked()) {
    if (isKernelBusy()) toast(t('notebook.editWhileBusy'), true);
    return;
  }
  if (!wsIsOpen()) {
    toast(t('notebook.wsDisconnected'), true);
    return;
  }
  const identity = captureStepIdentity();
  const { tutorialKey, stepId } = identity;
  kernel.pendingRun = true;
  try {
    try { await kernel.autoSave; } catch { /* previous save failure already surfaced */ }
    if (!isSameStepIdentity(identity)) return;
    try {
      await saveCurrentStepFromNotebook({ silent: true });
    } catch (error) {
      toast(t('notebook.runSaveFailed', { error: errorMessage(error) }), true);
      return;
    }
    if (!isSameStepIdentity(identity)) return;
    if (!wsIsOpen()) {
      toast(t('notebook.wsDisconnected'), true);
      return;
    }
    if (isKernelBusy() || kernel.restarting) return;
    const cells = [];
    if (selection?.all) {
      nb.notebook.cells.forEach((cell, index) => {
        if (cell?.cell_type === 'code') cells.push({ index, source: cellSourceText(cell) });
      });
    } else if (selection?.cell) {
      const index = nb.notebook.cells.indexOf(selection.cell);
      if (index >= 0 && selection.cell.cell_type === 'code') {
        cells.push({ index, source: cellSourceText(selection.cell) });
      }
    }
    if (!cells.length) {
      toast(t('notebook.noCodeCells'), true);
      return;
    }
    const requestId = newRequestId('run');
    kernel.pendingRun = false;
    kernel.activeRun = {
      requestId,
      identity,
    };
    kernel.live = null;
    kernel.status = 'starting';
    kernel.restarting = false;
    setNotebookBusy(true);
    updateKernelStateUi();
    const sent = sendNotebookSocketMessage({
      type: 'notebook_execute',
      requestId,
      tutorial: tutorialKey,
      step: stepId,
      generation: identity.generation,
      cells,
    });
    if (!sent) {
      resetClientKernelState('idle');
      updateKernelStateUi();
      toast(t('notebook.wsDisconnected'), true);
    }
  } finally {
    kernel.pendingRun = false;
  }
}

export function runNotebookCell(cell) {
  return runNotebookCells({ cell });
}

export function runNotebookAll() {
  return runNotebookCells({ all: true });
}

export function interruptNotebookRun() {
  if (!isKernelBusy()) return;
  if (!currentStepObj() || !wsIsOpen()) return;
  const identity = captureStepIdentity();
  const sent = sendNotebookSocketMessage({
    type: 'notebook_interrupt',
    requestId: kernel.activeRun?.requestId || null,
    tutorial: identity.tutorialKey,
    step: identity.stepId,
    generation: identity.generation,
  });
  if (!sent) {
    resetClientKernelState('idle');
    updateKernelStateUi();
  }
}

export function restartNotebookKernel() {
  const nb = state.currentNotebook;
  const step = currentStepObj();
  if (!nb || nb.error || !nb.notebook || !step || !stepEditorWritable()) return;
  if (runtimeBusy()) return;
  if (isKernelLocked()) return;
  if (!wsIsOpen()) {
    toast(t('notebook.wsDisconnected'), true);
    return;
  }
  kernel.restarting = true;
  kernel.status = 'restarting';
  updateKernelStateUi();
  const identity = captureStepIdentity();
  const sent = sendNotebookSocketMessage({
    type: 'notebook_restart',
    requestId: newRequestId('restart'),
    tutorial: identity.tutorialKey,
    step: identity.stepId,
    generation: identity.generation,
  });
  if (sent) {
    kernel.needsCountReset = true;
  } else {
    kernel.restarting = false;
    kernel.status = 'idle';
    updateKernelStateUi();
    toast(t('notebook.wsDisconnected'), true);
  }
}

export function requestKernelShutdown() {
  const identity = captureStepIdentity();
  if (identity.stepId && state.currentNotebook?.name && wsIsOpen()) {
    sendNotebookSocketMessage({
      type: 'notebook_shutdown',
      requestId: newRequestId('shutdown'),
      tutorial: identity.tutorialKey,
      step: identity.stepId,
      generation: identity.generation,
    });
  }
  resetClientKernelState('idle');
  if (state.currentNotebook?.notebook) updateKernelStateUi();
  else updateNotebookChrome();
}

export function handleNotebookEvent(msg) {
  if (!msg || msg.type !== 'notebook_event') return;
  const event = msg.event;
  const run = kernel.activeRun;
  const sameRun = Boolean(run && msg.requestId && msg.requestId === run.requestId);
  const currentContext = Boolean(
    sameRun && isSameStepIdentity(run.identity)
  );

  if (event === 'kernel_status') {
    const nextStatus = msg.status || 'idle';
    if (nextStatus === 'dead') kernel.needsCountReset = true;
    if (kernel.restarting) {
      if (nextStatus === 'restarting' || nextStatus === 'starting' || nextStatus === 'busy') {
        kernel.status = nextStatus;
        updateKernelChrome();
      } else if (nextStatus === 'idle') {
        kernel.restarting = false;
        kernel.status = 'idle';
        updateKernelStateUi();
        status(t('notebook.restarted'));
      } else if (nextStatus === 'dead') {
        kernel.restarting = false;
        kernel.status = 'dead';
        updateKernelStateUi();
      }
    } else {
      kernel.status = nextStatus === 'idle' && isKernelBusy() ? 'busy' : nextStatus;
      updateKernelChrome();
    }
    return;
  }

  if (event === 'error') {
    if (msg.requestId && run && msg.requestId !== run.requestId) return;
    if (msg.requestId && !run && !kernel.restarting) return;
    const text = errorMessage({ code: msg.code, message: msg.message });
    if (kernel.restarting && !run) {
      kernel.restarting = false;
      kernel.status = msg.code === 'notebook_kernel_unavailable' || msg.code === 'notebook_kernel_dead'
        ? 'dead'
        : 'idle';
      updateKernelStateUi();
      toast(t('notebook.restartFailed', { error: text }), true);
    } else {
      toast(text, true);
    }
    return;
  }

  if (event === 'job_done') {
    if (run && msg.requestId && msg.requestId !== run.requestId) return;
    const jobStatus = msg.status || 'ok';
    if (kernel.live) detachLiveCell(kernel.live);
    kernel.activeRun = null;
    kernel.live = null;
    kernel.status = jobStatus === 'error' && kernel.status === 'dead' ? 'dead' : 'idle';
    setNotebookBusy(false);
    updateKernelStateUi();
    // Saves are rejected while the server-side notebook gate is held; persist
    // the completed cell outputs only after job_done releases it.
    queueNotebookAutoSave();
    if (jobStatus === 'interrupted') status(t('notebook.interrupted'));
    return;
  }

  if (!run || !sameRun || !currentContext) return;

  if (event === 'cell_started') {
    const cell = getCellByIndex(msg.cellIndex);
    if (!cell || cell.cell_type !== 'code') return;
    if (kernel.needsCountReset) {
      kernel.needsCountReset = false;
      clearExecutionCountsForFreshSession();
    }
    if (kernel.live) detachLiveCell(kernel.live);
    kernel.live = createLiveState(run.requestId, msg.cellIndex);
    cell.outputs = [];
    cell.execution_count = null;
    if (state.currentNotebook) state.currentNotebook.dirty = true;
    const cellEl = cellElementFor(cell);
    if (cellEl) {
      setCellRunningState(cellEl, true);
      replaceCellOutputs(cellEl, []);
      const main = cellEl.querySelector('.nb-cell-main');
      if (main) {
        const host = document.createElement('div');
        host.className = 'nb-outputs nb-live-outputs';
        main.appendChild(host);
        kernel.live.host = host;
      }
      updateCellGutter(cellEl, cell, msg.cellIndex);
    }
    updateNotebookChrome();
    return;
  }

  if (event === 'execute_input') {
    const cell = getCellByIndex(msg.cellIndex);
    if (cell?.cell_type !== 'code') return;
    cell.execution_count = msg.executionCount ?? null;
    const cellEl = cellElementFor(cell);
    if (cellEl) updateCellGutter(cellEl, cell, msg.cellIndex);
    return;
  }

  if (event === 'stream') {
    appendLiveStream(msg.cellIndex, msg.name, msg.text, msg.truncated);
    return;
  }

  if (event === 'display') {
    appendLiveDisplay(msg.cellIndex, msg.output);
    return;
  }

  if (event === 'clear_output') {
    clearLiveOutputs(msg.cellIndex);
    return;
  }

  if (event === 'cell_done') {
    const cell = getCellByIndex(msg.cellIndex);
    if (kernel.live) discardLivePending(kernel.live);
    if (cell) {
      cell.outputs = Array.isArray(msg.outputs) ? msg.outputs : [];
      cell.execution_count = msg.executionCount ?? null;
      if (state.currentNotebook) state.currentNotebook.dirty = true;
      const cellEl = cellElementFor(cell);
      if (cellEl) {
        setCellRunningState(cellEl, false);
        replaceCellOutputs(cellEl, cell.outputs);
        kernel.live = null;
        updateCellGutter(cellEl, cell, msg.cellIndex);
      }
    }
    kernel.live = null;
    updateNotebookChrome();
  }
}

export function resetNotebookKernelSession({ notifyDisconnect = false } = {}) {
  const hadRun = Boolean(kernel.activeRun);
  if (kernel.live) detachLiveCell(kernel.live);
  resetClientKernelState('idle');
  if (!notifyDisconnect) return;
  if (!state.currentNotebook?.notebook) return;
  updateKernelStateUi();
  if (hadRun) toast(t('notebook.disconnectedWhileRunning'), true);
}

export function handleNotebookSocketClosed() {
  resetNotebookKernelSession({ notifyDisconnect: true });
}
