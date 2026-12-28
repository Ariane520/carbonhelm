/**
 * ui/views/m4-compare.js —— 5.2 对比报告
 *
 * 与单船报告同构：左目录右预览。
 * 数据来自 M4.2，六章：结论 / 对比 / 高亮 / 输入 / 规则 / 免责。
 */
(function () {
  'use strict';

  const M4CompareView = {
    titleKey: 'nav.m4',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">对比报告</h2>' +
        '<p class="page-desc">两个方案的对照报告。结论章由引擎的判定给出，' +
        '不是 UI 拼的。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m4.compare'));

      const cmp = AppState.getResult('M2.2');
      if (!cmp) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = '需要先在「比方案 → 并排对比」里选好两个方案。';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去并排对比 →';
        b.addEventListener('click', () => Router.go('m2.compare'));
        host.appendChild(b);
        return;
      }

      let r;
      try { r = Core.run('M4.2', { comparison: cmp }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('生成对比报告失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M4.2', r);
      const d = r.data;

      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.gridTemplateColumns = 'minmax(0, 1fr) minmax(0, 3fr)';
      grid.style.gap = 'var(--sp-4)';
      grid.style.alignItems = 'start';

      // 左
      const left = document.createElement('div');
      left.className = 'card';
      left.style.cssText = 'position:sticky;top:var(--sp-4)';

      const m = d.meta || {};
      const v = m.verdict || {};

      let lHtml = '<div class="card-head"><div class="card-title">报告信息</div></div>';
      lHtml += '<table class="tbl"><tbody>' +
        row('标题', Fmt.esc(d.document.title || '')) +
        row('方案 A', Fmt.esc((m.a && m.a.name) || 'A')) +
        row('方案 B', Fmt.esc((m.b && m.b.name) || 'B')) +
        row('对比维度', (m.dimensions || 0) + ' 项') +
        row('输入差异', (m.inputDiffs || 0) + ' 处') +
        (m.preset ? row('预设模式', Fmt.esc(m.preset.label || m.preset.id)) : '') +
        '</tbody></table>';

      lHtml += '<div class="card-head mt-3"><div class="card-title">判定</div></div>' +
        '<div style="font-size:var(--fs-lg);font-weight:600">' +
        Fmt.esc(v.label || '—') + '</div>' +
        '<div class="small dim mt-1">' + Fmt.esc(v.note || '') + '</div>' +
        '<table class="tbl mt-2"><tbody>' +
        row('A 更优', (v.aWins || 0) + ' 项') +
        row('B 更优', (v.bWins || 0) + ' 项') +
        row('持平', (v.ties || 0) + ' 项') +
        row('不可比', (v.na || 0) + ' 项') +
        '</tbody></table>';

      lHtml += '<div class="card-head mt-3"><div class="card-title">章节（' +
        (d.sections || []).length + '）</div></div>' +
        (d.sections || []).map(s =>
          '<div class="small" style="padding:2px 0">' + Fmt.esc(s.title || s.id) + '</div>').join('');

      left.innerHTML = lHtml;
      grid.appendChild(left);

      // 右
      const right = document.createElement('div');
      right.className = 'card';
      right.style.cssText = 'padding:0;overflow:auto;max-height:80vh';
      this._previewHost = right;
      grid.appendChild(right);

      host.appendChild(grid);
      this._renderPreview(d);

      // 导出入口
      const foot = document.createElement('div');
      foot.className = 'card mt-4';
      foot.innerHTML = '<div class="card-head"><div class="card-title">导出</div></div>';
      const fb = document.createElement('div');
      fb.className = 'flex gap-2';
      const b1 = document.createElement('button');
      b1.className = 'btn primary';
      b1.textContent = '去导出中心 →';
      b1.addEventListener('click', () => Router.go('m4.export'));
      fb.appendChild(b1);
      const b2 = document.createElement('button');
      b2.className = 'btn';
      b2.textContent = '单船报告 →';
      b2.addEventListener('click', () => Router.go('m4'));
      fb.appendChild(b2);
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
          mount: stage,
          docTitle: d.document.title || '对比报告',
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
      bar.style.cssText = 'padding:var(--sp-2) var(--sp-3);border-bottom:1px solid var(--border);' +
        'position:sticky;top:0;background:var(--bg);z-index:2';
      bar.innerHTML = '<span class="small dim">共 ' + res.pageCount + ' 页</span>' +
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

  window.M4CompareView = M4CompareView;
})();
