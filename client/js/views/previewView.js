import { t } from '../messages.js';
import { injectPreviewTheme, sendPreviewTheme } from '../preview-theme.js';
import {
  injectPreviewBridge,
  attachPreviewBridge,
  detachPreviewBridge,
} from '../preview-bridge.js';
import { renderErrorStateHtml, stateIcon } from './stateView.js';

function setPreviewHeaderUrl(url, note = '') {
  const link = document.getElementById('preview-head-url');
  if (!link) return;
  if (!url) {
    link.hidden = true;
    link.removeAttribute('href');
    link.textContent = '';
    link.removeAttribute('title');
    return;
  }
  link.hidden = false;
  link.href = url;
  link.textContent = url;
  link.title = note ? `${url}\n${note}` : url;
}

function clearPreviewHeader() {
  setPreviewHeaderUrl('');
}

export function renderPreviewFrameView(pane, html) {
  clearPreviewHeader();
  detachPreviewBridge();
  pane.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.className = 'preview-frame';
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.dataset.previewTheme = 'true';
  iframe.srcdoc = injectPreviewTheme(injectPreviewBridge(html));
  iframe.addEventListener('load', () => sendPreviewTheme(iframe));
  pane.appendChild(iframe);
  attachPreviewBridge(iframe);
}

function previewUrlSandbox(url) {
  const tokens = ['allow-scripts', 'allow-forms', 'allow-popups'];
  let sameOrigin = false;
  try {
    sameOrigin = typeof location !== 'undefined'
      && Boolean(location.origin)
      && location.origin !== 'null'
      && new URL(url, location.href).origin === location.origin;
  } catch {
    sameOrigin = false;
  }
  // Live preview apps need their real origin for same-origin fetch(), ES
  // modules, and storage. Cross-origin preview URLs cannot reach the player
  // origin; same-origin URLs keep the opaque-origin sandbox.
  if (!sameOrigin) tokens.push('allow-same-origin');
  return tokens.join(' ');
}

export function renderPreviewUrlFrameView(pane, url, { note } = {}) {
  setPreviewHeaderUrl(url, note);
  detachPreviewBridge();
  pane.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.className = 'preview-frame';
  iframe.setAttribute('sandbox', previewUrlSandbox(url));
  iframe.dataset.previewTheme = 'true';
  iframe.addEventListener('load', () => sendPreviewTheme(iframe));
  iframe.src = url;
  pane.appendChild(iframe);
}

export function renderPreviewTextView(pane, text) {
  clearPreviewHeader();
  detachPreviewBridge();
  pane.innerHTML = '';
  const pre = document.createElement('div');
  pre.className = 'preview-output';
  pre.textContent = text || t('preview.empty');
  pane.appendChild(pre);
}

export function renderPreviewErrorView(pane, { title, detail = '', hint = '' } = {}) {
  if (!pane) return;
  clearPreviewHeader();
  detachPreviewBridge();
  pane.innerHTML = `<div class="aux-empty error">${renderErrorStateHtml({ title, detail, hint })}</div>`;
}

export function renderPreviewHintView(pane, text) {
  if (!pane) return;
  clearPreviewHeader();
  detachPreviewBridge();
  pane.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'aux-empty';
  empty.innerHTML = `${stateIcon('info')}<span></span>`;
  empty.querySelector('span').textContent = text;
  pane.appendChild(empty);
}

export function renderPreviewEmptyView(pane) {
  if (!pane) return;
  clearPreviewHeader();
  detachPreviewBridge();
  pane.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'aux-empty';
  empty.innerHTML = `${stateIcon('eye')}<span></span>`;
  empty.querySelector('span').textContent = t('chrome.previewEmpty');
  pane.appendChild(empty);
}
