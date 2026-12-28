/**
 * Shared .ipynb helpers (nbformat 4).
 *
 * Used by the server for manifest validation / output-independent hashing and
 * by the browser notebook panel for parsing and rendering caps.
 */

export const NOTEBOOK_EXT = '.ipynb';
export const MAX_NOTEBOOK_CELLS = 500;
export const MAX_NOTEBOOK_OUTPUT_BYTES = 256 * 1024;
export const MAX_NOTEBOOK_TOTAL_OUTPUT_BYTES = 1024 * 1024;
export const MAX_NOTEBOOK_IMAGE_BYTES = 1536 * 1024;

export const NOTEBOOK_CELL_TYPES = Object.freeze(['code', 'markdown', 'raw']);

export function isNotebookPath(name) {
  return /\.ipynb$/i.test(String(name || ''));
}

export function cellSourceText(cell) {
  const source = cell?.source;
  if (Array.isArray(source)) return source.join('');
  return typeof source === 'string' ? source : '';
}

export function parseNotebook(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  if (!raw.trim()) return { ok: false, error: 'empty notebook file' };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: error?.message || 'invalid JSON' };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, error: 'notebook root must be an object' };
  }
  if (doc.nbformat !== 4) {
    return { ok: false, error: `unsupported nbformat: ${doc.nbformat}` };
  }
  if (!Array.isArray(doc.cells)) {
    return { ok: false, error: 'notebook cells must be an array' };
  }
  if (doc.cells.length > MAX_NOTEBOOK_CELLS) {
    return { ok: false, error: `too many cells: ${doc.cells.length}` };
  }
  for (const cell of doc.cells) {
    if (!cell || typeof cell !== 'object' || Array.isArray(cell)) {
      return { ok: false, error: 'invalid cell entry' };
    }
    if (!NOTEBOOK_CELL_TYPES.includes(cell.cell_type)) {
      return { ok: false, error: `unsupported cell type: ${cell.cell_type}` };
    }
  }
  return { ok: true, notebook: doc };
}

/** Deep-copy a notebook and clear execution outputs/counts on code cells. */
export function stripNotebookVolatile(notebook) {
  const clone = JSON.parse(JSON.stringify(notebook));
  if (Array.isArray(clone?.cells)) {
    for (const cell of clone.cells) {
      if (cell && cell.cell_type === 'code') {
        cell.outputs = [];
        cell.execution_count = null;
      }
    }
  }
  return clone;
}

/**
 * Canonical content for hashes: notebooks ignore saved outputs and execution
 * counts so re-running a notebook does not change test/package digests.
 * Invalid JSON falls back to raw text.
 */
export function canonicalNotebookForHash(content) {
  const raw = String(content ?? '');
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return raw;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
  try {
    return JSON.stringify(stripNotebookVolatile(parsed));
  } catch {
    return raw;
  }
}
