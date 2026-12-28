/**
 * Single interpretation of tutorial lifecycle events for player UI reactions
 * and the preview bridge's cached event state.
 */
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON } from '../../shared/event-contract.js';

const OPEN_FILE_SYNC_WORKSPACE_REASONS = new Set([
  WORKSPACE_CHANGE_REASON.EXTERNAL,
  WORKSPACE_CHANGE_REASON.FILES_WRITTEN,
]);

function eventData(event) {
  return event?.data && typeof event.data === 'object' ? event.data : {};
}

/**
 * Map one tutorial event to UI invalidation work. Returns null for events
 * that do not affect the workspace view.
 */
export function describeTutorialEventSync(event = {}) {
  const data = eventData(event);
  if (event.type === TUTORIAL_EVENT.PROGRESS_CHANGED) {
    return {
      reason: event.type,
      changes: null,
      refreshTree: false,
      syncOpenFiles: false,
      applyProgress: data.progress || null,
      cancelTerminalFileSync: false,
      completeCommand: false,
    };
  }
  if (event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED) {
    const reason = data.reason || WORKSPACE_CHANGE_REASON.CHANGED;
    return {
      reason,
      changes: data.changes || null,
      refreshTree: true,
      syncOpenFiles: OPEN_FILE_SYNC_WORKSPACE_REASONS.has(reason),
      applyProgress: null,
      cancelTerminalFileSync: false,
      completeCommand: false,
    };
  }
  if (event.type === TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED) {
    return {
      reason: event.type,
      changes: null,
      refreshTree: true,
      syncOpenFiles: true,
      applyProgress: null,
      cancelTerminalFileSync: true,
      completeCommand: false,
    };
  }
  if (event.type === TUTORIAL_EVENT.COMMAND_FINISHED) {
    return {
      reason: event.type,
      changes: null,
      refreshTree: true,
      syncOpenFiles: true,
      applyProgress: null,
      cancelTerminalFileSync: false,
      completeCommand: true,
    };
  }
  if (event.type === TUTORIAL_EVENT.STEP_LOADED) {
    return {
      reason: event.type,
      changes: null,
      refreshTree: true,
      syncOpenFiles: false,
      applyProgress: null,
      cancelTerminalFileSync: false,
      completeCommand: false,
    };
  }
  if (event.type === TUTORIAL_EVENT.PROGRESS_CLEARED) {
    return {
      reason: event.type,
      changes: null,
      refreshTree: false,
      syncOpenFiles: false,
      applyProgress: null,
      cancelTerminalFileSync: false,
      completeCommand: false,
    };
  }
  return null;
}

/**
 * Map one tutorial event to the preview bridge cache entry it updates.
 * Returns { field, value } or null when the event carries no cached state.
 */
export function describeTutorialEventPreview(event = {}) {
  const data = eventData(event);
  const at = event.at ?? Date.now();
  switch (event.type) {
    case TUTORIAL_EVENT.WORKSPACE_CHANGED:
      return {
        field: 'workspace',
        value: {
          seq: event.seq ?? null,
          reason: data.reason || WORKSPACE_CHANGE_REASON.CHANGED,
          changes: data.changes || null,
          at,
        },
      };
    case TUTORIAL_EVENT.COMMAND_STARTED:
      return {
        field: 'command',
        value: {
          seq: event.seq ?? null,
          state: 'running',
          command: data.command ?? null,
          commandType: data.commandType ?? null,
          terminal: data.terminal ?? null,
          startedAt: data.startedAt ?? at,
        },
      };
    case TUTORIAL_EVENT.COMMAND_FINISHED:
      return {
        field: 'command',
        value: {
          seq: event.seq ?? null,
          state: 'finished',
          outcome: data.outcome ?? (data.passed ? 'completed' : 'error'),
          command: data.command ?? null,
          commandType: data.commandType ?? null,
          terminal: data.terminal ?? null,
          startedAt: data.startedAt ?? null,
          finishedAt: data.finishedAt ?? at,
          exitCode: data.exitCode ?? null,
          passed: Boolean(data.passed),
        },
      };
    case TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED:
      return {
        field: 'terminal',
        value: { seq: event.seq ?? null, at },
      };
    case TUTORIAL_EVENT.PROGRESS_CLEARED:
      return { field: 'progressClearedAt', value: at };
    case TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED:
      return {
        field: 'runtime',
        value: {
          seq: event.seq ?? null,
          reason: data.reason ?? null,
          provider: data.provider ?? null,
          sessionReady: Boolean(data.sessionReady),
          sessionEpoch: event.sessionEpoch ?? null,
          at,
        },
      };
    case TUTORIAL_EVENT.LIVE_STATE_CHANGED:
      return {
        field: 'liveState',
        value: {
          seq: event.seq ?? null,
          source: data.source ?? null,
          ok: Boolean(data.ok),
          state: data.state ?? null,
          format: data.format ?? null,
          reason: data.reason ?? null,
          error: data.error ?? null,
          exitCode: data.exitCode ?? null,
          durationMs: data.durationMs ?? null,
          at,
        },
      };
    default:
      return null;
  }
}
