/* ============================================================================
   Zarquant app — data loading, watchlist, selection, history cache, chrome.
   The chart now uses TradingView Lightweight Charts (via CDN) with the
   lightweight-charts-drawing plugin for a professional drawing toolbar.
   ========================================================================== */
(function () {
  "use strict";

  var CATEGORIES = [
    { key: "stocks", label: "سهام" },
    { key: "funds", label: "صندوق‌ها" },
    { key: "goldFunds", label: "صندوق‌های طلا" },
    { key: "options", label: "اختیار معامله" },
    { key: "other", label: "سایر اوراق" },
    { key: "crypto", label: "ارز دیجیتال" },
  ];

  var GROUP_LABEL = {};
  CATEGORIES.forEach(function (c) { GROUP_LABEL[c.key] = c.label; });

  var PAGE_SIZE = 80;
  var HISTORY_URL = function (ins, bars) {
    return (
      "https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceDailyList/" +
      encodeURIComponent(ins) + "/" + (bars || 300)
    );
  };

  var nf = new Intl.NumberFormat("en-US");
  var nf1 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var faDate = new Intl.DateTimeFormat("fa-IR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Tehran",
  });
  var faDay = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short" });

  var state = {
    data: null,
    query: "",
    collapsed: new Set(["other"]),
    limits: {},
    selected: null,
    market: "stocks", // "stocks" | "crypto" | "scanner"
    cryptoLoaded: false,
    scannerData: null,
    tf: "1D",
    mode: "candles",
    seq: 0,
    series: [],
    sort: { key: null, dir: "asc" },
    replay: {
      active: false,
      selecting: false,
      startIndex: 0,
      playIndex: 0,
      timer: null,
      fullBars: null,
    },
  };

  var histCache = new Map();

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
    marketToggle: $("#marketToggle"),
    langToggle: $("#langToggle"),
    scannerToggle: $("#scannerToggle"),
    lgO: $("#lgO"),
    lgH: $("#lgH"),
    lgL: $("#lgL"),
    lgC: $("#lgC"),
    lgChg: $("#lgChg"),
    stats: $("#cStats"),
    pulse: $("#pulse"),
    chartState: $("#chartState"),
    chartStateTitle: $("#chartStateTitle"),
    chartStateSub: $("#chartStateSub"),
    chartPanel: $("#chartPanel"),
    resetView: $("#resetView"),
    expand: $("#expand"),
    chartCanvas: $("#chartCanvas"),
    wlCols: $(".wl-cols"),
    replayToggle: $("#replayToggle"),
    replayControls: $("#replayControls"),
    replayHint: $("#replayHint"),
    replayPlay: $("#replayPlay"),
    replayStop: $("#replayStop"),
  };

  /* ---------------------------------------------------------------- utils */
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function normalize(value) {
    return String(value || "")
      .replace(/[يى]/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/\u200c/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function hemt(rial) { return (rial || 0) / 1e13; }

  function changeClass(value) {
    return value > 0 ? "up" : value < 0 ? "down" : "flat";
  }

  function deltaOf(item) {
    if (!item || !item.ch) return 0;
    return Math.round(item.p - item.p / (1 + item.ch / 100));
  }

  function signed(value) {
    return value > 0 ? "+" + nf.format(value) : nf.format(value);
  }

  function signedPct(value) {
    if (value === null || value === undefined) return "—";
    return (value > 0 ? "+" : "") + nf2.format(value) + "%";
  }

  function priceText(value) {
    if (!value && value !== 0) return "—";
    return nf.format(Math.round(value));
  }

  function whenText(iso) {
    try { return faDate.format(new Date(iso)); } catch (err) { return iso || "—"; }
  }

  function dateFromInt(d) {
    var y = Math.floor(d / 10000);
    var m = Math.floor(d / 100) % 100;
    var day = d % 100;
    return new Date(Date.UTC(y, m - 1, day));
  }

  function barsFromCompact(rows) {
    var out = [];
    if (!Array.isArray(rows)) return out;
    for (var i = 0; i < rows.length; i += 1) {
      var r = rows[i];
      if (!r || r.length < 5) continue;
      var o = +r[1];
      var h = +r[2];
      var l = +r[3];
      var c = +r[4];
      if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
      out.push({ t: dateFromInt(+r[0]), o: o, h: h, l: l, c: c, v: +r[5] || 0 });
    }
    return out;
  }

  function barsFromApi(rows) {
    var out = [];
    var factor = 1;
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i] || {};
      var d = +row.dEven;
      var o = +row.priceFirst;
      var h = +row.priceMax;
      var l = +row.priceMin;
      var c = +row.pClosing || +row.pDrCotVal;
      if (d && o > 0 && h > 0 && l > 0 && c > 0) {
        out.push({
          t: dateFromInt(d),
          o: o * factor,
          h: h * factor,
          l: l * factor,
          c: c * factor,
          v: Math.round((+row.qTotTran5J || 0) / factor),
        });
      }
      if (i + 1 < rows.length) {
        var older = rows[i + 1] || {};
        var prevClose = +older.pClosing || +older.pDrCotVal;
        var restated = +row.priceYesterday;
        if (restated > 0 && prevClose > 0) {
          var ratio = restated / prevClose;
          if (ratio >= 0.01 && ratio <= 100 && Math.abs(ratio - 1) > 0.002) factor *= ratio;
        }
      }
    }
    out.reverse();
    return out;
  }

  /* ------------------------------------------------------- timeframe rollup */
  function weekKey(date) {
    var t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    var dow = (new Date(t).getUTCDay() + 6) % 7;
    return Math.floor((t - dow * 86400000) / 604800000);
  }

  function aggregate(bars, tf) {
    if (tf === "1D" || !bars.length) return bars;
    var out = [];
    var key = null;
    var cur = null;
    for (var i = 0; i < bars.length; i += 1) {
      var b = bars[i];
      var k = tf === "1W" ? weekKey(b.t) : b.t.getUTCFullYear() * 100 + b.t.getUTCMonth();
      if (k !== key) {
        key = k;
        cur = { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
        out.push(cur);
      } else {
        if (b.h > cur.h) cur.h = b.h;
        if (b.l < cur.l) cur.l = b.l;
        cur.c = b.c;
        cur.v += b.v;
      }
    }
    return out;
  }

  /* ---------------------------------------------------------------- chart (Lightweight Charts) */
  var lc = window.LightweightCharts;
  var drawingTool = window.drawingTool;

  var chart = null;
  var candleSeries = null;
  var drawingController = null;
  var activeToolName = "pan";

  function initChart() {
    var container = document.getElementById("lightweight-charts-container");
    if (!container) return;

    chart = lc.createChart(container, {
      layout: {
        background: { type: "solid", color: "#131722" },
        textColor: "#d1d4dc",
        fontSize: 11,
        fontFamily: '"Vazirmatn", "Segoe UI", Tahoma, sans-serif',
      },
      grid: {
        vertLines: { color: "rgba(42, 46, 57, 0.75)" },
        horzLines: { color: "rgba(42, 46, 57, 0.75)" },
      },
      width: container.clientWidth || 800,
      height: container.clientHeight || 400,
      crosshair: {
        mode: lc.CrosshairMode.Normal,
        vertLine: { color: "#4a4d57", style: lc.LineStyle.Dashed, width: 1 },
        horzLine: { color: "#4a4d57", style: lc.LineStyle.Dashed, width: 1 },
      },
      handleScroll: true,
      handlePinch: true,
      leftPriceScale: {
        visible: false,
        borderColor: "#2a2e39",
      },
      rightPriceScale: {
        visible: true,
        borderColor: "#2a2e39",
        scaleMargins: { top: 0.1, bottom: 0.12 },
      },
      timeScale: {
        visible: true,
        timeVisible: true,
        dateVisible: true,
        borderColor: "#2a2e39",
        rightOffset: 12,
        barSpacing: 10,
        minBarSpacing: 4,
      },
    });

    candleSeries = chart.addCandlestickSeries({
      upColor: "#089981",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#089981",
      wickDownColor: "#ef4444",
    });

    // Drawing controller + tools
    if (drawingTool) {
      drawingController = drawingTool.getDrawingControllerForChart(chart);

      var tools = {
        trendline: drawingTool.createTrendLineTool({
          lineStyle: lc.LineStyle.Solid,
          lineWidth: 2,
          color: "#2962ff",
        }),
        horizline: drawingTool.createHorizontalLineTool({
          lineStyle: lc.LineStyle.Solid,
          lineWidth: 2,
          color: "#2962ff",
        }),
        fib: drawingTool.createFibRetracementTool({
          lineStyle: lc.LineStyle.Dotted,
          lineWidth: 1,
          color: "#2962ff",
        }),
        brush: drawingTool.createBrushTool({
          lineStyle: lc.LineStyle.Solid,
          lineWidth: 2,
          color: "#2962ff",
        }),
        text: drawingTool.createTextTool({
          color: "#d1d4dc",
          fontSize: 12,
          fontFamily: '"Vazirmatn", "Segoe UI", Tahoma, sans-serif',
        }),
      };

      state.drawingTools = tools;

      setDrawingTool("crosshair");
    }

    // Crosshair subscription for OHLC legend
    chart.subscribeCrosshairMove(function (param) {
      if (!param || !param.seriesData) {
        renderLegend(null);
        return;
      }
      var seriesData = param.seriesData[candleSeries ? candleSeries.seriesId() : null];
      if (!seriesData) {
        renderLegend(null);
        return;
      }
      var barData = seriesData.barData;
      if (!barData) {
        renderLegend(null);
        return;
      }
      renderLegend({
        o: barData.open,
        h: barData.high,
        l: barData.low,
        c: barData.close,
      });

      // While the user is picking the replay start candle, track the hovered bar
      // so a single click confirms the starting point.
      if (state.replay.selecting && state.replay.fullBars) {
        var idx = state.replay.fullBars.findIndex(function (b) {
          return b.time === barData.time;
        });
        if (idx >= 0 && idx !== state.replay.startIndex) {
          state.replay.startIndex = idx;
          el.replayHint.textContent = "شروع: " + barData.time + " (کلیک کنید)";
          el.replayHint.className = "replay-hint is-warning";
        }
      }
    });

    // Confirm the replay start candle when the user clicks the chart.
    chart.subscribeClick(function (param) {
      if (!state.replay.selecting || !state.replay.fullBars) return;
      if (!param || !param.seriesData) return;
      var seriesData = param.seriesData[candleSeries ? candleSeries.seriesId() : null];
      if (!seriesData || !seriesData.barData) return;
      selectStart();
    });
  }

  function setDrawingTool(name) {
    if (!drawingController) return;
    var tools = state.drawingTools || {};
    var prev = tools[activeToolName];
    if (prev) drawingController.removeTool(prev);

    activeToolName = name;
    var tool = tools[name];
    if (tool) {
      drawingController.addTool(tool);
      drawingController.setActiveTool(tool);
    }

    // Update toolbar button active states
    document.querySelectorAll(".drawing-tool-btn").forEach(function (btn) {
      var isOn = btn.dataset.tool === name;
      btn.classList.toggle("is-active", isOn);
    });
  }

  function applySeries(bars, reset) {
    state.series = bars || [];
    var rolled = aggregate(state.series, state.tf);

    // Map bars to Lightweight Charts format
    var lcBars = rolled.map(function (b) {
      return {
        time: b.t.getFullYear() + "-" +
               String(b.t.getMonth() + 1).padStart(2, "0") + "-" +
               String(b.t.getDate()).padStart(2, "0"),
        open: b.o,
        high: b.h,
        low: b.l,
        close: b.c,
      };
    });

    if (candleSeries) {
      candleSeries.setData(lcBars);
    }

    // Keep the full series so the replay tool can reveal it candle by candle.
    state.replay.fullBars = lcBars;
    if (state.replay.active) applyReplayBars(state.replay.playIndex);

    if (reset && chart) {
      chart.fitContent();
    }

    renderLegend(rolled[rolled.length - 1] || null);
    var node = document.getElementById("statLastBar");
    var last = rolled[rolled.length - 1];
    if (node) node.textContent = last ? faDay.format(last.t) : "—";
  }

  /* ------------------------------------------------------------- replay */
  function replayUI() {
    var active = state.replay.active;
    var selecting = state.replay.selecting;
    if (el.replayToggle) el.replayToggle.setAttribute("aria-pressed", active ? "true" : "false");
    if (el.replayControls) el.replayControls.hidden = !active;
    if (el.replayPlay) el.replayPlay.hidden = active && !selecting ? false : true;
    if (el.replayStop) el.replayStop.hidden = active && !selecting ? true : false;
    if (el.replayHint) el.replayHint.hidden = !active;
    if (!active && el.replayHint) {
      el.replayHint.textContent = "کندل شروع را انتخاب کنید";
      el.replayHint.className = "replay-hint";
    }
  }

  function applyReplayBars(endIndex) {
    if (!state.replay.fullBars || !candleSeries) return;
    var len = state.replay.fullBars.length;
    endIndex = Math.max(0, Math.min(len - 1, endIndex));
    candleSeries.setData(state.replay.fullBars.slice(0, endIndex + 1));
    state.replay.playIndex = endIndex;
    if (chart) chart.fitContent();
    if (el.replayHint) {
      var b = state.replay.fullBars[endIndex];
      el.replayHint.textContent = "نمایش تا " + (b ? b.time : "—");
      el.replayHint.className = "replay-hint is-ok";
    }
  }

  function enterReplay() {
    if (!state.replay.fullBars || state.replay.fullBars.length === 0) {
      showChartState("error");
      el.empty.hidden = false;
      el.empty.textContent = "داده‌ای برای بازپخش وجود ندارد؛ یک نماد انتخاب کنید.";
      return;
    }
    state.replay.active = true;
    state.replay.selecting = true;
    state.replay.startIndex = 0;
    state.replay.playIndex = 0;
    applyReplayBars(0);
    replayUI();
  }

  function selectStart() {
    if (!state.replay.selecting) return;
    state.replay.selecting = false;
    state.replay.playIndex = state.replay.startIndex;
    applyReplayBars(state.replay.startIndex);
    replayUI();
  }

  function playReplay() {
    if (!state.replay.active || state.replay.selecting) return;
    if (state.replay.timer) return;
    var len = state.replay.fullBars.length;
    state.replay.timer = window.setInterval(function () {
      state.replay.playIndex += 1;
      if (state.replay.playIndex >= len) {
        stopReplay();
        return;
      }
      applyReplayBars(state.replay.playIndex);
    }, 500);
    replayUI();
  }

  function stopReplay() {
    if (state.replay.timer) {
      window.clearInterval(state.replay.timer);
      state.replay.timer = null;
    }
    if (!state.replay.active) return;
    state.replay.active = false;
    state.replay.selecting = false;
    if (candleSeries && state.replay.fullBars) {
      candleSeries.setData(state.replay.fullBars);
    }
    if (chart) chart.fitContent();
    replayUI();
  }

  function renderLegend(bar) {
    if (!bar) {
      el.lgO.textContent = el.lgH.textContent = el.lgL.textContent = el.lgC.textContent = "—";
      el.lgChg.textContent = "—";
      el.lgChg.className = "lg lg-chg";
      return;
    }
    el.lgO.textContent = priceText(bar.o);
    el.lgH.textContent = priceText(bar.h);
    el.lgL.textContent = priceText(bar.l);
    el.lgC.textContent = priceText(bar.c);
    var diff = bar.c - bar.o;
    var pct = bar.o ? (diff / bar.o) * 100 : 0;
    el.lgChg.textContent = (diff >= 0 ? "+" : "") + nf2.format(pct) + "%";
    el.lgChg.className = "lg lg-chg " + changeClass(diff);
  }

  /* ------------------------------------------------------------- history */
  function sessionGet(key) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) { return null; }
  }

  function sessionSet(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* quota */ }
  }

  function compactToBars(compact) {
    var out = [];
    if (!Array.isArray(compact)) return out;
    for (var i = 0; i < compact.length; i += 1) {
      var r = compact[i];
      if (!r || typeof r.t === "undefined") continue;
      out.push({
        t: new Date(r.t),
        o: +r.o || 0,
        h: +r.h || 0,
        l: +r.l || 0,
        c: +r.c || 0,
        v: +r.v || 0,
      });
    }
    return out;
  }

  function loadHistory(item) {
    if (!item) return Promise.resolve(null);
    if (Array.isArray(item.h) && item.h.length > 12) {
      var bars = compactToBars(item.h);
      if (bars.length) {
        histCache.set(item.k, bars);
        sessionSet("zq:h:" + item.k, bars);
        return Promise.resolve(bars);
      }
    }
    if (!item.k) return Promise.resolve(null);
    if (histCache.has(item.k)) return Promise.resolve(histCache.get(item.k));
    var cached = sessionGet("zq:h:" + item.k);
    if (cached && cached.length) {
      histCache.set(item.k, cached);
      return Promise.resolve(cached);
    }
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) timer = setTimeout(function () { controller.abort(); }, 9000);
    return fetch(HISTORY_URL(item.k, 300), {
      mode: "cors",
      credentials: "omit",
      signal: controller ? controller.signal : undefined,
    })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (json) {
        var bars = barsFromApi((json && json.closingPriceDaily) || []);
        if (bars.length) {
          histCache.set(item.k, bars);
          sessionSet("zq:h:" + item.k, bars);
        }
        return bars.length ? bars : null;
      })
      .catch(function () { return null; })
      .then(function (bars) {
        if (timer) clearTimeout(timer);
        return bars;
      });
  }

  /* ------------------------------------------------------------- header */
  function renderDetail(item) {
    if (!item) {
      el.cSymbol.textContent = "—";
      el.cName.textContent = "یک نماد را از واچ‌لیست انتخاب کنید";
      el.cGroup.hidden = true;
      el.cPrice.textContent = "—";
      el.cDelta.textContent = "—";
      el.cDelta.className = "quote-delta";
      el.stats.innerHTML = "";
      if (candleSeries) candleSeries.setData([]);
      chart && chart.applyOptions({
        watermark: { visible: false },
      });
      return;
    }
    var cls = changeClass(item.ch);
    el.cSymbol.textContent = item.s;
    el.cName.textContent = item.n || "—";
    el.cGroup.hidden = !state.selected;
    el.cGroup.textContent = state.selected ? GROUP_LABEL[state.selected.cat] || "" : "";
    el.cPrice.textContent = priceText(item.p);
    el.cDelta.textContent = signedPct(item.ch);
    el.cDelta.className = "quote-delta " + cls;
    chart && chart.applyOptions({
      watermark: { visible: true, text: item.s, color: "rgba(209, 212, 220, 0.045)", fontSize: 48 },
    });

    var delta = deltaOf(item);
    var stats = [
      { label: "آخرین", value: priceText(item.p), cls: "" },
      { label: "قیمت پایانی", value: priceText(item.c), cls: "" },
      { label: "تغییر", value: signed(delta), cls: cls },
      { label: "حجم", value: window.ZChart ? window.ZChart.fmtVolume(item.v) : nf.format(item.v), cls: "" },
      { label: "ارزش (همت)", value: nf2.format(hemt(item.val)), cls: "" },
      { label: "معاملات", value: nf.format(item.t), cls: "" },
      { label: "کندل آخر", value: "—", cls: "", id: "statLastBar" },
      { label: "شناسه", value: item.i || "—", cls: "" },
    ];
    var html = stats
      .map(function (s) {
        return (
          '<div class="stat"><span>' + s.label + '</span><b' +
          (s.id ? ' id="' + s.id + '"' : "") + ' class="' + s.cls + '">' +
          escapeHtml(s.value) + "</b></div>"
        );
      })
      .join("");
    html +=
      '<div class="stat is-grow"><span>منبع</span><b>TSETMC · به‌روزرسانی ' +
      escapeHtml(whenText(state.data ? state.data.updated : "")) + "</b></div>";
    el.stats.innerHTML = html;
  }

  function showChartState(kind) {
    if (!kind) {
      el.chartState.hidden = true;
      return;
    }
    var copy = {
      loading: ["در حال دریافت تاریخچه قیمت…", "کندل‌ها از TSETMC خوانده می‌شوند."],
      empty: [
        "تاریخچه قیمتی برای این نماد در دسترس نیست",
        "این نماد در بازه اخیر معامله نشده یا دسترسی به TSETMC از شبکه شما مسدود است؛ آمار پایین صفحه معتبر است.",
      ],
      error: ["داده‌های بازار دریافت نشد", "اتصال شبکه را بررسی کنید و دکمه به‌روزرسانی را بزنید."],
    }[kind] || ["", ""];
    el.chartStateTitle.textContent = copy[0];
    el.chartStateSub.textContent = copy[1];
    el.chartState.hidden = false;
  }

  /* ------------------------------------------------------------- theme */
  var STORAGE_KEY = "zq:theme";
  var DARK = "dark";
  var LIGHT = "light";

  function systemPrefersDark() {
    return typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function readStoredTheme() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (err) { return null; }
  }

  function writeStoredTheme(value) {
    try { localStorage.setItem(STORAGE_KEY, value); } catch (err) { /* quota */ }
  }

  function applyTheme(theme) {
    var isLight = theme === LIGHT;
    document.documentElement.setAttribute("data-theme", isLight ? LIGHT : DARK);
    if (el.themeToggle) {
      el.themeToggle.setAttribute("aria-pressed", isLight ? "true" : "false");
      el.themeToggle.title = isLight ? "تغییر تم (به تیره)" : "تغییر تم (به روشن)";
    }
    if (chart) {
      chart.applyOptions({
        layout: {
          background: { type: "solid", color: isLight ? "#f4f5f7" : "#131722" },
          textColor: isLight ? "#1f2328" : "#d1d4dc",
        },
        grid: {
          vertLines: { color: isLight ? "rgba(196, 199, 204, 0.75)" : "rgba(42, 46, 57, 0.75)" },
          horzLines: { color: isLight ? "rgba(196, 199, 204, 0.75)" : "rgba(42, 46, 57, 0.75)" },
        },
        crosshair: {
          vertLine: { color: isLight ? "#8a9098" : "#4a4d57" },
          horzLine: { color: isLight ? "#8a9098" : "#4a4d57" },
        },
        leftPriceScale: { borderColor: isLight ? "#c4c7cc" : "#2a2e39" },
        rightPriceScale: { borderColor: isLight ? "#c4c7cc" : "#2a2e39" },
        timeScale: { borderColor: isLight ? "#c4c7cc" : "#2a2e39" },
      });
    }
    writeStoredTheme(theme);
  }

  function resolveInitialTheme() {
    var stored = readStoredTheme();
    if (stored === LIGHT || stored === DARK) return stored;
    return systemPrefersDark() ? DARK : LIGHT;
  }

  /* ------------------------------------------------------------- selection */
  function selectRow(cat, index) {
    var items = (state.data && state.data.categories[cat]) || [];
    var item = items[index];
    if (!item) return;
    state.selected = { cat: cat, index: index };
    var token = ++state.seq;

    renderDetail(item);
    markSelected();

    var seeded = barsFromCompact(item.h);
    if (seeded.length > 12) {
      showChartState(null);
      applySeries(seeded, true);
    } else {
      showChartState("loading");
      if (candleSeries) candleSeries.setData([]);
    }

    loadHistory(item).then(function (bars) {
      if (token !== state.seq || !bars) {
        if (token === state.seq && !bars && seeded.length <= 12) showChartState("empty");
        return;
      }
      showChartState(null);
      applySeries(bars, seeded.length <= 12);
    });
  }

  function markSelected() {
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

  /* ------------------------------------------------------------- watchlist */
  function filtered(cat) {
    var items = (state.data && state.data.categories[cat.key]) || [];
    var q = normalize(state.query);
    var out = [];
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!q || normalize(item.s).indexOf(q) >= 0 || normalize(item.n).indexOf(q) >= 0) {
        out.push({ item: item, index: i });
      }
    }
    if (state.sort.key) {
      var asc = state.sort.dir === "asc";
      out.sort(function (a, b) {
        var av = state.sort.key === "ch" ? (a.item.ch || 0) : normalize(a.item.s);
        var bv = state.sort.key === "ch" ? (b.item.ch || 0) : normalize(b.item.s);
        if (av < bv) return asc ? -1 : 1;
        if (av > bv) return asc ? 1 : -1;
        return 0;
      });
    }
    return out;
  }

  function rowHtml(catKey, index, item) {
    var cls = changeClass(item.ch);
    var closeCls = changeClass(item.c - item.p);
    return (
      '<button type="button" class="wl-row" data-cat="' + catKey + '" data-index="' + index +
      '" data-sym="' + escapeHtml(item.s) + '" title="' + escapeHtml(item.n) + '">' +
      '<span class="sym">' + escapeHtml(item.s) + "</span>" +
      '<span class="last">' + priceText(item.p) + "</span>" +
      '<span class="close ' + closeCls + '">' + priceText(item.c) + "</span>" +
      '<span class="pct ' + cls + '">' + signedPct(item.ch) + "</span>" +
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
    if (!state.data) return;
    if (state.market === "scanner") {
      renderScannerWatchlist();
      return;
    }
    var cats = CATEGORIES.filter(function (cat) {
      return state.market === "crypto" ? cat.key === "crypto" : cat.key !== "crypto";
    });
    var html = cats.map(groupHtml).join("");
    el.body.innerHTML = html || "";
    var shown = 0;
    cats.forEach(function (cat) { shown += filtered(cat).length; });
    el.count.textContent = nf.format(shown);
    el.empty.hidden = shown !== 0;
    markSelected();
  }

  function renderSortArrows() {
    document.querySelectorAll(".wl-col-sort").forEach(function (btn) {
      var active = state.sort.key === btn.dataset.key;
      btn.setAttribute("aria-sort", active ? state.sort.dir : "none");
      var arrow = btn.querySelector(".wl-sort-arrow");
      if (arrow) arrow.textContent = active ? (state.sort.dir === "asc" ? "▲" : "▼") : "";
    });
  }

  /* ------------------------------------------------------------- loading */
  function renderSkeleton() {
    var rows = "";
    for (var i = 0; i < 14; i += 1) {
      rows +=
        '<div class="wl-row"><span class="sym"><i class="sk" style="width:' +
        (38 + ((i * 13) % 40)) + '%"></i></span><span class="last"><i class="sk" style="width:80%"></i></span>' +
        '<span class="chg"><i class="sk" style="width:70%"></i></span><span class="pct"><i class="sk" style="width:60%"></i></span></div>';
    }
    el.body.innerHTML = rows;
  }

  function load() {
    console.log("[crypto] load() called; market=", state.market);
    el.refresh.classList.add("is-spinning");
    showChartState("loading");
    if (state.market === "scanner") {
      return loadScanner();
    }
    // Crypto market reads its own file so it does not depend on data.json
    // (which is updated manually and may be missing or stale on GitHub).
    if (state.market === "crypto") {
      return loadCryptoOnly().then(function () {
        el.refresh.classList.remove("is-spinning");
      }).catch(function () {
        el.sync.classList.add("is-error");
        el.sync.textContent = "خطا در دریافت داده";
        showChartState("error");
        el.empty.hidden = false;
        el.empty.textContent = "داده‌های ارز دیجیتال دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.";
        el.refresh.classList.remove("is-spinning");
      });
    }
    return fetch("data.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        state.data = data;
        state.limits = {};
        el.sync.classList.remove("is-error");
        el.sync.textContent = "به‌روزرسانی: " + whenText(data.updated);
        renderPulse();
        renderWatchlist();
        // Chart only loads when a symbol is clicked; do not auto-select on page load.
        showChartState(null);
      })
      .catch(function () {
        el.sync.classList.add("is-error");
        el.sync.textContent = "خطا در دریافت داده";
        showChartState("error");
        el.empty.hidden = false;
        el.empty.textContent = "داده‌ای دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.";
      })
      .then(function () {
        el.refresh.classList.remove("is-spinning");
      });
  }

  /* ------------------------------------------------------------- crypto-only load */
  function loadCryptoOnly() {
    console.log("[crypto] loadCryptoOnly() fetching crypto_data.json");
    return fetch("crypto_data.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        console.log("[crypto] fetch response ok=", res.ok, "status=", res.status);
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        console.log("[crypto] parsed data updated=", data.updated, "counts=", JSON.stringify(data.counts), "crypto items=", (data.categories && data.categories.crypto ? data.categories.crypto.length : 0));
        state.data = {
          updated: data.updated,
          source: data.source,
          counts: data.counts,
          categories: data.categories,
        };
        state.limits = {};
        el.sync.classList.remove("is-error");
        el.sync.textContent = "به‌روزرسانی: " + whenText(data.updated);
        renderPulse();
        renderWatchlist();
        // Chart only loads when a symbol is clicked; do not auto-select on page load.
        showChartState(null);
      });
  }

  /* ------------------------------------------------------------- scanner-only load */
  function loadScanner() {
    el.refresh.classList.add("is-spinning");
    showChartState("loading");
    return Promise.all([
      fetch("data.json?v=" + Date.now(), { cache: "no-store" }),
      fetch("crypto_data.json?v=" + Date.now(), { cache: "no-store" }).catch(function () { return { ok: false, json: function () { return null; } }; }),
    ])
      .then(function (responses) {
        var stocksRes = responses[0];
        var cryptoRes = responses[1];
        if (!stocksRes.ok) throw new Error("HTTP " + stocksRes.status);
        return stocksRes.json().then(function (stocksData) {
          var cryptoData = null;
          if (cryptoRes.ok) {
            cryptoData = cryptoRes.json ? cryptoRes.json() : null;
          }
          return { stocks: stocksData, crypto: cryptoData };
        });
      })
      .then(function (result) {
        var stocks = result.stocks;
        var crypto = result.crypto;
        var allItems = [];

        // Collect stocks
        if (stocks && stocks.categories) {
          Object.keys(stocks.categories).forEach(function (catKey) {
            var items = stocks.categories[catKey] || [];
            items.forEach(function (it) {
              var vol = it.v || 0;
              var ch = it.ch || 0;
              var score = vol * 0.4 + ch * 0.6;
              allItems.push({
                s: it.s,
                n: it.n,
                p: it.p,
                c: it.c,
                ch: ch,
                v: vol,
                val: it.val || 0,
                cat: catKey,
                score: score,
              });
            });
          }
        }

        // Collect crypto
        if (crypto && crypto.categories && crypto.categories.crypto) {
          crypto.categories.crypto.forEach(function (it) {
            var vol = it.v || 0;
            var ch = it.ch || 0;
            var score = vol * 0.4 + ch * 0.6;
            allItems.push({
              s: it.s,
              n: it.n,
              p: it.p,
              c: it.c,
              ch: ch,
              v: vol,
              val: it.val || 0,
              cat: "crypto",
              score: score,
            });
          });
        }

        // Sort by score descending
        allItems.sort(function (a, b) { return b.score - a.score; });

        // Take top 50
        allItems = allItems.slice(0, 50);

        // Compute reason
        allItems.forEach(function (it) {
          if (it.score > 1000000) {
            it.reason = "High Volume & Positive Momentum";
          } else if (it.score > 100000) {
            it.reason = "Moderate Volume & Momentum";
          } else if (it.ch > 0) {
            it.reason = "Positive Momentum";
          } else {
            it.reason = "Low Activity";
          }
          it.riskReward = "1:2";
        });

        state.scannerData = allItems;
        state.limits = {};
        el.sync.classList.remove("is-error");
        el.sync.textContent = "اسکنر فرصت‌ها: " + whenText(stocks.updated || "");
        renderScannerWatchlist();
        var first = allItems[0];
        if (first) selectScannerRow(0);
        else showChartState("empty");
      })
      .catch(function () {
        el.sync.classList.add("is-error");
        el.sync.textContent = "خطا در دریافت داده";
        showChartState("error");
        el.empty.hidden = false;
        el.empty.textContent = "داده‌ای دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.";
      })
      .then(function () {
        el.refresh.classList.remove("is-spinning");
      });
  }

  function renderScannerWatchlist() {
    if (!state.scannerData) return;
    var html = "";
    for (var i = 0; i < state.scannerData.length; i += 1) {
      var it = state.scannerData[i];
      var cls = changeClass(it.ch);
      html +=
        '<button type="button" class="wl-row" data-index="' + i +
        '" data-sym="' + escapeHtml(it.s) + '" title="' + escapeHtml(it.n) + '">' +
        '<span class="sym">' + escapeHtml(it.s) + "</span>" +
        '<span class="last">' + priceText(it.p) + "</span>" +
        '<span class="close ' + cls + '">' + priceText(it.c) + "</span>" +
        '<span class="pct ' + cls + '">' + signedPct(it.ch) + "</span>" +
        '<span class="score">' + Math.round(it.score) + "</span>" +
        '<span class="reason">' + escapeHtml(it.reason) + "</span>" +
        '<span class="rr">' + escapeHtml(it.riskReward) + "</span>" +
        "</button>";
    }
    el.body.innerHTML = html;
    el.count.textContent = nf.format(state.scannerData.length);
    el.empty.hidden = state.scannerData.length !== 0;
  }

  function selectScannerRow(index) {
    var items = state.scannerData || [];
    var item = items[index];
    if (!item) return;
    state.selected = { cat: "scanner", index: index };
    var token = ++state.seq;
    renderDetail(item);
    markSelected();
  }

  function renderPulse() {
    if (!state.data || !state.data.categories) return;
    var total = 0;
    var totalValue = 0;
    Object.keys(state.data.categories).forEach(function (key) {
      var items = state.data.categories[key] || [];
      total += items.length;
      items.forEach(function (it) { totalValue += it.val || 0; });
    });
    var cells = document.querySelectorAll(".pulse-cell");
    if (cells.length) {
      cells[0].querySelector("b").textContent = nf.format(total);
      cells[0].querySelector("small").textContent = "نماد";
      if (cells[1]) cells[1].querySelector("b").textContent = nf.format(totalValue);
      if (cells[1]) cells[1].querySelector("small").textContent = "ارزش بازار";
    }
  }

  /* ------------------------------------------------------------- events */
  el.body.addEventListener("click", function (event) {
    var toggle = event.target.closest("[data-toggle]");
    if (toggle) {
      var key = toggle.dataset.toggle;
      var group = toggle.closest(".wl-group");
      if (state.collapsed.has(key)) state.collapsed.delete(key);
      else state.collapsed.add(key);
      if (group) group.setAttribute("data-open", state.collapsed.has(key) ? "false" : "true");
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
      if (state.market === "scanner") {
        selectScannerRow(Number(row.dataset.index));
      } else {
        selectRow(row.dataset.cat, Number(row.dataset.index));
      }
    }
  });

  el.wlCols.addEventListener("click", function (event) {
    var btn = event.target.closest(".wl-col-sort");
    if (!btn) return;
    var key = btn.dataset.key;
    if (state.sort.key === key) {
      state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
    } else {
      state.sort.key = key;
      state.sort.dir = "asc";
    }
    renderSortArrows();
    renderWatchlist();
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

  document.querySelectorAll(".tf").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (btn.dataset.tf === state.tf) return;
      state.tf = btn.dataset.tf;
      document.querySelectorAll(".tf").forEach(function (b) {
        var on = b.dataset.tf === state.tf;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (state.series.length) applySeries(state.series, false);
    });
  });

  document.querySelectorAll(".seg-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.mode = btn.dataset.mode;
      document.querySelectorAll(".seg-btn").forEach(function (b) {
        var on = b.dataset.mode === state.mode;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      // Lightweight Charts uses separate series types; for now keep candlestick series
      // and apply the mode via series options where supported.
      if (candleSeries) {
        if (state.mode === "line") {
          // Not directly supported on candlestick series; keep candles but note intent
        }
      }
    });
  });

  // Drawing toolbar buttons
  document.querySelectorAll(".drawing-tool-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var tool = btn.dataset.tool;
      setDrawingTool(tool);
    });
  });

  el.resetView.addEventListener("click", function () {
    if (chart) chart.fitContent();
  });

  el.refresh.addEventListener("click", function () { load(); });

  el.langToggle.addEventListener("click", function () {
    var next = CURRENT_LANG === "fa" ? "en" : "fa";
    setLang(next);
    var lbl = document.getElementById("langLabel");
    if (lbl) lbl.textContent = next === "fa" ? "fa/en" : "en/fa";
  });

  el.scannerToggle.addEventListener("click", function () {
    state.market = "scanner";
    el.scannerToggle.setAttribute("aria-pressed", "true");
    el.marketToggle.setAttribute("aria-pressed", "false");
    el.marketToggle.title = "بازار: سهام (ایران)";
    loadScanner();
  });

  el.marketToggle.addEventListener("click", function () {
    var next = state.market === "stocks" ? "crypto" : "stocks";
    state.market = next;
    el.marketToggle.setAttribute("aria-pressed", next === "crypto" ? "true" : "false");
    el.marketToggle.title = next === "crypto" ? "بازار: ارز دیجیتال" : "بازار: سهام (ایران)";
    if (next === "crypto") {
      loadCryptoOnly().then(function () {
        // Chart only loads when a symbol is clicked; do not auto-select on tab switch.
        showChartState(null);
      });
    } else {
      load().then(function () {
        // Chart only loads when a symbol is clicked; do not auto-select on tab switch.
        showChartState(null);
      });
    }
  });

  // Category tabs (Stocks, Funds, Gold, Options, Crypto, Forex/America).
  // Only "stocks" and "crypto" are backed by data files; the rest show nothing yet.
  document.querySelectorAll(".cat-tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      var key = tab.dataset.cat;
      console.log("[crypto] cat-tab clicked:", key);
      // Update active tab styling
      document.querySelectorAll(".cat-tab").forEach(function (t) {
        var on = t.dataset.cat === key;
        t.classList.toggle("is-active", on);
        t.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (key === "crypto") {
        state.market = "crypto";
        el.marketToggle.setAttribute("aria-pressed", "true");
        el.marketToggle.title = "بازار: ارز دیجیتال";
        loadCryptoOnly().then(function () {
          showChartState(null);
        });
      } else if (key === "stocks") {
        state.market = "stocks";
        el.marketToggle.setAttribute("aria-pressed", "false");
        el.marketToggle.title = "بازار: سهام (ایران)";
        load().then(function () {
          showChartState(null);
        });
      } else {
        state.market = key;
        renderWatchlist();
        showChartState(null);
      }
    });
  });

  el.replayToggle.addEventListener("click", function () {
    if (state.replay.active) {
      stopReplay();
    } else {
      enterReplay();
    }
  });

  el.replayPlay.addEventListener("click", function () { playReplay(); });

  el.replayStop.addEventListener("click", function () { stopReplay(); });

  el.expand.addEventListener("click", function () {
    if (!document.fullscreenElement) {
      if (el.chartPanel.requestFullscreen) el.chartPanel.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  });

  document.addEventListener("fullscreenchange", function () {
    window.setTimeout(function () {
      if (chart) chart.applyOptions({
        width: el.chartPanel.clientWidth,
        height: el.chartPanel.clientHeight,
      });
    }, 60);
  });

  // Resize chart when container size changes
  var ro = null;
  if (globalThis.ResizeObserver) {
    ro = new ResizeObserver(function () {
      if (chart) {
        var rect = document.getElementById("lightweight-charts-container").getBoundingClientRect();
        chart.applyOptions({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(document.getElementById("lightweight-charts-container"));
  }

  function openWatchlist() {
    el.watchlist.classList.add("is-open");
    el.scrim.hidden = false;
    window.requestAnimationFrame(function () { el.scrim.classList.add("is-open"); });
  }
  function closeWatchlist() {
    el.watchlist.classList.remove("is-open");
    el.scrim.classList.remove("is-open");
    window.setTimeout(function () {
      if (!el.watchlist.classList.contains("is-open")) el.scrim.hidden = true;
    }, 220);
  }

  el.wlToggle.addEventListener("click", openWatchlist);
  el.wlClose.addEventListener("click", closeWatchlist);
  el.scrim.addEventListener("click", closeWatchlist);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeWatchlist();
  });

  /* ============================================================================
     Watchlist column sorting (legacy)
     ============================================================================ */
  var sortCols = document.querySelectorAll(".sort-col");
  var sortState = {};

  sortCols.forEach(function (col) {
    col.addEventListener("click", function () {
      var key = col.dataset.sort;
      var dir = sortState[key] === "asc" ? "desc" : "asc";
      sortState = {};
      sortState[key] = dir;

      sortCols.forEach(function (c) {
        var arrow = c.querySelector(".sort-arrow");
        if (c.dataset.sort === key) {
          arrow.className = "sort-arrow " + (dir === "asc" ? "asc" : "desc");
        } else {
          arrow.className = "sort-arrow";
        }
      });

      applyWatchlistSort(key, dir);
    });
  });

  function applyWatchlistSort(key, dir) {
    if (!state.data) return;
    var multiplier = dir === "asc" ? 1 : -1;

    Object.keys(state.data.categories).forEach(function (catKey) {
      var group = state.data.categories[catKey];
      if (!Array.isArray(group)) return;
      group.sort(function (a, b) {
        var av, bv;
        switch (key) {
          case "symbol": av = (a.s || "").toLowerCase(); bv = (b.s || "").toLowerCase(); break;
          case "last": av = a.p || 0; bv = b.p || 0; break;
          case "close": av = a.c || 0; bv = b.c || 0; break;
          case "volume": av = a.v || 0; bv = b.v || 0; break;
          case "change": av = a.ch || 0; bv = b.ch || 0; break;
          default: av = 0; bv = 0;
        }
        if (av < bv) return -1 * multiplier;
        if (av > bv) return 1 * multiplier;
        return 0;
      });
    });

    var keep = state.selected;
    renderWatchlist();
    if (keep && (state.data.categories[keep.cat] || [])[keep.index]) {
      selectRow(keep.cat, keep.index);
    }
  }

  /* ------------------------------------------------------------- boot */
  renderSkeleton();
  initChart();
  applyTheme(resolveInitialTheme());
  load();

  // Small debug handle (handy in devtools and for the smoke test).
  window.Zarquant = { state: state, chart: chart, select: selectRow, reload: load };
})();
