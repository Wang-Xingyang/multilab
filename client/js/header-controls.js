/**
 * Header menus and button bindings.
 */
import { state } from './state.js';
import { t } from './messages.js';
import { renderLogsPane } from './session-log.js';
import { renderDevTracePane } from './dev-trace.js';
import { handleError, errorMessage } from './errors.js';
import { closeHeaderMenus, closeMenu } from './header-menus.js';
import { openHostDrawer } from './host-drawer.js';
import { closeTutorialPicker, openPackageFromFile, pickLocalFile } from './library.js';
import { openTopologyEditor, closeTopologyEditor } from './topology-editor.js';
import { closeFilePicker, loadFilePickerList } from './file-picker.js';
import { saveCurrentStep, resetCurrentStep, applySolution } from './step-actions.js';
import { runCode, runTest, runPreview } from './commands.js';
import { toggleFileTree, togglePanelVisibility } from './panel-layout.js';
import { enterStep } from './tutorial-loader.js';
import { reconnectWS } from './terminal.js';
import { exportSaveDownload, importSaveFromFile, clearTutorialProgress } from './save-io.js';

async function saveBeforeMenu() {
  if (state.progressClearing || state.stepLoading) return;
  try {
    await saveCurrentStep({ silent: true });
  } catch (e) {
    if (e?.code === 'command_busy' || e?.code === 'step_inactive' || e?.code === 'step_stale') return;
    handleError(e, {
      feature: 'save',
      message: t('save.saveFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

function setupMenu(menuEl) {
  const trigger = menuEl.querySelector('.menu-trigger');
  if (!trigger) return;
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasOpen = menuEl.classList.contains('open');
    closeHeaderMenus(menuEl);
    closeTutorialPicker();
    closeTopologyEditor({ restoreFocus: false });
    if (wasOpen) {
      closeMenu(menuEl);
      return;
    }
    if (menuEl.id === 'env-menu') {
      openHostDrawer();
      saveBeforeMenu();
    } else {
      menuEl.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      if (menuEl.id === 'logs-menu') renderLogsPane();
      if (menuEl.id === 'save-menu') saveBeforeMenu();
      if (menuEl.id === 'devtrace-menu') {
        const devui = document.getElementById('devui-menu');
        if (devui && devui !== menuEl) closeMenu(devui);
        renderDevTracePane();
      }
      if (menuEl.id === 'devui-menu') {
        const devtrace = document.getElementById('devtrace-menu');
        if (devtrace && devtrace !== menuEl) closeMenu(devtrace);
      }
    }
  });
  menuEl.querySelectorAll('.menu-pop > button:not([data-menu-persistent-action]), .menu-pop [data-close-menu]').forEach((btn) => {
    btn.addEventListener('click', () => closeMenu(menuEl));
  });
}

export function initHeaderControls() {
  document.querySelectorAll('.menu').forEach(setupMenu);
  document.addEventListener('click', (e) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const inMenu = Boolean(e.target.closest?.('.menu'))
      || path.some(node => node?.classList?.contains?.('menu'));
    if (!inMenu) closeHeaderMenus();
  });

  document.getElementById('run-btn').onclick = () => runCode();
  document.getElementById('interrupt-btn').onclick = () => {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'interrupt' }));
    }
  };
  document.getElementById('test-btn').addEventListener('click', () => runTest());
  document.getElementById('preview-btn').addEventListener('click', () => runPreview());
  document.getElementById('revert-btn').addEventListener('click', () => resetCurrentStep());
  document.getElementById('solution-btn').addEventListener('click', () => applySolution());
  const panelShell = document.getElementById('panel-toggles-shell');
  panelShell?.addEventListener('click', (e) => {
    if (e.target.closest?.('#topology-overlay')) return;
    const button = e.target.closest?.('[data-panel-toggle]');
    if (button) {
      closeTopologyEditor({ restoreFocus: false });
      togglePanelVisibility(button.dataset.panelToggle);
      return;
    }
    closeHeaderMenus();
    closeTutorialPicker();
    const open = document.getElementById('topology-overlay')?.hidden === false;
    if (open) closeTopologyEditor();
    else openTopologyEditor();
  });
  document.getElementById('tab-show-tree-btn').addEventListener('click', () => toggleFileTree());
  document.getElementById('prev-step').onclick = () => {
    if (state.currentStep > 0) enterStep(state.currentStep - 1);
  };
  document.getElementById('next-step').onclick = () => {
    if (state.currentTutorial && state.currentStep < state.currentTutorial.steps.length - 1) {
      enterStep(state.currentStep + 1);
    }
  };

  document.getElementById('file-picker-overlay').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeFilePicker();
  });
  document.getElementById('file-picker-close-btn').addEventListener('click', () => closeFilePicker());
  document.getElementById('picker-refresh-btn').addEventListener('click', () => loadFilePickerList(true));
  document.getElementById('reconnect-btn').addEventListener('click', () => {
    reconnectWS({ reason: t('ws.reconnectReasonManual') });
  });
  document.getElementById('import-package-btn').addEventListener('click', () => pickLocalFile('import-package-file'));
  document.getElementById('import-package-file').addEventListener('change', (e) => openPackageFromFile(e.target.files?.[0]));
  document.getElementById('export-save-btn').addEventListener('click', () => exportSaveDownload());
  document.getElementById('import-save-btn').addEventListener('click', () => pickLocalFile('import-save-file'));
  document.getElementById('import-save-file').addEventListener('change', (e) => importSaveFromFile(e.target.files?.[0]));
  document.getElementById('clear-progress-btn').addEventListener('click', () => clearTutorialProgress());
  document.getElementById('save-progress-summary').addEventListener('click', (e) => {
    const row = e.target.closest?.('[data-step-index]');
    if (!row) return;
    const index = Number(row.dataset.stepIndex);
    if (!Number.isInteger(index) || index < 0) return;
    closeHeaderMenus();
    if (index === state.currentStep) return;
    enterStep(index);
  });
  renderLogsPane();
}
