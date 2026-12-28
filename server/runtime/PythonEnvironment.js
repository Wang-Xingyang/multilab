/**
 * Python environment selection helpers.
 *
 * A selected environment is a small serializable descriptor discovered on the
 * connected lab (system python3, conda env, kernelspec interpreter, or venv).
 * Sessions apply it by prepending its bin directory to PATH and exporting the
 * conventional VIRTUAL_ENV / CONDA_PREFIX variables so commands, terminals,
 * package probes, and the notebook kernel bridge all target the same Python.
 */
import path from 'path';

export const PYTHON_ENVIRONMENT_TYPES = Object.freeze([
  'system',
  'conda',
  'venv',
  'kernelspec',
]);

function safeAbsolutePosixPath(value) {
  const text = String(value || '').trim();
  if (!text || !text.startsWith('/')) return null;
  if (/[\0\r\n]/.test(text)) return null;
  return text.replace(/\/+$/, '') || '/';
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function normalizePythonEnvironment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim();
  if (!PYTHON_ENVIRONMENT_TYPES.includes(type)) return null;
  const python = safeAbsolutePosixPath(raw.python);
  if (!python) return null;
  const binDir = safeAbsolutePosixPath(raw.binDir) || path.posix.dirname(python);
  const envDir = raw.envDir ? safeAbsolutePosixPath(raw.envDir) : null;
  const key = String(raw.key || `${type}:${python}`).trim();
  if (!key) return null;
  const name = String(raw.name || '').trim() || (type === 'system' ? 'python3' : path.posix.basename(envDir || binDir));
  return {
    key,
    type,
    name,
    python,
    binDir,
    envDir,
    version: typeof raw.version === 'string' ? raw.version : '',
    ipykernel: raw.ipykernel === true,
    jupyterClient: raw.jupyterClient === true || raw.jupyter_client === true,
  };
}

export function samePythonEnvironment(a, b) {
  const left = normalizePythonEnvironment(a);
  const right = normalizePythonEnvironment(b);
  if (!left || !right) return !left && !right;
  return left.key === right.key
    && left.python === right.python
    && left.binDir === right.binDir
    && (left.envDir || null) === (right.envDir || null)
    && left.type === right.type;
}

export function pythonEnvProcessEnv(env, baseEnv = process.env) {
  const selected = normalizePythonEnvironment(env);
  const next = { ...(baseEnv || {}) };
  if (!selected) return next;
  const currentPath = next.PATH ?? next.Path ?? '';
  next.PATH = currentPath
    ? `${selected.binDir}:${currentPath}`
    : selected.binDir;
  if (selected.type === 'conda' && selected.envDir) {
    next.CONDA_PREFIX = selected.envDir;
    next.CONDA_DEFAULT_ENV = selected.name || 'conda';
    next.CONDA_SHLVL = next.CONDA_SHLVL || '1';
  }
  if (selected.type === 'venv' && selected.envDir) {
    next.VIRTUAL_ENV = selected.envDir;
  }
  return next;
}

export function pythonEnvShellPrefix(env) {
  const selected = normalizePythonEnvironment(env);
  if (!selected) return '';
  const parts = [`PATH=${shellQuote(selected.binDir)}:"$PATH"`];
  if (selected.type === 'conda' && selected.envDir) {
    parts.push(`CONDA_PREFIX=${shellQuote(selected.envDir)}`);
    parts.push(`CONDA_DEFAULT_ENV=${shellQuote(selected.name || 'conda')}`);
    parts.push('CONDA_SHLVL=1');
  }
  if (selected.type === 'venv' && selected.envDir) {
    parts.push(`VIRTUAL_ENV=${shellQuote(selected.envDir)}`);
  }
  return `${parts.join(' ')} `;
}

export function pythonEnvRcLines(env) {
  const selected = normalizePythonEnvironment(env);
  if (!selected) return '';
  const lines = [`export PATH=${shellQuote(selected.binDir)}:"$PATH"`];
  if (selected.type === 'conda' && selected.envDir) {
    lines.push(`export CONDA_PREFIX=${shellQuote(selected.envDir)}`);
    lines.push(`export CONDA_DEFAULT_ENV=${shellQuote(selected.name || 'conda')}`);
    lines.push('export CONDA_SHLVL=1');
  }
  if (selected.type === 'venv' && selected.envDir) {
    lines.push(`export VIRTUAL_ENV=${shellQuote(selected.envDir)}`);
  }
  return `${lines.join('\n')}\n`;
}
