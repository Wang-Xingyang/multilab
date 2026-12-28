import path from 'path';
import fs from 'fs/promises';

const DEFAULTS = {
  host: '',
  port: 22,
  username: '',
};

export class SshConnectionStore {
  constructor({ runtimeStateDir }) {
    this.storePath = path.join(runtimeStateDir, 'ssh-connection.json');
    this.knownHostsPath = path.join(runtimeStateDir, 'ssh-known-hosts.json');
  }

  async read() {
    try {
      const raw = JSON.parse(await fs.readFile(this.storePath, 'utf8'));
      return sanitize(raw);
    } catch (error) {
      if (error.code === 'ENOENT') return { ...DEFAULTS };
      throw error;
    }
  }

  async write(partial) {
    const next = sanitize({ ...(await this.read()), ...partial });
    await fs.mkdir(path.dirname(this.storePath), { recursive: true });
    await fs.writeFile(this.storePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return next;
  }

  async clear() {
    await fs.rm(this.storePath, { force: true });
    return { ...DEFAULTS };
  }

  async readKnownHosts() {
    try {
      const raw = JSON.parse(await fs.readFile(this.knownHostsPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      return Object.fromEntries(
        Object.entries(raw).filter(([key, value]) => typeof key === 'string' && typeof value === 'string')
      );
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async knownHostFingerprint(connection) {
    const hosts = await this.readKnownHosts();
    return hosts[knownHostKey(connection)] || null;
  }

  async rememberKnownHost(connection, fingerprint) {
    if (!fingerprint) return null;
    const id = knownHostKey(connection);
    const hosts = await this.readKnownHosts();
    if (hosts[id] === fingerprint) return fingerprint;
    hosts[id] = fingerprint;
    await fs.mkdir(path.dirname(this.knownHostsPath), { recursive: true });
    await fs.writeFile(this.knownHostsPath, `${JSON.stringify(hosts, null, 2)}\n`, 'utf8');
    return fingerprint;
  }
}

export function knownHostKey(connection) {
  const cfg = sanitize(connection);
  const host = cfg.host.includes(':') && !cfg.host.startsWith('[') ? `[${cfg.host}]` : cfg.host;
  return `${host}:${cfg.port}`;
}

export function sanitize(raw = {}) {
  const port = Number(raw.port);
  return {
    host: String(raw.host || '').trim(),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
    username: String(raw.username || '').trim(),
  };
}

export function publicConnection(config, {
  connected = false,
  ready = false,
  error = null,
  errorCode = null,
  hasPassword = false,
} = {}) {
  return {
    ...sanitize(config),
    has_password: Boolean(hasPassword),
    connected: Boolean(connected),
    ready: Boolean(ready),
    error: error || null,
    error_code: errorCode || null,
  };
}
