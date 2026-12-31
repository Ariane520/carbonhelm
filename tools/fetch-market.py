#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""碳舵 CarbonHelm · 市场行情更新器（fetch-market）

把「随时在变的市场参考价」抓到 src/live-market.js，供页面读取。

用法：
  py -3.12 tools/fetch-market.py            # 抓取并写 src/live-market.js
  py -3.12 tools/fetch-market.py --probe    # 只探测：打印各源状态与解析值，不写文件

数据源（都是公开页面，不需要 API key）：
  · EUA 碳价       —— oEnergetice.cz「Emission allowance price (EUA)」页
                      页面 meta 描述里直接写着「is today (日期) at xx.xx EUR/t」
  · 燃料价         —— Ship & Bunker 港口页（鹿特丹 / 新加坡）
                      表格列：Date | VLSFO | HSFO | LSMGO | MGO | Scrubber Spread
                      取两港均值作为「基准价」（和静态参考值的口径一致）

不抓的（无公开行情，继续用静态值）：
  · 绿色甲醇 / 生物 LNG / B24 —— 承购协议价，没有公开现货报价

失败策略：
  · 某个源抓不到 → 不覆盖它的旧值，状态标 stale（保留上次成功的 asOf）
  · 全部失败 → 不动 src/live-market.js，只打印原因并返回非零
