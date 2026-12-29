/**
 * Desktop-only settings dialog.
 * Shown only when the Electron preload bridge (window.multilabDesktop) exists;
 * browser usage never renders the entry button or dialog.
 */
import { t } from './messages.js';

let api = null;
let overlay = null;
let openBtn = null;
let tutorialsInput = null;
let tutorialsBrowse = null;
let tutorialsReset = null;
let tutorialsDefaultEl = null;
let dataInput = null;
let dataBrowse = null;
let dataReset = null;
let dataDefaultEl = null;
let portInput = null;
let configPathEl = null;
let versionEl = null;
let errorEl = null;
let cancelBtn = null;
let saveBtn = null;
let openConfigBtn = null;
let lastFocused = null;
let busy = false;

function isOpen() {
  return Boolean(overlay && !overlay.hidden);
}

function showError(message) {
  if (!errorEl) return;
  errorEl.textContent = message || '';
  errorEl.hidden = !message;
}

function updateBusy(next) {
  busy = next;
  for (const btn of [tutorialsBrowse, tutorialsReset, dataBrowse, dataReset, saveBtn, cancelBtn, openConfigBtn]) {
    if (btn) btn.disabled = busy;
  }
  if (saveBtn) saveBtn.textContent = t(busy ? 'desktop.saving' : 'desktop.save');
  if (portInput) portInput.disabled = busy;
}

async function openSettings() {
  if (!overlay || !api) return;
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  showError('');
  overlay.hidden = false;
  updateBusy(false);
  try {
    const info = await api.getSettings();
    const settings = info?.settings || {};
    const paths = info?.paths || {};
    tutorialsInput.value = settings.tutorialsDir || '';
    tutorialsInput.placeholder = t('desktop.bundledDefault');
    tutorialsInput.title = paths.bundledTutorials || '';
    dataInput.value = settings.runtimeDataDir || '';
    dataInput.placeholder = t('desktop.dataDirDefault');
    dataInput.title = paths.defaultDataDir || '';
    if (tutorialsDefaultEl) {
      tutorialsDefaultEl.textContent = paths.bundledTutorials
        ? t('desktop.defaultDir', { path: paths.bundledTutorials })
        : '';
    }
    if (dataDefaultEl) {
      dataDefaultEl.textContent = paths.defaultDataDir
        ? t('desktop.defaultDir', { path: paths.defaultDataDir })
        : '';
    }
    portInput.value = settings.port != null ? String(settings.port) : '';
    configPathEl.textContent = paths.configPath || '';
    versionEl.textContent = info?.appVersion || '';
  } catch (error) {
    showError(t('desktop.loadFailed', { error: error?.message || String(error) }));
  }
  tutorialsBrowse?.focus();
}

function closeSettings() {
  if (!isOpen()) return;
  if (busy) return;
  overlay.hidden = true;
  showError('');
  const fallback = openBtn;
  const visible = lastFocused
    && lastFocused.isConnected
    && lastFocused.getClientRects().length > 0;
  (visible ? lastFocused : fallback)?.focus();
  lastFocused = null;
}

async function pickDirectory(input, titleKey) {
  if (!api || busy) return;
  showError('');
  try {
    const dir = await api.chooseDirectory({ title: t(titleKey) });
    if (dir) {
      input.value = dir;
      input.title = dir;
    }
  } catch (error) {
    showError(t('desktop.saveFailed', { error: error?.message || String(error) }));
  }
}

async function save() {
  if (!api || busy) return;
  showError('');
  const portRaw = String(portInput.value || '').trim();
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    showError(t('desktop.portInvalid'));
    portInput.focus();
    return;
  }
  updateBusy(true);
  try {
    const result = await api.saveSettings({
      tutorialsDir: tutorialsInput.value.trim() || null,
      runtimeDataDir: dataInput.value.trim() || null,
      port,
    });
    if (!result?.ok) {
      showError(t('desktop.saveFailed', { error: result?.error || 'unknown error' }));
      updateBusy(false);
      return;
    }
    overlay.hidden = true;
    busy = false;
    lastFocused = null;
  } catch (error) {
    showError(t('desktop.saveFailed', { error: error?.message || String(error) }));
    updateBusy(false);
  }
}

export function initDesktopSettings() {
  api = typeof window !== 'undefined' ? window.multilabDesktop : null;
  if (!api || typeof api.getSettings !== 'function') return;
  overlay = document.getElementById('desktop-settings-overlay');
  openBtn = document.getElementById('desktop-settings-open-btn');
  tutorialsInput = document.getElementById('desktop-tutorials-dir');
  tutorialsBrowse = document.getElementById('desktop-tutorials-dir-browse');
  tutorialsReset = document.getElementById('desktop-tutorials-dir-reset');
  tutorialsDefaultEl = document.getElementById('desktop-tutorials-default');
  dataInput = document.getElementById('desktop-data-dir');
  dataBrowse = document.getElementById('desktop-data-dir-browse');
  dataReset = document.getElementById('desktop-data-dir-reset');
  dataDefaultEl = document.getElementById('desktop-data-default');
  portInput = document.getElementById('desktop-port');
  configPathEl = document.getElementById('desktop-config-path');
  versionEl = document.getElementById('desktop-app-version');
  errorEl = document.getElementById('desktop-settings-error');
  cancelBtn = document.getElementById('desktop-settings-cancel');
  saveBtn = document.getElementById('desktop-settings-save');
  openConfigBtn = document.getElementById('desktop-open-config-folder');
  if (!overlay) return;

  if (openBtn) {
    openBtn.hidden = false;
    openBtn.addEventListener('click', openSettings);
  }
  tutorialsBrowse?.addEventListener('click', () => pickDirectory(tutorialsInput, 'desktop.chooseTutorialsTitle'));
  tutorialsReset?.addEventListener('click', () => {
    tutorialsInput.value = '';
    tutorialsInput.title = '';
  });
  dataBrowse?.addEventListener('click', () => pickDirectory(dataInput, 'desktop.chooseDataDirTitle'));
  dataReset?.addEventListener('click', () => {
    dataInput.value = '';
    dataInput.title = '';
  });
  cancelBtn?.addEventListener('click', closeSettings);
  saveBtn?.addEventListener('click', save);
  openConfigBtn?.addEventListener('click', () => {
    api.openConfigFolder?.().catch((error) => showError(t('desktop.saveFailed', { error: error?.message || String(error) })));
  });
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeSettings();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    closeSettings();
  }, true);
  api.onOpenSettings?.(() => {
    if (isOpen()) closeSettings();
    else openSettings();
  });
}
