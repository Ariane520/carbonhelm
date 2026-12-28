/**
 * engine/formula.js —— 数学式渲染（防乱码）
 *
 * 【红线】
 * 正文与报告里禁止用 Unicode 上下标字符（₂ ₄ ⁻¹ ⁺ 等）。
 * 原因：字体缺字时渲染成方块；复制出去变成不可解析字符；
 *       与相邻中文的字宽不一致，表格里会错位。
 *
 * 【做法】
 * 用 HTML 的 <sub>/<sup> + CSS 分式，打印出来是真上下标：
 * 基线偏移 + 缩小字号，视觉上就是上下标，而底层仍是普通字符序列。
 *
 * 【标记语法】（刻意极简，不做 Markdown 引擎）
 *   CO_{2}            下标（花括号形式）
 *   m^{3}             上标
 *   \frac{a|b}        分式（a 上 / b 下）
 *   \sum \times \div \pm \le \ge \ne \approx \Delta …
 *   其余文本原样转义输出
 *
 * 【处理顺序很关键】
 *   必须先替换 _{...} / ^{...} 为占位符，再匹配 \frac{...|...}。
 *   否则分子里的 CO_{2} 会让分式的 [^{}]* 匹配失败——
 *   实测过：不调顺序，\frac{CO_{2}(g)|...} 会原样印出来。
 */
(function () {
  'use strict';

  const PH = '\u0001';       // 占位符开
  const PC = '\u0002';       // 占位符闭

  /* ============================================================
   * HTML 转义
   * ============================================================ */
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ============================================================
   * 符号表（键名必须与 token 完全一致）
   * ============================================================ */
  const SYMBOLS = {
    '\\sum': 'Σ',
    '\\Sigma': 'Σ',
    '\\Delta': 'Δ',
    '\\delta': 'Δ',
    '\\alpha': 'α',
    '\\beta': 'β',
    '\\gamma': 'γ',
    '\\lambda': 'λ',
    '\\mu': 'μ',
    '\\eta': 'η',
    '\\pi': 'π',
    '\\times': '×',
    '\\div': '÷',
    '\\cdot': '·',
    '\\pm': '±',
    '\\le': '≤',
    '\\leq': '≤',
    '\\ge': '≥',
    '\\geq': '≥',
    '\\ne': '≠',
    '\\neq': '≠',
    '\\approx': '≈',
    '\\infty': '∞',
    '\\to': '→',
    '\\rightarrow': '→',
    '\\leftarrow': '←',
    '\\minus': '−',
  };

  function sym(m) {
    return Object.prototype.hasOwnProperty.call(SYMBOLS, m) ? SYMBOLS[m] : m;
  }

  /* ============================================================
   * 主渲染
   * ============================================================ */
  function render(input) {
    if (input == null) return '';
    let s = String(input);

    // ---- 步骤 1：_{...} / ^{...} 换成占位符，腾空花括号 ----
    const subs = [];
    const sups = [];
    s = s.replace(/_\{([^{}]*)\}/g, function (m, g) {
      subs.push(g);
      return PH + 's' + (subs.length - 1) + PC;
    });
    s = s.replace(/\^\{([^{}]*)\}/g, function (m, g) {
      sups.push(g);
      return PH + 'u' + (sups.length - 1) + PC;
    });
    s = s.replace(/_([A-Za-z0-9])/g, function (m, g) {
      subs.push(g);
      return PH + 's' + (subs.length - 1) + PC;
    });
    s = s.replace(/\^([A-Za-z0-9])/g, function (m, g) {
      sups.push(g);
      return PH + 'u' + (sups.length - 1) + PC;
    });

    // ---- 步骤 2：分式（此时分子分母里已无花括号）----
    const fr = [];
    s = s.replace(/\\frac\{([^{}]*)\|([^{}]*)\}/g, function (m, num, den) {
      fr.push(
        '<span class="frac">' +
        '<span class="num-r">' + inner(num) + '</span>' +
        '<span class="den-r">' + inner(den) + '</span>' +
        '</span>'
      );
      return PH + 'f' + (fr.length - 1) + PC;
    });

    // ---- 步骤 3：转义（占位符 \u0001 / \u0002 不受影响）----
    s = esc(s);

    // ---- 步骤 4：符号 ----
    s = s.replace(/\\[A-Za-z]+/g, sym);

    // ---- 步骤 5：还原分式 ----
    s = s.replace(/\u0001f(\d+)\u0002/g, function (m, i) {
      return fr[Number(i)] || m;
    });

    // ---- 步骤 6：还原上下标 ----
    s = s.replace(/\u0001s(\d+)\u0002/g, function (m, i) {
      return '<sub>' + esc(subs[Number(i)] != null ? subs[Number(i)] : '') + '</sub>';
    });
    s = s.replace(/\u0001u(\d+)\u0002/g, function (m, i) {
      return '<sup>' + esc(sups[Number(i)] != null ? sups[Number(i)] : '') + '</sup>';
    });

    return s;
  }

  /** 分式内部片段 */
  function inner(seg) {
    let s2 = esc(seg);
    s2 = s2.replace(/\\[A-Za-z]+/g, sym);
    return s2;
  }

  /* ============================================================
   * 便捷构造
   * ============================================================ */
  function block(expr, note) {
    return '<div class="formula">' + render(expr) +
      (note ? '<span style="color:#888;margin-left:1em;font-size:.92em">' + esc(note) + '</span>' : '') +
      '</div>';
  }

  function value(v, unit) {
    if (v == null) return '—';
    const n = (typeof v === 'number')
      ? v.toLocaleString(undefined, { maximumFractionDigits: 2 })
      : String(v);
    return '<span class="num">' + esc(n) + '</span>' +
      (unit ? '<span style="color:#888;margin-left:.25em">' + esc(unit) + '</span>' : '');
  }

  /* ============================================================
   * 自检：HTML 里不应出现 Unicode 上下标字符
   * ============================================================ */
  const BANNED_RE = /[\u2080-\u209F\u00B2\u00B3\u00B9\u2070-\u207F]/;

  function audit(html) {
    const bad = [];
    const re = new RegExp(BANNED_RE.source, 'g');
    let m;
    while ((m = re.exec(html)) !== null) {
      bad.push({ char: m[0], code: m[0].codePointAt(0).toString(16), index: m.index });
    }
    return { clean: bad.length === 0, banned: bad };
  }

  window.Formula = {
    render: render,
    esc: esc,
    block: block,
    value: value,
    audit: audit,
    SYMBOLS: SYMBOLS,
    BANNED_RE: BANNED_RE,
  };

  if (typeof console !== 'undefined' && console.log) {
    console.log('[Formula] 数学式渲染已就绪（真上下标，不用 Unicode 字符）');
  }
})();
