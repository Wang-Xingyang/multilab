import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import { validateSafePath } from './PathPolicy.js';
import { AppError } from '../http/AppError.js';
import {
  defaultSaveMetadata,
  listStepIds,
  normalizeSaveMetadata,
  normalizeStepUi,
  parseSaveArchivePath,
} from './StepSaveRepository.js';
import { dirExists, swapDirContents, writeHostFiles } from './HostSaveFiles.js';
import { fileBytes, toFileBytes } from '../util/fileContent.js';

export class SaveBundleService {
  constructor({
    packageService,
    workspaceService,
    repository,
    decorateProgress,
    session,
    activeStepInvalidator,
  }) {
    this.packageService = packageService;
    this.workspaceService = workspaceService;
    this.repository = repository;
    this.decorateProgress = decorateProgress;
    this.session = session;
    this.activeStepInvalidator = activeStepInvalidator;
  }

  async collectSaveBundle(tutorialKey) {
    this.session.assertNoCommandInProgress();
    validateSafePath(tutorialKey);
    await this.repository.ensureSaveRootDirs();
    const cfg = await this.packageService.loadTutorial(tutorialKey);
    await this.workspaceService.flushLabToHost();
    const metadata = await this.repository.readSaveMetadata(cfg);
    const root = this.repository.packageSaveRoot(cfg);
    const files = new Map();
    files.set('save.json', Buffer.from(JSON.stringify(metadata, null, 2) + '\n', 'utf8'));

    const stepsRoot = path.join(root, 'steps');
    for (const stepId of await listStepIds(stepsRoot)) {
      validateSafePath(stepId);
      const filesDir = path.join(stepsRoot, stepId, 'files');
      if (!(await dirExists(filesDir))) continue;
      const stepFiles = await this.repository.readHostFiles(filesDir);
      for (const file of stepFiles) {
        if (file.type === 'dir') {
          files.set(`steps/${stepId}/files/${file.name}/`, Buffer.alloc(0));
        } else {
          files.set(`steps/${stepId}/files/${file.name}`, fileBytes(file));
        }
      }
      const uiPath = path.join(stepsRoot, stepId, 'ui.json');
      try {
        files.set(`steps/${stepId}/ui.json`, await fs.readFile(uiPath));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }

    return {
      tutorial: tutorialKey,
      source_key: cfg.source_key || tutorialKey,
      package: metadata.package,
      metadata,
      files,
    };
  }

  async applySaveBundle({ metadata, files, preferredKey = '' }) {
    this.session.assertNoCommandInProgress();
    const packageInfo = metadata?.package;
    if (!packageInfo?.id || !packageInfo?.digest) {
      throw new AppError('invalid_save_metadata', 'save.json missing package identity', { statusCode: 400 });
    }

    const match = await this.packageService.findSourceByPackageIdentity({
      id: packageInfo.id,
      version: packageInfo.version || '0.0.0',
      digest: packageInfo.digest,
      preferredKey,
    });
    if (!match) {
      throw new AppError(
        'package_missing',
        `matching package not found: ${packageInfo.id}@${packageInfo.version || '0.0.0'}@${packageInfo.digest}; import the original .mlab first`,
        {
          statusCode: 404,
          package: {
            id: packageInfo.id,
            version: packageInfo.version || '0.0.0',
            digest: packageInfo.digest,
          },
        }
      );
    }

    const cfg = await this.packageService.loadTutorial(match.source_key || match.id);
    const stepFiles = new Map();
    const stepUi = new Map();
    for (const [relPath, content] of files || []) {
      if (relPath === 'save.json') continue;
      const parsed = parseSaveArchivePath(relPath);
      if (!parsed) {
        throw new AppError('unsupported_save_path', `unsupported save archive path: ${relPath}`, { statusCode: 400 });
      }
      if (parsed.kind === 'ui') {
        stepUi.set(parsed.stepId, Buffer.isBuffer(content) ? content.toString('utf8') : String(content || ''));
        continue;
      }
      if (!stepFiles.has(parsed.stepId)) stepFiles.set(parsed.stepId, []);
      stepFiles.get(parsed.stepId).push({
        name: parsed.fileName,
        type: parsed.kind === 'dir' ? 'dir' : 'file',
        content: parsed.kind === 'dir' ? Buffer.alloc(0) : toFileBytes(content),
      });
    }

    const parsedStepUi = new Map();
    for (const [stepId, rawUi] of stepUi) {
      let parsedUi;
      try {
        parsedUi = JSON.parse(rawUi);
      } catch {
        throw new AppError('invalid_save_ui', `invalid ui.json for step ${stepId}`, { statusCode: 400 });
      }
      const step = (cfg.steps || []).find(item => item.id === stepId) || { id: stepId };
      parsedStepUi.set(stepId, normalizeStepUi(parsedUi, step));
    }

    const nextMetadata = {
      ...normalizeSaveMetadata(cfg, metadata),
      package: defaultSaveMetadata(cfg).package,
      updated_at: new Date().toISOString(),
    };
    const stepIds = new Set([...stepFiles.keys(), ...stepUi.keys()]);
    const root = this.repository.packageSaveRoot(cfg);
    const parentDir = path.dirname(root);
    const staging = path.join(
      parentDir,
      `.${path.basename(root)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.import`
    );

    await this.repository.preparePackageSave(cfg);
    await fs.mkdir(parentDir, { recursive: true });
    try {
      await fs.mkdir(path.join(staging, 'steps'), { recursive: true });
      for (const stepId of stepIds) {
        const stepRoot = path.join(staging, 'steps', stepId);
        await writeHostFiles(path.join(stepRoot, 'files'), stepFiles.get(stepId) || []);
        if (!parsedStepUi.has(stepId)) continue;
        await fs.writeFile(
          path.join(stepRoot, 'ui.json'),
          JSON.stringify(parsedStepUi.get(stepId), null, 2) + '\n'
        );
      }
      await fs.writeFile(
        path.join(staging, 'save.json'),
        JSON.stringify(nextMetadata, null, 2) + '\n'
      );
      // Only stop runtimes once the replacement archive is fully staged, so a
      // rejected import leaves the active kernel and preview running.
      await this.activeStepInvalidator.stopRuntimes('save-import');
      await swapDirContents(root, staging);
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }

    // Replacing the host archive invalidates any lab workspace bound to the
    // previous files; the next step load rebinds from the imported archive.
    this.activeStepInvalidator.forgetActiveStep();

    return {
      source_key: cfg.source_key || match.source_key || match.id,
      package: nextMetadata.package,
      digest_mismatch: match.package_digest !== packageInfo.digest,
      progress: await this.decorateProgress(cfg, nextMetadata),
      steps: Array.from(stepIds).sort(),
    };
  }
}
