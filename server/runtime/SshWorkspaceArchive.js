import { Header, Parser, Pax } from 'tar';
import { AppError } from '../http/AppError.js';
import { shQuote } from '../util/shell.js';
import { sshExecStream } from './SshTransport.js';

export const SSH_WORKSPACE_ARCHIVE_MAX_BYTES = 256 * 1024 * 1024;
export const SSH_WORKSPACE_EXTRACTED_MAX_BYTES = 256 * 1024 * 1024;
export const SSH_WORKSPACE_MAX_ENTRIES = 10000;

const FILE_ENTRY_TYPES = new Set(['File', 'OldFile', 'ContiguousFile']);
const SKIPPED_ENTRY_TYPES = new Set([
  'SymbolicLink',
  'CharacterDevice',
  'BlockDevice',
  'FIFO',
]);

export function tarWorkspaceCommand(workspaceLink) {
  return `tar -C ${shQuote(workspaceLink)} -cf - .`;
}

export function normalizeTarEntryPath(rawPath) {
  const raw = String(rawPath || '');
  if (!raw || raw.includes('\0') || raw.startsWith('/')) {
    throw new AppError(
      'ssh_workspace_archive_invalid',
      'remote workspace archive contains an invalid path',
      { statusCode: 500 }
    );
  }
  let rel = raw;
  while (rel.startsWith('./')) rel = rel.slice(2);
  rel = rel.replace(/\/+$/, '');
  if (!rel || rel === '.') return '';
  const parts = rel.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new AppError(
      'ssh_workspace_archive_invalid',
      `remote workspace archive contains an unsafe path: ${raw}`,
      { statusCode: 500 }
    );
  }
  return parts.join('/');
}

function tooLarge(message) {
  return new AppError('ssh_workspace_too_large', message, { statusCode: 500 });
}

export class WorkspaceTarCollector {
  constructor({
    maxExtractedBytes = SSH_WORKSPACE_EXTRACTED_MAX_BYTES,
    maxEntries = SSH_WORKSPACE_MAX_ENTRIES,
  } = {}) {
    const extractedLimit = Number(maxExtractedBytes);
    const entryLimit = Number(maxEntries);
    this.maxExtractedBytes = Number.isFinite(extractedLimit) && extractedLimit > 0
      ? extractedLimit
      : Infinity;
    this.maxEntries = Number.isFinite(entryLimit) && entryLimit > 0
      ? entryLimit
      : Infinity;
    this.entries = [];
    this.names = new Set();
    this.entryCount = 0;
    this.extractedBytes = 0;
    this.error = null;
    this.finished = false;
    this.parser = new Parser({
      strict: true,
      onReadEntry: entry => this.#handleEntry(entry),
    });
    this.parser.on('error', error => this.#recordError(error));
  }

  #recordError(error) {
    if (this.error) return;
    this.error = error instanceof Error ? error : new Error(String(error));
  }

  #addEntry(name, entry) {
    if (this.names.has(name)) {
      this.#recordError(new AppError(
        'ssh_workspace_archive_invalid',
        `remote workspace archive contains a duplicate entry: ${name}`,
        { statusCode: 500 }
      ));
      return;
    }
    this.names.add(name);
    this.entries.push(entry);
  }

  #handleEntry(entry) {
    try {
      if (this.error) {
        entry.resume();
        return;
      }
      this.entryCount += 1;
      if (this.entryCount > this.maxEntries) {
        throw tooLarge(`remote workspace exceeds ${this.maxEntries} archive entries`);
      }
      if (entry.meta) {
        entry.resume();
        return;
      }
      const rel = normalizeTarEntryPath(entry.path);
      if (entry.type === 'Directory') {
        entry.resume();
        if (rel) this.#addEntry(rel, { name: rel, type: 'dir' });
        return;
      }
      if (SKIPPED_ENTRY_TYPES.has(entry.type)) {
        entry.resume();
        return;
      }
      if (!FILE_ENTRY_TYPES.has(entry.type)) {
        throw new AppError(
          'ssh_workspace_archive_unsupported',
          `remote workspace archive contains unsupported entry type: ${entry.type}`,
          { statusCode: 500 }
        );
      }
      if (!rel) {
        throw new AppError(
          'ssh_workspace_archive_invalid',
          'remote workspace archive contains an empty file path',
          { statusCode: 500 }
        );
      }
      const chunks = [];
      entry.on('data', (chunk) => {
        if (this.error) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.extractedBytes += buffer.length;
        if (this.extractedBytes > this.maxExtractedBytes) {
          this.#recordError(tooLarge(
            `remote workspace exceeds ${this.maxExtractedBytes} bytes`
          ));
          return;
        }
        chunks.push(buffer);
      });
      entry.on('error', error => this.#recordError(error));
      entry.on('end', () => {
        if (this.error) return;
        this.#addEntry(rel, {
          name: rel,
          type: 'file',
          content: Buffer.concat(chunks),
        });
      });
      entry.resume();
    } catch (error) {
      this.#recordError(error);
      try { entry.resume(); } catch { /* entry already ended */ }
    }
  }

  write(chunk) {
    if (this.error) throw this.error;
    try {
      this.parser.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    } catch (error) {
      this.#recordError(error);
    }
    if (this.error) throw this.error;
  }

  async finish() {
    if (this.error) throw this.error;
    if (this.parser.readableEnded || this.finished) return this.entries;
    this.finished = true;
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        this.parser.off('error', onParserError);
        this.parser.off('end', onEnd);
      };
      const onParserError = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(this.error || error);
      };
      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.error) reject(this.error);
        else resolve(this.entries);
      };
      this.parser.once('error', onParserError);
      this.parser.once('end', onEnd);
      try {
        this.parser.end();
      } catch (error) {
        this.#recordError(error);
        onParserError(error);
      }
    });
  }

  abort(error = null) {
    if (error) this.#recordError(error);
    else if (!this.error) this.#recordError(new Error('workspace archive aborted'));
    try { this.parser.abort(this.error); } catch { /* persistent error listener handles it */ }
  }
}

