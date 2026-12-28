/**
 * ui/views/fleet-report.js —— 船队汇总报告
 *
 * 数据来自 M6.3（输出结构与 M4.1 同构），预览用 Paginate 真实分页，
 * 导出直接复用 M4.3 导出中心 —— 一份不用改的导出链路服务两种报告。
 *
 * 立场：报告层不重算。所有数字都来自 M6.1 / M6.2。
 */
(function () {
  'use strict';

  const FleetReportView = {
    titleKey: 'nav.fleetReport',
    _summary: null,
    _pool: null,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">船队汇总报告</h2>' +
        '<p class="page-desc">六章报告，A4 精确分页。所有数字来自引擎，' +
        '报告层不重算。预览就是最终稿。</p>';
      host.appendChild(head);

      // 取船队：优先用已保存的队，其次用 M6.1 缓存
      const fleets = Core.listFleets();
      let summary = AppState.getResult('M6.1');

      if (!summary || !summary.ok) {
        // 现场跑一次第一个队
        if (fleets.length) {
          const f = fleets[0];
          let r;
          try {
            r = Core.run('M6.1', { fleet: { id: f.id, name: f.name, owner: f.owner,
              year: f.year, ships: f.ships } });
          } catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }
          if (r.ok) {
            AppState.setResult('M6.1', r);
            summary = r;
          } else {
            this._renderError(host, '船队汇总失败：' + (r.message || r.code));
            return;
          }
        } else {
          // 没有船队
          const e = document.createElement('div');
          e.className = 'empty';
          e.innerHTML = '还没有船队。先去「船队管理」建一个，把船加进去。';
          host.appendChild(e);
          const b = document.createElement('button');
          b.className = 'btn primary mt-3';
          b.textContent = '去船队管理 →';
          b.addEventListener('click', () => Router.go('fleet'));
          host.appendChild(b);
          return;
        }
      }

      // 池化：可选
      let pool = AppState.getResult('M6.2');
      if (!pool || !pool.ok) {
        try {
          const rp = Core.run('M6.2', { summary: summary });
          if (rp.ok) { AppState.setResult('M6.2', rp); pool = rp; }
        } catch (e) { /* 池化失败不阻塞报告 */ }
      }

      // 生成报告
      let r3;
      try {
        r3 = Core.run('M6.3', { summary: summary.data, pool: (pool && pool.ok) ? pool.data : null });
      } catch (e) { r3 = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r3 || !r3.ok) {
        this._renderError(host, '生成船队报告失败：' +
          ((r3 && (r3.message || r3.code)) || '未知'));
        return;
      }
      AppState.setResult('M6.3', r3);
      const d = r3.data;

      // 左右分栏
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.cssText = 'grid-template-columns:minmax(0,1fr) minmax(0,3fr);' +
        'gap:var(--sp-4);align-items:start';

      // ---- 左 ----
      const left = document.createElement('div');
      left.className = 'card';
      left.style.cssText = 'position:sticky;top:var(--sp-4)';

      const m = d.meta || {};
      const mm = summary.data || {};
      const tt = mm.totals || {};

      let lHtml = '<div class="card-head"><div class="card-title">报告信息</div></div>';
      lHtml += '<table class="tbl"><tbody>' +
        row('船队', Fmt.esc((m.fleet && m.fleet.name) || '—')) +
        row('船东', Fmt.esc((m.fleet && m.fleet.owner) || '—')) +
        row('年度', Fmt.esc(m.year || '—')) +
        row('船舶数', (m.shipCount || 0) + ' 艘') +
        row('章节', (m.sectionCount || 0) + ' 章') +
        '</tbody></table>';

      lHtml += '<div class="card-head mt-3"><div class="card-title">关键数字</div></div>';
      lHtml += '<table class="tbl"><tbody>' +
        row('总合规成本', Fmt.num(tt.costTotalEur, 0) + ' EUR') +
        row('ETS 应缴配额', Fmt.num(tt.etsApplicableT, 1) + ' tCO2e') +
        row('FuelEU 赤字', Fmt.num(tt.fuelEuDeficitVlsfoe, 2) + ' tVLSFOe') +
        row('罚金', Fmt.num(tt.fuelEuPenaltyEur, 0) + ' EUR') +
        row('船队强度', Fmt.num((mm.intensity || {}).fleet, 2) + ' gCO2eq/MJ') +
        row('成池', m.poolable === true ? '可行' : m.poolable === false ? '不可行' : '—') +
        row('待处理事项', (m.issueCount || 0) + ' 项') +
        '</tbody></table>';

      lHtml += '<div class="card-head mt-3"><div class="card-title">章节（' +
        (d.sections || []).length + '）</div></div>';
      lHtml += (d.sections || []).map(s =>
        '<div class="small" style="padding:2px 0">' + Fmt.esc(s.title) + '</div>').join('');

      left.innerHTML = lHtml;
      grid.appendChild(left);

      // ---- 右：分页预览 ----
      const right = document.createElement('div');
      right.className = 'card';
      right.style.cssText = 'padding:0;overflow:auto;max-height:80vh';
      this._previewHost = right;
      grid.appendChild(right);

      host.appendChild(grid);
      this._renderPreview(d);

      // 底部
      const foot = document.createElement('div');
      foot.className = 'card mt-4';
      foot.innerHTML = '<div class="card-head"><div class="card-title">下一步</div></div>';
      const fb = document.createElement('div');
      fb.className = 'flex gap-2';

      const b1 = document.createElement('button');
      b1.className = 'btn primary';
      b1.textContent = '去导出中心 →';
      b1.addEventListener('click', () => {
        // 让导出中心默认选中船队报告
        AppState.setDraft('exportSrc', { src: 'M6.3' });
        Router.go('m4.export');
      });
      fb.appendChild(b1);

      const b2 = document.createElement('button');
      b2.className = 'btn';
      b2.textContent = '‹ 船队管理';
      b2.addEventListener('click', () => Router.go('fleet'));
      fb.appendChild(b2);

      const b3 = document.createElement('button');
      b3.className = 'btn';
      b3.textContent = '池化明细';
      b3.addEventListener('click', () => Router.go('m3.pool'));
      fb.appendChild(b3);

      foot.appendChild(fb);
      host.appendChild(foot);
    },

    _renderPreview(d) {
      const host = this._previewHost;
      if (!host) return;
      host.innerHTML = '';

      const stage = document.createElement('div');
      stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:210mm';
      document.body.appendChild(stage);

      let res;
      try {
        const holder = document.createElement('div');
        holder.innerHTML = d.document.html;
        // 英文模式：先翻译再分页（英文文本更长，先分页后翻译会溢出页脚）
        if (window.I18N && I18N.localize) I18N.localize(holder);
        res = Paginate.render(holder.firstElementChild, {
          mount: stage, docTitle: d.document.title || '船队合规报告',
        });
      } catch (e) {
        stage.remove();
        host.innerHTML = '<div class="banner danger"><span class="banner-icon">⊘</span>' +
          '<span>分页失败：' + Fmt.esc(e.message) + '</span></div>';
        return;
      }
      stage.remove();

      const bar = document.createElement('div');
      bar.className = 'flex-between';
      bar.style.cssText = 'padding:var(--sp-2) var(--sp-3);' +
        'border-bottom:1px solid var(--border);position:sticky;top:0;' +
        'background:var(--bg);z-index:2';
      bar.innerHTML = '<span class="small dim">共 ' + res.pageCount + ' 页　A4 精确分页</span>' +
        '<span class="small mute">' + Fmt.esc(d.document.subtitle || '') + '</span>';
      host.appendChild(bar);

      const wrap = document.createElement('div');
      wrap.style.cssText = 'padding:var(--sp-4);background:var(--bg-sunken)';
      (res.sheets || []).forEach(sheet => {
        // class="report" 不能少：print.css 的规则都在 .report 前缀下
        const box = document.createElement('div');
        box.className = 'report';
        box.style.cssText = 'margin:0 auto var(--sp-4);background:#fff;' +
          'box-shadow:0 1px 4px rgba(15,23,42,.12);max-width:100%;overflow:hidden';
        box.appendChild(sheet.cloneNode(true));
        wrap.appendChild(box);
      });
      host.appendChild(wrap);

      if (res.overHeight && res.overHeight.length) {
        WarningBanner.show(host, 'warn',
          res.overHeight.length + ' 页内容超出高度（可能溢页）');
      }
    },

    _renderError(host, msg) {
      const b = document.createElement('div');
      b.className = 'banner danger';
      b.innerHTML = '<span class="banner-icon">⊘</span><span>' + Fmt.esc(msg) + '</span>';
      host.appendChild(b);
      const btn = document.createElement('button');
      btn.className = 'btn mt-3';
      btn.textContent = '‹ 船队管理';
      btn.addEventListener('click', () => Router.go('fleet'));
      host.appendChild(btn);
    },

    unmount() {},
  };

  function row(k, v) {
    return '<tr><td class="row-label" style="width:40%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.FleetReportView = FleetReportView;
})();
