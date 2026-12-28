/**
 * Panel topology model: a slicing tree over panel kinds.
 *
 * The tree records topology only (which panel is split from which, left/right
 * or top/bottom, and nesting). Actual proportions are kept separately as
 * per-split ratios controlled by dragging splitters on the real layout.
 *
 * Canonical one-line syntax:
 *   (tutorial | ((editor | preview) - terminal))
 *     |  vertical cut (left | right)
 *     -  horizontal cut (top - bottom)
 */

export const PANEL_KINDS = {
  tutorial: {
    panelType: 'tutorial',
    labelKey: 'panelToggle.tutorial',
    order: 0,
  },
  editor: {
    panelType: 'editor',
    labelKey: 'panelToggle.editor',
    order: 1,
  },
  preview: {
    panelType: 'web-preview',
    labelKey: 'panelToggle.preview',
    order: 2,
  },
  terminal: {
    panelType: 'terminal',
    labelKey: 'panelToggle.terminal',
    order: 3,
  },
  notebook: {
    panelType: 'notebook',
    labelKey: 'panelToggle.notebook',
    order: 4,
  },
};

export const PANEL_KIND_ORDER = Object.keys(PANEL_KINDS)
  .sort((a, b) => PANEL_KINDS[a].order - PANEL_KINDS[b].order);

export const MIN_SPLIT_RATIO = 0.12;
export const MAX_SPLIT_RATIO = 0.88;
export const TOGGLE_MAP_WIDTH = 78;
export const TOGGLE_MAP_HEIGHT = 28;
export const TOGGLE_MAP_INSET = 2;

const PANEL_ICONS = {
  tutorial: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v16h5.5a2.5 2.5 0 0 1 2.5 2.5z"/>',
  editor: '<path d="M8 7l-5 5 5 5"/><path d="M16 7l5 5-5 5"/><path d="M13.5 4l-3 16"/>',
  preview: '<path d="M1.5 12s3.8-7 10.5-7 10.5 7 10.5 7-3.8 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/>',
  terminal: '<path d="M4 6l5 6-5 6"/><path d="M12 18h8"/>',
  notebook: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v18"/><path d="M13 8h3"/><path d="M13 12h3"/>',
};

export function panelIconSvg(kind) {
  const body = PANEL_ICONS[kind] || '<rect x="4" y="4" width="16" height="16" rx="2"/>';
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

function sortedKinds(kinds) {
  const set = new Set((kinds || []).filter(kind => PANEL_KINDS[kind]));
  return PANEL_KIND_ORDER.filter(kind => set.has(kind));
}

function isLeaf(node) {
  return Boolean(node && typeof node.kind === 'string');
}

function isLeafOf(node, kind) {
  return Boolean(node && node.kind === kind);
}

function cloneTree(node) {
  if (!node) return null;
  if (node.kind) return { kind: node.kind };
  return { dir: node.dir, a: cloneTree(node.a), b: cloneTree(node.b) };
}

function stripPaths(node) {
  return cloneTree(node);
}

export function parseTopology(text) {
  if (typeof text !== 'string') return null;
  const source = text.trim();
  if (!source || source.length > 2000) return null;
  let index = 0;

  const skipWs = () => {
    while (index < source.length && /\s/.test(source[index])) index += 1;
  };

  function parseExpr() {
    skipWs();
    if (source[index] === '(') {
      index += 1;
      const a = parseExpr();
      if (!a) return null;
      skipWs();
      const op = source[index];
      if (op !== '|' && op !== '-') return null;
      index += 1;
      const b = parseExpr();
      if (!b) return null;
      skipWs();
      if (source[index] !== ')') return null;
      index += 1;
      return { dir: op === '|' ? 'v' : 'h', a, b };
    }
    const start = index;
    while (index < source.length && /[a-z0-9_]/.test(source[index])) index += 1;
    if (index === start) return null;
    return { kind: source.slice(start, index) };
  }

  const tree = parseExpr();
  if (!tree) return null;
  skipWs();
  if (index !== source.length) return null;
  return tree;
}

export function formatTopology(tree) {
  if (!tree) return '';
  if (tree.kind) return tree.kind;
  const separator = tree.dir === 'h' ? '-' : '|';
  return `(${formatTopology(tree.a)} ${separator} ${formatTopology(tree.b)})`;
}

function cleanValidTree(node, seen) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  if (typeof node.kind === 'string') {
    if (node.dir) return null;
    if (!PANEL_KINDS[node.kind] || seen.has(node.kind)) return null;
    seen.add(node.kind);
    return { kind: node.kind };
  }
  if (node.dir !== 'v' && node.dir !== 'h') return null;
  if (!node.a || !node.b) return null;
  const a = cleanValidTree(node.a, seen);
  if (!a) return null;
  const b = cleanValidTree(node.b, seen);
  if (!b) return null;
  return { dir: node.dir, a, b };
}

