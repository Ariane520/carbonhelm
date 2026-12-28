/**
 * ui/fmt.js —— 格式化工具
 *
 * 统一数字、日期、单位的显示，避免各处写法不一。
 * 关键约定：
 *   · 千分位用 toLocaleString('zh-CN')，与国内习惯一致
 *   · 空值统一显示 '—'，不显示 null / undefined / NaN
 *   · 上下标一律用 <sub>/<sup>，不用 Unicode 字符（打印会掉字）
 */
(function () {
  'use strict';

  /** 数值 → 千分位字符串；空值/非数值 → '—' */
  function num(v, digits) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return '—';
    const d = digits == null ? 0 : digits;
    // 负数零归一：-1e-15 这类值四舍五入后是 "-0.00"，
    // 看着像有赤字其实没有。在按精度取整之后再判断，才判得准。
    const p = Math.pow(10, d);
    let x = Math.round(v * p) / p;
    if (x === 0) x = 0;   // 这一步把 -0 变成 +0
    return x.toLocaleString('zh-CN', {
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    });
  }

  /** 百分比：入参已是百分数（如 13.6 表示 13.6%） */
  function pct(v, digits) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return '—';
    return num(v, digits == null ? 1 : digits) + '%';
  }

  /** 比率（0.136）→ 百分比字符串（13.6%） */
  function ratio(v, digits) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return '—';
    return pct(v * 100, digits == null ? 1 : digits);
  }

  /** 带符号：+1,234 / −56 */
  function signed(v, digits) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return '—';
    const s = num(Math.abs(v), digits);
    if (Math.abs(v) < Math.pow(10, -(digits == null ? 0 : digits)) / 2) return s;
    return (v > 0 ? '+' : '−') + s;
  }

  /** 带符号百分比 */
  function signedPct(v, digits) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return '—';
    return (v > 0 ? '+' : v < 0 ? '−' : '') + num(Math.abs(v), digits == null ? 1 : digits) + '%';
  }

  /** 数字 + 单位 */
  function withUnit(v, unit, digits) {
    const s = num(v, digits);
    if (s === '—') return '—';
    return unit ? s + ' ' + unit : s;
  }

  /** 化学式上下标：CO2 → CO<sub>2</sub>（调用方直接 innerHTML） */
  function chem(s) {
    if (s == null) return '—';
    return String(s)
      .replace(/CO2/g, 'CO<sub>2</sub>')
      .replace(/CH4/g, 'CH<sub>4</sub>')
      .replace(/N2O/g, 'N<sub>2</sub>O')
      .replace(/tCO2e/g, 'tCO<sub>2</sub>e')
      .replace(/gCO2e/g, 'gCO<sub>2</sub>e');
  }

  /** 日期：ISO → 2026-12-14 */
  function date(v) {
    if (!v) return '—';
    const d = new Date(v);
    if (!isFinite(d.getTime())) return '—';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + dd;
  }

  /** 日期时间：ISO → 2026-12-14 15:04 */
  function datetime(v) {
    if (!v) return '—';
    const d = new Date(v);
    if (!isFinite(d.getTime())) return '—';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return date(v) + ' ' + hh + ':' + mm;
  }

  /** 相对天数：「还有 16 天」「逾期 3 天」 */
  function daysLeft(n) {
    if (n == null || !isFinite(n)) return '—';
    if (n < 0) return '逾期 ' + Math.abs(n) + ' 天';
    if (n === 0) return '今天到期';
    return n + ' 天';
  }

  /** HTML 转义（拼接模板串时必须用） */
  function esc(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 按语言取名（数据层双语） */
  function nameOf(obj) {
    if (!obj) return '—';
    const lang = (typeof AppState !== 'undefined' && AppState.lang) ? AppState.lang : 'zh';
    if (lang === 'en' && obj.nameEn) return obj.nameEn;
    return obj.nameZh || obj.nameEn || '—';
  }

  window.Fmt = {
    num: num, pct: pct, ratio: ratio, signed: signed, signedPct: signedPct,
    withUnit: withUnit, chem: chem, date: date, datetime: datetime,
    daysLeft: daysLeft, esc: esc, nameOf: nameOf,
  };
})();
