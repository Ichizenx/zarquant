/* ============================================================================
   Zarquant app — TradingView Lightweight Charts edition.
   - Loads market watch + candlestick history from data.json
   - Renders watchlist, chart (dark theme), drawing toolbar, OHLC panel
   ========================================================================== */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ config */
  var CATEGORIES = [
    { key: "market", label: "بازار" },
  ];
  var GROUP_LABEL = {};
  CATEGORIES.forEach(function (c) { GROUP_LABEL[c.key] = c.label; });
  var PAGE_SIZE = 80;
  var DEFAULT_BARS = 300;

  var nf = new Intl.NumberFormat("en-US");
  var nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var faDate = new Intl.DateTimeFormat("fa-IR", {
    dateStyle: "short", timeStyle: "short", timeZone: "Asia/Tehran",
  });
  var faDay = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short" });

  var state = {
    data: null,
    query: "",
    collapsed: new Set([]),
    limits: {},
    selected: null,
    tf: "1D",
    seq: 0,
    chart: null,
    series: null,
    drawingPane: null,
  };

  function $(sel) { return document.querySelector(sel); }

  var el = {
    app: $("#app"),
    sync: $("#sync"),
    refresh: $("#refresh"),
    wlToggle: $("#wlToggle"),
    wlClose: $("#wlClose"),
    watchlist: $("#watchlist"),
    scrim: $("#scrim"),
    body: $("#wlBody"),
    search: $("#search"),
    count: $("#wlCount"),
    empty: $("#wlEmpty"),
    cSymbol: $("#cSymbol"),
    cGroup: $("#cGroup"),
    cName: $("#cName"),
    cPrice: $("#cPrice"),
    cDelta: $("#cDelta"),
    lgO: $("#lgO"),
    lgH: $("#lgH"),
    lgL: $("#lgL"),
    lgC: $("#lgC"),
    lgChg: $("#lgChg"),
    cStats: $("#cStats"),
    pulse: $("#pulse"),
    chartState: $("#chartState"),
    chartStateTitle: $("#chartStateTitle"),
    chartStateSub: $("#chartStateSub"),
    chartContainer: $("#chartContainer"),
    chartToolbar: $("#chartToolbar"),
    ohclPanel: $("#chartOhclPanel"),
    ohclSymbol: $("#ohclSymbol"),
    ohclTime: $("#ohclTime"),
    ohclO: $("#ohclO"),
    ohclH: $("#ohclH"),
    ohclL: $("#ohclL"),
    ohclC: $("#ohclC"),
    ohclChg: $("#ohclChg"),
    ohclVol: $("#ohclVol"),
    resetView: $("#resetView"),
    expand: $("#expand"),
  };

  /* ------------------------------------------------------------------ utils */
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function normalize(value) {
    return String(value || "")
      .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/\u200c/g, " ")
      .replace(/\s+/g, " ").trim().toLowerCase();
  }

  function changeClass(value) {
    return value > 0 ? "up" : value < 0 ? "down" : "flat";
  }

  function signed(value) {
    return value > 0 ? "+" + nf.format(value) : nf.format(value);
  }

  function signedPct(value) {
    if (value === null || value === undefined) return "—";
    return (value > 0 ? "+" : "") + nf2.format(value) + "%";
  }

  function numOrZero(value) {
    return typeof value === "number" && isFinite(value) ? value : 0;
  }

  function priceText(value) {
    if (!value && value !== 0) return "—";
    return nf.format(Math.round(value));
  }

  function fmtVolume(v) {
    var n = v != null ? v : 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return String(Math.round(n));
  }

  function hemt(rial) { return (rial || 0) / 1e13; }

  /* ------------------------------------------------------ timeframe aggregation */
  function weekKey(date) {
    var t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    var dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
    return Math.floor((t - dow * 86400000) / 604800000);
  }

  function parseTime(timeStr) {
    // timeStr is "YYYY-MM-DD" (Lightweight Charts format)
    var parts = String(timeStr).split("-");
    if (parts.length !== 3) return null;
    var y = +parts[0], m = +parts[1], d = +parts[2];
    if (!(y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    return new Date(Date.UTC(y, m - 1, d));
  }

  function aggregateBars(bars, tf) {
    if (tf === "1D" || !bars.length) return bars.slice();
    var out = [];
    var key = null;
    var cur = null;
    for (var i = 0; i < bars.length; i += 1) {
      var b = bars[i];
      var date = parseTime(b.time);
      if (!date) continue;
      var k = tf === "1W" ? weekKey(date) : date.getUTCFullYear() * 100 + date.getUTCMonth();
      if (k !== key) {
        key = k;
        cur = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
        out.push(cur);
      } else {
        if (b.high > cur.high) cur.high = b.high;
        if (b.low < cur.low) cur.low = b.low;
        cur.close = b.close;
      }
    }
    return out;
  }

  /* ------------------------------------------------------ Lightweight Charts */
  var chartApi = null;
  try { chartApi = window.LightweightCharts; } catch (e) { chartApi = null; }

  function createChart() {
    if (!chartApi) {
      showChartState("error", "کتابخانه نمودار (Lightweight Charts) بارگذاری نشد.");
      return null;
    }
    var container = el.chartContainer;
    if (!container) return null;
    var chart = chartApi.createChart(container, {
      layout: {
        background: { type: "solid", color: "#131722" },
        textColor: "#d1d4dc",
        fontSize: 12,
        fontFamily: '"Vazirmatn", "Segoe UI", Tahoma, sans-serif',
      },
      grid: {
        vertLines: { color: "#2a2e39" },
        horzLines: { color: "#2a2e39" },
      },
      width: container.clientWidth || 700,
      height: container.clientHeight || 400,
      rightPriceScale: {
        borderColor: "#2a2e39",
        scaleMargins: { top: 0.1, bottom: 0.25 },
      },
      leftPriceScale: { visible: false, borderColor: "#2a2e39" },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: "#2a2e39",
        rightOffset: 12,
      },
      crosshair: {
        mode: chartApi.CrosshairMode.Normal,
        vertLine: { color: "#758696", width: 1, style: 2, labelVisible: false },
        horzLine: { color: "#758696", width: 1, style: 2, labelVisible: false },
      },
      handleScroll: true,
      handlePinch: true,
    });

    var series = chart.addCandlestickSeries({
      upColor: "#089981",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#089981",
      wickDownColor: "#ef4444",
      lastValueChangeVisible: false,
    });

    // Attach crosshair -> OHLC panel
    chart.subscribeCrosshairMove(function (param) {
      if (!param || !param.seriesData) return;
      var seriesData = param.seriesData.get(state.series);
      if (!seriesData) return;
      var time = seriesData.time;
      var o = seriesData.open, h = seriesData.high, l = seriesData.low, c = seriesData.close;
      el.ohclTime.textContent = time || "—";
      el.ohclO.textContent = priceText(o);
      el.ohclH.textContent = priceText(h);
      el.ohclL.textContent = priceText(l);
      el.ohclC.textContent = priceText(c);
      var chgCls = changeClass(c - o);
      var chg = c - o;
      el.ohclChg.textContent = (chg >= 0 ? "+" : "") + nf2.format((o ? (chg / o) * 100 : 0)) + "%";
      el.ohclChg.className = "pct " + (chgCls === "up" ? "up" : chgCls === "down" ? "down" : "neutral");
    });

    return { chart: chart, series: series };
  }

  function applySeries(bars) {
    if (!state.chart || !state.series) return;
    var rolled = aggregateBars(bars, state.tf);
    state.series.setData(rolled);
    chartFit();
    renderLastBarLabel(rolled);
  }

  function chartFit() {
    if (!state.chart) return;
    try { state.chart.timeScale().fitContent(); } catch (e) {}
  }

  function renderLastBarLabel(bars) {
    var node = document.getElementById("statLastBar");
    var last = bars[bars.length - 1];
    if (node) node.textContent = last ? faDay.format(parseTime(last.time)) : "—";
  }

  function applyTimeframe() {
    if (!state.selected) return;
    var item = getSelectedItem();
    if (!item) return;
    applySeries(item.history || []);
  }

  /* ------------------------------------------------------ drawing plugin */
  var Drawing = null;
  try {
    // lightweight-charts-drawing IIFE exposes createDrawingPane on window
    Drawing = window.createDrawingPane || (window.lwChartDrawing && window.lwChartDrawing.createDrawingPane);
  } catch (e) { Drawing = null; }

  function initDrawing() {
    if (!state.chart) return;
    if (state.drawingPane) {
      try { state.drawingPane.dispose(); } catch (e) {}
      state.drawingPane = null;
    }
    if (!Drawing) {
      // drawing plugin unavailable — silently skip
      return;
    }
    try {
      state.drawingPane = Drawing(state.chart, {
        // default tools; the toolbar toggles the active tool via public API if exposed
        toolbar: false,
      });
    } catch (e) {
      console.warn("drawing plugin init failed", e);
      state.drawingPane = null;
    }
  }

  /* ------------------------------------------------------ selection */
  function getSelectedItem() {
    if (!state.selected || !state.data) return null;
    var items = (state.data.categories && state.data.categories[state.selected.cat]) || [];
    return items[state.selected.index] || null;
  }

  function selectRow(cat, index) {
    var items = (state.data && state.data.categories && state.data.categories[cat]) || [];
    var item = items[index];
    if (!item) return;
    state.selected = { cat: cat, index: index };
    var token = ++state.seq;

    renderDetail(item);
    markSelected();

    // Hide OHLC panel until chart ready
    if (el.ohclPanel) el.ohclPanel.hidden = true;

    // Lazy-init chart on first selection
    if (!state.chart) {
      var created = createChart();
      if (!created) {
        showChartState("error", "امکان ایجاد نمودار وجود ندارد.");
        return;
      }
      state.chart = created.chart;
      state.series = created.series;
      initDrawing();
    }

    // Show chart + OHLC panel
    if (el.chartState) el.chartState.hidden = true;
    if (el.chartContainer) el.chartContainer.hidden = false;
    if (el.ohclPanel) el.ohclPanel.hidden = false;

    if (el.ohclSymbol) el.ohclSymbol.textContent = item.symbol || "—";

    var bars = item.history || [];
    if (bars.length > 1) {
      applySeries(bars);
    } else {
      if (state.series) state.series.setData([]);
      chartFit();
    }
    applyTimeframe();
  }

  function renderDetail(item) {
    if (!item) {
      el.cSymbol.textContent = "—";
      el.cName.textContent = "یک نماد را از واچ‌لیست انتخاب کنید";
      el.cGroup.hidden = true;
      el.cPrice.textContent = "—";
      el.cDelta.textContent = "—";
      el.cDelta.className = "quote-delta";
      if (el.cStats) el.cStats.innerHTML = "";
      if (el.chartContainer) el.chartContainer.hidden = true;
      if (el.ohclPanel) el.ohclPanel.hidden = true;
      return;
    }
    var cls = changeClass(item.change != null ? item.change : 0);
    el.cSymbol.textContent = item.symbol || "—";
    el.cName.textContent = item.name || "—";
    el.cGroup.hidden = !state.selected;
    el.cGroup.textContent = state.selected ? GROUP_LABEL[state.selected.cat] || "" : "";
    el.cPrice.textContent = priceText(item.close);
    el.cDelta.textContent = signedPct(item.change);
    el.cDelta.className = "quote-delta " + cls;
    if (el.ohclSymbol) el.ohclSymbol.textContent = item.symbol || "—";
  }

  function showChartState(kind, detail) {
    if (!el.chartState) return;
    if (!kind) { el.chartState.hidden = true; return; }
    var copy = {
      loading: ["در حال تولید نمودار…", "شمع‌ها از داده‌های ذخیره‌شده ساخته می‌شوند."],
      empty: ["تاریخچه قیمتی برای این نماد در دسترس نیست", "این نماد در بازه اخیر معامله نشده است."],
      error: [detail || "داده‌های نمودار دریافت نشد", "اتصال شبکه را بررسی کنید و دوباره تلاش کنید."],
    }[kind] || ["", ""];
    el.chartStateTitle.textContent = copy[0];
    el.chartStateSub.textContent = copy[1];
    el.chartState.hidden = false;
    if (el.chartContainer) el.chartContainer.hidden = true;
    if (el.ohclPanel) el.ohclPanel.hidden = true;
  }

  function markSelected() {
    if (!el.body) return;
    var previous = el.body.querySelector(".wl-row.is-selected");
    if (previous) previous.classList.remove("is-selected");
    if (!state.selected) return;
    var row = el.body.querySelector(
      '.wl-row[data-cat="' + state.selected.cat + '"][data-index="' + state.selected.index + '"]'
    );
    if (row) {
      row.classList.add("is-selected");
      row.scrollIntoView({ block: "nearest" });
    }
  }

  /* ------------------------------------------------------ watchlist */
  function filtered(cat) {
    var items = (state.data && state.data.categories && state.data.categories[cat.key]) || [];
    var q = normalize(state.query);
    if (!q) return items.map(function (item, index) { return { item: item, index: index }; });
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (normalize(item.symbol).indexOf(q) >= 0 || normalize(item.name).indexOf(q) >= 0) {
        out.push({ item: item, index: i });
      }
    }
    return out;
  }

  function rowHtml(catKey, index, item) {
    var cls = changeClass(item.change != null ? item.change : 0);
    var closeCls = changeClass(item.close != null && item.change != null ? item.change : 0);
    return (
      '<button type="button" class="wl-row" data-cat="' + catKey + '" data-index="' + index +
      '" data-sym="' + escapeHtml(item.symbol) + '" title="' + escapeHtml(item.name || "") + '">' +
      '<span class="sym">' + escapeHtml(item.symbol) + "</span>" +
      '<span class="last">' + priceText(item.close) + "</span>" +
      '<span class="close ' + closeCls + '">' + priceText(item.close) + "</span>" +
      '<span class="volume">' + fmtVolume(item.volume) + "</span>" +
      '<span class="pct ' + cls + '">' + signedPct(item.change) + "</span>" +
      "</button>"
    );
  }

  function groupHtml(cat) {
    var list = filtered(cat);
    if (!list.length && state.query) return "";
    var isSearch = !!normalize(state.query);
    var open = isSearch || !state.collapsed.has(cat.key);
    var limit = state.limits[cat.key] || PAGE_SIZE;
    var rows = "";
    var upto = Math.min(list.length, limit);
    for (var i = 0; i < upto; i += 1) rows += rowHtml(cat.key, list[i].index, list[i].item);
    var more =
      list.length > limit
        ? '<button type="button" class="wl-more" data-cat="' + cat.key + '">نمایش بیشتر (' +
          nf.format(list.length - limit) + ")</button>"
        : "";
    return (
      '<section class="wl-group" data-key="' + cat.key + '" data-open="' + open + '">' +
      '<button type="button" class="wl-group-head" data-toggle="' + cat.key + '">' +
      '<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>' +
      "<span>" + cat.label + "</span><b>" + nf.format(list.length) + "</b></button>" +
      '<div class="wl-rows">' + rows + "</div>" + more + "</section>"
    );
  }

  function renderWatchlist() {
    if (!watchlistElement || !state.data) return;
    var html = CATEGORIES.map(groupHtml).join("");
    el.body.innerHTML = html || "";
    var shown = 0;
    CATEGORIES.forEach(function (cat) { shown += filtered(cat).length; });
    el.count.textContent = nf.format(shown);
    el.empty.hidden = shown !== 0;
    markSelected();
    refreshWatchlistResizers();
  }

  /* ------------------------------------------------------ watchlist column resizers */
  var wlColWidths = { last: 76, close: 70, volume: 64, pct: 60 };
  var wlResizers = [];

  function createWatchlistResizers() {
    if (!watchlistElement) return;
    var body = el.body;
    if (body.querySelector(".wl-resizer")) return;
    wlResizers = [];
    for (var i = 0; i < 4; i += 1) {
      var r = document.createElement("div");
      r.className = "wl-resizer";
      r.dataset.col = i;
      body.appendChild(r);
      wlResizers.push(r);
    }
  }

  function watchlistGridCss() {
    var sym = "1fr";
    return sym + " " + wlColWidths.last + "px " + wlColWidths.close + "px " +
      wlColWidths.volume + "px " + wlColWidths.pct + "px";
  }

  function applyWatchlistGrid() {
    if (!watchlistElement) return;
    var css = watchlistGridCss();
    el.watchlist.style.setProperty("--wl-cols", css);
    var rows = el.body.querySelectorAll(".wl-row, .wl-cols");
    for (var i = 0; i < rows.length; i += 1) {
      rows[i].style.setProperty("grid-template-columns", css);
    }
    placeWatchlistResizers();
  }

  function placeWatchlistResizers() {
    if (!watchlistElement) return;
    if (wlResizers.length === 0) return;
    var header = document.querySelector(".wl-cols");
    if (!header) return;
    var hRect = header.getBoundingClientRect();
    var bRect = el.body.getBoundingClientRect();
    var offsetX = hRect.left - bRect.left;
    var cells = header.children;
    var acc = 0;
    var boundaries = [];
    for (var i = 0; i < cells.length; i += 1) {
      var cell = cells[i];
      if (i === cells.length - 1) break;
      acc += cell.getBoundingClientRect().width + 4;
      boundaries.push(acc);
    }
    wlResizers.forEach(function (r, i) {
      var x = boundaries[i];
      if (x == null) return;
      r.style.left = Math.round(x - offsetX) + "px";
      r.style.top = "0";
      r.style.bottom = "0";
      r.style.width = "6px";
      r.style.position = "absolute";
      r.style.cursor = "col-resize";
      r.style.zIndex = "5";
      r.style.background = "rgba(41, 98, 255, 0.35)";
      r.style.opacity = "0.6";
    });
  }

  function refreshWatchlistResizers() {
    if (!watchlistElement) return;
    createWatchlistResizers();
    applyWatchlistGrid();
  }

  // Drag a watchlist column resizer
  if (typeof document !== "undefined" && watchlistElement) {
    el.body.addEventListener("mousedown", function (evt) {
      var r = evt.target.closest(".wl-resizer");
      if (!r) return;
      var col = Number(r.dataset.col);
      var keys = ["last", "close", "volume", "pct"];
      var key = keys[col];
      var rect = el.body.getBoundingClientRect();
      var startX = evt.clientX - rect.left;
      var startWidth = wlColWidths[key];
      var dragging = true;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      function onMove(e) {
        if (!dragging) return;
        var dx = (e.clientX - rect.left) - startX;
        var next = Math.min(200, Math.max(40, startWidth + dx));
        wlColWidths[key] = next;
        applyWatchlistGrid();
      }

      function onUp() {
        if (!dragging) return;
        dragging = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      }

      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      evt.preventDefault();
    });
  }

  /* ------------------------------------------------------ pulse */
  function renderPulse() {
    var data = state.data;
    if (!data) return;
    var all = [];
    Object.keys(data.categories).forEach(function (k) {
      data.categories[k].forEach(function (item) { all.push(item); });
    });
    var traded = all.filter(function (i) { return (i.volume || 0) > 0; });
    var best = all
      .filter(function (i) { return typeof i.change === "number" && i.change > 0 && i.change < 100 && (i.volume || 0) > 0; })
      .sort(function (a, b) { return b.change - a.change; })[0];
    var richest = all.slice().sort(function (a, b) { return (b.value || 0) - (a.value || 0); })[0];

    var cells = [
      { label: "نمادهای بازار", value: nf.format(all.length), sub: nf.format(traded.length) + " معامله‌شده" },
      { label: "ارزش کل معامله‌ها", value: (hemt(data.totalValue || 0)).toFixed(2) + " همت", sub: "مجموع همه دسته‌ها" },
      best
        ? { label: "بیشترین رشد", value: best.symbol || best.s, sub: signedPct(best.change), cls: "up" }
        : { label: "بیشترین رشد", value: "—", sub: "—" },
      richest
        ? { label: "پرگردش‌ترین", value: richest.symbol || richest.s, sub: nf1.format(hemt(richest.value)) + " همت" }
        : { label: "پرگردش‌ترین", value: "—", sub: "—" },
    ];

    el.pulse.innerHTML = cells
      .map(function (c) {
        return (
          '<div class="pulse-cell"><span>' + c.label + '</span><b class="' + (c.cls || "") + '">' +
          escapeHtml(c.value) + "</b><small>" + escapeHtml(c.sub) + "</small></div>"
        );
      })
      .join("");
  }

  function nf1(v) {
    return new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v != null ? v : 0);
  }

  /* ------------------------------------------------------ loading */
  function renderSkeleton() {
    if (!watchlistElement) return;
    var rows = "";
    for (var i = 0; i < 10; i += 1) {
      rows +=
        '<div class="wl-row"><span class="sym"><i class="sk" style="width:' +
        (38 + ((i * 13) % 40)) + '%"></i></span><span class="last"><i class="sk" style="width:80%"></i></span>' +
        '<span class="chg"><i class="sk" style="width:70%"></i></span><span class="pct"><i class="sk" style="width:60%"></i></span></div>';
    }
    el.body.innerHTML = rows;
  }

  function load() {
    el.refresh.classList.add("is-spinning");
    showChartState("loading");
    return fetch("data.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        var symbols = Array.isArray(data.symbols) ? data.symbols : [];
        var totalValue = 0;
        var normalized = symbols.map(function (item) {
          var close = numOrZero(item.close);
          var volume = numOrZero(item.volume);
          var value = numOrZero(item.value);
          totalValue += value;
          var history = Array.isArray(item.history) ? item.history : [];
          // ensure bars are Lightweight Charts compatible
          history = history.filter(function (b) {
            return b && typeof b.time === "string" &&
              typeof b.open === "number" && typeof b.high === "number" &&
              typeof b.low === "number" && typeof b.close === "number";
          });
          return {
            symbol: item.symbol || "",
            s: item.symbol || "",
            name: item.name || "",
            n: item.name || "",
            close: close,
            c: close,
            p: close,
            change: typeof item.change === "number" ? item.change : 0,
            ch: typeof item.change === "number" ? item.change : 0,
            volume: volume,
            v: volume,
            value: value,
            val: value,
            real_buy: numOrZero(item.real_buy),
            real_sell: numOrZero(item.real_sell),
            money_flow: numOrZero(item.money_flow),
            is_halted: !!item.is_halted,
            insCode: item.insCode || item.i || "",
            i: item.insCode || item.i || "",
            history: history,
            h: history,
          };
        });
        state.data = {
          updated: data.last_updated || "",
          totalValue: totalValue,
          total_symbols: data.total_symbols || symbols.length,
          symbols: normalized,
          categories: { market: normalized },
        };
        state.limits = {};
        el.sync.classList.remove("is-error");
        el.sync.textContent = "به‌روزرسانی: " + (data.last_updated || "");
        renderPulse();
        renderWatchlist();
        var keep = state.selected;
        if (keep && (state.data.categories[keep.cat] || [])[keep.index]) {
          selectRow(keep.cat, keep.index);
        } else {
          var first = (state.data.categories.market || [])[0];
          if (first) selectRow("market", 0);
          else showChartState("empty");
        }
      })
      .catch(function () {
        el.sync.classList.add("is-error");
        el.sync.textContent = "خطا در دریافت داده";
        showChartState("error", "امکان بارگذاری data.json وجود نیست. سرور را بررسی کنید.");
        if (el.empty) {
          el.empty.hidden = false;
          el.empty.textContent = "داده‌ای دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.";
        }
      })
      .then(function () {
        el.refresh.classList.remove("is-spinning");
      });
  }

  /* ------------------------------------------------------ toolbar: timeframe + drawing */
  function setupToolbar() {
    // Timeframe buttons
    document.querySelectorAll(".tf").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.dataset.tf === state.tf) return;
        state.tf = btn.dataset.tf;
        document.querySelectorAll(".tf").forEach(function (b) {
          var on = b.dataset.tf === state.tf;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        });
        applyTimeframe();
      });
    });

    // Drawing tool buttons
    document.querySelectorAll(".tb-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var tool = btn.dataset.tool;
        if (tool === "clear") {
          if (state.drawingPane && typeof state.drawingPane.clear === "function") {
            try { state.drawingPane.clear(); } catch (e) {}
          }
          return;
        }
        // toggle active state visually
        document.querySelectorAll(".tb-btn").forEach(function (b) {
          b.classList.toggle("tb-active", b.dataset.tool === tool);
        });
        if (state.drawingPane && typeof state.drawingPane.setTool === "function") {
          try { state.drawingPane.setTool(tool); } catch (e) {}
        }
      });
    });

    el.resetView.addEventListener("click", function () { chartFit(); });
    el.refresh.addEventListener("click", function () { load(); });
  }

  /* ------------------------------------------------------ watchlist interactions */
  el.body.addEventListener("click", function (event) {
    var toggle = event.target.closest("[data-toggle]");
    if (toggle) {
      var key = toggle.dataset.toggle;
      var group = toggle.closest(".wl-group");
      if (state.collapsed.has(key)) state.collapsed.delete(key);
      else state.collapsed.add(key);
      if (group) group.setAttribute("data-open", state.collapsed.has(key) ? "false" : "true");
      renderWatchlist();
      return;
    }
    var more = event.target.closest(".wl-more");
    if (more) {
      var cat = more.dataset.cat;
      state.limits[cat] = (state.limits[cat] || PAGE_SIZE) + PAGE_SIZE;
      renderWatchlist();
      return;
    }
    var row = event.target.closest(".wl-row");
    if (row && row.dataset.index) {
      selectRow(row.dataset.cat, Number(row.dataset.index));
    }
  });

  var searchTimer = 0;
  el.search.addEventListener("input", function (event) {
    var value = event.target.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(function () {
      state.query = value;
      state.limits = {};
      renderWatchlist();
    }, 110);
  });

  el.expand.addEventListener("click", function () {
    if (!document.fullscreenElement) {
      if (el.chartPanel.requestFullscreen) el.chartPanel.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  });

  document.addEventListener("fullscreenchange", function () {
    window.setTimeout(function () {
      if (state.chart) state.chart.applyOptions({ width: el.chartContainer.clientWidth, height: el.chartContainer.clientHeight });
    }, 60);
  });

  window.addEventListener("resize", function () {
    if (state.chart) {
      state.chart.applyOptions({
        width: el.chartContainer.clientWidth,
        height: el.chartContainer.clientHeight,
      });
    }
  });

  /* ------------------------------------------------------ boot */
  var watchlistElement = $("#watchlist");
  renderSkeleton();
  setupToolbar();
  load();

  window.Zarquant = { state: state, select: selectRow, reload: load, chart: function () { return state.chart; } };
})();
