/**
 * engine/m1.js —— 模块 1 · 算一年的账
 *
 * M1.1 单航次计算：给定船型、规模、航线、燃料、航速与油耗，算三轨。
 *
 * 设计要点：
 *   · 船舶与航次中间量来自 API.voyageContext（复用它已做好的 sizeBasis / 环境修正 / 燃料换算）
 *   · 三轨用 Calc 重算，保证口径与 calc.js 一致，并与 voyageContext 的 regulatory 交叉校验
 *   · 每一步都写 trace 节点，UI 可逐层展开
 *   · 用到的假设全部登记，indicative 级自动进 warnings
 */
(function () {
  'use strict';

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * M1.1 单航次计算
   * ============================================================ */
  Core.implement('M1.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 输入校验 ---------- */
    const miss = [];
    if (!i.category) miss.push('category（船型大类）');
    if (i.size == null && i.dwt == null && i.gt == null && i.ceu == null && i.laneMetres == null) {
      miss.push('size（规模值）');
    }
    if (!i.routeId) miss.push('routeId（航线）');
    if (!i.fuel) miss.push('fuel（燃料）');
    if (miss.length) {
      return Core.err('M1.1', 'BAD_INPUT', '缺少必填输入：' + miss.join('、'), {
        expected: ['category', 'size', 'routeId', 'fuel', 'speedKn?', 'fuelTpd?'],
        missing: miss,
      });
    }

    const year = Number(i.year) || new Date().getFullYear();
    // 未指定月份时固定用 1 月，不用「当前月」——
    // 洋流与季风都按月算，用当前月会让同一组输入在不同日子跑出不同结果，
    // 破坏可复现与可回溯。api 层的 voyageContext 仍保留「当前月」行为供交互使用。
    const monthExplicit = i.month != null && i.month !== '';
    const month = monthExplicit ? Number(i.month) : 1;
    if (!monthExplicit) {
      warnings.push({
        level: 'info',
        text: '未指定月份，按 1 月计算（洋流与季风按月份取，月份会影响结果）',
      });
    }

    /* ---------- 2. 基础上下文（船 + 航线 + 环境 + 航次） ---------- */
    const req = {
      category: i.category,
      size: i.size, dwt: i.dwt, gt: i.gt, ceu: i.ceu, laneMetres: i.laneMetres,
      routeId: i.routeId, fuel: i.fuel,
      speedKn: i.speedKn, fuelTpd: i.fuelTpd, smcr: i.smcr, auxTotal: i.auxTotal,
      buildYear: i.buildYear, month: month, year: year,
      euaPrice: i.euaPrice,
      scenario: i.scenario,      // 情景假设（可选，不传=不启用）
    };
    const vc = ctx.api.voyageContext(req);
    if (!vc || !vc.ok) {
      return Core.err('M1.1', 'UPSTREAM_FAILED', '航次上下文构建失败：' + ((vc && vc.error) || '未知原因'), {
        request: req,
      });
    }

    const ship = vc.ship;
    const voy = vc.voyage;
    const route = vc.route;
    const fuel = vc.fuel;
    const env = vc.environment || {};

    // 情景假设（可选）：启用了就记一条 info，让 UI / 假设披露能看见
    if (voy.scenario && voy.scenario.active) {
      const _sc = voy.scenario;
      const _parts = [];
      if (_sc.seaPct) _parts.push('海况 ' + _sc.seaState + '（油耗 +' + _sc.seaPct + '%）');
      if (_sc.hullFactor > 1) _parts.push('船体污损 ×' + _sc.hullFactor);
      if (_sc.portDelayDays > 0) _parts.push('港口拥堵等待 ' + _sc.portDelayDays + ' 天');
      warnings.push({ level: 'info',
        text: '已启用情景假设（用户设定，非预测）：' + _parts.join('；') });
    }

    /* ---------- 3. 轨迹：规模与船舶 ---------- */
    T.add({
      id: 'in.category', label: '船型大类', value: i.category, source: 'shipTypes.categoryZh',
      note: '决定性能函数族与 CII profile',
    });
    T.add({
      id: 'in.size', label: '规模值', value: ship.size != null ? ship.size : i.size,
      unit: ship.sizeBasis || 'DWT', source: 'shipTypes.size / sizeBasis',
      formula: '按该类的 sizeBasis 取：货船 DWT / 邮轮 GT / 汽车船 CEU / 滚装车道米',
    });
    T.add({
      id: 'in.fuel', label: '燃料', value: fuel.id + '（' + fuel.nameZh + '）', source: 'fuels.id',
      note: '决定 cf / ch4Ef / n2oEf / ch4Slip 与两套 TtW',
    });
    T.add({
      id: 'in.route', label: '航线', value: route.fromZh + ' → ' + route.toZh,
      unit: 'nm', source: 'routes.id',
      note: '距离 ' + route.distanceNm + ' nm，计入份额 ' + route.etsShare,
    });

    T.add({
      id: 'ship.smcr', label: '主机功率', value: ship.engine.smcr, unit: 'kW',
      formula: '按吨位函数推算，再按 (V/Vref)^3 修正',
      inputs: ['in.category', 'in.size'], source: 'scaling.functions.smcr',
    });
    T.add({
      id: 'ship.vDesign', label: '设计航速', value: ship.engine.vDesign, unit: 'kn',
      inputs: ['in.size'], source: 'scaling.functions.vDesign',
    });
    T.add({
      id: 'ship.sfoc', label: '主机燃油消耗率', value: ship.engine.sfocBase, unit: 'g/kWh',
      inputs: ['in.category'], source: 'scaling.sfocTable（按机型代际分档）',
    });

    /* ---------- 4. 轨迹：航次 ---------- */
    if ((voy.transits || []).length) {
      T.add({
        id: 'voy.transit', label: '咽喉通过',
        value: voy.transitHours,
        unit: 'h',
        formula: voy.transits.map(function (t) {
          return t.name + ' ' + t.hours + ' h @ ' + t.speedLimitKn + ' kn';
        }).join(' + '),
        inputs: ['voy.seaHours'],
        source: 'chokepoints.*.transitTimeH / speedLimitKn',
        note: '总时间 = 海上 ' + voy.seaHours + ' h + 通过 ' + voy.transitHours + ' h；'
              + '通过段油耗按限速下的日耗单算，不与海上段混',
      });
    }
    if (voy.blockedChokepoints && voy.blockedChokepoints.length) {
      var bcp = voy.blockedChokepoints[0];
      warnings.push({
        level: 'warn',
        text: '通行受限：' + voy.blockedChokepoints.map(function (b) { return b.text; }).join('；')
              + '——本航次实际不可行，结果仅供参照',
      });
    }

    T.add({
      id: 'in.month', label: '计算月份', value: month, unit: '月',
      source: monthExplicit ? 'inputs.month' : '默认 1 月（未指定）',
      note: '决定洋流季节性方向与季风是否活跃',
    });
    T.add({
      id: 'voy.speed', label: '实际航速', value: voy.speedKn, unit: 'kn',
      inputs: ['ship.vDesign'], source: '用户输入或该船常用航速',
    });
    T.add({
      id: 'voy.groundSpeed', label: '对地航速', value: voy.groundSpeedKn, unit: 'kn',
      formula: '实际航速 + 洋流分量',
      inputs: ['voy.speed'], source: 'environment.currentEffects',
    });
    /* ---------- 洋流逐条入轨迹 ----------
     * 只给汇总量（netCurrentKn）不够——监察系统要能追到「哪条洋流、贡献多少、覆盖多大比例」。
     * 每条洋流一个节点，value 是已加权的影响分量，formula 写明加权方式。
     */
    const envDetail = (vc.environment && vc.environment.currentEffects) || [];
    envDetail.forEach(function (cu) {
      const cur = (DATA.oceanography.currents || []).find(function (x) { return x.id === cu.id; });
      const gain = cur && cur.fuelEffectPct ? cur.fuelEffectPct : null;
      T.add({
        id: 'env.current.' + cu.id,
        label: cu.nameZh + (cu.effect ? '（' + cu.effect + '）' : ''),
        value: cu.componentKn != null ? cu.componentKn : 0,
        unit: 'kn',
        formula: '流速 ' + (cu.speedKn != null ? cu.speedKn : '—') + ' kn × cos(相对角 ' +
                 (cu.relDeg != null ? cu.relDeg + '°' : '—') + ') × 覆盖占比 ' +
                 (cu.coverage != null ? (cu.coverage * 100).toFixed(2) + '%' : '—'),
        source: 'oceanography.currents.' + cu.id +
                '（走廊 ' + (cu.corridor || '—') + '；basis=' + (cu.basis || 'annual') + '）',
        inputs: [],
        note: [
          cu.seasonalNote,
          cu.rawKn != null ? '若全程影响为 ' + cu.rawKn + ' kn' : null,
          gain ? '实测收益：顺流省 ' + gain.riding + '%、避逆流省 ' + gain.avoiding + '%' : null,
        ].filter(Boolean).join('　') || null,
      });
    });
    if (envDetail.length) {
      T.add({
        id: 'env.currentTotal', label: '洋流净分量',
        value: (vc.environment.totals && vc.environment.totals.netCurrentKn) || 0,
        unit: 'kn',
        formula: 'Σ(各洋流已加权分量)',
        source: 'oceanography.currents + corridors.currents',
        note: '对地航速 = 实际航速 + 本值',
      });
    }

    T.add({
      id: 'voy.resist', label: '环境阻力修正', value: voy.resistanceFactor, unit: '倍数',
      formula: '1 + 走廊季节修正 + 季风 + 冰区',
      inputs: ['in.route'], source: 'corridors.seasonalCorrection + oceanography',
    });
    T.add({
      id: 'voy.baseTpd', label: '基准日耗', value: voy.baseTpd, unit: 't/d',
      formula: 'SFOC × 功率 × 24 ÷ 1e6，按航速曲线插值',
      inputs: ['ship.sfoc', 'ship.smcr', 'voy.speed'], source: 'ship.consumptionCurve',
    });
    T.add({
      id: 'voy.fuelTpd', label: '修正后日耗', value: voy.fuelTpd, unit: 't/d',
      formula: '基准日耗 × 环境阻力修正',
      inputs: ['voy.baseTpd', 'voy.resist'], source: '计算',
    });
    T.add({
      id: 'voy.days', label: '航次天数', value: voy.days, unit: 'd',
      formula: '航距 ÷ (对地航速 × 24)',
      inputs: ['in.route', 'voy.groundSpeed'], source: '计算',
    });
    // 海上航行时间（咽喉通过段单算，勿与海上段混）—— voy.transit 节点引用了它
    T.add({
      id: 'voy.seaHours', label: '海上航行时间', value: voy.seaHours != null ? voy.seaHours : null, unit: 'h',
      formula: '海上航段距离 ÷ 对地航速',
      inputs: ['in.route', 'voy.groundSpeed'], source: '计算',
      note: '总时间 = 海上 + 咽喉通过段；通过段按限速单算，见 voy.transit',
    });
    T.add({
      id: 'voy.fuelT', label: '航次油耗', value: voy.voyageFuelT, unit: 't',
      formula: '修正后日耗 × 航次天数',
      inputs: ['voy.fuelTpd', 'voy.days'], source: '计算',
    });

    /* ---------- 5. 排放分解（AR5，ETS 口径） ---------- */
    const em5 = ctx.calc.emissions(voy.voyageFuelT, fuel.id, 'ets');
    const em4 = ctx.calc.emissions(voy.voyageFuelT, fuel.id, 'fuelEu');
    if (!em5.ok) {
      return Core.err('M1.1', 'UPSTREAM_FAILED', '排放分解失败：' + em5.error, { fuel: fuel.id });
    }

    T.add({
      id: 'em.co2', label: 'CO2', value: em5.co2T, unit: 't',
      formula: '油耗 × CF（' + fuel.cf + '）',
      inputs: ['voy.fuelT', 'in.fuel'], source: 'fuels.cf',
    });
    T.add({
      id: 'em.ch4', label: 'CH4', value: em5.ch4T, unit: 't',
      formula: '油耗 × (ch4Ef + 逃逸率)',
      inputs: ['voy.fuelT', 'in.fuel'], source: 'fuels.ch4Ef + ch4Slip（MEPC.391 默认）',
    });
    T.add({
      id: 'em.n2o', label: 'N2O', value: em5.n2oT, unit: 't',
      formula: '油耗 × n2oEf',
      inputs: ['voy.fuelT', 'in.fuel'], source: 'fuels.n2oEf',
    });
    T.add({
      id: 'em.ttwAr5', label: '燃烧段 CO2e（AR5）', value: em5.ttwCo2eT, unit: 'tCO2e',
      formula: 'CO2 + 28×CH4 + 265×N2O',
      inputs: ['em.co2', 'em.ch4', 'em.n2o'], source: 'regParams.gwp.ets（AR5）',
      note: 'EU ETS 用这个数',
    });
    T.add({
      id: 'em.wtt', label: '上游排放 WtT', value: em5.wttCo2eT, unit: 'tCO2e',
      formula: '油耗 × LCV × wtt ÷ 1e6',
      inputs: ['voy.fuelT', 'in.fuel'], source: 'fuels.wtt',
      note: 'EU ETS **不**计入上游；FuelEU 计入',
    });
    T.add({
      id: 'em.wtwAr4', label: '全链 CO2e（AR4）', value: em4.co2eT, unit: 'tCO2e',
      formula: 'WtT + 燃烧段（AR4 口径：25/298）',
      inputs: ['em.wtt'], source: 'regParams.gwp.fuelEu（AR4）',
      note: 'FuelEU 用这个数',
    });

    /* ---------- 6. 三轨 ---------- */
    const capacityKey = (ship.ciiProfile && DATA.shipTypes.ciiProfiles[ship.ciiProfile]
      && DATA.shipTypes.ciiProfiles[ship.ciiProfile].capacityBasis === 'GT') ? 'gt' : 'dwt';
    const capacity = (ship.capacity && ship.capacity[capacityKey]) || ship.size || i.size;

    const tt = ctx.calc.tripleTrack({
      fuelT: voy.voyageFuelT, fuelId: fuel.id,
      distanceNm: route.distanceNm, capacity: capacity,
      ciiProfile: ship.ciiProfile, year: year, geoScope: route.geoScope,
      iceClass: !!i.iceClass, isRfnbo: !!i.isRfnbo,
      berthEnergyMj: i.berthEnergyMj, euaPrice: i.euaPrice,
    });

    // ---- ETS ----
    if (tt.ets.ok) {
      const e = tt.ets;
      T.add({
        id: 'ets.base', label: 'ETS 配额基准', value: e.baseForQuotaT, unit: 'tCO2e',
        formula: '燃烧段 CO2e（含气体范围：' + e.gasScope.join('+') + '）',
        inputs: ['em.ttwAr5'], source: 'regParams.ets.gasScope',
      });
      T.add({
        id: 'ets.phaseIn', label: '年度纳入比例', value: e.phaseIn, unit: '比例',
        inputs: [], source: 'regParams.ets.phaseIn[' + year + ']',
        note: '2024 年 40% / 2025 年 70% / 2026 起 100%',
      });
      T.add({
        id: 'ets.geoShare', label: '航次计入份额', value: e.geoShare, unit: '比例',
        inputs: ['in.route'], source: 'regParams.ets.geoShare[' + route.geoScope + ']',
        note: '区内 100% / 进出欧盟 50% / 区外 0%',
      });
      if (e.iceClassReduction) {
        T.add({
          id: 'ets.ice', label: '冰级减免', value: e.iceClassReduction, unit: '比例',
          inputs: [], source: 'regParams.ets.iceClassReduction',
        });
      }
      T.add({
        id: 'ets.applicable', label: '应缴配额', value: e.applicableT, unit: 'tCO2e',
        formula: '配额基准 × 纳入比例 × 计入份额' + (e.iceClassReduction ? ' × (1−冰级减免)' : ''),
        inputs: ['ets.base', 'ets.phaseIn', 'ets.geoShare'],
        source: '计算',
      });
      T.add({
        id: 'ets.cost', label: 'ETS 成本', value: e.costEur, unit: 'EUR',
        formula: '应缴配额 × 碳价（' + e.euaPriceEur + '）',
        inputs: ['ets.applicable'], source: 'regParams.market.euaPriceEur（市场假设）',
      });
      if (e.note) warnings.push({ level: 'info', text: 'ETS：' + e.note });
    } else {
      warnings.push({ level: 'warn', text: 'ETS 计算失败：' + tt.ets.error });
    }

    // ---- FuelEU ----
    if (tt.fuelEu.ok) {
      const f = tt.fuelEu;
      T.add({
        id: 'fe.energy', label: '能耗', value: f.energyMj, unit: 'MJ',
        formula: '油耗 × LCV',
        inputs: ['voy.fuelT', 'in.fuel'], source: 'fuels.lcvEu / lcv',
      });
      T.add({
        id: 'fe.intensity', label: 'GHG 强度', value: f.intensity, unit: 'gCO2eq/MJ',
        formula: '全链 CO2e ÷ 能耗 × 1e6（AR4）',
        inputs: ['em.wtwAr4', 'fe.energy'], source: 'regParams.gwp.fuelEu（AR4）',
        note: f.rfnbo && f.rfnbo.applied ? 'RFNBO 乘数 RWD=2 已生效，能量按 2 倍计入' : 'WtW 口径',
      });
      T.add({
        id: 'fe.limit', label: '年度限值', value: f.limit, unit: 'gCO2eq/MJ',
        inputs: [], source: 'regParams.fuelEu.limits[' + (f.limitRange || year) + ']',
        note: '基准 91.16 × (1 − 削减率)',
      });
      T.add({
        id: 'fe.balance', label: '合规余额', value: f.complianceBalanceG, unit: 'gCO2eq',
        formula: '(限值 − 强度) × 计入能量',
        inputs: ['fe.intensity', 'fe.limit', 'fe.energy'], source: '计算',
        note: f.compliant ? '正值：合规，可银行结转或池化' : '负值：赤字',
      });
      if (f.deficitVlsfoe > 0) {
        T.add({
          id: 'fe.deficit', label: '赤字', value: f.deficitVlsfoe, unit: 'tVLSFOe',
          formula: '赤字能量 ÷ 41,000 MJ/t',
          inputs: ['fe.balance'], source: 'regParams.fuelEu.penalty.energyPerTonneVlsfo',
        });
        T.add({
          id: 'fe.penalty', label: '罚金', value: f.penaltyEur, unit: 'EUR',
          formula: '赤字 × 2,400 EUR/t',
          inputs: ['fe.deficit'], source: 'regParams.fuelEu.penalty.rateEurPerTonneVlsfoe',
        });
      }
    } else {
      warnings.push({ level: 'warn', text: 'FuelEU 计算失败：' + tt.fuelEu.error });
    }

    // ---- CII ----
    if (tt.cii.ok) {
      const c = tt.cii;
      T.add({
        id: 'cii.co2', label: 'CII 用 CO2', value: c.co2T, unit: 't',
        formula: '只算 CO2，不含 CH4/N2O',
        inputs: ['em.co2'], source: 'MEPC.353(78) G2',
        note: '与 ETS 的 CO2e 是不同口径，不可互引',
      });
      T.add({
        id: 'cii.capacity', label: '容量基准', value: c.capacityValue != null ? c.capacityValue : capacity,
        unit: c.capacityBasis, inputs: [], source: 'shipTypes.ciiProfiles.capacityBasis',
      });
      T.add({
        id: 'cii.distance', label: '航行距离', value: route.distanceNm, unit: 'nm',
        inputs: ['in.route'], source: 'routes.distanceNm',
        note: '规划口径；正式申报须换 MRV 实测距离（差 2%—8%）',
      });
      if (c.ratingUnavailable) {
        warnings.push({
          level: 'warn',
          text: 'CII 评级不可用：' + (c.unavailableReason ? c.unavailableReason : '参数缺失'),
        });
      }

      T.add({
        id: 'cii.attained', label: '实际 CII', value: c.attainedCii, unit: 'gCO2/(' + c.capacityBasis + '·nm)',
        formula: 'CO2(g) ÷ (容量 × 距离)',
        inputs: ['cii.co2', 'cii.capacity', 'cii.distance'], source: '计算',
      });
      T.add({
        id: 'cii.ref', label: '参考线', value: c.referenceCii, unit: '同上',
        formula: 'a × 容量^(−c)',
        inputs: ['cii.capacity'], source: 'shipTypes.ciiProfiles[' + ship.ciiProfile + ']',
      });
      T.add({
        id: 'cii.required', label: '要求值', value: c.requiredCii, unit: '同上',
        formula: '参考线 × (1 − Z/100)',
        inputs: ['cii.ref'], source: 'regParams.cii.reductionFactors[' + year + ']',
      });
      T.add({
        id: 'cii.ratio', label: '比值', value: c.ratio, unit: '—',
        formula: '实际 ÷ 要求',
        inputs: ['cii.attained', 'cii.required'], source: '计算',
      });
      T.add({
        id: 'cii.rating', label: '评级', value: c.rating, unit: 'A—E',
        formula: '按比值落在 boundaries 的哪一档',
        inputs: ['cii.ratio'], source: 'ciiProfile.boundaries（G4）',
        note: c.rating === 'E' ? 'E 级：须提交纠正计划' : (c.rating === 'D' ? 'D 级：连续三年触发纠正计划' : ''),
      });
    } else {
      warnings.push({ level: 'warn', text: 'CII 计算失败：' + tt.cii.error });
    }

    /* ---------- 7. 交叉校验：voyageContext 的 regulatory 应与 Calc 一致 ---------- */
    const reg = vc.regulatory || {};
    const xcheck = [];
    if (reg.ets && tt.ets.ok) {
      const d = Math.abs((reg.ets.applicableCo2T || 0) - tt.ets.applicableT);
      const rel = tt.ets.applicableT > 0 ? d / tt.ets.applicableT : 0;
      xcheck.push({ item: 'ETS 应缴配额', fromContext: reg.ets.applicableCo2T, fromCalc: tt.ets.applicableT, rel, pass: rel < 0.001 });
      if (rel >= 0.001) {
        warnings.push({ level: 'warn', text: `ETS 两条计算路径不一致：上下文 ${reg.ets.applicableCo2T} vs 计算库 ${tt.ets.applicableT}` });
      }
    }
    if (reg.fuelEu && tt.fuelEu.ok) {
      const d = Math.abs((reg.fuelEu.ghgIntensity || 0) - tt.fuelEu.intensity);
      const rel = tt.fuelEu.intensity > 0 ? d / tt.fuelEu.intensity : 0;
      xcheck.push({ item: 'FuelEU 强度', fromContext: reg.fuelEu.ghgIntensity, fromCalc: tt.fuelEu.intensity, rel, pass: rel < 0.001 });
    }
    if (reg.cii && tt.cii.ok) {
      const d = Math.abs((reg.cii.attainedCii || 0) - tt.cii.attainedCii);
      const rel = tt.cii.attainedCii > 0 ? d / tt.cii.attainedCii : 0;
      xcheck.push({ item: 'CII 实际值', fromContext: reg.cii.attainedCii, fromCalc: tt.cii.attainedCii, rel, pass: rel < 0.001 });
    }

    /* ---------- 8. 假设 ---------- */
    const A = ctx.assumptions(i.assumptions || {}, [
      'euaPrice', 'fuelPrice', 'seaMargin', 'sfoc', 'ageFactor',
      'resistance', 'distance', 'ch4Slip', 'gwpBasis',
    ]);
    A.needDisclose.forEach(a => {
      warnings.push({
        level: 'info',
        text: `市场假设「${a.label}」取 ${a.value}${a.unit ? ' ' + a.unit : ''}，` +
              `属参考值，正式决策前请按当日行情覆盖`,
      });
    });

    /* ---------- 9. 上游警告合并 ---------- */
    (vc.shipMeta && vc.shipMeta.warnings ? vc.shipMeta.warnings : []).forEach(w => {
      warnings.push({ level: w.level || 'info', text: w.text });
    });
    (vc.shipMeta && vc.shipMeta.notes ? vc.shipMeta.notes : []).forEach(t => {
      warnings.push({ level: 'info', text: t });
    });

    /* ---------- 10. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({
        level: 'warn',
        text: `轨迹有 ${audit.dangling.length} 处悬空引用：` +
              audit.dangling.map(d => d.node + '→' + d.missing).slice(0, 4).join('，'),
      });
    }

    /* ---------- 11. 返回 ---------- */
    return {
      ship: {
        category: i.category,
        size: ship.size, sizeBasis: ship.sizeBasis,
        dimensions: ship.dimensions,
        engine: { smcr: ship.engine.smcr, vDesign: ship.engine.vDesign, sfoc: ship.engine.sfocBase },
        capacity: ship.capacity,
        ciiProfile: ship.ciiProfile,
        reliability: vc.shipMeta ? vc.shipMeta.reliability : null,
      },
      // 环境明细：洋流 / 季风 / 冰区 / 阻力分解，全部来自 voyageContext 的 env
      environment: (function () {
        const e = vc.environment || {};
        const t = e.totals || {};
        const currents = (e.currentEffects || []).map(function (cu) {
          const raw = (DATA.oceanography.currents || []).find(function (x) { return x.id === cu.id; });
          return {
            id: cu.id,
            nameZh: cu.nameZh,
            corridor: cu.corridor,
            speedKn: cu.speedKn,
            dirDeg: cu.currentDirDeg,
            dirName: cu.currentDirName,
            relDeg: cu.relDeg,
            componentKn: cu.componentKn,   // 已加权
            rawKn: cu.rawKn,               // 若全程影响
            coverage: cu.coverage,
            effect: cu.effect,
            basis: cu.basis,               // monthly / seasonal / annual
            seasonalNote: cu.seasonalNote,
            // 实测收益（决策参考，不进油耗公式）
            potentialGain: raw && raw.fuelEffectPct ? {
              ridingPct: raw.fuelEffectPct.riding,
              avoidingPct: raw.fuelEffectPct.avoiding,
            } : null,
            verified: raw ? !!raw.verified : null,
          };
        });
        const windBelts = (e.windBeltEffects || []).map(function (w) {
          return {
            id: w.id, nameZh: w.nameZh, nameEn: w.nameEn, group: w.group,
            latitudeBand: w.latitudeBand,
            windFromDeg: w.windFromDeg, windFromName: w.windFromName,
            beaufort: w.beaufort, meanKn: w.meanKn,
            coverage: w.coverage, coveredNm: w.coveredNm,
            meanBearingDeg: w.meanBearingDeg, meanBearingName: w.meanBearingName,
            bowAngleDeg: w.bowAngleDeg, dirFactor: w.dirFactor,
            aertssenPct: w.aertssenPct, resistancePct: w.resistancePct,
            note: w.note,
          };
        });
        const monsoons = (e.windEffects || []).map(function (w) {
          return {
            id: w.id, nameZh: w.nameZh, active: !!w.active,
            corridor: w.corridor, label: w.label,
            resistancePct: w.resistancePct != null ? w.resistancePct : null,
            bowAngleDeg: w.bowAngleDeg != null ? w.bowAngleDeg : null,
          };
        });
        const iceZones = (e.iceEffects || []).map(function (z) {
          return { id: z.id, nameZh: z.nameZh, inSeason: !!z.inSeason, requirement: z.requirement };
        });
        return {
          currents: currents,
          currentTotalKn: t.netCurrentKn != null ? t.netCurrentKn : null,
          currentCoverageTotal: t.currentCoverageTotal != null ? t.currentCoverageTotal : null,
          monsoons: monsoons,
          windBelts: windBelts,
          windBeltPct: t.windBeltResistancePct != null ? t.windBeltResistancePct : null,
          iceZones: iceZones,
          resistance: {
            seasonalPct: t.seasonalResistancePct != null ? t.seasonalResistancePct : null,
            windPct: t.windResistancePct != null ? t.windResistancePct : null,
            windBeltPct: t.windBeltResistancePct != null ? t.windBeltResistancePct : null,
            icePct: t.iceResistancePct != null ? t.iceResistancePct : null,
            combinedPct: t.combinedResistancePct != null ? t.combinedResistancePct : null,
            factor: voy.resistanceFactor,
          },
          // 一句话说明这三个数怎么来的
          note: '对地航速 = 实际航速 + 洋流净分量；日耗 = 基础日耗 × 阻力修正；'
                + '洋流分量已按「该洋流路径长度 ÷ 走廊航段长度」加权，不是全程影响',
        };
      })(),
      voyage: {
        routeId: route.id, routeName: route.fromZh + ' → ' + route.toZh,
        distanceNm: route.distanceNm, geoScope: route.geoScope, etsShare: route.etsShare,
        speedKn: voy.speedKn, groundSpeedKn: voy.groundSpeedKn,
        resistanceFactor: voy.resistanceFactor,
        fuelTpd: voy.fuelTpd, days: voy.days, fuelT: voy.voyageFuelT,
        // 时间与油耗的分段构成：海上段 vs 运河/海峡通过段
        seaHours: voy.seaHours != null ? voy.seaHours : null,
        seaNm: voy.seaNm != null ? voy.seaNm : null,
        transitHours: voy.transitHours != null ? voy.transitHours : 0,
        transitNm: voy.transitNm != null ? voy.transitNm : 0,
        transitFuelT: voy.transitFuelT != null ? voy.transitFuelT : 0,
        seaFuelT: voy.seaFuelT != null ? voy.seaFuelT : null,
        transits: voy.transits || [],
        // 吃水/船宽超限的咽喉；为 null 表示全部可通行
        blockedChokepoints: voy.blockedChokepoints || null,
        scenario: voy.scenario || null,
        fuel: { id: fuel.id, nameZh: fuel.nameZh, cf: fuel.cf, lcv: fuel.lcv,
                wtt: fuel.wtt, ttw: fuel.ttw, wtw: fuel.wtw },
        month: month, year: year,
        // 这几个是 M1.1 的输入：回传后下游（M2.1 存档 / M2.2 对比 / M2.4 预设对比）才能无损重算
        buildYear: i.buildYear != null ? Number(i.buildYear) : null,
        iceClass: !!i.iceClass,
        isRfnbo: !!i.isRfnbo,
        berthEnergyMj: i.berthEnergyMj != null ? Number(i.berthEnergyMj) : null,
      },
      emissions: {
        co2T: em5.co2T, ch4T: em5.ch4T, n2oT: em5.n2oT,
        ttwCo2eAr5: em5.ttwCo2eT,
        wttCo2e: em5.wttCo2eT,
        wtwCo2eAr4: em4.ok ? em4.co2eT : null,
        breakdown: {
          co2Pct: em5.breakdown.co2SharePct,
          ch4Pct: em5.breakdown.ch4SharePct,
          n2oPct: em5.breakdown.n2oSharePct,
          wttPct: em5.breakdown.wttSharePct,
        },
      },
      ets: tt.ets.ok ? tt.ets : null,
      fuelEu: tt.fuelEu.ok ? tt.fuelEu : null,
      cii: tt.cii.ok ? tt.cii : null,
      summary: tt.summary,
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
