/**
 * 碳舵 · 数据访问层（Data Access Layer）
 * ------------------------------------------------------------
 * 职责：把静态 JSON 变成"可查询的库"
 *   1. 一次性建索引（Map），O(1) 查找
 *   2. 提供关联查询：航线 → 走廊 → 洋流/季风/冰区/海峡
 *   3. 输出供 UI 直接渲染的目录与统计
 *   4. 输出供引擎消费的环境剖面
 *
 * 设计原则：本层只读，不做计算（计算在 engine/ 里）
 * 依赖：全局常量 DATA（由 tools/build_data.py 生成）
 */
const Store = (function () {
  'use strict';

  /* ============ 内部索引 ============ */
  const idx = {
    ship: new Map(), fuel: new Map(), route: new Map(), port: new Map(),
    chokepoint: new Map(), corridor: new Map(), current: new Map(),
    monsoon: new Map(), iceZone: new Map(), ciiProfile: new Map(),
  };
  let ready = false;

  function buildIndex() {
    if (ready) return;
    DATA.shipTypes.items.forEach(x => idx.ship.set(x.id, x));
    DATA.fuels.items.forEach(x => idx.fuel.set(x.id, x));
    DATA.routes.items.forEach(x => idx.route.set(x.id, x));
    DATA.ports.items.forEach(x => idx.port.set(x.locode, x));
    DATA.chokepoints.items.forEach(x => idx.chokepoint.set(x.id, x));
    DATA.corridors.items.forEach(x => idx.corridor.set(x.id, x));
    DATA.oceanography.currents.forEach(x => idx.current.set(x.id, x));
    DATA.oceanography.monsoons.forEach(x => idx.monsoon.set(x.id, x));
    DATA.oceanography.iceZones.forEach(x => idx.iceZone.set(x.id, x));
    Object.entries(DATA.shipTypes.ciiProfiles).forEach(([k, v]) => idx.ciiProfile.set(k, v));
    ready = true;
  }

  /** 重建索引：外部修改 DATA 后必须调用，否则新增数据查不到 */
  function reindex() {
    ready = false;
    Object.values(idx).forEach(m => m.clear());
    buildIndex();
    return { ok: true, ship: idx.ship.size, route: idx.route.size, port: idx.port.size };
  }

  /* ============ 基础查询 ============ */
  const getShip = id => (buildIndex(), idx.ship.get(id));
  const getFuel = id => (buildIndex(), idx.fuel.get(id));
  const getRoute = id => (buildIndex(), idx.route.get(id));
  const getPort = locode => (buildIndex(), idx.port.get(locode));
  const getChokepoint = id => (buildIndex(), idx.chokepoint.get(id));
  const getCorridor = id => (buildIndex(), idx.corridor.get(id));
  const getCurrent = id => (buildIndex(), idx.current.get(id));
  const getMonsoon = id => (buildIndex(), idx.monsoon.get(id));
  const getIceZone = id => (buildIndex(), idx.iceZone.get(id));
  const getCiiProfile = id => (buildIndex(), idx.ciiProfile.get(id));

  const listShips = filter => {
    buildIndex();
    const all = [...idx.ship.values()];
    return filter ? all.filter(filter) : all;
  };
  const listRoutes = filter => {
    buildIndex();
    const all = [...idx.route.values()];
    return filter ? all.filter(filter) : all;
  };

  /* ============ 关联查询：航线 → 环境 ============ */

  /** 季度键 */
  function quarterOf(month) {
    return 'Q' + Math.ceil(month / 3);
  }

  /** 该月是否在季风活跃期 */
  function monsoonActive(monsoon, month) {
    return monsoon.activeMonths.indexOf(month) >= 0;
  }

  /** 该月是否在冰季 */
  function iceActive(zone, month) {
    return zone.seasonMonths.indexOf(month) >= 0;
  }

  /**
   * 航线环境剖面 —— 核心函数
   * 把航线经过的走廊展开成：海峡限制 + 洋流 + 季风 + 冰区 + 综合修正
   * @param {string} routeId
   * @param {number} month 1—12，默认当前月
   */
  function getRouteEnvironment(routeId, month) {
    buildIndex();
    const route = idx.route.get(routeId);
    if (!route) return null;
    const m = month || (new Date().getMonth() + 1);
    const q = quarterOf(m);

    const corridorIds = route.corridors || (route.corridor ? [route.corridor] : []);
    const corridors = corridorIds.map(id => idx.corridor.get(id)).filter(Boolean);

    // 汇总各类元素（去重）
    const uniq = (arr) => [...new Set(arr)];
    const chokepointIds = uniq(corridors.flatMap(c => c.chokepoints || []));
    const monsoonIds = uniq(corridors.flatMap(c => c.monsoons || []));
    const currentIds = uniq(corridors.flatMap(c => c.currents || []));
    const iceIds = uniq(corridors.flatMap(c => c.iceZones || []));

    // 海峡限制明细
    const chokepoints = chokepointIds.map(id => {
      const c = idx.chokepoint.get(id);
      if (!c) return { id, note: '未收录明细' };
      return {
        id: c.id, nameZh: c.nameZh, nameEn: c.nameEn,
        maxDraftM: c.maxDraftM,
        practicalMaxDraftM: c.practicalMaxDraftM || null,
        maxBeamM: c.maxBeamM, maxLoaM: c.maxLoaM,
        ukcRequiredM: c.ukcRequiredM || null,
        transitTimeH: c.transitTimeH,
        draftBeamTable: c.draftBeamTable || null,
        authority: c.authority, verified: c.verified,
      };
    });

    // 季风（区分当月是否活跃）
    const monsoons = monsoonIds.map(id => {
      const mn = idx.monsoon.get(id);
      if (!mn) return { id, note: '未收录明细' };
      const act = monsoonActive(mn, m);
      const wh = mn.waveHeightM || null;
      return {
        id: mn.id, nameZh: mn.nameZh,
        activeThisMonth: act,
        activeMonths: mn.activeMonths,
        peakMonths: mn.peakMonths || null,
        onsetDate: mn.onsetDate || null,
        withdrawalDate: mn.withdrawalDate || null,
        // 航速损失：kn 与百分比双口径。百分比来自实船统计，比 kn 更可靠
        speedLossKn: act ? mn.speedLossKn : [0, 0],
        speedLossPct: act ? (mn.speedLossPct != null ? mn.speedLossPct : null) : 0,
        speedLossPctRange: mn.speedLossPctRange || null,
        // 海况：有效波高（significant wave height）
        waveHeightMeanM: wh ? wh.mean : null,
        waveHeightSpellM: wh ? (wh.activeSpell || null) : null,
        waveHeightExtremeM: wh ? wh.extreme : null,
        waveHeightNote: wh ? wh.note : null,
        addedResistanceKn: mn.addedResistanceKn != null ? mn.addedResistanceKn : null,
        windFromDeg: mn.windFromDeg != null ? mn.windFromDeg : null,
        seaStateZh: mn.seaStateZh,
        routeImpact: mn.routeImpact,
        source: mn.source || null,
        verified: mn.verified,
      };
    });

    // 洋流（方向性影响）
    const currents = currentIds.map(id => {
      const cu = idx.current.get(id);
      if (!cu) return { id, note: '未收录明细' };
      return {
        id: cu.id, nameZh: cu.nameZh,
        avgKn: cu.speedKn.avg, maxKn: cu.speedKn.max,
        direction: cu.direction,
        ridingGainPct: cu.fuelEffectPct ? cu.fuelEffectPct.riding : null,
        avoidingGainPct: cu.fuelEffectPct ? cu.fuelEffectPct.avoiding : null,
        note: cu.note,
      };
    });

    // 冰区（区分当月是否在冰季）
    const iceZones = iceIds.map(id => {
      const iz = idx.iceZone.get(id);
      if (!iz) return { id, note: '未收录明细' };
      return {
        id: iz.id, nameZh: iz.nameZh,
        inSeasonThisMonth: iceActive(iz, m),
        seasonMonths: iz.seasonMonths,
        iceClassRequired: iz.iceClassRequired || iz.openWindow || null,
        operationalNote: iz.operationalNote,
      };
    });

    // ---- 综合修正 ----
    // 阻力修正取各走廊当季修正的最大值（最差段决定整体表现，保守）
    let resistancePenalty = 0;
    const corridorDetail = corridors.map(c => {
      const v = (c.seasonalCorrection && c.seasonalCorrection[q]) || 0;
      if (v > resistancePenalty) resistancePenalty = v;
      return {
        id: c.id, nameZh: c.nameZh, quarter: q,
        correction: v,
        seaState: c.seaState ? c.seaState[(m >= 4 && m <= 9) ? 'summer' : 'winter'] : null,
      };
    });

    // 季风带来的额外航速损失（取活跃季风的最大值）
    const speedLossKn = monsoons.reduce(
      (mx, mn) => (mn.activeThisMonth && mn.speedLossKn ? Math.max(mx, mn.speedLossKn[1]) : mx), 0
    );
    // 同口径的百分比损失（来自实船统计，比 kn 更可靠；无数据时为 0）
    const speedLossPct = monsoons.reduce(
      (mx, mn) => (mn.activeThisMonth && mn.speedLossPct ? Math.max(mx, mn.speedLossPct) : mx), 0
    );
    // 当季最大有效波高（用于海况提示）
    const waveHeightMaxM = monsoons.reduce(
      (mx, mn) => (mn.activeThisMonth && mn.waveHeightSpellM
        ? Math.max(mx, mn.waveHeightSpellM[1]) : mx), 0
    );

    // 风险提示（供 UI 直接显示）
    const warnings = [];
    if (speedLossKn > 0 || speedLossPct > 0) {
      const names = monsoons.filter(x => x.activeThisMonth).map(x => x.nameZh).join('、');
      const parts = [];
      if (speedLossPct > 0) parts.push(`平均航速损失 ${speedLossPct.toFixed(1)}%`);
      if (speedLossKn > 0) parts.push(`最大 ${speedLossKn} kn`);
      if (waveHeightMaxM > 0) parts.push(`有效波高达 ${waveHeightMaxM.toFixed(1)} m`);
      warnings.push({
        level: 'warn',
        text: `${m} 月处于${names}活跃期，${parts.join('，')}`,
      });
    }
    iceZones.forEach(iz => {
      if (iz.inSeasonThisMonth) {
        warnings.push({ level: 'danger', text: `${iz.nameZh}处于冰季，${iz.iceClassRequired || '需核查冰级要求'}` });
      }
    });
    if (currents.length) {
      const best = currents.slice().sort((a, b) => (b.avoidingGainPct || 0) - (a.avoidingGainPct || 0))[0];
      if (best && best.avoidingGainPct) {
        warnings.push({
          level: 'info',
          text: `经过${best.nameZh}（平均 ${best.avgKn} kn）：${best.direction}。避开逆流可省 ${best.avoidingGainPct}%`,
        });
      }
    }

    return {
      routeId: route.id,
      routeName: `${route.fromZh} → ${route.toZh}`,
      month: m, quarter: q,
      distanceNm: route.distanceNm,
      geoScope: route.geoScope,
      corridors: corridorDetail,
      chokepoints,
      monsoons,
      currents,
      iceZones,
      summary: {
        resistancePenalty,                       // 阻力增加比例（加在油耗上）
        speedLossKn,                             // 有效航速损失（kn）
        speedLossPct,                            // 有效航速损失（%，实船统计口径）
        waveHeightMaxM,                          // 当季最大有效波高（m）
        seasonalFactor: 1 + resistancePenalty,   // 季节系数
      },
      warnings,
      dataQuality: {
        verifiedChokepoints: chokepoints.filter(c => c.verified).length,
        verifiedMonsoons: monsoons.filter(x => x.verified).length,
        totalChokepoints: chokepoints.length,
        totalMonsoons: monsoons.length,
      },
    };
  }

  /** 某条航线在 12 个月的环境画像矩阵（供 UI 画热力图） */
  function getRouteSeasonalMatrix(routeId) {
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const e = getRouteEnvironment(routeId, m);
      if (!e) return null;
      out.push({
        month: m,
        resistancePenalty: e.summary.resistancePenalty,
        speedLossKn: e.summary.speedLossKn,
        monsoonActive: e.monsoons.filter(x => x.activeThisMonth).map(x => x.nameZh),
        iceActive: e.iceZones.filter(x => x.inSeasonThisMonth).map(x => x.nameZh),
      });
    }
    return out;
  }

  /* ============ 供 UI 使用的目录与统计 ============ */

  function getStats() {
    buildIndex();
    return {
      shipTypes: idx.ship.size,
      fuels: idx.fuel.size,
      routes: idx.route.size,
      ports: idx.port.size,
      corridors: idx.corridor.size,
      chokepoints: idx.chokepoint.size,
      currents: idx.current.size,
      monsoons: idx.monsoon.size,
      iceZones: idx.iceZone.size,
      ciiProfiles: idx.ciiProfile.size,
    };
  }

  /** 数据目录：表 → 条目 → 字段说明，UI 可据此自动生成浏览界面 */
  function getCatalog() {
    buildIndex();
    const byCategory = {};
    listShips().forEach(s => {
      byCategory[s.categoryZh] = byCategory[s.categoryZh] || [];
      byCategory[s.categoryZh].push(s.id);
    });
    const byScope = { intra_eu: 0, into_eu: 0, non_eu: 0 };
    listRoutes().forEach(r => { byScope[r.geoScope] = (byScope[r.geoScope] || 0) + 1; });

    return {
      tables: [
        { key: 'shipTypes', label: '船型库', count: idx.ship.size,
          filterable: ['categoryZh', 'priority', 'imoCategory'],
          groups: byCategory },
        { key: 'fuels', label: '燃料库', count: idx.fuel.size,
          filterable: ['renewable', 'ecaCompliant'] },
        { key: 'routes', label: '航线库', count: idx.route.size,
          filterable: ['geoScope', 'viaEca'], groups: byScope },
        { key: 'ports', label: '港口库', count: idx.port.size,
          filterable: ['country', 'euMember'] },
        { key: 'chokepoints', label: '海峡运河', count: idx.chokepoint.size },
        { key: 'corridors', label: '航线走廊', count: idx.corridor.size },
        { key: 'oceanography', label: '海洋水文', count:
          idx.current.size + idx.monsoon.size + idx.iceZone.size,
          sub: { currents: idx.current.size, monsoons: idx.monsoon.size, iceZones: idx.iceZone.size } },
      ],
      schema: (typeof DATA_SCHEMA !== 'undefined') ? DATA_SCHEMA : null,
    };
  }

  /* ============ 方向性计算：航段 × 环境投影 ============ */
  const R_NM = 3440.065;
  const rad = d => d * Math.PI / 180;

  function haversine(a, b) {
    const la1 = rad(a.lat), lo1 = rad(a.lon), la2 = rad(b.lat), lo2 = rad(b.lon);
    const d = Math.sin((la2 - la1) / 2) ** 2 +
              Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
    return 2 * R_NM * Math.asin(Math.sqrt(Math.min(1, d)));
  }

  function bearing(a, b) {
    const la1 = rad(a.lat), lo1 = rad(a.lon), la2 = rad(b.lat), lo2 = rad(b.lon);
    const y = Math.sin(lo2 - lo1) * Math.cos(la2);
    const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  const norm180 = d => { d = ((d % 360) + 360) % 360; return d > 180 ? d - 360 : d; };
  const degToCompass = d => {
    const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
    return dirs[Math.round(((d % 360) + 360) % 360 / 45) % 8];
  };

  /** 航段列表：每段起讫、距离、方位角、所属走廊 */
  /** 点到折线的最近距离（km，平面近似；分米级误差可忽略） */
  function distToPolylineKm(lat, lon, pts) {
    if (!pts || pts.length < 2) return Infinity;
    const kx = Math.cos(rad(lat)) * 111.32;
    const ky = 110.57;
    const px = lon * kx, py = lat * ky;
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ax = a.lon * kx, ay = a.lat * ky;
      const bx = b.lon * kx, by = b.lat * ky;
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d < best) best = d;
    }
    return best;
  }

  /** 给一个点找最近的走廊 id（route.path 没带 corridor 标注，用它补） */
  function nearestCorridorId(lat, lon) {
    const items = (DATA.corridors && DATA.corridors.items) || [];
    let best = null, bestD = Infinity;
    for (let i = 0; i < items.length; i++) {
      const c = items[i];
      const wp = c.geometry && c.geometry.waypoints;
      if (!wp || wp.length < 2) continue;
      const d = distToPolylineKm(lat, lon, wp);
      if (d < bestD) { bestD = d; best = c.id; }
    }
    return best;
  }

  function getLegs(routeId) {
    buildIndex();
    const r = idx.route.get(routeId);
    if (!r || !r.path) return [];
    const legs = [];
    for (let i = 0; i < r.path.length - 1; i++) {
      const p = r.path[i], q = r.path[i + 1];
      const d = haversine(p, q);
      if (d < 1) continue;
      legs.push({
        index: legs.length,
        // route.path 不带 corridor 标注 → 按「最近走廊」自动归属
        // （不补的话 byCorr 只有 other，洋流/季风的方位会全变成 0°，方向性全错）
        corridor: q.corridor || p.corridor ||
          nearestCorridorId((p.lat + q.lat) / 2, (p.lon + q.lon) / 2),
        from: { lat: p.lat, lon: p.lon },
        to: { lat: q.lat, lon: q.lon },
        distanceNm: Math.round(d),
        bearingDeg: Math.round(bearing(p, q)),
        bearingName: degToCompass(bearing(p, q)),
      });
    }
    return legs;
  }

  /** 洋流沿航迹分量（正=顺流，负=逆流）。处理季节性流向反转 */
  /**
   * 算某条洋流在某条航段上的分量（沿航段方向为正，逆航段为负）。
   *
   * 取值优先级（逐项独立判断，方向与流速可以来自不同层级）：
   *   方向：seasonalProfile[m].dir  >  seasonalDirection[season].dir  >  directionDeg
   *   流速：seasonalProfile[m].kn   >  speedKn.avg
   *
   * 为什么方向与流速分开取：有些洋流方向常年不变但流速随季节变（如加那利寒流），
   * 有些则两者都变（如索马里海流）。分开取才能各自表达。
   */
  /** 球面大圆距离（km），用于算洋流路径长度 */
  function gcDistKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(rad(lat1)) * Math.cos(rad(lat2)) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /** 折线总长（km）；path 为 [{lat, lon}, ...] */
  function pathLengthKm(path) {
    if (!Array.isArray(path) || path.length < 2) return 0;
    let sum = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a == null || b == null || a.lat == null || b.lat == null) continue;
      sum += gcDistKm(a.lat, a.lon, b.lat, b.lon);
    }
    return sum;
  }

  function currentComponent(current, bearingDeg, month) {
    const m = String(month || (new Date().getMonth() + 1));
    let dir = current.directionDeg;
    let spd = (current.speedKn && current.speedKn.avg != null) ? current.speedKn.avg : null;
    let seasonalNote = null;
    let basis = 'annual';

    // 1) 逐月 profile（最高优先）
    const prof = current.seasonalProfile && current.seasonalProfile[m];
    if (prof) {
      if (prof.dir != null) { dir = prof.dir; basis = 'monthly'; }
      if (prof.kn != null) { spd = prof.kn; basis = 'monthly'; }
      if (prof.note) seasonalNote = prof.note;
    }

    // 2) 回退旧的夏/冬两段
    if (basis === 'annual' && current.seasonalDirection) {
      const season = (month >= 4 && month <= 9) ? 'summer' : 'winter';
      const sd = current.seasonalDirection[season];
      if (sd && sd.dir != null) {
        dir = sd.dir;
        seasonalNote = sd.note || seasonalNote;
        basis = 'seasonal';
      }
    }

    if (dir == null || spd == null) {
      return { kn: 0, dirDeg: null, relDeg: null, seasonalNote, reversed: false,
               basis, speedKn: null };
    }

    const rel = norm180(dir - bearingDeg);
    const kn = spd * Math.cos(rad(rel));
    return {
      kn: Math.round(kn * 100) / 100,
      dirDeg: dir,
      relDeg: Math.round(rel),
      seasonalNote,
      reversed: basis !== 'annual',
      basis,
      speedKn: Math.round(spd * 100) / 100,
    };
  }

  /** 风对船的作用（相对船首角）。正阻力=顶风，负=顺风助推 */
  function windEffect(monsoon, bearingDeg, month, basePct) {
    if (!monsoon || monsoon.windFromDeg == null) return null;
    if (monsoon.activeMonths.indexOf(month) < 0) return { active: false };
    const bow = norm180(monsoon.windFromDeg - bearingDeg);
    const headFactor = Math.cos(rad(bow));
    const abs = Math.abs(bow);
    const label = abs <= 45 ? '顶风' : abs >= 135 ? '顺风' : '横风';
    return {
      active: true,
      bowAngleDeg: Math.round(bow),
      headFactor: Math.round(headFactor * 100) / 100,
      label,
      resistancePct: Math.round(basePct * headFactor * 10) / 10,
      windDesc: monsoon.windDesc,
    };
  }

  /* ============================================================
   * 风带（windBelts）
   *
   * 全球主要风带（信风 / 盛行西风 / 极地东风 / 无风带）常年存在，
   * 与季风（季节性）不同。失速用 Aertssen 顶浪公式折算：
   *     ΔV/V × 100% = m / Lpp + n
   * m,n 与 Beaufort 有关（BF5—BF8 为文献值，BF3/BF4 按序列外推）。
   * ============================================================ */

  /** 某条风带在 month 的纬度区间（含季节位移：7 月最北、1 月最南） */
  function windBeltLatRange(belt, month) {
    const base = belt && belt.latBase;
    if (!base || base.length < 2) return null;
    const shift = (belt.shiftDeg || 0) * Math.sin(2 * Math.PI * (month - 4) / 12);
    return [base[0] + shift, base[1] + shift];
  }

  /** Aertssen 顶浪失速（%）：ΔV/V×100% = m/Lpp + n */
  function aertssenPct(beaufort, lpp) {
    const meta = (DATA.oceanography && DATA.oceanography.windBeltsMeta) || {};
    const row = (meta.aertssenTable || {})[String(beaufort)];
    if (!row) return 0;
    const L = lpp || meta.refLpp || 200;
    return row[0] / Math.max(50, L) + row[1];
  }

  /**
   * 风带对某条航线的等效阻力（%）
   *
   * 沿 route.path 每段采样 12 点，把采样点归到当月纬带里；
   * 对每条风带累计：覆盖航程 nm、航向 sin/cos 加权和。
   * 损失 = Aertssen(BF, Lpp) × max(0, cos(风来向 − 航向)) × 覆盖率
   */
  function windBeltEffects(route, month, lpp, monsoonBboxes) {
    const belts = (DATA.oceanography && DATA.oceanography.windBelts) || [];
    const path = route && route.path;
    const empty = { belts: [], totalPct: 0 };
    if (!Array.isArray(path) || path.length < 2 || !belts.length) return empty;
    // 活跃季风区：这部分由季风的实船统计 speedLossPct 负责，风带不再重复计
    const mboxes = Array.isArray(monsoonBboxes) ? monsoonBboxes : [];

    const SAMPLES = 12;
    const stat = {};   // beltId -> { nm, sin, cos, belt }
    let totalNm = 0;

    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      if (a == null || b == null || a.lat == null || b.lat == null) continue;
      const dnm = gcDistKm(a.lat, a.lon, b.lat, b.lon) / 1.852;
      if (!(dnm > 0)) continue;
      totalNm += dnm;
      const brg = bearing(a, b);

      for (let k = 0; k < SAMPLES; k++) {
        const t = (k + 0.5) / SAMPLES;
        const lat = a.lat + (b.lat - a.lat) * t;
        const lon = a.lon + (b.lon - a.lon) * t;
        // 落在活跃季风 bbox 内的采样点跳过（已由季风那一项算过）
        let inMonsoon = false;
        for (let mi = 0; mi < mboxes.length; mi++) {
          const bb = mboxes[mi];
          if (bb && lat >= bb.south && lat <= bb.north &&
              lon >= bb.west && lon <= bb.east) { inMonsoon = true; break; }
        }
        if (inMonsoon) continue;

        for (let bi = 0; bi < belts.length; bi++) {
          const belt = belts[bi];
          const r = windBeltLatRange(belt, month);
          if (!r) continue;
          if (lat < r[0] || lat > r[1]) continue;
          const st = stat[belt.id] || (stat[belt.id] = {
            belt, nm: 0, sin: 0, cos: 0, sinS: 0, cosS: 0,
          });
          const share = dnm / SAMPLES;
          st.nm += share;
          st.sin += Math.sin(rad(brg)) * share;
          st.cos += Math.cos(rad(brg)) * share;
        }
      }
    }

    if (!(totalNm > 0)) return empty;

    const out = [];
    let totalPct = 0;

    belts.forEach(belt => {
      const st = stat[belt.id];
      if (!st || !(st.nm > 0)) return;
      const coverage = Math.min(1, st.nm / totalNm);
      const brgDeg = (Math.atan2(st.sin, st.cos) * 180 / Math.PI + 360) % 360;

      // 无风带（windFromDeg == null）或风级太小 → 损失 0，但依然报出来（展示用）
      let dirFactor = 0;
      let rawPct = 0;
      let bow = null;
      if (belt.windFromDeg != null) {
        bow = norm180(belt.windFromDeg - brgDeg);
        dirFactor = Math.max(0, Math.cos(rad(bow)));
        rawPct = aertssenPct(belt.beaufort, lpp);
      }
      const pct = rawPct * dirFactor * coverage;
      totalPct += pct;

      out.push({
        id: belt.id,
        nameZh: belt.nameZh,
        nameEn: belt.nameEn,
        group: belt.group,
        latitudeBand: (function () {
          const r = windBeltLatRange(belt, month);
          return r ? [Math.round(r[0] * 10) / 10, Math.round(r[1] * 10) / 10] : null;
        })(),
        windFromDeg: belt.windFromDeg != null ? belt.windFromDeg : null,
        windFromName: belt.windFromDeg != null ? degToCompass(belt.windFromDeg) : null,
        beaufort: belt.beaufort,
        meanKn: belt.meanKn,
        coverage: Math.round(coverage * 1000) / 1000,
        coveredNm: Math.round(st.nm),
        meanBearingDeg: Math.round(brgDeg),
        meanBearingName: degToCompass(brgDeg),
        bowAngleDeg: bow != null ? Math.round(bow) : null,
        dirFactor: Math.round(dirFactor * 100) / 100,
        aertssenPct: Math.round(rawPct * 100) / 100,
        resistancePct: Math.round(pct * 100) / 100,
        note: belt.note || null,
      });
    });

    out.sort((x, y) => y.resistancePct - x.resistancePct);
    return { belts: out, totalPct: Math.round(totalPct * 10) / 10 };
  }

  /**
   * 航线环境分解 —— 把「里程、方向、季风、冰」逐项拆开
   * @param {string} routeId
   * @param {number} month 1—12
   */
  function getRouteBreakdown(routeId, month, opts) {
    buildIndex();
    const route = idx.route.get(routeId);
    if (!route) return null;
    const m = month || (new Date().getMonth() + 1);
    const legs = getLegs(routeId);
    const env = getRouteEnvironment(routeId, m);
    if (!env) return null;

    // 按走廊分组算平均方位（加权）
    const byCorr = {};
    legs.forEach(l => {
      const k = l.corridor || 'other';
      byCorr[k] = byCorr[k] || { dist: 0, sinSum: 0, cosSum: 0, legs: 0 };
      byCorr[k].dist += l.distanceNm;
      byCorr[k].sinSum += Math.sin(rad(l.bearingDeg)) * l.distanceNm;
      byCorr[k].cosSum += Math.cos(rad(l.bearingDeg)) * l.distanceNm;
      byCorr[k].legs += 1;
    });
    Object.keys(byCorr).forEach(k => {
      const g = byCorr[k];
      g.bearingDeg = Math.round((Math.atan2(g.sinSum, g.cosSum) * 180 / Math.PI + 360) % 360);
      g.bearingName = degToCompass(g.bearingDeg);
    });

    // 逐项计算
    const currentEffects = [];
    env.currents.forEach(cu => {
      const raw = idx.current.get(cu.id);
      if (!raw) return;
      // 该洋流作用于哪条走廊：找出走廊里挂了这个洋流的
      const hostCorr = env.corridors.find(c => {
        const cc = idx.corridor.get(c.id);
        return cc && (cc.currents || []).indexOf(cu.id) >= 0;
      });
      const corrId = hostCorr ? hostCorr.id : null;
      const g = corrId ? byCorr[corrId] : null;
      const brg = g ? g.bearingDeg : 0;
      const comp = currentComponent(raw, brg, m);

      // ---- 覆盖占比 ----
      // 洋流只在它流经的那一段起作用，不能按整条走廊算。
      // 用洋流路径长度 / 该走廊在本航线的航段长度，上限 1。
      const curLenKm = pathLengthKm(raw.geo && raw.geo.path);
      const corrLenKm = (g && g.dist > 0) ? g.dist * 1.852 : (route.distanceNm * 1.852);
      let coverage = corrLenKm > 0 ? Math.min(1, curLenKm / corrLenKm) : 0;
      if (!(coverage >= 0)) coverage = 0;

      const effKn = Math.round(comp.kn * coverage * 100) / 100;
      currentEffects.push({
        id: cu.id, nameZh: cu.nameZh,
        corridor: corrId,
        legBearingDeg: brg,
        legBearingName: g ? g.bearingName : '—',
        currentDirDeg: comp.dirDeg,
        currentDirName: comp.dirDeg != null ? degToCompass(comp.dirDeg) : '—',
        // componentKn 是「已加权的影响」，rawKn 是「若全程影响」
        componentKn: effKn,
        rawKn: comp.kn,
        coverage: Math.round(coverage * 1000) / 1000,
        currentLenKm: Math.round(curLenKm),
        corridorLenKm: Math.round(corrLenKm),
        speedKn: comp.speedKn,
        basis: comp.basis,
        relDeg: comp.relDeg,
        effect: effKn > 0.2 ? '顺流' : effKn < -0.2 ? '逆流' : '近似横向',
        seasonalNote: comp.seasonalNote,
        reversed: comp.reversed,
      });
    });

    const windEffects = [];
    env.monsoons.forEach(mn => {
      if (!mn.activeThisMonth) {
        windEffects.push({ id: mn.id, nameZh: mn.nameZh, active: false });
        return;
      }
      const raw = idx.monsoon.get(mn.id);
      const hostCorr = env.corridors.find(c => {
        const cc = idx.corridor.get(c.id);
        return cc && (cc.monsoons || []).indexOf(mn.id) >= 0;
      });
      const corrId = hostCorr ? hostCorr.id : null;
      const g = corrId ? byCorr[corrId] : null;
      const brg = g ? g.bearingDeg : 0;
      const basePct = raw && raw.speedLossKn ? raw.speedLossKn[1] * 2 : 4; // 每 kn 损失折算约 2% 阻力
      const we = windEffect(raw, brg, m, basePct);
      if (we && we.active) {
        windEffects.push({
          id: mn.id, nameZh: mn.nameZh, active: true,
          corridor: corrId,
          legBearingDeg: brg,
          legBearingName: g ? g.bearingName : '—',
          windFromDeg: raw.windFromDeg,
          windFromName: degToCompass(raw.windFromDeg),
          ...we,
        });
      }
    });

    // 汇总
    const sumWind = windEffects.filter(w => w.active).reduce((s, w) => s + (w.resistancePct || 0), 0);
    const icePenalty = env.iceZones.filter(z => z.inSeasonThisMonth).length ? 2.0 : 0;
    const seasonal = env.summary.resistancePenalty * 100;

    // ---- 风带（常年）----
    // 只在「季风没覆盖到的区段」生效（windBeltEffects 内已按活跃季风 bbox 采样过滤），
    // 所以可以直接相加，不会重复计算。
    // sumWind 可以为负（顺风助推）—— 保留，不能 max(0,·) 抹掉。
    const activeBboxes = env.monsoons
      .filter(x => x.activeThisMonth)
      .map(x => (idx.monsoon.get(x.id) || {}).geo || null)
      .filter(g => g && g.bbox)
      .map(g => g.bbox);
    const wb = windBeltEffects(route, m, opts && opts.lpp, activeBboxes);
    const sumWindBelt = wb.totalPct;
    const total = Math.round((seasonal + sumWind + sumWindBelt + icePenalty) * 10) / 10;

    // 限速与通过时间：一律从数据库取，不再在代码里硬编码
    // （原来 suez 8.6 / panama 8 / malacca 12 / kiel 6.5 全写死在 if 分支里，
    //   数据改了代码不跟着改，是典型的双通道风险）
    const limits = [];
    const transits = [];
    env.chokepoints.forEach(cp => {
      const raw = idx.chokepoint.get(cp.id);
      if (!raw) return;
      if (raw.speedLimitKn != null) {
        limits.push({
          id: raw.id, name: raw.nameZh, kn: raw.speedLimitKn,
          note: raw.speedLimitNote || null,
          source: 'chokepoints.' + raw.id + '.speedLimitKn',
        });
      }
      const th = raw.transitTimeHMid != null ? raw.transitTimeHMid
               : (Array.isArray(raw.transitTimeH)
                  ? (raw.transitTimeH[0] + raw.transitTimeH[1]) / 2
                  : null);
      if (th != null && th > 0) {
        transits.push({
          id: raw.id, name: raw.nameZh,
          hours: th,
          hoursRange: Array.isArray(raw.transitTimeH) ? raw.transitTimeH : null,
          speedLimitKn: raw.speedLimitKn != null ? raw.speedLimitKn : null,
          note: raw.transitTimeHNote || null,
          source: 'chokepoints.' + raw.id + '.transitTimeH',
        });
      }
    });
    const transitHoursTotal = Math.round(
      transits.reduce((a, x) => a + (x.hours || 0), 0) * 10) / 10;

    return {
      routeId, routeName: env.routeName, month: m, quarter: env.quarter,
      distanceNm: route.distanceNm,
      legs,
      corridorBearings: Object.entries(byCorr).map(([k, g]) => ({
        corridor: k,
        nameZh: (idx.corridor.get(k) || {}).nameZh || k,
        bearingDeg: g.bearingDeg, bearingName: g.bearingName,
        distanceNm: Math.round(g.dist), legs: g.legs,
      })),
      currentEffects,
      windEffects,
      windBeltEffects: wb.belts,
      iceEffects: env.iceZones.map(z => ({
        id: z.id, nameZh: z.nameZh, inSeason: z.inSeasonThisMonth,
        requirement: z.iceClassRequired,
      })),
      // 必须透传 chokepoints：voyageContext 用它做吃水/船宽通行校验，
      // 漏了这个字段会让整段校验静默失效（曾经漏过，一艘 61 m 船宽的船
      // 走巴拿马照样返回"可行"）。
      chokepoints: env.chokepoints,
      speedLimits: limits,
      transits: transits,
      transitHoursTotal: transitHoursTotal,
      totals: {
        seasonalResistancePct: Math.round(seasonal * 10) / 10,
        windResistancePct: Math.round(sumWind * 10) / 10,
        windBeltResistancePct: Math.round(sumWindBelt * 10) / 10,
        iceResistancePct: icePenalty,
        combinedResistancePct: total,
        // 同一走廊可能挂多条洋流，占比之和若 >1 按比例归一，
        // 保证净影响不超过「单条最强洋流的全程影响」
        netCurrentKn: (function () {
          const sum = currentEffects.reduce((a, c) => a + c.componentKn, 0);
          const maxRaw = currentEffects.reduce((a, c) => Math.max(a, Math.abs(c.rawKn || 0)), 0);
          if (maxRaw > 0 && Math.abs(sum) > maxRaw) {
            return Math.round(sum / Math.abs(sum) * maxRaw * 100) / 100;
          }
          return Math.round(sum * 100) / 100;
        })(),
        currentCoverageTotal: Math.round(
          currentEffects.reduce((a, c) => a + (c.coverage || 0), 0) * 1000) / 1000,
      },
    };
  }

  /** 某航线 12 个月的环境损耗矩阵 */
  function getBreakdownMatrix(routeId) {
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const b = getRouteBreakdown(routeId, m);
      if (!b) return null;
      out.push({
        month: m,
        seasonal: b.totals.seasonalResistancePct,
        wind: b.totals.windResistancePct,
        windBelt: b.totals.windBeltResistancePct,
        ice: b.totals.iceResistancePct,
        total: b.totals.combinedResistancePct,
        currentKn: b.totals.netCurrentKn,
      });
    }
    return out;
  }

  /* ============ 对外接口 ============ */
  return {
    init: buildIndex,
    reindex,
    getShip, getFuel, getRoute, getPort, getChokepoint, getCorridor,
    getCurrent, getMonsoon, getIceZone, getCiiProfile,
    listShips, listRoutes,
    getRouteEnvironment, getRouteSeasonalMatrix,
    getLegs, getRouteBreakdown, getBreakdownMatrix,
    getStats, getCatalog,
  };
})();

if (typeof module !== 'undefined') module.exports = Store;
