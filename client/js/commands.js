import { state, currentStepObj, currentTutorialKey, captureStepIdentity, isSameStepIdentity, stepCommand, stepCommandEnabled, stepPreviewSource, stepEditorWritable, runtimeBusy } from './state.js';
import { toast, status } from './ui.js';
import { t } from './messages.js';
import { appendSessionLog } from './session-log.js';
import { handleError, errorMessage } from './errors.js';
import { saveCurrentStep } from './step-actions.js';
import { applyProgress, applyStepCommands } from './panel-layout.js';
import {
  showPreviewContent,
  showStaticPreview,
  revealAuxPanel,
  showTestResults,
} from './preview-controller.js';
import {
  cancelScheduledPreview,
  commandRunPending,
  currentPreviewToken,
  nextPreviewToken,
  runTrackedCommand,
  setRunCodePending,
  setTestPending,
  waitForCommandsIdle,
} from './command-lifecycle.js';
import { renderPreviewHintView } from './views/previewView.js';
import { isPanelVisible, previewPanelAvailable } from './panel-layout.js';
import { apiJson } from './api.js';
import { publishPreviewEvent } from './preview-bridge.js';

function wsCommandPayload(command) {
  const identity = captureStepIdentity();
  return {
    type: 'command',
    tutorial: identity.tutorialKey,
    step: identity.stepId,
    command: command.id || command.type,
    commandType: command.type,
    generation: identity.generation,
  };
}

export async function runCode() {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast(t('commands.wsDisconnected'), true);
    return;
  }
  if (!state.currentTutorial || !stepCommandEnabled('run')) return;
  if (commandRunPending() || runtimeBusy()) return;
  setRunCodePending(true);
  const identity = captureStepIdentity();
  try {
    cancelScheduledPreview();
    await waitForCommandsIdle();
    if (!isSameStepIdentity(identity) || runtimeBusy()) return;
    if (stepEditorWritable()) {
      try {
        await saveCurrentStep({ silent: true });
      } catch (e) {
        handleError(e, {
          feature: 'commands',
          message: t('commands.saveBeforeRunFailed', { error: errorMessage(e) }),
          notify: true,
        });
        return;
      }
    }
    if (!isSameStepIdentity(identity) || runtimeBusy()) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      toast(t('commands.wsDisconnected'), true);
      return;
    }
    const currentStep = currentStepObj();
    const command = stepCommand(currentStep, 'run');
    if (!command) {
      toast(t('commands.noRunCommand'), true);
      return;
    }
    state.commandBusy = true;
    applyStepCommands();
    state.ws.send(JSON.stringify(wsCommandPayload(command)));
  } finally {
    setRunCodePending(false);
  }
}

export async function runTest() {
  if (commandRunPending() || runtimeBusy()) return;
  const step = currentStepObj();
  const command = stepCommand(step, 'test');
  if (!state.currentTutorial || !command || !stepCommandEnabled('test')) return;
  setTestPending(true);
  const identity = captureStepIdentity();
  const { tutorialKey, stepId } = identity;
  try {
    cancelScheduledPreview();
    await waitForCommandsIdle();
    if (!isSameStepIdentity(identity) || runtimeBusy()) return;
    await saveCurrentStep({ silent: true });
    if (!isSameStepIdentity(identity)) return;
    status(t('commands.testing'));
    const res = await runTrackedCommand({
      tutorial: tutorialKey,
      step: stepId,
      command: command.id || command.type,
      generation: identity.generation,
    });
    if (!isSameStepIdentity(identity)) return;
    applyProgress(res.progress);
    showTestResults(res);
    toast(t(res.passed ? 'commands.testPassed' : 'commands.testFailed'), !res.passed);
    appendSessionLog(
      res.passed ? t('commands.testPassedLog', { id: stepId }) : t('commands.testFailedLog', { id: stepId }),
      res.passed ? 'info' : 'warn'
    );
  } catch (e) {
    if (isSameStepIdentity(identity)) {
      handleError(e, {
        feature: 'commands',
        message: t('commands.testError', { error: errorMessage(e) }),
        notify: true,
      });
    }
  } finally {
    setTestPending(false);
  }
}

