/**
 * engine/m3c.js —— 模块 3 · M3.3 多船池化优化
 *
 * 职责：给定一支船队（各有合规余额），回答三个问题：
 *   1. 能不能组成合规池？（C1：Σ ACB ≥ 0）
 *   2. 怎么分？（法规不规定分配公式，但必须满足 C1—C3）
 *   3. 池化比各自交罚金省多少？
 *
 * 【数学事实：全进一池永远不比分池差】
 * 罚金 = Σ max(0, −Σ_group)。由三角不等式，
 *   分成多组时 Σ|S_g| ≥ |Σ S_g|，
 * 所以单池的总罚金不会高于任何分池方案。
 * 这个结论写进结果里，避免用户以为"分组能变魔术"。
 *
 * 【分配公式不编造】
 * engineRules 与 regParams 都明写「法规不规定分配公式，由参与者与验证方协商」。
 * 本模块给的是「满足三条硬约束的一种可行分配」，并标注这是技术方案不是法定方案。
 *
 * 规则来源：regParams.fuelEu.flexibility.pooling（C1—C3、排除条款）
 */
(function () {
  'use strict';

  const POOL = (DATA.regParams.fuelEu.flexibility || {}).pooling || {};
  // 法规 Reg. (EU) 2023/1805 Annex IV Part B：tVLSFOe = |CB| ÷ (intensity × 41,000)
  // energyPerTonneVlsfo 已是 MJ/t，不能再乘 1000。
  const VLSFO_MJ_PER_TONNE = DATA.regParams.fuelEu.penalty.energyPerTonneVlsfo || 41000;
  const BASE_INTENSITY = DATA.regParams.fuelEu.baseline.value || 91.16;
  const PENALTY_RATE = DATA.regParams.fuelEu.penalty.rateEurPerTonneVlsfoe || 2400;

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 归一化输入：接受 balanceG / deficitVlsfoe / 完整 fuelEu 参数
   * ============================================================ */
  function normalize(ships) {
    return ships.map(function (s, idx) {
      // 每船强度：显式传入 > annual 结果 > FuelEU 基准（近似）
      let inten = null;
      if (s.intensity != null) inten = Number(s.intensity);
      else if (s.annual && s.annual.data && s.annual.data.fuelEuAnnual) {
        inten = Number(s.annual.data.fuelEuAnnual.intensity);
      }
      const useInten = (inten != null && inten > 0) ? inten : BASE_INTENSITY;
      const approximated = (inten == null);
      // 该船「1 吨燃料排放多少 gCO2eq」—— 换成吨的分母
      const gPerTonne = useInten * VLSFO_MJ_PER_TONNE;

      let balG = null, source = null;
      if (s.balanceG != null) {
        balG = Number(s.balanceG);
        source = 'balanceG';
      } else if (s.deficitVlsfoe != null) {
        balG = -Number(s.deficitVlsfoe) * gPerTonne;
        source = 'deficitVlsfoe';
      } else if (s.annual && s.annual.data && s.annual.data.fuelEuAnnual) {
        balG = Number(s.annual.data.fuelEuAnnual.balanceG);
        source = 'annual';
      }

      return {
        id: s.id || ('ship' + (idx + 1)),
        name: s.name || s.id || ('船 ' + (idx + 1)),
        balanceG: balG,
        balanceT: balG != null ? r2(balG / gPerTonne, 3) : null,
        intensity: inten,
        useIntensity: useInten,
        intensityApproximated: approximated,
        gPerTonneFuel: gPerTonne,
        source: source,
        status: balG == null ? 'unknown' : (balG >= 0 ? 'surplus' : 'deficit'),
        // 排除条款
        willBorrow: !!s.willBorrow,
        verifier: s.verifier || null,
      };
    });
  }

  /* ============================================================
   * 罚金：Σ max(0, −余额) ÷ 每吨能量 × 单价
   * ============================================================ */
  /**
   * 一组船的余额合计换算成吨：逐船用自己的分母，再相加。
   * pickG 可选，默认取 s.balanceG；传函数可用来取 afterG 等派生量。
   */
  function sumTonne(list, pickG) {
    if (!list || !list.length) return 0;
    return list.reduce(function (a, s) {
      const g = pickG ? pickG(s) : s.balanceG;
      if (g == null) return a;
      const per = s.gPerTonneFuel ||
        ((s.intensity != null ? s.intensity : BASE_INTENSITY) * VLSFO_MJ_PER_TONNE);
      return a + g / per;
    }, 0);
  }

  /** 单船罚金：|余额| ÷ (该船强度 × 41,000) × 2,400 */
  function penaltyOf(ship) {
    if (!ship || ship.balanceG == null) return null;
    const gPer = ship.gPerTonneFuel ||
      ((ship.intensity != null ? ship.intensity : BASE_INTENSITY) * VLSFO_MJ_PER_TONNE);
    return Math.max(0, -ship.balanceG) / gPer * PENALTY_RATE;
  }

  /* ============================================================
   * 给定一组船，算分配方案（满足 C1—C3 的一种可行解）
   *
   * 思路：
   *   1. 盈余船最多让出到 0（C3：不能变赤字）
   *   2. 赤字船吸收盈余，赤字变小（C2：不能更大）
   *   3. 盈余不足时，按赤字比例分配（每艘都改善，但都没归零）
   * ============================================================ */
  function allocate(group) {
    const surplus = group.filter(function (s) { return s.balanceG > 0; });
    const deficit = group.filter(function (s) { return s.balanceG < 0; });
    const totalSurplus = surplus.reduce(function (a, s) { return a + s.balanceG; }, 0);
    const totalDeficit = deficit.reduce(function (a, s) { return a + s.balanceG; }, 0); // 负数

    // 实际能被吸收的量 = min(盈余总量, 赤字总量)。
    // 守恒要求「让出的总量 = 吸收的总量」——若盈余多于赤字，
    // 盈余船只让出等于赤字的量，剩下的留在船上，否则会凭空蒸发。
    const deficitAbs = -totalDeficit;
    const absorbed = Math.min(totalSurplus, deficitAbs);

    const rows = group.map(function (s) {
      let after = s.balanceG;

      if (s.balanceG > 0) {
        // 盈余船：按比例让出 absorbed，其余保留（C3：after ≥ 0 恒成立）
        after = (totalSurplus > 0)
          ? s.balanceG * (1 - absorbed / totalSurplus)
          : s.balanceG;
      } else if (s.balanceG < 0) {
        // 赤字船：按比例吸收 absorbed（C2：赤字只会变小不会变大）
        after = (deficitAbs > 0)
          ? s.balanceG * (1 - absorbed / deficitAbs)
          : s.balanceG;
      }

      return {
        id: s.id,
        name: s.name,
        beforeG: s.balanceG,
        afterG: r2(after, 0),
        beforeT: r2(s.balanceG / s.gPerTonneFuel, 3),
        afterT: r2(after / s.gPerTonneFuel, 3),
        deltaT: r2((after - s.balanceG) / s.gPerTonneFuel, 3),
        status: s.balanceG >= 0 ? 'surplus' : 'deficit',
        intensity: s.intensity,
        intensityApproximated: s.intensityApproximated,
        gPerTonneFuel: s.gPerTonneFuel,
        // 是否被"抽血"（盈余船让出）
        contributedT: s.balanceG > 0 ? r2((s.balanceG - after) / s.gPerTonneFuel, 3) : 0,
        // 是否被"补血"（赤字船吸收）
        receivedT: s.balanceG < 0 && after > s.balanceG
          ? r2((after - s.balanceG) / s.gPerTonneFuel, 3) : 0,
      };
    });

    const sumBefore = group.reduce(function (a, s) { return a + (s.balanceG || 0); }, 0);
    const sumAfter = rows.reduce(function (a, r) { return a + r.afterG; }, 0);

    return {
      rows: rows,
      sumBeforeG: r2(sumBefore, 0),
      sumAfterG: r2(sumAfter, 0),
      // 守恒：分配前后总额应一致（浮点容差）
      conservation: Math.abs(sumAfter - sumBefore) < 1e6,
      // 汇总吨数必须逐船换算后相加：不同船的一「吨」代表不同能量，
      // 用一个统一分母会把低强度船与高强度船混为一谈。
      totalSurplus: r2(surplus.reduce(function (a, x) {
        return a + x.balanceG / x.gPerTonneFuel;
      }, 0), 3),
      totalDeficit: r2(deficit.reduce(function (a, x) {
        return a + (-x.balanceG) / x.gPerTonneFuel;
      }, 0), 3),
      absorbedT: r2(group.reduce(function (a, x) {
        if (x.balanceG >= 0) return a;   // 只看赤字船吸收了多少
        const r = rows.find(function (y) { return y.id === x.id; });
        return a + (r ? (r.afterG - x.balanceG) / x.gPerTonneFuel : 0);
      }, 0), 3),
      totalSurplusG: r2(totalSurplus, 0),
      totalDeficitG: r2(-totalDeficit, 0),
      absorbedG: r2(absorbed, 0),
      coverage: (totalSurplus >= deficitAbs) ? 'full' : 'partial',
      // 说明文字改为按 gCO2eq 描述（同质、不引歧义），吨数由各船行自带
      coverageNote: (totalSurplus >= deficitAbs)
        ? ('盈余足够覆盖全部赤字：吸收 ' + r2(absorbed, 0) +
           ' gCO2eq，所有赤字船归零，盈余船保留 ' +
           r2(totalSurplus - absorbed, 0) + ' gCO2eq' +
           '（约 ' + r2(absorbed / (BASE_INTENSITY * VLSFO_MJ_PER_TONNE), 2) +
           ' tVLSFOe，按基准强度折算）')
        : ('盈余不足以覆盖全部赤字：吸收 ' + r2(absorbed, 0) +
           ' gCO2eq（约 ' + r2(absorbed / (BASE_INTENSITY * VLSFO_MJ_PER_TONNE), 2) +
           ' tVLSFOe），按比例分配——每艘赤字船都改善但未归零'),
    };
  }

  /* ============================================================
   * 三条硬约束检查
   * ============================================================ */
  function checkConstraints(alloc, group) {
    const checks = [];

    // C1：Σ ACB ≥ 0
    const c1 = alloc.sumBeforeG >= 0;
    checks.push({
      id: 'C1',
      rule: '池合计必须为正或零',
      expression: 'Σ ACB ≥ 0',
      valueT: r2(sumTonne(group), 3),
      valueG: r2(alloc.sumBeforeG, 0),
      pass: c1,
    });

    // C2：进池时赤字的船，分配后赤字不得更大
    const deficitShips = alloc.rows.filter(function (r) { return r.beforeG < 0; });
    const c2bad = deficitShips.filter(function (r) { return r.afterG < r.beforeG - 1000; });
    checks.push({
      id: 'C2',
      rule: '进池时赤字的船，分配后赤字不得更大',
      expression: '若 ACB_i < 0，则 ACB_i_after ≥ ACB_i',
      tested: deficitShips.length,
      violations: c2bad.map(function (r) { return r.name; }),
      pass: c2bad.length === 0,
    });

    // C3：进池时盈余的船，分配后不得变成赤字
    const surplusShips = alloc.rows.filter(function (r) { return r.beforeG >= 0; });
    const c3bad = surplusShips.filter(function (r) { return r.afterG < -1000; });
    checks.push({
      id: 'C3',
      rule: '进池时盈余的船，分配后不得变成赤字',
      expression: '若 ACB_i ≥ 0，则 ACB_i_after ≥ 0',
      tested: surplusShips.length,
      violations: c3bad.map(function (r) { return r.name; }),
      pass: c3bad.length === 0,
    });

    return {
      checks: checks,
      allPass: checks.every(function (c) { return c.pass; }),
    };
  }

  /* ============================================================
   * 排除条款检查（一船一期一池 / 不得借用 / 同一验证方）
   * ============================================================ */
  function checkExclusions(group) {
    const ex = POOL.exclusions || {};
    const out = [];

    // 一艘船一个报告期只能进一个池——本模块一次只算一个池，天然满足
    out.push({
      id: 'onePerPeriod',
      rule: ex.onePerPeriod || '一艘船一个报告期只能进一个池',
      pass: true,
      note: '本方案只生成一个池，天然满足',
    });

    // 池内任何船当年不得借用
    const borrowers = group.filter(function (s) { return s.willBorrow; });
    out.push({
      id: 'noBorrowing',
      rule: ex.noBorrowing || '池内任何船当年不得借用',
      pass: borrowers.length === 0,
      violations: borrowers.map(function (s) { return s.name; }),
    });

    // 整个池必须用同一个验证方
    const vers = {};
    group.forEach(function (s) { if (s.verifier) vers[s.verifier] = true; });
    const vList = Object.keys(vers);
    out.push({
      id: 'sameVerifier',
      rule: ex.sameVerifier || '整个池必须用同一个验证方',
      pass: vList.length <= 1,
      verifiers: vList,
      note: vList.length === 0 ? '未提供验证方信息，无法核验' : null,
    });

    return {
      items: out,
      allPass: out.every(function (x) { return x.pass; }),
      unknown: out.filter(function (x) { return x.note && x.pass; }).map(function (x) { return x.id; }),
    };
  }

  /* ============================================================
   * M3.3 多船池化优化
   * ============================================================ */
  Core.implement('M3.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!Array.isArray(i.ships) || i.ships.length < 1) {
      return Core.err('M3.3', 'BAD_INPUT', '需要 ships 数组（至少 1 艘）', {
        expected: 'ships: [{ id, balanceG }] 或 [{ id, deficitVlsfoe }] 或 [{ id, annual }]',
      });
    }

    const ships = normalize(i.ships);
    const unknown = ships.filter(function (s) { return s.balanceG == null; });
    if (unknown.length) {
      return Core.err('M3.3', 'BAD_INPUT',
        '以下船舶无法确定合规余额：' + unknown.map(function (s) { return s.id; }).join('、'), {
          hint: '每艘船需给 balanceG（gCO2eq）或 deficitVlsfoe（tVLSFOe）或 annual（M1.2 结果）',
        });
    }

    const minShips = POOL.minShips || 2;

    T.add({
      id: 'in.ships', label: '船队规模', value: ships.length, unit: '艘',
      source: 'inputs.ships',
      note: '规则库要求池内至少 ' + minShips + ' 艘',
    });

    const surplusShips = ships.filter(function (s) { return s.balanceG > 0; });
    const deficitShips = ships.filter(function (s) { return s.balanceG < 0; });
    const totalG = ships.reduce(function (a, s) { return a + s.balanceG; }, 0);

    T.add({
      id: 'in.surplus', label: '盈余船', value: surplusShips.length, unit: '艘',
      formula: '合计盈余 ' + r2(sumTonne(surplusShips), 3) + ' tVLSFOe（逐船折算后相加）',
      source: '计算',
    });
    T.add({
      id: 'in.deficit', label: '赤字船', value: deficitShips.length, unit: '艘',
      formula: '合计赤字 ' + r2(sumTonne(deficitShips), 3) + ' tVLSFOe（逐船折算后相加）',
      source: '计算',
    });
    T.add({
      id: 'in.total', label: '船队合计余额', value: r2(sumTonne(ships), 3), unit: 'tVLSFOe',
      source: '计算',
      note: 'C1 要求 ≥ 0 才能组成合规池',
    });

    /* ---------- 1. 基准：各自单独交罚金 ---------- */
    const soloPenalty = ships.reduce(function (a, s) {
      return a + (penaltyOf(s) || 0);
    }, 0);

    /* ---------- 2. 全进一池 ---------- */
    const allIn = ships.length >= minShips ? allocate(ships) : null;
    const allInConstraint = allIn ? checkConstraints(allIn, ships) : null;
    const allInExclusion = checkExclusions(ships);

    const poolable = !!(allIn && allInConstraint.allPass && allInExclusion.allPass &&
                        ships.length >= minShips);

    T.add({
      id: 'pool.feasible', label: '可组成合规池', value: poolable ? '是' : '否', unit: null,
      formula: 'C1（Σ≥0）+ 排除条款 + 至少 ' + minShips + ' 艘',
      source: 'regParams.fuelEu.flexibility.pooling',
      note: poolable ? null : (allInConstraint && !allInConstraint.checks[0].pass
        ? '船队合计余额为负，不满足 C1' : '其他前置条件未满足'),
    });

    /* ---------- 3. 池化后罚金 ---------- */
    // 分配后各船余额为负的部分仍要交罚金
    const poolPenalty = allIn ? allIn.rows.reduce(function (a, r) {
      const per = r.gPerTonneFuel ||
        ((r.intensity != null ? r.intensity : BASE_INTENSITY) * VLSFO_MJ_PER_TONNE);
      return a + Math.max(0, -r.afterG) / per * PENALTY_RATE;
    }, 0) : soloPenalty;

    T.add({
      id: 'pen.solo', label: '各自交罚金', value: r2(soloPenalty, 0), unit: 'EUR',
      formula: 'Σ max(0, −ACB_i) ÷ (强度_i × 41,000) × 2400',
      source: '计算',
    });
    T.add({
      id: 'pen.pool', label: '池化后罚金', value: r2(poolPenalty, 0), unit: 'EUR',
      formula: '池内分配后各船仍为负的部分',
      source: '计算',
    });
    T.add({
      id: 'pen.save', label: '池化节省', value: r2(soloPenalty - poolPenalty, 0), unit: 'EUR',
      formula: (soloPenalty - poolPenalty) > 0 ? '池化更省' : '池化无收益',
      source: '计算',
    });

    /* ---------- 4. 最小覆盖集（若只想救某艘船）---------- */
    // 找最小的盈余船集合，能覆盖最大赤字船
    let minimalCover = null;
    if (surplusShips.length && deficitShips.length) {
      const biggest = deficitShips.reduce(function (a, b) {
        return a.balanceG < b.balanceG ? a : b;
      });
      const need = -biggest.balanceG;
      const sorted = surplusShips.slice().sort(function (a, b) {
        return b.balanceG - a.balanceG;
      });
      let acc = 0;
      const picked = [];
      for (let k = 0; k < sorted.length; k++) {
        picked.push(sorted[k]);
        acc += sorted[k].balanceG;
        if (acc >= need) break;
      }
      minimalCover = {
        target: biggest.name,
        targetDeficitT: r2(sumTonne(sorted.filter(function (x) {
          return x.id === biggest.id;
        }), function (x) { return -x.balanceG; }), 3),
        ships: picked.map(function (s) {
          return { id: s.id, name: s.name, surplusT: r2(s.balanceG / s.gPerTonneFuel, 3) };
        }),
        covered: acc >= need,
        usedT: r2(sumTonne(picked, function (x) { return Math.min(x.balanceG, need); }), 3),
        note: acc >= need
          ? '这些船进池即可覆盖「' + biggest.name + '」的赤字'
          : '全部盈余船加起来仍不足以覆盖「' + biggest.name + '」的赤字',
      };
      T.add({
        id: 'minimal', label: '最小覆盖集', value: picked.length, unit: '艘',
        formula: minimalCover.ships.map(function (x) { return x.name; }).join(' + ') +
          ' → 覆盖 ' + biggest.name,
        source: '计算（按盈余降序贪心）',
      });
    }

    /* ---------- 5. 数学事实：单池不劣于分池 ---------- */
    // 三角不等式：Σ|S_g| ≥ |Σ S_g|
    const mathNote = '罚金 = Σ max(0, −Σ_group)。由三角不等式，分成多组时各组赤字绝对值之和 ' +
      '不小于总赤字的绝对值，所以单池的总罚金不会高于任何分池方案。' +
      '分组只在「某些船不愿或不能与另一些船同池」时才有意义。';

    warnings.push({ level: 'info', text: mathNote });

    /* ---------- 6. 排除条款 ---------- */
    allInExclusion.items.forEach(function (x) {
      if (!x.pass) {
        warnings.push({
          level: 'warn',
          text: '排除条款未满足「' + x.rule + '」' +
            (x.violations && x.violations.length ? '：' + x.violations.join('、') : ''),
        });
      }
    });
    if (allInExclusion.unknown.length) {
      warnings.push({
        level: 'info',
        text: '以下条款因缺信息无法核验：' + allInExclusion.unknown.join('、') +
          '（提供 verifier 字段可核验同一验证方）',
      });
    }

    /* ---------- 7. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M3.3 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 8. 返回 ---------- */
    return {
      shipCount: ships.length,
      minShips: minShips,
      ships: ships.map(function (s) {
        return {
          id: s.id, name: s.name,
          balanceT: s.balanceT, status: s.status,
          soloPenaltyEur: r2(penaltyOf(s), 0),
        };
      }),
      totals: {
        surplusT: r2(sumTonne(surplusShips), 3),
        deficitT: r2(sumTonne(deficitShips), 3),
        netT: r2(sumTonne(ships), 3),
        surplusShips: surplusShips.length,
        deficitShips: deficitShips.length,
      },
      poolable: poolable,
      recommendedPool: poolable ? {
        ships: ships.map(function (s) { return s.name; }),
        allocation: allIn,
        constraints: allInConstraint,
        exclusions: allInExclusion,
        coverage: allIn.coverage,
      } : null,
      minimalCover: minimalCover,
      economics: {
        soloPenaltyEur: r2(soloPenalty, 0),
        poolPenaltyEur: r2(poolPenalty, 0),
        savingsEur: r2(soloPenalty - poolPenalty, 0),
        savingsPct: soloPenalty > 0 ? r2((soloPenalty - poolPenalty) / soloPenalty * 100, 2) : 0,
        // 池化的交易成本未计（法规不规定单价）
        note: '未计池化交易成本（协商单价由双方商定，法规无默认值）',
      },
      allocationNote: (POOL.allocationRule || {}).note || null,
      mathNote: mathNote,
      formatted: {
        columns: ['船舶', '进池前 tVLSFOe', '分配后', '变化', '角色'],
        rows: allIn ? allIn.rows.map(function (r) {
          return {
            name: r.name,
            before: r.beforeT,
            after: r.afterT,
            delta: (r.deltaT >= 0 ? '+' : '') + r.deltaT,
            role: r.contributedT > 0 ? '让出 ' + r.contributedT + ' t'
              : (r.receivedT > 0 ? '获得 ' + r.receivedT + ' t' : '—'),
          };
        }) : [],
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
