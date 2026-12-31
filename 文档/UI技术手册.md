# 碳舵 CarbonHelm · UI 技术手册

> **这份手册管什么、不管什么**
>
> | 文档 | 管 | 读者 |
> |---|---|---|
> | `docs/UI设计规划.md` | 做什么页面、给谁用、怎么引导、有哪些决策 | 产品 / 评审 |
> | **本文档** | **怎么实现、用什么代码、有什么坑** | **开发者** |
> | `docs/接口契约.md` | 引擎输出长什么样、字段在哪、错误码 | 接入方 |
>
> 三者不重复：规划讲「为什么」，本文讲「怎么写」，契约讲「引擎给什么」。
>
> **基线**：`dist/carbonhelm-core-v1.0-frozen.zip`（coreVersion 1.0.0 / dataVersion 2026-12-04）
> **状态**：编写中，随批次 1—5 逐步补全。

---

## 零、开始之前必须知道的五件事

### 0.1 没有构建工具

```
✗ 没有 node / npm / webpack / vite / rollup
✓ 纯静态：HTML + 原生 JS（ES2017）+ CSS
✓ 打开方式：file:// 双击，或任意静态服务器
```

**这意味着**：
- 不能用 JSX、不能用 TS、不能用 `import`/`export`（`file://` 下模块加载受限）
- 所有 JS 用 IIFE 包起来，挂在全局命名空间上（引擎就是这么写的）
- CSS 直接 `<link>`，不要预处理器

**参考现有引擎的写法**：
```js
(function () {
  'use strict';
  const Foo = { ... };
  window.Foo = Foo;      // 或直接 `const Foo = ...` 在 IIFE 外
})();
```

### 0.2 层序不能乱

引擎的脚本加载顺序是**有依赖的**，UI 必须跟着：

```html
<!-- 1. 数据（最先，其他都依赖它） -->
<script src="../src/data.js"></script>
<script src="../src/schema.js"></script>

<!-- 2. 引擎基础层 -->
<script src="../engine/store.js"></script>      <!-- 索引与查询 -->
<script src="../engine/scale.js"></script>      <!-- 缩放真相源 -->
<script src="../engine/performance.js"></script><!-- 性能推算 -->
<script src="../engine/calc.js"></script>       <!-- 三轨公式 -->
<script src="../engine/api.js"></script>        <!-- 门面 -->
<script src="../engine/formula.js"></script>    <!-- 数学式渲染 -->
<script src="../engine/core.js"></script>       <!-- 框架 -->
<script src="../engine/paginate.js"></script>   <!-- 分页 -->

<!-- 3. 模块注册 -->
<script src="../engine/modules.js"></script>
<script src="../engine/m1.js"></script>
<!-- ... m1b—m5d 共 20 个 -->

<!-- 4. UI 层（在引擎之后） -->
<script src="../ui/app.js"></script>
<script src="../ui/router.js"></script>
<script src="../ui/i18n.js"></script>
<!-- 组件 -->
<script src="../ui/components/stat-card.js"></script>
<!-- ... -->
```

**漏加载会静默失败**——`m4.js` 依赖 `formula.js`，漏了会抛 `ReferenceError` 被 Core 包成 `INTERNAL`，报错指不到源头（本项目踩过一次，92 艘船全部失败）。

### 0.3 只调 `Core.run`，不自己算

**铁律**：UI 层**不重算任何数值**。

```js
// ✓ 对
const r = Core.run('M1.1', { category:'集装箱船', size:232606, routeId:'...', fuel:'vlsfo', month:1 });

// ✗ 错（自己算会被问「你的公式和数据对得上吗」）
const cost = emissions * euaPrice;
```

**理由**：引擎已经做过 22 段审计，UI 里出现第二套算法就是第二套口径。本项目在这上面栽过六次。

### 0.4 每个数字都要能溯源

**不是「最好有」，是硬要求**。

```js
// 任何展示数值的地方都要带溯源入口
StatCard.render({
  label: '应缴配额',
  value: fmt(r.data.etsAnnual.applicableT, 1),
  unit: 'tCO2e',
  trace: r.trace.filter(n => n.id.startsWith('ets.')),  // ← 必须有
});
```

### 0.5 缺数据要显式说，不编

引擎的 `warnings` / `dataGaps` / `unsupported` / `dataMissing` 都必须在 UI 上显示出来。

```js
// M5.1 的 CII 纠正计划没有倒计时
r.data.formatted.missingRows.forEach(x => {
  renderMissing(x.track, x.label, x.note);   // 显示「无倒计时，原因：…」
});
```

---

## 一、技术选型（已定）

| 项 | 选择 | 理由 |
|---|---|---|
| 框架 | **无框架** | 无构建工具；引擎已是原生 |
| 渲染 | 原生 DOM + `innerHTML` 模板串 | 与引擎一致；无需虚拟 DOM |
| 地图 | **Canvas 2D 自绘** | 60,669 个坐标点一次路径绘制约 30—80 ms，够用；无外部库 |
| 图表 | **Canvas 2D 自绘**（折线/饼/龙卷风/时间轴） | 与地图共用一套渲染思路；避免引入 Chart.js 的 CDN 依赖 |
| 状态 | 全局单例 `AppState` | 不需要状态管理库 |
| 持久化 | `localStorage`（走 `Core.saveScenario` / `pushHistory`） | 引擎已有 |
| 样式 | 单文件 `ui/styles.css` + CSS 变量 | 无预处理器 |
| i18n | 静态字典 + `data-i18n` 属性 | 无需运行时框架 |

