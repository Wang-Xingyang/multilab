import { t } from './messages.js';
import { escapeAttr } from './ui.js';
import { apiGet, apiJson } from './api.js';
import { errorMessage } from './errors.js';
import { currentStepObj, currentTutorialKey } from './state.js';
import { applyDevRuntimeSwitch } from './lab-controller.js';
import { refreshDiagnosticsPane } from './diagnostics.js';

let enabled = false;
let initialized = false;
let timer = null;
let fetching = false;
let lastSnapshot = null;
let lastSignature = null;
let hidePolling = false;
let timelineCount = 60;
let debugAvailable = false;
let devBusy = false;
let devSnapshot = null;
let devSignature = null;
let debugStatusTimer = null;

const DEVTRACE_LIMIT = 400;
const POLLING_REASON = 'watch:find-poll';
const VIEWPORT_MARGIN = 4;
const MIN_VISIBLE_WIDTH = 140;
const MIN_VISIBLE_HEIGHT = 40;
const MIN_POPOVER_WIDTH = 360;
const MIN_POPOVER_HEIGHT = 260;

const TIMELINE_COUNT_OPTIONS = [15, 30, 60, 120];

const LATENCY_PRESETS = [
  { ms: 0, key: 'devTrace.debugLatencyNone' },
  { ms: 30, key: 'devTrace.debugLatencyLan' },
  { ms: 120, key: 'devTrace.debugLatencyDefault' },
  { ms: 250, key: 'devTrace.debugLatencyRemote' },
  { ms: 500, key: 'devTrace.debugLatencyPoor' },
];

const TOOL_CACHE_OPTIONS = [
  { value: 0, key: 'devTrace.debugToolCacheOff' },
  { value: 30000, seconds: 30 },
  { value: 60000, seconds: 60, isDefault: true },
  { value: 300000, seconds: 300 },
];

const POLL_OPTIONS = [
  { value: null, key: 'devTrace.debugPollDefault' },
  { value: 1000, seconds: 1 },
  { value: 2000, seconds: 2 },
  { value: 10000, seconds: 10 },
];

