/**
 * ui/views/m2-preset.js —— 3.4 预设对比
 *
 * 三种模式：
 *   speedOnly  只改航速（13—24 kn 共 7 个候选）
 *   routeOnly  只改航线（同起讫港的替代路径）
 *   fuelOnly   只改燃料（11 种）
 *
 * 数据来自 M2.4，candidates 的真实结构：
 *   { label, ok, isBase, override, snapshot:{totalCostEur, etsCostEur, fuelEuPenaltyEur,
 *     ciiRating, ciiRatio, fuelT, days, feIntensity}, delta:{cost:{abs,pct}, fuel:{abs,pct}},
 *     routeId, geoScope, etsShare, speedKn, fuel, ciiRating }
 *
 * 图：总成本随横轴变化，红色虚线标基准。
 */
(function () {
  'use strict';

  const M2PresetView = {
    titleKey: 'nav.m2',
    _mode: 'speedOnly',
    _base: null,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">预设对比</h2>' +
        '<p class="page-desc">锁定其余条件，只动一个变量看结果怎么变。' +
        '引擎会按规则库提示风险（如降速会少运货）。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m2.preset'));

      // 基准：优先用单航次结果
      let base = AppState.getResult('M1.1');
      if (!base) {
        const v = AppState.getDraft('voyage') || {};
        try {
          base = Core.run('M1.1', {
            category: v.category || '集装箱船',
            size: v.size || 232606,
            buildYear: v.buildYear || 2020,
            routeId: v.routeId || 'cnsha_nlrtm_suez',
            fuel: v.fuel || 'vlsfo',
            month: v.month != null ? v.month : 1,
          });
        } catch (e) { base = null; }
      }
      if (!base || !base.ok) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = '需要先有一个基准航次。请到「算账 → 单航次」算一次。';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去算账 →';
        b.addEventListener('click', () => Router.go('m1'));
        host.appendChild(b);
        return;
      }
      this._base = base;

      // 模式选择
      const modes = document.createElement('div');
      modes.className = 'card mb-4';
      const mRow = document.createElement('div');
      mRow.className = 'flex gap-2';
      [['speedOnly', '只改航速'], ['routeOnly', '只改航线'], ['fuelOnly', '只改燃料']]
        .forEach(pair => {
          const b = document.createElement('button');
          b.className = 'btn sm' + (this._mode === pair[0] ? ' primary' : '');
          b.textContent = pair[1];
          b.addEventListener('click', () => {
            this._mode = pair[0];
            this.mount(this._host);
          });
          mRow.appendChild(b);
        });
      modes.appendChild(mRow);

      const baseInfo = document.createElement('div');
      baseInfo.className = 'small dim mt-2';
      const bv = base.data.voyage;
      baseInfo.innerHTML = '基准：' + Fmt.esc(bv.routeName || '') + ' · ' +
        Fmt.esc((base.data.voyage.fuel || {}).nameZh || '') + ' · ' +
        Fmt.num(bv.speedKn, 1) + ' kn · 总成本 ' +
        Fmt.num((base.data.ets ? base.data.ets.costEur : 0) +
                (base.data.fuelEu ? (base.data.fuelEu.penaltyEur || 0) : 0), 0) + ' EUR';
      modes.appendChild(baseInfo);
      host.appendChild(modes);

      // 跑 M2.4
      let r;
      try { r = Core.run('M2.4', { preset: this._mode, base: base }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner warn';
        b.innerHTML = '<span class="banner-icon">!</span><span>' +
          Fmt.esc((r.message || r.code) +
            (r.detail && r.detail.detail ? '　' + r.detail.detail : '')) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M2.4', r);

      const cands = r.data.candidates || r.data.scenarios || [];
      const okCands = cands.filter(x => x.ok);

      // 折线图
      if (okCands.length >= 3) {
        host.appendChild(this._chart(okCands));
      }

      // 明细表
      const tbl = document.createElement('div');
      tbl.className = 'card mt-4';
      tbl.style.padding = '0';
      tbl.style.overflow = 'hidden';

      const xLabel = this._mode === 'speedOnly' ? '航速'
                   : this._mode === 'routeOnly' ? '航线' : '燃料';

      let html = '<table class="tbl"><thead><tr>' +
        '<th style="width:26%">' + Fmt.esc(xLabel) + '</th>' +
        '<th class="num" style="width:14%">总成本</th>' +
        '<th class="num" style="width:14%">ETS</th>' +
        '<th class="num" style="width:12%">罚金</th>' +
        '<th class="num" style="width:12%">油耗 t</th>' +
        '<th class="num" style="width:8%">CII</th>' +
        '<th style="width:14%">相对基准</th>' +
        '</tr></thead><tbody>';

      okCands.forEach(c => {
        const sn = c.snapshot || {};
        const dl = c.delta;
        let dTxt = '<span class="mute">基准</span>';
        let dCls = '';
        if (dl && dl.cost) {
          dTxt = Fmt.signedPct(dl.cost.pct);
          dCls = dl.cost.pct < 0 ? 'style="color:var(--c-good)"' : 'style="color:var(--c-bad)"';
        }
        html += '<tr' + (c.isBase ? ' style="background:var(--bg-sunken)"' : '') + '>' +
          '<td>' + Fmt.esc(c.label || '') + (c.isBase ? '　<span class="chip">基准</span>' : '') + '</td>' +
          '<td class="num"><b>' + Fmt.num(sn.totalCostEur, 0) + '</b></td>' +
          '<td class="num">' + Fmt.num(sn.etsCostEur, 0) + '</td>' +
          '<td class="num">' + Fmt.num(sn.fuelEuPenaltyEur, 0) + '</td>' +
          '<td class="num">' + Fmt.num(sn.fuelT, 1) + '</td>' +
          '<td class="num">' + Fmt.esc(sn.ciiRating || '—') + '</td>' +
          '<td class="small" ' + dCls + '>' + dTxt + '</td>' +
          '</tr>';
      });

      html += '</tbody></table>';
      tbl.innerHTML = html;
      host.appendChild(tbl);

      // 规则提示
      (r.warnings || []).forEach(w => {
        WarningBanner.show(host, w.level === 'warn' ? 'warn' : 'info', w.text);
      });

      // 继续
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';
      const mk = (label, route) => {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = label;
        b.addEventListener('click', () => Router.go(route));
        return b;
      };
      acts.appendChild(mk('① 方案库', 'm2'));
      acts.appendChild(mk('② 并排对比', 'm2.compare'));
      acts.appendChild(mk('‹ 回算账', 'm1'));
      host.appendChild(acts);
    },

    /** 总成本随横轴变化 + 基准红色虚线 */
    _chart(cands) {
      const card = document.createElement('div');
      card.className = 'card';

      const W = Math.max(600, card.clientWidth || 900);
      const H = 260;
      const PAD = { l: 70, r: 24, t: 20, b: 40 };

      const cv = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      cv.width = W * dpr;
      cv.height = H * dpr;
      cv.style.width = '100%';
      cv.style.height = H + 'px';
      const ctx = cv.getContext('2d');
      ctx.scale(dpr, dpr);

      // 数据点
      const pts = cands.map((c, i) => ({
        i: i,
        label: c.label || '',
        cost: (c.snapshot && c.snapshot.totalCostEur) || 0,
        isBase: !!c.isBase,
      }));

      const ys = pts.map(p => p.cost);
      const yMin = Math.min.apply(null, ys);
      const yMax = Math.max.apply(null, ys);
      const yPad = (yMax - yMin) * 0.12 || 1;
      const lo = yMin - yPad, hi = yMax + yPad;

      const px = i => PAD.l + (W - PAD.l - PAD.r) * (pts.length <= 1 ? 0.5 : i / (pts.length - 1));
      const py = v => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - lo) / (hi - lo));

      // 轴
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD.l, PAD.t);
      ctx.lineTo(PAD.l, H - PAD.b);
      ctx.lineTo(W - PAD.r, H - PAD.b);
      ctx.stroke();

      // 刻度（3 档）
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      [0, 0.5, 1].forEach(t => {
        const v = lo + (hi - lo) * (1 - t);
        const y = PAD.t + (H - PAD.t - PAD.b) * t;
        ctx.fillText(Fmt.num(v, 0), PAD.l - 6, y);
        ctx.strokeStyle = '#f1f5f9';
        ctx.beginPath();
        ctx.moveTo(PAD.l, y);
        ctx.lineTo(W - PAD.r, y);
        ctx.stroke();
      });

      // 基准红色虚线
      const basePt = pts.find(p => p.isBase);
      if (basePt) {
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(PAD.l, py(basePt.cost));
        ctx.lineTo(W - PAD.r, py(basePt.cost));
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = '#dc2626';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText('基准 ' + Fmt.num(basePt.cost, 0), PAD.l + 4, py(basePt.cost) - 3);
      }

      // 折线
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, i) => {
        if (i === 0) ctx.moveTo(px(i), py(p.cost));
        else ctx.lineTo(px(i), py(p.cost));
      });
      ctx.stroke();

      // 点
      pts.forEach((p, i) => {
        ctx.beginPath();
        ctx.arc(px(i), py(p.cost), p.isBase ? 5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = p.isBase ? '#dc2626' : '#2563eb';
        ctx.fill();
      });

      // 横轴标签（隔一个显示，避免拥挤）
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      pts.forEach((p, i) => {
        if (pts.length > 8 && i % 2 !== 0 && !p.isBase) return;
        const lbl = p.label.length > 10 ? p.label.slice(0, 10) + '…' : p.label;
        ctx.fillText(lbl, px(i), H - PAD.b + 8);
      });

      card.appendChild(cv);
      const note = document.createElement('div');
      note.className = 'small mute mt-2';
      note.textContent = '纵轴：总合规成本（EUR）；红色虚线为基准值；红点即基准候选。';
      card.appendChild(note);
      return card;
    },

    _tabs(active) {
      const TABS = [
        { k: 'm2',         label: '① 方案库' },
        { k: 'm2.compare', label: '② 并排对比' },
        { k: 'm2.diff',    label: '③ 差异高亮' },
        { k: 'm2.preset',  label: '④ 预设对比' },
      ];
      const bar = document.createElement('div');
      bar.className = 'flex gap-2 mb-4';
      TABS.forEach(t => {
        const b = document.createElement('button');
        b.className = 'btn sm' + (active === t.k ? ' primary' : '');
        b.textContent = t.label;
        b.addEventListener('click', () => Router.go(t.k));
        bar.appendChild(b);
      });
      return bar;
    },

    unmount() {},
  };

  window.M2PresetView = M2PresetView;
})();
