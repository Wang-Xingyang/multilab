import path from 'path';
import { randomUUID } from 'crypto';
import { RuntimeProvider, RuntimeSession } from './RuntimeProvider.js';
import { describeCapabilities, describeProbe } from './RuntimeContract.js';
import {
  evaluateCommandChecks,
  evaluatePackageChecks,
  normalizePackageRequirements,
  normalizeRequirementCommands,
} from './RuntimeRequirements.js';
import { probePackageVersions } from './PackageProbe.js';
import {
  normalizePythonEnvironment,
  pythonEnvShellPrefix,
  samePythonEnvironment,
} from './PythonEnvironment.js';
import {
  buildShellToolProbeScript,
  resolveToolProbe,
  toolVersionFromResult,
} from './ToolProbe.js';
import { describeCopyStrategy } from '../workspace/WorkspaceStrategy.js';
import { validateWorkspaceRelPath } from '../services/PathPolicy.js';
import { AppError } from '../http/AppError.js';
import { toFileBytes } from '../util/fileContent.js';
import {
  assertPreviewOutputSize,
  normalizePreviewOutputRelPath,
  previewOutputStatHelpers,
} from './PreviewOutput.js';
import {
  CANONICAL_WORKSPACE,
  SHELL_EVENT_FILE_ENV,
  TUTORIAL_DATA_ENV,
  localRcFileContents,
  normalizeTutorialDataId,
  rewriteCanonicalWorkspace,
} from './localShellEnv.js';
import { createShellEventParser } from './ShellEvents.js';
import { createSshTcpForward } from './PreviewTunnel.js';
import { knownHostKey, publicConnection, sanitize } from '../services/SshConnectionStore.js';
import { readSshWorkspaceTar, writeSshWorkspaceTar } from './SshWorkspaceArchive.js';
import { SSH_INLINE_SCRIPT_MAX_BYTES, inlineScriptPrefix } from './SshInlineScript.js';
import {
  buildAuth,
  mapCanonical,
  normalizeHostFingerprint,
  posixJoin,
  sftpMkdir,
  sftpWalk,
  sftpWrite,
  shQuote,
  shellJoin,
  sshConnect,
  sshExec,
  sshPty,
  sshSftp,
} from './SshTransport.js';

export class SshRuntimeProvider extends RuntimeProvider {
  constructor({
    workspaceDir = CANONICAL_WORKSPACE,
    connectionStore = null,
    wrapSession = session => session,
  } = {}) {
    super({ id: 'ssh', kind: 'ssh' });
    this.workspaceDir = workspaceDir;
    this.connectionStore = connectionStore;
    this.wrapSession = typeof wrapSession === 'function' ? wrapSession : (session => session);
    this.savedConnection = sanitize();
    this.password = null;
    this.connectionError = null;
    this.knownHosts = new Map();
    this.session = this.createSession();
  }

  async knownHostFingerprint(connection) {
    if (this.connectionStore?.knownHostFingerprint) {
      return this.connectionStore.knownHostFingerprint(connection);
    }
    return this.knownHosts.get(knownHostKey(connection)) || null;
  }

  async rememberHostFingerprint(connection, fingerprint) {
    if (!fingerprint) return null;
    this.knownHosts.set(knownHostKey(connection), fingerprint);
    if (this.connectionStore?.rememberKnownHost) {
      await this.connectionStore.rememberKnownHost(connection, fingerprint);
    }
    return fingerprint;
  }

  createSession({
    connection = this.savedConnection,
    password = this.password,
    acceptHostKeyFingerprint = null,
  } = {}) {
    const session = new SshRuntimeSession({ provider: this, logicalWorkspace: this.workspaceDir });
    session.connection = sanitize(connection);
    session.password = password || null;
    session.acceptHostKeyFingerprint = normalizeHostFingerprint(acceptHostKeyFingerprint);
    return this.wrapSession(session);
  }