function isPollingEntry(entry) {
  return entry?.reason === POLLING_REASON;
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function formatClock(at) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '--:--:--.---';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function providerLabel(provider) {
  if (provider === 'ssh') return t('devTrace.providerSsh');
  if (provider === 'simulated-ssh') return t('devTrace.providerSimulatedSsh');
  if (provider === 'local') return t('devTrace.providerLocal');
  return String(provider || '—');
}

function providerClass(provider) {
  if (provider === 'ssh') return 'ssh';
  if (provider === 'simulated-ssh') return 'sim';
  return '';
}

function isOpen() {
  return Boolean(document.getElementById('devtrace-menu')?.classList.contains('open'));
}

function roundMs(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

function formatMs(value) {
  return `${roundMs(value)}ms`;
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function providerSlug(provider) {
  if (provider === 'ssh') return 'ssh';
  if (provider === 'simulated-ssh') return 'sim';
  return 'local';
}

function timelineCaption(entry) {
  let title = t('devTrace.timelinePoint', {
    seq: entry.seq,
    time: formatClock(entry.at),
    provider: providerLabel(entry.provider),
    op: entry.op,
    duration: roundMs(entry.durationMs),
    reason: entry.reason || '—',
  });
  if (Number(entry.simulatedMs) > 0) {
    title += t('devTrace.timelinePointSim', { ms: roundMs(entry.simulatedMs) });
  }
  if (entry.skipped) title += t('devTrace.timelinePointSkipped');
  if (!entry.ok) title += t('devTrace.timelinePointError');
  return title;
}

function summarizeEntries(entries, key) {
  const buckets = new Map();
  for (const entry of entries) {
    const label = String(entry?.[key] || '—');
    let bucket = buckets.get(label);
    if (!bucket) {
      bucket = {
        label,
        count: 0,
        durationMs: 0,
        simulatedMs: 0,
        maxDurationMs: 0,
        bytes: 0,
      };
      buckets.set(label, bucket);
    }
    bucket.count += 1;
    bucket.durationMs = roundMs(bucket.durationMs + (Number(entry.durationMs) || 0));
    bucket.simulatedMs = roundMs(bucket.simulatedMs + (Number(entry.simulatedMs) || 0));
    bucket.maxDurationMs = Math.max(bucket.maxDurationMs, Number(entry.durationMs) || 0);
    bucket.bytes += Number(entry.bytes) || 0;
  }
  return [...buckets.values()].sort((a, b) => (
    b.durationMs - a.durationMs
    || b.count - a.count
    || a.label.localeCompare(b.label)
  ));
}

function niceCeil(value) {
  if (value <= 1) return 1;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exponent;
  const step = [1, 2, 5, 10].find(candidate => fraction <= candidate) || 10;
  return step * exponent;
}

function renderTimeline(entries) {
  const width = 720;
  const height = 168;
  const left = 42;
  const right = 10;
  const top = 12;
  const bottom = 26;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const baseY = top + plotH;
  const visible = timelineCount === null || entries.length <= timelineCount
    ? entries
    : entries.slice(-timelineCount);
  const slots = Math.max(1, timelineCount ?? entries.length);
  const slot = plotW / slots;
  const barW = Math.max(1.5, Math.min(22, slot * 0.72));
  const maxDuration = Math.max(...visible.map(entry => Number(entry.durationMs) || 0), 0);
  const yMax = niceCeil(maxDuration || 1);

  const grid = [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
    const y = baseY - fraction * plotH;
    return `<line class="devtrace-axis-grid" x1="${left}" y1="${y.toFixed(2)}" x2="${width - right}" y2="${y.toFixed(2)}"/>
      <text class="devtrace-axis-label" x="${left - 6}" y="${(y + 3).toFixed(2)}" text-anchor="end">${escapeAttr(roundMs(fraction * yMax))}</text>`;
  }).join('');

  const axisPoints = [];
  const first = visible[0];
  const last = visible[visible.length - 1];
  const middle = visible[Math.floor((visible.length - 1) / 2)];
  if (first) axisPoints.push({ x: left, anchor: 'start', at: first.at });
  if (visible.length > 2 && middle) {
    axisPoints.push({ x: left + plotW / 2, anchor: 'middle', at: middle.at });
  }
  if (last && visible.length > 1) {
    axisPoints.push({ x: width - right, anchor: 'end', at: last.at });
  }

  const bars = visible.map((entry, index) => {
    const seq = String(entry.seq ?? (index + 1));
    const duration = Math.max(0, Number(entry.durationMs) || 0);
    const simulated = Math.min(duration, Math.max(0, Number(entry.simulatedMs) || 0));
    const real = Math.max(0, duration - simulated);
    const x = left + index * slot + (slot - barW) / 2;
    const caption = `<title>${escapeAttr(timelineCaption(entry))}</title>`;
    if (entry.skipped) {
      const skipH = 9;
      return `<g class="devtrace-timeline-group skip" data-seq="${escapeAttr(seq)}" data-op="${escapeAttr(entry.op)}" data-reason="${escapeAttr(entry.reason || '')}">${caption}
        <rect class="devtrace-timeline-bar skip" x="${escapeAttr(x.toFixed(2))}" y="${escapeAttr((baseY - skipH).toFixed(2))}" width="${escapeAttr(barW.toFixed(2))}" height="${skipH}" rx="1.5"/>
      </g>`;
    }
    const totalH = Math.max(2, (duration / yMax) * plotH);
    const realH = real / Math.max(duration, 1e-9) * totalH;
    const simH = Math.max(0, totalH - realH);
    let shapes = '';
    if (realH > 0.05) {
      shapes += `<rect class="devtrace-timeline-bar real provider-${providerSlug(entry.provider)}" x="${escapeAttr(x.toFixed(2))}" y="${escapeAttr((baseY - realH).toFixed(2))}" width="${escapeAttr(barW.toFixed(2))}" height="${escapeAttr(Math.max(0.8, realH).toFixed(2))}" rx="1.2"/>`;
    }
    if (simH > 0.05) {
      shapes += `<rect class="devtrace-timeline-bar sim" x="${escapeAttr(x.toFixed(2))}" y="${escapeAttr((baseY - totalH).toFixed(2))}" width="${escapeAttr(barW.toFixed(2))}" height="${escapeAttr(Math.max(0.8, simH).toFixed(2))}" rx="1.2"/>`;
    }
    if (duration === 0 && simulated === 0) {
      shapes += `<rect class="devtrace-timeline-bar real provider-${providerSlug(entry.provider)}" x="${escapeAttr(x.toFixed(2))}" y="${escapeAttr((baseY - 2).toFixed(2))}" width="${escapeAttr(barW.toFixed(2))}" height="2" rx="1"/>`;
    }
    return `<g class="devtrace-timeline-group provider-${providerSlug(entry.provider)} ${entry.ok ? '' : 'err'}" data-seq="${escapeAttr(seq)}" data-op="${escapeAttr(entry.op)}" data-reason="${escapeAttr(entry.reason || '')}">${caption}${shapes}</g>`;
  }).join('');

  const xLabels = axisPoints.map(point =>
    `<text class="devtrace-axis-label" x="${point.x.toFixed(2)}" y="${height - 7}" text-anchor="${point.anchor}">${escapeAttr(formatClock(point.at))}</text>`
  );

  return `<svg class="devtrace-timeline" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(t('devTrace.timelineTitle'))}">
    <defs>
      <pattern id="devtrace-sim-pattern" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="4" height="4" class="devtrace-sim-pattern-bg"/>
        <line x1="0" y1="0" x2="0" y2="4" class="devtrace-sim-pattern-line"/>
      </pattern>
    </defs>
    ${grid}
    ${bars}
    ${xLabels.join('')}
  </svg>`;
}

function timelineWindowOptions() {
  const options = TIMELINE_COUNT_OPTIONS.map(count =>
    `<option value="${count}"${timelineCount === count ? ' selected' : ''}>${escapeAttr(t('devTrace.windowLastCount', { count }))}</option>`
  );
  options.push(`<option value="all"${timelineCount === null ? ' selected' : ''}>${escapeAttr(t('devTrace.windowAll'))}</option>`);
  return options.join('');
}

function renderTimelineWindowControls() {
  return `<select class="devtrace-window-select" data-devtrace-window-select aria-label="${escapeAttr(t('devTrace.windowScopeLabel'))}">${timelineWindowOptions()}</select>`;
}

function renderLegend() {
  return `<div class="devtrace-legend">
    <span><i class="devtrace-swatch local"></i>${escapeAttr(t('devTrace.providerLocal'))}</span>
    <span><i class="devtrace-swatch ssh"></i>${escapeAttr(t('devTrace.providerSsh'))}</span>
    <span><i class="devtrace-swatch sim-provider"></i>${escapeAttr(t('devTrace.providerSimulatedSsh'))}</span>
    <span><i class="devtrace-swatch sim"></i>${escapeAttr(t('devTrace.legendSim'))}</span>
    <span><i class="devtrace-swatch err"></i>${escapeAttr(t('devTrace.kpiErrors'))}</span>
    <span><i class="devtrace-swatch skip"></i>${escapeAttr(t('devTrace.skipped'))}</span>
  </div>`;
}

function renderBreakdown(title, rows, emptyText = t('devTrace.empty')) {
  if (!rows.length) {
    return `<section class="devtrace-section devtrace-breakdown-section">
      <div class="devtrace-section-head"><span class="devtrace-section-title">${escapeAttr(title)}</span></div>
      <div class="devtrace-section-empty">${escapeAttr(emptyText)}</div>
    </section>`;
  }
  const durationTotal = rows.reduce((sum, row) => sum + row.durationMs, 0);
  const maxMetric = durationTotal > 0
    ? Math.max(...rows.map(row => row.durationMs), 1)
    : Math.max(...rows.map(row => row.count), 1);
  const items = rows.map((row) => {
    const metric = durationTotal > 0 ? row.durationMs : row.count;
    const width = Math.max(4, Math.min(100, Math.round((metric / maxMetric) * 100)));
    return `<div class="devtrace-bar-row" title="${escapeAttr(row.label)}">
      <span class="devtrace-bar-label">${escapeAttr(row.label)}</span>
      <span class="devtrace-bar-track"><span class="devtrace-bar-fill" style="width:${width}%"></span></span>
      <span class="devtrace-bar-meta">${escapeAttr(t('devTrace.barMeta', {
        count: row.count,
        total: row.durationMs,
        max: roundMs(row.maxDurationMs),
      }))}</span>
    </div>`;
  }).join('');
  return `<section class="devtrace-section devtrace-breakdown-section">
    <div class="devtrace-section-head"><span class="devtrace-section-title">${escapeAttr(title)}</span></div>
    <div class="devtrace-bars">${items}</div>
  </section>`;
}

function bindOverviewInteractions(pane) {
  pane.querySelector('[data-devtrace-filter="polling"]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    hidePolling = !hidePolling;
    if (lastSnapshot) renderSnapshot(lastSnapshot);
  });
  pane.querySelector('[data-devtrace-window-select]')?.addEventListener('change', (event) => {
    event.stopPropagation();
    const value = event.target.value;
    timelineCount = value === 'all' ? null : Number(value);
    if (lastSnapshot) renderSnapshot(lastSnapshot);
  });
  const timeline = pane.querySelector('.devtrace-timeline');
  if (!timeline) return;
  timeline.addEventListener('click', (event) => {
    const group = event.target.closest?.('.devtrace-timeline-group');
    const seq = group?.getAttribute('data-seq');
    if (!seq) return;
    const row = [...pane.querySelectorAll('.devtrace-row')]
      .find(item => item.getAttribute('data-seq') === seq);
    if (!row) return;
    pane.querySelectorAll('.devtrace-row.selected')
      .forEach(item => item.classList.remove('selected'));
    row.classList.add('selected');
    row.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  });
}

function clampPopoverLeft(position, size, viewport) {
  const extent = Math.max(0, viewport);
  const visible = Math.min(MIN_VISIBLE_WIDTH, size, extent);
  const min = visible - size;
  const max = Math.max(min, extent - visible);
  return Math.min(Math.max(position, min), max);
}

function clampPopoverTop(position, viewport) {
  const extent = Math.max(0, viewport);
  return Math.min(Math.max(position, 0), Math.max(0, extent - MIN_VISIBLE_HEIGHT));
}

function clampDevTracePopover() {
  const pop = document.getElementById('devtrace-popover');
  if (!pop || !isOpen() || pop.style.position !== 'fixed') return;
  const rect = pop.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  pop.style.left = `${clampPopoverLeft(rect.left, rect.width, window.innerWidth)}px`;
  pop.style.top = `${clampPopoverTop(rect.top, window.innerHeight)}px`;
}

function detachDevTracePopover(pop, rect) {
  pop.style.position = 'fixed';
  pop.style.left = `${rect.left}px`;
  pop.style.top = `${rect.top}px`;
  pop.style.right = 'auto';
  pop.style.bottom = 'auto';
  pop.style.margin = '0';
  pop.classList.add('detached');
}

function setupDevTraceDrag() {
  const pop = document.getElementById('devtrace-popover');
  const toolbar = pop?.querySelector('.devtrace-toolbar');
  if (!pop || !toolbar) return;

  let drag = null;
  toolbar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest?.('button')) return;
    const initialRect = pop.getBoundingClientRect();
    if (!initialRect.width || !initialRect.height) return;
    detachDevTracePopover(pop, initialRect);
    const rect = pop.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    pop.classList.add('dragging');
    try { toolbar.setPointerCapture?.(event.pointerId); } catch {}
    event.preventDefault();
  });
  toolbar.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const left = clampPopoverLeft(
      event.clientX - drag.offsetX,
      drag.width,
      window.innerWidth
    );
    const top = clampPopoverTop(event.clientY - drag.offsetY, window.innerHeight);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  });
  const endDrag = (event) => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    try { toolbar.releasePointerCapture?.(drag.pointerId); } catch {}
    drag = null;
    pop.classList.remove('dragging');
  };
  toolbar.addEventListener('pointerup', endDrag);
  toolbar.addEventListener('pointercancel', endDrag);

  pop.querySelectorAll('.devtrace-resize-handle[data-resize-dir]').forEach((handle) => {
    const dir = handle.getAttribute('data-resize-dir') || 'se';
    let resize = null;
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const initialRect = pop.getBoundingClientRect();
      if (!initialRect.width || !initialRect.height) return;
      detachDevTracePopover(pop, initialRect);
      const rect = pop.getBoundingClientRect();
      pop.classList.add('sized', 'resizing');
      pop.style.width = `${rect.width}px`;
      pop.style.height = `${rect.height}px`;
      resize = {
        pointerId: event.pointerId,
        dir,
        startX: event.clientX,
        startY: event.clientY,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
      try { handle.setPointerCapture?.(event.pointerId); } catch {}
      event.preventDefault();
      event.stopPropagation();
    });
    handle.addEventListener('pointermove', (event) => {
      if (!resize || event.pointerId !== resize.pointerId) return;
      const dx = event.clientX - resize.startX;
      const dy = event.clientY - resize.startY;
      const availableWidth = Math.max(160, window.innerWidth - VIEWPORT_MARGIN * 2);
      const availableHeight = Math.max(160, window.innerHeight - VIEWPORT_MARGIN * 2);
      const minWidth = Math.min(MIN_POPOVER_WIDTH, availableWidth);
      const minHeight = Math.min(MIN_POPOVER_HEIGHT, availableHeight);
      let width = resize.width;
      let height = resize.height;
      let left = resize.left;
      let top = resize.top;
      if (dir.includes('e')) width += dx;
      if (dir.includes('w')) width -= dx;
      if (dir.includes('s')) height += dy;
      if (dir.includes('n')) height -= dy;
      width = Math.min(availableWidth, Math.max(minWidth, width));
      height = Math.min(availableHeight, Math.max(minHeight, height));
      if (dir.includes('w')) left = resize.left + resize.width - width;
      if (dir.includes('n')) {
        const bottom = resize.top + resize.height;
        top = bottom - height;
        if (top < 0) {
          top = 0;
          height = Math.min(availableHeight, bottom);
        }
      }
      left = clampPopoverLeft(left, width, window.innerWidth);
      top = clampPopoverTop(top, window.innerHeight);
      pop.style.width = `${width}px`;
      pop.style.height = `${height}px`;
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    });
    const endResize = (event) => {
      if (!resize || (event.pointerId !== undefined && event.pointerId !== resize.pointerId)) return;
      try { handle.releasePointerCapture?.(resize.pointerId); } catch {}
      resize = null;
      pop.classList.remove('resizing');
    };
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  });

  window.addEventListener('resize', clampDevTracePopover);
}

