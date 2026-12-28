/**
 * Brand menu actions: language selection and the "About" dialog.
 */
import { getLocale, setLocale } from './messages.js';

let overlay = null;
let closeBtn = null;
let lastFocused = null;

function isOpen() {
  return Boolean(overlay && !overlay.hidden);
}

function openAbout() {
  if (!overlay) return;
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  overlay.hidden = false;
  closeBtn?.focus();
}

function closeAbout() {
  if (!isOpen()) return;
  overlay.hidden = true;
  const fallback = document.getElementById('brand-btn');
  const visible = lastFocused
    && lastFocused.isConnected
    && lastFocused.getClientRects().length > 0;
  (visible ? lastFocused : fallback)?.focus();
  lastFocused = null;
}

function setupLanguageSelect() {
  const select = document.getElementById('lang-select');
  if (!select) return;
  select.value = getLocale();
  select.addEventListener('change', () => {
    if (!select.value || select.value === getLocale()) return;
    setLocale(select.value);
    window.location.reload();
  });
}

export function initAboutDialog() {
  overlay = document.getElementById('about-overlay');
  closeBtn = document.getElementById('about-close-btn');
  setupLanguageSelect();
  if (!overlay) return;
  document.getElementById('about-open-btn')?.addEventListener('click', openAbout);
  closeBtn?.addEventListener('click', closeAbout);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeAbout();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    closeAbout();
  }, true);
}
