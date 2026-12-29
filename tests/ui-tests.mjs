import assert from 'assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { loadConfig } from '../server/config.js';
import { createServices } from '../server/composition.js';
import { startRuntimeServer } from '../server/runtimeServer.js';
import { LocalRuntimeProvider } from '../server/runtime/LocalRuntimeProvider.js';
import { computePackageDigest } from '../server/services/PackageManifest.js';
import { LOCAL_WORKSPACE_LINK } from '../server/runtime/localShellEnv.js';
import { TUTORIAL_EVENT, WORKSPACE_CHANGE_REASON } from '../shared/event-contract.js';
import { fileContentVersion } from '../server/services/HostSaveFiles.js';
import {
  EDITOR_DARK_COLORS,
  EDITOR_DARK_RULES,
  EDITOR_LIGHT_COLORS,
  EDITOR_LIGHT_RULES,
  editorThemeFor,
} from '../client/js/editor-themes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');
const SCREENSHOT_DIR = process.env.ML_UI_SCREENSHOT_DIR
  ? path.resolve(process.env.ML_UI_SCREENSHOT_DIR)
  : path.join(ROOT, 'tests', 'screenshots');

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
    console.error(`        ${e.stack || e.message}`);
  }
}

const originalWorkspaceTarget = await fs.readlink(LOCAL_WORKSPACE_LINK).catch(() => null);
const originalWorkspaceDir = originalWorkspaceTarget
  ? await fs.stat(path.resolve(path.dirname(LOCAL_WORKSPACE_LINK), originalWorkspaceTarget))
    .then(stat => stat.isDirectory()).catch(() => false)
  : false;
const tmpState = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-'));
const STATIC_PREVIEW_ID = 'zz-static-preview-test';
const STATIC_PREVIEW_DIR = path.join(TUTORIALS_DIR, STATIC_PREVIEW_ID);
const GENERATED_PREVIEW_ID = 'zz-generated-preview-ui-test';
const GENERATED_PREVIEW_DIR = path.join(TUTORIALS_DIR, GENERATED_PREVIEW_ID);

async function createStaticPreviewFixture() {
  await fs.rm(STATIC_PREVIEW_DIR, { recursive: true, force: true });
  await fs.mkdir(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'files'), { recursive: true });
  await fs.mkdir(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'components'), { recursive: true });
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id: STATIC_PREVIEW_ID,
    version: '1.0.0',
    title: 'Static preview fixture',
    description: 'fixture',
    language: 'javascript',
    default_panels: ['tutorial', 'web-preview'],
    steps: [{
      id: '01-static',
      title: 'Static preview',
      inherit_mode: 'template',
      needs_edit: false,
      entry_file: 'note.txt',
      commands: [],
    }],
  }, null, 2) + '\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'instructions.md'), 'Static preview fixture\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'files', 'note.txt'), 'fixture\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><div id="app">loading</div><div id="module"></div><div id="fetched"></div><div id="bridge"></div><script src="app.js"></script><script type="module" src="components/module.js"></script></body></html>\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'style.css'), 'body { margin-left: 7px; }\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'app.js'),
    'document.getElementById("app").textContent = "static-preview-ready";\n'
    + 'fetch("data.json").then(r => r.json()).then(data => { document.getElementById("fetched").textContent = data.value; });\n'
    + 'window.__bridge = { snapshots: [], events: [], lastSnapshot: null };\n'
    + 'function renderBridge() {\n'
    + '  const el = document.getElementById("bridge");\n'
    + '  if (!el) return;\n'
    + '  const snap = window.__bridge.lastSnapshot;\n'
    + '  el.textContent = JSON.stringify({ scope: snap && snap.scope || null, events: window.__bridge.events.map(e => e.type) });\n'
    + '}\n'
    + 'window.addEventListener("multilab-preview-snapshot", (event) => {\n'
    + '  window.__bridge.snapshots.push(event.detail);\n'
    + '  window.__bridge.lastSnapshot = event.detail;\n'
    + '  renderBridge();\n'
    + '});\n'
    + 'window.addEventListener("multilab-preview-event", (event) => {\n'
    + '  window.__bridge.events.push(event.detail);\n'
    + '  renderBridge();\n'
    + '});\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'data.json'), '{"value":"fetch-ready"}\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'components', 'module.js'),
    'import { label } from "./dep.js";\ndocument.getElementById("module").textContent = label;\n');
  await fs.writeFile(path.join(STATIC_PREVIEW_DIR, 'steps', '01-static', 'preview', 'components', 'dep.js'),
    'export const label = "module-ready";\n');
}

async function createGeneratedPreviewFixture() {
  await fs.rm(GENERATED_PREVIEW_DIR, { recursive: true, force: true });
  await fs.mkdir(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'files'), { recursive: true });
  await fs.mkdir(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'commands'), { recursive: true });
  await fs.mkdir(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'preview'), { recursive: true });
  await fs.writeFile(path.join(GENERATED_PREVIEW_DIR, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id: GENERATED_PREVIEW_ID,
    version: '1.0.0',
    title: 'Generated preview fixture',
    description: 'fixture',
    language: 'javascript',
    default_panels: ['tutorial', 'editor', 'web-preview'],
    steps: [{
      id: '01-generated',
      title: 'Generated preview',
      entry_file: 'note.txt',
      commands: [{
        id: 'preview',
        type: 'preview',
        label: 'Preview',
        terminal: 'captured',
        script: 'steps/01-generated/commands/preview.sh',
      }],
    }],
  }, null, 2) + '\n');
  await fs.writeFile(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'instructions.md'), 'Generated preview fixture\n');
  await fs.writeFile(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'files', 'note.txt'), 'fixture\n');
  await fs.writeFile(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'preview', 'index.html'),
    '<!doctype html><html><body><div id="static">static-auto-load</div></body></html>\n');
  await fs.writeFile(path.join(GENERATED_PREVIEW_DIR, 'steps', '01-generated', 'commands', 'preview.sh'), [
    '#!/bin/bash',
    'set -euo pipefail',
    ': "${MULTILAB_PREVIEW_DIR:?MULTILAB_PREVIEW_DIR is required}"',
    'mkdir -p "$MULTILAB_PREVIEW_DIR/components"',
    'cat > "$MULTILAB_PREVIEW_DIR/index.html" <<\'HTML\'',
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body>'
      + '<div id="app">loading</div><div id="module"></div><div id="fetched"></div>'
      + '<script src="app.js"></script><script type="module" src="components/module.js"></script></body></html>',
    'HTML',
    'printf \'body { margin-left: 9px; }\\n\' > "$MULTILAB_PREVIEW_DIR/style.css"',
    'printf \'document.getElementById("app").textContent = "generated-preview-ready"; fetch("data.json").then(r => r.json()).then(data => { document.getElementById("fetched").textContent = data.value; });\\n\' > "$MULTILAB_PREVIEW_DIR/app.js"',
    'printf \'{"value":"generated-fetch-ready"}\\n\' > "$MULTILAB_PREVIEW_DIR/data.json"',
    'printf \'import { label } from "./dep.js";\\ndocument.getElementById("module").textContent = label;\\n\' > "$MULTILAB_PREVIEW_DIR/components/module.js"',
    'printf \'export const label = "generated-module-ready";\\n\' > "$MULTILAB_PREVIEW_DIR/components/dep.js"',
    'printf \'generated-command-output\\n\'',
    '',
  ].join('\n'));
}

const LIVE_STATE_PREVIEW_ID = 'zz-live-state-preview-test';
const LIVE_STATE_PREVIEW_DIR = path.join(TUTORIALS_DIR, LIVE_STATE_PREVIEW_ID);

async function createLiveStatePreviewFixture() {
  await fs.rm(LIVE_STATE_PREVIEW_DIR, { recursive: true, force: true });
  await fs.cp(path.join(TUTORIALS_DIR, 'trace-stress-lab'), LIVE_STATE_PREVIEW_DIR, { recursive: true });
  const manifestPath = path.join(LIVE_STATE_PREVIEW_DIR, 'multilab.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.id = LIVE_STATE_PREVIEW_ID;
  manifest.title = 'Live state preview fixture';
  manifest.description = 'fixture';
  manifest.steps = manifest.steps.filter(step => step.id === '05-live-preview');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

const NOTEBOOK_UI_ID = 'zz-notebook-ui-test';
const NOTEBOOK_UI_DIR = path.join(TUTORIALS_DIR, NOTEBOOK_UI_ID);
const NOTEBOOK_RUN_UI_ID = 'zz-notebook-run-ui-test';
const NOTEBOOK_RUN_UI_DIR = path.join(TUTORIALS_DIR, NOTEBOOK_RUN_UI_ID);
const FAKE_NOTEBOOK_PYTHON = path.join(ROOT, 'tests', 'fixtures', 'fake-notebook-bridge.mjs');
const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

async function createNotebookUiFixture() {
  await fs.rm(NOTEBOOK_UI_DIR, { recursive: true, force: true });
  const makeStepDir = async (stepId, files) => {
    const dir = path.join(NOTEBOOK_UI_DIR, 'steps', stepId, 'files');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(NOTEBOOK_UI_DIR, 'steps', stepId, 'instructions.md'), `${stepId} fixture\n`);
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(dir, name), content);
    }
  };
  const editNotebook = {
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
        source: ['# Notebook Title\n', '\n', 'Some **bold** text.\n'],
      },
      {
        cell_type: 'code',
        id: 'code0001',
        metadata: {},
        execution_count: 7,
        source: [
          "print('hello')\n",
          'x = 1 + 1  # keep this comment long enough to wrap onto extra lines at narrow widths so the editor height changes\n',
        ],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: ['hello\n', '\u001b[31mred\u001b[0m\n'] },
          { output_type: 'stream', name: 'stderr', text: ['warn-line\n'] },
          { output_type: 'execute_result', execution_count: 7, metadata: {}, data: { 'text/plain': ['42'] } },
          {
            output_type: 'display_data',
            metadata: {},
            data: {
              'text/html': [
                '<table class="tbl"><tr><td>cell-safe</td></tr></table>'
                  + '<script>window.__nbPwned = 1</script>'
                  + '<img src="https://evil.invalid/x.png" onerror="window.__nbPwned = 2">'
                  + `<img src="data:image/png;base64,${PNG_1X1_BASE64}" alt="inline-safe">`,
              ],
            },
          },
          {
            output_type: 'error',
            ename: 'ValueError',
            evalue: 'bad',
            traceback: ['Traceback (most recent call last)\n', '\u001b[31mValueError\u001b[0m: bad\n'],
          },
          {
            output_type: 'display_data',
            metadata: {},
            data: { 'image/png': PNG_1X1_BASE64 },
          },
          {
            output_type: 'display_data',
            metadata: {},
            data: {
              'image/svg+xml': [
                '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">'
                  + '<rect width="4" height="4" fill="red"/></svg>',
              ],
            },
          },
          {
            output_type: 'display_data',
            metadata: {},
            data: { 'application/vnd.custom+xml': '<b>unsupported</b>' },
          },
        ],
      },
      {
        cell_type: 'code',
        id: 'code0002',
        metadata: {},
        execution_count: null,
        source: ['# big output\n'],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: [`${'A'.repeat(270000)}\n`] },
        ],
      },
    ],
  };
  const lectureNotebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        cell_type: 'markdown',
        id: 'lect0001',
        metadata: {},
        source: ['# Lecture Notes\n', '\n', 'Read only **content**.\n'],
      },
      {
        cell_type: 'code',
        id: 'lect0002',
        metadata: {},
        execution_count: 2,
        source: ["print('lecture')\n"],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: ['lecture-output\n'] },
        ],
      },
    ],
  };
  await fs.mkdir(NOTEBOOK_UI_DIR, { recursive: true });
  await fs.writeFile(path.join(NOTEBOOK_UI_DIR, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id: NOTEBOOK_UI_ID,
    version: '1.0.0',
    title: 'Notebook UI fixture',
    description: 'fixture',
    language: 'python',
    default_panels: ['tutorial', 'notebook'],
    steps: [
      {
        id: '01-edit',
        title: 'Edit notebook',
        needs_edit: true,
        entry_file: 'note.txt',
        notebook_file: 'edit.ipynb',
        commands: [],
      },
      {
        id: '02-lecture',
        title: 'Lecture notebook',
        needs_edit: false,
        entry_file: 'note.txt',
        notebook_file: 'lecture.ipynb',
        commands: [],
      },
      {
        id: '03-plain',
        title: 'Plain step',
        needs_edit: false,
        entry_file: 'note.txt',
        commands: [],
      },
    ],
  }, null, 2) + '\n');
  await makeStepDir('01-edit', {
    'note.txt': 'fixture\n',
    'edit.ipynb': `${JSON.stringify(editNotebook, null, 1)}\n`,
  });
  await makeStepDir('02-lecture', {
    'note.txt': 'fixture\n',
    'lecture.ipynb': `${JSON.stringify(lectureNotebook, null, 1)}\n`,
  });
  await makeStepDir('03-plain', {
    'note.txt': 'plain fixture\n',
  });
}

async function createNotebookRunUiFixture() {
  await fs.rm(NOTEBOOK_RUN_UI_DIR, { recursive: true, force: true });
  const runNotebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        cell_type: 'markdown',
        id: 'runmd0001',
        metadata: {},
        source: ['# Interactive Notebook\n'],
      },
      {
        cell_type: 'code',
        id: 'runcode01',
        metadata: {},
        execution_count: null,
        source: ["print('hello-ui')\n", "emit-result\n"],
        outputs: [],
      },
      {
        cell_type: 'code',
        id: 'runcode02',
        metadata: {},
        execution_count: null,
        source: ['emit-error\n'],
        outputs: [],
      },
      {
        cell_type: 'code',
        id: 'runcode03',
        metadata: {},
        execution_count: null,
        source: ['emit-slow\n'],
        outputs: [],
      },
    ],
  };
  const lectureNotebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        cell_type: 'markdown',
        id: 'runlec001',
        metadata: {},
        source: ['# Read-only Notebook\n'],
      },
      {
        cell_type: 'code',
        id: 'runlec002',
        metadata: {},
        execution_count: 2,
        source: ["print('lecture')\n"],
        outputs: [
          {
            output_type: 'stream',
            name: 'stdout',
            text: ['lecture-output\n'],
          },
        ],
      },
    ],
  };
  await fs.mkdir(path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '01-run', 'files'), { recursive: true });
  await fs.mkdir(path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '02-lecture', 'files'), { recursive: true });
  await fs.writeFile(path.join(NOTEBOOK_RUN_UI_DIR, 'multilab.json'), JSON.stringify({
    schema_version: 1,
    id: NOTEBOOK_RUN_UI_ID,
    version: '1.0.0',
    title: 'Notebook run UI fixture',
    description: 'fixture',
    language: 'python',
    default_panels: ['tutorial', 'notebook'],
    steps: [
      {
        id: '01-run',
        title: 'Run notebook',
        needs_edit: true,
        notebook_file: 'run.ipynb',
        commands: [],
      },
      {
        id: '02-lecture',
        title: 'Read-only notebook',
        needs_edit: false,
        notebook_file: 'lecture.ipynb',
        commands: [],
      },
    ],
  }, null, 2) + '\n');
  await fs.writeFile(
    path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '01-run', 'instructions.md'),
    'Run fixture\n'
  );
  await fs.writeFile(
    path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '02-lecture', 'instructions.md'),
    'Lecture fixture\n'
  );
  await fs.writeFile(
    path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '01-run', 'files', 'run.ipynb'),
    `${JSON.stringify(runNotebook, null, 1)}\n`
  );
  await fs.writeFile(
    path.join(NOTEBOOK_RUN_UI_DIR, 'steps', '02-lecture', 'files', 'lecture.ipynb'),
    `${JSON.stringify(lectureNotebook, null, 1)}\n`
  );
}

const config = loadConfig({
  RUNTIME_STATE_DIR: tmpState,
  TUTORIALS_DIR,
  PORT: '0',
});
const services = createServices(config);
await services.environmentStore.write('local');
const { server, wss } = await startRuntimeServer(services, { startExternalWatch: false });
const baseUrl = `http://127.0.0.1:${server.address().port}`;

await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
const browser = await chromium.launch({ headless: !process.env.ML_UI_HEADED });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
});
const page = await context.newPage();
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', err => pageErrors.push(err.message));
page.on('console', msg => {
  if (msg.type() === 'error') {
    const loc = msg.location();
    consoleErrors.push(loc?.url ? `${msg.text()} @ ${loc.url}` : msg.text());
  }
});

async function screenshot(name) {
  const target = path.join(SCREENSHOT_DIR, name);
  await page.waitForTimeout(320);
  await page.screenshot({ path: target, fullPage: false });
  return target;
}

try {
  console.log(`\n--- UI tests (${baseUrl}) ---`);

  await test('首页加载并渲染教程与步骤栏', async () => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now b', { timeout: 15000 });
    await page.waitForFunction(() => {
      const el = document.getElementById('tutorial-content');
      if (!el || !el.textContent.trim()) return false;
      return parseFloat(getComputedStyle(el).opacity) >= 0.99;
    });
    const label = (await page.locator('#tutorial-picker-label').innerText()).trim();
    assert.ok(label.length > 0);
    const stepNow = (await page.locator('#step-now').innerText()).trim();
    assert.match(stepNow, /^1 \/ \d+/);
    const content = (await page.locator('#tutorial-content').innerText()).trim();
    assert.ok(content.length > 0);
    await screenshot('home.png');
  });

  await test('进入步骤后自动运行预览并保留预览面板', async () => {
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), true);
    const frame = page.frames().find(item => item !== page.mainFrame());
    assert.ok(frame, 'c-debug-lab static preview iframe');
    await frame.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 15000 });
    await frame.waitForFunction(
      () => document.querySelector('.eyebrow')?.textContent.includes('gcc 13')
        && document.querySelectorAll('#pipeline .stage').length === 6,
      null,
      { timeout: 15000 }
    );
    const srcdoc = await page.locator('#pane-web-preview iframe').getAttribute('srcdoc');
    const origin = new URL(page.url()).origin;
    assert.ok(srcdoc.includes('C 编译管线'));
    assert.ok(srcdoc.includes(`<base href="${origin}/api/tutorials/c-debug-lab/preview/01-pipeline/">`));
    assert.ok(!(await page.locator('#pane-web-preview').innerText()).includes('预览内容会显示在这里'));
  });

  await test('教程面板复杂 HTML 经白名单渲染并应用样式', async () => {
    const info = await page.evaluate(() => {
      const root = document.getElementById('tutorial-content');
      const grid = root.querySelector('.md-card-grid');
      const card = root.querySelector('.md-card');
      return {
        cards: root.querySelectorAll('.md-card-grid .md-card').length,
        callouts: root.querySelectorAll('.md-callout').length,
        tableRows: root.querySelectorAll('table.md-table tbody tr').length,
        tags: root.querySelectorAll('.md-tag').length,
        gridDisplay: grid ? getComputedStyle(grid).display : '',
        cardRadius: card ? getComputedStyle(card).borderRadius : '',
        scripts: root.querySelectorAll('script').length,
        styles: root.querySelectorAll('style').length,
      };
    });
    assert.ok(info.cards >= 4, `expected tutorial html cards, got ${info.cards}`);
    assert.equal(info.callouts, 1);
    assert.ok(info.tableRows >= 4, `expected tutorial html table rows, got ${info.tableRows}`);
    assert.ok(info.tags >= 8, `expected tutorial html tags, got ${info.tags}`);
    assert.equal(info.gridDisplay, 'grid');
    assert.notEqual(info.cardRadius, '0px');
    assert.equal(info.scripts, 0);
    assert.equal(info.styles, 0);
  });

  await test('顶栏分组、图标按钮 aria 与面板标题统一', async () => {
    const layout = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('header > .header-group')];
      const toggle = document.getElementById('toggle-tutorial-btn');
      const picker = document.getElementById('tutorial-picker');
      const tutorialGroup = picker?.parentElement;
      const rightGroup = groups[groups.length - 1];
      return {
        groupCount: groups.length,
        firstChildren: groups[0] ? [...groups[0].children].map(el => el.id || el.className) : [],
        tutorialChildren: tutorialGroup ? [...tutorialGroup.children].map(el => el.id || el.className) : [],
        toggleAbsent: !toggle,
        sameGroup: Boolean(tutorialGroup && picker && picker.parentElement === tutorialGroup),
        rightIds: rightGroup ? [...rightGroup.querySelectorAll(':scope > button, :scope > .menu > button')].map(el => el.id) : [],
        diagText: document.getElementById('diag-btn')?.querySelector('.lbl')?.textContent?.trim() || '',
        progressLabel: document.querySelector('#save-menu-trigger .lbl')?.textContent?.trim() || '',
      };
    });
    assert.equal(layout.groupCount, 3);
    assert.deepEqual(layout.firstChildren, ['brand-menu']);
    assert.equal(layout.toggleAbsent, true);
    assert.ok(layout.tutorialChildren.includes('tutorial-picker'));
    assert.ok(layout.tutorialChildren.includes('save-menu'));
    assert.equal(layout.sameGroup, true);
    assert.deepEqual(layout.rightIds, ['logs-btn', 'diag-btn', 'theme-btn']);
    assert.equal(layout.diagText, '环境');
    assert.equal(layout.progressLabel, '进度');
    const iconShapes = await page.evaluate(() => ({
      progress: document.querySelector('#save-menu-trigger > svg')?.innerHTML || '',
      export: document.querySelector('#export-save-btn > svg')?.innerHTML || '',
    }));
    assert.ok(iconShapes.progress && iconShapes.export);
    assert.notEqual(iconShapes.progress, iconShapes.export);
    assert.ok((await page.locator('#import-package-btn').innerText()).includes('导入教程包'));
    assert.ok((await page.locator('#import-package-btn').innerText()).includes('从本地 .mlab 文件加入教程选择器'));

    const headers = await page.locator('.panel-header').evaluateAll(els => els.map(el => {
      const cs = getComputedStyle(el);
      return {
        text: el.textContent.trim(),
        height: cs.height,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        borderBottom: cs.borderBottomWidth,
      };
    }));
    assert.deepEqual(headers.map(h => h.text), ['文件', '预览', '终端', '笔记本']);
    assert.equal(new Set(headers.map(h => `${h.height}|${h.fontSize}|${h.fontWeight}|${h.borderBottom}`)).size, 1);
    assert.equal(await page.locator('.preview-head').count(), 0);

    const ariaIds = [
      'tutorial-picker-btn', 'save-menu-trigger',
      'logs-btn', 'diag-btn', 'theme-btn', 'prev-step', 'next-step',
      'interrupt-btn', 'run-btn', 'test-btn', 'preview-btn', 'revert-btn',
      'solution-btn', 'reconnect-btn',
    ];
    for (const id of ariaIds) {
      const label = await page.locator(`#${id}`).getAttribute('aria-label');
      assert.ok(label && label.trim(), id);
    }
  });

  await test('教程选择器可打开、搜索并标记当前教程', async () => {
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    const rows = page.locator('#tutorial-picker-list .tutorial-picker-item');
    assert.ok((await rows.count()) >= 1);
    const search = page.locator('#tutorial-picker-search');
    assert.equal(await search.getAttribute('placeholder'), '搜索教程');
    assert.ok((await search.getAttribute('aria-label') || '').trim());
    const current = page.locator('#tutorial-picker-list .tutorial-picker-item.is-current');
    assert.ok((await current.count()) >= 1);
    assert.equal(await current.first().locator('.tutorial-picker-item-check').count(), 1);
    assert.equal(await current.first().getAttribute('aria-selected'), 'true');
    await screenshot('catalog.png');

    const total = await rows.count();
    const firstKey = await rows.first().getAttribute('data-key');
    await search.fill('__no_such_tutorial__');
    await page.waitForFunction(() => document.querySelectorAll('#tutorial-picker-list .tutorial-picker-item').length === 0);
    assert.ok((await page.locator('#tutorial-picker-list .tutorial-picker-empty').innerText()).includes('没有匹配的教程'));
    await search.fill(firstKey);
    const filtered = await rows.count();
    assert.ok(filtered >= 1 && filtered <= total);
    await search.fill('');
    assert.equal(await rows.count(), total);

    await page.click('#tutorial-picker-btn');
    await page.locator('#tutorial-picker-pop').waitFor({ state: 'hidden', timeout: 3000 });
  });

  await test('打开教程选择器会同步关闭环境浮层按钮状态', async () => {
    await page.click('#diag-btn');
    await page.waitForSelector('#env-menu.open');
    assert.equal(await page.locator('#diag-btn').evaluate(el => el.classList.contains('is-open')), true);
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    const envState = await page.evaluate(() => {
      const btn = document.getElementById('diag-btn');
      return {
        menuOpen: document.getElementById('env-menu').classList.contains('open'),
        drawerVisible: document.getElementById('host-drawer').offsetParent !== null,
        isOpen: btn.classList.contains('is-open'),
        expanded: btn.getAttribute('aria-expanded'),
      };
    });
    assert.equal(envState.menuOpen, false);
    assert.equal(envState.drawerVisible, false);
    assert.equal(envState.isOpen, false);
    assert.equal(envState.expanded, 'false');
    await page.click('#tutorial-picker-btn');
    await page.locator('#tutorial-picker-pop').waitFor({ state: 'hidden', timeout: 3000 });
  });

  await test('教程包管理模式可批量删除并可选清理存档', async () => {
    const savesDir = path.join(config.runtimeStateDir, 'saves');
    const created = [];
    for (const n of [1, 2]) {
      const scratch = await fs.mkdtemp(path.join(tmpState, `pkg-src-${n}-`));
      await fs.cp(path.join(TUTORIALS_DIR, 'c-debug-lab'), scratch, { recursive: true });
      const manifestPath = path.join(scratch, 'multilab.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      manifest.title = `Imported Hello ${n}`;
      manifest.version = `1.0.${n}`;
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      const digest = await computePackageDigest(scratch);
      const segment = digest.replace(/^sha256:/, 'sha256-');
      const id = 'c-debug-lab';
      const version = manifest.version;
      const root = path.join(config.packageLibraryDir, id, version, segment);
      await fs.mkdir(root, { recursive: true });
      await fs.cp(scratch, path.join(root, 'unpacked'), { recursive: true });
      const lock = {
        id,
        version,
        digest,
        package_format: 'mlab',
        imported_at: new Date().toISOString(),
        source: `upload:test-${n}.mlab`,
        files: [],
        unpacked_dir: path.join(root, 'unpacked'),
      };
      await fs.writeFile(path.join(root, 'package.lock.json'), JSON.stringify(lock, null, 2) + '\n');
      const saveRoot = path.join(savesDir, id, version, segment);
      await fs.mkdir(path.join(saveRoot, 'steps', '01', 'files'), { recursive: true });
      await fs.writeFile(path.join(saveRoot, 'steps', '01', 'files', 'hello.c'), `int main(){return ${n};}\n`);
      await fs.rm(scratch, { recursive: true, force: true });
      created.push({ root, saveRoot });
    }
    const devSave = path.join(savesDir, 'c-debug-lab', 'dev');
    await fs.mkdir(devSave, { recursive: true });
    await fs.writeFile(path.join(devSave, 'hello.c'), 'int main(){return 0;}\n');

    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    await page.waitForFunction(() => {
      const text = document.getElementById('tutorial-picker-list')?.textContent || '';
      return text.includes('Imported Hello 1') && text.includes('Imported Hello 2');
    });
    const groups = await page.locator('#tutorial-picker-list .tutorial-picker-group').allInnerTexts();
    assert.ok(groups.includes('导入的教程包'));
    assert.equal(await page.locator('#tutorial-picker-list .tutorial-picker-delete').count(), 0);
    assert.equal(await page.locator('#tutorial-picker-foot').isVisible(), true);
    await page.click('#manage-packages-btn');
    await page.waitForSelector('#tutorial-picker-manage:not([hidden])');
    assert.equal(await page.locator('#tutorial-picker-foot').isVisible(), false);
    assert.equal(await page.locator('#tutorial-picker-list .tutorial-picker-check').count(), 2);
    const devCount = await page.locator('#tutorial-picker-list .tutorial-picker-item:not(.is-managing)').count();
    assert.ok(devCount >= 2);
    assert.equal(await page.locator('#tutorial-picker-list .tutorial-picker-item.is-unmanageable').count(), devCount);
    assert.equal(await page.locator('#tutorial-picker-list .tutorial-picker-delete').count(), 0);
    const deleteBtn = page.locator('#manage-packages-delete-btn');
    assert.equal(await deleteBtn.isDisabled(), true);
    assert.equal((await page.locator('#tutorial-picker-selected-count').innerText()).trim(), '已选 0 个');
    await page.check('#tutorial-picker-select-all');
    await page.waitForFunction(() => (
      document.getElementById('tutorial-picker-selected-count')?.textContent.trim() === '已选 2 个'
    ));
    assert.equal(await page.locator('#tutorial-picker-list .tutorial-picker-check:checked').count(), 2);
    assert.equal(await deleteBtn.isDisabled(), false);

    const firstImported = page.locator('#tutorial-picker-list .tutorial-picker-item.is-managing').first();
    await firstImported.click();
    await page.waitForFunction(() => (
      document.getElementById('tutorial-picker-selected-count')?.textContent.trim() === '已选 1 个'
    ));
    await firstImported.click();
    await page.waitForFunction(() => (
      document.getElementById('tutorial-picker-selected-count')?.textContent.trim() === '已选 2 个'
    ));

    await deleteBtn.click();
    await page.waitForSelector('.app-dialog .dialog-checkbox input');
    const dialog = page.locator('.app-dialog');
    assert.match(await dialog.locator('h3').innerText(), /确认删除已选教程包/);
    assert.match(await dialog.locator('.dialog-body p').innerText(), /2 个已导入教程包/);
    assert.match(await dialog.locator('.dialog-checkbox').innerText(), /同时删除对应步骤存档/);
    assert.equal(await dialog.locator('.dialog-checkbox input').isChecked(), false);
    const digestWraps = await dialog.locator('.dialog-body p').evaluate((el) => {
      el.textContent = `删除 c-debug-lab@2.0.0？digest: sha256:${'a'.repeat(64)}。`;
      return el.scrollWidth <= el.clientWidth;
    });
    assert.equal(digestWraps, true);
    await dialog.locator('.dialog-actions button').first().click();
    await page.waitForSelector('.app-dialog', { state: 'detached' });
    assert.equal(await page.locator('#tutorial-picker-manage').isVisible(), true);
    assert.equal((await page.locator('#tutorial-picker-selected-count').innerText()).trim(), '已选 2 个');

    await deleteBtn.click();
    await page.waitForSelector('.app-dialog .dialog-checkbox input');
    await page.check('.app-dialog .dialog-checkbox input');
    await page.click('.app-dialog .dialog-actions button.danger');
    await page.waitForSelector('.app-dialog', { state: 'detached' });
    await page.waitForFunction(() => {
      const text = document.getElementById('tutorial-picker-list')?.textContent || '';
      return !text.includes('Imported Hello 1') && !text.includes('Imported Hello 2');
    });
    assert.equal(await page.locator('#tutorial-picker-manage').isVisible(), false);
    assert.equal(await page.locator('#tutorial-picker-foot').isVisible(), true);
    for (const pkg of created) {
      await assert.rejects(() => fs.access(pkg.root), error => error.code === 'ENOENT');
      await assert.rejects(() => fs.access(pkg.saveRoot), error => error.code === 'ENOENT');
    }
    await fs.access(devSave);
    await page.click('#tutorial-picker-btn');
    await page.locator('#tutorial-picker-pop').waitFor({ state: 'hidden', timeout: 3000 });
  });

  await test('教程面板可以折叠和展开', async () => {
    await page.click('[data-panel-toggle="tutorial"]');
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('tutorial-collapsed')), true);
    assert.equal(await page.locator('#tutorial-panel').isVisible(), false);
    await page.click('[data-panel-toggle="tutorial"]');
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('tutorial-collapsed')), false);
    assert.equal(await page.locator('#tutorial-panel').isVisible(), true);
  });

  await test('顶栏面板布局按钮组按步骤声明切换面板', async () => {
    const toggle = kind => page.locator(`#panel-toggles [data-panel-toggle="${kind}"]`);
    const kinds = async () => page.locator('#panel-toggles .panel-toggle')
      .evaluateAll(btns => btns.map(btn => btn.dataset.panelToggle));
    const buttonTexts = async () => (await page.locator('#panel-toggles .panel-toggle').allInnerTexts())
      .map(text => text.trim());
    const groupBox = async () => page.evaluate(() => {
      const shellEl = document.getElementById('panel-toggles-shell');
      const groupEl = document.getElementById('panel-toggles');
      const openEl = document.getElementById('panel-toggles-open');
      const group = groupEl.getBoundingClientRect();
      const shell = shellEl.getBoundingClientRect();
      const open = openEl.getBoundingClientRect();
      const header = document.querySelector('header').getBoundingClientRect();
      const theme = document.getElementById('theme-btn').getBoundingClientRect();
      const rightGroup = [...document.querySelectorAll('header > .header-group')].pop();
      const groupStyle = getComputedStyle(groupEl);
      return {
        frameBg: groupStyle.backgroundColor,
        frameBorder: groupStyle.borderTopColor,
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
        shellWidth: shell.width,
        shellHeight: shell.height,
        openWidth: open.width,
        beforeTheme: shell.right <= theme.left + 0.5,
        insideHeader: shell.top >= header.top && shell.bottom <= header.bottom,
        themeHeight: theme.height,
        inRightGroup: shellEl.parentElement === rightGroup,
        nextSiblingId: shellEl.nextElementSibling?.id || '',
        footerGroupCount: document.querySelectorAll('.step-bar #panel-toggles').length,
      };
    });

    assert.equal(await page.locator('#panel-toggles').isVisible(), true);
    assert.equal(await page.locator('#panel-toggles').getAttribute('aria-label'), '显示或隐藏面板');
    const stepOneGroup = await groupBox();
    assert.equal(stepOneGroup.inRightGroup, true);
    assert.equal(stepOneGroup.nextSiblingId, 'theme-btn');
    assert.equal(stepOneGroup.footerGroupCount, 0);
    assert.equal(stepOneGroup.beforeTheme, true);
    assert.equal(stepOneGroup.insideHeader, true);
    assert.ok(stepOneGroup.frameBg.startsWith('rgba(0, 0, 0, 0)'), `outer frame background transparent: ${stepOneGroup.frameBg}`);
    assert.ok(stepOneGroup.frameBorder.startsWith('rgba(0, 0, 0, 0)'), `outer frame border transparent: ${stepOneGroup.frameBorder}`);
    assert.ok(Math.abs(stepOneGroup.width - 80) <= 1, `toggle group is 80px wide: ${stepOneGroup.width}`);
    assert.ok(stepOneGroup.shellWidth > stepOneGroup.width && stepOneGroup.shellWidth < 104,
      `shell with arrow stays narrower than old group: ${JSON.stringify(stepOneGroup)}`);
    assert.ok(Math.abs(stepOneGroup.shellHeight - stepOneGroup.themeHeight) <= 1,
      `shell height ${stepOneGroup.shellHeight} matches neighbor ${stepOneGroup.themeHeight}`);
    assert.ok(stepOneGroup.openWidth >= 14);
    assert.equal(await page.locator('#panel-toggles').getAttribute('title'), '点击切换面板显示');
    const openEditorBtn = page.locator('#panel-toggles-open');
    assert.equal(await openEditorBtn.isVisible(), true);
    assert.equal(await openEditorBtn.getAttribute('aria-label'), '编辑面板布局');
    assert.equal(await openEditorBtn.getAttribute('title'), '编辑面板布局');
    await openEditorBtn.click();
    await page.waitForSelector('#topology-overlay:not([hidden])');
    const spacerBox = await page.locator('header .spacer').boundingBox();
    const headerBox = await page.locator('header').boundingBox();
    await page.mouse.click(spacerBox.x + spacerBox.width / 2, headerBox.y + headerBox.height / 2);
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    await openEditorBtn.click();
    await page.waitForSelector('#topology-overlay:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    await page.locator('#panel-toggles-shell').click({ position: { x: 2, y: 2 } });
    await page.waitForSelector('#topology-overlay:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    assert.deepEqual(await kinds(), ['tutorial', 'preview']);
    assert.deepEqual(await buttonTexts(), ['', '']);
    assert.equal(await toggle('tutorial').getAttribute('aria-pressed'), 'true');
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'true');
    assert.equal(await toggle('tutorial').getAttribute('title'), '隐藏教程面板');
    assert.equal(await toggle('tutorial').getAttribute('aria-label'), '隐藏教程面板');
    assert.equal(await toggle('preview').getAttribute('title'), '隐藏预览面板');

    await toggle('tutorial').click();
    assert.equal(await page.locator('#tutorial-panel').isVisible(), false);
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('tutorial-collapsed')), true);
    assert.equal(await toggle('tutorial').getAttribute('aria-pressed'), 'false');
    assert.equal(await toggle('tutorial').getAttribute('title'), '显示教程面板');
    await toggle('tutorial').click();
    assert.equal(await page.locator('#tutorial-panel').isVisible(), true);
    assert.equal(await toggle('tutorial').getAttribute('aria-pressed'), 'true');

    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.waitForSelector('#editor-column', { state: 'visible', timeout: 15000 });
    assert.deepEqual(await kinds(), ['tutorial', 'editor', 'terminal']);
    assert.deepEqual(await buttonTexts(), ['', '', '']);
    assert.equal(await page.locator('#tab-show-tree-btn').isVisible(), true);
    const stepTwoGroup = await groupBox();
    assert.equal(stepTwoGroup.beforeTheme, true);
    assert.equal(stepTwoGroup.insideHeader, true);
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(stepTwoGroup[key] - stepOneGroup[key]) <= 0.5, `group ${key} stays fixed across steps`);
    }
    const initialStates = await page.locator('#panel-toggles .panel-toggle').evaluateAll(btns => (
      Object.fromEntries(btns.map(btn => [btn.dataset.panelToggle, {
        pressed: btn.getAttribute('aria-pressed'),
        active: btn.classList.contains('is-active'),
        title: btn.title,
      }]))
    ));
    assert.deepEqual(Object.keys(initialStates), ['tutorial', 'editor', 'terminal']);
    assert.deepEqual(initialStates.tutorial, { pressed: 'true', active: true, title: '隐藏教程面板' });
    assert.deepEqual(initialStates.editor, { pressed: 'true', active: true, title: '隐藏编辑面板' });
    assert.deepEqual(initialStates.terminal, { pressed: 'true', active: true, title: '隐藏终端面板' });
    assert.equal(await page.locator('#panel-toggles [data-panel-toggle="preview"]').count(), 0);
    const miniLayout = await page.evaluate(() => {
      const rects = Object.fromEntries(
        [...document.querySelectorAll('#panel-toggles .panel-toggle')].map(btn => {
          const r = btn.getBoundingClientRect();
          return [btn.dataset.panelToggle, {
            left: r.left, top: r.top, right: r.right, bottom: r.bottom,
            width: r.width, height: r.height,
          }];
        })
      );
      const terminalToggle = document.querySelector('#panel-toggles [data-panel-toggle="terminal"]');
      const readPalette = () => {
        const active = document.querySelector('#panel-toggles .panel-toggle.is-active');
        const preview = document.getElementById('preview-btn');
        const envButton = document.getElementById('diag-btn');
        const themeButton = document.getElementById('theme-btn');
        const header = document.querySelector('header');
        const tutorialCode = document.querySelector('#tutorial-content code, #tutorial-content pre, #tutorial-content .md-block');
        const activeStyle = getComputedStyle(active);
        terminalToggle.classList.remove('is-active');
        const inactiveStyle = getComputedStyle(terminalToggle);
        const previewStyle = getComputedStyle(preview);
        const tokenColor = token => {
          const probe = document.createElement('span');
          probe.style.color = `var(${token})`;
          document.body.appendChild(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        };
        const palette = {
          activeBg: activeStyle.backgroundColor,
          inactiveBg: inactiveStyle.backgroundColor,
          activeBorder: activeStyle.borderColor,
          inactiveBorder: inactiveStyle.borderColor,
          activeBorderWidth: activeStyle.borderTopWidth,
          inactiveBorderWidth: inactiveStyle.borderTopWidth,
          activeShadow: activeStyle.boxShadow,
          previewBg: previewStyle.backgroundColor,
          previewShadow: previewStyle.boxShadow,
          envColor: getComputedStyle(envButton).color,
          themeColor: getComputedStyle(themeButton).color,
          headerBg: getComputedStyle(header).backgroundColor,
          tutorialCodeBg: tutorialCode ? getComputedStyle(tutorialCode).backgroundColor : '',
          faintColor: tokenColor('--text-faint'),
          surface2: tokenColor('--surface-2'),
          surface3: tokenColor('--surface-3'),
          controlBg: tokenColor('--control-bg'),
          prevBg: getComputedStyle(document.getElementById('prev-step')).backgroundColor,
          stepBadgeBg: getComputedStyle(document.querySelector('#step-now b')).backgroundColor,
          pickerBg: getComputedStyle(document.getElementById('tutorial-picker-btn')).backgroundColor,
          dotsBg: getComputedStyle(document.getElementById('step-dots')).backgroundColor,
        };
        terminalToggle.classList.add('is-active');
        return palette;
      };
      const html = document.documentElement;
      const style = document.createElement('style');
      style.textContent = '* { transition: none !important; }';
      document.head.appendChild(style);
      const previousTheme = html.getAttribute('data-theme');
      html.setAttribute('data-theme', 'light');
      const light = readPalette();
      html.setAttribute('data-theme', 'dark');
      const dark = readPalette();
      if (previousTheme === null) html.removeAttribute('data-theme');
      else html.setAttribute('data-theme', previousTheme);
      style.remove();
      return { rects, palettes: { light, dark } };
    });
    const r = miniLayout.rects;
    assert.equal(r.preview, undefined);
    assert.ok(r.tutorial.left < r.editor.left);
    assert.ok(Math.abs(r.tutorial.top - r.editor.top) <= 1);
    assert.ok(r.editor.bottom < r.terminal.top);
    assert.ok(Math.abs(r.tutorial.bottom - r.terminal.bottom) <= 1);
    assert.ok(r.tutorial.height > r.editor.height * 1.5);
    assert.ok(Math.abs(r.terminal.left - r.editor.left) <= 1);
    assert.ok(Math.abs(r.terminal.right - r.editor.right) <= 1);
    assert.ok(Math.abs(r.editor.height - r.terminal.height) <= 1, 'toggle map gives editor and terminal the same height');
    assert.ok(Math.abs(r.editor.width - r.terminal.width) <= 1, 'toggle map keeps editor and terminal stacked together');
    const minEdge = Math.min(
      r.tutorial.width, r.tutorial.height,
      r.editor.width, r.editor.height,
      r.terminal.width, r.terminal.height
    );
    assert.ok(minEdge >= 11.5 && minEdge <= 12.6,
      `toggle map maximizes the smallest edge (12px height bound): ${JSON.stringify(r)}`);
    assert.ok(r.tutorial.right <= r.editor.left + 2);
    const toggleIcons = await page.locator('#panel-toggles .panel-toggle').evaluateAll(btns => (
      btns.map(btn => ({
        svg: btn.querySelectorAll('svg').length,
        text: btn.innerText.trim(),
        label: btn.getAttribute('aria-label'),
      }))
    ));
    assert.ok(toggleIcons.every(item => item.svg === 0 && item.text === ''), 'toggles carry no icon or text');
    assert.deepEqual(toggleIcons.map(item => item.label), ['隐藏教程面板', '隐藏编辑面板', '隐藏终端面板']);
    for (const mode of ['light', 'dark']) {
      const palette = miniLayout.palettes[mode];
      assert.equal(palette.envColor, palette.themeColor, `${mode}: env and theme controls share the reference color`);
      assert.equal(palette.activeBorder, palette.faintColor, `${mode}: active border uses softer text-faint color`);
      assert.equal(palette.inactiveBorder, palette.faintColor, `${mode}: inactive border uses softer text-faint color`);
      assert.equal(parseFloat(palette.activeBorderWidth), 1, `${mode}: active border is 1px`);
      assert.equal(palette.inactiveBorderWidth, palette.activeBorderWidth, `${mode}: inactive border width matches active`);
      assert.equal(palette.activeShadow, palette.previewShadow, `${mode}: active shadow stays flat like preview button`);
      assert.ok(palette.tutorialCodeBg, `${mode}: tutorial code surface found`);
      assert.equal(palette.inactiveBg, palette.headerBg, `${mode}: inactive fill equals top-bar background`);
      assert.equal(palette.activeBg, palette.controlBg, `${mode}: active fill uses shared control fill`);
      assert.equal(palette.activeBg, palette.previewBg, `${mode}: active fill equals preview button`);
      for (const key of ['prevBg', 'stepBadgeBg', 'pickerBg', 'dotsBg']) {
        assert.equal(palette[key], palette.controlBg, `${mode}: ${key} uses shared control fill`);
      }
      assert.notEqual(palette.activeBg, palette.inactiveBg, `${mode}: active and inactive fills differ`);
      assert.notEqual(palette.activeBg, palette.headerBg, `${mode}: active fill stands out from bar background`);
      assert.ok(!palette.activeBg.startsWith('rgba(0, 0, 0, 0)'), `${mode}: active fill is opaque`);
      if (mode === 'light') {
        assert.equal(palette.activeBg, palette.tutorialCodeBg, 'light: active fill equals tutorial code block fill');
        assert.equal(palette.activeBg, palette.surface2, 'light: active fill uses surface-2');
      } else {
        assert.notEqual(palette.activeBg, palette.surface2, 'dark: neutral control fill is lifted from surface-2');
      }
    }
    await screenshot('panel-toggles.png');

    for (const kind of ['tutorial', 'editor', 'terminal']) {
      await toggle(kind).click();
    }
    assert.equal(await page.locator('#tutorial-panel').isVisible(), false);
    assert.equal(await page.locator('#editor-column').isVisible(), false);
    assert.equal(await page.locator('#terminal-wrap').isVisible(), false);
    assert.equal(await page.evaluate(() => document.body.classList.contains('tutorial-collapsed')), true);
    for (const kind of ['tutorial', 'editor', 'terminal']) {
      assert.equal(await toggle(kind).getAttribute('aria-pressed'), 'false');
    }
    for (const kind of ['tutorial', 'editor', 'terminal']) {
      await toggle(kind).click();
    }
    assert.equal(await page.locator('#tutorial-panel').isVisible(), true);
    assert.equal(await page.locator('#editor-column').isVisible(), true);
    assert.equal(await page.locator('#terminal-wrap').isVisible(), true);

    const monacoLanguageIds = await page.evaluate(() => monaco.languages.getLanguages().map(item => item.id));
    for (const id of [
      'sql', 'r', 'julia', 'lua', 'ruby', 'php', 'csharp', 'swift', 'kotlin', 'scala',
      'dart', 'fsharp', 'clojure', 'elixir', 'pascal', 'vb', 'perl', 'powershell', 'tcl',
      'shell', 'html', 'css', 'scss', 'less', 'xml', 'ini', 'markdown', 'json',
    ]) {
      assert.ok(monacoLanguageIds.includes(id), `Monaco language loaded: ${id}`);
    }

    const ruleColor = (rules, token) => {
      const rule = rules.find(item => item.token === token);
      assert.ok(rule && rule.foreground, `theme rule ${token} has a foreground`);
      const hex = rule.foreground;
      return `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`;
    };
    const colorOf = hex => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
    const lightTokenColor = token => ruleColor(EDITOR_LIGHT_RULES, token);
    const darkTokenColor = token => ruleColor(EDITOR_DARK_RULES, token);
    const cTokenSnapshot = () => page.evaluate(() => {
      const leaves = [...document.querySelectorAll('#monaco .view-lines span')]
        .filter(span => !span.querySelector('span'))
        .map(span => ({
          text: span.textContent.replace(/\u00a0/g, ' '),
          color: getComputedStyle(span).color,
        }))
        .filter(item => item.text.trim());
      const pick = needle => leaves.find(item => item.text.includes(needle))?.color || '';
      const pickExact = text => leaves.find(item => item.text.trim() === text)?.color || '';
      return {
        keyword: pickExact('int'),
        directive: pickExact('#include'),
        header: pickExact('stdio.h'),
        identifier: pickExact('main'),
        operator: pickExact('='),
        string: pick('C Student'),
        escape: pick('\\n'),
        comment: pick('TODO'),
        number: pickExact('0'),
        brackets: [...new Set(leaves
          .filter(item => ['(', ')', '{', '}'].includes(item.text.trim()))
          .map(item => item.color))],
      };
    });
    const assertCTokens = (tokens, rules, colors, label) => {
      const expected = token => ruleColor(rules, token);
      assert.equal(tokens.keyword, expected('keyword'), `${label}: keyword`);
      assert.equal(tokens.directive, expected('keyword.directive.include'), `${label}: directive`);
      assert.equal(tokens.header, expected('string.include.identifier'), `${label}: header string`);
      assert.equal(tokens.identifier, expected('identifier'), `${label}: identifier`);
      assert.equal(tokens.operator, expected('delimiter'), `${label}: operator`);
      assert.equal(tokens.string, expected('string'), `${label}: string`);
      assert.equal(tokens.escape, expected('string.escape'), `${label}: escape`);
      assert.equal(tokens.comment, expected('comment'), `${label}: comment`);
      assert.equal(tokens.number, expected('number'), `${label}: number`);
      assert.ok(tokens.brackets.includes(colorOf(colors['editorBracketHighlight.foreground1'])), `${label}: bracket level 1`);
      assert.ok(tokens.brackets.includes(colorOf(colors['editorBracketHighlight.foreground2'])), `${label}: bracket level 2`);
      assert.equal(new Set([
        tokens.keyword, tokens.directive, tokens.identifier, tokens.operator,
        tokens.string, tokens.escape, tokens.comment, tokens.number,
        colorOf(colors['editorBracketHighlight.foreground1']),
        colorOf(colors['editorBracketHighlight.foreground2']),
      ]).size, 10, `${label}: token categories use distinct colors`);
    };
    const cSample = `#include <stdio.h>

int main(void) {
    const char *name = "C Student";
    printf("Hello, %s!\\n", name);
    // TODO: 把 name 改成你的名字
    return 0;
}`;
    const verilogSample = `module test(input wire clk, input wire [3:0] d,
  output reg [3:0] q, output reg a, b);
  always @(posedge clk) begin
    q <= 4'b0000;
    a <= b + (d | q) & (d + 1);
  end
endmodule`;
    const setEditorSample = async (language, code) => {
      await page.evaluate(async ({ language, value }) => {
        const { state } = await import('/js/state.js');
        const model = state.editor.getModel();
        if (!window.__mlTestEditorSnapshot) {
          window.__mlTestEditorSnapshot = {
            model,
            value: model.getValue(),
            language: model.getLanguageId(),
          };
        }
        const previous = state.suppressModified;
        state.suppressModified = true;
        try {
          monaco.editor.setModelLanguage(model, language);
          model.setValue(value);
        } finally {
          state.suppressModified = previous;
        }
      }, { language, value: code });
    };
    const createSystemVerilogModel = code => setEditorSample('systemverilog', code);
    const waitForEditorText = text => page.waitForFunction(
      needle => [...document.querySelectorAll('#monaco .view-lines span')]
        .some(span => !span.querySelector('span')
          && span.textContent.replace(/\u00a0/g, ' ').includes(needle)),
      text,
      { timeout: 5000 },
    );
    const restoreOriginalModel = async () => {
      await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const snapshot = window.__mlTestEditorSnapshot;
        if (!snapshot) return;
        const previous = state.suppressModified;
        state.suppressModified = true;
        try {
          monaco.editor.setModelLanguage(snapshot.model, snapshot.language);
          snapshot.model.setValue(snapshot.value);
        } finally {
          state.suppressModified = previous;
        }
        delete window.__mlTestEditorSnapshot;
      });
    };
    const waitForVerilogColors = ({ variable, operator, keyword }) => page.waitForFunction(
      expected => {
        const leaves = [...document.querySelectorAll('#monaco .view-lines span')]
          .filter(span => !span.querySelector('span'));
        const has = (text, color) => leaves.some(span => (
          span.textContent.replace(/\u00a0/g, ' ').trim() === text
          && getComputedStyle(span).color === color
        ));
        return has('a', expected.variable)
          && has('<=', expected.operator)
          && has('always', expected.keyword);
      },
      { variable, operator, keyword },
      { timeout: 5000 },
    );
    const verilogTokenSnapshot = () => page.evaluate(() => {
      const leaves = [...document.querySelectorAll('#monaco .view-lines span')]
        .filter(span => !span.querySelector('span'))
        .map(span => ({
          text: span.textContent.replace(/\u00a0/g, ' ').trim(),
          color: getComputedStyle(span).color,
        }))
        .filter(item => item.text);
      const colorFor = text => leaves.find(item => item.text === text)?.color || '';
      return {
        variables: Object.fromEntries(['a', 'b', 'd', 'q'].map(name => [name, colorFor(name)])),
        operators: Object.fromEntries(['<=', '+', '|', '&'].map(op => [op, colorFor(op)])),
        keyword: colorFor('always'),
      };
    });
    const assertVerilogTokens = (tokens, rules, label) => {
      const expected = token => ruleColor(rules, token);
      for (const [name, color] of Object.entries(tokens.variables)) {
        assert.equal(color, expected('identifier'), `${label}: variable ${name}`);
      }
      for (const [op, color] of Object.entries(tokens.operators)) {
        assert.equal(color, expected('delimiter'), `${label}: operator ${op}`);
      }
      assert.equal(tokens.keyword, expected('keyword'), `${label}: keyword`);
      assert.notEqual(expected('identifier'), expected('delimiter'), `${label}: variables and operators contrast`);
    };

    assert.equal(editorThemeFor('light'), 'multilab-light');
    assert.equal(editorThemeFor('dark'), 'multilab-dark');
    await page.click('#theme-btn');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light');
    await setEditorSample('c', cSample);
    await waitForEditorText('C Student');
    await page.waitForFunction(expected => {
      const leaf = [...document.querySelectorAll('#monaco .view-lines span')]
        .find(span => !span.querySelector('span') && span.textContent.trim() === 'int');
      return leaf && getComputedStyle(leaf).color === expected;
    }, lightTokenColor('keyword'), { timeout: 5000 });
    const lightTokens = await cTokenSnapshot();
    assertCTokens(lightTokens, EDITOR_LIGHT_RULES, EDITOR_LIGHT_COLORS, 'light C');
    await screenshot('editor-light.png');

    await createSystemVerilogModel(verilogSample);
    await waitForVerilogColors({
      variable: lightTokenColor('identifier'),
      operator: lightTokenColor('delimiter'),
      keyword: lightTokenColor('keyword'),
    });
    assertVerilogTokens(await verilogTokenSnapshot(), EDITOR_LIGHT_RULES, 'light SystemVerilog');
    await screenshot('editor-verilog-light.png');
    await restoreOriginalModel();
    await page.waitForFunction(expected => {
      const leaf = [...document.querySelectorAll('#monaco .view-lines span')]
        .find(span => !span.querySelector('span') && span.textContent.trim() === 'int');
      return leaf && getComputedStyle(leaf).color === expected;
    }, lightTokenColor('keyword'), { timeout: 5000 });

    await page.click('#theme-btn');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');
    await setEditorSample('c', cSample);
    await waitForEditorText('C Student');
    await page.waitForFunction(expected => {
      const leaf = [...document.querySelectorAll('#monaco .view-lines span')]
        .find(span => !span.querySelector('span') && span.textContent.trim() === 'int');
      return leaf && getComputedStyle(leaf).color === expected;
    }, darkTokenColor('keyword'), { timeout: 5000 });
    const darkTokens = await cTokenSnapshot();
    assertCTokens(darkTokens, EDITOR_DARK_RULES, EDITOR_DARK_COLORS, 'dark C');
    await screenshot('editor-dark.png');

    await createSystemVerilogModel(verilogSample);
    await waitForVerilogColors({
      variable: darkTokenColor('identifier'),
      operator: darkTokenColor('delimiter'),
      keyword: darkTokenColor('keyword'),
    });
    assertVerilogTokens(await verilogTokenSnapshot(), EDITOR_DARK_RULES, 'dark SystemVerilog');
    await screenshot('editor-verilog-dark.png');
    await restoreOriginalModel();
    await page.waitForFunction(expected => {
      const leaf = [...document.querySelectorAll('#monaco .view-lines span')]
        .find(span => !span.querySelector('span') && span.textContent.trim() === 'int');
      return leaf && getComputedStyle(leaf).color === expected;
    }, darkTokenColor('keyword'), { timeout: 5000 });

    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await toggle('preview').count(), 0);

    await toggle('editor').click();
    assert.equal(await page.locator('#editor-column').isVisible(), false);
    assert.equal(await toggle('editor').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    await toggle('terminal').click();
    assert.equal(await page.locator('#terminal-wrap').isVisible(), false);
    assert.equal(await page.locator('#drag-h').isVisible(), false);
    assert.equal(await toggle('terminal').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);

    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    assert.deepEqual(await kinds(), ['tutorial', 'preview']);
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'true');

    await toggle('preview').click();
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'false');
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    assert.equal(await toggle('editor').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#editor-column').isVisible(), false);
    assert.equal(await toggle('terminal').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#terminal-wrap').isVisible(), false);

    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    await page.waitForTimeout(250);
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);

    await toggle('preview').click();
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), true);
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const autoShownSrcdoc = await page.locator('#pane-web-preview iframe').getAttribute('srcdoc');
    assert.ok(autoShownSrcdoc.includes('/api/tutorials/c-debug-lab/preview/01-pipeline/'), 'show panel loads static preview without Preview click');

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyPanelLayout } = await import('/js/panel-layout.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
      applyPanelLayout();
    });
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    assert.deepEqual(await kinds(), ['tutorial', 'preview']);
    assert.equal(await toggle('tutorial').getAttribute('aria-pressed'), 'true');
    assert.equal(await toggle('preview').getAttribute('aria-pressed'), 'true');
  });

  await test('无预览源步骤忽略残留预览偏好，不显示空预览面板也不丢失预览按钮', async () => {
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyPanelLayout } = await import('/js/panel-layout.js');
      state.panelVisibility = { ...state.panelVisibility, preview: true };
      state.previewForcedOpen = false;
      window.__mlTestState = state;
      localStorage.setItem('ml-panel-prefs:c-debug-lab', JSON.stringify({
        visibility: { preview: true },
        topology: '(tutorial | ((editor | preview) - terminal))',
        sizes: {},
      }));
      applyPanelLayout();
    });
    await page.locator('#step-dots .step-dot[title*="第 6 步"]').click();
    await page.waitForFunction(() => {
      const state = window.__mlTestState;
      return Boolean(state && state.stepLoading === false
        && state.currentTutorial?.steps?.[state.currentStep]?.id === '06-test-only');
    }, null, { timeout: 15000 });
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);
    assert.equal(await page.locator('#preview-btn').isVisible(), false);
    assert.equal(await page.locator('#panel-toggles [data-panel-toggle="preview"]').count(), 0);

    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => {
      const state = window.__mlTestState;
      return Boolean(state && state.stepLoading === false
        && state.currentTutorial?.steps?.[state.currentStep]?.id === '01-pipeline');
    }, null, { timeout: 15000 });
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), true);
    assert.equal(await page.locator('#preview-btn').isVisible(), true);
    const previewToggle = page.locator('#panel-toggles [data-panel-toggle="preview"]');
    assert.equal(await previewToggle.count(), 1);
    assert.equal(await previewToggle.getAttribute('aria-pressed'), 'true');

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyPanelLayout } = await import('/js/panel-layout.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
      applyPanelLayout();
    });
  });

  await test('进度浮层显示步骤进度并说明 .mlab-save 备份', async () => {
    await page.click('#save-menu-trigger');
    await page.waitForSelector('#save-menu.open');
    await page.waitForSelector('#save-progress-summary .save-progress-step');
    assert.equal(await page.locator('#save-progress-summary .save-progress-step').count(), 6);
    const progressStatus = await page.evaluate(() => {
      const currentRow = document.querySelector('#save-progress-summary .save-progress-step.current');
      const currentBadge = document.querySelector('#save-progress-summary .save-progress-step-current');
      const rowStyle = currentRow ? getComputedStyle(currentRow) : null;
      const badgeStyle = currentBadge ? getComputedStyle(currentBadge) : null;
      return {
        currentRows: document.querySelectorAll('#save-progress-summary .save-progress-step.current').length,
        currentBadges: [...document.querySelectorAll('#save-progress-summary .save-progress-step-current')].map(el => el.textContent.trim()),
        statuses: [...document.querySelectorAll('#save-progress-summary .save-progress-step-status')].map(el => el.textContent.trim()),
        currentRowRadius: rowStyle?.borderRadius || '',
        currentBadgeRadius: badgeStyle?.borderRadius || '',
      };
    });
    assert.equal(progressStatus.currentRows, 1);
    assert.deepEqual(progressStatus.currentBadges, ['当前步骤']);
    assert.equal(progressStatus.currentRowRadius, '6px');
    assert.equal(progressStatus.currentBadgeRadius, '6px');
    assert.equal(progressStatus.statuses.length, 6);
    const allowedStepStatuses = new Set(['未开始', '已查看', '进行中', '已完成', '已重锁']);
    for (const label of progressStatus.statuses) assert.ok(allowedStepStatuses.has(label), label);
    const summaryText = await page.locator('#save-progress-summary').innerText();
    assert.ok(summaryText.includes('教程进度'));
    assert.ok(summaryText.includes('个步骤已完成'));
    const popoverText = await page.locator('#save-popover').innerText();
    assert.ok(popoverText.includes('备份与恢复'));
    assert.ok(popoverText.includes('.mlab-save'));
    assert.ok(popoverText.includes('只属于当前教程包'));
    assert.ok(popoverText.includes('不能跨教程包'));
    assert.ok(popoverText.includes('导出进度 (.mlab-save)'));
    assert.ok(popoverText.includes('导入进度 (.mlab-save)'));
    assert.ok(popoverText.includes('重置进度'));
    assert.ok(popoverText.includes('清除当前教程进度'));
    assert.ok(popoverText.includes('删除当前教程包的全部存档与完成记录'));
    assert.ok(popoverText.includes('删除本教程所有步骤存档并重新开始'));
    assert.equal(await page.locator('#clear-progress-btn').isEnabled(), true);
    assert.equal(await page.locator('#clear-progress-btn > svg').count(), 1);
    const stepListScroll = await page.locator('.save-progress-steps').evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    assert.ok(stepListScroll.scrollHeight <= stepListScroll.clientHeight + 1);
    await screenshot('progress.png');
    await page.locator('#save-progress-summary .save-progress-step[data-step-index="3"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    await page.waitForFunction(() => !document.getElementById('save-menu').classList.contains('open'));
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
  });

  await test('环境浮层只显示环境和教程包，日志独立在日志浮层', async () => {
    await page.click('#diag-btn');
    await page.waitForSelector('#env-menu.open');
    await page.waitForSelector('#pane-diagnostics .diag-block');
    const paneText = (await page.locator('#pane-diagnostics').innerText()).toLowerCase();
    assert.ok(paneText.includes('当前实验机'));
    assert.ok(paneText.includes('教程包'));
    assert.ok(paneText.includes('在本机运行'));
    assert.ok(paneText.includes('工作区目录'));
    assert.equal(await page.locator('#diag-local').count(), 1);
    assert.equal(await page.locator('#diag-local').evaluate(el => el.open), false);
    assert.ok((await page.locator('#local-connect').textContent()).includes('本机运行中'));
    assert.equal(await page.locator('#local-connect').isDisabled(), true);
    assert.equal(await page.locator('#local-exit').count(), 1);
    assert.ok((await page.locator('#local-exit').textContent()).includes('退出本机'));
    assert.ok(paneText.includes('.multilab/workspace'));
    assert.ok(!paneText.includes('/home/student/workspace'));
    const diagCopy = await page.evaluate(() => ({
      paneSelectable: getComputedStyle(document.getElementById('pane-diagnostics')).userSelect,
      buttonSelectable: getComputedStyle(document.querySelector('#pane-diagnostics .copy-inline-btn')).userSelect,
      values: [...document.querySelectorAll('#pane-diagnostics .copy-inline-btn')]
        .map(btn => btn.dataset.copyValue || ''),
    }));
    assert.equal(diagCopy.paneSelectable, 'none');
    assert.equal(diagCopy.buttonSelectable, 'none');
    assert.ok(diagCopy.values.some(value => value.includes('.multilab/workspace')));
    assert.ok(diagCopy.values.some(value => value.includes('tutorials')));
    await page.evaluate(() => {
      window.__copiedDiagPath = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedDiagPath = text; } },
      });
    });
    await page.locator('#pane-diagnostics .copy-inline-btn').first().click();
    await page.waitForFunction(() => window.__copiedDiagPath !== null);
    assert.ok(diagCopy.values.includes(await page.evaluate(() => window.__copiedDiagPath)));
    const diagSelectable = await page.evaluate(() => {
      const pane = document.getElementById('pane-diagnostics');
      const probe = document.createElement('div');
      probe.id = 'diag-select-probe';
      probe.innerHTML = '<div class="state-card"><span class="state-title">错误</span><code class="state-detail">boom</code></div><code class="diag-digest">abc123</code>';
      pane.appendChild(probe);
      return {
        card: getComputedStyle(probe.querySelector('.state-card')).userSelect,
        title: getComputedStyle(probe.querySelector('.state-title')).userSelect,
        detail: getComputedStyle(probe.querySelector('.state-detail')).userSelect,
        digest: getComputedStyle(probe.querySelector('.diag-digest')).userSelect,
      };
    });
    assert.equal(diagSelectable.card, 'none');
    assert.equal(diagSelectable.title, 'none');
    assert.equal(diagSelectable.detail, 'text');
    assert.equal(diagSelectable.digest, 'text');
    await page.locator('#diag-select-probe .diag-digest').click();
    await page.keyboard.press('Control+a');
    const diagDigestSelection = await page.evaluate(() => {
      const selection = getSelection();
      const digest = document.querySelector('#diag-select-probe .diag-digest');
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      return {
        text: selection?.toString() || '',
        inside: Boolean(range && digest.contains(range.commonAncestorContainer)),
      };
    });
    assert.deepEqual(diagDigestSelection, { text: 'abc123', inside: true });
    await page.evaluate(() => document.getElementById('diag-select-probe')?.remove());
    const diagBlocks = await page.locator('#pane-diagnostics .diag-block').evaluateAll(blocks =>
      blocks.map(block => block.innerText));
    assert.equal(diagBlocks.length, 2);
    assert.ok(diagBlocks[0].includes('当前实验机'));
    assert.ok(diagBlocks[0].includes('运行位置'));
    assert.ok(diagBlocks[0].includes('工作区目录'));
    assert.equal(diagBlocks[0].includes('工具与包'), false);
    assert.equal(diagBlocks[0].includes('平台与能力'), false);
    assert.ok(diagBlocks[1].includes('教程包'));
    assert.ok(diagBlocks[1].includes('运行要求'));
    assert.ok(diagBlocks[1].includes('工具与包'));
    assert.ok(diagBlocks[1].includes('平台与能力'));
    assert.ok(paneText.includes('教程目录中的教程包'));
    assert.ok(paneText.includes('教程目录'));
    assert.ok(paneText.includes('tutorials'));
    assert.ok(paneText.includes('gcc'));
    assert.ok(paneText.includes('gdb'));
    assert.ok(paneText.includes('需要 ≥13'));
    assert.ok(paneText.includes('满足'));
    assert.ok(!paneText.includes('make'));
    const compatRows = await page.locator('#pane-diagnostics .diag-compat-row').evaluateAll(rows =>
      rows.map(row => ({
        name: row.querySelector('.diag-compat-name')?.textContent?.trim() || '',
        value: row.querySelector('.diag-compat-value')?.textContent?.trim() || '',
        state: row.querySelector('.diag-tool-state')?.textContent?.trim() || '',
        stateClass: row.querySelector('.diag-tool-state')?.className || '',
      })));
    assert.deepEqual(compatRows.map(row => row.name), ['平台', '能力']);
    assert.equal(compatRows[0].value, 'linux');
    assert.equal(compatRows[0].state, '满足');
    assert.ok(compatRows[0].stateClass.includes('ok'));
    assert.equal(compatRows[1].value, 'tty、compile、debug、signals');
    assert.equal(compatRows[1].state, '满足');
    assert.ok(compatRows[1].stateClass.includes('ok'));
    assert.equal(await page.locator('#pane-diagnostics .diag-chips').count(), 0);
    const paneStaleText = paneText.replace(/ipykernel/g, '');
    for (const stale of ['fingerprint', 'port map', 'preferred', 'candidate', '信任', 'kernel', 'docker']) {
      assert.ok(!paneStaleText.includes(stale), stale);
    }
    assert.equal(await page.locator('#host-drawer #pane-logs').count(), 0);
    assert.equal(await page.locator('#host-drawer').innerText().then(text => text.includes('会话日志会显示在这里')), false);
    assert.equal(await page.locator('#trust-btn').count(), 0);
    assert.equal(await page.locator('#reconnect-btn').isVisible(), false);
    await page.waitForSelector('#diag-ssh');
    assert.equal(await page.locator('#diag-ssh').evaluate(el => el.open), false);
    await screenshot('diagnostics.png');

    await page.click('#diag-ssh summary');
    await page.waitForSelector('#ssh-form', { state: 'visible' });
    for (const id of ['#ssh-host', '#ssh-port', '#ssh-user', '#ssh-password']) {
      assert.equal(await page.locator(id).count(), 1, id);
    }
    assert.equal(await page.locator('#ssh-key').count(), 0);
    assert.equal(await page.locator('#ssh-agent').count(), 0);
    await screenshot('diagnostics-ssh.png');

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { renderReconnectButton } = await import('/js/runtime-info.js');
      state.sshConnection = { connected: true };
      renderReconnectButton();
    });
    assert.equal(await page.locator('#reconnect-btn').isVisible(), true);
    assert.equal(await page.locator('#reconnect-btn').isEnabled(), true);

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { renderReconnectButton } = await import('/js/runtime-info.js');
      state.sshConnection = null;
      state.reconnectNeeded = true;
      renderReconnectButton();
    });
    assert.equal(await page.locator('#reconnect-btn').isVisible(), true);

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { renderReconnectButton } = await import('/js/runtime-info.js');
      state.reconnectNeeded = false;
      renderReconnectButton();
    });
    assert.equal(await page.locator('#reconnect-btn').isVisible(), false);

    await page.click('#diag-btn');
    await page.waitForFunction(() => !document.getElementById('env-menu').classList.contains('open'));
    assert.equal(await page.locator('#host-drawer').isVisible(), false);
  });

  await test('日志浮层与进度、环境浮层共用统一外壳', async () => {
    await page.click('#logs-btn');
    await page.waitForSelector('#logs-menu.open');
    assert.equal(await page.locator('#logs-popover #pane-logs').count(), 1);
    assert.equal(await page.locator('#logs-popover #pane-diagnostics').count(), 0);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.getElementById('pane-logs')).userSelect),
      'text'
    );
    const styles = await page.evaluate(() => {
      const probe = (selector) => {
        const cs = getComputedStyle(document.querySelector(selector));
        return {
          background: cs.backgroundColor,
          borderColor: cs.borderColor,
          borderRadius: cs.borderRadius,
          boxShadow: cs.boxShadow,
          animationName: cs.animationName,
        };
      };
      return {
        logs: probe('#logs-popover'),
        env: probe('#host-drawer'),
        progress: probe('#save-menu .menu-pop'),
      };
    });
    assert.deepEqual(styles.logs, styles.progress);
    assert.deepEqual(styles.logs, styles.env);
    await screenshot('logs.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('logs-menu').classList.contains('open'));
    assert.equal(await page.locator('#logs-popover').isVisible(), false);
  });

  await test('点击预览区域可关闭进度和日志浮层', async () => {
    const frameBox = await page.locator('#pane-web-preview iframe').boundingBox();
    assert.ok(frameBox);
    const x = frameBox.x + frameBox.width / 2;
    const y = frameBox.y + frameBox.height / 2;
    for (const [trigger, menu] of [
      ['#save-menu-trigger', '#save-menu'],
      ['#logs-btn', '#logs-menu'],
    ]) {
      await page.click(trigger);
      await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('open'), menu);
      const hit = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.id || '', [x, y]);
      assert.equal(hit, 'menu-backdrop');
      await page.mouse.click(x, y);
      await page.waitForFunction((sel) => !document.querySelector(sel)?.classList.contains('open'), menu);
    }
  });

  await test('日志浮层限制最大高度并支持滚动', async () => {
    await page.click('#logs-btn');
    await page.waitForSelector('#logs-menu.open');
    await page.evaluate(async () => {
      const { appendSessionLog } = await import('/js/session-log.js');
      for (let i = 0; i < 80; i += 1) {
        appendSessionLog(`long log line ${i} ${'x'.repeat(120)}`);
      }
    });
    const metrics = await page.locator('#logs-popover .pop-scroll').evaluate(el => {
      const cs = getComputedStyle(el);
      return {
        overflowY: cs.overflowY,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
      };
    });
    assert.equal(metrics.overflowY, 'auto');
    assert.ok(metrics.clientHeight <= 560);
    assert.ok(metrics.scrollHeight > metrics.clientHeight);
    const scrolled = await page.locator('#logs-popover .pop-scroll').evaluate(el => {
      el.scrollTop = 200;
      return el.scrollTop;
    });
    assert.ok(scrolled > 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('logs-menu').classList.contains('open'));
  });

  await test('主题按钮可以在明暗主题间切换', async () => {
    const previewFrame = page.frames().find(frame => frame !== page.mainFrame());
    assert.ok(previewFrame, 'preview iframe frame');
    const tutorialColors = () => page.evaluate(() => {
      const content = document.getElementById('tutorial-content');
      const card = content.querySelector('.md-card');
      const callout = content.querySelector('.md-callout');
      return {
        text: getComputedStyle(content).color,
        cardBg: getComputedStyle(card).backgroundColor,
        cardBorder: getComputedStyle(card).borderColor,
        calloutBg: getComputedStyle(callout).backgroundColor,
      };
    });
    const tutorialBefore = await tutorialColors();
    const bgBefore = await previewFrame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const previewColorBefore = await previewFrame.evaluate(() => getComputedStyle(document.body).color);
    const before = await page.locator('html').getAttribute('data-theme');
    await page.click('#theme-btn');
    const after = await page.locator('html').getAttribute('data-theme');
    assert.notEqual(after, before);
    await previewFrame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      after
    );
    const bgAfter = await previewFrame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const previewColorAfter = await previewFrame.evaluate(() => getComputedStyle(document.body).color);
    assert.notEqual(bgAfter, bgBefore);
    assert.notEqual(previewColorAfter, previewColorBefore);
    const tutorialAfter = await tutorialColors();
    assert.notEqual(tutorialAfter.text, tutorialBefore.text);
    assert.notEqual(tutorialAfter.cardBg, tutorialBefore.cardBg);
    assert.notEqual(tutorialAfter.cardBorder, tutorialBefore.cardBorder);
    assert.notEqual(tutorialAfter.calloutBg, tutorialBefore.calloutBg);
    await screenshot('home-light.png');
    await page.click('#theme-btn');
    assert.equal(await page.locator('html').getAttribute('data-theme'), before);
    await previewFrame.waitForFunction(
      theme => document.getElementById('multilab-preview-theme')?.textContent.includes(`color-scheme: ${theme}`),
      before
    );
    const bgRestored = await previewFrame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(bgRestored, bgBefore);
    assert.deepEqual(await tutorialColors(), tutorialBefore);
  });

  await test('步骤栏进度区位于上一步下一步之间且按钮位置稳定', async () => {
    const prev = page.locator('#prev-step');
    const next = page.locator('#next-step');
    const dots = page.locator('#step-dots');
    const stepNow = page.locator('#step-now');
    const boxes = async () => ({
      prev: await prev.boundingBox(),
      dots: await dots.boundingBox(),
      next: await next.boundingBox(),
      now: await stepNow.boundingBox(),
    });
    const initial = await boxes();
    assert.ok(initial.prev.x + initial.prev.width < initial.dots.x);
    assert.ok(initial.dots.x + initial.dots.width <= initial.next.x);
    assert.ok(initial.next.x + initial.next.width < initial.now.x);
    assert.equal(await page.locator('#step-dots .step-dots-ellipsis').count(), 0);
    assert.equal(await page.locator('#step-dots .step-dot').count(), 6);
    const railStatus = await page.evaluate(() => {
      const dots = [...document.querySelectorAll('#step-dots .step-dot')];
      const marker = document.querySelector('#step-dots .step-dots-current');
      const markerStyle = marker ? getComputedStyle(marker) : null;
      const box = el => {
        const style = getComputedStyle(el, '::before');
        return `${style.width}x${style.height}`;
      };
      return {
        labels: dots.map(dot => dot.getAttribute('aria-label')),
        titles: dots.map(dot => dot.title),
        statuses: dots.map(dot => dot.dataset.status),
        segmentSizes: [...new Set(dots.slice(0, 5).map(box))],
        markerSize: markerStyle ? `${markerStyle.width}x${markerStyle.height}` : '',
      };
    });
    assert.deepEqual(railStatus.labels, railStatus.titles);
    for (const status of ['已完成', '进行中', '未开始']) {
      assert.ok(railStatus.labels.some(label => label.includes(status)), status);
    }
    assert.deepEqual(railStatus.segmentSizes, ['11pxx4px']);
    assert.equal(railStatus.markerSize, '15pxx8px');

    const nextPoint = {
      x: initial.next.x + initial.next.width / 2,
      y: initial.next.y + initial.next.height / 2,
    };
    await page.mouse.click(nextPoint.x, nextPoint.y);
    await page.waitForFunction(() => {
      const now = document.querySelector('#step-now b')?.textContent?.trim();
      return now === '2 / 6' && !document.getElementById('next-step').disabled;
    });
    await page.waitForFunction(() => {
      const state = window.__mlTestState;
      return Boolean(state && state.stepLoading === false
        && state.currentTutorial?.steps?.[state.currentStep]?.id === '02-first-program');
    }, null, { timeout: 15000 });
    const afterNext = await boxes();
    for (const key of ['prev', 'dots', 'next']) {
      assert.equal(afterNext[key].x, initial[key].x, `${key} x`);
      assert.equal(afterNext[key].y, initial[key].y, `${key} y`);
      assert.equal(afterNext[key].width, initial[key].width, `${key} width`);
      assert.equal(afterNext[key].height, initial[key].height, `${key} height`);
    }
    const currentDoing = await page.evaluate(() => {
      const marker = document.querySelector('#step-dots .step-dots-current');
      const markerStyle = getComputedStyle(marker);
      const coreStyle = getComputedStyle(marker, '::before');
      const probe = document.createElement('span');
      probe.style.color = 'var(--rail-idle)';
      document.body.append(probe);
      const idleBackground = getComputedStyle(probe).color;
      probe.remove();
      return {
        className: marker.className,
        size: `${markerStyle.width}x${markerStyle.height}`,
        background: markerStyle.backgroundColor,
        coreSize: `${coreStyle.width}x${coreStyle.height}`,
        coreBackground: coreStyle.backgroundColor,
        idleBackground,
      };
    });
    assert.ok(currentDoing.className.split(/\s+/).includes('doing'));
    assert.equal(currentDoing.size, '15pxx8px');
    assert.equal(currentDoing.coreSize, '11pxx4px');
    assert.equal(currentDoing.coreBackground, currentDoing.idleBackground);
    assert.notEqual(currentDoing.background, currentDoing.coreBackground);
    await screenshot('step-rail-doing.png');

    const prevPoint = {
      x: initial.prev.x + initial.prev.width / 2,
      y: initial.prev.y + initial.prev.height / 2,
    };
    await page.mouse.click(prevPoint.x, prevPoint.y);
    await page.waitForFunction(() => {
      const now = document.querySelector('#step-now b')?.textContent?.trim();
      return now === '1 / 6' && document.getElementById('next-step').disabled === false;
    });
    await page.waitForFunction(() => {
      const state = window.__mlTestState;
      return Boolean(state && state.stepLoading === false
        && state.currentTutorial?.steps?.[state.currentStep]?.id === '01-pipeline');
    }, null, { timeout: 15000 });
    const afterPrev = await boxes();
    for (const key of ['prev', 'dots', 'next']) {
      assert.equal(afterPrev[key].x, initial[key].x, `${key} x`);
      assert.equal(afterPrev[key].y, initial[key].y, `${key} y`);
    }
    const nonCurrentDoing = await page.evaluate(() => {
      const dot = document.querySelector('#step-dots .step-dot[data-step-index="1"]');
      const style = getComputedStyle(dot, '::before');
      const probe = document.createElement('span');
      probe.style.color = 'var(--rail-idle)';
      document.body.append(probe);
      const idleBackground = getComputedStyle(probe).color;
      probe.remove();
      return {
        status: dot?.dataset.status || '',
        current: Boolean(dot?.classList.contains('current')),
        size: `${style.width}x${style.height}`,
        background: style.backgroundColor,
        idleBackground,
      };
    });
    assert.equal(nonCurrentDoing.status, 'doing');
    assert.equal(nonCurrentDoing.current, false);
    assert.equal(nonCurrentDoing.size, '11pxx4px');
    assert.equal(nonCurrentDoing.background, nonCurrentDoing.idleBackground);
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
  });

  await test('进度轨道可用滚轮切换可见范围并跳到任意步骤', async () => {
    const manyId = 'zz-many-steps-ui-test';
    const manyDir = path.join(TUTORIALS_DIR, manyId);
    await fs.rm(manyDir, { recursive: true, force: true });
    try {
      const steps = [];
      for (let i = 1; i <= 12; i += 1) {
        const id = `step-${String(i).padStart(2, '0')}`;
        const stepDir = path.join(manyDir, 'steps', id);
        await fs.mkdir(path.join(stepDir, 'files'), { recursive: true });
        if (i > 1) await fs.mkdir(path.join(stepDir, 'commands'), { recursive: true });
        await fs.writeFile(path.join(stepDir, 'instructions.md'), `# Step ${i}\n`);
        if (i === 1) {
          steps.push({ id, title: `第 ${i} 步`, inherit_mode: 'template', needs_edit: false, panels: ['tutorial'], commands: [] });
        } else {
          await fs.writeFile(path.join(stepDir, 'files', 'note.txt'), `step ${i}\n`);
          await fs.writeFile(path.join(stepDir, 'commands', 'test.sh'), '#!/bin/bash\nexit 0\n');
          steps.push({
            id,
            title: `第 ${i} 步`,
            inherit_mode: 'template',
            entry_file: 'note.txt',
            commands: [{ id: 'test', type: 'test', label: '检查', script: `steps/${id}/commands/test.sh`, terminal: 'captured' }],
          });
        }
      }
      await fs.writeFile(path.join(manyDir, 'multilab.json'), JSON.stringify({
        schema_version: 1,
        id: manyId,
        version: '1.0.0',
        title: 'Many steps fixture',
        description: 'fixture',
        language: 'text',
        default_panels: ['tutorial', 'editor'],
        steps,
      }, null, 2) + '\n');

      await page.click('#tutorial-picker-btn');
      await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await page.fill('#tutorial-picker-search', manyId);
      const row = page.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${manyId}"]`);
      await row.waitFor({ timeout: 5000 });
      await row.click();
      await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 12', null, { timeout: 15000 });
      await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
      await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 12', null, { timeout: 15000 });
      await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
      await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 12', null, { timeout: 15000 });

      const dots = page.locator('#step-dots');
      const box = await dots.boundingBox();
      await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2);
      await page.mouse.wheel(0, 120);
      await page.waitForFunction(() => document.getElementById('step-dots').scrollLeft > 0);
      await page.locator('#step-dots .step-dot[title*="第 9 步"]').click();
      await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '9 / 12', null, { timeout: 15000 });
      await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
      await page.waitForFunction(() => {
        const now = document.querySelector('#step-now b')?.textContent?.trim();
        return now === '1 / 12' && document.getElementById('step-dots').scrollLeft === 0;
      }, null, { timeout: 15000 });
    } finally {
      await page.click('#tutorial-picker-btn');
      await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await page.fill('#tutorial-picker-search', 'c-debug-lab');
      const back = page.locator('#tutorial-picker-list .tutorial-picker-item[data-key="c-debug-lab"]');
      await back.waitFor({ timeout: 5000 });
      await back.click();
      await page.waitForFunction(() => (
        (document.getElementById('tutorial-picker-label')?.textContent || '').includes('C 语言实验')
      ), null, { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6', null, { timeout: 15000 });
      await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
      await fs.rm(manyDir, { recursive: true, force: true });
    }
  });

  await test('底栏命令有主次层级且中断按钮按需显示', async () => {
    const classes = async (selector) => (await page.locator(selector).getAttribute('class') || '').split(/\s+/);
    assert.ok((await classes('#run-btn')).includes('primary'));
    assert.ok((await classes('#test-btn')).includes('secondary'));
    assert.ok((await classes('#preview-btn')).includes('ghost'));
    assert.ok((await classes('#revert-btn')).includes('subtle'));
    assert.ok((await classes('#solution-btn')).includes('subtle'));
    assert.equal(await page.locator('#preview-btn').isVisible(), true);
    assert.equal(await page.locator('#run-btn').isVisible(), false);
    assert.equal(await page.locator('#test-btn').isVisible(), false);
    assert.equal(await page.locator('#revert-btn').isVisible(), false);
    assert.equal(await page.locator('#solution-btn').isVisible(), false);
    assert.equal(await page.locator('#step-cmds-sep').isVisible(), false);
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);

    // Short commands finish before the reveal delay and never flash the button.
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = true;
      applyStepCommands();
    });
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = false;
      applyStepCommands();
    });
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);

    // Long-running commands reveal it after the delay.
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = true;
      applyStepCommands();
    });
    await page.waitForSelector('#interrupt-btn', { state: 'visible', timeout: 2000 });
    assert.equal(await page.locator('#interrupt-btn').isEnabled(), true);

    // Entering the post-prompt sync phase hides it immediately even though the
    // runtime remains busy (Run/Test stay gated).
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = false;
      state.shellBusy = true;
      state.shellPhase = 'syncing';
      applyStepCommands();
    });
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.shellBusy = false;
      state.shellPhase = null;
      applyStepCommands();
    });
    assert.equal(await page.locator('#interrupt-btn').isVisible(), false);
  });

  await test('底栏按钮 tooltip 随禁用原因和步骤状态更新', async () => {
    const tooltip = async (id) => {
      const title = await page.locator(`#${id}`).getAttribute('title');
      const aria = await page.locator(`#${id}`).getAttribute('aria-label');
      assert.equal(aria, title, `${id} aria-label should match title`);
      return title;
    };
    assert.equal(await tooltip('preview-btn'), '重新加载当前步骤的静态预览页面');
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    await page.waitForFunction(() => (
      document.getElementById('editor-column')?.dataset.accessReason === 'locked'
      && document.getElementById('terminal-wrap')?.dataset.accessReason === 'locked'
    ), null, { timeout: 15000 });
    assert.equal(await page.locator('.panel-access-notice').count(), 0);
    assert.equal(await page.locator('#editor-access-notice, #terminal-access-notice').count(), 0);
    assert.equal(await page.locator('#terminal-access-hint').count(), 0);
    const lockedEditorLabel = await page.locator('#editor-column').getAttribute('title');
    const lockedTerminalLabel = await page.locator('#terminal-wrap').getAttribute('title');
    assert.ok(lockedEditorLabel.includes('前面的步骤还没检查通过'));
    assert.ok(lockedTerminalLabel.includes('前面的步骤还没检查通过'));
    assert.equal(await page.locator('#editor-column').getAttribute('aria-label'), lockedEditorLabel);
    assert.equal(await page.locator('#terminal-wrap').getAttribute('aria-label'), lockedTerminalLabel);
    assert.equal(await page.locator('#env-runtime-dot').count(), 0);
    assert.equal(await page.locator('#diag-btn').evaluate(el => el.classList.contains('is-offline')), false);
    assert.equal(await page.locator('#diag-btn').getAttribute('data-runtime-state'), 'ready');
    for (const [id, action] of [
      ['run-btn', '运行'],
      ['test-btn', '检查'],
      ['preview-btn', '预览'],
      ['revert-btn', '重做'],
    ]) {
      assert.equal(await page.locator(`#${id}`).isVisible(), true, `${id} stays visible`);
      assert.equal(await page.locator(`#${id}`).isEnabled(), false, id);
      assert.equal(await page.locator(`#${id}`).getAttribute('aria-disabled'), null);
      assert.equal(await tooltip(id), `前面的步骤还没检查通过，当前步骤尚未解锁，暂时不能${action}`);
    }
    await screenshot('locked-step.png');
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.currentStepAccess = { ...state.currentStepAccess, has_solution: true };
      applyStepCommands();
    });
    assert.equal(await page.locator('#solution-btn').isVisible(), true);
    assert.equal(await tooltip('solution-btn'), '前面的步骤还没检查通过，当前步骤尚未解锁，暂时不能使用答案');
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.currentStepAccess = { ...state.currentStepAccess, has_solution: false };
      applyStepCommands();
    });
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.waitForFunction(() => (
      document.getElementById('editor-column')?.dataset.accessReason === ''
      && document.getElementById('terminal-wrap')?.dataset.accessReason === ''
    ), null, { timeout: 15000 });
    await page.waitForSelector('#revert-btn', { state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('#run-btn').isEnabled(), true);
    assert.equal(await tooltip('run-btn'), '运行当前步骤的代码 (Ctrl+Enter)');
    assert.equal(await tooltip('test-btn'), '运行当前步骤的检查，确认是否通过');
    assert.equal(await tooltip('revert-btn'), '重做当前步骤，重新生成初始存档，当前编辑会丢失');

    // Short busy pulses do not flicker the command buttons or busy tooltips.
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.currentStepAccess = { ...state.currentStepAccess, has_solution: true };
      state.commandBusy = true;
      applyStepCommands();
    });
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#test-btn').isEnabled(), true);
    assert.equal(await tooltip('test-btn'), '运行当前步骤的检查，确认是否通过');
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = false;
      applyStepCommands();
    });
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#test-btn').isEnabled(), true);
    assert.equal(await tooltip('test-btn'), '运行当前步骤的检查，确认是否通过');

    // Long-running commands still switch the buttons to the busy UI after the delay.
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = true;
      applyStepCommands();
    });
    await page.waitForFunction(() => document.getElementById('test-btn')?.disabled === true, null, { timeout: 2000 });
    assert.equal(await tooltip('test-btn'), '命令正在运行，请等待完成后再检查');
    assert.equal(await tooltip('revert-btn'), '命令正在运行，请等待完成后再重做');
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.commandBusy = false;
      applyStepCommands();
    });
    assert.equal(await tooltip('solution-btn'), '用答案覆盖当前步骤的存档，不会自动标记为已完成');
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { applyStepCommands } = await import('/js/panel-layout.js');
      state.currentStepAccess = { ...state.currentStepAccess, has_solution: false };
      applyStepCommands();
    });
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
  });

  await test('切换步骤不会残留上一步预览内容并收起文件树', async () => {
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);
    const paneText = await page.locator('#pane-web-preview').innerText();
    assert.ok(paneText.includes('预览内容会显示在这里'));
    assert.ok(!paneText.includes('C 编译管线'));
    assert.equal(await page.locator('#preview-btn').isVisible(), true);
    assert.equal(await page.locator('#step-cmds-sep').isVisible(), true);
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    await page.click('#tab-show-tree-btn');
    assert.equal(await page.locator('#file-tree-panel').isVisible(), true);
    assert.equal((await page.locator('#file-tree-panel .panel-header').innerText()).trim(), '文件');
    const treeStyle = await page.evaluate(() => {
      const dir = document.querySelector('#file-tree-panel .file-tree-item.dir');
      if (!dir) return null;
      const depth = dir.style.getPropertyValue('--depth');
      const file = [...document.querySelectorAll('#file-tree-panel .file-tree-item.file')]
        .find(el => el.style.getPropertyValue('--depth') === depth);
      if (!file) return null;
      const dirBefore = getComputedStyle(dir, '::before');
      const fileBefore = getComputedStyle(file, '::before');
      const dirLabel = dir.querySelector('.file-tree-name')?.getBoundingClientRect();
      const fileLabel = file.querySelector('.file-tree-name')?.getBoundingClientRect();
      return {
        dirIcons: dir.querySelectorAll('.tab-icon').length,
        fileIcons: file.querySelectorAll('.tab-icon').length,
        dirChevronWidth: dirBefore.width,
        fileBeforeContent: fileBefore.content,
        labelDelta: dirLabel && fileLabel ? Math.abs(dirLabel.left - fileLabel.left) : null,
      };
    });
    assert.ok(treeStyle, 'step 4 file tree should contain both a directory and a file');
    assert.equal(treeStyle.dirIcons, 0);
    assert.equal(treeStyle.fileIcons, 1);
    assert.equal(treeStyle.dirChevronWidth, '13px');
    assert.ok(treeStyle.fileBeforeContent === 'none' || treeStyle.fileBeforeContent === 'normal');
    assert.ok(treeStyle.labelDelta !== null && treeStyle.labelDelta < 1);
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    assert.equal(await page.locator('#preview-btn').isVisible(), false);
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    assert.equal(await page.locator('#preview-btn').isVisible(), true);
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
  });

  await test('切换步骤时教程面板回到顶部且同一步重渲染保留滚动位置', async () => {
    const policy = await page.evaluate(async () => {
      const mod = await import('/js/step-renderer.js');
      const el = document.getElementById('tutorial-content');
      const tall = '<p>line</p>'.repeat(200);
      mod.renderTutorialContentState(tall, 'scroll-test:a');
      el.scrollTop = 320;
      const scrolled = el.scrollTop;
      mod.renderTutorialContentState(tall, 'scroll-test:a');
      const sameKey = el.scrollTop;
      mod.renderTutorialContentState(tall, 'scroll-test:b');
      const newKey = el.scrollTop;
      mod.renderTutorialStepText();
      return { scrolled, sameKey, newKey, restored: el.scrollTop };
    });
    assert.ok(policy.scrolled > 0, 'test content should be scrollable');
    assert.equal(policy.sameKey, policy.scrolled, 'same-step re-render preserves scroll position');
    assert.equal(policy.newKey, 0, 'changing the tutorial view key resets scroll to top');
    assert.equal(policy.restored, 0, 'returning to the real step resets scroll to top');

    const stepScroll = await page.evaluate(() => {
      const el = document.getElementById('tutorial-content');
      el.scrollTop = el.scrollHeight;
      return { top: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    assert.ok(stepScroll.scrollHeight > stepScroll.clientHeight && stepScroll.top > 0, 'step 1 instructions should be scrollable');
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    assert.equal(await page.locator('#tutorial-content').evaluate(el => el.scrollTop), 0, 'switching steps resets tutorial scroll');
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
  });

  await test('拖动预览分隔线后松开在预览区内也会退出调整状态', async () => {
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    await page.waitForSelector('#drag-v-preview', { state: 'visible', timeout: 15000 });
    await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      await mod.showPreviewContent({
        output: 'MULTILAB_PREVIEW_HTML\n<!doctype html><html><head></head><body><div>preview</div></body></html>',
      });
    });
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const handle = page.locator('#drag-v-preview');
    const before = await page.evaluate(() => {
      const handleEl = document.getElementById('drag-v-preview').getBoundingClientRect();
      const preview = document.getElementById('preview-column').getBoundingClientRect();
      return {
        handleX: handleEl.x + handleEl.width / 2,
        handleY: handleEl.y + handleEl.height / 2,
        previewX: preview.x,
        previewWidth: preview.width,
        previewRight: preview.right,
        iframeRight: document.querySelector('#pane-web-preview iframe').getBoundingClientRect().right,
      };
    });
    await page.mouse.move(before.handleX, before.handleY);
    await page.mouse.down();
    // 往右压过最小宽度，让指针停在预览 iframe 上方再松开。
    const endX = before.iframeRight - 12;
    await page.mouse.move(endX, before.handleY, { steps: 10 });
    const during = await page.evaluate(() => ({
      active: document.getElementById('drag-v-preview').classList.contains('active'),
      resizing: document.body.classList.contains('is-resizing'),
      cursor: document.body.style.cursor,
      iframePointerEvents: getComputedStyle(document.querySelector('#pane-web-preview iframe')).pointerEvents,
      previewWidth: document.getElementById('preview-column').getBoundingClientRect().width,
    }));
    assert.equal(during.active, true);
    assert.equal(during.resizing, true);
    assert.equal(during.cursor, 'col-resize');
    assert.equal(during.iframePointerEvents, 'none');
    assert.ok(during.previewWidth < before.previewWidth - 50);

    await page.mouse.up();
    const after = await page.evaluate(() => ({
      active: document.getElementById('drag-v-preview').classList.contains('active'),
      resizing: document.body.classList.contains('is-resizing'),
      cursor: document.body.style.cursor,
      iframePointerEvents: getComputedStyle(document.querySelector('#pane-web-preview iframe')).pointerEvents,
      previewWidth: document.getElementById('preview-column').getBoundingClientRect().width,
      prefs: (() => {
        try { return JSON.parse(localStorage.getItem('ml-panel-prefs:c-debug-lab') || 'null'); }
        catch { return null; }
      })(),
    }));
    assert.equal(after.active, false);
    assert.equal(after.resizing, false);
    assert.equal(after.cursor, '');
    assert.notEqual(after.iframePointerEvents, 'none');
    assert.ok(Math.abs(after.previewWidth - during.previewWidth) < 2);
    assert.ok(after.prefs && Number(after.prefs.sizes?.['0rl']) > 0.58,
      `split ratio should persist at 0rl: ${JSON.stringify(after.prefs)}`);

    // 拖回原宽度，避免影响后续布局测试。
    const shrunkHandle = await handle.boundingBox();
    const restoreStartX = shrunkHandle.x + shrunkHandle.width / 2;
    const restoreY = shrunkHandle.y + shrunkHandle.height / 2;
    await page.mouse.move(restoreStartX, restoreY);
    await page.mouse.down();
    await page.mouse.move(restoreStartX - (before.previewWidth - after.previewWidth), restoreY, { steps: 8 });
    await page.mouse.up();
    const restoredWidth = await page.locator('#preview-column').evaluate(el => el.getBoundingClientRect().width);
    assert.ok(Math.abs(restoredWidth - before.previewWidth) < 6);
    assert.equal(await page.locator('#drag-v-preview').evaluate(el => el.classList.contains('active')), false);
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
  });

  await test('刷新无预览步骤不会闪现预览占位，环境面板已预加载', async () => {
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.waitForTimeout(250);
    await page.addInitScript(() => {
      window.__previewSeenVisible = false;
      const start = performance.now();
      const tick = () => {
        if (document.getElementById('preview-column')?.classList.contains('visible')) {
          window.__previewSeenVisible = true;
        }
        if (performance.now() - start < 2500) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6', null, { timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelectorAll('#pane-diagnostics .diag-block').length === 2,
      null,
      { timeout: 15000 }
    );
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.__previewSeenVisible), false);
    assert.equal(await page.evaluate(() => document.getElementById('pane-diagnostics').dataset.diagKey), 'c-debug-lab');
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), false);
  });

  await test('刷新步骤时文件树默认收起', async () => {
    await page.click('#tab-show-tree-btn');
    assert.equal(await page.locator('#file-tree-panel').isVisible(), true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6', null, { timeout: 15000 });
    await page.waitForSelector('#revert-btn', { state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);
    assert.equal(await page.locator('#editor-column').isVisible(), true);
  });

  await test('文件标签支持拖动排序并保持当前文件', async () => {
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    await page.fill('#tutorial-picker-search', 'python-data-lab');
    const pyRow = page.locator('#tutorial-picker-list .tutorial-picker-item[data-key="python-data-lab"]');
    await pyRow.waitFor({ timeout: 5000 });
    await pyRow.click();
    await page.waitForFunction(() => (
      (document.getElementById('tutorial-picker-label')?.textContent || '').includes('Python')
    ), null, { timeout: 15000 });
    await page.waitForSelector('#step-dots .step-dot[title*="第 2 步"]', { timeout: 15000 });
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 3', null, { timeout: 15000 });

    await page.waitForSelector('#file-tabs .tab[data-file-name="scores.py"]');
    assert.equal(await page.locator('#file-tabs .tab').count(), 1);
    await page.click('#tab-show-tree-btn');
    await page.waitForSelector('#file-tree-panel .file-tree-item.file');
    await page.locator('#file-tree-panel .file-tree-item.file', { hasText: 'scores.csv' }).click();
    await page.waitForFunction(() => (
      document.querySelectorAll('#file-tabs .tab').length === 2
      && document.querySelector('#file-tabs .tab.active')?.dataset.fileName === 'data/scores.csv'
    ));
    const before = await page.locator('#file-tabs .tab').evaluateAll(els => els.map(el => el.dataset.fileName));
    assert.deepEqual(before, ['scores.py', 'data/scores.csv']);

    const firstBox = await page.locator('#file-tabs .tab').nth(0).boundingBox();
    const lastBox = await page.locator('#file-tabs .tab').nth(1).boundingBox();
    assert.ok(firstBox && lastBox);
    await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lastBox.x + lastBox.width - 2, lastBox.y + lastBox.height / 2, { steps: 10 });
    const dropIndicator = page.locator('#file-tabs .tab-drop-indicator');
    assert.equal(await dropIndicator.count(), 1);
    assert.equal(await dropIndicator.evaluate(el => el.classList.contains('visible')), true);
    const indicatorBox = await dropIndicator.boundingBox();
    assert.ok(indicatorBox && indicatorBox.width >= 2 && indicatorBox.height >= 12);
    await page.mouse.up();
    await page.waitForFunction(() => {
      const names = [...document.querySelectorAll('#file-tabs .tab')].map(el => el.dataset.fileName);
      return names.join(',') === 'data/scores.csv,scores.py';
    });
    assert.equal(await page.locator('#file-tabs .tab-drop-indicator').count(), 0);

    const after = await page.evaluate(async () => {
      const { currentStepUi } = await import('/js/editor-tabs.js');
      const { state } = await import('/js/state.js');
      return {
        stateOrder: state.currentFiles.map(file => file.name),
        uiOrder: currentStepUi().open_files,
        active: document.querySelector('#file-tabs .tab.active')?.dataset.fileName || '',
      };
    });
    assert.deepEqual(after.stateOrder, ['data/scores.csv', 'scores.py']);
    assert.deepEqual(after.uiOrder, ['data/scores.csv', 'scores.py']);
    assert.equal(after.active, 'data/scores.csv');

    await page.locator('#file-tabs .tab[data-file-name="data/scores.csv"] .tab-close').click();
    await page.waitForFunction(() => (
      document.querySelectorAll('#file-tabs .tab').length === 1
      && document.querySelector('#file-tabs .tab.active')?.dataset.fileName === 'scores.py'
    ));
    await page.click('#tab-show-tree-btn');
    assert.equal(await page.locator('#file-tree-panel').isVisible(), false);

    await page.locator('#file-tabs .tab[data-file-name="scores.py"] .tab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('#file-tabs .tab').length === 0);
    const closedAllEditorState = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      return state.editor?.getValue() || '';
    });
    assert.ok(closedAllEditorState.includes('文件树'));
    assert.ok(!/No files for this step/i.test(closedAllEditorState));

    await page.click('#tab-show-tree-btn');
    await page.waitForSelector('#file-tree-panel .file-tree-item.file');
    await page.locator('#file-tree-panel .file-tree-item.file', { hasText: 'scores.py' }).click();
    await page.waitForFunction(() => (
      document.querySelectorAll('#file-tabs .tab').length === 1
      && document.querySelector('#file-tabs .tab.active')?.dataset.fileName === 'scores.py'
    ));
    await page.click('#tab-show-tree-btn');

    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    await page.fill('#tutorial-picker-search', 'c-debug-lab');
    const backRow = page.locator('#tutorial-picker-list .tutorial-picker-item[data-key="c-debug-lab"]');
    await backRow.waitFor({ timeout: 5000 });
    await backRow.click();
    await page.waitForFunction(() => (
      (document.getElementById('tutorial-picker-label')?.textContent || '').includes('C 语言实验')
    ), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6', null, { timeout: 15000 });
    await page.waitForSelector('#editor-column', { state: 'visible', timeout: 15000 });
  });

  await test('终端在小高度下重新加载后自适应并显示最新输出行', async () => {
    const previousPrefs = await page.evaluate(() => localStorage.getItem('ml-panel-prefs:c-debug-lab'));
    const waitFor = async (predicate, timeout = 5000, label = 'condition') => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (await page.evaluate(predicate)) return;
        await page.waitForTimeout(40);
      }
      throw new Error(`timeout waiting for ${label}`);
    };
    try {
      await page.evaluate(() => {
        const key = 'ml-panel-prefs:c-debug-lab';
        let payload = {
          visibility: {},
          topology: '(tutorial | ((editor | preview) - terminal))',
          sizes: {},
        };
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || 'null');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            payload = {
              visibility: parsed.visibility && typeof parsed.visibility === 'object' ? parsed.visibility : {},
              topology: typeof parsed.topology === 'string' ? parsed.topology : payload.topology,
              sizes: parsed.sizes && typeof parsed.sizes === 'object' ? { ...parsed.sizes } : {},
            };
          }
        } catch { /* use defaults */ }
        payload.sizes['0r'] = 0.82;
        localStorage.setItem(key, JSON.stringify(payload));
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6',
        null,
        { timeout: 15000 }
      );
      await page.waitForSelector('#run-btn', { state: 'visible', timeout: 15000 });
      await waitFor(async () => {
        const { state } = await import('/js/state.js');
        const host = document.getElementById('terminal')?.getBoundingClientRect();
        const xterm = document.querySelector('.xterm')?.getBoundingClientRect();
        return Boolean(state.term && host && xterm
          && state.term.rows < 10
          && xterm.height <= host.height + 1);
      }, 5000, 'small terminal fit');

      const initial = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const host = document.getElementById('terminal').getBoundingClientRect();
        const body = document.querySelector('.terminal-body').getBoundingClientRect();
        const xterm = document.querySelector('.xterm').getBoundingClientRect();
        return {
          rows: state.term.rows,
          hostHeight: host.height,
          bodyHeight: body.height,
          xtermHeight: xterm.height,
          xtermBottom: xterm.bottom,
          bodyBottom: body.bottom,
        };
      });
      assert.ok(initial.bodyHeight < 140, `terminal body should start small: ${initial.bodyHeight}`);
      assert.ok(initial.xtermHeight <= initial.hostHeight + 1,
        `xterm ${initial.xtermHeight}px must fit host ${initial.hostHeight}px`);
      assert.ok(initial.xtermBottom <= initial.bodyBottom,
        `xterm bottom ${initial.xtermBottom} must stay inside terminal body ${initial.bodyBottom}`);

      await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        window.__runFinishedCount = 0;
        state.ws.addEventListener('message', (event) => {
          let msg;
          try { msg = JSON.parse(event.data); } catch { return; }
          if (msg.type === 'tutorial_event' && msg.event?.type === 'command.finished') {
            window.__runFinishedCount += 1;
          }
        });
      });
      let outputState = null;
      for (let i = 0; i < 8; i += 1) {
        // Fast runs finish before the delayed busy UI appears, so wait for the
        // command.finished event instead of waiting for a disabled pulse.
        const finishedBefore = await page.evaluate(() => window.__runFinishedCount);
        await page.click('#run-btn');
        const runStart = Date.now();
        let completed = false;
        while (Date.now() - runStart < 15000) {
          const snapshot = await page.evaluate(async (before) => {
            const { state } = await import('/js/state.js');
            return { finished: window.__runFinishedCount > before, busy: state.commandBusy };
          }, finishedBefore);
          if (snapshot.finished && !snapshot.busy) {
            completed = true;
            break;
          }
          await page.waitForTimeout(25);
        }
        assert.ok(completed, 'expected run command output to finish');
        await page.waitForFunction(
          () => {
            const viewport = document.querySelector('.xterm-viewport');
            return Boolean(viewport && viewport.scrollHeight > viewport.clientHeight + 10);
          },
          null,
          { timeout: 3000 }
        ).catch(() => {});
        outputState = await page.evaluate(async () => {
          const { state } = await import('/js/state.js');
          const host = document.getElementById('terminal').getBoundingClientRect();
          const body = document.querySelector('.terminal-body').getBoundingClientRect();
          const xterm = document.querySelector('.xterm').getBoundingClientRect();
          const viewport = document.querySelector('.xterm-viewport');
          const active = state.term.buffer.active;
          return {
            rows: state.term.rows,
            viewportY: active.viewportY,
            baseY: active.baseY,
            length: active.length,
            cursorY: active.cursorY,
            scrollTop: viewport.scrollTop,
            clientHeight: viewport.clientHeight,
            scrollHeight: viewport.scrollHeight,
            xtermBottom: xterm.bottom,
            bodyBottom: body.bottom,
          };
        });
        if (outputState.length > outputState.rows && outputState.scrollHeight > outputState.clientHeight + 10) break;
      }
      assert.ok(outputState, 'expected terminal output state');
      assert.ok(outputState.length > outputState.rows, 'expected output to overflow the small terminal');
      assert.ok(outputState.xtermBottom <= outputState.bodyBottom,
        `after output xterm bottom ${outputState.xtermBottom} must stay inside body ${outputState.bodyBottom}`);
      assert.equal(outputState.viewportY, outputState.baseY, 'output should follow the latest buffer lines');
      assert.ok(outputState.scrollTop + outputState.clientHeight >= outputState.scrollHeight - 1,
        'viewport should sit at the bottom so the latest prompt row stays reachable');
      assert.ok(outputState.cursorY < outputState.rows, 'cursor row should be inside the visible terminal rows');
    } finally {
      await page.evaluate((stored) => {
        if (stored == null) localStorage.removeItem('ml-panel-prefs:c-debug-lab');
        else localStorage.setItem('ml-panel-prefs:c-debug-lab', stored);
      }, previousPrefs);
      await page.evaluate(async () => {
        const { resetPanelTopology } = await import('/js/panel-layout.js');
        const { state } = await import('/js/state.js');
        resetPanelTopology();
        localStorage.removeItem('ml-panel-prefs:c-debug-lab');
        state.fitAddon?.fit();
        state.editor?.layout();
      });
    }
  });

  await test('拉伸终端面板时延迟适配并向会话同步尺寸', async () => {
    const promptLine = 'user@host:workspace$ ';
    const promptText = 'user@host:workspace$';
    await page.evaluate(async () => {
      const { resetPanelTopology } = await import('/js/panel-layout.js');
      resetPanelTopology();
    });
    await page.waitForSelector('#drag-v', { state: 'visible', timeout: 10000 });
    const startCols = await page.evaluate(async (line) => {
      const { state } = await import('/js/state.js');
      window.__termResizeMsgs = [];
      window.__origWsSend = state.ws.send.bind(state.ws);
      state.ws.send = (data) => {
        try {
          const msg = JSON.parse(data);
          if (msg.type === 'resize') {
            window.__termResizeMsgs.push({ cols: msg.cols, rows: msg.rows });
            // Do not forward the resize to the real shell: SIGWINCH can make
            // readline redraw over the synthetic prompt line below.
            return;
          }
        } catch { /* non-json */ }
        return window.__origWsSend(data);
      };
      state.term.reset();
      await new Promise(resolve => state.term.write(
        '\x1b[32muser@host\x1b[0m:\x1b[34mworkspace\x1b[0m$ ',
        resolve
      ));
      return state.term.cols;
    }, promptLine);

    const splitterBox = await page.locator('#drag-v').boundingBox();
    const mainBox = await page.locator('#main-layout').boundingBox();
    assert.ok(splitterBox && mainBox, 'main vertical splitter should be visible');
    const dragY = splitterBox.y + splitterBox.height * 0.2;
    await page.mouse.move(splitterBox.x + splitterBox.width / 2, dragY);
    await page.mouse.down();
    await page.mouse.move(mainBox.x + mainBox.width * 0.98, dragY, { steps: 12 });
    await page.waitForTimeout(120);
    const during = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const buf = state.term.buffer.active;
      return {
        resizing: document.body.classList.contains('is-resizing'),
        cols: state.term.cols,
        line: buf.getLine(buf.baseY + buf.cursorY).translateToString(true),
      };
    });
    assert.equal(during.resizing, true);
    assert.equal(during.cols, startCols, 'xterm keeps its size until the splitter drag ends');
    assert.ok(during.line.includes(promptText), 'prompt line is not truncated by an intermediate fit');
    await page.mouse.move(splitterBox.x - 20, dragY, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => (
      !document.body.classList.contains('is-resizing')
      && Array.isArray(window.__termResizeMsgs)
      && window.__termResizeMsgs.length >= 1
    ), null, { timeout: 5000 });
    await page.waitForTimeout(120);
    const after = await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const buf = state.term.buffer.active;
      const lines = [];
      for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) || '');
      return {
        resizing: document.body.classList.contains('is-resizing'),
        cols: state.term.cols,
        rows: state.term.rows,
        lines,
        msgs: window.__termResizeMsgs,
      };
    });
    assert.equal(after.resizing, false);
    assert.ok(after.lines.some(line => line.includes(promptText)),
      `prompt line survives stretching the terminal panel: ${JSON.stringify({
        startCols,
        cols: after.cols,
        rows: after.rows,
        lines: after.lines.filter(Boolean).slice(0, 12),
      })}`);
    assert.ok(after.msgs.length >= 1, 'fit should report the new terminal size to the session');
    assert.deepEqual(after.msgs.at(-1), { cols: after.cols, rows: after.rows });

    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      if (window.__origWsSend) {
        state.ws.send = window.__origWsSend;
        delete window.__origWsSend;
      }
      delete window.__termResizeMsgs;
      const { resetPanelTopology } = await import('/js/panel-layout.js');
      resetPanelTopology();
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
    });
  });

  await test('点击按钮组箭头直接编辑切分树、拖动即时补位与比例持久化', async () => {
    await page.evaluate(async () => {
      const { resetPanelTopology } = await import('/js/panel-layout.js');
      const { state } = await import('/js/state.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      resetPanelTopology();
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
    });
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    await page.waitForFunction(() => Boolean(document.querySelector('#panel-toggles [data-panel-toggle="preview"]')));
    await page.waitForSelector('#drag-v-preview', { state: 'visible', timeout: 15000 });

    const readRects = () => page.evaluate(() => {
      const rect = id => {
        const r = document.getElementById(id).getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      };
      const main = document.getElementById('main-layout').getBoundingClientRect();
      return {
        main: { left: main.left, top: main.top, right: main.right, bottom: main.bottom, width: main.width, height: main.height },
        tutorial: rect('tutorial-panel'),
        editor: rect('editor-column'),
        preview: rect('preview-column'),
        terminal: rect('terminal-wrap'),
      };
    });
    const blocks = () => page.locator('#topology-canvas .topology-block');
    const block = kind => page.locator(`#topology-canvas .topology-block[data-kind="${kind}"]`);
    const canvasRects = () => page.evaluate(() => {
      const canvas = document.getElementById('topology-canvas').getBoundingClientRect();
      return Object.fromEntries([...document.querySelectorAll('#topology-canvas .topology-block')].map(el => {
        const r = el.getBoundingClientRect();
        return [el.dataset.kind, {
          left: (r.left - canvas.left) / canvas.width,
          top: (r.top - canvas.top) / canvas.height,
          width: r.width / canvas.width,
          height: r.height / canvas.height,
        }];
      }));
    });
    const toggleBoxes = () => page.locator('#panel-toggles .panel-toggle').evaluateAll(els => (
      Object.fromEntries(els.map(el => {
        const r = el.getBoundingClientRect();
        return [el.dataset.panelToggle, { left: r.left, top: r.top, width: r.width, height: r.height }];
      }))
    ));
    const clickBlockAt = async (kind, fx, fy) => {
      const box = await block(kind).boundingBox();
      assert.ok(box, `${kind} block should have a box`);
      await block(kind).click({ position: { x: box.width * fx, y: box.height * fy } });
    };
    const startPageDrag = kind => page.evaluate((sourceKind) => {
      const source = document.querySelector(`#topology-canvas .topology-block[data-kind="${sourceKind}"]`);
      if (!source) throw new Error(`missing source ${sourceKind}`);
      const dt = new DataTransfer();
      window.__topologyDrag = { source, dt, kind: sourceKind };
      source.dispatchEvent(new DragEvent('dragstart', {
        bubbles: true, cancelable: true, dataTransfer: dt,
      }));
    }, kind);
    const endPageDrag = () => page.evaluate(() => {
      const state = window.__topologyDrag;
      if (!state) return;
      state.source.dispatchEvent(new DragEvent('dragend', {
        bubbles: true, cancelable: true, dataTransfer: state.dt,
      }));
      delete window.__topologyDrag;
    });
    const dragOntoBlockEdge = (sourceKind, targetKind, fx, fy) => page.evaluate(({
      sourceKind, targetKind, fx, fy,
    }) => {
      const source = document.querySelector(`#topology-canvas .topology-block[data-kind="${sourceKind}"]`);
      if (!source) throw new Error(`missing source ${sourceKind}`);
      const dt = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', {
        bubbles: true, cancelable: true, dataTransfer: dt,
      }));
      const target = document.querySelector(`#topology-canvas .topology-block[data-kind="${targetKind}"]`);
      if (!target) throw new Error(`missing target ${targetKind}`);
      const r = target.getBoundingClientRect();
      const clientX = r.left + r.width * fx;
      const clientY = r.top + r.height * fy;
      target.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY,
      }));
      target.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY,
      }));
      source.dispatchEvent(new DragEvent('dragend', {
        bubbles: true, cancelable: true, dataTransfer: dt,
      }));
    }, { sourceKind, targetKind, fx, fy });
    const dropOutsideCanvas = (sourceKind) => page.evaluate((kind) => {
      const source = document.querySelector(`#topology-canvas .topology-block[data-kind="${kind}"]`);
      if (!source) throw new Error(`missing source ${kind}`);
      const dt = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', {
        bubbles: true, cancelable: true, dataTransfer: dt,
      }));
      const overlay = document.getElementById('topology-overlay');
      overlay.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX: 2, clientY: 2,
      }));
      overlay.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX: 2, clientY: 2,
      }));
      source.dispatchEvent(new DragEvent('dragend', {
        bubbles: true, cancelable: true, dataTransfer: dt,
      }));
    }, sourceKind);
    const lockName = ['tutorial', 'editor', 'preview', 'terminal'];

    const defaultRects = await readRects();
    assert.ok(defaultRects.tutorial.right <= defaultRects.editor.left + 1);
    assert.ok(defaultRects.editor.right <= defaultRects.preview.left + 1);
    assert.ok(defaultRects.editor.bottom <= defaultRects.terminal.top + 1);
    assert.ok(defaultRects.terminal.left >= defaultRects.tutorial.right - 1);

    await page.locator('#panel-toggles-open').click();
    await page.waitForSelector('#topology-overlay:not([hidden])');
    const dialogBox = await page.locator('#topology-dialog').boundingBox();
    assert.ok(dialogBox && dialogBox.width >= 320 && dialogBox.width <= 420,
      `topology popover should be compact: ${JSON.stringify(dialogBox)}`);
    assert.ok(dialogBox.height >= 280 && dialogBox.height <= 440,
      `topology popover should be compact: ${JSON.stringify(dialogBox)}`);
    const canvasBox = await page.locator('#topology-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width >= 300 && canvasBox.width <= 360,
      `topology canvas is about half the old width: ${JSON.stringify(canvasBox)}`);
    assert.ok(canvasBox.height >= 180 && canvasBox.height <= 240,
      `topology canvas is about a quarter of the old area: ${JSON.stringify(canvasBox)}`);
    const popover = await page.evaluate(() => {
      const overlay = document.getElementById('topology-overlay');
      const shell = document.getElementById('panel-toggles-shell').getBoundingClientRect();
      const r = overlay.getBoundingClientRect();
      const style = getComputedStyle(overlay);
      return {
        inShell: overlay.closest('#panel-toggles-shell') === document.getElementById('panel-toggles-shell'),
        position: style.position,
        top: r.top,
        right: r.right,
        shellBottom: shell.bottom,
        shellRight: shell.right,
      };
    });
    assert.equal(popover.inShell, true, 'topology editor is a header-anchored popover');
    assert.equal(popover.position, 'absolute');
    assert.ok(popover.top >= popover.shellBottom, `popover drops below the toggle shell: ${JSON.stringify(popover)}`);
    assert.ok(Math.abs(popover.right - popover.shellRight) <= 2, `popover right-aligns to the shell: ${JSON.stringify(popover)}`);
    assert.equal(await page.locator('#topology-cut-v, #topology-cut-h, #topology-next-btn').count(), 0);
    assert.equal(await page.locator('#topology-inactive, #topology-tray').count(), 0);
    assert.equal(await page.locator('#topology-subtitle').count(), 0, 'subtitle with active count removed');
    assert.equal(await blocks().count(), 4);

    // 浮层画布同样按二分之一显示拓扑，而非真实比例。
    let canvas = await canvasRects();
    assert.ok(Math.abs(canvas.tutorial.width - 0.5) < 0.025, `tutorial half width: ${JSON.stringify(canvas)}`);
    assert.ok(canvas.tutorial.height > 0.94);
    assert.ok(Math.abs(canvas.editor.height - 0.5) < 0.03);
    assert.ok(Math.abs(canvas.terminal.height - 0.5) < 0.03);
    assert.ok(Math.abs(canvas.editor.width - 0.25) < 0.025);
    assert.ok(Math.abs(canvas.preview.width - 0.25) < 0.025);
    assert.ok(Math.abs(canvas.editor.left - 0.5) < 0.025);
    assert.ok(Math.abs(canvas.preview.left - 0.75) < 0.025);
    assert.ok(Math.abs(canvas.terminal.left - 0.5) < 0.025);
    assert.ok(Math.abs(canvas.terminal.width - 0.5) < 0.025);

    // 拖起终端后、松手之前，编辑与预览立即补满右栏高度。
    await startPageDrag('terminal');
    assert.equal(await block('terminal').evaluate(el => el.classList.contains('is-dragging')), true);
    assert.equal(await page.locator('.topology-drag-ghost').count(), 1);
    assert.match(await page.locator('.topology-drag-ghost').innerText(), /终端/);
    const midDrag = await canvasRects();
    assert.ok(Math.abs(midDrag.editor.top - midDrag.preview.top) < 0.02);
    assert.ok(midDrag.editor.height > 0.9, `sibling fills height during drag: ${JSON.stringify(midDrag)}`);
    assert.ok(Math.abs(midDrag.editor.height - midDrag.preview.height) < 0.02);
    assert.ok(Math.abs(midDrag.editor.width - midDrag.preview.width) < 0.025,
      `siblings split the remaining space evenly while dragging: ${JSON.stringify(midDrag)}`);
    assert.ok(Math.abs(midDrag.editor.width - 0.25) < 0.025);
    assert.ok(midDrag.editor.left + midDrag.editor.width <= midDrag.preview.left + 0.025);
    assert.ok(midDrag.preview.left + midDrag.preview.width > 0.95);
    await endPageDrag();
    assert.equal(await page.locator('.topology-drag-ghost').count(), 0);
    assert.equal(await block('terminal').evaluate(el => el.classList.contains('is-dragging')), false);
    canvas = await canvasRects();
    assert.ok(Math.abs(canvas.editor.height - 0.5) < 0.03);
    assert.ok(Math.abs(canvas.terminal.top - 0.5) < 0.03);

    // 拖到画布外松手恢复原布局，不改变拓扑。
    await dropOutsideCanvas('preview');
    assert.equal(await blocks().count(), 4);
    canvas = await canvasRects();
    assert.ok(Math.abs(canvas.editor.width - 0.25) < 0.025);
    assert.ok(Math.abs(canvas.preview.left - 0.75) < 0.025);

    // 点击选择预览面板，再点击编辑面板左边缘，在编辑面板左侧切出预览面板。
    await clickBlockAt('preview', 0.5, 0.5);
    assert.equal(await block('preview').evaluate(el => el.classList.contains('is-selected')), true);
    await clickBlockAt('editor', 0.08, 0.5);
    canvas = await canvasRects();
    assert.ok(canvas.preview.left + canvas.preview.width <= canvas.editor.left + 0.025);
    assert.ok(Math.abs(canvas.preview.top - canvas.editor.top) < 0.02);
    assert.equal(await blocks().count(), 4);

    // 再点编辑面板右边缘，让预览回到编辑面板右侧，恢复默认切分。
    await clickBlockAt('preview', 0.5, 0.5);
    await clickBlockAt('editor', 0.92, 0.5);
    canvas = await canvasRects();
    assert.ok(canvas.editor.left + canvas.editor.width <= canvas.preview.left + 0.025);
    assert.ok(Math.abs(canvas.editor.top - canvas.preview.top) < 0.02);

    // 拖动终端到编辑面板底边：松开后终端只在编辑面板下方，预览保持整面板。
    await dragOntoBlockEdge('terminal', 'editor', 0.5, 0.93);
    assert.equal(await blocks().count(), 4);
    canvas = await canvasRects();
    assert.ok(Math.abs(canvas.tutorial.width - 0.5) < 0.025);
    assert.ok(Math.abs(canvas.preview.left - 0.75) < 0.025);
    assert.ok(canvas.preview.height > 0.9);
    assert.ok(Math.abs(canvas.editor.width - 0.25) < 0.025);
    assert.ok(Math.abs(canvas.terminal.left - canvas.editor.left) < 0.02);
    assert.ok(Math.abs(canvas.terminal.width - canvas.editor.width) < 0.02);
    assert.ok(canvas.editor.top + canvas.editor.height <= canvas.terminal.top + 0.03);
    assert.ok(canvas.terminal.height > 0.3);

    await page.click('#topology-apply-btn');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    const appliedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('ml-panel-prefs:c-debug-lab') || 'null'));
    assert.equal(appliedPrefs.topology, '(tutorial | ((editor - terminal) | preview))');
    assert.ok(Math.abs(appliedPrefs.sizes['0'] - 0.42) < 1e-9);
    assert.ok(Math.abs(appliedPrefs.sizes['0r'] - 0.5) < 1e-9);
    assert.ok(Math.abs(appliedPrefs.sizes['0rl'] - 0.5) < 1e-9);

    const customRects = await readRects();
    assert.ok(customRects.tutorial.right <= customRects.editor.left + 1);
    assert.ok(customRects.editor.right <= customRects.preview.left + 1);
    assert.ok(customRects.preview.right >= customRects.main.right - 2);
    assert.ok(Math.abs(customRects.terminal.left - customRects.editor.left) <= 1);
    assert.ok(Math.abs(customRects.terminal.width - customRects.editor.width) <= 2);
    assert.ok(customRects.editor.bottom <= customRects.terminal.top + 1);
    assert.ok(Math.abs(customRects.preview.top - customRects.editor.top) <= 1);
    assert.ok(customRects.preview.bottom >= customRects.main.bottom - 2);
    assert.ok(customRects.preview.height > customRects.editor.height * 1.7);

    // 顶栏按钮组按最大化最小边摆放，与真实比例无关。
    const map = await toggleBoxes();
    assert.ok(Math.abs(map.editor.height - map.terminal.height) <= 2);
    assert.ok(Math.abs(map.editor.width - map.terminal.width) <= 2);
    assert.ok(Math.abs(map.terminal.top - (map.editor.top + map.editor.height)) <= 3);
    assert.ok(Math.abs(map.preview.top - map.editor.top) <= 2);
    assert.ok(map.preview.height > map.editor.height * 1.7);
    assert.ok(map.editor.left >= map.tutorial.left + map.tutorial.width - 3);
    const mapSides = Object.values(map).flatMap(box => [box.width, box.height]);
    const mapMinSide = Math.min(...mapSides);
    assert.ok(mapMinSide >= 11.5 && mapMinSide <= 12.6,
      `toggle map maximizes the smallest edge: ${JSON.stringify(map)}`);

    // 拖动主布局分隔线只改变真实比例与持久化数据，按钮组保持最大化最小边拓扑。
    const splitter = page.locator('#main-layout .main-splitter[data-splitter-path="0"][data-dir="v"]');
    await splitter.waitFor({ state: 'visible', timeout: 5000 });
    const splitBox = await splitter.boundingBox();
    const beforeDrag = await readRects();
    const dragX = splitBox.x + splitBox.width / 2;
    const dragY = splitBox.y + splitBox.height * 0.2;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(dragX + 50, dragY, { steps: 8 });
    await page.mouse.up();
    const draggedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('ml-panel-prefs:c-debug-lab') || 'null'));
    assert.ok(draggedPrefs.sizes['0'] > 0.45, `dragged ratio: ${draggedPrefs.sizes['0']}`);
    assert.ok(draggedPrefs.sizes['0'] <= 0.88);
    const afterDrag = await readRects();
    assert.ok(afterDrag.tutorial.width > beforeDrag.tutorial.width + 30);
    const mapAfterDrag = await toggleBoxes();
    for (const kind of lockName) {
      for (const key of ['left', 'top', 'width', 'height']) {
        assert.ok(Math.abs(mapAfterDrag[kind][key] - map[kind][key]) <= 0.5,
          `toggle map ${kind}.${key} stays topology-only`);
      }
    }

    // 键盘打开，恢复默认布局。
    await page.locator('#panel-toggles-open').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#topology-overlay:not([hidden])');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'topology-dialog');
    await page.click('#topology-reset-btn');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    const resetPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('ml-panel-prefs:c-debug-lab') || 'null'));
    assert.equal(resetPrefs.topology, '(tutorial | ((editor | preview) - terminal))');
    assert.ok(Math.abs(resetPrefs.sizes['0'] - 0.42) < 1e-9);
    assert.ok(Math.abs(resetPrefs.sizes['0r'] - 0.55) < 1e-9);
    assert.ok(Math.abs(resetPrefs.sizes['0rl'] - 0.58) < 1e-9);

    // 取消与 Escape 不修改已保存拓扑，并恢复焦点。
    const beforeCancel = await page.evaluate(() => localStorage.getItem('ml-panel-prefs:c-debug-lab'));
    await page.locator('#panel-toggles-open').focus();
    await page.keyboard.press(' ');
    await page.waitForSelector('#topology-overlay:not([hidden])');
    await clickBlockAt('preview', 0.5, 0.5);
    await clickBlockAt('editor', 0.08, 0.5);
    canvas = await canvasRects();
    assert.ok(canvas.preview.left < canvas.editor.left);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('ml-panel-prefs:c-debug-lab')), beforeCancel);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'panel-toggles-open');
    assert.equal(await page.locator('#preview-column').isVisible(), true);

    await page.locator('#panel-toggles-open').click();
    await page.waitForSelector('#topology-overlay:not([hidden])');
    await clickBlockAt('tutorial', 0.5, 0.5);
    await clickBlockAt('editor', 0.08, 0.5);
    await page.click('#topology-cancel-btn');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('ml-panel-prefs:c-debug-lab')), beforeCancel);
    const finalRects = await readRects();
    assert.ok(finalRects.tutorial.right <= finalRects.editor.left + 1);
    assert.ok(finalRects.editor.right <= finalRects.preview.left + 1);

    await page.evaluate(async () => {
      const { applyPanelLayout } = await import('/js/panel-layout.js');
      const { state } = await import('/js/state.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
      applyPanelLayout();
    });
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.waitForSelector('#editor-column', { state: 'visible', timeout: 15000 });
  });

  await test('隐藏面板后拓扑浮层仍显示教程全部面板', async () => {
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    await page.waitForFunction(() => Boolean(document.querySelector('#panel-toggles [data-panel-toggle="preview"]')));
    await page.waitForFunction(() => document.getElementById('preview-column')?.classList.contains('visible'));
    await page.evaluate(async () => {
      const { resetPanelTopology } = await import('/js/panel-layout.js');
      const { state } = await import('/js/state.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      resetPanelTopology();
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
    });

    const previewToggle = page.locator('#panel-toggles [data-panel-toggle="preview"]');
    await previewToggle.click();
    assert.equal(await page.locator('#preview-column').isVisible(), false);
    await page.locator('#panel-toggles-open').click();
    await page.waitForSelector('#topology-overlay:not([hidden])');

    const overlayState = await page.evaluate(() => {
      const canvas = document.getElementById('topology-canvas').getBoundingClientRect();
      return Object.fromEntries([...document.querySelectorAll('#topology-canvas .topology-block')].map(el => {
        const r = el.getBoundingClientRect();
        return [el.dataset.kind, {
          left: (r.left - canvas.left) / canvas.width,
          width: r.width / canvas.width,
          inactive: el.classList.contains('is-inactive'),
        }];
      }));
    });
    assert.deepEqual(Object.keys(overlayState).sort(), ['editor', 'preview', 'terminal', 'tutorial']);
    assert.equal(overlayState.preview.inactive, true, 'hidden panel keeps its slot as inactive');
    assert.equal(overlayState.tutorial.inactive, false);
    assert.equal(overlayState.editor.inactive, false);
    assert.equal(overlayState.terminal.inactive, false);
    assert.ok(Math.abs(overlayState.preview.left - 0.75) < 0.03, 'full tutorial topology layout kept');
    assert.ok(Math.abs(overlayState.preview.width - 0.25) < 0.03);

    const previewBlock = page.locator('#topology-canvas .topology-block[data-kind="preview"]');
    const editorBlock = page.locator('#topology-canvas .topology-block[data-kind="editor"]');
    const previewBox = await previewBlock.boundingBox();
    const editorBox = await editorBlock.boundingBox();
    await previewBlock.click({ position: { x: previewBox.width / 2, y: previewBox.height / 2 } });
    await editorBlock.click({ position: { x: editorBox.width * 0.08, y: editorBox.height * 0.5 } });
    const moved = await page.evaluate(() => {
      const canvas = document.getElementById('topology-canvas').getBoundingClientRect();
      const rect = kind => {
        const r = document.querySelector(`#topology-canvas .topology-block[data-kind="${kind}"]`).getBoundingClientRect();
        return { left: (r.left - canvas.left) / canvas.width, width: r.width / canvas.width };
      };
      return { preview: rect('preview'), editor: rect('editor') };
    });
    assert.ok(moved.preview.left + moved.preview.width <= moved.editor.left + 0.03,
      'inactive block can still be moved in the topology');

    await page.click('#topology-apply-btn');
    await page.waitForSelector('#topology-overlay', { state: 'hidden' });
    const savedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('ml-panel-prefs:c-debug-lab') || 'null'));
    assert.equal(savedPrefs.visibility.preview, false);
    assert.equal(savedPrefs.topology, '(tutorial | ((preview | editor) - terminal))');
    assert.equal(await page.locator('#preview-column').isVisible(), false,
      'topology edit does not force hidden panels visible');

    await page.evaluate(async () => {
      const { applyPanelLayout, resetPanelTopology } = await import('/js/panel-layout.js');
      const { state } = await import('/js/state.js');
      state.panelVisibility = { tutorial: null, editor: null, preview: null, terminal: null };
      state.previewForcedOpen = false;
      resetPanelTopology();
      localStorage.removeItem('ml-panel-prefs:c-debug-lab');
      applyPanelLayout();
    });
    await page.locator('#step-dots .step-dot[title*="第 2 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6');
    await page.waitForSelector('#editor-column', { state: 'visible', timeout: 15000 });
  });

  await test('打开进度浮层前自动保存当前步骤', async () => {
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      state.editor.setValue(`${state.editor.getValue()}\n/* progress-open-save */\n`);
    });
    const saved = page.waitForResponse(resp => (
      resp.url().endsWith('/api/steps/save') && resp.request().method() === 'POST'
    ));
    await page.click('#save-menu-trigger');
    await saved;
    await page.waitForSelector('#save-menu.open');
    const content = await fs.readFile(
      path.join(tmpState, 'saves', 'c-debug-lab', 'dev', 'steps', '02-first-program', 'files', 'hello.c'),
      'utf8'
    );
    assert.ok(content.includes('progress-open-save'));
    await page.click('#save-menu-trigger');
    await page.waitForFunction(() => !document.getElementById('save-menu').classList.contains('open'));
  });

  await test('打开环境浮层前自动保存当前步骤', async () => {
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      state.editor.setValue(`${state.editor.getValue()}\n/* env-open-save */\n`);
    });
    const saved = page.waitForResponse(resp => (
      resp.url().endsWith('/api/steps/save') && resp.request().method() === 'POST'
    ));
    await page.click('#diag-btn');
    await saved;
    await page.waitForSelector('#env-menu.open');
    const content = await fs.readFile(
      path.join(tmpState, 'saves', 'c-debug-lab', 'dev', 'steps', '02-first-program', 'files', 'hello.c'),
      'utf8'
    );
    assert.ok(content.includes('env-open-save'));
    await page.click('#diag-btn');
    await page.waitForFunction(() => !document.getElementById('env-menu').classList.contains('open'));
  });

  await test('确认对话框两段式底部标题左对齐、操作区右对齐', async () => {
    await page.click('#revert-btn');
    await page.waitForSelector('.app-dialog', { timeout: 5000 });
    const box = await page.evaluate(() => {
      const rect = sel => document.querySelector(sel)?.getBoundingClientRect();
      const body = rect('.dialog-body');
      const text = rect('.dialog-body p');
      const foot = rect('.dialog-foot');
      const icon = rect('.dialog-icon');
      const title = rect('.app-dialog h3');
      const actions = rect('.dialog-actions');
      const buttons = [...document.querySelectorAll('.dialog-actions button')].map(el => el.getBoundingClientRect());
      return { body, text, foot, icon, title, actions, buttons, dialog: rect('.app-dialog') };
    });
    assert.ok(box.body && box.text && box.foot && box.icon && box.title && box.actions);
    assert.ok(box.dialog.width >= 400);
    assert.ok(box.body.bottom <= box.foot.top + 1);
    assert.ok(Math.abs(box.icon.left - box.text.left) < 2);
    assert.ok(Math.abs((box.icon.top + box.icon.height / 2) - (box.title.top + box.title.height / 2)) < 4);
    assert.ok(box.title.left > box.icon.right);
    assert.ok(box.actions.left >= box.title.right);
    assert.equal(box.buttons.length, 2);
    assert.ok(box.buttons[0].right <= box.buttons[1].left);
    assert.ok(box.foot.right - box.buttons[1].right < 24);
    await page.click('.dialog-actions button:first-child');
    await page.waitForSelector('.app-dialog', { state: 'detached' });
  });

  await test('检查结果停靠在编辑器下方且不遮挡代码', async () => {
    await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      mod.showTestResults({
        passed: true,
        output: 'Compiling hello.c\nRunning ./hello\nPASS: hello prints expected greeting',
      });
    });
    await page.waitForSelector('#pane-test-results.visible', { timeout: 5000 });
    const layout = await page.evaluate(() => {
      const monaco = document.getElementById('monaco').getBoundingClientRect();
      const panel = document.getElementById('pane-test-results').getBoundingClientRect();
      return {
        monacoHeight: monaco.height,
        monacoBottom: monaco.bottom,
        panelTop: panel.top,
        badge: document.getElementById('test-result-badge').textContent.trim(),
        output: document.getElementById('test-results-body').textContent,
        tabs: [...document.querySelectorAll('#file-tabs .tab')].map(el => el.textContent.trim()),
      };
    });
    assert.ok(layout.monacoHeight > 150);
    assert.ok(layout.panelTop >= layout.monacoBottom - 2);
    assert.equal(layout.badge, 'PASS');
    assert.ok(layout.output.includes('PASS: hello prints expected greeting'));
    assert.ok(!layout.tabs.some(text => text.includes('检查结果')));
    const openHeight = layout.monacoHeight;

    const copyStyles = await page.evaluate(() => {
      const btn = document.getElementById('test-results-copy-btn');
      return {
        body: getComputedStyle(document.getElementById('test-results-body')).userSelect,
        output: getComputedStyle(document.querySelector('#pane-test-results .test-result-output')).userSelect,
        text: btn?.textContent?.trim() || '',
        title: btn?.getAttribute('title') || '',
        aria: btn?.getAttribute('aria-label') || '',
        icons: btn?.querySelectorAll('svg').length || 0,
      };
    });
    assert.equal(copyStyles.body, 'text');
    assert.equal(copyStyles.output, 'text');
    assert.equal(copyStyles.text, '');
    assert.equal(copyStyles.title, '复制');
    assert.equal(copyStyles.aria, '复制');
    assert.equal(copyStyles.icons, 1);
    await page.evaluate(() => {
      window.__copiedTestOutput = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedTestOutput = text; } },
      });
    });
    await page.click('#test-results-copy-btn');
    await page.waitForFunction(() => window.__copiedTestOutput !== null);
    const copiedTestOutput = await page.evaluate(() => {
      const btn = document.getElementById('test-results-copy-btn');
      return {
        text: window.__copiedTestOutput,
        label: btn?.textContent?.trim() || '',
        title: btn?.getAttribute('title') || '',
        aria: btn?.getAttribute('aria-label') || '',
        icons: btn?.querySelectorAll('svg').length || 0,
      };
    });
    assert.equal(copiedTestOutput.text, 'Compiling hello.c\nRunning ./hello\nPASS: hello prints expected greeting');
    assert.equal(copiedTestOutput.label, '');
    assert.equal(copiedTestOutput.title, '已复制');
    assert.equal(copiedTestOutput.aria, '已复制');
    assert.equal(copiedTestOutput.icons, 1);
    await page.locator('#pane-test-results .test-result-output').click();
    await page.keyboard.press('Control+a');
    const resultSelection = await page.evaluate(() => {
      const selection = getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const body = document.getElementById('test-results-body');
      return {
        text: selection?.toString() || '',
        insideBody: Boolean(range && body.contains(range.commonAncestorContainer)),
      };
    });
    assert.equal(resultSelection.insideBody, true);
    assert.equal(
      resultSelection.text,
      'Compiling hello.c\nRunning ./hello\nPASS: hello prints expected greeting'
    );

    const resultsHandle = page.locator('#drag-h-results');
    assert.equal(await resultsHandle.isVisible(), true);
    const beforeResize = await page.evaluate(() => {
      const handle = document.getElementById('drag-h-results').getBoundingClientRect();
      const panel = document.getElementById('pane-test-results').getBoundingClientRect();
      const monaco = document.getElementById('monaco').getBoundingClientRect();
      return {
        handleX: handle.x + handle.width / 2,
        handleY: handle.y + handle.height / 2,
        panelHeight: panel.height,
        monacoHeight: monaco.height,
      };
    });
    await page.mouse.move(beforeResize.handleX, beforeResize.handleY);
    await page.mouse.down();
    await page.mouse.move(beforeResize.handleX, beforeResize.handleY - 150, { steps: 10 });
    const duringResize = await page.evaluate(() => ({
      active: document.getElementById('drag-h-results').classList.contains('active'),
      resizing: document.body.classList.contains('is-resizing'),
      cursor: document.body.style.cursor,
      panelHeight: document.getElementById('pane-test-results').getBoundingClientRect().height,
    }));
    assert.equal(duringResize.active, true);
    assert.equal(duringResize.resizing, true);
    assert.equal(duringResize.cursor, 'row-resize');
    assert.ok(duringResize.panelHeight > beforeResize.panelHeight + 100);
    await page.mouse.up();
    const afterResize = await page.evaluate(() => ({
      active: document.getElementById('drag-h-results').classList.contains('active'),
      resizing: document.body.classList.contains('is-resizing'),
      cursor: document.body.style.cursor,
      panelHeight: document.getElementById('pane-test-results').getBoundingClientRect().height,
      monacoHeight: document.getElementById('monaco').getBoundingClientRect().height,
      stored: localStorage.getItem('ml-results-h'),
      output: document.getElementById('test-results-body').textContent,
      headerVisible: document.querySelector('.test-results-head').getBoundingClientRect().height > 0,
    }));
    assert.equal(afterResize.active, false);
    assert.equal(afterResize.resizing, false);
    assert.equal(afterResize.cursor, '');
    assert.ok(afterResize.panelHeight > beforeResize.panelHeight + 100);
    assert.ok(afterResize.monacoHeight < beforeResize.monacoHeight - 100);
    assert.ok(afterResize.monacoHeight > 60);
    assert.ok(Math.abs(Number(afterResize.stored) - afterResize.panelHeight) <= 2);
    assert.ok(afterResize.output.includes('PASS: hello prints expected greeting'));
    assert.equal(afterResize.headerVisible, true);
    await screenshot('test-results-resized.png');

    // 拖回原高度，后续步骤继续使用默认布局。
    const movedHandle = await resultsHandle.boundingBox();
    const restoreY = movedHandle.y + movedHandle.height / 2;
    await page.mouse.move(beforeResize.handleX, restoreY);
    await page.mouse.down();
    await page.mouse.move(
      beforeResize.handleX,
      restoreY + (afterResize.panelHeight - beforeResize.panelHeight),
      { steps: 10 }
    );
    await page.mouse.up();
    const restoredPanelHeight = await page.locator('#pane-test-results').evaluate(el => el.getBoundingClientRect().height);
    assert.ok(Math.abs(restoredPanelHeight - beforeResize.panelHeight) < 4);

    await page.click('#test-results-close-btn');
    await page.waitForFunction(() => !document.getElementById('pane-test-results').classList.contains('visible'));
    const closedHeight = await page.evaluate(() => document.getElementById('monaco').getBoundingClientRect().height);
    assert.ok(closedHeight > openHeight);
    await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      mod.showTestResults({ passed: false, output: 'expected Hello, got nothing' });
    });
    await page.waitForSelector('#pane-test-results.visible', { timeout: 5000 });
    assert.equal((await page.locator('#test-result-badge').innerText()).trim(), 'FAIL');
    await page.locator('#step-dots .step-dot[title*="第 4 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '4 / 6');
    assert.equal(await page.locator('#pane-test-results').evaluate(el => el.classList.contains('visible')), false);
    assert.equal(await page.locator('#test-result-badge').isVisible(), false);
  });

  await test('刷新第一步不会闪现编辑区、文件树和终端', async () => {
    await page.locator('#step-dots .step-dot[title*="第 1 步"]').click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6');
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    await page.addInitScript(() => {
      window.__pendingPanelsVisible = false;
      const start = performance.now();
      const tick = () => {
        const visible = id => {
          const el = document.getElementById(id);
          return Boolean(el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0);
        };
        if (visible('editor-column') || visible('terminal-wrap')) {
          window.__pendingPanelsVisible = true;
        }
        const tree = document.getElementById('file-tree-panel');
        if (tree && tree.classList.contains('visible')) window.__pendingPanelsVisible = true;
        if (performance.now() - start < 2500) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6', null, { timeout: 15000 });
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.__pendingPanelsVisible), false);
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), true);
    assert.equal(await page.locator('#editor-column').isVisible(), false);
    assert.equal(await page.locator('#terminal-wrap').isVisible(), false);
  });

  await test('教程包 preview/ 静态资源在沙箱 iframe 中加载并支持主题变量', async () => {
    await createStaticPreviewFixture();
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    await page.fill('#tutorial-picker-search', STATIC_PREVIEW_ID);
    const row = page.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${STATIC_PREVIEW_ID}"]`);
    await row.waitFor({ timeout: 5000 });
    await row.click();
    await page.waitForFunction(() => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 1', null, { timeout: 15000 });
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const frame = page.frames().find(item => item !== page.mainFrame());
    assert.ok(frame, 'static preview iframe');
    await frame.waitForFunction(
      () => document.getElementById('app')?.textContent === 'static-preview-ready'
        && document.getElementById('module')?.textContent === 'module-ready'
        && document.getElementById('fetched')?.textContent === 'fetch-ready',
      null,
      { timeout: 15000 }
    );
    const srcdoc = await page.locator('#pane-web-preview iframe').getAttribute('srcdoc');
    const origin = new URL(page.url()).origin;
    assert.ok(srcdoc.includes(`<head><base href="${origin}/api/tutorials/zz-static-preview-test/preview/01-static/">`));
    assert.ok(srcdoc.includes('multilab-preview-theme'));
    assert.ok(srcdoc.includes('::-webkit-scrollbar-thumb'));
    assert.ok(srcdoc.includes('--ml-border-strong'));
    const style = await frame.evaluate(() => ({
      marginLeft: getComputedStyle(document.body).marginLeft,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--ml-accent').trim(),
      borderStrong: getComputedStyle(document.documentElement).getPropertyValue('--ml-border-strong').trim(),
      themeCss: document.getElementById('multilab-preview-theme')?.textContent || '',
    }));
    assert.equal(style.marginLeft, '7px');
    assert.ok(style.accent.length > 0);
    assert.ok(style.borderStrong.length > 0);
    assert.ok(style.themeCss.includes('::-webkit-scrollbar { width: 10px; height: 10px; }'));
    assert.ok(style.themeCss.includes('::-webkit-scrollbar-thumb'));
    assert.equal(
      await page.locator('#pane-web-preview iframe').getAttribute('sandbox'),
      'allow-scripts'
    );
    assert.equal(await page.locator('#preview-column').evaluate(el => el.classList.contains('visible')), true);

    const bridgeScope = await page.evaluate(async () => {
      const mod = await import('/js/state.js');
      return {
        tutorialId: mod.currentTutorialKey(),
        stepId: mod.currentStepObj()?.id || null,
        generation: mod.state.currentStepAccess?.generation ?? null,
        sessionEpoch: mod.state.sessionEpoch ?? null,
      };
    });
    await frame.waitForFunction(
      scope => window.__bridge?.lastSnapshot?.channel === 'multilab-preview-v1'
        && window.__bridge.lastSnapshot.scope?.tutorialId === scope.tutorialId
        && window.__bridge.lastSnapshot.scope?.stepId === scope.stepId
        && window.__bridge.lastSnapshot.scope?.generation === scope.generation
        && window.__bridge.lastSnapshot.step?.id === scope.stepId,
      bridgeScope,
      { timeout: 15000 }
    );
    const initialBridge = await frame.evaluate(() => ({
      version: window.__bridge.lastSnapshot.version,
      commandBusy: window.__bridge.lastSnapshot.commandBusy,
      workspace: window.__bridge.lastSnapshot.workspace,
      liveState: window.__bridge.lastSnapshot.liveState,
      progress: window.__bridge.lastSnapshot.progress?.current_step || null,
      apiChannel: window.MultiLabPreview?.channel || null,
    }));
    assert.equal(initialBridge.version, 1);
    assert.equal(initialBridge.commandBusy, false);
    assert.equal(initialBridge.workspace, null);
    assert.equal(initialBridge.liveState, null);
    assert.equal(initialBridge.apiChannel, 'multilab-preview-v1');

    services.eventBus.publish({
      type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
      tutorialId: bridgeScope.tutorialId,
      stepId: bridgeScope.stepId,
      generation: bridgeScope.generation,
      data: {
        reason: 'files-written',
        changes: { added: ['note.txt'], removed: [] },
      },
    });
    services.eventBus.publish({
      type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
      tutorialId: bridgeScope.tutorialId,
      stepId: bridgeScope.stepId,
      generation: Number(bridgeScope.generation || 0) + 999,
      data: { reason: 'changed' },
    });
    services.eventBus.publish({
      type: TUTORIAL_EVENT.LIVE_STATE_CHANGED,
      tutorialId: bridgeScope.tutorialId,
      stepId: bridgeScope.stepId,
      generation: bridgeScope.generation,
      data: {
        ok: true,
        source: 'workspace',
        state: { lines: 2, bytes: 10 },
        format: 'json',
        reason: 'preview-bridge-state',
        error: null,
        exitCode: 0,
        durationMs: 4,
      },
    });
    services.eventBus.publish({
      type: TUTORIAL_EVENT.LIVE_STATE_CHANGED,
      tutorialId: bridgeScope.tutorialId,
      stepId: bridgeScope.stepId,
      generation: Number(bridgeScope.generation || 0) + 999,
      data: {
        ok: true,
        source: 'workspace',
        state: { stale: true },
        format: 'json',
        reason: 'stale-state',
        error: null,
        exitCode: null,
        durationMs: 1,
      },
    });
    await frame.waitForFunction(
      () => window.__bridge.events.some(
        event => event.type === 'workspace.changed'
          && event.data?.reason === 'files-written'
          && event.data?.changes?.added?.[0] === 'note.txt'
      ) && window.__bridge.events.some(
        event => event.type === 'live_state.changed'
          && event.data?.state?.lines === 2
      ),
      null,
      { timeout: 10000 }
    );
    await page.waitForTimeout(120);
    const bridgeEvents = await frame.evaluate(() => window.__bridge.events.map(event => ({
      type: event.type,
      reason: event.data?.reason || null,
      tutorialId: event.tutorialId,
      stepId: event.stepId,
      generation: event.generation,
    })));
    assert.equal(bridgeEvents.some(event => event.reason === 'changed'), false);
    assert.ok(bridgeEvents.every(event => event.tutorialId === bridgeScope.tutorialId
      && event.stepId === bridgeScope.stepId
      && event.generation === bridgeScope.generation));

    const refreshResult = await frame.evaluate(async () => {
      const snapshot = await window.MultiLabPreview.refresh();
      const denied = await window.MultiLabPreview.request('run-command', { command: 'run' })
        .then(() => null, error => error.message);
      return {
        scope: snapshot?.scope || null,
        workspaceReason: snapshot?.workspace?.reason || null,
        liveState: snapshot?.liveState || null,
        liveStateEvents: window.__bridge.events.filter(event => event.type === 'live_state.changed').length,
        denied,
      };
    });
    assert.deepEqual(refreshResult.scope, bridgeScope);
    assert.equal(refreshResult.workspaceReason, 'files-written');
    assert.equal(refreshResult.liveState?.state?.lines, 2);
    assert.equal(refreshResult.liveState?.source, 'workspace');
    assert.equal(refreshResult.liveState?.reason, 'preview-bridge-state');
    assert.equal(refreshResult.liveStateEvents, 1);
    assert.equal(refreshResult.denied, 'request_not_allowed');

    const previewBtn = page.locator('#preview-btn');
    assert.equal(await previewBtn.isVisible(), true);
    assert.equal(await previewBtn.isEnabled(), true);
    assert.equal(await previewBtn.getAttribute('title'), '重新加载当前步骤的静态预览页面');
    assert.equal(await previewBtn.getAttribute('aria-label'), '重新加载当前步骤的静态预览页面');

    const readyCheck = () => document.getElementById('app')?.textContent === 'static-preview-ready'
      && document.getElementById('module')?.textContent === 'module-ready'
      && document.getElementById('fetched')?.textContent === 'fetch-ready';

    await page.evaluate(() => { document.querySelector('#pane-web-preview iframe').dataset.oldPreview = '1'; });
    await previewBtn.click();
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#pane-web-preview iframe');
      return Boolean(iframe && iframe.dataset.oldPreview !== '1');
    }, null, { timeout: 15000 });
    const reloaded = page.frames().find(item => item !== page.mainFrame());
    assert.ok(reloaded, 'reloaded static preview iframe');
    await reloaded.waitForFunction(readyCheck, null, { timeout: 15000 });

    const commandSrcdoc = await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      await mod.showPreviewContent({
        output: 'MULTILAB_PREVIEW_HTML\n<!doctype html><html><head></head><body>'
          + '<div id="app">loading</div><div id="module"></div><div id="fetched"></div>'
          + '<script src="app.js"></script><script type="module" src="components/module.js"></script>'
          + '</body></html>',
      });
      return document.querySelector('#pane-web-preview iframe').getAttribute('srcdoc');
    });
    assert.ok(commandSrcdoc.includes(
      `<base href="${origin}/api/tutorials/zz-static-preview-test/preview/01-static/">`
    ));
    const commandFrame = page.frames().find(item => item !== page.mainFrame());
    assert.ok(commandFrame, 'command preview iframe');
    await commandFrame.waitForFunction(readyCheck, null, { timeout: 15000 });

    await page.evaluate(() => { document.querySelector('#pane-web-preview iframe').dataset.oldPreview = '2'; });
    await previewBtn.click();
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#pane-web-preview iframe');
      return Boolean(iframe && iframe.dataset.oldPreview !== '2');
    }, null, { timeout: 15000 });
    const restored = page.frames().find(item => item !== page.mainFrame());
    assert.ok(restored, 'restored static preview iframe');
    await restored.waitForFunction(readyCheck, null, { timeout: 15000 });

    const urlPreview = await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      const url = `${location.origin}/api/tutorials/zz-static-preview-test/preview/01-static/`;
      await mod.showPreviewContent({ output: `MULTILAB_PREVIEW_URL=${url}` });
      const iframe = document.querySelector('#pane-web-preview iframe');
      const headLink = document.getElementById('preview-head-url');
      return {
        expected: url,
        src: iframe?.getAttribute('src') || '',
        sandbox: iframe?.getAttribute('sandbox') || '',
        link: headLink?.textContent || '',
        linkHref: headLink?.getAttribute('href') || '',
        linkHidden: headLink?.hidden,
      };
    });
    assert.equal(urlPreview.src, urlPreview.expected);
    assert.equal(urlPreview.sandbox, 'allow-scripts allow-forms allow-popups');
    assert.equal(urlPreview.link, urlPreview.expected);
    assert.equal(urlPreview.linkHref, urlPreview.expected);
    assert.equal(urlPreview.linkHidden, false);
    await page.evaluate(() => { document.querySelector('#pane-web-preview iframe').dataset.urlPreview = '1'; });
    await previewBtn.click();
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#pane-web-preview iframe');
      return Boolean(iframe && iframe.dataset.urlPreview !== '1');
    }, null, { timeout: 15000 });
    const restoredAfterUrl = page.frames().find(item => item !== page.mainFrame());
    assert.ok(restoredAfterUrl, 'restored static preview after URL preview');
    await restoredAfterUrl.waitForFunction(readyCheck, null, { timeout: 15000 });
    const restoredHeader = await page.evaluate(() => {
      const link = document.getElementById('preview-head-url');
      return { hidden: link?.hidden, text: link?.textContent || '' };
    });
    assert.equal(restoredHeader.hidden, true);
    assert.equal(restoredHeader.text, '');

    const liveStates = await page.evaluate(async () => {
      const mod = await import('/js/preview-controller.js');
      const pane = document.getElementById('pane-web-preview');
      const liveUrl = 'http://127.0.0.1:61234/live?x=1';
      const realFetch = window.fetch.bind(window);
      let fetchCalls = 0;
      let failCalls = 0;
      window.fetch = async (url) => {
        fetchCalls += 1;
        if (failCalls > 0) {
          failCalls -= 1;
          throw new TypeError('Failed to fetch');
        }
        return { ok: true, url: String(url) };
      };
      const headLink = () => document.getElementById('preview-head-url');
      const visibleHeadUrl = () => {
        const link = headLink();
        return link && !link.hidden ? (link.textContent || '') : '';
      };
      const waitForLink = async (expected) => {
        for (let i = 0; i < 200; i += 1) {
          if (visibleHeadUrl() === expected) return expected;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return visibleHeadUrl();
      };
      try {
        mod.resetPreviewContent();
        mod.showLivePreviewState({ state: 'ready', url: liveUrl, forwarded: true });
        await waitForLink(liveUrl);
        const forwardedSrc = pane.querySelector('iframe')?.getAttribute('src') || '';
        const forwardedSandbox = pane.querySelector('iframe')?.getAttribute('sandbox') || '';
        const forwardedHeadUrl = visibleHeadUrl();
        const forwardedTitle = headLink()?.getAttribute('title') || '';
        const forwardedBodyNote = pane.innerText;
        mod.showLivePreviewState({ state: 'ready', url: 'http://127.0.0.1:61237/wrong', step: '99-nope' });
        await new Promise(resolve => setTimeout(resolve, 30));
        const wrongStepSrc = pane.querySelector('iframe')?.getAttribute('src') || '';
        mod.showLivePreviewState({ state: 'ready', url: 'http://127.0.0.1:61235/direct', forwarded: false });
        await waitForLink('http://127.0.0.1:61235/direct');
        const directSrc = pane.querySelector('iframe')?.getAttribute('src') || '';
        const directHeadUrl = visibleHeadUrl();
        const directTitle = headLink()?.getAttribute('title') || '';
        const directBodyNote = pane.innerText;
        mod.showLivePreviewState({ state: 'error', code: 'preview_forward_failed', detail: 'detail' });
        const errorText = pane.innerText;
        const errorHeadHidden = Boolean(headLink()?.hidden);
        const errorTitleCleared = !headLink()?.hasAttribute('title');
        mod.showLivePreviewState({ state: 'stopped' });
        const stoppedText = pane.innerText;
        const stoppedIframes = pane.querySelectorAll('iframe').length;
        const stoppedHeadHidden = Boolean(headLink()?.hidden);
        const stoppedTitleCleared = !headLink()?.hasAttribute('title');
        mod.showLivePreviewState({ state: 'ready', url: 'http://127.0.0.1:61236/again', forwarded: true });
        await new Promise(resolve => setTimeout(resolve, 20));
        mod.clearLivePreview();
        const clearedText = pane.innerText;
        const clearedIframes = pane.querySelectorAll('iframe').length;
        const clearedHeadHidden = Boolean(headLink()?.hidden);
        const clearedTitleCleared = !headLink()?.hasAttribute('title');

        failCalls = 2;
        fetchCalls = 0;
        const retryUrl = 'http://127.0.0.1:61238/retry';
        mod.resetPreviewContent();
        mod.showLivePreviewState({ state: 'ready', url: retryUrl, forwarded: false });
        await new Promise(resolve => setTimeout(resolve, 20));
        const retryBeforeReady = visibleHeadUrl();
        await waitForLink(retryUrl);
        const retryCalls = fetchCalls;
        const retrySrc = pane.querySelector('iframe')?.getAttribute('src') || '';
        const retryHeadUrl = visibleHeadUrl();
        const retryTitle = headLink()?.getAttribute('title') || '';

        fetchCalls = 0;
        window.fetch = async () => {
          fetchCalls += 1;
          throw new TypeError('Failed to fetch');
        };
        const cancelUrl = 'http://127.0.0.1:61239/cancel';
        mod.resetPreviewContent();
        mod.showLivePreviewState({ state: 'ready', url: cancelUrl, forwarded: false });
        await new Promise(resolve => setTimeout(resolve, 30));
        mod.showLivePreviewState({ state: 'stopped' });
        await new Promise(resolve => setTimeout(resolve, 20));
        const cancelCallsAtStop = fetchCalls;
        await new Promise(resolve => setTimeout(resolve, 260));
        const cancelCallsAfterWait = fetchCalls;
        const cancelText = pane.innerText;
        const cancelLink = visibleHeadUrl();
        const cancelTitleCleared = !headLink()?.hasAttribute('title');
        const cancelIframes = pane.querySelectorAll('iframe').length;

        return {
          liveUrl,
          forwardedSrc,
          forwardedSandbox,
          forwardedHeadUrl,
          forwardedTitle,
          forwardedBodyNote,
          wrongStepSrc,
          directSrc,
          directHeadUrl,
          directTitle,
          directBodyNote,
          errorText,
          errorHeadHidden,
          errorTitleCleared,
          stoppedText,
          stoppedIframes,
          stoppedHeadHidden,
          stoppedTitleCleared,
          clearedText,
          clearedIframes,
          clearedHeadHidden,
          clearedTitleCleared,
          retryBeforeReady,
          retryUrl,
          retryCalls,
          retrySrc,
          retryHeadUrl,
          retryTitle,
          cancelUrl,
          cancelCallsAtStop,
          cancelCallsAfterWait,
          cancelText,
          cancelLink,
          cancelTitleCleared,
          cancelIframes,
        };
      } finally {
        window.fetch = realFetch;
      }
    });
    assert.equal(liveStates.forwardedSrc, liveStates.liveUrl);
    assert.equal(liveStates.forwardedSandbox, 'allow-scripts allow-forms allow-popups allow-same-origin');
    assert.equal(liveStates.forwardedHeadUrl, liveStates.liveUrl);
    assert.ok(liveStates.forwardedTitle.startsWith(`${liveStates.liveUrl}\n`));
    assert.ok(liveStates.forwardedTitle.includes('本机临时端口'));
    assert.ok(!liveStates.forwardedBodyNote.includes('本机临时端口'));
    assert.equal(liveStates.wrongStepSrc, liveStates.liveUrl);
    assert.equal(liveStates.directSrc, 'http://127.0.0.1:61235/direct');
    assert.equal(liveStates.directHeadUrl, 'http://127.0.0.1:61235/direct');
    assert.equal(liveStates.directTitle, 'http://127.0.0.1:61235/direct');
    assert.ok(!liveStates.directBodyNote.includes('本机临时端口'));
    assert.ok(liveStates.errorText.includes('实时预览启动失败'));
    assert.ok(liveStates.errorText.includes('建立预览端口转发失败'));
    assert.ok(liveStates.errorText.includes('127.0.0.1'));
    assert.equal(liveStates.errorHeadHidden, true);
    assert.equal(liveStates.errorTitleCleared, true);
    assert.ok(liveStates.stoppedText.includes('MULTILAB_PREVIEW_URL'));
    assert.equal(liveStates.stoppedIframes, 0);
    assert.equal(liveStates.stoppedHeadHidden, true);
    assert.equal(liveStates.stoppedTitleCleared, true);
    assert.ok(liveStates.clearedText.includes('MULTILAB_PREVIEW_URL'));
    assert.equal(liveStates.clearedIframes, 0);
    assert.equal(liveStates.clearedHeadHidden, true);
    assert.equal(liveStates.clearedTitleCleared, true);
    assert.equal(liveStates.retryBeforeReady, '');
    assert.equal(liveStates.retryCalls, 3);
    assert.equal(liveStates.retrySrc, liveStates.retryUrl);
    assert.equal(liveStates.retryHeadUrl, liveStates.retryUrl);
    assert.equal(liveStates.retryTitle, liveStates.retryUrl);
    assert.equal(liveStates.cancelIframes, 0);
    assert.equal(liveStates.cancelLink, '');
    assert.equal(liveStates.cancelTitleCleared, true);
    assert.ok(liveStates.cancelText.includes('MULTILAB_PREVIEW_URL'));
    assert.equal(liveStates.cancelCallsAfterWait, liveStates.cancelCallsAtStop);

    await previewBtn.click();
    await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
    const restoredAfterLive = page.frames().find(item => item !== page.mainFrame());
    assert.ok(restoredAfterLive, 'restored static preview after live preview states');
    await restoredAfterLive.waitForFunction(readyCheck, null, { timeout: 15000 });
    await fs.rm(STATIC_PREVIEW_DIR, { recursive: true, force: true });
  });

  await test('trace-stress-lab 第 5 步 live_state 随保存自动刷新预览', async () => {
    await createLiveStatePreviewFixture();
    try {
      await page.click('#tutorial-picker-btn');
      await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await page.fill('#tutorial-picker-search', LIVE_STATE_PREVIEW_ID);
      const row = page.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${LIVE_STATE_PREVIEW_ID}"]`);
      await row.waitFor({ timeout: 5000 });
      await row.click();
      await page.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 1',
        null,
        { timeout: 15000 }
      );
      await page.waitForFunction(
        () => document.getElementById('pane-web-preview')?.textContent?.includes('预览内容会显示在这里'),
        null,
        { timeout: 15000 }
      );
      assert.equal(await page.locator('#pane-web-preview iframe').count(), 0);
      await page.click('#preview-btn');
      await page.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
      const liveFrame = () => page.frames().find(item => item !== page.mainFrame());
      const liveStateText = () => liveFrame().evaluate(() => ({
        rows: document.getElementById('rows')?.textContent,
        total: document.getElementById('total')?.textContent,
        todo: document.getElementById('todo')?.textContent,
        ready: document.getElementById('ready')?.textContent,
        status: document.getElementById('status')?.textContent,
      }));
      await liveFrame().waitForFunction(() => (
        document.getElementById('rows')?.textContent === '4'
        && document.getElementById('total')?.textContent === '100.0'
        && document.getElementById('todo')?.textContent === '1'
      ), null, { timeout: 15000 });
      const initial = await liveStateText();
      assert.ok(initial.status.includes('已更新'), initial.status);

      await page.click('#tab-show-tree-btn');
      await page.waitForSelector('#file-tree-panel .file-tree-item.file');
      await page.locator('#file-tree-panel .file-tree-item.file', { hasText: 'rows.csv' }).click();
      await page.waitForFunction(() => document.querySelector('#file-tabs .tab.active')?.dataset.fileName === 'data/rows.csv');
      await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        state.editor.setValue(`${state.editor.getValue().trimEnd()}\nepsilon,50\n`);
      });
      const savedCsv = page.waitForResponse(resp => (
        resp.url().endsWith('/api/steps/save') && resp.request().method() === 'POST'
      ));
      await page.keyboard.press('Control+s');
      await savedCsv;
      await liveFrame().waitForFunction(() => (
        document.getElementById('rows')?.textContent === '5'
        && document.getElementById('total')?.textContent === '150.0'
      ), null, { timeout: 15000 });
      const afterCsv = await liveStateText();
      assert.ok(afterCsv.status.includes('workspace-changed'), afterCsv.status);

      await page.locator('#file-tree-panel .file-tree-item.file', { hasText: 'render.py' }).click();
      await page.waitForFunction(() => document.querySelector('#file-tabs .tab.active')?.dataset.fileName === 'render.py');
      await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        state.editor.setValue(state.editor.getValue().replace(
          'total = 0.0  # TODO: 用所有数值求和替换 0.0',
          'total = sum(value for _, value in rows)'
        ));
      });
      const savedPy = page.waitForResponse(resp => (
        resp.url().endsWith('/api/steps/save') && resp.request().method() === 'POST'
      ));
      await page.click('#preview-btn');
      await savedPy;
      await page.waitForFunction(
        () => Boolean(document.querySelector('#pane-web-preview iframe')),
        null,
        { timeout: 15000 }
      );
      const previewDeadline = Date.now() + 15000;
      let previewUpdated = false;
      while (Date.now() < previewDeadline && !previewUpdated) {
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          try {
            previewUpdated = await frame.evaluate(() => (
              document.getElementById('todo')?.textContent === '0'
              && document.getElementById('ready')?.textContent === '就绪'
            ));
          } catch {
            // Frame may still be loading or replaced.
          }
          if (previewUpdated) break;
        }
        if (!previewUpdated) await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(previewUpdated, 'preview button saves the editor and refreshes live state');
    } finally {
      await fs.rm(LIVE_STATE_PREVIEW_DIR, { recursive: true, force: true });
    }
  });

  await test('教程包 preview 命令可生成多文件资源并在沙箱 iframe 中加载', async () => {
    await createGeneratedPreviewFixture();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-generated-'));
    let isoServer = null;
    let isoWss = null;
    let isoContext = null;
    let isoServices = null;
    try {
      const isoConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(tmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      isoServices = createServices(isoConfig, { localLabSupported: () => true });
      const home = path.join(tmp, 'home');
      const workspaceLink = path.join(home, '.multilab', 'workspace');
      const provider = new LocalRuntimeProvider({
        workspaceDir: isoConfig.workspaceDir,
        hostSavesDir: isoConfig.hostSavesDir,
        workspaceLink,
      });
      const scriptsDir = path.join(tmp, 'scripts');
      await fs.mkdir(scriptsDir, { recursive: true });
      provider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
      isoServices.runtimeManager.registerProvider(provider);
      await isoServices.environmentStore.write('local');
      const isoRuntime = await startRuntimeServer(isoServices, { startExternalWatch: false });
      assert.equal(isoServices.runtimeManager.hasSession(), true);
      isoServer = isoRuntime.server;
      isoWss = isoRuntime.wss;
      const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
      isoContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const genPage = await isoContext.newPage();
      const genErrors = [];
      const genConsoleErrors = [];
      genPage.on('pageerror', err => genErrors.push(err.message));
      genPage.on('console', msg => {
        if (msg.type() === 'error') genConsoleErrors.push(msg.text());
      });

      async function selectFixture(targetPage) {
        await targetPage.goto(isoBase, { waitUntil: 'domcontentloaded' });
        await targetPage.waitForSelector('#step-now b', { timeout: 15000 });
        await targetPage.click('#tutorial-picker-btn');
        await targetPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
        await targetPage.fill('#tutorial-picker-search', GENERATED_PREVIEW_ID);
        const row = targetPage.locator(
          `#tutorial-picker-list .tutorial-picker-item[data-key="${GENERATED_PREVIEW_ID}"]`
        );
        await row.waitFor({ timeout: 5000 });
        await row.click();
        await targetPage.waitForFunction(
          () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 1',
          null,
          { timeout: 15000 }
        );
        await targetPage.waitForFunction(() => {
          const btn = document.getElementById('preview-btn');
          return Boolean(btn && btn.offsetParent !== null && !btn.disabled);
        }, null, { timeout: 15000 });
      }

      await selectFixture(genPage);
      await genPage.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
      const autoStaticFrame = genPage.frames().find(item => item !== genPage.mainFrame());
      assert.ok(autoStaticFrame, 'static preview iframe auto-loads even with a preview command');
      await autoStaticFrame.waitForFunction(
        () => document.getElementById('static')?.textContent === 'static-auto-load',
        null,
        { timeout: 15000 }
      );
      await genPage.evaluate(() => {
        document.querySelector('#pane-web-preview iframe').dataset.oldPreview = 'auto-static';
      });
      await genPage.click('#preview-btn');
      await genPage.waitForFunction(() => {
        const iframe = document.querySelector('#pane-web-preview iframe');
        return Boolean(iframe && iframe.dataset.oldPreview !== 'auto-static');
      }, null, { timeout: 15000 });
      const frame = genPage.frames().find(item => item !== genPage.mainFrame());
      assert.ok(frame, 'generated preview iframe');
      await frame.waitForFunction(
        () => document.getElementById('app')?.textContent === 'generated-preview-ready'
          && document.getElementById('module')?.textContent === 'generated-module-ready'
          && document.getElementById('fetched')?.textContent === 'generated-fetch-ready',
        null,
        { timeout: 15000 }
      );
      const origin = new URL(genPage.url()).origin;
      const srcdoc = await genPage.locator('#pane-web-preview iframe').getAttribute('srcdoc');
      assert.ok(srcdoc.includes(
        `<base href="${origin}/api/tutorials/${GENERATED_PREVIEW_ID}/generated-preview/01-generated/">`
      ));
      assert.ok(srcdoc.includes('multilab-preview-theme'));
      assert.equal(
        await genPage.locator('#pane-web-preview iframe').getAttribute('sandbox'),
        'allow-scripts'
      );
      const styles = await frame.evaluate(() => ({
        marginLeft: getComputedStyle(document.body).marginLeft,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--ml-accent').trim(),
        app: document.getElementById('app')?.textContent || '',
      }));
      assert.equal(styles.marginLeft, '9px');
      assert.ok(styles.accent.length > 0);
      assert.equal(styles.app, 'generated-preview-ready');
      assert.equal(
        (await genPage.locator('#preview-btn').getAttribute('title')),
        '运行当前步骤的预览命令，在右侧查看效果'
      );

      const htmlOverride = await genPage.evaluate(async () => {
        const mod = await import('/js/preview-controller.js');
        await mod.showPreviewContent({
          output: 'MULTILAB_PREVIEW_HTML\n<!doctype html><html><head></head><body><div id="override">html-wins</div></body></html>',
          preview: { kind: 'directory', entry: 'index.html' },
        });
        return document.querySelector('#pane-web-preview iframe')?.getAttribute('srcdoc') || '';
      });
      assert.ok(htmlOverride.includes('html-wins'));
      assert.ok(!htmlOverride.includes('/generated-preview/'));
      const overrideFrame = genPage.frames().find(item => item !== genPage.mainFrame());
      assert.ok(overrideFrame);
      await overrideFrame.waitForFunction(
        () => document.getElementById('override')?.textContent === 'html-wins',
        null,
        { timeout: 15000 }
      );

      const urlOverride = await genPage.evaluate(async () => {
        const mod = await import('/js/preview-controller.js');
        const url = `${location.origin}/api/tutorials/${'zz-generated-preview-ui-test'}/preview/01-generated/`;
        await mod.showPreviewContent({
          output: `MULTILAB_PREVIEW_URL=${url}`,
          preview: { kind: 'directory', entry: 'index.html' },
        });
        const iframe = document.querySelector('#pane-web-preview iframe');
        return {
          expected: url,
          src: iframe?.getAttribute('src') || '',
          sandbox: iframe?.getAttribute('sandbox') || '',
        };
      });
      assert.equal(urlOverride.src, urlOverride.expected);
      assert.equal(urlOverride.sandbox, 'allow-scripts allow-forms allow-popups');

      await genPage.evaluate(() => { document.querySelector('#pane-web-preview iframe').dataset.oldPreview = '3'; });
      await genPage.click('#preview-btn');
      await genPage.waitForFunction(() => {
        const iframe = document.querySelector('#pane-web-preview iframe');
        return Boolean(iframe && iframe.dataset.oldPreview !== '3');
      }, null, { timeout: 15000 });
      const restored = genPage.frames().find(item => item !== genPage.mainFrame());
      assert.ok(restored, 'restored generated preview iframe');
      await restored.waitForFunction(
        () => document.getElementById('app')?.textContent === 'generated-preview-ready',
        null,
        { timeout: 15000 }
      );
      assert.deepEqual(genErrors, []);
      assert.deepEqual(genConsoleErrors, []);

      const errPage = await isoContext.newPage();
      try {
        await errPage.route(
          /\/api\/tutorials\/[^/]+\/generated-preview\/[^/]+\/index\.html$/,
          route => route.abort('failed')
        );
        await selectFixture(errPage);
        await errPage.click('#preview-btn');
        const card = errPage.locator('#pane-web-preview .aux-empty.error .state-card.state-error');
        await card.waitFor({ timeout: 15000 });
        const text = await card.innerText();
        assert.ok(text.includes('动态生成预览加载失败'));
        assert.ok(text.includes('$MULTILAB_PREVIEW_DIR'));
        assert.equal(await errPage.locator('#pane-web-preview .preview-output').count(), 0);
      } finally {
        await errPage.close().catch(() => {});
      }
    } finally {
      await isoContext?.close().catch(() => {});
      if (isoWss) {
        for (const client of isoWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => isoWss.close(resolve));
      }
      if (isoServer) {
        await new Promise(resolve => {
          isoServer.close(resolve);
          isoServer.closeAllConnections?.();
        });
      }
      await isoServices?.runtimeManager.clearSession().catch(() => {});
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(GENERATED_PREVIEW_DIR, { recursive: true, force: true });
    }
  });

  await test('刷新后记住上次打开的教程', async () => {
    await page.click('#tutorial-picker-btn');
    await page.waitForSelector('#tutorial-picker-pop:not([hidden])');
    await page.fill('#tutorial-picker-search', 'web-preview-lab');
    const row = page.locator('#tutorial-picker-list .tutorial-picker-item[data-key="web-preview-lab"]');
    await row.waitFor({ timeout: 5000 });
    await row.click();
    await page.waitForFunction(() => (
      (document.getElementById('tutorial-picker-label')?.textContent || '').includes('Web')
    ), null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('ml-last-tutorial')), 'web-preview-lab');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => (
      (document.getElementById('tutorial-picker-label')?.textContent || '').includes('Web')
      && (document.getElementById('tutorial-content')?.textContent || '').trim().length > 0
    ), null, { timeout: 15000 });
    await page.waitForFunction(() => (
      (document.getElementById('step-now')?.textContent || '').includes('/')
    ), null, { timeout: 15000 });
  });

  await test('教程运行要求未满足时环境按钮变红并说明原因', async () => {
    const pattern = '**/api/diagnostics**';
    const blockedRoute = async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.runtime = {
        ...data.runtime,
        readiness: {
          ready: false,
          status: 'blocked',
          issues: [
            { code: 'tool_missing', kind: 'tool', name: 'iverilog', requirement: '>=11' },
            { code: 'package_missing', kind: 'package', manager: 'python', name: 'numpy' },
          ],
        },
      };
      await route.fulfill({
        status: response.status(),
        contentType: 'application/json',
        body: JSON.stringify(data),
      });
    };
    await page.route(pattern, blockedRoute);
    try {
      await page.evaluate(async () => {
        const { refreshDiagnosticsPane } = await import('/js/diagnostics.js');
        const { currentTutorialKey } = await import('/js/state.js');
        await refreshDiagnosticsPane(currentTutorialKey(), { force: true });
      });
      const btn = page.locator('#diag-btn');
      assert.equal(await btn.evaluate(el => el.classList.contains('is-offline')), true);
      assert.equal(await btn.getAttribute('data-runtime-state'), 'blocked');
      const title = await btn.getAttribute('title');
      assert.ok(title.includes('当前实验机环境不满足教程要求'));
      assert.ok(title.includes('缺少工具 iverilog'));
      assert.ok(title.includes('缺少包 python:numpy'));
      assert.equal(await btn.getAttribute('aria-label'), title);
      await page.click('#diag-btn');
      await page.waitForFunction(
        () => document.getElementById('env-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
      await page.waitForSelector('.diag-hero .diag-chip');
      assert.equal((await page.locator('.diag-hero .diag-chip').innerText()).trim(), '未就绪');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('env-menu')?.classList.contains('open'));
    } finally {
      await page.unroute(pattern, blockedRoute);
      await page.evaluate(async () => {
        const { refreshDiagnosticsPane } = await import('/js/diagnostics.js');
        const { currentTutorialKey } = await import('/js/state.js');
        await refreshDiagnosticsPane(currentTutorialKey(), { force: true });
      });
    }
    assert.equal(await page.locator('#diag-btn').getAttribute('data-runtime-state'), 'ready');
  });

  await test('离线只读模式可看教程、只读代码和静态预览并从环境入口查看要求', async () => {
    const offlineTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-offline-'));
    let offlineWss = null;
    let offlineServer = null;
    let offlineContext = null;
    const offlineErrors = [];
    const offlineConsoleErrors = [];
    try {
      const offlineConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(offlineTmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      const offlineServices = createServices(offlineConfig, { localLabSupported: () => false });
      const offlineRuntime = await startRuntimeServer(offlineServices, { startExternalWatch: false });
      offlineServer = offlineRuntime.server;
      offlineWss = offlineRuntime.wss;
      const offlineBase = `http://127.0.0.1:${offlineServer.address().port}`;

      offlineContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const offlinePage = await offlineContext.newPage();
      offlinePage.on('pageerror', err => offlineErrors.push(err.message));
      offlinePage.on('console', msg => {
        if (msg.type() === 'error') offlineConsoleErrors.push(msg.text());
      });

      await offlinePage.goto(offlineBase, { waitUntil: 'domcontentloaded' });
      await offlinePage.waitForSelector('#step-now b', { timeout: 15000 });

      await offlinePage.click('#tutorial-picker-btn');
      await offlinePage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await offlinePage.fill('#tutorial-picker-search', 'c-debug-lab');
      const tutorialRow = offlinePage.locator(
        '#tutorial-picker-list .tutorial-picker-item[data-key="c-debug-lab"]'
      );
      await tutorialRow.waitFor({ timeout: 10000 });
      await tutorialRow.click();
      await offlinePage.waitForFunction(() => (
        (document.getElementById('tutorial-picker-label')?.textContent || '').includes('C 语言实验')
      ), null, { timeout: 15000 });

      await offlinePage.waitForSelector(
        '#step-dots .step-dot[title*="第 2 步"]',
        { timeout: 15000 }
      );
      await offlinePage.locator('#step-dots .step-dot[title*="第 2 步"]').click();
      await offlinePage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6',
        null,
        { timeout: 15000 }
      );
      await offlinePage.waitForSelector('#file-tabs .tab[data-file-name="hello.c"]', { timeout: 15000 });

      const editorState = await offlinePage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          readOnly: state.editor?.getOption(monaco.editor.EditorOption.readOnly),
          value: state.editor?.getValue() || '',
          tabs: state.currentFiles.map(file => file.name),
          runtimeAvailable: state.currentStepAccess?.runtime_available,
          editable: state.currentStepAccess?.editable,
          termDisableStdin: state.term?.options?.disableStdin,
        };
      });
      assert.equal(editorState.readOnly, true);
      assert.match(editorState.value, /int main/);
      assert.ok(editorState.tabs.includes('hello.c'));
      assert.equal(editorState.runtimeAvailable, false);
      assert.equal(editorState.editable, false);
      assert.equal(editorState.termDisableStdin, true);

      assert.equal(await offlinePage.locator('.panel-access-notice').count(), 0);
      assert.equal(await offlinePage.locator('#editor-access-notice, #terminal-access-notice').count(), 0);
      assert.equal(await offlinePage.locator('#terminal-access-hint').count(), 0);
      assert.equal(await offlinePage.locator('#editor-column').getAttribute('data-access-reason'), 'offline');
      assert.equal(await offlinePage.locator('#terminal-wrap').getAttribute('data-access-reason'), 'offline');
      const offlineEditorLabel = await offlinePage.locator('#editor-column').getAttribute('title');
      const offlineTerminalLabel = await offlinePage.locator('#terminal-wrap').getAttribute('title');
      assert.ok(offlineEditorLabel.includes('只读模式'));
      assert.ok(offlineTerminalLabel.includes('尚未连接实验机'));
      assert.equal(await offlinePage.locator('#editor-column').getAttribute('aria-label'), offlineEditorLabel);
      assert.equal(await offlinePage.locator('#terminal-wrap').getAttribute('aria-label'), offlineTerminalLabel);
      assert.equal(await offlinePage.locator('#env-runtime-dot').count(), 0);
      assert.equal(await offlinePage.locator('#diag-btn').evaluate(el => el.classList.contains('is-offline')), true);
      assert.equal(await offlinePage.locator('#diag-btn').getAttribute('data-runtime-state'), 'offline');
      assert.ok((await offlinePage.locator('#diag-btn').getAttribute('title')).includes('尚未连接实验机'));

      const panelLayout = await offlinePage.evaluate(() => {
        const editorBody = document.querySelector('#editor-body').getBoundingClientRect();
        const monacoBox = document.querySelector('#monaco').getBoundingClientRect();
        const terminalBody = document.querySelector('.terminal-body').getBoundingClientRect();
        return {
          editorBodyTop: editorBody.top,
          monacoTop: monacoBox.top,
          terminalBodyHeight: terminalBody.height,
        };
      });
      assert.ok(panelLayout.terminalBodyHeight > 80, 'terminal body should stay visible');
      assert.ok(panelLayout.monacoTop >= panelLayout.editorBodyTop - 0.5, 'editor body should sit directly under file tabs');

      assert.equal(await offlinePage.locator('#run-btn').isDisabled(), true);
      assert.ok((await offlinePage.locator('#run-btn').getAttribute('title')).includes('尚未连接实验机'));
      assert.equal(await offlinePage.locator('#test-btn').isDisabled(), true);
      assert.ok((await offlinePage.locator('#test-btn').getAttribute('title')).includes('尚未连接实验机'));
      assert.equal(await offlinePage.locator('#revert-btn').isDisabled(), true);
      assert.ok((await offlinePage.locator('#revert-btn').getAttribute('title')).includes('尚未连接实验机'));
      assert.equal(await offlinePage.locator('#preview-btn').isVisible(), false);

      await offlinePage.locator('#step-dots .step-dot[title*="第 1 步"]').click();
      await offlinePage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 6',
        null,
        { timeout: 15000 }
      );
      await offlinePage.waitForSelector('#pane-web-preview iframe', { timeout: 15000 });
      assert.equal(await offlinePage.locator('#preview-btn').isEnabled(), true);
      const previewFrame = offlinePage.frames().find(item => item !== offlinePage.mainFrame());
      assert.ok(previewFrame, 'static preview iframe should load offline');
      await previewFrame.waitForFunction(
        () => document.documentElement.dataset.ready === '1'
          && document.querySelectorAll('#pipeline .stage').length === 6,
        null,
        { timeout: 15000 }
      );
      assert.equal(await previewFrame.locator('#phase').innerText(), 'idle');
      await offlinePage.waitForTimeout(500);
      await offlinePage.screenshot({ path: path.join(SCREENSHOT_DIR, 'offline-page.png') });

      await offlinePage.locator('#step-dots .step-dot[title*="第 2 步"]').click();
      await offlinePage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '2 / 6',
        null,
        { timeout: 15000 }
      );
      await offlinePage.waitForFunction(async () => {
        const { state } = await import('/js/state.js');
        return !state.stepLoading
          && state.currentStepAccess?.runtime_available === false
          && state.term?.options?.disableStdin === true;
      }, null, { timeout: 15000 });
      await offlinePage.waitForFunction(
        () => !document.getElementById('toast')?.classList.contains('show'),
        null,
        { timeout: 6000 }
      );
      await offlinePage.locator('#terminal').click();
      await offlinePage.keyboard.press('x');
      await offlinePage.waitForTimeout(150);
      const toastAfterInput = await offlinePage.locator('#toast').evaluate(el => ({
        shown: el.classList.contains('show'),
        text: el.innerText.trim(),
      }));
      assert.equal(toastAfterInput.shown, false, `offline terminal input should not toast: ${toastAfterInput.text}`);
      await offlinePage.click('#diag-btn');
      await offlinePage.waitForFunction(
        () => document.getElementById('env-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
      await offlinePage.waitForFunction(
        () => document.querySelectorAll('#pane-diagnostics .diag-block').length === 2,
        null,
        { timeout: 15000 }
      );
      const diagText = await offlinePage.locator('#pane-diagnostics').innerText();
      assert.ok(diagText.includes('只读模式'));
      assert.ok(diagText.includes('尚未连接实验机'));
      const offlinePythonEnv = await offlinePage.evaluate(() => ({
        block: Boolean(document.getElementById('diag-python-env')),
        select: Boolean(document.getElementById('python-env-select')),
      }));
      assert.equal(offlinePythonEnv.block, false);
      assert.equal(offlinePythonEnv.select, false);
      const diagFieldLabels = await offlinePage.locator('#pane-diagnostics .diag-kv .k').allInnerTexts();
      assert.equal(diagFieldLabels.includes('教程要求'), false);
      assert.ok(diagFieldLabels.includes('工具与包'));
      assert.ok(diagFieldLabels.includes('平台与能力'));
      const offlineBlocks = await offlinePage.locator('#pane-diagnostics .diag-block').evaluateAll(blocks =>
        blocks.map(block => block.innerText));
      assert.equal(offlineBlocks.length, 2);
      assert.ok(offlineBlocks[0].includes('当前实验机'));
      assert.equal(offlineBlocks[0].includes('平台与能力'), false);
      assert.ok(offlineBlocks[1].includes('教程包'));
      assert.ok(offlineBlocks[1].includes('运行要求'));
      assert.ok(offlineBlocks[1].includes('平台与能力'));
      const offlineTools = await offlinePage.evaluate(() =>
        [...document.querySelectorAll('#pane-diagnostics .diag-tool')].map(row => ({
          name: row.querySelector('.diag-tool-name')?.textContent || '',
          version: row.querySelector('.diag-tool-version')?.textContent || '',
          requirement: row.querySelector('.diag-tool-req')?.textContent || '',
          state: row.querySelector('.diag-tool-state')?.textContent || '',
          stateClass: row.querySelector('.diag-tool-state')?.className || '',
        }))
      );
      assert.deepEqual(offlineTools.map(row => row.name), ['gcc', 'gdb', 'bash']);
      assert.deepEqual(offlineTools.map(row => row.requirement), ['需要 ≥13', '需要 ≥14', '需要 ≥5']);
      assert.ok(offlineTools.every(row => row.version === '未知'));
      assert.ok(offlineTools.every(row => row.state === '未连接实验机'));
      assert.ok(offlineTools.every(row => row.stateClass.includes('unknown')));
      assert.equal(await offlinePage.locator('#diag-local').count(), 0);
      assert.equal(await offlinePage.locator('#diag-ssh').evaluate(el => el.open), true);
      await offlinePage.waitForTimeout(500);
      await offlinePage.screenshot({ path: path.join(SCREENSHOT_DIR, 'offline-env.png') });
      assert.deepEqual(offlineErrors, []);
      assert.deepEqual(offlineConsoleErrors, []);
    } finally {
      await offlineContext?.close().catch(() => {});
      if (offlineWss) {
        for (const client of offlineWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => offlineWss.close(resolve));
      }
      if (offlineServer) {
        await new Promise(resolve => {
          offlineServer.close(resolve);
          offlineServer.closeAllConnections?.();
        });
      }
      await fs.rm(offlineTmp, { recursive: true, force: true });
    }
  });

  await test('首次启动 Linux 离线并可创建本机实验机，之后记住选择', async () => {
    const firstTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-first-run-'));
    let firstServices = null;
    let firstServer = null;
    let firstWss = null;
    let firstContext = null;
    const firstErrors = [];
    const firstConsoleErrors = [];
    try {
      const firstConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(firstTmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      firstServices = createServices(firstConfig, { localLabSupported: () => true });
      const firstHome = path.join(firstTmp, 'home');
      const firstLocal = firstServices.nativeLocalProvider;
      const firstWorkspaceLink = path.join(firstHome, '.multilab', 'workspace');
      firstLocal.workspaceLink = firstWorkspaceLink;
      firstLocal.idleWorkspace = path.join(firstHome, '.multilab', 'workspace-idle');
      firstLocal.session.workspaceLink = firstWorkspaceLink;
      firstLocal.session.workspaceDir = firstWorkspaceLink;
      firstLocal.session.idleWorkspace = firstLocal.idleWorkspace;
      firstLocal.session.home = firstHome;
      firstLocal.session.rcFile = path.join(firstHome, '.multilab', 'bashrc');
      assert.equal(firstServices.playerPayload().local_lab_initialized, false);
      const firstRuntime = await startRuntimeServer(firstServices, { startExternalWatch: false });
      assert.equal(firstServices.runtimeManager.hasSession(), false);
      assert.equal(firstServices.runtimeManager.getSelectedProviderKind(), null);
      assert.equal((await firstServices.environmentStore.read()).kind, null);

      firstServer = firstRuntime.server;
      firstWss = firstRuntime.wss;
      const firstBase = `http://127.0.0.1:${firstServer.address().port}`;

      firstContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const firstPage = await firstContext.newPage();
      firstPage.on('pageerror', err => firstErrors.push(err.message));
      firstPage.on('console', msg => {
        if (msg.type() === 'error') firstConsoleErrors.push(msg.text());
      });

      await firstPage.goto(firstBase, { waitUntil: 'domcontentloaded' });
      await firstPage.waitForSelector('#step-now b', { timeout: 15000 });
      await firstPage.waitForFunction(() => (
        (document.getElementById('tutorial-content')?.textContent || '').trim().length > 0
      ), null, { timeout: 15000 });
      await firstPage.waitForTimeout(300);
      await firstPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'first-run-offline.png') });

      await firstPage.click('#diag-btn');
      await firstPage.waitForFunction(
        () => document.getElementById('env-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
      await firstPage.waitForFunction(
        () => document.querySelectorAll('#pane-diagnostics .diag-block').length === 2,
        null,
        { timeout: 15000 }
      );

      assert.equal(await firstPage.locator('.diag-hero-title').innerText(), '尚未连接实验机');
      assert.equal(await firstPage.locator('#diag-local').count(), 1);
      assert.equal(await firstPage.locator('#diag-local').evaluate(el => el.open), true);
      assert.equal(await firstPage.locator('#diag-ssh').evaluate(el => el.open), false);
      assert.ok((await firstPage.locator('#diag-local summary').innerText()).includes('本机实验机'));
      assert.ok((await firstPage.locator('#local-connect').innerText()).includes('创建本机'));
      assert.equal(await firstPage.locator('#local-connect').isDisabled(), false);
      assert.equal(await firstPage.locator('#diag-btn').evaluate(el => el.classList.contains('is-offline')), true);
      assert.equal(await firstPage.locator('#diag-btn').getAttribute('data-runtime-state'), 'offline');
      const firstRunPaneText = await firstPage.locator('#pane-diagnostics').innerText();
      assert.ok(firstRunPaneText.includes('只读模式'));
      assert.ok(firstRunPaneText.includes('创建本机实验机'));
      await firstPage.waitForTimeout(400);
      await firstPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'first-run-env.png') });

      await firstPage.click('#local-connect');
      await firstPage.waitForFunction(() => {
        const hero = document.querySelector('.diag-hero-title')?.textContent || '';
        const btn = document.getElementById('local-connect');
        return hero.includes('在本机运行') && Boolean(btn?.disabled);
      }, null, { timeout: 15000 });
      assert.equal(await firstPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return state.currentStepAccess?.runtime_available;
      }), true);
      assert.equal(await firstPage.locator('#diag-btn').evaluate(el => el.classList.contains('is-offline')), false);
      assert.equal(await firstPage.locator('#diag-btn').getAttribute('data-runtime-state'), 'ready');
      assert.ok((await firstPage.locator('#local-connect').textContent()).includes('本机运行中'));
      assert.equal(await firstPage.locator('#local-connect').isDisabled(), true);
      assert.ok((await firstPage.locator('#diag-local summary').innerText()).includes('运行中'));
      assert.equal((await firstServices.environmentStore.read()).kind, 'local');
      assert.equal(firstServices.runtimeManager.getActiveProviderKind(), 'local');
      assert.equal(firstServices.playerPayload().local_lab_initialized, true);
      assert.equal(await firstPage.locator('#local-exit').count(), 1);
      await firstPage.waitForTimeout(400);
      await firstPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'first-run-local.png') });

      if (!(await firstPage.locator('#diag-local').evaluate(el => el.open))) {
        await firstPage.locator('#diag-local summary').click();
      }
      await firstPage.click('#local-exit');
      await firstPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('尚未连接实验机'), null, { timeout: 15000 });
      assert.equal(firstServices.runtimeManager.hasSession(), false);
      assert.equal(firstServices.runtimeManager.getActiveProviderKind(), null);
      assert.deepEqual(await firstServices.environmentStore.read(), { kind: null });
      assert.equal(await firstPage.locator('#local-exit').count(), 0);
      assert.equal(await firstPage.locator('#local-connect').isDisabled(), false);
      assert.ok((await firstPage.locator('#local-connect').innerText()).includes('使用本机'));
      assert.ok((await firstPage.locator('#pane-diagnostics').innerText()).includes('只读模式'));
      assert.equal(await firstPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return state.currentStepAccess?.runtime_available;
      }), false);
      assert.equal(firstServices.playerPayload().local_lab_initialized, true);

      assert.deepEqual(firstErrors, []);
      assert.deepEqual(firstConsoleErrors, []);
    } finally {
      await firstContext?.close().catch(() => {});
      if (firstWss) {
        for (const client of firstWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => firstWss.close(resolve));
      }
      await firstServices?.runtimeManager.clearSession().catch(() => {});
      if (firstServer) {
        await new Promise(resolve => {
          firstServer.close(resolve);
          firstServer.closeAllConnections?.();
        });
      }
      await fs.rm(firstTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  await test('模拟 SSH 切换后连接真实 SSH 不会残留本机模拟与已连接状态', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-runtime-transitions-'));
    let isoServer = null;
    let isoWss = null;
    let isoContext = null;
    let isoServices = null;
    try {
      const isoConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(tmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      isoServices = createServices(isoConfig, { localLabSupported: () => true });
      const isoHome = path.join(tmp, 'home');
      const isoNative = isoServices.nativeLocalProvider;
      const isoNativeLink = path.join(isoHome, '.multilab', 'workspace');
      isoNative.workspaceLink = isoNativeLink;
      isoNative.idleWorkspace = path.join(isoHome, '.multilab', 'workspace-idle');
      isoNative.session.workspaceLink = isoNativeLink;
      isoNative.session.workspaceDir = isoNativeLink;
      isoNative.session.idleWorkspace = isoNative.idleWorkspace;
      isoNative.session.home = isoHome;
      isoNative.session.rcFile = path.join(isoHome, '.multilab', 'bashrc');
      const ssh = isoServices.sshRuntimeProvider;
      let sshEnsureError = null;
      const sshCreateOptions = [];
      const stubSshSession = (session) => {
        session.prepareSession = async () => {
          if (sshEnsureError) throw sshEnsureError;
          if (!session.client) session.client = { end() {} };
          session.ready = true;
          session.remoteHome = '/home/lab';
          session.workspaceLink = '/home/lab/.multilab/workspace';
          session.workspaceDir = session.workspaceLink;
          session.previewDir = '/home/lab/.multilab/preview';
          session.rcRemotePath = '/home/lab/.multilab/bashrc';
          return session.client;
        };
        session.exec = async () => ({ exitCode: 0, stdout: '', stderr: '' });
        session.prepareWorkspaceDir = async () => {};
        session.writeFiles = async () => {};
        session.readFiles = async () => [];
        session.attachTerminal = async () => ({
          write() {},
          interrupt() {},
          async resize() {},
          close() {},
        });
        session.attachCommand = async () => ({
          write() {},
          interrupt() {},
          async resize() {},
          close() {},
        });
        return session;
      };
      const createSshSession = ssh.createSession.bind(ssh);
      ssh.createSession = (...args) => {
        sshCreateOptions.push(args[0] || {});
        return stubSshSession(createSshSession(...args));
      };
      stubSshSession(ssh.session);
      isoServices.simulatedLocalProvider.session.rcFile = path.join(tmp, 'bashrc-sim');
      isoServices.nativeLocalProvider.session.rcFile = path.join(tmp, 'bashrc-local');
      isoServices.runtimeManager.probe = async () => ({
        ok: true,
        implemented: true,
        ready: true,
        reason: 'ui-transition-test',
        details: { platform: 'linux', workspace: '/ws' },
        capabilities: {
          interactiveTerminal: true,
          capturedCommands: true,
          exec: true,
          workspaceRetarget: false,
          nativeWatch: false,
        },
      });
      await isoServices.environmentStore.write('local');
      const isoRuntime = await startRuntimeServer(isoServices, { startExternalWatch: false });
      isoServer = isoRuntime.server;
      isoWss = isoRuntime.wss;
      const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
      isoContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const transPage = await isoContext.newPage();
      const errors = [];
      const consoleErrors = [];
      transPage.on('pageerror', err => errors.push(err.message));
      transPage.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });

      await transPage.goto(isoBase, { waitUntil: 'domcontentloaded' });
      await transPage.waitForSelector('#step-now b', { timeout: 15000 });
      await transPage.waitForFunction(() => (
        (document.getElementById('tutorial-content')?.textContent || '').trim().length > 0
      ), null, { timeout: 15000 });
      await transPage.waitForSelector('#devtrace-menu:not([hidden])', { timeout: 10000 });

      await transPage.click('#devtrace-btn');
      await transPage.waitForFunction(
        () => document.getElementById('devtrace-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
      await transPage.waitForSelector('#devtrace-debug:not([hidden])', { timeout: 5000 });
      await transPage.click('#devtrace-debug > summary');
      await transPage.waitForSelector('#devtrace-debug[open]', { timeout: 5000 });
      await transPage.locator('[data-dev-setting="simulate_ssh"]').check();
      await transPage.waitForFunction(() => (
        document.querySelector('[data-dev-setting="simulate_ssh"]')?.checked === true
        && (document.getElementById('devtrace-debug-current')?.textContent || '').includes('模拟 SSH')
      ), null, { timeout: 8000 });
      assert.equal(isoServices.devSettings.snapshot().simulate_ssh, true);
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'local');
      await transPage.click('#devtrace-btn');
      await transPage.waitForFunction(
        () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );

      const paneText = () => transPage.locator('#pane-diagnostics').innerText();
      const openEnv = async () => {
        await transPage.click('#diag-btn');
        await transPage.waitForFunction(
          () => document.getElementById('env-menu')?.classList.contains('open'),
          null,
          { timeout: 5000 }
        );
      };
      const closeEnv = async () => {
        await transPage.click('#diag-btn');
        await transPage.waitForFunction(
          () => !document.getElementById('env-menu')?.classList.contains('open'),
          null,
          { timeout: 5000 }
        );
      };

      await openEnv();
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('在本机运行'), null, { timeout: 10000 });
      let text = await paneText();
      assert.ok(text.includes('开发模式：本机模拟 SSH'));
      assert.ok((await transPage.locator('#diag-local summary').innerText()).includes('运行中'));
      assert.ok((await transPage.locator('#diag-ssh summary').innerText()).includes('未连接'));
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 0);

      await transPage.locator('#diag-ssh summary').click();
      await transPage.fill('#ssh-host', '127.0.0.1');
      await transPage.fill('#ssh-port', '22');
      await transPage.fill('#ssh-user', 'lab');
      await transPage.fill('#ssh-password', 'secret');
      await transPage.click('#ssh-connect');
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('已连接远程实验机'), null, { timeout: 10000 });
      await transPage.waitForFunction(() => (
        document.querySelector('#pane-diagnostics')?.innerText || ''
      ).includes('已连接'), null, { timeout: 10000 });
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'ssh');
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().connected, true);
      text = await paneText();
      assert.ok(text.includes('已连接远程实验机'));
      assert.equal(text.includes('开发模式：本机模拟 SSH'), false);
      assert.equal(text.includes('运行中'), false);
      assert.ok((await transPage.locator('#diag-local summary').innerText()).includes('未启用'));
      assert.ok((await transPage.locator('#diag-ssh summary').innerText()).includes('已连接'));
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 1);

      sshEnsureError = Object.assign(new Error('SSH authentication failed. Check the username and password.'), {
        code: 'ssh_auth_failed',
        statusCode: 502,
      });
      await transPage.fill('#ssh-password', 'wrong');
      const [activeBadRes] = await Promise.all([
        transPage.waitForResponse(r => (
          r.url().includes('/api/lab/connect') && r.request().method() === 'POST'
        )),
        transPage.click('#ssh-connect'),
      ]);
      assert.equal(activeBadRes.status(), 502);
      await transPage.waitForFunction(() => {
        const toast = document.getElementById('toast');
        return toast?.classList.contains('show')
          && toast.classList.contains('error')
          && (toast.textContent || '').includes('用户名或密码错误');
      }, null, { timeout: 10000 });
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('已连接远程实验机'), null, { timeout: 10000 });
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'ssh');
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().connected, true);
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().ready, true);
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().has_password, true);
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 1);
      assert.equal(await transPage.locator('#diag-ssh .diag-alert').count(), 0);

      const presentedFingerprint = '22'.repeat(32);
      sshEnsureError = Object.assign(
        new Error('SSH host key verification failed. The host key differs from the pinned key.'),
        {
          code: 'ssh_host_key_mismatch',
          statusCode: 502,
          details: {
            expectedFingerprint: '11'.repeat(32),
            presentedFingerprint,
          },
        }
      );
      if (!(await transPage.locator('#diag-ssh').evaluate(el => el.open))) {
        await transPage.locator('#diag-ssh summary').click();
      }
      await transPage.fill('#ssh-password', 'secret');
      await transPage.click('#ssh-connect');
      await transPage.waitForSelector('.app-dialog', { timeout: 10000 });
      const trustDialog = transPage.locator('.app-dialog');
      assert.ok((await trustDialog.innerText()).includes('主机密钥已变化'));
      assert.ok((await trustDialog.innerText()).includes('11'.repeat(32)));
      assert.ok((await trustDialog.innerText()).includes(presentedFingerprint));
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'ssh');
      sshEnsureError = null;
      await transPage.locator('.app-dialog button', { hasText: '信任新密钥并连接' }).click();
      await transPage.waitForFunction(() => !document.querySelector('.app-dialog'), null, { timeout: 10000 });
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('已连接远程实验机'), null, { timeout: 10000 });
      assert.ok(
        sshCreateOptions.some(options => options.acceptHostKeyFingerprint === presentedFingerprint),
        'retry sends the accepted fingerprint to the server'
      );
      sshEnsureError = null;

      if (await transPage.evaluate(() => document.getElementById('env-menu')?.classList.contains('open'))) {
        await closeEnv();
      }
      await transPage.click('#devtrace-btn');
      await transPage.waitForFunction(
        () => document.getElementById('devtrace-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
      await transPage.waitForSelector('#devtrace-debug[open]', { timeout: 5000 });
      await transPage.locator('[data-dev-setting="simulate_ssh"]').uncheck();
      await transPage.waitForFunction(() => {
        const current = document.getElementById('devtrace-debug-current')?.textContent || '';
        return document.querySelector('[data-dev-setting="simulate_ssh"]')?.checked === false
          && current.includes('本机');
      }, null, { timeout: 8000 });
      assert.equal(isoServices.devSettings.snapshot().simulate_ssh, false);
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'ssh');
      await transPage.click('#devtrace-btn');
      await transPage.waitForFunction(
        () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );

      await openEnv();
      text = await paneText();
      assert.ok(text.includes('已连接远程实验机'));
      assert.equal(text.includes('开发模式：本机模拟 SSH'), false);
      assert.ok((await transPage.locator('#diag-local summary').innerText()).includes('未启用'));
      assert.ok((await transPage.locator('#diag-ssh summary').innerText()).includes('已连接'));

      if (!(await transPage.locator('#diag-local').evaluate(el => el.open))) {
        await transPage.locator('#diag-local summary').click();
      }
      await transPage.click('#local-connect');
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('在本机运行'), null, { timeout: 10000 });
      text = await paneText();
      assert.equal(text.includes('已连接远程实验机'), false);
      assert.equal(text.includes('开发模式：本机模拟 SSH'), false);
      assert.ok((await transPage.locator('#diag-local summary').innerText()).includes('运行中'));
      assert.ok((await transPage.locator('#diag-ssh summary').innerText()).includes('未连接'));
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 0);
      assert.equal(await transPage.locator('#local-exit').count(), 1);
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().connected, false);

      if (!(await transPage.locator('#diag-ssh').evaluate(el => el.open))) {
        await transPage.locator('#diag-ssh summary').click();
      }
      await transPage.fill('#ssh-password', '');
      const [noPasswordRes] = await Promise.all([
        transPage.waitForResponse(r => (
          r.url().includes('/api/lab/connect') && r.request().method() === 'POST'
        )),
        transPage.click('#ssh-connect'),
      ]);
      assert.equal(noPasswordRes.status(), 400);
      const noPasswordToast = transPage.locator('#toast.show.error');
      await noPasswordToast.waitFor({ timeout: 8000 });
      assert.ok((await noPasswordToast.innerText()).includes('请输入 SSH 密码'));
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'local');
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().connected, false);
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('在本机运行'), null, { timeout: 10000 });
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 0);
      assert.equal(await transPage.locator('#diag-ssh').evaluate(el => el.open), true);
      assert.equal(await transPage.locator('#diag-ssh .diag-alert').count(), 0);
      assert.equal((await transPage.locator('#pane-diagnostics').innerText()).includes('请输入 SSH 密码'), false);

      sshEnsureError = Object.assign(new Error('SSH authentication failed. Check the username and password.'), {
        code: 'ssh_auth_failed',
        statusCode: 502,
      });
      await transPage.fill('#ssh-host', '127.0.0.1');
      await transPage.fill('#ssh-port', '22');
      await transPage.fill('#ssh-user', 'lab');
      await transPage.fill('#ssh-password', 'wrong');
      const [badPasswordRes] = await Promise.all([
        transPage.waitForResponse(r => (
          r.url().includes('/api/lab/connect') && r.request().method() === 'POST'
        )),
        transPage.click('#ssh-connect'),
      ]);
      assert.equal(badPasswordRes.status(), 502);
      await transPage.waitForFunction(() => {
        const toast = document.getElementById('toast');
        return toast?.classList.contains('show')
          && toast.classList.contains('error')
          && (toast.textContent || '').includes('用户名或密码错误');
      }, null, { timeout: 10000 });
      await transPage.waitForFunction(() => {
        const details = document.getElementById('diag-ssh');
        if (!details?.open) return false;
        if (details.querySelector('.diag-alert')) return false;
        return document.getElementById('ssh-password')?.value === ''
          && document.getElementById('ssh-host')?.value === '127.0.0.1'
          && document.getElementById('ssh-user')?.value === 'lab';
      }, null, { timeout: 10000 });
      assert.equal(await transPage.locator('#diag-ssh .diag-alert').count(), 0);
      assert.equal((await transPage.locator('#pane-diagnostics').innerText()).includes('用户名或密码错误'), false);
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'local');
      assert.equal(isoServices.sshRuntimeProvider.describeConnection().connected, false);

      sshEnsureError = null;
      await transPage.fill('#ssh-password', 'secret');
      await transPage.click('#ssh-connect');
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('已连接远程实验机'), null, { timeout: 10000 });
      await transPage.waitForFunction(() => {
        const pane = document.getElementById('pane-diagnostics');
        const text = pane?.innerText || '';
        return text.includes('已连接远程实验机')
          && !text.includes('开发模式：本机模拟 SSH')
          && !text.includes('用户名或密码错误');
      }, null, { timeout: 10000 });
      assert.equal(isoServices.runtimeManager.getActiveProviderKind(), 'ssh');
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 1);
      assert.equal(await transPage.locator('#local-exit').count(), 0);

      await transPage.click('#ssh-disconnect');
      await transPage.waitForFunction(() => (
        document.querySelector('.diag-hero-title')?.textContent || ''
      ).includes('尚未连接实验机'), null, { timeout: 10000 });
      assert.equal(isoServices.playerPayload().local_lab_initialized, true);
      assert.ok((await transPage.locator('#local-connect').innerText()).includes('使用本机'));
      const offlinePane = await transPage.locator('#pane-diagnostics').innerText();
      assert.equal(offlinePane.includes('创建本机实验机'), false);
      assert.equal(offlinePane.includes('已连接远程实验机'), false);
      assert.equal(await transPage.locator('#ssh-disconnect').count(), 0);
      consoleErrors.length = 0;

      assert.deepEqual(errors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await isoContext?.close().catch(() => {});
      if (isoWss) {
        for (const client of isoWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => isoWss.close(resolve));
      }
      await isoServices?.sshRuntimeProvider.disconnect().catch(() => {});
      await isoServices?.runtimeManager.clearSession().catch(() => {});
      if (isoServer) {
        await new Promise(resolve => {
          isoServer.close(resolve);
          isoServer.closeAllConnections?.();
        });
      }
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  await test('开发运行时调用追踪面板可打开并显示运行时记录', async () => {
    await page.waitForSelector('#devtrace-menu:not([hidden])', { timeout: 10000 });
    assert.equal(await page.locator('#devtrace-btn').isVisible(), true);
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.getElementById('devtrace-popover')).userSelect),
      'none'
    );
    await page.waitForFunction(
      () => document.querySelectorAll('#pane-devtrace .devtrace-row').length > 0,
      null,
      { timeout: 10000 }
    );
    const summary = await page.locator('#devtrace-summary').innerText();
    assert.ok(summary.includes('总耗时'));
    assert.ok(summary.includes('模拟延迟'));
    const ops = await page.locator('#pane-devtrace .devtrace-op').allInnerTexts();
    assert.ok(ops.length > 0);
    assert.ok(ops.every(op => op.length > 0));
    const kpiLabels = await page.locator('#pane-devtrace .devtrace-kpi-label').allInnerTexts();
    assert.equal(kpiLabels.length, 6);
    assert.ok(kpiLabels.includes('调用次数'));
    assert.ok(kpiLabels.includes('模拟延迟'));
    assert.ok(kpiLabels.includes('传输量'));
    assert.equal(await page.locator('#pane-devtrace .devtrace-timeline').count(), 1);
    assert.ok(await page.locator('#pane-devtrace .devtrace-timeline-group').count() > 0);
    const legend = await page.locator('#pane-devtrace .devtrace-legend').innerText();
    assert.ok(legend.includes('本机'));
    assert.ok(legend.includes('模拟延迟'));
    const breakdownTitles = await page.locator(
      '#pane-devtrace .devtrace-breakdown .devtrace-section-title'
    ).allInnerTexts();
    assert.deepEqual(breakdownTitles, ['按操作', '按来源']);
    assert.ok(await page.locator('#pane-devtrace .devtrace-bar-row').count() > 0);
    await page.locator('#pane-devtrace .devtrace-timeline-group').first().click();
    await page.waitForFunction(
      () => Boolean(document.querySelector('#pane-devtrace .devtrace-row.selected')),
      null,
      { timeout: 5000 }
    );
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('开发运行时调用追踪窗口与版块固定高度并保持明细滚动位置', async () => {
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    await page.click('#devtrace-clear-btn');
    await page.waitForFunction(
      () => {
        const pane = document.getElementById('pane-devtrace');
        return document.querySelectorAll('#pane-devtrace .devtrace-row').length === 0
          && Boolean(pane?.querySelector('.devtrace-timeline'))
          && (pane?.querySelectorAll('.devtrace-timeline-group').length || 0) === 0;
      },
      null,
      { timeout: 5000 }
    );
    const measure = async () => {
      const pop = await page.locator('#devtrace-popover').boundingBox();
      const timeline = await page.locator('#pane-devtrace .devtrace-timeline-section').boundingBox();
      const detail = await page.locator('#pane-devtrace .devtrace-detail-section').boundingBox();
      assert.ok(pop && timeline && detail);
      return { pop, timeline, detail };
    };
    const empty = await measure();
    for (let i = 0; i < 32; i += 1) {
      services.runtimeTrace.record({
        provider: 'local',
        op: 'exec',
        reason: `test:fixed-layout-${i}`,
        durationMs: 6 + i,
        detail: `fixed layout row ${i}`,
      });
    }
    await page.click('#devtrace-refresh-btn');
    await page.waitForFunction(
      () => document.querySelectorAll('#pane-devtrace .devtrace-row').length >= 32
        && document.querySelectorAll('#pane-devtrace .devtrace-timeline-group').length > 0,
      null,
      { timeout: 5000 }
    );
    const filled = await measure();
    const closeEnough = (a, b, label) => assert.ok(
      Math.abs(a - b) <= 1,
      `${label} stays fixed: ${a.toFixed(1)} vs ${b.toFixed(1)}`
    );
    closeEnough(filled.pop.width, empty.pop.width, 'panel width');
    closeEnough(filled.pop.height, empty.pop.height, 'panel height');
    closeEnough(filled.timeline.height, empty.timeline.height, 'timeline section height');
    closeEnough(filled.detail.height, empty.detail.height, 'detail section height');

    const list = page.locator('#pane-devtrace .devtrace-list');
    await list.evaluate((el) => { el.scrollTop = Math.min(160, el.scrollHeight - el.clientHeight); });
    const before = await list.evaluate((el) => {
      const listTop = el.getBoundingClientRect().top;
      const anchor = [...el.querySelectorAll('.devtrace-row')]
        .find(row => row.getBoundingClientRect().bottom > listTop + 0.5);
      return {
        scrollTop: el.scrollTop,
        seq: anchor?.getAttribute('data-seq') || null,
        offset: anchor ? anchor.getBoundingClientRect().top - listTop : null,
      };
    });
    assert.ok(before.scrollTop > 0 && before.seq && before.offset !== null);
    services.runtimeTrace.record({
      provider: 'local',
      op: 'exec',
      reason: 'test:scroll-anchor-new',
      durationMs: 9,
      detail: 'scroll anchor new row',
    });
    await page.click('#devtrace-refresh-btn');
    await page.waitForFunction(
      () => [...document.querySelectorAll('#pane-devtrace .devtrace-row')]
        .some(row => row.textContent.includes('test:scroll-anchor-new')),
      null,
      { timeout: 5000 }
    );
    const after = await list.evaluate((el, seq) => {
      const listTop = el.getBoundingClientRect().top;
      const anchor = [...el.querySelectorAll('.devtrace-row')]
        .find(row => row.getAttribute('data-seq') === seq);
      return {
        scrollTop: el.scrollTop,
        offset: anchor ? anchor.getBoundingClientRect().top - listTop : null,
      };
    }, before.seq);
    assert.ok(after.scrollTop > 0, `detail scroll was preserved: ${after.scrollTop}`);
    assert.ok(after.offset !== null);
    assert.ok(
      Math.abs(after.offset - before.offset) <= 2,
      `same detail row stays anchored: ${before.offset} -> ${after.offset}`
    );
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('开发运行时调用追踪时间轴支持按条数窗口', async () => {
    services.runtimeTrace.clear();
    for (let i = 0; i < 20; i += 1) {
      services.runtimeTrace.record({
        provider: 'local',
        op: 'exec',
        reason: `test:window-${i}`,
        durationMs: 8 + i,
      });
    }
    const entries = services.runtimeTrace.entries;
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open')
        && document.querySelectorAll('#pane-devtrace .devtrace-timeline-group').length === 20,
      null,
      { timeout: 5000 }
    );
    assert.equal(await page.locator('#pane-devtrace [data-devtrace-window-mode]').count(), 0);
    const select = page.locator('#pane-devtrace [data-devtrace-window-select]');
    const readSelect = () => select.evaluate(el => ({
      value: el.value,
      labels: [...el.options].map(option => option.textContent.trim()),
    }));
    assert.deepEqual(await readSelect(), {
      value: '60',
      labels: ['最近 15 次', '最近 30 次', '最近 60 次', '最近 120 次', '全部'],
    });

    await select.selectOption('15');
    await page.waitForFunction(
      () => document.querySelectorAll('#pane-devtrace .devtrace-timeline-group').length === 15,
      null,
      { timeout: 5000 }
    );
    assert.equal(
      await page.locator('#pane-devtrace .devtrace-timeline-group').first().getAttribute('data-seq'),
      String(entries.slice(-15)[0].seq)
    );
    assert.ok(await page.locator('#pane-devtrace .devtrace-row').count() >= 20);

    for (const [value, count] of [['30', 20], ['120', 20], ['all', 20], ['60', 20]]) {
      await select.selectOption(value);
      await page.waitForFunction(
        expected => document.querySelectorAll('#pane-devtrace .devtrace-timeline-group').length === expected,
        count,
        { timeout: 5000 }
      );
    }
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('开发运行时调用追踪支持过滤轮询、常驻与拖动', async () => {
    const menuOpen = () => page.locator('#devtrace-menu').evaluate(el => el.classList.contains('open'));
    const pollingEntry = services.runtimeTrace.record({
      provider: 'local',
      op: 'exec',
      reason: 'watch:find-poll',
      durationMs: 8,
      detail: 'find workspace polling',
    });
    assert.ok(pollingEntry);
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    await page.waitForFunction(
      () => Boolean(document.querySelector('#pane-devtrace .devtrace-timeline-group[data-reason="watch:find-poll"]')),
      null,
      { timeout: 5000 }
    );
    const totalRows = await page.locator('#pane-devtrace .devtrace-row').count();
    assert.ok(totalRows > 1);
    assert.equal(await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').count(), 1);
    const listStyle = await page.locator('#pane-devtrace .devtrace-list').evaluate((el) => {
      const cs = getComputedStyle(el);
      return { overflowY: cs.overflowY };
    });
    assert.equal(listStyle.overflowY, 'auto');

    await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').click();
    await page.waitForFunction(
      () => {
        const summary = document.getElementById('devtrace-summary')?.textContent || '';
        return !document.querySelector('#pane-devtrace .devtrace-timeline-group[data-reason="watch:find-poll"]')
          && summary.includes('已隐藏');
      },
      null,
      { timeout: 5000 }
    );
    assert.ok(await page.locator('#pane-devtrace .devtrace-row').count() < totalRows);
    assert.equal(
      await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').getAttribute('aria-pressed'),
      'true'
    );

    await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').click();
    await page.waitForFunction(
      () => {
        const summary = document.getElementById('devtrace-summary')?.textContent || '';
        return Boolean(document.querySelector('#pane-devtrace .devtrace-timeline-group[data-reason="watch:find-poll"]'))
          && !summary.includes('已隐藏');
      },
      null,
      { timeout: 5000 }
    );

    await page.mouse.click(80, 320);
    await page.waitForTimeout(120);
    assert.equal(await menuOpen(), true);
    await page.click('#logs-btn');
    await page.waitForFunction(
      () => document.getElementById('logs-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    assert.equal(await menuOpen(), true);
    await page.click('#logs-btn');
    await page.waitForFunction(
      () => !document.getElementById('logs-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    assert.equal(await menuOpen(), true);

    const popBefore = await page.locator('#devtrace-popover').boundingBox();
    const toolbar = await page.locator('#devtrace-popover .devtrace-toolbar').boundingBox();
    assert.ok(popBefore && toolbar);
    const startX = toolbar.x + Math.min(70, toolbar.width / 4);
    const startY = toolbar.y + toolbar.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 130, startY - 70, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    const popAfter = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(popAfter);
    assert.ok(popBefore.x - popAfter.x > 90, `x moved: ${popBefore.x} -> ${popAfter.x}`);
    assert.ok(popBefore.y - popAfter.y > 40, `y moved: ${popBefore.y} -> ${popAfter.y}`);
    assert.equal(await menuOpen(), true);

    const toolbarNow = await page.locator('#devtrace-popover .devtrace-toolbar').boundingBox();
    assert.ok(toolbarNow);
    const edgeStartX = toolbarNow.x + Math.min(70, toolbarNow.width / 4);
    const edgeStartY = toolbarNow.y + toolbarNow.height / 2;
    await page.mouse.move(edgeStartX, edgeStartY);
    await page.mouse.down();
    await page.mouse.move(1435, 895, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const edgeBox = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(edgeBox);
    assert.ok(edgeBox.x + edgeBox.width > 1442, `right beyond viewport: ${edgeBox.x + edgeBox.width}`);
    assert.ok(edgeBox.y + edgeBox.height > 902, `bottom beyond viewport: ${edgeBox.y + edgeBox.height}`);
    const visibleWidth = Math.min(1440, edgeBox.x + edgeBox.width) - Math.max(0, edgeBox.x);
    const visibleHeight = Math.min(900, edgeBox.y + edgeBox.height) - Math.max(0, edgeBox.y);
    assert.ok(visibleWidth >= 120 && visibleWidth < edgeBox.width - 100, `partial width visible: ${visibleWidth}/${edgeBox.width}`);
    assert.ok(visibleHeight >= 30 && visibleHeight < edgeBox.height - 100, `partial height visible: ${visibleHeight}/${edgeBox.height}`);

    const visibleToolbar = await page.locator('#devtrace-popover .devtrace-toolbar').boundingBox();
    assert.ok(visibleToolbar);
    const backStartX = edgeBox.x + Math.min(30, visibleWidth / 2);
    const backStartY = Math.max(edgeBox.y, 0) + Math.min(20, visibleToolbar.height / 2);
    await page.mouse.move(backStartX, backStartY);
    await page.mouse.down();
    await page.mouse.move(520, 240, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const settled = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(settled);
    assert.ok(settled.x > 4 && settled.y > 4);
    assert.ok(settled.x + settled.width < 1440 && settled.y + settled.height < 900);

    const closeValue = (a, b, label) => assert.ok(
      Math.abs(a - b) <= 3,
      `${label}: ${a.toFixed(1)} vs ${b.toFixed(1)}`
    );
    const dragResizeHandle = async (dir, dx, dy) => {
      const handle = page.locator(`.devtrace-resize-handle[data-resize-dir="${dir}"]`);
      assert.equal(await handle.count(), 1, `resize handle ${dir}`);
      const hb = await handle.boundingBox();
      const before = await page.locator('#devtrace-popover').boundingBox();
      assert.ok(hb && before, `resize boxes ${dir}`);
      const sx = hb.x + hb.width / 2;
      const sy = hb.y + hb.height / 2;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(sx + dx, sy + dy, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(80);
      const after = await page.locator('#devtrace-popover').boundingBox();
      assert.ok(after, `resize after ${dir}`);
      return { before, after };
    };

    {
      const { before, after } = await dragResizeHandle('e', 30, 0);
      closeValue(after.width - before.width, 30, 'east width');
      closeValue(after.x, before.x, 'east left');
      closeValue(after.height, before.height, 'east height');
    }
    {
      const { before, after } = await dragResizeHandle('w', -30, 0);
      closeValue(after.width - before.width, 30, 'west width');
      closeValue(after.x + after.width, before.x + before.width, 'west right');
      closeValue(after.y, before.y, 'west top');
    }
    {
      const { before, after } = await dragResizeHandle('n', 0, 30);
      closeValue(after.height - before.height, -30, 'north height');
      closeValue(after.y, before.y + 30, 'north top');
      closeValue(after.x + after.width, before.x + before.width, 'north right');
    }
    {
      const { before, after } = await dragResizeHandle('s', 0, -30);
      closeValue(after.height - before.height, -30, 'south height');
      closeValue(after.y, before.y, 'south top');
    }
    {
      const { before, after } = await dragResizeHandle('nw', -20, 20);
      closeValue(after.width - before.width, 20, 'nw width');
      closeValue(after.height - before.height, -20, 'nw height');
      closeValue(after.x, before.x - 20, 'nw left');
      closeValue(after.y + after.height, before.y + before.height, 'nw bottom');
    }
    {
      const { before, after } = await dragResizeHandle('ne', 20, 20);
      closeValue(after.width - before.width, 20, 'ne width');
      closeValue(after.height - before.height, -20, 'ne height');
      closeValue(after.x, before.x, 'ne left');
      closeValue(after.y, before.y + 20, 'ne top');
    }
    {
      const { before, after } = await dragResizeHandle('sw', -20, -20);
      closeValue(after.width - before.width, 20, 'sw width');
      closeValue(after.height - before.height, -20, 'sw height');
      closeValue(after.x, before.x - 20, 'sw left');
      closeValue(after.y + after.height, before.y + before.height - 20, 'sw bottom');
      closeValue(after.y, before.y, 'sw top');
    }
    {
      const { before, after } = await dragResizeHandle('se', -20, -20);
      closeValue(after.width - before.width, -20, 'se width');
      closeValue(after.height - before.height, -20, 'se height');
      closeValue(after.x, before.x, 'se left');
      closeValue(after.y, before.y, 'se top');
    }

    const toolbarTop = await page.locator('#devtrace-popover .devtrace-toolbar').boundingBox();
    assert.ok(toolbarTop);
    const topStartX = toolbarTop.x + Math.min(70, toolbarTop.width / 4);
    const topStartY = toolbarTop.y + toolbarTop.height / 2;
    await page.mouse.move(topStartX, topStartY);
    await page.mouse.down();
    await page.mouse.move(topStartX + 80, 1, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const topBox = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(topBox);
    assert.ok(topBox.y >= -0.5 && topBox.y <= 1, `top edge stays on screen: ${topBox.y}`);

    const northHandle = page.locator('.devtrace-resize-handle[data-resize-dir="n"]');
    const northHandleBox = await northHandle.boundingBox();
    assert.ok(northHandleBox, 'north handle');
    const northBefore = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(northBefore);
    const northX = northHandleBox.x + northHandleBox.width / 2;
    const northY = northHandleBox.y + northHandleBox.height - 1;
    await page.mouse.move(northX, northY);
    await page.mouse.down();
    await page.mouse.move(northX, 0, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const northAfter = await page.locator('#devtrace-popover').boundingBox();
    assert.ok(northAfter);
    assert.ok(northAfter.y >= -0.5 && northAfter.y <= 1, `north resize keeps top on screen: ${northAfter.y}`);
    closeValue(northAfter.height, northBefore.height, 'north resize stops at top edge');
    closeValue(northAfter.y + northAfter.height, northBefore.y + northBefore.height, 'north resize keeps bottom fixed');
    assert.equal(
      await page.locator('#devtrace-menu').evaluate(el => el.classList.contains('open')),
      true
    );

    services.runtimeTrace.clear();
    services.runtimeTrace.record({
      provider: 'local',
      op: 'exec',
      reason: 'watch:find-poll',
      durationMs: 5,
    });
    await page.click('#devtrace-refresh-btn');
    await page.waitForFunction(
      () => document.querySelectorAll('#pane-devtrace .devtrace-row').length === 1,
      null,
      { timeout: 5000 }
    );
    await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').click();
    await page.waitForFunction(
      () => {
        const pane = document.getElementById('pane-devtrace');
        return Boolean(pane?.textContent.includes('已过滤 find 轮询，暂无其他调用'))
          && Boolean(pane?.querySelector('.devtrace-timeline'))
          && !pane?.querySelector('.devtrace-timeline-group');
      },
      null,
      { timeout: 5000 }
    );
    assert.equal(await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').count(), 1);
    await page.locator('#pane-devtrace [data-devtrace-filter="polling"]').click();
    await page.waitForFunction(
      () => Boolean(document.querySelector('#pane-devtrace .devtrace-timeline-group[data-reason="watch:find-poll"]')),
      null,
      { timeout: 5000 }
    );

    await page.click('#devtrace-clear-btn');
    await page.waitForFunction(
      () => {
        const pane = document.getElementById('pane-devtrace');
        const empties = pane?.querySelectorAll('.devtrace-section-empty') || [];
        const kpis = [...(pane?.querySelectorAll('.devtrace-kpi-value') || [])].map(el => el.textContent);
        return empties.length === 3
          && kpis.length === 6
          && kpis[0] === '0'
          && Boolean(pane?.querySelector('.devtrace-timeline'))
          && (pane?.querySelectorAll('.devtrace-timeline-group').length || 0) === 0;
      },
      null,
      { timeout: 5000 }
    );
    const emptyTexts = await page.locator('#pane-devtrace .devtrace-section-empty').allInnerTexts();
    assert.ok(emptyTexts.every(text => text.includes('暂无运行时调用记录')));
    const summaryAfterClear = await page.locator('#devtrace-summary').innerText();
    assert.ok(summaryAfterClear.includes('当前 0 条'));
    assert.ok(!summaryAfterClear.includes('共 '));
    assert.equal(await page.locator('#pane-devtrace .devtrace-timeline-section').count(), 1);
    assert.equal(await page.locator('#pane-devtrace .devtrace-breakdown .devtrace-section').count(), 2);
    assert.equal(await page.locator('#pane-devtrace .devtrace-detail-section').count(), 1);
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('开发运行时调用追踪明细顶部上滚继续滚动面板内容', async () => {
    for (let i = 0; i < 40; i += 1) {
      services.runtimeTrace.record({
        provider: 'local',
        op: 'exec',
        reason: `test:detail-scroll-${i}`,
        durationMs: 4 + i,
        detail: `detail row ${i}`,
      });
    }
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open')
        && document.querySelectorAll('#pane-devtrace .devtrace-row').length >= 30,
      null,
      { timeout: 5000 }
    );
    const pop = page.locator('#devtrace-popover');
    const toolbar = await pop.locator('.devtrace-toolbar').boundingBox();
    assert.ok(toolbar);
    const dragX = toolbar.x + Math.min(70, toolbar.width / 4);
    const dragY = toolbar.y + toolbar.height / 2;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(420, 320, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const placed = await pop.boundingBox();
    assert.ok(placed && placed.y > 120);

    const outer = page.locator('#devtrace-popover .devtrace-scroll');
    await outer.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const outerAtBottom = await outer.evaluate(el => el.scrollTop);
    assert.ok(outerAtBottom > 100, `panel content is scrollable: ${outerAtBottom}`);
    const list = page.locator('#pane-devtrace .devtrace-list');
    const listMetrics = await list.evaluate(el => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    assert.ok(listMetrics.scrollHeight > listMetrics.clientHeight + 40, 'detail list is scrollable');
    const wheelPoint = async () => {
      const outerBox = await outer.boundingBox();
      const listBox = await list.boundingBox();
      assert.ok(outerBox && listBox);
      const left = Math.max(outerBox.x, listBox.x);
      const right = Math.min(outerBox.x + outerBox.width, listBox.x + listBox.width);
      const top = Math.max(outerBox.y, listBox.y);
      const bottom = Math.min(outerBox.y + outerBox.height, listBox.y + listBox.height);
      assert.ok(right - left > 40 && bottom - top > 40, 'detail list is visible in viewport');
      return {
        x: left + (right - left) / 2,
        y: top + Math.min(80, (bottom - top) / 2),
      };
    };

    await list.evaluate((el) => { el.scrollTop = 60; });
    const outerBeforeInternal = await outer.evaluate(el => el.scrollTop);
    const beforeInternal = await pop.boundingBox();
    const firstPoint = await wheelPoint();
    await page.mouse.move(firstPoint.x, firstPoint.y);
    await page.mouse.wheel(0, -30);
    await page.waitForFunction(
      () => (document.querySelector('#pane-devtrace .devtrace-list')?.scrollTop || 0) < 60,
      null,
      { timeout: 2000 }
    );
    const afterInternal = await pop.boundingBox();
    assert.ok(beforeInternal && afterInternal);
    assert.ok(Math.abs(afterInternal.y - beforeInternal.y) <= 1, 'panel stays while detail list scrolls internally');
    assert.ok(Math.abs((await outer.evaluate(el => el.scrollTop)) - outerBeforeInternal) <= 1, 'outer panel stays while detail list scrolls internally');

    await list.evaluate((el) => { el.scrollTop = 0; });
    const outerBeforeHandoff = await outer.evaluate(el => el.scrollTop);
    const beforeHandoff = await pop.boundingBox();
    const secondPoint = await wheelPoint();
    await page.mouse.move(secondPoint.x, secondPoint.y);
    await page.mouse.wheel(0, -100);
    await page.waitForFunction(
      (prev) => (document.querySelector('#devtrace-popover .devtrace-scroll')?.scrollTop || 0) < prev - 20,
      outerBeforeHandoff,
      { timeout: 2000 }
    );
    const outerAfterHandoff = await outer.evaluate(el => el.scrollTop);
    const afterHandoff = await pop.boundingBox();
    assert.ok(beforeHandoff && afterHandoff);
    assert.ok(outerBeforeHandoff - outerAfterHandoff >= 20, `outer panel scrolls up: ${outerBeforeHandoff} -> ${outerAfterHandoff}`);
    assert.ok(Math.abs(afterHandoff.x - beforeHandoff.x) <= 1 && Math.abs(afterHandoff.y - beforeHandoff.y) <= 1, 'whole panel does not move');
    assert.equal(await list.evaluate(el => el.scrollTop), 0);

    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('开发运行时调用追踪调试配置可切换模拟 SSH、延迟与缓存性能选项', async () => {
    const menuOpen = () => page.locator('#devtrace-menu').evaluate(el => el.classList.contains('open'));
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
    await page.waitForSelector('#devtrace-debug:not([hidden])', { timeout: 5000 });
    await page.click('#devtrace-debug > summary');
    await page.waitForSelector('#devtrace-debug[open]', { timeout: 5000 });

    const simToggle = page.locator('[data-dev-setting="simulate_ssh"]');
    assert.equal(await simToggle.isDisabled(), false);
    await simToggle.check();
    await page.waitForFunction(
      () => {
        const current = document.getElementById('devtrace-debug-current')?.textContent || '';
        const checked = document.querySelector('[data-dev-setting="simulate_ssh"]')?.checked;
        return checked === true && current.includes('模拟 SSH');
      },
      null,
      { timeout: 5000 }
    );
    assert.equal(services.devSettings.snapshot().simulate_ssh, true);
    assert.equal(services.runtimeManager.getProvider('local'), services.simulatedLocalProvider);
    await page.waitForFunction(
      () => document.querySelector('#devtrace-summary')?.textContent.includes('copy'),
      null,
      { timeout: 6000 }
    );

    await page.selectOption('[data-devtrace-latency-preset]', '250');
    await page.waitForFunction(
      () => {
        const input = document.querySelector('[data-dev-setting="simulated_ssh_latency_ms"]');
        const summary = document.getElementById('devtrace-summary')?.textContent || '';
        return input?.value === '250' && summary.includes('250ms');
      },
      null,
      { timeout: 6000 }
    );
    assert.equal(services.devSettings.snapshot().simulated_ssh_latency_ms, 250);
    assert.equal(services.runtimeTrace.snapshot().simulation.delayMs, 250);

    const latencyInput = page.locator('[data-dev-setting="simulated_ssh_latency_ms"]');
    await latencyInput.fill('180');
    await latencyInput.press('Tab');
    await page.waitForFunction(
      () => {
        const select = document.querySelector('[data-devtrace-latency-preset]');
        const summary = document.getElementById('devtrace-summary')?.textContent || '';
        return select?.value === 'custom' && summary.includes('180ms');
      },
      null,
      { timeout: 6000 }
    );
    assert.equal(services.devSettings.snapshot().simulated_ssh_latency_ms, 180);

    await page.selectOption('[data-dev-setting="script_deploy_mode"]', 'session-cache');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="script_deploy_mode"]')?.value === 'session-cache'
        && (document.getElementById('devtrace-debug-current')?.textContent || '').includes('会话缓存'),
      null,
      { timeout: 5000 }
    );
    assert.equal(services.scriptDeployment.mode, 'session-cache');

    await page.selectOption('[data-dev-setting="tool_version_cache_ttl_ms"]', '0');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="tool_version_cache_ttl_ms"]')?.value === '0',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 0);
    assert.equal(services.simulatedLocalProvider.toolVersionCacheTtlMs, 0);

    await page.selectOption('[data-dev-setting="find_poll_interval_ms"]', '1000');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="find_poll_interval_ms"]')?.value === '1000',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.workspaceService.getFindPollIntervalMs(), 1000);

    await page.selectOption('[data-dev-setting="find_poll_interval_ms"]', { value: '' });
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="find_poll_interval_ms"]')?.value === '',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.workspaceService.getFindPollIntervalMs(), null);

    await page.selectOption('[data-dev-setting="tool_version_cache_ttl_ms"]', '60000');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="tool_version_cache_ttl_ms"]')?.value === '60000',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 60000);

    await page.selectOption('[data-dev-setting="script_deploy_mode"]', 'on-exec');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="script_deploy_mode"]')?.value === 'on-exec',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.scriptDeployment.mode, 'on-exec');

    await page.selectOption('[data-devtrace-latency-preset]', '120');
    await page.waitForFunction(
      () => document.querySelector('[data-dev-setting="simulated_ssh_latency_ms"]')?.value === '120',
      null,
      { timeout: 5000 }
    );
    assert.equal(services.devSettings.snapshot().simulated_ssh_latency_ms, 120);

    await page.locator('[data-dev-setting="simulate_ssh"]').uncheck();
    await page.waitForFunction(
      () => {
        const current = document.getElementById('devtrace-debug-current')?.textContent || '';
        const checked = document.querySelector('[data-dev-setting="simulate_ssh"]')?.checked;
        return checked === false && current.includes('本机');
      },
      null,
      { timeout: 8000 }
    );
    assert.equal(services.devSettings.snapshot().simulate_ssh, false);
    assert.equal(services.devSettings.snapshot().active_local_provider, 'local');
    assert.equal(services.runtimeManager.getProvider('local'), services.nativeLocalProvider);
    assert.equal(await menuOpen(), true);
    await page.click('#devtrace-btn');
    await page.waitForFunction(
      () => !document.getElementById('devtrace-menu')?.classList.contains('open'),
      null,
      { timeout: 5000 }
    );
  });

  await test('异常状态: 教程列表失败显示统一错误卡片并支持明暗主题', async () => {
    const errPage = await context.newPage();
    try {
      await errPage.addInitScript(() => localStorage.setItem('multilab-theme', 'dark'));
      await errPage.route(/\/api\/tutorials$/, route => route.abort('failed'));
      await errPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      const card = errPage.locator('#tutorial-content .state-card.state-error');
      await card.waitFor({ timeout: 15000 });
      const text = await card.innerText();
      assert.ok(text.includes('加载教程列表失败'));
      assert.ok(text.includes('请确认后端服务运行在 http://localhost:'));
      assert.ok((await card.locator('.state-detail').innerText()).trim().length > 0);
      const style = await card.evaluate(el => {
        const cs = getComputedStyle(el);
        const icon = el.querySelector('.state-icon');
        const title = el.querySelector('.state-title');
        return {
          borderLeftWidth: cs.borderLeftWidth,
          radius: cs.borderRadius,
          iconBg: getComputedStyle(icon).backgroundColor,
          iconColor: getComputedStyle(icon).color,
          titleColor: getComputedStyle(title).color,
        };
      });
      assert.equal(style.borderLeftWidth, '3px');
      assert.notEqual(style.radius, '0px');
      assert.notEqual(style.iconBg, 'rgba(0, 0, 0, 0)');
      assert.notEqual(style.iconColor, style.titleColor);
      const tutorialCenter = await card.evaluate(el => {
        const panel = document.getElementById('tutorial-panel').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          dx: Math.abs((box.left + box.right) / 2 - (panel.left + panel.right) / 2),
          dy: Math.abs((box.top + box.bottom) / 2 - (panel.top + panel.bottom) / 2),
        };
      });
      assert.ok(tutorialCenter.dx <= 2, `tutorial error card should be horizontally centered, got ${tutorialCenter.dx}`);
      assert.ok(tutorialCenter.dy <= 8, `tutorial error card should be vertically centered, got ${tutorialCenter.dy}`);
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-tutorial-list.png') });

      await errPage.click('#theme-btn');
      await errPage.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-tutorial-list-light.png') });
    } finally {
      await errPage.close().catch(() => {});
    }
  });

  await test('异常状态: 静态预览失败显示错误卡片而非普通输出框', async () => {
    await createStaticPreviewFixture();
    const errPage = await context.newPage();
    try {
      await errPage.addInitScript(() => localStorage.setItem('multilab-theme', 'dark'));
      await errPage.route(
        /\/api\/tutorials\/[^/]+\/preview\/[^/]+\/index\.html$/,
        route => route.abort('failed')
      );
      await errPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await errPage.waitForFunction(
        () => Boolean(document.querySelector('#step-now b')?.textContent?.trim()),
        null,
        { timeout: 15000 }
      );
      await errPage.click('#tutorial-picker-btn');
      await errPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await errPage.fill('#tutorial-picker-search', STATIC_PREVIEW_ID);
      const row = errPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${STATIC_PREVIEW_ID}"]`);
      await row.waitFor({ timeout: 5000 });
      await row.click();
      await errPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 1',
        null,
        { timeout: 15000 }
      );
      const card = errPage.locator('#pane-web-preview .aux-empty.error .state-card.state-error');
      await card.waitFor({ timeout: 15000 });
      const text = await card.innerText();
      assert.ok(text.includes('静态预览加载失败'));
      assert.ok(text.includes('steps/<id>/preview/index.html'));
      assert.ok((await card.locator('.state-detail').innerText()).trim().length > 0);
      assert.equal(await errPage.locator('#pane-web-preview .preview-output').count(), 0);
      const previewCenter = await card.evaluate(el => {
        const pane = document.getElementById('pane-web-preview').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          dx: Math.abs((box.left + box.right) / 2 - (pane.left + pane.right) / 2),
          dy: Math.abs((box.top + box.bottom) / 2 - (pane.top + pane.bottom) / 2),
        };
      });
      assert.ok(previewCenter.dx <= 2, `preview error card should be horizontally centered, got ${previewCenter.dx}`);
      assert.ok(previewCenter.dy <= 8, `preview error card should be vertically centered, got ${previewCenter.dy}`);
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-preview-static.png') });
    } finally {
      await errPage.close().catch(() => {});
      await fs.rm(STATIC_PREVIEW_DIR, { recursive: true, force: true });
    }
  });

  await test('异常状态: 保存失败使用统一右下角通知并保持信息与错误样式一致', async () => {
    const errPage = await context.newPage();
    try {
      await errPage.addInitScript(() => localStorage.setItem('multilab-theme', 'dark'));
      await errPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await errPage.waitForFunction(
        () => Boolean(document.querySelector('#step-now b')?.textContent?.trim()),
        null,
        { timeout: 15000 }
      );
      if (!(await errPage.locator('#tutorial-picker-label').innerText()).includes('C 语言实验')) {
        await errPage.click('#tutorial-picker-btn');
        await errPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
        await errPage.locator('#tutorial-picker-list .tutorial-picker-item[data-key="c-debug-lab"]').click();
        await errPage.waitForFunction(
          () => (document.getElementById('tutorial-picker-label')?.textContent || '').includes('C 语言实验'),
          null,
          { timeout: 15000 }
        );
      }
      await errPage.locator('#step-dots .step-dot[data-step-index="1"]').click();
      await errPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim().startsWith('2 /'),
        null,
        { timeout: 15000 }
      );
      await errPage.waitForFunction(
        () => document.getElementById('editor-column')?.dataset.accessReason === ''
          && !document.getElementById('run-btn')?.disabled,
        null,
        { timeout: 15000 }
      );
      await errPage.route(/\/api\/steps\/save$/, route => route.abort('failed'));
      await errPage.evaluate(async () => {
        const mod = await import('/js/step-actions.js');
        await mod.saveFile();
      });
      const toast = errPage.locator('#toast.show.error');
      await toast.waitFor({ timeout: 10000 });
      assert.ok((await toast.innerText()).includes('保存失败'));
      assert.equal(await toast.getAttribute('role'), 'alert');
      await errPage.waitForTimeout(260);
      const layout = await toast.evaluate(el => {
        const box = el.getBoundingClientRect();
        const icon = el.querySelector('.toast-icon');
        const cs = getComputedStyle(el);
        const iconCs = icon ? getComputedStyle(icon) : null;
        const iconBox = icon ? icon.getBoundingClientRect() : null;
        return {
          right: box.right,
          bottom: box.bottom,
          vw: window.innerWidth,
          vh: window.innerHeight,
          iconColor: iconCs?.color || '',
          iconBg: iconCs?.backgroundColor || '',
          padding: cs.padding,
          borderRadius: cs.borderRadius,
          fontSize: cs.fontSize,
          gap: cs.columnGap,
          iconWidth: Math.round(iconBox?.width || 0),
          iconHeight: Math.round(iconBox?.height || 0),
        };
      });
      assert.ok(layout.right <= layout.vw - 8, `toast should anchor right, got ${layout.right}/${layout.vw}`);
      assert.ok(layout.bottom <= layout.vh - 50, `toast should sit above step bar, got ${layout.bottom}/${layout.vh}`);
      assert.notEqual(layout.iconColor, '');
      assert.equal(await errPage.locator('#toast').count(), 1);
      assert.equal(await errPage.locator('#status-bar').count(), 0);
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-save-toast.png') });

      await errPage.evaluate(async () => {
        const { status } = await import('/js/ui.js');
        status('已保存当前步骤');
      });
      const infoToast = errPage.locator('#toast.show.info');
      await infoToast.waitFor({ timeout: 5000 });
      assert.ok((await infoToast.innerText()).includes('已保存当前步骤'));
      assert.equal(await infoToast.getAttribute('role'), 'status');
      const infoStyle = await infoToast.evaluate((el) => {
        const icon = el.querySelector('.toast-icon');
        const cs = getComputedStyle(el);
        const iconCs = icon ? getComputedStyle(icon) : null;
        const iconBox = icon ? icon.getBoundingClientRect() : null;
        return {
          iconBg: iconCs?.backgroundColor || '',
          padding: cs.padding,
          borderRadius: cs.borderRadius,
          fontSize: cs.fontSize,
          gap: cs.columnGap,
          iconWidth: Math.round(iconBox?.width || 0),
          iconHeight: Math.round(iconBox?.height || 0),
        };
      });
      assert.equal(infoStyle.padding, layout.padding);
      assert.equal(infoStyle.borderRadius, layout.borderRadius);
      assert.equal(infoStyle.fontSize, layout.fontSize);
      assert.equal(infoStyle.gap, layout.gap);
      assert.equal(infoStyle.iconWidth, layout.iconWidth);
      assert.equal(infoStyle.iconHeight, layout.iconHeight);
      assert.notEqual(infoStyle.iconBg, layout.iconBg);
    } finally {
      await errPage.close().catch(() => {});
    }
  });

  await test('异常状态: 编辑器与终端初始化失败在各自面板内显示错误卡片', async () => {
    const openEditablePage = async (routePattern, routeHandler) => {
      const errPage = await context.newPage();
      await errPage.addInitScript(() => localStorage.setItem('multilab-theme', 'dark'));
      await errPage.route(routePattern, routeHandler);
      await errPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await errPage.waitForFunction(
        () => Boolean(document.querySelector('#step-now b')?.textContent?.trim()),
        null,
        { timeout: 15000 }
      );
      if (!(await errPage.locator('#tutorial-picker-label').innerText()).includes('C 语言实验')) {
        await errPage.click('#tutorial-picker-btn');
        await errPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
        await errPage.locator('#tutorial-picker-list .tutorial-picker-item[data-key="c-debug-lab"]').click();
        await errPage.waitForFunction(
          () => (document.getElementById('tutorial-picker-label')?.textContent || '').includes('C 语言实验'),
          null,
          { timeout: 15000 }
        );
      }
      await errPage.locator('#step-dots .step-dot[data-step-index="1"]').click();
      await errPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim().startsWith('2 /')
          && document.getElementById('editor-column')?.dataset.accessReason === '',
        null,
        { timeout: 15000 }
      );
      return errPage;
    };
    const panelCenter = (page, card, containerSelector) => card.evaluate((el, selector) => {
      const container = document.querySelector(selector).getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return {
        dx: Math.abs((box.left + box.right) / 2 - (container.left + container.right) / 2),
        dy: Math.abs((box.top + box.bottom) / 2 - (container.top + container.bottom) / 2),
      };
    }, containerSelector);

    const editorPage = await openEditablePage(
      /\/vendor\/monaco-editor\/min\/vs\/loader\.js$/,
      route => route.abort('failed')
    );
    try {
      const overlay = editorPage.locator('#editor-wrap .panel-state-overlay.editor-state.error');
      await overlay.waitFor({ timeout: 15000 });
      const card = overlay.locator('.state-card.state-error');
      const text = await card.innerText();
      assert.ok(text.includes('编辑器加载失败'));
      assert.ok(text.includes('编辑器加载器未就绪'));
      assert.equal(await editorPage.locator('#loading-msg').evaluate(el => el.textContent.trim()), '');
      const center = await panelCenter(editorPage, card, '#editor-wrap');
      assert.ok(center.dx <= 2, `editor error card should be horizontally centered, got ${center.dx}`);
      assert.ok(center.dy <= 8, `editor error card should be vertically centered, got ${center.dy}`);
      assert.ok((await editorPage.locator('#tutorial-content').innerText()).trim().length > 10);
      await editorPage.waitForTimeout(320);
      await editorPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-editor-init.png') });
    } finally {
      await editorPage.close().catch(() => {});
    }

    const terminalPage = await openEditablePage(
      /\/vendor\/xterm\/lib\/xterm\.js$/,
      route => route.abort('failed')
    );
    try {
      const overlay = terminalPage.locator('.terminal-body .panel-state-overlay.terminal-state.error');
      await overlay.waitFor({ timeout: 15000 });
      const card = overlay.locator('.state-card.state-error');
      const text = await card.innerText();
      assert.ok(text.includes('终端加载失败'));
      assert.ok(text.includes('终端库未加载'));
      const center = await panelCenter(terminalPage, card, '.terminal-body');
      assert.ok(center.dx <= 2, `terminal error card should be horizontally centered, got ${center.dx}`);
      assert.ok(center.dy <= 8, `terminal error card should be vertically centered, got ${center.dy}`);
      await terminalPage.waitForTimeout(320);
      await terminalPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-terminal-init.png') });
    } finally {
      await terminalPage.close().catch(() => {});
    }
  });

  await test('异常状态: 环境与文件选择器失败使用统一错误卡片', async () => {
    const errPage = await context.newPage();
    try {
      await errPage.addInitScript(() => localStorage.setItem('multilab-theme', 'dark'));
      await errPage.route(/\/api\/diagnostics(\?|$)/, route => route.abort('failed'));
      await errPage.route(/\/api\/fs\/ls(\?|$)/, route => route.abort('failed'));
      await errPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await errPage.waitForFunction(
        () => Boolean(document.querySelector('#step-now b')?.textContent?.trim()),
        null,
        { timeout: 15000 }
      );

      await errPage.click('#diag-btn');
      const diagCard = errPage.locator('#pane-diagnostics .state-card.state-error');
      await diagCard.waitFor({ timeout: 15000 });
      assert.ok((await diagCard.innerText()).includes('加载环境信息失败'));
      assert.ok((await diagCard.locator('.state-detail').innerText()).trim().length > 0);
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-diagnostics.png') });
      await errPage.keyboard.press('Escape');
      await errPage.waitForFunction(() => !document.getElementById('env-menu')?.classList.contains('open'));

      await errPage.evaluate(async () => {
        const mod = await import('/js/file-picker.js');
        mod.openFilePicker();
      });
      const pickCard = errPage.locator('#file-picker-list .state-card.state-error');
      await pickCard.waitFor({ timeout: 10000 });
      assert.ok((await pickCard.innerText()).includes('读取目录失败'));
      assert.ok((await pickCard.locator('.state-detail').innerText()).trim().length > 0);
      await errPage.waitForTimeout(320);
      await errPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'error-file-picker.png') });
      await errPage.click('#file-picker-close-btn');
    } finally {
      await errPage.close().catch(() => {});
    }
  });

  await test('减少动态效果偏好下禁用过渡动画和步骤轨道平滑滚动', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    try {
      const durations = await page.evaluate(() => ({
        transition: getComputedStyle(document.getElementById('theme-btn')).transitionDuration,
        animation: getComputedStyle(document.getElementById('theme-btn')).animationDuration,
      }));
      for (const value of [durations.transition, durations.animation]) {
        for (const part of value.split(',')) {
          assert.ok(parseFloat(part) <= 0.01, `duration should collapse under reduced motion: ${value}`);
        }
      }
      const lastIndex = await page.evaluate(async () => {
        const { state } = await import('/js/state.js');
        window.__mlTestState = state;
        return state.currentTutorial.steps.length - 1;
      });
      await page.locator('#step-dots .step-dot[data-step-index="0"]').click();
      await page.waitForFunction(() => {
        const state = window.__mlTestState;
        return state?.stepLoading === false && state.currentStep === 0;
      }, null, { timeout: 15000 });
      await page.locator(`#step-dots .step-dot[data-step-index="${lastIndex}"]`).click();
      await page.waitForFunction(index => {
        const state = window.__mlTestState;
        return state?.stepLoading === false && state.currentStep === index;
      }, lastIndex, { timeout: 15000 });
      assert.notEqual(
        await page.locator('#step-dots').getAttribute('data-rail-animating'),
        '1'
      );
    } finally {
      await page.emulateMedia({ reducedMotion: null });
    }
  });

  await test('手动重连按钮会重建终端 WebSocket 并恢复连接状态', async () => {
    await page.click('#diag-btn');
    await page.waitForFunction(() => document.getElementById('env-menu')?.classList.contains('open'));
    await page.evaluate(async () => {
      const { state } = await import('/js/state.js');
      const { renderReconnectButton } = await import('/js/runtime-info.js');
      state.reconnectNeeded = true;
      window.__mlTestState = state;
      renderReconnectButton();
    });
    const reconnectBtn = page.locator('#reconnect-btn');
    assert.equal(await reconnectBtn.isVisible(), true);
    assert.equal(await reconnectBtn.isEnabled(), true);
    await reconnectBtn.click();
    await page.waitForFunction(() => {
      const state = window.__mlTestState;
      return Boolean(state && state.ws?.readyState === WebSocket.OPEN && state.reconnectNeeded === false);
    }, null, { timeout: 10000 });
    assert.equal(await reconnectBtn.isVisible(), false);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('env-menu')?.classList.contains('open'));
  });

  await test('Notebook 面板支持布局、只读输出、单元格编辑保存与外部同步', async () => {
    await createNotebookUiFixture();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-notebook-'));
    let isoServer = null;
    let isoWss = null;
    let isoContext = null;
    let isoServices = null;
    let isoConfig = null;
    try {
      isoConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(tmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      isoServices = createServices(isoConfig, { localLabSupported: () => true });
      const home = path.join(tmp, 'home');
      const workspaceLink = path.join(home, '.multilab', 'workspace');
      const provider = new LocalRuntimeProvider({
        workspaceDir: isoConfig.workspaceDir,
        hostSavesDir: isoConfig.hostSavesDir,
        workspaceLink,
      });
      const scriptsDir = path.join(tmp, 'scripts');
      await fs.mkdir(scriptsDir, { recursive: true });
      provider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
      isoServices.runtimeManager.registerProvider(provider);
      await isoServices.environmentStore.write('local');
      const isoRuntime = await startRuntimeServer(isoServices, { startExternalWatch: false });
      isoServer = isoRuntime.server;
      isoWss = isoRuntime.wss;
      const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
      isoContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const nbPage = await isoContext.newPage();
      const nbErrors = [];
      const nbConsoleErrors = [];
      nbPage.on('pageerror', err => nbErrors.push(err.message));
      nbPage.on('console', msg => {
        if (msg.type() === 'error') nbConsoleErrors.push(msg.text());
      });

      await nbPage.goto(isoBase, { waitUntil: 'domcontentloaded' });
      await nbPage.waitForSelector('#step-now b', { timeout: 15000 });
      await nbPage.click('#tutorial-picker-btn');
      await nbPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await nbPage.fill('#tutorial-picker-search', NOTEBOOK_UI_ID);
      const pickerRow = nbPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${NOTEBOOK_UI_ID}"]`);
      await pickerRow.waitFor({ timeout: 5000 });
      await pickerRow.click();
      await nbPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 3',
        null,
        { timeout: 15000 }
      );
      await nbPage.waitForFunction(() => {
        const panel = document.getElementById('notebook-panel');
        return Boolean(
          panel
          && getComputedStyle(panel).display !== 'none'
          && document.querySelectorAll('#notebook-cells .nb-cell').length === 3
        );
      }, null, { timeout: 15000 });
      await nbPage.waitForSelector('#notebook-cells .nb-code-editor .monaco-editor', { timeout: 15000 });

      const layoutInfo = await nbPage.evaluate(() => {
        const visible = (id) => {
          const el = document.getElementById(id);
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          return getComputedStyle(el).display !== 'none' && rect.width > 0 && rect.height > 0;
        };
        const toggle = document.querySelector('#panel-toggles [data-panel-toggle="notebook"]');
        return {
          notebook: visible('notebook-panel'),
          tutorial: visible('tutorial-panel'),
          editor: visible('editor-column'),
          preview: visible('preview-column'),
          terminal: visible('terminal-wrap'),
          headTitle: document.querySelector('#notebook-panel .notebook-head-title')?.textContent?.trim(),
          headFile: document.getElementById('notebook-head-file')?.textContent?.trim(),
          badgeHidden: document.getElementById('notebook-head-badge')?.hidden,
          toggleExists: Boolean(toggle),
          togglePressed: toggle?.getAttribute('aria-pressed'),
        };
      });
      assert.equal(layoutInfo.notebook, true);
      assert.equal(layoutInfo.tutorial, true);
      assert.equal(layoutInfo.editor, false);
      assert.equal(layoutInfo.preview, false);
      assert.equal(layoutInfo.terminal, false);
      assert.equal(layoutInfo.headTitle, '笔记本');
      assert.equal(layoutInfo.headFile, 'edit.ipynb');
      assert.equal(layoutInfo.badgeHidden, true);
      assert.equal(layoutInfo.toggleExists, true);
      assert.equal(layoutInfo.togglePressed, 'true');
      const openFiles = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return state.currentFiles.map(file => file.name);
      });
      assert.ok(openFiles.includes('note.txt'));
      assert.ok(!openFiles.some(name => name.endsWith('.ipynb')));

      await nbPage.click('#panel-toggles-open');
      await nbPage.waitForSelector('#topology-overlay:not([hidden])');
      const topology = await nbPage.evaluate(() => ({
        kinds: [...document.querySelectorAll('#topology-canvas .topology-block')].map(el => el.dataset.kind).sort(),
        text: document.getElementById('topology-canvas')?.textContent || '',
      }));
      assert.deepEqual(topology.kinds, ['notebook', 'tutorial']);
      assert.ok(topology.text.includes('笔记本'));
      await nbPage.click('#topology-cancel-btn');
      await nbPage.waitForSelector('#topology-overlay', { state: 'hidden' });

      const cells = await nbPage.locator('#notebook-cells .nb-cell').evaluateAll(els => els.map(el => ({
        type: el.dataset.cellType,
        index: el.dataset.cellIndex,
        position: el.querySelector('.nb-cell-position')?.textContent?.trim(),
        status: el.querySelector('.nb-cell-status')?.textContent?.trim(),
        markdown: el.querySelector('.nb-md-rendered')?.innerHTML || '',
        isMonaco: Boolean(el.querySelector('.nb-code-editor .monaco-editor')),
      })));
      assert.equal(cells.length, 3);
      assert.equal(cells[0].type, 'markdown');
      assert.equal(cells[0].position, '#1');
      assert.equal(cells[0].status, 'md');
      assert.ok(cells[0].markdown.includes('Notebook Title'));
      assert.ok(cells[0].markdown.includes('<strong>bold</strong>'));
      assert.equal(cells[1].type, 'code');
      assert.equal(cells[1].position, '#2');
      assert.equal(cells[1].status, '[7]:');
      assert.equal(cells[1].isMonaco, true);
      assert.equal(cells[2].position, '#3');
      assert.equal(cells[2].status, '[ ]:');

      const outputs = await nbPage.evaluate(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        const texts = selector => [...cell.querySelectorAll(selector)].map(el => el.textContent);
        const html = cell.querySelector('.nb-output-html');
        return {
          streams: texts('.nb-output-stream'),
          stderr: texts('.nb-output-stderr'),
          errors: texts('.nb-output-error'),
          notices: texts('.nb-output-notice'),
          html: html?.innerHTML || '',
          htmlImgs: [...cell.querySelectorAll('.nb-output-html img')].map(img => ({
            alt: img.getAttribute('alt'),
            src: img.getAttribute('src') || '',
          })),
          images: [...cell.querySelectorAll('img.nb-output-image')].map(img => ({
            alt: img.getAttribute('alt'),
            src: img.getAttribute('src') || '',
          })),
          pwned: window.__nbPwned,
        };
      });
      assert.ok(outputs.streams.some(text => text.includes('hello') && text.includes('red') && !text.includes('\u001b')));
      assert.ok(outputs.stderr.some(text => text.includes('warn-line')));
      assert.ok(outputs.errors.some(text => text.includes('ValueError: bad') && !text.includes('\u001b')));
      assert.ok(outputs.notices.some(text => text.includes('不支持的输出类型') && text.includes('application/vnd.custom+xml')));
      assert.ok(outputs.html.includes('<table') && outputs.html.includes('cell-safe'));
      assert.ok(!outputs.html.includes('<script'));
      assert.ok(!outputs.html.includes('onerror'));
      assert.ok(!outputs.html.includes('evil.invalid'));
      assert.equal(outputs.htmlImgs.length, 1);
      assert.equal(outputs.htmlImgs[0].alt, 'inline-safe');
      assert.ok(outputs.htmlImgs[0].src.startsWith('data:image/png;base64,'));
      assert.equal(outputs.images.length, 2);
      assert.ok(outputs.images.some(img => img.src.startsWith('data:image/png;base64,')));
      assert.ok(outputs.images.some(img => img.src.startsWith('data:image/svg+xml;charset=utf-8,')));
      assert.ok(outputs.images.every(img => img.alt === '笔记本输出图像'));
      assert.equal(outputs.pwned, undefined);
      const nbSelectable = await nbPage.evaluate(() => ({
        markdown: getComputedStyle(document.querySelector('.nb-md-rendered')).userSelect,
        outputs: getComputedStyle(document.querySelector('.nb-outputs')).userSelect,
      }));
      assert.equal(nbSelectable.markdown, 'text');
      assert.equal(nbSelectable.outputs, 'text');

      const readNotebookEditorHeights = () => nbPage.evaluate(() => {
        const editors = (globalThis.monaco?.editor?.getEditors?.() || [])
          .filter(editor => editor.getDomNode?.()?.closest?.('#notebook-cells'));
        return editors.map(editor => {
          const cellEl = editor.getDomNode().closest('.nb-cell');
          const host = editor.getDomNode().closest('.nb-code-editor');
          return {
            cellIndex: cellEl?.dataset.cellIndex || '',
            styleHeight: parseFloat(host?.style.height || '0'),
            expected: Math.min(Math.max(editor.getContentHeight(), 76), 520),
          };
        });
      });
      const assertNotebookEditorsFit = async (label) => {
        await nbPage.waitForTimeout(400);
        const heights = await readNotebookEditorHeights();
        assert.ok(heights.length > 0, `${label}: notebook code editors should exist`);
        for (const item of heights) {
          assert.ok(
            Math.abs(item.styleHeight - item.expected) <= 1,
            `${label}: cell ${item.cellIndex} height ${item.styleHeight} should match content height ${item.expected}`
          );
        }
        return heights;
      };

      const initialHeights = await assertNotebookEditorsFit('initial');
      await nbPage.setViewportSize({ width: 900, height: 900 });
      const narrowHeights = await assertNotebookEditorsFit('narrow');
      const initialLongCell = initialHeights.find(item => item.cellIndex === '1');
      const narrowLongCell = narrowHeights.find(item => item.cellIndex === '1');
      assert.ok(
        narrowLongCell.expected > initialLongCell.expected,
        `narrow viewport should wrap the long code line (${initialLongCell.expected} -> ${narrowLongCell.expected})`
      );
      await nbPage.setViewportSize({ width: 1440, height: 900 });
      await assertNotebookEditorsFit('restored');

      const bigOutput = await nbPage.evaluate(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="2"]');
        const pre = cell.querySelector('.nb-output-stream');
        return {
          textLen: pre?.textContent.length || 0,
          notices: [...cell.querySelectorAll('.nb-output-notice')].map(el => el.textContent),
          contentVisibility: getComputedStyle(cell).contentVisibility,
          maxHeight: getComputedStyle(pre).maxHeight,
        };
      });
      assert.ok(bigOutput.textLen > 0 && bigOutput.textLen <= 256 * 1024);
      assert.ok(bigOutput.notices.some(text => text.includes('输出过大，已截断')));
      assert.equal(bigOutput.contentVisibility, 'auto');
      assert.equal(bigOutput.maxHeight, '420px');

      const initialVersion = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return state.currentNotebook.version;
      });

      const mdCell = nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"]');
      await mdCell.locator('[data-action="toggle-edit"]').click();
      const mdSource = nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-source');
      await mdSource.waitFor({ timeout: 5000 });
      await mdSource.fill('# Updated Notebook Title');
      const dirtyChrome = await nbPage.evaluate(() => {
        const badge = document.getElementById('notebook-head-badge');
        const save = document.querySelector('#notebook-toolbar [data-action="save"]');
        return {
          text: badge?.textContent?.trim(),
          hidden: badge?.hidden,
          dirtyClass: badge?.classList.contains('is-dirty'),
          saveDisabled: save?.disabled,
        };
      });
      assert.equal(dirtyChrome.text, '未保存');
      assert.equal(dirtyChrome.hidden, false);
      assert.equal(dirtyChrome.dirtyClass, true);
      assert.equal(dirtyChrome.saveDisabled, false);
      await mdCell.locator('[data-action="toggle-edit"]').click();
      await nbPage.waitForFunction(() => (
        document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-rendered h1')
          ?.textContent.trim() === 'Updated Notebook Title'
      ));

      await nbPage.click('#notebook-toolbar [data-action="add-code"]');
      await nbPage.waitForFunction(() => {
        const items = document.querySelectorAll('#notebook-cells .nb-cell');
        return items.length === 4 && items[3].dataset.cellType === 'code';
      });
      await nbPage.waitForSelector('#notebook-cells .nb-cell[data-cell-index="3"] .nb-code-editor .monaco-editor', { timeout: 15000 });
      const addedCode = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const cells = state.currentNotebook.notebook.cells;
        const last = cells[cells.length - 1];
        const models = globalThis.monaco?.editor?.getModels?.() || [];
        const model = models.find(item => item.getValue() === '') || models[models.length - 1];
        if (model) model.setValue("print('added-code')");
        return {
          count: cells.length,
          type: last.cell_type,
          id: last.id,
          source: last.source,
        };
      });
      assert.equal(addedCode.count, 4);
      assert.equal(addedCode.type, 'code');
      assert.match(addedCode.id, /^[a-z0-9]{8}$/);
      assert.equal(addedCode.source, "print('added-code')");

      await nbPage.click('#notebook-toolbar [data-action="add-markdown"]');
      await nbPage.waitForFunction(() => {
        const items = document.querySelectorAll('#notebook-cells .nb-cell');
        return items.length === 5
          && items[4].dataset.cellType === 'markdown'
          && Boolean(items[4].querySelector('.nb-md-source'));
      });
      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="4"] .nb-md-source')
        .fill('## Added Markdown');
      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="4"] [data-action="move-up"]').click();
      await nbPage.waitForFunction(() => {
        const items = document.querySelectorAll('#notebook-cells .nb-cell');
        return items.length === 5
          && items[3].dataset.cellType === 'markdown'
          && items[4].dataset.cellType === 'code';
      });
      const movedOrder = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return state.currentNotebook.notebook.cells.map(cell => ({
          type: cell.cell_type,
          source: Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || ''),
          hasOutputs: Object.prototype.hasOwnProperty.call(cell, 'outputs'),
          hasCount: Object.prototype.hasOwnProperty.call(cell, 'execution_count'),
        }));
      });
      assert.equal(movedOrder[3].type, 'markdown');
      assert.equal(movedOrder[3].source, '## Added Markdown');
      assert.equal(movedOrder[4].type, 'code');

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="3"] select.nb-cell-type').selectOption('raw');
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        return Boolean(
          cell
          && cell.dataset.cellType === 'raw'
          && cell.querySelector('.nb-raw-static')?.textContent === '## Added Markdown'
        );
      });
      const rawCell = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const cell = state.currentNotebook.notebook.cells[3];
        return {
          type: cell.cell_type,
          source: cell.source,
          hasOutputs: Object.prototype.hasOwnProperty.call(cell, 'outputs'),
          hasCount: Object.prototype.hasOwnProperty.call(cell, 'execution_count'),
        };
      });
      assert.equal(rawCell.type, 'raw');
      assert.equal(rawCell.source, '## Added Markdown');
      assert.equal(rawCell.hasOutputs, false);
      assert.equal(rawCell.hasCount, false);

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="4"] [data-action="delete-cell"]').click();
      await nbPage.waitForFunction(() => document.querySelectorAll('#notebook-cells .nb-cell').length === 4);

      const saveRequest = nbPage.waitForResponse(
        res => res.url().endsWith('/api/steps/save') && res.request().method() === 'POST'
      );
      await nbPage.click('#notebook-toolbar [data-action="save"]');
      const saveResponse = await saveRequest;
      assert.equal(saveResponse.status(), 200);
      await nbPage.waitForFunction(() => {
        const badge = document.getElementById('notebook-head-badge');
        const save = document.querySelector('#notebook-toolbar [data-action="save"]');
        return badge?.hidden === true && save?.disabled === true;
      });
      const savedState = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const nb = state.currentNotebook;
        return {
          version: nb.version,
          dirty: nb.dirty,
          heading: document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-rendered h1')
            ?.textContent?.trim(),
          cells: nb.notebook.cells.map(cell => ({
            type: cell.cell_type,
            source: Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || ''),
            outputs: Array.isArray(cell.outputs) ? cell.outputs.length : null,
          })),
        };
      });
      assert.ok(savedState.version && savedState.version !== initialVersion);
      assert.equal(savedState.dirty, false);
      assert.equal(savedState.heading, 'Updated Notebook Title');
      assert.equal(savedState.cells.length, 4);
      assert.equal(savedState.cells[0].source, '# Updated Notebook Title');
      assert.equal(savedState.cells[3].type, 'raw');
      assert.equal(savedState.cells[1].outputs, 8);

      const notebookSavePath = path.join(
        isoConfig.runtimeStateDir, 'saves', NOTEBOOK_UI_ID, 'dev', 'steps', '01-edit', 'files', 'edit.ipynb'
      );
      const diskNotebook = JSON.parse(await fs.readFile(notebookSavePath, 'utf8'));
      const sourceText = value => (Array.isArray(value) ? value.join('') : String(value || ''));
      assert.equal(sourceText(diskNotebook.cells[0].source), '# Updated Notebook Title');
      assert.equal(diskNotebook.cells.length, 4);
      assert.equal(diskNotebook.cells[1].outputs.length, 8);

      const externalNotebook = JSON.parse(JSON.stringify(diskNotebook));
      externalNotebook.cells[1].outputs.push({
        output_type: 'stream',
        name: 'stdout',
        text: ['external-output\n'],
      });
      const writeExternal = async (content) => {
        await fs.writeFile(notebookSavePath, content, 'utf8');
        const active = isoServices.saveService.activeStep;
        isoServices.workspaceService.publishWorkspaceChanged(WORKSPACE_CHANGE_REASON.EXTERNAL, {
          tutorialId: active.tutorialKey,
          stepId: active.stepId,
          generation: active.generation,
        });
        return { status: 200, version: fileContentVersion(content) };
      };
      const externalWrite = await writeExternal(`${JSON.stringify(externalNotebook, null, 1)}\n`);
      assert.equal(externalWrite.status, 200);
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        return [...(cell?.querySelectorAll('.nb-output-stream') || [])]
          .some(el => el.textContent.includes('external-output'));
      }, null, { timeout: 15000 });
      const afterExternal = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return { dirty: state.currentNotebook.dirty, version: state.currentNotebook.version };
      });
      assert.equal(afterExternal.dirty, false);
      assert.equal(afterExternal.version, externalWrite.version);

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"] [data-action="toggle-edit"]').click();
      const conflictSource = nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-source');
      await conflictSource.waitFor({ timeout: 5000 });
      await conflictSource.fill('# Local Unsaved Edit');
      const externalNotebook2 = JSON.parse(JSON.stringify(externalNotebook));
      externalNotebook2.cells[1].outputs.push({
        output_type: 'stream',
        name: 'stdout',
        text: ['external-two\n'],
      });
      const secondWrite = await writeExternal(`${JSON.stringify(externalNotebook2, null, 1)}\n`);
      assert.equal(secondWrite.status, 200);
      const conflictToast = nbPage.locator('#toast.show.error');
      await conflictToast.waitFor({ timeout: 10000 });
      assert.ok((await conflictToast.innerText()).includes('edit.ipynb'));
      const conflictState = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const textarea = document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-source');
        return { dirty: state.currentNotebook.dirty, value: textarea?.value || '' };
      });
      assert.equal(conflictState.dirty, true);
      assert.equal(conflictState.value, '# Local Unsaved Edit');

      await nbPage.click('#notebook-toolbar [data-action="save"]');
      const conflictDialog = nbPage.locator('.picker-overlay .app-dialog');
      await conflictDialog.waitFor({ timeout: 10000 });
      const conflictText = await conflictDialog.innerText();
      assert.ok(conflictText.includes('文件已被外部修改'));
      assert.ok(conflictText.includes('edit.ipynb'));
      await conflictDialog.locator('.dialog-actions button', { hasText: '重新加载磁盘内容' }).click();
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"]');
        const heading = cell?.querySelector('.nb-md-rendered h1')?.textContent?.trim();
        const outputs = [...document.querySelectorAll('.nb-output-stream')].map(el => el.textContent).join('\n');
        return heading === 'Updated Notebook Title' && !cell.querySelector('.nb-md-source') && outputs.includes('external-two');
      }, null, { timeout: 15000 });
      const afterConflict = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return { dirty: state.currentNotebook.dirty };
      });
      assert.equal(afterConflict.dirty, false);

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"] [data-action="toggle-edit"]').click();
      const reloadSource = nbPage.locator('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-source');
      await reloadSource.waitFor({ timeout: 5000 });
      await reloadSource.fill('# Reload Should Discard');
      await nbPage.click('#notebook-toolbar [data-action="reload"]');
      const reloadDialog = nbPage.locator('.picker-overlay .app-dialog');
      await reloadDialog.waitFor({ timeout: 10000 });
      assert.ok((await reloadDialog.innerText()).includes('确认重新加载笔记本'));
      await reloadDialog.locator('.dialog-actions button.danger').click();
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"]');
        return cell?.querySelector('.nb-md-rendered h1')?.textContent?.trim() === 'Updated Notebook Title'
          && !cell.querySelector('.nb-md-source');
      }, null, { timeout: 15000 });
      const afterReload = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return { dirty: state.currentNotebook.dirty };
      });
      assert.equal(afterReload.dirty, false);

      await nbPage.locator('#panel-toggles [data-panel-toggle="notebook"]').click();
      await nbPage.waitForFunction(() => (
        document.getElementById('notebook-panel')?.style.display === 'none'
        && document.querySelectorAll('#notebook-cells .nb-cell').length === 0
      ));
      assert.equal(
        await nbPage.locator('#panel-toggles [data-panel-toggle="notebook"]').getAttribute('aria-pressed'),
        'false'
      );
      await nbPage.locator('#panel-toggles [data-panel-toggle="notebook"]').click();
      await nbPage.waitForFunction(() => (
        document.getElementById('notebook-panel')?.style.display !== 'none'
        && document.querySelectorAll('#notebook-cells .nb-cell').length === 4
      ));

      await nbPage.locator('#step-dots .step-dot[data-step-index="1"]').click();
      await nbPage.waitForFunction(() => (
        document.querySelector('#step-now b')?.textContent?.trim() === '2 / 3'
        && document.getElementById('notebook-head-file')?.textContent?.trim() === 'lecture.ipynb'
      ), null, { timeout: 15000 });
      await nbPage.waitForFunction(() => document.querySelectorAll('#notebook-cells .nb-cell').length === 2);
      const lecture = await nbPage.evaluate(() => ({
        badge: document.getElementById('notebook-head-badge')?.textContent?.trim(),
        badgeHidden: document.getElementById('notebook-head-badge')?.hidden,
        actions: document.querySelectorAll('#notebook-cells .nb-cell-actions').length,
        toolbarButtons: [...document.querySelectorAll('#notebook-toolbar [data-action]')].map(btn => btn.dataset.action),
        codeStatic: [...document.querySelectorAll('.nb-code-static')].map(el => el.textContent),
        markdown: document.querySelector('.nb-md-rendered')?.textContent || '',
        output: [...document.querySelectorAll('.nb-output-stream')].map(el => el.textContent).join('\n'),
        monaco: document.querySelectorAll('#notebook-cells .monaco-editor').length,
        images: document.querySelectorAll('#notebook-cells .nb-output-image').length,
      }));
      assert.equal(lecture.badge, '只读');
      assert.equal(lecture.badgeHidden, false);
      assert.equal(lecture.actions, 0);
      assert.deepEqual(lecture.toolbarButtons, ['reload']);
      assert.ok(lecture.codeStatic.some(text => text.includes("print('lecture')")));
      assert.ok(lecture.markdown.includes('Lecture Notes'));
      assert.ok(lecture.output.includes('lecture-output'));
      assert.equal(lecture.monaco, 0);

      await nbPage.locator('#step-dots .step-dot[data-step-index="2"]').click();
      await nbPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '3 / 3',
        null,
        { timeout: 15000 }
      );
      await nbPage.waitForFunction(() => document.getElementById('notebook-panel')?.style.display === 'none');
      const plain = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          notebook: state.currentNotebook,
          toggle: Boolean(document.querySelector('#panel-toggles [data-panel-toggle="notebook"]')),
          cellCount: document.querySelectorAll('#notebook-cells .nb-cell').length,
        };
      });
      assert.equal(plain.notebook, null);
      assert.equal(plain.toggle, false);
      assert.equal(plain.cellCount, 0);

      await nbPage.locator('#step-dots .step-dot[data-step-index="0"]').click();
      await nbPage.waitForFunction(() => (
        document.querySelector('#step-now b')?.textContent?.trim() === '1 / 3'
        && document.getElementById('notebook-head-file')?.textContent?.trim() === 'edit.ipynb'
      ), null, { timeout: 15000 });
      await nbPage.waitForFunction(() => document.querySelectorAll('#notebook-cells .nb-cell').length === 4);
      await nbPage.waitForSelector('#notebook-cells .nb-code-editor .monaco-editor', { timeout: 15000 });
      await assertNotebookEditorsFit('step return');
      const returned = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          dirty: state.currentNotebook.dirty,
          heading: document.querySelector('#notebook-cells .nb-cell[data-cell-index="0"] .nb-md-rendered h1')
            ?.textContent?.trim(),
          outputs: [...document.querySelectorAll('.nb-output-stream')].map(el => el.textContent).join('\n'),
        };
      });
      assert.equal(returned.dirty, false);
      assert.equal(returned.heading, 'Updated Notebook Title');
      assert.ok(returned.outputs.includes('external-two'));

      assert.deepEqual(nbErrors, []);
      assert.deepEqual(
        nbConsoleErrors.filter(msg => !/status of 409 \(Conflict\)/.test(msg)),
        []
      );
    } finally {
      await isoContext?.close().catch(() => {});
      if (isoWss) {
        for (const client of isoWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => isoWss.close(resolve));
      }
      if (isoServer) {
        await new Promise(resolve => {
          isoServer.close(resolve);
          isoServer.closeAllConnections?.();
        });
      }
      await isoServices?.runtimeManager.clearSession().catch(() => {});
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(NOTEBOOK_UI_DIR, { recursive: true, force: true });
    }
  });

  await test('Notebook 交互运行支持流式输出、自动保存、中断、重启与内核清理', async () => {
    await fs.chmod(FAKE_NOTEBOOK_PYTHON, 0o755);
    await createNotebookRunUiFixture();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-notebook-run-'));
    let isoServer = null;
    let isoWss = null;
    let isoContext = null;
    let isoServices = null;
    let isoConfig = null;
    try {
      isoConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(tmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
        MULTILAB_NOTEBOOK_PYTHON: FAKE_NOTEBOOK_PYTHON,
      });
      isoServices = createServices(isoConfig, { localLabSupported: () => true });
      const home = path.join(tmp, 'home');
      const workspaceLink = path.join(home, '.multilab', 'workspace');
      const provider = new LocalRuntimeProvider({
        workspaceDir: isoConfig.workspaceDir,
        hostSavesDir: isoConfig.hostSavesDir,
        workspaceLink,
        notebookPython: FAKE_NOTEBOOK_PYTHON,
      });
      provider.session.home = home;
      provider.session.rcFile = path.join(home, '.multilab', 'bashrc');
      const scriptsDir = path.join(tmp, 'scripts');
      await fs.mkdir(scriptsDir, { recursive: true });
      provider.session.tempScriptPath = (stepId, commandId) => (
        path.join(scriptsDir, `${stepId}.${commandId}.py`)
      );
      isoServices.runtimeManager.registerProvider(provider);
      await isoServices.environmentStore.write('local');
      const isoRuntime = await startRuntimeServer(isoServices, { startExternalWatch: false });
      isoServer = isoRuntime.server;
      isoWss = isoRuntime.wss;
      const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
      isoContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const nbPage = await isoContext.newPage();
      const nbErrors = [];
      const nbConsoleErrors = [];
      nbPage.on('pageerror', err => nbErrors.push(err.message));
      nbPage.on('console', msg => {
        if (msg.type() === 'error') nbConsoleErrors.push(msg.text());
      });
      const waitForKernelIdle = async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          if (isoServices.notebookKernelService.status().kernel === 'idle'
            && !isoServices.notebookKernelService.isBusy()) return;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('timeout waiting for notebook kernel idle');
      };
      const notebookSavePath = path.join(
        isoConfig.runtimeStateDir, 'saves', NOTEBOOK_RUN_UI_ID, 'dev',
        'steps', '01-run', 'files', 'run.ipynb'
      );
      const readSavedNotebook = async () => JSON.parse(await fs.readFile(notebookSavePath, 'utf8'));
      const waitIdleSaved = async () => {
        await nbPage.waitForFunction(() => {
          const state = window.__notebookRunState;
          return Boolean(state?.currentNotebook)
            && state.notebookBusy === false
            && state.currentNotebook.dirty === false
            && document.getElementById('notebook-kernel-status')?.textContent?.trim() === '内核：空闲';
        }, null, { timeout: 15000 });
      };

      await nbPage.goto(isoBase, { waitUntil: 'domcontentloaded' });
      await nbPage.waitForSelector('#step-now b', { timeout: 15000 });
      await nbPage.click('#tutorial-picker-btn');
      await nbPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await nbPage.fill('#tutorial-picker-search', NOTEBOOK_RUN_UI_ID);
      const pickerRow = nbPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${NOTEBOOK_RUN_UI_ID}"]`);
      await pickerRow.waitFor({ timeout: 5000 });
      await pickerRow.click();
      await nbPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 2',
        null,
        { timeout: 15000 }
      );
      await nbPage.waitForFunction(() => (
        document.getElementById('notebook-panel')?.style.display !== 'none'
        && document.querySelectorAll('#notebook-cells .nb-cell').length === 4
      ), null, { timeout: 15000 });
      await nbPage.waitForFunction(() => {
        const el = document.getElementById('notebook-kernel-status');
        return Boolean(el && !el.hidden && el.textContent.trim() === '内核：空闲');
      }, null, { timeout: 15000 });
      await nbPage.waitForSelector('#notebook-cells .nb-code-editor .monaco-editor', { timeout: 15000 });
      await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        window.__notebookRunState = state;
        window.__nbCellRefs = [...document.querySelectorAll('#notebook-cells .nb-cell')];
        window.__nbEditorRefs = (globalThis.monaco?.editor?.getEditors?.() || [])
          .filter(editor => editor.getDomNode?.()?.closest?.('#notebook-cells'));
      });

      const initial = await nbPage.evaluate(() => ({
        toolbar: [...document.querySelectorAll('#notebook-toolbar [data-action]')].map(btn => ({
          action: btn.dataset.action,
          disabled: btn.disabled,
        })),
        kernelHidden: document.getElementById('notebook-kernel-status')?.hidden,
        kernelText: document.getElementById('notebook-kernel-status')?.textContent?.trim(),
        runButtons: document.querySelectorAll('#notebook-cells [data-action="run-cell"]').length,
        toolbarRole: document.getElementById('notebook-toolbar')?.getAttribute('role'),
        toolbarLabel: document.getElementById('notebook-toolbar')?.getAttribute('aria-label'),
        listRole: document.getElementById('notebook-cells')?.getAttribute('role'),
        listLabel: document.getElementById('notebook-cells')?.getAttribute('aria-label'),
        cellRoles: [...document.querySelectorAll('#notebook-cells .nb-cell')].map(el => el.getAttribute('role')),
        cellAria: [...document.querySelectorAll('#notebook-cells .nb-cell')].map(el => el.getAttribute('aria-label')),
        cellPositions: [...document.querySelectorAll('#notebook-cells .nb-cell .nb-cell-position')].map(el => el.textContent.trim()),
        kernelRole: document.getElementById('notebook-kernel-status')?.getAttribute('role'),
        kernelLive: document.getElementById('notebook-kernel-status')?.getAttribute('aria-live'),
      }));
      assert.deepEqual(
        initial.toolbar.map(btn => btn.action),
        ['add-code', 'add-markdown', 'run-all', 'interrupt', 'restart-kernel', 'save', 'reload']
      );
      const initialDisabled = Object.fromEntries(initial.toolbar.map(btn => [btn.action, btn.disabled]));
      assert.equal(initialDisabled['run-all'], false);
      assert.equal(initialDisabled.interrupt, true);
      assert.equal(initialDisabled['restart-kernel'], false);
      assert.equal(initialDisabled.save, true);
      assert.equal(initialDisabled.reload, false);
      assert.equal(initial.kernelHidden, false);
      assert.equal(initial.kernelText, '内核：空闲');
      assert.equal(initial.runButtons, 3);
      assert.equal(initial.toolbarRole, 'toolbar');
      assert.equal(initial.toolbarLabel, '笔记本操作');
      assert.equal(initial.listRole, 'list');
      assert.equal(initial.listLabel, '笔记本单元格列表');
      assert.deepEqual(initial.cellRoles, ['listitem', 'listitem', 'listitem', 'listitem']);
      assert.deepEqual(initial.cellAria, ['单元格 1', '单元格 2', '单元格 3', '单元格 4']);
      assert.deepEqual(initial.cellPositions, ['#1', '#2', '#3', '#4']);
      assert.equal(initial.kernelRole, 'status');
      assert.equal(initial.kernelLive, 'polite');

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="1"] [data-action="run-cell"]').click();
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        const streams = [...(cell?.querySelectorAll('.nb-output-stream') || [])]
          .map(el => el.textContent)
          .join('\n');
        return cell?.querySelector('.nb-cell-status')?.textContent?.trim() === '[1]:'
          && streams.includes('hello-ui')
          && streams.includes('42');
      }, null, { timeout: 15000 });
      await waitIdleSaved();
      const firstDisk = await readSavedNotebook();
      assert.equal(firstDisk.cells[1].execution_count, 1);
      assert.ok(firstDisk.cells[1].outputs.some(output => (
        output.output_type === 'stream' && String(output.text).includes('hello-ui')
      )));
      assert.ok(firstDisk.cells[1].outputs.some(output => (
        output.output_type === 'execute_result'
        && output.data?.['text/plain'] === '42'
      )));

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="3"] [data-action="run-cell"]').click();
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        return state?.notebookBusy === true
          && Boolean(cell?.querySelector('.nb-live-outputs')?.textContent.includes('partial'));
      }, null, { timeout: 15000 });
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        const live = cell?.querySelector('.nb-live-outputs');
        return Boolean(live?.textContent.includes('partial')
          && live?.textContent.includes('partial-second'));
      }, null, { timeout: 5000 });
      const busyState = await nbPage.evaluate(() => {
        const buttonStates = Object.fromEntries(
          [...document.querySelectorAll('#notebook-toolbar [data-action]')]
            .map(btn => [btn.dataset.action, btn.disabled])
        );
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        const editors = globalThis.monaco?.editor?.getEditors?.() || [];
        const notebookEditors = editors.filter(editor => (
          Boolean(editor.getDomNode?.()?.closest?.('#notebook-cells'))
        ));
        const readOnlyStates = notebookEditors.map(editor => ({
          readOnly: editor.getOption(globalThis.monaco.editor.EditorOption.readOnly),
          text: String(editor.getValue?.() || '').slice(0, 40),
        }));
        return {
          buttonStates,
          kernelText: document.getElementById('notebook-kernel-status')?.textContent?.trim(),
          kernelBusyClass: document.getElementById('notebook-kernel-status')?.classList.contains('is-busy'),
          running: cell?.classList.contains('is-running'),
          runningAriaBusy: cell?.getAttribute('aria-busy'),
          readOnlyStates,
          notebookEditorCount: notebookEditors.length,
          sameEditors: (window.__nbEditorRefs || []).every(ed => editors.includes(ed)),
          sameCells: (window.__nbCellRefs || []).every(
            (el, index) => document.querySelectorAll('#notebook-cells .nb-cell')[index] === el
          ),
        };
      });
      assert.equal(busyState.buttonStates.interrupt, false);
      assert.equal(busyState.buttonStates['run-all'], true);
      assert.equal(busyState.buttonStates['add-code'], true);
      assert.equal(busyState.buttonStates['restart-kernel'], true);
      assert.equal(busyState.buttonStates.reload, true);
      assert.equal(busyState.kernelText, '内核：运行中');
      assert.equal(busyState.kernelBusyClass, true);
      assert.equal(busyState.running, true);
      assert.equal(busyState.runningAriaBusy, 'true');
      assert.equal(busyState.notebookEditorCount, 3);
      assert.equal(busyState.sameEditors, true);
      assert.equal(busyState.sameCells, true);
      assert.ok(
        busyState.readOnlyStates.every(entry => entry.readOnly === true),
        JSON.stringify(busyState)
      );

      await nbPage.click('#notebook-toolbar [data-action="interrupt"]');
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        return [...(cell?.querySelectorAll('.nb-output-error') || [])]
          .some(el => el.textContent.includes('KeyboardInterrupt'));
      }, null, { timeout: 15000 });
      await waitIdleSaved();
      const interruptedDisk = await readSavedNotebook();
      assert.equal(interruptedDisk.cells[3].execution_count, 2);
      assert.ok(interruptedDisk.cells[3].outputs.some(output => (
        output.output_type === 'error' && output.ename === 'KeyboardInterrupt'
      )));

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="2"] [data-action="run-cell"]').click();
      await nbPage.waitForFunction(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="2"]');
        return cell?.querySelector('.nb-cell-status')?.textContent?.trim() === '[3]:'
          && [...(cell?.querySelectorAll('.nb-output-error') || [])]
            .some(el => el.textContent.includes('ValueError: fake failure'));
      }, null, { timeout: 15000 });
      await waitIdleSaved();

      await nbPage.click('#notebook-toolbar [data-action="run-all"]');
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        return state?.notebookBusy === true
          && Boolean(cell?.querySelector('.nb-live-outputs')?.textContent.includes('partial'));
      }, null, { timeout: 15000 });
      const runAllMid = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        const cells = state.currentNotebook.notebook.cells;
        return {
          cell1Outputs: cells[1].outputs,
          cell2Outputs: cells[2].outputs,
          cell3Outputs: cells[3].outputs,
        };
      });
      assert.ok(runAllMid.cell1Outputs.some(output => (
        output.output_type === 'stream' && String(output.text).includes('hello-ui')
      )));
      assert.ok(runAllMid.cell2Outputs.some(output => (
        output.output_type === 'error' && output.ename === 'ValueError'
      )));
      await nbPage.click('#notebook-toolbar [data-action="interrupt"]');
      await waitIdleSaved();
      const runAllDisk = await readSavedNotebook();
      assert.equal(runAllDisk.cells[1].execution_count, 4);
      assert.equal(runAllDisk.cells[2].execution_count, 5);
      assert.equal(runAllDisk.cells[3].execution_count, 6);
      assert.ok(runAllDisk.cells[3].outputs.some(output => (
        output.output_type === 'error' && output.ename === 'KeyboardInterrupt'
      )));

      await nbPage.click('#notebook-toolbar [data-action="restart-kernel"]');
      await nbPage.waitForFunction(() => {
        const statusEl = document.getElementById('notebook-kernel-status');
        const restartBtn = document.querySelector('#notebook-toolbar [data-action="restart-kernel"]');
        const statuses = [...document.querySelectorAll('#notebook-cells .nb-cell[data-cell-type="code"] .nb-cell-status')]
          .map(el => el.textContent.trim());
        return statusEl?.textContent?.trim() === '内核：空闲'
          && restartBtn
          && !restartBtn.disabled
          && statuses.join(',') === '[4]:,[5]:,[6]:';
      }, null, { timeout: 15000 });
      await waitIdleSaved();
      const restartedCountsDisk = await readSavedNotebook();
      assert.equal(restartedCountsDisk.cells[1].execution_count, 4);
      assert.equal(restartedCountsDisk.cells[2].execution_count, 5);
      assert.equal(restartedCountsDisk.cells[3].execution_count, 6);
      const editorFocused = await nbPage.evaluate(() => {
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        const area = cell?.querySelector('textarea.inputarea');
        area?.focus();
        return document.activeElement === area;
      });
      assert.equal(editorFocused, true, 'Monaco inputarea should receive focus');
      await nbPage.keyboard.press('Control+Enter');
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        const streams = [...(cell?.querySelectorAll('.nb-output-stream') || [])]
          .map(el => el.textContent)
          .join('\n');
        return state?.notebookBusy === false
          && state.currentNotebook?.notebook?.cells?.[1]?.execution_count === 1
          && cell?.querySelector('.nb-cell-status')?.textContent?.trim() === '[1]:'
          && streams.includes('hello-ui')
          && streams.includes('42');
      }, null, { timeout: 15000 });
      await waitIdleSaved();
      const restartedDisk = await readSavedNotebook();
      assert.equal(restartedDisk.cells[1].execution_count, 1);
      assert.equal(restartedDisk.cells[2].execution_count, null);
      assert.equal(restartedDisk.cells[3].execution_count, null);
      const restartedStatuses = await nbPage.evaluate(() => (
        [...document.querySelectorAll('#notebook-cells .nb-cell[data-cell-type="code"] .nb-cell-status')]
          .map(el => el.textContent.trim())
      ));
      assert.deepEqual(restartedStatuses, ['[1]:', '[ ]:', '[ ]:']);

      await nbPage.locator('#step-dots .step-dot[data-step-index="1"]').click();
      await nbPage.waitForFunction(() => (
        document.querySelector('#step-now b')?.textContent?.trim() === '2 / 2'
        && document.getElementById('notebook-head-file')?.textContent?.trim() === 'lecture.ipynb'
        && document.querySelectorAll('#notebook-cells .nb-cell').length === 2
      ), null, { timeout: 15000 });
      const lecture = await nbPage.evaluate(() => ({
        kernelHidden: document.getElementById('notebook-kernel-status')?.hidden,
        toolbar: [...document.querySelectorAll('#notebook-toolbar [data-action]')].map(btn => btn.dataset.action),
        runButtons: document.querySelectorAll('#notebook-cells [data-action="run-cell"]').length,
        outputs: [...document.querySelectorAll('.nb-output-stream')].map(el => el.textContent).join('\n'),
        cells: [...document.querySelectorAll('#notebook-cells .nb-cell')].map(el => ({
          role: el.getAttribute('role'),
          label: el.getAttribute('aria-label'),
        })),
      }));
      assert.equal(lecture.kernelHidden, true);
      assert.deepEqual(lecture.toolbar, ['reload']);
      assert.equal(lecture.runButtons, 0);
      assert.ok(lecture.outputs.includes('lecture-output'));
      assert.deepEqual(lecture.cells.map(cell => cell.role), ['listitem', 'listitem']);
      assert.deepEqual(lecture.cells.map(cell => cell.label), ['单元格 1', '单元格 2']);
      await waitForKernelIdle();

      await nbPage.locator('#step-dots .step-dot[data-step-index="0"]').click();
      await nbPage.waitForFunction(() => (
        document.querySelector('#step-now b')?.textContent?.trim() === '1 / 2'
        && document.getElementById('notebook-head-file')?.textContent?.trim() === 'run.ipynb'
        && document.querySelectorAll('#notebook-cells .nb-cell').length === 4
      ), null, { timeout: 15000 });
      await nbPage.waitForFunction(() => {
        const el = document.getElementById('notebook-kernel-status');
        return Boolean(el && !el.hidden && el.textContent.trim() === '内核：空闲');
      }, null, { timeout: 15000 });

      const afterStepReturn = await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        return {
          counts: state.currentNotebook?.notebook?.cells
            .filter(cell => cell.cell_type === 'code')
            .map(cell => cell.execution_count),
          statuses: [...document.querySelectorAll('#notebook-cells .nb-cell[data-cell-type="code"] .nb-cell-status')]
            .map(el => el.textContent.trim()),
          dirty: state.currentNotebook?.dirty,
        };
      });
      assert.deepEqual(afterStepReturn.counts, [1, null, null]);
      assert.deepEqual(afterStepReturn.statuses, ['[1]:', '[ ]:', '[ ]:']);
      assert.equal(afterStepReturn.dirty, false);
      const afterStepReturnDisk = await readSavedNotebook();
      assert.equal(afterStepReturnDisk.cells[1].execution_count, 1);
      assert.equal(afterStepReturnDisk.cells[2].execution_count, null);
      assert.equal(afterStepReturnDisk.cells[3].execution_count, null);

      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="3"] [data-action="run-cell"]').click();
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        const clearedStatus = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"] .nb-cell-status');
        return state?.notebookBusy === true
          && cell?.querySelector('.nb-cell-status')?.textContent?.trim() === '[1]:'
          && clearedStatus?.textContent?.trim() === '[ ]:'
          && Boolean(cell?.querySelector('.nb-live-outputs')?.textContent.includes('partial'));
      }, null, { timeout: 15000 });
      await nbPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        window.__notebookRunState = state;
        state.ws?.close();
      });
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const interrupt = document.querySelector('#notebook-toolbar [data-action="interrupt"]');
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="3"]');
        return Boolean(state)
          && state.notebookBusy === false
          && document.getElementById('notebook-kernel-status')?.textContent?.trim() === '内核：空闲'
          && interrupt?.disabled === true
          && !cell?.classList.contains('is-running')
          && !cell?.querySelector('.nb-live-outputs');
      }, null, { timeout: 10000 });
      await waitForKernelIdle();
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        return Boolean(state && state.ws?.readyState === WebSocket.OPEN && state.reconnectNeeded === false);
      }, null, { timeout: 10000 });
      await nbPage.locator('#notebook-cells .nb-cell[data-cell-index="1"] [data-action="run-cell"]').click();
      await nbPage.waitForFunction(() => {
        const state = window.__notebookRunState;
        const cell = document.querySelector('#notebook-cells .nb-cell[data-cell-index="1"]');
        const streams = [...(cell?.querySelectorAll('.nb-output-stream') || [])]
          .map(el => el.textContent)
          .join('\n');
        return state?.notebookBusy === false
          && state.currentNotebook?.notebook?.cells?.[1]?.execution_count === 1
          && state.currentNotebook?.notebook?.cells?.[3]?.execution_count === null
          && cell?.querySelector('.nb-cell-status')?.textContent?.trim() === '[1]:'
          && streams.includes('hello-ui');
      }, null, { timeout: 15000 });
      await waitIdleSaved();

      assert.deepEqual(nbErrors, []);
      assert.deepEqual(
        nbConsoleErrors.filter(msg => !/status of 409 \(Conflict\)/.test(msg)),
        []
      );
    } finally {
      await isoContext?.close().catch(() => {});
      if (isoWss) {
        for (const client of isoWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => isoWss.close(resolve));
      }
      if (isoServer) {
        await new Promise(resolve => {
          isoServer.close(resolve);
          isoServer.closeAllConnections?.();
        });
      }
      await isoServices?.notebookKernelService.shutdown({ reason: 'test-end' }).catch(() => {});
      await isoServices?.runtimeManager.clearSession().catch(() => {});
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(NOTEBOOK_RUN_UI_DIR, { recursive: true, force: true });
    }
  });

  await test('环境浮层可探测并切换 Python 环境，切换后保存、重连并刷新状态', async () => {
    const id = 'zz-python-env-ui-test';
    const pkg = path.join(TUTORIALS_DIR, id);
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ui-pyenv-'));
    let isoServer = null;
    let isoWss = null;
    let isoContext = null;
    let isoServices = null;
    try {
      await fs.rm(pkg, { recursive: true, force: true });
      await fs.mkdir(path.join(pkg, 'steps', '01-env', 'files'), { recursive: true });
      await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
        schema_version: 1,
        id,
        version: '1.0.0',
        title: 'Python env UI fixture',
        description: 'fixture',
        language: 'python',
        default_panels: ['tutorial', 'terminal'],
        steps: [{
          id: '01-env',
          title: 'Env',
          entry_file: 'main.py',
          needs_edit: true,
          commands: [],
        }],
      }, null, 2) + '\n');
      await fs.writeFile(path.join(pkg, 'steps', '01-env', 'instructions.md'), 'Python env fixture\n');
      await fs.writeFile(path.join(pkg, 'steps', '01-env', 'files', 'main.py'), 'print("fixture")\n');

      const isoConfig = loadConfig({
        RUNTIME_STATE_DIR: path.join(tmp, 'state'),
        TUTORIALS_DIR,
        PORT: '0',
      });
      isoServices = createServices(isoConfig, { localLabSupported: () => true });
      const home = path.join(tmp, 'home');
      const workspaceLink = path.join(home, '.multilab', 'workspace');
      const envDir = path.join(tmp, 'envs', 'ml');
      const condaKey = `conda:${envDir}`;
      const provider = new LocalRuntimeProvider({
        workspaceDir: isoConfig.workspaceDir,
        hostSavesDir: isoConfig.hostSavesDir,
        workspaceLink,
      });
      provider.session.home = home;
      provider.session.rcFile = path.join(home, '.multilab', 'bashrc');
      const scriptsDir = path.join(tmp, 'scripts');
      await fs.mkdir(scriptsDir, { recursive: true });
      provider.session.tempScriptPath = (stepId, commandId) => path.join(scriptsDir, `${stepId}.${commandId}.sh`);
      const originalExec = provider.session.exec.bind(provider.session);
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
            key: condaKey,
            type: 'conda',
            name: 'ml',
            python: path.join(envDir, 'bin', 'python3'),
            binDir: path.join(envDir, 'bin'),
            envDir,
            version: '3.11.15',
            ipykernel: true,
            jupyter_client: true,
          },
        ],
      };
      let probeRuns = 0;
      provider.session.exec = async (cmdArray, opts = {}) => {
        if (
          Array.isArray(cmdArray)
          && cmdArray[0] === 'timeout'
          && String(cmdArray[3] || '').includes('multilab-python-env')
        ) {
          probeRuns += 1;
          if (!opts.skipPythonEnv && provider.session.pythonEnv) {
            // A probe launched through the selected environment would see its
            // python3 as system:python3 and dedup the conda entry away.
            return {
              exitCode: 0,
              stdout: JSON.stringify({ ok: true, environments: [probeOutput.environments[0]] }),
              stderr: '',
            };
          }
          return { exitCode: 0, stdout: JSON.stringify(probeOutput), stderr: '' };
        }
        return originalExec(cmdArray, opts);
      };
      isoServices.runtimeManager.registerProvider(provider);
      await isoServices.environmentStore.write('local');
      const isoRuntime = await startRuntimeServer(isoServices, { startExternalWatch: false });
      isoServer = isoRuntime.server;
      isoWss = isoRuntime.wss;
      const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
      isoContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        locale: 'zh-CN',
      });
      const pyPage = await isoContext.newPage();
      const errors = [];
      const consoleErrors = [];
      pyPage.on('pageerror', err => errors.push(err.message));
      pyPage.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });

      await pyPage.goto(isoBase, { waitUntil: 'domcontentloaded' });
      await pyPage.waitForSelector('#step-now b', { timeout: 15000 });
      await pyPage.click('#tutorial-picker-btn');
      await pyPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      await pyPage.fill('#tutorial-picker-search', id);
      const pickerRow = pyPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${id}"]`);
      await pickerRow.waitFor({ timeout: 5000 });
      await pickerRow.click();
      await pyPage.waitForFunction(
        () => document.querySelector('#step-now b')?.textContent?.trim() === '1 / 1',
        null,
        { timeout: 15000 }
      );

      await pyPage.click('#diag-btn');
      await pyPage.waitForSelector('#env-menu.open');
      await pyPage.waitForSelector('#python-env-select', { timeout: 15000 });
      const initial = await pyPage.evaluate(() => {
        const select = document.getElementById('python-env-select');
        const block = document.getElementById('diag-python-env');
        return {
          options: [...select.options].map(option => ({ value: option.value, label: option.textContent.trim() })),
          value: select.value,
          disabled: select.disabled,
          describedBy: select.getAttribute('aria-describedby'),
          hintId: block?.querySelector('#python-env-hint')?.id || '',
          pathText: document.getElementById('python-env-path')?.textContent?.trim() || '',
          fontFamily: getComputedStyle(select).fontFamily,
          text: block?.textContent || '',
        };
      });
      assert.equal(initial.disabled, false);
      assert.equal(initial.value, '');
      assert.equal(initial.describedBy, 'python-env-hint');
      assert.equal(initial.hintId, 'python-env-hint');
      assert.deepEqual(initial.options.map(option => option.value), ['', 'system:python3', condaKey]);
      assert.equal(initial.options[0].label, '默认（实验机 PATH 中的 python3）');
      assert.equal(initial.options[1].label, '系统 Python · 3.12.3 · 无 ipykernel');
      assert.equal(initial.options[2].label, 'ml (conda) · 3.11.15');
      assert.equal(initial.pathText, '未固定解释器：使用实验机 PATH 中的 python3');
      assert.ok(initial.fontFamily.includes('Segoe UI') || initial.fontFamily.includes('PingFang SC'), initial.fontFamily);
      assert.equal(initial.fontFamily.toLowerCase().includes('mono'), false);
      assert.ok(initial.text.includes('选中后用于命令、终端和笔记本，切换会重启终端与内核。'));
      assert.equal(initial.text.includes('跟随实验机默认 PATH'), false);
      const pathLabelStyle = await pyPage.evaluate(() => {
        const label = document.querySelector('#python-env-path .diag-env-path-label');
        return {
          whiteSpace: label ? getComputedStyle(label).whiteSpace : '',
          height: label ? label.getBoundingClientRect().height : 0,
        };
      });
      assert.equal(pathLabelStyle.whiteSpace, 'nowrap');
      assert.ok(pathLabelStyle.height > 0 && pathLabelStyle.height <= 24);
      assert.ok(probeRuns >= 1);

      await pyPage.evaluate(async () => {
        const { state } = await import('/js/state.js');
        window.__pyEnvState = state;
        window.__pyEnvStatuses = [];
        const bar = document.getElementById('toast');
        if (bar) {
          window.__pyEnvStatusObserver = new MutationObserver(() => {
            const text = bar.textContent?.trim();
            if (text) window.__pyEnvStatuses.push(text);
          });
          window.__pyEnvStatusObserver.observe(bar, {
            childList: true,
            characterData: true,
            subtree: true,
            attributes: true,
          });
        }
      });

      await pyPage.selectOption('#python-env-select', condaKey);
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && provider.session.pythonEnv?.key !== condaKey) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(provider.session.pythonEnv?.key, condaKey);
      await pyPage.waitForFunction(key => {
        const select = document.getElementById('python-env-select');
        return Boolean(select && select.value === key && !select.disabled);
      }, condaKey, { timeout: 15000 });
      await pyPage.waitForFunction(() => {
        const state = window.__pyEnvState;
        return Boolean(state && state.ws?.readyState === WebSocket.OPEN && state.reconnectNeeded === false);
      }, null, { timeout: 10000 });
      await pyPage.waitForFunction(
        () => (window.__pyEnvStatuses || []).includes('已切换 Python 环境'),
        null,
        { timeout: 15000 }
      );
      const selected = await pyPage.evaluate(() => {
        const select = document.getElementById('python-env-select');
        const block = document.getElementById('diag-python-env');
        return {
          value: select.value,
          label: select.options[select.selectedIndex]?.textContent?.trim(),
          hasDefaultSelected: select.options[0]?.selected,
          pathText: document.getElementById('python-env-path')?.textContent?.trim() || '',
          optionValues: [...select.options].map(option => option.value),
          text: block?.textContent || '',
        };
      });
      assert.equal(selected.value, condaKey);
      assert.equal(selected.label, 'ml (conda) · 3.11.15');
      assert.equal(selected.hasDefaultSelected, false);
      assert.equal(selected.pathText, `当前解释器：${path.join(envDir, 'bin', 'python3')}`);
      assert.deepEqual(selected.optionValues, ['', 'system:python3', condaKey]);
      assert.equal(selected.text.includes('未在实验机探测到'), false);
      const stored = JSON.parse(await fs.readFile(path.join(isoConfig.runtimeStateDir, 'python-environments.json'), 'utf8'));
      assert.equal(stored.selections[`local|${id}`].key, condaKey);

      await pyPage.selectOption('#python-env-select', '');
      const clearDeadline = Date.now() + 10000;
      while (Date.now() < clearDeadline && provider.session.pythonEnv !== null) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(provider.session.pythonEnv, null);
      await pyPage.waitForFunction(() => {
        const select = document.getElementById('python-env-select');
        return Boolean(select && select.value === '' && !select.disabled && select.options[0]?.selected);
      }, null, { timeout: 15000 });
      const restored = await pyPage.evaluate(() =>
        document.getElementById('python-env-path')?.textContent?.trim() || '');
      assert.equal(restored, '未固定解释器：使用实验机 PATH 中的 python3');

      assert.deepEqual(errors, []);
      assert.deepEqual(
        consoleErrors.filter(msg => !/status of 409 \(Conflict\)/.test(msg)),
        []
      );
    } finally {
      await isoContext?.close().catch(() => {});
      if (isoWss) {
        for (const client of isoWss.clients) {
          try { client.terminate(); } catch { /* already closed */ }
        }
        await new Promise(resolve => isoWss.close(resolve));
      }
      if (isoServer) {
        await new Promise(resolve => {
          isoServer.close(resolve);
          isoServer.closeAllConnections?.();
        });
      }
      await isoServices?.runtimeManager.clearSession().catch(() => {});
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(pkg, { recursive: true, force: true });
    }
  });

  await test('开发 UI 调试工具在接口关闭时保持隐藏', async () => {
    const noDevPage = await context.newPage();
    try {
      await noDevPage.route('**/api/dev/trace*', route => route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'not_found' }),
      }));
      await noDevPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await noDevPage.waitForSelector('#step-now b', { timeout: 15000 });
      await noDevPage.waitForTimeout(400);
      assert.equal(await noDevPage.locator('#devui-menu').getAttribute('hidden') !== null, true);
      assert.equal(await noDevPage.locator('#devui-gallery').getAttribute('hidden') !== null, true);
      assert.equal(await noDevPage.locator('#devui-btn').isVisible(), false);
      assert.equal(await noDevPage.locator('#devtrace-menu').getAttribute('hidden') !== null, true);
    } finally {
      await noDevPage.close().catch(() => {});
    }
  });

  await test('开发 UI 调试面板展示状态画廊并扫描溢出', async () => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now b', { timeout: 15000 });
    await page.waitForSelector('#devui-menu:not([hidden])', { timeout: 10000 });
    assert.equal(await page.locator('#devui-gallery').getAttribute('hidden') !== null, true);
    await page.click('#devui-btn');
    await page.waitForFunction(() => document.getElementById('devui-menu')?.classList.contains('open'));
    await page.click('#devui-gallery-btn');
    await page.waitForSelector('#devui-gallery:not([hidden])', { timeout: 5000 });
    const gallery = await page.evaluate(() => ({
      sections: document.querySelectorAll('#devui-gallery .devui-gallery-section').length,
      tiles: document.querySelectorAll('#devui-gallery .devui-tile').length,
      stateCards: document.querySelectorAll('#devui-gallery .state-card').length,
      toasts: document.querySelectorAll('#devui-gallery .toast').length,
      dialogs: document.querySelectorAll('#devui-gallery .app-dialog').length,
      tabs: document.querySelectorAll('#devui-gallery [data-fixture="file-tabs"] .tab').length,
      catalog: document.querySelectorAll('#devui-gallery [data-fixture="catalog"] .tutorial-picker-item').length,
      notebookCells: document.querySelectorAll('#devui-gallery .nb-cell').length,
      diagTools: document.querySelectorAll('#devui-gallery .diag-tool').length,
      failBadge: document.querySelector('#devui-gallery .test-result-badge.fail')?.textContent || '',
      passBadge: document.querySelector('#devui-gallery .test-result-badge.pass')?.textContent || '',
    }));
    assert.ok(gallery.sections >= 7);
    assert.ok(gallery.tiles >= 24);
    assert.ok(gallery.stateCards >= 5);
    assert.equal(gallery.toasts, 3);
    assert.equal(gallery.dialogs, 2);
    assert.equal(gallery.tabs, 3);
    assert.equal(gallery.catalog, 3);
    assert.equal(gallery.notebookCells, 3);
    assert.equal(gallery.diagTools, 5);
    assert.equal(gallery.failBadge, 'FAIL');
    assert.equal(gallery.passBadge, 'PASS');
    await page.click('#devui-gallery-close');
    await page.waitForFunction(() => document.getElementById('devui-gallery')?.hidden === true);
    assert.equal(await page.evaluate(() => document.getElementById('devui-gallery-body')?.childElementCount || 0), 0);

    await page.evaluate(() => {
      const el = document.createElement('div');
      el.id = 'devui-overflow-test';
      el.style.cssText = 'position:fixed;left:20px;top:80px;width:80px;height:20px;overflow:hidden;white-space:nowrap;';
      el.textContent = 'this text is definitely wider than eighty pixels';
      document.body.appendChild(el);
    });
    try {
      await page.click('#devui-scan-btn');
      await page.waitForFunction(() => (
        document.getElementById('devui-overflow-test')?.classList.contains('devui-overflow-mark')
        && document.querySelectorAll('#devui-overflow-list .devui-overflow-item').length >= 1
      ), null, { timeout: 5000 });
      assert.match(await page.locator('#devui-overflow-status').innerText(), /处溢出/);
      const resultTexts = await page.locator('#devui-overflow-list .devui-overflow-item')
        .evaluateAll(els => els.map(el => el.textContent || ''));
      assert.ok(resultTexts.some(text => text.includes('#devui-overflow-test')));
      await page.locator('#devui-overflow-list .devui-overflow-item', { hasText: '#devui-overflow-test' }).first().click();
      await page.waitForFunction(
        () => document.getElementById('devui-overflow-test')?.classList.contains('devui-overflow-focus'),
        null,
        { timeout: 1500 }
      );
      await page.click('#devui-clear-marks-btn');
      await page.waitForFunction(() => (
        document.querySelectorAll('.devui-overflow-mark').length === 0
        && document.querySelectorAll('#devui-overflow-list .devui-overflow-item').length === 0
      ), null, { timeout: 5000 });
      assert.equal((await page.locator('#devui-overflow-status').innerText()).trim(), '尚未扫描');
    } finally {
      await page.evaluate(() => document.getElementById('devui-overflow-test')?.remove());
    }
  });

  await test('开发 UI 调试文案压力模式可刷新切换并恢复', async () => {
    const waitDevUiOpen = async () => {
      await page.waitForSelector('#devui-menu:not([hidden])', { timeout: 10000 });
      await page.waitForFunction(
        () => document.getElementById('devui-menu')?.classList.contains('open'),
        null,
        { timeout: 5000 }
      );
    };
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now b', { timeout: 15000 });
    await page.waitForSelector('#devui-menu:not([hidden])', { timeout: 10000 });
    assert.equal((await page.locator('#run-btn .lbl').innerText()).trim(), '运行');
    await page.click('#devui-btn');
    await waitDevUiOpen();

    await page.selectOption('#devui-copy-mode', 'pseudo');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.click('#devui-copy-apply'),
    ]);
    await waitDevUiOpen();
    assert.match((await page.locator('#run-btn .lbl').innerText()).trim(), /^\[!! .* !!\]$/);
    assert.match((await page.locator('#tutorial-picker-btn').getAttribute('title')) || '', /^\[!! .* !!\]$/);

    await page.selectOption('#devui-copy-mode', 'long-180');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.click('#devui-copy-apply'),
    ]);
    await waitDevUiOpen();
    const longLabel = (await page.locator('#run-btn .lbl').innerText()).trim();
    assert.ok(longLabel.startsWith('运行'));
    assert.ok(longLabel.length > '运行'.length);

    await page.selectOption('#devui-copy-mode', 'normal');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.click('#devui-copy-apply'),
    ]);
    await waitDevUiOpen();
    assert.equal((await page.locator('#run-btn .lbl').innerText()).trim(), '运行');
  });

  await test('品牌菜单提供语言设置与关于对话框', async () => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now b', { timeout: 15000 });
    assert.equal(await page.locator('#brand-btn').getAttribute('title'), 'MultiLab 菜单');
    assert.equal(await page.locator('#brand-btn').getAttribute('aria-label'), 'MultiLab 菜单');
    assert.equal(await page.locator('#env-menu #lang-select').count(), 0);
    await page.click('#brand-btn');
    await page.waitForSelector('#brand-menu.open');
    assert.equal(await page.locator('#brand-popover #lang-select').count(), 1);
    assert.equal((await page.locator('#brand-popover .brand-pop-label').innerText()).trim(), '界面语言');
    assert.equal((await page.locator('#about-open-btn').innerText()).trim(), '关于 MultiLab');
    await page.click('#about-open-btn');
    await page.waitForSelector('#about-overlay:not([hidden])');
    const info = await page.evaluate(() => {
      const overlay = document.getElementById('about-overlay');
      const dialog = overlay.querySelector('.about-dialog');
      return {
        role: dialog.getAttribute('role'),
        modal: dialog.getAttribute('aria-modal'),
        menuOpen: document.getElementById('brand-menu')?.classList.contains('open'),
        text: overlay.innerText,
        links: [...overlay.querySelectorAll('a')].map(a => ({ href: a.href, target: a.target, rel: a.rel })),
        activeId: document.activeElement?.id || '',
      };
    });
    assert.equal(info.role, 'dialog');
    assert.equal(info.modal, 'true');
    assert.equal(info.menuOpen, false);
    assert.ok(info.text.includes('MultiLab'));
    assert.ok(info.text.includes('MIT License'));
    assert.ok(info.text.includes('第三方组件许可'));
    assert.ok(info.text.includes('担保'));
    const hrefs = info.links.map(link => link.href);
    assert.ok(hrefs.includes('https://github.com/Wang-Xingyang/multilab'));
    assert.ok(hrefs.includes('https://github.com/Wang-Xingyang/multilab#readme'));
    assert.ok(hrefs.includes('https://github.com/Wang-Xingyang/multilab/blob/main/LICENSE'));
    assert.ok(hrefs.includes('https://github.com/Wang-Xingyang/multilab/blob/main/THIRD_PARTY_NOTICES.md'));
    assert.ok(info.links.every(link => link.target === '_blank' && link.rel.includes('noopener')));
    assert.equal(info.activeId, 'about-close-btn');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('about-overlay')?.hidden === true);
    assert.equal(await page.evaluate(() => document.activeElement?.id || ''), 'brand-btn');
    await page.click('#brand-btn');
    await page.waitForSelector('#brand-menu.open');
    await page.click('#about-open-btn');
    await page.waitForSelector('#about-overlay:not([hidden])');
    await page.click('#about-close-btn');
    await page.waitForFunction(() => document.getElementById('about-overlay')?.hidden === true);
    await page.click('#brand-btn');
    await page.waitForSelector('#brand-menu.open');
    await page.click('#about-open-btn');
    await page.waitForSelector('#about-overlay:not([hidden])');
    await page.locator('#about-overlay').click({ position: { x: 8, y: 8 } });
    await page.waitForFunction(() => document.getElementById('about-overlay')?.hidden === true);
  });

  await test('界面语言默认跟随浏览器并可切换持久化', async () => {
    const enContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'en-US',
    });
    const enPage = await enContext.newPage();
    const enErrors = [];
    const enConsoleErrors = [];
    enPage.on('pageerror', err => enErrors.push(err.message));
    enPage.on('console', (msg) => {
      if (msg.type() === 'error') enConsoleErrors.push(msg.text());
    });
    const openBrandMenu = async () => {
      if (await enPage.locator('#brand-menu').evaluate(el => el.classList.contains('open'))) return;
      await enPage.click('#brand-btn');
      await enPage.waitForSelector('#brand-menu.open');
    };
    try {
      await enPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await enPage.waitForSelector('#step-now b', { timeout: 15000 });
      assert.equal(await enPage.evaluate(() => document.documentElement.lang), 'en');
      assert.equal((await enPage.locator('#run-btn .lbl').innerText()).trim(), 'Run');
      assert.equal((await enPage.locator('#test-btn .lbl').innerText()).trim(), 'Check');
      assert.equal((await enPage.locator('#logs-btn .lbl').innerText()).trim(), 'Logs');
      assert.equal((await enPage.locator('#diag-btn .lbl').innerText()).trim(), 'Environment');
      assert.equal((await enPage.locator('#save-menu-trigger .lbl').innerText()).trim(), 'Progress');
      assert.equal(await enPage.locator('#tutorial-picker-btn').getAttribute('title'), 'Select tutorial');
      assert.equal(await enPage.locator('#prev-step').getAttribute('title'), 'Previous step');
      assert.equal(await enPage.locator('#pane-test-results').getAttribute('aria-label'), 'Check results');
      assert.equal(await enPage.locator('header #lang-menu').count(), 0);
      assert.equal(await enPage.locator('#brand-btn').getAttribute('title'), 'MultiLab menu');
      await enPage.click('#brand-btn');
      await enPage.waitForSelector('#brand-menu.open');
      assert.equal((await enPage.locator('#brand-popover .brand-pop-label').innerText()).trim(), 'Language');
      assert.equal((await enPage.locator('#about-open-btn').innerText()).trim(), 'About MultiLab');
      await enPage.click('#about-open-btn');
      await enPage.waitForSelector('#about-overlay:not([hidden])');
      const aboutText = await enPage.locator('#about-overlay').innerText();
      assert.ok(aboutText.includes('MIT License'));
      assert.ok(aboutText.includes('Third-party notices'));
      assert.ok(aboutText.includes('Documentation'));
      assert.ok(aboutText.includes('without express or implied warranties'));
      await enPage.keyboard.press('Escape');
      await enPage.waitForFunction(() => document.getElementById('about-overlay')?.hidden === true);

      await enPage.waitForSelector('#devui-menu:not([hidden])', { timeout: 10000 });
      await enPage.click('#devui-btn');
      await enPage.waitForFunction(() => document.getElementById('devui-menu')?.classList.contains('open'));
      assert.equal((await enPage.locator('#devui-missing-status').innerText()).trim(), 'No missing keys');
      assert.equal(await enPage.locator('#devui-missing-list .devui-missing-key').count(), 0);
      await enPage.click('#devui-btn');

      await openBrandMenu();
      assert.equal((await enPage.locator('#brand-popover .brand-pop-label').innerText()).trim(), 'Language');
      assert.equal(await enPage.locator('#lang-select').inputValue(), 'en');
      await Promise.all([
        enPage.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        enPage.selectOption('#lang-select', 'zh-Hans'),
      ]);
      await enPage.waitForSelector('#step-now b', { timeout: 15000 });
      assert.equal(await enPage.evaluate(() => document.documentElement.lang), 'zh-Hans');
      assert.equal((await enPage.locator('#run-btn .lbl').innerText()).trim(), '运行');
      assert.equal(await enPage.evaluate(() => localStorage.getItem('multilab-locale')), 'zh-Hans');

      await enPage.reload({ waitUntil: 'domcontentloaded' });
      await enPage.waitForSelector('#step-now b', { timeout: 15000 });
      assert.equal(await enPage.evaluate(() => document.documentElement.lang), 'zh-Hans');
      assert.equal((await enPage.locator('#run-btn .lbl').innerText()).trim(), '运行');

      await openBrandMenu();
      assert.equal((await enPage.locator('#brand-popover .brand-pop-label').innerText()).trim(), '界面语言');
      assert.equal(await enPage.locator('#lang-select').inputValue(), 'zh-Hans');
      await Promise.all([
        enPage.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        enPage.selectOption('#lang-select', 'en'),
      ]);
      await enPage.waitForSelector('#step-now b', { timeout: 15000 });
      assert.equal(await enPage.evaluate(() => document.documentElement.lang), 'en');
      assert.equal((await enPage.locator('#run-btn .lbl').innerText()).trim(), 'Run');
      assert.equal(await enPage.evaluate(() => localStorage.getItem('multilab-locale')), 'en');
      assert.deepEqual(enErrors, []);
      assert.deepEqual(enConsoleErrors, []);
    } finally {
      await enContext.close().catch(() => {});
    }
  });

  await test('其他浏览器语言界面回退到英文', async () => {
    const frContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'fr-FR',
    });
    const frPage = await frContext.newPage();
    const frErrors = [];
    const frConsoleErrors = [];
    frPage.on('pageerror', err => frErrors.push(err.message));
    frPage.on('console', (msg) => {
      if (msg.type() === 'error') frConsoleErrors.push(msg.text());
    });
    try {
      await frPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await frPage.waitForSelector('#step-now b', { timeout: 15000 });
      assert.equal(await frPage.evaluate(() => document.documentElement.lang), 'en');
      assert.equal((await frPage.locator('#run-btn .lbl').innerText()).trim(), 'Run');
      assert.equal((await frPage.locator('#test-btn .lbl').innerText()).trim(), 'Check');
      assert.deepEqual(frErrors, []);
      assert.deepEqual(frConsoleErrors, []);
    } finally {
      await frContext.close().catch(() => {});
    }
  });

  await test('默认教程按界面语言选择且所有教程包始终可见', async () => {
    const zhId = 'zz-locale-zh';
    const enId = 'zz-locale-en';
    const createLocaleFixture = async (id, locale, title) => {
      const dir = path.join(TUTORIALS_DIR, id);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(path.join(dir, 'steps', '01-intro'), { recursive: true });
      await fs.writeFile(path.join(dir, 'multilab.json'), JSON.stringify({
        schema_version: 1,
        id,
        locale,
        version: '1.0.0',
        title,
        description: `${locale} fixture`,
        language: 'plaintext',
        default_panels: ['tutorial'],
        steps: [{
          id: '01-intro',
          title: 'Intro',
          inherit_mode: 'template',
          needs_edit: false,
          commands: [],
        }],
      }, null, 2) + '\n');
      await fs.writeFile(path.join(dir, 'steps', '01-intro', 'instructions.md'), `# ${title}\n`);
    };
    await createLocaleFixture(zhId, 'zh-Hans', 'Locale Chinese Fixture');
    await createLocaleFixture(enId, 'en', 'Locale English Fixture');
    const zhContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
    });
    const enContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'en-US',
    });
    const labelIs = (target, text) => target.waitForFunction(
      expected => document.getElementById('tutorial-picker-label')?.textContent?.trim() === expected,
      text,
      { timeout: 15000 }
    );
    try {
      const zhPage = await zhContext.newPage();
      await zhPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await zhPage.waitForSelector('#step-now b', { timeout: 15000 });
      await labelIs(zhPage, 'Locale Chinese Fixture');
      await zhPage.click('#tutorial-picker-btn');
      await zhPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      const zhListText = await zhPage.locator('#tutorial-picker-list').innerText();
      assert.ok(zhListText.includes('Locale Chinese Fixture'));
      assert.ok(zhListText.includes('Locale English Fixture'));
      await zhPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${enId}"]`).click();
      await labelIs(zhPage, 'Locale English Fixture');

      const enPage = await enContext.newPage();
      await enPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await enPage.waitForSelector('#step-now b', { timeout: 15000 });
      await labelIs(enPage, 'Locale English Fixture');
      await enPage.click('#tutorial-picker-btn');
      await enPage.waitForSelector('#tutorial-picker-pop:not([hidden])');
      const enListText = await enPage.locator('#tutorial-picker-list').innerText();
      assert.ok(enListText.includes('Locale Chinese Fixture'));
      assert.ok(enListText.includes('Locale English Fixture'));
      await enPage.locator(`#tutorial-picker-list .tutorial-picker-item[data-key="${zhId}"]`).click();
      await labelIs(enPage, 'Locale Chinese Fixture');
    } finally {
      await zhContext.close().catch(() => {});
      await enContext.close().catch(() => {});
      await fs.rm(path.join(TUTORIALS_DIR, zhId), { recursive: true, force: true });
      await fs.rm(path.join(TUTORIALS_DIR, enId), { recursive: true, force: true });
    }
  });

  await test('跨步骤或旧 generation 的 tutorial 事件不会驱动当前步骤 UI', async () => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step-now b', { timeout: 15000 });
    const scope = await page.evaluate(async () => {
      const mod = await import('/js/state.js');
      for (let i = 0; i < 300; i += 1) {
        const tutorialId = mod.currentTutorialKey();
        const stepId = mod.currentStepObj()?.id || null;
        const generation = mod.state.currentStepAccess?.generation ?? null;
        if (tutorialId && stepId && generation != null) {
          mod.state.commandBusy = true;
          return { tutorialId, stepId, generation };
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      mod.state.commandBusy = true;
      return {
        tutorialId: mod.currentTutorialKey(),
        stepId: mod.currentStepObj()?.id || null,
        generation: mod.state.currentStepAccess?.generation ?? null,
      };
    });
    assert.ok(scope.tutorialId && scope.stepId && scope.generation != null);
    const eventData = {
      command: 'test',
      commandType: 'test',
      terminal: 'captured',
      startedAt: 1,
      finishedAt: 2,
      exitCode: 0,
      passed: true,
      outcome: 'completed',
    };
    const commandBusy = () => page.evaluate(async () => (await import('/js/state.js')).state.commandBusy);
    services.eventBus.publish({
      type: TUTORIAL_EVENT.COMMAND_FINISHED,
      tutorialId: scope.tutorialId,
      stepId: scope.stepId,
      generation: Number(scope.generation) + 999,
      data: eventData,
    });
    await page.waitForTimeout(150);
    assert.equal(await commandBusy(), true);
    services.eventBus.publish({
      type: TUTORIAL_EVENT.COMMAND_FINISHED,
      tutorialId: scope.tutorialId,
      stepId: scope.stepId,
      generation: scope.generation,
      data: eventData,
    });
    for (let i = 0; i < 100 && await commandBusy(); i += 1) {
      await page.waitForTimeout(20);
    }
    assert.equal(await commandBusy(), false);
  });

  await test('桌面设置入口仅在桌面桥接存在时显示并可保存配置', async () => {
    assert.equal(await page.evaluate(() => document.getElementById('desktop-settings-open-btn')?.hidden), true);
    const desktopContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
    });
    const desktopErrors = [];
    await desktopContext.addInitScript(() => {
      const listeners = [];
      window.__desktopCalls = { saves: [], dirChoices: [], openedConfigFolder: 0 };
      window.multilabDesktop = {
        async getSettings() {
          return {
            settings: { tutorialsDir: null, runtimeDataDir: null, port: 3000 },
            defaults: { tutorialsDir: null, runtimeDataDir: null, port: 3000 },
            paths: {
              configPath: 'C:\\Users\\student\\AppData\\Roaming\\MultiLab\\config.json',
              bundledTutorials: 'C:\\Program Files\\MultiLab\\resources\\app.asar\\builtin-tutorials',
              defaultDataDir: 'C:\\Users\\student\\AppData\\Roaming\\MultiLab\\data',
            },
            appVersion: '0.2.0',
          };
        },
        async saveSettings(patch) {
          window.__desktopCalls.saves.push(patch);
          return { ok: true, settings: { ...patch } };
        },
        async chooseDirectory(options) {
          window.__desktopCalls.dirChoices.push(options);
          return window.__desktopCalls.dirChoices.length === 1 ? 'D:\\tutorials' : 'D:\\multilab-data';
        },
        async openConfigFolder() {
          window.__desktopCalls.openedConfigFolder += 1;
          return { ok: true };
        },
        onOpenSettings(callback) {
          listeners.push(callback);
          return () => {};
        },
        __emitOpenSettings() {
          listeners.forEach(callback => callback());
        },
      };
    });
    const desktopPage = await desktopContext.newPage();
    desktopPage.on('pageerror', err => desktopErrors.push(err.message));
    try {
      await desktopPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await desktopPage.waitForSelector('#step-now b', { timeout: 15000 });
      await desktopPage.click('#brand-btn');
      await desktopPage.waitForSelector('#brand-menu.open');
      assert.equal(await desktopPage.locator('#desktop-settings-open-btn').isVisible(), true);
      assert.equal(await desktopPage.locator('#desktop-settings-overlay').isHidden(), true);

      await desktopPage.click('#desktop-settings-open-btn');
      await desktopPage.waitForFunction(() => !document.getElementById('desktop-settings-overlay').hidden);
      assert.equal(await desktopPage.evaluate(() => document.getElementById('brand-menu').classList.contains('open')), false);
      assert.equal(
        await desktopPage.locator('#desktop-config-path').innerText(),
        'C:\\Users\\student\\AppData\\Roaming\\MultiLab\\config.json'
      );
      assert.equal(await desktopPage.locator('#desktop-app-version').innerText(), '0.2.0');
      assert.equal(await desktopPage.locator('#desktop-port').inputValue(), '3000');
      assert.equal(await desktopPage.locator('#desktop-tutorials-dir').inputValue(), '');
      assert.equal(await desktopPage.locator('#desktop-data-dir').inputValue(), '');
      assert.equal(
        await desktopPage.locator('#desktop-tutorials-default').innerText(),
        '默认目录为 C:\\Program Files\\MultiLab\\resources\\app.asar\\builtin-tutorials'
      );
      assert.equal(
        await desktopPage.locator('#desktop-data-default').innerText(),
        '默认目录为 C:\\Users\\student\\AppData\\Roaming\\MultiLab\\data'
      );

      await desktopPage.click('#desktop-tutorials-dir-browse');
      await desktopPage.waitForFunction(
        () => document.getElementById('desktop-tutorials-dir').value === 'D:\\tutorials'
      );
      await desktopPage.click('#desktop-data-dir-browse');
      await desktopPage.waitForFunction(
        () => document.getElementById('desktop-data-dir').value === 'D:\\multilab-data'
      );
      await desktopPage.fill('#desktop-port', '4123');
      await desktopPage.click('#desktop-settings-save');
      await desktopPage.waitForFunction(() => document.getElementById('desktop-settings-overlay').hidden);
      let calls = await desktopPage.evaluate(() => window.__desktopCalls);
      assert.deepEqual(calls.saves, [{
        tutorialsDir: 'D:\\tutorials',
        runtimeDataDir: 'D:\\multilab-data',
        port: 4123,
      }]);
      assert.deepEqual(calls.dirChoices.map(item => item.title), ['选择教程目录', '选择运行时数据目录']);

      await desktopPage.evaluate(() => window.multilabDesktop.__emitOpenSettings());
      await desktopPage.waitForFunction(() => !document.getElementById('desktop-settings-overlay').hidden);
      await desktopPage.fill('#desktop-port', '80');
      await desktopPage.click('#desktop-settings-save');
      assert.equal(await desktopPage.locator('#desktop-settings-error').isVisible(), true);
      assert.ok((await desktopPage.locator('#desktop-settings-error').innerText()).includes('1024'));
      calls = await desktopPage.evaluate(() => window.__desktopCalls);
      assert.equal(calls.saves.length, 1);
      await desktopPage.keyboard.press('Escape');
      await desktopPage.waitForFunction(() => document.getElementById('desktop-settings-overlay').hidden);

      await desktopPage.click('#brand-btn');
      await desktopPage.waitForSelector('#brand-menu.open');
      await desktopPage.click('#desktop-settings-open-btn');
      await desktopPage.waitForFunction(() => !document.getElementById('desktop-settings-overlay').hidden);
      await desktopPage.click('#desktop-tutorials-dir-reset');
      await desktopPage.click('#desktop-data-dir-reset');
      await desktopPage.fill('#desktop-port', '3000');
      await desktopPage.click('#desktop-settings-save');
      await desktopPage.waitForFunction(() => document.getElementById('desktop-settings-overlay').hidden);
      calls = await desktopPage.evaluate(() => window.__desktopCalls);
      assert.deepEqual(calls.saves.at(-1), { tutorialsDir: null, runtimeDataDir: null, port: 3000 });
    } finally {
      await desktopContext.close().catch(() => {});
    }
    assert.deepEqual(desktopErrors, []);
  });

  await test('页面没有未捕获异常或 console error', async () => {
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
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
  await fs.rm(STATIC_PREVIEW_DIR, { recursive: true, force: true });
}

console.log(`\nScreenshots: ${SCREENSHOT_DIR}`);
console.log(`UI tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