function devSignatureOf(dev) {
  if (!dev) return '';
  return [
    dev.simulate_ssh ? 1 : 0,
    dev.simulated_ssh_latency_ms ?? 0,
    dev.local_lab_supported ? 1 : 0,
    dev.active_provider || '',
    dev.selected_environment || '',
    dev.active_local_provider || '',
    dev.workspace?.kind || '',
    dev.workspace?.watch || '',
    dev.script_deploy_mode || '',
    dev.tool_version_cache_ttl_ms ?? '',
    dev.find_poll_interval_ms ?? '',
    dev.trace_capacity ?? '',
  ].join('|');
}

function setDebugStatus(kind, text = '') {
  const el = document.getElementById('devtrace-debug-status');
  if (!el) return;
  if (debugStatusTimer) {
    clearTimeout(debugStatusTimer);
    debugStatusTimer = null;
  }
  el.textContent = text;
  el.dataset.state = kind || '';
  if (kind === 'saved') {
    debugStatusTimer = setTimeout(() => {
      if (el.textContent === text) {
        el.textContent = '';
        el.dataset.state = '';
      }
    }, 1800);
  }
}

function renderDebugSettings(dev, { force = false } = {}) {
  const host = document.getElementById('devtrace-debug');
  const body = document.getElementById('devtrace-debug-body');
  const current = document.getElementById('devtrace-debug-current');
  if (!host || !body || !dev) return;
  debugAvailable = true;
  devSnapshot = dev;
  const signature = devSignatureOf(dev);
  if (!force && signature === devSignature) return;
  devSignature = signature;
  host.hidden = false;

  const simOn = Boolean(dev.simulate_ssh);
  const localSupported = Boolean(dev.local_lab_supported);
  const latency = Math.max(0, Number(dev.simulated_ssh_latency_ms) || 0);
  const latencyMax = Math.max(1, Number(dev.latency_max_ms) || 5000);
  const scriptMode = dev.script_deploy_mode === 'session-cache' ? 'session-cache' : 'on-exec';
  const ttl = Math.max(0, Number(dev.tool_version_cache_ttl_ms) || 0);
  const poll = dev.find_poll_interval_ms == null ? '' : String(dev.find_poll_interval_ms);
  const cacheShort = scriptMode === 'session-cache'
    ? t('devTrace.debugScriptShortCache')
    : t('devTrace.debugScriptShortUpload');
  if (current) {
    current.textContent = t('devTrace.debugCurrent', {
      mode: simOn ? t('devTrace.providerSimulatedSsh') : t('devTrace.providerLocal'),
      provider: providerLabel(dev.active_provider),
      cache: cacheShort,
    });
  }

  const latencyPresetMatched = LATENCY_PRESETS.some(item => item.ms === latency);
  const latencyOptions = LATENCY_PRESETS.map(item => (
    `<option value="${escapeAttr(item.ms)}" ${item.ms === latency ? 'selected' : ''}>${escapeAttr(t(item.key))}</option>`
  )).join('') + (
    latencyPresetMatched
      ? ''
      : `<option value="custom" selected>${escapeAttr(t('devTrace.debugLatencyCustom'))}</option>`
  );

  const ttlKnown = TOOL_CACHE_OPTIONS.some(item => item.value === ttl);
  const ttlOptions = TOOL_CACHE_OPTIONS.map(item => {
    const label = item.key
      ? t(item.key)
      : t(item.isDefault ? 'devTrace.debugSecondsDefault' : 'devTrace.debugSeconds', { s: item.seconds });
    return `<option value="${escapeAttr(item.value)}" ${item.value === ttl ? 'selected' : ''}>${escapeAttr(label)}</option>`;
  }).join('') + (
    ttlKnown
      ? ''
      : `<option value="${escapeAttr(ttl)}" selected>${escapeAttr(t('devTrace.debugSecondsCustom', { s: Math.round(ttl / 1000 * 10) / 10 }))}</option>`
  );

  const pollKnown = POLL_OPTIONS.some(item => (
    item.value == null ? poll === '' : String(item.value) === poll
  ));
  const pollOptions = POLL_OPTIONS.map(item => {
    const label = item.key ? t(item.key) : t('devTrace.debugSeconds', { s: item.seconds });
    const value = item.value == null ? '' : String(item.value);
    return `<option value="${escapeAttr(value)}" ${value === poll ? 'selected' : ''}>${escapeAttr(label)}</option>`;
  }).join('') + (
    pollKnown || !poll
      ? ''
      : `<option value="${escapeAttr(poll)}" selected>${escapeAttr(t('devTrace.debugMilliseconds', { ms: poll }))}</option>`
  );

  body.innerHTML = `
    <label class="devtrace-debug-row">
      <span class="devtrace-debug-copy">
        <span class="devtrace-debug-label">${escapeAttr(t('devTrace.debugSimulateSsh'))}</span>
        <span class="devtrace-debug-hint">${escapeAttr(localSupported
          ? t('devTrace.debugSimulateSshHint')
          : t('devTrace.debugSimulateSshUnsupported'))}</span>
      </span>
      <input type="checkbox" data-dev-setting="simulate_ssh" ${simOn ? 'checked' : ''} ${localSupported ? '' : 'disabled'}>
    </label>
    <div class="devtrace-debug-row devtrace-debug-row-multi">
      <span class="devtrace-debug-copy">
        <span class="devtrace-debug-label">${escapeAttr(t('devTrace.debugLatency'))}</span>
        <span class="devtrace-debug-hint">${escapeAttr(t('devTrace.debugLatencyHint'))}</span>
      </span>
      <span class="devtrace-debug-controls">
        <select data-devtrace-latency-preset aria-label="${escapeAttr(t('devTrace.debugLatency'))}">
          ${latencyOptions}
        </select>
        <input type="number" data-dev-setting="simulated_ssh_latency_ms" min="0" max="${escapeAttr(latencyMax)}" step="10" value="${escapeAttr(latency)}" aria-label="${escapeAttr(t('devTrace.debugLatencyValue'))}">
        <span class="devtrace-debug-unit">ms</span>
      </span>
    </div>
    <label class="devtrace-debug-row">
      <span class="devtrace-debug-copy">
        <span class="devtrace-debug-label">${escapeAttr(t('devTrace.debugScriptCache'))}</span>
        <span class="devtrace-debug-hint">${escapeAttr(t('devTrace.debugScriptCacheHint'))}</span>
      </span>
      <select data-dev-setting="script_deploy_mode">
        <option value="on-exec" ${scriptMode === 'on-exec' ? 'selected' : ''}>${escapeAttr(t('devTrace.debugScriptOnExec'))}</option>
        <option value="session-cache" ${scriptMode === 'session-cache' ? 'selected' : ''}>${escapeAttr(t('devTrace.debugScriptSessionCache'))}</option>
      </select>
    </label>
    <label class="devtrace-debug-row">
      <span class="devtrace-debug-copy">
        <span class="devtrace-debug-label">${escapeAttr(t('devTrace.debugToolCache'))}</span>
        <span class="devtrace-debug-hint">${escapeAttr(t('devTrace.debugToolCacheHint'))}</span>
      </span>
      <select data-dev-setting="tool_version_cache_ttl_ms">
        ${ttlOptions}
      </select>
    </label>
    <label class="devtrace-debug-row">
      <span class="devtrace-debug-copy">
        <span class="devtrace-debug-label">${escapeAttr(t('devTrace.debugPoll'))}</span>
        <span class="devtrace-debug-hint">${escapeAttr(t('devTrace.debugPollHint'))}</span>
      </span>
      <select data-dev-setting="find_poll_interval_ms">
        ${pollOptions}
      </select>
    </label>
    <span class="devtrace-debug-foot">${escapeAttr(t('devTrace.debugTraceCapacity', {
      count: dev.trace_capacity ?? 400,
    }))}</span>
  `;
  clampDevTracePopover();
}

