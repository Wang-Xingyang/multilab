import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';

export function createFsRouter({ workspaceService, saveService }) {
  const router = Router();

  router.get('/api/fs/ls', async (req, res) => {
    try {
      const dir = req.query.path || undefined;
      const wantTree = req.query.tree === '1' || req.query.tree === 'true';
      res.json(wantTree
        ? await saveService.listActiveStepTree({ dir, depth: req.query.depth })
        : await saveService.listActiveStepFiles({ dir }));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/fs/read', async (req, res) => {
    try {
      const filePath = req.body.path;
      if (!filePath) throw new AppError('invalid_request', 'path required', { statusCode: 400 });
      res.json(await saveService.readActiveStepFile(filePath));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/workspace/export', async (req, res) => {
    try {
      const buf = await workspaceService.exportArchive();
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', 'attachment; filename="workspace.tar.gz"');
      res.send(buf);
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
