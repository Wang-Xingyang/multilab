import { state, currentStepObj, currentTutorialKey, captureStepIdentity, isSameStepIdentity } from './state.js';
import { showTestResultsPanel } from './editor-views.js';
import { openHostDrawer } from './host-drawer.js';
import { applyPanelLayout, panelDeclared, previewPanelAvailable } from './panel-layout.js';
import { renderTestResultsView } from './views/testResultsView.js';
import {
  renderPreviewFrameView,
  renderPreviewUrlFrameView,
  renderPreviewTextView,
  renderPreviewErrorView,
  renderPreviewEmptyView,
  renderPreviewHintView,
} from './views/previewView.js';
import { t } from './messages.js';
import { handleError, errorMessage } from './errors.js';

let staticPreviewSeq = 0;
let latestStaticPrefetch = null;
let livePreviewActive = false;

const LIVE_PREVIEW_PROBE_TIMEOUT_MS = 3000;
const LIVE_PREVIEW_PROBE_INTERVAL_MS = 120;
const LIVE_PREVIEW_PROBE_ATTEMPT_TIMEOUT_MS = 800;

// A brand-new loopback port can take a moment before a browser on another
// host stack (for example Windows Chrome -> WSL relay) can reach it. Probe with
// retries so the iframe is not pointed at the URL while the connection is still
// refused; Chrome would otherwise keep its error page cached in the frame.
async function waitForPreviewReachable(url, {
  timeoutMs = LIVE_PREVIEW_PROBE_TIMEOUT_MS,
  intervalMs = LIVE_PREVIEW_PROBE_INTERVAL_MS,
  attemptTimeoutMs = LIVE_PREVIEW_PROBE_ATTEMPT_TIMEOUT_MS,
  isCancelled = null,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (isCancelled?.()) return false;
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const remaining = Math.max(1, deadline - Date.now());
    const timer = abortController
      ? setTimeout(() => abortController.abort(), Math.min(attemptTimeoutMs, remaining))
      : null;
    try {
      await fetch(url, {
        mode: 'no-cors',
        cache: 'no-store',
        signal: abortController?.signal,
      });
      return true;
    } catch {
      // Not reachable yet; retry until the deadline.
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  return false;
}

function staticPreviewKey(sourceKey, stepId) {
  return `${sourceKey}\u0000${stepId}`;
}

async function fetchStaticPreviewText(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`static preview request failed: ${res.status}`);
  return res.text();
}

async function fetchGeneratedPreviewText(url) {
  const res = await fetch(url, { cache: 'no-store' });
  const text = await res.text();
  if (!res.ok) {
    let code = null;
    try { code = JSON.parse(text)?.code || null; } catch { /* non-JSON error */ }
    const err = new Error(`generated preview request failed: ${res.status}`);
    if (code) err.code = code;
    throw err;
  }
  return text;
}

export function prefetchStaticPreview(step, sourceKey) {
  if (!sourceKey || !step?.has_static_preview) return;
  const key = staticPreviewKey(sourceKey, step.id);
  if (latestStaticPrefetch?.key === key) return;
  const promise = fetchStaticPreviewText(previewEntryUrl(sourceKey, step.id))
    .then(text => ({ text }), error => ({ error }));
  latestStaticPrefetch = { key, promise };
}

function previewBaseHref(sourceKey, stepId) {
  const resourcePath = `/api/tutorials/${encodeURIComponent(sourceKey)}/preview/${encodeURIComponent(stepId)}/`;
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
    return `${location.origin}${resourcePath}`;
  }
  return resourcePath;
}

export function previewEntryUrl(sourceKey, stepId) {
  return `${previewBaseHref(sourceKey, stepId)}index.html`;
}

function generatedPreviewBaseHref(sourceKey, stepId) {
  const resourcePath = `/api/tutorials/${encodeURIComponent(sourceKey)}/generated-preview/${encodeURIComponent(stepId)}/`;
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
    return `${location.origin}${resourcePath}`;
  }
  return resourcePath;
}

