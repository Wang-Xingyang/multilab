/**
 * Panel facade: layout/command UI from panel-layout.js and auxiliary
 * preview/test views from preview-controller.js.
 */
export {
  getPanelDecls,
  panelDecl,
  panelDeclared,
  isPanelVisible,
  previewPanelAvailable,
  notebookPanelAvailable,
  setPanelHooks,
  applyProgressToUi,
  applyProgress,
  applyPanelLayout,
  applyStepCommands,
  setFileTreeCollapsed,
  toggleFileTree,
  togglePanelVisibility,
  getTutorialPanelKinds,
  getPanelTopologyState,
  applyPanelTopology,
  resetPanelTopology,
} from './panel-layout.js';

export {
  revealAuxPanel,
  showTestResults,
  renderPreviewFrame,
  renderPreviewUrlFrame,
  showPreviewContent,
  showStaticPreview,
  prefetchStaticPreview,
  resetPreviewContent,
  clearLivePreview,
  showLivePreviewState,
  parsePreviewOutput,
} from './preview-controller.js';
