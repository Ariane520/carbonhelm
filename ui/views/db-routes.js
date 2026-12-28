/**
 * ui/views/db-routes.js —— 航线库
 *
 * 表格 + 详情抽屉。
 * 详情里把「经过的咽喉（含通过时间与限速）」与「该月环境影响」列清楚——
 * 咽喉本轮已纳入计算，航线详情必须能看出这段占多少时间与油。
 */
(function () {
  'use strict';

  const DbRoutesView = {
    titleKey: 'page.db.routes.title',
    _q: '',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.routes.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.routes.desc')) + '</p>';
      host.appendChild(head);

      // 搜索
      const bar = document.createElement('div');
      bar.className = 'card mb-4';
      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.placeholder = '搜索航线 ID / 起讫港…';
      inp.value = this._q;
      inp.addEventListener('input', (e) => {
        this._q = e.target.value.trim().toLowerCase();
        this._renderTable(tblCard);
      });
      bar.appendChild(inp);
      host.appendChild(bar);

      const tblCard = document.createElement('div');
      host.appendChild(tblCard);
      this._renderTable(tblCard);
    },

    _renderTable(card) {
      const list = DATA.routes.items.filter(r => {
        if (!this._q) return true;
        const s = (r.id + ' ' + (r.fromZh || '') + ' ' + (r.toZh || '') + ' ' +
          (r.fromLocode || '') + ' ' + (r.toLocode || '')).toLowerCase();
        return s.indexOf(this._q) >= 0;
      });

      card.innerHTML = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:26%">航线</th>' +
        '<th style="width:12%">起讫</th>' +
        '<th class="num" style="width:10%">里程 nm</th>' +
        '<th style="width:12%">地理覆盖</th>' +
        '<th class="num" style="width:8%">ETS 份额</th>' +
        '<th style="width:20%">经过咽喉</th>' +
        '<th style="width:12%"></th>' +
        '</tr></thead><tbody>' +
        list.map(r => this._row(r)).join('') +
        '</tbody></table>' +
        (list.length ? '' : '<div class="empty">' + Fmt.esc(I18N.t('empty.noData')) + '</div>') +
        '</div>';

      card.querySelectorAll('button[data-rid]').forEach(b => {
        b.addEventListener('click', () => this._detail(b.getAttribute('data-rid')));
      });
    },

    _row(r) {
      const cps = (r.chokepoints || []).map(id => {
        const cp = DATA.chokepoints.items.find(x => x.id === id);
        return cp ? cp.nameZh : id;
      }).join('、') || '<span class="mute">—</span>';

      const scopeCls = r.geoScope === 'non_eu' ? 'mute' : '';
      return '<tr>' +
        '<td>' + Fmt.esc(r.fromZh) + ' → ' + Fmt.esc(r.toZh) +
          '<div class="small mute mono">' + Fmt.esc(r.id) + '</div></td>' +
        '<td class="small mono">' + Fmt.esc(r.fromLocode) + '–' + Fmt.esc(r.toLocode) + '</td>' +
        '<td class="num">' + Fmt.num(r.distanceNm, 0) + '</td>' +
        '<td class="small ' + scopeCls + '">' + Fmt.esc(r.geoScope || '—') + '</td>' +
        '<td class="num">' + Fmt.esc(r.etsShare != null ? r.etsShare : '—') + '</td>' +
        '<td class="small">' + cps + '</td>' +
        '<td><button class="btn sm" data-rid="' + Fmt.esc(r.id) + '">' +
          Fmt.esc(I18N.t('btn.detail')) + '</button></td>' +
        '</tr>';
    },

    /** 航线详情：里程 / 跨度 / 咽喉（含通过时间）/ 该月环境影响 */
    _detail(rid) {
      const r = DATA.routes.items.find(x => x.id === rid);
      if (!r) return;

      const month = AppState.prefs.mapMonth || 1;
      let env = null;
      try { env = Store.getRouteBreakdown(rid, month); } catch (e) { env = null; }

      let html = '';

      // 基本
      html += '<div class="card mb-3"><div class="card-head"><div class="card-title">基本</div></div>';
      html += '<table class="tbl"><tbody>' +
        row('里程', Fmt.num(r.distanceNm, 0) + ' nm（' + Fmt.num(r.distanceNm * 1.852, 0) + ' km）') +
        row('起点', (r.fromZh || '') + '　' + (r.fromLocode || '')) +
        row('终点', (r.toZh || '') + '　' + (r.toLocode || '')) +
        row('地理覆盖', (r.geoScope || '—') + '　ETS 份额 ' + (r.etsShare != null ? r.etsShare : '—')) +
        row('路径点', (r.path ? r.path.length : 0) + ' 个') +
        row('走廊', (r.corridors || []).join('、') || '—') +
        '</tbody></table></div>';

      // 咽喉（含通过时间与限速）
      const cps = (r.chokepoints || []).map(id => DATA.chokepoints.items.find(x => x.id === id)).filter(Boolean);
      if (cps.length) {
        html += '<div class="card mb-3"><div class="card-head">' +
          '<div class="card-title">经过的咽喉</div>' +
          '<div class="card-sub">本轮已纳入计算</div></div>' +
          '<table class="tbl"><thead><tr>' +
          '<th>咽喉</th><th class="num">吃水上限</th><th class="num">通过时间</th>' +
          '<th class="num">限速</th></tr></thead><tbody>' +
          cps.map(c => '<tr>' +
            '<td>' + Fmt.esc(c.nameZh) + '</td>' +
            '<td class="num">' + (c.maxDraftM != null ? Fmt.num(c.maxDraftM, 1) + ' m' : '—') + '</td>' +
            '<td class="num">' + (c.transitTimeHMid != null ? Fmt.num(c.transitTimeHMid, 1) + ' h' : '—') +
              (Array.isArray(c.transitTimeH) ? '<div class="small mute">' +
                c.transitTimeH.join('—') + ' h</div>' : '') + '</td>' +
            '<td class="num">' + (c.speedLimitKn != null ? Fmt.num(c.speedLimitKn, 1) + ' kn' : '—') + '</td>' +
            '</tr>').join('') +
          '</tbody></table></div>';
      }

      // 该月环境
      if (env) {
        const t = env.totals || {};
        html += '<div class="card mb-3"><div class="card-head">' +
          '<div class="card-title">' + I18N.month(month) + ' 的环境</div></div>';
        html += '<table class="tbl"><tbody>' +
          row('洋流净分量', (t.netCurrentKn != null ? Fmt.signed(t.netCurrentKn, 2) + ' kn' : '—')) +
          row('季风阻力', (t.windResistancePct != null ? Fmt.signedPct(t.windResistancePct) : '—')) +
          row('风带阻力', (t.windBeltResistancePct != null ? Fmt.signedPct(t.windBeltResistancePct) : '—')) +
          row('冰区阻力', (t.iceResistancePct != null ? Fmt.signedPct(t.iceResistancePct) : '—')) +
          row('走廊季节修正', (t.seasonalResistancePct != null ? Fmt.signedPct(t.seasonalResistancePct) : '—')) +
          row('合计阻力', (t.combinedResistancePct != null ? Fmt.signedPct(t.combinedResistancePct) : '—')) +
          row('通过时间合计', (env.transitHoursTotal != null ? Fmt.num(env.transitHoursTotal, 1) + ' h' : '—')) +
          '</tbody></table>';

        if ((env.currentEffects || []).length) {
          html += '<div class="small mute mt-2">受 ' + env.currentEffects.length + ' 条洋流影响：' +
            env.currentEffects.map(c => c.nameZh + ' ' + (c.effect || '')).join('、') + '</div>';
        }
        html += '</div>';
      }

      // 来源
      html += '<div class="card"><div class="card-head"><div class="card-title">数据来源</div></div>' +
        '<div class="small">' + Fmt.esc(r.distanceSource || '—') + '</div>' +
        '<div class="small mute mt-1">核实状态：' +
        (r.verified ? '✓ ' + I18N.t('warn.verified') : '○ ' + I18N.t('warn.unverified')) + '</div></div>';

      TraceDrawer.open((r.fromZh || '') + ' → ' + (r.toZh || ''), [], {
        html: html,
        onFull: () => Router.go('map'),
      });
    },

    unmount() {},
  };

  function row(k, v) {
    return '<tr><td class="row-label" style="width:120px">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.DbRoutesView = DbRoutesView;
})();
