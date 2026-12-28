import { t } from '../messages.js';
import { fileTabIcon, tabCloseIcon } from '../tab-icons.js';

let suppressTabClickUntil = 0;

export function renderFileTabsView(container, {
  files,
  activeIndex,
  modified,
  onSelect,
  onClose,
  onReorder,
}) {
  if (!container) return;
  container.querySelectorAll('.tab, .tab-drop-indicator').forEach(el => el.remove());
  container.classList.remove('is-reordering');
  const fragment = document.createDocumentFragment();

  let drag = null;

  function dropTargetFor(clientX) {
    const tabs = [...container.querySelectorAll('.tab')];
    const remaining = tabs.filter(el => el !== drag.tab);
    let before = null;
    for (const candidate of remaining) {
      const rect = candidate.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        before = candidate;
        break;
      }
    }
    const toIndex = before ? remaining.indexOf(before) : remaining.length;
    let centerX = 0;
    if (before) {
      centerX = before.getBoundingClientRect().left - 1;
    } else if (remaining.length) {
      centerX = remaining[remaining.length - 1].getBoundingClientRect().right + 1;
    }
    return { toIndex, centerX };
  }

  function updateIndicator(clientX) {
    if (!drag) return;
    const target = dropTargetFor(clientX);
    drag.toIndex = target.toIndex;
    if (!drag.indicator) return;
    const containerRect = container.getBoundingClientRect();
    const left = target.centerX - containerRect.left + container.scrollLeft - 1.5;
    drag.indicator.style.left = `${left}px`;
  }

  function finishDrag(event) {
    if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    const current = drag;
    if (current.moved && event?.type === 'pointerup') {
      updateIndicator(event.clientX);
    }
    drag = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', finishDrag);
    window.removeEventListener('pointercancel', finishDrag);
    try {
      current.tab.releasePointerCapture?.(current.pointerId);
    } catch { /* ignore */ }
    current.tab.classList.remove('dragging');
    current.indicator?.remove();
    container.classList.remove('is-reordering');
    if (current.moved) {
      suppressTabClickUntil = performance.now() + 350;
      if (current.toIndex >= 0 && current.toIndex !== current.fromIndex) {
        onReorder?.(current.fromIndex, current.toIndex);
      }
    }
  }

  function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < 4) return;
      drag.moved = true;
      drag.tab.classList.add('dragging');
      container.classList.add('is-reordering');
      const indicator = document.createElement('span');
      indicator.className = 'tab-drop-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      drag.indicator = indicator;
      updateIndicator(event.clientX);
      container.appendChild(indicator);
      indicator.getBoundingClientRect();
      indicator.classList.add('visible');
      try {
        drag.tab.setPointerCapture?.(event.pointerId);
      } catch { /* ignore */ }
    }
    if (event.cancelable) event.preventDefault();
    updateIndicator(event.clientX);
  }

  files.forEach((file, index) => {
    const tab = document.createElement('div');
    const active = index === activeIndex;
    tab.className = 'tab' + (active ? ' active' : '');
    tab.dataset.fileName = file.name || '';
    tab.appendChild(fileTabIcon(file.name));
    const name = document.createElement('span');
    name.textContent = file.name || t('files.untitled');
    tab.appendChild(name);
    if (modified[index]) {
      const dot = document.createElement('span');
      dot.className = 'tab-modified';
      dot.textContent = '●';
      tab.appendChild(dot);
    }
    const close = document.createElement('span');
    close.className = 'tab-close';
    close.title = t('files.closeTab');
    close.appendChild(tabCloseIcon());
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      onClose(index);
    });
    tab.appendChild(close);
    tab.addEventListener('click', (event) => {
      if (event.target.closest('.tab-close')) return;
      if (performance.now() < suppressTabClickUntil) return;
      onSelect(index);
    });
    if (onReorder && files.length > 1) {
      tab.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || event.target.closest('.tab-close')) return;
        if (drag) return;
        drag = {
          pointerId: event.pointerId,
          tab,
          fromIndex: index,
          startX: event.clientX,
          moved: false,
          toIndex: index,
          indicator: null,
        };
        window.addEventListener('pointermove', onPointerMove, { passive: false });
        window.addEventListener('pointerup', finishDrag);
        window.addEventListener('pointercancel', finishDrag);
      });
    }
    fragment.appendChild(tab);
  });
  const treeBtn = document.getElementById('tab-show-tree-btn');
  if (treeBtn && treeBtn.parentElement === container) {
    container.insertBefore(fragment, treeBtn);
  } else {
    container.appendChild(fragment);
  }
}