/** Validate a tree/expression; when availableKinds is given, leaves must match it exactly. */
export function validateTopology(input, availableKinds = null) {
  let source = input;
  if (typeof input === 'string') {
    source = parseTopology(input);
    if (!source) return null;
  }
  const seen = new Set();
  const clean = cleanValidTree(source, seen);
  if (!clean) return null;
  if (availableKinds == null) return clean;
  const kinds = sortedKinds(availableKinds);
  if (seen.size !== kinds.length) return null;
  for (const kind of kinds) {
    if (!seen.has(kind)) return null;
  }
  return clean;
}

export function topologyKinds(tree) {
  const kinds = new Set();
  (function walk(node) {
    if (!node) return;
    if (node.kind) {
      kinds.add(node.kind);
      return;
    }
    walk(node.a);
    walk(node.b);
  })(tree);
  return PANEL_KIND_ORDER.filter(kind => kinds.has(kind));
}

function topologyHasKind(tree, kind) {
  if (!tree) return false;
  if (tree.kind) return tree.kind === kind;
  return topologyHasKind(tree.a, kind) || topologyHasKind(tree.b, kind);
}

function containsKind(tree, kind) {
  return topologyHasKind(tree, kind);
}

function defaultSplitRatio(node) {
  if (node.dir === 'v') {
    if (isLeafOf(node.a, 'tutorial')) return 0.42;
    if (isLeafOf(node.b, 'tutorial')) return 0.58;
    if (isLeafOf(node.a, 'editor') && isLeafOf(node.b, 'preview')) return 0.58;
    if (isLeafOf(node.a, 'preview') && isLeafOf(node.b, 'editor')) return 0.42;
    return 0.5;
  }
  if (isLeaf(node.a) && isLeaf(node.b)) return 0.5;
  const aTerminal = containsKind(node.a, 'terminal');
  const bTerminal = containsKind(node.b, 'terminal');
  if (bTerminal && !aTerminal) return 0.55;
  if (aTerminal && !bTerminal) return 0.45;
  return 0.5;
}

export function clampSplitRatio(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, value));
}

export function defaultSplitSizes(tree) {
  const sizes = {};
  (function walk(node, path) {
    if (!node || node.kind) return;
    sizes[path] = defaultSplitRatio(node);
    walk(node.a, `${path}l`);
    walk(node.b, `${path}r`);
  })(tree, '0');
  return sizes;
}

/** Equal-half ratios for every split (topology editor previews). */
export function equalSplitSizes(tree) {
  const sizes = {};
  (function walk(node, path) {
    if (!node || node.kind) return;
    const nodePath = node.path || path;
    sizes[nodePath] = 0.5;
    walk(node.a, `${nodePath}l`);
    walk(node.b, `${nodePath}r`);
  })(tree, '0');
  return sizes;
}

function leafCount(node) {
  if (!node) return 0;
  if (node.kind) return 1;
  return leafCount(node.a) + leafCount(node.b);
}

/** Ratios that give every leaf an equal share of the container area. */
export function equalAreaSplitSizes(tree) {
  const sizes = {};
  (function walk(node, path) {
    if (!node || node.kind) return;
    const nodePath = node.path || path;
    const aLeaves = leafCount(node.a);
    const bLeaves = leafCount(node.b);
    const total = aLeaves + bLeaves;
    sizes[nodePath] = total > 0 ? clampSplitRatio(aLeaves / total) : 0.5;
    walk(node.a, `${nodePath}l`);
    walk(node.b, `${nodePath}r`);
  })(tree, '0');
  return sizes;
}

function collectSplitPaths(tree) {
  const paths = [];
  (function walk(node, path) {
    if (!node || node.kind) return;
    const nodePath = node.path || path;
    paths.push(nodePath);
    walk(node.a, `${nodePath}l`);
    walk(node.b, `${nodePath}r`);
  })(tree, '0');
  return paths;
}

