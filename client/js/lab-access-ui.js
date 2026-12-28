/**
 * Panel access affordances.
 * Workspace panels stay visually identical across access states; state is
 * surfaced through hover titles / aria labels and a red-tinted environment
 * button when offline or when the tutorial's runtime requirements are unmet.
 */
import { state, effectiveStepAccess } from './state.js';
import { PANEL_ACCESS_REASON } from '../../shared/step-state-machine.js';
import { t } from './messages.js';

function setTitle(el, text) {
  if (!el) return;
  if (text) {
    el.title = text;
    el.setAttribute('aria-label', text);
  } else {
    el.removeAttribute('title');
    el.removeAttribute('aria-label');
  }
}

function reasonText(reason) {
  if (reason === PANEL_ACCESS_REASON.OFFLINE) return t('panelAccess.offline');
  if (reason === PANEL_ACCESS_REASON.LOCKED) return t('panelAccess.locked');
  if (reason === PANEL_ACCESS_REASON.LECTURE) return t('panelAccess.lecture');
  return '';
}

function panelTitle(panel, reason) {
  if (!reason) return '';
  if (reason === PANEL_ACCESS_REASON.OFFLINE) {
    return panel === 'editor' ? t('editor.offlineTitle') : t('term.offlineColumnTitle');
  }
  return reasonText(reason);
}

function packageName(issue) {
  const name = String(issue?.name || '');
  if (!name) return '';
  const manager = typeof issue?.manager === 'string' ? issue.manager.trim() : '';
  return manager ? `${manager}:${name}` : name;
}

function environmentIssueSummary(issues) {
  const missingTools = [];
  const missingPackages = [];
  const mismatched = [];
  const platforms = [];
  const unsupported = [];
  const unknown = [];
  let probeFailed = false;
  for (const issue of Array.isArray(issues) ? issues : []) {
    switch (issue?.code) {
      case 'probe_failed':
        probeFailed = true;
        break;
      case 'tool_missing':
        if (issue.name) missingTools.push(String(issue.name));
        break;
      case 'package_missing':
        if (issue.name) missingPackages.push(packageName(issue));
        break;
      case 'version_mismatch': {
        const name = issue.kind === 'package' ? packageName(issue) : String(issue.name || '');
        if (name) mismatched.push(name);
        break;
      }
      case 'platform_mismatch':
        platforms.push(issue);
        break;
      case 'capability_unsupported':
        if (issue.name) unsupported.push(String(issue.name));
        break;
      case 'capability_unknown':
        if (issue.name) unknown.push(String(issue.name));
        break;
      default:
        break;
    }
  }
  const labels = [];
  if (probeFailed) labels.push(t('diagnostics.issues.probeFailed'));
  if (missingTools.length) {
    labels.push(t('diagnostics.issues.toolMissing', { names: missingTools.join('、') }));
  }
  if (missingPackages.length) {
    labels.push(t('diagnostics.issues.packageMissing', { names: missingPackages.join('、') }));
  }
  if (mismatched.length) {
    labels.push(t('diagnostics.issues.versionMismatch', { names: mismatched.join('、') }));
  }
  for (const issue of platforms) {
    labels.push(t('diagnostics.issues.platformMismatch', {
      required: issue.required || '—',
      actual: issue.actual || '—',
    }));
  }
  if (unsupported.length) {
    labels.push(t('diagnostics.issues.capabilityUnsupported', { names: unsupported.join('、') }));
  }
  if (unknown.length) {
    labels.push(t('diagnostics.issues.capabilityUnknown', { names: unknown.join('、') }));
  }
  return labels.join('，');
}

function renderEnvironmentIndicator(reason) {
  const readiness = state.runtimeReadiness;
  const offline = reason === PANEL_ACCESS_REASON.OFFLINE || readiness?.status === 'offline';
  const blocked = !offline && Boolean(readiness) && readiness.ready === false;
  const button = document.getElementById('diag-btn');
  if (!button) return;
  button.classList.toggle('is-offline', offline || blocked);
  button.dataset.runtimeState = offline ? 'offline' : (blocked ? 'blocked' : 'ready');
  let label = t('chrome.diagnostics');
  if (offline) {
    label = t('lab.offlineEnvTitle');
  } else if (blocked) {
    const summary = environmentIssueSummary(readiness.issues);
    label = summary
      ? t('lab.blockedEnvTitleWithIssues', { issues: summary })
      : t('lab.blockedEnvTitle');
  }
  button.title = label;
  button.setAttribute('aria-label', label);
}

export function applyPanelAccessUi() {
  const ready = Boolean(state.currentTutorial)
    && !state.stepLoading
    && Boolean(state.currentStepAccess);
  const reason = ready ? effectiveStepAccess().panelReason : null;

  const editorColumn = document.getElementById('editor-column');
  if (editorColumn) {
    editorColumn.classList.toggle('is-offline', reason === PANEL_ACCESS_REASON.OFFLINE);
    editorColumn.dataset.accessReason = reason || '';
    setTitle(editorColumn, panelTitle('editor', reason));
  }

  const terminalWrap = document.getElementById('terminal-wrap');
  if (terminalWrap) {
    terminalWrap.classList.toggle('is-offline', reason === PANEL_ACCESS_REASON.OFFLINE);
    terminalWrap.dataset.accessReason = reason || '';
    setTitle(terminalWrap, panelTitle('terminal', reason));
  }

  renderEnvironmentIndicator(reason);
}
