import fs from 'fs/promises';
import { PackageManifestService, computePackageDigest } from './PackageManifest.js';
import { PackageSourceRegistry, packageSourceKey } from './PackageSourceRegistry.js';
import {
  CONTENT_ASSET_MIME,
  MAX_CONTENT_ASSET_BYTES,
  contentAssetResponseHeaders,
  ContentAssetService,
} from './ContentAssetService.js';
import { PreviewAssetService } from './PreviewAssetService.js';
import { CommandScriptService } from './CommandScriptService.js';

export { stepNeedsEdit, stepHasTest, stepAllowsReadOnlyCommand } from '../../shared/step-state-machine.js';
export { LANG_BY_EXT } from '../../shared/language.js';
export {
  validateId,
  validateSafePath,
  validateFileName,
  validateWorkspaceRelPath,
  validatePackageRelativePath,
  resolvePackagePath,
  isInsideDir,
} from './PathPolicy.js';
export { stepInheritMode, stepChain, findStep, computePackageDigest } from './PackageManifest.js';
export { packageSourceKey } from './PackageSourceRegistry.js';
export {
  CONTENT_ASSET_MIME,
  MAX_CONTENT_ASSET_BYTES,
  contentAssetResponseHeaders,
} from './ContentAssetService.js';
export {
  PREVIEW_ASSET_MIME,
  MAX_PREVIEW_ASSET_BYTES,
  previewAssetResponseHeaders,
} from './PreviewAssetService.js';

export class PackageService {
  constructor({ tutorialsDir, packageLibrary = null }) {
    this.tutorialsDir = tutorialsDir;
    this.packageLibrary = packageLibrary;
    this.sources = new PackageSourceRegistry({
      tutorialsDir,
      packageLibrary,
      listSummaries: () => this.listTutorialSummaries(),
    });
    this.manifest = new PackageManifestService();
    this.contentAssets = new ContentAssetService({ packageService: this });
    this.previewAssets = new PreviewAssetService({ packageService: this });
    this.commandScripts = new CommandScriptService({ packageService: this });
  }

  async listTutorialSummaries() {
    const tutorials = [];
    const entries = await fs.readdir(this.tutorialsDir, { withFileTypes: true }).catch(e => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const { cfg, source, packageFormat, sourceFile, packageDigest } = await this.loadTutorialConfig(entry.name);
        tutorials.push({
          id: source.sourceKey,
          source_key: source.sourceKey,
          source_type: source.sourceType,
          package_id: cfg.id,
          locale: cfg.locale || '',
          title: cfg.title,
          description: cfg.description,
          language: cfg.language,
          version: cfg.version || '0.0.0',
          package_digest: packageDigest,
          schema_version: cfg.schema_version || 0,
          package_format: packageFormat,
          source_file: sourceFile,
          steps: (cfg.steps || []).length,
        });
      } catch {
        // Keep listing tolerant: invalid package directories are skipped.
      }
    }
    for (const source of await this.listInstalledSources()) {
      try {
        const { cfg, packageFormat, sourceFile, packageDigest } = await this.loadTutorialConfig(source.sourceKey);
        tutorials.push({
          id: source.sourceKey,
          source_key: source.sourceKey,
          source_type: source.sourceType,
          package_id: cfg.id,
          locale: cfg.locale || '',
          title: cfg.title,
          description: cfg.description,
          language: cfg.language,
          version: cfg.version || '0.0.0',
          package_digest: packageDigest,
          schema_version: cfg.schema_version || 0,
          package_format: packageFormat,
          source_file: sourceFile,
          steps: (cfg.steps || []).length,
        });
      } catch {
        // Keep listing tolerant: invalid installed packages are skipped.
      }
    }
    return tutorials;
  }

  async loadTutorialConfig(tutorialKey) {
    const source = await this.resolvePackageSource(tutorialKey);
    return this.manifest.loadConfig(tutorialKey, source);
  }

  async loadTutorial(tutorialKey) {
    const source = await this.resolvePackageSource(tutorialKey);
    return this.manifest.loadTutorial(tutorialKey, source);
  }

  async resolveContentAsset(tutorialKey, relPath, { stepId } = {}) {
    return this.contentAssets.resolve(tutorialKey, relPath, { stepId });
  }

  async resolvePreviewAsset(tutorialKey, stepId, relPath) {
    return this.previewAssets.resolve(tutorialKey, stepId, relPath);
  }

  async getStepCommandScript(tutorialKey, stepId, commandIdOrType) {
    return this.commandScripts.getStepCommandScript(tutorialKey, stepId, commandIdOrType);
  }

  async resolvePackageSource(tutorialKey) {
    return this.sources.resolvePackageSource(tutorialKey);
  }

  async listInstalledSources() {
    return this.sources.listInstalledSources();
  }

  async findSourceByPackageIdentity(identity) {
    return this.sources.findSourceByPackageIdentity(identity);
  }
}
