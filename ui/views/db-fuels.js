/**
 * ui/views/db-fuels.js —— 燃料库
 *
 * 双口径（AR5 / AR4）必须并排——否则用户会以为是重复数据。
 */
(function () {
  'use strict';

  const DbFuelsView = {
    titleKey: 'page.db.fuels.title',

    mount(host) {
      host.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.fuels.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.fuels.desc')) + '</p>';
      host.appendChild(head);

      const note = document.createElement('div');
      note.className = 'banner info';
      note.innerHTML = '<span class="banner-icon">i</span><span>' +
        'GWP 分三口径：<b>EU ETS</b> 与 <b>IMO LCA</b> 用 AR5（CH<sub>4</sub>=28、N<sub>2</sub>O=265）；' +
        '<b>FuelEU</b> 用 AR4（CH<sub>4</sub>=25、N<sub>2</sub>O=298）。' +
        '同一吨甲烷两套权重差 12%，不能混用。</span>';
      host.appendChild(note);

      const fuels = DATA.fuels.items;
      const card = document.createElement('div');
      card.className = 'card';
      card.style.padding = '0';
      card.style.overflow = 'hidden';

      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:18%">燃料</th>' +
        '<th class="num" style="width:8%">CF</th>' +
        '<th class="num" style="width:10%">LCV<br><span class="small mute">MJ/t</span></th>' +
        '<th class="num" style="width:10%">WtT<br><span class="small mute">gCO2e/MJ</span></th>' +
        '<th class="num" style="width:10%">TtW<br><span class="small mute">gCO2e/MJ</span></th>' +
        '<th class="num" style="width:10%">WtW<br><span class="small mute">gCO2e/MJ</span></th>' +
        '<th class="num" style="width:10%">TtW AR5</th>' +
        '<th class="num" style="width:10%">TtW AR4</th>' +
        '<th style="width:14%">备注</th>' +
        '</tr></thead><tbody>';

      fuels.forEach(f => {
        html += '<tr>' +
          '<td><b>' + Fmt.esc(f.nameZh) + '</b>' +
            '<div class="small mute">' + Fmt.esc(f.id) + '</div></td>' +
          '<td class="num">' + Fmt.num(f.cf, 4) + '</td>' +
          '<td class="num">' + Fmt.num(f.lcv, 0) + '</td>' +
          '<td class="num">' + Fmt.num(f.wtt, 2) + '</td>' +
          '<td class="num">' + Fmt.num(f.ttw, 2) + '</td>' +
          '<td class="num"><b>' + Fmt.num(f.wtw, 2) + '</b></td>' +
          '<td class="num">' + Fmt.num(f.ttwAr5 != null ? f.ttwAr5 : f.ttw, 2) + '</td>' +
          '<td class="num">' + Fmt.num(f.ttwAr4 != null ? f.ttwAr4 : f.ttw, 2) + '</td>' +
          '<td class="small dim">' + Fmt.esc(f.note || '—') + '</td>' +
          '</tr>';
      });

      html += '</tbody></table>';
      card.innerHTML = html;
      host.appendChild(card);

      const foot = document.createElement('div');
      foot.className = 'small mute mt-2';
      foot.textContent = '共 ' + fuels.length + ' 种燃料。WtW = WtT + TtW；CF 为碳含量（t CO2 / t 燃料）。';
      host.appendChild(foot);
    },

    unmount() {},
  };

  window.DbFuelsView = DbFuelsView;
})();
