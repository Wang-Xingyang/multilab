/**
 * Shared panel-level state card (empty / info / error).
 *
 * Keeps error and empty surfaces visually consistent across the tutorial
 * panel, preview pane, environment drawer, file picker and file tree.
 */
import { escapeAttr } from '../ui.js';

const ICONS = {
  error: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12.5"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>',
  info: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="11" x2="12" y2="16"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  book: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  file: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  eye: '<svg class="empty-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
};

export function stateIcon(name) {
  return ICONS[name] || ICONS.info;
}

export function renderStateCardHtml({
  tone = 'info',
  icon = 'info',
  title = '',
  desc = '',
  detail = '',
  hint = '',
  list = [],
  listTitle = '',
  ordered = false,
} = {}) {
  const safeTone = ['info', 'empty', 'error'].includes(tone) ? tone : 'info';
  const head = title
    ? `<div class="state-head">
        <span class="state-icon" aria-hidden="true">${stateIcon(icon)}</span>
        <span class="state-title">${escapeAttr(title)}</span>
      </div>`
    : '';
  const descHtml = desc ? `<div class="state-desc">${escapeAttr(desc)}</div>` : '';
  const detailHtml = detail ? `<div class="state-detail">${escapeAttr(detail)}</div>` : '';
  const hintHtml = hint ? `<div class="state-hint">${escapeAttr(hint)}</div>` : '';
  const listHtml = (Array.isArray(list) && list.length)
    ? `${listTitle ? `<div class="state-list-title">${escapeAttr(listTitle)}</div>` : ''}
      <${ordered ? 'ol' : 'ul'} class="state-list">${list.map(item => `<li>${escapeAttr(item)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`
    : '';
  const role = safeTone === 'error' ? ' role="alert"' : '';
  return `<div class="state-card state-${safeTone}"${role}>
    ${head}
    ${descHtml}
    ${detailHtml}
    ${hintHtml}
    ${listHtml}
  </div>`;
}

export function renderErrorStateHtml({ title = '', desc = '', detail = '', hint = '' } = {}) {
  return renderStateCardHtml({ tone: 'error', icon: 'error', title, desc, detail, hint });
}
