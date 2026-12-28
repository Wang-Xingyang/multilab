import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { AppError } from '../http/AppError.js';
import {
  normalizePythonEnvironment,
  samePythonEnvironment,
} from '../runtime/PythonEnvironment.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ENVIRONMENT_PROBE_PATH = path.resolve(__dirname, '..', 'runtime', 'environment_probe.py');
const DISCOVERY_CACHE_TTL_MS = 30_000;

export function parseEnvironmentProbeOutput(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  let data = null;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      data = JSON.parse(lines[index]);
      break;
    } catch {
      // Not the JSON result line.
    }
  }
  if (!data || typeof data !== 'object' || data.ok !== true) return null;
  const rawEnvironments = Array.isArray(data.environments) ? data.environments : [];
  const environments = [];
  const seen = new Set();
  for (const raw of rawEnvironments) {
    const normalized = normalizePythonEnvironment(raw);
    if (!normalized || seen.has(normalized.key)) continue;
    seen.add(normalized.key);
    environments.push(normalized);
  }
  return environments;
}

export class PythonEnvironmentService {
  constructor({
    packageService,
    runtimeManager,
    runtimeStateDir,
    shutdownNotebookKernel = async () => {},
    cacheTtlMs = DISCOVERY_CACHE_TTL_MS,
  }) {
    if (!packageService) throw new Error('PythonEnvironmentService requires packageService');
    if (!runtimeManager) throw new Error('PythonEnvironmentService requires runtimeManager');
    this.packageService = packageService;
    this.runtimeManager = runtimeManager;
    this.runtimeStateDir = runtimeStateDir;
    this.storePath = path.join(runtimeStateDir, 'python-environments.json');
    this.shutdownNotebookKernel = shutdownNotebookKernel;
    this.cacheTtlMs = Math.max(0, Number(cacheTtlMs) || 0);
    this.discoveryCache = new Map();
    this.store = { selections: {} };
    this.loaded = false;
    this.writeChain = Promise.resolve();
  }

  currentProviderKind() {
    return this.runtimeManager.getActiveProviderKind()
      || this.runtimeManager.getSelectedProviderKind()
      || null;
  }

  async tutorialKey(tutorial) {
    const value = String(tutorial || '').trim();
    if (!value) return '';
    try {
      const cfg = await this.packageService.loadTutorial(value);
      return cfg?.source_key || cfg?.id || value;
    } catch {
      return value;
    }
  }

