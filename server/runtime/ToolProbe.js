/**
 * Shared runtime tool version probing rules.
 *
 * Providers differ in how they execute commands (local spawn vs remote shell),
 * but candidate arguments, version extraction and success semantics live here.
 * Toolchains with non-default flags can declare candidates in TOOL_PROBE_RULES.
 */

export const DEFAULT_TOOL_PROBE_CANDIDATES = Object.freeze([
  Object.freeze(['--version']),
  Object.freeze(['-V']),
  Object.freeze(['-v']),
]);

export const TOOL_PROBE_RULES = Object.freeze({
  go: Object.freeze({ candidates: Object.freeze([Object.freeze(['version'])]) }),
  ocaml: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  java: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  javac: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  kotlinc: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  scalac: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  ffmpeg: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  ffprobe: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  vsim: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  vivado: Object.freeze({ candidates: Object.freeze([Object.freeze(['-version'])]) }),
  ghc: Object.freeze({ candidates: Object.freeze([Object.freeze(['--numeric-version'])]) }),
  perl: Object.freeze({
    candidates: Object.freeze([Object.freeze(['-v'])]),
    extract: text => {
      const match = String(text || '').match(/\(v(\d+(?:\.\d+)+)\)/);
      return match ? match[1] : null;
    },
  }),
});

const DEFAULT_VERSION_PATTERN = /[0-9]+(?:\.[0-9]+){0,3}/;

function normalizeCandidates(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return DEFAULT_TOOL_PROBE_CANDIDATES.map(args => [...args]);
  }
  return candidates
    .map(args => (Array.isArray(args) ? args : [args]))
    .filter(args => args.length > 0)
    .map(args => args.map(String));
}

function normalizePattern(pattern) {
  if (!(pattern instanceof RegExp)) return new RegExp(DEFAULT_VERSION_PATTERN.source);
  return new RegExp(pattern.source, pattern.flags.replace(/g/g, ''));
}

export function resolveToolProbe(name, rules = TOOL_PROBE_RULES) {
  const key = String(name || '').trim();
  const override = rules && Object.prototype.hasOwnProperty.call(rules, key)
    ? rules[key] || {}
    : {};
  return {
    name: key,
    candidates: normalizeCandidates(override.candidates),
    versionPattern: normalizePattern(override.versionPattern),
    extract: typeof override.extract === 'function' ? override.extract : null,
  };
}

export function extractToolVersion(text, rule = null) {
  const resolved = rule?.versionPattern ? rule : resolveToolProbe(rule?.name);
  const pattern = resolved.versionPattern;
  const match = String(text || '').match(pattern);
  return match ? match[0] : null;
}

export function toolVersionFromResult(result, rule) {
  if (!result || result.exitCode !== 0) return null;
  const text = `${result.stdout || ''}\n${result.stderr || ''}`;
  const extracted = rule.extract
    ? rule.extract(text, rule)
    : extractToolVersion(text, rule);
  return extracted || true;
}

export async function probeToolVersion(name, { runCandidate, rules = TOOL_PROBE_RULES } = {}) {
  if (typeof runCandidate !== 'function') {
    throw new TypeError('probeToolVersion requires runCandidate');
  }
  const rule = resolveToolProbe(name, rules);
  for (const args of rule.candidates) {
    const result = await runCandidate(args, rule).catch(() => null);
    const value = toolVersionFromResult(result, rule);
    if (value !== null) return value;
  }
  return null;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Shell-side equivalent of probeToolVersion for a single remote round trip. */
export function buildShellToolProbeScript(rule) {
  const resolved = rule?.candidates ? rule : resolveToolProbe(rule?.name);
  const bin = shellQuote(resolved.name);
  const lines = [
    `if ! command -v ${bin} >/dev/null 2>&1; then exit 127; fi`,
  ];
  for (const args of resolved.candidates) {
    const command = [bin, ...args.map(shellQuote)].join(' ');
    lines.push(
      `out=$(${command} 2>&1); code=$?`,
      'if [ "$code" -eq 0 ]; then',
      "  printf '%s\\n' \"$out\"",
      '  exit 0',
      'fi',
    );
  }
  lines.push('exit 127');
  return lines.join('\n');
}
