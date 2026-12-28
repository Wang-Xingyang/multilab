/**
 * Tutorial catalog picker actions: opening, package management and .mlab
 * opening. Catalog state and DOM rendering live in tutorial-catalog.js.
 */
import { state, currentTutorialKey } from './state.js';
import { apiJson, uploadArchive } from './api.js';
import { toast, status } from './ui.js';
import { t } from './messages.js';
import { handleError, errorMessage } from './errors.js';
import { confirmDialogWithCheckbox } from './dialog.js';
import { closeHeaderMenus } from './header-menus.js';
import {
  closeTutorialPicker,
  enterManageMode,
  exitManageMode,
  findCatalogEntry,
  isManaging,
  isTutorialPickerOpen,
  openTutorialPickerShell,
  renderCatalog,
  rerenderCatalogList,
  resetCatalogManageState,
  selectedInstalledEntries,
  setCatalogLabel,
  toggleAllVisibleSelection,
  toggleSelectKey,
} from './tutorial-catalog.js';
import { loadTutorial, loadTutorialList } from './tutorial-loader.js';

export { renderCatalog, setCatalogLabel, closeTutorialPicker, isTutorialPickerOpen };

export function shortDigest(digest) {
  const hex = String(digest || '').replace(/^sha256:/, '');
  return hex.length > 16 ? `${hex.slice(0, 12)}…${hex.slice(-8)}` : hex;
}

export async function openTutorialPicker() {
  if (!openTutorialPickerShell()) return;
  await refreshCatalog();
}

export async function toggleTutorialPicker() {
  if (isTutorialPickerOpen()) closeTutorialPicker();
  else await openTutorialPicker();
}

async function refreshCatalog() {
  await loadTutorialList({ refreshOnly: true });
}

async function onListClick(e) {
  const check = e.target.closest('[data-action="select"]');
  if (check) {
    e.preventDefault();
    e.stopPropagation();
    toggleSelectKey(check.dataset.key);
    return;
  }
  if (isManaging()) {
    const selectRow = e.target.closest('[data-action="select-row"]');
    if (!selectRow) return;
    e.preventDefault();
    e.stopPropagation();
    toggleSelectKey(selectRow.dataset.key);
    return;
  }
  const row = e.target.closest('[data-action="open"]');
  if (!row) return;
  const key = row.dataset.key;
  if (!key) return;
  closeTutorialPicker();
  if (key === currentTutorialKey()) return;
  await loadTutorial(key);
  if ((state.currentTutorial?.source_key || state.currentTutorial?.id) !== key) return;
  const selected = findCatalogEntry(key);
  setCatalogLabel(selected || { title: key });
}

async function deleteSelectedCatalogPackages(e) {
  e?.preventDefault();
  e?.stopPropagation();
  const entries = selectedInstalledEntries();
  const pkgs = entries.map(tu => ({
    id: tu.package_id || tu.id,
    version: tu.version || '0.0.0',
    digest: tu.package_digest || '',
    source_key: tu.source_key || tu.id,
  }));
  if (!pkgs.length) return;
  const result = await confirmDialogWithCheckbox({
    title: t('package.deleteSelectedTitle'),
    body: t('package.deleteSelectedBody', { count: pkgs.length }),
    confirmText: t('package.deleteSelected'),
    danger: true,
    checkboxLabel: t('package.deleteSavesOption'),
  });
  if (!result.confirmed) return;
  try {
    await apiJson('/api/packages/delete', {
      items: pkgs.map(({ id, version, digest }) => ({ id, version, digest })),
      delete_saves: result.checked,
    });
    const currentKey = currentTutorialKey();
    const removedCurrent = Boolean(currentKey && pkgs.some(pkg => (
      currentKey === pkg.source_key || state.currentTutorial?.package_digest === pkg.digest
    )));
    if (removedCurrent) state.currentTutorial = null;
    resetCatalogManageState();
    await loadTutorialList({ refreshOnly: !removedCurrent });
    status(t('package.batchDeleted', { count: pkgs.length }));
  } catch (e) {
    handleError(e, {
      feature: 'library',
      message: t('package.batchDeleteFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export function pickLocalFile(inputId) {
  const input = document.getElementById(inputId);
  input.value = '';
  input.click();
}

export async function openPackageFromFile(file) {
  if (!file) return;
  if (!/\.mlab$/i.test(file.name)) {
    toast(t('package.pickMlab'), true);
    return;
  }
  try {
    status(t('package.opening'));
    closeTutorialPicker();
    const record = await uploadArchive('/api/packages/upload', file);
    await loadTutorialList({ preferredDigest: record.digest, preferredSourceType: 'installed' });
    status(t('package.opened'));
  } catch (e) {
    handleError(e, {
      feature: 'library',
      message: t('package.openFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export function initTutorialPicker() {
  const btn = document.getElementById('tutorial-picker-btn');
  const root = document.getElementById('tutorial-picker');
  const list = document.getElementById('tutorial-picker-list');
  const search = document.getElementById('tutorial-picker-search');
  const manageBtn = document.getElementById('manage-packages-btn');
  const doneBtn = document.getElementById('manage-packages-done-btn');
  const deleteSelectedBtn = document.getElementById('manage-packages-delete-btn');
  const selectAll = document.getElementById('tutorial-picker-select-all');
  if (!btn || !root) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeHeaderMenus();
    toggleTutorialPicker();
  });
  list?.addEventListener('click', onListClick);
  search?.addEventListener('input', () => rerenderCatalogList());
  search?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeTutorialPicker();
    }
  });
  manageBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    enterManageMode();
  });
  doneBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    exitManageMode();
  });
  deleteSelectedBtn?.addEventListener('click', deleteSelectedCatalogPackages);
  selectAll?.addEventListener('change', () => toggleAllVisibleSelection(selectAll.checked));
  document.addEventListener('click', (e) => {
    if (e.target.closest('#tutorial-picker') || e.target.closest('.picker-overlay')) return;
    closeTutorialPicker();
  });
}
