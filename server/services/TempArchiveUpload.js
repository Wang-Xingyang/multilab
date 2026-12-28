import os from 'os';
import path from 'path';
import fs from 'fs/promises';
import { AppError } from '../http/AppError.js';
import { ARCHIVE_MAX_BYTES } from './ZipArchiveIO.js';

export async function withUploadedArchive(buffer, filename, suffix, fn) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('empty_upload', 'empty upload body', { statusCode: 400 });
  }
  if (buffer.length > ARCHIVE_MAX_BYTES) {
    throw new AppError('upload_too_large', `upload exceeds ${ARCHIVE_MAX_BYTES} bytes`, {
      statusCode: 413,
    });
  }

  const safeName = sanitizeUploadFilename(filename, suffix);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-upload-'));
  const tempPath = path.join(tempDir, safeName);
  try {
    await fs.writeFile(tempPath, buffer);
    return await fn(tempPath, safeName);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

export function sanitizeUploadFilename(filename, requiredSuffix) {
  const base = path.basename(String(filename || '')).replace(/[^\w.-]+/g, '_');
  if (!base || base === '.' || base === '..') {
    throw new AppError('invalid_upload_filename', 'invalid upload filename', { statusCode: 400 });
  }
  if (!base.toLowerCase().endsWith(requiredSuffix)) {
    throw new AppError('upload_suffix_mismatch', `filename must end with ${requiredSuffix}`, {
      statusCode: 400,
    });
  }
  return base;
}

export const UPLOAD_LIMIT = ARCHIVE_MAX_BYTES;
