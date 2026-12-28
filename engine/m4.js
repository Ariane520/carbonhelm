/**
 * engine/m4.js —— 模块 4 · M4.1 单船报告
 *
 * 职责：把一艘船的三轨结果组织成一份可打印的报告结构。
 *
 * 【只组织内容，不碰排版】
 * 版面（A4 尺寸、字体栈、表格、公式）由 src/print.css 负责，
 * 分页与页码由 engine/paginate.js 负责，
 * 数学式由 engine/formula.js 负责。
 * 本模块只决定「报告里有哪些章节、每章放什么」。
 *
 * 【数据全部来自已有模块，不重算】
 *   三栏结构  ← Core.run('M1.3')   已按规则库 display.panels 组织
 *   计算轨迹  ← Core.run('M1.4')   已把 trace 整理成树
 *   假设披露  ← Core.run('M1.5')   已按置信度分组
 * 报告层只做取舍与排版结构，不做任何数值计算——避免出现「报告里的数和页面上的数不一样」。
 */
(function () {
  'use strict';

  const esc = (s) => Formula.esc(s);

  /**
   * 清洗引擎来的文本：转义 + 把 Markdown 强调转成 HTML。
   *
   * 引擎的 trace note / formula 里会写 **能量加权，不是算术平均** 这类强调，
   * 直接 esc 会原样印出星号（实测：报表里出现 **能量加权**）。
   * 报告层统一在这一处处理，其它地方仍然只用 esc。
   */
  function clean(s) {
    if (s == null) return '';
    const DOLLAR = String.fromCharCode(36);   // 用 $ 的字符码构造，避免被模板替换吞掉
    const boldRe = /\*\*([^*]+)\*\*/g;
    const italRe = /__([^_]+)__/g;
    return esc(String(s))
      .replace(boldRe, '<b>' + DOLLAR + '1</b>')
      .replace(italRe, '<i>' + DOLLAR + '1</i>');
  }
  const fx = (expr, note) => Formula.block(expr, note);
  const num = (v, unit) => Formula.value(v, unit);

  /* ============================================================
   * 从结果里取基础信息
   * ============================================================ */
  function readBase(result, vesselOverride) {
    const d = result.data;
    const isVoyage = !!(d.ship && d.voyage);
    const v = vesselOverride || {};

    const ship = isVoyage ? d.ship : d.vessel;
    const voy = isVoyage ? d.voyage : {
      routeId: d.legs && d.legs[0] ? d.legs[0].routeId : null,
      routeName: d.legs && d.legs[0] ? d.legs[0].routeName : null,
      distanceNm: d.period ? d.period.totalDistanceNm : null,
      speedKn: d.legs && d.legs[0] ? d.legs[0].speedKn : null,
      fuel: d.legs && d.legs[0] ? { id: d.legs[0].fuelId } : null,
      days: null,
    };

    const year = isVoyage ? d.voyage.year : d.period.year;

    return {
      isVoyage: isVoyage,
      category: v.category || ship.category,
      size: v.size != null ? v.size : ship.size,
      sizeBasis: ship.sizeBasis || 'DWT',
      buildYear: v.buildYear || (d.vessel ? d.vessel.buildYear : null),
      smcr: (ship.engine && ship.engine.smcr) || (d.vessel ? d.vessel.smcrInput : null),
      vDesign: (ship.engine && ship.engine.vDesign) || (d.vessel ? d.vessel.vDesignInput : null),
      fuel: (voy.fuel && voy.fuel.id) || null,
      routeId: voy.routeId,
      routeName: voy.routeName || voy.routeId,
      distanceNm: voy.distanceNm,
      speedKn: voy.speedKn,
      days: voy.days || (d.period ? null : null),
      year: year,
      // 年度口径下的航次数
      voyages: isVoyage ? 1 : (d.period ? d.period.validEntries : null),
      distanceTotal: isVoyage ? voy.distanceNm : (d.period ? d.period.totalDistanceNm : null),
      fuelTotal: isVoyage ? d.voyage.fuelT : (d.period ? d.period.totalFuelT : null),
    };
  }

  /* ============================================================
   * 章节：标题区
   * ============================================================ */
  function secHeader(B) {
    const parts = [];
    parts.push('<h1>碳舵 CarbonHelm · 单船合规报告</h1>');
    const line2 = [];
    line2.push(B.category + '　' + Number(B.size).toLocaleString() + ' ' + B.sizeBasis);
    if (B.routeName) line2.push(B.routeName);
    line2.push(B.year + ' 年度');
    if (B.voyages && B.voyages > 1) line2.push(B.voyages + ' 个航次');
    line2.push('燃料 ' + (B.fuel ? B.fuel.toUpperCase() : '—'));
    parts.push('<div class="doc-sub">' + esc(line2.join('　｜　')) + '</div>');
    return parts.join('');
  }

  /* ============================================================
   * 章节：摘要（KPI + 一句话结论）
   * ============================================================ */
  function secSummary(result, panels) {
    const d = result.data;
    const isVoyage = !!(d.ship && d.voyage);
    const etsSrc = isVoyage ? d.ets : d.etsAnnual;
    const feSrc = isVoyage ? d.fuelEu : d.fuelEuAnnual;
    const ciiSrc = isVoyage ? d.cii : d.ciiAnnual;

    const etsCost = etsSrc ? etsSrc.costEur : null;
    const fePenalty = feSrc ? (feSrc.penaltyEur || 0) : 0;
    const total = (etsCost || 0) + (fePenalty || 0);
    const ciiRating = ciiSrc ? (ciiSrc.rating || '不可用') : '不可用';

    const out = [];
    out.push('<h2>一、摘要</h2>');
    out.push('<div class="kpi">' +
      kpiCard('总合规成本', total, 'EUR') +
      kpiCard('ETS 成本', etsCost, 'EUR') +
      kpiCard('FuelEU 罚金', fePenalty, 'EUR') +
      kpiCard('CII 评级', ciiRating, ciiSrc && ciiSrc.ratio != null ? '比值 ' + Number(ciiSrc.ratio).toFixed(3) : '') +
      '</div>');

    // 一句话结论：由实际数值决定，不写模板话
    const points = [];
    if (feSrc && feSrc.compliant === false) {
      points.push('FuelEU 强度 <b>' + num(feSrc.intensity, 'gCO2eq/MJ') +
        '</b> 高于当年限值 <b>' + num(feSrc.limit, 'gCO2eq/MJ') + '</b>，产生赤字 ' +
        num(feSrc.deficitVlsfoe, 'tVLSFOe') + '，须按罚金 / 换燃料 / 池化之一履约。');
    } else if (feSrc && feSrc.compliant === true) {
      points.push('FuelEU 合规，合规余额 ' + num(feSrc.balanceG, 'gCO2eq') +
        '，可在 DoC 签发前登记银行结转或参与池化。');
    }
    if (etsSrc && etsSrc.applicableT != null) {
      points.push('ETS 应缴配额 <b>' + num(etsSrc.applicableT, 'tCO2e') +
        '</b>（2026 年起含 CH<sub>4</sub> 与 N<sub>2</sub>O），按碳价折算 <b>' +
        num(etsSrc.costEur, 'EUR') + '</b>。');
    }
    if (ciiSrc) {
      if (ciiSrc.rating) {
        points.push('CII 评级 <b>' + esc(ciiSrc.rating) + '</b>（实际 ' +
          num(ciiSrc.attainedCii, '') + ' ÷ 要求 ' + num(ciiSrc.requiredCii, '') + ' = ' +
          num(ciiSrc.ratio, '') + '）。' +
          (ciiSrc.rating === 'E' ? 'E 级须在评级公布后 3 个月内提交纠正计划。'
            : ciiSrc.rating === 'D' ? 'D 级需跟踪前两年评级，连续三年触发纠正计划。'
            : '评级正常，无需纠正计划。'));
      } else {
        points.push('CII 评级不可用：' + esc(ciiSrc.unavailableReason || '参数缺失') + '。');
      }
    }
    if (points.length) {
      out.push('<p>' + points.join('</p><p>') + '</p>');
    }
    return out.join('');
  }

  function kpiCard(label, value, unit) {
    const v = (value == null) ? '—'
      : (typeof value === 'number'
        ? value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 2 })
        : String(value));
    return '<div><span class="k-label">' + esc(label) + '</span>' +
      '<span class="k-value">' + esc(v) + '</span>' +
      (unit ? '<span class="k-unit">' + esc(unit) + '</span>' : '') + '</div>';
  }

  /* ============================================================
   * 章节：三轨明细（复用 M1.3 的三栏结构）
   * ============================================================ */
  function secTracks(threePanel) {
    const out = [];
    out.push('<h2>二、三轨明细</h2>');

    const TITLES = {
      ets: '2.1 EU ETS（欧盟碳排放交易体系）',
      fuelEu: '2.2 FuelEU Maritime（燃料温室气体强度）',
      cii: '2.3 CII（碳强度指标）',
    };
    const FORMULAS = {
      ets: 'ETS 应缴 = CO_{2}e(AR5) × 年度纳入比例 × 航次计入份额 × (1 − 冰级减免)',
      fuelEu: 'FuelEU 强度 = \\frac{\\sum(WtW × 能量)|\\sum(能量)}　（按能量加权，非算术平均）',
      cii: 'CII 实际值 = \\frac{CO_{2}(g)|容量 × 距离(nm)}',
    };
    const SCOPE = {
      ets: '气体范围：2026 年起 CO<sub>2</sub> + CH<sub>4</sub> + N<sub>2</sub>O（GWP 用 AR5：28 / 265）。只算 TtW，不含上游。',
      fuelEu: '气体范围：WtW，含上游 WtT（GWP 用 AR4：25 / 298）。覆盖推进 + 辅机 + 停泊。',
      cii: '气体范围：只算 CO<sub>2</sub>。分母为容量 × 距离，与排放量纲不同。',
    };

    if (!threePanel || !threePanel.ok) {
      out.push('<p>三栏数据不可用。</p>');
      return out.join('');
    }

    threePanel.data.panels.forEach(function (p) {
      out.push('<h3>' + esc(TITLES[p.id] || p.title) + '</h3>');

      // 主值
      if (p.headline) {
        out.push('<p><b>' + esc(p.headline.label || '主值') + '：</b>' +
          esc(p.headline.display) + '</p>');
      }

      // 明细表
      if (p.metrics && p.metrics.length) {
        out.push('<table><colgroup><col style="width:34%"><col style="width:22%">' +
          '<col style="width:16%"><col style="width:28%"></colgroup>' +
          '<thead><tr><th>指标</th><th class="num">数值</th><th class="c">单位</th><th>说明</th></tr></thead><tbody>');
        p.metrics.forEach(function (m) {
          out.push('<tr><td>' + esc(m.label) + '</td>' +
            '<td class="num">' + esc(m.display) + '</td>' +
            '<td class="c">' + esc(m.unit || '—') + '</td>' +
            '<td>' + clean(m.missing ? '无数据' : (m.note || '')) + '</td></tr>');
        });
        out.push('</tbody></table>');
      }

      // 状态与公式
      if (p.note) out.push('<p>' + clean(p.note) + '</p>');
      if (FORMULAS[p.id]) out.push(fx(FORMULAS[p.id]));
      if (SCOPE[p.id]) out.push('<p style="font-size:9pt;color:#555">' + SCOPE[p.id] + '</p>');
    });

    return out.join('');
  }

  /* ============================================================
   * 章节：计算口径
   * ============================================================ */
  function secMethod() {
    const out = [];
    out.push('<h2>三、计算口径</h2>');
    out.push('<p>三条轨道的口径不同，混用会让其中一条轨系统性偏差。以下是本报告采用的口径：</p>');
    out.push(fx('TtW = CO_{2} + GWP(CH_{4}) × CH_{4} + GWP(N_{2}O) × N_{2}O　（燃料燃烧阶段）'));
    out.push(fx('WtW = WtT + TtW　（含燃料上游开采、炼制、运输）'));
    out.push(fx('FuelEU 能量 = 燃料质量 × 低位热值（LCV）'));
    out.push(fx('赤字 = \\frac{max(0, −合规余额)|41000 × 1000}　（1 tVLSFOe = 41000 MJ）'));
    out.push('<p>三套 GWP 口径：ETS 用 AR5（CH<sub>4</sub>=28，N<sub>2</sub>O=265）；' +
      'FuelEU 用 AR4（CH<sub>4</sub>=25，N<sub>2</sub>O=298）；CII 只算 CO<sub>2</sub>。' +
      '同一吨甲烷在两套口径下权重相差约 12%，混用会系统性偏差。</p>');

    // 市场数据时效 —— 写明这次计算用的碳价/油价是哪天的、哪来的（用户要求）
    if (typeof window !== 'undefined' && window.MarketLive && window.MarketLive.text) {
      out.push('<p><b>市场数据时效</b>：' + esc(window.MarketLive.text()) + '。</p>');
    } else if (typeof DATA !== 'undefined' && DATA.regParams && DATA.regParams.market) {
      const m0 = DATA.regParams.market;
      out.push('<p><b>市场数据时效</b>：EUA €' + m0.euaPriceEur + '/t（' +
        (m0.euaPriceAsOf || '—') + '）· 燃料价格静态参考（' +
        (((m0.fuelPrices || {}).asOf) || '—') + '）。</p>');
    }
    return out.join('');
  }

  /* ============================================================
   * 章节：计算轨迹（复用 M1.4）
   * ============================================================ */
  function secTrace(traceRes, maxNodes) {
    const out = [];
    out.push('<h2>四、计算轨迹</h2>');
    out.push('<p>报告中每个数值都可回溯到「读了哪些字段 → 用了什么公式 → 得什么值」。' +
      '下表列出关键推导节点；完整的逐层展开见平台交互界面。</p>');

    if (!traceRes || !traceRes.ok) {
      out.push('<p>轨迹数据不可用。</p>');
      return out.join('');
    }

    // 取带公式的节点，按出现顺序，最多 maxNodes 条
    const all = traceRes.data.roots || [];
    const flat = [];
    (function walk(list) {
      list.forEach(function (n) {
        if (n.missing) return;
        flat.push(n);
        if (n.children) walk(n.children);
      });
    })(all);

    const withFormula = flat.filter(function (n) { return n.formula; });
    const take = withFormula.slice(0, maxNodes || 18);

    if (!take.length) {
      out.push('<p>没有带公式的轨迹节点。</p>');
      return out.join('');
    }

    out.push('<table><colgroup><col style="width:22%"><col style="width:19%">' +
      '<col style="width:33%"><col style="width:26%"></colgroup>' +
      '<thead><tr><th>节点</th><th class="num">数值</th><th>公式</th><th>数据来源</th></tr></thead><tbody>');
    take.forEach(function (n) {
      out.push('<tr><td>' + esc(n.label) + '</td>' +
        '<td class="num">' + esc(fmtVal(n.value)) + (n.unit ? '<br><span style="font-size:8pt;color:#888">' + esc(n.unit) + '</span>' : '') + '</td>' +
        '<td>' + clean(n.formula) + '</td>' +
        '<td style="font-size:8.5pt">' + clean(n.source || '—') + '</td></tr>');
    });
    out.push('</tbody></table>');
    out.push('<p style="font-size:9pt;color:#555">共 ' + flat.length + ' 个轨迹节点，' +
      '其中 ' + withFormula.length + ' 个带公式；本表列出前 ' + take.length + ' 个。</p>');
    return out.join('');
  }

  function fmtVal(v) {
    if (v == null) return '—';
    const n = Number(v);
    if (Number.isNaN(n)) return String(v);
    if (Math.abs(n) >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
    if (Math.abs(n) >= 1) return n.toFixed(2);
    return n.toPrecision(4);
  }

  /* ============================================================
   * 章节：假设披露（复用 M1.5）
   * ============================================================ */
  function secAssumptions(assumeRes) {
    const out = [];
    out.push('<h2>五、假设披露</h2>');
    out.push('<p>凡是用户没填、由系统补的，都在下面列出。' +
      '<b>标注为「市场参考值」的项，正式决策前请按当日行情覆盖。</b></p>');

    if (!assumeRes || !assumeRes.ok) {
      out.push('<p>假设数据不可用。</p>');
      return out.join('');
    }

    const D = assumeRes.data;
    // 只列 indicative 与 engineering 两级（regulatory / verified 不提示）
    const show = D.list.filter(function (a) {
      return a.confidence === 'indicative' || a.confidence === 'engineering';
    });

    out.push('<table><colgroup><col style="width:20%"><col style="width:16%">' +
      '<col style="width:12%"><col style="width:28%"><col style="width:24%"></colgroup>' +
      '<thead><tr><th>假设</th><th class="num">取值</th><th class="c">置信度</th>' +
      '<th>来源</th><th>影响</th></tr></thead><tbody>');
    show.forEach(function (a) {
      out.push('<tr><td>' + esc(a.label) + '</td>' +
        '<td class="num">' + esc(a.display) + '</td>' +
        '<td class="c">' + esc(a.confidence === 'indicative' ? '市场参考' : '工程标定') + '</td>' +
        '<td>' + clean(a.source || '—') + '</td>' +
        '<td>' + esc((a.usedBy || []).join('、') || '—') + '</td></tr>');
    });
    out.push('</tbody></table>');

    if (D.needDisclose.length) {
      out.push('<div class="callout warn"><b>需按当日行情覆盖：</b>' +
        D.needDisclose.map(function (a) { return esc(a.label) + '（' + esc(a.display) + '）'; }).join('、') +
        '。这些是市场参考值，不改就可能与实际差很多。</div>');
    }

    const uneditable = D.uneditable || [];
    if (uneditable.length) {
      out.push('<p style="font-size:9pt;color:#555">以下为法规值，不可修改：' +
        uneditable.map(function (a) { return esc(a.label); }).join('、') + '。</p>');
    }

    return out.join('');
  }

  /* ============================================================
   * 章节：免责
   * ============================================================ */
  function secDisclaimer(extra) {
    const out = [];
    out.push('<h2>六、免责声明</h2>');
    out.push('<div class="callout"><b>本报告为规划口径，不构成合规意见。</b><br>' +
      '报告中的航距为规划航距（与 MRV 实测距离通常差 2%—8%）；' +
      '船舶参数来自公开资料或吨位推算，与实船可能存在偏差；' +
      '市场参数（碳价、燃料价格、汇率）取自行情快照（来源与时点见「三、计算口径」的市场数据时效），非交易所逐笔实时报价。' +
      '正式申报须以验证方核定为准。</div>');
    if (extra) out.push(extra);
    return out.join('');
  }

  /* ============================================================
   * M4.1 单船报告
   * ============================================================ */
  Core.implement('M4.1', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 取结果 ---------- */
    let result = i.result || null;
    if (result && result.ok !== undefined) {
      if (!result.ok) {
        return Core.err('M4.1', 'BAD_INPUT', '传入的结果是失败的：' + (result.message || ''));
      }
    } else if (result && result.data) {
      result = { ok: true, data: result.data };
    }
    if (!result || !result.data) {
      return Core.err('M4.1', 'BAD_INPUT',
        '需要 result（M1.1 或 M1.2 的成功返回）', {
          expected: 'result: Core.run("M1.2", {...})',
        });
    }

    const d = result.data;
    if (!(d.ship && d.voyage) && !(d.vessel && d.period)) {
      return Core.err('M4.1', 'UPSTREAM_FAILED',
        '无法识别结果结构（需要 M1.1 单航次或 M1.2 年度）', {
          gotKeys: Object.keys(d),
        });
    }

    const B = readBase(result, i.vessel);

    T.add({
      id: 'in.source', label: '数据来源', value: B.isVoyage ? 'M1.1 单航次' : 'M1.2 年度',
      unit: null, source: 'result.data 结构识别',
    });
    T.add({
      id: 'in.ship', label: '船舶', value: B.category + ' / ' + Number(B.size).toLocaleString() + ' ' + B.sizeBasis,
      unit: null, source: 'result.data.ship / vessel',
    });
    T.add({
      id: 'in.year', label: '报告期', value: B.year, unit: '年',
      source: 'result.data.voyage.year / period.year',
    });

    /* ---------- 2. 取配套数据 ---------- */
    // 三栏（M1.3）
    const threePanel = Core.run('M1.3', { result: result });
    // 轨迹（M1.4）
    const traceRes = Core.run('M1.4', { result: result, depth: 3 });
    // 假设（M1.5）
    const assumeCtx = {
      year: B.year, fuel: B.fuel, routeId: B.routeId,
      capacity: B.size, buildYear: B.buildYear,
    };
    const assumeRes = Core.run('M1.5', { context: assumeCtx });

    if (!threePanel.ok) warnings.push({ level: 'warn', text: '三栏结构不可用：' + threePanel.message });
    if (!traceRes.ok) warnings.push({ level: 'warn', text: '轨迹不可用：' + traceRes.message });
    if (!assumeRes.ok) warnings.push({ level: 'warn', text: '假设清单不可用：' + assumeRes.message });

    T.add({
      id: 'in.deps', label: '配套模块', value: [threePanel.ok, traceRes.ok, assumeRes.ok].filter(Boolean).length + '/3',
      unit: null, source: 'M1.3 / M1.4 / M1.5',
      note: '报告只组织内容，不重算数值',
    });

    /* ---------- 3. 组装章节 ---------- */
    const want = Array.isArray(i.sections) && i.sections.length ? i.sections : null;
    function has(id) { return !want || want.indexOf(id) >= 0; }

    const sections = [];
    const htmlParts = [];

    // 标题区总是有
    htmlParts.push(secHeader(B));

    if (has('summary')) {
      sections.push({ id: 'summary', title: '一、摘要' });
      htmlParts.push(secSummary(result, threePanel));
    }
    if (has('tracks')) {
      sections.push({ id: 'tracks', title: '二、三轨明细' });
      htmlParts.push(secTracks(threePanel));
    }
    if (has('method')) {
      sections.push({ id: 'method', title: '三、计算口径' });
      htmlParts.push(secMethod());
    }
    if (has('trace')) {
      sections.push({ id: 'trace', title: '四、计算轨迹' });
      htmlParts.push(secTrace(traceRes, i.maxTraceNodes));
    }
    if (has('assumptions')) {
      sections.push({ id: 'assumptions', title: '五、假设披露' });
      htmlParts.push(secAssumptions(assumeRes));
    }
    sections.push({ id: 'disclaimer', title: '六、免责声明' });
    htmlParts.push(secDisclaimer());

    T.add({
      id: 'out.sections', label: '章节数', value: sections.length, unit: '章',
      formula: sections.map(function (s) { return s.id; }).join(' → '),
      source: 'inputs.sections' + (want ? '（按指定过滤）' : '（全部）'),
    });

    const bodyHtml = htmlParts.join('\n');

    /* ---------- 4. 自检：文档里不该有 Unicode 上下标 ---------- */
    const audit = Formula.audit(bodyHtml);
    if (!audit.clean) {
      warnings.push({
        level: 'warn',
        text: '报告正文含 ' + audit.banned.length + ' 处 Unicode 上下标字符，可能在不同字体下渲染成方块',
      });
    }
    T.add({
      id: 'out.chars', label: '正文字符数', value: bodyHtml.length, unit: '字符',
      formula: 'HTML 长度',
      source: '计算',
      note: audit.clean ? '无 Unicode 上下标' : ('含 ' + audit.banned.length + ' 处 Unicode 上下标'),
    });

    /* ---------- 5. 轨迹自检 ---------- */
    const tAudit = T.audit();
    if (tAudit.dangling.length) {
      warnings.push({ level: 'warn', text: `M4.1 自身轨迹有 ${tAudit.dangling.length} 处悬空引用` });
    }

    /* ---------- 6. 返回 ---------- */
    return {
      document: {
        title: '碳舵 CarbonHelm · 单船合规报告',
        subtitle: [B.category, Number(B.size).toLocaleString() + ' ' + B.sizeBasis,
                   B.routeName, B.year + ' 年度'].filter(Boolean).join('　｜　'),
        html: '<div class="m41-doc">\n' + bodyHtml + '\n</div>',
        bodyHtml: bodyHtml,
        sections: sections,
      },
      sections: sections,
      meta: {
        source: B.isVoyage ? 'voyage' : 'annual',
        vessel: {
          category: B.category, size: B.size, sizeBasis: B.sizeBasis,
          buildYear: B.buildYear, smcr: B.smcr, vDesign: B.vDesign,
        },
        route: { id: B.routeId, name: B.routeName, distanceNm: B.distanceNm },
        fuel: B.fuel,
        year: B.year,
        voyages: B.voyages,
        fuelTotalT: B.fuelTotal,
        // 便于外部核对：报告里的关键数字
        keyFigures: (function () {
          const isV = !!d.ship;
          const etsSrc = isV ? d.ets : d.etsAnnual;
          const feSrc = isV ? d.fuelEu : d.fuelEuAnnual;
          const ciiSrc = isV ? d.cii : d.ciiAnnual;
          return {
            etsCostEur: etsSrc ? etsSrc.costEur : null,
            etsApplicableT: etsSrc ? etsSrc.applicableT : null,
            feIntensity: feSrc ? feSrc.intensity : null,
            feLimit: feSrc ? feSrc.limit : null,
            feDeficitVlsfoe: feSrc ? feSrc.deficitVlsfoe : null,
            fePenaltyEur: feSrc ? feSrc.penaltyEur : null,
            ciiRating: ciiSrc ? ciiSrc.rating : null,
            ciiRatio: ciiSrc ? ciiSrc.ratio : null,
          };
        })(),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  /* ============================================================
   * 报告公共工具（供 M4.2 / M4.3 复用，避免各写一套）
   *
   * 这几个函数解决的问题在 M4.1 里都踩过坑：
   *   esc    —— 转义，防止数据里的尖括号破坏 HTML
   *   clean  —— 转义 + 把引擎 trace 里的 **强调** 转成粗体
   *             （不处理的话报告里会原样印出星号）
   *   fx     —— 公式块，交给 Formula.render
   *   num    —— 数字等宽 + 单位小字
   *   kpi    —— KPI 卡片
   * ============================================================ */
  window.Report = {
    esc: esc,
    clean: clean,
    fx: fx,
    num: num,
    kpi: kpiCard,
    fmtVal: fmtVal,
  };

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M4] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
