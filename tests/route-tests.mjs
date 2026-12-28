import assert from 'assert/strict';
import fs from 'fs/promises';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { loadConfig } from '../server/config.js';
import { createServices } from '../server/composition.js';
import { createRuntimeServer, listenRuntimeServer } from '../server/runtimeServer.js';
import { LocalRuntimeProvider } from '../server/runtime/LocalRuntimeProvider.js';
import { RuntimeSession } from '../server/runtime/RuntimeProvider.js';
import { SimulatedSshRuntimeProvider } from '../server/runtime/SimulatedSshRuntimeProvider.js';
import { attachSocketServer } from '../server/ws/socketServer.js';
import { TerminalConnection } from '../server/ws/TerminalConnection.js';
import { RuntimeTrace } from '../server/runtime/RuntimeTrace.js';
import { TUTORIAL_EVENT, TUTORIAL_EVENT_MESSAGE_TYPE } from '../shared/event-contract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');
const FAKE_NOTEBOOK_PYTHON = path.join(ROOT, 'tests', 'fixtures', 'fake-notebook-bridge.mjs');
const requireFromServer = createRequire(path.join(ROOT, 'server/package.json'));
const { WebSocket } = requireFromServer('ws');
const express = requireFromServer('express');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${e.stack || e.message}`);
  }
}

async function startIsolatedServer(services) {
  const runtime = createRuntimeServer(services);
  try {
    await listenRuntimeServer(runtime.server);
  } catch (error) {
    await closeIsolatedServer(runtime).catch(() => {});
    throw error;
  }
  return runtime;
}

async function closeIsolatedServer(runtime) {
  if (!runtime) return;
  for (const client of runtime.wss.clients) {
    try { client.terminate(); } catch { /* already closed */ }
  }
  await new Promise(resolve => runtime.wss.close(resolve));
  await new Promise(resolve => {
    runtime.server.close(resolve);
    runtime.server.closeAllConnections?.();
  });
}

function wsOpenError(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      reject(new Error('websocket timeout'));
    }, 5000);
    ws.on('open', () => {
      clearTimeout(timer);
      try { ws.terminate(); } catch {}
      resolve();
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

function wsCollect(url, count) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      reject(new Error(`websocket timeout; got ${JSON.stringify(messages)}`));
    }, 5000);
    ws.on('message', raw => {
      messages.push(JSON.parse(raw.toString()));
      if (messages.length >= count) {
        clearTimeout(timer);
        try { ws.terminate(); } catch {}
        resolve(messages);
      }
    });
    ws.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

const tmpState = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-'));
const config = loadConfig({
  RUNTIME_STATE_DIR: tmpState,
  TUTORIALS_DIR,
  PORT: '0',
});
const services = createServices(config);
const runtime = await startIsolatedServer(services);
const { server, wss } = runtime;
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const wsUrl = `ws://127.0.0.1:${server.address().port}/ws`;

async function request(method, route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

async function waitUntil(predicate, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`timeout waiting for ${label}`);
}

function connectNotebookWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch { /* ignore */ }
      reject(new Error('websocket open timeout'));
    }, 5000);
    ws.on('message', raw => {
      try { messages.push(JSON.parse(raw.toString())); } catch { /* ignore */ }
    });
    ws.on('open', () => {
      clearTimeout(timer);
      resolve({ ws, messages });
    });
    ws.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function collectNotebookJob(client, requestId, timeoutMs = 10000) {
  const events = [];
  let cursor = client.messages.length;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const fresh = client.messages.slice(cursor);
    cursor = client.messages.length;
    for (const message of fresh) {
      if (message.type !== 'notebook_event' || message.requestId !== requestId) continue;
      events.push(message);
      if (message.event === 'job_done') return events;
    }
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`timeout collecting notebook job ${requestId}: ${JSON.stringify(events)}`);
}

