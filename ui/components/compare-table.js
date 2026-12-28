/**
 * ui/components/compare-table.js —— 逐项对比表
 *
 * 用于船型库（Apple 式对比）与方案对比。
 *
 * 设计要点：
 *   · 三列布局：A 值 | 指标名 | B 值（指标居中，两边对齐）
 *   · 差异只标「升降」，不判「好坏」
 *   · 分组标题行（如「主要尺寸」）
 *   · 可选「只看差异」
 */
(function () {
  'use strict';

  const CompareTable = {
    /**
     * @param {HTMLElement} host
     * @param {object} o
     * @param {Array} o.groups  [{ title, rows: [{ label, a, b, fmt, better }] }]
     *        row.fmt: 'num'|'pct'|'text'|'auto'（默认 auto）
     *        row.diffMode: 'updown'|'none'（默认 updown）
     * @param {string} [o.labelA]
     * @param {string} [o.labelB]
     * @param {boolean}[o.diffOnly]
     */
    render(host, o) {
      if (!host) return null;
      o = o || {};
      const groups = o.groups || [];

      const wrap = document.createElement('div');
      wrap.className = 'card';
      wrap.style.padding = '0';
      wrap.style.overflow = 'hidden';

      let html = '<table class="tbl cmp-tbl">';

      // 表头
      // labelA / labelB 允许含 HTML（调用方是自己的代码，可拼接小字标注）；
      // 若确实要显示用户输入，调用方需自己先 Fmt.esc。
      html += '<thead><tr>' +
        '<th class="side-a right">' + (o.labelA || 'A') + '</th>' +
        '<th class="center">指标</th>' +
        '<th>' + (o.labelB || 'B') + '</th>' +
        '</tr></thead><tbody>';

      let shown = 0;
      groups.forEach(g => {
        const rows = (g.rows || []).filter(r => {
          if (!o.diffOnly) return true;
          return !sameVal(r.a, r.b);
        });
        if (!rows.length) return;

        if (g.title) {
          html += '<tr class="grp"><td colspan="3">' + Fmt.esc(g.title) + '</td></tr>';
        }

        rows.forEach(r => {
          shown++;
          const fa = this._fmt(r.a, r.fmt, r.unit);
          const fb = this._fmt(r.b, r.fmt, r.unit);
          const eq = sameVal(r.a, r.b);

          let diffCls = '', diffMark = '';
          if (!eq && r.diffMode !== 'none') {
            if (typeof r.a === 'number' && typeof r.b === 'number' && isFinite(r.a) && isFinite(r.b)) {
              const d = r.b - r.a;
              diffCls = d > 0 ? 'diff-up' : 'diff-down';
              diffMark = d > 0 ? ' ↑' : ' ↓';
            }
          }

          html += '<tr>' +
            '<td class="side-a right num">' + fa + '</td>' +
            '<td class="center row-label">' + Fmt.esc(r.label) + '</td>' +
            '<td class="num ' + diffCls + '">' + fb + diffMark + '</td>' +
            '</tr>';
        });
      });

      html += '</tbody></table>';

      if (!shown) {
        wrap.innerHTML = '<div class="empty">' + Fmt.esc(I18N.t('empty.noData')) + '</div>';
      } else {
        wrap.innerHTML = html;
      }

      host.appendChild(wrap);
      return wrap;
    },

    _fmt(v, mode, unit) {
      if (v == null || v === '') return '<span class="mute">—</span>';
      if (typeof v !== 'number') return Fmt.esc(String(v));
      let s;
      if (mode === 'pct') s = Fmt.num(v, 1) + '%';
      else if (mode === 'int') s = Fmt.num(v, 0);
      else if (typeof mode === 'number') s = Fmt.num(v, mode);
      else s = Number.isInteger(v) ? Fmt.num(v, 0) : Fmt.num(v, 2);
      return Fmt.esc(unit ? s + ' ' + unit : s);
    },
  };

  function sameVal(a, b) {
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    if (typeof a === 'number' && typeof b === 'number') {
      return Math.abs(a - b) < 1e-9;
    }
    return String(a) === String(b);
  }

  window.CompareTable = CompareTable;
})();
