import { Router } from 'express';
import { sendError } from '../http/errorMiddleware.js';

export function createRuntimeRouter({
  runtimeManager,
  workspaceService,
  playerPayload,
  diagnosticsService,
  pythonEnvironmentService = null,
}) {
  const router = Router();

  router.get('/api/diagnostics', async (req, res) => {
    try {
      res.json(await diagnosticsService.getDiagnostics(req.query.tutorial));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/runtime/python-environments', async (req, res) => {
    try {
      if (!pythonEnvironmentService) {
        res.json({ provider: null, session_ready: false, selected: null, environments: [] });
        return;
      }
      const refresh = ['1', 'true', 'yes'].includes(String(req.query.refresh || '').toLowerCase());
      res.json(await pythonEnvironmentService.listEnvironments(req.query.tutorial || null, { refresh }));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/runtime/python-environment', async (req, res) => {
    try {
      const { tutorial, key } = req.body || {};
      if (!pythonEnvironmentService) {
        res.status(404).json({ error: { code: 'python_environment_unsupported', message: 'Python environment selection is unavailable' } });
        return;
      }
      const result = await pythonEnvironmentService.selectEnvironment(tutorial, key);
      res.json(result);
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/runtime', async (req, res) => {
    try {
      const { session_ready: sessionReady, provider } = runtimeManager.describeSession();
      res.json({
        providers: runtimeManager.listProviders(),
        provider,
        session_ready: sessionReady,
        workspace: workspaceService.describe(),
        player: playerPayload(),
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
