/**
 * ui/views/m3-advice.js —— 4.4 建议生成
 *
 * 数据来自 M3.4：
 *   { facts, suggestions[{id,priority,text,evidence,read,note}],
 *     matchedRules, unmatched[{id,when,note}],
 *     antiPatterns:{items[{id,rule,violated}], violations, allPass},
 *     summary:{total,matched,unmatched,topPriority} }
 *
 * 关键：反模式（antiPatterns）必须显眼——那是引擎自我约束的红线。
 */
(function () {
  'use strict';

  const M3AdviceView = {
    titleKey: 'nav.m3',

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">建议</h2>' +
        '<p class="page-desc">按规则库逐条匹配。每条建议都给出依据与它读到的字段值——' +
        '你可以自己核对这个判断对不对。</p>';
      host.appendChild(head);
      host.appendChild(this._tabs('m3.advice'));

      const annual = AppState.getResult('M1.2');
      if (!annual) {
        const e = document.createElement('div');
        e.className = 'empty';
        e.textContent = '请先完成年度汇总';
        host.appendChild(e);
        const b = document.createElement('button');
        b.className = 'btn primary mt-3';
        b.textContent = '去算账 →';
        b.addEventListener('click', () => Router.go('m1'));
        host.appendChild(b);
        return;
      }

      let r;
      try { r = Core.run('M3.4', { result: annual }); }
      catch (e) { r = { ok: false, code: 'THROWN', message: e.message }; }

      if (!r.ok) {
        const b = document.createElement('div');
        b.className = 'banner danger';
        b.innerHTML = '<span class="banner-icon">⊘</span><span>' +
          Fmt.esc('建议生成失败：' + (r.message || r.code)) + '</span>';
        host.appendChild(b);
        return;
      }
      AppState.setResult('M3.4', r);
      const d = r.data;
      const sm = d.summary || {};

      // 概览
      const ov = document.createElement('div');
      ov.className = 'grid grid-3 mb-4';
      StatCard.render(ov, {
        label: '命中规则', value: (sm.matched || 0) + ' / ' + (sm.total || 10), unit: null,
        note: sm.topPriority ? ('最高优先级 ' + (sm.topPriority.id || '')) : null,
      });
      StatCard.render(ov, {
        label: '未命中', value: sm.unmatched || 0, unit: '条',
        note: '未命中的规则下方可展开看条件',
      });
      StatCard.render(ov, {
        label: '反模式检查',
        value: (d.antiPatterns && d.antiPatterns.allPass) ? '通过' : '有违反',
        unit: null,
        note: (d.antiPatterns && d.antiPatterns.items)
          ? ('共 ' + d.antiPatterns.items.length + ' 条约束') : null,
      });
      host.appendChild(ov);

      // 反模式警示（若有违反）
      if (d.antiPatterns && d.antiPatterns.allPass === false) {
        const v = d.antiPatterns.violations || [];
        WarningBanner.show(host, 'danger',
          '反模式检查未通过（' + v.length + ' 条）：' +
          v.map(x => x.rule || x.id).join('；') +
          '　—— 引擎自身违反了自己的约束，这是要修的 bug');
      }

      // 建议列表
      const sug = d.suggestions || [];
      if (sug.length) {
        const card = document.createElement('div');
        card.className = 'card mb-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">' +
          '命中 ' + sug.length + ' 条</div></div>';

        let html = '';
        sug.slice().sort((a, b) => (a.priority || 99) - (b.priority || 99)).forEach(x => {
          html += '<div class="card mb-3" style="' +
            'border-left:3px solid ' + (x.priority <= 1 ? 'var(--c-bad)'
              : x.priority <= 2 ? 'var(--c-warn)' : 'var(--c-mute)') + '">';

          html += '<div class="flex-between mb-2">' +
            '<div><span class="chip">' + Fmt.esc(x.id) + '</span>　' +
            '<b>' + Fmt.esc(x.read && x.read[0] ? x.read[0].field : '') + '</b></div>' +
            '<span class="small mute">优先级 ' + (x.priority || '—') + '</span></div>';

          html += '<div style="font-size:var(--fs-md);margin-bottom:var(--sp-2)">' +
            Fmt.esc(x.text || '') + '</div>';

          // 依据（读到了什么）
          if ((x.read || []).length) {
            html += '<table class="tbl small mb-2"><thead><tr>' +
              '<th style="width:36%">读到的字段</th><th class="num" style="width:20%">实际值</th>' +
              '<th class="num" style="width:20%">期望</th><th style="width:24%"></th>' +
              '</tr></thead><tbody>' +
              x.read.map(y => '<tr>' +
                '<td class="mono">' + Fmt.esc(y.field || '') + '</td>' +
                '<td class="num"><b>' + Fmt.esc(String(y.value)) + '</b></td>' +
                '<td class="num">' + Fmt.esc(y.expect != null ? String(y.expect) : '—') + '</td>' +
                '<td></td></tr>').join('') +
              '</tbody></table>';
          }

          // 法规依据
          if (x.evidence) {
            html += '<div class="small"><span class="mute">依据：</span>' +
              '<span class="mono">' + Fmt.esc(x.evidence) + '</span></div>';
          }
          if (x.note) {
            html += '<div class="small mute mt-1">' + Fmt.esc(x.note) + '</div>';
          }

          html += '</div>';
        });
        card.innerHTML += html;
        host.appendChild(card);
      } else {
        WarningBanner.show(host, 'info', '本次没有命中任何规则——可能是数据完备且合规，' +
          '也可能输入不足以触发判断。看下方未命中规则的条件。');
      }

      // 未命中规则
      const un = d.unmatched || [];
      if (un.length) {
        const card = document.createElement('div');
        card.className = 'card mb-4';
        let html = '<div class="card-head"><div class="card-title">' +
          '未命中 ' + un.length + ' 条</div>' +
          '<div class="card-sub">点开看触发条件</div></div>';
        html += '<table class="tbl"><thead><tr>' +
          '<th style="width:10%">规则</th><th style="width:60%">触发条件</th>' +
          '<th style="width:30%">备注</th></tr></thead><tbody>' +
          un.map(x => '<tr><td class="mono">' + Fmt.esc(x.id) + '</td>' +
            '<td class="small">' + Fmt.esc(x.when || '') + '</td>' +
            '<td class="small mute">' + Fmt.esc(x.note || '') + '</td></tr>').join('') +
          '</tbody></table>';
        card.innerHTML = html;
        host.appendChild(card);
      }

      // 反模式清单
      const ap = d.antiPatterns;
      if (ap && (ap.items || []).length) {
        const card = document.createElement('div');
        card.className = 'card mb-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">' +
          '反模式自查（' + ap.items.length + ' 条）</div>' +
          '<div class="card-sub">引擎自己不能违反的约束</div></div>' +
          '<table class="tbl"><tbody>' + ap.items.map(x =>
            '<tr><td style="width:10%">' +
              (x.violated ? '<span class="chip bad">违反</span>'
                          : '<span class="chip ok">✓</span>') + '</td>' +
            '<td style="width:12%" class="mono small">' + Fmt.esc(x.id) + '</td>' +
            '<td class="small dim">' + Fmt.esc(x.rule || '') + '</td></tr>').join('') +
          '</tbody></table>';
        host.appendChild(card);
      }

      // 事实快照
      const f = d.facts;
      if (f) {
        const card = document.createElement('div');
        card.className = 'card mb-4';
        card.innerHTML = '<div class="card-head"><div class="card-title">规则读到的数据</div>' +
          '<div class="card-sub">这些数字就是判断依据</div></div>' +
          '<div class="grid grid-4">' +
          mini('ETS 成本', Fmt.num(f.ets && f.ets.costEur, 0) + ' EUR', null) +
          mini('FuelEU 强度', Fmt.num(f.fuelEu && f.fuelEu.intensity, 2), '限值 ' +
            Fmt.num(f.fuelEu && f.fuelEu.limit, 2)) +
          mini('CII 评级', (f.cii && f.cii.rating) || '—', '比值 ' +
            Fmt.num(f.cii && f.cii.ratio, 3)) +
          mini('年油耗', Fmt.num(f.voyage && f.voyage.fuelT, 1) + ' t', null) +
          '</div>';
        host.appendChild(card);
      }

      // 规则是机器匹配的，人话解释交给 AI 补
      if (window.AIPanel && window.AI) {
        AIPanel.render(host, {
          title: '问 AI 关于这些建议',
          presets: [
            '这几条规则命中，最该先动的是哪一条？依据是哪个数字？',
            '这些建议里有没有互相冲突、或者互相依赖的？',
          ],
        });
      }

      // 继续
      const acts = document.createElement('div');
      acts.className = 'flex gap-2 mt-3';
      const mk = (label, route, need) => {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = label;
        if (need && !AppState.hasResult(need)) { b.disabled = true; b.title = '请先完成上一步'; }
        b.addEventListener('click', () => Router.go(route));
        return b;
      };
      acts.appendChild(mk('① 赤字计算', 'm3'));
      acts.appendChild(mk('② 三选一', 'm3.choose'));
      acts.appendChild(mk('出报告 →', 'm4', 'M1.2'));
      host.appendChild(acts);
    },

    _tabs(active) {
      const TABS = [
        { k: 'm3',        label: '① 赤字计算' },
        { k: 'm3.choose', label: '② 三选一' },
        { k: 'm3.pool',   label: '③ 池化优化' },
        { k: 'm3.advice', label: '④ 建议' },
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

  function mini(label, value, note) {
    return '<div class="card" style="padding:var(--sp-2) var(--sp-3)">' +
      '<div class="small mute">' + Fmt.esc(label) + '</div>' +
      '<div style="font-size:var(--fs-md);font-weight:600">' + Fmt.esc(value) + '</div>' +
      (note ? '<div class="small mute">' + Fmt.esc(note) + '</div>' : '') +
      '</div>';
  }

  window.M3AdviceView = M3AdviceView;
})();
