import http from 'http';
import { createApp } from './app.js';
import { attachSocketServer } from './ws/socketServer.js';
import { bootRuntime } from './boot.js';

/**
 * Build the HTTP application and WebSocket entry for one service container.
 */
export function createRuntimeServer(services) {
  const app = createApp(services);
  const server = http.createServer(app);
  const wss = attachSocketServer(server, services);
  return { app, server, wss };
}

export function listenRuntimeServer(server, { host = '127.0.0.1', port = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Create a server, boot the selected runtime, start the server-owned external
 * workspace watch, and begin listening. The watch lifetime is tied to the
 * server close event so every entry point shares the same lifecycle.
 */
export async function startRuntimeServer(services, {
  host = '127.0.0.1',
  port = 0,
  startExternalWatch = true,
} = {}) {
  const runtime = createRuntimeServer(services);
  const ensured = await bootRuntime(services);
  if (startExternalWatch) {
    services.workspaceService.startExternalWatch();
    runtime.server.on('close', () => services.workspaceService.stopExternalWatch());
  }
  await listenRuntimeServer(runtime.server, { host, port });
  return { ...runtime, ensured };
}
