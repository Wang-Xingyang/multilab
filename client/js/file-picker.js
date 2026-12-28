/**
 * File picker overlay (open workspace files).
 *
 * Decoupled from files.js: the "open file" action is injected via
 * setPickerOpenHandler so this module never imports files.js.
 */
import { state, captureStepIdentity } from './state.js';
import { apiGet } from './api.js';
import { t } from './messages.js';
import { errorMessage } from './errors.js';
import { renderErrorStateHtml } from './views/stateView.js';

let openHandler = null;
let cachedList = null;
let cachedListScope = '';
let fetchingList = false;

function pickerScope() {
  const identity = captureStepIdentity();
  return `${identity.tutorialKey || ''}:${identity.stepId || ''}:${identity.stepLoadSeq}`;
}

export function setPickerOpenHandler(fn) {
  openHandler = typeof fn === 'function' ? fn : null;
}

function workspaceRoot() {
  return state.workspaceRoot;
}

function renderWorkspaceRoot() {
  const label = document.getElementById('file-picker-root');
  if (label) label.textContent = workspaceRoot();
}

export async function fetchFileList() {
  const scope = pickerScope();
  const root = workspaceRoot();
  const data = await apiGet(`/api/fs/ls?path=${encodeURIComponent(root)}`);
  const files = data.files || [];
  if (scope !== pickerScope()) return null;
  cachedList = files;
  cachedListScope = scope;
  return files;
}

export function renderFileList(files) {
  const list = document.getElementById('file-picker-list');
  list.innerHTML = '';
  if (!files.length) {
    const empty = document.createElement('div');
    empty.className = 'file-empty';
    empty.textContent = t('files.emptyWorkspace');
    list.appendChild(empty);
    return;
  }
  files.forEach(f => {
    const item = document.createElement('div');
    item.className = 'file-item';
    if (f.binary) item.dataset.binary = 'true';
    const label = document.createElement('span');
    label.textContent = f.name;
    item.appendChild(label);
    item.addEventListener('click', () => openHandler?.(`${workspaceRoot()}/${f.name}`));
    list.appendChild(item);
  });
}

export async function loadFilePickerList(force = false) {
  const list = document.getElementById('file-picker-list');
  const scope = pickerScope();
  if (cachedList && cachedListScope === scope && !force) {
    renderFileList(cachedList);
    if (!fetchingList) {
      fetchingList = true;
      fetchFileList()
        .then(files => {
          if (files && pickerScope() === scope) renderFileList(files);
        })
        .catch(() => {})
        .finally(() => { fetchingList = false; });
    }
    return;
  }
  try {
    const files = await fetchFileList();
    if (!files || pickerScope() !== scope) return;
    renderFileList(files);
  } catch (e) {
    list.innerHTML = `<div class="file-empty error">${renderErrorStateHtml({
      title: t('files.readDirFailed'),
      detail: errorMessage(e) || '',
    })}</div>`;
  }
}

export function openFilePicker() {
  renderWorkspaceRoot();
  document.getElementById('file-picker-overlay').style.display = 'block';
  loadFilePickerList();
}

export function closeFilePicker() {
  document.getElementById('file-picker-overlay').style.display = 'none';
}
