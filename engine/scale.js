/**
 * 碳舵 · 吨位缩放引擎（Scale）
 * ------------------------------------------------------------
 * 解决的问题：
 *   用户的船是 8 万吨油轮，数据库只有 7 万和 11.5 万吨两个模板。
 *   直接把模板数据套上去会错得离谱，但也不能要求用户填满所有技术参数。
 *
 * 三层策略（按优先级）：
 *   1. 精确匹配      用户吨位与某模板偏差 <8%   → 直接用，置信度 0.95
 *   2. 同型插值      落在两个模板之间           → 对数插值，置信度 0.7—0.9
 *   3. 回归外推      超出数据库范围             → 幂律外推，置信度 0.4—0.6
 *   + 用户覆盖       用户填了真实参数           → 以用户值为准
 *
 * 为什么用对数插值：
 *   船舶参数与 DWT 是幂律关系（P ∝ DWT^0.5~0.9），线性插值会系统性偏高。
 *
 * 依赖：DATA（含 scaling.json 拟合系数）
 */
const Scale = (function () {
  'use strict';

  /* ============================================================
   * 物理常数与公式 —— 单一真相源
   *
   * 【为什么集中在这里】
   * 同一组物理关系曾被三处独立实现（scale.buildCurve / performance.mkPt /
   * api.interpFuel），改一处漏两处。任何"航速→功率→油耗"的换算都必须
   * 走本文件导出的 powerAt / sfocAtLoad / auxLoadFactor，不得各自重写。
   *
   * 【为什么没有海上裕度 1.15】
   * 设计航速本身就是在海上工况下测得的，再乘一次等于重复计入。
   * 实测反例：8,400/10,475/4,300 DWT 三条实船的实际日耗都落在
   * 满负荷理论值的 82%—87%，正是 NCR = 85% SMCR，不含任何额外裕度。
   * 见引擎手册 e10 与 e11。
   * ============================================================ */
  const PHYS = {
    NCR_RATIO: 0.85,        // NCR = 85% SMCR（行业惯例，实船实测印证）
    // 功率对航速的指数由 scaling.speedModel.exponent 权威定义（当前 3.0，
    // 依据海军建筑师公式 P ∝ Δ^(2/3)·V³ 与螺旋桨定律）。这里不硬编码，
    // 改成启动时从数据读，避免又出现「数据说 3.0、代码用 2.9」的分叉。
    POWER_EXP: (function () {
      try {
        const sm = DATA.scaling && DATA.scaling.speedModel;
        if (sm && typeof sm.exponent === 'number') return sm.exponent;
      } catch (e) { /* 数据未就绪时回退 */ }
      return 3.0;
    })(),
    SFOC_SLOPE: 0.22,       // 负荷每低 1%，SFOC 增加 0.22 g/kWh
    SFOC_FLAT_ABOVE: 80,    // 负荷 ≥80% 时 SFOC 取基准值
    AUX_LOAD: {
      'container': 0.75, 'bulk': 0.35, 'tanker': 0.40, 'chemical': 0.45,
      'lngBig': 0.55, 'lngMid': 0.55, 'lngSmall': 0.55, 'gasBig': 0.50, 'gasSmall': 0.50,
      'roro': 0.60, 'pctc': 0.65, 'pctcSmall': 0.65, 'ropax': 0.80, 'cruise': 0.85,
      'gencargoBig': 0.45, 'gencargoSmall': 0.45, 'reefer': 0.80, 'combo': 0.45,
    },
  };

  /** 任意航速下的主机输出功率（kW） */
  function powerAt(smcr, v, vDesign) {
    if (!(smcr > 0) || !(vDesign > 0) || !(v > 0)) return 0;
    return smcr * PHYS.NCR_RATIO * Math.pow(v / vDesign, PHYS.POWER_EXP);
  }

  /** 任意负荷下的 SFOC（g/kWh），含船龄修正 */
  function sfocAtLoad(sfocBase, loadPct, ageFactor) {
    const f = ageFactor == null ? 1 : ageFactor;
    const base = loadPct >= PHYS.SFOC_FLAT_ABOVE
      ? sfocBase
      : sfocBase + PHYS.SFOC_SLOPE * (PHYS.SFOC_FLAT_ABOVE - loadPct);
    return base * f;
  }

  /** 辅机负荷系数（按 CII 剖面/船型） */
  function auxLoadFactor(profile) {
    const v = PHYS.AUX_LOAD[profile];
    return v !== undefined ? v : 0.5;
  }

  'use strict';

  const R = (x, d) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };

  /** 幂律插值：在 (x1,y1) 与 (x2,y2) 之间按 log-log 插值 */
  function logLerp(x, x1, x2, y1, y2) {
    if (y1 <= 0 || y2 <= 0 || x1 <= 0 || x2 <= 0) {
      const t = (x - x1) / (x2 - x1);
      return y1 + t * (y2 - y1);
    }
    const t = Math.log(x / x1) / Math.log(x2 / x1);
    return Math.exp(Math.log(y1) + t * (Math.log(y2) - Math.log(y1)));
  }

  /** 找到用户船型所属类别下、按 DWT 排序的模板 */
  function templatesFor(category) {
    return Store.listShips(s => s.categoryZh === category && s.capacity && s.capacity.dwt)
      .sort((a, b) => a.capacity.dwt - b.capacity.dwt);
  }

  function listCategories() {
    const m = {};
    Store.listShips().forEach(s => {
      m[s.categoryZh] = (m[s.categoryZh] || 0) + 1;
    });
    return Object.entries(m).map(([k, v]) => ({ category: k, count: v }))
      .sort((a, b) => b.count - a.count);
  }

  /** 从模板克隆一份可改的船型对象 */
  function clone(s) { return JSON.parse(JSON.stringify(s)); }

  /**
   * 主入口
   * @param {object} req
   *   category  必填，船型大类（中文，与数据库一致）
   *   dwt       必填，用户船载重吨
   *   vDesign   可选，用户已知的设计航速
   *   smcr      可选，用户已知的主机功率
   *   fuelTpd   可选，用户已知的实际日耗
   *   name      可选，用户船名（仅用于展示）
   */
  function resolve(req) {
    const cat = req.category;
    const dwt = Number(req.dwt);
    if (!cat || !dwt || dwt <= 0) {
      return { ok: false, error: '需要船型大类与载重吨' };
    }
    const tpl = templatesFor(cat);
    if (!tpl.length) {
      return { ok: false, error: `数据库中没有「${cat}」这一类的模板` };
    }
    const range = [tpl[0].capacity.dwt, tpl[tpl.length - 1].capacity.dwt];
    const notes = [];

    // ---- 情形 1：精确匹配（偏差 <8%） ----
    let near = null, nearDev = Infinity;
    tpl.forEach(s => {
      const dev = Math.abs(s.capacity.dwt - dwt) / dwt;
      if (dev < nearDev) { nearDev = dev; near = s; }
    });

    let base, mode, confidence;

    if (nearDev <= 0.08) {
      // 即使接近，也按吨位比例微调——8 万吨不能直接套 7.5 万吨的参数
      base = adjustFromTemplate(near, dwt);
      mode = 'exact';
      confidence = nearDev < 0.02 ? 0.97 : 0.9;
      notes.push(`吨位与模板「${near.nameZh}」相差 ${(nearDev * 100).toFixed(1)}%，以该模板为基准按吨位微调`);
    } else {
      // ---- 情形 2：同型插值 ----
      let lo = null, hi = null;
      for (let i = 0; i < tpl.length - 1; i++) {
        if (tpl[i].capacity.dwt <= dwt && tpl[i + 1].capacity.dwt >= dwt) {
          lo = tpl[i]; hi = tpl[i + 1]; break;
        }
      }

      if (lo && hi) {
        base = interpolate(lo, hi, dwt);
        mode = 'interpolated';
        const span = hi.capacity.dwt / lo.capacity.dwt;
        confidence = span < 1.5 ? 0.9 : span < 2 ? 0.8 : 0.7;
        notes.push(`在模板「${lo.nameZh}」(${lo.capacity.dwt.toLocaleString()}) 与「${hi.nameZh}」(${hi.capacity.dwt.toLocaleString()}) 之间按对数插值`);
        if (span >= 2) notes.push(`⚠ 两个模板吨位相差 ${span.toFixed(1)} 倍，插值可信度下降`);
      } else {
        // ---- 情形 3：回归外推 ----
        const edge = dwt < range[0] ? tpl[0] : tpl[tpl.length - 1];
        base = extrapolate(cat, edge, dwt);
        mode = 'extrapolated';
        confidence = 0.5;
        notes.push(`吨位 ${dwt.toLocaleString()} 超出数据库该类别范围（${range[0].toLocaleString()}—${range[1].toLocaleString()}），按幂律外推`);
        notes.push('⚠ 外推结果误差可能达 ±25%，强烈建议填写实际主机功率与日耗');
      }
    }

    // ---- 用户覆盖 ----
    const overrides = [];
    if (req.smcr && req.smcr > 0) {
      overrides.push(`主机功率 ${base.engine.smcr.toLocaleString()} → ${Number(req.smcr).toLocaleString()} kW`);
      base.engine.smcr = Number(req.smcr);
      base.engine.ncr = Math.round(base.engine.ncr / base.engine.smcr * 0) + Math.round(Number(req.smcr) * 0.85);
    }
    if (req.vDesign && req.vDesign > 0) {
      overrides.push(`设计航速 ${base.engine.vDesign} → ${req.vDesign} kn`);
      base.engine.vDesign = Number(req.vDesign);
    }
    if (req.fuelTpd && req.fuelTpd > 0) {
      overrides.push(`实测日耗 ${req.fuelTpd} t/d（将替代模型推算值）`);
    }
    if (overrides.length) {
      mode = 'user-override';
      confidence = Math.min(0.98, confidence + 0.25);
    }

    // ---- 收尾：校正与派生 ----
    base.capacity.dwt = dwt;
    base.id = '__user_ship__';
    base.nameZh = req.name || `${dwt.toLocaleString()} DWT ${cat}`;
    base.engine.ncr = Math.round(base.engine.smcr * 0.85);
    base._scale = {
      mode, confidence,
      sourceTemplates: mode === 'exact' ? [near.id] : (base._scale && base._scale.sourceTemplates) || [],
      notes, overrides,
      requestedDwt: dwt,
      categoryRange: range,
    };
    delete base._tmp;

    // 重算油耗曲线（因为功率/航速可能被覆盖）
    base.consumptionCurve = buildCurve(base, req.fuelTpd);

    return { ok: true, ship: base, mode, confidence, notes, overrides };
  }

  /**
   * 以单个模板为基准做小幅缩放
   * 保留模板的个体特征（如某型号特别省油），同时按吨位比例调整
   * 方法：用拟合系数的指数 b 做比值缩放——ratio = (dwt / dwt_template)^b
   */
  function adjustFromTemplate(tpl, dwt) {
    const s = clone(tpl);
    const d0 = tpl.capacity.dwt;
    if (!d0 || Math.abs(dwt - d0) / d0 < 0.005) {
      s.capacity.dwt = dwt;
      return s;
    }
    const cat = tpl.categoryZh;
    const coeffs = (DATA.scaling && DATA.scaling.categories[cat] &&
                    DATA.scaling.categories[cat].params) || {};
    const ratio = key => {
      const c = coeffs[key];
      return c ? Math.pow(dwt / d0, c.b) : 1;
    };

    s.dimensions.loa = R(tpl.dimensions.loa * ratio('loa'), 1);
    s.dimensions.beam = R(tpl.dimensions.beam * ratio('beam'), 2);
    s.dimensions.draftDesign = R(tpl.dimensions.draftDesign * ratio('draft'), 2);
    s.capacity.gt = Math.round(tpl.capacity.gt * ratio('gt'));
    s.engine.smcr = Math.round(tpl.engine.smcr * ratio('smcr'));
    s.engine.ncr = Math.round(s.engine.smcr * 0.85);
    s.engine.vDesign = R(tpl.engine.vDesign * ratio('vDesign'), 2);
    s.engine.sfocBase = R(tpl.engine.sfocBase * ratio('sfocBase'), 1);
    if (tpl.auxiliary && tpl.auxiliary.powerEach)
      s.auxiliary.powerEach = Math.round(tpl.auxiliary.powerEach * ratio('auxTotal'));
    if (s.boiler && tpl.boiler)
      s.boiler.fuelTpdTypical = R(tpl.boiler.fuelTpdTypical * ratio('boilerTpd'), 2);
    s.capacity.dwt = dwt;
    s._scale = { ...(s._scale || {}), sourceTemplates: [tpl.id], adjustedFrom: tpl.capacity.dwt };
    return s;
  }

  /** 对数插值两个模板 */
  function interpolate(lo, hi, dwt) {
    const x1 = lo.capacity.dwt, x2 = hi.capacity.dwt;
    const p = (k1, k2) => logLerp(dwt, x1, x2, k1, k2);
    const s = clone(lo);   // 以低吨位模板为骨架（保留型号等字符串字段）

    s.dimensions.loa = R(p(lo.dimensions.loa, hi.dimensions.loa), 1);
    s.dimensions.beam = R(p(lo.dimensions.beam, hi.dimensions.beam), 2);
    s.dimensions.draftDesign = R(p(lo.dimensions.draftDesign, hi.dimensions.draftDesign), 2);
    if (lo.dimensions.depth && hi.dimensions.depth)
      s.dimensions.depth = R(p(lo.dimensions.depth, hi.dimensions.depth), 2);
    if (lo.dimensions.airDraft && hi.dimensions.airDraft)
      s.dimensions.airDraft = R(p(lo.dimensions.airDraft, hi.dimensions.airDraft), 1);

    s.capacity.gt = Math.round(p(lo.capacity.gt, hi.capacity.gt));
    s.capacity.dwt = dwt;
    if (lo.capacity.teu && hi.capacity.teu) s.capacity.teu = Math.round(p(lo.capacity.teu, hi.capacity.teu));
    if (lo.capacity.cbm && hi.capacity.cbm) s.capacity.cbm = Math.round(p(lo.capacity.cbm, hi.capacity.cbm));

    s.engine.smcr = Math.round(p(lo.engine.smcr, hi.engine.smcr));
    s.engine.ncr = Math.round(s.engine.smcr * 0.85);
    s.engine.vDesign = R(p(lo.engine.vDesign, hi.engine.vDesign), 2);
    s.engine.sfocBase = R(p(lo.engine.sfocBase, hi.engine.sfocBase), 1);

    s.auxiliary.count = dwt > 100000 ? Math.max(lo.auxiliary.count, hi.auxiliary.count) : lo.auxiliary.count;
    s.auxiliary.powerEach = Math.round(p(lo.auxiliary.powerEach, hi.auxiliary.powerEach));

    // 锅炉：按吨位幂律缩放（不能取常数——3 万吨与 32 万吨差太多）
    const bl = lo.boiler, bh = hi.boiler;
    if (bl && bh) {
      s.boiler = clone(bl);
      s.boiler.fuelTpdTypical = R(p(bl.fuelTpdTypical, bh.fuelTpdTypical), 2);
      s.boiler.note = (bl.note || '') + '（按吨位插值）';
    }

    s._scale = { ...(s._scale || {}), sourceTemplates: [lo.id, hi.id] };
    return s;
  }

  /** 幂律外推 */
  function extrapolate(category, edge, dwt) {
    const s = clone(edge);
    const coeffs = (DATA.scaling && DATA.scaling.categories[category] &&
                    DATA.scaling.categories[category].params) || {};
    const x0 = edge.capacity.dwt;
    const apply = (key, cur) => {
      const c = coeffs[key];
      if (!c || !cur) return cur;
      return c.a * Math.pow(dwt, c.b);
    };

    s.dimensions.loa = R(apply('loa', edge.dimensions.loa), 1);
    s.dimensions.beam = R(apply('beam', edge.dimensions.beam), 2);
    s.dimensions.draftDesign = R(apply('draft', edge.dimensions.draftDesign), 2);
    s.capacity.gt = Math.round(apply('gt', edge.capacity.gt));
    s.capacity.dwt = dwt;
    s.engine.smcr = Math.round(apply('smcr', edge.engine.smcr));
    s.engine.ncr = Math.round(s.engine.smcr * 0.85);
    s.engine.vDesign = R(apply('vDesign', edge.engine.vDesign), 2);
    s.engine.sfocBase = R(apply('sfocBase', edge.engine.sfocBase), 1);

    const aux = apply('auxTotal', edge.auxiliary.count * edge.auxiliary.powerEach);
    s.auxiliary.powerEach = Math.round(aux / edge.auxiliary.count);

    if (edge.boiler) {
      s.boiler = clone(edge.boiler);
      // 锅炉与吨位亚线性缩放（指数 0.45）
      s.boiler.fuelTpdTypical = R(edge.boiler.fuelTpdTypical * Math.pow(dwt / x0, 0.45), 2);
    }
    s._scale = { ...(s._scale || {}), sourceTemplates: [edge.id] };
    return s;
  }

  /** 依据船型参数重算三点油耗曲线 */
  function buildCurve(ship, measuredTpd) {
    const prof = ship.ciiProfile || 'bulk';
    const lf = auxLoadFactor(prof);
    const boiler = (ship.boiler && ship.boiler.fuelTpdTypical) || 0;
    const e = ship.engine, a = ship.auxiliary;

    const fuelAt = v => {
      const p = powerAt(e.smcr, v, e.vDesign);
      const load = e.smcr > 0 ? p / e.smcr * 100 : 0;
      const sfoc = sfocAtLoad(e.sfocBase, load, 1);
      const me = p * sfoc / 1e6 * 24;
      const ax = a.count * a.powerEach * lf * a.sfoc / 1e6 * 24;
      return { tpd: R(me + ax + boiler, 1), load: R(load, 1) };
    };

    const vd = e.vDesign;
    const pts = {};
    [['design', vd], ['service', vd * 0.83], ['economy', vd * 0.72]].forEach(([k, v]) => {
      const vv = R(v, 1);
      const f = fuelAt(vv);
      pts[k] = { speedKn: vv, fuelTpd: f.tpd, loadPct: f.load };
    });

    if (measuredTpd && pts.service.fuelTpd > 0) {
      pts.service.measuredTpd = Number(measuredTpd);
      pts.service.calibrationFactor = R(Number(measuredTpd) / pts.service.fuelTpd, 3);
    }

    return {
      points: pts,
      model: 'P = NCR(=0.85×SMCR)×(v/vDesign)^2.9；SFOC 按负荷修正；含辅机（按船型负荷系数）与锅炉；无额外海上裕度',
      note: measuredTpd ? '已用实测日耗作为校准基准' : '模型推算值，未经实测校准',
    };
  }

  /** 未来 UI 用：列出所有类别及其吨位区间，供下拉框 */
  function options() {
    const cats = listCategories();
    return cats.map(c => {
      const t = templatesFor(c.category);
      return {
        category: c.category,
        templateCount: c.count,
        dwtRange: t.length ? [t[0].capacity.dwt, t[t.length - 1].capacity.dwt] : null,
        samples: t.map(s => ({ id: s.id, name: s.nameZh, dwt: s.capacity.dwt, priority: s.priority })),
      };
    });
  }

  return {
    resolve, options, listCategories, templatesFor, buildCurve, logLerp,
    // 单一真相源：任何功率/油耗换算都必须走这三个
    PHYS, powerAt, sfocAtLoad, auxLoadFactor,
  };
})();

if (typeof module !== 'undefined') module.exports = Scale;