function applyDevSettings(dev) {
  if (!dev || devBusy) return;
  renderDebugSettings(dev);
}

async function saveDevSettings(patch) {
  if (!enabled || !debugAvailable || devBusy) return;
  devBusy = true;
  setDebugStatus('saving', t('devTrace.debugSaving'));
  try {
    const payload = { ...patch };
    const tutorialKey = currentTutorialKey();
    const step = currentStepObj();
    if (tutorialKey) payload.tutorial = tutorialKey;
    if (step?.id) payload.step = step.id;
    const result = await apiJson('/api/dev/settings', payload);
    devBusy = false;
    if (result?.dev) renderDebugSettings(result.dev, { force: true });
    if (result?.runtime_changed) {
      await applyDevRuntimeSwitch(result);
      await refreshDiagnosticsPane(currentTutorialKey(), { force: true }).catch(() => {});
    }
    setDebugStatus('saved', t('devTrace.debugSaved'));
  } catch (error) {
    devBusy = false;
    if (devSnapshot) renderDebugSettings(devSnapshot, { force: true });
    setDebugStatus('error', t('devTrace.debugFailed', { error: errorMessage(error) }));
  }
}

function setupDevTraceDebugEvents() {
  const body = document.getElementById('devtrace-debug-body');
  if (!body) return;
  body.addEventListener('change', (event) => {
    const target = event.target;
    if (!target?.getAttribute) return;
    if (target.hasAttribute('data-devtrace-latency-preset')) {
      if (target.value === 'custom') {
        body.querySelector('[data-dev-setting="simulated_ssh_latency_ms"]')?.focus();
        return;
      }
      const ms = Number(target.value);
      if (!Number.isFinite(ms)) return;
      const input = body.querySelector('[data-dev-setting="simulated_ssh_latency_ms"]');
      if (input) input.value = String(ms);
      saveDevSettings({ simulated_ssh_latency_ms: ms });
      return;
    }
    const key = target.getAttribute('data-dev-setting');
    if (!key) return;
    if (key === 'simulate_ssh') {
      saveDevSettings({ simulate_ssh: Boolean(target.checked) });
      return;
    }
    if (key === 'simulated_ssh_latency_ms') {
      const max = Number(target.max) || 5000;
      const value = Number(target.value);
      if (!Number.isFinite(value) || value < 0 || value > max || !Number.isInteger(value)) {
        if (devSnapshot) renderDebugSettings(devSnapshot, { force: true });
        setDebugStatus('error', t('devTrace.debugInvalidValue'));
        return;
      }
      saveDevSettings({ simulated_ssh_latency_ms: value });
      return;
    }
    if (key === 'script_deploy_mode') {
      saveDevSettings({ script_deploy_mode: target.value });
      return;
    }
    if (key === 'tool_version_cache_ttl_ms') {
      saveDevSettings({ tool_version_cache_ttl_ms: Number(target.value) });
      return;
    }
    if (key === 'find_poll_interval_ms') {
      saveDevSettings({
        find_poll_interval_ms: target.value === '' ? null : Number(target.value),
      });
    }
  });
  document.getElementById('devtrace-debug')?.addEventListener('toggle', clampDevTracePopover);
}

