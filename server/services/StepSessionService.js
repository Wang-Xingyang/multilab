import { AppError } from '../http/AppError.js';
import { ExecutionGate } from './ExecutionGate.js';
import { ExclusiveRunner } from './ExclusiveRunner.js';

function notEditableError(message) {
  return new AppError('not_editable', message, { statusCode: 403 });
}

function labUnconfiguredError() {
  return new AppError('lab_unconfigured', 'Lab is not connected; connect SSH in Diagnostics', {
    statusCode: 503,
  });
}

export class StepSessionService {
  #gate = new ExecutionGate();

  constructor({ isRuntimeAvailable = () => true, exclusiveRunner = new ExclusiveRunner() } = {}) {
    this.activeStep = null;
    this.nextGeneration = 1;
    this.isRuntimeAvailable = isRuntimeAvailable;
    this.exclusiveRunner = exclusiveRunner;
  }

  get activeCommand() {
    return this.#gate.activeCommand;
  }

  get activeShellCommand() {
    return this.#gate.activeShellCommand;
  }

  get activeNotebook() {
    return this.#gate.activeNotebook;
  }

  runtimeAvailable() {
    return Boolean(this.isRuntimeAvailable());
  }

  runExclusive(fn) {
    return this.exclusiveRunner.run(fn);
  }

  activateStep({
    tutorialKey,
    stepId,
    editable,
    commandsAllowed,
    cfg = null,
    step = null,
    sourceStep = stepId,
    inheritMode = null,
    hasOwnSave = false,
    saveDir = null,
  }) {
    const generation = this.nextGeneration++;
    this.activeStep = {
      tutorialKey,
      stepId,
      editable: Boolean(editable),
      commandsAllowed: commandsAllowed !== undefined ? Boolean(commandsAllowed) : Boolean(editable),
      generation,
      cfg,
      step,
      sourceStep,
      inheritMode,
      hasOwnSave: Boolean(hasOwnSave),
      saveDir,
    };
    return generation;
  }

  clearActiveStep() {
    this.activeStep = null;
  }

  isBusy() {
    return this.#gate.isBusy();
  }

  assertNoCommandInProgress() {
    this.#gate.assertIdle();
  }

  assertActiveStep(tutorial, step, generation) {
    if (!this.activeStep || this.activeStep.tutorialKey !== tutorial || this.activeStep.stepId !== step) {
      throw new AppError('step_inactive', 'this step is not the active workspace', { statusCode: 409 });
    }
    if (generation !== undefined && generation !== null && generation !== this.activeStep.generation) {
      throw new AppError('step_stale', 'step workspace is stale; reload the step', { statusCode: 409 });
    }
  }

  assertRuntimeAvailable() {
    if (!this.runtimeAvailable()) throw labUnconfiguredError();
  }

  assertStepWritable(tutorial, step, { generation } = {}) {
    this.assertActiveStep(tutorial, step, generation);
    this.assertRuntimeAvailable();
    if (!this.activeStep.editable) {
      throw notEditableError('this step cannot be edited yet');
    }
  }

  assertStepCommand(tutorial, step, { generation, requireEditable = false } = {}) {
    this.assertActiveStep(tutorial, step, generation);
    this.assertRuntimeAvailable();
    if (!requireEditable) return;
    if (!this.activeStep.editable || !this.activeStep.commandsAllowed) {
      throw notEditableError('complete earlier steps before running this command');
    }
  }

  assertShellInput(tutorial, step, { generation } = {}) {
    this.assertActiveStep(tutorial, step, generation);
    this.assertRuntimeAvailable();
    if (this.#gate.activeCommand) return;
    if (this.#gate.activeNotebook) {
      throw new AppError('command_busy', 'a notebook is still running', { statusCode: 409 });
    }
    if (!this.activeStep.editable || !this.activeStep.commandsAllowed) {
      throw notEditableError('this step cannot be edited yet');
    }
  }

  beginCommand(spec) {
    this.assertNoCommandInProgress();
    this.assertActiveStep(spec.tutorial, spec.step, spec.generation);
    this.#gate.beginCommand(spec);
  }

  finishCommand(token) {
    this.#gate.finishCommand(token);
  }

  beginShellCommand(spec) {
    this.assertNoCommandInProgress();
    this.assertActiveStep(spec.tutorial, spec.step, spec.generation);
    this.#gate.beginShellCommand(spec);
  }

  finishShellCommand(token) {
    this.#gate.finishShellCommand(token);
  }

  beginNotebook(spec) {
    this.assertNoCommandInProgress();
    this.assertActiveStep(spec.tutorial, spec.step, spec.generation);
    this.#gate.beginNotebook(spec);
  }

  finishNotebook(token) {
    this.#gate.finishNotebook(token);
  }
}
