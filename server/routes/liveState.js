import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';

export function createLiveStateRouter({ liveStateService, saveService }) {
  const router = Router();

  router.post('/api/live-state/refresh', async (req, res) => {
    try {
      const { tutorial, step, generation } = req.body || {};
      if (!tutorial || !step) {
        throw new AppError('invalid_request', 'tutorial and step required', { statusCode: 400 });
      }
      if (!liveStateService) {
        throw new AppError('live_state_unavailable', 'live state service is unavailable', {
          statusCode: 503,
        });
      }
      saveService.assertActiveStep(tutorial, step, generation);
      res.json(await liveStateService.refreshNow({ tutorial, step, generation }));
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
