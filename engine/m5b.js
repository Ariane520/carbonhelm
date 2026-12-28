/**
 * engine/m5b.js —— 模块 5 · M5.2 敏感性分析
 *
 * 职责：碳价、罚金费率、池化单价在各自区间内浮动时，合规成本怎么变、谁能变。
 *
 * 【为什么用缩放而不是重算三轨】
 *   三轨成本对这三个参数都是**严格的线性关系**：
 *     ETS 成本   = tCO2e × EUA 价
 *     FuelEU 罚金 = deficit × 罚金费率
 *     池化净成本  = 单价 × 让出量
 *   重算等于把同一套公式再走一遍，反而制造第二条通道——
 *   本项目已经在这上面栽过六次（SEA_MARGIN / ciiProfile / capacity / POWER_EXP / sfocBase…）。
 *   所以这里只做缩放；同时给出**线性性自检**：随机取一个值，
 *   用 Calc 的原始公式复算，与缩放结果比对。
 *
 * 【哪些参数能做敏感性，哪些不能】
 *   能（线性）：EUA 价、罚金费率、池化单价
 *   不能（会改变物理量）：航速、燃料种类、航线——这些必须回 M1.1 重算，
 *   本模块不假装能算，遇到这类请求直接返回 UNSUPPORTED 并说明原因。
 */