function snapshotSignature(data) {
  return [
    data?.seq,
    data?.entries?.length,
    data?.simulation?.enabled ? 1 : 0,
    data?.simulation?.delayMs ?? 0,
    data?.runtime?.provider || '',
    data?.runtime?.workspace?.kind || '',
    data?.runtime?.workspace?.watch || '',
  ].join('|');
}

function captureDetailScroll(pane) {
  const list = pane?.querySelector('.devtrace-list');
  if (!list) return null;
  const state = {
    anchorSeq: null,
    anchorOffset: 0,
    selectedSeq: pane.querySelector('.devtrace-row.selected')?.getAttribute('data-seq') || null,
  };
  if (list.scrollTop <= 0) return state;
  const listRect = list.getBoundingClientRect();
  const anchor = [...list.querySelectorAll('.devtrace-row')]
    .find(row => row.getBoundingClientRect().bottom > listRect.top + 0.5);
  if (!anchor) return state;
  state.anchorSeq = anchor.getAttribute('data-seq');
  state.anchorOffset = anchor.getBoundingClientRect().top - listRect.top;
  return state;
}

function restoreDetailScroll(pane, state) {
  if (!state) return;
  const list = pane?.querySelector('.devtrace-list');
  if (!list) return;
  if (state.selectedSeq) {
    [...list.querySelectorAll('.devtrace-row')]
      .find(row => row.getAttribute('data-seq') === state.selectedSeq)
      ?.classList.add('selected');
  }
  if (!state.anchorSeq) {
    list.scrollTop = 0;
    return;
  }
  const anchor = [...list.querySelectorAll('.devtrace-row')]
    .find(row => row.getAttribute('data-seq') === state.anchorSeq);
  if (!anchor) return;
  const delta = (
    anchor.getBoundingClientRect().top - list.getBoundingClientRect().top
  ) - state.anchorOffset;
  list.scrollTop = Math.max(0, list.scrollTop + delta);
}

