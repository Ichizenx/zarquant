#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_crypto.py

Pulls the top 250 cryptocurrencies by market cap from CoinGecko. Genuine
30-day OHLC history is fetched only for the top N coins to stay within free-tier
rate limits; all market listings are retained even when history is unavailable. and writes crypto_data.json in the same
schema Zarquant's frontend expects for data.json:

    {
      "updated": "...",
      "source": "CoinGecko (api.coingecko.com)",
      "counts": {"crypto": 250},
      "categories": {
        "crypto": [
          {
            "s": "BTC",            # symbol
            "n": "Bitcoin",        # name
            "p": 61234.5,          # last price (usd)
            "c": 61234.5,          # close
            "ch": 2.4,             # 24h change %
            "v": 28_000_000_000,   # 24h volume (usd)
            "val": 1_200_000_000_000,  # market cap (usd)
            "t": 0,                # trades (not provided by CoinGecko)
            "i": "bitcoin",        # coin id
            "k": "bitcoin",        # history key (coin id)
            "h": [                 # 90-day daily OHLC history
              {"t": "2026-09-01", "o": 60000, "h": 61000, "l": 59000, "c": 60500, "v": 0},
              ...
            ]
          }
        ]
      }
    }

Only the standard library is used, so CI needs no pip install.

The CoinGecko Demo API key is read from the COINGECKO_API_KEY environment
variable and sent as the `x_cg_demo_api_key` query parameter:

    https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&x_cg_demo_api_key=...

Endpoints used:
  * https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&x_cg_demo_api_key=KEY
  * https://api.coingecko.com/api/v3/coins/{id}/ohlc?vs_currency=usd&days=30&x_cg_demo_api_key=KEY

Usage:
    python fetch_crypto.py [-o crypto_data.json]

