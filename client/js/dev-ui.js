/**
 * Development-only UI debugging tools:
 * - copy stress modes (pseudo-localization / long translations)
 * - overflow scanner with highlights and a result list
 * - missing copy-key tracking
 * - static UI state gallery built from real renderers and fixtures
 *
 * Enabled only when the dev trace endpoint is available (MULTILAB_DEV_TOOLS).
 */
import {
  t,
  getDevCopyMode,
  setDevCopyMode,
  getMissingCopyKeys,
} from './messages.js';
import { escapeAttr } from './ui.js';
import { apiGet } from './api.js';
import { renderStateCardHtml, renderErrorStateHtml, stateIcon } from './views/stateView.js';
import { renderFileTabsView } from './views/fileTabsView.js';
import { renderCatalogRows } from './views/catalogView.js';
import { renderTestResultsView } from './views/testResultsView.js';
import { renderNoTutorialsHtml, renderTutorialLoadErrorHtml, renderEmptyStepHtml } from './views/tutorialView.js';
import { renderProgressSummary } from './views/progressView.js';

const OPEN_STORAGE_KEY = 'multilab-dev-ui-open';
const SKIP_SELECTOR = [
  '#devui-menu',
  '#devui-gallery',
  '#devtrace-menu',
  '#loading-msg',
  '.menu-backdrop',
  '.monaco-editor',
  '.xterm',
  '#toast:not(.show)',
].join(', ');

const LOCAL_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
const SSH_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><line x1="7" y1="7.5" x2="7.01" y2="7.5"/><line x1="7" y1="16.5" x2="7.01" y2="16.5"/></svg>';
const OFFLINE_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 13.4a4 4 0 0 0 5.66 0l3.54-3.54a4 4 0 0 0-5.66-5.66L12.8 5.54"/><path d="M13.4 10.6a4 4 0 0 0-5.66 0L4.2 14.14a4 4 0 0 0 5.66 5.66l1.34-1.34"/></svg>';
const FILE_ICON_SMALL = '<svg class="tab-icon tab-icon-file" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
const CHECK_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20,6 9,17 4,12"/></svg>';

let initialized = false;
let enabled = false;
let scanPerformed = false;
let overflowResults = [];

function copyModeOptions() {
  return [
    { value: 'normal', label: t('devUi.copyNormal') },
    { value: 'pseudo', label: t('devUi.copyPseudo') },
    { value: 'long-140', label: t('devUi.copyLong140') },
    { value: 'long-180', label: t('devUi.copyLong180') },
    { value: 'long-250', label: t('devUi.copyLong250') },
  ];
}

function copyModeLabel() {
  const mode = getDevCopyMode();
  if (mode === 'pseudo') return t('devUi.copyPseudo');
  if (mode === 'long-140') return t('devUi.copyLong140');
  if (mode === 'long-180') return t('devUi.copyLong180');
  if (mode === 'long-250') return t('devUi.copyLong250');
  return t('devUi.copyNormal');
}

function renderOverflowStatus() {
  const status = document.getElementById('devui-overflow-status');
  if (!status) return;
  if (!scanPerformed) {
    status.textContent = t('devUi.overflowIdle');
  } else if (!overflowResults.length) {
    status.textContent = t('devUi.overflowNone');
  } else {
    status.textContent = t('devUi.overflowCount', { count: overflowResults.length });
  }
}

function renderMissingKeys() {
  const status = document.getElementById('devui-missing-status');
  const list = document.getElementById('devui-missing-list');
  const keys = getMissingCopyKeys();
  if (status) {
    status.textContent = keys.length
      ? t('devUi.missingCount', { count: keys.length })
      : t('devUi.missingNone');
  }
  if (list) {
    list.innerHTML = keys.length
      ? keys.map(key => `<code class="devui-missing-key">${escapeAttr(key)}</code>`).join('')
      : `<div class="devui-empty">${escapeAttr(t('devUi.missingNone'))}</div>`;
  }
}

function normalizeIssues(issues) {
  const byAxis = new Map();
  for (const issue of issues) {
    const existing = byAxis.get(issue.axis);
    if (!existing) {
      byAxis.set(issue.axis, { ...issue });
      continue;
    }
    existing.delta = Math.max(existing.delta, issue.delta);
    if (issue.kind === 'overflow') existing.kind = 'overflow';
  }
  return [...byAxis.values()];
}

function elementSelector(el) {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const classes = [...el.classList]
    .filter(name => !['devui-overflow-mark', 'is-clip', 'devui-overflow-focus'].includes(name))
    .slice(0, 3)
    .map(name => `.${name}`)
    .join('');
  return `${tag}${id}${classes}`;
}