  #hasLiveSession() {
    return Boolean(this.session?.client) || Boolean(this.session?.ready);
  }

  #activeConfig() {
    if (this.#hasLiveSession() && this.session?.connection) return this.session.connection;
    return this.savedConnection;
  }

  #setConnectionError(error) {
    this.connectionError = error
      ? { message: error?.message || String(error || ''), code: error?.code || null }
      : null;
  }

  async loadSavedConnection() {
    if (!this.connectionStore) return this.savedConnection;
    this.savedConnection = await this.connectionStore.read();
    if (!this.#hasLiveSession()) {
      this.session.connection = this.savedConnection;
      this.session.password = this.password;
    }
    return this.savedConnection;
  }

  describeConnection() {
    return publicConnection(this.#activeConfig(), {
      connected: Boolean(this.session?.client),
      ready: Boolean(this.session?.ready),
      error: this.connectionError?.message || null,
      errorCode: this.connectionError?.code || null,
      hasPassword: Boolean(this.password),
    });
  }

  #resolveConnectionUpdate(partial = {}) {
    const previous = this.savedConnection || sanitize();
    const next = sanitize({ ...previous, ...partial });
    const targetChanged = next.host !== previous.host
      || next.port !== previous.port
      || next.username !== previous.username;
    return { previous, next, targetChanged };
  }

  connectionTargetChanges(partial = {}) {
    return this.#resolveConnectionUpdate(partial).targetChanged;
  }

  async applyConnection(partial = {}) {
    const { next, targetChanged } = this.#resolveConnectionUpdate(partial);
    if (Object.prototype.hasOwnProperty.call(partial, 'password')) {
      this.password = String(partial.password || '') || null;
    } else if (targetChanged) {
      this.password = null;
    }
    this.savedConnection = next;
    if (this.connectionStore) await this.connectionStore.write(next);
    if (targetChanged && this.#hasLiveSession()) {
      // The persisted target must not diverge from the live connection: a new
      // target ends the current SSH session so the next connect uses it.
      await this.session.dispose();
      this.#setConnectionError(null);
    }
    if (!this.#hasLiveSession()) {
      this.session.connection = next;
      this.session.password = this.password;
    } else if (this.session) {
      this.session.password = this.password;
    }
    return this.describeConnection();
  }

  async disconnect() {
    this.password = null;
    this.#setConnectionError(null);
    await this.session.dispose();
    return this.describeConnection();
  }

  clearPassword() {
    this.password = null;
    if (this.session) this.session.password = null;
    return this.describeConnection();
  }

  recordConnectionError(error) {
    this.#setConnectionError(error);
    return this.describeConnection();
  }

  async recordConnectionFailure(error, attempted = null) {
    this.#setConnectionError(error);
    if (attempted && !this.#hasLiveSession()) {
      const next = sanitize({ ...this.savedConnection, ...attempted });
      this.savedConnection = next;
      this.password = null;
      if (this.session) {
        this.session.connection = next;
        this.session.password = null;
      }
      if (this.connectionStore) await this.connectionStore.write(next).catch(() => {});
    }
    return this.describeConnection();
  }

  /**
   * Stage a candidate SSH session without touching the active one. The caller
   * switches the runtime over only after commit(), so a failed attempt (bad
   * password or unreachable host) never tears down an existing SSH connection.
   */
  async prepareConnection(input = {}, { acceptHostKeyFingerprint = null } = {}) {
    const next = sanitize({ ...this.savedConnection, ...input });
    const password = String(input.password || '');
    const candidate = this.createSession({ connection: next, password, acceptHostKeyFingerprint });
    try {
      await candidate.prepareSession();
    } catch (error) {
      await candidate.dispose().catch(() => {});
      await this.recordConnectionFailure(error, next);
      throw error;
    }
    const provider = this;
    const previous = {
      session: this.session,
      savedConnection: this.savedConnection,
      password: this.password,
    };
    let state = 'ready';
    return {
      candidate,
      connection: next,
      async commit() {
        if (state !== 'ready') throw new AppError('ssh_connection_stale', 'SSH connection attempt is no longer active', { statusCode: 409 });
        if (provider.connectionStore) await provider.connectionStore.write(next);
        candidate.connection = next;
        candidate.password = password;
        candidate.logicalWorkspace = provider.workspaceDir;
        candidate.workspaceStrategy = provider.workspaceStrategy();
        provider.savedConnection = next;
        provider.password = password;
        provider.connectionError = null;
        provider.session = candidate;
        state = 'committed';
        return { previousSession: previous.session };
      },
      async rollback() {
        if (state !== 'committed') return;
        state = 'ready';
        provider.session = previous.session;
        provider.savedConnection = previous.savedConnection;
        provider.password = previous.password;
        provider.connectionError = null;
        if (provider.connectionStore) {
          await provider.connectionStore.write(previous.savedConnection).catch(() => {});
        }
        await candidate.dispose().catch(() => {});
      },
      async discard() {
        if (state !== 'ready') return;
        state = 'discarded';
        await candidate.dispose().catch(() => {});
      },
    };
  }

  planSession(env = {}) {
    const conn = this.savedConnection || sanitize();
    const workspaceDir = env.workspace || this.workspaceDir || CANONICAL_WORKSPACE;
    const workspaceStrategy = this.workspaceStrategy(env);
    return {
      workspaceDir,
      connection: { host: conn.host, port: conn.port, username: conn.username },
      workspaceStrategy,
      fingerprint: [
        'ssh',
        conn.host || '-',
        String(conn.port || 22),
        conn.username || '-',
        workspaceDir,
      ].join('|'),
    };
  }

  workspaceStrategy(env = {}) {
    const location = env.workspace || this.workspaceDir || CANONICAL_WORKSPACE;
    return describeCopyStrategy({ location, reason: 'ssh' });
  }

  capabilities() {
    return describeCapabilities({
      implemented: true,
      interactiveTerminal: true,
      capturedCommands: true,
      exec: true,
      workspaceRetarget: false,
      nativeWatch: false,
    });
  }

  async probe(options = {}) {
    const capabilities = this.capabilities();
    await this.loadSavedConnection();
    if (!this.savedConnection.host || !this.savedConnection.username) {
      return describeProbe({
        ok: false,
        implemented: true,
        ready: false,
        reason: 'ssh-unconfigured',
        details: this.describeConnection(),
        capabilities,
      });
    }
    try {
      const requirements = normalizeRequirementCommands(options.requirements);
      await this.session.prepareSession();
      const commands = await this.session.probeTools(Object.keys(requirements)).catch(() => null) || {};
      const checks = evaluateCommandChecks(commands, options.requirements);
      const packageEntries = normalizePackageRequirements(options.requirements);
      const packages = await probePackageVersions(packageEntries, {
        runScript: script => this.session.exec(['bash', '-lc', script], {
          cwd: this.session.remoteHome,
        }).catch(() => ({ exitCode: 127, stdout: '', stderr: '' })),
      });
      const packageChecks = evaluatePackageChecks(packages, options.requirements);
      const commandsOk = checks.every(check => check.satisfied);
      const packagesOk = packageChecks.every(check => check.satisfied);
      const ok = commandsOk && packagesOk;
      const bash = Boolean(commands?.bash);
      return describeProbe({
        ok,
        implemented: true,
        ready: ok,
        reason: ok
          ? 'ssh-ready'
          : (!bash ? 'bash-missing' : (!commandsOk ? 'ssh-tools-missing' : 'ssh-packages-missing')),
        details: {
          ...this.describeConnection(),
          workspace: this.session.workspaceLink,
          home: this.session.remoteHome,
          platform: 'linux',
          commands,
          required_commands: requirements,
          checks,
          packages,
          required_packages: packageEntries.map(entry => entry.key),
          package_checks: packageChecks,
        },
        capabilities,
      });
    } catch (error) {
      this.session.lastError = error.message;
      this.session.lastErrorCode = error.code || null;
      this.#setConnectionError(error);
      return describeProbe({
        ok: false,
        implemented: true,
        ready: false,
        reason: 'ssh-failed',
        details: error.message,
        capabilities,
      });
    }
  }

  async applySession(env = {}) {
    const plan = this.planSession(env);
    this.workspaceDir = plan.workspaceDir;
    this.session.logicalWorkspace = plan.workspaceDir;
    this.session.workspaceStrategy = plan.workspaceStrategy;
    this.session.connection = this.savedConnection;
    this.session.password = this.password;
    return plan;
  }

  async startSession() {
    try {
      await this.session.prepareSession();
    } catch (error) {
      this.#setConnectionError(error);
      throw error;
    }
    return this.session;
  }
}

