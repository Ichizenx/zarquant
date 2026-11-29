#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_data.py

Pulls market watch data AND daily candlestick (OHLC) history from BrsApi.ir
and writes data.json for the Zarquant dashboard (TradingView Lightweight Charts).

Endpoints
    https://api.brsapi.ir/Market/GetMarketWatch          (market watch / symbols)
    https://api.brsapi.ir/Market/GetCandlestick?insCode=<insCode>&period=1D  (daily OHLC history)

Authentication
    Authorization: Bearer <API_KEY>   (BRS_API_KEY environment variable, required)

Only the standard library is used, so CI needs no pip install.

Usage:
    python fetch_data.py [-o data.json]

The BrsApi response is parsed and mapped to the symbols[] structure:

    {
      "last_updated": "...",
      "total_symbols": N,
      "symbols": [
        {
          "symbol": "...",
          "close": 1234.0,
          "volume": 5678.0,
          "value": 9012.0,
          "real_buy": 100.0,
          "real_sell": 50.0,
          "money_flow": (100 - 50) * 1234,
          "is_halted": False,
          "insCode": "IRO1FOLD0001",
          "history": [
             {"time": "2024-01-01", "open": 1200, "high": 1250, "low": 1180, "close": 1234},
             ...
          ]
        },
        ...
      ]
    }

Candlestick history is fetched per symbol from BrsApi GetCandlestick and stored
under each symbol's "history" key so the frontend can render offline charts
without extra per-symbol network requests.

