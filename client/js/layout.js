import { state } from './state.js';
import { layoutTopology, clampSplitRatio } from './panel-topology.js';

// 拖拽期间禁止 iframe 吞掉 mousemove/mouseup，并保持统一光标。
function startResizeDrag(handle, cursor, { onMove, onEnd }) {
  let ended = false;
  handle.classList.add('active');
  document.body.style.cursor = cursor;
  document.body.classList.add('is-resizing');
  function move(event) {
    onMove(event);
  }
  function cleanup() {
    if (ended) return;
    ended = true;
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', cleanup);
    window.removeEventListener('blur', cleanup);
    handle.classList.remove('active');
    document.body.style.cursor = '';
    document.body.classList.remove('is-resizing');
    onEnd?.();
  }
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', cleanup);
  window.addEventListener('blur', cleanup);
}

let mainEl = null;
let editorColumn = null;
let fileTreePanel = null;
let testResultsPanel = null;
let testResultsHandle = null;

let activeTree = null;
let currentSizes = {};
let activeLayout = { rects: {}, splits: [] };
let callbacks = {};
const splitterEls = new Map();

function splitterIdFor(split) {
  if (split.dir === 'v') {
    if (split.aLeaf === 'tutorial' || split.bLeaf === 'tutorial') return 'drag-v';
    if (
      (split.aLeaf === 'editor' && split.bLeaf === 'preview')
      || (split.aLeaf === 'preview' && split.bLeaf === 'editor')
    ) return 'drag-v-preview';
    return '';
  }
  if (split.aLeaf === 'terminal' || split.bLeaf === 'terminal') return 'drag-h';
  return '';
}

function applySplitterPosition(el, split, mainRect) {
  if (!el) return;
  if (mainRect.width <= 0 || mainRect.height <= 0) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  if (split.dir === 'v') {
    el.style.left = `${split.boundary * mainRect.width}px`;
    el.style.top = `${split.rect.y * mainRect.height}px`;
    el.style.height = `${split.rect.h * mainRect.height}px`;
    el.style.width = '';
  } else {
    el.style.top = `${split.boundary * mainRect.height}px`;
    el.style.left = `${split.rect.x * mainRect.width}px`;
    el.style.width = `${split.rect.w * mainRect.width}px`;
    el.style.height = '';
  }
}

function bindSplitterDrag(el) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const dir = el.dataset.dir;
    const path = el.dataset.splitterPath;
    const split = activeLayout.splits.find(item => item.path === path);
    if (!split || !activeTree || (dir !== 'v' && dir !== 'h')) return;
    e.preventDefault();
    const mainRect = mainEl.getBoundingClientRect();
    if (mainRect.width <= 0 || mainRect.height <= 0) return;
    const startSizes = { ...currentSizes };
    startResizeDrag(el, dir === 'v' ? 'col-resize' : 'row-resize', {
      onMove(ev) {
        const rect = split.rect;
        let ratio = null;
        if (dir === 'v') {
          const nodeLeft = mainRect.left + rect.x * mainRect.width;
          const nodeW = rect.w * mainRect.width;
          if (nodeW > 0) ratio = clampSplitRatio((ev.clientX - nodeLeft) / nodeW);
        } else {
          const nodeTop = mainRect.top + rect.y * mainRect.height;
          const nodeH = rect.h * mainRect.height;
          if (nodeH > 0) ratio = clampSplitRatio((ev.clientY - nodeTop) / nodeH);
        }
        if (ratio == null) return;
        currentSizes = { ...startSizes, [path]: ratio };
        activeLayout = layoutTopology(activeTree, currentSizes);
        callbacks.onSplitChange?.(path, ratio, currentSizes);
        callbacks.onRects?.(activeLayout.rects);
        updateSplitterPositions(activeLayout.splits);
      },
      onEnd() {
        const finalRatio = currentSizes[path];
        callbacks.onSplitCommit?.(path, finalRatio, currentSizes);
        state.fitAddon && state.fitAddon.fit();
        if (state.editor) state.editor.layout();
      },
    });
  });
}

function updateSplitterPositions(splits) {
  if (!mainEl) return;
  const mainRect = mainEl.getBoundingClientRect();
  for (const split of splits) {
    const el = splitterEls.get(split.path);
    if (el) applySplitterPosition(el, split, mainRect);
  }
}

