/**
 * ui/views/m3-choose.js —— 4.2 三选一
 *
 * 三条路：交罚金 / 换燃料 / 池化。
 * （FuelEU 的 borrowing 上限只有当期限值的 2%，是补充手段，不是主选项；
 *   换燃料才是唯一的结构性解法。）
 *
 * 关键立场：**不给综合评分**。
 * 规则库明写「权重取决于船东风险偏好，应由 UI 让用户调」。
 * 所以引擎返回的是 recommendation.facts（决策事实）与 missing（缺什么才能判断），
 * UI 原样呈现 + 让用户勾偏好，只显示「信息完整度」，不打分。
 */
(function () {
  'use strict';

  const M3ChooseView = {
    titleKey: 'nav.m3',
    _prefs: {},

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">三选一</h2>' +
        '<p class="page-desc">三条履约路各有取舍。**引擎不替你选**——' +
        '权重取决于你的风险偏好。下面列出决策事实，你自己判断。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m3.choose'));

      const m31 = AppState.getResult('M3.1');
      if (!m31) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = '请先完成「① 赤字计算」';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去赤字计算 →';
        b.addEventListener('click', () => Router.go('m3'));
        host.appendChild(b);
        return;
      }

      let r;
      try {
        r = Core.run('M3.2', { deficit: m31, options: this._buildOptions() });
      } catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('三选一失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M3.2', r);
      const d = r.data;

      // 无需动作
      if (d.noActionNeeded) {
        WarningBanner.show(host, 'ok', '本年度无需履约动作（' +
          (d.deficit ? '赤字为零或合规' : '') + '）');
      }

      // 赤字摘要
      const df = d.deficit || {};
      const sum = document.createElement('div');
      sum.className = 'card mb-4';
      sum.innerHTML = '<div class="card-head"><div class="card-title">待解决的赤字</div></div>' +
        '<div class="grid grid-3">' +
        mini('赤字量', Fmt.num(df.deficitVlsfoe, 2) + ' tVLSFOe', null) +
        mini('整额罚金', Fmt.num(df.penaltyEur, 0) + ' EUR', '若不采取任何动作') +
        mini('强度缺口', Fmt.num(df.gapIntensity, 3) + ' gCO2e/MJ', null) +
        '</div>';
      host.appendChild(sum);

      // 三个选项卡片
      const opts = d.options || [];
      const grid = document.createElement('div');
      grid.className = 'grid grid-3';

      // 按 cost 从低到高排（order 字段是引擎给的顺序）
      opts.slice().sort((a, b) => (a.order || 0) - (b.order || 0)).forEach(o => {
        const card = document.createElement('div');
        card.className = 'card';
        card.style.cssText = 'display:flex;flex-direction:column';

        const available = o.available !== false;
        if (!available) card.style.opacity = '.6';

        let html = '<div class="card-head"><div class="card-title">' +
          Fmt.esc(o.label || o.id) + '</div>' +
          (available ? '' : '<span class="chip warn">不可行</span>') + '</div>';

        // 成本
        html += '<div style="font-size:var(--fs-xl);font-weight:600;margin-bottom:var(--sp-1)">' +
          Fmt.num(o.cost ? o.cost.eur : null, 0) +
          '<span class="stat-unit">' + Fmt.esc((o.cost && o.cost.unit) || 'EUR') + '</span></div>';

        if (o.cost && o.cost.formula) {
          html += '<div class="small mute mono mb-2" style="word-break:break-all">' +
            Fmt.esc(o.cost.formula) + '</div>';
        }

        // 成本构成
        if (o.cost && (o.cost.breakdown || []).length) {
          html += '<table class="tbl small mb-2"><tbody>' +
            o.cost.breakdown.map(x => '<tr><td class="row-label" style="width:56%">' +
              Fmt.esc(x.label || x.key || '') + '</td>' +
              '<td class="num">' + Fmt.esc(x.display != null ? x.display
                : Fmt.num(x.value, 0) + ' ' + (x.unit || '')) + '</td></tr>').join('') +
            '</tbody></table>';
        }

        // 时间
        if (o.time) {
          html += '<div class="small mb-2"><span class="mute">时间：</span>' +
            Fmt.esc(String(o.time.months != null ? o.time.months + ' 个月' : '—')) +
            (o.time.note ? '<div class="small mute">' + Fmt.esc(o.time.note) + '</div>' : '') +
            '</div>';
        }

        // 结构性
        html += '<div class="small mb-2"><span class="mute">能否从源头解决：</span>' +
          (o.structural && o.structural.solves ? '能' : '不能') +
          (o.structural && o.structural.note
            ? '<div class="small mute">' + Fmt.esc(o.structural.note) + '</div>' : '') +
          '</div>';

        // 何时最合适
        if (o.whenBest) {
          html += '<div class="small mb-2"><span class="mute">适用情形：</span>' +
            Fmt.esc(o.whenBest) + '</div>';
        }

        // 风险
        if ((o.risks || []).length) {
          html += '<div class="small mb-2"><span class="mute">风险：</span><ul style="margin:2px 0 0 16px;padding:0">' +
            o.risks.map(x => '<li>' + Fmt.esc(typeof x === 'string' ? x : (x.text || '')) + '</li>')
              .join('') + '</ul></div>';
        }

        // 次年提示
        if (o.nextYearHint) {
          html += '<div class="small mute mb-2">' + Fmt.esc(o.nextYearHint) + '</div>';
        }

        // 选它
        const btn = document.createElement('button');
        btn.className = 'btn primary mt-auto';
        btn.textContent = '选这个';
        btn.disabled = !available;
        btn.addEventListener('click', () => {
          AppState.setDraft('m3choice', { optionId: o.id });
          WarningBanner.global('ok', '已选「' + (o.label || o.id) + '」；' +
            '这只是一个记录，正式决策请结合下方决策事实');
        });
        card.innerHTML = html;
        card.appendChild(btn);
        grid.appendChild(card);
      });
      host.appendChild(grid);

      // 决策事实（引擎给的 recommendation）
      const rec = d.recommendation || {};
      if (rec.text || (rec.facts || []).length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">决策事实</div>' +
          '<div class="card-sub">不是建议，是判断依据</div></div>' +
          (rec.text ? '<div class="mb-2">' + Fmt.esc(rec.text) + '</div>' : '') +
          ((rec.facts || []).length
            ? '<table class="tbl"><tbody>' + rec.facts.map(f =>
                '<tr><td style="width:18%"><span class="chip">' +
                Fmt.esc(f.type || '') + '</span></td>' +
                '<td>' + Fmt.esc(f.text || '') + '</td></tr>').join('') + '</tbody></table>'
            : '');
        host.appendChild(card);
      }

      // 缺什么才能判断（missing）
      const missing = d.missing || [];
      if (missing.length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">' +
          '还缺 ' + missing.length + ' 项信息</div>' +
          '<div class="card-sub">补齐后才能做更确定的判断</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:30%">缺什么</th><th style="width:18%">涉及</th>' +
          '<th style="width:30%">为什么重要</th><th style="width:22%">怎么补</th>' +
          '</tr></thead><tbody>' + missing.map(x =>
            '<tr><td>' + Fmt.esc(x.what || '') + '</td>' +
            '<td class="small">' + Fmt.esc((x.which || []).join(' / ')) + '</td>' +
            '<td class="small dim">' + Fmt.esc(x.why || '') + '</td>' +
            '<td class="small mono">' + Fmt.esc(x.canFix || '') + '</td></tr>').join('') +
          '</tbody></table>';
        host.appendChild(card);
      }

      // 对比矩阵
      const matrix = d.matrix || [];
      if (matrix.length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">对比矩阵</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:18%">方案</th><th class="num" style="width:14%">成本</th>' +
          '<th class="num" style="width:12%">耗时</th>' +
          '<th style="width:12%">结构性解决</th>' +
          '<th style="width:22%">成本说明</th>' +
          '<th style="width:22%">备注</th></tr></thead><tbody>' +
          matrix.map(x => '<tr>' +
            '<td>' + Fmt.esc(x.label || x.id) + '</td>' +
            '<td class="num"><b>' + Fmt.num(x.costEur, 0) + '</b>' +
              (x.costBreakEven ? '<div class="small mute">盈亏平衡 ' +
                Fmt.num(x.costBreakEven, 0) + '</div>' : '') + '</td>' +
            '<td class="num">' + Fmt.esc(x.months != null ? x.months + ' 月' : '—') + '</td>' +
            '<td>' + (x.structural ? '<span class="chip ok">能</span>'
              : '<span class="chip">不能</span>') + '</td>' +
            '<td class="small dim">' + Fmt.esc(x.costNote || '') +
              (x.excludesCapex ? '<div class="small mute">不含资本支出</div>' : '') + '</td>' +
            '<td class="small dim">' + Fmt.esc(x.structuralNote || x.monthsNote || '') + '</td>' +
            '</tr>').join('') +
          '</tbody></table>';
        host.appendChild(card);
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
      acts.appendChild(mk('① 赤字计算', 'm3'));
      acts.appendChild(mk('③ 池化优化', 'm3.pool'));
      acts.appendChild(mk('④ 建议', 'm3.advice'));
      host.appendChild(acts);
    },

    _buildOptions() {
      // 引擎支持的选项开关
      return {
        banking: { enabled: true },
        pooling: { enabled: true },
      };
    },

    _tabs(active) {
      const TABS = [
        { k: 'm3',        label: '① 赤字计算' },
        { k: 'm3.choose', label: '② 三选一' },
        { k: 'm3.pool',   label: '③ 池化优化' },
        { k: 'm3.advice', label: '④ 建议' },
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

  function mini(label, value, note) {
    return '<div class="card" style="padding:var(--sp-2) var(--sp-3)">' +
      '<div class="small mute">' + Fmt.esc(label) + '</div>' +
      '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.esc(value) + '</div>' +
      (note ? '<div class="small mute">' + Fmt.esc(note) + '</div>' : '') +
      '</div>';
  }

  window.M3ChooseView = M3ChooseView;
})();
