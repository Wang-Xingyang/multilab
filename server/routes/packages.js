import express, { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';
import { UPLOAD_LIMIT, withUploadedArchive } from '../services/TempArchiveUpload.js';

function isEnabled(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function createPackagesRouter({ packageLibrary }) {
  const router = Router();

  router.get('/api/packages', async (req, res) => {
    try {
      res.json({ packages: await packageLibrary.listPackages() });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/packages/item', async (req, res) => {
    try {
      const { id, version, digest } = req.query;
      if (!id || !digest) throw new AppError('invalid_request', 'id and digest required', { statusCode: 400 });
      res.json(await packageLibrary.getPackage({ id, version, digest }));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.delete('/api/packages/item', async (req, res) => {
    try {
      const id = req.query.id || req.body?.id;
      const version = req.query.version || req.body?.version;
      const digest = req.query.digest || req.body?.digest;
      if (!id || !digest) throw new AppError('invalid_request', 'id and digest required', { statusCode: 400 });
      const deleteSaves = isEnabled(req.query.delete_saves ?? req.body?.delete_saves);
      res.json(await packageLibrary.deletePackage({ id, version, digest, deleteSaves }));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/packages/delete', async (req, res) => {
    try {
      const { items } = req.body || {};
      if (!Array.isArray(items) || !items.length) {
        throw new AppError('invalid_request', 'items required', { statusCode: 400 });
      }
      const deleteSaves = isEnabled(req.body?.delete_saves);
      res.json(await packageLibrary.deletePackages({ items, deleteSaves }));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/packages/import', async (req, res) => {
    try {
      const { path: packagePath } = req.body;
      if (!packagePath) throw new AppError('invalid_request', 'path required', { statusCode: 400 });
      res.json(await packageLibrary.importArchive(packagePath));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post(
    '/api/packages/upload',
    express.raw({ type: () => true, limit: UPLOAD_LIMIT }),
    async (req, res) => {
      try {
        const filename = req.get('x-filename') || 'package.mlab';
        const record = await withUploadedArchive(req.body, filename, '.mlab', async (tempPath, safeName) => (
          packageLibrary.importArchive(tempPath, { source: `upload:${safeName}` })
        ));
        res.json(record);
      } catch (e) {
        sendError(res, e);
      }
    }
  );

  return router;
}
