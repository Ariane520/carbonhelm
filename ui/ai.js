/**
 * ui/ai.js —— AI 解读客户端
 *
 * ============================================================
 * 设计立场：AI 只做「翻译」，不碰计算
 * ============================================================
 *
 * 碳舵是决策台，不是聊天机器人。引擎算出来的每个数字都必须可溯源、可复现、
 * 能手算核对（见 tools/verify_isolation_m3.py 的 52 项独立重算）。
 * 一旦让大模型参与计算，这条链就断了。
 *
 * 所以这里的职责边界是硬的：
 *   引擎算 → AI 把结果翻译成人话 → 人做决策
 *
 * AI 拿到的是引擎输出的摘要（不是原始数据库，那有 700 KB），
 * 系统提示词里明确禁止它自己算、自己编、自己估。
 *
 * ============================================================
 * 关于密钥
 * ============================================================
 *
 * 优先级：localStorage 里的用户配置 > window.AI_CONFIG > 内置默认。
 *
 * 这是纯前端应用，写进 JS 的 Key 对能打开页面的人都可见。
 * ui/ai-config.js 已被 .gitignore 排除，打包时用 tools/pack_release.py
 * 会自动剔掉。没有 Key 时整个 AI 模块静默降级，不影响其他任何功能。
 */
