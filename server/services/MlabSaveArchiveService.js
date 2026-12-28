import os from 'os';
import path from 'path';
import fsp from 'fs/promises';
import { AppError } from '../http/AppError.js';
import { readArchiveFiles as readArchiveFilesFromIO, writeZipArchive } from './ZipArchiveIO.js';

export class MlabSaveArchiveService {
  constructor({ saveService }) {
    this.saveService = saveService;
  }

  async exportArchive(tutorialKey, outputPath = null) {
    const bundle = await this.saveService.collectSaveBundle(tutorialKey);
    const packageId = bundle.package?.id || 'tutorial';
    const version = bundle.package?.version || '0.0.0';
    const defaultName = `${packageId}-${version}.mlab-save`;

    let resolvedOutput;
    let temporaryDir = null;
    if (outputPath) {
      resolvedOutput = path.resolve(outputPath);
      if (!resolvedOutput.endsWith('.mlab-save')) {
        throw new AppError('save_output_suffix', 'output path must end with .mlab-save', {
          statusCode: 400,
        });
      }
      await fsp.mkdir(path.dirname(resolvedOutput), { recursive: true });
    } else {
      temporaryDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'multilab-save-export-'));
      resolvedOutput = path.join(temporaryDir, defaultName);
    }

    await writeZipArchive(resolvedOutput, bundle.files);
    return {
      path: resolvedOutput,
      filename: path.basename(resolvedOutput),
      temporary_dir: temporaryDir,
      source_key: bundle.source_key,
      package: bundle.package,
      progress: {
        current_step: bundle.metadata.current_step,
        visited: bundle.metadata.visited,
        test_passed: bundle.metadata.test_passed,
        updated_at: bundle.metadata.updated_at,
      },
      files: bundle.files.size,
    };
  }

  async importArchive(archivePath, opts = {}) {
    if (!archivePath) {
      throw new AppError('save_archive_path_required', 'path required', { statusCode: 400 });
    }
    const files = await readArchiveFilesFromIO(path.resolve(archivePath), {
      includeDirectories: true,
      openErrorCode: 'save_archive_invalid',
    });
    const saveJson = files.get('save.json');
    if (!saveJson) {
      throw new AppError(
        'save_archive_missing_manifest',
        'missing save.json at archive root',
        { statusCode: 400 }
      );
    }

    let metadata;
    try {
      metadata = JSON.parse(saveJson.toString('utf8'));
    } catch {
      throw new AppError('save_archive_invalid_manifest', 'invalid save.json', { statusCode: 400 });
    }

    return this.saveService.applySaveBundle({
      metadata,
      files,
      preferredKey: opts.preferredKey || '',
    });
  }
}
