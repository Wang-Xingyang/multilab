import { t } from '../messages.js';
import { computeStepStatuses, stepDotSlots } from '../progress.js';

const RAIL_WINDOW = 5;
const railTimers = new WeakMap();
let lastCurrentIndex = -1;
let onSelectStepRef = null;

function railKeyFor(tutorial) {
  const steps = tutorial?.steps || [];
  return `${tutorial?.source_key || tutorial?.id || ''}:${steps.map(step => step.id || '').join('|')}`;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function cancelRailAnimation(host) {
  const timer = railTimers.get(host);
  if (timer) clearTimeout(timer);
  railTimers.delete(host);
  delete host.dataset.railAnimating;
}

function scrollRailTo(host, left, { smooth = false } = {}) {
  cancelRailAnimation(host);
  if (!smooth || prefersReducedMotion() || typeof host.scrollTo !== 'function') {
    host.scrollLeft = left;
    return;
  }
  host.dataset.railAnimating = '1';
  host.scrollTo({ left, behavior: 'smooth' });
  railTimers.set(host, setTimeout(() => {
    delete host.dataset.railAnimating;
    railTimers.delete(host);
  }, 600));
}

function slotPitch(track) {
  const slot = track.querySelector('.step-dot-slot');
  if (!slot) return 0;
  const gap = parseFloat(getComputedStyle(track).columnGap || '0') || 0;
  return slot.getBoundingClientRect().width + gap;
}

function maxRailStart(host) {
  const track = host.querySelector('.step-dots-track');
  if (!track) return 0;
  const slots = track.querySelectorAll('.step-dot-slot').length;
  return Math.max(0, slots - RAIL_WINDOW);
}

function snapRail(host) {
  if (host.classList.contains('dragging')) return;
  const track = host.querySelector('.step-dots-track');
  if (!track || host.scrollWidth <= host.clientWidth) return;
  const pitch = slotPitch(track);
  if (!pitch) return;
  const start = Math.max(0, Math.min(maxRailStart(host), Math.round(host.scrollLeft / pitch)));
  scrollRailTo(host, start * pitch, { smooth: true });
}

function centerRailOnCurrent(host, { smooth = false } = {}) {
  const track = host.querySelector('.step-dots-track');
  const currentSlot = host.querySelector('.step-dot.current')?.closest('.step-dot-slot');
  if (!track || !currentSlot) return;
  const slots = Array.from(track.querySelectorAll('.step-dot-slot'));
  const slotIndex = slots.indexOf(currentSlot);
  if (slotIndex < 0) return;
  const start = Math.max(0, Math.min(maxRailStart(host), slotIndex - Math.floor(RAIL_WINDOW / 2)));
  scrollRailTo(host, start * slotPitch(track), { smooth });
}

function updateCurrentMarker(track, slots, currentStepIndex, status = 'todo') {
  const marker = track.querySelector('.step-dots-current');
  if (!marker) return;
  const position = slots.indexOf(currentStepIndex);
  const slot = track.querySelectorAll('.step-dot-slot')[position];
  if (!slot) {
    marker.style.display = 'none';
    return;
  }
  marker.style.display = '';
  const currentStatus = status || 'todo';
  marker.className = `step-dots-current ${currentStatus}${currentStatus === 'done' ? ' complete' : ''}`;
  if (!marker.offsetWidth) return;
  const left = slot.offsetLeft + (slot.offsetWidth - marker.offsetWidth) / 2;
  marker.style.transform = `translate(${left}px, -50%)`;
}

function ensureRailInteractions(host) {
  if (host.dataset.railReady === '1') return;
  host.dataset.railReady = '1';
  let snapTimer = null;
  const scheduleSnap = () => {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => snapRail(host), 140);
  };

  host.addEventListener('scrollend', () => {
    if (host.dataset.railAnimating === '1') cancelRailAnimation(host);
  });

  host.addEventListener('scroll', () => {
    if (host.classList.contains('dragging') || host.dataset.railAnimating === '1') return;
    scheduleSnap();
  });

  host.addEventListener('wheel', (event) => {
    if (host.scrollWidth <= host.clientWidth) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    cancelRailAnimation(host);
    host.scrollLeft += delta;
    scheduleSnap();
  }, { passive: false });

  let drag = null;
  let suppressClick = false;
  host.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || host.scrollWidth <= host.clientWidth) return;
    cancelRailAnimation(host);
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: host.scrollLeft,
      moved: false,
    };
  });
  host.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) > 4) {
      drag.moved = true;
      host.classList.add('dragging');
      host.setPointerCapture?.(event.pointerId);
    }
    if (drag.moved) host.scrollLeft = drag.startScrollLeft - dx;
  });
  const finishDrag = (event) => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    const moved = drag.moved;
    drag = null;
    host.classList.remove('dragging');
    if (moved) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      snapRail(host);
    }
  };
  host.addEventListener('pointerup', finishDrag);
  host.addEventListener('pointercancel', finishDrag);
  host.addEventListener('click', (event) => {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick = false;
  }, true);
}

