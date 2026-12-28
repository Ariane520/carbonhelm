/**
 * engine/m2c.js —— 模块 2 · M2.3 差异高亮
 *
 * 职责：把 M2.2 的判定结果转成「用户一眼能看懂」的视觉表达。
 *
 * M2.2 算的是「差多少、谁更优」；M2.3 决定「画成什么样、先说哪一条」。
 *
 * 三条设计原则（都来自 engineRules.comparison.highlightRules）：
 *
 *   1. 显著差异必须区分方向
 *      同一个 5%，朝好走是改进，朝坏走是恶化。只标「有差异」等于没说。
 *
 *   2. 颜色不能是唯一信息载体
 *      每档同时给图标（· ○ ▲ ▼ ◆）与文字（噪声/有差异/改善/恶化/权衡），
 *      去掉颜色后仍能完整读懂。
 *
 *   3. 按显著性排序，不让用户从噪声里找信号
 *      恶化 > 改善 > 权衡 > 有差异 > 噪声 > 缺数据。
 *      恶化和权衡排最前——那是需要马上看的。
 */
(function () {
  'use strict';

  const HR = (DATA.engineRules.comparison || {}).highlightRules || {};
  const COLORS = HR.colors || {};
  const MARKS = HR.marks || {};
  const SORT_RULE = HR.sortRule || { order: ['worsened', 'improved', 'tradeoff', 'normal', 'negligible', 'missing'] };

  /* ============================================================
   * 从 M2.2 的结果里取出 rows（兼容传整个返回或只传 data）
   * ============================================================ */
  function takeRows(x) {
    if (!x) return null;
    if (Array.isArray(x)) return x;
    if (Array.isArray(x.rows)) return x.rows;
    if (x.data && Array.isArray(x.data.rows)) return x.data.rows;
    return null;
  }

  /* ============================================================
   * 单行的视觉判定
   * ============================================================ */
  function decorate(row, focus) {
    let level;
    let vsBase = null;

    if (row.missing) {
      level = 'missing';
    } else if (row.level === 'na') {
      level = 'missing';
    } else if (row.level === 'negligible') {
      level = 'negligible';
      vsBase = 'same';
    } else if (row.level === 'notable') {
      // 显著差异 → 按视角分改善/恶化
      // 注意：M2.2 的 winner 是大写 'A'/'B'，focus 是小写 'a'/'b'，必须归一化比较
      if (row.winner) {
        const isBaseWin = (String(row.winner).toLowerCase() === focus);
        level = isBaseWin ? 'improved' : 'worsened';
        vsBase = isBaseWin ? 'better' : 'worse';
      } else {
        level = 'normal';
        vsBase = 'same';
      }
    } else {
      // normal（1%—5%）
      const wLower = row.winner ? String(row.winner).toLowerCase() : null;
      if (wLower === focus) { vsBase = 'better'; }
      else if (wLower) { vsBase = 'worse'; }
      level = 'normal';
    }

    const color = COLORS[level] || COLORS.normal || { hex: '#94a3b8', name: '灰', meaning: '' };
    const mark = MARKS[level] || MARKS.normal || { icon: '·', text: '', emphasis: 0 };

    // 排序键：先按档位顺序，同档按相对差异绝对值降序
    const orderIdx = SORT_RULE.order.indexOf(level);
    const pctAbs = row.diff && row.diff.pct != null ? Math.abs(row.diff.pct) : 0;

    return {
      key: row.key,
      label: row.label,
      unit: row.unit,
      level: level,
      vsBase: vsBase,
      color: color,
      mark: mark,
      emphasis: mark.emphasis || 0,
      a: row.a,
      b: row.b,
      diff: row.diff,
      winner: row.winner,
      note: row.note,
      pctAbs: pctAbs,
      _order: orderIdx >= 0 ? orderIdx : 99,
      // 给一句人话
      advice: adviceOf(level, row, focus),
    };
  }

  function adviceOf(level, row, focus) {
    const fname = focus === 'a' ? 'A' : 'B';
    const oname = focus === 'a' ? 'B' : 'A';
    switch (level) {
      case 'improved':
        return '相对 ' + oname + '，' + row.label + '改善 ' +
          (row.diff && row.diff.pct != null ? Math.abs(row.diff.pct).toFixed(1) + '%' : '') +
          '——这是 ' + fname + ' 的核心优势';
      case 'worsened':
        return '相对 ' + oname + '，' + row.label + '恶化 ' +
          (row.diff && row.diff.pct != null ? Math.abs(row.diff.pct).toFixed(1) + '%' : '') +
          '——需要重点解释或缓解';
      case 'normal':
        return row.label + '有差异但不显著（1%—5%），不作为决策依据';
      case 'negligible':
        return row.label + '差异 <1%，视为噪声，两边实质相同';
      case 'missing':
        return row.label + '缺数据，无法比较';
      default:
        return row.note || '';
    }
  }

  /* ============================================================
   * M2.3 差异高亮
   * ============================================================ */
  Core.implement('M2.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    const src = i.comparison || i.result || i;
    const rawRows = takeRows(src);
    if (!rawRows || !rawRows.length) {
      return Core.err('M2.3', 'BAD_INPUT',
        '需要 M2.2 的结果（含 rows）或 rows 数组', {
          expected: 'comparison: Core.run("M2.2", {...}) 或 rows: [...]',
        });
    }

    const focus = (i.focus === 'b') ? 'b' : 'a';
    const topN = Math.max(1, Math.min(Number(i.topN) || 3, rawRows.length));

    T.add({
      id: 'in.rows', label: '输入行数', value: rawRows.length, unit: '项',
      source: i.comparison ? 'M2.2 结果' : '直接传入',
    });
    T.add({
      id: 'in.focus', label: '判定视角', value: '以 ' + focus.toUpperCase() + ' 为基准',
      unit: null, source: 'engineRules.comparison.highlightRules.viewpoint',
      note: '同一个 5% 差异，朝好走是改进，朝坏走是恶化',
    });

    /* ---------- 1. 逐行装饰 ---------- */
    const decorated = rawRows.map(function (r) { return decorate(r, focus); });

    /* ---------- 2. 排序 ---------- */
    const sorted = decorated.slice().sort(function (x, y) {
      if (x._order !== y._order) return x._order - y._order;
      return y.pctAbs - x.pctAbs;
    });

    T.add({
      id: 'sorted', label: '排序规则', value: SORT_RULE.order.join(' > '),
      unit: null, source: 'engineRules.comparison.highlightRules.sortRule',
      note: '恶化和权衡排最前——那是需要马上看的',
    });

    /* ---------- 3. 分档统计 ---------- */
    const counts = {};
    decorated.forEach(function (r) { counts[r.level] = (counts[r.level] || 0) + 1; });
    T.add({
      id: 'counts', label: '分档统计', value: Object.keys(counts).length, unit: '档',
      formula: Object.keys(counts).map(function (k) { return k + '(' + counts[k] + ')'; }).join(' '),
      source: '计算',
    });

    /* ---------- 4. 最值得看的 N 项 ---------- */
    const topChanges = sorted.filter(function (r) {
      return r.level !== 'negligible' && r.level !== 'missing';
    }).slice(0, topN);

    T.add({
      id: 'top', label: '重点项', value: topChanges.length, unit: '项',
      formula: topChanges.map(function (r) { return r.label; }).join('、') || '无显著差异',
      source: '按显著性排序取前 ' + topN + ' 项',
    });

    /* ---------- 5. 权衡表达 ---------- */
    const improved = decorated.filter(function (r) { return r.level === 'improved'; });
    const worsened = decorated.filter(function (r) { return r.level === 'worsened'; });
    const isTradeoff = improved.length > 0 && worsened.length > 0;

    const tradeoff = {
      has: isTradeoff,
      improvedCount: improved.length,
      worsenedCount: worsened.length,
      improved: improved.map(function (r) { return r.label; }),
      worsened: worsened.map(function (r) { return r.label; }),
      text: isTradeoff
        ? '以 ' + focus.toUpperCase() + ' 为基准：' + improved.length + ' 项显著改善（' +
          improved.map(function (r) { return r.label; }).join('、') + '），' +
          worsened.length + ' 项显著恶化（' +
          worsened.map(function (r) { return r.label; }).join('、') + '）——这是权衡，不判总体优劣'
        : (improved.length ? '全部显著差异都朝好的方向' :
           worsened.length ? '全部显著差异都朝坏的方向' : '无显著差异'),
      mark: MARKS.tradeoff || null,
      color: COLORS.tradeoff || COLORS.worsened || null,
    };

    if (isTradeoff) {
      warnings.push({ level: 'info', text: tradeoff.text });
    }

    /* ---------- 6. 摘要（人话） ---------- */
    const costRow = decorated.find(function (r) { return r.key === 'totalCostEur'; });
    const points = [];
    if (costRow && costRow.diff && costRow.diff.pct != null) {
      const dir = costRow.pctAbs < 1 ? '基本持平'
        : (costRow.vsBase === 'better' ? '更低' : '更高');
      points.push('总成本 ' + costRow.a.display + ' vs ' + costRow.b.display +
        '（' + costRow.diff.display + '），A 相对 B ' + dir);
    }
    improved.slice(0, 3).forEach(function (r) {
      points.push('改善：' + r.label + '（' + (r.diff ? r.diff.display : '') + '）');
    });
    worsened.slice(0, 3).forEach(function (r) {
      points.push('恶化：' + r.label + '（' + (r.diff ? r.diff.display : '') + '）');
    });

    let headline;
    if (!improved.length && !worsened.length) {
      headline = '两方案在各维度差异都不显著，实质等效';
    } else if (isTradeoff) {
      headline = '各有优劣：' + improved.length + ' 项改善换来 ' + worsened.length + ' 项恶化';
    } else if (improved.length) {
      headline = 'A 方案在 ' + improved.length + ' 个维度显著更优，无显著恶化';
    } else {
      headline = 'A 方案在 ' + worsened.length + ' 个维度显著更差，无显著改善';
    }

    const caution = [];
    if (isTradeoff) caution.push('存在权衡，请按船东的成本承受力与合规紧迫度决定');
    const missingRows = decorated.filter(function (r) { return r.level === 'missing'; });
    if (missingRows.length) {
      caution.push(missingRows.length + ' 项缺数据（' + missingRows.map(function (r) { return r.label; }).join('、') + '），结论可能不完整');
    }

    T.add({
      id: 'headline', label: '结论', value: headline, unit: null,
      formula: '改善 ' + improved.length + ' 项 / 恶化 ' + worsened.length + ' 项',
      source: '计算',
    });

    /* ---------- 7. 图例与无障碍 ---------- */
    const legend = SORT_RULE.order.filter(function (k) { return MARKS[k]; }).map(function (k) {
      return {
        level: k,
        icon: MARKS[k].icon,
        text: MARKS[k].text,
        color: COLORS[k] || null,
        meaning: (COLORS[k] || {}).meaning || null,
      };
    });

    // 无障碍自检：每行是否都同时有图标与文字（不依赖颜色）
    const a11yOk = decorated.every(function (r) {
      return r.mark && r.mark.icon && r.mark.text;
    });
    T.add({
      id: 'a11y', label: '无障碍自检', value: a11yOk ? '通过' : '不通过', unit: null,
      formula: '每行同时有图标与文字，去掉颜色后仍可读懂',
      source: 'engineRules.comparison.highlightRules.a11y',
    });
    if (!a11yOk) {
      warnings.push({ level: 'warn', text: '有行缺少图标或文字标记，颜色成了唯一信息载体' });
    }

    /* ---------- 8. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M2.3 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 9. 返回 ---------- */
    return {
      focus: focus,
      rows: decorated,
      sorted: sorted,
      sortedKeys: sorted.map(function (r) { return r.key; }),
      topChanges: topChanges,
      counts: counts,
      tradeoff: tradeoff,
      summary: {
        headline: headline,
        points: points,
        caution: caution,
      },
      legend: legend,
      a11y: {
        ok: a11yOk,
        note: '颜色不是唯一信息载体——每档同时给图标与文字',
        textFallback: sorted.map(function (r) {
          return r.mark.icon + ' ' + r.mark.text + '  ' + r.label +
            '：' + (r.diff ? r.diff.display : '—');
        }),
      },
      rules: {
        threshold: HR.threshold || null,
        sortOrder: SORT_RULE.order,
        viewpoint: (HR.viewpoint || {}).note || null,
      },
      // UI 可直接渲染
      formatted: {
        table: sorted.map(function (r) {
          return {
            label: r.label,
            a: r.a ? r.a.display : '—',
            b: r.b ? r.b.display : '—',
            diff: r.diff ? r.diff.display : '—',
            icon: r.mark.icon,
            markText: r.mark.text,
            color: r.color.hex,
            emphasis: r.emphasis,
          };
        }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M2] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
