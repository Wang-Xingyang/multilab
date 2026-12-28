/**
 * Tutorial catalog state and rendering for the tutorial picker.
 * Pure UI state: loading tutorials and opening packages stays in library.js.
 */
import { currentTutorialKey } from './state.js';
import { t } from './messages.js';
import { escapeAttr } from './ui.js';
import { renderCatalogRows } from './views/catalogView.js';

let catalog = [];
let catalogDir = null;
let catalogSelectedKey = '';
let managing = false;
let selectedKeys = new Set();
let visibleImportedKeys = [];

function pickerEls() {
  return {
    root: document.getElementById('tutorial-picker'),
    btn: document.getElementById('tutorial-picker-btn'),
    pop: document.getElementById('tutorial-picker-pop'),
    list: document.getElementById('tutorial-picker-list'),
    label: document.getElementById('tutorial-picker-label'),
    search: document.getElementById('tutorial-picker-search'),
    foot: document.getElementById('tutorial-picker-foot'),
    manage: document.getElementById('tutorial-picker-manage'),
    manageBtn: document.getElementById('manage-packages-btn'),
    doneBtn: document.getElementById('manage-packages-done-btn'),
    deleteSelectedBtn: document.getElementById('manage-packages-delete-btn'),
    selectAll: document.getElementById('tutorial-picker-select-all'),
    selectedCount: document.getElementById('tutorial-picker-selected-count'),
  };
}

function filterCatalog(tutorials, query) {
  const q = query.trim().toLowerCase();
  if (!q) return tutorials;
  return tutorials.filter(tu => {
    const fields = [
      tu.title,
      tu.package_id,
      tu.id,
      tu.source_key,
      tu.language,
    ];
    return fields.some(value => String(value || '').toLowerCase().includes(q));
  });
}

function updateManageUI(importedKeys = []) {
  const {
    foot,
    manage,
    manageBtn,
    deleteSelectedBtn,
    selectAll,
    selectedCount,
  } = pickerEls();
  if (foot) foot.hidden = managing;
  if (manage) manage.hidden = !managing;
  const hasImported = catalog.some(tu => tu.source_type === 'installed');
  if (manageBtn) manageBtn.disabled = !hasImported;
  if (selectAll) {
    const allSelected = importedKeys.length > 0 && importedKeys.every(key => selectedKeys.has(key));
    const someSelected = importedKeys.some(key => selectedKeys.has(key));
    selectAll.disabled = importedKeys.length === 0;
    selectAll.checked = allSelected;
    selectAll.indeterminate = !allSelected && someSelected;
  }
  if (selectedCount) {
    selectedCount.textContent = t('package.selectedCount', { count: selectedKeys.size });
  }
  if (deleteSelectedBtn) deleteSelectedBtn.disabled = selectedKeys.size === 0;
}

function renderCatalogList(currentKey) {
  const { list, search } = pickerEls();
  if (!list) return;
  list._tutorials = catalog;
  if (!catalog.length) {
    const dir = catalogDir || t('tutorial.unknownDir');
    list.innerHTML = `<div class="tutorial-picker-empty">${escapeAttr(t('tutorial.emptyTitle'))}<span>${escapeAttr(t('tutorial.emptySearchPath', { dir }))}</span></div>`;
    visibleImportedKeys = [];
    updateManageUI([]);
    if (!currentTutorialKey()) setCatalogLabel(null);
    return;
  }
  const query = search?.value || '';
  const filtered = filterCatalog(catalog, query);
  if (!filtered.length) {
    list.innerHTML = `<div class="tutorial-picker-empty">${escapeAttr(t('tutorial.searchEmpty'))}</div>`;
    visibleImportedKeys = [];
    updateManageUI([]);
    return;
  }
  for (const key of [...selectedKeys]) {
    const exists = catalog.some(tu => (
      (tu.source_key || tu.id) === key && tu.source_type === 'installed'
    ));
    if (!exists) selectedKeys.delete(key);
  }
  visibleImportedKeys = filtered
    .filter(tu => tu.source_type === 'installed')
    .map(tu => tu.source_key || tu.id);
  renderCatalogRows(list, filtered, {
    currentKey,
    groupLabels: {
      dev: t('tutorial.sourceDev'),
      imported: t('tutorial.sourceImported'),
    },
    managing,
    selectedKeys,
  });
  updateManageUI(visibleImportedKeys);
  requestAnimationFrame(() => {
    list.querySelector('.tutorial-picker-item.is-current')?.scrollIntoView({ block: 'nearest' });
  });
}

