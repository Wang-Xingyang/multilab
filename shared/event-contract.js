/**
 * Shared contract for tutorial-scoped events and the preview bridge.
 * The author-facing subset is documented in docs/tutorial-authoring.md.
 */

export const TUTORIAL_EVENT_MESSAGE_TYPE = 'tutorial_event';

export const TUTORIAL_EVENT = {
  WORKSPACE_CHANGED: 'workspace.changed',
  TERMINAL_COMMAND_COMPLETED: 'terminal.command-completed',
  COMMAND_STARTED: 'command.started',
  COMMAND_FINISHED: 'command.finished',
  STEP_LOADED: 'step.loaded',
  PROGRESS_CHANGED: 'progress.changed',
  PROGRESS_CLEARED: 'progress.cleared',
  RUNTIME_SESSION_CHANGED: 'runtime.session-changed',
  LIVE_STATE_CHANGED: 'live_state.changed',
};

export const TUTORIAL_EVENT_TYPES = Object.freeze(Object.values(TUTORIAL_EVENT));

/** Inner reason carried by `workspace.changed` events. */
export const WORKSPACE_CHANGE_REASON = Object.freeze({
  CHANGED: 'changed',
  EXTERNAL: 'external-change',
  STEP_ACTIVATED: 'step-activated',
  HOST_FILES_CHANGED: 'host-files-changed',
  FILES_WRITTEN: 'files-written',
});

export const WORKSPACE_CHANGE_REASON_VALUES = Object.freeze(Object.values(WORKSPACE_CHANGE_REASON));

export function isWorkspaceChangeReason(value) {
  return typeof value === 'string' && WORKSPACE_CHANGE_REASON_VALUES.includes(value);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isWorkspaceChanges(value) {
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (!['added', 'removed', 'changed', 'truncated'].includes(key)) return false;
  }
  if (value.added !== undefined && !isStringArray(value.added)) return false;
  if (value.removed !== undefined && !isStringArray(value.removed)) return false;
  if (value.changed !== undefined && !isStringArray(value.changed)) return false;
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') return false;
  return true;
}

function isCommandTerminal(value) {
  return value === 'captured' || value === 'interactive';
}

function isTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isExitCode(value) {
  return value === null || (typeof value === 'number' && Number.isInteger(value));
}

function isLiveStateFormat(value) {
  return value === 'json' || value === 'text';
}

function isLiveStateValue(value) {
  return value === null || typeof value === 'string' || isPlainObject(value);
}

/**
 * Closed data-field contract for every tutorial event type. Each field is
 * validated when present; required fields must be present and non-undefined.
 * `nullable` explicitly allows JSON null for a present field.
 */
const EVENT_DATA_SCHEMA = Object.freeze({
  [TUTORIAL_EVENT.WORKSPACE_CHANGED]: {
    reason: { required: true, check: isWorkspaceChangeReason },
    changes: { nullable: true, check: isWorkspaceChanges },
  },
  [TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED]: {},
  [TUTORIAL_EVENT.COMMAND_STARTED]: {
    command: { required: true, check: isNonEmptyString },
    commandType: { required: true, check: isNonEmptyString },
    terminal: { required: true, check: isCommandTerminal },
    startedAt: { required: true, check: isTimestamp },
  },
  [TUTORIAL_EVENT.COMMAND_FINISHED]: {
    command: { required: true, check: isNonEmptyString },
    commandType: { required: true, check: isNonEmptyString },
    terminal: { required: true, check: isCommandTerminal },
    startedAt: { required: true, check: isTimestamp },
    finishedAt: { required: true, check: isTimestamp },
    exitCode: { required: true, nullable: true, check: isExitCode },
    passed: { required: true, check: value => typeof value === 'boolean' },
    outcome: { required: true, check: value => value === 'completed' || value === 'error' },
  },
  [TUTORIAL_EVENT.STEP_LOADED]: {
    editable: { required: true, check: value => typeof value === 'boolean' },
    sourceStep: { required: true, check: isNonEmptyString },
    inheritMode: { required: true, check: isNonEmptyString },
    hasOwnSave: { required: true, check: value => typeof value === 'boolean' },
  },
  [TUTORIAL_EVENT.PROGRESS_CHANGED]: {
    progress: { required: true, check: isPlainObject },
  },
  [TUTORIAL_EVENT.PROGRESS_CLEARED]: {},
  [TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED]: {
    reason: { required: true, check: isNonEmptyString },
    provider: { nullable: true, check: isNonEmptyString },
    sessionReady: { required: true, check: value => typeof value === 'boolean' },
  },
  [TUTORIAL_EVENT.LIVE_STATE_CHANGED]: {
    ok: { required: true, check: value => typeof value === 'boolean' },
    source: { required: true, check: isNonEmptyString },
    state: { required: true, nullable: true, check: isLiveStateValue },
    format: { required: true, check: isLiveStateFormat },
    reason: { required: true, check: isNonEmptyString },
    error: { required: true, nullable: true, check: value => typeof value === 'string' },
    exitCode: { required: true, nullable: true, check: isExitCode },
    durationMs: { required: true, check: isTimestamp },
  },
});

