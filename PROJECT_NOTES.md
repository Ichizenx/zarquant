# PROJECT_NOTES.md — Zarquant handover

_Last updated: 2026-11-14_

Handover notes for a new AI assistant (or developer) taking over the Zarquant project.
Read this before changing anything; it explains the pipeline, the files, the deployment and
the known constraints.

**خلاصه فارسی:** «زارکوانت» یک داشبورد استاتیک برای بازار سرمایه ایران (TSETMC) با ظاهر
تاریک و تختِ سبک تریدینگ‌ویو است: نمودار شمعی روان در مرکز و واچ‌لیست در سمت راست. اسکریپت
پایتون داده‌ها را از API رسمی TSETMC می‌گیرد و در `data.json` می‌نویسد؛ فرانت‌اند همان فایل را
می‌خواند و کندل‌های روزانه را یا از داده‌های همراهِ فایل و یا به‌صورت درخواستی از CDN می‌گیرد.
میزبانی روی GitHub Pages است و صفحه با StatiCrypt رمزدار می‌شود (رمز پیش‌فرض: `e19m_1iLL`).

---

## 1. Project overview

| Item | Value |
| --- | --- |
| Product name | **Zarquant** / زارکوانت |
| Purpose | Static market dashboard for the Tehran Stock Exchange (TSETMC) with a TradingView-style chart + watchlist |
| Live site | https://ichizenx.github.io/zarquant/ |
| Repository | local clone of `https://github.com/esmaillbeya/bayat.git` (GitHub redirects it to the renamed `Ichizenx/zarquant`, default branch `main`) |
| Stack | Python 3 standard library (scraper), vanilla HTML/CSS/JS (frontend), GitHub Pages + GitHub Actions |
| Build step | GitHub Actions only: `fetch_data.py` → `data.json`, then StatiCrypt → `index.html` |
| Data source | BrsApi (`https://api.brsapi.ir/Market/GetMarketWatch`, Bearer auth) for market watch;
  TSETMC CDN only for on-demand per-symbol history in the browser |
| Language / direction | Persian (fa), RTL, dark theme, flat design (no gradients, no 3D) |
| Site password | `e19m_1iLL` (public fallback in the workflow; a `STATICRYPT_PASSWORD` secret overrides it) |

The dashboard opens on the most liquid stock and shows five instrument groups —
**Stocks (سهام)**, **Funds (صندوق‌ها)**, **Gold Funds (صندوق‌های طلا)**, **Options (اختیار معامله)**
and **Other (سایر اوراق)** — in a collapsible right-hand watchlist.

---

## 2. Architecture

```
TSETMC JSON APIs
   ├─ /api/ClosingPrice/GetMarketWatch              → every instrument, intraday snapshot
   └─ /api/ClosingPrice/GetClosingPriceDailyList    → daily OHLCV per insCode (CORS: *)
                    │
                    ▼
fetch_data.py ──► data.json (market watch + back-adjusted seed candles)
                    │
                    ▼
GitHub Pages serves the repo root
                    │
                    ▼
index.src.html ──(StatiCrypt in CI)──► index.html (password gate)
   + style.css + chart.js + script.js
                    │
                    ▼
browser: fetch("data.json") → render watchlist/pulse → chart paints seeds,
         and fetches history for any other symbol straight from TSETMC
```

No backend, no database, no bundler, no npm runtime dependency. Everything is static files
in the repository root.

### 2.1 The scraper (`fetch_data.py`)

Standard library only (`urllib`, `json`) — CI needs no `pip install`.

* **Market watch:** `GET https://api.brsapi.ir/Market/GetMarketWatch` with
  `Authorization: Bearer <API_KEY>` header. The API key is read from the
  `BRS_API_KEY` environment variable, with a hardcoded fallback placeholder
  for local manual testing.
* **No history seeds:** BrsApi does not provide historical daily candles,
  insCodes, or per-symbol classification, so `data.json` contains current
  market watch data only. The chart shows no seeded history; on-demand
  TSETMC history fetch is unavailable because `insCode` (`k`) is not part of
  the BrsApi response.
