import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync, watch as fsWatch } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { RuntimeProvider, RuntimeSession } from './RuntimeProvider.js';
import { describeCapabilities, describeProbe } from './RuntimeContract.js';
import {
  evaluateCommandChecks,
  evaluatePackageChecks,
  normalizePackageRequirements,
  normalizeRequirementCommands,
} from './RuntimeRequirements.js';
import { probePackageVersions } from './PackageProbe.js';
import { probeToolVersion } from './ToolProbe.js';
import {
  normalizePythonEnvironment,
  pythonEnvProcessEnv,
  samePythonEnvironment,
} from './PythonEnvironment.js';
import { createShellEventParser } from './ShellEvents.js';
import { describeHostLocalStrategy } from '../workspace/WorkspaceStrategy.js';
import { validateWorkspaceRelPath, isInsideDir } from '../services/PathPolicy.js';
import { AppError } from '../http/AppError.js';
import { toFileBytes } from '../util/fileContent.js';
import {
  assertPreviewOutputSize,
  normalizePreviewOutputRelPath,
  previewOutputStatHelpers,
} from './PreviewOutput.js';
import {
  CANONICAL_WORKSPACE,
  LOCAL_WORKSPACE_LINK,
  localRcFileContents,
  localShellEnv,
  localShellPidDir,
  localWorkspaceGenFile,
  normalizeTutorialDataId,
  rewriteCanonicalWorkspace,
  SHELL_EVENT_FILE_ENV,
  signalLocalShellsScript,
  tutorialDataDirFor,
} from './localShellEnv.js';

let ptyModulePromise = null;
const TOOL_VERSION_CACHE_MS = 60_000;

function loadPty() {
  if (!ptyModulePromise) {
    ptyModulePromise = import('node-pty').then(mod => mod.default || mod).catch(() => null);
  }
  return ptyModulePromise;
}

export class LocalRuntimeProvider extends RuntimeProvider {
  constructor({
    workspaceDir = CANONICAL_WORKSPACE,
    hostSavesDir = null,
    workspaceLink = LOCAL_WORKSPACE_LINK,
    toolVersionCacheTtlMs = TOOL_VERSION_CACHE_MS,
    notebookPython = null,
    home = os.homedir(),
  } = {}) {
    super({ id: 'local', kind: 'local' });
    this.workspaceDir = workspaceDir;
    this.hostSavesDir = hostSavesDir;
    this.workspaceLink = workspaceLink;
    this.idleWorkspace = path.join(path.dirname(workspaceLink), 'workspace-idle');
    this.toolVersionCacheTtlMs = Math.max(0, Number(toolVersionCacheTtlMs) || 0);
    this.toolVersionCache = new Map();
    this.session = new LocalRuntimeSession({
      provider: this,
      workspaceLink,
      idleWorkspace: this.idleWorkspace,
      hostSavesDir,
      logicalWorkspace: workspaceDir,
      home,
      python: notebookPython,
    });
  }

  clearToolVersionCache() {
    this.toolVersionCache.clear();
  }

  setToolVersionCacheTtlMs(value, { clear = true } = {}) {
    this.toolVersionCacheTtlMs = Math.max(0, Number(value) || 0);
    if (clear) this.clearToolVersionCache();
    return this.toolVersionCacheTtlMs;
  }

  planSession(env = {}) {
    const workspaceDir = env.workspace || this.workspaceDir || CANONICAL_WORKSPACE;
    const workspaceStrategy = this.workspaceStrategy(env);
    return {
      workspaceDir,
      workspaceLink: this.workspaceLink,
      workspaceStrategy,
      fingerprint: [
        'local',
        workspaceDir,
        this.workspaceLink,
        workspaceStrategy.hostPath || '-',
      ].join('|'),
    };
  }

  workspaceStrategy(env = {}) {
    const location = env.workspace || this.workspaceDir || CANONICAL_WORKSPACE;
    return describeHostLocalStrategy({
      location,
      hostPath: this.idleWorkspace,
      reason: 'this-computer',
    });
  }

