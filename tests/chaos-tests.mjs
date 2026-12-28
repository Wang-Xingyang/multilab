/**
 * MultiLab chaos/abnormal-interaction tests for the tutorial packages.
 *
 * Simulates impatient and adversarial user behavior against an isolated
 * in-process server: rapid step switching, duplicate commands, stale
 * responses, locked/lecture permission attempts, races, and previews.
 */
import assert from 'assert/strict';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { loadConfig } from '../server/config.js';
import { createServices } from '../server/composition.js';
import { startRuntimeServer } from '../server/runtimeServer.js';
import { attachSocketServer } from '../server/ws/socketServer.js';
import { LOCAL_WORKSPACE_LINK } from '../server/runtime/localShellEnv.js';
import { TUTORIAL_EVENT, TUTORIAL_EVENT_MESSAGE_TYPE } from '../shared/event-contract.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failed += 1;
    failures.push(name);
    console.error(`  FAIL  ${name}`);
    console.error(`        ${String(e.stack || e.message).split('\n').slice(0, 8).join('\n        ')}`);
  }
}

const originalWorkspaceTarget = await fs.readlink(LOCAL_WORKSPACE_LINK).catch(() => null);
const originalWorkspaceDir = originalWorkspaceTarget
  ? await fs.stat(path.resolve(path.dirname(LOCAL_WORKSPACE_LINK), originalWorkspaceTarget))
    .then(stat => stat.isDirectory()).catch(() => false)
  : false;
const tmpState = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-chaos-'));
const config = loadConfig({
  RUNTIME_STATE_DIR: tmpState,
  TUTORIALS_DIR,
  PORT: '0',
});
const services = createServices(config);
await services.environmentStore.write('local');
const { server, wss } = await startRuntimeServer(services, { startExternalWatch: false });
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: !process.env.ML_CHAOS_HEADED });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', err => pageErrors.push(err.message));
await page.addInitScript(() => {
  window.__wsSent = [];
  const originalSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function patchedSend(data) {
    try { window.__wsSent.push(JSON.parse(String(data))); } catch { /* ignore */ }
    return originalSend.call(this, data);
  };
});

function api(p, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${p}`, init).then(async r => {
    const text = await r.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* keep text */ }
    return { ok: r.ok, status: r.status, body: parsed };
  });
}
const apiJson = (p, body) => api(p, { method: 'POST', body });

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeout = 10000, label = 'condition') {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      if (await page.evaluate(predicate)) return;
    } catch (e) {
      lastError = e;
    }
    await delay(40);
  }
  throw new Error(`timeout waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

async function resetWsSent() {
  await page.evaluate(() => { window.__wsSent = []; });
}

async function wsFramesOfType(type) {
  return page.evaluate(t => (window.__wsSent || []).filter(msg => msg.type === t), type);
}

async function stateSnapshot() {
  return page.evaluate(async () => {
    const { state } = await import('/js/state.js');
    const step = state.currentTutorial?.steps?.[state.currentStep];
    return {
      tutorial: state.currentTutorial?.id || null,
      stepId: step?.id || null,
      files: state.currentFiles.map(f => f.name),
      active: state.currentFiles[state.activeFileIndex]?.name || null,
      content: state.currentFiles[state.activeFileIndex]?.content || '',
      modified: state.currentFiles.map(f => f.content !== f.originalContent),
      editable: Boolean(state.currentStepAccess?.editable),
      needsEdit: state.currentStepAccess?.needs_edit,
      generation: state.currentStepAccess?.generation,
      busy: Boolean(state.commandBusy),
      stepIndex: state.currentStep,
    };
  });
}

async function waitStep(n, total) {
  await page.waitForFunction(
    ([idx, count]) => {
      const el = document.querySelector('#step-now b');
      return el && el.textContent.trim() === `${idx} / ${count}`;
    },
    [n, total],
    { timeout: 15000 }
  );
  await waitFor(async () => {
    const { state } = await import('/js/state.js');
    return state.stepLoading === false && state.currentStepAccess?.generation != null;
  }, 15000, `step ${n}/${total} load`);
}

async function clickDot(n) {
  await page.locator(`#step-dots .step-dot[title*="第 ${n} 步"]`).click();
}

async function confirmDialog() {
  await page.waitForSelector('.app-dialog', { timeout: 5000 });
  await page.click('.app-dialog .dialog-actions button:last-child');
  await page.waitForSelector('.app-dialog', { state: 'detached', timeout: 5000 });
}

async function openTutorialFromPicker(titlePart, totalSteps) {
  await page.click('#tutorial-picker-btn');
  await page.waitForSelector('#tutorial-picker.open');
  await page.locator('.tutorial-picker-item', { hasText: titlePart }).click();
  await page.waitForFunction(() => !document.getElementById('tutorial-picker')?.classList.contains('open'));
  await page.waitForFunction(
    text => (document.getElementById('tutorial-picker-label')?.textContent || '').includes(text),
    titlePart,
    { timeout: 15000 }
  );
  if (totalSteps) {
    await page.waitForFunction(
      total => /^\d+ \/ \d+$/.test(document.querySelector('#step-now b')?.textContent?.trim() || '')
        && document.querySelector('#step-now b')?.textContent?.trim().endsWith(`/ ${total}`),
      totalSteps,
      { timeout: 15000 }
    );
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.stepLoading === false && state.currentStepAccess?.generation != null;
    }, 15000, `tutorial ${titlePart} step load`);
  }
}

async function previewFrame() {
  const frame = page.frames().find(f => f !== page.mainFrame());
  assert.ok(frame, 'preview iframe should exist');
  return frame;
}

async function completeTutorial(tutorial) {
  const detail = (await api(`/api/tutorials/${tutorial}`)).body;
  assert.ok(Array.isArray(detail.steps), `missing steps for ${tutorial}`);
  for (const step of detail.steps) {
    const loaded = await apiJson('/api/steps/load', { tutorial, step: step.id });
    assert.ok(loaded.ok, `load ${tutorial}/${step.id}: ${JSON.stringify(loaded.body)}`);
    const generation = loaded.body.generation;
    if (step.has_solution) {
      const solved = await apiJson('/api/steps/solution', { tutorial, step: step.id, generation });
      assert.ok(solved.ok, `solution ${step.id}: ${JSON.stringify(solved.body)}`);
    }
    const testCmd = (step.commands || []).find(c => c.type === 'test');
    if (testCmd) {
      const tested = await apiJson('/api/commands/run', {
        tutorial,
        step: step.id,
        command: testCmd.id || testCmd.type,
        generation,
      });
      assert.equal(tested.body.passed, true, `test ${tutorial}/${step.id}: ${JSON.stringify(tested.body)}`);
    }
  }
}

async function editorSetValue(value) {
  await page.evaluate(async (text) => {
    const { state } = await import('/js/state.js');
    state.editor.setValue(text);
  }, value);
}

async function editorGetValue() {
  return page.evaluate(async () => {
    const { state } = await import('/js/state.js');
    return state.editor.getValue();
  });
}

