#!/usr/bin/env node
/**
 * Real SSH lab acceptance and latency check.
 *
 * Usage:
 *   node tests/ssh-tests.mjs
 *   node tests/ssh-tests.mjs --label wsl --host 127.0.0.1 --port 2223 --user lab --password secret
 *   SSH_LAB_HOST=192.168.1.20 SSH_LAB_PORT=22 SSH_LAB_USER=student SSH_LAB_PASSWORD=secret \
 *     node tests/ssh-tests.mjs --json /tmp/ssh-vm.json
 *
 * With no target flags, connects to the local Docker lab fixture
 * (lab@127.0.0.1:2222, password lab-local-only-2026).
 *
 * The script starts an isolated MultiLab server with temporary HOME and state,
 * then verifies the real SSH path and records latency metrics. It overwrites
 * ~/.multilab/workspace for the target account's current step while running;
 * use a dedicated test account or an idle lab machine when benchmarking.
 */

import assert from 'assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');
const require = createRequire(path.join(ROOT, 'server/package.json'));
const { WebSocket } = require('ws');

const USAGE = `Usage: node tests/ssh-tests.mjs [options]

Options:
  --host <host>          SSH host (or SSH_LAB_HOST)
  --port <port>          SSH port (or SSH_LAB_PORT)
  --user <name>          SSH username (or SSH_LAB_USER)
  --password <secret>    SSH password (or SSH_LAB_PASSWORD)
  --label <name>         Name shown in the report (or SSH_LAB_LABEL)
  --json <path>          Write metrics JSON to a file (or SSH_TEST_JSON)
  --timeout <ms>         Request/step timeout (or SSH_TEST_TIMEOUT_MS, default 30000)
  --tree-timeout <ms>    File-tree refresh timeout (or SSH_TEST_TREE_TIMEOUT_MS, default 15000)
  --help                 Show this help

Defaults target the local Docker lab fixture: 127.0.0.1:2222, user lab,
password lab-local-only-2026.`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      out.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
if (args.json === true) {
  console.error('--json requires a file path');
  process.exit(2);
}

const explicitTarget = Boolean(args.host || process.env.SSH_LAB_HOST);
const target = {
  label: String(args.label || process.env.SSH_LAB_LABEL || (explicitTarget ? 'ssh-lab' : 'local-docker')),
  host: String(args.host || process.env.SSH_LAB_HOST || '127.0.0.1'),
  port: Number(args.port || process.env.SSH_LAB_PORT || (explicitTarget ? 22 : 2222)),
  username: String(args.user || process.env.SSH_LAB_USER || 'lab'),
  password: args.password ?? process.env.SSH_LAB_PASSWORD ?? (explicitTarget ? '' : 'lab-local-only-2026'),
};
if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
  console.error(`Invalid SSH port: ${target.port}`);
  process.exit(2);
}
if (!target.password) {
  console.error('SSH password is required: pass --password or set SSH_LAB_PASSWORD');
  process.exit(2);
}
const timeoutMs = Number(args.timeout || process.env.SSH_TEST_TIMEOUT_MS || 30000);
const treeTimeoutMs = Number(args['tree-timeout'] || process.env.SSH_TEST_TREE_TIMEOUT_MS || 15000);
const jsonPath = args.json
  ? path.resolve(String(args.json))
  : process.env.SSH_TEST_JSON
    ? path.resolve(process.env.SSH_TEST_JSON)
    : null;

const startRun = performance.now();
const startedAt = new Date().toISOString();
const metrics = {};
const details = {};
let passed = 0;
let failed = 0;
const failures = [];
let tmpHome = null;
let tmpState = null;
let services = null;
let server = null;
let wss = null;
let baseUrl = '';
let wsState = null;

function roundMs(value) {
  return Math.max(0, Math.round(value * 10) / 10);
}

function setMetric(name, value) {
  metrics[name] = roundMs(value);
  return metrics[name];
}

