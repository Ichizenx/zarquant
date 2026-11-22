#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_data.py

Pulls TSETMC market watch data from the BrsApi.ir AllSymbols endpoint and
writes data.json for the static dashboard.

Endpoint
    https://Api.BrsApi.ir/Tsetmc/AllSymbols.php?key=KEY&type=KEY

Only the standard library is used, so CI needs no pip install.

Usage:
    python fetch_data.py [-o data.json]

The BrsApi response is parsed and mapped to the data.json structure the
website expects:

    {
      "updated": "...",
      "source": "...",
      "counts": {"stocks": N, "funds": N, "goldFunds": N, "options": N, "other": N},
      "totalValue": ...,
      "categories": {
        "stocks":   [{s, n, p, c, ch, v, val, t, i, k}, ...],
        "funds":    [...],
        "goldFunds":[...],
        "options":  [...],
        "other":    [...]
      }
    }

Each item keeps: s (symbol), n (name), p (last price), c (close), ch (change %),
v (volume), val (traded value), t (trades), i (insID), k (insCode).
"""

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TEHRAN_TZ = dt.timezone(dt.timedelta(hours=3, minutes=30))

# Exact endpoint and credentials the user specified.
API_URL = "https://Api.BrsApi.ir/Tsetmc/AllSymbols.php"
API_KEY = os.environ.get("BRS_API_KEY", "BKvrRFbDdpVfV4NHf2Y8fa48qqWQFhMz")

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "fa-IR,fa;q=0.9,en;q=0.8",
}

CATEGORY_KEYS = ("stocks", "funds", "goldFunds", "options", "other")


def num(value):
    """Parse a number, tolerating commas, Persian digits and missing values."""
    if value is None or value == "":
        return None
    text = str(value).strip().replace(",", "")
    # Map Arabic/Indic digits to ASCII.
    trans = str.maketrans(
        "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669"
        "\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9",
        "01234567890123456789",
    )
    text = text.translate(trans)
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def _first(row, names, default=None):
    """Return the first present value among candidate field names."""
    for name in names:
        if name in row and row[name] not in (None, ""):
            return row[name]
    return default


def _classify(row):
    """Classify a symbol into one of the dashboard buckets.

    BrsApi does not always supply reliable flow/sector fields, so most symbols
    land in stocks. When the response carries an explicit category/group field,
    honour it. Option contracts on TSETMC carry a trailing digit in the symbol
    (e.g. "سپا ه 11"), and gold funds carry "طلا" in the name.
    """
    group = str(_first(row, ("cs", "category", "group", "market", "sector", "type"), "") or "").strip()
    name = str(_first(row, ("l30", "name", "symbolName", "lvc"), "") or "")
    symbol = str(_first(row, ("l18", "symbol", "ticker", "s", "lva", "insCode"), "") or "")

    if "اختيار" in name or "option" in group.lower():
        return "options"
    if symbol and symbol[-1].isdigit():
        return "options"
    if "طلا" in name or "gold" in group.lower():
        return "goldFunds"
    if "صندوق" in name or "fund" in group.lower() or "etf" in group.lower():
        return "funds"
    return "stocks"


def fetch_rows(client):
    """Fetch and return the raw list of symbol rows from BrsApi."""
    url = API_URL + "?key=" + API_KEY
    payload = client.get_json(url)

    # Normalise possible envelope shapes.
    if isinstance(payload, dict):
        for key in ("data", "symbols", "rows", "items", "result", "list"):
            if isinstance(payload.get(key), list):
                return payload[key]
        # If the dict itself holds symbol-like fields it might be a single row.
        if "symbol" in payload or "name" in payload:
            return [payload]
        return []
    if isinstance(payload, list):
        return payload
    return []


def build(rows):
    """Map raw BrsApi rows into the website's data.json structure."""
    buckets = {k: [] for k in CATEGORY_KEYS}
    for r in rows:
        symbol = str(_first(r, ("l18", "symbol", "ticker", "s", "lva", "insCode"), "") or "").strip()
        if not symbol:
            continue
        name = str(_first(r, ("l30", "name", "companyName", "symbolName", "n", "lvc"), "") or "").strip()

        last = num(_first(r, ("pc", "price", "last", "p", "pdr", "pclosing", "pdv")))
        close = num(_first(r, ("pc", "close", "c", "pcl", "pclosing")))
        if close is None:
            close = last
        prev = num(_first(r, ("py", "yesterday", "pdy", "previous")))
        # plp is already a change-percent from BrsApi; fall back to computed change.
        change = _first(r, ("plp", "ch", "change"))
        if change is None:
            change = round((last - prev) / prev * 100.0, 2) if (prev and last is not None) else None
        else:
            change = num(change)
        volume = num(_first(r, ("tvol", "volume", "v", "qtj", "qTotTran5J"))) or 0.0
        value = num(_first(r, ("tval", "value", "val", "qtc"))) or 0.0
        trades = num(_first(r, ("tno", "trades", "t", "ztt"))) or 0.0

        bucket = _classify(r)
        buckets[bucket].append(
            {
                "s": symbol,
                "n": name,
                "p": round(last, 2) if last is not None else 0.0,
                "c": round(close, 2) if close is not None else 0.0,
                "ch": change,
                "v": int(volume),
                "val": int(value),
                "t": int(trades),
                "i": str(_first(r, ("id", "insID", "i"), "") or "").strip(),
                "k": str(_first(r, ("isin", "insCode", "k", "ins_code"), "") or "").strip(),
            }
        )

    for key, items in buckets.items():
        items.sort(key=lambda x: x["val"], reverse=True)
    return buckets