function elementSnippet(el) {
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

function renderOverflowResults() {
  const list = document.getElementById('devui-overflow-list');
  if (!list) return;
  if (!overflowResults.length) {
    const emptyLabel = scanPerformed ? t('devUi.overflowNone') : t('devUi.overflowEmpty');
    list.innerHTML = `<div class="devui-empty">${escapeAttr(emptyLabel)}</div>`;
    return;
  }
  list.innerHTML = overflowResults.map((item, index) => {
    const issues = normalizeIssues(item.issues);
    const dominant = issues.some(issue => issue.kind === 'overflow') ? 'overflow' : 'clip';
    const tags = issues.map((issue) => {
      const kindLabel = issue.kind === 'clip' ? t('devUi.overflowClip') : t('devUi.overflowOverflow');
      const axisLabel = issue.axis === 'x'
        ? t('devUi.overflowAxisX', { delta: Math.round(issue.delta) })
        : t('devUi.overflowAxisY', { delta: Math.round(issue.delta) });
      return `<span class="devui-issue-tag ${escapeAttr(issue.kind)}">${escapeAttr(kindLabel)} ${escapeAttr(axisLabel)}</span>`;
    }).join('');
    const selector = elementSelector(item.el);
    const snippet = elementSnippet(item.el);
    return `<button type="button" class="devui-overflow-item ${dominant}" data-overflow-index="${index}" title="${escapeAttr(snippet || selector)}">
      <span class="devui-overflow-item-head">
        <span class="devui-overflow-selector">${escapeAttr(selector)}</span>
        <span class="devui-overflow-tags">${tags}</span>
      </span>
      <span class="devui-overflow-snippet">${escapeAttr(snippet || '—')}</span>
    </button>`;
  }).join('');
  list.querySelectorAll('[data-overflow-index]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = overflowResults[Number(button.getAttribute('data-overflow-index'))];
      const snippet = button.querySelector('.devui-overflow-snippet');
      if (!item?.el?.isConnected) {
        button.disabled = true;
        if (snippet) snippet.textContent = t('devUi.overflowGone');
        return;
      }
      item.el.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'smooth' });
      item.el.classList.add('devui-overflow-focus');
      setTimeout(() => item.el?.classList.remove('devui-overflow-focus'), 900);
    });
  });
}

function refreshDevUiPane() {
  if (!enabled) return;
  const select = document.getElementById('devui-copy-mode');
  if (select) {
    const mode = getDevCopyMode();
    select.innerHTML = copyModeOptions().map(option => (
      `<option value="${escapeAttr(option.value)}"${option.value === mode ? ' selected' : ''}>${escapeAttr(option.label)}</option>`
    )).join('');
    select.value = mode;
  }
  const current = document.getElementById('devui-copy-current');
  if (current) current.textContent = t('devUi.copyCurrent', { mode: copyModeLabel() });
  renderOverflowStatus();
  renderOverflowResults();
  renderMissingKeys();
}

function clearOverflowMarks() {
  for (const result of overflowResults) {
    result.el?.classList.remove('devui-overflow-mark', 'is-clip', 'devui-overflow-focus');
  }
  document.querySelectorAll('.devui-overflow-mark, .devui-overflow-focus').forEach((el) => {
    el.classList.remove('devui-overflow-mark', 'is-clip', 'devui-overflow-focus');
  });
  overflowResults = [];
}

function elementIsVisible(el) {
  if (!el?.isConnected) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function collectOverflowIssues(el) {
  const style = getComputedStyle(el);
  const issues = [];
  const clientWidth = el.clientWidth;
  const scrollWidth = el.scrollWidth;
  if (clientWidth > 0 && scrollWidth > clientWidth + 1 && !['auto', 'scroll'].includes(style.overflowX)) {
    issues.push({
      axis: 'x',
      kind: ['hidden', 'clip'].includes(style.overflowX) ? 'clip' : 'overflow',
      delta: scrollWidth - clientWidth,
    });
  }
  const clientHeight = el.clientHeight;
  const scrollHeight = el.scrollHeight;
  if (clientHeight > 0 && scrollHeight > clientHeight + 2 && !['auto', 'scroll'].includes(style.overflowY)) {
    issues.push({
      axis: 'y',
      kind: ['hidden', 'clip'].includes(style.overflowY) ? 'clip' : 'overflow',
      delta: scrollHeight - clientHeight,
    });
  }
  return issues;
}

function collectParentOverflowIssues(el) {
  if (getComputedStyle(el).position !== 'static') return [];
  const parent = el.parentElement;
  if (!parent || parent === document.body || parent === document.documentElement) return [];
  const parentStyle = getComputedStyle(parent);
  if (['auto', 'scroll', 'hidden', 'clip'].includes(parentStyle.overflowX)) return [];
  const rect = el.getBoundingClientRect();
  const parentRect = parent.getBoundingClientRect();
  if (parentRect.width <= 0) return [];
  const delta = Math.round(rect.right - parentRect.right);
  if (delta <= 1) return [];
  return [{ axis: 'x', kind: 'overflow', delta }];
}

function runOverflowScan() {
  clearOverflowMarks();
  const results = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.closest(SKIP_SELECTOR)) continue;
    if (!elementIsVisible(el)) continue;
    const issues = normalizeIssues([
      ...collectOverflowIssues(el),
      ...collectParentOverflowIssues(el),
    ]);
    if (!issues.length) continue;
    const hasOverflow = issues.some(issue => issue.kind === 'overflow');
    el.classList.add('devui-overflow-mark');
    if (!hasOverflow) el.classList.add('is-clip');
    results.push({ el, issues });
  }
  overflowResults = results;
  scanPerformed = true;
  renderOverflowStatus();
  renderOverflowResults();
}