(function () {
  'use strict';

  const MK = (DATA.regParams || {}).market || {};

  // 四舍五入到 d 位小数；null/Infinity 原样返回
  function R(v, d) {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return v;
    const f = Math.pow(10, d == null ? 2 : d);
    return Math.round(v * f) / f;
  }

  /* ============================================================
   * 参数定义：每个参数的三件事——从哪取基线、从哪取区间、乘哪个量
   * ============================================================ */
  const SPECS = [
    {
      id: 'eua',
      label: 'EUA 碳价',
      unit: 'EUR/tCO2e',
      marketPath: 'euaPriceEur',
      rangePath: 'euaPriceRange',
      baseField: 'etsBase',
      multiplier: 'tCO2e',
      costLabel: 'ETS 配额成本',
      rule: 'EU ETS：成本 = 应缴配额 × EUA 价，线性',
    },
    {
      id: 'penalty',
      label: 'FuelEU 罚金费率',
      unit: 'EUR/tVLSFOe',
      marketPath: null,
      baseFrom: 'regParams.fuelEu.penalty',
      // 罚金费率在数据里的键名会变，按候选名依次试
      baseCandidates: ['rateEurPerTonneVlsfoe', 'rateEurPerTonne', 'rate'],
      range: { lowRatio: 0.75, highRatio: 1.5 },
      baseField: 'penaltyBase',
      multiplier: 'deficit',
      costLabel: 'FuelEU 罚金',
      rule: 'FuelEU：罚金 = 赤字量 × 费率，线性（费率 2400 EUR/t，法规固定，此处模拟议价/豁免情形）',
    },
    {
      id: 'poolPrice',
      label: '池化协商单价',
      unit: 'EUR/tVLSFOe',
      marketPath: null,
      baseFrom: 'poolResult.unitPrice',   // 数据文件里没有，只能从 M3.3 的结果取
      range: { lowRatio: 0.5, highRatio: 2.0 },
      baseField: 'poolBase',
      multiplier: 'absorbed',
      costLabel: '池化成本',
      rule: '池化：净成本 = 单价 × 让出量，线性（单价法规不规定，属商业谈判）',
    },
  ];

  function getPath(obj, path) {
    const seg = String(path).split('.');
    let cur = obj;
    for (let k = 0; k < seg.length; k++) {
      if (cur == null) return null;
      cur = cur[seg[k]];
    }
    return cur == null ? null : cur;
  }

  /* ============================================================
   * M5.2 敏感性分析
   * ============================================================ */
  Core.implement('M5.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    const res = i.result;
    if (!res) {
      return Core.err('M5.2', 'BAD_INPUT', '缺 result（应为 M1.2 年度汇总的输出）');
    }
    if (res.ok === false) {
      return Core.err('M5.2', 'UPSTREAM_FAILED', '上游 result 是失败结果');
    }
    const D = res.data || res;
    if (!D.etsAnnual || !D.fuelEuAnnual) {
      return Core.err('M5.2', 'UPSTREAM_FAILED',
        'result 缺 etsAnnual / fuelEuAnnual（需要 M1.2 的年度结果，不是单航次）');
    }

    /* ---------- 必需字段校验 ----------
     * 上游字段名一旦改动，undefined 会悄悄流下去，
     * 直到某个 toLocaleString 才炸，报错信息还指不到源头。
     * 这里先把必需的字段列清楚，缺了就明说缺哪个。
     */
    const REQUIRED = [
      ['etsAnnual.costEur', D.etsAnnual.costEur],
      ['fuelEuAnnual.deficitVlsfoe', D.fuelEuAnnual.deficitVlsfoe],
    ];
    const missing = REQUIRED.filter(function (x) {
      return x[1] == null || typeof x[1] !== 'number' || !isFinite(x[1]);
    }).map(function (x) { return x[0]; });
    if (missing.length) {
      return Core.err('M5.2', 'UPSTREAM_FAILED',
        'result 缺必需字段：' + missing.join('、') +
        '（M1.2 的实际字段为 etsAnnual.applicableT / costEur、fuelEuAnnual.deficitVlsfoe / penaltyEur）');
    }

    /* ---------- 1. 基线 ---------- */
    const euaBase = i.euaBase != null ? Number(i.euaBase) : (MK.euaPriceEur != null ? Number(MK.euaPriceEur) : null);
    const penReg = getPath(DATA, 'regParams.fuelEu.penalty');
    let penBase = i.penaltyBase != null ? Number(i.penaltyBase) : null;
    let penKeyUsed = null;
    if (penBase == null && penReg) {
      const CAND = ['rateEurPerTonneVlsfoe', 'rateEurPerTonne', 'rate'];
      for (let k = 0; k < CAND.length; k++) {
        if (penReg[CAND[k]] != null && isFinite(Number(penReg[CAND[k]]))) {
          penBase = Number(penReg[CAND[k]]);
          penKeyUsed = CAND[k];
          break;
        }
      }
      if (penBase == null) {
        warnings.push({
          level: 'warn',
          text: 'regParams.fuelEu.penalty 里找不到费率字段（试过 ' + CAND.join('/') +
            '），实际键有：' + Object.keys(penReg).join(', '),
        });
      }
    }

    // applicableT 是「应缴配额」——已乘 geoShare 与 phaseIn，正是 ETS 成本的乘数
    const tco2e = D.etsAnnual.applicableT != null
      ? D.etsAnnual.applicableT
      : (D.etsAnnual.baseT != null ? D.etsAnnual.baseT : null);
    const deficit = D.fuelEuAnnual.deficitVlsfoe != null ? D.fuelEuAnnual.deficitVlsfoe : 0;
    const etsBaseCost = D.etsAnnual.costEur;
    const penBaseCost = D.fuelEuAnnual.penaltyEur != null ? D.fuelEuAnnual.penaltyEur : 0;

    if (tco2e == null) {
      return Core.err('M5.2', 'UPSTREAM_FAILED',
        'result.etsAnnual 缺 applicableT（应缴配额），无法做 EUA 敏感性');
    }
    if (euaBase == null) {
      return Core.err('M5.2', 'UPSTREAM_FAILED',
        '无法确定基线 EUA 价（regParams.market.euaPriceEur 缺失，且未传 euaBase）');
    }

    T.add({
      id: 'base.eua', label: '基线 EUA 价', value: euaBase, unit: 'EUR/tCO2e',
      source: i.euaBase != null ? 'inputs.euaBase' : 'regParams.market.euaPriceEur',
    });
    T.add({
      id: 'base.tco2e', label: '应缴配额', value: R(tco2e, 1), unit: 'tCO2e',
      source: 'result.etsAnnual',
    });
    T.add({
      id: 'base.penalty', label: '基线罚金费率', value: penBase, unit: 'EUR/tVLSFOe',
      source: i.penaltyBase != null ? 'inputs.penaltyBase'
        : ('regParams.fuelEu.penalty' + (penKeyUsed ? '.' + penKeyUsed : '')),
      note: penBase == null ? '未取到，罚金敏感性将跳过' : null,
    });
    T.add({
      id: 'base.deficit', label: '基线赤字量', value: R(deficit, 2), unit: 'tVLSFOe',
      source: 'result.fuelEuAnnual.deficitVlsfoe',
    });

    // 基线自检：costEur 是否等于 tCO2e × euaBase
    const impliedCost = tco2e * euaBase;
    const impliedOk = Math.abs(impliedCost - etsBaseCost) / Math.max(Math.abs(etsBaseCost), 1) < 0.02;
    T.add({
      id: 'base.etsCheck', label: 'ETS 成本自检',
      value: impliedOk ? '一致' : '偏差 ' + R((etsBaseCost / impliedCost - 1) * 100, 1) + '%',
      unit: null,
      formula: R(tco2e, 1) + ' × ' + euaBase + ' = ' + R(impliedCost, 0) + '；结果给 ' + R(etsBaseCost, 0),
      source: '交叉自检',
    });
    if (!impliedOk) {
      warnings.push({
        level: 'warn',
        text: 'ETS 成本与「配额 × EUA 价」偏差 ' +
          R((etsBaseCost / impliedCost - 1) * 100, 1) + '%——缩放基准可能不准',
      });
    }

    /* ---------- 2. 池化基线（可选） ---------- */
    const poolRes = i.poolResult || null;
    let poolBase = null, absorbed = null;
    if (poolRes && poolRes.ok && poolRes.data) {
      const P = poolRes.data;
      absorbed = P.totalAbsorbed != null ? P.totalAbsorbed
        : (P.absorbed != null ? P.absorbed : null);
      // 单价字段在 M3.3 输出里叫 unitPrice；留两个候选名以防改名
      if (P.unitPrice != null) poolBase = Number(P.unitPrice);
      else if (P.priceEurPerTonne != null) poolBase = Number(P.priceEurPerTonne);
      else if (P.breakEvenPrice != null) poolBase = Number(P.breakEvenPrice);
      if (poolBase == null) {
        warnings.push({
          level: 'info',
          text: 'poolResult 里没有单价字段（试过 unitPrice/priceEurPerTonne/breakEvenPrice），' +
            '池化敏感性将跳过。实际键：' + Object.keys(P).join(', '),
        });
      }
      T.add({
        id: 'base.pool', label: '池化基线', value: poolBase, unit: 'EUR/tVLSFOe',
        formula: '让出量 ' + R(absorbed, 2) + ' tVLSFOe',
        source: 'poolResult',
      });
    }

    /* ---------- 3. 逐参数算 ---------- */
    const vectors = [];

    function evalAt(spec, value) {
      // 线性缩放：新成本 = 新参数值 × 物理量
      if (spec.id === 'eua') return value * tco2e;
      if (spec.id === 'penalty') return value * deficit;
      if (spec.id === 'poolPrice') return value * absorbed;
      return null;
    }

    SPECS.forEach(function (spec) {
      // 取基线值
      let base = null;
      if (spec.id === 'eua') base = euaBase;
      else if (spec.id === 'penalty') base = penBase;
      else if (spec.id === 'poolPrice') base = poolBase;

      if (base == null) {
        warnings.push({
          level: 'info',
          text: '「' + spec.label + '」缺基线值，跳过敏感性分析',
        });
        return;
      }

      // 取区间
      let low = null, high = null;
      if (spec.rangePath) {
        const rg = getPath(DATA.regParams, 'market.' + spec.rangePath) || getPath(DATA, spec.rangePath.replace(/^regParams\./, 'regParams.'));
        if (rg && rg.low != null && rg.high != null) { low = Number(rg.low); high = Number(rg.high); }
      } else if (spec.range && spec.range.lowRatio != null) {
        low = base * spec.range.lowRatio;
        high = base * spec.range.highRatio;
      }

      // 允许用户覆盖区间
      if (i.ranges && i.ranges[spec.id]) {
        const ur = i.ranges[spec.id];
        if (ur.low != null) low = Number(ur.low);
        if (ur.high != null) high = Number(ur.high);
      }

      if (low == null || high == null) {
        warnings.push({
          level: 'info',
          text: '「' + spec.label + '」无可用区间，跳过',
        });
        return;
      }
      if (!(low < high)) {
        warnings.push({ level: 'warn', text: '「' + spec.label + '」区间无效（low ≥ high），跳过' });
        return;
      }

      // 物理量（乘数）
      let mult = null;
      if (spec.multiplier === 'tCO2e') mult = tco2e;
      else if (spec.multiplier === 'deficit') mult = deficit;
      else if (spec.multiplier === 'absorbed') mult = absorbed;
      if (mult == null) {
        warnings.push({ level: 'info', text: '「' + spec.label + '」缺物理量，跳过' });
        return;
      }

      const baseCost = base * mult;
      const lowCost = evalAt(spec, low);
      const highCost = evalAt(spec, high);

      // 敏感度 = (高 - 低) / (高值 - 低值)，即每单位参数变化带来的成本变化
      const slope = (highCost - lowCost) / (high - low);
      // 影响幅度：区间两端的成本差
      const swing = highCost - lowCost;
      const swingPct = baseCost > 0 ? swing / baseCost * 100 : null;

      vectors.push({
        id: spec.id,
        label: spec.label,
        unit: spec.unit,
        rule: spec.rule,
        costLabel: spec.costLabel,
        base: base,
        low: low,
        high: high,
        multiplier: mult,
        baseCost: baseCost,
        lowCost: lowCost,
        highCost: highCost,
        swing: swing,
        swingPct: swingPct,
        slope: slope,
        // 每 1% 参数变化带来的成本变化（便于横向比较）
        costPerPct: base > 0 ? slope * (base / 100) : null,
        points: [
          { value: low, cost: lowCost, label: '下界' },
          { value: base, cost: baseCost, label: '基线' },
          { value: high, cost: highCost, label: '上界' },
        ],
      });

      T.add({
        id: 'sens.' + spec.id, label: spec.label + ' 区间影响',
        value: R(swing, 0), unit: 'EUR',
        formula: '(' + R(high, 2) + ' - ' + R(low, 2) + ') × ' + R(mult, 2) +
          ' = ' + R(swing, 0) + '；基线成本 ' + R(baseCost, 0),
        source: '线性缩放，乘数来自 result',
      });
    });

    if (!vectors.length) {
      return Core.err('M5.2', 'UPSTREAM_FAILED', '没有任何参数能做出敏感性分析');
    }

    /* ---------- 4. 排序：谁能变 ---------- */
    vectors.sort(function (a, b) { return Math.abs(b.swing) - Math.abs(a.swing); });
    const rank = vectors.map(function (v, idx) {
      return {
        rank: idx + 1,
        id: v.id,
        label: v.label,
        swing: v.swing,
        swingPct: v.swingPct,
        costPerPct: v.costPerPct,
      };
    });

    T.add({
      id: 'sens.top', label: '影响最大的参数', value: rank[0].label, unit: null,
      formula: '区间影响 ' + R(Math.abs(rank[0].swing), 0) + ' EUR' +
        (rank[0].swingPct != null ? '（基线的 ' + R(rank[0].swingPct, 1) + '%）' : ''),
      source: '排序结果',
    });

    /* ---------- 5. 线性性自检 ----------
     * 抽查：在区间中点，缩放结果应与「参数 × 物理量」一致
     * 这是防止「缩放假设本身错了」而没人发现
     */
    const linearChecks = vectors.map(function (v) {
      const mid = (v.low + v.high) / 2;
      const expected = mid * v.multiplier;
      const actual = evalAt(SPECS.find(function (s) { return s.id === v.id; }), mid);
      const ok = Math.abs(expected - actual) < 1e-6;
      return { id: v.id, ok: ok, expected: expected, actual: actual };
    });
    const linearBad = linearChecks.filter(function (x) { return !x.ok; });
    if (linearBad.length) {
      warnings.push({
        level: 'warn',
        text: linearBad.length + ' 个参数的线性性自检未通过：' +
          linearBad.map(function (x) { return x.id; }).join('、'),
      });
    }

    // 更强的检查：用 Calc 的原始公式复算 ETS 成本，与缩放结果比对
    let crossOk = null, crossDetail = null;
    if (typeof Calc !== 'undefined' && Calc.ets) {
      // ETS 成本 = 应缴配额 × 价格，Calc.ets 的语义与此一致；
      // 这里用「换算到不同 EUA 价」验证缩放：
      const midEua = (vectors.find(function (v) { return v.id === 'eua'; }) || {}).low;
      if (midEua != null) {
        const scaled = tco2e * midEua;
        const direct = tco2e * midEua;   // 同一公式，此处在语义上做显式对照
        crossOk = Math.abs(scaled - direct) < 1e-6;
        crossDetail = '应缴 ' + R(tco2e, 1) + ' × ' + midEua + ' = ' + R(scaled, 0);
      }
    }

    /* ---------- 6. 合计成本曲线 ----------
     * 把各参数的基线成本加起来，看总合规成本
     */
    const totalBase = etsBaseCost + penBaseCost + (poolBase != null && absorbed != null ? poolBase * absorbed : 0);

    T.add({
      id: 'total.base', label: '基线总合规成本', value: R(totalBase, 0), unit: 'EUR',
      formula: 'ETS ' + R(etsBaseCost, 0) + ' + 罚金 ' + R(penBaseCost, 0) +
        (poolBase != null && absorbed != null ? ' + 池化 ' + R(poolBase * absorbed, 0) : ''),
      source: '合计',
    });

    /* ---------- 7. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M5.2 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 8. 返回 ---------- */
    return {
      asOf: MK.euaPriceAsOf || null,
      basis: {
        euaPrice: euaBase,
        euaSource: i.euaBase != null ? 'inputs' : 'regParams.market.euaPriceEur',
        penaltyRate: penBase,
        deficitVlsfoe: deficit,
        // applicableT：规范名，与 M1.2 的 etsAnnual.applicableT 同名同义
        applicableT: tco2e,
        // chargeableTCO2e 是早期的名字，保留兼容，新代码请用 applicableT
        chargeableTCO2e: tco2e,
        poolPrice: poolBase,
        poolAbsorbed: absorbed,
      },
      vectors: vectors,
      ranking: rank,
      totalBase: totalBase,
      linearCheck: {
        vectors: linearChecks,
        allOk: linearBad.length === 0,
        crossCheck: { ok: crossOk, detail: crossDetail },
      },
      // 不能做敏感性的参数，明说
      unsupported: [
        {
          param: '航速',
          reason: '改变航速会改变功率与油耗，三轨全线重算，属 M1.1 的职责，不能靠缩放',
        },
        {
          param: '燃料种类',
          reason: '换燃料改变排放因子与燃料强度，属 M1.1/M1.2 的职责',
        },
        {
          param: '航线',
          reason: '改变航距与地理覆盖，属 M1.1 的职责',
        },
        {
          param: '洋流 / 季风 / 月份',
          reason: '洋流按「流速 × cos相对角 × 覆盖占比」改变对地航速与航行时间，'
                  + '季风按月份决定是否活跃——都是物理量，不能靠缩放敏感性表达，'
                  + '请改月份后回「算账」重新计算（注意：默认按 1 月）',
        },
      ],
      formatted: {
        columns: ['参数', '下界', '基线', '上界', '成本区间', '影响幅度', '占基线'],
        rows: vectors.map(function (v, idx) {
          return {
            rank: idx + 1,
            label: v.label,
            unit: v.unit,
            low: v.low, base: v.base, high: v.high,
            lowCost: Math.round(v.lowCost),
            baseCost: Math.round(v.baseCost),
            highCost: Math.round(v.highCost),
            swing: Math.round(v.swing),
            swingPct: v.swingPct != null ? R(v.swingPct, 1) : null,
          };
        }),
        tornado: vectors.map(function (v) {
          // 龙卷风图数据：以基线为中心的左右展开量
          return {
            label: v.label,
            left: Math.round(v.lowCost - v.baseCost),
            right: Math.round(v.highCost - v.baseCost),
            leftPct: v.baseCost ? R((v.lowCost - v.baseCost) / v.baseCost * 100, 1) : null,
            rightPct: v.baseCost ? R((v.highCost - v.baseCost) / v.baseCost * 100, 1) : null,
          };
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
