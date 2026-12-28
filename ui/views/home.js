/**
 * ui/views/home.js —— 首页
 *
 * 三块内容：
 *   1. 六张场景卡（按用户的问题分，不按模块分）
 *   2. 合规倒计时（M5.1 摘要）
 *   3. 数据概览 + 最近活动（M5.4）
 */
(function () {
  'use strict';

  const SCENES = [
    { key: 'scene1', go: 'm1',              accent: 'var(--c-ets)' },
    { key: 'scene2', go: 'm2',              accent: 'var(--c-fueleu)' },
    { key: 'scene3', go: 'm3',              accent: 'var(--c-cii)' },
    { key: 'scene4', go: 'm5',              accent: 'var(--color-warn, #d97706)' },
    { key: 'scene5', go: 'm1',              accent: 'var(--c-ets)' },
    { key: 'scene6', go: 'db.ships',        accent: 'var(--c-density)' },
  ];

  const HomeView = {
    titleKey: 'nav.home',

    mount(host) {
      host.innerHTML = '';

      /* ---------- Hero ---------- */
      const hero = document.createElement('div');
      hero.className = 'mb-4';
      hero.innerHTML =
        '<h1 class="page-title" style="font-size:var(--fs-xl)">' +
          Fmt.esc(I18N.t('page.home.title')) + '</h1>' +
        '<p class="page-desc mb-3">' + Fmt.esc(I18N.t('page.home.desc')) + '</p>';
      const btns = document.createElement('div');
      btns.className = 'flex gap-3';
      const b1 = document.createElement('button');
      b1.className = 'btn primary';
      b1.textContent = I18N.t('home.cta.calc');
      b1.addEventListener('click', () => Router.go('m1'));
      const b2 = document.createElement('button');
      b2.className = 'btn';
      b2.textContent = I18N.t('home.cta.data');
      b2.addEventListener('click', () => Router.go('db.ships'));
      btns.appendChild(b1); btns.appendChild(b2);
      hero.appendChild(btns);
      host.appendChild(hero);

      /* ---------- 数据概览 ---------- */
      const stats = [
        { label: I18N.t('home.stat.ships'),        value: count(DATA.shipTypes) },
        { label: I18N.t('home.stat.routes'),       value: count(DATA.routes) },
        { label: I18N.t('home.stat.ports'),        value: count(DATA.ports) },
        { label: I18N.t('home.stat.fuels'),        value: count(DATA.fuels) },
        { label: I18N.t('home.stat.currents'),     value: (DATA.oceanography && DATA.oceanography.currents || []).length },
        { label: I18N.t('home.stat.chokepoints'),  value: count(DATA.chokepoints) },
      ];
      const statWrap = document.createElement('div');
      statWrap.className = 'grid grid-auto mb-4';
      stats.forEach(s => StatCard.render(statWrap, { label: s.label, value: s.value }));
      host.appendChild(statWrap);

      /* ---------- 六张场景卡 ---------- */
      const scenesWrap = document.createElement('div');
      scenesWrap.className = 'card';
      scenesWrap.innerHTML = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(I18N.t('home.scenes.title')) + '</div></div>';
      const grid = document.createElement('div');
      grid.className = 'grid grid-3';

      SCENES.forEach(s => {
        const el = document.createElement('button');
        el.className = 'card';
        el.style.cssText = 'text-align:left;cursor:pointer;border-left:3px solid ' + s.accent +
          ';background:var(--bg);';
        el.innerHTML =
          '<div style="font-weight:600;margin-bottom:var(--sp-1)">' +
            Fmt.esc(I18N.t('home.' + s.key)) + '</div>' +
          '<div class="small dim">' + Fmt.esc(I18N.t('home.' + s.key + '.sub')) + '</div>';
        el.addEventListener('mouseenter', () => { el.style.background = 'var(--bg-alt)'; });
        el.addEventListener('mouseleave', () => { el.style.background = 'var(--bg)'; });
        el.addEventListener('click', () => Router.go(s.go));
        grid.appendChild(el);
      });
      scenesWrap.appendChild(grid);
      host.appendChild(scenesWrap);

      /* ---------- 合规倒计时 ---------- */
      host.appendChild(this._deadlines());

      /* ---------- 最近计算 + 我的方案 ---------- */
      const row = document.createElement('div');
      row.className = 'grid grid-2 mt-4';
      row.appendChild(this._recent());
      row.appendChild(this._scenarios());
      host.appendChild(row);
    },

    /** 合规倒计时：取 M5.1 摘要 */
    _deadlines() {
      const card = document.createElement('div');
      card.className = 'card mt-4';
      card.innerHTML = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(I18N.t('home.deadline.title')) + '</div>' +
        '<div class="card-sub">M5.1</div></div>';

      const body = document.createElement('div');
      let r = null;
      try {
        // 用【当年】而不是去年：
        // 12 月时用户关心的是「今年的账什么时候交」，死线在明年；
        // 若用去年，死线全部落在今年且大概率已过，显示出来全是「已逾期」没有意义。
        r = Core.run('M5.1', {
          year: new Date().getFullYear(),
          context: { hasPooling: true, ciiRating: 'E' },
        });
      } catch (e) { r = { ok: false, message: e.message }; }

      if (!r || !r.ok) {
        body.innerHTML = '<div class="empty">' + Fmt.esc((r && r.message) || I18N.t('empty.noData')) + '</div>';
        card.appendChild(body);
        return card;
      }

      const rows = (r.data.formatted && r.data.formatted.rows) || [];
      const LV = { overdue: 'bad', critical: 'warn', soon: 'warn', normal: '' };
      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:80px">轨道</th><th>事项</th>' +
        '<th class="num" style="width:110px">截止</th>' +
        '<th class="num nowrap" style="width:120px">剩余</th>' +
        '<th style="width:70px">状态</th></tr></thead><tbody>';
      rows.slice(0, 6).forEach(x => {
        html += '<tr>' +
          '<td>' + Fmt.esc(x.track) + '</td>' +
          '<td>' + Fmt.esc(x.label) + '</td>' +
          '<td class="num mono">' + Fmt.esc(x.dueDate) + '</td>' +
          '<td class="num nowrap">' + Fmt.esc(x.daysLeft) + '</td>' +
          '<td><span class="chip ' + (LV[x.urgency] || '') + '">' +
            Fmt.esc(x.urgencyLabel || '') + '</span></td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      body.innerHTML = html;
      card.appendChild(body);

      const missing = (r.data.formatted && r.data.formatted.missingRows) || [];
      if (missing.length) {
        const m = document.createElement('div');
        m.className = 'small mute mt-2';
        m.textContent = 'ⓘ ' + missing.length + ' 项无倒计时：' +
          missing.map(x => x.label).join('、');
        card.appendChild(m);
      }
      return card;
    },

    /** 最近计算：取 M5.4 */
    _recent() {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(I18N.t('home.recent.title')) + '</div></div>';
      const body = document.createElement('div');
      let r = null;
      try { r = Core.run('M5.4', { action: 'list', limit: 6 }); } catch (e) { r = null; }
      const rows = (r && r.ok && r.data.formatted && r.data.formatted.historyRows) || [];
      if (!rows.length) {
        body.innerHTML = '<div class="empty small">' + Fmt.esc(I18N.t('empty.noData')) + '</div>';
      } else {
        body.innerHTML = '<table class="tbl"><tbody>' + rows.map(x =>
          '<tr><td class="mono small" style="width:150px">' + Fmt.esc(x.at) + '</td>' +
          '<td><span class="chip">' + Fmt.esc(x.module || '—') + '</span></td>' +
          '<td class="small">' + Fmt.esc(x.label) + '</td></tr>').join('') + '</tbody></table>';
      }
      card.appendChild(body);
      return card;
    },

    /** 我的方案 */
    _scenarios() {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">' +
        Fmt.esc(I18N.t('home.ships.title')) + '</div></div>';
      const body = document.createElement('div');
      let r = null;
      try { r = Core.run('M5.4', { action: 'list', limit: 6 }); } catch (e) { r = null; }
      const rows = (r && r.ok && r.data.formatted && r.data.formatted.scenarioRows) || [];
      if (!rows.length) {
        body.innerHTML = '<div class="empty small">' + Fmt.esc(I18N.t('empty.noData')) + '</div>';
      } else {
        body.innerHTML = '<table class="tbl"><tbody>' + rows.map(x =>
          '<tr><td>' + Fmt.esc(x.name || '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc(x.category || '—') + '</td>' +
          '<td class="num">' + Fmt.esc(x.totalCostEur != null ? Fmt.num(x.totalCostEur, 0) : '—') + '</td></tr>'
        ).join('') + '</tbody></table>';
      }
      card.appendChild(body);
      return card;
    },

    unmount() {},
  };

  function count(tbl) {
    if (!tbl) return 0;
    if (Array.isArray(tbl.items)) return tbl.items.length;
    return 0;
  }

  window.HomeView = HomeView;
})();