---

## 二、目录结构

```
E:\学科文件\达飞杯\
├── index.html                 ← UI 入口（唯一页面）
├── assets/
│   └── geo/
│       └── ne_50m_land.compact.json   ← 世界地图底图（1.46 MB / 60,669 点）
├── src/
│   ├── data.js                ← 数据库打包（引擎用）
│   ├── schema.js
│   └── print.css              ← 报告打印样式（M4.3 用）
├── engine/                    ← 计算引擎（29 个 JS，冻结）
├── ui/                        ← 【新建】UI 层
│   ├── app.js                 ← 入口、初始化、全局错误处理
│   ├── router.js              ← 视图切换
│   ├── state.js               ← AppState 单例
│   ├── i18n.js                ← 中英字典
│   ├── styles.css             ← 全局样式与 CSS 变量
│   ├── fmt.js                 ← 格式化工具（数字/日期/百分比）
│   ├── components/            ← 12 个可复用组件
│   │   ├── stat-card.js
│   │   ├── compare-table.js
│   │   ├── trace-drawer.js
│   │   ├── line-chart.js
│   │   ├── pie-chart.js
│   │   ├── tornado-chart.js
│   │   ├── timeline.js
│   │   ├── map-canvas.js
│   │   ├── ai-input.js
│   │   ├── export-panel.js
│   │   ├── form-section.js
│   │   └── warning-banner.js
│   ├── views/                 ← 每个二级界面一个文件
│   │   ├── home.js
│   │   ├── m1-voyage.js       ← 2.1 单航次
│   │   ├── m1-annual.js       ← 2.2 年度
│   │   ├── m1-tracks.js       ← 2.3 三轨结果
│   │   ├── m1-trace.js        ← 2.4 计算轨迹
│   │   ├── m1-assumptions.js  ← 2.5 假设
│   │   ├── m2-library.js …    ← 3.1—3.5
│   │   ├── m3-deficit.js …    ← 4.1—4.4
│   │   ├── m4-report.js …     ← 5.1—5.3
│   │   ├── db-ships.js        ← 6.1 船型库（Apple 式对比）
│   │   ├── db-routes.js …     ← 6.2—6.6
│   │   ├── map-world.js       ← ⑦ 世界地图
│   │   └── m5-calendar.js …   ← 8.1—8.3
│   └── lang/
│       ├── zh.js
│       └── en.js
├── data/                      ← 源数据（冻结）
├── docs/
│   ├── UI设计规划.md
│   ├── UI技术手册.md           ← 本文档
│   └── 接口契约.md
└── dist/
    ├── carbonhelm-core-v1.0-frozen.zip
    └── FROZEN.json
```

**为什么是单页 `index.html`**：`file://` 下多页跳转会丢失全局状态（引擎结果都在内存里）；单页用视图切换，状态不丢。

---

## 三、状态管理 `AppState`

### 3.1 设计

**只存「跨界面要用的东西」，不存渲染细节**。

```js
// ui/state.js
(function () {
  'use strict';

  const AppState = {
    // 当前视图
    view: 'home',              // 见 router.js 的 ROUTES
    lang: 'zh',                // 'zh' | 'en'

    // 各模块最近一次成功的结果（Core.run 的原样返回）
    results: {
      'M1.1': null,
      'M1.2': null,
      'M1.3': null,
      // ... 20 个
    },

    // 用户当前编辑中的输入（表单草稿，切界面不丢）
    draft: {
      voyage: {},              // 2.1 的表单
      annual: {},              // 2.2 的航次表
      pool: [],                // 4.3 的船舶编队
    },

    // UI 偏好
    prefs: {
      mapMonth: 1,             // 世界地图当前月份
      mapLayers: { ports:true, routes:true, corridors:true, chokepoints:true,
                   currents:true, monsoons:true, iceZones:true },
      chartStyle: 'canvas',
    },

    /* ---------- 读写 ---------- */
    set(key, value) { ... },              // 浅设置
    get(key) { ... },
    setResult(id, r) {                    // 存结果
      if (!r || !r.ok) return;
      this.results[id] = r;
      this.emit('result:' + id, r);
    },
    getResult(id) { return this.results[id]; },

    /* ---------- 事件 ---------- */
    on(evt, fn) { ... },
    emit(evt, data) { ... },
  };

  window.AppState = AppState;
})();
```

### 3.2 跨界面数据流

```
2.1 单航次 ──setResult('M1.1')──▶ AppState
                                      │
2.2 年度 ──读 results['M1.1'] 或新算──▶ setResult('M1.2')
                                      │
2.3 三轨 ──Core.run('M1.3', { result: AppState.getResult('M1.2') })
```

**规则**：
- 每个视图在 `mount()` 时先看 `AppState.getResult(upstream)` 有没有
- 有就直接用，没有就提示「请先完成上一步」并给跳转按钮
- **不缓存计算中间量**，只缓存 `Core.run` 的完整返回

---

## 四、路由与导航

### 4.1 不用 URL 路由，用状态切视图

