/**
 * ui/components/ai-panel.js —— 可嵌入的 AI 小面板
 *
 * 用在哪：算账页、选履约页、报告页的底部。
 * 作用：不用跳到 AI 页，就地针对当前结果问两句。
 *
 * 与完整 AI 页的区别：只回一轮，不保留对话历史，不显示上下文清单。
 * 完整核对请去「AI 助手」页 —— 那里能看到发给 AI 的每一个字段。
 */
(function () {
  'use strict';

  const AIPanel = {
    /**
     * @param {HTMLElement} host
     * @param {object} [opts]
     *   opts.title  面板标题
     *   opts.presets 预设问题数组（不给就用 AI.presets()）
     */
    render(host, opts) {
      opts = opts || {};
      if (!host) return;

      const card = document.createElement('div');
      card.className = 'card mt-4';

      const hasKey = AI.hasKey();
      const ctx = AI.buildContext();

      card.innerHTML =
        '<div class="card-head">' +
        '<div class="card-title">' + Fmt.esc(opts.title || '问 AI 关于这一页') + '</div>' +
        '<div class="card-sub">' + (hasKey
          ? '只解读结果，不参与计算'
          : '未配置 Key') + '</div></div>';

      if (!hasKey) {
        card.innerHTML += '<div class="small dim">' +
          'AI 功能需要先配置 API Key。' +
          '<br>Key 只存在这台机器的浏览器里，不进任何文件。</div>';
        const b = document.createElement('button');
        b.className = 'btn sm mt-2';
        b.textContent = '去配置 →';
        b.addEventListener('click', () => Router.go('ai'));
        card.appendChild(b);
        host.appendChild(card);
        return;
      }

      if (!ctx.hasResult) {
        card.innerHTML += '<div class="small dim">还没有计算结果。先去算一次账（单航次或年度汇总都行），' +
          'AI 才有东西可解读。</div>';
        host.appendChild(card);
        return;
      }

      // 预设问题
      const qs = (opts.presets && opts.presets.length) ? opts.presets : AI.presets().slice(0, 3);
      const qBox = document.createElement('div');
      qBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:var(--sp-2)';
      qs.forEach(q => {
        const b = document.createElement('button');
        b.className = 'btn sm ghost';
        b.style.cssText = 'text-align:left;white-space:normal';
        b.textContent = q;
        b.addEventListener('click', () => send(q));
        qBox.appendChild(b);
      });
      card.appendChild(qBox);

      // 输出区
      const out = document.createElement('div');
      out.style.cssText = 'display:none;margin-top:var(--sp-2);padding:var(--sp-2) ' +
        'var(--sp-3);background:var(--bg-sunken);border:1px solid var(--border);' +
        'border-radius:6px;white-space:pre-wrap;line-height:1.7;font-size:var(--fs-sm)';
      card.appendChild(out);

      // 自由输入
      const row = document.createElement('div');
      row.className = 'flex gap-2 mt-2';
      const inp = document.createElement('input');
      inp.className = 'form-control';
      inp.placeholder = '或者自己问一句…';
      inp.style.flex = '1';
      const go = document.createElement('button');
      go.className = 'btn sm primary';
      go.textContent = '问';
      row.appendChild(inp);
      row.appendChild(go);
      card.appendChild(row);

      let busy = false;
      async function send(q) {
        if (busy) return;
        busy = true;
        out.style.display = 'block';
        out.textContent = '正在生成…';
        go.disabled = true;

        const r = await AI.ask(q, {
          history: [],
          onDelta: piece => {
            if (out.textContent === '正在生成…') out.textContent = '';
            out.textContent += piece;
          },
        });

        busy = false;
        go.disabled = false;

        if (!r.ok) {
          out.textContent = '⚠ ' + r.message;
        } else if (!r.text) {
          out.textContent = '（空回复）';
        }
      }

      go.addEventListener('click', () => {
        const q = (inp.value || '').trim();
        if (q) { inp.value = ''; send(q); }
      });
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
          const q = (inp.value || '').trim();
          if (q) { inp.value = ''; send(q); }
        }
      });

      host.appendChild(card);
    },
  };

  window.AIPanel = AIPanel;
})();
