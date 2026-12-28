import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import { validateSafePath, validateWorkspaceRelPath } from './PathPolicy.js';
import { createEmptyProgress, normalizeProgress } from '../../shared/step-state-machine.js';
import { AppError } from '../http/AppError.js';
import { dirExists, mergeHostFiles, readHostFiles, writeHostFiles } from './HostSaveFiles.js';

const UI_MAX_BYTES = 8192;

async function writeFileAtomic(target, content, encoding = 'utf8') {
  const dir = path.dirname(target);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.writeFile(temp, content, encoding);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export class StepSaveRepository {
  constructor({ runtimeStateDir }) {
    this.runtimeStateDir = runtimeStateDir;
  }

  async ensureSaveRootDirs() {
    await fs.mkdir(path.join(this.runtimeStateDir, 'saves'), { recursive: true });
  }

  saveDir(cfg, stepId) {
    return path.join(this.stepDir(cfg, stepId), 'files');
  }

  stepDir(cfg, stepId) {
    return path.join(this.packageSaveRoot(cfg), 'steps', validateSafePath(stepId));
  }

  stepUiPath(cfg, stepId) {
    return path.join(this.stepDir(cfg, stepId), 'ui.json');
  }

  packageSaveRoot(cfg) {
    const packageId = validateSafePath(cfg.id);
    if (isDevelopmentPackage(cfg)) {
      return path.join(this.runtimeStateDir, 'saves', packageId, 'dev');
    }
    const version = validateStorageSegment(cfg.version || '0.0.0', 'package version');
    return path.join(this.runtimeStateDir, 'saves', packageId, version, saveNamespace(cfg));
  }

  async preparePackageSave(cfg) {
    if (!isDevelopmentPackage(cfg)) return;
    const target = this.packageSaveRoot(cfg);
    if (await dirExists(target)) return;
    await this.#migrateLegacyDevSave(target);
  }

  async #migrateLegacyDevSave(target) {
    const packageDir = path.dirname(target);
    const versionEntries = await fs.readdir(packageDir, { withFileTypes: true }).catch(() => []);
    const candidates = [];
    for (const versionEntry of versionEntries) {
      if (!versionEntry.isDirectory() || versionEntry.name === 'dev') continue;
      const versionDir = path.join(packageDir, versionEntry.name);
      const entries = await fs.readdir(versionDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name !== 'dev' && !entry.name.startsWith('sha256-')) continue;
        const dir = path.join(versionDir, entry.name);
        let updatedAt = 0;
        try {
          const metadata = JSON.parse(await fs.readFile(path.join(dir, 'save.json'), 'utf8'));
          const parsed = Date.parse(metadata.updated_at || '');
          if (Number.isFinite(parsed)) updatedAt = parsed;
        } catch {
          // Ignore legacy entries without valid metadata; fall back to directory mtime.
        }
        if (!updatedAt) {
          const stat = await fs.stat(dir).catch(() => null);
          updatedAt = stat?.mtimeMs || 0;
        }
        candidates.push({ dir, updatedAt });
      }
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => b.updatedAt - a.updatedAt);
    const temporary = `${target}.migrating-${process.pid}-${Date.now()}`;
    try {
      await fs.cp(candidates[0].dir, temporary, { recursive: true });
      await fs.rename(temporary, target);
    } catch (error) {
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error;
    }
  }

  saveMetadataPath(cfg) {
    return path.join(this.packageSaveRoot(cfg), 'save.json');
  }

  async readSaveMetadata(cfg) {
    await this.preparePackageSave(cfg);
    const metadataPath = this.saveMetadataPath(cfg);
    try {
      const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
      return normalizeSaveMetadata(cfg, metadata);
    } catch (e) {
      if (e.code === 'ENOENT') return defaultSaveMetadata(cfg);
      throw e;
    }
  }

  async writeSaveMetadata(cfg, metadata) {
    await this.preparePackageSave(cfg);
    const root = this.packageSaveRoot(cfg);
    await fs.mkdir(root, { recursive: true });
    const next = {
      ...normalizeSaveMetadata(cfg, metadata),
      package: defaultSaveMetadata(cfg).package,
      updated_at: new Date().toISOString(),
    };
    await writeFileAtomic(this.saveMetadataPath(cfg), JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  async readStepUi(uiPath, step) {
    try {
      return normalizeStepUi(JSON.parse(await fs.readFile(uiPath, 'utf8')), step);
    } catch (e) {
      if (e.code === 'ENOENT') return defaultStepUi(step);
      throw e;
    }
  }

  async writeStepUi(uiPath, ui) {
    await writeFileAtomic(uiPath, JSON.stringify(ui, null, 2) + '\n');
  }

  async readHostFiles(dir) {
    return readHostFiles(dir);
  }

  async writeHostFiles(dir, files) {
    return writeHostFiles(dir, files);
  }

  async removePackageSave(cfg) {
    const root = this.packageSaveRoot(cfg);
    await fs.rm(root, { recursive: true, force: true });
    if (!isDevelopmentPackage(cfg)) return;
    const packageDir = path.dirname(root);
    const versionEntries = await fs.readdir(packageDir, { withFileTypes: true }).catch(() => []);
    for (const versionEntry of versionEntries) {
      if (!versionEntry.isDirectory() || versionEntry.name === 'dev') continue;
      const versionDir = path.join(packageDir, versionEntry.name);
      const entries = await fs.readdir(versionDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name !== 'dev' && !entry.name.startsWith('sha256-')) continue;
        await fs.rm(path.join(versionDir, entry.name), { recursive: true, force: true });
      }
    }
  }

  async mergeHostFiles(dir, files) {
    return mergeHostFiles(dir, files);
  }
}

