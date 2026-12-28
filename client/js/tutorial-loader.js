/**
 * Tutorial loading + step navigation.
 *
 * Owns: tutorial list, tutorial detail load, step enter/render.
 * Coordinates with editor/file/catalog modules through direct imports.
 */
import { state, currentTutorialKey } from './state.js';
import { status } from './ui.js';
import { t, getLocale, normalizeLocale } from './messages.js';
import { appendSessionLog } from './session-log.js';
import { normalizeProgress, stepIndexFromId, applyStepAccess } from './progress.js';
import { handleError, errorMessage } from './errors.js';
import { saveCurrentStep } from './step-actions.js';
import { renderCatalog, setCatalogLabel } from './tutorial-catalog.js';
import { prefetchStaticPreview, resetPreviewContent } from './preview-controller.js';
import {
  applyPanelLayout,
  applyProgress,
  applyProgressToUi,
  applyStepCommands,
} from './panel-layout.js';
import { refreshDiagnosticsPane } from './diagnostics.js';
import { applyStepFilesSnapshot } from './step-view.js';
import { openHostDrawer } from './host-drawer.js';
import { runPreview } from './commands.js';
import { assertCommandsIdle, cancelScheduledPreview, waitForCommandsIdle } from './command-lifecycle.js';
import { fetchStepState, fetchTutorial, fetchTutorialList } from './tutorial-service.js';
import { renderTutorialContentState, renderTutorialStepText } from './step-renderer.js';
import {
  renderNoTutorialsHtml,
  renderTutorialListErrorHtml,
  renderTutorialLoadErrorHtml,
} from './views/tutorialView.js';

let enterChain = Promise.resolve();
export { renderTutorialStepText };
let latestEnter = null;
const LAST_TUTORIAL_KEY = 'ml-last-tutorial';

function readLastTutorialKey() {
  try {
    return typeof localStorage === 'undefined'
      ? ''
      : localStorage.getItem(LAST_TUTORIAL_KEY) || '';
  } catch {
    return '';
  }
}

function rememberTutorialKey(key) {
  if (!key) return;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_TUTORIAL_KEY, key);
  } catch {
    // Ignore unavailable browser storage.
  }
}

function isStaleStepError(err) {
  return err?.code === 'step_inactive' || err?.code === 'step_stale';
}

function isLabConnectError(err) {
  return err?.code === 'lab_unconfigured'
    || err?.code === 'ssh_unconfigured'
    || err?.code === 'ssh_auth_missing'
    || err?.code === 'ssh_refused'
    || err?.code === 'ssh_auth_failed'
    || err?.code === 'ssh_connect_failed'
    || err?.code === 'ssh_failed';
}
function matchesLocale(tu, locale = getLocale()) {
  return !tu?.locale || normalizeLocale(tu.locale) === locale;
}

export async function loadTutorialList(opts = {}) {
  try {
    const { tutorials, expectedDir } = await fetchTutorialList();
    const currentKey = state.currentTutorial?.source_key || state.currentTutorial?.id;
    const lastKey = readLastTutorialKey();
    const selected = tutorials.find(tu => {
      const sourceKey = tu.source_key || tu.id;
      if (opts.preferredKey && sourceKey === opts.preferredKey) return true;
      if (opts.preferredDigest && tu.package_digest === opts.preferredDigest) {
        return !opts.preferredSourceType || tu.source_type === opts.preferredSourceType;
      }
      return false;
    }) || tutorials.find(tu => (tu.source_key || tu.id) === currentKey)
      || tutorials.find(tu => (tu.source_key || tu.id) === lastKey)
      || tutorials.find(tu => tu.locale && matchesLocale(tu))
      || tutorials[0];
    const selectedKey = selected ? (selected.source_key || selected.id) : '';
    renderCatalog(tutorials, { expectedDir, selectedKey });

    if (tutorials.length === 0) {
      setCatalogLabel(null);
      renderTutorialContentState(renderNoTutorialsHtml(expectedDir), 'state:no-tutorials');
      document.getElementById('loading-msg').style.display = 'none';
      return;
    }

    setCatalogLabel(selected);
    if (opts.refreshOnly && selectedKey && selectedKey === currentKey) return;
    loadTutorial(selectedKey);
  } catch (e) {
    handleError(e, { feature: 'tutorial' });
    setCatalogLabel(null);
    renderTutorialContentState(
      renderTutorialListErrorHtml(errorMessage(e), location.port || 3000),
      'state:list-error'
    );
  }
}

