import fs from 'fs/promises';
import path from 'path';
import { validateWorkspaceRelPath } from '../services/PathPolicy.js';

export const WORKSPACE_SUMMARY_MAX_ENTRIES = 200;
export const WORKSPACE_SUMMARY_MAX_DEPTH = 6;

function summarizeEntries(entries, truncated) {
  let fileCount = 0;
  let directoryCount = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.type === 'dir') {
      directoryCount += 1;
    } else if (entry.type === 'file') {
      fileCount += 1;
      totalBytes += Number(entry.size) || 0;
    }
  }
  return {
    file_count: fileCount,
    directory_count: directoryCount,
    total_bytes: totalBytes,
    entries: entries.slice().sort((a, b) => a.path.localeCompare(b.path)),
    truncated: Boolean(truncated),
  };
}

export async function collectHostWorkspaceSummary(root, {
  maxEntries = WORKSPACE_SUMMARY_MAX_ENTRIES,
  maxDepth = WORKSPACE_SUMMARY_MAX_DEPTH,
} = {}) {
  const entries = [];
  let truncated = false;

  async function walk(dir, relative, depth) {
    if (truncated) return;
    const children = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (truncated) return;
      if (child.name === '.' || child.name === '..' || child.isSymbolicLink()) continue;
      const relPath = relative ? `${relative}/${child.name}` : child.name;
      let safeRel;
      try {
        safeRel = validateWorkspaceRelPath(relPath);
      } catch {
        continue;
      }
      if (child.isDirectory()) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        entries.push({ path: safeRel, type: 'dir' });
        if (depth >= maxDepth) {
          truncated = true;
          continue;
        }
        await walk(path.join(dir, child.name), safeRel, depth + 1);
      } else if (child.isFile()) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const stat = await fs.stat(path.join(dir, child.name)).catch(() => null);
        if (!stat) continue;
        entries.push({ path: safeRel, type: 'file', size: stat.size });
      }
    }
  }

  await walk(root, '', 1);
  return summarizeEntries(entries, truncated);
}

export function remoteWorkspaceSummaryCommand(root, {
  maxDepth = WORKSPACE_SUMMARY_MAX_DEPTH,
} = {}) {
  return [
    'find', '-H', root,
    '-maxdepth', String(maxDepth),
    '-mindepth', '1',
    '(', '-type', 'f', '-o', '-type', 'd', ')',
    '-printf', '%y\t%s\t%P\n',
  ];
}

export function parseRemoteWorkspaceSummary(stdout, outputTruncated = false, {
  maxEntries = WORKSPACE_SUMMARY_MAX_ENTRIES,
  maxDepth = WORKSPACE_SUMMARY_MAX_DEPTH,
} = {}) {
  const entries = [];
  let truncated = Boolean(outputTruncated);
  for (const line of String(stdout || '').split('\n')) {
    if (!line) continue;
    const first = line.indexOf('\t');
    const second = first < 0 ? -1 : line.indexOf('\t', first + 1);
    if (first < 0 || second < 0) {
      truncated = true;
      continue;
    }
    const typeChar = line.slice(0, first);
    const rawSize = Number(line.slice(first + 1, second));
    const rawPath = line.slice(second + 1);
    let relPath;
    try {
      relPath = validateWorkspaceRelPath(rawPath);
    } catch {
      truncated = true;
      continue;
    }
    const type = typeChar === 'd' ? 'dir' : (typeChar === 'f' ? 'file' : null);
    if (!type) continue;
    if (type === 'dir' && relPath.split('/').length >= maxDepth) {
      truncated = true;
    }
    if (entries.length >= maxEntries) {
      truncated = true;
      continue;
    }
    if (type === 'file') {
      const size = Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : 0;
      entries.push({ path: relPath, type, size });
    } else {
      entries.push({ path: relPath, type });
    }
  }
  return summarizeEntries(entries, truncated);
}
