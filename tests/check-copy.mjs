import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getCatalogs } from '../client/js/messages.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectKeys(obj, prefix = '') {
  const keys = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') keys.push(full);
    else if (value && typeof value === 'object') keys.push(...collectKeys(value, full));
  }
  return keys;
}

function resolveKey(catalog, key) {
  return key.split('.').reduce(
    (acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined),
    catalog
  );
}

function placeholdersOf(value) {
  return [...String(value).matchAll(/\{(\w+)\}/g)]
    .map(match => match[1])
    .sort()
    .join(',');
}

const catalogs = getCatalogs();
const localeIds = Object.keys(catalogs);
const baseLocale = 'zh-Hans';
const catalog = catalogs[baseLocale];
const catalogKeys = collectKeys(catalog);
const catalogKeySet = new Set(catalogKeys);

const files = [
  'client/index.html',
  ...fs.readdirSync(path.join(ROOT, 'client/js'))
    .filter(name => name.endsWith('.js'))
    .map(name => `client/js/${name}`),
  ...fs.readdirSync(path.join(ROOT, 'client/js/views'))
    .filter(name => name.endsWith('.js'))
    .map(name => `client/js/views/${name}`),
  ...fs.readdirSync(path.join(ROOT, 'client/js/state'))
    .filter(name => name.endsWith('.js'))
    .map(name => `client/js/state/${name}`),
];

const sources = files.map(rel => ({
  rel,
  text: fs.readFileSync(path.join(ROOT, rel), 'utf8'),
}));

const errors = [];

for (const localeId of localeIds) {
  const localeCatalog = catalogs[localeId];
  const keys = collectKeys(localeCatalog);
  const keySet = new Set(keys);
  for (const key of catalogKeys) {
    if (!keySet.has(key)) errors.push(`${localeId}: missing key "${key}"`);
  }
  for (const key of keys) {
    if (!catalogKeySet.has(key)) {
      errors.push(`${localeId}: extra key "${key}"`);
      continue;
    }
    const value = resolveKey(localeCatalog, key);
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${localeId}: empty value for "${key}"`);
      continue;
    }
    if (localeId !== baseLocale) {
      const expected = placeholdersOf(resolveKey(catalog, key));
      const actual = placeholdersOf(value);
      if (expected !== actual) {
        errors.push(`${localeId}: placeholder mismatch for "${key}" (expected [${expected}], got [${actual}])`);
      }
    }
  }
}

for (const { rel, text } of sources) {
  if (rel === 'client/js/messages.js') continue;
  for (const match of text.matchAll(/data-i18n(?:-title|-aria|-placeholder)?="([^"]+)"/g)) {
    const key = match[1];
    if (!catalogKeySet.has(key)) errors.push(`${rel}: missing data-i18n key "${key}"`);
  }
  for (const match of text.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) {
    const key = match[1];
    if (!catalogKeySet.has(key)) errors.push(`${rel}: missing t() key "${key}"`);
  }
}

const dynamicPrefixes = ['errors.', 'ws.status.'];
const usedText = sources.map(s => s.text).join('\n');
for (const key of catalogKeys) {
  if (dynamicPrefixes.some(prefix => key.startsWith(prefix))) continue;
  if (!usedText.includes(key)) errors.push(`messages.js: unused key "${key}"`);
}

if (errors.length) {
  console.error(`Copy check failed with ${errors.length} issue(s):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`Copy check passed: ${catalogKeys.length} keys × ${localeIds.length} locales, ${files.length} source files.`);
