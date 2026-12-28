/**
 * ui/i18n.js —— 中英切换
 *
 * 切换不刷新页面：改 AppState.lang → 重渲染当前视图。
 * 数学符号、单位、法规条款号、化学式不翻译。
 *
 * 英文模式靠三层翻译：
 *   ① 词典（ui/lang/zh2en.js，整句精确匹配）
 *   ② 正则规则（带数字 / 动态内容的模板句）
 *   ③ 数据名称表（DATA 里的 nameZh → nameEn，运行时构建）
 * 渲染后用 localize() 遍历文本节点与 title/placeholder 属性；动态更新的子树由
 * MutationObserver 兜底。
 */
(function () {
  'use strict';

  const CJK = /[\u4e00-\u9fff]/;
  // 没有汉字、但带中文标点的文本节点（报告 HTML 里句子被 <b>/<sub> 切成碎片的尾段）
  const ZHPUNCT = /[，、；：。（）]/;
  const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, NOSCRIPT: 1 };

  const I18N = {
    /** 取文案；找不到就回退到 fallback，再回退到 key 本身 */
    t(key, fallback) {
      const lang = (window.AppState && AppState.lang) || 'zh';
      const dict = lang === 'en' ? (window.I18N_EN || {}) : (window.I18N_ZH || {});
      if (dict[key] != null) return dict[key];
      const other = lang === 'en' ? (window.I18N_ZH || {}) : (window.I18N_EN || {});
      if (other[key] != null) return other[key];        // 回退到另一种语言
      return fallback != null ? fallback : key;
    },

    /** 月份名 */
    month(m) {
      return this.t('month.' + m, String(m) + ' 月');
    },

    /** 把 root 内所有 data-i18n 元素替换文案 */
    apply(root) {
      const scope = root || document;
      scope.querySelectorAll('[data-i18n]').forEach(el => {
        el.textContent = this.t(el.getAttribute('data-i18n'));
      });
      scope.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        el.setAttribute('placeholder', this.t(el.getAttribute('data-i18n-placeholder')));
      });
      scope.querySelectorAll('[data-i18n-title]').forEach(el => {
        el.setAttribute('title', this.t(el.getAttribute('data-i18n-title')));
      });
    },

    /* ============================================================
     * 中文 → 英文（文本级翻译）
     * ============================================================ */

    /** 运行时构建的数据名称表（DATA 里 nameZh → nameEn） */
    _nameMap: null,

    _names() {
      if (this._nameMap) return this._nameMap;
      const m = {};
      const put = (zh, en) => { if (zh && en && zh !== en) m[zh] = en; };
      try {
        const D = (typeof DATA !== 'undefined') ? DATA : null;
        if (D) {
          ((D.shipTypes && D.shipTypes.items) || []).forEach(x => {
            put(x.nameZh, x.nameEn); put(x.categoryZh, x.imoCategory);
          });
          ((D.fuels && D.fuels.items) || []).forEach(x => put(x.nameZh, x.nameEn));
          ((D.ports && D.ports.items) || []).forEach(x => put(x.nameZh, x.nameEn));
          ['chokepoints', 'corridors'].forEach(k => {
            ((D[k] && D[k].items) || []).forEach(x => put(x.nameZh, x.nameEn));
          });
          const oc = D.oceanography || {};
          ['currents', 'monsoons', 'iceZones', 'windBelts'].forEach(k => {
            (oc[k] || []).forEach(x => put(x.nameZh, x.nameEn));
          });
        }
        put('一月', 'January'); put('二月', 'February'); put('三月', 'March');
        put('四月', 'April'); put('五月', 'May'); put('六月', 'June');
        put('七月', 'July'); put('八月', 'August'); put('九月', 'September');
        put('十月', 'October'); put('十一月', 'November'); put('十二月', 'December');
      } catch (e) { /* 数据未就绪时忽略 */ }
      this._nameMap = m;
      return m;
    },

    /** 把字符串里的数据名称替换成英文（长名优先） */
    _nameSub(s) {
      const m = this._names();
      const keys = Object.keys(m).sort((a, b) => b.length - a.length);
      let out = s;
      for (let i = 0; i < keys.length; i++) {
        if (out.indexOf(keys[i]) >= 0) out = out.split(keys[i]).join(m[keys[i]]);
      }
      return out;
    },

    /** 单条文本 → 英文；翻不出返回 null（调用方保留原文） */
    tr(s) {
      if (s == null) return null;
      if (typeof s !== 'string') s = String(s);
      if (!CJK.test(s)) return null;
      const t = s.trim();
      if (!t) return null;
      // 保留首尾空白：报告 HTML 常用「中文 + <b>数字</b>」之间一个尾随空格断词，
      // 若直接返回 trim 后的译文，英文单词会粘在一起（实测 "FuelEU intensity92.07"）。
      const lead = s.slice(0, s.indexOf(t));
      const tail = s.slice(s.indexOf(t) + t.length);
      const wrap = v => (v == null ? null : lead + v + tail);

      // 空白归一化变体（全角空格 U+3000 / 全角＋ 等）
      const vars = [t];
      const v1 = t.replace(/\u3000/g, ' ').replace(/＋/g, '+');
      if (vars.indexOf(v1) < 0) vars.push(v1);
      const v2 = t.replace(/[\s\u3000]+/g, ' ');
      if (vars.indexOf(v2) < 0) vars.push(v2);

      const D = window.I18N_TEXT_EN;
      const R = window.I18N_RULES || [];

      for (let vi = 0; vi < vars.length; vi++) {
        const k = vars[vi];
        // ① 词典精确命中
        if (D && Object.prototype.hasOwnProperty.call(D, k)) return wrap(D[k]);
        // ② 正则规则（带数字 / 动态内容的模板句）
        for (let i = 0; i < R.length; i++) {
          if (R[i][0].test(k)) {
            const out = k.replace(R[i][0], R[i][1]);
            const f = this._finish(out);
            if (f != null) return wrap(f);
          }
        }
      }

      // ③ 数据名称替换（替换后若已无中文，做全角标点归一后采用）
      for (let vi = 0; vi < vars.length; vi++) {
        const n = this._nameSub(vars[vi]);
        if (n !== vars[vi] && !CJK.test(n)) return wrap(this._punct(n));
      }

      return null;
    },

    /** 规则产出的残句：再走名称表 / 词典补完；仍旧含中文则返回 null */
    _finish(out) {
      if (!CJK.test(out)) return out;
      // 先换数据名称（长名优先，避免被词典里的一两个字拆散）
      if (CJK.test(out)) out = this._nameSub(out);
      if (!CJK.test(out)) return this._punct(out);
      // 再用词典做 ≥3 字的整词替换
      const D = window.I18N_TEXT_EN || {};
      const keys = Object.keys(D).filter(k => k.length >= 3).sort((a, b) => b.length - a.length);
      for (let i = 0; i < keys.length; i++) {
        if (out.indexOf(keys[i]) >= 0) out = out.split(keys[i]).join(D[keys[i]]);
      }
      if (CJK.test(out)) out = this._nameSub(out);
      if (!CJK.test(out)) return this._punct(out);
      return null;
    },

    /** 全角标点 → 英文标点（仅用于名称替换后的残句） */
    _punct(s) {
      return s.replace(/（/g, ' (').replace(/）/g, ')')
        .replace(/，/g, ', ').replace(/、/g, ', ')
        .replace(/：/g, ': ').replace(/；/g, '; ').replace(/。/g, '. ');
    },

    /** 遍历 root 下文本节点，把中文换成英文（存原文以便切回） */
    localize(root) {
      if (!window.AppState || AppState.lang !== 'en') return;
      const scope = root || document.body;
      if (!scope) return;
      try {
        if (scope.nodeType === 3) {
          this._localizeNode(scope);
        } else {
          const ow = (scope.ownerDocument && scope.ownerDocument.createTreeWalker) ? scope.ownerDocument : document;
          const w = ow.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null);
          const nodes = [];
          let n;
          while ((n = w.nextNode())) nodes.push(n);
          for (let i = 0; i < nodes.length; i++) this._localizeNode(nodes[i]);
          if (scope.querySelectorAll) {
            scope.querySelectorAll('[title],[placeholder],[aria-label]').forEach(el => {
              this._localizeAttr(el, 'title');
              this._localizeAttr(el, 'placeholder');
              this._localizeAttr(el, 'aria-label');
            });
            // input / textarea 的 value 属性（如 m3.pool 的「本船」「盈余船（示例）」）——
            // 它们不是文本节点，TreeWalker 扫不到，得单独处理
            scope.querySelectorAll('input, textarea').forEach(el => {
              const v = el.value;
              if (v && CJK.test(v)) {
                const t = this.tr(v);
                if (t != null) {
                  if (el.__i18nOrigVal == null) el.__i18nOrigVal = v;
                  el.value = t;
                }
              }
            });
          }
        }
        // 页面标题也在 <head> 里，单独处理
        if (scope === document.body && document.title && CJK.test(document.title)) {
          const dt = this.tr(document.title);
          if (dt != null) {
            if (this._origTitle == null) this._origTitle = document.title;
            document.title = dt;
          }
        }
      } catch (e) { /* 局部化失败不影响功能 */ }
    },

    _localizeNode(node) {
      const p = node.parentNode;
      if (p && SKIP_TAGS[p.nodeName]) return;
      const v = node.nodeValue;
      if (!v) return;
      if (CJK.test(v)) {
        // ① 先整段试（数据里有多行字段，dict 里是空白归一化后的整段）
        let whole = this.tr(v);
        if (whole != null) {
          if (node.__i18nOrig == null) node.__i18nOrig = v;
          node.nodeValue = whole;
          return;
        }
        // ② 再按行翻（地图 tooltip 等用 \n 拼出来的多行文本）
        if (v.indexOf('\n') >= 0) {
          let changed = false;
          const mapped = v.split('\n').map(ln => {
            const t = this.tr(ln);
            if (t != null) { changed = true; return t; }
            return ln;
          });
          if (!changed) return;
          if (node.__i18nOrig == null) node.__i18nOrig = v;
          node.nodeValue = mapped.join('\n');
          return;
        }
        return;
      }
      // 无汉字但含中文标点（如 "=28，N" 里的「，」、「M1.1、M1.2」里的「、」）→ 转半角
      if (ZHPUNCT.test(v)) {
        const t2 = this._asciiPunctNode(v);
        if (t2 !== v) {
          if (node.__i18nOrig == null) node.__i18nOrig = v;
          node.nodeValue = t2;
        }
      }
    },

    /** 纯标点片段：中文标点 → 英文标点 */
    _asciiPunctNode(s) {
      return s
        .replace(/，/g, ', ')
        .replace(/、/g, ', ')
        .replace(/；/g, '; ')
        .replace(/：/g, ': ')
        .replace(/。/g, '. ')
        .replace(/（/g, ' (')
        .replace(/）/g, ') ');
    },

    _localizeAttr(el, attr) {
      const v = el.getAttribute(attr);
      if (!v || !CJK.test(v)) return;
      const t = this.tr(v);
      if (t == null) return;
      if (el.getAttribute('data-i18n-orig-' + attr) == null) el.setAttribute('data-i18n-orig-' + attr, v);
      el.setAttribute(attr, t);
    },

    /** 切回中文：把 localize() 改过的文本恢复原文 */
    restore(root) {
      const scope = root || document.body;
      if (!scope) return;
      try {
        const w = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null);
        let n;
        while ((n = w.nextNode())) {
          if (n.__i18nOrig != null) { n.nodeValue = n.__i18nOrig; n.__i18nOrig = null; }
        }
        if (scope.querySelectorAll) {
          scope.querySelectorAll('[data-i18n-orig-title],[data-i18n-orig-placeholder],[data-i18n-orig-aria-label]')
            .forEach(el => {
              ['title', 'placeholder', 'aria-label'].forEach(a => {
                const o = el.getAttribute('data-i18n-orig-' + a);
                if (o != null) { el.setAttribute(a, o); el.removeAttribute('data-i18n-orig-' + a); }
              });
            });
          scope.querySelectorAll('input, textarea').forEach(el => {
            if (el.__i18nOrigVal != null) { el.value = el.__i18nOrigVal; el.__i18nOrigVal = null; }
          });
        }
        if (scope === document.body && this._origTitle != null && CJK.test(this._origTitle)) {
          document.title = this._origTitle;
          this._origTitle = null;
        }
      } catch (e) { /* ignore */ }
    },

    /** 监听动态 DOM 更新：新加的子树也翻 */
    startObserver() {
      if (typeof MutationObserver === 'undefined' || this._obs) return;
      const self = this;
      this._obs = new MutationObserver(function (muts) {
        if (!window.AppState || AppState.lang !== 'en') return;
        for (let i = 0; i < muts.length; i++) {
          const m = muts[i];
          if (m.type === 'childList') {
            m.addedNodes.forEach(node => {
              if (node.nodeType === 3) self._localizeNode(node);
              else if (node.nodeType === 1) self.localize(node);
            });
          } else if (m.type === 'attributes') {
            self._localizeAttr(m.target, m.attributeName);
          }
        }
      });
      this._obs.observe(document.body, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label'],
      });
    },

    /** 整份 HTML 字符串（导出件）→ 英文版（解析成 DOM 后逐个文本节点翻译） */
    trHtml(html) {
      if (!html || typeof html !== 'string') return html;
      if (!window.AppState || AppState.lang !== 'en') return html;
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        if (doc.body) this.localize(doc.body);
        if (doc.title && CJK.test(doc.title)) {
          const t = this.tr(doc.title);
          if (t != null) doc.title = t;
        }
        doc.querySelectorAll('[title],[placeholder],[aria-label]').forEach(el => {
          ['title', 'placeholder', 'aria-label'].forEach(a => {
            const v = el.getAttribute(a);
            if (v && CJK.test(v)) { const t = this.tr(v); if (t != null) el.setAttribute(a, t); }
          });
        });
        doc.documentElement.setAttribute('lang', 'en');
        // 导出件也要防浏览器自动翻译（即使在别的机器上打开）
        doc.documentElement.setAttribute('translate', 'no');
        if (doc.documentElement.classList) doc.documentElement.classList.add('notranslate');
        if (doc.head && !doc.querySelector('meta[name="google"][content="notranslate"]')) {
          const mt = doc.createElement('meta');
          mt.setAttribute('name', 'google');
          mt.setAttribute('content', 'notranslate');
          doc.head.insertBefore(mt, doc.head.firstChild);
        }
        return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
      } catch (e) { return html; }
    },

    /** CSV 字符串（导出件）→ 英文版（带引号字段整体翻；注释/标题行单独处理） */
    trCsv(csv) {
      if (!csv || typeof csv !== 'string') return csv;
      if (!window.AppState || AppState.lang !== 'en') return csv;
      const self = this;
      try {
        // ① 带引号的字段（内部可能含逗号）：整体查表
        let out = csv.replace(/"((?:[^"]|"")*)"/g, function (m0, inner) {
          const raw = inner.replace(/""/g, '"');
          if (!CJK.test(raw)) return m0;
          const t = self.tr(raw);
          return t == null ? m0 : '"' + t.replace(/"/g, '""') + '"';
        });
        // ② 逐行：注释/标题行（# / ##）与未加引号的字段（CSV 行尾是 \r\n）
        out = out.split('\n').map(function (line0) {
          const cr = /\r$/.test(line0) ? '\r' : '';
          const line = cr ? line0.slice(0, -1) : line0;
          if (!CJK.test(line)) return line0;
          const hm = line.match(/^(\uFEFF?#{1,2} )(.*)$/);
          if (hm) {
            const t = self.tr(hm[2]);
            return t == null ? line0 : hm[1] + t + cr;
          }
          return line.split(',').map(function (cell) {
            if (!CJK.test(cell)) return cell;
            const t = self.tr(cell.trim());
            return t == null ? cell : t;
          }).join(',') + cr;
        }).join('\n');
        return out;
      } catch (e) { return csv; }
    },

    /** 包一层 window.confirm / alert：英文模式下把提示文案翻成英文 */
    patchDialogs() {
      if (this._dlgPatched) return;
      this._dlgPatched = true;
      const self = this;
      ['confirm', 'alert'].forEach(fn => {
        const orig = window[fn];
        if (typeof orig !== 'function') return;
        window[fn] = function (msg) {
          let m = msg;
          try {
            if (window.AppState && AppState.lang === 'en' && typeof msg === 'string') {
              const t = self.tr(msg);
              if (t != null) m = t;
            }
          } catch (e) { /* 翻不了就原样 */ }
          return orig.call(window, m);
        };
      });
    },

    /** 给 <html> 打上「禁止机器翻译」标记（页面级，随文件走，不依赖本机浏览器设置） */
    lockNoTranslate() {
      try {
        const el = document.documentElement;
        el.setAttribute('translate', 'no');
        if (el.classList) el.classList.add('notranslate');
      } catch (e) { /* ignore */ }
    },

    /** 切换语言并重渲染 */
    switchTo(lang) {
      if (lang !== 'zh' && lang !== 'en') return;
      if (window.AppState) AppState.lang = lang;
      document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
      this.lockNoTranslate();
      try { localStorage.setItem('carbonhelm.lang', lang); } catch (e) { /* ignore */ }
      if (lang === 'zh') this.restore(document.body);
      // 重渲染当前视图（视图内部自己再调一次 apply）
      if (window.Router && Router.rego) Router.rego();
      this.apply(document);
      this.localize(document.body);
      // 更新语言按钮状态
      document.querySelectorAll('.lang-switch button').forEach(b => {
        b.classList.toggle('on', b.getAttribute('data-lang') === lang);
      });
    },

    /** 启动时读取偏好 */
    initLang() {
      let lang = 'zh';
      try {
        const saved = localStorage.getItem('carbonhelm.lang');
        if (saved === 'zh' || saved === 'en') lang = saved;
      } catch (e) { /* ignore */ }
      if (window.AppState) AppState.lang = lang;
      document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
      this.lockNoTranslate();
      return lang;
    },
  };

  window.I18N = I18N;
  try { I18N.patchDialogs(); } catch (e) { /* ignore */ }
})();