function renderSnapshot(data) {
  lastSnapshot = data;
  lastSignature = snapshotSignature(data);
  const pane = document.getElementById('pane-devtrace');
  const summary = document.getElementById('devtrace-summary');
  if (!pane) return;
  const detailScroll = captureDetailScroll(pane);
  const allEntries = data?.entries || [];
  const hiddenPolling = hidePolling ? allEntries.filter(isPollingEntry).length : 0;
  const entries = hidePolling ? allEntries.filter(entry => !isPollingEntry(entry)) : allEntries;
  const totalDuration = entries.reduce((sum, entry) => sum + (Number(entry.durationMs) || 0), 0);
  const totalSimulated = entries.reduce((sum, entry) => sum + (Number(entry.simulatedMs) || 0), 0);
  const filterChip = hiddenPolling > 0
    ? `<span class="devtrace-chip warn">${escapeAttr(t('devTrace.pollingFiltered', { count: hiddenPolling }))}</span>`
    : '';
  const sim = data?.simulation?.enabled
    ? `<span class="devtrace-chip sim">${escapeAttr(t('devTrace.simulation', { ms: data.simulation.delayMs }))}</span>`
    : '';
  const workspace = data?.runtime?.workspace;
  const wsChip = workspace?.kind
    ? `<span class="devtrace-chip">${escapeAttr(t('devTrace.workspace', {
      kind: workspace.kind,
      watch: workspace.watch || '—',
    }))}</span>`
    : '';
  if (summary) {
    summary.innerHTML = `
      <span class="devtrace-chip">${escapeAttr(t('devTrace.summary', {
        count: entries.length,
        duration: roundMs(totalDuration),
        simulated: roundMs(totalSimulated),
      }))}</span>
      ${sim}${filterChip}${wsChip}
    `;
  }
  const filtering = hidePolling && allEntries.length > 0 && entries.length === 0;
  const emptyText = filtering ? t('devTrace.filterEmpty') : t('devTrace.empty');
  const filterButton = `<button type="button" class="devtrace-filter-btn ${hidePolling ? 'active' : ''}" data-devtrace-filter="polling" aria-pressed="${hidePolling ? 'true' : 'false'}" title="${escapeAttr(t('devTrace.filterPollingHint'))}">${escapeAttr(t('devTrace.filterPolling'))}</button>`;
  const totalBytes = entries.reduce((sum, entry) => sum + (Number(entry.bytes) || 0), 0);
  const skippedCount = entries.filter(entry => entry.skipped).length;
  const errorCount = entries.filter(entry => !entry.ok).length;
  const kpis = [
    { label: t('devTrace.kpiCalls'), value: String(entries.length), cls: '' },
    { label: t('devTrace.kpiDuration'), value: formatMs(totalDuration), cls: '' },
    {
      label: t('devTrace.kpiSimulated'),
      value: formatMs(totalSimulated),
      cls: totalSimulated > 0 ? 'warn' : '',
    },
    { label: t('devTrace.kpiBytes'), value: formatBytes(totalBytes), cls: '' },
    {
      label: t('devTrace.kpiSkipped'),
      value: String(skippedCount),
      cls: skippedCount > 0 ? 'warn' : '',
    },
    {
      label: t('devTrace.kpiErrors'),
      value: String(errorCount),
      cls: errorCount > 0 ? 'err' : '',
    },
  ].map(item => `<div class="devtrace-kpi ${item.cls}">
      <span class="devtrace-kpi-label">${escapeAttr(item.label)}</span>
      <b class="devtrace-kpi-value">${escapeAttr(item.value)}</b>
    </div>`).join('');

  const rows = entries.slice().reverse().map((entry) => {
    const simTag = entry.simulatedMs > 0
      ? `<span class="devtrace-sim-tag">+${escapeAttr(entry.simulatedMs)}ms</span>`
      : '';
    return `<div class="devtrace-row ${entry.ok ? '' : 'err'} ${entry.skipped ? 'skip' : ''}" data-seq="${escapeAttr(entry.seq)}">
      <span class="devtrace-time">${escapeAttr(formatClock(entry.at))}</span>
      <span class="devtrace-seq">#${escapeAttr(entry.seq)}</span>
      <span class="devtrace-provider ${providerClass(entry.provider)}">${escapeAttr(providerLabel(entry.provider))}</span>
      <span class="devtrace-op">${escapeAttr(entry.op)}</span>
      <span class="devtrace-dur">${escapeAttr(entry.durationMs)}ms${simTag}</span>
      <span class="devtrace-reason" title="${escapeAttr(entry.reason || '')}">${escapeAttr(entry.reason || '')}</span>
      <div class="devtrace-detail">${escapeAttr(entry.detail || '')}${entry.error ? ` · ${escapeAttr(entry.error)}` : ''}${entry.skipped ? ` · ${escapeAttr(t('devTrace.skipped'))}` : ''}</div>
    </div>`;
  }).join('');
  const opRows = summarizeEntries(entries, 'op');
  const reasonRows = summarizeEntries(entries, 'reason');
  const timelineBody = renderTimeline(entries);
  const emptyBox = `<div class="devtrace-section-empty">${escapeAttr(emptyText)}</div>`;
  pane.innerHTML = `<div class="devtrace-overview">
    <div class="devtrace-kpis">${kpis}</div>
    <section class="devtrace-section devtrace-timeline-section">
      <div class="devtrace-section-head">
        <span class="devtrace-section-title">${escapeAttr(t('devTrace.timelineTitle'))}</span>
        <span class="devtrace-section-tools">
          ${renderTimelineWindowControls()}
          ${filterButton}
          <span class="devtrace-section-hint">${escapeAttr(t('devTrace.timelineHint'))}</span>
        </span>
      </div>
      ${timelineBody}
      ${renderLegend()}
    </section>
    <div class="devtrace-breakdown">
      ${renderBreakdown(t('devTrace.byOpTitle'), opRows, emptyText)}
      ${renderBreakdown(t('devTrace.byReasonTitle'), reasonRows, emptyText)}
    </div>
    <section class="devtrace-section devtrace-detail-section">
      <div class="devtrace-section-head">
        <span class="devtrace-section-title">${escapeAttr(t('devTrace.detailTitle'))}</span>
        <span class="devtrace-section-hint">${escapeAttr(t('devTrace.detailHint'))}</span>
      </div>
      <div class="devtrace-list">${rows || emptyBox}</div>
    </section>
  </div>`;
  restoreDetailScroll(pane, detailScroll);
  bindOverviewInteractions(pane);
  clampDevTracePopover();
}

