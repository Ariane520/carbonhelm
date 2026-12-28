/**
 * ui/views/fleet.js —— 船队管理
 *
 * 船东真实场景是「我 5 条船，整体什么状况」，而不是一条一条算。
 * 这一页管的是「船队」这个实体本身：有哪些队、每队有哪些船、每条船跑什么航线。
 *
 * 汇总走引擎 M6.1，不在 UI 里循环拼数——聚合口径（能量加权、赤字不抵减）
 * 属于业务判断，必须留在引擎里可追溯。
 */
(function () {
  'use strict';

  const FleetView = {
    titleKey: 'nav.fleet',

    _fleetId: null,     // 当前编辑的船队 id（null = 新建未存）
    _draft: null,       // 编辑中的船队对象
    _summary: null,     // M6.1 结果缓存

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">船队管理</h2>' +
        '<p class="page-desc">把多艘船放进一个队，一次看完整体状况。' +
        '每条船的各算各的账，汇总口径由引擎统一处理。</p>';
      host.appendChild(head);

      // 初始化
      if (!this._draft) this._bootstrap();

      host.appendChild(this._toolbar());
      host.appendChild(this._infoCard());
      host.appendChild(this._shipsCard());
      host.appendChild(this._summaryCard());

      // 底部
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';
      const mk = (label, route, primary) => {
        const b = document.createElement('button');
        b.className = 'btn' + (primary ? ' primary' : '');
        b.textContent = label;
        b.addEventListener('click', () => Router.go(route));
        return b;
      };
      acts.appendChild(mk('‹ 返回首页', 'home'));
      acts.appendChild(mk('船队汇总报告 →', 'fleet.report', true));
      host.appendChild(acts);
    },

    /** 首次进入：有队就取第一个，没有就造一个草稿 */
    _bootstrap() {
      const list = Core.listFleets();
      if (list.length) {
        this._fleetId = list[0].id;
        this._draft = JSON.parse(JSON.stringify(list[0]));
      } else {
        this._fleetId = null;
        this._draft = Core.blankFleet();
      }
    },

    /* ---------- 顶部：队选择 ---------- */
    _toolbar() {
      const bar = document.createElement('div');
      bar.className = 'card mb-3';
      bar.style.cssText = 'display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap';

      const list = Core.listFleets();
      const label = document.createElement('span');
      label.className = 'small dim';
      label.textContent = '船队（' + list.length + '/' + Core.maxFleets() + '）';
      bar.appendChild(label);

      const sel = document.createElement('select');
      sel.className = 'form-control';
      sel.style.maxWidth = '260px';
      if (!list.length) {
        const o = document.createElement('option');
        o.textContent = '（还没有船队）';
        o.value = '';
        sel.appendChild(o);
      }
      list.forEach(f => {
        const o = document.createElement('option');
        o.value = f.id;
        o.textContent = f.name + '（' + (f.ships || []).length + ' 艘）';
        if (f.id === this._fleetId) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        const f = Core.getFleet(sel.value);
        if (f) {
          this._fleetId = f.id;
          this._draft = JSON.parse(JSON.stringify(f));
          this._summary = null;
          this.mount(this._host);
        }
      });
      bar.appendChild(sel);

      const mkBtn = (txt, cls, fn) => {
        const b = document.createElement('button');
        b.className = 'btn sm' + (cls ? ' ' + cls : '');
        b.textContent = txt;
        b.addEventListener('click', fn);
        return b;
      };

      bar.appendChild(mkBtn('+ 新建', 'primary', () => {
        this._fleetId = null;
        this._draft = Core.blankFleet();
        this._summary = null;
        this.mount(this._host);
      }));

      if (this._fleetId) {
        bar.appendChild(mkBtn('删除本队', 'ghost', () => {
          if (!confirm('删除船队「' + this._draft.name + '」？此操作不可撤销。')) return;
          Core.removeFleet(this._fleetId);
          this._fleetId = null;
          this._draft = null;
          this._summary = null;
          this._bootstrap();
          WarningBanner.global('ok', '已删除');
          this.mount(this._host);
        }));
      }

      return bar;
    },

    /* ---------- 队信息 ---------- */
    _infoCard() {
      const card = document.createElement('div');
      card.className = 'card mb-3';
      card.innerHTML = '<div class="card-head"><div class="card-title">船队信息</div>' +
        (this._fleetId ? '<div class="card-sub">已保存</div>'
                       : '<div class="card-sub">尚未保存</div>') + '</div>';

      const g = document.createElement('div');
      g.className = 'grid grid-4';

      g.appendChild(this._field('船队名称', 'name', this._draft.name, 'text'));
      g.appendChild(this._field('船东 / 管理公司', 'owner', this._draft.owner || '', 'text'));
      g.appendChild(this._field('报告年度', 'year', this._draft.year, 'number'));
      g.appendChild(this._field('备注', 'note', this._draft.note || '', 'text'));

      card.appendChild(g);
      return card;
    },

    _field(label, key, val, type) {
      const w = document.createElement('div');
      w.innerHTML = '<div class="small dim mb-1">' + Fmt.esc(label) + '</div>';
      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.type = type || 'text';
      inp.value = val == null ? '' : val;
      inp.addEventListener('change', () => {
        this._draft[key] = type === 'number' ? Number(inp.value) : inp.value;
      });
      w.appendChild(inp);
      return w;
    },

    /* ---------- 船舶清单 ---------- */
    _shipsCard() {
      const card = document.createElement('div');
      card.className = 'card mb-3';
      card.innerHTML = '<div class="card-head"><div class="card-title">船舶清单（' +
        this._draft.ships.length + ' 艘）</div>' +
        '<div class="card-sub">直接改，改完点保存</div></div>';

      const wrap = document.createElement('div');
      wrap.style.overflowX = 'auto';

      let html = '<table class="tbl" style="min-width:980px"><thead><tr>' +
        '<th style="width:14%">船名</th>' +
        '<th style="width:12%">船型</th>' +
        '<th style="width:9%">吨位</th>' +
        '<th style="width:7%">建造年</th>' +
        '<th style="width:26%">航线</th>' +
        '<th style="width:7%">次数</th>' +
        '<th style="width:11%">燃料</th>' +
        '<th style="width:6%">月份</th>' +
        '<th style="width:8%"></th>' +
        '</tr></thead><tbody>';

      this._draft.ships.forEach((sh, i) => {
        const v = (sh.voyages && sh.voyages[0]) || {};
        html += '<tr>' +
          '<td><input class="form-control" data-i="' + i + '" data-k="name" value="' +
            Fmt.esc(sh.name || '') + '"></td>' +
          '<td>' + this._selectHTML(sh.category, 'i=' + i + '&k=category',
            DATA.shipTypes.items.map(t => t.categoryZh).filter((x, k, a) => a.indexOf(x) === k)) + '</td>' +
          '<td><input class="form-control" type="number" data-i="' + i + '" data-k="size" value="' +
            (sh.size == null ? '' : sh.size) + '"></td>' +
          '<td><input class="form-control" type="number" data-i="' + i + '" data-k="buildYear" value="' +
            (sh.buildYear == null ? '' : sh.buildYear) + '"></td>' +
          '<td>' + this._routeSelectHTML(v.routeId, i) + '</td>' +
          '<td><input class="form-control" type="number" data-i="' + i + '" data-k="times" value="' +
            (v.times == null ? 12 : v.times) + '"></td>' +
          '<td>' + this._fuelSelectHTML(v.fuel, i) + '</td>' +
          '<td><input class="form-control" type="number" min="1" max="12" data-i="' + i +
            '" data-k="month" value="' + (v.month == null ? 1 : v.month) + '"></td>' +
          '<td><button class="btn sm ghost" data-del="' + i + '">✕</button></td>' +
          '</tr>';
      });

      html += '</tbody></table>';
      wrap.innerHTML = html;
      card.appendChild(wrap);

      // 绑事件
      card.querySelectorAll('input[data-k]').forEach(inp => {
        inp.addEventListener('change', () => {
          const i = Number(inp.getAttribute('data-i'));
          const k = inp.getAttribute('data-k');
          const sh = this._draft.ships[i];
          if (!sh) return;
          if (k === 'name') sh.name = inp.value;
          else if (k === 'size') sh.size = Number(inp.value) || 0;
          else if (k === 'buildYear') sh.buildYear = Number(inp.value) || null;
          else {
            // 航次字段
            if (!sh.voyages || !sh.voyages.length) sh.voyages = [{}];
            sh.voyages[0][k] = (k === 'times' || k === 'month')
              ? Number(inp.value) : inp.value;
          }
          this._summary = null;
        });
      });

      card.querySelectorAll('select[data-i]').forEach(sel => {
        sel.addEventListener('change', () => {
          const i = Number(sel.getAttribute('data-i'));
          const k = sel.getAttribute('data-k');
          const sh = this._draft.ships[i];
          if (!sh) return;
          if (k === 'category') sh.category = sel.value;
          else {
            if (!sh.voyages || !sh.voyages.length) sh.voyages = [{}];
            shoVoyageSet(sh, k, sel.value);
          }
          this._summary = null;
        });
      });

      function shoVoyageSet(sh, k, val) {
        sh.voyages[0][k] = val;
      }

      card.querySelectorAll('button[data-del]').forEach(b => {
        b.addEventListener('click', () => {
          const i = Number(b.getAttribute('data-del'));
          this._draft.ships.splice(i, 1);
          this._summary = null;
          this.mount(this._host);
        });
      });

      // 底部按钮
      const row = document.createElement('div');
      row.className = 'flex gap-2 mt-3';

      const add = document.createElement('button');
      add.className = 'btn sm';
      add.textContent = '+ 添加船舶';
      add.addEventListener('click', () => {
        this._draft.ships.push(Core.blankFleetShip(this._draft.ships.length));
        this._summary = null;
        this.mount(this._host);
      });
      row.appendChild(add);

      const save = document.createElement('button');
      save.className = 'btn sm primary';
      save.textContent = '保存船队';
      save.addEventListener('click', () => {
        const r = Core.saveFleet(this._draft);
        if (!r.ok) {
          WarningBanner.global('danger', '保存失败：' + r.message);
          return;
        }
        this._fleetId = r.id;
        this._draft = JSON.parse(JSON.stringify(r.item));
        WarningBanner.global('ok', r.created ? '船队已创建' : '船队已更新');
        this.mount(this._host);
      });
      row.appendChild(save);

      card.appendChild(row);
      return card;
    },

    _selectHTML(val, dataAttrs, options) {
      const [iAttr, kAttr] = (dataAttrs || '').split('&').map(x => x.split('=')[1]);
      let h = '<select class="form-control" data-i="' + iAttr + '" data-k="' + kAttr + '">';
      options.forEach(o => {
        h += '<option value="' + Fmt.esc(o) + '"' + (o === val ? ' selected' : '') + '>' +
          Fmt.esc(o) + '</option>';
      });
      return h + '</select>';
    },

    _routeSelectHTML(val, i) {
      let h = '<select class="form-control" data-i="' + i + '" data-k="routeId">';
      DATA.routes.items.forEach(r => {
        h += '<option value="' + Fmt.esc(r.id) + '"' + (r.id === val ? ' selected' : '') + '>' +
          Fmt.esc(r.nameZh || r.id) + '</option>';
      });
      return h + '</select>';
    },

    _fuelSelectHTML(val, i) {
      let h = '<select class="form-control" data-i="' + i + '" data-k="fuel">';
      DATA.fuels.items.forEach(f => {
        h += '<option value="' + Fmt.esc(f.id) + '"' + (f.id === val ? ' selected' : '') + '>' +
          Fmt.esc(f.nameZh || f.id) + '</option>';
      });
      return h + '</select>';
    },

    /* ---------- 即时汇总 ---------- */
    _summaryCard() {
      const card = document.createElement('div');
      card.className = 'card mb-3';

      const head = document.createElement('div');
      head.className = 'card-head';
      head.innerHTML = '<div class="card-title">船队汇总</div>' +
        '<div class="card-sub">跑引擎 M6.1</div>';
      card.appendChild(head);

      const btn = document.createElement('button');
      btn.className = 'btn sm primary';
      btn.textContent = this._summary ? '重新计算' : '算一遍';
      btn.addEventListener('click', () => this._runSummary());
      card.appendChild(btn);

      if (!this._summary) {
        const tip = document.createElement('div');
        tip.className = 'small mute mt-2';
        tip.textContent = '点「算一遍」，引擎会逐船算账再按能量加权汇总。';
        card.appendChild(tip);
        return card;
      }

      if (!this._summary.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger mt-2';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('汇总失败：' + (this._summary.message || this._summary.code)) + '</span>';
        card.appendChild(b);
        return card;
      }

      const d = this._summary.data;
      const t = d.totals;

      // 关键数
      const g = document.createElement('div');
      g.className = 'grid grid-4 mt-3';
      StatCard.render(g, { label: 'ETS 应缴配额', value: Fmt.num(t.etsApplicableT, 1), unit: 'tCO2e' });
      StatCard.render(g, { label: 'ETS 成本', value: Fmt.num(t.etsCostEur, 0), unit: 'EUR' });
      StatCard.render(g, { label: 'FuelEU 赤字', value: Fmt.num(t.fuelEuDeficitVlsfoe, 2), unit: 'tVLSFOe' });
      StatCard.render(g, { label: '罚金', value: Fmt.num(t.fuelEuPenaltyEur, 0), unit: 'EUR' });
      card.appendChild(g);

      // 强度
      const g2 = document.createElement('div');
      g2.className = 'grid grid-3 mt-3';
      StatCard.render(g2, {
        label: '船队 FuelEU 强度', value: Fmt.num(d.intensity.fleet, 2), unit: 'gCO2eq/MJ',
        note: '能量加权（' + d.intensity.basis + '）',
      });
      StatCard.render(g2, {
        label: '当年限值', value: Fmt.num(d.intensity.limit, 3), unit: null,
      });
      StatCard.render(g2, {
        label: '缺口',
        value: d.intensity.gap != null
          ? (d.intensity.gap > 0 ? '+' : '') + Fmt.num(d.intensity.gap, 3) : '—',
        unit: null,
        tone: d.intensity.gap != null && d.intensity.gap > 0 ? 'bad' : 'good',
        note: d.intensity.gap != null && d.intensity.gap > 0 ? '超出限值' : '低于限值',
      });
      card.appendChild(g2);

      // 逐船
      const tbl = document.createElement('div');
      tbl.className = 'mt-3';
      let html = '<div class="small mute mb-1">逐船明细</div>' +
        '<table class="tbl"><thead><tr>' +
        '<th>船名</th><th class="num">ETS 配额</th><th class="num">ETS 成本</th>' +
        '<th class="num">FE 强度</th><th class="num">赤字</th><th class="num">余额</th>' +
        '<th>CII</th></tr></thead><tbody>';

      d.ships.forEach(s => {
        if (!s.ok) {
          html += '<tr style="opacity:.6"><td>' + Fmt.esc(s.name) + '</td>' +
            '<td colspan="6" class="small" style="color:var(--c-bad)">' +
            Fmt.esc(s.error + '：' + s.errorText) + '</td></tr>';
          return;
        }
        const bal = s.fuelEu.balanceT;
        html += '<tr>' +
          '<td>' + Fmt.esc(s.name) + '</td>' +
          '<td class="num">' + Fmt.num(s.ets.applicableT, 1) + '</td>' +
          '<td class="num">' + Fmt.num(s.ets.costEur, 0) + '</td>' +
          '<td class="num">' + Fmt.num(s.fuelEu.intensity, 2) + '</td>' +
          '<td class="num">' + Fmt.num(s.fuelEu.deficitVlsfoe, 2) + '</td>' +
          '<td class="num" style="color:' +
            (bal > 0 ? 'var(--c-good)' : bal < 0 ? 'var(--c-bad)' : 'inherit') + '">' +
            (bal > 0 ? '+' : '') + Fmt.num(bal, 2) + '</td>' +
          '<td>' + (s.cii.rating
            ? '<span class="chip' + (s.cii.rating === 'E' ? ' bad'
              : s.cii.rating === 'D' ? ' warn' : ' ok') + '">' + s.cii.rating + '</span>'
            : '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      tbl.innerHTML = html;
      card.appendChild(tbl);

      // 池化
      const p = d.pool;
      const pc = document.createElement('div');
      pc.className = 'banner ' + (p.poolable ? 'ok' : 'warn') + ' mt-3';
      pc.innerHTML = '<span class="banner-icon">' + (p.poolable ? '✓' : '!') + '</span>' +
        '<span><b>池化' + (p.poolable ? '可行' : '不可行') + '</b>　' +
        Fmt.esc(p.reasoning) +
        '<br><span class="small">盈余 ' + Fmt.num(p.surplusT, 2) + '　赤字 ' +
        Fmt.num(p.deficitT, 2) + '　净 ' + Fmt.num(p.netT, 2) + ' tVLSFOe' +
        '　（' + p.surplusShips + ' 艘盈余 / ' + p.deficitShips + ' 艘赤字）</span></span>';
      card.appendChild(pc);

      // 警告
      (d.warnings || []).forEach(w => {
        WarningBanner.show(card, w.level === 'warn' ? 'warn' : 'info', w.text);
      });

      return card;
    },

    _runSummary() {
      const fleet = {
        id: this._fleetId,
        name: this._draft.name,
        owner: this._draft.owner,
        year: this._draft.year,
        ships: this._draft.ships,
      };
      let r;
      try {
        r = Core.run('M6.1', { fleet: fleet });
      } catch (e) {
        r = { ok: false, code: 'THROWN', message: e.message };
      }
      this._summary = r;
      if (r.ok) AppState.setResult('M6.1', r);
      this.mount(this._host);
    },

    unmount() {},
  };

  window.FleetView = FleetView;
})();
