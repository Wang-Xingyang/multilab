import crypto from 'crypto';
import { AppError } from '../http/AppError.js';
import { wsErrorPayload } from '../http/errorMiddleware.js';
import { withRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { runtimeProviderForSession } from '../runtime/RuntimeInstrumentation.js';
import {
  SHELL_EVENT_PROMPT,
  SHELL_EVENT_PROMPT_TEXT,
  SHELL_EVENT_START,
} from '../runtime/ShellEvents.js';
import { TUTORIAL_EVENT } from '../../shared/event-contract.js';

/**
 * One terminal WebSocket connection: lazy interactive shell attachment,
 * interactive command execution, and shell input/resize/interrupt routing.
 */
export class TerminalConnection {
  constructor({
    ws,
    runtimeManager,
    getRuntimeSession,
    commandService,
    saveService,
    pythonEnvironmentService = null,
    eventBus = null,
    runtimeTrace = null,
    getSimulatedLatencyMs = null,
  }) {
    if (!saveService) throw new Error('TerminalConnection requires saveService');
    this.ws = ws;
    this.runtimeManager = runtimeManager;
    this.getRuntimeSession = getRuntimeSession;
    this.commandService = commandService;
    this.saveService = saveService;
    this.pythonEnvironmentService = pythonEnvironmentService;
    this.eventBus = eventBus;
    this.runtimeTrace = runtimeTrace;
    this.getSimulatedLatencyMs = getSimulatedLatencyMs;
    this.terminal = null;
    this.terminalPromise = null;
    this.activeCommand = null;
    this.inputChain = Promise.resolve();
    this.shellScope = null;
    this.shellCycle = null;
    this.shellStateSent = null;
    this.shellEventQueue = [];
    this.shellProcessing = false;
    this.pendingShellInput = [];
    this.shellPromptText = null;
    this.pendingPromptRestore = null;
    this.closed = false;
  }

  send(payload) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(payload));
  }

  #syncShellBusy() {
    // `running` is a live shell command the interrupt button can cancel;
    // `syncing` is the post-prompt save/flush window that must stay busy for
    // gating but has no command left to interrupt.
    const phase = this.shellProcessing
      ? 'syncing'
      : (this.shellCycle ? 'running' : null);
    const nextKey = phase || 'idle';
    if (this.shellStateSent === nextKey) return;
    this.shellStateSent = nextKey;
    if (!this.closed) {
      this.send({ type: 'shell_state', busy: Boolean(phase), phase });
    }
  }

  open() {
    this.send({
      type: 'status',
      status: 'connected',
      sessionEpoch: this.eventBus?.sessionEpoch ?? null,
    });
    withRuntimeTraceReason('ws:terminal-attach', async () => {
      try {
        if (!this.runtimeManager.hasSession()) {
          this.send(wsErrorPayload(new AppError('lab_unconfigured', 'Lab not connected', { statusCode: 503 })));
          return;
        }
        const entry = await this.#ensureTerminal();
        if (!entry || this.closed) return;
        this.send({ type: 'ready' });
      } catch (e) {
        this.send(wsErrorPayload(e));
      }
    });
  }

  async #attachTerminalEntry() {
    const session = this.getRuntimeSession();
    await session.prepareSession();
    await session.prepareWorkspaceDir();
    const activeStep = this.saveService.activeStep || null;
    const activeTutorial = activeStep?.tutorialKey;
    const activePackageId = activeStep?.cfg?.id || activeTutorial;
    if (activePackageId) {
      await session.setTutorialDataId(activePackageId).catch(() => {});
    }
    if (activeTutorial && this.pythonEnvironmentService) {
      await this.pythonEnvironmentService.applyForTutorial(activeTutorial).catch(() => {});
    }
    const entry = { handle: null, exited: false };
    entry.handle = await session.attachTerminal({
      onOutput: (data) => {
        if (data) this.send({ type: 'output', data });
      },
      onExit: () => {
        entry.exited = true;
        if (this.terminal === entry) {
          this.terminal = null;
          this.pendingShellInput.length = 0;
          this.shellPromptText = null;
          this.pendingPromptRestore = null;
          this.#abortShellCycle('shell exited');
          if (!this.closed) this.send({ type: 'status', status: 'shell_exited' });
        }
      },
      onShellEvent: (event) => {
        const reason = event?.type === SHELL_EVENT_START
          ? 'terminal:command-start'
          : 'terminal:command-done';
        withRuntimeTraceReason(reason, () => this.#handleShellEvent(event));
      },
    });
    if (entry.exited || this.closed) {
      try { entry.handle?.close?.(); } catch { /* already gone */ }
      return null;
    }
    return entry;
  }

  #traceProvider() {
    try {
      const session = this.getRuntimeSession?.();
      const provider = runtimeProviderForSession(session, null);
      if (provider) return provider;
    } catch {
      // Runtime may be unavailable while a connection is closing.
    }
    return this.runtimeManager?.getActiveProviderKind?.() || 'local';
  }

  #simulatedLatencyMs() {
    const raw = typeof this.getSimulatedLatencyMs === 'function'
      ? this.getSimulatedLatencyMs()
      : 0;
    const ms = Number(raw);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  #shellScope() {
    if (this.shellScope) return this.shellScope;
    const active = this.saveService.activeStep || null;
    if (active?.tutorialKey && active?.stepId) {
      return {
        tutorial: active.tutorialKey,
        step: active.stepId,
        generation: active.generation,
      };
    }
    return null;
  }

  #recordShellTraceStart(cycle) {
    if (!cycle || cycle.traced) return;
    cycle.traced = true;
    this.runtimeTrace?.record({
      provider: cycle.provider,
      op: 'shellCommand',
      reason: 'terminal:command-start',
      durationMs: 0,
      ok: true,
      detail: 'started',
    });
  }

  #handleShellStart() {
    if (this.closed) return;
    const reserved = this.shellCycle;
    if (reserved) {
      // A submit already pre-acquired the gate; the shell's DEBUG trap only
      // confirms that a command actually began in that reserved cycle.
      if (!reserved.started) {
        reserved.started = true;
        this.#recordShellTraceStart(reserved);
      }
      return;
    }
    // Fallback for commands that started without a submit-time reservation
    // (typed-ahead lines or shell startup). Acquire the gate now; if the gate
    // is owned elsewhere, stop the command instead of running beside it.
    const scope = this.#shellScope();
    let gateToken = null;
    if (scope) {
      const token = crypto.randomUUID();
      try {
        this.saveService.beginShellCommand({
          tutorial: scope.tutorial,
          step: scope.step,
          generation: scope.generation,
          token,
        });
        gateToken = token;
      } catch (error) {
        this.send(wsErrorPayload(error));
        try { this.terminal?.handle?.interrupt?.(); } catch { /* terminal gone */ }
        return;
      }
    }
    const cycle = {
      token: gateToken,
      scope,
      provider: this.#traceProvider(),
      startedAt: performance.now(),
      simulatedMs: 0,
      started: true,
      traced: false,
    };
    this.shellCycle = cycle;
    this.#syncShellBusy();
    this.#recordShellTraceStart(cycle);
  }

  #finishShellTrace(cycle, { ok = true, error = null } = {}) {
    if (!cycle) return;
    this.runtimeTrace?.record({
      provider: cycle.provider,
      op: 'shellCommand',
      reason: 'terminal:command-done',
      durationMs: Math.max(0, performance.now() - cycle.startedAt),
      simulatedMs: cycle.simulatedMs,
      ok,
      detail: ok ? 'finished' : 'interrupted',
      ...(error ? { error } : {}),
    });
  }

  #abortShellCycle(reason) {
    const cycle = this.shellCycle;
    if (!cycle) return null;
    this.shellCycle = null;
    if (cycle.started) {
      this.#finishShellTrace(cycle, { ok: false, error: reason });
    }
    if (cycle.token) this.saveService.finishShellCommand(cycle.token);
    this.#syncShellBusy();
    return cycle;
  }

  #handleShellEvent(event) {
    if (this.closed || !event || typeof event !== 'object') return;
    if (event.type === SHELL_EVENT_PROMPT_TEXT) {
      this.#updateShellPromptText(event.text);
      return;
    }
    if (event.type !== SHELL_EVENT_START && event.type !== SHELL_EVENT_PROMPT) return;
    if (this.shellProcessing) {
      this.shellEventQueue.push(event);
      return;
    }
    this.#runShellEvent(event);
  }

  #runShellEvent(event) {
    // Process lifecycle events in order. Completion flushes asynchronously,
    // so a typed-ahead `start` waits for the previous prompt to release the
    // gate instead of racing it or being rejected as a second execution.
    const result = this.#processShellEvent(event);
    if (!result || typeof result.then !== 'function') {
      this.#syncShellBusy();
      return;
    }
    this.shellProcessing = true;
    this.#syncShellBusy();
    result
      .catch(() => {})
      .finally(() => {
        this.shellProcessing = false;
        while (!this.shellProcessing && this.shellEventQueue.length) {
          if (this.closed) {
            this.shellEventQueue.length = 0;
            this.pendingShellInput.length = 0;
            return;
          }
          this.#runShellEvent(this.shellEventQueue.shift());
        }
        if (!this.shellProcessing) this.#flushPendingShellInput();
        this.#syncShellBusy();
      });
  }

  #holdShellInput(payload) {
    this.pendingShellInput.push({
      tutorial: payload.tutorial,
      step: payload.step,
      generation: payload.generation,
      data: payload.data,
    });
  }

  #flushPendingShellInput() {
    if (this.closed || this.shellProcessing || !this.pendingShellInput.length) return;
    const pending = this.pendingShellInput.splice(0);
    for (const payload of pending) this.input(payload);
  }

  async #bufferShellInput(payload) {
    if (String(payload.data || '').includes('\x03')) {
      await this.interruptTerminal();
      return;
    }
    this.#holdShellInput(payload);
  }

  #processShellEvent(event) {
    if (this.closed) return undefined;
    if (event.type === SHELL_EVENT_START) {
      this.#handleShellStart();
      return undefined;
    }
    return this.#handleShellPrompt();
  }

  async #handleShellPrompt() {
    if (this.closed) return;
    const cycle = this.shellCycle;
    if (!cycle) return;
    this.shellCycle = null;
    if (!cycle.started) {
      // The reserved line never turned into a command (for example a bare
      // Enter at an idle prompt): release the gate without reporting work.
      if (cycle.token) this.saveService.finishShellCommand(cycle.token);
      return;
    }
    this.#finishShellTrace(cycle);
    const scope = cycle.scope;
    if (!scope) {
      if (cycle.token) this.saveService.finishShellCommand(cycle.token);
      return;
    }
    let completion;
    try {
      completion = await this.saveService.completeCommand({
        tutorial: scope.tutorial,
        step: scope.step,
        generation: scope.generation,
        shellToken: cycle.token,
      });
    } catch (error) {
      if (cycle.token) this.saveService.finishShellCommand(cycle.token);
      completion = { ok: false, error };
    }
    if (!completion.ok) {
      if (completion.error && !this.closed) {
        this.send(wsErrorPayload(completion.error));
      }
      return;
    }
    this.#publishShellCompletion(scope);
  }

  #publishShellCompletion(scope) {
    if (this.closed) return;
    this.saveService.notifyWorkspaceChanged({
      tutorial: scope.tutorial,
      step: scope.step,
      generation: scope.generation,
    });
    this.eventBus?.publish({
      type: TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED,
      tutorialId: scope.tutorial ?? null,
      stepId: scope.step ?? null,
      generation: scope.generation ?? null,
      data: {},
    });
  }

  #updateShellPromptText(text) {
    this.shellPromptText = typeof text === 'string' && text ? text : null;
    if (this.pendingPromptRestore === null || !this.shellPromptText || this.closed || !this.terminal) return;
    const prefix = this.pendingPromptRestore;
    this.pendingPromptRestore = null;
    this.send({ type: 'output', data: `${prefix}${this.shellPromptText}` });
  }

  #restoreShellPromptAfterCommand({ hadOutput, endedWithNewline }) {
    if (this.closed || !hadOutput || !this.terminal) return;
    const prefix = endedWithNewline ? '' : '\r\n';
    if (!this.shellPromptText) {
      this.pendingPromptRestore = prefix;
      return;
    }
    this.send({ type: 'output', data: `${prefix}${this.shellPromptText}` });
  }

  #ensureTerminal() {
    if (this.closed) return Promise.resolve(null);
    if (this.terminal) return Promise.resolve(this.terminal);
    if (!this.terminalPromise) {
      this.terminalPromise = (async () => {
        if (!this.runtimeManager.hasSession()) {
          throw new AppError('lab_unconfigured', 'Lab not connected', { statusCode: 503 });
        }
        const entry = await this.#attachTerminalEntry();
        if (!entry) {
          if (this.closed) return null;
          throw new AppError('terminal_exited', 'terminal exited; retry input', { statusCode: 503 });
        }
        if (this.closed) {
          try { entry.handle?.close?.(); } catch { /* already gone */ }
          return null;
        }
        this.terminal = entry;
        return entry;
      })().finally(() => { this.terminalPromise = null; });
    }
    return this.terminalPromise;
  }

  runCommand(msg) {
    if (this.activeCommand) {
      this.send(wsErrorPayload(new AppError('command_busy', 'a command is already running', { statusCode: 409 })));
      return Promise.resolve();
    }
    const { tutorial, step, command, generation } = msg;
    if (!tutorial || !step || !command) {
      this.send(wsErrorPayload(new AppError('invalid_request', 'tutorial, step and command required', { statusCode: 400 })));
      return Promise.resolve();
    }
    const token = crypto.randomUUID();
    const commandState = {
      token,
      handle: null,
      interruptRequested: false,
      finished: false,
    };
    this.activeCommand = commandState;
    let commandOutputSeen = false;
    let commandOutputEndedWithNewline = false;
    return (async () => {
      try {
        const started = await withRuntimeTraceReason(
          'ws:command',
          () => this.commandService.runInteractiveCommand({
            tutorial,
            step,
            command,
            generation,
            completionToken: token,
            hooks: {
              onOutput: (data) => {
                if (data) {
                  commandOutputSeen = true;
                  commandOutputEndedWithNewline = String(data).endsWith('\n');
                }
                this.send({ type: 'output', data });
              },
              onLivePreview: (payload) => {
                this.send(payload);
              },
              onError: (error) => {
                if (!this.closed) this.send(wsErrorPayload(error));
              },
              onDone: () => {
                if (commandState.finished) return;
                commandState.finished = true;
                if (this.activeCommand === commandState) this.activeCommand = null;
                this.#restoreShellPromptAfterCommand({
                  hadOutput: commandOutputSeen,
                  endedWithNewline: commandOutputEndedWithNewline,
                });
              },
            },
          })
        );
        if (commandState.finished || this.closed) {
          commandState.finished = true;
          try { started?.handle?.close?.(); } catch { /* already gone */ }
          this.saveService.finishCommand(token);
          return;
        }
        commandState.handle = started?.handle || null;
        if (commandState.interruptRequested) {
          try { commandState.handle?.interrupt?.(); } catch { /* already gone */ }
        }
        this.send({
          type: 'status',
          status: 'running_command',
          command,
          commandType: msg.commandType || null,
        });
      } catch (e) {
        if (!commandState.finished) {
          commandState.finished = true;
          if (this.activeCommand === commandState) this.activeCommand = null;
          this.send(wsErrorPayload(e));
          this.#restoreShellPromptAfterCommand({
            hadOutput: commandOutputSeen,
            endedWithNewline: commandOutputEndedWithNewline,
          });
        }
      }
    })();
  }

  input(payload) {
    this.inputChain = this.inputChain.then(() => withRuntimeTraceReason('ws:input', async () => {
      try {
        this.saveService.assertShellInput(payload.tutorial, payload.step, {
          generation: payload.generation,
        });
        const active = this.activeCommand;
        // Hold every shell byte until the prompt flush releases the gate.
        // Writing typed-ahead into the PTY during that window lets the next
        // command mutate the workspace while completeCommand is still reading it.
        if (!active && this.shellProcessing) {
          await this.#bufferShellInput(payload);
          return;
        }
        if (!active) {
          const activationTarget = {
            tutorial: payload.tutorial,
            step: payload.step,
            generation: payload.generation,
          };
          if (this.saveService.needsWorkspaceActivation(activationTarget)) {
            await this.saveService.activateActiveStepWorkspace(activationTarget);
          }
        }
        let target = active?.handle || null;
        if (!target) {
          const entry = await this.#ensureTerminal();
          if (!entry) return;
          target = entry.handle;
        }
        if (!this.activeCommand && this.shellProcessing) {
          await this.#bufferShellInput(payload);
          return;
        }
        this.shellScope = {
          tutorial: payload.tutorial,
          step: payload.step,
          generation: payload.generation,
        };
        const submit = !this.activeCommand && !this.shellCycle
          && /[\r\n]/.test(payload.data || '');
        const simulatedMs = this.#simulatedLatencyMs();
        let reserved = null;
        if (submit) {
          const scope = this.#shellScope();
          const now = performance.now();
          let gateToken = null;
          if (scope) {
            const token = crypto.randomUUID();
            try {
              this.saveService.beginShellCommand({
                tutorial: scope.tutorial,
                step: scope.step,
                generation: scope.generation,
                token,
              });
              gateToken = token;
            } catch (error) {
              // Reserve the gate before writing to the PTY so a rejected
              // submit never reaches the shell at all.
              this.send(wsErrorPayload(error));
              return;
            }
          }
          reserved = {
            token: gateToken,
            scope,
            provider: this.#traceProvider(),
            startedAt: now,
            simulatedMs,
            started: false,
            traced: false,
          };
          this.shellCycle = reserved;
          this.#syncShellBusy();
          if (simulatedMs > 0) {
            await new Promise(resolve => setTimeout(resolve, simulatedMs));
            if (this.closed || this.shellCycle !== reserved) return;
          }
        }
        if (target && payload.data) {
          try {
            target.write(payload.data);
          } catch (error) {
            if (reserved && this.shellCycle === reserved) {
              this.#abortShellCycle('terminal write failed');
            }
            throw error;
          }
        }
      } catch (e) {
        this.send(wsErrorPayload(e));
      }
    })).catch(() => {});
  }

  resize(cols, rows) {
    if (!cols || !rows) return Promise.resolve();
    return (async () => {
      try {
        const active = this.activeCommand;
        if (active?.handle) {
          await active.handle.resize(cols, rows);
        } else if (this.terminal) {
          await this.getRuntimeSession().resize(this.terminal.handle, cols, rows);
        }
      } catch { /* terminal gone */ }
    })();
  }

  hasActiveCommand() {
    return Boolean(this.activeCommand);
  }

  interruptCommand() {
    const active = this.activeCommand;
    if (!active) return;
    if (active.handle) {
      try { active.handle.interrupt(); } catch { /* already gone */ }
    } else {
      active.interruptRequested = true;
    }
  }

  hasTerminal() {
    return Boolean(this.terminal);
  }

  async interruptTerminal() {
    this.pendingShellInput.length = 0;
    if (!this.terminal) return;
    try { await this.getRuntimeSession().interrupt(this.terminal.handle); } catch { /* already gone */ }
  }

  close() {
    this.closed = true;
    this.shellStateSent = null;
    this.shellEventQueue.length = 0;
    this.pendingShellInput.length = 0;
    const cycle = this.#abortShellCycle('terminal closed');
    if (cycle?.started && cycle.scope) {
      this.saveService.markLabDirty({
        tutorial: cycle.scope.tutorial,
        step: cycle.scope.step,
        generation: cycle.scope.generation,
      });
    }
    const command = this.activeCommand;
    this.activeCommand = null;
    if (command) {
      try { command.handle?.close?.(); } catch { /* already gone */ }
      this.saveService.finishCommand(command.token);
    }
    if (this.terminal) {
      try { this.terminal.handle?.close?.(); } catch { /* already gone */ }
      this.terminal = null;
    }
  }
}
