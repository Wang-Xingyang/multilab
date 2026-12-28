/**
 * Captured command lifecycle bookkeeping shared by save, step-switch and
 * preview flows without importing command execution itself.
 */
import { apiJson } from './api.js';
import { runtimeBusy } from './state.js';

const activeCommands = new Set();
const activity = {
  runPending: false,
  testPending: false,
  previewRunSeq: 0,
};

export function runTrackedCommand(body) {
  let tracked;
  tracked = apiJson('/api/commands/run', body).finally(() => {
    activeCommands.delete(tracked);
  });
  activeCommands.add(tracked);
  return tracked;
}

export async function waitForCommandsIdle() {
  while (activeCommands.size) {
    await Promise.allSettled([...activeCommands]);
  }
}

export function commandsPending() {
  return Boolean(
    activity.runPending
    || activity.testPending
    || runtimeBusy()
    || activeCommands.size
  );
}

export function assertCommandsIdle() {
  if (!commandsPending()) return;
  const error = new Error('a command or notebook run is still active');
  error.code = 'command_busy';
  throw error;
}

export function commandRunPending() {
  return activity.runPending || activity.testPending;
}

export function setRunCodePending(value) {
  activity.runPending = Boolean(value);
}

export function setTestPending(value) {
  activity.testPending = Boolean(value);
}

export function cancelScheduledPreview() {
  activity.previewRunSeq += 1;
}

export function currentPreviewToken() {
  return activity.previewRunSeq;
}

export function nextPreviewToken() {
  activity.previewRunSeq += 1;
  return activity.previewRunSeq;
}
