/**
 * Generic modal dialogs — replaces browser confirm()/prompt().
 *
 * Reuses the overlay dialog visual language (overlay + centered card + icon +
 * title + body + actions, pop-in animation) via the shared `.app-dialog` class.
 * confirmDialog() → Promise<boolean>, promptDialog() → Promise<string|null>.
 * Esc / overlay-click = cancel; Enter = confirm (prompt).
 */
import { t } from './messages.js';

let activeOverlay = null;
let activeEscape = null;

function close() {
  if (activeEscape) {
    document.removeEventListener('keydown', activeEscape);
    activeEscape = null;
  }
  if (activeOverlay) {
    activeOverlay.remove();
    activeOverlay = null;
  }
}

function buildDialog({ title, body, danger }) {
  const overlay = document.createElement('div');
  overlay.className = 'picker-overlay';
  overlay.style.display = 'block';

  const dialog = document.createElement('div');
  dialog.className = 'app-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');

  const content = document.createElement('div');
  content.className = 'dialog-body';
  if (body) {
    const p = document.createElement('p');
    p.textContent = body;
    content.appendChild(p);
  }
  dialog.appendChild(content);

  const foot = document.createElement('div');
  foot.className = 'dialog-foot';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'dialog-title';
  const icon = document.createElement('div');
  icon.className = 'dialog-icon' + (danger ? ' revoke' : '');
  icon.innerHTML = danger
    ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
    : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
  const h = document.createElement('h3');
  h.textContent = title;
  titleWrap.append(icon, h);
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  foot.append(titleWrap, actions);
  dialog.appendChild(foot);

  overlay.appendChild(dialog);
  return { overlay, dialog, content, actions };
}

function mount(overlay, onCancel) {
  activeOverlay = overlay;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) { close(); onCancel(); }
  });
  activeEscape = (e) => {
    if (e.key === 'Escape') { close(); onCancel(); }
  };
  document.addEventListener('keydown', activeEscape);
}

function openConfirm({ title, body, confirmText, cancelText, danger = false }, checkbox = null) {
  return new Promise((resolve) => {
    if (activeOverlay) { resolve({ confirmed: false, checked: false }); return; }
    const { overlay, content, actions } = buildDialog({ title, body, danger });

    let input = null;
    if (checkbox) {
      const label = document.createElement('label');
      label.className = 'dialog-checkbox';
      input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(checkbox.checked);
      const text = document.createElement('span');
      text.textContent = checkbox.label;
      label.append(input, text);
      content.appendChild(label);
    }

    let settled = false;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      const checked = Boolean(input?.checked);
      close();
      resolve({ confirmed, checked });
    };
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = cancelText || t('dialog.cancel');
    cancelBtn.onclick = () => finish(false);
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.textContent = confirmText || t('dialog.confirm');
    confirmBtn.className = danger ? 'danger' : 'primary';
    confirmBtn.onclick = () => finish(true);
    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);

    mount(overlay, () => finish(false));
    confirmBtn.focus();
  });
}

/**
 * confirmDialog({ title, body, confirmText, cancelText, danger }) → Promise<boolean>
 */
export async function confirmDialog(opts) {
  const { confirmed } = await openConfirm(opts);
  return confirmed;
}

/**
 * confirmDialogWithCheckbox({ ..., checkboxLabel, checkboxChecked }) -> Promise<{ confirmed, checked }>
 */
export function confirmDialogWithCheckbox({
  checkboxLabel,
  checkboxChecked = false,
  ...opts
}) {
  return openConfirm(opts, { label: checkboxLabel, checked: checkboxChecked });
}

/**
 * promptDialog({ title, body, placeholder, defaultValue, confirmText }) → Promise<string|null>
 */
export function promptDialog({ title, body, placeholder, defaultValue, confirmText }) {
  return new Promise((resolve) => {
    if (activeOverlay) { resolve(null); return; }
    const { overlay, content, actions } = buildDialog({ title, body, danger: false });

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'dialog-input';
    input.placeholder = placeholder || '';
    if (defaultValue != null) input.value = defaultValue;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const v = input.value; close(); resolve(v); }
      if (e.key === 'Escape') { close(); resolve(null); }
    });
    content.appendChild(input);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = t('dialog.cancel');
    cancelBtn.onclick = () => { close(); resolve(null); };
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.textContent = confirmText || t('dialog.confirm');
    confirmBtn.className = 'primary';
    confirmBtn.onclick = () => { const v = input.value; close(); resolve(v); };
    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);

    mount(overlay, () => resolve(null));
    input.focus();
    input.select();
  });
}
