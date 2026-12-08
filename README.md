# Zarquant · زارکوانت

Static market dashboard for the Tehran Stock Exchange (TSETMC): a TradingView-style
dark interface with a **TradingView Lightweight Charts** candlestick chart in the
centre and the watchlist on the right. No backend, no bundler — plain HTML, CSS and
JavaScript served by GitHub Pages.

- **Live site:** https://ichizenx.github.io/zarquant/ (public, no password)
- **Chart engine:** TradingView Lightweight Charts (via CDN) + lightweight-charts-drawing
  plugin (trend line, Fibonacci, horizontal/vertical lines, …)
- **Iran market data:** `data.json` is refreshed by GitHub Actions from the broad
  TSETMC `ClosingPrice/GetMarketWatch` feed. It separates Tehran Stock Exchange,
  Farabourse, base market, gold funds, fixed-income funds, other funds, call/put
  options, debt, rights, futures, commodities, energy and other instruments.
  The feed's instrument type code (`yVal`) and market flow are used for classification;
  names alone are not treated as a reliable instrument taxonomy.
- **Iran chart history:** `fetch_data.py` deliberately does not create synthetic candles.
  It stores instrument codes and live market snapshots; `script.js` loads genuine daily
  TSETMC history on demand when a symbol is selected. If the public feed is blocked or
  unavailable on a GitHub runner, the Action warns and preserves the last data file.
- **Crypto data:** `crypto_data.json` contains up to 250 assets ranked by market cap
  from CoinGecko. `fetch_crypto.py` retrieves market snapshots and 30-day OHLC data,
  aggregating intraday bars into genuine daily candles. The optional
  `COINGECKO_API_KEY` secret improves rate-limit headroom..

## Layout

```
top bar   brand · daily/weekly/monthly · sync time · refresh
┌───────────────────────────────────────────┬──────────────────┐
│ symbol · price · day change                │ watchlist        │
│ OHLC legend · candles/line/area · tools    │ search           │
│ candlestick chart + volume pane            │ collapsible      │
│ footer stats (last, close, change, …)      │ groups + rows    │
├───────────────────────────────────────────┤                  │
│ market pulse strip (count, value, movers)  │                  │
└───────────────────────────────────────────┴──────────────────┘
```

## Files

| Path | Role |
| --- | --- |
| `index.src.html` | **Plain page template — edit this one.** Served directly by GitHub Pages (public). Loads Lightweight Charts + drawing plugin from CDN. |
| `index.html` | Public page served by GitHub Pages (copy of `index.src.html`, no encryption). |
| `style.css` | Flat dark theme, grid layout, responsive drawer, Lightweight Charts panel styles. |
| `chart.js` | Superseded by Lightweight Charts (no longer referenced by the page). |
| `script.js` | Data loading, watchlist, Lightweight Charts init, timeframe aggregation, drawing toolbar, OHLC panel. |
| `fetch_data.py` | BrsApi → `data.json` (market watch + per-symbol daily OHLC history, standard library only). |
| `data.json` | Generated dataset: market watch + per-symbol candlestick history. |
| `.github/workflows/update.yml` | Daily refresh + commit (public, no StatiCrypt). |
| `PROJECT_NOTES.md` | Architecture, data schema and handover notes. |

## Local preview

```powershell
# from the repository root — fetch() needs HTTP, file:// will not work
python -m http.server 8765 --bind 127.0.0.1
# then open http://127.0.0.1:8765/index.src.html
```

`index.src.html` is the plain template, so it previews without the password gate;
`index.html` is the encrypted copy that GitHub Pages serves.

## Refreshing data

```powershell
python fetch_data.py                         # full TSETMC instrument market watch
```

The TSETMC market-watch endpoint is public but unofficial and may be unavailable from some
networks. `fetch_data.py` exits non-zero on an empty or invalid response so existing data is
not overwritten by an incomplete result.

Because candlestick history is fetched per symbol, the run takes longer than the old
market-watch-only scrape; the workflow allows up to 60 minutes. BrsApi rate limits are
handled per-symbol (failed symbols are skipped, history stored as empty).

Instrument classes are derived from the TSETMC `yVal` instrument type and `flow` market code.