export async function readSshWorkspaceTar(client, workspaceLink, {
  maxArchiveBytes = SSH_WORKSPACE_ARCHIVE_MAX_BYTES,
  maxExtractedBytes = SSH_WORKSPACE_EXTRACTED_MAX_BYTES,
  maxEntries = SSH_WORKSPACE_MAX_ENTRIES,
} = {}) {
  const collector = new WorkspaceTarCollector({ maxExtractedBytes, maxEntries });
  let result;
  try {
    result = await sshExecStream(client, tarWorkspaceCommand(workspaceLink), {
      maxOutputBytes: maxArchiveBytes,
      onStdout: chunk => collector.write(chunk),
    });
  } catch (error) {
    collector.abort(error);
    if (error?.code === 'ssh_output_too_large') {
      throw tooLarge(`remote workspace archive exceeds ${maxArchiveBytes} bytes`);
    }
    throw error;
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() ? `: ${result.stderr.trim()}` : '';
    const error = new AppError(
      'ssh_workspace_archive_failed',
      `remote workspace archive failed (exit ${result.exitCode ?? 'unknown'})${detail}`,
      { statusCode: 502 }
    );
    collector.abort(error);
    throw error;
  }
  try {
    return await collector.finish();
  } catch (error) {
    collector.abort(error);
    throw error;
  }
}

const TAR_BLOCK = 512;
const TAR_FILE_MODE = 0o644;
const TAR_DIR_MODE = 0o755;

function tarEntryHeader(name, { dir, size, mtime }) {
  const entryPath = dir ? `${name}/` : name;
  const header = new Header({
    path: entryPath,
    type: dir ? 'Directory' : 'File',
    mode: dir ? TAR_DIR_MODE : TAR_FILE_MODE,
    uid: 0,
    gid: 0,
    size,
    mtime,
  });
  const needsPax = header.encode();
  return needsPax
    ? [new Pax({ path: entryPath, mtime }).encode(), header.block]
    : [header.block];
}

/**
 * Build an uncompressed tar archive from validated workspace entries
 * (`{ name, type: 'dir' }` or `{ name, type: 'file', content: Buffer }`).
 * Parent directories are emitted explicitly so extractors that do not create
 * them implicitly still work.
 */
export function buildWorkspaceTar(entries, { mtime = new Date() } = {}) {
  const chunks = [];
  const dirs = new Set();
  const addDir = (name) => {
    if (!name || dirs.has(name)) return;
    const slash = name.lastIndexOf('/');
    if (slash > 0) addDir(name.slice(0, slash));
    dirs.add(name);
    chunks.push(...tarEntryHeader(name, { dir: true, size: 0, mtime }));
  };
  for (const entry of entries || []) {
    if (entry.type === 'dir') {
      addDir(entry.name);
      continue;
    }
    const slash = entry.name.lastIndexOf('/');
    if (slash > 0) addDir(entry.name.slice(0, slash));
    const content = entry.content;
    chunks.push(...tarEntryHeader(entry.name, { dir: false, size: content.length, mtime }));
    if (content.length) {
      chunks.push(content);
      const padding = (TAR_BLOCK - (content.length % TAR_BLOCK)) % TAR_BLOCK;
      if (padding) chunks.push(Buffer.alloc(padding));
    }
  }
  chunks.push(Buffer.alloc(TAR_BLOCK * 2));
  return Buffer.concat(chunks);
}

/**
 * Receive the whole archive before touching the workspace, so a dropped
 * connection or a missing `tar` leaves the current files in place.
 * `-o` keeps extracted files owned by the SSH user even when it is root, and
 * `-m` stamps them with the remote time, as an SFTP write would.
 */
export function tarWorkspaceWriteCommand(workspaceLink, { bytes, clear = true }) {
  const root = shQuote(workspaceLink);
  const script = [
    'command -v tar >/dev/null 2>&1 || exit 127',
    ...(bytes > 0 ? [
      'archive=$(mktemp) || exit 1',
      `trap 'rm -f "$archive"' EXIT`,
      'cat > "$archive" || exit 1',
      `[ "$(wc -c < "$archive")" -eq ${bytes} ] || { echo 'incomplete workspace archive' >&2; exit 1; }`,
    ] : []),
    ...(clear ? [`find -H ${root} -mindepth 1 -maxdepth 1 -exec rm -rf {} + || exit 1`] : []),
    ...(bytes > 0 ? [`tar -C ${root} -xomf "$archive" || exit 1`] : []),
  ].join('\n');
  return `bash -c ${shQuote(script)}`;
}

export async function writeSshWorkspaceTar(client, workspaceLink, entries, { clear = true } = {}) {
  const archive = entries.length ? buildWorkspaceTar(entries) : Buffer.alloc(0);
  if (!archive.length && !clear) return;
  const result = await sshExecStream(
    client,
    tarWorkspaceWriteCommand(workspaceLink, { bytes: archive.length, clear }),
    { input: archive }
  );
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() ? `: ${result.stderr.trim()}` : '';
    throw new AppError(
      'ssh_workspace_archive_failed',
      `remote workspace write failed (exit ${result.exitCode ?? 'unknown'})${detail}`,
      { statusCode: 502 }
    );
  }
}
