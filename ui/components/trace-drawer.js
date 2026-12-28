/**
 * ui/components/trace-drawer.js —— 计算溯源抽屉
 *
 * 三种入口共用：
 *   · 指标卡右上角「怎么算的」
 *   · 三轨结果栏「计算过程」
 *   · 图表/表格的数字
 *
 * 设计要点（UI设计规划 13.2）：
 *   · 显示计算链：节点 id → formula → value → inputs → source
 *   · 不掩饰舍入差异
 *   · 底部给「查看完整轨迹」与「在数据库里查看」
 */
(function () {
  'use strict';

  let maskEl = null, drawerEl = null;

  function ensure() {
    if (drawerEl) return;
    maskEl = document.createElement('div');
    maskEl.className = 'drawer-mask';
    maskEl.addEventListener('click', () => TraceDrawer.close());

    drawerEl = document.createElement('div');
    drawerEl.className = 'drawer';
    drawerEl.innerHTML =
      '<div class="drawer-head">' +
      '  <div class="drawer-title" id="td-title"></div>' +
      '  <button class="btn ghost sm" id="td-close">✕</button>' +
      '</div>' +
      '<div class="drawer-body" id="td-body"></div>' +
      '<div class="drawer-foot" id="td-foot"></div>';

    document.body.appendChild(maskEl);
    document.body.appendChild(drawerEl);
    drawerEl.querySelector('#td-close').addEventListener('click', () => TraceDrawer.close());

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') TraceDrawer.close();
    });
  }

  function fmtVal(v, unit) {
    if (v == null) return '—';
    let s;
    if (typeof v === 'number') {
      s = Math.abs(v) >= 1000 ? Fmt.num(v, Math.abs(v) >= 10000 ? 0 : 2) : String(v);
    } else {
      s = String(v);
    }
    return unit ? s + ' ' + unit : s;
  }

  const TraceDrawer = {
    /**
     * @param {string} title
     * @param {Array} nodes    trace 节点数组（id/label/value/unit/formula/source/inputs/note）
     * @param {object} [opts]
     * @param {string} [opts.html]       自定义 HTML（替代 nodes）
     * @param {string} [opts.note]       底部说明
     * @param {Function} [opts.onFull]   「查看完整轨迹」回调
     * @param {Function} [opts.onInDb]   「在数据库里查看」回调
     */
    open(title, nodes, opts) {
      ensure();
      opts = opts || {};
      nodes = nodes || [];

      drawerEl.querySelector('#td-title').textContent = title || I18N.t('trace.title');

      const body = drawerEl.querySelector('#td-body');
      let html = '';

      if (opts.html) {
        html += opts.html;
      } else if (nodes.length) {
        html += '<div class="small mute mb-2">' + Fmt.esc(I18N.t('trace.chain')) + '</div>';

        nodes.forEach(n => {
          html += '<div class="card" style="padding:var(--sp-3);margin-bottom:var(--sp-2)">';

          // 节点 id 与标签
          html += '<div class="flex-between mb-2">' +
            '<span class="mono small">' + Fmt.esc(n.id || '—') + '</span>' +
            '<span class="small dim">' + Fmt.esc(n.label || '') + '</span>' +
            '</div>';

          // 值
          html += '<div style="font-size:var(--fs-md);font-weight:600" class="mb-2">' +
            Fmt.esc(fmtVal(n.value, n.unit)) + '</div>';

          // 公式
          if (n.formula) {
            html += '<div class="small mb-2"><span class="mute">' +
              Fmt.esc(I18N.t('trace.formula')) + '：</span>' +
              '<span class="mono">' + Fmt.esc(n.formula) + '</span></div>';
          }

          // 来源
          html += '<div class="small"><span class="mute">' +
            Fmt.esc(I18N.t('trace.source')) + '：</span>' +
            (n.source
              ? '<span class="mono">' + Fmt.esc(n.source) + '</span>'
              : '<span class="mute">' + Fmt.esc(I18N.t('trace.noSource')) + '</span>') +
            '</div>';

          // 引用
          if (n.inputs && n.inputs.length) {
            html += '<div class="small mt-1"><span class="mute">引用：</span>' +
              n.inputs.map(x => '<span class="chip">' + Fmt.esc(x) + '</span>').join(' ') +
              '</div>';
          }

          // 备注
          if (n.note) {
            html += '<div class="small mute mt-1">' + Fmt.esc(n.note) + '</div>';
          }

          html += '</div>';
        });
      } else {
        html += '<div class="empty">' + Fmt.esc(I18N.t('empty.noData')) + '</div>';
      }

      if (opts.note) {
        html += '<div class="banner info mt-3"><span class="banner-icon">i</span>' +
          '<span>' + Fmt.esc(opts.note) + '</span></div>';
      }

      body.innerHTML = html;

      // 底部按钮
      const foot = drawerEl.querySelector('#td-foot');
      foot.innerHTML = '';
      if (opts.onFull) {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = I18N.t('btn.fullTrace');
        b.addEventListener('click', () => { TraceDrawer.close(); opts.onFull(); });
        foot.appendChild(b);
      }
      if (opts.onInDb) {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = I18N.t('btn.inDb');
        b.addEventListener('click', () => { TraceDrawer.close(); opts.onInDb(); });
        foot.appendChild(b);
      }
      const closeBtn = document.createElement('button');
      closeBtn.className = 'btn primary';
      closeBtn.textContent = I18N.t('btn.close');
      closeBtn.addEventListener('click', () => TraceDrawer.close());
      foot.appendChild(closeBtn);

      maskEl.classList.add('on');
      drawerEl.classList.add('on');
    },

    close() {
      if (!drawerEl) return;
      maskEl.classList.remove('on');
      drawerEl.classList.remove('on');
    },
  };

  window.TraceDrawer = TraceDrawer;
})();
