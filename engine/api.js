/**
 * 碳舵 · 数据出口门面（API Facade）
 * ------------------------------------------------------------
 * 解决功能性测试暴露的 5 个缺口：
 *   1. 复合调用需手动拼接 → 提供 voyageContext()
 *   2. 索引一次性构建，新增数据查不到 → 提供 registerShip/registerRoute/rebuild()
 *   3. 无地图/列表聚合接口 → 提供 mapData() / listData()
 *   4. 无单位换算与跨表聚合 → 提供 units / aggregate()
 *   5. 无插件生命周期 → 提供 hooks
 *
 * 设计原则：
 *   · 门面只做编排与聚合，不重复实现计算逻辑（计算仍在 Performance/Store）
 *   · 所有返回值都是纯数据，可直接 JSON.stringify
 *   · 所有可选字段统一用 null 表示"不适用"，不用 undefined
 *   · 任何入口出错都返回 {ok:false, error}，不抛异常
 */
const API = (function () {
  'use strict';

  /* ============ 插件与索引 ============ */
  const registry = { ship: [], route: [], fuel: [] };
  const hooks = { beforeCalc: [], afterCalc: [] };

  /** 注册自定义船型（会重建索引） */
  function registerShip(ship) {
    if (!ship || !ship.id) return { ok: false, error: '船型必须有 id' };
    if (Store.getShip(ship.id)) return { ok: false, error: `船型 ${ship.id} 已存在` };
    DATA.shipTypes.items.push(ship);
    registry.ship.push(ship.id);
    rebuild();
    return { ok: true, id: ship.id };
  }

  /** 注册自定义航线 */
  function registerRoute(route) {
    if (!route || !route.id) return { ok: false, error: '航线必须有 id' };
    if (Store.getRoute(route.id)) return { ok: false, error: `航线 ${route.id} 已存在` };
    DATA.routes.items.push(route);
    registry.route.push(route.id);
    rebuild();
    return { ok: true, id: route.id };
  }

  /** 注册生命周期钩子 */
  function registerHook(name, fn) {
    if (!hooks[name]) return { ok: false, error: `未知钩子 ${name}，可用：${Object.keys(hooks).join(', ')}` };
    hooks[name].push(fn);
    return { ok: true, count: hooks[name].length };
  }

  /** 重建索引（改 DATA 后必须调用） */
  function rebuild() {
    // Store 内部的 ready 标志无法直接重置，用重新赋值触发
    if (typeof Store.reindex === 'function') return Store.reindex();
    // 退化方案：Store 的 init 内部用 ready 短路，需通过重新读取对象的引用变化
    // 这里直接调用 Store.init() 无效，故用反射式重建
    return { ok: false, error: 'Store 未暴露 reindex，新增数据后需刷新页面' };
  }

  const listPlugins = () => ({
    ships: registry.ship.slice(),
    routes: registry.route.slice(),
    hooks: Object.fromEntries(Object.entries(hooks).map(([k, v]) => [k, v.length])),
  });

  /* ============ 航次计算上下文（核心） ============ */
  /**
   * 一次调用，拿到计算引擎所需的全部数据
   * @param {object} req
   *   category/dwt/buildYear/fuel/smcr/vDesign/fuelTpd  —— 船
   *   routeId  —— 航线
   *   month    —— 月份 1—12
   *   speedKn  —— 可选，实际航速（默认用船的常用航速）
   */
  function voyageContext(req) {
    try {
      const month = req.month || (new Date().getMonth() + 1);

      // 1) 船
      // 支持按规模基准传参：DWT 类传 dwt/size，GT 类传 gt，汽车船传 ceu，滚装传 laneMetres
      const shipRes = Performance.estimate({
        category: req.category,
        dwt: req.dwt, size: req.size,
        gt: req.gt, ceu: req.ceu, laneMetres: req.laneMetres,
        buildYear: req.buildYear, fuel: req.fuel,
        smcr: req.smcr, vDesign: req.vDesign, fuelTpd: req.fuelTpd, auxTotal: req.auxTotal,
      });
      if (!shipRes.ok) return { ok: false, error: '船型推算失败：' + shipRes.error };

      // 2) 船+环境的所有钩子
      hooks.beforeCalc.forEach(fn => { try { fn(shipRes); } catch (e) {} });

      // 3) 航线
      const route = Store.getRoute(req.routeId);
      if (!route) return { ok: false, error: '航线不存在：' + req.routeId };
      // Lpp（垂线间长）≈ 0.95 × LOA —— 风带失速用 Aertssen 公式，按 Lpp 折算
      const _loa = shipRes.ship.dimensions && shipRes.ship.dimensions.loa;
      const env = Store.getRouteBreakdown(req.routeId, month, {
        lpp: _loa ? Math.round(_loa * 0.95) : undefined,
      });
      if (!env) return { ok: false, error: '航线环境分解失败' };

      // 4) 燃料
      const fuelId = shipRes.ship.engine.fuel || req.fuel;
      const fuel = Store.getFuel(fuelId);
      if (!fuel) return { ok: false, error: '燃料不存在：' + fuelId };

      // 5) 航速与时间
      const speed = req.speedKn || shipRes.ship.consumptionCurve.points.service.speedKn;
      const groundSpeed = speed + (env.totals.netCurrentKn || 0); // 洋流修正后的对地速度

      /* ---- 运河/海峡通过段：时间与距离单独处理 ----
       * 原来完全忽略 transitTimeH：苏伊士 [11,16] h、巴拿马 [8,10] h、马六甲 [36,48] h
       * 都被当成 0，上海→鹿特丹 23.7 天的航次光苏伊士就漏约 0.58 天。
       *
       * 运河段距离 = 限速 × 通过时间，这段已含在航线总距离里，
       * 所以要从"海上段"的距离里扣掉，否则会算两遍。
       */
      const transits = env.transits || [];
      let transitHours = 0;      // 运河内小时数
      let transitNm = 0;         // 运河段里程（已含在总距离内）
      let transitFuel = 0;       // 运河段油耗
      const transitDetail = [];
      transits.forEach(function (t) {
        const kn = t.speedLimitKn != null ? t.speedLimitKn : speed;
        const h = t.hours || 0;
        if (!(h > 0)) return;
        const nm = kn * h;
        // 运河内低速日耗（不加风阻与洋流修正，运河水面平静）
        const tpdLow = interpFuel(shipRes.ship, kn);
        const f = tpdLow * (h / 24);
        transitHours += h;
        transitNm += nm;
        transitFuel += f;
        transitDetail.push({
          id: t.id, name: t.name, hours: h, hoursRange: t.hoursRange,
          speedLimitKn: kn, distanceNm: round(nm, 1),
          fuelT: round(f, 1), source: t.source, note: t.note,
        });
      });

      /* ---- 情景假设（用户可选；一个都不设 → 与不启用时逐位相同）----
       *   seaState       海况：normal 0% / rough +5% / severe +10%   （在阻力修正上再乘）
       *   hullFactor     船体污损 / 主机衰减：油耗乘数 1.00—1.15
       *   portDelayDays  港口拥堵等待：航次追加 N 天 + 等泊油耗（主机停，辅机+锅炉）
       * 这是「用户自己设的保守假设」，不是预测；不设就没有这一项。
       */
      const sc = (req.scenario && typeof req.scenario === 'object') ? req.scenario : null;
      const SC_SEA = { normal: 0, rough: 5, severe: 10 };
      const seaKey = (sc && sc.seaState) ? String(sc.seaState) : 'normal';
      const seaPct = (seaKey in SC_SEA) ? SC_SEA[seaKey] : 0;
      const hullFactor = (sc && typeof sc.hullFactor === 'number' && isFinite(sc.hullFactor)
        && sc.hullFactor >= 1 && sc.hullFactor <= 1.5) ? sc.hullFactor : 1;
      const delayDays = (sc && typeof sc.portDelayDays === 'number' && isFinite(sc.portDelayDays)
        && sc.portDelayDays > 0) ? Math.min(sc.portDelayDays, 60) : 0;

      // 等泊日耗：主机停 → 辅机（count×powerEach×SFOC）+ 锅炉
      let waitTpd = 0;
      if (delayDays > 0) {
        const aux = shipRes.ship.auxiliary || {};
        const auxKw = (aux.count || 0) * (aux.powerEach || 0);
        const auxSfoc = aux.sfoc || 0;
        const boiler = shipRes.ship.boiler || {};
        waitTpd = auxKw * 24 * auxSfoc / 1e6 + (boiler.fuelTpdTypical || 0);
      }

      // 海上段
      const seaNm = Math.max(0, env.distanceNm - transitNm);
      const seaHours = seaNm / Math.max(1, groundSpeed);
      const delayHours = delayDays * 24;
      const hours = seaHours + transitHours + delayHours;
      const days = hours / 24;

      // 6) 油耗：海上按阻力修正，运河段已单独算好
      const baseTpd = interpFuel(shipRes.ship, speed);
      const resistFactor = 1 + (env.totals.combinedResistancePct || 0) / 100;
      const scenarioFactor = (1 + seaPct / 100) * hullFactor;   // 海况 × 污损
      const fuelTpd = baseTpd * resistFactor * scenarioFactor;
      const seaFuel = fuelTpd * (seaHours / 24);
      const delayFuel = waitTpd * delayDays;
      const voyageFuel = seaFuel + transitFuel + delayFuel;

      /* ---- 通行可行性校验 ----
       * 吃水/船宽超限的船本来就过不去，引擎不该照常给出结果。
       */
      const dims = shipRes.ship.dimensions || {};
      const blocked = [];
      const draftOk = dims.draftDesign != null ? Number(dims.draftDesign) : null;
      const beamOk = dims.beam != null ? Number(dims.beam) : null;
      (env.chokepoints || []).forEach(function (cp) {
        if (cp.maxDraftM != null && draftOk != null && draftOk > cp.maxDraftM) {
          blocked.push({
            id: cp.id, nameZh: cp.nameZh, reason: 'draft',
            ship: draftOk, limit: cp.maxDraftM,
            text: cp.nameZh + '吃水上限 ' + cp.maxDraftM + ' m，本船设计吃水 ' + draftOk + ' m',
          });
        }
        if (cp.maxBeamM != null && beamOk != null && beamOk > cp.maxBeamM) {
          blocked.push({
            id: cp.id, nameZh: cp.nameZh, reason: 'beam',
            ship: beamOk, limit: cp.maxBeamM,
            text: cp.nameZh + '船宽上限 ' + cp.maxBeamM + ' m，本船型宽 ' + beamOk + ' m',
          });
        }
      });

      // 7) 排放
      // co2T 只算 CO2；wtwT 用 AR4（FuelEU 口径）
      const co2T = voyageFuel * fuel.cf;
      const wtwT = voyageFuel * fuel.lcv * fuel.wtw / 1e6; // tCO2eq（AR4）

      // 8) ETS / FuelEU / CII 三轨适用参数与中间量
      // 目的是让计算引擎一次拿全，不必再回查 DATA.regParams
      const etsShare = route.etsShare;
      const etsCo2 = co2T * etsShare;

      const year = req.year || new Date().getFullYear();
      const rp = DATA.regParams;

      // --- ETS ---
      // 必须按 CO2e 算：2026 起含 CH4/N2O，GWP 用 AR5（28/265）。
      // 早期版本这里用 co2T（纯 CO2），会让 LNG 这类甲烷逃逸大的船少算约 20%。
      const etsPhase = rp.ets.phaseIn[String(year)] != null
        ? rp.ets.phaseIn[String(year)] : rp.ets.phaseIn.default;
      const etsGasScope = rp.ets.gasScope[String(year)] || rp.ets.gasScope.default;
      let etsApplicableT = null, etsBaseT = null, etsCalcUsed = null;
      if (typeof Calc !== 'undefined' && Calc.ets) {
        const e = Calc.ets({
          fuelT: voyageFuel, fuelId: fuelId, year: year,
          geoScope: route.geoScope, euaPrice: req.euaPrice,
        });
        if (e.ok) {
          etsApplicableT = e.applicableT;
          etsBaseT = e.baseForQuotaT;
          etsCalcUsed = 'Calc.ets（AR5 CO2e）';
        }
      }
      if (etsApplicableT == null) {
        // 回退：手工按 AR5 算 CO2e，与 Calc.ets 同式
        const g5 = rp.gwp.ets || { CH4: 28, N2O: 265 };
        const em = (typeof Calc !== 'undefined' && Calc.emissions)
          ? Calc.emissions(voyageFuel, fuelId, 'ets')
          : null;
        if (em && em.ok) {
          etsBaseT = etsGasScope.indexOf('CH4') >= 0 ? em.ttwCo2eT : em.co2T;
        } else {
          const slip = fuel.ch4SlipRegulatory != null ? fuel.ch4SlipRegulatory : (fuel.ch4Slip || 0);
          const ch4 = voyageFuel * ((fuel.ch4Ef || 0) + slip);
          const n2o = voyageFuel * (fuel.n2oEf || 0);
          const ttw = co2T + g5.CH4 * ch4 + g5.N2O * n2o;
          etsBaseT = etsGasScope.indexOf('CH4') >= 0 ? ttw : co2T;
        }
        etsApplicableT = etsBaseT * etsPhase * etsShare;
        etsCalcUsed = 'voyageContext 内置（AR5 CO2e）';
      }

      // --- FuelEU：航次能耗、GHG 强度、限值、赤字 ---
      const feLimitRow = (rp.fuelEu.limits || []).find(l => year >= l.from && year <= l.to);
      const feLimit = feLimitRow ? feLimitRow.value : rp.fuelEu.baseline.value;
      const energyMj = voyageFuel * fuel.lcv;
      // 单一燃料时航次 GHG 强度即该燃料的 WtW；混烧需按质量加权
      const ghgIntensity = fuel.wtw;
      const feShare = rp.fuelEu.geoShare[route.geoScope] != null
        ? rp.fuelEu.geoShare[route.geoScope] : 0;
      // 单位是 gCO2eq（强度差 gCO2e/MJ × 能量 MJ），所以叫 G 不叫 Mj。
      const ghgDeficitG = Math.max(0, ghgIntensity - feLimit) * energyMj * feShare;
      // 法规 Annex IV Part B：tVLSFOe = |CB| ÷ (intensity × 41,000)
      // energyPerTonneVlsfo 已是 MJ/t，不能再乘 1000。
      const vlsfoMjPerTonne = rp.fuelEu.penalty.energyPerTonneVlsfo;
      const gPerTonneFuel = ghgIntensity * vlsfoMjPerTonne;
      const ghgDeficitVlsfoe = gPerTonneFuel > 0 ? ghgDeficitG / gPerTonneFuel : 0;
      const fePenaltyEur = ghgDeficitVlsfoe * rp.fuelEu.penalty.rateEurPerTonneVlsfoe;

      // --- CII：参照线、要求值、实际值、比值、等级 ---
      const prof = DATA.shipTypes.ciiProfiles[shipRes.ship.ciiProfile] || null;
      const capBasis = prof ? prof.capacityBasis : 'DWT';
      const capValue = capBasis === 'GT'
        ? (shipRes.ship.capacity.gt || 0) : (shipRes.ship.capacity.dwt || 0);
      const zFactor = rp.cii.reductionFactors[String(year)] != null
        ? rp.cii.reductionFactors[String(year)] : null;
      const ciiRef = (prof && capValue > 0) ? prof.a * Math.pow(capValue, -prof.c) : null;
      const ciiRequired = (ciiRef != null && zFactor != null) ? ciiRef * (1 - zFactor / 100) : null;
      const ciiAttained = (capValue > 0 && route.distanceNm > 0)
        ? (co2T * 1e6) / (capValue * route.distanceNm) : null;
      const ciiRatio = (ciiRequired && ciiAttained) ? ciiAttained / ciiRequired : null;
      let ciiRating = null;
      if (ciiRatio != null && prof && prof.boundaries) {
        const b = prof.boundaries;
        ciiRating = ciiRatio < b.ab ? 'A' : ciiRatio < b.bc ? 'B'
                  : ciiRatio < b.cd ? 'C' : ciiRatio < b.de ? 'D' : 'E';
      }

      const ctx = {
        ok: true,
        meta: { routeId: req.routeId, month, year, generatedAt: null },
        ship: shipRes.ship,
        shipMeta: {
          reliability: shipRes.reliability, engineBand: shipRes.engineBand,
          age: shipRes.age, warnings: shipRes.warnings, notes: shipRes.notes,
        },
        route: {
          id: route.id, from: route.fromLocode, to: route.toLocode,
          fromZh: route.fromZh, toZh: route.toZh,
          distanceNm: route.distanceNm, geoScope: route.geoScope,
          etsShare: route.etsShare, viaEca: route.viaEca, soxLimitPct: route.soxLimitPct,
          corridors: route.corridors, chokepoints: route.chokepoints,
        },
        environment: env,
        fuel: {
          id: fuel.id, nameZh: fuel.nameZh, cf: fuel.cf, lcv: fuel.lcv,
          wtt: fuel.wtt, ttw: fuel.ttw, wtw: fuel.wtw, ch4Slip: fuel.ch4Slip,
        },
        voyage: {
          speedKn: round(speed, 2),
          groundSpeedKn: round(groundSpeed, 2),
          resistanceFactor: round(resistFactor, 4),
          baseTpd: round(baseTpd, 2),
          fuelTpd: round(fuelTpd, 2),
          hours: round(hours, 1),
          days: round(days, 2),
          // 时间与油耗的分段构成（UI 与监察系统据此看清"运河段到底占多少"）
          seaHours: round(seaHours, 1),
          seaNm: round(seaNm, 1),
          transitHours: round(transitHours, 1),
          transitNm: round(transitNm, 1),
          transitFuelT: round(transitFuel, 1),
          seaFuelT: round(seaFuel, 1),
          transits: transitDetail,
          // 情景假设明细（不启用时 active=false，所有因子为默认值）
          scenario: {
            active: !!(seaPct || hullFactor !== 1 || delayDays),
            seaState: seaKey, seaPct: seaPct,
            hullFactor: round(hullFactor, 3),
            portDelayDays: delayDays,
            delayHours: round(delayHours, 1),
            waitTpd: round(waitTpd, 2),
            delayFuelT: round(delayFuel, 1),
            factor: round(scenarioFactor, 4),
          },
          blockedChokepoints: blocked.length ? blocked : null,
          voyageFuelT: round(voyageFuel, 1),
          co2T: round(co2T, 1),
          wtwT: round(wtwT, 1),
          etsShare,
          etsCo2T: round(etsCo2, 1),
        },
        // 三轨法规：适用参数 + 已算好的中间量。计算引擎可直接取用，无需回查 DATA
        regulatory: {
          year,
          ets: {
            phaseInFactor: etsPhase,
            geoShare: etsShare,
            gasScope: etsGasScope,
            baseForQuotaT: etsBaseT != null ? round(etsBaseT, 1) : null,
            applicableCo2T: round(etsApplicableT, 1),
            euaPriceEur: rp.market.euaPriceEur,
            costEur: round(etsApplicableT * rp.market.euaPriceEur, 0),
            calcPath: etsCalcUsed,
            note: 'ETS 应缴 = CO2e(AR5) × 年度纳入比例 × 航次计入份额 × 碳价。2026 起含 CH4/N2O',
          },
          fuelEu: {
            baseline: rp.fuelEu.baseline.value,
            limit: round(feLimit, 4),
            limitYearFrom: feLimitRow ? feLimitRow.from : null,
            limitYearTo: feLimitRow ? feLimitRow.to : null,
            energyMj: round(energyMj, 0),
            ghgIntensity: round(ghgIntensity, 2),
            geoShare: feShare,
            // 单位是 gCO2eq（强度差 × 能量），不是 MJ。旧字段名 deficitMj 会误导，
        deficitG: round(ghgDeficitG, 0),
            deficitVlsfoe: round(ghgDeficitVlsfoe, 2),
            penaltyEur: round(fePenaltyEur, 0),
            compliant: ghgIntensity <= feLimit,
            note: '航次赤字 = max(0, 强度 − 限值) × 能耗 MJ × 计入份额 ÷ (强度 × 41,000)',
          },
          cii: {
            capacityBasis: capBasis,
            capacityValue: capValue,
            zFactorPct: zFactor,
            referenceCii: ciiRef != null ? round(ciiRef, 4) : null,
            requiredCii: ciiRequired != null ? round(ciiRequired, 4) : null,
            attainedCii: ciiAttained != null ? round(ciiAttained, 4) : null,
            ratio: ciiRatio != null ? round(ciiRatio, 4) : null,
            rating: ciiRating,
            boundaries: prof ? prof.boundaries : null,
            note: 'attained = CO2(g) ÷ (容量 × 航距 nm)；rating 按 attained/required 落在哪一档',
          },
        },
      };
      hooks.afterCalc.forEach(fn => { try { fn(ctx); } catch (e) {} });
      return ctx;
    } catch (e) {
      return { ok: false, error: '上下文构建异常：' + e.message };
    }
  }

  /** 在给定航速下插值日耗（线性内插三点曲线） */
  /**
   * 任意航速下的日耗。
   *
   * 用与曲线生成完全相同的公式，不做三点插值——
   * 插值会与生成公式打架：mkPt 给的是 2.9 次方曲线（下凸），
   * 线性插值必然落在曲线上方，系统性高估；低速段线性外推更离谱，
   * 会让「降速省油」这条最基本的物理规律失效。
   *
   *   总油耗 = 固定项（辅机 + 锅炉） + 主机项 × (v / vDesign)^2.9
   *
   * 固定项不随航速变，所以极低速时油耗趋于固定项而不是零。
   */
  function interpFuel(ship, v) {
    const curve = ship.consumptionCurve;
    const pts = curve.points;

    // 老数据没有固定项，退回三点插值（保持兼容）
    if (curve.constTpd == null || curve.designSpeedKn == null) {
      const xs = [pts.economy.speedKn, pts.service.speedKn, pts.design.speedKn];
      const ys = [pts.economy.fuelTpd, pts.service.fuelTpd, pts.design.fuelTpd];
      const e2 = (typeof Scale !== 'undefined' && Scale.PHYS) ? Scale.PHYS.POWER_EXP : 2.9;
      if (v <= xs[0]) return ys[0] * Math.pow(v / xs[0], e2);
      if (v >= xs[2]) return ys[2] * Math.pow(v / xs[2], e2);
      for (let i = 0; i < 2; i++) {
        if (v >= xs[i] && v <= xs[i + 1]) {
          const t = (v - xs[i]) / (xs[i + 1] - xs[i]);
          return ys[i] + t * (ys[i + 1] - ys[i]);
        }
      }
      return ys[1];
    }

    const constT = curve.constTpd;
    const vD = curve.designSpeedKn;
    const tpdD = curve.designTpd != null ? curve.designTpd : pts.design.fuelTpd;
    const mainD = Math.max(tpdD - constT, 0);
    if (!(v > 0)) return constT;

    // 与 mkPt 完全同式：主机项按 (功率比 × SFOC 比) 缩放，固定项不变。
    // 只按功率缩放会漏掉「低速时负荷降低、SFOC 变差」这一层，
    // 在 50% 设计航速处会差 5%——F 段一致性检查就是抓这个用的。
    const e = ship.engine;
    if (typeof Scale === 'undefined' || !Scale.powerAt || !e || !(e.smcr > 0)) {
      const exp0 = curve.powerExponent != null
        ? curve.powerExponent
        : ((typeof Scale !== 'undefined' && Scale.PHYS) ? Scale.PHYS.POWER_EXP : 2.9);
      return constT + mainD * Math.pow(v / vD, exp0);
    }
    const vDes = e.vDesign || vD;
    const pNow = Scale.powerAt(e.smcr, v, vDes);
    const pDes = Scale.powerAt(e.smcr, vDes, vDes);
    if (!(pDes > 0)) return constT + mainD;
    // 必须用额定 SFOC（sfocRated），不能用 sfocBase——
    // 后者已经按服务航速负荷修正过，再传进 sfocAtLoad 会二次修正，
    // 系统性偏高约 3.5%（实测 195 → 201.8）。
    const sfocR = (e.sfocRated != null) ? e.sfocRated : e.sfocBase;
    const sfNow = Scale.sfocAtLoad(sfocR, pNow / e.smcr * 100, 1);
    const sfDes = Scale.sfocAtLoad(sfocR, pDes / e.smcr * 100, 1);
    return constT + mainD * (pNow / pDes) * (sfDes > 0 ? (sfNow / sfDes) : 1);
  }

  /* ============ UI：地图数据 ============ */
  function mapData() {
    return {
      ok: true,
      bounds: { west: -180, east: 180, south: -85, north: 85 },
      projection: 'equirectangular',
      layers: {
        ports: DATA.ports.items.map(p => ({
          id: p.locode, name: p.nameZh, nameEn: p.nameEn, country: p.country,
          lat: p.lat, lon: p.lon, eu: p.euMember, eca: p.ecaZones || [],
          coordDef: p.coordDef || null,
        })),
        routes: DATA.routes.items.map(r => ({
          id: r.id, from: r.fromLocode, to: r.toLocode,
          distanceNm: r.distanceNm, geoScope: r.geoScope,
          path: (r.path || []).map(p => ({ lat: p.lat, lon: p.lon })),
          chokepoints: r.chokepoints || [],
        })),
        chokepoints: DATA.chokepoints.items.filter(c => c.geo).map(c => ({
          id: c.id, name: c.nameZh, type: c.type,
          center: c.geo.center, line: c.geo.line || null,
          maxDraftM: c.maxDraftM, maxBeamM: c.maxBeamM,
        })),
        currents: DATA.oceanography.currents.filter(c => c.geo && c.geo.path).map(c => ({
          id: c.id, name: c.nameZh, path: c.geo.path,
          speedKn: c.speedKn, color: c.geo.color, width: c.geo.width,
          seasonal: !!c.seasonalDirection,
        })),
        // 走廊：几何路径 + 环境挂载标签，供 UI 叠加显示与点击查看
        corridors: DATA.corridors.items.filter(c => c.geometry && c.geometry.waypoints).map(c => ({
          id: c.id, name: c.nameZh, nameEn: c.nameEn,
          path: c.geometry.waypoints.map(w => ({ lat: w.lat, lon: w.lon, name: w.name })),
          oneLine: !!c.oneLine,
          lengthNm: c.lengthNm != null ? c.lengthNm : null,
          note: c.note || null,
          monsoons: c.monsoons || [], currents: c.currents || [],
          iceZones: c.iceZones || [], chokepoints: c.chokepoints || [],
          seasonalCorrection: c.seasonalCorrection || null,
          seaState: c.seaState || null,
          pointCount: c.geometry.waypoints.length,
        })),
        zones: [
          ...DATA.oceanography.monsoons.filter(m => m.geo).map(m => ({
            id: m.id, kind: 'monsoon', name: m.nameZh, bbox: m.geo.bbox,
            color: m.geo.color, activeMonths: m.activeMonths,
          })),
          ...DATA.oceanography.iceZones.filter(z => z.geo).map(z => ({
            id: z.id, kind: 'ice', name: z.nameZh, bbox: z.geo.bbox || null,
            path: z.geo.path || null, color: z.geo.color, seasonMonths: z.seasonMonths,
          })),
        ],
      },
      counts: {
        ports: DATA.ports.items.length,
        routes: DATA.routes.items.filter(r => r.path).length,
        chokepoints: DATA.chokepoints.items.filter(c => c.geo).length,
        currents: DATA.oceanography.currents.filter(c => c.geo && c.geo.path).length,
        corridors: DATA.corridors.items.filter(c => c.geometry && c.geometry.waypoints).length,
        zones: DATA.oceanography.monsoons.length + DATA.oceanography.iceZones.length,
      },
    };
  }

  /* ============ UI：列表数据 ============ */
  /**
   * 返回可直接绑定到表格的数据行
   * @param {string} table  shipTypes / fuels / routes / ports / chokepoints / corridors
   */
  function listData(table) {
    const schema = (typeof DATA_SCHEMA !== 'undefined') ? DATA_SCHEMA.tables[table] : null;
    const src = DATA[table];
    if (!src || !src.items) return { ok: false, error: `表 ${table} 不存在` };

    const cols = schema && schema.display && schema.display.list
      ? schema.display.list
      // 回退：取全部记录的键并集（不能只取第一条，否则可选字段会丢）
      : [...new Set(src.items.reduce((a, o) => a.concat(Object.keys(o)), []))];

    const get = (o, path) => path.split('.').reduce((a, k) => (a == null ? null : a[k]), o);

    return {
      ok: true,
      table,
      label: schema ? schema.label : table,
      columns: cols.map(c => {
        const f = schema ? schema.fields.find(x => x.path === c) : null;
        return { key: c, label: f ? f.label : c, unit: f ? f.unit || null : null };
      }),
      rows: src.items.map(o => {
        const row = { _key: o[schema ? schema.key : 'id'] };
        cols.forEach(c => { row[c] = get(o, c); });
        return row;
      }),
      total: src.items.length,
    };
  }

  /* ============ 单位换算 ============ */
  const units = {
    kW2hp: kw => round(kw * 1.34102, 1),
    hp2kW: hp => round(hp / 1.34102, 1),
    kn2kmh: kn => round(kn * 1.852, 2),
    nm2km: nm => round(nm * 1.852, 2),
    t2lb: t => round(t * 2204.62, 0),
    /** 燃料质量流量换算：同热耗率下，质量与 LCV 成反比 */
    fuelMass: (massT, fromLcv, toLcv) => round(massT * fromLcv / toLcv, 2),
    /** 能耗（GJ）→ CO2（t），需给 CF 与 LCV */
    energyToCo2: (gj, cf, lcv) => round(gj / (lcv / 1000) * cf, 2),
  };

  /* ============ 跨表聚合 ============ */
  /**
   * 对某表按字段分组并统计
   * @param {string} table
   * @param {function} keyFn   返回分组键
   * @param {function} valFn   返回数值（可选）
   */
  function aggregate(table, keyFn, valFn) {
    const src = DATA[table];
    if (!src || !src.items) return { ok: false, error: `表 ${table} 不存在` };
    const g = {};
    src.items.forEach(o => {
      const k = keyFn(o);
      g[k] = g[k] || { count: 0, values: [] };
      g[k].count++;
      if (valFn) { const v = valFn(o); if (typeof v === 'number' && isFinite(v)) g[k].values.push(v); }
    });
    const stat = arr => {
      if (!arr.length) return null;
      const s = arr.slice().sort((a, b) => a - b);
      return {
        n: arr.length,
        min: s[0], max: s[s.length - 1],
        mean: round(arr.reduce((a, b) => a + b, 0) / arr.length, 2),
        median: s[Math.floor(s.length / 2)],
      };
    };
    return {
      ok: true, table,
      groups: Object.entries(g).map(([k, v]) => ({
        key: k, count: v.count, stats: valFn ? stat(v.values) : null,
      })),
    };
  }

  /* ============ 自检 ============ */
  /** 返回门面自身的能力清单，供 UI/文档生成 */
  function capabilities() {
    const round2 = v => Math.round(v * 100) / 100;
    return {
      version: '1.0',
      entries: [
        { name: 'voyageContext', desc: '一次拿到航次计算全部上下文（船+航线+环境+燃料+油耗+排放）', input: 'category,dwt,routeId,month' },
        { name: 'mapData', desc: '地图渲染所需的全部图层数据', input: '—' },
        { name: 'listData', desc: '表格渲染所需的行列结构', input: 'table' },
        { name: 'aggregate', desc: '跨表分组统计', input: 'table,keyFn,valFn' },
        { name: 'units', desc: '单位换算工具集', input: '—' },
        { name: 'registerShip', desc: '注册自定义船型', input: 'ship' },
        { name: 'registerRoute', desc: '注册自定义航线', input: 'route' },
        { name: 'registerHook', desc: '注册生命周期钩子', input: 'name,fn' },
        { name: 'listPlugins', desc: '查看已注册的插件', input: '—' },
        { name: 'rebuild', desc: '改数据后重建索引', input: '—' },
      ],
      counts: Store.getStats(),
    };
  }

  const round = (x, d) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };

  return {
    voyageContext, mapData, listData, aggregate, units,
    registerShip, registerRoute, registerHook, listPlugins, rebuild,
    capabilities, interpFuel,
  };
})();

if (typeof module !== 'undefined') module.exports = API;
