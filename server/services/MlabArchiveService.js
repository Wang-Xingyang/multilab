import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import crypto from 'crypto';
import { AppError } from '../http/AppError.js';
import { readArchiveFiles as readArchiveFilesFromIO } from './ZipArchiveIO.js';
import { isNotebookPath, canonicalNotebookForHash } from '../../shared/notebook.js';
import { isBinaryBuffer } from '../util/fileContent.js';

export class MlabArchiveService {
  async inspectArchive(packagePath) {
    const files = await readArchiveFiles(packagePath);
    const manifestBuffer = files.get('multilab.json');
    if (!manifestBuffer) {
      throw new AppError('archive_missing_manifest', 'missing multilab.json at package root', {
        statusCode: 400,
      });
    }
    const manifest = parseManifest(manifestBuffer, 'archive_invalid_manifest');
    const digest = computeDigest(files);
    return {
      id: manifest.id,
      version: manifest.version || '0.0.0',
      digest,
      files: files.size,
      manifest,
    };
  }

  async unpackArchive(packagePath, outputDir) {
    const files = await readArchiveFiles(packagePath);
    if (!files.has('multilab.json')) {
      throw new AppError('archive_missing_manifest', 'missing multilab.json at package root', {
        statusCode: 400,
      });
    }
    const resolvedOutput = path.resolve(outputDir);
    if (await pathExists(resolvedOutput)) {
      throw new AppError(
        'archive_output_exists',
        `output directory already exists: ${resolvedOutput}`,
        { statusCode: 409 }
      );
    }

    await fs.mkdir(path.dirname(resolvedOutput), { recursive: true });
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-unpack-'));
    try {
      for (const [relPath, content] of files) {
        const target = path.resolve(tempDir, relPath);
        if (target !== tempDir && !target.startsWith(tempDir + path.sep)) {
          throw new AppError('archive_unsafe_path', `unsafe archive path: ${relPath}`, {
            statusCode: 400,
          });
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
      }
      await fs.rename(tempDir, resolvedOutput);
    } catch (e) {
      await fs.rm(tempDir, { recursive: true, force: true });
      throw e;
    }

    const manifest = parseManifest(files.get('multilab.json'), 'archive_invalid_manifest');
    return {
      output: resolvedOutput,
      id: manifest.id,
      version: manifest.version || '0.0.0',
      digest: computeDigest(files),
      files: files.size,
    };
  }
}

async function readArchiveFiles(packagePath) {
  return readArchiveFilesFromIO(path.resolve(packagePath), {
    includeDirectories: false,
    openErrorCode: 'archive_invalid',
  });
}

function parseManifest(manifestBuffer, errorCode) {
  let manifest;
  try {
    manifest = JSON.parse(manifestBuffer.toString('utf8'));
  } catch {
    throw new AppError(errorCode, 'invalid manifest json', { statusCode: 400 });
  }
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    typeof manifest.id !== 'string' ||
    !manifest.id.trim()
  ) {
    throw new AppError(errorCode, 'manifest missing package id', { statusCode: 400 });
  }
  return manifest;
}

function computeDigest(files) {
  const hash = crypto.createHash('sha256');
  for (const relPath of Array.from(files.keys()).sort()) {
    const raw = files.get(relPath);
    const content = isNotebookPath(relPath) && !isBinaryBuffer(raw)
      ? Buffer.from(canonicalNotebookForHash(raw.toString('utf8')), 'utf8')
      : raw;
    hash.update('file\0');
    hash.update(relPath);
    hash.update('\0');
    hash.update(String(content.length));
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