export class SshRuntimeSession extends RuntimeSession {
  constructor({ provider, logicalWorkspace = CANONICAL_WORKSPACE }) {
    super();
    this.provider = provider;
    this.logicalWorkspace = logicalWorkspace;
    this.workspaceStrategy = null;
    this.connection = sanitize();
    this.password = null;
    this.acceptHostKeyFingerprint = null;
    this.python = 'python3';
    this.pythonEnv = null;
    this.tutorialDataId = null;
    this.dataDir = null;
    this.client = null;
    this.ready = false;
    this.lastError = null;
    this.lastErrorCode = null;
    this.remoteHome = null;
    this.workspaceLink = null;
    this.workspaceDir = null;
    this.previewDir = null;
    this.rcRemotePath = null;
    this.connectPromise = null;
    this.remoteTools = null;
    this.previewTunnels = new Set();
    this.lifecycleListeners = new Set();
    this.inlineScriptMaxBytes = SSH_INLINE_SCRIPT_MAX_BYTES;
  }

  onLifecycle(listener) {
    if (typeof listener !== 'function') return () => {};
    this.lifecycleListeners.add(listener);
    return () => { this.lifecycleListeners.delete(listener); };
  }

  #emitLifecycle(event) {
    for (const listener of [...this.lifecycleListeners]) {
      try {
        Promise.resolve(listener(event)).catch(() => {});
      } catch {
        // Lifecycle observers must never affect the SSH session.
      }
    }
  }

  async probeTools(names = ['bash']) {
    const wanted = Array.isArray(names) && names.length ? names : ['bash'];
    const cached = this.remoteTools && typeof this.remoteTools === 'object' ? this.remoteTools : {};
    const commands = { ...cached };
    for (const name of wanted) {
      if (Object.prototype.hasOwnProperty.call(commands, name)) continue;
      const rule = resolveToolProbe(name);
      const script = buildShellToolProbeScript(rule);
      const result = await this.exec(['bash', '-lc', script], { cwd: this.remoteHome })
        .catch(() => ({ exitCode: 127, stdout: '', stderr: '' }));
      const value = toolVersionFromResult(result, rule);
      commands[name] = value === null ? null : value;
    }
    this.remoteTools = commands;
    return Object.fromEntries(wanted.map(name => [name, commands[name] ?? null]));
  }

  #requireClient(operation) {
    if (!this.client || !this.ready) {
      throw new AppError(
        'runtime_session_not_ready',
        `RuntimeSession.prepareSession() must run before ${operation}()`,
        { statusCode: 503 }
      );
    }
    return this.client;
  }

  async prepareSession() {
    if (this.client && this.ready) return this.client;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this.#connectUncached()
      .finally(() => { this.connectPromise = null; });
    return this.connectPromise;
  }

  async setPythonEnvironment(env = null) {
    const next = normalizePythonEnvironment(env);
    if (samePythonEnvironment(this.pythonEnv, next)) return next;
    this.pythonEnv = next;
    if (this.ready && this.client) await this.#installRemoteRc();
    return next;
  }

  clearToolProbeCache() {
    this.remoteTools = null;
  }

  async setTutorialDataId(tutorialId = null) {
    const id = normalizeTutorialDataId(tutorialId);
    const previousId = this.tutorialDataId;
    const previousDir = this.dataDir;
    const nextDir = this.#resolveDataDir(id);
    this.tutorialDataId = id;
    this.dataDir = nextDir;
    if (previousId === id && previousDir === nextDir) return nextDir;
    if (previousDir !== nextDir && this.ready && this.client) await this.#installRemoteRc();
    return nextDir;
  }

  #resolveDataDir(id) {
    if (!id || !this.remoteHome) return null;
    return `${this.remoteHome}/.multilab/data/${id}`;
  }

  #dataEnvPrefix() {
    return tutorialDataEnvPrefix(this.dataDir);
  }

  async prepareWorkspaceDir() {
    const client = this.#requireClient('prepareWorkspaceDir');
    const ws = shQuote(this.workspaceLink);
    const parent = shQuote(path.posix.dirname(this.workspaceLink));
    const script = `mkdir -p ${ws} && chmod 755 ${parent} ${ws}`;
    const result = await sshExec(
      client,
      `cd ${shQuote(this.remoteHome)} && bash -lc ${shQuote(script)}`,
    );
    if (result.exitCode !== 0) {
      throw new AppError(
        'ssh_workspace_create_failed',
        result.stderr || 'failed to create remote workspace',
        { statusCode: 500 }
      );
    }
  }

  async exec(cmdArray, opts = {}) {
    return this.#exec(cmdArray, opts);
  }

  async #exec(cmdArray, opts = {}, setupPrefix = '') {
    const client = this.#requireClient('exec');
    const mapped = (cmdArray || []).map(arg => mapCanonical(arg, this.workspaceLink));
    const cwd = mapCanonical(opts.cwd || this.workspaceLink || this.remoteHome, this.workspaceLink);
    const pythonEnvPrefix = opts.skipPythonEnv ? '' : pythonEnvShellPrefix(this.pythonEnv);
    const envPrefix = `${this.#dataEnvPrefix()}${pythonEnvPrefix}${shellEnvPrefix(opts.env)}`;
    const command = `cd ${shQuote(cwd)} && ${setupPrefix}${envPrefix}${shellJoin(mapped)}`;
    return sshExec(client, command, { maxOutputBytes: opts.maxOutputBytes || null });
  }

  async writeFiles(files, opts = {}) {
    const client = this.#requireClient('writeFiles');
    const root = this.workspaceLink;
    const entries = (files || []).map((file) => {
      const name = validateWorkspaceRelPath(file.name || 'untitled');
      return file.type === 'dir'
        ? { name, type: 'dir' }
        : { name, type: 'file', content: toFileBytes(file.content, file.encoding) };
    });
    try {
      await writeSshWorkspaceTar(client, root, entries, { clear: opts.clear !== false });
      return;
    } catch {
      // Fall back to the per-file SFTP write, which repeats the whole write.
    }
    if (opts.clear !== false) {
      await this.exec(['bash', '-lc', `find -H ${shQuote(root)} -mindepth 1 -maxdepth 1 -exec rm -rf {} +`]);
    }
    const sftp = await sshSftp(client);
    try {
      for (const entry of entries) {
        const dest = posixJoin(root, entry.name);
        if (entry.type === 'dir') {
          await sftpMkdir(sftp, dest);
          continue;
        }
        await sftpMkdir(sftp, path.posix.dirname(dest));
        await sftpWrite(sftp, dest, entry.content);
      }
    } finally {
      sftp.end();
    }
  }

  async readFiles() {
    const client = this.#requireClient('readFiles');
    try {
      return await readSshWorkspaceTar(client, this.workspaceLink);
    } catch (error) {
      // Never reuse a partial archive: fall back to the per-file SFTP
      // snapshot unless the workspace itself exceeds the transfer limit.
      if (error?.code === 'ssh_workspace_too_large') throw error;
    }
    const sftp = await sshSftp(client);
    try {
      return await sftpWalk(sftp, this.workspaceLink, '');
    } finally {
      sftp.end();
    }
  }

  async uploadScript(script, remotePath) {
    const client = this.#requireClient('uploadScript');
    const dest = mapCanonical(remotePath, this.workspaceLink);
    const rewritten = rewriteCanonicalWorkspace(script, this.workspaceLink);
    const sftp = await sshSftp(client);
    try {
      await sftpMkdir(sftp, path.posix.dirname(dest));
      await sftpWrite(sftp, dest, rewritten, 0o755);
    } finally {
      sftp.end();
    }
    return { path: dest };
  }

  #inlinePrefix(scriptContent, dest) {
    if (scriptContent === null || scriptContent === undefined) return '';
    return inlineScriptPrefix(rewriteCanonicalWorkspace(scriptContent, this.workspaceLink), dest);
  }

  async runCaptured(remoteScript, {
    timeoutMs,
    env = null,
    cwd = null,
    maxOutputBytes = null,
    scriptContent = null,
  } = {}) {
    const dest = mapCanonical(remoteScript, this.workspaceLink);
    const inlinePrefix = this.#inlinePrefix(scriptContent, dest);
    const ms = Number(timeoutMs);
    const cmd = Number.isFinite(ms) && ms > 0
      ? ['timeout', '--signal=TERM', '--kill-after=2', String(Math.max(1, Math.ceil(ms / 1000))), 'bash', dest]
      : ['bash', dest];
    const opts = {
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {}),
      ...(maxOutputBytes ? { maxOutputBytes } : {}),
    };
    return inlinePrefix ? this.#exec(cmd, opts, inlinePrefix) : this.exec(cmd, opts);
  }

  async openProcess(cmdArray, { cwd = this.workspaceLink, env = null, onStdout, onStderr, onExit } = {}) {
    const client = this.#requireClient('openProcess');
    const mapped = (Array.isArray(cmdArray) ? cmdArray : [String(cmdArray || '')])
      .map(arg => mapCanonical(String(arg), this.workspaceLink));
    const [command, ...args] = mapped;
    if (!command) {
      throw new AppError('runtime_process_failed', 'empty process command', { statusCode: 500 });
    }
    const mappedCwd = mapCanonical(cwd || this.workspaceLink, this.workspaceLink);
    const envPrefix = `${this.#dataEnvPrefix()}${pythonEnvShellPrefix(this.pythonEnv)}${shellEnvPrefix(env)}`;
    const remoteCommand = `cd ${shQuote(mappedCwd)} && ${envPrefix}${shellJoin([command, ...args])}`;
    return new Promise((resolve, reject) => {
      client.exec(remoteCommand, (error, stream) => {
        if (error) {
          reject(new AppError('runtime_process_failed', error.message || 'remote process failed', {
            statusCode: 502,
          }));
          return;
        }
        let exited = false;
        const finish = (code, signal) => {
          if (exited) return;
          exited = true;
          onExit?.(typeof code === 'number' ? code : null, signal || null);
        };
        stream.on('data', chunk => onStdout?.(chunk.toString('utf8')));
        stream.stderr?.on('data', chunk => onStderr?.(chunk.toString('utf8')));
        stream.on('close', (code, signal) => finish(code, signal));
        stream.on('error', err => {
          onStderr?.(`${err?.message || err}\n`);
          finish(null, null);
        });
        resolve({
          write(data) {
            if (exited) return false;
            try {
              stream.write(String(data));
              return true;
            } catch {
              return false;
            }
          },
          close() {
            if (exited) return;
            try { stream.end(); } catch { /* already gone */ }
            try {
              if (typeof stream.signal === 'function') stream.signal('TERM');
            } catch { /* signal unsupported */ }
          },
        });
      });
    });
  }

  async preparePreviewOutput() {
    this.#requireClient('preparePreviewOutput');
    if (!this.previewDir) {
      throw new AppError('preview_output_prepare_failed', 'Preview output directory is unavailable', {
        statusCode: 500,
      });
    }
    const root = this.previewDir;
    const parent = path.posix.dirname(root);
    const rootQ = shQuote(root);
    const parentQ = shQuote(parent);
    const script = [
      `if [ -L ${rootQ} ] || { [ -e ${rootQ} ] && [ ! -d ${rootQ} ]; }; then rm -rf -- ${rootQ}; fi`,
      `mkdir -p ${rootQ}`,
      `chmod 755 ${parentQ} ${rootQ}`,
      `find ${rootQ} -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +`,
    ].join(' && ');
    const result = await this.exec(['bash', '-lc', script], { cwd: this.remoteHome });
    if (result.exitCode !== 0) {
      throw new AppError(
        'preview_output_prepare_failed',
        result.stderr || 'failed to prepare preview output directory',
        { statusCode: 500 }
      );
    }
    return root;
  }

  async statPreviewOutput(relPath, { maxBytes } = {}) {
    this.#requireClient('statPreviewOutput');
    let info;
    try {
      info = await this.#locatePreviewOutput(relPath);
    } catch (error) {
      if (error?.code === 'preview_asset_missing') return null;
      throw error;
    }
    assertPreviewOutputSize(info.size, maxBytes);
    return { size: info.size };
  }

  async readPreviewOutput(relPath, { maxBytes } = {}) {
    const client = this.#requireClient('readPreviewOutput');
    const rel = normalizePreviewOutputRelPath(relPath);
    const located = await this.#locatePreviewOutput(rel);
    assertPreviewOutputSize(located.size, maxBytes);
    const sftp = await sshSftp(client);
    try {
      const data = await sftpReadLimited(sftp, located.filePath, maxBytes);
      return { data, size: data.length };
    } finally {
      sftp.end();
    }
  }

  async openPreviewTunnel({ host, port } = {}) {
    const client = this.#requireClient('openPreviewTunnel');
    const tunnel = await createSshTcpForward({ client, host, port });
    const entry = {
      ...tunnel,
      close: async () => {
        this.previewTunnels.delete(entry);
        await tunnel.close();
      },
    };
    this.previewTunnels.add(entry);
    return entry;
  }

  async #closePreviewTunnels() {
    const tunnels = [...this.previewTunnels];
    this.previewTunnels.clear();
    await Promise.allSettled(tunnels.map(tunnel => tunnel.close()));
  }

  async #locatePreviewOutput(relPath) {
    const rel = normalizePreviewOutputRelPath(relPath);
    if (!this.previewDir) {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }
    const client = this.#requireClient('locatePreviewOutput');
    const root = this.previewDir;
    const sftp = await sshSftp(client);
    try {
      let rootStat;
      try {
        rootStat = await sftpLstat(sftp, root);
      } catch {
        throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
      }
      const rootInfo = previewOutputStatHelpers(rootStat);
      if (rootInfo.isSymbolicLink) {
        throw new AppError('preview_asset_escapes', 'Preview asset path escapes preview directory', { statusCode: 403 });
      }
      if (!rootInfo.isDirectory) {
        throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
      }
      const parts = rel.split('/');
      let current = root;
      let size = 0;
      for (let index = 0; index < parts.length; index += 1) {
        current = posixJoin(current, parts[index]);
        let stat;
        try {
          stat = await sftpLstat(sftp, current);
        } catch {
          throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
        }
        const info = previewOutputStatHelpers(stat);
        if (info.isSymbolicLink) {
          throw new AppError('preview_asset_escapes', 'Preview asset path escapes preview directory', { statusCode: 403 });
        }
        const last = index === parts.length - 1;
        if (!last && !info.isDirectory) {
          throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
        }
        if (last && !info.isFile) {
          throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
        }
        if (last) size = info.size;
      }
      if (typeof sftp.realpath === 'function') {
        let realRoot;
        let realFile;
        try {
          [realRoot, realFile] = await Promise.all([
            sftpRealpath(sftp, root),
            sftpRealpath(sftp, current),
          ]);
        } catch {
          throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
        }
        if (realRoot && realFile && realFile !== realRoot && !realFile.startsWith(`${realRoot.replace(/\/$/, '')}/`)) {
          throw new AppError('preview_asset_escapes', 'Preview asset path escapes preview directory', { statusCode: 403 });
        }
      }
      return { filePath: current, size };
    } finally {
      sftp.end();
    }
  }

  async attachTerminal({ onOutput, onExit, onShellEvent } = {}) {
    const client = this.#requireClient('attachTerminal');
    let fifo = null;
    let sideband = null;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (sideband) {
        const target = sideband;
        sideband = null;
        // EOF on channel stdin tells the remote reader to stop its FIFO
        // reader and exit so sshd can release the session channel and its
        // MaxSessions slot.
        try { target.end?.(); } catch { /* already closed */ }
        try { target.close?.(); } catch { /* already closed */ }
      }
      if (fifo) {
        const target = fifo;
        fifo = null;
        sshExec(client, `rm -f ${shQuote(target)}`).catch(() => {});
      }
    };
    let envPrefix = `${this.#dataEnvPrefix()}${pythonEnvShellPrefix(this.pythonEnv)}`;
    if (typeof onShellEvent === 'function') {
      const parser = createShellEventParser((event) => {
        try { onShellEvent(event); } catch { /* listener errors are isolated */ }
      });
      const fifoPath = `${this.remoteHome}/.multilab/events-${randomUUID()}.fifo`;
      fifo = fifoPath;
      await sshExec(client, `rm -f ${shQuote(fifoPath)} && mkfifo ${shQuote(fifoPath)}`);
      sideband = await new Promise((resolve, reject) => {
        client.exec(shellSidebandReaderCommand(fifoPath), (error, stream) => {
          if (error) reject(error);
          else resolve(stream);
        });
      });
      sideband.on('data', (chunk) => {
        parser.push(chunk);
      });
      sideband.on('error', () => {});
      sideband.on('close', () => { sideband = null; parser.reset(); });
      envPrefix = `${envPrefix}${SHELL_EVENT_FILE_ENV}=${shQuote(fifoPath)} `;
    }
    try {
      const handle = await this.#attachPty({
        client,
        command: `bash --rcfile ${shQuote(this.rcRemotePath)} -i`,
        envPrefix,
        onOutput,
        onExit: (code) => {
          cleanup();
          onExit?.(code);
        },
      });
      const close = handle.close.bind(handle);
      handle.close = () => {
        cleanup();
        close();
      };
      return handle;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  async attachCommand(remoteScript, { onOutput, onDone, scriptContent = null } = {}) {
    const client = this.#requireClient('attachCommand');
    const dest = mapCanonical(remoteScript, this.workspaceLink);
    return this.#attachPty({
      client,
      command: `bash ${shQuote(dest)}`,
      envPrefix: `${this.#inlinePrefix(scriptContent, dest)}${this.#dataEnvPrefix()}${pythonEnvShellPrefix(this.pythonEnv)}`,
      onOutput,
      onExit(code) {
        onDone?.(code);
      },
    });
  }

  async interrupt(terminal) {
    terminal?.interrupt();
  }

  async resize(terminal, cols, rows) {
    await terminal?.resize(cols, rows);
  }

  async dispose() {
    this.lifecycleEpoch = (Number(this.lifecycleEpoch) || 0) + 1;
    this.ready = false;
    await this.#closePreviewTunnels();
    const client = this.client;
    this.client = null;
    this.lastError = null;
    this.lastErrorCode = null;
    this.remoteHome = null;
    this.workspaceLink = null;
    this.workspaceDir = null;
    this.previewDir = null;
    this.dataDir = null;
    this.remoteTools = null;
    if (client) {
      try { client.end(); } catch { /* already closed */ }
    }
  }

  async #connectUncached() {
    await this.dispose();
    const acceptFingerprint = normalizeHostFingerprint(this.acceptHostKeyFingerprint);
    this.acceptHostKeyFingerprint = null;
    const knownFingerprint = await this.provider?.knownHostFingerprint?.(this.connection) ?? null;
    let presentedFingerprint = null;
    const auth = await buildAuth(this.connection, this.password, {
      knownHostFingerprint: knownFingerprint,
      acceptHostKeyFingerprint: acceptFingerprint,
      onHostKey: (hash) => { presentedFingerprint = hash; },
    });
    try {
      const client = await sshConnect(auth);
      this.client = client;
      if (presentedFingerprint && presentedFingerprint !== knownFingerprint) {
        await this.provider?.rememberHostFingerprint?.(this.connection, presentedFingerprint);
      }
      client.on('close', () => {
        if (this.client === client) {
          this.client = null;
          this.ready = false;
          this.#closePreviewTunnels().catch(() => {});
          this.#emitLifecycle({ type: 'disconnect' });
        }
      });
      const homeResult = await sshExec(client, 'printf %s "$HOME"');
      if (homeResult.exitCode !== 0 || !homeResult.stdout) {
        throw new AppError(
          'remote_home_failed',
          homeResult.stderr || 'could not read remote HOME',
          { statusCode: 500 }
        );
      }
      this.remoteHome = homeResult.stdout.trim();
      this.workspaceLink = `${this.remoteHome}/.multilab/workspace`;
      this.workspaceDir = this.workspaceLink;
      this.previewDir = `${this.remoteHome}/.multilab/preview`;
      this.rcRemotePath = `${this.remoteHome}/.multilab/bashrc`;
      this.dataDir = this.#resolveDataDir(this.tutorialDataId);
      await this.#installRemoteRc();
      this.ready = true;
      this.lastError = null;
      this.lastErrorCode = null;
      this.#emitLifecycle({ type: 'ready' });
      this.remoteTools = await this.probeTools().catch(() => null);
      return client;
    } catch (error) {
      this.lastError = error.message;
      this.lastErrorCode = error.code || null;
      this.ready = false;
      if (this.client) {
        try { this.client.end(); } catch { /* ignore */ }
        this.client = null;
      }
      if (error?.code === 'ssh_host_key_mismatch' && presentedFingerprint) {
        error.details = {
          ...(error.details || {}),
          expectedFingerprint: knownFingerprint || null,
          presentedFingerprint,
        };
      }
      throw error;
    }
  }

  async #installRemoteRc() {
    const contents = localRcFileContents({
      workspace: this.workspaceLink,
      home: this.remoteHome,
      pidDir: `${this.remoteHome}/.multilab/shells`,
      genFile: `${this.remoteHome}/.multilab/ws-gen`,
      pythonEnv: this.pythonEnv,
      dataDir: this.dataDir,
    });
    const sftp = await sshSftp(this.client);
    try {
      await sftpMkdir(sftp, `${this.remoteHome}/.multilab`);
      await sftpWrite(sftp, this.rcRemotePath, contents, 0o644);
    } finally {
      sftp.end();
    }
  }

  async #attachPty({ client, command, envPrefix = '', onOutput, onExit }) {
    const stream = await sshPty(client, `cd ${shQuote(this.workspaceLink)} && ${envPrefix}${command}`);
    stream.on('data', chunk => onOutput?.(chunk.toString('utf8')));
    stream.stderr?.on('data', chunk => onOutput?.(chunk.toString('utf8')));
    stream.on('close', (code) => onExit?.(typeof code === 'number' ? code : 0));
    return {
      write(data) {
        stream.write(data);
      },
      interrupt() {
        stream.write('\x03');
      },
      async resize(cols, rows) {
        if (cols && rows && typeof stream.setWindow === 'function') {
          stream.setWindow(rows, cols, 0, 0);
        }
      },
      close() {
        // Hang up the remote session process (interactive bash ignores TERM)
        // and send EOF + CHANNEL_CLOSE: without these the remote shell stays
        // alive and consumes one of sshd's MaxSessions slots until the whole
        // SSH connection is torn down.
        try { stream.signal?.('HUP'); } catch { /* gone */ }
        try { stream.end(); } catch { /* gone */ }
        try { stream.close?.(); } catch { /* gone */ }
      },
    };
  }
}

