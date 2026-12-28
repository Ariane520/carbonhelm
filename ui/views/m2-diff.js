/**
 * ui/views/m2-diff.js —— 3.3 差异高亮
 *
 * M2.3 比 M2.2 多的是「判断」：
 *   level（worsened/improved/same）、vsBase、color{hex,name,meaning}、
 *   mark{icon,text}、advice（一句话该怎么说）
 *
 * 这一页把这些直接呈现出来，并按差异幅度排序。
 */
(function () {
  'use strict';

  const M2DiffView = {
    titleKey: 'nav.m2',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">差异高亮</h2>' +
        '<p class="page-desc">把两个方案的差异按幅度排序，逐条给出判断依据。' +
        '颜色与箭头由引擎的规则库决定，UI 只负责显示。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m2.diff'));

      // 取 M2.2 结果；若「并排对比」草稿已换成另外两个方案，旧结果作废 → 按草稿重算
      let cmp = AppState.getResult('M2.2');
      const draftCmp = AppState.getDraft('compare') || {};
      if (cmp && cmp.ok && draftCmp.a && draftCmp.b &&
          (cmp.data.a.id !== draftCmp.a || cmp.data.b.id !== draftCmp.b)) {
        cmp = null;
      }
      if (!cmp && draftCmp.a && draftCmp.b && draftCmp.a !== draftCmp.b) {
        try {
          const rr = Core.run('M2.2', { a: draftCmp.a, b: draftCmp.b });
          if (rr && rr.ok) { AppState.setResult('M2.2', rr); cmp = rr; }
        } catch (e) { /* 忽略 → 走空状态 */ }
      }
      if (!cmp) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = '请先在「② 并排对比」里选好两个方案';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去并排对比 →';
        b.addEventListener('click', () => Router.go('m2.compare'));
        host.appendChild(b);
        return;
      }

      // 跑 M2.3
      let r;
      try { r = Core.run('M2.3', { comparison: cmp }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('差异分析失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M2.3', r);
      const d = r.data;

      const rows = d.sorted || d.rows || [];
      const nameA = (cmp.data.a && cmp.data.a.name) || '方案 A';
      const nameB = (cmp.data.b && cmp.data.b.name) || '方案 B';

      // 概览（按引擎 M2.3 的分档统计：improved / worsened / normal / negligible / missing）
      const c = d.counts || {};
      const cnt = {
        worsened: c.worsened || 0,
        improved: c.improved || 0,
        same: (c.negligible || 0) + (c.normal || 0),
        missing: c.missing || 0
      };

      const ov = document.createElement('div');
      ov.className = 'card mb-4';
      ov.innerHTML = '<div class="card-head"><div class="card-title">概览</div>' +
        '<div class="card-sub">基准：' + Fmt.esc(d.focus === 'a' ? nameA : nameB) + '</div></div>' +
        '<div class="grid grid-3">' +
        mini('变差', cnt.worsened + ' 项', '#dc2626') +
        mini('变好', cnt.improved + ' 项', '#16a34a') +
        mini('无变化', cnt.same + ' 项', '#94a3b8') +
        (cnt.missing ? mini('缺数据', cnt.missing + ' 项', '#64748b') : '') +
        '</div>' +
        (d.summary && d.summary.headline
          ? '<div class="small dim mt-2">' + Fmt.esc(d.summary.headline) + '</div>' : '');
      host.appendChild(ov);

      // 明细表
      const tbl = document.createElement('div');
      tbl.className = 'card';
      tbl.style.padding = '0';
      tbl.style.overflow = 'hidden';

      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:20%">指标</th>' +
        '<th class="num" style="width:14%">' + Fmt.esc(nameA) + '</th>' +
        '<th class="num" style="width:14%">' + Fmt.esc(nameB) + '</th>' +
        '<th style="width:16%">差异</th>' +
        '<th style="width:10%">判断</th>' +
        '<th style="width:26%">说明</th>' +
        '</tr></thead><tbody>';

      rows.forEach(x => {
        const color = (x.color && x.color.hex) ? x.color.hex : '#94a3b8';
        const mark = x.mark || {};
        const aD = (x.a && x.a.display != null) ? x.a.display : '—';
        const bD = (x.b && x.b.display != null) ? x.b.display : '—';
        const dD = (x.diff && x.diff.display) ? x.diff.display : '';

        html += '<tr>' +
          '<td>' + Fmt.esc(x.label || x.key) +
            (x.unit ? '<div class="small mute">' + Fmt.esc(x.unit) + '</div>' : '') + '</td>' +
          '<td class="num">' + Fmt.esc(aD) + '</td>' +
          '<td class="num">' + Fmt.esc(bD) + '</td>' +
          '<td class="small" style="color:' + color + '"><b>' + Fmt.esc(dD) + '</b>' +
            (x.diff && x.diff.pct != null
              ? '<div class="small mute">' + Fmt.signedPct(x.diff.pct) + '</div>' : '') + '</td>' +
          '<td><span style="color:' + color + ';font-weight:600">' +
            Fmt.esc((mark.icon || '') + ' ' + (mark.text || x.level || '')) + '</span></td>' +
          '<td class="small dim">' + Fmt.esc(x.advice || x.note || '') + '</td>' +
          '</tr>';
      });

      html += '</tbody></table>';
      tbl.innerHTML = html;
      host.appendChild(tbl);

      // 图例
      const legend = document.createElement('div');
      legend.className = 'card mt-3';
      const colors = {};
      rows.forEach(x => {
        if (x.color && x.color.hex) colors[x.color.hex] = x.color;
      });
      legend.innerHTML = '<div class="card-head"><div class="card-title">颜色含义</div></div>' +
        '<div class="flex gap-3" style="flex-wrap:wrap">' +
        Object.keys(colors).map(h =>
          '<span class="flex gap-2" style="align-items:center">' +
          '<span style="display:inline-block;width:12px;height:12px;border-radius:2px;background:' +
          h + '"></span>' +
          '<span class="small">' + Fmt.esc(colors[h].name || '') + '　' +
          Fmt.esc(colors[h].meaning || '') + '</span></span>').join('') +
        '</div>';
      host.appendChild(legend);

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
      acts.appendChild(mk('② 并排对比', 'm2.compare'));
      acts.appendChild(mk('④ 预设对比', 'm2.preset'));
      acts.appendChild(mk('‹ 返回方案库', 'm2'));
      host.appendChild(acts);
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

  function mini(label, value, color) {
    return '<div class="card" style="padding:var(--sp-2) var(--sp-3)">' +
      '<div class="small mute">' + Fmt.esc(label) + '</div>' +
      '<div style="font-size:var(--fs-md);font-weight:600;color:' + color + '">' +
      Fmt.esc(value) + '</div></div>';
  }

  window.M2DiffView = M2DiffView;
})();
