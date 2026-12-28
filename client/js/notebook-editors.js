import { state, stepEditorWritable } from './state.js';
import { t } from './messages.js';
import { editorThemeFor } from './editor-themes.js';
import { cellSourceText } from '../../shared/notebook.js';
import {
  view,
  isKernelBusy,
  isKernelLocked,
} from './notebook-state.js';
import { runNotebookCell } from './notebook-kernel.js';
import { notebookCodeLanguage } from './notebook-model.js';

function disposeEditorEntry(item) {
  try { item.resizeObserver?.disconnect?.(); } catch { /* disposed */ }
  try { item.contentSizeListener?.dispose?.(); } catch { /* disposed */ }
  try { item.editor?.dispose?.(); } catch { /* disposed */ }
  try { item.model?.dispose?.(); } catch { /* disposed */ }
}

export function disposeEditors() {
  for (const item of view.editors.splice(0)) disposeEditorEntry(item);
}

export function disposeCellEditors(cell) {
  for (let index = view.editors.length - 1; index >= 0; index -= 1) {
    const item = view.editors[index];
    if (item.cell !== cell) continue;
    view.editors.splice(index, 1);
    disposeEditorEntry(item);
  }
}

function fitEditorHeight(entry) {
  const { editor, container } = entry;
  if (!editor || !container || !container.isConnected) return;
  if (container.clientWidth <= 0) return;
  const height = Math.min(Math.max(editor.getContentHeight(), 76), 520);
  if (container.style.height !== `${height}px`) {
    container.style.height = `${height}px`;
    editor.layout();
  }
}

export function layoutEditors() {
  for (const entry of view.editors) {
    try { entry.editor?.layout?.(); } catch { /* ignore */ }
    fitEditorHeight(entry);
  }
}

export function scheduleEditorLayout() {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(layoutEditors);
  else layoutEditors();
}

export function createCodeEditor(container, cell, { onChange } = {}) {
  const readOnly = !stepEditorWritable() || isKernelLocked();
  const editor = globalThis.monaco.editor.create(container, {
    value: cellSourceText(cell),
    language: notebookCodeLanguage(state.currentNotebook?.notebook),
    theme: editorThemeFor(state.theme),
    fontFamily: '"JetBrains Mono","Consolas",monospace',
    fontSize: 13,
    lineHeight: 20,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    wordWrap: 'on',
    lineNumbers: 'on',
    glyphMargin: false,
    folding: false,
    renderLineHighlight: 'none',
    scrollbar: { vertical: 'auto', horizontal: 'auto', alwaysConsumeMouseWheel: false },
    padding: { top: 8, bottom: 8 },
    tabSize: 4,
    readOnly,
  });
  const entry = {
    editor,
    model: editor.getModel(),
    container,
    cell,
    creating: true,
    readOnly,
    resizeObserver: null,
    contentSizeListener: null,
  };
  editor.onDidChangeModelContent(() => {
    if (entry.creating || isKernelBusy()) return;
    cell.source = editor.getValue();
    onChange?.();
    fitEditorHeight(entry);
  });
  entry.contentSizeListener = editor.onDidContentSizeChange?.(() => fitEditorHeight(entry)) || null;
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => fitEditorHeight(entry));
    observer.observe(container);
    entry.resizeObserver = observer;
  }
  const keyMod = globalThis.monaco?.KeyMod;
  const keyCode = globalThis.monaco?.KeyCode;
  if ((keyMod?.CtrlCmd !== undefined) && (keyCode?.Enter !== undefined) && typeof editor.addAction === 'function') {
    editor.addAction({
      id: 'multilab-run-cell',
      label: t('notebook.runCellTitle'),
      keybindings: [keyMod.CtrlCmd | keyCode.Enter],
      run: () => { runNotebookCell(cell); },
    });
  }
  view.editors.push(entry);
  entry.creating = false;
  requestAnimationFrame(() => fitEditorHeight(entry));
  return entry;
}
