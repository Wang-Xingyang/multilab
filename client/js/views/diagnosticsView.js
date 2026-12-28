import { COPY_ICON, escapeAttr } from '../ui.js';
import { errorMessage } from '../errors.js';
import { t } from '../messages.js';

const LOCAL_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
const SSH_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><line x1="7" y1="7.5" x2="7.01" y2="7.5"/><line x1="7" y1="16.5" x2="7.01" y2="16.5"/></svg>`;
const OFFLINE_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 13.4a4 4 0 0 0 5.66 0l3.54-3.54a4 4 0 0 0-5.66-5.66L12.8 5.54"/><path d="M13.4 10.6a4 4 0 0 0-5.66 0L4.2 14.14a4 4 0 0 0 5.66 5.66l1.34-1.34"/></svg>`;

function copyInlineButton(value) {
  const label = escapeAttr(t('content.copy'));
  return `<button type="button" class="copy-inline-btn" data-copy-value="${escapeAttr(value)}" title="${label}" aria-label="${label}">${COPY_ICON}</button>`;
}

function kv(rows) {
  return `<div class="diag-kv">${rows.map(([k, v, opts]) => {
    const valueHtml = opts?.html ? v : escapeAttr(v ?? '—');
    const copyHtml = opts?.copy && v ? copyInlineButton(v) : '';
    return `<div class="k">${escapeAttr(k)}</div><div class="v">${valueHtml}${copyHtml}</div>`;
  }).join('')}</div>`;
}

function field({ id, label, type = 'text', value = '', placeholder = '', autocomplete = 'off' }) {
  return `<label class="diag-field">
    <span>${escapeAttr(label)}</span>
    <input id="${escapeAttr(id)}" type="${escapeAttr(type)}" value="${escapeAttr(value)}"
      placeholder="${escapeAttr(placeholder)}" autocomplete="${escapeAttr(autocomplete)}">
  </label>`;
}

function resolvePlayer(connection = {}, player = {}) {
  return connection.player || player || { platform: 'unknown', local_lab_supported: true };
}

function providerLabel(provider) {
  if (!provider) return t('diagnostics.values.notConnected');
  if (provider === 'ssh') return t('diagnostics.values.ssh');
  return t('diagnostics.values.local');
}

function sourceLabel(pkg) {
  return pkg?.source_type === 'installed'
    ? t('diagnostics.values.sourceInstalled')
    : t('diagnostics.values.sourceDev');
}

function mapToolCheck(check) {
  return {
    name: String(check?.name || ''),
    manager: typeof check?.manager === 'string' ? check.manager : '',
    version: typeof check?.version === 'string' ? check.version : '',
    found: Boolean(check?.found),
    requirement: check?.requirement || null,
    satisfied: Boolean(check?.satisfied),
  };
}

function collectToolChecks(probe) {
  const details = probe?.details;
  const listed = [];
  for (const key of ['checks', 'package_checks']) {
    if (Array.isArray(details?.[key])) listed.push(...details[key].map(mapToolCheck));
  }
  if (listed.length) return listed;
  if (details?.commands && typeof details.commands === 'object') {
    return Object.entries(details.commands).map(([name, raw]) => {
      const found = raw !== null && raw !== undefined && raw !== false && raw !== '';
      return {
        name,
        manager: '',
        version: typeof raw === 'string' ? raw : '',
        found,
        requirement: null,
        satisfied: found,
      };
    });
  }
  if (typeof details?.bash === 'string' || details?.bash === true) {
    return [{
      name: 'bash',
      manager: '',
      version: typeof details.bash === 'string' ? details.bash : '',
      found: true,
      requirement: null,
      satisfied: true,
    }];
  }
  return [];
}

function formatRequirement(value) {
  return String(value || '').replace(/>=/g, '≥').replace(/<=/g, '≤');
}

function isValidPackageRequirement(manager, name) {
  if (!name || name.includes('..')) return false;
  if (manager === 'python') return /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name);
  if (manager === 'npm') return /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
  return false;
}

