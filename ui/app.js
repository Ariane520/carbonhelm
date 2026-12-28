/**
 * ui/app.js —— UI 入口
 *
 * 职责：
 *   1. 检查引擎是否就绪（20 个模块、数据版本）
 *   2. 建导航、绑语言切换
 *   3. 全局错误处理
 *   4. 启动路由
 */
(function () {
  'use strict';

  /* ---------- 1. 全局错误处理 ---------- */
  window.addEventListener('error', function (e) {
    console.error('[UI] 未捕获错误', e.message, e.filename, e.lineno, e.colno);
    if (window.WarningBanner) {
      WarningBanner.global('danger', '界面错误：' + e.message);
    }
  });
  window.addEventListener('unhandledrejection', function (e) {
    console.error('[UI] 未处理的 Promise 拒绝', e.reason);
  });

  /* ---------- 2. 导航结构 ---------- */
  const NAV = [
    { group: 'nav.groupCore', items: [
      { key: 'home', nav: 'home', no: '', icon: '●' },
      { key: 'm1',   nav: 'm1',   no: '1' },
      { key: 'm2',   nav: 'm2',   no: '2' },
      { key: 'm3',   nav: 'm3',   no: '3' },
      { key: 'm4',   nav: 'm4',   no: '4' },
      { key: 'm5',   nav: 'm5',   no: '5' },
    ]},
    { group: 'nav.groupFleet', items: [
      { key: 'fleet', nav: 'fleet', no: '⚓' },
    ]},
    { group: 'nav.groupAi', items: [
      { key: 'ai', nav: 'ai', no: '✦' },
    ]},
    { group: 'nav.groupData', items: [
      { key: 'db.ships',     nav: 'db',  no: '◱' },
      { key: 'db.routes',    nav: 'db',  no: '◱', sub: true },
      { key: 'db.ports',     nav: 'db',  no: '◱', sub: true },
      { key: 'db.fuels',     nav: 'db',  no: '◱', sub: true },
      { key: 'db.regparams', nav: 'db',  no: '◱', sub: true },
      { key: 'db.geo',       nav: 'db',  no: '◱', sub: true },
      { key: 'map',          nav: 'map', no: '◎' },
    ]},
  ];

  /* 数据库子项的显示名走各自的页面标题键 */
  const DB_LABEL = {
    'db.ships':     'ships',
    'db.routes':    'routes',
    'db.ports':     'ports',
    'db.fuels':     'fuels',
    'db.regparams': 'regparams',
    'db.geo':       'geo',
  };

  function buildNav() {
    const host = document.getElementById('nav');
    if (!host) return;
    host.innerHTML = '';

    NAV.forEach(g => {
      const gEl = document.createElement('div');
      gEl.className = 'nav-group';
      const tEl = document.createElement('div');
      tEl.className = 'nav-group-title';
      tEl.setAttribute('data-i18n', g.group);
      gEl.appendChild(tEl);

      g.items.forEach(it => {
        const b = document.createElement('button');
        b.className = 'nav-item' + (it.sub ? ' nav-sub' : '');
        b.setAttribute('data-nav', it.nav);
        b.setAttribute('data-route', it.key);
        if (it.sub) b.style.paddingLeft = 'calc(var(--sp-4) + 10px)';

        const no = document.createElement('span');
        no.className = 'nav-no';
        no.textContent = it.no || '';
        if (!it.no) no.style.visibility = 'hidden';
        b.appendChild(no);

        const label = document.createElement('span');
        if (it.nav === 'db') {
          label.setAttribute('data-i18n', 'page.db.' + DB_LABEL[it.key] + '.title');
        } else {
          label.setAttribute('data-i18n', 'nav.' + it.nav);
        }
        b.appendChild(label);

        b.addEventListener('click', () => Router.go(it.key));
        gEl.appendChild(b);
      });
      host.appendChild(gEl);
    });
  }

  /* ---------- 3. 顶部语言切换 ---------- */
  function bindLang() {
    document.querySelectorAll('.lang-switch button').forEach(b => {
      b.addEventListener('click', () => I18N.switchTo(b.getAttribute('data-lang')));
    });
    // 初始高亮
    document.querySelectorAll('.lang-switch button').forEach(b => {
      b.classList.toggle('on', b.getAttribute('data-lang') === AppState.lang);
    });
  }

  /* ---------- 4. 数据版本徽章 + 市场数据时效徽章 ---------- */
  function fillVersion() {
    const el = document.getElementById('data-version');
    if (el) {
      const v = (typeof DATA !== 'undefined' && DATA.regParams && DATA.regParams.meta)
        ? DATA.regParams.meta.dataVersion : null;
      el.textContent = v || '—';
      el.title = I18N.t('app.dataVersion') + '：' + (v || '—');
      // 底栏那份也要填（此前一直显示「—」）
      const fv = document.getElementById('foot-version');
      if (fv) fv.textContent = v || '—';
    }

    // 市场数据时效徽章（EUA / 燃料价来自哪天的哪个源）
    const mEl = document.getElementById('market-asof');
    if (mEl && typeof window.MarketLive !== 'undefined' && window.MarketLive.text) {
      const ml = window.MarketLive;
      const m = (typeof DATA !== 'undefined' && DATA.regParams && DATA.regParams.market) || {};
      const asOf = ml.asOf || m.euaPriceAsOf || '';
      mEl.style.display = '';
      mEl.textContent = (ml.isLive ? '市场 ' : '市场(静态) ') +
        'EUA €' + m.euaPriceEur + (asOf ? ' · ' + String(asOf).slice(5) : '');
      mEl.title = '市场数据时效：' + ml.text();
    }
  }

  /* ---------- 5. 引擎自检 ---------- */
  function checkEngine() {
    // 注意：引擎的对象是顶层 const 声明（全局词法绑定），
    //       typeof window.DATA 会是 undefined，必须裸写 typeof DATA。
    const problems = [];
    if (typeof DATA === 'undefined') problems.push('数据未加载（src/data.js）');
    if (typeof Core === 'undefined') problems.push('Core 未加载（engine/core.js）');
    if (typeof API === 'undefined') problems.push('API 未加载（engine/api.js）');
    if (typeof Fmt === 'undefined') problems.push('Fmt 未加载（ui/fmt.js）');

    let progress = null;
    if (typeof Core !== 'undefined' && Core.progress) {
      try { progress = Core.progress(); } catch (e) { /* ignore */ }
      if (progress && progress.implemented !== progress.total) {
        problems.push('引擎模块未全部实现：' + progress.implemented + '/' + progress.total);
      }
    }
    return { problems: problems, progress: progress };
  }

  /* ---------- 6. 启动 ---------- */
  function boot() {
    I18N.initLang();
    buildNav();
    bindLang();
    I18N.apply();          // 翻译静态文案
    fillVersion();
    // 英文模式：启动即局部化整页 + 起 MutationObserver 兜底动态节点
    if (I18N.startObserver) I18N.startObserver();
    if (I18N.localize) I18N.localize(document.body);

    const chk = checkEngine();
    if (chk.problems.length) {
      WarningBanner.global('danger',
        '引擎未就绪，界面功能不可用：' + chk.problems.join('；'));
    }

    // 顶部「帮助」抽屉：给一条决策路径
    const helpBtn = document.getElementById('btn-help');
    if (helpBtn) {
      helpBtn.addEventListener('click', () => {
        TraceDrawer.open(I18N.t('app.tagline'), [], {
          html: '<p class="dim">' + I18N.t('page.home.desc') + '</p>' +
                '<p class="small mute">引擎模块 ' +
                (chk.progress ? chk.progress.implemented + '/' + chk.progress.total : '—') +
                ' · 数据版本 ' + ((typeof DATA !== 'undefined' && DATA.regParams.meta)
                  ? DATA.regParams.meta.dataVersion : '—') + '</p>',
        });
      });
    }

    // 支持 #db.ships 这类直达链接（刷新后位置不丢）
    const startKey = (location.hash || '').replace(/^#/, '');
    Router.go((startKey && Router.ROUTES[startKey]) ? startKey : 'home');
    console.log('[UI] 已启动；引擎模块 ' +
      (chk.progress ? chk.progress.implemented + '/' + chk.progress.total : '?') +
      '；语言 ' + AppState.lang);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // 暴露给自检页
  window.__APP__ = { checkEngine: checkEngine, boot: boot };
})();
