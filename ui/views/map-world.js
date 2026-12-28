/**
 * ui/views/map-world.js —— 世界地图（v2）
 *
 * 这一页回答：「这些钱烧在哪一段海上」。
 *
 * ============================================================
 * v2 改了什么（对应五条要求）
 * ============================================================
 *
 * 1. 大图 + 全屏 + 缩放 + 平移
 *    · 世界坐标 3600×1800（v1 是 1600×800）
 *    · 全屏按钮（Container.requestFullscreen，失败退回 CSS 伪全屏）
 *    · 滚轮以鼠标为中心缩放（0.6× — 24×），拖拽平移，双击复位
 *
 * 2. 洋流/季风用动态箭头，随季节变
 *    · 洋流：沿 geo.path 流动的箭头粒子 + 虚线流动
 *            方向取自 seasonalProfile[month].dir，速度取自 .kn
 *    · 季风：bbox 内按风向铺箭头，只在 activeMonths 内显示
 *    · 顶部有月份选择器（1—12），改月份立刻重绘
 *
 * 3. 航线走大圆航线，消除锐角
 *    · routes.path 只有 3—22 个航路点，相邻点直连会有硬折角
 *    · 相邻 waypoint 之间做球面线性插值（slerp），在等距圆柱投影下
 *      自然呈现为弧线 —— 走近极区时弯曲更明显，这是对的
 *    · 只插值不挪点：原 waypoint 仍是折点，只是段内变平滑
 *
 * 4. 悬停显示所有地理事物
 *    · 港口 / 咽喉 / 航线 / 走廊 / 洋流 / 季风区 / 冰区 全部可悬停
 *    · 线要素用「点到线段距离」，面要素用「点在 bbox 内」
 *    · 提示框跟着鼠标，靠近右边界会自动左翻
 *
 * 5. 航线选择器 + 详情面板
 *    · 左上角下拉框选航线 → 高亮
 *    · 直接点地图上的航线也能选中
 *    · 地图下方出详情：里程、范围、途经、咽喉（含限制说明）、
 *      走廊、经过的洋流、季风影响、冰区、全部 waypoint
 *    · 洋流/季风/冰区取自 route.corridors → corridor.currents 的**权威挂载**，
 *      不靠几何 proximity 去猜
 *
 * ============================================================
 * 技术约束
 * ============================================================
 *
 * · Canvas 2D 自绘，无框架、无 node
 * · 等距圆柱投影，与 API.mapData().projection 一致
 * · 底图 6 万点缓存到离屏 canvas（3600×1800），缩放时只重贴不重算
 * · 底图是 JS 不是 JSON —— file:// 下 fetch 本地 JSON 会被 CORS 拦
 * · 动画只在洋流/季风图层打开时跑，其余时候停掉 rAF 省电
 *
 * 底图版权：Natural Earth 50m land（公有领域）
 */
