import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';

/**
 * Development-only runtime communication trace. Disabled unless devTools is
 * enabled at startup (default off in production).
 */
export function createDevRouter({
  config,
  runtimeTrace,
  runtimeManager = null,
  workspaceService = null,
  devSettings = null,
}) {
  const router = Router();

  const requireEnabled = () => {
    if (!config?.devTools || !runtimeTrace?.enabled) {
      throw new AppError('not_found', 'Not found', { statusCode: 404 });
    }
  };

  const runtimeSnapshot = () => {
    const strategy = workspaceService?.describe?.() || null;
    return {
      provider: runtimeManager?.getActiveProviderKind?.() || null,
      selected_environment: runtimeManager?.getSelectedProviderKind?.() || null,
      workspace: strategy ? {
        kind: strategy.kind || null,
        watch: strategy.watch || null,
        reason: strategy.reason || null,
        capabilities: strategy.capabilities || null,
      } : null,
    };
  };

  const devSnapshot = () => devSettings?.snapshot?.() || null;

  router.get('/api/dev/trace', (req, res) => {
    try {
      requireEnabled();
      const since = Number(req.query.since) || 0;
      const limit = Number(req.query.limit) || 200;
      res.json({
        ...runtimeTrace.snapshot({ since, limit }),
        runtime: runtimeSnapshot(),
        dev: devSnapshot(),
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/dev/trace/clear', (req, res) => {
    try {
      requireEnabled();
      runtimeTrace.clear();
      res.json({
        cleared: true,
        ...runtimeTrace.snapshot({ limit: 1 }),
        runtime: runtimeSnapshot(),
        dev: devSnapshot(),
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/dev/settings', (req, res) => {
    try {
      requireEnabled();
      if (!devSettings) throw new AppError('not_found', 'Not found', { statusCode: 404 });
      res.json({ dev: devSettings.snapshot() });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/dev/settings', async (req, res) => {
    try {
      requireEnabled();
      if (!devSettings) throw new AppError('not_found', 'Not found', { statusCode: 404 });
      res.json(await devSettings.update(req.body || {}));
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
