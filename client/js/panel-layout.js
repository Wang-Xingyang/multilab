import {
  state,
  FALLBACK_PANELS,
  currentTutorialKey,
  currentStepObj,
  effectiveStepAccess,
  stepCommand,
  stepCommandEnabled,
  stepPreviewSource,
  runtimeBusy,
  runtimeInterruptible,
} from './state.js';
import { t } from './messages.js';
import { normalizeProgress, isNewerProgress } from '../../shared/step-state-machine.js';
import { renderProgressStrip } from './views/stepBarView.js';
import { renderProgressSummary } from './views/progressView.js';
import { applyPanelTreeLayout } from './layout.js';
import { applyPanelAccessUi } from './lab-access-ui.js';
import { applyEditorReadOnly } from './progress.js';
import {
  PANEL_KINDS,
  PANEL_KIND_ORDER,
  defaultTopology,
  defaultSplitSizes,
  maxMinSideSplitSizes,
  formatTopology,
  pruneTopology,
  readPanelPrefs,
  layoutTopology,
  validateTopology,
  writePanelPrefs,
} from './panel-topology.js';
import { MAX_STEP_PANELS } from '../../shared/panels.js';

const panelHooks = {
  selectStep: null,
  refreshTree: null,
  onCommandsApplied: null,
  onPreviewShown: null,
  onLayoutApplied: null,
};

const PANEL_TYPE_TO_KIND = Object.fromEntries(
  PANEL_KIND_ORDER.map(kind => [PANEL_KINDS[kind].panelType, kind])
);

const PANEL_ELEMENT_IDS = {
  tutorial: 'tutorial-panel',
  editor: 'editor-column',
  preview: 'preview-column',
  terminal: 'terminal-wrap',
  notebook: 'notebook-panel',
};

const COMMAND_BUTTONS = [
  { id: 'run-btn', titleKey: 'chrome.run', actionKey: 'chrome.runLabel' },
  { id: 'test-btn', titleKey: 'chrome.test', actionKey: 'chrome.testLabel' },
  { id: 'preview-btn', titleKey: 'chrome.preview', actionKey: 'chrome.previewLabel' },
  { id: 'revert-btn', titleKey: 'chrome.revert', actionKey: 'chrome.resetLabel' },
  { id: 'solution-btn', titleKey: 'chrome.solution', actionKey: 'chrome.solutionAction' },
];

let panelState = null;

// Avoid flashing the interrupt button for short commands (and for the sync
// window right after their prompt): only reveal it once a genuinely running
// command has lasted long enough, and hide it immediately on syncing.
const BUSY_UI_DELAY_MS = 300;
const INTERRUPT_REVEAL_DELAY_MS = BUSY_UI_DELAY_MS;
let busyUiTimer = null;
let busyUiSettled = false;
let interruptRevealTimer = null;
let interruptRevealed = false;

// Debounce only the busy-driven visual state of the step command buttons:
// short commands finish before the delay and never flicker disabled/tooltips.
// The logical runtimeBusy() used by click handlers and state transitions stays
// immediate.
function settledBusy() {
  const busy = runtimeBusy();
  if (busy) {
    if (!busyUiSettled && busyUiTimer === null) {
      busyUiTimer = setTimeout(() => {
        busyUiTimer = null;
        if (runtimeBusy()) {
          busyUiSettled = true;
          applyStepCommands();
        }
      }, BUSY_UI_DELAY_MS);
    }
  } else {
    if (busyUiTimer !== null) {
      clearTimeout(busyUiTimer);
      busyUiTimer = null;
    }
    busyUiSettled = false;
  }
  return busy && busyUiSettled;
}

function syncInterruptVisibility() {
  const active = runtimeInterruptible();
  if (active) {
    if (!interruptRevealed && interruptRevealTimer === null) {
      interruptRevealTimer = setTimeout(() => {
        interruptRevealTimer = null;
        if (runtimeInterruptible()) {
          interruptRevealed = true;
          applyStepCommands();
        }
      }, INTERRUPT_REVEAL_DELAY_MS);
    }
  } else {
    if (interruptRevealTimer !== null) {
      clearTimeout(interruptRevealTimer);
      interruptRevealTimer = null;
    }
    interruptRevealed = false;
  }
  return active && interruptRevealed;
}