* **No geo-blocking workaround needed:** BrsApi is the data source instead of
  TSETMC CDN, so proxy discovery and transport selection are not required.
* **No classification:** all symbols land in a single "بازار" (market) group.
  The old group-based classification (options, funds, gold funds, other) is
  not applicable because BrsApi does not supply flow/sector codes.
capital increase appears as a cliff (e.g. فولاد drops −26 % on 2026-08-01). Every row carries
`priceYesterday`, the previous close restated in today's price basis; `build_bars()` walks the
rows newest→oldest and multiplies an accumulated factor (`priceYesterday / real previous close`)
into older OHLC values (and divides volume by it). The newest price is untouched, so the series
is continuous and matches today's quotes.

### 2.2 `data.json` schema

```json
{
  "last_updated": "2026-11-23 12:13:58",
  "total_symbols": 807,
  "symbols": [
    {
      "symbol": "فولاد",
      "close": 5120.0,
      "volume": 2793124491.0,
      "value": 14296998264730.0,
      "real_buy": 100.0,
      "real_sell": 50.0,
      "money_flow": 51200.0,
      "is_halted": false
    },
    ...
  ]
}
```

| Key | Meaning |
| --- | --- |
| `last_updated` | Tehran timestamp (YYYY-MM-DD HH:MM:SS) |
| `total_symbols` | Number of symbols in the list |
| `symbols[].symbol` | Symbol (نماد) |
| `symbols[].close` | Closing price, rials |
| `symbols[].volume` | Volume, shares |
| `symbols[].value` | Traded value, rials |
| `symbols[].real_buy` | Real (individual) buy volume |
| `symbols[].real_sell` | Real (individual) sell volume |
| `symbols[].money_flow` | `(real_buy − real_sell) × close` |
| `symbols[].is_halted` | `true` when volume is 0 (symbol halted) |

> The old categorized schema (`categories`, `s/n/p/c/ch/v/val/t/i/k`, `totalValue`,
> `counts`, `history`) is no longer produced. `script.js` normalizes the flat
> `symbols[]` list at load time into compatibility fields (`s`, `c`, `p`, `v`,
> `val`, `ch`, `n`, `t`, `i`, `h`) so existing rendering code continues to work.
> Fields unavailable from BrsApi (`n`, `ch`, `t`, `i`, `k`, `h`) are set to
> defaults (`""`, `0`, `0`, `""`, `undefined`, `[]`).

> Any change to these keys must be mirrored in `script.js` (`rowHtml`, `renderDetail`,
> `barsFromCompact`, `barsFromApi`, `renderPulse`).

### 2.3 The frontend

**`index.src.html`** — the plain template (edit this). Top bar (brand, daily/weekly/monthly,
sync time, refresh), chart panel (title, quote, OHLC legend, mode/tools toolbar, canvas,
footer stats), market pulse strip, watchlist aside, mobile drawer + scrim.

**`style.css`** — one file, one design system. Tokens live in `:root`:
`--bg #131722`, `--panel #1e222d`, `--panel-2 #181c27`, `--hover #2a2e39`, `--line #2a2e39`,
`--text #d1d4dc`, `--muted #787b86`, `--green #089981`, `--red #f23645`, `--blue #2962ff`.
Flat by rule: 1 px hairlines, solid fills, no gradients, no drop shadows (only the mobile
drawer has one). Layout is a CSS grid with areas `"topbar topbar" / "watchlist stage"`; the
watchlist is the first column, which puts it on the **right** in RTL.

**`chart.js`** — dependency-free canvas renderer (`window.ZChart.mount(canvas, { onHover, onLeave })`).

| Method | Effect |
| --- | --- |
| `setSeries(bars, {animate})` | New candles (`{t: Date, o,h,l,c,v}` ascending); triggers the draw-in animation |
| `setMode("candles" \| "line" \| "area")` | Chart type, flat colours only |
| `setWatermark(text)` | Faint symbol watermark in the middle of the plot |
| `setLivePrice(price)` | Blue dashed "current price" line when the live quote differs from the last daily close |
| `resetView(animate)` | Back to the default zoom |
| `resize()` / `destroy()` | Manual layout sync / teardown |

Rendering details worth knowing:

