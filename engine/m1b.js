/**
 * engine/m1b.js —— 模块 1 · M1.2 年度汇总
 *
 * 核心难点（engineRules.annualAggregation.aggregationRules 已写明）：
 *   FuelEU 的年度强度必须按【能量加权】：
 *     正确：Σ(WtW_i × energy_i) ÷ Σ(energy_i)
 *     错误：对航次强度取算术平均 —— 会让短航次权重过高
 *
 * 另有两个容易混的口径：
 *   · 强度用【全部能量】做分母（不按 geoShare 打折）
 *   · 余额用【计入能量】（geoShare 加权后）
 *   两者分母不同，不能混。
 *
 * 依赖：Core.run('M1.1') 逐航次计算，保证与单航次口径完全一致。
 */
(function () {
  'use strict';

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * M1.2 年度汇总
   * ============================================================ */
  Core.implement('M1.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 校验 ---------- */
    const v = i.vessel || {};
    const vmiss = [];
    if (!v.category) vmiss.push('vessel.category');
    if (v.size == null && v.dwt == null && v.gt == null && v.ceu == null && v.laneMetres == null) {
      vmiss.push('vessel.size');
    }
    if (!Array.isArray(i.voyages) || !i.voyages.length) vmiss.push('voyages（至少一个航次）');
    if (!i.year) vmiss.push('year（报告期年度）');
    if (vmiss.length) {
      return Core.err('M1.2', 'BAD_INPUT', '缺少必填输入：' + vmiss.join('、'), {
        expected: ['vessel{category,size,buildYear}', 'voyages[{routeId,fuel,speedKn,month,times,laden}]',
                   'year', 'berthEnergyMj?', 'iceClass?', 'isRfnbo?'],
        missing: vmiss,
      });
    }

    const year = Number(i.year);
    // 入口在顶层（按模块定义），但出口 data.vessel.iceClass 放在 vessel 里。
    // 用户从出口反推入口容易写成 vessel.iceClass，这里做容错，顶层优先。
    const iceClass = !!(i.iceClass || (i.vessel && i.vessel.iceClass));
    const isRfnbo = !!(i.isRfnbo || (i.vessel && i.vessel.isRfnbo));
    const berthEnergyMj = Number(i.berthEnergyMj) || 0;

    T.add({
      id: 'in.vessel', label: '船舶', value: v.category + ' ' + Number(v.size).toLocaleString() +
        ' ' + (v.sizeBasis || 'DWT'), source: 'shipTypes',
    });
    T.add({
      id: 'in.year', label: '报告期年度', value: year, unit: '年',
      note: '决定 phaseIn（ETS）与 Z 因子（CII）',
      source: 'regParams.ets.phaseIn / cii.reductionFactors',
    });
    T.add({
      id: 'in.voyageCount', label: '航次条目', value: i.voyages.length, unit: '条',
      note: '每条可选 times 字段表示该航线跑几趟',
      source: 'inputs.voyages（调用方传入）',
    });

    /* ---------- 2. 逐航次调用 M1.1 ---------- */
    const legs = [];
    let runCount = 0;
    i.voyages.forEach(function (vg, idx) {
      const times = Math.max(1, Number(vg.times) || 1);
      const isLaden = vg.laden !== false;   // 默认重载
      const sub = {
        category: v.category,
        size: v.size, dwt: v.dwt, gt: v.gt, ceu: v.ceu, laneMetres: v.laneMetres,
        routeId: vg.routeId,
        fuel: vg.fuel || v.fuel || 'vlsfo',
        speedKn: vg.speedKn, fuelTpd: vg.fuelTpd,
        // 真实船参数：vessel 或单个航次都可覆盖推算值
        smcr: vg.smcr != null ? vg.smcr : v.smcr,
        vDesign: vg.vDesign != null ? vg.vDesign : v.vDesign,
        // 未指定月份按 1 月，与 M1.1 保持一致（见 m1.js 同处说明）
        month: (vg.month != null && vg.month !== '') ? vg.month : 1,
        year: year,
        buildYear: vg.buildYear != null ? vg.buildYear : v.buildYear,
        iceClass: iceClass, isRfnbo: isRfnbo,
        euaPrice: i.euaPrice,
        scenario: vg.scenario || i.scenario,   // 情景假设：航次可覆盖，否则用年度级
        assumptions: i.assumptions,
      };
      const r = Core.run('M1.1', sub);
      if (!r.ok) {
        legs.push({
          index: idx, routeId: vg.routeId, times: times, ok: false,
          error: r.code + '：' + r.message,
        });
        warnings.push({
          level: 'warn',
          text: `第 ${idx + 1} 个航次（${vg.routeId}）计算失败：${r.code} ${r.message}，已从汇总中排除`,
        });
        return;
      }
      const d = r.data;
      runCount += times;
      legs.push({
        index: idx, routeId: vg.routeId, times: times, ok: true, laden: isLaden,
        routeName: d.voyage.routeName,
        // 该航次条目实际用的月份（年度环境影响汇总按它区分「哪个月的地理状况」）
        month: (vg.month != null && vg.month !== '') ? vg.month : 1,
        // 记录 M1.1 实际用的船属性——汇总时一律同源，不得自行重算。
        // 船的属性（capacity / ciiProfile / dimensions）只有一个来源：M1.1 的推算结果。
        ciiProfile: (d.ship && d.ship.ciiProfile) ? d.ship.ciiProfile : null,
        capacity: (d.ship && d.ship.capacity) ? d.ship.capacity : null,
        distanceNm: d.voyage.distanceNm,
        fuelId: d.voyage.fuel.id,
        speedKn: d.voyage.speedKn,
        days: d.voyage.days,
        fuelT: d.voyage.fuelT,
        // 三轨单航次值（乘 times 前）
        co2T: d.emissions.co2T,
        ttwCo2eAr5: d.emissions.ttwCo2eAr5,
        wtwCo2eAr4: d.emissions.wtwCo2eAr4,
        energyMj: d.fuelEu ? d.fuelEu.energyMj : null,
        feIntensity: d.fuelEu ? d.fuelEu.intensity : null,
        feEnergyInScope: d.fuelEu ? d.fuelEu.energyInScope : null,
        etsApplicableT: d.ets ? d.ets.applicableT : null,
        etsCostEur: d.ets ? d.ets.costEur : null,
        ciiCo2T: d.cii ? d.cii.co2T : null,
        // 时间与油耗的分段构成（来自 M1.1，只透传不重算）
        // 咽喉本轮已纳入计算，年度也能看到「多少时间/油花在运河与海峡上」
        seaHours: d.voyage.seaHours != null ? d.voyage.seaHours : null,
        seaNm: d.voyage.seaNm != null ? d.voyage.seaNm : null,
        transitHours: d.voyage.transitHours != null ? d.voyage.transitHours : 0,
        transitNm: d.voyage.transitNm != null ? d.voyage.transitNm : 0,
        transitFuelT: d.voyage.transitFuelT != null ? d.voyage.transitFuelT : 0,
        seaFuelT: d.voyage.seaFuelT != null ? d.voyage.seaFuelT : null,
        transits: d.voyage.transits || [],
        // 该航次条目（M1.1）按自己月份取到的环境分解（洋流/季风/风带/冰区/阻力）。
        // 年度侧的 environment 汇总就从这里加权得出，不再是空的。
        environment: d.environment || null,
        warnings: d.warnings || [],
      });
    });

    const okLegs = legs.filter(function (x) { return x.ok; });

    /* ---------- 年度时间与油耗构成（跨航次汇总） ----------
     * 咽喉本轮已纳入计算，年度也应当能看到「多少时间/油花在运河与海峡上」。
     * 逐航次乘 times 后求和，不重算。
     */
    let sumSeaHours = 0, sumTransitHours = 0, sumTransitNm = 0;
    let sumSeaFuelT = 0, sumTransitFuelT = 0;
    const transitByChokepoint = {};
    okLegs.forEach(function (L) {
      const t = L.times || 1;
      sumSeaHours += (L.seaHours || 0) * t;
      sumTransitHours += (L.transitHours || 0) * t;
      sumTransitNm += (L.transitNm || 0) * t;
      sumSeaFuelT += (L.seaFuelT || 0) * t;
      sumTransitFuelT += (L.transitFuelT || 0) * t;
      (L.transits || []).forEach(function (tr) {
        if (!transitByChokepoint[tr.id]) {
          transitByChokepoint[tr.id] = {
            id: tr.id, name: tr.name, hours: 0, nm: 0, fuelT: 0,
            speedLimitKn: tr.speedLimitKn, runs: 0,
          };
        }
        const agg = transitByChokepoint[tr.id];
        agg.hours += (tr.hours || 0) * t;
        agg.nm += (tr.distanceNm || 0) * t;
        agg.fuelT += (tr.fuelT || 0) * t;
        agg.runs += t;
      });
    });
    const timeComposition = {
      seaHours: r2(sumSeaHours, 1),
      transitHours: r2(sumTransitHours, 1),
      transitNm: r2(sumTransitNm, 1),
      seaFuelT: r2(sumSeaFuelT, 1),
      transitFuelT: r2(sumTransitFuelT, 1),
      totalHours: r2(sumSeaHours + sumTransitHours, 1),
      totalDays: r2((sumSeaHours + sumTransitHours) / 24, 2),
      transits: Object.keys(transitByChokepoint).map(function (k) {
        const x = transitByChokepoint[k];
        return {
          id: x.id, name: x.name, runs: x.runs,
          hoursPerRun: r2(x.hours / Math.max(1, x.runs), 1),
          hoursTotal: r2(x.hours, 1),
          nmTotal: r2(x.nm, 1),
          fuelTTotal: r2(x.fuelT, 1),
          speedLimitKn: x.speedLimitKn,
        };
      }),
      note: '咽喉通过段的时间与油耗按限速单算，不与海上段混',
    };
    if (sumTransitHours > 0) {
      T.add({
        id: 'agg.transit', label: '咽喉通过（全年）',
        value: r2(sumTransitHours, 1), unit: 'h',
        formula: Object.keys(transitByChokepoint).map(function (k) {
          const x = transitByChokepoint[k];
          return x.name + ' ' + r2(x.hours, 1) + ' h';
        }).join(' + '),
        source: 'chokepoints.*.transitTimeH（逐航次汇总）',
        note: '海上 ' + r2(sumSeaHours, 1) + ' h ＋ 通过 ' + r2(sumTransitHours, 1) + ' h',
      });
    }
    if (!okLegs.length) {
      return Core.err('M1.2', 'UPSTREAM_FAILED', '所有航次都计算失败，无法汇总', { legs: legs });
    }

    T.add({
      id: 'in.validLegs', label: '有效航次', value: okLegs.length + '/' + i.voyages.length,
      note: '失败航次已排除并记入 warnings',
      source: '逐条 M1.1 调用结果（成功的才计入）',
    });

    /* ---------- 3. ETS 汇总 ---------- */
    // 口径：Σ(航次 CO2e × phaseIn × geoShare) × (1 − 冰级减免)
    // phaseIn 与冰级减免是年度常数，可从求和号提出；geoShare 逐航次不同，必须逐项乘
    const etsPhase = DATA.regParams.ets.phaseIn[String(year)] != null
      ? DATA.regParams.ets.phaseIn[String(year)] : DATA.regParams.ets.phaseIn.default;
    const iceRed = iceClass ? (1 - (DATA.regParams.ets.iceClassReduction || 0)) : 1;

    let etsBaseSum = 0, etsApplicableSum = 0, etsCostSum = 0;
    okLegs.forEach(function (L) {
      const t = L.times;
      etsBaseSum += L.ttwCo2eAr5 * t;
      etsApplicableSum += L.etsApplicableT * t;
      etsCostSum += L.etsCostEur * t;
    });

    T.add({
      id: 'ets.annualBase', label: '年度 ETS 配额基准', value: r2(etsBaseSum, 1), unit: 'tCO2e',
      formula: 'Σ(各航次 TtW CO2e × 航次数)',
      inputs: [], source: '逐航次 M1.1 结果',
    });
    T.add({
      id: 'ets.annualPhase', label: '年度纳入比例', value: etsPhase, unit: '比例',
      source: 'regParams.ets.phaseIn[' + year + ']',
      note: '年度常数，可从求和号提出',
    });
    T.add({
      id: 'ets.annualApplicable', label: '年度应缴配额', value: r2(etsApplicableSum, 1), unit: 'tCO2e',
      formula: 'Σ(航次 CO2e × phaseIn × geoShare)' + (iceClass ? ' × (1 − 冰级减免)' : ''),
      inputs: ['ets.annualBase', 'ets.annualPhase'], source: '计算',
      note: 'geoShare 逐航次不同（区内 100% / 进出 50% / 区外 0%），必须逐项乘',
    });
    T.add({
      id: 'ets.annualCost', label: '年度 ETS 成本', value: r2(etsCostSum, 0), unit: 'EUR',
      formula: 'Σ(航次应缴 × 碳价)',
      inputs: ['ets.annualApplicable'], source: 'regParams.market.euaPriceEur',
    });

    /* ---------- 4. FuelEU 汇总（核心：能量加权） ---------- */
    // 强度：Σ(WtW × 能量) ÷ Σ(能量)，用【全部能量】
    // 余额：(limit − 强度) × Σ(计入能量)，用【geoShare 加权后的能量】
    let feEnergyTotal = 0, feWtwTotal = 0, feEnergyInScope = 0, feFuelTotal = 0;
    okLegs.forEach(function (L) {
      const t = L.times;
      feEnergyTotal += (L.energyMj || 0) * t;
      feWtwTotal += (L.wtwCo2eAr4 || 0) * t;
      feEnergyInScope += (L.feEnergyInScope || 0) * t;
      feFuelTotal += L.fuelT * t;
    });

    // 停泊能耗：FuelEU 按 100% 计入（不受 50% 限制）
    let berthWtw = 0, berthIntensity = null, berthFuelId = null;
    if (berthEnergyMj > 0) {
      berthFuelId = (i.voyages[0] && i.voyages[0].fuel) || v.fuel || 'vlsfo';
      const bf = DATA.fuels.items.find(function (f) { return f.id === berthFuelId; });
      if (bf) {
        const wtw = (year >= 2025 && bf.wtwAr4 != null) ? bf.wtwAr4 : bf.wtw;
        berthIntensity = wtw;
        berthWtw = berthEnergyMj * wtw / 1e6;
        feEnergyTotal += berthEnergyMj;
        feWtwTotal += berthWtw;
        feEnergyInScope += berthEnergyMj;   // 停泊按 100%
      } else {
        warnings.push({ level: 'warn', text: '停泊能耗的燃料 ' + berthFuelId + ' 不存在，已忽略停泊部分' });
      }
    }

    const feIntensityAnnual = feEnergyTotal > 0 ? (feWtwTotal * 1e6 / feEnergyTotal) : null;
    const feLimitRow = (DATA.regParams.fuelEu.limits || []).find(function (l) {
      return year >= l.from && year <= l.to;
    });
    const feLimit = feLimitRow ? feLimitRow.value : DATA.regParams.fuelEu.baseline.value;

    // RFNBO 乘数：作用于能量项
    const rfn = DATA.regParams.fuelEu.rfnbo || {};
    const rwdApplies = isRfnbo && year >= (rfn.validFrom || 2025) && year <= (rfn.validTo || 2033);
    const rwd = rwdApplies ? (rfn.rewardFactor || 1) : 1;
    const feIntensityEff = (rwd > 1 && feIntensityAnnual != null)
      ? feIntensityAnnual / rwd : feIntensityAnnual;

    const feBalanceG = (feIntensityEff != null) ? (feLimit - feIntensityEff) * feEnergyInScope : null;
    // 法规 Annex IV Part B：tVLSFOe = |CB| ÷（该船强度 × 41,000）
    const vlsfoMjPerTonne = DATA.regParams.fuelEu.penalty.energyPerTonneVlsfo;
    const feGPerTonneFuel = (feIntensityEff != null)
      ? feIntensityEff * vlsfoMjPerTonne : null;
    const feDeficitVlsfoe = (feBalanceG != null && feGPerTonneFuel > 0)
      ? Math.max(0, -feBalanceG) / feGPerTonneFuel : 0;
    const fePenaltyEur = feDeficitVlsfoe * DATA.regParams.fuelEu.penalty.rateEurPerTonneVlsfoe;

    T.add({
      id: 'fe.annualEnergy', label: '年度总能耗', value: r2(feEnergyTotal, 0), unit: 'MJ',
      formula: 'Σ(航次能耗 × 航次数)' + (berthEnergyMj > 0 ? ' + 停泊能耗' : ''),
      inputs: ['in.voyageCount'], source: 'fuels.lcvEu',
      note: '强度用这个做分母（全部能量，不按 geoShare 打折）',
    });
    T.add({
      id: 'fe.annualWtw', label: '年度全链排放', value: r2(feWtwTotal, 3), unit: 'tCO2e',
      formula: 'Σ(航次 WtW × 航次数)' + (berthEnergyMj > 0 ? ' + 停泊 WtW' : ''),
      inputs: ['fe.annualEnergy'], source: 'fuels.wtwAr4（AR4）',
    });
    T.add({
      id: 'fe.annualIntensity', label: '年度 GHG 强度', value: r2(feIntensityAnnual, 2), unit: 'gCO2eq/MJ',
      formula: 'Σ(WtW) ÷ Σ(能量) × 1e6　**能量加权，不是算术平均**',
      inputs: ['fe.annualWtw', 'fe.annualEnergy'], source: 'FuelEU Annex I',
      note: '对航次强度取算术平均会让短航次权重过高，是常见错误',
    });
    if (rwdApplies) {
      T.add({
        id: 'fe.rwd', label: 'RFNBO 乘数', value: rwd, unit: '倍数',
        formula: '强度 ÷ RWD',
        inputs: ['fe.annualIntensity'], source: 'regParams.fuelEu.rfnbo',
      });
    }
    T.add({
      id: 'fe.annualLimit', label: '年度限值', value: r2(feLimit, 4), unit: 'gCO2eq/MJ',
      source: 'regParams.fuelEu.limits[' + (feLimitRow ? feLimitRow.from + '—' + feLimitRow.to : year) + ']',
    });
    T.add({
      id: 'fe.annualScopeEnergy', label: '计入能量', value: r2(feEnergyInScope, 0), unit: 'MJ',
      formula: 'Σ(航次能量 × geoShare)' + (berthEnergyMj > 0 ? ' + 停泊能量（100%）' : ''),
      source: 'regParams.fuelEu.geoShare',
      note: '余额用这个做分母，与强度的分母不同',
    });
    T.add({
      id: 'fe.annualBalance', label: '年度合规余额', value: r2(feBalanceG, 0), unit: 'gCO2eq',
      formula: '(限值 − 强度) × 计入能量',
      inputs: ['fe.annualIntensity', 'fe.annualLimit', 'fe.annualScopeEnergy'],
      source: '计算', note: feBalanceG != null && feBalanceG >= 0 ? '盈余：可银行结转或池化' : '赤字',
    });
    if (feDeficitVlsfoe > 0) {
      T.add({
        id: 'fe.annualDeficit', label: '年度赤字', value: r2(feDeficitVlsfoe, 3), unit: 'tVLSFOe',
        formula: '|合规余额| ÷（强度 × 41,000 MJ/t）',
        inputs: ['fe.annualBalance'], source: 'regParams.fuelEu.penalty',
      });
      T.add({
        id: 'fe.annualPenalty', label: '年度罚金', value: r2(fePenaltyEur, 0), unit: 'EUR',
        formula: '赤字 × 2,400 €/t',
        inputs: ['fe.annualDeficit'], source: 'regParams.fuelEu.penalty',
      });
    }

    /* ---------- 5. CII 汇总 ---------- */
    // 口径：Σ CO2 ÷ (容量 × Σ 距离)，距离是全部距离（不分 geoShare）
    let ciiCo2Sum = 0, ciiDistSum = 0;
    okLegs.forEach(function (L) {
      ciiCo2Sum += (L.ciiCo2T || 0) * L.times;
      ciiDistSum += L.distanceNm * L.times;
    });

    // 剖面必须与 M1.1 同源——取第一个成功 leg 实际用过的那个。
    // 不能自己 shipTypes.items.find(categoryZh)：同类别下有多个模板时
    // （如 LNG 运输船的 170k 与 Q-Max），find 取到的是第一个模板的剖面，
    // 与实际吨位匹配的模板可能不同，required 会差出 30%—200%。
    const anyShip = okLegs.length ? okLegs[0] : null;
    const profName = (anyShip && anyShip.ciiProfile)
      ? anyShip.ciiProfile
      : (v.ciiProfile
         || (DATA.shipTypes.items.find(function (s) { return s.categoryZh === v.category; }) || {}).ciiProfile);
    const prof = profName ? DATA.shipTypes.ciiProfiles[profName] : null;
    const capBasis = prof ? prof.capacityBasis : 'DWT';
    // 从第一个成功 leg 的 M1.1 结果取实际用的容量——与 M1.1 同源。
    // GT 基准的船（PCTC / RoRo / 客滚 / 邮轮）若这里退化成 DWT，分母会差一个量级，
    // CII 比值能差出 150%—180%。
    let capVal = null;
    if (anyShip && anyShip.capacity) {
      capVal = (capBasis === 'GT') ? anyShip.capacity.gt : anyShip.capacity.dwt;
    }
    if (!(capVal > 0)) {
      // 兜底：用户显式传了就用，否则退回 size
      capVal = (capBasis === 'GT') ? (v.gt || v.size) : (v.dwt || v.size);
    }

    let ciiAnnual = null;
    if (prof && capVal > 0 && ciiDistSum > 0) {
      const att = ciiCo2Sum * 1e6 / (capVal * ciiDistSum);
      // 参考线统一走 Calc.ciiReference，容量封顶（MEPC.353(78)）只实现一次。
      // 曾经这里自己写 a × capVal^(−c)，漏了封顶，与 M1.1 路径差出 25%—36%。
      const refInfo = Calc.ciiReference(prof, capVal);
      const ref = refInfo.ref;
      const z = DATA.regParams.cii.reductionFactors[String(year)];
      const req = z != null ? ref * (1 - z / 100) : null;
      const ratio = req ? att / req : null;
      const b = prof.boundaries || {};
      const rating = ratio == null ? null
        : (ratio < b.ab ? 'A' : ratio < b.bc ? 'B' : ratio < b.cd ? 'C' : ratio < b.de ? 'D' : 'E');
      ciiAnnual = {
        ciiProfile: profName,
        capacityBasis: capBasis, capacityValue: capVal,
        totalCo2T: r2(ciiCo2Sum, 3), totalDistanceNm: r2(ciiDistSum, 0),
        attainedCii: r2(att, 4), referenceCii: r2(ref, 4), zFactorPct: z,
        requiredCii: req != null ? r2(req, 4) : null,
        ratio: ratio != null ? r2(ratio, 4) : null, rating: rating,
        boundaries: b,
      };
      T.add({
        id: 'cii.annualCo2', label: '年度 CO2', value: r2(ciiCo2Sum, 3), unit: 't',
        formula: 'Σ(航次 CO2 × 航次数)　只算 CO2',
        inputs: [], source: 'M1.1 逐航次结果',
      });
      T.add({
        id: 'cii.annualDistance', label: '年度总距离', value: r2(ciiDistSum, 0), unit: 'nm',
        formula: 'Σ(航线距离 × 航次数)',
        inputs: [], source: 'routes.distanceNm',
        note: '全部分距离，不按 geoShare 打折',
      });
      T.add({
        id: 'cii.annualAttained', label: '年度实际 CII', value: r2(att, 4), unit: 'gCO2/(' + capBasis + '·nm)',
        formula: 'Σ CO2(g) ÷ (容量 × Σ 距离)',
        inputs: ['cii.annualCo2', 'cii.annualDistance'], source: '计算',
      });
      T.add({
        id: 'cii.annualGrade', label: '年度评级', value: rating, unit: 'A—E',
        formula: '实际 ÷ 要求，按 boundaries 落档',
        inputs: ['cii.annualAttained'], source: 'MEPC.354(78) G4',
        note: rating === 'E' ? 'E 级：须提交纠正计划'
            : (rating === 'D' ? 'D 级：连续三年触发纠正计划' : ''),
      });
    } else {
      warnings.push({ level: 'warn', text: 'CII 年度值无法计算：缺 CII profile 或容量/距离为 0' });
    }

    /* ---------- 6. 汇总口径说明 ---------- */
    const AGG = DATA.engineRules.annualAggregation || {};
    const rules = (AGG.aggregationRules || {});

    T.add({
      id: 'agg.coverage', label: '汇总口径', value: okLegs.length + ' 条有效航次条目',
      note: '压载航次同样计入（空载也烧油）；锚泊系泊不计；救助与破冰段按规则排除',
      source: '规则定义见 engineRules 里的三轨汇总规则',
    });

    /* ---------- 7. 与单航次的交叉校验 ---------- */
    // 单航次跑一次，与"年度汇总里只有这一个航次"的结果比对，应当一致
    const xcheck = [];
    if (okLegs.length === 1 && okLegs[0].times === 1) {
      const one = okLegs[0];
      xcheck.push({
        item: '单航次 ETS 应缴',
        annual: r2(etsApplicableSum, 3), single: one.etsApplicableT,
        rel: one.etsApplicableT ? Math.abs(etsApplicableSum - one.etsApplicableT) / one.etsApplicableT : 0,
      });
      xcheck.push({
        item: '单航次 FuelEU 强度',
        annual: r2(feIntensityAnnual, 2), single: one.feIntensity,
        rel: one.feIntensity ? Math.abs(feIntensityAnnual - one.feIntensity) / one.feIntensity : 0,
      });
    }

    /* ---------- 8. 假设 ---------- */
    const A = ctx.assumptions(i.assumptions || {}, [
      'euaPrice', 'fuelPrice', 'seaMargin', 'sfoc', 'ageFactor',
      'resistance', 'distance', 'ch4Slip', 'gwpBasis',
    ]);
    A.needDisclose.forEach(function (a) {
      warnings.push({
        level: 'info',
        text: `市场假设「${a.label}」取 ${a.value}${a.unit ? ' ' + a.unit : ''}，属参考值`,
      });
    });

    /* ---------- 9. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({
        level: 'warn',
        text: `轨迹有 ${audit.dangling.length} 处悬空引用：` +
              audit.dangling.map(function (d) { return d.node + '→' + d.missing; }).slice(0, 4).join('，'),
      });
    }

    /* ---------- 9b. 年度环境影响（把「按月份取的地理状况」汇总到年度） ----------
     * M1.1 每条 leg 都有自己的 environment（洋流 / 季风 / 风带 / 冰区 / 阻力分解）。
     * 年度侧之前没往外传这个字段，三轨结果页的「环境影响」栏因此是空的。
     * 这里按「油耗 × 次数」加权汇总（同一艘船同一条航次条目时，与单航次逐位相同），
     * 并按条目列出每条的月份与阻力，可逐项回溯。
     */
    const envLegs = okLegs.filter(function (L) { return L.environment; });
    const environment = (function () {
      if (!envLegs.length) return null;
      let W = 0;
      let sSeasonal = 0, sWind = 0, sWb = 0, sIce = 0, sComb = 0, sFactor = 0;
      let sNetKn = 0, sCov = 0;
      const curMap = {}, monMap = {}, wbMap = {}, iceMap = {};
      function bump(map, id, base) {
        if (!map[id]) map[id] = Object.assign({}, base || {}, { _w: 0 });
        return map[id];
      }
      envLegs.forEach(function (L) {
        const e = L.environment || {};
        const r = e.resistance || {};
        // 权重：油耗 × 次数（无油耗时退回 航程 × 次数）
        const w = Math.max(1,
          ((L.fuelT || 0) * (L.times || 1)) || ((L.distanceNm || 0) * (L.times || 1)) || 1);
        W += w;
        sSeasonal += (r.seasonalPct || 0) * w;
        sWind += (r.windPct || 0) * w;
        sWb += ((r.windBeltPct != null ? r.windBeltPct : e.windBeltPct) || 0) * w;
        sIce += (r.icePct || 0) * w;
        sComb += (r.combinedPct || 0) * w;
        sFactor += (r.factor != null ? r.factor : 1) * w;
        sNetKn += (e.currentTotalKn || 0) * w;
        sCov += (e.currentCoverageTotal || 0) * w;

        (e.currents || []).forEach(function (c) {
          const m = bump(curMap, c.id, {
            id: c.id, nameZh: c.nameZh, corridor: c.corridor, speedKn: c.speedKn,
            basis: c.basis, seasonalNote: c.seasonalNote,
            potentialGain: c.potentialGain || null, verified: c.verified,
          });
          m._w += w;
          m._comp = (m._comp || 0) + (c.componentKn || 0) * w;
          m._cov = (m._cov || 0) + (c.coverage || 0) * w;
          m._months = m._months || {};
          if (L.month != null) m._months[L.month] = true;
        });
        (e.monsoons || []).forEach(function (mn) {
          const m = bump(monMap, mn.id, {
            id: mn.id, nameZh: mn.nameZh, corridor: mn.corridor, label: mn.label,
          });
          m._w += w;
          if (mn.active) {
            m.active = true;
            m._actW = (m._actW || 0) + w;
            m._res = (m._res || 0) + (mn.resistancePct || 0) * w;
          }
        });
        (e.windBelts || []).forEach(function (wb) {
          const m = bump(wbMap, wb.id, {
            id: wb.id, nameZh: wb.nameZh, nameEn: wb.nameEn, group: wb.group,
            latitudeBand: wb.latitudeBand, windFromDeg: wb.windFromDeg,
            windFromName: wb.windFromName, beaufort: wb.beaufort, meanKn: wb.meanKn,
            note: wb.note,
          });
          m._w += w;
          m._res = (m._res || 0) + (wb.resistancePct || 0) * w;
        });
        (e.iceZones || []).forEach(function (z) {
          const m = bump(iceMap, z.id, { id: z.id, nameZh: z.nameZh });
          m._w += w;
          if (z.inSeason) { m.inSeason = true; m.requirement = z.requirement || m.requirement; }
        });
      });

      const currents = Object.keys(curMap).map(function (k) {
        const m = curMap[k];
        const comp = m._w ? (m._comp || 0) / m._w : 0;
        return {
          id: m.id, nameZh: m.nameZh, corridor: m.corridor, speedKn: m.speedKn,
          componentKn: r2(comp, 2),
          coverage: m._w ? r2((m._cov || 0) / m._w, 3) : null,
          effect: comp > 0.2 ? '顺流' : comp < -0.2 ? '逆流' : '近似横向',
          basis: m.basis, seasonalNote: m.seasonalNote,
          potentialGain: m.potentialGain, verified: m.verified,
          months: Object.keys(m._months || {}).map(Number).sort(function (a, b) { return a - b; }),
        };
      }).sort(function (a, b) {
        return Math.abs(b.componentKn || 0) - Math.abs(a.componentKn || 0);
      });

      const monsoons = Object.keys(monMap).map(function (k) {
        const m = monMap[k];
        return {
          id: m.id, nameZh: m.nameZh, corridor: m.corridor, label: m.label,
          active: !!m.active,
          resistancePct: (m.active && m._actW) ? r2(m._res / m._actW, 2) : null,
        };
      });

      const windBelts = Object.keys(wbMap).map(function (k) {
        const m = wbMap[k];
        return {
          id: m.id, nameZh: m.nameZh, nameEn: m.nameEn, group: m.group,
          latitudeBand: m.latitudeBand, windFromDeg: m.windFromDeg,
          windFromName: m.windFromName, beaufort: m.beaufort, meanKn: m.meanKn,
          resistancePct: m._w ? r2((m._res || 0) / m._w, 2) : 0,
          note: m.note,
        };
      }).sort(function (a, b) {
        return (b.resistancePct || 0) - (a.resistancePct || 0);
      });

      const iceZones = Object.keys(iceMap).map(function (k) {
        const m = iceMap[k];
        return {
          id: m.id, nameZh: m.nameZh,
          inSeason: !!m.inSeason, requirement: m.requirement || null,
        };
      });

      return {
        annual: true,
        weightBasis: '油耗 × 次数',
        legs: envLegs.map(function (L) {
          const e = L.environment || {};
          const r = e.resistance || {};
          return {
            index: L.index, routeId: L.routeId, routeName: L.routeName,
            month: L.month != null ? L.month : null,
            times: L.times != null ? L.times : null,
            fuelT: L.fuelT != null ? L.fuelT : null,
            distanceNm: L.distanceNm != null ? L.distanceNm : null,
            weight: Math.max(1,
              ((L.fuelT || 0) * (L.times || 1)) || ((L.distanceNm || 0) * (L.times || 1)) || 1),
            resistance: {
              seasonalPct: r.seasonalPct != null ? r.seasonalPct : null,
              windPct: r.windPct != null ? r.windPct : null,
              windBeltPct: r.windBeltPct != null ? r.windBeltPct : null,
              icePct: r.icePct != null ? r.icePct : null,
              combinedPct: r.combinedPct != null ? r.combinedPct : null,
              factor: r.factor != null ? r.factor : null,
            },
            currentTotalKn: e.currentTotalKn != null ? e.currentTotalKn : null,
            currentCount: (e.currents || []).length,
            activeMonsoonCount: (e.monsoons || []).filter(function (x) { return x.active; }).length,
            iceInSeasonCount: (e.iceZones || []).filter(function (z) { return z.inSeason; }).length,
          };
        }),
        currents: currents,
        currentTotalKn: W ? r2(sNetKn / W, 2) : null,
        currentCoverageTotal: W ? r2(sCov / W, 3) : null,
        monsoons: monsoons,
        windBelts: windBelts,
        windBeltPct: W ? r2(sWb / W, 2) : null,
        iceZones: iceZones,
        resistance: {
          seasonalPct: W ? r2(sSeasonal / W, 2) : null,
          windPct: W ? r2(sWind / W, 2) : null,
          windBeltPct: W ? r2(sWb / W, 2) : null,
          icePct: W ? r2(sIce / W, 2) : null,
          combinedPct: W ? r2(sComb / W, 2) : null,
          factor: W ? r2(sFactor / W, 4) : null,
        },
        note: '按全年各航次条目加权（权重 = 油耗 × 次数）：阻力修正与洋流分量取加权平均；' +
              '每条航次条目按自己的月份取地理状况，逐条见下表。只有一条航次条目时与单航次结果逐位相同。',
      };
    })();

    /* ---------- 10. 返回 ---------- */
    return {
      vessel: {
        category: v.category, size: v.size, sizeBasis: v.sizeBasis || 'DWT',
        buildYear: v.buildYear || null, iceClass: iceClass, isRfnbo: isRfnbo,
        smcrInput: v.smcr || null, vDesignInput: v.vDesign || null,
      },
      period: {
        year: year,
        voyageEntries: i.voyages.length,
        validEntries: okLegs.length,
        totalRuns: runCount,
        totalDistanceNm: r2(ciiDistSum, 0),
        totalFuelT: r2(feFuelTotal, 1),
        berthEnergyMj: berthEnergyMj || 0,
        berthFuelId: berthFuelId,
      },
      legs: legs,
      environment: environment,
      etsAnnual: {
        phaseIn: etsPhase,
        iceClassReduction: iceClass ? (DATA.regParams.ets.iceClassReduction || 0) : 0,
        baseT: r2(etsBaseSum, 1),
        applicableT: r2(etsApplicableSum, 1),
        euaPriceEur: DATA.regParams.market.euaPriceEur,
        costEur: r2(etsCostSum, 0),
      },
      fuelEuAnnual: {
        energyMj: r2(feEnergyTotal, 0),
        wtwCo2eT: r2(feWtwTotal, 3),
        intensity: r2(feIntensityAnnual, 2),
        intensityAfterRwd: r2(feIntensityEff, 2),
        rfnboApplied: rwdApplies,
        limit: r2(feLimit, 4),
        limitRange: feLimitRow ? (feLimitRow.from + '—' + feLimitRow.to) : null,
        energyInScope: r2(feEnergyInScope, 0),
        balanceG: r2(feBalanceG, 0),
        compliant: feBalanceG != null ? feBalanceG >= 0 : null,
        deficitVlsfoe: r2(feDeficitVlsfoe, 3),
        penaltyEur: r2(fePenaltyEur, 0),
        aggregationNote: '强度按能量加权；若对航次强度取算术平均会失真',
      },
      ciiAnnual: ciiAnnual,
      timeComposition: timeComposition,
      summary: {
        etsCostEur: r2(etsCostSum, 0),
        fuelEuPenaltyEur: r2(fePenaltyEur, 0),
        totalCostEur: r2(etsCostSum + fePenaltyEur, 0),
        ciiRating: ciiAnnual ? ciiAnnual.rating : null,
      },
      lifecycle: {
        crossYear: (AGG.crossYear || {}),
        note: 'ETS 余额不跨年（走市场）；FuelEU 可银行结转与借用；CII 看三年评级记录',
      },
      crossCheck: xcheck,
      assumptions: A,
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M1] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
