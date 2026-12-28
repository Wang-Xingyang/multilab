import path from 'path';
import { AppError } from '../http/AppError.js';

export const PREVIEW_OUTPUT_ENV = 'MULTILAB_PREVIEW_DIR';
export const PREVIEW_OUTPUT_ENTRY = 'index.html';

/**
 * Validate a path relative to the generated preview sidecar directory.
 * Rejects absolute paths, URL-like schemes, NUL bytes, empty/dot segments,
 * backslash-normalized traversal, and `..` segments before any filesystem IO.
 */
export function normalizePreviewOutputRelPath(relPath = PREVIEW_OUTPUT_ENTRY) {
  const raw = String(relPath || PREVIEW_OUTPUT_ENTRY).trim().replace(/\\/g, '/');
  if (
    !raw
    || raw.includes('\0')
    || path.posix.isAbsolute(raw)
    || raw.startsWith('//')
    || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)
    || raw.split('/').some(part => !part || part === '.' || part === '..')
  ) {
    throw new AppError('invalid_preview_asset_path', 'Invalid preview asset path', { statusCode: 400 });
  }
  return raw;
}

export function previewOutputStatHelpers(stat) {
  const isSymbolicLink = typeof stat?.isSymbolicLink === 'function'
    ? stat.isSymbolicLink()
    : Boolean(stat?.mode && (Number(stat.mode) & 0o170000) === 0o120000);
  const isDirectory = typeof stat?.isDirectory === 'function'
    ? stat.isDirectory()
    : Boolean(stat?.mode && (Number(stat.mode) & 0o170000) === 0o040000);
  const isFile = typeof stat?.isFile === 'function'
    ? stat.isFile()
    : Boolean(stat?.mode && (Number(stat.mode) & 0o170000) === 0o100000);
  return {
    isSymbolicLink: Boolean(isSymbolicLink),
    isDirectory: Boolean(isDirectory),
    isFile: Boolean(isFile),
    size: Number(stat?.size) || 0,
  };
}

export function assertPreviewOutputSize(size, maxBytes) {
  const limit = Number(maxBytes);
  if (Number.isFinite(limit) && limit > 0 && Number(size) > limit) {
    throw new AppError('preview_asset_too_large', 'Preview asset too large', { statusCode: 413 });
  }
}