function clearOverflowScan() {
  clearOverflowMarks();
  scanPerformed = false;
  renderOverflowStatus();
  renderOverflowResults();
}

/* ----------------------------- UI state gallery ----------------------------- */

function tile(label, body) {
  return `<section class="devui-tile">
    <div class="devui-tile-label">${escapeAttr(label)}</div>
    <div class="devui-tile-body">${body}</div>
  </section>`;
}

function diagHeroHtml({ icon, title, desc, chip, chipClass = 'ok' }) {
  return `<div class="diag-hero">
    <span class="diag-hero-icon">${icon}</span>
    <div class="diag-hero-text">
      <span class="diag-hero-title">${escapeAttr(title)}</span>
      <span class="diag-hero-sub">${escapeAttr(desc)}</span>
    </div>
    <span class="diag-chip ${escapeAttr(chipClass)}">${escapeAttr(chip)}</span>
  </div>`;
}

function diagToolsHtml(rows) {
  return `<div class="diag-tools">${rows.map(row => `<div class="diag-tool">
    <span class="diag-tool-name">${escapeAttr(row.name)}</span>
    <span class="diag-tool-state ${escapeAttr(row.state || 'ok')}">${escapeAttr(row.stateText)}</span>
    <span class="diag-tool-meta">
      <span class="diag-tool-version">${escapeAttr(row.version)}</span>
      <span class="diag-tool-req">${escapeAttr(row.req || '')}</span>
    </span>
  </div>`).join('')}</div>`;
}

function testResultsFixture(name) {
  return `<div class="test-results-panel visible" data-fixture="test-result" data-test-fixture="${escapeAttr(name)}">
    <div class="test-results-head">
      <span class="test-results-title">${escapeAttr(t('views.testResults'))}</span>
      <span class="test-result-badge pass" hidden></span>
    </div>
    <div class="test-results-body"></div>
  </div>`;
}

function toastHtml({ tone, text }) {
  const icon = tone === 'success'
    ? CHECK_ICON
    : (tone === 'error' ? stateIcon('error') : stateIcon('info'));
  return `<div class="toast show ${escapeAttr(tone)}">
    <span class="toast-icon" aria-hidden="true">${icon}</span>
    <span class="toast-text">${escapeAttr(text)}</span>
  </div>`;
}

function notebookPanelHtml({ file, kernelClass = '', kernelText, dirty = false, toolbar = '', cells = '' }) {
  return `<div class="notebook-panel">
    <div class="panel-header notebook-head">
      <span class="notebook-head-title">${escapeAttr(t('views.notebook'))}</span>
      <span class="notebook-head-file" title="${escapeAttr(file)}">${escapeAttr(file)}</span>
      <span class="notebook-kernel-status ${escapeAttr(kernelClass)}">${escapeAttr(kernelText)}</span>
      ${dirty ? `<span class="notebook-head-badge is-dirty">${escapeAttr(t('notebook.dirty'))}</span>` : ''}
    </div>
    <div class="notebook-body">
      <div class="notebook-toolbar">${toolbar}</div>
      <div class="notebook-cells" role="list">${cells}</div>
    </div>
  </div>`;
}

function notebookToolbarHtml() {
  return `<button type="button" class="notebook-btn primary">${escapeAttr(t('notebook.runAll'))}</button>
    <button type="button" class="notebook-btn">${escapeAttr(t('notebook.interrupt'))}</button>
    <button type="button" class="notebook-btn" disabled>${escapeAttr(t('notebook.restartKernel'))}</button>
    <span class="notebook-toolbar-spacer"></span>
    <button type="button" class="notebook-btn">${escapeAttr(t('notebook.addCodeLabel'))}</button>
    <button type="button" class="notebook-btn">${escapeAttr(t('notebook.addMarkdownLabel'))}</button>`;
}