(function () {
  'use strict';

  const LS_KEY = 'carbonhelm.ai.cfg';

  const DEFAULTS = {
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-flash',
    apiKey: '',
    proxyUrl: '',
    temperature: 0.35,
    maxTokens: 1600,
    stream: true,
    timeoutMs: 60000,
    includeTraceDigest: true,
  };

  /* ============================================================
   * 配置
   * ============================================================ */
  function readUserCfg() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function getConfig() {
    const fromFile = (typeof window !== 'undefined' && window.AI_CONFIG) ? window.AI_CONFIG : {};
    const fromUser = readUserCfg() || {};
    // 用户配置为空字符串时不要覆盖文件配置
    const merged = Object.assign({}, DEFAULTS, fromFile);
    Object.keys(fromUser).forEach(k => {
      if (fromUser[k] !== '' && fromUser[k] != null) merged[k] = fromUser[k];
    });
    return merged;
  }

  function saveUserConfig(patch) {
    const cur = readUserCfg() || {};
    const next = Object.assign({}, cur, patch || {});
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  }

  function clearUserConfig() {
    try { localStorage.removeItem(LS_KEY); return { ok: true }; }
    catch (e) { return { ok: false, message: e.message }; }
  }

  /** 自己填了 Key（本机浏览器里填的，或 ui/ai-config.js 里填的） */
  function hasOwnKey(cfg) {
    const c = cfg || getConfig();
    return !!(c.apiKey && String(c.apiKey).trim().length > 8);
  }

  /** 服务端代理地址（腾讯云函数 URL）——Key 只在云函数环境变量里，前端不含任何密钥 */
  function proxyUrlOf(cfg) {
    const c = cfg || getConfig();
    const p = String(c.proxyUrl || '').trim();
    return /^https?:\/\//i.test(p) ? p : '';
  }

  /** 走代理？（没有自备 Key，但有代理地址） */
  function useProxy(cfg) {
    const c = cfg || getConfig();
    return !hasOwnKey(c) && !!proxyUrlOf(c);
  }

  /** 可用？（有自备 Key 或 有服务端代理） */
  function hasKey() {
    const c = getConfig();
    return hasOwnKey(c) || !!proxyUrlOf(c);
  }

  /** 脱敏显示，绝不把完整 Key 回显到界面或日志 */
  function maskKey(k) {
    if (!k) return '（未配置）';
    const s = String(k);
    if (s.length <= 10) return '••••';
    return s.slice(0, 4) + '••••••' + s.slice(-4);
  }

  /* ============================================================
   * 上下文构造 —— 只给引擎算好的数，不给原始库
   * ============================================================ */
  function buildContext() {
    const ctx = {
      hasResult: false,
      vessel: null, voyage: null,
      ets: null, fuelEu: null, cii: null,
      deficit: null, advice: null,
      rules: null,
      notes: [],
    };

    const annual = AppState.getResult('M1.2');
    const single = AppState.getResult('M1.1');
    const A = (annual && annual.ok) ? annual.data : null;
    const S = (!A && single && single.ok) ? single.data : null;
    if (!A && !S) return ctx;

    ctx.hasResult = true;
    // 告诉 AI（也让界面能显示）这份数据是年度汇总还是单航次算出来的
    ctx.数据来源 = A ? '年度汇总（M1.2）' : '单航次（M1.1）';

    if (A) {

    // 船与航次
    const v = A.vessel || {};
    ctx.vessel = {
      船型: v.category || null,
      吨位: v.size != null ? v.size : null,
      吨位基准: v.sizeBasis || null,
      建造年: v.buildYear != null ? v.buildYear : null,
    };

    const legs = A.legs || [];
    if (legs.length) {
      ctx.voyage = legs.slice(0, 4).map(g => ({
        航线: g.routeName || g.routeId || null,
        单程海里: g.distanceNm != null ? Math.round(g.distanceNm) : null,
        燃料: g.fuel || null,
        次数: g.times != null ? g.times : null,
        月份: g.month != null ? g.month : null,
      }));
      if (legs.length > 4) ctx.notes.push('航段共 ' + legs.length + ' 条，此处只列前 4 条');
    }

    // 三轨
    const e = A.etsAnnual || {};
    ctx.ets = {
      年度纳入比例: e.phaseIn,
      气体范围: e.gasScope || null,
      应缴配额_tCO2e: num(e.applicableT, 1),
      排放基数_tCO2e: num(e.baseT, 1),
      EUA价_EUR每吨: e.euaPriceEur,
      成本_EUR: num(e.costEur, 0),
    };

    const f = A.fuelEuAnnual || {};
    ctx.fuelEu = {
      GHG强度_gCO2e每MJ: num(f.intensity, 2),
      当年限值: num(f.limit, 3),
      合规余额_gCO2eq: num(f.balanceG, 0),
      赤字_tVLSFOe: num(f.deficitVlsfoe, 2),
      罚金_EUR: num(f.penaltyEur, 0),
      是否合规: f.compliant === true,
    };

    const c = A.ciiAnnual || {};
    ctx.cii = {
      CII剖面: c.ciiProfile || null,
      容量基准: c.capacityBasis || null,
      容量值: c.capacityValue != null ? Math.round(c.capacityValue) : null,
      达到值: num(c.attainedCii, 4),
      参照线: num(c.referenceCii, 4),
      要求值: num(c.requiredCii, 4),
      比值: num(c.ratio, 4),
      评级: c.rating || null,
      年CO2_t: num(c.totalCo2T, 1),
      年距离_nm: c.totalDistanceNm != null ? Math.round(c.totalDistanceNm) : null,
    };

    } else {
      // 只有单航次（M1.1）结果：字段名不同，映射到同一套 ctx 键
      const sh = S.ship || {};
      const vy = S.voyage || {};
      ctx.vessel = {
        船型: sh.category || null,
        吨位: sh.size != null ? sh.size : null,
        吨位基准: sh.sizeBasis || null,
        建造年: vy.buildYear != null ? vy.buildYear : (sh.buildYear != null ? sh.buildYear : null),
      };
      ctx.voyage = [{
        航线: vy.routeName || vy.routeId || null,
        单程海里: vy.distanceNm != null ? Math.round(vy.distanceNm) : null,
        燃料: (vy.fuel && (vy.fuel.id || vy.fuel.nameZh)) || null,
        次数: 1,
        月份: vy.month != null ? vy.month : null,
      }];
      const e = S.ets || {};
      ctx.ets = {
        年度纳入比例: e.phaseIn,
        地理占比: e.geoShare,
        气体范围: Array.isArray(e.gasScope) ? e.gasScope.join(' + ') : (e.gasScope || null),
        应缴配额_tCO2e: num(e.applicableT, 1),
        排放基数_tCO2e: num(e.baseForQuotaT, 1),
        EUA价_EUR每吨: e.euaPriceEur,
        成本_EUR: num(e.costEur, 0),
      };
      const f = S.fuelEu || {};
      ctx.fuelEu = {
        GHG强度_gCO2e每MJ: num(f.intensity, 2),
        当年限值: num(f.limit, 3),
        合规余额_gCO2eq: num(f.complianceBalanceG, 0),
        赤字_tVLSFOe: num(f.deficitVlsfoe, 2),
        罚金_EUR: num(f.penaltyEur, 0),
        是否合规: f.compliant === true,
      };
      const c = S.cii || {};
      ctx.cii = {
        CII剖面: c.ciiProfile || null,
        容量基准: c.capacityBasis || null,
        达到值: num(c.attainedCii, 4),
        参照线: num(c.referenceCii, 4),
        要求值: num(c.requiredCii, 4),
        比值: num(c.ratio, 4),
        评级: c.rating || null,
        航次CO2_t: num(c.co2T, 1),
      };
    }

    // M3.1 赤字明细
    const m31 = AppState.getResult('M3.1');
    if (m31 && m31.ok) {
      const d = m31.data;
      ctx.deficit = {
        年度: d.year,
        整体合规: d.compliant === true,
        问题清单: (d.issues || []).map(x => ({
          轨道: x.track, 类型: x.type,
          量: num(x.amount, 3), 单位: x.unit,
          折钱_EUR: x.cash != null ? num(x.cash, 0) : null,
          可解于: x.solvableBy || [],
        })),
      };
    }

    // M3.4 建议（引擎按规则库匹配出来的，不是 AI 生成的）
    const m34 = AppState.getResult('M3.4');
    if (m34 && m34.ok) {
      const s = m34.data;
      ctx.advice = (s.suggestions || []).map(x => ({
        规则: x.id, 优先级: x.priority, 内容: x.text,
      }));
      ctx.rules = s.summary || null;
    }

    /* ---- 其它模块已算完的结果：有就一起同步给 AI（没有就跳过） ---- */

    // M2.2 对比
    const m22 = AppState.getResult('M2.2');
    if (m22 && m22.ok) {
      const d = m22.data;
      ctx.comparison = {
        方案A: (d.a && (d.a.name || d.a.id)) || null,
        方案B: (d.b && (d.b.name || d.b.id)) || null,
        维度: (d.rows || []).map(r => ({
          指标: r.label,
          A: r.a && r.a.display != null ? r.a.display : null,
          B: r.b && r.b.display != null ? r.b.display : null,
          差异: r.diff && r.diff.display != null ? r.diff.display : null,
          更优方: r.winner || null,
        })),
        总体判定: d.verdict ? (d.verdict.label || d.verdict.overall || null) : null,
        判定说明: d.verdict ? (d.verdict.note || null) : null,
      };
    }

    // M3.2 履约三选一
    const m32 = AppState.getResult('M3.2');
    if (m32 && m32.ok) {
      const d = m32.data;
      ctx.履约三选一 = {
        不需要动作: d.noActionNeeded === true,
        选项: (d.options || []).map(o => ({
          选项: o.label || o.id,
          成本_EUR: o.cost ? o.cost.eur : null,
          可行: o.available !== false,
          从源头解决: !!(o.structural && o.structural.solves),
        })),
      };
      if (d.recommendation && d.recommendation.text) {
        ctx.履约三选一.决策事实 = d.recommendation.text;
      }
    }

    // M3.3 池化
    const m33 = AppState.getResult('M3.3');
    if (m33 && m33.ok) {
      const d = m33.data;
      ctx.pooling = {
        可成池: d.poolable === true,
        船舶数: d.shipCount != null ? d.shipCount : (d.ships || []).length,
        盈余_tVLSFOe: num(d.totals && d.totals.surplusT, 2),
        赤字_tVLSFOe: num(d.totals && d.totals.deficitT, 2),
        净额_tVLSFOe: num(d.totals && d.totals.netT, 2),
        节省_EUR: d.economics ? num(d.economics.savingsEur, 0) : null,
      };
    }

    // M5.2 敏感性
    const m52 = AppState.getResult('M5.2');
    if (m52 && m52.ok) {
      ctx.sensitivity = (m52.data.ranking || []).map(x => ({
        参数: x.label, 影响幅度_EUR: num(x.swing, 0), 占基线百分比: num(x.swingPct, 1),
      }));
    }

    // M5.1 合规日历
    const m51 = AppState.getResult('M5.1');
    if (m51 && m51.ok) {
      const sm = m51.data.summary || {};
      ctx.calendar = {
        报告年度: m51.data.reportYear != null ? m51.data.reportYear : null,
        全年事项: sm.timed != null ? sm.timed : null,
        已逾期: sm.overdue != null ? sm.overdue : null,
        紧迫: sm.critical != null ? sm.critical : null,
      };
      if (sm.next) {
        ctx.calendar.下一个节点 = {
          事项: sm.next.label || null,
          轨道: sm.next.track || null,
          截止: sm.next.dueDate || null,
          剩余天数: sm.next.daysLeft != null ? sm.next.daysLeft : null,
        };
      }
    }

    // M6.1 船队
    const m61 = AppState.getResult('M6.1');
    if (m61 && m61.ok) {
      const d = m61.data;
      ctx.fleet = {
        船队名: (d.fleet && d.fleet.name) || null,
        年度: d.year != null ? d.year : null,
        船舶数: d.shipCount != null ? d.shipCount : (d.ships || []).length,
        合计: {
          ETS成本_EUR: num(d.totals && d.totals.etsCostEur, 0),
          FuelEU罚金_EUR: num(d.totals && d.totals.fuelEuPenaltyEur, 0),
          总成本_EUR: num(d.totals && d.totals.costTotalEur, 0),
        },
        CII分布: d.ciiDistribution || null,
      };
    }

    // 假设里被替换成具体值的项
    //
    // 注意：Core.assumptions() 返回的是 { list, needDisclose, mustWarn }，
    // 不是数组。这里做形态兼容，避免上游改结构时整个 AI 页崩掉。
    const asmRaw = (A || S).assumptions;
    const asm = Array.isArray(asmRaw) ? asmRaw
      : (asmRaw && Array.isArray(asmRaw.list)) ? asmRaw.list
      : [];
    const resolved = asm.filter(x => x && x.resolved).map(x => ({
      项: x.label, 取值: x.resolvedValue, 出处: x.resolvedNote || null,
    }));
    if (resolved.length) {
      ctx.notes.push('有 ' + resolved.length + ' 项假设已从法规参数库取到具体值');
      ctx.resolvedAssumptions = resolved.slice(0, 8);
    }

    return ctx;
  }

  function num(v, d) {
    if (v == null || Number.isNaN(v)) return null;
    const n = Number(v);
    return d == null ? n : Number(n.toFixed(d));
  }

  /* ============================================================
   * 系统提示词
   * ============================================================ */
  const SYSTEM_PROMPT = [
    '你是「碳舵 CarbonHelm」的合规解读助手。这个系统面向中小船东，',
    '把 EU ETS（欧盟碳排放交易）、FuelEU Maritime（燃料温室气体强度）、',
    'CII（碳强度指标）三套规则算成同一年的账。',
    '',
    '【铁律 —— 违反任何一条都是严重错误】',
    '1. 你只能使用用户消息里「数据」给出的数字。',
    '   绝对不许自己算、自己推、自己估、自己补一个看起来合理的数字。',
    '2. 数据里没有的，就直接说「当前结果里没有这一项」，然后说明用户可以去哪个模块算出来。',
    '   不要用「大约」「通常」「一般在 XX 左右」这类话填坑。',
    '3. 不要引用你没把握的法规条文编号。要提就用数据里出现的那个，',
    '   否则说「具体条款以法规原文为准」。',
    '4. 不要用 Markdown 表格（界面不渲染表格），用短句、分行、简短列表。',
    '',
    '【你该做的】',
    '· 把数字翻译成船东能听懂的话：这笔钱是怎么来的、卡在哪一轨、哪一项最要紧。',
    '· 三轨口径不同要讲清楚：ETS 只算船上排放并按年度比例纳入；',
    '  FuelEU 用全生命周期强度且按欧盟航段能量份额算；CII 只看 CO2 与运力距离之比。',
    '· 指出「如果只改一件事，先改哪件」，并说明这个判断依据的是数据里的哪个数字。',
    '',
    '【你不该做的】',
    '· 不要替用户在「交罚金 / 换燃料 / 池化」之间下结论。',
    '  这个系统的立场是「不替用户做决策，只把决策事实摆出来」。',
    '  你可以解释每个选项的代价与前提，但不能说「建议选 X」。',
    '· 不要承诺任何合规结果。规则细节最终以主管机关与验证方认定为准。',
    '',
    '【语气】',
    '像一个懂行的同行在你旁边一起看报表，不像客服。简洁、具体、不堆形容词。',
    '句子要通顺，不要重复同一个说法（别写出「罚金也还有罚金」这种）。',
    '金额可以用「万欧元」这种口语说法，但第一次出现时把原数一起带上。',
    '回答控制在 400 字以内，除非用户明确要求展开。',
  ].join('\n');

  function buildUserMessage(question, ctx) {
    const parts = [];
    parts.push('【数据】（这是引擎算好的结果，请只使用这些数字）');
    parts.push(JSON.stringify(ctx, null, 1));
    parts.push('');
    parts.push('【用户问题】');
    parts.push(question);
    return parts.join('\n');
  }

  /* ============================================================
   * 请求
   * ============================================================ */
  function endpointOf(cfg) {
    let ep = String(cfg.endpoint || '').trim();
    if (!ep) ep = DEFAULTS.endpoint;
    // 允许只填 base url
    if (!/\/chat\/completions$/.test(ep)) {
      ep = ep.replace(/\/+$/, '');
      if (!/\/v\d+$/.test(ep)) ep += '/v1';
      ep += '/chat/completions';
    }
    return ep;
  }

  /**
   * 发一次对话请求
   * @param {string} question
   * @param {object} [opts]
   *   opts.onDelta(text)   流式增量
   *   opts.signal          AbortSignal
   *   opts.history         之前的对话 [{role, content}]
   * @returns {Promise<{ok:boolean, text?:string, usage?:object, message?:string}>}
   */
  async function ask(question, opts) {
    opts = opts || {};
    const cfg = getConfig();

    const own = hasOwnKey(cfg);
    const proxy = proxyUrlOf(cfg);
    if (!own && !proxy) {
      return {
        ok: false,
        code: 'NO_KEY',
        message: '还没有配置 API Key（也没有可用的服务端代理）。点上方「配置」填一个，或把 ui/ai-config.example.js 复制成 ui/ai-config.js 再填。',
      };
    }
    // 有自备 Key → 直连上游；没有 Key 但有代理 → 打云函数（Key 只在云函数里，本页不带任何密钥）
    const reqUrl = own ? endpointOf(cfg) : proxy;
    const reqHeaders = { 'Content-Type': 'application/json' };
    if (own) reqHeaders['Authorization'] = 'Bearer ' + cfg.apiKey;

    const ctx = buildContext();
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }];

    // 历史（最多保留 6 轮，避免上下文无限膨胀）
    if (Array.isArray(opts.history) && opts.history.length) {
      opts.history.slice(-12).forEach(h => {
        if (h && h.role && h.content) {
          messages.push({ role: h.role, content: String(h.content).slice(0, 4000) });
        }
      });
    }

    messages.push({ role: 'user', content: buildUserMessage(question, ctx) });

    // 推理模型的 completion_tokens 里包含 reasoning_tokens，
    // 给太少会出现「想完了 token 也用完了，正式回答一个字没有」。
    const isReasoning = /pro|reason|r1|think/i.test(cfg.model || '');
    const maxTok = isReasoning
      ? Math.max(Number(cfg.maxTokens) || 0, 4000)
      : (cfg.maxTokens || DEFAULTS.maxTokens);

    const body = {
      model: cfg.model || DEFAULTS.model,
      messages: messages,
      temperature: cfg.temperature != null ? cfg.temperature : DEFAULTS.temperature,
      max_tokens: maxTok,
      stream: own ? !!cfg.stream : false,   // 走代理时用非流式（云函数整段返回 JSON，最稳）
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs || 60000);
    if (opts.signal) {
      opts.signal.addEventListener('abort', () => ctrl.abort());
    }

    let res;
    try {
      res = await fetch(reqUrl, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      const msg = (e && e.name === 'AbortError')
        ? '请求超时或被取消'
        : '网络请求失败：' + (e && e.message ? e.message : e);
      return { ok: false, code: 'NETWORK', message: msg };
    }

    if (!res.ok) {
      clearTimeout(timer);
      let detail = '';
      try {
        const t = await res.text();
        detail = t.slice(0, 400);
      } catch (e) { /* ignore */ }
      const hint = res.status === 401 ? '　Key 无效或已失效'
        : res.status === 402 ? '　账户余额不足'
        : res.status === 429 ? '　请求太频繁，稍等再试'
        : res.status >= 500 ? '　服务端故障' : '';
      return {
        ok: false, code: 'HTTP_' + res.status,
        message: 'HTTP ' + res.status + hint + (detail ? '：' + detail : ''),
      };
    }

    // ---- 流式 ----
    if (body.stream && res.body && res.body.getReader) {
      try {
        const out = await readStream(res, opts.onDelta);
        clearTimeout(timer);
        return { ok: true, text: out };
      } catch (e) {
        clearTimeout(timer);
        // 流式在个别环境（无头浏览器、某些代理）下会读不出来。
        // 这时自动退回非流式再要一次 —— 用户至少能拿到答案，
        // 而不是对着一个失败的对话框。
        if (typeof opts.onDelta === 'function') {
          try { opts.onDelta('\n（流式中断，正在重试…）\n'); } catch (e2) { /* ignore */ }
        }
        const retry = await askOnceNonStream(messages, cfg, opts);
        return retry;
      }
    }

    // ---- 非流式 ----
    try {
      const j = await res.json();
      clearTimeout(timer);
      const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
      const text = msg.content || msg.reasoning_content || '';
      return {
        ok: true, text: text, usage: j.usage || null,
        reasoningOnly: !msg.content && !!msg.reasoning_content,
      };
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, code: 'PARSE', message: '响应解析失败：' + e.message };
    }
  }

  /** 非流式单次请求（流式失败时的退路） */
  async function askOnceNonStream(messages, cfg, opts) {
    const own2 = hasOwnKey(cfg);
    const hdr2 = { 'Content-Type': 'application/json' };
    if (own2) hdr2['Authorization'] = 'Bearer ' + cfg.apiKey;
    const ctrl2 = new AbortController();
    const t2 = setTimeout(() => ctrl2.abort(), cfg.timeoutMs || 60000);
    try {
      const r2 = await fetch(own2 ? endpointOf(cfg) : proxyUrlOf(cfg), {
        method: 'POST',
        headers: hdr2,
        body: JSON.stringify({
          model: cfg.model || DEFAULTS.model,
          messages: messages,
          temperature: cfg.temperature != null ? cfg.temperature : DEFAULTS.temperature,
          max_tokens: /pro|reason|r1|think/i.test(cfg.model || '')
            ? Math.max(Number(cfg.maxTokens) || 0, 4000)
            : (cfg.maxTokens || DEFAULTS.maxTokens),
          stream: false,
        }),
        signal: ctrl2.signal,
      });
      clearTimeout(t2);
      if (!r2.ok) {
        return { ok: false, code: 'HTTP_' + r2.status,
                 message: 'HTTP ' + r2.status + '（流式与非流式均失败）' };
      }
      const j = await r2.json();
      const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
      // 推理模型（deepseek-v4-pro）把思维链放 reasoning_content，
      // content 在 token 用尽时会是空串。不兼容这里的话用户会看到空白。
      const text = msg.content || msg.reasoning_content || '';
      return {
        ok: true, text: text, usage: j.usage || null, fallback: true,
        reasoningOnly: !msg.content && !!msg.reasoning_content,
      };
    } catch (e) {
      clearTimeout(t2);
      return { ok: false, code: 'FALLBACK_FAIL',
               message: '流式失败后重试也失败：' + (e && e.message ? e.message : e) };
    }
  }

  /** 解析 SSE 流 */
  async function readStream(res, onDelta) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let full = '';

    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      buf += decoder.decode(step.value, { stream: true });

      // SSE 事件以空行分隔
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);

        chunk.split('\n').forEach(line => {
          const s = line.trim();
          if (!s.startsWith('data:')) return;
          const payload = s.slice(5).trim();
          if (!payload || payload === '[DONE]') return;
          try {
            const j = JSON.parse(payload);
            const d = j.choices && j.choices[0] && j.choices[0].delta;
            const piece = d && d.content;
            if (piece) {
              full += piece;
              if (typeof onDelta === 'function') onDelta(piece);
            }
          } catch (e) { /* 半截 JSON，跳过 */ }
        });
      }
    }
    return full;
  }

  /* ============================================================
   * 预设问题 —— 按当前有没有结果给不同的入口
   * ============================================================ */
  function presets() {
    const ctx = buildContext();
    if (!ctx.hasResult) {
      return [
        'EU ETS、FuelEU、CII 这三套规则到底各管什么？',
        '为什么同一艘船在三个轨里算出来的「钱」不一样？',
        '我这个系统里的数字是从哪来的？能核对吗？',
      ];
    }
    const list = [
      '用两三句话说清楚：我这一年到底卡在哪一轨、为什么。',
      '这三个轨的成本分别是怎么算出来的？口径差在哪？',
    ];
    if (ctx.cii && ctx.cii.评级) {
      list.push('我这艘船 CII 是 ' + ctx.cii.评级 + ' 级，比值 ' +
        ctx.cii.比值 + '，这意味着什么？要做什么？');
    }
    if (ctx.fuelEu && ctx.fuelEu.赤字_tVLSFOe > 0) {
      list.push('FuelEU 这个 ' + ctx.fuelEu.赤字_tVLSFOe +
        ' 吨 VLSFO 当量的赤字，是怎么从强度差算出来的？');
    }
    list.push('交罚金、换燃料、池化这三条路，各自的代价和前提是什么？（不必替我选）');
    return list.slice(0, 4);
  }

  window.AI = {
    getConfig: getConfig,
    saveUserConfig: saveUserConfig,
    clearUserConfig: clearUserConfig,
    hasKey: hasKey,
    hasOwnKey: hasOwnKey,
    proxyUrlOf: proxyUrlOf,
    useProxy: useProxy,
    maskKey: maskKey,
    buildContext: buildContext,
    buildUserMessage: buildUserMessage,
    presets: presets,
    ask: ask,
    SYSTEM_PROMPT: SYSTEM_PROMPT,
    DEFAULTS: DEFAULTS,
  };
})();
