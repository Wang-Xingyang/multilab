import fs from 'fs/promises';
import express, { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';
import { UPLOAD_LIMIT, withUploadedArchive } from '../services/TempArchiveUpload.js';

export function createSavesRouter({ saveArchiveService, saveService }) {
  const router = Router();

  router.post('/api/saves/clear', async (req, res) => {
    try {
      const { tutorial } = req.body || {};
      if (!tutorial) throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
      res.json(await saveService.runExclusive(() => saveService.clearTutorialProgress(tutorial)));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/saves/export', async (req, res) => {
    try {
      const { tutorial, path: outputPath } = req.body;
      if (!tutorial) throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
      if (!outputPath) {
        throw new AppError('invalid_request', 'path required; use /api/saves/download for browser download', { statusCode: 400 });
      }
      res.json(await saveArchiveService.exportArchive(tutorial, outputPath));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/saves/download', async (req, res) => {
    let temporaryDir = null;
    try {
      const { tutorial } = req.body;
      if (!tutorial) throw new AppError('invalid_request', 'tutorial required', { statusCode: 400 });
      const exported = await saveArchiveService.exportArchive(tutorial, null);
      temporaryDir = exported.temporary_dir;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      res.sendFile(exported.path, async err => {
        if (temporaryDir) await fs.rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
        if (err && !res.headersSent) sendError(res, err);
      });
    } catch (e) {
      if (temporaryDir) await fs.rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
      sendError(res, e);
    }
  });

  router.post('/api/saves/import', async (req, res) => {
    try {
      const { path: archivePath } = req.body;
      if (!archivePath) throw new AppError('invalid_request', 'path required', { statusCode: 400 });
      res.json(await saveArchiveService.importArchive(archivePath));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post(
    '/api/saves/upload',
    express.raw({ type: () => true, limit: UPLOAD_LIMIT }),
    async (req, res) => {
      try {
        const filename = req.get('x-filename') || 'progress.mlab-save';
        const preferredKey = req.query.tutorial || req.get('x-tutorial') || '';
        const result = await withUploadedArchive(req.body, filename, '.mlab-save', async tempPath => (
          saveArchiveService.importArchive(tempPath, { preferredKey })
        ));
        res.json(result);
      } catch (e) {
        sendError(res, e);
      }
    }
  );

  return router;
}
