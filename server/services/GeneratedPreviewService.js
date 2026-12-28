import path from 'path';
import { AppError } from '../http/AppError.js';
import { validateSafePath } from './PathPolicy.js';
import { findStep } from './PackageManifest.js';
import {
  MAX_PREVIEW_ASSET_BYTES,
  PREVIEW_ASSET_MIME,
} from './PreviewAssetService.js';
import {
  normalizePreviewOutputRelPath,
  PREVIEW_OUTPUT_ENTRY,
} from '../runtime/PreviewOutput.js';

/**
 * Tracks generated preview sidecar output for the active runtime session.
 *
 * The sidecar directory is runtime-owned (outside the learner workspace) and
 * cleared before each captured preview command. Only output generated and
 * finalized by that session for the current active step generation is served.
 */
export class GeneratedPreviewService {
  constructor({ packageService, runtimeManager, saveService }) {
    this.packageService = packageService;
    this.runtimeManager = runtimeManager;
    this.saveService = saveService;
    this.states = new WeakMap();
  }

  async begin({ session, tutorialKey, stepId, generation }) {
    if (!session) return null;
    const dir = await session.preparePreviewOutput();
    if (!dir) return null;
    this.states.set(session, {
      tutorialKey,
      stepId,
      generation,
      dir,
      ready: false,
    });
    return dir;
  }

  async complete({ session, tutorialKey, stepId, generation }) {
    const state = this.states.get(session);
    if (
      !state
      || state.tutorialKey !== tutorialKey
      || state.stepId !== stepId
      || state.generation !== generation
    ) {
      return null;
    }
    let stat = null;
    try {
      stat = await session.statPreviewOutput(PREVIEW_OUTPUT_ENTRY, {
        maxBytes: MAX_PREVIEW_ASSET_BYTES,
      });
    } catch {
      stat = null;
    }
    if (!stat) {
      state.ready = false;
      return null;
    }
    state.ready = true;
    return { kind: 'directory', entry: PREVIEW_OUTPUT_ENTRY };
  }

  async resolve(tutorialKey, stepId, relPath = PREVIEW_OUTPUT_ENTRY) {
    validateSafePath(tutorialKey);
    const step = String(stepId || '').trim();
    if (!step) {
      throw new AppError('invalid_preview_asset_path', 'Invalid preview step id', { statusCode: 400 });
    }
    validateSafePath(step);
    const rel = normalizePreviewOutputRelPath(relPath);

    const { cfg } = await this.packageService.loadTutorialConfig(tutorialKey);
    findStep(cfg, step);
    this.saveService.assertActiveStep(tutorialKey, step);
    const session = this.runtimeManager.getSession();
    const active = this.saveService.activeStep;
    const state = this.states.get(session);
    if (
      !state
      || !state.ready
      || state.tutorialKey !== tutorialKey
      || state.stepId !== step
      || state.generation !== active?.generation
    ) {
      throw new AppError(
        'preview_asset_missing',
        'Generated preview is not available; run Preview again',
        { statusCode: 404 }
      );
    }
    const asset = await session.readPreviewOutput(rel, { maxBytes: MAX_PREVIEW_ASSET_BYTES });
    const contentType = PREVIEW_ASSET_MIME[path.extname(rel).toLowerCase()];
    if (!contentType) {
      throw new AppError('preview_asset_unsupported', 'Unsupported preview asset type', { statusCode: 415 });
    }
    return {
      contentType,
      bytes: asset?.data?.length || 0,
      relPath: rel,
      data: asset?.data || Buffer.alloc(0),
    };
  }
}
