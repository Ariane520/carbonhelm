/**
 * engine/m1c.js —— 模块 1 · M1.3 三栏结果展示
 *
 * 职责：把 M1.1 或 M1.2 的结果整理成 UI 可直接渲染的三栏结构。
 * 不做任何计算，只做「取值 → 格式化 → 配色 → 组装」。
 *
 * 三栏的定义来自 engineRules.display.panels，本文件不硬编码指标清单。
 *
 * 兼容两种源：
 *   M1.1 单航次  data: { ship, voyage, emissions, ets, fuelEu, cii, ... }
 *   M1.2 年度    data: { vessel, period, legs, etsAnnual, fuelEuAnnual, ciiAnnual, ... }
 */
(function () {
  'use strict';

  const R = DATA.engineRules.display;

  /* ============================================================
   * 格式化
   * ============================================================ */
  function fmtNum(v, d) {
    if (v == null || Number.isNaN(v)) return '—';
    const n = Number(v);
    const s = Math.abs(n).toFixed(d == null ? 2 : d);
    const parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + parts.join('.');
  }

  function fmtByUnit(v, unit) {
    if (v == null) return '—';
    if (typeof v === 'boolean') return v ? '是' : '否';
    if (typeof v === 'string') return v;
    const n = Number(v);
    if (Number.isNaN(n)) return String(v);
    switch (unit) {
      case 'EUR': return '€' + fmtNum(n, 0);
      case 'EUR/t': return '€' + fmtNum(n, 2);
      case '%': return fmtNum(n <= 1 ? n * 100 : n, 0) + '%';
      case 'tCO2e': return fmtNum(n, n < 100 ? 3 : 1);
      case 'gCO2eq/MJ': return fmtNum(n, 2);
      case 'gCO2eq': return fmtNum(n, 0);
      case 'tVLSFOe': return fmtNum(n, 3);
      case 'A—E': return String(v);
      case '—': return fmtNum(n, 3);
      default: return fmtNum(n, 2);
    }
  }

  /* ============================================================
   * 归一化：把 M1.1 / M1.2 转成统一内部结构
   * ============================================================ */
  function normalize(src) {
    if (!src || typeof src !== 'object') return null;

    // M1.2 年度
    if (src.etsAnnual && src.fuelEuAnnual && src.ciiAnnual) {
      const e = src.etsAnnual, f = src.fuelEuAnnual, c = src.ciiAnnual;
      return {
        mode: 'annual',
        year: src.period ? src.period.year : null,
        scopeLabel: '年度汇总 · ' + (src.period ? src.period.totalRuns + ' 趟 / ' +
          src.period.validEntries + ' 条目' : ''),
        vessel: src.vessel || null,
        period: src.period || null,
        ets: {
          costEur: e.costEur, applicableT: e.applicableT, emissionsT: e.baseT,
          phaseIn: e.phaseIn, geoShare: null,
          geoShareNote: '年度汇总里各航次份额不同，已逐项计入',
          euaPriceEur: e.euaPriceEur,
          iceClassReduction: e.iceClassReduction,
          gasScope: DATA.regParams.ets.gasScope[String(e.phaseIn != null ? (src.period ? src.period.year : '') : '')] || null,
        },
        fuelEu: {
          penaltyEur: f.penaltyEur, intensity: f.intensity, limit: f.limit,
          complianceBalanceG: f.balanceG, deficitVlsfoe: f.deficitVlsfoe,
          compliant: f.compliant,
          energyMj: f.energyMj, energyInScope: f.energyInScope,
          rfnboApplied: f.rfnboApplied,
          aggregationNote: f.aggregationNote,
        },
        cii: {
          rating: c.rating, attainedCii: c.attainedCii, requiredCii: c.requiredCii,
          ratio: c.ratio, zFactorPct: c.zFactorPct, referenceCii: c.referenceCii,
          capacityBasis: c.capacityBasis,
        },
        summary: src.summary || {},
        assumptions: src.assumptions || null,
        warnings: src.warnings || [],
      };
    }

    // M1.1 单航次
    if (src.ets && src.fuelEu && src.cii) {
      const e = src.ets, f = src.fuelEu, c = src.cii;
      const yr = src.voyage ? src.voyage.year : null;
      return {
        mode: 'voyage',
        year: yr,
        scopeLabel: '单航次 · ' + (src.voyage ? src.voyage.routeName : ''),
        vessel: src.ship || null,
        period: src.voyage || null,
        ets: {
          costEur: e.costEur, applicableT: e.applicableT,
          emissionsT: src.emissions ? src.emissions.ttwCo2eAr5 : null,
          phaseIn: e.phaseIn, geoShare: e.geoShare,
          euaPriceEur: e.euaPriceEur,
          iceClassReduction: e.iceClassReduction,
          gasScope: e.gasScope || null,
        },
        fuelEu: {
          penaltyEur: f.penaltyEur, intensity: f.intensity, limit: f.limit,
          complianceBalanceG: f.complianceBalanceG, deficitVlsfoe: f.deficitVlsfoe,
          compliant: f.compliant,
          energyMj: f.energyMj, energyInScope: f.energyInScope,
          rfnboApplied: f.rfnbo && f.rfnbo.applied,
        },
        cii: {
          rating: c.rating, attainedCii: c.attainedCii, requiredCii: c.requiredCii,
          ratio: c.ratio, zFactorPct: c.zFactorPct, referenceCii: c.referenceCii,
          capacityBasis: c.capacityBasis,
        },
        summary: src.summary || {},
        assumptions: src.assumptions || null,
        warnings: src.warnings || [],
      };
    }

    return null;
  }

  /* ============================================================
   * 取指标值：规则库的 key 是「通用名」，需按模式映射到实际字段
   * ============================================================ */
  function pickMetric(panelId, key, N) {
    if (panelId === 'ets') {
      if (key === 'costEur') return N.ets.costEur;
      if (key === 'applicableT') return N.ets.applicableT;
      if (key === 'emissions.ttwCo2eT') return N.ets.emissionsT;
      if (key === 'phaseIn') return N.ets.phaseIn;
      if (key === 'geoShare') return N.ets.geoShare;
      if (key === 'euaPriceEur') return N.ets.euaPriceEur;
    }
    if (panelId === 'fuelEu') {
      if (key === 'penaltyEur') return N.fuelEu.penaltyEur;
      if (key === 'intensity') return N.fuelEu.intensity;
      if (key === 'limit') return N.fuelEu.limit;
      if (key === 'complianceBalanceG') return N.fuelEu.complianceBalanceG;
      if (key === 'deficitVlsfoe') return N.fuelEu.deficitVlsfoe;
      if (key === 'compliant') return N.fuelEu.compliant;
    }
    if (panelId === 'cii') {
      if (key === 'rating') return N.cii.rating;
      if (key === 'attainedCii') return N.cii.attainedCii;
      if (key === 'requiredCii') return N.cii.requiredCii;
      if (key === 'ratio') return N.cii.ratio;
      if (key === 'zFactorPct') return N.cii.zFactorPct;
      if (key === 'referenceCii') return N.cii.referenceCii;
    }
    return null;
  }

  /* ============================================================
   * 配色与状态
   * ============================================================ */
  const COLOR = {
    neutral: '#38bdf8',   // 蓝：成本项，无好坏
    good: '#4ade80',      // 绿：合规 / A B 级
    caution: '#fbbf24',   // 黄：C 级
    bad: '#f87171',       // 红：赤字 / D E 级
    muted: '#94a3b8',     // 灰：不可用
  };

  function judge(panelId, N) {
    if (panelId === 'ets') {
      // 成本项：金额大小本身无好坏，只在极高时提示
      const cost = N.ets.costEur;
      return {
        status: cost == null ? 'unknown' : 'cost',
        color: cost == null ? COLOR.muted : COLOR.neutral,
        note: '成本项，无合规等级',
      };
    }
    if (panelId === 'fuelEu') {
      const ok = N.fuelEu.compliant;
      if (ok == null) return { status: 'unknown', color: COLOR.muted, note: '无法判定' };
      return {
        status: ok ? 'compliant' : 'deficit',
        color: ok ? COLOR.good : COLOR.bad,
        note: ok ? '合规（盈余可银行结转或池化）' : '赤字，须罚金 / 换燃料 / 池化',
      };
    }
    if (panelId === 'cii') {
      const r = N.cii.rating;
      if (!r) return { status: 'unknown', color: COLOR.muted, note: '无法判定' };
      const color = (r === 'A' || r === 'B') ? COLOR.good
                  : r === 'C' ? COLOR.caution : COLOR.bad;
      const note = r === 'E' ? 'E 级：须在 3 个月内提交纠正计划'
                 : r === 'D' ? 'D 级：连续三年触发纠正计划'
                 : r === 'C' ? 'C 级：合规但无余量'
                 : '达标';
      return { status: 'rating-' + r, color, note };
    }
    return { status: 'unknown', color: COLOR.muted, note: '' };
  }

  /* ============================================================
   * M1.3 三栏结果展示
   * ============================================================ */
  Core.implement('M1.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 校验 ---------- */
    if (!i.result || typeof i.result !== 'object') {
      return Core.err('M1.3', 'BAD_INPUT', '需要 result（M1.1 或 M1.2 的 data 对象）', {
        expected: ['result（M1.1 或 M1.2 的完整返回，或直接传 data）'],
        hint: '可传 Core.run(...) 的整个返回对象，也可只传其中的 data',
      });
    }
    // 兼容：传整个 Core.run 返回，或只传 data
    const raw = (i.result.data && i.result.data.ets) || (i.result.data && i.result.data.etsAnnual)
      ? i.result.data : i.result;

    const N = normalize(raw);
    if (!N) {
      return Core.err('M1.3', 'UPSTREAM_FAILED',
        '无法识别的结果结构：既不像 M1.1（有 ets/fuelEu/cii）也不像 M1.2（有 *Annual）', {
          keysFound: Object.keys(raw).slice(0, 20),
        });
    }

    T.add({
      id: 'in.mode', label: '数据来源', value: N.mode === 'annual' ? 'M1.2 年度汇总' : 'M1.1 单航次',
      source: 'result 结构自动识别',
    });
    T.add({
      id: 'in.year', label: '排放年度', value: N.year, unit: '年',
      note: 'footer 必显示项',
      source: 'result（上游 M1.2 的 year，本模块不重算）',
    });
    T.add({
      id: 'in.scope', label: '计算口径', value: N.scopeLabel,
      note: 'footer 必显示项',
      source: 'result（上游 M1.2 的 scopeLabel，本模块不重算）',
    });

    /* ---------- 2. 按规则库组装三栏 ---------- */
    const panels = (R.panels || [])
      .slice()
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
      .map(function (def) {
        const j = judge(def.id, N);

        const headlineRaw = pickMetric(def.id, def.headline.key, N);
        const headline = {
          key: def.headline.key,
          label: def.headline.label,
          unit: def.headline.unit,
          value: headlineRaw,
          display: fmtByUnit(headlineRaw, def.headline.unit),
        };

        const metrics = (def.metrics || []).map(function (m) {
          const v = pickMetric(def.id, m.key, N);
          return {
            key: m.key,
            label: m.label,
            unit: m.unit,
            value: v,
            display: fmtByUnit(v, m.unit),
            missing: v == null,
          };
        });

        // 指标有缺失时记警告（不静默）
        const miss = metrics.filter(function (x) { return x.missing; });
        if (miss.length) {
          warnings.push({
            level: 'info',
            text: `${def.title} 有 ${miss.length} 项指标无数据：` +
                  miss.map(function (x) { return x.label; }).join('、'),
          });
        }

        T.add({
          id: 'panel.' + def.id, label: def.title + ' 主指标', value: headline.display,
          unit: def.headline.unit,
          formula: '取 ' + def.headline.key + ' 并按单位格式化',
          source: 'engineRules.display.panels[' + def.id + ']',
          note: j.note,
        });

        return {
          id: def.id,
          title: def.title,
          order: def.order,
          headline: headline,
          metrics: metrics,
          gasScopeLabel: def.gasScopeLabel || null,
          complianceType: def.complianceType || null,
          status: j.status,
          color: j.color,
          note: j.note,
        };
      });

    if (!panels.length) {
      return Core.err('M1.3', 'UPSTREAM_FAILED', '规则库 display.panels 为空，无法组装三栏');
    }

    /* ---------- 3. 三轨专属补充信息 ---------- */
    const extras = {
      ets: {
        gasScope: N.ets.gasScope || null,
        iceClassReduction: N.ets.iceClassReduction || 0,
        geoShareNote: N.ets.geoShareNote || null,
        formula: '应缴 = CO2e(AR5) × 年度纳入比例 × 航次计入份额 × (1 − 冰级减免)',
      },
      fuelEu: {
        rfnboApplied: !!N.fuelEu.rfnboApplied,
        energyMj: N.fuelEu.energyMj,
        energyInScope: N.fuelEu.energyInScope,
        aggregationNote: N.fuelEu.aggregationNote || null,
        formula: '余额 = (限值 − WtW 强度) × 计入能量；罚金 = 赤字 ÷ 41,000 MJ/t × 2400 €/t',
      },
      cii: {
        capacityBasis: N.cii.capacityBasis,
        formula: 'attained = CO2(g) ÷ (容量 × 距离 nm)；required = 参考线 × (1 − Z/100)',
        correctionPlanFlag: (N.cii.rating === 'E' || N.cii.rating === 'D'),
      },
    };
    panels.forEach(function (p) {
      p.extras = extras[p.id] || null;
    });

    /* ---------- 4. footer ---------- */
    const footerItems = [];
    (R.commonFooter && R.commonFooter.mustShow ? R.commonFooter.mustShow : []).forEach(function (k) {
      if (k === '排放年度') footerItems.push({ label: k, value: N.year != null ? String(N.year) : '—' });
      else if (k === '航次/汇总口径') footerItems.push({ label: k, value: N.scopeLabel });
      else if (k === '数据版本') footerItems.push({
        label: k, value: (DATA.regParams.meta || {}).dataVersion || '—' });
      else if (k === '假设清单入口') footerItems.push({
        label: k, value: N.assumptions ? N.assumptions.list.length + ' 项假设' : '见 M1.5' });
      else footerItems.push({ label: k, value: '—' });
    });

    T.add({
      id: 'footer.items', label: '页脚必显示项', value: footerItems.length + ' 项',
      source: 'engineRules.display.commonFooter.mustShow',
      note: footerItems.map(function (x) { return x.label; }).join('、'),
    });

    /* ---------- 5. 跨轨警告 ---------- */
    const crossTrackWarning = R.crossTrackWarning || null;
    if (crossTrackWarning) {
      warnings.push({ level: 'info', text: crossTrackWarning });
    }

    // 汇总成本：只有货币项可加
    const totalCostEur = (N.ets.costEur || 0) + (N.fuelEu.penaltyEur || 0);
    T.add({
      id: 'sum.totalCost', label: '合计成本', value: totalCostEur, unit: 'EUR',
      formula: 'ETS 成本 + FuelEU 罚金（只有货币项可相加）',
      inputs: ['panel.ets', 'panel.fuelEu'], source: '计算',
      note: '三轨的物理量不可相加：tCO2e / gCO2eq/MJ / gCO2/(容量·nm) 是不同量纲',
    });

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({
        level: 'warn',
        text: `轨迹有 ${audit.dangling.length} 处悬空引用：` +
              audit.dangling.map(function (d) { return d.node + '→' + d.missing; }).slice(0, 4).join('，'),
      });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      mode: N.mode,
      year: N.year,
      scopeLabel: N.scopeLabel,
      panels: panels,
      footer: {
        items: footerItems,
        assumptionsEntry: {
          available: !!N.assumptions,
          count: N.assumptions ? N.assumptions.list.length : 0,
          needDisclose: N.assumptions ? N.assumptions.needDisclose.length : 0,
          hint: '点击查看 M1.5 假设披露',
        },
      },
      summary: {
        totalCostEur: Math.round(totalCostEur),
        totalCostDisplay: fmtByUnit(totalCostEur, 'EUR'),
        etsCostEur: N.ets.costEur,
        fuelEuPenaltyEur: N.fuelEu.penaltyEur,
        ciiRating: N.cii.rating,
      },
      crossTrackWarning: crossTrackWarning,
      colorRules: (R.commonFooter && R.commonFooter.colorRules) || null,
      colors: COLOR,
      assumptions: N.assumptions,
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M1] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