"""
import argparse
import datetime
import io
import json
import os
import re
import sys

try:
    import requests
except Exception:  # pragma: no cover
    print("缺少 requests 库：py -3.12 -m pip install requests")
    sys.exit(2)

sys.stdout.reconfigure(encoding="utf-8")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "src", "live-market.js")

UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                  "CarbonHelm-market-updater/1.0"
}

EUA_URL = "https://www.oenergetice.cz/en/energostat/online-prices/emission-allowance"
SB_URLS = {
    "rotterdam": "https://shipandbunker.com/prices/emea/nwe/nl-rtm-rotterdam",
    "singapore": "https://shipandbunker.com/prices/apac/sea/sg-sin-singapore",
}


def get(url, timeout=25):
    r = requests.get(url, headers=UA, timeout=timeout)
    r.raise_for_status()
    return r.text


# ---------------------------------------------------------------- 解析
MONTHS = {m: i + 1 for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June", "July",
     "August", "September", "October", "November", "December"])}


def _iso_from_en(s):
    """'23 December 2026' → '2026-12-23'"""
    parts = s.strip().split()
    if len(parts) == 3 and parts[1] in MONTHS:
        return "%04d-%02d-%02d" % (int(parts[2]), MONTHS[parts[1]], int(parts[0]))
    return None


def parse_eua(html):
    """oEnergetice 的 meta 描述：Emission allowance price (EUA) is today (DATE) at NUM EUR/t"""
    m = re.search(r"EUA\) is today \(([^)]+)\) at ([\d.,]+)\s*EUR", html)
    if not m:
        # 退路：找正文里的 "89.04 EUR" 之类
        raise ValueError("未在页面中找到 EUA 价格文本")
    date_s, num_s = m.group(1).strip(), m.group(2).replace(",", "")
    return {
        "value": float(num_s),
        "asOf": _iso_from_en(date_s),
        "dateText": date_s,
    }


def parse_sb(html):
    """Ship & Bunker 港口页：取最新一行的 VLSFO / HSFO / LSMGO / MGO"""
    i = html.find("Latest Prices (Conventional Bunkers)")
    if i < 0:
        raise ValueError("未找到 Latest Prices 段")
    seg = html[i:i + 60000]
    tbody = re.search(r"<tbody[^>]*>(.*?)</tbody>", seg, re.S)
    if not tbody:
        raise ValueError("未找到 tbody")
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tbody.group(1), re.S)
    if not rows:
        raise ValueError("表体为空")
    row = rows[0]

    # 日期：<span class="rl-full">Mon, Dec 21</span>
    dm = re.search(r'class="rl-full">\s*([^<]+)\s*<', row)
    date_txt = dm.group(1).strip() if dm else ""
    # 星期 + 月 + 日 → 补今年
    mm = re.search(r"([A-Z][a-z]{2})\s+(\d{1,2})", date_txt)
    asof = None
    if mm:
        mon3 = {v[:3]: v for v in MONTHS}
        mon_en = {k[:3]: k for k in MONTHS}
        if mm.group(1) in mon_en:
            mo = MONTHS[mon_en[mm.group(1)]]
            day = int(mm.group(2))
            today = datetime.date.today()
            yr = today.year
            try:
                dt = datetime.date(yr, mo, day)
                if dt > today + datetime.timedelta(days=1):
                    dt = datetime.date(yr - 1, mo, day)
                asof = dt.isoformat()
            except ValueError:
                asof = None

    vals = re.findall(r'class="price-val">\s*([\d.,]+)\s*<', row)
    nums = [float(v.replace(",", "")) for v in vals]
    if len(nums) < 4:
        raise ValueError("价格列不足（只解析到 %r）" % nums)

    # 列序：VLSFO | HSFO | LSMGO | MGO | Scrubber Spread
    return {
        "dateText": date_txt,
        "asOf": asof,
        "vlsfo": nums[0],
        "hfo": nums[1],
        "lsmgo": nums[2],
        "mgo": nums[3],
    }


# ---------------------------------------------------------------- 主流程
def load_old():
    """读旧快照（用于失败时保留旧值）"""
    try:
        s = io.open(OUT, encoding="utf-8").read()
        m = re.search(r"window\.LIVE_MARKET\s*=\s*(\{.*\})\s*;", s, re.S)
        if m:
            return json.loads(m.group(1))
    except Exception:
        pass
    return {"items": {}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true", help="只探测，不写文件")
    a = ap.parse_args()

    items = {}
    errors = []

    # ---- EUA ----
    try:
        html = get(EUA_URL)
        e = parse_eua(html)
        items["euaPriceEur"] = {
            "value": e["value"], "unit": "EUR/tCO2", "asOf": e["asOf"],
            "source": "oEnergetice.cz · EUA 报价页（ICE EUA 最近到期合约）",
            "url": EUA_URL, "status": "live",
        }
        print("[OK ] EUA  %s EUR/t  asOf=%s" % (e["value"], e["asOf"]))
    except Exception as ex:
        errors.append("EUA: %s: %s" % (type(ex).__name__, ex))
        print("[ERR] EUA 抓取失败：%s" % ex)

    # ---- 燃料（两港均值）----
    port = {}
    for pname, url in SB_URLS.items():
        try:
            html = get(url)
            d = parse_sb(html)
            port[pname] = d
            print("[OK ] %-10s VLSFO %.2f  HSFO %.2f  LSMGO %.2f  MGO %.2f  (%s %s)" % (
                pname, d["vlsfo"], d["hfo"], d["lsmgo"], d["mgo"], d["dateText"], d["asOf"] or ""))
        except Exception as ex:
            errors.append("%s: %s: %s" % (pname, type(ex).__name__, ex))
            print("[ERR] %s 抓取失败：%s" % (pname, ex))

    if len(port) == 2:
        for key, fld in (("vlsfo", "vlsfo"), ("hfo", "hfo"), ("mgo", "mgo")):
            v = round((port["rotterdam"][fld] + port["singapore"][fld]) / 2, 1)
            asof = port["rotterdam"].get("asOf") or port["singapore"].get("asOf")
            items["fuel." + key] = {
                "value": v, "unit": "USD/t", "asOf": asof,
                "source": "Ship & Bunker 港口页（鹿特丹 %.2f / 新加坡 %.2f，两港均值）" % (
                    port["rotterdam"][fld], port["singapore"][fld]),
                "url": SB_URLS["rotterdam"] if key != "vlsfo" else SB_URLS["singapore"],
                "status": "live",
            }
            print("[OK ] fuel.%-6s -> %.1f USD/t  asOf=%s" % (key, v, asof))

    if a.probe:
        print("\n--probe：不写文件。成功项 %d，失败 %d" % (len(items), len(errors)))
        return 0 if items else 1

    if not items:
        print("\n全部源失败，保留原 live-market.js 不动。")
        return 1

    # ---- 合并旧值：失败/未抓项保留旧值（标 stale）----
    old = load_old()
    merged = dict(old.get("items") or {})
    for k, v in items.items():
        merged[k] = v
    for k, v in merged.items():
        if k not in items:
            # 本次没抓到 → 保留旧值，标 stale
            v = dict(v)
            v["status"] = "stale"
            merged[k] = v

    out = {
        "schemaVersion": "1.0",
        "fetchedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "note": "由 tools/fetch-market.py 自动抓取；失败项保留上次值并标 stale",
        "items": merged,
    }

    js = (
        "/* ============================================================\n"
        " * 市场行情实时快照（live-market）—— 由 tools/fetch-market.py 自动生成\n"
        " * ------------------------------------------------------------\n"
        " * 这里只放「随时在变的市场参考价」：EUA 碳价、各类燃料价格。\n"
        " * 不含任何法规常数、地理数据、船型参数（那些永远不会被本文件碰到）。\n"
        " * 缺项 / stale 的项 → 引擎自动回退 regParams.market 的静态参考值。\n"
        " * ============================================================ */\n"
        "window.LIVE_MARKET = " +
        json.dumps(out, ensure_ascii=False, indent=2) + ";\n"
    )
    io.open(OUT, "w", encoding="utf-8").write(js)
    print("\n已写 %s（%d 项）" % (OUT, len(merged)))
    if errors:
        print("有 %d 个源失败（对应项已保留旧值/标 stale）" % len(errors))
    return 0


if __name__ == "__main__":
    sys.exit(main())
