const DEFAULT_PROBE_COMMANDS = Object.freeze({ bash: null });
export const PACKAGE_MANAGERS = Object.freeze(['python', 'npm']);
const PYTHON_PACKAGE_RE = /^(?=.{1,214}$)[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const NPM_PACKAGE_RE = /^(?=.{1,214}$)(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isValidPackageName(manager, name) {
  const value = String(name || '').trim();
  if (!value || value.includes('..')) return false;
  if (manager === 'python') return PYTHON_PACKAGE_RE.test(value);
  if (manager === 'npm') return NPM_PACKAGE_RE.test(value);
  return false;
}

export function normalizeRequirementCommands(requirements) {
  const commands = requirements?.commands;
  if (!commands || typeof commands !== 'object' || Array.isArray(commands)) {
    return { ...DEFAULT_PROBE_COMMANDS };
  }
  const entries = Object.entries(commands)
    .filter(([name]) => typeof name === 'string' && name.trim());
  if (!entries.length) return { ...DEFAULT_PROBE_COMMANDS };
  return Object.fromEntries(entries.map(([name, requirement]) => [
    name.trim(),
    typeof requirement === 'string' && requirement.trim() ? requirement.trim() : null,
  ]));
}

export function requiredCommandNames(requirements) {
  return Object.keys(normalizeRequirementCommands(requirements));
}

function versionParts(value) {
  const match = String(value || '').match(/\d+(?:\.\d+)*/);
  return match ? match[0].split('.').map(Number) : null;
}

function compareParts(a, b) {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left !== right) return left - right;
  }
  return 0;
}

export function satisfiesCommandRequirement(version, requirement) {
  if (version === null || version === undefined || version === false || version === '') return false;
  if (version === true || !requirement) return true;
  const match = String(requirement).trim().match(/^(>=|<=|==|=|>|<)?\s*(.+)$/);
  if (!match) return true;
  const op = match[1] || '>=';
  const expected = versionParts(match[2]);
  const actual = versionParts(version);
  if (!expected || !actual) return true;
  const cmp = compareParts(actual, expected);
  if (op === '>=') return cmp >= 0;
  if (op === '<=') return cmp <= 0;
  if (op === '>') return cmp > 0;
  if (op === '<') return cmp < 0;
  return cmp === 0;
}

export function evaluateCommandChecks(versions = {}, requirements = {}) {
  const normalized = normalizeRequirementCommands(requirements);
  return Object.entries(normalized).map(([name, requirement]) => {
    const raw = versions?.[name];
    const found = raw !== null && raw !== undefined && raw !== false && raw !== '';
    return {
      name,
      version: typeof raw === 'string' ? raw : '',
      found,
      requirement,
      satisfied: found && satisfiesCommandRequirement(raw, requirement),
    };
  });
}

export function normalizePackageRequirements(requirements) {
  const packages = requirements?.packages;
  if (!packages || typeof packages !== 'object' || Array.isArray(packages)) return [];
  const entries = [];
  for (const manager of PACKAGE_MANAGERS) {
    const declared = packages[manager];
    if (!declared || typeof declared !== 'object' || Array.isArray(declared)) continue;
    for (const [rawName, rawRequirement] of Object.entries(declared)) {
      const name = typeof rawName === 'string' ? rawName.trim() : '';
      if (!isValidPackageName(manager, name)) continue;
      entries.push({
        key: `${manager}:${name}`,
        manager,
        name,
        requirement: typeof rawRequirement === 'string' && rawRequirement.trim()
          ? rawRequirement.trim()
          : null,
      });
    }
  }
  return entries;
}

export function requiredPackageKeys(requirements) {
  return normalizePackageRequirements(requirements).map(entry => entry.key);
}

export function evaluatePackageChecks(versions = {}, requirements = {}) {
  return normalizePackageRequirements(requirements).map(entry => {
    const raw = versions?.[entry.key];
    const found = raw !== null && raw !== undefined && raw !== false && raw !== '';
    return {
      key: entry.key,
      manager: entry.manager,
      name: entry.name,
      version: typeof raw === 'string' ? raw : '',
      found,
      requirement: entry.requirement,
      satisfied: found && satisfiesCommandRequirement(raw, entry.requirement),
    };
  });
}
