/**
 * Random long-sequence user behavior tests with runtime trace analysis.
 *
 * Each seed drives a real browser through ~100 random UI actions against an
 * isolated in-process server: step/tutorial switches, lab machine switches
 * (local / simulated SSH / offline), language reloads, theme/panel/topology
 * changes, edits/saves/resets/solutions, commands, previews, notebook
 * operations, dev runtime settings and impatient interactions. The runtime
 * trace is captured between actions and analyzed for calls that host-only UI
 * actions must not make, plus redundant call patterns that indicate
 * architectural coupling or missing idempotency.
 */
import assert from 'assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { loadConfig } from '../server/config.js';
import { createServices } from '../server/composition.js';
import { startRuntimeServer } from '../server/runtimeServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');
const FAKE_NOTEBOOK_PYTHON = path.join(ROOT, 'tests', 'fixtures', 'fake-notebook-bridge.mjs');
const TARGET_TUTORIAL = 'trace-stress-lab';
const DEFAULT_TUTORIAL_IDS = [
  'c-debug-lab',
  'diagnostics-lab',
  'notebook-workbench-lab',
  'python-data-lab',
  'trace-stress-lab',
  'web-preview-lab',
];

const SEEDS = String(process.env.ML_RANDOM_SEEDS || '11,29,47')
  .split(',')
  .map(value => Number(value.trim()))
  .filter(value => Number.isInteger(value) && value > 0);
const ACTION_COUNT = Math.max(1, Number(process.env.ML_RANDOM_ACTIONS) || 100);
const VERBOSE = ['1', 'true', 'yes'].includes(String(process.env.ML_RANDOM_VERBOSE || '').toLowerCase());

const SESSION_OPS = new Set([
  'prepareSession', 'prepareWorkspaceDir', 'exec', 'writeFiles', 'readFiles', 'uploadScript',
  'runCaptured', 'attachTerminal', 'attachCommand', 'probeTools', 'pointWorkspace',
  'exportWorkspaceArchive', 'preparePreviewOutput', 'statPreviewOutput',
  'readPreviewOutput', 'openPreviewTunnel', 'openProcess', 'setPythonEnvironment',
  'setTutorialDataId', 'dispose',
]);

const HOST_ROUTES = [
  { name: 'steps/load', match: p => p === '/api/steps/load', allowed: new Set(['readFiles']) },
  { name: 'steps/check-files', match: p => p === '/api/steps/check-files', allowed: new Set(['readFiles']) },
  { name: 'steps/save', match: p => p === '/api/steps/save', allowed: new Set(['readFiles']) },
  { name: 'steps/reset', match: p => p === '/api/steps/reset', allowed: new Set(['readFiles']) },
  { name: 'steps/solution', match: p => p === '/api/steps/solution', allowed: new Set(['readFiles']) },
  { name: 'tutorials', match: p => p === '/api/tutorials' || p.startsWith('/api/tutorials/'), allowed: new Set() },
  { name: 'fs', match: p => p.startsWith('/api/fs/'), allowed: new Set(['readFiles']) },
  { name: 'lab/connection', match: p => p === '/api/lab/connection', allowed: new Set() },
  { name: 'saves/clear', match: p => p === '/api/saves/clear', allowed: new Set() },
  { name: 'diagnostics', match: p => p === '/api/diagnostics', allowed: new Set(['setPythonEnvironment', 'uploadScript', 'exec']) },
  {
    name: 'python-environment',
    match: p => p === '/api/runtime/python-environment' || p === '/api/runtime/python-environments',
    allowed: new Set(['setPythonEnvironment', 'uploadScript', 'exec']),
  },
  {
    name: 'live-state/refresh',
    match: p => p === '/api/live-state/refresh',
    allowed: new Set(['setPythonEnvironment', 'setTutorialDataId', 'uploadScript', 'runCaptured']),
  },
];

