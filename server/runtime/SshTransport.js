import ssh2 from 'ssh2';
import path from 'path';
import { AppError } from '../http/AppError.js';
import { rewriteCanonicalWorkspace } from './localShellEnv.js';
import { sanitize } from '../services/SshConnectionStore.js';
import { toFileBytes } from '../util/fileContent.js';
export { shQuote, shellJoin } from '../util/shell.js';

const { Client } = ssh2;

export function mapCanonical(value, workspaceLink) {
  if (!workspaceLink) return String(value || '');
  return rewriteCanonicalWorkspace(String(value || ''), workspaceLink);
}

export function posixJoin(root, rel) {
  return rel ? `${String(root).replace(/\/$/, '')}/${rel}` : root;
}

export function normalizeHostFingerprint(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

export async function buildAuth(connection, password, {
  knownHostFingerprint = null,
  acceptHostKeyFingerprint = null,
  onHostKey = null,
} = {}) {
  const cfg = sanitize(connection);
  if (!cfg.host || !cfg.username) {
    throw new AppError('ssh_unconfigured', 'SSH host and username are required', {
      statusCode: 400,
    });
  }
  if (!password) {
    throw new AppError('ssh_auth_missing', 'SSH password is required', {
      statusCode: 400,
    });
  }
  const acceptedFingerprint = normalizeHostFingerprint(acceptHostKeyFingerprint);
  const auth = {
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    readyTimeout: 15000,
    hostHash: 'sha256',
    password: String(password),
    hostVerifier: (hash) => {
      if (typeof onHostKey === 'function') onHostKey(hash);
      if (!knownHostFingerprint) return true;
      if (acceptedFingerprint && hash === acceptedFingerprint) return true;
      return hash === knownHostFingerprint;
    },
  };
  return auth;
}

export function explainSshError(error) {
  const code = error?.code || '';
  const level = error?.level || '';
  const msg = error?.message || String(error);
  const wrap = (wrappedCode, message) => {
    const wrapped = new AppError(wrappedCode, message, { statusCode: 502 });
    wrapped.cause = error;
    return wrapped;
  };
  if (/Host denied \(verification failed\)|host key verification/i.test(msg)) {
    return wrap(
      'ssh_host_key_mismatch',
      'SSH host key verification failed. The host key differs from the pinned key.'
    );
  }
  if (
    level === 'client-authentication'
    || /All configured authentication methods failed|authentication methods failed|Permission denied/i.test(msg)
  ) {
    return wrap(
      'ssh_auth_failed',
      'SSH authentication failed. Check the username and password.'
    );
  }
  if (code === 'ECONNREFUSED' || /ECONNREFUSED/.test(msg)) {
    return wrap(
      'ssh_refused',
      'SSH port is not open. Start the lab machine and make sure the player and port forwarding run on the same machine.'
    );
  }
  if (
    level === 'client-timeout'
    || code === 'ETIMEDOUT'
    || code === 'ENOTFOUND'
    || code === 'EAI_AGAIN'
    || code === 'EHOSTUNREACH'
    || code === 'ENETUNREACH'
    || /Timed out while waiting|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/i.test(msg)
  ) {
    return wrap(
      'ssh_connect_failed',
      'Could not reach the SSH lab. Check the host, port, and network.'
    );
  }
  if (
    code === 'ECONNRESET'
    || /ECONNRESET|reset by peer|Connection reset|handshake|Connection lost before/i.test(msg)
  ) {
    return wrap(
      'ssh_reset',
      'The SSH port is reachable but sshd did not respond. Start sshd on the lab machine.'
    );
  }
  return error;
}

export function sshConnect(auth) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    const finish = (err, client) => {
      if (settled) return;
      settled = true;
      if (err) {
        try { conn.end(); } catch { /* ignore */ }
        reject(err);
      } else {
        resolve(client);
      }
    };
    // ssh2 leaves Nagle's algorithm on. Without its native crypto binding
    // (for example inside Electron) each packet is split into several socket
    // writes, and Nagle plus delayed ACKs then stalls every round trip.
    conn.once('connect', () => conn.setNoDelay(true));
    conn.on('ready', () => finish(null, conn));
    conn.on('error', error => finish(explainSshError(error)));
    conn.connect(auth);
  });
}

export function sshExec(client, command, { maxOutputBytes = null } = {}) {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      const limit = Number(maxOutputBytes);
      const hasLimit = Number.isFinite(limit) && limit > 0;
      let stdout = '';
      let stderr = '';
      let capturedBytes = 0;
      let truncated = false;
      let settled = false;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        resolve({
          stdout,
          stderr,
          exitCode: typeof code === 'number' ? code : 0,
          ...(truncated ? { truncated: true } : {}),
        });
      };
      const append = (chunk, streamName) => {
        if (truncated) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        if (!hasLimit) {
          const text = buffer.toString('utf8');
          if (streamName === 'stdout') stdout += text;
          else stderr += text;
          return;
        }
        const remaining = limit - capturedBytes;
        if (remaining <= 0 || buffer.length > remaining) {
          truncated = true;
          if (remaining > 0) {
            const slice = buffer.subarray(0, remaining).toString('utf8');
            if (streamName === 'stdout') stdout += slice;
            else stderr += slice;
            capturedBytes += remaining;
          }
          try { stream.close?.(); } catch { /* already closed */ }
          try { stream.signal?.('TERM'); } catch { /* signal unsupported */ }
          finish(null);
          return;
        }
        capturedBytes += buffer.length;
        const text = buffer.toString('utf8');
        if (streamName === 'stdout') stdout += text;
        else stderr += text;
      };
      stream.on('data', chunk => append(chunk, 'stdout'));
      stream.stderr?.on('data', chunk => append(chunk, 'stderr'));
      stream.on('close', finish);
      stream.on('error', (streamError) => {
        if (settled) return;
        settled = true;
        reject(streamError);
      });
    });
  });
}

