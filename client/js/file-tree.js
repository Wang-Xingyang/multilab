/**
 * File tree panel (center-right, opens left of a fixed toggle rail).
 *
 * Decoupled from files.js: the "open file" action is injected via
 * setFileTreeOpenHandler so this module never imports files.js,
 * avoiding a circular dependency (files.js -> file-tree.js -> files.js).
 *
 * The tree auto-refreshes via tutorial-scoped events pushed from the host over
 * the existing /ws (type 'tutorial_event'): workspace changes, command
 * completion, and step lifecycle notifications all converge there. Callers may
 * also invoke refreshFileTree() directly after known local mutations (save,
 * step load). A visibilitychange listener refreshes once when the tab refocuses.
 *
 * Directories are collapsible: clicking a dir toggles its children. The
 * collapsed set is module-level state, preserved across refreshes.
 *
 * All paths go through the same entry point. A signature comparison skips the
 * DOM rebuild when the entry list is unchanged, preventing visual noise and
 * scroll jumps. A refresh requested while a fetch is in flight is queued as
 * one trailing refresh instead of overlapping requests.
 */
import { state, captureStepIdentity, isSameStepIdentity } from './state.js';
import { apiGet } from './api.js';
import { t } from './messages.js';
import { errorMessage } from './errors.js';
import { panelDeclared } from './panel-layout.js';
import { fileTabIcon } from './tab-icons.js';
import { renderErrorStateHtml } from './views/stateView.js';

let openHandler = null;

// Collapsed directory paths (preserved across refreshes).
const collapsedDirs = new Set();
// Last fetched entries — used for re-render on dir toggle without refetch.
let lastEntries = [];

export function setFileTreeOpenHandler(fn) {
  openHandler = typeof fn === 'function' ? fn : null;
}

export function highlightFileTreePath(filePath) {
  state.fileTreeActivePath = filePath || null;
  document.querySelectorAll('#file-tree-body .file-tree-item.file').forEach(el => {
    el.classList.toggle('active', el.dataset.path === state.fileTreeActivePath);
  });
}

/** True if path lives beneath a collapsed directory. */
function isUnderCollapsed(path) {
  for (const d of collapsedDirs) {
    if (path.startsWith(d + '/')) return true;
  }
  return false;
}

export function renderFileTree(entries) {
  const body = document.getElementById('file-tree-body');
  body.innerHTML = '';
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'file-tree-empty';
    empty.textContent = t('files.emptyWorkspace');
    body.appendChild(empty);
    return;
  }
  entries.forEach(entry => {
    if (isUnderCollapsed(entry.path)) return;
    const depth = entry.relative.split('/').length - 1;
    const item = document.createElement('div');
    item.className = `file-tree-item ${entry.type === 'dir' ? 'dir' : 'file'}`;
    if (entry.type === 'dir' && collapsedDirs.has(entry.path)) {
      item.classList.add('collapsed');
    }
    item.style.setProperty('--depth', String(depth));
    item.dataset.path = entry.path;
    if (entry.binary) item.dataset.binary = 'true';
    item.title = entry.relative;
    if (entry.type !== 'dir') item.appendChild(fileTabIcon(entry.name, 13));
    const label = document.createElement('span');
    label.className = 'file-tree-name';
    label.textContent = entry.name;
    item.appendChild(label);
    if (entry.type === 'file') {
      if (entry.path === state.fileTreeActivePath) item.classList.add('active');
      item.addEventListener('click', () => openHandler?.(entry.path));
    } else {
      item.addEventListener('click', () => {
        if (collapsedDirs.has(entry.path)) collapsedDirs.delete(entry.path);
        else collapsedDirs.add(entry.path);
        renderFileTree(lastEntries);
      });
    }
    body.appendChild(item);
  });
}

// ========== auto-refresh infrastructure ==========

let pendingRefresh = false;
let lastSignature = '';
let lastEntriesLoaded = false;
let lastEntriesRoot = null;
let lastEntriesIdentity = null;

/** Compact string fingerprint of the entry list for change detection. */
function entriesSignature(entries) {
  return entries.map(e => `${e.type[0]}:${e.relative}`).join('|');
}

/** Fetch the current host archive tree and conditionally re-render it. */
async function doRefreshFileTree(force = false) {
  if (!panelDeclared('editor')) return;
  const body = document.getElementById('file-tree-body');
  if (state.fileTreeFetching && !force) {
    pendingRefresh = true;
    return;
  }
  state.fileTreeFetching = true;
  try {
    const identity = captureStepIdentity();
    const root = state.workspaceRoot;
    const data = await apiGet(`/api/fs/ls?path=${encodeURIComponent(root)}&tree=1&depth=4`);
    if (!isSameStepIdentity(identity)) return;
    const entries = data.entries || [];
    lastEntries = entries;
    lastEntriesLoaded = true;
    lastEntriesRoot = root;
    lastEntriesIdentity = captureStepIdentity();
    const sig = entriesSignature(entries);
    // Skip DOM rebuild when the tree structure hasn't changed — prevents
    // scroll jumps and visual flicker.
    if (sig !== lastSignature) {
      lastSignature = sig;
      renderFileTree(entries);
    }
  } catch (e) {
    body.innerHTML = `<div class="file-tree-empty error">${renderErrorStateHtml({
      title: t('files.readDirFailed'),
      detail: errorMessage(e) || '',
    })}</div>`;
    lastSignature = ''; // reset so next successful fetch re-renders
    lastEntriesLoaded = false;
  } finally {
    state.fileTreeFetching = false;
    if (pendingRefresh) {
      pendingRefresh = false;
      refreshFileTree(false);
    }
  }
}

/**
 * Refresh the file tree from the host archive snapshot. Calls are immediate;
 * a request during an in-flight fetch is coalesced into one trailing refresh.
 * Pass force=true to bypass the in-flight guard.
 */
export function refreshFileTree(force = false) {
  if (!panelDeclared('editor')) return;
  if (!force && state.fileTreeFetching) {
    pendingRefresh = true;
    return;
  }
  return doRefreshFileTree(force);
}

export function entriesReflectChanges(entries, changes) {
  if (!Array.isArray(entries) || !changes || changes.truncated) return false;
  const added = Array.isArray(changes.added) ? changes.added : [];
  const removed = Array.isArray(changes.removed) ? changes.removed : [];
  if (!added.length && !removed.length) return false;
  const paths = new Set(entries.map(entry => entry?.relative).filter(Boolean));
  return added.every(path => paths.has(path))
    && removed.every(path => !paths.has(path));
}

export function fileTreeReflectsChanges(changes) {
  if (!lastEntriesLoaded
    || lastEntriesRoot !== state.workspaceRoot
    || !isSameStepIdentity(lastEntriesIdentity)) return false;
  return entriesReflectChanges(lastEntries, changes);
}
