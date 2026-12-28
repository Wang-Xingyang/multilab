/**
 * Frontend copy catalogs and locale handling.
 * Use t('group.key', { name: 'x' }) so UI strings stay out of feature modules.
 * Static HTML uses data-i18n / data-i18n-title / data-i18n-aria / data-i18n-placeholder + applyStaticCopy().
 * Locale is stored in localStorage (multilab-locale) and defaults to navigator.language.
 */
import zhCatalog from './locales/zh-Hans.js';
import enCatalog from './locales/en.js';

export const LOCALE_STORAGE_KEY = 'multilab-locale';
export const SUPPORTED_LOCALES = [
  { id: 'zh-Hans', label: '简体中文' },
  { id: 'en', label: 'English' },
];

const catalogs = { 'zh-Hans': zhCatalog, en: enCatalog };

export function normalizeLocale(value) {
  const raw = String(value || '').replace(/_/g, '-').toLowerCase();
  if (raw === 'zh-hans' || raw.startsWith('zh-hans-')) return 'zh-Hans';
  // Traditional Chinese (zh-Hant / zh-TW / zh-HK / zh-MO) will map to zh-Hant
  // once a Traditional catalog exists; fall back to Simplified until then.
  if (raw === 'zh' || raw.startsWith('zh-')) return 'zh-Hans';
  if (raw === 'en' || raw.startsWith('en-')) return 'en';
  return null;
}

function readStoredLocale() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function detectLocale() {
  const stored = readStoredLocale();
  if (stored) return stored;
  // Non-browser imports (unit tests) keep the original zh catalog.
  if (typeof window === 'undefined') return 'zh-Hans';
  const nav = typeof navigator !== 'undefined' ? navigator.language : '';
  return normalizeLocale(nav) || 'en';
}

let currentLocale = detectLocale();

export function localeDocumentLang(locale = currentLocale) {
  return catalogs[locale] ? locale : 'en';
}

function syncDocumentLang() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = localeDocumentLang();
  }
}

syncDocumentLang();

export function getLocale() {
  return currentLocale;
}

export function setLocale(locale) {
  const next = normalizeLocale(locale);
  if (!next) return currentLocale;
  if (next !== currentLocale) {
    currentLocale = next;
    missingCopyKeys.clear();
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  } catch {
    // Storage unavailable: locale still applies for this page in memory.
  }
  syncDocumentLang();
  return currentLocale;
}

const DEV_COPY_STORAGE_KEY = 'multilab-dev-copy-mode';
const DEV_COPY_MODES = ['normal', 'pseudo', 'long-140', 'long-180', 'long-250'];
const LONG_COPY_SCALES = {
  'long-140': 1.4,
  'long-180': 1.8,
  'long-250': 2.5,
};
const LONG_COPY_FILLER = ' lorem ipsum dolor sit amet consectetur';

function readDevCopyMode() {
  try {
    const raw = typeof sessionStorage === 'undefined'
      ? null
      : sessionStorage.getItem(DEV_COPY_STORAGE_KEY);
    return DEV_COPY_MODES.includes(raw) ? raw : 'normal';
  } catch {
    return 'normal';
  }
}

let devCopyMode = readDevCopyMode();
const missingCopyKeys = new Set();

function visualLength(value) {
  let length = 0;
  for (const ch of value) length += ch.codePointAt(0) > 0x2e80 ? 2 : 1;
  return length;
}

/**
 * Development-only copy decoration used to test pseudo-localization and long
 * translations without waiting for the real locale catalogs. Pure and safe to
 * call directly from tests.
 */
export function decorateDevCopy(value, mode = devCopyMode) {
  const text = String(value ?? '');
  if (!text || !mode || mode === 'normal') return text;
  if (mode === 'pseudo') return `[!! ${text} !!]`;
  const scale = LONG_COPY_SCALES[mode];
  if (!scale) return text;
  const target = Math.max(visualLength(text) + 4, Math.ceil(visualLength(text) * scale));
  let result = text;
  let index = 0;
  while (visualLength(result) < target) {
    result += LONG_COPY_FILLER[index % LONG_COPY_FILLER.length];
    index += 1;
  }
  return result;
}

export function getDevCopyMode() {
  return devCopyMode;
}

export function setDevCopyMode(mode) {
  const next = DEV_COPY_MODES.includes(mode) ? mode : 'normal';
  devCopyMode = next;
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (next === 'normal') sessionStorage.removeItem(DEV_COPY_STORAGE_KEY);
    else sessionStorage.setItem(DEV_COPY_STORAGE_KEY, next);
  } catch {
    // Storage unavailable (private mode / unit tests): mode still applies for this page.
  }
}

export function getMissingCopyKeys() {
  return [...missingCopyKeys];
}

function rawLookupMessage(path, locale = currentLocale) {
  const catalog = catalogs[locale] || catalogs['zh-Hans'];
  const value = path.split('.').reduce((acc, key) => (
    acc && typeof acc === 'object' ? acc[key] : undefined
  ), catalog);
  return typeof value === 'string' ? value : undefined;
}

export function lookupMessage(path) {
  const value = rawLookupMessage(path);
  return value === undefined ? undefined : decorateDevCopy(value);
}

export function formatMessage(value, vars = {}) {
  return value.replace(/\{(\w+)\}/g, (_, key) => (
    vars[key] == null ? '' : String(vars[key])
  ));
}

export function t(path, vars = {}) {
  const value = rawLookupMessage(path);
  if (value === undefined) {
    missingCopyKeys.add(path);
    console.warn(`[messages] missing key: ${path}`);
    return path;
  }
  return decorateDevCopy(formatMessage(value, vars));
}

/** Fill static HTML marked with data-i18n / data-i18n-title / data-i18n-aria / data-i18n-placeholder. */
export function applyStaticCopy(root = document) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = localeDocumentLang();
  }
  root.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll('[data-i18n-title]').forEach(el => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.title = t(key);
  });
  root.querySelectorAll('[data-i18n-aria]').forEach(el => {
    const key = el.getAttribute('data-i18n-aria');
    if (key) el.setAttribute('aria-label', t(key));
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key));
  });
}

export function getCatalog(locale = currentLocale) {
  const id = normalizeLocale(locale) || 'zh-Hans';
  return catalogs[id] || catalogs['zh-Hans'];
}

export function getCatalogs() {
  return { ...catalogs };
}
