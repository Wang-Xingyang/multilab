import { apiGet } from './api.js';
import { errorMessage } from './errors.js';
import { state } from './state.js';
import {
  changePythonEnvironment,
  connectSsh,
  createLocal,
  disconnectSsh,
  exitLocal,
} from './lab-controller.js';
import { renderReconnectButton } from './runtime-info.js';
import { t } from './messages.js';
import { renderSshOnlyView, renderDiagnosticsView } from './views/diagnosticsView.js';
import { renderErrorStateHtml } from './views/stateView.js';
import { applyPanelAccessUi } from './lab-access-ui.js';

let requestSeq = 0;
let inFlight = { key: null, promise: null };

function bindPythonEnvironmentSelect(tutorialKey) {
  const select = document.getElementById('python-env-select');
  if (!select || !tutorialKey) return;
  select.addEventListener('change', async () => {
    const key = select.value;
    select.disabled = true;
    try {
      await changePythonEnvironment(tutorialKey, key);
    } finally {
      await refreshDiagnosticsPane(tutorialKey, { force: true });
    }
  });
}

function bindSshForm(tutorialKey) {
  const form = document.getElementById('ssh-form');
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    await connectSsh(tutorialKey);
    await refreshDiagnosticsPane(tutorialKey, { force: true });
  });
  document.getElementById('ssh-disconnect')?.addEventListener('click', async () => {
    await disconnectSsh(tutorialKey);
    await refreshDiagnosticsPane(tutorialKey, { force: true });
  });
  document.getElementById('local-connect')?.addEventListener('click', async () => {
    await createLocal(tutorialKey);
    await refreshDiagnosticsPane(tutorialKey, { force: true });
  });
  document.getElementById('local-exit')?.addEventListener('click', async () => {
    await exitLocal(tutorialKey);
    await refreshDiagnosticsPane(tutorialKey, { force: true });
  });
}

function renderDiagnosticsPane(pane, key, html) {
  pane.innerHTML = html;
  pane.dataset.diagKey = key;
  bindSshForm(key || null);
  bindPythonEnvironmentSelect(key || null);
}

function connectionForRuntime(connection, runtime = {}) {
  if (!connection) return {};
  if (runtime?.provider === 'ssh') return connection;
  if (!connection.connected && !connection.ready) return connection;
  return { ...connection, connected: false, ready: false };
}

export function refreshDiagnosticsPane(tutorialKey, opts = {}) {
  const pane = document.getElementById('pane-diagnostics');
  if (!pane) return Promise.resolve();
  const key = tutorialKey || '';
  const force = Boolean(opts?.force);
  if (!force && pane.dataset.diagKey === key) return Promise.resolve();
  if (!force && inFlight.key === key && inFlight.promise) return inFlight.promise;
  const seq = ++requestSeq;
  let promise;
  promise = (async () => {
    try {
      let html;
      if (!key) {
        const connection = await apiGet('/api/lab/connection');
        if (seq !== requestSeq) return;
        const runtime = connection.runtime || {};
        const visibleConnection = connectionForRuntime(connection, runtime);
        state.sshConnection = visibleConnection;
        renderReconnectButton();
        state.runtimeReadiness = runtime.session_ready === false
          ? { ready: false, status: 'offline', issues: [{ code: 'offline' }] }
          : null;
        html = renderSshOnlyView(visibleConnection, state.player, runtime);
      } else {
        const data = await apiGet(`/api/diagnostics?tutorial=${encodeURIComponent(key)}`);
        if (seq !== requestSeq) return;
        const visibleConnection = connectionForRuntime(data.connection, data.runtime || {});
        state.sshConnection = visibleConnection;
        renderReconnectButton();
        state.runtimeReadiness = data.runtime?.readiness || null;
        html = renderDiagnosticsView({ ...data, connection: visibleConnection }, state.player);
      }
      renderDiagnosticsPane(pane, key, html);
      applyPanelAccessUi();
    } catch (e) {
      if (seq !== requestSeq) return;
      pane.innerHTML = `<div class="aux-empty error">${renderErrorStateHtml({
        title: t('diagnostics.loadFailedTitle'),
        detail: errorMessage(e),
      })}</div>`;
      delete pane.dataset.diagKey;
      bindSshForm(null);
      bindPythonEnvironmentSelect(null);
      state.runtimeReadiness = null;
      applyPanelAccessUi();
    } finally {
      if (inFlight.promise === promise) inFlight = { key: null, promise: null };
    }
  })();
  inFlight = { key, promise };
  return promise;
}