export async function loadTutorial(id, opts = {}) {
  if (state.progressClearing && !opts.clearing) return;
  try {
    await waitForCommandsIdle();
    if (!opts.skipSave) {
      try {
        assertCommandsIdle();
      } catch (e) {
        handleError(e, {
          feature: 'tutorial',
          message: t('tutorial.switchFailed', { error: errorMessage(e) }),
          notify: true,
          log: true,
        });
        return;
      }
    }
    if (!opts.skipSave && state.currentTutorial && state.currentStepAccess?.editable) {
      try {
        await saveCurrentStep({ silent: true });
      } catch (e) {
        handleError(e, {
          feature: 'tutorial',
          message: t('tutorial.switchFailed', { error: errorMessage(e) }),
          notify: true,
          log: true,
        });
        return;
      }
    }
    state.currentTutorial = await fetchTutorial(id);
    if (!state.currentTutorial || !state.currentTutorial.steps?.length) throw new Error(t('tutorial.invalidData'));
    rememberTutorialKey(state.currentTutorial.source_key || state.currentTutorial.id);
    state.previewForcedOpen = false;
    state.currentProgress = normalizeProgress(state.currentTutorial.progress || null);
    const exportBtn = document.getElementById('export-save-btn');
    if (exportBtn) exportBtn.disabled = false;
    const clearBtn = document.getElementById('clear-progress-btn');
    if (clearBtn) clearBtn.disabled = false;
    appendSessionLog(t('tutorial.openLog', { id: state.currentTutorial.id || id }));
    setCatalogLabel(state.currentTutorial);
    // 直接从 tutorial detail 的 progress resume current_step。
    // 不要先 load step 0 探测: loadStepState 会 recordStepVisit, 把 current_step 覆盖成 0。
    const resumeStepId = state.currentTutorial.progress?.current_step;
    const resumeIdx = resumeStepId ? stepIndexFromId(state.currentTutorial, resumeStepId) : -1;
    const startIdx = resumeIdx >= 0 ? resumeIdx : 0;
    state.stepLoading = true;
    state.progressClearing = false;
    state.currentStep = startIdx;
    applyStepAccess({});
    resetPreviewContent();
    applyPanelLayout();
    refreshDiagnosticsPane(currentTutorialKey());
    await enterStep(startIdx, { skipSave: true });
  } catch (e) {
    state.progressClearing = false;
    if (state.stepLoading) {
      state.stepLoading = false;
      applyStepCommands();
    }
    handleError(e, { feature: 'tutorial', log: true });
    renderTutorialContentState(renderTutorialLoadErrorHtml(errorMessage(e)), 'state:load-error');
  }
}

export async function enterStep(targetIndex, opts = {}) {
  if (state.progressClearing) return;
  if (!state.currentTutorial || !state.currentTutorial.steps?.[targetIndex]) return;
  const mine = { targetIndex, opts };
  latestEnter = mine;
  enterChain = enterChain.then(async () => {
    if (latestEnter !== mine) return;
    latestEnter = null;
    await enterStepOnce(mine.targetIndex, mine.opts);
  }).catch(() => {});
  return enterChain;
}

async function enterStepOnce(targetIndex, opts = {}) {
  if (!state.currentTutorial || !state.currentTutorial.steps?.[targetIndex]) return;
  const seq = ++state.stepLoadSeq;
  cancelScheduledPreview();
  const step = state.currentTutorial.steps[targetIndex];
  if (step.has_static_preview) {
    prefetchStaticPreview(step, currentTutorialKey());
  }
  state.stepLoading = true;
  applyStepCommands();
  let loaded = false;
  try {
    document.getElementById('prev-step').disabled = true;
    document.getElementById('next-step').disabled = true;
    await waitForCommandsIdle();
    if (seq !== state.stepLoadSeq) return;
    assertCommandsIdle();
    if (!opts.skipSave && state.currentStepAccess?.editable) {
      try {
        await saveCurrentStep({ silent: true });
      } catch (e) {
        if (!isStaleStepError(e)) throw e;
      }
    }
    if (seq !== state.stepLoadSeq) return;
    const result = await fetchStepState(currentTutorialKey(), step.id);
    if (seq !== state.stepLoadSeq) return;
    // Only now is this the live step. Updating currentStep before load
    // made save/run persist the previous editor buffers into the new step.
    const stepChanged = targetIndex !== state.currentStep;
    state.currentStep = targetIndex;
    if (stepChanged) state.fileTreeCollapsed = true;
    state.previewForcedOpen = false;
    resetPreviewContent();
    applyProgress(result.progress);
    applyStepAccess(result);
    applyStepFilesSnapshot(step, result.files || [], { ui: result.ui });
    applyPanelLayout();
    renderTutorialStepText();
    applyProgressToUi();
    appendSessionLog(t('tutorial.enterLog', { id: step.id }));
    if (result.sourceStep && result.sourceStep !== step.id) {
      status(t('tutorial.inherited', { source: result.sourceStep }));
    }
    loaded = true;
  } catch (e) {
    handleError(e, {
      feature: 'tutorial',
      message: isLabConnectError(e) ? t('lab.needConnect') : t('tutorial.switchFailed', { error: errorMessage(e) }),
      notify: true,
      log: true,
    });
    if (isLabConnectError(e)) openHostDrawer();
    renderTutorialStepText();
  } finally {
    if (seq === state.stepLoadSeq) {
      state.stepLoading = false;
      applyProgressToUi();
      applyStepCommands();
      if (loaded) runPreview({ auto: true });
    }
  }
}