function recordMetric(name, started) {
  return setMetric(name, performance.now() - started);
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error.message}`);
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

async function api(method, route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: response.status, body: json, text };
}

function connectionPayload(password = target.password) {
  return {
    host: target.host,
    port: target.port,
    username: target.username,
    password,
  };
}

function openTerminalWs() {
  return new Promise((resolve, reject) => {
    const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws`;
    const ws = new WebSocket(wsUrl);
    const state = { ws, output: '', messages: [], listeners: new Set(), ready: false };
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.terminate(); } catch { /* already closed */ }
      reject(new Error('WebSocket ready timeout'));
    }, timeoutMs);
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'output') state.output += msg.data;
      state.messages.push(msg);
      if (!settled && msg.type === 'ready') {
        settled = true;
        state.ready = true;
        clearTimeout(timer);
        resolve(state);
      } else if (!settled && msg.type === 'error') {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`WebSocket error ${msg.code || ''}: ${msg.message || ''}`));
      }
      for (const listener of [...state.listeners]) listener(msg);
    });
    ws.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    ws.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('WebSocket closed before ready'));
    });
  });
}

function waitForWsMessage(predicate, { fromIndex = 0, timeout = timeoutMs, label = 'WebSocket message' } = {}) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  const state = wsState;
  const existing = state.messages.slice(fromIndex).find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${label}`));
    }, timeout);
    const onMessage = (msg) => {
      if (!predicate(msg)) return;
      cleanup();
      resolve(msg);
    };
    const cleanup = () => {
      clearTimeout(timer);
      state.listeners.delete(onMessage);
    };
    state.listeners.add(onMessage);
  });
}

function waitForTerminalCompletion(fromIndex = 0, { timeout = timeoutMs, label = 'terminal completion' } = {}) {
  return waitForWsMessage(
    msg => msg.type === 'tutorial_event' && msg.event?.type === 'terminal.command-completed',
    { fromIndex, timeout, label }
  );
}

function waitForOutput(predicate, { from = 0, timeout = timeoutMs, label = 'terminal output' } = {}) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  const state = wsState;
  if (predicate(state.output.slice(from))) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${label}`));
    }, timeout);
    const onMessage = () => {
      if (!predicate(state.output.slice(from))) return;
      cleanup();
      resolve();
    };
    const cleanup = () => {
      clearTimeout(timer);
      state.listeners.delete(onMessage);
    };
    state.listeners.add(onMessage);
  });
}

function sendTerminalInput(data, generation) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  wsState.ws.send(JSON.stringify({
    type: 'input',
    tutorial: 'c-debug-lab',
    step: '02-first-program',
    generation,
    data,
  }));
}

function sendNotebookMessage(payload) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  wsState.ws.send(JSON.stringify(payload));
}

function sendNotebookInput(data, generation) {
  sendNotebookMessage({
    type: 'input',
    tutorial: 'notebook-workbench-lab',
    step: '02-edit-and-run',
    generation,
    data,
  });
}

function collectNotebookJob(requestId, { timeout = timeoutMs } = {}) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  const state = wsState;
  return new Promise((resolve, reject) => {
    const events = [];
    let done = false;
    const cleanup = () => {
      done = true;
      clearTimeout(timer);
      state.listeners.delete(onMessage);
    };
    const onMessage = (msg) => {
      if (done) return;
      if (msg.type !== 'notebook_event' || msg.requestId !== requestId) return;
      events.push(msg);
      if (msg.event === 'job_done') {
        cleanup();
        resolve(events);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for notebook job ${requestId} (${events.length} events)`));
    }, timeout);
    state.listeners.add(onMessage);
  });
}

function waitForCondition(predicate, { timeout = timeoutMs, label = 'condition', interval = 50 } = {}) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const check = () => {
      let ok = false;
      try { ok = Boolean(predicate()); } catch { ok = false; }
      if (ok) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`timeout waiting for ${label}`));
        return;
      }
      setTimeout(check, interval);
    };
    check();
  });
}

function waitForTreeVisibleFromFsChange(probeName, started, { timeout = treeTimeoutMs, onNotify } = {}) {
  assert.ok(wsState, 'terminal WebSocket is not open');
  const state = wsState;
  return new Promise((resolve, reject) => {
    let done = false;
    let fetching = false;
    let notified = false;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for file tree to show ${probeName}`));
    }, timeout);
    const cleanup = () => {
      done = true;
      clearTimeout(timer);
      state.listeners.delete(onMessage);
    };
    const checkTree = async () => {
      if (done || fetching) return;
      fetching = true;
      try {
        const response = await fetch(`${baseUrl}/api/fs/ls?path=/home/student/workspace&tree=1&depth=2`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.ok) {
          const body = await response.json();
          if (Array.isArray(body.entries) && body.entries.some(entry => entry.name === probeName)) {
            if (done) return;
            cleanup();
            resolve();
          }
        }
      } catch {
        // next tutorial_event or timeout handles it
      } finally {
        fetching = false;
      }
    };
    const onMessage = (msg) => {
      if (msg.type !== 'tutorial_event' || msg.event?.type !== 'workspace.changed') return;
      if (!notified) {
        notified = true;
        onNotify?.(performance.now() - started);
      }
      checkTree();
    };
    state.listeners.add(onMessage);
  });
}

