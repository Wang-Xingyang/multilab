import path from 'path';
import { AppError } from '../http/AppError.js';
import { MANIFEST_FILE, pathExists } from './PackageManifest.js';

const INSTALLED_SOURCE_PREFIX = 'pkg-';

export function packageSourceKey(record) {
  const digest = String(record?.digest || '');
  const match = digest.match(/^sha256:([a-fA-F0-9]{64})$/);
  if (!match) {
    throw new AppError('invalid_package_digest', 'Invalid package digest', { statusCode: 400 });
  }
  return `${INSTALLED_SOURCE_PREFIX}${match[1].toLowerCase()}`;
}

export class PackageSourceRegistry {
  constructor({ tutorialsDir, packageLibrary = null, listSummaries = null }) {
    this.tutorialsDir = tutorialsDir;
    this.packageLibrary = packageLibrary;
    this.listSummaries = listSummaries;
  }

  async resolvePackageSource(tutorialKey) {
    const developmentDir = path.join(this.tutorialsDir, tutorialKey);
    if (await pathExists(path.join(developmentDir, MANIFEST_FILE))) {
      return {
        sourceKey: tutorialKey,
        sourceType: 'development',
        packageId: tutorialKey,
        tutorialDir: developmentDir,
        packageFormat: 'multilab',
      };
    }

    const installedSources = await this.listInstalledSources();
    const exactInstalled = installedSources.find(source => source.sourceKey === tutorialKey);
    if (exactInstalled) return exactInstalled;

    const matchingInstalled = installedSources.filter(source => source.packageId === tutorialKey);
    if (matchingInstalled.length === 1) return matchingInstalled[0];
    if (matchingInstalled.length > 1) {
      throw new AppError(
        'ambiguous_package',
        `ambiguous installed package id: ${tutorialKey}`,
        { statusCode: 409 }
      );
    }

    throw new AppError('tutorial_not_found', `tutorial not found: ${tutorialKey}`, { statusCode: 404 });
  }

  async listInstalledSources() {
    if (!this.packageLibrary) return [];
    const records = await this.packageLibrary.listPackages();
    return records
      .filter(record => record?.unpacked_dir && record?.digest)
      .map(record => ({
        sourceKey: packageSourceKey(record),
        sourceType: 'installed',
        packageId: record.id,
        tutorialDir: record.unpacked_dir,
        packageFormat: record.package_format || 'mlab',
        record,
      }));
  }

  async findSourceByPackageIdentity({ id, version, digest, preferredKey = '' }) {
    const packageId = String(id || '');
    const packageVersion = String(version || '0.0.0');
    const packageDigest = String(digest || '');
    if (!packageId || !packageDigest) {
      throw new AppError('invalid_request', 'package id and digest required', { statusCode: 400 });
    }
    const tutorials = await this.listSummaries();
    const sameVersion = tutorials.filter(tutorial => (
      tutorial.package_id === packageId
      && (tutorial.version || '0.0.0') === packageVersion
    ));
    const preferred = preferredKey
      ? sameVersion.find(tutorial => (tutorial.source_key || tutorial.id) === preferredKey)
      : null;
    if (preferred && (
      preferred.package_digest === packageDigest
      || preferred.source_type === 'development'
    )) {
      return preferred;
    }
    return sameVersion.find(tutorial => tutorial.package_digest === packageDigest)
      || sameVersion.find(tutorial => tutorial.source_type === 'development')
      || null;
  }
}