try {
  console.log(`\n--- Chaos tests (${baseUrl}) ---`);
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitStep(1, 6);
  await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });

  await test('教程列表与自定义教程目录一致且快速来回切换不串数据', async () => {
    const list = (await api('/api/tutorials')).body.tutorials.map(t => t.id);
    const expectedDirs = [];
    const entries = await fs.readdir(TUTORIALS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const hasManifest = await fs.access(path.join(TUTORIALS_DIR, entry.name, 'multilab.json'))
        .then(() => true, () => false);
      if (hasManifest) expectedDirs.push(entry.name);
    }
    expectedDirs.sort((a, b) => a.localeCompare(b));
    assert.deepEqual(
      [...list].sort((a, b) => a.localeCompare(b)),
      expectedDirs,
      'tutorial list should match development tutorial directories'
    );
    assert.ok(list.includes('c-debug-lab') && list.includes('python-data-lab'));

    await openTutorialFromPicker('Python 数据分析', 3);
    await clickDot(1);
    await waitStep(1, 3);
    assert.equal(await page.locator('#step-dots .step-dot').count(), 3);
    assert.equal(await page.locator('#tutorial-picker-label').innerText(), 'Python 数据分析：环境选择与图表预览');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const pythonPreview = await previewFrame();
    await pythonPreview.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 15000 });
    assert.equal(await pythonPreview.locator('#ready-pill').innerText(), '缺 2 个包');
    await pythonPreview.locator('#env-list .env', { hasText: 'conda: ds' }).click();
    assert.equal(await pythonPreview.locator('#ready-pill').innerText(), '依赖满足');

    await openTutorialFromPicker('C 语言实验', 6);
    await clickDot(1);
    await waitStep(1, 6);
    assert.equal(await page.locator('#step-dots .step-dot').count(), 6);
    assert.equal(await page.locator('#tutorial-picker-label').innerText(), 'C 语言实验：编译、调试与检查');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
  });

  await test('lecture 步骤只读限制和交互预览', async () => {
    assert.equal(await page.locator('#editor-column').isVisible(), false);
    assert.equal(await page.locator('#run-btn').isVisible(), false);
    assert.equal(await page.locator('#test-btn').isVisible(), false);
    assert.equal(await page.locator('#revert-btn').isVisible(), false);
    assert.equal(await page.locator('#solution-btn').isVisible(), false);
    assert.equal(await page.locator('#preview-btn').isVisible(), true);
    assert.equal(await page.locator('#preview-btn').isEnabled(), true);

    const frame = await previewFrame();
    await frame.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 15000 });
    await frame.locator('#step-btn').click();
    assert.equal(await frame.locator('#detail-name').innerText(), '源文件');
    await frame.locator('#step-btn').click();
    assert.equal(await frame.locator('#detail-name').innerText(), '预处理');
    await frame.locator('#reset-btn').click();
    assert.equal(await frame.locator('#phase').innerText(), 'idle');
    await frame.locator('#auto-btn').click();
    await frame.waitForFunction(() => document.getElementById('phase').textContent !== 'idle', null, { timeout: 3000 });
    await frame.locator('#auto-btn').click();
    await frame.locator('#reset-btn').click();

    for (const endpoint of ['save', 'reset', 'solution']) {
      const body = endpoint === 'save'
        ? { tutorial: 'c-debug-lab', step: '01-pipeline', files: [{ name: 'hack.c', content: 'x' }] }
        : { tutorial: 'c-debug-lab', step: '01-pipeline' };
      const res = await apiJson(`/api/steps/${endpoint}`, body);
      assert.equal(res.status, 403, `${endpoint} should reject lecture edit`);
      assert.equal(res.body.code, 'not_editable');
    }
    const previewRes = await apiJson('/api/commands/run', {
      tutorial: 'c-debug-lab', step: '01-pipeline', command: 'preview',
    });
    assert.equal(previewRes.status, 404);
    assert.equal(previewRes.body.code, 'command_not_found');
    const runRes = await apiJson('/api/commands/run', {
      tutorial: 'c-debug-lab', step: '01-pipeline', command: 'run',
    });
    assert.equal(runRes.ok, false);

    const inputReply = await new Promise((resolve, reject) => {
      const WS = require('ws').WebSocket;
      const ws = new WS(`${baseUrl.replace(/^http/, 'ws')}/ws`);
      const timer = setTimeout(() => { ws.close(); reject(new Error('ws timeout')); }, 5000);
      ws.on('open', () => ws.send(JSON.stringify({
        type: 'input', tutorial: 'c-debug-lab', step: '01-pipeline', data: 'x',
      })));
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'error') {
          clearTimeout(timer);
          ws.close();
          resolve(msg);
        }
      });
      ws.on('error', reject);
    });
    assert.equal(inputReply.code, 'not_editable');
  });

  await test('未解锁步骤越权操作全程被拦截且编辑器只读', async () => {
    await clickDot(4);
    await waitStep(4, 6);
    const info = await stateSnapshot();
    assert.equal(info.editable, false);
    assert.equal(info.needsEdit, true);
    const readOnly = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return state.editor.getOption(monaco.editor.EditorOption.readOnly);
    });
    assert.equal(readOnly, true);
    const readOnlyMessage = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return state.editor.getOption(monaco.editor.EditorOption.readOnlyMessage)?.value || '';
    });
    assert.equal(readOnlyMessage, '前面的步骤还没检查通过，当前步骤尚未解锁，暂不可编辑');
    for (const id of ['run-btn', 'test-btn', 'preview-btn', 'revert-btn', 'solution-btn']) {
      assert.equal(await page.locator(`#${id}`).isEnabled(), false, `${id} should be disabled`);
    }
    const before = await stateSnapshot();
    for (const endpoint of ['save', 'reset', 'solution']) {
      const body = endpoint === 'save'
        ? { tutorial: 'c-debug-lab', step: '04-multi-file', files: [{ name: 'hello.c', content: 'hack' }], generation: before.generation }
        : { tutorial: 'c-debug-lab', step: '04-multi-file', generation: before.generation };
      const res = await apiJson(`/api/steps/${endpoint}`, body);
      assert.equal(res.status, 403, `${endpoint} should reject locked step`);
      assert.equal(res.body.code, 'not_editable');
    }
    const runRes = await apiJson('/api/commands/run', {
      tutorial: 'c-debug-lab', step: '04-multi-file', command: 'test', generation: before.generation,
    });
    assert.equal(runRes.status, 403);
    assert.equal(runRes.body.code, 'not_editable');
    const previewRes = await apiJson('/api/commands/run', {
      tutorial: 'c-debug-lab', step: '04-multi-file', command: 'preview', generation: before.generation,
    });
    assert.equal(previewRes.status, 403);
  });

  await test('陈旧 generation 和错误步骤请求返回明确错误而不是崩溃', async () => {
    const step2 = (await apiJson('/api/steps/load', { tutorial: 'c-debug-lab', step: '02-first-program' })).body;
    const step3 = (await apiJson('/api/steps/load', { tutorial: 'c-debug-lab', step: '03-refactor' })).body;
    assert.ok(step2.generation && step3.generation && step2.generation !== step3.generation);
    const staleSave = await apiJson('/api/steps/save', {
      tutorial: 'c-debug-lab', step: '03-refactor', files: [], generation: step2.generation,
    });
    assert.equal(staleSave.status, 409);
    assert.equal(staleSave.body.code, 'step_stale');
    const inactive = await apiJson('/api/steps/save', {
      tutorial: 'c-debug-lab', step: '02-first-program', files: [], generation: step2.generation,
    });
    assert.equal(inactive.status, 409);
    assert.equal(inactive.body.code, 'step_inactive');
    const missing = await apiJson('/api/steps/save', { tutorial: 'c-debug-lab' });
    assert.equal(missing.status, 400);
    const noStep = await apiJson('/api/steps/load', { tutorial: 'c-debug-lab', step: 'no-such-step' });
    assert.equal(noStep.status, 404);
    const noTutorial = await api('/api/tutorials/ghost-lab');
    assert.equal(noTutorial.status, 404);
    const noSolution = await apiJson('/api/steps/solution', {
      tutorial: 'c-debug-lab', step: '01-pipeline', generation: step3.generation,
    });
    assert.equal(noSolution.ok, false);
    const wrongWay = await apiJson('/api/commands/run', {
      tutorial: 'web-preview-lab', step: '03-live-server', command: 'preview',
    });
    assert.equal(wrongWay.status, 400);
    assert.equal(wrongWay.body.code, 'interactive_command_required');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '3 / 6', null, { timeout: 15000 });
  });

  await test('使用答案和重置确认框、检查通过后解锁下一步', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    await page.click('#solution-btn');
    await confirmDialog();
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentFiles.some(f => f.content.includes('printf("Hello, C Lab!\\n");')) && !state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'step 2 solution applied');
    await page.click('#test-btn');
    await page.waitForSelector('#pane-test-results.visible', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#test-result-badge')?.textContent?.trim() === 'PASS', null, { timeout: 10000 });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['02-first-program'] === true;
    }, 5000, 'step 2 complete');

    await clickDot(3);
    await waitStep(3, 6);
    const unlocked = await stateSnapshot();
    assert.equal(unlocked.editable, true);
    assert.equal(await page.locator('#run-btn').isEnabled(), true);
    assert.ok(unlocked.content.includes('Hello, C Lab!'), 'step 3 should inherit step 2 save');
    await page.click('#test-btn');
    await page.waitForFunction(() => document.querySelector('#test-result-badge')?.textContent?.trim() === 'FAIL', null, { timeout: 10000 });
    await page.click('#solution-btn');
    await confirmDialog();
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentFiles.some(f => f.content.includes('print_greeting'));
    }, 5000, 'step 3 solution applied');
    await page.click('#test-btn');
    await page.waitForFunction(() => document.querySelector('#test-result-badge')?.textContent?.trim() === 'PASS', null, { timeout: 10000 });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['03-refactor'] === true;
    }, 5000, 'step 3 complete');
  });

  await test('重置步骤清除完成状态并可再次解锁', async () => {
    await page.click('#revert-btn');
    await confirmDialog();
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['03-refactor'] !== true
        && !state.currentFiles.some(f => f.content.includes('print_greeting'));
    }, 5000, 'step 3 reset');
    const info = await stateSnapshot();
    assert.equal(info.editable, true);
    await page.click('#test-btn');
    await page.waitForFunction(() => document.querySelector('#test-result-badge')?.textContent?.trim() === 'FAIL', null, { timeout: 10000 });
  });

  await test('已重锁步骤编辑区只读并提示中文原因', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    await page.click('#revert-btn');
    await confirmDialog();
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['02-first-program'] !== true;
    }, 5000, 'step 2 reset');
    await clickDot(3);
    await waitStep(3, 6);
    const info = await stateSnapshot();
    assert.equal(info.editable, true);
    const editorState = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return {
        readOnly: state.editor.getOption(monaco.editor.EditorOption.readOnly),
        message: state.editor.getOption(monaco.editor.EditorOption.readOnlyMessage)?.value || '',
        terminalLocked: Boolean(state.term?.options?.disableStdin),
      };
    });
    assert.equal(editorState.readOnly, true);
    assert.equal(editorState.message, '前面的步骤还没检查通过，暂不可编辑');
    assert.equal(editorState.terminalLocked, true);
  });

  await test('双击运行只发送一条交互命令并保持忙碌状态', async () => {
    await completeTutorial('c-debug-lab');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '6 / 6', null, { timeout: 15000 });
    await clickDot(5);
    await waitStep(5, 6);
    const originalSource = await editorGetValue();
    await editorSetValue([
      '#include <stdio.h>',
      '#include <unistd.h>',
      'int main(int argc, char **argv) {',
      '    printf("sleep-start\\n");',
      '    fflush(stdout);',
      '    usleep(1800000);',
      '    printf("sleep-done\\n");',
      '    return 0;',
      '}',
      '',
    ].join('\n'));
    await resetWsSent();
    await page.evaluate(() => {
      const b = document.getElementById('run-btn');
      b.click();
      b.click();
    });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === true;
    }, 5000, 'run busy');
    await page.waitForTimeout(400);
    const sentCommands = await wsFramesOfType('command');
    assert.equal(sentCommands.length, 1, `expected 1 WS command, got ${sentCommands.length}`);
    assert.equal(await page.locator('#interrupt-btn').isVisible(), true);
    assert.equal((await page.locator('#toast.show.error').count()) > 0 ? await page.locator('#toast.show.error').innerText() : '', '');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, 8000, 'run idle');
    const terminalText = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const buf = state.term.buffer.active;
      let text = '';
      for (let i = 0; i < buf.length; i += 1) text += (buf.getLine(i)?.translateToString(true) || '') + '\n';
      return text;
    });
    assert.equal((terminalText.match(/sleep-start/g) || []).length, 1);
    assert.equal((terminalText.match(/sleep-done/g) || []).length, 1);
    await editorSetValue(originalSource);
    await page.keyboard.press('Control+s');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.currentFiles.some(f => f.content !== f.originalContent)
        && state.currentFiles.some(f => f.content.includes('sum += i;'));
    }, 5000, 'step 5 source restored');
  });

  await test('双击检查不会并发发出重复请求或错误提示', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const b = document.getElementById('test-btn');
      b.click();
      b.click();
    });
    await page.waitForSelector('#pane-test-results.visible', { timeout: 10000 });
    await page.waitForFunction(() => {
      const el = document.getElementById('toast');
      return el?.classList.contains('show')
        && el.classList.contains('success')
        && (el.textContent || '').includes('检查通过');
    }, null, { timeout: 5000 });
    await page.waitForTimeout(400);
    const toast = await page.locator('#toast.show.error').count() ? await page.locator('#toast.show.error').innerText() : '';
    assert.equal(toast, '', `unexpected error toast after double test: ${toast}`);
  });

  await test('终端命令修改工作区后进度立即变为正在做并重锁后续步骤', async () => {
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentStep === 1
        && state.currentProgress.completed?.['02-first-program'] === true
        && state.currentProgress.completed?.['03-refactor'] === true;
    }, 5000, 'step 2 and 3 complete');
    await page.waitForFunction(() => {
      const dot = document.querySelector('#step-dots .step-dot[data-step-index="1"]');
      return dot?.dataset.status === 'done';
    }, null, { timeout: 5000 });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.ws?.readyState === WebSocket.OPEN && Boolean(state.term);
    }, 5000, 'terminal ready');
    const sendTerminalInput = (data) => page.evaluate(async (text) => {
      const { state } = await import('/js/state.js');
      const step = state.currentTutorial.steps[state.currentStep];
      const tutorial = state.currentTutorial.source_key || state.currentTutorial.id;
      state.ws.send(JSON.stringify({
        type: 'input',
        data: text,
        tutorial,
        step: step.id,
        generation: state.currentStepAccess.generation,
      }));
    }, data);

    await sendTerminalInput('touch a\r');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['02-first-program'] !== true;
    }, 5000, 'step 2 completed invalidated after touch');
    await page.waitForFunction(() => {
      const current = document.querySelector('#step-dots .step-dot[data-step-index="1"]');
      const next = document.querySelector('#step-dots .step-dot[data-step-index="2"]');
      return current?.dataset.status === 'doing' && next?.dataset.status === 'blocked';
    }, null, { timeout: 5000 });

    await sendTerminalInput('rm a\r');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentProgress.completed?.['02-first-program'] === true;
    }, 5000, 'step 2 restored after removing a');
    await page.waitForFunction(() => {
      const current = document.querySelector('#step-dots .step-dot[data-step-index="1"]');
      const next = document.querySelector('#step-dots .step-dot[data-step-index="2"]');
      return current?.dataset.status === 'done' && next?.dataset.status === 'done';
    }, null, { timeout: 5000 });
  });

  await test('极速乱切步骤最终停在最后一步且面板、文件、预览一致', async () => {
    const sequence = [6, 1, 4, 2, 5, 3, 4];
    await page.evaluate((seq) => {
      for (const n of seq) {
        const dot = document.querySelector(`#step-dots .step-dot[data-step-index="${n - 1}"]`);
        if (dot) dot.click();
      }
    }, sequence);
    await waitStep(4, 6);
    await page.click('#preview-btn');
    await page.waitForSelector('#pane-web-preview .preview-output', { timeout: 10000 });
    const info = await stateSnapshot();
    assert.equal(info.stepId, '04-multi-file');
    assert.equal(info.files.includes('include/greet.h'), true, `step 4 files: ${JSON.stringify(info.files)} active=${info.active}`);
    assert.equal(info.active, 'include/greet.h');
    assert.equal(await page.locator('#editor-column').isVisible(), true);
    assert.equal(await page.locator('#terminal-wrap').isVisible(), true);
    const previewText = await page.locator('#pane-web-preview').innerText();
    assert.ok(previewText.includes('MultiLab C 多文件构建摘要') && previewText.includes('Hello, C Lab!'), `unexpected preview text: ${previewText.slice(0, 160)}`);
    assert.ok(!previewText.includes('C 编译管线'));

    await page.evaluate(() => {
      for (const n of [1, 4, 6, 3, 2]) {
        document.querySelector(`#step-dots .step-dot[data-step-index="${n - 1}"]`)?.click();
      }
    });
    await waitStep(2, 6);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    const info2 = await stateSnapshot();
    assert.equal(info2.stepId, '02-first-program');
    assert.equal(info2.active, 'hello.c');
    assert.equal(await page.locator('#run-btn').isVisible(), true);
  });

  await test('切步时自动保存未保存编辑并在返回后保留', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    const marker = `// chaos-marker-${Date.now()}`;
    const current = await editorGetValue();
    await editorSetValue(`${current}\n${marker}\n`);
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'dirty flag');
    await clickDot(4);
    await waitStep(4, 6);
    await clickDot(2);
    await waitStep(2, 6);
    const returned = await editorGetValue();
    assert.ok(returned.includes(marker), 'unsaved edit should survive step switch');
    await editorSetValue(current);
    await page.keyboard.press('Control+s');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'step 2 source restored');
  });

  await test('切步时迟到的保存响应不会清掉新步骤的未保存标记', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    let held = null;
    let release;
    let first = true;
    const releasePromise = new Promise(resolve => { release = resolve; });
    const heldPromise = new Promise(resolve => { held = resolve; });
    await page.route('**/api/steps/save', async route => {
      if (!first) return route.continue();
      first = false;
      const response = await route.fetch();
      held(response);
      await releasePromise;
      await route.fulfill({ response });
    });
    await page.keyboard.press('Control+s');
    await heldPromise;
    await clickDot(3);
    await waitStep(3, 6);
    await editorSetValue('// new-step-dirty\n');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'new step dirty');
    release();
    await page.waitForTimeout(250);
    const info = await stateSnapshot();
    assert.equal(info.stepId, '03-refactor');
    assert.equal(info.modified.some(Boolean), true, 'stale save response must not clear dirty flag on the new step');
    assert.equal(await page.locator('#file-tabs .tab-modified').count() > 0, true);
    await page.unroute('**/api/steps/save');
    await editorSetValue(await editorGetValue());
  });

  await test('重置响应迟到时不会把旧步骤文件塞进新步骤', async () => {
    await clickDot(2);
    await waitStep(2, 6);
    let held;
    let release;
    let first = true;
    const releasePromise = new Promise(resolve => { release = resolve; });
    const heldPromise = new Promise(resolve => { held = resolve; });
    await page.route('**/api/steps/reset', async route => {
      if (!first) return route.continue();
      first = false;
      const response = await route.fetch();
      held(response);
      await releasePromise;
      await route.fulfill({ response });
    });
    await page.click('#revert-btn');
    await confirmDialog();
    await heldPromise;
    await clickDot(3);
    await waitStep(3, 6);
    const before = await stateSnapshot();
    release();
    await page.waitForTimeout(250);
    const after = await stateSnapshot();
    assert.equal(after.stepId, '03-refactor');
    assert.deepEqual(after.files, before.files);
    assert.equal(after.content, before.content);
    assert.equal(after.generation, before.generation);
    await page.unroute('**/api/steps/reset');
    await completeTutorial('c-debug-lab');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /^\d+ \/ \d+$/.test(document.querySelector('#step-now b')?.textContent?.trim() || ''), null, { timeout: 15000 });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.stepLoading === false && state.currentStepAccess?.generation != null;
    }, 15000, 'c-debug-lab reload after restore');
  });

  await test('使用答案响应迟到时不会覆盖新步骤', async () => {
    await openTutorialFromPicker('Python 数据分析', 3);
    await clickDot(1);
    await waitStep(1, 3);
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    await clickDot(2);
    await waitStep(2, 3);
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentStepAccess.editable === true;
    }, 5000, 'python step 2 editable');
    let held;
    let release;
    let first = true;
    const releasePromise = new Promise(resolve => { release = resolve; });
    const heldPromise = new Promise(resolve => { held = resolve; });
    await page.route('**/api/steps/solution', async route => {
      if (!first) return route.continue();
      first = false;
      const response = await route.fetch();
      held(response);
      await releasePromise;
      await route.fulfill({ response });
    });
    await page.click('#solution-btn');
    await confirmDialog();
    await heldPromise;
    await clickDot(3);
    await waitStep(3, 3);
    const before = await stateSnapshot();
    release();
    await page.waitForTimeout(250);
    const after = await stateSnapshot();
    assert.equal(after.stepId, '03-report-preview');
    assert.deepEqual(after.files, before.files);
    assert.equal(after.content, before.content);
    assert.equal(after.generation, before.generation);
    await page.unroute('**/api/steps/solution');
  });

  await test('交互预览运行中切步骤被拒绝且中断可用', async () => {
    await completeTutorial('web-preview-lab');
    await openTutorialFromPicker('Web 预览实验', 4);
    await clickDot(3);
    await waitStep(3, 4);
    const source = await editorGetValue();
    await editorSetValue('console.log("interactive-start");\nsetInterval(() => {}, 1000);\n');
    await resetWsSent();
    await page.click('#preview-btn');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === true;
    }, 5000, 'preview busy');
    let terminalText = '';
    for (let i = 0; i < 100; i += 1) {
      terminalText = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const buf = state.term.buffer.active;
        let out = '';
        for (let line = 0; line < buf.length; line += 1) out += (buf.getLine(line)?.translateToString(true) || '') + '\n';
        return out;
      });
      if (terminalText.includes('interactive-start')) break;
      await delay(40);
    }
    assert.ok(terminalText.includes('interactive-start'));
    assert.ok((await page.locator('#pane-web-preview').innerText()).includes('终端'));
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker.open');
    await page.locator('.tutorial-picker-item', { hasText: 'C 语言实验' }).click();
    await waitFor(async () => {
      const el = document.getElementById('toast');
      return el?.classList.contains('show') && el.textContent.trim().length > 0;
    }, 5000, 'tutorial switch blocked toast');
    const stillWeb = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return {
        id: state.currentTutorial?.id,
        label: document.getElementById('tutorial-picker-label')?.textContent || '',
        content: document.getElementById('tutorial-content')?.textContent || '',
      };
    });
    assert.equal(stillWeb.id, 'web-preview-lab');
    assert.ok(stillWeb.label.includes('Web'));
    assert.ok(!stillWeb.content.includes('加载失败') && stillWeb.content.length > 20);
    await clickDot(2);
    await waitFor(async () => {
      const el = document.getElementById('toast');
      return el?.classList.contains('show') && el.textContent.trim().length > 0;
    }, 3000, 'step switch blocked toast');
    await page.waitForTimeout(150);
    assert.equal((await stateSnapshot()).stepId, '03-live-server');
    const toast = await page.locator('#toast.show').count() ? await page.locator('#toast.show').innerText() : '';
    assert.notEqual(toast, '');
    assert.equal(await page.locator('#interrupt-btn').isVisible(), true);
    await page.click('#interrupt-btn');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, 8000, 'preview idle');
    await editorSetValue(source);
    await page.keyboard.press('Control+s');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'step 3 source restored');
    await clickDot(2);
    await waitStep(2, 4);
  });

  await test('交互预览识别 MULTILAB_PREVIEW_URL 并在中断后清理实时预览', async () => {
    await clickDot(3);
    await waitStep(3, 4);
    const source = await editorGetValue();
    assert.ok(source.includes('MULTILAB_PREVIEW_URL'), 'step 3 should hold the live server solution');
    await resetWsSent();
    await page.click('#preview-btn');
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#pane-web-preview iframe');
      return Boolean(iframe && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(iframe.getAttribute('src') || ''));
    }, null, { timeout: 15000 });
    const src = await page.locator('#pane-web-preview iframe').getAttribute('src');
    const headUrl = await page.locator('#preview-head-url').evaluate(el => ({
      hidden: el.hidden,
      text: el.textContent || '',
      href: el.getAttribute('href') || '',
      title: el.getAttribute('title') || '',
    }));
    assert.equal(headUrl.hidden, false);
    assert.equal(headUrl.text, src);
    assert.equal(headUrl.href, src);
    assert.equal(headUrl.title, src);
    assert.equal(await page.locator('#pane-web-preview a.preview-output').count(), 0);
    const frame = page.frames().find(item => item !== page.mainFrame() && item.url() === src)
      || page.frames().find(item => item !== page.mainFrame());
    assert.ok(frame, 'live preview iframe');
    await frame.waitForSelector('#live-status', { timeout: 10000 });
    await frame.waitForFunction(
      () => document.getElementById('live-status')?.textContent === '运行中',
      null,
      { timeout: 8000 }
    );
    assert.equal(await frame.locator('#live-status').innerText(), '运行中');
    assert.ok(
      (await page.locator('#pane-web-preview iframe').getAttribute('sandbox') || '').includes('allow-same-origin'),
      'cross-origin live preview needs allow-same-origin for its own fetch()'
    );
    assert.equal(
      await page.locator('#pane-web-preview iframe').getAttribute('data-preview-theme'),
      'true'
    );
    const beforeTheme = await page.locator('html').getAttribute('data-theme');
    const beforeBg = await frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.click('#theme-btn');
    const afterTheme = await page.locator('html').getAttribute('data-theme');
    assert.notEqual(afterTheme, beforeTheme);
    await frame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      afterTheme
    );
    const afterBg = await frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(afterBg, beforeBg);
    await page.click('#theme-btn');
    await frame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      beforeTheme
    );
    const paneText = await page.locator('#pane-web-preview').innerText();
    assert.ok(!paneText.includes('本机临时端口'), 'local preview should not show forwarding note');
    await page.click('#interrupt-btn');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, 8000, 'live preview idle');
    await page.waitForFunction(() => {
      const pane = document.getElementById('pane-web-preview');
      return Boolean(pane && !pane.querySelector('iframe') && pane.innerText.includes('MULTILAB_PREVIEW_URL'));
    }, null, { timeout: 5000 });
    const headAfterStop = await page.locator('#preview-head-url').evaluate(el => ({
      hidden: el.hidden,
      text: el.textContent || '',
    }));
    assert.equal(headAfterStop.hidden, true);
    assert.equal(headAfterStop.text, '');
  });

  await test('服务端重复 WS 命令不会清除运行中命令句柄', async () => {
    const WS = require('ws').WebSocket;
    const load = await apiJson('/api/steps/load', { tutorial: 'web-preview-lab', step: '03-live-server' });
    const generation = load.body.generation;
    const versionOf = name => load.body.files.find(file => file.name === name)?.version ?? null;
    const saved = await apiJson('/api/steps/save', {
      tutorial: 'web-preview-lab',
      step: '03-live-server',
      generation,
      files: [
        { name: 'package.json', type: 'file', content: '{"type":"module"}\n', baseVersion: versionOf('package.json') },
        {
          name: 'server.js',
          type: 'file',
          content: 'console.log("ws-start");\nsetTimeout(() => { console.log("ws-done"); }, 5000);\n',
          baseVersion: versionOf('server.js'),
        },
      ],
    });
    assert.ok(saved.ok);
    const outcome = await new Promise((resolve, reject) => {
      const ws = new WS(`${baseUrl.replace(/^http/, 'ws')}/ws`);
      const events = [];
      const finish = (err, value) => {
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error(`timeout events=${JSON.stringify(events.slice(-6))}`)), 8000);
      let sent = false;
      let duplicateSent = false;
      let interrupted = false;
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        if (msg.type === 'ready' && !sent) {
          sent = true;
          ws.send(JSON.stringify({
            type: 'command', tutorial: 'web-preview-lab', step: '03-live-server', command: 'preview', generation,
          }));
        } else if (msg.type === 'status' && msg.status === 'running_command' && !duplicateSent) {
          duplicateSent = true;
          ws.send(JSON.stringify({
            type: 'command', tutorial: 'web-preview-lab', step: '03-live-server', command: 'preview', generation,
          }));
        } else if (msg.type === 'error' && msg.code === 'command_busy' && !interrupted) {
          interrupted = true;
          ws.send(JSON.stringify({ type: 'interrupt' }));
        } else if (
          msg.type === TUTORIAL_EVENT_MESSAGE_TYPE
          && msg.event?.type === TUTORIAL_EVENT.COMMAND_FINISHED
          && msg.event?.data?.terminal === 'interactive'
        ) {
          finish(null, events);
        }
      });
      ws.on('error', err => finish(err));
    });
    const doneAt = outcome.findIndex(m => m.type === TUTORIAL_EVENT_MESSAGE_TYPE
      && m.event?.type === TUTORIAL_EVENT.COMMAND_FINISHED
      && m.event?.data?.terminal === 'interactive');
    assert.ok(doneAt >= 0);
    assert.ok(outcome.some(m => m.type === 'error' && m.code === 'command_busy'));
    assert.ok(!outcome.some(m => m.type === 'output' && String(m.data).includes('ws-done')), 'interrupt should stop command before sleep finishes');
    const restoreLoad = await apiJson('/api/steps/load', { tutorial: 'web-preview-lab', step: '03-live-server' });
    const restored = await apiJson('/api/steps/solution', {
      tutorial: 'web-preview-lab', step: '03-live-server', generation: restoreLoad.body.generation,
    });
    assert.ok(restored.ok, `restore live server solution: ${JSON.stringify(restored.body)}`);
    const recheckLoad = await apiJson('/api/steps/load', { tutorial: 'web-preview-lab', step: '03-live-server' });
    const rechecked = await apiJson('/api/commands/run', {
      tutorial: 'web-preview-lab', step: '03-live-server', command: 'test',
      generation: recheckLoad.body.generation,
    });
    assert.equal(rechecked.body.passed, true, `recheck live server step: ${JSON.stringify(rechecked.body)}`);
  });

  await test('原始 HTML 预览、切换步骤后的主题和脚本都正常', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /^\d+ \/ \d+$/.test(document.querySelector('#step-now b')?.textContent?.trim() || ''), null, { timeout: 15000 });
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.stepLoading === false && state.currentStepAccess?.generation != null;
    }, 15000, 'reload before preview test');
    await openTutorialFromPicker('Web 预览实验', 4);
    await clickDot(4);
    await waitStep(4, 4);
    await page.click('#preview-btn');
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#pane-web-preview iframe');
      return Boolean(iframe && (iframe.srcdoc || '').includes('预览访问事件报告'));
    }, null, { timeout: 15000 });
    const frame = await previewFrame();
    await frame.waitForFunction(() => document.getElementById('report-title')?.textContent === '预览访问事件报告', null, { timeout: 10000 });
    assert.equal(await frame.locator('#event-count').innerText(), '4');
    await frame.waitForFunction(() => document.getElementById('theme-demo')?.textContent === 'theme-demo-ready', null, { timeout: 5000 });
    assert.ok((await frame.locator('table').innerText()).includes('捕获报告'));
    const beforeTheme = await page.locator('html').getAttribute('data-theme');
    await page.click('#theme-btn');
    const afterTheme = await page.locator('html').getAttribute('data-theme');
    assert.notEqual(afterTheme, beforeTheme);
    await frame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      afterTheme
    );
    await page.click('#theme-btn');
    await frame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      beforeTheme
    );

    await clickDot(3);
    await waitStep(3, 4);
    assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);
    await resetWsSent();
    await page.click('#preview-btn');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const liveFrame = await previewFrame();
    await liveFrame.waitForSelector('#live-status', { timeout: 10000 });
    const waitTerm = async (needle, timeout = 8000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const text = await page.evaluate(async () => {
          const { state } = await import('/js/state.js');
          const buf = state.term.buffer.active;
          let out = '';
          for (let i = 0; i < buf.length; i += 1) out += (buf.getLine(i)?.translateToString(true) || '') + '\n';
          return out;
        });
        if (needle.test(text)) return text;
        await delay(60);
      }
      throw new Error(`terminal missing ${needle}`);
    };
    const terminalText = await waitTerm(/MULTILAB_PREVIEW_URL/);
    assert.ok(terminalText.includes('MULTILAB_PREVIEW_URL'));
    await liveFrame.waitForFunction(
      () => document.getElementById('live-status')?.textContent === '运行中',
      null,
      { timeout: 8000 }
    );
    await page.click('#interrupt-btn');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, 8000, 'interactive preview idle');
    await page.waitForFunction(() => {
      const pane = document.getElementById('pane-web-preview');
      return Boolean(pane && !pane.querySelector('iframe'));
    }, null, { timeout: 5000 });
  });

  await test('python-data-lab 步骤面板、文件树与运行命令以及仅检查步骤', async () => {
    await openTutorialFromPicker('Python 数据分析', 3);
    await clickDot(2);
    await waitStep(2, 3);
    assert.equal(await page.locator('#run-btn').isVisible(), true);
    assert.equal(await page.locator('#test-btn').isVisible(), true);
    assert.equal(await page.locator('#preview-btn').isVisible(), false);
    assert.equal(await page.locator('#solution-btn').isVisible(), true);
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    await page.click('#tab-show-tree-btn');
    await page.waitForSelector('#file-tree-panel .file-tree-item.file', { timeout: 5000 });
    const treeItems = await page.locator('#file-tree-panel .file-tree-item').allInnerTexts();
    assert.ok(treeItems.some(t => t.includes('scores.py')));
    assert.ok(treeItems.some(t => t.includes('scores.csv')));

    const source = await editorGetValue();
    await editorSetValue('for item in ["alpha", "beta"]:\n    print(item)\n');
    await page.click('#run-btn');
    const start = Date.now();
    let terminalText = '';
    while (Date.now() - start < 8000) {
      terminalText = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const buf = state.term.buffer.active;
        let out = '';
        for (let i = 0; i < buf.length; i += 1) out += (buf.getLine(i)?.translateToString(true) || '') + '\n';
        return out;
      });
      if (terminalText.includes('alpha') && terminalText.includes('beta')) break;
      await delay(60);
    }
    assert.ok(terminalText.includes('alpha') && terminalText.includes('beta'));
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.commandBusy === false;
    }, 8000, 'python run idle');
    await page.waitForTimeout(200);
    await editorSetValue(source);
    await page.keyboard.press('Control+s');
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return !state.currentFiles.some(f => f.content !== f.originalContent);
    }, 5000, 'step 2 source restored');

    await openTutorialFromPicker('C 语言实验', 6);
    await clickDot(6);
    await waitStep(6, 6);
    assert.equal(await page.locator('#run-btn').isVisible(), false);
    assert.equal(await page.locator('#preview-btn').isVisible(), false);
    assert.equal(await page.locator('#test-btn').isVisible(), true);
    assert.equal(await page.locator('#solution-btn').isVisible(), true);
    if (await page.locator('#file-tree-panel').isVisible()) {
      await page.click('#tab-show-tree-btn');
    }
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    await page.click('#tab-show-tree-btn');
    await page.waitForSelector('#file-tree-panel .file-tree-item.file', { timeout: 5000 });
    const onlyTestTree = await page.locator('#file-tree-panel .file-tree-item').allInnerTexts();
    assert.ok(onlyTestTree.some(t => t.includes('validate.c')));
  });

  await test('关闭所有文件标签后切步有兜底且重置可恢复', async () => {
    await openTutorialFromPicker('C 语言实验', 6);
    await clickDot(4);
    await waitStep(4, 6);
    const tabs = page.locator('#file-tabs .tab-close');
    while (await tabs.count() > 0) {
      await tabs.first().click();
    }
    assert.equal((await stateSnapshot()).files.length, 0);
    await clickDot(5);
    await waitStep(5, 6);
    await clickDot(4);
    await waitStep(4, 6);
    const info = await stateSnapshot();
    assert.equal(info.editable, true);
    assert.equal(info.files.length >= 0, true);
    await page.click('#revert-btn');
    await confirmDialog();
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.currentFiles.length > 0 && !state.stepLoading;
    }, 5000, 'reset restores default open files');
    const afterReset = await stateSnapshot();
    assert.ok(afterReset.files.length > 0, 'reset should restore default open files');
  });

  await test('进度弹窗清除当前教程进度并重新回到第一步', async () => {
    await completeTutorial('c-debug-lab');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitStep(6, 6);
    const saveRoot = path.join(tmpState, 'saves', 'c-debug-lab', 'dev');
    const step2Dir = path.join(saveRoot, 'steps', '02-first-program');
    await fs.access(path.join(step2Dir, 'files', 'hello.c'));
    const detailBefore = (await api('/api/tutorials/c-debug-lab')).body;
    assert.equal(detailBefore.progress.completed['02-first-program'], true);

    await page.click('#save-menu-trigger');
    await page.waitForSelector('#save-menu.open');
    const menuText = await page.locator('#save-popover').innerText();
    assert.ok(menuText.includes('重置进度'));
    assert.ok(menuText.includes('清除当前教程进度'));
    assert.equal(await page.locator('#clear-progress-btn').isEnabled(), true);
    await page.click('#clear-progress-btn');
    await page.waitForSelector('.app-dialog', { timeout: 5000 });
    assert.ok((await page.locator('.app-dialog h3').innerText()).includes('确认清除教程进度'));
    await page.click('.app-dialog .dialog-actions button:first-child');
    await page.waitForSelector('.app-dialog', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('#step-now b').innerText(), '6 / 6');
    await fs.access(path.join(step2Dir, 'files', 'hello.c'));
    const afterCancel = (await api('/api/tutorials/c-debug-lab')).body;
    assert.equal(afterCancel.progress.completed['02-first-program'], true);

    await page.click('#save-menu-trigger');
    await page.waitForSelector('#save-menu.open');
    await page.click('#clear-progress-btn');
    await page.waitForSelector('.app-dialog', { timeout: 5000 });
    await page.click('.app-dialog .dialog-actions button.danger');
    await page.waitForSelector('.app-dialog', { state: 'detached', timeout: 5000 });
    await waitStep(1, 6);
    await waitFor(async () => {
      const { state } = await import('/js/state.js');
      return state.progressClearing === false
        && state.stepLoading === false
        && state.currentStep === 0
        && state.currentTutorial?.id === 'c-debug-lab'
        && state.currentProgress?.current_step === '01-pipeline'
        && state.currentProgress?.completed?.['02-first-program'] !== true
        && !state.currentProgress?.visited?.includes('02-first-program');
    }, 15000, 'cleared tutorial reloaded at step 1');
    assert.equal(await page.locator('#tutorial-picker-label').innerText(), 'C 语言实验：编译、调试与检查');
    assert.equal(await page.locator('#step-dots .step-dot').count(), 6);
    await assert.rejects(() => fs.access(step2Dir), error => error.code === 'ENOENT');
    const detailAfter = (await api('/api/tutorials/c-debug-lab')).body;
    assert.equal(detailAfter.progress.current_step, '01-pipeline');
    assert.equal(detailAfter.progress.completed['02-first-program'], undefined);
    assert.deepEqual(detailAfter.progress.visited, ['01-pipeline']);
    const summary = await page.evaluate(async () => (await import('/js/state.js')).state.currentProgress);
    assert.deepEqual(Object.keys(summary.completed).filter(id => id !== '01-pipeline'), []);
  });

  await test('终端 WS 启动竞态、重复命令、输入错误和 shell 退出后都能恢复', async () => {
    const WS = require('ws').WebSocket;
    let fakeEventBus = null;
    const startFake = async ({ attachTerminal, runInteractiveCommand }) => {
      const writes = [];
      const listeners = new Set();
      let seq = 0;
      const eventBus = {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        publish(event) {
          seq += 1;
          const envelope = {
            seq,
            tutorialId: null,
            stepId: null,
            generation: null,
            sessionEpoch: 1,
            at: Date.now(),
            data: null,
            ...event,
          };
          for (const listener of [...listeners]) listener(envelope);
          return envelope;
        },
      };
      fakeEventBus = eventBus;
      const runtimeSession = {
        prepareSession: async () => {},
        prepareWorkspaceDir: async () => {},
        attachTerminal,
        resize: async () => {},
        interrupt: async () => {},
      };
      const saveService = {
        finishCalls: [],
        failNextInput: false,
        assertShellInput() {
          if (saveService.failNextInput) {
            saveService.failNextInput = false;
            throw new Error('input rejected');
          }
        },
        activateActiveStepWorkspace: async () => {},
        needsWorkspaceActivation: () => true,
        markLabDirty() {},
        beginShellCommand() {},
        finishShellCommand() {},
        async completeCommand({ commandToken = null, shellToken = null, work = null } = {}) {
          try {
            return { ok: true, error: null, value: typeof work === 'function' ? await work() : undefined };
          } finally {
            if (commandToken) saveService.finishCommand(commandToken);
            if (shellToken) saveService.finishShellCommand(shellToken);
          }
        },
        finishCommand(token) {
          saveService.finishCalls.push(token);
        },
      };
      const commandService = { runInteractiveCommand };
      const httpServer = http.createServer((req, res) => {
        res.statusCode = 404;
        res.end();
      });
      const wss = attachSocketServer(httpServer, {
        runtimeManager: { hasSession: () => true },
        getRuntimeSession: () => runtimeSession,
        commandService,
        saveService,
        eventBus,
      });
      await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
      const url = `ws://127.0.0.1:${httpServer.address().port}/ws`;
      return {
        saveService,
        writes,
        connect: () => new Promise((resolve, reject) => {
          const ws = new WS(url);
          const events = [];
          ws.on('message', raw => events.push(JSON.parse(raw.toString())));
          ws.on('open', () => resolve({ ws, events }));
          ws.on('error', reject);
        }),
        close: async () => {
          for (const client of wss.clients) {
            try { client.terminate(); } catch { /* ignore */ }
          }
          await new Promise(resolve => wss.close(resolve));
          await new Promise(resolve => httpServer.close(resolve));
        },
      };
    };
    const waitEvent = async (events, predicate, label, from = 0) => {
      const start = Date.now();
      while (Date.now() - start < 3000) {
        const found = events.slice(from).find(predicate);
        if (found) return found;
        await delay(20);
      }
      throw new Error(`timeout waiting for ${label}: ${JSON.stringify(events.slice(-5))}`);
    };

    const lateHandlesClosed = [];
    const commandCalls = [];
    const terminals = [];
    const handles = [];
    let deferred = null;
    const fake = await startFake({
      attachTerminal: async (callbacks) => {
        terminals.push(callbacks);
        const handle = {
          write(data) { fake.writes.push({ terminal: terminals.length, data }); },
          interrupt() {},
          async resize() {},
          close() {},
        };
        handles.push(handle);
        return handle;
      },
      runInteractiveCommand: async ({ tutorial, step, generation, command, completionToken, hooks }) => {
        commandCalls.push({ command, completionToken });
        const complete = (exitCode) => {
          fakeEventBus.publish({
            type: TUTORIAL_EVENT.COMMAND_FINISHED,
            tutorialId: tutorial,
            stepId: step,
            generation,
            data: {
              command,
              commandType: 'run',
              terminal: 'interactive',
              startedAt: Date.now(),
              finishedAt: Date.now(),
              exitCode,
              passed: exitCode === 0,
              outcome: 'completed',
            },
          });
          hooks.onDone?.(exitCode);
        };
        if (command === 'instant') {
          complete(0);
          return {
            command,
            handle: {
              write() {},
              interrupt() {},
              async resize() {},
              close() { lateHandlesClosed.push(command); },
            },
          };
        }
        if (command === 'deferred') {
          deferred = { hooks, complete, resolve: null };
          const promise = new Promise(resolve => { deferred.resolve = resolve; });
          await promise;
          return {
            command,
            handle: {
              write() {},
              interrupt() {},
              async resize() {},
              close() {},
            },
          };
        }
        return {
          command,
          handle: {
            write() {},
            interrupt() {},
            async resize() {},
            close() {},
          },
        };
      },
    });
    try {
      const { ws, events } = await fake.connect();
      await waitEvent(events, m => m.type === 'ready', 'fake ready');

      const isCommandFinished = m => m.type === TUTORIAL_EVENT_MESSAGE_TYPE
        && m.event?.type === TUTORIAL_EVENT.COMMAND_FINISHED
        && m.event?.data?.terminal === 'interactive';

      ws.send(JSON.stringify({ type: 'command', tutorial: 't', step: 's', command: 'instant', generation: 1 }));
      await waitEvent(events, isCommandFinished, 'instant command done');
      await delay(60);
      assert.deepEqual(lateHandlesClosed, ['instant']);
      assert.equal(events.some(m => m.type === 'error'), false);

      ws.send(JSON.stringify({ type: 'input', data: 'echo ok\r', tutorial: 't', step: 's', generation: 1 }));
      await delay(80);
      assert.ok(fake.writes.some(w => w.data === 'echo ok\r'), 'input should reach terminal after late command handle cleanup');

      ws.send(JSON.stringify({ type: 'command', tutorial: 't', step: 's', command: 'deferred', generation: 1 }));
      while (!deferred) await delay(10);
      const beforeDuplicate = events.length;
      ws.send(JSON.stringify({ type: 'command', tutorial: 't', step: 's', command: 'deferred', generation: 1 }));
      await waitEvent(events, m => m.type === 'error' && m.code === 'command_busy', 'duplicate busy', beforeDuplicate);
      const deferredToken = commandCalls.find(c => c.command === 'deferred')?.completionToken;
      assert.ok(deferredToken);
      deferred.resolve();
      await waitEvent(events, m => m.type === 'status' && m.status === 'running_command', 'deferred running');
      const doneMark = events.length;
      deferred.complete(0);
      await waitEvent(events, isCommandFinished, 'deferred done', doneMark);

      fake.saveService.failNextInput = true;
      ws.send(JSON.stringify({ type: 'input', data: 'bad\r', tutorial: 't', step: 's', generation: 1 }));
      await waitEvent(events, m => m.type === 'error' && m.message === 'input rejected', 'input error');
      ws.send(JSON.stringify({ type: 'input', data: 'after-bad\r', tutorial: 't', step: 's', generation: 1 }));
      await delay(80);
      assert.ok(fake.writes.some(w => w.data === 'after-bad\r'), 'input should continue after an earlier input error');

      terminals[0].onExit?.();
      await waitEvent(events, m => m.type === 'status' && m.status === 'shell_exited', 'shell exited');
      ws.send(JSON.stringify({ type: 'input', data: 'after-exit\r', tutorial: 't', step: 's', generation: 1 }));
      await delay(120);
      assert.equal(terminals.length, 2);
      assert.ok(fake.writes.some(w => w.terminal === 2 && w.data === 'after-exit\r'), 'input should reattach a new shell after exit');

      let pendingResolve = null;
      let pendingToken = null;
      const serverForClose = await startFake({
        attachTerminal: async () => ({
          write() {},
          interrupt() {},
          async resize() {},
          close() {},
        }),
        runInteractiveCommand: async ({ completionToken }) => {
          pendingToken = completionToken;
          await new Promise(resolve => { pendingResolve = resolve; });
          return {
            command: 'slow-start',
            handle: {
              write() {},
              interrupt() {},
              async resize() {},
              close() { lateHandlesClosed.push('slow-start'); },
            },
          };
        },
      });
      try {
        const second = await serverForClose.connect();
        await waitEvent(second.events, m => m.type === 'ready', 'second ready');
        second.ws.send(JSON.stringify({ type: 'command', tutorial: 't', step: 's', command: 'slow-start', generation: 1 }));
        while (!pendingResolve) await delay(10);
        second.ws.close();
        await delay(60);
        assert.ok(serverForClose.saveService.finishCalls.includes(pendingToken));
        pendingResolve();
        await delay(80);
        assert.ok(lateHandlesClosed.includes('slow-start'));
      } finally {
        await serverForClose.close();
      }
    } finally {
      await fake.close();
    }
  });

  await test('步骤加载中切换环境不会卡在加载态', async () => {
    await openTutorialFromPicker('C 语言实验', 6);
    await waitStep(1, 6);
    let releaseLoad = null;
    let markHeld = null;
    const held = new Promise(resolve => { markHeld = resolve; });
    const blocker = new Promise(resolve => { releaseLoad = resolve; });
    let first = true;
    await page.route('**/api/steps/load', async route => {
      if (!first) return route.continue();
      first = false;
      markHeld();
      await blocker;
      await route.continue();
    });
    try {
      await clickDot(2);
      await held;
      await waitFor(async () => {
        const { state } = await import('/js/state.js');
        return state.stepLoading === true;
      }, 3000, 'step load in flight');
      await page.evaluate(async () => {
        const lab = await import('/js/lab-controller.js');
        await lab.createLocal();
      });
      const loading = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          loading: state.stepLoading,
          currentStep: state.currentStep,
          total: state.currentTutorial?.steps?.length || 0,
          prevDisabled: document.getElementById('prev-step')?.disabled === true,
          nextDisabled: document.getElementById('next-step')?.disabled === true,
        };
      });
      assert.equal(loading.loading, false, 'environment switch clears the superseded step loading state');
      assert.equal(
        loading.prevDisabled,
        loading.currentStep <= 0,
        'environment switch restores previous-step navigation'
      );
      assert.equal(
        loading.nextDisabled,
        loading.currentStep >= loading.total - 1,
        'environment switch restores next-step navigation'
      );
      releaseLoad();
      await page.waitForTimeout(200);
      const after = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          loading: state.stepLoading,
          currentStep: state.currentStep,
          total: state.currentTutorial?.steps?.length || 0,
          prevDisabled: document.getElementById('prev-step')?.disabled === true,
          nextDisabled: document.getElementById('next-step')?.disabled === true,
        };
      });
      assert.equal(after.loading, false, 'stale step load does not re-enter loading state');
      assert.equal(after.prevDisabled, after.currentStep <= 0, 'stale step load keeps previous-step navigation');
      assert.equal(
        after.nextDisabled,
        after.currentStep >= after.total - 1,
        'stale step load keeps next-step navigation'
      );
    } finally {
      releaseLoad?.();
      await page.unroute('**/api/steps/load');
    }
  });

  await test('页面没有未捕获异常', async () => {
    assert.deepEqual(pageErrors, []);
  });
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  for (const client of wss.clients) {
    try { client.terminate(); } catch { /* already closed */ }
  }
  await new Promise(resolve => wss.close(resolve));
  await services.runtimeManager.clearSession().catch(() => {});
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  const restoreTarget = originalWorkspaceDir
    ? path.resolve(path.dirname(LOCAL_WORKSPACE_LINK), originalWorkspaceTarget)
    : path.join(path.dirname(LOCAL_WORKSPACE_LINK), 'workspace-idle');
  await fs.mkdir(restoreTarget, { recursive: true }).catch(() => {});
  await fs.rm(LOCAL_WORKSPACE_LINK, { force: true }).catch(() => {});
  await fs.symlink(restoreTarget, LOCAL_WORKSPACE_LINK).catch(() => {});
  await fs.rm(tmpState, { recursive: true, force: true });
}

console.log(`Chaos tests: ${passed} passed, ${failed} failed`);
if (failures.length) console.log('Failures:', failures.join(', '));
process.exit(failed ? 1 : 0);