function renderStepDots(host, tutorial, progress, currentStepIndex, onSelectStep) {
  if (!host) return;
  ensureRailInteractions(host);
  onSelectStepRef = onSelectStep;
  const total = tutorial.steps.length;
  const slots = total < RAIL_WINDOW
    ? stepDotSlots(total, currentStepIndex, RAIL_WINDOW).slots
    : Array.from({ length: total }, (_, index) => index);
  const statuses = computeStepStatuses(tutorial, progress, currentStepIndex);
  const railKey = railKeyFor(tutorial);
  let track = host.querySelector('.step-dots-track');
  const structureChanged = !track || track.dataset.railKey !== railKey;
  const currentChanged = currentStepIndex !== lastCurrentIndex;

  if (structureChanged) {
    track = document.createElement('div');
    track.className = 'step-dots-track';
    track.dataset.railKey = railKey;
    for (const index of slots) {
      const slot = document.createElement('span');
      slot.className = 'step-dot-slot';
      if (index !== null) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'step-dot';
        btn.dataset.stepIndex = String(index);
        btn.addEventListener('click', () => {
          const nextIndex = Number(btn.dataset.stepIndex);
          if (nextIndex === lastCurrentIndex) return;
          onSelectStepRef?.(nextIndex);
        });
        slot.append(btn);
      }
      track.append(slot);
    }
    const marker = document.createElement('span');
    marker.className = 'step-dots-current';
    marker.setAttribute('aria-hidden', 'true');
    track.append(marker);
    host.replaceChildren(track);
  }

  const slotEls = track.querySelectorAll('.step-dot-slot');
  for (let position = 0; position < slots.length; position++) {
    const index = slots[position];
    if (index === null) continue;
    const btn = slotEls[position]?.firstElementChild;
    if (!btn) continue;
    const item = tutorial.steps[index];
    const statusInfo = statuses[index];
    const status = statusInfo?.status || 'todo';
    const done = status === 'done';
    const current = index === currentStepIndex;
    btn.classList.toggle('complete', done);
    for (const name of ['done', 'doing', 'blocked', 'visited', 'todo']) {
      btn.classList.toggle(name, status === name);
    }
    btn.classList.toggle('current', current);
    btn.dataset.status = status;
    const itemTitle = item.title || item.id || '';
    btn.title = t('tutorial.dotStatus', {
      n: index + 1,
      status: t(statusInfo?.labelKey || 'progress.statusTodo'),
      title: itemTitle,
    });
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-current', current ? 'step' : 'false');
  }

  updateCurrentMarker(track, slots, currentStepIndex, statuses[currentStepIndex]?.status || 'todo');
  host.classList.toggle('no-overflow', !(total > RAIL_WINDOW));
  if (structureChanged) {
    if (total > RAIL_WINDOW) centerRailOnCurrent(host);
    else scrollRailTo(host, 0);
  } else if (currentChanged && total > RAIL_WINDOW) {
    centerRailOnCurrent(host, { smooth: true });
  }
  lastCurrentIndex = currentStepIndex;
}

export function renderProgressStrip(tutorial, progress, { currentStepIndex = 0, onSelectStep = null } = {}) {
  const label = document.getElementById('step-now');
  const prev = document.getElementById('prev-step');
  const next = document.getElementById('next-step');
  const dots = document.getElementById('step-dots');
  const total = tutorial?.steps?.length || 0;
  if (!total) {
    if (label) label.textContent = '';
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    if (dots) {
      cancelRailAnimation(dots);
      dots.replaceChildren();
    }
    lastCurrentIndex = -1;
    onSelectStepRef = null;
    return;
  }
  const step = tutorial.steps[currentStepIndex];
  const title = step?.title || step?.id || '';
  if (label) {
    label.replaceChildren();
    const n = document.createElement('b');
    n.textContent = `${currentStepIndex + 1} / ${total}`;
    const name = document.createElement('span');
    name.className = 'step-now-title';
    name.textContent = title;
    label.append(n, name);
    label.title = `${currentStepIndex + 1} / ${total} · ${title}`;
  }
  if (prev) prev.disabled = currentStepIndex <= 0;
  if (next) next.disabled = currentStepIndex >= total - 1;
  renderStepDots(dots, tutorial, progress, currentStepIndex, onSelectStep);
}
