import { loadFilesIntoEditor } from './editor-tabs.js';
import { loadNotebookFromStep } from './notebook.js';

/**
 * Apply a host-snapshot file list to every step view (editor tabs and the
 * notebook panel) together so step loads, resets, solutions and environment
 * switches cannot drift apart.
 */
export function applyStepFilesSnapshot(step, files = [], { ui } = {}) {
  const list = files || [];
  loadFilesIntoEditor(list, { ui, entryFile: step?.entry_file });
  loadNotebookFromStep(step, list);
}
