/**
 * Desktop app configuration helpers shared by the Electron main process and tests.
 * Pure Node, no Electron imports, so it can be tested on Linux and Windows.
 */
import fs from 'fs';
import path from 'path';

export const MIN_PORT = 1024;
export const MAX_PORT = 65535;
export const DEFAULT_PORT = 3000;

export const DEFAULT_SETTINGS = Object.freeze({
  tutorialsDir: null,
  runtimeDataDir: null,
  port: DEFAULT_PORT,
});

export function configPaths(userDataDir, { bundledTutorialsDir }) {
  return {
    configPath: path.join(userDataDir, 'config.json'),
    defaultDataDir: path.join(userDataDir, 'data'),
    bundledTutorials: bundledTutorialsDir,
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isValidPort(value) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : value;
  return Number.isInteger(number) && number >= MIN_PORT && number <= MAX_PORT;
}

function isExistingDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Validate a complete settings object and return normalized settings.
 * Paths must be absolute. With checkDirectories, tutorialsDir must exist and be
 * a directory; runtimeDataDir may be missing (created on demand) but must not
 * point at a non-directory.
 */
export function validateSettings(raw, { checkDirectories = true } = {}) {
  if (!isPlainObject(raw)) {
    return { ok: false, settings: { ...DEFAULT_SETTINGS }, errors: ['Settings must be an object'] };
  }
  const errors = [];
  const settings = { ...DEFAULT_SETTINGS };

  for (const key of ['tutorialsDir', 'runtimeDataDir']) {
    const value = raw[key];
    if (value === undefined || value === null || value === '') {
      settings[key] = null;
      continue;
    }
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${key} must be a directory path or null`);
      continue;
    }
    const trimmed = value.trim();
    if (!path.isAbsolute(trimmed)) {
      errors.push(`${key} must be an absolute path`);
      continue;
    }
    if (key === 'tutorialsDir') {
      if (checkDirectories && !isExistingDirectory(trimmed)) {
        errors.push('Tutorial directory does not exist');
        continue;
      }
    } else if (fs.existsSync(trimmed) && !isExistingDirectory(trimmed)) {
      errors.push('Runtime data directory is not a directory');
      continue;
    }
    settings[key] = trimmed;
  }

  const port = raw.port === undefined || raw.port === null || raw.port === ''
    ? DEFAULT_PORT
    : raw.port;
  if (!isValidPort(port)) {
    errors.push(`Port must be an integer between ${MIN_PORT} and ${MAX_PORT}`);
  } else {
    settings.port = Number(typeof port === 'string' ? port.trim() : port);
  }

  return { ok: errors.length === 0, settings, errors };
}

/**
 * Read config.json. A missing file yields defaults; unreadable or invalid files
 * fall back to defaults and report warnings instead of crashing the app.
 */
export function readConfigFile(configPath) {
  const warnings = [];
  if (!fs.existsSync(configPath)) {
    return { settings: { ...DEFAULT_SETTINGS }, warnings };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    warnings.push(`Could not read ${configPath}: ${error.message}; using defaults`);
    return { settings: { ...DEFAULT_SETTINGS }, warnings };
  }
  const result = validateSettings(raw, { checkDirectories: false });
  if (!result.ok) {
    warnings.push(`Invalid settings in ${configPath}: ${result.errors.join('; ')}; using defaults`);
    return { settings: { ...DEFAULT_SETTINGS }, warnings };
  }
  return { settings: result.settings, warnings };
}

export function writeConfigFile(configPath, settings) {
  const validated = validateSettings(settings, { checkDirectories: false });
  if (!validated.ok) {
    throw new Error(validated.errors.join('; '));
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmp = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(validated.settings, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, configPath);
  return validated.settings;
}

/**
 * Create config.json with default settings when it does not exist yet, so the
 * path shown in the settings dialog always points at a real file.
 */
export function ensureConfigFile(configPath) {
  if (fs.existsSync(configPath)) return false;
  writeConfigFile(configPath, DEFAULT_SETTINGS);
  return true;
}

/**
 * Parse per-run command-line overrides: --tutorials-dir, --data-dir, --port.
 * Overrides are not written to config.json.
 */
export function parseCliOverrides(argv = []) {
  const overrides = {};
  const errors = [];
  const args = Array.isArray(argv) ? argv : [];
  const takeValue = (index, flag) => {
    const arg = args[index];
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: index };
    if (index + 1 >= args.length) {
      errors.push(`${flag} requires a value`);
      return { value: null, next: index };
    }
    return { value: args[index + 1], next: index + 1 };
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i]);
    if (arg === '--tutorials-dir' || arg.startsWith('--tutorials-dir=')) {
      const { value, next } = takeValue(i, '--tutorials-dir');
      i = next;
      if (value === null) continue;
      if (!value.trim()) { errors.push('--tutorials-dir requires a path'); continue; }
      const resolved = path.resolve(value.trim());
      if (!isExistingDirectory(resolved)) {
        errors.push(`--tutorials-dir is not an existing directory: ${resolved}`);
        continue;
      }
      overrides.tutorialsDir = resolved;
    } else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      const { value, next } = takeValue(i, '--data-dir');
      i = next;
      if (value === null) continue;
      if (!value.trim()) { errors.push('--data-dir requires a path'); continue; }
      const resolved = path.resolve(value.trim());
      if (fs.existsSync(resolved) && !isExistingDirectory(resolved)) {
        errors.push(`--data-dir is not a directory: ${resolved}`);
        continue;
      }
      overrides.runtimeDataDir = resolved;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const { value, next } = takeValue(i, '--port');
      i = next;
      if (value === null) continue;
      if (!isValidPort(value)) {
        errors.push(`--port must be an integer between ${MIN_PORT} and ${MAX_PORT}`);
        continue;
      }
      overrides.port = Number(value);
    }
  }
  return { overrides, errors };
}

/**
 * Build the server child process environment from desktop settings.
 * The server always listens on loopback and runs without dev tools by default;
 * explicit developer variables in baseEnv (for example MULTILAB_DEV_TOOLS=1)
 * are still honored.
 */
export function deriveServerEnv({ settings, paths, baseEnv = process.env }) {
  const env = { ...baseEnv };
  const stateDir = settings.runtimeDataDir || paths.defaultDataDir;
  env.MULTILAB_DESKTOP = '1';
  env.HOST = '127.0.0.1';
  env.PORT = String(settings.port);
  env.NODE_ENV = 'production';
  env.RUNTIME_STATE_DIR = stateDir;
  env.PACKAGE_LIBRARY_DIR = path.join(stateDir, 'packages');
  delete env.HOST_SAVES_DIR;
  if (settings.tutorialsDir) env.TUTORIALS_DIR = settings.tutorialsDir;
  else delete env.TUTORIALS_DIR;
  return env;
}
