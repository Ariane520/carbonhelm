/**
 * engine/m5.js —— 模块 5 · M5.1 合规日历（倒计时）
 *
 * 职责：把三轨的法定时限排成一条时间线，算出还剩多少天、有多急。
 *
 * 【两块数据的分工】
 *   engineRules.complianceCalendar —— 有哪些事项、怎么分级（业务规则）
 *   regParams.ets / fuelEu         —— 具体哪一天（法规参数）
 * 本模块只做计算，不硬编码任何日期或阈值。
 *
 * 【缺数据就明说，不编造】
 *   FuelEU DoC 的截止日期数据库没收录、CII 纠正计划的起算点取决于船旗国——
 *   这两项标 dataMissing 并说明原因，不算假倒计时。
 *   给一个假日期比不给更糟：用户会照着假日期安排工作。
 */
(function () {
  'use strict';

  const CC = (DATA.engineRules || {}).complianceCalendar || {};

  const DAY_MS = 86400000;

  /* ============================================================
   * 日期工具（只用本地时区，避免跨时区把日子算错一天）
   * ============================================================ */
  function ymd(y, m, d) {
    return new Date(y, m - 1, d, 0, 0, 0, 0);
  }

  function todayLocal() {
    const n = new Date();
    return ymd(n.getFullYear(), n.getMonth() + 1, n.getDate());
  }

  function daysBetween(a, b) {
    // 两个本地零点之间的天数差
    return Math.round((b.getTime() - a.getTime()) / DAY_MS);
  }

  function fmtDate(dt) {
    if (!dt) return '—';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function parseAsOf(s) {
    if (!s) return todayLocal();
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s));
    if (!m) return todayLocal();
    return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  /* ============================================================
   * 从 regParams 取某个事项的日期
   * dateSource 形如 "regParams.ets.reportingDeadline"
   * ============================================================ */
  function resolveDate(dateSource, reportYear) {
    if (!dateSource) return null;
    const path = String(dateSource).replace(/^regParams\./, '').split('.');
    let cur = DATA.regParams;
    for (let k = 0; k < path.length; k++) {
      if (cur == null) return null;
      const key = path[k];
      if (Array.isArray(cur)) {
        // 数组按 id 查找：'milestones.report' → 取 id === 'report' 的那个元素
        if (/^\d+$/.test(key)) {
          cur = cur[Number(key)];
        } else {
          cur = cur.find(function (x) { return x && x.id === key; }) || null;
        }
      } else {
        cur = cur[key];
      }
    }
    if (!cur || typeof cur !== 'object') return null;

    // 两种形态：
    //   { month, day }                  —— ETS 三个
    //   { deadlineMonth, deadlineDay }  —— FuelEU 池化（从文本解析出来）
    const m = cur.month != null ? cur.month : cur.deadlineMonth;
    const d = cur.day != null ? cur.day : cur.deadlineDay;
    if (m == null || d == null) return null;

    // 法规时限都在「报告期次年」
    return { date: ymd(reportYear + 1, m, d), month: m, day: d, raw: cur };
  }

  /* ============================================================
   * 紧迫度分级（阈值来自规则库）
   * ============================================================ */
  function levelOf(daysLeft) {
    const levels = CC.urgencyLevels || [];
    for (let k = 0; k < levels.length; k++) {
      const L = levels[k];
      const lo = (L.minDays == null) ? -Infinity : L.minDays;
      const hi = (L.maxDays == null) ? Infinity : L.maxDays;
      if (daysLeft >= lo && daysLeft <= hi) return L;
    }
    return { id: 'normal', label: '正常', note: null };
  }

  /* ============================================================
   * M5.1 合规日历
   * ============================================================ */
  Core.implement('M5.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!CC.items || !CC.items.length) {
      return Core.err('M5.1', 'UPSTREAM_FAILED', '规则库缺 complianceCalendar.items');
    }

    /* ---------- 1. 基准 ---------- */
    const asOf = parseAsOf(i.asOf);
    const reportYear = i.year != null
      ? Number(i.year)
      : (todayLocal().getFullYear() - 1);   // 默认看上一个报告期

    if (!(reportYear >= 2000 && reportYear <= 2100)) {
      return Core.err('M5.1', 'BAD_INPUT', 'year 不合理：' + i.year);
    }

    T.add({
      id: 'in.asOf', label: '基准日期', value: fmtDate(asOf), unit: null,
      source: i.asOf ? 'inputs.asOf' : '系统当天',
    });
    T.add({
      id: 'in.year', label: '报告期', value: reportYear, unit: '年',
      source: i.year != null ? 'inputs.year' : '基准日期的上一年',
      note: '所有法定时限都在报告期次年',
    });

    /* ---------- 2. 逐项算 ---------- */
    const cctx = i.context || {};
    const hasPooling = !!cctx.hasPooling;
    const ciiRating = cctx.ciiRating || null;
    const ratingDE = (ciiRating === 'D' || ciiRating === 'E');

    const items = [];
    let skipped = 0;

    CC.items.forEach(function (def) {
      // 条件性事项：不满足条件就不列入（但记录下来）
      if (def.onlyIfPooling && !hasPooling) {
        skipped++;
        items.push({
          id: def.id, track: def.track, label: def.label,
          applicable: false,
          reason: '本报告期未涉及池化，此项不适用',
          rule: def.rule,
        });
        return;
      }
      if (def.onlyIfRatingDE && !ratingDE) {
        skipped++;
        items.push({
          id: def.id, track: def.track, label: def.label,
          applicable: false,
          reason: 'CII 评级为 ' + (ciiRating || '未知') + '，未触发纠正计划要求',
          rule: def.rule,
        });
        return;
      }

      // 数据缺失的事项：只给规则表述，不给假倒计时
      if (def.dataMissing) {
        items.push({
          id: def.id, track: def.track, label: def.label,
          applicable: true,
          dataMissing: true,
          note: def.dataMissingNote || '数据库未收录具体日期',
          rule: def.rule,
          consequence: def.consequence || null,
          relativeTo: def.relativeTo || null,
        });
        return;
      }

      const r = resolveDate(def.dateSource, reportYear);
      if (!r) {
        items.push({
          id: def.id, track: def.track, label: def.label,
          applicable: true,
          dataMissing: true,
          note: '无法从 ' + def.dateSource + ' 解析出日期',
          rule: def.rule,
        });
        warnings.push({
          level: 'warn',
          text: '事项「' + def.label + '」的日期无法解析（' + def.dateSource + '）',
        });
        return;
      }

      const daysLeft = daysBetween(asOf, r.date);
      const lvl = levelOf(daysLeft);
      items.push({
        id: def.id, track: def.track, label: def.label,
        applicable: true,
        dueDate: fmtDate(r.date),
        dueMonth: r.month, dueDay: r.day,
        daysLeft: daysLeft,
        urgency: lvl.id,
        urgencyLabel: lvl.label,
        urgencyNote: lvl.note || null,
        rule: def.rule,
        consequence: def.consequence || null,
      });
    });

    /* ---------- 3. 汇总 ---------- */
    const timed = items.filter(function (x) { return x.daysLeft != null; });
    timed.sort(function (a, b) { return a.daysLeft - b.daysLeft; });

    const overdue = timed.filter(function (x) { return x.daysLeft < 0; });
    const critical = timed.filter(function (x) { return x.daysLeft >= 0 && x.daysLeft <= 30; });
    const soon = timed.filter(function (x) { return x.daysLeft > 30 && x.daysLeft <= 90; });
    const missing = items.filter(function (x) { return x.dataMissing && x.applicable; });

    const next = timed.length ? timed[0] : null;

    T.add({
      id: 'cal.count', label: '日历事项', value: timed.length + '/' + items.length, unit: '项',
      formula: '可算出日期的 ' + timed.length + ' 项，缺数据的 ' + missing.length + ' 项，不适用 ' + skipped + ' 项',
      source: 'engineRules.complianceCalendar.items',
    });
    T.add({
      id: 'cal.next', label: '最近到期', value: next ? next.label : '—', unit: null,
      formula: next ? (next.dueDate + '（还有 ' + next.daysLeft + ' 天）') : null,
      source: '计算',
    });

    if (overdue.length) {
      warnings.push({
        level: 'warn',
        text: '有 ' + overdue.length + ' 项已逾期：' +
          overdue.map(function (x) { return x.label; }).join('、'),
      });
    }
    if (critical.length) {
      warnings.push({
        level: 'warn',
        text: '有 ' + critical.length + ' 项 30 天内到期：' +
          critical.map(function (x) { return x.label + '（' + x.daysLeft + ' 天）'; }).join('、'),
      });
    }
    if (missing.length) {
      warnings.push({
        level: 'info',
        text: missing.length + ' 项因数据缺失无法给出倒计时：' +
          missing.map(function (x) { return x.label; }).join('、') +
          '——不编造日期，请以法规原文或验证方通知为准',
      });
    }

    /* ---------- 4. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M5.1 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 5. 返回 ---------- */
    return {
      asOf: fmtDate(asOf),
      reportYear: reportYear,
      items: items,
      summary: {
        total: items.length,
        timed: timed.length,
        applicable: items.filter(function (x) { return x.applicable; }).length,
        notApplicable: skipped,
        overdue: overdue.length,
        critical: critical.length,
        soon: soon.length,
        missing: missing.length,
        next: next ? {
          id: next.id, label: next.label, track: next.track,
          dueDate: next.dueDate, daysLeft: next.daysLeft, urgency: next.urgency,
        } : null,
        byTrack: (function () {
          const m = {};
          items.forEach(function (x) {
            if (!x.applicable) return;
            m[x.track] = (m[x.track] || 0) + 1;
          });
          return m;
        })(),
      },
      dataGaps: CC.dataGaps || [],
      ruleNote: CC.note || null,
      formatted: {
        columns: ['轨道', '事项', '截止日期', '剩余天数', '状态'],
        rows: timed.map(function (x) {
          return {
            track: x.track,
            label: x.label,
            dueDate: x.dueDate,
            daysLeft: x.daysLeft < 0 ? ('逾期 ' + (-x.daysLeft) + ' 天') : (x.daysLeft + ' 天'),
            urgency: x.urgency,
            urgencyLabel: x.urgencyLabel,
          };
        }),
        missingRows: missing.map(function (x) {
          return { track: x.track, label: x.label, note: x.note, rule: x.rule };
        }),
        notApplicableRows: items.filter(function (x) { return !x.applicable; }).map(function (x) {
          return { track: x.track, label: x.label, reason: x.reason };
        }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M5] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
