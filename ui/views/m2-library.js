/**
 * ui/views/m2-library.js —— 3.1 方案库
 *
 * 卡片网格 + 选两个对比 + 删除。
 * 数据来自 Core.listScenarios（localStorage），经 M5.4 list 整理成列表。
 */
(function () {
  'use strict';

  const M2LibraryView = {
    titleKey: 'nav.m2',
    _picked: [],

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">方案库</h2>' +
        '<p class="page-desc">把算过的方案存下来，随时挑两个并排对比。' +
        '对比以输入为准，快照只用作展示。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m2'));

      // 读方案（M5.4 list → scenarios：含 inputs 摘要 + 快照）
      let list = [];
      try {
        const r = Core.run('M5.4', { action: 'list', limit: 100 });
        if (r.ok) {
          list = (r.data.scenarios || []).map(x => ({
            id: x.id,
            name: x.name,
            createdAt: x.createdAt,
            category: x.brief ? x.brief.category : null,
            size: x.brief ? x.brief.size : null,
            routeId: x.brief ? x.brief.routeId : null,
            fuel: x.brief ? x.brief.fuel : null,
            speedKn: x.brief ? x.brief.speedKn : null,
            month: x.brief ? x.brief.month : null,
            totalCostEur: x.snapshot ? x.snapshot.totalCostEur : null,
            ciiRating: x.snapshot ? x.snapshot.ciiRating : null,
            tags: x.tags || [],
          }));
        }
      } catch (e) { /* ignore */ }

      // 剔除已不存在的选中项（方案被删掉后 _picked 可能残留旧 id）
      const exists = {};
      list.forEach(x => { exists[x.id] = true; });
      this._picked = this._picked.filter(id => exists[id]);

      if (!list.length) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.innerHTML = '还没有保存的方案。<br>去「算账 → 单航次」算一个，点「存为方案」。';
        host.appendChild(e);

        const go = document.createElement('div');
        go.className = 'flex gap-2 mt-3';
        const b = document.createElement('button');
        b.className = 'btn primary';
        b.textContent = '去算账 →';
        b.addEventListener('click', () => Router.go('m1'));
        go.appendChild(b);
        host.appendChild(go);
        return;
      }

      // 工具条
      const bar = document.createElement('div');
      bar.className = 'card mb-4 flex-between';
      const left = document.createElement('div');
      left.className = 'small dim';
      left.textContent = '共 ' + list.length + ' 个方案；勾选 2 个开始对比';
      bar.appendChild(left);
      const acts = document.createElement('div');
      acts.className = 'flex gap-2';

      const cmpBtn = document.createElement('button');
      cmpBtn.className = 'btn primary';
      cmpBtn.textContent = '并排对比';
      // 选中恰好 2 个才能点（之前这里恒为 disabled，选了也按不动）
      cmpBtn.disabled = this._picked.length !== 2;
      cmpBtn.title = this._picked.length !== 2 ? '请先勾选 2 个方案' : '对比选中的两个方案';
      cmpBtn.addEventListener('click', () => {
        if (this._picked.length !== 2) return;
        AppState.setDraft('compare', { a: this._picked[0], b: this._picked[1] });
        Router.go('m2.compare');
      });
      acts.appendChild(cmpBtn);
      this._cmpBtn = cmpBtn;

      const presetBtn = document.createElement('button');
      presetBtn.className = 'btn';
      presetBtn.textContent = '预设对比（航速/航线/燃料）';
      presetBtn.addEventListener('click', () => Router.go('m2.preset'));
      acts.appendChild(presetBtn);

      bar.appendChild(acts);
      host.appendChild(bar);

      // 卡片网格
      const grid = document.createElement('div');
      grid.className = 'grid grid-auto';

      list.forEach(x => {
        const card = document.createElement('div');
        card.className = 'card';
        card.style.cssText = 'cursor:pointer;position:relative';

        const picked = this._picked.indexOf(x.id) >= 0;
        if (picked) {
          card.style.borderColor = 'var(--c-ets)';
          card.style.boxShadow = '0 0 0 2px #dbeafe';
        }

        let html = '';
        // 勾选框
        html += '<div style="position:absolute;top:10px;right:10px">' +
          '<span class="chip ' + (picked ? 'ok' : '') + '">' +
          (picked ? '✓ 已选' : '○') + '</span></div>';

        html += '<div style="font-weight:600;margin-bottom:var(--sp-2);padding-right:60px">' +
          Fmt.esc(x.name || '（未命名）') + '</div>';

        html += '<table class="tbl" style="margin-bottom:var(--sp-2)"><tbody>' +
          row('船型', Fmt.esc(x.category || '—')) +
          row('规模', x.size != null ? Fmt.num(x.size, 0) : '—') +
          row('航线', '<span class="mono small">' + Fmt.esc(x.routeId || '—') + '</span>') +
          row('燃料', Fmt.esc(x.fuel || '—')) +
          (x.speedKn != null ? row('航速', Fmt.num(x.speedKn, 1) + ' kn') : '') +
          (x.month != null ? row('月份', x.month + ' 月') : '') +
          row('总成本', x.totalCostEur != null
            ? '<b>' + Fmt.num(x.totalCostEur, 0) + '</b> EUR' : '—') +
          row('CII', x.ciiRating || '—') +
          '</tbody></table>';

        if ((x.tags || []).length) {
          html += '<div class="small">' + x.tags.map(t =>
            '<span class="chip">' + Fmt.esc(t) + '</span>').join(' ') + '</div>';
        }

        html += '<div class="small mute mt-2">' + Fmt.esc(x.createdAt || '') + '</div>';
        html += '<div class="mt-2"><button class="btn sm ghost" data-act="del" ' +
          'title="删除这个方案">删除</button></div>';

        card.innerHTML = html;

        // 删除（stopPropagation，别触发卡片本身的选中切换）
        const delBtn = card.querySelector('[data-act="del"]');
        if (delBtn) {
          delBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!window.confirm('删除方案「' + (x.name || x.id) + '」？此操作不可撤销。')) return;
            try { Core.removeScenario(x.id); } catch (e) { /* ignore */ }
            this._picked = this._picked.filter(id => id !== x.id);
            try {
              AppState.clearResult('M2.2');
              AppState.clearResult('M2.3');
            } catch (e) { /* ignore */ }
            WarningBanner.global('ok', '已删除方案');
            this.mount(this._host);
          });
        }

        card.addEventListener('click', () => {
          const i = this._picked.indexOf(x.id);
          if (i >= 0) {
            this._picked.splice(i, 1);
          } else {
            if (this._picked.length >= 2) this._picked.shift();
            this._picked.push(x.id);
          }
          this.mount(this._host);
        });

        grid.appendChild(card);
      });

      host.appendChild(grid);

      // 底部提示
      if (this._picked.length === 2) {
        const hint = document.createElement('div');
        hint.className = 'banner ok mt-3';
        hint.innerHTML = '<span class="banner-icon">✓</span><span>' +
          '已选 2 个方案，点上方「并排对比」继续</span>';
        host.appendChild(hint);
      }

      // 清空选择
      if (this._picked.length) {
        const clr = document.createElement('button');
        clr.className = 'btn sm ghost mt-2';
        clr.textContent = '清空选择';
        clr.addEventListener('click', () => { this._picked = []; this.mount(this._host); });
        host.appendChild(clr);
      }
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

  function row(k, v) {
    return '<tr><td class="row-label" style="width:34%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.M2LibraryView = M2LibraryView;
})();