function requirementChecks(requirements) {
  const commands = requirements?.commands && typeof requirements.commands === 'object'
    ? Object.entries(requirements.commands)
    : [];
  const checks = commands.map(([name, requirement]) => ({
    name,
    manager: '',
    version: '',
    found: false,
    requirement: requirement || null,
    satisfied: null,
  }));
  for (const manager of ['python', 'npm']) {
    const declared = requirements?.packages?.[manager];
    if (!declared || typeof declared !== 'object' || Array.isArray(declared)) continue;
    for (const [rawName, requirement] of Object.entries(declared)) {
      const name = typeof rawName === 'string' ? rawName.trim() : '';
      if (!isValidPackageRequirement(manager, name)) continue;
      checks.push({
        name,
        manager,
        version: '',
        found: false,
        requirement: requirement || null,
        satisfied: null,
      });
    }
  }
  return checks;
}

function renderToolChecks(checks, { offline = false } = {}) {
  if (!checks.length) return escapeAttr(t('diagnostics.values.notDetected'));
  const rows = checks.map((check) => {
    let versionText;
    let stateClass;
    let stateText;
    if (offline) {
      versionText = t('diagnostics.values.toolUnknown');
      stateClass = 'unknown';
      stateText = t('diagnostics.values.notConnected');
    } else {
      versionText = check.found
        ? (check.version || t('diagnostics.values.toolInstalled'))
        : '—';
      stateClass = 'ok';
      stateText = t('diagnostics.values.toolSatisfied');
      if (!check.satisfied) {
        stateClass = check.found ? 'warn' : 'err';
        stateText = t(check.found
          ? 'diagnostics.values.toolVersionMismatch'
          : 'diagnostics.values.toolMissing');
      }
    }
    const requirementText = check.requirement
      ? t('diagnostics.values.toolRequirement', {
        requirement: formatRequirement(check.requirement),
      })
      : '';
    return `<div class="diag-tool">
      <span class="diag-tool-name">${escapeAttr(check.manager ? `${check.manager}:${check.name}` : check.name)}</span>
      <span class="diag-tool-state ${stateClass}">${escapeAttr(stateText)}</span>
      <span class="diag-tool-meta">
        <span class="diag-tool-version">${escapeAttr(versionText)}</span>
        <span class="diag-tool-req">${escapeAttr(requirementText)}</span>
      </span>
    </div>`;
  }).join('');
  return `<div class="diag-tools">${rows}</div>`;
}

function renderTools(checks, requirements, ready) {
  if (ready) return renderToolChecks(checks);
  const offlineChecks = requirementChecks(requirements);
  if (offlineChecks.length) return renderToolChecks(offlineChecks, { offline: true });
  if (checks.length) return renderToolChecks(checks, { offline: true });
  return escapeAttr(t('diagnostics.values.notConnected'));
}

function pythonEnvironmentLabel(env) {
  if (!env) return '';
  let name;
  if (env.type === 'system') name = t('diagnostics.values.pythonEnvTypeSystem');
  else if (env.type === 'conda') name = `${env.name} (${t('diagnostics.values.pythonEnvTypeConda')})`;
  else if (env.type === 'venv') name = `${env.name} (${t('diagnostics.values.pythonEnvTypeVenv')})`;
  else name = `${env.name} (${t('diagnostics.values.pythonEnvTypeKernelspec')})`;
  const parts = [name];
  if (env.version) parts.push(env.version);
  if (!env.ipykernel) parts.push(t('diagnostics.values.pythonEnvNoIpykernel'));
  return parts.join(' · ');
}

