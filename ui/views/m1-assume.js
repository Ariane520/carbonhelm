/**
 * ui/views/m1-assume.js —— 2.5 假设披露
 *
 * 引擎算这一遍用了哪些假设，全部列出来，能改的给输入框。
 * 值优先显示 resolvedValue（如 81），表达式（market.euaPriceEur）放 tooltip。
 *
 * 关键：seaMargin 已停用要显式标出，别让用户以为还在用 ×1.15。
 */
(function () {
  'use strict';

  const M1AssumeView = {
    titleKey: 'nav.m1',
    _overrides: {},

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const r = AppState.getResult('M1.2') || AppState.getResult('M1.1');
      if (!r) {
        const d = document.createElement('div');
        d.className = 'empty';
        d.textContent = '请先完成单航次计算或年度汇总';
        host.appendChild(d);
        return;
      }

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">假设披露</h2>' +
        '<p class="page-desc">引擎算出上面的结果，用的是下面这些假设。' +
        '可改的项改完点「重算」，结果会跟着变。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m1.assume'));

      const list = r.assumptions || [];
      if (!list.length) {
        const d = document.createElement('div');
        d.className = 'empty';
        d.textContent = '本次计算没有披露假设（可能来自缓存结果）';
        host.appendChild(d);
        return;
      }

      // 说明条
      const note = document.createElement('div');
      note.className = 'banner info';
      note.innerHTML = '<span class="banner-icon">i</span><span>' +
        '共 <b>' + list.length + '</b> 项假设。' +
        '「实际值」是从数据库解析出的具体数值；「表达式」是它的来源路径，可追溯。' +
        '标 <b>已停用</b> 的项引擎已不再使用。</span>';
      host.appendChild(note);

      // 表格
      const card = document.createElement('div');
      card.className = 'card';
      card.style.padding = '0';
      card.style.overflow = 'hidden';

      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:24%">假设</th>' +
        '<th class="num" style="width:14%">实际值</th>' +
        '<th style="width:10%">单位</th>' +
        '<th style="width:26%">表达式（来源）</th>' +
        '<th style="width:14%">置信度</th>' +
        '<th style="width:12%">可否修改</th>' +
        '</tr></thead><tbody>';

      list.forEach(a => {
        const deprecated = isDeprecated(a);
        const resolved = a.resolvedValue;
        const expr = (a.value != null && typeof a.value === 'string') ? a.value : '—';
        const valCell = deprecated
          ? '<span class="chip">已停用</span>'
          : (resolved != null
            ? '<b>' + Fmt.num(resolved, resolvedIsInt(resolved) ? 0 : 2) + '</b>'
            : '<span class="chip warn">未解析</span>');

        let editable = a.editable !== false && !deprecated;
        const ctrl = editable
          ? '<input type="number" class="form-control" style="width:100%" ' +
            'data-aid="' + Fmt.esc(a.id) + '" ' +
            'value="' + (resolved != null ? resolved : '') + '" step="any">'
          : '<span class="small mute">仅展示</span>';

        html += '<tr' + (deprecated ? ' style="opacity:.55"' : '') + '>' +
          '<td><b>' + Fmt.esc(a.label || a.id) + '</b>' +
            '<div class="small mute mono">' + Fmt.esc(a.id) + '</div>' +
            (a.overridden ? '<span class="chip warn">已覆盖</span>' : '') +
            (a.resolvedNote ? '<div class="small mute">' + Fmt.esc(a.resolvedNote) + '</div>' : '') +
            '</td>' +
          '<td class="num">' + valCell + '</td>' +
          '<td class="small">' + Fmt.esc(a.unit || '—') + '</td>' +
          '<td class="small mono" title="' + Fmt.esc(expr) + '">' +
            (expr.length > 34 ? Fmt.esc(expr.slice(0, 34)) + '…' : Fmt.esc(expr)) + '</td>' +
          '<td class="small">' + Fmt.esc(a.confidence || '—') + '</td>' +
          '<td>' + ctrl + '</td>' +
          '</tr>';
      });

      html += '</tbody></table>';
      card.innerHTML = html;
      host.appendChild(card);

      // 重算
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';
      const calc = document.createElement('button');
      calc.className = 'btn primary';
      calc.textContent = '按新假设重算';
      calc.addEventListener('click', () => this._recalc());
      const reset = document.createElement('button');
      reset.className = 'btn';
      reset.textContent = '恢复默认';
      reset.addEventListener('click', () => {
        this._overrides = {};
        this.mount(this._host);
      });
      acts.appendChild(calc);
      acts.appendChild(reset);
      host.appendChild(acts);

      // 采集改动
      host.querySelectorAll('input[data-aid]').forEach(inp => {
        const aid = inp.getAttribute('data-aid');
        const orig = list.find(x => x.id === aid);
        const origVal = orig && orig.resolvedValue != null ? orig.resolvedValue : null;
        inp.addEventListener('input', () => {
          const v = inp.value === '' ? null : Number(inp.value);
          if (v == null || !isFinite(v)) delete this._overrides[aid];
          else if (origVal != null && Math.abs(v - origVal) < 1e-9) delete this._overrides[aid];
          else this._overrides[aid] = v;
        });
      });

      // 有改动提示
      this._hint = document.createElement('div');
      this._hint.className = 'small mute mt-2';
      host.appendChild(this._hint);
      this._refreshHint();
    },

    _refreshHint() {
      if (!this._hint) return;
      const n = Object.keys(this._overrides).length;
      this._hint.textContent = n
        ? '已改 ' + n + ' 项：' + Object.keys(this._overrides).join('、')
        : '尚未改动任何假设';
    },

    _tabs(active) {
      const TABS = [
        { k: 'm1',        label: '① 单航次', need: null },
        { k: 'm1.annual',  label: '② 年度汇总', need: 'M1.1' },
        { k: 'm1.tracks',  label: '③ 三轨结果', need: 'M1.1' },
        { k: 'm1.trace',   label: '④ 计算轨迹', need: 'M1.1' },
        { k: 'm1.assume',  label: '⑤ 假设披露', need: 'M1.1' },
      ];
      const bar = document.createElement('div');
      bar.className = 'flex gap-2 mb-4';
      TABS.forEach(t => {
        const b = document.createElement('button');
        const enabled = !t.need || AppState.hasResult(t.need);
        b.className = 'btn sm' + (active === t.k ? ' primary' : '');
        if (!enabled) { b.disabled = true; b.title = '请先完成上一步'; }
        b.textContent = t.label + (enabled ? '' : ' 🔒');
        b.addEventListener('click', () => Router.go(t.k));
        bar.appendChild(b);
      });
      return bar;
    },

    /** 用新假设重算 */
    _recalc() {
      const n = Object.keys(this._overrides).length;
      if (!n) {
        WarningBanner.global('info', '没有改动，无需重算');
        return;
      }

      // 假设通过 inputs.assumptions 传给引擎（M1.1 支持）
      const v = AppState.getDraft('voyage') || {};
      const req = {
        category: v.category || '集装箱船',
        size: v.size || 232606,
        buildYear: v.buildYear || 2020,
        routeId: v.routeId || 'cnsha_nlrtm_suez',
        fuel: v.fuel || 'vlsfo',
        speedKn: v.speedKn,
        month: v.month != null ? v.month : 1,
        assumptions: this._overrides,
      };

      const r = Core.run('M1.1', req);
      if (!r.ok) {
        WarningBanner.global('danger', '重算失败：' + (r.message || r.code));
        return;
      }
      AppState.setResult('M1.1', r);
      ['M1.2', 'M1.3', 'M1.4', 'M1.5', 'M3.1', 'M3.2', 'M3.3', 'M3.4', 'M4.1', 'M5.2']
        .forEach(k => AppState.clearResult(k));
      WarningBanner.global('ok', '已按 ' + n + ' 项新假设重算；年度汇总需重新计算');
    },

    unmount() {},
  };

  function isDeprecated(a) {
    const s = (a.id || '') + ' ' + (a.label || '') + ' ' + (a.note || '') + ' ' + (a.resolvedNote || '');
    return /停用|deprecated/i.test(s);
  }

  function resolvedIsInt(v) {
    return Math.abs(v - Math.round(v)) < 1e-9;
  }

  window.M1AssumeView = M1AssumeView;
})();
