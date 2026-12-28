/**
 * ui/views/db-regparams.js —— 法规参数库
 *
 * 三轨法规参数按块分组展示，每块标来源。
 * 这一页是「数据可靠吗」这个问题的答案页：每个数都能看到它来自哪条法规。
 */
(function () {
  'use strict';

  const BLOCKS = [
    { key: 'ets',     label: 'EU ETS（欧盟碳排放交易）' },
    { key: 'fuelEu',  label: 'FuelEU Maritime（燃料法规）' },
    { key: 'cii',     label: 'CII（碳强度指标）' },
    { key: 'market',  label: '市场参数（参考价，非法规）' },
    { key: 'auxiliary', label: '辅机运行功率（IMO Fourth GHG Study 2020 Table 17）' },
  ];

  const DbRegParamsView = {
    titleKey: 'page.db.regparams.title',

    mount(host) {
      host.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">' + Fmt.esc(I18N.t('page.db.regparams.title')) + '</h2>' +
        '<p class="page-desc">' + Fmt.esc(I18N.t('page.db.regparams.desc')) + '</p>';
      host.appendChild(head);

      const rp = DATA.regParams;

      // 顶部：数据版本
      const meta = document.createElement('div');
      meta.className = 'banner info';
      meta.innerHTML = '<span class="banner-icon">i</span><span>' +
        '数据版本 <b>' + Fmt.esc((rp.meta && rp.meta.dataVersion) || '—') + '</b>　' +
        '所有参数均为法规原文值或权威交叉验证值，非估算。</span>';
      host.appendChild(meta);

      BLOCKS.forEach(b => {
        const blk = rp[b.key];
        if (!blk) return;
        host.appendChild(this._block(b.label, blk));
      });

      // 其余块（沿用通用渲染）
      Object.keys(rp).forEach(k => {
        if (k === 'meta') return;
        if (BLOCKS.some(b => b.key === k)) return;
        host.appendChild(this._block(k, rp[k]));
      });
    },

    _block(label, blk) {
      const card = document.createElement('div');
      card.className = 'card mb-4';

      let sub = '';
      if (blk.source) sub = String(blk.source).slice(0, 90);
      card.innerHTML = '<div class="card-head"><div class="card-title">' + Fmt.esc(label) + '</div>' +
        (sub ? '<div class="card-sub">' + Fmt.esc(sub) + '</div>' : '') + '</div>';

      const rows = [];
      this._flatten(blk, '', rows, 0);

      let html = '<table class="tbl"><tbody>';
      rows.forEach(r => {
        html += '<tr>' +
          '<td class="row-label" style="width:34%">' + Fmt.esc(r.path) + '</td>' +
          '<td class="mono small">' + Fmt.esc(r.val) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      card.innerHTML += html;

      // 备注
      if (blk.note) {
        card.innerHTML += '<div class="small mute mt-2">' + Fmt.esc(blk.note) + '</div>';
      }
      return card;
    },

    /** 递归展开成「路径 / 值」两列，最多 3 层 */
    _flatten(obj, prefix, out, depth) {
      if (obj == null || typeof obj !== 'object' || depth > 3) return;
      Object.keys(obj).forEach(k => {
        const v = obj[k];
        const path = prefix ? prefix + '.' + k : k;
        if (v != null && typeof v === 'object') {
          if (Array.isArray(v)) {
            out.push({ path: path, val: '[' + v.length + ' 项]' });
          } else {
            this._flatten(v, path, out, depth + 1);
          }
        } else {
          out.push({
            path: path,
            val: v === null ? '—' : (typeof v === 'string' && v.length > 80 ? v.slice(0, 80) + '…' : String(v)),
          });
        }
      });
    },

    unmount() {},
  };

  window.DbRegParamsView = DbRegParamsView;
})();