async function waitForNotebookEvent(client, predicate, timeoutMs = 5000, label = 'notebook event') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = client.messages.find(message => (
      message.type === 'notebook_event' && predicate(message)
    ));
    if (match) return match;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(client.messages.slice(-20))}`);
}

async function createFakePackage(id, version, hex, { withSave = true } = {}) {
  const digest = `sha256:${hex}`;
  const segment = `sha256-${hex}`;
  const root = path.join(config.packageLibraryDir, id, version, segment);
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(
    path.join(root, 'package.lock.json'),
    JSON.stringify({ id, version, digest, package_format: 'mlab', files: [] }, null, 2) + '\n'
  );
  const saveRoot = path.join(config.runtimeStateDir, 'saves', id, version, segment);
  if (withSave) {
    await fs.mkdir(path.join(saveRoot, 'steps', '01', 'files'), { recursive: true });
    await fs.writeFile(path.join(saveRoot, 'steps', '01', 'files', 'hello.c'), 'int main(){return 0;}\n');
  }
  return { id, version, digest, root, saveRoot };
}

console.log('\n--- HTTP routes ---');

await test('step snapshot views flush dirty lab changes before reading the host save', async () => {
  const { StepSnapshotView } = await import('../server/services/StepSnapshotView.js');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-snapshot-view-'));
  try {
    const saveDir = path.join(tmp, 'save');
    await fs.mkdir(saveDir, { recursive: true });
    const resetHost = async () => {
      await fs.rm(path.join(saveDir, 'flushed.c'), { force: true });
      await fs.writeFile(path.join(saveDir, 'host.c'), 'host\n');
    };
    const applySnapshot = async () => {
      await fs.rm(path.join(saveDir, 'host.c'), { force: true });
      await fs.writeFile(path.join(saveDir, 'flushed.c'), 'flushed\n');
    };
    await resetHost();
    const calls = [];
    let labDirty = false;
    let pendingLabFlush = false;
    let executionBusy = false;
    const activeStep = {
      tutorialKey: 'c-debug-lab',
      stepId: '01',
      generation: 7,
      editable: true,
      cfg: {},
      step: { id: '01' },
    };
    const session = {
      activeStep,
      isBusy: () => executionBusy,
    };
    const workspaceService = {
      resolveTarget(dir) {
        const root = '/home/student/workspace';
        const target = !dir || dir === root
          ? root
          : (dir.startsWith(`${root}/`) ? dir : `${root}/${String(dir).replace(/^\/+/, '')}`);
        return { root, target, relative: target === root ? '' : target.slice(root.length + 1) };
      },
      isLabDirty() { return labDirty; },
      async waitForLabFlush() {
        calls.push(['waitFlush']);
        if (!pendingLabFlush) return;
        pendingLabFlush = false;
        labDirty = false;
        await applySnapshot();
      },
      async flushLabToHost() {
        calls.push(['flush']);
        labDirty = false;
        await applySnapshot();
      },
    };
    const view = new StepSnapshotView({
      session,
      workspaceService,
      repository: { saveDir: () => saveDir },
      archives: {},
    });
    const listedNames = result => result.files.map(file => file.name);
    const treeNames = result => result.entries.map(entry => entry.name);
    const hasFlush = () => calls.some(call => call[0] === 'flush');
    const hasWait = () => calls.some(call => call[0] === 'waitFlush');

    const listed = await view.listActiveStepFiles();
    assert.deepEqual(listedNames(listed), ['host.c']);
    const tree = await view.listActiveStepTree({ depth: 2 });
    assert.deepEqual(treeNames(tree), ['host.c']);
    const read = await view.readActiveStepFile('/home/student/workspace/host.c');
    assert.equal(read.content, 'host\n');
    assert.equal(read.path, '/home/student/workspace/host.c');
    assert.equal(hasWait() || hasFlush(), false, 'clean lab workspace reads the host save directly');

    labDirty = true;
    pendingLabFlush = false;
    calls.length = 0;
    const flushedList = await view.listActiveStepFiles();
    assert.deepEqual(listedNames(flushedList), ['flushed.c']);
    assert.ok(hasWait());
    assert.ok(hasFlush(), 'dirty lab workspace is flushed before reading the snapshot');
    assert.ok(
      calls.findIndex(call => call[0] === 'waitFlush') < calls.findIndex(call => call[0] === 'flush')
    );

    labDirty = true;
    pendingLabFlush = false;
    await resetHost();
    calls.length = 0;
    const flushedRead = await view.readActiveStepFile('/home/student/workspace/flushed.c');
    assert.equal(flushedRead.content, 'flushed\n');
    assert.ok(hasFlush());

    labDirty = true;
    pendingLabFlush = true;
    await resetHost();
    calls.length = 0;
    const waitedTree = await view.listActiveStepTree({ depth: 2 });
    assert.deepEqual(treeNames(waitedTree), ['flushed.c']);
    assert.ok(hasWait());
    assert.equal(hasFlush(), false, 'an in-flight readback already cleared labDirty');

    executionBusy = true;
    labDirty = true;
    pendingLabFlush = false;
    await resetHost();
    calls.length = 0;
    const busyList = await view.listActiveStepFiles();
    assert.deepEqual(listedNames(busyList), ['host.c']);
    assert.ok(hasWait());
    assert.equal(hasFlush(), false, 'busy execution suppresses external lab flush');

    session.activeStep = null;
    await assert.rejects(
      () => view.listActiveStepFiles(),
      error => error.code === 'lab_unconfigured' && error.statusCode === 503
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('GET /api/tutorials lists development package', async () => {
  const res = await request('GET', '/api/tutorials');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.tutorials));
  assert.ok(res.json.tutorials.some(tu => tu.source_key === 'c-debug-lab'));
  assert.ok(res.json.expectedDir);
});

await test('GET /api/tutorials/:id returns tutorial detail', async () => {
  const res = await request('GET', '/api/tutorials/c-debug-lab');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.steps));
  assert.ok(res.json.steps.length > 0);
  assert.equal(typeof res.json.package_digest, 'string');
  assert.ok(res.json.progress);
});

await test('notebook routes expose notebook_file and persist .ipynb save/check/reset/solution', async () => {
  const id = 'zz-notebook-route-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-notebook-'));
  let localRuntime = null;
  let localServices = null;
  let localProvider = null;
  const makeNotebook = ({ heading = 'Template', code = 'print("template")', output = 'template-output' } = {}) => ({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    cells: [
      {
        cell_type: 'markdown',
        id: 'md000001',
        metadata: {},
        source: [`# ${heading}\n`],
      },
      {
        cell_type: 'code',
        id: 'code0001',
        metadata: {},
        execution_count: 3,
        source: [`${code}\n`],
        outputs: [
          {
            output_type: 'stream',
            name: 'stdout',
            text: [`${output}\n`],
          },
          {
            output_type: 'execute_result',
            execution_count: 3,
            metadata: {},
            data: { 'text/plain': ['42'] },
          },
        ],
      },
    ],
  });
  const templateText = `${JSON.stringify(makeNotebook(), null, 1)}\n`;
  const solutionText = `${JSON.stringify(makeNotebook({
    heading: 'Solution',
    code: 'print("solution")',
    output: 'solution-output',
  }), null, 1)}\n`;
  try {
    await fs.rm(pkg, { recursive: true, force: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-notebook', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-notebook', 'solution'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-plain', 'files'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id,
      version: '1.0.0',
      title: 'Notebook route fixture',
      description: 'fixture',
      language: 'python',
      default_panels: ['tutorial', 'notebook'],
      steps: [
        {
          id: '01-notebook',
          title: 'Notebook',
          entry_file: 'note.txt',
          notebook_file: 'analysis.ipynb',
          commands: [],
        },
        {
          id: '02-plain',
          title: 'Plain',
          entry_file: 'other.txt',
          commands: [],
        },
      ],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'instructions.md'), 'Notebook fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'files', 'note.txt'), 'fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'files', 'analysis.ipynb'), templateText);
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'solution', 'analysis.ipynb'), solutionText);
    await fs.writeFile(path.join(pkg, 'steps', '02-plain', 'instructions.md'), 'Plain fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '02-plain', 'files', 'other.txt'), 'other\n');

    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
    });
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await lreq('GET', `/api/tutorials/${id}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.steps[0].notebook_file, 'analysis.ipynb');
    assert.equal(res.json.steps[1].notebook_file, null);
    assert.equal(res.json.ui_panels?.has?.notebook, true);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-notebook' });
    assert.equal(res.status, 200, res.text);
    const generation = res.json.generation;
    let loadedNotebook = res.json.files.find(file => file.name === 'analysis.ipynb');
    assert.ok(loadedNotebook, 'loaded notebook file');
    assert.equal(loadedNotebook.content, templateText);
    assert.ok(loadedNotebook.version.startsWith('sha256:'));
    const templateVersion = loadedNotebook.version;

    res = await lreq('POST', '/api/steps/check-files', {
      tutorial: id,
      step: '01-notebook',
      generation,
      files: ['analysis.ipynb'],
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files[0].exists, true);
    assert.equal(res.json.files[0].content, templateText);
    assert.equal(res.json.files[0].version, templateVersion);

    const editedNotebook = makeNotebook({
      heading: 'Edited',
      code: 'print("edited")',
      output: 'edited-output',
    });
    editedNotebook.cells.push({
      cell_type: 'raw',
      id: 'raw00001',
      metadata: {},
      source: ['raw notes\n'],
    });
    const editedText = `${JSON.stringify(editedNotebook, null, 1)}\n`;
    res = await lreq('POST', '/api/steps/save', {
      tutorial: id,
      step: '01-notebook',
      generation,
      files: [{ name: 'analysis.ipynb', content: editedText, baseVersion: templateVersion }],
    });
    assert.equal(res.status, 200, res.text);
    loadedNotebook = res.json.files.find(file => file.name === 'analysis.ipynb');
    assert.equal(loadedNotebook.content, editedText);
    assert.notEqual(loadedNotebook.version, templateVersion);
    const editedVersion = loadedNotebook.version;
    const notebookSavePath = path.join(
      localConfig.runtimeStateDir, 'saves', id, 'dev', 'steps', '01-notebook', 'files', 'analysis.ipynb'
    );
    assert.equal(await fs.readFile(notebookSavePath, 'utf8'), editedText);

    const staleText = `${JSON.stringify(makeNotebook({ heading: 'Stale' }), null, 1)}\n`;
    res = await lreq('POST', '/api/steps/save', {
      tutorial: id,
      step: '01-notebook',
      generation,
      files: [{ name: 'analysis.ipynb', content: staleText, baseVersion: templateVersion }],
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.json.code, 'file_conflict');
    assert.equal(res.json.conflicts[0].name, 'analysis.ipynb');
    assert.equal(res.json.conflicts[0].content, editedText);
    assert.equal(res.json.conflicts[0].version, editedVersion);
    assert.equal(await fs.readFile(notebookSavePath, 'utf8'), editedText);

    res = await lreq('POST', '/api/steps/check-files', {
      tutorial: id,
      step: '01-notebook',
      generation,
      files: ['analysis.ipynb'],
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files[0].content, editedText);
    assert.equal(res.json.files[0].version, editedVersion);

    res = await lreq('POST', '/api/steps/solution', {
      tutorial: id,
      step: '01-notebook',
      generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files.find(file => file.name === 'analysis.ipynb').content, solutionText);
    assert.equal(await fs.readFile(notebookSavePath, 'utf8'), solutionText);

    res = await lreq('POST', '/api/steps/reset', {
      tutorial: id,
      step: '01-notebook',
      generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files.find(file => file.name === 'analysis.ipynb').content, templateText);
    assert.equal(await fs.readFile(notebookSavePath, 'utf8'), templateText);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '02-plain' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files.some(file => file.name.endsWith('.ipynb')), false);
  } finally {
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('notebook WebSocket executes cells, streams events, saves outputs and cleans up the kernel', async () => {
  const id = 'zz-notebook-ws-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-notebook-ws-'));
  let localRuntime = null;
  let localServices = null;
  let localProvider = null;
  let client = null;
  const makeNotebook = () => ({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        cell_type: 'markdown',
        id: 'md000001',
        metadata: {},
        source: ['# Notebook websocket fixture\n'],
      },
      {
        cell_type: 'code',
        id: 'code0001',
        metadata: {},
        execution_count: null,
        source: ['print("placeholder")\n'],
        outputs: [],
      },
      {
        cell_type: 'code',
        id: 'code0002',
        metadata: {},
        execution_count: null,
        source: ['# second cell\n'],
        outputs: [],
      },
    ],
  });
  const templateText = `${JSON.stringify(makeNotebook(), null, 1)}\n`;
  try {
    await fs.chmod(FAKE_NOTEBOOK_PYTHON, 0o755);
    await fs.rm(pkg, { recursive: true, force: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-notebook', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-plain', 'files'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id,
      version: '1.0.0',
      title: 'Notebook websocket fixture',
      description: 'fixture',
      language: 'python',
      default_panels: ['tutorial', 'notebook'],
      steps: [
        {
          id: '01-notebook',
          title: 'Notebook',
          inherit_mode: 'template',
          needs_edit: true,
          notebook_file: 'analysis.ipynb',
          commands: [],
        },
        {
          id: '02-plain',
          title: 'Plain',
          inherit_mode: 'template',
          needs_edit: false,
          entry_file: 'note.txt',
          commands: [],
        },
      ],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'instructions.md'), 'Notebook fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-notebook', 'files', 'analysis.ipynb'), templateText);
    await fs.writeFile(path.join(pkg, 'steps', '02-plain', 'instructions.md'), 'Plain fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '02-plain', 'files', 'note.txt'), 'plain\n');

    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
      MULTILAB_NOTEBOOK_PYTHON: FAKE_NOTEBOOK_PYTHON,
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
      notebookPython: FAKE_NOTEBOOK_PYTHON,
    });
    localProvider.session.home = home;
    localProvider.session.rcFile = path.join(home, '.multilab', 'bashrc');
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => (
      path.join(scriptsDir, `${stepId}.${commandId}.py`)
    );
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    localProvider.session.home = home;
    localProvider.session.rcFile = path.join(home, '.multilab', 'bashrc');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-notebook' });
    assert.equal(res.status, 200, res.text);
    const generation = res.json.generation;
    let notebookEntry = res.json.files.find(file => file.name === 'analysis.ipynb');
    assert.ok(notebookEntry, 'loaded notebook file');
    assert.equal(notebookEntry.content, templateText);

    client = await connectNotebookWs(`ws://127.0.0.1:${localRuntime.server.address().port}/ws`);
    const sendNotebookMessage = payload => client.ws.send(JSON.stringify(payload));

    const badPromise = collectNotebookJob(client, 'ws-bad');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-bad',
      cells: [{ index: 1, source: 'print("x")\n' }],
    });
    const badEvents = await badPromise;
    assert.equal(badEvents.find(event => event.event === 'error')?.code, 'invalid_request');
    assert.equal(badEvents.at(-1).event, 'job_done');
    assert.equal(badEvents.at(-1).status, 'error');

    const plainPromise = collectNotebookJob(client, 'ws-plain');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-plain',
      tutorial: id,
      step: '02-plain',
      generation,
      cells: [{ index: 1, source: 'print("x")\n' }],
    });
    const plainEvents = await plainPromise;
    assert.equal(plainEvents.find(event => event.event === 'error')?.code, 'notebook_not_available');
    assert.equal(plainEvents.at(-1).event, 'job_done');
    assert.equal(plainEvents.at(-1).status, 'error');

    const runPromise = collectNotebookJob(client, 'ws-run-1');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-run-1',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 1, source: 'print("ws-hello")\nemit-stderr\nemit-result\n' }],
    });
    const runEvents = await runPromise;
    assert.ok(runEvents.some(event => event.event === 'kernel_status' && event.status === 'starting'));
    assert.ok(runEvents.some(event => event.event === 'cell_started' && event.cellIndex === 1));
    assert.ok(runEvents.some(event => event.event === 'execute_input' && event.executionCount === 1));
    assert.ok(runEvents.some(event => (
      event.event === 'stream' && event.name === 'stdout' && event.text === 'ws-hello\n'
    )));
    assert.ok(runEvents.some(event => (
      event.event === 'stream' && event.name === 'stderr' && event.text === 'fake-stderr\n'
    )));
    const display = runEvents.find(event => event.event === 'display');
    assert.equal(display.output.output_type, 'execute_result');
    assert.deepEqual(display.output.data, { 'text/plain': '42' });
    const runCellDone = runEvents.find(event => event.event === 'cell_done');
    assert.equal(runCellDone.status, 'ok');
    assert.equal(runCellDone.executionCount, 1);
    assert.equal(runCellDone.outputs.length, 3);
    assert.equal(runEvents.at(-1).event, 'job_done');
    assert.equal(runEvents.at(-1).status, 'ok');
    const notebookTrace = () => localServices.runtimeTrace.snapshot({ limit: 400 }).entries;
    assert.ok(notebookTrace().some(entry => (
      entry.op === 'notebookExecute' && entry.reason === 'notebook:execute' && entry.ok
    )), 'notebook execute control message is traced');

    const doc = JSON.parse(notebookEntry.content);
    doc.cells[1].execution_count = runCellDone.executionCount;
    doc.cells[1].outputs = runCellDone.outputs;
    const savedText = `${JSON.stringify(doc, null, 1)}\n`;
    res = await lreq('POST', '/api/steps/save', {
      tutorial: id,
      step: '01-notebook',
      generation,
      files: [{ name: 'analysis.ipynb', content: savedText, baseVersion: notebookEntry.version }],
    });
    assert.equal(res.status, 200, res.text);
    notebookEntry = res.json.files.find(file => file.name === 'analysis.ipynb');
   assert.equal(notebookEntry.content, savedText);
    const savedPath = path.join(
      localConfig.runtimeStateDir, 'saves', id, 'dev', 'steps', '01-notebook', 'files', 'analysis.ipynb'
    );
    const savedDoc = JSON.parse(await fs.readFile(savedPath, 'utf8'));
    assert.equal(savedDoc.cells[1].execution_count, 1);
    assert.deepEqual(savedDoc.cells[1].outputs, runCellDone.outputs);
    assert.equal(savedDoc.cells[1].outputs[2].output_type, 'execute_result');
    assert.deepEqual(savedDoc.cells[1].outputs[2].data, { 'text/plain': '42' });

    const errorPromise = collectNotebookJob(client, 'ws-error');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-error',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 2, source: 'emit-error\n' }],
    });
    const errorEvents = await errorPromise;
    const errorCellDone = errorEvents.find(event => event.event === 'cell_done');
    assert.equal(errorCellDone.status, 'error');
    assert.equal(errorCellDone.outputs[0].output_type, 'error');
    assert.equal(errorCellDone.outputs[0].ename, 'ValueError');
    assert.equal(errorEvents.at(-1).status, 'error');

    const slowPromise = collectNotebookJob(client, 'ws-slow');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-slow',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 1, source: 'emit-slow\n' }],
    });
    await waitForNotebookEvent(
      client,
      message => message.requestId === 'ws-slow'
        && message.event === 'stream'
        && String(message.text).includes('partial'),
      5000,
      'slow stream'
    );
    sendNotebookMessage({
      type: 'notebook_interrupt',
      requestId: 'ws-slow',
      tutorial: id,
      step: '01-notebook',
      generation,
    });
    const slowEvents = await slowPromise;
    assert.equal(slowEvents.find(event => event.event === 'cell_done').interrupted, true);
    assert.equal(slowEvents.at(-1).event, 'job_done');
    assert.equal(slowEvents.at(-1).status, 'interrupted');
    assert.ok(notebookTrace().some(entry => (
      entry.op === 'notebookInterrupt' && entry.reason === 'ws:notebook-interrupt' && entry.ok
    )), 'notebook interrupt control message is traced');

   sendNotebookMessage({
      type: 'notebook_restart',
      requestId: 'ws-restart',
      tutorial: id,
      step: '01-notebook',
      generation,
    });
    await waitForNotebookEvent(
      client,
      message => message.requestId === 'ws-restart'
        && message.event === 'kernel_status'
        && message.status === 'idle',
      8000,
      'restart idle'
    );
    assert.ok(client.messages.some(message => (
      message.type === 'notebook_event'
      && message.requestId === 'ws-restart'
      && message.event === 'kernel_status'
      && message.status === 'restarting'
    )));
    assert.ok(notebookTrace().some(entry => (
      entry.op === 'notebookRestart' && entry.reason === 'ws:notebook-restart' && entry.ok
    )), 'notebook restart control message is traced');
    const freshPromise = collectNotebookJob(client, 'ws-fresh');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-fresh',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 1, source: 'print("fresh")\nemit-result\n' }],
    });
    const freshEvents = await freshPromise;
    assert.equal(freshEvents.find(event => event.event === 'execute_input').executionCount, 1);
    assert.equal(freshEvents.at(-1).status, 'ok');

    sendNotebookMessage({
      type: 'notebook_shutdown',
      requestId: 'ws-shutdown',
      tutorial: id,
      step: '01-notebook',
      generation,
    });
    await waitForNotebookEvent(
      client,
      message => message.requestId === 'ws-shutdown'
        && message.event === 'kernel_status'
        && message.status === 'idle',
      5000,
      'shutdown idle'
    );
    assert.equal(localServices.notebookKernelService.status().kernel, 'idle');

    const recreatePromise = collectNotebookJob(client, 'ws-recreate');
    sendNotebookMessage({
      type: 'notebook_execute',
      requestId: 'ws-recreate',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 1, source: 'print("recreated")\n' }],
    });
    const recreateEvents = await recreatePromise;
    assert.ok(recreateEvents.some(event => event.event === 'stream' && event.text === 'recreated\n'));
    assert.equal(recreateEvents.at(-1).status, 'ok');
    assert.equal(localServices.notebookKernelService.status().kernel, 'running');

    client.ws.close();
    client = null;
    await waitUntil(
      () => localServices.notebookKernelService.status().kernel === 'idle'
        && !localServices.notebookKernelService.isBusy(),
      5000,
      'kernel shutdown after websocket close'
    );

    client = await connectNotebookWs(`ws://127.0.0.1:${localRuntime.server.address().port}/ws`);
    const reconnectPromise = collectNotebookJob(client, 'ws-reconnect');
    client.ws.send(JSON.stringify({
      type: 'notebook_execute',
      requestId: 'ws-reconnect',
      tutorial: id,
      step: '01-notebook',
      generation,
      cells: [{ index: 1, source: 'print("reconnected")\n' }],
    }));
    const reconnectEvents = await reconnectPromise;
    assert.ok(reconnectEvents.some(event => event.event === 'kernel_status' && event.status === 'starting'));
    assert.ok(reconnectEvents.some(event => event.event === 'stream' && event.text === 'reconnected\n'));
    assert.equal(reconnectEvents.at(-1).event, 'job_done');
    assert.equal(reconnectEvents.at(-1).status, 'ok');
    assert.equal(localServices.notebookKernelService.status().kernel, 'running');
  } finally {
    if (client) {
      try { client.ws.terminate(); } catch { /* ignore */ }
    }
    await localServices?.notebookKernelService.shutdown({ reason: 'test-end' }).catch(() => {});
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('GET /api/tutorials/:id/preview/:stepId serves static preview assets', async () => {
  const id = 'zz-route-preview-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  await fs.rm(pkg, { recursive: true, force: true });
  await fs.mkdir(path.join(pkg, 'steps', '01-preview', 'files'), { recursive: true });
  await fs.mkdir(path.join(pkg, 'steps', '01-preview', 'preview'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id,
    version: '1.0.0',
    title: 'Route preview fixture',
    description: 'fixture',
    language: 'javascript',
    steps: [{ id: '01-preview', title: 'Preview', inherit_mode: 'template', commands: [] }],
  }));
  await fs.writeFile(path.join(pkg, 'steps', '01-preview', 'preview', 'index.html'), '<!doctype html><html><body>preview</body></html>\n');
  await fs.writeFile(path.join(pkg, 'steps', '01-preview', 'preview', 'app.js'), 'window.ok = true;\n');
  await fs.writeFile(path.join(pkg, 'steps', '01-preview', 'preview', 'style.css'), 'body { margin: 0; }\n');
  await fs.writeFile(path.join(pkg, 'steps', '01-preview', 'preview', 'notes.txt'), 'no\n');
  try {
    const detail = await request('GET', `/api/tutorials/${id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.steps[0].has_static_preview, true);

    const exact = await fetch(`${baseUrl}/api/tutorials/${id}/preview/01-preview`);
    assert.equal(exact.status, 200);
    assert.match(exact.headers.get('content-type'), /^text\/html/);
    assert.equal(exact.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(exact.headers.get('cache-control'), 'private, no-store');
    assert.match(exact.headers.get('content-security-policy'), /sandbox allow-scripts/);
    assert.equal(exact.headers.get('access-control-allow-origin'), '*');
    assert.ok((await exact.text()).includes('preview'));

    const html = await request('GET', `/api/tutorials/${id}/preview/01-preview/index.html`);
    assert.equal(html.status, 200);
    assert.ok(html.text.includes('preview'));

    const js = await fetch(`${baseUrl}/api/tutorials/${id}/preview/01-preview/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /^text\/javascript/);
    assert.ok((await js.text()).includes('window.ok'));

    const css = await fetch(`${baseUrl}/api/tutorials/${id}/preview/01-preview/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);

    const unsupported = await request('GET', `/api/tutorials/${id}/preview/01-preview/notes.txt`);
    assert.equal(unsupported.status, 415);
    assert.equal(unsupported.json.code, 'preview_asset_unsupported');

    const missing = await request('GET', `/api/tutorials/${id}/preview/01-preview/missing.js`);
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'preview_asset_missing');

    const badPath = await request('GET', `/api/tutorials/${id}/preview/01-preview/%2e%2e%2f%2e%2e%2fmultilab.json`);
    assert.ok(badPath.status === 400 || badPath.status === 403);
  } finally {
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('GET /api/tutorials/c-debug-lab/preview/01-pipeline serves packaged static preview', async () => {
  const page = await fetch(`${baseUrl}/api/tutorials/c-debug-lab/preview/01-pipeline`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.equal(page.headers.get('access-control-allow-origin'), '*');
  assert.ok((await page.text()).includes('app.js'));

  const module = await fetch(`${baseUrl}/api/tutorials/c-debug-lab/preview/01-pipeline/stages.json`);
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /^application\/json/);
  assert.ok((await module.text()).includes('stages'));

  const trace = await fetch(`${baseUrl}/api/tutorials/python-data-lab/preview/01-lab-intro/envs.json`);
  assert.equal(trace.status, 200);
  assert.match(trace.headers.get('content-type'), /^application\/json/);
  assert.ok((await trace.text()).includes('environments'));

  const nested = await fetch(`${baseUrl}/api/tutorials/python-data-lab/preview/01-lab-intro/app.js`);
  assert.equal(nested.status, 200);
  assert.match(nested.headers.get('content-type'), /^text\/javascript/);
  assert.ok((await nested.text()).includes('render'));
});

await test('GET /api/tutorials/:id/generated-preview/:stepId serves isolated generated assets with lifecycle checks', async () => {
  const id = 'zz-generated-preview-route-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-generated-'));
  let localRuntime = null;
  let localServices = null;
  let localProvider = null;
  try {
    await fs.rm(pkg, { recursive: true, force: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-generated', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-generated', 'commands'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-other', 'files'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id,
      version: '1.0.0',
      title: 'Generated preview route fixture',
      description: 'fixture',
      language: 'javascript',
      default_panels: ['tutorial', 'web-preview'],
      steps: [
        {
          id: '01-generated',
          title: 'Generated',
          entry_file: 'note.txt',
          commands: [{
            id: 'preview',
            type: 'preview',
            label: 'Preview',
            terminal: 'captured',
            script: 'steps/01-generated/commands/preview.sh',
          }],
        },
        {
          id: '02-other',
          title: 'Other',
          entry_file: 'other.txt',
          commands: [],
        },
      ],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-generated', 'instructions.md'), 'Generated preview fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-generated', 'files', 'note.txt'), 'fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-generated', 'commands', 'preview.sh'), [
      '#!/bin/bash',
      'set -euo pipefail',
      ': "${MULTILAB_PREVIEW_DIR:?MULTILAB_PREVIEW_DIR is required}"',
      'mkdir -p "$MULTILAB_PREVIEW_DIR/assets"',
      'cat > "$MULTILAB_PREVIEW_DIR/index.html" <<\'HTML\'',
      '<!doctype html><html><head><link rel="stylesheet" href="assets/app.css"></head><body><div id="app">generated</div><script src="assets/app.js"></script></body></html>',
      'HTML',
      'printf \'body { color: rgb(1, 2, 3); }\\n\' > "$MULTILAB_PREVIEW_DIR/assets/app.css"',
      'printf \'document.getElementById("app").textContent = "generated-ready";\\n\' > "$MULTILAB_PREVIEW_DIR/assets/app.js"',
      'printf \'{"ok":true}\\n\' > "$MULTILAB_PREVIEW_DIR/assets/data.json"',
      'printf \'\\x89PNG\\r\\n\\x1a\\n\' > "$MULTILAB_PREVIEW_DIR/assets/pixel.png"',
      'printf \'generated-command-output\\n\'',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(pkg, 'steps', '02-other', 'instructions.md'), 'Other step\n');
    await fs.writeFile(path.join(pkg, 'steps', '02-other', 'files', 'other.txt'), 'other\n');

    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
    });
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-generated' });
    assert.equal(res.status, 200, res.text);
    let generation = res.json.generation;
    res = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated`);
    assert.equal(res.status, 404);
    assert.equal(res.json.code, 'preview_asset_missing');

    res = await lreq('POST', '/api/commands/run', {
      tutorial: id,
      step: '01-generated',
      command: 'preview',
      generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.passed, true);
    assert.deepEqual(res.json.preview, { kind: 'directory', entry: 'index.html' });
    assert.ok(res.json.output.includes('generated-command-output'));

    const previewDir = path.join(home, '.multilab', 'preview');
    assert.equal(await fs.stat(previewDir).then(stat => stat.isDirectory()), true);
    assert.equal((await fs.readdir(path.join(home, '.multilab'))).includes('preview'), true);

    const page = await fetch(`${localBase}/api/tutorials/${id}/generated-preview/01-generated`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cache-control'), 'private, no-store');
    assert.match(page.headers.get('content-security-policy'), /sandbox allow-scripts/);
    assert.equal(page.headers.get('access-control-allow-origin'), '*');
    assert.ok((await page.text()).includes('assets/app.js'));

    const js = await fetch(`${localBase}/api/tutorials/${id}/generated-preview/01-generated/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /^text\/javascript/);
    assert.ok((await js.text()).includes('generated-ready'));

    const css = await fetch(`${localBase}/api/tutorials/${id}/generated-preview/01-generated/assets/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);

    const json = await fetch(`${localBase}/api/tutorials/${id}/generated-preview/01-generated/assets/data.json`);
    assert.equal(json.status, 200);
    assert.match(json.headers.get('content-type'), /^application\/json/);

    const png = await fetch(`${localBase}/api/tutorials/${id}/generated-preview/01-generated/assets/pixel.png`);
    assert.equal(png.status, 200);
    assert.match(png.headers.get('content-type'), /^image\/png/);
    assert.deepEqual(
      Buffer.from(await png.arrayBuffer()),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );

    await fs.writeFile(path.join(previewDir, 'notes.txt'), 'unsupported\n');
    await fs.writeFile(path.join(previewDir, 'big.js'), Buffer.alloc(10 * 1024 * 1024 + 1));
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret\n');
    await fs.symlink(path.join(tmp, 'secret.txt'), path.join(previewDir, 'escape.js'));

    const unsupported = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/notes.txt`);
    assert.equal(unsupported.status, 415);
    assert.equal(unsupported.json.code, 'preview_asset_unsupported');
    const missing = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/missing.js`);
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'preview_asset_missing');
    const directory = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/assets`);
    assert.equal(directory.status, 404);
    assert.equal(directory.json.code, 'preview_asset_missing');
    const traversal = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/%2e%2e%2fsecret.txt`);
    assert.ok(traversal.status === 400 || traversal.status === 403);
    const escaped = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/escape.js`);
    assert.equal(escaped.status, 403);
    assert.equal(escaped.json.code, 'preview_asset_escapes');
    const tooLarge = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated/big.js`);
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.json.code, 'preview_asset_too_large');

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-generated' });
    assert.equal(res.status, 200, res.text);
    const staleGeneration = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated`);
    assert.equal(staleGeneration.status, 404);
    assert.equal(staleGeneration.json.code, 'preview_asset_missing');

    res = await lreq('POST', '/api/commands/run', {
      tutorial: id,
      step: '01-generated',
      command: 'preview',
      generation: res.json.generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal((await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated`)).status, 200);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '02-other' });
    assert.equal(res.status, 200, res.text);
    const inactiveStep = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated`);
    assert.equal(inactiveStep.status, 409);
    assert.equal(inactiveStep.json.code, 'step_inactive');
    const otherStep = await lreq('GET', `/api/tutorials/${id}/generated-preview/02-other`);
    assert.equal(otherStep.status, 404);
    assert.equal(otherStep.json.code, 'preview_asset_missing');

    res = await lreq('GET', `/api/tutorials/${id}/generated-preview/01-generated`);
    assert.equal(res.status, 409);
  } finally {
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('live_state probes stay read-only, refresh reruns and failures stay bounded', async () => {
  const id = 'zz-live-state-route-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-live-state-'));
  let localRuntime = null;
  let localServices = null;
  let localProvider = null;
  try {
    await fs.rm(pkg, { recursive: true, force: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-state', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-state', 'state'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-error', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-error', 'state'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '03-big', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '03-big', 'state'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '04-workspace', 'files', 'sub'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '05-environment', 'files'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id,
      version: '1.0.0',
      title: 'Live state route fixture',
      description: 'fixture',
      language: 'shell',
      runtime_requirements: {
        commands: { bash: '' },
      },
      default_panels: ['tutorial', 'editor'],
      steps: [
        {
          id: '01-state',
          title: 'State',
          inherit_mode: 'template',
          entry_file: 'note.txt',
          live_state: {
            script: 'steps/01-state/state/probe.sh',
            format: 'json',
          },
          commands: [],
        },
        {
          id: '02-error',
          title: 'Error',
          inherit_mode: 'template',
          needs_edit: false,
          live_state: {
            script: 'steps/02-error/state/probe.sh',
            format: 'json',
          },
          commands: [],
        },
        {
          id: '03-big',
          title: 'Big',
          inherit_mode: 'template',
          needs_edit: false,
          live_state: {
            script: 'steps/03-big/state/probe.sh',
            format: 'json',
          },
          commands: [],
        },
        {
          id: '04-workspace',
          title: 'Workspace summary',
          inherit_mode: 'template',
          needs_edit: false,
          live_state: {
            source: 'workspace',
          },
          commands: [],
        },
        {
          id: '05-environment',
          title: 'Environment summary',
          inherit_mode: 'template',
          needs_edit: false,
          live_state: {
            source: 'environment',
          },
          commands: [],
        },
      ],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-state', 'instructions.md'), 'state\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-state', 'files', 'note.txt'), 'one\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-state', 'state', 'probe.sh'), [
      '#!/bin/bash',
      'set -u',
      'lines=$(wc -l < note.txt | tr -d "[:space:]")',
      'bytes=$(wc -c < note.txt | tr -d "[:space:]")',
      'printf \'{"lines":%s,"bytes":%s}\\n\' "$lines" "$bytes"',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(pkg, 'steps', '02-error', 'instructions.md'), 'error\n');
    await fs.writeFile(path.join(pkg, 'steps', '02-error', 'state', 'probe.sh'), '#!/bin/bash\nprintf "not json\\n"\n');
    await fs.writeFile(path.join(pkg, 'steps', '03-big', 'instructions.md'), 'big\n');
    await fs.writeFile(path.join(pkg, 'steps', '03-big', 'state', 'probe.sh'),
      '#!/bin/bash\nhead -c 40000 /dev/zero | tr "\\0" "a"\n');
    await fs.writeFile(path.join(pkg, 'steps', '04-workspace', 'instructions.md'), 'workspace\n');
    await fs.writeFile(path.join(pkg, 'steps', '04-workspace', 'files', 'note.txt'), 'one\n');
    await fs.writeFile(path.join(pkg, 'steps', '04-workspace', 'files', 'sub', 'a.txt'), 'xx\n');
    await fs.writeFile(path.join(pkg, 'steps', '05-environment', 'instructions.md'), 'environment\n');
    await fs.writeFile(path.join(pkg, 'steps', '05-environment', 'files', 'note.txt'), 'env\n');

    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
    });
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => (
      path.join(scriptsDir, `${stepId}.${commandId}.sh`)
    );
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    const events = [];
    localServices.eventBus.subscribe(event => events.push(event));
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };
    const liveEvents = stepId => events.filter(
      event => event.type === TUTORIAL_EVENT.LIVE_STATE_CHANGED && event.stepId === stepId
    );

    let res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-state' });
    assert.equal(res.status, 200, res.text);
    const generation = res.json.generation;
    await waitUntil(() => liveEvents('01-state').length >= 1, 5000, 'first live_state event');
    const initial = liveEvents('01-state')[0];
    assert.equal(initial.tutorialId, id);
    assert.equal(initial.generation, generation);
    assert.equal(initial.data.ok, true);
    assert.deepEqual(initial.data.state, { lines: 1, bytes: 4 });
    assert.equal(initial.data.reason, 'step-loaded');
    assert.equal(
      localServices.workspaceService.isActiveFor({ tutorialId: id, stepId: '01-state' }),
      false,
      'state probe does not activate the lazy workspace'
    );

    const cfg = await localServices.packageService.loadTutorial(id);
    const saveDir = localServices.saveService.repository.saveDir(cfg, '01-state');
    await fs.writeFile(path.join(saveDir, 'note.txt'), 'two\nthree\n');
    const refreshed = await lreq('POST', '/api/live-state/refresh', {
      tutorial: id,
      step: '01-state',
      generation,
    });
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.equal(refreshed.json.supported, true);
    assert.equal(refreshed.json.changed, true);
    assert.deepEqual(refreshed.json.event.data.state, { lines: 2, bytes: 10 });
    assert.equal(refreshed.json.event.data.reason, 'refresh');
    assert.ok(liveEvents('01-state').some(event => event.seq === refreshed.json.event.seq));

    const stale = await lreq('POST', '/api/live-state/refresh', {
      tutorial: id,
      step: '01-state',
      generation: generation - 1,
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'step_stale');

    const missing = await lreq('POST', '/api/live-state/refresh', { tutorial: id });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.code, 'invalid_request');

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '02-error' });
    assert.equal(res.status, 200, res.text);
    await waitUntil(() => liveEvents('02-error').length >= 1, 5000, 'error live_state event');
    const failed = liveEvents('02-error')[0];
    assert.equal(failed.data.ok, false);
    assert.equal(failed.data.state, null);
    assert.equal(failed.data.error, 'invalid JSON state output');
    assert.equal(failed.data.exitCode, 0);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '03-big' });
    assert.equal(res.status, 200, res.text);
    await waitUntil(() => liveEvents('03-big').length >= 1, 5000, 'truncated live_state event');
    const big = liveEvents('03-big')[0];
    assert.equal(big.data.ok, false);
    assert.equal(big.data.error, 'state output too large');

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '04-workspace' });
    assert.equal(res.status, 200, res.text);
    await waitUntil(() => liveEvents('04-workspace').length >= 1, 5000, 'workspace summary event');
    const workspaceEvent = liveEvents('04-workspace')[0];
    assert.equal(workspaceEvent.data.source, 'workspace');
    assert.equal(workspaceEvent.data.ok, true);
    assert.equal(workspaceEvent.data.format, 'json');
    assert.equal(workspaceEvent.data.reason, 'step-loaded');
    assert.equal(workspaceEvent.data.exitCode, null);
    assert.deepEqual(workspaceEvent.data.state, {
      file_count: 2,
      directory_count: 1,
      total_bytes: 7,
      entries: [
        { path: 'note.txt', type: 'file', size: 4 },
        { path: 'sub', type: 'dir' },
        { path: 'sub/a.txt', type: 'file', size: 3 },
      ],
      truncated: false,
    });
    const workspaceFiles = path.join(pkg, 'steps', '04-workspace', 'files');
    await fs.writeFile(path.join(workspaceFiles, 'extra.txt'), 'zz\n');
    const refreshedWorkspace = await lreq('POST', '/api/live-state/refresh', {
      tutorial: id,
      step: '04-workspace',
      generation: res.json.generation,
    });
    assert.equal(refreshedWorkspace.status, 200, refreshedWorkspace.text);
    assert.equal(refreshedWorkspace.json.changed, true);
    assert.equal(refreshedWorkspace.json.event.data.source, 'workspace');
    assert.equal(refreshedWorkspace.json.event.data.state.file_count, 3);
    assert.equal(refreshedWorkspace.json.event.data.state.total_bytes, 10);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '05-environment' });
    assert.equal(res.status, 200, res.text);
    await waitUntil(() => liveEvents('05-environment').length >= 1, 5000, 'environment summary event');
    const environmentEvent = liveEvents('05-environment')[0];
    assert.equal(environmentEvent.data.source, 'environment');
    assert.equal(environmentEvent.data.ok, true);
    assert.equal(environmentEvent.data.format, 'json');
    assert.equal(environmentEvent.data.reason, 'step-loaded');
    assert.equal(environmentEvent.data.exitCode, null);
    assert.equal(environmentEvent.data.state.provider, 'local');
    assert.equal(environmentEvent.data.state.session_ready, true);
    assert.equal(environmentEvent.data.state.ready, true);
    assert.equal(environmentEvent.data.state.status, 'ready');
    assert.equal(environmentEvent.data.state.uses_python, false);
    assert.equal(environmentEvent.data.state.python_environment, null);
    assert.ok(environmentEvent.data.state.checks.some(
      check => check.name === 'bash' && check.found === true && check.satisfied === true
    ));
  } finally {
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

async function createLivePreviewFixture(id) {
  const pkg = path.join(TUTORIALS_DIR, id);
  await fs.rm(pkg, { recursive: true, force: true });
  await fs.mkdir(path.join(pkg, 'steps', '01-live', 'files'), { recursive: true });
  await fs.mkdir(path.join(pkg, 'steps', '01-live', 'commands'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id,
    version: '1.0.0',
    title: 'Live preview route fixture',
    description: 'fixture',
    language: 'javascript',
    default_panels: ['tutorial', 'web-preview'],
    steps: [{
      id: '01-live',
      title: 'Live',
      entry_file: 'note.txt',
      commands: [{
        id: 'preview',
        type: 'preview',
        label: 'Preview',
        terminal: 'interactive',
        script: 'steps/01-live/commands/preview.sh',
      }],
    }],
  }, null, 2) + '\n');
  await fs.writeFile(path.join(pkg, 'steps', '01-live', 'instructions.md'), 'Live preview fixture\n');
  await fs.writeFile(path.join(pkg, 'steps', '01-live', 'files', 'note.txt'), 'fixture\n');
  const serverScript = path.join(pkg, 'steps', '01-live', 'commands', 'live-server.js');
  await fs.writeFile(serverScript, [
    "const http = require('http');",
    'const server = http.createServer((req, res) => {',
    "  const body = '<!doctype html><html><body><div id=\"live\">route-live-ready</div></body></html>';",
    "  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) });",
    '  res.end(body);',
    '});',
    "server.listen(0, '127.0.0.1', () => {",
    '  const { port } = server.address();',
    '  console.log(`MULTILAB_PREVIEW_URL=http://127.0.0.1:${port}/`);',
    '});',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(pkg, 'steps', '01-live', 'commands', 'preview.sh'), [
    '#!/bin/bash',
    'set -e',
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverScript)}`,
    '',
  ].join('\n'));
  return pkg;
}

function wsConnect(targetUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(targetUrl);
    const messages = [];
    const waiters = [];
    let ready = false;
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch { /* already gone */ }
      reject(new Error(`websocket open timeout: ${JSON.stringify(messages.slice(-4))}`));
    }, 8000);
    const check = () => {
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(messages)) {
          const [waiter] = waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(messages);
        }
      }
    };
    const handle = {
      ws,
      messages,
      send(payload) { ws.send(JSON.stringify(payload)); },
      waitFor(predicate, label = 'message') {
        return new Promise((res, rej) => {
          const waiter = {
            predicate,
            resolve: res,
            timer: setTimeout(() => {
              const index = waiters.indexOf(waiter);
              if (index >= 0) waiters.splice(index, 1);
              rej(new Error(`websocket timeout waiting for ${label}: ${JSON.stringify(messages.slice(-8))}`));
            }, 8000),
          };
          waiters.push(waiter);
          check();
        });
      },
      close() {
        try { ws.close(); } catch { /* already gone */ }
      },
      terminate() {
        try { ws.terminate(); } catch { /* already gone */ }
      },
    };
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(handle);
    });
    ws.on('message', raw => {
      messages.push(JSON.parse(raw.toString()));
      check();
    });
    ws.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function expectPortClosed(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const refused = await new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 400);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        resolve(error.code === 'ECONNREFUSED');
      });
    });
    if (refused) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`expected 127.0.0.1:${port} to be closed`);
}

await test('WS interactive preview emits live_preview in local mode and stops on interrupt', async () => {
  const id = 'zz-live-preview-route-fixture';
  const pkg = await createLivePreviewFixture(id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-live-local-'));
  let localRuntime = null;
  let localServices = null;
  let wsHandle = null;
  try {
    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    const localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
    });
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    const loaded = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-live' });
    assert.equal(loaded.status, 200, loaded.text);
    wsHandle = await wsConnect(`ws://127.0.0.1:${localRuntime.server.address().port}/ws`);
    await wsHandle.waitFor(messages => messages.some(msg => msg.type === 'ready'), 'ws ready');
    wsHandle.send({
      type: 'command',
      tutorial: id,
      step: '01-live',
      command: 'preview',
      generation: loaded.json.generation,
    });
    await wsHandle.waitFor(
      messages => messages.some(msg => msg.type === 'live_preview' && msg.state === 'ready'),
      'local live preview ready'
    );
    const ready = wsHandle.messages.find(msg => msg.type === 'live_preview' && msg.state === 'ready');
    assert.equal(ready.forwarded, false);
    assert.equal(ready.url, ready.upstreamUrl);
    assert.equal(ready.tutorial, id);
    assert.equal(ready.step, '01-live');
    assert.equal(ready.generation, loaded.json.generation);
    assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await fetch(ready.url);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('route-live-ready'));

    wsHandle.send({ type: 'interrupt' });
    await wsHandle.waitFor(
      messages => messages.some(msg => msg.type === 'live_preview' && msg.state === 'stopped')
        && messages.some(msg => msg.type === TUTORIAL_EVENT_MESSAGE_TYPE
          && msg.event?.type === TUTORIAL_EVENT.COMMAND_FINISHED
          && msg.event?.data?.terminal === 'interactive'),
      'local live preview stopped'
    );
    const stopped = wsHandle.messages.find(msg => msg.type === 'live_preview' && msg.state === 'stopped');
    assert.equal(stopped.token, ready.token);
  } finally {
    wsHandle?.terminate();
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('WS interactive preview forwards simulated-SSH loopback URL and closes tunnel on WS close', async () => {
  const id = 'zz-live-preview-route-fixture';
  const pkg = await createLivePreviewFixture(id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-live-sim-'));
  let localRuntime = null;
  let localServices = null;
  let wsHandle = null;
  try {
    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const provider = new SimulatedSshRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      runtimeStateDir: localConfig.runtimeStateDir,
    });
    localServices.runtimeManager.registerProvider(provider);
    await localServices.runtimeManager.ensureForProvider('local');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    const loaded = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-live' });
    assert.equal(loaded.status, 200, loaded.text);
    wsHandle = await wsConnect(`ws://127.0.0.1:${localRuntime.server.address().port}/ws`);
    await wsHandle.waitFor(messages => messages.some(msg => msg.type === 'ready'), 'ws ready');
    wsHandle.send({
      type: 'command',
      tutorial: id,
      step: '01-live',
      command: 'preview',
      generation: loaded.json.generation,
    });
    await wsHandle.waitFor(
      messages => messages.some(msg => msg.type === 'live_preview' && msg.state === 'ready'),
      'simulated SSH live preview ready'
    );
    const ready = wsHandle.messages.find(msg => msg.type === 'live_preview' && msg.state === 'ready');
    assert.equal(ready.forwarded, true);
    assert.match(ready.upstreamUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.notEqual(ready.url, ready.upstreamUrl);
    const forwardedPort = Number(new URL(ready.url).port);
    assert.ok(forwardedPort > 0);
    const page = await fetch(ready.url);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('route-live-ready'));

    wsHandle.close();
    wsHandle = null;
    await expectPortClosed(forwardedPort);
  } finally {
    wsHandle?.terminate();
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

await test('GET /api/tutorials/:id returns localized error code', async () => {
  const res = await request('GET', '/api/tutorials/no-such-tutorial');
  assert.equal(res.status, 404);
  assert.equal(res.json.code, 'tutorial_not_found');
  assert.equal(typeof res.json.error, 'string');
});

await test('GET /api/runtime exposes contract data', async () => {
  const runtime = await request('GET', '/api/runtime');
  assert.equal(runtime.status, 200);
  assert.ok(Array.isArray(runtime.json.providers));
  assert.deepEqual(runtime.json.providers.map(p => p.kind).sort(), ['local', 'ssh']);
  assert.ok(runtime.json.player);
  assert.ok(runtime.json.workspace);
});

await test('GET /api/kernels and /api/runtime/select are removed', async () => {
  const kernels = await request('GET', '/api/kernels');
  assert.equal(kernels.status, 404);
  const select = await request('POST', '/api/runtime/select', {});
  assert.equal(select.status, 404);
});

await test('GET /api/diagnostics validates tutorial', async () => {
  const missing = await request('GET', '/api/diagnostics');
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'invalid_request');
  const res = await request('GET', '/api/diagnostics?tutorial=c-debug-lab');
  assert.equal(res.status, 200);
  assert.equal(typeof res.json.package, 'object');
  assert.equal(typeof res.json.runtime, 'object');
  assert.equal(res.json.runtime.compatibility.platform.required, 'linux');
  assert.equal(res.json.runtime.compatibility.platform.status, 'unknown');
  assert.ok(res.json.runtime.compatibility.capabilities.some(item => item.name === 'tty'));
  assert.deepEqual(res.json.runtime.compatibility.warnings, []);
  assert.equal('trust' in res.json, false);
  assert.equal('security' in res.json.package, false);
  assert.equal('resolution' in res.json.runtime, false);
});

await test('GET /api/lab/connection includes localized error code field', async () => {
  const res = await request('GET', '/api/lab/connection');
  assert.equal(res.status, 200);
  assert.equal('error_code' in res.json, true);
  assert.ok(res.json.player);
  assert.equal(res.json.player.selected_environment, null);
  assert.equal(res.json.runtime.session_ready, false);
  assert.equal(res.json.runtime.provider, null);
  assert.equal(res.json.runtime.selected_environment, null);
});

await test('POST /api/lab/local creates a local environment and disconnect returns offline', async () => {
  const localTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-local-'));
  let localRuntime = null;
  let localServices = null;
  try {
    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(localTmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const fakeSession = Object.assign(new RuntimeSession(), {
      async prepareSession() {},
      async writeFiles() {},
      async readFiles() { return {}; },
      async uploadScript() {},
      async runCaptured() { return { stdout: '', stderr: '', exitCode: 0 }; },
      async attachTerminal() {},
      async attachCommand() {},
      async interrupt() {},
      async resize() {},
      tempScriptPath() { return '/tmp/fake.sh'; },
      async dispose() {},
    });
    localServices.runtimeManager.registerProvider({
      id: 'local',
      kind: 'local',
      capabilities() { return { implemented: true }; },
      async probe() { return { ok: true, ready: true, details: {} }; },
      workspaceStrategy() { return { kind: 'host-local' }; },
      planSession() { return { fingerprint: 'fake-local' }; },
      async applySession() {},
      async startSession() { return fakeSession; },
    });
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await lreq('GET', '/api/lab/connection');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime.session_ready, false);
    assert.equal(res.json.runtime.selected_environment, null);

    res = await lreq('POST', '/api/lab/local', {});
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'local');
    assert.equal(res.json.selected_environment, 'local');
    assert.equal(res.json.replaced, false);
    assert.deepEqual(await localServices.environmentStore.read(), { kind: 'local' });
    assert.equal(localServices.runtimeManager.getActiveProviderKind(), 'local');
    assert.equal(localServices.runtimeManager.hasSession(), true);

    res = await lreq('GET', '/api/lab/connection');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime.session_ready, true);
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.selected_environment, 'local');
    assert.equal(res.json.player.selected_environment, 'local');

    res = await lreq('POST', '/api/lab/disconnect', {});
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, null);
    assert.equal(res.json.selected_environment, null);
    assert.equal(res.json.player.selected_environment, null);
    assert.equal(localServices.runtimeManager.hasSession(), false);
    assert.deepEqual(await localServices.environmentStore.read(), { kind: null });

    res = await lreq('POST', '/api/lab/local', {});
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.selected_environment, 'local');
    assert.equal(localServices.runtimeManager.hasSession(), true);
  } finally {
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(localTmp, { recursive: true, force: true });
  }
});

