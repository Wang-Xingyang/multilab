/**
 * Overlay markup templates: file picker dialog.
 * Mounted before app.js loads so modules can query these elements.
 */
const OVERLAYS_HTML = `
<!-- 文件选择器 (下拉面板) -->
<div class="picker-overlay" id="file-picker-overlay" style="display:none">
  <div class="picker-dropdown" id="file-picker-dropdown">
    <div class="picker-header">
      <span class="ph-label" id="file-picker-root"></span>
      <div class="picker-header-actions">
        <button class="picker-refresh" id="picker-refresh-btn">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/></svg>
          <span data-i18n="chrome.refresh"></span>
        </button>
        <button type="button" class="picker-close" id="file-picker-close-btn" data-i18n-title="chrome.close" data-i18n-aria="chrome.close">×</button>
      </div>
    </div>
    <div class="picker-body" id="file-picker-list"></div>
  </div>
</div>
`;

export function mountOverlays(root = document.body) {
  if (!root || document.getElementById('file-picker-overlay')) return;
  root.insertAdjacentHTML('beforeend', OVERLAYS_HTML);
}