**理由**：`file://` 下 `history.pushState` 受限；且刷新页面会丢失所有计算结果。

```js
// ui/router.js
const ROUTES = {
  'home':             { view: 'HomeView',      nav: 'home',    title: { zh:'首页', en:'Home' } },
  // 模块 1
  'm1.voyage':        { view: 'M1VoyageView',  nav: 'm1',      title: { zh:'单航次计算', en:'Single Voyage' } },
  'm1.annual':        { view: 'M1AnnualView',  nav: 'm1',      title: { zh:'年度汇总', en:'Annual' } },
  // ... 31 个
};

function go(key, params) {
  const r = ROUTES[key];
  if (!r) return console.warn('未知视图', key);
  AppState.view = key;
  renderNav(r.nav);          // 高亮左侧导航
  renderBreadcrumb(key);     // 面包屑
  const view = window[r.view];
  if (!view || !view.mount) return console.error('视图未实现', r.view);
  document.getElementById('view-root').innerHTML = '';
  view.mount(document.getElementById('view-root'), params || {});
}
```

### 4.2 每个视图必须实现三个方法

```js
window.M1VoyageView = {
  mount(host, params) { /* 建 DOM、绑事件、首次渲染 */ },
  unmount() { /* 清理定时器、解绑全局事件 */ },
  refresh() { /* 数据变化后重渲染（可选） */ },
};
```

**`unmount` 必须清理**：定时器、`window.addEventListener`、Canvas 的 requestAnimationFrame。否则切视图会漏。

### 4.3 导航规则（设计规划第三节）

- 左上角**返回**：回该模块的第一个界面
- 右下角**继续**：给 2—3 个下一步
- **Tab 可用性由数据决定**：没有上游结果就灰显

```js
function tabEnabled(key) {
  const need = ROUTES[key].requires;   // 如 'M1.1'
  return !need || !!AppState.getResult(need);
}
```

---

## 五、组件规范

### 5.1 统一约定

**每个组件一个 IIFE，暴露一个对象，方法固定**：

```js
(function () {
  'use strict';

  const StatCard = {
    /**
     * @param {HTMLElement} host  挂载点
     * @param {object} opts
     * @param {string} opts.label      指标名
     * @param {string|number} opts.value  值（已格式化）
     * @param {string} [opts.unit]     单位
     * @param {number} [opts.delta]    与基准的差异百分比
     * @param {string} [opts.deltaGood] 'up'|'down'|null  哪边算好（null = 不判优劣）
     * @param {Array}  [opts.trace]    trace 节点数组，有则显示「怎么算的」
     * @param {string} [opts.note]     补充说明
     */
    render(host, opts) { ... },
    /** 卸载清理 */
    destroy(host) { ... },
  };

  window.StatCard = StatCard;
})();
```

### 5.2 12 个组件清单与关键参数

| 组件 | 关键 opts | 说明 |
|---|---|---|
| `StatCard` | `label/value/unit/delta/deltaGood/trace/note` | 全站用得最多的卡片 |
| `CompareTable` | `columns/rows/highlight/diffMode` | 逐项对比，`diffMode: 'updown'` 只标升降不判优劣 |
| `TraceDrawer` | `title/nodes/source` | 计算溯源抽屉 |
| `LineChart` | `series/xLabel/yLabel/markers` | 折线图，支持多条线 + 红色虚线标记 |
| `PieChart` | `items[{label,value,color}]` | 饼图 |
| `TornadoChart` | `bars[{label,left,right,base}]` | 龙卷风图（M5.2） |
| `Timeline` | `items[{date,label,level}]` | 时间轴（M5.1） |
| `MapCanvas` | `mode:'browse'\|'annotated'`、`month`、`layers`、`highlight`、`onPick` | 世界地图 |
| `AiInput` | `schema/onResult/apiKey` | AI 一句话输入 |
| `ExportPanel` | `document/options` | 三格式导出（M4.3 复用） |
| `FormSection` | `title/fields/values/onChange` | 表单分组 |
| `WarningBanner` | `level:'info'\|'warn'\|'danger'`、`text`、`actions` | 分级警示 |

### 5.3 `StatCard` 的溯源入口（关键）

```js
// 有 trace 时右上角出现「怎么算的」
if (opts.trace && opts.trace.length) {
  const btn = el.querySelector('.stat-trace-btn');
  btn.addEventListener('click', () => {
    TraceDrawer.open(opts.label, opts.trace);
  });
}
```

**`TraceDrawer` 的标准布局**（设计规划 13.2）：

```
┌────────────────────────────────────────┐
│  {label} {value}              [× 关闭]  │
├────────────────────────────────────────┤
│  计算链                                 │
│  {node.id}                             │
│    = {node.formula}                    │
│    = {node.value}                      │
│  ← {node.inputs.join(', ')}            │
│     来源：{node.source}                 │
├────────────────────────────────────────┤
│  口径说明                               │
├────────────────────────────────────────┤
│  [查看完整轨迹]  [在数据库里查看]         │
└────────────────────────────────────────┘
```

---

## 六、世界地图实现（最关键的一块）

### 6.1 数据准备

