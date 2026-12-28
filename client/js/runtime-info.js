import { state } from './state.js';
import { apiGet } from './api.js';
import { handleError } from './errors.js';

function renderReconnectButton() {
  const btn = document.getElementById('reconnect-btn');
  if (!btn) return;
  const conn = state.sshConnection || {};
  const connected = Boolean(conn.connected || conn.ready);
  const needed = Boolean(state.reconnectNeeded);
  const show = connected || needed;
  btn.style.display = show ? '' : 'none';
  btn.disabled = !show;
  const actions = btn.closest('.pop-actions');
  if (actions) actions.style.display = show ? '' : 'none';
}

async function loadPlayerInfo() {
  try {
    const data = await apiGet('/api/runtime');
    if (data?.player) {
      state.player = {
        platform: data.player.platform || 'unknown',
        local_lab_supported: data.player.local_lab_supported !== false,
        local_lab_initialized: data.player.local_lab_initialized === true,
        selected_environment: data.player.selected_environment || null,
      };
    }
    if (data?.workspace?.location) {
      state.workspaceRoot = data.workspace.location;
    }
  } catch (e) {
    handleError(e, { feature: 'runtime', silent: true });
  }
}

export {
  renderReconnectButton,
  loadPlayerInfo,
};
