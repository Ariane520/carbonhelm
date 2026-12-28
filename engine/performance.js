/**
 * 碳舵 · 船舶性能推算引擎（Performance）v2
 * ------------------------------------------------------------
 * 产品决策：必填 4 项（证书上有的）+ 选填 3 项（提高精度）+ 其余函数推算。
 *
 * v2 三项重大改进：
 *  ① 函数覆盖 5,000 DWT → 各类别世界最大吨位，任意输入都能出结果
 *  ② SFOC 改按「机型代际」分档（小吨位四冲程 195 g/kWh，大吨位二冲程 164），
 *     因为它本质不是吨位的连续函数，而是机型的选择
 *  ③ 燃料不单独建函数：MAN 官方 G95ME 数据证明发动机热耗率与燃料无关
 *     （LNG / 甲醇 / 燃油三种模式热耗率均在 6,400—7,000 kJ/kWh，差异 <5%），
 *     质量流量的差异全部来自燃料低位热值，故用「统一热耗率 + LCV 换算」
 *
 * 依据：
 *  · 幂律 y = a·DWT^b —— 与 IMO EEDI 参考线同构（MEPC.215(63)）
 *  · 建造年份修正 —— IMO DCS：EEDI 船优于 EEDI 前船（油轮 18—23%）
 *  · 燃料换算 —— MAN Energy Solutions Marine Engine Programme 2025
 */