Market data for up to 250 coins is fetched in one markets request. OHLC history
is fetched only for the top 20 coins by default. Without a key, OHLC requests
may still be rate-limited; a failed history request never removes a coin from
the market list.
"""

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.request

TEHRAN_TZ = dt.timezone(dt.timedelta(hours=3, minutes=30))

API_KEY = os.environ.get("COINGECKO_API_KEY", "").strip()

BASE_URL = "https://api.coingecko.com/api/v3"


def api_params():
    """Return the `x_cg_demo_api_key` query fragment when a key is configured."""
    return "&x_cg_demo_api_key=" + API_KEY if API_KEY else ""


def markets_url():
    return (
        BASE_URL
        + "/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1"
        + api_params()
    )


def ohlc_url(coin_id):
    return (
        BASE_URL
        + "/coins/"
        + coin_id
        + "/ohlc?vs_currency=usd&days=30"
        + api_params()
    )


HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/json",
}


def get(url, timeout=30):
    """GET JSON from url, returning the parsed object."""
    request = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = response.read()
    return json.loads(body.decode("utf-8", "replace"))


def get_with_retry(url, timeout=30, retries=4):
    """GET JSON from url, retrying with backoff on 429 / transient errors."""
    last_exc = None
    for attempt in range(retries):
        try:
            return get(url, timeout=timeout)
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            msg = str(exc)
            retryable = "429" in msg or "500" in msg or "502" in msg or "503" in msg
            if attempt < retries - 1 and retryable:
                # Back off: 5s, 15s, 30s ... to respect CoinGecko's free-tier limit.
                time.sleep(5 * (attempt + 1) ** 2)
                continue
            raise
    raise last_exc


def build_history(ohlc):
    """Aggregate genuine intraday OHLC observations into daily candles.

    CoinGecko Demo OHLC responses for a 30-day window are intraday bars.
    We combine bars by Tehran calendar date without inventing prices or volume.
    """
    by_day = {}
    for row in ohlc:
        if not isinstance(row, list) or len(row) < 5:
            continue
        try:
            day = dt.datetime.fromtimestamp(row[0] / 1000.0, tz=TEHRAN_TZ).date().isoformat()
            o, h, low, c = (float(row[i]) for i in range(1, 5))
        except (TypeError, ValueError, OverflowError, OSError):
            continue
        if not all(value > 0 for value in (o, h, low, c)):
            continue
        bar = by_day.get(day)
        if bar is None:
            by_day[day] = {"t": day, "o": o, "h": h, "l": low, "c": c, "v": 0}
        else:
            bar["h"] = max(bar["h"], h)
            bar["l"] = min(bar["l"], low)
            bar["c"] = c
    return [by_day[key] for key in sorted(by_day)]

def fetch_top_coins():
    data = get(markets_url())
    if not isinstance(data, list):
        raise RuntimeError("unexpected CoinGecko markets payload: %r" % type(data).__name__)
    return data


def save_payload(path, items):
    """Atomically save the current market list and any history fetched so far."""
    payload = {
        "updated": dt.datetime.now(TEHRAN_TZ).isoformat(timespec="seconds"),
        "source": "CoinGecko (api.coingecko.com)",
        "counts": {"crypto": len(items)},
        "categories": {"crypto": items},
    }
    temp_path = path + ".tmp"
    with open(temp_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(temp_path, path)
    return payload


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Write CoinGecko top-250 crypto market data to crypto_data.json."
    )
    parser.add_argument(
        "-o", "--out", default="crypto_data.json", help="output file (default crypto_data.json)"
    )
    parser.add_argument(
        "--history-limit",
        type=int,
        default=5,
        help="number of top-ranked coins to fetch OHLC history for (default 5)",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.0,
        help="seconds to sleep between per-coin OHLC requests (default 0)",
    )
    args = parser.parse_args(argv)

    if not API_KEY:
        sys.stderr.write(
            "warning: COINGECKO_API_KEY is not set; using the unauthenticated "
            "CoinGecko tier which is more rate-limit prone.\\n"
        )

    try:
        coins = fetch_top_coins()
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("error: CoinGecko markets fetch failed: %s\\n" % exc)
        return 1
    if not coins:
        sys.stderr.write("error: CoinGecko returned an empty coin list\\n")
        return 1

    # Build and persist the complete market list BEFORE making any OHLC calls.
    # A timeout/rate limit during chart history can therefore never erase listings.
    crypto_items = []
    for rank, coin in enumerate(coins, start=1):
        coin_id = coin.get("id")
        symbol = (coin.get("symbol") or "").upper()
        name = coin.get("name") or symbol
        price = coin.get("current_price") or 0.0
        change = coin.get("price_change_percentage_24h")
        change = 0.0 if change is None else float(change)
        volume = coin.get("total_volume") or 0.0
        market_cap = coin.get("market_cap") or 0.0
        crypto_items.append(
            {
                "s": symbol,
                "n": name,
                "p": round(float(price), 4),
                "c": round(float(price), 4),
                "ch": round(change, 2),
                "v": int(volume),
                "val": int(market_cap),
                "t": 0,
                "i": coin_id or "",
                "k": coin_id or "",
                "h": [],
            }
        )

    crypto_items.sort(key=lambda item: item["val"], reverse=True)
    payload = save_payload(args.out, crypto_items)
    print(
        "Saved market listings first: crypto=%d at %s"
        % (len(crypto_items), payload["updated"]),
        flush=True,
    )

    # Chart history is optional and is saved after every successful coin.
    history_limit = max(0, min(args.history_limit, len(crypto_items)))
    for rank, item in enumerate(crypto_items[:history_limit], start=1):
        coin_id = item.get("i")
        if not coin_id:
            continue
        try:
            item["h"] = build_history(get_with_retry(ohlc_url(coin_id)))
            payload = save_payload(args.out, crypto_items)
            print(
                "  history %d/%d %s candles=%d (saved)"
                % (rank, history_limit, item["s"], len(item["h"])),
                flush=True,
            )
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(
                "warning: OHLC fetch failed for %s (%s): %s\\n" % (item["s"], coin_id, exc)
            )
        if args.delay > 0 and rank < history_limit:
            time.sleep(args.delay)

    print(
        "Wrote %s: crypto=%d at %s"
        % (args.out, len(crypto_items), payload["updated"]),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