function buildToggleSides(tree, splitIndexByPath) {
  const sides = [];
  function walk(node, path, widthDeps, heightDeps) {
    if (!node) return;
    if (node.kind) {
      sides.push({ dimension: 'w', deps: widthDeps });
      sides.push({ dimension: 'h', deps: heightDeps });
      return;
    }
    const nodePath = node.path || path;
    const index = splitIndexByPath.get(nodePath);
    if (node.dir === 'v') {
      walk(node.a, `${nodePath}l`, [...widthDeps, { index, isA: true }], heightDeps);
      walk(node.b, `${nodePath}r`, [...widthDeps, { index, isA: false }], heightDeps);
    } else {
      walk(node.a, `${nodePath}l`, widthDeps, [...heightDeps, { index, isA: true }]);
      walk(node.b, `${nodePath}r`, widthDeps, [...heightDeps, { index, isA: false }]);
    }
  }
  walk(tree, '0', [], []);
  return sides;
}

function toggleSideValues(sides, values, width, height, inset) {
  const result = new Array(sides.length);
  for (let i = 0; i < sides.length; i += 1) {
    const side = sides[i];
    let scale = 1;
    for (const dep of side.deps) {
      const value = values[dep.index];
      scale *= dep.isA ? value : 1 - value;
    }
    result[i] = (side.dimension === 'w' ? width : height) * scale - inset;
  }
  return result;
}

function softminWithGradient(sides, sideValues, values, beta, inset) {
  const logs = new Array(sideValues.length);
  let minLog = Infinity;
  for (let i = 0; i < sideValues.length; i += 1) {
    const value = sideValues[i] > 1e-9 ? sideValues[i] : 1e-9;
    const log = Math.log(value);
    logs[i] = log;
    if (log < minLog) minLog = log;
  }
  const weights = new Array(sideValues.length);
  let sumExp = 0;
  for (let i = 0; i < logs.length; i += 1) {
    const weight = Math.exp(-beta * (logs[i] - minLog));
    weights[i] = weight;
    sumExp += weight;
  }
  const objective = minLog - Math.log(sumExp) / beta;
  const gradient = new Array(values.length).fill(0);
  for (let i = 0; i < sides.length; i += 1) {
    const sideValue = sideValues[i];
    if (sideValue <= 0) continue;
    const weight = weights[i] / sumExp;
    const factor = (sideValue + inset) / sideValue;
    for (const dep of sides[i].deps) {
      if (dep.isA) gradient[dep.index] += weight * factor / values[dep.index];
      else gradient[dep.index] -= weight * factor / (1 - values[dep.index]);
    }
  }
  return { objective, gradient };
}

const TOGGLE_OPT_BETAS = [4, 16, 64, 256, 1024, 4096, 16384];
const TOGGLE_OPT_ITERATIONS = 160;

/**
 * Split ratios that maximize the smallest rendered toggle edge
 * (`min(width, height)` of every block) for a fixed topology. The problem is
 * convex (each rendered side is log-concave in the ratios), so annealed
 * projected gradient ascent on the soft-min converges to the global optimum.
 */
export function maxMinSideSplitSizes(tree, options = {}) {
  if (!tree || tree.kind) return {};
  const width = Number.isFinite(options.width) ? options.width : TOGGLE_MAP_WIDTH;
  const height = Number.isFinite(options.height) ? options.height : TOGGLE_MAP_HEIGHT;
  const inset = Number.isFinite(options.inset) ? options.inset : TOGGLE_MAP_INSET;
  const paths = collectSplitPaths(tree);
  if (!paths.length) return {};
  const splitIndexByPath = new Map(paths.map((path, index) => [path, index]));
  const sides = buildToggleSides(tree, splitIndexByPath);
  const equalArea = equalAreaSplitSizes(tree);
  let values = paths.map(path => equalArea[path] ?? 0.5);
  const minSide = list => Math.min(...toggleSideValues(sides, list, width, height, inset));
  if (!(minSide(values) > 0)) values = paths.map(() => 0.5);
  if (!(minSide(values) > 0)) {
    return Object.fromEntries(paths.map((path, index) => [path, values[index]]));
  }
  for (const beta of TOGGLE_OPT_BETAS) {
    for (let iteration = 0; iteration < TOGGLE_OPT_ITERATIONS; iteration += 1) {
      const sideValues = toggleSideValues(sides, values, width, height, inset);
      const { objective, gradient } = softminWithGradient(sides, sideValues, values, beta, inset);
      let step = 0.5;
      let improved = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const candidate = values.map((value, index) => (
          clampSplitRatio(value + step * gradient[index]) ?? value
        ));
        if (candidate.every((value, index) => value === values[index])) break;
        const candidateSides = toggleSideValues(sides, candidate, width, height, inset);
        if (Math.min(...candidateSides) <= 0) {
          step *= 0.5;
          continue;
        }
        const candidateObjective = softminWithGradient(sides, candidateSides, candidate, beta, inset).objective;
        if (candidateObjective > objective + 1e-13) {
          values = candidate;
          improved = true;
          break;
        }
        step *= 0.5;
      }
      if (!improved) break;
    }
  }
  return Object.fromEntries(paths.map((path, index) => [path, values[index]]));
}