await test('dev simulated SSH and real SSH routes keep runtime diagnostics consistent', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-transitions-'));
  let runtime = null;
  let services = null;
  try {
    const cfg = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    services = createServices(cfg, { localLabSupported: () => true });
    const ssh = services.sshRuntimeProvider;
    let sshEnsureFailure = null;
    const stubSshSession = (session) => {
      session.prepareSession = async () => {
        if (sshEnsureFailure) throw sshEnsureFailure;
        if (!session.client) session.client = { end() {} };
        session.ready = true;
        return session.client;
      };
      session.exec = async () => ({ exitCode: 0, stdout: '', stderr: '' });
      session.prepareWorkspaceDir = async () => {};
      return session;
    };
    const createSshSession = ssh.createSession.bind(ssh);
    ssh.createSession = (...args) => stubSshSession(createSshSession(...args));
    stubSshSession(ssh.session);
    services.simulatedLocalProvider.session.rcFile = path.join(tmp, 'bashrc-sim');
    services.nativeLocalProvider.session.rcFile = path.join(tmp, 'bashrc-local');
    services.runtimeManager.probe = async () => ({
      ok: true,
      implemented: true,
      ready: true,
      reason: 'route-transition-test',
      details: { platform: 'linux', workspace: '/ws' },
      capabilities: {
        interactiveTerminal: true,
        capturedCommands: true,
        exec: true,
        workspaceRetarget: false,
        nativeWatch: false,
      },
    });
    runtime = await startIsolatedServer(services);
    const base = `http://127.0.0.1:${runtime.server.address().port}`;
    const req = async (method, route, body) => {
      const res = await fetch(`${base}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await req('POST', '/api/dev/settings', {
      simulate_ssh: true,
      simulated_ssh_latency_ms: 35,
    });
    assert.equal(res.status, 200, res.text);
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime.provider, null);
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.runtime.simulated_ssh_latency_ms, 0);
    assert.equal(res.json.player.simulated_ssh, false);

    res = await req('POST', '/api/lab/local', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'local');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.session_ready, true);
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.runtime.simulated_ssh_latency_ms, 35);
    assert.equal(res.json.connection.connected, false);
    assert.equal(res.json.player.simulated_ssh, true);
    res = await req('GET', '/api/lab/connection');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.player.simulated_ssh, true);
    assert.equal(res.json.connected, false);

    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'secret',
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'ssh');
    assert.equal(res.json.connection.connected, true);
    const savedSsh = JSON.parse(await fs.readFile(path.join(tmp, 'state', 'ssh-connection.json'), 'utf8'));
    assert.equal(savedSsh.password, undefined);
    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.json.code, 'ssh_auth_missing');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'ssh');
    assert.equal(res.json.runtime.session_ready, true);
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.runtime.simulated_ssh_latency_ms, 0);
    assert.equal(res.json.connection.connected, true);
    assert.equal(res.json.player.simulated_ssh, false);
    res = await req('GET', '/api/lab/connection');
    assert.equal(res.json.runtime.provider, 'ssh');
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.player.simulated_ssh, false);
    assert.equal(res.json.connected, true);

    sshEnsureFailure = Object.assign(
      new Error('SSH authentication failed. Check the username and password.'),
      { code: 'ssh_auth_failed', statusCode: 502 }
    );
    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'wrong',
      tutorial: 'c-debug-lab',
    });
    sshEnsureFailure = null;
    assert.equal(res.status, 502, res.text);
    assert.equal(res.json.code, 'ssh_auth_failed');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'ssh');
    assert.equal(res.json.runtime.session_ready, true);
    assert.equal(res.json.connection.connected, true);
    assert.equal(res.json.connection.ready, true);
    assert.equal(res.json.connection.error_code, 'ssh_auth_failed');
    res = await req('GET', '/api/lab/connection');
    assert.equal(res.json.connected, true);
    assert.equal(res.json.has_password, true);

    res = await req('POST', '/api/dev/settings', { simulate_ssh: false });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime_changed, false);
    assert.equal(res.json.provider, 'ssh');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'ssh');
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.connection.connected, true);
    res = await req('POST', '/api/dev/settings', { simulate_ssh: true });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'ssh');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'ssh');
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.connection.connected, true);

    res = await req('POST', '/api/lab/local', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'local');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.connection.connected, false);
    res = await req('GET', '/api/lab/connection');
    assert.equal(res.json.has_password, false);
    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      tutorial: 'c-debug-lab',
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.json.code, 'ssh_auth_missing');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.connection.connected, false);
    assert.equal(res.json.connection.error_code, 'ssh_auth_missing');

    const originalEnsureFailure = sshEnsureFailure;
    sshEnsureFailure = Object.assign(
      new Error('SSH authentication failed. Check the username and password.'),
      { code: 'ssh_auth_failed', statusCode: 502 }
    );
    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'wrong',
      tutorial: 'c-debug-lab',
    });
    sshEnsureFailure = originalEnsureFailure;
    assert.equal(res.status, 502, res.text);
    assert.equal(res.json.code, 'ssh_auth_failed');
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.connection.connected, false);
    assert.equal(res.json.connection.error_code, 'ssh_auth_failed');
    assert.ok(String(res.json.connection.error || '').includes('authentication failed'));
    res = await req('GET', '/api/lab/connection');
    assert.equal(res.json.has_password, false);
    assert.equal(res.json.error_code, 'ssh_auth_failed');

    const originalFlush = services.workspaceService.flushLabToHost.bind(services.workspaceService);
    let failFlush = true;
    services.workspaceService.flushLabToHost = async (...args) => {
      if (failFlush) {
        failFlush = false;
        throw new Error('flush failed');
      }
      return originalFlush(...args);
    };
    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'secret',
      tutorial: 'c-debug-lab',
    });
    services.workspaceService.flushLabToHost = originalFlush;
    assert.ok(res.status >= 400, res.text);
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, 'local');
    assert.equal(res.json.runtime.simulated_ssh, true);
    assert.equal(res.json.connection.connected, false);

    res = await req('POST', '/api/lab/disconnect', { tutorial: 'c-debug-lab' });
    assert.equal(res.status, 200, res.text);
    res = await req('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.json.runtime.provider, null);
    assert.equal(res.json.runtime.simulated_ssh, false);
    assert.equal(res.json.connection.connected, false);
    assert.equal(res.json.player.simulated_ssh, false);

    res = await req('POST', '/api/lab/connect', {
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'secret',
    });
    assert.equal(res.status, 200, res.text);
    const seenConnectionEvents = [];
    const stopConnectionEvents = services.eventBus.subscribe(event => seenConnectionEvents.push(event));
    let flushCalls = 0;
    let forgetCalls = 0;
    const originalFlushForConnection = services.workspaceService.flushLabToHost.bind(services.workspaceService);
    const originalForgetForConnection = services.workspaceService.forgetLabWorkspace.bind(services.workspaceService);
    services.workspaceService.flushLabToHost = async (...args) => {
      flushCalls += 1;
      return originalFlushForConnection(...args);
    };
    services.workspaceService.forgetLabWorkspace = (...args) => {
      forgetCalls += 1;
      return originalForgetForConnection(...args);
    };
    try {
      res = await req('POST', '/api/lab/connection', {
        host: 'new.example',
        port: 2222,
        username: 'lab',
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.host, 'new.example');
      assert.equal(res.json.connected, false);
      assert.equal(res.json.ready, false);
      assert.equal(flushCalls, 1, 'connection target change flushes the dirty workspace first');
      assert.equal(forgetCalls, 1, 'connection target change forgets the lab workspace binding');
      assert.equal(services.runtimeManager.hasSession(), false, 'dropped SSH session is no longer reported as active');
      assert.equal(services.runtimeManager.getActiveProviderKind(), null);
      assert.equal(services.runtimeManager.getSelectedProviderKind(), null);
      assert.deepEqual(await services.environmentStore.read(), { kind: null });
      assert.ok(
        seenConnectionEvents.some(event => event.type === TUTORIAL_EVENT.RUNTIME_SESSION_CHANGED
          && event.data?.reason === 'session-drop'),
        'connection target change publishes session drop'
      );
    } finally {
      stopConnectionEvents();
      services.workspaceService.flushLabToHost = originalFlushForConnection;
      services.workspaceService.forgetLabWorkspace = originalForgetForConnection;
    }
  } finally {
    await closeIsolatedServer(runtime);
    await services?.runtimeManager.clearSession().catch(() => {});
    await services?.sshRuntimeProvider.disconnect().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('POST /api/lab/connect returns ssh error code when unreachable', async () => {
  const res = await request('POST', '/api/lab/connect', {
    host: '127.0.0.1',
    port: 1,
    username: 'test',
    password: 'secret',
  });
  assert.equal(res.status, 502);
  assert.equal(res.json.code, 'ssh_refused');
});

await test('POST /api/trust is removed', async () => {
  const res = await request('POST', '/api/trust', { package_digest: 'sha256:' + '0'.repeat(64), trust: 'user-trusted' });
  assert.equal(res.status, 404);
});

await test('POST /api/commands/run and /api/saves/export validate requests', async () => {
  const cmd = await request('POST', '/api/commands/run', {});
  assert.equal(cmd.status, 400);
  assert.equal(cmd.json.code, 'invalid_request');
  const save = await request('POST', '/api/saves/export', {});
  assert.equal(save.status, 400);
  assert.equal(save.json.code, 'invalid_request');
});

await test('GET /api/fs/ls returns structured error before runtime boot', async () => {
  const res = await request('GET', '/api/fs/ls');
  assert.equal(res.status, 503);
  assert.equal(res.json.code, 'lab_unconfigured');
});

await test('POST /api/packages/delete validates items before deleting any package', async () => {
  const empty = await request('POST', '/api/packages/delete', {});
  assert.equal(empty.status, 400);
  assert.equal(empty.json.code, 'invalid_request');
  const blank = await request('POST', '/api/packages/delete', { items: [] });
  assert.equal(blank.status, 400);
  assert.equal(blank.json.code, 'invalid_request');
  const badDigest = await request('POST', '/api/packages/delete', {
    items: [{ id: 'pkg-x', version: '1.0.0', digest: 'bad digest' }],
  });
  assert.equal(badDigest.status, 400);
  assert.equal(badDigest.json.code, 'invalid_package_digest');

  const pkg = await createFakePackage('pkg-valid', '1.0.0', '1'.repeat(64));
  const missing = await request('POST', '/api/packages/delete', {
    items: [
      { id: pkg.id, version: pkg.version, digest: pkg.digest },
      { id: 'pkg-missing', version: '1.0.0', digest: `sha256:${'2'.repeat(64)}` },
    ],
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, 'package_not_found');
  await fs.access(pkg.root);
  await fs.access(pkg.saveRoot);
});

await test('POST /api/packages/delete removes packages and keeps saves by default', async () => {
  const pkgA = await createFakePackage('pkg-batch-a', '1.0.0', '3'.repeat(64));
  const pkgB = await createFakePackage('pkg-batch-b', '2.0.0', '4'.repeat(64));
  const res = await request('POST', '/api/packages/delete', {
    items: [
      { id: pkgA.id, version: pkgA.version, digest: pkgA.digest },
      { id: pkgB.id, version: pkgB.version, digest: pkgB.digest },
    ],
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.count, 2);
  assert.equal(res.json.deleted.length, 2);
  assert.ok(res.json.deleted.every(item => item.saves_deleted === false));
  await assert.rejects(() => fs.access(pkgA.root), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(pkgB.root), error => error.code === 'ENOENT');
  await fs.access(pkgA.saveRoot);
  await fs.access(pkgB.saveRoot);
});

await test('POST /api/packages/delete removes selected saves but keeps dev and unrelated saves', async () => {
  const pkgA = await createFakePackage('pkg-save-a', '1.0.0', '5'.repeat(64));
  const pkgB = await createFakePackage('pkg-save-b', '1.0.0', '6'.repeat(64));
  const devSave = path.join(config.runtimeStateDir, 'saves', 'pkg-save-b', '1.0.0', 'dev');
  await fs.mkdir(devSave, { recursive: true });
  const unrelated = path.join(config.runtimeStateDir, 'saves', 'pkg-other', '1.0.0', `sha256-${'7'.repeat(64)}`);
  await fs.mkdir(unrelated, { recursive: true });
  const res = await request('POST', '/api/packages/delete', {
    items: [
      { id: pkgA.id, version: pkgA.version, digest: pkgA.digest },
      { id: pkgB.id, version: pkgB.version, digest: pkgB.digest },
    ],
    delete_saves: true,
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.count, 2);
  assert.ok(res.json.deleted.every(item => item.saves_deleted === true));
  await assert.rejects(() => fs.access(pkgA.root), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(pkgA.saveRoot), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(pkgB.saveRoot), error => error.code === 'ENOENT');
  await fs.access(devSave);
  await fs.access(unrelated);
});

await test('DELETE /api/packages/item supports delete_saves=1', async () => {
  const pkg = await createFakePackage('pkg-single', '1.2.3', '8'.repeat(64));
  const params = new URLSearchParams({
    id: pkg.id,
    version: pkg.version,
    digest: pkg.digest,
    delete_saves: '1',
  });
  const res = await request('DELETE', `/api/packages/item?${params}`);
  assert.equal(res.status, 200);
  assert.equal(res.json.deleted, true);
  assert.equal(res.json.saves_deleted, true);
  await assert.rejects(() => fs.access(pkg.root), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(pkg.saveRoot), error => error.code === 'ENOENT');
});

await test('POST /api/saves/clear removes all current tutorial saves and resets progress', async () => {
  const detail = await request('GET', '/api/tutorials/c-debug-lab');
  assert.equal(detail.status, 200);
  const version = detail.json.version;
  const savesRoot = path.join(config.runtimeStateDir, 'saves');
  const devRoot = path.join(savesRoot, 'c-debug-lab', 'dev');
  const legacyDevRoot = path.join(savesRoot, 'c-debug-lab', version, 'dev');
  const legacyRoot = path.join(savesRoot, 'c-debug-lab', version, `sha256-${'a'.repeat(64)}`);
  const otherRoot = path.join(savesRoot, 'python-data-lab', 'dev');
  await fs.mkdir(path.join(devRoot, 'steps', '02-first-program', 'files'), { recursive: true });
  await fs.writeFile(
    path.join(devRoot, 'save.json'),
    JSON.stringify({ current_step: '02-first-program', visited: ['02-first-program'], completed: { '02-first-program': true } }) + '\n'
  );
  await fs.mkdir(legacyDevRoot, { recursive: true });
  await fs.mkdir(legacyRoot, { recursive: true });
  await fs.mkdir(otherRoot, { recursive: true });

  const missingTutorial = await request('POST', '/api/saves/clear', {});
  assert.equal(missingTutorial.status, 400);
  assert.equal(missingTutorial.json.code, 'invalid_request');
  const unknown = await request('POST', '/api/saves/clear', { tutorial: 'no-such-tutorial' });
  assert.equal(unknown.status, 404);

  const cleared = await request('POST', '/api/saves/clear', { tutorial: 'c-debug-lab' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.cleared, true);
  assert.equal(cleared.json.tutorial, 'c-debug-lab');
  assert.equal(cleared.json.progress.current_step, null);
  assert.deepEqual(cleared.json.progress.visited, []);
  assert.deepEqual(cleared.json.progress.completed, {});
  await assert.rejects(() => fs.access(devRoot), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(legacyDevRoot), error => error.code === 'ENOENT');
  await assert.rejects(() => fs.access(legacyRoot), error => error.code === 'ENOENT');
  await fs.access(otherRoot);

  const after = await request('GET', '/api/tutorials/c-debug-lab');
  assert.equal(after.status, 200);
  assert.equal(after.json.progress.current_step, null);
  assert.deepEqual(after.json.progress.visited, []);
});

console.log('\n--- Dev trace API ---');

await test('dev trace API returns snapshot and clears entries when enabled', async () => {
  const before = await request('GET', '/api/dev/trace?limit=5');
  assert.equal(before.status, 200, before.text);
  assert.equal(before.json.enabled, true);
  assert.equal(typeof before.json.seq, 'number');
  assert.ok(Array.isArray(before.json.entries));
  assert.ok(before.json.stats);
  assert.ok(before.json.runtime?.workspace);
  assert.equal(typeof before.json.runtime.workspace.kind, 'string');
  services.workspaceService.publishWorkspaceChanged('changed', {
    tutorialId: 'c-debug-lab',
    stepId: '01-pipeline',
    generation: 1,
  });
  const cleared = await request('POST', '/api/dev/trace/clear', {});
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.cleared, true);
  assert.equal(cleared.json.entries.length, 0);
  assert.equal(cleared.json.seq, before.json.seq);
  const after = await request('GET', '/api/dev/trace?since=0&limit=200');
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.entries.length, 0);
  assert.equal(after.json.dev?.simulate_ssh, false);
});

await test('dev settings API updates runtime debug options and validates input', async () => {
  const initial = await request('GET', '/api/dev/settings');
  assert.equal(initial.status, 200, initial.text);
  assert.equal(initial.json.dev.simulate_ssh, false);
  assert.equal(initial.json.dev.simulated_ssh_latency_ms, 120);
  assert.equal(initial.json.dev.script_deploy_mode, 'on-exec');
  assert.equal(initial.json.dev.tool_version_cache_ttl_ms, 60000);
  assert.equal(initial.json.dev.find_poll_interval_ms, null);

  const updated = await request('POST', '/api/dev/settings', {
    simulate_ssh: true,
    simulated_ssh_latency_ms: 250,
    script_deploy_mode: 'session-cache',
    tool_version_cache_ttl_ms: 0,
    find_poll_interval_ms: 1000,
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.runtime_changed, false);
  assert.equal(updated.json.dev.simulate_ssh, true);
  assert.equal(updated.json.dev.simulated_ssh_latency_ms, 250);
  assert.equal(updated.json.dev.active_local_provider, 'simulated-ssh');
  assert.equal(updated.json.dev.script_deploy_mode, 'session-cache');
  assert.equal(updated.json.dev.tool_version_cache_ttl_ms, 0);
  assert.equal(updated.json.dev.find_poll_interval_ms, 1000);
  assert.equal(services.scriptDeployment.mode, 'session-cache');
  assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 0);
  assert.equal(services.workspaceService.getFindPollIntervalMs(), 1000);
  assert.equal(services.runtimeTrace.snapshot().simulation.enabled, true);
  assert.equal(services.runtimeTrace.snapshot().simulation.delayMs, 250);

  const trace = await request('GET', '/api/dev/trace?limit=1');
  assert.equal(trace.json.dev.simulate_ssh, true);
  assert.equal(trace.json.simulation.delayMs, 250);

  const invalid = await request('POST', '/api/dev/settings', { simulated_ssh_latency_ms: -1 });
  assert.equal(invalid.status, 400, invalid.text);
  assert.equal(invalid.json.code, 'invalid_request');
  const invalidMode = await request('POST', '/api/dev/settings', { script_deploy_mode: 'bogus' });
  assert.equal(invalidMode.status, 400, invalidMode.text);
  assert.equal(invalidMode.json.code, 'invalid_request');

  const restored = await request('POST', '/api/dev/settings', {
    simulate_ssh: false,
    simulated_ssh_latency_ms: 120,
    script_deploy_mode: 'on-exec',
    tool_version_cache_ttl_ms: 60000,
    find_poll_interval_ms: null,
  });
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.json.dev.simulate_ssh, false);
  assert.equal(restored.json.dev.active_local_provider, 'local');
  assert.equal(services.scriptDeployment.mode, 'on-exec');
  assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 60000);
  assert.equal(services.workspaceService.getFindPollIntervalMs(), null);
  assert.equal(services.runtimeTrace.snapshot().simulation.enabled, false);
});

await test('dev trace API is hidden when dev tools are disabled', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-nodev-'));
  let devRuntime = null;
  try {
    const cfg = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
      NODE_ENV: 'production',
      MULTILAB_DEV_TOOLS: '0',
    });
    assert.equal(cfg.devTools, false);
    const devServices = createServices(cfg);
    assert.equal(devServices.runtimeTrace.enabled, false);
    devRuntime = await startIsolatedServer(devServices);
    const devUrl = `http://127.0.0.1:${devRuntime.server.address().port}`;
    const runtime = await fetch(`${devUrl}/api/runtime`);
    assert.equal(runtime.status, 200);
    assert.equal((await runtime.json()).player.dev_tools, false);
    const get = await fetch(`${devUrl}/api/dev/trace`);
    assert.equal(get.status, 404);
    assert.equal((await get.json()).code, 'not_found');
    const post = await fetch(`${devUrl}/api/dev/trace/clear`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(post.status, 404);
    assert.equal((await post.json()).code, 'not_found');
    const settingsGet = await fetch(`${devUrl}/api/dev/settings`);
    assert.equal(settingsGet.status, 404);
    const settingsPost = await fetch(`${devUrl}/api/dev/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(settingsPost.status, 404);
    assert.equal((await settingsPost.json()).code, 'not_found');
  } finally {
    await closeIsolatedServer(devRuntime);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

console.log('\n--- WebSocket protocol ---');

await test('WS connects and reports missing runtime with error code', async () => {
  const messages = await wsCollect(wsUrl, 2);
  assert.equal(messages[0].type, 'status');
  assert.equal(messages[0].status, 'connected');
  assert.equal(messages[1].type, 'error');
  assert.equal(messages[1].code, 'lab_unconfigured');
});

await test('WS accepts connections concurrently', async () => {
  await Promise.all([wsOpenError(wsUrl), wsOpenError(wsUrl)]);
});

await test('WS broadcasts tutorial events for scoped workspace changes', async () => {
  const ws = new WebSocket(wsUrl);
  const seen = [];
  let connectedResolve = null;
  let changeResolve = null;
  const connected = new Promise(resolve => { connectedResolve = resolve; });
  const changed = new Promise(resolve => { changeResolve = resolve; });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    seen.push(msg);
    if (msg.type === 'status' && msg.status === 'connected') connectedResolve?.(msg);
    if (
      msg.type === TUTORIAL_EVENT_MESSAGE_TYPE
      && msg.event?.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
      && msg.event?.data?.reason === 'files-written'
    ) {
      changeResolve?.(msg.event);
    }
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws open timeout')), 5000);
      ws.on('error', reject);
      ws.on('open', () => { clearTimeout(timer); resolve(); });
    });
    await connected;
    const event = services.workspaceService.publishWorkspaceChanged('files-written', {
      tutorialId: 'c-debug-lab',
      stepId: '01-pipeline',
      generation: 5,
    });
    const message = await Promise.race([
      changed,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`no tutorial_event: ${JSON.stringify(seen)}`)), 5000)),
    ]);
    assert.equal(message.seq, event.seq);
    assert.equal(message.type, TUTORIAL_EVENT.WORKSPACE_CHANGED);
    assert.equal(message.tutorialId, 'c-debug-lab');
    assert.equal(message.stepId, '01-pipeline');
    assert.equal(message.generation, 5);
    assert.equal(typeof message.sessionEpoch, 'number');
    assert.equal(typeof message.at, 'number');
    assert.deepEqual(message.data, { reason: 'files-written' });
  } finally {
    try { ws.terminate(); } catch { /* already closed */ }
  }
});

await test('WS terminal completion syncs progress before publishing terminal.command-completed once', async () => {
  const notifications = [];
  let subscriber = null;
  let terminalCallbacks = null;
  let inputResolve = null;
  const inputWritten = new Promise(resolve => { inputResolve = resolve; });
  let seq = 0;
  const fakeEventBus = {
    subscribe(listener) {
      subscriber = listener;
      return () => { subscriber = null; };
    },
    publish(event) {
      seq += 1;
      const envelope = {
        seq,
        sessionEpoch: 1,
        at: Date.now(),
        data: null,
        tutorialId: null,
        stepId: null,
        generation: null,
        ...event,
      };
      notifications.push(envelope);
      subscriber?.(envelope);
      return envelope;
    },
  };
  const fakeSession = {
    async prepareSession() {},
    async prepareWorkspaceDir() {},
    async setTutorialDataId() {},
    attachTerminal: async (callbacks) => {
      terminalCallbacks = callbacks;
      return {
        write(data) { inputResolve?.(data); },
        interrupt() {},
        resize() {},
        close() {},
      };
    },
    resize: async () => {},
    interrupt: async () => {},
  };
  const markDirtyCalls = [];
  const syncCalls = [];
  const fakeSave = {
    activeStep: { tutorialKey: 'c-debug-lab', stepId: '01-pipeline', generation: 2 },
    assertShellInput() {},
    needsWorkspaceActivation: () => false,
    activateActiveStepWorkspace: async () => {},
    markLabDirty(args) { markDirtyCalls.push(args); },
    notifyWorkspaceChanged() {},
    beginShellCommand() {},
    finishShellCommand() {},
    finishCommand() {},
    async syncActiveProgress(args) {
      syncCalls.push(args);
      fakeEventBus.publish({
        type: TUTORIAL_EVENT.PROGRESS_CHANGED,
        tutorialId: args.tutorial,
        stepId: args.step,
        generation: args.generation,
        data: { progress: { completed: {} } },
      });
    },
    async completeCommand({ tutorial, step, generation, commandToken = null, shellToken = null, work = null } = {}) {
      this.markLabDirty({ tutorial, step, generation });
      let value;
      try {
        value = typeof work === 'function'
          ? await work()
          : await this.syncActiveProgress({ tutorial, step, generation });
      } catch (error) {
        if (commandToken) this.finishCommand(commandToken);
        if (shellToken) this.finishShellCommand(shellToken);
        return { ok: false, error };
      }
      if (commandToken) this.finishCommand(commandToken);
      if (shellToken) this.finishShellCommand(shellToken);
      return { ok: true, error: null, value };
    },
  };
  const fakeServer = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const fakeWss = attachSocketServer(fakeServer, {
    runtimeManager: { hasSession: () => true },
    getRuntimeSession: () => fakeSession,
    commandService: {},
    saveService: fakeSave,
    eventBus: fakeEventBus,
  });
  await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
  const fakeUrl = `ws://127.0.0.1:${fakeServer.address().port}/ws`;
  const ws = new WebSocket(fakeUrl);
  const seen = [];
  ws.on('message', raw => seen.push(JSON.parse(raw.toString())));
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const found = seen.find(predicate);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`timeout waiting for ${label}: ${JSON.stringify(seen)}`);
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('terminal ws open timeout')), 5000);
      ws.on('error', reject);
      ws.on('open', () => { clearTimeout(timer); resolve(); });
    });
    await waitFor(msg => msg.type === 'ready', 'ready');
    assert.ok(terminalCallbacks, 'terminal callbacks captured');
    ws.send(JSON.stringify({
      type: 'input',
      data: 'touch a\r',
      tutorial: 'c-debug-lab',
      step: '01-pipeline',
      generation: 2,
    }));
    await inputWritten;
    terminalCallbacks.onOutput('before');
    terminalCallbacks.onOutput('after');
    assert.equal(typeof terminalCallbacks.onShellEvent, 'function', 'terminal exposes shell lifecycle callback');
    terminalCallbacks.onShellEvent({ type: 'start' });
    terminalCallbacks.onShellEvent({ type: 'start' });
    terminalCallbacks.onShellEvent({ type: 'prompt' });
    terminalCallbacks.onShellEvent({ type: 'prompt' });
    const message = await waitFor(
      msg => msg.type === TUTORIAL_EVENT_MESSAGE_TYPE
        && msg.event?.type === TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED,
      'terminal tutorial_event'
    );
    await new Promise(resolve => setTimeout(resolve, 30));
    terminalCallbacks.onShellEvent({ type: 'prompt' });
    await new Promise(resolve => setTimeout(resolve, 30));
    const outputs = seen.filter(msg => msg.type === 'output').map(msg => msg.data).join('');
    assert.equal(outputs, 'beforeafter');
    const progressAt = notifications.findIndex(event => event.type === TUTORIAL_EVENT.PROGRESS_CHANGED);
    const terminalAt = notifications.findIndex(event => event.type === TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED);
    assert.ok(progressAt >= 0, 'progress event published');
    assert.ok(terminalAt > progressAt, 'terminal completion sent after progress sync');
    assert.equal(notifications.filter(event => event.type === TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED).length, 1);
    const terminalEvent = notifications[terminalAt];
    assert.equal(terminalEvent.type, TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED);
    assert.equal(terminalEvent.tutorialId, 'c-debug-lab');
    assert.equal(terminalEvent.stepId, '01-pipeline');
    assert.equal(terminalEvent.generation, 2);
    assert.equal(message.event.seq, terminalEvent.seq);
    assert.deepEqual(syncCalls, [
      { tutorial: 'c-debug-lab', step: '01-pipeline', generation: 2 },
    ]);
    assert.deepEqual(markDirtyCalls, [
      { tutorial: 'c-debug-lab', step: '01-pipeline', generation: 2 },
    ], 'terminal command completion marks the lab workspace dirty for the active step');
  } finally {
    try { ws.terminate(); } catch { /* already closed */ }
    for (const client of fakeWss.clients) {
      try { client.terminate(); } catch { /* already closed */ }
    }
    await new Promise(resolve => fakeWss.close(resolve));
    await new Promise(resolve => {
      fakeServer.close(resolve);
      fakeServer.closeAllConnections?.();
    });
  }
});