* Price scale on the right, time scale at the bottom, volume in the lower ~22 % of the plot.
* Zoom, pan and price-range changes are **damped** (lerped toward a target every frame), which
  is what makes wheel/drag feel smooth instead of jumpy; the entrance reveal is a left→right
  clip eased with `easeOutCubic` (skipped under `prefers-reduced-motion`).
* Crosshair with dashed axes, price badge and Persian date badge; the OHLC legend in
  `script.js` follows the hovered candle.
* Canvas is absolutely positioned inside `.chart-canvas` and sized from a `ResizeObserver`
  (`devicePixelRatio` capped at 2.5). Never set its CSS height from JS or the grid row grows.

**`script.js`** — one IIFE:

* `load()` fetches `data.json?v=<ts>` with `cache: "no-store"`.
* `selectRow(cat, index)` paints the seeded `h` candles immediately, then calls `loadHistory()`
  and repaints when the fuller series arrives (guarded by a sequence token).
* `loadHistory(item)` → `GetClosingPriceDailyList/{k}/300`, back-adjusted in `barsFromApi`,
  cached in memory and `sessionStorage` (`zq:h:<insCode>`), 9 s abort timeout. Because
  `cdn.tsetmc.com` answers `Access-Control-Allow-Origin: *`, this works for **every** symbol,
  not just the seeded ones. On failure the chart shows the "no history" state and the stats
  stay valid.
* `aggregate(bars, tf)` rolls daily candles into weekly (Monday-based) or monthly buckets.
* `renderWatchlist()` — collapsible groups (`state.collapsed`), search filter (`state.query`,
  debounced 110 ms), pagination at 80 rows (`state.limits`), `نمایش بیشتر` button.
* `renderPulse()` — instrument count, total traded value (همت), best gainer, highest turnover.
* `renderDetail()` — chart header + footer stats, including the date of the last candle
  (`statLastBar`) so the gap between the live quote and the daily series is explicit.
* Mobile drawer (`is-open` classes + scrim), fullscreen via the Fullscreen API.
* `window.Zarquant = { state, chart, select, reload }` is a deliberate debug handle.

---

## 3. File structure

| Path | Role |
| --- | --- |
| `index.src.html` | **Plain** page template — the only markup file you edit |
| `index.html` | Encrypted build artifact generated by StatiCrypt (never edit by hand) |
| `style.css` | Flat dark theme + responsive layout |
| `chart.js` | Canvas candlestick engine |
| `script.js` | Data loading, watchlist, search, selection, history cache |
| `data.json` | Generated dataset (~480 KB): market watch + seed history |
| `fetch_data.py` | Scraper: TSETMC → classified `data.json` |
| `.staticrypt.json` | StatiCrypt salt config — keeps local and CI ciphertext deterministic |
| `.github/workflows/update.yml` | Scheduled refresh, encryption, commit |
| `PROJECT_NOTES.md` | This document |
| `README.md` | Short public description |

---

## 4. Deployment

**GitHub Pages** — branch `main`, folder `/`, no build step. Every push triggers
`pages-build-deployment`; the site updates in ~30–90 s.
URLs: site → `https://ichizenx.github.io/zarquant/`, data → `…/data.json`.

**GitHub Actions — `.github/workflows/update.yml`**

* Triggers: `schedule` cron `"30 14 * * *"` (14:30 UTC = **18:00 Tehran**) and
  `workflow_dispatch`.
* Permissions `contents: write`; concurrency group `update-market-data`; `timeout-minutes: 30`.
* Steps: checkout → Python 3.11 → `timeout 900 python fetch_data.py -o data.json` → Node 20
  → `npm install -g staticrypt@3` → encrypt → commit `data.json` + `index.html` → fail the
  job if the fetch step failed (encryption still runs).
* Secrets: required `BRS_API_KEY` (Bearer token for api.brsapi.ir) and optional
  `STATICRYPT_PASSWORD` (overrides the built-in password).
* Typical duration: ~1–2 min (market watch ~10 s, encryption ~20 s). No proxy discovery and
  no history seeds, so runs are fast and deterministic.

### 4.1 Password protection (StatiCrypt)

