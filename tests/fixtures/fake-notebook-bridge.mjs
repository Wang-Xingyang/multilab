#!/usr/bin/env node
import readline from 'node:readline';

const queue = [];
const waiters = [];
let inputClosed = false;

function push(command) {
  if (waiters.length) {
    const waiter = waiters.shift();
    waiter(command);
    return;
  }
  queue.push(command);
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const message = JSON.parse(trimmed);
    if (message && typeof message === 'object') push(message);
  } catch (error) {
    send({ type: 'bridge_error', code: 'invalid_request', message: `invalid bridge request: ${error.message}` });
  }
});
rl.on('close', () => {
  inputClosed = true;
  push({ op: '_eof' });
});

function nextCommand() {
  if (queue.length) return Promise.resolve(queue.shift());
  if (inputClosed) return Promise.resolve({ op: '_eof' });
  return new Promise(resolve => waiters.push(resolve));
}

function pollCommand() {
  if (queue.length) return queue.shift();
  if (inputClosed) return { op: '_eof' };
  return null;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let executionCount = 0;
let kernelStarted = false;

function sendKernelStatus(status) {
  send({ type: 'kernel_status', status });
}

function restartKernel(id) {
  executionCount = 0;
  sendKernelStatus('restarting');
  sendKernelStatus('starting');
  kernelStarted = true;
  sendKernelStatus('idle');
  send({ type: 'restarted', id });
}

function printLiterals(code) {
  const prints = [];
  const pattern = /\bprint\(\s*(['"])([\s\S]*?)\1\s*\)/g;
  let match;
  while ((match = pattern.exec(code)) !== null) {
    prints.push(match[2]);
  }
  return prints;
}

function outputForError(ename, evalue) {
  return {
    output_type: 'error',
    ename,
    evalue,
    traceback: [`${ename}: ${evalue}\n`],
    metadata: {},
  };
}

async function execute(command) {
  const id = command.id;
  const code = String(command.code ?? '');
  if (!kernelStarted) {
    sendKernelStatus('starting');
    kernelStarted = true;
    sendKernelStatus('idle');
  }
  send({ type: 'cell_started', id });
  sendKernelStatus('busy');
  executionCount += 1;
  const count = executionCount;
  send({ type: 'execute_input', id, execution_count: count });

  if (code.includes('bridge-crash')) {
    process.stderr.write('fake notebook bridge crashed\n');
    process.stderr.flush?.();
    process.exit(3);
  }

  const outputs = [];
  const sendOutput = (output) => {
    outputs.push(output);
    if (output.output_type !== 'stream') send({ type: 'display', id, output });
  };

  if (code.includes('emit-slow')) {
    const partial = { output_type: 'stream', name: 'stdout', text: 'partial\n', metadata: {} };
    send({ type: 'stream', id, name: 'stdout', text: 'partial\n', truncated: false });
    outputs.push(partial);
    await sleep(120);
    const second = { output_type: 'stream', name: 'stdout', text: 'partial-second\n', metadata: {} };
    send({ type: 'stream', id, name: 'stdout', text: 'partial-second\n', truncated: false });
    outputs.push(second);
    let interrupted = false;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const next = pollCommand();
      if (next) {
        if (next.op === 'interrupt') {
          interrupted = true;
          sendOutput(outputForError('KeyboardInterrupt', 'execution interrupted'));
          sendKernelStatus('idle');
          send({
            type: 'cell_done',
            id,
            status: 'error',
            execution_count: count,
            outputs,
            interrupted: true,
            truncated: false,
          });
          return null;
        }
        if (next.op === 'restart') {
          send({
            type: 'cell_done',
            id,
            status: 'aborted',
            execution_count: count,
            outputs,
            interrupted: false,
            truncated: false,
          });
          restartKernel(next.id);
          return null;
        }
        if (next.op === 'shutdown' || next.op === '_eof') {
          send({
            type: 'cell_done',
            id,
            status: 'aborted',
            execution_count: count,
            outputs,
            interrupted,
            truncated: false,
          });
          send({ type: 'shutdown' });
          return 'shutdown';
        }
      }
      await sleep(15);
    }
    sendOutput(outputForError('TimeoutError', 'fake slow cell timed out'));
  } else {
    if (code.includes('emit-stderr')) {
      send({ type: 'stream', id, name: 'stderr', text: 'fake-stderr\n', truncated: false });
      sendOutput({ output_type: 'stream', name: 'stderr', text: 'fake-stderr\n', metadata: {} });
    }
    if (code.includes('emit-clear')) {
      send({ type: 'clear_output', id });
    }
    for (const line of printLiterals(code)) {
      const text = `${line}\n`;
      send({ type: 'stream', id, name: 'stdout', text, truncated: false });
      sendOutput({ output_type: 'stream', name: 'stdout', text, metadata: {} });
    }
    if (code.includes('emit-result')) {
      sendOutput({
        output_type: 'execute_result',
        execution_count: count,
        metadata: {},
        data: { 'text/plain': '42' },
      });
    }
    if (code.includes('emit-html')) {
      sendOutput({
        output_type: 'display_data',
        metadata: {},
        data: { 'text/html': '<b>fake-html</b>' },
      });
    }
    if (code.includes('emit-error')) {
      sendOutput(outputForError('ValueError', 'fake failure'));
    }
  }

  const hadError = outputs.some(output => output.output_type === 'error');
  sendKernelStatus('idle');
  send({
    type: 'cell_done',
    id,
    status: hadError ? 'error' : 'ok',
    execution_count: count,
    outputs,
    interrupted: false,
    truncated: false,
  });
  return null;
}

send({ type: 'ready' });

while (true) {
  const command = await nextCommand();
  const op = command?.op;
  if (op === 'execute') {
    const result = await execute(command);
    if (result === 'shutdown') process.exit(0);
  } else if (op === 'interrupt') {
    send({ type: 'interrupted' });
  } else if (op === 'restart') {
    restartKernel(command.id);
  } else if (op === 'ping') {
    send({ type: 'pong', id: command.id });
  } else if (op === 'start') {
    sendKernelStatus('starting');
    kernelStarted = true;
    sendKernelStatus('idle');
    send({ type: 'started', id: command.id });
  } else if (op === 'shutdown' || op === '_eof') {
    send({ type: 'shutdown' });
    process.exit(0);
  } else {
    send({ type: 'bridge_error', id: command?.id, code: 'invalid_request', message: `unknown op: ${op}` });
  }
}
