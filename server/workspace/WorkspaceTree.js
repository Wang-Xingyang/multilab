import crypto from 'crypto';
import path from 'path';
import { fileBytes, toFileBytes } from '../util/fileContent.js';

export function workspaceFileHash(content) {
  return crypto.createHash('sha256').update(toFileBytes(content)).digest('hex');
}

export function workspaceSignatureFromFiles(files, { maxDepth = 6 } = {}) {
  const lines = new Map();
  const add = (type, rel, hash = '') => {
    if (!rel) return;
    if (rel.split('/').length > maxDepth) return;
    lines.set(rel, type === 'f' ? `f\t${rel}\t${hash}` : `d\t${rel}`);
  };
  for (const file of files || []) {
    if (!file?.name) continue;
    const rel = String(file.name).replace(/^\/+/, '');
    if (!rel) continue;
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const parent = parts.slice(0, i).join('/');
      if (parent.split('/').length > maxDepth) break;
      if (!lines.has(parent)) add('d', parent);
    }
    if (file.type === 'dir') add('d', rel);
    else add('f', rel, workspaceFileHash(fileBytes(file)));
  }
  return [...lines.values()].sort().join('\n');
}

export function parseFindTreeOutput(stdout, dir, validatePath) {
  const entries = [];
  for (const line of String(stdout || '').trim().split('\n').filter(Boolean)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const kind = line.slice(0, tab);
    const rel = line.slice(tab + 1);
    if (!rel || rel.includes('\0') || rel.split('/').some(part => part === '..')) continue;
    const abs = path.posix.join(dir, rel);
    validatePath(abs);
    entries.push({
      name: path.posix.basename(rel),
      path: abs,
      relative: rel,
      type: kind === 'd' ? 'dir' : 'file',
    });
  }
  return entries;
}

export function sortWorkspaceTreeEntries(entries) {
  const dirRels = new Set(entries.filter(entry => entry.type === 'dir').map(entry => entry.relative));
  entries.sort((a, b) => {
    const pa = a.relative.split('/');
    const pb = b.relative.split('/');
    const len = Math.min(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      if (pa[i] !== pb[i]) {
        const aIsDir = dirRels.has(pa.slice(0, i + 1).join('/'));
        const bIsDir = dirRels.has(pb.slice(0, i + 1).join('/'));
        if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
        return pa[i].localeCompare(pb[i]);
      }
    }
    return pa.length - pb.length;
  });
  return entries;
}

function parseSignatureLine(line) {
  const first = line.indexOf('\t');
  const type = first >= 0 ? line.slice(0, first) : '';
  const rest = first >= 0 ? line.slice(first + 1) : line;
  const second = rest.indexOf('\t');
  return {
    type,
    rel: second >= 0 ? rest.slice(0, second) : rest,
    line,
  };
}

export function diffWorkspaceSignatures(previous, next, { maxPaths = 200 } = {}) {
  const prevLines = String(previous ?? '').split('\n').filter(Boolean);
  const nextLines = String(next ?? '').split('\n').filter(Boolean);
  const prevByRel = new Map();
  const nextByRel = new Map();
  for (const line of prevLines) {
    const parsed = parseSignatureLine(line);
    prevByRel.set(parsed.rel, parsed);
  }
  for (const line of nextLines) {
    const parsed = parseSignatureLine(line);
    nextByRel.set(parsed.rel, parsed);
  }
  const added = [];
  const removed = [];
  const changed = [];
  let truncated = false;
  for (const parsed of nextByRel.values()) {
    const prev = prevByRel.get(parsed.rel);
    if (prev && prev.line === parsed.line) continue;
    if (prev && prev.type === parsed.type) continue;
    if (added.length >= maxPaths) {
      truncated = true;
      break;
    }
    added.push(parsed.rel);
  }
  for (const parsed of prevByRel.values()) {
    const nextEntry = nextByRel.get(parsed.rel);
    if (nextEntry && nextEntry.line === parsed.line) continue;
    if (nextEntry && nextEntry.type === parsed.type) continue;
    if (removed.length >= maxPaths) {
      truncated = true;
      break;
    }
    removed.push(parsed.rel);
  }
  for (const parsed of nextByRel.values()) {
    const prev = prevByRel.get(parsed.rel);
    if (!prev || prev.type !== parsed.type || prev.line === parsed.line) continue;
    if (changed.length >= maxPaths) {
      truncated = true;
      break;
    }
    changed.push(parsed.rel);
  }
  return { added, removed, changed, truncated };
}
