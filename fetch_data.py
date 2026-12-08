#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fetch the complete TSETMC market-watch universe into data.json.

The market-watch feed is the exchange's broad instrument feed. It includes
shares, base-market shares, funds, debt, rights, options, futures and other
listed instruments. Historical candles are deliberately left empty here:
the browser loads genuine per-instrument TSETMC history on demand.
"""
import datetime as dt
import json
import sys
import time
import urllib.error
import urllib.request

URL = (
    "https://cdn.tsetmc.com/api/ClosingPrice/GetMarketWatch"
    "?market=0&industrialGroup=&showTraded=false&withBestLimits=false&hEven=0&RefID=0"
)
TEHRAN = dt.timezone(dt.timedelta(hours=3, minutes=30))
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "fa-IR,fa;q=0.9,en;q=0.8",
    "Referer": "https://www.tsetmc.com/",
}

# TSETMC paper-type codes observed in the market-watch feed.
STOCK_CODES = {300, 303, 313}
BASE_CODES = {309}
RIGHTS_CODES = {400, 403, 404}
BOND_CODES = {306, 301, 706, 208, 206}
OPTION_CODES = {600, 602, 605, 603, 311, 312, 320, 321}
FUTURE_CODES = {263, 304}
FUND_CODES = {305, 380}
COMMODITY_CODES = {308, 701}

CATEGORY_LABELS = {
    "stocks": "بورس تهران",
    "farabourse": "فرابورس",
    "baseMarket": "بازار پایه",
    "goldFunds": "صندوق‌های طلا",
    "fixedIncomeFunds": "صندوق‌های درآمد ثابت",
    "otherFunds": "سایر صندوق‌ها",
    "optionsCall": "اختیار خرید",
    "optionsPut": "اختیار فروش",
    "options": "اختیار معامله (نوع نامشخص)",
    "bonds": "اوراق بدهی",
    "rights": "حق تقدم",
    "futures": "قراردادهای آتی",
    "commodities": "کالا",
    "energy": "بورس انرژی",
    "housing": "تسهیلات مسکن",
    "other": "سایر ابزارها",
}
CATEGORIES = tuple(CATEGORY_LABELS)


def text(value):
    return str(value or "").replace("ي", "ی").replace("ى", "ی").replace("ك", "ک").strip()


def number(value):
    try:
        return float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def int_number(value):
    value = number(value)
    return int(value) if value is not None else 0


def classify(row):
    code = int_number(row.get("yVal"))
    flow = int_number(row.get("flow"))
    symbol = text(row.get("lva"))
    name = text(row.get("lvc"))
    combined = (symbol + " " + name).replace(" ", "").lower()

    if flow == 6:
        return "energy"
    if symbol.startswith(("تسه", "تملی")):
        return "housing"
    if code in OPTION_CODES:
        # TSETMC codes observed in the live feed: 311/320 are call options,
        # while 312/321 are put options. Prefer the instrument type code
        # because the displayed Persian contract names are abbreviated.
        if code in (311, 320):
            return "optionsCall"
        if code in (312, 321):
            return "optionsPut"
        if "اختیارخرید" in combined or "اختیارخ" in combined or "خرید" in combined or "call" in combined:
            return "optionsCall"
        if "اختیارفروش" in combined or "اختیارف" in combined or "فروش" in combined or "put" in combined:
            return "optionsPut"
        return "options"
    if code in FUND_CODES:
        if "طلا" in combined or "طلای" in combined:
            return "goldFunds"
        if any(word in combined for word in ("درآمدثابت", "ثابت", "اوراق", "گنجینه")):
            return "fixedIncomeFunds"
        return "otherFunds"
    if code in RIGHTS_CODES:
        return "rights"
    if code in BOND_CODES:
        return "bonds"
    if code in FUTURE_CODES:
        return "futures"
    if code in COMMODITY_CODES:
        return "commodities"
    if code in BASE_CODES or flow == 4:
        return "baseMarket"
    if code in STOCK_CODES:
        if flow == 2:
            return "farabourse"
        return "stocks" if flow in (0, 1) else "farabourse"
    return "other"


def fetch_market_watch(retries=4):
    last_error = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(URL, headers=HEADERS)
            with urllib.request.urlopen(request, timeout=45) as response:
                payload = json.loads(response.read().decode("utf-8-sig"))
            rows = payload.get("marketwatch") if isinstance(payload, dict) else None
            if not isinstance(rows, list) or not rows:
                raise RuntimeError("TSETMC marketwatch returned no rows or an unexpected schema")
            return rows
        except Exception as exc:
            last_error = exc
            if attempt + 1 < retries:
                time.sleep(2 ** attempt)
    raise RuntimeError("TSETMC market-watch fetch failed: %s" % last_error)


def build(rows):
    buckets = {key: [] for key in CATEGORIES}
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        symbol = text(row.get("lva"))
        ins_code = text(row.get("insCode"))
        if not symbol or not ins_code:
            continue
        identity = (ins_code, symbol)
        if identity in seen:
            continue
        seen.add(identity)

        last = number(row.get("pdv"))
        close = number(row.get("pcl"))
        previous = number(row.get("py"))
        change = ((close - previous) / previous * 100.0) if close is not None and previous else None
        category = classify(row)
        buckets[category].append({
            "s": symbol,
            "n": text(row.get("lvc")),
            "p": last if last is not None else (close or 0),
            "c": close if close is not None else (last or 0),
            "ch": round(change, 2) if change is not None else None,
            "v": int_number(row.get("qtj")),
            "val": int_number(row.get("qtc")),
            "t": int_number(row.get("ztt")),
            "i": "",
            "k": ins_code,
            "h": [],
            "flow": int_number(row.get("flow")),
            "type_code": int_number(row.get("yVal")),
        })

    for items in buckets.values():
        items.sort(key=lambda item: item["val"], reverse=True)
    return buckets


def main():
    try:
        rows = fetch_market_watch()
        buckets = build(rows)
        total = sum(len(items) for items in buckets.values())
        if total < 100:
            raise RuntimeError("Only %d instruments parsed; refusing to overwrite data.json" % total)
        payload = {
            "updated": dt.datetime.now(TEHRAN).isoformat(timespec="seconds"),
            "source": "TSETMC ClosingPrice/GetMarketWatch",
            "total_symbols": total,
            "counts": {key: len(items) for key, items in buckets.items()},
            "category_labels": CATEGORY_LABELS,
            "categories": buckets,
            "history": {"bars": 0, "symbols": 0, "note": "Real history loads on demand from TSETMC"},
        }
        with open("data.json", "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        print("Wrote data.json: total=%d | %s" % (
            total, ", ".join("%s=%d" % (key, len(items)) for key, items in buckets.items())
        ))
        return 0
    except Exception as exc:
        sys.stderr.write("error: %s\n" % exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