```js
// 底图：一次性加载，缓存到内存
let BASEMAP = null;
async function loadBasemap() {
  if (BASEMAP) return BASEMAP;
  const res = await fetch('assets/geo/ne_50m_land.compact.json');
  BASEMAP = await res.json();     // 1,420 个要素 / 60,669 点
  return BASEMAP;
}

// 图层：来自 API.mapData()
const layers = API.mapData().layers;
// ports(66) / routes(40) / chokepoints(5) / currents(32) / corridors(22) / zones(季风+冰区)
```

**注意**：`file://` 下 `fetch` 本地 JSON **会被 CORS 拦**。两个办法：
1. 用静态服务器（推荐开发时用 `py -3.12 -m http.server`）
2. 或把底图转成 JS 变量文件（`window.__BASEMAP__ = {...}`），`<script>` 加载不受 CORS 限制

**建议**：做成 `assets/geo/ne_50m_land.js`（1.46 MB 的 JS 赋值），双击 `index.html` 也能用。

### 6.2 投影与坐标换算

用**等距圆柱投影**（`equirectangular`），与 `API.mapData().projection` 一致：

```js
// 经纬度 → 画布坐标
function project(lat, lon, w, h) {
  return {
    x: (lon + 180) / 360 * w,
    y: (90 - lat) / 180 * h,
  };
}
// 反向
function unproject(x, y, w, h) {
  return {
    lon: x / w * 360 - 180,
    lat: 90 - y / h * 180,
  };
}
```

**缩放与平移**：维护 `{ scale, offsetX, offsetY }`，绘制前 `ctx.setTransform(scale, 0, 0, scale, offsetX, offsetY)`。

### 6.3 绘制顺序（后画的在上）

```
1. 海洋底色
2. 陆地（BASEMAP，填充浅灰）
3. 冰区（季节决定是否画）
4. 季风（矩形 + 风向箭头，按 activeMonths 过滤）
5. 洋流（折线 + 方向箭头，按 seasonalProfile 取该月方向与流速）
6. 走廊（粗线）
7. 航线（细线）
8. 咽喉（标记）
9. 港口（点）
10. 高亮覆盖层（标注模式下）
```

### 6.4 月份切换的实现（有真实数据支撑）

```js
function layerVisibleAt(layer, month) {
  switch (layer.kind) {
    case 'monsoon':
      return (layer.activeMonths || []).includes(month);   // 如西南季风 [6,7,8,9]
    case 'ice':
      return (layer.seasonMonths || []).includes(month);   // 如波罗的海 [12,1,2,3,4]
    default:
      return true;
  }
}

// 洋流：方向与流速也随月份变
function currentAt(c, month) {
  const p = c.seasonalProfile && c.seasonalProfile[String(month)];
  return {
    dir:  p && p.dir != null ? p.dir : c.directionDeg,
    kn:   p && p.kn  != null ? p.kn  : (c.speedKn && c.speedKn.avg),
    note: p ? p.note : null,
  };
}
```

**32 条洋流里 26 条有逐月 profile**——地图上选不同月份，箭头方向和线宽（代表流速）真的会变。

### 6.5 性能

- **底图只重建一次**：缩放到某个层级时，把陆地路径缓存成 `Path2D`，之后只做 `ctx.fill(cachedPath)`
- **洋流/航线用简单折线**，不要逐个点画圆
- **重绘用 `requestAnimationFrame`**，拖动时不要每个 `mousemove` 都重绘

```js
let rafPending = false;
function scheduleDraw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; draw(); });
}
```

### 6.6 点击拾取

```js
canvas.addEventListener('click', (e) => {
  const p = unproject(e.offsetX, e.offsetY, w, h);
  // 按优先级找最近元素：港口(8px) > 咽喉(10px) > 航线(6px) > 洋流(5px)
  const hit = pickNearest(p, { ports: 8, chokepoints: 10, routes: 6, currents: 5 });
  if (hit) opts.onPick(hit);
});
```

**命中半径按屏幕像素算，不是经纬度**——否则缩放后手感不一样。

---

## 六之二、M1.1 / M1.2 输出的接入要点（本轮新增）

> 完整字段列表见 `docs/接口契约.md` 第四之二节（243 条路径，自动从真实运行结果生成）。
> 这里只说 **UI 必须处理好的几处**。

### 6-2.1 月份是必填语义，不能留空

```js
// 引擎默认按 1 月；UI 必须让用户看得见这个默认
const month = form.month || 1;

if (!form.month) {
  WarningBanner.show(host, 'info',
    I18N.t('m11.monthDefault'));   // 「未指定月份，按 1 月计算（洋流与季风按月份取）」
}
```

**为什么重要**：洋流（32 条，26 条有逐月 profile）与季风都按月取。
同一艘船同一航线，换月份油耗能差 **14%**（上海→鹿特丹 1 月 3819 t vs 7 月 3285 t）。

**表单里月份选择器必须是可见控件**，不要藏在「高级选项」里。

### 6-2.2 航次结果要分成「海上段 + 通过段」

```js
const v = r.data.voyage;

// ✓ 正确展示
`总时间 ${v.days} 天 = 海上 ${v.seaHours} h + 通过 ${v.transitHours} h`
`总油耗 ${v.fuelT} t = 海上 ${v.seaFuelT} t + 通过 ${v.transitFuelT} t`

// 通过明细逐条列出
v.transits.forEach(t => {
  // 马六甲海峡与新加坡海峡  42.0 h @ 12 kn   504.0 nm   84.1 t
  row(t.name, t.hours + ' h', t.speedLimitKn + ' kn',
      t.distanceNm + ' nm', t.fuelT + ' t', t.source);
});
```

