/**
 * ui/views/m5-calendar.js —— 6.1 合规日历
 *
 * 合并两件事：
 *   M5.1 全年法定时限（10 项，带紧迫度分级 + 每项 daysLeft 倒计时）
 *
 * 注意：不含 M5.3 —— 那是「地图航线」，不是倒计时。倒计时本来就在 M5.1 里。
 *
 * 日期本身全部来自 regParams.fuelEu.milestones / ets / cii，
 * M5.1 只定义「有哪些事项、怎么分级」——UI 不硬编码任何日期。
 */
(function () {
  'use strict';

  const M5CalendarView = {
    titleKey: 'nav.m5',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">合规日历</h2>' +
        '<p class="page-desc">三轨的法定时限与紧迫度。日期全部从法规参数库读，' +
        '不是写死的。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m5'));

      // M5.1
      // context 决定两项条件性事项是否触发：
      //   ciiRating    评级 D/E 时要出现「提交 CII 纠正计划」（MARPOL Annex VI Reg.28）
      //   hasPooling   本报告期若参与池化，要多一项登记时限
      // 两者都能从已有结果推出来，不该让引擎去猜。
      const ctx = this._buildContext();
      let r1;
      try { r1 = Core.run('M5.1', { year: (new Date()).getFullYear(), context: ctx }); }
      catch (e) { r1 = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r1.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('日历生成失败：' + (r1.message || r1.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M5.1', r1);
      const d = r1.data;

      const sm = d.summary || {};
      const items = d.items || [];

      // 顶部：下一个节点
      if (sm.next) {
        const nx = sm.next;
        const urgent = nx.daysLeft != null && nx.daysLeft <= 30;
        const card = document.createElement('div');
        card.className = 'card mb-4';
        card.style.borderLeft = '4px solid ' +
          (nx.urgency === 'overdue' ? 'var(--c-bad)'
           : nx.urgency === 'critical' ? 'var(--c-warn)' : 'var(--c-good)');
        card.innerHTML =
          '<div class="card-head"><div class="card-title">下一个法定节点</div>' +
          '<div class="card-sub">' + Fmt.esc(d.asOf) + ' 起算</div></div>' +
          '<div class="flex gap-4" style="align-items:baseline;flex-wrap:wrap">' +
          '<div style="font-size:var(--fs-xxl);font-weight:600;color:' +
            (urgent ? 'var(--c-warn)' : 'inherit') + '">' +
            (nx.daysLeft != null ? nx.daysLeft : '—') +
            '<span class="stat-unit">天</span></div>' +
          '<div style="flex:1;min-width:240px">' +
            '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.esc(nx.label) + '</div>' +
            '<div class="small dim">' + Fmt.esc(nx.track) + '　截止 ' +
              Fmt.esc(nx.dueDate) + '　' + Fmt.esc(nx.urgency || '') + '</div>' +
          '</div></div>';
        host.appendChild(card);
      }

      // 汇总
      const sum = document.createElement('div');
      sum.className = 'grid grid-4 mb-4';
      StatCard.render(sum, { label: '全年事项', value: sm.timed || 0, unit: '项',
        note: (sm.applicable || 0) + ' 项适用 / ' + (sm.notApplicable || 0) + ' 项不适用' });
      StatCard.render(sum, { label: '已逾期', value: sm.overdue || 0, unit: '项',
        tone: (sm.overdue ? 'bad' : null) });
      StatCard.render(sum, { label: '紧迫', value: sm.critical || 0, unit: '项',
        tone: (sm.critical ? 'warn' : null) });
      StatCard.render(sum, { label: '近期', value: sm.soon || 0, unit: '项' });
      host.appendChild(sum);

      // 日历表
      const card = document.createElement('div');
      card.className = 'card mb-4';
      card.innerHTML = '<div class="card-head"><div class="card-title">' +
        '全年事项（' + items.length + '）</div>' +
        '<div class="card-sub">按截止日期排序</div></div>';

      const sorted = items.slice().sort((a, b) => {
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0;
      });

      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:12%">轨道</th>' +
        '<th style="width:30%">事项</th>' +
        '<th style="width:12%">截止</th>' +
        '<th class="num" style="width:10%">剩余</th>' +
        '<th style="width:10%">紧迫度</th>' +
        '<th style="width:26%">法规依据</th>' +
        '</tr></thead><tbody>';

      sorted.forEach(x => {
        const tone = x.urgency === 'overdue' ? 'bad'
          : x.urgency === 'critical' ? 'warn' : '';
        html += '<tr' + (x.applicable === false ? ' style="opacity:.5"' : '') + '>' +
          '<td><span class="chip">' + Fmt.esc(x.track || '') + '</span></td>' +
          '<td>' + Fmt.esc(x.label || '') +
            (x.consequence ? '<div class="small mute">' + Fmt.esc(x.consequence) + '</div>' : '') +
            (x.applicable === false ? '<div class="small mute">本年不适用</div>' : '') +
            '</td>' +
          '<td class="mono small">' + Fmt.esc(x.dueDate || '—') + '</td>' +
          '<td class="num">' + (x.daysLeft != null ? x.daysLeft + ' 天' : '—') + '</td>' +
          '<td>' + (x.urgencyLabel
            ? '<span class="chip' + (tone ? ' ' + tone : '') + '">' +
              Fmt.esc(x.urgencyLabel) + '</span>' : '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc(x.rule || '') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      card.innerHTML += html;
      host.appendChild(card);

      // 倒计时：M5.1 本身已经算好每项的 daysLeft，不必再调别的模块。
      // （曾经这里误调 M5.3 —— 那是「地图航线」，不是倒计时。）
      host.appendChild(this._countdown(d));

      // 条件性事项的触发依据（让用户能核对为什么某项出现或不出现）
      const condCard = document.createElement('div');
      condCard.className = 'card mt-4';
      condCard.innerHTML = '<div class="card-head"><div class="card-title">条件性事项的判定依据</div>' +
        '<div class="card-sub">这些条件决定了日历里多一项还是少一项</div></div>' +
        '<table class="tbl"><tbody>' +
        '<tr><td class="row-label" style="width:34%">CII 评级</td>' +
        '<td>' + Fmt.esc(ctx.ciiRating || '未知') +
        (ctx.ciiRating === 'D' || ctx.ciiRating === 'E'
          ? '　<span class="chip warn">D/E 级，须提交纠正计划</span>'
          : '　<span class="chip">未触发纠正计划要求</span>') + '</td></tr>' +
        '<tr><td class="row-label">本报告期涉及池化</td>' +
        '<td>' + (ctx.hasPooling ? '<span class="chip ok">是</span>' : '<span class="chip">否</span>') +
        '</td></tr>' +
        '</tbody></table>';
      host.appendChild(condCard);

      // 数据缺口
      const gaps = d.dataGaps || [];
      if (gaps.length) {
        const g = document.createElement('div');
        g.className = 'card mt-4';
        g.innerHTML = '<div class="card-head"><div class="card-title">数据缺口（' +
          gaps.length + '）</div></div>' +
          '<table class="tbl"><tbody>' + gaps.map(x =>
            '<tr><td class="small">' + Fmt.esc(typeof x === 'string' ? x
              : (x.what || x.note || JSON.stringify(x))) + '</td></tr>').join('') +
          '</tbody></table>';
        host.appendChild(g);
      }

      // 口径说明
      if (d.ruleNote) {
        const n = document.createElement('div');
        n.className = 'banner info mt-4';
        n.innerHTML = '<span class="banner-icon">i</span><span>' +
          Fmt.esc(d.ruleNote) + '</span>';
        host.appendChild(n);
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
      acts.appendChild(mk('‹ 导出中心', 'm4.export'));
      acts.appendChild(mk('数据接口 →', 'm5.api'));
      host.appendChild(acts);
    },

    /** 从已有结果里摘出 M5.1 需要的 context */
    _buildContext() {
      const ctx = { ciiRating: null, hasPooling: false };

      const annual = AppState.getResult('M1.2');
      if (annual && annual.data && annual.data.ciiAnnual) {
        ctx.ciiRating = annual.data.ciiAnnual.rating || null;
      }

      // 本报告期是否涉及池化：看 M3.3 的推荐组合里是否真有多船
      const pool = AppState.getResult('M3.3');
      if (pool && pool.data && pool.data.recommendedPool) {
        const ships = pool.data.recommendedPool.ships || [];
        ctx.hasPooling = ships.length >= 2;
      }

      return ctx;
    },

    /** 倒计时表：直接消费 M5.1 算好的 daysLeft，不再二次计算 */
    _countdown(d) {
      const card = document.createElement('div');
      card.className = 'card mb-4';

      const items = (d.items || []).filter(x => x.daysLeft != null);
      items.sort((a, b) => a.daysLeft - b.daysLeft);

      let html = '<div class="card-head"><div class="card-title">按紧迫度排序（' +
        items.length + ' 项）</div>' +
        '<div class="card-sub">基准日 ' + Fmt.esc(d.asOf || '') + '　倒计时全部由 M5.1 算出</div></div>';

      if (!items.length) {
        html += '<div class="small dim">没有可算出日期的时限项。</div>';
      } else {
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:10%">轨道</th><th style="width:34%">事项</th>' +
          '<th style="width:14%">截止</th><th class="num" style="width:12%">剩余</th>' +
          '<th style="width:14%">紧迫度</th><th style="width:16%">说明</th>' +
          '</tr></thead><tbody>' + items.map(x => {
            const tone = x.urgency === 'overdue' ? 'bad'
              : x.urgency === 'critical' ? 'warn' : '';
            return '<tr>' +
              '<td><span class="chip">' + Fmt.esc(x.track || '') + '</span></td>' +
              '<td>' + Fmt.esc(x.label || '') + '</td>' +
              '<td class="mono small">' + Fmt.esc(x.dueDate || '—') + '</td>' +
              '<td class="num"><b>' + x.daysLeft + '</b> 天</td>' +
              '<td>' + (x.urgencyLabel
                ? '<span class="chip' + (tone ? ' ' + tone : '') + '">' +
                  Fmt.esc(x.urgencyLabel) + '</span>' : '—') + '</td>' +
              '<td class="small mute">' + Fmt.esc(x.urgencyNote || '') + '</td>' +
              '</tr>';
          }).join('') + '</tbody></table>';
      }

      // 缺日期的那一项单独说明，不含糊带过
      const miss = (d.items || []).filter(x => x.dataMissing && x.applicable);
      if (miss.length) {
        html += '<div class="banner info mt-2"><span class="banner-icon">i</span><span>' +
          miss.map(x => Fmt.esc(x.label) + '：' + Fmt.esc(x.note || '数据库未收录具体日期'))
            .join('；') +
          ' —— 不编造日期，以法规原文或验证方通知为准</span></div>';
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

  window.M5CalendarView = M5CalendarView;
})();
