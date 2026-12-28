/**
 * engine/paginate.js —— 精确分页引擎（方案 A 的核心）
 *
 * 【要解决的三个问题】
 *   1. 页码        CSS 的 @page @bottom-center 在 Chrome/Edge 里不支持，
 *                  counter(page) 也用不了。本引擎自己切页，每页填数字。
 *   2. 精确分页    浏览器自动分页会切断表格行、把标题孤立在页底。
 *                  本引擎逐元素测量，按 A4 可用高度手动切。
 *   3. 表格跨页    长表在新页重复表头（thead 克隆），行不被切断。
 *
 * 【为什么屏幕测量等于打印尺寸】
 * CSS 的 mm 在所有环境下都按 1mm = 96/25.4 CSS px 换算，
 * 字体用 pt（1pt = 1/72 inch）也不随屏幕 DPI 变。
 * 所以屏幕上量到的高度就是打印出来的高度，不需要两套换算。
 *
 * 【用法】
 *   const result = Paginate.render(sourceEl, { title, subtitle, footNote });
 *   // sourceEl 会被清空，生成若干 .sheet 插到指定挂载点
 */
(function () {
  'use strict';

  const MM2PX = 96 / 25.4;   // 3.7795
  const PX2MM = 25.4 / 96;

  /* ============================================================
   * 从 CSS 变量读版面参数（与 print.css 保持单一来源）
   * ============================================================ */
  function readGeometry(rootEl) {
    const cs = getComputedStyle(rootEl || document.documentElement);
    function mm(name, fallback) {
      const v = cs.getPropertyValue(name).trim();
      const m = /^([\d.]+)mm$/.exec(v);
      return m ? parseFloat(m[1]) : fallback;
    }
    const a4h = mm('--a4-h', 297);
    const padT = mm('--pad-t', 18);
    const padB = mm('--pad-b', 16);
    const footH = mm('--foot-h', 8);
    return {
      pageHeightMm: a4h,
      padTopMm: padT,
      padBottomMm: padB,
      footMm: footH,
      // 内容区可用高度（扣掉页码条），再留 6mm 安全余量：
      // 实测 1mm 不足以吸收「离线测量 vs 最终渲染」的差异（仍溢出 14mm），
      // 6mm 约等于半个行高，代价是每页少放 1—2 行，换来零溢出。
      usableMm: a4h - padT - padB - footH - 6,
      usablePx: (a4h - padT - padB - footH - 6) * MM2PX,
    };
  }

  /* ============================================================
   * 建一张空纸
   * ============================================================ */
  function newSheet(pageIndex) {
    const sheet = document.createElement('section');
    sheet.className = 'sheet';
    sheet.dataset.page = String(pageIndex);

    const body = document.createElement('div');
    body.className = 'sheet-body';
    sheet.appendChild(body);

    const no = document.createElement('div');
    no.className = 'page-no';
    sheet.appendChild(no);

    return { el: sheet, body: body, no: no };
  }

  /* ============================================================
   * 离屏舞台（模块级）
   *
   * 分页过程中每张 sheet 必须挂在已参与布局的容器上，
   * 否则 getBoundingClientRect 一律返回 0，分页判断完全失效。
   * 舞台用 position:absolute + left:-99999px：参与布局但不可见。
   * ============================================================ */
  let _stage = null;

  function addSheetToStage(sheet) {
    if (_stage) _stage.appendChild(sheet.el);
    return sheet;
  }

  /* ============================================================
   * 测量单个元素的高度（px）
   * 做法：临时挂到隐藏容器，量完再摘
   * ============================================================ */
  function makeMeasurer(widthPx) {
    const box = document.createElement('div');
    box.style.cssText = [
      'position:absolute', 'left:-99999px', 'top:0',
      'visibility:hidden', 'pointer-events:none',
      'width:' + widthPx + 'px',
      'box-sizing:border-box',
    ].join(';');
    // 继承报告的字号与字体，否则量出来的高度不对
    box.className = 'report';
    document.body.appendChild(box);

    return {
      /**
       * 测元素占用高度（px）
       *
       * getBoundingClientRect().height 只有 border-box，不含 margin。
       * 一页十几个块级元素，每个少算 2—6mm margin，累积能差出 60mm。
       * 这里把上下 margin 都算进去；不做 margin 折叠（宁可略高估也不溢出）。
       */
      measure: function (node) {
        const clone = node.cloneNode(true);
        box.innerHTML = '';
        box.appendChild(clone);
        void box.offsetHeight;
        const el = box.lastElementChild;
        if (!el) return 0;
        const cs = getComputedStyle(el);
        const mt = parseFloat(cs.marginTop) || 0;
        const mb = parseFloat(cs.marginBottom) || 0;
        return el.getBoundingClientRect().height + mt + mb;
      },
      destroy: function () {
        if (box.parentNode) box.parentNode.removeChild(box);
      },
    };
  }

  /* ============================================================
   * 表格分页
   *
   * 【两个量，别混】
   *   state.usedPx —— 当前页「已结束内容」的高度（不含正在填充的表格）
   *   tblH()       —— 当前表格的实际渲染高度（含自身上下 margin）
   * 判据：state.usedPx + tblH() > cap → 换页
   *
   * 【为什么必须真实上下文测量】
   * <tr> 脱离 <table> 时浏览器按普通块级元素处理，列宽/padding/collapse 全不生效，
   * 量出的高度毫无意义。所以行是直接 append 到页面上的真实表格里，边加边量。
   * ============================================================ */
  function placeTable(tableEl, state, geom, measurer) {
    const cap = geom.usablePx;
    const cs = getComputedStyle(tableEl);
    const mt = parseFloat(cs.marginTop) || 0;
    const mb = parseFloat(cs.marginBottom) || 0;

    // 粗判：整表放得下就整块搬（省事且不会切歪）
    const wholeH = measurer.measure(tableEl);
    if (state.usedPx + wholeH <= cap) {
      state.cur.body.appendChild(tableEl.cloneNode(true));
      state.usedPx += wholeH;
      return;
    }

    const theadSrc = tableEl.querySelector('thead');
    const colgroupSrc = tableEl.querySelector('colgroup');
    const tbodySrc = tableEl.querySelector('tbody');
    const rows = tbodySrc
      ? Array.from(tbodySrc.querySelectorAll(':scope > tr'))
      : Array.from(tableEl.querySelectorAll(':scope > tr'));

    if (!rows.length) {
      // 没有行可切，当普通元素
      if (state.usedPx > 1 && state.usedPx + wholeH > cap) {
        state.sheets.push(state.cur);
        state.cur = addSheetToStage(newSheet(state.sheets.length));
        state.usedPx = 0;
      }
      state.cur.body.appendChild(tableEl.cloneNode(true));
      state.usedPx += wholeH;
      return;
    }

    let tbl = null, tbody = null;

    function open() {
      tbl = document.createElement('table');
      if (tableEl.className) tbl.className = tableEl.className;
      if (colgroupSrc) tbl.appendChild(colgroupSrc.cloneNode(true));
      if (theadSrc) tbl.appendChild(theadSrc.cloneNode(true));
      tbody = document.createElement('tbody');
      tbl.appendChild(tbody);
      state.cur.body.appendChild(tbl);
    }

    function tblH() {
      if (!tbl) return 0;
      return tbl.getBoundingClientRect().height + mt + mb;
    }

    function closeTable() {
      state.usedPx += tblH();
      tbl = null;
      tbody = null;
    }

    function nextPage() {
      closeTable();
      state.sheets.push(state.cur);
      state.cur = addSheetToStage(newSheet(state.sheets.length));
      state.usedPx = 0;
      open();
    }

    // 当前页剩余空间太少（不足 30%），先换页再开表，避免新页只剩零星几行
    if (state.usedPx > cap * 0.7) {
      state.sheets.push(state.cur);
      state.cur = addSheetToStage(newSheet(state.sheets.length));
      state.usedPx = 0;
    }
    open();

    for (let k = 0; k < rows.length; k++) {
      const clone = rows[k].cloneNode(true);
      tbody.appendChild(clone);
      if (state.usedPx + tblH() > cap && tbody.children.length > 1) {
        // 这一行放不下 → 回退、换页、重开表头、再放
        tbody.removeChild(clone);
        nextPage();
        tbody.appendChild(rows[k].cloneNode(true));
      }

    }
    closeTable();
  }

  /* ============================================================
   * 事后校正：把溢出的尾部元素挪到下一页
   *
   * 事前预测（累加测量高度）会有残差，实测能差出 41px。
   * 这里直接量每页的 scrollHeight/clientHeight，超了就搬最后一个元素。
   * 搬到下一页仍然超，就继续往后再搬 —— 直到这页不超或只剩一个元素。
   * ============================================================ */
  function rebalance(sheets) {
    let moved = 0;
    for (let i = 0; i < sheets.length; i++) {
      const body = sheets[i].body;
      let guard = 0;

      while (body.scrollHeight > body.clientHeight + 1 &&
             body.children.length > 1 &&
             guard < 50) {
        guard++;
        // 把最后两个元素一起考虑：若最后一个是 .doc-foot-note，跳过它先搬前面那个
        let idx = body.children.length - 1;
        const lastEl = body.children[idx];
        if (lastEl && lastEl.classList && lastEl.classList.contains('doc-foot-note') && idx > 0) {
          idx = idx - 1;
        }
        const el = body.children[idx];

        // 表格：逐行拆到下一页（保留表头），避免整表搬走在本页留下大片空白
        if (el.tagName === 'TABLE' && splitTableToNext(el, sheets, i)) {
          moved++;
          continue;
        }

        // 目标页：下一页；没有就新建一张（挂到同一容器：可能是舞台，也可能是 .report）
        let target = sheets[i + 1];
        if (!target) {
          target = newSheet(sheets.length);
          const par = sheets[i].el.parentNode;
          if (par) par.appendChild(target.el);
          sheets.push(target);
        }
        // 插到目标页最前面，保持顺序
        target.body.insertBefore(el, target.body.firstChild);
        moved++;

        // 目标页可能因此溢出 —— 外层循环会处理到它
      }
    }
    return moved;
  }

  /* ============================================================
   * 表格尾行拆分：把表格最后一行挪到下一页的「接续表」（复制表头）
   * 只在 rebalance 里用：整表搬走会把上一页留成半页空白。
   * ============================================================ */
  function splitTableToNext(tableEl, sheets, i) {
    const tb = tableEl.tBodies && tableEl.tBodies[0];
    if (!tb || tb.rows.length <= 1) return false;

    let target = sheets[i + 1];
    if (!target) {
      target = newSheet(sheets.length);
      const par = sheets[i].el.parentNode;
      if (par) par.appendChild(target.el);
      sheets.push(target);
    }

    let cont = null;
    const first = target.body.firstElementChild;
    if (first && first.tagName === 'TABLE') {
      const sameHead = (first.tHead ? first.tHead.textContent : '') ===
                       (tableEl.tHead ? tableEl.tHead.textContent : '');
      if (first.getAttribute('data-cont') === '1' || sameHead) cont = first;
    }
    if (!cont) {
      cont = tableEl.cloneNode(false);            // 同 class / 属性
      cont.setAttribute('data-cont', '1');
      const cg = tableEl.querySelector(':scope > colgroup');
      if (cg) cont.appendChild(cg.cloneNode(true));
      if (tableEl.tHead) cont.appendChild(tableEl.tHead.cloneNode(true));
      cont.appendChild(document.createElement('tbody'));
      target.body.insertBefore(cont, target.body.firstChild);
    }

    const lastRow = tb.rows[tb.rows.length - 1];
    cont.tBodies[0].insertBefore(lastRow, cont.tBodies[0].firstChild);
    return true;
  }

  /* ============================================================
   * 主入口
   * ============================================================ */
  function render(sourceEl, opts) {
    const o = opts || {};
    if (!sourceEl) throw new Error('Paginate.render 需要一个源容器');

    const geom = readGeometry(document.body);
    const sheetWidthPx = 210 * MM2PX
      - (16 + 16) * MM2PX;          // 页面宽 - 左右内边距
    const measurer = makeMeasurer(sheetWidthPx);

    // 离屏舞台：参与布局但不可见。
    // 不挂到这个舞台上，sheet 就是游离元素，getBoundingClientRect 全返回 0，
    // 分页判断会完全失效（实测：100 行表全塞进一页，溢出 1584mm）。
    const stage = document.createElement('div');
    stage.setAttribute('aria-hidden', 'true');
    stage.style.cssText = [
      'position:absolute', 'left:-99999px', 'top:0',
      'width:210mm', 'pointer-events:none',
    ].join(';');
    document.body.appendChild(stage);

    _stage = stage;          // 交给模块级的 addSheetToStage 使用

    const state = {
      sheets: [],
      cur: addSheetToStage(newSheet(0)),
      usedPx: 0,
    };

    // 首页若有标题区，先放
    if (o.headerEl) {
      const h = measurer.measure(o.headerEl);
      state.cur.body.appendChild(o.headerEl.cloneNode(true));
      state.usedPx += h;
    }

    const nodes = Array.from(sourceEl.childNodes);
    let placed = 0;
    const skipped = [];

    nodes.forEach(function (node) {
      // 跳过纯空白文本
      if (node.nodeType === 3 && !node.textContent.trim()) return;
      // 跳过注释
      if (node.nodeType === 8) return;

      let el = node;
      if (node.nodeType === 3) {
        // 裸文本包一层 p
        el = document.createElement('p');
        el.textContent = node.textContent.trim();
      }

      const cap = geom.usablePx;
      const isTable = el.nodeType === 1 && el.tagName === 'TABLE';

      if (isTable) {
        placeTable(el, state, geom, measurer);
        placed++;
        return;
      }

      const h = measurer.measure(el);

      // 单个元素比整页还高 —— 无法分页，整块放并记警告
      if (h > cap) {
        if (state.usedPx > 1) {
          state.sheets.push(state.cur);
          state.cur = addSheetToStage(newSheet(state.sheets.length));
          state.usedPx = 0;
        }
        state.cur.body.appendChild(el.cloneNode(true));
        state.usedPx = h;
        skipped.push({
          tag: el.tagName,
          text: String(el.textContent || '').slice(0, 40),
          heightMm: Math.round(h * PX2MM),
          reason: '单个元素超过整页可用高度，已整体放在一页（可能溢出）',
        });
        placed++;
        return;
      }

      // 放不下就换页
      if (state.usedPx > 1 && state.usedPx + h > cap) {
        state.sheets.push(state.cur);
        state.cur = addSheetToStage(newSheet(state.sheets.length));
        state.usedPx = 0;
      }

      // 标题孤行保护：标题落在页底、下一页只剩空标题时，把标题推下去
      const isHeading = el.nodeType === 1 && /^H[1-3]$/.test(el.tagName);
      if (isHeading) {
        const GUARD = 3 * MM2PX;   // 标题后至少留 3mm 给正文
        if (state.usedPx > 1 && state.usedPx + h + GUARD > cap) {
          state.sheets.push(state.cur);
          state.cur = addSheetToStage(newSheet(state.sheets.length));
          state.usedPx = 0;
        }
      }

      state.cur.body.appendChild(el.cloneNode(true));
      state.usedPx += h;
      placed++;
    });

    // 收尾
    state.sheets.push(state.cur);
    measurer.destroy();

    // 页脚说明：必须参与分页计算，放不下就新开一页
    // （曾经直接 append 到最后一页，导致该页稳定溢出 10.8mm，
    //   进而使 PDF 比预期多切一页，页码全部错位）
    if (o.footNote) {
      const f = document.createElement('div');
      f.className = 'doc-foot-note';
      f.innerHTML = o.footNote;

      // 用测量容器量它的真实高度
      const m2 = makeMeasurer(sheetWidthPx);
      const fh = m2.measure(f);
      m2.destroy();

      let last = state.sheets[state.sheets.length - 1];
      if (state.usedPx + fh > geom.usablePx && last.body.children.length > 0) {
        // 放不下 → 新开一页专放页脚
        last = addSheetToStage(newSheet(state.sheets.length));
        state.sheets.push(last);
        state.usedPx = 0;
      }
      last.body.appendChild(f);
      state.usedPx += fh;
    }

    // 先把 sheets 挂进 .report 容器 —— 校正必须在「样式生效后的真实渲染」里量。
    // 曾经先 rebalance 再挂 .report：量的时候 .report 的字体/表格/段落样式还没生效，
    // 量出来的高度与最终渲染不一致，挂进 .report 后照样溢出（实测溢出 12.2mm）。
    const mount = o.mount || sourceEl.parentNode;
    if (mount) {
      // 必须包在 .report 里：print.css 的样式全部写成 .report .xxx，
      // 不包就全失效（实测：KPI 卡片没有边框、提示框没有底色）。
      let host = mount.querySelector(':scope > .report');
      if (!host) {
        host = document.createElement('div');
        host.className = 'report';
        mount.appendChild(host);
      }
      const frag = document.createDocumentFragment();
      state.sheets.forEach(function (s) { frag.appendChild(s.el); });   // 自动从舞台摘下
      host.appendChild(frag);
    }

    // 事后校正：按真实渲染高度把溢出的尾部元素挪到下一页
    let moved = rebalance(state.sheets);
    // 搬动是连锁的（第 i 页搬到第 i+1 页会让后者溢出），再跑两轮兜底
    for (let pass = 0; pass < 3 && moved > 0; pass++) {
      const m2 = rebalance(state.sheets);
      moved += m2;
      if (!m2) break;
    }

    // 填页码
    const total = state.sheets.length;
    state.sheets.forEach(function (s, i) {
      const title = o.docTitle ? (o.docTitle + ' · ') : '';
      s.no.innerHTML = title +
        '<span class="cur">第 ' + (i + 1) + ' 页</span>' +
        '<span style="margin:0 .8em;opacity:.5">/</span>' +
        '<span>共 ' + total + ' 页</span>';
    });

    // 舞台清空后移除
    if (stage.parentNode) stage.parentNode.removeChild(stage);
    _stage = null;

    return {
      pageCount: total,
      placed: placed,
      rebalanced: moved,
      overHeight: skipped,
      sheets: state.sheets.map(function (s) { return s.el; }),
    };
  }

  /* ============================================================
   * 自检：分页完成后验证每页是否真的不溢出
   * ============================================================ */
  function verify(sheets, geomMm) {
    const geom = geomMm || readGeometry(document.body);
    const issues = [];
    (sheets || []).forEach(function (sheet, i) {
      const body = sheet.querySelector('.sheet-body');
      if (!body) return;
      const realH = body.scrollHeight;         // 内容实际高度
      const boxH = body.clientHeight;          // 容器高度
      if (realH > boxH + 2) {                  // 2px 容差
        issues.push({
          page: i + 1,
          overflowPx: Math.round(realH - boxH),
          overflowMm: Math.round((realH - boxH) * PX2MM * 10) / 10,
          scrollH: realH, clientH: boxH,
          children: body.children.length,
          tags: Array.from(body.children).map(function (c) {
            return c.tagName + (c.className ? '.' + String(c.className).split(' ')[0] : '');
          }).join(','),
        });
      }
    });
    return {
      ok: issues.length === 0,
      issues: issues,
      checked: (sheets || []).length,
      usableMm: Math.round(geom.usableMm * 10) / 10,
    };
  }

  window.Paginate = {
    render: render,
    verify: verify,
    readGeometry: readGeometry,
    MM2PX: MM2PX,
    PX2MM: PX2MM,
  };

  if (typeof console !== 'undefined' && console.log) {
    console.log('[Paginate] 精确分页引擎已就绪');
  }
})();
