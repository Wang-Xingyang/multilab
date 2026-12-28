/**
 * MultiLab step state machine (shared by server and browser).
 *
 * Owns:
 * - progress/save-state schema and normalization;
 * - selectors for editable / complete / commands-allowed;
 * - pure transitions for step events;
 * - button and terminal gating derived from step access.
 *
 * File IO, archive construction and command execution stay outside.
 */

export const STEP_EVENT = Object.freeze({
  VISIT: 'visit',
  UNLOCK: 'unlock',
  LECTURE_COMPLETE: 'lecture_complete',
  ENTER_EDITABLE: 'enter_editable',
  ARCHIVE_BUILT: 'archive_built',
  TEST_RESULT: 'test_result',
  RESET: 'reset',
  SOLUTION: 'solution',
});

function objectMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function deleteEntry(map, key) {
  const next = { ...(map || {}) };
  delete next[key];
  return next;
}

export function createEmptyProgress() {
  return {
    current_step: null,
    visited: [],
    test_passed: {},
    test_hash: {},
    completed: {},
    editable: {},
    entered_editable: {},
    archive_built: {},
    updated_at: null,
    revision: 0,
  };
}

export function normalizeProgress(progress) {
  if (!progress || typeof progress !== 'object') return createEmptyProgress();
  const revision = Number(progress.revision);
  return {
    current_step: progress.current_step || null,
    visited: Array.isArray(progress.visited) ? [...progress.visited] : [],
    test_passed: objectMap(progress.test_passed),
    test_hash: objectMap(progress.test_hash),
    completed: objectMap(progress.completed),
    editable: objectMap(progress.editable),
    entered_editable: objectMap(progress.entered_editable),
    archive_built: objectMap(progress.archive_built),
    updated_at: progress.updated_at || null,
    revision: Number.isFinite(revision) && revision > 0 ? Math.floor(revision) : 0,
  };
}

/** Drop stale progress snapshots so out-of-order HTTP/WS replies cannot roll back state. */
export function isNewerProgress(current, next) {
  const currentRevision = Number(current?.revision) || 0;
  const nextRevision = Number(next?.revision) || 0;
  if (nextRevision > 0 && currentRevision > 0 && nextRevision < currentRevision) {
    return false;
  }
  return true;
}

export function createEmptyStepAccess() {
  return {
    editable: false,
    needs_edit: true,
    has_solution: false,
    complete: false,
    commands_allowed: false,
    runtime_available: true,
    generation: null,
  };
}

export function normalizeStepAccess(result = {}) {
  return {
    editable: Boolean(result.editable),
    needs_edit: result.needs_edit !== false,
    has_solution: Boolean(result.has_solution),
    complete: Boolean(result.complete),
    commands_allowed: result.commands_allowed === undefined
      ? undefined
      : Boolean(result.commands_allowed),
    runtime_available: result.runtime_available !== false,
    generation: result.generation ?? null,
  };
}

export function applyStepEvent(progress, event = {}) {
  const stepId = event.stepId;
  if (!stepId) throw new Error('step event requires stepId');
  const state = normalizeProgress(progress);
  switch (event.type) {
    case STEP_EVENT.VISIT: {
      const visited = state.visited.includes(stepId)
        ? state.visited
        : [...state.visited, stepId];
      return { ...state, current_step: stepId, visited };
    }
    case STEP_EVENT.UNLOCK:
      if (state.editable[stepId]) return state;
      return { ...state, editable: { ...state.editable, [stepId]: true } };
    case STEP_EVENT.LECTURE_COMPLETE:
      if (state.completed[stepId]) return state;
      return { ...state, completed: { ...state.completed, [stepId]: true } };
    case STEP_EVENT.ENTER_EDITABLE:
      if (state.entered_editable[stepId]) return state;
      return { ...state, entered_editable: { ...state.entered_editable, [stepId]: true } };
    case STEP_EVENT.ARCHIVE_BUILT:
      if (state.archive_built[stepId]) return state;
      return { ...state, archive_built: { ...state.archive_built, [stepId]: true } };
    case STEP_EVENT.TEST_RESULT:
      return {
        ...state,
        test_passed: { ...state.test_passed, [stepId]: Boolean(event.passed) },
        test_hash: { ...state.test_hash, [stepId]: event.hash ?? '' },
      };
    case STEP_EVENT.RESET:
    case STEP_EVENT.SOLUTION:
      return {
        ...state,
        test_passed: deleteEntry(state.test_passed, stepId),
        test_hash: deleteEntry(state.test_hash, stepId),
        archive_built: { ...state.archive_built, [stepId]: true },
      };
    default:
      throw new Error(`unknown step event: ${event.type}`);
  }
}