await test('WS terminal input activates the workspace only when needed', async () => {
  const writes = [];
  let activateCalls = 0;
  let needsActivation = true;
  let terminalCallbacks = null;
  const fakeSession = {
    async prepareSession() {},
    async prepareWorkspaceDir() {},
    async setTutorialDataId() {},
    attachTerminal: async (callbacks) => {
      terminalCallbacks = callbacks;
      return {
        write(data) { writes.push(data); },
        interrupt() {},
        resize: async () => {},
        close() {},
      };
    },
    resize: async () => {},
    interrupt: async () => {},
  };
  const fakeSave = {
    assertShellInput() {},
    needsWorkspaceActivation: () => needsActivation,
    activateActiveStepWorkspace: async () => {
      activateCalls += 1;
      needsActivation = false;
    },
    beginShellCommand() {},
    finishShellCommand() {},
    markLabDirty() {},
    notifyWorkspaceChanged() {},
    async syncActiveProgress() {},
    async completeCommand() { return { ok: true, error: null }; },
    finishCommand() {},
  };
  const fakeServer = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const fakeWss = attachSocketServer(fakeServer, {
    runtimeManager: { hasSession: () => true },
    getRuntimeSession: () => fakeSession,
    commandService: {},
    saveService: fakeSave,
  });
  await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
  const ws = new WebSocket(`ws://127.0.0.1:${fakeServer.address().port}/ws`);
  const seen = [];
  ws.on('message', raw => seen.push(JSON.parse(raw.toString())));
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error(`timeout waiting for ${label}: ${JSON.stringify({ seen, writes, activateCalls })}`);
  };
  const sendInput = (data) => ws.send(JSON.stringify({
    type: 'input',
    data,
    tutorial: 'c-debug-lab',
    step: '01-pipeline',
    generation: 2,
  }));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('terminal ws open timeout')), 5000);
      ws.on('error', reject);
      ws.on('open', () => { clearTimeout(timer); resolve(); });
    });
    await waitFor(() => seen.some(msg => msg.type === 'ready'), 'ready');
    assert.ok(terminalCallbacks, 'terminal attached');
    for (const char of 'touch a\r') sendInput(char);
    await waitFor(() => writes.join('') === 'touch a\r', 'per-key input writes');
    assert.equal(activateCalls, 1, 'typing one command should activate workspace once');

    needsActivation = true;
    sendInput('l');
    await waitFor(() => writes.join('') === 'touch a\rl', 'input after activation needed');
    assert.equal(activateCalls, 2, 'workspace needing sync should activate again');

    sendInput('s');
    await waitFor(() => writes.join('') === 'touch a\rls', 'input after fresh activation');
    assert.equal(activateCalls, 2, 'clean active workspace should skip per-key activation');
  } finally {
    try { ws.terminate(); } catch { /* already closed */ }
    for (const client of fakeWss.clients) {
      try { client.terminate(); } catch { /* already closed */ }
    }
    await new Promise(resolve => fakeWss.close(resolve));
    await new Promise(resolve => {
      fakeServer.close(resolve);
      fakeServer.closeAllConnections?.();
    });
  }
});

