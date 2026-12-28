/**
 * engine/m4b.js —— 模块 4 · M4.2 对比报告
 *
 * 职责：把两个方案的对比结果组织成一份可打印的报告。
 *
 * 【数据全部来自 M2，不重算】
 *   并排对比  ← M2.2 的 rows（8 个维度、三档阈值、优劣判定）
 *   差异高亮  ← M2.3 的 sorted（改善/恶化/权衡、图标与配色）
 * 报告层只做取舍与排版，不重新比较任何数字——
 * 否则会出现「报告里的结论和界面上的不一致」。
 *
 * 【三档阈值的措辞要小心】
 * 差异 <1% 是噪声，报告里不能写成「A 比 B 好」；
 * 只有 >5% 才用「显著」；中间档只能说「有差异」。
 * 这套措辞直接取 M2.2 的 level 字段，不自己判断。
 */
(function () {
  'use strict';

  const R = window.Report;

  /* ============================================================
   * 章节：标题区
   * ============================================================ */
  function secHeader(cmp) {
    const a = cmp.a ? cmp.a.name : '方案 A';
    const b = cmp.b ? cmp.b.name : '方案 B';
    const out = [];
    out.push('<h1>碳舵 CarbonHelm · 方案对比报告</h1>');
    out.push('<div class="doc-sub">' +
      R.esc(a) + '　<b>vs</b>　' + R.esc(b) +
      '　｜　' + cmp.rows.length + ' 个对比维度　｜　生成于 ' +
      R.esc(new Date().toISOString().slice(0, 10)) + '</div>');
    return out.join('');
  }

  /* ============================================================
   * 章节：摘要
   * ============================================================ */
  function secSummary(cmp, hl) {
    const out = [];
    out.push('<h2>一、结论</h2>');

    // KPI：三个不同性质的事实，不是三个分数
    const imp = hl ? hl.rows.filter(function (x) { return x.level === 'improved'; }).length : 0;
    const wor = hl ? hl.rows.filter(function (x) { return x.level === 'worsened'; }).length : 0;
    const noise = hl ? hl.rows.filter(function (x) { return x.level === 'negligible'; }).length : 0;

    out.push('<div class="kpi">' +
      R.kpi('显著改善', imp, '项') +
      R.kpi('显著恶化', wor, '项') +
      R.kpi('无实质差异', noise, '项') +
      R.kpi('总体判定', cmp.verdict ? cmp.verdict.label : '—', '') +
      '</div>');

    // 结论文字直接取 M2.2 的表述，不自己造句
    out.push('<p><b>' + R.clean(cmp.verdict ? cmp.verdict.note : '') + '</b></p>');

    if (hl && hl.summary) {
      out.push('<p>' + R.clean(hl.summary.headline) + '</p>');
      if (hl.summary.points && hl.summary.points.length) {
        out.push('<ul class="tight">' +
          hl.summary.points.map(function (p) { return '<li>' + R.clean(p) + '</li>'; }).join('') +
          '</ul>');
      }
      if (hl.summary.caution && hl.summary.caution.length) {
        out.push('<div class="callout warn">' +
          hl.summary.caution.map(function (c) { return R.clean(c); }).join('<br>') + '</div>');
      }
    }

    return out.join('');
  }

  /* ============================================================
   * 章节：并排对比表（取 M2.2 的 rows）
   * ============================================================ */
  function secCompare(cmp) {
    const out = [];
    out.push('<h2>二、并排对比</h2>');
    out.push('<p>差异档位：<b>噪声</b>（&lt;1%，不判优劣）、<b>有差异</b>（1%—5%）、' +
      '<b>显著</b>（&gt;5%）。数字列右对齐并等宽，便于逐行核对。</p>');

    out.push('<table><colgroup>' +
      '<col style="width:18%"><col style="width:17%"><col style="width:17%">' +
      '<col style="width:22%"><col style="width:26%"></colgroup>' +
      '<thead><tr><th>指标</th>' +
      '<th class="num">' + R.esc(cmp.a ? cmp.a.name : 'A') + '</th>' +
      '<th class="num">' + R.esc(cmp.b ? cmp.b.name : 'B') + '</th>' +
      '<th class="num">差异</th><th>判定</th></tr></thead><tbody>');

    cmp.rows.forEach(function (r) {
      const levelText = levelWord(r.level);
      out.push('<tr>' +
        '<td>' + R.esc(r.label) + '</td>' +
        '<td class="num">' + R.esc(r.a ? r.a.display : '—') + '</td>' +
        '<td class="num">' + R.esc(r.b ? r.b.display : '—') + '</td>' +
        '<td class="num">' + R.esc(r.diff ? r.diff.display : '—') + '</td>' +
        '<td>' + R.esc(levelText) + (r.note ? '；' + R.clean(r.note) : '') + '</td>' +
        '</tr>');
    });
    out.push('</tbody></table>');

    return out.join('');
  }

  function levelWord(lv) {
    if (lv === 'notable') return '显著';
    if (lv === 'normal') return '有差异';
    if (lv === 'negligible') return '噪声';
    if (lv === 'na') return '不可比';
    return lv || '—';
  }

  /* ============================================================
   * 章节：差异高亮（取 M2.3 的 sorted）
   * ============================================================ */
  function secHighlight(hl) {
    const out = [];
    out.push('<h2>三、差异解读</h2>');

    if (!hl) {
      out.push('<p>差异高亮数据不可用。</p>');
      return out.join('');
    }

    out.push('<p>以 <b>' + R.esc(hl.focus.toUpperCase()) + '</b> 为基准判定改善与恶化。' +
      '按显著性排序，先看影响最大的。</p>');

    const shown = hl.sorted.filter(function (x) { return x.level !== 'missing'; });
    if (!shown.length) {
      out.push('<p>没有可比维度。</p>');
      return out.join('');
    }

    out.push('<table><colgroup>' +
      '<col style="width:14%"><col style="width:18%"><col style="width:19%">' +
      '<col style="width:20%"><col style="width:29%"></colgroup>' +
      '<thead><tr><th class="c">判定</th><th>指标</th>' +
      '<th class="num">差异</th><th class="c">档位</th><th>说明</th></tr></thead><tbody>');
    shown.forEach(function (x) {
      out.push('<tr>' +
        '<td class="c">' + R.esc(x.mark.icon) + ' ' + R.esc(x.mark.text) + '</td>' +
        '<td>' + R.esc(x.label) + '</td>' +
        '<td class="num">' + R.esc(x.diff ? x.diff.display : '—') + '</td>' +
        '<td class="c">' + R.esc(levelWord(x.level === 'improved' || x.level === 'worsened'
          ? 'notable' : x.level)) + '</td>' +
        '<td>' + R.clean(x.advice) + '</td>' +
        '</tr>');
    });
    out.push('</tbody></table>');

    // 权衡单独强调
    if (hl.tradeoff && hl.tradeoff.has) {
      out.push('<div class="callout warn"><b>这是权衡，不是优劣：</b><br>' +
        R.clean(hl.tradeoff.text) + '</div>');
    }

    return out.join('');
  }

  /* ============================================================
   * 章节：输入差异（哪些参数变了）
   * ============================================================ */
  function secInputs(cmp) {
    const out = [];
    out.push('<h2>四、输入差异</h2>');

    const diffs = cmp.inputDiff || [];
    if (!diffs.length) {
      out.push('<p>两个方案的输入完全相同——若结果有差异，说明是计算路径不同，请检查。</p>');
      return out.join('');
    }

    out.push('<p>对比只改了以下 ' + diffs.length + ' 个输入，其余全部锁定：</p>');
    out.push('<table><colgroup><col style="width:26%"><col style="width:37%">' +
      '<col style="width:37%"></colgroup>' +
      '<thead><tr><th>输入项</th>' +
      '<th>' + R.esc(cmp.a ? cmp.a.name : 'A') + '</th>' +
      '<th>' + R.esc(cmp.b ? cmp.b.name : 'B') + '</th></tr></thead><tbody>');
    diffs.forEach(function (x) {
      out.push('<tr><td>' + R.esc(x.field) + '</td>' +
        '<td class="num">' + R.esc(x.a == null ? '—' : x.a) + '</td>' +
        '<td class="num">' + R.esc(x.b == null ? '—' : x.b) + '</td></tr>');
    });
    out.push('</tbody></table>');

    if (cmp.preset) {
      out.push('<p><b>对比类型：</b>' + R.esc(cmp.preset.label) +
        (cmp.preset.note ? '——' + R.clean(cmp.preset.note) : '') + '</p>');
      if (cmp.preset.watchOut) {
        out.push('<div class="callout"><b>注意：</b>' + R.clean(cmp.preset.watchOut) + '</div>');
      }
    }

    return out.join('');
  }

  /* ============================================================
   * 章节：口径说明
   * ============================================================ */
  function secRules() {
    const out = [];
    out.push('<h2>五、判定口径</h2>');
    out.push('<table><colgroup><col style="width:22%"><col style="width:78%"></colgroup>' +
      '<thead><tr><th>档位</th><th>含义</th></tr></thead><tbody>');
    out.push('<tr><td class="c">噪声</td><td>差异 &lt;1%，视为计算噪声，<b>不判优劣</b></td></tr>');
    out.push('<tr><td class="c">有差异</td><td>差异 1%—5%，有区别但不显著，不作为决策依据</td></tr>');
    out.push('<tr><td class="c">显著</td><td>差异 &gt;5%，是真正的改进或恶化</td></tr>');
    out.push('<tr><td class="c">权衡</td><td>一方在某些维度更优、另一方在另一些维度更优，<b>不判总体优劣</b></td></tr>');
    out.push('</tbody></table>');
    out.push('<p>引擎<b>不提供综合评分</b>——权重取决于船东的风险偏好与现金流状况，' +
      '应由使用者在界面上自行调整。本报告列出的是决策事实，不是建议。</p>');
    return out.join('');
  }

  /* ============================================================
   * 章节：免责
   * ============================================================ */
  function secDisclaimer() {
    return '<h2>六、免责声明</h2>' +
      '<div class="callout"><b>本报告为规划口径，不构成合规意见。</b><br>' +
      '两个方案的市场参数（碳价、燃料价格）取自同一时点，实际执行时可能变化；' +
      '航距为规划航距，与 MRV 实测通常差 2%—8%；' +
      '改装投资与融资成本未计入（除非报告中另有说明）。' +
      '正式决策须以验证方核定与商业谈判结果为准。</div>';
  }

  /* ============================================================
   * M4.2 对比报告
   * ============================================================ */
  Core.implement('M4.2', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 取对比结果 ---------- */
    let cmp = i.comparison || i.result || null;
    if (cmp && cmp.ok !== undefined) {
      if (!cmp.ok) {
        return Core.err('M4.2', 'BAD_INPUT', '传入的对比结果是失败的：' + (cmp.message || ''));
      }
      cmp = cmp.data;
    } else if (cmp && cmp.data) {
      cmp = cmp.data;
    }
    if (!cmp || !Array.isArray(cmp.rows)) {
      return Core.err('M4.2', 'BAD_INPUT',
        '需要 comparison（M2.2 的结果，含 rows）', {
          expected: 'comparison: Core.run("M2.2", {a, b})',
        });
    }

    T.add({
      id: 'in.compare', label: '对比维度', value: cmp.rows.length, unit: '项',
      source: 'M2.2 rows',
    });

    /* ---------- 2. 差异高亮（M2.3） ---------- */
    let hl = i.highlight || null;
    if (hl && hl.ok !== undefined) hl = hl.ok ? hl.data : null;
    if (!hl) {
      const rh = Core.run('M2.3', { comparison: cmp });
      if (rh.ok) hl = rh.data;
      else warnings.push({ level: 'warn', text: '差异高亮不可用：' + rh.message });
    }
    T.add({
      id: 'in.highlight', label: '差异高亮', value: hl ? '可用' : '不可用', unit: null,
      source: 'M2.3',
      note: hl ? (hl.rows.length + ' 行，基准 ' + hl.focus.toUpperCase()) : null,
    });

    /* ---------- 3. 组装章节 ---------- */
    const want = Array.isArray(i.sections) && i.sections.length ? i.sections : null;
    const has = (id) => !want || want.indexOf(id) >= 0;

    const sections = [];
    const parts = [];

    parts.push(secHeader(cmp));

    if (has('summary')) {
      sections.push({ id: 'summary', title: '一、结论' });
      parts.push(secSummary(cmp, hl));
    }
    if (has('compare')) {
      sections.push({ id: 'compare', title: '二、并排对比' });
      parts.push(secCompare(cmp));
    }
    if (has('highlight')) {
      sections.push({ id: 'highlight', title: '三、差异解读' });
      parts.push(secHighlight(hl));
    }
    if (has('inputs')) {
      sections.push({ id: 'inputs', title: '四、输入差异' });
      parts.push(secInputs(cmp));
    }
    if (has('rules')) {
      sections.push({ id: 'rules', title: '五、判定口径' });
      parts.push(secRules());
    }
    sections.push({ id: 'disclaimer', title: '六、免责声明' });
    parts.push(secDisclaimer());

    // 用户备注（可选）
    if (i.narrative) {
      sections.push({ id: 'narrative', title: '附：编制说明' });
      parts.push('<h2>附：编制说明</h2><div class="callout">' + R.clean(i.narrative) + '</div>');
    }

    T.add({
      id: 'out.sections', label: '章节数', value: sections.length, unit: '章',
      formula: sections.map(function (s) { return s.id; }).join(' → '),
      source: 'inputs.sections' + (want ? '（按指定过滤）' : '（全部）'),
    });

    const bodyHtml = parts.join('\n');

    /* ---------- 4. 自检 ---------- */
    const audit = Formula.audit(bodyHtml);
    if (!audit.clean) {
      warnings.push({
        level: 'warn',
        text: '报告正文含 ' + audit.banned.length + ' 处 Unicode 上下标字符',
      });
    }
    T.add({
      id: 'out.chars', label: '正文字符数', value: bodyHtml.length, unit: '字符',
      source: '计算',
      note: audit.clean ? '无 Unicode 上下标' : ('含 ' + audit.banned.length + ' 处'),
    });

    const tAudit = T.audit();
    if (tAudit.dangling.length) {
      warnings.push({ level: 'warn', text: `M4.2 自身轨迹有 ${tAudit.dangling.length} 处悬空引用` });
    }

    /* ---------- 5. 返回 ---------- */
    return {
      document: {
        title: '碳舵 CarbonHelm · 方案对比报告',
        subtitle: (cmp.a ? cmp.a.name : 'A') + ' vs ' + (cmp.b ? cmp.b.name : 'B'),
        html: '<div class="m42-doc">\n' + bodyHtml + '\n</div>',
        bodyHtml: bodyHtml,
        sections: sections,
      },
      sections: sections,
      meta: {
        a: cmp.a ? { id: cmp.a.id, name: cmp.a.name, source: cmp.a.source } : null,
        b: cmp.b ? { id: cmp.b.id, name: cmp.b.name, source: cmp.b.source } : null,
        dimensions: cmp.rows.length,
        verdict: cmp.verdict || null,
        inputDiffs: (cmp.inputDiff || []).length,
        preset: cmp.preset || null,
        // 便于外部核对
        keyFigures: {
          improved: hl ? hl.rows.filter(function (x) { return x.level === 'improved'; }).length : 0,
          worsened: hl ? hl.rows.filter(function (x) { return x.level === 'worsened'; }).length : 0,
          negligible: hl ? hl.rows.filter(function (x) { return x.level === 'negligible'; }).length : 0,
          tradeoff: hl ? !!(hl.tradeoff && hl.tradeoff.has) : false,
        },
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M4] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