function notebookOutputCellsHtml() {
  return `
    <div class="nb-cell" data-cell-type="markdown" role="listitem">
      <div class="nb-cell-gutter"><span class="nb-cell-position">#1</span><span class="nb-cell-status">md</span></div>
      <div class="nb-cell-main">
        <div class="nb-cell-actions">
          <button type="button" class="notebook-btn">${escapeAttr(t('notebook.editCell'))}</button>
          <button type="button" class="notebook-btn" disabled>↑</button>
          <button type="button" class="notebook-btn">↓</button>
          <button type="button" class="notebook-btn">×</button>
        </div>
        <div class="nb-md-rendered"><h3>${escapeAttr(t('devUi.fixture.nbMarkdownHeading'))}</h3><p>${escapeAttr(t('devUi.fixture.nbMarkdownBody'))}</p></div>
      </div>
    </div>
    <div class="nb-cell is-running" data-cell-type="code" role="listitem">
      <div class="nb-cell-gutter"><span class="nb-cell-position">#2</span><span class="nb-cell-status">[*]:</span></div>
      <div class="nb-cell-main">
        <div class="nb-cell-actions">
          <select class="nb-cell-type" disabled>
            <option>${escapeAttr(t('notebook.typeCode'))}</option>
            <option>${escapeAttr(t('notebook.typeMarkdown'))}</option>
            <option>${escapeAttr(t('notebook.typeRaw'))}</option>
          </select>
          <button type="button" class="notebook-btn" disabled>${escapeAttr(t('notebook.runCellLabel'))}</button>
          <button type="button" class="notebook-btn">↑</button>
          <button type="button" class="notebook-btn">↓</button>
          <button type="button" class="notebook-btn">×</button>
        </div>
        <pre class="nb-code-static">import math\nprint(math.sqrt(2))\n</pre>
        <div class="nb-outputs">
          <div class="nb-output"><pre class="nb-output-stream">1.4142135623730951\n${escapeAttr(t('devUi.fixture.nbRunOutput'))}\n</pre></div>
          <div class="nb-output"><pre class="nb-output-stream nb-output-stderr">warning: something noisy was written to stderr</pre></div>
          <div class="nb-output"><pre class="nb-output-error">Traceback (most recent call last):\n  File "&lt;stdin&gt;", line 1, in &lt;module&gt;\nZeroDivisionError: division by zero</pre></div>
          <div class="nb-output"><div class="nb-output-notice">${escapeAttr(t('notebook.outputOmitted'))}</div></div>
        </div>
      </div>
    </div>
    <div class="nb-cell" data-cell-type="code" role="listitem">
      <div class="nb-cell-gutter"><span class="nb-cell-position">#3</span><span class="nb-cell-status">[2]:</span></div>
      <div class="nb-cell-main">
        <pre class="nb-code-static">print("table")\n</pre>
        <div class="nb-outputs"><div class="nb-output"><div class="nb-output-html"><table>
          <thead><tr><th>${escapeAttr(t('devUi.fixture.nbTableColumn'))}</th><th>${escapeAttr(t('devUi.fixture.nbTableValue'))}</th></tr></thead>
          <tbody>
            <tr><td>alpha</td><td>123</td></tr>
            <tr><td>${escapeAttr(t('devUi.fixture.nbTableLongCell'))}</td><td>ok</td></tr>
          </tbody>
        </table></div></div></div>
      </div>
    </div>`;
}

function dialogHtml({ title, body, confirm, cancel, confirmClass = 'primary', danger = false }) {
  return `<div class="app-dialog" role="dialog" aria-modal="false">
    <div class="dialog-body">
      <div class="dialog-title">
        <span class="dialog-icon${danger ? ' revoke' : ''}">${stateIcon('error')}</span>
        <h3>${escapeAttr(title)}</h3>
      </div>
      <p>${escapeAttr(body)}</p>
    </div>
    <div class="dialog-foot">
      <span></span>
      <div class="dialog-actions">
        <button type="button">${escapeAttr(cancel)}</button>
        <button type="button" class="${escapeAttr(confirmClass)}">${escapeAttr(confirm)}</button>
      </div>
    </div>
  </div>`;
}

