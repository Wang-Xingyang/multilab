import { t } from '../messages.js';

export function renderTestResultsView(pane, { passed, output }) {
  if (!pane) return;
  const badge = pane.querySelector('.test-result-badge');
  if (badge) {
    badge.className = `test-result-badge ${passed ? 'pass' : 'fail'}`;
    badge.textContent = passed ? t('testResults.pass') : t('testResults.fail');
    badge.hidden = false;
  }
  const body = pane.querySelector('.test-results-body');
  if (!body) return;
  body.replaceChildren();
  const out = document.createElement('div');
  out.className = 'test-result-output';
  out.textContent = output || t('preview.noOutput');
  body.appendChild(out);
}
