import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';

export function createStepsRouter({ saveService }) {
  const router = Router();

  const requireStep = (body) => {
    const { tutorial, step } = body;
    if (!tutorial || !step) {
      throw new AppError('invalid_request', 'tutorial and step required', { statusCode: 400 });
    }
    return { tutorial, step };
  };

  router.post('/api/steps/load', async (req, res) => {
    try {
      const { tutorial, step } = requireStep(req.body);
      res.json(await saveService.runExclusive(() => saveService.loadStepState(tutorial, step)));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/steps/check-files', async (req, res) => {
    try {
      const { tutorial, step, files, generation } = req.body;
      requireStep(req.body);
      res.json(await saveService.runExclusive(
        () => saveService.checkStepFiles(tutorial, step, files, { generation })
      ));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/steps/save', async (req, res) => {
    try {
      const { tutorial, step } = requireStep(req.body);
      const { files, ui, generation, overwrite } = req.body;
      res.json(await saveService.runExclusive(
        () => saveService.saveStepState(tutorial, step, files, { ui, generation, overwrite })
      ));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/steps/reset', async (req, res) => {
    try {
      const { tutorial, step } = requireStep(req.body);
      const { generation } = req.body;
      res.json(await saveService.runExclusive(
        () => saveService.resetStepState(tutorial, step, { generation })
      ));
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/steps/solution', async (req, res) => {
    try {
      const { tutorial, step } = requireStep(req.body);
      const { generation } = req.body;
      res.json(await saveService.runExclusive(
        () => saveService.applySolution(tutorial, step, { generation })
      ));
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
