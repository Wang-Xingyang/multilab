export class SecurityPolicyService {
  constructor({ packageService }) {
    this.packageService = packageService;
  }

  async authorizeCommand({ tutorial }) {
    const { cfg, packageDigest } = await this.packageService.loadTutorialConfig(tutorial);
    const pkg = {
      ...cfg,
      version: cfg.version || '0.0.0',
      schema_version: cfg.schema_version || 0,
      package_digest: packageDigest,
    };
    return {
      package: pkg,
    };
  }
}