**`seaHours` / `transitHours` 可能为 `null`**（旧场景或数据缺失时），要兜底显示 `—`。

### 6-2.3 通行可行性警示必须显眼

```js
const blocked = r.data.voyage.blockedChokepoints;
if (blocked && blocked.length) {
  WarningBanner.show(host, 'danger', blocked.map(b => b.text).join('；') +
    I18N.t('voyage.infeasible'));
  // 「苏伊士运河吃水上限 20.1 m，本船设计吃水 22 m——本航次实际不可行」
}
```

**这条不能省**。引擎会给超限的船照常算出数字（因为改不了船），
但 UI 必须告诉用户「这趟实际过不去」。

### 6-2.4 三轨结果页加「环境影响」区块

```js
const env = r.data.environment;

// 洋流（9 条逐条可查）
env.currents.forEach(c => {
  row(c.nameZh, c.speedKn + ' kn', c.componentKn + ' kn',
      (c.coverage * 100).toFixed(1) + '%', c.effect, c.basis);
  //  名称        流速         已加权分量     覆盖占比        顺流/逆流   monthly/annual
});

// 季风（只显示活跃的）
env.monsoons.filter(m => m.active).forEach(m => {
  row(m.nameZh, m.label, m.resistancePct + '%');    // 印度洋西南季风  顺风  −4.2%
});

// 阻力分解
`季节 ${env.resistance.seasonalPct}% + 风 ${env.resistance.windPct}% + 冰 ${env.resistance.icePct}%`
+ ` = ${env.resistance.combinedPct}% → 系数 ${env.resistance.factor}`;
```

**两个「分量」别混用**：

| 字段 | 含义 | 用途 |
|---|---|---|
| `componentKn` | 已按覆盖占比加权（**实际影响**） | 求和得 `currentTotalKn`，进对地航速 |
| `rawKn` | 若全程影响（**未加权**） | 仅作对照展示 |

**UI 默认显示 `componentKn`**；`rawKn` 放在 tooltip 里说明「若全程影响为 X kn」。

### 6-2.5 `potentialGain` 是决策参考，不是计算量

```js
// 顺流可省 / 避逆流可省（实测统计值）
c.potentialGain = { ridingPct: 2.5, avoidingPct: 3.0 };
```

**用途**：M3.4 建议生成、M2.2 方案对比里显示「走这条航线，顺流可省 2.5%」。
**不要**拿它去乘油耗——那是第二套算法。

### 6-2.6 三轨结果页新增元素清单

```
┌─ 三轨结果（2.3）────────────────────────────────────┐
│ [EU ETS]  [FuelEU]  [CII]      ← 原有三栏            │
├─ 环境影响（新增）────────────────────────────────────┤
│ 洋流净分量  −0.27 kn（9 条，覆盖合计 1.93）            │
│ 季风阻力    +5.6%（东亚季风 顶风 2.8 + 印度洋东北 2.8） │
│ 冰区阻力    +0%（本月不在冰季）                        │
│ 走廊季节修正 +6.0%                                    │
│ 合计阻力系数 1.116     [看逐条明细]                    │
├─ 时间与油耗分解（新增）───────────────────────────────┤
│ 海上 535.7 h + 通过 55.5 h = 24.63 天                 │
│ 海上 3538.4 t + 通过 99.0 t = 3637.3 t                │
│ [通过明细] 马六甲 42 h @12kn / 苏伊士 13.5 h @8.6kn    │
└───────────────────────────────────────────────────────┘
```

---

## 七、图表实现

### 7.1 通用骨架

```js
(function () {
  const LineChart = {
    render(host, opts) {
      const cv = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      cv.width = host.clientWidth * dpr;
      cv.height = (opts.height || 240) * dpr;
      cv.style.width = '100%';
      cv.style.height = (opts.height || 240) + 'px';
      const ctx = cv.getContext('2d');
      ctx.scale(dpr, dpr);          // ← 必须，否则高分屏发虚
      host.appendChild(cv);
      this._draw(ctx, opts, host.clientWidth, opts.height || 240);
    },
    _draw(ctx, opts, w, h) { ... },
  };
  window.LineChart = LineChart;
})();
```

### 7.2 色板（设计规划要求「多色强调重点，不要花哨」）

```css
:root {
  /* 三轨主色 */
  --c-ets:    #2563eb;   /* 蓝 */
  --c-fueleu: #d97706;   /* 橙 */
  --c-cii:    #059669;   /* 绿 */

  /* 洋流类型 */
  --c-warm:   #ef4444;   /* 暖流 红 */
  --c-cold:   #3b82f6;   /* 寒流 蓝 */
  --c-season: #f59e0b;   /* 季风反转流 橙 */
  --c-density:#a855f7;   /* 密度流 紫 */

  /* 语义 */
  --c-good:   #16a34a;   /* 好 / 下降 */
  --c-bad:    #dc2626;   /* 差 / 上升 */
  --c-warn:   #d97706;
  --c-muted:  #94a3b8;

  /* 面 */
  --bg:       #ffffff;
  --bg-alt:   #f8fafc;
  --bg-dark:  #0f172a;
  --border:   #e2e8f0;
  --text:     #1e293b;
  --text-dim: #64748b;
}
```

