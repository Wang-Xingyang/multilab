/**
 * Environment popover.
 * Shows the reconnect action, SSH connection form, current environment, and package info.
 * Session logs live in the separate logs popover.
 *
 * Diagnostics refresh is injected via setHostDrawerRefreshHandler so this
 * module never imports diagnostics.js, avoiding the module cycle
 * host-drawer -> diagnostics -> lab-controller -> terminal -> preview-controller -> host-drawer.
 */
import { t } from './messages.js';
import { CHECK_ICON, COPY_ICON, copyText, toast } from './ui.js';

let refreshHandler = null;

export function setHostDrawerRefreshHandler(fn) {
  refreshHandler = typeof fn === 'function' ? fn : null;
}

function environmentMenu() {
  return document.getElementById('env-menu');
}

export function isHostDrawerOpen() {
  return Boolean(environmentMenu()?.classList.contains('open'));
}

export function openHostDrawer() {
  const menu = environmentMenu();
  if (!menu) return;
  menu.classList.add('open');
  refreshHandler?.();
  syncDrawerButtons();
}

export function closeHostDrawer() {
  environmentMenu()?.classList.remove('open');
  syncDrawerButtons();
}

export function toggleHostDrawer() {
  if (isHostDrawerOpen()) closeHostDrawer();
  else openHostDrawer();
}

function syncDrawerButtons() {
  const open = isHostDrawerOpen();
  const btn = document.getElementById('diag-btn');
  btn?.classList.toggle('is-open', open);
  btn?.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setInlineCopyState(btn, copied) {
  const label = copied ? t('content.copied') : t('content.copy');
  btn.innerHTML = copied ? CHECK_ICON : COPY_ICON;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.classList.toggle('is-copied', copied);
}

function bindDiagnosticsCopy() {
  const pane = document.getElementById('pane-diagnostics');
  if (!pane || pane.dataset.copyBound === '1') return;
  pane.dataset.copyBound = '1';
  pane.addEventListener('click', async event => {
    const btn = event.target.closest('.copy-inline-btn');
    if (!btn || !pane.contains(btn)) return;
    const text = btn.dataset.copyValue || '';
    if (!text) return;
    try {
      await copyText(text);
      setInlineCopyState(btn, true);
      window.setTimeout(() => {
        if (btn.isConnected) setInlineCopyState(btn, false);
      }, 1500);
    } catch {
      toast(t('content.copyFailed'), true);
    }
  });
}

export function initHostDrawer() {
  syncDrawerButtons();
  bindDiagnosticsCopy();
}
