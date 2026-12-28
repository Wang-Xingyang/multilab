import { state, TERM_THEME, captureStepIdentity, stepShellInputAllowed, runtimeBusy } from './state.js';
import { toast, status } from './ui.js';
import { t, lookupMessage } from './messages.js';
import { errorMessage } from './errors.js';
import { applyStepCommands } from './panel-layout.js';
import { clearLivePreview, showLivePreviewState } from './preview-controller.js';
import {
  emitNotebookEvent,
  emitSocketClosed,
  emitSocketReconnected,
} from './socket-lifecycle.js';
import { renderReconnectButton } from './runtime-info.js';
import { syncOpenFilesFromDisk } from './editor-tabs.js';
import { renderErrorStateHtml } from './views/stateView.js';
import { TUTORIAL_EVENT_MESSAGE_TYPE } from '../../shared/event-contract.js';

// Callback fired for tutorial-scoped events (WS 'tutorial_event'). Wired by
// app.js for file-tree/open-file sync and preview bridge forwarding.
let tutorialEventCallback = null;
export function setTutorialEventCallback(fn) {
  tutorialEventCallback = typeof fn === 'function' ? fn : null;
}

let wsReconnectedCallback = null;
export function setWsReconnectedCallback(fn) {
  wsReconnectedCallback = typeof fn === 'function' ? fn : null;
}

let terminalResizeObserver = null;
let terminalFitFrame = null;

/** Tell the runtime shell how many columns/rows xterm currently displays. */
export function sendTerminalResize(cols = state.term?.cols, rows = state.term?.rows) {
  const ws = state.ws;
  if (!cols || !rows || !ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ type: 'resize', cols, rows }));
  } catch {
    // Socket closing; the next open/ready event re-sends the current size.
  }
}

/** Fit xterm to its host once the terminal panel is actually laid out. */
function fitTerminalToHost() {
  if (!state.term || !state.fitAddon) return false;
  // During splitter drags xterm is resized once on release: resizing mid-drag
  // can briefly shrink below the prompt width and truncate the active line.
  if (document.body.classList.contains('is-resizing')) return false;
  const wrap = document.getElementById('terminal-wrap');
  const host = document.getElementById('terminal');
  if (!wrap || wrap.getClientRects().length === 0) return false;
  if (!host || host.clientWidth === 0 || host.clientHeight === 0) return false;
  try {
    state.fitAddon.fit();
    return true;
  } catch {
    return false;
  }
}

function scheduleTerminalFit() {
  if (typeof requestAnimationFrame !== 'function') {
    fitTerminalToHost();
    return;
  }
  if (terminalFitFrame !== null) return;
  terminalFitFrame = requestAnimationFrame(() => {
    terminalFitFrame = null;
    fitTerminalToHost();
  });
}

let terminalSyncTimer = null;
function scheduleTerminalFileSync() {
  if (terminalSyncTimer) clearTimeout(terminalSyncTimer);
  terminalSyncTimer = setTimeout(() => {
    terminalSyncTimer = null;
    if (runtimeBusy()) return;
    syncOpenFilesFromDisk();
  }, 350);
}

export function cancelTerminalFileSync() {
  if (terminalSyncTimer) {
    clearTimeout(terminalSyncTimer);
    terminalSyncTimer = null;
  }
}

export function applyTerminalInputGate() {
  if (!state.term) return;
  const allowed = stepShellInputAllowed();
  try {
    state.term.options.disableStdin = !allowed;
  } catch {
    // xterm may not be ready yet
  }
}

function copyTerminalSelection() {
  const term = state.term;
  const text = term?.getSelection?.() || '';
  if (!text) return false;
  const onCopy = (event) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', onCopy);
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed');
    term.clearSelection();
  } catch {
    toast(t('term.copyFailed'), true);
  } finally {
    document.removeEventListener('copy', onCopy);
  }
  return true;
}

function shouldCopyChord(ev) {
  if (ev.altKey || ev.key.toLowerCase() !== 'c') return false;
  if (ev.metaKey && !ev.ctrlKey) return true;
  if (ev.ctrlKey && ev.shiftKey) return true;
  if (ev.ctrlKey && !ev.shiftKey && !ev.metaKey) return state.term?.hasSelection?.();
  return false;
}

