/**
 * ui/views/db-ships.js —— 船型库（Apple 式并排对比）
 *
 * 用户要求：像 Apple 官网比 iPhone 那样比船。
 *   · 可选两个型号
 *   · 同船型不同吨位、不同船型都能比
 *   · 逐项对齐，只标「升降」不判「好坏」
 *   · 每个数值都能追到来源
 *
 * 数据来源：
 *   模板字段直接来自 DATA.shipTypes
 *   辅机/锅炉等推算值走 Performance.estimate（与计算引擎同源，UI 不自己算）
 */
(function () {
  'use strict';

  const DbShipsView = {
    titleKey: 'page.db.ships.title',
    _selA: null,
    _selB: null,
    _diffOnly: false,

    mount(host) {
      host.innerHTML = '';
      this._host = host;

      // 默认选两个：集装箱船最大吨位 vs 散货船中等吨位
      if (!this._selA || !this._selB) {
        const all = DATA.shipTypes.items;
        const boxMax = all.filter(x => x.categoryZh === '集装箱船')
          .sort((a, b) => b.size - a.size)[0];
        const bulk = all.filter(x => x.categoryZh === '散货船')
          .sort((a, b) => b.size - a.size)[0];
        this._selA = this._selA || (boxMax ? boxMax.id : all[0].id);
        this._selB = this._selB || (bulk ? bulk.id : all[1].id);
      }

      this._renderHead(host);
      this._renderPicker(host);
      this._renderCompare(host);
    },

    _renderHead(host) {
      const d = document.createElement('div');
      d.className = 'page-head';
      d.innerHTML =
        '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.ships.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.ships.desc')) + '</p>';
      host.appendChild(d);
    },

    /** 两个选择器：先选大类，再选具体型号 */
    _renderPicker(host) {
      const card = document.createElement('div');
      card.className = 'card mb-4';

      const cats = [];
      DATA.shipTypes.items.forEach(x => {
        if (cats.indexOf(x.categoryZh) < 0) cats.push(x.categoryZh);
      });

      const mk = (side) => {
        const cur = this['_sel' + side];
        const curTpl = DATA.shipTypes.items.find(x => x.id === cur) || {};
        const wrap = document.createElement('div');
        wrap.className = 'flex gap-2';
        wrap.style.alignItems = 'center';

        // 大类
        const selCat = document.createElement('select');
        selCat.className = 'form-control';
        selCat.style.maxWidth = '150px';
        cats.forEach(c => {
          const o = document.createElement('option');
          o.value = c;
          o.textContent = c;
          if (c === curTpl.categoryZh) o.selected = true;
          selCat.appendChild(o);
        });

        // 型号
        const selId = document.createElement('select');
        selId.className = 'form-control';
        const fill = (cat, keepId) => {
          selId.innerHTML = '';
          DATA.shipTypes.items
            .filter(x => x.categoryZh === cat)
            .sort((a, b) => a.size - b.size)
            .forEach(x => {
              const o = document.createElement('option');
              o.value = x.id;
              const basis = x.sizeBasis || 'DWT';
              o.textContent = Fmt.num(x.size, 0) + ' ' + basis + ' · ' + x.nameZh;
              if (x.id === keepId) o.selected = true;
              selId.appendChild(o);
            });
        };
        fill(curTpl.categoryZh || cats[0], cur);

        selCat.addEventListener('change', () => {
          fill(selCat.value, null);
          this['_sel' + side] = selId.value;
          this.mount(this._host);
        });
        selId.addEventListener('change', () => {
          this['_sel' + side] = selId.value;
          this.mount(this._host);
        });

        wrap.appendChild(selCat);
        wrap.appendChild(selId);
        return wrap;
      };

      const left = document.createElement('div');
      left.innerHTML = '<div class="small dim mb-2">' + Fmt.esc(I18N.t('ships.pickA')) + '</div>';
      left.appendChild(mk('A'));

      const right = document.createElement('div');
      right.innerHTML = '<div class="small dim mb-2">' + Fmt.esc(I18N.t('ships.pickB')) + '</div>';
      right.appendChild(mk('B'));

      const grid = document.createElement('div');
      grid.className = 'grid grid-2';
      grid.appendChild(left);
      grid.appendChild(right);

      const actions = document.createElement('div');
      actions.className = 'flex gap-2 mt-3';
      const swap = document.createElement('button');
      swap.className = 'btn sm';
      swap.textContent = '⇄ ' + I18N.t('ships.swap');
      swap.addEventListener('click', () => {
        const t = this._selA; this._selA = this._selB; this._selB = t;
        this.mount(this._host);
      });
      const diffOnly = document.createElement('label');
      diffOnly.className = 'flex gap-2 small dim';
      diffOnly.style.alignItems = 'center';
      diffOnly.innerHTML = '<input type="checkbox" ' + (this._diffOnly ? 'checked' : '') + '>' +
        Fmt.esc(I18N.t('ships.diffOnly'));
      diffOnly.querySelector('input').addEventListener('change', (e) => {
        this._diffOnly = e.target.checked;
        this.mount(this._host);
      });

      actions.appendChild(swap);
      actions.appendChild(diffOnly);

      card.appendChild(grid);
      card.appendChild(actions);
      host.appendChild(card);
    },

    /** 主对比表 */
    _renderCompare(host) {
      const a = DATA.shipTypes.items.find(x => x.id === this._selA);
      const b = DATA.shipTypes.items.find(x => x.id === this._selB);
      if (!a || !b) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = I18N.t('ships.needTwo');
        host.appendChild(e);
        return;
      }

      // 用引擎推算拿完整参数（辅机/锅炉/SFOC 等模板里没有推算值）
      const ea = this._estimate(a);
      const eb = this._estimate(b);

      const groups = this._buildGroups(a, b, ea, eb);

      const labelA = Fmt.esc(a.nameZh) + '　<span class="small mute">' +
        Fmt.num(a.size, 0) + ' ' + (a.sizeBasis || 'DWT') + '</span>';
      const labelB = Fmt.esc(b.nameZh) + '　<span class="small mute">' +
        Fmt.num(b.size, 0) + ' ' + (b.sizeBasis || 'DWT') + '</span>';

      CompareTable.render(host, {
        labelA: labelA, labelB: labelB,
        groups: groups,
        diffOnly: this._diffOnly,
      });

      // 底部操作
      const foot = document.createElement('div');
      foot.className = 'flex gap-2 mt-3';
      const btnCalc = document.createElement('button');
      btnCalc.className = 'btn primary';
      btnCalc.textContent = I18N.t('nav.m1') + ' →';
      btnCalc.addEventListener('click', () => {
        AppState.setDraft('voyage', {
          category: a.categoryZh, size: a.size, buildYear: 2020,
        });
        Router.go('m1');
      });
      foot.appendChild(btnCalc);
      host.appendChild(foot);
    },

    /** 调引擎推算（与计算同源） */
    _estimate(tpl) {
      try {
        const r = Performance.estimate({
          category: tpl.categoryZh,
          size: tpl.size,
          dwt: tpl.capacity && tpl.capacity.dwt,
          fuel: (DATA.fuels.items[0] || {}).id,
          buildYear: 2020,
        });
        return r && r.ok ? r.ship : null;
      } catch (e) {
        console.warn('[db-ships] estimate 失败', tpl.id, e);
        return null;
      }
    },

    /** 组装对比分组 */
    _buildGroups(a, b, ea, eb) {
      const cap = (t) => (t.capacity || {});
      const dim = (t, e) => (e && e.dimensions) ? e.dimensions : (t.dimensions || {});
      const eng = (t, e) => (e && e.engine) ? e.engine : (t.engine || {});
      const aux = (e) => (e && e.auxiliary) ? e.auxiliary : null;
      const boi = (e) => (e && e.boiler) ? e.boiler : null;

      const G = [];

      /* 基本信息 */
      G.push({ title: I18N.t('ships.grp.basic'), rows: [
        { label: I18N.t('ships.f.category'), a: a.categoryZh, b: b.categoryZh, fmt: 'text' },
        { label: I18N.t('ships.f.size'),     a: a.size, b: b.size, fmt: 'int' },
        { label: I18N.t('ships.f.sizeBasis'),a: a.sizeBasis || 'DWT', b: b.sizeBasis || 'DWT', fmt: 'text' },
      ]});

      /* 容量 */
      G.push({ title: I18N.t('ships.grp.capacity'), rows: [
        { label: I18N.t('ships.f.gt'),  a: cap(a).gt,  b: cap(b).gt,  fmt: 'int', unit: 'GT' },
        { label: I18N.t('ships.f.dwt'), a: cap(a).dwt, b: cap(b).dwt, fmt: 'int', unit: 'DWT' },
        { label: I18N.t('ships.f.teu'), a: cap(a).teu, b: cap(b).teu, fmt: 'int', unit: 'TEU' },
      ]});

      /* 主要尺寸 */
      G.push({ title: I18N.t('ships.grp.dim'), rows: [
        { label: I18N.t('ships.f.loa'),   a: dim(a, ea).loa,        b: dim(b, eb).loa,        fmt: 1, unit: 'm' },
        { label: I18N.t('ships.f.beam'),  a: dim(a, ea).beam,       b: dim(b, eb).beam,       fmt: 2, unit: 'm' },
        { label: I18N.t('ships.f.draft'), a: dim(a, ea).draftDesign,b: dim(b, eb).draftDesign,fmt: 2, unit: 'm' },
        { label: I18N.t('ships.f.depth'), a: dim(a, ea).depth,      b: dim(b, eb).depth,      fmt: 2, unit: 'm' },
      ]});

      /* 主机 */
      G.push({ title: I18N.t('ships.grp.engine'), rows: [
        { label: I18N.t('ships.f.smcr'),    a: eng(a, ea).smcr,    b: eng(b, eb).smcr,    fmt: 'int', unit: 'kW' },
        { label: I18N.t('ships.f.vDesign'), a: eng(a, ea).vDesign, b: eng(b, eb).vDesign, fmt: 2, unit: 'kn' },
        { label: I18N.t('ships.f.sfoc'),    a: eng(a, ea).sfocRated != null ? eng(a, ea).sfocRated : eng(a, ea).sfoc,
          b: eng(b, eb).sfocRated != null ? eng(b, eb).sfocRated : eng(b, eb).sfoc, fmt: 1, unit: 'g/kWh' },
        { label: '服务航速', a: ea && ea.consumptionCurve ? ea.consumptionCurve.points.service.speedKn : null,
          b: eb && eb.consumptionCurve ? eb.consumptionCurve.points.service.speedKn : null, fmt: 2, unit: 'kn' },
        { label: '服务航速日耗', a: ea && ea.consumptionCurve ? ea.consumptionCurve.points.service.fuelTpd : null,
          b: eb && eb.consumptionCurve ? eb.consumptionCurve.points.service.fuelTpd : null, fmt: 2, unit: 't/d' },
      ]});

      /* 辅机与锅炉 */
      const aa = aux(ea), ab = aux(eb);
      const ba = boi(ea), bb = boi(eb);
      G.push({ title: I18N.t('ships.grp.aux'), rows: [
        { label: I18N.t('ships.f.auxInstalled'), a: aa ? aa.installedKw : null, b: ab ? ab.installedKw : null, fmt: 'int', unit: 'kW' },
        { label: I18N.t('ships.f.auxRunning'),   a: aa ? aa.runningKw : null,   b: ab ? ab.runningKw : null,   fmt: 'int', unit: 'kW' },
        { label: I18N.t('ships.f.auxSource'),
          a: aa ? (aa.runningBasis || '—') : null,
          b: ab ? (ab.runningBasis || '—') : null, fmt: 'text', diffMode: 'none' },
        { label: I18N.t('ships.f.boiler'),
          a: ba ? ba.fuelTpdTypical : null, b: bb ? bb.fuelTpdTypical : null, fmt: 2, unit: 't/d' },
      ]});

      /* CII */
      G.push({ title: I18N.t('ships.grp.cii'), rows: [
        { label: I18N.t('ships.f.ciiProfile'), a: a.ciiProfile || '—', b: b.ciiProfile || '—', fmt: 'text', diffMode: 'none' },
      ]});

      /* 数据来源 */
      G.push({ title: I18N.t('ships.grp.source'), rows: [
        { label: I18N.t('ships.f.verified'),
          a: a.verified ? '✓ ' + I18N.t('warn.verified') : '○ ' + I18N.t('warn.unverified'),
          b: b.verified ? '✓ ' + I18N.t('warn.verified') : '○ ' + I18N.t('warn.unverified'),
          fmt: 'text', diffMode: 'none' },
        { label: I18N.t('ships.f.source'),
          a: a.source || '—', b: b.source || '—', fmt: 'text', diffMode: 'none' },
      ]});

      return G;
    },

    unmount() {},
  };

  window.DbShipsView = DbShipsView;
})();
