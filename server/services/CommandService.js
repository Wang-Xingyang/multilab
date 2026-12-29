import { validateSafePath } from './PathPolicy.js';
import { AppError } from '../http/AppError.js';
import { stepAllowsReadOnlyCommand } from '../../shared/step-state-machine.js';
import { capturedTimeoutMs } from '../runtime/RuntimeContract.js';
import { MAX_PREVIEW_ASSET_BYTES } from './PreviewAssetService.js';
import {
  PREVIEW_OUTPUT_ENTRY,
  PREVIEW_OUTPUT_ENV,
} from '../runtime/PreviewOutput.js';
import crypto from 'crypto';
import { canInlineScript } from './CommandScriptDeployment.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

export class CommandService {
  constructor({
    packageService,
    runtimeManager,
    runtimeSession = null,
    securityPolicyService = null,
    saveService,
    scriptDeployment = null,
    generatedPreview = null,
    livePreview = null,
    pythonEnvironment = null,
    eventBus = null,
  }) {
    if (!saveService) throw new Error('CommandService requires saveService');
    this.packageService = packageService;
    this.runtimeManager = runtimeManager;
    this.runtimeSession = runtimeSession;
    this.securityPolicyService = securityPolicyService;
    this.saveService = saveService;
    this.scriptDeployment = scriptDeployment;
    this.generatedPreview = generatedPreview;
    this.livePreview = livePreview;
    this.applyPythonEnvironment = pythonEnvironment
      ? tutorialId => pythonEnvironment.applyForTutorial(tutorialId).catch(() => {})
      : async () => {};
    this.eventBus = eventBus;
  }

