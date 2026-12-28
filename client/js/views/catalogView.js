import { t } from '../messages.js';

function makeCatalogRow(tu, currentKey, { managing = false, selectedKeys = null } = {}) {
  const key = tu.source_key || tu.id;
  const imported = tu.source_type === 'installed';
  const selectable = managing && imported;
  const selected = selectable && Boolean(selectedKeys?.has(key));
  const row = document.createElement('div');
  row.className = 'tutorial-picker-item'
    + (key === currentKey ? ' is-current' : '')
    + (managing ? (imported ? ' is-managing' : ' is-unmanageable') : '')
    + (selected ? ' is-selected' : '');
  row.dataset.action = managing ? (imported ? 'select-row' : 'noop') : 'open';
  row.dataset.key = key;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', key === currentKey ? 'true' : 'false');
  if (managing && !imported) {
    row.setAttribute('aria-disabled', 'true');
    row.title = t('package.devNotDeletable');
  }
  row.tabIndex = 0;

  if (selectable) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'tutorial-picker-check';
    box.dataset.action = 'select';
    box.dataset.key = key;
    box.checked = selected;
    box.setAttribute('aria-label', t('package.selectOne', { title: tu.title || tu.package_id || key }));
    row.appendChild(box);
  }

  const text = document.createElement('div');
  text.className = 'tutorial-picker-item-text';
  const title = document.createElement('div');
  title.className = 'tutorial-picker-item-title';
  title.textContent = tu.title || tu.package_id || key;
  const meta = document.createElement('div');
  meta.className = 'tutorial-picker-item-meta';
  const parts = [
    tu.language,
    tu.steps != null ? `${tu.steps} ${t('tutorial.stepsSuffix')}` : null,
  ].filter(Boolean);
  meta.textContent = parts.join(' · ');
  text.append(title, meta);
  row.appendChild(text);

  if (key === currentKey) {
    const check = document.createElement('span');
    check.className = 'tutorial-picker-item-check';
    check.setAttribute('aria-hidden', 'true');
    check.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    row.appendChild(check);
  }

  return row;
}

function appendCatalogGroup(list, label, items, currentKey, opts) {
  if (!items.length) return;
  const head = document.createElement('div');
  head.className = 'tutorial-picker-group';
  head.textContent = label;
  list.appendChild(head);
  for (const tu of items) list.appendChild(makeCatalogRow(tu, currentKey, opts));
}

export function renderCatalogRows(list, tutorials, { currentKey, groupLabels, managing = false, selectedKeys = null } = {}) {
  list.replaceChildren();
  const dev = tutorials.filter(tu => tu.source_type !== 'installed');
  const imported = tutorials.filter(tu => tu.source_type === 'installed');
  const opts = { managing, selectedKeys };
  if (dev.length && imported.length) {
    appendCatalogGroup(list, groupLabels.dev, dev, currentKey, opts);
    appendCatalogGroup(list, groupLabels.imported, imported, currentKey, opts);
  } else {
    for (const tu of tutorials) list.appendChild(makeCatalogRow(tu, currentKey, opts));
  }
}