function renderSplitters(splits) {
  if (!mainEl) return;
  const nextPaths = new Set(splits.map(split => split.path));
  for (const [path, el] of [...splitterEls.entries()]) {
    if (!nextPaths.has(path)) {
      el.remove();
      splitterEls.delete(path);
    }
  }
  const mainRect = mainEl.getBoundingClientRect();
  for (const split of splits) {
    let el = splitterEls.get(split.path);
    if (!el) {
      el = document.createElement('div');
      el.className = `drag-handle-${split.dir} main-splitter`;
      el.dataset.splitterPath = split.path;
      el.dataset.dir = split.dir;
      bindSplitterDrag(el);
      splitterEls.set(split.path, el);
    }
    const legacyId = splitterIdFor(split);
    if (legacyId) el.id = legacyId;
    else el.removeAttribute('id');
    el.classList.toggle('drag-handle-v', split.dir === 'v');
    el.classList.toggle('drag-handle-h', split.dir === 'h');
    el.dataset.splitterPath = split.path;
    el.dataset.dir = split.dir;
    applySplitterPosition(el, split, mainRect);
    if (el.parentElement !== mainEl) mainEl.appendChild(el);
  }
}

function clearSplitters() {
  for (const el of splitterEls.values()) el.remove();
  splitterEls.clear();
}

function refreshActiveLayout() {
  if (!mainEl) return;
  if (!activeTree) {
    activeLayout = { rects: {}, splits: [] };
    clearSplitters();
    callbacks.onRects?.({});
    return;
  }
  activeLayout = layoutTopology(activeTree, currentSizes);
  callbacks.onRects?.(activeLayout.rects);
  renderSplitters(activeLayout.splits);
}

/**
 * Apply the active (already pruned) slicing tree to the real layout.
 * Panels stay direct children of main; leaf rects become percentage boxes.
 */
export function applyPanelTreeLayout({
  tree = null,
  sizes = {},
  onRects = null,
  onSplitChange = null,
  onSplitCommit = null,
} = {}) {
  activeTree = tree;
  currentSizes = { ...(sizes || {}) };
  callbacks = { onRects, onSplitChange, onSplitCommit };
  refreshActiveLayout();
}

// 可拖拽分隔线。导出为显式 initLayout(), 由 app.js 调用,
// 而非靠 import 副作用执行。
export function initLayout() {
  mainEl = document.getElementById('main-layout') || document.querySelector('main');
  editorColumn = document.getElementById('editor-column');
  fileTreePanel = document.getElementById('file-tree-panel');
  testResultsPanel = document.getElementById('pane-test-results');
  testResultsHandle = document.getElementById('drag-h-results');

  // editor | file-tree (accessory inside the editor column)
  let treeW = parseFloat(localStorage.getItem('ml-tree-w')) || 200;
  function applyTreeW() {
    if (fileTreePanel) fileTreePanel.style.width = treeW + 'px';
  }
  applyTreeW();
  const dragTree = document.getElementById('drag-v-tree');
  if (dragTree) {
    dragTree.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = treeW;
      startResizeDrag(dragTree, 'col-resize', {
        onMove(ev) {
          treeW = Math.max(140, Math.min(360, startW - (ev.clientX - startX)));
          applyTreeW();
        },
        onEnd() {
          localStorage.setItem('ml-tree-w', String(Math.round(treeW)));
        },
      });
    });
  }

  // 检查结果面板: 向上拖大 / 向下拖小, 高度持久化
  let savedResultsH = parseFloat(localStorage.getItem('ml-results-h'));
  let resultsH = Number.isFinite(savedResultsH) && savedResultsH > 0 ? savedResultsH : null;
  function applyResultsH() {
    if (!testResultsPanel || resultsH == null || !editorColumn) return;
    const columnH = editorColumn.getBoundingClientRect().height || 0;
    const maxH = columnH > 0 ? Math.max(120, columnH - 110) : Math.max(120, resultsH);
    const clamped = Math.max(96, Math.min(maxH, resultsH));
    testResultsPanel.style.flex = `0 0 ${clamped}px`;
  }
  applyResultsH();
  window.addEventListener('resize', () => {
    applyResultsH();
    if (activeTree) {
      activeLayout = layoutTopology(activeTree, currentSizes);
      callbacks.onRects?.(activeLayout.rects);
      renderSplitters(activeLayout.splits);
    }
  });
  if (testResultsHandle && testResultsPanel) {
    testResultsHandle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startY = e.clientY;
      const startH = testResultsPanel.getBoundingClientRect().height;
      let nextH = startH;
      let moved = false;
      startResizeDrag(testResultsHandle, 'row-resize', {
        onMove(ev) {
          moved = true;
          const dy = ev.clientY - startY;
          const columnH = editorColumn.getBoundingClientRect().height;
          const maxH = Math.max(120, columnH - 110);
          nextH = Math.max(96, Math.min(maxH, startH - dy));
          resultsH = nextH;
          applyResultsH();
        },
        onEnd() {
          if (!moved) return;
          resultsH = nextH;
          applyResultsH();
          localStorage.setItem('ml-results-h', String(Math.round(nextH)));
          if (state.editor) state.editor.layout();
        },
      });
    });
  }
}
