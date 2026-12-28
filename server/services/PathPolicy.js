import path from 'path';
import { AppError } from '../http/AppError.js';

export function validateId(id) {
  if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(id)) {
    throw new AppError('invalid_identifier', 'Invalid identifier', { statusCode: 400 });
  }
}

export function validateSafePath(id) {
  validateId(id);
  if (id.includes('..') || id.includes('/') || id.includes('\\')) {
    throw new AppError('invalid_path', 'Invalid path', { statusCode: 400 });
  }
  return id;
}

export function validateFileName(name) {
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new AppError('invalid_file_name', 'Invalid file name', { statusCode: 400 });
  }
  return name;
}

export function validateWorkspaceRelPath(relPath) {
  const raw = String(relPath || '');
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.includes('\0')) {
    throw new AppError('invalid_workspace_path', 'Invalid workspace path', { statusCode: 400 });
  }
  const parts = raw.split('/');
  if (parts.length > 8 || parts.some(part => !part || part === '.' || part === '..')) {
    throw new AppError('invalid_workspace_path', 'Invalid workspace path', { statusCode: 400 });
  }
  for (const part of parts) validateFileName(part);
  return parts.join('/');
}

export function validatePackageRelativePath(relPath) {
  if (!relPath || path.isAbsolute(relPath)) {
    throw new AppError('invalid_package_path', 'Invalid package path', { statusCode: 400 });
  }
  const normalized = path.normalize(relPath);
  if (normalized.startsWith('..') || normalized.includes(`..${path.sep}`)) {
    throw new AppError('invalid_package_path', 'Invalid package path', { statusCode: 400 });
  }
  return normalized;
}

export function isInsideDir(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolvePackagePath(tutorialDir, relPath) {
  const safeRel = validatePackageRelativePath(relPath);
  const resolved = path.resolve(tutorialDir, safeRel);
  if (!isInsideDir(tutorialDir, resolved)) {
    throw new AppError('package_path_escapes', 'Package path escapes tutorial directory', { statusCode: 403 });
  }
  return resolved;
}
