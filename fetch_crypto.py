#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_crypto.py

Pulls the top 10 cryptocurrencies by market cap from CoinGecko together with
90 days of OHLC history per coin and writes crypto_data.json in the same
schema Zarquant's frontend expects for data.json:

    {
      "updated": "...",
      "source": "CoinGecko (api.coingecko.com)",
      "counts": {"crypto": 10},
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

    https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1&x_cg_demo_api_key=...

Endpoints used:
  * https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1&x_cg_demo_api_key=KEY
  * https://api.coingecko.com/api/v3/coins/{id}/ohlc?vs_currency=usd&days=90&x_cg_demo_api_key=KEY

Usage:
    python fetch_crypto.py [-o crypto_data.json]

With a demo API key the rate limit is higher, so all 11 calls succeed
reliably. Without a key the free tier (~30 calls/minute) may still work but
is rate-limit prone; the script retries with backoff on 429 responses.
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
        + "/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1"
        + api_params()
    )


def ohlc_url(coin_id):
    return (
        BASE_URL
        + "/coins/"
        + coin_id
        + "/ohlc?vs_currency=usd&days=90"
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


def ohlc_url(coin_id):
    return (
        "https://api.coingecko.com/api/v3/coins/"
        + coin_id
        + "/ohlc?vs_currency=usd&days=90"
    )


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
    """Convert CoinGecko OHLC [[ms, o, h, l, c], ...] into Zarquant history.

    Each entry becomes {"t": "YYYY-MM-DD", "o", "h", "l", "c", "v"} where v is
    0 because the free OHLC endpoint does not provide volume.
    """
    bars = []
    for row in ohlc:
        if not isinstance(row, list) or len(row) < 5:
            continue
        ts = row[0]
        try:
            day = dt.datetime.fromtimestamp(ts / 1000.0, tz=TEHRAN_TZ).date()
        except (OverflowError, OSError, ValueError):
            continue
        bars.append(
            {
                "t": day.isoformat(),
                "o": float(row[1]),
                "h": float(row[2]),
                "l": float(row[3]),
                "c": float(row[4]),
                "v": 0,
            }
        )
    # Deduplicate by date (CoinGecko can return intraday points) and sort.
    by_day = {}
    for bar in bars:
        by_day[bar["t"]] = bar
    return [by_day[k] for k in sorted(by_day)]


def fetch_top_coins():
    data = get(markets_url())
    if not isinstance(data, list):
        raise RuntimeError("unexpected CoinGecko markets payload: %r" % type(data).__name__)
    return data


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Write CoinGecko top-10 crypto market data to crypto_data.json."
    )
    parser.add_argument(
        "-o", "--out", default="crypto_data.json", help="output file (default crypto_data.json)"
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=1.2,
        help="seconds to sleep between per-coin OHLC requests (default 1.2)",
    )
    args = parser.parse_args(argv)

    started = dt.datetime.now(TEHRAN_TZ)

    if not API_KEY:
        sys.stderr.write(
            "warning: COINGECKO_API_KEY is not set; using the unauthenticated "
            "CoinGecko tier which is more rate-limit prone.\n"
        )

    try:
        coins = fetch_top_coins()
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("error: CoinGecko markets fetch failed: %s\n" % exc)
        return 1
    if not coins:
        sys.stderr.write("error: CoinGecko returned an empty coin list\n")
        return 1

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

        history = []
        if coin_id:
            try:
                history = get_with_retry(ohlc_url(coin_id))
                history = build_history(history)
            except Exception as exc:  # noqa: BLE001
                sys.stderr.write(
                    "warning: OHLC fetch failed for %s (%s): %s\n" % (symbol, coin_id, exc)
                )
            if args.delay > 0:
                time.sleep(args.delay)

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
                "h": history,
            }
        )
        print(
            "  %2d %-10s %s price=%s history=%d"
            % (rank, symbol, name, price, len(history))
        )

    crypto_items.sort(key=lambda x: x["val"], reverse=True)

    payload = {
        "updated": dt.datetime.now(TEHRAN_TZ).isoformat(timespec="seconds"),
        "source": "CoinGecko (api.coingecko.com)",
        "counts": {"crypto": len(crypto_items)},
        "categories": {"crypto": crypto_items},
    }

    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    print(
        "Wrote %s: crypto=%d at %s"
        % (args.out, len(crypto_items), payload["updated"])
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
