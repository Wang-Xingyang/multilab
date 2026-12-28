import net from 'net';
import { AppError } from '../http/AppError.js';

export const PREVIEW_URL_MARKER = 'MULTILAB_PREVIEW_URL=';

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const LOOPBACK_TARGETS = new Map([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', '127.0.0.1'],
  ['0.0.0.0', '127.0.0.1'],
  ['::1', '::1'],
  ['::', '::1'],
]);

function previewForwardError(error, code = 'preview_forward_failed') {
  if (error?.code && String(error.code).startsWith('preview_')) return error;
  const reason = error?.message ? `: ${error.message}` : '';
  const wrapped = new AppError(
    code,
    `Could not open preview port forwarding${reason}`,
    { statusCode: code === 'preview_forward_unsupported' ? 501 : 502 }
  );
  if (error) wrapped.cause = error;
  return wrapped;
}

export { previewForwardError };

/**
 * Incrementally find MULTILAB_PREVIEW_URL=<http(s) URL> in PTY output.
 * Complete lines are scanned; a partial final line is parsed on flush().
 */
export function createPreviewUrlParser() {
  let buffer = '';
  let found = false;

  const scan = (rawLine) => {
    if (found) return null;
    const line = String(rawLine || '').replace(ANSI_ESCAPE_RE, '');
    const match = line.match(/MULTILAB_PREVIEW_URL=(https?:\/\/\S+)/);
    if (!match) return null;
    found = true;
    return match[1];
  };

  return {
    push(chunk) {
      if (found) return null;
      buffer += String(chunk ?? '');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        const url = scan(line);
        if (url) return url;
        newline = buffer.indexOf('\n');
      }
      if (buffer.length > 16_384) buffer = buffer.slice(-16_384);
      return null;
    },
    flush() {
      if (found) return null;
      const line = buffer;
      buffer = '';
      return scan(line);
    },
  };
}

export function parsePreviewUrl(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AppError('preview_url_invalid', 'Preview URL must be a valid http(s) URL', {
      statusCode: 400,
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError('preview_url_invalid', 'Preview URL must use http or https', {
      statusCode: 400,
    });
  }
  if (url.username || url.password) {
    throw new AppError('preview_url_invalid', 'Preview URL must not contain credentials', {
      statusCode: 400,
    });
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError('preview_url_invalid', 'Preview URL has an invalid host or port', {
      statusCode: 400,
    });
  }
  const loopbackTarget = LOOPBACK_TARGETS.get(host) || null;
  return {
    url: url.toString(),
    host,
    port,
    loopback: Boolean(loopbackTarget),
    targetHost: loopbackTarget || host,
  };
}

export function rewritePreviewUrlForTunnel(rawUrl, localPort) {
  const url = new URL(rawUrl);
  url.hostname = '127.0.0.1';
  url.port = String(localPort);
  return url.toString();
}

function listenTcpServer(server) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(previewForwardError(error));
    };
    const onListening = () => {
      server.removeListener('error', onError);
      server.on('error', () => {});
      resolve(server.address());
    };
    server.once('error', onError);
    server.listen({ host: '127.0.0.1', port: 0 }, onListening);
  });
}

async function closeTcpServer(server, sockets) {
  for (const socket of sockets) {
    try { socket.destroy(); } catch { /* already gone */ }
  }
  sockets.clear();
  await new Promise((resolve) => {
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * Local loopback TCP forward used by simulated SSH. It mirrors the SSH
 * provider's forwardOut tunnel without requiring a real remote transport.
 */
export async function createLocalTcpForward({ host, port } = {}) {
  const targetHost = String(host || '').trim();
  const targetPort = Number(port);
  if (!targetHost || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new AppError('preview_url_invalid', 'Invalid preview target', { statusCode: 400 });
  }
  const sockets = new Set();
  let closed = false;
  const server = net.createServer((client) => {
    if (closed) {
      client.destroy();
      return;
    }
    const upstream = net.connect({ host: targetHost, port: targetPort });
    sockets.add(client);
    sockets.add(upstream);
    const drop = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      try { client.destroy(); } catch { /* already gone */ }
      try { upstream.destroy(); } catch { /* already gone */ }
    };
    client.on('error', drop);
    client.on('close', drop);
    upstream.on('error', drop);
    upstream.on('close', drop);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  const address = await listenTcpServer(server);
  return {
    host: '127.0.0.1',
    port: address.port,
    close: async () => {
      if (closed) return;
      closed = true;
      await closeTcpServer(server, sockets);
    },
  };
}

/**
 * Create a loopback TCP listener that tunnels each connection through an SSH
 * client's forwardOut channel. Tunnels are bound to 127.0.0.1 only.
 */
export async function createSshTcpForward({ client, host, port } = {}) {
  const targetHost = String(host || '').trim();
  const targetPort = Number(port);
  if (!targetHost || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new AppError('preview_url_invalid', 'Invalid preview target', { statusCode: 400 });
  }
  if (!client || typeof client.forwardOut !== 'function') {
    throw new AppError(
      'preview_forward_unsupported',
      'SSH port forwarding is not available in this client',
      { statusCode: 501 }
    );
  }
  const sockets = new Set();
  let closed = false;
  const server = net.createServer((socket) => {
    if (closed) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    try {
      client.forwardOut(
        '127.0.0.1',
        socket.localPort || 0,
        targetHost,
        targetPort,
        (error, stream) => {
          if (error || !stream) {
            sockets.delete(socket);
            try { socket.destroy(); } catch { /* already gone */ }
            return;
          }
          if (closed) {
            try { stream.destroy?.(); } catch { /* already gone */ }
            sockets.delete(socket);
            try { socket.destroy(); } catch { /* already gone */ }
            return;
          }
          sockets.add(stream);
          const drop = () => {
            sockets.delete(socket);
            sockets.delete(stream);
            try { socket.destroy(); } catch { /* already gone */ }
            try { stream.destroy?.(); } catch { /* already gone */ }
          };
          stream.on('error', drop);
          stream.once('close', drop);
          socket.once('close', drop);
          socket.pipe(stream);
          stream.pipe(socket);
        }
      );
    } catch {
      sockets.delete(socket);
      try { socket.destroy(); } catch { /* already gone */ }
    }
  });
  const address = await listenTcpServer(server);
  return {
    host: '127.0.0.1',
    port: address.port,
    close: async () => {
      if (closed) return;
      closed = true;
      await closeTcpServer(server, sockets);
    },
  };
}
