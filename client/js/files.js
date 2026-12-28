/**
 * Files facade for app.js and feature modules.
 * Implementation is split across editor-tabs.js, step-actions.js,
 * file-tree.js and file-picker.js.
 */
export {
  langForName,
  syncActiveEditor,
  setEditorEmpty,
  currentStepUi,
  loadFilesIntoEditor,
  renderFileTabs,
  closeFile,
  switchFile,
  syncEditorToCurrentFile,
  applyDiskFileUpdate,
  syncOpenFilesFromDisk,
} from './editor-tabs.js';

export {
  saveCurrentStep,
  saveFile,
  resetCurrentStep,
  applySolution,
  workspaceRelativeName,
  openFileFromContainer,
} from './step-actions.js';

export {
  renderFileTree,
  refreshFileTree,
  highlightFileTreePath,
} from './file-tree.js';

export {
  fetchFileList,
  renderFileList,
  loadFilePickerList,
  openFilePicker,
  closeFilePicker,
} from './file-picker.js';
