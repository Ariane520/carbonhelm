/**
 * engine/m2.js —— 模块 2 · M2.1 方案自动存档
 *
 * 职责：把「一次计算结果 + 它的全部输入」存成一个可反复取用的方案。
 *
 * 核心是「存输入不存结果」——结果永远能重算，输入才是方案的身份证。
 * 但会存一份四个关键指标的快照，用于列表展示和快速对比，避免每次重算。
 *
 * 规则来源：engineRules.scenario
 *   schema.inputs        要存哪些输入字段
 *   autoSave.dedup       输入完全相同不重复创建
 *   autoSave.naming      未命名自动「方案 N」
 *   storageRule.maxScenarios  上限
 */
(function () {
  'use strict';

  const SC = DATA.engineRules.scenario;

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 从模块结果里把输入反提取出来
   * 支持 M1.1（单航次）与 M1.2（年度）两种
   * ============================================================ */
  function extractInputs(result) {
    if (!result || !result.ok || !result.data) return null;
    const d = result.data;

    // M1.1 单航次：有 ship / voyage
    if (d.ship && d.voyage) {
      return {
        kind: 'voyage',
        category: d.ship.category,
        size: d.ship.size,
        sizeBasis: d.ship.sizeBasis || null,
        smcr: d.ship.engine ? d.ship.engine.smcr : null,
        vDesign: d.ship.engine ? d.ship.engine.vDesign : null,
        routeId: d.voyage.routeId,
        fuel: d.voyage.fuel ? d.voyage.fuel.id : null,
        speedKn: d.voyage.speedKn,
        month: d.voyage.month,
        year: d.voyage.year,
        buildYear: d.voyage.buildYear != null ? d.voyage.buildYear : null,
        iceClass: d.voyage.iceClass != null ? !!d.voyage.iceClass : null,
        isRfnbo: d.voyage.isRfnbo != null ? !!d.voyage.isRfnbo : null,
      };
    }

    // M1.2 年度：有 vessel / period
    if (d.vessel && d.period) {
      return {
        kind: 'annual',
        category: d.vessel.category,
        size: d.vessel.size,
        sizeBasis: d.vessel.sizeBasis || null,
        smcr: d.vessel.smcrInput,
        vDesign: d.vessel.vDesignInput,
        routeId: (d.legs && d.legs[0]) ? d.legs[0].routeId : null,
        fuel: (d.legs && d.legs[0]) ? d.legs[0].fuelId : null,
        speedKn: null,
        month: null,
        year: d.period.year,
        buildYear: d.vessel.buildYear,
        iceClass: d.vessel.iceClass,
        isRfnbo: d.vessel.isRfnbo,
        voyageCount: d.period.validEntries,
      };
    }

    return null;
  }

  /* ============================================================
   * 结果快照（规则库指定四个字段）
   * ============================================================ */
  function snapshotOf(result) {
    if (!result || !result.ok || !result.data) return null;
    const d = result.data;

    if (d.ship && d.voyage) {           // M1.1
      return {
        etsCostEur: r2(d.ets ? d.ets.costEur : null, 0),
        fuelEuPenaltyEur: r2(d.fuelEu ? d.fuelEu.penaltyEur : null, 0),
        ciiRating: d.cii ? d.cii.rating : null,
        totalCostEur: r2((d.ets ? d.ets.costEur || 0 : 0) +
                         (d.fuelEu ? d.fuelEu.penaltyEur || 0 : 0), 0),
        fuelT: r2(d.voyage.fuelT, 1),
        co2T: r2(d.emissions ? d.emissions.co2T : null, 1),
        days: r2(d.voyage.days, 2),
        feIntensity: r2(d.fuelEu ? d.fuelEu.intensity : null, 2),
        distanceNm: d.voyage.distanceNm,
      };
    }
    if (d.vessel && d.period) {         // M1.2
      // 年度口径：days 由各航次累加，co2T 取 CII 段的年度 CO2 总量
      const daySum = (d.legs || []).reduce(function (a, l) {
        return a + (l.ok ? (l.days || 0) * (l.times || 1) : 0);
      }, 0);
      return {
        etsCostEur: r2(d.etsAnnual ? d.etsAnnual.costEur : null, 0),
        fuelEuPenaltyEur: r2(d.fuelEuAnnual && d.fuelEuAnnual.penaltyEur != null
          ? d.fuelEuAnnual.penaltyEur : 0, 0),
        ciiRating: d.ciiAnnual ? d.ciiAnnual.rating : null,
        totalCostEur: r2((d.etsAnnual ? d.etsAnnual.costEur || 0 : 0) +
                         (d.fuelEuAnnual ? d.fuelEuAnnual.penaltyEur || 0 : 0), 0),
        fuelT: d.period.totalFuelT,
        co2T: r2(d.ciiAnnual ? d.ciiAnnual.totalCo2T : null, 1),
        days: r2(daySum, 2),
        feIntensity: r2(d.fuelEuAnnual ? d.fuelEuAnnual.intensity : null, 2),
        distanceNm: d.period.totalDistanceNm,
      };
    }
    return null;
  }

  /* ============================================================
   * 与某个已有方案比，差在哪
   * ============================================================ */
  function diffWith(cur, other) {
    if (!cur || !other) return null;
    const inKeys = ['category', 'size', 'routeId', 'fuel', 'speedKn', 'month', 'year', 'buildYear'];
    const changes = [];
    inKeys.forEach(function (k) {
      const a = cur.inputs ? cur.inputs[k] : (cur[k]);
      const b = other.inputs ? other.inputs[k] : (other[k]);
      const empty = (x) => x == null || x === '';
      if (empty(a) && empty(b)) return;
      if (String(a) !== String(b)) {
        changes.push({ field: k, from: b, to: a });
      }
    });

    const sa = cur.snapshot || cur.resultSnapshot || {};
    const sb = other.snapshot || other.resultSnapshot || {};
    const costDelta = (sa.totalCostEur != null && sb.totalCostEur != null)
      ? r2(sa.totalCostEur - sb.totalCostEur, 0) : null;
    const costPct = (costDelta != null && sb.totalCostEur)
      ? r2(costDelta / sb.totalCostEur * 100, 2) : null;

    return {
      vsName: other.name,
      vsId: other.id,
      inputChanges: changes,
      changeCount: changes.length,
      costDeltaEur: costDelta,
      costDeltaPct: costPct,
      ciiFrom: sb.ciiRating, ciiTo: sa.ciiRating,
      asText: changes.length
        ? changes.map(function (c) { return c.field + ' ' + (c.from == null ? '—' : c.from) + ' → ' + c.to; }).join('；')
        : '输入完全相同',
    };
  }

  /* ============================================================
   * M2.1 方案自动存档
   * ============================================================ */
  Core.implement('M2.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!SC) {
      return Core.err('M2.1', 'UPSTREAM_FAILED', '规则库缺 scenario 块');
    }

    /* ---------- 1. 取结果 ---------- */
    const result = i.result || null;
    if (!result || !result.ok) {
      return Core.err('M2.1', 'BAD_INPUT',
        '需要 result（M1.1 或 M1.2 的成功返回）', {
          expected: 'Core.run("M1.1", {...}) 或 Core.run("M1.2", {...})',
        });
    }

    const ext = extractInputs(result);
    if (!ext) {
      return Core.err('M2.1', 'UPSTREAM_FAILED',
        '无法从结果中识别输入结构（需要 M1.1 或 M1.2 的返回）', {
          gotKeys: Object.keys(result.data || {}),
        });
    }
    const kind = ext.kind;
    delete ext.kind;

    // 用户显式覆盖的输入优先
    const userInputs = i.inputs || {};
    Object.keys(userInputs).forEach(function (k) {
      if (userInputs[k] !== undefined) ext[k] = userInputs[k];
    });

    const snap = snapshotOf(result);
    if (!snap) {
      return Core.err('M2.1', 'UPSTREAM_FAILED', '无法从结果中提取指标快照');
    }

    T.add({
      id: 'in.kind', label: '方案类型', value: kind === 'annual' ? '年度汇总' : '单航次',
      unit: null, source: 'result.data 结构识别',
      note: kind === 'annual' ? '有 vessel / period' : '有 ship / voyage',
    });
    T.add({
      id: 'in.snapshot', label: '指标快照', value: snap.totalCostEur, unit: 'EUR',
      formula: 'ETS 成本 + FuelEU 罚金',
      source: 'result.data.ets / fuelEu',
    });

    /* ---------- 2. 存档 ---------- */
    const overrides = i.overrides || {};
    const sv = Core.saveScenario({
      name: i.name || null,
      baseScenarioId: i.baseScenarioId || null,
      inputs: ext,
      overrides: overrides,
      resultSnapshot: snap,
      tags: Array.isArray(i.tags) ? i.tags : [],
      note: i.note || '',
      force: !!i.force,
    });

    if (!sv.ok) {
      const code = sv.code === 'LIMIT' ? 'LIMIT' : 'INTERNAL';
      return Core.err('M2.1', code, sv.message);
    }

    if (sv.deduped) {
      warnings.push({
        level: 'info',
        text: '输入与已有方案完全相同，已返回该方案（' + sv.id + '），未重复创建',
      });
    }

    T.add({
      id: 'save.id', label: '方案标识', value: sv.id, unit: null,
      formula: sv.deduped ? '命中去重，返回已有方案' : '新建方案',
      source: 'engineRules.scenario.autoSave.dedup',
    });

    /* ---------- 3. 与已有方案比对 ---------- */
    const all = Core.listScenarios();
    const others = all.filter(function (x) { return x.id !== sv.id; });
    let diff = null;
    if (others.length) {
      // 取时间上最近的那个做对比
      const prev = others.slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      })[0];
      diff = diffWith(
        { inputs: ext, snapshot: snap },
        prev
      );
      T.add({
        id: 'diff.count', label: '与上一方案的变化', value: diff.changeCount, unit: '项',
        formula: diff.asText, source: '计算',
      });
    }

    /* ---------- 4. 方案清单 ---------- */
    const list = all.map(function (x) {
      return {
        id: x.id,
        name: x.name,
        createdAt: x.createdAt,
        tags: x.tags || [],
        inputs: x.inputs,
        snapshot: x.resultSnapshot,
        isCurrent: x.id === sv.id,
      };
    });

    const maxN = (SC.storageRule && SC.storageRule.maxScenarios) || 50;
    T.add({
      id: 'list.count', label: '方案总数', value: list.length, unit: '个',
      formula: '上限 ' + maxN + '，剩余 ' + (maxN - list.length),
      source: 'engineRules.scenario.storageRule.maxScenarios',
    });

    if (list.length >= maxN) {
      warnings.push({ level: 'warn', text: '方案已达上限 ' + maxN + ' 个，再存会被拒绝' });
    } else if (list.length >= maxN * 0.8) {
      warnings.push({ level: 'info', text: '方案已用 ' + list.length + '/' + maxN + '，接近上限' });
    }

    /* ---------- 5. 导出（规则库要求可导出备份） ---------- */
    let exported = null;
    if (i.export) {
      exported = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        count: list.length,
        scenarios: list,
      };
      T.add({
        id: 'export.size', label: '导出体积', value: JSON.stringify(exported).length, unit: '字符',
        source: 'engineRules.scenario.storageRule.exportFormat',
      });
    }

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M2.1 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      saved: {
        id: sv.id,
        name: (sv.item && sv.item.name) || (all.find(function (x) { return x.id === sv.id; }) || {}).name,
        deduped: !!sv.deduped,
        createdAt: (sv.item && sv.item.createdAt) || null,
      },
      kind: kind,
      inputs: ext,
      overrides: overrides,
      snapshot: snap,
      diff: diff,
      list: list,
      exported: exported,
      stats: {
        count: list.length,
        max: maxN,
        remaining: maxN - list.length,
        currentId: sv.id,
      },
      rules: {
        dedup: SC.autoSave ? SC.autoSave.dedup : null,
        naming: SC.autoSave ? SC.autoSave.naming : null,
        storage: SC.storageRule ? SC.storageRule.backend : null,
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
