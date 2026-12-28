/**
 * engine/calc.js —— 三轨计算函数库
 *
 * 定位：数据层之上、业务决策之下的一层纯计算。不做决策、不做建议，
 *       只把 EU ETS / FuelEU / CII 的公式固化成可复用的函数，
 *       并把每一步的中间量原样返回，便于上层做计算轨迹追溯。
 *
 * 依赖：DATA.fuels / DATA.regParams / DATA.shipTypes.ciiProfiles
 *       （通过全局 DATA 读取，与 store.js 一致）
 *
 * 三条铁律：
 *   1. GWP 必须按口径取：ets / imoLca 用 AR5(28/265)，fuelEu 用 AR4(25/298)
 *   2. ETS 2026 起含 CH4/N2O；CII 只算 CO2；FuelEU 是 WtW —— 三者不可互换
 *   3. 所有函数返回 { ok, ... } 且含中间量，失败时返回 { ok:false, error }
 */
const Calc = (function () {
  'use strict';

  const R = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d)) / Math.pow(10, d);

  const RP = () => DATA.regParams;
  const FUELS = () => DATA.fuels.items;

  /* ============ 基础：GWP 与燃料因子 ============ */

  /**
   * 取指定口径的 GWP
   * @param {'ets'|'fuelEu'|'imoLca'} basis
   */
  function gwp(basis) {
    const g = RP().gwp;
    const b = basis === 'fuelEu' ? 'fuelEu'
            : basis === 'imoLca' ? 'imoLca'
            : 'ets';
    const v = g[b];
    if (!v) return { ok: false, error: `未知 GWP 口径 ${basis}` };
    return { ok: true, basis: b, CO2: v.CO2, CH4: v.CH4, N2O: v.N2O, ipcc: v.basis, source: v.source };
  }

  function getFuel(fuelId) {
    return FUELS().find(f => f.id === fuelId) || null;
  }

  /**
   * 按 MEPC.391(81) 算 TtW 强度
   * TtW = [(1·cf) + (GWP_CH4·ch4Ef) + (GWP_N2O·n2oEf)]·(1 − slip)/LCV + GWP_CH4·slip/LCV
   * 单位 gCO2eq/MJ（cf/ef 为 g 气体 / g 燃料，LCV 为 MJ/t）
   */
  function ttw(fuelId, basis) {
    const f = getFuel(fuelId);
    if (!f) return { ok: false, error: `燃料不存在：${fuelId}` };
    const g = gwp(basis);
    if (!g.ok) return g;
    if (f.ch4Ef == null || f.n2oEf == null) {
      return { ok: false, error: `${fuelId} 的 CH4/N2O 燃烧因子尚未在 MEPC.391(81) 附录 2 给出定值，无法按公式复算`,
               fallback: { ttw: f.ttw, wtw: f.wtw } };
    }
    const slip = basis === 'fuelEu' ? (f.ch4SlipEu != null ? f.ch4SlipEu : f.ch4Slip)
                                    : (f.ch4SlipRegulatory != null ? f.ch4SlipRegulatory : f.ch4Slip);
    const lcv = basis === 'fuelEu' ? (f.lcvEu || f.lcv) : f.lcv;
    const perG = (f.cf + g.CH4 * f.ch4Ef + g.N2O * f.n2oEf) * (1 - slip)
               + g.CH4 * slip;
    const value = perG / (lcv / 1e6);
    return {
      ok: true, fuelId, basis: g.basis,
      cf: f.cf, ch4Ef: f.ch4Ef, n2oEf: f.n2oEf, slip, lcv,
      gwpCh4: g.CH4, gwpN2o: g.N2O,
      ttw: R(value, 2),
      wtt: f.wtt,
      wtw: R(f.wtt + value, 2),
      formula: '[(cf + GWP_CH4·ch4Ef + GWP_N2O·n2oEf)·(1−slip) + GWP_CH4·slip] / LCV × 1e6',
    };
  }

  /** 取燃料的两套 WtW（AR4 = FuelEU；AR5 = ETS/IMO） */
  function fuelIntensity(fuelId) {
    const f = getFuel(fuelId);
    if (!f) return { ok: false, error: `燃料不存在：${fuelId}` };
    const a4 = ttw(fuelId, 'fuelEu');
    const a5 = ttw(fuelId, 'ets');
    return {
      ok: true, fuelId,
      ar4: a4.ok ? { wtt: a4.wtt, ttw: a4.ttw, wtw: a4.wtw } : null,
      ar5: a5.ok ? { wtt: a5.wtt, ttw: a5.ttw, wtw: a5.wtw } : null,
      note: 'AR4 用于 FuelEU，AR5 用于 EU ETS / IMO LCA。两者不可混用。',
    };
  }

  /* ============ 排放量 ============ */

  /**
   * 由燃油消耗算排放
   * @param {number} fuelT 燃油消耗（吨）
   * @param {string} fuelId
   * @param {'ets'|'fuelEu'|'imoLca'} basis
   */
  function emissions(fuelT, fuelId, basis) {
    const f = getFuel(fuelId);
    if (!f) return { ok: false, error: `燃料不存在：${fuelId}` };
    const g = gwp(basis);
    if (!g.ok) return g;
    if (!(fuelT > 0)) return { ok: false, error: '燃油消耗必须为正数' };

    const slip = basis === 'fuelEu' ? (f.ch4SlipEu != null ? f.ch4SlipEu : f.ch4Slip || 0)
                                    : (f.ch4SlipRegulatory != null ? f.ch4SlipRegulatory : f.ch4Slip || 0);
    const co2 = fuelT * f.cf;
    const ch4 = fuelT * ((f.ch4Ef || 0) + slip);   // 燃烧产生 + 未燃逃逸
    const n2o = fuelT * (f.n2oEf || 0);
    const ttwCo2e = co2 + g.CH4 * ch4 + g.N2O * n2o;
    const energyMj = fuelT * (basis === 'fuelEu' ? (f.lcvEu || f.lcv) : f.lcv);

    // WtT（上游）排放：wtt 的单位是 gCO2eq/MJ，乘能耗即得上游总排放
    const wttG = (f.wtt || 0) * energyMj;
    const wtwCo2e = ttwCo2e + wttG / 1e6;

    return {
      ok: true, fuelId, fuelT, basis: g.basis,
      co2T: R(co2, 3),
      ch4T: R(ch4, 5),
      n2oT: R(n2o, 5),
      ttwCo2eT: R(ttwCo2e, 3),          // Tank-to-Wake
      wttCo2eT: R(wttG / 1e6, 3),       // Well-to-Tank（上游）
      co2eT: R(wtwCo2e, 3),             // Well-to-Wake 合计
      energyMj: R(energyMj, 0),
      ttwIntensity: energyMj > 0 ? R(ttwCo2e * 1e6 / energyMj, 2) : null,
      // FuelEU 的 GHG 强度是 WtW，不是 TtW
      ghgIntensity: energyMj > 0 ? R(wtwCo2e * 1e6 / energyMj, 2) : null,
      breakdown: {
        co2SharePct: wtwCo2e > 0 ? R(co2 / wtwCo2e * 100, 2) : null,
        ch4SharePct: wtwCo2e > 0 ? R(g.CH4 * ch4 / wtwCo2e * 100, 2) : null,
        n2oSharePct: wtwCo2e > 0 ? R(g.N2O * n2o / wtwCo2e * 100, 2) : null,
        wttSharePct: wtwCo2e > 0 ? R(wttG / 1e6 / wtwCo2e * 100, 2) : null,
      },
      gwpUsed: { CH4: g.CH4, N2O: g.N2O, ipcc: g.ipcc },
      note: 'co2eT 为 WtW（含上游 WtT）；ttwCo2eT 为纯燃烧段。FuelEU 用 WtW，EU ETS 不纳入 WtT。',
    };
  }

  /* ============ 一、EU ETS ============ */

  /**
   * @param {object} o
   *   fuelT        燃油消耗（吨）
   *   fuelId       燃料
   *   year         排放年度
   *   geoScope     intra_eu / into_eu / out_of_eu / non_eu
   *   iceClass     是否冰级船（可选）
   *   euaPrice     EUA 单价（可选，默认取 regParams.market.euaPriceEur）
   */
  function ets(o) {
    const rp = RP();
    const year = o.year || new Date().getFullYear();
    const em = emissions(o.fuelT, o.fuelId, 'ets');
    if (!em.ok) return em;

    const phaseIn = rp.ets.phaseIn[String(year)] != null
      ? rp.ets.phaseIn[String(year)] : rp.ets.phaseIn.default;
    const geoShare = rp.ets.geoShare[o.geoScope] != null
      ? rp.ets.geoShare[o.geoScope] : 0;
    const gasScope = rp.ets.gasScope[String(year)] || rp.ets.gasScope.default;
    // 2026 前只算 CO2。注意：EU ETS 只覆盖船上排放（Tank-to-Wake），不含上游 WtT
    const baseT = gasScope.includes('CH4') ? em.ttwCo2eT : em.co2T;
    const iceRed = o.iceClass ? (1 - (rp.ets.iceClassReduction || 0)) : 1;
    const applicableT = baseT * phaseIn * geoShare * iceRed;
    const price = o.euaPrice != null ? o.euaPrice : rp.market.euaPriceEur;

    return {
      ok: true, year,
      emissions: { co2T: em.co2T, ch4T: em.ch4T, n2oT: em.n2oT,
                   ttwCo2eT: em.ttwCo2eT, wttCo2eT: em.wttCo2eT, wtwCo2eT: em.co2eT },
      gasScope,
      baseForQuotaT: R(baseT, 3),
      phaseIn, geoShare, iceClassReduction: o.iceClass ? (1 - iceRed) : 0,
      applicableT: R(applicableT, 3),
      euaPriceEur: price,
      costEur: R(applicableT * price, 0),
      formula: '应缴配额 = 排放量 × 年度纳入比例 × 航次计入份额 × (1 − 冰级减免)',
      note: gasScope.length === 1 ? '该年度只计 CO2' : '该年度按 CO2e 计价（含 CH4/N2O，GWP 用 AR5）',
    };
  }

  /* ============ 二、FuelEU ============ */

  /**
   * @param {object} o
   *   fuelT      燃油消耗（吨）
   *   fuelId     燃料
   *   year       报告期年份
   *   geoScope   intra_eu / into_eu / out_of_eu / non_eu
   *   berthEnergyMj  在欧盟港口停泊消耗的能量（可选，按 100% 计入）
   *   isRfnbo    该燃料是否认证为 RFNBO（决定 RWD 是否生效）
   */
  function fuelEu(o) {
    const rp = RP();
    const year = o.year || new Date().getFullYear();
    const f = getFuel(o.fuelId);
    if (!f) return { ok: false, error: `燃料不存在：${o.fuelId}` };

    const em = emissions(o.fuelT, o.fuelId, 'fuelEu');
    if (!em.ok) return em;

    const lim = (rp.fuelEu.limits || []).find(l => year >= l.from && year <= l.to);
    const limit = lim ? lim.value : rp.fuelEu.baseline.value;

    // RFNBO 乘数：作用在能量项（分母），等效于强度减半
    const rfn = rp.fuelEu.rfnbo || {};
    const rwdApplies = !!o.isRfnbo && year >= (rfn.validFrom || 2025) && year <= (rfn.validTo || 2033);
    const rwd = rwdApplies ? (rfn.rewardFactor || 1) : 1;

    const geoShare = rp.fuelEu.geoShare[o.geoScope] != null
      ? rp.fuelEu.geoShare[o.geoScope] : 0;
    const berthMj = o.berthEnergyMj || 0;

    // 计入能量：航行能量 × 地理份额 + 停泊能量 × 100%
    const voyageEnergyInScope = em.energyMj * geoShare;
    const berthEnergyInScope = berthMj * (rp.fuelEu.geoShare.berthInEu || 1);
    const energyInScope = voyageEnergyInScope + berthEnergyInScope;

    // 强度：RFNBO 时能量按 RWD 倍计入，排放不变
    const effectiveIntensity = rwd > 1
      ? (em.co2eT * 1e6) / (em.energyMj * rwd)
      : em.ghgIntensity;

    const balance = (limit - effectiveIntensity) * energyInScope;   // gCO2eq
    const deficitG = Math.max(0, -balance);

    // 法规 Reg. (EU) 2023/1805 Annex IV Part B：
    //   Penalty = |CB| / (GHGIE_actual × 41,000) × 2,400
    // 分母里的 intensity 是「该船自己的强度」——它把 gCO2eq 的亏欠换算成
    // 「多少吨该船燃料的排放」。用 limit 代替是 2026 年的修正案提议，尚未生效。
    // energyPerTonneVlsfo 已经是 MJ/t，不能再乘 1000。
    const vlsfoMjPerTonne = rp.fuelEu.penalty.energyPerTonneVlsfo || 41000;
    const gCo2eqPerTonneFuel = effectiveIntensity * vlsfoMjPerTonne;
    const deficitVlsfoe = gCo2eqPerTonneFuel > 0
      ? deficitG / gCo2eqPerTonneFuel : 0;
    const penalty = deficitVlsfoe * rp.fuelEu.penalty.rateEurPerTonneVlsfoe;

    return {
      ok: true, year,
      intensity: R(effectiveIntensity, 2),
      intensityNoRwd: R(em.ghgIntensity, 2),
      limit: R(limit, 4),
      limitRange: lim ? `${lim.from}—${lim.to}` : 'baseline',
      energyMj: R(em.energyMj, 0),
      energyInScope: R(energyInScope, 0),
      geoShare,
      rfnbo: { isRfnbo: !!o.isRfnbo, rewardFactor: rwd, applied: rwdApplies },
      complianceBalanceG: R(balance, 0),
      compliant: balance >= 0,
      deficitVlsfoe: R(deficitVlsfoe, 3),
      penaltyEur: R(penalty, 0),
      // 换算中间量：|CB| ÷ (intensity × 41000) = tVLSFOe
      vlsfoeBasis: {
        deficitG: R(deficitG, 0),
        gCo2eqPerTonneFuel: R(gCo2eqPerTonneFuel, 0),
        vlsfoMjPerTonne: vlsfoMjPerTonne,
        note: '法规用船舶实际强度作分母；换成 limit 是 2026 年的修正案提议，未生效',
      },
      breakdown: em.breakdown,
      formula: 'CB = (limit − intensity) × energyInScope；罚金 = |CB| ÷ (intensity × 41,000) × 2,400',
      note: 'GHG 强度用 AR4 GWP（25/298），与 EU ETS 的 AR5 不同',
    };
  }

  /* ============ 三、CII ============ */

  /**
   * @param {object} o
   *   fuelT      燃油消耗（吨）
   *   fuelId     燃料
   *   distanceNm 航行距离（海里）
   *   capacity   容量值（DWT 或 GT，须与 ciiProfile.capacityBasis 对应）
   *   ciiProfile ciiProfiles 的键，如 'container' / 'bulk' / 'tanker'
   *   year       评级年度（取 Z 因子）
   */
  /**
   * CII 参考线：CII_ref = a × min(capacity, capacityCap)^(−c)
   *
   * MEPC.353(78) 对两个船型规定了容量上限：
   *   · Bulk carrier 279,000 DWT
   *   · Vehicle carrier 57,700 GT
   * 超过上限的部分参考线为平段。
   *
   * 注意：封顶只作用于参考线，不作用于 attained CII —— 后者必须用真实容量。
   * @returns {{ref:number, refCapacity:number, capped:boolean, cap:number|null}}
   */
  function ciiReference(prof, capacity) {
    const cap = (prof && prof.capacityCap != null) ? prof.capacityCap : null;
    // fixedCapacity：规范说「不管实际多大，参考线容量恒取这个值」——
    // MEPC.353(78) 的 LNG 船 <65,000 DWT 档就是这种（Capacity = 65,000 固定）
    const fixed = (prof && prof.fixedCapacity != null) ? prof.fixedCapacity : null;
    let refCapacity = capacity;
    if (fixed != null && fixed > 0) refCapacity = fixed;
    else if (cap != null && capacity > cap) refCapacity = cap;
    const ref = (prof && refCapacity > 0)
      ? prof.a * Math.pow(refCapacity, -prof.c) : null;
    return {
      ref: ref,
      refCapacity: refCapacity,
      capped: (fixed != null && fixed > 0) || (cap != null && capacity > cap),
      cap: (fixed != null && fixed > 0) ? fixed : cap,
      fixed: fixed != null && fixed > 0,
    };
  }

  function cii(o) {
    const rp = RP();
    const year = o.year || new Date().getFullYear();
    const prof = DATA.shipTypes.ciiProfiles[o.ciiProfile];
    if (!prof) return { ok: false, error: `CII profile 不存在：${o.ciiProfile}` };
    if (!(o.capacity > 0)) return { ok: false, error: '容量必须为正数' };
    if (!(o.distanceNm > 0)) return { ok: false, error: '航行距离必须为正数' };

    const f = getFuel(o.fuelId);
    if (!f) return { ok: false, error: `燃料不存在：${o.fuelId}` };

    // CII 只算 CO2，不含 CH4/N2O
    const co2T = o.fuelT * f.cf;
    const attained = (co2T * 1e6) / (o.capacity * o.distanceNm);

    // MEPC.353(78) 的容量封顶统一在 ciiReference 里处理，
    // 避免 m1b.js 那份实现漏掉（曾因此产生 8 项跨路径不一致）。
    const refInfo = ciiReference(prof, o.capacity);
    const ref = refInfo.ref;
    const refCapacity = refInfo.refCapacity;
    const capCap = refInfo.cap;
    const zRaw = rp.cii.reductionFactors[String(year)];
    // reductionFactors 里除年份外还有 note / source 两个字符串键，必须排除
    const z = (typeof zRaw === 'number') ? zRaw : null;
    const required = z != null ? ref * (1 - z / 100) : null;
    const ratio = required ? attained / required : null;

    let rating = null;
    const b = prof.boundaries || {};
    if (ratio != null) {
      rating = ratio < b.ab ? 'A' : ratio < b.bc ? 'B'
             : ratio < b.cd ? 'C' : ratio < b.de ? 'D' : 'E';
    }
    const needCorrectionPlan = rating === 'E' || rating === 'D';

    // 法规年限覆盖情况——不能静默返回空白
    const availYears = Object.keys(rp.cii.reductionFactors)
      .filter(function (k) { return typeof rp.cii.reductionFactors[k] === 'number'; })
      .map(Number).sort(function (a, b2) { return a - b2; });
    const ratingUnavailable = (rating == null);
    let unavailableReason = null;
    if (ratingUnavailable) {
      if (z == null) {
        const lo = availYears.length ? availYears[0] : null;
        const hi = availYears.length ? availYears[availYears.length - 1] : null;
        unavailableReason = '法规 Z 因子只覆盖 ' + lo + '—' + hi + ' 年，' + year +
          ' 年暂无规定收紧路径（MEPC 尚未公布），评级不可计算';
      } else {
        unavailableReason = '评级所需参数缺失';
      }
    }

    return {
      ok: true, year,
      co2T: R(co2T, 3),
      attainedCii: R(attained, 4),
      referenceCii: R(ref, 4),
      capacityUsed: {
        actual: o.capacity,
        forReference: refCapacity,
        capped: refCapacity !== o.capacity,
        cap: capCap != null ? capCap : null,
        fixed: !!refInfo.fixed,
        note: refInfo.fixed
          ? 'MEPC.353(78)：该档参考线的 Capacity 固定按 ' + capCap + ' 计（不随实际容量变）；attained 仍用真实容量'
          : (capCap != null
            ? 'MEPC.353(78) 规定参考线容量上限 ' + capCap + '；attained 仍用真实容量'
            : '该船型无容量上限'),
      },
      zFactorPct: z != null ? z : null,
      requiredCii: required != null ? R(required, 4) : null,
      ratio: ratio != null ? R(ratio, 4) : null,
      rating,
      ratingUnavailable: ratingUnavailable,
      unavailableReason: unavailableReason,
      availableYears: availYears,
      ciiProfile: o.ciiProfile,
      capacityBasis: prof.capacityBasis,
      boundaries: b,
      correctionPlanFlag: needCorrectionPlan,
      correctionPlanNote: needCorrectionPlan
        ? (rating === 'E' ? '当年 E 级：须提交纠正计划' : 'D 级：若连续三年则为触发条件，需跟踪前两年评级')
        : null,
      formula: 'attained = CO2(g) ÷ (容量 × 距离 nm)；required = a·容量^(−c) × (1 − Z/100)',
      note: 'CII 只算 CO2。单航次结果仅为示意，年度评级须汇总全年数据。',
    };
  }

  /* ============ 四、合规池（Pooling） ============ */

  /**
   * FuelEU 合规池（Art.21）
   * @param {Array} ships  [{ id, balanceG }] 或 [{ id, ...fuelEu 参数 }]
   * @param {Object|null} allocation  可选，{ shipId: balanceAfterG }。
   *        不给则只校验 C1；给了则同时校验 C1—C3 与守恒。
   *
   * Art.21(4) 三条硬约束：
   *   C1  池合计必须为正或零              Σ ACB_i ≥ 0
   *   C2  进池赤字的船，分配后赤字不得更大   若 ACB_i < 0 则 ACB_i_after ≥ ACB_i
   *   C3  进池盈余的船，分配后不得变赤字     若 ACB_i ≥ 0 则 ACB_i_after ≥ 0
   * 法规不规定分配公式（Art.21(2)(ii) 只要求登记结果），此处只校验不生成。
   */
  function pool(ships, allocation) {
    if (!Array.isArray(ships) || ships.length < 2) {
      return { ok: false, error: '合规池至少需要 2 艘船（Art.21）' };
    }
    const rows = ships.map(s => {
      let bal = s.balanceG;
      if (bal == null) {
        const r = fuelEu(s);
        if (!r.ok) return { id: s.id, error: r.error, balanceG: null };
        bal = r.complianceBalanceG;
      }
      return {
        id: s.id, balanceG: bal,
        status: bal >= 0 ? 'surplus' : 'deficit',
      };
    });
    const bad = rows.filter(r => r.balanceG == null);
    if (bad.length) return { ok: false, error: '部分船舶无法计算余额', rows };

    const total = rows.reduce((a, r) => a + r.balanceG, 0);
    const fx = RP().fuelEu.flexibility.pooling;
    const minShips = fx.minShips || 2;

    const out = {
      ok: true,
      shipCount: rows.length,
      rows: rows.map(r => ({ ...r, balanceG: R(r.balanceG, 0) })),
      totalBalanceG: R(total, 0),
      minShips,
      meetsMinShips: rows.length >= minShips,
      constraints: [],
      allocationPrescribed: false,
      allocationNote: 'Art.21(2)(ii) 只要求登记分配结果；法规不规定分配公式，由参与者与验证方协商',
      sources: 'Regulation (EU) 2023/1805 Art.21 / EC 验证指南 §4.3 / EMSA',
    };

    const c1 = total >= 0;
    out.constraints.push({
      id: 'C1', rule: '池合计必须为正或零', expression: 'Σ ACB ≥ 0',
      value: R(total, 0), pass: c1,
    });
    out.compliant = c1;

    if (allocation && typeof allocation === 'object') {
      const ids = rows.map(r => r.id);
      const miss = ids.filter(id => allocation[id] == null);
      if (miss.length) {
        out.allocationError = '分配结果缺少船舶：' + miss.join(', ');
        out.compliant = false;
        return out;
      }
      const afterSum = ids.reduce((a, id) => a + Number(allocation[id]), 0);
      const conservation = Math.abs(afterSum - total) <= 1;
      let c2 = true, c3 = true;
      const detail = [];
      rows.forEach(r => {
        const after = Number(allocation[r.id]);
        const d = { id: r.id, before: R(r.balanceG, 0), after: R(after, 0) };
        if (r.balanceG < 0 && after < r.balanceG) { c2 = false; d.c2Fail = true; }
        if (r.balanceG >= 0 && after < 0) { c3 = false; d.c3Fail = true; }
        detail.push(d);
      });
      out.allocation = detail;
      out.constraints.push({
        id: 'C2', rule: '进池赤字的船，分配后赤字不得更大',
        expression: '若 ACB < 0 则 ACB_after ≥ ACB', pass: c2,
      });
      out.constraints.push({
        id: 'C3', rule: '进池盈余的船，分配后不得变赤字',
        expression: '若 ACB ≥ 0 则 ACB_after ≥ 0', pass: c3,
      });
      out.constraints.push({
        id: 'C0', rule: '分配前后总额守恒（验证方必查）',
        expression: 'Σ ACB_after = Σ ACB',
        before: R(total, 0), after: R(afterSum, 0), pass: conservation,
      });
      out.compliant = c1 && c2 && c3 && conservation;
    }

    out.note = out.compliant
      ? '池内合计余额为正或零，整池视为合规（单船可以赤字）'
      : '池不合规，见 constraints';
    out.exclusions = {
      noBorrowing: '进池的船当年不得借用（Art.21(7)）',
      onePerPeriod: '一船一期只能进一个池（Art.21(1)）',
      sameVerifier: '整池用同一个验证方',
      deadline: (fx.deadline || '4 月 30 日前由验证方登记最终构成与分配'),
    };
    out.formula = 'ACB_i = CB_i + bankedIn − borrowedIn；Σ ACB_i ≥ 0';
    return out;
  }

  /* ============ 五、多年 Banking / Borrowing ============ */

  /**
   * @param {Array} years [{ year, balanceG }] 按年份升序
   * 规则：正余额可存入后续年度使用（无上限）；可向未来借用当期限值的 2%，偿还 ×1.1；不得连续两年借用
   */
  function bank(years) {
    const rp = RP().fuelEu.flexibility;
    if (!Array.isArray(years) || !years.length) {
      return { ok: false, error: '需要至少一个年度数据' };
    }
    let carry = 0;              // 结转的正余额
    let borrowedPrev = false;   // 上一年是否借用
    const rows = [];
    let violations = 0;

    years.forEach((y, i) => {
      const own = y.balanceG;
      const avail = own + carry;
      let borrow = 0, repay = 0, row = { year: y.year, ownG: R(own, 0), carryInG: R(carry, 0) };

      if (avail < 0) {
        // 需要借用
        if (borrowedPrev) {
          row.violation = '连续两年借用，违反 FuelEU 规则';
          violations++;
        }
        // 借用上限按当期限值的 2%（用能量折算）
        const cap = y.limitG ? y.limitG * (rp.borrowing.limitOfLimit || 0.02) : Infinity;
        borrow = Math.min(-avail, cap);
        repay = borrow * (rp.borrowing.repayFactor || 1.1);
        row.borrowG = R(borrow, 0);
        row.repayG = R(repay, 0);
        row.capExceeded = (-avail) > cap;
        carry = -(borrow * (rp.borrowing.repayFactor || 1.1) - borrow) - (-avail - borrow);
        // 简化：借来的先补平，剩余赤字即为不合规
        row.remainingDeficitG = R(-(avail + borrow), 0);
        row.compliant = Math.abs(avail + borrow) < 1e-6;
        borrowedPrev = true;
      } else {
        row.compliant = true;
        carry = avail;
        borrowedPrev = false;
      }
      row.carryOutG = R(carry, 0);
      rows.push(row);
    });

    return {
      ok: true,
      rows,
      violations,
      carryOutG: R(carry, 0),
      note: '正余额可无限期结转；借用上限为当期限值的 2%，偿还 ×1.1，且不得连续两年借用',
      caveat: '借用的年度顺序与偿还的时序依赖具体提交策略，本函数给出的是简化路径，实际申报需按主管机关要求逐年确认',
    };
  }

  /* ============ 六、组合：一次算三轨 ============ */

  /**
   * 一次给出三轨结果，供决策层对比
   * @param {object} o  { fuelT, fuelId, distanceNm, capacity, ciiProfile, year, geoScope, iceClass, isRfnbo, berthEnergyMj }
   */
  function tripleTrack(o) {
    const e = ets(o);
    const f = fuelEu(o);
    const c = cii(o);
    const out = { ok: true, ets: e, fuelEu: f, cii: c };
    const errs = [];
    if (!e.ok) errs.push('ETS：' + e.error);
    if (!f.ok) errs.push('FuelEU：' + f.error);
    if (!c.ok) errs.push('CII：' + c.error);
    if (errs.length) out.errors = errs;
    out.summary = {
      etsCostEur: e.ok ? e.costEur : null,
      fuelEuCostEur: f.ok ? f.penaltyEur : null,
      ciiRating: c.ok ? c.rating : null,
      totalCostEur: (e.ok ? e.costEur : 0) + (f.ok ? f.penaltyEur : 0),
    };
    return out;
  }

  return {
    gwp, ttw, fuelIntensity, emissions,
    ets, fuelEu, cii, ciiReference,
    pool, bank, tripleTrack,
  };
})();

if (typeof module !== 'undefined') module.exports = Calc;
