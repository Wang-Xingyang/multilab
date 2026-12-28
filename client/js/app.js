import { applyStaticCopy } from './messages.js';
import { initTheme } from './theme.js';
import { initLayout } from './layout.js';
import { initHostDrawer, setHostDrawerRefreshHandler } from './host-drawer.js';
import { refreshDiagnosticsPane } from './diagnostics.js';
import { initTutorialPicker } from './library.js';
import { loadTutorialList, enterStep } from './tutorial-loader.js';
import {
  setPanelHooks,
  applyPanelLayout,
  applyProgress,
  applyStepCommands,
} from './panels.js';
import {
  initTerminal,
  initWS,
  setTutorialEventCallback,
  setWsReconnectedCallback,
  cancelTerminalFileSync,
  applyTerminalInputGate,
  sendTerminalResize,
} from './terminal.js';
import { publishPreviewEvent, resetPreviewBridgeState } from './preview-bridge.js';
import { describeTutorialEventSync } from './tutorial-events.js';
import { state, currentEventScope, currentTutorialKey } from './state.js';
import { fetchTutorial } from './tutorial-service.js';
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON, tutorialEventMatchesScope } from '../../shared/event-contract.js';
import { loadPlayerInfo } from './runtime-info.js';
import {
  refreshFileTree,
  setFileTreeOpenHandler,
  fileTreeReflectsChanges,
} from './file-tree.js';
import { setPickerOpenHandler } from './file-picker.js';
import {
  syncOpenFilesFromDisk,
  externalChangeTouchesOpenFiles,
} from './editor-tabs.js';
import { initEditorViews } from './editor-views.js';
import { openFileFromContainer } from './files.js';
import { runPreview } from './commands.js';
import { initDevTrace } from './dev-trace.js';
import { initDevUi } from './dev-ui.js';
import { initAboutDialog } from './about.js';
import { initDesktopSettings } from './desktop-settings.js';
import { bootEditor } from './boot-editor.js';
import { initShortcuts } from './shortcuts.js';
import { initHeaderControls } from './header-controls.js';
import { initTopologyEditor } from './topology-editor.js';
import { saveCurrentStep, saveFile } from './step-actions.js';
import {
  initNotebook,
  handleNotebookLayoutApplied,
  handleNotebookEvent,
  handleNotebookSocketClosed,
} from './notebook.js';
import {
  SOCKET_LIFECYCLE_EVENT,
  subscribeNotebookEvents,
  subscribeSocketLifecycle,
} from './socket-lifecycle.js';

setFileTreeOpenHandler(openFileFromContainer);
setPickerOpenHandler(openFileFromContainer);
setHostDrawerRefreshHandler(() => refreshDiagnosticsPane(currentTutorialKey()));

initTheme();
initLayout();
initEditorViews();
initTopologyEditor();
initNotebook({ saveCurrentStep, saveFile });
subscribeNotebookEvents(handleNotebookEvent);
subscribeSocketLifecycle(event => {
  if (event?.type === SOCKET_LIFECYCLE_EVENT.CLOSED) handleNotebookSocketClosed();
});
initHostDrawer();
initTutorialPicker();
applyPanelLayout();
initTerminal();
loadPlayerInfo().finally(() => initWS());

// Server owns workspace invalidation; the frontend only reacts to events and
// refocuses. Tree refreshes read the host archive snapshot immediately; events
// that may change open file contents trigger the version-check sync.
setTutorialEventCallback((event = {}) => {
  if (event.type === TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED && event.sessionEpoch != null) {
    state.sessionEpoch = event.sessionEpoch;
  }
  if (!tutorialEventMatchesScope(event, currentEventScope())) return;
  publishPreviewEvent(event);
  const action = describeTutorialEventSync(event);
  if (!action) return;
  if (action.completeCommand) {
    state.commandBusy = false;
    applyStepCommands();
    sendTerminalResize();
  }
  if (action.cancelTerminalFileSync) cancelTerminalFileSync();
  const alreadyApplied = action.reason === WORKSPACE_CHANGE_REASON.EXTERNAL
    && fileTreeReflectsChanges(action.changes);
  if (!alreadyApplied && action.refreshTree) refreshFileTree(false);
  const skipOpenFilesSync = action.reason === WORKSPACE_CHANGE_REASON.EXTERNAL
    && !externalChangeTouchesOpenFiles(action.changes);
  if (!skipOpenFilesSync && action.syncOpenFiles) syncOpenFilesFromDisk();
  if (action.applyProgress) applyProgress(action.applyProgress);
});
setWsReconnectedCallback(async () => {
  resetPreviewBridgeState();
  const key = currentTutorialKey();
  if (key && state.currentTutorial && !state.stepLoading) {
    try {
      const tutorial = await fetchTutorial(key);
      if (currentTutorialKey() === key && tutorial?.progress) {
        applyProgress(tutorial.progress);
      }
    } catch {
      // Reconnect resync is best-effort; live events will still arrive.
    }
  }
  refreshFileTree(false);
  syncOpenFilesFromDisk();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    refreshFileTree(false);
    syncOpenFilesFromDisk();
  }
});

applyStaticCopy();

setPanelHooks({
  selectStep: (index) => enterStep(index),
  refreshTree: (force) => refreshFileTree(force),
  onCommandsApplied: () => applyTerminalInputGate(),
  onPreviewShown: () => runPreview({ auto: true }),
  onLayoutApplied: () => handleNotebookLayoutApplied(),
});

// Tutorial list does not depend on Monaco: editor failures still allow reading.
let tutorialsLoaded = false;
function ensureTutorialsLoaded() {
  if (tutorialsLoaded) return;
  tutorialsLoaded = true;
  loadTutorialList();
}
ensureTutorialsLoaded();

bootEditor();
initShortcuts();
initHeaderControls();
initAboutDialog();
initDesktopSettings();
initDevTrace();
initDevUi();
