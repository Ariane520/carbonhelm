/**
 * ui/views/m1-annual.js —— 2.2 年度汇总
 *
 * 左侧航次表编辑器 / 右侧合计预览。
 *
 * 关键：每条航次可以指定不同月份 —— 洋流与季风按月取，
 * 所以「1 月跑 12 趟」和「每月各跑 1 趟」算出来的年度结果不一样。
 */
(function () {
  'use strict';

  const M1AnnualView = {
    titleKey: 'nav.m1',
    _rows: null,
    _year: null,
    _iceClass: false,
    _isRfnbo: false,
    _preview: null,
    _timer: null,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const d = AppState.getDraft('annual') || {};
      if (!this._rows) {
        this._rows = d.rows || this._defaultRows();
      }
      // 顺延单航次：航次表里「没在年度页手动改过（未 pin）」的字段跟着单航次草稿走。
      // 单航次改了航线 / 燃料 / 月份 → 这里自动带入，不用重填；
      // 在年度页改过某个字段 → 该字段 pin 住，不再被顺延覆盖。
      const vdSync = AppState.getDraft('voyage') || {};
      this._rows.forEach(r => {
        if (!r.pinRoute && vdSync.routeId) r.routeId = vdSync.routeId;
        if (!r.pinFuel && vdSync.fuel) r.fuel = vdSync.fuel;
        if (!r.pinMonth && vdSync.month != null) r.month = vdSync.month;
      });
      if (this._year == null) this._year = d.year || new Date().getFullYear();
      if (d.iceClass != null) this._iceClass = d.iceClass;
      if (d.isRfnbo != null) this._isRfnbo = d.isRfnbo;
      // 情景假设：年度草稿自己改过（scenarioOwn）→ 用年度的；否则顺延单航次填过的那三个量
      // （海况 / 港口拥堵等待 / 船体污损），从单航次算完过来不用重填
      const vd = AppState.getDraft('voyage') || {};
      this._scenarioOwn = !!d.scenarioOwn;
      if (typeof ScenarioPanel !== 'undefined') {
        const vSc = vd.scenario;
        const base = this._scenarioOwn ? (d.scenario || this._scenario)
          : (vSc ? vSc : (d.scenario || this._scenario));
        this._scenario = Object.assign(ScenarioPanel.defaults(), base || {});
        this._scenarioInherited = !this._scenarioOwn && ScenarioPanel.isActive(vSc);
      } else {
        this._scenario = { seaState: 'normal', portDelayDays: 0, hullFactor: 1 };
        this._scenarioInherited = false;
      }

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">年度汇总</h2>' +
        '<p class="page-desc">把一年的航次排成表，算出全年三轨。' +
        '每条航次可指定不同月份——洋流与季风按月取，换月份结果会变。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m1.annual'));

      // 全局设置
      const cfg = document.createElement('div');
      cfg.className = 'card mb-4';
      cfg.innerHTML = '<div class="card-head"><div class="card-title">报告期设置</div></div>';

      const cfgRow = document.createElement('div');
      cfgRow.className = 'flex gap-4';
      cfgRow.style.alignItems = 'center';
      cfgRow.style.flexWrap = 'wrap';

      // 年份
      const yWrap = document.createElement('div');
      yWrap.className = 'flex gap-2';
      yWrap.style.alignItems = 'center';
      yWrap.innerHTML = '<span class="form-label">报告年度</span>';
      const ySel = document.createElement('select');
      ySel.className = 'form-control';
      ySel.style.width = '110px';
      for (let y = 2024; y <= 2032; y++) {
        const o = document.createElement('option');
        o.value = y; o.textContent = y;
        if (y === this._year) o.selected = true;
        ySel.appendChild(o);
      }
      ySel.addEventListener('change', () => {
        this._year = Number(ySel.value);
        this._schedulePreview();
      });
      yWrap.appendChild(ySel);
      cfgRow.appendChild(yWrap);

      // 冰级 / RFNBO
      cfgRow.appendChild(this._check('冰区航行（ETS 冰级减免）', this._iceClass, v => {
        this._iceClass = v; this._schedulePreview();
      }));
      cfgRow.appendChild(this._check('使用 RFNBO（FuelEU 乘数 ×2）', this._isRfnbo, v => {
        this._isRfnbo = v; this._schedulePreview();
      }));

      cfg.appendChild(cfgRow);
      host.appendChild(cfg);

      // 情景假设（高级 · 可选）
      const scCard = document.createElement('div');
      scCard.className = 'card mb-4';
      scCard.innerHTML = '<div class="card-head"><div class="card-title">情景假设（高级 · 可选）</div>' +
        '<div class="card-sub">' + (this._scenarioInherited
          ? '已顺延单航次填写的三个量；在这里改动后以这里为准'
          : '默认全关；启用后计入全年油耗/天数') + '</div></div>';
      if (typeof ScenarioPanel !== 'undefined') {
        scCard.appendChild(ScenarioPanel.render(this._scenario, sc => {
          this._scenario = sc;
          this._scenarioOwn = true;
          this._scenarioInherited = false;
          this._syncDraft();
          this._schedulePreview();
        }));
      }
      host.appendChild(scCard);

      // 主区
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.gridTemplateColumns = 'minmax(0, 3fr) minmax(0, 2fr)';
      grid.style.gap = 'var(--sp-4)';
      const left = document.createElement('div');
      const right = document.createElement('div');
      grid.appendChild(left); grid.appendChild(right);
      host.appendChild(grid);

      this._editorCard(left);
      this._previewCard(right);

      this._schedulePreview(0);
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

    _defaultRows() {
      // 默认取单航次的输入（若有），否则给一条示例
      const v = AppState.getDraft('voyage') || {};
      if (v.routeId) {
        return [{
          routeId: v.routeId,
          times: 12,
          fuel: v.fuel || 'vlsfo',
          month: v.month != null ? v.month : 1,
          laden: true,
        }];
      }
      return [{ routeId: 'cnsha_nlrtm_suez', times: 12, fuel: 'vlsfo', month: 1, laden: true }];
    },

    _check(label, checked, onChange) {
      const l = document.createElement('label');
      l.className = 'flex gap-2 small dim';
      l.style.cssText = 'align-items:center;cursor:pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!checked;
      cb.addEventListener('change', () => onChange(cb.checked));
      l.appendChild(cb);
      l.appendChild(document.createTextNode(label));
      return l;
    },

    /* ---------- 航次表编辑器 ---------- */
    _editorCard(host) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">航次表</div>' +
        '<div class="card-sub">' + this._rows.length + ' 条</div></div>';
      this._editorHost = card;

      const body = document.createElement('div');
      card.appendChild(body);

      const tbl = document.createElement('table');
      tbl.className = 'tbl';
      tbl.innerHTML = '<thead><tr>' +
        '<th style="width:6%">#</th>' +
        '<th style="width:34%">航线</th>' +
        '<th class="num" style="width:12%">航次</th>' +
        '<th style="width:18%">燃料</th>' +
        '<th class="num" style="width:14%">月份</th>' +
        '<th style="width:10%">载运</th>' +
        '<th style="width:6%"></th>' +
        '</tr></thead><tbody></tbody>';

      const tbody = tbl.querySelector('tbody');
      this._rows.forEach((row, idx) => {
        const tr = document.createElement('tr');

        // #
        const tdNo = document.createElement('td');
        tdNo.className = 'mute small';
        tdNo.textContent = idx + 1;
        tr.appendChild(tdNo);

        // 航线
        const tdR = document.createElement('td');
        const selR = document.createElement('select');
        selR.className = 'form-control';
        DATA.routes.items.forEach(r => {
          const o = document.createElement('option');
          o.value = r.id;
          o.textContent = r.fromZh + ' → ' + r.toZh;
          if (r.id === row.routeId) o.selected = true;
          selR.appendChild(o);
        });
        selR.addEventListener('change', () => {
          row.routeId = selR.value;
          row.pinRoute = true;
          this._syncDraft();
          this._schedulePreview();
        });
        tdR.appendChild(selR);
        tr.appendChild(tdR);

        // 航次
        const tdT = document.createElement('td');
        const inT = document.createElement('input');
        inT.type = 'number';
        inT.className = 'form-control';
        inT.min = 1; inT.max = 365;
        inT.value = row.times;
        inT.addEventListener('input', () => {
          row.times = Math.max(1, Number(inT.value) || 1);
          this._schedulePreview();
        });
        tdT.appendChild(inT);
        tr.appendChild(tdT);

        // 燃料
        const tdF = document.createElement('td');
        const selF = document.createElement('select');
        selF.className = 'form-control';
        DATA.fuels.items.forEach(f => {
          const o = document.createElement('option');
          o.value = f.id; o.textContent = f.nameZh;
          if (f.id === row.fuel) o.selected = true;
          selF.appendChild(o);
        });
        selF.addEventListener('change', () => {
          row.fuel = selF.value;
          row.pinFuel = true;
          this._syncDraft();
          this._schedulePreview();
        });
        tdF.appendChild(selF);
        tr.appendChild(tdF);

        // 月份
        const tdM = document.createElement('td');
        const selM = document.createElement('select');
        selM.className = 'form-control';
        for (let m = 1; m <= 12; m++) {
          const o = document.createElement('option');
          o.value = m; o.textContent = I18N.month(m);
          if (m === row.month) o.selected = true;
          selM.appendChild(o);
        }
        selM.addEventListener('change', () => {
          row.month = Number(selM.value);
          row.pinMonth = true;
          this._syncDraft();
          this._schedulePreview();
        });
        tdM.appendChild(selM);
        tr.appendChild(tdM);

        // 载运
        const tdL = document.createElement('td');
        const selL = document.createElement('select');
        selL.className = 'form-control';
        [['1', '满载'], ['0', '压载']].forEach(([v, t]) => {
          const o = document.createElement('option');
          o.value = v; o.textContent = t;
          if ((v === '1') === (row.laden !== false)) o.selected = true;
          selL.appendChild(o);
        });
        selL.addEventListener('change', () => {
          row.laden = selL.value === '1';
          this._schedulePreview();
        });
        tdL.appendChild(selL);
        tr.appendChild(tdL);

        // 删除
        const tdX = document.createElement('td');
        if (this._rows.length > 1) {
          const b = document.createElement('button');
          b.className = 'btn sm ghost';
          b.textContent = '✕';
          b.addEventListener('click', () => {
            this._rows.splice(idx, 1);
            // 必须先写回 draft：mount() 会用 draft 重建 _rows，
            // 不写的话刚删的行会被还原回来（看起来像按钮没反应）。
            this._syncDraft();
            this._rerender();
          });
          tdX.appendChild(b);
        }
        tr.appendChild(tdX);

        tbody.appendChild(tr);
      });

      body.appendChild(tbl);

      // 操作
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';

      const add = document.createElement('button');
      add.className = 'btn sm';
      add.textContent = '+ 添加航次';
      add.addEventListener('click', () => {
        this._rows.push({
          routeId: this._rows[0].routeId, times: 1,
          fuel: this._rows[0].fuel, month: 1, laden: true,
          pinRoute: true, pinFuel: true, pinMonth: true,
        });
        this._syncDraft();
        this._rerender();
      });

      const spread = document.createElement('button');
      spread.className = 'btn sm';
      spread.textContent = '展开为 12 个月各 1 趟';
      spread.title = '同一条航线按月分摊，让洋流与季风的季节差异体现出来';
      spread.addEventListener('click', () => {
        const base = this._rows[0];
        if (!base) return;
        const per = Math.max(1, Math.round((base.times || 12) / 12));
        this._rows = [];
        for (let m = 1; m <= 12; m++) {
          this._rows.push({
            routeId: base.routeId, times: per, fuel: base.fuel, month: m,
            laden: base.laden !== false, pinMonth: true,
          });
        }
        this._syncDraft();
        this._rerender();
      });

      acts.appendChild(add);
      acts.appendChild(spread);
      card.appendChild(acts);

      host.appendChild(card);
    },

    /* ---------- 右侧预览 ---------- */
    _previewCard(host) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="card-head"><div class="card-title">年度预览</div></div>';
      this._previewHost = document.createElement('div');
      card.appendChild(this._previewHost);
      host.appendChild(card);

      const actions = document.createElement('div');
      actions.className = 'flex gap-2 mt-3';
      const calc = document.createElement('button');
      calc.className = 'btn primary';
      calc.textContent = '计算年度汇总';
      calc.addEventListener('click', () => this._calculate());
      const next = document.createElement('button');
      next.className = 'btn';
      next.textContent = '③ 三轨结果 →';
      next.disabled = !AppState.hasResult('M1.2');
      next.addEventListener('click', () => Router.go('m1.tracks'));
      actions.appendChild(calc);
      actions.appendChild(next);
      this._nextBtn = next;
      card.appendChild(actions);

      host.appendChild(card);
    },

    _schedulePreview(delay) {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._runPreview(), delay == null ? 400 : delay);
    },

    _runPreview() {
      const host = this._previewHost;
      if (!host) return;
      host.innerHTML = '';

      const r = this._run();
      this._preview = r;

      if (!r.ok) {
        WarningBanner.show(host, 'warn', '预览失败：' + (r.message || r.code));
        return;
      }

      const d = r.data;
      const grid = document.createElement('div');
      grid.className = 'grid grid-2';
      [
        { label: '航次总数', value: d.period ? d.period.totalVoyages : '—', unit: '趟' },
        { label: '总航程', value: Fmt.num(this._totalNm(d), 0), unit: 'nm' },
        { label: '总油耗', value: Fmt.num(this._totalFuel(d), 1), unit: 't' },
        { label: '有效航次', value: (d.legs || []).filter(x => x.ok).length + '/' + (d.legs || []).length, unit: null },
      ].forEach(o => StatCard.render(grid, o));
      host.appendChild(grid);

      const tg = document.createElement('div');
      tg.className = 'grid grid-3 mt-3';
      StatCard.render(tg, {
        label: 'ETS 成本', value: Fmt.num(d.etsAnnual.costEur, 0), unit: 'EUR', track: 'ets',
        note: '应缴 ' + Fmt.num(d.etsAnnual.applicableT, 1) + ' tCO2e',
      });
      StatCard.render(tg, {
        label: 'FuelEU 罚金', value: Fmt.num(d.fuelEuAnnual.penaltyEur, 0), unit: 'EUR', track: 'fueleu',
        note: '赤字 ' + Fmt.num(d.fuelEuAnnual.deficitVlsfoe, 2) + ' tVLSFOe',
      });
      StatCard.render(tg, {
        label: 'CII 评级', value: (d.ciiAnnual && d.ciiAnnual.rating) || '—', unit: null, track: 'cii',
        note: d.ciiAnnual ? ('比值 ' + Fmt.num(d.ciiAnnual.ratio, 3)) : null,
      });
      host.appendChild(tg);

      // 合计
      const tot = document.createElement('div');
      tot.className = 'mt-3';
      tot.innerHTML = '<table class="tbl"><tbody>' +
        '<tr><td class="row-label" style="width:50%">总合规成本</td>' +
        '<td class="num"><b>' + Fmt.num((d.etsAnnual.costEur || 0) + (d.fuelEuAnnual.penaltyEur || 0), 0) +
        '</b> EUR</td></tr></tbody></table>';
      host.appendChild(tot);

      // 算完账，就地能问一句
      if (window.AIPanel && window.AI) {
        AIPanel.render(host, {
          title: '问 AI 关于这份年度账',
          presets: [
            '这本账里最花钱的是哪一轨，为什么？',
            '三轨的口径差在哪，为什么同一艘船算出来三套数？',
          ],
        });
      }

      // 警告
      (r.warnings || []).forEach(w => {
        WarningBanner.show(host, w.level === 'warn' ? 'warn' : 'info', w.text);
      });

      if (this._nextBtn) this._nextBtn.disabled = !AppState.hasResult('M1.2');
    },

    _run() {
      const v = AppState.getDraft('voyage') || {};
      const vessel = {
        category: v.category || '集装箱船',
        size: v.size || 232606,
        buildYear: v.buildYear || 2020,
      };
      const voyages = this._rows.map(x => ({
        routeId: x.routeId,
        times: x.times,
        fuel: x.fuel,
        month: x.month,
        laden: x.laden !== false,
      }));
      try {
        return Core.run('M1.2', {
          vessel: vessel,
          voyages: voyages,
          year: this._year,
          iceClass: this._iceClass,
          isRfnbo: this._isRfnbo,
          scenario: (window.ScenarioPanel && ScenarioPanel.isActive(this._scenario))
            ? this._scenario : undefined,
        });
      } catch (e) {
        return { ok: false, code: 'THROWN', message: e.message };
      }
    },

    _totalNm(d) {
      let s = 0;
      (d.legs || []).forEach(x => {
        if (!x.ok) return;
        const rt = DATA.routes.items.find(r => r.id === x.routeId);
        if (rt) s += rt.distanceNm * (x.times || 1);
      });
      return s;
    },

    _totalFuel(d) {
      let s = 0;
      (d.legs || []).forEach(x => { if (x.ok) s += (x.fuelT || 0) * (x.times || 1); });
      return s;
    },

    _calculate() {
      this._syncDraft();
      const r = this._run();
      if (!r.ok) {
        WarningBanner.global('danger', '年度汇总失败：' + (r.message || r.code));
        return;
      }
      AppState.setResult('M1.2', r);
      // 下游作废（含 M3 系列与 M5.2，避免 AI 上下文/日历读到旧结果）
      ['M1.3', 'M1.4', 'M1.5', 'M3.1', 'M3.2', 'M3.3', 'M3.4', 'M4.1', 'M5.2']
        .forEach(k => AppState.clearResult(k));
      WarningBanner.global('ok', '年度汇总完成');
      this._runPreview();
    },

    /** 把表单状态写回 draft。任何会触发 _rerender() 的改动都要先调它。 */
    _syncDraft() {
      AppState.setDraft('annual', {
        rows: this._rows, year: this._year,
        iceClass: this._iceClass, isRfnbo: this._isRfnbo,
        scenario: this._scenario,
        scenarioOwn: !!this._scenarioOwn,
      });
    },

    _rerender() { this.mount(this._host); },

    unmount() { clearTimeout(this._timer); },
  };

  window.M1AnnualView = M1AnnualView;
})();
