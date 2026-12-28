/**
 * engine/m3b.js —— 模块 3 · M3.2 履约三选一
 *
 * 职责：把三条履约路线的「成本 / 时间 / 结构性」摆开，让人自己选。
 *
 * 【设计立场：不给总分】
 * engineRules.compliance.decisionMatrix.notPrescribed 写得很明确：
 *   「本库不给统一评分权重——权重取决于船东的风险偏好与现金流状况，应由 UI 让用户调」
 * 所以本模块输出三个独立维度，不合成单一分数。给总分等于替用户做了价值判断。
 *
 * 【不编造协商价格】
 * 池化的「协商单价」规则库没给默认值。本模块不猜，改为给出**盈亏平衡点**：
 * 只要议价低于罚金单价，池化就比交罚金便宜。这是可验证的结论，不是估计。
 */
(function () {
  'use strict';

  const CMP = DATA.engineRules.compliance;

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 燃料 id → 市场价格 key 的映射
   * fuels.json 的 id 与 market.fuelPrices 的 key 不完全一致：
   *   LNG 两型在价格表里只有一个 "lng"
   * 映射写在下面，缺的标 missing，不猜。
   * ============================================================ */
  const PRICE_KEY = {
    hfo: 'hfo', vlsfo: 'vlsfo', mgo: 'mgo',
    lng_otto: 'lng', lng_diesel: 'lng', lng_bio: 'lng_bio',
    methanol_green: 'methanol_green', methanol_grey: 'methanol_grey',
    b24: 'b24',
    lpg_propane: 'lpg_propane', lpg_butane: null,   // 丁烷无独立报价，不猜
  };

  /** 取燃料价格（USD/t 区间），转 EUR */
  function priceOf(fuelId) {
    const key = PRICE_KEY[fuelId];
    if (!key) return { ok: false, reason: '该燃料在市场价格表里没有独立报价' };
    const fp = DATA.regParams.market.fuelPrices || {};
    const row = fp[key];
    if (!row) return { ok: false, reason: '市场价格表缺 ' + key };
    const fx = DATA.regParams.market.fxUsdPerEur || 1.08;
    return {
      ok: true,
      key: key,
      usd: { low: row.low, mid: row.mid, high: row.high },
      eur: {
        low: r2(row.low / fx, 0),
        mid: r2(row.mid / fx, 0),
        high: r2(row.high / fx, 0),
      },
      note: row.note || null,
      confidence: fp.confidence || null,
    };
  }

  /* ============================================================
   * 一、交罚金
   * ============================================================ */
  function buildPenalty(di, m31) {
    const deficit = di.deficitVlsfoe;
    const penalty = di.penaltyEur;
    const rel = CMP.options.find(function (o) { return o.id === 'penalty'; });
    return {
      id: 'penalty',
      label: rel ? rel.label : '交罚金',
      order: rel ? rel.order : 1,
      available: deficit > 0,
      cost: {
        eur: penalty,
        unit: 'EUR',
        formula: rel ? rel.costFormula : 'deficitVlsfoe × 2400 × repeatMultiplier',
        breakdown: [
          { item: '赤字', value: deficit, unit: 'tVLSFOe' },
          { item: '罚金单价', value: DATA.regParams.fuelEu.penalty.rateEurPerTonneVlsfoe, unit: 'EUR/tVLSFOe' },
          { item: '连续不合规倍数', value: (m31 && m31.repeatMultiplier) || 1, unit: '倍' },
          { item: '合计', value: penalty, unit: 'EUR' },
        ],
      },
      time: { months: 0, note: '当月完成，无需前置动作' },
      structural: {
        solves: false,
        note: rel ? rel.note : '罚金不解除合规义务——赤字仍然存在，只是本年放行',
      },
      whenBest: rel ? rel.whenBest : null,
      risks: rel ? rel.risks : [],
      // 关键：罚金不解决结构性问题，次年大概率重来
      nextYearHint: '若燃料与航线不变，次年赤字规模相近，且倍数可能升到 ×' +
        ((m31 && m31.consecutiveYears ? m31.consecutiveYears : 1) + 1) + '',
    };
  }

  /* ============================================================
   * 二、换燃料
   * ============================================================ */
  function buildFuelSwitch(di, annual, ctx) {
    const rel = CMP.options.find(function (o) { return o.id === 'fuelSwitch'; });
    const cands = (rel && rel.fuelCandidates) || [];
    const oldFuel = di.currentFuel || (annual && annual.data.legs && annual.data.legs[0]
      ? annual.data.legs[0].fuelId : null);
    const oldPrice = oldFuel ? priceOf(oldFuel) : { ok: false, reason: '当前燃料未知' };
    const fuelT = di.totalFuelT;
    const amortYears = ctx.amortizeYears || 5;   // 默认摊销 5 年

    const items = cands.map(function (c) {
      const fid = c.fuel;
      const f = DATA.fuels.items.find(function (x) { return x.id === fid; });
      const pr = priceOf(fid);

      // 用 M1.2 实际算一遍换燃料后的年度赤字——不靠估算
      let newAnnual = null, newDeficit = null, newIntensity = null;
      if (annual && annual.ok && annual.data.legs) {
        const voyages = annual.data.legs.filter(function (l) { return l.ok; }).map(function (l) {
          return { routeId: l.routeId, times: l.times, fuel: fid, month: 1 };
        });
        const vessel = {
          category: annual.data.vessel.category, size: annual.data.vessel.size,
          buildYear: annual.data.vessel.buildYear,
          smcr: annual.data.vessel.smcrInput, vDesign: annual.data.vessel.vDesignInput,
          iceClass: annual.data.vessel.iceClass, isRfnbo: annual.data.vessel.isRfnbo,
        };
        const r = Core.run('M1.2', { vessel: vessel, voyages: voyages, year: annual.data.period.year });
        if (r.ok) {
          newAnnual = r.data;
          newDeficit = r.data.fuelEuAnnual.deficitVlsfoe;
          newIntensity = r.data.fuelEuAnnual.intensity;
        }
      }

      // 燃料成本差
      let fuelDelta = null;
      if (pr.ok && oldPrice.ok && fuelT) {
        // 质量不同的燃料，能量密度不同，但价格是 USD/t，
        // 所以直接按吨比较会失真。这里按「能量等价」折算：
        // 新燃料吨数 × 新 LCV ≈ 旧燃料吨数 × 旧 LCV
        const oldFuelObj = DATA.fuels.items.find(function (x) { return x.id === oldFuel; });
        const lcvRatio = (f && oldFuelObj) ? (oldFuelObj.lcv / f.lcv) : 1;
        const newTonnes = fuelT * lcvRatio;
        fuelDelta = {
          newTonnes: r2(newTonnes, 0),
          lcvRatio: r2(lcvRatio, 3),
          eur: r2((pr.eur.mid - oldPrice.eur.mid) * newTonnes, 0),
          perTonne: { old: oldPrice.eur.mid, new: pr.eur.mid },
        };
      }

      const capex = ctx.retrofitCapex != null
        ? { eur: Number(ctx.retrofitCapex), source: '用户提供' }
        : null;

      const total = (fuelDelta ? fuelDelta.eur : 0) + (capex ? capex.eur / amortYears : 0);

      return {
        fuel: fid,
        nameZh: f ? f.nameZh : fid,
        needs: c.needs || null,
        note: c.note || null,
        price: pr,
        fuelDelta: fuelDelta,
        retrofit: capex,
        totalCostEur: r2(total, 0),
        // 换完燃料后的实际效果（来自真跑）
        after: newAnnual ? {
          intensity: newIntensity,
          deficitVlsfoe: newDeficit,
          compliant: newAnnual.fuelEuAnnual.compliant,
          ciiRating: newAnnual.ciiAnnual ? newAnnual.ciiAnnual.rating : null,
        } : null,
        solvesDeficit: newDeficit != null ? (newDeficit <= 0) : null,
        dataComplete: !!(fuelDelta && newAnnual && pr.ok),
      };
    });

    // 按「能否解决赤字」+「总成本」排序：先能解决的，再按成本
    items.sort(function (a, b) {
      if (a.solvesDeficit !== b.solvesDeficit) return a.solvesDeficit ? -1 : 1;
      return (a.totalCostEur || 0) - (b.totalCostEur || 0);
    });

    // 「能解决赤字」的候选里成本最低的那个的总成本
    const solvers = items.filter(function (x) { return x.solvesDeficit && x.dataComplete; });
    const bestTotal = solvers.length
      ? solvers.reduce(function (a, b) { return a.totalCostEur < b.totalCostEur ? a : b; }).totalCostEur
      : (items.length && items[0].dataComplete ? items[0].totalCostEur : null);

    return {
      id: 'fuelSwitch',
      label: rel ? rel.label : '换燃料',
      order: rel ? rel.order : 2,
      available: true,
      cost: {
        eur: bestTotal,
        unit: 'EUR/年',
        formula: rel ? rel.costFormula : '(priceNew − priceOld) × fuelT + retrofitCapex/摊销年数',
        note: bestTotal != null && bestTotal < 0
          ? '负值表示换燃料后燃料总支出比现状更低（不是收益）；未含改装 CAPEX'
          : '取「能解决赤字且总成本最低」的候选；完整清单见 candidates',
        excludesCapex: ctx.retrofitCapex == null,
      },
      time: { months: 12, range: [6, 18], note: '改装周期 6—18 个月（规则库）' },
      structural: {
        solves: items.some(function (x) { return x.solvesDeficit; }),
        note: '换燃料能从源头降低 WtW 强度，解决未来年份的赤字',
      },
      whenBest: rel ? rel.whenBest : null,
      risks: rel ? rel.risks : [],
      candidates: items,
      amortizeYears: amortYears,
      retrofitNote: ctx.retrofitCapex != null
        ? '改装投资由用户提供'
        : '改装投资未提供——成本里只含燃料价差，不含 CAPEX',
    };
  }

  /* ============================================================
   * 三、池化
   * ============================================================ */
  function buildPooling(di, m31, ctx) {
    const rel = CMP.options.find(function (o) { return o.id === 'pooling'; });
    const deficit = di.deficitVlsfoe;
    const fleet = Array.isArray(ctx.fleet) ? ctx.fleet : null;

    // 无船队数据时：给盈亏平衡点，不猜单价
    const penaltyPerTonne = DATA.regParams.fuelEu.penalty.rateEurPerTonneVlsfoe *
      ((m31 && m31.repeatMultiplier) || 1);

    let fleetCalc = null;
    if (fleet && fleet.length) {
      // 每条船：{ id, balanceG, intensity? } 或 { id, deficitVlsfoe }
      // 吨数换算需要该船强度；没给就用 FuelEU 基准（91.16）近似并标注。
      const vlsfoMjPerTonne = DATA.regParams.fuelEu.penalty.energyPerTonneVlsfo;
      const baseIntensity = DATA.regParams.fuelEu.baseline.value;
      let surplusT = 0, deficitT = 0;
      let approximated = 0;
      const rows = fleet.map(function (s) {
        let t = null;
        const inten = s.intensity != null ? Number(s.intensity) : null;
        if (s.balanceG != null) {
          const useI = inten != null ? inten : baseIntensity;
          if (inten == null) approximated++;
          t = s.balanceG / (useI * vlsfoMjPerTonne);   // 正=盈余，负=赤字
        } else if (s.deficitVlsfoe != null) {
          t = -s.deficitVlsfoe;
        }
        return { id: s.id, tVlsfoe: t, intensity: inten };
      });
      rows.forEach(function (x) {
        if (x.tVlsfoe == null) return;
        if (x.tVlsfoe > 0) surplusT += x.tVlsfoe; else deficitT += -x.tVlsfoe;
      });
      const poolNet = surplusT - deficitT - deficit;   // 加入本船后的池合计
      fleetCalc = {
        ships: rows.length,
        surplusT: r2(surplusT, 3),
        deficitT: r2(deficitT, 3),
        thisShipDeficitT: deficit,
        poolNetAfterJoinT: r2(poolNet, 3),
        feasible: poolNet >= 0,
        rows: rows,
      };
    }

    return {
      id: 'pooling',
      label: rel ? rel.label : '池化',
      order: rel ? rel.order : 3,
      available: deficit > 0,
      cost: {
        // 不猜协商单价，给盈亏平衡点
        eur: null,
        unit: 'EUR',
        formula: rel ? rel.costFormula : '购入余额 × 协商单价',
        breakEven: {
          perTonne: penaltyPerTonne,
          unit: 'EUR/tVLSFOe',
          note: '协商单价低于这个值，池化就比交罚金便宜。这是盈亏平衡点，不是报价。',
        },
        breakEvenTotal: deficit > 0 ? r2(deficit * penaltyPerTonne, 0) : 0,
      },
      time: { months: 2, range: [1, 3], note: '谈判与登记 1—3 个月（规则库）' },
      structural: {
        solves: false,
        note: '池化只解决当年，不改变本船的实际排放强度——次年赤字仍在',
      },
      whenBest: rel ? rel.whenBest : null,
      risks: rel ? rel.risks : [],
      prerequisites: rel ? rel.prerequisites : [],
      fleet: fleetCalc,
      missingFleetNote: fleetCalc ? null
        : '未提供船队数据，无法判断池化可行性；已给出盈亏平衡点供议价参考',
    };
  }

  /* ============================================================
   * M3.2 履约三选一
   * ============================================================ */
  Core.implement('M3.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!CMP || !CMP.options) {
      return Core.err('M3.2', 'UPSTREAM_FAILED', '规则库缺 compliance.options');
    }

    /* ---------- 1. 取赤字 ---------- */
    let m31 = i.deficit || i.m31 || null;
    // 允许直接传 M3.1 的外壳
    if (m31 && m31.ok !== undefined) {
      if (!m31.ok) return Core.err('M3.2', 'BAD_INPUT', '传入的 M3.1 结果是失败的');
      m31 = m31.data;
    }
    if (!m31 || !m31.decisionInputs) {
      return Core.err('M3.2', 'BAD_INPUT',
        '需要 deficit（M3.1 的结果或 data 段）', {
          expected: 'deficit: Core.run("M3.1", {...})',
        });
    }

    const di = m31.decisionInputs;
    if (!(di.deficitVlsfoe > 0)) {
      // 无赤字：三条路都不需要
      T.add({
        id: 'in.deficit', label: '赤字', value: di.deficitVlsfoe, unit: 'tVLSFOe',
        source: 'M3.1 decisionInputs',
      });
      return {
        noActionNeeded: true,
        deficit: di,
        options: [],
        matrix: [],
        recommendation: {
          verdict: 'none',
          text: '本年 FuelEU 合规（赤字为 0），无需选择履约方式。' +
                '若 ETS 或 CII 有其他问题，需单独处理。',
        },
        missing: [],
        warnings: warnings,
        traceCount: T.all().length,
      };
    }

    T.add({
      id: 'in.deficit', label: '赤字', value: di.deficitVlsfoe, unit: 'tVLSFOe',
      source: 'M3.1 decisionInputs',
      note: '三条路的共同起点',
    });
    T.add({
      id: 'in.penalty', label: '基准罚金', value: di.penaltyEur, unit: 'EUR',
      formula: '赤字 × 2400 × 连续倍数',
      source: 'M3.1',
      note: '这是「什么都不做」的成本——其余两条路要跟它比',
    });

    /* ---------- 2. 三条路 ---------- */
    const annual = i.annual || null;   // 换燃料需要年度结果来真跑
    if (!annual) {
      warnings.push({
        level: 'warn',
        text: '未提供 annual（M1.2 年度结果），换燃料选项只能给燃料价差，' +
              '无法验证换完后赤字是否归零',
      });
    }

    const opts = [
      buildPenalty(di, m31.fuelEu),
      buildFuelSwitch(di, annual, i),
      buildPooling(di, m31.fuelEu, i),
    ];

    // 规则库要求的顺序
    opts.sort(function (a, b) { return a.order - b.order; });

    T.add({
      id: 'options', label: '可选路径', value: opts.filter(function (o) { return o.available; }).length,
      unit: '条', formula: opts.map(function (o) { return o.label; }).join(' / '),
      source: 'engineRules.compliance.options',
    });

    /* ---------- 3. 三维矩阵（不合成总分）---------- */
    const matrix = opts.map(function (o) {
      return {
        id: o.id,
        label: o.label,
        costEur: o.cost.eur,
        costNote: o.cost.note || null,
        excludesCapex: !!o.cost.excludesCapex,
        costBreakEven: o.cost.breakEven || null,
        months: o.time.months,
        monthsNote: o.time.note,
        structural: o.structural.solves,
        structuralNote: o.structural.note,
      };
    });

    T.add({
      id: 'matrix', label: '三维矩阵', value: matrix.length, unit: '行',
      formula: '成本 / 时间 / 结构性 三个独立维度',
      source: 'engineRules.compliance.decisionMatrix',
      note: '不合成单一评分——权重取决于船东偏好，应由 UI 让用户调',
    });

    /* ---------- 4. 推荐：给依据，不给结论 ---------- */
    const recommendations = [];

    // 成本最低
    const withCost = opts.filter(function (o) { return o.cost.eur != null; });
    if (withCost.length >= 2) {
      const cheapest = withCost.reduce(function (a, b) {
        return a.cost.eur < b.cost.eur ? a : b;
      });
      const penalty = opts.find(function (o) { return o.id === 'penalty'; });
      if (cheapest.id === 'fuelSwitch' && penalty && cheapest.cost.eur < penalty.cost.eur) {
        recommendations.push({
          type: 'cost',
          text: '以 5 年摊销计，换燃料的年化成本（' + fmtEur(cheapest.cost.eur) +
                '）低于罚金（' + fmtEur(penalty.cost.eur) + '），且能解决结构性问题',
        });
      } else if (penalty) {
        recommendations.push({
          type: 'cost',
          text: '罚金 ' + fmtEur(penalty.cost.eur) + ' 低于换燃料的年化成本' +
                (cheapest.cost.eur != null ? '（' + fmtEur(cheapest.cost.eur) + '）' : '') +
                '，短期看罚金更便宜——但它不解决结构性问题',
        });
      }
    }

    // 结构性问题
    const structuralOpt = opts.find(function (o) { return o.structural.solves; });
    if (structuralOpt) {
      recommendations.push({
        type: 'structural',
        text: '只有「' + structuralOpt.label + '」能从源头解决赤字，其余两条都只解决当年',
      });
    } else {
      recommendations.push({
        type: 'structural',
        text: '三条路都无法从源头解决赤字（换燃料候选均未达标或数据不足）——' +
              '这会是个长期问题',
      });
    }

    // 池化的盈亏平衡
    const pool = opts.find(function (o) { return o.id === 'pooling'; });
    if (pool && pool.cost.breakEven) {
      recommendations.push({
        type: 'pooling',
        text: '池化若能把单价谈到 ' + fmtEur(pool.cost.breakEven.perTonne) +
              '/tVLSFOe 以下，就比交罚金便宜；超过这个点不如直接交罚金',
      });
    }

    if (pool && pool.fleet && !pool.fleet.feasible) {
      warnings.push({
        level: 'warn',
        text: '船队池化后合计余额为负（' + pool.fleet.poolNetAfterJoinT +
              ' tVLSFOe），不满足「池合计余额 ≥ 0」的前置条件',
      });
    }

    T.add({
      id: 'recommendation', label: '决策依据', value: recommendations.length, unit: '条',
      formula: '不合成总分，只列出关键事实',
      source: 'engineRules.compliance.decisionMatrix.notPrescribed',
      note: '规则库明确：权重取决于船东风险偏好与现金流，应由 UI 让用户调',
    });

    /* ---------- 5. 数据缺口 ---------- */
    const missing = [];
    const fs = opts.find(function (o) { return o.id === 'fuelSwitch'; });
    if (fs) {
      const incomplete = fs.candidates.filter(function (c) { return !c.dataComplete; });
      if (incomplete.length) {
        missing.push({
          what: '换燃料候选的完整成本',
          which: incomplete.map(function (c) { return c.nameZh; }),
          why: '缺燃料报价或未提供年度结果，无法核验换完后赤字是否归零',
          canFix: '提供 annual（M1.2 年度结果）与 retrofitCapex',
        });
      }
    }
    if (pool && !pool.fleet) {
      missing.push({
        what: '池化的可行性判断',
        which: ['本船以外的船队余额'],
        why: '未提供 fleet 数据',
        canFix: '传入 fleet: [{ id, balanceG }] 或 [{ id, deficitVlsfoe }]',
      });
      warnings.push({ level: 'info', text: '池化可行性未判断：未提供船队数据' });
    }
    if (i.retrofitCapex == null && fs) {
      missing.push({
        what: '换燃料的改装投资',
        which: ['retrofitCapex'],
        why: '未提供，成本里只含燃料价差',
        canFix: '传入 retrofitCapex（EUR）与 amortizeYears',
      });
    }

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M3.2 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      noActionNeeded: false,
      deficit: di,
      options: opts,
      matrix: matrix,
      recommendation: {
        verdict: 'choice',
        // 明确不下结论
        text: '三条路各有取舍，引擎不替你选。下面列出的是决策事实，不是建议。',
        facts: recommendations,
      },
      missing: missing,
      dimensions: CMP.decisionMatrix.dimensions,
      notPrescribed: CMP.decisionMatrix.notPrescribed,
      formatted: {
        columns: ['路径', '成本 EUR', '时间', '解决结构性'],
        rows: matrix.map(function (x) {
          return {
            label: x.label,
            cost: x.costEur != null
              ? ('€' + Number(x.costEur).toLocaleString() +
                 (x.costEur < 0 ? '（比现状省）' : '') + (x.excludesCapex ? '*' : ''))
              : (x.costBreakEven ? '≤€' + Number(x.costBreakEven.perTonne).toLocaleString() + '/t' : '待议价'),
            time: x.months === 0 ? '当月' : (x.months + ' 个月'),
            structural: x.structural ? '是' : '否',
            structuralNote: x.structuralNote,
          };
        }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  function fmtEur(v) {
    if (v == null) return '—';
    return '€' + Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 });
  }

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M3] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
