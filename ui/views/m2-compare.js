/**
 * ui/views/m2-compare.js —— 3.2 并排对比
 *
 * 三列：方案 A | 指标 | 方案 B
 *
 * 数据来自 M2.2，rows 的真实结构是：
 *   { key, label, unit, better, a:{raw,display}, b:{raw,display},
 *     diff:{abs,pct,display}, level, winner, note }
 *
 * 关键：假设不一致时顶部警示 —— 差异可能全来自假设，不是方案本身。
 * 这条由引擎的 assumptionsDiff 给出，UI 不自己判断。
 */
(function () {
  'use strict';

  const M2CompareView = {
    titleKey: 'nav.m2',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">并排对比</h2>' +
        '<p class="page-desc">两个方案逐项对照。引擎给出的「优劣」只针对成本、排放与评级，' +
        '不含运力等方案外的因素。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m2.compare'));

      const draft = AppState.getDraft('compare') || {};
      let list = [];
      try {
        const r = Core.run('M5.4', { action: 'list', limit: 100 });
        if (r.ok) list = r.data.scenarios || [];
      } catch (e) { /* ignore */ }

      if (list.length < 2) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = '至少需要 2 个已保存方案才能对比';
        host.appendChild(e);
        return;
      }

      let aId = draft.a, bId = draft.b;
      const ids = list.map(x => x.id);
      // 草稿里的 id 可能已被删除 → 失效时回退到前两个
      if (ids.indexOf(aId) < 0) aId = ids[0];
      if (ids.indexOf(bId) < 0 || bId === aId) {
        const alt = ids.filter(id => id !== aId);
        bId = alt.length ? alt[0] : ids[0];
      }
      AppState.setDraft('compare', { a: aId, b: bId });

      // 选择器
      const picker = document.createElement('div');
      picker.className = 'card mb-4';
      const pgrid = document.createElement('div');
      pgrid.className = 'grid grid-2';

      const mkSel = (label, cur, onPick) => {
        const w = document.createElement('div');
        w.innerHTML = '<div class="small dim mb-2">' + Fmt.esc(label) + '</div>';
        const sel = document.createElement('select');
        sel.className = 'form-control';
        list.forEach(x => {
          const o = document.createElement('option');
          o.value = x.id;
          const cost = (x.snapshot && x.snapshot.totalCostEur != null) ? x.snapshot.totalCostEur
            : (x.totalCostEur != null ? x.totalCostEur : null);
          o.textContent = (x.name || x.id) +
            (cost != null ? ' · ' + Fmt.num(cost, 0) + ' EUR' : '');
          if (x.id === cur) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', () => onPick(sel.value));
        w.appendChild(sel);
        return w;
      };

      pgrid.appendChild(mkSel('方案 A', aId, v => {
        AppState.setDraft('compare', { a: v, b: bId }); this.mount(this._host);
      }));
      pgrid.appendChild(mkSel('方案 B', bId, v => {
        AppState.setDraft('compare', { a: aId, b: v }); this.mount(this._host);
      }));
      picker.appendChild(pgrid);

      const swap = document.createElement('button');
      swap.className = 'btn sm mt-3';
      swap.textContent = '⇄ 交换 A/B';
      swap.addEventListener('click', () => {
        AppState.setDraft('compare', { a: bId, b: aId });
        this.mount(this._host);
      });
      picker.appendChild(swap);
      host.appendChild(picker);

      // 跑 M2.2
      let cmp;
      try { cmp = Core.run('M2.2', { a: aId, b: bId }); }
      catch (e) { cmp = { ok: false, code: 'THROWN', message: e.message }; }

      if (!cmp.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('对比失败：' + (cmp.message || cmp.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M2.2', cmp);
      const d = cmp.data;

      // ---------- 假设一致性 ----------
      const ad = d.assumptionsDiff;
      if (ad && ad.checked === false) {
        WarningBanner.show(host, 'info',
          '无法核对假设一致性：' + (ad.reason || '未提供假设清单'));
      } else if (ad && ad.consistent === false && (ad.diffs || []).length) {
        const KEY = ['euaPrice', 'penaltyRate', 'fuelPrice', 'gwpBasis', 'sfoc'];
        const hasKey = ad.diffs.some(x => KEY.indexOf(x.id) >= 0);
        const text = '两侧假设不一致（' + ad.diffs.length + ' 项）：' +
          ad.diffs.map(x => (x.label || x.id) + ' ' +
            (x.a == null ? '（缺）' : x.a) + ' → ' + x.b).join('；') +
          (hasKey ? '　—— 关键假设不同，差异不能全部归因于方案本身' : '');
        WarningBanner.show(host, hasKey ? 'danger' : 'warn', text, [{
          label: '查看假设比对',
          onClick: () => TraceDrawer.open('假设比对', [], { html: this._assumpHtml(ad) }),
        }]);
      } else if (ad && ad.consistent === true) {
        WarningBanner.show(host, 'ok',
          '两侧假设一致（' + ad.totalA + ' 项）—— 差异可归因于方案本身');
      }

      // ---------- 对比表 ----------
      // 上方：输入；下方：结果
      const IN_KEYS = ['category', 'size', 'routeId', 'fuel', 'speedKn', 'month', 'year',
                       'buildYear', 'iceClass', 'isRfnbo', 'voyageCount'];
      const inRows = [], outRows = [];
      (d.rows || []).forEach(x => {
        (IN_KEYS.indexOf(x.key) >= 0 ? inRows : outRows).push(x);
      });

      const tbl = document.createElement('div');
      tbl.className = 'card';
      tbl.style.padding = '0';
      tbl.style.overflow = 'hidden';

      const nameA = (d.a && d.a.name) || '方案 A';
      const nameB = (d.b && d.b.name) || '方案 B';

      let html = '<table class="tbl cmp-tbl"><thead><tr>' +
        '<th class="side-a right">' + Fmt.esc(nameA) + '</th>' +
        '<th class="center">指标</th>' +
        '<th>' + Fmt.esc(nameB) + '</th>' +
        '</tr></thead><tbody>';

      if (inRows.length) {
        html += '<tr class="grp"><td colspan="3">输入</td></tr>';
        inRows.forEach(x => { html += this._row(x); });
      }
      if (outRows.length) {
        html += '<tr class="grp"><td colspan="3">结果</td></tr>';
        outRows.forEach(x => { html += this._row(x); });
      }
      html += '</tbody></table>';
      tbl.innerHTML = html;
      host.appendChild(tbl);

      // 结论条
      const total = (d.rows || []).find(x => x.key === 'totalCostEur');
      if (total && total.diff) {
        const s = document.createElement('div');
        s.className = 'card mt-3';
        s.innerHTML = '<div class="card-head"><div class="card-title">总成本对比</div></div>' +
          '<div class="grid grid-3">' +
          mini(nameA, total.a ? total.a.display : '—', null) +
          mini('差异', total.diff.display, null) +
          mini(nameB, total.b ? total.b.display : '—',
               total.winner ? ('更优：' + (total.winner === 'a' ? nameA : nameB)) : null) +
          '</div>';
        host.appendChild(s);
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
      acts.appendChild(mk('③ 差异高亮', 'm2.diff'));
      acts.appendChild(mk('④ 预设对比', 'm2.preset'));
      acts.appendChild(mk('‹ 返回方案库', 'm2'));
      host.appendChild(acts);
    },

    _row(x) {
      const aDisp = (x.a && x.a.display != null) ? x.a.display : '—';
      const bDisp = (x.b && x.b.display != null) ? x.b.display : '—';
      const diffDisp = (x.diff && x.diff.display) ? x.diff.display : '';

      // 着色：按引擎给的 level（consistent/minor/notable/major）
      let cls = '';
      if (x.level === 'major' || x.level === 'notable') cls = 'diff-up';
      else if (diffDisp && x.winner) cls = 'diff-flat';

      return '<tr>' +
        '<td class="side-a right num">' + Fmt.esc(aDisp) + '</td>' +
        '<td class="center row-label">' + Fmt.esc(x.label || x.key || '') +
          (x.unit ? '<div class="small mute">' + Fmt.esc(x.unit) + '</div>' : '') + '</td>' +
        '<td class="num ' + cls + '">' + Fmt.esc(bDisp) +
          (diffDisp ? '<div class="small mute">' + Fmt.esc(diffDisp) + '</div>' : '') +
        '</td></tr>';
    },

    _assumpHtml(ad) {
      let html = '<div class="small mute mb-2">A 侧 ' + (ad.totalA || 0) +
        ' 项 / B 侧 ' + (ad.totalB || 0) + ' 项，差异 ' + ad.diffs.length + ' 项</div>';
      html += '<table class="tbl"><thead><tr>' +
        '<th>假设</th><th class="num">A</th><th class="num">B</th><th>比对方</th>' +
        '</tr></thead><tbody>';
      ad.diffs.forEach(x => {
        html += '<tr><td>' + Fmt.esc(x.label || x.id) + '</td>' +
          '<td class="num">' + Fmt.esc(x.a == null ? '（缺）' : String(x.a)) + '</td>' +
          '<td class="num">' + Fmt.esc(String(x.b)) + '</td>' +
          '<td class="small mono">' + Fmt.esc(x.comparedBy || '') + '</td></tr>';
      });
      html += '</tbody></table>';
      return html;
    },

    _tabs(active) {
      const TABS = [
        { k: 'm2',         label: '① 方案库' },
        { k: 'm2.compare', label: '② 并排对比' },
        { k: 'm2.diff',    label: '③ 差异高亮' },
        { k: 'm2.preset',  label: '④ 预设对比' },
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

  window.M2CompareView = M2CompareView;
})();
