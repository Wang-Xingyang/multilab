import { isValidPackageName } from './RuntimeRequirements.js';

export const PYTHON_PACKAGE_PROBE_SCRIPT = [
  'import importlib.metadata as metadata',
  'import sys',
  'try:',
  '    print(metadata.version(sys.argv[1]))',
  'except metadata.PackageNotFoundError:',
  '    sys.exit(1)',
  'except Exception:',
  '    sys.exit(2)',
].join('\n');

export const NPM_PACKAGE_PROBE_SCRIPT = [
  'const fs = require("fs");',
  'const path = require("path");',
  'try {',
  '  const file = path.join(process.argv[1], process.argv[2], "package.json");',
  '  const data = JSON.parse(fs.readFileSync(file, "utf8"));',
  '  if (typeof data.version !== "string" || !data.version.trim()) process.exit(2);',
  '  process.stdout.write(data.version.trim());',
  '} catch {',
  '  process.exit(1);',
  '}',
].join('\n');

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildShellPackageProbeScript(entry) {
  const manager = entry?.manager;
  const name = String(entry?.name || '').trim();
  if (!isValidPackageName(manager, name)) return null;
  if (manager === 'python') {
    return [
      'if ! command -v python3 >/dev/null 2>&1; then exit 127; fi',
      `python3 -c ${shellQuote(PYTHON_PACKAGE_PROBE_SCRIPT)} ${shellQuote(name)}`,
    ].join('\n');
  }
  if (manager === 'npm') {
    return [
      'if ! command -v npm >/dev/null 2>&1; then exit 127; fi',
      'if ! command -v node >/dev/null 2>&1; then exit 127; fi',
      'root=$(npm root -g 2>/dev/null) || exit 1',
      '[ -n "$root" ] || exit 1',
      `node -e ${shellQuote(NPM_PACKAGE_PROBE_SCRIPT)} "$root" ${shellQuote(name)}`,
    ].join('\n');
  }
  return null;
}

export function packageVersionFromResult(result) {
  if (!result || result.exitCode !== 0) return null;
  const line = String(result.stdout || '')
    .split(/\r?\n/)
    .map(item => item.trim())
    .find(Boolean);
  return line || null;
}

export async function probePackageVersions(entries = [], { runScript } = {}) {
  if (typeof runScript !== 'function') {
    throw new TypeError('probePackageVersions requires runScript');
  }
  const results = await Promise.all(entries.map(async entry => {
    const script = buildShellPackageProbeScript(entry);
    if (!script) return [entry.key, null];
    const result = await runScript(script, entry).catch(() => null);
    const version = packageVersionFromResult(result);
    return [entry.key, version === null ? null : version];
  }));
  return Object.fromEntries(results);
}
