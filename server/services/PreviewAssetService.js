import path from 'path';
import fs from 'fs/promises';
import { AppError } from '../http/AppError.js';
import { validateSafePath, isInsideDir } from './PathPolicy.js';

export const PREVIEW_ASSET_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};
export const MAX_PREVIEW_ASSET_BYTES = 10 * 1024 * 1024;

/** Headers for GET /api/tutorials/:id/preview/:stepId/*. */
export function previewAssetResponseHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': 'sandbox allow-scripts',
    'Access-Control-Allow-Origin': '*',
  };
}

function isUnsafePreviewPath(relPath) {
  const raw = String(relPath || '').trim();
  if (!raw || raw.includes('\0')) return true;
  return path.isAbsolute(raw)
    || raw.startsWith('//')
    || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)
    || raw.split('/').some(part => part === '..');
}

export class PreviewAssetService {
  constructor({ packageService }) {
    this.packageService = packageService;
  }

  async resolve(tutorialKey, stepId, relPath = 'index.html') {
    const step = String(stepId || '').trim();
    if (!step) {
      throw new AppError('invalid_preview_asset_path', 'Invalid preview step id', { statusCode: 400 });
    }
    validateSafePath(step);
    const raw = String(relPath || 'index.html').trim().replace(/\\/g, '/');
    if (isUnsafePreviewPath(raw)) {
      throw new AppError('invalid_preview_asset_path', 'Invalid preview asset path', { statusCode: 400 });
    }

    const source = await this.packageService.resolvePackageSource(tutorialKey);
    const tutorialDir = path.resolve(source.tutorialDir);
    const previewRoot = path.join(tutorialDir, 'steps', step, 'preview');
    const absPath = path.resolve(previewRoot, raw);
    if (!isInsideDir(previewRoot, absPath)) {
      throw new AppError('preview_asset_escapes', 'Preview asset path escapes step preview directory', { statusCode: 403 });
    }

    let st;
    try {
      st = await fs.stat(absPath);
    } catch {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }
    if (!st.isFile()) {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }

    const ext = path.extname(absPath).toLowerCase();
    const contentType = PREVIEW_ASSET_MIME[ext];
    if (!contentType) {
      throw new AppError('preview_asset_unsupported', 'Unsupported preview asset type', { statusCode: 415 });
    }
    if (st.size > MAX_PREVIEW_ASSET_BYTES) {
      throw new AppError('preview_asset_too_large', 'Preview asset too large', { statusCode: 413 });
    }

    let realPath;
    let realRoot;
    try {
      realPath = await fs.realpath(absPath);
      realRoot = await fs.realpath(previewRoot);
    } catch {
      throw new AppError('preview_asset_missing', 'Preview asset not found', { statusCode: 404 });
    }
    if (!isInsideDir(realRoot, realPath)) {
      throw new AppError('preview_asset_escapes', 'Preview asset path escapes step preview directory', { statusCode: 403 });
    }

    return {
      absPath: realPath,
      contentType,
      bytes: st.size,
      relPath: path.relative(tutorialDir, absPath).split(path.sep).join('/'),
    };
  }
}
