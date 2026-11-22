#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_data.py

Pulls market data from BrsApi.ir (AllSymbols endpoint) and writes data.json
for the static dashboard.

The API key is read from the BRS_API_KEY environment variable and sent as the
`key` query parameter:

    https://Api.BrsApi.ir/Tsetmc/AllSymbols.php?key=BRS_API_KEY

Only the standard library is used, so CI needs no pip install.

Usage:
    python fetch_data.py [-o data.json] [--bars 150] [--history 0]
                         [--insecure]

The BrsApi AllSymbols endpoint returns the live symbol snapshot (last price,
change %, volume, value, trades) for every traded instrument. Historical
candlestick bars are not available through this single endpoint, so the `h`
(history) array is left empty; the watchlist and current prices still work.
"""

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE_URL = "https://Api.BrsApi.ir/Tsetmc/AllSymbols.php"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "fa-IR,fa;q=0.9,en;q=0.8",
}

TEHRAN_TZ = dt.timezone(dt.timedelta(hours=3, minutes=30))

# The dashboard groups symbols into these categories. BrsApi's AllSymbols
# snapshot does not carry a reliable market/sector flow flag, so every
# instrument is placed under "stocks" (the primary board). This keeps the
# watchlist and prices fully functional.
CATEGORY_KEYS = ("stocks", "funds", "goldFunds", "options", "other")
DEFAULT_CATEGORY = "stocks"


def num(value):
    try:
        return float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def fetch_symbols(api_key, timeout=60):
    """Fetch the live symbol snapshot from BrsApi.ir."""
    params = urllib.parse.urlencode({"key": api_key})
    url = BASE_URL + "?" + params
    request = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = response.read()
    data = json.loads(body.decode("utf-8", "replace"))
    if not isinstance(data, list):
        raise RuntimeError("unexpected BrsApi payload: %r" % type(data).__name__)
    return data


def build(rows):
    buckets = {k: [] for k in CATEGORY_KEYS}
    for r in rows:
        symbol = (r.get("l18") or "").strip()
        if not symbol:
            continue
        name = (r.get("l30") or "").strip()
        last = num(r.get("pc")) or 0.0
        close = num(r.get("pl")) or last
        prev = num(r.get("py"))
        change = num(r.get("pcp"))
        if change is None and prev and last:
            change = round((last - prev) / prev * 100.0, 2)
        volume = num(r.get("tvol")) or 0.0
        value = num(r.get("tval")) or 0.0
        trades = num(r.get("tno")) or 0.0
        buckets[DEFAULT_CATEGORY].append(
            {
                "s": symbol,
                "n": name,
                "p": round(last, 2),
                "c": round(close, 2),
                "ch": change,
                "v": int(volume),
                "val": int(value),
                "t": int(trades),
                "i": (r.get("isin") or "").strip(),
                "k": str(r.get("id") or "").strip(),
                "h": [],
            }
        )

    for key, items in buckets.items():
        items.sort(key=lambda x: x["val"], reverse=True)
    return buckets


def main(argv=None):
    parser = argparse.ArgumentParser(description="Write BrsApi.ir market data to data.json.")
    parser.add_argument("-o", "--out", default="data.json", help="output file (default data.json)")
    parser.add_argument("--bars", type=int, default=150, help="kept for CLI compatibility (no history endpoint)")
    parser.add_argument(
        "--history",
        type=int,
        default=0,
        metavar="N",
        help="kept for CLI compatibility (BrsApi snapshot has no history endpoint)",
    )
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="skip TLS verification (only for networks with a TLS-inspecting proxy)",
    )
    parser.add_argument(
        "--no-history",
        action="store_true",
        help="accepted for CLI compatibility (history is always empty with this endpoint)",
    )
    args = parser.parse_args(argv)

    api_key = os.environ.get("BRS_API_KEY")
    if not api_key:
        sys.stderr.write("error: BRS_API_KEY environment variable is not set\n")
        return 2

    started = dt.datetime.now(TEHRAN_TZ)
    try:
        rows = fetch_symbols(api_key)
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("error: BrsApi fetch failed: %s\n" % exc)
        return 1
    if not rows:
        sys.stderr.write("error: BrsApi returned an empty symbol list\n")
        return 1

    buckets = build(rows)

    total_value = sum(item["val"] for items in buckets.values() for item in items)
    payload = {
        "updated": dt.datetime.now(TEHRAN_TZ).isoformat(timespec="seconds"),
        "source": "BrsApi.ir Tsetmc AllSymbols (api.brsapi.ir)",
        "counts": {k: len(v) for k, v in buckets.items()},
        "totalValue": total_value,
        "history": {"bars": max(20, min(600, args.bars)), "symbols": 0},
        "categories": buckets,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    print(
        "Wrote %s: %s | totalValue=%d"
        % (
            args.out,
            ", ".join("%s=%d" % (k, len(v)) for k, v in buckets.items()),
            total_value,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