function toggleSelectKey(key) {
  const tu = catalog.find(item => (item.source_key || item.id) === key);
  if (!tu || tu.source_type !== 'installed') return;
  if (selectedKeys.has(key)) selectedKeys.delete(key);
  else selectedKeys.add(key);
  renderCatalogList(catalogSelectedKey);
}

function exitManageMode() {
  managing = false;
  selectedKeys.clear();
  visibleImportedKeys = [];
  renderCatalogList(catalogSelectedKey);
}

function resetSearchFilter() {
  const { search } = pickerEls();
  if (search) search.value = '';
  renderCatalogList(catalogSelectedKey);
}

export function isTutorialPickerOpen() {
  return document.getElementById('tutorial-picker')?.classList.contains('open');
}

function resetManageState() {
  managing = false;
  selectedKeys.clear();
  visibleImportedKeys = [];
}

export function closeTutorialPicker() {
  const { root, btn, pop } = pickerEls();
  if (!root) return;
  root.classList.remove('open');
  if (pop) pop.hidden = true;
  if (btn) {
    btn.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
  }
  resetManageState();
  updateManageUI([]);
}

export function openTutorialPickerShell() {
  const { root, btn, pop, search } = pickerEls();
  if (!root) return false;
  root.classList.add('open');
  if (pop) pop.hidden = false;
  if (btn) {
    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
  }
  resetSearchFilter();
  requestAnimationFrame(() => search?.focus());
  return true;
}

export function setCatalogLabel(tutorial) {
  const { label, btn } = pickerEls();
  if (!label) return;
  if (!tutorial) {
    label.textContent = t('tutorial.selectPlaceholder');
    if (btn) btn.title = t('chrome.selectTutorial');
    return;
  }
  label.textContent = tutorial.title || tutorial.package_id || tutorial.id || t('tutorial.selectPlaceholder');
  if (btn) btn.title = t('chrome.selectTutorial');
}

export function renderCatalog(tutorials, { expectedDir, selectedKey } = {}) {
  const { list } = pickerEls();
  if (!list) return;
  catalog = Array.isArray(tutorials) ? tutorials : [];
  catalogDir = expectedDir || null;
  const currentKey = selectedKey
    || currentTutorialKey()
    || '';
  catalogSelectedKey = currentKey;
  renderCatalogList(currentKey);
  if (!catalog.length) return;

  const selected = catalog.find(tu => (tu.source_key || tu.id) === currentKey) || catalog[0];
  if (selected && (currentTutorialKey() === (selected.source_key || selected.id) || !currentTutorialKey())) {
    setCatalogLabel(selected);
  }
}

export function isManaging() {
  return managing;
}

export function findCatalogEntry(key) {
  return catalog.find(tu => (tu.source_key || tu.id) === key) || null;
}

export function selectedInstalledEntries() {
  return catalog.filter(tu => (
    tu.source_type === 'installed' && selectedKeys.has(tu.source_key || tu.id)
  ));
}

export function enterManageMode() {
  if (managing) return;
  managing = true;
  selectedKeys.clear();
  renderCatalogList(catalogSelectedKey);
}

export function toggleAllVisibleSelection(checked) {
  if (checked) {
    for (const key of visibleImportedKeys) selectedKeys.add(key);
  } else {
    for (const key of visibleImportedKeys) selectedKeys.delete(key);
  }
  renderCatalogList(catalogSelectedKey);
}

export function rerenderCatalogList() {
  renderCatalogList(catalogSelectedKey);
}

export function resetCatalogManageState() {
  resetManageState();
}

export { exitManageMode, toggleSelectKey };
