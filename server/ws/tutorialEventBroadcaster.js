import { TUTORIAL_EVENT_MESSAGE_TYPE } from '../../shared/event-contract.js';

/**
 * Fans tutorial events out to connected WebSocket clients.
 */
export function createTutorialEventBroadcaster({ eventBus = null } = {}) {
  const clients = new Set();

  const broadcast = (payload) => {
    const data = JSON.stringify(payload);
    for (const client of clients) {
      if (client.readyState === client.OPEN) {
        try { client.send(data); } catch { /* socket closing */ }
      }
    }
  };

  const stopEventBroadcast = eventBus
    ? eventBus.subscribe((event) => {
      broadcast({ type: TUTORIAL_EVENT_MESSAGE_TYPE, event });
    })
    : null;

  return {
    add(ws) {
      clients.add(ws);
    },
    remove(ws) {
      clients.delete(ws);
    },
    size() {
      return clients.size;
    },
    broadcast,
    close() {
      stopEventBroadcast?.();
      clients.clear();
    },
  };
}
