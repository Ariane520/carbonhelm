/**
 * engine/m5d.js —— 模块 5 · M5.4 历史记录
 *
 * 职责：读取、统计、清理计算历史与方案历史。
 *
 * 【只读 + 选择性清理，绝不重新实现存储】
 *   写入由 M1.x / M2.x 负责（Core.saveScenario / Core.pushHistory），
 *   本模块只读与清理。如果这里再写一套存储，就会出现「两处格式不一致」——
 *   这正是本项目已经栽过六次的同类病（同一语义量两个口径）。
 *
 * 【清理默认不动手】
 *   `clear` 必须显式传 action 且 confirm: true，否则一律只返回「将删除什么」。
 *   用户的历史是资产，不是垃圾：一次误清就找不回来（localStorage 无回收站）。
 *   所以设计成「先看、再确认、才删」，并且保留最近 N 条的能力。
 *
 * 【存储不可用要能工作】
 *   Core 有内存降级（无 localStorage 时用 memory 对象）。本模块不假设一定可用，
 *   而是把实际后端如实报出来——让用户知道「关掉页面就没了」。
 */
(function () {
  'use strict';

  const SC = (DATA.engineRules || {}).scenario || {};
  const STORAGE_RULE = SC.storageRule || {};

  const R = (v, d) => {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return null;
    const f = Math.pow(10, d == null ? 2 : d);
    return Math.round(v * f) / f;
  };

  /* ============================================================
   * 时间工具
   * ============================================================ */
  function parseTime(s) {
    if (!s) return null;
    const t = new Date(s).getTime();
    return isFinite(t) ? t : null;
  }

  function daysSince(iso, nowMs) {
    const t = parseTime(iso);
    if (t == null) return null;
    return Math.floor((nowMs - t) / 86400000);
  }

  /* ============================================================
   * 方案摘要：只留 UI 需要的字段，不把大对象整包吐出去
   * ============================================================ */
  function summarizeScenario(x) {
    const snap = x.resultSnapshot || {};
    const inp = x.inputs || {};
    return {
      id: x.id,
      name: x.name || null,
      createdAt: x.createdAt || null,
      ageDays: null,               // 稍后填
      baseScenarioId: x.baseScenarioId || null,
      tags: Array.isArray(x.tags) ? x.tags.slice() : [],
      note: x.note || null,
      // 输入摘要（供列表展示，不必展开全部）
      brief: {
        category: inp.category || null,
        size: inp.size != null ? inp.size : null,
        routeId: inp.routeId || null,
        fuel: inp.fuel || null,
        speedKn: inp.speedKn != null ? inp.speedKn : null,
        month: inp.month != null ? inp.month : null,
        year: inp.year != null ? inp.year : null,
      },
      // 结果快照（有就带上，没有也不重算——对比以输入为准）
      snapshot: {
        etsCostEur: snap.etsCostEur != null ? snap.etsCostEur : null,
        fuelEuPenaltyEur: snap.fuelEuPenaltyEur != null ? snap.fuelEuPenaltyEur : null,
        ciiRating: snap.ciiRating != null ? snap.ciiRating : null,
        totalCostEur: snap.totalCostEur != null ? snap.totalCostEur : null,
      },
      hasOverrides: !!(x.overrides && Object.keys(x.overrides).length),
      overrideCount: x.overrides ? Object.keys(x.overrides).length : 0,
    };
  }

  function summarizeHistory(x) {
    return {
      id: x.id,
      at: x.at || null,
      module: x.module || null,
      label: x.label || '',
      hasSummary: !!x.summary,
      summaryKeys: x.summary ? Object.keys(x.summary) : [],
    };
  }

  /* ============================================================
   * M5.4 历史记录
   * ============================================================ */
  Core.implement('M5.4', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    const action = i.action || 'list';          // list | stats | clear
    const nowMs = i.nowMs != null ? Number(i.nowMs) : Date.now();
    const limit = i.limit != null ? Math.max(1, Number(i.limit)) : null;

    if (['list', 'stats', 'clear'].indexOf(action) < 0) {
      return Core.err('M5.4', 'BAD_INPUT',
        'action 只能是 list / stats / clear，收到：' + action);
    }

    /* ---------- 1. 读原始数据 ---------- */
    let rawScenarios = [], rawHistory = [];
    try {
      rawScenarios = (typeof Core.listScenarios === 'function') ? Core.listScenarios() : [];
    } catch (e) {
      warnings.push({ level: 'warn', text: '读取方案失败：' + e.message });
    }
    try {
      rawHistory = (typeof Core.listHistory === 'function') ? Core.listHistory() : [];
    } catch (e) {
      warnings.push({ level: 'warn', text: '读取历史失败：' + e.message });
    }
    if (!Array.isArray(rawScenarios)) rawScenarios = [];
    if (!Array.isArray(rawHistory)) rawHistory = [];

    // 存储后端如实报告
    let backend = 'unknown';
    try {
      backend = (typeof Core.storageAvailable === 'function' && Core.storageAvailable())
        ? 'localStorage' : 'memory';
    } catch (e) { backend = 'unknown'; }

    T.add({
      id: 'store.backend', label: '存储后端', value: backend, unit: null,
      note: backend === 'memory' ? '当前无 localStorage，关掉页面数据即丢失' : null,
      source: 'Core.storageAvailable()',
    });
    if (backend === 'memory') {
      warnings.push({
        level: 'warn',
        text: '当前是内存存储（无 localStorage），关闭页面后方案与历史都会丢失',
      });
    }
    T.add({
      id: 'store.count', label: '存量',
      value: rawScenarios.length + ' 方案 / ' + rawHistory.length + ' 条历史', unit: null,
      formula: '方案上限 ' + (STORAGE_RULE.maxScenarios || '—') +
        ' 个，历史上限 100 条',
      source: 'Core.listScenarios() / Core.listHistory()',
    });

    /* ---------- 2. 整理 ---------- */
    const scenarios = rawScenarios.map(function (x) {
      const s = summarizeScenario(x);
      s.ageDays = daysSince(s.createdAt, nowMs);
      return s;
    });

    const history = rawHistory.map(function (x) {
      const h = summarizeHistory(x);
      h.ageDays = daysSince(h.at, nowMs);
      return h;
    });

    /* ---------- 3. 统计 ---------- */
    const stats = {
      scenarios: {
        total: scenarios.length,
        max: STORAGE_RULE.maxScenarios || null,
        usedPct: STORAGE_RULE.maxScenarios
          ? R(scenarios.length / STORAGE_RULE.maxScenarios * 100, 1) : null,
        withSnapshot: scenarios.filter(function (x) {
          return x.snapshot.totalCostEur != null;
        }).length,
        withOverrides: scenarios.filter(function (x) { return x.hasOverrides; }).length,
        tagged: scenarios.filter(function (x) { return x.tags.length > 0; }).length,
        oldestDays: null,
        newestDays: null,
        byYear: {},
      },
      history: {
        total: history.length,
        max: 100,
        usedPct: R(history.length / 100 * 100, 1),
        byModule: {},
        lastAt: history.length ? history[0].at : null,
      },
    };

    const aged = scenarios.filter(function (x) { return x.ageDays != null; });
    if (aged.length) {
      stats.scenarios.oldestDays = Math.max.apply(null, aged.map(function (x) { return x.ageDays; }));
      stats.scenarios.newestDays = Math.min.apply(null, aged.map(function (x) { return x.ageDays; }));
    }

    scenarios.forEach(function (x) {
      const y = x.brief.year != null ? String(x.brief.year) : '未标注';
      stats.scenarios.byYear[y] = (stats.scenarios.byYear[y] || 0) + 1;
    });
    history.forEach(function (x) {
      const m = x.module || '未知';
      stats.history.byModule[m] = (stats.history.byModule[m] || 0) + 1;
    });

    T.add({
      id: 'stat.scenarios', label: '方案统计',
      value: stats.scenarios.total + ' 个', unit: null,
      formula: '有快照 ' + stats.scenarios.withSnapshot +
        '，有覆盖 ' + stats.scenarios.withOverrides +
        '，有标签 ' + stats.scenarios.tagged,
      source: '统计',
    });
    T.add({
      id: 'stat.history', label: '历史统计',
      value: stats.history.total + ' 条', unit: null,
      formula: Object.keys(stats.history.byModule).map(function (k) {
        return k + ' ' + stats.history.byModule[k];
      }).join('，') || '（空）',
      source: '统计',
    });

    /* ---------- 4. 容量与告警 ---------- */
    const capWarn = [];
    if (stats.scenarios.max && stats.scenarios.total >= stats.scenarios.max) {
      capWarn.push({ level: 'warn', text: '方案已达上限 ' + stats.scenarios.max + ' 个，无法再新建' });
    } else if (stats.scenarios.max && stats.scenarios.usedPct >= 80) {
      capWarn.push({
        level: 'info',
        text: '方案已用 ' + stats.scenarios.usedPct + '%（' +
          stats.scenarios.total + '/' + stats.scenarios.max + '）',
      });
    }
    if (stats.history.total >= 100) {
      capWarn.push({ level: 'info', text: '历史已达 100 条上限，新记录会顶掉最旧的' });
    }
    Array.prototype.push.apply(warnings, capWarn);

    /* ---------- 5. 清理：默认只预告，不动手 ---------- */
    let clearPlan = null, clearResult = null;

    if (action === 'clear') {
      // 计算「会删什么」
      const rules = {
        scenarios: i.clearScenarios === true,
        history: i.clearHistory === true,
        keepLatest: i.keepLatest != null ? Math.max(0, Number(i.keepLatest)) : 0,
        olderThanDays: i.olderThanDays != null ? Math.max(0, Number(i.olderThanDays)) : null,
      };

      // 按条件筛
      let delScen = [];
      if (rules.scenarios) {
        delScen = scenarios.filter(function (x) {
          if (rules.olderThanDays != null && x.ageDays != null && x.ageDays < rules.olderThanDays) {
            return false;
          }
          return true;
        });
        // 保留最近 N 个
        if (rules.keepLatest > 0) {
          const sorted = delScen.slice().sort(function (a, b) {
            const ta = parseTime(a.createdAt) || 0;
            const tb = parseTime(b.createdAt) || 0;
            return tb - ta;
          });
          const keepIds = {};
          sorted.slice(0, rules.keepLatest).forEach(function (x) { keepIds[x.id] = true; });
          delScen = delScen.filter(function (x) { return !keepIds[x.id]; });
        }
      }

      let delHist = [];
      if (rules.history) {
        delHist = history.filter(function (x) {
          if (rules.olderThanDays != null && x.ageDays != null && x.ageDays < rules.olderThanDays) {
            return false;
          }
          return true;
        });
        if (rules.keepLatest > 0) {
          delHist = delHist.slice(rules.keepLatest);
        }
      }

      clearPlan = {
        scenarios: delScen.length,
        history: delHist.length,
        keepLatest: rules.keepLatest,
        olderThanDays: rules.olderThanDays,
        scenarioIds: delScen.map(function (x) { return x.id; }),
        scenarioNames: delScen.map(function (x) { return x.name || x.id; }),
      };

      if (!rules.scenarios && !rules.history) {
        return Core.err('M5.4', 'BAD_INPUT',
          'action=clear 但没有指定删什么（clearScenarios / clearHistory 都为 false）');
      }
      if (!i.confirm) {
        // 没确认 → 只预告，不删
        warnings.push({
          level: 'info',
          text: '清理预告：将删除 ' + clearPlan.scenarios + ' 个方案、' +
            clearPlan.history + ' 条历史。加上 confirm: true 才真正执行',
        });
        clearResult = { executed: false, plan: clearPlan };
      } else {
        let removedScen = 0, removedHist = 0;
        delScen.forEach(function (x) {
          try { Core.removeScenario(x.id); removedScen++; } catch (e) { /* 单条失败不影响其它 */ }
        });
        if (rules.history) {
          if (delHist.length === history.length && rules.keepLatest === 0 &&
              rules.olderThanDays == null) {
            // 全清，直接用 clearHistory
            try { Core.clearHistory(); removedHist = delHist.length; } catch (e) { /* ignore */ }
          } else {
            // 部分删：Core 没有单条删历史的 API，只能整表重写
            const keepIds = {};
            delHist.forEach(function (x) { keepIds[x.id] = true; });
            const remain = rawHistory.filter(function (x) { return !keepIds[x.id]; });
            try {
              // 通过 writeStore 间接重写（Core 未暴露，此处用 saveScenario 的同类能力）
              if (typeof Core.writeStore === 'function') {
                Core.writeStore('history', remain);
                removedHist = delHist.length;
              } else {
                warnings.push({
                  level: 'warn',
                  text: 'Core 未暴露 writeStore，无法按条件删历史，已跳过（可用 clearHistory 全清）',
                });
              }
            } catch (e) {
              warnings.push({ level: 'warn', text: '删历史失败：' + e.message });
            }
          }
        }
        clearResult = {
          executed: true,
          removedScenarios: removedScen,
          removedHistory: removedHist,
          plan: clearPlan,
        };
        T.add({
          id: 'clear.done', label: '清理结果',
          value: removedScen + ' 方案 / ' + removedHist + ' 历史', unit: null,
          formula: '按条件删除，保留最近 ' + (rules.keepLatest || 0) + ' 条',
          source: '执行',
        });
      }
    }

    /* ---------- 6. 排序与截断 ---------- */
    // 方案按创建时间倒序（最新的在前），便于 UI 直接渲染
    scenarios.sort(function (a, b) {
      const ta = parseTime(a.createdAt) || 0;
      const tb = parseTime(b.createdAt) || 0;
      return tb - ta;
    });
    history.sort(function (a, b) {
      const ta = parseTime(a.at) || 0;
      const tb = parseTime(b.at) || 0;
      return tb - ta;
    });

    const scenOut = limit ? scenarios.slice(0, limit) : scenarios;
    const histOut = limit ? history.slice(0, limit) : history;

    /* ---------- 7. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M5.4 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 8. 返回 ---------- */
    const dataGaps = [
      'Core 未暴露单条删除历史的 API，按条件删历史需借助 writeStore（可能不可用）',
      'localStorage 有配额上限（通常 5—10 MB），方案存的 inputs 很小但仍需留意',
      '本模块不负责写入，方案与历史的写入由 M1.x / M2.x 调用 Core.saveScenario / pushHistory 完成',
    ];

    return {
      action: action,
      asOf: new Date(nowMs).toISOString(),
      storage: {
        backend: backend,
        maxScenarios: STORAGE_RULE.maxScenarios || null,
        maxHistory: 100,
        keyPrefix: STORAGE_RULE.keyPrefix || null,
        exportFormat: STORAGE_RULE.exportFormat || null,
      },
      scenarios: scenOut,
      history: histOut,
      stats: stats,
      clearPlan: clearPlan,
      clearResult: clearResult,
      dataGaps: dataGaps,
      formatted: {
        scenarioColumns: ['名称', '创建', '船型', '吨位', '航线', '燃料', '总成本', 'CII'],
        scenarioRows: scenOut.map(function (x) {
          return {
            id: x.id,
            name: x.name || '（未命名）',
            createdAt: x.createdAt ? String(x.createdAt).slice(0, 10) : '—',
            ageDays: x.ageDays,
            category: x.brief.category,
            size: x.brief.size,
            routeId: x.brief.routeId,
            fuel: x.brief.fuel,
            totalCostEur: x.snapshot.totalCostEur,
            ciiRating: x.snapshot.ciiRating,
            tags: x.tags,
          };
        }),
        historyColumns: ['时间', '模块', '说明'],
        historyRows: histOut.map(function (x) {
          return {
            id: x.id,
            at: x.at ? String(x.at).slice(0, 19).replace('T', ' ') : '—',
            module: x.module,
            label: x.label,
            ageDays: x.ageDays,
          };
        }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M5] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
