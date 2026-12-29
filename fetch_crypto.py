#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fetch a real Spot crypto universe and OHLCV from CMC + public exchange APIs.

CMC is the discovery/ranking source when CMC_API_KEY is configured. CoinGecko
remains a fallback for deployments that have not configured the CMC key.
Exchange prices, volumes and candles come only from public Spot market endpoints.
No orders, private endpoints, synthetic candles, or estimated volume are used.
"""
import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.request

CMC_API_KEY = os.environ.get("CMC_API_KEY", "").strip()
COINGECKO_API_KEY = os.environ.get("COINGECKO_API_KEY", "").strip()
TEHRAN_TZ = dt.timezone(dt.timedelta(hours=3, minutes=30))
CMC_URL = "https://pro-api.coinmarketcap.com/v1/cryptocurrency/listings/latest"
CG_URL = "https://api.coingecko.com/api/v3/coins/markets"
EXCHANGES = ("binance", "okx", "bybit", "kucoin", "gateio")
TIMEFRAMES = ("15m", "1h", "4h", "1d")
QUOTE_PRIORITY = {"USDT": 0, "USDC": 1, "USD": 2}
EXCLUDED_BASES = {
    "USDT", "USDC", "BUSD", "FDUSD", "TUSD", "USDE", "DAI", "USDS",
    "EUR", "GBP", "TRY", "BRL", "JPY", "AUD", "BIDR", "IDRT", "USTC",
}


def http_json(url, headers=None, timeout=30):
    request = urllib.request.Request(url, headers=headers or {"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


def fetch_cmc(limit):
    if not CMC_API_KEY:
        raise RuntimeError("CMC_API_KEY is not configured")
    payload = http_json(
        CMC_URL + "?start=1&limit=%d&convert=USD" % limit,
        headers={"Accept": "application/json", "X-CMC_PRO_API_KEY": CMC_API_KEY},
    )
    if payload.get("status", {}).get("error_code", 0):
        raise RuntimeError("CoinMarketCap API: " + str(payload["status"].get("error_message")))
    rows = payload.get("data")
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("CoinMarketCap returned an empty or invalid listings payload")
    items = []
    for row in rows:
        quote = (row.get("quote") or {}).get("USD") or {}
        symbol = str(row.get("symbol") or "").upper()
        if not symbol:
            continue
        price = quote.get("price")
        items.append({
            "s": symbol, "n": row.get("name") or symbol,
            "p": float(price or 0), "c": float(price or 0),
            "ch": float(quote.get("percent_change_24h") or 0),
            "v": int(quote.get("volume_24h") or 0),
            "val": int(quote.get("market_cap") or 0),
            "t": 0, "i": str(row.get("id") or ""),
            "k": str(row.get("slug") or row.get("id") or ""),
            "h": [], "rank": int(row.get("cmc_rank") or 999999),
            "exchange_ohlcv": {}, "markets": {},
        })
    return items, "CoinMarketCap"


def fetch_coingecko(limit):
    params = "?vs_currency=usd&order=market_cap_desc&per_page=%d&page=1" % min(limit, 250)
    if COINGECKO_API_KEY:
        params += "&x_cg_demo_api_key=" + COINGECKO_API_KEY
    rows = http_json(CG_URL + params)
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("CoinGecko returned an empty or invalid listings payload")
    items = []
    for rank, row in enumerate(rows, 1):
        price = float(row.get("current_price") or 0)
        items.append({
            "s": str(row.get("symbol") or "").upper(),
            "n": row.get("name") or row.get("symbol") or "",
            "p": price, "c": price,
            "ch": float(row.get("price_change_percentage_24h") or 0),
            "v": int(row.get("total_volume") or 0),
            "val": int(row.get("market_cap") or 0),
            "t": 0, "i": str(row.get("id") or ""),
            "k": str(row.get("id") or ""),
            "h": [], "rank": rank, "exchange_ohlcv": {}, "markets": {},
        })
    return items, "CoinGecko fallback"


def make_exchange(exchange_id):
    import ccxt
    cls = getattr(ccxt, exchange_id)
    return cls({"enableRateLimit": True, "timeout": 30000, "options": {"defaultType": "spot"}})


def candle_rows(rows):
    out = []
    for row in rows or []:
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        try:
            stamp = int(row[0])
            values = [float(row[i]) for i in range(1, 6)]
            if stamp <= 0 or any(v < 0 for v in values):
                continue
            opened, high, low, close, volume = values
            if min(opened, high, low, close) <= 0 or high < max(opened, close, low) or low > min(opened, close, high):
                continue
            date = dt.datetime.fromtimestamp(stamp / 1000, tz=dt.timezone.utc).isoformat()
            out.append({"t": date, "o": opened, "h": high, "l": low, "c": close, "v": volume})
        except (TypeError, ValueError, OverflowError, OSError):
            continue
    return out


def fetch_exchange_data(items, history_limit, candle_limit):
    by_symbol = {}
    for item in items:
        by_symbol.setdefault(item["s"], []).append(item)
    report = {}
    snapshots = {}
    for exchange_id in EXCHANGES:
        exchange_report = {"status": "pending", "markets": 0, "tickers": 0, "candles": 0}
        try:
            exchange = make_exchange(exchange_id)
            markets = exchange.load_markets()
            spot_pairs = {}
            for symbol, market in markets.items():
                if not market.get("spot") or market.get("active") is False:
                    continue
                base = str(market.get("base") or "").upper()
                quote = str(market.get("quote") or "").upper()
                if not base or base in EXCLUDED_BASES or quote not in QUOTE_PRIORITY:
                    continue
                if any(tag in base for tag in ("UP", "DOWN", "BULL", "BEAR", "3L", "3S", "5L", "5S")):
                    continue
                current = spot_pairs.get(base)
                candidate = (QUOTE_PRIORITY[quote], symbol, market)
                if current is None or candidate[0] < current[0]:
                    spot_pairs[base] = candidate
            exchange_report["markets"] = len(spot_pairs)
            try:
                tickers = exchange.fetch_tickers()
            except Exception as exc:
                tickers = {}
                exchange_report["ticker_warning"] = str(exc)[:240]
            exchange_report["tickers"] = len(tickers)
            snapshots[exchange_id] = {}
            for base, (_, symbol, market) in spot_pairs.items():
                ticker = tickers.get(symbol) or {}
                last = ticker.get("last")
                quote_volume = ticker.get("quoteVolume")
                if last is None:
                    continue
                try:
                    last = float(last)
                    quote_volume = float(quote_volume) if quote_volume is not None else None
                except (TypeError, ValueError):
                    continue
                if last <= 0:
                    continue
                snapshots[exchange_id][base] = {
                    "symbol": symbol, "last": last, "quote": market.get("quote"),
                    "quote_volume": quote_volume,
                    "percentage": ticker.get("percentage"),
                    "timestamp": ticker.get("timestamp"),
                }
                for item in by_symbol.get(base, []):
                    item["markets"][exchange_id] = snapshots[exchange_id][base]

            ranked = sorted(
                (item for item in items if item["s"] in snapshots[exchange_id]),
                key=lambda item: item.get("rank", 999999),
            )[:history_limit]
            for item in ranked:
                market_info = snapshots[exchange_id].get(item["s"])
                if not market_info:
                    continue
                symbol = market_info["symbol"]
                exchange_history = {}
                for timeframe in TIMEFRAMES:
                    if timeframe not in getattr(exchange, "timeframes", {}):
                        continue
                    try:
                        rows = exchange.fetch_ohlcv(symbol, timeframe=timeframe, limit=candle_limit)
                        bars = candle_rows(rows)
                        if bars:
                            exchange_history[timeframe] = bars
                            exchange_report["candles"] += len(bars)
                    except Exception as exc:
                        exchange_report.setdefault("ohlcv_warnings", []).append(
                            "%s %s: %s" % (symbol, timeframe, str(exc)[:140])
                        )
                if exchange_history:
                    item["exchange_ohlcv"][exchange_id] = exchange_history
                    if not item["h"] and exchange_history.get("1d"):
                        item["h"] = [
                            {**bar, "t": bar["t"][:10]} for bar in exchange_history["1d"]
                        ]
            exchange_report["status"] = "ok" if snapshots[exchange_id] else "no_spot_tickers"
        except Exception as exc:
            exchange_report["status"] = "error"
            exchange_report["error"] = str(exc)[:300]
        report[exchange_id] = exchange_report
        print("%s: %s | spot assets=%d | candles=%d" % (
            exchange_id, exchange_report["status"], exchange_report["tickers"],
            exchange_report["candles"]), flush=True)
    return report


def save_json(path, payload):
    temp = path + ".tmp"
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
    os.replace(temp, path)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Fetch CMC crypto listings and exchange Spot data.")
    parser.add_argument("-o", "--out", default="crypto_data.json")
    parser.add_argument("--limit", type=int, default=250)
    parser.add_argument("--history-limit", type=int, default=10,
                        help="top-ranked assets per exchange to fetch candles for")
    parser.add_argument("--candle-limit", type=int, default=100)
    parser.add_argument("--skip-exchanges", action="store_true")
    args = parser.parse_args(argv)
    limit = max(1, min(args.limit, 5000))
    try:
        try:
            items, discovery_source = fetch_cmc(limit)
        except Exception as cmc_error:
            print("CoinMarketCap unavailable; trying CoinGecko fallback: %s" % cmc_error,
                  file=sys.stderr, flush=True)
            items, discovery_source = fetch_coingecko(limit)
    except Exception as exc:
        print("ERROR: no valid crypto discovery source: %s" % exc, file=sys.stderr)
        return 1
    if not items:
        print("ERROR: empty crypto universe; preserving existing output", file=sys.stderr)
        return 1

    exchanges = {}
    if not args.skip_exchanges:
        try:
            exchanges = fetch_exchange_data(items, max(0, args.history_limit),
                                            max(10, min(args.candle_limit, 500)))
        except Exception as exc:
            print("WARNING: exchange scan failed: %s" % exc, file=sys.stderr)

    # Preserve the legacy frontend schema while adding richer, source-labelled fields.
    for item in items:
        item["p"] = round(float(item.get("p") or 0), 12)
        item["c"] = item["p"]
        item["ch"] = round(float(item.get("ch") or 0), 4)
        item["v"] = int(item.get("v") or 0)
        item["val"] = int(item.get("val") or 0)
        item["h"] = item.get("h") or []
    payload = {
        "updated": dt.datetime.now(TEHRAN_TZ).isoformat(timespec="seconds"),
        "source": discovery_source,
        "data_sources": {
            "discovery": discovery_source,
            "exchange_spot": list(EXCHANGES),
            "timeframes": list(TIMEFRAMES),
        },
        "exchange_status": exchanges,
        "counts": {"crypto": len(items)},
        "categories": {"crypto": items},
    }
    save_json(args.out, payload)
    print("Saved %s: assets=%d, discovery=%s" % (args.out, len(items), discovery_source),
          flush=True)
    if not args.skip_exchanges and not any(v.get("status") == "ok" for v in exchanges.values()):
        print("WARNING: listings saved, but no exchange supplied valid Spot ticker data.",
              file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
