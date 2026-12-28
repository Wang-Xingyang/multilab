import crypto from 'crypto';
import path from 'path';
import fs from 'fs/promises';
import { readdirSync, statSync } from 'fs';
import { normalizePanels, resolveStepPanels } from './PanelModel.js';
import { stepNeedsEdit } from '../../shared/step-state-machine.js';
import { LANG_BY_EXT } from '../../shared/language.js';
import { validateSafePath, validateWorkspaceRelPath, resolvePackagePath } from './PathPolicy.js';
import { AppError } from '../http/AppError.js';
import {
  isNotebookPath,
  parseNotebook,
  canonicalNotebookForHash,
} from '../../shared/notebook.js';
import { isBinaryBuffer, toFileBytes } from '../util/fileContent.js';

export const MANIFEST_FILE = 'multilab.json';
const VALID_INHERIT_MODES = new Set(['template', 'previous_save', 'overlay_template']);
const LIVE_STATE_KEYS = new Set(['source', 'script', 'format']);
export const LIVE_STATE_SOURCES = Object.freeze(['script', 'workspace', 'environment']);
export const LIVE_STATE_FORMATS = Object.freeze(['json', 'text']);

export async function resolveStepLiveState(tutorialDir, raw) {
  if (raw === undefined || raw === null) return null;
  const fail = message => {
    throw new AppError('invalid_manifest', message, { statusCode: 400 });
  };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail('live_state must be an object');
  }
  for (const key of Object.keys(raw)) {
    if (!LIVE_STATE_KEYS.has(key)) fail(`unknown live_state field: ${key}`);
  }
  const source = raw.source === undefined || raw.source === null ? 'script' : raw.source;
  if (!LIVE_STATE_SOURCES.includes(source)) {
    fail(`live_state.source must be one of: ${LIVE_STATE_SOURCES.join(', ')}`);
  }
  if (source !== 'script') {
    if (raw.script !== undefined) fail('live_state.script is only allowed when source is script');
    if (raw.format !== undefined) fail('live_state.format is only allowed when source is script');
    return {
      source,
      format: 'json',
    };
  }
  if (typeof raw.script !== 'string' || !raw.script.trim()) {
    fail('live_state.script must be a non-empty string');
  }
  let relPath;
  try {
    relPath = validateWorkspaceRelPath(raw.script.trim());
  } catch {
    fail(`invalid live_state script path: ${raw.script}`);
  }
  const scriptPath = resolvePackagePath(tutorialDir, relPath);
  if (!(await pathExists(scriptPath))) {
    fail(`live_state script not found: ${relPath}`);
  }
  const format = raw.format === undefined || raw.format === null ? 'json' : raw.format;
  if (!LIVE_STATE_FORMATS.includes(format)) {
    fail(`live_state.format must be one of: ${LIVE_STATE_FORMATS.join(', ')}`);
  }
  return {
    source: 'script',
    script: relPath,
    format,
  };
}

export function stepInheritMode(step) {
  const explicit = step.inherit_mode;
  if (explicit && VALID_INHERIT_MODES.has(explicit)) return explicit;
  return step.chain ? 'previous_save' : 'template';
}

export function stepChain(step) {
  return typeof step?.chain === 'string' && step.chain ? step.chain : null;
}

export function findStep(cfg, stepId) {
  const step = (cfg.steps || []).find(s => s.id === stepId);
  if (!step) throw new AppError('step_not_found', `step not found: ${stepId}`, { statusCode: 404 });
  return step;
}

export async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function readWorkspaceTree(rootDir, languageFallback) {
  const files = [];
  async function walk(dir, relative) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..' || entry.isSymbolicLink()) continue;
      const childRel = relative ? `${relative}/${entry.name}` : entry.name;
      try {
        validateWorkspaceRelPath(childRel);
      } catch {
        continue;
      }
      if (entry.isDirectory()) {
        files.push({ name: childRel, type: 'dir' });
        await walk(path.join(dir, entry.name), childRel);
      } else if (entry.isFile()) {
        const ext = path.extname(childRel).toLowerCase();
        files.push({
          name: childRel,
          type: 'file',
          content: await fs.readFile(path.join(dir, entry.name)),
          language: LANG_BY_EXT[ext] || languageFallback || 'plaintext',
        });
      }
    }
  }
  await walk(rootDir, '');
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function listPackageFilesSync(rootDir) {
  const files = [];
  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
      } else if (entry.isFile()) {
        files.push(path.relative(rootDir, absPath).split(path.sep).join('/'));
      }
    }
  }
  walk(rootDir);
  return files.sort();
}

function inspectPackageFiles(tutorialDir) {
  const files = listPackageFilesSync(tutorialDir);
  const hash = crypto.createHash('sha256');
  for (const relPath of files) {
    const stat = statSync(path.join(tutorialDir, relPath), { bigint: true });
    hash.update('stat\0');
    hash.update(relPath);
    hash.update('\0');
    hash.update(String(stat.size));
    hash.update('\0');
    hash.update(String(stat.mtimeNs));
    hash.update('\0');
    hash.update(String(stat.ctimeNs));
    hash.update('\0');
  }
  return { files, signature: `sha256:${hash.digest('hex')}` };
}

