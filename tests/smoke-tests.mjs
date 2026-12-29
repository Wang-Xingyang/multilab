#!/usr/bin/env node
/**
 * Lightweight MultiLab service smoke tests.
 *
 * Usage:
 *   node tests/smoke-tests.mjs
 *   npm run test:smoke   # from multilab/server
 */

import assert from 'assert/strict';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import http from 'http';
import net from 'net';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import { fileURLToPath } from 'url';

import { normalizePanels, resolveStepPanels, FALLBACK_PANELS, MAX_STEP_PANELS } from '../server/services/PanelModel.js';
import { localLabSupported } from '../server/platform.js';
import { loadConfig, isLoopbackHost } from '../server/config.js';
import { createServices } from '../server/composition.js';
import {
  PackageService,
  computePackageDigest,
  validateWorkspaceRelPath,
  contentAssetResponseHeaders,
  previewAssetResponseHeaders,
  MAX_PREVIEW_ASSET_BYTES,
  stepAllowsReadOnlyCommand,
} from '../server/services/PackageService.js';
import { SaveService } from '../server/services/SaveService.js';
import { ExclusiveRunner } from '../server/services/ExclusiveRunner.js';
import { ExecutionGate } from '../server/services/ExecutionGate.js';
import { WorkspaceService } from '../server/services/WorkspaceService.js';
import { parseFindTreeOutput, sortWorkspaceTreeEntries } from '../server/workspace/WorkspaceTree.js';
import { TutorialEventBus } from '../server/services/TutorialEventBus.js';
import {
  TUTORIAL_EVENT,
  PREVIEW_BRIDGE_CHANNEL,
  PREVIEW_BRIDGE_MESSAGE,
  PREVIEW_BRIDGE_ALLOWED_REQUESTS,
  isPreviewBridgeRequestAllowed,
  tutorialEventMatchesScope,
} from '../shared/event-contract.js';
import {
  createFindPollingWatcher,
  DEFAULT_FIND_POLL_INTERVAL_MS,
} from '../server/workspace/FindPollingWatcher.js';
import { diffWorkspaceSignatures, workspaceSignatureFromFiles, workspaceFileHash } from '../server/workspace/WorkspaceTree.js';
import {
  WORKSPACE_STRATEGY_KINDS,
  describeCopyStrategy,
  describeHostLocalStrategy,
} from '../server/workspace/WorkspaceStrategy.js';
import { createHostFsWatcher } from '../server/workspace/HostFsWatcher.js';
import {
  readHostWorkspaceFiles,
  writeHostWorkspaceFiles,
  clearHostDirContents,
} from '../server/workspace/HostWorkspace.js';
import { RuntimeProvider, RuntimeSession } from '../server/runtime/RuntimeProvider.js';
import { LocalRuntimeProvider, LocalRuntimeSession } from '../server/runtime/LocalRuntimeProvider.js';
import {
  SshRuntimeProvider,
  SshRuntimeSession,
  shellSidebandReaderCommand,
} from '../server/runtime/SshRuntimeProvider.js';
import {
  buildShellToolProbeScript,
  extractToolVersion,
  probeToolVersion,
  resolveToolProbe,
  toolVersionFromResult,
} from '../server/runtime/ToolProbe.js';
import ssh2 from 'ssh2';
import { buildAuth, explainSshError, sftpWalk, sshConnect, sshExecStream } from '../server/runtime/SshTransport.js';
import { readSshWorkspaceTar, tarWorkspaceWriteCommand } from '../server/runtime/SshWorkspaceArchive.js';
import { EnvironmentPreferenceStore } from '../server/services/EnvironmentPreferenceStore.js';
import { RuntimeManager } from '../server/runtime/RuntimeManager.js';
import { bootRuntime, logBootBanner } from '../server/boot.js';
import { RuntimeCoordinator } from '../server/services/RuntimeCoordinator.js';
import {
  evaluateCommandChecks,
  evaluatePackageChecks,
  isValidPackageName,
  normalizePackageRequirements,
  satisfiesCommandRequirement,
} from '../server/runtime/RuntimeRequirements.js';
import { evaluateRuntimeCompatibility } from '../server/runtime/RuntimeCompatibility.js';
import {
  buildShellPackageProbeScript,
  packageVersionFromResult,
} from '../server/runtime/PackageProbe.js';
import { LANG_BY_EXT, languageForFileName } from '../shared/language.js';
import { renderDiagnosticsView, renderSshFormView } from '../client/js/views/diagnosticsView.js';
import {
  capturedTimeoutMs,
  describeProbe,
} from '../server/runtime/RuntimeContract.js';
import { CommandService } from '../server/services/CommandService.js';
import { LiveStateService } from '../server/services/LiveStateService.js';
import { RuntimeAccess } from '../server/services/RuntimeAccess.js';
import { GeneratedPreviewService } from '../server/services/GeneratedPreviewService.js';
import { LivePreviewService } from '../server/services/LivePreviewService.js';
import {
  createPreviewUrlParser,
  parsePreviewUrl,
  previewForwardError,
  rewritePreviewUrlForTunnel,
  createLocalTcpForward,
  createSshTcpForward,
} from '../server/runtime/PreviewTunnel.js';
import {
  localRcFileContents,
  CANONICAL_WORKSPACE,
  SHELL_EVENT_FILE_ENV,
  TUTORIAL_DATA_ENV,
} from '../server/runtime/localShellEnv.js';
import {
  SHELL_EVENT_PROMPT,
  SHELL_EVENT_PROMPT_TEXT,
  SHELL_EVENT_START,
  createShellEventParser,
} from '../server/runtime/ShellEvents.js';
import { RuntimeTrace, withRuntimeTraceReason } from '../server/runtime/RuntimeTrace.js';
import {
  instrumentRuntimeSession,
  runtimeProviderForSession,
} from '../server/runtime/RuntimeInstrumentation.js';
import {
  SimulatedSshRuntimeProvider,
  SimulatedSshRuntimeSession,
} from '../server/runtime/SimulatedSshRuntimeProvider.js';
import {
  CommandScriptDeployment,
  SCRIPT_DEPLOY_MODES,
} from '../server/services/CommandScriptDeployment.js';
import { MlabSaveArchiveService } from '../server/services/MlabSaveArchiveService.js';
import {
  writeHostFiles,
  hashWorkspaceFiles,
  fileContentVersion,
  normalizeWorkspaceEntry,
} from '../server/services/HostSaveFiles.js';
import { toFileBytes, isBinaryBuffer, presentFileForClient } from '../server/util/fileContent.js';
import { parseNotebook, canonicalNotebookForHash } from '../shared/notebook.js';
import {
  NotebookKernelService,
} from '../server/services/NotebookKernelService.js';
import {
  sanitizeNotebookOutputs,
  NOTEBOOK_OUTPUT_LIMITS,
} from '../server/services/NotebookOutput.js';
import { buildOrphanKernelCleanupScript, NotebookBridge } from '../server/services/NotebookBridge.js';
import {
  DiagnosticsService,
  evaluateRuntimeReadiness,
  tutorialUsesPython,
} from '../server/services/DiagnosticsService.js';
import {
  PythonEnvironmentService,
  parseEnvironmentProbeOutput,
  ENVIRONMENT_PROBE_PATH,
} from '../server/services/PythonEnvironmentService.js';
import {
  normalizePythonEnvironment,
  samePythonEnvironment,
  pythonEnvProcessEnv,
  pythonEnvShellPrefix,
  pythonEnvRcLines,
} from '../server/runtime/PythonEnvironment.js';
import { MlabArchiveService } from '../server/services/MlabArchiveService.js';
import { PackageLibrary } from '../server/services/PackageLibrary.js';
import { writeZipArchive, readArchiveFiles } from '../server/services/ZipArchiveIO.js';
import { SshConnectionStore } from '../server/services/SshConnectionStore.js';
import { sanitizeUploadFilename } from '../server/services/TempArchiveUpload.js';
import { SecurityPolicyService } from '../server/services/SecurityPolicyService.js';
import {
  t,
  getCatalog,
  getCatalogs,
  getLocale,
  setLocale,
  normalizeLocale,
  localeDocumentLang,
  decorateDevCopy,
  getDevCopyMode,
  getMissingCopyKeys,
} from '../client/js/messages.js';
import { computeStepStatuses, normalizeProgress, stepIndexFromId, visibleStepWindow, stepDotSlots } from '../client/js/progress.js';
import { renderProgressSummary } from '../client/js/views/progressView.js';
import {
  STEP_EVENT,
  applyStepEvent,
  deriveStepEditable,
  deriveStepAccessState,
  canRunStepCommands,
  commandButtonEnabled,
  shellInputAllowed,
  isNewerProgress,
  normalizeStepAccess,
  stepCompleteFromState,
  stepHasTest,
  stepNeedsEdit,
  PANEL_ACCESS_REASON,
} from '../shared/step-state-machine.js';
import {
  rewriteAssetHref,
  rewriteLinkHref,
  isCommandLang,
} from '../client/js/content-renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TUTORIALS_DIR = path.resolve(ROOT, 'tests', 'fixtures', 'tutorials');

let passed = 0;
let failed = 0;

function createMemoryWorkspaceSession(initialFiles = []) {
  const DIR = { type: 'dir' };
  const files = new Map();
  const rememberParents = (name) => {
    const parts = String(name).split('/');
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      if (!files.has(acc)) files.set(acc, DIR);
    }
  };
  for (const file of initialFiles) {
    if (file.type === 'dir') files.set(file.name, DIR);
    else {
      rememberParents(file.name);
      files.set(file.name, toFileBytes(file.content, file.encoding));
    }
  }
  const stats = { writeFiles: 0, readFiles: 0, uploadScript: 0, exec: 0 };
  const session = {
    workspaceDir: '/home/student/workspace',
    stats,
    async prepareSession() {},
    async prepareWorkspaceDir() {},
    async writeFiles(next, opts = {}) {
      stats.writeFiles += 1;
      if (opts.clear !== false) files.clear();
      for (const file of next || []) {
        if (file.type === 'dir') files.set(file.name, DIR);
        else {
          rememberParents(file.name);
          files.set(file.name, toFileBytes(file.content, file.encoding));
        }
      }
    },
    async readFiles() {
      stats.readFiles += 1;
      return [...files.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, content]) => (
          content && typeof content === 'object' && content.type === 'dir'
            ? { name, type: 'dir' }
            : { name, type: 'file', content: toFileBytes(content) }
        ));
    },
    async uploadScript(content, filePath) {
      stats.uploadScript += 1;
      const name = String(filePath || '').split('/').pop();
      files.set(name, content ?? '');
    },
    async exec(cmd) {
      stats.exec += 1;
      const [bin, ...args] = cmd;
      if (bin === 'bash' && args[0] === '-lc' && String(args[1] || '').includes('sha256sum')) {
        const entries = [...files.entries()].map(([name, content]) => (
          content && typeof content === 'object' && content.type === 'dir'
            ? { name, type: 'dir' }
            : { name, type: 'file', content }
        ));
        return {
          stdout: `${workspaceSignatureFromFiles(entries)}\n`,
          stderr: '',
          exitCode: 0,
        };
      }
      if (bin === 'find') {
        const printfIdx = args.indexOf('-printf');
        const format = printfIdx >= 0 ? args[printfIdx + 1] : '%f\n';
        const names = [...files.keys()].sort();
        if (String(format).includes('%y')) {
          return {
            stdout: names.map(name => {
              const val = files.get(name);
              const kind = val && typeof val === 'object' && val.type === 'dir' ? 'd' : 'f';
              return `${kind}\t${name}\n`;
            }).join(''),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: names.map(name => `${name}\n`).join(''), stderr: '', exitCode: 0 };
      }
      if (bin === 'cat') {
        const name = String(args[0] || '').split('/').pop();
        if (!files.has(name)) return { stdout: '', stderr: 'not found', exitCode: 1 };
        return { stdout: files.get(name), stderr: '', exitCode: 0 };
      }
      return { stdout: '', stderr: 'unsupported', exitCode: 1 };
    },
  };
  return { session, files, stats };
}

const HELLO_C = {
  lecture: '01-pipeline',
  first: '02-first-program',
  keep: '03-refactor',
  overlay: '04-multi-file',
  debug: '05-debug',
  check: '06-test-only',
};

function createWorkspaceRuntimeAccess(workspaceService) {
  return {
    isAvailable: () => Boolean(workspaceService.runtimeSession),
  };
}

function makeNotebookDoc({
  markdown = '# Notebook fixture\n',
  source = 'print("hello notebook")\n',
  outputs = [{ output_type: 'stream', name: 'stdout', text: 'hello notebook\n' }],
  executionCount = 2,
} = {}) {
  return {
    nbformat: 4,
    nbformat_minor: 4,
    metadata: {
      kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
      language_info: { name: 'python' },
    },
    cells: [
      { cell_type: 'markdown', metadata: {}, source: markdown },
      {
        cell_type: 'code',
        metadata: {},
        execution_count: executionCount,
        outputs,
        source,
      },
    ],
  };
}

function makeNotebookText(opts = {}) {
  return `${JSON.stringify(makeNotebookDoc(opts), null, 1)}\n`;
}

async function writeNotebookTutorial(tutorialDir, {
  id = 'nb-lab',
  notebookFile = 'analysis.ipynb',
  notebookText = makeNotebookText(),
  solutionText = null,
  panels = ['tutorial', 'notebook'],
  stepExtra = {},
} = {}) {
  await fs.mkdir(path.join(tutorialDir, 'steps', '01-notebook', 'files'), { recursive: true });
  const manifest = {
    schema_version: 1,
    id,
    version: '1.0.0',
    title: 'Notebook fixture',
    description: 'fixture',
    language: 'python',
    default_panels: panels,
    steps: [{
      id: '01-notebook',
      title: 'Notebook step',
      inherit_mode: 'template',
      notebook_file: notebookFile,
      commands: [],
      ...stepExtra,
    }],
  };
  await fs.writeFile(path.join(tutorialDir, 'multilab.json'), JSON.stringify(manifest, null, 2) + '\n');
  await fs.writeFile(
    path.join(tutorialDir, 'steps', '01-notebook', 'instructions.md'),
    'Notebook fixture step\n'
  );
  if (notebookText != null && notebookFile) {
    const target = path.join(tutorialDir, 'steps', '01-notebook', 'files', ...notebookFile.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, notebookText);
  }
  if (solutionText != null) {
    await fs.mkdir(path.join(tutorialDir, 'steps', '01-notebook', 'solution'), { recursive: true });
    await fs.writeFile(
      path.join(tutorialDir, 'steps', '01-notebook', 'solution', ...notebookFile.split('/')),
      solutionText
    );
  }
}

function createNoopSaveService(overrides = {}) {
  return {
    activeStep: null,
    isBusy: () => false,
    runExclusive: fn => fn(),
    assertActiveStep() {},
    assertStepCommand: async () => {},
    assertShellInput() {},
    beginCommand() {},
    finishCommand() {},
    beginShellCommand() {},
    finishShellCommand() {},
    beginNotebook() {},
    finishNotebook() {},
    activateActiveStepWorkspace: async () => {},
    needsWorkspaceActivation: () => false,
    markLabDirty() {},
    notifyWorkspaceChanged() {},
    syncActiveProgress: async () => {},
    async completeCommand({
      commandToken = null,
      shellToken = null,
      work = null,
    } = {}) {
      let value;
      try {
        value = typeof work === 'function' ? await work() : undefined;
      } finally {
        if (commandToken) this.finishCommand(commandToken);
        if (shellToken) this.finishShellCommand(shellToken);
      }
      return { ok: true, error: null, value };
    },
    recordTestResult: async () => null,
    getProgress: async () => null,
    loadStepState: async () => null,
    ...overrides,
  };
}

function createSaveService(
  tmp,
  extraFiles = [],
  tutorialsDir = TUTORIALS_DIR,
  eventBus = null,
  options = {}
) {
  const packageService = new PackageService({ tutorialsDir });
  const { session, files } = createMemoryWorkspaceSession(extraFiles);
  const exclusiveRunner = new ExclusiveRunner();
  const workspaceService = new WorkspaceService({
    runtimeSession: session,
    eventBus,
    runExclusive: fn => exclusiveRunner.run(fn),
  });
  const saveService = new SaveService({
    runtimeStateDir: path.join(tmp, 'state'),
    workspaceService,
    packageService,
    runtimeAccess: createWorkspaceRuntimeAccess(workspaceService),
    eventBus,
    exclusiveRunner,
    ...options,
  });
  return { packageService, saveService, workspaceService, session, files };
}

async function openHelloCFirst(saveService) {
  await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
  return saveService.loadStepState('c-debug-lab', HELLO_C.first);
}

async function completeHelloCThrough(saveService, lastId) {
  const order = [
    HELLO_C.lecture,
    HELLO_C.first,
    HELLO_C.keep,
    HELLO_C.overlay,
    HELLO_C.debug,
    HELLO_C.check,
  ];
  let loaded = null;
  for (const id of order) {
    loaded = await saveService.loadStepState('c-debug-lab', id);
    if (id === lastId) return loaded;
    if (loaded.needs_edit && loaded.progress.test_passed?.[id] !== true) {
      await saveService.recordTestResult('c-debug-lab', id, true);
    }
  }
  return loaded;
}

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

await test('PanelModel falls back when panels missing', () => {
  const result = normalizePanels(null);
  assert.equal(result.panels.length, FALLBACK_PANELS.length);
  assert.equal(result.has.tutorial, true);
  assert.equal(result.has.editor, true);
  assert.equal(result.has.terminal, true);
});

await test('PanelModel keeps c-debug-lab hidden preview panels and drops implicit accessories', async () => {
  const manifest = JSON.parse(
    await fs.readFile(path.join(TUTORIALS_DIR, 'c-debug-lab', 'multilab.json'), 'utf8')
  );
  const result = normalizePanels(manifest.default_panels);
  assert.equal(result.has['test-results'], undefined);
  assert.equal(result.has['file-tree'], undefined);
  assert.equal(result.panels.some(p => p.type === 'test-results'), false);
  assert.equal(result.has['web-preview'], true);
  const preview = result.panels.find(p => p.type === 'web-preview');
  assert.ok(preview);
  assert.equal(preview.hidden, true);
});

await test('PanelModel drops file-tree and test-results declarations (implicit editor accessories)', () => {
  const result = normalizePanels(['tutorial', 'editor', 'file-tree', 'test-results']);
  assert.deepEqual(result.panels.map(panel => panel.type), ['tutorial', 'editor']);
  assert.equal(result.has['file-tree'], undefined);
  assert.equal(result.has['test-results'], undefined);
  const overlay = resolveStepPanels(result, ['tutorial', 'file-tree', 'test-results']);
  assert.deepEqual(overlay.panels.map(panel => panel.type), ['tutorial']);
});

await test('PanelModel ignores unknown panel types', () => {
  const result = normalizePanels([
    { id: 'tutorial', type: 'tutorial', area: 'left' },
    { id: 'evil', type: 'arbitrary-ui', area: 'right' },
  ]);
  assert.equal(result.panels.length, 1);
  assert.equal(result.panels[0].type, 'tutorial');
});

await test('PanelModel accepts string panel names', () => {
  const result = normalizePanels(['tutorial', 'web-preview']);
  assert.equal(result.has.tutorial, true);
  assert.equal(result.has['web-preview'], true);
  assert.equal(result.has.editor, false);
});

await test('PanelModel accepts notebook panel declarations', () => {
  const result = normalizePanels(['tutorial', 'notebook']);
  assert.equal(result.has.tutorial, true);
  assert.equal(result.has.notebook, true);
  assert.equal(result.has.editor, false);
  const notebook = result.panels.find(panel => panel.type === 'notebook');
  assert.ok(notebook);
  assert.equal(notebook.area, 'right');
  const step = resolveStepPanels(normalizePanels(['tutorial', 'editor']), ['tutorial', 'notebook']);
  assert.equal(step.has.notebook, true);
  assert.equal(step.has.editor, false);
});

await test('resolveStepPanels inherits package when overlay missing', () => {
  const pkg = normalizePanels(['tutorial', 'editor', 'terminal']);
  const inherited = resolveStepPanels(pkg, undefined);
  assert.equal(inherited.has.editor, true);
  assert.equal(inherited.has.terminal, true);
  const empty = resolveStepPanels(pkg, []);
  assert.equal(empty.has.editor, true);
});

await test('resolveStepPanels replaces package windows for that step', () => {
  const pkg = normalizePanels(['tutorial', 'editor', 'terminal', 'web-preview']);
  const step = resolveStepPanels(pkg, ['tutorial', 'web-preview']);
  assert.equal(step.has.tutorial, true);
  assert.equal(step.has['web-preview'], true);
  assert.equal(step.has.editor, false);
  assert.equal(step.has.terminal, false);
});

await test('resolveStepPanels drops host chrome and unknown types', () => {
  const pkg = normalizePanels(['tutorial', 'editor']);
  const step = resolveStepPanels(pkg, ['logs', 'diagnostics', 'arbitrary-ui']);
  assert.equal(step.has.editor, true);
  assert.equal(step.has.tutorial, true);
  assert.equal(step.panels.some(p => p.type === 'logs'), false);
});

await test('PanelModel caps panel lists at 8 panels in declaration order', () => {
  assert.equal(MAX_STEP_PANELS, 8);
  const nine = [
    'tutorial', 'editor', 'terminal', 'web-preview',
    'notebook', 'tutorial', 'editor', 'terminal', 'notebook',
  ];
  const result = normalizePanels(nine);
  assert.equal(result.panels.length, MAX_STEP_PANELS);
  assert.deepEqual(result.panels.map(panel => panel.type), nine.slice(0, MAX_STEP_PANELS));
  assert.equal(result.has.notebook, true);
  const inherited = resolveStepPanels(result, undefined);
  assert.equal(inherited.panels.length, MAX_STEP_PANELS);
  const overlay = resolveStepPanels(normalizePanels(['tutorial']), [
    'tutorial', 'editor', 'terminal', 'web-preview',
    'notebook', 'tutorial', 'editor', 'terminal', 'web-preview',
  ]);
  assert.equal(overlay.panels.length, MAX_STEP_PANELS);
  assert.equal(overlay.panels[7].type, 'terminal');
  assert.equal(overlay.has.notebook, true);
});

await test('tutorial validator rejects panel lists over 8 entries', async () => {
  const script = [
    'import sys',
    'sys.path.insert(0, "docs/multilab-tutorial-skill/scripts")',
    'import validate_tutorial as v',
    'errors, warnings = [], []',
    'v.check_panel_list(["tutorial"] * 9, "step demo panels", errors, warnings)',
    'assert errors and "at most 8" in errors[0], errors',
    'errors, warnings = [], []',
    'v.check_panel_list(["tutorial", "editor", "terminal", "web-preview", "notebook", "tutorial", "editor", "terminal"], "step demo panels", errors, warnings)',
    'assert not errors, errors',
    'errors, warnings = [], []',
    'v.check_panel_list(["tutorial", "file-tree"], "step demo panels", errors, warnings)',
    'assert not errors and any("file-tree" in w for w in warnings), (errors, warnings)',
    'errors, warnings = [], []',
    'v.check_panel_list(["tutorial", "test-results"], "step demo panels", errors, warnings)',
    'assert not errors and any("test-results" in w for w in warnings), (errors, warnings)',
    'errors, warnings = [], []',
    'v.check_panel_list(["tutorial", "editor", "logs"] + ["web-preview"] * 5, "step demo panels", errors, warnings)',
    'assert not errors, errors',
  ].join('\n');
  const result = await new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', script], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr || result.stdout);
});

await test('tutorial validator checks live_state declarations', async () => {
  const script = String.raw`
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, "docs/multilab-tutorial-skill/scripts")
import validate_tutorial as v

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / "toy"
    step = root / "steps" / "01-state"
    (step / "files").mkdir(parents=True)
    (step / "state").mkdir()
    (step / "instructions.md").write_text("state\n", encoding="utf-8")
    (step / "files" / "note.txt").write_text("one\n", encoding="utf-8")
    (step / "state" / "probe.sh").write_text("#!/bin/bash\necho {}\n", encoding="utf-8")
    base = {
        "schema_version": 1,
        "id": "toy",
        "version": "1.0.0",
        "title": "Toy",
        "description": "toy",
        "language": "shell",
        "runtime_requirements": {"commands": {"bash": ""}},
        "default_panels": ["tutorial", "web-preview"],
    }
    def run(live_state, panels=None):
        step_cfg = {
            "id": "01-state",
            "title": "State",
            "inherit_mode": "template",
            "entry_file": "note.txt",
            "live_state": live_state,
            "commands": [],
        }
        if panels is not None:
            step_cfg["panels"] = panels
        (root / "multilab.json").write_text(
            json.dumps({**base, "steps": [step_cfg]}),
            encoding="utf-8",
        )
        return v.validate(root)

    for live_state in (
        {"script": "steps/01-state/state/probe.sh"},
        {"script": "steps/01-state/state/probe.sh", "format": "text"},
        {"source": "workspace"},
        {"source": "environment"},
    ):
        errors, warnings = run(live_state)
        assert not errors, (live_state, errors)

    invalid = [
        ({"source": "git"}, "source must be one of"),
        (
            {"source": "workspace", "script": "steps/01-state/state/probe.sh"},
            "only allowed when source is script",
        ),
        (
            {"source": "environment", "format": "text"},
            "only allowed when source is script",
        ),
        ({"script": "steps/01-state/state/missing.sh"}, "script not found"),
        ({"script": "../outside.sh"}, "invalid script path"),
        (
            {"script": "steps/01-state/state/probe.sh", "format": "yaml"},
            "format must be one of",
        ),
        (
            {"script": "steps/01-state/state/probe.sh", "timeout_sec": 5},
            "unknown field",
        ),
    ]
    for live_state, message in invalid:
        errors, _warnings = run(live_state)
        assert any(message in error for error in errors), (live_state, errors)

    errors, warnings = run({"source": "workspace"}, ["tutorial", "editor"])
    assert not errors, errors
    assert any("web-preview" in warning for warning in warnings), warnings
    print("OK")
`;
  const result = await new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', script], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr || result.stdout);
});

await test('player platform helpers detect local lab support', () => {
  assert.equal(localLabSupported('linux'), true);
  assert.equal(localLabSupported('win32'), false);
});

await test('capturedTimeoutMs reads timeout_sec', () => {
  assert.equal(capturedTimeoutMs({ timeout_sec: 10 }), 10_000);
  assert.equal(capturedTimeoutMs({}), 30_000);
  assert.equal(capturedTimeoutMs({ timeout_sec: 0 }), 30_000);
});

await test('RuntimeManager incomplete provider fails at probe/plan', async () => {
  const manager = new RuntimeManager({
    providers: { local: new RuntimeProvider({ id: 'x', kind: 'local' }) },
  });
  await assert.rejects(
    () => manager.probe('local'),
    /probe/
  );
  await assert.rejects(
    () => manager.ensureForProvider('local'),
    /planSession/
  );
});

await test('RuntimeManager ensureForProvider uses the provider contract', async () => {
  const session = Object.assign(new RuntimeSession(), {
    workspaceStrategy: null,
    async prepareSession() {},
    async dispose() { this.disposed = true; },
  });
  const provider = {
    id: 'fake',
    kind: 'fake',
    capabilities() { return { implemented: true }; },
    async probe() { return describeProbe({ ok: true, ready: true, reason: 'fake' }); },
    workspaceStrategy() { return describeCopyStrategy({ location: '/ws' }); },
    planSession() {
      return { fingerprint: 'fake:ws', workspaceStrategy: this.workspaceStrategy() };
    },
    async applySession() { this.applied = true; },
    async startSession() { return session; },
  };
  const manager = new RuntimeManager({
    providers: { fake: provider },
  });
  const first = await manager.ensureForProvider('fake');
  assert.equal(first.replaced, false);
  assert.equal(provider.applied, true);
  assert.equal(manager.describeSession().provider, 'fake');
  const probe = await manager.probe('fake');
  assert.equal(probe.ok, true);
  const again = await manager.ensureForProvider('fake');
  assert.equal(again.replaced, false);
  assert.equal(again.session, session);
});

await test('RuntimeCoordinator returns the reloaded step state when switching environments', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService, workspaceService, session } = createSaveService(tmp);
    await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    const before = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const runtimeManager = {
      activeProviderKind: 'local',
      getActiveProviderKind() {
        return this.activeProviderKind;
      },
      async ensureForProvider(providerKind) {
        this.activeProviderKind = providerKind;
        return { session, replaced: true };
      },
    };
    const previousSession = { async dispose() {} };
    const candidateSession = { async prepareSession() {}, async dispose() {} };
    let applied = null;
    const sshRuntimeProvider = {
      session: previousSession,
      async prepareConnection(input) {
        applied = input;
        return {
          candidate: candidateSession,
          connection: { host: input.host, port: input.port, username: input.username },
          async commit() {
            return { previousSession };
          },
          async rollback() {},
          async discard() {},
        };
      },
      async recordConnectionFailure() {},
      describeConnection() {
        return { connected: true, host: '127.0.0.1', port: 22, username: 'lab' };
      },
      async disconnect() {
        return { connected: false };
      },
    };
    const coordinator = new RuntimeCoordinator({
      packageService,
      saveService,
      workspaceService,
      runtimeManager,
      sshRuntimeProvider,
    });
    const connected = await coordinator.connectSsh({
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'secret',
    }, 'c-debug-lab');
    assert.equal(connected.selected.replaced, true);
    assert.equal(connected.step?.step, HELLO_C.first);
    assert.equal(connected.step?.progress.current_step, HELLO_C.first);
    assert.ok(connected.step.generation > before.generation);
    const disconnected = await coordinator.disconnectSsh('c-debug-lab');
    assert.equal(disconnected.connection.connected, false);
    assert.equal(disconnected.step?.step, HELLO_C.first);
    assert.ok(disconnected.step.generation > connected.step.generation);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SSH password is kept only in memory for the current connection', async () => {
  const provider = new SshRuntimeProvider();
  await provider.applyConnection({ host: '127.0.0.1', port: 22, username: 'lab', password: 'secret' });
  assert.equal(provider.describeConnection().has_password, true);
  await provider.applyConnection({ host: '127.0.0.1', port: 22, username: 'lab' });
  assert.equal(provider.describeConnection().has_password, true);
  await provider.applyConnection({ host: '127.0.0.2', port: 22, username: 'lab' });
  assert.equal(provider.describeConnection().has_password, false);
  assert.equal(provider.session.password, null);
  await provider.applyConnection({ host: '127.0.0.2', port: 22, username: 'lab', password: 'other' });
  provider.clearPassword();
  assert.equal(provider.describeConnection().has_password, false);
  assert.equal(provider.password, null);
  assert.equal(provider.session.password, null);
});

await test('RuntimeCoordinator refuses SSH connect without a password', async () => {
  let applied = 0;
  const recorded = [];
  const coordinator = new RuntimeCoordinator({
    packageService: null,
    saveService: createNoopSaveService(),
    workspaceService: null,
    runtimeManager: { getActiveProviderKind: () => 'local' },
    sshRuntimeProvider: {
      async applyConnection() { applied += 1; },
      session: { async prepareSession() {} },
      describeConnection() { return {}; },
      recordConnectionFailure(error) { recorded.push(error); },
    },
  });
  await assert.rejects(
    () => coordinator.connectSsh({ host: '127.0.0.1', port: 22, username: 'lab' }, null),
    error => error.code === 'ssh_auth_missing'
  );
  await assert.rejects(
    () => coordinator.connectSsh({ host: '127.0.0.1', port: 22, username: 'lab', password: '   ' }, null),
    error => error.code === 'ssh_auth_missing'
  );
  assert.equal(applied, 0);
  assert.deepEqual(recorded.map(error => error.code), ['ssh_auth_missing', 'ssh_auth_missing']);
});

await test('SshRuntimeProvider stages connection attempts without disturbing the active session', async () => {
  const provider = new SshRuntimeProvider();
  const activeSession = provider.session;
  let failCandidate = true;
  const candidates = [];
  const disposed = [];
  provider.createSession = ({ connection, password }) => {
    const session = {
      connection,
      password,
      ready: false,
      client: null,
      async prepareSession() {
        if (failCandidate) {
          throw Object.assign(new Error('auth failed'), { code: 'ssh_auth_failed', statusCode: 502 });
        }
        session.ready = true;
        session.client = { end() {} };
      },
      async dispose() {
        session.ready = false;
        session.client = null;
        disposed.push(session);
      },
    };
    candidates.push(session);
    return session;
  };
  await provider.applyConnection({ host: 'old', port: 22, username: 'u', password: 'old' });
  activeSession.connection = provider.savedConnection;
  activeSession.password = provider.password;
  activeSession.ready = true;
  activeSession.client = { end() {} };

  await assert.rejects(
    () => provider.prepareConnection({ host: 'old', port: 22, username: 'u', password: 'wrong' }),
    error => error.code === 'ssh_auth_failed'
  );
  assert.equal(provider.session, activeSession);
  assert.equal(provider.describeConnection().connected, true);
  assert.equal(provider.describeConnection().ready, true);
  assert.equal(provider.describeConnection().has_password, true);
  assert.equal(provider.describeConnection().error_code, 'ssh_auth_failed');
  assert.equal(provider.password, 'old');
  assert.equal(provider.savedConnection.host, 'old');

  failCandidate = false;
  const attempt = await provider.prepareConnection({ host: 'new', port: 22, username: 'u', password: 'new' });
  const committed = await attempt.commit();
  assert.equal(committed.previousSession, activeSession);
  assert.equal(provider.session, attempt.candidate);
  assert.equal(provider.describeConnection().host, 'new');
  assert.equal(provider.describeConnection().has_password, true);
  assert.equal(provider.password, 'new');
  assert.equal(provider.describeConnection().error_code, null);

  const second = await provider.prepareConnection({ host: 'third', port: 22, username: 'u', password: 'third' });
  await second.commit();
  await second.rollback();
  assert.equal(provider.session, attempt.candidate);
  assert.equal(provider.savedConnection.host, 'new');
  assert.equal(provider.password, 'new');
  assert.ok(disposed.includes(second.candidate));
  assert.ok(candidates.length >= 3);
});

await test('LocalRuntimeProvider reports initialization from the local .multilab directory', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-local-init-'));
  try {
    const link = path.join(tmp, '.multilab', 'workspace');
    const provider = new LocalRuntimeProvider({
      workspaceDir: '/home/student/workspace',
      workspaceLink: link,
    });
    assert.equal(provider.isInitialized(), false);
    await fs.mkdir(path.dirname(link), { recursive: true });
    assert.equal(provider.isInitialized(), true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('diagnostics view only calls local creation before the local lab is initialized', () => {
  const base = {
    package: { id: 'pkg', version: '1.0.0' },
    runtime: { provider: null, session_ready: false, selected_environment: null, workspace: {} },
    connection: {},
  };
  const render = player => renderDiagnosticsView({
    ...base,
    player: { platform: 'linux', local_lab_supported: true, ...player },
  }, {});
  const uninitialized = render({ local_lab_initialized: false });
  assert.ok(uninitialized.includes('>创建本机</button>'));
  assert.ok(uninitialized.includes('创建本机实验机'));
  const initialized = render({ local_lab_initialized: true });
  assert.ok(initialized.includes('>使用本机</button>'));
  assert.equal(initialized.includes('>创建本机</button>'), false);
  assert.equal(initialized.includes('>切换到本机</button>'), false);
  assert.equal(initialized.includes('创建本机实验机'), false);
  const fromSsh = renderDiagnosticsView({
    ...base,
    runtime: { provider: 'ssh', session_ready: true, selected_environment: 'ssh', workspace: {} },
    connection: { connected: true, ready: true },
    player: { platform: 'linux', local_lab_supported: true, local_lab_initialized: true },
  }, {});
  assert.ok(fromSsh.includes('>切换到本机</button>'));
});

await test('CommandService passes captured timeout to the session', async () => {
  const calls = [];
  const session = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId() {},
    async runCaptured(script, opts) {
      calls.push({ script, opts });
      return { stdout: 'ok', stderr: '', exitCode: 0 };
    },
  };
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: 'test', type: 'test', terminal: 'captured', timeout_sec: 10 },
          script: '#!/bin/bash\ntrue\n',
        };
      },
    },
    runtimeSession: session,
    saveService: createNoopSaveService(),
  });
  const result = await commandService.runCapturedCommand({
    tutorial: 'c-debug-lab',
    step: '01-first-program',
    command: 'test',
  });
  assert.equal(result.passed, true);
  assert.equal(calls[0].opts.timeoutMs, 10_000);
});

await test('interactive command streams output without echoing internal script path', async () => {
  const outputs = [];
  const session = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId() {},
    async attachCommand(script, { onOutput } = {}) {
      onOutput?.('Hello\n');
      return {
        write() {},
        interrupt() {},
        async resize() {},
        close() {},
      };
    },
  };
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: 'run', type: 'run', terminal: 'interactive' },
          script: '#!/bin/bash\necho Hello\n',
        };
      },
    },
    runtimeSession: session,
    saveService: createNoopSaveService(),
  });
  await commandService.runInteractiveCommand({
    tutorial: 'c-debug-lab',
    step: '02-first-program',
    command: 'run',
    hooks: { onOutput: data => outputs.push(data) },
  });
  assert.equal(outputs.join(''), 'Hello\n');
  assert.ok(!outputs.join('').includes('steps/02-first-program/commands/run.sh'));
});

await test('interactive command completion failure reports error without publishing command.finished', async () => {
  const events = [];
  let completeSpec = null;
  const session = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId() {},
    async attachCommand(script, { onDone } = {}) {
      setTimeout(() => onDone?.(0), 0);
      return {
        write() {},
        interrupt() {},
        async resize() {},
        close() {},
      };
    },
  };
  const saveService = createNoopSaveService({
    async completeCommand(spec) {
      completeSpec = spec;
      return {
        ok: false,
        error: Object.assign(new Error('progress flush failed'), { code: 'flush_failed' }),
      };
    },
  });
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: 'run', type: 'run', terminal: 'interactive' },
          script: '#!/bin/bash\n',
        };
      },
    },
    runtimeSession: session,
    saveService,
    eventBus: { publish(event) { events.push(event); } },
  });
  const errors = [];
  let doneCode = null;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  await commandService.runInteractiveCommand({
    tutorial: 'c-debug-lab',
    step: '02-first-program',
    command: 'run',
    completionToken: 'command-token',
    hooks: {
      onError: error => errors.push(error),
      onDone: code => { doneCode = code; resolveDone(); },
    },
  });
  await done;
  assert.equal(completeSpec?.commandToken, 'command-token');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'flush_failed');
  assert.equal(doneCode, 0);
  assert.deepEqual(events.map(event => event.type), [TUTORIAL_EVENT.COMMAND_STARTED]);
});

await test('captured command completion failure throws without publishing command.finished', async () => {
  const events = [];
  const session = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId() {},
    async runCaptured() {
      throw new Error('command failed');
    },
  };
  const saveService = createNoopSaveService({
    async completeCommand() {
      return {
        ok: false,
        error: Object.assign(new Error('progress flush failed'), { code: 'flush_failed' }),
      };
    },
  });
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          cfg: { id: 'c-debug-lab' },
          command: { id: 'run', type: 'run', terminal: 'captured' },
          script: '#!/bin/sh\n',
        };
      },
    },
    runtimeSession: session,
    saveService,
    eventBus: { publish(event) { events.push(event); } },
  });
  await assert.rejects(
    () => commandService.runCapturedCommand({
      tutorial: 'c-debug-lab',
      step: '01-first-program',
      command: 'run',
    }),
    /command failed/
  );
  assert.deepEqual(events.map(event => event.type), [TUTORIAL_EVENT.COMMAND_STARTED]);
});

await test('PackageService loads c-debug-lab with ui_panels', async () => {
  const packageService = new PackageService({ tutorialsDir: TUTORIALS_DIR });
  const tutorial = await packageService.loadTutorial('c-debug-lab');
  assert.equal(tutorial.id, 'c-debug-lab');
  assert.ok(tutorial.package_digest.startsWith('sha256:'));
  assert.equal(tutorial.ui_panels?.has?.['test-results'], undefined);
  assert.equal(tutorial.ui_panels?.has?.['file-tree'], undefined);
  assert.equal(tutorial.steps.length, 6);
  assert.equal(tutorial.steps[0].id, HELLO_C.lecture);
  assert.equal(tutorial.steps[0].needs_edit, false);
  assert.equal(tutorial.steps[0].ui_panels?.has?.['web-preview'], true);
  assert.equal(tutorial.steps[0].ui_panels?.has?.editor, false);
  assert.equal(tutorial.steps[0].has_static_preview, true);
  assert.equal(tutorial.steps[0].commands.some(command => command.type === 'preview'), false);
  const lectureIndex = await packageService.resolvePreviewAsset('c-debug-lab', HELLO_C.lecture);
  assert.equal(lectureIndex.relPath, 'steps/01-pipeline/preview/index.html');
  const lectureModule = await packageService.resolvePreviewAsset('c-debug-lab', HELLO_C.lecture, 'stages.json');
  assert.match(lectureModule.contentType, /^application\/json/);
  const first = tutorial.steps.find(step => step.id === HELLO_C.first);
  assert.equal(first.chain, 'c-lab');
  assert.equal(first.ui_panels?.has?.editor, true);
  assert.equal(first.ui_panels?.has?.terminal, true);
  const keep = tutorial.steps.find(step => step.id === HELLO_C.keep);
  assert.equal(keep.inherit_mode, 'previous_save');
  const overlay = tutorial.steps.find(step => step.id === HELLO_C.overlay);
  assert.equal(overlay.inherit_mode, 'overlay_template');
  assert.equal(overlay.ui_panels?.has?.['web-preview'], true);
  assert.equal(overlay.entry_file, 'include/greet.h');
  assert.deepEqual(overlay.live_state, {
    source: 'script',
    script: 'steps/04-multi-file/state/status.sh',
    format: 'json',
  });
  const debug = tutorial.steps.find(step => step.id === HELLO_C.debug);
  assert.ok(!debug.chain);
  assert.equal(debug.ui_panels?.has?.['web-preview'], true);
  const checkStep = tutorial.steps.find(step => step.id === HELLO_C.check);
  assert.equal(checkStep.commands.some(command => command.type === 'test'), true);
  assert.equal(checkStep.commands.some(command => command.type === 'run'), false);
  assert.equal(checkStep.ui_panels?.has?.terminal, false);

  const web = await packageService.loadTutorial('web-preview-lab');
  assert.equal(web.steps.length, 4);
  const captured = web.steps.find(step => step.id === '04-captured-report');
  assert.equal(captured.ui_panels?.has?.['web-preview'], true);
  assert.equal(captured.has_static_preview, true);
  assert.equal(captured.commands.find(command => command.type === 'preview').terminal, 'captured');
  const live = web.steps.find(step => step.id === '03-live-server');
  assert.equal(live.commands.find(command => command.type === 'preview').terminal, 'interactive');
});

await test('PackageService caches package loads and invalidates development edits', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-cache-'));
  try {
    const pkg = path.join(tmp, 'cache-lab');
    const manifestPath = path.join(pkg, 'multilab.json');
    const instructionsPath = path.join(pkg, 'steps', '01-intro', 'instructions.md');
    const mainPath = path.join(pkg, 'steps', '01-intro', 'files', 'main.c');
    const manifest = {
      schema_version: 1,
      id: 'cache-lab',
      version: '1.0.0',
      title: 'Cache lab',
      description: 'fixture',
      language: 'c',
      steps: [{ id: '01-intro', title: 'Intro', inherit_mode: 'template', commands: [] }],
    };
    await fs.mkdir(path.dirname(mainPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await fs.writeFile(instructionsPath, 'first\n');
    await fs.writeFile(mainPath, 'int main(){return 0;}\n');

    const packageService = new PackageService({ tutorialsDir: tmp });
    const first = await packageService.loadTutorial('cache-lab');
    assert.equal(first.title, 'Cache lab');
    assert.equal(first.steps[0].instructions, 'first\n');
    assert.equal(toFileBytes(first.steps[0].files[0].content).toString('utf8'), 'int main(){return 0;}\n');

    first.title = 'mutated';
    first.steps[0].instructions = 'mutated';
    const cached = await packageService.loadTutorial('cache-lab');
    assert.equal(cached.title, 'Cache lab');
    assert.equal(cached.steps[0].instructions, 'first\n');
    assert.equal(cached.package_digest, first.package_digest);

    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, title: 'Cache lab v2' }));
    await fs.writeFile(instructionsPath, 'second\n');
    await fs.writeFile(mainPath, 'int main(){return 1;}\n');
    const changed = await packageService.loadTutorial('cache-lab');
    assert.equal(changed.title, 'Cache lab v2');
    assert.equal(changed.steps[0].instructions, 'second\n');
    assert.equal(toFileBytes(changed.steps[0].files[0].content).toString('utf8'), 'int main(){return 1;}\n');
    assert.notEqual(changed.package_digest, first.package_digest);
    const config = await packageService.loadTutorialConfig('cache-lab');
    assert.equal(config.packageDigest, changed.package_digest);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

await test('PackageService.resolveContentAsset serves package images only', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-asset-'));
  try {
    const pkg = path.join(tmp, 'asset-lab');
    await fs.mkdir(path.join(pkg, 'assets'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '01-intro'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id: 'asset-lab',
      version: '1.0.0',
      title: 'Asset lab',
      description: 'fixture',
      language: 'c',
      steps: [{ id: '01-intro', title: 'Intro', inherit_mode: 'template', commands: [] }],
    }));
    await fs.writeFile(path.join(pkg, 'assets', 'dot.png'), PNG_1X1);
    await fs.writeFile(path.join(pkg, 'assets', 'flow.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    await fs.writeFile(path.join(pkg, 'steps', '01-intro', 'local.png'), PNG_1X1);
    await fs.writeFile(path.join(pkg, 'assets', 'run.sh'), '#!/bin/bash\ntrue\n');
    const packageService = new PackageService({ tutorialsDir: tmp });

    const fromRoot = await packageService.resolveContentAsset('asset-lab', 'assets/dot.png');
    assert.equal(fromRoot.contentType, 'image/png');
    assert.equal(fromRoot.relPath, 'assets/dot.png');

    const svg = await packageService.resolveContentAsset('asset-lab', 'assets/flow.svg');
    assert.equal(svg.contentType, 'image/svg+xml');
    const svgHeaders = contentAssetResponseHeaders(svg.contentType);
    assert.equal(svgHeaders['Content-Type'], 'image/svg+xml');
    assert.match(svgHeaders['Content-Security-Policy'], /sandbox/);

    const fromStep = await packageService.resolveContentAsset('asset-lab', 'local.png', {
      stepId: '01-intro',
    });
    assert.equal(fromStep.relPath, 'steps/01-intro/local.png');

    const viaStepFallback = await packageService.resolveContentAsset('asset-lab', 'assets/dot.png', {
      stepId: '01-intro',
    });
    assert.equal(viaStepFallback.relPath, 'assets/dot.png');

    const viaDotDot = await packageService.resolveContentAsset('asset-lab', '../../assets/dot.png', {
      stepId: '01-intro',
    });
    assert.equal(viaDotDot.relPath, 'assets/dot.png');

    await assert.rejects(
      () => packageService.resolveContentAsset('asset-lab', '../../../etc/passwd'),
      (error) => error.statusCode === 403 || error.statusCode === 400
    );
    await assert.rejects(
      () => packageService.resolveContentAsset('asset-lab', 'https://evil.example/x.png'),
      (error) => error.statusCode === 400
    );
    await assert.rejects(
      () => packageService.resolveContentAsset('asset-lab', 'assets/run.sh'),
      (error) => error.statusCode === 415
    );
    await assert.rejects(
      () => packageService.resolveContentAsset('asset-lab', 'missing.png'),
      (error) => error.statusCode === 404
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('PackageService.resolvePreviewAsset serves step preview resources with limits', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-preview-'));
  try {
    const pkg = path.join(tmp, 'preview-lab');
    const stepDir = path.join(pkg, 'steps', '01-preview');
    await fs.mkdir(path.join(stepDir, 'files'), { recursive: true });
    await fs.mkdir(path.join(stepDir, 'preview', 'js'), { recursive: true });
    await fs.mkdir(path.join(pkg, 'steps', '02-plain', 'files'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id: 'preview-lab',
      version: '1.0.0',
      title: 'Preview lab',
      description: 'fixture',
      language: 'javascript',
      steps: [
        { id: '01-preview', title: 'Preview', inherit_mode: 'template', commands: [] },
        { id: '02-plain', title: 'Plain', inherit_mode: 'template', commands: [] },
      ],
    }));
    await fs.writeFile(path.join(stepDir, 'preview', 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>\n');
    await fs.writeFile(path.join(stepDir, 'preview', 'js', 'app.js'), 'console.log("ok");\n');
    await fs.writeFile(path.join(stepDir, 'preview', 'style.css'), 'body { margin: 0; }\n');
    await fs.writeFile(path.join(stepDir, 'preview', 'data.json'), '{"ok":true}\n');
    await fs.writeFile(path.join(stepDir, 'preview', 'run.sh'), '#!/bin/bash\ntrue\n');
    await fs.writeFile(path.join(stepDir, 'preview', 'big.js'), Buffer.alloc(MAX_PREVIEW_ASSET_BYTES + 1));
    await fs.writeFile(path.join(stepDir, 'preview', 'max.js'), Buffer.alloc(MAX_PREVIEW_ASSET_BYTES));
    await fs.writeFile(path.join(stepDir, 'preview', 'UPPER.HTML'), '<p>upper</p>\n');
    await fs.mkdir(path.join(stepDir, 'preview', 'dir.js'));
    let symlinkReady = true;
    try {
      await fs.symlink('../../../secret.txt', path.join(stepDir, 'preview', 'escape.js'));
      await fs.symlink('missing-target.js', path.join(stepDir, 'preview', 'broken.js'));
    } catch (e) {
      if (!['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) throw e;
      symlinkReady = false;
    }
    await fs.writeFile(path.join(pkg, 'secret.txt'), 'no\n');
    const packageService = new PackageService({ tutorialsDir: tmp });

    const tutorial = await packageService.loadTutorial('preview-lab');
    assert.equal(tutorial.steps[0].has_static_preview, true);
    assert.equal(tutorial.steps[1].has_static_preview, false);

    const html = await packageService.resolvePreviewAsset('preview-lab', '01-preview');
    assert.equal(html.contentType, 'text/html; charset=utf-8');
    assert.equal(html.relPath, 'steps/01-preview/preview/index.html');
    const headers = previewAssetResponseHeaders(html.contentType);
    assert.equal(headers['Content-Type'], 'text/html; charset=utf-8');
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.match(headers['Content-Security-Policy'], /sandbox allow-scripts/);
    assert.equal(headers['Cache-Control'], 'private, no-store');
    assert.equal(headers['Access-Control-Allow-Origin'], '*');

    const js = await packageService.resolvePreviewAsset('preview-lab', '01-preview', 'js/app.js');
    assert.equal(js.contentType, 'text/javascript; charset=utf-8');
    assert.equal(js.relPath, 'steps/01-preview/preview/js/app.js');
    const css = await packageService.resolvePreviewAsset('preview-lab', '01-preview', 'style.css');
    assert.equal(css.contentType, 'text/css; charset=utf-8');
    const json = await packageService.resolvePreviewAsset('preview-lab', '01-preview', 'data.json');
    assert.equal(json.contentType, 'application/json; charset=utf-8');

    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', '../files/index.html'),
      error => error.statusCode === 400 || error.statusCode === 403
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', '../../../../secret.txt'),
      error => error.statusCode === 400 || error.statusCode === 403
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', '/etc/passwd'),
      error => error.statusCode === 400 || error.statusCode === 403
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'https://evil.example/app.js'),
      error => error.statusCode === 400
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'run.sh'),
      error => error.statusCode === 415
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'big.js'),
      error => error.statusCode === 413
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'missing.js'),
      error => error.statusCode === 404
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '02-plain', 'index.html'),
      error => error.statusCode === 404
    );
    const maxFile = await packageService.resolvePreviewAsset('preview-lab', '01-preview', 'max.js');
    assert.equal(maxFile.bytes, MAX_PREVIEW_ASSET_BYTES);
    const upper = await packageService.resolvePreviewAsset('preview-lab', '01-preview', 'UPPER.HTML');
    assert.equal(upper.contentType, 'text/html; charset=utf-8');
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'dir.js'),
      error => error.statusCode === 404
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'js\\..\\..\\secret.txt'),
      error => error.statusCode === 400
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'index.html\0.js'),
      error => error.statusCode === 400
    );
    await assert.rejects(
      () => packageService.resolvePreviewAsset('preview-lab', '', 'index.html'),
      error => error.statusCode === 400
    );
    if (symlinkReady) {
      await assert.rejects(
        () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'escape.js'),
        error => error.statusCode === 403
      );
      await assert.rejects(
        () => packageService.resolvePreviewAsset('preview-lab', '01-preview', 'broken.js'),
        error => error.statusCode === 404
      );
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive export/import roundtrip', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const archiveService = new MlabSaveArchiveService({ saveService });
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const root = saveService.repository.packageSaveRoot(cfg);
    const stepFilesDir = path.join(root, 'steps', HELLO_C.first, 'files');
    const binary = Buffer.from([0x78, 0x9c, 0x00, 0xff, 0x80, 0x01, 0x02]);
    await fs.mkdir(path.join(stepFilesDir, '.git', 'objects'), { recursive: true });
    await fs.writeFile(path.join(stepFilesDir, 'hello.c'), 'int main(){return 0;}\n');
    await fs.writeFile(path.join(stepFilesDir, '.git', 'objects', 'ab'), binary);
    await saveService.repository.writeSaveMetadata(cfg, {
      current_step: HELLO_C.first,
      visited: [HELLO_C.first],
      test_passed: { [HELLO_C.first]: true },
    });
    const exportPath = path.join(tmp, 'hello.mlab-save');
    const exported = await archiveService.exportArchive('c-debug-lab', exportPath);
    assert.ok(exported.files >= 2);
    await fs.rm(root, { recursive: true, force: true });
    const imported = await archiveService.importArchive(exportPath);
    assert.deepEqual(imported.steps, [HELLO_C.first]);
    assert.equal(imported.progress.test_passed[HELLO_C.first], true);
    assert.deepEqual(
      await fs.readFile(path.join(stepFilesDir, '.git', 'objects', 'ab')),
      binary
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService.getProgress reads progress without overwriting current_step', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    // Fresh tutorial: getProgress must return defaults and NOT create save.json.
    const fresh = await saveService.getProgress(cfg);
    assert.equal(fresh.current_step, null);
    assert.deepEqual(fresh.visited, []);
    await assert.rejects(() => fs.access(saveService.repository.saveMetadataPath(cfg)), (e) => e.code === 'ENOENT');
    // After recording a visit on step 2, getProgress must return that current_step
    // without being reset to step 0 by a probe.
    await saveService.recordStepVisit(cfg, HELLO_C.debug);
    const after = await saveService.getProgress(cfg);
    assert.equal(after.current_step, HELLO_C.debug);
    assert.ok(after.visited.includes(HELLO_C.debug));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('decorated progress revisions increase monotonically from HTTP reads and pushes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const eventBus = new TutorialEventBus();
    const seen = [];
    eventBus.subscribe(event => seen.push(event));
    const { saveService, packageService } = createSaveService(tmp, [], TUTORIALS_DIR, eventBus);
    await openHelloCFirst(saveService);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const first = await saveService.getProgress(cfg);
    const visit = await saveService.recordStepVisit(cfg, HELLO_C.first);
    const second = await saveService.getProgress(cfg);
    assert.ok(first.revision > 0);
    assert.ok(visit.revision > first.revision);
    assert.ok(second.revision > visit.revision);
    const event = seen.findLast(item => item.type === TUTORIAL_EVENT.PROGRESS_CHANGED);
    assert.ok(event);
    assert.equal(event.data.progress.revision, visit.revision);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('StepArchiveService.decorateProgress reads each completed step save at most once', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-progress-'));
  try {
    const { StepArchiveService } = await import('../server/services/StepArchiveService.js');
    const steps = Array.from({ length: 10 }, (_, index) => ({
      id: `s${index}`,
      needs_edit: true,
      commands: [{ id: 'test', type: 'test' }],
    }));
    const cfg = { id: 'progress-lab', version: '1.0.0', steps };
    const metadata = {
      test_passed: {},
      test_hash: {},
      editable: {},
      completed: {},
      entered_editable: {},
    };
    for (const id of ['s0', 's1', 's2', 's3']) {
      const dir = path.join(tmp, id);
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), id);
      metadata.test_passed[id] = true;
      metadata.test_hash[id] = hashWorkspaceFiles([
        { name: 'a.txt', type: 'file', content: Buffer.from(id) },
      ]);
    }
    let reads = 0;
    const archive = new StepArchiveService({
      repository: {
        saveDir: (_cfg, id) => path.join(tmp, id),
        async readHostFiles(dir) {
          reads += 1;
          return [{
            name: 'a.txt',
            type: 'file',
            content: await fs.readFile(path.join(dir, 'a.txt')),
          }];
        },
      },
    });
    const progress = await archive.decorateProgress(cfg, metadata);
    assert.equal(reads, 4);
    assert.deepEqual(Object.keys(progress.completed).sort(), ['s0', 's1', 's2', 's3']);
    assert.equal(progress.editable.s0, true);
    assert.equal(progress.editable.s4, true);
    assert.equal(progress.editable.s5, undefined);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService blocks step transitions while a free shell command is running', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    saveService.beginShellCommand({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
      token: 'shell-token',
    });
    assert.equal(saveService.activeShellCommand?.token, 'shell-token');
    await assert.rejects(
      () => saveService.loadStepState('c-debug-lab', HELLO_C.keep),
      error => error.code === 'command_busy' && /shell command/.test(error.message)
    );
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: 'x' }]),
      error => error.code === 'command_busy'
    );
    saveService.finishShellCommand('shell-token');
    assert.equal(saveService.activeShellCommand, null);
    const next = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(next.step, HELLO_C.keep);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService shares the execution gate across commands, shell and notebook runs', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    assert.equal(saveService.isBusy(), false);
    saveService.beginNotebook({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
      token: 'nb-token',
    });
    assert.equal(saveService.activeNotebook?.token, 'nb-token');
    assert.equal(saveService.isBusy(), true);
    await assert.rejects(
      () => saveService.loadStepState('c-debug-lab', HELLO_C.keep),
      error => error.code === 'command_busy' && /notebook/.test(error.message)
    );
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: 'x' }]),
      error => error.code === 'command_busy'
    );
    assert.throws(
      () => saveService.beginCommand({
        tutorial: 'c-debug-lab',
        step: HELLO_C.first,
        generation: loaded.generation,
        token: 'cmd-token',
      }),
      error => error.code === 'command_busy' && /notebook/.test(error.message)
    );
    assert.throws(
      () => saveService.beginShellCommand({
        tutorial: 'c-debug-lab',
        step: HELLO_C.first,
        generation: loaded.generation,
        token: 'shell-token',
      }),
      error => error.code === 'command_busy'
    );
    assert.throws(
      () => saveService.assertShellInput('c-debug-lab', HELLO_C.first, { generation: loaded.generation }),
      error => error.code === 'command_busy' && /notebook/.test(error.message)
    );
    saveService.finishNotebook('nb-token');
    assert.equal(saveService.activeNotebook, null);
    assert.equal(saveService.isBusy(), false);

    saveService.beginShellCommand({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
      token: 'shell-token-2',
    });
    assert.throws(
      () => saveService.beginNotebook({
        tutorial: 'c-debug-lab',
        step: HELLO_C.first,
        generation: loaded.generation,
        token: 'nb-blocked',
      }),
      error => error.code === 'command_busy' && /shell command/.test(error.message)
    );
    saveService.finishShellCommand('shell-token-2');
    const next = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(next.step, HELLO_C.keep);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService.syncActiveProgress flushes lab changes, invalidates a passed test hash and publishes progress', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const eventBus = new TutorialEventBus();
    const seen = [];
    eventBus.subscribe(event => seen.push(event));
    const { saveService, packageService, files } = createSaveService(tmp, [], TUTORIALS_DIR, eventBus);
    await openHelloCFirst(saveService);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const before = await saveService.getProgress(cfg);
    assert.equal(before.completed?.[HELLO_C.first], true);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    files.set('a', '');
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const refreshed = await saveService.syncActiveProgress({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
    });
    assert.equal(refreshed.test_passed?.[HELLO_C.first], true);
    assert.equal(refreshed.completed?.[HELLO_C.first], undefined);
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'a'), 'utf8'),
      ''
    );
    const progressEvent = seen.findLast(event => event.type === TUTORIAL_EVENT.PROGRESS_CHANGED);
    assert.ok(progressEvent, 'progress.changed published');
    assert.equal(progressEvent.stepId, HELLO_C.first);
    assert.equal(progressEvent.data.progress.completed?.[HELLO_C.first], undefined);
    await assert.rejects(
      async () => saveService.syncActiveProgress({ tutorial: 'c-debug-lab', step: HELLO_C.keep }),
      (e) => e.code === 'step_inactive'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('TempArchiveUpload filename validation', () => {
  assert.equal(sanitizeUploadFilename('c-debug-lab.mlab', '.mlab'), 'c-debug-lab.mlab');
  assert.equal(sanitizeUploadFilename('../x.mlab', '.mlab'), 'x.mlab');
  assert.throws(() => sanitizeUploadFilename('hello.txt', '.mlab'));
});

await test('MlabArchiveService inspects and unpacks .mlab archives', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-mlab-'));
  try {
    const archivePath = path.join(tmp, 'pack.mlab');
    await writeZipArchive(archivePath, new Map([
      ['multilab.json', Buffer.from(JSON.stringify({
        schema_version: 1,
        id: 'pack-lab',
        version: '1.0.0',
        steps: [],
      }))],
      ['steps/01-intro/instructions.md', Buffer.from('intro\n')],
    ]));
    const service = new MlabArchiveService();
    const inspected = await service.inspectArchive(archivePath);
    assert.equal(inspected.id, 'pack-lab');
    assert.equal(inspected.version, '1.0.0');
    assert.ok(inspected.digest.startsWith('sha256:'));
    const outputDir = path.join(tmp, 'unpacked');
    const unpacked = await service.unpackArchive(archivePath, outputDir);
    assert.equal(unpacked.id, 'pack-lab');
    assert.equal(unpacked.version, '1.0.0');
    assert.equal(
      await fs.readFile(path.join(outputDir, 'steps/01-intro/instructions.md'), 'utf8'),
      'intro\n'
    );
    const badPath = path.join(tmp, 'bad.mlab');
    await writeZipArchive(badPath, new Map([['multilab.json', Buffer.from('{bad json')]]));
    await assert.rejects(
      () => service.inspectArchive(badPath),
      (error) => error.code === 'archive_invalid_manifest' && error.statusCode === 400
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('directory and packed package digests match and optional version defaults to 0.0.0', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-digest-match-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const tutorialDir = path.join(tutorialsDir, 'digest-lab');
    await fs.mkdir(path.join(tutorialDir, 'steps', '01-first'), { recursive: true });
    const manifest = {
      schema_version: 1,
      id: 'digest-lab',
      title: 'Digest Lab',
      description: 'digest ordering fixture',
      language: 'c',
      steps: [],
    };
    await fs.writeFile(path.join(tutorialDir, 'multilab.json'), JSON.stringify(manifest, null, 2) + '\n');
    await fs.writeFile(path.join(tutorialDir, 'steps', '01-first', 'README.txt'), 'readme\n');
    await fs.writeFile(path.join(tutorialDir, 'steps', '01-first', 'hello.c'), 'int main(){return 0;}\n');
    await fs.writeFile(path.join(tutorialDir, 'z-notes.txt'), 'notes\n');
    const dirDigest = await computePackageDigest(tutorialDir);

    const archivePath = path.join(tmp, 'digest-lab.mlab');
    const archiveFiles = new Map();
    for (const relPath of ['multilab.json', 'steps/01-first/README.txt', 'steps/01-first/hello.c', 'z-notes.txt']) {
      archiveFiles.set(relPath, await fs.readFile(path.join(tutorialDir, relPath)));
    }
    await writeZipArchive(archivePath, archiveFiles);
    const archiveService = new MlabArchiveService();
    const inspected = await archiveService.inspectArchive(archivePath);
    assert.equal(inspected.digest, dirDigest);
    assert.equal(inspected.version, '0.0.0');

    const library = new PackageLibrary({
      libraryDir: path.join(tmp, 'packages'),
      runtimeStateDir: path.join(tmp, 'state'),
      archiveService,
    });
    const record = await library.importArchive(archivePath);
    assert.equal(record.digest, dirDigest);
    const packageService = new PackageService({ tutorialsDir, packageLibrary: library });
    const summaries = await packageService.listTutorialSummaries();
    const dev = summaries.find(item => item.source_type === 'development');
    const installed = summaries.find(item => item.source_type === 'installed');
    assert.equal(dev.version, '0.0.0');
    assert.equal(dev.package_digest, dirDigest);
    assert.equal(installed.package_digest, dirDigest);
    assert.equal(installed.source_key, record.source_key);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive import prefers the currently open package over same-identity matches', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-interop-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const tutorialDir = path.join(tutorialsDir, 'interop-lab');
    const stepDir = path.join(tutorialDir, 'steps', '01-intro');
    await fs.mkdir(path.join(stepDir, 'files'), { recursive: true });
    const manifest = JSON.stringify({
      schema_version: 1,
      id: 'interop-lab',
      version: '1.0.0',
      title: 'Interop Lab',
      description: 'fixture',
      language: 'c',
      steps: [{ id: '01-intro', title: 'Intro', inherit_mode: 'template', commands: [] }],
    }, null, 2) + '\n';
    const instructions = 'interop\n';
    const source = 'int main(){return 0;}\n';
    await fs.writeFile(path.join(tutorialDir, 'multilab.json'), manifest);
    await fs.writeFile(path.join(stepDir, 'instructions.md'), instructions);
    await fs.writeFile(path.join(stepDir, 'files', 'hello.c'), source);
    const mlabPath = path.join(tmp, 'interop-lab.mlab');
    await writeZipArchive(mlabPath, new Map([
      ['multilab.json', Buffer.from(manifest)],
      ['steps/01-intro/instructions.md', Buffer.from(instructions)],
      ['steps/01-intro/files/hello.c', Buffer.from(source)],
    ]));

    const archiveService = new MlabArchiveService();
    const library = new PackageLibrary({
      libraryDir: path.join(tmp, 'packages'),
      runtimeStateDir: path.join(tmp, 'state'),
      archiveService,
    });
    const record = await library.importArchive(mlabPath);
    const packageService = new PackageService({ tutorialsDir, packageLibrary: library });
    const { session } = createMemoryWorkspaceSession([]);
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const saveService = new SaveService({
      runtimeStateDir: path.join(tmp, 'state'),
      workspaceService,
      packageService,
      runtimeAccess: createWorkspaceRuntimeAccess(workspaceService),
    });
    const summaries = await packageService.listTutorialSummaries();
    const dev = summaries.find(tutorial => tutorial.source_type === 'development');
    const installed = summaries.find(tutorial => tutorial.source_type === 'installed');
    assert.equal(dev.package_digest, installed.package_digest);
    assert.equal(installed.source_key, record.source_key);

    const bundle = {
      metadata: {
        package: { id: 'interop-lab', version: '1.0.0', digest: dev.package_digest },
        current_step: '01-intro',
        visited: ['01-intro'],
        test_passed: {},
      },
      files: new Map([['steps/01-intro/files/hello.c', Buffer.from('// from working dir\n')]]),
    };
    const preferred = await saveService.applySaveBundle({ ...bundle, preferredKey: installed.source_key });
    assert.equal(preferred.source_key, installed.source_key);
    assert.equal(preferred.digest_mismatch, false);
    const installedCfg = await packageService.loadTutorial(installed.source_key);
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(installedCfg, '01-intro'), 'hello.c'), 'utf8'),
      '// from working dir\n'
    );
    const devCfg = await packageService.loadTutorial('interop-lab');
    await assert.rejects(
      () => fs.access(path.join(saveService.repository.saveDir(devCfg, '01-intro'), 'hello.c')),
      error => error.code === 'ENOENT'
    );

    const fallback = await saveService.applySaveBundle({ ...bundle, files: new Map() });
    assert.equal(fallback.source_key, 'interop-lab');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SecurityPolicyService resolves package config for commands', async () => {
  const packageService = new PackageService({ tutorialsDir: TUTORIALS_DIR });
  const policy = new SecurityPolicyService({ packageService });
  const auth = await policy.authorizeCommand({ tutorial: 'c-debug-lab' });
  assert.equal(auth.package.id, 'c-debug-lab');
  assert.ok(auth.package.package_digest.startsWith('sha256:'));
});

await test('Frontend messages catalog resolves keys', () => {
  assert.equal(t('views.diagnostics'), '环境');
  assert.equal(t('diagnostics.environmentTitle'), '当前实验机');
  assert.equal(t('diagnostics.packageTitle'), '教程包');
  assert.equal(t('diagnostics.requirementsTitle'), '运行要求');
  assert.equal(t('diagnostics.fields.tools'), '工具与包');
  assert.equal(t('diagnostics.fields.compatibility'), '平台与能力');
  assert.equal(t('diagnostics.values.pythonEnvPathLabel'), '当前解释器：');
  assert.equal(t('diagnostics.values.pythonEnvDefaultPathLabel'), '未固定解释器：');
  assert.equal(t('diagnostics.values.pythonEnvDefaultPathValue'), '使用实验机 PATH 中的 python3');
  assert.equal(
    t('diagnostics.simulatedSshNote'),
    '开发模式：本机模拟 SSH（copy 工作区 + 每次调用附加延迟），并非真实远端实验机。'
  );
  assert.equal(t('lab.title'), '远程实验机 (SSH)');
  assert.equal(t('lab.connected', { user: 'u', host: 'h' }), '已连接 u@h');
  assert.equal(t('chrome.theme'), '切换主题');
  assert.ok(Object.keys(getCatalog().commands).length >= 5);
  assert.ok(Object.keys(getCatalog().chrome).length >= 5);
  assert.equal(t('content.copy'), '复制');
  assert.equal(t('ws.status.running_command', { command: 'gcc hello.c' }), '正在运行命令: gcc hello.c');
  assert.equal(t('missing.key.not.real'), 'missing.key.not.real');
  assert.ok(getMissingCopyKeys().includes('missing.key.not.real'));
});

await test('Frontend dev copy decoration simulates pseudo and long translations', () => {
  assert.equal(getDevCopyMode(), 'normal');
  assert.equal(decorateDevCopy('运行', 'normal'), '运行');
  assert.equal(decorateDevCopy('', 'pseudo'), '');
  assert.equal(decorateDevCopy('运行', 'pseudo'), '[!! 运行 !!]');
  const long = decorateDevCopy('运行', 'long-180');
  assert.ok(long.startsWith('运行'));
  assert.ok(long.length > '运行'.length);
  assert.equal(decorateDevCopy('运行', 'unknown-mode'), '运行');
});

await test('Frontend locale catalogs switch between Chinese and English', () => {
  assert.equal(getLocale(), 'zh-Hans');
  assert.equal(localeDocumentLang(), 'zh-Hans');
  assert.equal(t('chrome.runLabel'), '运行');
  assert.equal(normalizeLocale('zh-CN'), 'zh-Hans');
  assert.equal(normalizeLocale('zh-SG'), 'zh-Hans');
  assert.equal(normalizeLocale('zh-TW'), 'zh-Hans');
  assert.equal(normalizeLocale('en-GB'), 'en');
  assert.equal(normalizeLocale('fr-FR'), null);
  assert.equal(localeDocumentLang('fr-FR'), 'en');
  assert.equal(getCatalogs()['zh-Hans'].chrome.runLabel, '运行');
  assert.equal(getCatalogs().en.chrome.runLabel, 'Run');
  const zhKeys = Object.keys(getCatalogs()['zh-Hans'].errors);
  const enKeys = Object.keys(getCatalogs().en.errors);
  assert.deepEqual(enKeys, zhKeys);

  setLocale('en');
  assert.equal(getLocale(), 'en');
  assert.equal(localeDocumentLang(), 'en');
  assert.equal(t('chrome.runLabel'), 'Run');
  assert.equal(t('views.diagnostics'), 'Environment');
  assert.equal(t('errors.command_busy'), 'A command is already running');
  assert.equal(t('lab.connected', { user: 'u', host: 'h' }), 'Connected to u@h');
  assert.equal(
    t('chrome.tooltipBusy', { action: 'Run' }),
    '“Run” is unavailable while a command is running; wait for it to finish'
  );
  assert.equal(getCatalog().chrome.runLabel, 'Run');
  assert.equal(getCatalog('zh-Hans').chrome.runLabel, '运行');

  setLocale('zh-Hans');
  assert.equal(getLocale(), 'zh-Hans');
  assert.equal(localeDocumentLang(), 'zh-Hans');
  assert.equal(t('chrome.runLabel'), '运行');
});

await test('errorMessage localizes known error codes', async () => {
  const { errorMessage } = await import('../client/js/errors.js');
  assert.equal(
    errorMessage({ code: 'command_busy', message: 'a command is already running' }),
    '已有命令正在运行'
  );
  assert.equal(
    errorMessage({ code: 'ssh_auth_failed', message: 'All configured authentication methods failed' }),
    '用户名或密码错误'
  );
  assert.equal(
    errorMessage({ code: 'ssh_connect_failed', message: 'Timed out while waiting for handshake' }),
    '无法连接实验机，请检查主机地址和端口'
  );
  assert.equal(errorMessage(new Error('raw failure')), 'raw failure');
});

await test('SSH errors map auth and connection failures to stable codes', () => {
  const auth = explainSshError({
    level: 'client-authentication',
    message: 'All configured authentication methods failed',
  });
  assert.equal(auth.code, 'ssh_auth_failed');
  assert.equal(auth.statusCode, 502);
  const timeout = explainSshError({
    level: 'client-timeout',
    message: 'Timed out while waiting for handshake',
  });
  assert.equal(timeout.code, 'ssh_connect_failed');
  const dns = explainSshError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND lab.invalid' });
  assert.equal(dns.code, 'ssh_connect_failed');
  const reset = explainSshError({ code: 'ECONNRESET', message: 'Connection reset by peer' });
  assert.equal(reset.code, 'ssh_reset');
  const hostKey = explainSshError({
    level: 'handshake',
    message: 'Host denied (verification failed)',
  });
  assert.equal(hostKey.code, 'ssh_host_key_mismatch');
  assert.equal(hostKey.statusCode, 502);
  const unknown = new Error('unexpected');
  assert.equal(explainSshError(unknown), unknown);
});

await test('SSH auth verifies pinned host keys and supports trust-on-first-use', async () => {
  const presented = [];
  const first = await buildAuth(
    { host: 'lab.example', port: 2222, username: 'student' },
    'secret',
    { onHostKey: hash => presented.push(hash) }
  );
  assert.equal(first.hostHash, 'sha256');
  assert.equal(typeof first.hostVerifier, 'function');
  assert.equal(first.password, 'secret');
  assert.equal(first.hostVerifier('aa'.repeat(32)), true, 'first use accepts an unknown key');
  assert.deepEqual(presented, ['aa'.repeat(32)]);

  const pinned = await buildAuth(
    { host: 'lab.example', port: 2222, username: 'student' },
    'secret',
    { knownHostFingerprint: 'bb'.repeat(32) }
  );
  assert.equal(pinned.hostVerifier('bb'.repeat(32)), true, 'matching pinned key is accepted');
  assert.equal(pinned.hostVerifier('cc'.repeat(32)), false, 'changed host key is rejected');
  const trusted = await buildAuth(
    { host: 'lab.example', port: 2222, username: 'student' },
    'secret',
    { knownHostFingerprint: 'bb'.repeat(32), acceptHostKeyFingerprint: 'cc'.repeat(32) }
  );
  assert.equal(trusted.hostVerifier('cc'.repeat(32)), true, 'explicitly trusted new key is accepted');
  assert.equal(trusted.hostVerifier('dd'.repeat(32)), false, 'other changed keys are still rejected');
  await assert.rejects(
    () => buildAuth({ host: 'lab.example', username: 'student' }, ''),
    error => error.code === 'ssh_auth_missing'
  );
});

await test('local rcfile writes pid files without nested quotes', () => {
  const rc = localRcFileContents({
    workspace: '/home/student/.multilab/workspace',
    home: '/home/student',
    pidDir: '/home/student/.multilab/shells',
    genFile: '/home/student/.multilab/ws-gen',
  });
  assert.equal(rc.includes(`> "'/home/student/.multilab/shells'/`), false);
  assert.equal(rc.includes("echo $$ > '/home/student/.multilab/shells'/$$"), true);
  assert.equal(rc.includes('! pwd -P >/dev/null 2>&1'), true);
  assert.equal(rc.includes('MultiLabCommandDone'), false);
  assert.ok(rc.includes(`\${${SHELL_EVENT_FILE_ENV}-}`));
  assert.ok(rc.includes(`"\$${SHELL_EVENT_FILE_ENV}"`));
  assert.ok(rc.includes(`multilab_emit_shell_event '${SHELL_EVENT_START}'`));
  assert.ok(rc.includes(`multilab_emit_shell_event '${SHELL_EVENT_PROMPT}'`));
  assert.ok(rc.includes('multilab_emit_prompt_text'));
  assert.ok(rc.includes('${PS1@P}'));
  assert.ok(rc.includes('prompt-text %s'));
  assert.ok(rc.includes('MULTILAB_SHELL_COMMAND_RUNNING='));
  assert.ok(rc.includes('MULTILAB_USER_PROMPT_COMMAND='));
  assert.ok(rc.includes('PROMPT_COMMAND=multilab_shell_prompt_hook'));
  assert.ok(rc.includes("trap 'multilab_shell_debug_hook' DEBUG"));
  assert.ok(
    rc.indexOf('PROMPT_COMMAND=multilab_shell_prompt_hook') < rc.indexOf("trap 'multilab_shell_debug_hook' DEBUG"),
    'debug trap is installed after rc setup commands'
  );
  assert.equal(rc.includes('MULTILAB_DONE_FILE'), false);
  assert.equal(rc.includes('MULTILAB_PROMPT_SEEN'), false);
});

await test('shell lifecycle parser handles chunked and concatenated sideband lines', () => {
  const events = [];
  const parser = createShellEventParser(event => events.push(event.type));
  parser.push('sta');
  parser.push('rt\npro');
  parser.push(Buffer.from('mpt\r\n\nunknown\nstart\nprompt\n'));
  assert.deepEqual(events, [SHELL_EVENT_START, SHELL_EVENT_PROMPT, SHELL_EVENT_START, SHELL_EVENT_PROMPT]);
  parser.push('start');
  assert.equal(events.length, 4, 'partial trailing line stays buffered');
  parser.push('\n');
  assert.deepEqual(events, [
    SHELL_EVENT_START,
    SHELL_EVENT_PROMPT,
    SHELL_EVENT_START,
    SHELL_EVENT_PROMPT,
    SHELL_EVENT_START,
  ]);
  parser.reset();
  parser.push('prompt');
  assert.equal(events.length, 5, 'reset drops an incomplete line');
  events.length = 0;
  parser.push('x'.repeat(5000));
  parser.push('\nprompt\nstart\n');
  assert.deepEqual(events, [SHELL_EVENT_PROMPT, SHELL_EVENT_START], 'oversized unterminated line is skipped without losing later events');
  events.length = 0;
  parser.push('y'.repeat(5000));
  parser.push('prompt\n');
  assert.deepEqual(events, [], 'tail of an oversized line is not parsed as an event');
  parser.push('start\n');
  assert.deepEqual(events, [SHELL_EVENT_START], 'next complete line after the newline resumes normally');
  events.length = 0;
  const promptText = 'user@host:workspace$ ';
  parser.push(`prompt-text ${Buffer.from(promptText, 'utf8').toString('base64')}\n`);
  assert.deepEqual(events, [SHELL_EVENT_PROMPT_TEXT]);
  events.length = 0;
  parser.push('prompt-text !!!not-base64!!!\n');
  assert.deepEqual(events, [], 'invalid prompt-text payloads are ignored');
  const promptEvents = [];
  const promptParser = createShellEventParser(event => promptEvents.push(event));
  promptParser.push(`prompt-text ${Buffer.from(promptText, 'utf8').toString('base64')}\n`);
  assert.deepEqual(promptEvents, [{ type: SHELL_EVENT_PROMPT_TEXT, text: promptText }]);
});

await test('ssh shell-event sideband keeps one persistent FIFO reader', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-sideband-'));
  const fifo = path.join(tmp, 'events.fifo');
  const mk = spawn('mkfifo', [fifo]);
  const mkCode = await new Promise(resolve => mk.on('exit', resolve));
  assert.equal(mkCode, 0, 'mkfifo succeeds');
  const reader = spawn('/bin/sh', ['-c', shellSidebandReaderCommand(fifo)], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let received = '';
  reader.stdout.on('data', (chunk) => { received += chunk.toString('utf8'); });
  const exited = { code: null };
  reader.on('exit', (code) => { exited.code = code; });
  try {
    // Wait for the persistent reader to open the FIFO read-write.
    for (let i = 0; i < 100 && exited.code === null; i++) {
      if (received) break;
      await new Promise(resolve => setTimeout(resolve, 10));
      if (i === 3) await fs.appendFile(fifo, 'prompt-text aGk=\n', 'utf8');
    }
    assert.equal(exited.code, null, 'persistent reader stays alive after a writer closes');
    assert.ok(received.includes('prompt-text aGk='), 'first event line is delivered');
    const lines = [];
    for (let i = 0; i < 20; i++) {
      lines.push(i % 2 === 0 ? 'start' : 'prompt');
      await fs.appendFile(fifo, `${lines.at(-1)}\n`, 'utf8');
    }
    for (let i = 0; i < 100 && received.split('\n').filter(Boolean).length < 21; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(
      received.split('\n').filter(Boolean).slice(1).join(','),
      lines.join(','),
      'every event appended through separate writer opens is delivered in order'
    );
    assert.equal(exited.code, null, 'reader never closes between writer cycles');
    const cmd = shellSidebandReaderCommand(fifo);
    assert.equal(cmd, `cat <> '${fifo}' & p=$!; cat >/dev/null; kill "$p" 2>/dev/null`);
    assert.equal(cmd.includes('while'), false, 'sideband does not restart a reader per write');
    reader.stdin.end();
    for (let i = 0; i < 100 && exited.code === null; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.notEqual(exited.code, null, 'closing channel stdin stops the reader');
  } finally {
    try { reader.kill(); } catch { /* already gone */ }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('ssh terminal sideband uses the persistent reader and closes both channels', async () => {
  const session = new SshRuntimeSession({ provider: null });
  session.ready = true;
  session.remoteHome = '/home/lab';
  session.workspaceLink = '/home/lab/.multilab/workspace';
  session.rcRemotePath = '/home/lab/.multilab/bashrc';
  session.dataDir = null;
  session.pythonEnv = null;
  const calls = [];
  const streams = [];
  const makeStream = (kind) => {
    const stream = new EventEmitter();
    stream.kind = kind;
    stream.stderr = new EventEmitter();
    stream.ended = false;
    stream.closed = false;
    stream.signals = [];
    stream.written = [];
    stream.end = () => { stream.ended = true; };
    stream.close = () => { stream.closed = true; };
    stream.signal = (name) => { stream.signals.push(name); };
    stream.write = (data) => { stream.written.push(data); };
    stream.setWindow = () => {};
    streams.push(stream);
    return stream;
  };
  session.client = {
    exec(command, options, callback) {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      calls.push({ command, options });
      const stream = makeStream(options?.pty ? 'pty' : 'exec');
      callback(null, stream);
      if (command.startsWith('rm -f ')) {
        queueMicrotask(() => stream.emit('close', 0));
      }
      return stream;
    },
  };
  const shellEvents = [];
  const handle = await session.attachTerminal({
    onOutput: () => {},
    onExit: () => {},
    onShellEvent: (event) => shellEvents.push(event),
  });
  assert.equal(calls.length, 3, 'mkfifo, sideband reader, and pty channels are opened');
  assert.match(calls[0].command, /^rm -f '.*' && mkfifo '.*'$/);
  const fifoPath = calls[1].command.match(/^cat <> '([^']+)'/)?.[1] || null;
  assert.ok(fifoPath && /^\/home\/lab\/\.multilab\/events-[^']+\.fifo$/.test(fifoPath));
  assert.equal(calls[1].command, shellSidebandReaderCommand(fifoPath));
  assert.equal(calls[1].command.includes('while'), false);
  assert.match(calls[2].command, /bash --rcfile '\/home\/lab\/\.multilab\/bashrc' -i$/);
  assert.equal(calls[2].options.pty.term, 'xterm-256color');
  assert.equal(streams[1].kind, 'exec');
  assert.equal(streams[2].kind, 'pty');

  streams[1].emit('data', Buffer.from('prompt\n'));
  assert.deepEqual(shellEvents, [{ type: SHELL_EVENT_PROMPT }]);
  handle.write('echo hi\r');
  assert.deepEqual(streams[2].written, ['echo hi\r']);

  handle.close();
  assert.deepEqual(streams[2].signals, ['HUP'], 'pty session is hung up on close');
  assert.equal(streams[2].ended, true, 'pty stream sends EOF on close');
  assert.equal(streams[2].closed, true, 'pty channel sends CHANNEL_CLOSE on close');
  assert.equal(streams[1].ended, true, 'sideband reader receives EOF so its remote loop exits');
  assert.equal(streams[1].closed, true, 'sideband reader channel is closed');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(
    calls.some(call => call.command.startsWith("rm -f '/home/lab/.multilab/events-")),
    'sideband FIFO is removed after cleanup'
  );
});

await test('client step identity compares generation and event scope carries sessionEpoch', async () => {
  const {
    state,
    captureStepIdentity,
    isSameStepIdentity,
    currentEventScope,
    runtimeBusy,
    runtimeInterruptible,
  } = await import('../client/js/state.js');
  const prev = {
    currentTutorial: state.currentTutorial,
    currentStep: state.currentStep,
    currentStepAccess: state.currentStepAccess,
    stepLoadSeq: state.stepLoadSeq,
    sessionEpoch: state.sessionEpoch,
    shellBusy: state.shellBusy,
    shellPhase: state.shellPhase,
    commandBusy: state.commandBusy,
    notebookBusy: state.notebookBusy,
  };
  try {
    state.currentTutorial = { source_key: 'tutorial-a', steps: [{ id: 'step-1' }] };
    state.currentStep = 0;
    state.stepLoadSeq = 7;
    state.currentStepAccess = { generation: 3 };
    state.sessionEpoch = 2;
    state.commandBusy = false;
    state.notebookBusy = false;
    state.shellBusy = true;
    state.shellPhase = 'running';
    const identity = captureStepIdentity();
    assert.equal(isSameStepIdentity(identity), true);
    assert.equal(runtimeBusy(), true, 'free shell counts as runtime busy');
    assert.equal(runtimeInterruptible(), true, 'a running shell command is interruptible');
    state.shellPhase = 'syncing';
    assert.equal(runtimeBusy(), true, 'post-prompt sync still gates commands and input');
    assert.equal(runtimeInterruptible(), false, 'post-prompt sync is not interruptible');
    state.shellPhase = 'running';
    state.shellBusy = false;
    state.shellPhase = null;
    state.commandBusy = true;
    assert.equal(runtimeInterruptible(), true, 'declared interactive command is interruptible');
    state.commandBusy = false;
    assert.equal(runtimeInterruptible(), false, 'idle runtime is not interruptible');
    assert.equal(currentEventScope().sessionEpoch, 2);
    state.currentStepAccess = { generation: 4 };
    assert.equal(isSameStepIdentity(identity), false, 'generation change invalidates the identity');
    state.currentStepAccess = { generation: 3 };
    state.stepLoadSeq = 8;
    assert.equal(isSameStepIdentity(identity), false, 'stepLoadSeq change invalidates the identity');
  } finally {
    Object.assign(state, prev);
  }
  const { createKeyedQueue } = await import('../client/js/keyed-queue.js');
  const queue = createKeyedQueue();
  const order = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const first = queue.enqueue('a', async () => {
    order.push('a1-start');
    await firstGate;
    order.push('a1-end');
  });
  const second = queue.enqueue('a', () => { order.push('a2'); });
  await queue.enqueue('b', () => { order.push('b'); });
  assert.deepEqual(order, ['a1-start', 'b'], 'unrelated keys do not wait for each other');
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['a1-start', 'b', 'a1-end', 'a2'], 'same-key tasks keep order');
  await assert.rejects(queue.enqueue('a', () => { throw new Error('boom'); }), /boom/);
  await queue.enqueue('a', () => { order.push('after-error'); });
  assert.equal(order.at(-1), 'after-error', 'a failed task does not poison its queue');
});

await test('generated bash rcfile emits lifecycle events without Enter-cycle counting', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-shell-events-'));
  const home = path.join(tmp, 'home');
  const workspace = path.join(home, 'workspace');
  const eventFile = path.join(tmp, 'events.log');
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(home, 'ws-gen'), '1', 'utf8');
  const rcPath = path.join(tmp, 'bashrc');
  await fs.writeFile(rcPath, localRcFileContents({
    workspace,
    home,
    pidDir: path.join(home, 'shells'),
    genFile: path.join(home, 'ws-gen'),
  }), 'utf8');
  await fs.writeFile(eventFile, '', 'utf8');
  const proc = spawn('bash', ['--rcfile', rcPath, '-i'], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      MULTILAB_SHELL_EVENT_FILE: eventFile,
      TERM: 'xterm-256color',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  const readRawEvents = async () => (await fs.readFile(eventFile, 'utf8'))
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const readPromptTexts = async () => (await readRawEvents())
    .filter(line => line.startsWith('prompt-text '))
    .map(line => Buffer.from(line.slice('prompt-text '.length), 'base64').toString('utf8'));
  const readEvents = async () => (await readRawEvents())
    .filter(line => line === SHELL_EVENT_START || line === SHELL_EVENT_PROMPT);
  const countEvent = (list, type) => list.filter(item => item === type).length;
  const waitEvents = async (predicate, label) => {
    const deadline = Date.now() + 5000;
    let last = [];
    while (Date.now() < deadline) {
      last = await readEvents();
      if (predicate(last)) return last;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
  };
  try {
    const pidDir = path.join(home, 'shells');
    const readyDeadline = Date.now() + 5000;
    let ready = false;
    while (Date.now() < readyDeadline) {
      const pids = await fs.readdir(pidDir).catch(() => []);
      if (pids.some(name => /^\d+$/.test(name))) {
        ready = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(ready, true, 'interactive bash started from the generated rcfile');
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(await readEvents(), [], 'initial prompt emits no lifecycle event');
    const initialPrompts = await readPromptTexts();
    assert.ok(initialPrompts.length >= 1, 'initial prompt emits sideband prompt text');
    assert.ok(initialPrompts.at(-1).includes('@'), 'prompt text carries user and host');
    const plainPrompt = initialPrompts.at(-1).replace(/\u001b\[[0-9;]*m/g, '');
    assert.ok(plainPrompt.includes(':workspace$ '), 'prompt text carries the workspace label');
    assert.ok(initialPrompts.at(-1).endsWith('$ '), 'prompt text matches the shell prompt suffix');

    proc.stdin.write('echo one\n');
    const single = await waitEvents(list => list.join(',') === 'start,prompt', 'single command events');
    assert.deepEqual(single, [SHELL_EVENT_START, SHELL_EVENT_PROMPT]);

    const beforeSleep = await readEvents();
    proc.stdin.write('sleep 0.2\n');
    proc.stdin.write('\n');
    proc.stdin.write('\n');
    const multi = await waitEvents(
      list => countEvent(list, SHELL_EVENT_START) === countEvent(beforeSleep, SHELL_EVENT_START) + 1
        && countEvent(list, SHELL_EVENT_PROMPT) >= countEvent(beforeSleep, SHELL_EVENT_PROMPT) + 1
        && list[list.length - 1] === SHELL_EVENT_PROMPT,
      'extra enters during a command'
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    const settled = await readEvents();
    assert.equal(
      countEvent(settled, SHELL_EVENT_START),
      countEvent(beforeSleep, SHELL_EVENT_START) + 1,
      'extra Enter input does not add start events'
    );
    assert.ok(
      countEvent(settled, SHELL_EVENT_PROMPT) >= countEvent(beforeSleep, SHELL_EVENT_PROMPT) + 1,
      'prompt completion is level-triggered'
    );

    const beforeCompound = settled;
    proc.stdin.write('echo a; echo b\n');
    await waitEvents(
      list => countEvent(list, SHELL_EVENT_START) === countEvent(beforeCompound, SHELL_EVENT_START) + 1,
      'compound command start'
    );
    await waitEvents(
      list => countEvent(list, SHELL_EVENT_PROMPT) >= countEvent(beforeCompound, SHELL_EVENT_PROMPT) + 1,
      'compound command prompt'
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    const beforeEmpty = await readEvents();
    assert.equal(countEvent(beforeEmpty, SHELL_EVENT_START), 3, 'compound command adds one start event');

    proc.stdin.write('\n');
    const empty = await waitEvents(
      list => countEvent(list, SHELL_EVENT_PROMPT) >= countEvent(beforeEmpty, SHELL_EVENT_PROMPT) + 1,
      'empty prompt event'
    );
    assert.equal(countEvent(empty, SHELL_EVENT_START), 3, 'empty Enter adds no start event');
    assert.equal(multi.length > 0, true);
  } finally {
    try { proc.kill('SIGKILL'); } catch { /* already exited */ }
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

await test('local session rewrites rcfile atomically only when changed', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-rcfile-'));
  const link = path.join(tmp, 'workspace');
  try {
    const session = new LocalRuntimeSession({
      provider: null,
      workspaceLink: link,
      home: tmp,
    });
    await session.prepareSession();
    const rcPath = path.join(tmp, '.multilab', 'bashrc');
    const first = await fs.stat(rcPath);
    const contents = await fs.readFile(rcPath, 'utf8');
    assert.match(contents, /PS1=/);
    await session.prepareSession();
    const second = await fs.stat(rcPath);
    assert.equal(second.ino, first.ino);
    assert.equal(second.mtimeMs, first.mtimeMs);
    const leftovers = (await fs.readdir(path.dirname(rcPath)))
      .filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    await fs.writeFile(rcPath, '# stale\n');
    await session.prepareSession();
    assert.equal(await fs.readFile(rcPath, 'utf8'), contents);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('LocalRuntimeProvider points workspace and execs on this computer', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-local-'));
  const link = path.join(tmp, 'workspace');
  const filesDir = path.join(tmp, 'step-files');
  try {
    await fs.mkdir(filesDir, { recursive: true });
    const provider = new LocalRuntimeProvider({
      workspaceDir: '/home/student/workspace',
      hostSavesDir: tmp,
      workspaceLink: link,
    });
    const probe = await provider.probe({
      requirements: { commands: { bash: '>=3', node: '>=18' } },
    });
    assert.equal(probe.ok, true);
    assert.deepEqual(probe.details.checks.map(check => check.name), ['bash', 'node']);
    assert.deepEqual(probe.details.checks.map(check => check.requirement), ['>=3', '>=18']);
    assert.ok(probe.details.checks.every(check => check.found && check.satisfied));
    assert.deepEqual(Object.keys(probe.details.commands).sort(), ['bash', 'node']);
    assert.equal(
      provider.workspaceStrategy({ workspace: '/home/student/workspace' }).hostPath,
      path.join(tmp, 'workspace-idle')
    );
    await provider.applySession({ workspace: '/home/student/workspace' });
    const session = await provider.startSession();
    await session.pointWorkspace(filesDir);
    await session.writeFiles([{ name: 'hello.c', type: 'file', content: 'int x;\n' }]);
    const listed = await session.readFiles();
    assert.equal(listed.some(file => file.name === 'hello.c' && file.content.includes('int x')), true);
    const ran = await session.exec(['bash', '-lc', 'pwd']);
    assert.equal(ran.exitCode, 0);
    const scriptPath = session.tempScriptPath('step', 'run');
    await session.uploadScript('gcc /home/student/workspace/hello.c -o /tmp/nope\n', scriptPath);
    const uploaded = await fs.readFile(scriptPath, 'utf8');
    assert.equal(uploaded.includes('/home/student/workspace'), false);
    assert.equal(uploaded.includes(link), true);

    const interactivePath = session.tempScriptPath('step', 'run');
    await session.uploadScript('echo interactive-ok\n', interactivePath);
    const interactiveOutput = await new Promise((resolve, reject) => {
      const chunks = [];
      const timer = setTimeout(() => reject(new Error('interactive timeout')), 5000);
      session.attachCommand(interactivePath, {
        onOutput: data => chunks.push(data),
        onDone: () => {
          clearTimeout(timer);
          resolve(chunks.join(''));
        },
      }).catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    assert.match(interactiveOutput, /interactive-ok/);

    const gone = path.join(tmp, 'gone');
    await fs.mkdir(gone, { recursive: true });
    await fs.rm(link, { force: true });
    await fs.symlink(gone, link);
    await fs.rm(gone, { recursive: true, force: true });
    await session.prepareSession();
    assert.equal((await fs.stat(link)).isDirectory(), true);
    const repaired = await session.exec(['bash', '-lc', 'pwd']);
    assert.equal(repaired.exitCode, 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('runtime requirement checks honor version constraints', () => {
  assert.equal(satisfiesCommandRequirement('13.3.0', '>=13'), true);
  assert.equal(satisfiesCommandRequirement('12.9.0', '>=13'), false);
  assert.equal(satisfiesCommandRequirement('15.1', '>=14'), true);
  assert.equal(satisfiesCommandRequirement('14', '>=14'), true);
  assert.equal(satisfiesCommandRequirement(true, '>=13'), true);
  assert.equal(satisfiesCommandRequirement(null, '>=13'), false);
  const checks = evaluateCommandChecks(
    { gcc: '13.3.0', gdb: null },
    { commands: { gcc: '>=13', gdb: '>=14', bash: '>=5' } }
  );
  assert.deepEqual(checks.map(check => check.name), ['gcc', 'gdb', 'bash']);
  assert.equal(checks[0].satisfied, true);
  assert.equal(checks[1].found, false);
  assert.equal(checks[1].satisfied, false);
  assert.equal(checks[2].found, false);
});

await test('SshConnectionStore only persists connection fields and probe stays unconfigured', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-'));
  try {
    const store = new SshConnectionStore({ runtimeStateDir: tmp });
    await store.write({
      host: 'lab.example',
      username: 'student',
      port: 22,
      privateKeyPath: '~/.ssh/id_ed25519',
      useAgent: true,
      password: 'secret',
    });
    const raw = JSON.parse(await fs.readFile(path.join(tmp, 'ssh-connection.json'), 'utf8'));
    assert.equal(raw.password, undefined);
    assert.equal(raw.privateKeyPath, undefined);
    assert.equal(raw.useAgent, undefined);
    assert.equal(raw.host, 'lab.example');
    assert.equal(raw.username, 'student');
    const provider = new SshRuntimeProvider({ connectionStore: store });
    const unconfigured = new SshRuntimeProvider();
    const probe = await unconfigured.probe();
    assert.equal(probe.ok, false);
    assert.equal(probe.implemented, true);
    assert.equal(probe.reason, 'ssh-unconfigured');
    assert.equal(provider.workspaceStrategy({ workspace: '/home/student/workspace' }).kind, 'copy');
    const plan = provider.planSession({ workspace: '/home/student/workspace' });
    assert.equal(plan.workspaceStrategy.reason, 'ssh');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SshConnectionStore pins host keys and changing the SSH target ends the live session', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-known-'));
  try {
    const store = new SshConnectionStore({ runtimeStateDir: tmp });
    const provider = new SshRuntimeProvider({ connectionStore: store });
    const target = { host: 'lab.example', port: 2222, username: 'student' };
    assert.equal(await provider.knownHostFingerprint(target), null);
    await provider.rememberHostFingerprint(target, 'ab'.repeat(32));
    assert.equal(await provider.knownHostFingerprint(target), 'ab'.repeat(32));
    assert.equal(
      await provider.knownHostFingerprint({ host: 'lab.example', port: 22, username: 'student' }),
      null,
      'known hosts are pinned per host and port'
    );
    const stored = JSON.parse(await fs.readFile(path.join(tmp, 'ssh-known-hosts.json'), 'utf8'));
    assert.equal(stored['lab.example:2222'], 'ab'.repeat(32));

    await provider.applyConnection({ ...target, password: 'secret' });
    provider.session.connection = { ...target };
    provider.session.password = 'secret';
    provider.session.ready = true;
    provider.session.client = { end() {} };
    assert.equal(provider.describeConnection().connected, true);
    const next = await provider.applyConnection({ host: 'other.example' });
    assert.equal(next.host, 'other.example');
    assert.equal(next.connected, false);
    assert.equal(next.ready, false);
    assert.equal(next.has_password, false);
    assert.equal(provider.session.client, null);
    assert.equal(await provider.knownHostFingerprint({ host: 'other.example', port: 2222 }), null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

console.log('\n--- WorkspaceService ---');

await test('default workspace strategy is copy', () => {
  const provider = new RuntimeProvider({ id: 'test', kind: 'remote' });
  provider.workspaceDir = '/home/student/workspace';
  const strategy = provider.workspaceStrategy({ workspace: '/home/student/workspace' });
  assert.equal(strategy.kind, WORKSPACE_STRATEGY_KINDS.COPY);
  assert.equal(strategy.fallback, false);
  assert.equal(strategy.watch, 'find-polling');
  assert.equal(strategy.capabilities.hostBindMount, false);
  assert.equal(strategy.capabilities.nativeWatch, false);
  const described = describeCopyStrategy({ location: '/home/student/workspace' });
  assert.equal(described.location, '/home/student/workspace');
  assert.equal(described.hostPath, null);
});

await test('WorkspaceService host-local activation points the workspace without session IO', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-local-ws-'));
  try {
    const hostPath = path.join(tmp, 'live');
    const pointed = [];
    const session = {
      workspaceDir: '/home/student/workspace',
      workspaceStrategy: describeHostLocalStrategy({
        location: '/home/student/workspace',
        hostPath,
      }),
      async prepareSession() {},
      async prepareWorkspaceDir() {},
      async pointWorkspace(target) { pointed.push(target); },
      async exec() { throw new Error('session.exec should not run for host-local IO'); },
      async writeFiles() { throw new Error('session.writeFiles should not run for host-local IO'); },
      async readFiles() { throw new Error('session.readFiles should not run for host-local IO'); },
    };
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const result = await workspaceService.activateStepWorkspace({
      tutorialId: 'c-debug-lab',
      stepId: '01-compile-demo',
      generation: 1,
      hostPath,
      files: [{ name: 'hello.c', content: 'int main(){}\n' }],
    });
    assert.equal(result.activated, true);
    assert.equal(result.written, false);
    assert.deepEqual(pointed, [path.resolve(hostPath)]);
    assert.equal(workspaceService.describe().hostPath, path.resolve(hostPath));
    assert.equal(
      workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: '01-compile-demo', generation: 1 }),
      true
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService host-local load keeps workspace lazy until activation', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-save-local-'));
  try {
    const pointed = [];
    const session = {
      workspaceDir: '/home/student/workspace',
      workspaceStrategy: describeHostLocalStrategy({
        location: '/home/student/workspace',
        hostPath: path.join(tmp, 'saves'),
      }),
      async prepareSession() {},
      async prepareWorkspaceDir() {},
      async pointWorkspace(target) { pointed.push(target); },
      async exec() { throw new Error('session.exec should not run for host-local IO'); },
      async writeFiles() { throw new Error('session.writeFiles should not run for host-local IO'); },
      async readFiles() { throw new Error('session.readFiles should not run for host-local IO'); },
    };
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const packageService = new PackageService({ tutorialsDir: TUTORIALS_DIR });
    const saveService = new SaveService({
      runtimeStateDir: tmp,
      workspaceService,
      packageService,
      runtimeAccess: createWorkspaceRuntimeAccess(workspaceService),
    });
    const loaded = await openHelloCFirst(saveService);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const dest = saveService.repository.saveDir(cfg, HELLO_C.first);
    assert.equal(pointed.length, 0);
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }), false);
    assert.equal(loaded.workspace_active, false);
    assert.ok(loaded.files.some(file => file.name === 'hello.c'));
    assert.ok(loaded.files.every(file => file.type === 'dir'
      || (typeof file.version === 'string' && file.version.startsWith('sha256:'))));
    const onDisk = await fs.readFile(path.join(dest, 'hello.c'), 'utf8');
    assert.ok(onDisk.includes('main') || onDisk.length > 0);

    const activated = await saveService.activateActiveStepWorkspace({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
    });
    assert.equal(activated.activated, true);
    assert.equal(workspaceService.describe().hostPath, dest);
    assert.deepEqual(pointed, [dest]);
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }), true);

    const saved = await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'changed\n' },
    ], { overwrite: true });
    assert.equal(await fs.readFile(path.join(dest, 'hello.c'), 'utf8'), 'changed\n');
    assert.equal(saved.files.find(file => file.name === 'hello.c').content, 'changed\n');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('host-local step load does not leak files from another step', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-save-iso-'));
  try {
    const session = {
      workspaceDir: '/home/student/workspace',
      workspaceStrategy: describeHostLocalStrategy({
        location: '/home/student/workspace',
        hostPath: path.join(tmp, 'saves'),
      }),
      async prepareSession() {},
      async prepareWorkspaceDir() {},
      async pointWorkspace() {},
      async exec() { throw new Error('session.exec should not run for host-local IO'); },
      async writeFiles() { throw new Error('session.writeFiles should not run for host-local IO'); },
      async readFiles() { throw new Error('session.readFiles should not run for host-local IO'); },
    };
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const packageService = new PackageService({ tutorialsDir: TUTORIALS_DIR });
    const saveService = new SaveService({
      runtimeStateDir: tmp,
      workspaceService,
      packageService,
      runtimeAccess: createWorkspaceRuntimeAccess(workspaceService),
    });
    const cfg = await packageService.loadTutorial('c-debug-lab');
    await openHelloCFirst(saveService);
    const locked = await saveService.loadStepState('c-debug-lab', HELLO_C.debug);
    assert.equal(locked.editable, false);
    assert.equal(locked.workspace_active, false);
    const step2Dir = saveService.repository.saveDir(cfg, HELLO_C.debug);
    await assert.rejects(() => fs.readdir(step2Dir), (e) => e.code === 'ENOENT');
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.debug }), false);
    assert.ok(locked.files.some(file => file.name === 'buggy.c'), 'locked step shows its template files');
    assert.ok(!locked.files.some(file => file.name === 'hello.c'), 'hello.c must not leak into the args step');
    await assert.rejects(
      () => saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.debug }),
      (e) => e.code === 'not_editable'
    );
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [
        { name: 'hello.c', content: 'from-step-1\n' },
      ]),
      (e) => e.code === 'step_inactive'
    );
    await assert.rejects(() => fs.readdir(step2Dir), (e) => e.code === 'ENOENT');
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.debug }), false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('writeHostFiles keeps an active workspace directory inode valid for shells', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-write-host-'));
  try {
    const dir = path.join(tmp, 'files');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'old.txt'), 'old\n');
    const child = spawn(process.execPath, ['-e', `
      const fs = require('fs');
      process.stdout.write('READY');
      process.stdin.once('data', () => {
        try {
          fs.writeFileSync('a', 'ok\\n');
          process.stdout.write('OK');
        } catch (e) {
          process.stdout.write('ERR:' + e.code);
          process.exitCode = 1;
        }
      });
    `], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let readyResolve;
    const ready = new Promise(resolve => { readyResolve = resolve; });
    child.stdout.on('data', chunk => {
      out += chunk.toString('utf8');
      if (out.includes('READY')) readyResolve();
    });
    child.stderr.on('data', chunk => { err += chunk.toString('utf8'); });
    await ready;
    await writeHostFiles(dir, [{ name: 'new.txt', content: 'fresh\n' }]);
    child.stdin.end('go\n');
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(code, 0, `child failed: ${out} ${err}`);
    assert.equal(out, 'READYOK');
    assert.equal(await fs.readFile(path.join(dir, 'new.txt'), 'utf8'), 'fresh\n');
    await assert.rejects(() => fs.access(path.join(dir, 'old.txt')), error => error.code === 'ENOENT');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('writeHostFiles keeps the previous files when staging fails', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-write-host-fail-'));
  try {
    const dir = path.join(tmp, 'files');
    await writeHostFiles(dir, [{ name: 'keep.txt', content: 'old\n' }]);
    await assert.rejects(() => writeHostFiles(dir, [
      { name: 'a', content: 'file\n' },
      { name: 'a/b', content: 'nested\n' },
    ]));
    assert.equal(await fs.readFile(path.join(dir, 'keep.txt'), 'utf8'), 'old\n');
    await assert.rejects(() => fs.access(path.join(dir, 'a')), error => error.code === 'ENOENT');
    assert.deepEqual(
      (await fs.readdir(dir)).sort(),
      ['keep.txt']
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('readArchiveFiles rejects oversized entries and expanded archives', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-zip-limits-'));
  try {
    const archivePath = path.join(tmp, 'bundle.zip');
    await writeZipArchive(archivePath, new Map([
      ['a.txt', Buffer.from('a'.repeat(1000))],
      ['b.txt', Buffer.from('b'.repeat(1000))],
    ]));
    await assert.rejects(
      () => readArchiveFiles(archivePath, { maxEntryBytes: 600 }),
      error => error.code === 'upload_too_large' && error.statusCode === 413
    );
    await assert.rejects(
      () => readArchiveFiles(archivePath, { maxEntryBytes: 2000, maxUncompressedBytes: 1500 }),
      error => error.code === 'upload_too_large' && error.statusCode === 413
    );
    const files = await readArchiveFiles(archivePath, { maxEntryBytes: 2000, maxUncompressedBytes: 2000 });
    assert.equal(files.get('a.txt').length, 1000);
    assert.equal(files.get('b.txt').length, 1000);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('HostWorkspace chmod+rm clears a 0555 dir the host owns', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-perm-'));
  try {
    const hostPath = path.join(tmp, 'live');
    const strategy = describeHostLocalStrategy({
      location: '/home/student/workspace',
      hostPath,
    });
    await writeHostWorkspaceFiles(strategy, [
      { name: 'keep.c', content: 'old\n' },
      { name: 'locked/x', content: 'secret\n' },
    ]);
    await fs.chmod(path.join(hostPath, 'locked'), 0o555);
    await clearHostDirContents(hostPath);
    await assert.rejects(() => fs.access(path.join(hostPath, 'locked')));
    await writeHostWorkspaceFiles(strategy, [{ name: 'hello.c', content: 'ok\n' }]);
    assert.equal(await fs.readFile(path.join(hostPath, 'hello.c'), 'utf8'), 'ok\n');
  } finally {
    await fs.chmod(path.join(tmp, 'live', 'locked'), 0o777).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('HostFsWatcher fires on add and on content-only edits', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-watch-'));
  try {
    const hostPath = path.join(tmp, 'live');
    await fs.mkdir(hostPath, { recursive: true });
    await fs.writeFile(path.join(hostPath, 'a.c'), 'a\n');
    const strategy = describeHostLocalStrategy({
      location: '/home/student/workspace',
      hostPath,
    });
    let fired = 0;
    const changes = [];
    const watcher = createHostFsWatcher(strategy, (change) => {
      fired += 1;
      changes.push(change);
    }, { debounceMs: 40 });
    await new Promise(resolve => setTimeout(resolve, 60));
    const beforeAdd = fired;
    await fs.writeFile(path.join(hostPath, 'b.c'), 'b\n');
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.ok(fired > beforeAdd, `expected add to fire, before=${beforeAdd} after=${fired}`);
    assert.ok(changes.at(-1).added.includes('b.c'), 'host watcher reports the added path');
    const afterAdd = fired;
    await fs.writeFile(path.join(hostPath, 'a.c'), 'changed\n');
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.ok(fired > afterAdd, 'content-only edit fires');
    assert.ok(changes.at(-1).changed.includes('a.c'), 'content edit reported in changed');
    watcher.stop();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('WorkspaceService path validation stays inside workspace root', () => {
  const { session } = createMemoryWorkspaceSession();
  const workspaceService = new WorkspaceService({ runtimeSession: session });
  assert.equal(
    workspaceService.validatePath('/home/student/workspace/hello.c'),
    '/home/student/workspace/hello.c'
  );
  assert.equal(workspaceService.validatePath('hello.c'), '/home/student/workspace/hello.c');
  assert.throws(() => workspaceService.validatePath('/etc/passwd'), /Access denied/);
  assert.throws(() => workspaceService.validatePath('/home/student/workspace/../etc/passwd'), /Access denied/);
});

await test('WorkspaceService activation writes step files through the runtime session', async () => {
  const { session, files } = createMemoryWorkspaceSession();
  const workspaceService = new WorkspaceService({ runtimeSession: session });
  const result = await workspaceService.activateStepWorkspace({
    tutorialId: 'c-debug-lab',
    stepId: '01-compile-demo',
    generation: 1,
    hostPath: '/tmp/multilab-host-step',
    files: [{ name: 'hello.c', content: 'int main(){}\n' }],
  });
  assert.equal(result.activated, true);
  assert.equal(result.written, true);
  assert.equal(toFileBytes(files.get('hello.c')).toString('utf8'), 'int main(){}\n');
  assert.equal(
    workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: '01-compile-demo', generation: 1 }),
    true
  );
});

await test('WorkspaceService tree sort keeps dirs before files and parents first', () => {
  const entries = parseFindTreeOutput(
    'f\thello.c\nd\tsrc\nf\tsrc/main.c\nf\tnotes.txt\n',
    '/home/student/workspace',
    abs => abs
  );
  sortWorkspaceTreeEntries(entries);
  assert.deepEqual(entries.map(entry => entry.relative), ['src', 'src/main.c', 'hello.c', 'notes.txt']);
});

await test('FindPollingWatcher fires with a path diff when find signature changes', async () => {
  let execCount = 0;
  const cmds = [];
  const session = {
    workspaceDir: '/home/student/workspace',
    async exec(cmd) {
      cmds.push(cmd);
      execCount += 1;
      const stdout = execCount === 1 ? 'f\ta.c\n' : 'f\ta.c\nf\tb.c\n';
      return { stdout, stderr: '', exitCode: 0 };
    },
  };
  let fired = 0;
  let lastChange = null;
  const watcher = createFindPollingWatcher(session, (change) => {
    fired += 1;
    lastChange = change;
  }, { intervalMs: 25 });
  await new Promise(resolve => setTimeout(resolve, 90));
  watcher.stop();
  assert.ok(execCount >= 2, `expected at least 2 polls, got ${execCount}`);
  assert.ok(fired >= 1, `expected onChange, got ${fired}`);
  assert.deepEqual(lastChange, { added: ['b.c'], removed: [], changed: [], truncated: false });
  assert.equal(cmds[0][0], 'bash');
  assert.equal(cmds[0][1], '-lc');
  assert.match(cmds[0][2], /find -H/);
  assert.match(cmds[0][2], /sha256sum/);
});

await test('FindPollingWatcher detects content edits to existing files through the real shell script', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-find-hash-'));
  try {
    const workspace = path.join(tmp, 'workspace');
    const home = path.join(tmp, 'home');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(workspace, 'a.c'), 'aaa\n');
    const session = new LocalRuntimeSession({
      provider: null,
      workspaceLink: workspace,
      idleWorkspace: path.join(tmp, 'idle'),
      hostSavesDir: null,
      logicalWorkspace: '/home/student/workspace',
      home,
    });
    await session.prepareSession();
    let lastChange = null;
    const watcher = createFindPollingWatcher(session, (change) => {
      lastChange = change;
    }, { intervalMs: 40, maxDepth: 6, workspaceDir: workspace });
    await new Promise(resolve => setTimeout(resolve, 130));
    await fs.writeFile(path.join(workspace, 'a.c'), 'bbb\n');
    const deadline = Date.now() + 1500;
    while (!lastChange && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    watcher.stop();
    assert.ok(lastChange, 'content edit detected');
    assert.ok(lastChange.changed.includes('a.c'), `changed paths: ${JSON.stringify(lastChange)}`);
    assert.deepEqual(lastChange.added, []);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('FindPollingWatcher defaults to the unified 5s poll interval', () => {
  assert.equal(DEFAULT_FIND_POLL_INTERVAL_MS, 5000);
});

await test('diffWorkspaceSignatures reports added/removed paths and truncation', () => {
  const diff = diffWorkspaceSignatures(
    'f\ta.c\nd\tsrc\nf\tsrc/main.c\n',
    'd\tsrc\nf\tsrc/main.c\nf\tsrc/new.c\n'
  );
  assert.deepEqual(diff, { added: ['src/new.c'], removed: ['a.c'], changed: [], truncated: false });
  const typeChanged = diffWorkspaceSignatures('f\tfoo\n', 'd\tfoo\n');
  assert.deepEqual(typeChanged, { added: ['foo'], removed: ['foo'], changed: [], truncated: false });
  const contentChanged = diffWorkspaceSignatures('f\ta.c\thash-a\n', 'f\ta.c\thash-b\n');
  assert.deepEqual(contentChanged, { added: [], removed: [], changed: ['a.c'], truncated: false });
  const limited = diffWorkspaceSignatures(
    '',
    'f\ta\nf\tb\nf\tc\n',
    { maxPaths: 1 }
  );
  assert.deepEqual(limited, { added: ['a'], removed: [], changed: [], truncated: true });
  assert.deepEqual(diffWorkspaceSignatures('same', 'same'), { added: [], removed: [], changed: [], truncated: false });
});

await test('SaveService.loadStepState template inherit writes host save without activating workspace', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, workspaceService, files } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    assert.equal(loaded.inheritMode, 'template');
    assert.equal(loaded.hasOwnSave, true);
    assert.equal(loaded.workspace_active, false);
    assert.ok(loaded.files.some(file => file.name === 'hello.c'));
    assert.equal(loaded.ui.active_file, 'hello.c');
    assert.deepEqual(loaded.ui.open_files, ['hello.c']);
    assert.equal(files.size, 0);
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }), false);
    assert.equal(loaded.progress.current_step, HELLO_C.first);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService.saveStepState flushes dirty copy workspace then saves to host', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService, workspaceService, session } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }), true);
    await session.writeFiles([{ name: 'hello.c', content: 'changed\n' }], { clear: false });
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const saved = await saveService.saveStepState('c-debug-lab', HELLO_C.first);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const savedDisk = await fs.readFile(
      path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'),
      'utf8'
    );
    assert.equal(savedDisk, 'changed\n');
    assert.equal(saved.files.find(file => file.name === 'hello.c').content, 'changed\n');
    assert.ok(saved.files.find(file => file.name === 'hello.c').version.startsWith('sha256:'));
    assert.equal(workspaceService.needsHostPush({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
    }), false);
    const snapshotFiles = await saveService.listActiveStepFiles();
    assert.ok(snapshotFiles.files.some(file => file.name === 'hello.c'));
    const snapshotRead = await saveService.readActiveStepFile('/home/student/workspace/hello.c');
    assert.equal(snapshotRead.content, 'changed\n');
    assert.ok(snapshotRead.version.startsWith('sha256:'));
    const snapshotTree = await saveService.listActiveStepTree({ depth: 2 });
    assert.ok(snapshotTree.entries.some(entry => entry.name === 'hello.c' && entry.type === 'file'));
    const writesBefore = session.stats.writeFiles;
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(session.stats.writeFiles, writesBefore, 'unchanged host save must not rewrite the lab');
    assert.equal(workspaceService.needsHostPush({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
    }), false);
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'host-edit\n' },
    ], { overwrite: true });
    assert.equal(workspaceService.needsHostPush({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
    }), true);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(session.stats.writeFiles, writesBefore + 1, 'changed host save pushes to the lab');
    assert.equal(workspaceService.needsHostPush({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
    }), false);
    const remote = await session.readFiles();
    assert.equal(toFileBytes(remote.find(file => file.name === 'hello.c').content).toString('utf8'), 'host-edit\n');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('read-only step snapshot lists and reads templates without activating', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-snapshot-'));
  try {
    const { saveService, workspaceService, session, files } = createSaveService(tmp);
    await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    const locked = await saveService.loadStepState('c-debug-lab', HELLO_C.overlay);
    assert.equal(locked.editable, false);
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: locked.step }), false);
    assert.equal(files.size, 0, 'loading a locked step must not write into the remote workspace');
    const ls = await saveService.listActiveStepFiles();
    assert.ok(ls.files.length > 0);
    const tree = await saveService.listActiveStepTree({ depth: 2 });
    const read = await saveService.readActiveStepFile(`/home/student/workspace/${ls.files[0].name}`);
    assert.ok(read.version.startsWith('sha256:'));
    assert.ok(read.content.length > 0);
    assert.ok(tree.entries.length > 0);
    assert.equal(files.size, 0, 'snapshot reads must not activate the remote workspace');
    assert.equal(session.workspaceDir, '/home/student/workspace');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService rejects stale baseVersion and overwrite bypasses conflict check', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-conflict-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    const hello = loaded.files.find(file => file.name === 'hello.c');
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const dest = saveService.repository.saveDir(cfg, HELLO_C.first);
    await fs.writeFile(path.join(dest, 'hello.c'), 'external edit\n', 'utf8');
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [
        { name: 'hello.c', content: 'editor edit\n', baseVersion: hello.version },
      ]),
      (e) => e.code === 'file_conflict'
        && e.statusCode === 409
        && e.details.conflicts.length === 1
        && e.details.conflicts[0].name === 'hello.c'
        && e.details.conflicts[0].content === 'external edit\n'
    );
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [
        { name: 'hello.c', content: 'missing base version\n' },
      ]),
      e => e.code === 'file_conflict' && e.details.conflicts[0].name === 'hello.c'
    );
    const forced = await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'editor edit\n', baseVersion: hello.version },
    ], { overwrite: true });
    assert.equal(await fs.readFile(path.join(dest, 'hello.c'), 'utf8'), 'editor edit\n');
    assert.equal(forced.files.find(file => file.name === 'hello.c').content, 'editor edit\n');
    const checked = await saveService.checkStepFiles('c-debug-lab', HELLO_C.first, ['hello.c', 'missing.c']);
    assert.equal(checked.files[0].exists, true);
    assert.equal(checked.files[0].content, 'editor edit\n');
    assert.equal(checked.files[0].version, forced.files.find(file => file.name === 'hello.c').version);
    assert.equal(checked.files[1].exists, false);
    assert.equal(checked.files[1].version, null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('notebook parsing and workspace hashes ignore saved outputs and execution counts', () => {
  const doc = makeNotebookDoc({ executionCount: 3, outputs: [{ output_type: 'stream', name: 'stdout', text: 'a\n' }] });
  const parsed = parseNotebook(JSON.stringify(doc));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.notebook.cells.length, 2);
  assert.equal(parseNotebook('{bad').ok, false);
  assert.equal(parseNotebook(JSON.stringify({ nbformat: 3, cells: [] })).ok, false);
  assert.equal(parseNotebook(JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'weird' }] })).ok, false);

  const first = makeNotebookText();
  const second = makeNotebookText({
    outputs: [{
      output_type: 'execute_result',
      execution_count: 42,
      data: { 'text/plain': 'other' },
      metadata: {},
    }],
    executionCount: 42,
  });
  const hashA = hashWorkspaceFiles([
    { name: 'analysis.ipynb', type: 'file', content: first },
    { name: 'helper.py', type: 'file', content: 'x = 1\n' },
  ]);
  const hashB = hashWorkspaceFiles([
    { name: 'analysis.ipynb', type: 'file', content: second },
    { name: 'helper.py', type: 'file', content: 'x = 1\n' },
  ]);
  assert.equal(hashA, hashB);
  const sourceChanged = makeNotebookText({ source: 'print("changed")\n', executionCount: 42 });
  assert.notEqual(canonicalNotebookForHash(second), canonicalNotebookForHash(sourceChanged));
  assert.equal(canonicalNotebookForHash('{not json'), '{not json');
});

await test('PackageManifest validates notebook_file and ignores outputs in package digests', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-nb-digest-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'nb-digest');
    const nbA = makeNotebookText({
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'out-a\n' }],
      executionCount: 1,
    });
    await writeNotebookTutorial(dir, { id: 'nb-digest', notebookText: nbA });
    const digestA = await computePackageDigest(dir);
    const packageService = new PackageService({ tutorialsDir });
    const tutorial = await packageService.loadTutorial('nb-digest');
    assert.equal(tutorial.steps[0].notebook_file, 'analysis.ipynb');
    assert.equal(tutorial.steps[0].ui_panels.has.notebook, true);
    const nbFile = tutorial.steps[0].files.find(file => file.name === 'analysis.ipynb');
    assert.ok(nbFile);
    assert.equal(nbFile.language, 'json');

    const nbB = makeNotebookText({
      outputs: [{
        output_type: 'execute_result',
        execution_count: 8,
        data: { 'text/plain': 'different' },
        metadata: {},
      }],
      executionCount: 8,
    });
    await fs.writeFile(path.join(dir, 'steps', '01-notebook', 'files', 'analysis.ipynb'), nbB);
    const digestB = await computePackageDigest(dir);
    assert.equal(digestB, digestA);

    const archivePath = path.join(tmp, 'nb-digest.mlab');
    const archiveFiles = new Map();
    async function addDir(absRoot, rel = '') {
      const entries = await fs.readdir(path.join(absRoot, rel), { withFileTypes: true });
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await addDir(absRoot, childRel);
        else archiveFiles.set(childRel, await fs.readFile(path.join(absRoot, childRel)));
      }
    }
    await addDir(dir);
    await writeZipArchive(archivePath, archiveFiles);
    const inspected = await new MlabArchiveService().inspectArchive(archivePath);
    assert.equal(inspected.digest, digestB);

    const nbC = makeNotebookText({ source: 'print("changed")\n', executionCount: 8 });
    await fs.writeFile(path.join(dir, 'steps', '01-notebook', 'files', 'analysis.ipynb'), nbC);
    assert.notEqual(await computePackageDigest(dir), digestB);

    const badExtDir = path.join(tutorialsDir, 'nb-bad-ext');
    await writeNotebookTutorial(badExtDir, {
      id: 'nb-bad-ext',
      notebookFile: 'analysis.txt',
      notebookText: nbA,
    });
    await assert.rejects(
      () => new PackageService({ tutorialsDir }).loadTutorial('nb-bad-ext'),
      error => error.code === 'invalid_manifest' && error.statusCode === 400
    );

    const missingDir = path.join(tutorialsDir, 'nb-missing');
    await writeNotebookTutorial(missingDir, {
      id: 'nb-missing',
      notebookFile: 'missing.ipynb',
      notebookText: null,
    });
    await assert.rejects(
      () => new PackageService({ tutorialsDir }).loadTutorial('nb-missing'),
      error => error.code === 'invalid_manifest'
    );

    const badJsonDir = path.join(tutorialsDir, 'nb-bad-json');
    await writeNotebookTutorial(badJsonDir, {
      id: 'nb-bad-json',
      notebookText: '{not a notebook',
    });
    await assert.rejects(
      () => new PackageService({ tutorialsDir }).loadTutorial('nb-bad-json'),
      error => error.code === 'invalid_manifest'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService persists notebook files, versions and ignores outputs in test hashes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-nb-save-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'nb-save');
    const templateText = makeNotebookText({
      source: 'print("template")\n',
      executionCount: 1,
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'template\n' }],
    });
    const solutionText = makeNotebookText({
      source: 'print("solution")\n',
      executionCount: 4,
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'solution\n' }],
    });
    await writeNotebookTutorial(dir, {
      id: 'nb-save',
      notebookText: templateText,
      solutionText,
    });
    const { packageService, saveService } = createSaveService(tmp, [], tutorialsDir);
    const loaded = await saveService.loadStepState('nb-save', '01-notebook');
    const nbFile = loaded.files.find(file => file.name === 'analysis.ipynb');
    assert.ok(nbFile);
    assert.equal(nbFile.content, templateText);
    assert.ok(nbFile.version.startsWith('sha256:'));
    assert.equal(loaded.needs_edit, true);

    const editedText = makeNotebookText({
      source: 'print("edited")\n',
      executionCount: 2,
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'edited\n' }],
    });
    const saved = await saveService.saveStepState('nb-save', '01-notebook', [{
      name: 'analysis.ipynb',
      content: editedText,
      baseVersion: nbFile.version,
    }]);
    const savedNb = saved.files.find(file => file.name === 'analysis.ipynb');
    assert.equal(savedNb.content, editedText);
    assert.notEqual(savedNb.version, nbFile.version);
    await assert.rejects(
      () => saveService.saveStepState('nb-save', '01-notebook', [{
        name: 'analysis.ipynb',
        content: editedText,
        baseVersion: nbFile.version,
      }]),
      error => error.code === 'file_conflict'
    );
    const checked = await saveService.checkStepFiles('nb-save', '01-notebook', ['analysis.ipynb']);
    assert.equal(checked.files[0].content, editedText);
    assert.equal(checked.files[0].version, savedNb.version);

    const cfg = await packageService.loadTutorial('nb-save');
    const dest = saveService.repository.saveDir(cfg, '01-notebook');
    await saveService.recordTestResult('nb-save', '01-notebook', true);
    let metadata = await saveService.repository.readSaveMetadata(cfg);
    const hashA = metadata.test_hash['01-notebook'];
    assert.ok(hashA);
    const outputsChanged = makeNotebookText({
      source: 'print("edited")\n',
      executionCount: 99,
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'different output\n' }],
    });
    await fs.writeFile(path.join(dest, 'analysis.ipynb'), outputsChanged);
    await saveService.recordTestResult('nb-save', '01-notebook', true);
    metadata = await saveService.repository.readSaveMetadata(cfg);
    assert.equal(metadata.test_hash['01-notebook'], hashA);
    const sourceChanged = makeNotebookText({
      source: 'print("changed")\n',
      executionCount: 99,
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'different output\n' }],
    });
    await fs.writeFile(path.join(dest, 'analysis.ipynb'), sourceChanged);
    await saveService.recordTestResult('nb-save', '01-notebook', true);
    metadata = await saveService.repository.readSaveMetadata(cfg);
    assert.notEqual(metadata.test_hash['01-notebook'], hashA);

    const solution = await saveService.applySolution('nb-save', '01-notebook');
    assert.equal(solution.files.find(file => file.name === 'analysis.ipynb').content, solutionText);
    const reset = await saveService.resetStepState('nb-save', '01-notebook');
    assert.equal(reset.files.find(file => file.name === 'analysis.ipynb').content, templateText);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('copy strategy flushes dirty lab workspace to host save when switching steps', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-copy-switch-'));
  try {
    const { saveService, packageService, workspaceService, session } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await session.writeFiles([
      { name: 'hello.c', content: 'live-from-01\n' },
      { name: 'scratch.txt', content: 'keep-me\n' },
    ], { clear: true });
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await saveService.loadStepState('c-debug-lab', HELLO_C.debug);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const savedHello = await fs.readFile(
      path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'),
      'utf8'
    );
    const savedScratch = await fs.readFile(
      path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'scratch.txt'),
      'utf8'
    );
    assert.equal(savedHello, 'live-from-01\n');
    assert.equal(savedScratch, 'keep-me\n');
    assert.equal(workspaceService.isActiveFor({ tutorialId: 'c-debug-lab', stepId: HELLO_C.debug }), false);
    const beforeLive = await session.readFiles();
    assert.ok(beforeLive.some(file => file.name === 'scratch.txt'), 'switching steps stays lazy');

    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(saveService.activeStep?.stepId, HELLO_C.keep);
    await session.writeFiles([{ name: 'stale-remote.txt', content: 'old\n' }], { clear: false });
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.keep });
    const live = await session.readFiles();
    assert.ok(live.some(file => file.name === 'hello.c'), 'keep step lab tree should contain its files');
    assert.ok(!live.some(file => file.name === 'stale-remote.txt'), 'activation must replace the remote workspace');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('validateWorkspaceRelPath accepts nested paths and rejects escapes', () => {
  assert.equal(validateWorkspaceRelPath('src/foo.c'), 'src/foo.c');
  assert.throws(() => validateWorkspaceRelPath('../secret'), /Invalid/);
  assert.throws(() => validateWorkspaceRelPath('/abs'), /Invalid/);
  assert.throws(() => validateWorkspaceRelPath('a//b'), /Invalid/);
});

await test('HostWorkspace snapshot keeps nested files and empty dirs', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-hostws-'));
  try {
    const strategy = describeHostLocalStrategy({
      location: '/home/student/workspace',
      hostPath: tmp,
    });
    await writeHostWorkspaceFiles(strategy, [
      { name: 'src/main.c', content: 'int x;\n' },
      { name: 'notes', type: 'dir' },
    ]);
    const entries = await readHostWorkspaceFiles(strategy);
    assert.ok(entries.some(entry => entry.name === 'src' && entry.type === 'dir'));
    assert.ok(entries.some(entry => entry.name === 'src/main.c' && toFileBytes(entry.content).toString('utf8') === 'int x;\n'));
    assert.ok(entries.some(entry => entry.name === 'notes' && entry.type === 'dir'));
    assert.ok((await fs.stat(path.join(tmp, 'notes'))).isDirectory());
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService saves nested files, empty dirs, and step UI', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const saved = await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'int main(){return 0;}\n' },
      { name: 'src/util.h', content: '#pragma once\n' },
      { name: 'empty', type: 'dir' },
    ], {
      overwrite: true,
      ui: {
        open_files: ['hello.c', 'src/util.h'],
        active_file: 'src/util.h',
        panes: [{ type: 'preview', id: 'web' }],
      },
    });
    assert.deepEqual(saved.ui.open_files, ['hello.c', 'src/util.h']);
    assert.equal(saved.ui.active_file, 'src/util.h');
    assert.deepEqual(saved.ui.panes, [{ type: 'preview', id: 'web' }]);

    const dest = saveService.repository.saveDir(await packageService.loadTutorial('c-debug-lab'), HELLO_C.first);
    assert.equal(await fs.readFile(path.join(dest, 'src', 'util.h'), 'utf8'), '#pragma once\n');
    assert.ok((await fs.stat(path.join(dest, 'empty'))).isDirectory());

    const loaded = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.ok(loaded.files.some(file => file.name === 'src/util.h'));
    assert.ok(loaded.files.some(file => file.name === 'empty' && file.type === 'dir'));
    assert.deepEqual(loaded.ui.open_files, ['hello.c', 'src/util.h']);
    assert.equal(loaded.ui.active_file, 'src/util.h');
    assert.deepEqual(loaded.ui.panes, [{ type: 'preview', id: 'web' }]);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('development saves use stable dev namespace across digest changes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-dev-save-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    assert.equal(path.basename(saveService.repository.packageSaveRoot(cfg)), 'dev');
    assert.ok(saveService.repository.packageSaveRoot(cfg).endsWith(path.join('c-debug-lab', 'dev')));
    await saveService.recordStepVisit(cfg, HELLO_C.first);
    const changedCfg = { ...cfg, package_digest: `sha256:${'b'.repeat(64)}` };
    assert.equal(saveService.repository.packageSaveRoot(changedCfg), saveService.repository.packageSaveRoot(cfg));
    const versionChangedCfg = { ...cfg, version: '9.9.9' };
    assert.equal(saveService.repository.packageSaveRoot(versionChangedCfg), saveService.repository.packageSaveRoot(cfg));
    const metadata = await saveService.repository.readSaveMetadata(changedCfg);
    assert.equal(metadata.current_step, HELLO_C.first);
    const installedCfg = { ...cfg, source_type: 'installed' };
    assert.ok(path.basename(saveService.repository.packageSaveRoot(installedCfg)).startsWith('sha256-'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('development save migrates newest legacy dev and digest saves without deleting them', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-dev-migrate-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const base = path.join(tmp, 'state', 'saves', 'c-debug-lab', '2.0.0');
    const oldRoot = path.join(base, `sha256-${'1'.repeat(64)}`);
    const newRoot = path.join(base, `sha256-${'2'.repeat(64)}`);
    const versionedDevRoot = path.join(tmp, 'state', 'saves', 'c-debug-lab', '1.0.0', 'dev');
    await fs.mkdir(path.join(oldRoot, 'steps', HELLO_C.first, 'files'), { recursive: true });
    await fs.mkdir(path.join(newRoot, 'steps', HELLO_C.first, 'files'), { recursive: true });
    await fs.mkdir(path.join(versionedDevRoot, 'steps', HELLO_C.first, 'files'), { recursive: true });
    await fs.writeFile(path.join(oldRoot, 'save.json'), JSON.stringify({
      package: { id: 'c-debug-lab', version: '2.0.0', digest: `sha256:${'1'.repeat(64)}` },
      current_step: HELLO_C.debug,
      visited: [HELLO_C.debug],
      test_passed: {},
      updated_at: '2026-01-01T00:00:00Z',
    }, null, 2));
    await fs.writeFile(path.join(newRoot, 'save.json'), JSON.stringify({
      package: { id: 'c-debug-lab', version: '2.0.0', digest: `sha256:${'2'.repeat(64)}` },
      current_step: HELLO_C.first,
      visited: [HELLO_C.first],
      test_passed: {},
      updated_at: '2026-02-01T00:00:00Z',
    }, null, 2));
    await fs.writeFile(path.join(newRoot, 'steps', HELLO_C.first, 'files', 'hello.c'), 'latest\n');
    await fs.writeFile(path.join(versionedDevRoot, 'save.json'), JSON.stringify({
      package: { id: 'c-debug-lab', version: '1.0.0', digest: `sha256:${'3'.repeat(64)}` },
      current_step: HELLO_C.debug,
      visited: [HELLO_C.debug],
      test_passed: {},
      updated_at: '2026-03-01T00:00:00Z',
    }, null, 2));
    await fs.writeFile(path.join(versionedDevRoot, 'steps', HELLO_C.first, 'files', 'hello.c'), 'versioned\n');

    const progress = await saveService.getProgress(cfg);
    assert.equal(progress.current_step, HELLO_C.debug);
    const devRoot = saveService.repository.packageSaveRoot(cfg);
    assert.equal(await fs.readFile(path.join(devRoot, 'steps', HELLO_C.first, 'files', 'hello.c'), 'utf8'), 'versioned\n');
    assert.ok((await fs.stat(oldRoot)).isDirectory());
    assert.ok((await fs.stat(newRoot)).isDirectory());
    assert.ok((await fs.stat(versionedDevRoot)).isDirectory());
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive import falls back to development save when digest changed', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-dev-import-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const imported = await saveService.applySaveBundle({
      metadata: {
        package: {
          id: 'c-debug-lab',
          version: '1.0.0',
          digest: `sha256:${'f'.repeat(64)}`,
        },
        current_step: HELLO_C.first,
        visited: [HELLO_C.first],
        test_passed: {},
      },
      files: new Map([
        [`steps/${HELLO_C.first}/files/hello.c`, Buffer.from('from-archive\n')],
      ]),
    });
    assert.equal(imported.source_key, 'c-debug-lab');
    assert.equal(imported.digest_mismatch, true);
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'), 'utf8'),
      'from-archive\n'
    );
    const metadata = JSON.parse(await fs.readFile(saveService.repository.saveMetadataPath(cfg), 'utf8'));
    assert.equal(metadata.package.digest, cfg.package_digest);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive import failure leaves the existing save intact', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-import-atomic-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const metadata = {
      package: { id: 'c-debug-lab', version: '1.0.0', digest: `sha256:${'f'.repeat(64)}` },
      current_step: HELLO_C.first,
      visited: [HELLO_C.first],
      test_passed: {},
    };
    await saveService.applySaveBundle({
      metadata,
      files: new Map([[`steps/${HELLO_C.first}/files/hello.c`, Buffer.from('keep\n')]]),
    });
    await assert.rejects(
      () => saveService.applySaveBundle({
        metadata,
        files: new Map([
          [`steps/${HELLO_C.first}/files/hello.c`, Buffer.from('broken\n')],
          [`steps/${HELLO_C.first}/ui.json`, Buffer.from('{bad')],
        ]),
      }),
      error => error.code === 'invalid_save_ui'
    );
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'), 'utf8'),
      'keep\n'
    );
    const leftovers = (await fs.readdir(path.dirname(saveService.repository.packageSaveRoot(cfg))))
      .filter(name => name.includes('.import'));
    assert.deepEqual(leftovers, []);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive import invalidates a dirty lab workspace instead of flushing it over imported files', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-import-invalidate-'));
  try {
    const { saveService, packageService, session } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
    });
    await session.writeFiles([{ name: 'hello.c', content: 'stale-lab\n' }]);
    assert.equal(await saveService.markLabDirty({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
    }), true);
    const bundle = {
      metadata: {
        package: { id: 'c-debug-lab', version: '1.0.0', digest: `sha256:${'f'.repeat(64)}` },
        current_step: HELLO_C.first,
        visited: [HELLO_C.first],
        test_passed: {},
        editable: { [HELLO_C.first]: true },
        entered_editable: { [HELLO_C.first]: true },
        archive_built: { [HELLO_C.first]: true },
      },
      files: new Map([[`steps/${HELLO_C.first}/files/hello.c`, Buffer.from('imported\n')]]),
    };
    saveService.beginCommand({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
      token: 'running-command',
    });
    await assert.rejects(
      () => saveService.applySaveBundle(bundle),
      error => error.code === 'command_busy'
    );
    saveService.finishCommand('running-command');
    saveService.beginNotebook({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
      token: 'running-notebook',
    });
    await assert.rejects(
      () => saveService.applySaveBundle(bundle),
      error => error.code === 'command_busy' && /notebook/.test(error.message)
    );
    saveService.finishNotebook('running-notebook');

    const imported = await saveService.applySaveBundle(bundle);
    assert.equal(imported.source_key, 'c-debug-lab');
    assert.equal(saveService.activeStep, null);
    const readsBefore = session.stats.readFiles;
    const reloaded = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(session.stats.readFiles, readsBefore, 'step load must not flush the stale lab workspace');
    assert.equal(reloaded.files.find(file => file.name === 'hello.c')?.content, 'imported\n');
    const cfg = await packageService.loadTutorial('c-debug-lab');
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'), 'utf8'),
      'imported\n'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Save archive roundtrip keeps nested files, empty dirs, and ui.json', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const archiveService = new MlabSaveArchiveService({ saveService });
    await openHelloCFirst(saveService);
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'int main(){return 0;}\n' },
      { name: 'src/util.h', content: '#pragma once\n' },
      { name: 'empty', type: 'dir' },
    ], {
      overwrite: true,
      ui: { open_files: ['src/util.h'], active_file: 'src/util.h' },
    });

    const exportPath = path.join(tmp, 'nested.mlab-save');
    await archiveService.exportArchive('c-debug-lab', exportPath);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    await fs.rm(saveService.repository.packageSaveRoot(cfg), { recursive: true, force: true });
    const imported = await archiveService.importArchive(exportPath);
    assert.deepEqual(imported.steps, [HELLO_C.first]);

    const dest = saveService.repository.saveDir(cfg, HELLO_C.first);
    assert.equal(await fs.readFile(path.join(dest, 'src', 'util.h'), 'utf8'), '#pragma once\n');
    assert.ok((await fs.stat(path.join(dest, 'empty'))).isDirectory());
    const ui = JSON.parse(await fs.readFile(saveService.repository.stepUiPath(cfg, HELLO_C.first), 'utf8'));
    assert.deepEqual(ui.open_files, ['src/util.h']);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('archive reader rejects oversized host archives before parsing them', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-archive-size-'));
  try {
    const archivePath = path.join(tmp, 'oversized.mlab-save');
    const handle = await fs.open(archivePath, 'w');
    try {
      await handle.truncate(64 * 1024 * 1024 + 1);
    } finally {
      await handle.close();
    }
    const archiveService = new MlabSaveArchiveService({ saveService: {} });
    await assert.rejects(
      () => archiveService.importArchive(archivePath),
      error => error.code === 'upload_too_large' && error.statusCode === 413
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService.applySaveBundle rejects unknown package identity', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    await assert.rejects(
      () => saveService.applySaveBundle({
        metadata: {
          package: {
            id: 'ghost-lab',
            version: '1.0.0',
            digest: `sha256:${'f'.repeat(64)}`,
          },
          current_step: '01-first-program',
          visited: ['01-first-program'],
          test_passed: {},
        },
        files: new Map(),
      }),
      (error) => error.code === 'package_missing' && error.statusCode === 404
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

console.log('\n--- frontend progress.js (pure helpers) ---');
await test('normalizeProgress: null/undefined → empty shape', () => {
  const p = normalizeProgress(null);
  assert.deepEqual(p, {
    current_step: null,
    visited: [],
    test_passed: {},
    test_hash: {},
    completed: {},
    editable: {},
    entered_editable: {},
    archive_built: {},
    updated_at: null,
    revision: 0,
  });
  assert.deepEqual(normalizeProgress(undefined), p);
});
await test('step state machine: applyStepEvent tracks visit, unlock, test, reset, solution', () => {
  let state = normalizeProgress(null);
  state = applyStepEvent(state, { type: STEP_EVENT.VISIT, stepId: 's1' });
  state = applyStepEvent(state, { type: STEP_EVENT.UNLOCK, stepId: 's1' });
  state = applyStepEvent(state, { type: STEP_EVENT.TEST_RESULT, stepId: 's1', passed: true, hash: 'sha256:a' });
  assert.equal(state.current_step, 's1');
  assert.deepEqual(state.visited, ['s1']);
  assert.equal(state.editable.s1, true);
  assert.equal(state.test_passed.s1, true);
  assert.equal(state.test_hash.s1, 'sha256:a');
  state = applyStepEvent(state, { type: STEP_EVENT.RESET, stepId: 's1' });
  assert.equal(state.test_passed.s1, undefined);
  assert.equal(state.test_hash.s1, undefined);
  assert.equal(state.archive_built.s1, true);
  state = applyStepEvent(state, { type: STEP_EVENT.TEST_RESULT, stepId: 's1', passed: true, hash: 'sha256:b' });
  state = applyStepEvent(state, { type: STEP_EVENT.SOLUTION, stepId: 's1' });
  assert.equal(state.test_passed.s1, undefined);
  assert.equal(state.editable.s1, true);
});
await test('step state machine: derived editability and command gating', () => {
  const steps = [{ id: 's0', needs_edit: true }, { id: 's1', needs_edit: false }, { id: 's2' }];
  const metadata = normalizeProgress(null);
  assert.equal(deriveStepEditable(steps[0], 0, metadata, false), true);
  assert.equal(deriveStepEditable(steps[1], 1, metadata, true), false);
  assert.equal(deriveStepEditable(steps[2], 2, metadata, false), false);
  assert.equal(deriveStepEditable(steps[2], 2, metadata, true), true);
  const lecture = normalizeStepAccess({ needs_edit: false, editable: false });
  const exercise = normalizeStepAccess({ editable: false, commands_allowed: false });
  const editable = normalizeStepAccess({ editable: true, commands_allowed: true });
  const base = { step: steps[2], steps, currentStepIndex: 2, progress: { completed: { s0: true, s1: true } } };
  assert.equal(canRunStepCommands({ ...base, access: exercise }), false);
  assert.equal(canRunStepCommands({ ...base, access: editable }), true);
  assert.equal(canRunStepCommands({ ...base, progress: { completed: { s0: true } }, access: editable }), false);
  assert.equal(commandButtonEnabled('preview', { ...base, step: steps[1], access: lecture, currentStepIndex: 1, progress: { completed: {} } }), true);
  assert.equal(commandButtonEnabled('run', { ...base, step: steps[1], access: lecture, currentStepIndex: 1, progress: { completed: {} } }), false);
  assert.equal(shellInputAllowed({ ...base, step: steps[1], access: lecture, currentStepIndex: 1, progress: { completed: {} } }), false);
  assert.equal(commandButtonEnabled('interrupt', { commandBusy: true, access: editable }), true);
  assert.equal(commandButtonEnabled('run', { commandBusy: true, access: editable }), false);
});
await test('isNewerProgress rejects stale revisions but accepts equal or newer ones', () => {
  assert.equal(isNewerProgress({ revision: 5 }, { revision: 4 }), false);
  assert.equal(isNewerProgress({ revision: 5 }, { revision: 5 }), true);
  assert.equal(isNewerProgress({ revision: 5 }, { revision: 6 }), true);
  assert.equal(isNewerProgress({ revision: 0 }, { revision: 0 }), true);
  assert.equal(isNewerProgress({ revision: 5 }, { revision: 0 }), true);
});
await test('normalizeProgress: shallow-copies visited & test_passed', () => {
  const src = { current_step: 's2', visited: ['s1'], test_passed: { s1: true }, updated_at: 123 };
  const p = normalizeProgress(src);
  assert.equal(p.current_step, 's2');
  assert.equal(p.updated_at, 123);
  assert.deepEqual(p.visited, ['s1']);
  assert.deepEqual(p.test_passed, { s1: true });
  // mutation of source must not leak into normalized copy
  src.visited.push('s2');
  src.test_passed.s2 = false;
  assert.deepEqual(p.visited, ['s1']);
  assert.deepEqual(p.test_passed, { s1: true });
});
await test('normalizeProgress: tolerates malformed fields', () => {
  const p = normalizeProgress({ visited: 'not-an-array', test_passed: 42 });
  assert.deepEqual(p.visited, []);
  assert.deepEqual(p.test_passed, {});
});
await test('stepIndexFromId: returns index or -1', () => {
  const tut = { steps: [{ id: 's1' }, { id: 's2' }, { id: 's3' }] };
  assert.equal(stepIndexFromId(tut, 's2'), 1);
  assert.equal(stepIndexFromId(tut, 'missing'), -1);
  assert.equal(stepIndexFromId(tut, ''), -1);
  assert.equal(stepIndexFromId(null, 's1'), -1);
  assert.equal(stepIndexFromId({ steps: [] }, 's1'), -1);
});
await test('visibleStepWindow keeps a five-dot neighborhood', () => {
  assert.deepEqual(visibleStepWindow(3, 0), { start: 0, end: 3, lead: false, trail: false });
  assert.deepEqual(visibleStepWindow(9, 0), { start: 0, end: 5, lead: false, trail: true });
  assert.deepEqual(visibleStepWindow(9, 4), { start: 2, end: 7, lead: true, trail: true });
  assert.deepEqual(visibleStepWindow(9, 8), { start: 4, end: 9, lead: true, trail: false });
});
await test('stepDotSlots pads short tutorials inside the fixed window', () => {
  assert.deepEqual(stepDotSlots(3, 1).slots, [null, 0, 1, 2, null]);
  assert.deepEqual(stepDotSlots(9, 0).slots, [0, 1, 2, 3, 4]);
});
await test('progress summary separates current marker from status and labels blocked prerequisites', () => {
  const tutorial = {
    title: 'Demo',
    steps: [
      { id: 's1', title: 'Lecture', needs_edit: false },
      { id: 's2', title: 'Done', needs_edit: true },
      { id: 's3', title: 'Doing', needs_edit: true },
      { id: 's4', title: 'Blocked', needs_edit: true },
      { id: 's5', title: 'Todo', needs_edit: true },
      { id: 's6', title: 'Visited', needs_edit: true },
    ],
  };
  const progress = {
    completed: { s1: true, s2: true, s4: true },
    visited: ['s1', 's2', 's3', 's4', 's6'],
    editable: { s2: true, s3: true, s4: true },
    entered_editable: { s2: true, s3: true },
  };
  const html = renderProgressSummary(tutorial, progress, 1);
  assert.ok(html.includes('2 / 6 个步骤已完成'));
  assert.ok(html.includes('title="本步骤已完成，但前面的步骤未完成，暂不可编辑和运行"'));
  const rows = [...html.matchAll(/<button type="button" class="save-progress-step ([^"]+)" data-step-index="(\d+)"([^>]*)>([\s\S]*?)<\/button>/g)].map(match => {
    const body = match[4];
    return {
      className: match[1],
      index: match[2],
      attrs: match[3],
      title: body.match(/class="save-progress-step-title">([^<]*)</)?.[1] || '',
      status: body.match(/class="save-progress-step-status">([^<]*)</)?.[1] || '',
      current: body.match(/class="save-progress-step-current">([^<]*)</)?.[1] || '',
    };
  });
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map(row => row.index), ['0', '1', '2', '3', '4', '5']);
  assert.deepEqual(rows.map(row => row.status), ['已完成', '已完成', '进行中', '已重锁', '未开始', '已查看']);
  assert.deepEqual(rows.map(row => row.current), ['', '当前步骤', '', '', '', '']);
  assert.equal(rows.filter(row => row.attrs.includes('aria-current="step"')).length, 1);
  assert.ok(rows[1].className.includes('done') && rows[1].className.includes('current'));
  assert.ok(rows[1].attrs.includes('aria-current="step"'));
  assert.ok(rows[2].className.includes('doing') && !rows[2].className.includes('current'));
  assert.ok(rows[3].className.includes('blocked'));
  const visitedNotEntered = { ...progress, entered_editable: { s2: true } };
  const visitedNotEnteredHtml = renderProgressSummary(tutorial, visitedNotEntered, 1);
  const visitedNotEnteredStatuses = [...visitedNotEnteredHtml.matchAll(/save-progress-step-status">([^<]*)</g)]
    .map(match => match[1]);
  assert.deepEqual(visitedNotEnteredStatuses, ['已完成', '已完成', '已查看', '已重锁', '未开始', '已查看']);
  const unvisited = {
    ...progress,
    visited: ['s1', 's2', 's4', 's6'],
    entered_editable: { s2: true },
  };
  const unvisitedHtml = renderProgressSummary(tutorial, unvisited, 1);
  const unvisitedStatuses = [...unvisitedHtml.matchAll(/save-progress-step-status">([^<]*)</g)]
    .map(match => match[1]);
  assert.deepEqual(unvisitedStatuses, ['已完成', '已完成', '未开始', '已重锁', '未开始', '已查看']);
  const activeHtml = renderProgressSummary(tutorial, progress, 2);
  const activeRows = [...activeHtml.matchAll(/<button type="button" class="save-progress-step ([^"]+)" data-step-index="(\d+)"[^>]*>([\s\S]*?)<\/button>/g)]
    .map(match => ({
      className: match[1],
      status: match[3].match(/class="save-progress-step-status">([^<]*)</)?.[1] || '',
      current: match[3].match(/class="save-progress-step-current">([^<]*)</)?.[1] || '',
    }));
  assert.equal(activeRows[2].status, '进行中');
  assert.equal(activeRows[2].current, '当前步骤');
  assert.ok(activeRows[2].className.includes('doing') && activeRows[2].className.includes('current'));
  const statuses = computeStepStatuses(tutorial, progress, 1);
  assert.deepEqual(statuses.map(item => item.status), ['done', 'done', 'doing', 'blocked', 'todo', 'visited']);
  assert.deepEqual(statuses.map(item => item.countedDone), [true, true, false, false, false, false]);
  assert.equal(statuses[3].hintKey, 'progress.blockedDoneHint');
  assert.equal(statuses[1].className, 'done current');
});

console.log('\n--- frontend content-renderer.js (pure helpers) ---');
await test('rewriteAssetHref: package-relative images become asset API URLs', () => {
  const ctx = { sourceKey: 'c-debug-lab', stepId: '01-first-program' };
  assert.equal(
    rewriteAssetHref('assets/dot.png', ctx),
    '/api/tutorials/c-debug-lab/assets?path=assets%2Fdot.png&step=01-first-program'
  );
  assert.equal(
    rewriteAssetHref('../../assets/dot.png', ctx),
    '/api/tutorials/c-debug-lab/assets?path=..%2F..%2Fassets%2Fdot.png&step=01-first-program'
  );
  assert.equal(rewriteAssetHref('https://evil.example/x.png', ctx), null);
  assert.equal(rewriteAssetHref('javascript:alert(1)', ctx), null);
  assert.equal(rewriteAssetHref('//cdn.example/x.png', ctx), null);
  assert.match(rewriteAssetHref('data:image/png;base64,aaa', ctx), /^data:image\/png;base64,/);
  assert.equal(rewriteAssetHref('data:text/html,<h1>x</h1>', ctx), null);
});
await test('rewriteLinkHref: keep http(s)/mailto/hash, drop relative files', () => {
  assert.equal(rewriteLinkHref('#section'), '#section');
  assert.equal(rewriteLinkHref('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(rewriteLinkHref('mailto:a@b.c'), 'mailto:a@b.c');
  assert.equal(rewriteLinkHref('assets/notes.md'), null);
  assert.equal(rewriteLinkHref('javascript:alert(1)'), null);
});
await test('isCommandLang: bash-family fences are commands', () => {
  assert.equal(isCommandLang('bash'), true);
  assert.equal(isCommandLang('console'), true);
  assert.equal(isCommandLang('c'), false);
  assert.equal(isCommandLang(''), false);
});
await test('injectPreviewBase keeps relative preview resources on the preview API', async () => {
  const {
    previewEntryUrl,
    injectPreviewBase,
    injectPreviewBaseForStep,
  } = await import('../client/js/preview-controller.js');
  assert.equal(
    previewEntryUrl('preview key', '01-preview'),
    '/api/tutorials/preview%20key/preview/01-preview/index.html'
  );
  const html = '<!doctype html><html><head><link href="style.css"></head><body></body></html>';
  const withBase = injectPreviewBase(html, '/api/tutorials/lab/preview/01-preview/');
  assert.ok(withBase.includes('<head><base href="/api/tutorials/lab/preview/01-preview/"><link href="style.css">'));
  assert.ok(withBase.includes('<link href="style.css">'));
  assert.ok(injectPreviewBase('<p>fragment</p>', '/x/').startsWith('<base href="/x/">'));
  const step = { id: '01-preview', has_static_preview: true };
  assert.ok(injectPreviewBaseForStep(html, 'lab', step).includes('<base href="/api/tutorials/lab/preview/01-preview/">'));
  assert.equal(injectPreviewBaseForStep(html, 'lab', { id: '01-plain' }), html);
  const authoredBase = '<html><head><base href="/custom/"></head></html>';
  assert.equal(injectPreviewBaseForStep(authoredBase, 'lab', step), authoredBase);
});

await test('stepPreviewSource prefers preview command and falls back to static preview', async () => {
  const { stepPreviewSource } = await import('../client/js/state.js');
  assert.equal(stepPreviewSource({ commands: [{ type: 'preview', available: true }] }), 'command');
  assert.equal(stepPreviewSource({ commands: [{ type: 'preview', available: false }], has_static_preview: true }), 'static');
  assert.equal(stepPreviewSource({ has_static_preview: true }), 'static');
  assert.equal(stepPreviewSource({ has_static_preview: false, commands: [] }), null);
});

await test('SaveService keeps later steps read-only until earlier ones complete', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const first = await openHelloCFirst(saveService);
    assert.equal(first.editable, true);
    assert.equal(first.commands_allowed, true);
    assert.equal(first.hasOwnSave, true);
    const later = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(later.editable, false);
    assert.equal(later.commands_allowed, false);
    assert.equal(later.hasOwnSave, false);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    await assert.rejects(() => fs.access(saveService.repository.saveDir(cfg, HELLO_C.keep)), (e) => e.code === 'ENOENT');
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.keep, [{ name: 'hello.c', content: 'nope\n' }]),
      (e) => e.code === 'not_editable'
    );
    await assert.rejects(
      async () => saveService.assertStepCommand('c-debug-lab', HELLO_C.keep, { requireEditable: true }),
      (e) => e.code === 'not_editable'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('read-only steps only allow lecture preview commands', async () => {
  const lecture = { needs_edit: false };
  const exercise = {};
  assert.equal(stepAllowsReadOnlyCommand(lecture, 'preview'), true);
  assert.equal(stepAllowsReadOnlyCommand(lecture, 'run'), false);
  assert.equal(stepAllowsReadOnlyCommand(lecture, 'test'), false);
  assert.equal(stepAllowsReadOnlyCommand(exercise, 'preview'), false);
  assert.equal(stepAllowsReadOnlyCommand(exercise, 'run'), false);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    const loaded = await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    assert.equal(loaded.editable, false);
    assert.equal(loaded.needs_edit, false);
    saveService.assertStepCommand('c-debug-lab', HELLO_C.lecture, { requireEditable: false });
    await assert.rejects(
      async () => saveService.assertStepCommand('c-debug-lab', HELLO_C.lecture, { requireEditable: true }),
      (e) => e.code === 'not_editable'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService unlocks previous_save after a passing test', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const later = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(later.editable, true);
    assert.equal(later.commands_allowed, true);
    assert.equal(later.hasOwnSave, true);
    assert.equal(later.inheritMode, 'previous_save');
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const names = await fs.readdir(saveService.repository.saveDir(cfg, HELLO_C.keep));
    assert.ok(names.includes('hello.c'));
    assert.ok(!names.includes('buggy.c'));
    const firstHello = await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.first), 'hello.c'), 'utf8');
    const keepHello = await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.keep), 'hello.c'), 'utf8');
    assert.equal(keepHello, firstHello);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('visited blocked step stays visited after unlock until entered editable', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const peek = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(peek.editable, false);
    assert.equal(peek.progress.entered_editable?.[HELLO_C.keep], undefined);
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const unlocked = await saveService.getProgress(cfg);
    assert.equal(unlocked.editable[HELLO_C.keep], true);
    assert.equal(unlocked.entered_editable?.[HELLO_C.keep], undefined);
    const entered = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(entered.editable, true);
    assert.equal(entered.progress.entered_editable?.[HELLO_C.keep], true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('failing a test does not unlock the next step', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, false);
    const later = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(later.editable, false);
    assert.equal(later.commands_allowed, false);
    assert.equal(later.hasOwnSave, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('sticky editable does not keep later-step commands enabled', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const unlocked = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(unlocked.editable, true);
    assert.equal(unlocked.commands_allowed, true);
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, false);
    const keep = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(keep.editable, true);
    assert.equal(keep.hasOwnSave, true);
    assert.equal(keep.commands_allowed, false);
    await assert.rejects(
      async () => saveService.assertStepCommand('c-debug-lab', HELLO_C.keep, { requireEditable: true }),
      (e) => e.code === 'not_editable'
    );
    await assert.rejects(
      async () => saveService.assertShellInput('c-debug-lab', HELLO_C.keep),
      (e) => e.code === 'not_editable'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('previous_save waits for a completed previous step before freezing the archive', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const peek = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(peek.hasOwnSave, false);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const mine = '#include <stdio.h>\nint main(void) { puts("mine"); return 0; }\n';
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: mine }], { overwrite: true });
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const later = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    const hello = later.files.find(file => file.name === 'hello.c');
    assert.equal(hello?.content, mine);
    assert.equal(
      await fs.readFile(path.join(saveService.repository.saveDir(cfg, HELLO_C.keep), 'hello.c'), 'utf8'),
      mine
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('previous_save rebuilds a premature archive after the previous test passes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const keepDir = saveService.repository.saveDir(cfg, HELLO_C.keep);
    await fs.mkdir(keepDir, { recursive: true });
    await fs.writeFile(path.join(keepDir, 'hello.c'), 'OLD PREVIEW COPY\n');
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const mine = '#include <stdio.h>\nint main(void) { puts("after-test"); return 0; }\n';
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: mine }], { overwrite: true });
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const later = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    const hello = later.files.find(file => file.name === 'hello.c');
    assert.equal(hello?.content, mine);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('existing template archive is not rebuilt just because archive_built is missing', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const mine = '#include <stdio.h>\nint main(void) { puts("keep-edits"); return 0; }\n';
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: mine }], { overwrite: true });
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const metaPath = saveService.repository.saveMetadataPath(cfg);
    const metadata = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    delete metadata.archive_built;
    await fs.writeFile(metaPath, JSON.stringify(metadata, null, 2) + '\n');
    const loaded = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const hello = loaded.files.find(file => file.name === 'hello.c');
    assert.equal(hello?.content, mine);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService completes a lecture on eligible enter without an archive', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const loaded = await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    assert.equal(loaded.needs_edit, false);
    assert.equal(loaded.editable, false);
    assert.equal(loaded.commands_allowed, true);
    assert.equal(loaded.complete, true);
    assert.equal(loaded.hasOwnSave, false);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    await assert.rejects(() => fs.access(saveService.repository.saveDir(cfg, HELLO_C.lecture)), (e) => e.code === 'ENOENT');
    const second = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(second.editable, true);
    assert.equal(second.hasOwnSave, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService overlay_template keeps the chain archive and adds new files', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const loaded = await completeHelloCThrough(saveService, HELLO_C.overlay);
    assert.equal(loaded.inheritMode, 'overlay_template');
    assert.equal(loaded.editable, true);
    const names = loaded.files.filter(file => file.type === 'file').map(file => file.name);
    assert.ok(names.includes('hello.c'));
    assert.ok(names.includes('greet.c'));
    assert.ok(names.includes('include/greet.h'));
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const saved = await fs.readdir(saveService.repository.saveDir(cfg, HELLO_C.overlay));
    assert.ok(saved.includes('hello.c'));
    assert.ok(saved.includes('greet.c'));
    assert.ok(saved.includes('include'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('python-data-lab overlay_template keeps inherited files and adds report.py', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const lecture = await saveService.loadStepState('python-data-lab', '01-lab-intro');
    assert.equal(lecture.editable, false);
    assert.equal(lecture.needs_edit, false);
    const step2 = await saveService.loadStepState('python-data-lab', '02-load-scores');
    assert.equal(step2.editable, true);
    await saveService.recordTestResult('python-data-lab', '02-load-scores', true);
    const cfg = await packageService.loadTutorial('python-data-lab');
    const pipeline = cfg.steps.find(step => step.id === '01-lab-intro');
    assert.equal(pipeline.has_static_preview, true);
    assert.equal(pipeline.commands.some(command => command.type === 'preview'), false);
    const envs = await packageService.resolvePreviewAsset('python-data-lab', '01-lab-intro', 'envs.json');
    assert.match(envs.contentType, /^application\/json/);
    const reportStep = cfg.steps.find(step => step.id === '03-report-preview');
    assert.equal(reportStep.inherit_mode, 'overlay_template');
    assert.equal(reportStep.chain, 'py-chart');
    const templateReport = reportStep.files.find(file => file.name === 'report.py');
    assert.ok(toFileBytes(templateReport.content).toString('utf8').includes('TODO'));
    const unlocked = await saveService.loadStepState('python-data-lab', '03-report-preview');
    assert.equal(unlocked.editable, true);
    const names = unlocked.files.filter(file => file.type === 'file').map(file => file.name);
    for (const name of ['report.py', 'scores.py', 'data/scores.csv']) {
      assert.ok(names.includes(name), `missing ${name}`);
    }
    const report = unlocked.files.find(file => file.name === 'report.py');
    assert.ok(report.content.includes('TODO'), 'template report.py should remain the new-file template');
    const scores = unlocked.files.find(file => file.name === 'scores.py');
    assert.ok(scores.content.includes('CSV_PATH'), 'inherited scores.py should be kept');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService chain skips lectures and independent exercises', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-smoke-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const lecture = await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    assert.equal(lecture.complete, true);
    await assert.rejects(() => fs.access(saveService.repository.saveDir(cfg, HELLO_C.lecture)), (e) => e.code === 'ENOENT');
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.keep, true);
    await saveService.loadStepState('c-debug-lab', HELLO_C.overlay);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.overlay, true);
    const debug = await saveService.loadStepState('c-debug-lab', HELLO_C.debug);
    assert.equal(debug.editable, true);
    const debugNames = debug.files.filter(file => file.type === 'file').map(file => file.name);
    assert.deepEqual(debugNames, ['buggy.c']);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.debug, true);
    const check = await saveService.loadStepState('c-debug-lab', HELLO_C.check);
    assert.equal(check.editable, true);
    const checkNames = check.files.filter(file => file.type === 'file').map(file => file.name);
    assert.deepEqual(checkNames, ['validate.c']);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService.clearTutorialProgress removes dev saves including legacy digest archives', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-clear-progress-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    const keep = await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    assert.equal(keep.editable, true);
    const cfg = await packageService.loadTutorial('c-debug-lab');
    const saveRoot = saveService.repository.packageSaveRoot(cfg);
    const legacyRoot = path.join(path.dirname(saveRoot), cfg.version || '0.0.0', `sha256-${'a'.repeat(64)}`);
    await fs.mkdir(path.join(legacyRoot, 'steps', '01'), { recursive: true });
    await fs.writeFile(path.join(legacyRoot, 'save.json'), '{"current_step":"01-compile-demo"}\n');

    saveService.beginCommand({
      tutorial: 'c-debug-lab',
      step: HELLO_C.keep,
      generation: keep.generation,
      token: 'clear-busy',
    });
    await assert.rejects(
      () => saveService.clearTutorialProgress('c-debug-lab'),
      error => error.code === 'command_busy' && error.statusCode === 409
    );
    saveService.finishCommand('clear-busy');

    const result = await saveService.clearTutorialProgress('c-debug-lab');
    assert.equal(result.cleared, true);
    assert.equal(result.tutorial, 'c-debug-lab');
    assert.equal(result.progress.current_step, null);
    assert.deepEqual(result.progress.visited, []);
    assert.equal(saveService.activeStep, null);
    await assert.rejects(() => fs.access(saveRoot), error => error.code === 'ENOENT');
    await assert.rejects(() => fs.access(legacyRoot), error => error.code === 'ENOENT');

    await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    const fresh = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(fresh.editable, true);
    assert.equal(fresh.complete, false);
    assert.equal(fresh.hasOwnSave, true);
    const detailAfter = await saveService.getProgress(await packageService.loadTutorial('c-debug-lab'));
    assert.equal(detailAfter.current_step, HELLO_C.first);
    assert.equal(detailAfter.completed[HELLO_C.first], undefined);
    assert.ok(detailAfter.visited.includes(HELLO_C.first));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('PackageLibrary batch delete keeps saves by default and removes them on request', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-package-delete-'));
  try {
    const libraryDir = path.join(tmp, 'packages');
    const runtimeStateDir = path.join(tmp, 'state');
    const savesDir = path.join(runtimeStateDir, 'saves');
    const library = new PackageLibrary({ libraryDir, runtimeStateDir, archiveService: new MlabArchiveService() });
    const hexA = 'a'.repeat(64);
    const hexB = 'b'.repeat(64);
    const hexC = 'c'.repeat(64);
    const hexD = 'd'.repeat(64);
    const makePackage = async (id, version, hex, withSave = true) => {
      const digest = `sha256:${hex}`;
      const segment = `sha256-${hex}`;
      const root = path.join(libraryDir, id, version, segment);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, 'package.lock.json'),
        JSON.stringify({ id, version, digest, package_format: 'mlab', files: [] }, null, 2) + '\n'
      );
      const saveRoot = path.join(savesDir, id, version, segment);
      if (withSave) {
        await fs.mkdir(path.join(saveRoot, 'steps', '01', 'files'), { recursive: true });
        await fs.writeFile(path.join(saveRoot, 'steps', '01', 'files', 'hello.c'), 'int main(){return 0;}\n');
      }
      return { id, version, digest, root, saveRoot };
    };
    const pkgA = await makePackage('pkg-a', '1.0.0', hexA);
    const pkgB = await makePackage('pkg-b', '2.0.0', hexB);
    const pkgDevId = await makePackage('c-debug-lab', '1.0.0', hexC);
    const pkgD = await makePackage('pkg-d', '1.0.0', hexD);
    const devSave = path.join(savesDir, 'c-debug-lab', 'dev');
    await fs.mkdir(devSave, { recursive: true });
    const otherSave = path.join(savesDir, 'other', '1.0.0', `sha256-${'e'.repeat(64)}`);
    await fs.mkdir(otherSave, { recursive: true });

    await assert.rejects(
      () => library.deletePackages({
        items: [
          { id: pkgA.id, version: pkgA.version, digest: pkgA.digest },
          { id: 'missing-pkg', version: '1.0.0', digest: `sha256:${'f'.repeat(64)}` },
        ],
      }),
      error => error.code === 'package_not_found' && error.statusCode === 404
    );
    await fs.access(pkgA.root);

    const first = await library.deletePackages({
      items: [
        { id: pkgA.id, version: pkgA.version, digest: pkgA.digest },
        { id: pkgB.id, version: pkgB.version, digest: pkgB.digest },
      ],
    });
    assert.equal(first.count, 2);
    assert.ok(first.deleted.every(item => item.saves_deleted === false));
    await assert.rejects(() => fs.access(pkgA.root), error => error.code === 'ENOENT');
    await assert.rejects(() => fs.access(pkgB.root), error => error.code === 'ENOENT');
    await fs.access(pkgA.saveRoot);
    await fs.access(pkgB.saveRoot);

    await assert.equal(
      await library.deletePackageSaves({ id: 'c-debug-lab', version: '1.0.0', digest: 'dev' }),
      false
    );
    await fs.access(devSave);

    const second = await library.deletePackages({
      items: [
        { id: pkgDevId.id, version: pkgDevId.version, digest: pkgDevId.digest },
        { id: pkgD.id, version: pkgD.version, digest: pkgD.digest },
      ],
      deleteSaves: true,
    });
    assert.equal(second.count, 2);
    assert.ok(second.deleted.every(item => item.saves_deleted === true));
    await assert.rejects(() => fs.access(pkgDevId.saveRoot), error => error.code === 'ENOENT');
    await assert.rejects(() => fs.access(pkgD.saveRoot), error => error.code === 'ENOENT');
    await fs.access(devSave);
    await fs.access(otherSave);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('RuntimeManager.probe does not implicitly probe a selected provider without an active session', async () => {
  let probes = 0;
  const provider = Object.assign(new RuntimeProvider({ id: 'ssh', kind: 'ssh' }), {
    async probe() {
      probes += 1;
      return describeProbe({ ok: true });
    },
  });
  const manager = new RuntimeManager({ providers: { ssh: provider } });
  manager.setSelectedProviderKind('ssh');
  assert.equal(await manager.probe(), null);
  assert.equal(probes, 0);
});

await test('RuntimeManager requires explicit environment selection', async () => {
  let localStarts = 0;
  let sshStarts = 0;
  const makeSession = () => Object.assign(new RuntimeSession(), {
    async prepareSession() {},
  });
  const localProvider = Object.assign(new RuntimeProvider({ id: 'local', kind: 'local' }), {
    planSession() { return { fingerprint: 'local' }; },
    async startSession() {
      localStarts += 1;
      return makeSession();
    },
  });
  const sshProvider = Object.assign(new RuntimeProvider({ id: 'ssh', kind: 'ssh' }), {
    planSession() { return { fingerprint: 'ssh' }; },
    async startSession() {
      sshStarts += 1;
      return makeSession();
    },
  });
  const hostLocal = new RuntimeManager({
    providers: { local: localProvider, ssh: sshProvider },
    localLabSupported: () => true,
  });
  assert.equal(hostLocal.hasSession(), false);
  hostLocal.setSelectedProviderKind('local');
  assert.equal(hostLocal.hasSession(), false);
  await assert.rejects(() => hostLocal.ensureActiveSession(), error => error.code === 'lab_unconfigured');
  assert.equal(localStarts, 0);
  assert.equal(sshStarts, 0);

  const explicit = await hostLocal.ensureForProvider('local');
  assert.equal(explicit.provider.kind, 'local');
  assert.equal(localStarts, 1);
  assert.equal(sshStarts, 0);
});

await test('bootRuntime starts only the persisted environment and boots offline without a choice', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-boot-smoke-'));
  try {
    const store = new EnvironmentPreferenceStore({ runtimeStateDir: tmp });
    assert.deepEqual(await store.read(), { kind: null });
    await fs.writeFile(path.join(tmp, 'environment.json'), '{not json', 'utf8');
    assert.deepEqual(await store.read(), { kind: null });

    const makeBootHarness = (savedConnection = {}) => {
      const calls = [];
      const manager = {
        selectedProviderKind: null,
        setSelectedProviderKind(kind) {
          calls.push(['select', kind]);
          this.selectedProviderKind = kind || null;
          return this.selectedProviderKind;
        },
        getSelectedProviderKind() { return this.selectedProviderKind; },
        async ensureForProvider(kind) {
          calls.push(['ensure', kind]);
          return { provider: { kind }, plan: { fingerprint: kind } };
        },
      };
      const sshRuntimeProvider = {
        async loadSavedConnection() { calls.push(['load']); },
        describeConnection() { return { ...savedConnection }; },
      };
      return { calls, manager, sshRuntimeProvider };
    };

    let harness = makeBootHarness();
    let ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
      localLabSupported: () => true,
    });
    assert.equal(ensured.provider, null);
    assert.equal(harness.manager.getSelectedProviderKind(), null);
    assert.ok(!harness.calls.some(([kind]) => kind === 'ensure'));

    await store.write('local');
    harness = makeBootHarness();
    ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
      localLabSupported: () => false,
    });
    assert.equal(ensured.provider, null);
    assert.equal(harness.manager.getSelectedProviderKind(), null);
    assert.ok(!harness.calls.some(([kind]) => kind === 'ensure'));

    harness = makeBootHarness();
    ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
      localLabSupported: () => true,
    });
    assert.equal(ensured.provider.kind, 'local');
    assert.equal(harness.manager.getSelectedProviderKind(), 'local');
    assert.deepEqual(harness.calls.filter(([kind]) => kind === 'ensure'), [['ensure', 'local']]);
    assert.deepEqual(await store.read(), { kind: 'local' });

    await store.write('ssh');
    harness = makeBootHarness();
    ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
    });
    assert.equal(ensured.provider, null);
    assert.equal(harness.manager.getSelectedProviderKind(), 'ssh');
    assert.ok(!harness.calls.some(([kind]) => kind === 'ensure'));

    harness = makeBootHarness({ host: 'lab.example', username: 'student' });
    ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
    });
    assert.equal(ensured.provider.kind, 'ssh');
    assert.equal(harness.manager.getSelectedProviderKind(), 'ssh');
    assert.deepEqual(harness.calls.filter(([kind]) => kind === 'ensure'), [['ensure', 'ssh']]);

    await store.clear();
    assert.deepEqual(await store.read(), { kind: null });
    harness = makeBootHarness({ host: 'lab.example', username: 'student' });
    ensured = await bootRuntime({
      ...harness,
      runtimeManager: harness.manager,
      environmentStore: store,
    });
    assert.equal(ensured.provider, null);
    assert.equal(harness.manager.getSelectedProviderKind(), null);
    assert.ok(!harness.calls.some(([kind]) => kind === 'ensure'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('offline SaveService keeps editing read-only while persisting local progress', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-offline-smoke-'));
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    const services = createServices(config, { localLabSupported: () => false });
    const { saveService, runtimeManager, workspaceService } = services;
    assert.equal(runtimeManager.hasSession(), false);

    const lecture = await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    assert.equal(lecture.runtime_available, false);
    assert.equal(lecture.editable, false);
    assert.equal(lecture.needs_edit, false);

    const first = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(first.runtime_available, false);
    assert.equal(first.editable, false);
    assert.equal(first.commands_allowed, false);
    assert.equal(first.workspace_active, false);
    assert.ok(first.files.some(file => file.name === 'hello.c'));
    assert.ok(first.files.every(file => typeof file.version === 'string'));
    assert.equal(runtimeManager.hasSession(), false);

    const saveRoot = path.join(config.runtimeStateDir, 'saves', 'c-debug-lab', 'dev');
    const metadata = JSON.parse(await fs.readFile(path.join(saveRoot, 'save.json'), 'utf8'));
    assert.equal(metadata.current_step, HELLO_C.first);
    assert.ok(metadata.visited.includes(HELLO_C.lecture));
    assert.ok(metadata.visited.includes(HELLO_C.first));
    assert.equal(metadata.completed[HELLO_C.lecture], true);
    await fs.access(path.join(saveRoot, 'steps', HELLO_C.first, 'files', 'hello.c'));

    const files = await saveService.listActiveStepFiles();
    assert.ok(files.files.some(file => file.name === 'hello.c'));
    const tree = await saveService.listActiveStepTree({ depth: 2 });
    assert.ok(tree.entries.some(entry => entry.name === 'hello.c'));
    const read = await saveService.readActiveStepFile(
      `${workspaceService.workspaceRoot()}/hello.c`
    );
    assert.match(read.content, /int main/);
    assert.ok(read.version.startsWith('sha256:'));

    for (const call of [
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: 'x' }]),
      () => saveService.resetStepState('c-debug-lab', HELLO_C.first),
      () => saveService.applySolution('c-debug-lab', HELLO_C.first),
      () => saveService.recordTestResult('c-debug-lab', HELLO_C.first, true),
    ]) {
      await assert.rejects(
        call,
        error => error.code === 'lab_unconfigured' && error.statusCode === 503
      );
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('offline SaveService reads existing step save and records local visit', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-offline-read-'));
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    const services = createServices(config, { localLabSupported: () => false });
    const saveRoot = path.join(config.runtimeStateDir, 'saves', 'c-debug-lab', 'dev');
    const stepDir = path.join(saveRoot, 'steps', HELLO_C.first);
    await fs.mkdir(path.join(stepDir, 'files'), { recursive: true });
    await fs.writeFile(path.join(stepDir, 'files', 'hello.c'), 'saved-by-student\n');
    const metadataPath = path.join(saveRoot, 'save.json');
    await fs.writeFile(metadataPath, JSON.stringify({
      editable: { [HELLO_C.first]: true },
      entered_editable: { [HELLO_C.first]: true },
    }, null, 2) + '\n');

    const loaded = await services.saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(loaded.runtime_available, false);
    assert.equal(loaded.editable, false);
    assert.equal(loaded.hasOwnSave, true);
    assert.equal(loaded.files.find(file => file.name === 'hello.c').content, 'saved-by-student\n');
    const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
    assert.equal(metadata.current_step, HELLO_C.first);
    assert.ok(metadata.visited.includes(HELLO_C.first));
    assert.equal(metadata.archive_built[HELLO_C.first], true);
    assert.equal(await fs.readFile(path.join(stepDir, 'files', 'hello.c'), 'utf8'), 'saved-by-student\n');
    await assert.rejects(
      () => fs.access(path.join(stepDir, 'ui.json')),
      error => error.code === 'ENOENT'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService runtime gating follows live session instead of the loaded snapshot', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-runtime-'));
  try {
    const { saveService, workspaceService } = createSaveService(tmp);
    const online = await openHelloCFirst(saveService);
    assert.equal(online.runtime_available, true);
    assert.equal(online.editable, true);
    assert.equal(online.commands_allowed, true);

    workspaceService.runtimeSession = null;
    assert.equal(saveService.runtimeAvailable(), false);
    const offline = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    assert.equal(offline.runtime_available, false);
    assert.equal(offline.editable, false);
    assert.equal(offline.commands_allowed, false);
    assert.ok(offline.files.some(file => file.name === 'hello.c'));
    await assert.rejects(
      () => saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: 'x' }]),
      error => error.code === 'lab_unconfigured' && error.statusCode === 503
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('derived step access exposes one reason for offline, locked and lecture panels', () => {
  const steps = [
    { id: 'lecture', needs_edit: false },
    { id: 'first', needs_edit: true },
    { id: 'second', needs_edit: true },
  ];
  const progress = { completed: { lecture: true, first: true } };
  const editable = normalizeStepAccess({ editable: true, commands_allowed: true });
  const online = deriveStepAccessState({
    step: steps[1],
    access: editable,
    steps,
    currentStepIndex: 1,
    progress,
  });
  assert.equal(online.panelReason, null);
  assert.equal(online.editorWritable, true);
  assert.equal(online.commandsAllowed, true);
  assert.equal(online.terminalInputAllowed, true);

  const lostPrerequisite = deriveStepAccessState({
    step: steps[1],
    access: editable,
    steps,
    currentStepIndex: 1,
    progress: { completed: {} },
  });
  assert.equal(lostPrerequisite.panelReason, PANEL_ACCESS_REASON.LOCKED);
  assert.equal(lostPrerequisite.editorWritable, false);
  assert.equal(lostPrerequisite.terminalInputAllowed, false);

  const offline = deriveStepAccessState({
    step: steps[1],
    access: normalizeStepAccess({ editable: false, commands_allowed: false, runtime_available: false }),
    steps,
    currentStepIndex: 1,
    progress,
  });
  assert.equal(offline.panelReason, PANEL_ACCESS_REASON.OFFLINE);
  assert.equal(offline.commandsAllowed, false);
  assert.equal(offline.terminalInputAllowed, false);

  const lecture = deriveStepAccessState({
    step: steps[0],
    access: normalizeStepAccess({ needs_edit: false }),
    steps,
    currentStepIndex: 0,
    progress,
  });
  assert.equal(lecture.panelReason, PANEL_ACCESS_REASON.LECTURE);
  assert.equal(lecture.editorWritable, false);
  assert.equal(lecture.terminalInputAllowed, false);
  assert.equal(lecture.commandsAllowed, true);

  const busy = deriveStepAccessState({
    step: steps[1],
    access: editable,
    steps,
    currentStepIndex: 1,
    progress,
    commandBusy: true,
  });
  assert.equal(busy.commandsAllowed, false);
  assert.equal(busy.terminalInputAllowed, true);
});

await test('shared tool probe rules declare candidates and extract versions', async () => {
  const goRule = resolveToolProbe('go');
  assert.deepEqual(goRule.candidates, [['version']]);
  assert.equal(extractToolVersion('go version go1.23.2 linux/amd64', goRule), '1.23.2');

  const attempts = [];
  const version = await probeToolVersion('demo', {
    rules: { demo: { candidates: [['show-version'], ['-V']] } },
    async runCandidate(args) {
      attempts.push(args);
      if (args[0] === 'show-version') return { exitCode: 2, stdout: '', stderr: 'bad flag' };
      return { exitCode: 0, stdout: '', stderr: 'Demo tool v4.5.6' };
    },
  });
  assert.equal(version, '4.5.6');
  assert.deepEqual(attempts, [['show-version'], ['-V']]);

  const script = buildShellToolProbeScript(goRule);
  assert.match(script, /'go' 'version'/);
});

await test('local probe falls back to -V for tools without --version', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-probe-flag-'));
  try {
    const fake = path.join(tmp, 'fake-ver');
    await fs.writeFile(fake, [
      '#!/bin/sh',
      'if [ "$1" = "-V" ]; then echo "FakeTool version 3.4"; exit 0; fi',
      'exit 1',
      '',
    ].join('\n'));
    await fs.chmod(fake, 0o755);
    const provider = new LocalRuntimeProvider({
      workspaceDir: path.join(tmp, 'ws'),
      workspaceLink: path.join(tmp, 'ws-link'),
    });
    const probe = await provider.probe({ requirements: { commands: { [fake]: '>=3' } } });
    const check = (probe.details?.checks || []).find(item => item.name === fake);
    assert.equal(check?.found, true);
    assert.equal(check?.version, '3.4');
    assert.equal(check?.satisfied, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('ssh probe extracts version from -V fallback on stderr', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-probe-'));
  try {
    const fakeVvp = path.join(tmp, 'fake-vvp');
    await fs.writeFile(fakeVvp, [
      '#!/bin/sh',
      'if [ "$1" = "-V" ]; then echo "FakeVvp runtime version 7.6" >&2; exit 0; fi',
      'echo "fake-vvp: invalid option -- \'-\'" >&2',
      'exit 4',
      '',
    ].join('\n'));
    await fs.chmod(fakeVvp, 0o755);
    const session = new SshRuntimeSession({ provider: null, logicalWorkspace: tmp });
    session.remoteHome = tmp;
    session.exec = cmdArray => new Promise((resolve, reject) => {
      const child = spawn(cmdArray[0], cmdArray.slice(1), {
        cwd: session.remoteHome,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
      child.on('error', reject);
      child.on('close', code => resolve({ exitCode: code ?? 127, stdout, stderr }));
    });
    const tools = await session.probeTools([fakeVvp, 'definitely-missing-tool']);
    assert.equal(tools[fakeVvp], '7.6');
    assert.equal(tools['definitely-missing-tool'], null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('RuntimeCoordinator disconnect returns offline read-only current step', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-offline-switch-'));
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    const services = createServices(config, { localLabSupported: () => false });
    services.runtimeManager.activeProviderKind = 'ssh';
    const result = await services.runtimeCoordinator.disconnectSsh('c-debug-lab', HELLO_C.first);
    assert.equal(result.connection.connected, false);
    assert.equal(result.step?.step, HELLO_C.first);
    assert.equal(result.step?.runtime_available, false);
    assert.equal(result.step?.editable, false);
    assert.ok(result.step.files.some(file => file.name === 'hello.c'));
    assert.equal(services.runtimeManager.hasSession(), false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('shared gating disables run, test, shell and lecture preview without runtime', () => {
  const step = { id: 's1', needs_edit: true, commands: [{ type: 'run' }, { type: 'test' }] };
  const access = normalizeStepAccess({
    editable: true,
    commands_allowed: true,
    runtime_available: false,
  });
  const context = {
    step,
    access,
    steps: [step],
    currentStepIndex: 0,
    progress: { completed: {} },
    commandBusy: false,
  };
  assert.equal(canRunStepCommands(context), false);
  assert.equal(commandButtonEnabled('run', context), false);
  assert.equal(commandButtonEnabled('test', context), false);
  assert.equal(commandButtonEnabled('revert', context), false);
  assert.equal(shellInputAllowed(context), false);

  const lecture = { id: 'l1', needs_edit: false };
  const lectureContext = {
    step: lecture,
    access: normalizeStepAccess({ needs_edit: false, runtime_available: false }),
    steps: [lecture],
    currentStepIndex: 0,
    progress: { completed: {} },
    commandBusy: false,
  };
  assert.equal(canRunStepCommands(lectureContext), false);
  assert.equal(commandButtonEnabled('preview', lectureContext), false);

  const onlineLecture = {
    ...lectureContext,
    access: normalizeStepAccess({ needs_edit: false, runtime_available: true }),
  };
  assert.equal(commandButtonEnabled('preview', onlineLecture), true);
});

await test('TutorialEventBus scopes events and tracks runtime session epochs', () => {
  let session = { id: 1 };
  const bus = new TutorialEventBus();
  bus.setRuntimeSession(session);
  const seen = [];
  const stop = bus.subscribe(event => seen.push(event));
  const first = bus.publish({
    type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
    tutorialId: 'c-debug-lab',
    stepId: '01-compile-demo',
    generation: 3,
    data: { reason: 'files-written' },
  });
  assert.equal(first.seq, 1);
  assert.equal(first.sessionEpoch, 1);
  assert.equal(first.tutorialId, 'c-debug-lab');
  assert.equal(first.stepId, '01-compile-demo');
  assert.equal(first.generation, 3);
  assert.equal(first.data.reason, 'files-written');
  session = { id: 2 };
  bus.setRuntimeSession(session);
  const second = bus.publish({
    type: TUTORIAL_EVENT.COMMAND_FINISHED,
    tutorialId: 'c-debug-lab',
    stepId: '01-compile-demo',
    generation: 3,
    data: {
      command: 'test',
      commandType: 'test',
      terminal: 'captured',
      startedAt: 1,
      finishedAt: 2,
      exitCode: 0,
      passed: true,
      outcome: 'completed',
    },
  });
  assert.equal(second.seq, 2);
  assert.equal(second.sessionEpoch, 2);
  assert.equal(seen.length, 2);
  assert.equal(
    TutorialEventBus.matchesScope(first, { tutorialId: 'c-debug-lab', stepId: '01-compile-demo', generation: 3 }),
    true
  );
  assert.equal(
    TutorialEventBus.matchesScope(second, { tutorialId: 'c-debug-lab', stepId: '01-compile-demo', generation: 2 }),
    false
  );
  assert.equal(
    TutorialEventBus.matchesScope(second, { tutorialId: 'other-tutorial', stepId: '01-compile-demo' }),
    false
  );
  assert.equal(
    tutorialEventMatchesScope(
      { type: TUTORIAL_EVENT.COMMAND_FINISHED, tutorialId: 'c-debug-lab', stepId: null, generation: 3 },
      { tutorialId: 'c-debug-lab', stepId: '01-compile-demo' }
    ),
    false
  );
  assert.equal(
    tutorialEventMatchesScope(
      { type: TUTORIAL_EVENT.PROGRESS_CLEARED, tutorialId: 'c-debug-lab', stepId: null },
      { tutorialId: 'c-debug-lab', stepId: '01-compile-demo' }
    ),
    true
  );
  stop();
  bus.publish({ type: TUTORIAL_EVENT.PROGRESS_CLEARED, tutorialId: 'c-debug-lab' });
  assert.equal(seen.length, 2);
  assert.throws(() => bus.subscribe('not-a-function'), /must be a function/);
  assert.throws(() => bus.publish({ type: '' }), /type is required/);
  assert.throws(
    () => bus.publish({ type: TUTORIAL_EVENT.WORKSPACE_CHANGED, data: { reason: 'bogus' } }),
    /data\.reason/
  );
  assert.throws(
    () => bus.publish({ type: TUTORIAL_EVENT.WORKSPACE_CHANGED, data: { reason: 'changed', extra: 1 } }),
    /event field/
  );
  assert.throws(
    () => bus.publish({ type: TUTORIAL_EVENT.COMMAND_FINISHED, data: { outcome: 'completed' } }),
    /data\.command is required/
  );
  assert.equal(bus.setRuntimeSession(null), 2);
  assert.equal(bus.setRuntimeSession(session), 3);
  assert.equal(bus.setRuntimeSession(session), 3);
});

await test('preview bridge contract exposes a narrow request allowlist', () => {
  assert.equal(PREVIEW_BRIDGE_CHANNEL, 'multilab-preview-v1');
  assert.equal(PREVIEW_BRIDGE_MESSAGE.READY, 'multilab:preview-ready');
  assert.deepEqual([...PREVIEW_BRIDGE_ALLOWED_REQUESTS], ['refresh']);
  assert.equal(isPreviewBridgeRequestAllowed('refresh'), true);
  assert.equal(isPreviewBridgeRequestAllowed('run-command'), false);
});

await test('preview bridge clears seq dedupe across scope changes and reconnect reset', async () => {
  const { state } = await import('../client/js/state.js');
  const {
    publishPreviewEvent,
    resetPreviewBridgeState,
  } = await import('../client/js/preview-bridge.js');
  const prevTutorial = state.currentTutorial;
  const prevStep = state.currentStep;
  const prevAccess = state.currentStepAccess;
  try {
    state.currentTutorial = { id: 'preview-scope-tut', steps: [{ id: 's1' }] };
    state.currentStep = 0;
    state.currentStepAccess = { generation: 1 };
    resetPreviewBridgeState();
    const event = {
      seq: 7777,
      type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
      tutorialId: 'preview-scope-tut',
      stepId: 's1',
      generation: 1,
      data: { reason: 'changed' },
    };
    assert.equal(publishPreviewEvent(event), true);
    assert.equal(publishPreviewEvent(event), false, 'duplicate seq within scope is dropped');
    state.currentStepAccess = { generation: 2 };
    assert.equal(
      publishPreviewEvent({ ...event, generation: 2 }),
      true,
      'scope change resets the seq dedupe set'
    );
    resetPreviewBridgeState();
    assert.equal(
      publishPreviewEvent({ ...event, generation: 2 }),
      true,
      'reconnect reset clears the seq dedupe set'
    );
  } finally {
    state.currentTutorial = prevTutorial;
    state.currentStep = prevStep;
    state.currentStepAccess = prevAccess;
    resetPreviewBridgeState();
  }
});

await test('WorkspaceService publishes scoped workspace changes on the tutorial event bus', async () => {
  const { session, files } = createMemoryWorkspaceSession([{ name: 'a.c', content: 'a\n' }]);
  const eventBus = new TutorialEventBus();
  const workspaceService = new WorkspaceService({ runtimeSession: session, eventBus });
  const seen = [];
  const stop = eventBus.subscribe(event => seen.push(event));
  workspaceService.startExternalWatch({ intervalMs: 25 });
  assert.ok(workspaceService.watcher.externalWatcher, 'external watcher starts on demand');
  workspaceService.markHostFilesChanged({
    tutorialId: 'c-debug-lab',
    stepId: '01-compile-demo',
    generation: 3,
  });
  const hostEvents = seen.filter(
    event => event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
      && event.data?.reason === 'host-files-changed'
  );
  assert.equal(hostEvents.length, 1);
  assert.equal(hostEvents[0].seq, 1);
  assert.equal(hostEvents[0].tutorialId, 'c-debug-lab');
  assert.equal(hostEvents[0].stepId, '01-compile-demo');
  assert.equal(hostEvents[0].generation, 3);

  await new Promise(resolve => setTimeout(resolve, 45));
  files.set('b.c', 'b\n');
  const deadline = Date.now() + 1500;
  while (
    !seen.some(event => event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED && event.data?.reason === 'external-change')
    && Date.now() < deadline
  ) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const externalEvents = seen.filter(
    event => event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED && event.data?.reason === 'external-change'
  );
  assert.ok(externalEvents.length >= 1, 'external change published from shared watcher');
  assert.equal(externalEvents[0].seq, hostEvents[0].seq + 1);
  assert.deepEqual(externalEvents[0].data.changes, { added: ['b.c'], removed: [] });

  workspaceService.stopExternalWatch();
  assert.equal(workspaceService.watcher.externalWatcher, null, 'stopping releases shared watcher');
  stop();
});

await test('tutorial event sync refreshes open files for external edits, not server step activation', async () => {
  const { describeTutorialEventSync } = await import('../client/js/tutorial-events.js');
  const activated = describeTutorialEventSync({
    type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
    data: { reason: 'step-activated' },
  });
  assert.equal(activated.refreshTree, true);
  assert.equal(activated.syncOpenFiles, false, 'activation writes lab from host snapshot; host files did not change');
  assert.equal(activated.applyProgress, null);
  const written = describeTutorialEventSync({
    type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
    data: { reason: 'files-written' },
  });
  assert.equal(written.syncOpenFiles, true);
  assert.equal(written.applyProgress, null);
  const external = describeTutorialEventSync({
    type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
    data: { reason: 'external-change' },
  });
  assert.equal(external.syncOpenFiles, true);
  assert.equal(external.applyProgress, null);
  const progress = describeTutorialEventSync({
    type: TUTORIAL_EVENT.PROGRESS_CHANGED,
    data: { progress: { completed: { '02-first-program': true } } },
  });
  assert.equal(progress.refreshTree, false);
  assert.equal(progress.syncOpenFiles, false);
  assert.equal(progress.applyProgress.completed['02-first-program'], true);
  const terminal = describeTutorialEventSync({ type: TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED });
  assert.equal(terminal.refreshTree, true);
  assert.equal(terminal.syncOpenFiles, true);
  assert.equal(terminal.applyProgress, null);
  assert.equal(terminal.cancelTerminalFileSync, true);
  const interactiveFinished = describeTutorialEventSync({
    type: TUTORIAL_EVENT.COMMAND_FINISHED,
    data: { commandType: 'run' },
  });
  assert.equal(interactiveFinished.applyProgress, null);
  const testFinished = describeTutorialEventSync({
    type: TUTORIAL_EVENT.COMMAND_FINISHED,
    data: { commandType: 'test' },
  });
  assert.equal(testFinished.applyProgress, null);
  const cleared = describeTutorialEventSync({ type: TUTORIAL_EVENT.PROGRESS_CLEARED });
  assert.equal(cleared.refreshTree, false);
  assert.equal(cleared.applyProgress, null);
});

await test('adopting a flushed workspace snapshot prevents the watcher from reporting it as external', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-watch-adopt-'));
  try {
    const eventBus = new TutorialEventBus();
    const { saveService, workspaceService, files } = createSaveService(tmp, [], TUTORIALS_DIR, eventBus);
    const seen = [];
    const stop = eventBus.subscribe(event => seen.push(event));
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    workspaceService.startExternalWatch({ intervalMs: 25 });
    const scope = { tutorialId: 'c-debug-lab', stepId: HELLO_C.first };
    await new Promise(resolve => setTimeout(resolve, 60));
    files.set('a.tmp', 'a\n');
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const beforeReads = workspaceService.getSession().stats.readFiles;
    await workspaceService.flushLabToHost(scope);
    const afterReads = workspaceService.getSession().stats.readFiles;
    assert.equal(afterReads, beforeReads + 1);
    assert.equal(workspaceService.isLabDirty(scope), false);
    await new Promise(resolve => setTimeout(resolve, 120));
    const externalAfterFlush = seen.filter(event => (
      event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
        && event.data?.reason === 'external-change'
    ));
    assert.equal(externalAfterFlush.length, 0, 'flushed change must not be re-reported as external');
    assert.equal(workspaceService.getSession().stats.readFiles, afterReads);
    assert.equal(workspaceService.isLabDirty(scope), false);

    files.set('b.tmp', 'b\n');
    const deadline = Date.now() + 1500;
    while (!seen.some(event => (
      event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
        && event.data?.reason === 'external-change'
        && Array.isArray(event.data?.changes?.added)
        && event.data.changes.added.includes('b.tmp')
    )) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(seen.some(event => (
      event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
        && event.data?.reason === 'external-change'
        && Array.isArray(event.data?.changes?.added)
        && event.data.changes.added.includes('b.tmp')
    )), 'genuine later external change is still detected');
    const flushDeadline = Date.now() + 1500;
    while (workspaceService.isLabDirty(scope) && Date.now() < flushDeadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(
      workspaceService.isLabDirty(scope),
      false,
      'external change progress sync flushes the lab workspace'
    );
    workspaceService.stopExternalWatch();
    stop();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('watcher changes already adopted by a queued flush are not re-reported as external', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-watch-race-'));
  try {
    const eventBus = new TutorialEventBus();
    const { saveService, workspaceService, session, files } = createSaveService(
      tmp,
      [],
      TUTORIALS_DIR,
      eventBus
    );
    const seen = [];
    const stop = eventBus.subscribe(event => seen.push(event));
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const scope = { tutorialId: 'c-debug-lab', stepId: HELLO_C.first };

    const originalExec = session.exec.bind(session);
    const originalRead = session.readFiles.bind(session);
    let execCount = 0;
    let signalTickAtGate;
    const tickAtGate = new Promise(resolve => { signalTickAtGate = resolve; });
    let releaseTick;
    const tickGate = new Promise(resolve => { releaseTick = resolve; });
    session.exec = async (cmd, opts) => {
      execCount += 1;
      if (execCount === 2) {
        signalTickAtGate();
        await tickGate;
      }
      return originalExec(cmd, opts);
    };

    workspaceService.startExternalWatch({ intervalMs: 20 });
    await tickAtGate;

    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const readsBefore = session.stats.readFiles;
    let signalReadAtGate;
    const readAtGate = new Promise(resolve => { signalReadAtGate = resolve; });
    let releaseRead;
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    session.readFiles = async () => {
      signalReadAtGate();
      await readGate;
      return originalRead();
    };
    const flush = saveService.runExclusive(() => workspaceService.flushLabToHost(scope));
    await readAtGate;

    files.set('watch-race.tmp', 'x\n');
    releaseTick();
    await new Promise(resolve => setTimeout(resolve, 30));
    releaseRead();
    await flush;
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.equal(session.stats.readFiles, readsBefore + 1, 'flush reads the lab workspace once');
    assert.equal(workspaceService.isLabDirty(scope), false, 'stale watcher change must not mark the lab dirty again');
    const external = seen.filter(event => (
      event.type === TUTORIAL_EVENT.WORKSPACE_CHANGED
        && event.data?.reason === 'external-change'
    ));
    assert.equal(external.length, 0, 'already-flushed change must not be re-reported as external');
    workspaceService.stopExternalWatch();
    stop();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService and CommandService publish scoped tutorial lifecycle events', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-events-'));
  try {
    const eventBus = new TutorialEventBus();
    const seen = [];
    const stop = eventBus.subscribe(event => seen.push(event));
    const { saveService } = createSaveService(tmp, [], TUTORIALS_DIR, eventBus);
    const loaded = await saveService.loadStepState('c-debug-lab', HELLO_C.lecture);
    const stepLoaded = seen.find(event => event.type === TUTORIAL_EVENT.STEP_LOADED);
    assert.ok(stepLoaded, 'step.loaded event published');
    assert.equal(stepLoaded.tutorialId, 'c-debug-lab');
    assert.equal(stepLoaded.stepId, HELLO_C.lecture);
    assert.equal(stepLoaded.generation, loaded.generation);
    assert.equal(stepLoaded.data.editable, loaded.editable);
    assert.equal(stepLoaded.data.inheritMode, loaded.inheritMode);

    await saveService.clearTutorialProgress('c-debug-lab');
    const cleared = seen.find(event => event.type === TUTORIAL_EVENT.PROGRESS_CLEARED);
    assert.ok(cleared, 'progress.cleared event published');
    assert.equal(cleared.tutorialId, 'c-debug-lab');
    assert.equal(cleared.stepId, null);
    assert.equal(cleared.generation, null);

    const commandService = new CommandService({
      packageService: {
        async getStepCommandScript() {
          return {
            command: { id: 'test', type: 'test', terminal: 'captured' },
            script: '#!/bin/sh\n',
          };
        },
      },
      runtimeSession: {
        tempScriptPath() { return '/tmp/event-test.sh'; },
        async uploadScript() {},
        async setTutorialDataId() {},
        async runCaptured() {
          return { stdout: '', stderr: 'failed', exitCode: 2 };
        },
      },
      saveService: createNoopSaveService(),
      eventBus,
    });
    const result = await commandService.runCapturedCommand({
      tutorial: 'c-debug-lab',
      step: HELLO_C.lecture,
      command: 'test',
      generation: 4,
    });
    assert.equal(result.exitCode, 2);
    const started = seen.find(event => event.type === TUTORIAL_EVENT.COMMAND_STARTED);
    const finished = seen.find(event => event.type === TUTORIAL_EVENT.COMMAND_FINISHED);
    assert.ok(started && finished, 'command lifecycle events published');
    for (const event of [started, finished]) {
      assert.equal(event.tutorialId, 'c-debug-lab');
      assert.equal(event.stepId, HELLO_C.lecture);
      assert.equal(event.generation, 4);
    }
    assert.equal(started.data.command, 'test');
    assert.equal(started.data.commandType, 'test');
    assert.equal(started.data.terminal, 'captured');
    assert.equal(finished.data.command, 'test');
    assert.equal(finished.data.exitCode, 2);
    assert.equal(finished.data.passed, false);
    assert.equal(finished.data.outcome, 'completed');
    assert.ok(finished.seq > started.seq);
    stop();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('PackageManifest validates generic live_state declarations', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-state-manifest-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    async function writeTutorial(id, liveState, { script = null } = {}) {
      const dir = path.join(tutorialsDir, id);
      await fs.mkdir(path.join(dir, 'steps', '01-state', 'files'), { recursive: true });
      await fs.writeFile(path.join(dir, 'multilab.json'), JSON.stringify({
        schema_version: 1,
        id,
        version: '1.0.0',
        title: 'State fixture',
        description: 'fixture',
        language: 'shell',
        steps: [{
          id: '01-state',
          title: 'State step',
          inherit_mode: 'template',
          entry_file: 'note.txt',
          ...(liveState === undefined ? {} : { live_state: liveState }),
          commands: [],
        }],
      }, null, 2) + '\n');
      await fs.writeFile(path.join(dir, 'steps', '01-state', 'instructions.md'), 'state\n');
      await fs.writeFile(path.join(dir, 'steps', '01-state', 'files', 'note.txt'), 'one\n');
      if (script !== null) {
        const target = path.join(dir, 'steps', '01-state', 'state', 'probe.sh');
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, script);
      }
    }
    const packageService = new PackageService({ tutorialsDir });
    await writeTutorial('ok', {
      script: 'steps/01-state/state/probe.sh',
      format: 'text',
    }, { script: '#!/bin/bash\nprintf ok\n' });
    const tutorial = await packageService.loadTutorial('ok');
    assert.deepEqual(tutorial.steps[0].live_state, {
      source: 'script',
      script: 'steps/01-state/state/probe.sh',
      format: 'text',
    });

    await writeTutorial('defaults', { script: 'steps/01-state/state/probe.sh' }, {
      script: '#!/bin/bash\necho {}\n',
    });
    const defaults = await packageService.loadTutorial('defaults');
    assert.equal(defaults.steps[0].live_state.format, 'json');
    assert.deepEqual(Object.keys(defaults.steps[0].live_state).sort(), ['format', 'script', 'source']);

    await writeTutorial('workspace-summary', { source: 'workspace' });
    const workspaceSummary = await packageService.loadTutorial('workspace-summary');
    assert.deepEqual(workspaceSummary.steps[0].live_state, {
      source: 'workspace',
      format: 'json',
    });

    await writeTutorial('environment-summary', { source: 'environment' });
    const environmentSummary = await packageService.loadTutorial('environment-summary');
    assert.deepEqual(environmentSummary.steps[0].live_state, {
      source: 'environment',
      format: 'json',
    });

    const invalid = [
      ['object', []],
      ['unknown', { script: 'steps/01-state/state/probe.sh', run: 'always' }],
      ['missing', { script: 'steps/01-state/state/missing.sh' }],
      ['escape', { script: '../outside.sh' }],
      ['format', { script: 'steps/01-state/state/probe.sh', format: 'yaml' }],
      ['source', { source: 'git' }],
      ['source-empty', { source: '' }],
      ['source-type', { source: true }],
      ['workspace-script', { source: 'workspace', script: 'steps/01-state/state/probe.sh' }],
      ['workspace-format', { source: 'workspace', format: 'text' }],
      ['environment-format', { source: 'environment', format: 'text' }],
      ['timeout', { script: 'steps/01-state/state/probe.sh', timeout_sec: 5 }],
      ['debounce', { script: 'steps/01-state/state/probe.sh', debounce_ms: 100 }],
    ];
    for (const [name, liveState] of invalid) {
      await writeTutorial(`bad-${name}`, liveState, { script: '#!/bin/bash\necho {}\n' });
      await assert.rejects(
        () => new PackageService({ tutorialsDir }).loadTutorial(`bad-${name}`),
        error => error.code === 'invalid_manifest' && error.statusCode === 400,
        `expected invalid_manifest for ${name}`
      );
    }

    const hello = await new PackageService({ tutorialsDir: TUTORIALS_DIR }).loadTutorial('c-debug-lab');
    const overlay = hello.steps.find(step => step.id === '04-multi-file');
    assert.deepEqual(overlay.live_state, {
      source: 'script',
      script: 'steps/04-multi-file/state/status.sh',
      format: 'json',
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('LiveStateService coalesces triggers, deduplicates state and drops stale scopes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-state-service-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'state-lab');
    await fs.mkdir(path.join(dir, 'steps', '01-state', 'files'), { recursive: true });
    await fs.mkdir(path.join(dir, 'steps', '01-state', 'state'), { recursive: true });
    await fs.writeFile(path.join(dir, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id: 'state-lab',
      version: '1.0.0',
      title: 'State lab',
      description: 'fixture',
      language: 'shell',
      steps: [{
        id: '01-state',
        title: 'State',
        inherit_mode: 'template',
        entry_file: 'note.txt',
        live_state: {
          script: 'steps/01-state/state/probe.sh',
          format: 'json',
        },
        commands: [],
      }],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'instructions.md'), 'state\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'files', 'note.txt'), 'one\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'state', 'probe.sh'), '#!/bin/bash\necho \'{}\'\n');

    const packageService = new PackageService({ tutorialsDir });
    const cfg = await packageService.loadTutorial('state-lab');
    const filesDir = path.join(dir, 'steps', '01-state', 'files');
    const eventBus = new TutorialEventBus();
    const seen = [];
    eventBus.subscribe(event => seen.push(event));
    let runs = 0;
    let result = { stdout: '{"count":1}\n', stderr: '', exitCode: 0 };
    const capturedOpts = [];
    const session = {
      lifecycleEpoch: 1,
      async setTutorialDataId() {},
      tempScriptPath(stepId, commandId) {
        return path.join(tmp, `${stepId}.${commandId}.sh`);
      },
      async uploadScript() {},
      async runCaptured(_script, opts = {}) {
        runs += 1;
        capturedOpts.push(opts);
        return typeof result === 'function' ? result() : result;
      },
    };
    const saveService = {
      activeStep: {
        tutorialKey: 'state-lab',
        stepId: '01-state',
        generation: 7,
        editable: true,
        cfg,
        step: cfg.steps[0],
        saveDir: filesDir,
      },
      activeCommand: null,
      isBusy() { return executionGate.isBusy(); },
      saveDir() { return path.join(tmp, 'missing-save-dir'); },
      assertActiveStep(tutorial, step, generation) {
        if (tutorial !== 'state-lab' || step !== '01-state') {
          throw new Error('step_inactive');
        }
        if (generation != null && generation !== 7) throw new Error('step_stale');
      },
    };
    const workspaceService = {
      describe: () => describeHostLocalStrategy({
        location: '/home/student/workspace',
        hostPath: filesDir,
      }),
      isActiveFor: () => false,
    };
    const executionGate = new ExecutionGate();
    const service = new LiveStateService({
      packageService,
      runtimeManager: { getSession: () => session },
      saveService,
      workspaceService,
      scriptDeployment: new CommandScriptDeployment(),
      eventBus,
    });
    const liveEvents = () => seen.filter(event => event.type === TUTORIAL_EVENT.LIVE_STATE_CHANGED);
    try {
      eventBus.publish({
        type: TUTORIAL_EVENT.STEP_LOADED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { editable: true, sourceStep: '01-state', inheritMode: 'template', hasOwnSave: true },
      });
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      await waitForCondition(() => liveEvents().length >= 1, 1500, 'first live_state.changed');
      assert.equal(runs, 1, 'debounced trigger burst runs one probe');
      assert.equal(capturedOpts[0].cwd, filesDir, 'host-local probes read the effective host workspace');
      assert.equal(capturedOpts[0].timeoutMs, 5000);
      assert.equal(capturedOpts[0].maxOutputBytes, 32 * 1024);
      const first = liveEvents()[0];
      assert.equal(first.tutorialId, 'state-lab');
      assert.equal(first.stepId, '01-state');
      assert.equal(first.generation, 7);
      assert.equal(first.data.ok, true);
      assert.deepEqual(first.data.state, { count: 1 });
      assert.equal(first.data.format, 'json');
      assert.equal(first.data.error, null);
      assert.equal(first.data.exitCode, 0);

      eventBus.publish({
        type: TUTORIAL_EVENT.COMMAND_FINISHED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: {
          command: 'test',
          commandType: 'test',
          terminal: 'captured',
          startedAt: 1,
          finishedAt: 2,
          exitCode: 0,
          passed: true,
          outcome: 'completed',
        },
      });
      await waitForCondition(() => runs >= 2, 1500, 'dedupe probe run');
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(liveEvents().length, 1, 'unchanged state is not republished');

      result = { stdout: '{"count":2}\n', stderr: '', exitCode: 0 };
      eventBus.publish({
        type: TUTORIAL_EVENT.COMMAND_FINISHED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: {
          command: 'test',
          commandType: 'test',
          terminal: 'captured',
          startedAt: 1,
          finishedAt: 2,
          exitCode: 0,
          passed: true,
          outcome: 'completed',
        },
      });
      await waitForCondition(() => liveEvents().length >= 2, 1500, 'changed live_state');
      assert.deepEqual(liveEvents()[1].data.state, { count: 2 });
      assert.equal(liveEvents()[1].data.reason, 'command-finished');

      const runsBeforeStale = runs;
      eventBus.publish({
        type: TUTORIAL_EVENT.TERMINAL_COMMAND_COMPLETED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 6,
        data: {},
      });
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(runs, runsBeforeStale, 'stale generation does not run a probe');

      result = { stdout: '{"count":3}\n', stderr: '', exitCode: 0 };
      const refreshed = await service.refreshNow({
        tutorial: 'state-lab',
        step: '01-state',
        generation: 7,
      });
      assert.equal(refreshed.supported, true);
      assert.equal(refreshed.changed, true);
      assert.deepEqual(refreshed.event.data.state, { count: 3 });
      assert.equal(refreshed.event.data.reason, 'refresh');

      const unchanged = await service.refreshNow({
        tutorial: 'state-lab',
        step: '01-state',
        generation: 7,
      });
      assert.equal(unchanged.supported, true);
      assert.equal(unchanged.changed, false);
      assert.equal(unchanged.event, null);

      result = { stdout: '', stderr: 'probe exploded', exitCode: 1 };
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      await waitForCondition(() => liveEvents().length >= 4, 1500, 'error live_state');
      assert.equal(liveEvents()[3].data.ok, false);
      assert.equal(liveEvents()[3].data.state, null);
      assert.equal(liveEvents()[3].data.error, 'probe exploded');
      assert.equal(liveEvents()[3].data.exitCode, 1);

      result = { stdout: 'x'.repeat(100), stderr: '', exitCode: 0, truncated: true };
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      await waitForCondition(() => liveEvents().length >= 5, 1500, 'truncated live_state');
      assert.equal(liveEvents()[4].data.ok, false);
      assert.equal(liveEvents()[4].data.error, 'state output too large');

      const runsBeforeBusy = runs;
      result = { stdout: '{"count":99}\n', stderr: '', exitCode: 0 };
      executionGate.beginShellCommand({ token: 'shell-busy' });
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      const busyRefresh = await service.refreshNow({
        tutorial: 'state-lab',
        step: '01-state',
        generation: 7,
      });
      assert.equal(busyRefresh.supported, true);
      assert.equal(busyRefresh.changed, false);
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.equal(runs, runsBeforeBusy, 'shell commands suppress live_state probes');
      executionGate.finishShellCommand('shell-busy');

      executionGate.beginNotebook({ token: 'notebook-busy' });
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.equal(runs, runsBeforeBusy, 'notebook runs suppress live_state probes');
      executionGate.finishNotebook('notebook-busy');

      saveService.activeStep = null;
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'state-lab',
        stepId: '01-state',
        generation: 7,
        data: { reason: 'external-change' },
      });
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(liveEvents().length, 5, 'inactive steps do not probe');
    } finally {
      service.dispose();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('LiveStateService keeps copy probes lazy until the preview refresh arms them', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-state-copy-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'copy-lab');
    await fs.mkdir(path.join(dir, 'steps', '01-state', 'files'), { recursive: true });
    await fs.mkdir(path.join(dir, 'steps', '01-state', 'state'), { recursive: true });
    await fs.writeFile(path.join(dir, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id: 'copy-lab',
      version: '1.0.0',
      title: 'Copy lab',
      description: 'fixture',
      language: 'shell',
      steps: [{
        id: '01-state',
        title: 'State',
        inherit_mode: 'template',
        entry_file: 'note.txt',
        live_state: {
          script: 'steps/01-state/state/probe.sh',
          format: 'json',
        },
        commands: [],
      }],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'instructions.md'), 'state\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'files', 'note.txt'), 'one\n');
    await fs.writeFile(path.join(dir, 'steps', '01-state', 'state', 'probe.sh'), '#!/bin/bash\necho \'{}\'\n');

    const packageService = new PackageService({ tutorialsDir });
    const cfg = await packageService.loadTutorial('copy-lab');
    const eventBus = new TutorialEventBus();
    const seen = [];
    eventBus.subscribe(event => seen.push(event));
    let active = false;
    let hostPush = false;
    const activations = [];
    const capturedOpts = [];
    let result = { stdout: '{"count":1}\n', stderr: '', exitCode: 0 };
    const session = {
      lifecycleEpoch: 1,
      async setTutorialDataId() {},
      tempScriptPath(stepId, commandId) {
        return path.join(tmp, `${stepId}.${commandId}.sh`);
      },
      async uploadScript() {},
      async runCaptured(_script, opts = {}) {
        capturedOpts.push(opts);
        return result;
      },
    };
    const saveService = {
      activeStep: {
        tutorialKey: 'copy-lab',
        stepId: '01-state',
        generation: 3,
        editable: true,
        cfg,
        step: cfg.steps[0],
        saveDir: path.join(tmp, 'missing-save-dir'),
      },
      activeCommand: null,
      isBusy: () => false,
      assertActiveStep(tutorial, step, generation) {
        if (tutorial !== 'copy-lab' || step !== '01-state') throw new Error('step_inactive');
        if (generation != null && generation !== 3) throw new Error('step_stale');
      },
      async activateActiveStepWorkspace(input) {
        activations.push(input);
        active = true;
        hostPush = false;
        eventBus.publish({
          type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
          tutorialId: 'copy-lab',
          stepId: '01-state',
          generation: 3,
          data: { reason: 'step-activated' },
        });
      },
    };
    const workspaceService = {
      describe: () => describeCopyStrategy({ location: '/home/student/workspace' }),
      isActiveFor: () => active,
      needsHostPush: () => hostPush,
      isLabDirty: () => false,
    };
    const service = new LiveStateService({
      packageService,
      runtimeManager: { getSession: () => session },
      saveService,
      workspaceService,
      scriptDeployment: new CommandScriptDeployment(),
      eventBus,
    });
    const liveEvents = () => seen.filter(event => event.type === TUTORIAL_EVENT.LIVE_STATE_CHANGED);
    try {
      eventBus.publish({
        type: TUTORIAL_EVENT.STEP_LOADED,
        tutorialId: 'copy-lab',
        stepId: '01-state',
        generation: 3,
        data: { editable: true, sourceStep: '01-state', inheritMode: 'template', hasOwnSave: true },
      });
      await new Promise(resolve => setTimeout(resolve, 350));
      assert.equal(activations.length, 0, 'step load does not activate an inactive copy workspace');
      assert.equal(liveEvents().length, 0, 'inactive copy workspace skips background probes');
      assert.equal(capturedOpts.length, 0);

      const refreshed = await service.refreshNow({
        tutorial: 'copy-lab',
        step: '01-state',
        generation: 3,
      });
      assert.equal(refreshed.changed, true);
      assert.deepEqual(activations, [
        { tutorial: 'copy-lab', step: '01-state', generation: 3 },
      ], 'explicit preview refresh activates the lazy workspace with tutorial/step/generation');
      assert.equal(capturedOpts[0].cwd, undefined, 'copy strategy probes run in the lab workspace cwd');
      assert.equal(liveEvents().length, 1);
      assert.equal(liveEvents()[0].data.reason, 'refresh');
      assert.deepEqual(liveEvents()[0].data.state, { count: 1 });

      hostPush = true;
      result = { stdout: '{"count":2}\n', stderr: '', exitCode: 0 };
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'copy-lab',
        stepId: '01-state',
        generation: 3,
        data: { reason: 'host-files-changed' },
      });
      await waitForCondition(() => liveEvents().length >= 2, 1500, 'armed copy preview refreshes');
      assert.equal(activations.length, 2, 'armed preview pushes host changes into the active workspace');
      assert.deepEqual(liveEvents()[1].data.state, { count: 2 });
      assert.equal(liveEvents()[1].data.reason, 'workspace-changed');
      await new Promise(resolve => setTimeout(resolve, 350));
      assert.equal(capturedOpts.length, 2, 'probe-triggered step activation does not schedule a second probe');
      assert.equal(activations.length, 2);
    } finally {
      service.dispose();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('LiveStateService produces built-in workspace and environment summaries', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-state-builtin-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'summary-lab');
    await fs.mkdir(path.join(dir, 'steps', '01-workspace', 'files', 'sub'), { recursive: true });
    await fs.mkdir(path.join(dir, 'steps', '02-environment', 'files'), { recursive: true });
    await fs.writeFile(path.join(dir, 'multilab.json'), JSON.stringify({
      schema_version: 1,
      id: 'summary-lab',
      version: '1.0.0',
      title: 'Summary lab',
      description: 'fixture',
      language: 'shell',
      runtime_requirements: { commands: { bash: '' } },
      steps: [
        {
          id: '01-workspace',
          title: 'Workspace',
          inherit_mode: 'template',
          entry_file: 'note.txt',
          live_state: { source: 'workspace' },
          commands: [],
        },
        {
          id: '02-environment',
          title: 'Environment',
          inherit_mode: 'template',
          entry_file: 'note.txt',
          live_state: { source: 'environment' },
          commands: [],
        },
      ],
    }, null, 2) + '\n');
    await fs.writeFile(path.join(dir, 'steps', '01-workspace', 'instructions.md'), 'workspace\n');
    await fs.writeFile(path.join(dir, 'steps', '01-workspace', 'files', 'note.txt'), 'one\n');
    await fs.writeFile(path.join(dir, 'steps', '01-workspace', 'files', 'sub', 'a.txt'), 'xx\n');
    await fs.writeFile(path.join(dir, 'steps', '02-environment', 'instructions.md'), 'environment\n');
    await fs.writeFile(path.join(dir, 'steps', '02-environment', 'files', 'note.txt'), 'env\n');

    const packageService = new PackageService({ tutorialsDir });
    const cfg = await packageService.loadTutorial('summary-lab');
    const saveDir = path.join(tmp, 'save-01');
    await fs.mkdir(path.join(saveDir, 'sub'), { recursive: true });
    await fs.writeFile(path.join(saveDir, 'note.txt'), 'one\n');
    await fs.writeFile(path.join(saveDir, 'sub', 'a.txt'), 'xx\n');

    const eventBus = new TutorialEventBus();
    const seen = [];
    eventBus.subscribe(event => seen.push(event));
    const environmentSummary = {
      provider: 'local',
      selected_environment: 'local',
      session_ready: true,
      platform: 'linux',
      ready: true,
      status: 'ready',
      issues: [],
      checks: [{ name: 'bash', version: '5.2.21', found: true, requirement: '', satisfied: true }],
      package_checks: [],
      uses_python: false,
      python_environment: null,
    };
    let environmentCalls = 0;
    let environmentError = null;
    const diagnosticsService = {
      async getEnvironmentSummary(tutorialId) {
        environmentCalls += 1;
        assert.equal(tutorialId, 'summary-lab');
        if (environmentError) throw new Error(environmentError);
        return environmentSummary;
      },
    };
    const saveService = {
      activeStep: {
        tutorialKey: 'summary-lab',
        stepId: '01-workspace',
        generation: 3,
        editable: true,
        cfg,
        step: cfg.steps[0],
        saveDir,
      },
      activeCommand: null,
      saveDir() { return saveDir; },
      isBusy: () => false,
      assertActiveStep(tutorial, step, generation) {
        if (tutorial !== 'summary-lab' || step !== saveService.activeStep.stepId) {
          throw new Error('step_inactive');
        }
        if (generation != null && generation !== saveService.activeStep.generation) {
          throw new Error('step_stale');
        }
      },
    };
    const workspaceService = {
      describe: () => describeHostLocalStrategy({
        location: '/home/student/workspace',
        hostPath: saveDir,
      }),
      isActiveFor: () => false,
    };
    let sessionCalls = 0;
    const service = new LiveStateService({
      packageService,
      runtimeManager: {
        getSession() {
          sessionCalls += 1;
          throw new Error('session should not be required for host summary');
        },
      },
      saveService,
      workspaceService,
      diagnosticsService,
      eventBus,
    });
    const liveEvents = () => seen.filter(event => event.type === TUTORIAL_EVENT.LIVE_STATE_CHANGED);
    try {
      eventBus.publish({
        type: TUTORIAL_EVENT.STEP_LOADED,
        tutorialId: 'summary-lab',
        stepId: '01-workspace',
        generation: 3,
        data: { editable: true, sourceStep: '01-state', inheritMode: 'template', hasOwnSave: true },
      });
      await waitForCondition(() => liveEvents().length >= 1, 1500, 'workspace summary event');
      const first = liveEvents()[0];
      assert.equal(first.data.source, 'workspace');
      assert.equal(first.data.ok, true);
      assert.equal(first.data.format, 'json');
      assert.equal(first.data.reason, 'step-loaded');
      assert.equal(first.data.exitCode, null);
      assert.equal(first.data.error, null);
      assert.equal(sessionCalls, 0);
      assert.equal(environmentCalls, 0);
      assert.deepEqual(first.data.state, {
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

      await fs.writeFile(path.join(saveDir, 'sub', 'b.txt'), 'z');
      const refreshed = await service.refreshNow({
        tutorial: 'summary-lab',
        step: '01-workspace',
        generation: 3,
      });
      assert.equal(refreshed.supported, true);
      assert.equal(refreshed.changed, true);
      assert.equal(refreshed.event.data.source, 'workspace');
      assert.equal(refreshed.event.data.reason, 'refresh');
      assert.equal(refreshed.event.data.state.file_count, 3);
      assert.equal(refreshed.event.data.state.total_bytes, 8);
      assert.deepEqual(
        refreshed.event.data.state.entries.map(entry => entry.path),
        ['note.txt', 'sub', 'sub/a.txt', 'sub/b.txt']
      );

      saveService.activeStep = {
        tutorialKey: 'summary-lab',
        stepId: '02-environment',
        generation: 4,
        editable: true,
        cfg,
        step: cfg.steps[1],
        saveDir: null,
      };
      eventBus.publish({
        type: TUTORIAL_EVENT.STEP_LOADED,
        tutorialId: 'summary-lab',
        stepId: '02-environment',
        generation: 4,
        data: { editable: true, sourceStep: '01-state', inheritMode: 'template', hasOwnSave: true },
      });
      await waitForCondition(() => liveEvents().length >= 3, 1500, 'environment summary event');
      const envEvent = liveEvents()[2];
      assert.equal(environmentCalls, 1);
      assert.equal(envEvent.data.source, 'environment');
      assert.equal(envEvent.data.ok, true);
      assert.equal(envEvent.data.format, 'json');
      assert.equal(envEvent.data.reason, 'step-loaded');
      assert.equal(envEvent.data.exitCode, null);
      assert.deepEqual(envEvent.data.state, environmentSummary);

      environmentError = 'diagnostics exploded';
      const failed = await service.refreshNow({
        tutorial: 'summary-lab',
        step: '02-environment',
        generation: 4,
      });
      assert.equal(failed.changed, true);
      assert.equal(failed.event.data.source, 'environment');
      assert.equal(failed.event.data.ok, false);
      assert.equal(failed.event.data.state, null);
      assert.equal(failed.event.data.error, 'diagnostics exploded');

      saveService.activeStep = null;
      eventBus.publish({
        type: TUTORIAL_EVENT.WORKSPACE_CHANGED,
        tutorialId: 'summary-lab',
        stepId: '02-environment',
        generation: 4,
        data: { reason: 'external-change' },
      });
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(liveEvents().length, 4, 'inactive steps do not probe built-in sources');
    } finally {
      service.dispose();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('DiagnosticsService summarizes environment probes and Python selection', async () => {
  const applied = [];
  const selection = {
    key: 'conda:ml',
    type: 'conda',
    name: 'ml',
    python: '/opt/conda/envs/ml/bin/python3',
    binDir: '/opt/conda/envs/ml/bin',
    envDir: '/opt/conda/envs/ml',
    version: '3.11.15',
    ipykernel: true,
    jupyterClient: true,
  };
  const service = new DiagnosticsService({
    packageService: {
      async loadTutorial(id) {
        return {
          id,
          version: '1.0.0',
          source_key: id,
          source_type: 'development',
          language: 'python',
          runtime_requirements: {
            platform: 'linux',
            capabilities: ['tty'],
            commands: { gcc: '>=13' },
            packages: { python: { numpy: '>=2' } },
          },
        };
      },
      tutorialsDir: '/tutorials',
    },
    runtimeManager: {
      getActiveProviderKind: () => 'local',
      getActiveProvider: () => null,
      describeSession: () => ({ provider: 'local', session_ready: true }),
      getSelectedProviderKind: () => 'local',
      async probe(_kind, options) {
        assert.equal(options.requirements.commands.gcc, '>=13');
        return {
          ok: false,
          reason: 'local-tools-missing',
          capabilities: { interactiveTerminal: true, exec: true },
          details: {
            platform: 'linux',
            checks: [{
              name: 'gcc',
              version: '12.2.0',
              found: true,
              requirement: '>=13',
              satisfied: false,
            }],
            package_checks: [{
              key: 'python:numpy',
              manager: 'python',
              name: 'numpy',
              version: '1.24.0',
              found: true,
              requirement: '>=2',
              satisfied: false,
            }],
          },
        };
      },
    },
    workspaceService: { describe: () => ({}) },
    sshRuntimeProvider: { describeConnection: () => ({ connected: false }) },
    playerPayload: () => ({}),
    pythonEnvironment: {
      async applyForTutorial(id) { applied.push(id); },
      async getSelection(id) {
        assert.equal(id, 'py-lab');
        return selection;
      },
    },
  });
  const summary = await service.getEnvironmentSummary('py-lab');
  assert.deepEqual(applied, ['py-lab']);
  assert.deepEqual(summary, {
    provider: 'local',
    selected_environment: 'local',
    session_ready: true,
    platform: 'linux',
    ready: false,
    status: 'blocked',
    issues: [
      { code: 'version_mismatch', kind: 'tool', name: 'gcc', requirement: '>=13' },
      {
        code: 'version_mismatch',
        kind: 'package',
        manager: 'python',
        name: 'numpy',
        requirement: '>=2',
      },
    ],
    checks: [{
      name: 'gcc',
      version: '12.2.0',
      found: true,
      requirement: '>=13',
      satisfied: false,
    }],
    package_checks: [{
      key: 'python:numpy',
      manager: 'python',
      name: 'numpy',
      version: '1.24.0',
      found: true,
      requirement: '>=2',
      satisfied: false,
    }],
    uses_python: true,
    python_environment: {
      key: 'conda:ml',
      type: 'conda',
      name: 'ml',
      python: '/opt/conda/envs/ml/bin/python3',
      bin_dir: '/opt/conda/envs/ml/bin',
      version: '3.11.15',
      ipykernel: true,
      jupyter_client: true,
    },
  });

  const offline = await new DiagnosticsService({
    packageService: {
      async loadTutorial(id) {
        return { id, language: 'shell', runtime_requirements: null };
      },
    },
    runtimeManager: {
      getActiveProviderKind: () => null,
      describeSession: () => ({ provider: null, session_ready: false }),
      getSelectedProviderKind: () => null,
      async probe() { return null; },
    },
    workspaceService: { describe: () => ({}) },
    sshRuntimeProvider: { describeConnection: () => ({ connected: false }) },
    playerPayload: () => ({}),
  }).getEnvironmentSummary('offline');
  assert.equal(offline.provider, null);
  assert.equal(offline.session_ready, false);
  assert.equal(offline.ready, false);
  assert.equal(offline.status, 'offline');
  assert.deepEqual(offline.issues, [{ code: 'offline' }]);
  assert.deepEqual(offline.checks, []);
  assert.deepEqual(offline.package_checks, []);
  assert.equal(offline.python_environment, null);
});

await test('RuntimeTrace bounds capacity, aggregates stats and filters since', () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 20 });
  trace.setSimulation({ enabled: true, delayMs: 12 });
  for (let i = 1; i <= 25; i++) {
    trace.record({
      provider: 'local',
      op: 'exec',
      reason: 'http:GET /api/test',
      durationMs: i,
      bytes: 10,
      ok: i !== 25,
    });
  }
  assert.equal(trace.seq, 25);
  assert.equal(trace.entries.length, 20);
  assert.equal(trace.entries[0].seq, 6);
  const stats = trace.stats();
  assert.equal(stats.retained, 20);
  assert.equal(stats.byProvider.local.count, 20);
  assert.equal(stats.byOp.exec.count, 20);
  assert.equal(stats.byOp.exec.errors, 1);
  assert.equal(stats.byOp.exec.bytes, 200);
  assert.equal(stats.byReason['http:GET /api/test'].count, 20);
  const since = trace.snapshot({ since: 22, limit: 200 });
  assert.deepEqual(since.entries.map(entry => entry.seq), [23, 24, 25]);
  assert.equal(since.simulation.enabled, true);
  assert.equal(since.simulation.delayMs, 12);
  assert.equal(trace.snapshot({ limit: 5 }).entries.length, 5);
  trace.clear();
  assert.equal(trace.entries.length, 0);
  assert.equal(trace.seq, 25);
  const disabled = new RuntimeTrace({ enabled: false });
  assert.equal(disabled.record({ op: 'exec' }), null);
  assert.equal(disabled.snapshot().enabled, false);
  assert.equal(disabled.snapshot().entries.length, 0);
});

await test('RuntimeInstrumentation traces logical ops and delays only transport ops', async () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 50 });
  let execCalls = 0;
  let prepareCalls = 0;
  const raw = {
    workspaceDir: CANONICAL_WORKSPACE,
    lifecycleEpoch: 1,
    async prepareSession() {
      prepareCalls += 1;
      return true;
    },
    async exec(cmdArray) {
      execCalls += 1;
      return { stdout: `${cmdArray.join(' ')}\n`, stderr: '', exitCode: 0 };
    },
    async readFiles() {
      return [{ name: 'a.c', type: 'file', content: 'x' }];
    },
    async openProcess(cmdArray) {
      return { cmdArray, write() { return true; }, close() {} };
    },
    async statPreviewOutput() {
      return null;
    },
  };
  const session = instrumentRuntimeSession(raw, {
    trace,
    provider: 'simulated-ssh',
    simulateDelayMs: 15,
  });
  assert.notEqual(session, raw);
  assert.equal(runtimeProviderForSession(session), 'simulated-ssh');
  assert.equal(instrumentRuntimeSession(session, { trace, provider: 'ignored' }), session);
  assert.equal(session.exec, session.exec);
  const result = await withRuntimeTraceReason('smoke:call', () => (
    session.exec(['echo', 'hi'], { cwd: '/workspace' })
  ));
  assert.equal(result.exitCode, 0);
  const prepareStarted = performance.now();
  await session.prepareSession();
  const prepareElapsed = performance.now() - prepareStarted;
  assert.ok(prepareElapsed < 50, `prepareSession should not be delayed: ${prepareElapsed}`);
  const processStarted = performance.now();
  await withRuntimeTraceReason('smoke:open-process', () => (
    session.openProcess(['python3', '-u', '/workspace/bridge.py'])
  ));
  assert.ok(performance.now() - processStarted >= 14, 'openProcess should include simulated delay');
  const statMissing = await withRuntimeTraceReason('smoke:stat-missing', () => (
    session.statPreviewOutput('index.html')
  ));
  assert.equal(statMissing, null);
  const snap = trace.snapshot();
  assert.equal(snap.stats.byProvider['simulated-ssh'].count, 4);
  const execEntry = snap.entries.find(entry => entry.op === 'exec');
  const prepareEntry = snap.entries.find(entry => entry.op === 'prepareSession');
  const processEntry = snap.entries.find(entry => entry.op === 'openProcess');
  const statEntry = snap.entries.find(entry => entry.op === 'statPreviewOutput');
  assert.equal(statEntry.ok, true);
  assert.equal(statEntry.reason, 'smoke:stat-missing');
  assert.equal(statEntry.simulatedMs, 0);
  assert.equal(statEntry.detail, 'index.html → missing');
  assert.equal(execEntry.reason, 'smoke:call');
  assert.equal(execEntry.simulatedMs, 15);
  assert.ok(execEntry.durationMs >= 14, `exec should include simulated delay: ${execEntry.durationMs}`);
  assert.ok(execEntry.detail.includes('echo hi'));
  assert.equal(prepareEntry.simulatedMs, 0);
  assert.ok(prepareEntry.durationMs < execEntry.durationMs);
  assert.equal(processEntry.simulatedMs, 15);
  assert.equal(processEntry.reason, 'smoke:open-process');
  assert.ok(processEntry.detail.includes('bridge.py'));
  assert.equal(execCalls, 1);
  assert.equal(prepareCalls, 1);

  const brokenRaw = {
    lifecycleEpoch: 1,
    async exec() {
      throw new Error('boom');
    },
  };
  const broken = instrumentRuntimeSession(brokenRaw, { trace, provider: 'local' });
  await assert.rejects(() => broken.exec(['false']), /boom/);
  const errorEntry = trace.snapshot().entries.at(-1);
  assert.equal(errorEntry.provider, 'local');
  assert.equal(errorEntry.op, 'exec');
  assert.equal(errorEntry.ok, false);
  assert.equal(errorEntry.error, 'boom');
  assert.equal(errorEntry.simulatedMs, 0);
  assert.equal(errorEntry.reason, 'session:exec');
});

await test('RuntimeInstrumentation supports dynamic simulated delay', async () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 50 });
  let delayMs = 12;
  const raw = {
    workspaceDir: CANONICAL_WORKSPACE,
    lifecycleEpoch: 1,
    async prepareSession() {
      return true;
    },
    async exec() {
      return { stdout: 'ok\n', stderr: '', exitCode: 0 };
    },
  };
  const session = instrumentRuntimeSession(raw, {
    trace,
    provider: 'simulated-ssh',
    simulateDelayMs: () => delayMs,
  });
  const firstStart = performance.now();
  await withRuntimeTraceReason('smoke:dynamic-delay-1', () => session.exec(['echo', '1']));
  assert.ok(performance.now() - firstStart >= 11, 'dynamic delay should apply');
  delayMs = 0;
  const secondStart = performance.now();
  await withRuntimeTraceReason('smoke:dynamic-delay-2', () => session.exec(['echo', '2']));
  assert.ok(performance.now() - secondStart < 80, 'disabled dynamic delay should not wait');
  const entries = trace.snapshot().entries;
  const first = entries.find(entry => entry.reason === 'smoke:dynamic-delay-1');
  const second = entries.find(entry => entry.reason === 'smoke:dynamic-delay-2');
  assert.equal(first.simulatedMs, 12);
  assert.ok(first.durationMs >= 11);
  assert.equal(second.simulatedMs, 0);
});

await test('NotebookBridge traces control messages and applies simulated latency', async () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 50 });
  let delayMs = 12;
  let onStdout = null;
  const raw = {
    async openProcess(cmdArray, opts = {}) {
      onStdout = opts.onStdout;
      setTimeout(() => onStdout?.('{"type":"ready"}\n'), 0);
      return {
        cmdArray,
        write(line) {
          const message = JSON.parse(line);
          if (message.op === 'execute') {
            setTimeout(() => onStdout?.(`${JSON.stringify({
              type: 'cell_done',
              id: message.id,
              status: 'ok',
              execution_count: 1,
              outputs: [],
            })}\n`), 0);
          }
          if (message.op === 'restart') {
            setTimeout(() => onStdout?.(`${JSON.stringify({ type: 'restarted', id: message.id })}\n`), 0);
          }
          return true;
        },
        close() {},
      };
    },
  };
  const session = instrumentRuntimeSession(raw, { trace, provider: 'simulated-ssh' });
  const bridge = new NotebookBridge({
    session,
    scriptPath: '/tmp/bridge.py',
    python: 'python3',
    trace,
    getSimulatedLatencyMs: () => delayMs,
    onEvent: () => {},
    onExit: () => {},
    onErrorEvent: () => {},
  });
  try {
    await bridge.start();
    const execStarted = performance.now();
    const result = await withRuntimeTraceReason('smoke:notebook-exec', () => bridge.execute({
      id: 'cell-smoke',
      code: 'print(1)',
      onEvent: () => {},
    }));
    assert.equal(result.status, 'ok');
    assert.ok(performance.now() - execStarted >= 11, 'notebook execute should be delayed');

    const restartStarted = performance.now();
    await withRuntimeTraceReason('smoke:notebook-restart', () => bridge.restart());
    assert.ok(performance.now() - restartStarted >= 11, 'notebook restart should be delayed');

    delayMs = 0;
    const interruptStarted = performance.now();
    assert.equal(await withRuntimeTraceReason('smoke:notebook-interrupt', () => bridge.interrupt()), true);
    assert.ok(performance.now() - interruptStarted < 60, 'zero delay should not wait');

    const entries = trace.snapshot().entries;
    const executeEntry = entries.find(entry => entry.op === 'notebookExecute');
    assert.equal(executeEntry.provider, 'simulated-ssh');
    assert.equal(executeEntry.reason, 'smoke:notebook-exec');
    assert.equal(executeEntry.simulatedMs, 12);
    assert.ok(executeEntry.detail.includes('cell-smoke'));
    assert.ok(executeEntry.detail.includes('8 B'));
    const restartEntry = entries.find(entry => entry.op === 'notebookRestart');
    assert.equal(restartEntry.reason, 'smoke:notebook-restart');
    assert.equal(restartEntry.simulatedMs, 12);
    assert.equal(restartEntry.ok, true);
    const interruptEntry = entries.find(entry => entry.op === 'notebookInterrupt');
    assert.equal(interruptEntry.reason, 'smoke:notebook-interrupt');
    assert.equal(interruptEntry.simulatedMs, 0);
    assert.equal(interruptEntry.ok, true);
  } finally {
    await bridge.close({ force: true }).catch(() => {});
  }
});

await test('SimulatedSshRuntimeProvider uses copy strategy and isolated workspace paths', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-simssh-'));
  try {
    const provider = new SimulatedSshRuntimeProvider({
      workspaceDir: path.join(tmp, 'logical-ws'),
      hostSavesDir: path.join(tmp, 'saves'),
      runtimeStateDir: path.join(tmp, 'state'),
    });
    const plan = provider.planSession({});
    assert.equal(plan.workspaceStrategy.kind, WORKSPACE_STRATEGY_KINDS.COPY);
    assert.equal(plan.workspaceStrategy.reason, 'simulated-ssh');
    assert.equal(plan.workspaceStrategy.fallback, false);
    assert.match(plan.fingerprint, /^simulated-ssh\|/);
    assert.equal(provider.capabilities().nativeWatch, false);
    assert.equal(provider.session instanceof SimulatedSshRuntimeSession, true);
    const session = provider.session;
    const expectedWorkspace = path.join(tmp, 'state', 'simulated-ssh', 'workspace');
    assert.equal(session.workspaceLink, expectedWorkspace);
    session.rcFile = path.join(tmp, 'bashrc');
    await session.prepareSession();
    const scriptPath = session.tempScriptPath('02-gates', 'test');
    assert.ok(
      scriptPath.startsWith(path.join(tmp, 'state', 'simulated-ssh', 'simulated-ssh-tmp')),
      scriptPath
    );
    const uploaded = await session.uploadScript(`echo ${CANONICAL_WORKSPACE}\n`, scriptPath);
    assert.equal(uploaded.path, scriptPath);
    const written = await fs.readFile(scriptPath, 'utf8');
    assert.ok(written.includes(session.workspaceLink));
    assert.ok(!written.includes(CANONICAL_WORKSPACE));
    const echoed = await session.exec(['echo', CANONICAL_WORKSPACE]);
    assert.equal(echoed.stdout.trim(), session.workspaceLink);
    await session.pointWorkspace(path.join(tmp, 'other'));
    assert.equal(session.workspaceLink, expectedWorkspace);
    await fs.access(session.workspaceLink);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});


await test('CommandScriptDeployment caches scripts per session only when enabled', async () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 100 });
  const makeSession = () => {
    const uploads = [];
    const raw = {
      lifecycleEpoch: 1,
      tempScriptPath(stepId, commandId) {
        return `/remote/${stepId}.${commandId}.sh`;
      },
      async uploadScript(script, remotePath) {
        uploads.push({ script, remotePath });
        return { path: remotePath };
      },
    };
    const session = instrumentRuntimeSession(raw, { trace, provider: 'simulated-ssh' });
    return { session, uploads };
  };
  const uploadEntries = () => trace.snapshot().entries.filter(entry => entry.op === 'uploadScript');

  const eager = makeSession();
  const onExec = new CommandScriptDeployment({ mode: SCRIPT_DEPLOY_MODES.ON_EXEC, trace });
  const eagerArgs = { session: eager.session, stepId: 's', commandId: 'c', script: 'echo 1' };
  await onExec.ensureScript(eagerArgs);
  await onExec.ensureScript(eagerArgs);
  assert.equal(eager.uploads.length, 2);
  assert.equal(uploadEntries().length, 2);

  const cached = makeSession();
  const cache = new CommandScriptDeployment({ mode: SCRIPT_DEPLOY_MODES.SESSION_CACHE, trace });
  const cacheArgs = { session: cached.session, stepId: 's', commandId: 'c', script: 'echo 2' };
  const first = await cache.ensureScript(cacheArgs);
  const second = await cache.ensureScript(cacheArgs);
  assert.deepEqual(first, { path: '/remote/s.c.sh', uploaded: true, skipped: false });
  assert.deepEqual(second, { path: '/remote/s.c.sh', uploaded: false, skipped: true });
  assert.equal(cached.uploads.length, 1);
  const skipped = uploadEntries().filter(entry => entry.skipped);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].provider, 'simulated-ssh');
  assert.match(skipped[0].detail, /session cache hit/);

  const changed = await cache.ensureScript({ ...cacheArgs, script: 'echo 3' });
  assert.equal(changed.uploaded, true);
  assert.equal(cached.uploads.length, 2);
  const otherPath = await cache.ensureScript({ ...cacheArgs, commandId: 'd', script: 'echo 3' });
  assert.equal(otherPath.path, '/remote/s.d.sh');
  assert.equal(otherPath.uploaded, true);
  assert.equal(cached.uploads.length, 3);

  const another = makeSession();
  const fresh = await cache.ensureScript({ ...cacheArgs, session: another.session, script: 'echo 3' });
  assert.equal(fresh.uploaded, true);
  assert.equal(another.uploads.length, 1);
  assert.equal(eager.session.lifecycleEpoch, 1);
});

await test('session cache invalidates on lifecycle epoch change and explicit reset', async () => {
  const trace = new RuntimeTrace({ enabled: true, capacity: 50 });
  const uploads = [];
  const raw = {
    lifecycleEpoch: 1,
    tempScriptPath(stepId, commandId) {
      return `/remote/${stepId}.${commandId}.sh`;
    },
    async uploadScript(script, remotePath) {
      uploads.push(remotePath);
      return { path: remotePath };
    },
  };
  const session = instrumentRuntimeSession(raw, { trace, provider: 'simulated-ssh' });
  const cache = new CommandScriptDeployment({ mode: SCRIPT_DEPLOY_MODES.SESSION_CACHE, trace });
  const args = { session, stepId: 's', commandId: 'c', script: 'echo 2' };
  assert.equal((await cache.ensureScript(args)).uploaded, true);
  assert.equal((await cache.ensureScript(args)).uploaded, false);
  session.lifecycleEpoch += 1;
  assert.equal((await cache.ensureScript(args)).uploaded, true);
  assert.equal(uploads.length, 2);
  cache.invalidate(session);
  assert.equal((await cache.ensureScript(args)).uploaded, true);
  assert.equal(uploads.length, 3);

  assert.equal(cache.mode, SCRIPT_DEPLOY_MODES.SESSION_CACHE);
  assert.equal(cache.setMode(SCRIPT_DEPLOY_MODES.ON_EXEC), SCRIPT_DEPLOY_MODES.ON_EXEC);
  assert.equal((await cache.ensureScript(args)).uploaded, true);
  assert.equal(uploads.length, 4);
  assert.equal(cache.setMode(SCRIPT_DEPLOY_MODES.SESSION_CACHE), SCRIPT_DEPLOY_MODES.SESSION_CACHE);
  assert.equal((await cache.ensureScript(args)).uploaded, true);
  assert.equal(uploads.length, 5);
  assert.equal((await cache.ensureScript(args)).uploaded, false);
  assert.equal(uploads.length, 5);

  const sshSession = new SshRuntimeSession({ provider: null, logicalWorkspace: CANONICAL_WORKSPACE });
  const epochBefore = sshSession.lifecycleEpoch;
  await sshSession.dispose();
  assert.equal(sshSession.lifecycleEpoch, epochBefore + 1);
});

await test('config binds to loopback by default and warns on non-loopback host', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.port, 3000);
  assert.equal(loadConfig({ HOST: '  ' }).host, '127.0.0.1');
  assert.equal(loadConfig({ HOST: ' 0.0.0.0 ' }).host, '0.0.0.0');
  for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', '::1', '[::1]']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ['0.0.0.0', '::', '192.168.1.10', 'example.test', '']) {
    assert.equal(isLoopbackHost(host), false, host);
  }

  const logs = [];
  const warns = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    logBootBanner({ ensured: {}, config: { ...defaults, port: 3456 } });
    assert.match(logs.join('\n'), /http:\/\/localhost:3456/);
    assert.equal(warns.length, 0);

    logs.length = 0;
    logBootBanner({ ensured: {}, config: { ...defaults, host: '0.0.0.0', port: 3456 } });
    assert.match(logs.join('\n'), /http:\/\/0\.0\.0\.0:3456/);
    assert.match(warns.join('\n'), /no authentication/);

    logs.length = 0;
    warns.length = 0;
    logBootBanner({ ensured: {}, config: { ...defaults, host: '::', port: 3456 } });
    assert.match(logs.join('\n'), /http:\/\/\[::\]:3456/);
    assert.match(warns.join('\n'), /no authentication/);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

await test('default tutorials dir contains builtin welcome tutorial', async () => {
  const defaults = loadConfig({});
  assert.equal(defaults.tutorialsDir, path.join(ROOT, 'builtin-tutorials'));
  const packageService = new PackageService({ tutorialsDir: defaults.tutorialsDir });
  const summaries = await packageService.listTutorialSummaries();
  assert.ok(summaries.some(item => item.id === 'welcome-lab-zh-hans' && item.locale === 'zh-Hans'));
  assert.ok(summaries.some(item => item.id === 'welcome-lab-en' && item.locale === 'en'));
  const tutorial = await packageService.loadTutorial('welcome-lab-zh-hans');
  assert.equal(tutorial.id, 'welcome-lab-zh-hans');
  assert.equal(tutorial.locale, 'zh-Hans');
  assert.equal(tutorial.steps.length, 4);
  const english = await packageService.loadTutorial('welcome-lab-en');
  assert.equal(english.id, 'welcome-lab-en');
  assert.equal(english.locale, 'en');
  assert.equal(english.title, 'Welcome to MultiLab');
  assert.equal(english.steps.length, 4);
});

await test('createServices wires simulated SSH latency, trace and script deploy mode', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-simssh-services-'));
  let services = null;
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
      MULTILAB_SIMULATE_SSH: '1',
      MULTILAB_SIMULATE_SSH_MS: '10',
      MULTILAB_SCRIPT_DEPLOY: 'session-cache',
    });
    assert.equal(config.simulateSsh, true);
    assert.equal(config.simulatedSshLatencyMs, 10);
    assert.equal(config.scriptDeployMode, 'session-cache');
    assert.equal(config.devTools, true);
    services = createServices(config, { localLabSupported: () => true });
    services.localRuntimeProvider.session.rcFile = path.join(tmp, 'bashrc');
    const ensured = await services.runtimeManager.ensureForProvider('local');
    assert.equal(ensured.session, services.localRuntimeProvider.session);
    assert.equal(runtimeProviderForSession(ensured.session), 'simulated-ssh');
    assert.equal(services.scriptDeployment.mode, SCRIPT_DEPLOY_MODES.SESSION_CACHE);
    assert.equal(services.workspaceService.describe().kind, WORKSPACE_STRATEGY_KINDS.COPY);
    const player = services.playerPayload();
    assert.equal(player.simulated_ssh, true);
    assert.equal(player.simulated_ssh_latency_ms, 10);
    assert.equal(player.dev_tools, true);

    const started = performance.now();
    const result = await withRuntimeTraceReason('smoke:sim-ssh', () => (
      ensured.session.exec(['echo', 'ok'])
    ));
    const elapsed = performance.now() - started;
    assert.equal(result.stdout.trim(), 'ok');
    assert.ok(elapsed >= 9, `simulated delay applied: ${elapsed}`);
    const snap = services.runtimeTrace.snapshot();
    assert.equal(snap.simulation.enabled, true);
    assert.equal(snap.simulation.delayMs, 10);
    const entry = snap.entries.find(item => (
      item.reason === 'smoke:sim-ssh' && item.op === 'exec'
    ));
    assert.ok(entry, JSON.stringify(snap.entries.slice(-5)));
    assert.equal(entry.provider, 'simulated-ssh');
    assert.equal(entry.simulatedMs, 10);
    assert.ok(entry.durationMs >= 9, `entry duration: ${entry.durationMs}`);
  } finally {
    await services?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('DevRuntimeSettings updates local provider, delay, cache and polling knobs', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-dev-settings-'));
  let services = null;
  let unsupported = null;
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    services = createServices(config, { localLabSupported: () => true });
    const initial = services.devSettings.snapshot();
    assert.equal(initial.simulate_ssh, false);
    assert.equal(initial.simulated_ssh_latency_ms, 120);
    assert.equal(initial.script_deploy_mode, 'on-exec');
    assert.equal(initial.tool_version_cache_ttl_ms, 60000);
    assert.equal(initial.find_poll_interval_ms, null);
    assert.equal(initial.local_lab_supported, true);
    assert.equal(services.runtimeManager.getProvider('local'), services.nativeLocalProvider);

    const updated = await services.devSettings.update({
      simulate_ssh: true,
      simulated_ssh_latency_ms: 30,
      script_deploy_mode: 'session-cache',
      tool_version_cache_ttl_ms: 0,
      find_poll_interval_ms: 1000,
    });
    assert.equal(updated.runtime_changed, false);
    assert.equal(updated.dev.simulate_ssh, true);
    assert.equal(updated.dev.simulated_ssh_latency_ms, 30);
    assert.equal(updated.dev.active_local_provider, 'simulated-ssh');
    assert.equal(services.runtimeManager.getProvider('local'), services.simulatedLocalProvider);
    assert.equal(services.runtimeTrace.snapshot().simulation.enabled, true);
    assert.equal(services.runtimeTrace.snapshot().simulation.delayMs, 30);
    assert.equal(services.scriptDeployment.mode, SCRIPT_DEPLOY_MODES.SESSION_CACHE);
    assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 0);
    assert.equal(services.simulatedLocalProvider.toolVersionCacheTtlMs, 0);
    assert.equal(services.workspaceService.getFindPollIntervalMs(), 1000);
    assert.equal(services.playerPayload().simulated_ssh, false);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 0);

    services.localRuntimeProvider.session.rcFile = path.join(tmp, 'bashrc');
    await services.runtimeManager.ensureForProvider('local');
    assert.equal(services.playerPayload().simulated_ssh, true);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 30);

    const restored = await services.devSettings.update({
      simulate_ssh: false,
      simulated_ssh_latency_ms: 120,
      script_deploy_mode: 'on-exec',
      tool_version_cache_ttl_ms: 60000,
      find_poll_interval_ms: null,
    });
    assert.equal(restored.runtime_changed, true);
    assert.equal(restored.dev.active_local_provider, 'local');
    assert.equal(services.playerPayload().simulated_ssh, false);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 0);
    assert.equal(services.runtimeManager.getProvider('local'), services.nativeLocalProvider);
    assert.equal(services.runtimeTrace.snapshot().simulation.enabled, false);
    assert.equal(services.runtimeTrace.snapshot().simulation.delayMs, 0);
    assert.equal(services.scriptDeployment.mode, SCRIPT_DEPLOY_MODES.ON_EXEC);
    assert.equal(services.nativeLocalProvider.toolVersionCacheTtlMs, 60000);
    assert.equal(services.workspaceService.getFindPollIntervalMs(), null);

    await assert.rejects(
      () => services.devSettings.update({ simulated_ssh_latency_ms: -1 }),
      error => error.code === 'invalid_request' && error.statusCode === 400
    );
    await assert.rejects(
      () => services.devSettings.update({ script_deploy_mode: 'bogus' }),
      error => error.code === 'invalid_request' && error.statusCode === 400
    );

    const unsupportedConfig = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'unsupported-state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    unsupported = createServices(unsupportedConfig, { localLabSupported: () => false });
    await assert.rejects(
      () => unsupported.devSettings.update({ simulate_ssh: true }),
      error => error.code === 'local_unsupported' && error.statusCode === 409
    );
  } finally {
    await services?.runtimeManager.clearSession().catch(() => {});
    await unsupported?.runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('simulated SSH and real SSH transitions keep one active runtime', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-runtime-transitions-'));
  let services = null;
  try {
    const config = loadConfig({
      RUNTIME_STATE_DIR: path.join(tmp, 'state'),
      TUTORIALS_DIR,
      PORT: '0',
    });
    services = createServices(config, { localLabSupported: () => true });
    const ssh = services.sshRuntimeProvider;
    const stubSshSession = (session) => {
      session.prepareSession = async () => {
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
      reason: 'transition-test',
      details: { platform: 'linux', workspace: '/ws' },
      capabilities: {
        interactiveTerminal: true,
        capturedCommands: true,
        exec: true,
        workspaceRetarget: false,
        nativeWatch: false,
      },
    });

    const diagnostics = () => services.diagnosticsService.getDiagnostics('c-debug-lab');
    const render = (data) => renderDiagnosticsView({
      ...data,
      package: { id: 'c-debug-lab', version: '1.0.0' },
    }, {});
    const localSection = (html) => {
      const start = html.indexOf('id="diag-local"');
      const end = html.indexOf('id="diag-ssh"');
      return start >= 0 && end > start ? html.slice(start, end) : '';
    };

    assert.equal(services.playerPayload().simulated_ssh, false);
    const enabled = await services.devSettings.update({
      simulate_ssh: true,
      simulated_ssh_latency_ms: 30,
    });
    assert.equal(enabled.runtime_changed, false);
    assert.equal(enabled.dev.simulate_ssh, true);
    assert.equal(services.playerPayload().simulated_ssh, false);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 0);
    let data = await diagnostics();
    assert.equal(data.runtime.provider, null);
    assert.equal(data.runtime.simulated_ssh, false);
    assert.equal(data.runtime.simulated_ssh_latency_ms, 0);
    assert.equal(data.player.simulated_ssh, false);

    await services.runtimeCoordinator.selectLocal('c-debug-lab', null);
    assert.equal(services.runtimeManager.getActiveProviderKind(), 'local');
    assert.equal(services.playerPayload().simulated_ssh, true);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 30);
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'local');
    assert.equal(data.runtime.session_ready, true);
    assert.equal(data.runtime.simulated_ssh, true);
    assert.equal(data.runtime.simulated_ssh_latency_ms, 30);
    assert.equal(data.connection.connected, false);
    let html = render(data);
    assert.ok(html.includes('在本机运行'));
    assert.ok(html.includes('开发模式：本机模拟 SSH'));
    assert.ok(localSection(html).includes('运行中'));
    assert.equal(html.includes('>已连接</span>'), false);

    const connected = await services.runtimeCoordinator.connectSsh({
      host: '127.0.0.1',
      port: 22,
      username: 'lab',
      password: 'secret',
    }, 'c-debug-lab');
    assert.equal(connected.connection.connected, true);
    assert.equal(services.runtimeManager.getActiveProviderKind(), 'ssh');
    assert.equal(services.runtimeManager.getSelectedProviderKind(), 'ssh');
    assert.equal(services.playerPayload().simulated_ssh, false);
    assert.equal(services.playerPayload().simulated_ssh_latency_ms, 0);
    assert.equal(services.simulatedLocalProvider.session.ready, false);
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'ssh');
    assert.equal(data.runtime.session_ready, true);
    assert.equal(data.runtime.simulated_ssh, false);
    assert.equal(data.runtime.simulated_ssh_latency_ms, 0);
    assert.equal(data.connection.connected, true);
    assert.equal(data.player.simulated_ssh, false);
    html = render(data);
    assert.ok(html.includes('已连接远程实验机'));
    assert.ok(html.includes('>已连接</span>'));
    assert.equal(html.includes('开发模式：本机模拟 SSH'), false);
    assert.equal(html.includes('本机运行中'), false);
    assert.ok(localSection(html).includes('未启用'));
    assert.equal(localSection(html).includes('运行中'), false);

    const disabled = await services.devSettings.update({ simulate_ssh: false });
    assert.equal(disabled.runtime_changed, false);
    assert.equal(disabled.provider, 'ssh');
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'ssh');
    assert.equal(data.runtime.simulated_ssh, false);
    assert.equal(data.connection.connected, true);
    const enabledAgain = await services.devSettings.update({ simulate_ssh: true });
    assert.equal(enabledAgain.runtime_changed, false);
    assert.equal(enabledAgain.provider, 'ssh');
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'ssh');
    assert.equal(data.runtime.simulated_ssh, false);
    assert.equal(data.connection.connected, true);

    await services.runtimeCoordinator.selectLocal('c-debug-lab', null);
    assert.equal(services.runtimeManager.getActiveProviderKind(), 'local');
    assert.equal(services.sshRuntimeProvider.describeConnection().connected, false);
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'local');
    assert.equal(data.runtime.simulated_ssh, true);
    assert.equal(data.connection.connected, false);
    html = render(data);
    assert.ok(html.includes('开发模式：本机模拟 SSH'));
    assert.ok(localSection(html).includes('运行中'));
    assert.equal(html.includes('>已连接</span>'), false);

    const originalFlush = services.workspaceService.flushLabToHost.bind(services.workspaceService);
    let failFlush = true;
    services.workspaceService.flushLabToHost = async (...args) => {
      if (failFlush) {
        failFlush = false;
        throw new Error('flush failed');
      }
      return originalFlush(...args);
    };
    await assert.rejects(
      () => services.runtimeCoordinator.connectSsh({
        host: '127.0.0.1',
        port: 22,
        username: 'lab',
        password: 'secret',
      }, 'c-debug-lab'),
      /flush failed/
    );
    services.workspaceService.flushLabToHost = originalFlush;
    assert.equal(services.runtimeManager.getActiveProviderKind(), 'local');
    assert.equal(services.sshRuntimeProvider.describeConnection().connected, false);
    data = await diagnostics();
    assert.equal(data.runtime.provider, 'local');
    assert.equal(data.runtime.simulated_ssh, true);
    assert.equal(data.connection.connected, false);

    await services.runtimeCoordinator.disconnectSsh('c-debug-lab');
    assert.equal(services.runtimeManager.getActiveProviderKind(), null);
    assert.equal(services.runtimeManager.getSelectedProviderKind(), null);
    assert.equal(services.sshRuntimeProvider.describeConnection().connected, false);
    assert.equal(services.playerPayload().simulated_ssh, false);
    data = await diagnostics();
    assert.equal(data.runtime.provider, null);
    assert.equal(data.runtime.simulated_ssh, false);
  } finally {
    await services?.runtimeManager.clearSession().catch(() => {});
    await services?.sshRuntimeProvider.disconnect().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('diagnostics view never shows local active and SSH connected at the same time', () => {
  const localSectionHtml = (html) => {
    const start = html.indexOf('id="diag-local"');
    const end = html.indexOf('id="diag-ssh"');
    return start >= 0 && end > start ? html.slice(start, end) : '';
  };
  const base = {
    package: { id: 'pkg', version: '1.0.0' },
    player: { platform: 'linux', local_lab_supported: true },
  };
  const sshHtml = renderDiagnosticsView({
    ...base,
    runtime: {
      provider: 'ssh',
      session_ready: true,
      simulated_ssh: false,
      probe: { ok: true, details: { platform: 'linux', workspace: '/remote' } },
      workspace: { hostPath: '/remote' },
    },
    connection: { connected: true, ready: true, host: 'lab.example', username: 'student', port: 22 },
  }, {});
  assert.ok(sshHtml.includes('已连接远程实验机'));
  assert.ok(sshHtml.includes('>已连接</span>'));
  assert.ok(localSectionHtml(sshHtml).includes('未启用'));
  assert.equal(localSectionHtml(sshHtml).includes('运行中'), false);
  assert.equal(sshHtml.includes('开发模式：本机模拟 SSH'), false);
  assert.equal(sshHtml.includes('id="local-exit"'), false);

  const staleConnection = renderDiagnosticsView({
    ...base,
    runtime: {
      provider: 'local',
      session_ready: true,
      simulated_ssh: true,
      probe: { ok: true, details: { platform: 'linux', workspace: '/local' } },
      workspace: { hostPath: '/local' },
    },
    connection: { connected: true, ready: true, host: 'lab.example', username: 'student', port: 22 },
  }, {});
  assert.ok(staleConnection.includes('在本机运行'));
  assert.ok(localSectionHtml(staleConnection).includes('运行中'));
  assert.ok(staleConnection.includes('开发模式：本机模拟 SSH'));
  assert.equal(staleConnection.includes('>已连接</span>'), false);
  assert.equal(staleConnection.includes('id="ssh-disconnect"'), false);
  assert.ok(localSectionHtml(staleConnection).includes('id="local-exit"'));
  assert.ok(localSectionHtml(staleConnection).includes('退出本机'));

  const wrongFlag = renderDiagnosticsView({
    ...base,
    runtime: {
      provider: 'ssh',
      session_ready: true,
      simulated_ssh: true,
      probe: { ok: true, details: { platform: 'linux', workspace: '/remote' } },
      workspace: { hostPath: '/remote' },
    },
    connection: { connected: true, ready: true, host: 'lab.example', username: 'student', port: 22 },
  }, {});
  assert.ok(wrongFlag.includes('已连接远程实验机'));
  assert.equal(wrongFlag.includes('开发模式：本机模拟 SSH'), false);
  assert.ok(localSectionHtml(wrongFlag).includes('未启用'));
});

await test('WorkspaceService.needsActivation skips clean active scope and retries after dirty or host changes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-activation-'));
  try {
    const { saveService, workspaceService, session } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    const scope = { tutorialId: 'c-debug-lab', stepId: HELLO_C.first, generation: loaded.generation };
    assert.equal(workspaceService.needsActivation(scope), true);
    await saveService.activateActiveStepWorkspace({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
    });
    assert.equal(workspaceService.needsActivation(scope), false);
    assert.equal(saveService.needsWorkspaceActivation({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
    }), false);

    const writesBeforeDirty = session.stats.writeFiles;
    const readsBeforeDirty = session.stats.readFiles;
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(workspaceService.needsActivation(scope), true);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(workspaceService.needsActivation(scope), false);
    assert.equal(session.stats.writeFiles, writesBeforeDirty, 'dirty flush does not rewrite unchanged lab files');
    assert.equal(session.stats.readFiles, readsBeforeDirty + 1, 'dirty activation reads lab changes back once');

    workspaceService.markHostFilesChanged({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first });
    assert.equal(workspaceService.needsActivation(scope), true);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(workspaceService.needsActivation(scope), false);

    assert.equal(workspaceService.needsActivation({
      ...scope,
      generation: loaded.generation + 1,
    }), true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('saving host archive only pushes to the lab when content differs from the current lab step', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-host-sync-'));
  try {
    const { saveService, workspaceService, session } = createSaveService(tmp);
    const loaded = await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const writes = session.stats.writeFiles;
    const reads = session.stats.readFiles;
    const original = loaded.files.find(file => file.name === 'hello.c').content;
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: original },
    ], { overwrite: true });
    assert.equal(workspaceService.needsActivation({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
      generation: loaded.generation,
    }), false);
    assert.equal(session.stats.writeFiles, writes, 'identical host save needs no lab write');
    assert.equal(session.stats.readFiles, reads, 'host save needs no lab read');

    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: `${original}\n// edited\n` },
    ], { overwrite: true });
    assert.equal(session.stats.writeFiles, writes, 'saving host archive must not push SSH');
    assert.equal(session.stats.readFiles, reads, 'saving host archive must not read SSH');
    assert.equal(workspaceService.needsHostPush({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
    }), true);
    await saveService.activateActiveStepWorkspace({
      tutorial: 'c-debug-lab',
      step: HELLO_C.first,
      generation: loaded.generation,
    });
    assert.equal(session.stats.writeFiles, writes + 1);
    const remote = await session.readFiles();
    assert.equal(
      toFileBytes(remote.find(file => file.name === 'hello.c').content).toString('utf8'),
      `${original}\n// edited\n`
    );
    assert.equal(workspaceService.needsActivation({
      tutorialId: 'c-debug-lab',
      stepId: HELLO_C.first,
      generation: loaded.generation,
    }), false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('returning to a step still occupying the lab does not rewrite it until another step takes the lab', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-return-step-'));
  try {
    const { saveService, workspaceService, session } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(session.stats.writeFiles, 1);

    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await session.writeFiles([{ name: 'hello.c', content: 'from-terminal\n' }], { clear: true });
    const writesAfterTerminal = session.stats.writeFiles;
    await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    const afterSwitchWrites = session.stats.writeFiles;
    assert.equal(afterSwitchWrites, writesAfterTerminal, 'entering another step does not activate the lab');
    assert.equal(session.stats.readFiles, 1, 'leaving a dirty lab step reads it back once');

    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.recordTestResult('c-debug-lab', HELLO_C.first, true);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(session.stats.writeFiles, afterSwitchWrites, 'unchanged step still in lab is not rewritten');

    await saveService.loadStepState('c-debug-lab', HELLO_C.keep);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.keep });
    assert.equal(session.stats.writeFiles, afterSwitchWrites + 1, 'operating another step takes over the lab');
    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    assert.equal(session.stats.writeFiles, afterSwitchWrites + 2, 'returning after another step ran rewrites step files');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('concurrent lab flushes share a single readFiles call', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-flush-once-'));
  try {
    const { saveService, workspaceService, session } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const reads = session.stats.readFiles;
    const results = await Promise.all([
      workspaceService.flushLabToHost({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }),
      workspaceService.flushLabToHost({ tutorialId: 'c-debug-lab', stepId: HELLO_C.first }),
    ]);
    assert.equal(session.stats.readFiles, reads + 1);
    assert.equal(results[0].skipped, false);
    assert.equal(results[1].skipped, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('waitForLabFlush waits for an in-flight readback before views reuse the host snapshot', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-wait-flush-'));
  try {
    const { saveService, workspaceService, session } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    await saveService.activateActiveStepWorkspace({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    const scope = { tutorialId: 'c-debug-lab', stepId: HELLO_C.first };
    const originalRead = session.readFiles.bind(session);
    let release;
    let markStarted;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { markStarted = resolve; });
    session.readFiles = async () => {
      const files = await originalRead();
      markStarted();
      await gate;
      return files;
    };
    const flush = workspaceService.flushLabToHost(scope);
    await started;
    let waited = false;
    const waiting = workspaceService.waitForLabFlush(scope).then(() => { waited = true; });
    await Promise.resolve();
    assert.equal(waited, false, 'waitForLabFlush must not resolve before the readback completes');
    assert.equal(workspaceService.isLabDirty(scope), true);
    release();
    await Promise.all([flush, waiting]);
    assert.equal(waited, true);
    assert.equal(workspaceService.isLabDirty(scope), false);
    await workspaceService.waitForLabFlush(scope);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('syncOpenFilesFromDisk coalesces bursts and keeps one trailing sync after in-flight request', async () => {
  const { state } = await import('../client/js/state.js');
  const { syncOpenFilesFromDisk } = await import('../client/js/editor-tabs.js');
  const prevFetch = globalThis.fetch;
  const prev = {
    currentTutorial: state.currentTutorial,
    currentStep: state.currentStep,
    stepLoading: state.stepLoading,
    currentFiles: state.currentFiles,
    activeFileIndex: state.activeFileIndex,
    stepLoadSeq: state.stepLoadSeq,
    currentStepAccess: state.currentStepAccess,
    editor: state.editor,
  };
  const makeResponse = (names) => ({
    ok: true,
    status: 200,
    json: async () => ({
      files: names.map(name => ({ name, exists: true, content: 'same\n', version: 'sha256:same' })),
    }),
  });
  try {
    state.currentTutorial = { id: 'sync-test', source_key: 'sync-test', steps: [{ id: 'step-1' }] };
    state.currentStep = 0;
    state.stepLoading = false;
    state.stepLoadSeq = 77;
    state.currentStepAccess = { generation: 1 };
    state.editor = null;
    state.activeFileIndex = 0;
    state.currentFiles = [{ name: 'a.c', content: 'same\n', originalContent: 'same\n', version: 'sha256:same' }];

    let calls = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(url, '/api/steps/check-files');
      calls += 1;
      const body = JSON.parse(init.body);
      return makeResponse(body.files);
    };
    await Promise.all([
      syncOpenFilesFromDisk(),
      syncOpenFilesFromDisk(),
      syncOpenFilesFromDisk(),
    ]);
    assert.equal(calls, 1, 'three calls in the coalesce window share one request');

    calls = 0;
    let releaseFirst = null;
    globalThis.fetch = (url, init) => {
      assert.equal(url, '/api/steps/check-files');
      calls += 1;
      const body = JSON.parse(init.body);
      const response = makeResponse(body.files);
      if (calls === 1) return new Promise(resolve => { releaseFirst = () => resolve(response); });
      return Promise.resolve(response);
    };
    const first = syncOpenFilesFromDisk();
    while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    const second = syncOpenFilesFromDisk();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(calls, 1, 'second request waits while the first request is in flight');
    releaseFirst();
    await Promise.all([first, second]);
    assert.equal(calls, 2, 'one trailing request runs after the in-flight request');
  } finally {
    globalThis.fetch = prevFetch;
    state.currentTutorial = prev.currentTutorial;
    state.currentStep = prev.currentStep;
    state.stepLoading = prev.stepLoading;
    state.currentFiles = prev.currentFiles;
    state.activeFileIndex = prev.activeFileIndex;
    state.stepLoadSeq = prev.stepLoadSeq;
    state.currentStepAccess = prev.currentStepAccess;
    state.editor = prev.editor;
  }
});

await test('refreshFileTree keeps a trailing refresh queued while a fetch is in flight', async () => {
  const { state } = await import('../client/js/state.js');
  const { refreshFileTree } = await import('../client/js/file-tree.js');
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  const prevWorkspaceRoot = state.workspaceRoot;
  const prevFetching = state.fileTreeFetching;
  const prevTutorial = state.currentTutorial;
  try {
    state.currentTutorial = { id: 'file-tree-test', default_panels: [{ type: 'editor' }], steps: [] };
    globalThis.document = {
      getElementById: (id) => (id === 'file-tree-body' ? { innerHTML: '' } : null),
    };
    state.workspaceRoot = '/home/student/workspace';
    state.fileTreeFetching = false;
    let calls = 0;
    let releaseFirst = null;
    const response = { ok: true, status: 200, json: async () => ({ entries: [] }) };
    globalThis.fetch = () => {
      calls += 1;
      if (calls === 1) return new Promise(resolve => { releaseFirst = () => resolve(response); });
      return Promise.resolve(response);
    };
    refreshFileTree(true);
    while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    refreshFileTree(false);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(calls, 1, 'refresh requested during fetch must not overlap or disappear');
    releaseFirst();
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(calls, 2, 'trailing refresh runs after the in-flight fetch settles');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    state.workspaceRoot = prevWorkspaceRoot;
    state.fileTreeFetching = prevFetching;
    state.currentTutorial = prevTutorial;
  }
});

await test('entriesReflectChanges matches added/removed paths against fetched entries', async () => {
  const { entriesReflectChanges, refreshFileTree, fileTreeReflectsChanges } = await import('../client/js/file-tree.js');
  const { state } = await import('../client/js/state.js');

  const entries = [{ relative: 'a.c' }, { relative: 'src' }, { relative: 'src/main.c' }];
  assert.equal(entriesReflectChanges(entries, { added: ['b.c'], removed: [] }), false);
  assert.equal(entriesReflectChanges(entries, { added: [], removed: ['b.c'] }), true);
  assert.equal(entriesReflectChanges(entries, { added: ['src'], removed: ['gone.c'] }), true);
  assert.equal(entriesReflectChanges(entries, { added: ['src'], removed: ['a.c'] }), false);
  assert.equal(entriesReflectChanges(entries, { added: [], removed: ['a.c'], truncated: true }), false);
  assert.equal(entriesReflectChanges(entries, { added: [], removed: [] }), false);
  assert.equal(entriesReflectChanges(entries, null), false);

  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  const prevWorkspaceRoot = state.workspaceRoot;
  const prevFetching = state.fileTreeFetching;
  const prevTutorial = state.currentTutorial;
  try {
    state.currentTutorial = { id: 'file-tree-test', default_panels: [{ type: 'editor' }], steps: [] };
    const body = { innerHTML: '', appendChild() {} };
    globalThis.document = {
      getElementById: (id) => (id === 'file-tree-body' ? body : null),
      createElement: () => ({
        classList: { add() {}, toggle() {} },
        style: { setProperty() {} },
        dataset: {},
        appendChild() {},
        addEventListener() {},
        textContent: '',
        title: '',
      }),
    };
    state.workspaceRoot = '/home/student/workspace';
    state.fileTreeFetching = false;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        entries: [{
          type: 'dir',
          relative: 'keep.c',
          path: '/home/student/workspace/keep.c',
          name: 'keep.c',
        }],
      }),
    });
    refreshFileTree(true);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(fileTreeReflectsChanges({ added: [], removed: ['a'] }), true,
      'removed path missing from fetched tree is already reflected');
    assert.equal(fileTreeReflectsChanges({ added: ['keep.c'], removed: [] }), true,
      'added path present in fetched tree is already reflected');
    assert.equal(fileTreeReflectsChanges({ added: ['new.c'], removed: [] }), false,
      'added path missing from fetched tree needs a refresh');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    state.workspaceRoot = prevWorkspaceRoot;
    state.fileTreeFetching = prevFetching;
    state.currentTutorial = prevTutorial;
  }
});

await test('externalChangeTouchesOpenFiles only syncs when a removed path can affect open files', async () => {
  const { externalChangeTouchesOpenFiles } = await import('../client/js/editor-tabs.js');
  const files = [{ name: 'hello.c' }, { name: 'src/main.c' }];
  assert.equal(externalChangeTouchesOpenFiles({ added: ['new.c'], removed: [] }, files), false);
  assert.equal(externalChangeTouchesOpenFiles({ added: ['new.c'], removed: ['unrelated'] }, files), false);
  assert.equal(externalChangeTouchesOpenFiles({ added: [], removed: ['hello.c'] }, files), true);
  assert.equal(externalChangeTouchesOpenFiles({ added: [], removed: ['src'] }, files), true);
  assert.equal(externalChangeTouchesOpenFiles({ added: [], removed: ['hello.c'], truncated: true }, files), true);
  assert.equal(externalChangeTouchesOpenFiles(null, files), true);
  assert.equal(externalChangeTouchesOpenFiles({ added: ['hello.c'] }, files), true);
});

await test('preview output parser handles markers, precedence, raw HTML and text', async () => {
  const { parsePreviewOutput } = await import('../client/js/preview-controller.js');
  assert.deepEqual(parsePreviewOutput('plain output'), { kind: 'text', text: 'plain output' });
  assert.deepEqual(parsePreviewOutput(''), { kind: 'text', text: '' });
  assert.deepEqual(parsePreviewOutput(undefined), { kind: 'text', text: '' });
  assert.deepEqual(
    parsePreviewOutput('  <div class="x">raw</div>'),
    { kind: 'html', html: '  <div class="x">raw</div>' }
  );
  assert.deepEqual(
    parsePreviewOutput('MULTILAB_PREVIEW_HTML\n  <p>hi</p>  '),
    { kind: 'html', html: '<p>hi</p>' }
  );
  assert.deepEqual(
    parsePreviewOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:5173/'),
    { kind: 'url', url: 'http://127.0.0.1:5173/' }
  );
  assert.deepEqual(
    parsePreviewOutput('MULTILAB_PREVIEW_HTML\n<div>x</div>\nMULTILAB_PREVIEW_URL=https://example.test'),
    { kind: 'html', html: '<div>x</div>\nMULTILAB_PREVIEW_URL=https://example.test' }
  );
  assert.deepEqual(
    parsePreviewOutput('MULTILAB_PREVIEW_URL=javascript:alert(1)'),
    { kind: 'text', text: 'MULTILAB_PREVIEW_URL=javascript:alert(1)' }
  );
  assert.deepEqual(
    parsePreviewOutput('MULTILAB_PREVIEW_URL=http://example.test/a.js\nplain'),
    { kind: 'url', url: 'http://example.test/a.js' }
  );
});

await test('injectPreviewBase handles missing head/html, authored base and attribute escaping', async () => {
  const { injectPreviewBase } = await import('../client/js/preview-controller.js');
  assert.equal(
    injectPreviewBase('<html><body>x</body></html>', '/a&b/"c'),
    '<html><head><base href="/a&amp;b/&quot;c"></head><body>x</body></html>'
  );
  assert.equal(
    injectPreviewBase('<HTML><HEAD data-x="1"></HEAD></HTML>', '/x/'),
    '<HTML><HEAD data-x="1"><base href="/x/"></HEAD></HTML>'
  );
  assert.equal(injectPreviewBase('<p>fragment</p>', '/x/'), '<base href="/x/"><p>fragment</p>');
});

await test('PathPolicy validates ids, names, workspace and package relative paths', async () => {
  const {
    validateId,
    validateSafePath,
    validateFileName,
    validateWorkspaceRelPath,
    validatePackageRelativePath,
    resolvePackagePath,
    isInsideDir,
  } = await import('../server/services/PathPolicy.js');
  assert.doesNotThrow(() => validateId('01-preview'));
  assert.equal(validateSafePath('01-preview'), '01-preview');
  for (const bad of ['', '.hidden', 'a/b', 'a\\b', 'x'.repeat(101)]) {
    assert.throws(() => validateId(bad), /Invalid identifier/);
  }
  for (const bad of ['..', 'a..b', 'a/b', 'a\\b']) {
    assert.throws(() => validateSafePath(bad), /Invalid (identifier|path)/);
  }
  assert.equal(validateFileName('.env'), '.env');
  for (const bad of ['', 'a/b', 'a\\b', 'a..b']) {
    assert.throws(() => validateFileName(bad), /Invalid file name/);
  }
  assert.equal(validateWorkspaceRelPath('src/main.c'), 'src/main.c');
  assert.equal(validateWorkspaceRelPath('a/b/c/d/e/f/g/h.c'), 'a/b/c/d/e/f/g/h.c');
  for (const bad of ['', '/abs', 'a\\b', 'a//b', './a', 'a/../b', 'a/b/c/d/e/f/g/h/i.c', 'a\0b']) {
    assert.throws(() => validateWorkspaceRelPath(bad), /Invalid workspace path/);
  }
  assert.equal(validatePackageRelativePath('commands/run.sh'), 'commands/run.sh');
  for (const bad of ['', '/abs', '../x', 'a/../../b']) {
    assert.throws(() => validatePackageRelativePath(bad), /Invalid package path/);
  }
  assert.equal(resolvePackagePath('/tmp/pkg', 'commands/run.sh'), '/tmp/pkg/commands/run.sh');
  assert.throws(() => resolvePackagePath('/tmp/pkg', '../escape'), /Invalid package path/);
  assert.equal(isInsideDir('/ws', '/ws/a.c'), true);
  assert.equal(isInsideDir('/ws', '/ws-evil/a.c'), false);
  assert.equal(isInsideDir('/ws', '/etc/passwd'), false);
});

await test('panel topology expressions parse, format and validate', async () => {
  const tp = await import('../client/js/panel-topology.js');
  const kinds = ['tutorial', 'editor', 'preview', 'terminal'];
  const tree = tp.parseTopology('(tutorial | ((editor | preview) - terminal))');
  assert.ok(tree);
  assert.equal(tree.dir, 'v');
  assert.equal(tp.formatTopology(tree), '(tutorial | ((editor | preview) - terminal))');
  assert.deepEqual(tp.parseTopology('  tutorial  '), { kind: 'tutorial' });
  assert.equal(tp.parseTopology('tutorial | preview'), null);
  assert.equal(tp.parseTopology(''), null);
  assert.equal(tp.parseTopology('(tutorial | )'), null);
  assert.equal(tp.parseTopology(null), null);
  assert.equal(tp.validateTopology(tree, kinds).dir, 'v');
  assert.equal(tp.validateTopology(tree, ['tutorial', 'editor']), null);
  assert.equal(tp.validateTopology('(tutorial | tutorial)'), null);
  assert.equal(tp.validateTopology('(tutorial | bogus)'), null);
  assert.equal(tp.validateTopology('(tutorial | preview)', ['tutorial', 'preview']).dir, 'v');
  assert.deepEqual(tp.topologyKinds(tree), kinds);
});

await test('panel topology defaults, pruning, layout and edits hold invariants', async () => {
  const tp = await import('../client/js/panel-topology.js');
  const kinds = ['tutorial', 'editor', 'preview', 'terminal'];
  const tree = tp.defaultTopology(kinds);
  assert.equal(tp.formatTopology(tree), '(tutorial | ((editor | preview) - terminal))');
  assert.equal(tp.formatTopology(tp.defaultTopology([...kinds, 'notebook'])), '((tutorial | ((editor | preview) - terminal)) | notebook)');
  assert.equal(tp.formatTopology(tp.defaultTopology(['tutorial', 'notebook'])), '(tutorial | notebook)');
  assert.equal(tp.formatTopology(tp.defaultTopology(['tutorial', 'preview'])), '(tutorial | preview)');
  assert.equal(tp.formatTopology(tp.defaultTopology(['tutorial', 'editor', 'terminal'])), '(tutorial | (editor - terminal))');
  assert.equal(tp.formatTopology(tp.defaultTopology(['preview'])), 'preview');
  assert.equal(tp.defaultTopology([]), null);
  assert.deepEqual(tp.defaultSplitSizes(tp.defaultTopology(['tutorial', 'notebook'])), { '0': 0.42 });

  const sizes = tp.defaultSplitSizes(tree);
  assert.deepEqual(sizes, { '0': 0.42, '0r': 0.55, '0rl': 0.58 });
  const normalized = tp.normalizeSplitSizes(tree, {
    '0': 0.01,
    '0r': 2,
    '0rl': 'bad',
    unknown: 0.5,
  });
  assert.equal(normalized['0'], tp.MIN_SPLIT_RATIO);
  assert.equal(normalized['0r'], tp.MAX_SPLIT_RATIO);
  assert.equal(normalized['0rl'], 0.58);
  assert.deepEqual(Object.keys(normalized).sort(), ['0', '0r', '0rl']);
  assert.equal(tp.clampSplitRatio(NaN), null);

  const layout = tp.layoutTopology(tree, sizes);
  assert.equal(layout.splits.length, 3);
  const tutorial = layout.rects.tutorial;
  const editor = layout.rects.editor;
  const preview = layout.rects.preview;
  const terminal = layout.rects.terminal;
  assert.ok(Math.abs(tutorial.x) < 1e-9 && Math.abs(tutorial.y) < 1e-9);
  assert.ok(Math.abs(tutorial.w - 0.42) < 1e-9 && Math.abs(tutorial.h - 1) < 1e-9);
  assert.ok(Math.abs(editor.x - 0.42) < 1e-9);
  assert.ok(editor.x < preview.x);
  assert.ok(Math.abs(editor.y - preview.y) < 1e-9);
  assert.ok(terminal.y > editor.y && terminal.y > preview.y);
  assert.ok(Math.abs(terminal.x - editor.x) < 1e-9);
  const splitPaths = layout.splits.map(split => split.path).sort();
  assert.deepEqual(splitPaths, ['0', '0r', '0rl']);

  const orderedKinds = ['tutorial', 'editor', 'preview', 'terminal'];
  for (let mask = 1; mask < (1 << orderedKinds.length); mask += 1) {
    const active = orderedKinds.filter((_, index) => mask & (1 << index));
    const pruned = tp.pruneTopology(tree, active);
    assert.deepEqual(tp.topologyKinds(pruned), active);
    const prunedLayout = tp.layoutTopology(pruned, sizes);
    assert.deepEqual(Object.keys(prunedLayout.rects).sort(), [...active].sort());
    const rectList = Object.values(prunedLayout.rects);
    const totalArea = rectList.reduce((sum, rect) => sum + rect.w * rect.h, 0);
    assert.ok(Math.abs(totalArea - 1) < 1e-9, `area ${totalArea} for ${active.join('+')}`);
    for (let i = 0; i < rectList.length; i += 1) {
      for (let j = i + 1; j < rectList.length; j += 1) {
        const a = rectList[i];
        const b = rectList[j];
        const overlapW = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapH = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        assert.ok(overlapW <= 1e-9 || overlapH <= 1e-9, `overlap for ${active.join('+')}`);
      }
    }
    for (const split of prunedLayout.splits) {
      assert.ok(Object.prototype.hasOwnProperty.call(sizes, split.path), `split path ${split.path}`);
    }
  }
  assert.equal(tp.formatTopology(tp.pruneTopology(tree, ['tutorial', 'terminal'])), '(tutorial | terminal)');
  assert.equal(tp.formatTopology(tp.pruneTopology(tree, ['tutorial', 'editor'])), '(tutorial | editor)');
  const noTutorial = tp.pruneTopology(tree, ['editor', 'preview', 'terminal']);
  assert.equal(tp.formatTopology(noTutorial), '((editor | preview) - terminal)');
  assert.equal(noTutorial.path, '0r');
  assert.equal(tp.pruneTopology(tree, []), null);

  assert.equal(tp.swapLeaves, undefined);
  assert.equal(tp.removeLeaf, undefined);
  const equalSizes = tp.equalSplitSizes(tree);
  assert.deepEqual(equalSizes, { '0': 0.5, '0r': 0.5, '0rl': 0.5 });
  assert.deepEqual(tp.equalSplitSizes({ kind: 'tutorial' }), {});
  assert.deepEqual(tp.equalSplitSizes(null), {});
  const equalLayout = tp.layoutTopology(tree, equalSizes);
  assert.ok(Math.abs(equalLayout.rects.tutorial.w - 0.5) < 1e-9);
  assert.ok(Math.abs(equalLayout.rects.editor.w - 0.25) < 1e-9);
  assert.ok(Math.abs(equalLayout.rects.preview.w - 0.25) < 1e-9);
  assert.ok(Math.abs(equalLayout.rects.editor.h - 0.5) < 1e-9);
  assert.ok(Math.abs(equalLayout.rects.terminal.h - 0.5) < 1e-9);
  const prunedEqualTree = tp.pruneTopology(tree, ['tutorial', 'editor', 'preview']);
  const prunedEqualSizes = tp.equalSplitSizes(prunedEqualTree);
  assert.deepEqual(prunedEqualSizes, { '0': 0.5, '0rl': 0.5 });
  const prunedEqualLayout = tp.layoutTopology(prunedEqualTree, prunedEqualSizes);
  assert.ok(Math.abs(prunedEqualLayout.rects.tutorial.w - 0.5) < 1e-9);
  assert.ok(Math.abs(prunedEqualLayout.rects.editor.w - 0.25) < 1e-9);
  assert.ok(Math.abs(prunedEqualLayout.rects.preview.w - 0.25) < 1e-9);
  assert.ok(Math.abs(prunedEqualLayout.rects.editor.h - 1) < 1e-9);
  assert.ok(Math.abs(prunedEqualLayout.rects.preview.h - 1) < 1e-9);

  const areaSizes = tp.equalAreaSplitSizes(tree);
  assert.deepEqual(areaSizes, { '0': 0.25, '0r': 2 / 3, '0rl': 0.5 });
  assert.deepEqual(tp.equalAreaSplitSizes({ kind: 'tutorial' }), {});
  assert.deepEqual(tp.equalAreaSplitSizes(null), {});
  const areaLayout = tp.layoutTopology(tree, areaSizes);
  for (const rect of Object.values(areaLayout.rects)) {
    assert.ok(Math.abs(rect.w * rect.h - 0.25) < 1e-9, `equal area ${rect.w * rect.h}`);
  }
  const fiveAreaTree = tp.defaultTopology([...kinds, 'notebook']);
  const fiveAreaLayout = tp.layoutTopology(fiveAreaTree, tp.equalAreaSplitSizes(fiveAreaTree));
  for (const rect of Object.values(fiveAreaLayout.rects)) {
    assert.ok(Math.abs(rect.w * rect.h - 0.2) < 1e-9, `five-panel equal area ${rect.w * rect.h}`);
  }
  const prunedAreaTree = tp.pruneTopology(tree, ['tutorial', 'editor', 'preview']);
  assert.deepEqual(tp.equalAreaSplitSizes(prunedAreaTree), { '0': 1 / 3, '0rl': 0.5 });
  const prunedAreaLayout = tp.layoutTopology(prunedAreaTree, tp.equalAreaSplitSizes(prunedAreaTree));
  for (const rect of Object.values(prunedAreaLayout.rects)) {
    assert.ok(Math.abs(rect.w * rect.h - 1 / 3) < 1e-9, `pruned equal area ${rect.w * rect.h}`);
  }

  const toggleMinSide = layout => Math.min(
    ...Object.values(layout.rects).flatMap(rect => [
      rect.w * tp.TOGGLE_MAP_WIDTH - tp.TOGGLE_MAP_INSET,
      rect.h * tp.TOGGLE_MAP_HEIGHT - tp.TOGGLE_MAP_INSET,
    ])
  );
  const maxMinSizes = tp.maxMinSideSplitSizes(tree);
  assert.deepEqual(Object.keys(maxMinSizes).sort(), ['0', '0r', '0rl']);
  for (const ratio of Object.values(maxMinSizes)) {
    assert.ok(ratio >= tp.MIN_SPLIT_RATIO && ratio <= tp.MAX_SPLIT_RATIO);
  }
  const maxMinLayout = tp.layoutTopology(tree, maxMinSizes);
  assert.ok(Math.abs(toggleMinSide(maxMinLayout) - 12) < 0.05,
    `max-min side hits the height cap: ${toggleMinSide(maxMinLayout)}`);
  assert.ok(toggleMinSide(maxMinLayout) > toggleMinSide(areaLayout) + 4);
  assert.deepEqual(tp.maxMinSideSplitSizes({ kind: 'tutorial' }), {});
  assert.deepEqual(tp.maxMinSideSplitSizes(null), {});
  assert.deepEqual(tp.maxMinSideSplitSizes(tree), maxMinSizes);
  const fiveMaxMinLayout = tp.layoutTopology(fiveAreaTree, tp.maxMinSideSplitSizes(fiveAreaTree));
  assert.ok(Math.abs(toggleMinSide(fiveMaxMinLayout) - 12) < 0.05,
    `five-panel max-min side hits the height cap: ${toggleMinSide(fiveMaxMinLayout)}`);
  let chain8 = { kind: 'k7' };
  for (let index = 6; index >= 0; index -= 1) {
    chain8 = { dir: 'v', a: { kind: `k${index}` }, b: chain8 };
  }
  const chain8Layout = tp.layoutTopology(chain8, tp.maxMinSideSplitSizes(chain8));
  assert.ok(Math.abs(toggleMinSide(chain8Layout) - (tp.TOGGLE_MAP_WIDTH / 8 - tp.TOGGLE_MAP_INSET)) < 0.05,
    `eight vertical panels max-min side is width-bound: ${toggleMinSide(chain8Layout)}`);
  assert.equal(
    tp.formatTopology(tp.dockPanel(tree, 'preview', 'editor', 'left')),
    '(tutorial | ((preview | editor) - terminal))'
  );
  assert.equal(
    tp.formatTopology(tp.dockPanel(tree, 'editor', 'preview', 'right')),
    '(tutorial | ((preview | editor) - terminal))'
  );
  assert.equal(
    tp.formatTopology(tp.dockPanel(tree, 'terminal', null, 'left')),
    '(terminal | (tutorial | (editor | preview)))'
  );
  assert.equal(
    tp.formatTopology(tp.dockPanel(tree, 'tutorial', 'terminal', 'bottom')),
    '((editor | preview) - (terminal - tutorial))'
  );
  assert.equal(tp.dockPanel(tree, 'terminal', 'terminal', 'left'), null);
  assert.equal(tp.dockPanel(tree, 'terminal', null, 'center'), null);
  assert.deepEqual(tp.layoutTopology(null), { rects: {}, splits: [] });
});

await test('panel prefs persist per tutorial with malformed data fallback', async () => {
  const tp = await import('../client/js/panel-topology.js');
  const storage = entries => {
    const data = new Map(Object.entries(entries || {}));
    return {
      getItem(key) { return data.has(key) ? data.get(key) : null; },
      setItem(key, value) { data.set(key, String(value)); },
      removeItem(key) { data.delete(key); },
    };
  };
  assert.equal(tp.panelPrefsStorageKey('c-debug-lab'), 'ml-panel-prefs:c-debug-lab');
  assert.equal(tp.panelPrefsStorageKey('pkg/two'), 'ml-panel-prefs:pkg%2Ftwo');

  const s = storage();
  assert.equal(tp.writePanelPrefs(s, 'c-debug-lab', {
    visibility: { tutorial: true, preview: false },
    topology: '(tutorial | preview)',
    sizes: { '0': 0.7 },
  }), true);
  const raw = JSON.parse(s.getItem('ml-panel-prefs:c-debug-lab'));
  assert.equal(raw.topology, '(tutorial | preview)');
  assert.deepEqual(raw.visibility, { tutorial: true, preview: false });
  assert.equal(raw.sizes['0'], 0.7);
  assert.equal(s.getItem('ml-panel-visibility'), null);
  assert.equal(s.getItem('ml-tutorial-collapsed'), null);
  const loaded = tp.readPanelPrefs(s, 'c-debug-lab', ['tutorial', 'preview']);
  assert.equal(loaded.hasEntry, true);
  assert.deepEqual(loaded.visibility, { tutorial: true, preview: false });
  assert.equal(tp.formatTopology(loaded.topology), '(tutorial | preview)');
  assert.equal(loaded.sizes['0'], 0.7);

  const bad = storage({
    'ml-panel-prefs:c-debug-lab': JSON.stringify({
      visibility: { tutorial: false, editor: 'yes', preview: true },
      topology: '(tutorial | editor)',
      sizes: { '0': 0.5 },
    }),
  });
  const badLoaded = tp.readPanelPrefs(bad, 'c-debug-lab', ['tutorial', 'preview']);
  assert.equal(badLoaded.hasEntry, true);
  assert.equal(badLoaded.topology, null);
  assert.deepEqual(badLoaded.sizes, {});
  assert.deepEqual(badLoaded.visibility, { tutorial: false, preview: true });

  const empty = { hasEntry: false, visibility: {}, topology: null, sizes: {} };
  assert.deepEqual(tp.readPanelPrefs(storage({ 'ml-panel-prefs:c-debug-lab': '{bad' }), 'c-debug-lab', ['tutorial', 'preview']), empty);
  assert.deepEqual(tp.readPanelPrefs(storage({ 'ml-panel-prefs:c-debug-lab': '[]' }), 'c-debug-lab', ['tutorial', 'preview']), empty);
  assert.deepEqual(tp.readPanelPrefs(storage(), 'c-debug-lab', ['tutorial', 'preview']), empty);
  assert.deepEqual(tp.readPanelPrefs({ getItem() { throw new Error('storage disabled'); } }, 'c-debug-lab', ['tutorial', 'preview']), empty);
  assert.deepEqual(tp.readPanelPrefs(null, 'c-debug-lab', ['tutorial', 'preview']), empty);

  const s2 = storage();
  tp.writePanelPrefs(s2, 'x', { visibility: { editor: true }, topology: '(editor | bogus)', sizes: { '0': 0.4 } });
  const raw2 = JSON.parse(s2.getItem('ml-panel-prefs:x'));
  assert.equal(raw2.topology, null);
  assert.deepEqual(raw2.sizes, {});
  assert.equal(tp.writePanelPrefs({ setItem() { throw new Error('quota'); } }, 'x', { topology: '(tutorial | preview)' }), false);
  assert.equal(tp.writePanelPrefs(null, 'x', { topology: '(tutorial | preview)' }), false);
});

await test('step state machine derives offline/locked/lecture gating and hash matches', () => {
  const steps = [
    { id: 's0', needs_edit: true, commands: [{ type: 'test' }] },
    { id: 's1', needs_edit: true, commands: [{ type: 'test' }] },
    { id: 's2', needs_edit: false, commands: [{ type: 'preview' }] },
  ];
  const progress = normalizeProgress({ completed: { s0: true } });
  const access = normalizeStepAccess({ editable: true, commands_allowed: true });
  const editable = deriveStepAccessState({
    step: steps[1],
    access,
    steps,
    currentStepIndex: 1,
    progress,
  });
  assert.equal(editable.editorWritable, true);
  assert.equal(editable.commandsAllowed, true);
  assert.equal(editable.terminalInputAllowed, true);
  assert.equal(editable.panelReason, null);

  const locked = deriveStepAccessState({
    step: steps[1],
    access,
    steps,
    currentStepIndex: 1,
    progress: normalizeProgress(null),
  });
  assert.equal(locked.previousComplete, false);
  assert.equal(locked.editorWritable, false);
  assert.equal(locked.commandsAllowed, false);
  assert.equal(locked.terminalInputAllowed, false);
  assert.equal(locked.panelReason, PANEL_ACCESS_REASON.LOCKED);

  const offline = deriveStepAccessState({
    step: steps[1],
    access: normalizeStepAccess({ ...access, runtime_available: false }),
    steps,
    currentStepIndex: 1,
    progress,
  });
  assert.equal(offline.runtimeAvailable, false);
  assert.equal(offline.editorWritable, false);
  assert.equal(offline.commandsAllowed, false);
  assert.equal(offline.terminalInputAllowed, false);
  assert.equal(offline.panelReason, PANEL_ACCESS_REASON.OFFLINE);
  assert.equal(commandButtonEnabled('preview', {
    step: steps[2],
    access: normalizeStepAccess({ needs_edit: false, runtime_available: false }),
    steps,
    currentStepIndex: 2,
    progress,
  }), false);
  assert.equal(shellInputAllowed({
    step: steps[2],
    access: normalizeStepAccess({ needs_edit: false }),
    steps,
    currentStepIndex: 2,
    progress,
  }), false);

  const busy = deriveStepAccessState({
    step: steps[1],
    access,
    steps,
    currentStepIndex: 1,
    progress,
    commandBusy: true,
  });
  assert.equal(busy.commandsAllowed, false);
  assert.equal(busy.terminalInputAllowed, true);
  assert.equal(commandButtonEnabled('interrupt', { commandBusy: true }), true);
  assert.equal(commandButtonEnabled('run', { commandBusy: true, access }), false);

  const lecture = deriveStepAccessState({
    step: steps[2],
    access: normalizeStepAccess({ needs_edit: false }),
    steps,
    currentStepIndex: 2,
    progress,
  });
  assert.equal(lecture.commandsAllowed, true);
  assert.equal(lecture.terminalInputAllowed, false);
  assert.equal(lecture.panelReason, PANEL_ACCESS_REASON.LECTURE);

  const testStep = steps[0];
  let metadata = normalizeProgress(null);
  metadata = applyStepEvent(metadata, { type: STEP_EVENT.TEST_RESULT, stepId: 's0', passed: true, hash: 'sha256:a' });
  assert.equal(stepNeedsEdit(testStep), true);
  assert.equal(stepHasTest(testStep), true);
  assert.equal(stepCompleteFromState(testStep, metadata, { hashMatches: true }), true);
  assert.equal(stepCompleteFromState(testStep, metadata, { hashMatches: false }), false);
  metadata = applyStepEvent(metadata, { type: STEP_EVENT.TEST_RESULT, stepId: 's0', passed: false, hash: '' });
  assert.equal(metadata.test_passed.s0, false);
  assert.equal(metadata.test_hash.s0, '');
  metadata = applyStepEvent(metadata, { type: STEP_EVENT.RESET, stepId: 's0' });
  assert.equal(metadata.test_passed.s0, undefined);
  assert.equal(metadata.test_hash.s0, undefined);
  assert.throws(() => applyStepEvent(metadata, { type: STEP_EVENT.VISIT }), /stepId/);
  assert.throws(() => applyStepEvent(metadata, { type: 'unknown', stepId: 's0' }), /unknown step event/);
});

await test('RuntimeManager replaces sessions on fingerprint change and keeps old on failure', async () => {
  let fingerprint = 'one';
  let failStart = false;
  const sessions = [];
  const provider = {
    id: 'fake',
    kind: 'fake',
    capabilities() { return { implemented: true }; },
    async probe() { return describeProbe({ ok: true, ready: true, reason: 'fake' }); },
    workspaceStrategy() { return describeCopyStrategy({ location: '/ws' }); },
    planSession() {
      return { fingerprint, workspaceStrategy: this.workspaceStrategy() };
    },
    async applySession() {},
    async startSession() {
      if (failStart) throw new Error('start failed');
      const session = Object.assign(new RuntimeSession(), {
        prepares: 0,
        disposed: false,
        async prepareSession() { this.prepares += 1; },
        async dispose() { this.disposed = true; },
      });
      sessions.push(session);
      return session;
    },
  };
  const manager = new RuntimeManager({ providers: { fake: provider } });
  const first = await manager.ensureForProvider('fake');
  const firstSession = first.session;
  assert.equal(first.replaced, false);
  const reused = await manager.ensureForProvider('fake');
  assert.equal(reused.replaced, false);
  assert.equal(reused.session, firstSession);
  assert.equal(firstSession.prepares, 1);

  fingerprint = 'two';
  failStart = true;
  await assert.rejects(() => manager.ensureForProvider('fake'), /start failed/);
  assert.equal(manager.hasSession(), true);
  assert.equal(manager.getSession(), firstSession);
  assert.equal(firstSession.disposed, false);

  failStart = false;
  const replaced = await manager.ensureForProvider('fake');
  assert.equal(replaced.replaced, true);
  assert.notEqual(replaced.session, firstSession);
  assert.equal(firstSession.disposed, true);
  assert.equal(sessions.length, 2);
});

await test('ToolProbe handles failed candidates, unknown versions and malformed rules', async () => {
  const {
    extractToolVersion,
    probeToolVersion,
    resolveToolProbe,
    toolVersionFromResult,
  } = await import('../server/runtime/ToolProbe.js');
  assert.equal(extractToolVersion('no version here'), null);
  assert.equal(extractToolVersion('demo 1.2.3-rc1'), '1.2.3');
  const strict = { versionPattern: /\d+\.\d+/ };
  assert.equal(toolVersionFromResult({ exitCode: 1, stdout: 'demo 9.9' }, strict), null);
  assert.equal(toolVersionFromResult({ exitCode: 0, stdout: 'demo 2.4', stderr: '' }, strict), '2.4');
  assert.equal(toolVersionFromResult({ exitCode: 0, stdout: 'no digits', stderr: '' }, strict), true);

  const attempts = [];
  const found = await probeToolVersion('demo', {
    rules: { demo: { candidates: [['first'], ['second']] } },
    async runCandidate(args) {
      attempts.push(args[0]);
      if (args[0] === 'first') throw new Error('probe failed');
      return { exitCode: 0, stdout: '', stderr: 'Demo tool v4.5.6' };
    },
  });
  assert.equal(found, '4.5.6');
  assert.deepEqual(attempts, ['first', 'second']);
  const missing = await probeToolVersion('demo', {
    rules: { demo: { candidates: [['only']] } },
    async runCandidate() {
      return { exitCode: 1, stdout: 'demo 1.0', stderr: '' };
    },
  });
  assert.equal(missing, null);
  const fallback = resolveToolProbe('demo', { demo: { candidates: [], versionPattern: /x/g } });
  assert.deepEqual(fallback.candidates, [['--version'], ['-V'], ['-v']]);
  assert.equal(fallback.versionPattern.flags.includes('g'), false);
});

await test('CommandScriptDeployment does not cache failed uploads', async () => {
  let uploads = 0;
  const session = {
    lifecycleEpoch: 1,
    tempScriptPath(stepId, commandId) { return `/remote/${stepId}.${commandId}.sh`; },
    async uploadScript(script, remotePath) {
      uploads += 1;
      if (uploads === 1) throw new Error('upload failed');
      return { path: remotePath };
    },
  };
  const cache = new CommandScriptDeployment({ mode: SCRIPT_DEPLOY_MODES.SESSION_CACHE });
  const args = { session, stepId: 's', commandId: 'c', script: 'echo 1' };
  await assert.rejects(() => cache.ensureScript(args), /upload failed/);
  const retried = await cache.ensureScript(args);
  assert.equal(retried.uploaded, true);
  assert.equal(uploads, 2);
  const hit = await cache.ensureScript(args);
  assert.equal(hit.uploaded, false);
  assert.equal(hit.skipped, true);
  assert.equal(uploads, 2);
});

await test('archive path helpers reject traversal and malformed save bundles', async () => {
  const { safeArchivePath } = await import('../server/services/ZipArchiveIO.js');
  assert.equal(safeArchivePath('steps/01/files/main.c'), 'steps/01/files/main.c');
  for (const bad of ['', '/abs', 'a\\b', '../x', 'a/../b', 'a//b', './a']) {
    assert.throws(() => safeArchivePath(bad), error => error.statusCode === 400);
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-archive-hardening-'));
  try {
    const unsafeZip = path.join(tmp, 'unsafe.mlab');
    await assert.rejects(
      () => writeZipArchive(unsafeZip, new Map([['../escape.txt', 'nope']])),
      error => error.statusCode === 400
    );
    const archiveService = new MlabSaveArchiveService({ saveService: {} });
    const missingManifest = path.join(tmp, 'missing-manifest.mlab-save');
    await writeZipArchive(missingManifest, new Map([['notes.txt', 'hello']]));
    await assert.rejects(
      () => archiveService.importArchive(missingManifest),
      error => error.code === 'save_archive_missing_manifest'
    );
    const invalidManifest = path.join(tmp, 'invalid-manifest.mlab-save');
    await writeZipArchive(invalidManifest, new Map([['save.json', '{bad']]));
    await assert.rejects(
      () => archiveService.importArchive(invalidManifest),
      error => error.code === 'save_archive_invalid_manifest'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('normalizeStepUi and normalizeSaveMetadata sanitize malformed metadata', async () => {
  const { normalizeStepUi, normalizeSaveMetadata } = await import('../server/services/StepSaveRepository.js');
  const step = { id: 's', entry_file: 'main.c' };
  const ui = normalizeStepUi({
    open_files: [1, '../x', 'main.c', 'main.c', 'sub/b.c', 'a\\b'],
    active_file: '../bad',
    'bad-key': 'dropped',
    note: 'kept',
  }, step);
  assert.deepEqual(ui.open_files, ['main.c', 'sub/b.c']);
  assert.equal(ui.active_file, 'main.c');
  assert.equal(ui.note, 'kept');
  assert.equal(ui['bad-key'], undefined);
  assert.deepEqual(normalizeStepUi([], step), { open_files: ['main.c'], active_file: 'main.c' });
  const oversized = normalizeStepUi({
    open_files: ['main.c'],
    active_file: 'main.c',
    note: 'x'.repeat(9000),
  }, step);
  assert.deepEqual(Object.keys(oversized).sort(), ['active_file', 'open_files']);

  const cfg = { id: 'pkg', version: '2.0.0', package_digest: 'sha256:abc' };
  const metadata = normalizeSaveMetadata(cfg, {
    package: { id: 'evil' },
    current_step: 's1',
    visited: 'bad',
    test_passed: [],
  });
  assert.equal(metadata.package.id, 'pkg');
  assert.equal(metadata.package.version, '2.0.0');
  assert.equal(metadata.package.digest, 'sha256:abc');
  assert.equal(metadata.current_step, 's1');
  assert.deepEqual(metadata.visited, []);
  assert.deepEqual(metadata.test_passed, {});
  assert.deepEqual(metadata.test_hash, {});
});

await test('language mapping covers common teaching extensions with Monaco ids', () => {
  const cases = {
    'query.sql': 'sql', 'analysis.r': 'r', 'model.R': 'r', 'run.jl': 'julia',
    'init.lua': 'lua', 'app.rb': 'ruby', 'index.php': 'php', 'Program.cs': 'csharp',
    'main.swift': 'swift', 'App.kt': 'kotlin', 'build.kts': 'kotlin', 'Main.scala': 'scala',
    'tool.pl': 'perl', 'Module.pm': 'perl', 'script.ps1': 'powershell', 'run.tcl': 'tcl',
    'main.dart': 'dart', 'Lib.fs': 'fsharp', 'core.clj': 'clojure', 'mix.exs': 'elixir',
    'unit.pas': 'pascal', 'Form.vb': 'vb', 'run.sh': 'shell', 'profile.zsh': 'shell',
    'page.html': 'html', 'style.css': 'css', 'theme.scss': 'scss', 'grid.less': 'less',
    'data.xml': 'xml', 'settings.ini': 'ini', 'README.md': 'markdown', 'data.json': 'json',
    'hello.v': 'systemverilog', 'top.sv': 'systemverilog', 'header.hpp': 'cpp',
    'component.jsx': 'javascript', 'view.tsx': 'typescript', 'script.mjs': 'javascript',
  };
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(languageForFileName(name), expected, name);
  }
  assert.equal(languageForFileName('steps/demo/Main.PY'), 'python');
  assert.equal(languageForFileName('notes.unknown', 'c'), 'c');
  assert.equal(languageForFileName('notes.unknown'), 'plaintext');
  assert.equal(LANG_BY_EXT['.h'], 'c');
  assert.equal(LANG_BY_EXT['.sh'], 'shell');
});

await test('tool probe rules cover non-default version flags and perl extraction', () => {
  assert.deepEqual(resolveToolProbe('java').candidates, [['-version']]);
  assert.deepEqual(resolveToolProbe('kotlinc').candidates, [['-version']]);
  assert.deepEqual(resolveToolProbe('ffmpeg').candidates, [['-version']]);
  assert.deepEqual(resolveToolProbe('ghc').candidates, [['--numeric-version']]);
  assert.equal(
    extractToolVersion('openjdk version "17.0.9" 2023-10-17', resolveToolProbe('java')),
    '17.0.9'
  );
  assert.equal(
    toolVersionFromResult(
      { exitCode: 0, stdout: 'This is perl 5, version 38, subversion 2 (v5.38.2)\n', stderr: '' },
      resolveToolProbe('perl')
    ),
    '5.38.2'
  );
  assert.equal(
    extractToolVersion('tool version 2.5.1', resolveToolProbe('scalac')),
    '2.5.1'
  );
});

await test('package requirements validate names and evaluate versions', () => {
  const requirements = {
    packages: {
      python: { numpy: '>=1.20', oldpkg: '>2', missing: '', '../evil': '', 'bad name': '', '..': '' },
      npm: { react: '>=18', '@scope/tool': '==2.1.0', absent: '', '../x': '', 'a/b': '', '-bad': '' },
      ruby: { rails: '' },
    },
  };
  assert.equal(isValidPackageName('python', 'numpy'), true);
  assert.equal(isValidPackageName('python', '../evil'), false);
  assert.equal(isValidPackageName('python', 'bad name'), false);
  assert.equal(isValidPackageName('python', '.hidden'), false);
  assert.equal(isValidPackageName('npm', '@scope/tool'), true);
  assert.equal(isValidPackageName('npm', 'a/b'), false);
  assert.equal(isValidPackageName('npm', '-bad'), false);
  assert.equal(isValidPackageName('ruby', 'rails'), false);
  const entries = normalizePackageRequirements(requirements);
  assert.deepEqual(entries.map(entry => entry.key), [
    'python:numpy', 'python:oldpkg', 'python:missing',
    'npm:react', 'npm:@scope/tool', 'npm:absent',
  ]);
  assert.equal(entries[0].requirement, '>=1.20');
  assert.equal(entries[2].requirement, null);
  const checks = evaluatePackageChecks({
    'python:numpy': '1.26.4',
    'python:oldpkg': '1.9.0',
    'python:missing': null,
    'npm:react': '18.2.0',
    'npm:@scope/tool': '2.1.0',
    'npm:absent': null,
  }, requirements);
  assert.deepEqual(checks.map(check => [check.key, check.found, check.satisfied]), [
    ['python:numpy', true, true],
    ['python:oldpkg', true, false],
    ['python:missing', false, false],
    ['npm:react', true, true],
    ['npm:@scope/tool', true, true],
    ['npm:absent', false, false],
  ]);
  assert.equal(checks[3].version, '18.2.0');
  assert.equal(checks[3].manager, 'npm');
});

await test('runtime compatibility reports platform and capability warnings', () => {
  const requirements = {
    platform: ' Linux ',
    capabilities: ['TTY', 'compile', 'debug', 'signals', 'tty', 'mystery', 7],
  };
  const ok = evaluateRuntimeCompatibility(requirements, {
    platform: 'linux',
    capabilities: { interactiveTerminal: true, exec: true },
  });
  assert.equal(ok.platform.required, 'linux');
  assert.equal(ok.platform.status, 'ok');
  assert.deepEqual(ok.capabilities.map(item => [item.name, item.status]), [
    ['tty', 'ok'], ['compile', 'ok'], ['debug', 'ok'], ['signals', 'ok'], ['mystery', 'warn'],
  ]);
  assert.deepEqual(ok.warnings, [{ code: 'capability_unknown', capability: 'mystery' }]);

  const bad = evaluateRuntimeCompatibility({
    platform: 'linux',
    capabilities: ['tty', 'compile', 'debug', 'signals'],
  }, {
    platform: 'darwin',
    capabilities: { interactiveTerminal: false, exec: true },
  });
  assert.equal(bad.platform.status, 'warn');
  assert.deepEqual(bad.capabilities.map(item => [item.name, item.supported]), [
    ['tty', false], ['compile', true], ['debug', false], ['signals', false],
  ]);
  assert.deepEqual(bad.warnings.map(item => item.code), [
    'platform_mismatch', 'capability_unsupported', 'capability_unsupported', 'capability_unsupported',
  ]);

  const offline = evaluateRuntimeCompatibility(requirements);
  assert.equal(offline.platform.status, 'unknown');
  assert.ok(offline.capabilities.every(item => item.status === 'unknown'));
  assert.deepEqual(offline.warnings, []);
  const empty = evaluateRuntimeCompatibility({});
  assert.equal(empty.platform, null);
  assert.deepEqual(empty.capabilities, []);
});

await test('runtime readiness reports offline, blocked and ready states', () => {
  assert.deepEqual(
    evaluateRuntimeReadiness({ sessionReady: false, probe: null, compatibility: null }),
    { ready: false, status: 'offline', issues: [{ code: 'offline' }] }
  );
  assert.deepEqual(
    evaluateRuntimeReadiness({
      sessionReady: true,
      probe: { ok: true },
      compatibility: { warnings: [] },
    }),
    { ready: true, status: 'ready', issues: [] }
  );
  const blocked = evaluateRuntimeReadiness({
    sessionReady: true,
    probe: {
      ok: false,
      details: {
        checks: [
          { name: 'iverilog', found: false, satisfied: false, requirement: '>=11' },
          { name: 'bash', found: true, satisfied: true, requirement: '>=5' },
        ],
        package_checks: [{
          manager: 'python',
          name: 'numpy',
          found: true,
          satisfied: false,
          requirement: '>=1.20',
        }],
      },
    },
    compatibility: evaluateRuntimeCompatibility({
      platform: 'linux',
      capabilities: ['tty', 'mystery'],
    }, {
      platform: 'win32',
      capabilities: { interactiveTerminal: false },
    }),
  });
  assert.equal(blocked.ready, false);
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(blocked.issues, [
    {
      code: 'tool_missing',
      kind: 'tool',
      name: 'iverilog',
      requirement: '>=11',
    },
    {
      code: 'version_mismatch',
      kind: 'package',
      name: 'numpy',
      manager: 'python',
      requirement: '>=1.20',
    },
    {
      code: 'platform_mismatch',
      required: 'linux',
      actual: 'win32',
    },
    {
      code: 'capability_unsupported',
      name: 'tty',
    },
    {
      code: 'capability_unknown',
      name: 'mystery',
    },
  ]);
  assert.deepEqual(
    evaluateRuntimeReadiness({
      sessionReady: true,
      probe: { ok: false, details: { checks: [] } },
      compatibility: { warnings: [] },
    }),
    { ready: false, status: 'blocked', issues: [{ code: 'probe_failed' }] }
  );
});

await test('package probe scripts quote names and SSH provider reports package checks', async () => {
  const py = buildShellPackageProbeScript({ manager: 'python', name: 'numpy' });
  assert.ok(py.includes('python3 -c'));
  assert.ok(py.includes("'numpy'"));
  const npm = buildShellPackageProbeScript({ manager: 'npm', name: '@scope/pkg' });
  assert.ok(npm.includes('npm root -g'));
  assert.ok(npm.includes("'@scope/pkg'"));
  assert.equal(buildShellPackageProbeScript({ manager: 'python', name: "x'; rm -rf /" }), null);
  assert.equal(buildShellPackageProbeScript({ manager: 'npm', name: '../escape' }), null);
  assert.equal(packageVersionFromResult({ exitCode: 0, stdout: '1.2.3\n', stderr: '' }), '1.2.3');
  assert.equal(packageVersionFromResult({ exitCode: 1, stdout: '1.2.3', stderr: '' }), null);

  const provider = new SshRuntimeProvider();
  provider.savedConnection = { host: 'lab', username: 'student', port: 22 };
  provider.session.prepareSession = async () => {};
  provider.session.remoteHome = '/home/student';
  provider.session.workspaceLink = '/home/student/workspace';
  provider.session.probeTools = async () => ({ bash: '5.2.21' });
  provider.session.exec = async cmdArray => {
    const script = String(cmdArray?.[2] || '');
    if (script.includes('metadata.version')) {
      return { exitCode: 0, stdout: '1.26.4\n', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: '' };
  };
  const requirements = {
    commands: { bash: '>=5' },
    packages: { python: { numpy: '>=1.20' } },
  };
  const probe = await provider.probe({ requirements });
  assert.equal(probe.ok, true);
  assert.equal(probe.details.platform, 'linux');
  assert.deepEqual(probe.details.required_packages, ['python:numpy']);
  assert.equal(probe.details.package_checks[0].version, '1.26.4');
  assert.equal(probe.details.package_checks[0].satisfied, true);
  provider.session.exec = async () => ({ exitCode: 1, stdout: '', stderr: '' });
  const missing = await provider.probe({ requirements });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'ssh-packages-missing');
  assert.equal(missing.details.package_checks[0].found, false);
});

await test('local provider probes python and npm package requirements safely', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-pkg-probe-'));
  const oldPath = process.env.PATH;
  try {
    const bin = path.join(tmp, 'bin');
    const npmRoot = path.join(tmp, 'npm-root');
    await fs.mkdir(bin, { recursive: true });
    await fs.mkdir(path.join(npmRoot, 'react'), { recursive: true });
    await fs.mkdir(path.join(npmRoot, '@scope', 'tool'), { recursive: true });
    await fs.writeFile(
      path.join(npmRoot, 'react', 'package.json'),
      JSON.stringify({ name: 'react', version: '18.2.0' })
    );
    await fs.writeFile(
      path.join(npmRoot, '@scope', 'tool', 'package.json'),
      JSON.stringify({ name: '@scope/tool', version: '2.1.0' })
    );
    await fs.writeFile(path.join(bin, 'python3'), [
      '#!/bin/sh',
      'for last in "$@"; do :; done',
      'case "$last" in',
      '  numpy) echo "1.26.4"; exit 0 ;;',
      '  oldpkg) echo "1.9.0"; exit 0 ;;',
      '  *) exit 1 ;;',
      'esac',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(bin, 'npm'), `#!/bin/sh\necho '${npmRoot}'\n`);
    const nodePath = process.execPath.replace(/'/g, "'\\''");
    await fs.writeFile(path.join(bin, 'node'), `#!/bin/sh\nexec '${nodePath}' "$@"\n`);
    for (const name of ['python3', 'npm', 'node']) {
      await fs.chmod(path.join(bin, name), 0o755);
    }
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    const provider = new LocalRuntimeProvider({
      workspaceDir: path.join(tmp, 'ws'),
      workspaceLink: path.join(tmp, 'ws-link'),
    });
    const requirements = {
      commands: {},
      packages: {
        python: { numpy: '>=1.20', oldpkg: '>=2', missingpkg: '' },
        npm: { react: '>=18', '@scope/tool': '', missingnpm: '' },
      },
    };
    const probe = await provider.probe({ requirements });
    assert.equal(probe.ok, false);
    assert.equal(probe.reason, 'local-packages-missing');
    assert.equal(probe.details.platform, process.platform);
    assert.deepEqual(probe.details.required_packages, [
      'python:numpy', 'python:oldpkg', 'python:missingpkg',
      'npm:react', 'npm:@scope/tool', 'npm:missingnpm',
    ]);
    assert.deepEqual(
      probe.details.package_checks.map(check => [check.key, check.version, check.found, check.satisfied]),
      [
        ['python:numpy', '1.26.4', true, true],
        ['python:oldpkg', '1.9.0', true, false],
        ['python:missingpkg', '', false, false],
        ['npm:react', '18.2.0', true, true],
        ['npm:@scope/tool', '2.1.0', true, true],
        ['npm:missingnpm', '', false, false],
      ]
    );
  } finally {
    process.env.PATH = oldPath;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('diagnostics view renders package checks and compatibility warnings', () => {
  const requirements = {
    platform: 'linux',
    capabilities: ['tty', 'compile', 'mystery'],
    commands: { gcc: '>=13' },
    packages: { python: { numpy: '>=1.20' }, npm: { react: '>=18', missing: '' } },
  };
  const checks = [
    { name: 'gcc', version: '13.2.0', found: true, requirement: '>=13', satisfied: true },
  ];
  const packageChecks = [
    {
      key: 'python:numpy', manager: 'python', name: 'numpy', version: '1.26.4',
      found: true, requirement: '>=1.20', satisfied: true,
    },
    {
      key: 'npm:react', manager: 'npm', name: 'react', version: '17.0.0',
      found: true, requirement: '>=18', satisfied: false,
    },
    {
      key: 'npm:missing', manager: 'npm', name: 'missing', version: '',
      found: false, requirement: null, satisfied: false,
    },
  ];
  const html = renderDiagnosticsView({
    runtime: {
      provider: 'local',
      session_ready: true,
      requirements,
      compatibility: evaluateRuntimeCompatibility(requirements, {
        platform: 'linux',
        capabilities: { interactiveTerminal: true, exec: true },
      }),
      probe: { ok: false, details: { platform: 'linux', checks, package_checks: packageChecks } },
      workspace: { hostPath: '/ws' },
    },
    package: { id: 'pkg', version: '1.0.0' },
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  for (const text of [
    'python:numpy', 'npm:react', 'npm:missing', '版本不符', '缺失',
    '需要 ≥1.20',
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(html.includes('class="diag-compat"'));
  assert.ok(html.includes('>平台</span>'));
  assert.ok(html.includes('>linux</span>'));
  assert.ok(html.includes('>tty、compile</span>'));
  assert.ok(html.includes('>能力 mystery</span>'));
  assert.ok(html.includes('>未识别</span>'));
  assert.equal(html.includes('diag-chip ok">平台'), false);
  assert.equal(html.includes('diag-chip ok">能力'), false);
  const envBlock = html.slice(html.indexOf('id="diag-environment"'), html.indexOf('id="diag-package"'));
  const pkgBlock = html.slice(html.indexOf('id="diag-package"'));
  assert.ok(envBlock.includes('当前实验机'));
  assert.ok(envBlock.includes('运行位置'));
  assert.ok(envBlock.includes('工作区目录'));
  assert.equal(envBlock.includes('工具与包'), false);
  assert.equal(envBlock.includes('平台与能力'), false);
  assert.ok(pkgBlock.includes('教程包'));
  assert.ok(pkgBlock.includes('运行要求'));
  assert.ok(pkgBlock.includes('工具与包'));
  assert.ok(pkgBlock.includes('平台与能力'));
  assert.ok(pkgBlock.includes('python:numpy'));

  const warn = renderDiagnosticsView({
    runtime: {
      provider: 'local',
      session_ready: true,
      requirements,
      compatibility: evaluateRuntimeCompatibility(requirements, {
        platform: 'win32',
        capabilities: { interactiveTerminal: false, exec: true },
      }),
      probe: { ok: false, details: { platform: 'win32', checks, package_checks: packageChecks } },
      workspace: { hostPath: '/ws' },
    },
    package: { id: 'pkg', version: '1.0.0' },
    connection: {},
    player: { platform: 'win32', local_lab_supported: false },
  }, {});
  assert.ok(warn.includes('需 linux，当前 win32'));
  assert.ok(warn.includes('不匹配'));
  assert.ok(warn.includes('>能力 tty</span>'));
  assert.ok(warn.includes('>不支持</span>'));

  const offline = renderDiagnosticsView({
    runtime: {
      provider: '',
      session_ready: false,
      requirements,
      compatibility: evaluateRuntimeCompatibility(requirements),
      probe: null,
      workspace: {},
    },
    package: { id: 'pkg', version: '1.0.0' },
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  assert.ok(offline.includes('运行要求'));
  assert.ok(offline.includes('平台与能力'));
  assert.equal(offline.includes('平台与能力要求'), false);
  assert.ok(offline.includes('python:numpy'));
  assert.ok(offline.includes('未连接实验机'));
});

await test('generated preview sidecar clears and serves local and simulated-SSH output', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-sidecar-'));
  try {
    const home = path.join(tmp, 'home');
    const localLink = path.join(home, '.multilab', 'workspace');
    const local = new LocalRuntimeSession({
      provider: null,
      workspaceLink: localLink,
      home,
      logicalWorkspace: CANONICAL_WORKSPACE,
    });
    assert.equal(local.previewDir, path.join(home, '.multilab', 'preview'));
    await local.prepareSession();
    await fs.mkdir(path.join(local.previewDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(local.previewDir, 'stale.txt'), 'old');
    await fs.writeFile(path.join(local.previewDir, 'assets', 'old.css'), 'old');
    const localInode = (await fs.stat(local.previewDir)).ino;
    const localDir = await local.preparePreviewOutput();
    assert.equal(localDir, local.previewDir);
    assert.deepEqual(await fs.readdir(localDir), []);
    assert.equal((await fs.stat(localDir)).ino, localInode);
    const script = [
      '#!/bin/bash',
      'set -e',
      'mkdir -p "$MULTILAB_PREVIEW_DIR/assets"',
      'printf "<!doctype html><body>generated</body>" > "$MULTILAB_PREVIEW_DIR/index.html"',
      'printf "body{color:red}" > "$MULTILAB_PREVIEW_DIR/assets/app.css"',
      '',
    ].join('\n');
    const localScript = path.join(tmp, 'local-preview.sh');
    await local.uploadScript(script, localScript);
    const localRun = await local.runCaptured(localScript, {
      timeoutMs: 5000,
      env: { MULTILAB_PREVIEW_DIR: localDir },
    });
    assert.equal(localRun.exitCode, 0, localRun.stderr);
    assert.equal((await local.statPreviewOutput('index.html', { maxBytes: 1024 })).size, 37);
    assert.equal(await local.statPreviewOutput('missing.html', { maxBytes: 1024 }), null);
    assert.equal((await local.readPreviewOutput('index.html', { maxBytes: 1024 })).data.toString(), '<!doctype html><body>generated</body>');
    assert.equal((await local.readPreviewOutput('assets/app.css', { maxBytes: 1024 })).data.toString(), 'body{color:red}');

    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    await fs.symlink(path.join(tmp, 'secret.txt'), path.join(localDir, 'escape.js'));
    await assert.rejects(
      () => local.readPreviewOutput('escape.js', { maxBytes: 1024 }),
      error => error.code === 'preview_asset_escapes'
    );
    await assert.rejects(
      () => local.readPreviewOutput('../secret.txt', { maxBytes: 1024 }),
      error => error.code === 'invalid_preview_asset_path'
    );

    const simLink = path.join(tmp, 'simulated', 'workspace');
    const simulated = new SimulatedSshRuntimeSession({
      provider: null,
      workspaceLink: simLink,
      logicalWorkspace: CANONICAL_WORKSPACE,
    });
    assert.equal(simulated.previewDir, path.join(tmp, 'simulated', 'preview'));
    await simulated.prepareSession();
    const simDir = await simulated.preparePreviewOutput();
    assert.equal(simDir, simulated.previewDir);
    await fs.writeFile(path.join(simDir, 'stale.txt'), 'old');
    const simInode = (await fs.stat(simDir)).ino;
    assert.equal(await simulated.preparePreviewOutput(), simDir);
    assert.deepEqual(await fs.readdir(simDir), []);
    assert.equal((await fs.stat(simDir)).ino, simInode);
    const simScriptPath = simulated.tempScriptPath('01', 'preview');
    await simulated.uploadScript(script, simScriptPath);
    const simRun = await simulated.runCaptured(simScriptPath, {
      timeoutMs: 5000,
      env: { MULTILAB_PREVIEW_DIR: simDir },
    });
    assert.equal(simRun.exitCode, 0, simRun.stderr);
    assert.equal(
      (await simulated.readPreviewOutput('index.html', { maxBytes: 1024 })).data.toString(),
      '<!doctype html><body>generated</body>'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SSH runtime session injects preview env and reads confined sidecar files', async () => {
  const { EventEmitter } = await import('events');
  const commands = [];
  const root = '/home/lab/.multilab/preview';
  const workspace = '/home/lab/.multilab/workspace';
  const files = new Map([
    [root, { kind: 'dir' }],
    [`${root}/index.html`, { kind: 'file', content: Buffer.from('<h1>ssh</h1>') }],
    [`${root}/escape.js`, { kind: 'symlink' }],
    [`${root}/big.js`, { kind: 'file', content: Buffer.alloc(32, 1) }],
    [`${root}/folder`, { kind: 'dir' }],
  ]);
  const makeStat = (entry) => ({
    size: entry?.content?.length || 0,
    isSymbolicLink: () => entry?.kind === 'symlink',
    isDirectory: () => entry?.kind === 'dir',
    isFile: () => entry?.kind === 'file',
  });
  const makeSftp = () => ({
    lstat(target, cb) {
      const entry = files.get(target);
      if (!entry) cb(Object.assign(new Error('no such file'), { code: 2 }));
      else cb(null, makeStat(entry));
    },
    realpath(target, cb) { cb(null, target); },
    createReadStream(target) {
      const stream = new EventEmitter();
      const entry = files.get(target);
      setImmediate(() => {
        if (entry?.content) stream.emit('data', entry.content);
        stream.emit('end');
      });
      return stream;
    },
    end() {},
  });
  const client = {
    exec(command, cb) {
      commands.push(command);
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      cb(null, stream);
      setImmediate(() => stream.emit('close', 0));
    },
    sftp(cb) { cb(null, makeSftp()); },
  };
  const session = new SshRuntimeSession({ provider: null });
  session.remoteHome = '/home/lab';
  session.workspaceLink = workspace;
  session.previewDir = root;
  session.client = client;
  session.ready = true;
  assert.equal(await session.preparePreviewOutput(), root);
  assert.ok(commands[0].includes('rm -rf'));
  assert.ok(commands[0].includes(root));
  assert.ok(commands[0].includes('mkdir -p'));
  assert.ok(commands[0].includes('-mindepth 1 -maxdepth 1'));
  assert.equal(await session.statPreviewOutput('index.html', { maxBytes: 1024 }).then(stat => stat.size), 12);
  assert.equal(await session.statPreviewOutput('missing.js', { maxBytes: 1024 }), null);
  await session.runCaptured('/home/student/workspace/preview.sh', {
    timeoutMs: 5000,
    env: { MULTILAB_PREVIEW_DIR: root },
  });
  assert.ok(commands[1].includes(`MULTILAB_PREVIEW_DIR='${root}'`));
  assert.ok(commands[1].includes(`bash '${workspace}/preview.sh'`) || commands[1].includes(`bash ${workspace}/preview.sh`));
  const read = await session.readPreviewOutput('index.html', { maxBytes: 1024 });
  assert.equal(read.data.toString(), '<h1>ssh</h1>');
  await assert.rejects(
    () => session.readPreviewOutput('escape.js', { maxBytes: 1024 }),
    error => error.code === 'preview_asset_escapes'
  );
  await assert.rejects(
    () => session.readPreviewOutput('big.js', { maxBytes: 16 }),
    error => error.code === 'preview_asset_too_large'
  );
  await assert.rejects(
    () => session.readPreviewOutput('missing.js', { maxBytes: 1024 }),
    error => error.code === 'preview_asset_missing'
  );
  await assert.rejects(
    () => session.readPreviewOutput('folder', { maxBytes: 1024 }),
    error => error.code === 'preview_asset_missing'
  );
});

await test('GeneratedPreviewService gates sidecar assets by owner, generation and path limits', async () => {
  const {
    MAX_PREVIEW_ASSET_BYTES,
  } = await import('../server/services/PreviewAssetService.js');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-generated-'));
  try {
    const home = path.join(tmp, 'home');
    const session = new LocalRuntimeSession({
      provider: null,
      workspaceLink: path.join(home, '.multilab', 'workspace'),
      home,
      logicalWorkspace: CANONICAL_WORKSPACE,
    });
    await session.prepareSession();
    const activeStep = { tutorialKey: 'lab', stepId: '01', generation: 1 };
    const saveService = {
      get activeStep() { return activeStep; },
      assertActiveStep(tutorial, step) {
        if (!activeStep || activeStep.tutorialKey !== tutorial || activeStep.stepId !== step) {
          const error = new Error('inactive');
          error.code = 'step_inactive';
          throw error;
        }
      },
    };
    const runtimeManager = { getSession: () => session };
    const generated = new GeneratedPreviewService({
      packageService: {
        async loadTutorialConfig() {
          return { cfg: { steps: [{ id: '01' }, { id: '02' }] } };
        },
      },
      runtimeManager,
      saveService,
    });
    const dir = await generated.begin({
      session,
      tutorialKey: 'lab',
      stepId: '01',
      generation: 1,
    });
    assert.equal(dir, session.previewDir);
    assert.equal(
      await generated.complete({ session, tutorialKey: 'lab', stepId: '01', generation: 1 }),
      null
    );
    await assert.rejects(
      () => generated.resolve('lab', '01', 'index.html'),
      error => error.code === 'preview_asset_missing'
    );
    await fs.writeFile(path.join(dir, 'index.html'), '<p>generated</p>');
    await fs.writeFile(path.join(dir, 'style.css'), 'body{}');
    await fs.writeFile(path.join(dir, 'notes.txt'), 'unsupported');
    await fs.writeFile(path.join(dir, 'big.js'), Buffer.alloc(MAX_PREVIEW_ASSET_BYTES + 1));
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    await fs.symlink(path.join(tmp, 'secret.txt'), path.join(dir, 'escape.js'));
    assert.deepEqual(
      await generated.complete({ session, tutorialKey: 'lab', stepId: '01', generation: 1 }),
      { kind: 'directory', entry: 'index.html' }
    );
    const html = await generated.resolve('lab', '01');
    assert.match(html.contentType, /^text\/html/);
    assert.equal(html.data.toString(), '<p>generated</p>');
    assert.match((await generated.resolve('lab', '01', 'style.css')).contentType, /^text\/css/);
    await assert.rejects(
      () => generated.resolve('lab', '01', '../secret.txt'),
      error => error.code === 'invalid_preview_asset_path'
    );
    await assert.rejects(
      () => generated.resolve('lab', '01', 'missing.js'),
      error => error.code === 'preview_asset_missing'
    );
    await assert.rejects(
      () => generated.resolve('lab', '01', 'notes.txt'),
      error => error.code === 'preview_asset_unsupported'
    );
    await assert.rejects(
      () => generated.resolve('lab', '01', 'big.js'),
      error => error.code === 'preview_asset_too_large'
    );
    await assert.rejects(
      () => generated.resolve('lab', '01', 'escape.js'),
      error => error.code === 'preview_asset_escapes'
    );
    await assert.rejects(
      () => generated.resolve('lab', '02', 'index.html'),
      error => error.code === 'step_inactive'
    );
    activeStep.generation = 2;
    await assert.rejects(
      () => generated.resolve('lab', '01', 'index.html'),
      error => error.code === 'preview_asset_missing'
    );
    activeStep.generation = 1;
    assert.equal((await generated.resolve('lab', '01', 'index.html')).data.toString(), '<p>generated</p>');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('CommandService injects preview env and returns generated preview metadata', async () => {
  const runCalls = [];
  const beginCalls = [];
  const completeCalls = [];
  let commandType = 'preview';
  let hasOutput = true;
  const session = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId() {},
    async runCaptured(script, opts) {
      runCalls.push({ script, opts });
      return { stdout: 'plain output', stderr: '', exitCode: 0 };
    },
  };
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: commandType, type: commandType, terminal: 'captured' },
          script: '#!/bin/bash\ntrue\n',
        };
      },
    },
    runtimeSession: session,
    saveService: createNoopSaveService(),
    generatedPreview: {
      async begin(args) {
        beginCalls.push(args);
        return '/sidecar/preview';
      },
      async complete(args) {
        completeCalls.push(args);
        return hasOutput ? { kind: 'directory', entry: 'index.html' } : null;
      },
    },
  });
  const result = await commandService.runCapturedCommand({
    tutorial: 'lab',
    step: '01',
    command: 'preview',
    generation: 3,
  });
  assert.deepEqual(result.preview, { kind: 'directory', entry: 'index.html' });
  assert.equal(result.output, 'plain output');
  assert.deepEqual(runCalls[0].opts.env, { MULTILAB_PREVIEW_DIR: '/sidecar/preview' });
  assert.equal(beginCalls[0].generation, 3);
  assert.equal(completeCalls[0].stepId, '01');

  hasOutput = false;
  const noIndex = await commandService.runCapturedCommand({
    tutorial: 'lab',
    step: '01',
    command: 'preview',
    generation: 4,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(noIndex, 'preview'), false);

  commandType = 'test';
  const before = beginCalls.length;
  const tested = await commandService.runCapturedCommand({
    tutorial: 'lab',
    step: '01',
    command: 'test',
    generation: 5,
  });
  assert.equal(beginCalls.length, before);
  assert.equal(Object.prototype.hasOwnProperty.call(tested, 'preview'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(runCalls[runCalls.length - 1].opts, 'env'), false);
});

await test('injectPreviewBaseForGenerated points relative resources at the generated route', async () => {
  const {
    generatedPreviewEntryUrl,
    injectPreviewBaseForGenerated,
  } = await import('../client/js/preview-controller.js');
  assert.equal(
    generatedPreviewEntryUrl('preview key', '02-gen'),
    '/api/tutorials/preview%20key/generated-preview/02-gen/index.html'
  );
  const html = '<!doctype html><html><head><link href="style.css"></head><body></body></html>';
  const withBase = injectPreviewBaseForGenerated(html, 'lab', '02-gen');
  assert.ok(withBase.includes('<base href="/api/tutorials/lab/generated-preview/02-gen/">'));
  assert.equal(
    injectPreviewBaseForGenerated('<html><head></head></html>', 'lab', '02-gen'),
    '<html><head><base href="/api/tutorials/lab/generated-preview/02-gen/"></head></html>'
  );
  const authored = '<html><head><base href="/custom/"></head></html>';
  assert.equal(injectPreviewBaseForGenerated(authored, 'lab', '02-gen'), authored);
});

async function waitForCondition(predicate, timeoutMs = 1500, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`timeout waiting for ${label}`);
}

function listenTestHttp(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function closeTestHttp(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function expectPortRefused(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`expected 127.0.0.1:${port} to be closed`));
    }, 1500);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(`127.0.0.1:${port} still accepts connections`));
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
}

await test('preview URL parser handles markers, ANSI, validation and tunnel rewrite', async () => {
  const parser = createPreviewUrlParser();
  assert.equal(parser.push('starting server'), null);
  assert.equal(parser.push('\r\n\x1b[32mMULTILAB_PR'), null);
  assert.equal(
    parser.push('EVIEW_URL=http://127.0.0.1:8080/app?x=1\x1b[0m\r\n'),
    'http://127.0.0.1:8080/app?x=1'
  );
  assert.equal(parser.push('MULTILAB_PREVIEW_URL=http://127.0.0.1:9999/\n'), null);

  const partial = createPreviewUrlParser();
  assert.equal(partial.push('MULTILAB_PREVIEW_URL=http://localhost:7000/partial'), null);
  assert.equal(partial.flush(), 'http://localhost:7000/partial');

  const loopback = parsePreviewUrl('http://localhost:5173/path?q=1');
  assert.equal(loopback.url, 'http://localhost:5173/path?q=1');
  assert.equal(loopback.host, 'localhost');
  assert.equal(loopback.port, 5173);
  assert.equal(loopback.loopback, true);
  assert.equal(loopback.targetHost, '127.0.0.1');
  assert.equal(parsePreviewUrl('http://0.0.0.0:3000/').targetHost, '127.0.0.1');
  assert.equal(parsePreviewUrl('http://[::1]:3000/').targetHost, '::1');
  assert.equal(parsePreviewUrl('http://[::]:3000/').targetHost, '::1');
  const remote = parsePreviewUrl('https://example.test/app');
  assert.equal(remote.loopback, false);
  assert.equal(remote.port, 443);
  assert.equal(remote.targetHost, 'example.test');

  for (const bad of [
    'not a url',
    'ftp://127.0.0.1/x',
    'http://user:pass@127.0.0.1:5/',
    'http://127.0.0.1:0/',
  ]) {
    assert.throws(() => parsePreviewUrl(bad), err => err.code === 'preview_url_invalid');
  }
  assert.equal(
    rewritePreviewUrlForTunnel('http://0.0.0.0:5173/app?x=1#h', 43210),
    'http://127.0.0.1:43210/app?x=1#h'
  );
  const wrapped = previewForwardError(Object.assign(new Error('boom'), { code: 'ECONNREFUSED' }));
  assert.equal(wrapped.code, 'preview_forward_failed');
  assert.equal(wrapped.statusCode, 502);
  assert.equal(previewForwardError(new Error('x'), 'preview_forward_unsupported').statusCode, 501);
});

await test('local TCP forward proxies loopback HTTP and closes its listener', async () => {
  const { server, port } = await listenTestHttp((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`forwarded:${req.url}`);
  });
  let tunnel = null;
  try {
    tunnel = await createLocalTcpForward({ host: '127.0.0.1', port });
    assert.equal(tunnel.host, '127.0.0.1');
    assert.ok(tunnel.port > 0 && tunnel.port !== port);
    const res = await fetch(`http://127.0.0.1:${tunnel.port}/hello?x=1`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'forwarded:/hello?x=1');
  } finally {
    await tunnel?.close();
    await closeTestHttp(server);
  }
  await expectPortRefused(tunnel.port);
  await assert.rejects(
    () => createLocalTcpForward({ host: '', port: 1 }),
    err => err.code === 'preview_url_invalid'
  );
});

await test('simulated SSH session forwards loopback previews and disposes tunnels', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-sim-'));
  const { server, port } = await listenTestHttp((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('simulated-live-ok');
  });
  let session = null;
  let tunnel = null;
  try {
    const home = path.join(tmp, 'home');
    const workspaceLink = path.join(home, '.multilab', 'workspace');
    session = new SimulatedSshRuntimeSession({
      provider: null,
      workspaceLink,
      idleWorkspace: path.join(home, '.multilab', 'workspace-idle'),
      hostSavesDir: path.join(tmp, 'saves'),
      logicalWorkspace: path.join(tmp, 'logical'),
      home,
    });
    await session.prepareSession();
    tunnel = await session.openPreviewTunnel({ host: '127.0.0.1', port });
    assert.equal(session.previewTunnels.size, 1);
    assert.ok(tunnel.port > 0 && tunnel.port !== port);
    const res = await fetch(`http://127.0.0.1:${tunnel.port}/`);
    assert.equal(await res.text(), 'simulated-live-ok');
  } finally {
    await session?.dispose();
    await closeTestHttp(server);
  }
  assert.equal(session.previewTunnels.size, 0);
  await expectPortRefused(tunnel.port);
  await fs.rm(tmp, { recursive: true, force: true });
});

await test('SSH session forwards preview tunnels with forwardOut and disposes them', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-live-ssh-'));
  const { server, port } = await listenTestHttp((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ssh-live-ok');
  });
  const calls = [];
  let ended = false;
  const fakeClient = {
    forwardOut(srcHost, srcPort, dstHost, dstPort, callback) {
      calls.push({ srcHost, srcPort, dstHost, dstPort });
      const upstream = net.connect({ host: dstHost, port: dstPort });
      upstream.once('connect', () => callback(null, upstream));
      upstream.once('error', error => callback(error));
      return upstream;
    },
    end() {
      ended = true;
    },
  };
  const session = new SshRuntimeSession({ provider: null, logicalWorkspace: tmp });
  session.client = fakeClient;
  session.ready = true;
  let tunnel = null;
  try {
    tunnel = await session.openPreviewTunnel({ host: '127.0.0.1', port });
    assert.equal(session.previewTunnels.size, 1);
    const res = await fetch(`http://127.0.0.1:${tunnel.port}/tunnel`);
    assert.equal(await res.text(), 'ssh-live-ok');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].srcHost, '127.0.0.1');
    assert.equal(calls[0].dstHost, '127.0.0.1');
    assert.equal(calls[0].dstPort, port);
    assert.ok(Number.isInteger(calls[0].srcPort) && calls[0].srcPort >= 0);
  } finally {
    await session.dispose();
    await closeTestHttp(server);
  }
  assert.equal(session.previewTunnels.size, 0);
  assert.equal(ended, true);
  await expectPortRefused(tunnel.port);
  await assert.rejects(
    () => createSshTcpForward({ client: {}, host: '127.0.0.1', port: 80 }),
    err => err.code === 'preview_forward_unsupported'
  );
  await fs.rm(tmp, { recursive: true, force: true });
});

await test('LivePreviewService emits ready/error/stopped states and closes tunnels', async () => {
  const makeTunnel = () => {
    const state = { closed: 0 };
    return {
      state,
      tunnel: {
        host: '127.0.0.1',
        port: 61234,
        async close() { state.closed += 1; },
      },
    };
  };

  const service = new LivePreviewService();
  const events = [];
  const created = makeTunnel();
  let tunnelArgs = null;
  const handle = service.begin({
    session: {
      async openPreviewTunnel(args) {
        tunnelArgs = args;
        return created.tunnel;
      },
    },
    tutorialKey: 'lab',
    stepId: '01',
    generation: 2,
    commandToken: 'cmd-1',
    command: 'preview',
    onState: event => events.push(event),
  });
  await handle.observeOutput('booting\n');
  await handle.observeOutput('\x1b[32mMULTILAB_PREVIEW_URL=http://127.0.0.1:8000/app?x=1\x1b[0m\n');
  await waitForCondition(() => events.length === 1, 1500, 'ready event');
  assert.deepEqual(tunnelArgs, { host: '127.0.0.1', port: 8000 });
  assert.equal(events[0].type, 'live_preview');
  assert.equal(events[0].state, 'ready');
  assert.equal(events[0].url, 'http://127.0.0.1:61234/app?x=1');
  assert.equal(events[0].upstreamUrl, 'http://127.0.0.1:8000/app?x=1');
  assert.equal(events[0].forwarded, true);
  assert.equal(events[0].token, 'cmd-1');
  assert.equal(events[0].tutorial, 'lab');
  assert.equal(events[0].step, '01');
  assert.equal(events[0].generation, 2);
  assert.equal(events[0].command, 'preview');
  assert.equal(handle.active, true);
  assert.equal(service.size, 1);
  await handle.stop();
  assert.equal(events[1].state, 'stopped');
  assert.equal(created.state.closed, 1);
  assert.equal(handle.active, false);
  assert.equal(service.size, 0);
  await waitForCondition(() => created.state.closed === 1, 500, 'tunnel close');

  const directEvents = [];
  let openCalls = 0;
  const direct = service.begin({
    session: {
      async openPreviewTunnel() {
        openCalls += 1;
        return created.tunnel;
      },
    },
    tutorialKey: 'lab',
    stepId: '02',
    onState: event => directEvents.push(event),
  });
  await direct.observeOutput('MULTILAB_PREVIEW_URL=https://example.test/dashboard\n');
  await waitForCondition(() => directEvents.length === 1, 1500, 'direct ready');
  assert.equal(openCalls, 0);
  assert.equal(directEvents[0].forwarded, false);
  assert.equal(directEvents[0].url, 'https://example.test/dashboard');
  await direct.stop();

  const invalidEvents = [];
  const invalid = service.begin({
    session: { async openPreviewTunnel() { return created.tunnel; } },
    tutorialKey: 'lab',
    stepId: '03',
    onState: event => invalidEvents.push(event),
  });
  await invalid.observeOutput('MULTILAB_PREVIEW_URL=http://user:pass@127.0.0.1:8000/\n');
  await waitForCondition(() => invalidEvents.length === 1, 1500, 'invalid URL error');
  assert.equal(invalidEvents[0].state, 'error');
  assert.equal(invalidEvents[0].code, 'preview_url_invalid');
  await invalid.stop();

  const failedEvents = [];
  const failed = service.begin({
    session: { async openPreviewTunnel() { throw new Error('tunnel refused'); } },
    tutorialKey: 'lab',
    stepId: '04',
    onState: event => failedEvents.push(event),
  });
  await failed.observeOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:8111/\n');
  await waitForCondition(() => failedEvents.length === 1, 1500, 'forward error');
  assert.equal(failedEvents[0].state, 'error');
  assert.equal(failedEvents[0].code, 'preview_forward_failed');
  assert.ok(failedEvents[0].detail.includes('tunnel refused'));
  await failed.stop();

  const unsupportedEvents = [];
  const unsupported = service.begin({
    session: {
      async openPreviewTunnel() {
        throw Object.assign(new Error('no forwarding'), { code: 'preview_forward_unsupported' });
      },
    },
    tutorialKey: 'lab',
    stepId: '05',
    onState: event => unsupportedEvents.push(event),
  });
  await unsupported.observeOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:8112/\n');
  await waitForCondition(() => unsupportedEvents.length === 1, 1500, 'unsupported error');
  assert.equal(unsupportedEvents[0].state, 'error');
  assert.equal(unsupportedEvents[0].code, 'preview_forward_unsupported');
  await unsupported.stop();

  let resolvePending;
  let pendingOpened = false;
  let pendingClosed = 0;
  const pendingEvents = [];
  const pending = service.begin({
    session: {
      openPreviewTunnel() {
        pendingOpened = true;
        return new Promise(resolve => { resolvePending = resolve; });
      },
    },
    tutorialKey: 'lab',
    stepId: '06',
    onState: event => pendingEvents.push(event),
  });
  const pendingOutput = pending.observeOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:8113/\n');
  await waitForCondition(() => pendingOpened, 500, 'pending tunnel open');
  await pending.stop();
  resolvePending({
    host: '127.0.0.1',
    port: 62000,
    async close() { pendingClosed += 1; },
  });
  await pendingOutput;
  await waitForCondition(() => pendingClosed === 1, 500, 'pending tunnel close');
  assert.equal(pendingEvents.length, 0);

  const scoped = new LivePreviewService();
  scoped.begin({ session: {}, tutorialKey: 'lab', stepId: '01' });
  scoped.begin({ session: {}, tutorialKey: 'lab', stepId: '02' });
  scoped.begin({ session: {}, tutorialKey: 'other', stepId: '01' });
  await scoped.stopForStep('lab', '01');
  assert.equal(scoped.size, 2);
  await scoped.stopForStep('lab');
  assert.equal(scoped.size, 1);
  await scoped.stopAll();
  assert.equal(scoped.size, 0);
});

await test('CommandService starts/stops live preview for interactive preview commands', async () => {
  const events = [];
  let tunnelCalls = [];
  let tunnelClosed = 0;
  let attached = null;
  let closedHandle = false;
  const session = {
    async uploadScript() {},
    async setTutorialDataId() {},
    tempScriptPath(step, command) {
      return `/tmp/${step}.${command}.sh`;
    },
    async openPreviewTunnel(args) {
      tunnelCalls.push(args);
      return {
        host: '127.0.0.1',
        port: 45999,
        async close() { tunnelClosed += 1; },
      };
    },
    async attachCommand(script, hooks) {
      attached = hooks;
      return {
        close() { closedHandle = true; },
      };
    },
  };
  const livePreview = new LivePreviewService();
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: 'preview', type: 'preview', terminal: 'interactive' },
          step: {},
        };
      },
    },
    runtimeManager: { getSession: () => session },
    saveService: createNoopSaveService(),
    livePreview,
  });
  const hooks = {
    onOutput() {},
    onLivePreview: payload => events.push(payload),
    onDone() {},
  };

  const started = await commandService.runInteractiveCommand({
    tutorial: 'lab',
    step: '01',
    command: 'preview',
    generation: 4,
    completionToken: 'tok-1',
    hooks,
  });
  attached.onOutput('server ready\nMULTILAB_PREVIEW_URL=http://127.0.0.1:8123/\n');
  await waitForCondition(() => events.some(event => event.state === 'ready'), 1500, 'command ready');
  assert.deepEqual(tunnelCalls, [{ host: '127.0.0.1', port: 8123 }]);
  const ready = events.find(event => event.state === 'ready');
  assert.equal(ready.url, 'http://127.0.0.1:45999/');
  assert.equal(ready.upstreamUrl, 'http://127.0.0.1:8123/');
  assert.equal(ready.forwarded, true);
  assert.equal(ready.token, 'tok-1');
  attached.onDone(0);
  await waitForCondition(() => events.some(event => event.state === 'stopped'), 1500, 'command stopped');
  await waitForCondition(() => tunnelClosed === 1, 1000, 'command tunnel close');
  assert.equal(livePreview.size, 0);

  const second = await commandService.runInteractiveCommand({
    tutorial: 'lab',
    step: '01',
    command: 'preview',
    generation: 5,
    completionToken: 'tok-2',
    hooks,
  });
  attached.onOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:8123/next\n');
  await waitForCondition(
    () => events.filter(event => event.state === 'ready').length === 2,
    1500,
    'second ready'
  );
  await second.handle.close();
  await waitForCondition(
    () => events.filter(event => event.state === 'stopped').length === 2,
    1500,
    'second stopped'
  );
  await waitForCondition(() => tunnelClosed === 2, 1000, 'second tunnel close');
  assert.equal(closedHandle, true);

  const runEvents = [];
  let runAttached = null;
  const runSession = {
    async uploadScript() {},
    async setTutorialDataId() {},
    tempScriptPath(step, command) {
      return `/tmp/${step}.${command}.sh`;
    },
    async attachCommand(script, hooks) {
      runAttached = hooks;
      return { close() {} };
    },
  };
  const runService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          command: { id: 'run', type: 'run', terminal: 'interactive' },
          step: {},
        };
      },
    },
    runtimeManager: { getSession: () => runSession },
    saveService: createNoopSaveService(),
    livePreview: new LivePreviewService(),
  });
  await runService.runInteractiveCommand({
    tutorial: 'lab',
    step: '01',
    command: 'run',
    generation: 1,
    completionToken: 'tok-run',
    hooks: { onOutput() {}, onLivePreview: payload => runEvents.push(payload) },
  });
  runAttached.onOutput('MULTILAB_PREVIEW_URL=http://127.0.0.1:8123/\n');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(runEvents.length, 0);
});

const FAKE_NOTEBOOK_PYTHON = path.join(ROOT, 'tests', 'fixtures', 'fake-notebook-bridge.mjs');
let kernelRequestSeq = 0;

function startKernelJob(service, payload, timeoutMs = 8000) {
  const requestId = payload.requestId || `kernel-req-${++kernelRequestSeq}`;
  const events = [];
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const timer = setTimeout(() => {
    rejectDone(new Error(`notebook job timed out: ${JSON.stringify(events)}`));
  }, timeoutMs);
  service.submit({
    ...payload,
    requestId,
    onEvent(event) {
      events.push(event);
      if (event.event === 'job_done' && event.requestId === requestId) {
        clearTimeout(timer);
        resolveDone({ requestId, events });
      }
    },
  });
  return { requestId, events, done };
}

async function createKernelSmokeTutorial(tmp, { id = 'nb-kernel' } = {}) {
  const tutorialsDir = path.join(tmp, 'tutorials');
  const dir = path.join(tutorialsDir, id);
  await writeNotebookTutorial(dir, {
    id,
    notebookText: makeNotebookText({ source: 'print("hello notebook")\n' }),
  });
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'multilab.json'), 'utf8'));
  manifest.steps = [
    {
      id: '01-notebook',
      title: 'Notebook step',
      inherit_mode: 'template',
      needs_edit: true,
      notebook_file: 'analysis.ipynb',
      commands: [],
    },
    {
      id: '02-lecture',
      title: 'Lecture notebook',
      inherit_mode: 'template',
      needs_edit: false,
      notebook_file: 'analysis.ipynb',
      commands: [],
    },
    {
      id: '03-plain',
      title: 'Plain step',
      inherit_mode: 'template',
      needs_edit: false,
      entry_file: 'note.txt',
      commands: [],
    },
  ];
  await fs.writeFile(path.join(dir, 'multilab.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const notebookText = await fs.readFile(
    path.join(dir, 'steps', '01-notebook', 'files', 'analysis.ipynb'),
    'utf8'
  );
  const lectureDir = path.join(dir, 'steps', '02-lecture');
  await fs.mkdir(path.join(lectureDir, 'files'), { recursive: true });
  await fs.writeFile(path.join(lectureDir, 'instructions.md'), 'Lecture notebook fixture\n');
  await fs.writeFile(path.join(lectureDir, 'files', 'analysis.ipynb'), notebookText);
  const plainDir = path.join(dir, 'steps', '03-plain');
  await fs.mkdir(path.join(plainDir, 'files'), { recursive: true });
  await fs.writeFile(path.join(plainDir, 'instructions.md'), 'Plain fixture\n');
  await fs.writeFile(path.join(plainDir, 'files', 'note.txt'), 'plain\n');
  return { tutorialsDir, dir, id, notebookText };
}

async function createFakeKernelHarness(tmp, { id = 'nb-kernel', onBeginNotebook = null } = {}) {
  await fs.chmod(FAKE_NOTEBOOK_PYTHON, 0o755);
  const tutorial = await createKernelSmokeTutorial(tmp, { id });
  const packageService = new PackageService({ tutorialsDir: tutorial.tutorialsDir });
  const home = path.join(tmp, 'home');
  const workspaceLink = path.join(home, '.multilab', 'workspace');
  const provider = new LocalRuntimeProvider({
    workspaceDir: path.join(tmp, 'workspace'),
    hostSavesDir: path.join(tmp, 'saves'),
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
  const runtimeManager = new RuntimeManager({ providers: { local: provider } });
  await runtimeManager.ensureForProvider('local');
  const calls = { assert: [], activate: [], active: [], beginNotebook: [], finishNotebook: [], gate: [] };
  const saveService = {
    async assertStepCommand(tutorialKey, stepId, opts = {}) {
      calls.assert.push({ tutorial: tutorialKey, step: stepId, opts });
    },
    async activateActiveStepWorkspace(args) {
      calls.activate.push(args);
    },
    assertActiveStep(...args) {
      calls.active.push(args);
    },
    beginNotebook(spec) {
      if (onBeginNotebook) onBeginNotebook(spec);
      calls.beginNotebook.push(spec);
      calls.gate.push(['begin', spec]);
    },
    finishNotebook(token) {
      calls.finishNotebook.push(token);
      calls.gate.push(['finish', token]);
    },
  };
  const service = new NotebookKernelService({
    packageService,
    runtimeManager,
    saveService,
    notebookPython: FAKE_NOTEBOOK_PYTHON,
  });
  return {
    ...tutorial,
    packageService,
    provider,
    runtimeManager,
    service,
    saveService,
    calls,
  };
}

await test('sanitizeNotebookOutputs enforces output, total and image caps', () => {
  const limits = { outputBytes: 20, totalBytes: 60, imageBytes: 10 };
  const original = { output_type: 'stream', name: 'stdout', text: 'a'.repeat(30) };
  const sanitized = sanitizeNotebookOutputs([
    original,
    { output_type: 'stream', name: 'bogus', text: 'bbbbb' },
    {
      output_type: 'execute_result',
      execution_count: 7,
      metadata: {},
      data: { 'text/plain': 'c'.repeat(30) },
    },
    { output_type: 'display_data', metadata: {}, data: { 'text/html': '<b>x</b>' } },
    { output_type: 'display_data', metadata: {}, data: { 'image/png': 'QUJD' } },
    { output_type: 'display_data', metadata: {}, data: { 'image/png': 'A'.repeat(100) } },
    {
      output_type: 'error',
      ename: 'ValueError',
      evalue: 'bad',
      traceback: ['x'.repeat(100)],
    },
    { output_type: 'stream', name: 'stdout', text: 'tail' },
    null,
  ], limits);
  assert.equal(sanitized.length, 7);
  assert.equal(sanitized[0].text.length, 20);
  assert.equal(sanitized[0].metadata.multilab_truncated, true);
  assert.equal(original.metadata, undefined);
  assert.equal(sanitized[1].name, 'stdout');
  assert.equal(sanitized[1].text, 'bbbbb');
  assert.equal(sanitized[2].execution_count, 7);
  assert.equal(sanitized[2].data['text/plain'].length, 20);
  assert.equal(sanitized[2].metadata.multilab_truncated, true);
  assert.equal(sanitized[3].data['text/html'], '<b>x</b>');
  assert.equal(sanitized[4].data['image/png'], 'QUJD');
  assert.equal(sanitized.some(output => output.data && output.data['image/png']?.startsWith('AAAA')), false);
  const errorOutput = sanitized.find(output => output.output_type === 'error');
  assert.ok(errorOutput.traceback.join('\n').length <= 20);
  assert.equal(errorOutput.metadata.multilab_truncated, true);
  const tail = sanitized.at(-1);
  assert.equal(tail.output_type, 'stream');
  assert.equal(tail.text, '');
  assert.equal(tail.metadata.multilab_truncated, true);

  const big = sanitizeNotebookOutputs([{
    output_type: 'stream',
    name: 'stdout',
    text: 'x'.repeat(NOTEBOOK_OUTPUT_LIMITS.outputBytes + 1024),
  }]);
  assert.ok(Buffer.byteLength(big[0].text, 'utf8') <= NOTEBOOK_OUTPUT_LIMITS.outputBytes);
  assert.equal(big[0].metadata.multilab_truncated, true);
  const hugeImage = sanitizeNotebookOutputs([{
    output_type: 'display_data',
    metadata: {},
    data: { 'image/png': 'A'.repeat(Math.ceil(NOTEBOOK_OUTPUT_LIMITS.imageBytes * 4 / 3) + 64) },
  }]);
  assert.equal(hugeImage.length, 0);
});

await test('NotebookKernelService rejects invalid requests, unavailable notebooks and read-only steps', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-validate-'));
  let service = null;
  try {
    const tutorial = await createKernelSmokeTutorial(tmp);
    const packageService = new PackageService({ tutorialsDir: tutorial.tutorialsDir });
    const saveCalls = [];
    const saveService = {
      async assertStepCommand(tutorialKey, stepId, opts = {}) {
        saveCalls.push({ tutorial: tutorialKey, step: stepId, opts });
        if (stepId === '02-lecture') {
          const error = new Error('read-only lecture step');
          error.code = 'step_not_editable';
          error.statusCode = 403;
          throw error;
        }
        if (opts.generation === 999) {
          const error = new Error('step generation is stale');
          error.code = 'step_stale';
          error.statusCode = 409;
          throw error;
        }
      },
      async activateActiveStepWorkspace() {},
      assertActiveStep() {},
      beginNotebook() {},
      finishNotebook() {},
    };
    const runtimeManager = {
      getSession() {
        const error = new Error('Lab is not connected; connect SSH in Diagnostics');
        error.code = 'lab_unconfigured';
        error.statusCode = 503;
        throw error;
      },
    };
    service = new NotebookKernelService({
      packageService,
      runtimeManager,
      saveService,
      notebookPython: FAKE_NOTEBOOK_PYTHON,
    });
    const expectError = async (payload, code) => {
      const job = startKernelJob(service, {
        tutorial: 'nb-kernel',
        step: '01-notebook',
        ...payload,
      });
      const { events } = await job.done;
      const error = events.find(event => event.event === 'error');
      assert.equal(events.at(-1).event, 'job_done');
      assert.equal(events.at(-1).status, 'error');
      assert.equal(error?.code, code, JSON.stringify(events));
    };
    await expectError({ cells: [] }, 'invalid_request');
    await expectError({ cells: [{ index: -1, source: 'x' }] }, 'invalid_request');
    await expectError({ cells: [{ index: 0, source: 7 }] }, 'invalid_request');
    await expectError({ step: '03-plain', cells: [{ index: 0, source: 'x' }] }, 'notebook_not_available');
    await expectError({ step: '02-lecture', cells: [{ index: 0, source: 'x' }] }, 'step_not_editable');
    await expectError({ generation: 999, cells: [{ index: 0, source: 'x' }] }, 'step_stale');
    await expectError({ cells: [{ index: 0, source: 'x' }] }, 'lab_unconfigured');
    assert.ok(saveCalls.some(call => (
      call.tutorial === 'nb-kernel'
      && call.step === '01-notebook'
      && call.opts.requireEditable === true
    )));
  } finally {
    await service?.shutdown({ reason: 'test-end' }).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('NotebookKernelService acquires and releases the notebook gate through SaveService per job', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-gate-'));
  let failNext = false;
  const harness = await createFakeKernelHarness(tmp, {
    onBeginNotebook() {
      if (failNext) {
        const error = new Error('a shell command is still running');
        error.code = 'command_busy';
        throw error;
      }
    },
  });
  const { service, calls } = harness;
  const gateCalls = () => calls.gate.map(([kind, value]) => [kind, value]);
  try {
    const ok = startKernelJob(service, {
      tutorial: 'nb-kernel',
      step: '01-notebook',
      generation: 4,
      cells: [{ index: 0, source: 'print("gate-ok")\n' }],
    });
    const okDone = await ok.done;
    assert.equal(okDone.events.at(-1).status, 'ok', JSON.stringify(okDone.events));
    assert.deepEqual(gateCalls(), [
      ['begin', {
        tutorial: 'nb-kernel',
        step: '01-notebook',
        generation: 4,
        token: ok.requestId,
      }],
      ['finish', ok.requestId],
    ]);

    failNext = true;
    const blocked = startKernelJob(service, {
      tutorial: 'nb-kernel',
      step: '01-notebook',
      generation: 4,
      cells: [{ index: 0, source: 'print("blocked")\n' }],
    });
    const blockedDone = await blocked.done;
    const error = blockedDone.events.find(event => event.event === 'error');
    assert.equal(error?.code, 'command_busy');
    assert.equal(blockedDone.events.at(-1).event, 'job_done');
    assert.equal(blockedDone.events.at(-1).status, 'error');
    assert.equal(calls.beginNotebook.length, 1, 'rejected job does not release another owner gate');
    assert.equal(calls.finishNotebook.length, 1);

    await assert.rejects(
      () => service.restart({
        tutorial: 'nb-kernel',
        step: '01-notebook',
        generation: 4,
      }),
      error => error.code === 'command_busy'
    );
    assert.equal(calls.beginNotebook.length, 1, 'rejected restart does not acquire the gate');
    assert.equal(calls.finishNotebook.length, 1);
    failNext = false;
    const restartEvents = [];
    const restarted = await service.restart({
      tutorial: 'nb-kernel',
      step: '01-notebook',
      generation: 4,
      onEvent: event => restartEvents.push(event),
    });
    assert.equal(restarted.restarted, true);
    assert.equal(calls.beginNotebook.length, 2, 'restart holds the gate while mutating state');
    const restartSpec = calls.beginNotebook[1];
    assert.equal(restartSpec.tutorial, 'nb-kernel');
    assert.equal(restartSpec.step, '01-notebook');
    assert.equal(restartSpec.generation, 4);
    assert.ok(String(restartSpec.token).startsWith('restart-'));
    assert.equal(calls.finishNotebook[1], restartSpec.token);
    assert.equal(calls.finishNotebook.length, 2, 'restart releases its gate token');

    // A restart queued behind an active job waits for that job to finish and
    // release its token before acquiring its own notebook gate.
    const beforeRestart = calls.gate.length;
    const slow = startKernelJob(service, {
      tutorial: 'nb-kernel',
      step: '01-notebook',
      generation: 4,
      cells: [{ index: 0, source: 'emit-slow\n' }],
    });
    await waitForCondition(
      () => slow.events.some(event => event.event === 'stream' && event.text.includes('partial')),
      4000,
      'slow gate stream'
    );
    await service.restart({
      tutorial: 'nb-kernel',
      step: '01-notebook',
      generation: 4,
    });
    const slowDone = await slow.done;
    assert.equal(slowDone.events.at(-1).status, 'interrupted');
    const queuedGate = calls.gate.slice(beforeRestart).map(([kind]) => kind);
    assert.deepEqual(
      queuedGate,
      ['begin', 'finish', 'begin', 'finish'],
      'active job releases the gate before restart acquires it'
    );
    assert.equal(calls.gate[beforeRestart][1].token, slow.requestId);
    assert.deepEqual(calls.gate[beforeRestart + 1], ['finish', slow.requestId]);
    assert.ok(String(calls.gate[beforeRestart + 2][1].token).startsWith('restart-'));

    // Concurrent restarts are serialized as control jobs instead of racing.
    const concurrentStart = calls.gate.length;
    const [firstRestart, secondRestart] = await Promise.all([
      service.restart({ tutorial: 'nb-kernel', step: '01-notebook', generation: 4 }),
      service.restart({ tutorial: 'nb-kernel', step: '01-notebook', generation: 4 }),
    ]);
    assert.equal(firstRestart.restarted, true);
    assert.equal(secondRestart.restarted, true);
    const concurrentGate = calls.gate.slice(concurrentStart);
    assert.deepEqual(
      concurrentGate.map(([kind]) => kind),
      ['begin', 'finish', 'begin', 'finish'],
      'restart control jobs run one at a time'
    );
    assert.equal(concurrentGate[1][1], concurrentGate[0][1].token);
    assert.equal(concurrentGate[3][1], concurrentGate[2][1].token);
  } finally {
    await service.shutdown({ reason: 'test-end' }).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('NotebookKernelService streams cell events, queues jobs and handles interrupt/restart/shutdown', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-run-'));
  const harness = await createFakeKernelHarness(tmp);
  const { service, calls, runtimeManager } = harness;
  try {
    const context = { tutorial: 'nb-kernel', step: '01-notebook', generation: 4 };
    const first = startKernelJob(service, {
      ...context,
      cells: [
        { index: 0, source: 'print("hello")\nemit-stderr\nemit-result\n' },
        { index: 1, source: 'emit-error\n' },
      ],
    });
    const firstDone = await first.done;
    const events = firstDone.events;
    assert.ok(events.some(event => event.event === 'kernel_status' && event.status === 'starting'));
    assert.ok(events.some(event => event.event === 'cell_started' && event.cellIndex === 0));
    const input = events.find(event => event.event === 'execute_input' && event.cellIndex === 0);
    assert.equal(input.executionCount, 1);
    assert.ok(events.some(event => (
      event.event === 'stream'
      && event.cellIndex === 0
      && event.name === 'stdout'
      && event.text === 'hello\n'
    )));
    assert.ok(events.some(event => (
      event.event === 'stream'
      && event.cellIndex === 0
      && event.name === 'stderr'
      && event.text === 'fake-stderr\n'
    )));
    const display = events.find(event => event.event === 'display' && event.cellIndex === 0);
    assert.equal(display.output.output_type, 'execute_result');
    assert.deepEqual(display.output.data, { 'text/plain': '42' });
    const cell0Done = events.find(event => event.event === 'cell_done' && event.cellIndex === 0);
    assert.equal(cell0Done.status, 'ok');
    assert.equal(cell0Done.executionCount, 1);
    assert.equal(cell0Done.outputs.length, 3);
    const cell1Done = events.find(event => event.event === 'cell_done' && event.cellIndex === 1);
    assert.equal(cell1Done.status, 'error');
    assert.equal(cell1Done.outputs[0].ename, 'ValueError');
    assert.equal(events.at(-1).event, 'job_done');
    assert.equal(events.at(-1).status, 'error');
    assert.ok(
      events.findIndex(event => event.event === 'cell_done' && event.cellIndex === 0)
      < events.findIndex(event => event.event === 'cell_started' && event.cellIndex === 1)
    );
    assert.ok(calls.activate.some(call => (
      call.tutorial === 'nb-kernel'
      && call.step === '01-notebook'
      && call.generation === 4
    )));
    assert.ok(calls.active.some(call => call[0] === 'nb-kernel' && call[1] === '01-notebook'));
    await waitForCondition(() => !service.isBusy(), 2000, 'idle after first job');
    assert.equal(service.status().busy, false);

    const slow = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'emit-slow\n' }],
    });
    await waitForCondition(
      () => slow.events.some(event => event.event === 'stream' && event.text.includes('partial')),
      4000,
      'slow stream'
    );
    assert.equal(service.isBusy(), true);
    const queued = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'print("queued")\n' }],
    });
    const interruptEvents = [];
    const interrupted = await service.interrupt({
      ...context,
      onEvent: event => interruptEvents.push(event),
    });
    assert.equal(interrupted.interrupted, true);
    assert.equal(interrupted.dropped, 1);
    const slowDone = await slow.done;
    assert.equal(slowDone.events.at(-1).status, 'interrupted');
    const slowCellDone = slowDone.events.find(event => event.event === 'cell_done');
    assert.equal(slowCellDone.interrupted, true);
    assert.ok(slowCellDone.outputs.some(output => (
      output.output_type === 'error' && output.ename === 'KeyboardInterrupt'
    )));
    const queuedDone = await queued.done;
    assert.equal(queuedDone.events.at(-1).status, 'cancelled');
    assert.equal(queuedDone.events.some(event => event.event === 'cell_started'), false);
    await waitForCondition(() => !service.isBusy(), 2000, 'idle after interrupt');
    assert.ok(interruptEvents.some(event => event.event === 'kernel_status'));

    const afterInterrupt = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'print("after")\n' }],
    });
    const afterDone = await afterInterrupt.done;
    assert.ok(afterDone.events.some(event => event.event === 'stream' && event.text === 'after\n'));
    assert.equal(afterDone.events.at(-1).status, 'ok');
    assert.equal(afterDone.events.find(event => event.event === 'execute_input').executionCount, 4);

    const slow2 = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'emit-slow\n' }],
    });
    await waitForCondition(
      () => slow2.events.some(event => event.event === 'stream' && event.text.includes('partial')),
      4000,
      'slow2 stream'
    );
    const restartEvents = [];
    const restarted = await service.restart({
      ...context,
      onEvent: event => restartEvents.push(event),
    });
    assert.equal(restarted.restarted, true);
    const slow2Done = await slow2.done;
    assert.equal(slow2Done.events.at(-1).status, 'interrupted');
    assert.ok(restartEvents.some(event => (
      event.event === 'kernel_status' && event.status === 'restarting'
    )));
    const fresh = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'print("fresh")\nemit-result\n' }],
    });
    const freshDone = await fresh.done;
    assert.equal(freshDone.events.find(event => event.event === 'execute_input').executionCount, 1);
    assert.equal(freshDone.events.at(-1).status, 'ok');

    const crash = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'bridge-crash\n' }],
    });
    const crashDone = await crash.done;
    assert.equal(crashDone.events.at(-1).status, 'error');
    const crashError = crashDone.events.find(event => event.event === 'error');
    assert.equal(crashError?.code, 'notebook_kernel_exited');
    await waitForCondition(() => !service.isBusy(), 2000, 'idle after crash');
    const recovered = startKernelJob(service, {
      ...context,
      cells: [{ index: 0, source: 'print("recovered")\n' }],
    });
    const recoveredDone = await recovered.done;
    assert.ok(recoveredDone.events.some(event => event.event === 'stream' && event.text === 'recovered\n'));
    assert.equal(recoveredDone.events.at(-1).status, 'ok');
  } finally {
    await service.shutdown({ reason: 'test-end' }).catch(() => {});
    await runtimeManager.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('NotebookKernelService surfaces bridge startup errors as notebook_kernel_unavailable', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-unavailable-'));
  let service = null;
  let runtimeManager = null;
  try {
    const tutorial = await createKernelSmokeTutorial(tmp);
    const packageService = new PackageService({ tutorialsDir: tutorial.tutorialsDir });
    const brokenPython = path.join(tmp, 'broken-notebook-python');
    await fs.writeFile(brokenPython, [
      '#!/bin/sh',
      'echo \'{"type":"bridge_error","code":"notebook_kernel_unavailable","message":"Python packages ipykernel and jupyter_client are required on the lab machine"}\'',
      'sleep 0.5',
      'exit 1',
      '',
    ].join('\n'));
    await fs.chmod(brokenPython, 0o755);
    const home = path.join(tmp, 'home');
    const provider = new LocalRuntimeProvider({
      workspaceDir: path.join(tmp, 'workspace'),
      hostSavesDir: path.join(tmp, 'saves'),
      workspaceLink: path.join(home, '.multilab', 'workspace'),
      notebookPython: brokenPython,
    });
    provider.session.home = home;
    provider.session.rcFile = path.join(home, '.multilab', 'bashrc');
    const scriptsDir = path.join(tmp, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    provider.session.tempScriptPath = (stepId, commandId) => (
      path.join(scriptsDir, `${stepId}.${commandId}.py`)
    );
    runtimeManager = new RuntimeManager({ providers: { local: provider } });
    await runtimeManager.ensureForProvider('local');
    service = new NotebookKernelService({
      packageService,
      runtimeManager,
      saveService: {
        async assertStepCommand() {},
        async activateActiveStepWorkspace() {},
        assertActiveStep() {},
        beginNotebook() {},
        finishNotebook() {},
      },
      notebookPython: brokenPython,
    });
    const job = startKernelJob(service, {
      tutorial: 'nb-kernel',
      step: '01-notebook',
      cells: [{ index: 0, source: 'print("x")\n' }],
    });
    const { events } = await job.done;
    const error = events.find(event => event.event === 'error');
    assert.equal(error?.code, 'notebook_kernel_unavailable');
    assert.match(error.message, /ipykernel and jupyter_client/);
    assert.equal(events.at(-1).status, 'error');
    await waitForCondition(() => !service.isBusy(), 2000, 'idle after startup failure');
  } finally {
    await service?.shutdown({ reason: 'test-end' }).catch(() => {});
    await runtimeManager?.clearSession().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SaveService shuts down notebook kernel on lifecycle events but not on save', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-lifecycle-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const dir = path.join(tutorialsDir, 'nb-life');
    await writeNotebookTutorial(dir, {
      id: 'nb-life',
      notebookText: makeNotebookText({ source: 'print("template")\n' }),
      solutionText: makeNotebookText({ source: 'print("solution")\n' }),
    });
    const reasons = [];
    let failShutdown = false;
    const { saveService } = createSaveService(tmp, [], tutorialsDir, null, {
      shutdownNotebookKernel: async (reason) => {
        reasons.push(reason);
        if (failShutdown) throw new Error('kernel cleanup failed');
      },
    });
    await saveService.loadStepState('nb-life', '01-notebook');
    assert.deepEqual(reasons, ['step-load']);
    await saveService.saveStepState('nb-life', '01-notebook');
    assert.deepEqual(reasons, ['step-load']);
    await saveService.loadStepState('nb-life', '01-notebook');
    assert.deepEqual(reasons, ['step-load', 'step-load']);
    await saveService.resetStepState('nb-life', '01-notebook');
    await saveService.applySolution('nb-life', '01-notebook');
    await saveService.clearTutorialProgress('nb-life');
    assert.deepEqual(reasons, [
      'step-load',
      'step-load',
      'step-reset',
      'step-solution',
      'progress-cleared',
    ]);

    failShutdown = true;
    const loaded = await saveService.loadStepState('nb-life', '01-notebook');
    assert.equal(loaded.step, '01-notebook');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('RuntimeCoordinator shuts down notebook kernel on environment switch and session drop', async () => {
  const reasons = [];
  const environmentWrites = [];
  let activeProviderKind = 'local';
  let hasSession = true;
  const coordinator = new RuntimeCoordinator({
    packageService: {
      async loadTutorial() {
        return { id: 'c-debug-lab' };
      },
    },
    saveService: {
      activeStep: null,
      runExclusive: fn => fn(),
      async getProgress() {
        return { current_step: null };
      },
      async loadStepState() {
        return { step: '01' };
      },
    },
    workspaceService: {
      async flushLabToHost() {},
      forgetLabWorkspace() {},
    },
    runtimeManager: {
      hasSession: () => hasSession,
      getActiveProviderKind: () => activeProviderKind,
      async ensureForProvider(kind) {
        activeProviderKind = kind;
        return { replaced: false };
      },
      async clearSession() {
        hasSession = false;
      },
      registerProvider(kind) {
        this.registered = kind;
      },
      setSelectedProviderKind() {},
    },
    sshRuntimeProvider: {
      async disconnect() {
        return { connected: false };
      },
    },
    environmentStore: {
      async write(value) {
        environmentWrites.push(value);
      },
    },
    localLabSupported: () => true,
    notebookKernel: {
      async shutdown({ reason } = {}) {
        reasons.push(reason);
      },
    },
  });
  await coordinator.switchEnvironmentPreservingSaves('c-debug-lab', 'local');
  hasSession = true;
  await coordinator.dropActiveSession();
  hasSession = true;
  await coordinator.switchLocalProvider({ kind: 'local' });
  hasSession = true;
  await coordinator.disconnectSsh();
  assert.deepEqual(reasons, [
    'environment-switch',
    'session-drop',
    'local-provider-switch',
    'session-drop',
  ]);
  assert.deepEqual(environmentWrites, [null]);
});

await test('RuntimeCoordinator flushes and clears the session before changing the SSH connection target', async () => {
  const calls = [];
  const environmentWrites = [];
  let activeProviderKind = null;
  let hasSession = false;
  let savedHost = 'old.example';
  const coordinator = new RuntimeCoordinator({
    packageService: null,
    saveService: {
      activeStep: null,
      runExclusive: fn => fn(),
    },
    workspaceService: {
      async flushLabToHost() { calls.push('flush'); },
      forgetLabWorkspace() { calls.push('forget'); },
    },
    runtimeManager: {
      hasSession: () => hasSession,
      getActiveProviderKind: () => activeProviderKind,
      async clearSession() {
        calls.push('clear');
        hasSession = false;
        activeProviderKind = null;
      },
      setSelectedProviderKind(kind) { calls.push(`selected:${kind}`); },
    },
    sshRuntimeProvider: {
      connectionTargetChanges(partial = {}) {
        const host = partial.host ?? savedHost;
        return host !== savedHost;
      },
      async applyConnection(partial = {}) {
        calls.push(`apply:${partial.host || savedHost}`);
        if (partial.host) savedHost = partial.host;
        return { host: savedHost, connected: false, ready: false };
      },
    },
    environmentStore: {
      async write(value) {
        environmentWrites.push(value);
        calls.push(`env:${value}`);
      },
    },
    eventBus: {
      publish(event) { calls.push(`event:${event.data.reason}`); },
    },
    notebookKernel: {
      async shutdown({ reason }) { calls.push(`shutdown:${reason}`); },
    },
    livePreview: {
      async stopAll() { calls.push('preview-stop'); },
    },
  });
  activeProviderKind = 'ssh';
  hasSession = true;
  const changed = await coordinator.updateSshConnection({
    host: 'new.example',
    port: 2222,
    username: 'lab',
  });
  assert.equal(changed.connection.host, 'new.example');
  assert.deepEqual(calls, [
    'shutdown:session-drop',
    'preview-stop',
    'flush',
    'forget',
    'clear',
    'selected:null',
    'env:null',
    'event:session-drop',
    'apply:new.example',
  ]);
  assert.deepEqual(environmentWrites, [null]);
  assert.equal(hasSession, false);

  calls.length = 0;
  activeProviderKind = 'ssh';
  hasSession = true;
  const unchanged = await coordinator.updateSshConnection({ password: 'secret' });
  assert.equal(unchanged.connection.host, 'new.example');
  assert.deepEqual(calls, ['apply:new.example']);
  assert.equal(hasSession, true);
  assert.equal(activeProviderKind, 'ssh');
});

await test('SshRuntimeSession openProcess uses a raw exec channel with write and close', async () => {
  const { EventEmitter } = await import('events');
  const commands = [];
  const writes = [];
  const stdoutChunks = [];
  const stderrChunks = [];
  const exits = [];
  const stream = new EventEmitter();
  stream.stderr = new EventEmitter();
  stream.write = data => { writes.push(data); return true; };
  stream.end = () => { stream.ended = true; };
  stream.signal = name => { stream.signalled = name; };
  const session = new SshRuntimeSession({ provider: null, logicalWorkspace: '/home/student/workspace' });
  session.ready = true;
  session.workspaceLink = '/home/student/workspace';
  session.client = {
    exec(command, cb) {
      commands.push(command);
      cb(null, stream);
    },
  };
  const processHandle = await session.openProcess(
    ['python3', '-u', '/home/student/workspace/tmp/bridge.py'],
    {
      cwd: '/home/student/workspace',
      env: { TEST_VAR: 'x' },
      onStdout: chunk => stdoutChunks.push(chunk),
      onStderr: chunk => stderrChunks.push(chunk),
      onExit: (code, signal) => exits.push({ code, signal }),
    }
  );
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes("cd '/home/student/workspace'"));
  assert.ok(commands[0].includes("TEST_VAR='x'"));
  assert.ok(commands[0].includes("python3 -u /home/student/workspace/tmp/bridge.py"));
  assert.equal(processHandle.write('{"op":"ping"}\n'), true);
  assert.deepEqual(writes, ['{"op":"ping"}\n']);
  stream.emit('data', Buffer.from('{"type":"ready"}\n'));
  stream.stderr.emit('data', Buffer.from('warn\n'));
  assert.deepEqual(stdoutChunks, ['{"type":"ready"}\n']);
  assert.deepEqual(stderrChunks, ['warn\n']);
  processHandle.close();
  assert.equal(stream.ended, true);
  assert.equal(stream.signalled, 'TERM');
  stream.emit('close', 0, null);
  stream.emit('close', 0, null);
  assert.deepEqual(exits, [{ code: 0, signal: null }]);
  assert.equal(processHandle.write('after'), false);
});

await test('PythonEnvironment normalizes descriptors and builds session env', () => {
  assert.equal(normalizePythonEnvironment(null), null);
  assert.equal(normalizePythonEnvironment({ type: 'conda', python: 'relative/python' }), null);
  assert.equal(normalizePythonEnvironment({ type: 'conda', python: '/opt/python3\nrm -rf /' }), null);
  assert.equal(normalizePythonEnvironment({ type: 'weird', python: '/opt/python3' }), null);

  const conda = normalizePythonEnvironment({
    type: 'conda',
    name: 'ml',
    python: '/opt/conda/envs/ml/bin/python3/',
    envDir: '/opt/conda/envs/ml/',
    version: '3.11.15',
    ipykernel: true,
    jupyter_client: true,
  });
  assert.deepEqual(conda, {
    key: 'conda:/opt/conda/envs/ml/bin/python3',
    type: 'conda',
    name: 'ml',
    python: '/opt/conda/envs/ml/bin/python3',
    binDir: '/opt/conda/envs/ml/bin',
    envDir: '/opt/conda/envs/ml',
    version: '3.11.15',
    ipykernel: true,
    jupyterClient: true,
  });
  const system = normalizePythonEnvironment({ type: 'system', python: '/usr/bin/python3' });
  assert.equal(system.key, 'system:/usr/bin/python3');
  assert.equal(system.name, 'python3');
  assert.equal(system.binDir, '/usr/bin');
  assert.equal(samePythonEnvironment(conda, { ...conda }), true);
  assert.equal(samePythonEnvironment(conda, { ...conda, key: 'conda:ml' }), false);
  assert.equal(samePythonEnvironment(null, null), true);
  assert.equal(samePythonEnvironment(null, conda), false);

  const baseEnv = { PATH: '/usr/bin', HOME: '/home/student' };
  const condaEnv = pythonEnvProcessEnv(conda, baseEnv);
  assert.equal(condaEnv.PATH, '/opt/conda/envs/ml/bin:/usr/bin');
  assert.equal(condaEnv.CONDA_PREFIX, '/opt/conda/envs/ml');
  assert.equal(condaEnv.CONDA_DEFAULT_ENV, 'ml');
  assert.equal(condaEnv.CONDA_SHLVL, '1');
  assert.equal(baseEnv.PATH, '/usr/bin');
  assert.equal(pythonEnvProcessEnv(null, baseEnv).PATH, '/usr/bin');

  const venv = normalizePythonEnvironment({
    type: 'venv',
    name: 'course',
    python: "/tmp/o'malley/venv/bin/python3",
    envDir: "/tmp/o'malley/venv",
  });
  const venvEnv = pythonEnvProcessEnv(venv, baseEnv);
  assert.equal(venvEnv.VIRTUAL_ENV, "/tmp/o'malley/venv");
  assert.equal(venvEnv.CONDA_PREFIX, undefined);

  const prefix = pythonEnvShellPrefix(conda);
  assert.ok(prefix.includes("PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(prefix.includes("CONDA_PREFIX='/opt/conda/envs/ml'"));
  assert.ok(prefix.includes("CONDA_DEFAULT_ENV='ml'"));
  assert.ok(prefix.includes('CONDA_SHLVL=1'));
  assert.ok(prefix.endsWith(' '));
  assert.ok(pythonEnvShellPrefix(venv).includes("VIRTUAL_ENV='/tmp/o'\\''malley/venv'"));
  assert.equal(pythonEnvShellPrefix(null), '');
  const rc = pythonEnvRcLines(conda);
  assert.ok(rc.includes("export PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(rc.includes("export CONDA_PREFIX='/opt/conda/envs/ml'"));
  assert.equal(pythonEnvRcLines(null), '');
});

await test('localRcFileContents and LocalRuntimeSession apply the selected python environment', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-pyenv-local-'));
  const home = path.join(tmp, 'home');
  const envDir = path.join(tmp, 'envs', 'ml');
  const binDir = path.join(envDir, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(
    path.join(binDir, 'python3'),
    '#!/bin/sh\necho "selected-python: $CONDA_PREFIX"\n',
    { mode: 0o755 }
  );
  try {
    const env = normalizePythonEnvironment({
      type: 'conda',
      name: 'ml',
      python: path.join(binDir, 'python3'),
      envDir,
    });
    const rc = localRcFileContents({
      workspace: path.join(home, '.multilab', 'workspace'),
      home,
      pidDir: path.join(home, '.multilab', 'shells'),
      genFile: path.join(home, '.multilab', 'ws-gen'),
      pythonEnv: env,
    });
    assert.ok(rc.includes(`export PATH='${binDir}':\"$PATH\"`));
    assert.ok(rc.includes(`export CONDA_PREFIX='${envDir}'`));
    assert.ok(rc.includes("export CONDA_DEFAULT_ENV='ml'"));
    assert.ok(rc.indexOf('export CONDA_PREFIX') < rc.indexOf('PS1='));
    const plain = localRcFileContents({ workspace: '/ws', home: '/home/student' });
    assert.equal(plain.includes('CONDA_PREFIX'), false);

    const session = new LocalRuntimeSession({
      provider: null,
      workspaceLink: path.join(home, '.multilab', 'workspace'),
      home,
    });
    await session.prepareSession();
    const rcPath = path.join(home, '.multilab', 'bashrc');
    const initialRc = await fs.readFile(rcPath, 'utf8');
    assert.equal(initialRc.includes('CONDA_PREFIX'), false);
    assert.equal(await fs.stat(session.shellPidDir).then(stat => stat.isDirectory()), true);
    assert.equal(session.shellPidDir, path.join(home, '.multilab', 'shells'));
    assert.equal(session.workspaceGenFile, path.join(home, '.multilab', 'ws-gen'));
    assert.ok(initialRc.includes(`echo $$ > '${home}/.multilab/shells'/$$`));
    assert.ok(initialRc.includes(`gen=$(cat '${home}/.multilab/ws-gen'`));

    const traced = [];
    const tracedSession = instrumentRuntimeSession(session, {
      trace: { enabled: true, record: entry => traced.push(entry) },
      provider: 'local',
    });
    await tracedSession.setPythonEnvironment(env);
    assert.ok(traced.some(entry => entry.op === 'setPythonEnvironment'));
    const written = await fs.readFile(rcPath, 'utf8');
    assert.ok(written.includes(`export PATH='${binDir}':\"$PATH\"`));
    assert.ok(written.includes(`export CONDA_PREFIX='${envDir}'`));

    const pythonResult = await session.exec(['bash', '-c', 'python3 --probe']);
    assert.equal(pythonResult.exitCode, 0);
    assert.equal(pythonResult.stdout.trim(), `selected-python: ${envDir}`);
    const shellResult = await session.exec(['bash', '-c', 'printf "%s|%s" "$PATH" "$CONDA_PREFIX"']);
    assert.ok(shellResult.stdout.startsWith(`${binDir}:`));
    assert.ok(shellResult.stdout.endsWith(`|${envDir}`));

    await session.setPythonEnvironment(null);
    const cleared = await fs.readFile(rcPath, 'utf8');
    assert.equal(cleared.includes('CONDA_PREFIX'), false);
    const after = await session.exec(['bash', '-c', 'printf %s "${CONDA_PREFIX-}"']);
    assert.equal(after.stdout, '');
    await session.dispose?.();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SshRuntimeSession applies the selected python environment to commands and rcfile', async () => {
  const { EventEmitter } = await import('events');
  const env = normalizePythonEnvironment({
    type: 'conda',
    name: 'ml',
    python: '/opt/conda/envs/ml/bin/python3',
    envDir: '/opt/conda/envs/ml',
  });
  const commands = [];
  const writes = [];
  const session = new SshRuntimeSession({ provider: null, logicalWorkspace: '/home/student/workspace' });
  session.ready = true;
  session.remoteHome = '/home/student';
  session.rcRemotePath = '/home/student/.multilab/bashrc';
  session.workspaceLink = '/home/student/workspace';
  session.client = {
    exec(command, opts, cb) {
      const callback = typeof opts === 'function' ? opts : cb;
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.write = () => true;
      stream.end = () => {};
      commands.push(command);
      callback(null, stream);
      setImmediate(() => stream.emit('close', 0));
      return stream;
    },
    sftp(cb) {
      cb(null, {
        mkdir(dir, done) { done(null); },
        createWriteStream(dest, opts) {
          const stream = new EventEmitter();
          stream.end = content => {
            writes.push({ dest, content, mode: opts?.mode });
            setImmediate(() => stream.emit('close'));
          };
          return stream;
        },
        end() {},
      });
    },
  };

  await session.setPythonEnvironment(env);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].dest, '/home/student/.multilab/bashrc');
  assert.ok(writes[0].content.includes("export PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(writes[0].content.includes("export CONDA_PREFIX='/opt/conda/envs/ml'"));
  commands.length = 0;

  const execResult = await session.exec(['python3', '-c', 'print(1)'], {
    cwd: '/home/student/workspace',
    env: { FOO: 'bar' },
  });
  assert.equal(execResult.exitCode, 0);
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes("PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(commands[0].includes("CONDA_PREFIX='/opt/conda/envs/ml'"));
  assert.ok(commands[0].includes("CONDA_DEFAULT_ENV='ml'"));
  assert.ok(commands[0].includes('CONDA_SHLVL=1'));
  assert.ok(commands[0].includes("FOO='bar'"));
  assert.ok(commands[0].includes('python3 -c'));
  assert.ok(commands[0].indexOf('PATH=') < commands[0].indexOf('python3'));

  commands.length = 0;
  const handle = await session.openProcess(['python3', '-u', '/home/student/workspace/bridge.py'], {
    cwd: '/home/student/workspace',
  });
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes("PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(commands[0].includes('python3 -u /home/student/workspace/bridge.py'));
  handle.close();

  commands.length = 0;
  await session.prepareWorkspaceDir();
  assert.ok(commands.some(command => command.includes('mkdir -p')));
  await session.attachCommand('/home/student/workspace/run.sh', { onOutput() {}, onDone() {} });
  const commandPty = commands.find(command => command.includes("bash '/home/student/workspace/run.sh'"));
  assert.ok(commandPty, JSON.stringify(commands));
  assert.ok(commandPty.includes("PATH='/opt/conda/envs/ml/bin':\"$PATH\""));

  commands.length = 0;
  await session.attachTerminal({ onOutput() {}, onExit() {} });
  const terminalPty = commands.find(command => command.includes('bash --rcfile'));
  assert.ok(terminalPty, JSON.stringify(commands));
  assert.ok(terminalPty.includes("PATH='/opt/conda/envs/ml/bin':\"$PATH\""));
  assert.ok(terminalPty.includes('CONDA_PREFIX='));

  commands.length = 0;
  await session.exec(['python3', '-c', 'print(1)'], {
    cwd: '/home/student/workspace',
    skipPythonEnv: true,
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].includes("PATH='/opt/conda/envs/ml/bin'"), false);
  assert.equal(commands[0].includes('CONDA_PREFIX='), false);
  assert.equal(commands[0].includes('CONDA_SHLVL='), false);
});

await test('LocalRuntimeSession injects isolated persistent tutorial data directories', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-data-local-'));
  const home = path.join(tmp, 'home');
  const oldDataEnv = process.env[TUTORIAL_DATA_ENV];
  process.env[TUTORIAL_DATA_ENV] = '/inherited-leak';
  try {
    const session = new LocalRuntimeSession({
      provider: null,
      workspaceLink: path.join(home, '.multilab', 'workspace'),
      home,
    });
    await session.prepareSession();
    const rcPath = path.join(home, '.multilab', 'bashrc');
    assert.equal((await fs.readFile(rcPath, 'utf8')).includes(`unset ${TUTORIAL_DATA_ENV}`), true);
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "\${${TUTORIAL_DATA_ENV}-}"`])).stdout,
      ''
    );

    const dataDir = await session.setTutorialDataId('ml-lab');
    assert.equal(dataDir, path.join(home, '.multilab', 'data', 'ml-lab'));
    assert.equal(await fs.stat(dataDir).catch(error => error.code), 'ENOENT');
    assert.ok(
      (await fs.readFile(rcPath, 'utf8'))
        .includes(`export ${TUTORIAL_DATA_ENV}='${dataDir}'`)
    );
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`])).stdout,
      dataDir
    );
    assert.equal(await fs.stat(dataDir).catch(error => error.code), 'ENOENT');

    const openResult = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      session.openProcess(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`], {
        onStdout: data => { stdout += data; },
        onStderr: data => { stderr += data; },
        onExit: code => resolve({ code, stdout, stderr }),
      }).catch(reject);
    });
    assert.equal(openResult.code, 0, openResult.stderr);
    assert.equal(openResult.stdout, dataDir);

    const attachedFile = path.join(tmp, 'attached-env.txt');
    const scriptPath = path.join(tmp, 'attached-env.sh');
    await fs.writeFile(
      scriptPath,
      `#!/bin/bash\nprintf %s "$${TUTORIAL_DATA_ENV}" > '${attachedFile}'\n`
    );
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('attachCommand timeout')), 5000);
      session.attachCommand(scriptPath, {
        onOutput() {},
        onDone() { clearTimeout(timer); resolve(); },
      }).catch(error => { clearTimeout(timer); reject(error); });
    });
    assert.equal(await fs.readFile(attachedFile, 'utf8'), dataDir);
    assert.equal(await fs.stat(dataDir).catch(error => error.code), 'ENOENT');

    const dataFile = path.join(dataDir, 'checkpoint.bin');
    const createResult = await session.exec([
      'bash',
      '-c',
      `mkdir -p "$${TUTORIAL_DATA_ENV}" && printf weights > "$${TUTORIAL_DATA_ENV}/checkpoint.bin"`,
    ]);
    assert.equal(createResult.exitCode, 0, createResult.stderr);
    await session.writeFiles([{ name: 'main.py', type: 'file', content: 'print(1)\n' }], {
      clear: true,
    });
    await session.preparePreviewOutput();
    assert.equal(await fs.readFile(dataFile, 'utf8'), 'weights');

    const otherDir = await session.setTutorialDataId('python-data-lab');
    assert.equal(otherDir, path.join(home, '.multilab', 'data', 'python-data-lab'));
    assert.notEqual(otherDir, dataDir);
    assert.equal(await fs.stat(otherDir).catch(error => error.code), 'ENOENT');
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`])).stdout,
      otherDir
    );
    assert.equal(await fs.stat(otherDir).catch(error => error.code), 'ENOENT');
    assert.equal(await fs.readFile(dataFile, 'utf8'), 'weights');
    assert.equal(await session.setTutorialDataId('ml-lab'), dataDir);
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`])).stdout,
      dataDir
    );

    assert.equal(await session.setTutorialDataId('../escape'), null);
    assert.equal(session.dataDir, null);
    assert.equal((await fs.stat(path.join(home, '.multilab', 'escape')).catch(() => null)), null);
    assert.ok((await fs.readFile(rcPath, 'utf8')).includes(`unset ${TUTORIAL_DATA_ENV}`));
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "\${${TUTORIAL_DATA_ENV}-}"`])).stdout,
      ''
    );
  } finally {
    if (oldDataEnv === undefined) delete process.env[TUTORIAL_DATA_ENV];
    else process.env[TUTORIAL_DATA_ENV] = oldDataEnv;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SimulatedSshRuntimeSession isolates tutorial data from workspace and preview cleanup', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-data-sim-'));
  try {
    const home = path.join(tmp, 'home');
    const session = new SimulatedSshRuntimeSession({
      provider: null,
      workspaceLink: path.join(tmp, 'simulated', 'workspace'),
      home,
      logicalWorkspace: CANONICAL_WORKSPACE,
    });
    await session.prepareSession();
    const expected = path.join(home, '.multilab', 'data', 'sim-lab');
    assert.equal(await session.setTutorialDataId('sim-lab'), expected);
    assert.equal(await fs.stat(expected).catch(error => error.code), 'ENOENT');
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`])).stdout,
      expected
    );
    assert.equal(await fs.stat(expected).catch(error => error.code), 'ENOENT');
    assert.equal(
      (await session.exec(['bash', '-c', `mkdir -p "$${TUTORIAL_DATA_ENV}"`])).exitCode,
      0
    );
    await fs.writeFile(path.join(expected, 'state.bin'), 'keep');
    await session.preparePreviewOutput();
    await session.writeFiles([], { clear: true });
    assert.equal(await fs.readFile(path.join(expected, 'state.bin'), 'utf8'), 'keep');
    const switched = await session.setTutorialDataId('other-lab');
    assert.equal(switched, path.join(home, '.multilab', 'data', 'other-lab'));
    assert.equal(await fs.stat(switched).catch(error => error.code), 'ENOENT');
    assert.equal(
      (await session.exec(['bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`])).stdout,
      switched
    );
    assert.equal(await fs.stat(switched).catch(error => error.code), 'ENOENT');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SshRuntimeSession injects tutorial data dir into commands, terminals and rcfile', async () => {
  const { EventEmitter } = await import('events');
  const commands = [];
  const writes = [];
  const session = new SshRuntimeSession({ provider: null, logicalWorkspace: '/home/student/workspace' });
  session.ready = true;
  session.remoteHome = '/home/student';
  session.rcRemotePath = '/home/student/.multilab/bashrc';
  session.workspaceLink = '/home/student/.multilab/workspace';
  session.workspaceDir = session.workspaceLink;
  session.client = {
    exec(command, opts, cb) {
      const callback = typeof opts === 'function' ? opts : cb;
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.write = () => true;
      stream.end = () => {};
      commands.push(command);
      callback(null, stream);
      setImmediate(() => stream.emit('close', 0));
      return stream;
    },
    sftp(cb) {
      cb(null, {
        mkdir(dir, done) { done(null); },
        createWriteStream(dest, opts) {
          const stream = new EventEmitter();
          stream.end = content => {
            writes.push({ dest, content, mode: opts?.mode });
            setImmediate(() => stream.emit('close'));
          };
          return stream;
        },
        end() {},
      });
    },
  };

  const dataDir = '/home/student/.multilab/data/ml-lab';
  assert.equal(await session.setTutorialDataId('ml-lab'), dataDir);
  assert.deepEqual(commands, []);
  const firstWrite = writes.at(-1);
  assert.equal(firstWrite.dest, '/home/student/.multilab/bashrc');
  assert.ok(firstWrite.content.includes(`export ${TUTORIAL_DATA_ENV}='${dataDir}'`));

  await session.exec(['python3', '-c', 'print(1)'], {
    cwd: '/home/student/workspace',
    env: { FOO: 'bar' },
  });
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes(`${TUTORIAL_DATA_ENV}='${dataDir}'`));
  assert.ok(commands[0].includes("FOO='bar'"));
  assert.ok(commands[0].indexOf(TUTORIAL_DATA_ENV) < commands[0].indexOf('python3'));

  commands.length = 0;
  const handle = await session.openProcess(['python3', '-u', '/home/student/workspace/bridge.py'], {
    cwd: '/home/student/workspace',
  });
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes(`${TUTORIAL_DATA_ENV}='${dataDir}'`));
  handle.close();

  commands.length = 0;
  await session.attachCommand('/home/student/workspace/run.sh', { onOutput() {}, onDone() {} });
  const commandPty = commands.find(command => command.includes("bash '/home/student/.multilab/workspace/run.sh'"));
  assert.ok(commandPty, JSON.stringify(commands));
  assert.ok(commandPty.includes(`${TUTORIAL_DATA_ENV}='${dataDir}'`));

  commands.length = 0;
  await session.attachTerminal({ onOutput() {}, onExit() {} });
  const terminalPty = commands.find(command => command.includes('bash --rcfile'));
  assert.ok(terminalPty, JSON.stringify(commands));
  assert.ok(terminalPty.includes(`${TUTORIAL_DATA_ENV}='${dataDir}'`));

  commands.length = 0;
  const otherDir = '/home/student/.multilab/data/other-lab';
  assert.equal(await session.setTutorialDataId('other-lab'), otherDir);
  assert.deepEqual(commands, []);
  assert.ok(writes.at(-1).content.includes(`export ${TUTORIAL_DATA_ENV}='${otherDir}'`));
  commands.length = 0;
  await session.exec(['python3', '-c', 'print(1)'], { cwd: '/home/student/workspace' });
  assert.ok(commands[0].includes(`${TUTORIAL_DATA_ENV}='${otherDir}'`));
  assert.equal(commands[0].includes(`${TUTORIAL_DATA_ENV}='${dataDir}'`), false);

  commands.length = 0;
  assert.equal(await session.setTutorialDataId(null), null);
  assert.ok(writes.at(-1).content.includes(`unset ${TUTORIAL_DATA_ENV}`));
  commands.length = 0;
  await session.exec(['python3', '-c', 'print(1)'], { cwd: '/home/student/workspace' });
  assert.equal(commands[0].includes(TUTORIAL_DATA_ENV), false);
});

await test('RuntimeAccess reports live availability and CommandService applies the active tutorial data directory', async () => {
  assert.equal(new RuntimeAccess({ runtimeManager: { hasSession: () => true } }).isAvailable(), true);
  assert.equal(new RuntimeAccess({ runtimeManager: { hasSession: () => false } }).isAvailable(), false);

  const applied = [];
  const commandCalls = [];
  const fakeSession = {
    tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
    async uploadScript() {},
    async setTutorialDataId(id) {
      applied.push(id);
      commandCalls.push('data');
    },
    async runCaptured() {
      commandCalls.push('run');
      return { stdout: 'ok', stderr: '', exitCode: 0 };
    },
    async attachCommand() {
      commandCalls.push('attach');
      return { write() {}, interrupt() {}, async resize() {}, close() {} };
    },
  };
  const commandService = new CommandService({
    packageService: {
      async getStepCommandScript(tutorialKey) {
        return {
          cfg: { id: tutorialKey === 'alias' ? 'canonical-lab' : tutorialKey },
          command: { id: 'test', type: 'test', terminal: 'captured' },
          script: '#!/bin/bash\ntrue\n',
        };
      },
    },
    runtimeSession: fakeSession,
    saveService: createNoopSaveService(),
  });
  await commandService.runCapturedCommand({ tutorial: 'alias', step: '01', command: 'test' });
  assert.deepEqual(applied, ['canonical-lab']);
  assert.deepEqual(commandCalls, ['data', 'run']);
  const interactiveService = new CommandService({
    packageService: {
      async getStepCommandScript() {
        return {
          cfg: { id: 'interactive-lab' },
          command: { id: 'run', type: 'run', terminal: 'interactive' },
          script: '#!/bin/bash\ntrue\n',
        };
      },
    },
    runtimeSession: fakeSession,
    saveService: createNoopSaveService(),
  });
  applied.length = 0;
  commandCalls.length = 0;
  await interactiveService.runInteractiveCommand({
    tutorial: 'run-lab',
    step: '01',
    command: 'run',
  });
  assert.deepEqual(applied, ['interactive-lab']);
  assert.deepEqual(commandCalls, ['data', 'attach']);
});

await test('PythonEnvironmentService discovers, caches, persists and applies selections', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-pyenv-service-'));
  try {
    const envDir = path.join(tmp, 'envs', 'ml');
    const fakePython = path.join(envDir, 'bin', 'python3');
    const probePayload = {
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
          binDir: path.dirname(fakePython),
          envDir,
          version: '3.11.15',
          ipykernel: true,
          jupyter_client: true,
        },
        {
          key: `conda:${envDir}`,
          type: 'conda',
          name: 'duplicate',
          python: fakePython,
          binDir: path.dirname(fakePython),
          envDir,
          version: '3.11.15',
        },
        {
          key: 'kernelspec:broken',
          type: 'kernelspec',
          name: 'broken',
          python: 'relative/python3',
          binDir: null,
        },
      ],
    };
    let probeCalls = 0;
    let uploads = 0;
    const applied = [];
    const probeOptions = [];
    const shutdownReasons = [];
    const session = {
      connection: { host: 'local', port: 22, username: 'student' },
      lifecycleEpoch: 1,
      pythonEnv: null,
      remoteTools: { bash: '5.2' },
      async setPythonEnvironment(env) {
        this.pythonEnv = env;
        applied.push(env ? env.key : null);
        return env;
      },
      tempScriptPath: (step, cmd) => `/tmp/${step}.${cmd}.py`,
      async uploadScript(script, target) {
        uploads += 1;
        assert.ok(script.includes('Discover Python interpreters'));
        assert.ok(target.startsWith('/tmp/multilab-python-env.'));
      },
      async exec(cmdArray, opts = {}) {
        probeCalls += 1;
        probeOptions.push(opts);
        assert.deepEqual(cmdArray.slice(0, 3), ['timeout', '25', 'python3']);
        assert.ok(cmdArray[3].startsWith('/tmp/multilab-python-env.'));
        assert.equal(opts.skipPythonEnv, true);
        return { exitCode: 0, stdout: `noise line\n${JSON.stringify(probePayload)}\n`, stderr: '' };
      },
    };
    const provider = {
      session,
      toolVersionCache: new Map([['bash|', { value: '5.2.21', at: Date.now() }]]),
    };
    const runtimeManager = {
      providers: { local: provider },
      activeSession: session,
      getActiveProviderKind: () => 'local',
      getActiveProvider: () => null,
      getSelectedProviderKind: () => 'local',
      hasSession: () => true,
      getSession: () => session,
      sessionsForProvider: kind => (kind === 'local' ? [session] : []),
      invalidateToolCaches: (kind) => {
        if (kind !== 'local') return;
        provider.toolVersionCache.clear();
        session.remoteTools = null;
      },
    };
    const packageService = {
      async loadTutorial(value) {
        return { source_key: value === 'alias' ? 'py-lab' : value };
      },
    };
    const service = new PythonEnvironmentService({
      packageService,
      runtimeManager,
      runtimeStateDir: path.join(tmp, 'state'),
      shutdownNotebookKernel: async (reason) => { shutdownReasons.push(reason); },
    });
    assert.ok(await fs.stat(ENVIRONMENT_PROBE_PATH).then(stat => stat.isFile()));

    assert.equal(parseEnvironmentProbeOutput('nope'), null);
    assert.equal(parseEnvironmentProbeOutput(JSON.stringify({ ok: false })), null);
    const parsed = parseEnvironmentProbeOutput(`${JSON.stringify(probePayload)}\n`);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1].jupyterClient, true);

    const listing = await service.listEnvironments('alias');
    assert.equal(listing.provider, 'local');
    assert.equal(listing.session_ready, true);
    assert.equal(listing.selected, null);
    assert.deepEqual(listing.environments.map(env => env.key), ['system:python3', `conda:${envDir}`]);
    assert.equal(listing.environments[1].jupyterClient, true);
    assert.equal(probeCalls, 1);
    assert.equal(uploads, 1);

    const cached = await service.listEnvironments('alias');
    assert.equal(cached.environments.length, 2);
    assert.equal(probeCalls, 1);
    await service.listEnvironments('alias', { refresh: true });
    assert.equal(probeCalls, 2);
    assert.equal(uploads, 2);

    await assert.rejects(
      service.selectEnvironment('alias', 'conda:/nope'),
      err => err.code === 'python_environment_not_found' && err.statusCode === 404
    );

    assert.equal(await service.applyForTutorial('alias'), null);
    assert.deepEqual(applied, []);

    const selected = await service.selectEnvironment('alias', `conda:${envDir}`);
    assert.equal(selected.provider, 'local');
    assert.equal(selected.selected.key, `conda:${envDir}`);
    assert.equal(selected.environments.length, 2);
    assert.deepEqual(applied, [`conda:${envDir}`]);
    assert.deepEqual(shutdownReasons, ['python-env-change']);
    assert.equal(session.pythonEnv.key, `conda:${envDir}`);
    assert.equal(provider.toolVersionCache.size, 0);
    assert.equal(session.remoteTools, null);
    assert.equal((await service.getSelection('alias')).key, `conda:${envDir}`);
    const storePath = path.join(tmp, 'state', 'python-environments.json');
    const stored = JSON.parse(await fs.readFile(storePath, 'utf8'));
    assert.equal(stored.selections['local|py-lab'].key, `conda:${envDir}`);
    assert.equal(stored.selections['local|py-lab'].ipykernel, true);

    await service.selectEnvironment('alias', `conda:${envDir}`);
    assert.deepEqual(shutdownReasons, ['python-env-change']);
    assert.equal(applied.length, 1);

    const refreshedSelected = await service.listEnvironments('alias', { refresh: true });
    assert.equal(refreshedSelected.selected.key, `conda:${envDir}`);
    assert.deepEqual(refreshedSelected.environments.map(env => env.key), ['system:python3', `conda:${envDir}`]);
    assert.equal(probeCalls, 3);
    assert.ok(probeOptions.every(opts => opts.skipPythonEnv === true));

    const cleared = await service.selectEnvironment('alias', '');
    assert.equal(cleared.selected, null);
    assert.equal(session.pythonEnv, null);
    assert.deepEqual(shutdownReasons, ['python-env-change', 'python-env-change']);
    const storedCleared = JSON.parse(await fs.readFile(storePath, 'utf8'));
    assert.deepEqual(storedCleared.selections, {});

    session.exec = async () => ({ exitCode: 1, stdout: '', stderr: 'probe exploded' });
    const failed = await service.listEnvironments('alias', { refresh: true });
    assert.equal(failed.session_ready, true);
    assert.deepEqual(failed.environments, []);
    assert.equal(failed.error.code, 'python_environment_probe_failed');
    assert.ok(failed.error.message.includes('probe exploded'));

    const offline = new PythonEnvironmentService({
      packageService,
      runtimeManager: {
        providers: {},
        getActiveProviderKind: () => null,
        getSelectedProviderKind: () => null,
        hasSession: () => false,
      },
      runtimeStateDir: path.join(tmp, 'state-offline'),
    });
    assert.deepEqual(await offline.listEnvironments('alias'), {
      provider: null,
      session_ready: false,
      selected: null,
      environments: [],
    });
    await assert.rejects(
      offline.selectEnvironment('alias', 'system:python3'),
      err => err.code === 'lab_unconfigured' && err.statusCode === 503
    );
    const noSessionService = new PythonEnvironmentService({
      packageService,
      runtimeManager: {
        providers: {},
        getActiveProviderKind: () => 'local',
      getActiveProvider: () => null,
        getSelectedProviderKind: () => 'local',
        hasSession: () => false,
      },
      runtimeStateDir: path.join(tmp, 'state-offline'),
    });
    const noSession = await noSessionService.listEnvironments('alias');
    assert.equal(noSession.session_ready, false);
    assert.deepEqual(noSession.environments, []);
    await assert.rejects(
      noSessionService.selectEnvironment('alias', 'system:python3'),
      err => err.code === 'lab_unconfigured'
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('local provider probes tools and packages in the selected python environment', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-pyenv-probe-'));
  const oldPath = process.env.PATH;
  try {
    const pathBin = path.join(tmp, 'path-bin');
    const envDir = path.join(tmp, 'envs', 'ml');
    const envBin = path.join(envDir, 'bin');
    await fs.mkdir(pathBin, { recursive: true });
    await fs.mkdir(envBin, { recursive: true });
    const script = (version, pkgVersion) => [
      '#!/bin/sh',
      `if [ "\${1-}" = "--version" ]; then echo "Python ${version}"; exit 0; fi`,
      'for last in "$@"; do :; done',
      'case "$last" in',
      `  numpy) echo "${pkgVersion}"; exit 0 ;;`,
      '  *) exit 1 ;;',
      'esac',
      '',
    ].join('\n');
    await fs.writeFile(path.join(pathBin, 'python3'), script('3.9.1', '1.20.0'));
    await fs.writeFile(path.join(envBin, 'python3'), script('3.11.8', '2.1.0'));
    await fs.chmod(path.join(pathBin, 'python3'), 0o755);
    await fs.chmod(path.join(envBin, 'python3'), 0o755);
    const nodePath = process.execPath.replace(/'/g, "'\\''");
    await fs.writeFile(path.join(pathBin, 'node'), `#!/bin/sh\nexec '${nodePath}' "$@"\n`);
    await fs.chmod(path.join(pathBin, 'node'), 0o755);
    process.env.PATH = `${pathBin}${path.delimiter}${oldPath}`;

    const provider = new LocalRuntimeProvider({
      workspaceDir: path.join(tmp, 'ws'),
      workspaceLink: path.join(tmp, 'ws-link'),
    });
    const requirements = {
      commands: { python3: '>=3.10' },
      packages: { python: { numpy: '>=2' } },
    };
    const before = await provider.probe({ requirements });
    assert.equal(before.ok, false);
    assert.equal(before.details.checks.find(check => check.name === 'python3').version, '3.9.1');
    assert.equal(before.details.package_checks[0].version, '1.20.0');

    const env = normalizePythonEnvironment({
      type: 'conda',
      name: 'ml',
      python: path.join(envBin, 'python3'),
      envDir,
    });
    await provider.session.prepareSession();
    await provider.session.setPythonEnvironment(env);
    const after = await provider.probe({ requirements });
    assert.equal(after.ok, true);
    assert.equal(after.details.checks.find(check => check.name === 'python3').version, '3.11.8');
    assert.equal(after.details.package_checks[0].version, '2.1.0');
    const selectedRun = await provider.session.exec(['python3', '--version']);
    assert.equal(selectedRun.stdout.trim(), 'Python 3.11.8');
    const cleanRun = await provider.session.exec(['python3', '--version'], { skipPythonEnv: true });
    assert.equal(cleanRun.stdout.trim(), 'Python 3.9.1');
  } finally {
    process.env.PATH = oldPath;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('DiagnosticsService reports python environments and diagnostics view renders the selector', async () => {
  const applied = [];
  const envInfo = {
    provider: 'local',
    session_ready: true,
    selected: {
      key: 'conda:/opt/conda/envs/ml',
      type: 'conda',
      name: 'ml',
      python: '/opt/conda/envs/ml/bin/python3',
      binDir: '/opt/conda/envs/ml/bin',
      envDir: '/opt/conda/envs/ml',
      version: '3.11.15',
      ipykernel: true,
      jupyterClient: true,
    },
    environments: [
      {
        key: 'system:/usr/bin/python3',
        type: 'system',
        name: 'python3',
        python: '/usr/bin/python3',
        binDir: '/usr/bin',
        envDir: null,
        version: '3.12.3',
        ipykernel: false,
        jupyterClient: false,
      },
      {
        key: 'conda:/opt/conda/envs/ml',
        type: 'conda',
        name: 'ml',
        python: '/opt/conda/envs/ml/bin/python3',
        binDir: '/opt/conda/envs/ml/bin',
        envDir: '/opt/conda/envs/ml',
        version: '3.11.15',
        ipykernel: true,
        jupyterClient: true,
      },
      {
        key: 'kernelspec:course',
        type: 'kernelspec',
        name: 'course',
        python: '/opt/kernels/course/bin/python',
        binDir: '/opt/kernels/course/bin',
        envDir: null,
        version: '3.10.12',
        ipykernel: false,
        jupyterClient: false,
      },
    ],
  };
  const service = new DiagnosticsService({
    packageService: {
      async loadTutorial(id) {
        return {
          id,
          version: '1.0.0',
          source_key: id,
          source_type: 'development',
          language: 'python',
          runtime_requirements: { commands: { bash: '>=5' } },
        };
      },
      tutorialsDir: '/tutorials',
    },
    runtimeManager: {
      getActiveProviderKind: () => 'local',
      getActiveProvider: () => null,
      describeSession: () => ({ provider: 'local', session_ready: true }),
      getSelectedProviderKind: () => 'local',
      async probe() {
        return {
          ok: true,
          capabilities: { interactiveTerminal: true },
          details: { platform: 'linux', workspace: '/workspace' },
        };
      },
    },
    workspaceService: { describe: () => ({ kind: 'host-local', hostPath: '/workspace' }) },
    sshRuntimeProvider: { describeConnection: () => ({ connected: false }) },
    playerPayload: () => ({ platform: 'linux', local_lab_supported: true }),
    pythonEnvironment: {
      async applyForTutorial(tutorial) { applied.push(tutorial); },
      async listEnvironments(tutorial) {
        assert.equal(tutorial, 'py-lab');
        return envInfo;
      },
    },
  });
  const data = await service.getDiagnostics('py-lab');
  assert.deepEqual(applied, ['py-lab']);
  assert.equal(data.runtime.uses_python, true);
  assert.deepEqual(data.runtime.python_environments, envInfo);
  assert.deepEqual(data.runtime.readiness, { ready: true, status: 'ready', issues: [] });

  const base = {
    ...data,
    package: { id: 'py-lab', version: '1.0.0' },
    connection: {},
  };
  const html = renderDiagnosticsView(base, {});
  assert.ok(html.includes('id="diag-python-env"'));
  assert.ok(html.includes('<select id="python-env-select"'));
  assert.ok(html.includes('默认（实验机 PATH 中的 python3）'));
  assert.ok(html.includes('ml (conda) · 3.11.15'));
  assert.ok(html.includes('系统 Python · 3.12.3 · 无 ipykernel'));
  assert.ok(html.includes('course (内核) · 3.10.12 · 无 ipykernel'));
  assert.ok(html.includes('<option value="conda:/opt/conda/envs/ml" selected>'));
  assert.ok(html.includes('<span class="diag-env-path-label">当前解释器：</span>'));
  assert.ok(html.includes('<span class="diag-env-path-value">/opt/conda/envs/ml/bin/python3</span>'));
  assert.ok(html.includes('选中后用于命令、终端和笔记本，切换会重启终端与内核。'));

  const defaultEnvHtml = renderDiagnosticsView({
    ...base,
    runtime: {
      ...data.runtime,
      python_environments: { ...envInfo, selected: null },
    },
  }, {});
  assert.ok(defaultEnvHtml.includes('<option value="" selected>默认（实验机 PATH 中的 python3）</option>'));
  assert.ok(defaultEnvHtml.includes('<span class="diag-env-path-label">未固定解释器：</span>'));
  assert.ok(defaultEnvHtml.includes('<span class="diag-env-path-value">使用实验机 PATH 中的 python3</span>'));
  assert.equal(defaultEnvHtml.includes('当前解释器：'), false);

  const offlineHtml = renderDiagnosticsView({
    runtime: {
      provider: null,
      session_ready: false,
      probe: null,
      requirements: null,
      python_environments: { provider: null, session_ready: false, selected: null, environments: [] },
    },
    package: {},
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  assert.ok(offlineHtml.includes('连接实验机后可选择 Python 环境。'));
  assert.equal(offlineHtml.includes('id="python-env-select"'), false);

  const missingHtml = renderDiagnosticsView({
    runtime: {
      provider: 'local',
      session_ready: true,
      probe: { ok: true, details: { platform: 'linux' } },
      requirements: null,
      python_environments: {
        provider: 'local',
        session_ready: true,
        selected: envInfo.selected,
        environments: [envInfo.environments[0]],
      },
    },
    package: {},
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  assert.ok(missingHtml.includes('当前选择的环境未在实验机探测到：ml'));
  assert.ok(missingHtml.includes(
    '<option value="conda:/opt/conda/envs/ml" selected>ml (conda) · 3.11.15</option>'
  ));

  const errorHtml = renderDiagnosticsView({
    runtime: {
      provider: 'local',
      session_ready: true,
      probe: null,
      requirements: null,
      python_environments: {
        provider: 'local',
        session_ready: true,
        selected: null,
        environments: [],
        error: { code: 'python_environment_probe_failed', message: 'failed to discover Python environments' },
      },
    },
    package: {},
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  assert.ok(errorHtml.includes('探测实验机 Python 环境失败：failed to discover Python environments'));
  assert.match(errorHtml, /<select id="python-env-select"[^>]*disabled[^>]*aria-describedby="python-env-hint">/);
  assert.ok(missingHtml.includes('aria-describedby="python-env-hint"'));

  const emptyHtml = renderDiagnosticsView({
    runtime: {
      provider: 'local',
      session_ready: true,
      probe: null,
      requirements: null,
      python_environments: {
        provider: 'local',
        session_ready: true,
        selected: null,
        environments: [],
      },
    },
    package: {},
    connection: {},
    player: { platform: 'linux', local_lab_supported: true },
  }, {});
  assert.ok(emptyHtml.includes('未探测到可用的 Python 环境。'));
});

await test('tutorialUsesPython detects Python tutorials and diagnostics skip discovery for others', async () => {
  assert.equal(tutorialUsesPython(null), false);
  assert.equal(tutorialUsesPython({ language: 'c' }), false);
  assert.equal(tutorialUsesPython({ language: 'python' }), true);
  assert.equal(tutorialUsesPython({ language: 'Python3' }), true);
  assert.equal(tutorialUsesPython({
    language: 'c',
    runtime_requirements: { commands: { python3: '>=3.10' } },
  }), true);
  assert.equal(tutorialUsesPython({
    language: 'c',
    runtime_requirements: { commands: { 'python3.11': '>=3.11' } },
  }), true);
  assert.equal(tutorialUsesPython({
    language: 'c',
    runtime_requirements: { packages: { python: { numpy: '>=1' } } },
  }), true);
  assert.equal(tutorialUsesPython({
    language: 'c',
    runtime_requirements: { packages: { npm: { chalk: '>=5' } } },
  }), false);
  assert.equal(tutorialUsesPython({
    language: 'c',
    steps: [{ id: '01', notebook_file: 'analysis.ipynb' }],
  }), true);
  assert.equal(tutorialUsesPython({
    language: 'c',
    steps: [{ id: '01', notebook_file: '  ' }],
  }), false);
  assert.equal(tutorialUsesPython({
    language: 'verilog',
    runtime_requirements: { commands: { iverilog: '', vvp: '', yosys: '>=0.33', bash: '>=5' } },
    steps: [{ id: '01' }],
  }), false);

  let listCalls = 0;
  const applied = [];
  const service = new DiagnosticsService({
    packageService: {
      async loadTutorial(id) {
        return {
          id,
          version: '1.0.0',
          source_key: id,
          source_type: 'development',
          language: 'verilog',
          runtime_requirements: { commands: { iverilog: '', bash: '>=5' } },
          steps: [{ id: '01' }],
        };
      },
      tutorialsDir: '/tutorials',
    },
    runtimeManager: {
      getActiveProviderKind: () => 'local',
      getActiveProvider: () => null,
      describeSession: () => ({ provider: 'local', session_ready: true }),
      getSelectedProviderKind: () => 'local',
      async probe() {
        return {
          ok: true,
          capabilities: {},
          details: { platform: 'linux', workspace: '/workspace' },
        };
      },
    },
    workspaceService: { describe: () => ({ kind: 'host-local', hostPath: '/workspace' }) },
    sshRuntimeProvider: { describeConnection: () => ({ connected: false }) },
    playerPayload: () => ({ platform: 'linux', local_lab_supported: true }),
    pythonEnvironment: {
      async applyForTutorial(tutorial) { applied.push(tutorial); },
      async listEnvironments() {
        listCalls += 1;
        return { provider: 'local', session_ready: true, selected: null, environments: [] };
      },
    },
  });
  const data = await service.getDiagnostics('c-debug-lab');
  assert.deepEqual(applied, ['c-debug-lab']);
  assert.equal(listCalls, 0);
  assert.equal(data.runtime.uses_python, false);
  assert.equal(data.runtime.python_environments, null);
  const html = renderDiagnosticsView(data, {});
  assert.equal(html.includes('id="diag-python-env"'), false);
  assert.equal(html.includes('python-env-select'), false);
});

await test('NotebookKernelService applies selected python environment when starting the kernel bridge', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-pyenv-'));
  const harness = await createFakeKernelHarness(tmp, { id: 'nb-pyenv' });
  try {
    const applied = [];
    harness.service.pythonEnvironment = {
      async applyForTutorial(tutorial) { applied.push(tutorial); },
    };
    await fs.chmod(FAKE_NOTEBOOK_PYTHON, 0o755);
    const selectedEnv = normalizePythonEnvironment({
      type: 'conda',
      name: 'ml',
      python: FAKE_NOTEBOOK_PYTHON,
      binDir: path.dirname(FAKE_NOTEBOOK_PYTHON),
      envDir: path.join(tmp, 'envs', 'ml'),
    });
    harness.service.notebookPython = '/nonexistent/notebook-python';
    harness.provider.session.python = '/nonexistent/session-python';
    await harness.provider.session.setPythonEnvironment(selectedEnv);
    const spawned = [];
    const originalOpenProcess = harness.provider.session.openProcess.bind(harness.provider.session);
    harness.provider.session.openProcess = (cmdArray, opts) => {
      spawned.push(cmdArray);
      return originalOpenProcess(cmdArray, opts);
    };
    const job = startKernelJob(harness.service, {
      tutorial: 'nb-pyenv',
      step: '01-notebook',
      generation: 2,
      cells: [{ index: 1, source: 'print("selected-env")\n' }],
    });
    const { events } = await job.done;
    assert.deepEqual(applied, ['nb-pyenv']);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0][0], FAKE_NOTEBOOK_PYTHON);
    assert.equal(spawned[0][1], '-u');
    assert.ok(events.some(event => event.event === 'stream' && event.text === 'selected-env\n'));
    assert.equal(events.at(-1).event, 'job_done');
    assert.equal(events.at(-1).status, 'ok');
  } finally {
    await harness.service.shutdown({ reason: 'test-end' }).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('NotebookKernelService applies the tutorial data directory to the kernel session', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-datadir-'));
  const harness = await createFakeKernelHarness(tmp, { id: 'nb-datadir' });
  try {
    await fs.chmod(FAKE_NOTEBOOK_PYTHON, 0o755);
    const job = startKernelJob(harness.service, {
      tutorial: 'nb-datadir',
      step: '01-notebook',
      generation: 3,
      cells: [{ index: 1, source: 'print("data-dir")\n' }],
    });
    const { events } = await job.done;
    assert.equal(events.at(-1).event, 'job_done');
    assert.equal(events.at(-1).status, 'ok');
    const expected = path.join(tmp, 'home', '.multilab', 'data', 'nb-datadir');
    assert.equal(harness.provider.session.dataDir, expected);
    assert.equal(await fs.stat(expected).catch(error => error.code), 'ENOENT');
    const result = await harness.provider.session.exec([
      'bash', '-c', `printf %s "$${TUTORIAL_DATA_ENV}"`,
    ]);
    assert.equal(result.stdout, expected);
    assert.equal(await fs.stat(expected).catch(error => error.code), 'ENOENT');
  } finally {
    await harness.service.shutdown({ reason: 'test-end' }).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('NotebookKernelService tracks kernel pid and cleans up orphaned ipykernel processes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-kernel-orphan-'));
  let service = null;
  try {
    const tutorial = await createKernelSmokeTutorial(tmp, { id: 'nb-orphan' });
    const packageService = new PackageService({ tutorialsDir: tutorial.tutorialsDir });
    const execCalls = [];
    const lifecycleListeners = new Set();
    const session = {
      ready: true,
      client: {},
      workspaceLink: path.join(tmp, 'workspace'),
      remoteHome: path.join(tmp, 'home'),
      async setTutorialDataId() {},
      tempScriptPath: () => path.join(tmp, 'bridge.py'),
      onLifecycle(listener) {
        lifecycleListeners.add(listener);
        return () => lifecycleListeners.delete(listener);
      },
      emitLifecycle(event) {
        for (const listener of [...lifecycleListeners]) listener(event);
      },
      async uploadScript() {},
      async exec(cmdArray, opts) {
        execCalls.push({ cmdArray, opts });
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      async openProcess(_cmdArray, opts) {
        let exited = false;
        const emit = payload => opts.onStdout?.(`${JSON.stringify(payload)}\n`);
        const finish = (code, signal) => {
          if (exited) return;
          exited = true;
          opts.onExit?.(code, signal);
        };
        queueMicrotask(() => {
          emit({ type: 'ready' });
          emit({ type: 'kernel_started', pid: 4242 });
        });
        return {
          write(data) {
            for (const line of String(data).split('\n').filter(Boolean)) {
              let message;
              try { message = JSON.parse(line); } catch { continue; }
              if (message.op === 'execute') {
                if (String(message.code).includes('trigger-crash')) {
                  queueMicrotask(() => finish(3, null));
                  continue;
                }
                emit({ type: 'cell_started', id: message.id });
                emit({ type: 'kernel_status', status: 'busy' });
                emit({ type: 'stream', id: message.id, name: 'stdout', text: 'ok\n', truncated: false });
                emit({ type: 'execute_input', id: message.id, execution_count: 1 });
                emit({ type: 'kernel_status', status: 'idle' });
                emit({
                  type: 'cell_done',
                  id: message.id,
                  status: 'ok',
                  execution_count: 1,
                  outputs: [{ output_type: 'stream', name: 'stdout', text: 'ok\n', metadata: {} }],
                  interrupted: false,
                  truncated: false,
                });
              } else if (message.op === 'shutdown') {
                if (session.client == null) {
                  queueMicrotask(() => finish(255, null));
                } else {
                  emit({ type: 'shutdown' });
                  queueMicrotask(() => finish(0, null));
                }
              }
            }
            return true;
          },
          close() { finish(0, null); },
        };
      },
    };
    service = new NotebookKernelService({
      packageService,
      runtimeManager: { getSession: () => session },
      saveService: {
        async assertStepCommand() {},
        async activateActiveStepWorkspace() {},
        assertActiveStep() {},
        beginNotebook() {},
        finishNotebook() {},
      },
    });
    const first = startKernelJob(service, {
      tutorial: 'nb-orphan',
      step: '01-notebook',
      cells: [{ index: 0, source: 'print("ok")' }],
    });
    const firstDone = await first.done;
    assert.equal(firstDone.events.at(-1).status, 'ok');
    assert.equal(execCalls.length, 0);

    // Simulate an SSH drop before the bridge dies: cleanup must wait until the
    // session is ready again instead of being silently skipped.
    session.ready = false;
    session.client = null;
    const crash = startKernelJob(service, {
      tutorial: 'nb-orphan',
      step: '01-notebook',
      cells: [{ index: 0, source: 'trigger-crash' }],
    });
    const crashDone = await crash.done;
    assert.equal(crashDone.events.at(-1).status, 'error');
    assert.ok(crashDone.events.some(event => (
      event.event === 'error' && event.code === 'notebook_kernel_exited'
    )));
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(execCalls.length, 0, 'cleanup should wait for a usable session');
    session.ready = true;
    session.client = {};
    session.emitLifecycle({ type: 'ready' });
    await waitForCondition(() => execCalls.length === 1, 2000, 'orphan kernel cleanup exec');
    const cleanup = execCalls[0];
    assert.deepEqual(cleanup.cmdArray.slice(0, 2), ['sh', '-c']);
    assert.match(cleanup.cmdArray[2], /pid=4242/);
    assert.match(cleanup.cmdArray[2], /ipykernel/);
    assert.equal(cleanup.opts.cwd, session.workspaceLink);

    const recovered = startKernelJob(service, {
      tutorial: 'nb-orphan',
      step: '01-notebook',
      cells: [{ index: 0, source: 'print("ok")' }],
    });
    const recoveredDone = await recovered.done;
    assert.equal(recoveredDone.events.at(-1).status, 'ok');
    assert.equal(execCalls.length, 1);

    // A disconnect event closes the local bridge so its kernel pid is tracked
    // and cleaned once the session reconnects.
    session.ready = false;
    session.client = null;
    session.emitLifecycle({ type: 'disconnect' });
    await waitForCondition(() => service.status().kernel === 'idle', 2000, 'bridge closes on disconnect');
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(execCalls.length, 1);
    session.ready = true;
    session.client = {};
    session.emitLifecycle({ type: 'ready' });
    await waitForCondition(() => execCalls.length === 2, 2000, 'cleanup after reconnect');
    assert.match(execCalls[1].cmdArray[2], /pid=4242/);

    await service.shutdown({ reason: 'test-end' });
    assert.equal(execCalls.length, 2);
    assert.equal(service.status().kernel, 'idle');
    assert.equal(buildOrphanKernelCleanupScript(-1), null);
    assert.equal(buildOrphanKernelCleanupScript('nope'), null);
    assert.match(buildOrphanKernelCleanupScript(17), /pid=17/);
  } finally {
    await service?.shutdown({ reason: 'test-end' }).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('notebook_bridge.py reports kernel pid and shuts down the kernel on SIGTERM', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-bridge-signal-'));
  let child = null;
  try {
    const fakePackage = path.join(tmp, 'fakejupyter', 'jupyter_client');
    await fs.mkdir(fakePackage, { recursive: true });
    await fs.writeFile(path.join(fakePackage, 'kernelspec.py'), [
      'class KernelSpec:',
      '    def __init__(self, **kwargs):',
      '        self.__dict__.update(kwargs)',
      '',
      'class KernelSpecManager:',
      '    def __init__(self, **kwargs):',
      '        pass',
      '',
      '    def get_kernel_spec(self, kernel_name):',
      '        raise NotImplementedError',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(fakePackage, '__init__.py'), [
      'import os',
      'from queue import Empty',
      'from .kernelspec import KernelSpec, KernelSpecManager',
      '',
      'def _mark(line):',
      '    path = os.environ.get("FAKE_BRIDGE_MARKER")',
      '    if not path:',
      '        return',
      '    with open(path, "a", encoding="utf-8") as handle:',
      '        handle.write(line + "\\n")',
      '',
      'class _Client:',
      '    def start_channels(self): pass',
      '    def stop_channels(self): pass',
      '    def wait_for_ready(self, timeout=0): pass',
      '    def execute(self, *args, **kwargs): return "msg-1"',
      '    def get_iopub_msg(self, timeout=0): raise Empty()',
      '    def get_shell_msg(self, timeout=0): raise Empty()',
      '',
      'class _Process:',
      '    pid = 987654',
      '    def poll(self): return None',
      '    def wait(self, timeout=None): return 0',
      '    def terminate(self): pass',
      '    def kill(self): pass',
      '',
      'class _Provisioner:',
      '    def __init__(self):',
      '        self.process = _Process()',
      '',
      'class KernelManager:',
      '    def __init__(self, *args, **kwargs):',
      '        self.provisioner = _Provisioner()',
      '        self._alive = False',
      '',
      '    def start_kernel(self, **kwargs):',
      '        self._alive = True',
      '        _mark("start")',
      '',
      '    def is_alive(self): return self._alive',
      '',
      '    def client(self): return _Client()',
      '',
      '    def shutdown_kernel(self, now=False, **kwargs):',
      '        if self._alive:',
      '            _mark("shutdown")',
      '        self._alive = False',
      '',
      '    def interrupt_kernel(self): pass',
      '',
    ].join('\n'));
    const markerPath = path.join(tmp, 'marker.txt');
    const bridgePath = path.join(ROOT, 'server', 'runtime', 'notebook_bridge.py');
    child = spawn('python3', ['-u', bridgePath], {
      cwd: tmp,
      env: {
        ...process.env,
        PYTHONPATH: path.join(tmp, 'fakejupyter'),
        FAKE_BRIDGE_MARKER: markerPath,
        MULTILAB_NOTEBOOK_KERNEL_PYTHON: '/usr/bin/python3',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const messages = [];
    let buffer = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        try { messages.push(JSON.parse(line)); } catch { /* ignore */ }
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    const waitForMessage = async (predicate, timeoutMs = 5000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`bridge line timeout: ${JSON.stringify(messages)} ${stderr}`);
    };
    await waitForMessage(message => message.type === 'ready');
    child.stdin.write(`${JSON.stringify({ op: 'start', id: 's1' })}\n`);
    const started = await waitForMessage(message => message.type === 'kernel_started');
    assert.equal(started.pid, 987654);
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    child.kill('SIGTERM');
    const result = await exited;
    assert.ok(result.code === 0 || result.signal === 'SIGTERM', JSON.stringify(result));
    const marker = await fs.readFile(markerPath, 'utf8');
    assert.match(marker, /^start$/m);
    assert.match(marker, /^shutdown$/m);
  } finally {
    if (child && child.exitCode == null) {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('FileContent classifies text/binary and projects client-safe files', async () => {
  const text = Buffer.from('hello\n');
  const binary = Buffer.from([0x00, 0x01, 0xff, 0x80]);
  assert.equal(isBinaryBuffer(text), false);
  assert.equal(isBinaryBuffer(Buffer.alloc(0)), false);
  assert.equal(isBinaryBuffer(binary), true);
  assert.equal(isBinaryBuffer(Buffer.from([0xff, 0xfe])), true);

  const textFile = presentFileForClient({
    name: 'note.txt',
    content: text,
    language: 'plaintext',
    version: 'sha256:x',
  });
  assert.deepEqual(textFile, {
    name: 'note.txt',
    type: 'file',
    content: 'hello\n',
    language: 'plaintext',
    version: 'sha256:x',
  });

  const binFile = presentFileForClient({
    name: 'object.bin',
    content: binary,
    language: 'plaintext',
    version: 'sha256:y',
  });
  assert.equal(binFile.binary, true);
  assert.equal(binFile.encoding, 'base64');
  assert.equal(binFile.size, binary.length);
  assert.deepEqual(Buffer.from(binFile.content, 'base64'), binary);

  const decoded = normalizeWorkspaceEntry({
    name: 'object.bin',
    content: binFile.content,
    encoding: binFile.encoding,
  });
  assert.ok(Buffer.isBuffer(decoded.content));
  assert.deepEqual(decoded.content, binary);

  const expected = crypto.createHash('sha256').update(binary).digest('hex');
  assert.equal(workspaceFileHash(binary), expected);
  assert.equal(fileContentVersion(binary), `sha256:${expected}`);
  assert.equal(
    workspaceSignatureFromFiles([{ name: 'object.bin', type: 'file', content: binary }]),
    `f\tobject.bin\t${expected}`
  );
});

await test('local and simulated-SSH sessions preserve raw binary bytes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-binary-runtime-'));
  try {
    const binary = Buffer.from([0x00, 0xff, 0x80, 0x7f, 0x01, 0x00, 0xfe]);
    for (const [SessionClass, label] of [
      [LocalRuntimeSession, 'local'],
      [SimulatedSshRuntimeSession, 'simulated'],
    ]) {
      const session = new SessionClass({
        provider: null,
        workspaceLink: path.join(tmp, `${label}-workspace`),
        idleWorkspace: path.join(tmp, `${label}-idle`),
        logicalWorkspace: '/home/student/workspace',
        home: path.join(tmp, `${label}-home`),
        previewDir: path.join(tmp, `${label}-preview`),
      });
      await session.prepareSession();
      await session.writeFiles([
        { name: 'bin/object.bin', content: binary },
        { name: 'note.txt', content: 'plain text\n' },
      ]);
      const files = await session.readFiles();
      const found = files.find(file => file.name === 'bin/object.bin');
      assert.ok(Buffer.isBuffer(found.content), `${label} readFiles must return a Buffer`);
      assert.deepEqual(found.content, binary);
      const note = files.find(file => file.name === 'note.txt');
      assert.ok(Buffer.isBuffer(note.content));
      assert.equal(note.content.toString('utf8'), 'plain text\n');
      await session.dispose?.();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SSH sftpWalk keeps binary file content as raw bytes', async () => {
  const { EventEmitter } = await import('events');
  const binary = Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef, 0x80]);
  const tree = new Map([
    ['/home/lab/ws', [
      { filename: 'dir', longname: 'drwxr-xr-x 2 lab lab 4096 Jan 1 00:00 dir' },
      { filename: 'tool.bin', longname: '-rw-r--r-- 1 lab lab 6 Jan 1 00:00 tool.bin' },
      { filename: 'link', longname: 'lrwxrwxrwx 1 lab lab 4 Jan 1 00:00 link -> /etc', attrs: { mode: 0o120777 } },
      { filename: 'linkdir', longname: 'lrwxrwxrwx 1 lab lab 7 Jan 1 00:00 linkdir -> /tmp', attrs: { mode: 0o120777 } },
    ]],
    ['/home/lab/ws/dir', [
      { filename: 'nested.dat', longname: '-rw-r--r-- 1 lab lab 3 Jan 1 00:00 nested.dat' },
    ]],
  ]);
  const payloads = new Map([
    ['/home/lab/ws/tool.bin', [binary.subarray(0, 2), binary.subarray(2)]],
    ['/home/lab/ws/dir/nested.dat', [Buffer.from([0x01, 0x02, 0xff])]],
  ]);
  const sftp = {
    readdir(dir, cb) {
      const list = tree.get(dir);
      if (!list) cb(Object.assign(new Error('missing'), { code: 2 }));
      else cb(null, list);
    },
    createReadStream(filePath) {
      const stream = new EventEmitter();
      const chunks = payloads.get(filePath) || [];
      setImmediate(() => {
        for (const chunk of chunks) stream.emit('data', chunk);
        stream.emit('end');
      });
      return stream;
    },
  };
  const files = await sftpWalk(sftp, '/home/lab/ws', '');
  const tool = files.find(file => file.name === 'tool.bin');
  assert.ok(Buffer.isBuffer(tool.content));
  assert.deepEqual(tool.content, binary);
  const nested = files.find(file => file.name === 'dir/nested.dat');
  assert.deepEqual(nested.content, Buffer.from([0x01, 0x02, 0xff]));
  assert.equal(files.some(file => file.name === 'link' || file.name === 'linkdir'), false);
  await assert.rejects(
    () => sftpWalk(sftp, '/home/lab/ws', '', 64),
    error => error.code === 'ssh_workspace_too_deep'
  );
});

function makeTarHeader(name, {
  type = '0',
  size = 0,
  linkname = '',
  mode = type === '5' ? 0o755 : 0o644,
} = {}) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  if (linkname) header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function makeTarArchive(entries) {
  const chunks = [];
  for (const entry of entries) {
    const content = entry.content === undefined
      ? Buffer.alloc(0)
      : (Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), 'utf8'));
    const name = entry.type === 'dir' && !entry.name.endsWith('/') ? `${entry.name}/` : entry.name;
    chunks.push(makeTarHeader(name, {
      type: entry.type === 'dir' ? '5' : entry.type === 'symlink' ? '2' : '0',
      size: entry.type === 'dir' || entry.type === 'symlink' ? 0 : content.length,
      linkname: entry.linkname || '',
    }));
    if (content.length) {
      chunks.push(content);
      const padding = (512 - (content.length % 512)) % 512;
      if (padding) chunks.push(Buffer.alloc(padding));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function makeArchiveStreamClient({
  archive = Buffer.alloc(0),
  exitCode = 0,
  stderr = '',
  emitError = null,
  sftpTree = null,
  sftpPayloads = null,
} = {}) {
  const commands = [];
  let sftpCalls = 0;
  const client = {
    exec(command, callback) {
      commands.push(command);
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.destroyed = false;
      stream.destroy = () => { stream.destroyed = true; };
      stream.close = () => {};
      stream.signal = () => {};
      callback(null, stream);
      queueMicrotask(() => {
        if (emitError) {
          stream.emit('error', emitError);
          return;
        }
        for (let offset = 0; offset < archive.length; offset += 37) {
          stream.emit('data', archive.subarray(offset, offset + 37));
        }
        if (stderr) stream.stderr.emit('data', Buffer.from(stderr, 'utf8'));
        stream.emit('close', exitCode);
      });
      return stream;
    },
    sftp(callback) {
      sftpCalls += 1;
      const sftp = {
        readdir(dir, cb) {
          const list = sftpTree?.get(dir);
          if (!list) cb(Object.assign(new Error('missing'), { code: 2 }));
          else cb(null, list);
        },
        createReadStream(filePath) {
          const stream = new EventEmitter();
          const chunks = sftpPayloads?.get(filePath) || [];
          setImmediate(() => {
            for (const chunk of chunks) stream.emit('data', chunk);
            stream.emit('end');
          });
          return stream;
        },
        end() {},
      };
      queueMicrotask(() => callback(null, sftp));
    },
  };
  return { client, commands, get sftpCalls() { return sftpCalls; } };
}

function sessionForReadFiles(client, workspaceLink = '/home/lab/ws') {
  const session = new SshRuntimeSession({ provider: null, logicalWorkspace: '/home/student/workspace' });
  session.ready = true;
  session.remoteHome = '/home/lab';
  session.workspaceLink = workspaceLink;
  session.client = client;
  return session;
}

await test('SSH readFiles reads one tar archive with binary content, empty dirs, and skips symlinks', async () => {
  const binary = Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef, 0x80, 0x01]);
  const archive = makeTarArchive([
    { name: './', type: 'dir' },
    { name: './dir', type: 'dir' },
    { name: './empty', type: 'dir' },
    { name: './dir/note with space.txt', content: 'plain text\n' },
    { name: './data.bin', content: binary },
    { name: './link', type: 'symlink', linkname: '/etc/passwd' },
    { name: './linkdir', type: 'symlink', linkname: '/tmp' },
  ]);
  const fake = makeArchiveStreamClient({
    archive,
    sftpTree: new Map(),
  });
  const session = sessionForReadFiles(fake.client);
  const files = await session.readFiles();
  assert.deepEqual(fake.commands, [`tar -C '/home/lab/ws' -cf - .`]);
  assert.equal(fake.sftpCalls, 0, 'tar success must not open an SFTP snapshot');
  assert.deepEqual(
    files.filter(file => file.type === 'dir').map(file => file.name).sort(),
    ['dir', 'empty']
  );
  const note = files.find(file => file.name === 'dir/note with space.txt');
  assert.ok(Buffer.isBuffer(note.content));
  assert.equal(note.content.toString('utf8'), 'plain text\n');
  const data = files.find(file => file.name === 'data.bin');
  assert.ok(Buffer.isBuffer(data.content));
  assert.deepEqual(data.content, binary);
  assert.equal(files.some(file => file.name === 'link' || file.name === 'linkdir'), false);
  assert.equal(files.some(file => file.name === '' || file.name.startsWith('./')), false);
});

await test('SSH readFiles falls back to SFTP when tar fails, is missing, or sends invalid data', async () => {
  const sftpTree = new Map([
    ['/home/lab/ws', [
      { filename: 'base.txt', longname: '-rw-r--r-- 1 lab lab 5 Jan 1 00:00 base.txt' },
    ]],
  ]);
  const sftpPayloads = new Map([
    ['/home/lab/ws/base.txt', [Buffer.from('base\n')]],
  ]);
  const partialArchive = makeTarArchive([
    { name: './partial.txt', content: 'partial\n' },
  ]);
  const cases = [
    { label: 'non-zero exit', archive: partialArchive, exitCode: 1, stderr: 'file changed as we read it' },
    { label: 'tar missing', archive: Buffer.alloc(0), exitCode: 127, stderr: 'tar: command not found' },
    { label: 'malformed archive', archive: Buffer.from('not a tar archive '.repeat(80)), exitCode: 0 },
    { label: 'exec error', archive: Buffer.alloc(0), emitError: new Error('channel closed') },
  ];
  for (const fixture of cases) {
    const fake = makeArchiveStreamClient({
      ...fixture,
      sftpTree,
      sftpPayloads,
    });
    const files = await sessionForReadFiles(fake.client).readFiles();
    assert.equal(fake.sftpCalls, 1, `${fixture.label} must fall back to sftpWalk`);
    assert.deepEqual(files.map(file => file.name), ['base.txt'], `${fixture.label} must not leak partial archive entries`);
    assert.equal(files[0].content.toString('utf8'), 'base\n');
  }
});

await test('SSH workspace archive rejects traversal paths and enforces extracted size limits', async () => {
  const traversal = makeTarArchive([
    { name: './../evil.txt', content: 'no\n' },
  ]);
  const traversalClient = makeArchiveStreamClient({ archive: traversal });
  await assert.rejects(
    () => readSshWorkspaceTar(traversalClient.client, '/home/lab/ws'),
    error => error.code === 'ssh_workspace_archive_invalid' || /TAR_/.test(error.code || '')
  );
  const oversized = makeTarArchive([
    { name: './big.txt', content: '12345' },
  ]);
  const sizeClient = makeArchiveStreamClient({ archive: oversized });
  await assert.rejects(
    () => readSshWorkspaceTar(sizeClient.client, '/home/lab/ws', { maxExtractedBytes: 4 }),
    error => error.code === 'ssh_workspace_too_large'
  );
});

await test('copy-strategy workspace activation and flush preserve binary bytes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-binary-copy-'));
  try {
    const workspaceLink = path.join(tmp, 'copy-workspace');
    const session = new SimulatedSshRuntimeSession({
      provider: null,
      workspaceLink,
      idleWorkspace: path.join(tmp, 'copy-idle'),
      logicalWorkspace: '/home/student/workspace',
      home: path.join(tmp, 'home'),
      previewDir: path.join(tmp, 'preview'),
    });
    session.workspaceStrategy = describeCopyStrategy({
      location: '/home/student/workspace',
      reason: 'simulated-ssh',
    });
    await session.prepareSession();
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const hostPath = path.join(tmp, 'host-step-files');
    const binary = Buffer.from([0x00, 0x80, 0xff, 0x10]);
    const changed = Buffer.from([0x00, 0x81, 0xfe, 0x22, 0x00]);
    const files = [
      { name: 'note.txt', content: 'v1\n' },
      { name: '.git/objects/ab', content: binary },
    ];
    const activated = await workspaceService.activateStepWorkspace({
      tutorialId: 't',
      stepId: 's',
      generation: 1,
      hostPath,
      files,
    });
    assert.equal(activated.activated, true);
    const workspaceDir = await fs.realpath(workspaceLink);
    assert.deepEqual(await fs.readFile(path.join(workspaceDir, '.git', 'objects', 'ab')), binary);

    await fs.writeFile(path.join(workspaceDir, '.git', 'objects', 'ab'), changed);
    workspaceService.markLabDirty({ tutorialId: 't', stepId: 's', generation: 1 });
    const flushed = await workspaceService.flushLabToHost({ tutorialId: 't', stepId: 's' });
    assert.equal(flushed.skipped, false);
    assert.deepEqual(await fs.readFile(path.join(hostPath, '.git', 'objects', 'ab')), changed);
    assert.equal(await fs.readFile(path.join(hostPath, 'note.txt'), 'utf8'), 'v1\n');

    await fs.writeFile(path.join(hostPath, '.git', 'objects', 'ab'), binary);
    const pushed = await workspaceService.activateStepWorkspace({
      tutorialId: 't',
      stepId: 's',
      generation: 2,
      hostPath,
      files: [
        { name: 'note.txt', content: 'v1\n' },
        { name: '.git/objects/ab', content: binary },
      ],
    });
    assert.equal(pushed.written, true);
    assert.deepEqual(await fs.readFile(path.join(workspaceDir, '.git', 'objects', 'ab')), binary);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('Step API presents binary files as base64 and leaves them untouched on text-only save', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-binary-api-'));
  try {
    const { saveService, packageService } = createSaveService(tmp);
    await openHelloCFirst(saveService);
    const binary = Buffer.from([0x00, 0x9f, 0x92, 0x96, 0xff]);
    const saved = await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'int main(){return 0;}\n' },
      { name: '.git/objects/ab', content: binary },
    ], { overwrite: true });
    const binEntry = saved.files.find(file => file.name === '.git/objects/ab');
    assert.equal(binEntry.binary, true);
    assert.equal(binEntry.encoding, 'base64');
    assert.equal(binEntry.size, binary.length);
    assert.deepEqual(Buffer.from(binEntry.content, 'base64'), binary);
    assert.match(binEntry.version, /^sha256:/);

    const cfg = await packageService.loadTutorial('c-debug-lab');
    const dest = saveService.repository.saveDir(cfg, HELLO_C.first);
    assert.deepEqual(await fs.readFile(path.join(dest, '.git', 'objects', 'ab')), binary);

    const second = await saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: 'int main(){return 1;}\n' },
    ], { overwrite: true });
    const binAgain = second.files.find(file => file.name === '.git/objects/ab');
    assert.equal(binAgain.version, binEntry.version);
    assert.deepEqual(await fs.readFile(path.join(dest, '.git', 'objects', 'ab')), binary);

    await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const listed = await saveService.listActiveStepFiles({ dir: '/home/student/workspace/.git/objects' });
    assert.equal(listed.files.find(file => file.name === 'ab')?.binary, true);
    const tree = await saveService.listActiveStepTree({ depth: 3 });
    assert.equal(tree.entries.find(entry => entry.name === 'ab')?.binary, true);
    const read = await saveService.readActiveStepFile('/home/student/workspace/.git/objects/ab');
    assert.equal(read.binary, true);
    assert.equal(read.encoding, 'base64');
    assert.deepEqual(Buffer.from(read.content, 'base64'), binary);
    assert.equal(read.version, binEntry.version);

    const checked = await saveService.checkStepFiles('c-debug-lab', HELLO_C.first, [
      'hello.c',
      '.git/objects/ab',
      'missing.bin',
    ]);
    const checkedBin = checked.files.find(file => file.name === '.git/objects/ab');
    assert.equal(checkedBin.binary, true);
    assert.equal(checkedBin.encoding, 'base64');
    assert.deepEqual(Buffer.from(checkedBin.content, 'base64'), binary);
    assert.equal(checkedBin.version, binEntry.version);
    assert.equal(checked.files.find(file => file.name === 'missing.bin').content, null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('binary templates and solutions survive package load, application, and reset', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-binary-package-'));
  try {
    const tutorialsDir = path.join(tmp, 'tutorials');
    const tutorialDir = path.join(tutorialsDir, 'binary-lab');
    const stepDir = path.join(tutorialDir, 'steps', '01-intro');
    await fs.mkdir(path.join(stepDir, 'files'), { recursive: true });
    await fs.mkdir(path.join(stepDir, 'solution'), { recursive: true });
    const manifest = JSON.stringify({
      schema_version: 1,
      id: 'binary-lab',
      version: '1.0.0',
      title: 'Binary Lab',
      description: 'binary fixture',
      language: 'plaintext',
      steps: [{
        id: '01-intro',
        title: 'Intro',
        inherit_mode: 'template',
        entry_file: 'note.txt',
        commands: [],
      }],
    }, null, 2) + '\n';
    const templateBinary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0x80]);
    const solutionBinary = Buffer.from([0x00, 0xaa, 0xbb, 0xcc, 0x00]);
    await fs.writeFile(path.join(tutorialDir, 'multilab.json'), manifest);
    await fs.writeFile(path.join(stepDir, 'instructions.md'), 'binary\n');
    await fs.writeFile(path.join(stepDir, 'files', 'note.txt'), 'template\n');
    await fs.writeFile(path.join(stepDir, 'files', 'data.bin'), templateBinary);
    await fs.writeFile(path.join(stepDir, 'solution', 'note.txt'), 'solution\n');
    await fs.writeFile(path.join(stepDir, 'solution', 'data.bin'), solutionBinary);

    const packageService = new PackageService({ tutorialsDir });
    const tutorial = await packageService.loadTutorial('binary-lab');
    const binaryFile = tutorial.steps[0].files.find(file => file.name === 'data.bin');
    assert.deepEqual(toFileBytes(binaryFile.content), templateBinary);
    assert.deepEqual(
      presentFileForClient(binaryFile).content && Buffer.from(presentFileForClient(binaryFile).content, 'base64'),
      templateBinary
    );

    const { session } = createMemoryWorkspaceSession();
    const workspaceService = new WorkspaceService({ runtimeSession: session });
    const saveService = new SaveService({
      runtimeStateDir: path.join(tmp, 'state'),
      workspaceService,
      packageService,
      runtimeAccess: createWorkspaceRuntimeAccess(workspaceService),
    });
    const loaded = await saveService.loadStepState('binary-lab', '01-intro');
    assert.equal(loaded.editable, true);
    assert.equal(loaded.files.find(file => file.name === 'data.bin').binary, true);
    const cfg = await packageService.loadTutorial('binary-lab');
    const dest = saveService.repository.saveDir(cfg, '01-intro');
    assert.deepEqual(await fs.readFile(path.join(dest, 'data.bin')), templateBinary);

    const solution = await saveService.applySolution('binary-lab', '01-intro');
    assert.equal(solution.files.find(file => file.name === 'data.bin').binary, true);
    assert.deepEqual(await fs.readFile(path.join(dest, 'data.bin')), solutionBinary);

    const reset = await saveService.resetStepState('binary-lab', '01-intro');
    assert.equal(reset.files.find(file => file.name === 'data.bin').binary, true);
    assert.deepEqual(await fs.readFile(path.join(dest, 'data.bin')), templateBinary);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

/** In-process SSH server whose exec channels run in a local bash. */
async function startLocalSshServer() {
  const { private: hostKey } = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 });
  const commands = [];
  const connections = new Set();
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (conn) => {
    connections.add(conn);
    conn.on('error', () => {});
    conn.on('close', () => connections.delete(conn));
    conn.on('authentication', ctx => ctx.accept());
    conn.on('ready', () => {
      conn.on('session', (accept) => {
        const session = accept();
        session.on('pty', acceptPty => acceptPty?.());
        session.on('sftp', (_accept, reject) => reject());
        session.on('exec', (acceptExec, _reject, info) => {
          commands.push(info.command);
          const stream = acceptExec();
          const child = spawn('bash', ['-c', info.command], { stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.on('error', () => {});
          stream.pipe(child.stdin);
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.on('close', (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
        });
      });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    commands,
    auth: { host: '127.0.0.1', port: server.address().port, username: 'lab', password: 'x' },
    async close() {
      for (const conn of connections) conn.end();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

await test('SSH form prefills default host and username on desktop', () => {
  const desktop = renderSshFormView(
    { host: '', port: 22, username: '' },
    { platform: 'win32', local_lab_supported: false }
  );
  assert.match(desktop, /id="ssh-host"[^>]*value="127\.0\.0\.1"/);
  assert.match(desktop, /id="ssh-user"[^>]*value="student"/);
  assert.equal(desktop.includes('placeholder="例如'), false);
  assert.ok(desktop.includes('没有本机实验机'));
  assert.equal(desktop.includes('Docker'), false);
  assert.equal(desktop.includes('diag-note-warn'), false);
  const saved = renderSshFormView(
    { host: 'lab.example', port: 2222, username: 'lab' },
    { platform: 'win32', local_lab_supported: false }
  );
  assert.match(saved, /id="ssh-host"[^>]*value="lab\.example"/);
  assert.match(saved, /id="ssh-user"[^>]*value="lab"/);
  const linux = renderSshFormView(
    { host: '', port: 22, username: '' },
    { platform: 'linux', local_lab_supported: true }
  );
  assert.match(linux, /id="ssh-host"[^>]*value=""/);
  assert.match(linux, /id="ssh-user"[^>]*value=""/);
});

await test('SSH host key mismatch reports both fingerprints and accepts explicit trust', async () => {
  const server = await startLocalSshServer();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-ssh-mismatch-'));
  try {
    const store = new SshConnectionStore({ runtimeStateDir: tmp });
    await store.rememberKnownHost(server.auth, 'ab'.repeat(32));
    const provider = new SshRuntimeProvider({ connectionStore: store });
    let mismatch = null;
    try {
      await provider.prepareConnection({ ...server.auth, password: 'x' });
    } catch (error) {
      mismatch = error;
    }
    assert.equal(mismatch?.code, 'ssh_host_key_mismatch');
    assert.equal(mismatch.details?.expectedFingerprint, 'ab'.repeat(32));
    assert.match(mismatch.details?.presentedFingerprint || '', /^[0-9a-f]{64}$/);
    assert.notEqual(mismatch.details.presentedFingerprint, 'ab'.repeat(32));

    let trustedError = null;
    try {
      await provider.prepareConnection(
        { ...server.auth, password: 'x' },
        { acceptHostKeyFingerprint: mismatch.details.presentedFingerprint }
      );
    } catch (error) {
      trustedError = error;
    }
    assert.notEqual(trustedError?.code, 'ssh_host_key_mismatch');
    assert.equal(
      await provider.knownHostFingerprint(server.auth),
      mismatch.details.presentedFingerprint,
      'trusted key replaces the stale pin'
    );
  } finally {
    await server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('sshConnect enables TCP_NODELAY on the SSH socket', async () => {
  const server = await startLocalSshServer();
  const original = ssh2.Client.prototype.setNoDelay;
  const calls = [];
  ssh2.Client.prototype.setNoDelay = function spy(value) {
    calls.push(value);
    return original.call(this, value);
  };
  try {
    const client = await sshConnect(server.auth);
    assert.deepEqual(calls, [true]);
    client.end();
  } finally {
    ssh2.Client.prototype.setNoDelay = original;
    await server.close();
  }
});

await test('SSH writeFiles sends the workspace as one tar transfer', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "multilab-tar-write-'"));
  const server = await startLocalSshServer();
  const client = await sshConnect(server.auth);
  try {
    const real = path.join(tmp, 'real');
    const link = path.join(tmp, 'ws');
    await fs.mkdir(real);
    await fs.symlink(real, link);
    await fs.writeFile(path.join(real, 'stale.txt'), 'stale');
    const session = sessionForReadFiles(client, link);
    const binary = crypto.randomBytes(3 * 1024 * 1024 + 7);
    const longName = `${'d'.repeat(90)}/${'f'.repeat(120)}.txt`;
    const files = [
      { name: 'empty-dir', type: 'dir' },
      { name: 'empty.txt', content: '' },
      { name: 'a/b/note with space.txt', content: 'hello\n' },
      { name: '中文目录/说明.md', content: '你好\n' },
      { name: longName, content: 'long\n' },
      { name: 'data.bin', content: binary.toString('base64'), encoding: 'base64' },
    ];
    await session.writeFiles(files);
    assert.equal(server.commands.length, 1, 'clearing and writing share one SSH call');
    assert.equal((await fs.stat(path.join(real, 'data.bin'))).mode & 0o777, 0o644 & ~process.umask());
    const read = await session.readFiles();
    const byName = new Map(read.map(file => [file.name, file]));
    assert.equal(byName.has('stale.txt'), false);
    assert.equal(byName.get('empty-dir').type, 'dir');
    assert.equal(byName.get('empty.txt').content.length, 0);
    assert.equal(byName.get('a/b/note with space.txt').content.toString(), 'hello\n');
    assert.equal(byName.get('中文目录/说明.md').content.toString(), '你好\n');
    assert.equal(byName.get(longName).content.toString(), 'long\n');
    assert.ok(byName.get('data.bin').content.equals(binary));

    await session.writeFiles([{ name: 'extra.txt', content: 'x' }], { clear: false });
    assert.equal(await fs.readFile(path.join(real, longName), 'utf8'), 'long\n');
    assert.equal(await fs.readFile(path.join(real, 'extra.txt'), 'utf8'), 'x');

    const before = server.commands.length;
    await assert.rejects(
      () => session.writeFiles([{ name: 'ok.txt', content: '' }, { name: '../bad', content: '' }]),
      error => error.code === 'invalid_workspace_path'
    );
    assert.equal(server.commands.length, before, 'invalid paths are rejected before touching the lab');

    const truncated = await sshExecStream(
      client,
      tarWorkspaceWriteCommand(link, { bytes: 2048 }),
      { input: Buffer.alloc(512) }
    );
    assert.notEqual(truncated.exitCode, 0);
    assert.equal(await fs.readFile(path.join(real, 'extra.txt'), 'utf8'), 'x', 'a truncated archive keeps the workspace');

    await session.writeFiles([]);
    assert.deepEqual(await fs.readdir(real), []);
  } finally {
    client.end();
    await server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('SSH writeFiles falls back to SFTP when the tar transfer fails', async () => {
  const fake = makeArchiveStreamClient({ exitCode: 127, stderr: 'tar: not found' });
  const written = new Map();
  fake.client.sftp = (callback) => callback(null, {
    mkdir(_dir, cb) { cb(null); },
    createWriteStream(dest) {
      const stream = new EventEmitter();
      stream.end = (content) => {
        written.set(dest, Buffer.from(content));
        setImmediate(() => stream.emit('close'));
      };
      return stream;
    },
    end() {},
  });
  await sessionForReadFiles(fake.client).writeFiles([{ name: 'dir/a.txt', content: 'abc' }]);
  assert.equal(fake.commands.length, 2);
  assert.match(fake.commands[1], /rm -rf/);
  assert.equal(written.get('/home/lab/ws/dir/a.txt').toString(), 'abc');
});

await test('SSH runCaptured and attachCommand deploy inline scripts in the same call', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-inline-'));
  const server = await startLocalSshServer();
  const client = await sshConnect(server.auth);
  const tmpScript = `/tmp/multilab-inline-${crypto.randomUUID()}.sh`;
  try {
    const ws = path.join(tmp, 'ws');
    await fs.mkdir(ws);
    const session = sessionForReadFiles(client, ws);
    assert.ok(session.inlineScriptMaxBytes > 0);
    assert.equal(new RuntimeSession().inlineScriptMaxBytes, 0);
    const script = `echo "$0|$ML_INLINE|${CANONICAL_WORKSPACE}"\necho "it's \\$HOME 100% 中文"\nexit 3\n`;
    const expected = `${tmpScript}|yes|${ws}\nit's $HOME 100% 中文\n`;
    const result = await session.runCaptured(tmpScript, {
      timeoutMs: 5000,
      env: { ML_INLINE: 'yes' },
      scriptContent: script,
    });
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, 3);
    assert.equal(server.commands.length, 1);
    assert.equal(await fs.readFile(tmpScript, 'utf8'), script.replace(CANONICAL_WORKSPACE, ws));
    assert.equal((await fs.stat(tmpScript)).mode & 0o777, 0o755);

    const nested = path.join(tmp, 'nested', 'run.sh');
    let output = '';
    const code = await new Promise((resolve, reject) => {
      session.attachCommand(nested, {
        scriptContent: 'echo interactive\nexit 5\n',
        onOutput: chunk => { output += chunk; },
        onDone: resolve,
      }).catch(reject);
    });
    assert.equal(output, 'interactive\n');
    assert.equal(code, 5);
    assert.equal(server.commands.length, 2);

    const empty = await session.runCaptured(tmpScript, { scriptContent: '' });
    assert.equal(empty.exitCode, 0, 'an empty inline script replaces the previous one');

    await fs.writeFile(path.join(tmp, 'blocker'), '');
    const blocked = await session.runCaptured(path.join(tmp, 'blocker', 'x.sh'), { scriptContent: 'echo no' });
    assert.notEqual(blocked.exitCode, 0);
    assert.equal(blocked.stdout, '');
  } finally {
    client.end();
    await server.close();
    await fs.rm(tmpScript, { force: true });
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

await test('CommandService inlines scripts when supported and reuses a ready workspace', async () => {
  const script = '#!/bin/bash\ntrue\n';
  const run = async ({ limit, deployment = null, terminal = 'captured' }) => {
    const seen = { uploads: 0, opts: null, activation: null };
    const session = {
      inlineScriptMaxBytes: limit,
      tempScriptPath(step, command) { return `/tmp/${step}.${command}.sh`; },
      async uploadScript() { seen.uploads += 1; },
      async setTutorialDataId() {},
      async runCaptured(_path, opts) {
        seen.opts = opts;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
      async attachCommand(_path, opts) {
        seen.opts = opts;
        return { write() {}, interrupt() {}, async resize() {}, close() {} };
      },
    };
    const service = new CommandService({
      packageService: {
        async getStepCommandScript() {
          return { command: { id: 'run', type: 'run', terminal }, script };
        },
      },
      runtimeSession: session,
      scriptDeployment: deployment,
      saveService: createNoopSaveService({
        activateActiveStepWorkspace: async (args) => { seen.activation = args; },
      }),
    });
    const args = { tutorial: 'lab', step: '01', command: 'run' };
    if (terminal === 'captured') await service.runCapturedCommand(args);
    else await service.runInteractiveCommand(args);
    assert.equal(seen.activation.reuseReady, true);
    return seen;
  };
  for (const terminal of ['captured', 'interactive']) {
    for (const deployment of [null, new CommandScriptDeployment()]) {
      const inlined = await run({ limit: 1024, deployment, terminal });
      assert.equal(inlined.uploads, 0);
      assert.equal(inlined.opts.scriptContent, script);
      for (const limit of [0, 4]) {
        const uploaded = await run({ limit, deployment, terminal });
        assert.equal(uploaded.uploads, 1);
        assert.equal('scriptContent' in uploaded.opts, false);
      }
    }
    const cached = await run({
      limit: 1024,
      deployment: new CommandScriptDeployment({ mode: SCRIPT_DEPLOY_MODES.SESSION_CACHE }),
      terminal,
    });
    assert.equal(cached.uploads, 1, 'session-cache keeps its separate upload');
  }
});

await test('activation with reuseReady skips a prepared workspace and reactivates when needed', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'multilab-reuse-'));
  try {
    const { saveService, session, files } = createSaveService(tmp);
    let prepared = 0;
    let resolved = 0;
    session.lifecycleEpoch = 1;
    session.prepareSession = async () => { resolved += 1; };
    session.prepareWorkspaceDir = async () => { prepared += 1; };
    const loaded = await openHelloCFirst(saveService);
    const target = { tutorial: 'c-debug-lab', step: HELLO_C.first, generation: loaded.generation, reuseReady: true };

    assert.equal((await saveService.activateActiveStepWorkspace(target)).activated, true);
    assert.equal(prepared, 1);
    const resolvedBefore = resolved;
    const reused = await saveService.activateActiveStepWorkspace(target);
    assert.equal(reused.activated, false);
    assert.equal(prepared, 1, 'a ready workspace is not prepared again');
    assert.equal(resolved, resolvedBefore + 1, 'the session is still resolved so it can reconnect');

    await assert.rejects(() => saveService.activateActiveStepWorkspace({ ...target, step: HELLO_C.keep }));
    await assert.rejects(() => saveService.activateActiveStepWorkspace({ ...target, generation: loaded.generation + 1 }));

    const edited = 'int main(void) { return 42; }\n';
    await saveService.saveStepState('c-debug-lab', HELLO_C.first, [{ name: 'hello.c', content: edited }], { overwrite: true });
    assert.equal((await saveService.activateActiveStepWorkspace(target)).written, true);
    assert.equal(files.get('hello.c').toString(), edited);

    const reads = session.stats.readFiles;
    await saveService.markLabDirty({ tutorial: 'c-debug-lab', step: HELLO_C.first });
    await saveService.activateActiveStepWorkspace(target);
    assert.equal(session.stats.readFiles, reads + 1);

    const beforeReconnect = prepared;
    session.lifecycleEpoch += 1;
    await saveService.activateActiveStepWorkspace(target);
    await saveService.activateActiveStepWorkspace(target);
    assert.equal(prepared, beforeReconnect + 1, 'a new session lifecycle prepares the workspace once');

    const writeUi = saveService.repository.writeStepUi;
    saveService.repository.writeStepUi = async () => { throw new Error('disk full'); };
    await assert.rejects(() => saveService.saveStepState('c-debug-lab', HELLO_C.first, [
      { name: 'hello.c', content: '// partial\n' },
    ], { overwrite: true }), /disk full/);
    saveService.repository.writeStepUi = writeUi;
    await saveService.activateActiveStepWorkspace(target);
    assert.equal(files.get('hello.c').toString(), '// partial\n', 'a half-finished save still reaches the lab');

    const reloaded = await saveService.loadStepState('c-debug-lab', HELLO_C.first);
    const beforeReload = prepared;
    await saveService.activateActiveStepWorkspace({ ...target, generation: reloaded.generation });
    assert.equal(prepared, beforeReload + 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

console.log('');
console.log(`Smoke tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
