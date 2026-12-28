/**
 * Leading/trailing SVG for editor tabs (file + view).
 * Keep icons here so files.js / editor-views.js do not inline markup.
 */

function svgIcon(children, className, size = 14) {
  const wrap = document.createElement('div');
  const cls = className ? `tab-icon ${className}` : 'tab-icon';
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="${cls}">${children}</svg>`;
  return wrap.firstElementChild;
}

const FILE = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>';
const CLOSE = '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>';

const FILE_KIND = {
  c: 'tab-icon-c',
  h: 'tab-icon-h',
  cpp: 'tab-icon-c',
  cc: 'tab-icon-c',
  hpp: 'tab-icon-c',
  md: 'tab-icon-md',
  py: 'tab-icon-py',
  js: 'tab-icon-js',
  ts: 'tab-icon-ts',
  sh: 'tab-icon-sh',
  bash: 'tab-icon-sh',
  json: 'tab-icon-json',
};

export function fileTabIcon(name, size = 14) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return svgIcon(FILE, FILE_KIND[ext] || 'tab-icon-file', size);
}

export function tabCloseIcon() {
  return svgIcon(CLOSE, 'tab-close-glyph', 12);
}
