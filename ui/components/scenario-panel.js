/**
 * ui/components/scenario-panel.js —— 情景假设面板（高级 · 可选）
 *
 * 三样东西，默认全关：
 *   · 海况       normal / rough(+5%) / severe(+10%)
 *   · 港口拥堵   等待 N 天（+ 等泊油耗）
 *   · 船体污损   ×1.00 ~ ×1.15
 *
 * 这些是「用户自己设的保守假设」，不是预测。不设 → 引擎结果与常规计算逐位相同。
 * 引擎侧入口：voyageContext(req).scenario（见 engine/api.js）。
 */
(function () {
  'use strict';

  const SEA_OPTS = [
    ['normal', '正常（不修正）'],
    ['rough', '稍差（+5% 油耗）'],
    ['severe', '恶劣（+10% 油耗）'],
  ];
  const HULL_OPTS = [
    [1.00, '清洁（×1.00）'],
    [1.05, '轻微污损（×1.05）'],
    [1.10, '明显污损（×1.10）'],
    [1.15, '严重污损（×1.15）'],
  ];

  const ScenarioPanel = {
    /** 默认值 = 全关（与常规计算完全一致） */
    defaults() {
      return { seaState: 'normal', portDelayDays: 0, hullFactor: 1 };
    },

    /** 是否有任何一项被启用 */
    isActive(sc) {
      if (!sc) return false;
      return (!!sc.seaState && sc.seaState !== 'normal') ||
        Number(sc.portDelayDays) > 0 ||
        Number(sc.hullFactor) > 1;
    },

    /** 一句话描述（进假设披露 / 报告用）；未启用返回空串 */
    describe(sc) {
      if (!this.isActive(sc)) return '';
      const parts = [];
      if (sc.seaState === 'rough') parts.push('海况稍差（+5% 油耗）');
      if (sc.seaState === 'severe') parts.push('海况恶劣（+10% 油耗）');
      if (Number(sc.portDelayDays) > 0) parts.push('港口拥堵等待 ' + Number(sc.portDelayDays) + ' 天');
      if (Number(sc.hullFactor) > 1) parts.push('船体污损 ×' + Number(sc.hullFactor).toFixed(2));
      return parts.join(' · ');
    },

    /** 渲染控件；返回一个 DOM 元素，state 就地更新并回调 onChange(state) */
    render(state, onChange) {
      const st = Object.assign(this.defaults(), state || {});
      const wrap = document.createElement('div');

      const hint = document.createElement('div');
      hint.className = 'form-hint';
      hint.style.marginBottom = '8px';
      hint.textContent = '默认全关（不启用任何情景 → 与常规计算完全一致）。' +
        '启用后的假设会计入油耗/天数，并写进假设披露与报告。';
      wrap.appendChild(hint);

      wrap.appendChild(this._row('海况', this._select(SEA_OPTS, st.seaState, function (v) {
        st.seaState = v;
        onChange(Object.assign({}, st));
      }), '与平均海况的偏差；只作用在海上航段（运河段不修正）'));

      wrap.appendChild(this._row('港口拥堵等待', this._number(st.portDelayDays, 0, 30, 1, function (v) {
        st.portDelayDays = v;
        onChange(Object.assign({}, st));
      }), '天。航次追加 N 天 + 等泊油耗（主机停，辅机 + 锅炉）'));

      wrap.appendChild(this._row('船体污损 / 主机衰减', this._select(
        HULL_OPTS.map(function (p) { return [String(p[0]), p[1]]; }),
        String(st.hullFactor), function (v) {
          st.hullFactor = Number(v);
          onChange(Object.assign({}, st));
        }), '油耗乘数；默认清洁 ×1.00'));

      return wrap;
    },

    /* ---------- internals ---------- */
    _row(label, ctrl, hintText) {
      const r = document.createElement('div');
      r.className = 'form-row';
      const l = document.createElement('div');
      l.className = 'form-label';
      l.textContent = label;
      const c = document.createElement('div');
      c.appendChild(ctrl);
      if (hintText) {
        const h = document.createElement('div');
        h.className = 'form-hint';
        h.textContent = hintText;
        c.appendChild(h);
      }
      r.appendChild(l);
      r.appendChild(c);
      return r;
    },

    _select(opts, val, onChange) {
      const sel = document.createElement('select');
      sel.className = 'form-control';
      opts.forEach(function (o) {
        const op = document.createElement('option');
        op.value = o[0];
        op.textContent = o[1];
        if (String(o[0]) === String(val)) op.selected = true;
        sel.appendChild(op);
      });
      sel.addEventListener('change', function () { onChange(sel.value); });
      return sel;
    },

    _number(val, min, max, step, onChange) {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'form-control';
      inp.min = min; inp.max = max; inp.step = step;
      inp.value = val;
      inp.addEventListener('input', function () {
        let v = Number(inp.value);
        if (!isFinite(v) || v < min) v = min;
        if (v > max) v = max;
        onChange(v);
      });
      return inp;
    },
  };

  window.ScenarioPanel = ScenarioPanel;
})();
