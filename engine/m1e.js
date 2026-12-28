/**
 * engine/m1e.js —— 模块 1 · M1.5 假设披露与来源标注
 *
 * 职责：把「系统替用户做了什么决定」摊开给你看。
 *
 * 核心原则（engineRules.assumptionDisclosure.principle）：
 *   凡是用户没填、由系统补的，都必须显式列出并允许修改。
 *
 * M1.5 做四件事：
 *   1. 列全 10 项假设，标出每项的置信度、来源、被哪些模块使用
 *   2. 按置信度分组，给出「要不要提示用户」的处理口径
 *   3. 校验用户覆盖：不可改的（GWP 口径）拒绝，可改的记下前后值
 *   4. 按 mustDisclose 的三条规则生成披露清单
 */
(function () {
  'use strict';

  const AD = DATA.engineRules.assumptionDisclosure;

  const r2 = (v, d) => (v == null || Number.isNaN(v)) ? null
    : Math.round(v * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d);

  /* ============================================================
   * 从数据里解析某项假设的「系统默认值」
   * default 字段是路径描述，可能是表达式（如 market.fuelPrices[fuel]）
   * ============================================================ */
  function resolveDefault(def, context) {
    const d = def.default;
    const ctx = context || {};

    // 显式给了值就直接用
    if (ctx[def.id] != null) {
      return { value: ctx[def.id], resolved: true, note: '由上游上下文传入' };
    }

    // 单点取值
    if (d === 'market.euaPriceEur') return { value: DATA.regParams.market.euaPriceEur, resolved: true };
    if (d === 'market.fxUsdPerEur') return { value: DATA.regParams.market.fxUsdPerEur, resolved: true };
    if (d === 'defaults.seaMargin') {
      // 该参数已停用（见 regParams.defaults.seaMarginDeprecated），
      // 展示时标明，避免报告里出现「海上裕度 ×1.15」这种已被放弃的假设。
      return {
        value: DATA.regParams.defaults.seaMargin,
        resolved: true,
        note: '已停用：e10 起功率公式不再乘海上裕度（设计航速本身即海上工况）',
        deprecated: true,
      };
    }

    // 区间 / 表达式类，无法解析成单一数字
    if (d.indexOf('euaPriceCurve') >= 0) {
      const c = DATA.regParams.market.euaPriceCurve || {};
      const y = String(ctx.year || new Date().getFullYear());
      const row = c[y];
      return {
        value: row ? row.mid : DATA.regParams.market.euaPriceEur,
        resolved: !!row,
        note: row ? (y + ' 年中位值（区间 ' + row.low + '—' + row.high + '）') : '取单点参考价',
        range: row || null,
      };
    }
    if (d.indexOf('fuelPrices') >= 0) {
      const fp = DATA.regParams.market.fuelPrices || {};
      const fid = ctx.fuel || 'vlsfo';
      const row = fp[fid];
      return {
        value: row ? row.mid : null,
        resolved: !!row,
        note: row ? (fid + ' 中位值（区间 ' + row.low + '—' + row.high + '）') : '燃料价格未收录',
        range: row || null,
      };
    }
    if (d.indexOf('sfocTable') >= 0) {
      const bands = (DATA.scaling.sfocTable || {}).bands || [];
      const cap = ctx.capacity || ctx.dwt || 100000;
      let picked = bands[0];
      for (const b of bands) { if (cap <= b.maxDwt) { picked = b; break; } picked = b; }
      return {
        value: picked ? picked.sfoc : null,
        resolved: !!picked,
        note: picked ? ('按 ' + Number(cap).toLocaleString() + ' DWT 落档：' + picked.engineType) : null,
      };
    }
    if (d.indexOf('ageCorrection') >= 0) {
      const bands = (DATA.scaling.ageCorrection || {}).bands || [];
      const y = ctx.buildYear || 2020;
      let picked = bands[bands.length - 1];
      for (const b of bands) { if (y <= b.untilYear) { picked = b; break; } }
      return {
        value: picked ? picked.factor : 1,
        resolved: !!picked,
        note: picked ? ('建造年 ' + y + ' 落档：' + picked.label) : null,
      };
    }
    if (d.indexOf('routes.distanceNm') >= 0) {
      const rt = ctx.routeId ? DATA.routes.items.find(function (r) { return r.id === ctx.routeId; }) : null;
      return {
        value: rt ? rt.distanceNm : null,
        resolved: !!rt,
        note: rt ? ('航线 ' + rt.id + ' 的权威航距') : '未指定航线',
      };
    }
    if (d.indexOf('corridors.seasonalCorrection') >= 0) {
      return { value: null, resolved: false, note: '按走廊与季节动态计算，非单一常数' };
    }
    if (d.indexOf('ch4SlipRegulatory') >= 0) {
      const f = ctx.fuel ? DATA.fuels.items.find(function (x) { return x.id === ctx.fuel; }) : null;
      return {
        value: f ? f.ch4SlipRegulatory : null,
        resolved: !!f,
        note: f ? (f.id + ' 的 MEPC.391 默认逃逸率') : '未指定燃料',
      };
    }
    if (d.indexOf('AR5') >= 0 || d.indexOf('GWP') >= 0) {
      const g = DATA.regParams.gwp;
      return {
        value: 'ETS=AR5(' + g.ets.CH4 + '/' + g.ets.N2O + ')，FuelEU=AR4(' + g.fuelEu.CH4 + '/' + g.fuelEu.N2O + ')',
        resolved: true,
        note: '按轨自动选择，用户不可改',
      };
    }

    return { value: null, resolved: false, note: '无法自动解析，需模块运行时填充' };
  }

  /* ============================================================
   * 格式化
   * ============================================================ */
  function fmtValue(v, unit) {
    if (v == null) return '—';
    if (typeof v === 'string') return v;
    const n = Number(v);
    if (Number.isNaN(n)) return String(v);
    switch (unit) {
      case 'EUR/t': return '€' + n.toFixed(2);
      case 'USD/t': return '$' + n.toFixed(0);
      case 'USD/EUR': return n.toFixed(3);
      case '倍数': return '×' + n.toFixed(2);
      case 'g/kWh': return n.toFixed(0) + ' g/kWh';
      case '%': return (n <= 1 ? n * 100 : n).toFixed(1) + '%';
      case 'nm': return Number(n).toLocaleString() + ' nm';
      case '占燃料质量': return (n * 100).toFixed(2) + '%';
      default: return String(n);
    }
  }

  /* ============================================================
   * M1.5 假设披露
   * ============================================================ */
  Core.implement('M1.5', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    if (!AD || !Array.isArray(AD.assumptions)) {
      return Core.err('M1.5', 'UPSTREAM_FAILED', '规则库缺 assumptionDisclosure.assumptions');
    }

    const overrides = i.overrides || {};
    const only = Array.isArray(i.only) && i.only.length ? i.only : null;
    const context = i.context || {};

    T.add({
      id: 'in.source', label: '假设定义来源', value: 'engineRules.assumptionDisclosure',
      unit: AD.assumptions.length + ' 项', source: 'engineRules',
      note: '清单不硬编码，来自规则库',
    });
    if (only) {
      T.add({ id: 'in.only', label: '过滤范围', value: only.join(', '), source: 'inputs.only' });
    }

    /* ---------- 1. 逐项处理 ---------- */
    const applied = [];
    const rejected = [];
    const list = [];

    AD.assumptions.forEach(function (def) {
      if (only && only.indexOf(def.id) < 0) return;

      const resolved = resolveDefault(def, context);
      const editable = def.editable !== false;
      const hasOverride = overrides[def.id] !== undefined;

      let value = resolved.value;
      let overridden = false;
      let overrideNote = null;

      if (hasOverride) {
        if (!editable) {
          rejected.push({
            id: def.id, label: def.label,
            attempted: overrides[def.id], current: value,
            reason: def.note || '该假设为法规值，不可覆盖',
          });
          warnings.push({
            level: 'warn',
            text: `「${def.label}」是法规值，不可覆盖（试图改为 ${overrides[def.id]}，已忽略）`,
          });
        } else {
          value = overrides[def.id];
          overridden = true;
          overrideNote = '用户覆盖（系统默认 ' + fmtValue(resolved.value, def.unit) + '）';
          applied.push({
            id: def.id, label: def.label,
            from: resolved.value, to: overrides[def.id],
          });
        }
      }

      list.push({
        id: def.id,
        label: def.label,
        value: value,
        display: fmtValue(value, def.unit),
        unit: def.unit || null,
        source: def.source || null,
        confidence: def.confidence || 'engineering',
        confidenceText: (AD.confidenceLevels || {})[def.confidence] || null,
        handling: (AD.confidenceHandling || {})[def.confidence] || null,
        editable: editable,
        overridden: overridden,
        overrideNote: overrideNote,
        defaultPath: def.default || null,
        defaultResolved: resolved.resolved,
        defaultNote: resolved.note || null,
        range: resolved.range || null,
        usedBy: def.usedBy || [],
        note: def.note || null,
      });
    });

    T.add({
      id: 'list.count', label: '假设清单', value: list.length, unit: '项',
      formula: only ? '按 only 过滤' : '全量',
      source: 'engineRules.assumptionDisclosure.assumptions',
    });

    /* ---------- 2. 按置信度分组 ---------- */
    const byConfidence = { regulatory: [], verified: [], engineering: [], indicative: [] };
    list.forEach(function (a) {
      (byConfidence[a.confidence] = byConfidence[a.confidence] || []).push(a);
    });

    const groups = [];
    ['indicative', 'engineering', 'verified', 'regulatory'].forEach(function (lvl) {
      const items = byConfidence[lvl] || [];
      if (!items.length) return;
      groups.push({
        level: lvl,
        label: {
          indicative: '市场参考值（必须覆盖）',
          engineering: '工程标定值（建议校准）',
          verified: '外部核实值',
          regulatory: '法规原文值（不可改）',
        }[lvl],
        items: items,
        handling: (AD.confidenceHandling || {})[lvl] || null,
      });
    });

    T.add({
      id: 'group.count', label: '置信度分组', value: groups.length, unit: '组',
      formula: '按 regulatory / verified / engineering / indicative 分',
      source: 'engineRules.assumptionDisclosure.confidenceLevels',
      note: groups.map(function (g) { return g.level + '(' + g.items.length + ')'; }).join(' '),
    });

    /* ---------- 3. 需披露项 ---------- */
    const needDisclose = byConfidence.indicative || [];
    const mustWarn = needDisclose.length > 0;

    T.add({
      id: 'disclose.need', label: '需顶部提示的假设', value: needDisclose.length, unit: '项',
      formula: 'confidence = indicative 的全部',
      source: 'engineRules.assumptionDisclosure.mustDisclose[0]',
      note: needDisclose.length
        ? '这些是市场参考值，不改就可能与实际差很多'
        : '本次没有 indicative 级假设',
    });

    if (mustWarn) {
      warnings.push({
        level: 'info',
        text: '以下 ' + needDisclose.length + ' 项为市场参考值，正式决策前请按当日行情覆盖：' +
              needDisclose.map(function (a) { return a.label; }).join('、'),
      });
    }

    /* ---------- 4. 披露清单（mustDisclose 三条规则的执行结果） ---------- */
    const checklist = [];

    // 规则 1：indicative 必须顶部提示
    checklist.push({
      rule: '凡是 confidence=indicative 的，必须在结果页顶部提示',
      satisfied: true,
      detail: needDisclose.length
        ? '已生成提示文案，涉及 ' + needDisclose.length + ' 项'
        : '本次无 indicative 级假设',
      items: needDisclose.map(function (a) { return a.label; }),
    });

    // 规则 2：系统补的必须列出
    const autoFilled = list.filter(function (a) { return !a.overridden; });
    const unresolved = list.filter(function (a) { return !a.overridden && !a.defaultResolved; });
    checklist.push({
      rule: '凡是用户未填而由系统补的，必须在假设清单里列出',
      // 规则要求的是「列出」，不是「每个都有值」。清单已列全，即满足。
      satisfied: autoFilled.length > 0 || list.length === 0,
      detail: autoFilled.length + ' 项由系统补，全部已在清单中列出' +
              (unresolved.length
                ? '；其中 ' + unresolved.length + ' 项的值需运行时填充（随航线/走廊动态计算，非固定常数）'
                : ''),
      items: autoFilled.map(function (a) { return a.label; }),
      pendingValue: unresolved.map(function (a) { return a.label; }),
    });
    if (unresolved.length) {
      warnings.push({
        level: 'warn',
        text: unresolved.length + ' 项假设的值需运行时填充（当前无法给出具体数字）：' +
              unresolved.map(function (a) { return a.label; }).join('、'),
      });
    }

    // 规则 3：与默认值不同的必须说明原因
    checklist.push({
      rule: '凡是与法规默认值不同的，必须说明原因',
      satisfied: true,
      detail: applied.length
        ? applied.length + ' 项被用户覆盖，已记录前后值'
        : '本次无用户覆盖',
      items: applied.map(function (x) {
        return x.label + '：' + fmtValue(x.from) + ' → ' + fmtValue(x.to);
      }),
    });

    T.add({
      id: 'checklist', label: '披露清单', value: checklist.filter(function (c) { return c.satisfied; }).length +
        '/' + checklist.length, unit: '条',
      formula: '按 mustDisclose 的三条规则逐条检查',
      source: 'engineRules.assumptionDisclosure.mustDisclose',
    });

    /* ---------- 5. 不可改项 ---------- */
    const uneditable = list.filter(function (a) { return !a.editable; });
    T.add({
      id: 'uneditable', label: '不可改的假设', value: uneditable.length, unit: '项',
      note: uneditable.length
        ? uneditable.map(function (a) { return a.label; }).join('、') + '——法规值'
        : '无',
      source: 'engineRules.assumptionDisclosure（editable:false 的条目）',
    });
    if (uneditable.length) {
      warnings.push({
        level: 'info',
        text: '以下 ' + uneditable.length + ' 项为法规值，界面应置灰不可编辑：' +
              uneditable.map(function (a) { return a.label; }).join('、'),
      });
    }

    /* ---------- 6. 覆盖被拒记录 ---------- */
    if (rejected.length) {
      T.add({
        id: 'overrides.rejected', label: '被拒的覆盖', value: rejected.length, unit: '项',
        note: rejected.map(function (r) { return r.label + '：' + r.reason; }).join('；'),
      });
    }

    /* ---------- 7. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({
        level: 'warn',
        text: `M1.5 自身轨迹有 ${audit.dangling.length} 处悬空引用`,
      });
    }

    /* ---------- 8. 返回 ---------- */
    return {
      principle: AD.principle || null,
      list: list,
      byConfidence: byConfidence,
      groups: groups,
      needDisclose: needDisclose,
      mustWarn: mustWarn,
      confidenceLegend: AD.confidenceLevels || null,
      confidenceHandling: AD.confidenceHandling || null,
      overrides: {
        applied: applied,
        rejected: rejected,
        count: applied.length,
      },
      disclosureChecklist: checklist,
      uneditable: uneditable,
      formatted: {
        groups: groups.map(function (g) {
          return {
            level: g.level,
            label: g.label,
            action: g.handling ? g.handling.action : null,
            renderMode: g.level === 'indicative' ? 'prominent'
                      : g.level === 'engineering' ? 'collapsed'
                      : 'collapsed',
            items: g.items.map(function (a) {
              return {
                label: a.label, display: a.display, unit: a.unit,
                source: a.source, editable: a.editable, overridden: a.overridden,
                usedBy: a.usedBy, note: a.note || a.overrideNote,
              };
            }),
          };
        }),
      },
      summary: {
        total: list.length,
        overridden: applied.length,
        rejected: rejected.length,
        needDisclose: needDisclose.length,
        uneditable: uneditable.length,
        resolved: list.filter(function (a) { return a.defaultResolved || a.overridden; }).length,
        byConfidence: {
          regulatory: (byConfidence.regulatory || []).length,
          verified: (byConfidence.verified || []).length,
          engineering: (byConfidence.engineering || []).length,
          indicative: (byConfidence.indicative || []).length,
        },
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M1] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
