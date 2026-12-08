/* ============================================================================
   Zarquant — Translations (فارسی / English)
   ========================================================================== */
var TRANSLATIONS = {
  fa: {
    watchlist: "واچ‌لیست",
    watchlist_title: "واچ‌لیست بازار",
    search_symbol: "جستجوی نماد",
    symbol: "نماد",
    price: "قیمت",
    close: "پایانی",
    change: "تغییر",
    volume: "حجم",
    market_cap: "ارزش بازار",
    trades: "معاملات",
    updating: "به‌روزرسانی",
    updated_at: "آخرین به‌روزرسانی",
    no_data: "داده‌ای یافت نشد",
    select_symbol: "یک نماد را انتخاب کنید",
    chart_title: "نمودار نماد انتخاب‌شده",
    watchlist_empty: "نمادی پیدا نشد",
    more: "نمایش بیشتر",
    crypto_tab: "ارز دیجیتال",
    stocks_tab: "سهام",
    funds_tab: "صندوق‌ها",
    gold_tab: "طلا و ارز",
    options_tab: "اختیار",
    forex_tab: "فراکس / آمریکا",
    market_switch: "تغییر بازار",
    refresh: "به‌روزرسانی",
    sync_error: "خطا در دریافت داده",
    loading: "در حال بارگذاری…",
    time_1d: "1D",
    time_1w: "1W",
    time_1m: "1M",
    time_3m: "3M",
    time_6m: "6M",
    time_12m: "12M",
    time_1h: "1h",
    time_4h: "4h",
    time_15m: "15m",
    time_5m: "5m",
    time_1m: "1m",
    lang_fa: "فارسی",
    lang_en: "English",
  },
  en: {
    watchlist: "Watchlist",
    watchlist_title: "Market Watchlist",
    search_symbol: "Search symbol",
    symbol: "Symbol",
    price: "Price",
    close: "Close",
    change: "Change",
    volume: "Volume",
    market_cap: "Market Cap",
    trades: "Trades",
    updating: "Updating",
    updated_at: "Last updated",
    no_data: "No data found",
    select_symbol: "Select a symbol",
    chart_title: "Selected Symbol Chart",
    watchlist_empty: "No symbols found",
    more: "Show more",
    crypto_tab: "Crypto",
    stocks_tab: "Stocks",
    funds_tab: "Funds",
    gold_tab: "Gold & FX",
    options_tab: "Options",
    forex_tab: "Forex / USA",
    market_switch: "Switch Market",
    refresh: "Refresh",
    sync_error: "Error loading data",
    loading: "Loading…",
    time_1d: "1D",
    time_1w: "1W",
    time_1m: "1M",
    time_3m: "3M",
    time_6m: "6M",
    time_12m: "12M",
    time_1h: "1h",
    time_4h: "4h",
    time_15m: "15m",
    time_5m: "5m",
    time_1m: "1m",
    lang_fa: "فارسی",
    lang_en: "English",
  }
};

var CURRENT_LANG = "fa";

function t(key) {
  return TRANSLATIONS[CURRENT_LANG][key] || key;
}

function setLang(lang) {
  CURRENT_LANG = lang;
  document.documentElement.setAttribute("lang", lang);
  document.documentElement.setAttribute("dir", lang === "fa" ? "rtl" : "ltr");
  document.body.setAttribute("data-lang", lang);
  localStorage.setItem("zq:lang", lang);
  renderTranslatedTexts();
  if (typeof renderWatchlist === "function") renderWatchlist();
  if (typeof renderDetail === "function" && typeof state !== "undefined" && state.selected && state.data) {
    var selectedItems = state.data.categories[state.selected.cat] || [];
    renderDetail(selectedItems[state.selected.index] || null);
  }
}

function initLang() {
  var stored = localStorage.getItem("zq:lang");
  if (stored === "en" || stored === "fa") {
    CURRENT_LANG = stored;
  } else if (navigator.language && navigator.language.startsWith("en")) {
    CURRENT_LANG = "en";
  }
  document.documentElement.setAttribute("lang", CURRENT_LANG);
  document.documentElement.setAttribute("dir", CURRENT_LANG === "fa" ? "rtl" : "ltr");
  document.body.setAttribute("data-lang", CURRENT_LANG);
}

function renderTranslatedTexts() {
  document.querySelectorAll("[data-i18n]").forEach(function (el) {
    var key = el.getAttribute("data-i18n");
    el.textContent = t(key);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) {
    var key = el.getAttribute("data-i18n-placeholder");
    el.placeholder = t(key);
  });
  document.querySelectorAll("[data-i18n-title]").forEach(function (el) {
    var key = el.getAttribute("data-i18n-title");
    el.title = t(key);
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach(function (el) {
    var key = el.getAttribute("data-i18n-aria-label");
    el.setAttribute("aria-label", t(key));
  });
}
