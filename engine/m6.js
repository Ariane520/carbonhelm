/**
 * engine/m6.js —— 模块 6 · 船队
 *
 *   M6.1 船队汇总 —— 多船各算各的账，再聚合成船队视角
 *   M6.2 船队池化 —— 在整队范围内找最优成池组合，并给出最小覆盖集
 *
 * ============================================================
 * 为什么单独开一个模块，而不是让 UI 循环调用 M1.2
 * ============================================================
 *
 * 1. 聚合口径是业务判断，必须可追溯。
 *    「船队强度按能量加权」「赤字汇总时盈余船不抵减」这两条，
 *    如果写在 UI 里，就变成了一段没人能审计的循环。
 *
 * 2. 单船失败要隔离。
 *    20 条船里有一条数据错，不该让整张船队报表作废，
 *    但用户必须看到「哪条船没算出来、为什么」。
 *
 * 3. 池化要在全队范围求最优组合，不是逐船看。
 *
 * ============================================================
 * 口径（全部来自 engineRules.fleet，不在这里硬编码）
 * ============================================================
 *
 *   船队强度 = Σ(WtW gCO2eq) ÷ Σ(能量 MJ)   —— 能量加权，不是算术平均
 *   赤字汇总 = Σ 各船正赤字                 —— 盈余船不参与抵减
 *   抵减是池化（M6.2）的事，两件事不能混
 */
