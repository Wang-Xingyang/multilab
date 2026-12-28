import { state } from './state.js';

const THEME_STYLE_ID = 'multilab-preview-theme';
const THEME_MESSAGE_TYPE = 'multilab:preview-theme';

const CSS_VAR_MAP = [
  ['--ml-bg', '--bg'],
  ['--ml-surface', '--surface-1'],
  ['--ml-surface-2', '--surface-2'],
  ['--ml-surface-3', '--surface-3'],
  ['--ml-border', '--border'],
  ['--ml-border-strong', '--border-strong'],
  ['--ml-text', '--text'],
  ['--ml-text-dim', '--text-dim'],
  ['--ml-text-faint', '--text-faint'],
  ['--ml-accent', '--accent'],
  ['--ml-accent-hover', '--accent-hover'],
  ['--ml-accent-soft', '--accent-soft'],
  ['--ml-success', '--success'],
  ['--ml-success-soft', '--success-soft'],
  ['--ml-error', '--error'],
  ['--ml-error-soft', '--error-soft'],
  ['--ml-warn', '--warn'],
  ['--ml-warn-soft', '--warn-soft'],
  ['--ml-info', '--info'],
  ['--ml-radius', '--radius'],
  ['--ml-radius-sm', '--radius-sm'],
  ['--ml-radius-xs', '--radius-xs'],
  ['--ml-font-ui', '--font-ui'],
  ['--ml-font-mono', '--font-mono'],
];

export function buildPreviewThemeCss(theme = state.theme) {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const computed = root ? getComputedStyle(root) : null;
  const vars = [];
  for (const [previewVar, playerVar] of CSS_VAR_MAP) {
    const value = computed ? computed.getPropertyValue(playerVar).trim() : '';
    if (value) vars.push(`${previewVar}: ${value};`);
  }
  const scheme = theme === 'light' ? 'light' : 'dark';
  const scrollbarCss = [
    '::-webkit-scrollbar { width: 10px; height: 10px; }',
    '::-webkit-scrollbar-thumb { background: var(--ml-border-strong, #3e4a5f); border-radius: 999px; border: 3px solid transparent; background-clip: padding-box; }',
    '::-webkit-scrollbar-thumb:hover { background: var(--ml-text-faint, #6b768b); background-clip: padding-box; }',
    '::-webkit-scrollbar-track { background: transparent; }',
    '::-webkit-scrollbar-corner { background: transparent; }',
  ].join(' ');
  return `:root { color-scheme: ${scheme}; ${vars.join(' ')} } ${scrollbarCss}`;
}

function themeScriptTag() {
  return `<script>(function(){var styleId=${JSON.stringify(THEME_STYLE_ID)};window.addEventListener('message',function(event){var data=event.data;if(!data||data.type!==${JSON.stringify(THEME_MESSAGE_TYPE)}||typeof data.css!=='string')return;var style=document.getElementById(styleId);if(!style){style=document.createElement('style');style.id=styleId;(document.head||document.documentElement).appendChild(style);}style.textContent=data.css;});})();</script>`;
}

export function injectHtmlHeadSnippet(html, snippet) {
  const source = String(html || '');
  if (/<\/head\s*>/i.test(source)) return source.replace(/<\/head\s*>/i, `${snippet}</head>`);
  if (/<html[^>]*>/i.test(source)) return source.replace(/<html[^>]*>/i, match => `${match}<head>${snippet}</head>`);
  return `${snippet}${source}`;
}

export function injectPreviewTheme(html, theme = state.theme) {
  const style = `<style id="${THEME_STYLE_ID}">${buildPreviewThemeCss(theme)}</style>`;
  return injectHtmlHeadSnippet(html, `${style}${themeScriptTag()}`);
}

export function sendPreviewTheme(iframe, theme = state.theme) {
  if (!iframe?.contentWindow) return;
  try {
    iframe.contentWindow.postMessage({
      type: THEME_MESSAGE_TYPE,
      css: buildPreviewThemeCss(theme),
    }, '*');
  } catch { /* iframe not ready */ }
}

export function applyPreviewTheme(theme = state.theme) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.preview-frame[data-preview-theme]').forEach(iframe => {
    sendPreviewTheme(iframe, theme);
  });
}
