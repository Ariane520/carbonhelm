/**
 * ui/components/stat-card.js —— 指标卡
 *
 * 全站用得最多的组件：一个数字 + 单位 + 可选差异 + 可选溯源入口。
 *
 * 设计要点：
 *   · delta 只表示「升降」，不表示「好坏」——省钱但少运货不该染绿
 *   · 有 trace 时右上角出现「怎么算的」，点开抽屉
 *   · 三轨可加左侧色条（track-ets / track-fueleu / track-cii）
 */
(function () {
  'use strict';

  const StatCard = {
    /**
     * @param {HTMLElement} host
     * @param {object} o
     * @param {string} o.label
     * @param {string|number} o.value       已格式化好的字符串，或数字
     * @param {string} [o.unit]
     * @param {number} [o.deltaPct]         差异百分比（正=升，负=降）
     * @param {string} [o.deltaLabel]       差异的说明，如「对比方案 A」
     * @param {string} [o.track]            'ets'|'fueleu'|'cii'
     * @param {Array}  [o.trace]            trace 节点数组
     * @param {string} [o.note]
     * @param {boolean}[o.big]              大号显示（Hero 数字）
     */
    render(host, o) {
      if (!host) return null;
      o = o || {};

      const el = document.createElement('div');
      el.className = 'stat' + (o.track ? ' track-' + o.track : '');

      let html = '';
      if (o.trace && o.trace.length) {
        html += '<button class="stat-trace" title="' +
          Fmt.esc(I18N.t('btn.trace')) + '">' + Fmt.esc(I18N.t('btn.trace')) + '</button>';
      }
      html += '<div class="stat-label">' + Fmt.esc(o.label || '') + '</div>';
      html += '<div class="stat-value"' +
        (o.big ? ' style="font-size:var(--fs-xxl)"' : '') + '>' +
        (typeof o.value === 'number' ? Fmt.num(o.value) : Fmt.esc(o.value == null ? '—' : o.value)) +
        (o.unit ? '<span class="stat-unit">' + Fmt.esc(o.unit) + '</span>' : '') +
        '</div>';

      if (o.deltaPct != null && isFinite(o.deltaPct)) {
        const cls = o.deltaPct > 0 ? 'up' : o.deltaPct < 0 ? 'down' : 'flat';
        const arrow = o.deltaPct > 0 ? '↑' : o.deltaPct < 0 ? '↓' : '•';
        html += '<div class="stat-delta ' + cls + '">' + arrow + ' ' +
          Fmt.esc(Fmt.signedPct(o.deltaPct)) +
          (o.deltaLabel ? '　' + Fmt.esc(o.deltaLabel) : '') + '</div>';
      }

      if (o.note) {
        html += '<div class="stat-note">' + Fmt.esc(o.note) + '</div>';
      }

      el.innerHTML = html;

      const btn = el.querySelector('.stat-trace');
      if (btn) {
        btn.addEventListener('click', () => {
          if (window.TraceDrawer) TraceDrawer.open(o.label, o.trace, { note: o.note });
        });
      }

      host.appendChild(el);
      return el;
    },

    /** 一次渲染一组 */
    renderAll(host, list) {
      (list || []).forEach(o => this.render(host, o));
    },
  };

  window.StatCard = StatCard;
})();