class HttpClient(object):
    """Small urllib wrapper with retries, gzip handling and a hard timeout."""

    def __init__(self, insecure=False):
        handlers = []
        if insecure:
            import ssl

            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            handlers.append(urllib.request.HTTPSHandler(context=context))
        self.opener = urllib.request.build_opener(*handlers)

    def _open(self, url, timeout):
        request = urllib.request.Request(url, headers=HEADERS)
        with self.opener.open(request, timeout=timeout) as response:
            body = response.read()
        if body[:2] == b"\x1f\x8b":
            import gzip

            body = gzip.decompress(body)
        return body

    def get_json(self, url, attempts=3, pause=2.0, budget=90.0, timeout=30):
        import time

        started = time.monotonic()
        last_error = None
        for i in range(attempts):
            if time.monotonic() - started > budget:
                break
            try:
                return json.loads(self._open(url, timeout).decode("utf-8", "replace"))
            except Exception as exc:  # noqa: BLE001 - retried below
                last_error = exc
                if i + 1 < attempts:
                    time.sleep(pause * (i + 1))
        raise RuntimeError(str(last_error))


def main(argv=None):
    parser = argparse.ArgumentParser(description="Write BrsApi TSETMC data to data.json.")
    parser.add_argument("-o", "--out", default="data.json", help="output file (default data.json)")
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="skip TLS verification (only for networks with a TLS-inspecting proxy)",
    )
    args = parser.parse_args(argv)

    import time

    report_started = time.monotonic()
    client = HttpClient(insecure=args.insecure)

    try:
        rows = fetch_rows(client)
    except Exception as exc:
        print("BrsApi request failed: %s" % exc, file=sys.stderr)
        return 1

    if not rows:
        print("BrsApi returned an empty symbol list", file=sys.stderr)
        return 1

    buckets = build(rows)

    total_value = sum(item["val"] for items in buckets.values() for item in items)
    payload = {
        "updated": dt.datetime.now(TEHRAN_TZ).isoformat(timespec="seconds"),
        "source": "BrsApi.ir Tsetmc AllSymbols (Api.BrsApi.ir)",
        "counts": {k: len(v) for k, v in buckets.items()},
        "totalValue": total_value,
        "history": {"bars": 0, "symbols": 0},
        "categories": buckets,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    print(
        "Wrote %s in %.1fs via BrsApi.ir: %s"
        % (
            args.out,
            time.monotonic() - report_started,
            ", ".join("%s=%d" % (k, len(v)) for k, v in buckets.items()),
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