function fileTreeFixture() {
  const items = [
    { type: 'dir', name: 'src', depth: 0 },
    { type: 'file', name: 'main.c', depth: 1, active: true },
    { type: 'file', name: 'a-very-long-file-name-that-needs-ellipsis-in-the-tree-panel.c', depth: 1 },
    { type: 'dir', name: 'nested-directory-with-a-very-long-name', depth: 1 },
    { type: 'file', name: 'deep.py', depth: 2 },
    { type: 'dir', name: 'empty', depth: 0 },
  ];
  return `<div class="devui-tree-demo">${items.map(item => (
    `<div class="file-tree-item ${item.type}${item.active ? ' active' : ''}" style="--depth:${item.depth}">
      ${item.type === 'file' ? FILE_ICON_SMALL : ''}<span class="file-tree-name">${escapeAttr(item.name)}</span>
    </div>`
  )).join('')}</div>`;
}

function stepButtonsFixture() {
  return `<div class="devui-fixture-buttons">
    <button type="button" class="hdr-btn primary"><span class="lbl">${escapeAttr(t('chrome.runLabel'))}</span></button>
    <button type="button" class="hdr-btn secondary"><span class="lbl">${escapeAttr(t('chrome.testLabel'))}</span></button>
    <button type="button" class="hdr-btn ghost"><span class="lbl">${escapeAttr(t('chrome.previewLabel'))}</span></button>
    <button type="button" class="hdr-btn subtle"><span class="lbl">${escapeAttr(t('chrome.resetLabel'))}</span></button>
    <button type="button" class="hdr-btn subtle"><span class="lbl">${escapeAttr(t('chrome.solutionLabel'))}</span></button>
    <button type="button" class="hdr-btn is-offline"><span class="lbl">${escapeAttr(t('lab.statusOff'))}</span></button>
    <button type="button" class="hdr-btn primary" disabled><span class="lbl">${escapeAttr(t('chrome.tooltipLoading'))}</span></button>
  </div>`;
}

