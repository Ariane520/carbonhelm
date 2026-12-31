/**
 * ui/views/ai-chat.js —— AI 解读助手
 *
 * 这一页做的事：把引擎算好的结果，翻译成船东能听懂的话。
 *
 * 它不参与任何计算。左边显示「AI 实际看到的数据」，
 * 让用户能逐项核对 AI 说的每个数字是不是来自这里 ——
 * 这是防止「AI 一本正经胡说」的唯一可靠办法。
 */
(function () {
  'use strict';

  const AIView = {
    titleKey: 'nav.ai',
    _history: [],
    _busy: false,
    _showCfg: false,
    _ctxOpen: false,

    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">AI 解读助手</h2>' +
        '<p class="page-desc">把三轨的结果翻译成话。<b>它只解读，不计算</b>——' +
        '左边是会发给 AI 的全部数据，你可以逐项核对它说的每个数字。</p>';
      host.appendChild(head);

      // 配置状态条
      host.appendChild(this._statusBar());

      // 配置面板（折叠）
      if (this._showCfg) host.appendChild(this._cfgPanel());

      // 主体：左上下文 / 右对话
      const grid = document.createElement('div');
      grid.className = 'grid';
      grid.style.cssText = 'grid-template-columns:minmax(0,2fr) minmax(0,3fr);' +
        'gap:var(--sp-4);align-items:start';
      grid.appendChild(this._contextCard());
      grid.appendChild(this._chatCard());
      host.appendChild(grid);

      // 底部：免责
      const foot = document.createElement('div');
      foot.className = 'banner info mt-4';
      foot.innerHTML = '<span class="banner-icon">i</span><span>' +
        'AI 输出仅供参考，不构成合规意见。所有数字以引擎结果为准；' +
        '规则细节最终以主管机关与验证方认定为准。</span>';
      host.appendChild(foot);
    },

    /* ---------- 状态条 ---------- */
    _statusBar() {
      const cfg = AI.getConfig();
      const has = AI.hasKey();
      const own = (AI.hasOwnKey ? AI.hasOwnKey() : has);
      const viaProxy = has && !own;

      const bar = document.createElement('div');
      bar.className = 'card mb-3';
      bar.style.cssText = 'display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap';

      const dot = document.createElement('span');
      dot.style.cssText = 'width:8px;height:8px;border-radius:50%;flex:0 0 auto;' +
        'background:' + (has ? 'var(--c-good)' : 'var(--c-warn)');
      bar.appendChild(dot);

      const txt = document.createElement('div');
      txt.style.cssText = 'flex:1;min-width:220px';
      txt.innerHTML = has
        ? (viaProxy
          ? '<b>已就绪</b>　<span class="small dim">' + Fmt.esc(cfg.model) +
            '　服务端代理（页面里不含 Key）</span>'
          : '<b>已就绪</b>　<span class="small dim">' +
            Fmt.esc(cfg.model) + '　Key ' + Fmt.esc(AI.maskKey(cfg.apiKey)) + '</span>')
        : '<b>未配置 Key</b>　<span class="small dim">' +
          '点右边「配置」填入，或把 ui/ai-config.example.js 复制成 ui/ai-config.js</span>';
      bar.appendChild(txt);

      const b1 = document.createElement('button');
      b1.className = 'btn sm';
      b1.textContent = this._showCfg ? '收起配置' : '配置';
      b1.addEventListener('click', () => {
        this._showCfg = !this._showCfg;
        this.mount(this._host);
      });
      bar.appendChild(b1);

      if (this._history.length) {
        const b2 = document.createElement('button');
        b2.className = 'btn sm ghost';
        b2.textContent = '清空对话';
        b2.addEventListener('click', () => {
          this._history = [];
          this.mount(this._host);
        });
        bar.appendChild(b2);
      }

      return bar;
    },

    /* ---------- 配置面板 ---------- */
    _cfgPanel() {
      const cfg = AI.getConfig();
      const card = document.createElement('div');
      card.className = 'card mb-3';
      card.innerHTML = '<div class="card-head"><div class="card-title">配置</div>' +
        '<div class="card-sub">Key 只存在这台机器的浏览器里，不写进任何文件</div></div>';

      const g = document.createElement('div');
      g.className = 'grid grid-2';
      g.style.gap = 'var(--sp-3)';

      // Key
      const keyWrap = document.createElement('div');
      keyWrap.style.gridColumn = '1 / -1';
      keyWrap.innerHTML = '<div class="small dim mb-1">API Key</div>';
      const keyInp = document.createElement('input');
      keyInp.type = 'password';
      keyInp.className = 'form-control';
      keyInp.placeholder = 'sk-...';
      keyInp.value = cfg.apiKey || '';
      keyWrap.appendChild(keyInp);
      const keyHint = document.createElement('div');
      keyHint.className = 'small mute mt-1';
      keyHint.textContent = '当前：' + AI.maskKey(cfg.apiKey) +
        '　留空保存则保持原值不变';
      keyWrap.appendChild(keyHint);
      g.appendChild(keyWrap);

      // 模型
      const mdl = document.createElement('div');
      mdl.innerHTML = '<div class="small dim mb-1">模型</div>';
      const mdlSel = document.createElement('select');
      mdlSel.className = 'form-control';
      [['deepseek-flash', 'deepseek-flash（快、便宜）'],
       ['deepseek-v4-pro', 'deepseek-v4-pro（表达更好）']].forEach(p => {
        const o = document.createElement('option');
        o.value = p[0]; o.textContent = p[1];
        if (p[0] === cfg.model) o.selected = true;
        mdlSel.appendChild(o);
      });
      mdl.appendChild(mdlSel);
      g.appendChild(mdl);

      // 温度
      const tmp = document.createElement('div');
      tmp.innerHTML = '<div class="small dim mb-1">温度（越低越守规矩）</div>';
      const tmpInp = document.createElement('input');
      tmpInp.type = 'number';
      tmpInp.className = 'form-control';
      tmpInp.min = 0; tmpInp.max = 2; tmpInp.step = 0.05;
      tmpInp.value = cfg.temperature;
      tmp.appendChild(tmpInp);
      g.appendChild(tmp);

      card.appendChild(g);

      const btnRow = document.createElement('div');
      btnRow.className = 'flex gap-2 mt-3';

      const save = document.createElement('button');
      save.className = 'btn primary';
      save.textContent = '保存';
      save.addEventListener('click', () => {
        const patch = {
          model: mdlSel.value,
          temperature: Number(tmpInp.value),
        };
        const k = keyInp.value.trim();
        if (k) patch.apiKey = k;
        const r = AI.saveUserConfig(patch);
        if (r.ok) {
          WarningBanner.global('ok', '配置已保存到本机浏览器');
          this._showCfg = false;
          this.mount(this._host);
        } else {
          WarningBanner.global('danger', '保存失败：' + r.message);
        }
      });
      btnRow.appendChild(save);

      const reset = document.createElement('button');
      reset.className = 'btn sm ghost';
      reset.textContent = '清除本机配置';
      reset.addEventListener('click', () => {
        if (!confirm('清除后需要重新填 Key，确定？')) return;
        AI.clearUserConfig();
        this.mount(this._host);
      });
      btnRow.appendChild(reset);

      const test = document.createElement('button');
      test.className = 'btn sm';
      test.textContent = '测试连通';
      test.addEventListener('click', async () => {
        test.disabled = true;
        test.textContent = '测试中…';
        const r = await AI.ask('请只回复两个字：可以', { history: [] });
        test.disabled = false;
        test.textContent = '测试连通';
        if (r.ok) WarningBanner.global('ok', '连通正常：' + (r.text || '').slice(0, 40));
        else WarningBanner.global('danger', '测试失败：' + r.message);
      });
      btnRow.appendChild(test);

      card.appendChild(btnRow);
      return card;
    },

    /* ---------- 左：上下文 ---------- */
    _contextCard() {
      const ctx = AI.buildContext();
      const card = document.createElement('div');
      card.className = 'card';
      card.style.position = 'sticky';
      card.style.top = 'var(--sp-4)';

      let html = '<div class="card-head"><div class="card-title">AI 看到的数据</div>' +
        '<div class="card-sub">' + (ctx.hasResult
          ? (ctx.数据来源 ? '数据来源：' + ctx.数据来源 : '来自引擎结果')
          : '暂无结果') + '</div></div>';

      if (!ctx.hasResult) {
        html += '<div class="small dim">还没有计算结果（单航次或年度汇总都行）。先算一次账，这里才会有数据可解读。' +
          '<br><br>不过你仍然可以直接问规则本身的问题——比如三套规则各管什么。</div>';
        card.innerHTML = html;
        const b = document.createElement('button');
        b.className = 'btn sm mt-3';
        b.textContent = '去算账 →';
        b.addEventListener('click', () => Router.go('m1'));
        card.appendChild(b);
        return card;
      }

      // 船与航次
      html += '<table class="tbl"><tbody>';
      if (ctx.数据来源) html += row('数据来源', Fmt.esc(ctx.数据来源));
      const v = ctx.vessel || {};
      html += row('船舶', Fmt.esc(v.船型 || '—') + '　' +
        Fmt.num(v.吨位, 0) + ' ' + Fmt.esc(v.吨位基准 || ''));
      if (Array.isArray(ctx.voyage) && ctx.voyage.length) {
        html += row('航次', ctx.voyage.map(g =>
          Fmt.esc(g.航线 || '') + (g.次数 ? ' ×' + g.次数 : '')).join('<br>'));
      }
      html += '</tbody></table>';

      // 三轨
      const e = ctx.ets || {}, f = ctx.fuelEu || {}, c = ctx.cii || {};
      html += '<div class="card-head mt-3"><div class="card-title">三轨</div></div>';
      html += '<table class="tbl"><tbody>';
      html += row('ETS 应缴', Fmt.num(e.应缴配额_tCO2e, 1) + ' tCO2e');
      html += row('ETS 成本', Fmt.num(e.成本_EUR, 0) + ' EUR');
      html += row('纳入比例', Fmt.num(e.年度纳入比例, 2) + '　' +
        Fmt.esc(e.气体范围 || ''));
      html += row('FuelEU 强度', Fmt.num(f.GHG强度_gCO2e每MJ, 2) + ' / 限值 ' +
        Fmt.num(f.当年限值, 3));
      html += row('FuelEU 赤字', Fmt.num(f.赤字_tVLSFOe, 2) + ' tVLSFOe');
      html += row('罚金', Fmt.num(f.罚金_EUR, 0) + ' EUR');
      html += row('CII', Fmt.esc(c.评级 || '—') + '　比值 ' + Fmt.num(c.比值, 4));
      html += '</tbody></table>';

      // 已同步的其它模块结果（有就算一条）
      const synced = [];
      if (ctx.deficit) synced.push('赤字明细（M3.1）');
      if (ctx.履约三选一) synced.push('履约三选一（M3.2）');
      if (ctx.pooling) synced.push('池化（M3.3）');
      if (ctx.comparison) synced.push('对比（M2.2）');
      if (ctx.sensitivity) synced.push('敏感性（M5.2）');
      if (ctx.calendar) synced.push('合规日历（M5.1）');
      if (ctx.fleet) synced.push('船队（M6.1）');
      if (synced.length) {
        html += '<div class="small dim mt-3">已同步：' + Fmt.esc(synced.join('、')) + '</div>';
      }

      // 引擎给的建议（不是 AI 生成的）
      if (Array.isArray(ctx.advice) && ctx.advice.length) {
        html += '<div class="card-head mt-3"><div class="card-title">引擎匹配的规则（' +
          ctx.advice.length + '）</div>' +
          '<div class="card-sub">来自规则库，不是 AI 生成</div></div>';
        html += '<div class="small" style="line-height:1.6">' +
          ctx.advice.slice(0, 5).map(x =>
            '<div style="margin-bottom:4px"><span class="chip">' +
            Fmt.esc(x.规则) + '</span> ' + Fmt.esc(x.内容) + '</div>').join('') + '</div>';
      }

      card.innerHTML = html;

      // 展开原始 JSON
      const toggle = document.createElement('button');
      toggle.className = 'btn sm ghost mt-3';
      toggle.textContent = this._ctxOpen ? '收起原始数据' : '看原始数据（会发给 AI 的全部内容）';
      toggle.addEventListener('click', () => {
        this._ctxOpen = !this._ctxOpen;
        this.mount(this._host);
      });
      card.appendChild(toggle);

      if (this._ctxOpen) {
        const pre = document.createElement('pre');
        pre.className = 'mono small';
        pre.style.cssText = 'white-space:pre-wrap;max-height:280px;overflow:auto;' +
          'background:var(--bg-sunken);padding:var(--sp-2);border-radius:4px;margin-top:var(--sp-2)';
        pre.textContent = JSON.stringify(ctx, null, 1);
        card.appendChild(pre);
      }

      return card;
    },

    /* ---------- 右：对话 ---------- */
    _chatCard() {
      const card = document.createElement('div');
      card.className = 'card';
      card.style.cssText = 'display:flex;flex-direction:column;min-height:520px';

      let html = '<div class="card-head"><div class="card-title">对话</div>' +
        '<div class="card-sub">' + (this._history.length
          ? (this._history.length / 2) + ' 轮' : '新的对话') + '</div></div>';

      // 消息区
      html += '<div id="ai-msgs" style="flex:1;overflow:auto;max-height:520px;' +
        'padding-right:var(--sp-2)">';

      if (!this._history.length) {
        html += '<div class="small dim" style="margin-bottom:var(--sp-3)">' +
          '可以从下面这些问题开始：</div>';
        html += AI.presets().map((q, i) =>
          '<button class="btn sm ghost" data-preset="' + i + '" style="display:block;' +
          'width:100%;text-align:left;margin-bottom:6px;white-space:normal">' +
          Fmt.esc(q) + '</button>').join('');
      } else {
        this._history.forEach(m => {
          html += this._bubble(m.role, m.content);
        });
        if (this._busy) {
          html += '<div class="small mute" id="ai-thinking">正在生成…</div>';
        }
      }

      html += '</div>';

      // 输入区
      html += '<div style="border-top:1px solid var(--border);padding-top:var(--sp-3);' +
        'margin-top:var(--sp-3)">';
      html += '<textarea id="ai-input" class="form-control" rows="2" ' +
        'placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"></textarea>';
      html += '<div class="flex gap-2 mt-2" style="align-items:center">';
      html += '<button class="btn primary" id="ai-send">发送</button>';
      html += '<span class="small mute" id="ai-hint"></span>';
      html += '</div></div>';

      card.innerHTML = html;

      // 事件
      const ta = card.querySelector('#ai-input');
      const send = card.querySelector('#ai-send');

      const doSend = () => {
        const q = (ta.value || '').trim();
        if (!q || this._busy) return;
        ta.value = '';
        this._send(q);
      };

      send.addEventListener('click', doSend);
      ta.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault();
          doSend();
        }
      });

      card.querySelectorAll('button[data-preset]').forEach(b => {
        b.addEventListener('click', () => {
          const q = AI.presets()[Number(b.getAttribute('data-preset'))];
          if (q) this._send(q);
        });
      });

      // 滚到底
      const box = card.querySelector('#ai-msgs');
      if (box) box.scrollTop = box.scrollHeight;

      return card;
    },

    _bubble(role, text) {
      const isUser = role === 'user';
      return '<div style="margin-bottom:var(--sp-3);display:flex;' +
        (isUser ? 'justify-content:flex-end' : '') + '">' +
        '<div style="max-width:92%;padding:var(--sp-2) var(--sp-3);border-radius:8px;' +
        'white-space:pre-wrap;line-height:1.65;font-size:var(--fs-sm);' +
        (isUser
          ? 'background:var(--c-accent);color:#fff'
          : 'background:var(--bg-sunken);border:1px solid var(--border)') + '">' +
        Fmt.esc(text) + '</div></div>';
    },

    async _send(q) {
      if (this._busy) return;
      this._busy = true;

      const history = this._history.slice();
      this._history.push({ role: 'user', content: q });
      this.mount(this._host);

      // 占位气泡，边流边填
      const box = document.querySelector('#ai-msgs');
      let bubble = null;
      if (box) {
        const think = document.querySelector('#ai-thinking');
        if (think) think.remove();
        const wrap = document.createElement('div');
        wrap.style.cssText = 'margin-bottom:var(--sp-3)';
        bubble = document.createElement('div');
        bubble.style.cssText = 'max-width:92%;padding:var(--sp-2) var(--sp-3);' +
          'border-radius:8px;white-space:pre-wrap;line-height:1.65;' +
          'font-size:var(--fs-sm);background:var(--bg-sunken);' +
          'border:1px solid var(--border)';
        bubble.textContent = '';
        wrap.appendChild(bubble);
        box.appendChild(wrap);
      }

      const r = await AI.ask(q, {
        history: history,
        onDelta: piece => {
          if (bubble) {
            bubble.textContent += piece;
            if (box) box.scrollTop = box.scrollHeight;
          }
        },
      });

      this._busy = false;

      if (r.ok) {
        this._history.push({ role: 'assistant', content: r.text || '（空回复）' });
        this.mount(this._host);
      } else {
        // 失败时把用户消息留在列表里，并给出明确原因
        this._history.push({
          role: 'assistant',
          content: '⚠ 请求未完成：' + r.message +
            (r.code === 'NO_KEY' ? '' : '\n\n（你的问题已保留，配置好之后可以再问一次）'),
        });
        this.mount(this._host);
      }
    },

    unmount() {},
  };

  function row(k, v) {
    return '<tr><td class="row-label" style="width:38%">' + Fmt.esc(k) + '</td>' +
      '<td>' + v + '</td></tr>';
  }

  window.AIView = AIView;
})();
