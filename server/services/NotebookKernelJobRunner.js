import { AppError } from '../http/AppError.js';
import { findStep } from './PackageManifest.js';
import { validateSafePath } from './PathPolicy.js';
import { NOTEBOOK_OUTPUT_LIMITS, sanitizeNotebookOutputs } from './NotebookOutput.js';

export function notebookFailure(error, fallbackCode) {
  return {
    code: error?.code || fallbackCode,
    message: error?.message || String(error),
  };
}

/**
 * Validates notebook execution jobs and runs their cells sequentially through
 * the kernel bridge, mapping bridge payloads to notebook client events.
 */
export class NotebookKernelJobRunner {
  constructor({ packageService, saveService, getPythonEnvironment = () => null }) {
    if (!saveService) throw new Error('NotebookKernelJobRunner requires saveService');
    this.packageService = packageService;
    this.saveService = saveService;
    this.getPythonEnvironment = getPythonEnvironment;
  }

  async validate(job) {
    const cells = Array.isArray(job.cells) ? job.cells : null;
    if (!cells || !cells.length || cells.length > 1000) {
      throw new AppError('invalid_request', 'notebook execution requires cells', { statusCode: 400 });
    }
    const normalized = [];
    for (const cell of cells) {
      if (!cell || typeof cell !== 'object') {
        throw new AppError('invalid_request', 'invalid notebook cell', { statusCode: 400 });
      }
      const index = Number(cell.index);
      if (!Number.isInteger(index) || index < 0) {
        throw new AppError('invalid_request', 'notebook cell index is invalid', { statusCode: 400 });
      }
      if (typeof cell.source !== 'string') {
        throw new AppError('invalid_request', 'notebook cell source must be text', { statusCode: 400 });
      }
      normalized.push({ index, source: cell.source });
    }
    validateSafePath(job.tutorial);
    validateSafePath(job.step);
    const tutorial = await this.packageService.loadTutorial(job.tutorial);
    const stepSpec = findStep(tutorial, job.step);
    if (!stepSpec.notebook_file) {
      throw new AppError('notebook_not_available', 'this step has no notebook', { statusCode: 404 });
    }
    await this.saveService.assertStepCommand(job.tutorial, job.step, {
      generation: job.generation,
      requireEditable: true,
    });
    return {
      cells: normalized,
      notebook: stepSpec.notebook_file,
      packageId: tutorial.id || job.tutorial,
    };
  }

  async runValidated(job, validated, { ensureBridge, isCurrent, nextCellId }) {
    let bridge;
    try {
      await this.saveService.activateActiveStepWorkspace({
        tutorial: job.tutorial,
        step: job.step,
        generation: job.generation,
      });
      const pythonEnvironment = this.getPythonEnvironment();
      if (pythonEnvironment) {
        await pythonEnvironment.applyForTutorial(job.tutorial);
      }
      if (!isCurrent(job)) return { status: 'cancelled' };
      bridge = await ensureBridge(job);
    } catch (error) {
      return { status: 'error', failure: notebookFailure(error, 'notebook_kernel_unavailable') };
    }

    let jobStatus = 'ok';
    let hadError = false;
    let failure = null;
    for (const cell of validated.cells) {
      if (!isCurrent(job)) {
        jobStatus = job.interrupted ? 'interrupted' : 'cancelled';
        break;
      }
      if (job.interrupted) {
        jobStatus = 'interrupted';
        break;
      }
      try {
        this.saveService.assertActiveStep(job.tutorial, job.step, job.generation);
      } catch (error) {
        failure = notebookFailure(error, 'step_inactive');
        jobStatus = 'cancelled';
        break;
      }
      const bridgeCellId = `${job.requestId}:${cell.index}:${nextCellId()}`;
      const cellEvent = (payload) => this.#forwardCellEvent(job, cell, payload);
      let result;
      try {
        result = await bridge.execute({
          id: bridgeCellId,
          code: cell.source,
          limits: NOTEBOOK_OUTPUT_LIMITS,
          onEvent: cellEvent,
        });
      } catch (error) {
        if (!isCurrent(job) || job.interrupted) {
          jobStatus = job.interrupted ? 'interrupted' : 'cancelled';
          break;
        }
        failure = notebookFailure(error, 'notebook_kernel_dead');
        jobStatus = 'error';
        break;
      }
      const outputs = sanitizeNotebookOutputs(result.outputs, NOTEBOOK_OUTPUT_LIMITS);
      const interrupted = Boolean(result.interrupted || job.interrupted);
      const status = result.status === 'ok' ? 'ok' : 'error';
      job.onEvent({
        event: 'cell_done',
        requestId: job.requestId,
        cellIndex: cell.index,
        status,
        executionCount: Number.isInteger(result.execution_count) ? result.execution_count : null,
        outputs,
        interrupted,
      });
      if (interrupted) {
        jobStatus = 'interrupted';
        break;
      }
      if (result.status === 'aborted') {
        jobStatus = job.cancelled ? 'cancelled' : 'interrupted';
        break;
      }
      if (status === 'error') hadError = true;
    }
    if (jobStatus === 'ok' && hadError) jobStatus = 'error';
    return failure ? { status: jobStatus, failure } : { status: jobStatus };
  }

  #forwardCellEvent(job, cell, payload) {
    if (payload.event === 'cell_started') {
      job.onEvent({ event: 'cell_started', requestId: job.requestId, cellIndex: cell.index });
      return;
    }
    if (payload.event === 'stream') {
      job.onEvent({
        event: 'stream',
        requestId: job.requestId,
        cellIndex: cell.index,
        name: payload.name === 'stderr' ? 'stderr' : 'stdout',
        text: payload.text || '',
        truncated: Boolean(payload.truncated),
      });
      return;
    }
    if (payload.event === 'display') {
      const outputs = sanitizeNotebookOutputs([payload.output], NOTEBOOK_OUTPUT_LIMITS);
      if (outputs.length) {
        job.onEvent({
          event: 'display',
          requestId: job.requestId,
          cellIndex: cell.index,
          output: outputs[0],
        });
      }
      return;
    }
    if (payload.event === 'clear_output') {
      job.onEvent({ event: 'clear_output', requestId: job.requestId, cellIndex: cell.index });
      return;
    }
    if (payload.event === 'execute_input') {
      job.onEvent({
        event: 'execute_input',
        requestId: job.requestId,
        cellIndex: cell.index,
        executionCount: payload.execution_count ?? null,
      });
    }
  }

}