function shouldPasteChord(ev) {
  if (ev.altKey || ev.key.toLowerCase() !== 'v') return false;
  if (ev.metaKey && !ev.ctrlKey) return true;
  return Boolean(ev.ctrlKey);
}

function renderTerminalInitError(message) {
  const body = document.querySelector('.terminal-body');
  if (!body) return;
  let overlay = body.querySelector('.terminal-state');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'panel-state-overlay terminal-state error';
    body.appendChild(overlay);
  }
  overlay.innerHTML = renderErrorStateHtml({
    title: t('term.loadFailedTitle'),
    desc: message,
  });
}

export function initTerminal() {
  const host = document.getElementById('terminal');
  if (!host) return;
  if (typeof Terminal === 'undefined') {
    console.error('[MultiLab] xterm Terminal global missing — check /vendor/xterm');
    renderTerminalInitError(t('ws.xtermMissing'));
    return;
  }
  try {
    state.term = new Terminal({
      fontFamily: '"JetBrains Mono","Consolas",monospace',
      fontSize: 13, cursorBlink: true, convertEol: true, theme: TERM_THEME[state.theme],
    });
    state.fitAddon = (typeof FitAddon !== 'undefined') ? new FitAddon.FitAddon() : null;
    if (state.fitAddon) state.term.loadAddon(state.fitAddon);
    if (typeof WebLinksAddon !== 'undefined') {
      state.term.loadAddon(new WebLinksAddon.WebLinksAddon());
    }
    state.term.open(host);
    state.term.onResize(({ cols, rows }) => sendTerminalResize(cols, rows));
    scheduleTerminalFit();
    window.addEventListener('resize', scheduleTerminalFit);
    if (terminalResizeObserver) {
      terminalResizeObserver.disconnect();
      terminalResizeObserver = null;
    }
    if (typeof ResizeObserver !== 'undefined') {
      terminalResizeObserver = new ResizeObserver(scheduleTerminalFit);
      terminalResizeObserver.observe(host);
      const wrap = document.getElementById('terminal-wrap');
      if (wrap) terminalResizeObserver.observe(wrap);
    }
    state.term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      if (shouldCopyChord(ev)) {
        ev.preventDefault();
        copyTerminalSelection();
        return false;
      }
      // Swallow Ctrl+V so xterm does not send ^V / preventDefault the paste event.
      if (shouldPasteChord(ev)) return false;
      return true;
    });
    host.addEventListener('paste', (event) => {
      const text = event.clipboardData?.getData('text/plain') || '';
      event.preventDefault();
      event.stopPropagation();
      if (!text || !stepShellInputAllowed() || !state.term) return;
      state.term.paste(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
    }, true);
    state.term.onData((data) => {
      if (!stepShellInputAllowed()) return;
      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        const identity = captureStepIdentity();
        state.ws.send(JSON.stringify({
          type: 'input',
          data,
          tutorial: identity.tutorialKey,
          step: identity.stepId,
          generation: identity.generation,
        }));
        if (/[\r\n]/.test(data)) scheduleTerminalFileSync();
      }
    });
    applyTerminalInputGate();
  } catch (e) {
    console.error('[MultiLab] terminal init failed:', e);
    state.term = null;
    state.fitAddon = null;
    renderTerminalInitError(errorMessage(e) || t('ws.xtermMissing'));
  }
}

// ========== WebSocket ==========
const WS_RECONNECT_DELAYS = [3000, 5000, 8000, 10000];
const closedSockets = new WeakSet();
let wsReconnectAttempt = 0;
let wsHasOpened = false;

function notifySocketClosed(ws = state.ws) {
  if (ws) {
    if (closedSockets.has(ws)) return;
    closedSockets.add(ws);
  }
  emitSocketClosed();
}

function scheduleWsReconnect() {
  if (state.wsReconnectTimer) {
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = null;
  }
  const delay = WS_RECONNECT_DELAYS[Math.min(wsReconnectAttempt, WS_RECONNECT_DELAYS.length - 1)];
  const firstAttempt = wsReconnectAttempt === 0;
  wsReconnectAttempt += 1;
  const seconds = Math.max(1, Math.round(delay / 1000));
  if (firstAttempt) status(t('ws.disconnected', { seconds }));
  state.wsReconnectTimer = setTimeout(() => {
    state.wsReconnectTimer = null;
    initWS();
  }, delay);
}

