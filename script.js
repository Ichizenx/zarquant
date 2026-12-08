/* ============================================================================
   Zarquant app — data loading, watchlist, selection, history cache, chrome.
   ========================================================================== */
(function () {
  "use strict";

  var CATEGORIES = [
    { key: "stocks", label: "بورس تهران" },
    { key: "farabourse", label: "فرابورس" },
    { key: "baseMarket", label: "بازار پایه" },
    { key: "goldFunds", label: "صندوق‌های طلا" },
    { key: "fixedIncomeFunds", label: "صندوق‌های درآمد ثابت" },
    { key: "otherFunds", label: "سایر صندوق‌ها" },
    { key: "optionsCall", label: "اختیار خرید" },
    { key: "optionsPut", label: "اختیار فروش" },
    { key: "options", label: "اختیار معامله (نوع نامشخص)" },
    { key: "bonds", label: "اوراق بدهی" },
    { key: "rights", label: "حق تقدم" },
    { key: "futures", label: "قراردادهای آتی" },
    { key: "commodities", label: "کالا" },
    { key: "energy", label: "بورس انرژی" },
    { key: "housing", label: "تسهیلات مسکن" },
    { key: "other", label: "سایر ابزارها" },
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
    market: "stocks", // Start with the Iranian market; crypto remains available via the market toggle.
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
      speed: 500,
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
    replayBack: $("#replayBack"),
    replayForward: $("#replayForward"),
    replaySpeed: $("#replaySpeed"),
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

  var chart = null;
  var candleSeries = null;

  function initChart() {
    var container = document.getElementById("lightweight-charts-container");
    if (!container) return;
    if (!lc || typeof lc.createChart !== "function") {
      showChartState("error");
      if (el.chartStateTitle) el.chartStateTitle.textContent = "کتابخانه نمودار بارگذاری نشد";
      if (el.chartStateSub) el.chartStateSub.textContent = "اتصال به CDN را بررسی و صفحه را تازه‌سازی کنید.";
      return;
    }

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

    chart.subscribeCrosshairMove(function (param) {
      if (!param || !param.seriesData || !candleSeries) {
        renderLegend(null);
        return;
      }
      var barData = typeof param.seriesData.get === "function"
        ? param.seriesData.get(candleSeries)
        : param.seriesData[candleSeries.seriesId ? candleSeries.seriesId() : null];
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

      if (state.replay.selecting && state.replay.fullBars) {
        var idx = state.replay.fullBars.findIndex(function (b) {
          return String(b.time) === String(barData.time);
        });
        if (idx >= 0 && idx !== state.replay.startIndex) {
          state.replay.startIndex = idx;
          if (el.replayHint) {
            el.replayHint.textContent = "شروع: " + barData.time + " (برای تأیید کلیک کنید)";
            el.replayHint.className = "replay-hint is-warning";
          }
        }
      }
    });

    chart.subscribeClick(function (param) {
      if (!state.replay.selecting || !state.replay.fullBars || !param || !param.seriesData || !candleSeries) return;
      var barData = typeof param.seriesData.get === "function"
        ? param.seriesData.get(candleSeries)
        : param.seriesData[candleSeries.seriesId ? candleSeries.seriesId() : null];
      if (!barData) return;
      var idx = state.replay.fullBars.findIndex(function (b) {
        return String(b.time) === String(barData.time);
      });
      if (idx >= 0) state.replay.startIndex = idx;
      selectStart();
    });
  }

  function applySeries(bars, reset) {
    state.series = bars || [];
    var rolled = aggregate(state.series, state.tf);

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

    state.replay.fullBars = lcBars;
    if (state.replay.active) applyReplayBars(state.replay.playIndex);

    if (reset && chart) {
      chart.timeScale().fitContent();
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
    var playing = !!state.replay.timer;
    if (el.replayToggle) el.replayToggle.setAttribute("aria-pressed", active ? "true" : "false");
    if (el.replayControls) el.replayControls.hidden = !active;
    if (el.replayPlay) {
      el.replayPlay.hidden = !active || selecting;
      el.replayPlay.textContent = playing ? "Ⅱ" : "▶";
      el.replayPlay.title = playing ? "مکث بازپخش" : "ادامه بازپخش";
      el.replayPlay.setAttribute("aria-label", playing ? "مکث بازپخش" : "ادامه بازپخش");
    }
    if (el.replayBack) el.replayBack.hidden = !active || selecting;
    if (el.replayForward) el.replayForward.hidden = !active || selecting;
    if (el.replaySpeed) {
      el.replaySpeed.hidden = !active || selecting;
      el.replaySpeed.value = String(state.replay.speed);
    }
    if (el.replayStop) el.replayStop.hidden = !active;
    if (el.replayHint) el.replayHint.hidden = !active;
    if (!active && el.replayHint) {
      el.replayHint.textContent = "کندل شروع را انتخاب کنید";
      el.replayHint.className = "replay-hint";
    }
  }

  function clearReplayTimer() {
    if (state.replay.timer) {
      window.clearInterval(state.replay.timer);
      state.replay.timer = null;
    }
  }

  function resetReplay() {
    clearReplayTimer();
    state.replay.active = false;
    state.replay.selecting = false;
    state.replay.startIndex = 0;
    state.replay.playIndex = 0;
    state.replay.fullBars = [];
    replayUI();
  }

  function applyReplayBars(endIndex) {
    if (!state.replay.fullBars || !state.replay.fullBars.length || !candleSeries) return;
    var len = state.replay.fullBars.length;
    endIndex = Math.max(state.replay.startIndex, Math.min(len - 1, Number(endIndex) || 0));
    candleSeries.setData(state.replay.fullBars.slice(0, endIndex + 1));
    state.replay.playIndex = endIndex;
    if (chart) chart.timeScale().fitContent();
    if (el.replayHint) {
      var b = state.replay.fullBars[endIndex];
      el.replayHint.textContent = "نمایش تا " + (b ? b.time : "—") +
        " · " + (endIndex + 1) + "/" + len;
      el.replayHint.className = "replay-hint is-ok";
    }
  }

  function enterReplay() {
    if (!state.replay.fullBars || state.replay.fullBars.length === 0) {
      showChartState("error");
      if (el.empty) {
        el.empty.hidden = false;
        el.empty.textContent = "داده‌ای برای بازپخش وجود ندارد؛ یک نماد انتخاب کنید.";
      }
      return;
    }
    clearReplayTimer();
    state.replay.active = true;
    state.replay.selecting = true;
    state.replay.startIndex = 0;
    state.replay.playIndex = 0;
    if (candleSeries) candleSeries.setData(state.replay.fullBars);
    if (chart) chart.timeScale().fitContent();
    if (el.replayHint) {
      el.replayHint.textContent = "روی کندل شروع کلیک کنید";
      el.replayHint.className = "replay-hint";
    }
    replayUI();
  }

  function selectStart() {
    if (!state.replay.selecting) return;
    state.replay.selecting = false;
    state.replay.playIndex = state.replay.startIndex;
    applyReplayBars(state.replay.startIndex);
    replayUI();
  }

  function pauseReplay() {
    clearReplayTimer();
    replayUI();
  }

  function playReplay() {
    if (!state.replay.active || state.replay.selecting || state.replay.timer) return;
    var len = state.replay.fullBars ? state.replay.fullBars.length : 0;
    if (!len) return;
    if (state.replay.playIndex >= len - 1) {
      applyReplayBars(state.replay.startIndex);
    }
    state.replay.timer = window.setInterval(function () {
      if (state.replay.playIndex >= len - 1) {
        pauseReplay();
        return;
      }
      applyReplayBars(state.replay.playIndex + 1);
      if (state.replay.playIndex >= len - 1) pauseReplay();
    }, state.replay.speed);
    replayUI();
  }

  function stepReplay(direction) {
    if (!state.replay.active || state.replay.selecting) return;
    pauseReplay();
    var next = state.replay.playIndex + direction;
    applyReplayBars(next);
    replayUI();
  }

  function stopReplay() {
    clearReplayTimer();
    if (!state.replay.active) {
      replayUI();
      return;
    }
    state.replay.active = false;
    state.replay.selecting = false;
    if (candleSeries && state.replay.fullBars) {
      candleSeries.setData(state.replay.fullBars);
    }
    if (chart) chart.timeScale().fitContent();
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
    resetReplay();
    state.selected = { cat: cat, index: index };
    var token = ++state.seq;

    renderDetail(item);
    markSelected();

    var seeded = compactToBars(item.h);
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
    if (state.sort.key || state.market === "scanner") {
      var sortKey = state.market === "scanner" ? "scanScore" : state.sort.key;
      var asc = state.market === "scanner" ? false : state.sort.dir === "asc";
      out.sort(function (a, b) {
        var av = sortKey === "ch" || sortKey === "p" || sortKey === "c"
          ? Number(a.item[sortKey]) : sortKey === "scanScore" ? a.item.scanScore : normalize(a.item.s);
        var bv = sortKey === "ch" || sortKey === "p" || sortKey === "c"
          ? Number(b.item[sortKey]) : sortKey === "scanScore" ? b.item.scanScore : normalize(b.item.s);
        var aMissing = av == null || !Number.isFinite(av);
        var bMissing = bv == null || !Number.isFinite(bv);
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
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
      '<span class="sym"><b class="sym-ticker">' + escapeHtml(item.s) + '</b><small class="sym-name">' + escapeHtml(item.n || item.s) + '</small>' +
      (state.market === "scanner" && item.scanScore != null
        ? '<small class="scan-score" title="امتیاز نسبی بر پایه داده‌های موجود بازار">' + Math.round(item.scanScore) + '</small>'
        : "") + "</span>" +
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
    el.refresh.classList.add("is-spinning");
    showChartState("loading");
    var task = state.market === "crypto"
      ? loadCryptoOnly()
      : state.market === "scanner"
        ? loadScanner()
        : loadStocks();
    return task.then(function () {
      el.refresh.classList.remove("is-spinning");
    }).catch(function (error) {
      console.error("[zarquant] market data load failed:", error);
      el.sync.classList.add("is-error");
      el.sync.textContent = "خطا در دریافت داده";
      showChartState("error");
      el.empty.hidden = false;
      el.empty.textContent = state.market === "crypto"
        ? "داده‌های ارز دیجیتال دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید."
        : "داده‌های بازار سهام دریافت نشد؛ فایل data.json و اتصال را بررسی کنید.";
      el.refresh.classList.remove("is-spinning");
    });
  }

  function loadCryptoOnly() {
    resetReplay();
    return fetch("crypto_data.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("crypto_data.json HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.categories || !Array.isArray(data.categories.crypto)) {
          throw new Error("Invalid crypto data schema");
        }
        state.market = "crypto";
        state.data = {
          updated: data.updated || data.last_updated || "",
          source: data.source || "Crypto market data",
          counts: data.counts || { crypto: data.categories.crypto.length },
          categories: data.categories,
        };
        state.selected = null;
        state.seq += 1;
        state.series = [];
        state.limits = {};
        if (candleSeries) candleSeries.setData([]);
        renderDetail(null);
        el.sync.classList.remove("is-error");
        el.sync.textContent = "به‌روزرسانی: " + whenText(state.data.updated);
        renderWatchlist();
        showChartState(null);
      });
  }

  function normalizeStockPayload(data) {
    if (!data || typeof data !== "object") throw new Error("Invalid stock data");
    var legacySyntheticHistory = /BrsApi/i.test(String(data.source || ""));
    var categories = data.categories && typeof data.categories === "object" ? data.categories : null;
    if (!categories && Array.isArray(data.symbols)) {
      categories = {
        stocks: data.symbols.map(function (row) {
          return {
            s: row.s || row.symbol || row.ticker || "",
            n: row.n || row.name || row.company || "",
            p: Number(row.p != null ? row.p : row.last != null ? row.last : row.price) || 0,
            c: Number(row.c != null ? row.c : row.close) || 0,
            ch: Number(row.ch != null ? row.ch : row.change) || 0,
            v: Number(row.v != null ? row.v : row.volume) || 0,
            val: Number(row.val != null ? row.val : row.value) || 0,
            t: Number(row.t != null ? row.t : row.trades) || 0,
            i: row.i || row.isin || "",
            k: String(row.k || row.insCode || row.id || ""),
            h: !legacySyntheticHistory && Array.isArray(row.h) ? row.h : !legacySyntheticHistory && Array.isArray(row.history) ? row.history.map(function (bar) {
              return { t: bar.t || bar.time, o: bar.o || bar.open, h: bar.h || bar.high, l: bar.l || bar.low, c: bar.c || bar.close, v: bar.v || bar.volume || 0 };
            }) : [],
          };
        })
      };
    }
    if (!categories) throw new Error("data.json has no categories or symbols array");

    // Backward compatibility while the new full-market feed is being populated.
    categories = Object.assign({}, categories);
    if (Array.isArray(categories.funds)) {
      var legacyFunds = categories.funds;
      var fixedIncome = [];
      var otherFunds = [];
      legacyFunds.forEach(function (row) {
        var fundName = normalize((row && (row.n || row.name)) || "");
        if (fundName.indexOf("درآمد ثابت") >= 0 || fundName.indexOf("ثابت") >= 0) fixedIncome.push(row);
        else otherFunds.push(row);
      });
      categories.fixedIncomeFunds = (categories.fixedIncomeFunds || []).concat(fixedIncome);
      categories.otherFunds = (categories.otherFunds || []).concat(otherFunds);
    }
    if (Array.isArray(categories.goldFunds)) {
      var verifiedGold = [];
      categories.goldFunds.forEach(function (row) {
        var goldName = normalize((row && (row.n || row.name)) || "");
        if (goldName.indexOf("طلا") >= 0) verifiedGold.push(row);
        else (categories.stocks = categories.stocks || []).push(row);
      });
      categories.goldFunds = verifiedGold;
    }
    var normalized = {};
    CATEGORIES.forEach(function (cat) {
      var rows = Array.isArray(categories[cat.key]) ? categories[cat.key] : [];
      normalized[cat.key] = rows.map(function (row) {
        row = row || {};
        return {
          s: String(row.s || row.symbol || row.ticker || ""),
          n: String(row.n || row.name || row.company || ""),
          p: Number(row.p != null ? row.p : row.last != null ? row.last : row.price) || 0,
          c: Number(row.c != null ? row.c : row.close) || 0,
          ch: Number(row.ch != null ? row.ch : row.change) || 0,
          v: Number(row.v != null ? row.v : row.volume) || 0,
          val: Number(row.val != null ? row.val : row.value) || 0,
          t: Number(row.t != null ? row.t : row.trades) || 0,
          i: row.i || row.isin || "",
          k: String(row.k || row.insCode || row.id || ""),
          h: !legacySyntheticHistory && Array.isArray(row.h) ? row.h : !legacySyntheticHistory && Array.isArray(row.history) ? row.history.map(function (bar) {
            return { t: bar.t || bar.time, o: bar.o || bar.open, h: bar.h || bar.high, l: bar.l || bar.low, c: bar.c || bar.close, v: bar.v || bar.volume || 0 };
          }) : [],
        };
      }).filter(function (row) { return row.s; });
    });
    return {
      updated: data.updated || data.last_updated || "",
      source: data.source || "Iran market data",
      counts: data.counts || {},
      categories: normalized,
    };
  }

  function loadStocks() {
    resetReplay();
    return fetch("data.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("data.json HTTP " + res.status);
        return res.json();
      })
      .then(function (raw) {
        var data = normalizeStockPayload(raw);
        state.data = data;
        state.selected = null;
        state.seq += 1;
        state.series = [];
        state.limits = {};
        if (candleSeries) candleSeries.setData([]);
        renderDetail(null);
        el.sync.classList.remove("is-error");
        el.sync.textContent = "به‌روزرسانی: " + whenText(data.updated);
        renderWatchlist();
        showChartState(null);
      });
  }

  function rankPercentiles(items, field) {
    var values = items.map(function (item) {
      var value = Number(item[field]);
      return Number.isFinite(value) && value > 0 ? value : null;
    }).filter(function (value) { return value != null; }).sort(function (a, b) { return a - b; });
    var ranks = new Map();
    values.forEach(function (value, index) {
      if (!ranks.has(value)) ranks.set(value, (index + 1) / values.length * 100);
    });
    return function (item) {
      var value = Number(item[field]);
      return Number.isFinite(value) && value > 0 && ranks.has(value) ? ranks.get(value) : null;
    };
  }

  function buildScannerScores(data) {
    var items = [];
    CATEGORIES.forEach(function (cat) {
      if (cat.key === "crypto") return;
      (data.categories[cat.key] || []).forEach(function (item) { items.push(item); });
    });
    var rankValue = rankPercentiles(items, "val");
    var rankVolume = rankPercentiles(items, "v");
    var rankTrades = rankPercentiles(items, "t");
    var changes = items.map(function (item) {
      var value = Number(item.ch);
      return Number.isFinite(value) ? value : null;
    }).filter(function (value) { return value != null; }).sort(function (a, b) { return a - b; });
    function changeRank(item) {
      var value = Number(item.ch);
      if (!Number.isFinite(value) || !changes.length) return null;
      var first = changes.findIndex(function (entry) { return entry >= value; });
      return (Math.max(0, first) + 1) / changes.length * 100;
    }
    items.forEach(function (item) {
      var parts = [
        { value: rankValue(item), weight: 35 },
        { value: rankVolume(item), weight: 20 },
        { value: rankTrades(item), weight: 15 },
        { value: changeRank(item), weight: 30 },
      ].filter(function (part) { return part.value != null && Number.isFinite(part.value); });
      var totalWeight = parts.reduce(function (sum, part) { return sum + part.weight; }, 0);
      item.scanScore = totalWeight
        ? Math.round(parts.reduce(function (sum, part) { return sum + part.value * part.weight; }, 0) / totalWeight * 10) / 10
        : null;
    });
    return items.length;
  }

  function loadScanner() {
    state.market = "scanner";
    return loadStocks().then(function () {
      state.market = "scanner";
      var total = buildScannerScores(state.data);
      state.sort = { key: "scanScore", dir: "desc" };
      renderSortArrows();
      renderWatchlist();
      el.sync.textContent = "اسکن بازار: رتبه‌بندی " + nf.format(total) +
        " نماد بر اساس ارزش، حجم، معاملات و تغییر قیمت (امتیاز نسبی)";
    });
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
      selectRow(row.dataset.cat, Number(row.dataset.index));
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
      resetReplay();
      state.tf = btn.dataset.tf;
      document.querySelectorAll(".tf").forEach(function (b) {
        var on = b.dataset.tf === state.tf;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (state.series.length) applySeries(state.series, false);
    });
  });

  el.resetView.addEventListener("click", function () {
    if (chart) chart.timeScale().fitContent();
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
    load();
  });

  el.marketToggle.addEventListener("click", function () {
    var next = state.market === "crypto" ? "stocks" : "crypto";
    state.market = next;
    el.scannerToggle.setAttribute("aria-pressed", "false");
    el.marketToggle.setAttribute("aria-pressed", next === "crypto" ? "true" : "false");
    el.marketToggle.title = next === "crypto" ? "بازار: ارز دیجیتال" : "بازار: سهام (ایران)";
    load();
  });

  document.querySelectorAll(".cat-tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      var key = tab.dataset.cat;
      console.log("[crypto] cat-tab clicked:", key);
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

  if (el.replayToggle) el.replayToggle.addEventListener("click", function () {
    if (state.replay.active) stopReplay();
    else enterReplay();
  });
  if (el.replayPlay) el.replayPlay.addEventListener("click", function () {
    if (state.replay.timer) pauseReplay();
    else playReplay();
  });
  if (el.replayStop) el.replayStop.addEventListener("click", function () { stopReplay(); });
  if (el.replayBack) el.replayBack.addEventListener("click", function () { stepReplay(-1); });
  if (el.replayForward) el.replayForward.addEventListener("click", function () { stepReplay(1); });
  if (el.replaySpeed) el.replaySpeed.addEventListener("change", function () {
    var speed = Number(el.replaySpeed.value);
    if ([1000, 500, 250, 100].indexOf(speed) < 0) return;
    state.replay.speed = speed;
    if (state.replay.timer) {
      pauseReplay();
      playReplay();
    }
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
      if (chart) chart.applyOptions({
        width: el.chartPanel.clientWidth,
        height: el.chartPanel.clientHeight,
      });
    }, 60);
  });

  var ro = null;
  var chartContainer = document.getElementById("lightweight-charts-container");
  if (chartContainer && typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(function () {
      if (chart) {
        var rect = chartContainer.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) chart.applyOptions({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(chartContainer);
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

  /* ------------------------------------------------------------- boot */
  if (typeof initLang === "function") initLang();
  renderSkeleton();
  initChart();
  applyTheme(resolveInitialTheme());
  load();

  window.Zarquant = {
    state: state,
    chart: chart,
    select: selectRow,
    reload: load,
    refreshUI: function () {
      renderWatchlist();
      if (state.selected && state.data) {
        var items = state.data.categories[state.selected.cat] || [];
        renderDetail(items[state.selected.index] || null);
      }
    }
  };
})();