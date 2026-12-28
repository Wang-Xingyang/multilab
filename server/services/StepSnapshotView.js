import { AppError } from '../http/AppError.js';
import { validateSafePath, validateWorkspaceRelPath } from './PathPolicy.js';
import { sortWorkspaceTreeEntries } from '../workspace/WorkspaceTree.js';
import {
  dirExists,
  readHostFiles,
  withFileVersions,
  fileContentVersion,
} from './HostSaveFiles.js';
import { isBinaryFile, presentFileContent } from '../util/fileContent.js';

/**
 * Read-only views over the active step's host save snapshot: snapshot source,
 * directory/tree listing, single-file read, and version checks.
 */
export class StepSnapshotView {
  constructor({
    session,
    workspaceService,
    repository,
    archives,
  }) {
    this.session = session;
    this.workspaceService = workspaceService;
    this.repository = repository;
    this.archives = archives;
  }

  async activeStepSnapshot() {
    const active = this.session.activeStep;
    if (!active) return null;
    if (!active.editable) return withFileVersions(this.archives.cloneFiles(active.step.files));
    const dest = this.repository.saveDir(active.cfg, active.step.id);
    if (await dirExists(dest)) {
      return withFileVersions(await readHostFiles(dest));
    }
    return withFileVersions(this.archives.cloneFiles(active.step.files));
  }

  // Workspace views are reads of the host save archive. If the lab holds
  // unflushed changes, sync them first with one full readFiles snapshot
  // instead of fetching a separate remote tree or file.
  async #prepareHostSnapshot() {
    const active = this.session.activeStep;
    if (!active) {
      throw new AppError('lab_unconfigured', 'Lab is not connected; connect SSH in Diagnostics', {
        statusCode: 503,
      });
    }
    const scope = {
      tutorialId: active.tutorialKey,
      stepId: active.stepId,
      generation: active.generation,
    };
    if (!this.workspaceService.isLabDirty(scope)) return;
    await this.workspaceService.waitForLabFlush(scope);
    if (this.workspaceService.isLabDirty(scope) && !this.session.isBusy()) {
      await this.workspaceService.flushLabToHost(scope);
    }
  }

  #target(dir) {
    return this.workspaceService.resolveTarget(dir);
  }

  async listActiveStepFiles({ dir } = {}) {
    await this.#prepareHostSnapshot();
    const { target, relative: relDir } = this.#target(dir);
    const snapshot = await this.activeStepSnapshot() || [];
    const prefix = relDir ? `${relDir}/` : '';
    const files = [];
    for (const file of snapshot) {
      if (!file || file.type === 'dir' || !file.name) continue;
      if (relDir && !file.name.startsWith(prefix)) continue;
      const rel = relDir ? file.name.slice(prefix.length) : file.name;
      if (!rel || rel.includes('/')) continue;
      files.push({
        name: rel,
        type: 'file',
        ...(isBinaryFile(file) ? { binary: true } : {}),
      });
    }
    return { path: target, files };
  }

  async listActiveStepTree({ dir, depth } = {}) {
    await this.#prepareHostSnapshot();
    const { target, relative: relDir } = this.#target(dir);
    const maxDepth = Math.min(6, Math.max(1, Number(depth) || 4));
    const snapshot = await this.activeStepSnapshot() || [];
    const dirSet = new Set();
    for (const file of snapshot) {
      if (!file?.name) continue;
      const parts = file.name.split('/');
      for (let i = 1; i < parts.length; i += 1) {
        dirSet.add(parts.slice(0, i).join('/'));
      }
      if (file.type === 'dir') dirSet.add(file.name);
    }
    const entriesMap = new Map();
    const addEntry = (name, type, binary = false) => {
      if (!name) return;
      if (relDir) {
        if (name === relDir || !name.startsWith(`${relDir}/`)) return;
      }
      const rel = relDir ? name.slice(relDir.length + 1) : name;
      if (!rel || rel.split('/').length > maxDepth) return;
      const existing = entriesMap.get(name);
      if (existing) {
        if (type === 'dir') existing.type = 'dir';
        if (binary) existing.binary = true;
        return;
      }
      entriesMap.set(name, {
        name: rel.split('/').pop(),
        path: `${target}/${rel}`,
        relative: rel,
        type,
        ...(binary ? { binary: true } : {}),
      });
    };
    for (const dirName of dirSet) addEntry(dirName, 'dir');
    for (const file of snapshot) {
      if (!file?.name || file.type === 'dir' || dirSet.has(file.name)) continue;
      addEntry(file.name, 'file', isBinaryFile(file));
    }
    const entries = Array.from(entriesMap.values());
    sortWorkspaceTreeEntries(entries);
    return { path: target, tree: true, depth: maxDepth, entries };
  }

  async readActiveStepFile(filePath) {
    await this.#prepareHostSnapshot();
    const { root, target } = this.#target(filePath);
    if (target === root) {
      throw new AppError('workspace_read_failed', 'file not found', { statusCode: 404 });
    }
    const relative = target.slice(root.length + 1);
    const snapshot = await this.activeStepSnapshot() || [];
    const found = snapshot.find(file => file.type !== 'dir' && file.name === relative);
    if (!found) {
      throw new AppError('workspace_read_failed', 'file not found', { statusCode: 404 });
    }
    const version = found.version || fileContentVersion(found.content, found.encoding);
    return {
      path: target,
      ...presentFileContent(found),
      version,
    };
  }

  async checkStepFiles(tutorialId, stepId, names = [], { generation } = {}) {
    validateSafePath(tutorialId);
    validateSafePath(stepId);
    this.session.assertActiveStep(tutorialId, stepId, generation);
    const busy = this.session.isBusy();
    if (!busy) await this.workspaceService.flushLabToHost();
    const snapshot = await this.activeStepSnapshot() || [];
    const byName = new Map();
    for (const file of snapshot) {
      if (file?.type !== 'dir' && file?.name) byName.set(file.name, file);
    }
    const requested = Array.isArray(names) ? names.slice(0, 200) : [];
    const files = [];
    for (const raw of requested) {
      const name = validateWorkspaceRelPath(raw);
      const found = byName.get(name);
      const exists = found !== undefined;
      files.push({
        name,
        exists,
        ...(found
          ? presentFileContent(found)
          : { content: null }),
        version: exists ? fileContentVersion(found.content, found.encoding) : null,
      });
    }
    return { tutorial: tutorialId, step: stepId, files };
  }
}