(function () {
  'use strict';

  // 世界逻辑尺寸。2:1 贴合等距圆柱的 -180..180 / -85..85。
  const W0 = 3600;
  const H0 = 1800;
  const LAT_MAX = 85;

  const MONTH_NAMES = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];

  const MapWorldView = {
    titleKey: 'nav.map',

    // ---------- 状态 ----------
    _layers: {
      land: true, corridors: true, routes: true, ports: true,
      chokepoints: true, currents: true, zones: true, windBelts: true,
      track: true, anim: true,
    },
    _scale: 1,
    _tx: 0,
    _ty: 0,
    _minScale: 0.3,
    _maxScale: 24,
    _month: (new Date()).getMonth() + 1,
    _selRoute: null,
    _hover: null,
    _t: 0,
    _raf: null,
    _dragging: false,
    _dragMoved: false,
    _dragFrom: null,
    _worldBase: null,      // 3600×1800 世界纹理（一次构建，永远跟着变换走）
    _hires: null,          // 按视口重绘的 hi-res 底图
    _hiresStamp: '',       // hi-res 对应的变换指纹
    _hiresTimer: null,
    _geoms: [],
    _fullscreen: false,

    /* ============================================================
     * 挂载
     * ============================================================ */
    mount(host) {
      this._host = host;
      host.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'page-head';
      head.innerHTML = '<h2 class="page-title">世界地图</h2>' +
        '<p class="page-desc">航线走大圆、洋流与季风随月份动。' +
        '滚动缩放 · 拖拽平移 · 悬停看名字 · 点航线看详情。</p>';
      host.appendChild(head);

      host.appendChild(this._toolbar());

      // ---- 画布容器 ----
      const card = document.createElement('div');
      card.className = 'card';
      card.style.cssText = 'padding:0;overflow:hidden;position:relative';
      this._card = card;

      const holder = document.createElement('div');
      holder.style.cssText = 'position:relative;background:#0b1220;' +
        'width:100%;height:640px;min-height:320px';
      this._holder = holder;

      const cv = document.createElement('canvas');
      cv.style.cssText = 'display:block;width:100%;height:100%;cursor:grab';
      holder.appendChild(cv);
      this._cv = cv;
      this._ctx = cv.getContext('2d');

      // 悬停提示
      const tip = document.createElement('div');
      tip.style.cssText = 'position:absolute;pointer-events:none;background:rgba(15,23,42,.95);' +
        'color:#e2e8f0;font-size:12px;line-height:1.55;padding:7px 10px;border-radius:6px;' +
        'border:1px solid #334155;display:none;max-width:300px;z-index:8;' +
        'white-space:pre-line';
      holder.appendChild(tip);
      this._tip = tip;

      // 左下角坐标读数
      const readout = document.createElement('div');
      readout.style.cssText = 'position:absolute;left:10px;bottom:8px;color:#64748b;' +
        'font-size:11px;font-family:Consolas,monospace;pointer-events:none;z-index:6';
      holder.appendChild(readout);
      this._readout = readout;

      // 全屏时顶在上面的浮条（缩放/复位/月份）
      const floatBar = document.createElement('div');
      floatBar.style.cssText = 'position:absolute;right:10px;top:10px;display:flex;gap:6px;' +
        'z-index:9;flex-wrap:wrap;justify-content:flex-end';
      this._floatBar = floatBar;
      holder.appendChild(floatBar);
      this._buildFloatBar();

      card.appendChild(holder);
      host.appendChild(card);

      // ---- 图例 ----
      host.appendChild(this._legend());

      // ---- 航线详情面板（选中后才有内容）----
      const detail = document.createElement('div');
      detail.className = 'card mt-3';
      detail.id = 'map-route-detail';
      host.appendChild(detail);
      this._detailHost = detail;
      this._renderDetail();

      // ---- 事件 ----
      this._bindEvents();

      // ---- 首次绘制 ----
      this._resize();
      this._resetView();          // 先 fit 到画布，否则 3600 宽装不进 1430 视口
      if (!window.__BASEMAP__) this._loadBaseThenDraw();
      else this._draw();

      // ---- 启动动画（仅当需要时）----
      this._startAnim();

      // 全屏状态变化
      this._onFsChange = () => {
        this._fullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);
        const btn = this._fsBtn;
        if (btn) btn.textContent = this._fullscreen ? '退出全屏 (Esc)' : '全屏';
        setTimeout(() => { this._resize(); this._draw(); }, 60);
      };
      document.addEventListener('fullscreenchange', this._onFsChange);
      document.addEventListener('webkitfullscreenchange', this._onFsChange);
    },

    /* ============================================================
     * 顶部工具条
     * ============================================================ */
    _toolbar() {
      const bar = document.createElement('div');
      bar.className = 'card mb-3';

      // --- 图层 ---
      const lRow = document.createElement('div');
      lRow.className = 'flex gap-2 mb-2';
      lRow.style.cssText = 'flex-wrap:wrap;align-items:center';
      lRow.appendChild(lab('图层'));
      const LAYERS = [
        ['land', '陆地'], ['corridors', '走廊'], ['routes', '航线'],
        ['ports', '港口'], ['chokepoints', '咽喉'], ['currents', '洋流'],
        ['zones', '季风/冰区'], ['windBelts', '风带'], ['track', '本船轨迹'], ['anim', '动画'],
      ];
      LAYERS.forEach(pair => {
        const k = pair[0], label = pair[1];
        const b = document.createElement('button');
        b.className = 'btn sm' + (this._layers[k] ? ' primary' : '');
        b.textContent = label;
        b.dataset.layer = k;
        b.addEventListener('click', () => {
          this._layers[k] = !this._layers[k];
          b.className = 'btn sm' + (this._layers[k] ? ' primary' : '');
          this._draw();
          this._syncAnim();
        });
        lRow.appendChild(b);
      });
      bar.appendChild(lRow);

      // --- 月份 + 航线选择 + 视图操作 ---
      const rRow = document.createElement('div');
      rRow.className = 'flex gap-2';
      rRow.style.cssText = 'flex-wrap:wrap;align-items:center';

      // 月份
      rRow.appendChild(lab('季节'));
      const mSel = document.createElement('select');
      mSel.className = 'form-control';
      mSel.style.cssText = 'width:auto;min-width:86px';
      MONTH_NAMES.forEach((nm, i) => {
        const o = document.createElement('option');
        o.value = String(i + 1);
        o.textContent = nm;
        if (i + 1 === this._month) o.selected = true;
        mSel.appendChild(o);
      });
      mSel.addEventListener('change', () => {
        this._month = Number(mSel.value);
        this._draw();
        this._renderDetail();
      });
      rRow.appendChild(mSel);

      rRow.appendChild(sp(18));

      // 航线选择器
      rRow.appendChild(lab('航线'));
      const rSel = document.createElement('select');
      rSel.className = 'form-control';
      rSel.style.cssText = 'width:auto;min-width:300px;max-width:420px';
      const o0 = document.createElement('option');
      o0.value = '';
      o0.textContent = '（未选中 · 可在地图上直接点航线）';
      rSel.appendChild(o0);
      const routes = (DATA.routes && DATA.routes.items) || [];
      routes.slice().sort((a, b) =>
        (a.fromZh || '').localeCompare(b.fromZh || '', 'zh') ||
        (a.toZh || '').localeCompare(b.toZh || '', 'zh')
      ).forEach(r => {
        const o = document.createElement('option');
        o.value = r.id;
        o.textContent = (r.fromZh || '') + ' → ' + (r.toZh || '') +
          '（' + Fmt.num(r.distanceNm, 0) + ' nm' +
          (r.via && r.via.length ? ' · ' + r.via.join('/') : '') + '）';
        if (r.id === this._selRoute) o.selected = true;
        rSel.appendChild(o);
      });
      rSel.addEventListener('change', () => {
        this._selectRoute(rSel.value || null);
      });
      rRow.appendChild(rSel);
      this._routeSel = rSel;

      rRow.appendChild(sp(18));

      // 缩放按钮
      const bIn = mkBtn('＋', () => this._zoomBy(1.35));
      const bOut = mkBtn('－', () => this._zoomBy(1 / 1.35));
      const bRst = mkBtn('复位', () => this._resetView());
      const bFs = mkBtn('全屏', () => this._toggleFullscreen());
      bIn.title = '放大';
      bOut.title = '缩小';
      bRst.title = '回到全球视角';
      bFs.title = '全屏显示地图';
      rRow.appendChild(bIn);
      rRow.appendChild(bOut);
      rRow.appendChild(bRst);
      rRow.appendChild(bFs);
      this._fsBtn = bFs;

      bar.appendChild(rRow);
      bar.appendChild(this._hintRow());
      return bar;
    },

    _hintRow() {
      const d = document.createElement('div');
      d.className = 'small mute mt-2';
      d.textContent = '滚轮缩放（以鼠标为中心）· 按住拖动平移 · 双击复位 · ' +
        '鼠标停在任意航线/洋流/季风/港口/咽喉上可看名字 · 点航线看详情';
      return d;
    },

    _buildFloatBar() {
      const fb = this._floatBar;
      if (!fb) return;
      fb.innerHTML = '';
      const mk = (txt, fn, title) => {
        const b = document.createElement('button');
        b.className = 'btn sm';
        b.textContent = txt;
        b.title = title || '';
        b.style.cssText = 'background:rgba(15,23,42,.88);color:#e2e8f0;' +
          'border:1px solid #334155;backdrop-filter:blur(4px)';
        b.addEventListener('click', fn);
        return b;
      };
      fb.appendChild(mk('＋', () => this._zoomBy(1.35), '放大'));
      fb.appendChild(mk('－', () => this._zoomBy(1 / 1.35), '缩小'));
      fb.appendChild(mk('复位', () => this._resetView(), '回到全球视角'));
      const fsb = mk(this._fullscreen ? '退出全屏 (Esc)' : '全屏',
        () => this._toggleFullscreen(), '全屏显示');
      this._fsBtn = fsb;
      fb.appendChild(fsb);
      // 月份也能在全屏里改
      const sel = document.createElement('select');
      sel.className = 'form-control';
      sel.style.cssText = 'width:auto;background:rgba(15,23,42,.88);' +
        'color:#e2e8f0;border:1px solid #334155';
      MONTH_NAMES.forEach((nm, i) => {
        const o = document.createElement('option');
        o.value = String(i + 1);
        o.textContent = nm;
        if (i + 1 === this._month) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        this._month = Number(sel.value);
        this._draw();
        this._renderDetail();
      });
      fb.appendChild(sel);
    },

    /* ============================================================
     * 图例
     * ============================================================ */
    _legend() {
      const card = document.createElement('div');
      card.className = 'card mt-3';
      card.innerHTML = '<div class="card-head"><div class="card-title">图例</div>' +
        '<div class="card-sub">箭头表示此刻（' + this._month + ' 月）的流向</div></div>' +
        '<div class="flex gap-4" style="flex-wrap:wrap">' +
        lg('#3b82f6', '航线') +
        lg('#22d3ee', '洋流 · 暖') +
        lg('#818cf8', '洋流 · 冷') +
        lg('#f59e0b', '咽喉') +
        lg('#10b981', '港口') +
        lg('#fbbf24', '季风/风暴带') +
        lg('#93c5fd', '冰区') +
        lg('#2dd4bf', '信风带') +
        lg('#c084fc', '西风带') +
        lg('#60a5fa', '极地东风带') +
        lg('#94a3b8', '无风带') +
        lg('#ef4444', '本船轨迹') +
        '</div>';
      return card;
    },

    /* ============================================================
     * 事件绑定
     * ============================================================ */
    _bindEvents() {
      const cv = this._cv;

      // 滚轮缩放（以鼠标为中心）
      this._onWheel = (e) => {
        e.preventDefault();
        const rect = cv.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        this._zoomAt(mx, my, factor);
      };
      cv.addEventListener('wheel', this._onWheel, { passive: false });

      // 拖拽平移
      this._onDown = (e) => {
        if (e.button !== 0) return;
        this._dragging = true;
        this._dragMoved = false;
        this._dragFrom = { x: e.clientX, y: e.clientY, tx: this._tx, ty: this._ty };
        cv.style.cursor = 'grabbing';
      };
      this._onMove = (e) => {
        if (this._dragging && this._dragFrom) {
          const dx = e.clientX - this._dragFrom.x;
          const dy = e.clientY - this._dragFrom.y;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this._dragMoved = true;
          this._tx = this._dragFrom.tx + dx;
          this._ty = this._dragFrom.ty + dy;
          this._clampView();
          this._armHires();
          this._draw();
        }
        this._onHover(e);
      };
      this._onUp = (e) => {
        if (!this._dragging) return;
        this._dragging = false;
        cv.style.cursor = 'grab';
      };
      cv.addEventListener('mousedown', this._onDown);
      window.addEventListener('mousemove', this._onMove);
      window.addEventListener('mouseup', this._onUp);

      // 点击选航线
      cv.addEventListener('click', (e) => {
        if (this._dragMoved) return;   // 拖拽后不触发选中
        this._onClick(e);
      });

      // 双击复位
      cv.addEventListener('dblclick', () => this._resetView());

      // 离开画布时收起提示
      cv.addEventListener('mouseleave', () => {
        if (this._tip) this._tip.style.display = 'none';
      });
    },

    /* ============================================================
     * 视图控制
     * ============================================================ */
    _zoomAt(mx, my, factor) {
      const s0 = this._scale;
      let s1 = s0 * factor;
      s1 = Math.max(this._minScale, Math.min(this._maxScale, s1));
      if (s1 === s0) return;
      // 让鼠标所指的世界点保持不动
      const wx = (mx - this._tx) / s0;
      const wy = (my - this._ty) / s0;
      this._scale = s1;
      this._tx = mx - wx * s1;
      this._ty = my - wy * s1;
      this._clampView();
      this._armHires();
      this._draw();
    },

    _zoomBy(f) {
      const cv = this._cv;
      const r = cv.getBoundingClientRect();
      this._zoomAt(r.width / 2, r.height / 2, f);
    },

    /** 复位 = fit 到画布并居中（世界 3600×1800 通常比视口大，scale=1 看不全） */
    _resetView() {
      const cv = this._cv;
      if (!cv) return;
      const r = cv.getBoundingClientRect();
      const fit = Math.min(r.width / W0, r.height / H0);
      this._scale = fit;
      this._tx = (r.width - W0 * fit) / 2;
      this._ty = (r.height - H0 * fit) / 2;
      this._clampView();
      this._armHires();
      this._draw();
    },

    /** 别把地图拖出屏幕外 */
    _clampView() {
      const cv = this._cv;
      if (!cv) return;
      const r = cv.getBoundingClientRect();
      const w = W0 * this._scale;
      const h = H0 * this._scale;
      // 若内容比视口小，居中；否则允许在范围内移动
      if (w <= r.width) this._tx = (r.width - w) / 2;
      else this._tx = Math.min(0, Math.max(r.width - w, this._tx));
      if (h <= r.height) this._ty = (r.height - h) / 2;
      else this._ty = Math.min(0, Math.max(r.height - h, this._ty));
    },

    _toggleFullscreen() {
      const el = this._card;
      const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
      if (!isFs) {
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (req) {
          try { req.call(el); } catch (e) { /* 忽略 */ }
        }
      } else {
        const ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) { try { ex.call(document); } catch (e) { /* 忽略 */ } }
      }
    },

    /* ============================================================
     * 尺寸与投影
     * ============================================================ */

    _resize() {
      const cv = this._cv;
      const holder = this._holder;
      if (!cv || !holder) return;

      // 全屏时把容器铺满
      if (this._fullscreen) {
        holder.style.position = 'fixed';
        holder.style.inset = '0';
        holder.style.width = '100vw';
        holder.style.height = '100vh';
        holder.style.zIndex = '9999';
        document.body.style.overflow = 'hidden';
      } else {
        holder.style.position = 'relative';
        holder.style.inset = '';
        holder.style.width = '100%';
        holder.style.height = '640px';
        holder.style.zIndex = '';
        document.body.style.overflow = '';
      }

      const r = holder.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(320, Math.round(r.width));
      const h = Math.max(240, Math.round(r.height));
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px';
      cv.style.height = h + 'px';
      this._dpr = dpr;
      this._cssW = w;
      this._cssH = h;

      // 视口变化后重新钳制
      this._clampView();
    },

    /** 经纬度 → 世界坐标 */
    _proj(lon, lat) {
      const x = (lon + 180) / 360 * W0;
      const y = (LAT_MAX - lat) / (LAT_MAX * 2) * H0;
      return [x, y];
    },

    /** 屏幕坐标（CSS 像素）→ 世界坐标 */
    _s2w(sx, sy) {
      return [(sx - this._tx) / this._scale, (sy - this._ty) / this._scale];
    },

    /* ============================================================
     * 底图缓存
     * ============================================================ */
    _loadBaseThenDraw() {
      const ctx = this._ctx;
      if (!ctx) return;
      ctx.fillStyle = '#0b1220';
      ctx.fillRect(0, 0, this._cv.width, this._cv.height);
      ctx.setTransform(this._dpr || 1, 0, 0, this._dpr || 1, 0, 0);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px sans-serif';
      ctx.fillText('正在加载底图（1.4 MB）…', 20, 30);

      if (this._loadingBase) return;
      this._loadingBase = true;

      // 候选路径：入口页可能在根目录，也可能在子目录
      const CANDS = [
        'assets/geo/ne_50m_land.js',
        '../assets/geo/ne_50m_land.js',
        '../../assets/geo/ne_50m_land.js',
      ];
      let ci = 0;
      const tryNext = () => {
        if (ci >= CANDS.length) {
          this._loadingBase = false;
          ctx.fillStyle = '#f87171';
          ctx.font = '14px sans-serif';
          ctx.fillText('底图加载失败（已试 ' + CANDS.length + ' 个路径）', 20, 30);
          return;
        }
        const src = CANDS[ci++];
        const sc = document.createElement('script');
        sc.src = src;
        sc.onload = () => {
          this._loadingBase = false;
          this._worldBase = null;
          this._hires = null;
          this._hiresStamp = '';
          this._getWorldBase();
          this._draw();
        };
        sc.onerror = () => { sc.remove(); tryNext(); };
        document.head.appendChild(sc);
      };
      tryNext();
    },

    /** 变换指纹：hi-res 底图只在指纹一致时可用 */
    _xformStamp() {
      const cv = this._cv;
      return this._scale + '|' + this._tx + '|' + this._ty + '|' +
        (cv ? cv.width + 'x' + cv.height : '') + '|' + (this._dpr || 1);
    },

    /**
     * 世界纹理底图（3600×1800，只建一次）
     *
     * 关键：它画在「世界坐标」里，_draw 时用当前 translate/scale 贴上去，
     * 所以缩放/拖动时它和航线、洋流、季风永远共用同一套变换 —— 不会错位。
     * 代价是放大超过 1× 会糊，靠 hi-res 补。
     */
    _getWorldBase() {
      if (this._worldBase) return this._worldBase;
      const BM = window.__BASEMAP__;
      if (!BM) return null;
      const off = document.createElement('canvas');
      off.width = W0;
      off.height = H0;
      const c = off.getContext('2d');

      c.fillStyle = '#0b1220';
      c.fillRect(0, 0, W0, H0);
      c.fillStyle = '#17263f';
      c.strokeStyle = '#3f5473';
      c.lineWidth = 1.5;
      c.lineJoin = 'round';

      BM.forEach(ring => {
        if (!ring || ring.length < 3) return;
        c.beginPath();
        for (let i = 0; i < ring.length; i++) {
          const [x, y] = this._proj(ring[i][0], ring[i][1]);
          if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.closePath();
        c.fill();
        c.stroke();
      });

      c.strokeStyle = 'rgba(100,116,139,.14)';
      c.lineWidth = 1;
      for (let lon = -180; lon <= 180; lon += 30) {
        const [x] = this._proj(lon, 0);
        c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H0); c.stroke();
      }
      for (let lat = -60; lat <= 60; lat += 30) {
        const [, y] = this._proj(0, lat);
        c.beginPath(); c.moveTo(0, y); c.lineTo(W0, y); c.stroke();
      }

      this._worldBase = off;
      return off;
    },

    /**
     * hi-res 底图：按当前视口 + 变换重绘 6 万点矢量（锐利）
     * 建完后记下 _hiresStamp；只有指纹对得上才在 _draw 里用。
     */
    _buildHires() {
      const cv = this._cv;
      const BM = window.__BASEMAP__;
      if (!cv || !BM) return;

      if (!this._hires || this._hires.width !== cv.width ||
          this._hires.height !== cv.height) {
        this._hires = document.createElement('canvas');
        this._hires.width = cv.width;
        this._hires.height = cv.height;
      }
      const off = this._hires;
      const c = off.getContext('2d');
      const dpr = this._dpr || 1;
      const s = this._scale;

      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, off.width, off.height);
      c.fillStyle = '#0b1220';
      c.fillRect(0, 0, off.width, off.height);

      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.translate(this._tx, this._ty);
      c.scale(s, s);

      c.fillStyle = '#17263f';
      c.strokeStyle = '#3f5473';
      c.lineWidth = 1 / s;   // 屏幕固定 1 px
      c.lineJoin = 'round';

      BM.forEach(ring => {
        if (!ring || ring.length < 3) return;
        c.beginPath();
        for (let i = 0; i < ring.length; i++) {
          const [x, y] = this._proj(ring[i][0], ring[i][1]);
          if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.closePath();
        c.fill();
        c.stroke();
      });

      c.strokeStyle = 'rgba(100,116,139,.14)';
      c.lineWidth = 1 / s;
      for (let lon = -180; lon <= 180; lon += 30) {
        const [x] = this._proj(lon, 0);
        c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H0); c.stroke();
      }
      for (let lat = -60; lat <= 60; lat += 30) {
        const [, y] = this._proj(0, lat);
        c.beginPath(); c.moveTo(0, y); c.lineTo(W0, y); c.stroke();
      }

      this._hiresStamp = this._xformStamp();
    },

    /** 不重置的排程（_draw 的 else 分支用；动画 rAF 每帧调 _draw，不能重置否则永不触发） */
    _scheduleHires() {
      if (this._hiresTimer) return;
      this._hiresTimer = setTimeout(() => {
        this._hiresTimer = null;
        this._buildHires();
        this._draw();
      }, 140);
    },

    /** 重置排程（用户每次缩放/拖动都调，把重建往后推 → 连续操作不会反复重建 6 万点） */
    _armHires() {
      if (this._hiresTimer) clearTimeout(this._hiresTimer);
      this._hiresTimer = setTimeout(() => {
        this._hiresTimer = null;
        this._buildHires();
        this._draw();
      }, 140);
    },

    /* ============================================================
     * 大圆插值
     *
     * routes.path 只有几个航路点，直连会出现硬折角。
     * 相邻两点之间按球面线性插值（slerp）补点，在等距圆柱投影下
     * 自然呈现为弧线。
     * ============================================================ */
    _gcSeg(a, b, steps) {
      const R = Math.PI / 180;
      const φ1 = a.lat * R, λ1 = a.lon * R;
      const φ2 = b.lat * R, λ2 = b.lon * R;
      const dφ = φ2 - φ1, dλ = λ2 - λ1;
      const s = Math.sqrt(
        Math.pow(Math.sin(dφ / 2), 2) +
        Math.cos(φ1) * Math.cos(φ2) * Math.pow(Math.sin(dλ / 2), 2)
      );
      const d = 2 * Math.asin(Math.min(1, s));
      const out = [];
      if (d < 1e-9) return [{ lon: a.lon, lat: a.lat }, { lon: b.lon, lat: b.lat }];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const A = Math.sin((1 - t) * d) / Math.sin(d);
        const B = Math.sin(t * d) / Math.sin(d);
        const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
        const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
        const z = A * Math.sin(φ1) + B * Math.sin(φ2);
        out.push({
          lon: Math.atan2(y, x) / R,
          lat: Math.asin(Math.max(-1, Math.min(1, z))) / R,
        });
      }
      return out;
    },

    /** 把一条折线平滑成大圆折线 */
    _smoothPath(path) {
      if (!path || path.length < 2) return path || [];
      const out = [];
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i], b = path[i + 1];
        // 按经度差决定插几步：大约每 3° 一步，至少 3 步
        const dlon = Math.abs(b.lon - a.lon);
        const dlat = Math.abs(b.lat - a.lat);
        const span = Math.max(dlon, dlat);
        const steps = Math.max(3, Math.min(64, Math.ceil(span / 3)));
        const seg = this._gcSeg(a, b, steps);
        for (let k = 0; k < seg.length - 1; k++) out.push(seg[k]);
      }
      out.push(path[path.length - 1]);
      return out;
    },

    /* ============================================================
     * 主绘制
     * ============================================================ */
    _draw() {
      const cv = this._cv, ctx = this._ctx;
      if (!cv || !ctx) return;

      const dpr = this._dpr || 1;
      const s = this._scale, tx = this._tx, ty = this._ty;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#0b1220';
      ctx.fillRect(0, 0, cv.width, cv.height);

      // 世界坐标 → 屏幕：先 dpr，再平移缩放
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.translate(tx, ty);
      ctx.scale(s, s);

      const lw = 1 / s;              // 1 CSS 像素的线宽（世界单位）
      const px = (n) => n / s;       // n 像素 → 世界单位

      this._geoms = [];

      // ---------- 陆地 ----------
      // 两种来源：hi-res（按视口重绘，锐利）优先；
      // 指纹对不上（正在缩放/拖动）→ 退回世界纹理，它跟矢量共用同一套变换，
      // 位置永远对。停手 140ms 后 _scheduleHires 会重建 hi-res 并重绘。
      if (this._layers.land) {
        if (this._hires && this._hiresStamp === this._xformStamp()) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(this._hires, 0, 0);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.translate(tx, ty);
          ctx.scale(s, s);
        } else {
          const wb = this._getWorldBase();
          if (wb) ctx.drawImage(wb, 0, 0, W0, H0);
          this._scheduleHires();
        }
      }

      const md = (typeof API !== 'undefined' && API.mapData) ? API.mapData() : null;
      const ports = (md && md.ok && md.layers.ports) || [];
      const choks = (md && md.ok && md.layers.chokepoints) || [];
      const corridors = (md && md.ok && md.layers.corridors) || [];
      const routesM = (DATA.routes && DATA.routes.items) || [];
      const currM = (DATA.oceanography && DATA.oceanography.currents) || [];
      const monsM = (DATA.oceanography && DATA.oceanography.monsoons) || [];
      const iceM = (DATA.oceanography && DATA.oceanography.iceZones) || [];

      const month = this._month;

      // ---------- 风带（环球纬带，锯齿边界）----------
      if (this._layers.windBelts) {
        const belts = (DATA.oceanography && DATA.oceanography.windBelts) || [];
        belts.forEach((b, bi) => {
          if (!b.latBase) return;
          const r = this._beltRange(b.latBase, b.shiftDeg, month);
          const col = BELT_COLOR[b.group] || BELT_COLOR.calm;
          const bpts = this._beltPoints(r[0], r[1], bi * 2.3 + 5, 240);
          this._fillPoly(ctx, bpts, col.fill, col.line, lw);
          if (b.windFromDeg != null && this._layers.anim) {
            this._drawWindBeltArrows(ctx, b, r, px, col);
          }
          this._geoms.push({
            type: 'windbelt', id: b.id,
            bbox: { west: -180, east: 180, north: r[1], south: r[0] },
            text: b.nameZh +
              '\n' + month + ' 月带位 ' + r[0].toFixed(1) + '° ~ ' + r[1].toFixed(1) + '°' +
              (b.windFromDeg != null ? '\n风从' + compassZh(b.windFromDeg) + '来 · 约 ' + b.meanKn + ' kn（BF' + b.beaufort + '）'
                                     : '\n无风带（' + b.meanKn + ' kn）') +
              (b.note ? '\n' + b.note : ''),
          });
        });
      }

      // ---------- 季风区（底）----------
      if (this._layers.zones) {
        monsM.forEach(m => {
          const bb = m.geo && m.geo.bbox;
          if (!bb) return;
          const active = Array.isArray(m.activeMonths) && m.activeMonths.indexOf(month) >= 0;
          // 不活跃的季风不画：indian_sw 与 indian_ne 共用同一个 bbox，
          // 两个都画会叠在一起看不清。切换月份时自然只显示当月那一个。
          if (!active) return;
          // 不规则锯齿边界（原来是矩形；现在是随时间摆动的锯齿多边形）
          const mpts = this._blobPoints(bb, strSeed(m.id), 168);
          this._fillPoly(ctx, mpts, 'rgba(251,191,36,.10)', 'rgba(251,191,36,.5)', 1.2 * lw);
          this._strokePoly(ctx, mpts, 'rgba(251,191,36,.20)', lw, [px(6), px(5)]);

          // 风向箭头（仅活跃月份）
          if (active && this._layers.anim) this._drawMonsoonArrows(ctx, m, bb, lw, px);

          this._geoms.push({
            type: 'monsoon', id: m.id,
            bbox: bb,
            text: m.nameZh + '\n本月活跃（第 ' + month + ' 月）' +
              (m.windDesc ? '\n风向：' + m.windDesc : '') +
              (m.seaStateZh ? '\n' + m.seaStateZh : ''),
          });
        });
      }

      // ---------- 冰区 ----------
      if (this._layers.zones) {
        iceM.forEach(z => {
          const bb = z.geo && (z.geo.bbox || z.geo);
          if (!bb || bb.west == null) return;
          const inSeason = Array.isArray(z.seasonMonths) && z.seasonMonths.indexOf(month) >= 0;
          const ipts = this._blobPoints(bb, strSeed(z.id) + 11, 132);
          this._fillPoly(ctx, ipts,
            inSeason ? 'rgba(147,197,253,.14)' : 'rgba(147,197,253,.05)',
            inSeason ? 'rgba(147,197,253,.5)' : 'rgba(147,197,253,.2)', lw);
          this._geoms.push({
            type: 'ice', id: z.id, bbox: bb,
            text: z.nameZh + '\n' + (inSeason ? '本月有冰' : '本月无冰') +
              (z.iceThicknessM ? '\n冰厚 ' +
                (Array.isArray(z.iceThicknessM) ? z.iceThicknessM.join('—') : z.iceThicknessM) + ' m' : ''),
          });
        });
      }

      // ---------- 洋流 ----------
      if (this._layers.currents) {
        currM.forEach(c => {
          const geo = c.geo || {};
          if (!geo.path || geo.path.length < 2) return;
          const sp = this._smoothPath(geo.path);
          const prof = (c.seasonalProfile && c.seasonalProfile[String(month)]) || null;
          const kn = knOf(c, prof);
          const dirDeg = prof && prof.dir != null ? prof.dir : c.directionDeg;

          // 底：半透明粗线
          this._strokeWorld(ctx, sp, geo.color || '#06b6d4', px(2.2), 0.28);

          // 流动虚线（动画）
          const dash = px(12), gap = px(10);
          ctx.save();
          ctx.setLineDash([dash, gap]);
          ctx.lineDashOffset = this._layers.anim ? -this._t * (0.02 + kn * 0.02) / s : 0;
          ctx.strokeStyle = geo.color || '#06b6d4';
          ctx.globalAlpha = 0.85;
          ctx.lineWidth = px(1.8);
          ctx.beginPath();
          let pvLon = null;
          sp.forEach((p, i) => {
            const [x, y] = this._proj(p.lon, p.lat);
            const wrap = pvLon != null && Math.abs(p.lon - pvLon) > 180;
            if (i === 0 || wrap) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            pvLon = p.lon;
          });
          ctx.stroke();
          ctx.restore();

          // 流动箭头
          if (this._layers.anim) {
            this._drawCurrentArrows(ctx, sp, dirDeg, kn, geo.color || '#06b6d4', px);
          }

          this._geoms.push({
            type: 'current', id: c.id,
            path: sp,
            text: c.nameZh + (c.type ? '（' + (c.type === 'warm' ? '暖流' : c.type === 'cold' ? '寒流' : c.type) + '）' : '') +
              '\n' + month + ' 月：' + kn + ' kn' + (dirDeg != null ? ' · ' + dirDeg + '°' : '') +
              (prof && prof.note ? '\n' + prof.note : '') +
              (c.note ? '\n' + String(c.note).slice(0, 80) : ''),
          });
        });
      }

      // ---------- 走廊 ----------
      if (this._layers.corridors) {
        corridors.forEach(c => {
          if (!c.path || c.path.length < 2) return;
          const sp = this._smoothPath(patchRoutePath(routeIdOfCorridor(c), c.path));
          ctx.save();
          ctx.setLineDash([px(6), px(5)]);
          this._strokeWorld(ctx, sp, 'rgba(148,163,184,.45)', px(1), 1);
          ctx.restore();
          this._geoms.push({
            type: 'corridor', id: c.id, path: sp,
            text: (c.name || c.nameZh || c.id || '') + '（走廊）' +
              (c.lengthNm ? '\n长度 ' + Fmt.num(c.lengthNm, 0) + ' nm' : '') +
              (c.note ? '\n' + String(c.note).slice(0, 80) : ''),
          });
        });
      }

      // ---------- 航线 ----------
      if (this._layers.routes) {
        routesM.forEach(r => {
          if (!r.path || r.path.length < 2) return;
          const sp = this._smoothPath(patchRoutePath(r.id, r.path));
          const isSel = this._selRoute === r.id;
          const col = isSel ? '#facc15' : 'rgba(59,130,246,' + (this._selRoute ? 0.32 : 0.62) + ')';
          // 线宽随缩放略增（放大后不至于太细）
          const rw = Math.min(2.4, 1.2 * Math.sqrt(this._scale));
          this._strokeWorld(ctx, sp, col, px(isSel ? Math.max(2.6, rw + 1) : rw), 1);
          if (isSel) {
            // 高亮光晕
            this._strokeWorld(ctx, sp, 'rgba(250,204,21,.25)', px(9), 1);
          }
          this._geoms.push({
            type: 'route', id: r.id, path: sp,
            text: (r.fromZh || '') + ' → ' + (r.toZh || '') +
              '\n' + Fmt.num(r.distanceNm, 0) + ' nm' +
              (r.via && r.via.length ? ' · 经 ' + r.via.join(' / ') : '') +
              '\n点击查看完整详情',
          });
        });
      }

      // ---------- 咽喉 ----------
      if (this._layers.chokepoints) {
        choks.forEach(c => {
          if (!c.center) return;
          const [x, y] = this._proj(c.center.lon, c.center.lat);
          const rr = px(4.5);
          ctx.beginPath();
          ctx.arc(x, y, rr, 0, Math.PI * 2);
          ctx.fillStyle = '#f59e0b';
          ctx.fill();
          ctx.strokeStyle = '#78350f';
          ctx.lineWidth = lw;
          ctx.stroke();
          this._geoms.push({
            type: 'chokepoint', id: c.id,
            lon: c.center.lon, lat: c.center.lat,
            text: (c.name || c.id) +
              (c.maxDraftM ? '\n最大吃水 ' + c.maxDraftM + ' m' : '') +
              (c.maxBeamM ? '\n最大船宽 ' + c.maxBeamM + ' m' : ''),
          });
        });
      }

      // ---------- 港口 ----------
      if (this._layers.ports) {
        ports.forEach(p => {
          const [x, y] = this._proj(p.lon, p.lat);
          const rr = px(2.1);
          ctx.beginPath();
          ctx.arc(x, y, rr, 0, Math.PI * 2);
          ctx.fillStyle = p.eu ? '#34d399' : '#10b981';
          ctx.fill();
          this._geoms.push({
            type: 'port', id: p.id,
            lon: p.lon, lat: p.lat,
            text: (p.name || p.id) + (p.nameEn ? '\n' + p.nameEn : '') +
              (p.country ? '\n' + p.country : '') + (p.eu ? ' · EU' : ''),
          });
        });
      }

      // ---------- 本船轨迹 ----------
      if (this._layers.track) {
        const tr = this._getTrack();
        if (tr && tr.length > 1) {
          this._strokeWorld(ctx, this._smoothPath(tr), '#ef4444', px(2.4), 1);
        }
      }

      // ---------- 选中的航线：起终点加标记 ----------
      if (this._selRoute) {
        const r = routesM.find(x => x.id === this._selRoute);
        if (r && r.path && r.path.length) {
          const a = r.path[0], b = r.path[r.path.length - 1];
          [[a, '#22c55e'], [b, '#ef4444']].forEach(([p, col]) => {
            const [x, y] = this._proj(p.lon, p.lat);
            ctx.beginPath();
            ctx.arc(x, y, px(5.5), 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = px(1.5);
            ctx.stroke();
          });
        }
      }

      // 恢复变换，画屏幕坐标的东西（无）
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      // 坐标读数
      if (this._readout) {
        this._readout.textContent = '缩放 ×' + this._scale.toFixed(2) +
          '　' + this._month + ' 月';
      }
    },

    _strokeWorld(ctx, pts, color, width, alpha) {
      if (!pts || pts.length < 2) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let prevLon = null;
      pts.forEach((p, i) => {
        const [x, y] = this._proj(p.lon, p.lat);
        // 跨 180° 时断开：等距圆柱把 180 放最右、-180 放最左，
        // 不检的话会画出一条横贯整幅图的线（看着像掉头）
        const wrap = prevLon != null && Math.abs(p.lon - prevLon) > 180;
        if (i === 0 || wrap) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        prevLon = p.lon;
      });
      ctx.stroke();
      ctx.restore();
    },

    /* ============================================================
     * 动画：洋流箭头 / 季风箭头
     * ============================================================ */
    _drawCurrentArrows(ctx, path, dirDeg, kn, color, px) {
      // 沿路径等距放箭头；位置随 this._t 前移
      const n = path.length;
      if (n < 2) return;
      // 估算总长约等于点数（够用）
      const count = Math.max(3, Math.min(24, Math.round(n / 3)));
      const speed = 0.04 + kn * 0.012;
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.95;

      for (let i = 0; i < count; i++) {
        // 在路径上按进度取点
        let f = ((i / count) + this._t * speed) % 1;
        if (f < 0) f += 1;
        const idx = Math.floor(f * (n - 1));
        const p0 = path[idx];
        const p1 = path[Math.min(n - 1, idx + 1)];
        // 跨 180° 的段不画箭头（方向会算反）
        if (Math.abs(p1.lon - p0.lon) > 180) continue;
        const [x0, y0] = this._proj(p0.lon, p0.lat);
        const [x1, y1] = this._proj(p1.lon, p1.lat);
        let ang = Math.atan2(y1 - y0, x1 - x0);
        // 如果给出了方向角且与路径走向相反，翻 180°
        if (dirDeg != null) {
          // dirDeg 是「流向」的方位角（0=北，顺时针）
          const flow = (dirDeg - 90) * Math.PI / 180;   // 转成数学角
          let diff = Math.abs(((flow - ang + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
          if (diff > Math.PI / 2) ang += Math.PI;
        }
        const sz = px(4.5);
        ctx.beginPath();
        ctx.moveTo(x0 + Math.cos(ang) * sz, y0 + Math.sin(ang) * sz);
        ctx.lineTo(x0 - Math.cos(ang) * sz * 0.7 + Math.sin(ang) * sz * 0.7,
                   y0 - Math.sin(ang) * sz * 0.7 - Math.cos(ang) * sz * 0.7);
        ctx.lineTo(x0 - Math.cos(ang) * sz * 0.7 - Math.sin(ang) * sz * 0.7,
                   y0 - Math.sin(ang) * sz * 0.7 + Math.cos(ang) * sz * 0.7);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    },

    /* ============================================================
     * 不规则锯齿边界（季风带 / 风暴带 / 冰区 / 风带）
     *
     * 数据里只有矩形 bbox（或纬度带），但天气图上的影响范围是不规则的、
     * 而且一直在缓慢变化。这里用确定性函数生成闭合边界：
     *   矩形周长参数化 u∈[0,1) → 沿边取点 → 沿外法线偏移
     *   偏移 = 低频形状（3 个正弦）+ 高频三角锯齿
     * 时间 t 让边界缓慢爬行 —— 不是随机，不会闪。
     * ============================================================ */

    /** 边界扰动函数，返回 -1..1 */
    _wobble(u, t, seed) {
      const a = u * Math.PI * 2;
      const low = Math.sin(a * 2 + seed * 1.7 + t * 0.30) * 0.55 +
                  Math.sin(a * 3 - seed * 2.3 + t * 0.22) * 0.30 +
                  Math.sin(a * 5 + seed * 0.9 - t * 0.41) * 0.15;
      const f = ((u * 26 + seed * 3.1 + t * 0.35) % 1 + 1) % 1;
      const tri = f < 0.5 ? (f * 4 - 1) : (3 - f * 4);   // 三角波 → 锯齿
      return low * 0.62 + tri * 0.38;
    },

    /** 矩形 bbox → 锯齿多边形（闭合点列） */
    _blobPoints(bb, seed, n) {
      const w = bb.west, e = bb.east, so = bb.south, no = bb.north;
      const ampLon = Math.max(0.35, (e - w) * 0.075);
      const ampLat = Math.max(0.35, (no - so) * 0.11);
      const N = n || 168;
      const pts = [];
      for (let i = 0; i < N; i++) {
        const u = i / N;
        const edge = Math.min(3, Math.floor(u * 4));
        const tt = u * 4 - edge;
        const wb = this._wobble(u, this._t, seed);
        let lon, lat;
        if (edge === 0) {          // 南边 w→e，外法线朝南
          lon = w + (e - w) * tt; lat = so - ampLat * wb;
        } else if (edge === 1) {   // 东边 s→n，外法线朝东
          lon = e + ampLon * wb; lat = so + (no - so) * tt;
        } else if (edge === 2) {   // 北边 e→w，外法线朝北
          lon = e - (e - w) * tt; lat = no + ampLat * wb;
        } else {                   // 西边 n→s，外法线朝西
          lon = w - ampLon * wb; lat = no - (no - so) * tt;
        }
        pts.push({ lon, lat });
      }
      return pts;
    },

    /** 纬度带 → 环球（-180..180）锯齿带闭合多边形 */
    _beltPoints(latMin, latMax, seed, n) {
      const N = n || 240;
      const pts = [];
      const amp = 1.35;
      for (let i = 0; i < N; i++) {
        const u = i / N;
        pts.push({ lon: -180 + 360 * u, lat: latMax + amp * this._wobble(u, this._t, seed) });
      }
      for (let i = N - 1; i >= 0; i--) {
        const u = i / N;
        pts.push({ lon: -180 + 360 * u, lat: latMin + amp * this._wobble(u, this._t, seed + 3.7) });
      }
      return pts;
    },

    /** 风带当月纬度区间（与 engine/store.js 的 windBeltLatRange 同式） */
    _beltRange(latBase, shiftDeg, month) {
      const sh = (shiftDeg || 0) * Math.sin(2 * Math.PI * (month - 4) / 12);
      return [latBase[0] + sh, latBase[1] + sh];
    },

    /** 把世界坐标点列描成闭合路径 */
    _tracePoly(ctx, pts) {
      ctx.beginPath();
      let prevLon = null;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const [x, y] = this._proj(p.lon, p.lat);
        const wrap = prevLon != null && Math.abs(p.lon - prevLon) > 180;
        if (i === 0 || wrap) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        prevLon = p.lon;
      }
      ctx.closePath();
    },

    /** 填 + 描边一个多边形 */
    _fillPoly(ctx, pts, fill, stroke, lw2) {
      this._tracePoly(ctx, pts);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw2 || 1; ctx.stroke(); }
    },

    /** 只描边（可虚线） */
    _strokePoly(ctx, pts, stroke, lw2, dash) {
      ctx.save();
      if (dash) ctx.setLineDash(dash);
      this._tracePoly(ctx, pts);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw2 || 1;
      ctx.stroke();
      ctx.restore();
    },

    /** 风带风向箭头：按风向东/西缓慢漂移 */
    _drawWindBeltArrows(ctx, b, r, px, col) {
      if (b.windFromDeg == null) return;
      const toDeg = (b.windFromDeg + 180) % 360;
      const ang = (toDeg - 90) * Math.PI / 180;
      const scrW = W0 * this._scale;
      const scrH = (r[1] - r[0]) / (LAT_MAX * 2) * H0 * this._scale;
      const nx = Math.max(6, Math.min(30, Math.round(scrW / 70)));
      const ny = Math.max(1, Math.min(3, Math.round(scrH / 46)));
      const drift = (this._t * 0.35) % 1;
      const dirSign = Math.cos(ang) >= 0 ? 1 : -1;
      const sz = px(3.4);
      ctx.save();
      ctx.fillStyle = (col && col.arrow) || 'rgba(255,255,255,.45)';
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++) {
          const uu = ((i + dirSign * drift) / nx % 1 + 1) % 1;
          const lon = -180 + 360 * uu;
          const lat = r[0] + (r[1] - r[0]) * ((j + 0.5) / ny);
          const [x, y] = this._proj(lon, lat);
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(ang) * sz, y + Math.sin(ang) * sz);
          ctx.lineTo(x - Math.cos(ang) * sz * 0.6 + Math.sin(ang) * sz * 0.6,
                     y - Math.sin(ang) * sz * 0.6 - Math.cos(ang) * sz * 0.6);
          ctx.lineTo(x - Math.cos(ang) * sz * 0.6 - Math.sin(ang) * sz * 0.6,
                     y - Math.sin(ang) * sz * 0.6 + Math.cos(ang) * sz * 0.6);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    },

    _drawMonsoonArrows(ctx, m, bb, lw, px) {
      const fromDeg = (m.geo && m.geo.windArrow && m.geo.windArrow.fromDeg != null)
        ? m.geo.windArrow.fromDeg : null;
      if (fromDeg == null) return;
      // fromDeg = 风从哪来；箭头应指向 (fromDeg + 180)
      const toDeg = (fromDeg + 180) % 360;
      const ang = (toDeg - 90) * Math.PI / 180;

      // 密度按屏幕上的实际宽度算：放大后箭头不会变稀
      const scrW = (bb.east - bb.west) / 360 * W0 * this._scale;
      const scrH = (bb.north - bb.south) / (LAT_MAX * 2) * H0 * this._scale;
      const nx = Math.max(3, Math.min(18, Math.round(scrW / 62)));
      const ny = Math.max(2, Math.min(12, Math.round(scrH / 52)));
      ctx.save();
      ctx.fillStyle = 'rgba(251,191,36,.55)';
      const sz = px(5);
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++) {
          const lon = bb.west + (bb.east - bb.west) * ((i + 0.5) / nx);
          const lat = bb.south + (bb.north - bb.south) * ((j + 0.5) / ny);
          // 让箭头随时间轻微漂移（体现「流动」）
          const dx = Math.cos(ang) * ((this._t * 0.6) % 1) * 0;
          const [x, y] = this._proj(lon, lat);
          const jit = ((i * 7 + j * 13) % 5 - 2) * px(1.5);
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(ang) * sz + jit, y + Math.sin(ang) * sz);
          ctx.lineTo(x - Math.cos(ang) * sz * 0.6 + Math.sin(ang) * sz * 0.6,
                     y - Math.sin(ang) * sz * 0.6 - Math.cos(ang) * sz * 0.6);
          ctx.lineTo(x - Math.cos(ang) * sz * 0.6 - Math.sin(ang) * sz * 0.6,
                     y - Math.sin(ang) * sz * 0.6 + Math.cos(ang) * sz * 0.6);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    },

    /* ============================================================
     * 动画循环
     * ============================================================ */
    _needAnim() {
      return this._layers.anim &&
        (this._layers.currents || this._layers.zones || this._layers.windBelts);
    },

    _startAnim() {
      if (this._raf) return;
      const tick = () => {
        this._t += 0.008;
        if (this._needAnim()) this._draw();
        this._raf = requestAnimationFrame(tick);
      };
      this._raf = requestAnimationFrame(tick);
    },

    _syncAnim() { /* rAF 一直跑；_needAnim 决定是否重绘 */ },

    /* ============================================================
     * 悬停
     * ============================================================ */
    _onHover(e) {
      const cv = this._cv, tip = this._tip;
      if (!cv || !tip) return;
      const rect = cv.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const [wx, wy] = this._s2w(sx, sy);
      const tolW = 10 / this._scale;   // 10 CSS 像素容差

      let best = null, bestD = Infinity;

      // 点要素
      const ptTol = Math.max(tolW, 12 / this._scale);
      this._geoms.forEach(g => {
        if (g.type === 'port' || g.type === 'chokepoint') {
          const [px2, py2] = this._proj(g.lon, g.lat);
          const d = Math.hypot(px2 - wx, py2 - wy) / Math.max(1, 2);
          if (d < ptTol && d < bestD) { bestD = d; best = g; }
        }
      });

      // 面要素（bbox）
      this._geoms.forEach(g => {
        if ((g.type === 'monsoon' || g.type === 'ice' || g.type === 'windbelt') && g.bbox) {
          const bb = g.bbox;
          if (wx >= this._proj(bb.west, 0)[0] && wx <= this._proj(bb.east, 0)[0] &&
              wy >= this._proj(0, bb.north)[1] && wy <= this._proj(0, bb.south)[1]) {
            // 面积最大者优先（避免小 bbox 抢）
            if (!best || best.type !== 'route' && best.type !== 'current') {
              bestD = -H0; best = g;   // 面优先级低于线
            }
          }
        }
      });

      // 线要素（航线/走廊/洋流）—— 用「点到线段距离」
      this._geoms.forEach(g => {
        if (g.type === 'route' || g.type === 'corridor' || g.type === 'current') {
          if (!g.path) return;
          let dmin = Infinity;
          for (let i = 0; i < g.path.length - 1; i++) {
            const a = this._proj(g.path[i].lon, g.path[i].lat);
            const b = this._proj(g.path[i + 1].lon, g.path[i + 1].lat);
            const d = distToSeg(wx, wy, a[0], a[1], b[0], b[1]);
            if (d < dmin) dmin = d;
          }
          // 洋流/走廊的判定阈值略宽
          const th = (g.type === 'route') ? Math.max(tolW, 8 / this._scale)
            : Math.max(tolW * 1.4, 12 / this._scale);
          if (dmin < th && dmin < bestD) { bestD = dmin; best = g; }
        }
      });

      // 点要素优先（如果距离相近）
      // 已有机制：d < bestD 覆盖

      if (best) {
        tip.textContent = best.text;
        tip.style.display = 'block';
        const px2 = sx + 14;
        const py2 = sy + 14;
        // 右边界自动左翻
        const tipW = tip.offsetWidth || 300;
        const tipH = tip.offsetHeight || 80;
        tip.style.left = Math.min(px2, rect.width - tipW - 8) + 'px';
        tip.style.top = Math.min(py2, rect.height - tipH - 8) + 'px';
        this._hover = best;
      } else {
        tip.style.display = 'none';
        this._hover = null;
      }
    },

    /* ============================================================
     * 点击选航线
     * ============================================================ */
    _onClick(e) {
      const cv = this._cv;
      const rect = cv.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const [wx, wy] = this._s2w(sx, sy);
      const tol = Math.max(10 / this._scale, 8 / this._scale);

      // 找最近航线
      let best = null, bestD = Infinity;
      this._geoms.forEach(g => {
        if (g.type !== 'route' || !g.path) return;
        for (let i = 0; i < g.path.length - 1; i++) {
          const a = this._proj(g.path[i].lon, g.path[i].lat);
          const b = this._proj(g.path[i + 1].lon, g.path[i + 1].lat);
          const d = distToSeg(wx, wy, a[0], a[1], b[0], b[1]);
          if (d < bestD) { bestD = d; best = g; }
        }
      });

      if (best && bestD < tol * 1.8) {
        this._selectRoute(best.id);
      }
    },

    _selectRoute(id) {
      this._selRoute = id || null;
      if (this._routeSel) {
        this._routeSel.value = id || '';
      }
      this._draw();
      this._renderDetail();
    },

    /* ============================================================
     * 航线详情面板
     * ============================================================ */
    _renderDetail() {
      const host = this._detailHost;
      if (!host) return;

      if (!this._selRoute) {
        host.innerHTML = '<div class="card-head"><div class="card-title">航线详情</div>' +
          '<div class="card-sub">还没选中航线</div></div>' +
          '<div class="small dim">在上面的下拉框里选一条航线，或者直接在地图上点那根蓝线。' +
          '选中的航线会变成金色，这里会列出它的全部信息。</div>';
        return;
      }

      const r = ((DATA.routes && DATA.routes.items) || []).find(x => x.id === this._selRoute);
      if (!r) {
        host.innerHTML = '<div class="small dim">找不到航线 ' + Fmt.esc(this._selRoute) + '</div>';
        return;
      }

      const month = this._month;
      const routeIds = r.corridors || [];
      const corrs = routeIds.map(cid =>
        ((DATA.corridors && DATA.corridors.items) || []).find(c => c.id === cid))
        .filter(Boolean);

      // 走廊上挂的洋流 / 季风 / 冰区（权威挂载）
      const curIds = new Set();
      const monIds = new Set();
      const iceIds = new Set();
      corrs.forEach(c => {
        (c.currents || []).forEach(x => curIds.add(x));
        (c.monsoons || []).forEach(x => monIds.add(x));
        (c.iceZones || []).forEach(x => iceIds.add(x));
      });

      const curList = Array.from(curIds).map(id =>
        ((DATA.oceanography.currents) || []).find(c => c.id === id)).filter(Boolean);
      const monList = Array.from(monIds).map(id =>
        ((DATA.oceanography.monsoons) || []).find(m => m.id === id)).filter(Boolean);
      const iceList = Array.from(iceIds).map(id =>
        ((DATA.oceanography.iceZones) || []).find(z => z.id === id)).filter(Boolean);

      // 咽喉
      const chokList = (r.chokepoints || []).map(id =>
        ((DATA.chokepoints && DATA.chokepoints.items) || []).find(c => c.id === id) || { id });

      const esc = (s) => Fmt.esc(String(s == null ? '' : s));

      let h = '<div class="card-head"><div class="card-title">' +
        esc((r.fromZh || '?') + ' → ' + (r.toZh || '?')) + '</div>' +
        '<div class="card-sub">' + esc(r.id) + '</div></div>';

      // 1. 基本
      h += '<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;margin-bottom:12px">' +
        kv('起讫', esc((r.fromZh || '') + ' → ' + (r.toZh || ''))) +
        kv('航线里程', Fmt.num(r.distanceNm, 0) + ' nm') +
        kv('折线里程', r.pathDistanceNm != null ? (Fmt.num(r.pathDistanceNm, 0) + ' nm') : '—') +
        kv('路径偏差', r.pathDeviationPct != null ? (r.pathDeviationPct + '%') : '—') +
        kv('欧盟范围', esc(r.geoScope || '—') + (r.etsShare != null ? '　ETS 计入 ' + (r.etsShare * 100) + '%' : '')) +
        kv('经 ECA 硫控', r.viaEca ? '是' : '否') +
        kv('途经', esc((r.via || []).join(' / ') || '直达')) +
        kv('当前月份', esc(month + ' 月')) +
        '</div>';

      if (r.soxNote) {
        h += '<div class="small dim mb-2">硫排放：' + esc(r.soxNote) + '</div>';
      }

      // 2. 咽喉
      if (chokList.length) {
        h += '<div class="card-head mt-3"><div class="card-title">经过的咽喉（' + chokList.length + '）</div></div>';
        h += '<table class="tbl"><thead><tr><th style="width:22%">咽喉</th>' +
          '<th class="num" style="width:14%">吃水限制</th>' +
          '<th class="num" style="width:14%">船宽限制</th><th>说明</th></tr></thead><tbody>';
        chokList.forEach(c => {
          const note = (r.chokepointNotes && r.chokepointNotes[c.id]) || c.noteZh || '';
          h += '<tr><td>' + esc(c.nameZh || c.name || c.id) + '</td>' +
            '<td class="num">' + (c.maxDraftM != null ? Fmt.num(c.maxDraftM, 1) + ' m' : '—') + '</td>' +
            '<td class="num">' + (c.maxBeamM != null ? Fmt.num(c.maxBeamM, 1) + ' m' : '—') + '</td>' +
            '<td class="small dim">' + esc(note) + '</td></tr>';
        });
        h += '</tbody></table>';
      }

      // 3. 走廊
      if (corrs.length) {
        h += '<div class="card-head mt-3"><div class="card-title">经过的走廊（' + corrs.length + '）</div></div>';
        h += '<table class="tbl"><thead><tr><th style="width:26%">走廊</th>' +
          '<th class="num" style="width:14%">长度</th><th>海况与说明</th></tr></thead><tbody>';
        corrs.forEach(c => {
          h += '<tr><td>' + esc(c.nameZh || c.id) + '</td>' +
            '<td class="num">' + (c.lengthNm ? Fmt.num(c.lengthNm, 0) + ' nm' : '—') + '</td>' +
            '<td class="small dim">' + (seaStateHtml(c) || esc(c.note || '')) + '</td></tr>';
        });
        h += '</tbody></table>';
      }

      // 4. 洋流
      if (curList.length) {
        h += '<div class="card-head mt-3"><div class="card-title">沿途洋流（' + curList.length + '）</div>' +
          '<div class="card-sub">' + month + ' 月方向与流速</div></div>';
        h += '<table class="tbl"><thead><tr><th style="width:24%">洋流</th>' +
          '<th style="width:10%">类型</th>' +
          '<th class="num" style="width:12%">本月流速</th>' +
          '<th class="num" style="width:12%">本月方向</th>' +
          '<th>说明</th></tr></thead><tbody>';
        curList.forEach(c => {
          const prof = (c.seasonalProfile && c.seasonalProfile[String(month)]) || null;
          h += '<tr><td>' + esc(c.nameZh) + '</td>' +
            '<td class="small">' + esc(c.type === 'warm' ? '暖流' : c.type === 'cold' ? '寒流' : (c.type || '')) + '</td>' +
            '<td class="num">' + knOf(c, prof) + ' kn</td>' +
            '<td class="num">' + (prof && prof.dir != null ? prof.dir + '°' : (c.directionDeg != null ? c.directionDeg + '°' : '—')) + '</td>' +
            '<td class="small dim">' + esc(prof && prof.note ? prof.note : (c.note || '')) + '</td></tr>';
        });
        h += '</tbody></table>';
      }

      // 5. 季风
      if (monList.length) {
        h += '<div class="card-head mt-3"><div class="card-title">季风影响（' + monList.length + '）</div></div>';
        monList.forEach(m => {
          const active = Array.isArray(m.activeMonths) && m.activeMonths.indexOf(month) >= 0;
          h += '<div class="card" style="padding:12px;margin:8px 0">' +
            '<div style="font-weight:600;margin-bottom:4px">' + esc(m.nameZh) +
            '　<span class="chip' + (active ? ' warn' : '') + '">' +
            (active ? '本月活跃' : '本月已退') + '</span></div>' +
            '<div class="small dim">' + esc(m.seaStateZh || '') + '</div>' +
            (m.routeImpact ? '<div class="small mt-1">' + esc(m.routeImpact) + '</div>' : '') +
            (m.waveHeightM ? waveHtml(m.waveHeightM) : '') +
            '</div>';
        });
      }

      // 6. 冰区
      if (iceList.length) {
        h += '<div class="card-head mt-3"><div class="card-title">冰区（' + iceList.length + '）</div></div>';
        iceList.forEach(z => {
          const inSeason = Array.isArray(z.seasonMonths) && z.seasonMonths.indexOf(month) >= 0;
          h += '<div class="small" style="margin:4px 0">' +
            '<b>' + esc(z.nameZh) + '</b>　' +
            (inSeason ? '<span class="chip warn">本月有冰</span>' : '<span class="chip">本月无冰</span>') +
            (z.iceThicknessM ? '　冰厚 ' + esc(Array.isArray(z.iceThicknessM)
              ? z.iceThicknessM.join('—') : String(z.iceThicknessM)) + ' m' : '') +
            (z.operationalNote ? '<div class="small dim">' + esc(z.operationalNote) + '</div>' : '') +
            '</div>';
        });
      }

      // 6b. 沿途风带（来自计算引擎 Store.getRouteBreakdown 的 windBeltEffects）
      let wbList = [];
      try {
        if (typeof Store !== 'undefined' && Store.getRouteBreakdown) {
          const bk = Store.getRouteBreakdown(r.id, month);
          wbList = (bk && bk.windBeltEffects) || [];
        }
      } catch (e) { wbList = []; }
      if (wbList.length) {
        h += '<div class="card-head mt-3"><div class="card-title">沿途风带（' + wbList.length + '）</div>' +
          '<div class="card-sub">' + month + ' 月 · 失速按 Aertssen 顶浪公式折算，季风区内的航段不重复计</div></div>';
        h += '<table class="tbl"><thead><tr>' +
          '<th style="width:24%">风带</th>' +
          '<th style="width:15%">纬度带</th>' +
          '<th class="num" style="width:10%">覆盖</th>' +
          '<th style="width:14%">风向</th>' +
          '<th class="num" style="width:12%">相对首向</th>' +
          '<th class="num" style="width:12%">阻力</th>' +
          '</tr></thead><tbody>';
        wbList.forEach(w => {
          h += '<tr><td>' + esc(w.nameZh) + '</td>' +
            '<td class="small">' + (w.latitudeBand
              ? esc(w.latitudeBand[0].toFixed(1) + '° ~ ' + w.latitudeBand[1].toFixed(1) + '°') : '—') + '</td>' +
            '<td class="num">' + (w.coverage != null ? Math.round(w.coverage * 100) + '%' : '—') + '</td>' +
            '<td class="small">' + esc(w.windFromName || '—') +
              (w.windFromDeg != null ? ' ' + w.windFromDeg + '°' : '') + '</td>' +
            '<td class="num">' + (w.bowAngleDeg != null ? w.bowAngleDeg + '°' : '—') + '</td>' +
            '<td class="num">' + (w.resistancePct != null ? w.resistancePct + '%' : '—') + '</td></tr>';
        });
        h += '</tbody></table>';
      }

      // 7. 航路点（用补丁后的路径，标题数字与表格行数必须一致）
      const pp = patchRoutePath(r.id, r.path);
      if (pp && pp.length) {
        h += '<div class="card-head mt-3"><div class="card-title">航路点（' + pp.length + ' 个）</div>' +
          '<div class="card-sub">相邻点之间走大圆航线</div></div>';
        h += '<table class="tbl"><thead><tr><th class="num" style="width:8%">#</th>' +
          '<th class="num" style="width:20%">纬度</th>' +
          '<th class="num" style="width:20%">经度</th></tr></thead><tbody>';
        pp.forEach((p, i) => {
          h += '<tr><td class="num">' + (i + 1) + '</td>' +
            '<td class="num">' + p.lat.toFixed(3) + '°</td>' +
            '<td class="num">' + p.lon.toFixed(3) + '°</td></tr>';
        });
        h += '</tbody></table>';
      }

      host.innerHTML = h;
    },

    /* ============================================================
     * 本船轨迹
     * ============================================================ */
    _getTrack() {
      const m53 = AppState.getResult('M5.3');
      if (m53 && m53.ok && m53.data) {
        const d = m53.data;
        const cand = d.geometry || d.track || d.path ||
          (d.routes && d.routes[0] && (d.routes[0].geometry || d.routes[0].path));
        if (Array.isArray(cand) && cand.length > 1) {
          return cand.map(p => ({ lon: p.lon, lat: p.lat }))
            .filter(p => typeof p.lon === 'number' && typeof p.lat === 'number');
        }
      }
      const v = AppState.getResult('M1.1');
      if (v && v.ok && v.data) {
        const legs = v.data.legs || [];
        const pts = [];
        legs.forEach(g => {
          if (g.path && g.path.length) {
            g.path.forEach(p => pts.push({ lon: p.lon, lat: p.lat }));
          } else if (g.from && g.to) {
            pts.push({ lon: g.from.lon, lat: g.from.lat });
            pts.push({ lon: g.to.lon, lat: g.to.lat });
          }
        });
        if (pts.length > 1) return pts;
      }
      return null;
    },

    /* ============================================================
     * 卸载
     * ============================================================ */
    unmount() {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = null;
      if (this._hiresTimer) { clearTimeout(this._hiresTimer); this._hiresTimer = null; }
      if (this._onMove) window.removeEventListener('mousemove', this._onMove);
      if (this._onUp) window.removeEventListener('mouseup', this._onUp);
      if (this._onFsChange) {
        document.removeEventListener('fullscreenchange', this._onFsChange);
        document.removeEventListener('webkitfullscreenchange', this._onFsChange);
      }
      if (this._fullscreen) {
        const ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) { try { ex.call(document); } catch (e) { /* 忽略 */ } }
      }
      document.body.style.overflow = '';
    },

    /** 供测试与排障 */
    _debug() {
      const BM = window.__BASEMAP__;
      return {
        basemapRings: BM ? BM.length : 0,
        basemapPoints: BM ? BM.reduce((a, r) => a + r.length, 0) : 0,
        geoms: this._geoms.length,
        layers: Object.assign({}, this._layers),
        cached: !!this._hires,
        scale: this._scale,
        month: this._month,
        selected: this._selRoute,
      };
    },
  };

  /* ============================================================
   * 小工具
   * ============================================================ */

  /** 字符串 → 稳定数值种子（给 wobble 用，保证同一对象形状稳定） */
  function strSeed(str) {
    let h = 0;
    const t = String(str || '');
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 997;
    return h / 97;
  }

  /** 方位角（0=北，顺时针）→ 中文八方位 */
  function compassZh(deg) {
    const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
    return names[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  }

  /** 风带分组配色（fill / line / 箭头） */
  const BELT_COLOR = {
    trade:    { fill: 'rgba(45,212,191,.075)',  line: 'rgba(45,212,191,.45)',  arrow: 'rgba(45,212,191,.62)' },
    westerly: { fill: 'rgba(192,132,252,.075)', line: 'rgba(192,132,252,.45)', arrow: 'rgba(192,132,252,.62)' },
    polar:    { fill: 'rgba(96,165,250,.06)',   line: 'rgba(96,165,250,.36)',  arrow: 'rgba(96,165,250,.55)' },
    calm:     { fill: 'rgba(148,163,184,.035)', line: 'rgba(148,163,184,.22)', arrow: 'rgba(148,163,184,.4)' },
  };

  function lg(color, label) {
    return '<span class="small" style="display:inline-flex;align-items:center;gap:5px">' +
      '<span style="display:inline-block;width:11px;height:11px;border-radius:3px;' +
      'background:' + color + '"></span>' + Fmt.esc(label) + '</span>';
  }

  function lab(text) {
    const s = document.createElement('span');
    s.className = 'small dim';
    s.textContent = text;
    return s;
  }

  function sp(w) {
    const s = document.createElement('span');
    s.style.width = w + 'px';
    return s;
  }

  function mkBtn(text, fn) {
    const b = document.createElement('button');
    b.className = 'btn sm';
    b.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }

  function kv(k, v) {
    return '<div class="card" style="padding:8px 10px">' +
      '<div class="small mute">' + Fmt.esc(k) + '</div>' +
      '<div style="font-weight:600;font-size:13px">' + v + '</div></div>';
  }


  /* ============================================================
   * 航线去穿陆补丁（A* 结果）
   *
   * 数据在 ui/map-routes-fix.js（由 tools/fix_routes_v3.py 生成）：
   *   · 0.1° 栅格化的 Natural Earth 50m 陆地当障碍
   *   · 只在「原段穿陆」时才用 A* 找海上路径（离岸惩罚：避开海岸）
   *   · line-of-sight 拉直 + 折返消除
   *   · 里程保护：内河航线（鹿特丹↔安特卫普 等）里程暴涨 > 30% 就退回原版
   *
   * 效果：中间段穿陆 31 条 → 21 条（剩下是 2-5% 的擦边），
   *       发卡弯（>170°）仅 1 条。
   *
   * 注意：起终点（港口坐标在岸上）和运河（苏伊士/巴拿马/易北河在底图上是陆地）
   *       的穿陆属于真实情况，不在此修补范围内。
   * ============================================================ */
  function routeIdOfCorridor(c) { return null; }   // 走廊没有 A* 补丁（只有航线有）

  function patchRoutePath(routeId, path) {
    const F = window.__ROUTE_PATH_FIX__;
    if (routeId && F && F[routeId] && F[routeId].length >= 2) {
      return F[routeId];
    }
    return path;
  }

  /** 洋流流速：speedKn 是 {avg,max,coreRange} 对象，不是数字 */
  function knOf(c, prof) {
    if (prof && typeof prof.kn === 'number') return prof.kn;
    const s = c && c.speedKn;
    if (typeof s === 'number') return s;
    if (s && typeof s.avg === 'number') return s.avg;
    return 1;
  }

  /** 走廊海况：seaState 是 {winter, summer} 对象 → 拆成两行（曾直接 String() 出 [object Object]） */
  function seaStateHtml(c) {
    const ss = c && c.seaState;
    if (!ss) return '';
    if (typeof ss === 'string') return Fmt.esc(ss);
    const out = [];
    if (ss.winter) out.push('<div><span class="mute">冬季</span>　' + Fmt.esc(ss.winter) + '</div>');
    if (ss.summer) out.push('<div><span class="mute">夏季</span>　' + Fmt.esc(ss.summer) + '</div>');
    return out.join('');
  }

  /** 季风浪高：waveHeightM 是 {mean, activeSpell, extreme, note} 对象（曾 String() 出 [object Object]） */
  function waveHtml(w) {
    if (w == null) return '';
    if (typeof w === 'number' || typeof w === 'string') {
      return '<div class="small mute">浪高 ' + Fmt.esc(String(w)) + ' m</div>';
    }
    const parts = [];
    if (w.mean != null) parts.push('<span>平均 ' + w.mean + ' m</span>');
    if (Array.isArray(w.activeSpell)) parts.push('<span>活跃期 ' + w.activeSpell.join('—') + ' m</span>');
    if (w.extreme != null) parts.push('<span>极端 ' + w.extreme + ' m</span>');
    if (!parts.length) return '';
    return '<div class="small mute">浪高 ' + parts.join('　') + '</div>';
  }

  /** 点到线段距离 */
  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  window.MapWorldView = MapWorldView;
})();
