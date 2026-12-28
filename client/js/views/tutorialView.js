/**
 * Tutorial content views (DOM only).
 * Controllers decide when to render; this module only builds HTML/DOM.
 */
import { t } from '../messages.js';
import { renderErrorStateHtml, renderStateCardHtml } from './stateView.js';

export function renderEmptyStepHtml() {
  return `<div class="tutorial-placeholder">
    ${renderStateCardHtml({
      tone: 'info',
      icon: 'info',
      desc: t('tutorial.emptyStep'),
    })}
  </div>`;
}

export function renderNoTutorialsHtml(expectedDir) {
  return `<div class="tutorial-placeholder">
    ${renderStateCardHtml({
      tone: 'empty',
      icon: 'book',
      title: t('tutorial.emptyTitle'),
      desc: t('tutorial.emptySub'),
      detail: expectedDir || t('tutorial.unknownDir'),
      listTitle: t('tutorial.emptyCheckTitle'),
      list: [t('tutorial.emptyCheck1'), t('tutorial.emptyCheck2')],
      ordered: true,
    })}
  </div>`;
}

export function renderTutorialListErrorHtml(error, port) {
  return `<div class="tutorial-placeholder error">
    ${renderErrorStateHtml({
      title: t('tutorial.listFailedTitle'),
      detail: error,
      hint: t('tutorial.backendHint', { port }),
    })}
  </div>`;
}

export function renderTutorialLoadErrorHtml(error) {
  return `<div class="tutorial-placeholder error">
    ${renderErrorStateHtml({
      title: t('tutorial.loadFailedTitle'),
      detail: error,
      hint: t('tutorial.loadFailedHint'),
    })}
  </div>`;
}
