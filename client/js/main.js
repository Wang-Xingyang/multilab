// 启动兜底: app.js (及其依赖链) 加载失败时显示错误。
// 注意: 此处不能静态 import messages.js —— 若 messages 自身加载失败会再次抛错,
// 所以动态尝试获取 t(), 失败则回退到原始 key, 保证兜底永远能渲染。
import { mountOverlays } from './views/overlayTemplates.js';

mountOverlays();

import('./app.js').catch(async (err) => {
  console.error('[MultiLab] boot failed:', err);
  let t = (k) => k;
  try { ({ t } = await import('./messages.js')); } catch { /* messages 不可用, 用 key 兜底 */ }
  const msg = err?.message || String(err);
  const loading = document.getElementById('loading-msg');
  if (loading) {
    loading.textContent = t('boot.bootFailed', { error: msg });
    loading.classList.add('boot-error');
    loading.style.pointerEvents = 'auto';
  }
  const panel = document.getElementById('tutorial-content');
  if (panel) {
    panel.textContent = '';
    const wrap = document.createElement('div');
    wrap.className = 'tutorial-placeholder error';
    const card = document.createElement('div');
    card.className = 'state-card state-error';
    card.setAttribute('role', 'alert');
    const head = document.createElement('div');
    head.className = 'state-head';
    const icon = document.createElement('span');
    icon.className = 'state-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12.5"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>';
    const title = document.createElement('span');
    title.className = 'state-title';
    title.textContent = t('boot.bootFailed', { error: msg });
    head.append(icon, title);
    const hint = document.createElement('div');
    hint.className = 'state-hint';
    hint.textContent = t('boot.f12Hint');
    card.append(head, hint);
    wrap.append(card);
    panel.append(wrap);
  }
});