function storageOrNull() {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function commandTooltip(spec, { disabled, lecture, busy = runtimeBusy() }) {
  const action = t(spec.actionKey);
  if (!disabled) return t(spec.titleKey);
  if (state.stepLoading) return t('chrome.tooltipLoading');
  if (busy) return t('chrome.tooltipBusy', { action });
  const accessState = effectiveStepAccess();
  if (!accessState.runtimeAvailable) return t('chrome.tooltipNeedsLab', { action });
  if (lecture) return t('chrome.tooltipLecture', { action });
  if (!accessState.previousComplete) return t('chrome.tooltipLocked', { action });
  return t('chrome.tooltipUnavailable', { action });
}

export function setPanelHooks(hooks = {}) {
  if (hooks.selectStep) panelHooks.selectStep = hooks.selectStep;
  if (hooks.refreshTree) panelHooks.refreshTree = hooks.refreshTree;
  if (hooks.onCommandsApplied) panelHooks.onCommandsApplied = hooks.onCommandsApplied;
  if (hooks.onPreviewShown) panelHooks.onPreviewShown = hooks.onPreviewShown;
  if (hooks.onLayoutApplied) panelHooks.onLayoutApplied = hooks.onLayoutApplied;
}

export function getPanelDecls() {
  const stepPanels = currentStepObj()?.ui_panels?.panels;
  if (Array.isArray(stepPanels) && stepPanels.length) return stepPanels;
  if (Array.isArray(state.currentTutorial?.ui_panels?.panels) && state.currentTutorial.ui_panels.panels.length) {
    return state.currentTutorial.ui_panels.panels;
  }
  const panels = state.currentTutorial?.default_panels;
  return Array.isArray(panels) && panels.length ? panels : FALLBACK_PANELS;
}

export function panelDecl(type) {
  return getPanelDecls().find(panel => panel.type === type) || null;
}

export function panelDeclared(type) {
  return Boolean(panelDecl(type));
}

export function previewPanelAvailable(step = currentStepObj()) {
  return Boolean(stepPreviewSource(step) && panelDecl('web-preview'));
}

export function notebookPanelAvailable(step = currentStepObj()) {
  return Boolean(step?.notebook_file && panelDecl('notebook'));
}

function kindsFromPanelList(list, target) {
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    const type = typeof entry === 'string' ? entry : entry?.type;
    const kind = PANEL_TYPE_TO_KIND[type];
    if (kind) target.add(kind);
  }
}

/** All panel kinds a tutorial can ever show, gathered from package and step declarations. */
export function getTutorialPanelKinds(tutorial = state.currentTutorial) {
  if (!tutorial) return [];
  const kinds = new Set();
  kindsFromPanelList(tutorial.default_panels, kinds);
  kindsFromPanelList(tutorial.ui_panels?.panels, kinds);
  for (const step of tutorial.steps || []) {
    kindsFromPanelList(step.panels, kinds);
    kindsFromPanelList(step.ui_panels?.panels, kinds);
  }
  if (!kinds.size) kindsFromPanelList(FALLBACK_PANELS, kinds);
  return PANEL_KIND_ORDER.filter(kind => kinds.has(kind)).slice(0, MAX_STEP_PANELS);
}

function getStepAvailableKinds() {
  return PANEL_KIND_ORDER.filter(kind => {
    if (kind === 'preview' && !previewPanelAvailable()) return false;
    if (kind === 'notebook' && !notebookPanelAvailable()) return false;
    return Boolean(panelDecl(PANEL_KINDS[kind].panelType));
  }).slice(0, MAX_STEP_PANELS);
}

function emptyVisibilityMap() {
  const visibility = {};
  for (const kind of PANEL_KIND_ORDER) visibility[kind] = null;
  return visibility;
}

function ensurePanelState() {
  if (!state.currentTutorial) {
    panelState = null;
    return null;
  }
  const key = currentTutorialKey();
  if (panelState && panelState.tutorialKey === key) return panelState;
  const kinds = getTutorialPanelKinds();
  const prefs = readPanelPrefs(storageOrNull(), key, kinds);
  const topology = prefs.topology || defaultTopology(kinds);
  const sizes = prefs.topology ? prefs.sizes : defaultSplitSizes(topology);
  panelState = { tutorialKey: key, kinds, topology, sizes };
  state.panelVisibility = { ...emptyVisibilityMap(), ...prefs.visibility };
  return panelState;
}

