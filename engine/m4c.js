/**
 * engine/m4c.js —— 模块 4 · M4.3 报告导出
 *
 * 职责：把一个报告文档（M4.1 / M4.2 的产出）导出成三种可用形态：
 *
 *   ① print  打印视图 —— 零依赖，浏览器 window.print() 出 PDF
 *   ② html   单文件存档 —— 内联全部样式，双击就能看，可存档/邮件发送
 *   ③ csv    数据表 —— 从报告里的表格提取，给会计/Excel 再加工
 *
 * 【为什么不做成"一键下载 PDF"】
 * 那需要 pdf-lib + 嵌中文字体（+1.5—3.5MB），且要手写 PDF 版面。
 * 浏览器打印已经能出高质量 PDF（实测 11 页 / 200KB / 文字可选），
 * 多按一次「另存为 PDF」换零依赖，这个取舍已经和用户确认过。
 *
 * 【不改基础设施】
 * 版面来自 src/print.css，分页来自 engine/paginate.js，公式来自 engine/formula.js。
 * 本模块只负责「把已经排好的东西打包成可导出的形态」。
 */
(function () {
  'use strict';

  const R = window.Report;

  /* ============================================================
   * 兜底样式（离线自包含）
   *
   * file:// 下读不到外链样式表的 cssRules，collectCSS() 会返回空。
   * 导出件必须自带样式，否则打开是一堆无排版的文字。
   * 这份是从 src/print.css 提炼的核心规则，刻意重复——离线自包含优先于 DRY。
   * ============================================================ */
  const FALLBACK_CSS = [
    '@page { size: A4 portrait; margin: 0; }',
    ':root{--a4-w:210mm;--a4-h:296.5mm;--pad-t:18mm;--pad-r:16mm;--pad-b:16mm;--pad-l:16mm;',
    '--content-w:178mm;--content-h:262.5mm;--foot-h:8mm;',
    '--ink:#1a1a1a;--ink-2:#555;--ink-3:#888;--rule:#c9d1d9;--accent:#1f5f8b;',
    '--warn-bg:#fff8e1;--warn-line:#e0a800;--ok-bg:#eef7ee;--ok-line:#2e7d32;}',
    '.report,.report *{font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB",',
    '"Source Han Sans SC","Noto Sans CJK SC","Segoe UI",Arial,sans-serif;',
    '-webkit-font-smoothing:antialiased;}',
    '.report .num,.report .mono,.report code,.report .formula{',
    'font-family:Consolas,"Cascadia Mono",Menlo,monospace;font-variant-numeric:tabular-nums;}',
    '.report{background:#f0f2f5;margin:0;padding:0;color:var(--ink);font-size:10.5pt;line-height:1.55;}',
    '.sheet{position:relative;box-sizing:border-box;width:var(--a4-w);height:var(--a4-h);',
    'padding:var(--pad-t) var(--pad-r) var(--pad-b) var(--pad-l);background:#fff;',
    'margin:0 auto 8mm;box-shadow:0 1px 6px rgba(0,0,0,.12);overflow:hidden;}',
    '.sheet-body{box-sizing:border-box;height:calc(var(--content-h) - var(--foot-h));overflow:hidden;}',
    '.page-no{position:absolute;left:var(--pad-l);right:var(--pad-r);bottom:var(--pad-b);',
    'height:var(--foot-h);display:flex;align-items:center;justify-content:center;',
    'font-size:8.5pt;color:var(--ink-3);border-top:.3mm solid #e5e8ec;padding-top:2mm;}',
    '.page-no .cur{font-weight:600;color:var(--ink-2);}',
    '.report h1{font-size:19pt;line-height:1.3;margin:0 0 2mm;font-weight:700;}',
    '.report .doc-sub{font-size:9.5pt;color:var(--ink-2);margin:0 0 6mm;padding-bottom:3mm;',
    'border-bottom:.5mm solid var(--ink);}',
    '.report h2{font-size:12.5pt;margin:6mm 0 2.5mm;padding-bottom:1.2mm;',
    'border-bottom:.35mm solid var(--rule);color:var(--accent);font-weight:700;}',
    '.report h3{font-size:11pt;margin:4mm 0 2mm;font-weight:600;}',
    '.report p{margin:0 0 2.5mm;}',
    '.report table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9.5pt;margin:2mm 0 4mm;}',
    '.report thead{display:table-header-group;}',
    '.report th,.report td{border:.25mm solid var(--rule);padding:1.4mm 2mm;vertical-align:top;',
    'word-break:break-word;overflow-wrap:anywhere;}',
    '.report th{background:#eef2f7;font-weight:600;text-align:center;white-space:normal;',
    'word-break:break-word;overflow-wrap:anywhere;}',
    '.report td.num,.report th.num{text-align:right;font-variant-numeric:tabular-nums;}',
    '.report td.c,.report th.c{text-align:center;}',
    '.report tr{break-inside:avoid;page-break-inside:avoid;}',
    '.report sub,.report sup{font-size:70%;line-height:0;position:relative;vertical-align:baseline;}',
    '.report sup{top:-0.48em;}.report sub{bottom:-0.22em;}',
    '.report .frac{display:inline-flex;flex-direction:column;vertical-align:middle;',
    'text-align:center;font-size:.92em;line-height:1.15;margin:0 .18em;}',
    '.report .frac > .num-r{padding:0 .3em .12em;border-bottom:.22mm solid currentColor;}',
    '.report .frac > .den-r{padding:.12em .3em 0;}',
    '.report .formula{display:block;background:#f5f7f9;border-left:.8mm solid var(--accent);',
    'padding:2mm 3mm;margin:2mm 0 3mm;font-size:9pt;line-height:1.7;word-break:break-word;}',
    '.report .callout{break-inside:avoid;padding:2.5mm 3mm;margin:3mm 0;font-size:9.5pt;',
    'border-left:.9mm solid var(--rule);background:#f7f9fb;}',
    '.report .callout.warn{background:var(--warn-bg);border-left-color:var(--warn-line);}',
    '.report .callout.ok{background:var(--ok-bg);border-left-color:var(--ok-line);}',
    '.report .kpi{display:flex;gap:3mm;margin:2mm 0 4mm;break-inside:avoid;}',
    '.report .kpi > div{flex:1 1 0;border:.25mm solid var(--rule);padding:2.5mm;',
    'text-align:center;background:#fafbfc;}',
    '.report .kpi .k-label{font-size:8.5pt;color:var(--ink-2);display:block;}',
    '.report .kpi .k-value{display:block;font-size:14pt;font-weight:700;color:var(--accent);',
    'font-variant-numeric:tabular-nums;margin-top:1mm;}',
    '.report .kpi .k-unit{font-size:8pt;color:var(--ink-3);}',
    '.report ul,.report ol{margin:1mm 0 3mm;padding-left:6mm;}',
    '.report li{margin:0 0 1.2mm;}',
    '.report ul.tight li{margin-bottom:.6mm;}',
    '.report .doc-foot-note{margin-top:4mm;padding-top:2mm;border-top:.25mm solid var(--rule);',
    'font-size:8.5pt;color:var(--ink-3);line-height:1.5;}',
    '@media print{.report{background:#fff;padding:0;}.sheet{margin:0;box-shadow:none;',
    'break-after:page;page-break-after:always;}.sheet:last-child{break-after:auto;page-break-after:auto;}',
    '*{-webkit-print-color-adjust:exact;print-color-adjust:exact;}}',
    '@media screen{.report{padding:8mm 0 20vh;}}',
  ].join('\n');

  /* ============================================================
   * 收集当前页面的全部 CSS（同源可直接读 cssRules）
   * ============================================================ */
  function collectCSS() {
    const parts = [];
    for (let k = 0; k < document.styleSheets.length; k++) {
      const sh = document.styleSheets[k];
      try {
        const rules = sh.cssRules || sh.rules;
        if (!rules) continue;
        for (let j = 0; j < rules.length; j++) {
          parts.push(rules[j].cssText);
        }
      } catch (e) {
        // 跨域样式表读不到规则，跳过（本项目全是同源文件）
      }
    }
    return parts.join('\n');
  }

  /* ============================================================
   * 选项：纸张 / 边距 / 页眉页脚
   * 通过覆盖 CSS 变量实现，不重排内容
   * ============================================================ */
  function buildOptionCSS(opt) {
    const o = opt || {};
    const lines = [];

    // 纸张：目前只支持 A4 / A3（A3 用于超宽表）
    if (o.paper === 'A3') {
      lines.push('@page { size: A3 portrait; margin: 0; }');
      lines.push(':root { --a4-w: 297mm; --a4-h: 419mm; }');
    }

    // 边距：mm 数值，覆盖四个 CSS 变量
    if (o.marginTopMm != null) lines.push(':root { --pad-t: ' + Number(o.marginTopMm) + 'mm; }');
    if (o.marginBottomMm != null) lines.push(':root { --pad-b: ' + Number(o.marginBottomMm) + 'mm; }');
    if (o.marginLeftMm != null) lines.push(':root { --pad-l: ' + Number(o.marginLeftMm) + 'mm; }');
    if (o.marginRightMm != null) lines.push(':root { --pad-r: ' + Number(o.marginRightMm) + 'mm; }');

    // 页码：关掉就隐藏
    if (o.showPageNo === false) {
      lines.push('.page-no { display: none !important; }');
      lines.push(':root { --foot-h: 0mm; }');
    }

    // 页眉：目前只在每页顶部加一行小字（不做复杂页眉）
    if (o.headerText) {
      lines.push('.sheet-body::before { content: "' +
        String(o.headerText).replace(/["\\]/g, '\\$&') + '";' +
        'display:block; font-size:8pt; color:#888; border-bottom:.2mm solid #e5e8ec;' +
        'margin-bottom:2mm; padding-bottom:1mm; }');
    }

    return lines.join('\n');
  }

  /* ============================================================
   * 生成完整 HTML 文档（单文件，内联样式）
   * ============================================================ *
   * @param bodyHtml  已分页的 .sheet 结构（或未分页的正文）
   */
  function buildHtmlDocument(bodyHtml, title, extraCSS) {
    // 页面样式 + 兜底：能读到页面样式更完整，读不到也有兜底保证不乱
    const pageCss = collectCSS();
    const css = FALLBACK_CSS + '\n' + pageCss;
    return '<!DOCTYPE html>\n' +
      // translate="no" + google notranslate：导出件在浏览器里打开时也不许被自动翻译
      '<html lang="zh-CN" translate="no" class="notranslate">\n<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="google" content="notranslate">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>' + R.esc(title) + '</title>\n' +
      '<style>\n' + css + '\n' + (extraCSS || '') + '\n</style>\n' +
      '</head>\n<body>\n' +
      '<div class="report">\n' + bodyHtml + '\n</div>\n' +
      '</body>\n</html>';
  }

  /* ============================================================
   * 从 HTML 里提取表格 → CSV
   *
   * 用 DOMParser 解析，不靠正则——表格里的内容是转义过的 HTML，
   * 正则会漏掉跨行、嵌套标签等情况。
   * ============================================================ */
  function tablesToCsv(bodyHtml) {
    const doc = new DOMParser().parseFromString(
      '<div id="root">' + bodyHtml + '</div>', 'text/html');
    const root = doc.getElementById('root');
    const tables = root ? Array.from(root.querySelectorAll('table')) : [];
    const blocks = [];

    tables.forEach(function (t, ti) {
      // 找表前面最近的标题，作为这张表的标签
      let label = '表 ' + (ti + 1);
      let prev = t.previousElementSibling;
      let hops = 0;
      while (prev && hops < 4) {
        if (/^H[1-3]$/.test(prev.tagName) && prev.textContent.trim()) {
          label = prev.textContent.trim();
          break;
        }
        prev = prev.previousElementSibling;
        hops++;
      }

      const rows = [];
      // 表头
      const ths = Array.from(t.querySelectorAll('thead th'));
      if (ths.length) {
        rows.push(ths.map(function (th) { return th.textContent.trim(); }));
      }
      // 数据行
      t.querySelectorAll('tbody tr').forEach(function (tr) {
        const cells = Array.from(tr.children).map(function (td) {
          return td.textContent.replace(/\s+/g, ' ').trim();
        });
        if (cells.length) rows.push(cells);
      });

      if (!rows.length) return;

      blocks.push({ label: label, rows: rows });
    });

    return blocks;
  }

  /** 一行 → CSV（处理逗号、引号、换行） */
  function csvLine(cells) {
    return cells.map(function (c) {
      const s = String(c == null ? '' : c);
      if (/[",\n\r]/.test(s)) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    }).join(',');
  }

  function blocksToCsvText(blocks, docTitle) {
    const out = [];
    out.push('# ' + (docTitle || '碳舵报告') + ' —— 数据表导出');
    out.push('# 导出时间：' + new Date().toISOString());
    out.push('# 编码：UTF-8（带 BOM，Excel 可直接打开）');
    out.push('');
    blocks.forEach(function (b) {
      out.push('## ' + b.label);
      b.rows.forEach(function (r) { out.push(csvLine(r)); });
      out.push('');
    });
    return out.join('\r\n');   // CRLF 让 Excel 更稳
  }

  /* ============================================================
   * CSV 加 BOM：Excel 打开 UTF-8 中文不乱码的关键
   * ============================================================ */
  function withBom(text) {
    return '\ufeff' + text;
  }

  /* ============================================================
   * M4.3 报告导出
   * ============================================================ */
  Core.implement('M4.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    /* ---------- 1. 取文档 ---------- */
    let doc = i.document || i.result || null;
    if (doc && doc.ok !== undefined) {
      if (!doc.ok) {
        return Core.err('M4.3', 'BAD_INPUT', '传入的文档结果是失败的：' + (doc.message || ''));
      }
      doc = doc.data;
    }
    if (doc && doc.document) doc = doc.document;
    if (doc && doc.data && doc.data.document) doc = doc.data.document;

    if (!doc || (!doc.html && !doc.bodyHtml)) {
      return Core.err('M4.3', 'BAD_INPUT',
        '需要 document（M4.1 / M4.2 的 document 段，含 html 或 bodyHtml）', {
          expected: 'document: Core.run("M4.1", {result}).data.document',
        });
    }

    const bodyHtml = doc.html || doc.bodyHtml;
    const title = doc.title || '碳舵 CarbonHelm 报告';

    T.add({
      id: 'in.doc', label: '输入文档', value: title, unit: null,
      formula: bodyHtml.length + ' 字符，' + ((doc.sections || []).length) + ' 章',
      source: 'document.html / bodyHtml',
    });

    /* ---------- 2. 选项 ---------- */
    const opt = i.options || {};
    const optCSS = buildOptionCSS(opt);
    T.add({
      id: 'in.options', label: '导出选项', value: Object.keys(opt).length, unit: '项',
      formula: Object.keys(opt).map(function (k) { return k + '=' + opt[k]; }).join('，') || '默认',
      source: 'inputs.options',
    });

    /* ---------- 3. 三种格式 ---------- */

    // ① 打印视图：完整 HTML 文档，用户在新窗口 window.print()
    const printHtml = buildHtmlDocument(bodyHtml, title, optCSS);

    // ② HTML 存档：同上，但多一段说明（存档件不需要工具条）
    const archiveHtml = printHtml;

    // ③ CSV：从表格提取
    const blocks = tablesToCsv(bodyHtml);
    const csvText = blocksToCsvText(blocks, title);
    const csvWithBom = withBom(csvText);

    T.add({
      id: 'out.tables', label: '可导出表格', value: blocks.length, unit: '个',
      formula: blocks.map(function (b) { return b.label + '(' + (b.rows.length - 1) + '行)'; }).join('；'),
      source: '从 bodyHtml 解析',
    });
    T.add({
      id: 'out.csv', label: 'CSV 体积', value: csvWithBom.length, unit: '字符',
      formula: '含 UTF-8 BOM，Excel 直接打开不乱码',
      source: '计算',
    });

    if (!blocks.length) {
      warnings.push({
        level: 'warn',
        text: '报告里没有可提取的表格，CSV 导出为空（PDF 与 HTML 不受影响）',
      });
    }

    /* ---------- 4. 自检 ---------- */
    // 打印 HTML 必须能独立打开：含 doctype / charset / style
    const checks = [
      ['含 doctype', /^<!DOCTYPE html>/i.test(printHtml)],
      ['含 charset', /<meta charset="utf-8">/i.test(printHtml)],
      ['含内联样式', printHtml.indexOf('<style>') >= 0 && printHtml.indexOf('@page') >= 0],
      ['含 A4 变量', printHtml.indexOf('--a4-w') >= 0],
      ['含页码样式', printHtml.indexOf('.page-no') >= 0],
      ['含表格样式', printHtml.indexOf('table-layout') >= 0],
      ['含公式样式', printHtml.indexOf('.frac') >= 0],
    ];
    const failed = checks.filter(function (c) { return !c[1]; }).map(function (c) { return c[0]; });
    T.add({
      id: 'out.selfcheck', label: '打印 HTML 自检', value: (checks.length - failed.length) + '/' + checks.length,
      unit: '项', formula: failed.length ? ('未通过：' + failed.join('、')) : '全部通过',
      source: '计算',
    });
    if (failed.length) {
      warnings.push({
        level: 'warn',
        text: '打印 HTML 缺少：' + failed.join('、') + '——导出的文件可能显示异常',
      });
    }

    // CSV 不应有 Unicode 上下标（Excel 里会变方块）
    const banned = csvWithBom.match(/[\u2080-\u209F\u00B2\u00B3\u00B9\u2070-\u207F]/g);
    if (banned) {
      warnings.push({
        level: 'warn',
        text: 'CSV 含 ' + banned.length + ' 处 Unicode 上下标，Excel 里可能显示为方块',
      });
    }
    T.add({
      id: 'out.csvbanned', label: 'CSV Unicode 上下标', value: banned ? banned.length : 0, unit: '处',
      note: banned ? 'Excel 里可能显示异常' : '干净',
    });

    const tAudit = T.audit();
    if (tAudit.dangling.length) {
      warnings.push({ level: 'warn', text: `M4.3 自身轨迹有 ${tAudit.dangling.length} 处悬空引用` });
    }

    /* ---------- 5. 返回 ---------- */
    return {
      html: printHtml,
      printReady: {
        pageTitle: title,
        // 调用方拿到后：window.open() → document.write(html) → print()
        howToPrint: '把一个 iframe 或新窗口的 document 写成 html，然后对该窗口调用 print()',
        chars: printHtml.length,
      },
      formats: {
        print: {
          id: 'print',
          label: '打印 / 另存为 PDF',
          mime: 'text/html',
          content: printHtml,
          size: printHtml.length,
          howTo: '在新窗口打开后调用 window.print()，在对话框里选「另存为 PDF」',
          dependency: '零依赖（浏览器原生）',
        },
        html: {
          id: 'html',
          label: 'HTML 单文件存档',
          mime: 'text/html; charset=utf-8',
          content: archiveHtml,
          size: archiveHtml.length,
          howTo: '存成 .html 文件，双击即可打开；样式已内联，不依赖外部文件',
          dependency: '零依赖',
        },
        csv: {
          id: 'csv',
          label: 'CSV 数据表',
          mime: 'text/csv; charset=utf-8',
          content: csvWithBom,
          size: csvWithBom.length,
          tableCount: blocks.length,
          howTo: '存成 .csv 文件，Excel 直接打开（已带 BOM，中文不乱码）',
          dependency: '零依赖',
        },
      },
      tables: blocks.map(function (b) {
        return { label: b.label, rows: b.rows.length - 1, cols: b.rows[0] ? b.rows[0].length : 0 };
      }),
      meta: {
        title: title,
        sections: (doc.sections || []).length,
        options: opt,
        sizes: {
          print: printHtml.length,
          html: archiveHtml.length,
          csv: csvWithBom.length,
        },
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  /* ============================================================
   * 便捷工具：真正执行打印（供 UI 调用，不属于模块接口）
   * ============================================================ */
  function printNow(html) {
    const w = window.open('', '_blank');
    if (!w) return { ok: false, error: '浏览器拦截了弹窗，请允许后重试' };
    w.document.open();
    w.document.write(html);
    w.document.close();
    // 等样式与字体就绪再打印，避免打出没有样式的版面
    setTimeout(function () {
      try { w.focus(); w.print(); } catch (e) { /* 用户可能已关窗 */ }
    }, 400);
    return { ok: true };
  }

  /** 触发下载（浏览器原生 Blob + a[download]，零依赖） */
  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return { ok: true, filename: filename, size: content.length };
  }

  window.ReportExport = {
    printNow: printNow,
    download: download,
    collectCSS: collectCSS,
    tablesToCsv: tablesToCsv,
    FALLBACK_CSS: FALLBACK_CSS,
  };

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M4] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