const Performance = (function () {
  'use strict';

  const R = (x, d) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };
  const DATA_SCALING = () => (typeof DATA !== 'undefined' ? DATA.scaling : null);

  // 辅机负荷系数与功率/SFOC 公式统一由 Scale 提供（单一真相源）
  const auxLoadFactor = (prof) =>
    (typeof Scale !== 'undefined' && Scale.auxLoadFactor) ? Scale.auxLoadFactor(prof) : 0.5;

  /** 设计分档跳变——连续函数在这些区间会给出物理上不存在的中间值 */
  const DESIGN_BREAKS = {
    '油轮': [
      { dwtLow: 65000, dwtHigh: 115000, param: 'beam',
        note: '此区间船宽存在分档跳变：运河型（Panamax/LR1）为 32.2 m 以通过巴拿马运河，'
              + 'Aframax 型为 42—44 m 不受运河限制。连续函数给出的中间值物理上不存在，请按实际船型核对。',
        options: [{ label: '运河型（≤32.31 m）', beam: 32.2 },
                  { label: 'Aframax 型（不受限）', beam: 44.0 }] },
    ],
    '散货船': [
      { dwtLow: 70000, dwtHigh: 90000, param: 'beam',
        note: '巴拿马型船宽上限 32.31 m（旧闸室）或 51.25 m（新闸室），请核对。',
        options: [{ label: '旧巴拿马型（≤32.31 m）', beam: 32.26 },
                  { label: '新巴拿马型', beam: 43.0 }] },
    ],
    '集装箱船': [
      { dwtLow: 90000, dwtHigh: 160000, param: 'beam',
        note: '船宽决定堆箱排数（18 排 45.6 m / 20 排 48.2 m / 22 排 51.2 m / 24 排 61.5 m），存在跳变。',
        options: [] },
    ],
  };

  /* ============ 大类解析（含函数继承）============ */
  function resolveCategory(cat) {
    const sc = DATA_SCALING();
    if (!sc) return { cat, inherited: false };
    const map = (sc.inherit && sc.inherit.map) || {};
    if (sc.categories[cat]) return { cat, inherited: false };
    if (map[cat] && sc.categories[map[cat]]) {
      return { cat: map[cat], inherited: true, from: cat, borrow: map[cat] };
    }
    // 再退一步：找样本最多的类别
    const best = Object.entries(sc.categories)
      .sort((a, b) => b[1].sampleSize - a[1].sampleSize)[0];
    return best ? { cat: best[0], inherited: true, from: cat, borrow: best[0], fallback: true } : { cat, inherited: false };
  }

  /* ============ SFOC 分档（按机型代际，非连续物理量）============ */
  function sfocBand(dwt) {
    const sc = DATA_SCALING();
    const bands = (sc && sc.sfocTable && sc.sfocTable.bands) || [];
    if (!bands.length) return { sfoc: 175, engineType: '未知', rpmRange: null };
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      if (dwt <= b.maxDwt) {
        // 相邻两档间线性内插，保证连续
        const prev = i > 0 ? bands[i - 1] : null;
        if (!prev) return { ...b };
        const lo = prev.maxDwt, hi = b.maxDwt;
        const t = (dwt - lo) / (hi - lo);
        return {
          sfoc: R(prev.sfoc + t * (b.sfoc - prev.sfoc), 1),
          engineType: b.engineType,
          rpmRange: b.rpmRange,
          band: b,
        };
      }
    }
    return { ...bands[bands.length - 1] };
  }

  /* ============ 燃料换算 ============ */
  /**
   * 关键：发动机热效率与燃料无关，质量流量由低位热值决定
   * 燃油质量流量 : LNG : 甲醇 = 1/LCV_燃油 : 1/LCV_LNG : 1/LCV_甲醇
   */
  function fuelFactor(fuelId) {
    const fuel = Store.getFuel(fuelId);
    if (!fuel) return null;
    const fm = (DATA.shipAnchors && DATA.shipAnchors.fuelMode) || null;
    const refLcv = (fm && fm.referenceLcv) || 42700;
    // 质量换算：同热耗率下，质量流量与 LCV 成反比
    const massRatio = refLcv / fuel.lcv;

    // 燃烧模式修正（热耗率差异）
    let modeKey = 'liquid', mode = null;
    const modes = (fm && fm.modes) || {};
    if (/^lng/.test(fuelId)) modeKey = fuelId === 'lng_otto' ? 'lng_otto' : 'lng_gi';
    else if (/^methanol/.test(fuelId)) modeKey = 'methanol_lgim';
    mode = modes[modeKey] || modes.liquid || { heatRateFactor: 1, pilotFraction: 0 };

    return {
      fuelId,
      fuelName: fuel.nameZh,
      lcv: fuel.lcv,
      massRatio: R(massRatio, 4),          // 相对参考燃料（MGO 42700）的质量倍数
      mode: modeKey,
      modeLabel: mode.label,
      heatRateFactor: mode.heatRateFactor,
      pilotFraction: mode.pilotFraction,
      effectiveRatio: R(massRatio * mode.heatRateFactor, 4),
      note: mode.note || null,
    };
  }

  /* ============ 建造年份修正 ============ */
  function ageFactor(category, year) {
    const sc = DATA_SCALING();
    const ac = sc && sc.ageCorrection;
    if (!ac) return { factor: 1, band: null, basis: '无数据' };
    const y = Number(year);
    if (!y) return { factor: 1, band: null, basis: '未提供建造年份，按 2020 年基准（因子 1.00）' };
    const band = ac.bands.find(b => y <= b.untilYear);
    if (!band) return { factor: 1, band: null, basis: '年份超范围' };
    const adj = (ac.categoryAdjust && ac.categoryAdjust[category] !== undefined)
      ? ac.categoryAdjust[category] : 1.0;
    const f = 1 + (band.factor - 1) * adj;
    return { factor: R(f, 3), band: band.label, basis: band.basis, categoryAdjust: adj };
  }

  /* ============ 辅机运行功率（IMO 权威值）============ */
  /**
   * 小船段（5,000—19,999 DWT）的辅机运行功率由 IMO MEPC 75/7/15 给出。
   * 这是「实际运行功率」，不是「安装容量」——安装容量通常是它的 2—4 倍。
   * 油耗必须按运行功率算，否则会把辅机高估一倍以上。
   *
   * 返回 null 表示该吨位/类别没有权威值，调用方回退到「安装容量 × 负荷率」。
   */
  /**
   * 查辅机海上运行功率（kW）。返回 { kw, basis, band, source } 或 null。
   *
   * 三层降级：
   *   1. auxiliary.byCategory[船型大类] —— Fourth GHG Study 2020 Table 17，按各类自己的基准查档
   *   2. auxiliary.bands 的 tanker / chemical 剖面 —— 同一张表，早先只录了这两类
   *   3. null —— 调用方用 auxTotal × 负荷率 兜底
   *
   * 为什么要有第 1 层：Table 17 各船型的分档单位不同（dwt / TEU / cbm），
   * 硬拿 DWT 去查 TEU 档会得到严重错误的值。
   */
  function auxRunningPower(category, dwt, capacity) {
    const aux = DATA.regParams && DATA.regParams.auxiliary;
    if (!aux) return null;
    const cap = capacity || {};

    /* ---- 1. byCategory ---- */
    const bc = aux.byCategory && aux.byCategory[category];
    if (bc && bc.enabled && bc.bands && bc.bands.length) {
      let v = null;
      if (bc.basis === 'dwt') {
        v = (cap.dwt != null) ? Number(cap.dwt) : Number(dwt);
      } else if (bc.basis === 'teu') {
        v = (cap.teu != null) ? Number(cap.teu) : null;
      } else if (bc.basis === 'cbm') {
        v = (cap.cbm != null) ? Number(cap.cbm) : null;
      } else if (bc.basis === 'gt') {
        v = (cap.gt != null) ? Number(cap.gt) : null;
      }
      if (v != null && isFinite(v)) {
        for (let i = 0; i < bc.bands.length; i++) {
          const b = bc.bands[i];
          if (v >= b.from && (b.to == null || v <= b.to)) {
            return {
              kw: b.sea,
              basis: bc.basis,
              band: b.from + (b.to == null ? '+' : '—' + b.to),
              source: 'Table 17 / ' + (bc.imoType || category),
              imoType: bc.imoType || null,
              // 借档：船型本身在 Table 17 里没有独立分档，用的是同类船型的档位
              approximate: bc.approximate === true,
              approximateReason: bc.approximateReason || null,
            };
          }
        }
      }
    }

    /* ---- 2. 旧 bands（tanker / chemical） ---- */
    if (aux.bands && aux.profileKeyMap) {
      const key = aux.profileKeyMap[category];
      if (key) {
        const d = Number(dwt);
        if (d) {
          for (let i = 0; i < aux.bands.length; i++) {
            const b = aux.bands[i];
            if (d >= (b.fromDwt || 0) && d <= b.maxDwt) {
              if (b[key]) {
                return {
                  kw: b[key].sea,
                  basis: 'dwt',
                  band: (b.fromDwt || 0) + '—' + b.maxDwt,
                  source: 'Table 17 / ' + (key === 'tanker' ? 'Oil tanker' : 'Chemical tanker'),
                  imoType: key === 'tanker' ? 'Oil tanker' : 'Chemical tanker',
                };
              }
            }
          }
        }
      }
    }

    /* ---- 3. 无权威值 ---- */
    return null;
  }

  /* ============ 从函数取值 ============ */
  function fromFunction(fnCat, key, dwt) {
    const sc = DATA_SCALING();
    const e = sc && sc.categories[fnCat];
    const f = e && e.functions[key];
    if (!f) return null;
    let v = f.a * Math.pow(dwt, f.b);
    const clamped = (v < f.bounds[0]) || (v > f.bounds[1]);
    v = Math.max(f.bounds[0], Math.min(f.bounds[1], v));
    return { value: v, clamped, reliability: f.reliability, r2: f.r2, n: f.n, label: f.label };
  }

  /**
   * 主入口
   * @param {object} req
   *   category   必填  船型大类
   *   dwt        必填  载重吨
   *   buildYear  选填  建造年份
   *   fuel       选填  燃料 id（默认取最近模板的首选燃料）
   *   smcr / vDesign / fuelTpd / auxTotal  选填，用户实测值
   */
  function estimate(req) {
    const cat = req.category;
    const sc = DATA_SCALING();
    const rc = resolveCategory(cat);
    const notes = [], warnings = [], byKey = {};

    // ---- 规模基准 ----
    // 多数货船用载重吨；邮轮用总吨 GT（CII 亦如此）；滚装货船/客滚船用车道米；
    // 汽车运输船用车位 CEU。拟合函数一律以「该基准的规模值」为自变量。
    const basis = (sc && sc.categories[rc.cat] && sc.categories[rc.cat].sizeBasis) || 'DWT';
    const basisField = basis === 'GT' ? 'gt'
                     : basis === 'CEU' ? 'ceu'
                     : basis === 'laneMetres' ? 'laneMetres'
                     : 'dwt';
    const basisLabel = ({ DWT: '载重吨 DWT', GT: '总吨 GT', CEU: '车位 CEU',
                          laneMetres: '车道米' })[basis] || basis;

    const pick = (o) => {
      if (!o) return 0;
      if (o.size != null && Number(o.size) > 0) return Number(o.size);
      if (o.capacity && o.capacity[basisField] != null) return Number(o.capacity[basisField]);
      return Number(o[basisField]) || 0;
    };
    const rawSize = Number(
      req.size != null ? req.size
      : req[basisField] != null ? req[basisField]
      : req.dwt) || 0;
    if (!cat || !rawSize || rawSize <= 0) {
      return { ok: false, error: `需要「${cat || '船型'}」的规模值（${basisLabel}）` };
    }

    const tpls = Store.listShips(s => s.categoryZh === cat && pick(s) > 0)
      .sort((a, b) => pick(a) - pick(b));
    if (!tpls.length) return { ok: false, error: `数据库中没有「${cat}」这一类的模板` };
    const nearest = tpls.reduce((best, s) =>
      Math.abs(pick(s) - rawSize) < Math.abs(pick(best) - rawSize) ? s : best, tpls[0]);
    const nearSize = pick(nearest);

    // ---- 规模上限检查（世界最大吨位表只对载重吨有效）----
    const catMax = (sc && sc.categoryMaxDwt && sc.categoryMaxDwt[cat]) || null;
    let effSize = rawSize;
    if (basis === 'DWT' && catMax && rawSize > catMax) {
      warnings.push({ level: 'warn',
        text: `${rawSize.toLocaleString()} DWT 超过${cat}的世界最大吨位（${catMax.toLocaleString()}），已按上限计算` });
      effSize = catMax;
    }
    if (basis === 'DWT' && rawSize < 5000) {
      warnings.push({ level: 'info',
        text: `${rawSize.toLocaleString()} DWT 低于 5,000——该区间多为内河或沿海小型船，远洋碳合规规则通常不适用，结果仅供参考` });
    }
    if (rc.inherited) {
      notes.push(`「${cat}」模板数量不足，性能函数继承自「${rc.borrow}」` +
                 (rc.fallback ? '（近似类别）' : '（结构相近类别）'));
    }

    // ---- 载重吨 ----
    // SFOC 按机型代际分档（与船的大小的相关，仍用 DWT）；
    // CII 分母按 IMO 规则（Ro-Ro/汽车船/客滚/邮轮用 GT，其余用 DWT）。
    // 非 DWT 基准的输入由模板折算，并在返回值中标注。
    const dwtTpl = (nearest.capacity && nearest.capacity.dwt) || 0;
    let dwt;
    if (basis === 'DWT') {
      dwt = effSize;
    } else if (dwtTpl > 0 && nearSize > 0) {
      dwt = Math.round(dwtTpl * Math.pow(effSize / nearSize, 0.85));
      notes.push(`载重吨由模板折算：模板 ${dwtTpl.toLocaleString()} DWT @ ${nearSize.toLocaleString()} ${basis}`
               + ` → 本次 ${dwt.toLocaleString()} DWT（按规模比 ^0.85）`);
    } else {
      dwt = dwtTpl;
    }

    // 函数缺失时的经验缩放指数（按物理规律估计，保证随规模连续变化）
    const FALLBACK_EXP = {
      smcr: 0.60, loa: 0.30, beam: 0.33, draft: 0.30, depth: 0.30,
      gt: 0.95, auxTotal: 0.35, boilerTpd: 0.50,
      vDesign: 0.02, sfocBase: -0.03, rpm: -0.10, auxSfoc: 0,
    };
    const baseSize = nearSize || effSize;

    const take = (key, fallback) => {
      const r = fromFunction(rc.cat, key, effSize);
      if (!r) {
        // 该类别无此拟合 —— 以最近模板为基准按规模缩放，避免换规模数值不变
        let b = FALLBACK_EXP[key] !== undefined ? FALLBACK_EXP[key] : 0.30;
        // 规模基准不是载重吨时（邮轮用 GT、滚装用车道米、汽车船用车位），
        // 锅炉与船体尺寸的关系很弱，不能用 0.5 的指数放大
        if (key === 'boilerTpd' && basis !== 'DWT') b = 0.15;
        const scaled = (fallback && baseSize > 0)
          ? fallback * Math.pow(effSize / baseSize, b)
          : fallback;
        byKey[key] = {
          value: scaled, reliability: 'low', clamped: false,
          label: key,
          basis: `该类别无独立拟合，以最近模板为基准按规模^${b} 缩放`,
        };
        return scaled;
      }
      byKey[key] = r;
      return r.value;
    };

    // ---- 结构与功率 ----
    // 先取该吨位的「典型设计航速」作为参考值，主机功率亦为典型航速下的功率
    const vRef = take('vDesign', nearest.engine.vDesign);
    let smcr = take('smcr', nearest.engine.smcr);
    let vDesign = vRef;
    const loa = take('loa', nearest.dimensions.loa);
    const beam = take('beam', nearest.dimensions.beam);
    const draft = take('draft', nearest.dimensions.draftDesign);
    const depth = take('depth', nearest.dimensions.depth);
    const gt = Math.round(take('gt', nearest.capacity.gt));
    let auxTotal = take('auxTotal', nearest.auxiliary.count * nearest.auxiliary.powerEach);

    // ---- SFOC 按机型代际分档 ----
    const band = sfocBand(dwt);
    let sfocBase = band.sfoc;
    byKey.sfocBase = {
      value: sfocBase, reliability: 'medium',
      basis: `机型分档：${band.engineType}（${band.rpmRange ? band.rpmRange.join('—') + ' rpm' : '—'}）`,
    };

    // ---- 锅炉：优先用拟合，无则按吨位幂律 ----
    let boilerTpd = take('boilerTpd', (nearest.boiler && nearest.boiler.fuelTpdTypical) || 0.5);

    // ---- 燃料换算 ----
    const fuelId = req.fuel || (nearest.engine.fuelOptions && nearest.engine.fuelOptions[0]) || 'vlsfo';
    const ff = fuelFactor(fuelId);
    if (ff) {
      notes.push(`燃料：${ff.fuelName}（LCV ${ff.lcv.toLocaleString()} MJ/t）` +
                 `　质量流量为 MGO 的 ${ff.effectiveRatio} 倍` +
                 (ff.note ? `　${ff.note}` : ''));
      if (nearest.engine.fuelOptions && nearest.engine.fuelOptions.indexOf(fuelId) < 0) {
        warnings.push({ level: 'info',
          text: `该船型模板的典型燃料为 ${nearest.engine.fuelOptions.join(' / ')}，`
              + `你选择了 ${ff.fuelName}——若为改装船请确认主机可适配` });
      }
    }

    // ---- 用户覆盖 ----
    const used = [];
    if (req.smcr > 0) {
      used.push(`主机功率 ${Math.round(smcr).toLocaleString()} → ${Number(req.smcr).toLocaleString()} kW（用户提供）`);
      smcr = Number(req.smcr);
      byKey.smcr = { value: smcr, reliability: 'high', basis: '用户提供' };
    }
    // 设计航速覆盖：按海军建筑师公式 P ∝ V³ 同步修正主机功率
    // （若用户另填了 smcr，则以用户功率为准，不再按航速调整）
    if (req.vDesign > 0) {
      const newV = Number(req.vDesign);
      const ratio = newV / vRef;
      if (Math.abs(ratio - 1) > 0.02 && !(req.smcr > 0)) {
        const adj = smcr * Math.pow(ratio, 3);
        used.push(`设计航速 ${R(vRef,2)} → ${newV} kn，主机功率按 P∝V³ 修正 ` +
                  `${Math.round(smcr).toLocaleString()} → ${Math.round(adj).toLocaleString()} kW`);
        smcr = adj;
        byKey.smcr = { value: smcr, reliability: 'medium', basis: '按用户航速经 P∝V³ 修正' };
      } else if (req.smcr > 0) {
        used.push(`设计航速 ${R(vRef,2)} → ${newV} kn（功率已由用户直接给定，不再按 V³ 调整）`);
      } else {
        used.push(`设计航速 ${R(vRef,2)} → ${newV} kn（偏差 <2%，功率不变）`);
      }
      vDesign = newV;
      byKey.vDesign = { value: vDesign, reliability: 'high', basis: '用户提供' };
    }
    if (req.auxTotal > 0) {
      used.push(`辅机总功率 ${Math.round(auxTotal).toLocaleString()} → ${Number(req.auxTotal).toLocaleString()} kW（用户提供）`);
      auxTotal = Number(req.auxTotal);
      byKey.auxTotal = { value: auxTotal, reliability: 'high', basis: '用户提供' };
    }

    // ---- 建造年份修正 ----
    const age = ageFactor(cat, req.buildYear);
    if (age.factor !== 1) notes.push(`建造年份 ${req.buildYear}（${age.band}）：油耗修正 ×${age.factor}　依据：${age.basis}`);

    // ---- 能耗分解 ----
    const prof = nearest.ciiProfile || 'bulk';
    const lf = auxLoadFactor(prof);
    const auxN = nearest.auxiliary.count || 2;
    const auxSfoc = (sc && sc.sfocTable && sc.sfocTable.auxSfoc && sc.sfocTable.auxSfoc.value) || 215;

    const vService = R(vDesign * 0.83, 1);
    const pMain = Scale.powerAt(smcr, vService, vDesign);
    const load = R(smcr > 0 ? pMain / smcr * 100 : 0, 1);
    const sfocAtLoad = Scale.sfocAtLoad(sfocBase, load, age.factor);

    // 参考燃料（MGO 42700）下的质量流量
    const mainRef = pMain * sfocAtLoad / 1e6 * 24;
    // 辅机：优先用 IMO 运行功率；无权威值的吨位段回退到「安装容量 × 负荷率」
    // 按船型大类查 Table 17 所需的容量对象：
    // 非 dwt 基准的容量（TEU / cbm）由最近模板按规模比例折算，避免「一个模板套所有规模」
    const auxScale = (nearSize > 0) ? (rawSize / nearSize) : 1;
    const capForAux = {
      dwt: (typeof dwt === 'number' && isFinite(dwt))
        ? dwt
        : (dwtTpl > 0 ? dwtTpl * auxScale : null),
      teu: (nearest.capacity && nearest.capacity.teu != null)
        ? nearest.capacity.teu * auxScale : null,
      cbm: (nearest.capacity && nearest.capacity.cbm != null)
        ? nearest.capacity.cbm * auxScale : null,
      // 客滚船 / 邮轮按总吨查档（Table 17 的 Ferry-RoPax 与 Cruise 都用 gt）
      gt: (typeof gt === 'number' && isFinite(gt) && gt > 0)
        ? gt
        : ((nearest.capacity && nearest.capacity.gt != null)
          ? nearest.capacity.gt * auxScale : null),
    };
    const auxInfo = auxRunningPower(cat, dwt, capForAux);
    const auxRunKw = auxInfo ? auxInfo.kw : null;
    const auxKwForFuel = auxRunKw != null ? auxRunKw : auxTotal * lf;
    const auxRef = auxKwForFuel * auxSfoc / 1e6 * 24;
    if (auxInfo != null) {
      notes.push(`辅机油耗按 IMO Fourth GHG Study 2020 Table 17 运行功率 ${auxInfo.kw} kW 计算` +
                 `（${auxInfo.imoType || auxInfo.source}，${auxInfo.basis} ${auxInfo.band} 档；` +
                 `安装容量 ${Math.round(auxTotal).toLocaleString()} kW，` +
                 `负荷率约 ${Math.round(auxInfo.kw / auxTotal * 100)}%）`);
    } else {
      notes.push(`辅机无 Table 17 权威值（该船型/吨位段未覆盖），` +
                 `按安装容量 ${Math.round(auxTotal).toLocaleString()} kW × 负荷率 ${lf} 外推`);
    }
    const boilerRef = boilerTpd * age.factor;

    // 换算到实际燃料
    const ratio = ff ? ff.effectiveRatio : 1;
    const mainTpd = R(mainRef * ratio, 1);
    const auxTpd = R(auxRef * ratio, 1);
    const boilerFinal = R(boilerRef * ratio, 2);
    const totalTpd = R(mainTpd + auxTpd + boilerFinal, 1);

    // ---- 可靠性 ----
    const rels = Object.values(byKey).map(v => v.reliability);
    let overall = 'high';
    if (rels.filter(r => r === 'low').length >= 3) overall = 'low';
    else if (rels.includes('low') || rels.filter(r => r === 'medium').length >= 3) overall = 'medium';
    if (rc.inherited) overall = overall === 'high' ? 'medium' : 'low';
    if (effSize !== rawSize) overall = 'low';   // 规模超上限被截断

    // ---- 提示 ----
    Object.entries(byKey).forEach(([k, v]) => {
      if (v.clamped) warnings.push({ level: 'warn',
        text: `${v.label || k} 触发物理上下限截断，该吨位已偏离样本较远` });
    });
    // 设计分档断点：给出可选设计族，让用户明确指定而非靠模型猜
    const scBreaks = (DATA.scaling && DATA.scaling.designBreaks && DATA.scaling.designBreaks.breaks) || null;
    const famDef = scBreaks ? scBreaks[cat] : null;
    let chosenFamily = null;
    if (famDef && dwt >= famDef.range[0] && dwt <= famDef.range[1]) {      if (req.designFamily) {
        chosenFamily = famDef.designFamilies.find(f => f.id === req.designFamily) || null;
        if (chosenFamily) {
          const before = beam;
          beam = chosenFamily.beamM;
          byKey.beam = { value: beam, reliability: 'high', basis: '用户指定设计族' };
          notes.push(`设计族：${chosenFamily.nameZh} —— 船宽 ${R(before, 2)} → ${chosenFamily.beamM} m（用户指定，覆盖拟合值）`);
        } else {
          warnings.push({ level: 'warn',
            text: `未知设计族 ${req.designFamily}，可选：${famDef.designFamilies.map(f => f.id).join(' / ')}` });
        }
      }
      if (!chosenFamily) {
        warnings.push({
          level: 'info', text: famDef.note,
          options: famDef.designFamilies.map(f => ({ id: f.id, label: f.nameZh, beam: f.beamM })),
        });
      }
    }
    // 规模落在样本区间外时给出提示
    const catRange = sc && sc.categories[rc.cat] ? sc.categories[rc.cat].range : null;
    if (catRange && (effSize < catRange[0] || effSize > catRange[1])) {
      warnings.push({ level: 'warn',
        text: `${effSize.toLocaleString()} ${basis} 超出「${cat}」的样本区间`
            + `（${catRange[0].toLocaleString()}—${catRange[1].toLocaleString()}），`
            + `已按幂律外推，误差可能增大` });
    }
    if (!req.smcr && !req.fuelTpd) {
      notes.push('未提供实测参数，按规模函数推算。若填写「主机功率」与「实测日耗」，误差可从 ±25% 降到 ±5%');
    }

    // ---- 组装 ----
    const ship = {
      id: '__estimated__',
      nameZh: `${rawSize.toLocaleString()} ${basis === 'DWT' ? 'DWT' : basis} ${cat}`,
      nameEn: `${rawSize.toLocaleString()} ${basis} ${cat}`,
      categoryZh: cat, imoCategory: nearest.imoCategory, priority: nearest.priority,
      ciiProfile: prof, buildYear: req.buildYear || null,
      size: rawSize, sizeBasis: basis,
      dimensions: { loa: R(loa, 1), beam: R(beam, 2), draftDesign: R(draft, 2),
                    depth: R(depth || nearest.dimensions.depth || 0, 2), airDraft: nearest.dimensions.airDraft },
      capacity: { gt, dwt, teu: nearest.capacity.teu, cbm: nearest.capacity.cbm,
                  ceu: basis === 'CEU' ? rawSize : nearest.capacity.ceu || null,
                  laneMetres: basis === 'laneMetres' ? rawSize : nearest.capacity.laneMetres || null },
      engine: {
        model: `${nearest.engine.model}（${band.engineType}）`,
        smcr: Math.round(smcr), ncr: Math.round(smcr * 0.85),
        rpm: band.rpmRange ? Math.round((band.rpmRange[0] + band.rpmRange[1]) / 2) : nearest.engine.rpm,
        vDesign: R(vDesign, 2),
        // sfocBase：服务航速工况下的值（已按负荷修正），仅用于展示
        // sfocRated：额定值（未经负荷修正），供油耗换算用——两者不能混用
        sfocBase: R(sfocAtLoad, 1),
        sfocRated: R(sfocBase, 1),
        fuelOptions: nearest.engine.fuelOptions, fuel: fuelId,
      },
      auxiliary: {
        count: auxN, powerEach: Math.round(auxTotal / auxN), sfoc: auxSfoc, loadFactor: lf,
        // installedKw 是安装容量（展示用）；runningKw 是油耗计算实际用的功率
        installedKw: Math.round(auxTotal),
        runningKw: Math.round(auxRunKw != null ? auxRunKw : auxTotal * lf),
        runningBasis: auxInfo != null
          ? ((auxInfo.source || 'IMO Fourth GHG Study 2020 Table 17')
             + (auxInfo.approximate ? '（近似借档）' : ''))
          : '安装容量 × 负荷率（该船型/吨位段 Table 17 未覆盖）',
        // 溯源字段：监察系统据此判断这个功率用的是哪张表、哪个档、哪个基准
        runningSource: auxInfo ? auxInfo.source : null,
        runningBand: auxInfo ? auxInfo.band : null,
        runningBasisKw: auxInfo ? auxInfo.basis : null,
        runningImoType: auxInfo ? auxInfo.imoType : null,
        // 近似借档：true 表示「该船型在 Table 17 无独立分档，借的是同类船型的档位」
        runningApproximate: auxInfo ? (auxInfo.approximate === true) : false,
        runningApproximateReason: auxInfo ? auxInfo.approximateReason : null,
      },
      boiler: { type: nearest.boiler.type, fuelTpdTypical: boilerFinal,
                note: nearest.boiler.note, verified: false },
      scrubber: nearest.scrubber, speedLimits: nearest.speedLimits,
      verified: false, source: '吨位函数推算 + 建造年份修正 + 燃料换算',
    };
    // 用已算好的能耗构造曲线（含燃料换算），不再让 Scale 重算覆盖
    const mkPt = (v) => {
      const pp = Scale.powerAt(smcr, v, vDesign);
      const ld = R(smcr > 0 ? pp / smcr * 100 : 0, 1);
      const sf = Scale.sfocAtLoad(sfocBase, ld, age.factor);
      const me = pp * sf / 1e6 * 24 * ratio;
      const ax = auxRef * ratio;
      const bl = boilerRef * ratio;
      return { speedKn: R(v, 1), fuelTpd: R(me + ax + bl, 1), loadPct: ld };
    };
    ship.consumptionCurve = {
      points: { design: mkPt(vDesign), service: mkPt(vDesign * 0.83), economy: mkPt(vDesign * 0.72) },
      // 固定项：辅机 + 锅炉，不随航速变。航速外推时这部分必须保留，
      // 否则极低速会算出接近零的油耗（物理上不可能）。
      constTpd: R(auxRef * ratio + boilerRef * ratio, 3),
      designSpeedKn: R(vDesign, 1),
      designTpd: R(mkPt(vDesign).fuelTpd, 3),
      powerExponent: 2.9,
      model: 'P = NCR(=0.85×SMCR)×(v/vDesign)^2.9；SFOC 按负荷与机型分档；含辅机、锅炉；已按燃料 LCV 换算；设计点对应 85% SMCR，与实船实测一致',
      fuel: fuelId,
      note: req.fuelTpd ? '已用实测日耗作为校准基准' : '模型推算值，未经实测校准',
    };
    if (req.fuelTpd > 0) {
      ship.consumptionCurve.points.service.measuredTpd = Number(req.fuelTpd);
      ship.consumptionCurve.points.service.calibrationFactor =
        R(Number(req.fuelTpd) / ship.consumptionCurve.points.service.fuelTpd, 3);
    }

    return {
      ok: true, ship,
      energy: {
        main: { kw: Math.round(pMain), loadPct: load, sfoc: R(sfocAtLoad, 1), tpd: mainTpd,
                refTpd: R(mainRef, 1), basis: used.some(u => u.includes('主机功率')) ? '用户功率 × 幂律航速关系' : '按吨位推算' },
        aux: { kw: Math.round(auxTotal), loadFactor: lf, sfoc: auxSfoc, tpd: auxTpd, refTpd: R(auxRef, 1),
               basis: used.some(u => u.includes('辅机')) ? '用户数值' : '按吨位推算' },
        boiler: { tpd: boilerFinal, refTpd: R(boilerRef, 2), basis: '按吨位推算 + 年份修正' },
        total: totalTpd,
        share: { main: R(mainTpd / totalTpd * 100, 1), aux: R(auxTpd / totalTpd * 100, 1),
                 boiler: R(boilerFinal / totalTpd * 100, 1) },
      },
      fuel: ff,
      engineBand: band,
      age,
      speedModel: {
        vRef: R(vRef, 2),                    // 该吨位的典型设计航速
        vUsed: R(vDesign, 2),                // 实际采用的设计航速
        ratio: R(vDesign / vRef, 3),         // 相对典型值的倍数
        powerFactor: R(Math.pow(vDesign / vRef, 3), 3), // 功率修正倍数（P ∝ V³）
        note: '主机功率随设计航速按海军建筑师公式 P ∝ V³ 变化：'
            + '同吨位下航速提高 10%，功率约增 33%；航速降低 10%，功率约降 27%',
      },
      reliability: { overall, byKey, categoryRange: sc && sc.categories[rc.cat] ? sc.categories[rc.cat].range : null,
                     categoryMaxDwt: catMax, effectiveSize: effSize, effectiveDwt: dwt,
                     sizeBasis: basis, sizeBasisLabel: basisLabel,
                     inherited: rc.inherited, inheritedFrom: rc.borrow || null },
      notes, warnings, overrides: used,
      inputs: { required: { category: cat, size: rawSize, sizeBasis: basis, dwt,
                            buildYear: req.buildYear || null, fuel: fuelId },
                optional: { smcr: req.smcr || null, vDesign: req.vDesign || null, fuelTpd: req.fuelTpd || null } },
    };
  }

  /** 供 UI：表单字段说明 */
  function formSpec() {
    const sc = DATA_SCALING();
    return {
      required: [
        { key: 'category', label: '船型大类', type: 'select',
          options: Scale.options().map(o => o.category), hint: '船舶证书上就有' },
        { key: 'dwt', label: '载重吨 DWT', type: 'number', unit: 't',
          hint: '船舶证书「Deadweight」一栏；5,000 至该船型的世界上限都可输入' },
        { key: 'buildYear', label: '建造年份', type: 'number', hint: '影响能效 12—25%' },
        { key: 'fuel', label: '主燃料', type: 'select',
          options: DATA.fuels.items.map(f => ({ value: f.id, label: f.nameZh })),
          hint: 'DCS/MRV 报告中已申报的燃料' },
      ],
      optional: [
        { key: 'smcr', label: '主机额定功率 MCR', type: 'number', unit: 'kW',
          hint: '主机铭牌；填了误差 ±25% → ±10%' },
        { key: 'vDesign', label: '设计航速', type: 'number', unit: 'kn', hint: '试航报告' },
        { key: 'fuelTpd', label: '常用航速实测日耗', type: 'number', unit: 't/d',
          hint: '加油记录；最值得填，误差可降到 ±5%' },
      ],
      note: 'IMO DCS 与 EU MRV 已强制要求 5000GT 以上船舶申报年度油耗，'
          + '选填项本就存在于船东的合规记录中。',
      sfocBands: sc ? sc.sfocTable : null,
    };
  }

  return { estimate, formSpec, ageFactor, sfocBand, fuelFactor, DESIGN_BREAKS };
})();

if (typeof module !== 'undefined') module.exports = Performance;
