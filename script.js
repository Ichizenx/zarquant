/* ============================================================================
   Zarquant app — TradingView Lightweight Charts edition.
   - Loads symbols[] from data.json (flat list, each with history[])
   - Renders watchlist with search, chart (dark theme), drawing toolbar, OHLC panel
   - Chart history is loaded on-click (not all at once into the DOM)
   ========================================================================== */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ config */
  var MAX_HISTORY_WHEN_LARGE = 50;   // if data.json > 5 MB, keep last N candles
  var LARGE_FILE_THRESHOLD = 5 * 1024 * 1024;

  var nf = new Intl.NumberFormat("en-US");
  var nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var faDay = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short" });

  var state = {
    data: null,        // { symbols: [...] }
    query: "",
    selected: null,    // index into state.data.symbols
    tf: "1D",
    seq: 0,
    chart: null,
    series: null,
    drawingPane: null,
    dataSizeBytes: 0,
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
    chartPanel: $("#chartPanel"),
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
    // Watchlist OHLC details panel (above watchlist rows)
    wlOhcl: $("#wlOhcl"),
    wlOhclSym: $("#wSym"),
    wlOhclO: $("#wO"),
    wlOhclH: $("#wH"),
    wlOhclL: $("#wL"),
    wlOhclC: $("#wC"),
    wlOhclChg: $("#wChg"),
    wlOhclVol: $("#wVol"),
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

  /* ------------------------------------------------------ timeframe aggregation */
  function weekKey(date) {
    var t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    var dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
    return Math.floor((t - dow * 86400000) / 604800000);
  }

  function parseTime(timeStr) {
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
    if (state.selected === null || !state.data) return;
    var item = state.data.symbols[state.selected];
    if (!item) return;
    applySeries(item.history || []);
  }

  /* ------------------------------------------------------ drawing plugin */
  var Drawing = null;
  try {
    Drawing = window.createDrawingPane || (window.lwChartDrawing && window.lwChartDrawing.createDrawingPane);
  } catch (e) { Drawing = null; }

  function initDrawing() {
    if (!state.chart) return;
    if (state.drawingPane) {
      try { state.drawingPane.dispose(); } catch (e) {}
      state.drawingPane = null;
    }
    if (!Drawing) return;
    try {
      state.drawingPane = Drawing(state.chart, { toolbar: false });
    } catch (e) {
      console.warn("drawing plugin init failed", e);
      state.drawingPane = null;
    }
  }

  /* ------------------------------------------------------ selection */
  function getSelectedItem() {
    if (state.selected === null || !state.data) return null;
    return state.data.symbols[state.selected] || null;
  }

  function selectSymbol(index) {
    var items = state.data && state.data.symbols ? state.data.symbols : [];
    var item = items[index];
    if (!item) return;
    state.selected = index;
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
      if (el.wlOhcl) el.wlOhcl.hidden = true;
      return;
    }
    var cls = changeClass(item.change != null ? item.change : 0);
    el.cSymbol.textContent = item.symbol || "—";
    el.cName.textContent = item.name || "—";
    el.cGroup.hidden = true;
    el.cPrice.textContent = priceText(item.price != null ? item.price : item.close);
    el.cDelta.textContent = signedPct(item.change);
    el.cDelta.className = "quote-delta " + cls;
    if (el.ohclSymbol) el.ohclSymbol.textContent = item.symbol || "—";

    // Fill watchlist OHLC details panel (above watchlist rows)
    var lastClose = item.price != null ? item.price : item.close;
    var lastBar = (item.history && item.history.length) ? item.history[item.history.length - 1] : null;
    if (el.wlOhcl) el.wlOhcl.hidden = false;
    if (el.wlOhclSym) el.wlOhclSym.textContent = item.symbol || "—";
    if (lastBar) {
      if (el.wlOhclO) el.wlOhclO.textContent = priceText(lastBar.open);
      if (el.wlOhclH) el.wlOhclH.textContent = priceText(lastBar.high);
      if (el.wlOhclL) el.wlOhclL.textContent = priceText(lastBar.low);
      if (el.wlOhclC) el.wlOhclC.textContent = priceText(lastBar.close);
      if (el.wlOhclVol) el.wlOhclVol.textContent = fmtVolume(lastBar.volume);
      var chgCls = changeClass(lastBar.close - lastBar.open);
      var chgPct = lastBar.open ? ((lastBar.close - lastBar.open) / lastBar.open) * 100 : 0;
      if (el.wlOhclChg) {
        el.wlOhclChg.textContent = (chgPct >= 0 ? "+" : "") + nf2.format(chgPct) + "%";
        el.wlOhclChg.className = "pct " + (chgCls === "up" ? "up" : chgCls === "down" ? "down" : "neutral");
      }
    } else {
      if (el.wlOhclO) el.wlOhclO.textContent = "—";
      if (el.wlOhclH) el.wlOhclH.textContent = "—";
      if (el.wlOhclL) el.wlOhclL.textContent = "—";
      if (el.wlOhclC) el.wlOhclC.textContent = priceText(lastClose);
      if (el.wlOhclVol) el.wlOhclVol.textContent = "—";
      if (el.wlOhclChg) {
        el.wlOhclChg.textContent = signedPct(item.change);
        el.wlOhclChg.className = "pct " + cls;
      }
    }

    // Fill static OHLC from the symbol's quote (last close)
    if (lastBar) {
      el.ohclO.textContent = priceText(lastBar.open);
      el.ohclH.textContent = priceText(lastBar.high);
      el.ohclL.textContent = priceText(lastBar.low);
      el.ohclC.textContent = priceText(lastBar.close);
      el.ohclVol.textContent = fmtVolume(lastBar.volume);
      var chgCls2 = changeClass(lastBar.close - lastBar.open);
      var chgPct2 = lastBar.open ? ((lastBar.close - lastBar.open) / lastBar.open) * 100 : 0;
      el.ohclChg.textContent = (chgPct2 >= 0 ? "+" : "") + nf2.format(chgPct2) + "%";
      el.ohclChg.className = "pct " + (chgCls2 === "up" ? "up" : chgCls2 === "down" ? "down" : "neutral");
      el.ohclTime.textContent = lastBar.time || "—";
    } else {
      el.ohclO.textContent = "—";
      el.ohclH.textContent = "—";
      el.ohclL.textContent = "—";
      el.ohclC.textContent = priceText(lastClose);
      el.ohclChg.textContent = signedPct(item.change);
      el.ohclChg.className = "quote-delta " + cls;
      el.ohclVol.textContent = "—";
      el.ohclTime.textContent = "—";
    }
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
    if (state.selected === null) return;
    var row = el.body.querySelector('.wl-row[data-index="' + state.selected + '"]');
    if (row) {
      row.classList.add("is-selected");
      row.scrollIntoView({ block: "nearest" });
    }
  }

  /* ------------------------------------------------------ watchlist */
  function filteredSymbols() {
    var items = (state.data && state.data.symbols) || [];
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

  function rowHtml(index, item) {
    var cls = changeClass(item.change != null ? item.change : 0);
    var closeCls = changeClass(item.change != null ? item.change : 0);
    return (
      '<button type="button" class="wl-row" data-index="' + index +
      '" data-sym="' + escapeHtml(item.symbol) + '" title="' + escapeHtml(item.name || "") + '">' +
      '<span class="sym">' + escapeHtml(item.symbol) + "</span>" +
      '<span class="last">' + priceText(item.price != null ? item.price : item.close) + "</span>" +
      '<span class="close ' + closeCls + '">' + priceText(item.price != null ? item.price : item.close) + "</span>" +
      '<span class="volume">' + fmtVolume(item.volume) + "</span>" +
      '<span class="pct ' + cls + '">' + signedPct(item.change) + "</span>" +
      "</button>"
    );
  }

  function renderWatchlist() {
    if (!el.body || !state.data) return;
    var list = filteredSymbols();
    var rows = "";
    for (var i = 0; i < list.length; i += 1) {
      rows += rowHtml(list[i].index, list[i].item);
    }
    el.body.innerHTML = rows || "";
    el.count.textContent = nf.format(list.length);
    el.empty.hidden = list.length !== 0;
    markSelected();
  }

  /* ------------------------------------------------------ pulse */
  function renderPulse() {
    var data = state.data;
    if (!data) return;
    var all = data.symbols || [];
    var traded = all.filter(function (i) { return (i.volume || 0) > 0; });
    var best = all
      .filter(function (i) { return typeof i.change === "number" && i.change > 0 && i.change < 100 && (i.volume || 0) > 0; })
      .sort(function (a, b) { return b.change - a.change; })[0];

    var cells = [
      { label: "نمادهای بازار", value: nf.format(all.length), sub: nf.format(traded.length) + " معامله‌شده" },
      best
        ? { label: "بیشترین رشد", value: best.symbol || "—", sub: signedPct(best.change), cls: "up" }
        : { label: "بیشترین رشد", value: "—", sub: "—" },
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

  /* ------------------------------------------------------ loading */
  function renderSkeleton() {
    if (!el.body) return;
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
        return res.arrayBuffer();
      })
      .then(function (buffer) {
        state.dataSizeBytes = buffer.byteLength;
        var decoder = new TextDecoder("utf-8");
        var data = JSON.parse(decoder.decode(buffer));
        var symbols = Array.isArray(data.symbols) ? data.symbols : [];

        // Performance: if data.json > 5 MB, trim history to last 50 candles per symbol
        if (state.dataSizeBytes > LARGE_FILE_THRESHOLD) {
          symbols.forEach(function (item) {
            if (Array.isArray(item.history) && item.history.length > MAX_HISTORY_WHEN_LARGE) {
              item.history = item.history.slice(-MAX_HISTORY_WHEN_LARGE);
            }
          });
        }

        // Normalize each symbol for consistent field access
        var normalized = symbols.map(function (item) {
          var history = Array.isArray(item.history) ? item.history : [];
          history = history.filter(function (b) {
            return b && typeof b.time === "string" &&
              typeof b.open === "number" && typeof b.high === "number" &&
              typeof b.low === "number" && typeof b.close === "number";
          });
          return {
            symbol: item.symbol || "",
            name: item.name || "",
            price: numOrZero(item.price != null ? item.price : item.close),
            close: numOrZero(item.close),
            change: typeof item.change === "number" ? item.change : 0,
            volume: numOrZero(item.volume),
            value: numOrZero(item.value),
            history: history,
          };
        });

        state.data = { symbols: normalized };
        el.sync.classList.remove("is-error");
        el.sync.textContent = "نمادها: " + nf.format(normalized.length);
        renderPulse();
        renderWatchlist();

        // Select first symbol by default
        if (normalized.length > 0) {
          selectSymbol(0);
        } else {
          showChartState("empty");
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

    document.querySelectorAll(".tb-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var tool = btn.dataset.tool;
        if (tool === "clear") {
          if (state.drawingPane && typeof state.drawingPane.clear === "function") {
            try { state.drawingPane.clear(); } catch (e) {}
          }
          return;
        }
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
    var row = event.target.closest(".wl-row");
    if (row && row.dataset.index != null) {
      selectSymbol(Number(row.dataset.index));
    }
  });

  var searchTimer = 0;
  el.search.addEventListener("input", function (event) {
    var value = event.target.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(function () {
      state.query = value;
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

  window.Zarquant = { state: state, select: selectSymbol, reload: load, chart: function () { return state.chart; } };
})();
