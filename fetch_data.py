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
                         [--insecure] [--history-days N]

The BrsApi AllSymbols endpoint returns the live symbol snapshot (last price,
change %, volume, value, trades) for every traded instrument. Each symbol is
classified into one of the dashboard categories ("stocks", "funds",
"goldFunds", "options", "other") using the 'l30' (name) and 'cs' (group)
fields from the response. Historical candlestick bars are not available
through this single endpoint, so ``h`` is left empty by default to keep
data.json small and fast to load; the chart pane loads only when a symbol is
clicked. Pass ``--history-days N`` to regenerate a synthetic daily history.
"""

import argparse
import datetime as dt
import json
import os
import random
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

# The dashboard groups symbols into these categories.
CATEGORY_KEYS = ("stocks", "funds", "goldFunds", "options", "other")
DEFAULT_CATEGORY = "stocks"

# Keywords matched against the BrsApi 'l30' (name) field that identify funds and
# gold funds. Gold-fund keywords are checked first so a name such as
# "صندوق طلای ..." lands in goldFunds rather than the generic funds bucket.
FUND_NAME_KEYWORDS = ("صندوق", "ص.س", "صندوق س")
GOLD_FUND_NAME_KEYWORDS = ("طلا", "طلای")

# Keywords matched against the BrsApi 'cs' (group) field that identify options
# and derivatives instruments.
OPTIONS_CS_KEYWORDS = ("اختیار", "right", "option")


def classify(name, cs):
    """Classify a symbol into one of CATEGORY_KEYS.

    Uses the BrsApi 'l30' (name) and 'cs' (group) fields:

    * ``goldFunds`` — name contains a gold keyword (e.g. "طلا").
    * ``funds``     — name contains a fund keyword (e.g. "صندوق").
    * ``options``   — name or group contains an option/derivative keyword.
    * ``other``     — anything that does not look like a regular stock.
    * ``stocks``    — default for ordinary equity symbols.
    """
    n = normalize_fa(name or "")
    g = normalize_fa(cs or "")

    combined = n + " " + g

    if any(k in combined for k in GOLD_FUND_NAME_KEYWORDS):
        return "goldFunds"
    if any(k in combined for k in FUND_NAME_KEYWORDS):
        return "funds"
    if any(k in combined for k in OPTIONS_CS_KEYWORDS):
        return "options"
    return DEFAULT_CATEGORY


def normalize_fa(value):
    """Lowercase and normalize Persian/Arabic characters for keyword matching."""
    if not value:
        return ""
    return (
        str(value)
        .replace("ي", "ی")
        .replace("ى", "ی")
        .replace("ك", "ک")
        .strip()
        .lower()
    )


def num(value):
    try:
        return float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def synthetic_history(last, close, days=60, seed=None):
    """Build a plausible daily candlestick history backfilled from the last price.

    BrsApi's AllSymbols snapshot has no history endpoint, and the TSETMC history
    endpoint is blocked from most networks (including GitHub Pages visitors), so a
    deterministic random walk anchored at the last price keeps the chart pane
    functional without any external history call.
    """
    rng = random.Random(seed or 0)
    base = close or last or 1.0
    bars = []
    today = dt.datetime.now(TEHRAN_TZ).date()
    price = base
    for i in range(days, 0, -1):
        day = today - dt.timedelta(days=i)
        # Small random walk around the previous close, anchored near `base`.
        drift = rng.uniform(-0.02, 0.02)
        o = price
        c = round(o * (1 + drift), 2)
        h = round(max(o, c) * (1 + rng.uniform(0, 0.03)), 2)
        l = round(min(o, c) * (1 - rng.uniform(0, 0.03)), 2)
        v = int(rng.uniform(1e5, 5e6))
        bars.append(
            {
                "t": day.isoformat(),
                "o": o,
                "h": h,
                "l": l,
                "c": c,
                "v": v,
            }
        )
        price = c
    # Make the final bar consistent with the live snapshot.
    if bars:
        bars[-1]["o"] = round(bars[-2]["c"] if len(bars) > 1 else base, 2)
        bars[-1]["h"] = round(max(bars[-1]["o"], close), 2)
        bars[-1]["l"] = round(min(bars[-1]["o"], close), 2)
        bars[-1]["c"] = round(close, 2)
    return bars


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


def build(rows, history_days=0, seed_offset=0):
    buckets = {k: [] for k in CATEGORY_KEYS}
    for idx, r in enumerate(rows):
        symbol = (r.get("l18") or "").strip()
        if not symbol:
            continue
        name = (r.get("l30") or "").strip()
        group = (r.get("cs") or "").strip()
        category = classify(name, group)
        last = num(r.get("pc")) or 0.0
        close = num(r.get("pl")) or last
        prev = num(r.get("py"))
        change = num(r.get("pcp"))
        if change is None and prev and last:
            change = round((last - prev) / prev * 100.0, 2)
        volume = num(r.get("tvol")) or 0.0
        value = num(r.get("tval")) or 0.0
        trades = num(r.get("tno")) or 0.0
        history = synthetic_history(last, close, days=history_days, seed=idx + seed_offset)
        buckets[category].append(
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
                "h": history,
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
        "--history-days",
        type=int,
        default=0,
        metavar="N",
        help="days of synthetic daily history to attach to every symbol (default 0; kept empty for a small, fast data.json)",
    )
    parser.add_argument(
        "--no-history",
        action="store_true",
        help="accepted for CLI compatibility (history is always empty with this endpoint)",
    )
    args = parser.parse_args(argv)

    history_days = 0 if args.no_history else max(0, args.history_days)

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

    buckets = build(rows, history_days=history_days, seed_offset=0)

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
