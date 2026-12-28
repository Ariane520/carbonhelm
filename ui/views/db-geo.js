/**
 * ui/views/db-geo.js —— 地理库
 *
 * 五个 Tab：走廊 / 咽喉 / 洋流 / 季风 / 冰区
 * 洋流这一页要显示季节性（26/32 条有逐月 profile）——这是本轮补全的重点。
 */
(function () {
  'use strict';

  const TABS = [
    { key: 'corridors', label: '走廊' },
    { key: 'chokepoints', label: '咽喉' },
    { key: 'currents', label: '洋流' },
    { key: 'monsoons', label: '季风' },
    { key: 'windBelts', label: '风带' },
    { key: 'iceZones', label: '冰区' },
  ];

  const DbGeoView = {
    titleKey: 'page.db.geo.title',
    _tab: 'corridors',
    _month: 1,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.geo.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.geo.desc')) + '</p>';
      host.appendChild(head);

      const tabs = document.createElement('div');
      tabs.className = 'flex gap-2 mb-3';
      TABS.forEach(t => {
        const b = document.createElement('button');
        b.className = 'btn sm' + (this._tab === t.key ? ' primary' : '');
        b.textContent = t.label;
        b.addEventListener('click', () => {
          this._tab = t.key;
          this.mount(this._host);
        });
        tabs.appendChild(b);
      });

      const mSel = document.createElement('select');
      mSel.className = 'form-control';
      mSel.style.maxWidth = '120px';
      for (let m = 1; m <= 12; m++) {
        const o = document.createElement('option');
        o.value = m;
        o.textContent = I18N.month(m);
        if (m === this._month) o.selected = true;
        mSel.appendChild(o);
      }
      mSel.addEventListener('change', () => {
        this._month = Number(mSel.value);
        this.mount(this._host);
      });
      const right = document.createElement('div');
      right.className = 'flex gap-2';
      right.style.alignItems = 'center';
      right.innerHTML = '<span class="small dim">按月份看：</span>';
      right.appendChild(mSel);

      const bar = document.createElement('div');
      bar.className = 'flex-between mb-3';
      bar.appendChild(tabs);
      bar.appendChild(right);
      host.appendChild(bar);

      const body = document.createElement('div');
      host.appendChild(body);

      if (this._tab === 'corridors') this._corridors(body);
      else if (this._tab === 'chokepoints') this._chokepoints(body);
      else if (this._tab === 'currents') this._currents(body);
      else if (this._tab === 'monsoons') this._monsoons(body);
      else if (this._tab === 'windBelts') this._windBelts(body);
      else this._iceZones(body);
    },

    _corridors(host) {
      const list = DATA.corridors.items;
      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:22%">走廊</th><th style="width:18%">起止</th>' +
        '<th class="num" style="width:8%">路径点</th>' +
        '<th style="width:22%">挂载洋流</th><th style="width:16%">挂载季风</th>' +
        '<th style="width:14%">咽喉</th></tr></thead><tbody>';

      list.forEach(c => {
        const wp = (c.geometry && c.geometry.waypoints) || [];
        const first = wp.length ? (wp[0].name || '') : '';
        const last = wp.length ? (wp[wp.length - 1].name || '') : '';
        const cur = (c.currents || []).map(id => {
          const x = DATA.oceanography.currents.find(y => y.id === id);
          return x ? x.nameZh : id;
        }).join('、') || '<span class="mute">—</span>';
        const mon = (c.monsoons || []).map(id => {
          const x = DATA.oceanography.monsoons.find(y => y.id === id);
          return x ? x.nameZh : id;
        }).join('、') || '<span class="mute">—</span>';
        const cp = (c.chokepoints || []).map(id => {
          const x = DATA.chokepoints.items.find(y => y.id === id);
          return x ? x.nameZh : id;
        }).join('、') || '<span class="mute">—</span>';

        html += '<tr>' +
          '<td><b>' + Fmt.esc(c.nameZh) + '</b><div class="small mute mono">' +
            Fmt.esc(c.id) + '</div></td>' +
          '<td class="small dim">' + Fmt.esc(first) + '<br>→ ' + Fmt.esc(last) + '</td>' +
          '<td class="num">' + wp.length + '</td>' +
          '<td class="small">' + cur + '</td>' +
          '<td class="small">' + mon + '</td>' +
          '<td class="small">' + cp + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
      host.innerHTML = html;
    },

    _chokepoints(host) {
      const list = DATA.chokepoints.items;
      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:22%">咽喉</th><th class="num" style="width:9%">吃水上限</th>' +
        '<th class="num" style="width:9%">船宽上限</th>' +
        '<th class="num" style="width:12%">通过时间</th>' +
        '<th class="num" style="width:9%">限速</th>' +
        '<th style="width:30%">说明</th></tr></thead><tbody>';

      list.forEach(c => {
        const th = c.transitTimeHMid != null ? Fmt.num(c.transitTimeHMid, 1) + ' h' : '—';
        const range = Array.isArray(c.transitTimeH) ? c.transitTimeH.join('—') + ' h' : '';
        html += '<tr>' +
          '<td><b>' + Fmt.esc(c.nameZh) + '</b><div class="small mute mono">' +
            Fmt.esc(c.id) + '</div></td>' +
          '<td class="num">' + (c.maxDraftM != null ? Fmt.num(c.maxDraftM, 2) + ' m' : '—') + '</td>' +
          '<td class="num">' + (c.maxBeamM != null ? Fmt.num(c.maxBeamM, 2) + ' m' : '—') + '</td>' +
          '<td class="num">' + th + (range ? '<div class="small mute">' + range + '</div>' : '') + '</td>' +
          '<td class="num">' + (c.speedLimitKn != null ? Fmt.num(c.speedLimitKn, 1) + ' kn' : '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc(c.speedLimitNote || c.note || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
      host.innerHTML = html;
    },

    _currents(host) {
      const list = DATA.oceanography.currents;
      const m = this._month;

      const note = document.createElement('div');
      note.className = 'banner info';
      note.innerHTML = '<span class="banner-icon">i</span><span>共 <b>' + list.length +
        '</b> 条洋流；其中 <b>' + list.filter(c => c.seasonalProfile).length +
        '</b> 条有逐月季节性数据。下面「' + I18N.month(m) + '」列显示该月的实际方向与流速。</span>';
      host.appendChild(note);

      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:18%">洋流</th>' +
        '<th style="width:8%">类型</th>' +
        '<th class="num" style="width:9%">年均 kn</th>' +
        '<th class="num" style="width:9%">峰值 kn</th>' +
        '<th class="num" style="width:11%">' + I18N.month(m) + ' 方向</th>' +
        '<th class="num" style="width:9%">' + I18N.month(m) + ' kn</th>' +
        '<th style="width:36%">季节特征</th></tr></thead><tbody>';

      const TYPE_ZH = { warm: '暖流', cold: '寒流', seasonal: '季风反转', density: '密度流' };
      const TYPE_CLS = { warm: 'bad', cold: 'ok', seasonal: 'warn', density: '' };

      list.forEach(c => {
        const p = c.seasonalProfile && c.seasonalProfile[String(m)];
        const dir = p && p.dir != null ? p.dir : c.directionDeg;
        const kn = p && p.kn != null ? p.kn : (c.speedKn && c.speedKn.avg);
        html += '<tr>' +
          '<td><b>' + Fmt.esc(c.nameZh) + '</b>' +
            '<div class="small mute">' + Fmt.esc(c.nameEn || '') + '</div></td>' +
          '<td><span class="chip ' + (TYPE_CLS[c.type] || '') + '">' +
            Fmt.esc(TYPE_ZH[c.type] || c.type || '—') + '</span></td>' +
          '<td class="num">' + Fmt.num(c.speedKn && c.speedKn.avg, 1) + '</td>' +
          '<td class="num">' + Fmt.num(c.speedKn && c.speedKn.max, 1) + '</td>' +
          '<td class="num mono">' + (dir != null ? dir + '°' : '—') +
            '<div class="small mute">' + Fmt.esc(dirName(dir)) + '</div></td>' +
          '<td class="num"><b>' + Fmt.num(kn, 2) + '</b></td>' +
          '<td class="small dim">' + Fmt.esc(c.seasonalSummary || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';

      const tbl = document.createElement('div');
      tbl.innerHTML = html;
      host.appendChild(tbl);
    },

    _monsoons(host) {
      const list = DATA.oceanography.monsoons;
      const m = this._month;
      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:20%">季风</th><th style="width:14%">活跃月份</th>' +
        '<th class="num" style="width:10%">本月</th>' +
        '<th class="num" style="width:10%">风向</th>' +
        '<th class="num" style="width:11%">航速损失</th>' +
        '<th style="width:35%">影响</th></tr></thead><tbody>';

      list.forEach(x => {
        const active = (x.activeMonths || []).indexOf(m) >= 0;
        html += '<tr>' +
          '<td><b>' + Fmt.esc(x.nameZh) + '</b></td>' +
          '<td class="small mono">' + (x.activeMonths || []).join(',') + '</td>' +
          '<td class="num">' + (active
            ? '<span class="chip warn">活跃</span>'
            : '<span class="chip">—</span>') + '</td>' +
          '<td class="num small">' + (x.windFromDeg != null ? x.windFromDeg + '°<div class="mute">' +
            dirName(x.windFromDeg) + '</div>' : '—') + '</td>' +
          '<td class="num">' + (x.speedLossPct != null ? Fmt.num(x.speedLossPct, 1) + '%' : '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc((x.routeImpact || '').slice(0, 120)) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
      host.innerHTML = html;
    },

    _windBelts(host) {
      const list = (DATA.oceanography && DATA.oceanography.windBelts) || [];
      const meta = (DATA.oceanography && DATA.oceanography.windBeltsMeta) || {};
      const m = this._month;
      // 季节位移：7 月最北、1 月最南（与 engine/store.js 的 windBeltLatRange 同式）
      const shiftOf = (d) => (d || 0) * Math.sin(2 * Math.PI * (m - 4) / 12);
      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:22%">风带</th><th style="width:9%">分组</th>' +
        '<th style="width:14%">' + m + ' 月纬度带</th>' +
        '<th class="num" style="width:10%">风向</th>' +
        '<th class="num" style="width:8%">风速</th>' +
        '<th class="num" style="width:6%">蒲福</th>' +
        '<th style="width:29%">说明</th></tr></thead><tbody>';

      list.forEach(x => {
        const b = x.latBase || [0, 0];
        const sh = shiftOf(x.shiftDeg);
        const lo = b[0] + sh, hi = b[1] + sh;
        html += '<tr>' +
          '<td><b>' + Fmt.esc(x.nameZh) + '</b></td>' +
          '<td class="small">' + Fmt.esc(x.group || '') + '</td>' +
          '<td class="small mono">' + lo.toFixed(1) + '° ~ ' + hi.toFixed(1) + '°</td>' +
          '<td class="num small">' + (x.windFromDeg != null
            ? x.windFromDeg + '°<div class="mute">' + dirName(x.windFromDeg) + '</div>'
            : '—') + '</td>' +
          '<td class="num">' + (x.meanKn != null ? Fmt.num(x.meanKn, 1) + ' kn' : '—') + '</td>' +
          '<td class="num">' + (x.beaufort != null ? x.beaufort : '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc((x.note || '').slice(0, 90)) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
      if (meta.aertssenNote) {
        html += '<div class="small mute mt-2">失速换算：' + Fmt.esc(meta.aertssenNote) + '</div>';
      }
      host.innerHTML = html;
    },

    _iceZones(host) {
      const list = DATA.oceanography.iceZones;
      const m = this._month;
      let html = '<div class="card" style="padding:0;overflow:hidden">' +
        '<table class="tbl"><thead><tr>' +
        '<th style="width:20%">冰区</th><th style="width:16%">冰季月份</th>' +
        '<th class="num" style="width:10%">本月</th>' +
        '<th class="num" style="width:10%">峰值月</th>' +
        '<th style="width:16%">冰级要求</th>' +
        '<th style="width:28%">运行说明</th></tr></thead><tbody>';

      list.forEach(x => {
        const inSeason = (x.seasonMonths || []).indexOf(m) >= 0;
        html += '<tr>' +
          '<td><b>' + Fmt.esc(x.nameZh) + '</b></td>' +
          '<td class="small mono">' + (x.seasonMonths || []).join(',') + '</td>' +
          '<td class="num">' + (inSeason
            ? '<span class="chip warn">冰季</span>'
            : '<span class="chip">—</span>') + '</td>' +
          '<td class="num">' + (x.peakMonth != null ? x.peakMonth + ' 月' : '—') + '</td>' +
          '<td class="small">' + Fmt.esc(x.iceClassRequired || '—') + '</td>' +
          '<td class="small dim">' + Fmt.esc((x.operationalNote || '').slice(0, 100)) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
      host.innerHTML = html;
    },

    unmount() {},
  };

  function dirName(deg) {
    if (deg == null || !isFinite(deg)) return '';
    const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
    const i = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
    return names[i];
  }

  window.DbGeoView = DbGeoView;
})();