export function isPanelVisible(kind) {
  const meta = PANEL_KINDS[kind];
  if (!meta) return false;
  const decl = panelDecl(meta.panelType);
  if (!decl) return false;
  if (kind === 'preview' && !previewPanelAvailable()) return false;
  if (kind === 'notebook' && !notebookPanelAvailable()) return false;
  if (kind === 'preview' && state.previewForcedOpen) return true;
  const pref = state.panelVisibility?.[kind];
  if (typeof pref === 'boolean') return pref;
  return !decl.hidden;
}

function persistPanelPrefs() {
  if (!state.currentTutorial || !panelState) return;
  const visibility = {};
  for (const kind of PANEL_KIND_ORDER) {
    const value = state.panelVisibility?.[kind];
    if (typeof value === 'boolean') visibility[kind] = value;
  }
  writePanelPrefs(storageOrNull(), panelState.tutorialKey, {
    visibility,
    topology: panelState.topology,
    sizes: panelState.sizes,
  });
}

/** Snapshot for the topology editor: full tutorial tree and currently shown leaf kinds. */
export function getPanelTopologyState() {
  const current = ensurePanelState();
  if (!current) return null;
  const visible = new Set(getStepAvailableKinds().filter(isPanelVisible));
  return {
    kinds: [...current.kinds],
    topology: current.topology,
    visibleKinds: current.kinds.filter(kind => visible.has(kind)),
  };
}

/** Persist a finished topology draft; changed topology resets split ratios to defaults. */
export function applyPanelTopology(topology) {
  const current = ensurePanelState();
  if (!current) return false;
  let nextTopology = current.topology;
  if (topology != null) {
    const valid = validateTopology(topology, current.kinds);
    if (!valid) return false;
    nextTopology = valid;
  }
  const changed = formatTopology(current.topology) !== formatTopology(nextTopology);
  current.topology = nextTopology;
  if (changed) current.sizes = defaultSplitSizes(nextTopology);
  persistPanelPrefs();
  applyPanelLayout();
  return true;
}

export function resetPanelTopology() {
  const current = ensurePanelState();
  if (!current) return;
  current.topology = defaultTopology(current.kinds);
  current.sizes = defaultSplitSizes(current.topology);
  persistPanelPrefs();
  applyPanelLayout();
}

function applyRectsToPanels(rects = {}) {
  for (const kind of PANEL_KIND_ORDER) {
    const id = PANEL_ELEMENT_IDS[kind];
    if (!id) continue;
    const el = document.getElementById(id);
    if (!el) continue;
    const rect = rects?.[kind];
    if (kind === 'preview') {
      const show = Boolean(rect);
      el.classList.toggle('visible', show);
      if (!show) {
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        continue;
      }
    } else if (!rect) {
      el.style.display = 'none';
      el.style.left = '';
      el.style.top = '';
      el.style.width = '';
      el.style.height = '';
      continue;
    } else {
      el.style.display = '';
    }
    el.style.left = `${rect.x * 100}%`;
    el.style.top = `${rect.y * 100}%`;
    el.style.width = `${rect.w * 100}%`;
    el.style.height = `${rect.h * 100}%`;
  }
}

function renderPanelToggles(mapRects = {}) {
  const host = document.getElementById('panel-toggles');
  if (!host) return;
  const shell = document.getElementById('panel-toggles-shell');
  if (!state.currentTutorial) {
    host.replaceChildren();
    host.hidden = true;
    if (shell) shell.hidden = true;
    return;
  }
  const available = getStepAvailableKinds();
  const existing = new Map(
    [...host.querySelectorAll('.panel-toggle')].map(el => [el.dataset.panelToggle, el])
  );
  const buttons = [];
  for (const kind of available) {
    const meta = PANEL_KINDS[kind];
    const label = t(meta.labelKey);
    const visible = isPanelVisible(kind);
    const action = t(visible ? 'panelToggle.hide' : 'panelToggle.show', { panel: label });
    let button = existing.get(kind);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'panel-toggle';
      button.dataset.panelToggle = kind;
    }
    existing.delete(kind);
    button.title = action;
    button.setAttribute('aria-label', action);
    button.setAttribute('aria-pressed', visible ? 'true' : 'false');
    button.classList.toggle('is-active', visible);
    const rect = mapRects?.[kind];
    if (rect) {
      button.style.display = '';
      button.style.left = `calc(${rect.x * 100}% + 1px)`;
      button.style.top = `calc(${rect.y * 100}% + 1px)`;
      button.style.width = `calc(${rect.w * 100}% - 2px)`;
      button.style.height = `calc(${rect.h * 100}% - 2px)`;
    } else {
      button.style.display = 'none';
    }
    buttons.push(button);
  }
  for (const leftover of existing.values()) leftover.remove();
  buttons.forEach((button, index) => {
    const current = host.children[index];
    if (current !== button) host.insertBefore(button, current || null);
  });
  while (host.children.length > buttons.length) host.lastElementChild.remove();
  host.hidden = buttons.length === 0;
  if (shell) shell.hidden = buttons.length === 0;
}

