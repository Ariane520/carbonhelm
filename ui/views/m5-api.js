/**
 * ui/views/m5-api.js —— 6.2 数据接口
 *
 * 两件事：
 *   M5.4 方案管理（存取方案、历史、统计、导入导出）
 *   M5.2 敏感度（EUA 价格 / 罚金单价的波动对成本的影响）
 *
 * M5.2 实际是「向量法敏感度」而不是脚本校验：
 * 给定基准、上下界，算出成本摆动区间与斜率。
 */
(function () {
  'use strict';

  const M5ApiView = {
    titleKey: 'nav.m5',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">数据接口</h2>' +
        '<p class="page-desc">方案的存取、历史、统计，以及关键价格的敏感度。' +
        '这一页是给要接手这个模型的人看的。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m5.api'));

      // ---- M5.4 方案管理 ----
      let r4;
      try { r4 = Core.run('M5.4', { action: 'list', limit: 50 }); }
      catch (e) { r4 = { ok: false, code: 'THROWN', message: e.message }; }

      if (r4.ok) {
        AppState.setResult('M5.4', r4);
        host.appendChild(this._scenarios(r4.data));
      }

      // ---- M5.2 敏感度 ----
      const annual = AppState.getResult('M1.2');
      if (annual) {
        let r2;
        try { r2 = Core.run('M5.2', { result: annual }); }
        catch (e) { r2 = { ok: false, code: 'THROWN', message: e.message }; }
        if (r2.ok) {
          AppState.setResult('M5.2', r2);
          host.appendChild(this._sensitivity(r2.data));
        } else {
          WarningBanner.show(host, 'warn', '敏感度计算失败：' + (r2.message || r2.code));
        }
      } else {
        WarningBanner.show(host, 'info',
          '还没有年度结果。算过一次账之后，这里会显示碳价与罚金单价变化的影响。');
      }

      // 继续
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';
      const mk = (label, route) => {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = label;
        b.addEventListener('click', () => Router.go(route));
        return b;
      };
      acts.appendChild(mk('‹ 合规日历', 'm5'));
      acts.appendChild(mk('‹ 首页', 'home'));
      host.appendChild(acts);
    },

    // ---------- 方案管理 ----------
    _scenarios(d) {
      const st = d.storage || {};
      const stats = d.stats || {};
      const sc = stats.scenarios || {};
      const hi = stats.history || {};

      const card = document.createElement('div');
      card.className = 'card mb-4';

      let html = '<div class="card-head"><div class="card-title">方案存储</div>' +
        '<div class="card-sub">' + Fmt.esc(st.backend || '') + '　上限 ' +
        (st.maxScenarios || 0) + ' 个方案 / ' + (st.maxHistory || 0) + ' 条历史</div></div>';

      html += '<div class="grid grid-4 mb-3">' +
        mini('已存方案', (sc.total || 0) + ' / ' + (sc.max || 0),
             '使用率 ' + Fmt.num(sc.usedPct, 0) + '%') +
        mini('带快照', (sc.withSnapshot || 0) + ' 个', null) +
        mini('带覆写', (sc.withOverrides || 0) + ' 个', null) +
        mini('历史记录', (hi.total || 0) + ' / ' + (hi.max || 0), null) +
        '</div>';

      // 存取说明
      html += '<table class="tbl"><tbody>' +
        row('键前缀', '<span class="mono small">' + Fmt.esc(st.keyPrefix || '') + '</span>') +
        row('导出格式', Fmt.esc(st.exportFormat || '')) +
        row('最早方案', sc.oldestDays != null ? sc.oldestDays + ' 天前' : '—') +
        row('最新方案', sc.newestDays != null ? sc.newestDays + ' 天前' : '—') +
        '</tbody></table>';

      // 方案列表
      const list = d.scenarios || [];
      if (list.length) {
        html += '<div class="card-head mt-3"><div class="card-title">方案清单（' +
          list.length + '）</div></div>';
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:34%">名称</th><th style="width:16%">创建</th>' +
          '<th style="width:24%">关键指标</th><th style="width:26%"></th>' +
          '</tr></thead><tbody>' +
          list.slice(0, 20).map(x => '<tr>' +
            '<td>' + Fmt.esc(x.name || '未命名') + '</td>' +
            '<td class="small mono">' + Fmt.esc((x.createdAt || '').slice(0, 10)) + '</td>' +
            '<td class="small">' +
              (x.resultSnapshot
                ? 'ETS ' + Fmt.num(x.resultSnapshot.etsCostEur, 0) +
                  '　CII ' + Fmt.esc(x.resultSnapshot.ciiRating || '—')
                : '<span class="mute">无快照</span>') +
            '</td>' +
            '<td></td>' +
            '</tr>').join('') + '</tbody></table>';
      } else {
        html += '<div class="mt-3 small dim">还没有存过方案。在「比方案 → 方案库」里可以存。' +
          '</div>';
      }

      card.innerHTML = html;

      // 引擎的 M5.4 只支持 list / stats / clear，没有单条删除。
      // 这里只提供它真的支持的操作，避免「点了没反应」的静默失败。
      if (list.length) {
        const clr = document.createElement('button');
        clr.className = 'btn sm ghost mt-3';
        clr.textContent = '清空全部方案';
        clr.addEventListener('click', () => this._clearAll(list.length));
        card.appendChild(clr);
      }

      return card;
    },

    /** 清空全部方案（二次确认 + 引擎要求的 confirm: true） */
    _clearAll(n) {
      if (!window.confirm('确定清空全部 ' + n + ' 个方案？此操作不可撤销。')) return;
      let r;
      try {
        r = Core.run('M5.4', { action: 'clear', clearScenarios: true, confirm: true });
      } catch (e) {
        WarningBanner.global('danger', '清空失败：' + e.message);
        return;
      }
      if (r && r.ok) {
        WarningBanner.global('ok', '已清空全部方案');
        this.mount(this._host);
      } else {
        WarningBanner.global('danger',
          '清空失败：' + ((r && (r.message || r.code)) || '未知原因'));
      }
    },

    // ---------- 敏感度 ----------
    _sensitivity(d) {
      const card = document.createElement('div');
      card.className = 'card mb-4';

      const basis = d.basis || {};
      let html = '<div class="card-head"><div class="card-title">敏感度</div>' +
        '<div class="card-sub">关键价格变动对该船成本的影响</div></div>';

      // 基准
      html += '<div class="grid grid-3 mb-3">' +
        mini('EUA 碳价', Fmt.num(basis.euaPrice, 0) + ' EUR/t',
             Fmt.esc(basis.euaSource || '')) +
        mini('罚金单价', Fmt.num(basis.penaltyRate, 0) + ' EUR/tVLSFOe', null) +
        mini('应缴配额', Fmt.num(basis.applicableT, 1) + ' t', null) +
        '</div>';

      // 向量表
      const vec = d.vectors || [];
      if (vec.length) {
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:18%">变量</th>' +
          '<th class="num" style="width:12%">低</th>' +
          '<th class="num" style="width:12%">基准</th>' +
          '<th class="num" style="width:12%">高</th>' +
          '<th class="num" style="width:16%">摆动</th>' +
          '<th class="num" style="width:14%">摆动率</th>' +
          '<th style="width:16%">斜率</th>' +
          '</tr></thead><tbody>' +
          vec.map(v => '<tr>' +
            '<td>' + Fmt.esc(v.label || v.id) +
              '<div class="small mute">' + Fmt.esc(v.costLabel || '') + '</div></td>' +
            '<td class="num">' + Fmt.num(v.low, 1) + '</td>' +
            '<td class="num"><b>' + Fmt.num(v.base, 1) + '</b></td>' +
            '<td class="num">' + Fmt.num(v.high, 1) + '</td>' +
            '<td class="num">' + Fmt.num(v.swing, 0) + ' EUR</td>' +
            '<td class="num">' + Fmt.num(v.swingPct, 1) + '%</td>' +
            '<td class="small mono">' + Fmt.esc(String(v.slope)) + '</td>' +
            '</tr>').join('') + '</tbody></table>';
      }

      // 每条规则说明
      if (vec.length) {
        html += '<div class="small mute mt-2">' +
          vec.map(v => Fmt.esc(v.rule || '')).filter(Boolean).join('　｜　') + '</div>';
      }

      card.innerHTML = html;
      return card;
    },

    _tabs(active) {
      const TABS = [
        { k: 'm5',     label: '① 合规日历' },
        { k: 'm5.api', label: '② 数据接口' },
      ];
      const bar = document.createElement('div');
      bar.className = 'flex gap-2 mb-4';
      TABS.forEach(t => {
        const b = document.createElement('button');
        b.className = 'btn sm' + (active === t.k ? ' primary' : '');
        b.textContent = t.label;
        b.addEventListener('click', () => Router.go(t.k));
        bar.appendChild(b);
      });
      return bar;
    },

    unmount() {},
  };

  function row(k, v) {
    return '<tr><td class="row-label" style="width:26%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  function mini(label, value, note) {
    return '<div class="card" style="padding:var(--sp-2) var(--sp-3)">' +
      '<div class="small mute">' + Fmt.esc(label) + '</div>' +
      '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.esc(value) + '</div>' +
      (note ? '<div class="small mute">' + Fmt.esc(note) + '</div>' : '') +
      '</div>';
  }

  window.M5ApiView = M5ApiView;
})();