/**
 * Command that keeps one reader attached to the shell-event FIFO for the
 * terminal's whole lifetime. Restarting a reader per write (`while cat ...`)
 * briefly leaves the FIFO without a reader: the interactive shell can then
 * lose buffered events, block on open, or die on SIGPIPE (bash does not ignore
 * SIGPIPE when it is started from sshd). Opening the FIFO read-write keeps a
 * reader reference permanently so writers never block or signal and every
 * event line is delivered. The foreground `cat` drains channel stdin so the
 * reader exits (and kills the FIFO reader) when the channel is closed or the
 * SSH connection drops instead of lingering on the lab machine.
 */
export function shellSidebandReaderCommand(fifoPath) {
  return `cat <> ${shQuote(fifoPath)} & p=$!; cat >/dev/null; kill "$p" 2>/dev/null`;
}

function shellEnvPrefix(env) {
  if (!env || typeof env !== 'object') return '';
  const entries = Object.entries(env).filter(([key, value]) => (
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && value !== undefined && value !== null
  ));
  if (!entries.length) return '';
  return `${entries.map(([key, value]) => `${key}=${shQuote(value)}`).join(' ')} `;
}

function tutorialDataEnvPrefix(dataDir) {
  if (!dataDir) return '';
  return `${TUTORIAL_DATA_ENV}=${shQuote(dataDir)} `;
}

function sftpLstat(sftp, target) {
  return new Promise((resolve, reject) => {
    sftp.lstat(target, (error, stat) => {
      if (error) reject(error);
      else resolve(stat);
    });
  });
}

function sftpRealpath(sftp, target) {
  return new Promise((resolve, reject) => {
    sftp.realpath(target, (error, absPath) => {
      if (error) reject(error);
      else resolve(absPath || null);
    });
  });
}

function sftpReadLimited(sftp, filePath, maxBytes) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stream = null;
    const chunks = [];
    let total = 0;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      try { stream?.destroy?.(); } catch { /* already closed */ }
      reject(error);
    };
    try {
      stream = sftp.createReadStream(filePath);
    } catch (error) {
      reject(error);
      return;
    }
    stream.on('data', chunk => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 && total > Number(maxBytes)) {
        fail(new AppError('preview_asset_too_large', 'Preview asset too large', { statusCode: 413 }));
        return;
      }
      chunks.push(buffer);
    });
    stream.on('error', () => {
      fail(new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 }));
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
}
