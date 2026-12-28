import { escapeAttr } from '../ui.js';
import { t } from '../messages.js';
import { computeStepStatuses } from '../progress.js';

export function renderProgressSummary(tutorial, progress, currentStepIndex = 0) {
  if (!tutorial?.steps?.length) {
    return `<div class="save-progress-empty">${escapeAttr(t('progress.noTutorial'))}</div>`;
  }
  const steps = tutorial.steps;
  const total = steps.length;
  const statuses = computeStepStatuses(tutorial, progress, currentStepIndex);
  const doneCount = statuses.filter(item => item.countedDone).length;
  const rows = statuses.map((item) => {
    const { step, index, id, current } = item;
    const hintAttr = item.hintKey ? ` title="${escapeAttr(t(item.hintKey))}"` : '';
    const currentAttr = current ? ' aria-current="step"' : '';
    const currentMarkup = current
      ? `\n        <span class="save-progress-step-current">${escapeAttr(t('progress.statusCurrent'))}</span>`
      : '';
    const title = step?.title || id;
    return `<div class="save-progress-step-item" role="listitem">
      <button type="button" class="save-progress-step ${item.className}" data-step-index="${index}"${hintAttr}${currentAttr}>
        <span class="save-progress-marker" aria-hidden="true"></span>
        <span class="save-progress-step-index">${index + 1}</span>
        <span class="save-progress-step-title">${escapeAttr(title)}</span>
        <span class="save-progress-step-status">${escapeAttr(t(item.labelKey))}</span>${currentMarkup}
      </button>
    </div>`;
  }).join('');
  const percent = total ? Math.round((doneCount / total) * 100) : 0;
  return `
    <div class="save-progress-head">
      <div class="save-progress-heading">
        <span class="save-progress-eyebrow">${escapeAttr(t('progress.heading'))}</span>
        <span class="save-progress-title">${escapeAttr(tutorial.title || tutorial.id || '')}</span>
      </div>
      <span class="save-progress-count">${escapeAttr(t('progress.completedCount', { done: doneCount, total }))}</span>
    </div>
    <div class="save-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${doneCount}">
      <span style="width: ${percent}%"></span>
    </div>
    <div class="save-progress-steps" role="list">${rows}</div>
  `;
}
