import { state, effectiveStepAccess } from './state.js';
import { normalizeProgress, normalizeStepAccess } from '../../shared/step-state-machine.js';
import { t } from './messages.js';
import { applyPanelAccessUi } from './lab-access-ui.js';

export { normalizeProgress };

export const STEP_DOT_WINDOW = 5;

export function visibleStepWindow(total, currentIndex, windowSize = STEP_DOT_WINDOW) {
  const totalCount = Math.max(0, Number(total) || 0);
  const size = Math.max(1, Number(windowSize) || STEP_DOT_WINDOW);
  if (totalCount === 0) {
    return { start: 0, end: 0, lead: false, trail: false };
  }
  const current = Math.min(Math.max(0, Number(currentIndex) || 0), totalCount - 1);
  if (totalCount <= size) {
    return { start: 0, end: totalCount, lead: false, trail: false };
  }
  let start = current - Math.floor(size / 2);
  if (start < 0) start = 0;
  if (start + size > totalCount) start = totalCount - size;
  return {
    start,
    end: start + size,
    lead: start > 0,
    trail: start + size < totalCount,
  };
}

export function stepDotSlots(total, currentIndex, windowSize = STEP_DOT_WINDOW) {
  const win = visibleStepWindow(total, currentIndex, windowSize);
  const slots = Array(windowSize).fill(null);
  const count = win.end - win.start;
  const pad = total <= windowSize ? Math.floor((windowSize - count) / 2) : 0;
  for (let i = 0; i < count; i++) slots[pad + i] = win.start + i;
  return { ...win, slots };
}

function editorReadOnlyMessage(accessState) {
  if (!accessState.runtimeAvailable) return t('editor.readOnlyOffline');
  if (accessState.lecture) return t('editor.readOnlyLecture');
  if (!accessState.previousComplete) {
    return state.currentStepAccess?.editable
      ? t('editor.readOnlyPrerequisite')
      : t('editor.readOnlyLocked');
  }
  return t('editor.readOnlyUnavailable');
}

export function applyEditorReadOnly(editor = state.editor) {
  if (!editor) return;
  const accessState = effectiveStepAccess();
  const readOnly = !accessState.editorWritable;
  const options = { readOnly };
  if (readOnly) options.readOnlyMessage = { value: editorReadOnlyMessage(accessState) };
  editor.updateOptions(options);
}

export function applyStepAccess(result) {
  if (!result) return;
  state.currentStepAccess = normalizeStepAccess(result);
  applyEditorReadOnly();
  applyPanelAccessUi();
}

/**
 * Classify every step into the status palette shared by the progress popover
 * and the bottom step rail: done / doing / blocked / visited / todo.
 */
export function computeStepStatuses(tutorial, progress = {}, currentStepIndex = 0) {
  const steps = tutorial?.steps || [];
  const completed = progress?.completed && typeof progress.completed === 'object'
    ? progress.completed
    : {};
  const editable = progress?.editable && typeof progress.editable === 'object'
    ? progress.editable
    : {};
  const visited = new Set(Array.isArray(progress?.visited) ? progress.visited : []);
  const enteredEditable = new Set(
    Object.entries(progress?.entered_editable && typeof progress.entered_editable === 'object'
      ? progress.entered_editable
      : {})
      .filter(([, value]) => Boolean(value))
      .map(([id]) => id)
  );
  let previousComplete = true;
  return steps.map((step, index) => {
    const id = step?.id || '';
    const done = Boolean(completed[id]);
    const canEdit = Boolean(editable[id]);
    const lecture = step?.needs_edit === false;
    let status;
    if (lecture) {
      if (done) status = { status: 'done', labelKey: 'progress.statusDone' };
      else if (visited.has(id)) status = { status: 'visited', labelKey: 'progress.statusVisited' };
      else status = { status: 'todo', labelKey: 'progress.statusTodo' };
    } else if (!previousComplete && (canEdit || done)) {
      status = {
        status: 'blocked',
        labelKey: 'progress.statusBlocked',
        hintKey: done ? 'progress.blockedDoneHint' : 'progress.blockedHint',
      };
    } else if (done) {
      status = { status: 'done', labelKey: 'progress.statusDone' };
    } else if (canEdit && enteredEditable.has(id)) {
      status = { status: 'doing', labelKey: 'progress.statusDoing' };
    } else if (visited.has(id)) {
      status = { status: 'visited', labelKey: 'progress.statusVisited' };
    } else {
      status = { status: 'todo', labelKey: 'progress.statusTodo' };
    }
    const current = index === currentStepIndex;
    const countedDone = done && (lecture || previousComplete);
    previousComplete = previousComplete && done;
    return {
      ...status,
      id,
      index,
      step,
      done,
      current,
      countedDone,
      className: current ? `${status.status} current` : status.status,
    };
  });
}

export function stepIndexFromId(tutorial, stepId) {
  if (!tutorial?.steps || !stepId) return -1;
  return tutorial.steps.findIndex(step => step.id === stepId);
}