const PURE_UI_ACTIONS = new Set([
  'theme_toggle',
  'panel_toggle',
  'topology_edit',
  'file_tree_toggle',
  'switch_file_tab',
  'close_file_tab',
  'edit_file',
  'edit_locked_attempt',
  'logs_toggle',
  'about_dialog',
  'notebook_add_cell',
  'notebook_cell_ui',
]);

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weightedPick(rng, candidates) {
  const total = candidates.reduce((sum, item) => sum + item.weight, 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const item of candidates) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return candidates[candidates.length - 1];
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseHttpReason(reason) {
  const match = /^http:(GET|POST) (\/\S+)$/.exec(String(reason || ''));
  if (!match) return null;
  return { method: match[1], path: match[2] };
}

async function createSeedHarness(seed, { simulateSsh = false } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `multilab-random-${seed}-`));
  const tmpHome = path.join(tmp, 'home');
  const simHome = path.join(tmp, 'sim-home');
  const scriptsDir = path.join(tmp, 'scripts');
  await fs.mkdir(scriptsDir, { recursive: true });

  const config = loadConfig({
    RUNTIME_STATE_DIR: path.join(tmp, 'state'),
    TUTORIALS_DIR,
    PORT: '0',
    MULTILAB_NOTEBOOK_PYTHON: FAKE_NOTEBOOK_PYTHON,
    MULTILAB_SIMULATE_SSH: simulateSsh ? 'true' : 'false',
    MULTILAB_SIMULATE_SSH_MS: '0',
    MULTILAB_DEV_TOOLS: 'true',
  });
  const services = createServices(config, { localLabSupported: () => true });

  const nativeLink = path.join(tmpHome, '.multilab', 'workspace');
  const nativeIdle = path.join(tmpHome, '.multilab', 'workspace-idle');
  Object.assign(services.nativeLocalProvider, {
    workspaceLink: nativeLink,
    idleWorkspace: nativeIdle,
  });
  Object.assign(services.nativeLocalProvider.session, {
    workspaceLink: nativeLink,
    workspaceDir: nativeLink,
    idleWorkspace: nativeIdle,
    home: tmpHome,
    rcFile: path.join(tmpHome, '.multilab', 'bashrc'),
    previewDir: path.join(tmpHome, '.multilab', 'preview'),
    tempScriptPath: (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`),
  });
  Object.assign(services.simulatedLocalProvider.session, {
    home: simHome,
    rcFile: path.join(simHome, '.multilab', 'bashrc'),
  });

  await services.environmentStore.write('local');
  const { server, wss } = await startRuntimeServer(services, { startExternalWatch: true });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    seed,
    tmp,
    config,
    simulateSsh,
    services,
    server,
    wss,
    baseUrl,
    async cleanup() {
      services.workspaceService.stopExternalWatch?.();
      await services.notebookKernelService.shutdown({ reason: 'random-trace-cleanup' }).catch(() => {});
      await services.livePreviewService.stopAll?.().catch(() => {});
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* already closed */ }
      }
      await new Promise(resolve => wss.close(resolve));
      await services.runtimeManager.clearSession().catch(() => {});
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
      await fs.rm(tmp, { recursive: true, force: true });
    },
  };
}

async function runSeed(browser, seed, { simulateSsh = false } = {}) {
  const harness = await createSeedHarness(seed, { simulateSsh });
  const { baseUrl, services } = harness;
  const rng = mulberry32(seed);
  const seenTargetSteps = new Set();
  let pendingTerminalInspection = false;
  let terminalWriteExercised = false;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const expectedConsoleErrors = [];
  const failedResponses = [];
  let actionContext = null;
  let sshFailWindow = false;
  page.on('pageerror', err => pageErrors.push(String(err.message || err)));
  page.on('response', resp => {
    if (resp.status() < 400 || !/\/api\//.test(resp.url())) return;
    let pathname = resp.url();
    try { pathname = new URL(resp.url()).pathname; } catch { /* keep raw */ }
    failedResponses.push({
      status: resp.status(),
      method: resp.request().method(),
      path: pathname,
      action: actionContext ? `${actionContext.index}:${actionContext.name}` : null,
      at: Date.now(),
    });
  });
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (sshFailWindow && /SSH port is not open|Failed to load resource: the server responded with a status of 502/i.test(text)) {
      expectedConsoleErrors.push(text);
      return;
    }
    if (/command or notebook run is still active/i.test(text)) {
      expectedConsoleErrors.push(text);
      return;
    }
    if (/ERR_ABORTED|WebSocket connection closed/i.test(text)) {
      expectedConsoleErrors.push(text);
      return;
    }
    const statusMatch = /status of (\d{3})/.exec(text);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      const expected = failedResponses.some(item => (
        item.status === status
        && Date.now() - item.at < 3000
        && (
          item.path === '/api/lab/connect'
          || (item.path === '/api/steps/save' && status === 503)
        )
      ));
      if (expected) {
        expectedConsoleErrors.push(text);
        return;
      }
    }
    consoleErrors.push(text);
  });
  await page.addInitScript(() => {
    window.__wsSent = [];
    const originalSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function patchedSend(data) {
      try { window.__wsSent.push(JSON.parse(String(data))); } catch { /* ignore */ }
      return originalSend.call(this, data);
    };
  });

  const pendingApi = new Set();
  page.on('request', req => {
    if (/\/api\//.test(req.url())) pendingApi.add(req);
  });
  const clearRequest = req => { pendingApi.delete(req); };
  page.on('requestfinished', clearRequest);
  page.on('requestfailed', clearRequest);

  const api = async (method, p, body) => {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${p}`, init);
    const text = await response.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* keep text */ }
    return { status: response.status, body: parsed };
  };

  let lastSeq = 0;

  async function traceSnapshot(since, limit = 400) {
    const response = await fetch(`${baseUrl}/api/dev/trace?since=${since}&limit=${limit}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`trace fetch failed: ${response.status}`);
    return response.json();
  }

  async function waitFor(fn, { timeout = 8000, label = 'condition', arg = undefined, interval = 35 } = {}) {
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started < timeout) {
      try {
        if (await page.evaluate(fn, arg)) return true;
      } catch (error) {
        lastError = error;
      }
      await delay(interval);
    }
    throw new Error(`timeout waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
  }

  async function tryWaitFor(fn, opts = {}) {
    try {
      await waitFor(fn, opts);
      return true;
    } catch {
      return false;
    }
  }

  async function settleTrace(quietMs = 60, maxMs = 2200) {
    const started = Date.now();
    let seq = await traceSnapshot(0, 1).then(snapshot => snapshot.seq).catch(() => lastSeq);
    let stableSince = Date.now();
    while (Date.now() - started < maxMs) {
      await delay(25);
      if (pendingApi.size > 0) {
        stableSince = Date.now();
        continue;
      }
      const busy = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return Boolean(state.stepLoading || state.progressClearing);
      }).catch(() => false);
      const nextSeq = await traceSnapshot(0, 1).then(snapshot => snapshot.seq).catch(() => seq);
      if (nextSeq !== seq || busy) {
        seq = nextSeq;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= quietMs) {
        break;
      }
    }
  }

  async function flushTrace(actionIndex, actionName) {
    const snapshot = await traceSnapshot(lastSeq, 400);
    const previous = lastSeq;
    const entries = snapshot.entries || [];
    lastSeq = snapshot.seq;
    const firstSeq = entries.length ? entries[0].seq : null;
    const gap = firstSeq != null && firstSeq > previous + 1;
    return {
      entries: entries.map(entry => ({ ...entry, _actionIndex: actionIndex, _actionName: actionName })),
      gap,
      truncated: Boolean(gap || entries.length >= 400),
    };
  }

  async function waitForReady(timeout = 15000) {
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      const stepNow = document.querySelector('#step-now b')?.textContent?.trim() || '';
      return Boolean(state.currentTutorial?.id)
        && state.stepLoading === false
        && state.progressClearing === false
        && state.currentStepAccess?.generation != null
        && /^\d+ \/ \d+$/.test(stepNow);
    }, { timeout, label: 'step ready' });
  }

  async function readUiSnapshot() {
    return page.evaluate(async () => {
      const mod = await import('/js/state.js');
      const { state } = mod;
      const rectVisible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const button = (id) => {
        const el = document.getElementById(id);
        return { visible: rectVisible(el), enabled: Boolean(el && !el.disabled) };
      };
      const step = state.currentTutorial?.steps?.[state.currentStep] || null;
      const activeFile = state.currentFiles?.[state.activeFileIndex] || null;
      const notebook = state.currentNotebook || null;
      const cells = (notebook?.notebook?.cells || []).map((cell, index) => {
        const source = Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || '');
        const el = document.querySelector(`#notebook-cells .nb-cell[data-cell-index="${index}"]`);
        const btn = (action) => {
          const b = el?.querySelector(`[data-action="${action}"]`);
          return Boolean(b && !b.disabled);
        };
        return {
          index,
          type: cell.cell_type,
          source: source.slice(0, 160),
          hasEl: Boolean(el),
          actions: {
            runCell: btn('run-cell'),
            toggleEdit: btn('toggle-edit'),
            moveUp: btn('move-up'),
            moveDown: btn('move-down'),
            deleteCell: btn('delete-cell'),
          },
        };
      });
      const notebookPanel = document.getElementById('notebook-panel');
      const notebookVisible = rectVisible(notebookPanel) && Boolean(notebook?.notebook);
      const toolbar = {};
      document.querySelectorAll('#notebook-toolbar [data-action]').forEach(b => {
        toolbar[b.dataset.action] = { visible: rectVisible(b), enabled: !b.disabled };
      });
      const envSelect = document.getElementById('python-env-select');
      const panelToggles = [...document.querySelectorAll('#panel-toggles [data-panel-toggle]')]
        .filter(el => rectVisible(el))
        .map(el => el.dataset.panelToggle);
      const fileTabs = [...document.querySelectorAll('#file-tabs .tab')].map(el => ({
        name: el.dataset.fileName || '',
        active: el.classList.contains('active'),
      }));
      const treeItems = [...document.querySelectorAll('#file-tree-body .file-tree-item.file')].map(el => ({
        path: el.dataset.path || '',
        name: el.querySelector('.file-tree-name')?.textContent || '',
      }));
      const openMenu = (id) => Boolean(document.getElementById(id)?.classList.contains('open'));
      let readOnly = null;
      if (state.editor && typeof monaco !== 'undefined') {
        try { readOnly = state.editor.getOption(monaco.editor.EditorOption.readOnly); } catch { /* ignore */ }
      }
      let terminalInputAllowed = false;
      try {
        terminalInputAllowed = Boolean(mod.stepShellInputAllowed() && state.term && !state.term.options?.disableStdin);
      } catch { /* ignore */ }
      const currentKey = state.currentTutorial?.source_key || state.currentTutorial?.id || null;
      return {
        tutorialId: state.currentTutorial?.id || null,
        tutorialKey: currentKey,
        tutorialTitle: state.currentTutorial?.title || '',
        stepIndex: state.currentStep,
        stepCount: state.currentTutorial?.steps?.length || 0,
        stepIds: (state.currentTutorial?.steps || []).map(s => s.id),
        stepId: step?.id || null,
        stepTitle: step?.title || '',
        stepLoading: Boolean(state.stepLoading),
        progressClearing: Boolean(state.progressClearing),
        commandBusy: Boolean(state.commandBusy),
        notebookBusy: Boolean(state.notebookBusy),
        generation: state.currentStepAccess?.generation ?? null,
        editable: Boolean(state.currentStepAccess?.editable),
        needsEdit: state.currentStepAccess?.needs_edit !== false,
        hasSolution: Boolean(state.currentStepAccess?.has_solution),
        complete: Boolean(state.currentStepAccess?.complete),
        commandsAllowed: state.currentStepAccess?.commands_allowed,
        activeFile: activeFile?.name || null,
        fileNames: (state.currentFiles || []).map(f => f.name),
        editorVisible: rectVisible(document.getElementById('editor-column')),
        editorReadOnly: readOnly,
        previewCommand: (() => {
          const cmd = (step?.commands || []).find(c => c.type === 'preview' || c.id === 'preview');
          return cmd ? { id: cmd.id || cmd.type, terminal: cmd.terminal || 'captured' } : null;
        })(),
        buttons: {
          run: button('run-btn'),
          test: button('test-btn'),
          preview: button('preview-btn'),
          interrupt: button('interrupt-btn'),
          revert: button('revert-btn'),
          solution: button('solution-btn'),
          prev: button('prev-step'),
          next: button('next-step'),
        },
        panelToggles,
        fileTabs,
        treeItems,
        treeToggleVisible: rectVisible(document.getElementById('tab-show-tree-btn')),
        treePanelVisible: rectVisible(document.getElementById('file-tree-panel'))
          && !document.getElementById('file-tree-panel')?.classList.contains('collapsed'),
        theme: document.documentElement.dataset.theme || state.theme || '',
        locale: localStorage.getItem('multilab-locale') || document.documentElement.lang || 'zh-Hans',
        notebookVisible,
        notebook: {
          active: Boolean(notebook?.notebook),
          error: notebook?.error || null,
          dirty: Boolean(notebook?.dirty),
          kernelStatus: document.getElementById('notebook-kernel-status')?.textContent?.trim() || '',
          toolbar,
          cells,
        },
        envMenuOpen: openMenu('env-menu'),
        envSelect: {
          exists: Boolean(envSelect),
          disabled: Boolean(envSelect?.disabled),
          value: envSelect?.value || '',
          options: envSelect ? [...envSelect.options].map(o => ({
            value: o.value,
            disabled: o.disabled,
          })) : [],
        },
        localConnect: {
          visible: rectVisible(document.getElementById('local-connect')),
          enabled: Boolean(document.getElementById('local-connect') && !document.getElementById('local-connect').disabled),
        },
        localExit: {
          visible: rectVisible(document.getElementById('local-exit')),
          enabled: Boolean(document.getElementById('local-exit') && !document.getElementById('local-exit').disabled),
        },
        sshConnect: {
          visible: rectVisible(document.getElementById('ssh-connect')),
          enabled: Boolean(document.getElementById('ssh-connect') && !document.getElementById('ssh-connect').disabled),
        },
        devtraceOpen: openMenu('devtrace-menu'),
        saveMenuOpen: openMenu('save-menu'),
        brandMenuOpen: openMenu('brand-menu'),
        logsOpen: openMenu('logs-menu'),
        pickerOpen: !document.getElementById('tutorial-picker-pop')?.hidden,
        topologyOpen: !document.getElementById('topology-overlay')?.hidden,
        aboutOpen: !document.getElementById('about-overlay')?.hidden,
        dialogOpen: Boolean(document.querySelector('.app-dialog')),
        terminalVisible: rectVisible(document.getElementById('terminal-wrap')),
        terminalInputAllowed,
        wsState: state.ws?.readyState ?? null,
      };
    });
  }

  async function ensureEnvDrawerOpen() {
    const open = await page.evaluate(() => Boolean(document.getElementById('env-menu')?.classList.contains('open')));
    if (open) return true;
    await page.click('#diag-btn', { timeout: 2000 }).catch(() => {});
    return tryWaitFor(() => Boolean(document.getElementById('env-menu')?.classList.contains('open')), { timeout: 2000 });
  }

  async function ensureDevTraceDebugOpen() {
    const openMenu = await page.evaluate(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')));
    if (!openMenu) {
      await page.click('#devtrace-btn', { timeout: 2000 }).catch(() => {});
      const opened = await tryWaitFor(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')), { timeout: 2000 });
      if (!opened) return false;
    }
    const debugReady = await tryWaitFor(() => {
      const d = document.getElementById('devtrace-debug');
      return Boolean(d && !d.hidden);
    }, { timeout: 2000 });
    if (!debugReady) return false;
    const detailsOpen = await page.evaluate(() => Boolean(document.getElementById('devtrace-debug')?.open));
    if (!detailsOpen) {
      await page.click('#devtrace-debug > summary', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => Boolean(document.getElementById('devtrace-debug')?.open), { timeout: 1500 });
    }
    return true;
  }

  async function closeDevTrace() {
    const openMenu = await page.evaluate(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')));
    if (!openMenu) return;
    await page.click('#devtrace-btn', { timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => !document.getElementById('devtrace-menu')?.classList.contains('open'), { timeout: 1500 });
  }

  async function closeDialogs() {
    for (const _ of [0, 1, 2]) {
      if (!(await page.locator('.app-dialog').count())) return;
      await page.keyboard.press('Escape');
      await delay(60);
    }
  }

  async function dismissTransientPopovers() {
    const open = await page.evaluate(() => Boolean(
      document.querySelector('header .menu.open')
      || document.querySelector('#tutorial-picker-pop:not([hidden])')
      || document.getElementById('file-picker-overlay')?.style.display === 'block'
    ));
    if (!open) return;
    await page.keyboard.press('Escape').catch(() => {});
    await delay(45);
    if (await page.locator('.app-dialog').count()) await closeDialogs();
  }

  async function waitForStepTransition(targetStep, timeoutMs = 10000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          step: state.currentStep,
          loading: Boolean(state.stepLoading),
          clearing: Boolean(state.progressClearing),
          commandBusy: Boolean(state.commandBusy),
          notebookBusy: Boolean(state.notebookBusy),
          generation: state.currentStepAccess?.generation ?? null,
        };
      }).catch(() => null);
      if (current) {
        if (
          current.step === targetStep
          && !current.loading
          && !current.clearing
          && current.generation != null
        ) {
          return { ok: true, blocked: false };
        }
        if (
          current.step !== targetStep
          && !current.loading
          && Date.now() - started > 420
        ) {
          return {
            ok: false,
            blocked: true,
            busy: current.commandBusy || current.notebookBusy,
          };
        }
      }
      await delay(35);
    }
    return { ok: false, blocked: false };
  }

  async function doSwitchTutorial(targetKey, snap) {
    const key = targetKey || (() => {
      const choices = tutorialKeys.filter(item => item !== snap.tutorialKey);
      if (!choices.length) return null;
      if (
        snap.tutorialKey !== TARGET_TUTORIAL
        && snap.tutorialId !== TARGET_TUTORIAL
        && choices.includes(TARGET_TUTORIAL)
        && rng() < 0.5
      ) {
        return TARGET_TUTORIAL;
      }
      return choices[Math.floor(rng() * choices.length)];
    })();
    if (!key) return { executed: false, detail: 'no other tutorial' };
    if (snap.pickerOpen) {
      await page.keyboard.press('Escape').catch(() => {});
      await delay(40);
    }
    await page.click('#tutorial-picker-btn', { timeout: 1500 }).catch(() => {});
    const opened = await tryWaitFor(() => !document.getElementById('tutorial-picker-pop')?.hidden, { timeout: 2500 });
    if (!opened) return { executed: false, detail: 'picker did not open' };
    let searched = false;
    if (rng() < 0.35) {
      const query = key.split('-')[0];
      await page.fill('#tutorial-picker-search', query).catch(() => {});
      await delay(35);
      searched = true;
    }
    const rowSel = `#tutorial-picker-list .tutorial-picker-item[data-key="${key}"]`;
    let count = await page.locator(rowSel).count();
    if (!count && searched) {
      await page.fill('#tutorial-picker-search', '').catch(() => {});
      await delay(35);
      count = await page.locator(rowSel).count();
    }
    if (!count) {
      await page.click('#tutorial-picker-btn', { timeout: 1500 }).catch(() => {});
      return { executed: false, detail: `row ${key} missing` };
    }
    await page.locator(rowSel).click({ timeout: 2000 }).catch(() => {});
    const started = Date.now();
    let changed = false;
    let blocked = false;
    while (Date.now() - started < 10000) {
      const current = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          key: state.currentTutorial?.source_key || state.currentTutorial?.id || null,
          loading: Boolean(state.stepLoading),
          generation: state.currentStepAccess?.generation ?? null,
          busy: Boolean(state.commandBusy || state.notebookBusy),
        };
      }).catch(() => null);
      if (current) {
        if (current.key === key && !current.loading && current.generation != null) {
          changed = true;
          break;
        }
        if (current.key !== key && !current.loading && Date.now() - started > 620) {
          blocked = true;
          break;
        }
      }
      await delay(35);
    }
    if (changed) await waitForReady(12000).catch(() => {});
    else await settleTrace(80, 2500);
    const suffix = changed ? '' : blocked ? ' (blocked)' : ' (not confirmed)';
    return { executed: true, detail: `switch_tutorial ${key}${suffix}` };
  }

  async function doStepDot(snap) {
    await dismissTransientPopovers();
    const dots = await page.evaluate(() => [...document.querySelectorAll('#step-dots .step-dot')].map(el => ({
      index: Number(el.dataset.stepIndex),
      current: el.classList.contains('current'),
    })));
    const options = dots.filter(item => Number.isInteger(item.index) && !item.current);
    if (!options.length) return { executed: false, detail: 'no other step dot' };
    let target = options[Math.floor(rng() * options.length)].index;
    if (snap.tutorialKey === TARGET_TUTORIAL && Array.isArray(snap.stepIds)) {
      const unseen = options.filter(item => {
        const stepId = snap.stepIds[item.index];
        return stepId && !seenTargetSteps.has(stepId);
      });
      if (unseen.length && rng() < 0.7) {
        target = unseen[Math.floor(rng() * unseen.length)].index;
      }
    }
    await page.locator(`#step-dots .step-dot[data-step-index="${target}"]`).click({ timeout: 1500 }).catch(() => {});
    const result = await waitForStepTransition(target, 10000);
    if (result.ok) await waitForReady(10000).catch(() => {});
    else await settleTrace(80, 2000);
    const suffix = result.ok
      ? ''
      : result.blocked
        ? (result.busy ? ' (blocked: busy)' : ' (blocked)')
        : ' (not confirmed)';
    return { executed: true, detail: `step_dot ${target}${suffix}` };
  }

  async function doPrevNext(snap) {
    await dismissTransientPopovers();
    const roll = rng();
    const usePrev = snap.buttons.prev.enabled && (!snap.buttons.next.enabled || roll < 0.5);
    const useNext = !usePrev && snap.buttons.next.enabled;
    if (!usePrev && !useNext) return { executed: false, detail: 'prev/next disabled' };
    const id = usePrev ? 'prev-step' : 'next-step';
    const before = snap.stepIndex;
    const target = before + (usePrev ? -1 : 1);
    await page.click(`#${id}`, { timeout: 1500 }).catch(() => {});
    const result = await waitForStepTransition(target, 10000);
    if (result.ok) await waitForReady(10000).catch(() => {});
    else await settleTrace(80, 2000);
    const suffix = result.ok
      ? ''
      : result.blocked
        ? (result.busy ? ' (blocked: busy)' : ' (blocked)')
        : ' (not confirmed)';
    return { executed: true, detail: `${id} -> ${target}${suffix}` };
  }

  async function doEditFile(tag, snap) {
    if (!snap.editorVisible || snap.editorReadOnly !== false) return { executed: false, detail: 'editor not writable' };
    const result = await page.evaluate(async (mark) => {
      const { state } = await import('/js/state.js');
      const file = state.currentFiles?.[state.activeFileIndex];
      if (!file || !state.editor) return { skipped: true, reason: 'no active file' };
      const name = String(file.name || '');
      const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
      if (ext === 'csv' || ext === 'ipynb') return { skipped: true, reason: `skip ${ext}` };
      let suffix;
      if (ext === 'py' || ext === 'sh') suffix = `\n# stress edit ${mark}\n`;
      else if (['c', 'h', 'js', 'mjs', 'ts', 'css'].includes(ext)) suffix = `\n// stress edit ${mark}\n`;
      else if (ext === 'html') suffix = `\n<!-- stress edit ${mark} -->\n`;
      else if (ext === 'json') suffix = `\n`;
      else suffix = `\nstress edit ${mark}\n`;
      state.editor.setValue(`${state.editor.getValue()}${suffix}`);
      return { skipped: false, name };
    }, tag);
    if (result.skipped) return { executed: false, detail: result.reason };
    await delay(50);
    return { executed: true, detail: `edit_file ${result.name}` };
  }

  async function doEditLockedAttempt() {
    const result = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      if (!state.editor) return { skipped: true };
      const name = state.currentFiles?.[state.activeFileIndex]?.name || null;
      state.editor.focus();
      return { skipped: false, name, before: state.editor.getValue() };
    });
    if (result.skipped) return { executed: false, detail: 'no editor' };
    await page.keyboard.type('x', { delay: 5 }).catch(() => {});
    await delay(40);
    const after = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return state.editor?.getValue() || '';
    });
    assert.equal(after, result.before, 'locked/lecture editor must not accept typed input');
    return { executed: true, detail: `edit_locked_attempt ${result.name}` };
  }

  async function doOpenTreeFile() {
    const snap = await readUiSnapshot();
    if (!snap.editorVisible || !snap.treeToggleVisible) return { executed: false, detail: 'tree toggle missing' };
    if (!snap.treePanelVisible) {
      await page.click('#tab-show-tree-btn', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => {
        const panel = document.getElementById('file-tree-panel');
        return Boolean(panel && !panel.classList.contains('collapsed'));
      }, { timeout: 1500 });
      await settleTrace(60, 1800);
    }
    let items = (await readUiSnapshot()).treeItems;
    if (!items.length) {
      await delay(200);
      items = (await readUiSnapshot()).treeItems;
    }
    const eligible = items.map((item, index) => ({ ...item, index }))
      .filter(item => item.path && !/\.ipynb$/i.test(item.name));
    if (!eligible.length) return { executed: false, detail: 'no eligible tree item' };
    const choice = eligible[Math.floor(rng() * eligible.length)];
    const beforeTabs = (await readUiSnapshot()).fileTabs.length;
    await page.locator('#file-tree-body .file-tree-item.file').nth(choice.index).click({ timeout: 2000 }).catch(() => {});
    await tryWaitFor(async (arg) => {
      const { state } = await import('/js/state.js');
      const active = state.currentFiles?.[state.activeFileIndex]?.name || '';
      const tabs = (state.currentFiles || []).length;
      return active.endsWith(arg) || tabs !== arg;
    }, { timeout: 1500, label: `open tree file ${choice.name}`, arg: choice.name }).catch(() => {});
    await delay(80);
    return { executed: true, detail: `open_tree_file ${choice.path} (tabs ${beforeTabs}->${(await readUiSnapshot()).fileTabs.length})` };
  }

  async function doSwitchFileTab(snap) {
    const activeIndex = snap.fileTabs.findIndex(tab => tab.active);
    const options = snap.fileTabs.map((tab, index) => ({ ...tab, index }))
      .filter(tab => !tab.active);
    if (!options.length) return { executed: false, detail: 'single tab' };
    const target = options[Math.floor(rng() * options.length)];
    await page.locator('#file-tabs .tab').nth(target.index).click({ timeout: 1500 }).catch(() => {});
    await delay(50);
    return { executed: true, detail: `switch_file_tab ${snap.fileTabs[activeIndex]?.name || ''} -> ${target.name}` };
  }

  async function doCloseFileTab(snap) {
    if (snap.fileTabs.length <= 1) return { executed: false, detail: 'single tab' };
    const index = Math.floor(rng() * snap.fileTabs.length);
    const name = snap.fileTabs[index]?.name || '';
    const close = page.locator('#file-tabs .tab').nth(index).locator('.tab-close');
    await close.click({ timeout: 1500 }).catch(() => {});
    await delay(60);
    return { executed: true, detail: `close_file_tab ${name}` };
  }

  async function doThemeToggle(snap) {
    await page.click('#theme-btn', { timeout: 1500 }).catch(() => {});
    await delay(50);
    return { executed: true, detail: `theme -> ${snap.theme === 'dark' ? 'light' : 'dark'}` };
  }

  async function doLanguageToggle(snap) {
    const target = String(snap.locale || '').toLowerCase().startsWith('en') ? 'zh-Hans' : 'en';
    if (!snap.brandMenuOpen) {
      await page.click('#brand-btn', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => Boolean(document.getElementById('brand-menu')?.classList.contains('open')), { timeout: 1500 });
    }
    await page.evaluate(() => { window.__randomNavMarker = 'before'; });
    await page.selectOption('#lang-select', target, { timeout: 2000 }).catch(() => {});
    const deadline = Date.now() + 15000;
    let navigated = false;
    while (Date.now() < deadline) {
      try {
        if (await page.evaluate(() => window.__randomNavMarker !== 'before')) {
          navigated = true;
          break;
        }
      } catch { /* execution context destroyed while navigating */ }
      await delay(50);
    }
    if (!navigated) return { executed: false, detail: 'language reload did not happen' };
    await page.waitForSelector('#step-now', { timeout: 12000 }).catch(() => {});
    await waitForReady(15000).catch(() => {});
    await settleTrace(120, 3000);
    return { executed: true, detail: `language -> ${target}` };
  }

  async function doPanelToggle(snap) {
    if (!snap.panelToggles.length) return { executed: false, detail: 'no panel toggles' };
    const kind = snap.panelToggles[Math.floor(rng() * snap.panelToggles.length)];
    await page.locator(`#panel-toggles [data-panel-toggle="${kind}"]`).click({ timeout: 1500 }).catch(() => {});
    await delay(60);
    return { executed: true, detail: `panel_toggle ${kind}` };
  }

  async function doTopologyEdit(snap) {
    if (snap.topologyOpen) return { executed: false, detail: 'topology already open' };
    if (!snap.panelToggles.length) return { executed: false, detail: 'no panel toggles' };
    await page.click('#panel-toggles-open', { timeout: 1500 }).catch(() => {});
    const opened = await tryWaitFor(() => document.getElementById('topology-overlay')?.hidden === false, { timeout: 1800 });
    if (!opened) return { executed: false, detail: 'topology did not open' };
    let swapped = false;
    if (rng() < 0.6) {
      const blocks = page.locator('#topology-canvas .topology-block[data-kind]');
      const count = await blocks.count();
      if (count >= 2) {
        const first = Math.floor(rng() * count);
        const second = (first + 1 + Math.floor(rng() * (count - 1))) % count;
        await blocks.nth(first).click({ timeout: 1500 }).catch(() => {});
        await blocks.nth(second).click({ timeout: 1500 }).catch(() => {});
        swapped = true;
      }
    }
    const roll = rng();
    const button = roll < 0.45 ? '#topology-apply-btn' : (roll < 0.8 ? '#topology-cancel-btn' : '#topology-reset-btn');
    await page.click(button, { timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => document.getElementById('topology-overlay')?.hidden === true, { timeout: 1800 });
    await delay(50);
    return { executed: true, detail: `topology ${button.replace('#topology-', '').replace('-btn', '')}${swapped ? ' +blocks' : ''}` };
  }

  async function doFileTreeToggle() {
    await page.click('#tab-show-tree-btn', { timeout: 1500 }).catch(() => {});
    await delay(60);
    return { executed: true, detail: 'file_tree_toggle' };
  }

  async function doLogsToggle() {
    await page.click('#logs-btn', { timeout: 1500 }).catch(() => {});
    await delay(70);
    await page.click('#logs-btn', { timeout: 1500 }).catch(() => {});
    await delay(40);
    return { executed: true, detail: 'logs_toggle open+close' };
  }

  async function doAboutDialog(snap) {
    if (!snap.brandMenuOpen) {
      await page.click('#brand-btn', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => Boolean(document.getElementById('brand-menu')?.classList.contains('open')), { timeout: 1500 });
    }
    await page.click('#about-open-btn', { timeout: 1500 }).catch(() => {});
    const opened = await tryWaitFor(() => document.getElementById('about-overlay')?.hidden === false, { timeout: 1500 });
    if (!opened) return { executed: false, detail: 'about did not open' };
    await delay(50);
    if (rng() < 0.3) await page.keyboard.press('Escape');
    else await page.click('#about-close-btn', { timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => document.getElementById('about-overlay')?.hidden === true, { timeout: 1500 });
    return { executed: true, detail: 'about_dialog' };
  }

  async function doPickerOpenClose(snap) {
    if (snap.pickerOpen) {
      await page.click('#tutorial-picker-btn', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => document.getElementById('tutorial-picker-pop')?.hidden === true, { timeout: 1500 });
      return { executed: true, detail: 'picker_close' };
    }
    await page.click('#tutorial-picker-btn', { timeout: 1500 }).catch(() => {});
    const opened = await tryWaitFor(() => document.getElementById('tutorial-picker-pop')?.hidden === false, { timeout: 2000 });
    if (!opened) return { executed: false, detail: 'picker did not open' };
    if (rng() < 0.5) {
      const current = page.locator('#tutorial-picker-list .tutorial-picker-item.is-current');
      if (await current.count()) {
        await current.first().click({ timeout: 1500 }).catch(() => {});
        await delay(50);
        return { executed: true, detail: 'picker click current to close' };
      }
    }
    if (rng() < 0.4) {
      await page.fill('#tutorial-picker-search', rng() < 0.5 ? 'zzz-no-match' : 'lab').catch(() => {});
      await delay(50);
    }
    await page.click('#tutorial-picker-btn', { timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => document.getElementById('tutorial-picker-pop')?.hidden === true, { timeout: 1500 });
    return { executed: true, detail: 'picker_open_close' };
  }

  async function doEnvDrawerToggle(snap) {
    await page.click('#diag-btn', { timeout: 1500 }).catch(() => {});
    const wantOpen = !snap.envMenuOpen;
    const ok = await tryWaitFor((arg) => Boolean(document.getElementById('env-menu')?.classList.contains('open')) === arg,
      { timeout: 1800, arg: wantOpen });
    await settleTrace(90, 2500);
    return { executed: true, detail: `env_drawer ${wantOpen ? 'open' : 'close'}${ok ? '' : ' (unconfirmed)'}` };
  }

  async function doEnvDrawerSection() {
    if (!(await ensureEnvDrawerOpen())) return { executed: false, detail: 'env drawer unavailable' };
    await settleTrace(70, 2000);
    const target = rng() < 0.5 ? '#diag-local summary' : '#diag-ssh summary';
    const locator = page.locator(target);
    if (!(await locator.count())) return { executed: false, detail: 'no diag section' };
    await locator.first().click({ timeout: 1500 }).catch(() => {});
    await delay(50);
    return { executed: true, detail: `env_drawer_section ${target}` };
  }

  async function doPythonEnvSelect() {
    if (!(await ensureEnvDrawerOpen())) return { executed: false, detail: 'env drawer unavailable' };
    await settleTrace(70, 2000);
    const ready = await tryWaitFor(() => {
      const select = document.getElementById('python-env-select');
      return Boolean(select && !select.disabled && select.options.length > 1);
    }, { timeout: 3500 });
    if (!ready) return { executed: false, detail: 'python env select not ready' };
    const info = await page.evaluate(() => {
      const select = document.getElementById('python-env-select');
      return {
        value: select.value,
        disabled: select.disabled,
        options: [...select.options].map(o => ({ value: o.value, disabled: o.disabled })),
      };
    });
    if (info.disabled) return { executed: false, detail: 'python env select disabled' };
    const options = info.options.filter(item => !item.disabled && item.value && item.value !== info.value);
    if (!options.length) return { executed: false, detail: 'no alternative python env' };
    const target = options[Math.floor(rng() * options.length)].value;
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/runtime/python-environment') && resp.request().method() === 'POST'
    ), { timeout: 5000 }).catch(() => null);
    await page.selectOption('#python-env-select', target).catch(() => {});
    await responsePromise;
    await delay(150);
    await settleTrace(120, 3000);
    return { executed: true, detail: `python_env ${info.value} -> ${target}` };
  }

  async function doLocalConnect() {
    if (!(await ensureEnvDrawerOpen())) return { executed: false, detail: 'env drawer unavailable' };
    await settleTrace(70, 2000);
    const snap = await readUiSnapshot();
    if (!snap.localConnect.visible || !snap.localConnect.enabled) {
      return { executed: false, detail: 'local connect unavailable' };
    }
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/lab/local') && resp.request().method() === 'POST'
    ), { timeout: 8000 }).catch(() => null);
    await page.click('#local-connect', { timeout: 1800 }).catch(() => {});
    await responsePromise;
    await waitForReady(8000).catch(() => {});
    await settleTrace(140, 3500);
    return { executed: true, detail: 'local_connect' };
  }

  async function doLocalExit() {
    if (!(await ensureEnvDrawerOpen())) return { executed: false, detail: 'env drawer unavailable' };
    await settleTrace(70, 2000);
    const snap = await readUiSnapshot();
    if (!snap.localExit.visible || !snap.localExit.enabled) {
      return { executed: false, detail: 'local exit unavailable' };
    }
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/lab/disconnect') && resp.request().method() === 'POST'
    ), { timeout: 8000 }).catch(() => null);
    await page.click('#local-exit', { timeout: 1800 }).catch(() => {});
    await responsePromise;
    await settleTrace(140, 3500);
    return { executed: true, detail: 'local_exit' };
  }

  async function doSshConnectFail() {
    if (!(await ensureEnvDrawerOpen())) return { executed: false, detail: 'env drawer unavailable' };
    await settleTrace(70, 2000);
    const details = page.locator('#diag-ssh');
    if (!(await details.count())) return { executed: false, detail: 'ssh section missing' };
    const sshOpen = await page.evaluate(() => Boolean(document.getElementById('diag-ssh')?.open));
    if (!sshOpen) {
      await page.locator('#diag-ssh summary').first().click({ timeout: 1500 }).catch(() => {});
      await delay(60);
    }
    await page.fill('#ssh-host', '127.0.0.1', { timeout: 1500 }).catch(() => {});
    await page.fill('#ssh-port', '1', { timeout: 1500 }).catch(() => {});
    await page.fill('#ssh-user', 'stress', { timeout: 1500 }).catch(() => {});
    await page.fill('#ssh-password', 'bad', { timeout: 1500 }).catch(() => {});
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/lab/connect') && resp.request().method() === 'POST'
    ), { timeout: 6000 }).catch(() => null);
    sshFailWindow = true;
    try {
      await page.click('#ssh-connect', { timeout: 1800 }).catch(() => {});
      await responsePromise;
      await delay(120);
      await settleTrace(100, 2500);
    } finally {
      await delay(80);
      sshFailWindow = false;
    }
    return { executed: true, detail: 'ssh_connect_fail' };
  }

  async function doDevTraceToggle(snap) {
    await page.click('#devtrace-btn', { timeout: 1500 }).catch(() => {});
    const opened = await tryWaitFor((arg) => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')) === arg,
      { timeout: 1800, arg: !snap.devtraceOpen });
    await delay(120);
    if (await page.evaluate(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')))) {
      await page.click('#devtrace-btn', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => !document.getElementById('devtrace-menu')?.classList.contains('open'), { timeout: 1500 });
    }
    return { executed: true, detail: `devtrace_toggle${opened ? '' : ' (unconfirmed)'}` };
  }

  async function doDevTraceSettings() {
    if (!(await ensureDevTraceDebugOpen())) return { executed: false, detail: 'devtrace debug unavailable' };
    const kinds = ['simulate_ssh', 'script_deploy_mode', 'find_poll_interval_ms', 'tool_version_cache_ttl_ms', 'simulated_ssh_latency_ms'];
    const weights = [5, 2, 2, 1, 2];
    const kind = weightedPick(rng, kinds.map((name, index) => ({ name, weight: weights[index] }))).name;
    let patch = null;
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/dev/settings') && resp.request().method() === 'POST'
    ), { timeout: 8000 }).catch(() => null);
    let executed = true;
    let detail = `devtrace_setting ${kind}`;
    if (kind === 'simulate_ssh') {
      const checkbox = page.locator('[data-dev-setting="simulate_ssh"]');
      if (!(await checkbox.count()) || !(await checkbox.isEnabled().catch(() => false))) {
        executed = false;
      } else {
        const before = await checkbox.isChecked();
        patch = { simulate_ssh: !before };
        await checkbox.click({ timeout: 1500 }).catch(() => {});
        detail += ` -> ${!before}`;
      }
    } else if (kind === 'script_deploy_mode') {
      const select = page.locator('[data-dev-setting="script_deploy_mode"]');
      if (!(await select.count()) || !(await select.isEnabled().catch(() => false))) {
        executed = false;
      } else {
        const current = await select.inputValue().catch(() => '');
        const target = current === 'session-cache' ? 'on-exec' : 'session-cache';
        patch = { script_deploy_mode: target };
        await select.selectOption(target).catch(() => {});
        currentScriptMode = target;
        detail += ` -> ${target}`;
      }
    } else if (kind === 'find_poll_interval_ms') {
      const select = page.locator('[data-dev-setting="find_poll_interval_ms"]');
      if (!(await select.count()) || !(await select.isEnabled().catch(() => false))) {
        executed = false;
      } else {
        const values = await select.locator('option').evaluateAll(options => options.map(o => o.value));
        const current = await select.inputValue().catch(() => '');
        const candidates = values.filter(value => value !== current);
        if (!candidates.length) executed = false;
        else {
          const target = candidates[Math.floor(rng() * candidates.length)];
          patch = { find_poll_interval_ms: target === '' ? null : Number(target) };
          await select.selectOption(target).catch(() => {});
          detail += ` -> ${target || 'default'}`;
        }
      }
    } else if (kind === 'tool_version_cache_ttl_ms') {
      const select = page.locator('[data-dev-setting="tool_version_cache_ttl_ms"]');
      if (!(await select.count()) || !(await select.isEnabled().catch(() => false))) {
        executed = false;
      } else {
        const values = await select.locator('option').evaluateAll(options => options.map(o => o.value));
        const current = await select.inputValue().catch(() => '');
        const candidates = values.filter(value => value !== current);
        if (!candidates.length) executed = false;
        else {
          const target = candidates[Math.floor(rng() * candidates.length)];
          patch = { tool_version_cache_ttl_ms: Number(target) };
          await select.selectOption(target).catch(() => {});
          detail += ` -> ${target}`;
        }
      }
    } else if (kind === 'simulated_ssh_latency_ms') {
      const input = page.locator('[data-dev-setting="simulated_ssh_latency_ms"]');
      if (!(await input.count()) || !(await input.isEnabled().catch(() => false))) {
        executed = false;
      } else {
        const current = Number(await input.inputValue().catch(() => '0'));
        const target = current === 0 ? 30 : 0;
        patch = { simulated_ssh_latency_ms: target };
        await input.evaluate((el, value) => {
          el.value = String(value);
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, target).catch(() => {});
        detail += ` -> ${target}ms`;
      }
    }
    let responseBody = null;
    if (executed) {
      const response = await responsePromise;
      if (response) {
        try { responseBody = await response.json(); } catch { /* ignore */ }
      }
      if (kind === 'simulate_ssh') {
        await delay(80);
        await waitForReady(4000).catch(() => {});
      }
      await settleTrace(140, 3500);
    }
    await closeDevTrace();
    return {
      executed,
      detail,
      meta: {
        patch,
        runtimeChanged: Boolean(responseBody?.runtime_changed),
        simulateSshToggled: Boolean(patch && Object.prototype.hasOwnProperty.call(patch, 'simulate_ssh')),
      },
    };
  }

  async function doDevTraceRefreshClear(snap) {
    const openMenu = await page.evaluate(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')));
    if (!openMenu) {
      await page.click('#devtrace-btn', { timeout: 1500 }).catch(() => {});
      const opened = await tryWaitFor(() => Boolean(document.getElementById('devtrace-menu')?.classList.contains('open')), { timeout: 2000 });
      if (!opened) return { executed: false, detail: 'devtrace did not open' };
    }
    await delay(80);
    const clear = rng() < 0.5;
    if (clear) {
      await page.click('#devtrace-clear-btn', { timeout: 1500 }).catch(() => {});
      await delay(150);
    } else {
      await page.click('#devtrace-refresh-btn', { timeout: 1500 }).catch(() => {});
      await delay(120);
    }
    await settleTrace(70, 1800);
    await closeDevTrace();
    return { executed: true, detail: `devtrace_${clear ? 'clear' : 'refresh'}` };
  }

  async function doSaveShortcut(snap) {
    if (!snap.editable) return { executed: false, detail: 'not editable' };
    await page.keyboard.press('Control+s').catch(() => {});
    await delay(120);
    return { executed: true, detail: 'save_shortcut' };
  }

  async function doSaveMenu(snap) {
    if (!snap.saveMenuOpen) {
      await page.click('#save-menu-trigger', { timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => Boolean(document.getElementById('save-menu')?.classList.contains('open')), { timeout: 1500 });
    }
    await delay(120);
    await page.click('#save-menu-trigger', { timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => !document.getElementById('save-menu')?.classList.contains('open'), { timeout: 1500 });
    return { executed: true, detail: 'save_menu_toggle' };
  }

  async function doClearProgress(snap) {
    if (!snap.tutorialId) return { executed: false, detail: 'no tutorial' };
    if (!snap.saveMenuOpen) {
      await page.click('#save-menu-trigger', { timeout: 1500 }).catch(() => {});
      const opened = await tryWaitFor(() => Boolean(document.getElementById('save-menu')?.classList.contains('open')), { timeout: 1500 });
      if (!opened) return { executed: false, detail: 'save menu did not open' };
    }
    await delay(60);
    const canClear = await page.evaluate(() => {
      const btn = document.getElementById('clear-progress-btn');
      return Boolean(btn && !btn.disabled);
    });
    if (!canClear) {
      await page.click('#save-menu-trigger', { timeout: 1500 }).catch(() => {});
      return { executed: false, detail: 'clear button disabled' };
    }
    await page.click('#clear-progress-btn', { timeout: 1500 }).catch(() => {});
    const dialogShown = await tryWaitFor(() => Boolean(document.querySelector('.app-dialog')), { timeout: 2500 });
    if (!dialogShown) return { executed: false, detail: 'clear dialog missing' };
    const confirm = rng() < 0.75;
    if (!confirm) {
      await page.locator('.app-dialog .dialog-actions button').first().click({ timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => !document.querySelector('.app-dialog'), { timeout: 2000 });
      return { executed: true, detail: 'clear_progress cancel' };
    }
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/saves/clear') && resp.request().method() === 'POST'
    ), { timeout: 5000 }).catch(() => null);
    await page.locator('.app-dialog .dialog-actions button').last().click({ timeout: 1500 }).catch(() => {});
    await responsePromise;
    await tryWaitFor(() => !document.querySelector('.app-dialog'), { timeout: 3000 });
    await settleTrace(110, 4000);
    await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.stepLoading && !state.progressClearing && state.currentStepAccess?.generation != null;
    }, { timeout: 9000 });
    await settleTrace(90, 2500);
    return { executed: true, detail: `clear_progress confirm (${snap.tutorialId})` };
  }

  async function doConfirmStepAction(kind, endpoint, buttonId, snap, confirmChance) {
    const button = snap.buttons[kind];
    if (!button.visible || !button.enabled) return { executed: false, detail: `${kind} disabled` };
    const beforeDetail = `${snap.tutorialKey}/${snap.stepId} ${kind}`;
    await page.click(`#${buttonId}`, { timeout: 1500 }).catch(() => {});
    const dialogShown = await tryWaitFor(() => Boolean(document.querySelector('.app-dialog')), { timeout: 2500 });
    if (!dialogShown) return { executed: false, detail: `${kind} dialog missing` };
    if (rng() > confirmChance) {
      await page.locator('.app-dialog .dialog-actions button').first().click({ timeout: 1500 }).catch(() => {});
      await tryWaitFor(() => !document.querySelector('.app-dialog'), { timeout: 2000 });
      return { executed: true, detail: `${beforeDetail} cancel` };
    }
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes(endpoint) && resp.request().method() === 'POST'
    ), { timeout: 6000 }).catch(() => null);
    await page.locator('.app-dialog .dialog-actions button').last().click({ timeout: 1500 }).catch(() => {});
    await responsePromise;
    await tryWaitFor(() => !document.querySelector('.app-dialog'), { timeout: 3000 });
    await delay(80);
    await settleTrace(100, 3000);
    return { executed: true, detail: `${beforeDetail} confirm` };
  }

  async function doTestCommand(snap, tag) {
    if (!snap.buttons.test.visible || !snap.buttons.test.enabled) return { executed: false, detail: 'test unavailable' };
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/commands/run') && resp.request().method() === 'POST'
    ), { timeout: 12000 }).catch(() => null);
    await page.click('#test-btn', { timeout: 1500 }).catch(() => {});
    const response = await responsePromise;
    let passed = null;
    if (response) {
      try { passed = (await response.json())?.passed ?? null; } catch { /* ignore */ }
    }
    await delay(80);
    await settleTrace(100, 3000);
    return {
      executed: true,
      detail: `test ${snap.tutorialKey}/${snap.stepId}${passed === null ? '' : passed ? ' PASS' : ' FAIL'}`,
      meta: { passed, tag },
    };
  }

  async function doRunCommand(snap) {
    if (!snap.buttons.run.visible || !snap.buttons.run.enabled) return { executed: false, detail: 'run unavailable' };
    await page.evaluate(() => { window.__wsSent = []; });
    await page.click('#run-btn', { timeout: 1500 }).catch(() => {});
    const becameBusy = await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === true;
    }, { timeout: 1200 });
    const done = await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, { timeout: 4000 });
    if (!done) {
      await page.evaluate(() => {
        const button = document.getElementById('interrupt-btn');
        if (button && !button.disabled) button.click();
      });
      await tryWaitFor(async () => {
        const { state } = await import('/js/state.js');
        return state.commandBusy === false;
      }, { timeout: 3000 });
    }
    await delay(60);
    await settleTrace(90, 2500);
    const commands = await page.evaluate(() => (window.__wsSent || []).filter(msg => msg.type === 'command').length);
    return {
      executed: true,
      detail: `run ${snap.tutorialKey}/${snap.stepId}${becameBusy ? '' : ' (missed busy)'}`,
      meta: { wsCommands: commands },
    };
  }

  async function doDoubleClickRun(snap) {
    if (!snap.buttons.run.visible || !snap.buttons.run.enabled || snap.commandBusy) {
      return { executed: false, detail: 'run unavailable' };
    }
    await page.evaluate(() => { window.__wsSent = []; });
    await page.evaluate(() => {
      const button = document.getElementById('run-btn');
      button.click();
      button.click();
    });
    await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, { timeout: 1200 });
    const done = await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, { timeout: 4000 });
    if (!done) {
      await page.evaluate(() => {
        const button = document.getElementById('interrupt-btn');
        if (button && !button.disabled) button.click();
      });
      await tryWaitFor(async () => {
        const { state } = await import('/js/state.js');
        return state.commandBusy === false;
      }, { timeout: 3000 });
    }
    await delay(70);
    await settleTrace(90, 2500);
    const wsCommands = await page.evaluate(() => (window.__wsSent || []).filter(msg => msg.type === 'command').length);
    return {
      executed: true,
      detail: `double_click_run wsCommands=${wsCommands}`,
      meta: { wsCommands },
    };
  }

  async function doPreviewCommand(snap) {
    if (!snap.buttons.preview.visible || !snap.buttons.preview.enabled) return { executed: false, detail: 'preview unavailable' };
    const command = snap.previewCommand;
    const interactive = command?.terminal === 'interactive';
    const responsePromise = command
      ? page.waitForResponse(resp => (
        resp.url().includes('/api/commands/run') && resp.request().method() === 'POST'
      ), { timeout: interactive ? 1500 : 10000 }).catch(() => null)
      : Promise.resolve(null);
    await page.click('#preview-btn', { timeout: 1500 }).catch(() => {});
    await responsePromise;
    if (interactive) {
      await delay(380);
      const busy = await page.evaluate(async () => (await import('/js/state.js')).state.commandBusy);
      if (busy) {
        await delay(220);
        await page.evaluate(() => {
          const button = document.getElementById('interrupt-btn');
          if (button && !button.disabled) button.click();
        });
        await tryWaitFor(async () => {
          const { state } = await import('/js/state.js');
          return state.commandBusy === false;
        }, { timeout: 3000 });
      }
    } else {
      await delay(140);
    }
    await settleTrace(100, 3000);
    return {
      executed: true,
      detail: `preview ${snap.tutorialKey}/${snap.stepId} (${command ? (interactive ? 'interactive' : 'captured') : 'static'})`,
      meta: { interactive },
    };
  }

  async function doInterruptCommand(snap) {
    if (!snap.buttons.interrupt.visible || !snap.buttons.interrupt.enabled) {
      return { executed: false, detail: 'interrupt disabled' };
    }
    await page.click('#interrupt-btn', { timeout: 1500 }).catch(() => {});
    await delay(120);
    await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.commandBusy && !state.notebookBusy;
    }, { timeout: 2200 });
    await settleTrace(80, 2000);
    return { executed: true, detail: 'interrupt_command' };
  }

  async function ensureTerminalPanelVisible() {
    let snap = await readUiSnapshot();
    if (snap.terminalVisible) return snap;
    if (!snap.panelToggles.includes('terminal')) return snap;
    await page.locator('#panel-toggles [data-panel-toggle="terminal"]').click({ timeout: 1500 }).catch(() => {});
    await tryWaitFor(() => {
      const el = document.getElementById('terminal-wrap');
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }, { timeout: 1800 });
    await settleTrace(80, 1600);
    return readUiSnapshot();
  }

  async function doTerminalType(tag, snap) {
    snap = await ensureTerminalPanelVisible();
    if (!snap.terminalVisible || !snap.terminalInputAllowed) return { executed: false, detail: 'terminal input unavailable' };
    const focused = await page.evaluate(() => {
      const textarea = document.querySelector('#terminal .xterm-helper-textarea')
        || document.querySelector('#terminal textarea');
      if (!textarea) return false;
      textarea.focus();
      return true;
    });
    if (!focused) return { executed: false, detail: 'terminal textarea missing' };
    await page.keyboard.type(`echo s${tag}\r`, { delay: 4 }).catch(() => {});
    await delay(200);
    await settleTrace(80, 2200);
    return { executed: true, detail: `terminal_type echo s${tag}` };
  }

  async function doTerminalWriteFile(tag, snap) {
    snap = await ensureTerminalPanelVisible();
    if (!snap.terminalVisible || !snap.terminalInputAllowed || snap.commandBusy) {
      return { executed: false, detail: 'terminal write unavailable' };
    }
    const focused = await page.evaluate(() => {
      const textarea = document.querySelector('#terminal .xterm-helper-textarea')
        || document.querySelector('#terminal textarea');
      if (!textarea) return false;
      textarea.focus();
      return true;
    });
    if (!focused) return { executed: false, detail: 'terminal textarea missing' };
    const touch = rng() < 0.5;
    const fileName = touch ? `r${tag}.tmp` : `r${tag}.txt`;
    const command = touch ? `touch ${fileName}` : `echo r${tag} > ${fileName}`;
    await page.keyboard.type(`${command}\r`, { delay: 4 }).catch(() => {});
    await delay(220);
    await settleTrace(110, 3000);
    return {
      executed: true,
      detail: `terminal_write ${command}`,
      meta: { terminalWrite: true, file: fileName },
    };
  }

  async function doNotebookRunAll() {
    const snap = await readUiSnapshot();
    const button = snap.notebook.toolbar?.['run-all'];
    if (!snap.notebookVisible || !button?.visible || !button?.enabled) {
      return { executed: false, detail: 'run-all unavailable' };
    }
    await page.click('#notebook-toolbar [data-action="run-all"]', { timeout: 1500 }).catch(() => {});
    await delay(150);
    await settleTrace(110, 2200);
    return { executed: true, detail: 'notebook_run_all' };
  }

  async function doNotebookRunCell() {
    const snap = await readUiSnapshot();
    if (!snap.notebookVisible || snap.notebookBusy) return { executed: false, detail: 'notebook busy/unavailable' };
    const candidates = snap.notebook.cells.filter(cell => (
      cell.type === 'code' && cell.hasEl && cell.actions.runCell
    ));
    if (!candidates.length) return { executed: false, detail: 'no runnable cell' };
    const quick = candidates.filter(cell => !/emit-slow/.test(cell.source));
    const pool = (rng() < 0.8 && quick.length) ? quick : candidates;
    const cell = pool[Math.floor(rng() * pool.length)];
    const slow = /emit-slow/.test(cell.source);
    const target = page.locator(`#notebook-cells .nb-cell[data-cell-index="${cell.index}"] [data-action="run-cell"]`);
    if (!(await target.count())) return { executed: false, detail: 'run-cell button missing' };
    await target.first().click({ timeout: 1500 }).catch(() => {});
    await delay(130);
    await settleTrace(110, 2200);
    return { executed: true, detail: `notebook_run_cell ${cell.index}${slow ? ' (slow)' : ''}`, meta: { slow } };
  }

  async function doNotebookInterrupt() {
    const snap = await readUiSnapshot();
    const button = snap.notebook.toolbar?.interrupt;
    if (!snap.notebookVisible || !button?.visible || !button?.enabled) {
      return { executed: false, detail: 'notebook interrupt unavailable' };
    }
    await page.click('#notebook-toolbar [data-action="interrupt"]', { timeout: 1500 }).catch(() => {});
    await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.notebookBusy === false;
    }, { timeout: 1800 });
    await settleTrace(90, 1800);
    return { executed: true, detail: 'notebook_interrupt' };
  }

  async function doNotebookRestartKernel() {
    const snap = await readUiSnapshot();
    const button = snap.notebook.toolbar?.['restart-kernel'];
    if (!snap.notebookVisible || !button?.visible || !button?.enabled) {
      return { executed: false, detail: 'restart kernel unavailable' };
    }
    await page.click('#notebook-toolbar [data-action="restart-kernel"]', { timeout: 1500 }).catch(() => {});
    await delay(150);
    await tryWaitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.notebookBusy === false;
    }, { timeout: 2200 });
    await settleTrace(130, 2800);
    return { executed: true, detail: 'notebook_restart_kernel' };
  }

  async function doNotebookAddCell() {
    const snap = await readUiSnapshot();
    if (!snap.notebookVisible) return { executed: false, detail: 'notebook hidden' };
    const code = snap.notebook.toolbar?.['add-code'];
    const markdown = snap.notebook.toolbar?.['add-markdown'];
    const choices = [];
    if (code?.visible && code.enabled) choices.push('add-code');
    if (markdown?.visible && markdown.enabled) choices.push('add-markdown');
    if (!choices.length) return { executed: false, detail: 'add cell disabled' };
    const action = choices[Math.floor(rng() * choices.length)];
    const before = snap.notebook.cells.length;
    await page.click(`#notebook-toolbar [data-action="${action}"]`, { timeout: 1500 }).catch(() => {});
    await delay(120);
    await settleTrace(70, 1800);
    const after = (await readUiSnapshot()).notebook.cells.length;
    return { executed: true, detail: `notebook_add_cell ${action} (${before}->${after})` };
  }

  async function doNotebookCellUi() {
    const snap = await readUiSnapshot();
    if (!snap.notebookVisible || snap.notebookBusy || !snap.notebook.cells.length) {
      return { executed: false, detail: 'notebook cell ui unavailable' };
    }
    const cells = snap.notebook.cells.filter(cell => cell.hasEl);
    if (!cells.length) return { executed: false, detail: 'no rendered cells' };
    const cell = cells[Math.floor(rng() * cells.length)];
    const cellSel = `#notebook-cells .nb-cell[data-cell-index="${cell.index}"]`;
    const actions = [];
    if (cell.actions.moveUp) actions.push('move-up');
    if (cell.actions.moveDown) actions.push('move-down');
    if (cell.actions.deleteCell && snap.notebook.cells.length > 1) actions.push('delete-cell');
    actions.push('type');
    if (cell.actions.toggleEdit || cell.type === 'markdown' || cell.type === 'raw') actions.push('toggle-edit');
    const action = actions[Math.floor(rng() * actions.length)];
    if (action === 'move-up' || action === 'move-down') {
      await page.locator(`${cellSel} [data-action="${action}"]`).first().click({ timeout: 1500 }).catch(() => {});
      await delay(90);
      await settleTrace(60, 1500);
      return { executed: true, detail: `notebook_cell_ui ${action} cell ${cell.index}` };
    }
    if (action === 'delete-cell') {
      await page.locator(`${cellSel} [data-action="delete-cell"]`).first().click({ timeout: 1500 }).catch(() => {});
      await delay(90);
      await settleTrace(60, 1500);
      return { executed: true, detail: `notebook_cell_ui delete cell ${cell.index}` };
    }
    if (action === 'type') {
      const types = ['code', 'markdown', 'raw'].filter(type => type !== cell.type);
      const nextType = types[Math.floor(rng() * types.length)];
      await page.locator(`${cellSel} select.nb-cell-type`).selectOption(nextType).catch(() => {});
      await delay(110);
      await settleTrace(70, 1600);
      return { executed: true, detail: `notebook_cell_ui type ${cell.index} ${cell.type}->${nextType}` };
    }
    const toggle = page.locator(`${cellSel} [data-action="toggle-edit"]`);
    if (!(await toggle.count())) return { executed: false, detail: 'toggle-edit missing' };
    await toggle.first().click({ timeout: 1500 }).catch(() => {});
    await delay(90);
    const source = page.locator(`${cellSel} textarea.nb-md-source`);
    if (await source.count()) {
      await source.first().fill(`${cell.source || ''}\n随机编辑 ${Math.floor(rng() * 1000)}\n`).catch(() => {});
      await delay(60);
      const done = page.locator(`${cellSel} [data-action="toggle-edit"]`);
      if (await done.count()) await done.first().click({ timeout: 1500 }).catch(() => {});
    }
    await delay(70);
    await settleTrace(60, 1500);
    return { executed: true, detail: `notebook_cell_ui edit markdown cell ${cell.index}` };
  }

  async function doNotebookSave() {
    const snap = await readUiSnapshot();
    const button = snap.notebook.toolbar?.save;
    if (!snap.notebookVisible || !button?.visible || !button?.enabled) {
      return { executed: false, detail: 'notebook save unavailable' };
    }
    const responsePromise = page.waitForResponse(resp => (
      resp.url().includes('/api/steps/save') && resp.request().method() === 'POST'
    ), { timeout: 5000 }).catch(() => null);
    await page.click('#notebook-toolbar [data-action="save"]', { timeout: 1500 }).catch(() => {});
    await responsePromise;
    await delay(80);
    await settleTrace(90, 2500);
    return { executed: true, detail: 'notebook_save' };
  }

  async function doNotebookReload() {
    const snap = await readUiSnapshot();
    const button = snap.notebook.toolbar?.reload;
    if (!snap.notebookVisible || !button?.visible || !button?.enabled) {
      return { executed: false, detail: 'notebook reload unavailable' };
    }
    await page.click('#notebook-toolbar [data-action="reload"]', { timeout: 1500 }).catch(() => {});
    await delay(130);
    if (await page.locator('.app-dialog').count()) {
      if (rng() < 0.7) {
        await page.locator('.app-dialog .dialog-actions button').last().click({ timeout: 1500 }).catch(() => {});
      } else {
        await page.locator('.app-dialog .dialog-actions button').first().click({ timeout: 1500 }).catch(() => {});
      }
      await tryWaitFor(() => !document.querySelector('.app-dialog'), { timeout: 2500 });
    }
    await delay(100);
    await settleTrace(110, 2800);
    return { executed: true, detail: 'notebook_reload' };
  }

  function buildCandidates(snap) {
    const list = [];
    const add = (name, weight) => { if (weight > 0) list.push({ name, weight }); };
    const busy = snap.commandBusy || snap.notebookBusy;
    const stress = snap.tutorialKey === TARGET_TUTORIAL || snap.tutorialId === TARGET_TUTORIAL;
    const unseenTargetSteps = stress && Array.isArray(snap.stepIds)
      ? snap.stepIds.filter(stepId => !seenTargetSteps.has(stepId)).length
      : 0;
    add('switch_tutorial', stress ? 2 : 10);
    add('picker_open_close', 1);
    add('switch_step_dot', snap.stepCount > 1 ? (stress ? 18 : 8) + (unseenTargetSteps ? 12 : 0) : 0);
    add('step_prev_next', stress ? 6 : 4);
    add('theme_toggle', 4);
    add('language_toggle', stress ? 2 : 3);
    add('panel_toggle', snap.panelToggles.length ? 6 : 0);
    add('topology_edit', (!snap.topologyOpen && snap.panelToggles.length) ? 4 : 0);
    add('file_tree_toggle', snap.treeToggleVisible ? 3 : 0);
    add('open_tree_file', (snap.editorVisible && snap.treeToggleVisible) ? 4 : 0);
    add('switch_file_tab', snap.fileTabs.length > 1 ? 4 : 0);
    add('close_file_tab', snap.fileTabs.length > 1 ? 2 : 0);
    add('edit_file', (snap.editorVisible && snap.editorReadOnly === false) ? 9 : 0);
    add('edit_locked_attempt', (snap.editorVisible && snap.editorReadOnly === true) ? 2 : 0);
    add('logs_toggle', 2);
    add('about_dialog', 1);
    add('env_drawer_toggle', 3);
    add('env_drawer_section', 1);
    add('devtrace_toggle', 1);
    add('devtrace_settings', stress ? 4 : 6);
    add('devtrace_refresh_clear', 1);
    add('save_shortcut', snap.editable ? 4 : 0);
    add('save_menu', 3);
    add('clear_progress', snap.tutorialId ? 1 : 0);
    add('solution_apply', (snap.buttons.solution.visible && snap.buttons.solution.enabled)
      ? (stress && snap.editable && !snap.complete ? 9 : 4)
      : 0);
    add('reset_step', (snap.buttons.revert.visible && snap.buttons.revert.enabled) ? 3 : 0);
    add('test_command', (snap.buttons.test.visible && snap.buttons.test.enabled)
      ? (stress && snap.editable && !snap.complete ? 14 : 5)
      : 0);
    add('run_command', (snap.buttons.run.visible && snap.buttons.run.enabled) ? (stress ? 7 : 5) : 0);
    add('double_click_run', (snap.buttons.run.visible && snap.buttons.run.enabled && !busy) ? 2 : 0);
    add('preview_command', (snap.buttons.preview.visible && snap.buttons.preview.enabled) ? (stress ? 6 : 4) : 0);
    add('interrupt_command', (snap.buttons.interrupt.visible && snap.buttons.interrupt.enabled) ? (busy ? 8 : 2) : 0);
    const canOpenTerminal = snap.terminalVisible || snap.panelToggles.includes('terminal');
    add('terminal_type', (canOpenTerminal && snap.terminalInputAllowed && !snap.commandBusy) ? 3 : 0);
    add('terminal_write_file', (canOpenTerminal && snap.terminalInputAllowed && !snap.commandBusy)
      ? (terminalWriteExercised ? (stress ? 12 : 7) : 32)
      : 0);
    if (pendingTerminalInspection && snap.treeToggleVisible) {
      add('file_tree_toggle', 14);
      add('open_tree_file', snap.editorVisible ? 12 : 0);
    }
    add('python_env_select', 2);
    add('local_connect', 2);
    add('local_exit', 2);
    add('ssh_connect_fail', 1);
    if (snap.notebookVisible) {
      const tb = snap.notebook.toolbar || {};
      add('notebook_run_all', tb['run-all']?.enabled ? (stress ? 6 : 3) : 0);
      add('notebook_run_cell', (!snap.notebookBusy && snap.notebook.cells.some(cell => (
        cell.type === 'code' && cell.actions.runCell
      ))) ? (stress ? 7 : 4) : 0);
      add('notebook_interrupt', tb.interrupt?.enabled ? (stress ? 5 : 4) : 0);
      add('notebook_restart_kernel', tb['restart-kernel']?.enabled ? (stress ? 4 : 2) : 0);
      add('notebook_add_cell', (tb['add-code']?.enabled || tb['add-markdown']?.enabled) ? (stress ? 5 : 3) : 0);
      add('notebook_cell_ui', (!snap.notebookBusy && snap.notebook.cells.length > 0) ? (stress ? 6 : 4) : 0);
      add('notebook_save', tb.save?.enabled ? (stress ? 3 : 2) : 0);
      add('notebook_reload', tb.reload?.enabled ? 2 : 0);
    }
    return list;
  }

  let currentScriptMode = 'on-exec';
  let tutorialKeys = [...DEFAULT_TUTORIAL_IDS];

  async function performAction(name, snap, tag) {
    switch (name) {
      case 'switch_tutorial': return doSwitchTutorial(null, snap);
      case 'picker_open_close': return doPickerOpenClose(snap);
      case 'switch_step_dot': return doStepDot(snap);
      case 'step_prev_next': return doPrevNext(snap);
      case 'theme_toggle': return doThemeToggle(snap);
      case 'language_toggle': return doLanguageToggle(snap);
      case 'panel_toggle': return doPanelToggle(snap);
      case 'topology_edit': return doTopologyEdit(snap);
      case 'file_tree_toggle': return doFileTreeToggle();
      case 'open_tree_file': return doOpenTreeFile();
      case 'switch_file_tab': return doSwitchFileTab(snap);
      case 'close_file_tab': return doCloseFileTab(snap);
      case 'edit_file': return doEditFile(tag, snap);
      case 'edit_locked_attempt': return doEditLockedAttempt();
      case 'logs_toggle': return doLogsToggle();
      case 'about_dialog': return doAboutDialog(snap);
      case 'env_drawer_toggle': return doEnvDrawerToggle(snap);
      case 'env_drawer_section': return doEnvDrawerSection();
      case 'devtrace_toggle': return doDevTraceToggle(snap);
      case 'devtrace_settings': return doDevTraceSettings();
      case 'devtrace_refresh_clear': return doDevTraceRefreshClear(snap);
      case 'save_shortcut': return doSaveShortcut(snap);
      case 'save_menu': return doSaveMenu(snap);
      case 'clear_progress': return doClearProgress(snap);
      case 'solution_apply': return doConfirmStepAction('solution', '/api/steps/solution', 'solution-btn', snap, 0.8);
      case 'reset_step': return doConfirmStepAction('revert', '/api/steps/reset', 'revert-btn', snap, 0.7);
      case 'test_command': return doTestCommand(snap, tag);
      case 'run_command': return doRunCommand(snap);
      case 'double_click_run': return doDoubleClickRun(snap);
      case 'preview_command': return doPreviewCommand(snap);
      case 'interrupt_command': return doInterruptCommand(snap);
      case 'terminal_type': return doTerminalType(tag, snap);
      case 'terminal_write_file': return doTerminalWriteFile(tag, snap);
      case 'python_env_select': return doPythonEnvSelect();
      case 'local_connect': return doLocalConnect();
      case 'local_exit': return doLocalExit();
      case 'ssh_connect_fail': return doSshConnectFail();
      case 'notebook_run_all': return doNotebookRunAll();
      case 'notebook_run_cell': return doNotebookRunCell();
      case 'notebook_interrupt': return doNotebookInterrupt();
      case 'notebook_restart_kernel': return doNotebookRestartKernel();
      case 'notebook_add_cell': return doNotebookAddCell();
      case 'notebook_cell_ui': return doNotebookCellUi();
      case 'notebook_save': return doNotebookSave();
      case 'notebook_reload': return doNotebookReload();
      default: return { executed: false, detail: `unknown action ${name}` };
    }
  }

  const actions = [];
  const allTraceEntries = [];
  let startupEntries = [];
  let traceGaps = 0;

  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now', { timeout: 15000 }).catch(() => {});
    await waitForReady(20000);
    await settleTrace(120, 3000);
    const tutorialList = await api('GET', '/api/tutorials');
    if (Array.isArray(tutorialList.body?.tutorials)) {
      tutorialKeys = tutorialList.body.tutorials
        .map(item => item.source_key || item.id)
        .filter(Boolean);
    }
    const startupSnapshot = await traceSnapshot(0, 400);
    startupEntries = (startupSnapshot.entries || []).map(entry => ({
      ...entry,
      _actionIndex: -1,
      _actionName: 'startup',
    }));
    lastSeq = startupSnapshot.seq;

    let executedCount = 0;
    let attempts = 0;
    const maxAttempts = ACTION_COUNT * 6;
    while (executedCount < ACTION_COUNT && attempts < maxAttempts) {
      attempts += 1;
      const snap = await readUiSnapshot();
      if (snap.tutorialKey === TARGET_TUTORIAL && snap.stepId) {
        seenTargetSteps.add(snap.stepId);
      }
      const index = executedCount + 1;
      let name;
      if (executedCount === 0) {
        name = 'switch_tutorial';
      } else {
        const candidates = buildCandidates(snap);
        const picked = weightedPick(rng, candidates);
        if (!picked) break;
        name = picked.name;
      }
      actionContext = { index, name };
      if (process.env.ML_RANDOM_DEBUG === '1') {
        console.log(`  [seed ${seed}] -> #${String(index).padStart(3, '0')} starting ${name}`);
      }
      const beforeSeq = lastSeq;
      let result;
      try {
        const actionPromise = name === 'switch_tutorial' && executedCount === 0
          ? doSwitchTutorial(TARGET_TUTORIAL, snap)
          : performAction(name, snap, index);
        result = await Promise.race([
          actionPromise,
          delay(45000).then(() => { throw new Error(`action timeout after 45s: ${name}`); }),
        ]);
      } catch (error) {
        result = {
          executed: false,
          detail: `${name} threw: ${error.message}`,
          thrown: String(error.stack || error.message),
        };
      }
      if (!result.executed) {
        actionContext = null;
        if (VERBOSE) console.log(`    skip ${name}: ${result.detail}`);
        if (result.thrown) throw new Error(result.thrown);
        if (attempts >= maxAttempts) break;
        continue;
      }
      await settleTrace(70, 2200);
      const traceResult = await flushTrace(index, name);
      actionContext = null;
      if (traceResult.gap) traceGaps += 1;
      allTraceEntries.push(...traceResult.entries);
      actions.push({
        index,
        name,
        detail: result.detail || name,
        meta: result.meta || null,
        wave: snap.wave || null,
        before: {
          tutorialId: snap.tutorialId,
          tutorialKey: snap.tutorialKey,
          stepId: snap.stepId,
          stepIndex: snap.stepIndex,
          editable: snap.editable,
          complete: snap.complete,
          commandBusy: snap.commandBusy,
          notebookBusy: snap.notebookBusy,
          theme: snap.theme,
          locale: snap.locale,
          panelToggles: snap.panelToggles,
          notebookVisible: snap.notebookVisible,
          envMenuOpen: snap.envMenuOpen,
          devtraceOpen: snap.devtraceOpen,
          editorReadOnly: snap.editorReadOnly,
        },
        startSeq: beforeSeq,
        endSeq: lastSeq,
        entries: traceResult.entries,
        gap: traceResult.gap,
      });
      if (VERBOSE || process.env.ML_RANDOM_PROGRESS === '1') {
        console.log(`  [seed ${seed}] #${String(index).padStart(3, '0')} ${result.detail || name} ${traceResult.entries.length ? `(${traceResult.entries.map(e => `${e.op}@${e.reason}`).join(', ').slice(0, 160)})` : ''}`);
      }
      executedCount += 1;
      if (result.meta?.terminalWrite) {
        pendingTerminalInspection = true;
        terminalWriteExercised = true;
      } else if (pendingTerminalInspection && [
        'open_tree_file', 'switch_step_dot', 'step_prev_next', 'switch_tutorial',
        'local_connect', 'local_exit', 'devtrace_settings',
      ].includes(name)) {
        pendingTerminalInspection = false;
      }
    }
    // Let any debounced background work finish before final trace flush.
    await delay(320);
    await settleTrace(140, 3000);
    const tail = await flushTrace(actions.length ? actions[actions.length - 1].index : 0, 'tail');
    if (tail.entries.length) {
      allTraceEntries.push(...tail.entries);
      if (actions.length) {
        actions[actions.length - 1].entries.push(...tail.entries);
        actions[actions.length - 1].endSeq = lastSeq;
      }
    }
    if (tail.gap) traceGaps += 1;

    const analysis = analyzeTrace({
      seed,
      startupEntries,
      actions,
      entries: allTraceEntries,
      traceGaps,
      pageErrors,
      consoleErrors,
      failedResponses,
      services,
    });
    return {
      seed,
      actions,
      startupEntries,
      entries: allTraceEntries,
      analysis,
      pageErrors,
      consoleErrors,
      expectedConsoleErrors,
      failedResponses,
      traceGaps,
      executedCount,
      attempts,
    };
  } finally {
    await closeDialogs().catch(() => {});
    await context.close().catch(() => {});
    await harness.cleanup().catch(() => {});
  }
}