function renderPythonEnvironments(data, ready) {
  if (data.runtime?.uses_python === false) return '';
  const info = data.runtime?.python_environments;
  if (!info) return '';
  const selected = info.selected || null;
  const selectedKey = selected?.key || '';
  if (!ready || !info.session_ready) {
    return `<div class="diag-subblock" id="diag-python-env">
      <h4>${escapeAttr(t('diagnostics.fields.pythonEnv'))}</h4>
      <p class="diag-note">${escapeAttr(t('diagnostics.values.pythonEnvOffline'))}</p>
    </div>`;
  }
  const environments = Array.isArray(info.environments) ? info.environments : [];
  const activeEnv = selectedKey
    ? (environments.find(env => env.key === selectedKey) || selected)
    : null;
  const hasSelected = Boolean(selectedKey) && environments.some(env => env.key === selectedKey);
  let options = `<option value=""${selectedKey ? '' : ' selected'}>${escapeAttr(t('diagnostics.values.pythonEnvDefault'))}</option>`;
  for (const env of environments) {
    const isSelected = env.key === selectedKey;
    options += `<option value="${escapeAttr(env.key)}"${isSelected ? ' selected' : ''}>${escapeAttr(pythonEnvironmentLabel(env))}</option>`;
  }
  if (selectedKey && !hasSelected) {
    options += `<option value="${escapeAttr(selectedKey)}" selected>${escapeAttr(pythonEnvironmentLabel(selected))}</option>`;
  }
  const disabled = environments.length === 0;
  const notes = [];
  if (info.error) {
    const detail = info.error.message || errorMessage({ code: info.error.code, message: info.error.message });
    notes.push(`<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.values.pythonEnvProbeFailed', { error: detail }))}</p>`);
  } else if (!environments.length) {
    notes.push(`<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.values.pythonEnvEmpty'))}</p>`);
  }
  if (selectedKey && !hasSelected && environments.length) {
    notes.push(`<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.values.pythonEnvMissing', { name: selected?.name || selectedKey }))}</p>`);
  }
  const pathLabel = activeEnv?.python
    ? t('diagnostics.values.pythonEnvPathLabel')
    : t('diagnostics.values.pythonEnvDefaultPathLabel');
  const pathValue = activeEnv?.python
    ? activeEnv.python
    : t('diagnostics.values.pythonEnvDefaultPathValue');
  return `<div class="diag-subblock" id="diag-python-env">
    <h4>${escapeAttr(t('diagnostics.fields.pythonEnv'))}</h4>
    <label class="diag-field" for="python-env-select">
      <select id="python-env-select" aria-label="${escapeAttr(t('diagnostics.fields.pythonEnv'))}" ${disabled ? 'disabled' : ''} aria-describedby="python-env-hint">${options}</select>
    </label>
    <p class="diag-env-path" id="python-env-path"><span class="diag-env-path-label">${escapeAttr(pathLabel)}</span><span class="diag-env-path-value">${escapeAttr(pathValue)}</span>${activeEnv?.python ? copyInlineButton(activeEnv.python) : ''}</p>
    <p class="diag-note" id="python-env-hint">${escapeAttr(t('diagnostics.values.pythonEnvHint'))}</p>
    ${notes.join('')}
  </div>`;
}

function compatibilityRow(name, value, state, stateClass) {
  return `<div class="diag-compat-row">
    <span class="diag-compat-name">${escapeAttr(name)}</span>
    <span class="diag-compat-value">${escapeAttr(value)}</span>
    <span class="diag-tool-state ${stateClass}">${escapeAttr(state)}</span>
  </div>`;
}

function renderCompatibility(compatibility, ready) {
  if (!compatibility) return '';
  const platform = compatibility.platform || null;
  const capabilities = Array.isArray(compatibility.capabilities) ? compatibility.capabilities : [];
  if (!platform && !capabilities.length) return '';
  if (!ready) return escapeAttr(t('diagnostics.values.notConnected'));
  const rows = [];
  if (platform) {
    const warn = platform.status === 'warn';
    const value = warn
      ? t('diagnostics.values.compatPlatformMismatch', {
        required: platform.required,
        actual: platform.actual || '—',
      })
      : (platform.required || platform.actual || '—');
    rows.push(compatibilityRow(
      t('diagnostics.values.compatPlatform'),
      value,
      warn ? t('diagnostics.values.compatPlatformMismatchState') : t('diagnostics.values.toolSatisfied'),
      warn ? 'warn' : 'ok'
    ));
  }
  const okCapabilities = [];
  const unknownCapabilities = [];
  for (const capability of capabilities) {
    const name = String(capability?.name || '');
    if (!name) continue;
    if (capability.status === 'ok') {
      okCapabilities.push(name);
      continue;
    }
    if (capability.status === 'warn') {
      const unknown = capability.known === false;
      rows.push(compatibilityRow(
        `${t('diagnostics.values.compatCapability')} ${name}`,
        '',
        t(unknown
          ? 'diagnostics.values.compatCapabilityUnknown'
          : 'diagnostics.values.compatCapabilityUnsupported'),
        'warn'
      ));
      continue;
    }
    unknownCapabilities.push(name);
  }
  if (okCapabilities.length) {
    rows.push(compatibilityRow(
      t('diagnostics.values.compatCapability'),
      okCapabilities.join('、'),
      t('diagnostics.values.toolSatisfied'),
      'ok'
    ));
  }
  if (unknownCapabilities.length) {
    rows.push(compatibilityRow(
      t('diagnostics.values.compatCapability'),
      unknownCapabilities.join('、'),
      t('diagnostics.values.toolUnknown'),
      'unknown'
    ));
  }
  return `<div class="diag-compat">${rows.join('')}</div>`;
}

