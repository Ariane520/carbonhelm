/**
 * engine/m3.js —— 模块 3 · M3.1 FuelEU 赤字计算
 *
 * 职责：把「这一年的合规缺口是多少」算清楚，并给出履约决策所需的全部输入。
 *
 * 三轨都有缺口，但形态不同：
 *   ETS      配额短缺（tCO2e）→ 市场买配额，无「合规/不合规」之分
 *   FuelEU   强度超标（gCO2eq/MJ）→ 转化为 tVLSFOe 赤字，可用罚金/换燃料/池化
 *   CII      评级 D/E → 纠正计划，不是钱的问题
 *
 * M3.1 聚焦 FuelEU 赤字（按模块定义），但**同时披露** ETS 与 CII 的状态——
 * 因为 M3.2 的「三选一」只解决 FuelEU，ETS 与 CII 要单独处理，不能漏。
 *
 * 规则来源：regParams.fuelEu（罚金单价、连续不合规倍数）、engineRules.compliance
 */
(function () {
  'use strict';

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 连续不合规倍数（规则库 repeatMultiplier 的通式：1 + 0.1 × (n − 1)）
   * ============================================================ */
  function repeatMultiplier(n) {
    const y = Number(n);
    if (!(y >= 1)) return { value: 1, basis: '第 1 期（首次不合规）', n: 1 };
    if (y === 1) return { value: 1, basis: '第 1 期（首次不合规）', n: 1 };
    if (y === 2) return { value: 1.1, basis: '第 2 期（连续不合规）', n: 2 };
    if (y === 3) return { value: 1.2, basis: '第 3 期（连续不合规）', n: 3 };
    return {
      value: r2(1 + 0.1 * (y - 1), 2),
      basis: '第 ' + y + ' 期（连续不合规，按通式 1 + 0.1×(n−1)）',
      n: y,
    };
  }

  /* ============================================================
   * M3.1 FuelEU 赤字计算
   * ============================================================ */
  Core.implement('M3.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 拿到年度结果 ---------- */
    let annual = i.annual || i.result || null;

    // 也允许传 vessel + voyages，内部调 M1.2
    if (!annual && i.vessel) {
      if (!Array.isArray(i.voyages) || !i.voyages.length) {
        return Core.err('M3.1', 'BAD_INPUT',
          '传 vessel 时必须同时给 voyages（构成年度航次清单）', {
            expected: '{ vessel: {...}, voyages: [{routeId, times, fuel, month}], year }',
          });
      }
      annual = Core.run('M1.2', {
        vessel: i.vessel, voyages: i.voyages,
        year: i.year, assumptions: i.assumptions,
      });
      if (!annual.ok) {
        return Core.err('M3.1', 'UPSTREAM_FAILED', 'M1.2 年度汇总失败：' + annual.message);
      }
    }

    if (!annual || !annual.ok) {
      return Core.err('M3.1', 'BAD_INPUT',
        '需要 annual（M1.2 的成功返回），或 vessel + voyages', {
          expected: 'annual: Core.run("M1.2", {...})',
        });
    }

    const d = annual.data;
    if (!d.fuelEuAnnual) {
      return Core.err('M3.1', 'UPSTREAM_FAILED',
        '传入的结果里没有 fuelEuAnnual 段（需要 M1.2 年度汇总，不是 M1.1 单航次）', {
          gotKeys: Object.keys(d),
        });
    }

    const fe = d.fuelEuAnnual;

    // 必需字段校验——上游一改字段名，这里立刻失败，不静默算出半个结果。
    // （教训：m1b 返回 balanceG，此处曾读 complianceBalanceG，
    //   结果赤字有值而余额静默为 null，看数字看不出来。）
    const REQUIRED = ['intensity', 'limit', 'balanceG', 'deficitVlsfoe', 'penaltyEur', 'energyInScope'];
    const missing = REQUIRED.filter(function (k) {
      return !(k in fe);
    });
    if (missing.length) {
      return Core.err('M3.1', 'UPSTREAM_FAILED',
        'fuelEuAnnual 缺必需字段：' + missing.join('、'), {
          gotFields: Object.keys(fe),
          required: REQUIRED,
        });
    }

    const year = d.period ? d.period.year : (i.year || null);

    T.add({
      id: 'in.year', label: '报告期', value: year, unit: '年',
      source: 'M1.2 period.year',
    });
    T.add({
      id: 'in.intensity', label: '实际 GHG 强度', value: fe.intensity, unit: 'gCO2eq/MJ',
      formula: 'Σ WtW ÷ Σ 能量',
      source: 'M1.2 fuelEuAnnual.intensity',
      note: fe.rfnboApplied ? '已应用 RFNBO 奖励因子' : null,
    });
    T.add({
      id: 'in.limit', label: '当年限值', value: fe.limit, unit: 'gCO2eq/MJ',
      formula: '89.3368 × (1 − 收紧比例)',
      source: 'regParams.fuelEu.limits',
      note: fe.limitRange ? ('适用区间 ' + fe.limitRange) : null,
    });

    /* ---------- 2. 赤字与罚金 ---------- */
    const balanceG = fe.balanceG;
    const deficitVlsfoe = fe.deficitVlsfoe != null ? fe.deficitVlsfoe : 0;
    const compliant = balanceG != null ? balanceG >= 0 : null;

    // 连续不合规倍数
    const mult = repeatMultiplier(i.consecutiveYears);
    const basePenalty = fe.penaltyEur != null ? fe.penaltyEur : 0;
    const penaltyWithMult = r2(basePenalty * mult.value, 0);

    T.add({
      id: 'bal.compliance', label: '合规状态', value:
        compliant == null ? '未知' : (compliant ? '合规' : '赤字'), unit: null,
      formula: '合规余额 ' + (balanceG != null ? balanceG.toLocaleString() : '—') + ' gCO2eq',
      source: 'M1.2 fuelEuAnnual.balanceG',
    });

    T.add({
      id: 'bal.deficit', label: '赤字', value: deficitVlsfoe, unit: 'tVLSFOe',
      formula: 'max(0, −余额) ÷ 41e9',
      source: 'M1.2 fuelEuAnnual.deficitVlsfoe',
      note: deficitVlsfoe > 0
        ? '这是履约决策的起点——三种方式都围绕这个数字'
        : '无赤字，本年 FuelEU 合规',
    });

    T.add({
      id: 'pen.base', label: '罚金（单期）', value: basePenalty, unit: 'EUR',
      formula: '赤字 tVLSFOe × 2400',
      source: 'regParams.fuelEu.penaltyPerTonne',
    });

    if (deficitVlsfoe > 0) {
      T.add({
        id: 'pen.mult', label: '连续不合规倍数', value: mult.value, unit: '倍',
        formula: mult.basis,
        source: 'engineRules.compliance.options[penalty].repeatMultiplier',
      });
      T.add({
        id: 'pen.final', label: '罚金（含倍数）', value: penaltyWithMult, unit: 'EUR',
        formula: basePenalty + ' × ' + mult.value,
        source: '计算',
      });
      if (mult.value > 1) {
        warnings.push({
          level: 'warn',
          text: '连续第 ' + mult.n + ' 年不合规，罚金按 ×' + mult.value + ' 计——' +
            '罚金不解决结构性问题，次年赤字可能更大',
        });
      }
    }

    /* ---------- 3. 三轨缺口全景（不能只看 FuelEU）---------- */
    const etsShortT = null;   // ETS 无「缺口」概念，只有应缴量
    const etsCost = d.etsAnnual ? d.etsAnnual.costEur : null;
    const etsApplicableT = d.etsAnnual ? d.etsAnnual.applicableT : null;

    const cii = d.ciiAnnual || null;
    const ciiRating = cii ? cii.rating : null;
    const ciiNeedsPlan = ciiRating === 'D' || ciiRating === 'E';

    T.add({
      id: 'x.ets', label: 'ETS 应缴', value: etsApplicableT, unit: 'tCO2e',
      formula: 'Σ(航次 CO2e × phaseIn × geoShare) × (1 − 冰级)',
      source: 'M1.2 etsAnnual',
      note: 'ETS 是成本项，没有合规/不合规之分——配额可以市场购买，钱到位就合规',
    });
    if (etsCost != null) {
      T.add({
        id: 'x.etsCost', label: 'ETS 成本', value: etsCost, unit: 'EUR',
        formula: '应缴 tCO2e × 碳价',
        source: 'M1.2 etsAnnual.costEur',
      });
    }
    T.add({
      id: 'x.cii', label: 'CII 评级', value: ciiRating || '不可用', unit: null,
      formula: cii ? ('比值 ' + r2(cii.ratio, 3)) : null,
      source: 'M1.2 ciiAnnual',
      note: ciiNeedsPlan
        ? (ciiRating === 'E' ? 'E 级：须在 3 个月内提交纠正计划（不是钱的问题）'
                             : 'D 级：连续三年则触发纠正计划要求')
        : (ciiRating ? '评级正常，无需纠正计划' : (cii ? cii.unavailableReason : null)),
    });

    // 三条轨的问题性质不同，必须分开讲
    const issues = [];
    if (deficitVlsfoe > 0) {
      issues.push({
        track: 'FuelEU', type: 'deficit',
        amount: deficitVlsfoe, unit: 'tVLSFOe',
        cash: penaltyWithMult,
        solvableBy: ['penalty', 'fuelSwitch', 'pooling'],
        note: '三种履约方式针对的就是这一项',
      });
    }
    if (etsCost != null && etsCost > 0) {
      issues.push({
        track: 'ETS', type: 'cost',
        amount: etsApplicableT, unit: 'tCO2e',
        cash: etsCost,
        solvableBy: [],
        note: '只能买配额，无替代路径——但配额价格随市场波动',
      });
    }
    if (ciiNeedsPlan) {
      issues.push({
        track: 'CII', type: 'rating',
        amount: null, unit: null,
        cash: 0,
        solvableBy: [],
        note: ciiRating === 'E'
          ? '须提交纠正计划；连续三年 D 或单年 E 会进重点监控'
          : 'D 级需跟踪前两年评级',
      });
    }

    T.add({
      id: 'issues', label: '待处理事项', value: issues.length, unit: '项',
      formula: issues.map(function (x) { return x.track; }).join(' + ') || '无',
      source: '计算',
      note: issues.length
        ? '三轨性质不同，必须分开处理：FuelEU 可选三种方式，ETS 只能买配额，CII 要走纠正计划'
        : '本年三轨均无问题',
    });

    /* ---------- 4. 履约决策所需的输入（给 M3.2）---------- */
    const fuelInfo = {
      totalFuelT: d.period ? d.period.totalFuelT : null,
      energyMj: fe.energyMj,
      energyInScope: fe.energyInScope,
      currentLimit: fe.limit,
    };

    // 达标所需的最低强度（不含 RFNBO 奖励）
    const targetIntensity = fe.limit;
    const currentIntensity = fe.intensity;
    const gapIntensity = (currentIntensity != null && targetIntensity != null)
      ? r2(currentIntensity - targetIntensity, 3) : null;

    T.add({
      id: 'gap.intensity', label: '强度超标', value: gapIntensity, unit: 'gCO2eq/MJ',
      formula: '实际 ' + r2(currentIntensity, 2) + ' − 限值 ' + r2(targetIntensity, 2),
      source: '计算',
      note: gapIntensity != null && gapIntensity > 0
        ? '要让强度达标，需要把 WtW 排放压低这么多，或换更低强度的燃料'
        : '强度已达标',
    });

    /* ---------- 5. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M3.1 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 6. 返回 ---------- */
    return {
      year: year,
      compliant: compliant,
      // FuelEU 核心（M3.2 的直接输入）
      fuelEu: {
        intensity: fe.intensity,
        intensityAfterRwd: fe.intensityAfterRwd != null ? fe.intensityAfterRwd : null,
        limit: fe.limit,
        limitRange: fe.limitRange || null,
        gapIntensity: gapIntensity,
        energyMj: fe.energyMj,
        energyInScope: fe.energyInScope,
        balanceG: balanceG,
        compliant: compliant,
        deficitVlsfoe: deficitVlsfoe,
        penaltyBaseEur: basePenalty,
        consecutiveYears: mult.n,
        repeatMultiplier: mult.value,
        repeatBasis: mult.basis,
        penaltyEur: penaltyWithMult,
        rfnboApplied: !!fe.rfnboApplied,
      },
      // 三轨缺口全景
      tracks: {
        ets: {
          applicableT: etsApplicableT,
          costEur: etsCost,
          phaseIn: d.etsAnnual ? d.etsAnnual.phaseIn : null,
          iceClassReduction: d.etsAnnual ? d.etsAnnual.iceClassReduction : null,
        },
        fuelEu: {
          deficitVlsfoe: deficitVlsfoe,
          penaltyEur: penaltyWithMult,
        },
        cii: {
          rating: ciiRating,
          ratio: cii ? cii.ratio : null,
          needsCorrectionPlan: ciiNeedsPlan,
          unavailableReason: cii ? cii.unavailableReason : null,
        },
      },
      issues: issues,
      decisionInputs: {
        deficitVlsfoe: deficitVlsfoe,
        penaltyEur: penaltyWithMult,
        gapIntensity: gapIntensity,
        totalFuelT: fuelInfo.totalFuelT,
        currentFuel: (d.legs && d.legs[0]) ? d.legs[0].fuelId : null,
        year: year,
      },
      formatted: {
        headline: deficitVlsfoe > 0
          ? 'FuelEU 赤字 ' + r2(deficitVlsfoe, 3) + ' tVLSFOe，罚金 €' +
            Number(penaltyWithMult).toLocaleString() +
            (mult.value > 1 ? '（连续第 ' + mult.n + ' 年，×' + mult.value + '）' : '')
          : 'FuelEU 合规，无需履约动作',
        rows: [
          { label: '实际 GHG 强度', value: r2(fe.intensity, 2), unit: 'gCO2eq/MJ' },
          { label: '当年限值', value: r2(fe.limit, 2), unit: 'gCO2eq/MJ' },
          { label: '强度缺口', value: gapIntensity, unit: 'gCO2eq/MJ' },
          { label: '合规余额', value: balanceG, unit: 'gCO2eq' },
          { label: '赤字', value: r2(deficitVlsfoe, 3), unit: 'tVLSFOe' },
          { label: '罚金（单期）', value: basePenalty, unit: 'EUR' },
          { label: '连续倍数', value: mult.value, unit: '倍' },
          { label: '罚金（实缴）', value: penaltyWithMult, unit: 'EUR' },
        ],
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M3] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
