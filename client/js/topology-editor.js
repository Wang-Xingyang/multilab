/**
 * Direct-manipulation slicing-tree editor.
 *
 * Shows every panel kind the tutorial can show as an equal-split topology
 * (proportions are edited by dragging splitters in the real layout, not here).
 * Panels that are not currently displayed (hidden or absent in this step) stay
 * in their slot with an inactive style. Dragging a panel lifts it out
 * immediately so its siblings fill the gap; dropping it on another block's
 * left/right/top/bottom edge re-cuts that block, and dropping outside the
 * diagram restores the previous topology.
 */
import { t } from './messages.js';
import {
  PANEL_KINDS,
  dockPanel,
  equalSplitSizes,
  layoutTopology,
  panelIconSvg,
  pruneTopology,
} from './panel-topology.js';
import {
  applyPanelTopology,
  getPanelTopologyState,
  resetPanelTopology,
} from './panel-layout.js';

const DROP_SIDES = ['left', 'right', 'top', 'bottom'];

let els = null;
let editor = null;
let lastFocused = null;
let dragGhost = null;

function clearDragGhost() {
  if (!dragGhost) return;
  dragGhost.remove();
  dragGhost = null;
}

function createDragGhost(kind) {
  const ghost = document.createElement('div');
  ghost.className = 'topology-drag-ghost';
  const icon = document.createElement('span');
  icon.className = 'topology-drag-ghost-icon';
  icon.innerHTML = panelIconSvg(kind);
  const label = document.createElement('span');
  label.className = 'topology-drag-ghost-label';
  label.textContent = t(PANEL_KINDS[kind].labelKey);
  ghost.append(icon, label);
  document.body.append(ghost);
  return ghost;
}

function allKinds() {
  return editor ? editor.kinds : [];
}

function topologyTree(kinds = allKinds()) {
  return pruneTopology(editor.topology, kinds);
}

function moveKind(kind, targetKind, side) {
  if (!editor || kind === targetKind) return false;
  const nextTree = dockPanel(editor.topology, kind, targetKind, side);
  if (!nextTree) return false;
  editor.topology = nextTree;
  editor.selectedKind = null;
  return true;
}

function finishDrag() {
  if (!editor) return;
  editor.dragKind = null;
  editor.selectedKind = null;
  renderEditor();
}

function sideFromPoint(element, clientX, clientY) {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return 'right';
  const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const distances = { left: x, right: 1 - x, top: y, bottom: 1 - y };
  return DROP_SIDES.reduce((best, side) => (
    distances[side] < distances[best] ? side : best
  ), 'left');
}

function setDropSide(block, side) {
  for (const name of DROP_SIDES) block.classList.toggle(`drop-side-${name}`, name === side);
}

function clearDropSide(block) {
  for (const name of DROP_SIDES) block.classList.remove(`drop-side-${name}`);
}

function clearAllDropSides() {
  els?.canvas.querySelectorAll('.topology-block').forEach(clearDropSide);
}

function setBlockRect(block, rect) {
  block.style.left = `calc(${rect.x * 100}% + 2px)`;
  block.style.top = `calc(${rect.y * 100}% + 2px)`;
  block.style.width = `calc(${rect.w * 100}% - 4px)`;
  block.style.height = `calc(${rect.h * 100}% - 4px)`;
}

function reflowForDrag(dragKind) {
  const remaining = editor.kinds.filter(kind => kind !== dragKind);
  const tree = topologyTree(remaining);
  const layout = layoutTopology(tree, equalSplitSizes(tree));
  for (const block of els.canvas.querySelectorAll('.topology-block')) {
    const kind = block.dataset.kind;
    if (kind === dragKind) {
      block.classList.add('is-dragging');
      continue;
    }
    const rect = layout.rects[kind];
    if (rect) {
      block.classList.remove('is-dragging');
      setBlockRect(block, rect);
    } else {
      block.classList.add('is-dragging');
    }
  }
}

function handleBlockClick(kind, side) {
  if (!editor) return;
  if (editor.selectedKind === kind) {
    editor.selectedKind = null;
    renderEditor();
    return;
  }
  if (editor.selectedKind) {
    const sourceKind = editor.selectedKind;
    if (moveKind(sourceKind, kind, side)) renderEditor();
    return;
  }
  editor.selectedKind = kind;
  renderEditor();
}

function bindDragSource(element, kind) {
  element.addEventListener('dragstart', (e) => {
    if (!editor) return;
    editor.dragKind = kind;
    editor.selectedKind = null;
    e.dataTransfer?.setData('text/plain', kind);
    e.dataTransfer?.setData('application/x-ml-panel', kind);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    clearDragGhost();
    dragGhost = createDragGhost(kind);
    if (e.dataTransfer) {
      try {
        e.dataTransfer.setDragImage(dragGhost, dragGhost.offsetWidth / 2, dragGhost.offsetHeight / 2);
      } catch {
        // Ignore environments without native drag images.
      }
    }
    element.classList.add('is-dragging');
    reflowForDrag(kind);
  });
  element.addEventListener('dragend', () => {
    element.classList.remove('is-dragging');
    clearDragGhost();
    clearAllDropSides();
    if (editor?.dragKind) finishDrag();
  });
}