  async #ensureStore() {
    if (this.loaded) return this.store;
    this.loaded = true;
    try {
      const raw = JSON.parse(await fs.readFile(this.storePath, 'utf8'));
      const selections = raw && typeof raw === 'object' && raw.selections && typeof raw.selections === 'object'
        ? raw.selections
        : {};
      const normalized = {};
      for (const [key, value] of Object.entries(selections)) {
        const env = normalizePythonEnvironment(value);
        if (env) normalized[key] = env;
      }
      this.store = { selections: normalized };
    } catch {
      this.store = { selections: {} };
    }
    return this.store;
  }

  async #persistStore() {
    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(this.runtimeStateDir, { recursive: true });
      const temporary = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(this.store, null, 2)}\n`, 'utf8');
      await fs.rename(temporary, this.storePath);
    });
    await this.writeChain;
  }

  async getSelection(tutorial, { providerKind = null } = {}) {
    const provider = providerKind || this.currentProviderKind();
    const key = await this.tutorialKey(tutorial);
    if (!provider || !key) return null;
    const store = await this.#ensureStore();
    return normalizePythonEnvironment(store.selections[`${provider}|${key}`]);
  }

  async #applyToProvider(providerKind, selection) {
    if (!providerKind) return;
    const sessions = this.runtimeManager.sessionsForProvider(providerKind);
    let changed = false;
    for (const session of sessions) {
      if (!session) continue;
      if (samePythonEnvironment(session.pythonEnv || null, selection)) continue;
      changed = true;
      await session.setPythonEnvironment(selection);
    }
    if (changed) this.runtimeManager.invalidateToolCaches(providerKind);
  }

  async applyForTutorial(tutorial, { providerKind = null } = {}) {
    const provider = providerKind || this.currentProviderKind();
    if (!provider) return null;
    const key = await this.tutorialKey(tutorial);
    if (!key) return null;
    const store = await this.#ensureStore();
    const selection = normalizePythonEnvironment(store.selections[`${provider}|${key}`]);
    await this.#applyToProvider(provider, selection);
    return selection;
  }

  #cacheKey(session) {
    const provider = this.currentProviderKind() || '';
    const connection = session?.connection || {};
    return [
      provider,
      connection.host || '',
      connection.port || '',
      connection.username || '',
      session?.lifecycleEpoch || '',
    ].join('|');
  }

  async #discoverEnvironments(session, { refresh = false } = {}) {
    const cacheKey = this.#cacheKey(session);
    const now = Date.now();
    if (!refresh && this.cacheTtlMs > 0) {
      const cached = this.discoveryCache.get(cacheKey);
      if (cached && now - cached.at < this.cacheTtlMs) return cached.environments;
    }
    const source = await fs.readFile(ENVIRONMENT_PROBE_PATH, 'utf8');
    const scriptPath = session.tempScriptPath
      ? session.tempScriptPath('multilab-python-env', `probe-${process.pid}`)
      : '/tmp/multilab-python-env.probe.py';
    await session.uploadScript(source, scriptPath);
    const cwd = session.workspaceLink || session.remoteHome || undefined;
    const result = await session.exec(['timeout', '25', 'python3', scriptPath], {
      ...(cwd ? { cwd } : {}),
      skipPythonEnv: true,
    });
    const environments = parseEnvironmentProbeOutput(result?.stdout || '');
    if (!environments) {
      throw new AppError(
        'python_environment_probe_failed',
        (result?.stderr || result?.stdout || 'failed to discover Python environments').trim(),
        { statusCode: 502 }
      );
    }
    if (this.cacheTtlMs > 0) {
      this.discoveryCache.set(cacheKey, { at: now, environments });
    }
    return environments;
  }

  async listEnvironments(tutorial, { refresh = false } = {}) {
    const provider = this.currentProviderKind();
    const selected = await this.getSelection(tutorial, { providerKind: provider });
    if (!provider) {
      return { provider: null, session_ready: false, selected: null, environments: [] };
    }
    if (!this.runtimeManager.hasSession()) {
      return { provider, session_ready: false, selected, environments: [] };
    }
    let session;
    try {
      session = this.runtimeManager.getSession();
    } catch {
      return { provider, session_ready: false, selected, environments: [] };
    }
    try {
      const environments = await this.#discoverEnvironments(session, { refresh });
      return { provider, session_ready: true, selected, environments };
    } catch (error) {
      if (error instanceof AppError) {
        return {
          provider,
          session_ready: true,
          selected,
          environments: [],
          error: { code: error.code, message: error.message },
        };
      }
      return {
        provider,
        session_ready: true,
        selected,
        environments: [],
        error: { code: 'python_environment_probe_failed', message: error?.message || String(error) },
      };
    }
  }

  async selectEnvironment(tutorial, key) {
    const provider = this.currentProviderKind();
    const tkey = await this.tutorialKey(tutorial);
    if (!tkey) {
      throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
    }
    if (!provider) {
      throw new AppError('lab_unconfigured', 'Lab is not connected; connect an environment first', {
        statusCode: 503,
      });
    }
    if (!this.runtimeManager.hasSession()) {
      throw new AppError('lab_unconfigured', 'Lab is not connected; connect an environment first', {
        statusCode: 503,
      });
    }
    const wantedKey = typeof key === 'string' ? key.trim() : '';
    const listing = await this.listEnvironments(tutorial);
    let selection = null;
    if (wantedKey) {
      selection = listing.environments.find(env => env.key === wantedKey) || null;
      if (!selection) {
        throw new AppError(
          'python_environment_not_found',
          `Python environment not found: ${wantedKey}`,
          { statusCode: 404 }
        );
      }
    }
    const store = await this.#ensureStore();
    const storeKey = `${provider}|${tkey}`;
    const previous = store.selections[storeKey] || null;
    if (selection) store.selections[storeKey] = selection;
    else delete store.selections[storeKey];
    await this.#persistStore();
    if (!samePythonEnvironment(previous, selection)) {
      try {
        await this.shutdownNotebookKernel('python-env-change');
      } catch {
        // Kernel cleanup must not block environment selection.
      }
    }
    await this.#applyToProvider(provider, selection);
    const environments = listing.session_ready
      ? await this.#discoverEnvironments(this.runtimeManager.getSession(), { refresh: false }).catch(() => listing.environments)
      : listing.environments;
    return {
      provider,
      session_ready: listing.session_ready,
      selected: selection,
      environments,
    };
  }
}