export function stepNeedsEdit(step) {
  return step?.needs_edit !== false;
}

export function stepHasTest(step) {
  return (step?.commands || []).some(cmd => cmd && cmd.type === 'test');
}

export function stepAllowsReadOnlyCommand(step, commandType) {
  return !stepNeedsEdit(step) && commandType === 'preview';
}

export function previousStepsComplete(steps = [], stepIndex = 0, completed = {}) {
  for (let i = 0; i < stepIndex; i++) {
    if (!completed?.[steps[i]?.id]) return false;
  }
  return true;
}

export function deriveStepEditable(step, stepIndex, metadata = {}, previousComplete = false) {
  if (!stepNeedsEdit(step)) return false;
  if (metadata?.editable?.[step.id]) return true;
  if (stepIndex <= 0) return stepIndex === 0;
  return Boolean(previousComplete);
}

export function stepCompleteFromState(step, metadata = {}, { hashMatches = false } = {}) {
  if (!stepNeedsEdit(step)) return Boolean(metadata?.completed?.[step.id]);
  if (stepHasTest(step)) {
    return metadata?.test_passed?.[step.id] === true && Boolean(hashMatches);
  }
  return Boolean(metadata?.entered_editable?.[step.id]);
}

export function isCommandsAllowed({ step, editable, previousComplete }) {
  if (!stepNeedsEdit(step)) return true;
  return Boolean(editable && previousComplete);
}

export const PANEL_ACCESS_REASON = Object.freeze({
  OFFLINE: 'offline',
  LOCKED: 'locked',
  LECTURE: 'lecture',
});

/** Gate step write/command access with the live runtime flag. */
export function gateStepAvailability({
  runtimeAvailable = true,
  editable = false,
  commandsAllowed = false,
} = {}) {
  const runtime = runtimeAvailable !== false;
  return {
    runtime_available: runtime,
    editable: runtime && Boolean(editable),
    commands_allowed: runtime && Boolean(commandsAllowed),
  };
}

/**
 * Single derived view of a step's local access state.
 * `access` carries server-gated flags from the loaded step snapshot;
 * editor/commands/terminal capabilities and the unavailable reason are
 * derived here so backend assertions and UI gating follow the same rules.
 */
export function deriveStepAccessState({
  step = null,
  access = null,
  steps = [],
  currentStepIndex = 0,
  progress = null,
  commandBusy = false,
} = {}) {
  const lecture = access?.needs_edit === false || (step ? !stepNeedsEdit(step) : false);
  const previousComplete = previousStepsComplete(
    steps,
    currentStepIndex,
    progress?.completed || {}
  );
  const runtimeAvailable = access?.runtime_available !== false;
  const stepEditable = Boolean(access?.editable);
  const stepCommandsAllowed = access?.commands_allowed !== false;
  const editorWritable = runtimeAvailable
    && !lecture
    && stepEditable
    && previousComplete;
  const commandsAllowed = runtimeAvailable
    && !commandBusy
    && (lecture || (stepEditable && stepCommandsAllowed && previousComplete));
  const terminalInputAllowed = runtimeAvailable && (
    Boolean(commandBusy)
    || (!lecture && stepEditable && stepCommandsAllowed && previousComplete)
  );
  let panelReason = null;
  if (access) {
    if (!runtimeAvailable) panelReason = PANEL_ACCESS_REASON.OFFLINE;
    else if (lecture) panelReason = PANEL_ACCESS_REASON.LECTURE;
    else if (!editorWritable) panelReason = PANEL_ACCESS_REASON.LOCKED;
  }
  return {
    lecture,
    previousComplete,
    runtimeAvailable,
    editorWritable,
    commandsAllowed,
    terminalInputAllowed,
    panelReason,
  };
}

export function stepCommandState(context = {}) {
  const state = deriveStepAccessState(context);
  return {
    lecture: state.lecture,
    previousComplete: state.previousComplete,
    allowed: state.commandsAllowed,
    runtimeAvailable: state.runtimeAvailable,
  };
}

export function canRunStepCommands(context = {}) {
  return stepCommandState(context).allowed;
}

export function commandButtonEnabled(type, context = {}) {
  if (type === 'interrupt') return Boolean(context.commandBusy);
  if (context.commandBusy) return false;
  const state = deriveStepAccessState(context);
  if (state.lecture) return type === 'preview' && state.runtimeAvailable;
  return state.commandsAllowed;
}

export function shellInputAllowed(context = {}) {
  return deriveStepAccessState(context).terminalInputAllowed;
}
