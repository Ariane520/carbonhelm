/* ============================================================
 * market-apply.js —— 把 LIVE_MARKET 的行情快照「受控覆盖」到 DATA 上
 * ------------------------------------------------------------
 * 为什么单独一个文件（而不是改引擎里的 12 处引用）：
 *   `DATA.regParams.market.euaPriceEur` / `fuelPrices` 被 api/calc/m1/m1b/
 *   m1c/m1e/m2b/m3b/m5b… 等 12+ 个文件直接读。与其每处都改成「问行情服务」，
 *   不如在数据层做一次受控覆盖 —— 所有消费点自动拿到最新值，零侵入。
 *
 * 覆盖范围（只此两类）：
 *   · euaPriceEur   （+ euaPriceAsOf）
 *   · fuelPrices.<key>.mid
 * 其它字段（法规常数、区间 low/high、euaPriceCurve、fx…）一律不动。
 *
 * 优先级：用户显式输入（req.euaPrice 等） > 本覆盖后的 market > 静态原值
 *   —— api/calc 里本来就是 `o.euaPrice != null ? o.euaPrice : rp.market.euaPriceEur`，
 *      所以只要把 market 覆成「当前价」，优先级天然成立。
 *
 * 回落：没有 window.LIVE_MARKET / 值为非法 / 文件被删 → 什么都不做，回到静态值。
 * ============================================================ */
(function () {
  'use strict';

  var MKT = (typeof DATA !== 'undefined' && DATA.regParams && DATA.regParams.market)
    ? DATA.regParams.market : null;

  var LM = (typeof window !== 'undefined' && window.LIVE_MARKET)
    ? window.LIVE_MARKET : null;
  var items = (LM && LM.items) || {};

  var applied = [];   // [{ key, label, from, to, asOf, source, url }]
  var skipped = [];   // 有 item 但值不合法而被忽略的 key

  function isPosNum(v) { return typeof v === 'number' && isFinite(v) && v > 0; }
  function r2(v) { return Math.round(v * 100) / 100; }

  if (MKT) {
    /* ---------- EUA 碳价 ---------- */
    var e = items.euaPriceEur;
    if (e) {
      if (isPosNum(e.value)) {
        applied.push({
          key: 'euaPriceEur', label: 'EUA 碳价',
          from: MKT.euaPriceEur, to: e.value,
          asOf: e.asOf || null, source: e.source || null, url: e.url || null
        });
        MKT.euaPriceEur = e.value;
        if (e.asOf) MKT.euaPriceAsOf = e.asOf;
      } else {
        skipped.push('euaPriceEur');
      }
    }

    /* ---------- 燃料价格：key 形如 fuel.<fuelPrices 的键> ---------- */
    var fp = MKT.fuelPrices;
    if (fp) {
      Object.keys(items).forEach(function (k) {
        if (k.indexOf('fuel.') !== 0) return;
        var fk = k.slice(5);
        var row = fp[fk];
        var it = items[k];
        if (!row || !it || !isPosNum(it.value)) { skipped.push(k); return; }
        applied.push({
          key: k, label: fk,
          from: row.mid, to: it.value,
          asOf: it.asOf || null, source: it.source || null, url: it.url || null
        });
        row.mid = it.value;
      });
    }

    /* ---------- 留痕：报告 / 追溯 / 监察接口都读这里 ---------- */
    MKT._live = {
      fetchedAt: (LM && LM.fetchedAt) || null,
      asOf: null,
      applied: applied.map(function (a) {
        return {
          key: a.key, label: a.label,
          from: a.from, to: a.to,
          asOf: a.asOf, source: a.source, url: a.url
        };
      }),
      skipped: skipped.slice()
    };
    MKT._live.asOf = (function () {
      var best = null;
      applied.forEach(function (a) {
        if (a.asOf && (!best || a.asOf > best)) best = a.asOf;
      });
      return best;
    })();
  }

  /* ---------- 对外读法（UI 徽章 / 报告脚注共用） ---------- */
  function text() {
    if (!applied.length) {
      var m = MKT || {};
      return 'EUA €' + m.euaPriceEur + '/t（' + (m.euaPriceAsOf || '—') +
        '）· 燃料价格静态参考值（' + (((m.fuelPrices || {}).asOf) || '—') +
        '）——未加载实时快照';
    }
    var parts = applied.map(function (a) {
      if (a.key === 'euaPriceEur') {
        return 'EUA €' + r2(a.to) + '/t（' + (a.asOf || '—') + ' · ' + (a.source || '—') + '）';
      }
      return a.label.toUpperCase() + ' $' + r2(a.to) + '/t（' + (a.asOf || '—') + '）';
    });
    return parts.join('；');
  }

  window.MarketLive = {
    isLive: applied.length > 0,
    fetchedAt: (LM && LM.fetchedAt) || null,
    asOf: (MKT && MKT._live) ? MKT._live.asOf : null,
    applied: applied,
    skipped: skipped,
    text: text
  };
})();
