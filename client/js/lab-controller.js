import { status } from './ui.js';
import { t } from './messages.js';
import { apiJson } from './api.js';
import { handleError, errorMessage } from './errors.js';
import { confirmDialog } from './dialog.js';
import { state, currentTutorialKey, currentStepObj, captureStepIdentity, isSameStepIdentity } from './state.js';
import { applyStepAccess } from './progress.js';
import { applyPanelLayout, applyProgress, applyProgressToUi, applyStepCommands } from './panel-layout.js';
import { applyStepFilesSnapshot } from './step-view.js';
import { renderTutorialStepText } from './step-renderer.js';
import { saveCurrentStep } from './step-actions.js';
import { assertCommandsIdle } from './command-lifecycle.js';
import { reconnectWS } from './terminal.js';
import { fetchStepState } from './tutorial-service.js';

function sshFormPayload() {
  const password = document.getElementById('ssh-password')?.value || '';
  const payload = {
    host: document.getElementById('ssh-host')?.value || '',
    port: Number(document.getElementById('ssh-port')?.value || 22),
    username: document.getElementById('ssh-user')?.value || '',
  };
  if (password) payload.password = password;
  return payload;
}

async function saveBeforeEnvironmentSwitch() {
  try {
    assertCommandsIdle();
    await saveCurrentStep({ silent: true });
    return true;
  } catch (e) {
    handleError(e, {
      feature: 'save',
      message: t('save.saveFailed', { error: errorMessage(e) }),
      notify: true,
    });
    return false;
  }
}

function applySwitchedStep(stepState) {
  if (!stepState || !state.currentTutorial) return false;
  const steps = state.currentTutorial.steps || [];
  const index = steps.findIndex(step => step.id === stepState.step);
  if (index < 0) return false;
  state.stepLoadSeq += 1;
  state.stepLoading = false;
  state.currentStep = index;
  applyStepAccess(stepState);
  applyProgress(stepState.progress);
  applyStepFilesSnapshot(steps[index], stepState.files || [], { ui: stepState.ui });
  applyPanelLayout();
  renderTutorialStepText();
  applyProgressToUi();
  applyStepCommands();
  return true;
}

// Offline browsing does not advance saved current_step, so an environment switch
// may not return a step; reload the step the student is actually looking at.
async function applyEnvironmentStep(stepState) {
  if (applySwitchedStep(stepState)) return;
  if (!state.currentTutorial) return;
  const identity = captureStepIdentity();
  if (!identity.stepId) return;
  try {
    const result = await fetchStepState(identity.tutorialKey, identity.stepId);
    if (!isSameStepIdentity(identity)) return;
    applySwitchedStep(result);
  } catch (e) {
    handleError(e, {
      feature: 'lab',
      message: t('tutorial.switchFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export async function applyDevRuntimeSwitch(result = {}) {
  if (!result?.runtime_changed) return;
  const tutorialKey = currentTutorialKey();
  reconnectWS({ reason: t('ws.reconnectReasonDevRuntime') });
  await applyEnvironmentStep(result.step || null);
}

export async function createLocal(tutorialKey) {
  try {
    if (!(await saveBeforeEnvironmentSwitch())) return;
    status(t('lab.creatingLocal'));
    const result = await apiJson('/api/lab/local', {
      tutorial: tutorialKey || undefined,
      step: currentStepObj()?.id,
    });
    reconnectWS({ reason: t('ws.reconnectReasonThisComputer') });
    await applyEnvironmentStep(result.step);
    status(t('lab.localReady'));
    } catch (e) {
    handleError(e, {
      feature: 'lab',
      message: t('lab.localCreateFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

async function submitSshConnect(payload, tutorialKey) {
  status(t('lab.connecting'));
  const result = await apiJson('/api/lab/connect', {
    ...payload,
    tutorial: tutorialKey || undefined,
    step: currentStepObj()?.id,
  });
  reconnectWS({ reason: t('ws.reconnectReasonSshRemote') });
  await applyEnvironmentStep(result.step);
  const conn = result.connection || {};
  status(t('lab.connected', { user: conn.username || '', host: conn.host || '' }));
  return result;
}

function reportSshConnectError(error) {
  handleError(error, {
    feature: 'lab',
    message: t('lab.connectFailed', { error: errorMessage(error) }),
    notify: true,
  });
}

async function confirmHostKeyChange(error, payload) {
  if (error?.code !== 'ssh_host_key_mismatch') return null;
  const presented = error.payload?.presentedFingerprint;
  const expected = error.payload?.expectedFingerprint;
  if (!presented || !expected) return null;
  const host = payload.host ? `${payload.host}:${payload.port || 22}` : '';
  const confirmed = await confirmDialog({
    title: t('sshTrust.title'),
    body: t('sshTrust.body', { host, old: expected, new: presented }),
    confirmText: t('sshTrust.trust'),
    cancelText: t('dialog.cancel'),
    danger: true,
  });
  return confirmed ? presented : null;
}

export async function connectSsh(tutorialKey) {
  if (!(await saveBeforeEnvironmentSwitch())) return;
  const payload = sshFormPayload();
  try {
    await submitSshConnect(payload, tutorialKey);
  } catch (e) {
    const acceptedFingerprint = await confirmHostKeyChange(e, payload);
    if (!acceptedFingerprint) {
      reportSshConnectError(e);
      return;
    }
    try {
      await submitSshConnect({ ...payload, acceptHostKeyFingerprint: acceptedFingerprint }, tutorialKey);
    } catch (retryError) {
      reportSshConnectError(retryError);
    }
  }
}

export async function disconnectSsh(tutorialKey) {
  try {
    if (!(await saveBeforeEnvironmentSwitch())) return;
    status(t('lab.disconnecting'));
    const result = await apiJson('/api/lab/disconnect', {
      tutorial: tutorialKey || undefined,
      step: currentStepObj()?.id,
    });
    reconnectWS({ reason: t('ws.reconnectReasonDisconnected') });
    await applyEnvironmentStep(result.step);
    status(t('lab.disconnected'));
      return result;
  } catch (e) {
    handleError(e, {
      feature: 'lab',
      message: t('lab.disconnectFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export async function exitLocal(tutorialKey) {
  try {
    if (!(await saveBeforeEnvironmentSwitch())) return;
    status(t('lab.exitingLocal'));
    const result = await apiJson('/api/lab/disconnect', {
      tutorial: tutorialKey || undefined,
      step: currentStepObj()?.id,
    });
    reconnectWS({ reason: t('ws.reconnectReasonLocalExit') });
    await applyEnvironmentStep(result.step);
    status(t('lab.exitedLocal'));
      return result;
  } catch (e) {
    handleError(e, {
      feature: 'lab',
      message: t('lab.exitLocalFailed', { error: errorMessage(e) }),
      notify: true,
    });
  }
}

export async function changePythonEnvironment(tutorialKey, key) {
  if (!(await saveBeforeEnvironmentSwitch())) return false;
  try {
    status(t('lab.pythonEnvSaving'));
    await apiJson('/api/runtime/python-environment', { tutorial: tutorialKey, key });
    reconnectWS({ reason: t('ws.reconnectReasonPythonEnv') });
    status(t('lab.pythonEnvApplied'));
    return true;
  } catch (e) {
    handleError(e, {
      feature: 'lab',
      message: t('lab.pythonEnvSaveFailed', { error: errorMessage(e) }),
      notify: true,
    });
    return false;
  }
}