function isRuntimeReady(readiness, probe, ready) {
  if (readiness && typeof readiness.ready === 'boolean') return Boolean(readiness.ready);
  const probeFailed = probe?.ok === false;
  return probeFailed ? false : (probe ? Boolean(probe.ok) || ready : true);
}

function renderEnvironmentHero({ provider, probe, ready, readiness = null, connection, player }) {
  const playerInfo = resolvePlayer(connection, player);
  const localOk = playerInfo.local_lab_supported !== false;
  const localActive = localOk && provider === 'local' && Boolean(ready);
  const sshActive = !localActive && provider === 'ssh' && Boolean(ready);
  if (sshActive) {
    const userHost = [connection?.username, connection?.host].filter(Boolean).join('@');
    const target = `${userHost || t('diagnostics.values.ssh')}${connection?.port ? `:${connection.port}` : ''}`;
    const ok = readiness ? Boolean(readiness.ready) : true;
    const chip = readiness
      ? t(ok ? 'diagnostics.hero.statusReady' : 'diagnostics.hero.statusNotReady')
      : t('diagnostics.hero.statusConnected');
    return `<div class="diag-hero">
      <span class="diag-hero-icon">${SSH_ICON}</span>
      <div class="diag-hero-text">
        <span class="diag-hero-title">${escapeAttr(t('diagnostics.hero.sshTitle'))}</span>
        <span class="diag-hero-sub">${escapeAttr(t('diagnostics.hero.sshDesc', { target }))}</span>
      </div>
      <span class="diag-chip ${ok ? 'ok' : 'warn'}">${escapeAttr(chip)}</span>
    </div>`;
  }
  if (localActive) {
    const ok = isRuntimeReady(readiness, probe, ready);
    return `<div class="diag-hero">
      <span class="diag-hero-icon">${LOCAL_ICON}</span>
      <div class="diag-hero-text">
        <span class="diag-hero-title">${escapeAttr(t('diagnostics.hero.localTitle'))}</span>
        <span class="diag-hero-sub">${escapeAttr(t('diagnostics.hero.localDesc'))}</span>
      </div>
      <span class="diag-chip ${ok ? 'ok' : 'warn'}">${escapeAttr(t(ok ? 'diagnostics.hero.statusReady' : 'diagnostics.hero.statusNotReady'))}</span>
    </div>`;
  }
  return `<div class="diag-hero">
    <span class="diag-hero-icon">${OFFLINE_ICON}</span>
    <div class="diag-hero-text">
      <span class="diag-hero-title">${escapeAttr(t('diagnostics.hero.offlineTitle'))}</span>
      <span class="diag-hero-sub">${escapeAttr(t(
        localOk
          ? (playerInfo.local_lab_initialized === true
            ? 'diagnostics.hero.offlineDescLocalReady'
            : 'diagnostics.hero.offlineDescLocal')
          : 'diagnostics.hero.offlineDesc'
      ))}</span>
    </div>
    <span class="diag-chip warn">${escapeAttr(t('diagnostics.hero.statusOffline'))}</span>
  </div>`;
}

