import crypto from 'crypto';
import { withRuntimeTraceReason } from '../runtime/RuntimeTrace.js';

/**
 * Handles notebook_* messages on a terminal WebSocket. Returns true when the
 * message belongs to the notebook channel.
 */
export async function handleNotebookMessage(msg, { send, notebookKernelService = null }) {
  if (msg.type === 'notebook_execute') {
    const requestId = typeof msg.requestId === 'string' && msg.requestId
      ? msg.requestId
      : crypto.randomUUID();
    const { tutorial, step, generation = null, cells } = msg;
    const sendNotebook = (event) => {
      const { requestId: eventRequestId, ...rest } = event || {};
      send({ type: 'notebook_event', requestId: eventRequestId || requestId, ...rest });
    };
    if (!notebookKernelService) {
      sendNotebook({
        event: 'error',
        code: 'notebook_kernel_unavailable',
        message: 'notebook kernel service is unavailable',
      });
      sendNotebook({ event: 'job_done', status: 'error' });
      return true;
    }
    if (!tutorial || !step) {
      sendNotebook({
        event: 'error',
        code: 'invalid_request',
        message: 'tutorial and step required',
      });
      sendNotebook({ event: 'job_done', status: 'error' });
      return true;
    }
    notebookKernelService.submit({
      tutorial,
      step,
      generation,
      requestId,
      cells,
      onEvent: sendNotebook,
    });
    return true;
  }

  if (msg.type === 'notebook_interrupt') {
    if (!notebookKernelService) return true;
    const requestId = typeof msg.requestId === 'string' && msg.requestId ? msg.requestId : null;
    await withRuntimeTraceReason('ws:notebook-interrupt', async () => {
      try {
        await notebookKernelService.interrupt({
          tutorial: msg.tutorial || null,
          step: msg.step || null,
          generation: msg.generation ?? null,
          onEvent: event => send({ type: 'notebook_event', requestId, ...event }),
        });
      } catch (e) {
        send({
          type: 'notebook_event',
          requestId,
          event: 'error',
          code: e?.code || 'notebook_kernel_dead',
          message: e?.message || String(e),
        });
      }
    });
    return true;
  }

  if (msg.type === 'notebook_restart') {
    if (!notebookKernelService) return true;
    const requestId = typeof msg.requestId === 'string' && msg.requestId ? msg.requestId : null;
    await withRuntimeTraceReason('ws:notebook-restart', async () => {
      try {
        await notebookKernelService.restart({
          tutorial: msg.tutorial,
          step: msg.step,
          generation: msg.generation ?? null,
          onEvent: event => send({ type: 'notebook_event', requestId, ...event }),
        });
      } catch {
        // The service already emitted a notebook_event error.
      }
    });
    return true;
  }

  if (msg.type === 'notebook_shutdown') {
    if (!notebookKernelService) return true;
    await notebookKernelService.shutdown({ reason: 'client' }).catch(() => {});
    send({
      type: 'notebook_event',
      requestId: msg.requestId || null,
      event: 'kernel_status',
      status: 'idle',
    });
    return true;
  }

  return false;
}
