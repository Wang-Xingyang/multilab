import { AppError } from '../http/AppError.js';
import { withRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { findStep } from './PackageManifest.js';
import { validateSafePath } from './PathPolicy.js';
import { NotebookKernelQueue } from './NotebookKernelQueue.js';
import { NotebookKernelBridgeManager } from './NotebookKernelBridgeManager.js';
import { NotebookKernelJobRunner, notebookFailure } from './NotebookKernelJobRunner.js';

export class NotebookKernelService {
  constructor({
    packageService,
    runtimeManager,
    saveService,
    notebookPython = 'python3',
    pythonEnvironment = null,
    runtimeTrace = null,
    getSimulatedLatencyMs = null,
  }) {
    if (!saveService) throw new Error('NotebookKernelService requires saveService');
    this.packageService = packageService;
    this.saveService = saveService;
    this.notebookPython = notebookPython || 'python3';
    this.pythonEnvironment = pythonEnvironment;
    this.controlSeq = 0;
    this.restartSeq = 0;
    this.queue = new NotebookKernelQueue({
      execute: job => this.#executeJob(job),
    });
    this.bridges = new NotebookKernelBridgeManager({
      runtimeManager,
      notebookPython: () => this.notebookPython,
      trace: runtimeTrace,
      getSimulatedLatencyMs,
      onEvent: event => this.#handleBridgeEvent(event),
      onError: error => this.#handleBridgeError(error),
      onExit: (context, error) => this.#handleBridgeExit(context, error),
    });
    this.runner = new NotebookKernelJobRunner({
      packageService,
      saveService,
      getPythonEnvironment: () => this.pythonEnvironment,
    });
  }

  isBusy() {
    return this.queue.isBusy();
  }

  status() {
    return {
      busy: this.isBusy(),
      kernel: this.bridges.isAlive() ? 'running' : 'idle',
      step: this.queue.activeJob?.step
        || this.queue.activeControlJob?.step
        || this.bridges.context?.step
        || null,
    };
  }

  submit(job) {
    return this.queue.submit(job);
  }

  #executeJob(job) {
    return withRuntimeTraceReason('notebook:execute', () => this.#runJob(job));
  }

  async #runJob(job) {
    let result;
    let validated = null;
    try {
      validated = await this.runner.validate(job);
    } catch (error) {
      result = { status: 'error', failure: notebookFailure(error, 'invalid_request') };
    }
    if (validated) {
      job.notebook = validated.notebook;
      job.packageId = validated.packageId;
      if (!this.queue.isCurrent(job)) {
        result = { status: 'cancelled' };
      } else {
        let gateToken = null;
        try {
          gateToken = job.requestId || `notebook-${Date.now()}`;
          this.saveService.beginNotebook({
            tutorial: job.tutorial,
            step: job.step,
            generation: job.generation,
            token: gateToken,
          });
        } catch (error) {
          result = { status: 'error', failure: notebookFailure(error, 'command_busy') };
        }
        if (!result) {
          try {
            result = await this.runner.runValidated(job, validated, {
              ensureBridge: target => this.bridges.ensure(target),
              isCurrent: target => this.queue.isCurrent(target),
              nextCellId: () => ++this.controlSeq,
            });
          } finally {
            this.saveService.finishNotebook(gateToken);
          }
        }
      }
    }
    if (result.failure) {
      job.onEvent({
        event: 'error',
        requestId: job.requestId,
        code: result.failure.code,
        message: result.failure.message,
      });
    }
    this.queue.emitJobDone(job, result.status);
  }

  #activityListener() {
    const control = this.queue.activeControlJob;
    if (control) {
      return { onEvent: control.onEvent, requestId: null, step: control.step };
    }
    const active = this.queue.activeJob;
    if (active) {
      return { onEvent: active.onEvent, requestId: active.requestId, step: active.step };
    }
    return null;
  }

  #emitToActivity(target, event) {
    if (!target?.onEvent) return;
    target.onEvent(target.requestId ? { ...event, requestId: target.requestId } : event);
  }

  #handleBridgeEvent(event) {
    this.#emitToActivity(this.#activityListener(), event);
  }

  #handleBridgeError(error) {
    const target = this.#activityListener();
    if (!target) return;
    this.#emitToActivity(target, {
      event: 'error',
      code: error?.code || 'notebook_kernel_dead',
      message: error?.message || String(error),
    });
  }

  #handleBridgeExit(context, error) {
    const target = this.#activityListener();
    if (!target) return;
    this.#emitToActivity(target, { event: 'kernel_status', status: 'dead' });
    if (context && target.step === context.step) {
      this.#emitToActivity(target, {
        event: 'error',
        code: error?.code || 'notebook_kernel_exited',
        message: error?.message || String(error),
      });
    }
  }

  async interrupt({ tutorial = null, step = null, generation = null, onEvent = null } = {}) {
    const active = this.queue.activeJob;
    if (tutorial && active && (active.tutorial !== tutorial || active.step !== step
      || (generation !== null && generation !== undefined && active.generation !== generation))) {
      return { interrupted: false, dropped: 0 };
    }
    const dropped = this.queue.cancelPending('cancelled');
    if (active) active.interrupted = true;
    const sent = active ? await this.bridges.interrupt() : false;
    onEvent?.({
      event: 'kernel_status',
      status: active ? 'busy' : 'idle',
    });
    return { interrupted: Boolean(active), dropped, sent };
  }

  async restart({ tutorial, step, generation = null, onEvent = null } = {}) {
    validateSafePath(tutorial);
    validateSafePath(step);
    this.queue.nextEpoch();
    const hadActive = this.queue.cancelActive();
    const dropped = this.queue.cancelPending('cancelled');
    if (hadActive) await this.bridges.interrupt().catch(() => {});
    try {
      return await this.queue.submitControl(
        job => this.#runRestartJob(job, { tutorial, step, generation, dropped }),
        { onEvent, step }
      );
    } catch (error) {
      onEvent?.({
        event: 'error',
        code: error?.code || 'notebook_kernel_unavailable',
        message: error?.message || String(error),
      });
      throw error;
    }
  }

  async #runRestartJob(control, { tutorial, step, generation, dropped }) {
    const onEvent = control.onEvent;
    const assertNotCancelled = () => {
      if (control.cancelled) {
        throw new AppError('notebook_kernel_shutdown', 'notebook kernel was shut down before restart completed', {
          statusCode: 409,
        });
      }
    };
    assertNotCancelled();
    const tutorialCfg = await this.packageService.loadTutorial(tutorial);
    const stepSpec = findStep(tutorialCfg, step);
    if (!stepSpec.notebook_file) {
      throw new AppError('notebook_not_available', 'this step has no notebook', { statusCode: 404 });
    }
    await this.saveService.assertStepCommand(tutorial, step, {
      generation,
      requireEditable: true,
    });
    assertNotCancelled();
    const token = `restart-${Date.now()}-${++this.restartSeq}`;
    this.saveService.beginNotebook({ tutorial, step, generation, token });
    try {
      await this.saveService.activateActiveStepWorkspace({ tutorial, step, generation });
      assertNotCancelled();
      if (this.pythonEnvironment) {
        await this.pythonEnvironment.applyForTutorial(tutorial);
      }
      assertNotCancelled();
      const jobStub = {
        tutorial,
        step,
        generation,
        requestId: token,
        notebook: stepSpec.notebook_file,
        packageId: tutorialCfg.id || tutorial,
      };
      await this.bridges.restart(jobStub);
      onEvent?.({ event: 'kernel_status', status: 'idle' });
      this.bridges.updateContext({
        tutorial,
        step,
        generation,
        notebook: stepSpec.notebook_file,
      });
    } finally {
      this.saveService.finishNotebook(token);
    }
    return { restarted: true, dropped };
  }

  async shutdown({ reason = 'shutdown' } = {}) {
    const error = new AppError('notebook_kernel_shutdown', `notebook kernel shut down: ${reason}`, {
      statusCode: 409,
    });
    this.queue.nextEpoch();
    const active = this.queue.activeJob;
    if (active) this.queue.cancelActive();
    this.queue.cancelPending('cancelled');
    this.queue.cancelControls(error);
    if (active) await this.bridges.interrupt().catch(() => {});
    await this.bridges.close();
    return { shutdown: true, reason };
  }
}