**配色原则**（设计规划）：
- **差异用升降不用好坏**：省钱但少运货，染绿会误导
- **重点用红虚线标**：当前值、盈亏平衡点
- 一屏不超过 5 种主色

### 7.3 各图表的要点

| 图表 | 要点 |
|---|---|
| 折线图 | 横轴航速/月份；**红色虚线**标当前值与盈亏平衡点；多条线用三轨主色 |
| 饼图 | 用于排放构成/成本构成；**标注百分比**；不超过 6 个扇区 |
| 龙卷风图 | 以基线为中心左右展开；**按影响幅度降序**；标注金额与百分比 |
| 时间轴 | 紧迫度用色：逾期红/紧急橙/临近黄/正常灰 |

---

## 八、i18n 实现

### 8.1 字典结构

```js
// ui/lang/zh.js
window.I18N_ZH = {
  'nav.home': '首页',
  'nav.m1': '算账',
  'nav.m2': '比方案',
  // ...
  'm11.title': '单航次计算',
  'm11.field.category': '船型大类',
  // ...
};

// ui/lang/en.js
window.I18N_EN = {
  'nav.home': 'Home',
  'm11.title': 'Single Voyage',
  // ...
};
```

### 8.2 使用

```js
// ui/i18n.js
const I18N = {
  t(key, fallback) {
    const dict = AppState.lang === 'en' ? window.I18N_EN : window.I18N_ZH;
    return dict[key] != null ? dict[key] : (fallback != null ? fallback : key);
  },
  apply(root) {
    // 遍历 data-i18n 属性，替换文本
    (root || document).querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.getAttribute('data-i18n');
      el.textContent = this.t(k);
    });
    (root || document).querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.placeholder = this.t(el.getAttribute('data-i18n-placeholder'));
    });
  },
  switchTo(lang) {
    AppState.lang = lang;
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    this.apply();
    Router.go(AppState.view);     // 重渲染当前视图
  },
};
```

### 8.3 什么不翻译

| 不翻 | 例子 |
|---|---|
| 数学符号与单位 | `tCO2e`、`gCO2e/MJ`、`kWh` |
| 法规条款号 | `Art.22(1)`、`MEPC.354(78)` |
| 船型/航线/港口的英文名 | 用数据里的 `nameEn`，**没有就显示中文，不编造** |
| 化学式 | `CH4`、`N2O`、`CO2` |

### 8.4 数据层的双语

`shipTypes` / `routes` / `ports` / `fuels` 都有 `nameZh` / `nameEn`。

```js
function nameOf(obj) {
  if (!obj) return '';
  if (AppState.lang === 'en' && obj.nameEn) return obj.nameEn;
  return obj.nameZh || obj.nameEn || '';
}
```

**缺 `nameEn` 的显示中文，不编造英文名**（契约已声明部分港口缺英文名）。

---

## 九、AI 通道实现

### 9.1 四道护栏（代码级）

```js
// ui/components/ai-input.js
const ALLOWED_KEYS = ['category','size','sizeUnit','buildYear','routeHint','fuel','month','times','confidence','unrecognized'];

function validateExtraction(raw) {
  // 护栏 1：schema 严格校验，多余字段丢弃
  const out = {};
  ALLOWED_KEYS.forEach(k => { if (raw[k] !== undefined) out[k] = raw[k]; });

  // 护栏 2：枚举必须落在库内
  const cats = DATA.shipTypes.items.map(x => x.categoryZh);
  if (out.category && !cats.includes(out.category)) {
    out.category = null;
    out.unrecognized = (out.unrecognized || []).concat(['船型「' + raw.category + '」不在库内']);
  }
  const fuels = DATA.fuels.items.map(x => x.id);
  if (out.fuel && !fuels.includes(out.fuel)) { out.fuel = null; }

  // 护栏 3：数值范围校验
  if (out.category && out.size != null) {
    const tpls = DATA.shipTypes.items.filter(x => x.categoryZh === out.category);
    const sizes = tpls.map(x => x.size).filter(Number.isFinite);
    if (sizes.length) {
      const min = Math.min(...sizes), max = Math.max(...sizes);
      if (out.size < min * 0.2 || out.size > max * 5) {
        out.size = null;
        out.unrecognized = (out.unrecognized || []).concat(['规模值超出合理范围']);
      }
    }
  }

  // 护栏 4：绝不自动提交（由调用方保证 —— 见 9.3）
  return out;
}
```

### 9.2 系统提示词（写死在代码里）

```js
const SYSTEM_PROMPT = `你是参数提取器。只做一件事：从用户的中文描述里提取结构化参数。

绝对禁止：
1. 不做任何计算
2. 不给出建议、结论、评价
3. 不解释法规
4. 不猜测用户没说的值——宁可不填
5. 不输出 JSON 以外的任何内容

输出格式（严格）：
{"category":"","size":null,"sizeUnit":"","buildYear":null,
 "routeHint":"","fuel":"","month":null,"times":null,
 "confidence":{"category":"high|medium|low|none"},
 "unrecognized":["..."]}`;
```

