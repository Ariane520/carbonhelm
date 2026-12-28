/**
 * ui/state.js —— 全局状态
 *
 * 只存「跨界面要用的东西」，不存渲染细节。
 * 结果一律存 Core.run 的完整返回，UI 不缓存中间量（那是第二套口径）。
 */
(function () {
  'use strict';

  const listeners = {};

  const AppState = {
    /* ---------- 当前视图 ---------- */
    view: 'home',
    lang: 'zh',

    /* ---------- 各模块最近一次成功的结果 ---------- */
    results: {},

    /* ---------- 用户编辑中的草稿（切界面不丢） ---------- */
    draft: {
      voyage: {},       // 2.1 单航次表单
      annual: {},       // 2.2 年度航次表
      pool: [],         // 4.3 船舶编队
    },

    /* ---------- UI 偏好 ---------- */
    prefs: {
      mapMonth: 1,
      mapLayers: {
        ports: true, routes: true, corridors: true, chokepoints: true,
        currents: true, monsoons: true, iceZones: true,
      },
      chartStyle: 'canvas',
    },

    /* ---------- 结果读写 ---------- */
    setResult(id, r) {
      if (!r) return null;
      if (r.ok === false) return null;      // 失败结果不入库，避免下游误用
      this.results[id] = r;
      this.emit('result:' + id, r);
      return r;
    },

    getResult(id) {
      return this.results[id] || null;
    },

    hasResult(id) {
      const r = this.results[id];
      return !!(r && r.ok);
    },

    clearResult(id) {
      delete this.results[id];
      this.emit('result:' + id, null);
    },

    /* ---------- 草稿读写 ---------- */
    setDraft(key, val) { this.draft[key] = val; },
    getDraft(key) { return this.draft[key]; },
    patchDraft(key, patch) {
      this.draft[key] = Object.assign({}, this.draft[key] || {}, patch || {});
      return this.draft[key];
    },

    /* ---------- 事件 ---------- */
    on(evt, fn) {
      (listeners[evt] = listeners[evt] || []).push(fn);
      return () => this.off(evt, fn);
    },
    off(evt, fn) {
      const arr = listeners[evt];
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    emit(evt, data) {
      (listeners[evt] || []).slice().forEach(fn => {
        try { fn(data); } catch (e) { console.error('[AppState] 监听器出错', evt, e); }
      });
    },
  };

  window.AppState = AppState;
})();
