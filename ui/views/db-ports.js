/**
 * ui/views/db-ports.js —— 港口库
 */
(function () {
  'use strict';

  const DbPortsView = {
    titleKey: 'page.db.ports.title',
    _q: '',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.ports.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.ports.desc')) + '</p>';
      host.appendChild(head);

      const bar = document.createElement('div');
      bar.className = 'card mb-4';
      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.placeholder = '搜索港口名 / LOCODE / 国家…';
      inp.value = this._q;
      inp.addEventListener('input', (e) => {
        this._q = e.target.value.trim().toLowerCase();
        this._render(this._card);
      });
      bar.appendChild(inp);
      host.appendChild(bar);

      this._card = document.createElement('div');
      host.appendChild(this._card);
      this._render(this._card);
    },

    _render(card) {
      const list = DATA.ports.items.filter(p => {
        if (!this._q) return true;
        const s = ((p.nameZh || '') + ' ' + (p.nameEn || '') + ' ' + (p.locode || '') +
          ' ' + (p.country || '')).toLowerCase();
        return s.indexOf(this._q) >= 0;
      });

      card.innerHTML = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:10%">LOCODE</th>' +
        '<th style="width:26%">港口</th>' +
        '<th style="width:14%">国家</th>' +
        '<th class="num" style="width:12%">纬度</th>' +
        '<th class="num" style="width:12%">经度</th>' +
        '<th style="width:26%">标记</th>' +
        '</tr></thead><tbody>' +
        list.map(p => {
          const tags = [];
          if (p.euMember) tags.push('<span class="chip ok">EU</span>');
          if ((p.ecaZones || []).length) tags.push('<span class="chip warn">ECA</span>');
          if (p.coordDef) tags.push('<span class="chip">坐标已核</span>');
          return '<tr>' +
            '<td class="mono small">' + Fmt.esc(p.locode) + '</td>' +
            '<td>' + Fmt.esc(p.nameZh || '') +
              (p.nameEn ? '<div class="small mute">' + Fmt.esc(p.nameEn) + '</div>' : '') + '</td>' +
            '<td class="small">' + Fmt.esc(p.country || '—') + '</td>' +
            '<td class="num mono">' + Fmt.num(p.lat, 2) + '</td>' +
            '<td class="num mono">' + Fmt.num(p.lon, 2) + '</td>' +
            '<td class="small">' + (tags.join(' ') || '—') + '</td>' +
            '</tr>';
        }).join('') +
        '</tbody></table>' +
        (list.length ? '' : '<div class="empty">' + Fmt.esc(I18N.t('empty.noData')) + '</div>') +
        '</div>' +
        '<div class="small mute mt-2">共 ' + list.length + ' 个港口</div>';
    },

    unmount() {},
  };

  window.DbPortsView = DbPortsView;
})();