export function refreshDevTrace({ force = false } = {}) {
  if (!enabled) return Promise.resolve();
  if (fetching && !force) return Promise.resolve();
  fetching = true;
  return apiGet(`/api/dev/trace?limit=${DEVTRACE_LIMIT}`)
    .then((data) => {
      if (!data?.enabled) return;
      applyDevSettings(data.dev);
      if (snapshotSignature(data) !== lastSignature) {
        renderSnapshot(data);
      } else {
        lastSnapshot = data;
      }
    })
    .catch(() => {})
    .finally(() => { fetching = false; });
}

export function renderDevTracePane() {
  if (!enabled) return;
  applyDevSettings(lastSnapshot?.dev);
  if (lastSnapshot) renderSnapshot(lastSnapshot);
  clampDevTracePopover();
  refreshDevTrace({ force: true });
}

export async function initDevTrace() {
  if (initialized) return;
  initialized = true;
  try {
    const data = await apiGet('/api/dev/trace?limit=1');
    if (!data?.enabled) return;
    enabled = true;
    lastSnapshot = data;
    setupDevTraceDrag();
    setupDevTraceDebugEvents();
    applyDevSettings(data.dev);
    const menu = document.getElementById('devtrace-menu');
    if (menu) menu.hidden = false;
    document.getElementById('devtrace-refresh-btn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      refreshDevTrace({ force: true });
    });
    document.getElementById('devtrace-clear-btn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      apiJson('/api/dev/trace/clear', {})
        .then((result) => {
          if (result?.enabled) {
            applyDevSettings(result.dev);
            renderSnapshot(result);
          }
        })
        .catch(() => {});
    });
    timer = setInterval(() => {
      if (!enabled || !isOpen() || document.hidden) return;
      refreshDevTrace();
    }, 800);
  } catch {
    // Development trace disabled (production default).
  }
}

export function stopDevTrace() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