### 9.3 回退路径（必须实现）

```js
// 三种状态，按钮行为不同
function renderAiButton(host, onExtracted) {
  const btn = document.createElement('button');
  btn.className = 'btn-ai';
  btn.textContent = I18N.t('ai.entry');

  if (!hasApiKey()) {
    btn.disabled = true;
    btn.title = I18N.t('ai.noKey');          // 「当前不可用，请直接填写表单」
    btn.classList.add('is-disabled');
  } else {
    btn.addEventListener('click', () => openDrawer(onExtracted));
  }
  host.appendChild(btn);
}

// 抽屉里：提取结果 → 用户核对 → 点「填入表单」才生效
function openDrawer(onExtracted) {
  // 关键：绝不自动调 onExtracted
  // 必须由用户点「填入表单」按钮触发
}
```

**AI 失败不能让表单不可用**：抽屉关掉，表单照常填。

### 9.4 API Key 与接入方式（v2.10 起：服务端代理）

```js
// ui/ai.js —— 配置优先级：localStorage 用户配置 > window.AI_CONFIG > 默认
// 前端不含任何 Key：没有自备 Key 时，请求打到 proxyUrl（腾讯云函数 SCF 函数 URL）
function hasOwnKey(cfg) { return !!(cfg.apiKey && String(cfg.apiKey).trim().length > 8); }
function proxyUrlOf(cfg) {
  const p = String(cfg.proxyUrl || '').trim();
  return /^https?:\/\//i.test(p) ? p : '';
}
function useProxy(cfg) { return !hasOwnKey(cfg) && !!proxyUrlOf(cfg); }
```

- 用户自己在「配置」里填 Key（存 localStorage）→ 直连 DeepSeek，请求带 `Authorization`；
- 没填 Key 但配了 `proxyUrl` → POST 到云函数，**不带 Authorization**（Key 只在云函数环境变量里）；
- 走代理时强制 `stream: false`（云函数整段返回 JSON），上游 body 原样透传；
- 云函数另加：CORS 白名单、每 IP 限流、全局日配额、max_tokens 夹紧、模型白名单。

**`file://` 下 CORS 可能被拦**：需实测 DeepSeek 是否放行 `Origin: null`。不支持则 AI 仅在 HTTP 服务器下可用——**这符合「必须有回退路径」原则**。

---

## 十、样式规范

### 10.1 字号阶梯

```css
:root {
  --fs-xs:   12px;   /* 辅助说明、单位 */
  --fs-sm:   13px;   /* 表格正文 */
  --fs-base: 14px;   /* 正文 */
  --fs-md:   16px;   /* 卡片标题 */
  --fs-lg:   20px;   /* 页面标题 */
  --fs-xl:   28px;   /* 关键数字 */
  --fs-xxl:  36px;   /* Hero 数字 */
}
```

### 10.2 间距

```css
:root {
  --sp-1: 4px;  --sp-2: 8px;  --sp-3: 12px;
  --sp-4: 16px; --sp-5: 24px; --sp-6: 32px; --sp-7: 48px;
}
```

### 10.3 布局

- 左侧导航 **220px** 固定
- 内容区最大宽度 **1440px**，居中
- 卡片圆角 `8px`，边框 `1px solid var(--border)`
- **表格 `table-layout: fixed`**（与 print.css 一致，避免列宽跳动）

### 10.4 字形红线

**正文禁用 Unicode 上下标**（`₂` `⁴` `⁶`），一律 `<sub>` / `<sup>`。

```js
// ✓
`CO<sub>2</sub>`
`tCO<sub>2</sub>e`

// ✗
`CO₂`
`tCO₂e`
```

**原因**：打印与 PDF 里 Unicode 上下标会掉字或错位（本项目踩过）。

---

## 十一、调试与自检

### 11.1 开发时的三个检查

```js
// 1. 引擎是否就绪
console.log(Core.progress());   // { implemented: 20, total: 20, ... }

// 2. 数据版本是否一致
console.log(DATA.regParams.meta.dataVersion);   // 应为 2026-12-04

// 3. 每个 Core.run 的返回都检查 ok
const r = Core.run('M1.1', {...});
if (!r.ok) {
  console.error(r.code, r.message, r.detail);   // ← 一定带 detail
  WarningBanner.show(host, 'danger', r.message);
}
```

### 11.2 全局错误处理

```js
// ui/app.js
window.addEventListener('error', (e) => {
  console.error('[UI] 未捕获错误', e.message, e.filename, e.lineno);
  WarningBanner.showGlobal('danger', `界面错误：${e.message}`);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('[UI] 未处理的 Promise 拒绝', e.reason);
});
```

**注意**：`window.onerror` 抓不到**语法错误**（解析期就失败）。所以视图文件写完要单独打开检查——本项目踩过「变量重名导致整页空白」的坑。

### 11.3 自检页

每个视图配一个 `tests/ui-xxx-test.html`，跑通后写 `body[data-selftest]`，由 `tools/run_ui_test.py` 统一跑。

**与现有 28 步循环并列，不替代**——引擎的 29 步循环继续跑，UI 测试另起一套。

### 11.4 视觉验证

UI 必须**目视检查**，不能只看自检数字：