export function applyProgressToUi() {
  renderProgressStrip(state.currentTutorial, state.currentProgress, {
    currentStepIndex: state.currentStep,
    onSelectStep: panelHooks.selectStep,
  });
  const summary = document.getElementById('save-progress-summary');
  if (summary) {
    summary.innerHTML = renderProgressSummary(
      state.currentTutorial,
      state.currentProgress,
      state.currentStep
    );
  }
}

export function applyStepCommands() {
  const step = currentStepObj();
  const lecture = state.currentStepAccess?.needs_edit === false || step?.needs_edit === false;
  const previewSource = stepPreviewSource(step);
  const previewAvailable = previewPanelAvailable(step);
  const setShown = (id, shown) => {
    const el = document.getElementById(id);
    if (el) el.style.display = shown ? '' : 'none';
  };
  const setDisabled = (id, disabled) => {
    const el = document.getElementById(id);
    if (el) el.disabled = Boolean(disabled);
  };
  setShown('run-btn', Boolean(stepCommand(step, 'run')));
  setShown('test-btn', Boolean(stepCommand(step, 'test')));
  setShown('preview-btn', previewAvailable);
  const interruptShown = syncInterruptVisibility();
  setShown('interrupt-btn', interruptShown);
  const editor = panelDecl('editor');
  const revertShown = Boolean(editor && !editor.hidden && !lecture);
  const solutionShown = Boolean(state.currentStepAccess?.has_solution && !lecture);
  setShown('revert-btn', revertShown);
  setShown('solution-btn', solutionShown);
  setShown('step-cmds-sep', revertShown || solutionShown);
  const busyUi = settledBusy();
  setDisabled('run-btn', !stepCommandEnabled('run', { busy: busyUi }));
  setDisabled('preview-btn', !previewAvailable || (previewSource === 'static'
    ? Boolean(state.stepLoading)
    : !stepCommandEnabled('preview', { busy: busyUi })));
  setDisabled('test-btn', !stepCommandEnabled('test', { busy: busyUi }));
  setDisabled('revert-btn', !stepCommandEnabled('revert', { busy: busyUi }));
  setDisabled('solution-btn', !stepCommandEnabled('solution', { busy: busyUi }));
  setDisabled('interrupt-btn', !interruptShown);
  const liveStateStaticPreview = previewSource === 'static' && Boolean(step?.live_state);
  for (const spec of COMMAND_BUTTONS) {
    const el = document.getElementById(spec.id);
    if (!el) continue;
    const text = spec.id === 'preview-btn' && previewSource === 'static'
      ? (state.stepLoading
        ? t('chrome.tooltipLoading')
        : t(liveStateStaticPreview ? 'chrome.previewLiveState' : 'chrome.previewStatic'))
      : commandTooltip(spec, { disabled: el.disabled, lecture, busy: busyUi });
    el.title = text;
    el.setAttribute('aria-label', text);
  }
  applyPanelAccessUi();
  applyEditorReadOnly();
  panelHooks.onCommandsApplied?.();
}

export function applyProgress(progress) {
  if (!progress) return false;
  const next = normalizeProgress(progress);
  if (!isNewerProgress(state.currentProgress, next)) return false;
  state.currentProgress = next;
  applyProgressToUi();
  applyStepCommands();
  return true;
}