export function isDevelopmentPackage(cfg) {
  return cfg?.source_type === 'development';
}

export function saveNamespace(cfg) {
  return isDevelopmentPackage(cfg) ? 'dev' : digestPathSegment(cfg?.package_digest);
}

export function digestPathSegment(digest) {
  const segment = String(digest || '').replace(/^sha256:/, 'sha256-');
  if (!/^[a-zA-Z0-9_.-]+$/.test(segment)) {
    throw new AppError('invalid_package_digest', 'Invalid package digest', { statusCode: 400 });
  }
  return segment;
}

export function validateStorageSegment(value, fieldName) {
  const segment = String(value || '');
  if (!segment || segment.includes('..') || !/^[a-zA-Z0-9_.+-]+$/.test(segment)) {
    throw new AppError('invalid_request', `Invalid ${fieldName}`, { statusCode: 400 });
  }
  return segment;
}


export function defaultStepUi(step) {
  let entry = null;
  if (typeof step?.entry_file === 'string' && step.entry_file) {
    try {
      entry = validateWorkspaceRelPath(step.entry_file);
    } catch {
      entry = null;
    }
  }
  return {
    open_files: entry ? [entry] : [],
    active_file: entry,
  };
}

export function normalizeStepUi(ui, step) {
  const defaults = defaultStepUi(step);
  const raw = ui && typeof ui === 'object' && !Array.isArray(ui) ? ui : {};
  let openFiles;
  if (Array.isArray(raw.open_files)) {
    const seen = new Set();
    openFiles = [];
    for (const item of raw.open_files.slice(0, 40)) {
      if (typeof item !== 'string') continue;
      try {
        const name = validateWorkspaceRelPath(item);
        if (seen.has(name)) continue;
        seen.add(name);
        openFiles.push(name);
      } catch {
        // skip invalid tab paths
      }
    }
  } else {
    openFiles = defaults.open_files;
  }

  let active = defaults.active_file;
  if (typeof raw.active_file === 'string' && raw.active_file) {
    try {
      active = validateWorkspaceRelPath(raw.active_file);
    } catch {
      active = defaults.active_file;
    }
  }
  if (active && !openFiles.includes(active)) active = openFiles[0] || null;

  const extra = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'open_files' || key === 'active_file') continue;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
    extra[key] = value;
  }

  const next = { ...extra, open_files: openFiles, active_file: active };
  try {
    const encoded = JSON.stringify(next);
    if (encoded.length > UI_MAX_BYTES) return { open_files: openFiles, active_file: active };
    JSON.parse(encoded);
    return next;
  } catch {
    return { open_files: openFiles, active_file: active };
  }
}

export function defaultSaveMetadata(cfg) {
  return {
    package: {
      id: cfg.id,
      version: cfg.version || '0.0.0',
      digest: cfg.package_digest,
    },
    ...createEmptyProgress(),
  };
}

export function normalizeSaveMetadata(cfg, metadata = {}) {
  const defaults = defaultSaveMetadata(cfg);
  return {
    ...defaults,
    ...metadata,
    ...normalizeProgress(metadata),
    package: defaults.package,
  };
}

export async function listStepIds(stepsRoot) {
  try {
    const entries = await fs.readdir(stepsRoot, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

export function parseSaveArchivePath(relPath) {
  const uiMatch = String(relPath || '').match(/^steps\/([^/]+)\/ui\.json$/);
  if (uiMatch) {
    return { kind: 'ui', stepId: validateSafePath(uiMatch[1]) };
  }
  const raw = String(relPath || '');
  const isDir = raw.endsWith('/');
  const trimmed = raw.replace(/\/+$/, '');
  const match = trimmed.match(/^steps\/([^/]+)\/files\/(.+)$/);
  if (!match) return null;
  return {
    kind: isDir ? 'dir' : 'file',
    stepId: validateSafePath(match[1]),
    fileName: validateWorkspaceRelPath(match[2]),
  };
}
