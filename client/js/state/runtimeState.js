import { DEFAULT_WORKSPACE_LOCATION } from '../../../shared/workspace.js';

/** Runtime-owned mutable state: network, editor/terminal instances, theme. */
export const runtimeState = {
  ws: null,
  editor: null,
  term: null,
  fitAddon: null,
  commandBusy: false,
  notebookBusy: false,
  shellBusy: false,
  shellPhase: null,
  sessionEpoch: null,
  reconnectNeeded: false,
  sshConnection: null,
  runtimeReadiness: null,
  theme: (typeof localStorage !== 'undefined' && localStorage.getItem('multilab-theme')) || 'dark',
  suppressModified: false,
  wsForceClose: false,
  wsReconnectTimer: null,
  workspaceRoot: DEFAULT_WORKSPACE_LOCATION,
  player: {
    platform: 'unknown',
    local_lab_supported: true,
    local_lab_initialized: false,
    selected_environment: null,
  },
};