function renderGallery(body) {
  if (!body) return;
  const tutorialFixture = {
    id: 'demo',
    title: t('devUi.fixture.tutorialTitle'),
    steps: [
      { id: '01-intro', title: t('devUi.fixture.stepIntro'), needs_edit: false },
      { id: '02-setup', title: t('devUi.fixture.stepSetup'), needs_edit: true },
      { id: '03-long', title: t('devUi.fixture.stepLong'), needs_edit: true },
      { id: '04-test', title: t('devUi.fixture.stepTest'), needs_edit: true },
    ],
  };
  const progressFixture = {
    completed: { '01-intro': true, '02-setup': true },
    editable: { '02-setup': true, '03-long': true },
    visited: ['01-intro', '02-setup', '03-long'],
    entered_editable: { '03-long': true },
  };
  const longDetail = 'Error: ENOENT: no such file or directory, open \'/home/student/very/deep/path/with/an/extremely-long-directory-and-file-name-that-cannot-fit-on-one-line.txt\'';
  const longBody = t('devUi.fixture.longBody');

  const sections = [
    {
      title: t('devUi.gallery.sectionEnv'),
      tiles: [
        tile(t('devUi.gallery.tileEnvOffline'), renderStateCardHtml({
          tone: 'info',
          icon: 'info',
          title: t('diagnostics.hero.offlineTitle'),
          desc: t('diagnostics.hero.offlineDescLocalReady'),
          hint: t('lab.offlineEnvTitle'),
        })),
        tile(t('devUi.gallery.tileEnvLocal'), diagHeroHtml({
          icon: LOCAL_ICON,
          title: t('diagnostics.hero.localTitle'),
          desc: t('diagnostics.hero.localDesc'),
          chip: t('diagnostics.hero.statusReady'),
        })),
        tile(t('devUi.gallery.tileEnvSsh'), diagHeroHtml({
          icon: SSH_ICON,
          title: t('diagnostics.hero.sshTitle'),
          desc: t('diagnostics.hero.sshDesc', { target: 'student@192.168.100.250:22' }),
          chip: t('diagnostics.hero.statusConnected'),
        })),
        tile(t('devUi.gallery.tileEnvSshFailed'), renderErrorStateHtml({
          title: t('lab.connectFailed', { error: t('errors.ssh_auth_failed') }),
          desc: t('lab.sshHint'),
          detail: 'ssh: connect to host 192.168.100.250 port 22: Connection timed out',
          hint: t('lab.passwordHint'),
        })),
        tile(t('devUi.gallery.tileEnvTools'), diagToolsHtml([
          {
            name: 'gcc',
            version: '13.2.0',
            req: t('diagnostics.values.toolRequirement', { requirement: '>= 12' }),
            state: 'ok',
            stateText: t('diagnostics.values.toolSatisfied'),
          },
          {
            name: 'python:jupyter-client',
            version: '8.6.0',
            req: t('diagnostics.values.toolRequirement', { requirement: '>= 8.0' }),
            state: 'ok',
            stateText: t('diagnostics.values.toolSatisfied'),
          },
          {
            name: 'make',
            version: '4.3',
            req: t('diagnostics.values.toolRequirement', { requirement: '>= 4.4' }),
            state: 'warn',
            stateText: t('diagnostics.values.toolVersionMismatch'),
          },
          {
            name: 'python:numpy',
            version: '—',
            req: t('diagnostics.values.toolRequirement', { requirement: '>= 1.24' }),
            state: 'err',
            stateText: t('diagnostics.values.toolMissing'),
          },
          {
            name: 'valgrind',
            version: t('diagnostics.values.toolUnknown'),
            req: '',
            state: 'unknown',
            stateText: t('diagnostics.values.notConnected'),
          },
        ]) + `<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.simulatedSshNote'))}</p>`),
      ],
    },
    {
      title: t('devUi.gallery.sectionTutorial'),
      tiles: [
        tile(t('devUi.gallery.tileTutorialNone'), renderNoTutorialsHtml('/home/student/very/long/path/to/tutorials/with/many/segments')),
        tile(t('devUi.gallery.tileTutorialLoadFailed'), renderTutorialLoadErrorHtml('Error: failed to read tutorial manifest: unexpected token < in JSON at position 0')),
        tile(t('devUi.gallery.tileTutorialEmptyStep'), renderEmptyStepHtml()),
        tile(t('devUi.gallery.tileTutorialProgress'), renderProgressSummary(tutorialFixture, progressFixture, 2)),
        tile(t('devUi.gallery.tileTutorialPicker'), `<div class="tutorial-picker-pop devui-fixture-pop">
          <div class="tutorial-picker-list" data-fixture="catalog" role="listbox"></div>
        </div>`),
      ],
    },
    {
      title: t('devUi.gallery.sectionCommands'),
      tiles: [
        tile(t('devUi.gallery.tileTestPass'), testResultsFixture('pass')),
        tile(t('devUi.gallery.tileTestFail'), testResultsFixture('fail')),
        tile(t('devUi.gallery.tileButtons'), stepButtonsFixture()),
        tile(t('devUi.gallery.tileToasts'), [
          toastHtml({ tone: 'success', text: t('save.saved') }),
          toastHtml({ tone: 'info', text: t('progress.clearBusy') }),
          toastHtml({ tone: 'error', text: t('save.saveFailed', { error: 'EACCES: permission denied, open /home/student/workspace/very-long-file-name.c' }) }),
        ].join('')),
      ],
    },
    {
      title: t('devUi.gallery.sectionPreview'),
      tiles: [
        tile(t('devUi.gallery.tilePreviewEmpty'), `<div class="preview-body"><div class="aux-empty">${stateIcon('eye')}<span>${escapeAttr(t('chrome.previewEmpty'))}</span></div></div>`),
        tile(t('devUi.gallery.tilePreviewHint'), `<div class="preview-body"><div class="aux-empty">${stateIcon('info')}<span>${escapeAttr(t('commands.previewInteractiveHint'))}</span></div></div>`),
        tile(t('devUi.gallery.tilePreviewStaticFailed'), `<div class="preview-body"><div class="aux-empty error">${renderErrorStateHtml({
          title: t('preview.staticFailedTitle'),
          detail: t('preview.staticFailed'),
          hint: t('preview.staticFailedHint'),
        })}</div></div>`),
        tile(t('devUi.gallery.tilePreviewLiveFailed'), `<div class="preview-body"><div class="aux-empty error">${renderErrorStateHtml({
          title: t('preview.liveFailedTitle'),
          detail: t('preview.generatedFailedTitle'),
          hint: t('preview.liveFailedHint'),
        })}</div></div>`),
        tile(t('devUi.gallery.tilePreviewLong'), `<div class="preview-body"><div class="preview-output">${escapeAttr([
          'HTTP/1.1 200 OK',
          'Content-Type: text/plain; charset=utf-8',
          'A very long preview output line that should wrap cleanly inside the preview pane without horizontal scrolling.',
          '1.4142135623730951',
          '1.7320508075688772',
        ].join('\n'))}</div></div>`),
      ],
    },
    {
      title: t('devUi.gallery.sectionNotebook'),
      tiles: [
        tile(t('devUi.gallery.tileNotebookEmpty'), `<div class="notebook-panel"><div class="notebook-body"><div class="notebook-cells"><div class="nb-empty">${escapeAttr(t('notebook.empty'))}</div></div></div></div>`),
        tile(t('devUi.gallery.tileNotebookDead'), notebookPanelHtml({
          file: 'a-very-long-notebook-file-name-for-layout-testing.ipynb',
          kernelClass: 'is-dead',
          kernelText: t('notebook.kernelDead'),
          toolbar: notebookToolbarHtml(),
          cells: `<div class="nb-empty">${renderErrorStateHtml({
            title: t('notebook.loadFailedTitle'),
            desc: t('notebook.loadFailedHint'),
            detail: 'SyntaxError: Unexpected token } in JSON at position 128',
          })}</div>`,
        })),
        tile(t('devUi.gallery.tileNotebookOutput'), notebookPanelHtml({
          file: 'a-very-long-notebook-file-name-for-layout-testing.ipynb',
          kernelClass: 'is-busy',
          kernelText: t('notebook.kernelBusy'),
          dirty: true,
          toolbar: notebookToolbarHtml(),
          cells: notebookOutputCellsHtml(),
        })),
      ],
    },
    {
      title: t('devUi.gallery.sectionFiles'),
      tiles: [
        tile(t('devUi.gallery.tileTreeLong'), fileTreeFixture()),
        tile(t('devUi.gallery.tileTreeEmpty'), `<div class="devui-tree-demo"><div class="file-tree-empty">${escapeAttr(t('files.emptyWorkspace'))}</div></div>
          <div class="file-tree-empty error">${renderErrorStateHtml({
            title: t('files.readDirFailed'),
            detail: 'EACCES: permission denied, scandir /home/student/workspace/private',
          })}</div>`),
        tile(t('devUi.gallery.tileEditorReadonly'), renderStateCardHtml({
          tone: 'info',
          icon: 'info',
          title: t('editor.offlineTitle'),
          desc: t('editor.readOnlyOffline'),
          hint: t('panelAccess.offline'),
        })),
        tile(t('devUi.gallery.tileTabsLong'), `<div class="file-tabs devui-fixture-tabs" data-fixture="file-tabs"></div>`),
      ],
    },
    {
      title: t('devUi.gallery.sectionDialogs'),
      tiles: [
        tile(t('devUi.gallery.tileDialogClear'), dialogHtml({
          title: t('progress.clearTitleConfirm'),
          body: t('progress.clearBody', { title: t('devUi.fixture.dialogTutorialName') }),
          confirm: t('progress.clearConfirm'),
          cancel: t('dialog.cancel'),
          confirmClass: 'danger',
          danger: true,
        })),
        tile(t('devUi.gallery.tileDialogLong'), dialogHtml({
          title: t('save.conflictTitle'),
          body: `${t('save.conflictBody', { files: 'src/main.c, include/very-long-header-name.h, Makefile' })} ${longBody}`,
          confirm: t('save.conflictOverwrite'),
          cancel: t('save.conflictReload'),
          confirmClass: 'primary',
        })),
        tile(t('devUi.gallery.tileStateLongError'), renderErrorStateHtml({
          title: t('tutorial.loadFailedTitle'),
          desc: longBody,
          detail: longDetail,
          hint: t('tutorial.loadFailedHint'),
        })),
        tile(t('devUi.gallery.tileStateEmptyList'), renderStateCardHtml({
          tone: 'empty',
          icon: 'book',
          title: t('tutorial.emptyTitle'),
          desc: t('tutorial.emptySub'),
          detail: '/home/student/very/long/path/to/tutorials/with/many/segments',
          listTitle: t('tutorial.emptyCheckTitle'),
          list: [t('tutorial.emptyCheck1'), t('tutorial.emptyCheck2')],
          ordered: true,
        })),
      ],
    },
  ];

  body.innerHTML = `<p class="devui-gallery-hint">${escapeAttr(t('devUi.galleryHint'))}</p>`
    + sections.map(section => `<section class="devui-gallery-section">
    <h3 class="devui-gallery-section-title">${escapeAttr(section.title)}</h3>
    <div class="devui-gallery-grid">${section.tiles.join('')}</div>
  </section>`).join('');

  const testFixtures = {
    pass: {
      passed: true,
      output: [
        '✓ compile: gcc -Wall -Wextra hello.c -o hello',
        '✓ run: ./hello',
        'expected output matched',
        '2 checks passed · 0 failed',
      ].join('\n'),
    },
    fail: {
      passed: false,
      output: [
        '$ make test',
        'gcc -Wall -Wextra -o app main.c',
        'main.c:14:5: warning: variable ‘unused_value’ set but not used [-Wunused-variable]',
        'Running tests...',
        'FAILED test_addition: expected 42, got 41',
        'FAILED test_wrap: expected "a very long expected value that should wrap inside the output area"',
        'AssertionError: actual output did not match expected output after 3 retries',
        '1 failed, 2 passed',
      ].join('\n'),
    },
  };
  body.querySelectorAll('[data-fixture="test-result"]').forEach((host) => {
    const fixture = testFixtures[host.getAttribute('data-test-fixture')] || testFixtures.pass;
    renderTestResultsView(host, fixture);
  });

  body.querySelectorAll('[data-fixture="file-tabs"]').forEach((host) => {
    renderFileTabsView(host, {
      files: [
        { name: 'main.c' },
        { name: 'a-really-long-module-name-that-will-not-fit-in-a-single-tab.ts' },
        { name: 'README.md' },
      ],
      activeIndex: 1,
      modified: [false, true, false],
      onSelect() {},
      onClose() {},
    });
  });

  body.querySelectorAll('[data-fixture="catalog"]').forEach((host) => {
    renderCatalogRows(host, [
      {
        id: 'intro',
        title: t('devUi.fixture.catalogIntroTitle'),
        language: 'zh-CN',
        steps: 12,
        source_type: 'dev',
        source_key: 'intro',
      },
      {
        id: 'long',
        title: 'An Extremely Long Tutorial Title That Tests Ellipsis And Layout Wrapping Across The Dropdown',
        language: 'en-US',
        steps: 24,
        source_type: 'dev',
        source_key: 'long',
      },
      {
        id: 'imported',
        title: t('devUi.fixture.catalogImportedTitle'),
        language: 'zh-CN',
        steps: 6,
        source_type: 'installed',
        source_key: 'pkg:demo',
      },
    ], {
      currentKey: 'long',
      groupLabels: {
        dev: t('tutorial.sourceDev'),
        imported: t('tutorial.sourceImported'),
      },
    });
  });
}

