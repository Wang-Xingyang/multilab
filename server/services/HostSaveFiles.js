import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import { validateWorkspaceRelPath } from './PathPolicy.js';
import { LANG_BY_EXT } from '../../shared/language.js';
import { isNotebookPath, canonicalNotebookForHash } from '../../shared/notebook.js';
import {
  fileBytes,
  isBinaryBuffer,
  presentFileForClient,
  toFileBytes,
} from '../util/fileContent.js';

/**
 * Pure helpers for host save archive files: byte-preserving host IO, content
 * versioning/hashing, and workspace entry normalization.
 */

export function fileContentVersion(content, encoding = null) {
  return `sha256:${crypto.createHash('sha256').update(toFileBytes(content, encoding)).digest('hex')}`;
}

export function withFileVersions(files) {
  return (files || []).map(file => {
    if (file.type === 'dir') return { name: file.name, type: 'dir' };
    const content = fileBytes(file);
    return {
      name: file.name,
      type: 'file',
      content,
      ...(file.language ? { language: file.language } : {}),
      version: fileContentVersion(content),
    };
  });
}

/** Client-facing file entries: text strings or base64+`binary` metadata. */
export function presentVersionedFiles(files) {
  return withFileVersions(files).map(presentFileForClient);
}

export function cloneWorkspaceFiles(files) {
  return (files || []).map(file => (
    file.type === 'dir'
      ? { name: file.name, type: 'dir' }
      : {
        name: file.name,
        type: 'file',
        content: toFileBytes(file.content, file.encoding),
        language: file.language,
      }
  ));
}

function ignoreHashPath(name) {
  const base = String(name || '').split('/').pop();
  if (!base) return true;
  if (base === 'a.out' || base === '.keep' || base === '.gitkeep' || base === '.DS_Store') return true;
  if (base === '__pycache__' || String(name).includes('__pycache__/')) return true;
  return /\.(o|obj|exe|pyc)$/i.test(base);
}

export function hashWorkspaceFiles(files) {
  const hash = crypto.createHash('sha256');
  const entries = (files || [])
    .filter(file => file?.name && !ignoreHashPath(file.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const file of entries) {
    if (file.type === 'dir') {
      hash.update('dir\0');
      hash.update(file.name);
      hash.update('\0');
    } else {
      const raw = fileBytes(file);
      const content = isNotebookPath(file.name) && !isBinaryBuffer(raw)
        ? Buffer.from(canonicalNotebookForHash(raw.toString('utf8')), 'utf8')
        : raw;
      hash.update('file\0');
      hash.update(file.name);
      hash.update('\0');
      hash.update(String(content.length));
      hash.update('\0');
      hash.update(content);
      hash.update('\0');
    }
  }
  return `sha256:${hash.digest('hex')}`;
}

export async function dirExists(dir) {
  try {
    return (await fs.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

export async function fileExists(filePath) {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

export async function readHostFiles(dir) {
  const files = [];
  await collectSaveEntries(dir, '', files);
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

async function collectSaveEntries(dir, relative, out) {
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
      out.push({ name: childRel, type: 'dir' });
      await collectSaveEntries(path.join(dir, entry.name), childRel, out);
    } else if (entry.isFile()) {
      const ext = path.extname(childRel).toLowerCase();
      out.push({
        name: childRel,
        type: 'file',
        content: await fs.readFile(path.join(dir, entry.name)),
        language: LANG_BY_EXT[ext] || 'plaintext',
      });
    }
  }
}

export async function mergeHostFiles(dir, files) {
  await fs.mkdir(dir, { recursive: true });
  for (const f of files || []) {
    const entry = normalizeWorkspaceEntry(f);
    const dest = path.join(dir, ...entry.name.split('/'));
    if (entry.type === 'dir') {
      await fs.mkdir(dest, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, entry.content);
  }
}

function tempSiblingPath(dir, suffix) {
  return path.join(
    path.dirname(dir),
    `.${path.basename(dir)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.${suffix}`
  );
}

/**
 * Replace the entries of `target` with the entries of `source` while keeping
 * `target` itself (and its inode) in place. Existing entries are moved to a
 * sibling backup first and restored if the swap fails partway.
 */
export async function swapDirContents(target, source) {
  await fs.mkdir(target, { recursive: true });
  const backup = tempSiblingPath(target, 'backup');
  await fs.mkdir(backup, { recursive: true });
  const movedOut = [];
  const movedIn = [];
  try {
    for (const name of await fs.readdir(target)) {
      await fs.rename(path.join(target, name), path.join(backup, name));
      movedOut.push(name);
    }
    for (const name of await fs.readdir(source)) {
      await fs.rename(path.join(source, name), path.join(target, name));
      movedIn.push(name);
    }
    await fs.rm(backup, { recursive: true, force: true });
  } catch (error) {
    let restored = true;
    for (const name of movedIn.reverse()) {
      try {
        await fs.rename(path.join(target, name), path.join(source, name));
      } catch {
        restored = false;
      }
    }
    for (const name of movedOut.reverse()) {
      try {
        await fs.rename(path.join(backup, name), path.join(target, name));
      } catch {
        restored = false;
      }
    }
    if (restored) await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function writeHostFiles(dir, files) {
  const staging = tempSiblingPath(dir, 'staging');
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.mkdir(staging, { recursive: true });
    for (const f of files || []) {
      const entry = normalizeWorkspaceEntry(f);
      const dest = path.join(staging, ...entry.name.split('/'));
      if (entry.type === 'dir') {
        await fs.mkdir(dest, { recursive: true });
        continue;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, entry.content);
    }
    await swapDirContents(dir, staging);
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

export function normalizeWorkspaceEntry(file) {
  const name = validateWorkspaceRelPath(file.name || 'untitled');
  if (file.type === 'dir') return { name, type: 'dir' };
  const encoding = file.encoding || (file.binary ? 'base64' : null);
  return { name, type: 'file', content: toFileBytes(file.content, encoding) };
}
