/**
 * Global keyboard shortcuts.
 */
import { state } from './state.js';
import { runCode } from './commands.js';
import { saveFile } from './step-actions.js';
import { closeFilePicker } from './file-picker.js';
import { closeTutorialPicker } from './tutorial-catalog.js';
import { closeHostDrawer } from './host-drawer.js';

const COPY_REGION_SELECTOR = [
  '#test-results-body',
  '#pane-logs',
  '.tutorial-content',
  '.nb-outputs',
  '.nb-md-rendered',
  '.nb-code-static',
  '.nb-raw-static',
  '.preview-output',
  '.state-card',
  '.state-detail',
  '.diag-digest',
].join(', ');

let lastCopyRegion = null;

function editableTarget(target) {
  const el = target?.nodeType === 1 ? target : target?.parentElement;
  if (!el?.closest) return false;
  return Boolean(el.closest(
    'input, textarea, select, [contenteditable="true"], [contenteditable=""], .monaco-editor, .xterm'
  ));
}

function selectableRegion(el) {
  if (!el) return null;
  return getComputedStyle(el).userSelect === 'none' ? null : el;
}

function copyRegionForNode(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  if (!el?.closest) return null;
  const direct = selectableRegion(el.closest(COPY_REGION_SELECTOR));
  if (direct) return direct;
  if (el.closest('#pane-test-results')) return document.getElementById('test-results-body');
  return null;
}

function visibleRegion(el) {
  if (!el?.isConnected) return false;
  return el.getClientRects().length > 0;
}

function activeCopyRegion() {
  const selection = window.getSelection?.();
  for (const node of [selection?.anchorNode, selection?.focusNode]) {
    const region = copyRegionForNode(node);
    if (region && visibleRegion(region)) return region;
  }
  if (document.getElementById('logs-menu')?.classList.contains('open')) {
    const region = document.getElementById('pane-logs');
    if (visibleRegion(region)) return region;
  }
  if (visibleRegion(lastCopyRegion)) return lastCopyRegion;
  return null;
}

function selectCopyRegion(region) {
  const selection = window.getSelection?.();
  if (!selection) return false;
  const range = document.createRange();
  range.selectNodeContents(region);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function initShortcuts() {
  document.addEventListener('pointerdown', (e) => {
    lastCopyRegion = copyRegionForNode(e.target);
  }, true);

  document.addEventListener('keydown', (e) => {
    const key = String(e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (key === 'a' || e.code === 'KeyA')) {
      if (!editableTarget(e.target) && !editableTarget(document.activeElement)) {
        const region = activeCopyRegion();
        if (region && selectCopyRegion(region)) {
          e.preventDefault();
          return;
        }
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCode(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveFile(); }
    if (e.key === 'Escape') {
      const pick = document.getElementById('file-picker-overlay');
      const envMenu = document.getElementById('env-menu');
      const openMenu = document.querySelector('header .menu.open');
      if (pick?.style.display === 'block') { closeFilePicker(); e.preventDefault(); }
      else if (document.getElementById('tutorial-picker')?.classList.contains('open')) { closeTutorialPicker(); e.preventDefault(); }
      else if (envMenu?.classList.contains('open')) { closeHostDrawer(); e.preventDefault(); }
      else if (openMenu) {
        openMenu.classList.remove('open');
        openMenu.querySelector('.menu-trigger')?.setAttribute('aria-expanded', 'false');
        e.preventDefault();
      }
    }
  });
}