export function sshExecStream(client, command, {
  maxOutputBytes = null,
  onStdout = null,
  input = null,
} = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const limit = Number(maxOutputBytes);
    const hasLimit = Number.isFinite(limit) && limit > 0;
    client.exec(command, (error, stream) => {
      if (error) {
        if (!settled) {
          settled = true;
          reject(error);
        }
        return;
      }
      const stopRemote = () => {
        try { stream.signal?.('TERM'); } catch { /* signal unsupported */ }
        try { stream.close?.(); } catch { /* already closed */ }
        try { stream.destroy?.(); } catch { /* already destroyed */ }
      };
      const fail = (failure) => {
        if (settled) return;
        settled = true;
        stopRemote();
        reject(failure);
      };
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      let stderr = '';
      let receivedBytes = 0;
      stream.on('data', (chunk) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        receivedBytes += buffer.length;
        if (hasLimit && receivedBytes > limit) {
          fail(new AppError(
            'ssh_output_too_large',
            `SSH command output exceeded ${limit} bytes`,
            { statusCode: 500 }
          ));
          return;
        }
        try {
          onStdout?.(buffer);
        } catch (handlerError) {
          fail(handlerError);
        }
      });
      stream.stderr?.on('data', (chunk) => {
        if (stderr.length >= 8192) return;
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        stderr = `${stderr}${text}`.slice(0, 8192);
      });
      stream.on('error', error => fail(error));
      stream.on('close', (code, signal) => {
        finish({
          exitCode: typeof code === 'number' ? code : null,
          signal: signal || null,
          stderr,
        });
      });
      if (input !== null) stream.end(input);
    });
  });
}

export function sshPty(client, command) {
  return new Promise((resolve, reject) => {
    client.exec(command, { pty: { term: 'xterm-256color', cols: 80, rows: 24 } }, (error, stream) => {
      if (error) reject(error);
      else resolve(stream);
    });
  });
}

export function sshSftp(client) {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) reject(error);
      else resolve(sftp);
    });
  });
}

export function sftpWrite(sftp, dest, content, mode = 0o644) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const stream = sftp.createWriteStream(dest, { mode });
    const done = (err) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    stream.on('close', () => done());
    stream.on('error', done);
    stream.end(toFileBytes(content));
  });
}

export function sftpMkdir(sftp, dir) {
  return new Promise((resolve, reject) => {
    if (!dir || dir === '/') {
      resolve();
      return;
    }
    sftp.mkdir(dir, (error) => {
      if (!error || isExistsError(error)) {
        resolve();
        return;
      }
      sftpMkdir(sftp, path.posix.dirname(dir)).then(() => {
        sftp.mkdir(dir, (again) => {
          if (!again || isExistsError(again)) resolve();
          else reject(again);
        });
      }).catch(reject);
    });
  });
}

function isExistsError(error) {
  return error?.code === 4 || error?.code === 11 || error?.code === 'EEXIST';
}

const SFTP_WALK_MAX_DEPTH = 64;

function isSymlinkEntry(entry) {
  if (typeof entry?.attrs?.isSymbolicLink === 'function') return entry.attrs.isSymbolicLink();
  if (typeof entry?.longname === 'string' && entry.longname.startsWith('l')) return true;
  return Boolean(entry?.attrs?.mode && (entry.attrs.mode & 0o170000) === 0o120000);
}

function isDirEntry(entry) {
  if (typeof entry?.attrs?.isDirectory === 'function') return entry.attrs.isDirectory();
  if (entry?.longname?.startsWith('d')) return true;
  return Boolean(entry?.attrs?.mode && (entry.attrs.mode & 0o40000));
}

export async function sftpWalk(sftp, root, rel, depth = 0) {
  if (depth >= SFTP_WALK_MAX_DEPTH) {
    throw new AppError(
      'ssh_workspace_too_deep',
      `remote workspace exceeds the maximum directory depth (${SFTP_WALK_MAX_DEPTH})`,
      { statusCode: 500 }
    );
  }
  const dir = rel ? posixJoin(root, rel) : root;
  const names = await sftpReaddir(sftp, dir);
  const out = [];
  for (const entry of names) {
    if (entry.filename === '.' || entry.filename === '..') continue;
    // Match the host-side walker: never follow symlinks out of the workspace.
    if (isSymlinkEntry(entry)) continue;
    const name = rel ? `${rel}/${entry.filename}` : entry.filename;
    if (isDirEntry(entry)) {
      out.push({ name, type: 'dir' });
      out.push(...await sftpWalk(sftp, root, name, depth + 1));
    } else {
      const content = await sftpRead(sftp, posixJoin(root, name));
      out.push({ name, type: 'file', content });
    }
  }
  return out;
}

function sftpReaddir(sftp, dir) {
  return new Promise((resolve, reject) => {
    sftp.readdir(dir, (error, list) => {
      if (error) reject(error);
      else resolve(list || []);
    });
  });
}

function sftpRead(sftp, filePath) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = sftp.createReadStream(filePath);
    stream.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}
