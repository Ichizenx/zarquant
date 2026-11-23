#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch_data.py

Pulls market watch data from BrsApi.ir Market/GetMarketWatch endpoint and
writes data.json for the Zarquant dashboard.

Endpoint
    https://api.brsapi.ir/Market/GetMarketWatch

Authentication
    Authorization: Bearer <API_KEY>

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
          "is_halted": False
        },
        ...
      ]
    }

Each symbol keeps: symbol, close, volume, value, real_buy, real_sell,
money_flow and is_halted (halted when volume is 0).
"""

import argparse
import datetime
import json
import os
import urllib.error
import urllib.request

# تنظیم منطقه زمانی تهران (+03:30)
TEHRAN_TZ = datetime.timezone(datetime.timedelta(hours=3, minutes=30))

# خواندن کلید API (از محیط گیت‌هاب یا مقدار پیش‌فرض برای تست)
API_KEY = os.environ.get("BRS_API_KEY", "YOUR_BRSAPI_KEY_HERE")
BASE_URL = "https://api.brsapi.ir/Market/GetMarketWatch"


def fetch_market_data():
    print(f"[{datetime.datetime.now(TEHRAN_TZ)}] شروع دریافت داده از BrsApi...")

    req = urllib.request.Request(BASE_URL)
    req.add_header('Authorization', f'Bearer {API_KEY}')

    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw_data = json.loads(response.read().decode('utf-8'))
            symbols_data = []

            for item in raw_data:
                try:
                    symbol = item.get('symbol', '')
                    if not symbol: continue

                    close_price = float(item.get('close_price', 0) or 0)
                    volume = float(item.get('volume', 0) or 0)
                    value = float(item.get('value', 0) or 0)

                    buy_real_volume = float(item.get('buy_real_volume', 0) or 0)
                    sell_real_volume = float(item.get('sell_real_volume', 0) or 0)
                    real_money_flow = (buy_real_volume - sell_real_volume) * close_price

                    symbol_dict = {
                        "symbol": symbol,
                        "close": close_price,
                        "volume": volume,
                        "value": value,
                        "real_buy": buy_real_volume,
                        "real_sell": sell_real_volume,
                        "money_flow": real_money_flow,
                        "is_halted": False if volume > 0 else True
                    }
                    symbols_data.append(symbol_dict)

                except Exception as e:
                    print(f"خطا در پردازش نماد {item.get('symbol', 'UNKNOWN')}: {e}")
                    continue

            return symbols_data

    except urllib.error.HTTPError as e:
        print(f"خطای HTTP (کلید اشتباه است؟): {e.code} - {e.reason}")
        return None
    except urllib.error.URLError as e:
        print(f"خطای شبکه: {e.reason}")
        return None


def save_to_json(data, output_file):
    if data is None:
        print("داده‌ای برای ذخیره وجود ندارد.")
        return

    output = {
        "last_updated": datetime.datetime.now(TEHRAN_TZ).strftime("%Y-%m-%d %H:%M:%S"),
        "total_symbols": len(data),
        "symbols": data
    }

    try:
        with open(output_file, 'w', encoding='utf-8') as f:
            json.dump(output, f, ensure_ascii=False, indent=2)
        print(f"✅ با موفقیت {len(data)} نماد در فایل {output_file} ذخیره شد.")
    except Exception as e:
        print(f"خطا در ذخیره فایل JSON: {e}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("-o", "--output", default="data.json", help="نام فایل خروجی")
    args = parser.parse_args()

    market_data = fetch_market_data()
    save_to_json(market_data, args.output)
