import { Router } from 'express';
import { AppError } from '../http/AppError.js';
import { sendError } from '../http/errorMiddleware.js';

export function createCommandsRouter({ commandService }) {
  const router = Router();

  router.post('/api/commands/run', async (req, res) => {
    try {
      const { tutorial, step, command, generation } = req.body;
      if (!tutorial || !step || !command) {
        throw new AppError('invalid_request', 'tutorial, step and command required', { statusCode: 400 });
      }
      res.json(await commandService.runCapturedCommand({ tutorial, step, command, generation }));
    } catch (e) {
      sendError(res, e);
    }
  });

  return router;
}