function renderLocalFormView({ active = false, selected = null, initialized = false, defaultOpen = false } = {}) {
  const chip = active ? t('lab.localStatusActive') : t('lab.localStatusIdle');
  const hint = active
    ? t('lab.localHintActive')
    : (initialized ? t('lab.localHintReady') : t('lab.localHint'));
  const label = active
    ? t('lab.localActive')
    : (selected === 'ssh' ? t('lab.useLocal') : (initialized ? t('lab.useLocalReady') : t('lab.createLocal')));
  return `
    <details class="diag-disclosure" id="diag-local" ${defaultOpen ? 'open' : ''}>
      <summary>
        <span class="diag-summary-title">${escapeAttr(t('lab.localTitle'))}</span>
        <span class="diag-chip ${active ? 'ok' : ''}">${escapeAttr(chip)}</span>
      </summary>
      <div class="diag-disclosure-body">
        <p class="diag-note">${escapeAttr(hint)}</p>
        <div class="diag-actions">
          <button type="button" class="hdr-btn primary" id="local-connect" ${active ? 'disabled' : ''}>${escapeAttr(label)}</button>
          ${active ? `<button type="button" class="hdr-btn ghost" id="local-exit">${escapeAttr(t('lab.exitLocal'))}</button>` : ''}
        </div>
      </div>
    </details>
  `;
}

export function renderSshFormView(connection = {}, player = {}, { defaultOpen = false, selected = null, active = null } = {}) {
  const connected = active === null
    ? Boolean(connection.connected || connection.ready)
    : Boolean(active);
  const playerInfo = resolvePlayer(connection, player);
  const localOk = playerInfo.local_lab_supported !== false;
  const statusLabel = connected ? t('lab.statusOn') : t('lab.statusOff');
  const hostPlaceholder = localOk ? t('lab.hostPlaceholder') : t('lab.hostPlaceholderLocal');
  const hint = localOk ? '' : `<p class="diag-note diag-note-warn">${escapeAttr(t('lab.wslHint'))}</p>`;
  const hasConnectionError = Boolean(connection.error);
  const disconnectLabel = t('lab.disconnectRemote');
  const open = defaultOpen || !localOk || hasConnectionError || selected === 'ssh';
  return `
    <details class="diag-disclosure" id="diag-ssh" ${open ? 'open' : ''}>
      <summary>
        <span class="diag-summary-title">${escapeAttr(t('lab.title'))}</span>
        <span class="diag-chip ${connected ? 'ok' : ''}">${escapeAttr(statusLabel)}</span>
      </summary>
      <div class="diag-disclosure-body">
        <p class="diag-note">${escapeAttr(t('lab.sshHint'))}</p>
        ${hint}
        <form class="diag-form" id="ssh-form">
          ${field({ id: 'ssh-host', label: t('lab.host'), value: connection.host || '', placeholder: hostPlaceholder })}
          ${field({ id: 'ssh-port', label: t('lab.port'), type: 'number', value: String(connection.port || 22) })}
          ${field({ id: 'ssh-user', label: t('lab.username'), value: connection.username || '', placeholder: t('lab.usernamePlaceholder') })}
          ${field({
            id: 'ssh-password',
            label: t('lab.password'),
            type: 'password',
            placeholder: t('lab.passwordHint'),
            autocomplete: 'new-password',
          })}
          <div class="diag-actions">
            <button type="submit" class="hdr-btn primary" id="ssh-connect">${escapeAttr(t('lab.connectRemote'))}</button>
            ${connected ? `<button type="button" class="hdr-btn ghost" id="ssh-disconnect">${escapeAttr(disconnectLabel)}</button>` : ''}
          </div>
        </form>
      </div>
    </details>
  `;
}