function makeBlock(kind, rect) {
  const block = document.createElement('button');
  block.type = 'button';
  block.className = 'topology-block has-panel';
  if (!editor.visibleKinds.includes(kind)) block.classList.add('is-inactive');
  block.dataset.kind = kind;
  block.draggable = true;
  setBlockRect(block, rect);
  const label = t('panelTopology.blockLabel', { panel: t(PANEL_KINDS[kind].labelKey) });
  block.title = label;
  block.setAttribute('aria-label', label);
  if (editor.selectedKind === kind) block.classList.add('is-selected');
  const icon = document.createElement('span');
  icon.className = 'topology-block-icon';
  icon.innerHTML = panelIconSvg(kind);
  const text = document.createElement('span');
  text.className = 'topology-block-label';
  text.textContent = t(PANEL_KINDS[kind].labelKey);
  block.append(icon, text);
  bindDragSource(block, kind);

  block.addEventListener('dragover', (e) => {
    if (!editor?.dragKind || editor.dragKind === kind) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    setDropSide(block, sideFromPoint(block, e.clientX, e.clientY));
  });
  block.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && block.contains(e.relatedTarget)) return;
    clearDropSide(block);
  });
  block.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearDropSide(block);
    if (!editor?.dragKind) return;
    const side = sideFromPoint(block, e.clientX, e.clientY);
    const dropKind = e.dataTransfer?.getData('application/x-ml-panel')
      || e.dataTransfer?.getData('text/plain')
      || editor.dragKind;
    if (!dropKind || dropKind === kind) {
      finishDrag();
      return;
    }
    moveKind(dropKind, kind, side);
    finishDrag();
  });
  block.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!editor) return;
    const side = e.detail === 0 ? 'right' : sideFromPoint(block, e.clientX, e.clientY);
    handleBlockClick(kind, side);
  });
  return block;
}

function renderCanvas() {
  els.canvas.replaceChildren();
  const tree = topologyTree();
  if (!tree) {
    const empty = document.createElement('div');
    empty.className = 'topology-empty';
    empty.textContent = t('panelTopology.noActive');
    els.canvas.append(empty);
    return;
  }
  const layout = layoutTopology(tree, equalSplitSizes(tree));
  for (const [kind, rect] of Object.entries(layout.rects)) {
    els.canvas.append(makeBlock(kind, rect));
  }
}

function renderEditor() {
  if (!els || !editor) return;
  renderCanvas();
}

function applyDraft() {
  if (!editor) return;
  if (!applyPanelTopology(editor.topology)) return;
  closeTopologyEditor();
}

export function initTopologyEditor() {
  if (els) return;
  const overlay = document.getElementById('topology-overlay');
  if (!overlay) return;
  els = {
    overlay,
    dialog: document.getElementById('topology-dialog'),
    shell: document.getElementById('panel-toggles-shell'),
    canvas: document.getElementById('topology-canvas'),
    reset: document.getElementById('topology-reset-btn'),
    cancel: document.getElementById('topology-cancel-btn'),
    apply: document.getElementById('topology-apply-btn'),
  };
  els.canvas.addEventListener('dragover', (e) => {
    if (!editor?.dragKind) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  });
  els.canvas.addEventListener('drop', (e) => {
    if (!editor?.dragKind) return;
    e.preventDefault();
    finishDrag();
  });
  els.overlay.addEventListener('dragover', (e) => {
    if (editor?.dragKind) e.preventDefault();
  });
  els.overlay.addEventListener('drop', (e) => {
    if (!editor?.dragKind) return;
    e.preventDefault();
    finishDrag();
  });
  els.apply.addEventListener('click', applyDraft);
  els.reset.addEventListener('click', () => {
    resetPanelTopology();
    closeTopologyEditor();
  });
  els.cancel.addEventListener('click', () => closeTopologyEditor());
  document.addEventListener('pointerdown', (e) => {
    if (!editor || els.overlay.hidden) return;
    if (els.overlay.contains(e.target) || els.shell?.contains(e.target)) return;
    closeTopologyEditor({ restoreFocus: false });
  });
  document.addEventListener('keydown', (e) => {
    if (!editor || els.overlay.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeTopologyEditor();
    }
  });
}

export function openTopologyEditor() {
  if (!els) initTopologyEditor();
  if (!els) return;
  const snapshot = getPanelTopologyState();
  if (!snapshot || !snapshot.kinds.length) return;
  lastFocused = document.activeElement;
  editor = {
    kinds: snapshot.kinds,
    topology: snapshot.topology,
    visibleKinds: [...(snapshot.visibleKinds || [])],
    selectedKind: null,
    dragKind: null,
  };
  els.overlay.hidden = false;
  renderEditor();
  els.dialog.focus({ preventScroll: true });
}

export function closeTopologyEditor({ restoreFocus = true } = {}) {
  if (!els || els.overlay.hidden) return;
  els.overlay.hidden = true;
  clearDragGhost();
  clearAllDropSides();
  editor = null;
  const target = lastFocused;
  lastFocused = null;
  if (restoreFocus && target && typeof target.focus === 'function') target.focus();
}