await test('WS free shell command records trace, simulates SSH latency and tracks shell state', async () => {
  let terminalCallbacks = null;
  const writes = [];
  const writeTimes = [];
  const fakeSession = {
    async prepareSession() {},
    async prepareWorkspaceDir() {},
    async setTutorialDataId() {},
    attachTerminal: async (callbacks) => {
      terminalCallbacks = callbacks;
      return {
        write(data) {
          writes.push(data);
          writeTimes.push(performance.now());
        },
        interrupt() {},
        resize() {},
        close() {},
      };
    },
    resize: async () => {},
    interrupt: async () => {},
  };
  const beginCalls = [];
  const finishCalls = [];
  const fakeSave = {
    assertShellInput() {},
    needsWorkspaceActivation: () => false,
    activateActiveStepWorkspace: async () => {},
    beginShellCommand(spec) { beginCalls.push(spec); },
    finishShellCommand(token) { finishCalls.push(token); },
    markLabDirty() {},
    notifyWorkspaceChanged() {},
    finishCommand() {},
    async syncActiveProgress() {},
    async completeCommand({ tutorial, step, generation, commandToken = null, shellToken = null, work = null } = {}) {
      this.markLabDirty({ tutorial, step, generation });
      let value;
      try {
        value = typeof work === 'function'
          ? await work()
          : await this.syncActiveProgress({ tutorial, step, generation });
      } finally {
        if (commandToken) this.finishCommand(commandToken);
        if (shellToken) this.finishShellCommand(shellToken);
      }
      return { ok: true, error: null, value };
    },
  };
  const eventBus = {
    listeners: new Set(),
    publish(event) {
      const envelope = { ...event, seq: 1 };
      for (const listener of this.listeners) listener(envelope);
      return envelope;
    },
    subscribe(listener) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    },
  };
  const runtimeTrace = new RuntimeTrace({ enabled: true, capacity: 100 });
  const fakeServer = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const fakeWss = attachSocketServer(fakeServer, {
    runtimeManager: {
      hasSession: () => true,
      getActiveProviderKind: () => 'simulated-ssh',
    },
    getRuntimeSession: () => fakeSession,
    commandService: {},
    saveService: fakeSave,
    eventBus,
    runtimeTrace,
    getSimulatedLatencyMs: () => 40,
  });
  await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
  const ws = new WebSocket(`ws://127.0.0.1:${fakeServer.address().port}/ws`);
  const seen = [];
  ws.on('message', raw => seen.push(JSON.parse(raw.toString())));
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error(`timeout waiting for ${label}: ${JSON.stringify({ seen, writes })}`);
  };
  const sendInput = (data) => ws.send(JSON.stringify({
    type: 'input',
    data,
    tutorial: 'c-debug-lab',
    step: '01-pipeline',
    generation: 2,
  }));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('terminal ws open timeout')), 5000);
      ws.on('error', reject);
      ws.on('open', () => { clearTimeout(timer); resolve(); });
    });
    await waitFor(() => seen.some(msg => msg.type === 'ready'), 'ready');
    const typedAt = performance.now();
    sendInput('e');
    sendInput('c');
    sendInput('h');
    await waitFor(() => writes.join('') === 'ech', 'plain typing writes');
    assert.ok(writeTimes[0] - typedAt < 25, `plain typing must not be delayed: ${writeTimes[0] - typedAt}ms`);
    assert.equal(beginCalls.length, 0, 'plain typing does not start a shell cycle');
    const sentAt = performance.now();
    sendInput('o hi\r');
    await waitFor(() => writes.join('') === 'echo hi\r', 'command submit write');
    assert.ok(writeTimes.at(-1) - sentAt >= 25, `simulated SSH latency applied to command submit: ${writeTimes.at(-1) - sentAt}ms`);
    assert.equal(beginCalls.length, 1, 'input submit reserves the shell gate before writing to the PTY');
    terminalCallbacks.onShellEvent({ type: 'start' });
    terminalCallbacks.onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 1, 'shell start event reuses the reserved shell cycle');
    assert.equal(beginCalls[0].tutorial, 'c-debug-lab');
    assert.ok(beginCalls[0].token);
    terminalCallbacks.onShellEvent({ type: 'prompt' });
    await waitFor(
      () => seen.some(msg => msg.type === TUTORIAL_EVENT_MESSAGE_TYPE
        && msg.event?.type === TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED),
      'terminal completed'
    );
    terminalCallbacks.onShellEvent({ type: 'prompt' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(finishCalls, [beginCalls[0].token], 'shell state released on prompt event');
    const trace = runtimeTrace.snapshot().entries.filter(entry => entry.op === 'shellCommand');
    assert.equal(trace.length, 2, 'shell command start and completion are traced');
    assert.equal(trace[0].reason, 'terminal:command-start');
    assert.equal(trace[0].detail, 'started');
    assert.equal(trace[0].provider, 'simulated-ssh');
    assert.equal(trace[1].detail, 'finished');
    assert.equal(trace[1].provider, 'simulated-ssh');
    assert.ok(trace[1].simulatedMs >= 25, `trace records simulated delay: ${trace[1].simulatedMs}`);
    assert.ok(trace[1].durationMs >= 25, `trace records prompt cycle duration: ${trace[1].durationMs}`);
  } finally {
    try { ws.terminate(); } catch { /* already closed */ }
    for (const client of fakeWss.clients) {
      try { client.terminate(); } catch { /* already closed */ }
    }
    await new Promise(resolve => fakeWss.close(resolve));
    await new Promise(resolve => {
      fakeServer.close(resolve);
      fakeServer.closeAllConnections?.();
    });
  }
});