IMPORTANT (date formats): BrsApi may return dates either as Gregorian
"YYYY-MM-DD" (preferred) or as Iranian/Shamsi "YYYY/MM/DD". This script
normalizes every candle to Lightweight Charts' "YYYY-MM-DD" format. Shamsi
dates (year in the 1300-1500 range) are converted to Gregorian with a built-in
jalali converter. Validate against the live BrsApi endpoint if dates look off.
"""

import argparse
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.request

# تنظیم منطقه زمانی تهران (+03:30)
TEHRAN_TZ = datetime.timezone(datetime.timedelta(hours=3, minutes=30))

# خواندن کلید API از متغیر محیطی (اجباری — مقدار پیش‌فرض ندارد)
API_KEY = os.environ["BRS_API_KEY"]
BASE_URL = "https://api.brsapi.ir/Market/GetMarketWatch"
CANDLE_URL = "https://api.brsapi.ir/Market/GetCandlestick"

# Rate-limit friendliness: small pause between per-symbol history requests.
# BrsApi is generous, but we stay conservative to avoid 429s in CI.
REQUEST_DELAY_SECONDS = 0.15
HTTP_TIMEOUT = 20
MAX_HISTORY_BARS = 300  # keep payload size bounded; Lightweight Charts needs ~300


def now_tehran() -> datetime.datetime:
    return datetime.datetime.now(TEHRAN_TZ)


# ---------------------------------------------------------------------------
# Shamsi (Jalali) <-> Gregorian conversion
# ---------------------------------------------------------------------------
# BrsApi sometimes returns Iranian calendar dates (e.g. "1403/01/01").
# Lightweight Charts needs ISO "YYYY-MM-DD" (Gregorian). This converter is the
# standard 33-cycle jalali algorithm. It is best-effort: verify against live
# BrsApi output and adjust if your instance returns Gregorian dates already.


def _jalali_to_gregorian(jy: int, jm: int, jd: int):
    """Convert a Jalali (Shamsi) date to a Gregorian (year, month, day)."""
    # Epoch: jalali year 1 = Gregorian 622 AD (approx). Use the well-known
    # 33-year cycle algorithm to compute the absolute day count, then convert.
    jy += 1595
    days = -355668 + (365 * jy) + (jy // 33) * 8 + ((jy % 33) + 3) // 4
    if jm <= 7:
        days += (jm - 1) * 31
    else:
        days += (jm - 1) * 30 + 6
    days += jd - 1

    # Convert absolute day count to Gregorian year/month/day.
    # days is days since 0001-01-01 (proleptic Gregorian).
    n = days
    gy = 400 * (n // 146097)
    n %= 146097
    gy += 100 * (n // 36524)
    n %= 36524
    gy += 4 * (n // 1461)
    n %= 1461
    gy += n // 365
    n %= 365
    gy += 1

    # Month/day from day-of-year `n` (0-based) in year `gy`.
    leap = 1 if (gy % 4 == 0 and (gy % 100 != 0 or gy % 400 == 0)) else 0
    month_lengths = [31, 28 + leap, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    gm = 0
    while n >= month_lengths[gm]:
        n -= month_lengths[gm]
        gm += 1
    gd = n + 1
    return gy, gm + 1, gd


def normalize_date(date_str):
    """Return a candle date as 'YYYY-MM-DD' (Gregorian ISO).

    Handles:
      * 'YYYY-MM-DD' (Gregorian) -> used as-is
      * 'YYYY/MM/DD' with year in Shamsi range (1300-1500) -> converted
      * 'YYYY/MM/DD' otherwise -> treated as Gregorian
      * ISO datetime strings -> date part only
    """
    if not date_str:
        return None
    s = str(date_str).strip()
    if not s:
        return None

    # ISO datetime: take date part
    if "T" in s:
        s = s.split("T")[0]

    # Try Gregorian ISO YYYY-MM-DD
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y-%m-%d",):
        try:
            dt = datetime.datetime.strptime(s, fmt)
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            pass

    # Try Shamsi YYYY/MM/DD (year in Iranian-calendar range)
    parts = s.split("/")
    if len(parts) == 3:
        try:
            y, m, d = int(parts[0]), int(parts[1]), int(parts[2])
        except ValueError:
            return None
        if 1300 <= y <= 1500:
            try:
                gy, gm, gd = _jalali_to_gregorian(y, m, d)
                return f"{gy:04d}-{gm:02d}-{gd:02d}"
            except Exception:
                return None
        # Otherwise treat as Gregorian YYYY/MM/DD
        try:
            return f"{y:04d}-{m:02d}-{d:02d}"
        except Exception:
            return None

    return None


# ---------------------------------------------------------------------------
# Network helpers
# ---------------------------------------------------------------------------
def fetch_json(url, headers=None):
    """Fetch and JSON-decode a URL. Returns parsed object or None on failure."""
    req = urllib.request.Request(url)
    if headers:
        for k, v in headers.items():
            req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"  HTTP {e.code} for {url}")
        return None
    except Exception as e:
        print(f"  error fetching {url}: {e}")
        return None


def fetch_market_data():
    """Fetch market watch from BrsApi GetMarketWatch."""
    print(f"[{now_tehran()}] شروع دریافت داده از BrsApi (GetMarketWatch)...")
    headers = {"Authorization": f"Bearer {API_KEY}"}
    data = fetch_json(BASE_URL, headers=headers)
    if not isinstance(data, list):
        print("بازنشانی بازار: پاسخ لیستی نیست.")
        return None

    symbols_data = []
    for item in data:
        try:
            symbol = item.get("symbol", "") or item.get("lva", "")
            if not symbol:
                continue

            close_price = float(item.get("close_price", 0) or 0)
            volume = float(item.get("volume", 0) or 0)
            value = float(item.get("value", 0) or 0)

            buy_real_volume = float(item.get("buy_real_volume", 0) or 0)
            sell_real_volume = float(item.get("sell_real_volume", 0) or 0)
            real_money_flow = (buy_real_volume - sell_real_volume) * close_price

            ins_code = (
                item.get("insCode")
                or item.get("k")
                or item.get("isin")
                or item.get("symbol")
                or ""
            )

            # Company name and change % (defensive: BrsApi field names vary)
            name = (
                item.get("name")
                or item.get("n")
                or item.get("company_name")
                or item.get("symbol")
                or ""
            )
            change = (
                item.get("change")
                or item.get("ch")
                or item.get("change_percent")
                or item.get("p_change")
            )
            try:
                change = float(change) if change is not None else 0.0
            except Exception:
                change = 0.0

            symbol_dict = {
                "symbol": symbol,
                "name": name,
                "close": close_price,
                "change": change,
                "volume": volume,
                "value": value,
                "real_buy": buy_real_volume,
                "real_sell": sell_real_volume,
                "money_flow": real_money_flow,
                "is_halted": False if volume > 0 else True,
                "insCode": ins_code,
                "history": [],
            }
            symbols_data.append(symbol_dict)
        except Exception as e:
            print(f"خطا در پردازش نماد {item.get('symbol', 'UNKNOWN')}: {e}")
            continue

    return symbols_data


def fetch_candlestick_history(ins_code):
    """Fetch daily OHLC history for one insCode from BrsApi GetCandlestick.

    Returns a list of Lightweight Charts-compatible bars:
    [{"time": "YYYY-MM-DD", "open":..,"high":..,"low":..,"close":..}, ...]
    """
    if not ins_code:
        return []
    url = f"{CANDLE_URL}?insCode={ins_code}&period=1D"
    data = fetch_json(url)
    if not isinstance(data, list):
        # Some BrsApi deployments wrap the result in an object.
        if isinstance(data, dict):
            for key in ("candles", "data", "history", "rows", "result"):
                if isinstance(data.get(key), list):
                    data = data[key]
                    break
            else:
                return []
        else:
            return []

    bars = []
    for row in data:
        try:
            if not isinstance(row, dict):
                continue
            # Accept several common field-name variants.
            time_raw = (
                row.get("date")
                or row.get("time")
                or row.get("d")
                or row.get("tradedate")
            )
            open_v = float(row.get("open", 0) or row.get("o", 0) or 0)
            high_v = float(row.get("high", 0) or row.get("h", 0) or 0)
            low_v = float(row.get("low", 0) or row.get("l", 0) or 0)
            close_v = float(row.get("close", 0) or row.get("c", 0) or 0)

            t = normalize_date(time_raw)
            if not t:
                continue
            if open_v <= 0 or high_v <= 0 or low_v <= 0 or close_v <= 0:
                continue

            bars.append(
                {
                    "time": t,
                    "open": round(open_v, 2),
                    "high": round(high_v, 2),
                    "low": round(low_v, 2),
                    "close": round(close_v, 2),
                }
            )
        except Exception:
            continue

    # Lightweight Charts expects ascending time order.
    bars.sort(key=lambda b: b["time"])
    return bars[:MAX_HISTORY_BARS]


def build_data(symbols_data):
    """Attach candlestick history to each symbol (rate-limited, error tolerant)."""
    total = len(symbols_data)
    for idx, sym in enumerate(symbols_data, 1):
        ins = sym.get("insCode") or ""
        print(f"  [{idx}/{total}] تاریخچه {sym.get('symbol')} ({ins}) ...")
        try:
            history = fetch_candlestick_history(ins) if ins else []
        except Exception as e:
            print(f"  خطا در تاریخچه {sym.get('symbol')}: {e}")
            history = []
        sym["history"] = history
        if idx < total:
            time.sleep(REQUEST_DELAY_SECONDS)
    return symbols_data


def save_to_json(data, output_file):
    if data is None:
        print("داده‌ای برای ذخیره وجود ندارد.")
        return

    output = {
        "last_updated": now_tehran().strftime("%Y-%m-%d %H:%M:%S"),
        "total_symbols": len(data),
        "symbols": data,
    }

    try:
        with open(output_file, "w", encoding="utf-8") as f:
            json.dump(output, f, ensure_ascii=False, indent=2)
        print(
            f"✅ با موفقیت {len(data)} نماد در فایل {output_file} ذخیره شد."
        )
    except Exception as e:
        print(f"خطا در ذخیره فایل JSON: {e}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("-o", "--output", default="data.json", help="نام فایل خروجی")
    args = parser.parse_args()

    market_data = fetch_market_data()
    if market_data is None:
        print("❌ دریافت داده‌های بازار شکست خورد، فایلی ذخیره نشد.")
        sys.exit(1)
    market_data = build_data(market_data)
    save_to_json(market_data, args.output)
