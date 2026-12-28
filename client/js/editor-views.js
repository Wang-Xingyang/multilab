/**
 * Step-scoped docked views inside the editor column.
 *
 * Test results dock below Monaco so code stays visible while results show.
 */
import { state } from './state.js';
import { t } from './messages.js';
import { CHECK_ICON, COPY_ICON, copyText, toast } from './ui.js';

let copyResetTimer = null;

function panel() {
  return document.getElementById('pane-test-results');
}

function setCopyButtonState(btn, copied) {
  if (!btn) return;
  const label = copied ? t('content.copied') : t('content.copy');
  btn.innerHTML = copied ? CHECK_ICON : COPY_ICON;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.classList.toggle('is-copied', copied);
}

function resultsHandle() {
  return document.getElementById('drag-h-results');
}

function setResultsHandleVisible(visible) {
  const handle = resultsHandle();
  if (handle) handle.style.display = visible ? '' : 'none';
}

export function showTestResultsPanel() {
  const el = panel();
  if (!el) return;
  el.classList.add('visible');
  setResultsHandleVisible(true);
  if (state.editor) state.editor.layout();
}

export function hideTestResultsPanel() {
  setResultsHandleVisible(false);
  const el = panel();
  if (!el || !el.classList.contains('visible')) return;
  el.classList.remove('visible');
  if (state.editor) state.editor.layout();
}

export function clearStepEditorViews() {
  hideTestResultsPanel();
  const badge = document.getElementById('test-result-badge');
  if (badge) {
    badge.hidden = true;
    badge.className = 'test-result-badge';
    badge.textContent = '';
  }
  const body = document.getElementById('test-results-body');
  if (body) body.replaceChildren();
  clearTimeout(copyResetTimer);
  setCopyButtonState(document.getElementById('test-results-copy-btn'), false);
}

export function initEditorViews() {
  setResultsHandleVisible(false);
  const closeBtn = document.getElementById('test-results-close-btn');
  if (closeBtn) closeBtn.addEventListener('click', hideTestResultsPanel);
  const copyBtn = document.getElementById('test-results-copy-btn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const output = panel()?.querySelector('.test-result-output')?.textContent || '';
      if (!output) return;
      try {
        await copyText(output);
        setCopyButtonState(copyBtn, true);
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          if (copyBtn.isConnected) setCopyButtonState(copyBtn, false);
        }, 1500);
      } catch {
        toast(t('content.copyFailed'), true);
      }
    });
  }
}
