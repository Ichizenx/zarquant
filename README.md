# Zarquant · زارکوانت

Static market dashboard for the Tehran Stock Exchange (TSETMC): a TradingView-style
dark interface with a **TradingView Lightweight Charts** candlestick chart in the
centre and the watchlist on the right. No backend, no bundler — plain HTML, CSS and
JavaScript served by GitHub Pages.

- **Live site:** https://ichizenx.github.io/zarquant/ (public, no password)
- **Chart engine:** TradingView Lightweight Charts (via CDN) + lightweight-charts-drawing
  plugin (trend line, Fibonacci, horizontal/vertical lines, …)
- **Data:** `data.json`, refreshed daily by a scheduled GitHub Action from BrsApi.
  `fetch_data.py` pulls the market watch (`/Market/GetMarketWatch`) **and** the daily
  candlestick history (OHLC, `/Market/GetCandlestick`) per symbol, storing history in
  `data.json` with `YYYY-MM-DD` timestamps (Bearer auth via `BRS_API_KEY`).
  Output schema: `{"last_updated", "total_symbols", "symbols": [{symbol, name, close,
  change, volume, value, real_buy, real_sell, money_flow, is_halted, insCode,
  history: [{time, open, high, low, close}]}]}`.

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
python fetch_data.py -o data.json            # market watch + daily OHLC history
```

The BrsApi endpoint requires a Bearer token. Set `BRS_API_KEY` in your environment
(run locally; the GitHub Action supplies the `BRS_API_KEY` secret automatically).
`fetch_data.py` exits non-zero if the market watch fetch fails, so CI detects failures.

Because candlestick history is fetched per symbol, the run takes longer than the old
market-watch-only scrape; the workflow allows up to 60 minutes. BrsApi rate limits are
handled per-symbol (failed symbols are skipped, history stored as empty).

BrsApi does not provide per-symbol classification, so all symbols land in a single
"بازار" (market) group.