/** Keep saved ratios for current split paths, filling new paths with defaults. */
export function normalizeSplitSizes(tree, raw = {}) {
  const sizes = defaultSplitSizes(tree);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return sizes;
  for (const path of Object.keys(sizes)) {
    if (typeof raw[path] !== 'number') continue;
    const clamped = clampSplitRatio(raw[path]);
    if (clamped != null) sizes[path] = clamped;
  }
  return sizes;
}

/** Default slicing tree for the panel kinds a tutorial declares. */
export function defaultTopology(kinds = []) {
  const available = sortedKinds(kinds);
  if (!available.length) return null;
  const full = parseTopology('(tutorial | ((editor | preview) - terminal))');
  let tree = pruneTopology(full, available);
  for (const kind of available) {
    if (!tree || !topologyHasKind(tree, kind)) {
      tree = tree ? { dir: 'v', a: tree, b: { kind } } : { kind };
    }
  }
  return cloneTree(tree);
}

/**
 * Derive the active slicing tree by removing inactive leaves and collapsing
 * splits whose other side is empty. Retained splits keep their full-tree path
 * so splitter ratios can be looked up consistently across visibility states.
 */
export function pruneTopology(tree, activeKinds = []) {
  if (!tree) return null;
  const active = new Set(activeKinds);
  function walk(node, path) {
    if (!node) return null;
    if (node.kind) return active.has(node.kind) ? { kind: node.kind } : null;
    const nodePath = node.path || path;
    const a = walk(node.a, `${nodePath}l`);
    const b = walk(node.b, `${nodePath}r`);
    if (a && b) return { dir: node.dir, a, b, path: nodePath };
    return a || b;
  }
  return walk(tree, '0');
}

function removeLeaf(tree, kind) {
  if (!tree || !topologyHasKind(tree, kind)) return null;
  function walk(node) {
    if (node.kind) return node.kind === kind ? null : { kind: node.kind };
    const a = walk(node.a);
    const b = walk(node.b);
    if (!a) return b;
    if (!b) return a;
    return { dir: node.dir, a, b };
  }
  return walk(tree);
}

function replaceLeaf(tree, targetKind, replacement) {
  if (!tree || !topologyHasKind(tree, targetKind)) return null;
  function walk(node) {
    if (node.kind) {
      return node.kind === targetKind ? cloneTree(replacement) : { kind: node.kind };
    }
    return { dir: node.dir, a: walk(node.a), b: walk(node.b) };
  }
  return walk(tree);
}

/**
 * Move a panel leaf to an edge:
 * - targetKind == null docks it to the root/whole canvas edge
 * - targetKind given docks it to that panel's edge (replacing that leaf with a split)
 */
export function dockPanel(tree, kind, targetKind, side) {
  if (!tree || !topologyHasKind(tree, kind)) return null;
  if (!['left', 'right', 'top', 'bottom'].includes(side)) return null;
  if (targetKind === kind) return null;
  const base = removeLeaf(tree, kind);
  const leaf = { kind };
  if (!base) {
    return targetKind == null ? leaf : null;
  }
  if (targetKind == null) {
    if (side === 'left') return { dir: 'v', a: leaf, b: base };
    if (side === 'right') return { dir: 'v', a: base, b: leaf };
    if (side === 'top') return { dir: 'h', a: leaf, b: base };
    return { dir: 'h', a: base, b: leaf };
  }
  if (!topologyHasKind(base, targetKind)) return null;
  const targetLeaf = { kind: targetKind };
  let replacement;
  if (side === 'left') replacement = { dir: 'v', a: leaf, b: targetLeaf };
  else if (side === 'right') replacement = { dir: 'v', a: targetLeaf, b: leaf };
  else if (side === 'top') replacement = { dir: 'h', a: leaf, b: targetLeaf };
  else replacement = { dir: 'h', a: targetLeaf, b: leaf };
  const result = replaceLeaf(base, targetKind, replacement);
  return result ? stripPaths(result) : null;
}

