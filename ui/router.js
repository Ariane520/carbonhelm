/**
 * ui/router.js —— 视图切换
 *
 * 不用 URL 路由：
 *   file:// 下 history.pushState 受限，且刷新页面会丢失所有内存中的计算结果。
 *   用状态切视图，状态不丢。
 */
(function () {
  'use strict';

  /**
   * 路由表
   *   nav        左侧高亮的分组
   *   requires   需要哪个模块的结果（没有则灰显并提示）
   */
  const ROUTES = {
    'home':        { view: 'HomeView',       nav: 'home', requires: null },
    'm1':          { view: 'M1VoyageView',   nav: 'm1',   requires: null },
    'm1.annual':   { view: 'M1AnnualView',   nav: 'm1',   requires: 'M1.1' },
    'm1.tracks':   { view: 'M1TracksView',   nav: 'm1',   requires: 'M1.1' },
    'm1.trace':    { view: 'M1TraceView',    nav: 'm1',   requires: 'M1.1' },
    'm1.assume':   { view: 'M1AssumeView',   nav: 'm1',   requires: 'M1.1' },
    'm2':          { view: 'M2LibraryView',  nav: 'm2',   requires: null },
    'm2.compare':  { view: 'M2CompareView',  nav: 'm2',   requires: null },
    'm2.diff':     { view: 'M2DiffView',     nav: 'm2',   requires: 'M2.2' },
    'm2.preset':   { view: 'M2PresetView',   nav: 'm2',   requires: null },
    'm3':          { view: 'M3DeficitView',  nav: 'm3',   requires: 'M1.2' },
    'm3.choose':   { view: 'M3ChooseView',   nav: 'm3',   requires: 'M3.1' },
    'm3.pool':     { view: 'M3PoolView',     nav: 'm3',   requires: 'M3.1' },
    'm3.advice':   { view: 'M3AdviceView',   nav: 'm3',   requires: 'M1.2' },
    'm4':          { view: 'M4ReportView',   nav: 'm4',   requires: 'M1.2' },
    'm4.compare':  { view: 'M4CompareView',  nav: 'm4',   requires: 'M2.2' },
    'm4.export':   { view: 'M4ExportView',   nav: 'm4',   requires: null },
    'm5':          { view: 'M5CalendarView', nav: 'm5',   requires: null },
    'm5.api':      { view: 'M5ApiView',      nav: 'm5',   requires: null },
    'fleet':       { view: 'FleetView',      nav: 'fleet', requires: null },
    'fleet.report':{ view: 'FleetReportView',nav: 'fleet', requires: null },
    'ai':          { view: 'AIView',         nav: 'ai',   requires: null },
    'db.ships':    { view: 'DbShipsView',    nav: 'db',   requires: null },
    'db.routes':   { view: 'DbRoutesView',   nav: 'db',   requires: null },
    'db.ports':    { view: 'DbPortsView',    nav: 'db',   requires: null },
    'db.fuels':    { view: 'DbFuelsView',    nav: 'db',   requires: null },
    'db.regparams':{ view: 'DbRegParamsView',nav: 'db',   requires: null },
    'db.geo':      { view: 'DbGeoView',      nav: 'db',   requires: null },
    'map':         { view: 'MapWorldView',   nav: 'map',  requires: null },
  };

  const Router = {
    ROUTES: ROUTES,
    _current: null,
    _params: {},

    /** 切视图 */
    go(key, params) {
      const r = ROUTES[key];
      if (!r) {
        console.warn('[Router] 未知视图', key);
        return;
      }

      // 卸载上一个视图
      if (this._current) {
        const prev = ROUTES[this._current];
        const pv = prev && window[prev.view];
        if (pv && typeof pv.unmount === 'function') {
          try { pv.unmount(); } catch (e) { console.error('[Router] unmount 出错', e); }
        }
      }

      this._current = key;
      this._params = params || {};
      if (window.AppState) AppState.view = key;

      // 同步到 URL hash（file:// 下允许；不涉及 pushState）
      this._syncingHash = true;
      try {
        if (location.hash !== '#' + key) location.hash = key;
      } catch (e) { /* ignore */ }
      this._syncingHash = false;

      // 更新导航高亮与面包屑（高亮按路由精确匹配，见 _syncNav）
      this._syncNav(r.nav, key);
      this._syncCrumb(key);

      // 渲染
      const host = document.getElementById('view-root');
      if (!host) { console.error('[Router] 找不到 #view-root'); return; }
      host.innerHTML = '';

      const view = window[r.view];
      if (!view || typeof view.mount !== 'function') {
        host.innerHTML = '<div class="empty">' +
          Fmt.esc(I18N.t('empty.notYet')) + '：' + Fmt.esc(r.view) + '</div>';
        return;
      }

      const inner = document.createElement('div');
      inner.className = 'view-inner';
      host.appendChild(inner);

      try {
        view.mount(inner, this._params);
      } catch (e) {
        console.error('[Router] mount 出错', key, e);
        inner.innerHTML = '<div class="banner danger"><span class="banner-icon">!</span><span>' +
          Fmt.esc('视图渲染失败：' + e.message) + '</span></div>';
      }

      // 英文模式：把刚渲染出来的视图文本局部化为英文（词典 + 规则 + 数据名）
      if (window.I18N && I18N.localize) I18N.localize(inner);

      // 滚回顶部
      const viewEl = document.getElementById('view-root');
      if (viewEl) viewEl.scrollTop = 0;
    },

    /** 重新渲染当前视图（切语言时用） */
    rego() {
      if (!this._current) return;
      const key = this._current, params = this._params;
      this._current = null;       // 防止 unmount 被重复调用
      this.go(key, params);
    },

    _syncNav(navKey, routeKey) {
      // 先按「路由」精确匹配：数据与工具下六个库共用 data-nav="db"，按分组点亮会六个一起亮。
      // 路由本身不在导航里（如 m1.annual / m2.compare / m3.choose）时，退回按分组 data-nav 点亮。
      const items = document.querySelectorAll('.nav-item');
      let hitRoute = false;
      if (routeKey) {
        items.forEach(el => {
          if (el.getAttribute('data-route') === routeKey) hitRoute = true;
        });
      }
      items.forEach(el => {
        const on = hitRoute ? (el.getAttribute('data-route') === routeKey)
                            : (el.getAttribute('data-nav') === navKey);
        el.classList.toggle('on', on);
      });
    },

    _syncCrumb(key) {
      const el = document.getElementById('breadcrumb');
      if (!el) return;
      const r = ROUTES[key];
      const home = I18N.t('nav.home');
      const navName = I18N.t('nav.' + (r ? r.nav : 'home'));
      const viewEl = window[r ? r.view : ''];
      const pageTitle = (viewEl && viewEl.titleKey) ? I18N.t(viewEl.titleKey) : (r ? r.view : '');

      // 去重：相邻段重复就合并，避免出现「首页 / 首页 / 首页」
      const segs = [home, navName, pageTitle];
      const out = [];
      segs.forEach(s => { if (s && out[out.length - 1] !== s) out.push(s); });

      el.innerHTML = out.map((s, i) => {
        const last = i === out.length - 1;
        return '<span class="' + (last ? 'cur' : '') + '">' + Fmt.esc(s) + '</span>';
      }).join('<span class="sep">/</span>');
    },
  };

  /* 浏览器前进/后退或直接改 hash 时切视图 */
  window.addEventListener('hashchange', function () {
    if (Router._syncingHash) return;
    const key = location.hash.replace(/^#/, '');
    if (key && ROUTES[key] && key !== Router._current) {
      Router.go(key);
    }
  });

  window.Router = Router;
})();