1. CI copies `index.src.html` to `index.html`.
2. `staticrypt index.html -p "$STATICRYPT_PASSWORD" -d .staticrypt-build` produces the
   self-contained encrypted page (crypto bundle inlined).
3. The result replaces `index.html`, is sanity-checked (`grep -qi staticrypt`, and the plain
   watchlist marker must be gone) and committed, so Pages always serves the locked version.
4. **Edit `index.src.html`, never the generated `index.html`** — the next CI run overwrites it.

The password used when the secret is absent is `e19m_1iLL`, set in the workflow as
`${{ secrets.STATICRYPT_PASSWORD || 'e19m_1iLL' }}`. It is a **public** password by design:
client-side encryption only keeps casual visitors out. `.staticrypt.json` (the salt) is
committed so repeated encryptions are byte-stable and CI does not produce a commit every run.

Local encryption, for a manual build:

```powershell
npm install -g staticrypt@3
copy index.src.html index.html
staticrypt index.html -p "e19m_1iLL" -d .staticrypt-build --short --remember 30 `
  --template-title "Zarquant | زارکوانت" `
  --template-instructions "برای دیدن داشبورد، رمز عبور را وارد کنید." `
  --template-button "ورود" --template-placeholder "رمز عبور" `
  --template-remember "مرا به خاطر بسپار" --template-error "رمز عبور نادرست است." `
  --template-color-primary "#089981" --template-color-secondary "#131722"
copy .staticrypt-build\index.html index.html
```

Limitations to remember:

* StatiCrypt encrypts the HTML shell only. `style.css`, `chart.js`, `script.js` and — most
  importantly — `data.json` stay publicly readable. The password hides the interface, not the data.
* Anyone with repository write access can push a plain `index.html` and bypass the lock.
* Round-trip check (proves the ciphertext is valid): `staticrypt index.html --decrypt -p … `
  must reproduce `index.src.html` byte for byte.

### 4.2 Data source — BrsApi (no geo-blocking workaround needed)

The scraper calls `https://api.brsapi.ir/Market/GetMarketWatch` with a Bearer token
(`BRS_API_KEY`). BrsApi is reachable from GitHub-hosted runners, so no proxy discovery,
no transport selection, and no geo-blocking workarounds are required. The script uses only
the standard library (`urllib`, `json`), so CI needs no `pip install`.

BrsApi does not provide historical daily candles, `insCode`s, or per-symbol classification,
so `data.json` contains current market watch data only. The chart shows no seeded history;
on-demand TSETMC history fetch is unavailable because `insCode` (`k`) is not part of the
BrsApi response. All symbols land in a single "بازار" (market) group.

Verify a run with: `gh run list --repo Ichizenx/zarquant` and check that the bot commit moved
`data.json`'s `last_updated` timestamp forward.

---

## 5. Instructions for the next AI assistant

### 5.1 Preview locally

```powershell
cd <repo>
python -m http.server 8765 --bind 127.0.0.1
# open http://127.0.0.1:8765/index.src.html   (plain template, no password)
```

`file://` will not work: `fetch()` of `data.json` needs HTTP. For a headless visual check
(Chrome here needs broader file permissions because it uses named pipes):

```powershell
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
& $chrome --headless=new --disable-gpu --no-sandbox --hide-scrollbars `
  --user-data-dir="$env:TEMP\zq-prof" --window-size=1440,900 `
  --virtual-time-budget=12000 --screenshot="$PWD\shot.png" `
  "http://127.0.0.1:8765/index.src.html"
