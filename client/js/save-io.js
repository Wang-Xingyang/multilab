/**
 * Save archive (.mlab-save) export/import.
 *
 * Depends on tutorial-loader.js (loadTutorialList) + step-actions.js (saveCurrentStep).
 */
import { state, currentTutorialKey, captureStepIdentity, isSameStepIdentity } from './state.js';
import { apiJson, apiPostBlob, uploadArchive } from './api.js';
import { toast, status } from './ui.js';
import { t } from './messages.js';
import { appendSessionLog } from './session-log.js';
import { handleError, errorMessage } from './errors.js';
import { confirmDialog } from './dialog.js';
import { assertCommandsIdle, cancelScheduledPreview, commandsPending, waitForCommandsIdle } from './command-lifecycle.js';
import { applyProgress, applyStepCommands } from './panel-layout.js';
import { saveCurrentStep } from './step-actions.js';
import { loadTutorial, loadTutorialList } from './tutorial-loader.js';

export async function exportSaveDownload() {
  if (!state.currentTutorial || state.progressClearing) return;
  const tutorialKey = currentTutorialKey();
  try {
    assertCommandsIdle();
    await saveCurrentStep({ silent: true });
    status(t('save.exporting'));
    const { blob, filename } = await apiPostBlob('/api/saves/download', { tutorial: tutorialKey });
    const finalName = filename || `${state.currentTutorial.package_id || 'tutorial'}.mlab-save`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = finalName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    status(t('save.exported'));
  } catch (e) {
    handleError(e, {
      feature: 'save',
      message: t('save.exportFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export async function importSaveFromFile(file) {
  if (!file) return;
  if (state.progressClearing) return;
  if (!/\.mlab-save$/i.test(file.name)) {
    toast(t('save.pickSave'), true);
    return;
  }
  try {
    assertCommandsIdle();
    await saveCurrentStep({ silent: true });
    status(t('save.importing'));
    const preferredKey = currentTutorialKey();
    const uploadUrl = preferredKey
      ? `/api/saves/upload?tutorial=${encodeURIComponent(preferredKey)}`
      : '/api/saves/upload';
    const result = await uploadArchive(uploadUrl, file);
    const digestMismatch = Boolean(result.digest_mismatch);
    applyProgress(result.progress);
    await loadTutorialList({ preferredKey: result.source_key });
    appendSessionLog(t(digestMismatch ? 'save.importLogDev' : 'save.importLog'));
    status(t(digestMismatch ? 'save.importedDev' : 'save.imported'));
  } catch (e) {
    if (e.code === 'package_missing' || /matching package not found/.test(e.message || '')) {
      handleError(e, {
        feature: 'save',
        message: t('save.packageMissing', { error: errorMessage(e) }),
        notify: true,
      });
      return;
    }
    handleError(e, {
      feature: 'save',
      message: t('save.importFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export async function clearTutorialProgress() {
  if (!state.currentTutorial || state.stepLoading || state.progressClearing) return;
  if (commandsPending()) {
    toast(t('progress.clearBusy'), true);
    return;
  }
  const tutorial = state.currentTutorial;
  const identity = captureStepIdentity();
  const tutorialKey = identity.tutorialKey;
  const ok = await confirmDialog({
    title: t('progress.clearTitleConfirm'),
    body: t('progress.clearBody', { title: tutorial.title || tutorial.id || tutorialKey }),
    confirmText: t('progress.clearConfirm'),
    danger: true,
  });
  if (!ok || !isSameStepIdentity(identity)) return;
  if (commandsPending()) {
    toast(t('progress.clearBusy'), true);
    return;
  }
  state.progressClearing = true;
  state.stepLoading = true;
  cancelScheduledPreview();
  applyStepCommands();
  try {
    await waitForCommandsIdle();
    if (!isSameStepIdentity(identity)) {
      state.progressClearing = false;
      state.stepLoading = false;
      applyStepCommands();
      return;
    }
    await apiJson('/api/saves/clear', { tutorial: tutorialKey });
  } catch (e) {
    state.progressClearing = false;
    state.stepLoading = false;
    applyStepCommands();
    handleError(e, {
      feature: 'progress',
      message: t('progress.clearFailed', { error: errorMessage(e) }),
      notify: true,
    });
    return;
  }
  appendSessionLog(t('progress.clearLog', { id: tutorialKey }), 'warn');
  status(t('progress.clearDone'));
  await loadTutorial(tutorialKey, { skipSave: true, clearing: true });
}