await test('WS terminal shell lifecycle is level-triggered and never wedges the save gate', async () => {
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`timeout waiting for ${label}`);
  };
  const sent = [];
  const ws = {
    OPEN: 1,
    readyState: 1,
    send(raw) { sent.push(JSON.parse(raw)); },
  };
  const writes = [];
  const interrupts = [];
  const terminals = [];
  const fakeSession = {
    async prepareSession() {},
    async prepareWorkspaceDir() {},
    async setTutorialDataId() {},
    attachTerminal: async (callbacks) => {
      terminals.push(callbacks);
      return {
        write(data) { writes.push(data); },
        interrupt() { interrupts.push('terminal'); },
        async resize() {},
        close() {},
      };
    },
    resize: async () => {},
    interrupt: async (handle) => { handle?.interrupt?.(); },
  };
  const beginCalls = [];
  const finishCalls = [];
  const dirtyCalls = [];
  const syncCalls = [];
  const notices = [];
  const fakeSave = {
    activeStep: { tutorialKey: 'tutorial', stepId: 'step', generation: 1 },
    assertShellInput() {},
    needsWorkspaceActivation: () => false,
    activateActiveStepWorkspace: async () => {},
    beginShellCommand(spec) { beginCalls.push(spec); },
    finishShellCommand(token) { finishCalls.push(token); },
    markLabDirty(spec) { dirtyCalls.push(spec); },
    notifyWorkspaceChanged(spec) { notices.push(spec); },
    async syncActiveProgress(spec) { syncCalls.push(spec); },
    finishCommand() {},
    async completeCommand({ tutorial, step, generation, commandToken = null, shellToken = null, work = null } = {}) {
      this.markLabDirty({ tutorial, step, generation });
      let error = null;
      let value;
      try {
        value = typeof work === 'function'
          ? await work()
          : await this.syncActiveProgress({ tutorial, step, generation });
      } catch (caught) {
        error = caught;
      } finally {
        if (commandToken) this.finishCommand();
        if (shellToken) this.finishShellCommand(shellToken);
      }
      return { ok: !error, error, value };
    },
  };
  const events = [];
  const eventBus = {
    publish(event) {
      const envelope = { ...event, seq: events.length + 1 };
      events.push(envelope);
      return envelope;
    },
  };
  const runtimeTrace = new RuntimeTrace({ enabled: true, capacity: 100 });
  const conn = new TerminalConnection({
    ws,
    runtimeManager: { hasSession: () => true, getActiveProviderKind: () => 'local' },
    getRuntimeSession: () => fakeSession,
    commandService: {},
    saveService: fakeSave,
    eventBus,
    runtimeTrace,
  });
  const input = (data) => conn.input({
    data,
    tutorial: 'tutorial',
    step: 'step',
    generation: 1,
  });
  try {
    conn.open();
    await waitFor(() => terminals.length === 1 && sent.some(msg => msg.type === 'ready'), 'terminal ready');

    // Submitting a line reserves the gate before the PTY write; the shell's
    // start/prompt events then only confirm and complete that reserved cycle.
    input('echo one\r');
    input('\r');
    await waitFor(() => writes.length === 2, 'inputs written');
    assert.equal(beginCalls.length, 1, 'newline submit reserves one shell cycle before writing');
    assert.equal(
      sent.filter(msg => msg.type === 'shell_state').at(-1)?.phase,
      'running',
      'submitted shell command reports the running phase'
    );
    assert.equal(beginCalls[0].tutorial, 'tutorial');
    assert.equal(beginCalls[0].step, 'step');
    assert.equal(beginCalls[0].generation, 1);
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 1, 'duplicate start reuses the reserved cycle');
    terminals[0].onShellEvent({ type: 'prompt' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await waitFor(() => events.length === 1, 'first completion event');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishCalls, [beginCalls[0].token]);
    assert.equal(events.length, 1, 'duplicate/idle prompts publish one completion');
    assert.equal(dirtyCalls.length, 1);
    assert.equal(syncCalls.length, 1);
    assert.equal(notices.length, 1);

    // A bare Enter with no command start releases its reservation quietly:
    // no completion event, dirty mark or trace entry is produced.
    input('\r');
    await waitFor(() => writes.length === 3, 'bare enter written');
    assert.equal(beginCalls.length, 2, 'bare enter still reserves the gate before writing');
    terminals[0].onShellEvent({ type: 'prompt' });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishCalls, [beginCalls[0].token, beginCalls[1].token]);
    assert.equal(events.length, 1, 'bare enter prompt publishes no completion');
    assert.equal(dirtyCalls.length, 1);
    assert.equal(runtimeTrace.snapshot().entries.filter(entry => entry.op === 'shellCommand').length, 2);

    // A queued command started after the first prompt remains gated on its own
    // start/prompt pair; pressing Enter while busy adds no gate cycles.
    input('sleep 1\n');
    input('echo queued\n');
    await waitFor(() => writes.length === 5, 'queued inputs written');
    assert.equal(beginCalls.length, 3, 'queued submit reserves one cycle while idle');
    terminals[0].onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 3, 'start confirms the reserved queued command cycle');
    input('\r');
    await waitFor(() => writes.length === 6, 'busy input written');
    assert.equal(beginCalls.length, 3, 'input during a running cycle adds no cycle');
    terminals[0].onShellEvent({ type: 'prompt' });
    await waitFor(() => finishCalls.length === 3, 'queued shell gate release');
    assert.deepEqual(finishCalls, [
      beginCalls[0].token,
      beginCalls[1].token,
      beginCalls[2].token,
    ]);
    // A typed-ahead command starts without its own reservation: the fallback
    // path acquires the gate at start time.
    terminals[0].onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 4, 'typed-ahead command start arms the gate');
    terminals[0].onShellEvent({ type: 'prompt' });
    await waitFor(() => events.length === 3, 'queued command completion');
    assert.ok(beginCalls[3].token !== beginCalls[2].token, 'each cycle has its own gate token');

    // A submit rejected by the gate owner never reaches the PTY.
    const originalBegin = fakeSave.beginShellCommand;
    fakeSave.beginShellCommand = () => {
      throw Object.assign(new Error('a command is already running'), {
        code: 'command_busy',
        statusCode: 409,
      });
    };
    input('blocked\n');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 6, 'rejected submit is not written to the terminal');
    assert.equal(beginCalls.length, 4, 'rejected submit adds no gate cycle');
    assert.equal(finishCalls.length, 4, 'rejected submit releases no token');
    assert.equal(sent.filter(msg => msg.type === 'error' && msg.code === 'command_busy').length, 1);

    // A typed-ahead start rejected by the gate owner is stopped immediately
    // instead of running a second command beside the gate holder.
    terminals[0].onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 4, 'rejected start adds no gate cycle');
    assert.equal(finishCalls.length, 4, 'rejected start releases no token');
    assert.deepEqual(interrupts, ['terminal'], 'rejected shell start interrupts the terminal');
    assert.equal(sent.filter(msg => msg.type === 'error' && msg.code === 'command_busy').length, 2);
    terminals[0].onShellEvent({ type: 'prompt' });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(finishCalls.length, 4, 'rejected prompt publishes no completion');
    assert.equal(events.length, 3, 'rejected prompt leaves completion events untouched');
    fakeSave.beginShellCommand = originalBegin;

    // Completion keeps the shell gate held until progress sync settles,
    // releases it on failure, and reports the failure to the client.
    let releaseSync = null;
    let syncStartedResolve = null;
    const syncStarted = new Promise(resolve => { syncStartedResolve = resolve; });
    fakeSave.syncActiveProgress = async (spec) => {
      syncCalls.push(spec);
      syncStartedResolve();
      await new Promise(resolve => { releaseSync = resolve; });
      throw Object.assign(new Error('progress flush failed'), { code: 'flush_failed' });
    };
    input('slow\n');
    await waitFor(() => writes.length === 7, 'slow command written');
    assert.equal(
      sent.filter(msg => msg.type === 'shell_state').at(-1)?.phase,
      'running',
      'slow command starts in the running phase'
    );
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await syncStarted;
    assert.equal(finishCalls.length, 4, 'gate stays held while progress sync is pending');
    assert.equal(events.length, 3, 'completion is not published before sync settles');
    assert.deepEqual(
      (({ busy, phase }) => ({ busy, phase }))(sent.filter(msg => msg.type === 'shell_state').at(-1) || {}),
      { busy: true, phase: 'syncing' },
      'prompt moves the client to the syncing phase while completion flushes'
    );
    releaseSync();
    await waitFor(
      () => finishCalls.length === 5
        && sent.some(msg => msg.type === 'error' && msg.code === 'flush_failed'),
      'failed sync finishes'
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(finishCalls.length, 5, 'failed sync still releases the shell gate');
    assert.equal(events.length, 3, 'failed sync does not publish terminal.command-completed');
    assert.equal(notices.length, 3, 'failed sync does not publish workspace changes');
    assert.equal(sent.filter(msg => msg.type === 'error' && msg.code === 'flush_failed').length, 1);
    assert.deepEqual(
      (({ busy, phase }) => ({ busy, phase }))(sent.filter(msg => msg.type === 'shell_state').at(-1) || {}),
      { busy: false, phase: null },
      'failed sync returns the shell state to idle'
    );

    // Finishing an interactive command must not inject input into the
    // persistent shell: a synthetic newline can be parsed as shell input and
    // arm a spurious shell cycle/gate while a save is racing. The prompt is
    // repainted from the shell's sideband prompt text instead.
    terminals[0].onShellEvent({ type: 'prompt-text', text: 'user@host:workspace$ ' });
    let shellWritesBeforeCommand = writes.length;
    conn.commandService = {
      async runInteractiveCommand({ hooks }) {
        hooks.onOutput?.('cmd-out');
        hooks.onDone?.(0);
        return { handle: { close() {}, interrupt() {} } };
      },
    };
    await conn.runCommand({ tutorial: 'tutorial', step: 'step', command: 'preview', generation: 1 });
    assert.equal(writes.length, shellWritesBeforeCommand, 'interactive command completion writes nothing to the persistent shell');
    assert.equal(conn.activeCommand, null, 'interactive command completion clears the active command');
    assert.equal(
      sent.filter(msg => msg.type === 'output').at(-1)?.data,
      '\r\nuser@host:workspace$ ',
      'interactive command completion repaints the shell prompt on a new line'
    );

    shellWritesBeforeCommand = writes.length;
    conn.commandService = {
      async runInteractiveCommand({ hooks }) {
        hooks.onOutput?.('cmd-out\n');
        hooks.onDone?.(0);
        return { handle: { close() {}, interrupt() {} } };
      },
    };
    await conn.runCommand({ tutorial: 'tutorial', step: 'step', command: 'preview', generation: 1 });
    assert.equal(writes.length, shellWritesBeforeCommand, 'interactive command with newline output writes nothing to the persistent shell');
    assert.equal(
      sent.filter(msg => msg.type === 'output').at(-1)?.data,
      'user@host:workspace$ ',
      'prompt repaint does not add a blank line after newline-terminated output'
    );

    shellWritesBeforeCommand = writes.length;
    const outputCountBeforeQuietCommand = sent.filter(msg => msg.type === 'output').length;
    conn.commandService = {
      async runInteractiveCommand({ hooks }) {
        hooks.onDone?.(0);
        return { handle: { close() {}, interrupt() {} } };
      },
    };
    await conn.runCommand({ tutorial: 'tutorial', step: 'step', command: 'preview', generation: 1 });
    assert.equal(writes.length, shellWritesBeforeCommand, 'quiet interactive command writes nothing to the persistent shell');
    assert.equal(
      sent.filter(msg => msg.type === 'output').length,
      outputCountBeforeQuietCommand,
      'quiet interactive command does not paint a duplicate prompt'
    );
    conn.commandService = {};

    // A line typed while a prompt's completion flush is still in flight is
    // held off the PTY so the next command cannot mutate the workspace while
    // completeCommand is still reading it. After the gate is released the
    // buffered line is replayed, reserves a fresh cycle, and completes.
    let releaseFlush = null;
    let holdFlush = true;
    syncStartedResolve = null;
    const flushStarted = new Promise(resolve => { syncStartedResolve = resolve; });
    fakeSave.syncActiveProgress = async (spec) => {
      syncCalls.push(spec);
      syncStartedResolve();
      if (holdFlush) await new Promise(resolve => { releaseFlush = resolve; });
      return { completed: {} };
    };
    input('slow two\n');
    await waitFor(() => writes.length === 8, 'slow flush command written');
    assert.equal(beginCalls.length, 6, 'slow flush command reserves a cycle');
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await flushStarted;
    assert.deepEqual(
      (({ busy, phase }) => ({ busy, phase }))(sent.filter(msg => msg.type === 'shell_state').at(-1) || {}),
      { busy: true, phase: 'syncing' },
      'prompt flush reports syncing rather than a running command'
    );
    input('during flush\n');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 8, 'input during prompt flush is held off the PTY');
    assert.equal(beginCalls.length, 6, 'input during prompt flush does not try to reserve the held gate');
    holdFlush = false;
    releaseFlush();
    await waitFor(() => writes.length === 9, 'buffered input is written after flush');
    await waitFor(() => beginCalls.length === 7, 'replayed submit arms the next cycle after flush');
    assert.notEqual(beginCalls[6].token, beginCalls[5].token, 'replayed cycle gets a fresh gate token');
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await waitFor(() => finishCalls.length === 7, 'replayed cycle completes after flush');
    assert.equal(events.length, 5, 'the flushed and replayed cycles publish completion');
    assert.deepEqual(
      (({ busy, phase }) => ({ busy, phase }))(sent.filter(msg => msg.type === 'shell_state').at(-1) || {}),
      { busy: false, phase: null },
      'replayed command finishes idle'
    );

    // Interrupting during a prompt flush drops held input instead of replaying
    // it after the gate is released.
    let releaseInterruptFlush = null;
    let holdInterruptFlush = true;
    syncStartedResolve = null;
    const interruptFlushStarted = new Promise(resolve => { syncStartedResolve = resolve; });
    fakeSave.syncActiveProgress = async (spec) => {
      syncCalls.push(spec);
      syncStartedResolve();
      if (holdInterruptFlush) await new Promise(resolve => { releaseInterruptFlush = resolve; });
      return { completed: {} };
    };
    input('slow three\n');
    await waitFor(() => writes.length === 10, 'interrupt flush command written');
    assert.equal(beginCalls.length, 8, 'interrupt flush command reserves a cycle');
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await interruptFlushStarted;
    input('cancelled line\n');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 10, 'cancelled line is held during flush');
    const interruptsBeforeButton = interrupts.length;
    await conn.interruptTerminal();
    assert.equal(interrupts.length, interruptsBeforeButton + 1, 'interrupt button reaches the PTY');
    holdInterruptFlush = false;
    releaseInterruptFlush();
    await waitFor(() => finishCalls.length === 8, 'interrupt flush cycle completes');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 10, 'interrupted held line is not replayed after flush');
    assert.equal(beginCalls.length, 8, 'interrupted held line reserves no cycle');
    assert.equal(events.length, 6, 'completed flush still publishes its completion');

    // Ctrl+C typed during a prompt flush also clears held input and interrupts
    // the PTY instead of being queued as terminal bytes.
    let releaseCtrlCFlush = null;
    let holdCtrlCFlush = true;
    syncStartedResolve = null;
    const ctrlCFlushStarted = new Promise(resolve => { syncStartedResolve = resolve; });
    fakeSave.syncActiveProgress = async (spec) => {
      syncCalls.push(spec);
      syncStartedResolve();
      if (holdCtrlCFlush) await new Promise(resolve => { releaseCtrlCFlush = resolve; });
      return { completed: {} };
    };
    input('slow four\n');
    await waitFor(() => writes.length === 11, 'ctrl-c flush command written');
    assert.equal(beginCalls.length, 9, 'ctrl-c flush command reserves a cycle');
    terminals[0].onShellEvent({ type: 'start' });
    terminals[0].onShellEvent({ type: 'prompt' });
    await ctrlCFlushStarted;
    input('also cancelled\n');
    const interruptsBeforeCtrlC = interrupts.length;
    input('\x03');
    await waitFor(() => interrupts.length === interruptsBeforeCtrlC + 1, 'ctrl-c interrupts during flush');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 11, 'ctrl-c and held line are not written during flush');
    holdCtrlCFlush = false;
    releaseCtrlCFlush();
    await waitFor(() => finishCalls.length === 9, 'ctrl-c flush cycle completes');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(writes.length, 11, 'ctrl-c clears held input without replay');
    assert.equal(beginCalls.length, 9, 'ctrl-c clearing adds no shell cycle');
    assert.equal(events.length, 7, 'ctrl-c flush cycle still publishes completion');
    fakeSave.syncActiveProgress = async (spec) => { syncCalls.push(spec); };

    // Shell exit mid-command releases the gate and traces an interrupted cycle.
    input('tail -f\n');
    await waitFor(() => writes.length === 12, 'long command written');
    terminals[0].onShellEvent({ type: 'start' });
    assert.equal(beginCalls.length, 10);
    terminals[0].onExit();
    assert.equal(finishCalls.length, 10, 'shell exit releases the active cycle');
    assert.equal(sent.some(msg => msg.type === 'status' && msg.status === 'shell_exited'), true);
    const entries = runtimeTrace.snapshot().entries.filter(entry => entry.op === 'shellCommand');
    const interrupted = entries.find(entry => entry.detail === 'interrupted');
    assert.ok(interrupted, 'interrupted trace recorded on shell exit');
    assert.equal(interrupted.error, 'shell exited');
    assert.equal(entries.filter(entry => entry.detail === 'started').length, 9);
    assert.equal(entries.filter(entry => entry.detail === 'finished').length, 8);
  } finally {
    try { conn.close(); } catch { /* already closed */ }
  }
});

