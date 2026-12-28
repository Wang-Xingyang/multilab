/** Workspace-owned state: open editor buffers and file listings. */
export const workspaceState = {
  currentFiles: [],
  activeFileIndex: 0,
  stepLoadSeq: 0,
  stepLoading: false,
  progressClearing: false,
  fileTreeFetching: false,
  fileTreeActivePath: null,
};