/**
 * Compute normalized (0..1) leaf rectangles and split lines for a tree.
 * Active/pruned trees carry source paths on split nodes so saved ratios match.
 */
export function layoutTopology(tree, sizes = {}) {
  const rects = {};
  const splits = [];
  if (!tree) return { rects, splits };

  function walk(node, rect, path) {
    if (node.kind) {
      rects[node.kind] = { ...rect };
      return;
    }
    const nodePath = node.path || path;
    const saved = sizes && typeof sizes === 'object' && typeof sizes[nodePath] === 'number'
      ? sizes[nodePath]
      : null;
    const ratio = clampSplitRatio(saved != null ? saved : defaultSplitRatio(node))
      ?? defaultSplitRatio(node);
    let aRect;
    let bRect;
    let boundary;
    if (node.dir === 'v') {
      const leftW = rect.w * ratio;
      aRect = { x: rect.x, y: rect.y, w: leftW, h: rect.h };
      bRect = { x: rect.x + leftW, y: rect.y, w: rect.w - leftW, h: rect.h };
      boundary = rect.x + leftW;
    } else {
      const topH = rect.h * ratio;
      aRect = { x: rect.x, y: rect.y, w: rect.w, h: topH };
      bRect = { x: rect.x, y: rect.y + topH, w: rect.w, h: rect.h - topH };
      boundary = rect.y + topH;
    }
    splits.push({
      path: nodePath,
      dir: node.dir,
      ratio,
      rect: { ...rect },
      boundary,
      aRect,
      bRect,
      aKinds: topologyKinds(node.a),
      bKinds: topologyKinds(node.b),
      aLeaf: node.a.kind || null,
      bLeaf: node.b.kind || null,
    });
    walk(node.a, aRect, `${nodePath}l`);
    walk(node.b, bRect, `${nodePath}r`);
  }

  walk(tree, { x: 0, y: 0, w: 1, h: 1 }, '0');
  return { rects, splits };
}

export function panelPrefsStorageKey(tutorialKey) {
  return `ml-panel-prefs:${encodeURIComponent(String(tutorialKey || ''))}`;
}

/** Read per-tutorial preferences; malformed/invalid values degrade safely. */
export function readPanelPrefs(storage, tutorialKey, availableKinds = null) {
  const result = { hasEntry: false, visibility: {}, topology: null, sizes: {} };
  if (!storage || !tutorialKey) return result;
  let rawText = null;
  try {
    rawText = storage.getItem(panelPrefsStorageKey(tutorialKey));
  } catch {
    return result;
  }
  if (rawText == null) return result;
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
  result.hasEntry = true;
  const kinds = Array.isArray(availableKinds) ? sortedKinds(availableKinds) : PANEL_KIND_ORDER;
  if (parsed.visibility && typeof parsed.visibility === 'object' && !Array.isArray(parsed.visibility)) {
    for (const kind of kinds) {
      if (typeof parsed.visibility[kind] === 'boolean') result.visibility[kind] = parsed.visibility[kind];
    }
  }
  if (typeof parsed.topology === 'string') {
    const validated = validateTopology(parsed.topology, availableKinds);
    if (validated) {
      result.topology = validated;
      result.sizes = normalizeSplitSizes(validated, parsed.sizes);
    }
  }
  return result;
}

export function writePanelPrefs(storage, tutorialKey, { visibility = {}, topology = null, sizes = {} } = {}) {
  if (!storage || !tutorialKey) return false;
  const safeVisibility = {};
  for (const kind of PANEL_KIND_ORDER) {
    if (typeof visibility[kind] === 'boolean') safeVisibility[kind] = visibility[kind];
  }
  const valid = topology == null ? null : validateTopology(topology, null);
  const payload = {
    visibility: safeVisibility,
    topology: valid ? formatTopology(valid) : null,
    sizes: valid ? normalizeSplitSizes(valid, sizes) : {},
  };
  try {
    storage.setItem(panelPrefsStorageKey(tutorialKey), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
