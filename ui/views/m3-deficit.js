/**
 * ui/views/m3-deficit.js —— 4.1 赤字计算
 *
 * 数据来自 M3.1：
 *   { year, compliant, fuelEu:{...}, tracks:{ets,fuelEu,cii}, issues[3],
 *     decisionInputs, formatted:{headline, rows[8]} }
 *
 * 这一页回答「我到底差多少」——
 * issues 数组列出三轨各自的缺口，cash 是折成钱的量级。
 */
(function () {
  'use strict';

  const M3DeficitView = {
    titleKey: 'nav.m3',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">赤字计算</h2>' +
        '<p class="page-desc">把年度三轨结果摊开，看清楚各自差多少、折成钱是多少。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m3'));

      // 需要 M1.2
      const annual = AppState.getResult('M1.2');
      if (!annual) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = '需要先完成年度汇总。';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去算账 →';
        b.addEventListener('click', () => Router.go('m1'));
        host.appendChild(b);
        return;
      }

      let r;
      try { r = Core.run('M3.1', { result: annual }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('赤字计算失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        if (r.detail) {
          const pre = document.createElement('pre');
          pre.className = 'mono small';
          pre.textContent = JSON.stringify(r.detail, null, 2);
          host.appendChild(pre);
        }
        return;
      }
      AppState.setResult('M3.1', r);
      const d = r.data;

      // 决策头条
      const hl = document.createElement('div');
      hl.className = 'card mb-4';
      hl.style.borderLeft = '4px solid ' + (d.compliant ? 'var(--c-good)' : 'var(--c-bad)');
      hl.innerHTML = '<div class="card-head"><div class="card-title">' + Fmt.esc(d.year) + ' 年度结论</div>' +
        '<div class="card-sub">' + (d.compliant ? '合规' : '不合规') + '</div></div>' +
        '<div style="font-size:var(--fs-lg);font-weight:600">' +
        Fmt.esc(d.formatted.headline || '—') + '</div>';
      host.appendChild(hl);

      // 三轨关键量
      const grid = document.createElement('div');
      grid.className = 'grid grid-3';
      StatCard.render(grid, {
        label: 'EU ETS 应缴', value: Fmt.num(d.tracks.ets.applicableT, 1), unit: 'tCO2e',
        track: 'ets', note: '成本 ' + Fmt.num(d.tracks.ets.costEur, 0) + ' EUR',
      });
      StatCard.render(grid, {
        label: 'FuelEU 赤字', value: Fmt.num(d.tracks.fuelEu.deficitVlsfoe, 2), unit: 'tVLSFOe',
        track: 'fueleu', note: '罚金 ' + Fmt.num(d.tracks.fuelEu.penaltyEur, 0) + ' EUR',
      });
      StatCard.render(grid, {
        label: 'CII 评级', value: d.tracks.cii.rating || '—', unit: null,
        track: 'cii', note: '比值 ' + Fmt.num(d.tracks.cii.ratio, 3) +
          (d.tracks.cii.needsCorrectionPlan ? '　需纠正计划' : ''),
      });
      host.appendChild(grid);

      // 问题清单
      const issues = d.issues || [];
      if (issues.length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">问题清单（' +
          issues.length + ' 项）</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:14%">轨道</th><th style="width:16%">类型</th>' +
          '<th class="num" style="width:18%">量</th>' +
          '<th class="num" style="width:18%">折钱</th>' +
          '<th style="width:34%">可解于</th></tr></thead><tbody>' +
          issues.map(x => '<tr>' +
            '<td><span class="chip">' + Fmt.esc(x.track) + '</span></td>' +
            '<td class="small">' + Fmt.esc(x.type || '—') + '</td>' +
            '<td class="num">' + Fmt.num(x.amount, 3) + ' <span class="small mute">' +
              Fmt.esc(x.unit || '') + '</span></td>' +
            '<td class="num">' + (x.cash != null ? Fmt.num(x.cash, 0) + ' EUR' : '—') + '</td>' +
            '<td class="small dim">' + Fmt.esc((x.solvableBy || []).join(' / ')) +
              (x.note ? '<div class="small mute">' + Fmt.esc(x.note) + '</div>' : '') + '</td>' +
            '</tr>').join('') +
          '</tbody></table>';
        host.appendChild(card);
      }

      // 明细行
      const rows = (d.formatted && d.formatted.rows) || [];
      if (rows.length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">逐项明细</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:36%">指标</th><th class="num" style="width:30%">值</th>' +
          '<th style="width:34%">说明</th></tr></thead><tbody>' +
          rows.map(x => '<tr>' +
            '<td class="row-label">' + Fmt.esc(x.label) + '</td>' +
            '<td class="num">' + Fmt.esc(x.value != null ? String(x.value) : '—') + '</td>' +
            '<td class="small dim">' + Fmt.esc(x.note || '') + '</td>' +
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
      const b1 = mk('② 三选一 →', 'm3.choose');
      b1.className = 'btn primary';
      acts.appendChild(b1);
      acts.appendChild(mk('③ 池化优化', 'm3.pool'));
      acts.appendChild(mk('④ 建议', 'm3.advice'));
      acts.appendChild(mk('‹ 回算账', 'm1'));
      host.appendChild(acts);
    },

    _tabs(active) {
      const TABS = [
        { k: 'm3',          label: '① 赤字计算' },
        { k: 'm3.choose',   label: '② 三选一' },
        { k: 'm3.pool',     label: '③ 池化优化' },
        { k: 'm3.advice',   label: '④ 建议' },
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

  window.M3DeficitView = M3DeficitView;
})();
