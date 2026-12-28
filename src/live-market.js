/* ============================================================
 * 市场行情实时快照（live-market）—— 由 tools/fetch-market.py 自动生成
 * ------------------------------------------------------------
 * 这里只放「随时在变的市场参考价」：EUA 碳价、各类燃料价格。
 * 不含任何法规常数、地理数据、船型参数（那些永远不会被本文件碰到）。
 * 缺项 / stale 的项 → 引擎自动回退 regParams.market 的静态参考值。
 * ============================================================ */
window.LIVE_MARKET = {
  "schemaVersion": "1.0",
  "fetchedAt": "2026-12-29T00:05:14+08:00",
  "note": "由 tools/fetch-market.py 自动抓取；失败项保留上次值并标 stale",
  "items": {
    "euaPriceEur": {
      "value": 88.86,
      "unit": "EUR/tCO2",
      "asOf": "2026-12-28",
      "source": "oEnergetice.cz · EUA 报价页（ICE EUA 最近到期合约）",
      "url": "https://www.oenergetice.cz/en/energostat/online-prices/emission-allowance",
      "status": "live"
    },
    "fuel.vlsfo": {
      "value": 708.8,
      "unit": "USD/t",
      "asOf": "2026-12-25",
      "source": "Ship & Bunker 港口页（鹿特丹 641.50 / 新加坡 776.00，两港均值）",
      "url": "https://shipandbunker.com/prices/apac/sea/sg-sin-singapore",
      "status": "live"
    },
    "fuel.hfo": {
      "value": 569.2,
      "unit": "USD/t",
      "asOf": "2026-12-25",
      "source": "Ship & Bunker 港口页（鹿特丹 562.50 / 新加坡 576.00，两港均值）",
      "url": "https://shipandbunker.com/prices/emea/nwe/nl-rtm-rotterdam",
      "status": "live"
    },
    "fuel.mgo": {
      "value": 968.5,
      "unit": "USD/t",
      "asOf": "2026-12-25",
      "source": "Ship & Bunker 港口页（鹿特丹 987.50 / 新加坡 949.50，两港均值）",
      "url": "https://shipandbunker.com/prices/emea/nwe/nl-rtm-rotterdam",
      "status": "live"
    }
  }
};