  #publishCommandEvent(type, scope, data) {
    this.eventBus?.publish({
      type,
      tutorialId: scope.tutorialId,
      stepId: scope.stepId,
      generation: scope.generation,
      data,
    });
  }

  /** Returns the script path plus options to pass to the call that runs it. */
  async #deployScript(session, step, command, script) {
    if (this.scriptDeployment) {
      const deployed = await this.scriptDeployment.ensureScript({
        session,
        stepId: step,
        commandId: command,
        script,
        allowInline: true,
      });
      return {
        path: deployed.path,
        runOpts: typeof deployed.inlineContent === 'string' ? { scriptContent: deployed.inlineContent } : {},
      };
    }
    const remotePath = session.tempScriptPath(step, command);
    if (canInlineScript(session, script)) {
      return { path: remotePath, runOpts: { scriptContent: String(script ?? '') } };
    }
    await session.uploadScript(script, remotePath);
    return { path: remotePath, runOpts: {} };
  }

  async runCapturedCommand(args) {
    return this.saveService.runExclusive(() => this.#runCapturedCommand(args));
  }

  async #runCapturedCommand({ tutorial, step, command, generation = null }) {
    validateSafePath(tutorial);
    validateSafePath(step);
    validateSafePath(command);

    await this.authorizeCommand({ tutorial });
    await this.applyPythonEnvironment(tutorial);
    const commandSpec = await this.packageService.getStepCommandScript(tutorial, step, command);
    if (commandSpec.command.terminal === 'interactive') {
      throw new AppError(
        'interactive_command_required',
        'interactive command must run through WebSocket terminal',
        { statusCode: 400 }
      );
    }
    await this.saveService.assertStepCommand(tutorial, step, {
      generation,
      requireEditable: !stepAllowsReadOnlyCommand(commandSpec.step, commandSpec.command.type),
    });

    const commandToken = crypto.randomUUID();
    this.saveService.beginCommand({ tutorial, step, generation, token: commandToken });
    let completionHandled = false;
    try {
      await this.saveService.activateActiveStepWorkspace({ tutorial, step, generation, reuseReady: true });
      const session = await this.ensureRuntimeSession();
      await session.setTutorialDataId(commandSpec.cfg?.id || tutorial);
      const deployed = await this.#deployScript(session, step, command, commandSpec.script);
      const isPreviewCommand = commandSpec.command.type === 'preview';
      let previewDir = null;
      if (isPreviewCommand) {
        previewDir = this.generatedPreview
          ? await this.generatedPreview.begin({
            session,
            tutorialKey: tutorial,
            stepId: step,
            generation,
          })
          : await session.preparePreviewOutput();
      }
      const runOpts = { timeoutMs: capturedTimeoutMs(commandSpec.command), ...deployed.runOpts };
      if (previewDir) {
        runOpts.env = { [PREVIEW_OUTPUT_ENV]: previewDir };
      }
      const scope = { tutorialId: tutorial, stepId: step, generation };
      const commandMeta = {
        command,
        commandType: commandSpec.command.type,
        terminal: 'captured',
      };
      const startedAt = Date.now();
      this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_STARTED, scope, {
        ...commandMeta,
        startedAt,
      });
      let result;
      try {
        result = await session.runCaptured(deployed.path, runOpts);
      } catch (error) {
        const completion = await this.saveService.completeCommand({
          tutorial,
          step,
          generation,
          commandToken,
        });
        completionHandled = true;
        if (!completion.ok) {
          if (completion.error) {
            console.warn(`[commands] progress sync after failed command also failed: ${completion.error.message}`);
          }
          throw error;
        }
        this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_FINISHED, scope, {
          ...commandMeta,
          startedAt,
          finishedAt: Date.now(),
          exitCode: null,
          passed: false,
          outcome: 'error',
        });
        throw error;
      }
      const passed = result.exitCode === 0;
      const completion = await this.saveService.completeCommand({
        tutorial,
        step,
        generation,
        commandToken,
        work: commandSpec.command.type === 'test'
          ? () => this.saveService.recordTestResult(tutorial, step, passed)
          : null,
      });
      completionHandled = true;
      if (!completion.ok) throw completion.error;
      const progress = commandSpec.command.type === 'test' ? completion.value : null;
      this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_FINISHED, scope, {
        ...commandMeta,
        startedAt,
        finishedAt: Date.now(),
        exitCode: result.exitCode,
        passed,
        outcome: 'completed',
      });
      const output = (result.stdout + (result.stderr ? '\n' + result.stderr : '')).trim();
      let preview = null;
      if (isPreviewCommand && previewDir) {
        if (this.generatedPreview) {
          preview = await this.generatedPreview.complete({
            session,
            tutorialKey: tutorial,
            stepId: step,
            generation,
          });
        } else {
          try {
            const stat = await session.statPreviewOutput(PREVIEW_OUTPUT_ENTRY, {
              maxBytes: MAX_PREVIEW_ASSET_BYTES,
            });
            if (stat) preview = { kind: 'directory', entry: PREVIEW_OUTPUT_ENTRY };
          } catch {
            preview = null;
          }
        }
      }
      return {
        command,
        exitCode: result.exitCode,
        passed,
        output,
        ...(progress ? { progress } : {}),
        ...(preview ? { preview } : {}),
      };
    } finally {
      if (!completionHandled) this.saveService.finishCommand(commandToken);
    }
  }

  async runInteractiveCommand({
    tutorial,
    step,
    command,
    generation = null,
    completionToken = null,
    hooks = {},
  }) {
    validateSafePath(tutorial);
    validateSafePath(step);
    validateSafePath(command);

    await this.authorizeCommand({ tutorial });
    await this.applyPythonEnvironment(tutorial);
    const commandSpec = await this.packageService.getStepCommandScript(tutorial, step, command);
    if (commandSpec.command.terminal === 'captured') {
      throw new AppError(
        'captured_command_required',
        'captured command must run through /api/commands/run',
        { statusCode: 400 }
      );
    }
    await this.saveService.assertStepCommand(tutorial, step, {
      generation,
      requireEditable: !stepAllowsReadOnlyCommand(commandSpec.step, commandSpec.command.type),
    });
    if (completionToken) {
      this.saveService.beginCommand({
        tutorial,
        step,
        generation,
        token: completionToken,
      });
    }

    let livePreview = null;
    try {
      await this.saveService.activateActiveStepWorkspace({ tutorial, step, generation, reuseReady: true });
      const ensured = await this.ensureRuntime();
      await ensured.session.setTutorialDataId(commandSpec.cfg?.id || tutorial);
      const deployed = await this.#deployScript(ensured.session, step, command, commandSpec.script);
      if (commandSpec.command.type === 'preview' && this.livePreview) {
        livePreview = this.livePreview.begin({
          session: ensured.session,
          tutorialKey: tutorial,
          stepId: step,
          generation,
          commandToken: completionToken || null,
          command,
          onState: payload => hooks.onLivePreview?.(payload),
        });
      }
      const scope = { tutorialId: tutorial, stepId: step, generation };
      const commandMeta = {
        command,
        commandType: commandSpec.command.type,
        terminal: 'interactive',
      };
      const startedAt = Date.now();
      this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_STARTED, scope, {
        ...commandMeta,
        startedAt,
      });
      let finished = false;
      let handle;
      try {
        handle = await ensured.session.attachCommand(deployed.path, {
          ...deployed.runOpts,
          onOutput: (data) => {
            if (livePreview) {
              livePreview.observeOutput(data).catch(() => {});
            }
            hooks.onOutput?.(data);
          },
          onDone: (exitCode) => {
            if (finished) return;
            finished = true;
            livePreview?.stop();
            const finishedAt = Date.now();
            const finalize = (completion) => {
              if (completion?.ok) {
                this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_FINISHED, scope, {
                  ...commandMeta,
                  startedAt,
                  finishedAt,
                  exitCode,
                  passed: exitCode === 0,
                  outcome: 'completed',
                });
              } else if (completion?.error) {
                try { hooks.onError?.(completion.error); } catch { /* listener failed */ }
              }
              hooks.onDone?.(exitCode);
            };
            Promise.resolve()
              .then(() => this.saveService.completeCommand({
                tutorial,
                step,
                generation,
                commandToken: completionToken,
              }))
              .catch(error => {
                if (completionToken) this.saveService.finishCommand(completionToken);
                return { ok: false, error };
              })
              .then(finalize);
          },
        });
      } catch (error) {
        if (!finished) {
          finished = true;
          this.#publishCommandEvent(TUTORIAL_EVENT.COMMAND_FINISHED, scope, {
            ...commandMeta,
            startedAt,
            finishedAt: Date.now(),
            exitCode: null,
            passed: false,
            outcome: 'error',
          });
        }
        throw error;
      }
      if (livePreview && handle) {
        const closeHandle = handle.close.bind(handle);
        handle.close = () => {
          livePreview?.stop();
          return closeHandle();
        };
      }
      return {
        command,
        handle,
      };
    } catch (error) {
      livePreview?.stop();
      if (completionToken) this.saveService.finishCommand(completionToken);
      throw error;
    }
  }

  async authorizeCommand({ tutorial }) {
    if (!this.securityPolicyService) return null;
    return this.securityPolicyService.authorizeCommand({ tutorial });
  }

  async ensureRuntime() {
    if (this.runtimeManager) {
      return {
        session: this.runtimeManager.getSession(),
        replaced: false,
      };
    }
    return {
      session: this.runtimeSession,
      replaced: false,
    };
  }

  async ensureRuntimeSession() {
    const ensured = await this.ensureRuntime();
    return ensured.session;
  }
}