console.log('\n--- Frontend module wiring ---');

await test('frontend modules do not depend on a global app-controller registry', async () => {
  const files = await fs.readdir(path.join(ROOT, 'client/js'));
  for (const file of files.filter(name => name.endsWith('.js'))) {
    const text = await fs.readFile(path.join(ROOT, 'client/js', file), 'utf8');
    assert.equal(text.includes('app-controller'), false, `${file} must not reference app-controller`);
  }
});

await test('frontend module named imports resolve to exported symbols', async () => {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  await walk(path.join(ROOT, 'client/js'));
  await walk(path.join(ROOT, 'shared'));
  const exported = new Map();
  const sources = new Map();
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    sources.set(file, text);
    const names = new Set();
    for (const match of text.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) {
      names.add(match[1]);
    }
    for (const match of text.matchAll(/export\s*\{([^}]*)\}/g)) {
      for (const part of match[1].split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        names.add(trimmed.includes(' as ') ? trimmed.split(' as ').pop().trim() : trimmed);
      }
    }
    exported.set(file, names);
  }
  for (const [file, text] of sources) {
    for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), match[2]);
      if (!exported.has(target)) continue;
      for (const part of match[1].split(',')) {
        const name = part.trim().split(' as ')[0].trim();
        if (!name) continue;
        assert.ok(
          exported.get(target).has(name),
          `${path.relative(ROOT, file)} imports missing ${name} from ${match[2]}`
        );
      }
    }
  }
});