function markLiveStateEntries(actions) {
  for (const action of actions) {
    const entries = action.entries || [];
    const liveRuns = entries.filter(entry => (
      entry.op === 'runCaptured' && /live-state/.test(String(entry.detail || ''))
    ));
    if (!liveRuns.length) continue;
    const reasons = new Set(liveRuns.map(entry => entry.reason));
    for (const entry of entries) {
      const isLiveRun = entry.op === 'runCaptured' && /live-state/.test(String(entry.detail || ''));
      const isLiveSetup = reasons.has(entry.reason)
        && ['setTutorialDataId', 'setPythonEnvironment', 'uploadScript'].includes(entry.op)
        && entry.seq < Math.max(...liveRuns.map(run => run.seq));
      if (isLiveRun || isLiveSetup) entry._liveState = true;
    }
  }
}

function summarizeReason(entries) {
  const map = new Map();
  for (const entry of entries) {
    const reason = entry.reason || 'unknown';
    if (!map.has(reason)) map.set(reason, { reason, count: 0, ops: {}, providers: {}, actions: new Set() });
    const item = map.get(reason);
    item.count += 1;
    item.ops[entry.op] = (item.ops[entry.op] || 0) + 1;
    item.providers[entry.provider] = (item.providers[entry.provider] || 0) + 1;
    if (entry._actionIndex != null) item.actions.add(entry._actionIndex);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function analyzeTrace({
  seed,
  startupEntries,
  actions,
  entries,
  traceGaps,
  pageErrors,
  consoleErrors,
  failedResponses = [],
}) {
  markLiveStateEntries(actions);
  // Also mark live-state entries on the flat list by matching action groups.
  const liveSeqs = new Set();
  for (const action of actions) {
    for (const entry of action.entries || []) {
      if (entry._liveState) liveSeqs.add(entry.seq);
    }
  }
  for (const entry of entries) {
    if (liveSeqs.has(entry.seq)) entry._liveState = true;
  }

  const violations = [];
  const findings = [];
  const findingsMap = new Map();
  const addFinding = (key, message, example = null) => {
    if (!findingsMap.has(key)) {
      const item = { key, message, count: 0, examples: [] };
      findingsMap.set(key, item);
      findings.push(item);
    }
    const item = findingsMap.get(key);
    item.count += 1;
    if (example && item.examples.length < 5) item.examples.push(example);
  };
  const addViolation = (rule, message, entry = null, action = null) => {
    violations.push({
      rule,
      message,
      entry: entry ? {
        seq: entry.seq,
        provider: entry.provider,
        op: entry.op,
        reason: entry.reason,
        detail: entry.detail,
      } : null,
      action: action ? { index: action.index, name: action.name, detail: action.detail } : null,
    });
  };

  const actionByIndex = new Map(actions.map(action => [action.index, action]));

  // Rule 1: host snapshot routes must not perform runtime session control I/O.
  for (const entry of entries) {
    const parsed = parseHttpReason(entry.reason);
    if (!parsed) continue;
    const route = HOST_ROUTES.find(candidate => candidate.match(parsed.path));
    if (!route) continue;
    if (entry._liveState) continue;
    if (route.allowed.has(entry.op)) {
      if (['steps/reset', 'steps/solution'].includes(route.name) && entry.op === 'readFiles') {
        const action = actionByIndex.get(entry._actionIndex);
        addFinding(
          'flush_before_reset_solution',
          'steps/reset 与 steps/solution 在覆盖宿主存档前先 flushLabToHost（远端 readFiles），随后立刻丢弃/覆盖实验机内容',
          { seq: entry.seq, reason: entry.reason, action: action ? `${action.index}:${action.name}` : null, detail: entry.detail }
        );
      }
      continue;
    }
    const action = actionByIndex.get(entry._actionIndex);
    addViolation(
      'host_route_runtime_control',
      `${route.name} 请求触发了不应有的运行时调用 ${entry.op}`,
      entry,
      action
    );
  }

  // Rule 2: pure UI actions must not trigger any HTTP/WS-attributed runtime call.
  for (const action of actions) {
    if (!PURE_UI_ACTIONS.has(action.name)) continue;
    for (const entry of action.entries || []) {
      if (entry._liveState) continue;
      const reason = String(entry.reason || '');
      if (reason === 'watch:find-poll') continue;
      if (reason.startsWith('session:') || reason === 'operation') {
        addFinding(
          'unattributed_background_session_op',
          '存在未带追踪原因的后台会话调用（reason 为 session:* 或 operation），会污染操作归因',
          { seq: entry.seq, op: entry.op, reason, action: `${action.index}:${action.name}`, detail: entry.detail }
        );
        continue;
      }
      addViolation(
        'pure_ui_action_trace',
        `纯界面操作 ${action.name} 期间出现运行时调用 ${entry.op}（reason=${reason}）`,
        entry,
        action
      );
    }
  }

  // Rule 3: /api/dev/settings only touches runtime when simulate_ssh toggles.
  for (const action of actions) {
    if (action.name !== 'devtrace_settings') continue;
    const simulateToggled = Boolean(action.meta?.simulateSshToggled);
    for (const entry of action.entries || []) {
      if (entry.reason !== 'http:POST /api/dev/settings') continue;
      if (entry._liveState) continue;
      if (simulateToggled) {
        if (!['dispose', 'prepareSession', 'prepareWorkspaceDir', 'readFiles', 'writeFiles', 'pointWorkspace', 'setPythonEnvironment'].includes(entry.op)) {
          addViolation(
            'dev_settings_unexpected_op',
            `切换模拟 SSH 时出现意外调用 ${entry.op}`,
            entry,
            action
          );
        }
      } else if (SESSION_OPS.has(entry.op)) {
        addViolation(
          'dev_settings_no_switch_touch',
          `未切换 experiment/provider 的 dev settings 修改触发了运行时调用 ${entry.op}`,
          entry,
          action
        );
      }
    }
  }

  // Rule 4: double click run must send a single WS command.
  for (const action of actions) {
    if (action.name === 'double_click_run' && action.meta && action.meta.wsCommands > 1) {
      addViolation(
        'double_click_duplicate_command',
        `双击运行发送了 ${action.meta.wsCommands} 条 WS 命令`,
        null,
        action
      );
    }
  }

  // Rule 5: ws:terminal-attach may only set tutorial identity/env and attach a terminal.
  for (const entry of entries) {
    if (entry.reason !== 'ws:terminal-attach') continue;
    if (!['prepareSession', 'prepareWorkspaceDir', 'setTutorialDataId', 'setPythonEnvironment', 'attachTerminal'].includes(entry.op)) {
      addViolation(
        'terminal_attach_unexpected_op',
        `终端连接建立时出现额外运行时调用 ${entry.op}`,
        entry,
        actionByIndex.get(entry._actionIndex)
      );
    }
  }

  // Rule 6: one user action flushes the lab workspace back to the host at most once.
  for (const action of actions) {
    const reads = (action.entries || []).filter(entry => entry.op === 'readFiles');
    if (reads.length > 1) {
      addViolation(
        'repeated_read_files_in_action',
        `单次操作 ${action.name} 触发 ${reads.length} 次 readFiles（${reads.map(entry => entry.reason).join(', ')}）`,
        reads[1],
        action
      );
    }
  }

  // Findings: detect redundant/architecturally questionable call patterns.
  const byReason = summarizeReason(entries);
  const byOpCounts = {};
  for (const entry of entries) byOpCounts[entry.op] = (byOpCounts[entry.op] || 0) + 1;

  // Command entry preparation counts.
  for (const action of actions) {
    const actionEntries = action.entries || [];
    for (const reason of ['http:POST /api/commands/run', 'ws:command']) {
      const scoped = actionEntries.filter(entry => entry.reason === reason);
      if (!scoped.length) continue;
      const counts = {};
      for (const entry of scoped) counts[entry.op] = (counts[entry.op] || 0) + 1;
      if ((counts.prepareSession || 0) >= 3) {
        addFinding(
          'command_redundant_prepare_session',
          '单次命令执行前重复调用 session.prepareSession（>=3 次），各服务各自重新解析/确保会话',
          { action: `${action.index}:${action.name}`, reason, ops: counts, detail: action.detail }
        );
      }
      if ((counts.prepareWorkspaceDir || 0) >= 2) {
        addFinding(
          'command_redundant_prepare_workspace_dir',
          '单次命令执行前重复调用 prepareWorkspaceDir（>=2 次）',
          { action: `${action.index}:${action.name}`, reason, ops: counts, detail: action.detail }
        );
      }
      if ((counts.setPythonEnvironment || 0) > 1) {
        addFinding(
          'command_repeated_python_env',
          '单次命令执行入口多次调用 setPythonEnvironment',
          { action: `${action.index}:${action.name}`, reason, ops: counts, detail: action.detail }
        );
      }
      if ((counts.writeFiles || 0) > 1) {
        addFinding(
          'command_repeated_write_files',
          '单次命令执行前重复 writeFiles',
          { action: `${action.index}:${action.name}`, reason, ops: counts, detail: action.detail }
        );
      }
    }
    if (action.name === 'language_toggle' || action.name === 'local_connect' || action.name === 'local_exit' || action.name === 'python_env_select') {
      const attach = actionEntries.filter(entry => entry.op === 'attachTerminal');
      if (attach.length) {
        addFinding(
          'auto_terminal_attach',
          '页面重载/切换实验机/切换 Python 环境后立即创建交互终端 PTY（ws:terminal-attach），即使终端面板未使用',
          { action: `${action.index}:${action.name}`, count: attach.length, detail: action.detail }
        );
      }
    }
    if (action.name === 'notebook_run_all' || action.name === 'notebook_run_cell' || action.name === 'notebook_restart_kernel') {
      const scoped = actionEntries.filter(entry => /^session:/.test(entry.reason || ''));
      if (scoped.length) {
        addFinding(
          'notebook_unattributed_reason',
          'notebook 执行/重启产生的运行时调用没有独立追踪原因，reason 退化为 session:*',
          { action: `${action.index}:${action.name}`, ops: scoped.map(entry => entry.op).slice(0, 12), detail: action.detail }
        );
      }
    }
  }

  // Failed API responses and offline-write findings.
  const offlineSaveFailures = failedResponses.filter(item => (
    item.path === '/api/steps/save' && item.status === 503
  ));
  if (offlineSaveFailures.length) {
    addFinding(
      'offline_write_blocked',
      '实验机离线时离开可编辑步骤/保存宿主存档会被 503（lab_unconfigured）拒绝，步骤切换被中止并弹出错误',
      {
        count: offlineSaveFailures.length,
        actions: [...new Set(offlineSaveFailures.map(item => item.action).filter(Boolean))].slice(0, 6),
      }
    );
  }
  const unexpectedFailures = failedResponses.filter(item => (
    item.path !== '/api/lab/connect'
    && !(item.path === '/api/steps/save' && item.status === 503)
  ));
  for (const item of unexpectedFailures) {
    addViolation(
      'api_failed_responses',
      `${item.action || 'startup'} ${item.method} ${item.path} -> ${item.status}`
    );
  }

  // Polling / watcher findings.
  const pollEntries = entries.filter(entry => entry.reason === 'watch:find-poll');
  if (pollEntries.length) {
    const localPolls = pollEntries.filter(entry => entry.provider === 'local');
    if (localPolls.length) {
      addFinding(
        'host_local_find_poll',
        '本机实验机在原生 fs.watch 之外仍常驻 find 轮询 exec；每次切步/切换实验机/调整轮询间隔都会重启 watcher 并立即多跑一次 find',
        {
          total: pollEntries.length,
          local: localPolls.length,
          actions: [...new Set(pollEntries.map(entry => entry._actionName))].slice(0, 8),
        }
      );
    }
  }

  // Live-state reason attribution finding.
  const liveReasons = new Set();
  let liveCount = 0;
  for (const entry of entries) {
    if (entry._liveState) {
      liveCount += 1;
      liveReasons.add(entry.reason);
    }
  }
  if (liveCount) {
    const nonLiveReasons = [...liveReasons].filter(reason => !/live-state/.test(reason));
    if (nonLiveReasons.length) {
      addFinding(
        'live_state_reason_leak',
        'live_state 定时探测继承了触发请求或 command/step 的追踪原因，trace 会把探测调用归因到 steps/load 等无关入口',
        { count: liveCount, reasons: nonLiveReasons.slice(0, 8) }
      );
    }
  }

  // setTutorialDataId call volume.
  const identityEntries = entries.filter(entry => entry.op === 'setTutorialDataId');
  if (identityEntries.length) {
    addFinding(
      'repeated_set_tutorial_data_id',
      '执行入口（命令/终端/live-state/笔记本）每次都调用 setTutorialDataId，即使教程数据目录未变化（幂等调用仍进入运行时追踪）',
      { count: identityEntries.length, reasons: [...new Set(identityEntries.map(entry => entry.reason))].slice(0, 8) }
    );
  }

  const unattributed = entries.filter(entry => /^session:/.test(entry.reason || '') || entry.reason === 'operation');
  if (unattributed.length) {
    const ops = {};
    for (const entry of unattributed) ops[entry.op] = (ops[entry.op] || 0) + 1;
    addFinding(
      'unattributed_session_ops',
      '部分运行时调用缺少明确追踪原因（session:* / operation），包括后台 live-state 或 notebook 队列任务',
      { count: unattributed.length, ops }
    );
  }

  // Runtime process/session lifecycle summary.
  const lifecycle = {
    prepareSession: byOpCounts.prepareSession || 0,
    prepareWorkspaceDir: byOpCounts.prepareWorkspaceDir || 0,
    setPythonEnvironment: byOpCounts.setPythonEnvironment || 0,
    setTutorialDataId: byOpCounts.setTutorialDataId || 0,
    attachTerminal: byOpCounts.attachTerminal || 0,
    attachCommand: byOpCounts.attachCommand || 0,
    uploadScript: byOpCounts.uploadScript || 0,
    runCaptured: byOpCounts.runCaptured || 0,
    writeFiles: byOpCounts.writeFiles || 0,
    readFiles: byOpCounts.readFiles || 0,
    dispose: byOpCounts.dispose || 0,
    openProcess: byOpCounts.openProcess || 0,
    findPoll: pollEntries.length,
  };

  if (traceGaps) {
    addFinding(
      'trace_overflow',
      'trace 环形缓冲在某些动作期间溢出（seq 不连续），说明单步动作产生超过容量 400 的运行时调用',
      { gaps: traceGaps }
    );
  }

  const coverage = {
    tutorials: [...new Set(actions.map(action => action.before?.tutorialKey).filter(Boolean))],
    steps: [...new Set(actions.map(action => action.before?.tutorialKey && action.before?.stepId
      ? `${action.before.tutorialKey}/${action.before.stepId}`
      : null).filter(Boolean))],
    actionNames: actions.reduce((map, action) => {
      map[action.name] = (map[action.name] || 0) + 1;
      return map;
    }, {}),
    themes: [...new Set(actions.map(action => action.before?.theme).filter(Boolean))],
    locales: [...new Set(actions.map(action => action.before?.locale).filter(Boolean))],
    notebookActions: actions.filter(action => action.name.startsWith('notebook_')).length,
    devSettingsToggles: actions.filter(action => action.name === 'devtrace_settings').length,
    terminalWrites: actions.filter(action => action.meta?.terminalWrite).length,
    providers: [...new Set(entries.map(entry => entry.provider).filter(Boolean))].sort(),
    copyReadFiles: entries.filter(entry => entry.provider === 'simulated-ssh' && entry.op === 'readFiles').length,
  };

  return {
    seed,
    violations,
    findings,
    coverage,
    lifecycle,
    byReason: byReason.map(item => ({
      reason: item.reason,
      count: item.count,
      ops: item.ops,
      providers: item.providers,
      actions: [...item.actions].slice(0, 8),
    })),
    unattributed: unattributed.length,
    traceEntries: entries.length,
    pageErrors,
    consoleErrors,
    failedResponses,
    traceGaps,
  };
}

function printSeedReport(report) {
  const { seed, analysis, actions, executedCount, attempts } = report;
  console.log(`\n=== Seed ${seed}: ${executedCount} actions executed (${attempts} attempts) ===`);
  console.log(`  coverage: tutorials=${analysis.coverage.tutorials.join(',')}`);
  console.log(`            steps=${analysis.coverage.steps.join(', ')}`);
  console.log(`            themes=${analysis.coverage.themes.join(',')} locales=${analysis.coverage.locales.join(',')}`);
  console.log(`            providers=${analysis.coverage.providers.join(',')} terminalWrites=${analysis.coverage.terminalWrites} copyReadFiles=${analysis.coverage.copyReadFiles}`);
  console.log(`            actions=${JSON.stringify(analysis.coverage.actionNames)}`);
  console.log(`  lifecycle: ${JSON.stringify(analysis.lifecycle)}`);
  console.log(`  raw trace entries: ${analysis.traceEntries}`);
  console.log(`  trace reasons:`);
  for (const item of analysis.byReason.slice(0, 16)) {
    console.log(`    ${String(item.count).padStart(4)}  ${item.reason}  {${Object.entries(item.ops).map(([op, count]) => `${op}:${count}`).join(', ')}}`);
  }
  if (analysis.findings.length) {
    console.log(`  findings (${analysis.findings.length}):`);
    for (const item of analysis.findings) {
      console.log(`    - [${item.key}] x${item.count}: ${item.message}`);
      for (const example of item.examples.slice(0, 2)) {
        console.log(`        e.g. ${JSON.stringify(example)}`);
      }
    }
  } else {
    console.log('  findings: none');
  }
  if (analysis.violations.length) {
    console.log(`  VIOLATIONS (${analysis.violations.length}):`);
    for (const violation of analysis.violations.slice(0, 30)) {
      const action = violation.action ? ` action=#${violation.action.index}:${violation.action.name}(${violation.action.detail})` : '';
      const entry = violation.entry
        ? ` seq=${violation.entry.seq} ${violation.entry.provider}/${violation.entry.op}@${violation.entry.reason} ${violation.entry.detail || ''}`
        : '';
      console.log(`    ! [${violation.rule}] ${violation.message}${action}${entry}`);
    }
    if (analysis.violations.length > 30) {
      console.log(`    ... ${analysis.violations.length - 30} more violations`);
    }
  } else {
    console.log('  violations: none');
  }
  if (analysis.pageErrors.length) {
    console.log(`  page errors (${analysis.pageErrors.length}): ${analysis.pageErrors.slice(0, 5).join(' | ')}`);
  }
  const consoleIssues = analysis.consoleErrors.filter(text => !/ERR_ABORTED|WebSocket connection closed/i.test(text));
  if (analysis.consoleErrors.length) {
    console.log(`  console errors (${analysis.consoleErrors.length}): ${analysis.consoleErrors.slice(0, 5).join(' | ')}`);
  }
  if (report.expectedConsoleErrors.length) {
    const kinds = [...new Set(report.expectedConsoleErrors.map(text => {
      if (/SSH port is not open|status of 502/i.test(text)) return 'ssh_connect_fail';
      if (/command or notebook run is still active/i.test(text)) return 'commands_active';
      if (/ERR_ABORTED|WebSocket connection closed/i.test(text)) return 'aborted';
      const match = /status of (\d{3})/.exec(text);
      return match ? `http_${match[1]}` : 'other';
    }))];
    console.log(`  expected console errors (${report.expectedConsoleErrors.length}): ${kinds.join(', ')}`);
  }
  if (report.failedResponses?.length) {
    const groups = new Map();
    for (const item of report.failedResponses) {
      const key = `${item.method} ${item.path} -> ${item.status}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item.action || 'startup');
    }
    const summary = [...groups.entries()].map(([key, actions]) => (
      `${key} x${actions.length} [${[...new Set(actions)].slice(0, 4).join(', ')}]`
    )).join('; ');
    console.log(`  failed api responses: ${summary}`);
  }
  if (process.env.ML_RANDOM_DUMP_ACTIONS === '1') {
    for (const action of actions) {
      const ops = (action.entries || []).map(entry => `${entry.op}@${entry.reason}`).join(',');
      console.log(`    #${action.index} ${action.detail} | ${ops}`);
    }
  }
}

function startSimulatedSsh(index) {
  const raw = String(process.env.ML_RANDOM_START_SSH ?? '').toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(raw)) return true;
  if (['0', 'false', 'off', 'no'].includes(raw)) return false;
  return index % 2 === 0;
}

async function main() {
  if (!SEEDS.length) throw new Error('no valid seeds');
  const browser = await chromium.launch({ headless: !process.env.ML_RANDOM_HEADED });
  const reports = [];
  let failed = false;
  try {
    for (let index = 0; index < SEEDS.length; index += 1) {
      const seed = SEEDS[index];
      const report = await runSeed(browser, seed, { simulateSsh: startSimulatedSsh(index) });
      reports.push(report);
      printSeedReport(report);
      if (report.analysis.violations.length) failed = true;
      if (report.pageErrors.length) failed = true;
      if (report.analysis.consoleErrors.length) failed = true;
      if (report.executedCount < Math.ceil(ACTION_COUNT * 0.9)) {
        console.error(`Seed ${seed} executed only ${report.executedCount}/${ACTION_COUNT} actions`);
        failed = true;
      }
      if ((report.analysis.coverage.terminalWrites || 0) < 1) {
        console.error(`Seed ${seed} did not exercise a terminal command that writes a file`);
        failed = true;
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log('\n--- Random trace summary ---');
  for (const report of reports) {
    console.log(
      `seed ${report.seed}: actions=${report.executedCount} violations=${report.analysis.violations.length} findings=${report.analysis.findings.length} pageErrors=${report.pageErrors.length}`
    );
  }
  if (failed) {
    console.error('Random trace tests FAILED');
    process.exitCode = 1;
  } else {
    console.log(`Random trace tests: ${reports.length} seeds, ${SEEDS.length * ACTION_COUNT} actions`);
  }
}

await main();
