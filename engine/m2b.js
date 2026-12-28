/**
 * engine/m2.js 续 —— 模块 2 · M2.2 两方案并排对比
 *
 * 职责：把两个方案放一起，逐维度比出「差多少、谁更优、这差异算不算数」。
 *
 * 三个判定层次（来自 engineRules.comparison.highlightRules）：
 *   差异 <1%   噪声，灰色，不判优劣
 *   1%—5%     普通差异，正常显示
 *   差异 >5%   显著，高亮，是真正的改进
 *
 * 以及「权衡」：某方案一项更优另一项更差时，不判总体优劣。
 */
(function () {
  'use strict';

  const CMP = DATA.engineRules.comparison;

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 取一方数据：方案 id / 模块结果 / {inputs,snapshot}
   * ============================================================ */
  function resolveSide(x, label) {
    if (x == null) return { ok: false, error: label + ' 未提供' };

    // 1) 字符串 → 方案 id
    if (typeof x === 'string') {
      const sc = Core.getScenario(x);
      if (!sc) return { ok: false, error: label + ' 的方案不存在：' + x };
      // 以输入为准：用存档的输入重算一遍，拿完整快照。
      // （旧版存档只存了 4 个字段的快照，还可能挂着过期的结果——重算可一并修掉）
      let snap = sc.resultSnapshot || {};
      let assumptions = null;
      let recomputed = false;
      try {
        const rr = Core.run('M1.1', Object.assign({}, sc.inputs || {}));
        if (rr && rr.ok) {
          snap = snapshotLite(rr.data);
          recomputed = true;
          if (rr.data && rr.data.assumptions && Array.isArray(rr.data.assumptions.list)) {
            assumptions = rr.data.assumptions.list;
          }
        }
      } catch (e) { /* 重算失败就退回存档快照 */ }
      return {
        ok: true, source: 'scenario',
        id: sc.id, name: sc.name,
        inputs: sc.inputs || {}, snapshot: snap,
        assumptions: assumptions, recomputed: recomputed,
      };
    }

    // 2) 模块结果（Core.run 的返回）
    if (x.ok !== undefined && x.data) {
      if (!x.ok) return { ok: false, error: label + ' 的结果是失败的' };
      const d = x.data;
      // 复用 M2.1 的提取逻辑：转成 inputs + snapshot
      const ext = extractInputsLite(d);
      const snap = snapshotLite(d);
      if (!snap) return { ok: false, error: label + ' 的结果结构无法识别' };
      return {
        ok: true, source: 'result',
        id: null, name: label,
        inputs: ext || {}, snapshot: snap,
      };
    }

    // 3) 直接给 {inputs, snapshot}
    if (x.snapshot || x.resultSnapshot) {
      return {
        ok: true, source: 'inline',
        id: x.id || null, name: x.name || label,
        inputs: x.inputs || {}, snapshot: x.snapshot || x.resultSnapshot,
      };
    }

    return { ok: false, error: label + ' 的格式无法识别' };
  }

  function extractInputsLite(d) {
    if (d.ship && d.voyage) {
      return {
        category: d.ship.category, size: d.ship.size,
        routeId: d.voyage.routeId, fuel: d.voyage.fuel ? d.voyage.fuel.id : null,
        speedKn: d.voyage.speedKn, month: d.voyage.month, year: d.voyage.year,
        smcr: d.ship.engine ? d.ship.engine.smcr : null,
      };
    }
    if (d.vessel && d.period) {
      // 年度分支必须与 m2.js（M2.1）的 extractInputs 取同样的字段。
      // 曾经只取了 category/size/year/buildYear，漏掉 routeId/fuel/speedKn，
      // 导致 M2.2 对年度结果永远判「输入完全相同」、inputDiff 永远为空。
      const l0 = (d.legs && d.legs[0]) || {};
      return {
        category: d.vessel.category, size: d.vessel.size,
        sizeBasis: d.vessel.sizeBasis || null,
        smcr: d.vessel.smcrInput,
        vDesign: d.vessel.vDesignInput,
        routeId: l0.routeId || null,
        fuel: l0.fuelId || null,
        speedKn: l0.speedKn != null ? l0.speedKn : null,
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

  function snapshotLite(d) {
    if (d.ship && d.voyage) {
      return {
        etsCostEur: r2(d.ets ? d.ets.costEur : null, 0),
        fuelEuPenaltyEur: r2(d.fuelEu ? d.fuelEu.penaltyEur : null, 0),
        ciiRating: d.cii ? d.cii.rating : null,
        totalCostEur: r2((d.ets ? d.ets.costEur || 0 : 0) + (d.fuelEu ? d.fuelEu.penaltyEur || 0 : 0), 0),
        fuelT: r2(d.voyage.fuelT, 1),
        co2T: r2(d.emissions ? d.emissions.co2T : null, 1),
        days: r2(d.voyage.days, 2),
        feIntensity: r2(d.fuelEu ? d.fuelEu.intensity : null, 2),
      };
    }
    if (d.vessel && d.period) {
      const daySum = (d.legs || []).reduce(function (a, l) {
        return a + (l.ok ? (l.days || 0) * (l.times || 1) : 0);
      }, 0);
      return {
        etsCostEur: r2(d.etsAnnual ? d.etsAnnual.costEur : null, 0),
        fuelEuPenaltyEur: r2(d.fuelEuAnnual ? d.fuelEuAnnual.penaltyEur : 0, 0),
        ciiRating: d.ciiAnnual ? d.ciiAnnual.rating : null,
        totalCostEur: r2((d.etsAnnual ? d.etsAnnual.costEur || 0 : 0) +
                         (d.fuelEuAnnual ? d.fuelEuAnnual.penaltyEur || 0 : 0), 0),
        fuelT: d.period.totalFuelT,
        co2T: r2(d.ciiAnnual ? d.ciiAnnual.totalCo2T : null, 1),
        days: r2(daySum, 2),
        feIntensity: r2(d.fuelEuAnnual ? d.fuelEuAnnual.intensity : null, 2),
      };
    }
    return null;
  }

  /* ============================================================
   * 单维度比较
   * ============================================================ */
  function compareDim(dim, sideA, sideB) {
    const TH = (CMP.highlightRules && CMP.highlightRules.threshold) || {};
    const NEG = TH.negligible != null ? TH.negligible : 0.01;
    const NOT = TH.notable != null ? TH.notable : 0.05;

    const rawA = sideA.snapshot ? sideA.snapshot[dim.key] : null;
    const rawB = sideB.snapshot ? sideB.snapshot[dim.key] : null;

    const row = {
      key: dim.key, label: dim.label, unit: dim.unit, better: dim.better,
      a: { raw: rawA, display: fmtDim(rawA, dim) },
      b: { raw: rawB, display: fmtDim(rawB, dim) },
      diff: null,
      level: 'na',
      winner: null,
      note: null,
    };

    if (rawA == null && rawB == null) {
      row.note = '两方都缺这项数据';
      row.missing = 'both';
      return row;
    }
    if (rawA == null) { row.note = 'A 方缺这项数据'; row.missing = 'a'; return row; }
    if (rawB == null) { row.note = 'B 方缺这项数据'; row.missing = 'b'; return row; }

    // CII 评级：字母转序数
    if (dim.unit === 'A—E' && dim.orderMap) {
      const na = dim.orderMap[rawA];
      const nb = dim.orderMap[rawB];
      if (na == null || nb == null) {
        row.note = '评级无法比较';
        return row;
      }
      row.diff = { abs: na - nb, pct: nb ? (na - nb) / nb * 100 : null, level: 'grade' };
      row.level = rawA === rawB ? 'negligible' : 'notable';
      if (rawA === rawB) {
        row.note = '评级相同';
      } else {
        row.winner = na > nb ? 'A' : 'B';
        row.note = '评级' + (na > nb ? '提升' : '下降') + ' ' + Math.abs(na - nb) + ' 档';
      }
      row.diff.display = rawA + ' → ' + rawB;
      return row;
    }

    // 数值：绝对差 + 相对差
    const abs = rawA - rawB;
    const pct = rawB !== 0 ? (abs / Math.abs(rawB)) * 100 : null;
    row.diff = { abs: r2(abs, 4), pct: r2(pct, 3), display: null };

    // 档位
    if (pct == null) {
      row.level = 'normal';
    } else if (Math.abs(pct) / 100 < NEG) {
      row.level = 'negligible';
    } else if (Math.abs(pct) / 100 > NOT) {
      row.level = 'notable';
    } else {
      row.level = 'normal';
    }

    // 优劣（噪声不判）
    if (row.level === 'negligible') {
      row.note = '差异 <' + (NEG * 100) + '%，视为噪声，不判优劣';
    } else if (abs === 0) {
      row.note = '两方相同';
    } else {
      const aBetter = dim.better === 'higher' ? abs > 0 : abs < 0;
      row.winner = aBetter ? 'A' : 'B';
      row.note = (row.winner === 'A' ? 'A 方' : 'B 方') +
        (dim.better === 'higher' ? '更高' : '更低') + '，此维度更优';
    }

    const sign = abs > 0 ? '+' : '';
    row.diff.display = sign + fmtDim(abs, dim) +
      (pct == null ? '' : '（' + sign + r2(pct, 1) + '%）');
    return row;
  }

  function fmtDim(v, dim) {
    if (v == null) return '—';
    if (dim.unit === 'A—E') return String(v);
    const n = Number(v);
    if (Number.isNaN(n)) return String(v);
    switch (dim.unit) {
      case 'EUR': return '€' + fmtThousands(n, 0);
      case 't': return fmtThousands(n, n < 100 ? 2 : 1) + ' t';
      case 'd': return n.toFixed(1) + ' d';
      case 'gCO2eq/MJ': return n.toFixed(2);
      default: return String(r2(n, 2));
    }
  }

  function fmtThousands(n, d) {
    const s = Math.abs(n).toFixed(d == null ? 2 : d);
    const p = s.split('.');
    p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + p.join('.');
  }

  /* ============================================================
   * 判断当前对比属于哪种预设模式（M2.4 的前置）
   * ============================================================ */
  function detectPreset(ia, ib) {
    if (!ia || !ib) return null;
    const VARY = ['speedKn', 'routeId', 'fuel'];
    const changed = VARY.filter(function (k) {
      const va = ia[k], vb = ib[k];
      const empty = (x) => x == null || x === '';
      if (empty(va) && empty(vb)) return false;
      return String(va) !== String(vb);
    });
    if (changed.length === 1) {
      const m = (CMP.presetModes || []).find(function (p) {
        return p.vary && p.vary.length === 1 && p.vary[0] === changed[0];
      });
      if (m) return { id: m.id, label: m.label, vary: changed, note: m.note, watchOut: m.watchOut };
    }
    if (changed.length === 0) return { id: 'identical', label: '输入完全相同', vary: [], note: null };
    return { id: 'multi', label: '多输入同时变化', vary: changed, note: null };
  }

  /* ============================================================
   * M2.2 两方案并排对比
   * ============================================================ */
  Core.implement('M2.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];

  /* ---------- 假设一致性检查 ----------
   * 对比两个方案时，如果两侧用的假设不同，差异就可能全来自假设，
   * 而不是方案本身。这种情况下对比表会给出错误结论，
   * 所以必须显式检查并标出来。
   */
  let assumptionsDiff = null;
  (function checkAssumptions() {
    function pickAssump(x) {
      // 支持三种输入：Core.run 的外壳（assumptions 在顶层）、内联对象、方案 id
      if (x && Array.isArray(x.assumptions) && x.assumptions.length) return x.assumptions;
      if (x && x.data && Array.isArray(x.data.assumptions && x.data.assumptions.list)) {
        return x.data.assumptions.list;
      }
      // 方案 id：用存档输入重算一次，取它算出来的假设清单（两侧同为存档时也能比对）
      if (typeof x === 'string' && typeof Core.getScenario === 'function') {
        try {
          const sc = Core.getScenario(x);
          if (sc) {
            const rr = Core.run('M1.1', Object.assign({}, sc.inputs || {}));
            if (rr && rr.ok && rr.data && rr.data.assumptions &&
                Array.isArray(rr.data.assumptions.list)) return rr.data.assumptions.list;
          }
        } catch (e) { /* 忽略，按无假设处理 */ }
      }
      return null;
    }
    const aA = pickAssump(inputs.a);
    const bA = pickAssump(inputs.b);
    if (!aA || !bA) {
      // 拿不到假设（比如用 scenario id 传参），跳过但不假装检查过
      assumptionsDiff = { checked: false, reason: '未提供可解析的假设清单' };
      return;
    }
    const mapA = {};
    aA.forEach(function (x) { if (x && x.id) mapA[x.id] = x; });
    const diffs = [];
    bA.forEach(function (x) {
      if (!x || !x.id) return;
      const other = mapA[x.id];
      if (!other) {
        diffs.push({ id: x.id, label: x.label || x.id, a: null, b: x.value, aMissing: true });
        return;
      }
      // 取值规则（数字优先）：
      //   1. value 本身是数字    → 显式设定值，最可信
      //   2. 否则用 resolvedValue → 从路径解析出的实际值
      //   3. 都没有              → 退回比表达式字符串
      function pickVal(o) {
        if (typeof o.value === 'number') return { v: o.value, by: 'value' };
        if (o.resolved === true && typeof o.resolvedValue === 'number') {
          return { v: o.resolvedValue, by: 'resolvedValue' };
        }
        return { v: o.value, by: 'expr' };
      }
      const pa = pickVal(other);
      const pb = pickVal(x);
      const va = pa.v, vb = pb.v;
      const same = (typeof va === 'number' && typeof vb === 'number')
        ? Math.abs(va - vb) < 1e-9
        : String(va) === String(vb);
      if (!same) {
        diffs.push({
          id: x.id, label: x.label || x.id, a: va, b: vb,
          comparedBy: (pa.by === pb.by) ? pa.by : (pa.by + '/' + pb.by),
        });
      }
    });
    assumptionsDiff = {
      checked: true,
      totalA: aA.length,
      totalB: bA.length,
      diffs: diffs,
      consistent: diffs.length === 0,
    };
    if (diffs.length) {
      // 关键假设差异会直接改变成本结论，用 warn
      const KEY = ['euaPrice', 'penaltyRate', 'fuelPrice', 'gwpBasis', 'sfoc'];
      const hasKey = diffs.some(function (d) { return KEY.indexOf(d.id) >= 0; });
      warnings.push({
        level: hasKey ? 'warn' : 'info',
        text: '两侧假设不一致（' + diffs.length + ' 项）：' +
          diffs.map(function (d) {
            return d.label + ' ' + (d.a === null ? '（缺）' : d.a) + ' → ' + d.b;
          }).join('；') +
          (hasKey ? '——关键假设不同，差异不能全部归因于方案本身' : ''),
      });
    }
  })();
    const i = inputs || {};

    if (!CMP) {
      return Core.err('M2.2', 'UPSTREAM_FAILED', '规则库缺 comparison 块');
    }

    /* ---------- 1. 取两方 ---------- */
    const A = resolveSide(i.a, '方案 A');
    if (!A.ok) {
      return Core.err('M2.2', 'BAD_INPUT', A.error, {
        expected: 'a / b 可以是方案 id（M2.1 存的）、模块结果（Core.run 的返回）、或 {inputs,snapshot}',
      });
    }
    const B = resolveSide(i.b, '方案 B');
    if (!B.ok) {
      return Core.err('M2.2', 'BAD_INPUT', B.error, {});
    }

    T.add({
      id: 'in.a', label: '方案 A', value: A.name, unit: null,
      source: A.source === 'scenario' ? 'M2.1 存档 ' + A.id : A.source,
      note: A.id ? ('id=' + A.id) : null,
    });
    T.add({
      id: 'in.b', label: '方案 B', value: B.name, unit: null,
      source: B.source === 'scenario' ? 'M2.1 存档 ' + B.id : B.source,
      note: B.id ? ('id=' + B.id) : null,
    });

    // 同一方案跟自己比
    if (A.id && B.id && A.id === B.id) {
      return Core.err('M2.2', 'BAD_INPUT', 'A 与 B 是同一个方案，无法对比');
    }

    /* ---------- 2. 逐维度比较 ---------- */
    const only = Array.isArray(i.dimensions) && i.dimensions.length ? i.dimensions : null;
    const dims = (CMP.dimensions || []).filter(function (d) {
      return !only || only.indexOf(d.key) >= 0;
    });
    if (!dims.length) {
      return Core.err('M2.2', 'BAD_INPUT', '没有可比对的维度（dimensions 过滤后为空）');
    }

    const rows = dims.map(function (d) { return compareDim(d, A, B); });

    T.add({
      id: 'rows.count', label: '对比维度', value: rows.length, unit: '项',
      formula: only ? '按 dimensions 过滤' : '全量 8 项',
      source: 'engineRules.comparison.dimensions',
    });

    const missingRows = rows.filter(function (r) { return r.missing; });
    if (missingRows.length) {
      warnings.push({
        level: 'warn',
        text: missingRows.length + ' 个维度缺数据：' +
          missingRows.map(function (r) { return r.label; }).join('、') +
          '（快照未含该字段时会发生，用 M2.1 重新存档可补齐）',
      });
    }

    /* ---------- 3. 汇总判定 ---------- */
    const decided = rows.filter(function (r) { return r.winner; });
    const aWins = decided.filter(function (r) { return r.winner === 'A'; }).length;
    const bWins = decided.filter(function (r) { return r.winner === 'B'; }).length;
    const ties = rows.filter(function (r) { return r.level === 'negligible' && !r.missing; }).length;
    const na = rows.filter(function (r) { return r.level === 'na'; }).length;

    let overall, overallNote;
    if (!decided.length) {
      overall = 'tie';
      overallNote = '所有可比维度差异都在噪声范围内，两方案实质等效';
    } else if (aWins && bWins) {
      overall = 'tradeoff';
      overallNote = 'A 方在 ' + aWins + ' 项更优，B 方在 ' + bWins + ' 项更优——' +
        '存在权衡，不判总体优劣，需按船东偏好决定';
    } else if (aWins) {
      overall = 'A';
      overallNote = 'A 方在 ' + aWins + ' 个维度全部更优，无一维度落后';
    } else {
      overall = 'B';
      overallNote = 'B 方在 ' + bWins + ' 个维度全部更优，无一维度落后';
    }

    T.add({
      id: 'verdict', label: '总体判定', value:
        overall === 'A' ? 'A 更优' : overall === 'B' ? 'B 更优'
        : overall === 'tradeoff' ? '权衡' : '等效',
      unit: null,
      formula: 'A 优 ' + aWins + ' 项 / B 优 ' + bWins + ' 项 / 噪声 ' + ties + ' 项',
      source: 'engineRules.comparison.highlightRules',
      note: overallNote,
    });

    if (overall === 'tradeoff') {
      warnings.push({
        level: 'info',
        text: '两方案各有优劣（A 优 ' + aWins + ' 项、B 优 ' + bWins + ' 项），' +
          '引擎不替你选——决策依据是船东的成本承受力与合规紧迫度',
      });
    }

    /* ---------- 4. 预设模式识别 ---------- */
    const preset = detectPreset(A.inputs, B.inputs);
    if (preset) {
      T.add({
        id: 'preset', label: '对比类型', value: preset.label, unit: null,
        formula: preset.vary.length ? '变化输入：' + preset.vary.join('、') : '无变化',
        source: 'engineRules.comparison.presetModes',
        note: preset.watchOut || null,
      });
      if (preset.watchOut) {
        warnings.push({ level: 'info', text: '注意：' + preset.watchOut });
      }
    }

    /* ---------- 5. 输入差异 ---------- */
    const inKeys = ['category', 'size', 'routeId', 'fuel', 'speedKn', 'month', 'year', 'buildYear', 'scenario'];
    const inputDiff = [];
    const eqVal = function (x) {
      if (x && typeof x === 'object') {
        try { return JSON.stringify(x); } catch (e) { return String(x); }
      }
      return x == null ? '' : String(x);
    };
    inKeys.forEach(function (k) {
      const va = A.inputs ? A.inputs[k] : null;
      const vb = B.inputs ? B.inputs[k] : null;
      const empty = (x) => x == null || x === '';
      if (empty(va) && empty(vb)) return;
      if (eqVal(va) !== eqVal(vb)) {
        inputDiff.push({ field: k, a: va, b: vb });
      }
    });
    T.add({
      id: 'inputs.diff', label: '输入差异', value: inputDiff.length, unit: '项',
      formula: inputDiff.length
        ? inputDiff.map(function (x) { return x.field; }).join('、')
        : '输入相同',
      source: '计算',
    });

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M2.2 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      layout: CMP.layout || null,
      a: { id: A.id, name: A.name, source: A.source, inputs: A.inputs, snapshot: A.snapshot },
      b: { id: B.id, name: B.name, source: B.source, inputs: B.inputs, snapshot: B.snapshot },
      rows: rows,
      inputDiff: inputDiff,
      verdict: {
        overall: overall,
        aWins: aWins, bWins: bWins, ties: ties, na: na,
        decided: decided.length,
        note: overallNote,
        label: overall === 'A' ? 'A 更优' : overall === 'B' ? 'B 更优'
             : overall === 'tradeoff' ? '权衡' : '等效',
      },
      preset: preset,
      highlightRules: CMP.highlightRules || null,
      // UI 可直接渲染的表
      formatted: {
        columns: (CMP.layout && CMP.layout.columns) || ['指标', '方案 A', '方案 B', '差异', '更优方'],
        table: rows.map(function (r) {
          return {
            label: r.label,
            a: r.a.display,
            b: r.b.display,
            diff: r.diff ? r.diff.display : '—',
            winner: r.winner || '—',
            level: r.level,
            note: r.note,
          };
        }),
      },
      assumptionsDiff: assumptionsDiff,
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M2] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
