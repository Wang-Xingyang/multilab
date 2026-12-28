import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_WORKSPACE_LOCATION } from '../shared/workspace.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// The server's .env is canonical regardless of the process working directory.
// The desktop app passes its own settings via the environment (config.json),
// so it ignores server/.env.
if (process.env.MULTILAB_DESKTOP !== '1') {
  dotenv.config({ path: path.join(__dirname, '.env'), quiet: true });
}

export function isLoopbackHost(host) {
  const value = String(host ?? '').trim().toLowerCase();
  if (!value) return false;
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  return bare === 'localhost'
    || bare === '::1'
    || bare === '::ffff:127.0.0.1'
    || /^127(?:\.\d{1,3}){3}$/.test(bare);
}

export function loadConfig(env = process.env) {
  const runtimeStateDir = env.RUNTIME_STATE_DIR
    ? path.resolve(__dirname, env.RUNTIME_STATE_DIR)
    : path.join(ROOT, '.multilab-data');
  const flag = (value, fallback = false) => {
    if (value === undefined || value === null || value === '') return fallback;
    return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
  };
  const simulateSsh = flag(env.MULTILAB_SIMULATE_SSH, false);
  const devToolsRaw = env.MULTILAB_DEV_TOOLS;
  const devTools = devToolsRaw === undefined || devToolsRaw === ''
    ? env.NODE_ENV !== 'production'
    : flag(devToolsRaw, true);
  const hostRaw = env.HOST === undefined || env.HOST === null ? '' : String(env.HOST).trim();
  const host = hostRaw || '127.0.0.1';
  const simulatedSshLatencyRaw = env.MULTILAB_SIMULATE_SSH_MS;
  const simulatedSshLatencyMs = simulatedSshLatencyRaw === undefined
    || simulatedSshLatencyRaw === null
    || simulatedSshLatencyRaw === ''
    ? 120
    : Math.max(0, Number(simulatedSshLatencyRaw) || 0);
  return {
    serverDir: __dirname,
    rootDir: ROOT,
    clientDir: path.join(ROOT, 'client'),
    sharedDir: path.join(ROOT, 'shared'),
    // npm workspaces hoist server and test dependencies to the repository root.
    nodeModulesDir: path.join(ROOT, 'node_modules'),
    host,
    port: env.PORT || 3000,
    devTools,
    simulateSsh,
    simulatedSshLatencyMs,
    scriptDeployMode: String(env.MULTILAB_SCRIPT_DEPLOY || '').toLowerCase() === 'session-cache'
      ? 'session-cache'
      : 'on-exec',
    tutorialsDir: env.TUTORIALS_DIR
      ? path.resolve(__dirname, env.TUTORIALS_DIR)
      : path.join(ROOT, 'builtin-tutorials'),
    workspaceDir: DEFAULT_WORKSPACE_LOCATION,
    runtimeStateDir,
    packageLibraryDir: env.PACKAGE_LIBRARY_DIR
      ? path.resolve(__dirname, env.PACKAGE_LIBRARY_DIR)
      : path.join(runtimeStateDir, 'packages'),
    hostSavesDir: env.HOST_SAVES_DIR
      ? path.resolve(__dirname, env.HOST_SAVES_DIR)
      : path.join(runtimeStateDir, 'saves'),
    notebookPython: env.MULTILAB_NOTEBOOK_PYTHON || null,
  };
}

export const config = loadConfig();
