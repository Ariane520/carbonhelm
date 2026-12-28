/**
 * engine/m2d.js —— 模块 2 · M2.4 预设对比模式
 *
 * 职责：把「船东最常问的三个问题」变成一键生成的对比。
 *
 *   speedOnly  改航速 → 「降速能省多少？」
 *   routeOnly  改航线 → 「绕好望角比走苏伊士划算吗？」
 *   fuelOnly   改燃料 → 「换 LNG 值不值？」
 *
 * 每种模式都**只动一个输入，其余全部锁定**——这是「控制变量」，
 * 否则算出来的差异分不清是谁造成的。
 *
 * 规则来源：engineRules.comparison.presetModes
 */
(function () {
  'use strict';

  const CMP = DATA.engineRules.comparison;
  const PRESETS = (CMP && CMP.presetModes) || [];

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  function presetOf(id) {
    return PRESETS.find(function (p) { return p.id === id; }) || null;
  }

  /* ============================================================
   * 从基准结果里取出「锁定不变」的那些输入
   * ============================================================ */
  function lockInputs(base) {
    const d = base.data;
    if (d.ship && d.voyage) {
      // 情景假设（海况 / 污损 / 拥堵）也是输入的一部分：基准若启用了它，
      // 候选必须带上同一套假设，否则「基准候选」会与基准结果对不上（曾因此出错）。
      const vsc = d.voyage.scenario;
      const scenarioIn = (vsc && vsc.active)
        ? { seaState: vsc.seaState, hullFactor: vsc.hullFactor, portDelayDays: vsc.portDelayDays }
        : null;
      return {
        category: d.ship.category,
        size: d.ship.size,
        sizeBasis: d.ship.sizeBasis,
        smcr: d.ship.engine ? d.ship.engine.smcr : null,
        vDesign: d.ship.engine ? d.ship.engine.vDesign : null,
        routeId: d.voyage.routeId,
        fuel: d.voyage.fuel ? d.voyage.fuel.id : null,
        speedKn: d.voyage.speedKn,
        month: d.voyage.month,
        year: d.voyage.year,
        buildYear: d.voyage.buildYear != null ? d.voyage.buildYear : null,
        iceClass: !!d.voyage.iceClass,
        isRfnbo: !!d.voyage.isRfnbo,
        berthEnergyMj: d.voyage.berthEnergyMj != null ? d.voyage.berthEnergyMj : null,
        scenario: scenarioIn,
      };
    }
    if (d.vessel && d.period) {
      const l0 = (d.legs && d.legs[0]) || {};
      return {
        category: d.vessel.category,
        size: d.vessel.size,
        sizeBasis: d.vessel.sizeBasis,
        smcr: d.vessel.smcrInput,
        vDesign: d.vessel.vDesignInput,
        routeId: l0.routeId,
        fuel: l0.fuelId,
        speedKn: l0.speedKn,
        month: 1,
        year: d.period.year,
      };
    }
    return null;
  }

  /* ============================================================
   * 快照：只取 4 个决策指标，详细对比交给 M2.2
   * ============================================================ */
  function snap(base) {
    const d = base.data;
    const isVoyage = !!(d.ship && d.voyage);
    const ets = isVoyage ? (d.ets ? d.ets.costEur : 0) : (d.etsAnnual ? d.etsAnnual.costEur : 0);
    const pen = isVoyage
      ? (d.fuelEu ? (d.fuelEu.penaltyEur || 0) : 0)
      : (d.fuelEuAnnual ? (d.fuelEuAnnual.penaltyEur || 0) : 0);
    return {
      totalCostEur: r2((ets || 0) + (pen || 0), 0),
      etsCostEur: r2(ets, 0),
      fuelEuPenaltyEur: r2(pen, 0),
      ciiRating: isVoyage ? (d.cii ? d.cii.rating : null) : (d.ciiAnnual ? d.ciiAnnual.rating : null),
      ciiRatio: isVoyage ? (d.cii ? d.cii.ratio : null) : (d.ciiAnnual ? d.ciiAnnual.ratio : null),
      fuelT: isVoyage ? d.voyage.fuelT : d.period.totalFuelT,
      days: isVoyage ? d.voyage.days
        : (d.legs || []).reduce(function (a, l) {
            return a + (l.ok ? (l.days || 0) * (l.times || 1) : 0);
          }, 0),
      feIntensity: isVoyage ? (d.fuelEu ? d.fuelEu.intensity : null)
        : (d.fuelEuAnnual ? d.fuelEuAnnual.intensity : null),
    };
  }

  /* ============================================================
   * 候选生成
   * ============================================================ */

  /** 只改航速：按 typicalRange 铺开档位 */
  function speedCandidates(lock, preset) {
    const range = preset.typicalRange || [0.7, 1.0];
    const baseSpeed = lock.speedKn;
    if (!(baseSpeed > 0)) return { ok: false, error: '基准结果里没有航速，无法生成航速档位' };
    // 从 range[0] 到 range[1] 铺 7 档（含基准 1.0）
    const steps = 7;
    const out = [];
    for (let k = 0; k < steps; k++) {
      const ratio = range[0] + k * ((range[1] - range[0]) / (steps - 1));
      const sp = Math.round(baseSpeed * ratio * 10) / 10;
      out.push({
        label: (ratio === 1 ? '基准 ' : '') + sp + ' kn（×' + r2(ratio, 2) + '）',
        ratio: r2(ratio, 2),
        override: { speedKn: sp },
        isBase: Math.abs(ratio - 1) < 1e-9,
      });
    }
    return { ok: true, list: out };
  }

  /** 只改航线：找同起讫港的替代路径 */
  function routeCandidates(lock, preset) {
    const routes = DATA.routes.items;
    const cur = routes.find(function (r) { return r.id === lock.routeId; });
    if (!cur) return { ok: false, error: '基准航线不存在：' + lock.routeId };

    const siblings = routes.filter(function (r) {
      return r.fromLocode === cur.fromLocode && r.toLocode === cur.toLocode;
    });
    if (siblings.length <= 1) {
      return {
        ok: false,
        error: '航线 ' + cur.id + ' 没有同起讫港的替代路径，无法做「只改航线」对比',
        detail: '可对比的航线组共 ' + countGroups() + ' 组，本航线不在其中',
      };
    }
    return {
      ok: true,
      list: siblings.map(function (r) {
        return {
          label: r.id + '（' + Number(r.distanceNm).toLocaleString() + ' nm，' +
            (r.geoScope || '?') + '）',
          routeId: r.id,
          override: { routeId: r.id },
          isBase: r.id === lock.routeId,
          distanceNm: r.distanceNm,
          geoScope: r.geoScope,
          etsShare: r.etsShare,
        };
      }),
    };
  }

  function countGroups() {
    const m = {};
    DATA.routes.items.forEach(function (r) {
      const k = r.fromLocode + '>' + r.toLocode;
      m[k] = (m[k] || 0) + 1;
    });
    return Object.keys(m).filter(function (k) { return m[k] > 1; }).length;
  }

  /** 只改燃料：候选燃料 */
  function fuelCandidates(lock, preset) {
    const fuels = DATA.fuels.items;
    if (!fuels.length) return { ok: false, error: 'fuels 表为空' };
    return {
      ok: true,
      list: fuels.map(function (f) {
        return {
          label: f.nameZh + '（' + f.id + '）',
          fuelId: f.id,
          override: { fuel: f.id },
          isBase: f.id === lock.fuel,
          wtwAr4: f.wtwAr4,
          wtwAr5: f.wtwAr5,
        };
      }),
    };
  }

  /* ============================================================
   * 相对基准的差异
   * ============================================================ */
  function delta(cur, ref) {
    if (!cur || !ref) return null;
    function d(a, b, digits) {
      if (a == null || b == null || b === 0) return null;
      return {
        abs: r2(a - b, digits == null ? 0 : digits),
        pct: r2((a - b) / Math.abs(b) * 100, 2),
      };
    }
    return {
      cost: d(cur.totalCostEur, ref.totalCostEur, 0),
      fuel: d(cur.fuelT, ref.fuelT, 1),
      days: d(cur.days, ref.days, 2),
      intensity: d(cur.feIntensity, ref.feIntensity, 2),
    };
  }

  /* ============================================================
   * M2.4 预设对比模式
   * ============================================================ */
  Core.implement('M2.4', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!PRESETS.length) {
      return Core.err('M2.4', 'UPSTREAM_FAILED', '规则库缺 comparison.presetModes');
    }

    const presetId = i.preset || 'speedOnly';
    const preset = presetOf(presetId);
    if (!preset) {
      return Core.err('M2.4', 'BAD_INPUT', '未知预设模式：' + presetId, {
        available: PRESETS.map(function (p) { return p.id; }),
      });
    }

    /* ---------- 1. 基准 ---------- */
    const base = i.base || i.result;
    if (!base || !base.ok) {
      return Core.err('M2.4', 'BAD_INPUT',
        '需要 base（M1.1 或 M1.2 的成功返回）', {
          expected: 'base: Core.run("M1.1", {...})',
        });
    }
    const lock = lockInputs(base);
    if (!lock) {
      return Core.err('M2.4', 'UPSTREAM_FAILED', '无法从基准结果识别输入结构');
    }
    const baseSnap = snap(base);

    T.add({
      id: 'in.preset', label: '预设模式', value: preset.label, unit: null,
      source: 'engineRules.comparison.presetModes[' + presetId + ']',
      note: preset.note || null,
    });
    T.add({
      id: 'in.base', label: '基准', value: (lock.category || '') + ' ' +
        (lock.size || '') + ' / ' + lock.routeId + ' / ' + lock.fuel,
      unit: null, source: 'base.data',
    });

    /* ---------- 2. 生成候选 ---------- */
    let gen;
    if (presetId === 'speedOnly') gen = speedCandidates(lock, preset);
    else if (presetId === 'routeOnly') gen = routeCandidates(lock, preset);
    else if (presetId === 'fuelOnly') gen = fuelCandidates(lock, preset);
    else return Core.err('M2.4', 'NOT_IMPLEMENTED', '预设模式 ' + presetId + ' 未实现');

    if (!gen.ok) {
      return Core.err('M2.4', 'BAD_INPUT', gen.error, gen.detail ? { detail: gen.detail } : {});
    }

    T.add({
      id: 'candidates', label: '候选数', value: gen.list.length, unit: '个',
      formula: '变 ' + (preset.vary || []).join('、') + '，其余锁定',
      source: 'engineRules.comparison.presetModes',
      note: preset.hold || null,
    });

    /* ---------- 3. 逐个跑 ---------- */
    const cands = [];
    gen.list.forEach(function (c) {
      const req = {
        category: lock.category, size: lock.size, sizeBasis: lock.sizeBasis,
        smcr: lock.smcr, vDesign: lock.vDesign,
        routeId: lock.routeId, fuel: lock.fuel, speedKn: lock.speedKn,
        month: lock.month, year: lock.year,
      };
      // 基准里带过的输入都要原样带上（船龄修正 / 冰级 / RFNBO / 靠泊能耗 / 情景假设）
      if (lock.buildYear != null) req.buildYear = lock.buildYear;
      if (lock.iceClass) req.iceClass = true;
      if (lock.isRfnbo) req.isRfnbo = true;
      if (lock.berthEnergyMj != null) req.berthEnergyMj = lock.berthEnergyMj;
      if (lock.scenario) req.scenario = lock.scenario;
      Object.keys(c.override).forEach(function (k) { req[k] = c.override[k]; });

      let r;
      try {
        r = Core.run('M1.1', req);
      } catch (err) {
        cands.push({
          label: c.label, ok: false, error: err.message,
          override: c.override, isBase: !!c.isBase,
        });
        return;
      }
      if (!r.ok) {
        cands.push({
          label: c.label, ok: false, error: r.code + '：' + r.message,
          override: c.override, isBase: !!c.isBase,
        });
        warnings.push({ level: 'warn', text: '候选「' + c.label + '」计算失败：' + r.message });
        return;
      }
      const s = snap(r);
      cands.push({
        label: c.label,
        ok: true,
        isBase: !!c.isBase,
        override: c.override,
        snapshot: s,
        delta: c.isBase ? null : delta(s, baseSnap),
        routeId: r.data.voyage.routeId,
        geoScope: r.data.voyage.geoScope,
        etsShare: r.data.voyage.etsShare,
        speedKn: r.data.voyage.speedKn,
        fuel: r.data.voyage.fuel.id,
        ciiRating: s.ciiRating,
      });
    });

    const good = cands.filter(function (c) { return c.ok; });
    if (!good.length) {
      return Core.err('M2.4', 'UPSTREAM_FAILED', '全部候选计算失败');
    }

    T.add({
      id: 'computed', label: '成功计算', value: good.length + '/' + cands.length,
      unit: '个', source: '计算',
    });

    // 安全网：基准候选必须与基准结果一致；不一致说明有输入没带进候选重算
    const baseCand = cands.filter(function (c) { return c.isBase && c.ok; })[0];
    if (baseCand && baseSnap && baseSnap.totalCostEur != null &&
        baseCand.snapshot && baseCand.snapshot.totalCostEur != null &&
        Math.abs(baseCand.snapshot.totalCostEur - baseSnap.totalCostEur) > 1) {
      warnings.push({
        level: 'warn',
        text: '基准候选「' + baseCand.label + '」与基准结果不一致（€' +
          Number(baseCand.snapshot.totalCostEur).toLocaleString() + ' vs €' +
          Number(baseSnap.totalCostEur).toLocaleString() + '）——可能有输入未带入候选重算',
      });
    }

    /* ---------- 4. 最优推荐 ---------- */
    function bestBy(key, lower) {
      let b = null;
      good.forEach(function (c) {
        const v = c.snapshot[key];
        if (v == null) return;
        if (!b || (lower ? v < b.snapshot[key] : v > b.snapshot[key])) b = c;
      });
      return b;
    }
    const bestCost = bestBy('totalCostEur', true);
    const bestFuel = bestBy('fuelT', true);
    const ratingOrder = { A: 5, B: 4, C: 3, D: 2, E: 1 };
    let bestCii = null;
    good.forEach(function (c) {
      const v = ratingOrder[c.snapshot.ciiRating];
      if (v == null) return;
      if (!bestCii || v > ratingOrder[bestCii.snapshot.ciiRating]) bestCii = c;
    });

    T.add({
      id: 'best.cost', label: '成本最低', value: bestCost ? bestCost.label : '—',
      unit: null, formula: bestCost ? '€' + Number(bestCost.snapshot.totalCostEur).toLocaleString() : null,
      source: '计算',
    });
    T.add({
      id: 'best.cii', label: 'CII 最优', value: bestCii ? bestCii.label : '—',
      unit: null, formula: bestCii ? bestCii.snapshot.ciiRating + ' 级' : null,
      source: '计算',
    });

    // 成本最低与 CII 最优不是同一个时，这是典型的权衡
    let tradeoff = null;
    if (bestCost && bestCii && bestCost !== bestCii) {
      tradeoff = '成本最低的是「' + bestCost.label + '」，CII 最优的是「' + bestCii.label +
        '」——两者不一致，需要权衡';
      warnings.push({ level: 'info', text: tradeoff });
    }

    /* ---------- 5. 模式注意事项 ---------- */
    if (preset.watchOut) {
      warnings.push({ level: 'info', text: '注意：' + preset.watchOut });
    }

    // 只改航线时，geoScope / etsShare 可能变化——这是最容易漏的点
    if (presetId === 'routeOnly') {
      const shares = {};
      good.forEach(function (c) { shares[c.geoScope + '|' + c.etsShare] = true; });
      if (Object.keys(shares).length > 1) {
        const msg = '各候选航线的 geoScope 或 ETS 计入份额不同（' +
          Object.keys(shares).join('、') + '）——差异不只来自航距';
        warnings.push({ level: 'warn', text: msg });
        T.add({
          id: 'route.scopeDiff', label: '航线口径差异', value: Object.keys(shares).length,
          unit: '种', formula: Object.keys(shares).join('、'),
          source: '计算', note: '这是「只改航线」最容易漏的影响',
        });
      }
    }

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M2.4 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      preset: {
        id: preset.id,
        label: preset.label,
        vary: preset.vary || [],
        hold: preset.hold || null,
        note: preset.note || null,
        watchOut: preset.watchOut || null,
        compareAgainst: preset.compareAgainst || null,
      },
      lock: lock,
      base: { snapshot: baseSnap },
      candidates: cands,
      usable: good.length,
      best: {
        cost: bestCost ? { label: bestCost.label, value: bestCost.snapshot.totalCostEur,
                           delta: bestCost.delta } : null,
        fuel: bestFuel ? { label: bestFuel.label, value: bestFuel.snapshot.fuelT } : null,
        cii: bestCii ? { label: bestCii.label, value: bestCii.snapshot.ciiRating } : null,
      },
      tradeoff: tradeoff,
      // UI 可直接渲染
      formatted: {
        columns: ['候选项', '总成本', '变化', '油耗 t', 'CII', '强度'],
        table: cands.map(function (c) {
          if (!c.ok) {
            return { label: c.label, cost: '—', delta: '计算失败', fuel: '—', cii: '—', intensity: '—', isBase: false };
          }
          const s = c.snapshot;
          const dd = c.delta && c.delta.cost
            ? (c.delta.cost.pct >= 0 ? '+' : '') + c.delta.cost.pct.toFixed(1) + '%'
            : '基准';
          return {
            label: c.label + (c.isBase ? ' ←基准' : ''),
            cost: '€' + Number(s.totalCostEur).toLocaleString(),
            delta: dd,
            fuel: Number(s.fuelT).toFixed(0),
            cii: s.ciiRating || '—',
            intensity: s.feIntensity != null ? Number(s.feIntensity).toFixed(1) : '—',
            isBase: !!c.isBase,
            costPct: c.delta && c.delta.cost ? c.delta.cost.pct : null,
          };
        }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M2] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
