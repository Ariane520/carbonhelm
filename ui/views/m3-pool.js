/**
 * ui/views/m3-pool.js —— 4.3 池化优化
 *
 * 数据来自 M3.3：
 *   { shipCount, ships[], totals{surplusT,deficitT,netT,...}, poolable,
 *     recommendedPool:{ ships, allocation:{rows, conservation, absorbedT, coverage},
 *                       constraints:{checks,allPass}, exclusions:{...} },
 *     minimalCover, economics{soloPenaltyEur,poolPenaltyEur,savingsEur,savingsPct},
 *     allocationNote, mathNote }
 *
 * 关键：守恒校验必须可视化（三个绿勾来自引擎的 constraints.checks，UI 只显示不判断）。
 */
(function () {
  'use strict';

  const M3PoolView = {
    titleKey: 'nav.m3',
    _ships: null,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">池化优化</h2>' +
        '<p class="page-desc">把多艘船的合规余额放进一个池，盈余抵赤字。' +
        '法规只规定守恒约束，**分配公式属商业谈判**——引擎不替你定价。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m3.pool'));

      const m31 = AppState.getResult('M3.1');
      if (!m31) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = '请先完成「① 赤字计算」';
        host.appendChild(e);
        return;
      }

      // 编队：默认「本船 + 一艘假想的盈余船」
      if (!this._ships) {
        const def = m31.data.decisionInputs.deficitVlsfoe || 0;
        this._ships = [
          { id: 'A', name: '本船', balanceG: m31.data.fuelEu.balanceG },
          { id: 'B', name: '盈余船（示例）', balanceG: Math.abs(m31.data.fuelEu.balanceG) * 2 },
        ];
      }

      // 编队编辑
      const ed = document.createElement('div');
      ed.className = 'card mb-4';
      ed.innerHTML = '<div class="card-head"><div class="card-title">参与池化的船舶</div>' +
        '<div class="card-sub">' + this._ships.length + ' 艘（至少 2 艘）</div></div>';

      let tHtml = '<table class="tbl"><thead><tr>' +
        '<th style="width:8%">#</th><th style="width:24%">名称</th>' +
        '<th class="num" style="width:30%">合规余额（gCO₂e/MJ）</th>' +
        '<th style="width:16%">状态</th><th style="width:10%"></th>' +
        '</tr></thead><tbody>';
      this._ships.forEach((s, i) => {
        tHtml += '<tr>' +
          '<td class="mute small">' + (i + 1) + '</td>' +
          '<td><input class="form-control" data-i="' + i + '" data-k="name" value="' +
            Fmt.esc(s.name) + '"></td>' +
          '<td class="num"><input class="form-control" type="number" step="any" ' +
            'data-i="' + i + '" data-k="balanceG" value="' + s.balanceG + '"></td>' +
          '<td>' + (s.balanceG < 0
            ? '<span class="chip bad">赤字</span>'
            : '<span class="chip ok">盈余</span>') + '</td>' +
          '<td>' + (this._ships.length > 2
            ? '<button class="btn sm ghost" data-del="' + i + '">✕</button>' : '') + '</td>' +
          '</tr>';
      });
      tHtml += '</tbody></table>';
      ed.innerHTML += tHtml;

      const addBtn = document.createElement('button');
      addBtn.className = 'btn sm mt-3';
      addBtn.textContent = '+ 添加船舶';
      addBtn.addEventListener('click', () => {
        this._ships.push({
          id: 'S' + (this._ships.length + 1),
          name: '船 ' + (this._ships.length + 1),
          balanceG: 0,
        });
        this.mount(this._host);
      });
      ed.appendChild(addBtn);
      host.appendChild(ed);

      // 绑输入
      ed.querySelectorAll('input[data-i]').forEach(inp => {
        inp.addEventListener('change', () => {
          const i = Number(inp.getAttribute('data-i'));
          const k = inp.getAttribute('data-k');
          this._ships[i][k] = (k === 'balanceG') ? Number(inp.value) : inp.value;
          this.mount(this._host);
        });
      });
      ed.querySelectorAll('button[data-del]').forEach(b => {
        b.addEventListener('click', () => {
          this._ships.splice(Number(b.getAttribute('data-del')), 1);
          this.mount(this._host);
        });
      });

      // 跑 M3.3
      let r;
      try {
        r = Core.run('M3.3', { ships: this._ships.map(s => ({
          id: s.id, name: s.name, balanceG: s.balanceG,
        })) });
      } catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner warn';
        b.innerHTML = '<span class="banner-icon">!</span><span>' +
          Fmt.esc('池化计算失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M3.3', r);
      const d = r.data;

      // 总量
      const tot = d.totals || {};
      const sum = document.createElement('div');
      sum.className = 'grid grid-4 mb-4';
      StatCard.render(sum, { label: '盈余合计', value: Fmt.num(tot.surplusT, 2), unit: 'tVLSFOe' });
      StatCard.render(sum, { label: '赤字合计', value: Fmt.num(tot.deficitT, 2), unit: 'tVLSFOe' });
      StatCard.render(sum, { label: '净头寸', value: Fmt.signed(tot.netT, 2), unit: 'tVLSFOe' });
      StatCard.render(sum, {
        label: '可否成池',
        value: d.poolable ? '可以' : '不可以', unit: null,
        note: d.poolable ? '满足成池条件' : '合计余额须为正',
      });
      host.appendChild(sum);

      if (!d.poolable) {
        WarningBanner.show(host, 'warn',
          '本编队不满足成池条件（合计余额须为正）。把更多盈余船加进来再试。');
        return;
      }

      // 推荐组合
      const rp = d.recommendedPool || {};
      const al = rp.allocation || {};

      const recCard = document.createElement('div');
      recCard.className = 'card mb-4';
      recCard.innerHTML = '<div class="card-head"><div class="card-title">推荐组合</div>' +
        '<div class="card-sub">' + (rp.ships || []).length + ' 艘</div></div>';

      // 覆盖状态
      if (al.coverage) {
        recCard.innerHTML += '<div class="banner ' +
          (al.coverage === 'full' ? 'ok' : 'warn') + '"><span class="banner-icon">' +
          (al.coverage === 'full' ? '✓' : '!') + '</span><span>' +
          Fmt.esc(al.coverageNote || ('覆盖程度：' + al.coverage)) + '</span></div>';
      }

      // 分配表
      if ((al.rows || []).length) {
        recCard.innerHTML += '<div class="small mute mb-2">分配</div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:24%">船舶</th>' +
          '<th class="num" style="width:20%">分配前</th>' +
          '<th class="num" style="width:20%">分配后</th>' +
          '<th class="num" style="width:18%">变化</th>' +
          '<th style="width:18%">角色</th></tr></thead><tbody>' +
          al.rows.map(x => {
            const before = x.before != null ? x.before : (x.beforeG != null ? x.beforeG : null);
            const after = x.after != null ? x.after : (x.afterG != null ? x.afterG : null);
            const delta = (before != null && after != null) ? (after - before) : null;
            return '<tr>' +
              '<td>' + Fmt.esc(x.name || x.id) + '</td>' +
              '<td class="num">' + Fmt.num(before, 0) + '</td>' +
              '<td class="num">' + Fmt.num(after, 0) + '</td>' +
              '<td class="num">' + (delta != null ? Fmt.signed(delta, 0) : '—') + '</td>' +
              '<td class="small">' + Fmt.esc(x.role || (x.status === 'surplus' ? '让出' : '吸收')) + '</td>' +
              '</tr>';
          }).join('') +
          '</tbody></table>';
      }

      // 守恒校验（关键）
      const cons = rp.constraints || {};
      const checks = cons.checks || [];
      if (checks.length) {
        const c = document.createElement('div');
        c.className = 'mt-3';
        c.innerHTML = '<div class="small mute mb-2">守恒校验</div>';
        const box = document.createElement('div');
        box.className = 'banner ' + (cons.allPass ? 'ok' : 'danger');
        box.innerHTML = '<span class="banner-icon">' + (cons.allPass ? '✓' : '⊘') + '</span>' +
          '<span>' + (cons.allPass ? '三条约束全部通过' : '存在未通过的约束') + '</span>';
        c.appendChild(box);

        let chkHtml = '<table class="tbl"><tbody>' + checks.map(x =>
          '<tr><td style="width:10%">' + (x.pass
            ? '<span class="chip ok">✓</span>' : '<span class="chip bad">✕</span>') + '</td>' +
          '<td style="width:34%">' + Fmt.esc(x.label || x.id || '') + '</td>' +
          '<td class="small dim">' + Fmt.esc(x.note || '') + '</td></tr>').join('') +
          '</tbody></table>';
        const cw = document.createElement('div');
        cw.innerHTML = chkHtml;
        c.appendChild(cw);
        recCard.appendChild(c);
      }

      // 分配前后总额不变（守恒的直接证据）
      if (al.sumBeforeG != null && al.sumAfterG != null) {
        const eq = Math.abs(al.sumBeforeG - al.sumAfterG) < 1e-6;
        const s = document.createElement('div');
        s.className = 'small mt-2';
        s.innerHTML = '<span class="mute">池内余额合计：</span>' +
          '分配前 ' + Fmt.num(al.sumBeforeG, 0) +
          ' → 分配后 ' + Fmt.num(al.sumAfterG, 0) +
          (eq ? '　<span class="chip ok">守恒</span>'
              : '　<span class="chip bad">不守恒</span>');
        recCard.appendChild(s);
      }

      host.appendChild(recCard);

      // 经济性
      const ec = d.economics;
      if (ec) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">经济性对比</div></div>' +
          '<div class="grid grid-3">' +
          mini('各自缴罚金', Fmt.num(ec.soloPenaltyEur, 0) + ' EUR', null) +
          mini('成池后罚金', Fmt.num(ec.poolPenaltyEur, 0) + ' EUR', null) +
          mini('节省', Fmt.num(ec.savingsEur, 0) + ' EUR',
               ec.savingsPct != null ? ('降 ' + Fmt.num(ec.savingsPct, 1) + '%') : null) +
          '</div>' +
          (ec.note ? '<div class="small mute mt-2">' + Fmt.esc(ec.note) + '</div>' : '');
        host.appendChild(card);
      }

      // 最小覆盖集
      const mc = d.minimalCover;
      if (mc && (mc.ships || []).length) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">最小覆盖集</div>' +
          '<div class="card-sub">让「' + Fmt.esc(mc.target || '') + '」合规所需的最少船舶</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th>船舶</th><th class="num">盈余</th></tr></thead><tbody>' +
          mc.ships.map(x => '<tr><td>' + Fmt.esc(x.name || x.id) + '</td>' +
            '<td class="num">' + Fmt.num(x.surplusT, 2) + ' tVLSFOe</td></tr>').join('') +
          '</tbody></table>' +
          (mc.note ? '<div class="small mute mt-2">' + Fmt.esc(mc.note) + '</div>' : '');
        host.appendChild(card);
      }

      // 口径说明
      if (d.allocationNote || d.mathNote) {
        const card = document.createElement('div');
        card.className = 'card mt-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">口径说明</div></div>' +
          (d.allocationNote ? '<div class="small mb-2">' + Fmt.esc(d.allocationNote) + '</div>' : '') +
          (d.mathNote ? '<div class="small dim">' + Fmt.esc(d.mathNote) + '</div>' : '');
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
      acts.appendChild(mk('② 三选一', 'm3.choose'));
      acts.appendChild(mk('④ 建议', 'm3.advice'));
      host.appendChild(acts);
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

  window.M3PoolView = M3PoolView;
})();
