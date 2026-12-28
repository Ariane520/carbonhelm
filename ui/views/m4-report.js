/**
 * ui/views/m4-report.js —— 5.1 单船报告
 *
 * 左：章节导航 + 元信息
 * 右：真实分页预览（Paginate.render，所见即所得）
 *
 * 数据来自 M4.1。预览用的就是引擎给的那份 HTML，
 * 分页也用引擎的 paginate.js —— UI 不自己排版。
 */
(function () {
  'use strict';

  const M4ReportView = {
    titleKey: 'nav.m4',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">单船报告</h2>' +
        '<p class="page-desc">六章报告，A4 精确分页。预览就是最终稿——' +
        '打印或导出后与这里完全一致。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m4'));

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
      try { r = Core.run('M4.1', { result: annual }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('生成报告失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M4.1', r);
      const d = r.data;

      // 左右分栏
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.gridTemplateColumns = 'minmax(0, 1fr) minmax(0, 3fr)';
      grid.style.gap = 'var(--sp-4)';
      grid.style.alignItems = 'start';

      // ---- 左：元信息 + 章节目录 ----
      const left = document.createElement('div');
      left.className = 'card';
      left.style.position = 'sticky';
      left.style.top = 'var(--sp-4)';

      const m = d.meta || {};
      let lHtml = '<div class="card-head"><div class="card-title">报告信息</div></div>';
      lHtml += '<table class="tbl"><tbody>' +
        row('标题', Fmt.esc(d.document.title || '')) +
        row('船舶', Fmt.esc((m.vessel && m.vessel.category) || '') + '　' +
            Fmt.num(m.vessel && m.vessel.size, 0) + ' ' +
            Fmt.esc((m.vessel && m.vessel.sizeBasis) || '')) +
        row('航线', Fmt.esc((m.route && m.route.name) || '')) +
        row('年度', Fmt.esc(m.year || '')) +
        row('燃料', Fmt.esc(m.fuel || '')) +
        row('年油耗', Fmt.num(m.fuelTotalT, 1) + ' t') +
        '</tbody></table>';

      // 关键数字
      const kf = m.keyFigures || {};
      lHtml += '<div class="card-head mt-3"><div class="card-title">关键数字</div></div>';
      lHtml += '<table class="tbl"><tbody>' +
        row('ETS 成本', Fmt.num(kf.etsCostEur, 0) + ' EUR') +
        row('FuelEU 强度', Fmt.num(kf.feIntensity, 2)) +
        row('FuelEU 赤字', Fmt.num(kf.feDeficitVlsfoe, 2) + ' t') +
        row('罚金', Fmt.num(kf.fePenaltyEur, 0) + ' EUR') +
        row('CII 评级', Fmt.esc(kf.ciiRating || '—')) +
        '</tbody></table>';

      // 章节
      lHtml += '<div class="card-head mt-3"><div class="card-title">章节（' +
        (d.sections || []).length + '）</div></div>';
      lHtml += '<div id="m41-nav">' + (d.sections || []).map((s, i) =>
        '<button class="btn sm ghost" data-sec="' + Fmt.esc(s.id) + '" ' +
        'style="display:block;width:100%;text-align:left">' +
        Fmt.esc(s.title || s.id) + '</button>').join('') + '</div>';

      left.innerHTML = lHtml;
      grid.appendChild(left);

      // ---- 右：分页预览 ----
      const right = document.createElement('div');
      right.className = 'card';
      right.style.cssText = 'padding:0;overflow:auto;max-height:80vh';
      this._previewHost = right;
      grid.appendChild(right);

      host.appendChild(grid);

      // 分页渲染
      this._renderPreview(d);

      // 章节跳转
      left.querySelectorAll('button[data-sec]').forEach(b => {
        b.addEventListener('click', () => {
          const id = b.getAttribute('data-sec');
          const target = right.querySelector('[data-section="' + id + '"]') ||
                         right.querySelector('#' + id);
          if (target && target.scrollIntoView) target.scrollIntoView({ block: 'start' });
        });
      });

      // 出稿前先问一句：这份报告最该解释什么
      if (window.AIPanel && window.AI) {
        AIPanel.render(host, {
          title: '问 AI 关于这份报告',
          presets: [
            '这份报告交给船东看之前，哪一页最可能被追问？',
            '报告里的数字如果对方不信，我可以怎么让他自己核对？',
          ],
        });
      }

      // 底部：导出入口
      const foot = document.createElement('div');
      foot.className = 'card mt-4';
      foot.innerHTML = '<div class="card-head"><div class="card-title">导出</div>' +
        '<div class="card-sub">三种格式，全部零依赖</div></div>';
      const fbtns = document.createElement('div');
      fbtns.className = 'flex gap-2';
      const b1 = document.createElement('button');
      b1.className = 'btn primary';
      b1.textContent = '去导出中心 →';
      b1.addEventListener('click', () => Router.go('m4.export'));
      fbtns.appendChild(b1);

      const b2 = document.createElement('button');
      b2.className = 'btn';
      b2.textContent = '对比报告 →';
      b2.addEventListener('click', () => Router.go('m4.compare'));
      fbtns.appendChild(b2);

      foot.appendChild(fbtns);
      host.appendChild(foot);
    },

    _renderPreview(d) {
      const host = this._previewHost;
      if (!host) return;
      host.innerHTML = '';

      // 离屏舞台：Paginate 需要真实布局才能测量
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
          mount: stage,
          docTitle: d.document.title || '报告',
        });
      } catch (e) {
        stage.remove();
        host.innerHTML = '<div class="banner danger"><span class="banner-icon">⊘</span>' +
          '<span>分页失败：' + Fmt.esc(e.message) + '</span></div>';
        return;
      }
      stage.remove();

      // 页信息条
      const bar = document.createElement('div');
      bar.className = 'flex-between';
      bar.style.cssText = 'padding:var(--sp-2) var(--sp-3);border-bottom:1px solid var(--border);' +
        'position:sticky;top:0;background:var(--bg);z-index:2';
      bar.innerHTML = '<span class="small dim">共 ' + res.pageCount + ' 页　A4 精确分页</span>' +
        '<span class="small mute">' + Fmt.esc(d.document.subtitle || '') + '</span>';
      host.appendChild(bar);

      // sheets
      const wrap = document.createElement('div');
      wrap.style.cssText = 'padding:var(--sp-4);background:var(--bg-sunken)';
      (res.sheets || []).forEach(sheet => {
        // class="report" 不能少：print.css 里 39 条规则都挂在 .report 前缀下，
        // clone sheet 后若丢了这层祖先，KPI 卡会从横排变竖排、表格也没边框。
        const box = document.createElement('div');
        box.className = 'report';
        box.style.cssText = 'margin:0 auto var(--sp-4);background:#fff;box-shadow:0 1px 4px rgba(15,23,42,.12);' +
          'max-width:100%;overflow:hidden';
        // sheet 是引擎生成的 <section class="sheet">，直接插入以保留其内部结构
        box.appendChild(sheet.cloneNode(true));
        wrap.appendChild(box);
      });
      host.appendChild(wrap);

      // 分页质量
      if (res.overHeight && res.overHeight.length) {
        WarningBanner.show(host, 'warn',
          res.overHeight.length + ' 页内容超出高度（可能溢页）');
      }
    },

    _tabs(active) {
      const TABS = [
        { k: 'm4',         label: '① 单船报告' },
        { k: 'm4.compare', label: '② 对比报告' },
        { k: 'm4.export',  label: '③ 导出中心' },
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
    return '<tr><td class="row-label" style="width:40%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.M4ReportView = M4ReportView;
})();