async function refreshLiveStatePreview(identity) {
  try {
    const result = await apiJson('/api/live-state/refresh', {
      tutorial: identity.tutorialKey,
      step: identity.stepId,
      generation: identity.generation,
    });
    if (result?.event) publishPreviewEvent(result.event);
  } catch {
    // Static preview remains usable when live state is unavailable.
  }
}

export function runPreview(opts = {}) {
  const auto = Boolean(opts?.auto);
  const step = currentStepObj();
  const source = stepPreviewSource(step);
  const command = source === 'command' ? stepCommand(step, 'preview') : null;
  if (!state.currentTutorial || !source || !previewPanelAvailable(step)) return Promise.resolve();
  if (auto) {
    if (!step?.has_static_preview) return Promise.resolve();
    if (source === 'static' && step?.live_state) return Promise.resolve();
    if (state.stepLoading) return Promise.resolve();
    if (!isPanelVisible('preview')) return Promise.resolve();
    if (document.querySelector('#pane-web-preview iframe')) return Promise.resolve();
    cancelScheduledPreview();
    showStaticPreview(step, currentTutorialKey(), { auto: true, identity: captureStepIdentity() });
    return Promise.resolve();
  }
  if (source === 'static') {
    if (state.stepLoading) return Promise.resolve();
    cancelScheduledPreview();
    const identity = captureStepIdentity();
    if (!step?.live_state) {
      return showStaticPreview(step, currentTutorialKey());
    }
    return (async () => {
      if (stepEditorWritable()) {
        try {
          await saveCurrentStep({ silent: true });
        } catch (e) {
          handleError(e, {
            feature: 'commands',
            message: t('commands.saveBeforeRunFailed', { error: errorMessage(e) }),
            notify: true,
          });
          return;
        }
      }
      if (!isSameStepIdentity(identity)) return;
      await showStaticPreview(step, currentTutorialKey());
      if (!isSameStepIdentity(identity)) return;
      await refreshLiveStatePreview(identity);
    })();
  }
  if (!stepCommandEnabled('preview')) return Promise.resolve();
  if (commandRunPending() || runtimeBusy()) return Promise.resolve();
  cancelScheduledPreview();
  return runPreviewRequest({
    step,
    command,
    auto: false,
    token: nextPreviewToken(),
    identity: captureStepIdentity(),
  });
}

async function runPreviewRequest({ step, command, auto, token, identity }) {
  const sameStep = () => isSameStepIdentity(identity);
  try {
    if (!auto) {
      await waitForCommandsIdle();
      if (!sameStep() || token !== currentPreviewToken() || runtimeBusy()) return;
      if (stepEditorWritable()) {
        await saveCurrentStep({ silent: true });
      }
    } else if (stepEditorWritable()) {
      await saveCurrentStep({ silent: true });
    }
    if (!sameStep() || token !== currentPreviewToken()) return;
    if (command.terminal === 'interactive') {
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        toast(t('commands.wsDisconnected'), true);
        return;
      }
      if (!auto) status(t('commands.previewing'));
      state.commandBusy = true;
      applyStepCommands();
      state.ws.send(JSON.stringify(wsCommandPayload(command)));
      renderPreviewHintView(
        document.getElementById('pane-web-preview'),
        t('commands.previewInteractiveHint')
      );
      revealAuxPanel('web-preview');
      return;
    }
    if (!auto) status(t('commands.previewing'));
    const res = await runTrackedCommand({
      tutorial: identity.tutorialKey,
      step: identity.stepId,
      command: command.id || command.type,
      generation: identity.generation,
    });
    if (!sameStep() || token !== currentPreviewToken()) return;
    await showPreviewContent(res);
    if (auto || !sameStep() || token !== currentPreviewToken()) return;
    if (res.passed === false) {
      toast(t('commands.previewCommandFailed'), true);
    }
  } catch (e) {
    if (auto) return;
    handleError(e, {
      feature: 'commands',
      message: t('commands.previewFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}