```powershell
# 用 headless Edge 截图
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" `
  --headless=new --disable-gpu --screenshot="out.png" `
  --window-size=1600,1000 "file:///E:/学科文件/达飞杯/index.html"
```

**本项目踩过的坑**：自检 9/9 通过但导出 HTML 只有 10 KB（样式没内联），**只有目视才能发现**。

---

## 十二、开发流程（与设计规划第十七节的五批对应）

每批的固定动作：

```
1. 写 ui/ 下的文件
2. 写 tests/ui-xxx-test.html 自检页
3. 跑自检：py -3.12 tools/run_ui_test.py
4. 截图目视
5. 跑引擎回归：py -3.12 tools/loop_check.py（确认 UI 没碰坏引擎）
6. 更新本文档对应章节
```

**第 5 步不能省**——UI 只调 `Core.run`，理论上碰不到引擎，但改 `src/` 或加载顺序时可能间接影响。

---

## 十三、批次 1 的具体任务（下一步就做这个）

```
骨架
├── index.html                入口 + 脚本加载顺序
├── ui/app.js                 初始化、全局错误、语言初始化
├── ui/router.js              31 个视图的路由表（先实现 home + 6 个数据库视图）
├── ui/state.js               AppState
├── ui/i18n.js + lang/zh.js + lang/en.js
├── ui/styles.css             CSS 变量 + 基础布局
└── ui/fmt.js                 数字/日期/百分比格式化

视图（批次 1 范围）
├── home.js                   六张场景卡 + 合规倒计时 + 最近记录
├── db-ships.js               ★ Apple 式船型对比（核心）
├── db-ship-detail.js         单船详情
├── db-routes.js              航线库
├── db-ports.js               港口库
├── db-fuels.js               燃料库
└── db-regparams.js           法规参数库

组件（批次 1 需要的）
├── stat-card.js
├── compare-table.js
├── warning-banner.js
└── trace-drawer.js           （船型详情里要看参数来源）
```

**验收标准**：
1. 双击 `index.html` 能打开（`file://` 可用）
2. 左侧 8 个一级栏目都在，能切到数据库 6 个界面
3. **船型能选 2 个并排对比**，逐项对齐，数据来自 `DATA.shipTypes`
4. 中英切换生效
5. 数字格式化正确（千分位、单位、上下标）
6. 截图目视无布局错乱
7. 引擎 29 步循环仍全过

---

## 十四、与引擎的边界（防止越界）

| 做 | 不做 |
|---|---|
| 调 `Core.run` | 自己算任何数值 |
| 读 `DATA.*` 展示 | 修改 `DATA.*` |
| 用 `Store.listShips()` 等查询 | 自己写索引 |
| 用 `API.mapData()` 拿图层 | 自己从 JSON 拼图层 |
| 用 `Paginate.render()` 分页 | 自己写分页 |
| 用 `Formula` 渲染上下标 | 用 Unicode 上下标字符 |

**任何「引擎已经有了但 UI 又写一遍」的代码，都是第二套口径。**

---

**版本**：v1.0 · 2026-12-14 · 与 `UI设计规划.md` 配套

## 十五、市场行情徽章与情景假设面板（2026-12-23 增补）

### 15.1 顶栏市场徽章 `#market-asof`

`index.html` 顶栏（`#data-version` 旁边）：`<span class="badge" id="market-asof">`。
由 `ui/app.js` 的 `fillVersion()` 填充：

- 文本：`市场 EUA €89.04 · 12-23`（无 live 时 `市场(静态) …`）
- `title`：`市场数据时效：` + `MarketLive.text()`（含来源与 asOf）
- 顺带修了 `#foot-version` 一直显示「—」的老 bug

**加载顺序**（`index.html`）：`src/data.js` → `src/schema.js` → **`src/live-market.js` → `src/market-apply.js`**
→ engine。缺这两个文件也不崩（回退静态参考值）。

### 15.2 情景假设面板 `ui/components/scenario-panel.js`

```js
ScenarioPanel.defaults()                  // { seaState:'normal', portDelayDays:0, hullFactor:1 }
ScenarioPanel.isActive(state)             // 有任何一项启用 → true
ScenarioPanel.describe(state)             // 一句话（进披露用）
ScenarioPanel.render(state, onChange)     // 返回 DOM 元素；state 就地更新并回调
```

- **M1.1**（`ui/views/m1-voyage.js`）：在「航速与月份」后加
  `_section('情景假设（高级 · 可选）', [ScenarioPanel.render(...)])`；
  `_buildReq()` 只在 `ScenarioPanel.isActive()` 时把 `scenario` 塞进 req（不启用就不传）。
- **M1.2**（`ui/views/m1-annual.js`）：在「报告期设置」卡片后加一张情景卡；`_runCalc` 传 `scenario`；
  `_syncDraft()` 里也存。
- **守卫**：所有调用都包 `typeof ScenarioPanel !== 'undefined'` —— 测试页若未加载该组件，
  视图照常渲染（不会 ReferenceError）。

### 15.3 场景数据在 UI 里怎么看

- 预览区 `voyage.fuelTpd / days` 变化即体现
- `warnings`（M1.1）里会多一条 info：「已启用情景假设（用户设定，非预测）…」
- 报告「三、计算口径」有「市场数据时效」段
