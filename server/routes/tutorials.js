import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';
import { contentAssetResponseHeaders } from '../services/ContentAssetService.js';
import { previewAssetResponseHeaders } from '../services/PreviewAssetService.js';
import { presentTutorialForClient } from '../util/fileContent.js';

export function createTutorialsRouter({
  packageService,
  saveService,
  generatedPreviewService = null,
  config,
}) {
  const router = Router();

  async function sendGeneratedPreview(res, tutorialKey, stepId, relPath) {
    if (!generatedPreviewService) {
      throw new AppError('runtime_config_error', 'generated preview service is unavailable', {
        statusCode: 500,
      });
    }
    const asset = await generatedPreviewService.resolve(tutorialKey, stepId, relPath);
    res.set(previewAssetResponseHeaders(asset.contentType));
    res.send(asset.data);
  }

  router.get('/api/tutorials', async (req, res) => {
    try {
      const tutorials = await packageService.listTutorialSummaries();
      res.json({ tutorials, expectedDir: config.tutorialsDir });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id/assets', async (req, res) => {
    try {
      const relPath = req.query.path;
      if (!relPath) throw new AppError('invalid_request', 'path required', { statusCode: 400 });
      const stepId = typeof req.query.step === 'string' && req.query.step ? req.query.step : undefined;
      const asset = await packageService.resolveContentAsset(req.params.id, relPath, { stepId });
      res.set(contentAssetResponseHeaders(asset.contentType));
      res.sendFile(asset.absPath);
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id/preview/:stepId', async (req, res) => {
    try {
      const asset = await packageService.resolvePreviewAsset(req.params.id, req.params.stepId);
      res.set(previewAssetResponseHeaders(asset.contentType));
      res.sendFile(asset.absPath);
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id/preview/:stepId/*', async (req, res) => {
    try {
      const relPath = req.params[0] || 'index.html';
      const asset = await packageService.resolvePreviewAsset(req.params.id, req.params.stepId, relPath);
      res.set(previewAssetResponseHeaders(asset.contentType));
      res.sendFile(asset.absPath);
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id/generated-preview/:stepId', async (req, res) => {
    try {
      await sendGeneratedPreview(res, req.params.id, req.params.stepId, 'index.html');
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id/generated-preview/:stepId/*', async (req, res) => {
    try {
      await sendGeneratedPreview(res, req.params.id, req.params.stepId, req.params[0] || 'index.html');
    } catch (e) {
      sendError(res, e);
    }
  });

  router.get('/api/tutorials/:id', async (req, res) => {
    try {
      const tutorial = await packageService.loadTutorial(req.params.id);
      const progress = await saveService.getProgress(tutorial);
      res.json({
        ...presentTutorialForClient(tutorial),
        progress,
      });
    } catch (e) {
      sendError(res, e, { fallbackStatus: 404, fallbackCode: 'tutorial_not_found' });
    }
  });

  return router;
}