```

Use a **fresh** `--user-data-dir` after CSS/JS edits, otherwise the profile cache serves the old
files. `--dump-dom` returns the rendered DOM, which is the quickest way to assert that the
watchlist and stats really rendered (`class="wl-row"`, `id="cSymbol"`, …). Note that headless
`--window-size` is not exactly the CSS viewport (the dump-dom path loses ~95 px of height), so
measure boxes in-page instead of trusting screenshot pixels.

### 5.2 Smoke-test the interactions

The pattern used during development: generate a temporary copy of `index.src.html` with a script
that drives the UI and writes `RESULT {…}` into a `<pre>` (then `--dump-dom` and read it), and
delete the file afterwards. What matters: click a watchlist row, switch `1W`/`1M`, toggle
`line`/`area`, type in the search box, collapse a group, open an options row (exercises the
on-demand TSETMC fetch), wheel-zoom and drag the canvas — with zero entries in
`window.onerror` / `unhandledrejection`.

### 5.3 Publish an update

```powershell
git -C <repo> status
git -C <repo> add -- index.src.html style.css chart.js script.js data.json
# index.html only when you re-encrypted it locally; CI rebuilds it anyway
git -C <repo> commit -m "feat: …"
git -C <repo> push origin main
```

* Remote: `https://github.com/esmaillbeya/bayat.git` (redirects to `Ichizenx/zarquant`).
* Wait ~1 minute, then confirm the Pages URL returns 200.
* **Never** stage `README.md` naively: the repository historically contained `README.md`,
  `readme.md` and `READE.md`, which collide on Windows. That collision was cleaned up
  (single `README.md`); do not reintroduce mixed-case duplicates.

### 5.4 Changing the UI

* Keep the design tokens in `:root` of `style.css`; never hardcode colours in `script.js`.
* Layout contract: `.app` is a grid with areas `"topbar topbar" / "watchlist stage"`; the
  watchlist is the first column (right in RTL). Below 900 px it becomes a fixed drawer.
* Watchlist row grid: `symbol | last | change | change%` — keep `.wl-cols` and `.wl-row`
  column templates in sync.
* Numeric cells use `direction: ltr` with `tabular-nums`; keep them isolated so RTL text and
  Latin digits do not mix badly.
* Do not stack shadows/gradients — the flat look is a product requirement.
* After UI edits: screenshot desktop (1440×900) and narrow (500×950), check the console, and
  confirm the chart still fills its row (no canvas overflow).

### 5.5 Changing the scraper

* Endpoint and parameters live at the top of `fetch_data.py`; parsing in `fetch_market_data()`
  and `save_to_json()`.
* `fetch_data.py` uses only the standard library (`urllib`, `json`) — CI needs no `pip install`.
  The BrsApi key is read from `BRS_API_KEY` with a hardcoded fallback placeholder for local
  manual testing.
* If you add or rename JSON fields, update the matching rendering code in `script.js` **and**
  section 2.2 of this file.
* Keep `data.json` deterministic in structure; the frontend assumes a single `symbols[]` list.
  The old categorized output is no longer produced.
* Fields unavailable from BrsApi (`n`, `ch`, `t`, `i`, `k`, `h`) are normalized to defaults in
  `script.js` at load time.
* Networking lives in `urllib.request` with a 15 s timeout and Bearer auth. There is no proxy
  selection, no transport choice, no gzip handling, and no `--auto-proxy`/`--insecure` flags.

### 5.6 Constraints and gotchas

* The repository is public: no tokens, proxy credentials or private data in commits.
* GitHub Pages has no server logic — anything dynamic lives in `script.js` or in `data.json`.
* The daily list usually starts at today's bar only after the session, so during the session
  the chart's last candle is the previous day while the header shows the live quote. That is
  why the chart draws the blue live-price line and the footer shows `کندل آخر`.
* `sessionStorage` history cache is per tab; it is capped by browser quota, failures are silent.
* Automated refreshes depend on `BRS_API_KEY` being set and api.brsapi.ir being reachable.
  A red run means BrsApi was unreachable that day, not that the pipeline is broken.

---

## 6. Quick checklist for a new session

1. `git status` — confirm you are on `main` and the tree is clean.
2. Read `fetch_data.py`, `chart.js` and `script.js` before touching anything.
3. Serve over HTTP and screenshot before/after any UI change (desktop + narrow).
4. Run a smoke test for clicks, timeframes, chart modes, search and zoom.
5. Commit only the intended paths; push to `main`; verify the Pages URL after ~1 minute.
6. If the daily refresh matters, check the last Actions run: the fetch step must complete and
   the bot commit must move `data.json`'s `last_updated` timestamp forward. Also check
   `BRS_API_KEY` and `STATICRYPT_PASSWORD`.