async function main() {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-home-'));
  tmpState = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-state-'));
  process.env.HOME = tmpHome;

  const { loadConfig } = await import('../server/config.js');
  const { createServices } = await import('../server/composition.js');
  const { startRuntimeServer } = await import('../server/runtimeServer.js');

  const config = loadConfig({
    RUNTIME_STATE_DIR: tmpState,
    TUTORIALS_DIR,
    PORT: '0',
  });
  services = createServices(config);
  const runtime = await startRuntimeServer(services);
  server = runtime.server;
  wss = runtime.wss;
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  let generation = null;
  let remoteWorkspace = null;
  let remoteHome = null;
  let notebookGeneration = null;
  let notebookEnvironment = null;

  console.log(`\nMultiLab SSH lab check: ${target.label} (${target.username}@${target.host}:${target.port})\n`);

  await test('wrong password maps to ssh_auth_failed', async () => {
    const res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(`${target.password}-wrong`),
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 502, res.text);
    assert.equal(res.body?.code, 'ssh_auth_failed', res.text);
  });

  await test('SSH connection succeeds', async () => {
    const started = performance.now();
    const res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(),
      tutorial: 'c-debug-lab',
    });
    recordMetric('connect', started);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    assert.equal(res.body?.selected_environment, 'ssh');
    assert.equal(res.body?.connection?.connected, true);
    assert.equal(res.body?.connection?.ready, true);
  });

  await test('failed SSH reconnect keeps the active SSH connection', async () => {
    let res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(`${target.password}-wrong`),
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 502, res.text);
    assert.equal(res.body?.code, 'ssh_auth_failed', res.text);
    const diag = await api('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.body?.runtime?.provider, 'ssh');
    assert.equal(diag.body?.runtime?.session_ready, true);
    assert.equal(diag.body?.connection?.connected, true);
    assert.equal(diag.body?.connection?.ready, true);
    assert.equal(diag.body?.connection?.error_code, 'ssh_auth_failed');
    const connection = await api('GET', '/api/lab/connection');
    assert.equal(connection.status, 200, connection.text);
    assert.equal(connection.body?.connected, true);
    assert.equal(connection.body?.has_password, true);
  });

  await test('diagnostics probes remote tools', async () => {
    const started = performance.now();
    const res = await api('GET', '/api/diagnostics?tutorial=c-debug-lab');
    recordMetric('diagnostics', started);
    assert.equal(res.status, 200, res.text);
    const runtime = res.body?.runtime;
    assert.equal(runtime?.provider, 'ssh');
    const probe = runtime?.probe;
    assert.equal(probe?.implemented, true, JSON.stringify(probe));
    assert.equal(probe?.details?.connected, true, JSON.stringify(probe));
    remoteWorkspace = probe?.details?.workspace || null;
    remoteHome = probe?.details?.home || null;
    assert.ok(remoteWorkspace, 'probe did not report remote workspace');
    assert.ok(remoteHome, 'probe did not report remote home');
    const checks = probe?.details?.checks || [];
    assert.ok(checks.length > 0);
    assert.ok(checks.every(check => typeof check.name === 'string' && typeof check.found === 'boolean'));
    const tools = probe.details?.commands || {};
    for (const check of checks) {
      assert.ok(typeof tools[check.name] === 'string' && tools[check.name].length > 0,
        `probe did not report a version for ${check.name}`);
    }
    details.remote = {
      home: remoteHome,
      workspace: remoteWorkspace,
      tools,
      checks,
    };
  });

  await test('step load prepares c-debug-lab exercise', async () => {
    let res = await api('POST', '/api/steps/load', { tutorial: 'c-debug-lab', step: '01-pipeline' });
    assert.equal(res.status, 200, res.text);
    const started = performance.now();
    res = await api('POST', '/api/steps/load', { tutorial: 'c-debug-lab', step: '02-first-program' });
    recordMetric('step.load', started);
    assert.equal(res.status, 200, res.text);
    generation = res.body?.generation;
    assert.ok(Number.isInteger(generation), `generation missing: ${res.text}`);
    res = await api('POST', '/api/steps/solution', {
      tutorial: 'c-debug-lab',
      step: '02-first-program',
      generation,
    });
    assert.equal(res.status, 200, res.text);
  });

  await test('captured test command passes over SSH', async () => {
    const started = performance.now();
    const res = await api('POST', '/api/commands/run', {
      tutorial: 'c-debug-lab',
      step: '02-first-program',
      command: 'test',
      generation,
    });
    recordMetric('command.test', started);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.passed, true, res.body?.output || res.text);
    assert.match(res.body.output || '', /PASS:/);
  });

  await test('terminal WebSocket becomes ready', async () => {
    const started = performance.now();
    wsState = await openTerminalWs();
    recordMetric('ws.ready', started);
    assert.equal(wsState.ready, true);
  });

  await test('interactive run streams output over SSH', async () => {
    assert.ok(wsState, 'terminal WebSocket is not open');
    const fromOutput = wsState.output.length;
    const fromMessages = wsState.messages.length;
    const started = performance.now();
    wsState.ws.send(JSON.stringify({
      type: 'command',
      tutorial: 'c-debug-lab',
      step: '02-first-program',
      command: 'run',
      generation,
    }));
    const done = await waitForWsMessage(
      msg => (msg.type === 'tutorial_event'
        && msg.event?.type === 'command.finished'
        && msg.event?.data?.terminal === 'interactive')
        || msg.type === 'error',
      { fromIndex: fromMessages, label: 'interactive run completion' }
    );
    recordMetric('command.runWs', started);
    assert.notEqual(done.type, 'error', JSON.stringify(done));
    assert.equal(done.event.data.exitCode, 0);
    assert.match(wsState.output.slice(fromOutput), /Hello, C Lab!/);
  });

  await test('terminal roundtrip reports remote workspace and hostname', async () => {
    assert.ok(wsState, 'terminal WebSocket is not open');
    const from = wsState.output.length;
    const fromMessages = wsState.messages.length;
    const started = performance.now();
    sendTerminalInput(
      `printf 'MLAB-RTT-%s|%s|%s\\n' "$(date +%s%N)" "$PWD" "$(uname -n)"\n`,
      generation
    );
    await waitForOutput(
      slice => /MLAB-RTT-\d+\|/.test(slice),
      { from, label: 'terminal roundtrip' }
    );
    await waitForTerminalCompletion(fromMessages, { label: 'terminal roundtrip completion' });
    recordMetric('terminal.roundtrip', started);
    const output = stripAnsi(wsState.output.slice(from));
    const match = output.match(/MLAB-RTT-\d+\|([^|\r\n]+)\|([^\r\n]+)/);
    assert.ok(match, `missing terminal output: ${JSON.stringify(output.slice(-300))}`);
    const cwd = match[1].trim();
    const hostname = match[2].trim();
    assert.equal(cwd, remoteWorkspace);
    details.remote.hostname = hostname;
  });

  await test('terminal shell cycles are traced over real SSH', async () => {
    const res = await api('GET', '/api/dev/trace?limit=500');
    assert.equal(res.status, 200, res.text);
    const entries = res.body?.entries || [];
    const shell = entries.filter(entry => entry.op === 'shellCommand');
    assert.ok(
      shell.some(entry => entry.reason === 'terminal:command-start'
        && entry.provider === 'ssh'
        && entry.detail === 'started'),
      `missing shellCommand start trace: ${JSON.stringify(shell)}`
    );
    assert.ok(
      shell.some(entry => entry.reason === 'terminal:command-done'
        && entry.provider === 'ssh'
        && entry.detail === 'finished'),
      `missing shellCommand completion trace: ${JSON.stringify(shell)}`
    );
  });

  await test('file tree lists remote workspace', async () => {
    const started = performance.now();
    const res = await api('GET', '/api/fs/ls?path=/home/student/workspace&tree=1&depth=2');
    recordMetric('tree.list', started);
    assert.equal(res.status, 200, res.text);
    assert.ok(Array.isArray(res.body?.entries), res.text);
    assert.ok(res.body.entries.some(entry => entry.name === 'hello.c'));
  });

  await test('terminal-created file appears in file tree', async () => {
    assert.ok(wsState, 'terminal WebSocket is not open');
    const probe = `ssh-tree-probe-${Date.now()}.txt`;
    const started = performance.now();
    const fromMessages = wsState.messages.length;
    const visible = waitForTreeVisibleFromFsChange(probe, started, {
      onNotify: (elapsed) => {
        if (metrics['tree.fsChangeNotify'] === undefined) setMetric('tree.fsChangeNotify', elapsed);
      },
    });
    sendTerminalInput(`printf 'x\\n' > '${probe}'\n`, generation);
    await visible;
    await waitForTerminalCompletion(fromMessages, { label: 'tree probe completion' });
    recordMetric('tree.terminalCreateToVisible', started);
    const fromCleanup = wsState.output.length;
    const fromCleanupMessages = wsState.messages.length;
    sendTerminalInput(`rm -f '${probe}'; printf 'MLAB-%s-%s\\n' CLEAN TREE\n`, generation);
    await waitForOutput(
      slice => /MLAB-CLEAN-TREE/.test(slice),
      { from: fromCleanup, label: 'tree probe cleanup' }
    );
    await waitForTerminalCompletion(fromCleanupMessages, { label: 'tree probe cleanup completion' });
  });

  await test('terminal file edit flushes to the host snapshot over SSH', async () => {
    assert.ok(wsState, 'terminal WebSocket is not open');
    const probe = `ssh-file-probe-${Date.now()}.txt`;
    const filePath = `/home/student/workspace/${probe}`;
    const marker = `ssh-file-marker-${Date.now()}`;
    const content = `${marker}\n`;
    const fromWrite = wsState.output.length;
    const fromWriteMessages = wsState.messages.length;
    let started = performance.now();
    sendTerminalInput(`printf '${marker}\\n' > '${probe}'; printf 'MLAB-FILE-WRITTEN\\n'\n`, generation);
    await waitForOutput(
      slice => /MLAB-FILE-WRITTEN/.test(slice),
      { from: fromWrite, label: 'file probe write' }
    );
    await waitForTerminalCompletion(fromWriteMessages, { label: 'file probe write completion' });
    recordMetric('file.write', started);

    started = performance.now();
    const res = await api('POST', '/api/fs/read', { path: filePath });
    recordMetric('file.read', started);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.content, content);

    const from = wsState.output.length;
    const fromMessages = wsState.messages.length;
    sendTerminalInput(`rm -f '${probe}'; printf 'MLAB-%s-%s\\n' FILE CLEANED\n`, generation);
    await waitForOutput(
      slice => /MLAB-FILE-CLEANED/.test(slice),
      { from, label: 'file probe cleanup' }
    );
    await waitForTerminalCompletion(fromMessages, { label: 'file probe cleanup completion' });
  });

  await test('disconnect returns to offline and reconnect restores SSH', async () => {
    if (wsState?.ws) {
      try { wsState.ws.close(); } catch { /* already closed */ }
      wsState = null;
    }
    let res = await api('POST', '/api/lab/disconnect', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, null);
    assert.equal(res.body?.selected_environment, null);
    assert.equal(res.body?.connection?.connected, false);
    assert.equal(res.body?.connection?.has_password, false);

    res = await api('POST', '/api/lab/connect', {
      host: target.host,
      port: target.port,
      username: target.username,
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.body?.code, 'ssh_auth_missing');

    const started = performance.now();
    res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(),
      tutorial: 'c-debug-lab',
    });
    recordMetric('reconnect', started);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    assert.equal(res.body?.selected_environment, 'ssh');
    assert.equal(res.body?.connection?.connected, true);
    const diag = await api('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(diag.body?.runtime?.provider, 'ssh');
  });

  await test('notebook-workbench-lab loads over SSH and discovers the remote Python environment', async () => {
    let res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(),
      tutorial: 'notebook-workbench-lab',
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    res = await api('POST', '/api/steps/load', { tutorial: 'notebook-workbench-lab', step: '01-notebook-tour' });
    assert.equal(res.status, 200, res.text);
    const started = performance.now();
    res = await api('POST', '/api/steps/load', { tutorial: 'notebook-workbench-lab', step: '02-edit-and-run' });
    recordMetric('notebook.stepLoad', started);
    assert.equal(res.status, 200, res.text);
    notebookGeneration = res.body?.generation;
    assert.ok(Number.isInteger(notebookGeneration), `generation missing: ${res.text}`);
    assert.ok(
      (res.body?.files || []).some(file => file.name === 'analysis.ipynb'),
      `notebook file missing: ${res.text}`
    );

    const envStarted = performance.now();
    res = await api('GET', '/api/runtime/python-environments?tutorial=notebook-workbench-lab&refresh=1');
    recordMetric('notebook.envList', envStarted);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    assert.equal(res.body?.session_ready, true);
    const environments = res.body?.environments || [];
    notebookEnvironment = environments.find(env => env.key === 'system:python3') || null;
    assert.ok(notebookEnvironment, `system python3 missing: ${JSON.stringify(environments)}`);
    assert.equal(notebookEnvironment.ipykernel, true, JSON.stringify(notebookEnvironment));
    assert.equal(notebookEnvironment.jupyterClient, true, JSON.stringify(notebookEnvironment));
    details.notebook = {
      python: notebookEnvironment.python,
      version: notebookEnvironment.version,
      environments: environments.map(env => env.key),
    };
  });

  await test('notebook-workbench-lab selects the remote Python environment and probes packages', async () => {
    const started = performance.now();
    const res = await api('POST', '/api/runtime/python-environment', {
      tutorial: 'notebook-workbench-lab',
      key: 'system:python3',
    });
    recordMetric('notebook.envSelect', started);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    assert.equal(res.body?.selected?.key, 'system:python3');
    assert.equal(res.body?.selected?.ipykernel, true);

    const diag = await api('GET', '/api/diagnostics?tutorial=notebook-workbench-lab');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.body?.runtime?.python_environments?.selected?.key, 'system:python3');
    const probe = diag.body?.runtime?.probe;
    assert.equal(probe?.ok, true, JSON.stringify(probe?.details));
    assert.equal(probe?.details?.connected, true, JSON.stringify(probe?.details));
  });

  await test('notebook kernel executes cells on the SSH lab', async () => {
    wsState = await openTerminalWs();
    const requestId = 'ssh-nb-exec';
    const eventsPromise = collectNotebookJob(requestId, { timeout: Math.max(timeoutMs, 45000) });
    const started = performance.now();
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
      cells: [{
        index: 1,
        source: 'import sys, numpy as np\nprint("EXE:" + sys.executable)\nprint("NUMPY:" + np.__version__)\nprint("SUM:", int(np.array([1, 2, 3]).sum()))\n',
      }],
    });
    const events = await eventsPromise;
    recordMetric('notebook.execute', started);
    assert.equal(events.at(-1).status, 'ok', JSON.stringify(events));
    const cellDone = events.find(event => event.event === 'cell_done');
    assert.equal(cellDone?.status, 'ok');
    const stdout = events
      .filter(event => event.event === 'stream' && event.name === 'stdout')
      .map(event => event.text)
      .join('');
    assert.ok(notebookEnvironment?.python, 'notebook environment was not discovered');
    assert.ok(
      stdout.includes(`EXE:${notebookEnvironment.python}`),
      `kernel did not run in the remote environment: ${JSON.stringify(stdout)}`
    );
    assert.match(stdout, /NUMPY:\d+\.\d+/);
    assert.match(stdout, /SUM: 6/);
    details.notebook.executed = { stdout: stdout.trim() };
  });

  await test('notebook interrupt stops a running cell over SSH', async () => {
    const requestId = 'ssh-nb-interrupt';
    const eventsPromise = collectNotebookJob(requestId, { timeout: Math.max(timeoutMs, 45000) });
    const fromIndex = wsState.messages.length;
    const started = performance.now();
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
      cells: [{ index: 1, source: 'import time\nprint("TICKING", flush=True)\ntime.sleep(30)\n' }],
    });
    await waitForWsMessage(
      msg => msg.type === 'notebook_event'
        && msg.requestId === requestId
        && msg.event === 'stream'
        && String(msg.text).includes('TICKING'),
      { fromIndex, timeout: 30000, label: 'notebook streaming output' }
    );
    sendNotebookMessage({
      type: 'notebook_interrupt',
      requestId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
    });
    const events = await eventsPromise;
    recordMetric('notebook.interrupt', started);
    assert.equal(
      events.at(-1).status,
      'interrupted',
      JSON.stringify(events.map(event => ({ event: event.event, status: event.status })))
    );
  });

  await test('notebook restart resets the kernel over SSH', async () => {
    const requestId = 'ssh-nb-restart';
    const fromIndex = wsState.messages.length;
    const started = performance.now();
    sendNotebookMessage({
      type: 'notebook_restart',
      requestId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
    });
    await waitForWsMessage(
      msg => msg.type === 'notebook_event'
        && msg.requestId === requestId
        && msg.event === 'kernel_status'
        && msg.status === 'idle',
      { fromIndex, timeout: Math.max(timeoutMs, 45000), label: 'notebook restart idle' }
    );
    recordMetric('notebook.restart', started);

    const execId = 'ssh-nb-after-restart';
    const eventsPromise = collectNotebookJob(execId, { timeout: Math.max(timeoutMs, 30000) });
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: execId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
      cells: [{ index: 2, source: 'print("RESTARTED")\n' }],
    });
    const events = await eventsPromise;
    assert.equal(events.at(-1).status, 'ok', JSON.stringify(events));
    const input = events.find(event => event.event === 'execute_input');
    assert.equal(input?.executionCount, 1);
    const stdout = events.filter(event => event.event === 'stream').map(event => event.text).join('');
    assert.match(stdout, /RESTARTED/);
  });

  await test('SSH drop closes the running kernel session and auto-recovers', async () => {
    const session = services.sshRuntimeProvider.session;
    assert.ok(session.client, 'expected an active SSH client');
    const started = performance.now();
    session.client.end();
    await waitForCondition(
      () => services.sshRuntimeProvider.describeConnection().connected === false,
      { label: 'SSH disconnect detection' }
    );
    await waitForCondition(
      () => services.notebookKernelService.status().kernel === 'idle',
      { label: 'notebook bridge closes after SSH drop' }
    );

    const requestId = 'ssh-nb-recover';
    const eventsPromise = collectNotebookJob(requestId, { timeout: Math.max(timeoutMs, 45000) });
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId,
      tutorial: 'notebook-workbench-lab',
      step: '02-edit-and-run',
      generation: notebookGeneration,
      cells: [{ index: 1, source: 'print("RECOVERED")\n' }],
    });
    const events = await eventsPromise;
    recordMetric('notebook.sshRecovery', started);
    assert.equal(events.at(-1).status, 'ok', JSON.stringify(events));
    const stdout = events.filter(event => event.event === 'stream').map(event => event.text).join('');
    assert.match(stdout, /RECOVERED/);
    const connection = services.sshRuntimeProvider.describeConnection();
    assert.equal(connection.connected, true);
    assert.equal(connection.ready, true);
  });

  await test('closing the notebook WebSocket cleans up remote kernel processes', async () => {
    assert.ok(wsState, 'terminal WebSocket is not open');
    wsState.ws.close();
    wsState = null;
    await waitForCondition(
      () => services.notebookKernelService.status().kernel === 'idle'
        && !services.notebookKernelService.isBusy(),
      { label: 'kernel shutdown after WebSocket close' }
    );
    wsState = await openTerminalWs();
    const probeCommand = `printf 'MLAB-IPY-%s-%s-END\\n' "$(ps -eo args= | grep -c '[i]pykernel_launcher' || true)" "$(ps -eo args= | grep -c '[m]ultilab-notebook.bridge-' || true)"\n`;
    let check = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const from = wsState.output.length;
      sendNotebookInput(probeCommand, notebookGeneration);
      await waitForOutput(
        slice => /MLAB-IPY-\d+-\d+-END/.test(stripAnsi(slice)),
        { from, timeout: 5000, label: 'kernel residue check' }
      );
      const matches = [...stripAnsi(wsState.output).matchAll(/MLAB-IPY-(\d+)-(\d+)-END/g)];
      check = matches.at(-1) || null;
      if (check && check[1] === '0' && check[2] === '0') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(check, `kernel check output missing: ${wsState.output.slice(-400)}`);
    assert.equal(check[1], '0', `remote ipykernel still running: ${wsState.output.slice(-400)}`);
    assert.equal(check[2], '0', `remote bridge still running: ${wsState.output.slice(-400)}`);
  });

  await test('dev simulated SSH setting does not leak into an active real SSH runtime', async () => {
    let res = await api('POST', '/api/dev/settings', { simulate_ssh: true });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.dev?.simulate_ssh, true);

    res = await api('POST', '/api/lab/disconnect', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    res = await api('POST', '/api/lab/local', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'local');

    let diag = await api('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.body?.runtime?.provider, 'local');
    assert.equal(diag.body?.runtime?.simulated_ssh, true);
    assert.equal(diag.body?.runtime?.simulated_ssh_latency_ms, 120);
    assert.equal(diag.body?.connection?.connected, false);

    res = await api('POST', '/api/lab/connect', {
      host: target.host,
      port: target.port,
      username: target.username,
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.body?.code, 'ssh_auth_missing');

    res = await api('POST', '/api/lab/connect', {
      ...connectionPayload(),
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
    assert.equal(res.body?.selected_environment, 'ssh');
    assert.equal(res.body?.connection?.connected, true);

    diag = await api('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.body?.runtime?.provider, 'ssh');
    assert.equal(diag.body?.runtime?.simulated_ssh, false);
    assert.equal(diag.body?.runtime?.simulated_ssh_latency_ms, 0);
    assert.equal(diag.body?.connection?.connected, true);
    assert.equal(diag.body?.player?.simulated_ssh, false);

    const connection = await api('GET', '/api/lab/connection');
    assert.equal(connection.status, 200, connection.text);
    assert.equal(connection.body?.runtime?.provider, 'ssh');
    assert.equal(connection.body?.runtime?.simulated_ssh, false);
    assert.equal(connection.body?.player?.simulated_ssh, false);

    res = await api('POST', '/api/dev/settings', { simulate_ssh: false });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body?.provider, 'ssh');
  });
}

let fatal = null;
try {
  await main();
} catch (error) {
  fatal = error;
  failed += 1;
  failures.push(`fatal: ${error.message}`);
  console.error(`\nFatal: ${error.stack || error.message}`);
} finally {
  if (wsState?.ws) {
    try { wsState.ws.terminate(); } catch { /* already closed */ }
    wsState = null;
  }
  if (wss) {
    for (const client of wss.clients) {
      try { client.terminate(); } catch { /* already closed */ }
    }
    await new Promise(resolve => wss.close(resolve));
  }
  if (services) {
    services.workspaceService.stopExternalWatch();
    await services.sshRuntimeProvider.disconnect().catch(() => {});
    await services.runtimeManager.clearSession().catch(() => {});
  }
  if (server) {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
  }
  if (tmpHome) await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  if (tmpState) await fs.rm(tmpState, { recursive: true, force: true }).catch(() => {});
}

const metricOrder = [
  'connect',
  'diagnostics',
  'step.load',
  'command.test',
  'ws.ready',
  'command.runWs',
  'terminal.roundtrip',
  'tree.list',
  'tree.fsChangeNotify',
  'tree.terminalCreateToVisible',
  'file.write',
  'file.read',
  'reconnect',
  'notebook.stepLoad',
  'notebook.envList',
  'notebook.envSelect',
  'notebook.execute',
  'notebook.interrupt',
  'notebook.restart',
  'notebook.sshRecovery',
];
const presentMetrics = metricOrder.filter(name => metrics[name] !== undefined);
if (presentMetrics.length) {
  console.log('\nLatency metrics (ms):');
  for (const name of presentMetrics) {
    console.log(`  ${name.padEnd(30)} ${String(metrics[name]).padStart(9)}`);
  }
}

const durationMs = roundMs(performance.now() - startRun);
const report = {
  target: {
    label: target.label,
    host: target.host,
    port: target.port,
    username: target.username,
  },
  started_at: startedAt,
  duration_ms: durationMs,
  passed,
  failed,
  failures,
  metrics_ms: metrics,
  details,
  node: process.version,
  platform: process.platform,
};
if (jsonPath) {
  await fs.mkdir(path.dirname(jsonPath), { recursive: true });
  await fs.writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`\nJSON report: ${jsonPath}`);
}

console.log(`\nSSH lab check: ${passed} passed, ${failed} failed`);
if (failures.length) console.log(`Failures:\n  - ${failures.join('\n  - ')}`);
process.exit(failed || fatal ? 1 : 0);
