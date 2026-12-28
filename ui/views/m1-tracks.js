/**
 * ui/views/m1-tracks.js —— 2.3 三轨结果
 *
 * 结构：
 *   ① 三栏（EU ETS / FuelEU / CII），每栏带「怎么算的」
 *   ② 环境影响区块（洋流逐条 / 季风 / 冰区 / 阻力分解）—— 本轮新增
 *   ③ 时间与油耗分解（海上段 + 通过段）—— 本轮新增
 *   ④ 合计与继续
 *
 * 数据来源：优先用 M1.2（年度），没有就用 M1.1（单航次）。
 * UI 不重算任何数值。
 */
(function () {
  'use strict';

  const M1TracksView = {
    titleKey: 'nav.m1',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const annual = AppState.getResult('M1.2');
      const single = AppState.getResult('M1.1');
      if (!annual && !single) {
        host.appendChild(this._empty('请先完成单航次计算或年度汇总'));
        return;
      }

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">三轨结果</h2>' +
        '<p class="page-desc">EU ETS / FuelEU / CII 三条轨道各有自己的口径。' +
        '每栏顶部的「怎么算的」可以点开看完整计算链。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m1.tracks'));

      if (annual) this._renderAnnual(host, annual);
      else this._renderSingle(host, single);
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

    _empty(msg) {
      const d = document.createElement('div');
      d.className = 'empty';
      d.textContent = msg;
      return d;
    },

    /* ============================================================
     * 年度口径
     * ============================================================ */
    _renderAnnual(host, r) {
      const d = r.data;
      const ets = d.etsAnnual || {};
      const fe = d.fuelEuAnnual || {};
      const cii = d.ciiAnnual || {};

      /* ---- ① 三栏 ---- */
      const grid = document.createElement('div');
      grid.className = 'grid grid-3';

      grid.appendChild(this._trackCard({
        track: 'ets',
        title: 'EU ETS（欧盟碳排放交易）',
        rows: [
          ['应缴配额', Fmt.num(ets.applicableT, 1) + ' tCO2e', 'baseT ' + Fmt.num(ets.baseT, 1)],
          ['纳入比例', Fmt.ratio(ets.phaseIn, 0), 'phaseIn[' + d.period.year + ']'],
          ['EUA 价格', Fmt.num(ets.euaPriceEur, 0) + ' EUR/t', 'regParams.market'],
          ['ETS 成本', Fmt.num(ets.costEur, 0) + ' EUR', null],
        ],
        caliber: '仅覆盖 TtW（航行排放），不含上游 WtT。2026 起含 CH<sub>4</sub>/N<sub>2</sub>O，按 AR5（CH<sub>4</sub>=28、N<sub>2</sub>O=265）。',
        traceIds: ['ets.annualBase', 'ets.annualPhase', 'ets.annualApplicable', 'ets.annualCost'],
        r: r,
      }));

      grid.appendChild(this._trackCard({
        track: 'fueleu',
        title: 'FuelEU Maritime（燃料法规）',
        rows: [
          ['年度强度', Fmt.num(fe.intensity, 2) + ' gCO2e/MJ', null],
          ['要求限值', Fmt.num(fe.limit, 2), fe.limitRange || null],
          ['合规余额', Fmt.signed(fe.balanceG != null ? fe.balanceG : 0, 2) + ' gCO2e/MJ',
            fe.compliant ? '合规' : '赤字'],
          ['罚金', Fmt.num(fe.penaltyEur, 0) + ' EUR',
            fe.deficitVlsfoe ? ('赤字 ' + Fmt.num(fe.deficitVlsfoe, 2) + ' tVLSFOe') : null],
        ],
        caliber: '覆盖 WtW（含上游），按能量加权：Σ(WtW) ÷ Σ(能量)。GWP 用 AR4（CH<sub>4</sub>=25、N<sub>2</sub>O=298）。',
        traceIds: ['fe.intensity', 'fe.limit', 'fe.balance', 'fe.penalty'],
        r: r,
      }));

      const ciiRows = [
        ['实际值', Fmt.num(cii.attained, 4), null],
        ['要求值', Fmt.num(cii.required, 4), cii.zFactor != null ? ('Z 因子 ' + Fmt.num(cii.zFactor, 2) + '%') : null],
        ['比值', Fmt.num(cii.ratio, 3), null],
        ['评级', cii.rating || (cii.ratingUnavailable ? '不可得' : '—'),
          cii.ratingUnavailable ? (cii.unavailableReason || null) : null],
      ];
      grid.appendChild(this._trackCard({
        track: 'cii',
        title: 'CII（碳强度指标）',
        rows: ciiRows,
        caliber: '只算 CO<sub>2</sub>。分母按 IMO 规则（Ro-Ro / 汽车船 / 客滚 / 邮轮用 GT，其余用 DWT）。',
        traceIds: ['cii.attained', 'cii.required', 'cii.ratio'],
        r: r,
      }));

      host.appendChild(grid);

      /* ---- ② 环境影响 ---- */
      host.appendChild(this._envBlock(r, d));

      /* ---- ③ 时间与油耗分解 ---- */
      host.appendChild(this._timeBlock(r, d));

      /* ---- ④ 合计与继续 ---- */
      host.appendChild(this._totalBlock(r, d));
    },

    /* ============================================================
     * 单航次口径
     * ============================================================ */
    _renderSingle(host, r) {
      const d = r.data;
      const ets = d.ets || {};
      const fe = d.fuelEu || {};
      const cii = d.cii || {};

      const grid = document.createElement('div');
      grid.className = 'grid grid-3';

      grid.appendChild(this._trackCard({
        track: 'ets',
        title: 'EU ETS（单航次）',
        rows: [
          ['应缴配额', Fmt.num(ets.applicableT, 1) + ' tCO2e', null],
          ['ETS 成本', Fmt.num(ets.costEur, 0) + ' EUR', null],
        ],
        caliber: '仅覆盖 TtW。按航次 geoShare 切分（' +
          Fmt.ratio(d.voyage.etsShare, 0) + '）。',
        traceIds: ['ets.applicableT', 'ets.costEur'],
        r: r,
      }));

      grid.appendChild(this._trackCard({
        track: 'fueleu',
        title: 'FuelEU（单航次）',
        rows: [
          ['强度', Fmt.num(fe.intensity, 2) + ' gCO2e/MJ', null],
          ['限值', Fmt.num(fe.limit, 2), null],
          ['赤字', Fmt.num(fe.deficitVlsfoe, 2) + ' tVLSFOe', null],
          ['罚金', Fmt.num(fe.penaltyEur, 0) + ' EUR', null],
        ],
        caliber: 'WtW 含上游，AR4 口径。',
        traceIds: ['fe.intensity', 'fe.deficit'],
        r: r,
      }));

      grid.appendChild(this._trackCard({
        track: 'cii',
        title: 'CII（单航次）',
        rows: [
          ['实际值', Fmt.num(cii.attained, 4), null],
          ['要求值', Fmt.num(cii.required, 4), null],
          ['评级', cii.rating || '—', null],
        ],
        caliber: '只算 CO<sub>2</sub>。单航次评级仅供参考，正式评级按年度。',
        traceIds: ['cii.attained', 'cii.rating'],
        r: r,
      }));

      host.appendChild(grid);
      host.appendChild(this._envBlock(r, d));
      host.appendChild(this._timeBlock(r, d));
    },

    /* ---------- 单栏卡片 ---------- */
    _trackCard(o) {
      const card = document.createElement('div');
      card.className = 'card track-' + o.track;
      card.style.borderTop = '3px solid var(--c-' + o.track + ')';

      let html = '<div class="card-head">' +
        '<div class="card-title" style="font-size:var(--fs-sm)">' + Fmt.esc(o.title) + '</div>' +
        '<button class="btn sm ghost" data-trace="' + o.track + '">怎么算的</button>' +
        '</div>';

      html += '<table class="tbl"><tbody>' + o.rows.map(r =>
        '<tr>' +
        '<td class="row-label" style="width:42%">' + Fmt.esc(r[0]) + '</td>' +
        '<td class="num" style="width:32%"><b>' + Fmt.esc(r[1]) + '</b></td>' +
        '<td class="small mute">' + Fmt.esc(r[2] || '') + '</td>' +
        '</tr>').join('') + '</tbody></table>';

      html += '<div class="small mute mt-2" style="line-height:1.5">' +
        '<b>口径</b>　' + o.caliber + '</div>';

      card.innerHTML = html;

      const btn = card.querySelector('[data-trace]');
      btn.addEventListener('click', () => {
        const nodes = (o.r.trace || []).filter(n => {
          if (!n.id) return false;
          return o.traceIds.some(p => String(n.id).indexOf(p) >= 0);
        });
        TraceDrawer.open(o.title, nodes.length ? nodes : (o.r.trace || []).slice(0, 10), {
          note: o.caliber.replace(/<[^>]+>/g, ''),
          onFull: () => Router.go('m1.trace'),
        });
      });

      return card;
    },

    /* ---------- ② 环境影响 ---------- */
    _envBlock(r, d) {
      const env = d.environment || {};
      const currents = env.currents || [];
      const monsoon = env.monsoons || [];
      const ice = env.iceZones || [];
      const res = env.resistance || {};

      const card = document.createElement('div');
      card.className = 'card mt-4';

      let html = '<div class="card-head">' +
        '<div class="card-title">环境影响</div>' +
        '<div class="card-sub">' + (d.period
          ? (env.annual
            ? '全年（按航次条目加权：油耗 × 次数） · 来自 data.environment'
            : '全年 · 来自 data.environment')
          : (I18N.month(d.voyage ? d.voyage.month : '—') + ' · 来自 data.environment')) +
        '</div></div>';

      // 汇总
      html += '<div class="grid grid-4 mb-3">';
      html += this._miniStat('洋流净分量',
        currents.length ? Fmt.signed(env.currentTotalKn || 0, 2) + ' kn' : '—',
        currents.length + ' 条洋流');
      html += this._miniStat('季风阻力', Fmt.signedPct(res.windPct),
        monsoon.filter(m => m.active).length + ' 个活跃');
      html += this._miniStat('风带阻力', Fmt.signedPct(res.windBeltPct),
        (env.windBelts || []).filter(w => (w.resistancePct || 0) > 0).length + ' 条顶风');
      html += this._miniStat('冰区阻力', Fmt.signedPct(res.icePct),
        ice.filter(z => z.inSeason).length + ' 个在冰季');
      html += this._miniStat('合计阻力系数', Fmt.num(res.factor, 3),
        '季节 ' + Fmt.signedPct(res.seasonalPct));
      html += '</div>';

      // 阻力分解
      html += '<div class="small mute mb-2">阻力分解</div>' +
        '<div class="small mono mb-3" style="padding:var(--sp-2);background:var(--bg-sunken);' +
        'border-radius:var(--radius-sm)">' +
        '季节 ' + Fmt.signedPct(res.seasonalPct) + ' + ' +
        '季风 ' + Fmt.signedPct(res.windPct) + ' + ' +
        '风带 ' + Fmt.signedPct(res.windBeltPct) + ' + ' +
        '冰 ' + Fmt.signedPct(res.icePct) + ' = ' +
        Fmt.signedPct(res.combinedPct) + ' → 系数 ' + Fmt.num(res.factor, 3) +
        '</div>';

      // 年度：逐航次条目（每条按自己的月份取地理状况）
      if (env.annual && Array.isArray(env.legs) && env.legs.length) {
        html += '<div class="small mute mb-2">按航次条目（每条按自己的月份取地理状况）</div>';
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:24%">航线</th>' +
          '<th class="num" style="width:9%">月份</th>' +
          '<th class="num" style="width:7%">次数</th>' +
          '<th class="num" style="width:11%">洋流净分量</th>' +
          '<th class="num" style="width:9%">季节</th>' +
          '<th class="num" style="width:9%">季风</th>' +
          '<th class="num" style="width:9%">风带</th>' +
          '<th class="num" style="width:7%">冰</th>' +
          '<th class="num" style="width:15%">合计 → 系数</th></tr></thead><tbody>';
        env.legs.forEach(L => {
          const rr = L.resistance || {};
          html += '<tr>' +
            '<td class="small">' + Fmt.esc(L.routeName || L.routeId || '—') + '</td>' +
            '<td class="num">' + (L.month != null ? Fmt.esc(I18N.month(L.month)) : '—') + '</td>' +
            '<td class="num">' + (L.times != null ? L.times : '—') + '</td>' +
            '<td class="num">' + (L.currentTotalKn != null
              ? Fmt.signed(L.currentTotalKn, 2) + ' kn' : '—') + '</td>' +
            '<td class="num">' + Fmt.signedPct(rr.seasonalPct) + '</td>' +
            '<td class="num">' + Fmt.signedPct(rr.windPct) + '</td>' +
            '<td class="num">' + Fmt.signedPct(rr.windBeltPct) + '</td>' +
            '<td class="num">' + Fmt.signedPct(rr.icePct) + '</td>' +
            '<td class="num">' + Fmt.signedPct(rr.combinedPct) + ' → ' +
              Fmt.num(rr.factor, 3) + '</td>' +
            '</tr>';
        });
        html += '</tbody></table>';
      }

      // 洋流逐条
      if (currents.length) {
        html += '<div class="small mute mb-2">洋流逐条（' + currents.length + '）</div>';
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:22%">洋流</th><th style="width:14%">走廊</th>' +
          '<th class="num" style="width:9%">流速</th>' +
          '<th class="num" style="width:10%">分量</th>' +
          '<th class="num" style="width:9%">覆盖</th>' +
          '<th style="width:10%">效应</th>' +
          '<th class="num" style="width:10%">收益(顺/避)</th>' +
          '<th style="width:16%">说明</th></tr></thead><tbody>';
        currents.forEach(c => {
          html += '<tr>' +
            '<td>' + Fmt.esc(c.nameZh) + '</td>' +
            '<td class="small mono">' + Fmt.esc(c.corridor || '—') + '</td>' +
            '<td class="num">' + Fmt.num(c.speedKn, 2) + '</td>' +
            '<td class="num"><b>' + Fmt.signed(c.componentKn, 2) + '</b>' +
              (c.rawKn != null ? '<div class="small mute">全程 ' + Fmt.signed(c.rawKn, 2) + '</div>' : '') + '</td>' +
            '<td class="num">' + (c.coverage != null ? Fmt.ratio(c.coverage, 1) : '—') + '</td>' +
            '<td class="small">' + Fmt.esc(c.effect || '—') + '</td>' +
            '<td class="num small">' + (c.potentialGain
              ? c.potentialGain.ridingPct + '/' + c.potentialGain.avoidingPct : '—') + '</td>' +
            '<td class="small mute">' + Fmt.esc(c.seasonalNote || '') +
              (c.basis ? '<div class="small mute">' + Fmt.esc(c.basis) + '</div>' : '') + '</td>' +
            '</tr>';
        });
        html += '</tbody></table>';
      }

      // 季风
      const activeMon = monsoon.filter(m => m.active);
      if (activeMon.length) {
        html += '<div class="small mute mt-3 mb-2">活跃季风</div>' +
          '<table class="tbl"><tbody>' + activeMon.map(m =>
            '<tr><td>' + Fmt.esc(m.nameZh) + '</td>' +
            '<td class="small">' + Fmt.esc(m.label || '') + '</td>' +
            '<td class="num">' + Fmt.signedPct(m.resistancePct) + '</td></tr>').join('') +
          '</tbody></table>';
      }

      // 说明
      if (env.note) {
        html += '<div class="small mute mt-3">' + Fmt.esc(env.note) + '</div>';
      }

      card.innerHTML = html;
      return card;
    },

    /** 年度版时间与油耗分解 */
    _timeBlockAnnual(d) {
      const tc = d.timeComposition;
      if (!tc) return document.createElement('div');

      const card = document.createElement('div');
      card.className = 'card mt-4';

      let html = '<div class="card-head"><div class="card-title">时间与油耗分解（全年）</div>' +
        '<div class="card-sub">海上段 + 咽喉通过段</div></div>';

      const hasTransit = tc.transitHours > 0;

      html += '<div class="grid grid-2 mb-3">';
      html += '<div class="card" style="padding:var(--sp-3)">' +
        '<div class="small mute mb-1">时间</div>' +
        '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.num(tc.totalDays, 2) + ' 天</div>';
      if (hasTransit) {
        html += '<div class="small">海上 ' + Fmt.num(tc.seaHours, 1) + ' h ＋ 通过 ' +
          Fmt.num(tc.transitHours, 1) + ' h</div>';
      } else {
        html += '<div class="small mute">该组合无运河/海峡通过段</div>';
      }
      html += '</div>';

      html += '<div class="card" style="padding:var(--sp-3)">' +
        '<div class="small mute mb-1">油耗</div>' +
        '<div style="font-size:var(--fs-md);font-weight:600">' +
        Fmt.num((tc.seaFuelT || 0) + (tc.transitFuelT || 0), 1) + ' t</div>';
      if (hasTransit) {
        html += '<div class="small">海上 ' + Fmt.num(tc.seaFuelT, 1) + ' t ＋ 通过 ' +
          Fmt.num(tc.transitFuelT, 1) + ' t</div>';
      }
      html += '</div></div>';

      const tr = tc.transits || [];
      if (tr.length) {
        html += '<div class="small mute mb-2">咽喉通过明细（全年累计）</div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:26%">咽喉</th>' +
          '<th class="num" style="width:12%">通过次数</th>' +
          '<th class="num" style="width:14%">每次时长</th>' +
          '<th class="num" style="width:14%">全年时长</th>' +
          '<th class="num" style="width:14%">全年里程</th>' +
          '<th class="num" style="width:12%">全年油耗</th>' +
          '<th style="width:8%">限速</th></tr></thead><tbody>';
        tr.forEach(t => {
          html += '<tr>' +
            '<td>' + Fmt.esc(t.name) + '</td>' +
            '<td class="num">' + Fmt.num(t.runs, 0) + '</td>' +
            '<td class="num">' + Fmt.num(t.hoursPerRun, 1) + ' h</td>' +
            '<td class="num">' + Fmt.num(t.hoursTotal, 1) + ' h</td>' +
            '<td class="num">' + Fmt.num(t.nmTotal, 1) + ' nm</td>' +
            '<td class="num">' + Fmt.num(t.fuelTTotal, 1) + ' t</td>' +
            '<td class="num">' + Fmt.num(t.speedLimitKn, 1) + ' kn</td>' +
            '</tr>';
        });
        html += '</tbody></table>' +
          '<div class="small mute mt-2">' + Fmt.esc(tc.note || '') + '</div>';
      }

      card.innerHTML = html;
      return card;
    },

    _miniStat(label, value, note) {
      return '<div class="card" style="padding:var(--sp-2) var(--sp-3)">' +
        '<div class="small mute">' + Fmt.esc(label) + '</div>' +
        '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.esc(value) + '</div>' +
        '<div class="small mute">' + Fmt.esc(note || '') + '</div></div>';
    },

    /* ---------- ③ 时间与油耗分解 ---------- */
    _timeBlock(r, d) {
      // 年度口径没有 d.voyage，但有 d.timeComposition（M1.2 已汇总）
      if (!d.voyage) return this._timeBlockAnnual(d);
      const v = d.voyage;

      const card = document.createElement('div');
      card.className = 'card mt-4';

      let html = '<div class="card-head"><div class="card-title">时间与油耗分解</div>' +
        '<div class="card-sub">海上段 + 咽喉通过段</div></div>';

      const hasTransit = v.transitHours != null && v.transitHours > 0;

      html += '<div class="grid grid-2 mb-3">';

      // 时间
      html += '<div class="card" style="padding:var(--sp-3)">' +
        '<div class="small mute mb-1">时间</div>';
      if (hasTransit) {
        html += '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.num(v.days, 2) + ' 天</div>' +
          '<div class="small">海上 ' + Fmt.num(v.seaHours, 1) + ' h ＋ 通过 ' +
          Fmt.num(v.transitHours, 1) + ' h</div>';
      } else {
        html += '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.num(v.days, 2) + ' 天</div>' +
          '<div class="small mute">该航线无运河/海峡通过段</div>';
      }
      html += '</div>';

      // 油耗
      html += '<div class="card" style="padding:var(--sp-3)">' +
        '<div class="small mute mb-1">油耗</div>' +
        '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.num(v.fuelT, 1) + ' t</div>';
      if (hasTransit && v.seaFuelT != null && v.transitFuelT != null) {
        html += '<div class="small">海上 ' + Fmt.num(v.seaFuelT, 1) + ' t ＋ 通过 ' +
          Fmt.num(v.transitFuelT, 1) + ' t</div>';
      }
      html += '</div>';
      html += '</div>';

      // 咽喉明细
      const tr = v.transits || [];
      if (tr.length) {
        html += '<div class="small mute mb-2">咽喉通过明细</div>' +
          '<table class="tbl"><thead><tr>' +
          '<th style="width:26%">咽喉</th>' +
          '<th class="num" style="width:14%">通过时间</th>' +
          '<th class="num" style="width:12%">限速</th>' +
          '<th class="num" style="width:16%">该段里程</th>' +
          '<th class="num" style="width:14%">油耗</th>' +
          '<th style="width:18%">来源</th></tr></thead><tbody>';
        tr.forEach(t => {
          html += '<tr>' +
            '<td>' + Fmt.esc(t.name) + '</td>' +
            '<td class="num">' + Fmt.num(t.hours, 1) + ' h' +
              (t.hoursRange ? '<div class="small mute">' + t.hoursRange.join('—') + ' h</div>' : '') + '</td>' +
            '<td class="num">' + Fmt.num(t.speedLimitKn, 1) + ' kn</td>' +
            '<td class="num">' + Fmt.num(t.distanceNm, 1) + ' nm</td>' +
            '<td class="num">' + Fmt.num(t.fuelT, 1) + ' t</td>' +
            '<td class="small mono">' + Fmt.esc(t.source || '—') + '</td>' +
            '</tr>';
        });
        html += '</tbody></table>' +
          '<div class="small mute mt-2">通过段油耗按限速下的日耗单算，不与海上段混。</div>';
      }

      // 通行警示
      if (v.blockedChokepoints && v.blockedChokepoints.length) {
        html += '<div class="banner danger mt-3"><span class="banner-icon">⊘</span><span>' +
          '通行受限：' + v.blockedChokepoints.map(b => Fmt.esc(b.text)).join('；') +
          '　—— 本航次实际不可行</span></div>';
      }

      card.innerHTML = html;
      return card;
    },

    /* ---------- ④ 合计 ---------- */
    _totalBlock(r, d) {
      const wrap = document.createElement('div');
      wrap.className = 'card mt-4';

      const ets = d.etsAnnual ? d.etsAnnual.costEur : (d.ets ? d.ets.costEur : 0);
      const pen = d.fuelEuAnnual ? (d.fuelEuAnnual.penaltyEur || 0)
                : (d.fuelEu ? (d.fuelEu.penaltyEur || 0) : 0);
      const total = (ets || 0) + pen;

      wrap.innerHTML = '<div class="card-head"><div class="card-title">合计</div></div>' +
        '<div class="grid grid-3">' +
          this._miniStat('ETS 成本', Fmt.num(ets, 0) + ' EUR', null) +
          this._miniStat('FuelEU 罚金', Fmt.num(pen, 0) + ' EUR', null) +
          this._miniStat('总合规成本', Fmt.num(total, 0) + ' EUR', '决策主指标') +
        '</div>';

      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';

      const mk = (label, route, need) => {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = label;
        if (need && !AppState.hasResult(need)) { b.disabled = true; b.title = '请先完成年度汇总'; }
        b.addEventListener('click', () => Router.go(route));
        return b;
      };
      acts.appendChild(mk('④ 计算轨迹', 'm1.trace'));
      acts.appendChild(mk('⑤ 假设披露', 'm1.assume'));
      acts.appendChild(mk('选履约 →', 'm3', 'M1.2'));
      acts.appendChild(mk('出报告 →', 'm4', 'M1.2'));
      wrap.appendChild(acts);

      return wrap;
    },

    unmount() {},
  };

  window.M1TracksView = M1TracksView;
})();
