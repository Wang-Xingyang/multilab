/** Header menu helpers shared by header controls and the tutorial picker. */
import { closeHostDrawer } from './host-drawer.js';

const PERSISTENT_MENUS = new Set(['devtrace-menu', 'devui-menu']);

function closeMenu(menuEl) {
  if (!menuEl?.classList.contains('open')) return;
  if (menuEl.id === 'env-menu') {
    closeHostDrawer();
    return;
  }
  menuEl.classList.remove('open');
  menuEl.querySelector('.menu-trigger')?.setAttribute('aria-expanded', 'false');
}

export function closeHeaderMenus(except = null) {
  document.querySelectorAll('.menu.open').forEach((menu) => {
    if (menu === except || PERSISTENT_MENUS.has(menu.id)) return;
    closeMenu(menu);
  });
}

export { closeMenu };
