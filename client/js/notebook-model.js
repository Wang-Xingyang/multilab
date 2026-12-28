import { state } from './state.js';

export function notebookCodeLanguage(notebook) {
  const info = notebook?.metadata?.language_info?.name;
  const kernel = notebook?.metadata?.kernelspec?.language;
  const raw = String(kernel || info || 'python').toLowerCase();
  if (raw === 'python' || raw === 'python3') return 'python';
  if (raw === 'javascript' || raw === 'node') return 'javascript';
  if (raw === 'r') return 'r';
  if (raw === 'julia') return 'julia';
  return raw || 'python';
}

export function serializeNotebook(nb = state.currentNotebook) {
  if (!nb || !nb.notebook) return '';
  return `${JSON.stringify(nb.notebook, null, 1)}\n`;
}

function usesCellIds(notebook) {
  return Number(notebook?.nbformat_minor) >= 5;
}

function newCellId(notebook) {
  const existing = new Set((notebook?.cells || []).map(cell => cell?.id).filter(Boolean));
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  do {
    id = '';
    for (let i = 0; i < 8; i += 1) id += alphabet[Math.floor(Math.random() * alphabet.length)];
  } while (existing.has(id));
  return id;
}

export function createEmptyCell(notebook, cellType) {
  const metadata = {};
  const cell = { cell_type: cellType, metadata, source: '' };
  if (cellType === 'code') {
    cell.execution_count = null;
    cell.outputs = [];
  }
  if (usesCellIds(notebook)) cell.id = newCellId(notebook);
  return cell;
}
