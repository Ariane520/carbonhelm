/**
 * ui/views/m4-export.js —— 5.3 导出中心
 *
 * 三种格式全部零依赖：
 *   print  打印视图（新窗口 → window.print() → 另存为 PDF）
 *   html   单文件存档（样式已内联）
 *   csv    数据表（BOM + CRLF，Excel 直开）
 *
 * M4.3 支持选项：marginTopMm / showPageNo / headerText / paper
 *
 * 这个面板也被设计为可内嵌到别的模块（ExportPanel 组件的雏形）。
 */
(function () {
  'use strict';

  const M4ExportView = {
    titleKey: 'nav.m4',
    _opts: { marginTopMm: 25, showPageNo: true, headerText: '', paper: 'A4' },
    _src: 'M4.1',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">导出中心</h2>' +
        '<p class="page-desc">三种格式全部零依赖——不需要装 Word，也不需要联网。' +
        '导出件可脱离本系统独立打开。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m4.export'));

      // 选源：单船报告 / 对比报告 / 船队报告
      const has41 = AppState.hasResult('M4.1');
      const has42 = AppState.hasResult('M4.2');
      const cmp = AppState.getResult('M2.2');

      // 从船队报告页跳过来时，默认选中船队报告
      const srcHint = AppState.getDraft('exportSrc');
      if (srcHint && srcHint.src && AppState.hasResult(srcHint.src)) {
        this._src = srcHint.src;
        AppState.setDraft('exportSrc', { src: null });
      }

      const srcBar = document.createElement('div');
      srcBar.className = 'card mb-4';
      srcBar.innerHTML = '<div class="card-head"><div class="card-title">报告来源</div></div>';
      const sRow = document.createElement('div');
      sRow.className = 'flex gap-2';

      // M6.3 船队报告与 M4.1/M4.2 同构，所以走同一条导出链路
      [['M4.1', '单船报告'], ['M4.2', '对比报告'], ['M6.3', '船队报告']].forEach(pair => {
        const k = pair[0], label = pair[1];
        const b = document.createElement('button');
        b.className = 'btn sm' + (this._src === k ? ' primary' : '');
        b.textContent = label;
        // 没生成过的标出来
        const ready = (k === 'M4.1') ? has41
          : (k === 'M4.2') ? has42
          : AppState.hasResult('M6.3');
        if (!ready) b.textContent += '（未生成）';
        b.addEventListener('click', () => {
          this._src = k;
          this.mount(this._host);
        });
        sRow.appendChild(b);
      });
      srcBar.appendChild(sRow);
      host.appendChild(srcBar);

      // 取文档
      const doc = this._getDocument();
      if (!doc) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = '还没有可分页的报告。先去「① 单船报告」生成一份。';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '生成单船报告 →';
        b.addEventListener('click', () => Router.go('m4'));
        host.appendChild(b);
        return;
      }

      // 选项
      const optCard = document.createElement('div');
      optCard.className = 'card mb-4';
      optCard.innerHTML = '<div class="card-head"><div class="card-title">导出选项</div>' +
        '<div class="card-sub">改完点「重新打包」</div></div>';

      const ogrid = document.createElement('div');
      ogrid.className = 'grid grid-4';

      ogrid.appendChild(this._num('上边距 (mm)', this._opts.marginTopMm, 10, 50, 1,
        v => { this._opts.marginTopMm = v; }));
      ogrid.appendChild(this._sel('纸张', [['A4', 'A4'], ['A3', 'A3']],
        this._opts.paper, v => { this._opts.paper = v; }));
      ogrid.appendChild(this._check('显示页码', this._opts.showPageNo,
        v => { this._opts.showPageNo = v; }));
      ogrid.appendChild(this._text('页眉文字', this._opts.headerText,
        v => { this._opts.headerText = v; }));

      optCard.appendChild(ogrid);

      const reBtn = document.createElement('button');
      reBtn.className = 'btn sm mt-3';
      reBtn.textContent = '重新打包';
      reBtn.addEventListener('click', () => this.mount(this._host));
      optCard.appendChild(reBtn);
      host.appendChild(optCard);

      // 跑 M4.3
      let m43;
      try {
        m43 = Core.run('M4.3', {
          document: { title: doc.title, html: doc.html, sections: doc.sections },
          options: this._opts,
        });
      } catch (e) { m43 = { ok: false, code: 'THROWN', message: e.message }; }

      if (!m43.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('打包失败：' + (m43.message || m43.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      this._last = m43;

      const f = m43.data.formats;

      // 三格式卡片
      const cards = document.createElement('div');
      cards.className = 'grid grid-3';

      cards.appendChild(this._formatCard({
        icon: '🖨', key: 'print', f: f.print,
        onAction: () => this._doPrint(),
        actionLabel: '打印 / 存 PDF',
      }));
      cards.appendChild(this._formatCard({
        icon: '📄', key: 'html', f: f.html,
        onAction: () => this._download(
          (window.I18N && I18N.trHtml) ? I18N.trHtml(f.html.content) : f.html.content,
          doc.title + '.html', f.html.mime),
        actionLabel: '下载 HTML',
      }));
      cards.appendChild(this._formatCard({
        icon: '📊', key: 'csv', f: f.csv,
        onAction: () => this._download(
          (window.I18N && I18N.trCsv) ? I18N.trCsv(f.csv.content) : f.csv.content,
          doc.title + '.csv', f.csv.mime),
        actionLabel: '下载 CSV',
      }));

      host.appendChild(cards);

      // 自检
      const chk = this._selfCheck(f, m43.data);
      const chkCard = document.createElement('div');
      chkCard.className = 'card mt-4';
      chkCard.innerHTML = '<div class="card-head"><div class="card-title">自检（' +
        chk.pass + '/' + chk.total + '）</div>' +
        '<div class="card-sub">导出前自动核对</div></div>' +
        '<table class="tbl"><tbody>' + chk.items.map(x =>
          '<tr><td style="width:10%">' + (x.ok
            ? '<span class="chip ok">✓</span>' : '<span class="chip bad">✕</span>') + '</td>' +
          '<td style="width:50%">' + Fmt.esc(x.label) + '</td>' +
          '<td class="small mono">' + Fmt.esc(x.value || '') + '</td></tr>').join('') +
        '</tbody></table>';
      host.appendChild(chkCard);

      // 数据表清单
      const tables = m43.data.tables || [];
      if (tables.length) {
        const tCard = document.createElement('div');
        tCard.className = 'card mt-4';
        tCard.innerHTML = '<div class="card-head"><div class="card-title">CSV 里的表格（' +
          tables.length + ' 张）</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th>表名</th><th class="num" style="width:12%">行</th>' +
          '<th class="num" style="width:12%">列</th></tr></thead><tbody>' +
          tables.map(x => '<tr><td class="small">' + Fmt.esc(x.label || '') + '</td>' +
            '<td class="num">' + x.rows + '</td>' +
            '<td class="num">' + x.cols + '</td></tr>').join('') +
          '</tbody></table>';
        host.appendChild(tCard);
      }

      // 说明
      const note = document.createElement('div');
      note.className = 'banner info mt-4';
      note.innerHTML = '<span class="banner-icon">i</span><span>' +
        '打印视图：新窗口打开后自动调 print()，在对话框里选「另存为 PDF」。' +
        'HTML 与 CSV 直接下载，可脱离本系统打开。三种格式都是零依赖。</span>';
      host.appendChild(note);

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
      acts.appendChild(mk('‹ 单船报告', 'm4'));
      acts.appendChild(mk('‹ 对比报告', 'm4.compare'));
      host.appendChild(acts);
    },

    /** 取要导出的文档（分页后的 sheets HTML） */
    _getDocument() {
      const key = this._src;
      const r = AppState.getResult(key);
      if (!r) return null;

      const d = r.data;
      const stage = document.createElement('div');
      stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:210mm';
      document.body.appendChild(stage);
      try {
        const holder = document.createElement('div');
        holder.innerHTML = d.document.html;
        // 英文模式：先翻译再分页（英文文本更长，先分页后翻译会溢出页脚）
        if (window.I18N && I18N.localize) I18N.localize(holder);
        const res = Paginate.render(holder.firstElementChild, {
          mount: stage, docTitle: d.document.title,
        });
        const html = (res.sheets || []).map(x => x.outerHTML).join('\n');
        return { title: d.document.title, html: html, sections: d.sections };
      } catch (e) {
        console.error('[M4.3] 分页失败', e);
        return null;
      } finally {
        stage.remove();
      }
    },

    _formatCard(o) {
      const card = document.createElement('div');
      card.className = 'card';

      let html = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(o.f.label || o.key) + '</div></div>';

      html += '<div style="font-size:var(--fs-xxl);line-height:1.1;margin-bottom:var(--sp-2)">' +
        Fmt.num(o.f.size / 1024, 1) + '<span class="stat-unit">KB</span></div>';

      html += '<table class="tbl"><tbody>' +
        row('MIME', '<span class="mono small">' + Fmt.esc(o.f.mime || '') + '</span>') +
        row('依赖', Fmt.esc(o.f.dependency || '—')) +
        (o.f.tableCount != null ? row('表格数', o.f.tableCount + ' 张') : '') +
        '</tbody></table>';

      if (o.f.howTo) {
        html += '<div class="small mute mt-2">' + Fmt.esc(o.f.howTo) + '</div>';
      }

      card.innerHTML = html;

      const b = document.createElement('button');
      b.className = 'btn primary mt-3';
      b.style.width = '100%';
      b.textContent = o.actionLabel;
      b.addEventListener('click', o.onAction);
      card.appendChild(b);

      return card;
    },

    /** 打印：新窗口写入 HTML 后调 print() */
    _doPrint() {
      const f = this._last && this._last.data.formats.print;
      if (!f) return;
      const w = window.open('', '_blank');
      if (!w) {
        WarningBanner.global('warn',
          '浏览器拦截了新窗口。请允许弹窗，或改用「下载 HTML」后手动打印。');
        return;
      }
      try {
        w.document.open();
        w.document.write((window.I18N && I18N.trHtml) ? I18N.trHtml(f.content) : f.content);
        w.document.close();
        setTimeout(() => {
          try { w.focus(); w.print(); }
          catch (e) { console.warn('[打印] ', e); }
        }, 400);
      } catch (e) {
        WarningBanner.global('danger', '打开打印窗口失败：' + e.message);
      }
    },

    /** 下载：Blob + <a download> */
    _download(content, filename, mime) {
      try {
        const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          URL.revokeObjectURL(url);
          a.remove();
        }, 1000);
        WarningBanner.global('ok', '已开始下载：' + filename);
      } catch (e) {
        WarningBanner.global('danger', '下载失败：' + e.message);
      }
    },

    /** 导出前自检 */
    _selfCheck(f, data) {
      const items = [];
      const pr = f.print.content || '';
      const html = f.html.content || '';
      const csv = f.csv.content || '';

      items.push({
        label: '打印视图是完整 HTML', ok: /^<!DOCTYPE html>/i.test(pr),
        value: '长度 ' + pr.length,
      });
      items.push({
        label: '样式已内联（不依赖外部文件）', ok: pr.indexOf('<style>') >= 0,
        value: pr.indexOf('--a4-w') >= 0 ? '含 A4 变量' : '缺 A4 变量',
      });
      items.push({
        label: '含打印分页样式', ok: pr.indexOf('@page') >= 0 || pr.indexOf('page-break') >= 0,
        value: '',
      });
      items.push({
        label: '每页有页码', ok: pr.indexOf('page-no') >= 0,
        value: this._opts.showPageNo ? '已开启' : '已关闭',
      });
      items.push({
        label: '无 Unicode 上下标（不会掉字）',
        ok: !/[\u2080-\u209F\u00B2\u00B3\u00B9\u2070-\u207F]/.test(pr),
        value: '',
      });
      items.push({
        label: 'HTML 单文件含样式', ok: html.indexOf('<style>') >= 0,
        value: '长度 ' + html.length,
      });
      items.push({
        label: 'CSV 带 BOM（Excel 中文不乱码）', ok: csv.charCodeAt(0) === 0xFEFF,
        value: '',
      });
      items.push({
        label: 'CSV 用 CRLF 换行', ok: csv.indexOf('\r\n') >= 0,
        value: '',
      });
      items.push({
        label: 'CSV 提取到表格', ok: (data.tables || []).length > 0,
        value: (data.tables || []).length + ' 张',
      });

      const pass = items.filter(x => x.ok).length;
      return { items: items, pass: pass, total: items.length };
    },

    _num(label, val, min, max, step, onChange) {
      const w = document.createElement('div');
      w.innerHTML = '<div class="small dim mb-1">' + Fmt.esc(label) + '</div>';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'form-control';
      inp.min = min; inp.max = max; inp.step = step;
      inp.value = val;
      inp.addEventListener('change', () => onChange(Number(inp.value)));
      w.appendChild(inp);
      return w;
    },

    _sel(label, opts, val, onChange) {
      const w = document.createElement('div');
      w.innerHTML = '<div class="small dim mb-1">' + Fmt.esc(label) + '</div>';
      const s = document.createElement('select');
      s.className = 'form-control';
      opts.forEach(p => {
        const o = document.createElement('option');
        o.value = p[0]; o.textContent = p[1];
        if (p[0] === val) o.selected = true;
        s.appendChild(o);
      });
      s.addEventListener('change', () => onChange(s.value));
      w.appendChild(s);
      return w;
    },

    _check(label, checked, onChange) {
      const w = document.createElement('div');
      w.innerHTML = '<div class="small dim mb-1">' + Fmt.esc(label) + '</div>';
      const l = document.createElement('label');
      l.className = 'flex gap-2';
      l.style.cssText = 'align-items:center;cursor:pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!checked;
      cb.addEventListener('change', () => onChange(cb.checked));
      l.appendChild(cb);
      l.appendChild(document.createTextNode(checked ? '开' : '关'));
      cb.addEventListener('change', () => {
        l.lastChild.textContent = cb.checked ? '开' : '关';
      });
      w.appendChild(l);
      return w;
    },

    _text(label, val, onChange) {
      const w = document.createElement('div');
      w.innerHTML = '<div class="small dim mb-1">' + Fmt.esc(label) + '</div>';
      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.value = val || '';
      inp.placeholder = '如：内部资料 · 机密';
      inp.addEventListener('input', () => onChange(inp.value));
      w.appendChild(inp);
      return w;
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
    return '<tr><td class="row-label" style="width:34%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.M4ExportView = M4ExportView;
})();
