/**
 * engine/m1d.js —— 模块 1 · M1.4 计算轨迹展开
 *
 * 职责：把 M1.1 / M1.2 产出的 trace 节点数组，整理成可逐层展开的树。
 *
 * 方向：树是「下游 → 上游」。
 *   点开 ets.costEur，看到的是「它由 applicableT × euaPrice 算出来」
 *   再点开 applicableT，看到「它由 baseT × phaseIn × geoShare 算出来」
 *   一路回溯到原始数据字段（fuels.cf / routes.distanceNm …）
 *
 * 三条硬性保证（缺一条，「每个数字可点开」就是假的）：
 *   1. 悬空引用必须暴露 —— inputs 引用了不存在的 id 时标 missing，不静默丢弃
 *   2. 循环引用必须暴露 —— A→B→A 时标 cycle，不死循环
 *   3. 截断必须可见 —— 超过 depth 的节点标 truncated 并给出隐藏子节点数
 *
 * 规则来源：engineRules.trace（collapseRule 默认折叠一层、最多 4 层）
 */
(function () {
  'use strict';

  const TRACE_RULES = DATA.engineRules.trace;

  /* ============================================================
   * 树构建
   * ============================================================ */

  /**
   * @param {Array} nodes  trace 节点数组
   * @param {Object} opt { targetId, depth, mode }
   */
  function build(nodes, opt) {
    const o = opt || {};
    const maxDepth = Math.min(Math.max(1, o.depth == null ? 1 : Number(o.depth)), 4);
    const issues = [];

    if (!Array.isArray(nodes) || !nodes.length) {
      return {
        ok: false,
        error: 'EMPTY_TRACE',
        message: '轨迹为空，无法展开',
        roots: [], nodes: 0,
      };
    }

    // 索引
    const byId = new Map();
    const dup = [];
    nodes.forEach(function (n) {
      if (!n || !n.id) { issues.push({ type: 'no-id', detail: n }); return; }
      if (byId.has(n.id)) dup.push(n.id);
      byId.set(n.id, n);
    });
    if (dup.length) {
      issues.push({ type: 'duplicate-id', ids: [...new Set(dup)], note: '同 id 的节点后者覆盖前者' });
    }

    // 边：parent（上游） ↔ child（下游）
    // 节点 A 的 inputs:['B'] 表示 A 依赖 B，即 A 是下游，B 是上游
    const upstreamOf = new Map();   // 下游 id → [上游 id]
    const downstreamOf = new Map(); // 上游 id → [下游 id]
    byId.forEach(function (n, id) {
      upstreamOf.set(id, []);
      downstreamOf.set(id, []);
    });

    const dangling = [];
    byId.forEach(function (n, id) {
      (n.inputs || []).forEach(function (inp) {
        if (!byId.has(inp)) {
          dangling.push({ node: id, missing: inp });
          upstreamOf.get(id).push(inp);
          return;
        }
        upstreamOf.get(id).push(inp);
        downstreamOf.get(inp).push(id);
      });
    });
    if (dangling.length) {
      issues.push({
        type: 'dangling',
        items: dangling,
        note: '这些 inputs 引用了不存在的节点，展开时会标为 missing',
      });
    }

    /* ---------- 选根 ---------- */
    let roots;
    if (o.targetId) {
      if (!byId.has(o.targetId)) {
        return {
          ok: false,
          error: 'TARGET_NOT_FOUND',
          message: '指定的节点不存在：' + o.targetId,
          available: [...byId.keys()].slice(0, 30),
        };
      }
      roots = [o.targetId];
    } else {
      // 根 = 没有被任何节点当作 inputs 的节点（即最终输出）
      roots = [];
      byId.forEach(function (n, id) {
        if ((downstreamOf.get(id) || []).length === 0) roots.push(id);
      });
      if (!roots.length) {
        // 全是环，退化为「下游最多的那几个」
        issues.push({ type: 'no-root', note: '找不到根节点，可能存在全局循环' });
        roots = [...byId.keys()].slice(0, 5);
      }
    }

    /* ---------- 递归展开 ---------- */
    const cycles = [];
    function expand(id, level, path) {
      const n = byId.get(id);
      if (!n) {
        return { id: id, missing: true, level: level, label: '（缺失节点）' };
      }
      const node = {
        id: n.id,
        label: n.label || n.id,
        value: n.value,
        unit: n.unit || null,
        formula: n.formula || null,
        source: n.source || null,
        note: n.note || null,
        level: level,
        inputs: (n.inputs || []).slice(),
        children: [],
        childCount: (n.inputs || []).length,
      };

      // 循环检测
      if (path.indexOf(id) >= 0) {
        node.cycle = true;
        node.note = (node.note ? node.note + '；' : '') + '循环引用：' + path.concat(id).join(' ← ');
        cycles.push(path.concat(id));
        return node;
      }

      // 深度截断
      if (level >= maxDepth) {
        if (node.childCount) {
          node.truncated = true;
          node.truncatedNote = '已达 ' + maxDepth + ' 层上限，还有 ' + node.childCount + ' 个上游未展开';
        }
        return node;
      }

      const nextPath = path.concat(id);
      (n.inputs || []).forEach(function (inp) {
        node.children.push(expand(inp, level + 1, nextPath));
      });
      return node;
    }

    const tree = roots.map(function (rid) { return expand(rid, 0, []); });
    if (cycles.length) {
      issues.push({
        type: 'cycle',
        items: cycles.map(function (c) { return c.join(' ← '); }),
        note: '出现循环引用，展开时已中止该分支',
      });
    }

    /* ---------- 统计 ---------- */
    let maxLevelSeen = 0, leafCount = 0, truncatedCount = 0, missingCount = 0, cycleCount = 0;
    function walk(node) {
      if (!node) return;
      if (node.level > maxLevelSeen) maxLevelSeen = node.level;
      if (node.missing) { missingCount++; return; }
      if (node.cycle) { cycleCount++; return; }
      if (node.truncated) { truncatedCount++; }
      if (!node.children || !node.children.length) leafCount++;
      (node.children || []).forEach(walk);
    }
    tree.forEach(walk);

    return {
      ok: true,
      mode: o.targetId ? 'node' : 'tree',
      maxDepth: maxDepth,
      roots: tree,
      stats: {
        totalNodes: byId.size,
        rootCount: roots.length,
        leaves: leafCount,
        maxLevelSeen: maxLevelSeen,
        truncated: truncatedCount,
        missing: missingCount,
        cycleNodes: cycleCount,
        danglingRefs: dangling.length,
      },
      issues: issues,
    };
  }

  /* ============================================================
   * 从根到某节点的完整路径（点击时高亮用）
   * ============================================================ */
  function pathTo(nodes, targetId) {
    const byId = new Map();
    nodes.forEach(function (n) { byId.set(n.id, n); });
    if (!byId.has(targetId)) return null;

    // BFS 找一条从某个根到 target 的路径
    const downstreamOf = new Map();
    byId.forEach(function (n, id) { downstreamOf.set(id, []); });
    byId.forEach(function (n) {
      (n.inputs || []).forEach(function (inp) {
        if (downstreamOf.has(inp)) downstreamOf.get(inp).push(n.id);
      });
    });

    // 从 target 往上走到根
    const path = [targetId];
    let cur = targetId;
    const seen = new Set([cur]);
    while (true) {
      const ups = (byId.get(cur).inputs || []);
      if (!ups.length) break;
      // 取第一个存在的上游
      const up = ups.find(function (x) { return byId.has(x) && !seen.has(x); });
      if (!up) break;
      path.unshift(up);
      seen.add(up);
      cur = up;
    }
    return path;
  }

  /* ============================================================
   * 可复制文本（shareRule）
   * ============================================================ */
  function renderText(node, indent) {
    const ind = indent == null ? 0 : indent;
    const pre = '  '.repeat(ind);
    const parts = [];
    if (node.missing) return pre + '[缺失] ' + node.id;
    parts.push(pre + node.label + (node.unit ? '（' + node.unit + '）' : '') +
      ' = ' + (node.value != null ? node.value : '—'));
    if (node.formula) parts.push(pre + '  公式：' + node.formula);
    if (node.source) parts.push(pre + '  来源：' + node.source);
    if (node.truncated) parts.push(pre + '  （' + node.truncatedNote + '）');
    if (node.cycle) parts.push(pre + '  （循环引用，已中止）');
    (node.children || []).forEach(function (c) {
      parts.push(renderText(c, ind + 1));
    });
    return parts.join('\n');
  }

  /* ============================================================
   * M1.4 计算轨迹展开
   * ============================================================ */
  Core.implement('M1.4', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 取轨迹 ---------- */
    let trace = null;
    if (Array.isArray(i.trace)) {
      trace = i.trace;
    } else if (i.result && Array.isArray(i.result.trace)) {
      trace = i.result.trace;
    }
    if (!trace) {
      return Core.err('M1.4', 'BAD_INPUT',
        '需要 trace（节点数组）或 result（含 trace 的模块返回）', {
          expected: ['trace: [...] 或 result: Core.run(...) 的返回'],
        });
    }
    if (!trace.length) {
      return Core.err('M1.4', 'BAD_INPUT', 'trace 为空数组，没有可展开的节点');
    }

    const depth = i.depth == null ? 1 : Number(i.depth);
    if (depth > 4) {
      warnings.push({ level: 'info', text: '规则库限定最多展开 4 层，已按 4 层处理' });
    }

    T.add({
      id: 'in.nodeCount', label: '输入轨迹节点数', value: trace.length, unit: '个',
      source: i.trace ? 'inputs.trace' : 'inputs.result.trace',
    });
    T.add({
      id: 'in.depth', label: '展开层数', value: Math.min(Math.max(1, depth), 4), unit: '层',
      source: 'engineRules.trace.collapseRule',
      note: '默认折叠到一层，最多 4 层',
    });

    /* ---------- 2. 构建树 ---------- */
    const built = build(trace, {
      targetId: i.targetId || null,
      depth: depth,
    });

    if (!built.ok) {
      const code = built.error === 'TARGET_NOT_FOUND' ? 'BAD_INPUT' : 'UPSTREAM_FAILED';
      return Core.err('M1.4', code, built.message, { available: built.available });
    }

    T.add({
      id: 'tree.roots', label: '根节点数', value: built.stats.rootCount, unit: '个',
      formula: '没有下游引用的节点即根（最终输出）',
      inputs: ['in.nodeCount'], source: '计算',
    });
    T.add({
      id: 'tree.leaves', label: '叶子节点数', value: built.stats.leaves, unit: '个',
      formula: '展开后没有子节点的节点',
      note: '叶子通常是原始数据字段（fuels.cf 等）或触到层数上限的节点',
      source: 'M1.2 轨迹树遍历统计（built.stats）',
    });
    T.add({
      id: 'tree.dangling', label: '悬空引用', value: built.stats.danglingRefs, unit: '个',
      formula: 'inputs 引用了不存在的 id',
      note: built.stats.danglingRefs
        ? '**这些必须修**——否则点开就是断链，轨迹不可信'
        : '无悬空，轨迹完整',
      source: 'M1.2 轨迹树遍历统计（built.stats）',
    });

    /* ---------- 3. 单节点路径 ---------- */
    let pathInfo = null;
    if (i.targetId) {
      const p = pathTo(trace, i.targetId);
      if (p) {
        pathInfo = {
          targetId: i.targetId,
          path: p,
          length: p.length,
          asText: p.join(' ← '),
        };
        T.add({
          id: 'node.path', label: '到根的路径', value: p.length, unit: '跳',
          formula: p.join(' ← '), source: '计算',
        });
      }
    }

    /* ---------- 4. 完整性审计 ---------- */
    const audit = {
      ok: built.stats.danglingRefs === 0 && built.stats.cycleNodes === 0,
      dangling: built.stats.danglingRefs,
      cycles: built.stats.cycleNodes,
      truncated: built.stats.truncated,
      issues: built.issues,
    };
    if (!audit.ok) {
      warnings.push({
        level: 'warn',
        text: '轨迹完整性有问题：' + built.issues.map(function (x) {
          if (x.type === 'dangling') return x.items.length + ' 处悬空引用';
          if (x.type === 'cycle') return x.items.length + ' 处循环引用';
          if (x.type === 'duplicate-id') return '重复 id ' + x.ids.join('、');
          return x.type;
        }).join('，'),
      });
    }

    /* ---------- 5. 可复制文本 ---------- */
    const shareText = built.roots.map(function (r) { return renderText(r, 0); }).join('\n\n');

    /* ---------- 6. 预定义推导链（规则库里的 chains） ---------- */
    const chains = (TRACE_RULES.chains || []).map(function (c) {
      return {
        output: c.output,
        steps: c.chain,
        stepCount: c.chain.length,
        asText: c.chain.join('  '),
      };
    });

    T.add({
      id: 'share.length', label: '可复制文本长度', value: shareText.length, unit: '字符',
      source: 'engineRules.trace.shareRule',
      note: '每个节点可复制其公式与数值，便于写进报告',
    });

    /* ---------- 7. 轨迹自检 ---------- */
    const selfAudit = T.audit();
    if (selfAudit.dangling.length) {
      warnings.push({
        level: 'warn',
        text: `M1.4 自身轨迹有 ${selfAudit.dangling.length} 处悬空引用`,
      });
    }

    /* ---------- 8. 返回 ---------- */
    return {
      mode: built.mode,
      maxDepth: built.maxDepth,
      requestedDepth: depth,
      roots: built.roots,
      node: i.targetId ? (built.roots[0] || null) : null,
      path: pathInfo,
      stats: built.stats,
      issues: built.issues,      // 顶层也暴露一份，便于 UI 直接渲染
      audit: audit,
      chains: chains,
      shareText: shareText,
      shareRule: TRACE_RULES.shareRule || null,
      collapseRule: TRACE_RULES.collapseRule || null,
      principle: TRACE_RULES.principle || null,
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M1] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