function openGallery() {
  const gallery = document.getElementById('devui-gallery');
  const body = document.getElementById('devui-gallery-body');
  if (!gallery || !body) return;
  renderGallery(body);
  const mode = document.getElementById('devui-gallery-mode');
  if (mode) mode.textContent = copyModeLabel();
  gallery.hidden = false;
  document.getElementById('devui-gallery-close')?.focus?.();
}

function closeGallery() {
  const gallery = document.getElementById('devui-gallery');
  if (!gallery || gallery.hidden) return;
  gallery.hidden = true;
  document.getElementById('devui-gallery-body')?.replaceChildren();
}

function setupGalleryEvents() {
  document.getElementById('devui-gallery-btn')?.addEventListener('click', openGallery);
  document.getElementById('devui-gallery-close')?.addEventListener('click', closeGallery);
  const gallery = document.getElementById('devui-gallery');
  gallery?.addEventListener('click', (event) => {
    if (event.target === gallery) closeGallery();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && gallery && !gallery.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeGallery();
    }
  }, true);
}

function setupDevUiControls() {
  const select = document.getElementById('devui-copy-mode');
  document.getElementById('devui-copy-apply')?.addEventListener('click', () => {
    if (!enabled) return;
    setDevCopyMode(select?.value || 'normal');
    try {
      sessionStorage.setItem(OPEN_STORAGE_KEY, '1');
    } catch {
      // Storage unavailable; reload falls back to the default copy mode.
    }
    location.reload();
  });
  document.getElementById('devui-scan-btn')?.addEventListener('click', () => {
    if (!enabled) return;
    runOverflowScan();
  });
  document.getElementById('devui-clear-marks-btn')?.addEventListener('click', () => {
    if (!enabled) return;
    clearOverflowScan();
  });
  const menu = document.getElementById('devui-menu');
  const trigger = document.getElementById('devui-btn');
  trigger?.addEventListener('click', () => {
    if (!menu?.classList.contains('open')) return;
    const devtrace = document.getElementById('devtrace-menu');
    if (devtrace?.classList.contains('open')) {
      devtrace.classList.remove('open');
      document.getElementById('devtrace-btn')?.setAttribute('aria-expanded', 'false');
    }
    refreshDevUiPane();
  });
}

export async function initDevUi() {
  if (initialized) return;
  initialized = true;
  try {
    const data = await apiGet('/api/dev/trace?limit=1');
    if (!data?.enabled) return;
    enabled = true;
    const menu = document.getElementById('devui-menu');
    const trigger = document.getElementById('devui-btn');
    if (!menu || !trigger) return;
    menu.hidden = false;
    setupDevUiControls();
    setupGalleryEvents();
    refreshDevUiPane();
    let reopen = false;
    try {
      reopen = sessionStorage.getItem(OPEN_STORAGE_KEY) === '1';
      if (reopen) sessionStorage.removeItem(OPEN_STORAGE_KEY);
    } catch {
      reopen = false;
    }
    if (reopen) {
      menu.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      refreshDevUiPane();
    }
  } catch {
    // Development UI tools disabled (production default).
  }
}