function applyPendingLayout() {
  document.body.classList.add('panels-pending');
  document.body.classList.remove('tutorial-collapsed');
  panelState = null;
  applyPanelTreeLayout({ tree: null });
  const tutorialEl = document.getElementById('tutorial-panel');
  if (tutorialEl) {
    tutorialEl.style.display = '';
    tutorialEl.style.left = '0%';
    tutorialEl.style.top = '0%';
    tutorialEl.style.width = '100%';
    tutorialEl.style.height = '100%';
  }
  for (const kind of ['editor', 'preview', 'terminal', 'notebook']) {
    const el = document.getElementById(PANEL_ELEMENT_IDS[kind]);
    if (!el) continue;
    el.style.display = kind === 'preview' ? '' : 'none';
    el.classList.remove('visible');
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.height = '';
  }
}

export function applyPanelLayout() {
  if (!state.currentTutorial) {
    applyPendingLayout();
    renderPanelToggles({});
    applyStepCommands();
    applyProgressToUi();
    if (state.editor) state.editor.layout();
    panelHooks.onLayoutApplied?.();
    return;
  }
  document.body.classList.remove('panels-pending');
  const current = ensurePanelState();
  const stepAvailable = getStepAvailableKinds();
  const activeKinds = stepAvailable.filter(kind => isPanelVisible(kind));
  const activeTree = pruneTopology(current.topology, activeKinds);
  const tutorialVisible = activeKinds.includes('tutorial');
  document.body.classList.toggle('tutorial-collapsed', Boolean(panelDecl('tutorial')) && !tutorialVisible);

  applyPanelTreeLayout({
    tree: activeTree,
    sizes: current.sizes,
    onRects: (rects) => applyRectsToPanels(rects),
    onSplitChange: (path, ratio, sizes) => {
      if (!panelState) return;
      panelState.sizes = { ...sizes };
    },
    onSplitCommit: (path, ratio, sizes) => {
      if (!panelState) return;
      panelState.sizes = { ...sizes };
      persistPanelPrefs();
    },
  });

  const mapTree = pruneTopology(current.topology, stepAvailable);
  const mapRects = layoutTopology(mapTree, maxMinSideSplitSizes(mapTree)).rects;
  renderPanelToggles(mapRects);

  const showEditor = activeKinds.includes('editor');
  const showFileTree = showEditor;
  const treePanel = document.getElementById('file-tree-panel');
  const dragTree = document.getElementById('drag-v-tree');
  const treeCollapsed = state.fileTreeCollapsed;
  if (treePanel && dragTree) {
    treePanel.classList.toggle('visible', showFileTree);
    treePanel.classList.toggle('collapsed', treeCollapsed);
    dragTree.style.display = (showFileTree && !treeCollapsed) ? '' : 'none';
  }
  const treeToggle = document.getElementById('tab-show-tree-btn');
  if (treeToggle) {
    treeToggle.style.display = showFileTree ? 'flex' : 'none';
    treeToggle.classList.toggle('is-open', showFileTree && !treeCollapsed);
    treeToggle.title = t('files.treeTitle');
    treeToggle.setAttribute('aria-label', t('files.toggleTree'));
    treeToggle.setAttribute('aria-pressed', showFileTree && !treeCollapsed ? 'true' : 'false');
  }
  if (showFileTree && !treeCollapsed) {
    const body = document.getElementById('file-tree-body');
    if (body && !body.querySelector('.file-tree-item')) panelHooks.refreshTree?.(false);
  }

  applyStepCommands();
  applyProgressToUi();
  if (state.editor) state.editor.layout();
  panelHooks.onLayoutApplied?.();
}

export function setFileTreeCollapsed(collapsed) {
  state.fileTreeCollapsed = collapsed;
  applyPanelLayout();
  if (!collapsed) panelHooks.refreshTree?.(false);
  if (state.fitAddon) state.fitAddon.fit();
}

export function toggleFileTree() {
  setFileTreeCollapsed(!state.fileTreeCollapsed);
}

export function togglePanelVisibility(kind) {
  const meta = PANEL_KINDS[kind];
  if (!meta || !panelDecl(meta.panelType)) return;
  if (kind === 'preview' && !previewPanelAvailable()) return;
  if (kind === 'notebook' && !notebookPanelAvailable()) return;
  ensurePanelState();
  const next = !isPanelVisible(kind);
  if (kind === 'preview' && !next) state.previewForcedOpen = false;
  state.panelVisibility = {
    ...(state.panelVisibility || {}),
    [kind]: next,
  };
  persistPanelPrefs();
  applyPanelLayout();
  if (state.fitAddon) state.fitAddon.fit();
  if (kind === 'preview' && next) panelHooks.onPreviewShown?.();
}
