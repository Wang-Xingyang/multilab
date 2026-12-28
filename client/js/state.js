/** Shared UI/runtime state store for no-bundler modules. */
import {
  createEmptyProgress,
  createEmptyStepAccess,
  previousStepsComplete as sharedPreviousStepsComplete,
  deriveStepAccessState,
  commandButtonEnabled,
} from '../../shared/step-state-machine.js';
import { FALLBACK_PANELS as SHARED_FALLBACK_PANELS } from '../../shared/panels.js';
import { runtimeState } from './state/runtimeState.js';
import { sessionState } from './state/sessionState.js';
import { workspaceState } from './state/workspaceState.js';
import { viewState } from './state/viewState.js';

export const EMPTY_PROGRESS = createEmptyProgress();

export const EMPTY_STEP_ACCESS = createEmptyStepAccess();

export { runtimeState, sessionState, workspaceState, viewState };

export const state = {
  ...runtimeState,
  ...sessionState,
  ...workspaceState,
  ...viewState,
  currentProgress: EMPTY_PROGRESS,
  currentStepAccess: { ...EMPTY_STEP_ACCESS },
};

export const FALLBACK_PANELS = SHARED_FALLBACK_PANELS;

export const TERM_THEME = {
  dark: {
    background: '#141821', foreground: '#e8ecf4', cursor: '#e8ecf4', selectionBackground: '#2c3445',
    black: '#12151b', red: '#f26d78', green: '#3ecf8e', yellow: '#e8b45a',
    blue: '#6ab3ff', magenta: '#b58ad9', cyan: '#5cc8c8', white: '#e8ecf4',
    brightBlack: '#6b768b', brightRed: '#f58b94', brightGreen: '#68d9a4', brightYellow: '#edc47a',
    brightBlue: '#8ac2ff', brightMagenta: '#c9a4e6', brightCyan: '#7dd8d8', brightWhite: '#ffffff',
  },
  light: {
    background: '#ffffff', foreground: '#18202d', cursor: '#18202d', selectionBackground: '#cfe0ff',
    black: '#18202d', red: '#d12b3c', green: '#0a8a5e', yellow: '#a66c00',
    blue: '#2f6fed', magenta: '#8b4bb5', cyan: '#167c8a', white: '#5f6b7e',
    brightBlack: '#8e99ab', brightRed: '#b32433', brightGreen: '#08734f', brightYellow: '#8d5a00',
    brightBlue: '#245ad1', brightMagenta: '#75409a', brightCyan: '#126673', brightWhite: '#18202d',
  },
};

export function currentStepObj() {
  return state.currentTutorial?.steps?.[state.currentStep] || null;
}

export function currentTutorialKey() {
  return state.currentTutorial?.source_key || state.currentTutorial?.id;
}

/** Captures the loaded step identity for guarding async work and payloads. */
export function captureStepIdentity() {
  return {
    tutorialKey: currentTutorialKey(),
    stepId: currentStepObj()?.id,
    generation: state.currentStepAccess?.generation ?? null,
    stepLoadSeq: state.stepLoadSeq,
  };
}

/** True while the captured identity still belongs to the loaded step and generation. */
export function isSameStepIdentity(identity) {
  if (!identity) return false;
  const generation = state.currentStepAccess?.generation ?? null;
  return state.stepLoadSeq === identity.stepLoadSeq
    && currentTutorialKey() === identity.tutorialKey
    && currentStepObj()?.id === identity.stepId
    && generation === (identity.generation ?? null);
}

/** Scope carried by tutorial-scoped events for the current step view. */
export function currentEventScope() {
  const identity = captureStepIdentity();
  return {
    tutorialId: identity.tutorialKey || null,
    stepId: identity.stepId || null,
    generation: identity.generation,
    sessionEpoch: state.sessionEpoch ?? null,
  };
}

/** Any client-visible execution (declared command, notebook, or free shell). */
export function runtimeBusy() {
  return Boolean(state.commandBusy || state.notebookBusy || state.shellBusy);
}

/**
 * True while an execution is actually running and can be interrupted.
 * The post-prompt shell sync phase stays in runtimeBusy() for input/command
 * gating but is not interruptible.
 */
export function runtimeInterruptible() {
  if (state.commandBusy || state.notebookBusy) return true;
  return Boolean(state.shellBusy && state.shellPhase !== 'syncing');
}

/** Open editor buffers are dirty only when their content differs from disk. */
export function isFileDirty(file) {
  return Boolean(file) && file.content !== file.originalContent;
}

export function stepEditorWritable() {
  return effectiveStepAccess().editorWritable;
}

export function previousStepsComplete() {
  return sharedPreviousStepsComplete(
    state.currentTutorial?.steps || [],
    state.currentStep,
    state.currentProgress?.completed || {}
  );
}

export function stepAccessContext({ busy = runtimeBusy() } = {}) {
  return {
    step: currentStepObj(),
    access: state.currentStepAccess,
    steps: state.currentTutorial?.steps || [],
    currentStepIndex: state.currentStep,
    progress: state.currentProgress,
    commandBusy: busy,
  };
}

/** Single derived source for editor/terminal/command availability and panel reason. */
export function effectiveStepAccess() {
  return deriveStepAccessState(stepAccessContext());
}

export function stepCommandsAllowed() {
  if (state.stepLoading) return false;
  return effectiveStepAccess().commandsAllowed;
}

export function stepShellInputAllowed() {
  if (state.stepLoading || state.notebookBusy) return false;
  return effectiveStepAccess().terminalInputAllowed;
}

export function stepCommandEnabled(type, opts = {}) {
  if (state.stepLoading && type !== 'interrupt') return false;
  return commandButtonEnabled(type, stepAccessContext(opts));
}

export function stepCommand(step, type) {
  return (step?.commands || []).find(
    cmd => (cmd.type === type || cmd.id === type) && cmd.available !== false
  ) || null;
}

export function stepPreviewSource(step) {
  if (stepCommand(step, 'preview')) return 'command';
  return step?.has_static_preview ? 'static' : null;
}
