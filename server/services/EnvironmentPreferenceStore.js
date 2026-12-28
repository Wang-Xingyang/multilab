import path from 'path';
import fs from 'fs/promises';

export const ENVIRONMENT_KINDS = Object.freeze({
  LOCAL: 'local',
  SSH: 'ssh',
});

function normalizeKind(raw) {
  const kind = raw?.kind;
  return kind === ENVIRONMENT_KINDS.LOCAL || kind === ENVIRONMENT_KINDS.SSH ? kind : null;
}

/**
 * Persisted user choice of lab environment. Missing/invalid file means the
 * player starts offline in first-run mode and does not create any workspace
 * until the learner explicitly chooses local or SSH.
 */
export class EnvironmentPreferenceStore {
  constructor({ runtimeStateDir }) {
    this.storePath = path.join(runtimeStateDir, 'environment.json');
  }

  async read() {
    try {
      const raw = JSON.parse(await fs.readFile(this.storePath, 'utf8'));
      return { kind: normalizeKind(raw) };
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        return { kind: null };
      }
      throw error;
    }
  }

  async write(kind) {
    const normalized = kind === ENVIRONMENT_KINDS.LOCAL || kind === ENVIRONMENT_KINDS.SSH
      ? kind
      : null;
    if (!normalized) {
      await fs.rm(this.storePath, { force: true });
      return { kind: null };
    }
    await fs.mkdir(path.dirname(this.storePath), { recursive: true });
    await fs.writeFile(
      this.storePath,
      `${JSON.stringify({ kind: normalized }, null, 2)}\n`,
      'utf8'
    );
    return { kind: normalized };
  }

  async clear() {
    return this.write(null);
  }
}
