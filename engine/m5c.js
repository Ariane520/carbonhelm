/**
 * engine/m5c.js —— 模块 5 · M5.3 地图航线
 *
 * 职责：把三轨结果标注到地图数据上——让用户看见「哪一段最烧钱」。
 *
 * 【不重算，只标注】
 *   几何来自 API.mapData()，排放/成本来自 M1.1 或 M1.2 的 legs。
 *   本模块只做三件事：找到对应航线、算每段占比、把三层标注挂上去。
 *
 * 【为什么同时支持 M1.1 与 M1.2】
 *   M1.1 是单航次（一个 voyage），M1.2 是年度（多条 legs）。
 *   两者在 UI 上的用法不同：前者看「这趟怎么走」，后者看「全年航线组合」。
 *   用 isAnnual 显式区分，不靠猜字段。
 *
 * 【标注口径必须与上游一致】
 *   ETS 只覆盖 EU 范围内（geoShare），FuelEU 覆盖全程，CII 只看 CO2——
 *   地图上如果混着画，用户会以为 ETS 也管全球。所以三层分开标，配色不同。
 */
(function () {
  'use strict';

  const EG = (DATA.engineRules || {}).mapExport || {};

  // 三轨的配色（与 engineRules.comparison.highlightRules.colors 同源）
  const TRACK_COLORS = {
    ets: '#3b82f6',      // 蓝
    fuelEu: '#f59e0b',   // 橙
    cii: '#10b981',      // 绿
    none: '#94a3b8',     // 灰
  };

  const R = (v, d) => {
    if (v == null || typeof v !== 'number' || !isFinite(v)) return null;
    const f = Math.pow(10, d == null ? 2 : d);
    return Math.round(v * f) / f;
  };

  /* ============================================================
   * 从结果里取出「本次涉及哪些航线」
   * ============================================================ */
  function extractLegs(res) {
    const D = res.data || res;
    // M1.2：有 legs 数组
    if (Array.isArray(D.legs) && D.legs.length) {
      return {
        isAnnual: true,
        legs: D.legs.filter(function (x) { return x.ok; }).map(function (x, idx) {
          return {
            index: x.index != null ? x.index : idx,
            routeId: x.routeId,
            routeName: x.routeName || null,
            times: x.times || 1,
            fuelId: x.fuel || null,
            speedKn: x.speedKn,
            days: x.days,
            fuelT: x.fuelT,
            co2T: x.co2T,
            ttwCo2eAr5: x.ttwCo2eAr5,
            wtwCo2eAr4: x.wtwCo2eAr4,
            energyMj: x.energyMj,
            feIntensity: x.feIntensity,
            etsApplicableT: x.etsApplicableT,
            etsCostEur: x.etsCostEur,
            ciiCo2T: x.ciiCo2T,
          };
        }),
      };
    }
    // M1.1：单航次
    if (D.voyage && D.emissions) {
      return {
        isAnnual: false,
        legs: [{
          index: 0,
          routeId: D.voyage.routeId,
          routeName: D.voyage.routeName,
          times: 1,
          fuelId: D.voyage.fuel ? D.voyage.fuel.id : null,
          speedKn: D.voyage.speedKn,
          days: D.voyage.days,
          fuelT: D.voyage.fuelT,
          co2T: D.emissions.co2T,
          ttwCo2eAr5: D.emissions.ttwCo2eAr5,
          wtwCo2eAr4: D.emissions.wtwCo2eAr4,
          energyMj: D.fuelEu ? D.fuelEu.energyMj : null,
          feIntensity: D.fuelEu ? D.fuelEu.intensity : null,
          etsApplicableT: D.ets ? D.ets.applicableT : null,
          etsCostEur: D.ets ? D.ets.costEur : null,
          ciiCo2T: D.cii ? D.cii.co2T : null,
        }],
      };
    }
    return null;
  }

  /* ============================================================
   * M5.3 地图航线
   * ============================================================ */
  Core.implement('M5.3', function (inputs, ctx) {
    const T = ctx.trace;
    const warnings = [];
    const i = inputs || {};

    const res = i.result;
    if (!res) {
      return Core.err('M5.3', 'BAD_INPUT', '缺 result（M1.1 或 M1.2 的输出）');
    }
    if (res.ok === false) {
      return Core.err('M5.3', 'UPSTREAM_FAILED', '上游 result 是失败结果');
    }

    const ex = extractLegs(res);
    if (!ex) {
      return Core.err('M5.3', 'UPSTREAM_FAILED',
        'result 既不是 M1.1（有 voyage+emissions）也不是 M1.2（有 legs），无法定位航线');
    }
    if (!ex.legs.length) {
      return Core.err('M5.3', 'UPSTREAM_FAILED', 'result 里没有成功的航次');
    }

    T.add({
      id: 'in.mode', label: '数据来源', value: ex.isAnnual ? 'M1.2 年度' : 'M1.1 单航次',
      unit: null,
      formula: ex.legs.length + ' 个航次',
      source: 'result',
    });

    /* ---------- 1. 取地图底图 ---------- */
    if (typeof API === 'undefined' || typeof API.mapData !== 'function') {
      return Core.err('M5.3', 'INTERNAL', 'API.mapData 不可用');
    }
    const map = API.mapData();
    if (!map || !map.ok) {
      return Core.err('M5.3', 'INTERNAL', 'API.mapData 返回失败');
    }

    T.add({
      id: 'map.layers', label: '地图图层',
      value: Object.keys(map.layers).length, unit: '层',
      formula: '港口 ' + map.counts.ports + ' / 航线 ' + map.counts.routes +
        ' / 咽喉 ' + map.counts.chokepoints,
      source: 'API.mapData()',
    });

    /* ---------- 2. 航线查表 ---------- */
    const routeById = {};
    (map.layers.routes || []).forEach(function (r) { routeById[r.id] = r; });
    const portByLocode = {};
    (map.layers.ports || []).forEach(function (p) { portByLocode[p.id] = p; });

    /* ---------- 3. 逐航次算标注 ---------- */
    const items = [];
    const missingRoutes = [];

    ex.legs.forEach(function (L) {
      const route = routeById[L.routeId];
      if (!route) {
        missingRoutes.push(L.routeId);
        items.push({
          routeId: L.routeId,
          routeName: L.routeName,
          times: L.times,
          found: false,
          note: '地图数据里没有这条航线（routes 表缺 ' + L.routeId + '）',
        });
        return;
      }

      const from = portByLocode[route.from];
      const to = portByLocode[route.to];

      // 三轨标注：每个量都乘 times（年度口径）
      const t = L.times || 1;
      const co2eTtw = L.ttwCo2eAr5 != null ? L.ttwCo2eAr5 * t : null;
      const etsApplicable = L.etsApplicableT != null ? L.etsApplicableT * t : null;
      const etsCost = L.etsCostEur != null ? L.etsCostEur * t : null;
      const energyMj = L.energyMj != null ? L.energyMj * t : null;
      const ciiCo2 = L.ciiCo2T != null ? L.ciiCo2T * t : null;

      // geoShare：ETS 的覆盖比例——这是三轨最关键的地理差异
      const geoShare = (co2eTtw && etsApplicable != null && co2eTtw > 0)
        ? R(etsApplicable / co2eTtw, 4)
        : null;

      items.push({
        routeId: L.routeId,
        routeName: L.routeName,
        found: true,
        times: t,
        // 几何
        geometry: {
          from: route.from, to: route.to,
          fromName: from ? from.name : null,
          toName: to ? to.name : null,
          fromCoord: from ? { lat: from.lat, lon: from.lon } : null,
          toCoord: to ? { lat: to.lat, lon: to.lon } : null,
          distanceNm: route.distanceNm,
          path: route.path,
          pointCount: route.path ? route.path.length : 0,
          chokepoints: route.chokepoints || [],
          geoScope: route.geoScope,
        },
        // 航次参数
        voyage: {
          fuelId: L.fuelId,
          speedKn: L.speedKn,
          days: L.days,
          fuelT: L.fuelT,
        },
        // 三轨标注（都已是年度口径）
        tracks: {
          ets: {
            ttwCo2e: R(co2eTtw, 1),
            applicableT: R(etsApplicable, 1),
            costEur: R(etsCost, 0),
            geoShare: geoShare,
            note: geoShare != null && geoShare < 1
              ? '仅 ' + R(geoShare * 100, 1) + '% 在 EU 范围内需缴配额'
              : '全程在 EU 范围内',
          },
          fuelEu: {
            energyMj: R(energyMj, 0),
            intensity: L.feIntensity,
            note: 'FuelEU 覆盖全程（WtW），不按地理切分',
          },
          cii: {
            co2T: R(ciiCo2, 1),
            note: 'CII 只看 CO2，全年累计后与要求值比较',
          },
        },
        // 地图配色：以这段的主要排放类型定色
        style: {
          color: TRACK_COLORS.ets,
          width: 3,
          dash: geoShare != null && geoShare === 0 ? '4 3' : null,
        },
      });
    });

    if (missingRoutes.length) {
      warnings.push({
        level: 'warn',
        text: missingRoutes.length + ' 条航线在地图数据里找不到：' +
          missingRoutes.slice(0, 5).join('、') +
          (missingRoutes.length > 5 ? ' 等' : ''),
      });
    }

    const found = items.filter(function (x) { return x.found; });
    if (!found.length) {
      return Core.err('M5.3', 'UPSTREAM_FAILED',
        '所有航次都无法在地图数据里匹配到航线');
    }

    /* ---------- 4. 汇总与占比 ---------- */
    const sumCo2e = found.reduce(function (a, x) { return a + (x.tracks.ets.ttwCo2e || 0); }, 0);
    const sumEtsCost = found.reduce(function (a, x) { return a + (x.tracks.ets.costEur || 0); }, 0);
    const sumCiiCo2 = found.reduce(function (a, x) { return a + (x.tracks.cii.co2T || 0); }, 0);
    const sumEnergy = found.reduce(function (a, x) { return a + (x.tracks.fuelEu.energyMj || 0); }, 0);

    // 给每条航线算「占全年的百分比」，并按此排序——UI 上可以直接用颜色深浅或线宽表达
    found.forEach(function (x) {
      x.share = {
        co2ePct: sumCo2e > 0 ? R((x.tracks.ets.ttwCo2e || 0) / sumCo2e * 100, 1) : null,
        etsCostPct: sumEtsCost > 0 ? R((x.tracks.ets.costEur || 0) / sumEtsCost * 100, 1) : null,
        ciiPct: sumCiiCo2 > 0 ? R((x.tracks.cii.co2T || 0) / sumCiiCo2 * 100, 1) : null,
        energyPct: sumEnergy > 0 ? R((x.tracks.fuelEu.energyMj || 0) / sumEnergy * 100, 1) : null,
      };
      // 线宽按成本占比放大（1.5—6），让「最烧钱的航线」一眼可见
      const pct = x.share.etsCostPct != null ? x.share.etsCostPct : (x.share.co2ePct || 0);
      x.style.width = R(1.5 + Math.min(pct, 60) / 60 * 4.5, 1);
    });

    // 按成本占比降序——地图图例通常按这个顺序排
    const ranked = found.slice().sort(function (a, b) {
      return (b.share.etsCostPct || 0) - (a.share.etsCostPct || 0);
    });

    T.add({
      id: 'map.totalCo2e', label: '地图总排放', value: R(sumCo2e, 1), unit: 'tCO2e',
      formula: 'Σ(各航次 TtW CO2e × 航次数)',
      source: 'M1.2 legs',
    });
    T.add({
      id: 'map.totalCost', label: '地图总 ETS 成本', value: R(sumEtsCost, 0), unit: 'EUR',
      formula: 'Σ(各航次 ETS 成本 × 航次数)',
      source: 'M1.2 legs',
    });
    T.add({
      id: 'map.topRoute', label: '成本最高的航线',
      value: ranked[0].routeName || ranked[0].routeId, unit: null,
      formula: '占全年 ' + (ranked[0].share.etsCostPct != null
        ? ranked[0].share.etsCostPct + '%' : '—'),
      source: '占比排序',
    });

    // 一致性自检：地图总量应与上游年度总量一致
    let consistency = null;
    const D = res.data || res;
    if (ex.isAnnual && D.etsAnnual && D.etsAnnual.applicableT != null) {
      const upMap = found.reduce(function (a, x) { return a + (x.tracks.ets.applicableT || 0); }, 0);
      const diff = Math.abs(upMap - D.etsAnnual.applicableT);
      const rel = D.etsAnnual.applicableT > 0 ? diff / D.etsAnnual.applicableT : 0;
      consistency = {
        mapSum: R(upMap, 1),
        upstreamSum: D.etsAnnual.applicableT,
        diff: R(diff, 3),
        relativePct: R(rel * 100, 4),
        ok: rel < 0.0001,
      };
      if (!consistency.ok) {
        warnings.push({
          level: 'warn',
          text: '地图标注合计 ' + consistency.mapSum + ' 与 M1.2 应缴配额 ' +
            consistency.upstreamSum + ' 不一致（差 ' + consistency.relativePct + '%）',
        });
      }
      T.add({
        id: 'map.consistency', label: '与上游一致性',
        value: consistency.ok ? '一致' : '差 ' + consistency.relativePct + '%', unit: null,
        formula: '地图合计 ' + consistency.mapSum + '，M1.2 给 ' + consistency.upstreamSum,
        source: '交叉自检',
      });
    }

    /* ---------- 5. 图例与视野 ---------- */
    // 算所有高亮航线的经纬度范围，UI 可直接用来 fit bounds
    let west = 180, east = -180, south = 90, north = -90, hasPath = false;
    found.forEach(function (x) {
      (x.geometry.path || []).forEach(function (p) {
        if (p.lat == null || p.lon == null) return;
        hasPath = true;
        if (p.lon < west) west = p.lon;
        if (p.lon > east) east = p.lon;
        if (p.lat < south) south = p.lat;
        if (p.lat > north) north = p.lat;
      });
    });

    const viewport = hasPath ? {
      west: R(west, 2), east: R(east, 2), south: R(south, 2), north: R(north, 2),
      center: { lat: R((south + north) / 2, 2), lon: R((west + east) / 2, 2) },
      note: '沿高亮航线的外接矩形，UI 可直接 fitBounds',
    } : null;

    if (!hasPath) {
      warnings.push({
        level: 'warn',
        text: '高亮航线没有路径点（path 为空），地图上无法画出折线',
      });
    }

    const legend = [
      { kind: 'route', color: TRACK_COLORS.ets, label: 'ETS 覆盖段', note: 'EU 范围内需缴配额' },
      { kind: 'route', color: TRACK_COLORS.fuelEu, label: 'FuelEU 覆盖段', note: '全程按 WtW 计' },
      { kind: 'route', color: TRACK_COLORS.cii, label: 'CII 计 CO2', note: '仅 CO2' },
      { kind: 'chokepoint', color: '#ef4444', label: '咽喉', note: '运河/海峡' },
      { kind: 'zone', color: '#a78bfa', label: '季风/冰区', note: '季节性影响' },
    ];

    /* ---------- 6. 轨迹自检 ---------- */
    const audit = T.audit();
    if (audit.dangling.length) {
      warnings.push({ level: 'warn', text: `M5.3 自身轨迹有 ${audit.dangling.length} 处悬空引用` });
    }

    /* ---------- 7. 返回 ---------- */
    return {
      mode: ex.isAnnual ? 'annual' : 'voyage',
      source: ex.isAnnual ? 'M1.2' : 'M1.1',
      base: map,
      highlight: found.map(function (x) {
        return {
          routeId: x.routeId,
          color: x.style.color,
          width: x.style.width,
          dash: x.style.dash,
        };
      }),
      items: items,
      ranked: ranked.map(function (x) {
        return {
          routeId: x.routeId,
          routeName: x.routeName,
          co2ePct: x.share.co2ePct,
          etsCostPct: x.share.etsCostPct,
          ciiPct: x.share.ciiPct,
          etsCostEur: x.tracks.ets.costEur,
        };
      }),
      totals: {
        co2e: R(sumCo2e, 1),
        etsCostEur: R(sumEtsCost, 0),
        ciiCo2T: R(sumCiiCo2, 1),
        energyMj: R(sumEnergy, 0),
        routes: found.length,
        traversals: found.reduce(function (a, x) { return a + x.times; }, 0),
      },
      consistency: consistency,
      viewport: viewport,
      legend: legend,
      colors: TRACK_COLORS,
      formatted: {
        columns: ['航线', '航次', '运距 nm', '排放 tCO2e', 'ETS 成本 €', '占比'],
        rows: ranked.map(function (x) {
          return {
            routeId: x.routeId,
            routeName: x.routeName,
            times: x.times,
            distanceNm: x.geometry.distanceNm,
            co2e: x.tracks.ets.ttwCo2e,
            etsCostEur: x.tracks.ets.costEur,
            geoShare: x.tracks.ets.geoShare,
            sharePct: x.share.etsCostPct,
            color: x.style.color,
            width: x.style.width,
          };
        }),
        missingRows: items.filter(function (x) { return !x.found; }),
      },
      warnings: warnings,
      traceCount: T.all().length,
    };
  });

  if (typeof console !== 'undefined' && console.log) {
    const p = Core.progress();
    console.log(`[M5] 已实现 ${p.implemented}/${p.total}：${p.implementedIds.join(', ')}`);
  }
})();
