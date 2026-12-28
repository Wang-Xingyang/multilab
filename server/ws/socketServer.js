import { WebSocketServer } from 'ws';
import { TerminalConnection } from './TerminalConnection.js';
import { handleNotebookMessage } from './notebookSocket.js';
import { createTutorialEventBroadcaster } from './tutorialEventBroadcaster.js';

export function attachSocketServer(server, {
  runtimeManager,
  getRuntimeSession,
  commandService,
  saveService,
  notebookKernelService = null,
  pythonEnvironmentService = null,
  eventBus = null,
  runtimeTrace = null,
  getSimulatedLatencyMs = null,
}) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const hub = createTutorialEventBroadcaster({ eventBus });

  wss.on('close', () => {
    hub.close();
  });

  wss.on('connection', (ws) => {
    const connection = new TerminalConnection({
      ws,
      runtimeManager,
      getRuntimeSession,
      commandService,
      saveService,
      pythonEnvironmentService,
      eventBus,
      runtimeTrace,
      getSimulatedLatencyMs,
    });
    hub.add(ws);
    connection.open();

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (await handleNotebookMessage(msg, { send: payload => connection.send(payload), notebookKernelService })) {
        return;
      }

      if (msg.type === 'command') {
        await connection.runCommand(msg);
        return;
      }

      if (msg.type === 'input') {
        connection.input(msg);
        return;
      }

      if (msg.type === 'resize') {
        await connection.resize(msg.cols, msg.rows);
        return;
      }

      if (msg.type === 'interrupt') {
        if (connection.hasActiveCommand()) {
          connection.interruptCommand();
        } else if (notebookKernelService?.isBusy?.()) {
          await notebookKernelService.interrupt({
            onEvent: event => connection.send({ type: 'notebook_event', requestId: null, ...event }),
          }).catch(() => {});
        } else {
          await connection.interruptTerminal();
        }
        connection.send({ type: 'status', status: 'interrupted' });
      }
    });

    ws.on('close', () => {
      connection.close();
      hub.remove(ws);
      if (!hub.size()) {
        notebookKernelService?.shutdown?.({ reason: 'ws-closed' }).catch(() => {});
      }
    });
  });

  return wss;
}
