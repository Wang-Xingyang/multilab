/**
 * Monaco boot/lifecycle controller.
 */
import { state, isFileDirty } from './state.js';
import { t } from './messages.js';
import { renderFileTabs, syncEditorToCurrentFile } from './editor-tabs.js';
import { defineEditorThemes, editorThemeFor } from './editor-themes.js';
import { renderErrorStateHtml } from './views/stateView.js';

function clearEditorError() {
  document.querySelector('#editor-wrap .editor-state')?.remove();
}

function renderEditorError(message) {
  const wrap = document.getElementById('editor-wrap');
  if (!wrap) return;
  let overlay = wrap.querySelector('.editor-state');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'panel-state-overlay editor-state error';
    wrap.appendChild(overlay);
  }
  overlay.innerHTML = renderErrorStateHtml({
    title: t('editor.loadFailedTitle'),
    desc: message,
  });
}

export function hideLoadingMsg(text) {
  const el = document.getElementById('loading-msg');
  if (el) {
    el.style.display = 'none';
    el.textContent = '';
    el.classList.remove('boot-warn');
  }
  if (text) {
    renderEditorError(text);
    return;
  }
  clearEditorError();
}

export function bootEditor() {
  if (typeof require !== 'function' || typeof require.config !== 'function') {
    hideLoadingMsg(t('boot.monacoMissing'));
    return;
  }
  require.config({ paths: { vs: '/vendor/monaco-editor/min/vs' } });
  const timer = setTimeout(() => {
    if (state.editor) return;
    hideLoadingMsg(t('boot.monacoTimeout'));
  }, 15000);
  require(['vs/editor/editor.main'], () => {
    clearTimeout(timer);
    hideLoadingMsg();
    defineEditorThemes(monaco);
    state.editor = monaco.editor.create(document.getElementById('monaco'), {
      value: '',
      language: 'c',
      theme: editorThemeFor(state.theme),
      fontSize: 14,
      fontFamily: '"JetBrains Mono","Consolas",monospace',
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      tabSize: 4,
    });
    state.editor.onDidChangeModelContent(() => {
      if (state.suppressModified) return;
      const file = state.currentFiles[state.activeFileIndex];
      if (!file) return;
      const wasDirty = isFileDirty(file);
      file.content = state.editor.getValue();
      if (isFileDirty(file) !== wasDirty) renderFileTabs();
    });
    syncEditorToCurrentFile();
    if (typeof document !== 'undefined') {
      document.dispatchEvent(new CustomEvent('ml-editor-ready'));
    }
  }, (err) => {
    clearTimeout(timer);
    console.error('[MultiLab] Monaco load failed:', err);
    hideLoadingMsg(t('boot.monacoFailed'));
  });
}
