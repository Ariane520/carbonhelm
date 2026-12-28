/**
 * engine/modules.js —— 三轨计算引擎的模块骨架
 *
 * 本文件只做「声明」：每个子功能的 id、名称、输入、输出、规则来源。
 * 具体的 run 函数在后续逐模块填充（engine/m1.js … m5.js）。
 *
 * 未实现的模块 run 为 null，Core.run() 会返回 status='not-implemented'，
 * UI 可据此灰显——**不隐藏、不假装能用**。
 *
 * 规则来源全部指向 DATA.engineRules 的对应块，便于追溯。
 */
(function () {
  'use strict';

  const R = DATA.engineRules;

  /* ============================================================
   * 模块 1 · 算一年的账
   * ============================================================ */

  Core.define({
    id: 'M1.1', module: 1, name: '单航次计算',
    description: '给定船型、规模、航线、燃料、航速与油耗，算出 EU ETS / FuelEU / CII 三轨结果',
    inputs: [
      { key: 'category', label: '船型大类', required: true, from: 'shipTypes.categoryZh' },
      { key: 'size', label: '规模值', required: true, note: '按该类的 sizeBasis 填' },
      { key: 'routeId', label: '航线', required: true, from: 'routes.id' },
      { key: 'fuel', label: '燃料', required: true, from: 'fuels.id' },
      { key: 'speedKn', label: '航速', unit: 'kn', note: '缺省用常用航速' },
      { key: 'fuelTpd', label: '日耗', unit: 't/d', note: '缺省按 SFOC 曲线推算' },
      { key: 'month', label: '月份', note: '影响季风与洋流' },
      { key: 'year', label: '排放年度', note: '决定 phaseIn 与 Z 因子' },
      { key: 'buildYear', label: '建造年份' },
      { key: 'iceClass', label: '是否冰级船' },
      { key: 'isRfnbo', label: '是否 RFNBO' },
      { key: 'berthEnergyMj', label: '欧盟港口停泊能耗', unit: 'MJ' },
      { key: 'scenario', label: '情景假设（高级·可选）',
        note: '海况 seaState(normal/rough/severe) · 港口拥堵 portDelayDays · 船体污损 hullFactor；不传=不启用' },
    ],
    outputs: ['ship', 'voyage', 'ets', 'fuelEu', 'cii', 'trace', 'assumptions', 'warnings'],
    rules: 'engineRules.voyageCalc',
    run: null,
  });

  Core.define({
    id: 'M1.2', module: 1, name: '年度汇总',
    description: '多航次累加为年度值。FuelEU 强度按能量加权，不是算术平均',
    inputs: [
      { key: 'vessel', label: '船舶', required: true },
      { key: 'voyages', label: '航次列表', required: true, note: '每项含 routeId / 次数 / 燃料 / 航速' },
      { key: 'year', label: '报告期年度', required: true },
      { key: 'berthEnergyMj', label: '年度停泊能耗', unit: 'MJ' },
    ],
    outputs: ['etsAnnual', 'fuelEuAnnual', 'ciiAnnual', 'aggregationDetail', 'trace'],
    rules: 'engineRules.annualAggregation',
    run: null,
  });

  Core.define({
    id: 'M1.3', module: 1, name: '三栏结果展示',
    description: '把三轨结果整理成 UI 可直接渲染的三栏结构，含指标、配色与跨轨警告',
    inputs: [
      { key: 'result', label: 'M1.1 或 M1.2 的结果', required: true },
    ],
    outputs: ['panels', 'footer', 'crossTrackWarning'],
    rules: 'engineRules.display',
    run: null,
  });

  Core.define({
    id: 'M1.4', module: 1, name: '计算轨迹展开',
    description: '把 trace 节点整理成可逐层展开的树，每个数字都能看到公式与上游',
    inputs: [
      { key: 'trace', label: '轨迹节点数组', required: true },
      { key: 'targetId', label: '要展开的节点 id', note: '不传则返回全树' },
      { key: 'depth', label: '展开层数', note: '默认 1，最多 4' },
    ],
    outputs: ['tree', 'node', 'audit'],
    rules: 'engineRules.trace',
    run: null,
  });

  Core.define({
    id: 'M1.5', module: 1, name: '假设披露与来源标注',
    description: '列出本次计算用到的全部假设、来源与置信度；indicative 级必须提示',
    inputs: [
      { key: 'overrides', label: '用户覆盖的假设' },
      { key: 'only', label: '只取这些假设 id' },
    ],
    outputs: ['list', 'needDisclose', 'mustWarn', 'confidenceLegend'],
    rules: 'engineRules.assumptionDisclosure',
    run: null,
  });

  /* ============================================================
   * 模块 2 · 比两个方案
   * ============================================================ */

  Core.define({
    id: 'M2.1', module: 2, name: '方案自动存档',
    description: '保存/读取/删除方案。输入完全相同的方案不重复创建',
    inputs: [
      { key: 'action', label: 'save / list / get / remove / clear', required: true },
      { key: 'scenario', label: '方案对象（save 时）' },
      { key: 'id', label: '方案 id（get / remove 时）' },
    ],
    outputs: ['list', 'item', 'deduped'],
    rules: 'engineRules.scenario',
    run: null,
  });

  Core.define({
    id: 'M2.2', module: 2, name: '两方案并排对比',
    description: '按 8 个维度并排比较两个方案，输出表结构与差异',
    inputs: [
      { key: 'a', label: '方案 A（id 或完整输入）', required: true },
      { key: 'b', label: '方案 B（id 或完整输入）', required: true },
      { key: 'dimensions', label: '对比维度', note: '缺省用 engineRules 的 8 个' },
    ],
    outputs: ['rows', 'deltas', 'header'],
    rules: 'engineRules.comparison',
    run: null,
  });

  Core.define({
    id: 'M2.3', module: 2, name: '差异高亮',
    description: '给出每个维度的优劣判定与高亮等级（噪声 / 高亮 / 权衡）',
    inputs: [
      { key: 'deltas', label: 'M2.2 的差异数组', required: true },
      { key: 'thresholds', label: '阈值覆盖', note: '缺省 1% 噪声 / 5% 高亮' },
    ],
    outputs: ['items', 'summary', 'tradeoffs'],
    rules: 'engineRules.comparison',
    run: null,
  });

  Core.define({
    id: 'M2.4', module: 2, name: '预设对比模式',
    description: '生成「只改航速 / 只改航线 / 只改燃料」的对照方案组',
    inputs: [
      { key: 'mode', label: 'speedOnly / routeOnly / fuelOnly', required: true },
      { key: 'base', label: '基准方案的输入', required: true },
      { key: 'values', label: '要试的取值列表' },
    ],
    outputs: ['scenarios', 'modeInfo', 'watchOuts'],
    rules: 'engineRules.comparison',
    run: null,
  });

  /* ============================================================
   * 模块 3 · 选履约方式
   * ============================================================ */

  Core.define({
    id: 'M3.1', module: 3, name: 'FuelEU 赤字计算',
    description: '算年度 GHG 强度、限值、合规余额与赤字，含连续不合规倍数',
    inputs: [
      { key: 'vessel', label: '船舶', required: true },
      { key: 'year', label: '报告期年度', required: true },
      { key: 'consecutiveYears', label: '连续不合规年数', note: '影响罚金倍数' },
    ],
    outputs: ['intensity', 'limit', 'balance', 'deficit', 'penalty', 'trace'],
    rules: 'regParams.fuelEu',
    run: null,
  });

  Core.define({
    id: 'M3.2', module: 3, name: '履约三选一',
    description: '交罚金 / 换燃料 / 池化 三条路的成本、时间与风险对比',
    inputs: [
      { key: 'deficit', label: 'M3.1 的赤字结果', required: true },
      { key: 'fleet', label: '可参与池化的船舶列表', note: '池化选项需要' },
      { key: 'fuelOptions', label: '候选燃料', note: '换燃料选项需要' },
      { key: 'retrofitCapex', label: '改装投资', unit: 'EUR' },
    ],
    outputs: ['options', 'matrix', 'recommendation'],
    rules: 'engineRules.compliance',
    run: null,
  });

  Core.define({
    id: 'M3.3', module: 3, name: '多船池化优化',
    description: '枚举可行组合，按池外残余赤字排序，给出推荐组合',
    inputs: [
      { key: 'ships', label: '船舶列表（含各自 ACB）', required: true },
      { key: 'transferPrice', label: '余额转让单价', note: '协商价，默认 0（集团内）' },
    ],
    outputs: ['combinations', 'best', 'residual', 'constraints'],
    rules: 'engineRules.poolingOptimization',
    run: null,
  });

  Core.define({
    id: 'M3.4', module: 3, name: '建议生成（规则引擎）',
    description: '按 engineRules.ruleEngine 的 10 条规则匹配，输出可追溯的建议',
    inputs: [
      { key: 'context', label: '三轨结果 + 船舶 + 政策上下文', required: true },
    ],
    outputs: ['suggestions', 'matchedRules', 'unmatched', 'antiPatterns'],
    rules: 'engineRules.ruleEngine',
    run: null,
  });

  /* ============================================================
   * 模块 4 · 报告
   * ============================================================ */

  Core.define({
    id: 'M4.1', module: 4, name: '单船报告',
    description: '把单船三轨结果组织成可打印的报告结构（标题/摘要/三轨/轨迹/假设/免责）',
    inputs: [
      { key: 'result', label: 'M1 或 M3 的结果', required: true },
      { key: 'vessel', label: '船舶信息' },
      { key: 'sections', label: '要包含的章节', note: '缺省全部' },
    ],
    outputs: ['document', 'sections', 'meta'],
    rules: 'engineRules.display',
    run: null,
  });

  Core.define({
    id: 'M4.2', module: 4, name: '对比报告',
    description: '把 M2 的对比结果组织成报告结构',
    inputs: [
      { key: 'comparison', label: 'M2.2/M2.3 的结果', required: true },
      { key: 'narrative', label: '用户备注' },
    ],
    outputs: ['document', 'sections', 'meta'],
    rules: 'engineRules.comparison',
    run: null,
  });

  Core.define({
    id: 'M4.3', module: 4, name: 'PDF 导出',
    description: '把报告结构渲染为可打印 HTML 并调用 window.print() 出 PDF',
    inputs: [
      { key: 'document', label: 'M4.1/M4.2 的文档结构', required: true },
      { key: 'options', label: '纸张/边距/页眉页脚' },
    ],
    outputs: ['html', 'printReady'],
    rules: 'none',
    run: null,
  });

  /* ============================================================
   * 模块 5 · 辅助
   * ============================================================ */

  Core.define({
    id: 'M5.1', module: 5, name: '合规日历（倒计时）',
    description: '按 regParams 的三轨截止日期算出倒计时与紧迫度',
    inputs: [
      { key: 'today', label: '基准日期', note: '缺省今天' },
      { key: 'year', label: '报告期年度', required: true },
    ],
    outputs: ['events', 'countdowns', 'urgency'],
    rules: 'regParams.ets',
    run: null,
  });

  Core.define({
    id: 'M5.2', module: 5, name: '敏感性分析',
    description: '碳价与油价在区间内浮动时，三轨成本如何变化',
    inputs: [
      { key: 'base', label: '基准输入', required: true },
      { key: 'variables', label: '要浮动的变量与范围', required: true },
      { key: 'steps', label: '采样点数', note: '缺省 9' },
    ],
    outputs: ['series', 'sensitivity', 'breakEven'],
    rules: 'regParams.market',
    run: null,
  });

  Core.define({
    id: 'M5.3', module: 5, name: '地图航线',
    description: '航线与地理要素的地图数据（复用 API.mapData，加三轨标注）',
    inputs: [
      { key: 'routeId', label: '要高亮的航线' },
      { key: 'layers', label: '要显示的图层' },
    ],
    outputs: ['layers', 'highlight', 'bounds'],
    rules: 'none',
    run: null,
  });

  Core.define({
    id: 'M5.4', module: 5, name: '历史记录',
    description: '计算历史与方案历史的读取、清理',
    inputs: [
      { key: 'action', label: 'list / push / clear', required: true },
      { key: 'record', label: '记录对象（push 时）' },
    ],
    outputs: ['list', 'count'],
    rules: 'engineRules.scenario',
    run: null,
  });

  /* ============================================================
   * 模块 6 · 船队
   * ============================================================ */

  Core.define({
    id: 'M6.1', module: 6, name: '船队汇总',
    description: '多船各算各的账，再按能量加权与「赤字不抵减」两条口径聚合成船队视角',
    inputs: [
      { key: 'fleet', label: '船队对象', required: true, note: '含 name 与 ships 数组' },
      { key: 'fleet.ships[].category', label: '船型大类', required: true, from: 'shipTypes.categoryZh' },
      { key: 'fleet.ships[].size', label: '规模值', required: true },
      { key: 'fleet.ships[].voyages', label: '航次列表', required: true },
      { key: 'fleet.ships[].year', label: '该船报告年', note: '缺省用船队年份' },
      { key: 'year', label: '统一报告年', note: '覆盖各船年份' },
    ],
    outputs: ['ships', 'totals', 'intensity', 'ciiDistribution', 'pool', 'issues'],
    rules: 'engineRules.fleet',
    run: null,
  });

  Core.define({
    id: 'M6.2', module: 6, name: '船队池化',
    description: '在整队范围内判成池可行性、按量分摊、给出最小覆盖集与每船替代路径',
    inputs: [
      { key: 'summary', label: 'M6.1 的输出', required: true },
      { key: 'fleet', label: '或直接给船队对象', note: '内部会先跑 M6.1' },
    ],
    outputs: ['ships', 'recommendedPool', 'minimalCover', 'economics', 'perShipOptions'],
    rules: 'engineRules.fleet',
    run: null,
  });

  Core.define({
    id: 'M6.3', module: 6, name: '船队汇总报告',
    description: '把船队汇总与池化分析组织成可打印的报告，输出结构与 M4.1 同构',
    inputs: [
      { key: 'summary', label: 'M6.1 的输出', required: true },
      { key: 'pool', label: 'M6.2 的输出', note: '不给则内部自动跑一次' },
      { key: 'fleet', label: '或直接给船队对象', note: '内部会先跑 M6.1' },
    ],
    outputs: ['document', 'sections', 'meta'],
    rules: 'engineRules.fleet',
    run: null,
  });

  /* ============================================================
   * 注册完成自检
   * ============================================================ */
  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[Core] 模块注册完成：${p.total} 个，已实现 ${p.implemented} 个，待实现 ${p.pending} 个`);
  }
})();
