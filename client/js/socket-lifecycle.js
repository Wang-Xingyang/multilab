/**
 * Connection lifecycle events shared by the WebSocket layer and feature
 * modules. Keeps terminal.js free of notebook imports while ensuring every
 * reconnect/close path notifies the same subscribers.
 */
export const SOCKET_LIFECYCLE_EVENT = Object.freeze({
  CLOSED: 'closed',
  RECONNECTED: 'reconnected',
});

const lifecycleListeners = new Set();
const notebookEventListeners = new Set();

function notify(listeners, value, label) {
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch (error) {
      console.error(`[MultiLab] ${label} listener failed:`, error);
    }
  }
}

export function subscribeSocketLifecycle(listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('Socket lifecycle listener must be a function');
  }
  lifecycleListeners.add(listener);
  return () => lifecycleListeners.delete(listener);
}

export function emitSocketLifecycle(event) {
  notify(lifecycleListeners, event, 'socket lifecycle');
}

export function emitSocketClosed(detail = {}) {
  emitSocketLifecycle({ type: SOCKET_LIFECYCLE_EVENT.CLOSED, ...detail });
}

export function emitSocketReconnected() {
  emitSocketLifecycle({ type: SOCKET_LIFECYCLE_EVENT.RECONNECTED });
}

export function subscribeNotebookEvents(listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('Notebook event listener must be a function');
  }
  notebookEventListeners.add(listener);
  return () => notebookEventListeners.delete(listener);
}

export function emitNotebookEvent(message) {
  notify(notebookEventListeners, message, 'notebook event');
}