(function () {
  'use strict';

  /** 取规则块；缺失时降级但不崩 */
  function FR() {
    return (DATA.engineRules && DATA.engineRules.fleet) || {};
  }

  function r2(v, d) {
    if (v == null || Number.isNaN(v)) return null;
    const p = Math.pow(10, d == null ? 3 : d);
    return Math.round(Number(v) * p) / p;
  }

  /**
   * gCO2eq → tVLSFOe 的换算分母。
   *
   * 法规 Reg. (EU) 2023/1805 Annex IV Part B：
   *   tVLSFOe = |CB| ÷ (GHGIE_actual × 41,000)
   * 分母里的 intensity 是该船自己的强度 —— 它把 gCO2eq 折算成
   * 「多少吨该船燃料的排放」。energyPerTonneVlsfo 已是 MJ/t，不能再乘 1000。
   *
   * 与 calc.js / m1b.js / m3b.js / m3c.js 同一口径。
   */
  function gPerTonneFuel(intensity) {
    const mjPerTonne = DATA.regParams.fuelEu.penalty.energyPerTonneVlsfo || 41000;
    const i = (intensity != null && intensity > 0)
      ? intensity : (DATA.regParams.fuelEu.baseline.value || 91.16);
    return i * mjPerTonne;
  }

  /* ============================================================
   * M6.1 船队汇总
   * ============================================================ */
  Core.implement('M6.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    const fleet = i.fleet;
    if (!fleet || !Array.isArray(fleet.ships) || !fleet.ships.length) {
      return Core.err('M6.1', 'BAD_INPUT', '缺 fleet.ships（至少 1 艘船）');
    }

    const rules = FR();
    const maxShips = (rules.constraints && rules.constraints.maxShips) || 50;
    if (fleet.ships.length > maxShips) {
      return Core.err('M6.1', 'BAD_INPUT',
        '船队最多 ' + maxShips + ' 艘，收到 ' + fleet.ships.length + ' 艘');
    }

    // 统一报告年：优先取 inputs.year，其次船队，再其次各船自己的
    const yearOf = sh => (sh && sh.year != null ? Number(sh.year)
      : (i.year != null ? Number(i.year)
        : (fleet.year != null ? Number(fleet.year) : new Date().getFullYear())));

    T.add({
      id: 'in.fleet', label: '船队', value: fleet.name || '(未命名)',
      unit: null, source: 'inputs.fleet.name',
    });
    T.add({
      id: 'in.shipCount', label: '船舶数', value: fleet.ships.length,
      unit: '艘', source: 'inputs.fleet.ships.length',
      formula: '最多 ' + maxShips + ' 艘（engineRules.fleet.constraints）',
    });

    /* ---------- 1. 逐船算 ---------- */
    const ships = [];

    fleet.ships.forEach(function (sh, idx) {
      const sid = sh.id || ('S' + (idx + 1));
      const sname = sh.name || ('船 ' + (idx + 1));
      const yr = yearOf(sh);

      const voyages = Array.isArray(sh.voyages) ? sh.voyages : [];
      if (!voyages.length) {
        ships.push({
          id: sid, name: sname, ok: false,
          error: 'NO_VOYAGE', errorText: '没有航次',
          year: yr,
        });
        warnings.push({
          level: 'warn',
          text: '「' + sname + '」没有配置航次，已跳过',
        });
        return;
      }

      let r;
      try {
        r = Core.run('M1.2', {
          vessel: {
            category: sh.category || sh.vessel && sh.vessel.category,
            size: sh.size != null ? sh.size : (sh.vessel && sh.vessel.size),
            buildYear: sh.buildYear != null ? sh.buildYear : (sh.vessel && sh.vessel.buildYear),
          },
          voyages: voyages,
          year: yr,
          iceClass: !!sh.iceClass,
          isRfnbo: !!sh.isRfnbo,
          berthEnergyMj: Number(sh.berthEnergyMj) || 0,
        });
      } catch (e) {
        r = { ok: false, code: 'THROWN', message: e.message };
      }

      if (!r || !r.ok) {
        const code = (r && r.code) || 'FAIL';
        const msg = (r && r.message) || '未知错误';
        ships.push({
          id: sid, name: sname, ok: false,
          error: code, errorText: msg, year: yr,
        });
        warnings.push({
          level: 'warn',
          text: '「' + sname + '」计算失败（' + code + '）：' + msg + '，已从汇总中排除',
        });
        return;
      }

      const A = r.data;
      const ets = A.etsAnnual || {};
      const fe = A.fuelEuAnnual || {};
      const cii = A.ciiAnnual || {};

      // 年油耗与距离：从 legs 累加（legs 里每项已含 times）
      let fuelT = 0, distNm = 0;
      (A.legs || []).forEach(function (lg) {
        if (!lg || lg.ok === false) return;
        const t = Number(lg.times) || 1;
        fuelT += (Number(lg.fuelT) || 0) * t;
        distNm += (Number(lg.distanceNm) || 0) * t;
      });

      ships.push({
        id: sid, name: sname, ok: true,
        year: yr,
        note: sh.note || null,
        vessel: {
          category: (A.vessel && A.vessel.category) || sh.category || null,
          size: (A.vessel && A.vessel.size) || sh.size || null,
          sizeBasis: (A.vessel && A.vessel.sizeBasis) || null,
          buildYear: (A.vessel && A.vessel.buildYear) || sh.buildYear || null,
        },
        voyageCount: (A.legs || []).filter(function (x) { return x && x.ok !== false; }).length,
        fuelT: r2(fuelT, 3),
        distanceNm: r2(distNm, 0),
        ets: {
          applicableT: r2(ets.applicableT, 3),
          costEur: r2(ets.costEur, 0),
          phaseIn: ets.phaseIn,
        },
        fuelEu: {
          intensity: r2(fe.intensity, 2),
          gPerTonneFuel: fe.intensity != null ? r2(gPerTonneFuel(fe.intensity), 0) : null,
          limit: r2(fe.limit, 4),
          energyMj: r2(fe.energyMj, 0),
          wtwCo2eT: r2(fe.wtwCo2eT, 3),
          energyInScope: r2(fe.energyInScope, 0),
          balanceG: r2(fe.balanceG, 0),
          balanceT: fe.balanceG != null
            ? r2(Number(fe.balanceG) / gPerTonneFuel(fe.intensity), 3) : null,
          deficitVlsfoe: r2(fe.deficitVlsfoe, 3),
          penaltyEur: r2(fe.penaltyEur, 0),
          compliant: fe.compliant === true,
        },
        cii: {
          ratio: r2(cii.ratio, 4),
          rating: cii.rating || null,
          attainedCii: r2(cii.attainedCii, 4),
          requiredCii: r2(cii.requiredCii, 4),
        },
        costTotal: r2((Number(ets.costEur) || 0) + (Number(fe.penaltyEur) || 0), 0),
      });
    });

    const okShips = ships.filter(function (x) { return x.ok; });
    const failedShips = ships.filter(function (x) { return !x.ok; });

    if (!okShips.length) {
      return Core.err('M6.1', 'UPSTREAM_FAILED',
        '所有船舶都计算失败，无法汇总船队',
        { ships: ships });
    }

    /* ---------- 2. 聚合 ---------- */
    let aEtsT = 0, aEtsCost = 0;
    let aFeDeficit = 0, aFePenalty = 0;
    let aEnergyMj = 0, aWtwT = 0;
    let aFuelT = 0, aDistNm = 0;
    let aSurplusT = 0, aDeficitT = 0;
    let nSurplus = 0, nDeficit = 0;

    okShips.forEach(function (s) {
      aEtsT += Number(s.ets.applicableT) || 0;
      aEtsCost += Number(s.ets.costEur) || 0;
      aFeDeficit += Number(s.fuelEu.deficitVlsfoe) || 0;
      aFePenalty += Number(s.fuelEu.penaltyEur) || 0;
      aEnergyMj += Number(s.fuelEu.energyMj) || 0;
      aWtwT += Number(s.fuelEu.wtwCo2eT) || 0;
      aFuelT += Number(s.fuelT) || 0;
      aDistNm += Number(s.distanceNm) || 0;

      const bT = Number(s.fuelEu.balanceT) || 0;
      if (bT > 0) { aSurplusT += bT; nSurplus++; }
      else if (bT < 0) { aDeficitT += -bT; nDeficit++; }
    });

    // 船队强度：能量加权（不是各船强度求平均）
    const fleetIntensity = aEnergyMj > 0 ? (aWtwT * 1e6) / aEnergyMj : null;

    // 限值：各船同年时相同，取第一个成功船的
    const fleetLimit = okShips[0].fuelEu.limit;

    T.add({
      id: 'agg.ets', label: '船队 ETS 应缴配额', value: r2(aEtsT, 3), unit: 'tCO2e',
      formula: 'Σ 各船应缴配额（各船已含纳入比例与地理份额）',
      source: 'Σ ships[].ets.applicableT',
      inputs: ['agg ship count=' + okShips.length],
    });
    T.add({
      id: 'agg.etsCost', label: '船队 ETS 成本', value: r2(aEtsCost, 0), unit: 'EUR',
      formula: 'Σ 各船成本', source: 'Σ ships[].ets.costEur',
    });
    T.add({
      id: 'agg.feIntensity', label: '船队 FuelEU 强度',
      value: fleetIntensity != null ? r2(fleetIntensity, 2) : null,
      unit: 'gCO2eq/MJ',
      formula: 'Σ(WtW gCO2eq) ÷ Σ(能量 MJ)',
      note: '能量加权。若改用各船强度的算术平均，小船低强度会把大船高强度的账拉平',
      source: 'engineRules.fleet.aggregation.fleetIntensity',
      inputs: ['Σ wtw=' + r2(aWtwT, 3) + ' t', 'Σ energy=' + r2(aEnergyMj, 0) + ' MJ'],
    });
    T.add({
      id: 'agg.feDeficit', label: '船队 FuelEU 赤字', value: r2(aFeDeficit, 3),
      unit: 'tVLSFOe',
      formula: 'Σ 各船正赤字；盈余船不参与抵减',
      note: '抵减属池化（M6.2），不属汇总。混在一起会让人误以为账面已平',
      source: 'engineRules.fleet.aggregation.fuelEuDeficitVlsfoe',
    });
    T.add({
      id: 'agg.fePenalty', label: '船队罚金', value: r2(aFePenalty, 0), unit: 'EUR',
      formula: 'Σ 各船罚金', source: 'Σ ships[].fuelEu.penaltyEur',
    });

    /* ---------- 3. CII 评级分布 ---------- */
    const dist = { A: 0, B: 0, C: 0, D: 0, E: 0, unknown: 0 };
    const needPlan = [];
    okShips.forEach(function (s) {
      const g = s.cii.rating;
      if (g && dist[g] != null) {
        dist[g]++;
        if (g === 'D' || g === 'E') {
          needPlan.push({ id: s.id, name: s.name, rating: g, ratio: s.cii.ratio });
        }
      } else {
        dist.unknown++;
      }
    });

    /* ---------- 4. 池化可行性（只给可行性，不给分配） ---------- */
    const netT = aSurplusT - aDeficitT;
    const minShips = (rules.constraints && rules.constraints.minShips) || 2;
    const poolable = okShips.length >= minShips && netT >= 0;

    const pool = {
      poolable: poolable,
      minShips: minShips,
      shipCount: okShips.length,
      surplusT: r2(aSurplusT, 3),
      deficitT: r2(aDeficitT, 3),
      netT: r2(netT, 3),
      surplusShips: nSurplus,
      deficitShips: nDeficit,
      reasoning: !poolable
        ? (okShips.length < minShips
          ? '船舶数不足 ' + minShips + ' 艘，不能成池'
          : '全队净余额为负（缺 ' + r2(-netT, 3) + ' tVLSFOe），不足以覆盖全部赤字')
        : '净余额 ' + r2(netT, 3) + ' tVLSFOe，可覆盖全部赤字',
      note: '这里只判可行性。具体怎么分配、按什么价成交，属商业谈判，见 M6.2 与 engineRules.poolingOptimization',
    };

    /* ---------- 5. 问题清单 ---------- */
    const issues = [];

    needPlan.forEach(function (x) {
      issues.push({
        scope: 'CII', shipId: x.id, shipName: x.name,
        type: 'CII 评级 ' + x.rating,
        amount: x.ratio, unit: '比值',
        cash: null,
        action: '评级公布后 3 个月内提交纠正计划（MARPOL Annex VI Reg.28）',
      });
    });

    okShips.forEach(function (s) {
      if (!s.fuelEu.compliant && Number(s.fuelEu.deficitVlsfoe) > 0) {
        issues.push({
          scope: 'FuelEU', shipId: s.id, shipName: s.name,
          type: 'FuelEU 赤字',
          amount: s.fuelEu.deficitVlsfoe, unit: 'tVLSFOe',
          cash: s.fuelEu.penaltyEur,
          action: '交罚金 / 换燃料 / 池化三选一',
        });
      }
    });

    okShips.forEach(function (s) {
      if (Number(s.ets.costEur) > 0) {
        issues.push({
          scope: 'ETS', shipId: s.id, shipName: s.name,
          type: 'EU ETS 应缴配额',
          amount: s.ets.applicableT, unit: 'tCO2e',
          cash: s.ets.costEur,
          action: '按时上缴配额，可在市场购买',
        });
      }
    });

    /* ---------- 6. 数据质量提示 ---------- */
    if (failedShips.length) {
      warnings.push({
        level: 'warn',
        text: failedShips.length + ' 艘船未能计算：' +
          failedShips.map(function (x) { return x.name + '（' + x.error + '）'; }).join('、') +
          '。下面的汇总是按 ' + okShips.length + ' 艘算的',
      });
    }
    if (dist.unknown > 0) {
      warnings.push({
        level: 'info',
        text: dist.unknown + ' 艘船算不出 CII（缺容量基准或航行距离），评级分布里记为 unknown',
      });
    }

    return {
      fleet: {
        id: fleet.id || null,
        name: fleet.name || '(未命名船队)',
        owner: fleet.owner || null,
        note: fleet.note || null,
      },
      year: i.year != null ? Number(i.year) : (fleet.year != null ? Number(fleet.year) : null),
      shipCount: okShips.length,
      shipCountTotal: ships.length,
      ships: ships,
      totals: {
        etsApplicableT: r2(aEtsT, 3),
        etsCostEur: r2(aEtsCost, 0),
        fuelEuDeficitVlsfoe: r2(aFeDeficit, 3),
        fuelEuPenaltyEur: r2(aFePenalty, 0),
        costTotalEur: r2(aEtsCost + aFePenalty, 0),
        fuelT: r2(aFuelT, 3),
        distanceNm: r2(aDistNm, 0),
        energyMj: r2(aEnergyMj, 0),
        wtwCo2eT: r2(aWtwT, 3),
      },
      intensity: {
        fleet: fleetIntensity != null ? r2(fleetIntensity, 2) : null,
        limit: fleetLimit,
        gap: (fleetIntensity != null && fleetLimit != null)
          ? r2(fleetIntensity - fleetLimit, 3) : null,
        basis: '能量加权',
      },
      ciiDistribution: dist,
      ciiNeedsPlan: needPlan,
      pool: pool,
      issues: issues,
      aggregationNote: '船队强度按能量加权；赤字汇总时盈余船不抵减——抵减是池化的动作',
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  /* ============================================================
   * M6.2 船队池化
   * ============================================================ */
  Core.implement('M6.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    // 入参既可以是 M6.1 的结果，也可以直接给 ships
    let summary = i.summary || null;
    if (!summary && i.fleet) {
      const r = Core.run('M6.1', { fleet: i.fleet, year: i.year });
      if (!r || !r.ok) return r;
      summary = r.data;
    }
    if (!summary || !Array.isArray(summary.ships)) {
      return Core.err('M6.2', 'BAD_INPUT', '缺 summary（M6.1 输出）或 fleet');
    }

    const okShips = summary.ships.filter(function (x) { return x.ok; });
    if (!okShips.length) {
      return Core.err('M6.2', 'UPSTREAM_FAILED', '没有可参与池化的船');
    }

    const rules = FR();
    const minShips = (rules.constraints && rules.constraints.minShips) || 2;

    T.add({
      id: 'in.pool.ships', label: '参与评估船舶', value: okShips.length, unit: '艘',
      source: 'summary.ships（ok=true）',
      formula: '成池最少 ' + minShips + ' 艘',
    });

    /* ---------- 1. 每船余额 ---------- */
    const rows = okShips.map(function (s) {
      const bT = Number(s.fuelEu.balanceT) || 0;
      return {
        id: s.id,
        name: s.name,
        balanceT: r2(bT, 3),
        status: bT > 0 ? 'surplus' : bT < 0 ? 'deficit' : 'neutral',
        penaltyEur: Number(s.fuelEu.penaltyEur) || 0,
        ciiRating: s.cii.rating,
      };
    });

    const surplusRows = rows.filter(function (x) { return x.status === 'surplus'; })
      .sort(function (a, b) { return b.balanceT - a.balanceT; });
    const deficitRows = rows.filter(function (x) { return x.status === 'deficit'; })
      .sort(function (a, b) { return a.balanceT - b.balanceT; });

    const totalSurplus = surplusRows.reduce(function (a, x) { return a + x.balanceT; }, 0);
    const totalDeficit = deficitRows.reduce(function (a, x) { return a - x.balanceT; }, 0);
    const netT = totalSurplus - totalDeficit;

    T.add({
      id: 'pool.surplus', label: '盈余合计', value: r2(totalSurplus, 3), unit: 'tVLSFOe',
      source: 'Σ max(0, balanceT)',
      formula: '盈余船 ' + surplusRows.length + ' 艘',
    });
    T.add({
      id: 'pool.deficit', label: '赤字合计', value: r2(totalDeficit, 3), unit: 'tVLSFOe',
      source: 'Σ max(0, -balanceT)',
      formula: '赤字船 ' + deficitRows.length + ' 艘',
    });

    const poolable = rows.length >= minShips && netT >= 0;

    /* ---------- 2. 全池分配（按比例吸收） ---------- */
    // 分配规则：盈余按各自盈余量占比让出，赤字按各自缺口占比吸收。
    // 这是"按量分摊"，不是最优价——成交价属商业谈判，见 allocationNote。
    const allocation = {
      rows: [],
      sumBeforeG: 0,
      sumAfterG: 0,
      conservation: false,
      absorbedT: 0,
      coverage: 'none',
      coverageNote: null,
    };

    if (poolable && totalDeficit > 0) {
      const absorbRatio = Math.min(1, totalSurplus / totalDeficit);

      rows.forEach(function (x) {
        let after = x.balanceT;
        if (x.status === 'deficit') {
          const absorbed = -x.balanceT * absorbRatio;
          after = x.balanceT + absorbed;
        } else if (x.status === 'surplus' && totalSurplus > 0) {
          const given = x.balanceT * (totalDeficit / totalSurplus) * absorbRatio;
          after = x.balanceT - given;
        }
        allocation.rows.push({
          id: x.id, name: x.name,
          before: x.balanceT,
          after: r2(after, 3),
          delta: r2(after - x.balanceT, 3),
          role: x.status === 'surplus' ? '让出' : x.status === 'deficit' ? '吸收' : '不变',
        });
        allocation.sumBeforeG += x.balanceT;
        allocation.sumAfterG += after;
      });

      allocation.sumBeforeG = r2(allocation.sumBeforeG, 3);
      allocation.sumAfterG = r2(allocation.sumAfterG, 3);
      allocation.conservation =
        Math.abs(allocation.sumBeforeG - allocation.sumAfterG) < 0.01;
      allocation.absorbedT = r2(totalDeficit * absorbRatio, 3);
      allocation.coverage = absorbRatio >= 0.9999 ? 'full' : 'partial';
      allocation.coverageNote = absorbRatio >= 0.9999
        ? '全部赤字的 ' + r2(totalDeficit, 3) + ' tVLSFOe 都被盈余覆盖'
        : '只能覆盖 ' + r2(absorbRatio * 100, 1) + '% 的赤字，剩余 ' +
          r2(totalDeficit - totalDeficit * absorbRatio, 3) + ' tVLSFOe 无解';
    } else if (poolable) {
      // 全队无赤字
      rows.forEach(function (x) {
        allocation.rows.push({
          id: x.id, name: x.name, before: x.balanceT, after: x.balanceT,
          delta: 0, role: '不变',
        });
        allocation.sumBeforeG += x.balanceT;
        allocation.sumAfterG += x.balanceT;
      });
      allocation.sumBeforeG = r2(allocation.sumBeforeG, 3);
      allocation.sumAfterG = r2(allocation.sumAfterG, 3);
      allocation.conservation = true;
      allocation.coverage = 'no-need';
      allocation.coverageNote = '全队没有赤字，无需池化';
    }

    /* ---------- 3. 约束检查（沿用 poolingOptimization C1/C2/C3） ---------- */
    const PO = (DATA.engineRules && DATA.engineRules.poolingOptimization) || {};
    const constraints = { checks: [], allPass: true };

    if (allocation.rows.length) {
      // C1 合计 ≥ 0
      const c1 = allocation.sumAfterG >= -1e-6;
      constraints.checks.push({
        id: 'C1', pass: c1,
        label: '池合计 ≥ 0',
        note: '分配后合计 ' + allocation.sumAfterG + ' tVLSFOe',
      });

      // C2 赤字船分配后不得更差
      const c2Bad = allocation.rows.filter(function (x) {
        const before = rows.find(function (y) { return y.id === x.id; });
        return before && before.status === 'deficit' && x.after < before.balanceT - 1e-6;
      });
      constraints.checks.push({
        id: 'C2', pass: c2Bad.length === 0,
        label: '赤字船分配后不得更差',
        note: c2Bad.length ? (c2Bad.length + ' 艘变差') : '全部满足',
      });

      // C3 盈余船不得变赤字
      const c3Bad = allocation.rows.filter(function (x) {
        const before = rows.find(function (y) { return y.id === x.id; });
        return before && before.status === 'surplus' && x.after < -1e-6;
      });
      constraints.checks.push({
        id: 'C3', pass: c3Bad.length === 0,
        label: '盈余船不得变赤字',
        note: c3Bad.length ? (c3Bad.length + ' 艘变赤字') : '全部满足',
      });

      constraints.allPass = constraints.checks.every(function (x) { return x.pass; });
    }

    /* ---------- 4. 最小覆盖集：让全部赤字合规所需的最少盈余船 ---------- */
    let minimalCover = null;
    if (deficitRows.length && surplusRows.length) {
      const picked = [];
      let covered = 0;
      for (let k = 0; k < surplusRows.length; k++) {
        picked.push(surplusRows[k]);
        covered += surplusRows[k].balanceT;
        if (covered >= totalDeficit) break;
      }
      minimalCover = {
        target: '全部 ' + deficitRows.length + ' 艘赤字船',
        targetDeficitT: r2(totalDeficit, 3),
        ships: picked.map(function (x) {
          return { id: x.id, name: x.name, surplusT: x.balanceT, ciiRating: x.ciiRating };
        }),
        covered: r2(covered, 3),
        usedT: r2(Math.min(covered, totalDeficit), 3),
        sufficient: covered >= totalDeficit,
        note: '按盈余从大到小取，取到刚好覆盖全部赤字为止。' +
          (covered >= totalDeficit
            ? '这 ' + picked.length + ' 艘就够，不必全队入池'
            : '即使全队盈余加起来也不够覆盖'),
      };
    }

    /* ---------- 5. 经济性 ---------- */
    const soloPenalty = deficitRows.reduce(function (a, x) { return a + x.penaltyEur; }, 0);
    // 成池后：未覆盖部分仍要缴罚金。
    // 未覆盖量以 gCO2eq 计（同质），再逐船用各自强度折成吨与罚金 ——
    // 不能把各船吨数加起来乘一个单价，那等于假设所有船强度相同。
    const rate = DATA.regParams.fuelEu.penalty.rateEurPerTonneVlsfoe || 2400;
    const totalDeficitG = deficitRows.reduce(function (a, x) {
      return a + Math.abs(Number(x.balanceT) || 0) *
        gPerTonneFuel(okShips.find(function (y) { return y.id === x.id; })
          ? okShips.find(function (y) { return y.id === x.id; }).fuelEu.intensity
          : null);
    }, 0);
    const absorbG = poolable ? Math.min(totalSurplus * 1e9, totalDeficitG) : 0;
    // 按覆盖比例，各船剩余赤字
    const coveredRatio = totalDeficitG > 0
      ? Math.min(1, (totalSurplus / (totalDeficit || 1))) : 0;
    let poolPenalty = 0;
    let uncoveredT = 0;
    deficitRows.forEach(function (x) {
      const ship = okShips.find(function (y) { return y.id === x.id; });
      const gPer = gPerTonneFuel(ship ? ship.fuelEu.intensity : null);
      const remainG = Math.abs(x.balanceT || 0) * gPer * (1 - coveredRatio);
      poolPenalty += remainG / gPer * rate;
      uncoveredT += remainG / gPer;
    });

    const economics = {
      soloPenaltyEur: r2(soloPenalty, 0),
      poolPenaltyEur: r2(poolPenalty, 0),
      savingsEur: r2(soloPenalty - poolPenalty, 0),
      savingsPct: soloPenalty > 0
        ? r2((soloPenalty - poolPenalty) / soloPenalty * 100, 1) : null,
      uncoveredT: r2(uncoveredT, 3),
      note: soloPenalty > 0
        ? '成池把 ' + r2(Math.min(totalSurplus, totalDeficit), 3) +
          ' tVLSFOe 的赤字用盈余抵掉，这部分不再产生罚金'
        : '全队没有赤字，不涉及罚金',
    };

    /* ---------- 6. 每艘赤字船的替代路径 ---------- */
    // 池化不是唯一出路。逐船列出三条路的量级，供人自己判断。
    const perShipOptions = deficitRows.map(function (x) {
      const d = -x.balanceT;
      return {
        id: x.id,
        name: x.name,
        deficitT: r2(d, 3),
        penaltyEur: r2(x.penaltyEur, 0),
        options: [
          {
            id: 'penalty', label: '交罚金',
            costEur: r2(d * rate, 0),
            note: '当年了结，不解决结构性问题',
          },
          {
            id: 'pooling', label: '池化',
            costEur: r2(d * rate, 0),
            note: '单价由谈判决定；' + rate + ' EUR/t 是罚金线，谈到这以下才划算',
          },
          {
            id: 'fuelSwitch', label: '换燃料',
            costEur: null,
            note: '唯一结构性解法，需 retrofitCapex 与燃料报价才能算',
          },
        ],
      };
    });

    /* ---------- 7. 提示 ---------- */
    if (!poolable) {
      warnings.push({
        level: 'warn',
        text: rows.length < minShips
          ? '船舶数不足 ' + minShips + ' 艘，不能成池'
          : '全队净余额为负（缺 ' + r2(-netT, 3) + ' tVLSFOe），池化无法覆盖全部赤字',
      });
    }
    if (minimalCover && !minimalCover.sufficient) {
      warnings.push({
        level: 'warn',
        text: '即使全队盈余加起来也只够覆盖 ' +
          r2(Math.min(totalSurplus, totalDeficit) / (totalDeficit || 1) * 100, 1) +
          '% 的赤字，缺口需靠换燃料或市场购入',
      });
    }

    return {
      fleet: summary.fleet,
      shipCount: rows.length,
      minShips: minShips,
      ships: rows,
      totals: {
        surplusT: r2(totalSurplus, 3),
        deficitT: r2(totalDeficit, 3),
        netT: r2(netT, 3),
        surplusShips: surplusRows.length,
        deficitShips: deficitRows.length,
        neutralShips: rows.length - surplusRows.length - deficitRows.length,
      },
      poolable: poolable,
      recommendedPool: poolable ? {
        ships: rows.map(function (x) { return { id: x.id, name: x.name, status: x.status }; }),
        allocation: allocation,
        constraints: constraints,
      } : null,
      minimalCover: minimalCover,
      economics: economics,
      perShipOptions: perShipOptions,
      allocationNote: '分配按「盈余按各自量占比让出、赤字按各自缺口占比吸收」，' +
        '这叫按量分摊，不是按价成交。真实池化的补偿单价、结算货币、违约条款属商业谈判，' +
        '法规不管，系统也不替你定价。',
      mathNote: 'balanceT = balanceG ÷ (intensity × 41,000)，' +
        '与 M1.2、M3.1、M3.3、calc.js 同一换算口径（法规 Annex IV Part B）',
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  /* ============================================================
   * M6.3 船队汇总报告
   *
   * 输出结构与 M4.1 一致（document.title / subtitle / html / sections），
   * 这样 M4.3 导出中心不用改一行就能吃船队报告。
   *
   * 只组织内容，不碰排版：版面由 src/print.css 负责，
   * 分页由 engine/paginate.js 负责。
   * ============================================================ */
  Core.implement('M6.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    let summary = i.summary || null;
    if (!summary && i.fleet) {
      const r = Core.run('M6.1', { fleet: i.fleet, year: i.year });
      if (!r || !r.ok) return r;
      summary = r.data;
    }
    if (!summary || !Array.isArray(summary.ships)) {
      return Core.err('M6.3', 'BAD_INPUT', '缺 summary（M6.1 输出）或 fleet');
    }

    // 池化：可选，失败不阻塞报告
    let pool = i.pool || null;
    if (!pool) {
      try {
        const rp = Core.run('M6.2', { summary: summary });
        if (rp && rp.ok) pool = rp.data;
      } catch (e) { /* 池化失败就跳过这一章 */ }
    }

    const esc = s => (typeof Formula !== 'undefined' && Formula.esc)
      ? Formula.esc(s == null ? '' : String(s))
      : String(s == null ? '' : s);
    const num = (v, d) => (v == null || Number.isNaN(v)) ? '—' : Number(v).toFixed(d == null ? 2 : d);

    const f = summary.fleet || {};
    const t = summary.totals || {};
    const it = summary.intensity || {};

    T.add({
      id: 'in.fleet', label: '报告船队', value: f.name || '(未命名)',
      unit: null, source: 'inputs.summary.fleet.name',
    });

    const title = '碳舵 CarbonHelm · 船队合规报告';
    const subtitle = (f.name || '未命名船队') +
      (f.owner ? '　｜　' + f.owner : '') +
      '　｜　' + (summary.shipCount || 0) + ' 艘' +
      '　｜　' + (summary.year != null ? summary.year + ' 年度' : '');

    const sections = [];

    /* ---------- 一、摘要 ---------- */
    sections.push({
      id: 'summary', title: '一、摘要',
      html:
        '<h1>' + esc(title) + '</h1>' +
        '<div class="doc-sub">' + esc(subtitle) + '</div>' +
        '<h2>1.1 关键数字</h2>' +
        '<div class="kpi">' +
        kpi('总合规成本', num(t.costTotalEur, 0), 'EUR') +
        kpi('ETS 应缴配额', num(t.etsApplicableT, 1), 'tCO2e') +
        kpi('FuelEU 赤字', num(t.fuelEuDeficitVlsfoe, 2), 'tVLSFOe') +
        kpi('船队强度', num(it.fleet, 2), 'gCO2eq/MJ') +
        '</div>' +
        '<p>本报告覆盖 <b>' + (summary.shipCount || 0) + '</b> 艘船' +
        (summary.shipCountTotal && summary.shipCountTotal > summary.shipCount
          ? '（另 ' + (summary.shipCountTotal - summary.shipCount) + ' 艘因数据问题未计入）'
          : '') + '。' +
        '总合规成本为 EU ETS 配额成本与 FuelEU 罚金之和，不含内部管理成本。</p>' +
        callout(
          '船队强度按能量加权：Σ(WtW gCO2eq) ÷ Σ(能量 MJ)，不是各船强度的算术平均。' +
          '这个口径下，一艘小船的低强度不会把一艘大船的高强度"平均掉"。',
          false) +
        callout(
          '赤字汇总是各船正赤字之和，<b>盈余船不参与抵减</b>。' +
          '抵减是池化（第四章）的动作——汇总时就把盈余算进去，会让人误以为账面已平。',
          false),
    });

    /* ---------- 二、三轨汇总 ---------- */
    sections.push({
      id: 'tracks', title: '二、三轨汇总',
      html:
        '<h2>二、三轨汇总</h2>' +
        '<h2>2.1 EU ETS</h2>' +
        '<table class="tbl"><thead><tr><th>项目</th><th class="num">数值</th><th>单位</th></tr></thead><tbody>' +
        row3('应缴配额', num(t.etsApplicableT, 1), 'tCO2e') +
        row3('配额成本', num(t.etsCostEur, 0), 'EUR') +
        '</tbody></table>' +
        '<p class="doc-foot-note">口径：各船应缴配额之和。每船已含年度纳入比例与欧盟航段份额，' +
        '直接相加即可，不需要再乘。</p>' +

        '<h2>2.2 FuelEU Maritime</h2>' +
        '<table class="tbl"><thead><tr><th>项目</th><th class="num">数值</th><th>单位</th></tr></thead><tbody>' +
        row3('船队 GHG 强度（能量加权）', num(it.fleet, 2), 'gCO2eq/MJ') +
        row3('当年限值', num(it.limit, 4), 'gCO2eq/MJ') +
        row3('缺口', (it.gap == null ? '—' : (it.gap > 0 ? '+' : '') + num(it.gap, 3)), 'gCO2eq/MJ') +
        row3('赤字合计', num(t.fuelEuDeficitVlsfoe, 2), 'tVLSFOe') +
        row3('罚金合计', num(t.fuelEuPenaltyEur, 0), 'EUR') +
        '</tbody></table>' +
        '<p class="doc-foot-note">强度按能量加权；赤字相加时盈余船不参与抵减（见 1.1 说明）。</p>' +

        '<h2>2.3 CII</h2>' +
        '<table class="tbl"><thead><tr><th>评级</th><th class="num">艘数</th><th>说明</th></tr></thead><tbody>' +
        row3('A', String(summary.ciiDistribution.A || 0), '艘') +
        row3('B', String(summary.ciiDistribution.B || 0), '艘') +
        row3('C', String(summary.ciiDistribution.C || 0), '艘') +
        row3('D', String(summary.ciiDistribution.D || 0), '艘（需纠正计划）') +
        row3('E', String(summary.ciiDistribution.E || 0), '艘（需纠正计划）') +
        row3('算不出', String(summary.ciiDistribution.unknown || 0), '艘') +
        '</tbody></table>',
    });

    /* ---------- 三、逐船明细 ---------- */
    let shipRows = '';
    (summary.ships || []).forEach(function (s) {
      if (!s.ok) {
        shipRows += '<tr><td>' + esc(s.name) + '</td>' +
          '<td colspan="7" style="color:#b91c1c">计算失败：' +
          esc(s.error + ' ' + (s.errorText || '')) + '</td></tr>';
        return;
      }
      shipRows += '<tr>' +
        '<td>' + esc(s.name) + '</td>' +
        '<td class="num">' + num(s.ets.applicableT, 1) + '</td>' +
        '<td class="num">' + num(s.ets.costEur, 0) + '</td>' +
        '<td class="num">' + num(s.fuelEu.intensity, 2) + '</td>' +
        '<td class="num">' + num(s.fuelEu.deficitVlsfoe, 2) + '</td>' +
        '<td class="num">' + (s.fuelEu.balanceT == null ? '—' : num(s.fuelEu.balanceT, 2)) + '</td>' +
        '<td>' + esc(s.cii.rating || '—') + '</td>' +
        '<td class="num">' + num(s.costTotal, 0) + '</td>' +
        '</tr>';
    });

    sections.push({
      id: 'ships', title: '三、逐船明细',
      html:
        '<h2>三、逐船明细</h2>' +
        '<h2>3.1 各船三轨结果</h2>' +
        '<table class="tbl"><thead><tr>' +
        '<th>船名</th><th class="num">ETS 配额</th><th class="num">ETS 成本</th>' +
        '<th class="num">FE 强度</th><th class="num">FE 赤字</th>' +
        '<th class="num">余额</th><th>CII</th><th class="num">单船成本</th>' +
        '</tr></thead><tbody>' + shipRows + '</tbody></table>' +
        '<p class="doc-foot-note">余额为正表示该船有盈余可让出，为负表示有赤字。' +
        '余额 = 合规余额(g) ÷ (该船强度 × 41,000)，与 M1.2 / M3.1 / M3.3 同一换算口径' +
        '（法规 Annex IV Part B：tVLSFOe = |CB| ÷ (GHGIE_actual × 41,000)）。</p>',
    });

    /* ---------- 四、池化分析 ---------- */
    let poolHtml = '';
    if (pool && pool.poolable && pool.recommendedPool) {
      const al = pool.recommendedPool.allocation;
      let aRows = '';
      (al.rows || []).forEach(function (x) {
        aRows += '<tr><td>' + esc(x.name) + '</td>' +
          '<td class="num">' + num(x.before, 2) + '</td>' +
          '<td class="num">' + num(x.after, 2) + '</td>' +
          '<td class="num">' + (x.delta > 0 ? '+' : '') + num(x.delta, 2) + '</td>' +
          '<td>' + esc(x.role) + '</td></tr>';
      });

      let cRows = '';
      (pool.recommendedPool.constraints.checks || []).forEach(function (c) {
        cRows += '<tr><td>' + esc(c.id) + '</td><td>' +
          (c.pass ? '通过' : '未通过') + '</td>' +
          '<td>' + esc(c.label) + '</td><td>' + esc(c.note || '') + '</td></tr>';
      });

      poolHtml =
        '<h2>4.1 成池可行性</h2>' +
        '<p>' + esc(pool.poolable ? '可行。' : '不可行。') +
        '盈余 ' + num(pool.totals.surplusT, 2) + ' tVLSFOe，赤字 ' +
        num(pool.totals.deficitT, 2) + ' tVLSFOe，净 ' +
        num(pool.totals.netT, 2) + ' tVLSFOe。</p>' +
        '<h2>4.2 按量分摊结果</h2>' +
        '<table class="tbl"><thead><tr>' +
        '<th>船名</th><th class="num">分配前</th><th class="num">分配后</th>' +
        '<th class="num">变化</th><th>角色</th></tr></thead><tbody>' +
        aRows + '</tbody></table>' +
        '<p class="doc-foot-note">守恒校验：分配前合计 ' + num(al.sumBeforeG, 2) +
        '，分配后合计 ' + num(al.sumAfterG, 2) +
        (al.conservation ? '，一致。' : '，<b>不一致</b>。') +
        '覆盖程度：' + esc(al.coverageNote || al.coverage) + '</p>' +

        '<h2>4.3 法规约束检查</h2>' +
        '<table class="tbl"><thead><tr>' +
        '<th>编号</th><th>结果</th><th>约束</th><th>说明</th></tr></thead><tbody>' +
        cRows + '</tbody></table>' +
        '<p class="doc-foot-note">三条约束来自 Regulation (EU) 2023/1805 Art.21(4)，' +
        '与 engineRules.poolingOptimization 一致。</p>' +

        '<h2>4.4 经济性</h2>' +
        '<table class="tbl"><tbody>' +
        row3('各船分别缴罚金', num(pool.economics.soloPenaltyEur, 0), 'EUR') +
        row3('成池后罚金', num(pool.economics.poolPenaltyEur, 0), 'EUR') +
        row3('节省', num(pool.economics.savingsEur, 0), 'EUR') +
        '</tbody></table>' +
        callout('分配按「盈余按各自量占比让出、赤字按各自缺口占比吸收」，这叫按量分摊。' +
          '真实池化的补偿单价、结算货币、违约条款属商业谈判，法规不管，本系统也不替你定价。', false);
    } else if (pool) {
      poolHtml = '<h2>4.1 成池可行性</h2>' +
        '<p>当前编队不可成池。盈余 ' + num(pool.totals.surplusT, 2) +
        ' tVLSFOe，赤字 ' + num(pool.totals.deficitT, 2) +
        ' tVLSFOe，净 ' + num(pool.totals.netT, 2) + ' tVLSFOe。</p>' +
        callout('净余额为负时，池化无法覆盖全部赤字。缺口需靠换燃料或市场购入解决。', true);
    } else {
      poolHtml = '<h2>4.1 池化分析</h2><p>本次未计算池化（可能是船舶数不足）。</p>';
    }

    // 最小覆盖集
    if (pool && pool.minimalCover && pool.minimalCover.ships.length) {
      const mc = pool.minimalCover;
      poolHtml += '<h2>4.5 最小覆盖集</h2>' +
        '<p>要让' + esc(mc.target) + '合规，最少需要 ' + mc.ships.length + ' 艘盈余船入池：</p>' +
        '<table class="tbl"><thead><tr><th>船名</th><th class="num">可让出盈余</th></tr></thead><tbody>' +
        mc.ships.map(function (x) {
          return '<tr><td>' + esc(x.name) + '</td><td class="num">' +
            num(x.surplusT, 2) + ' tVLSFOe</td></tr>';
        }).join('') +
        '</tbody></table>' +
        '<p class="doc-foot-note">' + esc(mc.note || '') + '</p>';
    }

    sections.push({
      id: 'pooling', title: '四、池化分析',
      html: '<h2>四、池化分析</h2>' + poolHtml,
    });

    /* ---------- 五、问题清单 ---------- */
    const issues = summary.issues || [];
    let issueRows = '';
    issues.forEach(function (x) {
      issueRows += '<tr>' +
        '<td>' + esc(x.scope) + '</td>' +
        '<td>' + esc(x.shipName) + '</td>' +
        '<td>' + esc(x.type) + '</td>' +
        '<td class="num">' + num(x.amount, 3) + ' ' + esc(x.unit || '') + '</td>' +
        '<td class="num">' + (x.cash == null ? '—' : num(x.cash, 0) + ' EUR') + '</td>' +
        '<td>' + esc(x.action || '') + '</td>' +
        '</tr>';
    });

    sections.push({
      id: 'issues', title: '五、问题清单',
      html:
        '<h2>五、问题清单</h2>' +
        '<h2>5.1 需要处理的事项（' + issues.length + ' 项）</h2>' +
        (issues.length
          ? '<table class="tbl"><thead><tr>' +
            '<th>轨道</th><th>船舶</th><th>类型</th><th class="num">量</th>' +
            '<th class="num">折钱</th><th>建议动作</th></tr></thead><tbody>' +
            issueRows + '</tbody></table>'
          : '<p>本队没有需要处理的事项。</p>'),
    });

    /* ---------- 六、免责 ---------- */
    sections.push({
      id: 'disclaimer', title: '六、免责声明',
      html:
        '<h2>六、免责声明</h2>' +
        '<h2>6.1 使用说明</h2>' +
        '<p>本报告基于申报的船舶参数、航次与燃料数据计算。' +
        '实际合规义务以主管机关与验证方认定为准。</p>' +
        '<p>法规参数取自 EU ETS 指令、Regulation (EU) 2023/1805、' +
        'MARPOL Annex VI，逐条标注出处，可在系统内逐项核对。</p>' +
        '<p>每个数字都可在系统界面里点开查看计算轨迹（trace），' +
        '也可用独立实现的脚本重算比对。</p>' +
        callout('碳舵 CarbonHelm 是决策支持工具，不构成合规意见，也不替代验证机构。', true),
    });

    /* ---------- 组装 ---------- */
    const body = sections.map(function (s) { return s.html; }).join('');
    const html = '<div class="m6-doc">' + body + '</div>';

    return {
      document: {
        title: title,
        subtitle: subtitle,
        html: html,
        bodyHtml: body,
        sections: sections.map(function (s) {
          return { id: s.id, title: s.title };
        }),
      },
      sections: sections.map(function (s) { return { id: s.id, title: s.title }; }),
      meta: {
        fleet: f,
        year: summary.year,
        shipCount: summary.shipCount,
        totals: t,
        intensity: it,
        ciiDistribution: summary.ciiDistribution,
        poolable: pool ? pool.poolable : null,
        issueCount: issues.length,
        sectionCount: sections.length,
      },
      warnings: warnings,
      traceCount: T.all().length,
    };

    /* ---- 局部工具 ---- */
    function kpi(label, value, unit) {
      return '<div class="kpi-item">' +
        '<div class="k-label">' + esc(label) + '</div>' +
        '<div class="k-value">' + esc(value) + '</div>' +
        '<div class="k-unit">' + esc(unit || '') + '</div>' +
        '</div>';
    }
    function row3(k, v, u) {
      return '<tr><td>' + esc(k) + '</td><td class="num">' + esc(v) +
        '</td><td>' + esc(u) + '</td></tr>';
    }
    function callout(text, warn) {
      return '<div class="callout' + (warn ? ' warn' : '') + '">' + text + '</div>';
    }
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log('[M6] 已实现 ' + p.implemented + '/' + p.total +
      '：' + p.implementedIds.filter(function (x) { return x.indexOf('M6') === 0; }).join(', '));
  }
})();
