import { AppError } from '../http/AppError.js';

const KINDS = {
  command: {
    field: 'activeCommand',
    busyMessage: 'a command is already running',
  },
  shell: {
    field: 'activeShellCommand',
    busyMessage: 'a shell command is still running',
  },
  notebook: {
    field: 'activeNotebook',
    busyMessage: 'a notebook is still running',
  },
};
const KIND_NAMES = Object.keys(KINDS);

/**
 * Mutual exclusion between host-save-mutating executions: declared commands,
 * persistent-shell commands and notebook kernel jobs. Step transitions, saves
 * and archive import/export consult the same gate.
 */
export class ExecutionGate {
  constructor() {
    this.activeCommand = null;
    this.activeShellCommand = null;
    this.activeNotebook = null;
  }

  #field(kind) {
    const spec = KINDS[kind];
    if (!spec) throw new Error(`unknown execution kind: ${kind}`);
    return spec.field;
  }

  isBusy() {
    return Boolean(this.activeCommand || this.activeShellCommand || this.activeNotebook);
  }

  assertIdle() {
    for (const kind of KIND_NAMES) {
      if (this[KINDS[kind].field]) {
        throw new AppError('command_busy', KINDS[kind].busyMessage, { statusCode: 409 });
      }
    }
  }

  begin(kind, { tutorial, step, generation, token }) {
    this.assertIdle();
    this[this.#field(kind)] = { tutorial, step, generation, token };
  }

  finish(kind, token) {
    const field = this.#field(kind);
    if (!this[field]) return;
    if (token && this[field].token !== token) return;
    this[field] = null;
  }

  beginCommand(spec) {
    this.begin('command', spec);
  }

  finishCommand(token) {
    this.finish('command', token);
  }

  beginShellCommand(spec) {
    this.begin('shell', spec);
  }

  finishShellCommand(token) {
    this.finish('shell', token);
  }

  beginNotebook(spec) {
    this.begin('notebook', spec);
  }

  finishNotebook(token) {
    this.finish('notebook', token);
  }
}