export function validateTutorialEventData(type, data) {
  if (!TUTORIAL_EVENT_TYPES.includes(type)) {
    throw new TypeError(`unknown tutorial event type: ${type}`);
  }
  const schema = EVENT_DATA_SCHEMA[type] || {};
  if (data === undefined || data === null) {
    for (const [key, field] of Object.entries(schema)) {
      if (field.required) throw new TypeError(`${type} data.${key} is required`);
    }
    return null;
  }
  if (!isPlainObject(data)) {
    throw new TypeError(`${type} event data must be an object`);
  }
  for (const key of Object.keys(data)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      throw new TypeError(`unknown ${type} event field: ${key}`);
    }
  }
  for (const [key, field] of Object.entries(schema)) {
    const value = data[key];
    if (value === undefined) {
      if (field.required) throw new TypeError(`${type} data.${key} is required`);
      continue;
    }
    if (value === null) {
      if (!field.nullable) throw new TypeError(`${type} data.${key} must not be null`);
      continue;
    }
    if (field.check && !field.check(value)) {
      throw new TypeError(`invalid ${type} data.${key}`);
    }
  }
  return data;
}

export const PREVIEW_BRIDGE_CHANNEL = 'multilab-preview-v1';

export const PREVIEW_BRIDGE_MESSAGE = {
  READY: 'multilab:preview-ready',
  SNAPSHOT: 'multilab:preview-snapshot',
  EVENT: 'multilab:preview-event',
  REQUEST: 'multilab:preview-request',
  RESPONSE: 'multilab:preview-response',
};

export const PREVIEW_BRIDGE_ALLOWED_REQUESTS = Object.freeze(['refresh']);

export function isPreviewBridgeRequestAllowed(action) {
  return typeof action === 'string' && PREVIEW_BRIDGE_ALLOWED_REQUESTS.includes(action);
}

export const STEP_SCOPED_EVENT_TYPES = Object.freeze([
  TUTORIAL_EVENT.WORKSPACE_CHANGED,
  TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED,
  TUTORIAL_EVENT.COMMAND_STARTED,
  TUTORIAL_EVENT.COMMAND_FINISHED,
  TUTORIAL_EVENT.STEP_LOADED,
  TUTORIAL_EVENT.PROGRESS_CHANGED,
  TUTORIAL_EVENT.LIVE_STATE_CHANGED,
]);

const STEP_SCOPED_EVENT_TYPE_SET = new Set(STEP_SCOPED_EVENT_TYPES);

export function tutorialEventMatchesScope(event, scope = {}) {
  if (!event || !scope) return false;
  if (scope.tutorialId && event.tutorialId !== scope.tutorialId) return false;
  if (scope.stepId) {
    if (STEP_SCOPED_EVENT_TYPE_SET.has(event.type)) {
      if (event.stepId !== scope.stepId) return false;
    } else if (event.stepId && event.stepId !== scope.stepId) {
      return false;
    }
  }
  if (scope.generation != null && event.generation != null && event.generation !== scope.generation) {
    return false;
  }
  if (scope.sessionEpoch != null && event.sessionEpoch !== scope.sessionEpoch) return false;
  return true;
}
