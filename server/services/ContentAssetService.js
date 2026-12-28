import path from 'path';
import fs from 'fs/promises';
import { AppError } from '../http/AppError.js';
import { validateSafePath, isInsideDir } from './PathPolicy.js';

export const CONTENT_ASSET_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};
export const MAX_CONTENT_ASSET_BYTES = 5 * 1024 * 1024;

/** Headers for GET /api/tutorials/:id/assets. */
export function contentAssetResponseHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
}

function isContentAssetUrl(relPath) {
  const raw = String(relPath || '').trim();
  return !raw || raw.includes('\0') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('//');
}

export class ContentAssetService {
  constructor({ packageService }) {
    this.packageService = packageService;
  }

  async resolve(tutorialKey, relPath, { stepId } = {}) {
    const raw = String(relPath || '').trim().replace(/\\/g, '/');
    if (isContentAssetUrl(raw) || path.isAbsolute(raw)) {
      throw new AppError('invalid_content_asset_path', 'Invalid content asset path', { statusCode: 400 });
    }

    const source = await this.packageService.resolvePackageSource(tutorialKey);
    const tutorialDir = source.tutorialDir;
    const bases = [];
    if (stepId) {
      validateSafePath(stepId);
      bases.push(path.join(tutorialDir, 'steps', stepId));
    }
    bases.push(tutorialDir);

    let lastDeniedType = false;
    for (const base of bases) {
      const absPath = path.resolve(base, raw);
      if (!isInsideDir(tutorialDir, absPath)) {
        throw new AppError('content_asset_escapes', 'Content asset path escapes package directory', { statusCode: 403 });
      }
      let st;
      try {
        st = await fs.stat(absPath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const ext = path.extname(absPath).toLowerCase();
      const contentType = CONTENT_ASSET_MIME[ext];
      if (!contentType) {
        lastDeniedType = true;
        continue;
      }
      if (st.size > MAX_CONTENT_ASSET_BYTES) {
        throw new AppError('content_asset_too_large', 'Content asset too large', { statusCode: 413 });
      }
      return {
        absPath,
        contentType,
        bytes: st.size,
        relPath: path.relative(tutorialDir, absPath).split(path.sep).join('/'),
      };
    }

    if (lastDeniedType) {
      throw new AppError('content_asset_unsupported', 'Unsupported content asset type', { statusCode: 415 });
    }
    throw new AppError('content_asset_missing', 'Content asset not found', { statusCode: 404 });
  }
}