// 导出为显式 initWS(), 由 app.js 调用 (不再顶层 connectWS 副作用)。
export function initWS() {
  state.wsForceClose = false;
  if (state.wsReconnectTimer) {
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = null;
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws = ws;
  ws.onopen = () => {
    if (state.ws !== ws) return;
    const reconnected = wsHasOpened;
    wsHasOpened = true;
    wsReconnectAttempt = 0;
    state.commandBusy = false;
    state.shellBusy = false;
    state.shellPhase = null;
    state.sessionEpoch = null;
    state.reconnectNeeded = false;
    applyStepCommands();
    renderReconnectButton();
    sendTerminalResize();
    if (reconnected) {
      emitSocketReconnected();
      wsReconnectedCallback?.();
    }
  };
  ws.onmessage = (e) => {
    if (state.ws !== ws) return;
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'output') { if (state.term) state.term.write(msg.data); }
    else if (msg.type === 'live_preview') {
      showLivePreviewState(msg);
    }
    else if (msg.type === 'notebook_event') {
      emitNotebookEvent(msg);
    }
    else if (msg.type === TUTORIAL_EVENT_MESSAGE_TYPE) {
      const event = msg.event;
      if (!event || typeof event !== 'object') return;
      if (tutorialEventCallback) tutorialEventCallback(event);
    }
    else if (msg.type === 'shell_state') {
      state.shellBusy = Boolean(msg.busy);
      state.shellPhase = msg.busy ? (msg.phase === 'syncing' ? 'syncing' : 'running') : null;
      applyStepCommands();
    }
    else if (msg.type === 'status') {
      if (msg.status === 'connected' && msg.sessionEpoch != null) {
        state.sessionEpoch = msg.sessionEpoch;
      }
      if (msg.status === 'running_command' && msg.commandType === 'preview') return;
      const key = msg.status ? `ws.status.${msg.status}` : '';
      if (key && lookupMessage(key)) status(t(key, { command: msg.command || '' }));
      else if (msg.message) status(msg.message);
    }
    else if (msg.type === 'ready') {
      sendTerminalResize();
    }
    else if (msg.type === 'error') {
      state.commandBusy = false;
      applyStepCommands();
      if (msg.code === 'runtime_replaced') {
        state.reconnectNeeded = true;
        renderReconnectButton();
        status(t('ws.runtimeReplaced'));
        reconnectWS({ reason: t('ws.reconnectReasonRuntimeReplaced') });
        return;
      }
      if (msg.code === 'lab_unconfigured' || msg.code === 'ssh_unconfigured' || msg.code === 'ssh_auth_missing') {
        status(t(state.currentTutorial ? 'lab.readOnlyMode' : 'lab.needConnect'));
        return;
      }
      if (msg.code === 'step_inactive' || msg.code === 'step_stale') return;
      const text = errorMessage(msg);
      toast(text, true);
      if (state.term) state.term.write(`\r\n\x1b[31m${t('ws.errorBanner', { error: text })}\x1b[0m\r\n`);
    }
  };
  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.shellBusy = false;
    state.shellPhase = null;
    applyStepCommands();
    clearLivePreview();
    notifySocketClosed(ws);
    if (state.wsForceClose) return;
    state.reconnectNeeded = true;
    renderReconnectButton();
    scheduleWsReconnect();
  };
}

export function reconnectWS(opts = {}) {
  // Old socket onclose is suppressed below, so publish the close here; the
  // WeakSet guard keeps manual reconnect from emitting a duplicate close.
  notifySocketClosed();
  state.wsForceClose = true;
  wsReconnectAttempt = 0;
  if (state.wsReconnectTimer) {
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = null;
  }
  if (state.ws) {
    try { state.ws.onclose = null; state.ws.close(); } catch {}
  }
  if (opts.reason && state.term) {
    state.term.write(`\r\n\x1b[90m${t('ws.reconnectBanner', { reason: opts.reason })}\x1b[0m\r\n`);
  }
  initWS();
}