  capabilities() {
    return describeCapabilities({
      implemented: true,
      interactiveTerminal: true,
      capturedCommands: true,
      exec: true,
      workspaceRetarget: true,
      nativeWatch: true,
    });
  }

  isInitialized() {
    const link = this.session?.workspaceLink || this.workspaceLink;
    if (!link) return false;
    return existsSync(path.dirname(link));
  }

  async probe(options = {}) {
    const capabilities = this.capabilities();
    try {
      await fs.access(this.workspaceLink).catch(() => {});

      const requirements = normalizeRequirementCommands(options.requirements);
      const pythonEnv = this.session?.pythonEnv || null;
      const commands = await this.#toolVersions(Object.keys(requirements), pythonEnv);
      const checks = evaluateCommandChecks(commands, options.requirements);
      const packageEntries = normalizePackageRequirements(options.requirements);
      const packages = await this.#packageVersions(packageEntries, pythonEnv);
      const packageChecks = evaluatePackageChecks(packages, options.requirements);
      const commandsOk = checks.every(check => check.satisfied);
      const packagesOk = packageChecks.every(check => check.satisfied);
      const ok = commandsOk && packagesOk;
      const bash = commands.bash ?? null;
      return describeProbe({
        ok,
        implemented: true,
        ready: ok,
        reason: ok
          ? 'local-shell'
          : (!bash ? 'bash-missing' : (!commandsOk ? 'local-tools-missing' : 'local-packages-missing')),
        details: {
          home: os.homedir(),
          workspace: this.workspaceLink,
          platform: process.platform,
          bash,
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
      return describeProbe({
        ok: false,
        implemented: true,
        ready: false,
        reason: 'local-unavailable',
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
    return plan;
  }

  async #toolVersions(names, pythonEnv = null) {
    const now = Date.now();
    const ttl = Math.max(0, Number(this.toolVersionCacheTtlMs) || 0);
    const envKey = pythonEnv?.key || '';
    const entries = await Promise.all(names.map(async (name) => {
      const cacheKey = `${name}|${envKey}`;
      if (ttl > 0) {
        const cached = this.toolVersionCache.get(cacheKey);
        if (cached && now - cached.at < ttl) return [name, cached.value];
      }
      const value = await commandVersion(name, pythonEnv).catch(() => null);
      if (ttl > 0) this.toolVersionCache.set(cacheKey, { value, at: Date.now() });
      return [name, value];
    }));
    return Object.fromEntries(entries);
  }

  async #packageVersions(entries, pythonEnv = null) {
    if (!entries.length) return {};
    const env = pythonEnvProcessEnv(pythonEnv, process.env);
    return probePackageVersions(entries, {
      runScript: script => spawnCaptured(['bash', '-c', script], {
        cwd: os.homedir(),
        env,
        timeoutMs: 5000,
      }),
    });
  }

  async startSession() {
    await this.session.prepareSession();
    return this.session;
  }
}

export class LocalRuntimeSession extends RuntimeSession {
  constructor({
    provider,
    workspaceLink = LOCAL_WORKSPACE_LINK,
    idleWorkspace = null,
    hostSavesDir = null,
    logicalWorkspace = CANONICAL_WORKSPACE,
    home = os.homedir(),
    previewDir = null,
    python = null,
  }) {
    super();
    this.provider = provider;
    this.workspaceLink = workspaceLink;
    this.idleWorkspace = idleWorkspace || path.join(path.dirname(workspaceLink), 'workspace-idle');
    this.workspaceDir = workspaceLink;
    this.hostSavesDir = hostSavesDir;
    this.logicalWorkspace = logicalWorkspace;
    this.home = home;
    this.previewDir = previewDir || path.join(path.dirname(workspaceLink), 'preview');
    this.python = python || process.env.MULTILAB_NOTEBOOK_PYTHON || 'python3';
    this.pythonEnv = null;
    this.tutorialDataId = null;
    this.dataDir = null;
    this.workspaceStrategy = null;
    this.rcFile = path.join(home, '.multilab', 'bashrc');
    this.ready = false;
    this.shellPids = new Set();
  }

  get shellPidDir() {
    return localShellPidDir(this.home);
  }

  get workspaceGenFile() {
    return localWorkspaceGenFile(this.home);
  }

  assertPrepared(operation) {
    if (!this.ready) {
      throw new AppError(
        'runtime_session_not_ready',
        `RuntimeSession.prepareSession() must run before ${operation}()`,
        { statusCode: 503 }
      );
    }
  }

  async prepareSession() {
    await fs.mkdir(path.dirname(this.workspaceLink), { recursive: true });
    await fs.mkdir(this.shellPidDir, { recursive: true });
    await fs.mkdir(path.dirname(this.workspaceGenFile), { recursive: true });
    await this.#writeRcFile();
    if (!(await pathPointsToDirectory(this.workspaceLink))) {
      const idle = this.idleWorkspace;
      await fs.mkdir(idle, { recursive: true });
      try {
        const stat = await fs.lstat(this.workspaceLink);
        if (stat.isSymbolicLink() || stat.isFile()) await fs.unlink(this.workspaceLink);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await fs.symlink(idle, this.workspaceLink).catch(async (error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    this.ready = true;
    return true;
  }

  async pointWorkspace(hostPath) {
    this.assertPrepared('pointWorkspace');
    const target = path.resolve(hostPath);
    await fs.mkdir(target, { recursive: true });
    await this.exec(['ln', '-sfn', target, this.workspaceLink], {
      cwd: path.dirname(this.workspaceLink),
    });
    await fs.writeFile(this.workspaceGenFile, `${Date.now()}\n`, 'utf8');
    await this.exec(['bash', '-lc', signalLocalShellsScript(this.shellPidDir)]);
  }

  async setPythonEnvironment(env = null) {
    const next = normalizePythonEnvironment(env);
    if (samePythonEnvironment(this.pythonEnv, next)) return next;
    this.pythonEnv = next;
    if (this.ready) await this.#writeRcFile();
    return next;
  }

  async setTutorialDataId(tutorialId = null) {
    const id = normalizeTutorialDataId(tutorialId);
    const nextDir = id ? tutorialDataDirFor(this.home, id) : null;
    if (this.tutorialDataId === id && this.dataDir === nextDir) return this.dataDir;
    this.tutorialDataId = id;
    this.dataDir = nextDir;
    if (this.ready) await this.#writeRcFile();
    return this.dataDir;
  }

  async exec(cmdArray, opts = {}) {
    this.assertPrepared('exec');
    const cwd = opts.cwd || this.workspaceLink;
    const pythonEnv = opts.skipPythonEnv ? null : this.pythonEnv;
    const baseEnv = pythonEnvProcessEnv(
      pythonEnv,
      localShellEnv({
        workspace: this.workspaceLink,
        home: this.home,
        dataDir: this.dataDir,
      })
    );
    return spawnCaptured(cmdArray, {
      cwd,
      env: { ...baseEnv, ...(opts.env || {}) },
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: opts.maxOutputBytes || null,
    });
  }

  async writeFiles(files, opts = {}) {
    this.assertPrepared('writeFiles');
    const root = await fs.realpath(this.workspaceLink).catch(() => this.workspaceLink);
    if (opts.clear !== false) {
      const entries = await fs.readdir(root).catch(() => []);
      await Promise.all(entries.map(name => fs.rm(path.join(root, name), { recursive: true, force: true })));
    }
    for (const file of files || []) {
      const rel = validateWorkspaceRelPath(file.name || 'untitled');
      const dest = path.join(root, ...rel.split('/'));
      if (file.type === 'dir') {
        await fs.mkdir(dest, { recursive: true });
        continue;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, toFileBytes(file.content, file.encoding));
    }
  }

  async readFiles() {
    this.assertPrepared('readFiles');
    const root = await fs.realpath(this.workspaceLink).catch(() => this.workspaceLink);
    return walkFiles(root, '');
  }

  async uploadScript(script, remotePath) {
    this.assertPrepared('uploadScript');
    const rewritten = rewriteCanonicalWorkspace(script, this.workspaceLink);
    await fs.writeFile(remotePath, rewritten, { encoding: 'utf8', mode: 0o755 });
    return { path: remotePath };
  }

  async runCaptured(remoteScript, {
    timeoutMs,
    env = null,
    cwd = null,
    maxOutputBytes = null,
  } = {}) {
    const ms = Number(timeoutMs);
    const cmd = Number.isFinite(ms) && ms > 0
      ? ['timeout', '--signal=TERM', '--kill-after=2', String(Math.max(1, Math.ceil(ms / 1000))), 'bash', remoteScript]
      : ['bash', remoteScript];
    return this.exec(cmd, {
      cwd: cwd || this.workspaceLink,
      ...(env ? { env } : {}),
      ...(maxOutputBytes ? { maxOutputBytes } : {}),
    });
  }

  /**
   * Optional raw-stdio process API used by the notebook kernel bridge.
   * Local sessions spawn directly; SSH sessions open a non-PTY exec channel.
   */
  async openProcess(cmdArray, { cwd = this.workspaceLink, env = null, onStdout, onStderr, onExit } = {}) {
    this.assertPrepared('openProcess');
    const [command, ...args] = Array.isArray(cmdArray) ? cmdArray : [String(cmdArray || '')];
    if (!command) {
      throw new AppError('runtime_process_failed', 'empty process command', { statusCode: 500 });
    }
    const child = spawn(command, args, {
      cwd: cwd || this.workspaceLink,
      env: {
        ...pythonEnvProcessEnv(
          this.pythonEnv,
          localShellEnv({
            workspace: this.workspaceLink,
            home: this.home,
            dataDir: this.dataDir,
          })
        ),
        ...(env && typeof env === 'object' ? env : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let exited = false;
    const finish = (code, signal, error = null) => {
      if (exited) return;
      exited = true;
      onExit?.(typeof code === 'number' ? code : null, signal || null, error);
    };
    child.stdout?.on('data', chunk => onStdout?.(chunk.toString('utf8')));
    child.stderr?.on('data', chunk => onStderr?.(chunk.toString('utf8')));
    child.stdin?.on('error', () => {});
    child.on('error', error => {
      onStderr?.(`${error?.message || error}\n`);
      finish(null, null, error);
    });
    child.on('close', (code, signal) => finish(code, signal));
    return {
      write(data) {
        if (exited || !child.stdin || child.stdin.destroyed) return false;
        try {
          child.stdin.write(String(data));
          return true;
        } catch {
          return false;
        }
      },
      close() {
        if (exited) return;
        try { child.stdin?.end(); } catch { /* already gone */ }
        signalProcessGroup(child, 'SIGTERM');
        const force = setTimeout(() => {
          if (!exited) signalProcessGroup(child, 'SIGKILL');
        }, 300);
        force.unref?.();
      },
    };
  }

  async preparePreviewOutput() {
    this.assertPrepared('preparePreviewOutput');
    const root = this.previewDir;
    const existing = await fs.lstat(root).catch(() => null);
    if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
      await fs.rm(root, { recursive: true, force: true });
    }
    await fs.mkdir(root, { recursive: true, mode: 0o755 });
    await fs.chmod(root, 0o755).catch(() => {});
    const entries = await fs.readdir(root).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    await Promise.all(entries.map(name => fs.rm(path.join(root, name), { recursive: true, force: true })));
    return root;
  }

  async #locatePreviewOutput(relPath) {
    this.assertPrepared('readPreviewOutput');
    const rel = normalizePreviewOutputRelPath(relPath);
    const root = this.previewDir;
    let rootStat;
    try {
      rootStat = await fs.lstat(root);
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
      current = path.join(current, parts[index]);
      let stat;
      try {
        stat = await fs.lstat(current);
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
    let realRoot;
    let realFile;
    try {
      [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(current)]);
    } catch {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }
    if (!isInsideDir(realRoot, realFile)) {
      throw new AppError('preview_asset_escapes', 'Preview asset path escapes preview directory', { statusCode: 403 });
    }
    return { filePath: realFile, size };
  }

  async statPreviewOutput(relPath, { maxBytes } = {}) {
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
    const info = await this.#locatePreviewOutput(relPath);
    assertPreviewOutputSize(info.size, maxBytes);
    let data;
    try {
      data = await fs.readFile(info.filePath);
    } catch {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }
    assertPreviewOutputSize(data.length, maxBytes);
    return { data, size: data.length };
  }

  async attachTerminal({ onOutput, onExit, onShellEvent } = {}) {
    this.assertPrepared('attachTerminal');
    return this.#attachPty({
      args: ['--rcfile', this.rcFile, '-i'],
      cwd: this.workspaceLink,
      onOutput,
      onExit,
      onShellEvent,
    });
  }

  async attachCommand(remoteScript, { onOutput, onDone } = {}) {
    this.assertPrepared('attachCommand');
    return this.#attachPty({
      args: ['--rcfile', this.rcFile, remoteScript],
      cwd: this.workspaceLink,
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

  async #attachPty({ args, cwd, onOutput, onExit, onShellEvent = null }) {
    const pty = await loadPty();
    const env = pythonEnvProcessEnv(
      this.pythonEnv,
      localShellEnv({
        workspace: this.workspaceLink,
        home: this.home,
        dataDir: this.dataDir,
      })
    );
    let eventFile = null;
    let eventWatcher = null;
    let eventOffset = 0;
    let eventReading = false;
    const parser = typeof onShellEvent === 'function'
      ? createShellEventParser((event) => {
        try { onShellEvent(event); } catch { /* listener errors are isolated */ }
      })
      : null;
    const cleanupEvents = () => {
      if (eventWatcher) {
        try { eventWatcher.close(); } catch { /* already closed */ }
        eventWatcher = null;
      }
      if (eventFile) {
        const target = eventFile;
        eventFile = null;
        eventOffset = 0;
        parser?.reset();
        fs.rm(target, { force: true }).catch(() => {});
      }
    };
    const readEvents = async () => {
      if (!parser || eventReading || !eventFile) return;
      eventReading = true;
      try {
        while (eventFile) {
          const target = eventFile;
          let handle;
          try {
            handle = await fs.open(target, 'r');
          } catch {
            break;
          }
          let chunk = '';
          try {
            const info = await handle.stat();
            if (info.size <= eventOffset) break;
            const length = Math.min(info.size - eventOffset, 64 * 1024);
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, eventOffset);
            if (bytesRead <= 0) break;
            eventOffset += bytesRead;
            chunk = buffer.subarray(0, bytesRead).toString('utf8');
          } finally {
            await handle.close().catch(() => {});
          }
          if (chunk) parser.push(chunk);
        }
      } catch {
        // The next watch event rescans from the last offset.
      } finally {
        eventReading = false;
      }
    };
    if (parser) {
      const dir = path.join(path.dirname(this.rcFile), 'shell-events');
      await fs.mkdir(dir, { recursive: true });
      eventFile = path.join(dir, `events-${randomUUID()}`);
      await fs.writeFile(eventFile, '', 'utf8');
      eventWatcher = fsWatch(eventFile, () => {
        readEvents().catch(() => {});
      });
      eventWatcher.on('error', () => {});
      env[SHELL_EVENT_FILE_ENV] = eventFile;
    }
    const handleExit = (code) => {
      cleanupEvents();
      onExit?.(code);
    };
    if (pty) {
      try {
        const proc = pty.spawn('bash', args, {
          name: 'xterm-256color',
          cols: 80,
          rows: 24,
          cwd,
          env,
        });
        proc.onData(data => onOutput?.(data));
        proc.onExit(({ exitCode }) => handleExit(exitCode ?? 0));
        return {
          write(data) {
            proc.write(data);
          },
          interrupt() {
            proc.write('\x03');
          },
          async resize(cols, rows) {
            if (cols && rows) proc.resize(cols, rows);
          },
          close() {
            cleanupEvents();
            try { proc.kill(); } catch { /* already gone */ }
          },
        };
      } catch {
        // Fall back to pipes when the host has no usable PTY device.
      }
    }
    const handle = attachPipeBash({ args, cwd, env, onOutput, onExit: handleExit });
    const close = handle.close.bind(handle);
    handle.close = () => {
      cleanupEvents();
      close();
    };
    return handle;
  }

  async #writeRcFile() {
    const dir = path.dirname(this.rcFile);
    await fs.mkdir(dir, { recursive: true });
    const contents = localRcFileContents({
      workspace: this.workspaceLink,
      home: this.home,
      pidDir: this.shellPidDir,
      genFile: this.workspaceGenFile,
      pythonEnv: this.pythonEnv,
      dataDir: this.dataDir,
    });
    const existing = await fs.readFile(this.rcFile, 'utf8').catch(() => null);
    if (existing === contents) return;
    const temporary = `${this.rcFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await fs.writeFile(temporary, contents, { encoding: 'utf8', mode: 0o644 });
      await fs.rename(temporary, this.rcFile);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
}

async function pathPointsToDirectory(target) {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function commandVersion(name, pythonEnv = null) {
  const env = pythonEnvProcessEnv(pythonEnv, process.env);
  return probeToolVersion(name, {
    runCandidate: args => spawnCaptured([name, ...args], {
      cwd: os.homedir(),
      env,
      timeoutMs: 5000,
    }),
  });
}

function spawnCaptured(cmdArray, { cwd, env, timeoutMs, maxOutputBytes } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmdArray[0], cmdArray.slice(1), {
      cwd,
      env: env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    let truncated = false;
    let capturedBytes = 0;
    const limit = Number(maxOutputBytes);
    const hasLimit = Number.isFinite(limit) && limit > 0;
    const terminate = () => {
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      const force = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }, 2000);
      force.unref?.();
    };
    const appendChunk = (chunk, streamName) => {
      if (!hasLimit) {
        if (streamName === 'stdout') stdout += chunk.toString('utf8');
        else stderr += chunk.toString('utf8');
        return;
      }
      if (truncated) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      const remaining = limit - capturedBytes;
      if (remaining <= 0 || buffer.length > remaining) {
        truncated = true;
        if (remaining > 0) {
          const slice = buffer.subarray(0, remaining).toString('utf8');
          if (streamName === 'stdout') stdout += slice;
          else stderr += slice;
          capturedBytes += remaining;
        }
        terminate();
        return;
      }
      capturedBytes += buffer.length;
      if (streamName === 'stdout') stdout += buffer.toString('utf8');
      else stderr += buffer.toString('utf8');
    };
    const finish = (exitCode) => {
      if (done) return;
      done = true;
      resolve({
        stdout,
        stderr,
        exitCode,
        ...(truncated ? { truncated: true } : {}),
      });
    };
    child.stdout.on('data', chunk => appendChunk(chunk, 'stdout'));
    child.stderr.on('data', chunk => appendChunk(chunk, 'stderr'));
    child.on('error', reject);
    child.on('close', finish);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      setTimeout(() => {
        terminate();
      }, timeoutMs);
    }
  });
}

function signalProcessGroup(child, signal) {
  if (!child || !child.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch { /* not a process-group leader or already gone */ }
  }
  try { child.kill(signal); } catch { /* already gone */ }
}

function attachPipeBash({ args, cwd, env, onOutput, onExit }) {
  const child = spawn('bash', args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let closed = false;
  child.stdout.on('data', chunk => onOutput?.(chunk.toString('utf8')));
  child.stderr.on('data', chunk => onOutput?.(chunk.toString('utf8')));
  child.on('close', code => onExit?.(code ?? 0));
  return {
    write(data) {
      child.stdin.write(data);
    },
    interrupt() {
      signalProcessGroup(child, 'SIGINT');
    },
    async resize() {},
    close() {
      if (closed) return;
      closed = true;
      try { child.stdin.end(); } catch { /* gone */ }
      signalProcessGroup(child, 'SIGHUP');
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          signalProcessGroup(child, 'SIGKILL');
        }
      }, 250);
      force.unref?.();
    },
  };
}

async function walkFiles(root, rel) {
  const dir = rel ? path.join(root, rel) : root;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    if (entry.name === '.' || entry.name === '..') continue;
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push({ name, type: 'dir' });
      out.push(...await walkFiles(root, name));
    } else if (entry.isFile()) {
      const content = await fs.readFile(path.join(root, name));
      out.push({ name, type: 'file', content });
    }
  }
  return out;
}
