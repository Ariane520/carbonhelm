/**
 * engine/m3d.js —— 模块 3 · M3.4 建议生成（规则引擎）
 *
 * 【为什么不用 AI】
 * engineRules.ruleEngine.principle 写得很直白：
 *   「每条建议必须能回溯到具体数字。合规领域确定性优于智能——
 *    AI 只在自然语言到结构化参数这一处用，计算与建议全部走规则。」
 * 所以这里是 10 条硬编码规则，每条都能指出它读了哪个数、比了什么、得什么结论。
 *
 * 【规则库与代码的分工】
 * 规则库（engineRules.ruleEngine.rules）定义「说什么、什么优先级、证据来源」。
 * 本文件定义「怎么判」（每条规则的判定函数）。
 * 两者按 id 一一对应，验证会检查数量与 id 是否齐全——少了立刻报错。
 *
 * 【反模式是硬检查】
 * 规则库列了 4 条反模式（不许笼统建议、不许提议降速不提运力、不许跨轨相加、
 * 不许无实测值时承诺精度）。本模块生成建议后逐条自检，命中就报错。
 */
(function () {
  'use strict';

  const RE = DATA.engineRules.ruleEngine || {};
  const RULES = RE.rules || [];
  const ANTI = RE.antiPatterns || [];

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 文案模板填数：把 {diff} 这类占位符替换成实际值
   * ============================================================ */
  function fill(tpl, vars) {
    return String(tpl).replace(/\{(\w+)\}/g, function (m, k) {
      const v = vars[k];
      if (v == null) return '—';
      if (typeof v === 'number') {
        return Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 })
          : (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
      }
      return String(v);
    });
  }

  /* ============================================================
   * 从上下文里把各轨数据取出来（一次取好，规则函数只读）
   * ============================================================ */
  function buildFacts(ctx) {
    const out = { ok: false, missing: [] };

    // 三轨结果：M1.1 或 M1.2
    let d = null, isVoyage = false;
    if (ctx.result && ctx.result.ok !== undefined) {
      if (!ctx.result.ok) { out.missing.push('result（传入了失败的结果）'); return out; }
      d = ctx.result.data;
    } else if (ctx.result && ctx.result.data) {
      d = ctx.result.data;
    } else if (ctx.result) {
      d = ctx.result;
    }
    if (!d) { out.missing.push('result'); return out; }

    isVoyage = !!(d.ship && d.voyage);

    // ETS
    const etsSrc = isVoyage ? d.ets : d.etsAnnual;
    out.ets = {
      costEur: etsSrc ? etsSrc.costEur : null,
      applicableT: etsSrc ? etsSrc.applicableT : null,
      phaseIn: etsSrc ? etsSrc.phaseIn : null,
      geoShare: etsSrc ? etsSrc.geoShare : null,
      iceClassReduction: etsSrc ? etsSrc.iceClassReduction : null,
    };

    // FuelEU
    const feSrc = isVoyage ? d.fuelEu : d.fuelEuAnnual;
    out.fuelEu = {
      intensity: feSrc ? feSrc.intensity : null,
      limit: feSrc ? feSrc.limit : null,
      diff: (feSrc && feSrc.intensity != null && feSrc.limit != null)
        ? r2(feSrc.intensity - feSrc.limit, 3) : null,
      balanceG: feSrc ? (feSrc.balanceG != null ? feSrc.balanceG
        : (feSrc.complianceBalanceG != null ? feSrc.complianceBalanceG : null)) : null,
      compliant: feSrc ? feSrc.compliant : null,
      deficitVlsfoe: feSrc ? feSrc.deficitVlsfoe : null,
      penaltyEur: feSrc ? feSrc.penaltyEur : null,
      rfnboApplied: feSrc ? !!feSrc.rfnboApplied : false,
    };

    // CII
    const ciiSrc = isVoyage ? d.cii : d.ciiAnnual;
    out.cii = {
      rating: ciiSrc ? ciiSrc.rating : null,
      ratio: ciiSrc ? ciiSrc.ratio : null,
      attained: ciiSrc ? ciiSrc.attainedCii : null,
      required: ciiSrc ? ciiSrc.requiredCii : null,
      unavailableReason: ciiSrc ? ciiSrc.unavailableReason : null,
    };

    // 船与航次
    out.ship = {
      category: isVoyage ? d.ship.category : d.vessel.category,
      size: isVoyage ? d.ship.size : d.vessel.size,
      vDesign: isVoyage ? (d.ship.engine ? d.ship.engine.vDesign : null)
        : d.vessel.vDesignInput,
      iceClass: isVoyage ? null : d.vessel.iceClass,
    };
    out.voyage = {
      routeId: isVoyage ? d.voyage.routeId : (d.legs && d.legs[0] ? d.legs[0].routeId : null),
      fuel: isVoyage ? (d.voyage.fuel ? d.voyage.fuel.id : null)
        : (d.legs && d.legs[0] ? d.legs[0].fuelId : null),
      speedKn: isVoyage ? d.voyage.speedKn : (d.legs && d.legs[0] ? d.legs[0].speedKn : null),
      days: isVoyage ? d.voyage.days
        : (d.legs || []).reduce(function (a, l) {
            return a + (l.ok ? (l.days || 0) * (l.times || 1) : 0);
          }, 0),
      fuelT: isVoyage ? d.voyage.fuelT : d.period.totalFuelT,
      distanceNm: isVoyage ? d.voyage.distanceNm : d.period.totalDistanceNm,
    };

    // 船型 CII 剖面（用于 R08 的降速判断）
    out.isVoyage = isVoyage;
    out.year = isVoyage ? d.voyage.year : d.period.year;
    out.raw = d;
    out.ok = true;
    return out;
  }

  /* ============================================================
   * 十条规则的可执行判定
   * 每条返回 { matched, vars } —— vars 用于填文案模板
   * ============================================================ */
  const EVALUATORS = {
    // R01 FuelEU 结构性赤字（强度超限 >10）
    R01: function (F, ctx) {
      const over = F.fuelEu.intensity != null && F.fuelEu.limit != null
        ? F.fuelEu.intensity - F.fuelEu.limit : null;
      const matched = F.fuelEu.compliant === false && over != null && over > 10;
      return {
        matched: matched,
        vars: { diff: r2(over, 2), intensity: r2(F.fuelEu.intensity, 2), limit: r2(F.fuelEu.limit, 2) },
        read: [
          { field: 'fuelEu.compliant', value: F.fuelEu.compliant, expect: 'false' },
          { field: 'intensity − limit', value: r2(over, 3), expect: '> 10' },
        ],
      };
    },

    // R02 CII 评为 E
    R02: function (F, ctx) {
      const matched = F.cii.rating === 'E';
      return {
        matched: matched,
        vars: { ratio: r2(F.cii.ratio, 3), attained: r2(F.cii.attained, 3), required: r2(F.cii.required, 3) },
        read: [{ field: 'cii.rating', value: F.cii.rating, expect: "'E'" }],
      };
    },

    // R03 连续三年 D（需要历史评级）
    R03: function (F, ctx) {
      const hist = (ctx.history && Array.isArray(ctx.history.lastTwoYearsCii))
        ? ctx.history.lastTwoYearsCii : null;
      const matched = !!(hist && F.cii.rating === 'D' &&
        hist.filter(function (x) { return x === 'D' || x === 'E'; }).length >= 1);
      const n = hist ? hist.filter(function (x) { return x === 'D' || x === 'E'; }).length + 1 : null;
      return {
        matched: matched,
        vars: { n: n, history: hist ? hist.join(' → ') : '未提供' },
        read: [
          { field: 'cii.rating', value: F.cii.rating, expect: "'D'" },
          { field: 'history.lastTwoYearsCii', value: hist ? hist.join(',') : null, expect: '含 D 或 E' },
        ],
        note: hist ? null : '未提供历史评级（history.lastTwoYearsCii），无法判断是否连续',
      };
    },

    // R04 FuelEU 有盈余
    R04: function (F, ctx) {
      const matched = F.fuelEu.compliant === true &&
        F.fuelEu.balanceG != null && F.fuelEu.balanceG > 0;
      return {
        matched: matched,
        vars: { bal: F.fuelEu.balanceG != null ? Math.round(F.fuelEu.balanceG) : null },
        read: [
          { field: 'fuelEu.compliant', value: F.fuelEu.compliant, expect: 'true' },
          { field: 'complianceBalanceG', value: F.fuelEu.balanceG, expect: '> 0' },
        ],
      };
    },

    // R05 进出欧盟航次按 50% 计入 ETS
    R05: function (F, ctx) {
      const matched = F.ets.geoShare != null && Math.abs(F.ets.geoShare - 0.5) < 1e-9;
      return {
        matched: matched,
        vars: { geoShare: F.ets.geoShare, applicable: r2(F.ets.applicableT, 1) },
        read: [{ field: 'ets.geoShare', value: F.ets.geoShare, expect: '=== 0.5' }],
        note: matched ? '数据库里同起讫港的替代路径见 routes（用 M2.4 的 routeOnly 可自动比对）' : null,
      };
    },

    // R06 VLSFO + 不合规（燃料本身的结构性问题）
    R06: function (F, ctx) {
      const matched = F.voyage.fuel === 'vlsfo' && F.fuelEu.compliant === false;
      const f = DATA.fuels.items.find(function (x) { return x.id === 'vlsfo'; });
      return {
        matched: matched,
        vars: {
          wtw: f ? r2(f.wtwAr4, 2) : null,
          limit: r2(F.fuelEu.limit, 2),
          intensity: r2(F.fuelEu.intensity, 2),
        },
        read: [
          { field: 'voyage.fuel', value: F.voyage.fuel, expect: "'vlsfo'" },
          { field: 'fuelEu.compliant', value: F.fuelEu.compliant, expect: 'false' },
        ],
      };
    },

    // R07 LNG 奥托循环的甲烷逃逸
    R07: function (F, ctx) {
      const matched = F.voyage.fuel === 'lng_otto';
      const f = DATA.fuels.items.find(function (x) { return x.id === 'lng_otto'; });
      const slip = f ? (f.ch4SlipRegulatory != null ? f.ch4SlipRegulatory : f.ch4Slip) : null;
      // AR5 与 AR4 的甲烷权重差
      const g5 = DATA.regParams.gwp.ets, g4 = DATA.regParams.gwp.fuelEu;
      let diff = null;
      if (f && F.voyage.fuelT) {
        const ch4T = F.voyage.fuelT * ((f.ch4Ef || 0) + (slip || 0));
        const energyMj = F.voyage.fuelT * f.lcvEu;
        diff = r2((g5.CH4 - g4.CH4) * ch4T * 1e6 / energyMj, 3);
      }
      return {
        matched: matched,
        // 模板里已经写了「{slip}%」；这里再拼 % 会出「3.5%%」（实测）→ 只给数值
        vars: { slip: slip != null ? r2(slip * 100, 2) : null, diff: diff },
        read: [
          { field: 'voyage.fuel', value: F.voyage.fuel, expect: "'lng_otto'" },
          { field: 'fuels.ch4SlipRegulatory', value: slip, expect: '> 0' },
        ],
      };
    },

    // R08 已降速
    R08: function (F, ctx) {
      const vD = F.ship.vDesign;
      const sp = F.voyage.speedKn;
      const matched = !!(vD && sp && sp < vD * 0.8);
      const pct = matched ? r2(sp / vD * 100, 1) : null;
      // P ∝ V^2.9（本引擎用的指数，规则库文案写的是 V³，取引擎的 2.9 更准）
      const exp = (Scale && Scale.PHYS) ? Scale.PHYS.POWER_EXP : 2.9;
      const fuelPct = matched ? r2((1 - Math.pow(sp / vD, exp)) * 100, 1) : null;
      const dayPct = matched ? r2((vD / sp - 1) * 100, 1) : null;
      return {
        matched: matched,
        vars: { pct: pct, fuelPct: fuelPct, dayPct: dayPct, speed: r2(sp, 1), vDesign: r2(vD, 1) },
        read: [
          { field: 'voyage.speedKn', value: r2(sp, 2), expect: '< vDesign × 0.8' },
          { field: 'ship.vDesign', value: r2(vD, 2), expect: null },
        ],
        note: matched ? '油耗降幅按本引擎的 P ∝ V^2.9 计算；运力影响必须同时看天数增幅' : null,
      };
    },

    // R09 停泊能耗
    R09: function (F, ctx) {
      const berth = F.raw.period ? F.raw.period.berthEnergyMj : null;
      const hasPower = ctx.context && ctx.context.portHasShorePower;
      const matched = !!(berth > 0 && hasPower);
      return {
        matched: matched,
        vars: { berth: berth ? Math.round(berth) : 0 },
        read: [
          { field: 'period.berthEnergyMj', value: berth, expect: '> 0' },
          { field: 'context.portHasShorePower', value: hasPower, expect: 'true' },
        ],
        note: berth > 0 && !hasPower
          ? '停泊能耗存在，但未提供港口岸电信息（context.portHasShorePower）'
          : null,
      };
    },

    // R10 冰级船 ETS 减免
    R10: function (F, ctx) {
      const matched = F.ship.iceClass === true ||
        (F.ets.iceClassReduction != null && F.ets.iceClassReduction > 0);
      return {
        matched: matched,
        vars: { reduction: F.ets.iceClassReduction != null
          ? r2(F.ets.iceClassReduction * 100, 1) + '%' : '5%' },
        read: [
          { field: 'vessel.iceClass', value: F.ship.iceClass, expect: 'true' },
          { field: 'ets.iceClassReduction', value: F.ets.iceClassReduction, expect: '> 0' },
        ],
      };
    },
  };

  /* ============================================================
   * 反模式自检
   * ============================================================ */
  function checkAntiPatterns(suggestions) {
    const issues = [];
    const texts = suggestions.map(function (s) { return s.text; }).join(' ');

    // AP1：不许笼统「建议换 LNG」不区分机型
    const lngMention = /换\s*LNG|改用\s*LNG|转\s*LNG/i.test(texts);
    const hasOtto = /奥托|Otto/i.test(texts);
    const hasDiesel = /Diesel|柴油循环|高压喷射/i.test(texts);
    if (lngMention && !(hasOtto || hasDiesel)) {
      issues.push({
        id: 'AP1',
        rule: ANTI[0] || '不给「建议换 LNG」这类不区分机型的笼统建议',
        violated: true,
        detail: '出现的建议提及 LNG 但未区分 Otto / Diesel 机型',
      });
    } else {
      issues.push({ id: 'AP1', rule: ANTI[0] || '', violated: false });
    }

    // AP2：不许提降速不说运力影响
    const speedMention = /降速|减速|降低航速/.test(texts);
    const hasDays = /天|运力|航次时间/.test(texts);
    if (speedMention && !hasDays) {
      issues.push({
        id: 'AP2',
        rule: ANTI[1] || '不给「建议降速」而不提运力影响',
        violated: true,
        detail: '提及降速但未说明航次天数/运力的影响',
      });
    } else {
      issues.push({ id: 'AP2', rule: ANTI[1] || '', violated: false });
    }

    // AP3：不许跨轨相加（tCO2e 与 gCO2eq/MJ 不能加）
    // 检查：建议文本里有没有把"tCO2e"和"gCO2eq/MJ"放在同一个加法里
    const crossAdd = /tCO2e[^。；]{0,40}[+＋][^。；]{0,40}gCO2eq\/MJ|gCO2eq\/MJ[^。；]{0,40}[+＋][^。；]{0,40}tCO2e/.test(texts);
    if (crossAdd) {
      issues.push({
        id: 'AP3',
        rule: ANTI[2] || '不给跨轨相加的数字',
        violated: true,
        detail: 'tCO2e 与 gCO2eq/MJ 出现在同一个加法里',
      });
    } else {
      issues.push({ id: 'AP3', rule: ANTI[2] || '', violated: false });
    }

    // AP4：不许无实测值时承诺精度
    const precision = /精度\s*[±+\-]?\s*\d|±\s*\d+%/.test(texts);
    if (precision) {
      issues.push({
        id: 'AP4',
        rule: ANTI[3] || '不在没有用户实测值时给「精度 ±5%」的承诺',
        violated: true,
        detail: '出现了精度承诺',
      });
    } else {
      issues.push({ id: 'AP4', rule: ANTI[3] || '', violated: false });
    }

    return {
      items: issues,
      violations: issues.filter(function (x) { return x.violated; }),
      allPass: issues.every(function (x) { return !x.violated; }),
    };
  }

  /* ============================================================
   * M3.4 建议生成
   * ============================================================ */
  Core.implement('M3.4', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!RULES.length) {
      return Core.err('M3.4', 'UPSTREAM_FAILED', '规则库缺 ruleEngine.rules');
    }

    // 规则库与代码必须一一对应
    const definedIds = RULES.map(function (r) { return r.id; }).sort();
    const implementedIds = Object.keys(EVALUATORS).sort();
    const missingImpl = definedIds.filter(function (x) { return implementedIds.indexOf(x) < 0; });
    const extraImpl = implementedIds.filter(function (x) { return definedIds.indexOf(x) < 0; });
    if (missingImpl.length || extraImpl.length) {
      return Core.err('M3.4', 'INTERNAL',
        '规则库与代码不对应' +
        (missingImpl.length ? '；缺实现：' + missingImpl.join(',') : '') +
        (extraImpl.length ? '；多余实现：' + extraImpl.join(',') : ''), {
          rulesInDb: definedIds, rulesInCode: implementedIds,
        });
    }

    T.add({
      id: 'in.rules', label: '规则库', value: RULES.length, unit: '条',
      source: 'engineRules.ruleEngine.rules',
      note: '代码实现 ' + implementedIds.length + ' 条，一一对应',
    });

    /* ---------- 1. 取事实 ---------- */
    const F = buildFacts(i);
    if (!F.ok) {
      return Core.err('M3.4', 'BAD_INPUT',
        '缺少必要输入：' + F.missing.join('、'), {
          expected: 'result: Core.run("M1.1" 或 "M1.2", {...})',
        });
    }

    T.add({
      id: 'in.result', label: '三轨结果', value: F.isVoyage ? '单航次' : '年度',
      unit: null, source: 'result.data',
      note: 'ETS €' + (F.ets.costEur != null ? Math.round(F.ets.costEur).toLocaleString() : '—') +
        ' / 强度 ' + r2(F.fuelEu.intensity, 2) + ' / CII ' + (F.cii.rating || '不可用'),
    });

    /* ---------- 2. 逐条匹配 ---------- */
    const matched = [];
    const unmatched = [];

    RULES.forEach(function (rule) {
      const ev = EVALUATORS[rule.id];
      let res;
      try {
        res = ev(F, i);
      } catch (err) {
        res = { matched: false, vars: {}, read: [], note: '判定异常：' + err.message };
      }

      const item = {
        id: rule.id,
        priority: rule.priority,
        matched: !!res.matched,
        when: rule.when,
        then: rule.then,
        text: res.matched ? fill(rule.then, res.vars) : null,
        evidence: rule.evidence,
        read: res.read || [],
        vars: res.vars || {},
        note: res.note || null,
      };

      if (res.matched) matched.push(item); else unmatched.push(item);
    });

    T.add({
      id: 'matched', label: '命中规则', value: matched.length + '/' + RULES.length, unit: '条',
      formula: matched.map(function (x) { return x.id; }).join(',') || '无',
      source: '计算',
    });

    /* ---------- 3. 按优先级排序 ---------- */
    matched.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id.localeCompare(b.id);
    });

    /* ---------- 4. 反模式自检 ---------- */
    const ap = checkAntiPatterns(matched);
    T.add({
      id: 'antipattern', label: '反模式自检', value: ap.allPass ? '通过' : '命中 ' + ap.violations.length,
      unit: null, formula: '4 条反模式逐条检查',
      source: 'engineRules.ruleEngine.antiPatterns',
    });
    ap.violations.forEach(function (v) {
      warnings.push({ level: 'warn', text: '反模式命中 ' + v.id + '：' + v.detail });
    });

    /* ---------- 5. 未命中规则的说明 ---------- */
    const withNote = unmatched.filter(function (x) { return x.note; });
    if (withNote.length) {
      warnings.push({
        level: 'info',
        text: withNote.length + ' 条规则因缺上下文无法判定：' +
          withNote.map(function (x) { return x.id + '（' + x.note.slice(0, 24) + '）'; }).join('；'),
      });
    }

    /* ---------- 6. 汇总：最紧急的一条 ---------- */
    const top = matched.length ? matched[0] : null;
    T.add({
      id: 'top', label: '最紧急建议', value: top ? top.id : '无', unit: null,
      formula: top ? top.text.slice(0, 40) : '当前无命中规则，三轨状态正常',
      source: '按优先级排序取第一条',
    });

    /* ---------- 7. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M3.4 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 8. 返回 ---------- */
    return {
      facts: {
        isVoyage: F.isVoyage,
        year: F.year,
        ets: F.ets,
        fuelEu: F.fuelEu,
        cii: F.cii,
        ship: F.ship,
        voyage: F.voyage,
      },
      suggestions: matched.map(function (x) {
        return {
          id: x.id, priority: x.priority,
          text: x.text, evidence: x.evidence,
          read: x.read, note: x.note,
        };
      }),
      matchedRules: matched.map(function (x) { return x.id; }),
      unmatched: unmatched.map(function (x) {
        return { id: x.id, when: x.when, note: x.note };
      }),
      antiPatterns: ap,
      summary: {
        total: RULES.length,
        matched: matched.length,
        unmatched: unmatched.length,
        topPriority: top ? { id: top.id, text: top.text } : null,
        text: matched.length
          ? ('命中 ' + matched.length + ' 条规则，最紧急的是 ' + top.id + '：' + top.text)
          : '当前三轨无触发规则，状态正常',
      },
      disclaimer: RE.disclaimer || null,
      principle: RE.principle || null,
      formatted: {
        rows: matched.map(function (x) {
          return {
            id: x.id,
            priority: x.priority,
            text: x.text,
            evidence: x.evidence,
            readText: x.read.map(function (r) {
              return r.field + ' = ' + (r.value == null ? '—' : r.value) +
                (r.expect ? '（要求 ' + r.expect + '）' : '');
            }).join('；'),
          };
        }),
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
