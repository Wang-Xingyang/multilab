import { Router } from 'express';
import { sendError } from '../http/errorMiddleware.js';

export function createLabRouter({
  sshRuntimeProvider,
  runtimeManager,
  runtimeCoordinator,
  playerPayload,
}) {
  const router = Router();

  router.get('/api/lab/connection', async (req, res) => {
    try {
      await sshRuntimeProvider.loadSavedConnection();
      const runtime = {
        ...runtimeManager.describeSession(),
        selected_environment: runtimeManager.getSelectedProviderKind(),
      };
      const player = playerPayload();
      let connection = sshRuntimeProvider.describeConnection();
      if (runtime.provider !== 'ssh' && (connection.connected || connection.ready)) {
        connection = { ...connection, connected: false, ready: false };
      }
      res.json({
        ...connection,
        player,
        runtime: {
          ...runtime,
          simulated_ssh: player.simulated_ssh,
          simulated_ssh_latency_ms: player.simulated_ssh_latency_ms,
        },
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/lab/connection', async (req, res) => {
    try {
      const { connection } = await runtimeCoordinator.updateSshConnection(req.body || {});
      res.json(connection);
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/lab/local', async (req, res) => {
    try {
      const { tutorial } = req.body || {};
      const { selected, step } = await runtimeCoordinator.selectLocal(
        tutorial || null,
        req.body?.step || null
      );
      res.json({
        provider: runtimeManager.getActiveProviderKind(),
        selected_environment: runtimeManager.getSelectedProviderKind(),
        replaced: Boolean(selected?.replaced),
        step,
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/api/lab/connect', async (req, res) => {
    try {
      const { tutorial } = req.body || {};
      const { connection, selected, step } = await runtimeCoordinator.connectSsh(req.body, tutorial);
      res.json({
        connection,
        provider: runtimeManager.getActiveProviderKind(),
        selected_environment: runtimeManager.getSelectedProviderKind(),
        replaced: Boolean(selected?.replaced),
        step,
      });
    } catch (e) {
      sendError(res, e, { fallbackStatus: 502, fallbackCode: 'ssh_failed' });
    }
  });

  router.post('/api/lab/disconnect', async (req, res) => {
    try {
      const { tutorial, step: stepId } = req.body || {};
      const { connection, step } = await runtimeCoordinator.disconnectSsh(tutorial, stepId);
      res.json({
        connection,
        provider: runtimeManager.getActiveProviderKind(),
        selected_environment: runtimeManager.getSelectedProviderKind(),
        player: playerPayload(),
        step,
      });
    } catch (e) {
      sendError(res, e, { fallbackStatus: 502, fallbackCode: 'ssh_failed' });
    }
  });

  return router;
}
