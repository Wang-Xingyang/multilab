import fs from 'fs';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { AppError } from '../http/AppError.js';

export const ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
export const ARCHIVE_MAX_ENTRY_BYTES = ARCHIVE_MAX_BYTES;
export const ARCHIVE_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

export async function assertArchiveSize(archivePath) {
  let stat;
  try {
    stat = await fs.promises.stat(archivePath);
  } catch {
    // Let the archive reader report missing files with its own error code.
    return;
  }
  if (stat.isFile() && stat.size > ARCHIVE_MAX_BYTES) {
    throw new AppError('upload_too_large', `archive exceeds ${ARCHIVE_MAX_BYTES} bytes`, {
      statusCode: 413,
    });
  }
}

export function safeArchivePath(name, code = 'archive_unsafe_path') {
  if (!name || name.startsWith('/') || name.includes('\\')) {
    throw new AppError(code, `unsafe archive path: ${name}`, { statusCode: 400 });
  }
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new AppError(code, `unsafe archive path: ${name}`, { statusCode: 400 });
  }
  return parts.join('/');
}

export async function readArchiveFiles(archivePath, {
  includeDirectories = false,
  openErrorCode = 'archive_invalid',
  duplicatePathCode = 'archive_duplicate_path',
  unsafePathCode = 'archive_unsafe_path',
  maxEntryBytes = ARCHIVE_MAX_ENTRY_BYTES,
  maxUncompressedBytes = ARCHIVE_MAX_UNCOMPRESSED_BYTES,
} = {}) {
  await assertArchiveSize(archivePath);
  const zipFile = await openZip(archivePath, openErrorCode);
  const files = new Map();
  let expandedBytes = 0;

  try {
    return await new Promise((resolve, reject) => {
      zipFile.readEntry();
      zipFile.on('entry', async entry => {
        try {
          if (/\/$/.test(entry.fileName)) {
            if (includeDirectories) {
              const relPath = safeArchivePath(entry.fileName.replace(/\/+$/, ''), unsafePathCode) + '/';
              if (files.has(relPath)) {
                throw new AppError(duplicatePathCode, `duplicate archive path: ${relPath}`, {
                  statusCode: 400,
                });
              }
              files.set(relPath, Buffer.alloc(0));
            }
            zipFile.readEntry();
            return;
          }
          const relPath = safeArchivePath(entry.fileName, unsafePathCode);
          if (files.has(relPath)) {
            throw new AppError(duplicatePathCode, `duplicate archive path: ${relPath}`, {
              statusCode: 400,
            });
          }
          if (Number.isFinite(entry.uncompressedSize) && entry.uncompressedSize > maxEntryBytes) {
            throw new AppError('upload_too_large', `archive entry exceeds ${maxEntryBytes} bytes: ${relPath}`, {
              statusCode: 413,
            });
          }
          const remaining = maxUncompressedBytes - expandedBytes;
          if (remaining <= 0) {
            throw new AppError('upload_too_large', `archive expands beyond ${maxUncompressedBytes} bytes`, {
              statusCode: 413,
            });
          }
          const content = await readEntry(zipFile, entry, Math.min(maxEntryBytes, remaining));
          expandedBytes += content.length;
          if (expandedBytes > maxUncompressedBytes) {
            throw new AppError('upload_too_large', `archive expands beyond ${maxUncompressedBytes} bytes`, {
              statusCode: 413,
            });
          }
          files.set(relPath, content);
          zipFile.readEntry();
        } catch (e) {
          reject(e);
        }
      });
      zipFile.on('end', () => resolve(files));
      zipFile.on('error', reject);
    });
  } finally {
    zipFile.close();
  }
}

function openZip(archivePath, openErrorCode) {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (err, zipFile) => {
      if (err) reject(new AppError(openErrorCode, err.message, { statusCode: 400 }));
      else resolve(zipFile);
    });
  });
}

function readEntry(zipFile, entry, maxBytes) {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (err, stream) => {
      if (err) {
        reject(err);
        return;
      }
      const chunks = [];
      let size = 0;
      let failed = false;
      const fail = (error) => {
        if (failed) return;
        failed = true;
        stream.destroy();
        reject(error);
      };
      stream.on('data', (chunk) => {
        if (failed) return;
        size += chunk.length;
        if (size > maxBytes) {
          fail(new AppError('upload_too_large', `archive entry exceeds ${maxBytes} bytes`, {
            statusCode: 413,
          }));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => {
        if (!failed) resolve(Buffer.concat(chunks));
      });
      stream.on('error', fail);
    });
  });
}

export async function writeZipArchive(outputPath, files) {
  const entries = Array.from(files.entries())
    .map(([name, content]) => {
      const isDir = String(name).endsWith('/');
      return {
        name: isDir ? `${safeArchivePath(name.replace(/\/+$/, ''))}/` : safeArchivePath(name),
        content: Buffer.isBuffer(content) ? content : Buffer.from(String(content || ''), 'utf8'),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const zipFile = new yazl.ZipFile();
  for (const entry of entries) {
    if (entry.name.endsWith('/')) zipFile.addEmptyDirectory(entry.name);
    else zipFile.addBuffer(entry.content, entry.name);
  }

  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    output.on('close', resolve);
    output.on('error', reject);
    zipFile.outputStream.on('error', reject);
    zipFile.outputStream.pipe(output);
    zipFile.end();
  });
}