export function renderSshOnlyView(connection = {}, player = {}, runtime = {}) {
  const provider = runtime.provider || '';
  const ready = Boolean(runtime.session_ready);
  const selected = runtime.selected_environment ?? player?.selected_environment ?? null;
  const playerInfo = resolvePlayer(connection, player);
  const localOk = playerInfo.local_lab_supported !== false;
  const sshActive = provider === 'ssh' && ready;
  const simulated = Boolean(runtime.simulated_ssh ?? player?.simulated_ssh);
  const simulatedNote = provider === 'local' && simulated
    ? `<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.simulatedSshNote'))}</p>`
    : '';
  return `${renderEnvironmentHero({
    provider,
    probe: null,
    ready,
    connection,
    player,
  })}
    ${simulatedNote}
    ${localOk ? renderLocalFormView({
      active: provider === 'local' && ready,
      selected,
      initialized: playerInfo.local_lab_initialized === true,
      defaultOpen: !ready && selected !== 'ssh',
    }) : ''}
    ${renderSshFormView(connection, player, { selected, active: sshActive })}
    <div class="aux-empty"><span>${escapeAttr(t('diagnostics.openTutorial'))}</span></div>`;
}

export function renderDiagnosticsView(data, statePlayer = {}) {
  const provider = data.runtime?.provider || '';
  const probe = data.runtime?.probe;
  const ready = Boolean(data.runtime?.session_ready);
  const connection = data.connection || {};
  const player = data.player || connection.player || statePlayer;
  const selected = data.runtime?.selected_environment ?? player?.selected_environment ?? null;
  const playerInfo = resolvePlayer(connection, player);
  const localOk = playerInfo.local_lab_supported !== false;
  const checks = collectToolChecks(probe);
  const tools = renderTools(checks, data.runtime?.requirements, ready);
  const compatibility = renderCompatibility(data.runtime?.compatibility, ready);
  const workspace = data.runtime?.workspace || {};
  const workspaceText = probe?.details?.workspace
    || workspace.hostPath
    || workspace.location
    || workspace.kind
    || '';

  const envRows = [
    [t('diagnostics.fields.location'), providerLabel(provider)],
  ];
  if (workspaceText) envRows.push([t('diagnostics.fields.workspace'), workspaceText, { copy: true }]);
  const requirementRows = [
    [t('diagnostics.fields.tools'), tools, { html: true }],
  ];
  if (compatibility) requirementRows.push([t('diagnostics.fields.compatibility'), compatibility, { html: true }]);

  const pkg = data.package || {};
  const sshActive = provider === 'ssh' && ready;
  const simulatedNote = provider === 'local' && data.runtime?.simulated_ssh
    ? `<p class="diag-note diag-note-warn">${escapeAttr(t('diagnostics.simulatedSshNote'))}</p>`
    : '';
  return `
    ${renderEnvironmentHero({
      provider,
      probe,
      ready,
      readiness: data.runtime?.readiness || null,
      connection,
      player,
    })}
    ${simulatedNote}
    ${localOk ? renderLocalFormView({
      active: provider === 'local' && ready,
      selected,
      initialized: playerInfo.local_lab_initialized === true,
      defaultOpen: !ready && selected !== 'ssh',
    }) : ''}
    ${renderSshFormView({ ...connection, player }, player, { selected, active: sshActive })}
    <div class="diag-block" id="diag-environment">
      <h4>${escapeAttr(t('diagnostics.environmentTitle'))}</h4>
      ${kv(envRows)}
      ${renderPythonEnvironments(data, ready)}
    </div>
    <div class="diag-block" id="diag-package">
      <h4>${escapeAttr(t('diagnostics.packageTitle'))}</h4>
      <div class="diag-status-row">
        <span class="diag-name">${escapeAttr(pkg.id || '—')}</span>
        ${pkg.version ? `<span class="diag-muted">${escapeAttr(t('diagnostics.fields.version'))} ${escapeAttr(pkg.version)}</span>` : ''}
      </div>
      ${kv([
        [t('diagnostics.fields.source'), sourceLabel(pkg)],
        ...(pkg.tutorials_dir ? [[t('diagnostics.fields.tutorialsDir'), pkg.tutorials_dir, { copy: true }]] : []),
      ])}
      <div class="diag-subblock" id="diag-requirements">
        <h4>${escapeAttr(t('diagnostics.requirementsTitle'))}</h4>
        ${kv(requirementRows)}
      </div>
      ${pkg.digest ? `<details class="diag-more">
        <summary>${escapeAttr(t('diagnostics.values.showDigest'))}</summary>
        <code class="diag-digest">${escapeAttr(pkg.digest)}</code>
      </details>` : ''}
    </div>
  `;
}
