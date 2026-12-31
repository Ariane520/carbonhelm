/**
 * ui/views/m1-voyage.js —— 2.1 单航次计算
 *
 * 左侧表单 / 右侧实时预览。
 *
 * 本轮新增要点（来自底层演进）：
 *   · 月份是必填语义，默认 1 月，必须可见——洋流与季风都按月取
 *   · 预览里显示洋流净分量与阻力分解，让用户看到「月份为什么重要」
 *   · 通行可行性若受限（blockedChokepoints），立刻红条警示
 */
(function () {
  'use strict';

  const M1VoyageView = {
    titleKey: 'nav.m1',
    _preview: null,
    _timer: null,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      // 表单草稿：优先用别处传进来的（如从船型库点「用这个船算账」）
      const d = AppState.getDraft('voyage') || {};
      this._form = Object.assign({
        category: d.category || '集装箱船',
        size: d.size || null,
        buildYear: d.buildYear != null ? d.buildYear : 2020,
        routeId: d.routeId || 'cnsha_nlrtm_suez',
        fuel: d.fuel || 'vlsfo',
        speedKn: d.speedKn || null,
        month: d.month != null ? d.month : 1,
        monthExplicit: d.month != null,
      }, d);

      // 情景假设：从草稿取，没有就全关（默认与常规计算完全一致）
      this._form.scenario = (typeof ScenarioPanel !== 'undefined')
        ? Object.assign(ScenarioPanel.defaults(), this._form.scenario || {})
        : { seaState: 'normal', portDelayDays: 0, hullFactor: 1 };

      // 若没规模，取该船型最大模板
      if (!this._form.size) {
        const t = DATA.shipTypes.items
          .filter(x => x.categoryZh === this._form.category)
          .sort((a, b) => b.size - a.size)[0];
        if (t) this._form.size = t.size;
      }

      // 顶部
      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">单航次计算</h2>' +
        '<p class="page-desc">填船舶与航次信息，算出这一趟的 EU ETS / FuelEU / CII。' +
        '每个结果都能点开看它怎么来的。</p>';
      host.appendChild(head);

      // 模块内 Tab（放进容器，算完单航次后 _refreshTabs() 立刻解锁 ②—⑤）
      this._tabActive = 'm1';
      this._tabHost = document.createElement('div');
      host.appendChild(this._tabHost);
      this._refreshTabs();

      // 左右分栏
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.gridTemplateColumns = 'minmax(0, 3fr) minmax(0, 2fr)';
      grid.style.gap = 'var(--sp-4)';

      const left = document.createElement('div');
      const right = document.createElement('div');
      grid.appendChild(left);
      grid.appendChild(right);
      host.appendChild(grid);

      this._formCard(left);
      this._previewCard(right);

      // 首屏同步跑一次预览（不要 setTimeout，否则有 300ms 空白）
      this._timer = setTimeout(() => this._runPreview(), 0);
      try { this._runPreview(); } catch (e) { console.warn('[M1.1] 首屏预览失败', e); }
    },

    /** 模块内 Tab 条：②—⑤ 都只要求已有 M1.1 单航次结果（不必先做年度汇总） */
    _tabs(active) {
      const TABS = [
        { k: 'm1',        label: '① 单航次',   need: null },
        { k: 'm1.annual', label: '② 年度汇总', need: 'M1.1' },
        { k: 'm1.tracks', label: '③ 三轨结果', need: 'M1.1' },
        { k: 'm1.trace',  label: '④ 计算轨迹', need: 'M1.1' },
        { k: 'm1.assume', label: '⑤ 假设披露', need: 'M1.1' },
      ];
      const bar = document.createElement('div');
      bar.className = 'flex gap-2 mb-4';
      TABS.forEach(t => {
        const b = document.createElement('button');
        b.className = 'btn sm' + (active === t.k ? ' primary' : '');
        // 没有 M1.1 结果时，②—⑤ 灰显并加锁
        const enabled = !t.need || AppState.hasResult(t.need);
        if (!enabled) {
          b.disabled = true;
          b.title = '请先完成上一步';
        }
        b.textContent = t.label + (enabled ? '' : ' 🔒');
        b.addEventListener('click', () => Router.go(t.k));
        bar.appendChild(b);
      });
      return bar;
    },

    /** 结果到位后重画 Tab 条（mount 时还没有 M1.1，算完必须立刻解锁，不能等重新进入页面） */
    _refreshTabs() {
      const host = this._tabHost;
      if (!host) return;
      host.innerHTML = '';
      host.appendChild(this._tabs(this._tabActive || 'm1'));
    },

    /* ============================================================
     * 左侧表单
     * ============================================================ */
    _formCard(host) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">输入</div>' +
        '<div class="card-sub">改动后右侧自动预览</div></div>';

      const body = document.createElement('div');
      card.appendChild(body);

      /* ---- 船舶 ---- */
      body.appendChild(this._section('船舶', [
        this._select('船型大类', this._cats(), this._form.category, v => {
          this._form.category = v;
          const t = DATA.shipTypes.items.filter(x => x.categoryZh === v)
            .sort((a, b) => b.size - a.size)[0];
          this._form.size = t ? t.size : null;
          this._form.speedKn = null;
          // 必须先写回 draft 再重渲染：mount() 会用 draft 重建表单，
          // 不写的话刚改的船型会被旧 draft 覆盖回去，看起来就是「点了没反应」。
          AppState.setDraft('voyage', Object.assign({}, this._form));
          this._rerender();
        }),
        this._sizeControl(),
        this._number('建造年份', this._form.buildYear, 1950, 2035, 1, v => {
          this._form.buildYear = v; this._touch();
        }),
      ]));

      /* ---- 航次 ---- */
      body.appendChild(this._section('航次', [
        this._select('航线', DATA.routes.items.map(r => ({
          v: r.id,
          t: r.fromZh + ' → ' + r.toZh + '（' +
             Fmt.num(r.distanceNm, 0) + ' nm，' + (r.geoScope || '') + '）',
        })), this._form.routeId, v => {
          this._form.routeId = v; this._touch();
        }),
        this._routeInfo(),
        this._select('燃料', DATA.fuels.items.map(f => ({ v: f.id, t: f.nameZh + '（' + f.id + '）' })),
          this._form.fuel, v => { this._form.fuel = v; this._touch(); }),
        this._fuelInfo(),
      ]));

      /* ---- 航速与月份 ---- */
      body.appendChild(this._section('航速与月份', [
        this._speedControl(),
        this._monthControl(),
        this._monthHint(),
      ]));

      /* ---- 情景假设（高级 · 可选） ---- */
      if (typeof ScenarioPanel !== 'undefined') {
        body.appendChild(this._section('情景假设（高级 · 可选）', [
          ScenarioPanel.render(this._form.scenario, sc => {
            this._form.scenario = sc;
            AppState.setDraft('voyage', Object.assign({}, this._form));
            this._schedulePreview();
          })
        ]));
      }

      /* ---- AI 入口（占位，批次 5 接） ---- */
      const aiRow = document.createElement('div');
      aiRow.className = 'mt-3';
      const aiBtn = document.createElement('button');
      aiBtn.className = 'btn';
      aiBtn.style.width = '100%';
      aiBtn.disabled = true;
      aiBtn.title = 'AI 输入通道将在批次 5 接入；当前请直接填写上方表单';
      aiBtn.textContent = '💬 用一句话描述你的情况（即将开放）';
      aiRow.appendChild(aiBtn);
      body.appendChild(aiRow);

      /* ---- 操作 ---- */
      const actions = document.createElement('div');
      actions.className = 'flex gap-2 mt-4';

      const calc = document.createElement('button');
      calc.className = 'btn primary';
      calc.textContent = '开始计算';
      calc.addEventListener('click', () => this._calculate());

      const demo = document.createElement('button');
      demo.className = 'btn';
      demo.textContent = '填示例';
      demo.addEventListener('click', () => this._fillDemo());

      const save = document.createElement('button');
      save.className = 'btn';
      save.textContent = '存为方案';
      save.disabled = !AppState.hasResult('M1.1');
      save.addEventListener('click', () => this._saveScenario());
      this._saveBtn = save;

      actions.appendChild(calc);
      actions.appendChild(demo);
      actions.appendChild(save);
      body.appendChild(actions);

      host.appendChild(card);
    },

    _section(title, children) {
      const sec = document.createElement('fieldset');
      sec.style.cssText = 'border:1px solid var(--border);border-radius:var(--radius);' +
        'padding:var(--sp-3);margin:0 0 var(--sp-3)';
      const lg = document.createElement('legend');
      lg.className = 'small dim';
      lg.style.padding = '0 var(--sp-2)';
      lg.textContent = title;
      sec.appendChild(lg);
      children.forEach(c => c && sec.appendChild(c));
      return sec;
    },

    _row(label, ctrl, hint) {
      const r = document.createElement('div');
      r.className = 'form-row';
      const l = document.createElement('div');
      l.className = 'form-label';
      l.textContent = label;
      const c = document.createElement('div');
      c.appendChild(ctrl);
      if (hint) {
        const h = document.createElement('div');
        h.className = 'form-hint';
        h.innerHTML = hint;
        c.appendChild(h);
      }
      r.appendChild(l);
      r.appendChild(c);
      return r;
    },

    _cats() {
      const out = [];
      DATA.shipTypes.items.forEach(x => { if (out.indexOf(x.categoryZh) < 0) out.push(x.categoryZh); });
      return out.map(c => ({ v: c, t: c }));
    },

    _select(label, opts, val, onChange) {
      const sel = document.createElement('select');
      sel.className = 'form-control';
      opts.forEach(o => {
        const el = document.createElement('option');
        el.value = o.v;
        el.textContent = o.t;
        if (o.v === val) el.selected = true;
        sel.appendChild(el);
      });
      sel.addEventListener('change', () => onChange(sel.value));
      return this._row(label, sel);
    },

    _number(label, val, min, max, step, onChange) {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'form-control';
      inp.min = min; inp.max = max; inp.step = step;
      inp.value = val;
      inp.addEventListener('input', () => onChange(Number(inp.value)));
      return this._row(label, inp);
    },

    /** 规模：滑块 + 数字，范围由该船型模板决定 */
    _sizeControl() {
      const tpls = DATA.shipTypes.items.filter(x => x.categoryZh === this._form.category)
        .sort((a, b) => a.size - b.size);
      const min = tpls.length ? tpls[0].size : 1000;
      const max = tpls.length ? tpls[tpls.length - 1].size : 400000;
      const basis = tpls.length ? (tpls[0].sizeBasis || 'DWT') : 'DWT';

      const wrap = document.createElement('div');
      const rng = document.createElement('input');
      rng.type = 'range';
      rng.min = min; rng.max = max;
      rng.step = Math.max(1, Math.round((max - min) / 200));
      rng.value = this._form.size || min;
      rng.className = 'form-control';
      rng.style.padding = '0';

      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'form-control';
      num.style.marginTop = 'var(--sp-1)';
      num.min = min; num.max = max;
      num.value = this._form.size || min;

      const sync = (v) => {
        this._form.size = v;
        rng.value = v;
        num.value = v;
        this._touch();
      };
      rng.addEventListener('input', () => sync(Number(rng.value)));
      num.addEventListener('input', () => sync(Number(num.value)));

      wrap.appendChild(rng);
      wrap.appendChild(num);

      const hint = '该船型模板区间 ' + Fmt.num(min, 0) + '—' + Fmt.num(max, 0) + ' ' + basis;
      return this._row('规模', wrap, hint);
    },

    /** 航速：滑块，范围 50%—110% 设计航速 */
    _speedControl() {
      const tpl = DATA.shipTypes.items.filter(x => x.categoryZh === this._form.category)[0];
      const vD = (tpl && tpl.engine && tpl.engine.vDesign)
        ? tpl.engine.vDesign
        : ((DATA.shipTypes.items[0].engine || {}).vDesign || 15);
      const lo = Math.round(vD * 0.5 * 10) / 10;
      const hi = Math.round(vD * 1.1 * 10) / 10;
      const cur = this._form.speedKn != null ? this._form.speedKn : vD;

      const wrap = document.createElement('div');
      const rng = document.createElement('input');
      rng.type = 'range';
      rng.className = 'form-control';
      rng.style.padding = '0';
      rng.min = lo; rng.max = hi; rng.step = 0.1;
      rng.value = cur;

      const lbl = document.createElement('div');
      lbl.className = 'form-hint';
      lbl.textContent = cur + ' kn　（设计 ' + vD + ' kn，滑动调整）';

      rng.addEventListener('input', () => {
        this._form.speedKn = Number(rng.value);
        lbl.textContent = rng.value + ' kn　（设计 ' + vD + ' kn）';
        this._touch();
      });

      wrap.appendChild(rng);
      wrap.appendChild(lbl);
      return this._row('航速', wrap);
    },

    /** 月份：必填语义，默认 1 月，必须可见 */
    _monthControl() {
      const sel = document.createElement('select');
      sel.className = 'form-control';
      for (let m = 1; m <= 12; m++) {
        const o = document.createElement('option');
        o.value = m;
        o.textContent = I18N.month(m) + '（' + m + ' 月）';
        if (m === this._form.month) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        this._form.month = Number(sel.value);
        this._form.monthExplicit = true;
        this._touch();
      });
      return this._row('月份', sel);
    },

    _monthHint() {
      const d = document.createElement('div');
      d.className = 'form-hint';
      d.style.marginBottom = 'var(--sp-2)';
      d.innerHTML = '洋流（32 条，26 条有逐月数据）与季风都按月份取。' +
        '同一条航线换月份，油耗可差 <b>14%</b>。未选择时按 <b>1 月</b> 计算。';
      return d;
    },

    _routeInfo() {
      const r = DATA.routes.items.find(x => x.id === this._form.routeId);
      const d = document.createElement('div');
      d.className = 'form-hint';
      if (!r) { d.textContent = '—'; return d; }
      const cps = (r.chokepoints || []).map(id => {
        const c = DATA.chokepoints.items.find(x => x.id === id);
        return c ? c.nameZh : id;
      }).join('、');
      d.innerHTML = '里程 <b>' + Fmt.num(r.distanceNm, 0) + ' nm</b>　' +
        '覆盖 <b>' + Fmt.esc(r.geoScope || '—') + '</b>（ETS 份额 ' + (r.etsShare != null ? r.etsShare : '—') + '）' +
        (cps ? '<br>经过咽喉：' + Fmt.esc(cps) : '');
      return d;
    },

    _fuelInfo() {
      const f = DATA.fuels.items.find(x => x.id === this._form.fuel);
      const d = document.createElement('div');
      d.className = 'form-hint';
      if (!f) { d.textContent = '—'; return d; }
      d.innerHTML = 'CF <b>' + Fmt.num(f.cf, 4) + '</b>　LCV <b>' + Fmt.num(f.lcv, 0) + '</b> MJ/t　' +
        'WtW <b>' + Fmt.num(f.wtw, 2) + '</b> gCO<sub>2</sub>e/MJ';
      return d;
    },

    /* ============================================================
     * 右侧实时预览
     * ============================================================ */
    _previewCard(host) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">实时预览</div>' +
        '<div class="card-sub">改动输入即刻刷新</div></div>';
      this._previewHost = document.createElement('div');
      card.appendChild(this._previewHost);
      host.appendChild(card);

      // 继续区
      const next = document.createElement('div');
      next.className = 'card mt-4';
      next.innerHTML = '<div class="card-head"><div class="card-title">接下来</div></div>';
      const nb = document.createElement('div');
      nb.className = 'flex gap-2';
      const b1 = document.createElement('button');
      b1.className = 'btn sm';
      b1.textContent = '② 年度汇总 →';
      b1.disabled = !AppState.hasResult('M1.1');
      b1.addEventListener('click', () => Router.go('m1.annual'));
      const b2 = document.createElement('button');
      b2.className = 'btn sm';
      b2.textContent = '③ 三轨结果 →';
      b2.disabled = !AppState.hasResult('M1.1');
      b2.addEventListener('click', () => Router.go('m1.tracks'));
      nb.appendChild(b1); nb.appendChild(b2);
      next.appendChild(nb);
      host.appendChild(next);
      this._nextBtns = [b1, b2];
    },

    /** 表单一有改动就写回 voyage 草稿（年度汇总等下游要顺延读取，不能等点了「开始计算」） */
    _touch() {
      AppState.setDraft('voyage', Object.assign({}, this._form));
      this._schedulePreview();
    },

    _schedulePreview(delay) {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._runPreview(), delay == null ? 300 : delay);
    },

    /** 跑引擎拿预览（M1.1 真实计算，不是估算） */
    _runPreview() {
      const host = this._previewHost;
      if (!host) return;

      const req = this._buildReq();
      let r;
      try { r = Core.run('M1.1', req); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      this._preview = r;
      host.innerHTML = '';

      if (!r.ok) {
        WarningBanner.show(host, 'warn', '预览失败：' + (r.message || r.code));
        return;
      }

      const v = r.data.voyage;
      const env = r.data.environment || {};
      const em = r.data.emissions || {};

      // 关键数值
      const grid = document.createElement('div');
      grid.className = 'grid grid-2';
      [
        { label: '主机功率', value: Fmt.num(r.data.ship.engine.smcr, 0), unit: 'kW' },
        { label: '设计航速', value: Fmt.num(r.data.ship.engine.vDesign, 2), unit: 'kn' },
        { label: '对地航速', value: Fmt.num(v.groundSpeedKn, 2), unit: 'kn',
          note: '实际 ' + Fmt.num(v.speedKn, 2) + ' kn + 洋流 ' + Fmt.signed(env.currentTotalKn || 0, 2) + ' kn' },
        { label: '航次天数', value: Fmt.num(v.days, 2), unit: 'd',
          note: v.transitHours ? ('海上 ' + Fmt.num(v.seaHours, 1) + ' h + 通过 ' + Fmt.num(v.transitHours, 1) + ' h') : null },
        { label: '日耗', value: Fmt.num(v.fuelTpd, 2), unit: 't/d',
          note: '阻力系数 ' + Fmt.num(v.resistanceFactor, 3) },
        { label: '航次油耗', value: Fmt.num(v.fuelT, 1), unit: 't' },
      ].forEach(o => StatCard.render(grid, o));
      host.appendChild(grid);

      // 通行警示
      if (v.blockedChokepoints && v.blockedChokepoints.length) {
        WarningBanner.show(host, 'danger',
          '通行受限：' + v.blockedChokepoints.map(b => b.text).join('；') +
          '　—— 本航次实际不可行，结果仅供参照');
      }

      // 三轨预估
      const tracks = document.createElement('div');
      tracks.className = 'mt-3';
      tracks.innerHTML = '<div class="small mute mb-2">单航次三轨</div>';
      const tg = document.createElement('div');
      tg.className = 'grid grid-3';
      StatCard.render(tg, {
        label: 'EU ETS', value: Fmt.num(r.data.ets ? r.data.ets.costEur : null, 0),
        unit: 'EUR', track: 'ets',
        note: r.data.ets ? ('应缴 ' + Fmt.num(r.data.ets.applicableT, 1) + ' tCO2e') : null,
      });
      StatCard.render(tg, {
        label: 'FuelEU 强度', value: r.data.fuelEu ? Fmt.num(r.data.fuelEu.intensity, 2) : '—',
        unit: 'gCO2e/MJ', track: 'fueleu',
        note: r.data.fuelEu ? ('限值 ' + Fmt.num(r.data.fuelEu.limit, 2)) : null,
      });
      StatCard.render(tg, {
        label: 'CII 评级', value: r.data.cii ? (r.data.cii.rating || '—') : '—',
        unit: null, track: 'cii',
        note: r.data.cii ? ('比值 ' + Fmt.num(r.data.cii.ratio, 3)) : null,
      });
      tracks.appendChild(tg);
      host.appendChild(tracks);

      // 环境影响
      if (env.currents && env.currents.length) {
        const eBox = document.createElement('div');
        eBox.className = 'mt-3';
        eBox.innerHTML = '<div class="small mute mb-2">环境影响（' + I18N.month(this._form.month) + '）</div>';
        const rows = [];
        rows.push(['洋流净分量', Fmt.signed(env.currentTotalKn || 0, 2) + ' kn',
          (env.currents.length) + ' 条洋流']);
        const activeMon = (env.monsoons || []).filter(m => m.active);
        rows.push(['季风阻力', Fmt.signedPct(env.resistance.windPct),
          activeMon.length ? activeMon.map(m => m.nameZh + ' ' + m.label).join('、') : '本月无活跃季风']);
        const activeBelts = (env.windBelts || []).filter(w => (w.resistancePct || 0) > 0);
        rows.push(['风带阻力', Fmt.signedPct(env.resistance.windBeltPct),
          activeBelts.length
            ? activeBelts.map(w => w.nameZh + ' ' + w.resistancePct + '%').join('、')
            : '本月顺风或无顶风航段']);
        rows.push(['冰区阻力', Fmt.signedPct(env.resistance.icePct),
          (env.iceZones || []).filter(z => z.inSeason).map(z => z.nameZh).join('、') || '本月不在冰季']);
        rows.push(['走廊季节修正', Fmt.signedPct(env.resistance.seasonalPct), null]);
        rows.push(['合计阻力', Fmt.signedPct(env.resistance.combinedPct),
          '系数 ' + Fmt.num(env.resistance.factor, 3)]);

        let html = '<table class="tbl"><tbody>' + rows.map(r =>
          '<tr><td class="row-label" style="width:36%">' + Fmt.esc(r[0]) + '</td>' +
          '<td class="num" style="width:22%">' + r[1] + '</td>' +
          '<td class="small dim">' + Fmt.esc(r[2] || '') + '</td></tr>').join('') +
          '</tbody></table>';
        eBox.innerHTML += html;
        host.appendChild(eBox);
      }

      // 溯源入口
      const tBtn = document.createElement('button');
      tBtn.className = 'btn sm mt-3';
      tBtn.style.width = '100%';
      tBtn.textContent = '查看这次计算的完整轨迹 →';
      tBtn.addEventListener('click', () => Router.go('m1.trace'));
      host.appendChild(tBtn);

      // 刷新下一步按钮可用性
      (this._nextBtns || []).forEach(b => { b.disabled = !AppState.hasResult('M1.1'); });
      if (this._saveBtn) this._saveBtn.disabled = false;
      // 单航次结果已入 AppState：立刻把 ②—⑤ 的锁摘掉
      this._refreshTabs();
    },

    /** 组装 M1.1 入参 */
    _buildReq() {
      const f = this._form;
      const req = {
        category: f.category,
        size: f.size,
        buildYear: f.buildYear,
        routeId: f.routeId,
        fuel: f.fuel,
        speedKn: f.speedKn,
        month: f.month,
      };
      // 情景假设：只有启用了才传（不传 = 常规计算，逐位一致）
      if (window.ScenarioPanel && ScenarioPanel.isActive(f.scenario)) {
        req.scenario = f.scenario;
      }
      return req;
    },

    /** 正式计算：把结果存进 AppState */
    _calculate() {
      AppState.setDraft('voyage', Object.assign({}, this._form));
      const r = Core.run('M1.1', this._buildReq());
      if (!r.ok) {
        WarningBanner.global('danger', '计算失败：' + (r.message || r.code));
        return;
      }
      AppState.setResult('M1.1', r);
      // 上游变了，下游全部作废（含 M3 系列与 M5.2 —— 否则 AI 上下文会读到旧结果）
      ['M1.2', 'M1.3', 'M1.4', 'M1.5', 'M3.1', 'M3.2', 'M3.3', 'M3.4', 'M4.1', 'M5.2']
        .forEach(k => AppState.clearResult(k));
      WarningBanner.global('ok', '单航次计算完成，可继续做年度汇总或看三轨结果');
      this._refreshTabs();
      this._runPreview();
    },

    _fillDemo() {
      this._form = {
        category: '集装箱船',
        size: 232606,
        buildYear: 2020,
        routeId: 'cnsha_nlrtm_suez',
        fuel: 'vlsfo',
        speedKn: null,
        month: 1,
        monthExplicit: true,
      };
      this.mount(this._host);
    },

    _saveScenario() {
      const f = this._form;
      // 必须用「当前表单」重算一遍再存档：
      //   1) AppState.getResult('M1.1') 可能是改输入之前的旧结果 —— 存了就会张冠李戴；
      //   2) 快照要带全 8 个对比维度，否则并排对比里会出现「缺数据」。
      let r;
      try { r = Core.run('M1.1', this._buildReq()); }
      catch (e) { r = { ok: false, message: e.message }; }
      if (!r || !r.ok) {
        WarningBanner.global('danger',
          '存档失败：当前输入无法计算（' + ((r && r.message) || '未知') + '）');
        return;
      }
      const d = r.data;
      const v = d.voyage;
      const snap = {
        etsCostEur: d.ets ? d.ets.costEur : null,
        fuelEuPenaltyEur: d.fuelEu ? (d.fuelEu.penaltyEur || 0) : null,
        ciiRating: d.cii ? d.cii.rating : null,
        totalCostEur: (d.ets ? (d.ets.costEur || 0) : 0) +
                      (d.fuelEu ? (d.fuelEu.penaltyEur || 0) : 0),
        fuelT: v.fuelT != null ? v.fuelT : null,
        co2T: d.emissions ? d.emissions.co2T : null,
        days: v.days != null ? v.days : null,
        feIntensity: d.fuelEu ? d.fuelEu.intensity : null,
        distanceNm: v.distanceNm != null ? v.distanceNm : null,
      };
      const inputs = {
        category: f.category, size: f.size, buildYear: f.buildYear,
        routeId: f.routeId, fuel: f.fuel,
        speedKn: v.speedKn,          // 用生效航速（表单滑块没动过时 f.speedKn 是 null）
        month: v.month, year: v.year,
      };
      if (window.ScenarioPanel && ScenarioPanel.isActive(f.scenario)) {
        inputs.scenario = f.scenario;   // 情景假设一并存档，对比时才认得出来
      }
      const res = Core.saveScenario({
        name: f.category + ' ' + Fmt.num(f.size, 0) + ' · ' +
              (DATA.fuels.items.find(x => x.id === f.fuel) || {}).nameZh,
        inputs: inputs,
        resultSnapshot: snap,
      });
      if (res.ok) {
        WarningBanner.global('ok', res.deduped ? '与已有方案相同，未重复创建' : '已存为方案');
      } else {
        WarningBanner.global('warn', '存档失败：' + res.message);
      }
    },

    _rerender() {
      this.mount(this._host);
    },

    unmount() {
      clearTimeout(this._timer);
      this._tabHost = null;
    },
  };

  window.M1VoyageView = M1VoyageView;
})();
