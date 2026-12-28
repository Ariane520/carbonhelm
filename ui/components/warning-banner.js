/**
 * ui/components/warning-banner.js —— 分级警示条
 *
 * 四个等级：info / warn / danger / ok
 * 页内用 show()，全局用 global()（固定在顶栏下方）
 */
(function () {
  'use strict';

  const ICON = { info: 'i', warn: '!', danger: '⊘', ok: '✓' };

  const WarningBanner = {
    /**
     * 在 host 内追加一条警示（不覆盖已有内容）
     * @param {HTMLElement} host
     * @param {'info'|'warn'|'danger'|'ok'} level
     * @param {string} text  纯文本（会自动转义）
     * @param {Array} [actions] [{label, onClick}]
     */
    show(host, level, text, actions) {
      if (!host || !text) return null;
      const el = document.createElement('div');
      el.className = 'banner ' + (level || 'info');
      el.innerHTML =
        '<span class="banner-icon">' + (ICON[level] || 'i') + '</span>' +
        '<span class="banner-text">' + Fmt.esc(text) + '</span>';

      if (actions && actions.length) {
        const box = document.createElement('span');
        box.className = 'banner-actions';
        box.style.marginLeft = 'auto';
        box.style.display = 'flex';
        box.style.gap = 'var(--sp-2)';
        actions.forEach(a => {
          const b = document.createElement('button');
          b.className = 'btn sm';
          b.textContent = a.label;
          b.addEventListener('click', a.onClick);
          box.appendChild(b);
        });
        el.appendChild(box);
      }

      host.appendChild(el);
      return el;
    },

    /** 多条一次显示；list 为 [{level, text}] */
    showAll(host, list) {
      (list || []).forEach(w => this.show(host, w.level || 'info', w.text));
    },

    /** 全局提示（固定显示，5 秒后自动消失） */
    global(level, text) {
      let box = document.getElementById('global-banner');
      if (!box) {
        box = document.createElement('div');
        box.id = 'global-banner';
        box.style.cssText = 'position:fixed;top:64px;left:50%;transform:translateX(-50%);' +
          'z-index:90;width:min(720px,92vw);';
        document.body.appendChild(box);
      }
      box.innerHTML = '';
      const el = this.show(box, level, text);
      clearTimeout(box._t);
      box._t = setTimeout(() => { box.innerHTML = ''; }, 5000);
      return el;
    },
  };

  window.WarningBanner = WarningBanner;
})();
