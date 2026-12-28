/**
 * engine/core.js —— 三轨计算引擎核心框架
 *
 * 定位：所有 UI 模块的统一底座。它不做业务计算，只负责四件事：
 *   1. 模块注册与调度（M1—M5 共 17 个子功能，统一入口）
 *   2. 结果契约（所有模块返回同一种结构，UI 只需写一套渲染）
 *   3. 轨迹贯穿（每个数字带推导链，UI 可逐层展开）
 *   4. 状态与假设（方案存档、假设披露、历史记录）
 *
 * 依赖：DATA（含 engineRules）、Calc、API、Performance、Store
 *
 * 设计原则：
 *   · 未实现的模块不隐藏，返回 status='not-implemented'，UI 可据此灰显
 *   · 任何模块都能被单独调用，也能被其他模块内部调用（组合复用）
 *   · 失败不抛异常，统一返回 { ok:false, code, message, detail }
 */
const Core = (function () {
  'use strict';

  const VERSION = '1.0.0';
  const RULES = () => DATA.engineRules;

  /* ============================================================
   * 一、结果契约
   * ============================================================ */

  /**
   * 成功返回。所有模块的 data 由各自定义，但外壳恒定。
   */
  function okResult(id, data, opt) {
    const o = opt || {};
    return {
      ok: true,
      id,
      module: o.module != null ? o.module : moduleOf(id),
      status: 'ok',
      data: data || {},
      trace: o.trace || [],
      assumptions: o.assumptions || [],
      warnings: o.warnings || [],
      meta: {
        version: VERSION,
        computedAt: new Date().toISOString(),
        durationMs: o.durationMs != null ? o.durationMs : null,
        dataVersion: (DATA.regParams.meta || {}).dataVersion || null,
      },
    };
  }

  /**
   * 失败返回。code 用固定枚举，便于 UI 分类处理。
   * 常用 code：BAD_INPUT / NOT_FOUND / NOT_IMPLEMENTED / UPSTREAM_FAILED / INTERNAL
   */
  function errResult(id, code, message, detail) {
    return {
      ok: false,
      id,
      module: moduleOf(id),
      status: code === 'NOT_IMPLEMENTED' ? 'not-implemented' : 'error',
      code,
      message,
      detail: detail || null,
      trace: [],
      assumptions: [],
      warnings: [],
      meta: { version: VERSION, computedAt: new Date().toISOString() },
    };
  }

  function moduleOf(id) {
    if (typeof id !== 'string') return null;
    const m = /^M(\d)/.exec(id);
    return m ? Number(m[1]) : null;
  }

  /* ============================================================
   * 二、轨迹
   * ============================================================ */

  /**
   * 轨迹节点。UI 点开任一数字时，用 id 找到该节点并展示 formula + inputs。
   * @param {object} n { id, label, value, unit, formula, inputs, source, note }
   */
  function traceNode(n) {
    if (!n || !n.id) return null;
    return {
      id: n.id,
      label: n.label || n.id,
      value: n.value != null ? n.value : null,
      unit: n.unit || null,
      formula: n.formula || null,
      inputs: n.inputs || [],
      source: n.source || null,
      note: n.note || null,
    };
  }

  /** 轨迹收集器：模块内按顺序 push，最后一次性返回 */
  function traceCollector() {
    const nodes = [];
    return {
      add(n) { const t = traceNode(n); if (t) nodes.push(t); return t; },
      all() { return nodes; },
      get(id) { return nodes.find(x => x.id === id) || null; },
      /**
       * 校验两件事：
       *   1. inputs 引用的 id 必须存在（悬空引用）
       *   2. 每个节点都该有 source——监察系统靠它追溯数据来源
       *
       * 第 2 条以前靠人工数，漏写的永远发现不了；
       * 现在由 collector 自己报，模块调 audit() 即可看到。
       */
      audit() {
        const ids = new Set(nodes.map(x => x.id));
        const dangling = [];
        const unsourced = [];
        nodes.forEach(x => {
          (x.inputs || []).forEach(i => {
            if (!ids.has(i)) dangling.push({ node: x.id, missing: i });
          });
          if (!x.source) unsourced.push(x.id);
        });
        return {
          total: nodes.length,
          dangling,
          unsourced,
          sourcedPct: nodes.length
            ? Math.round((nodes.length - unsourced.length) / nodes.length * 1000) / 10
            : 100,
        };
      },
    };
  }

  /* ============================================================
   * 三、假设
   * ============================================================ */

  /**
   * 把假设里的引用路径解析成实际数值。
   *
   * 'market.euaPriceEur'            → 81          （纯路径，指向数字）
   * 'market.fuelPrices[fuel]'       → null        （带参数，无法静态解析）
   * 'scaling.sfocTable（按机型代际）' → null        （带说明文字）
   * '按轨自动（ETS=AR5 / FuelEU=AR4）' → null       （纯描述）
   *
   * 解析不出就返回 null 并说明原因——不猜、不编。
   */
  function resolveAssumptionValue(expr) {
    if (expr == null) return { ok: false, value: null, note: '无默认值' };
    if (typeof expr === 'number') return { ok: true, value: expr, note: null };
    const str = String(expr);
    // 只有「纯点分路径」才尝试取数；带 [ ] 或空格/中文的一律不解析
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(str)) {
      return {
        ok: false, value: null,
        note: '这是说明性表达式，不是可直接取数的路径：' + str,
      };
    }
    // 假设路径的基准不统一：market / defaults 在 regParams 下，
    // scaling / routes / fuels / corridors 在 DATA 顶层。
    // 依次尝试，取第一个命中且是数值的；都失败时报出试过的路径。
    const seg = str.split('.');
    const BASES = [
      { name: 'regParams', obj: DATA.regParams },
      { name: 'DATA', obj: DATA },
    ];
    const tried = [];
    for (let b = 0; b < BASES.length; b++) {
      const base = BASES[b];
      if (!base.obj) continue;
      let cur = base.obj;
      let okPath = true;
      for (let k = 0; k < seg.length; k++) {
        if (cur == null || typeof cur !== 'object') { okPath = false; break; }
        cur = cur[seg[k]];
      }
      tried.push(base.name + '.' + str);
      if (okPath && typeof cur === 'number' && isFinite(cur)) {
        return { ok: true, value: cur, note: base.name + '.' + str };
      }
    }
    return {
      ok: false, value: null,
      note: '不是可直接取数的路径（试过 ' + tried.join(' / ') + '）',
    };
  }

  /**
   * 取本次计算用到的假设清单，允许用户覆盖。
   * @param {object} overrides { assumptionId: value }
   * @param {string[]} only 只取这些 id（不传则全取）
   */
  function assumptions(overrides, only) {
    const defs = (RULES().assumptionDisclosure || {}).assumptions || [];
    const ov = overrides || {};
    const list = defs
      .filter(a => !only || only.indexOf(a.id) >= 0)
      .map(a => {
        const used = ov[a.id] !== undefined ? ov[a.id] : a.default;
        // 尝试把 default 里的引用路径解析成实际数值。
        // 解析不出就给 null 并保留原因——不猜、不编。
        const rs = resolveAssumptionValue(used);
        return {
          id: a.id,
          label: a.label,
          // value 保留原样（可能是路径表达式），兼容既有调用方
          value: used,
          // resolvedValue 是真正能显示/核对的值，解析不出时为 null
          resolvedValue: rs.value,
          resolved: rs.ok,
          resolvedNote: rs.note,
          unit: a.unit || null,
          source: a.source || null,
          confidence: a.confidence || null,
          editable: a.editable !== false,
          overridden: ov[a.id] !== undefined,
          note: a.note || null,
        };
      });
    const needDisclose = list.filter(a => a.confidence === 'indicative');
    return {
      list,
      needDisclose,
      mustWarn: needDisclose.length > 0,
    };
  }

  /* ============================================================
   * 四、模块注册与调度
   * ============================================================ */

  const registry = new Map();

  /**
   * 注册一个模块。
   * @param {object} def {
   *   id, module, name, description, inputs, outputs,
   *   rules,          引擎规则库中对应的块名（用于文档追溯）
   *   run(inputs, ctx)   ctx = { calc, api, store, perf, trace, assumptions }
   * }
   */
  function define(def) {
    if (!def || !def.id) throw new Error('模块必须有 id');
    if (registry.has(def.id)) throw new Error('模块 id 重复：' + def.id);
    registry.set(def.id, {
      id: def.id,
      module: def.module != null ? def.module : moduleOf(def.id),
      name: def.name || def.id,
      description: def.description || '',
      inputs: def.inputs || [],
      outputs: def.outputs || [],
      rules: def.rules || null,
      implemented: typeof def.run === 'function',
      run: def.run || null,
    });
    return registry.get(def.id);
  }

  /**
   * 为已注册的模块填充实现。
   * 骨架在 modules.js 声明（run: null），具体实现在 m1.js…m5.js 里挂上。
   * @param {string} id
   * @param {function} runFn  (inputs, ctx) => data | result
   */
  function implement(id, runFn) {
    const def = registry.get(id);
    if (!def) return { ok: false, error: '未注册的模块：' + id };
    if (typeof runFn !== 'function') return { ok: false, error: '实现必须是函数' };
    def.run = runFn;
    def.implemented = true;
    return { ok: true, id, name: def.name };
  }

  /**
   * 执行一个模块。永远不抛异常。
   * @param {string} id
   * @param {object} inputs
   */
  function run(id, inputs) {
    const def = registry.get(id);
    if (!def) return errResult(id, 'NOT_FOUND', '未注册的模块：' + id);
    if (!def.implemented) {
      return errResult(id, 'NOT_IMPLEMENTED',
        `模块 ${id}（${def.name}）尚未实现`, {
          expectedInputs: def.inputs,
          expectedOutputs: def.outputs,
          rules: def.rules,
        });
    }
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const trace = traceCollector();
    const ctx = {
      calc: typeof Calc !== 'undefined' ? Calc : null,
      api: typeof API !== 'undefined' ? API : null,
      store: typeof Store !== 'undefined' ? Store : null,
      perf: typeof Performance !== 'undefined' ? Performance : null,
      trace,
      assumptions: (ov, only) => assumptions(ov, only),
      rules: RULES(),
    };
    try {
      const out = def.run(inputs || {}, ctx);
      const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // 模块可直接返回 data 对象，也可返回完整结果；两种都接
      if (out && out.ok === true && out.id) {
        if (out.meta) out.meta.durationMs = Math.round((t1 - t0) * 100) / 100;
        return out;
      }
      if (out && out.ok === false) return out;
      // 模块把假设放在 data.assumptions（含 list / needDisclose），
      // 外壳只放扁平清单；警告同理提升，保持外壳契约恒定。
      const asc = (out && out.assumptions && out.assumptions.list) ? out.assumptions.list : [];
      const wns = (out && Array.isArray(out.warnings)) ? out.warnings : [];
      return okResult(id, out, {
        trace: trace.all(),
        assumptions: asc,
        warnings: wns,
        durationMs: Math.round((t1 - t0) * 100) / 100,
      });
    } catch (e) {
      return errResult(id, 'INTERNAL', e.message, { stack: String(e.stack || '').split('\n').slice(0, 6) });
    }
  }

  /** 模块清单（UI 可据此生成导航与灰显状态） */
  function list() {
    return [...registry.values()]
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
      .map(d => ({
        id: d.id, module: d.module, name: d.name, description: d.description,
        inputs: d.inputs, outputs: d.outputs, rules: d.rules, implemented: d.implemented,
      }));
  }

  /** 按模块分组的清单 */
  function listByModule() {
    const out = {};
    list().forEach(d => {
      out[d.module] = out[d.module] || [];
      out[d.module].push(d);
    });
    return out;
  }

  /** 实现进度 */
  function progress() {
    const all = list();
    const done = all.filter(d => d.implemented);
    return {
      total: all.length, implemented: done.length,
      pending: all.length - done.length,
      percent: all.length ? Math.round(done.length / all.length * 100) : 0,
      implementedIds: done.map(d => d.id),
      pendingIds: all.filter(d => !d.implemented).map(d => d.id),
    };
  }

  /* ============================================================
   * 五、状态：方案存档 / 历史记录
   * ============================================================ */

  const STORAGE_PREFIX = 'carbonhelm.';
  const MAX_SCENARIOS = (RULES().scenario || {}).storageRule
    ? (RULES().scenario.storageRule.maxScenarios || 50) : 50;

  const memory = { scenarios: [], history: [] };

  function storageAvailable() {
    try {
      const k = STORAGE_PREFIX + '__probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return true;
    } catch (e) { return false; }
  }

  function readStore(key, fallback) {
    if (storageAvailable()) {
      try {
        const s = localStorage.getItem(STORAGE_PREFIX + key);
        return s ? JSON.parse(s) : fallback;
      } catch (e) { return fallback; }
    }
    return memory[key] || fallback;
  }

  function writeStore(key, val) {
    if (storageAvailable()) {
      try { localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(val)); return true; }
      catch (e) { return false; }
    }
    memory[key] = val;
    return true;
  }

  // ---- 方案 ----
  function newId(prefix) {
    return (prefix || 'sc') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  /**
   * 保存方案。按 engineRules.scenario.schema 的字段组织。
   * 输入完全相同的方案不重复创建（dedup，规则见 scenario.autoSave.dedup）
   */
  function saveScenario(sc) {
    const cfg = RULES().scenario || {};
    const list0 = readStore('scenarios', []);
    const inputs = sc.inputs || {};
    const sig = JSON.stringify(inputs) + '|' + JSON.stringify(sc.overrides || {});
    const dup = list0.find(x => (JSON.stringify(x.inputs) + '|' + JSON.stringify(x.overrides || {})) === sig);
    if (dup && !sc.force) {
      return { ok: true, id: dup.id, deduped: true, message: '与已有方案相同，未重复创建' };
    }
    if (list0.length >= MAX_SCENARIOS) {
      return { ok: false, code: 'LIMIT', message: `方案已达上限 ${MAX_SCENARIOS} 个，请先删除` };
    }
    const item = {
      id: sc.id || newId('sc'),
      name: sc.name || ('方案 ' + (list0.length + 1)),
      createdAt: new Date().toISOString(),
      baseScenarioId: sc.baseScenarioId || null,
      inputs,
      overrides: sc.overrides || {},
      resultSnapshot: sc.resultSnapshot || null,
      tags: sc.tags || [],
      note: sc.note || '',
      schemaVersion: (cfg.schema ? 1 : 1),
    };
    list0.push(item);
    writeStore('scenarios', list0);
    return { ok: true, id: item.id, deduped: false, item };
  }

  function listScenarios() { return readStore('scenarios', []); }

  function getScenario(id) {
    return listScenarios().find(x => x.id === id) || null;
  }

  function removeScenario(id) {
    const l = listScenarios().filter(x => x.id !== id);
    writeStore('scenarios', l);
    return { ok: true, remaining: l.length };
  }

  /* ---- 船队 ---- */
  // 船队与方案共用同一套 localStorage 后端（engineRules.fleet.storageRule），
  // 只是键前缀与上限不同。放 Core 里是为了避免出现两套存储约定。

  const DEFAULT_MAX_FLEETS = 10;

  function maxFleets() {
    const fr = (DATA.engineRules && DATA.engineRules.fleet) || {};
    return (fr.storageRule && fr.storageRule.maxFleets) || DEFAULT_MAX_FLEETS;
  }

  function listFleets() {
    return readStore('fleet.list', []);
  }

  function getFleet(id) {
    return listFleets().find(function (x) { return x.id === id; }) || null;
  }

  /**
   * 保存船队。同 id 覆盖，新 id 追加。
   * @param {object} fleet { id?, name, owner?, year?, ships[], note? }
   */
  function saveFleet(fleet) {
    if (!fleet || !fleet.name) {
      return { ok: false, code: 'BAD_INPUT', message: '船队必须有 name' };
    }
    if (!Array.isArray(fleet.ships)) {
      return { ok: false, code: 'BAD_INPUT', message: '船队必须有 ships 数组' };
    }
    const list = listFleets();
    const id = fleet.id || newId('fleet');
    const idx = list.findIndex(function (x) { return x.id === id; });

    const item = {
      id: id,
      name: String(fleet.name).slice(0, 60),
      owner: fleet.owner ? String(fleet.owner).slice(0, 60) : null,
      year: fleet.year != null ? Number(fleet.year) : null,
      note: fleet.note ? String(fleet.note).slice(0, 300) : '',
      ships: fleet.ships.map(function (sh, i) {
        return {
          id: sh.id || ('s' + (i + 1) + '-' + Math.random().toString(36).slice(2, 5)),
          name: sh.name || ('船 ' + (i + 1)),
          category: sh.category || null,
          size: sh.size != null ? Number(sh.size) : null,
          buildYear: sh.buildYear != null ? Number(sh.buildYear) : null,
          voyages: Array.isArray(sh.voyages) ? sh.voyages.map(function (v) {
            return {
              routeId: v.routeId,
              times: Number(v.times) || 1,
              fuel: v.fuel,
              month: v.month != null ? Number(v.month) : 1,
              laden: v.laden !== false,
            };
          }) : [],
          iceClass: !!sh.iceClass,
          isRfnbo: !!sh.isRfnbo,
          berthEnergyMj: Number(sh.berthEnergyMj) || 0,
          note: sh.note || null,
        };
      }),
      createdAt: (idx >= 0 && list[idx].createdAt)
        ? list[idx].createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      schemaVersion: 1,
    };

    if (idx >= 0) {
      list[idx] = item;
    } else {
      if (list.length >= maxFleets()) {
        return {
          ok: false, code: 'LIMIT',
          message: '船队已达上限 ' + maxFleets() + ' 个，请先删一个',
        };
      }
      list.push(item);
    }
    writeStore('fleet.list', list);
    return { ok: true, id: id, item: item, created: idx < 0 };
  }

  function removeFleet(id) {
    const list = listFleets().filter(function (x) { return x.id !== id; });
    writeStore('fleet.list', list);
    return { ok: true, remaining: list.length };
  }

  function clearFleets() {
    writeStore('fleet.list', []);
    return { ok: true };
  }

  /** 造一艘空船，方便 UI 加行 */
  function blankFleetShip(idx) {
    return {
      id: 's' + (idx + 1) + '-' + Math.random().toString(36).slice(2, 5),
      name: '船 ' + (idx + 1),
      category: '集装箱船',
      size: 80000,
      buildYear: 2018,
      voyages: [{ routeId: 'cnsha_nlrtm_suez', times: 12, fuel: 'vlsfo', month: 1 }],
      iceClass: false,
      isRfnbo: false,
      berthEnergyMj: 0,
    };
  }

  function blankFleet() {
    return {
      id: null,
      name: '新船队',
      owner: '',
      year: new Date().getFullYear(),
      note: '',
      ships: [blankFleetShip(0), blankFleetShip(1)],
    };
  }

  function clearScenarios() { writeStore('scenarios', []); return { ok: true }; }

  // ---- 历史（计算记录） ----
  function pushHistory(rec) {
    const l = readStore('history', []);
    l.unshift({
      id: newId('hx'),
      at: new Date().toISOString(),
      module: rec.module || null,
      label: rec.label || '',
      summary: rec.summary || null,
      inputs: rec.inputs || null,
    });
    if (l.length > 100) l.length = 100;
    writeStore('history', l);
    return { ok: true, count: l.length };
  }

  function listHistory() { return readStore('history', []); }
  function clearHistory() { writeStore('history', []); return { ok: true }; }

  /* ============================================================
   * 六、能力自述
   * ============================================================ */

  function capabilities() {
    const p = progress();
    return {
      version: VERSION,
      dataVersion: (DATA.regParams.meta || {}).dataVersion || null,
      modules: listByModule(),
      progress: p,
      storage: storageAvailable() ? 'localStorage' : 'memory',
      maxScenarios: MAX_SCENARIOS,
      traceSupported: true,
      assumptionsSource: 'engineRules.assumptionDisclosure',
      crossTrackRule: (RULES().display || {}).crossTrackWarning || null,
      deps: {
        calc: typeof Calc !== 'undefined',
        api: typeof API !== 'undefined',
        store: typeof Store !== 'undefined',
        perf: typeof Performance !== 'undefined',
        engineRules: !!DATA.engineRules,
      },
    };
  }

  return {
    VERSION,
    // 契约
    ok: okResult, err: errResult,
    // 轨迹
    trace: traceNode, traceCollector,
    // 假设
    assumptions,
    // 注册与调度
    define, implement, run, list, listByModule, progress,
    // 状态
    saveScenario, listScenarios, getScenario, removeScenario, clearScenarios,
    // 船队
    saveFleet, listFleets, getFleet, removeFleet, clearFleets,
    blankFleet, blankFleetShip, maxFleets,
    pushHistory, listHistory, clearHistory,
    // 自述
    capabilities,
  };
})();

if (typeof module !== 'undefined') module.exports = Core;