export function generatedPreviewEntryUrl(sourceKey, stepId) {
  return `${generatedPreviewBaseHref(sourceKey, stepId)}index.html`;
}

export function injectPreviewBase(html, baseHref) {
  const safeHref = String(baseHref || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const baseTag = `<base href="${safeHref}">`;
  const source = String(html || '');
  if (/<head[^>]*>/i.test(source)) {
    return source.replace(/<head[^>]*>/i, match => `${match}${baseTag}`);
  }
  if (/<html[^>]*>/i.test(source)) {
    return source.replace(/<html[^>]*>/i, match => `${match}<head>${baseTag}</head>`);
  }
  return `${baseTag}${source}`;
}

export function injectPreviewBaseForStep(html, sourceKey, step) {
  const source = String(html || '');
  if (/<base\b/i.test(source)) return source;
  if (!sourceKey || !step?.id || !step.has_static_preview) return source;
  return injectPreviewBase(source, previewBaseHref(sourceKey, step.id));
}

export function injectPreviewBaseForGenerated(html, sourceKey, stepId) {
  const source = String(html || '');
  if (/<base\b/i.test(source)) return source;
  if (!sourceKey || !stepId) return source;
  return injectPreviewBase(source, generatedPreviewBaseHref(sourceKey, stepId));
}

export function revealAuxPanel(tab, { force = true } = {}) {
  if (tab === 'web-preview') {
    if (!previewPanelAvailable()) return;
    if (!force && state.panelVisibility?.preview === false) return;
    state.previewForcedOpen = true;
    applyPanelLayout();
    return;
  }
  if (tab === 'logs' || tab === 'diagnostics') {
    openHostDrawer();
    return;
  }
  if (tab === 'test-results') showTestResultsPanel();
}

export function showTestResults(result) {
  const pane = document.getElementById('pane-test-results');
  renderTestResultsView(pane, {
    passed: Boolean(result?.passed),
    output: result?.output || '',
  });
  if (panelDeclared('editor')) revealAuxPanel('test-results');
}

export function resetPreviewContent() {
  staticPreviewSeq += 1;
  livePreviewActive = false;
  renderPreviewEmptyView(document.getElementById('pane-web-preview'));
}

export function clearLivePreview() {
  if (!livePreviewActive) return;
  livePreviewActive = false;
  staticPreviewSeq += 1;
  renderPreviewHintView(document.getElementById('pane-web-preview'), t('commands.previewInteractiveHint'));
}

export function showLivePreviewState(message = {}) {
  if (!message || !message.state) return;
  if (message.tutorial && message.tutorial !== currentTutorialKey()) return;
  const step = currentStepObj();
  if (!step || (message.step && message.step !== step.id)) return;
  if (message.generation != null && message.generation !== captureStepIdentity().generation) return;
  if (!previewPanelAvailable(step)) return;
  const pane = document.getElementById('pane-web-preview');
  if (!pane) return;
  if (message.state === 'ready') {
    if (!message.url) return;
    livePreviewActive = true;
    const seq = ++staticPreviewSeq;
    const url = message.url;
    const note = message.forwarded ? t('preview.liveForwardedNote') : '';
    const cancelled = () => seq !== staticPreviewSeq || !livePreviewActive;
    revealAuxPanel('web-preview');
    waitForPreviewReachable(url, { isCancelled: cancelled }).then(() => {
      if (cancelled()) return;
      renderPreviewUrlFrame(pane, url, { note });
    }, () => {
      if (cancelled()) return;
      renderPreviewUrlFrame(pane, url, { note });
    });
    return;
  }
  if (message.state === 'error') {
    livePreviewActive = true;
    staticPreviewSeq += 1;
    const localized = message.code
      ? errorMessage({ code: message.code, message: message.detail || '' })
      : '';
    renderPreviewErrorView(pane, {
      title: t('preview.liveFailedTitle'),
      detail: localized || message.detail || '',
      hint: t('preview.liveFailedHint'),
    });
    revealAuxPanel('web-preview');
    return;
  }
  if (message.state === 'stopped') {
    if (!livePreviewActive) return;
    livePreviewActive = false;
    staticPreviewSeq += 1;
    renderPreviewHintView(pane, t('commands.previewInteractiveHint'));
    revealAuxPanel('web-preview');
  }
}

export function renderPreviewFrame(pane, html) {
  renderPreviewFrameView(pane, html);
}

export function renderPreviewUrlFrame(pane, url, { note } = {}) {
  renderPreviewUrlFrameView(pane, url, { note });
}

export function parsePreviewOutput(output) {
  const raw = String(output || '');
  const htmlMatch = raw.match(/MULTILAB_PREVIEW_HTML\s*\n([\s\S]*)$/);
  if (htmlMatch) return { kind: 'html', html: htmlMatch[1].trim() };
  const urlMatch = raw.match(/MULTILAB_PREVIEW_URL=(https?:\/\/\S+)/);
  if (urlMatch) return { kind: 'url', url: urlMatch[1] };
  if (/<[a-z][\s\S]*>/i.test(raw)) return { kind: 'html', html: raw };
  return { kind: 'text', text: raw };
}

export async function showPreviewContent(result) {
  staticPreviewSeq += 1;
  const seq = staticPreviewSeq;
  const pane = document.getElementById('pane-web-preview');
  const parsed = parsePreviewOutput(result?.output);
  const sourceKey = state.currentTutorial?.source_key || state.currentTutorial?.id;
  const step = state.currentTutorial?.steps?.[state.currentStep] || null;
  const commandHtml = html => injectPreviewBaseForStep(html, sourceKey, step);

  if (parsed.kind === 'html') {
    renderPreviewFrame(pane, commandHtml(parsed.html));
    revealAuxPanel('web-preview');
    return;
  }
  if (parsed.kind === 'url') {
    renderPreviewUrlFrame(pane, parsed.url);
    revealAuxPanel('web-preview');
    return;
  }
  if (result?.preview?.kind === 'directory' && sourceKey && step?.id) {
    try {
      const html = await fetchGeneratedPreviewText(generatedPreviewEntryUrl(sourceKey, step.id));
      if (seq !== staticPreviewSeq) return;
      renderPreviewFrame(pane, injectPreviewBaseForGenerated(html, sourceKey, step.id));
    } catch (e) {
      if (seq !== staticPreviewSeq) return;
      handleError(e, { feature: 'preview' });
      renderPreviewErrorView(pane, {
        title: t('preview.generatedFailedTitle'),
        detail: errorMessage(e),
        hint: t('preview.generatedFailedHint'),
      });
    }
    revealAuxPanel('web-preview');
    return;
  }
  renderPreviewTextView(pane, parsed.text);
  revealAuxPanel('web-preview');
}

export async function showStaticPreview(step, sourceKey, opts = {}) {
  if (!step?.has_static_preview || !sourceKey) return;
  const seq = ++staticPreviewSeq;
  const revealOpts = { force: !opts.auto };
  const key = staticPreviewKey(sourceKey, step.id);
  let pending = null;
  if (opts.auto && latestStaticPrefetch?.key === key) {
    pending = latestStaticPrefetch.promise;
    latestStaticPrefetch = null;
  }
  const stale = () => seq !== staticPreviewSeq
    || (opts.identity && !isSameStepIdentity(opts.identity));
  try {
    const fetched = pending
      ? await pending
      : { text: await fetchStaticPreviewText(previewEntryUrl(sourceKey, step.id)) };
    if (fetched.error) throw fetched.error;
    if (stale()) return;
    renderPreviewFrame(
      document.getElementById('pane-web-preview'),
      injectPreviewBaseForStep(fetched.text, sourceKey, step)
    );
    revealAuxPanel('web-preview', revealOpts);
  } catch (e) {
    if (stale()) return;
    handleError(e, { feature: 'preview' });
    renderPreviewErrorView(document.getElementById('pane-web-preview'), {
      title: t('preview.staticFailedTitle'),
      detail: errorMessage(e),
      hint: t('preview.staticFailedHint'),
    });
    revealAuxPanel('web-preview', revealOpts);
  }
}