await test('notebook modules do not import step-actions and stay acyclic', async () => {
  const dir = path.join(ROOT, 'client/js');
  const notebookFiles = (await fs.readdir(dir))
    .filter(name => name.startsWith('notebook') && name.endsWith('.js'));
  const graph = new Map();
  for (const file of notebookFiles) {
    const text = await fs.readFile(path.join(dir, file), 'utf8');
    assert.equal(
      /from\s+['"]\.\/step-actions\.js['"]/.test(text),
      false,
      `${file} must not import step-actions.js`
    );
    assert.equal(
      /from\s+['"]\.\/step-view\.js['"]/.test(text),
      false,
      `${file} must not import step-view.js`
    );
    const deps = [];
    for (const match of text.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)) {
      const dep = path.basename(match[1]);
      if (notebookFiles.includes(dep)) deps.push(dep);
    }
    graph.set(file, deps);
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (file, trail) => {
    if (visiting.has(file)) {
      const cycle = trail.slice(trail.indexOf(file)).concat(file);
      assert.fail(`notebook module import cycle: ${cycle.join(' -> ')}`);
    }
    if (visited.has(file)) return;
    visiting.add(file);
    for (const dep of graph.get(file) || []) visit(dep, trail.concat(file));
    visiting.delete(file);
    visited.add(file);
  };
  for (const file of notebookFiles) visit(file, []);
});

await test('frontend notebook lifecycle is wired through socket events and step snapshots', async () => {
  const terminalSrc = await fs.readFile(path.join(ROOT, 'client/js/terminal.js'), 'utf8');
  assert.doesNotMatch(
    terminalSrc,
    /from\s+['"]\.\/notebook\.js['"]/,
    'terminal.js must not know notebook lifecycle details'
  );
  assert.match(
    terminalSrc,
    /function notifySocketClosed\(/,
    'terminal.js must emit socket close through one guarded helper'
  );
  assert.match(
    terminalSrc,
    /export function reconnectWS\([^)]*\) \{[\s\S]*?notifySocketClosed\(\)/,
    'reconnectWS must publish socket close before suppressing the old onclose'
  );
  assert.match(
    terminalSrc,
    /ws\.onclose = \(\) => \{[\s\S]*?notifySocketClosed\(ws\)/,
    'natural socket close must publish the same lifecycle event'
  );

  const appSrc = await fs.readFile(path.join(ROOT, 'client/js/app.js'), 'utf8');
  assert.match(appSrc, /subscribeNotebookEvents\(handleNotebookEvent\)/);
  assert.match(
    appSrc,
    /subscribeSocketLifecycle\([\s\S]*?SOCKET_LIFECYCLE_EVENT\.CLOSED[\s\S]*?handleNotebookSocketClosed\(\)/,
    'app.js must wire socket close events to notebook reset'
  );

  const stepViewSrc = await fs.readFile(path.join(ROOT, 'client/js/step-view.js'), 'utf8');
  assert.match(stepViewSrc, /loadFilesIntoEditor\(/);
  assert.match(stepViewSrc, /loadNotebookFromStep\(/);
  for (const file of ['tutorial-loader.js', 'step-actions.js', 'lab-controller.js']) {
    const src = await fs.readFile(path.join(ROOT, 'client/js', file), 'utf8');
    assert.match(src, /applyStepFilesSnapshot\(/, `${file} must apply step files through step-view`);
    assert.doesNotMatch(src, /\bloadNotebookFromStep\b/, `${file} must not reload notebook directly`);
    assert.doesNotMatch(src, /\bloadFilesIntoEditor\b/, `${file} must not load editor files directly`);
  }

  const stepActionsSrc = await fs.readFile(path.join(ROOT, 'client/js/step-actions.js'), 'utf8');
  assert.match(
    stepActionsSrc,
    /existingIndex >= 0 && isFileDirty\(state\.currentFiles\[existingIndex\]\)/,
    'reopening a dirty file from the tree must not overwrite unsaved content'
  );
});

await test('socket lifecycle hub fans out close, reconnect and notebook events', async () => {
  const mod = await import('../client/js/socket-lifecycle.js');
  const events = [];
  const messages = [];
  const offLifecycle = mod.subscribeSocketLifecycle(event => events.push(event));
  const offNotebook = mod.subscribeNotebookEvents(message => messages.push(message));
  try {
    mod.emitSocketClosed({ reason: 'manual' });
    mod.emitSocketReconnected();
    mod.emitNotebookEvent({ type: 'notebook_event', event: 'job_done' });
  } finally {
    offLifecycle();
    offNotebook();
  }
  mod.emitSocketClosed();
  mod.emitNotebookEvent({ type: 'notebook_event', event: 'late' });
  assert.deepEqual(events, [
    { type: 'closed', reason: 'manual' },
    { type: 'reconnected' },
  ]);
  assert.deepEqual(messages, [{ type: 'notebook_event', event: 'job_done' }]);
  assert.throws(() => mod.subscribeSocketLifecycle(null), /must be a function/);
  assert.throws(() => mod.subscribeNotebookEvents('bad'), /must be a function/);
});

await test('client modules stay free of import cycles', async () => {
  const dir = path.join(ROOT, 'client/js');
  const files = [];
  const walk = async (current) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  await walk(dir);
  const graph = new Map();
  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    const text = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const deps = new Set();
    for (const match of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), match[1]);
      if (files.includes(target)) deps.add(target);
    }
    graph.set(file, [...deps]);
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (file, trail) => {
    if (visiting.has(file)) {
      const cycle = trail.slice(trail.indexOf(file)).concat(file).map(f => path.relative(ROOT, f));
      assert.fail(`client module import cycle: ${cycle.join(' -> ')}`);
    }
    if (visited.has(file)) return;
    visiting.add(file);
    for (const dep of graph.get(file) || []) visit(dep, trail.concat(file));
    visiting.delete(file);
    visited.add(file);
  };
  for (const file of files) visit(file, []);
});

await test('offline player serves tutorial, read-only editor, local progress and previews', async () => {
  const offlineTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-offline-'));
  let offlineRuntime = null;
  try {
    const offlineConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(offlineTmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    const offlineServices = createServices(offlineConfig, { localLabSupported: () => false });
    offlineRuntime = await startIsolatedServer(offlineServices);
    const offlineBase = `http://127.0.0.1:${offlineRuntime.server.address().port}`;
    const oreq = async (method, route, body) => {
      const res = await fetch(`${offlineBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await oreq('GET', '/api/runtime');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.session_ready, false);
    assert.equal(res.json.player.local_lab_supported, false);

    res = await oreq('GET', '/api/tutorials');
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.tutorials.some(tu => (tu.source_key || tu.id) === 'c-debug-lab'));

    res = await oreq('POST', '/api/steps/load', { tutorial: 'c-debug-lab', step: '01-pipeline' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime_available, false);
    assert.equal(res.json.editable, false);

    res = await oreq('POST', '/api/steps/load', { tutorial: 'c-debug-lab', step: '02-first-program' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime_available, false);
    assert.equal(res.json.editable, false);
    assert.equal(res.json.commands_allowed, false);
    assert.equal(res.json.workspace_active, false);
    assert.equal(res.json.hasOwnSave, true);
    assert.ok(res.json.files.some(file => file.name === 'hello.c'));
    assert.ok(res.json.files.find(file => file.name === 'hello.c').version.startsWith('sha256:'));

    const offlineSaveRoot = path.join(offlineConfig.runtimeStateDir, 'saves', 'c-debug-lab', 'dev');
    const offlineMetadata = JSON.parse(await fs.readFile(path.join(offlineSaveRoot, 'save.json'), 'utf8'));
    assert.equal(offlineMetadata.current_step, '02-first-program');
    assert.equal(offlineMetadata.completed['01-pipeline'], true);
    assert.ok(offlineMetadata.visited.includes('02-first-program'));
    await fs.access(path.join(offlineSaveRoot, 'steps', '02-first-program', 'files', 'hello.c'));

    const root = offlineServices.workspaceService.workspaceRoot();
    res = await oreq('GET', `/api/fs/ls?tree=1&path=${encodeURIComponent(root)}`);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.entries.some(entry => entry.name === 'hello.c'));

    res = await oreq('GET', `/api/fs/ls?path=${encodeURIComponent(root)}`);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.files.some(file => file.name === 'hello.c'));

    res = await oreq('POST', '/api/fs/read', { path: `${root}/hello.c` });
    assert.equal(res.status, 200, res.text);
    assert.match(res.json.content, /int main/);
    assert.ok(res.json.version.startsWith('sha256:'));

    for (const [route, body] of [
      ['/api/steps/save', { tutorial: 'c-debug-lab', step: '02-first-program', files: [] }],
      ['/api/steps/reset', { tutorial: 'c-debug-lab', step: '02-first-program' }],
      ['/api/steps/solution', { tutorial: 'c-debug-lab', step: '02-first-program' }],
      ['/api/commands/run', { tutorial: 'c-debug-lab', step: '02-first-program', command: 'test' }],
    ]) {
      res = await oreq('POST', route, body);
      assert.equal(res.status, 503, `${route}: ${res.text}`);
      assert.equal(res.json.code, 'lab_unconfigured', route);
    }

    res = await oreq('GET', '/api/tutorials/c-debug-lab/preview/01-pipeline/');
    assert.equal(res.status, 200, res.text);
    assert.match(res.text, /C 编译管线/);

    res = await oreq('GET', '/api/diagnostics?tutorial=c-debug-lab');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime.session_ready, false);
    assert.equal(res.json.runtime.requirements.platform, 'linux');
    assert.ok(res.json.runtime.requirements.commands.gcc);
    assert.equal(res.json.player.local_lab_supported, false);

    res = await oreq('POST', '/api/lab/local', { tutorial: 'c-debug-lab', step: '02-first-program' });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.json.code, 'local_unsupported');
    assert.equal(offlineServices.runtimeManager.hasSession(), false);
    assert.equal(offlineServices.runtimeManager.getSelectedProviderKind(), null);
    assert.deepEqual(await offlineServices.environmentStore.read(), { kind: null });
  } finally {
    await closeIsolatedServer(offlineRuntime);
    await fs.rm(offlineTmp, { recursive: true, force: true });
  }
});

await test('python environment routes discover, select and apply an environment to commands and diagnostics', async () => {
  const id = 'zz-python-env-route-fixture';
  const pkg = path.join(TUTORIALS_DIR, id);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-routes-pyenv-'));
  let localRuntime = null;
  let localServices = null;
  let localProvider = null;
  try {
    await fs.rm(pkg, { recursive: true, force: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-env', 'files'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-env', 'commands'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id,
      version: '1.0.0',
      title: 'Python env route fixture',
      description: 'fixture',
      language: 'python',
      default_panels: ['tutorial', 'terminal'],
      steps: [{
        id: '01-env',
        title: 'Env',
        entry_file: 'main.py',
        commands: [{
          id: 'check',
          type: 'test',
          label: 'Check',
          terminal: 'captured',
          timeout_sec: 10,
          script: 'steps/01-env/commands/check.sh',
        }],
      }],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-env', 'instructions.md'), 'Python env fixture\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-env', 'files', 'main.py'), 'print("fixture")\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-env', 'commands', 'check.sh'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'printf \'bin=%s\\n\' "$(command -v python3)"',
      'printf \'conda=%s\\n\' "${CONDA_PREFIX-}"',
      'printf \'venv=%s\\n\' "${VIRTUAL_ENV-}"',
      'python3 -c \'print("python-marker")\'',
      '',
    ].join('\n'));

    const envDir = path.join(tmp, 'envs', 'ml');
    const binDir = path.join(envDir, 'bin');
    const fakePython = path.join(binDir, 'python3');
    await fs.mkdir(binDir, { recursive: true });
    await fs.writeFile(fakePython, [
      '#!/bin/sh',
      'if [ "${1-}" = "-c" ]; then',
      '  printf \'fake-python:%s\\n\' "${CONDA_PREFIX-}"',
      '  exit 0',
      'fi',
      'echo fake-python',
      '',
    ].join('\n'));
    await fs.chmod(fakePython, 0o755);
    const probeOutput = {
      ok: true,
      environments: [
        {
          key: 'system:python3',
          type: 'system',
          name: 'python3',
          python: '/usr/bin/python3',
          binDir: '/usr/bin',
          envDir: null,
          version: '3.12.3',
          ipykernel: false,
        },
        {
          key: `conda:${envDir}`,
          type: 'conda',
          name: 'ml',
          python: fakePython,
          binDir,
          envDir,
          version: '3.11.15',
          ipykernel: true,
          jupyter_client: true,
        },
      ],
    };

    const localConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    localServices = createServices(localConfig, { localLabSupported: () => true });
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    localProvider = new LocalRuntimeProvider({
      workspaceDir: localConfig.workspaceDir,
      hostSavesDir: localConfig.hostSavesDir,
      workspaceLink,
      home,
    });
    localProvider.session.home = home;
    localProvider.session.rcFile = path.join(home, '.multilab', 'bashrc');
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    localProvider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
    let probeRuns = 0;
    const originalExec = localProvider.session.exec.bind(localProvider.session);
    localProvider.session.exec = async (cmdArray, opts = {}) => {
      if (
        Array.isArray(cmdArray)
        && cmdArray[0] === 'timeout'
        && String(cmdArray[3] || '').includes('multilab-python-env')
      ) {
        probeRuns += 1;
        return { exitCode: 0, stdout: `probe log\n${JSON.stringify(probeOutput)}\n`, stderr: '' };
      }
      return originalExec(cmdArray, opts);
    };
    localServices.runtimeManager.registerProvider(localProvider);
    await localServices.runtimeManager.ensureForProvider('local');
    localRuntime = await startIsolatedServer(localServices);
    const localBase = `http://127.0.0.1:${localRuntime.server.address().port}`;
    const lreq = async (method, route, body) => {
      const res = await fetch(`${localBase}${route}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    let res = await lreq('GET', `/api/runtime/python-environments?tutorial=${id}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.provider, 'local');
    assert.equal(res.json.session_ready, true);
    assert.equal(res.json.selected, null);
    assert.deepEqual(res.json.environments.map(env => env.key), [
      'system:python3',
      `conda:${envDir}`,
    ]);
    assert.equal(probeRuns, 1);

    res = await lreq('GET', `/api/runtime/python-environments?tutorial=${id}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(probeRuns, 1);
    res = await lreq('GET', `/api/runtime/python-environments?tutorial=${id}&refresh=1`);
    assert.equal(res.status, 200, res.text);
    assert.equal(probeRuns, 2);

    res = await lreq('POST', '/api/runtime/python-environment', {
      tutorial: id,
      key: 'conda:/missing/env',
    });
    assert.equal(res.status, 404, res.text);
    assert.equal(res.json.code, 'python_environment_not_found');

    res = await lreq('POST', '/api/runtime/python-environment', {
      tutorial: id,
      key: `conda:${envDir}`,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.selected.key, `conda:${envDir}`);
    assert.equal(res.json.environments.length, 2);
    assert.equal(localProvider.session.pythonEnv.key, `conda:${envDir}`);
    const rcPath = path.join(home, '.multilab', 'bashrc');
    const rc = await fs.readFile(rcPath, 'utf8');
    assert.ok(rc.includes(`export PATH='${binDir}':\"$PATH\"`));
    assert.ok(rc.includes(`export CONDA_PREFIX='${envDir}'`));
    const store = JSON.parse(await fs.readFile(path.join(localConfig.runtimeStateDir, 'python-environments.json'), 'utf8'));
    assert.equal(store.selections[`local|${id}`].key, `conda:${envDir}`);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-env' });
    assert.equal(res.status, 200, res.text);
    let generation = res.json.generation;
    res = await lreq('POST', '/api/commands/run', {
      tutorial: id,
      step: '01-env',
      command: 'check',
      generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.passed, true, res.text);
    assert.ok(res.json.output.includes(`bin=${fakePython}`), res.text);
    assert.ok(res.json.output.includes(`conda=${envDir}`), res.text);
    assert.ok(res.json.output.includes(`fake-python:${envDir}`), res.text);

    res = await lreq('GET', `/api/diagnostics?tutorial=${id}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.runtime.python_environments.selected.key, `conda:${envDir}`);
    assert.equal(res.json.runtime.python_environments.environments.length, 2);
    assert.equal(res.json.runtime.python_environments.session_ready, true);

    res = await lreq('POST', '/api/runtime/python-environment', {
      tutorial: id,
      key: '',
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.selected, null);
    assert.equal(localProvider.session.pythonEnv, null);
    const clearedRc = await fs.readFile(rcPath, 'utf8');
    assert.equal(clearedRc.includes('CONDA_PREFIX'), false);

    res = await lreq('POST', '/api/steps/load', { tutorial: id, step: '01-env' });
    assert.equal(res.status, 200, res.text);
    generation = res.json.generation;
    res = await lreq('POST', '/api/commands/run', {
      tutorial: id,
      step: '01-env',
      command: 'check',
      generation,
    });
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.output.includes('python-marker'), res.text);
    assert.equal(res.json.output.includes('fake-python:'), false);
    assert.ok(!res.json.output.includes(`bin=${fakePython}`), res.text);
  } finally {
    await closeIsolatedServer(localRuntime);
    await localServices?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

console.log('\n--- Frontend static shell ---');

await test('GET / serves the app shell and module assets', async () => {
  const page = await request('GET', '/');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('id="loading-msg"'));
  assert.ok(page.text.includes('id="tutorial-content"'));
  assert.ok(page.text.includes('id="pane-diagnostics"'));
  assert.ok(page.text.includes('/js/main.js'));
  for (const asset of [
    '/js/main.js',
    '/js/app.js',
    '/js/header-menus.js',
    '/js/tutorial-catalog.js',
    '/js/tutorial-events.js',
    '/js/notebook.js',
    '/js/notebook-state.js',
    '/js/notebook-model.js',
    '/js/notebook-output.js',
    '/js/notebook-cell-dom.js',
    '/js/notebook-host.js',
    '/js/notebook-editors.js',
    '/js/notebook-chrome.js',
    '/js/notebook-cells.js',
    '/js/notebook-panel.js',
    '/js/notebook-kernel.js',
    '/js/state.js',
    '/js/views/overlayTemplates.js',
    '/js/panel-layout.js',
    '/js/preview-controller.js',
    '/js/preview-theme.js',
  ]) {
    const res = await request('GET', asset);
    assert.equal(res.status, 200, asset);
  }
});

await test('overlay templates mount file picker markup', async () => {
  const { mountOverlays } = await import('../client/js/views/overlayTemplates.js');
  const previousDocument = globalThis.document;
  let inserted = '';
  globalThis.document = { getElementById: () => null };
  try {
    mountOverlays({
      insertAdjacentHTML: (position, html) => {
        assert.equal(position, 'beforeend');
        inserted += html;
      },
    });
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
  for (const id of [
    'file-picker-overlay',
    'file-picker-list',
  ]) {
    assert.ok(inserted.includes(`id="${id}"`), id);
  }
});

for (const file of ['client/js/views/overlayTemplates.js', 'client/js/main.js']) {
  // Keep path checks explicit for future template moves.
  await fs.access(path.join(ROOT, file));
}

await closeIsolatedServer(runtime);
await fs.rm(tmpState, { recursive: true, force: true });

console.log('\n--- summary ---');
console.log(`Route tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