async function computePackageDigestForFiles(tutorialDir, files) {
  const hash = crypto.createHash('sha256');
  for (const relPath of files) {
    let content;
    if (isNotebookPath(relPath)) {
      const raw = await fs.readFile(path.join(tutorialDir, relPath));
      content = !isBinaryBuffer(raw)
        ? Buffer.from(canonicalNotebookForHash(raw.toString('utf8')), 'utf8')
        : raw;
    } else {
      content = await fs.readFile(path.join(tutorialDir, relPath));
    }
    hash.update('file\0');
    hash.update(relPath);
    hash.update('\0');
    hash.update(String(content.length));
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

function resolveStepNotebookFile(step, files) {
  const raw = step?.notebook_file;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AppError('invalid_manifest', 'notebook_file must be a string', { statusCode: 400 });
  }
  let relPath;
  try {
    relPath = validateWorkspaceRelPath(raw.trim());
  } catch {
    throw new AppError('invalid_manifest', `invalid notebook_file: ${raw}`, { statusCode: 400 });
  }
  if (!isNotebookPath(relPath)) {
    throw new AppError('invalid_manifest', `notebook_file must end with .ipynb: ${relPath}`, {
      statusCode: 400,
    });
  }
  const entry = (files || []).find(file => file.type === 'file' && file.name === relPath);
  if (!entry) {
    throw new AppError('invalid_manifest', `notebook_file not found in step files: ${relPath}`, {
      statusCode: 400,
    });
  }
  const bytes = toFileBytes(entry.content, entry.encoding);
  if (isBinaryBuffer(bytes)) {
    throw new AppError('invalid_manifest', `invalid notebook_file ${relPath}: not UTF-8 text`, {
      statusCode: 400,
    });
  }
  const parsed = parseNotebook(bytes.toString('utf8'));
  if (!parsed.ok) {
    throw new AppError('invalid_manifest', `invalid notebook_file ${relPath}: ${parsed.error}`, {
      statusCode: 400,
    });
  }
  return relPath;
}

export async function computePackageDigest(tutorialDir) {
  return computePackageDigestForFiles(tutorialDir, listPackageFilesSync(tutorialDir));
}

export class PackageManifestService {
  #cache = new Map();

  async #loadEntry(tutorialKey, source) {
    validateSafePath(tutorialKey);
    const tutorialDir = source.tutorialDir;
    const key = `${source.sourceType || 'development'}\0${source.sourceKey || tutorialKey}\0${path.resolve(tutorialDir)}`;
    const immutable = source.sourceType === 'installed';
    let files = null;
    let signature = null;
    if (!immutable) {
      try {
        const inspected = inspectPackageFiles(tutorialDir);
        files = inspected.files;
        signature = inspected.signature;
      } catch (error) {
        this.#cache.delete(key);
        throw error;
      }
    }
    const cached = this.#cache.get(key);
    if (cached && (immutable || cached.signature === signature)) {
      return cached;
    }

    const cfg = await readJsonFile(path.join(tutorialDir, MANIFEST_FILE));
    cfg.id = cfg.id || source.packageId || tutorialKey;
    const packageDigest = files
      ? await computePackageDigestForFiles(tutorialDir, files)
      : await computePackageDigest(tutorialDir);
    const entry = {
      signature,
      config: {
        cfg,
        tutorialDir,
        source,
        packageFormat: source.packageFormat,
        sourceFile: MANIFEST_FILE,
        packageDigest,
      },
      tutorial: null,
    };
    this.#cache.set(key, entry);
    return entry;
  }

  async loadConfig(tutorialKey, source) {
    const entry = await this.#loadEntry(tutorialKey, source);
    return structuredClone(entry.config);
  }

  async loadTutorial(tutorialKey, source) {
    const entry = await this.#loadEntry(tutorialKey, source);
    if (!entry.tutorial) {
      entry.tutorial = await this.#buildTutorial(entry.config, source);
    }
    return structuredClone(entry.tutorial);
  }

  async #buildTutorial(config, source) {
    const { tutorialDir, packageFormat, sourceFile, packageDigest } = config;
    const cfg = structuredClone(config.cfg);
    cfg.source_key = source.sourceKey;
    cfg.source_type = source.sourceType;
    cfg.package_id = cfg.id;
    cfg.package_format = packageFormat;
    cfg.source_file = sourceFile;
    cfg.package_digest = packageDigest;
    cfg.schema_version = cfg.schema_version || 0;
    cfg.version = cfg.version || '0.0.0';
    cfg.ui_panels = normalizePanels(cfg.default_panels);

    for (const step of cfg.steps || []) {
      validateSafePath(step.id);
      const stepDir = path.join(tutorialDir, 'steps', step.id);
      step.inherit_mode = stepInheritMode(step);
      step.needs_edit = stepNeedsEdit(step);
      step.ui_panels = resolveStepPanels(cfg.ui_panels, step.panels);

      try {
        step.instructions = await fs.readFile(path.join(stepDir, 'instructions.md'), 'utf8');
      } catch {
        step.instructions = '';
      }

      step.files = await readWorkspaceTree(path.join(stepDir, 'files'), cfg.language);
      step.notebook_file = resolveStepNotebookFile(step, step.files);
      step.solution_files = await readWorkspaceTree(path.join(stepDir, 'solution'), cfg.language);
      step.has_solution = step.solution_files.some(file => file.type === 'file');
      step.has_static_preview = await fs.stat(path.join(stepDir, 'preview', 'index.html'))
        .then(stat => stat.isFile())
        .catch(() => false);
      step.live_state = await resolveStepLiveState(tutorialDir, step.live_state);

      step.commands = await Promise.all((step.commands || []).map(async command => {
        const scriptPath = command?.script ? resolvePackagePath(tutorialDir, command.script) : null;
        return {
          id: command.id,
          type: command.type,
          label: command.label || command.id || command.type,
          terminal: command.terminal || (command.type === 'run' ? 'interactive' : 'captured'),
          timeout_sec: command.timeout_sec,
          available: Boolean(scriptPath && await pathExists(scriptPath)),
        };
      }));
    }
    return cfg;
  }
}
