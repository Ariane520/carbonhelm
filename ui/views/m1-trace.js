/**
 * ui/views/m1-trace.js —— 2.4 计算轨迹
 *
 * 左：节点列表（可搜索、可只看无来源的）
 * 右：选中节点详情
 *
 * 数据源可切换（M1.1 单航次 / M1.2 年度）：
 *   两者的 trace 是各自独立的 —— M1.2 里没有 env.current.* 节点，
 *   想看逐条洋流必须切到 M1.1。这不是缺陷，是「每个模块记录自己的过程」。
 */
(function () {
  'use strict';

  const M1TraceView = {
    titleKey: 'nav.m1',
    _sel: null,
    _q: '',
    _onlyNoSrc: false,
    _source: 'M1.1',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      let pick = this._source;
      if (!AppState.hasResult(pick)) {
        pick = AppState.hasResult('M1.2') ? 'M1.2' : (AppState.hasResult('M1.1') ? 'M1.1' : null);
      }
      const r = pick ? AppState.getResult(pick) : null;

      if (!r) {
        const d = document.createElement('div');
        d.className = 'empty';
        d.textContent = '请先完成单航次计算或年度汇总';
        host.appendChild(d);
        return;
      }
      this._source = pick;

      const nodes = r.trace || [];

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">计算轨迹</h2>' +
        '<p class="page-desc">共 <b>' + nodes.length + '</b> 个节点。' +
        '每个节点都能看到它的值、公式与数据来源。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m1.trace'));

      const srcBar = document.createElement('div');
      srcBar.className = 'flex gap-2 mb-3';
      srcBar.style.alignItems = 'center';
      srcBar.innerHTML = '<span class="small dim">数据源：</span>';
      [['M1.1', '单航次'], ['M1.2', '年度汇总']].forEach(pair => {
        const k = pair[0], label = pair[1];
        const has = AppState.hasResult(k);
        const b = document.createElement('button');
        b.className = 'btn sm' + (pick === k ? ' primary' : '');
        b.textContent = label + (has ? '' : '（未计算）');
        b.disabled = !has;
        b.addEventListener('click', () => {
          this._source = k;
          this._sel = null;
          this.mount(this._host);
        });
        srcBar.appendChild(b);
      });
      host.appendChild(srcBar);

      if (pick === 'M1.2') {
        const tip = document.createElement('div');
        tip.className = 'banner info';
        tip.innerHTML = '<span class="banner-icon">i</span><span>' +
          '年度汇总的轨迹记录的是汇总过程；想看逐条洋流（env.current.*）请切到「单航次」。</span>';
        host.appendChild(tip);
      }

      const noSrc = nodes.filter(x => !x.source);
      const stat = document.createElement('div');
      stat.className = 'banner ' + (noSrc.length ? 'warn' : 'ok');
      stat.innerHTML = '<span class="banner-icon">' + (noSrc.length ? '!' : '✓') + '</span>' +
        '<span>溯源覆盖率 <b>' +
        (nodes.length ? ((nodes.length - noSrc.length) / nodes.length * 100).toFixed(1) : '100') +
        '%</b>（' + (nodes.length - noSrc.length) + '/' + nodes.length + '）' +
        (noSrc.length ? '　' + noSrc.length + ' 个节点未标来源' : '　全部节点都有来源') +
        '</span>';
      host.appendChild(stat);

      const bar = document.createElement('div');
      bar.className = 'card mb-4';
      const bRow = document.createElement('div');
      bRow.className = 'flex gap-3';
      bRow.style.alignItems = 'center';

      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.style.maxWidth = '360px';
      inp.placeholder = '搜索节点 id / 标签 / 来源…';
      inp.value = this._q;
      inp.addEventListener('input', () => {
        this._q = inp.value.trim().toLowerCase();
        this._renderList();
      });
      bRow.appendChild(inp);

      const lbl = document.createElement('label');
      lbl.className = 'flex gap-2 small dim';
      lbl.style.cssText = 'align-items:center;cursor:pointer';
      lbl.innerHTML = '<input type="checkbox" ' + (this._onlyNoSrc ? 'checked' : '') + '>' +
        '只看无来源节点';
      lbl.querySelector('input').addEventListener('change', (e) => {
        this._onlyNoSrc = e.target.checked;
        this._renderList();
      });
      bRow.appendChild(lbl);

      bar.appendChild(bRow);
      host.appendChild(bar);

      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.gridTemplateColumns = 'minmax(0, 2fr) minmax(0, 3fr)';
      grid.style.gap = 'var(--sp-4)';

      const left = document.createElement('div');
      left.className = 'card';
      left.style.cssText = 'padding:0;overflow:hidden;max-height:70vh;overflow-y:auto';
      const right = document.createElement('div');
      right.className = 'card';
      right.style.minHeight = '300px';
      right.innerHTML = '<div class="empty">点左侧节点查看详情</div>';

      grid.appendChild(left);
      grid.appendChild(right);
      host.appendChild(grid);

      this._listHost = left;
      this._detailHost = right;
      this._nodes = nodes;

      this._renderList();

      const first = nodes.find(x => x.id === this._sel) || nodes[0];
      if (first) this._showDetail(first);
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

    _renderList() {
      const host = this._listHost;
      if (!host) return;

      const q = this._q;
      const list = this._nodes.filter(x => {
        if (this._onlyNoSrc && x.source) return false;
        if (!q) return true;
        return ((x.id || '') + ' ' + (x.label || '') + ' ' + (x.source || ''))
          .toLowerCase().indexOf(q) >= 0;
      });

      if (!list.length) {
        host.innerHTML = '<div class="empty">没有匹配的节点</div>';
        return;
      }

      let html = '<table class="tbl"><tbody>' + list.map(x => {
        const sel = x.id === this._sel ? ' background:var(--bg-sunken)' : '';
        const noSrc = !x.source;
        return '<tr data-id="' + Fmt.esc(x.id || '') + '" style="cursor:pointer' + sel + '">' +
          '<td style="width:52%"><span class="mono small">' + Fmt.esc(x.id || '—') + '</span>' +
            '<div class="small mute">' + Fmt.esc(x.label || '') + '</div></td>' +
          '<td class="num small" style="width:30%">' + Fmt.esc(formatVal(x.value)) + '</td>' +
          '<td style="width:18%">' + (noSrc
            ? '<span class="chip warn">无来源</span>'
            : '<span class="chip ok">✓</span>') + '</td>' +
          '</tr>';
      }).join('') + '</tbody></table>';

      host.innerHTML = html;

      host.querySelectorAll('tr[data-id]').forEach(tr => {
        tr.addEventListener('click', () => {
          const id = tr.getAttribute('data-id');
          const node = this._nodes.find(y => y.id === id);
          if (node) { this._sel = id; this._renderList(); this._showDetail(node); }
        });
      });
    },

    _showDetail(n) {
      const host = this._detailHost;
      if (!host) return;

      let html = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(n.label || n.id || '—') + '</div>' +
        '<div class="card-sub mono">' + Fmt.esc(n.id || '') + '</div></div>';

      html += '<div style="font-size:var(--fs-xl);font-weight:600;margin-bottom:var(--sp-3)">' +
        Fmt.esc(formatVal(n.value)) +
        (n.unit ? '<span class="stat-unit">' + Fmt.esc(n.unit) + '</span>' : '') + '</div>';

      html += '<table class="tbl"><tbody>';
      if (n.formula) {
        html += '<tr><td class="row-label" style="width:22%">公式</td>' +
          '<td class="mono small">' + Fmt.esc(n.formula) + '</td></tr>';
      }
      html += '<tr><td class="row-label">来源</td><td>' +
        (n.source
          ? '<span class="mono small">' + Fmt.esc(n.source) + '</span>'
          : '<span class="chip warn">未标注</span>') + '</td></tr>';

      if (n.inputs && n.inputs.length) {
        html += '<tr><td class="row-label">引用</td><td>' +
          n.inputs.map(x => '<span class="chip mono">' + Fmt.esc(x) + '</span>').join(' ') +
          '</td></tr>';
      }
      if (n.note) {
        html += '<tr><td class="row-label">备注</td><td class="small">' + Fmt.esc(n.note) + '</td></tr>';
      }
      html += '</tbody></table>';

      host.innerHTML = html;
    },

    unmount() {},
  };

  function formatVal(v) {
    if (v == null) return '—';
    if (typeof v === 'number') {
      if (!isFinite(v)) return '—';
      if (Math.abs(v) >= 1000) return Fmt.num(v, Math.abs(v) >= 10000 ? 0 : 2);
      return String(Math.round(v * 10000) / 10000);
    }
    const s = String(v);
    return s.length > 60 ? s.slice(0, 60) + '…' : s;
  }

  window.M1TraceView = M1TraceView;
})();
