/* KRONOS PRO · Dual-window 📊 Charts workspace.
 *
 * Two TradingView-Lightweight-Charts panes on one synced time axis:
 *   LEFT  - 90 trading days of real spot candles + causal overlays + RSI(14) sub-pane
 *   RIGHT - the auto-selected ITM option: real contract candles, option VWAP/POC/OR,
 *           and the live option-math card (origin, travel, exit ladder, sizing).
 *
 * Data comes only from /api/charts/spot-90d and /api/charts/auto-itm-option.
 * When a payload reports available:false the pane says exactly why - it never
 * draws a placeholder candle.
 */
(function () {
  "use strict";

  var WS = null, READY = false, BUSY = false, PENDING = false;
  var S = { symbol: "NIFTY", tf: "5m", side: "AUTO", follow: true, open: false, expiry: "" };
  var C = { spot: null, rsi: null, opt: null };
  var SER = {}, OPT = {}, OPT_SER = {};
  var DATA = null, ODATA = null;
  var SYNCING = false, TIMER = null, CLOSE_TIMER = null;
  // The viewport belongs to the trader, not to the 5 s refresh.  A range is
  // captured before every setData and restored after it; only a symbol / TF /
  // expiry change (or the Fit button) ever re-fits the chart.
  var RANGES = { spot: null, opt: null };
  var NEEDS_FIT = { spot: true, opt: true };
  // The signal band is a preference, not a fixture: on a short laptop screen
  // the trader can fold it away and give the candles the room back.
  var SIG_OPEN = true;
  try { SIG_OPEN = localStorage.getItem("kronos.cwsSignals") !== "0"; } catch (e) {}
  var OI_TAPE = null;
  // ADR bands are TODAY's levels; drawn across 90 days they read as months-old
  // support/resistance, so the layer starts off and is one click away.
  var LAYERS = { box: true, trend: true, half: false, ut: false, vwap: true, adr: false, rnd: true,
    phase: true, rev: true, oi: true, struct: true, idx: true, ob: true };
  // Held structure colour: 1 = trend up, -1 = trend down, 0 = no trend yet.
  // Inside the chop the colour never flips; only a confirmed break/rejection
  // changes it.
  var STATE_COL = {
    "1": { up: "#26a69a", down: "#1b7a70", border: "#2bbbad", wick: "#2bbbad" },
    "-1": { up: "#a63a39", down: "#ef5350", border: "#ff6b6b", wick: "#ff6b6b" },
    "0": { up: "#64748b", down: "#475569", border: "#7c8aa0", wick: "#7c8aa0" }
  };

  var COL = {
    green: "#2e9e44", mid: "#111827", pink: "#e91e63",
    vwap: "#38bdf8", trend: "#22c55e", ut: "#f59e0b", adr: "#a855f7",
    rnd: "#64748b", rsi: "#22c55e", rsiMa: "#3b82f6", bear: "#ef5350"
  };

  function $(sel) { return document.querySelector(sel); }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  // Indian digit grouping everywhere: 25,349.65 - never 25349.65.  A value
  // that rounds to zero is printed without a minus sign (-0.00 reads wrong).
  function num(v, d) {
    d = (d === undefined) ? 2 : d;
    if (v === null || v === undefined || v === "" || !isFinite(+v)) return "—";
    var n = +v;
    if (Math.abs(n) < Math.pow(10, -d) * 0.5) n = 0;
    return n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function inr(v) {
    if (v === null || v === undefined || v === "" || !isFinite(+v)) return "—";
    var n = +v;
    if (Math.abs(n) < 0.5) n = 0;
    return (n < 0 ? "−₹" : "₹") + Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });
  }
  function signed(v, d) {
    if (v === null || v === undefined || !isFinite(+v)) return "—";
    var s = num(v, d);
    return (+v > 0 ? "+" : "") + s;
  }
  function pts(v, d) {
    if (v === null || v === undefined || !isFinite(+v)) return "—";
    return num(v, d === undefined ? 1 : d) + " pts";
  }
  function dateLabel(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return String(iso || "—");
    var d = new Date(iso + "T00:00:00");
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  }
  function grade(ok, text) {
    return el("span", "cwsChip " + (ok ? "ok" : "bad"), text);
  }
  // Open interest lives in lakhs/crores; printing 1,243,900 five times on a
  // chart label is noise, so labels use the same units an Indian desk speaks.
  function lakh(v) {
    if (v === null || v === undefined || v === "" || !isFinite(+v)) return "—";
    var n = +v;
    var sign = n < 0 ? "−" : "";
    var abs = Math.abs(n);
    if (abs >= 1e7) return sign + (abs / 1e7).toFixed(2) + "Cr";
    if (abs >= 1e5) return sign + (abs / 1e5).toFixed(2) + "L";
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + "K";
    return sign + Math.round(abs);
  }
  function shortDate(iso) {
    if (!iso) return "—";
    var d = new Date(String(iso) + "T00:00:00");
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
  }
  function esc(text) {
    return String(text === null || text === undefined ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function captureRange(which) {
    var chart = which === "spot" ? C.spot : C.opt;
    if (!chart) return;
    try {
      var range = chart.timeScale().getVisibleLogicalRange();
      if (range) RANGES[which] = range;
    } catch (e) {}
  }
  function restoreRange(which) {
    var chart = which === "spot" ? C.spot : C.opt;
    var range = RANGES[which];
    if (!chart || !range) return;
    try { chart.timeScale().setVisibleLogicalRange(range); } catch (e) {}
  }
  // Fit is an explicit action.  Nothing else may yank the viewport back.
  function resetZoom() {
    RANGES.spot = null; RANGES.opt = null;
    try { if (C.spot) C.spot.timeScale().fitContent(); } catch (e) {}
    try { if (C.opt) C.opt.timeScale().fitContent(); } catch (e) {}
    NEEDS_FIT.spot = false; NEEDS_FIT.opt = false;
    paintOiMarkers();
  }

  function api(path, query) {
    var q = [];
    Object.keys(query || {}).forEach(function (k) {
      q.push(encodeURIComponent(k) + "=" + encodeURIComponent(query[k]));
    });
    return fetch(path + (q.length ? "?" + q.join("&") : ""), { cache: "no-store" })
      .then(function (r) { return r.json(); });
  }

  // --------------------------------------------------------------- charts ---
  function lwcOK() { return typeof LightweightCharts !== "undefined"; }

  function baseOptions(elId, opts) {
    var root = $("#" + elId);
    if (!root) return null;
    var height = Math.max(160, root.clientHeight || 320);
    var width = Math.max(220, root.clientWidth || 480);
    var decimals = (opts && opts.precision !== undefined) ? opts.precision : 1;
    var cfg = {
      width: width, height: height,
      // Indian grouping on the price axis: 25,367.5 instead of 25367.50.
      localization: {
        priceFormatter: function (price) {
          if (!isFinite(+price)) return "";
          // 26,000 - not 26,000.0; decimals appear only where they matter.
          return (+price).toLocaleString("en-IN", {
            minimumFractionDigits: 0, maximumFractionDigits: decimals
          });
        }
      },
      layout: { background: { color: "transparent" }, textColor: "#94a3b8", fontSize: 10 },
      grid: { vertLines: { color: "rgba(148,163,184,.08)" }, horzLines: { color: "rgba(148,163,184,.08)" } },
      rightPriceScale: { borderColor: "rgba(148,163,184,.22)", scaleMargins: { top: 0.08, bottom: 0.08 } },
      timeScale: { borderColor: "rgba(148,163,184,.22)", timeVisible: true, secondsVisible: false,
        rightOffset: 4, barSpacing: opts && opts.barSpacing ? opts.barSpacing : 3.2 },
      crosshair: { mode: 0, vertLine: { color: "rgba(56,189,248,.6)", width: 1, style: 2 },
        horzLine: { color: "rgba(56,189,248,.6)", width: 1, style: 2 } },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true }
    };
    return LightweightCharts.createChart(root, cfg);
  }

  function ensureCharts() {
    if (!lwcOK()) return false;
    if (!C.spot) {
      C.spot = baseOptions("cwsSpot", { barSpacing: 2.4, precision: 1 });
      if (!C.spot) return false;
      SER.candles = C.spot.addCandlestickSeries({
        upColor: "#26a69a", downColor: "#ef5350", borderUpColor: "#26a69a",
        borderDownColor: "#ef5350", wickUpColor: "#26a69a", wickDownColor: "#ef5350"
      });
      SER.vwap = C.spot.addLineSeries({ color: COL.vwap, lineWidth: 2, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
      SER.trend = C.spot.addLineSeries({ color: COL.trend, lineWidth: 3, priceLineVisible: false, lastValueVisible: false });
      SER.half = C.spot.addLineSeries({ color: COL.bear, lineWidth: 2, lineStyle: 0, priceLineVisible: false, lastValueVisible: false });
      SER.ut = C.spot.addLineSeries({ color: COL.ut, lineWidth: 1, lineStyle: 3, priceLineVisible: false, lastValueVisible: false });
      SER.boxGreen = C.spot.addLineSeries({ color: COL.green, lineWidth: 2, lineStyle: 0, priceLineVisible: false, lastValueVisible: false });
      SER.boxMid = C.spot.addLineSeries({ color: COL.mid, lineWidth: 1, lineStyle: 3, priceLineVisible: false, lastValueVisible: false });
      SER.boxPink = C.spot.addLineSeries({ color: COL.pink, lineWidth: 2, lineStyle: 0, priceLineVisible: false, lastValueVisible: false });
      // The chart-side trail, ratcheted from confirmed pivots only.
      SER.trail = C.spot.addLineSeries({ color: "#fbbf24", lineWidth: 2, lineStyle: 3, priceLineVisible: false, lastValueVisible: true, title: "TRAIL" });

      // Live OI tape: PE build above zero, CE build below zero, in their own
      // band under the price scale.  A volume formatter prints 1.24L-scale
      // deltas instead of six raw digits.
      SER.peOi = C.spot.addHistogramSeries({
        priceScaleId: "oi", priceFormat: { type: "volume" },
        lastValueVisible: false, priceLineVisible: false, base: 0
      });
      SER.ceOi = C.spot.addHistogramSeries({
        priceScaleId: "oi", priceFormat: { type: "volume" },
        lastValueVisible: false, priceLineVisible: false, base: 0
      });
      C.spot.priceScale("oi").applyOptions({
        scaleMargins: { top: 0.80, bottom: 0 }, visible: false,
        borderVisible: false
      });

      C.rsi = baseOptions("cwsRsi", { barSpacing: 2.4, precision: 0 });
      if (C.rsi) {
        SER.rsi = C.rsi.addLineSeries({
          color: COL.rsi, lineWidth: 2, priceLineVisible: false,
          autoscaleInfoProvider: function () { return { priceRange: { minValue: 0, maxValue: 100 } }; }
        });
        SER.rsiMa = C.rsi.addLineSeries({ color: COL.rsiMa, lineWidth: 1, priceLineVisible: false });
        [40, 50, 60].forEach(function (level) {
          SER.rsi.createPriceLine({ price: level, color: "rgba(148,163,184,.45)",
            lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: String(level) });
        });
      }
      syncScales();
      // Re-label the OI bars for whatever is on screen; throttled so a fast
      // wheel zoom cannot queue a marker rebuild per pixel.
      var oiTimer = null;
      C.spot.timeScale().subscribeVisibleLogicalRangeChange(function () {
        if (oiTimer) clearTimeout(oiTimer);
        oiTimer = setTimeout(function () {
          if (!S.open) return;
          paintOiMarkers();
          renderOiRail(DATA);
          renderOrderBlocks(DATA);
          if (DATA) paintSignalMarkers(DATA);
        }, 180);
      });
    }
    if (!C.opt) {

      C.opt = baseOptions("cwsOpt", { barSpacing: 4, precision: 2 });
      if (!C.opt) return false;
      OPT_SER.candles = C.opt.addCandlestickSeries({
        upColor: "#26a69a", downColor: "#ef5350", borderUpColor: "#26a69a",
        borderDownColor: "#ef5350", wickUpColor: "#26a69a", wickDownColor: "#ef5350",
        priceScaleId: "right", scaleMargins: { top: 0.06, bottom: 0.26 }
      });
      OPT_SER.volume = C.opt.addHistogramSeries({
        priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false
      });
      OPT_SER.volume.priceScale().applyOptions({ scaleMargins: { top: 0.78, bottom: 0.02 } });
      OPT_SER.vwap = C.opt.addLineSeries({ color: COL.vwap, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
      // The premium chandelier: the stop a pro actually trails under the
      // contract.  It ratchets up, resets on a touch, and is drawn only from
      // closed premium bars - so profit is followed on THIS chart.
      OPT_SER.trail = C.opt.addLineSeries({ color: "#fbbf24", lineWidth: 2, lineStyle: 2,
        priceLineVisible: false, lastValueVisible: true, title: "PREMIUM TRAIL" });
    }
    wireCrosshair();
    return true;
  }

  function syncScales() {
    if (!C.spot || !C.rsi) return;
    var linking = false;
    function link(a, b) {
      return function (range) {
        if (linking || !range) return;
        linking = true;
        try { b.timeScale().setVisibleLogicalRange(range); } catch (e) {}
        linking = false;
      };
    }
    C.spot.timeScale().subscribeVisibleLogicalRangeChange(link(C.spot, C.rsi));
    C.rsi.timeScale().subscribeVisibleLogicalRangeChange(link(C.rsi, C.spot));
  }

  // Crosshair mirror between the two windows (v4 setCrosshairPosition).
  function wireCrosshair() {
    if (!C.spot || !C.opt) return;
    if (typeof C.spot.subscribeCrosshairMove === "function") {
      C.spot.subscribeCrosshairMove(function (param) {
        if (SYNCING || !param) return;
        handleMirror(C.opt, OPT_SER.candles, param);
      });
    }
    if (typeof C.opt.subscribeCrosshairMove === "function") {
      C.opt.subscribeCrosshairMove(function (param) {
        if (SYNCING || !param) return;
        handleMirror(C.spot, SER.candles, param);
      });
    }
  }

  function handleMirror(target, targetSeries, param) {
    if (!target) return;
    SYNCING = true;
    try {
      if (!param.time || typeof target.setCrosshairPosition !== "function") {
        if (typeof target.clearCrosshairPosition === "function") target.clearCrosshairPosition();
      } else {
        var bar = targetSeries && OPT.lastBar ? OPT.lastBar : null;
        var value = bar ? bar.close : 0;
        if (target === C.opt && ODATA && ODATA.option_candles && ODATA.option_candles.length) {
          var match = ODATA.option_candles.filter(function (c) { return c.time === param.time; })[0];
          if (match) value = match.close;
        }
        if (target === C.spot && DATA && DATA.candles) {
          var hit = DATA.candles.filter(function (c) { return c.time === param.time; })[0];
          if (hit) value = hit.close;
        }
        if (value) target.setCrosshairPosition(value, param.time, targetSeries);
      }
    } catch (e) {}
    SYNCING = false;
  }

  // ------------------------------------------------------------- rendering ---
  function clearPriceLines(series) {
    if (!series || !series.__lines) return;
    series.__lines.forEach(function (line) {
      try { series.removePriceLine(line); } catch (e) {}
    });
    series.__lines = [];
  }

  function addLine(series, price, title, color, style, showLabel) {
    if (!series || !price) return;
    series.__lines = series.__lines || [];
    try {
      series.__lines.push(series.createPriceLine({
        price: price, color: color, lineWidth: 1, lineStyle: style === undefined ? 2 : style,
        // Stacked ADR/round-figure lines sit a few pixels apart on a 90-day
        // scale, so their axis labels pile up.  Keep the lines, drop the pile.
        axisLabelVisible: showLabel !== false, title: title
      }));
    } catch (e) {}
  }

  function renderSpot(data) {
    if (!ensureCharts() || !data) return;
    DATA = data;
    if (!data.ok) {
      SER.candles.setData([]);
      SER.vwap.setData([]); SER.trend.setData([]); SER.half.setData([]); SER.ut.setData([]);
      SER.boxGreen.setData([]); SER.boxMid.setData([]); SER.boxPink.setData([]);
      if (SER.trail) SER.trail.setData([]);
      SER.rsi.setData([]); SER.rsiMa.setData([]);
      if (SER.peOi) SER.peOi.setData([]); if (SER.ceOi) SER.ceOi.setData([]);
      OI_TAPE = null;
      renderSignals(null);
      setBadge("cwsDataNote", data.reason || data.status || "NO DATA", "bad");
      return;
    }
    captureRange("spot");
    var signals = data.signals || {};
    OI_TAPE = data.oi_tape || {};
    SER.candles.setData(paintCandles(data.candles || [], signals));
    var series = data.series || {};
    SER.vwap.setData(series.vwap || []);
    SER.trend.setData(series.trend_decider || []);
    SER.half.setData(series.halftrend || []);
    SER.ut.setData(series.ut_stop_15 || []);
    SER.boxGreen.setData(series.box_green || []);
    SER.boxMid.setData(series.box_mid || []);
    SER.boxPink.setData(series.box_pink || []);
    if (SER.trail) SER.trail.setData(series.trail_stop || []);
    SER.rsi.setData(series.rsi_14 || []);
    SER.rsiMa.setData(series.rsi_ma_14 || []);
    renderOi(data.oi_tape || {});

    var bull = (data.halftrend_state || {}).trend === "BULL";
    try { SER.half.applyOptions({ color: bull ? COL.green : COL.bear }); } catch (e) {}

    clearPriceLines(SER.candles);
    var adr = data.adr_levels || {};
    if (LAYERS.adr && adr.reference) {
      var side = (data.spot >= adr.reference) ? "bull" : "bear";
      ["50", "75", "100", "125"].forEach(function (k) {
        addLine(SER.candles, (adr[side] || {})[k], "ADR " + k + "% · " +
          num((adr[side] || {})[k]), COL.adr, 3, false);
      });
      addLine(SER.candles, adr.reference, "ADR ref · " + num(adr.reference),
        "rgba(168,85,247,.45)", 1, true);
    }
    if (LAYERS.rnd && data.round_figures) {
      addLine(SER.candles, data.round_figures.hundred_below,
        "Round " + num(data.round_figures.hundred_below, 0), COL.rnd, 2, false);
      addLine(SER.candles, data.round_figures.hundred_above,
        "Round " + num(data.round_figures.hundred_above, 0), COL.rnd, 2, false);
    }
    applyLayers();
    if (ODATA) drawOptionTargets();
    var note = (data.bars || 0) + " bars · " + (data.trading_days || 0) + " sessions · " + (data.tf || "") +
      (data.live_stitched ? " · live top-up" : "");
    setBadge("cwsDataNote", note, "");
    var chip = $("#cwsDataNote");
    if (chip) {
      chip.textContent = (data.trading_days || 0) + " sessions · " + (data.tf || "");
      chip.title = note + " · " + (data.from || "") + " → " + (data.to || "");
    }
    renderLegend(data);
    renderSignals(data);
    updateStrip(data, ODATA);
    paintSignalMarkers(data);
    renderOiRail(data);
    renderOrderBlocks(data);
    if (NEEDS_FIT.spot) {
      // A trading desk opens on the live tape, not on 90 compressed days.
      // Two sessions of 5 m bars stay readable; FIT still shows all 90 days.
      var total = (data.candles || []).length;
      try {
        C.spot.timeScale().setVisibleLogicalRange({
          from: Math.max(0, total - 150), to: total + 4
        });
      } catch (e) {}
      NEEDS_FIT.spot = false;
    } else restoreRange("spot");
    paintOiMarkers();
  }

  // TradingView-style legend: the live value of every drawn overlay, so the
  // desk reads numbers instead of guessing what a line is.
  function renderLegend(data) {
    var host = $("#cwsLegend");
    if (!host) return;
    host.innerHTML = "";
    var series = data.series || {};
    function last(key) {
      var arr = series[key] || [];
      return arr.length ? arr[arr.length - 1].value : null;
    }
    function item(color, text) {
      var span = el("span");
      span.title = text;
      var swatch = el("i");
      swatch.style.background = color;
      span.appendChild(swatch);
      span.appendChild(document.createTextNode(text));
      return span;
    }
    if (LAYERS.vwap) host.appendChild(item(COL.vwap, "VWAP " + num(last("vwap"), 1)));
    if (LAYERS.trend) host.appendChild(item(COL.trend, "Trend " + num(last("trend_decider"), 1)));
    host.appendChild(item(COL.rsi, "RSI " + num(last("rsi_14"), 1)));
    host.appendChild(item(COL.rsiMa, "MA " + num(last("rsi_ma_14"), 1)));
    var ht = data.halftrend_state || {};
    if (ht.trend) host.appendChild(item(ht.trend === "BULL" ? COL.green : COL.bear, "HT " + ht.trend));
    var radar = (data.signals || {}).trend_radar || {};
    if (radar.label) {
      host.appendChild(item(radar.bias === "BULL" ? COL.green : radar.bias === "BEAR" ? COL.bear : COL.rnd,
        "Radar " + radar.label + " " + signed(radar.score, 0)));
    }
    var tape = data.oi_tape || {};
    var summary = tape.summary || {};
    if (LAYERS.oi) {
      host.appendChild(item("#e879f9", tape.available
        ? "OI " + (summary.verdict || "—") + " · CE " + lakh(summary.ce_doi) + " / PE " + lakh(summary.pe_doi)
        : "OI tape recording…"));
    }
  }

  function renderOption(data) {
    if (!ensureCharts() || !data) return;
    ODATA = data;
    renderExpiries(data);
    if (!data.ok || !data.available) {
      OPT_SER.candles.setData([]);
      OPT_SER.volume.setData([]);
      OPT_SER.vwap.setData([]);
      if (OPT_SER.trail) OPT_SER.trail.setData([]);
      OPT.lastBar = null;
      renderMath(data);
      return;
    }
    captureRange("opt");
    OPT_SER.candles.setData(data.option_candles || []);
    OPT_SER.volume.setData(data.option_volume || []);
    OPT_SER.vwap.setData(data.option_vwap || []);
    if (OPT_SER.trail) OPT_SER.trail.setData(data.option_trail || []);
    var bars = data.option_candles || [];
    OPT.lastBar = bars.length ? bars[bars.length - 1] : null;
    clearPriceLines(OPT_SER.candles);
    if (data.option_or915 && data.option_or915.price) {
      addLine(OPT_SER.candles, data.option_or915.price, "OR 09:15", "#94a3b8", 1);
    }
    var origin = data.origin || {};
    // Level lines stay, their axis labels do not: nine stacked labels made
    // the premium scale unreadable.  Only the stop, the entry and the three
    // index lines keep a label.
    if (origin.option_poc) addLine(OPT_SER.candles, origin.option_poc, "POC", "#f59e0b", 0, false);
    if (origin.option_vah) addLine(OPT_SER.candles, origin.option_vah, "VAH", "rgba(245,158,11,.5)", 2, false);
    if (origin.option_val) addLine(OPT_SER.candles, origin.option_val, "VAL", "rgba(245,158,11,.5)", 2, false);
    // The three index lines, priced in this contract's premium: touching the
    // NIFTY box base/mid/top is a real premium level, not an abstraction.
    // These are STATIC reference levels (they do not repaint with price), so
    // they stay on the option chart at all times - they are the entry map.
    (data.index_levels || []).forEach(function (row) {
      var color = row.key === "pink_upper" ? COL.pink
        : row.key === "green_bottom" ? COL.green : "#94a3b8";
      addLine(OPT_SER.candles, row.premium,
        "IDX " + num(row.spot, 0) + " → ₹" + num(row.premium), color,
        row.armed ? 0 : 2, true);
    });
    if (data.trail_line && data.trail_line.premium) {
      addLine(OPT_SER.candles, data.trail_line.premium,
        "TRAIL ₹" + num(data.trail_line.premium), "#fbbf24", 0, true);
    }
    (data.active_lines || []).forEach(function (row) {
      var color = row.key === "sl" ? "#ef5350" : row.key === "entry" ? "#38bdf8" : "#94a3b8";
      addLine(OPT_SER.candles, row.price, row.label, color, 1,
        row.key === "entry" || row.key === "sl");
    });
    drawOptionTargets();
    renderMath(data);
    updateStrip(DATA, data);
    if (NEEDS_FIT.opt) {
      var optTotal = (data.option_candles || []).length;
      try {
        C.opt.timeScale().setVisibleLogicalRange({
          from: Math.max(0, optTotal - 120), to: optTotal + 4
        });
      } catch (e) { NEEDS_FIT.opt = false; }
      NEEDS_FIT.opt = false;
    } else restoreRange("opt");
  }

  // The five upcoming expiries are real contract dates from the broker; the
  // selected one drives both the ITM strike and the contract candles.
  function renderExpiries(data) {
    var host = $("#cwsExpiry");
    if (!host) return;
    var list = data.expiries || [];
    host.innerHTML = "";
    if (!list.length) { host.textContent = "EXPIRY —"; return; }
    host.appendChild(el("span", "cwsLbl", "EXPIRY"));
    var auto = el("button", "cwsPill tiny" + (S.expiry ? "" : " on"), "AUTO");
    auto.title = "Nearest expiry (the live default)";
    auto.onclick = function () { pickExpiry(""); };
    host.appendChild(auto);
    list.forEach(function (iso) {
      var btn = el("button", "cwsPill tiny" + (S.expiry === iso ? " on" : ""), shortDate(iso));
      btn.title = dateLabel(iso) + (data.expiry === iso ? " · SELECTED" : " · open this expiry's chart");
      btn.onclick = function () { pickExpiry(iso); };
      host.appendChild(btn);
    });
  }

  function pickExpiry(iso) {
    if (S.expiry === iso) return;
    S.expiry = iso;
    NEEDS_FIT.opt = true;
    RANGES.opt = null;
    load();
  }

  function drawOptionTargets() {
    if (!OPT_SER.candles || !ODATA) return;
    var ladder = (ODATA.ladder || {}).steps || [];
    ladder.forEach(function (step) {
      if (!step.projected_ltp) return;
      var color = step.step === 2 ? "#00e676" : step.step === 3 ? "#f59e0b" : "#38bdf8";
      addLine(OPT_SER.candles, step.projected_ltp, "T" + step.step + " " + step.book_pct + "%", color, 2, false);
    });
    var sizing = ODATA.sizing || {};
    if (sizing.sl_option_price) addLine(OPT_SER.candles, sizing.sl_option_price, "SL", "#ef5350", 0, true);
  }

  function applyLayers() {
    var map = { vwap: SER.vwap, trend: SER.trend, half: SER.half, ut: SER.ut,
      box: SER.boxGreen, boxMid: SER.boxMid, boxPink: SER.boxPink };
    Object.keys(map).forEach(function (key) {
      var series = map[key];
      if (!series) return;
      var on = key === "boxMid" || key === "boxPink" ? LAYERS.box : LAYERS[key];
      try { series.applyOptions({ visible: !!on }); } catch (e) {}
    });
    [SER.peOi, SER.ceOi].forEach(function (series) {
      if (series) { try { series.applyOptions({ visible: !!LAYERS.oi }); } catch (e) {} }
    });
  }

  // --------------------------------------------------------------- strings ---
  function setBadge(id, text, tone) {
    var node = $("#" + id);
    if (!node) return;
    node.textContent = text;
    node.className = "cwsChip" + (tone ? " " + tone : "");
  }

  function updateStrip(spot, opt) {
    if (spot && spot.ok) {
      var mode = spot.regime_state || "NO_REGIME";
      var regime = $("#cwsRegime");
      if (regime) {
        regime.textContent = mode === "SIDEWAYS_BOX" ? "📦 REGIME: SIDEWAYS BOX"
          : mode === "TREND_BULL" ? "📈 REGIME: TREND BULL"
            : mode === "TREND_BEAR" ? "📉 REGIME: TREND BEAR" : "⏳ REGIME: —";
        regime.className = "cwsBadge " + (mode === "SIDEWAYS_BOX" ? "box" : mode === "TREND_BULL" ? "bull" : mode === "TREND_BEAR" ? "bear" : "");
      }
      var kr = spot.kronos_25m || {};
      var kbadge = $("#cwsKronos");
      if (kbadge) {
        // A 50/50 card with DQ 0 is an EMPTY card, not a bullish signal: show
        // it as no-card rather than dressing a placeholder up as a bias.
        var live = !!kr.available && !!(+kr.data_quality > 0) &&
          (kr.up_pct + kr.down_pct > 0) && kr.bias && kr.bias !== "—";
        if (live) {
          var pct = (kr.bias === "BEAR") ? kr.down_pct : kr.up_pct;
          var agree = opt && opt.ok && opt.side ? (kr.bias === "BULL" ? "CE" : "PE") === opt.side : null;
          kbadge.textContent = "🧠 KRONOS 25M · " + kr.bias + " " + num(pct, 1) + "% · DQ " +
            num(kr.data_quality, 2) + (opt && opt.ok ? (agree ? " · AGREE" : " · DISAGREE") : "");
          kbadge.className = "cwsBadge " + (kr.bias === "BULL" ? "bull" : "bear");
          kbadge.title = "Live 25M probability card · side " + (kr.side || "—") +
            " · source " + (kr.source || "—");
        } else if (kr.chain && kr.chain.available && +kr.chain.pcr > 0) {
          // The probability card is empty, but the chain is measured: print the
          // real PCR/OI instead of a blank badge.  This is data, not a bias.
          var ch = kr.chain;
          kbadge.textContent = "🧠 KRONOS 25M · CHAIN PCR " + num(ch.pcr, 2) +
            " · CE " + lakh(ch.ce_oi) + " / PE " + lakh(ch.pe_oi) +
            (ch.stale ? " · LKG" : "");
          kbadge.className = "cwsBadge neutral";
          kbadge.title = "Chain-measured PCR from " + (ch.source || "—") +
            (ch.as_of ? " as of " + ch.as_of : "") +
            ". The neural probability card is empty, so no bias is claimed.";
        } else {
          kbadge.textContent = "🧠 KRONOS 25M · NO LIVE CARD";
          kbadge.className = "cwsBadge idle";
          kbadge.title = "No 25M probability with data quality > 0 and no live option chain" +
            " (market closed or model warm-up). The engine blocks entries instead of inventing a bias.";
        }
      }
      // Exact flip points: the nearest plotted barrier above (CE reclaim) and
      // below (PE break).  Bar-closed levels only, never a guessed price.
      var fl = spot.flip_levels || {};
      var fbadge = $("#cwsFlip");
      if (fbadge) {
        var bullPx = +fl.bullish_flip_price || 0, bearPx = +fl.bearish_flip_price || 0;
        if (fl.available && bullPx > 0 && bearPx > 0) {
          var ptsUp = +fl.pts_to_bull_flip || 0, ptsDn = +fl.pts_to_bear_flip || 0;
          var upTag = ptsUp > 0 ? "(+ " + num(ptsUp, 1) + ")" : "(HELD)";
          var dnTag = ptsDn > 0 ? "(− " + num(ptsDn, 1) + ")" : "(HELD)";
          fbadge.textContent = "🎯 CE ▲ " + num(bullPx, 2) + " " + upTag +
            " · PE ▼ " + num(bearPx, 2) + " " + dnTag;
          fbadge.className = "cwsBadge " + (ptsUp <= ptsDn ? "bull" : "bear");
          fbadge.title = "Bull flip above " + (fl.bull_basis || "—") +
            " · Bear flip below " + (fl.bear_basis || "—") +
            " · spot " + num(fl.spot, 2) + " · mode " + (fl.mode || "—");
        } else {
          fbadge.textContent = "🎯 FLIP: WAITING FOR LEVELS";
          fbadge.className = "cwsBadge idle";
          fbadge.title = "The Pro pack publishes flip levels once a 5m bar closes.";
        }
      }
      if (spot.seconds_to_5m_close !== undefined) startCloseCountdown(spot.seconds_to_5m_close);
    }
    if (opt && opt.ok) {
      var hdr = $("#cwsOptHdr");
      if (hdr) {
        var head = opt.header || {};
        var st = opt.strike || {};
        var contract = (opt.symbol || S.symbol) + " " + num(st.strike, 0) + " " + (opt.side || "");
        hdr.textContent = (opt.side === "CE" ? "🟢 " : "🔴 ") + contract +
          (st.offset_label ? " · " + String(st.offset_label).replace(/^ITM\s+/i, "") : "") +
          " · " + dateLabel(head.expiry) +
          " · ₹" + num(st.ltp) +
          " · Δ " + (num(st.delta).charAt(0) === "-" ? "−" + num(st.delta).slice(1) : num(st.delta)) +
          " · Spr " + num(st.spread_pct) + "%";
        hdr.className = "cwsOptHdr " + (opt.side === "CE" ? "ce" : "pe");
        hdr.title = "Auto-selected ITM contract · " + (opt.side_source || "") +
          " · greeks " + (st.greeks_source || "—");
      }
    }
  }

  function startCloseCountdown(seconds) {
    if (CLOSE_TIMER) clearInterval(CLOSE_TIMER);
    var left = Math.max(0, parseInt(seconds, 10) || 0);
    function paint() {
      var node = $("#cwsClose");
      if (!node) return;
      var m = Math.floor(left / 60), s = left % 60;
      node.textContent = "⏱️ 5m close " + m + ":" + (s < 10 ? "0" : "") + s;
      left = left <= 0 ? 300 : left - 1;
    }
    paint();
    CLOSE_TIMER = setInterval(paint, 1000);
  }

  // ------------------------------------------------------------ math cards ---
  function card(title, rows) {
    var box = el("div", "cwsCard");
    box.appendChild(el("div", "cwsCardH", title));
    var grid = el("div", "cwsGrid");
    rows.forEach(function (row) {
      var cell = el("div", "cwsCell");
      cell.appendChild(el("span", "cwsK", row[0]));
      var value = el("span", "cwsV " + (row[2] || ""), row[1] === null || row[1] === undefined ? "—" : String(row[1]));
      cell.appendChild(value);
      grid.appendChild(cell);
    });
    box.appendChild(grid);
    return box;
  }

  function renderMath(data) {
    var host = $("#cwsMath");
    if (!host) return;
    host.innerHTML = "";
    if (!data || !data.ok || !data.available) {
      var why = (data && (data.reason || data.status)) || "NO DATA";
      host.appendChild(card("🎯 OPTION MATH", [["Status", String(why).replace(/_/g, " ").toLowerCase(), "bad"]]));
      var note = el("div", "cwsEmpty",
        "No option tape for this contract: the broker returned no candles, so the origin," +
        " travel and exit ladder are withheld rather than simulated.");
      host.appendChild(note);
      return;
    }
    var origin = data.origin || {};
    var travel = data.travel || {};
    var sizing = data.sizing || {};
    var strike = data.strike || {};
    host.appendChild(card("📍 STARTED", [
      ["Open", "₹" + num(origin.day_open_ltp), ""],
      ["09:15 OR", "₹" + num(origin.or_915_close), ""],
      ["Prev close", "₹" + num(origin.prev_close), ""],
      ["Day low", "₹" + num(origin.day_low_ltp) + " " + (origin.day_low_time || ""), ""],
      ["Day high", "₹" + num(origin.day_high_ltp) + " " + (origin.day_high_time || ""), ""],
      ["Life low/high", "₹" + num(origin.contract_life_low) + " / ₹" + num(origin.contract_life_high), ""]
    ]));
    var levels = data.index_levels || [];
    if (levels.length) {
      host.appendChild(card("🎯 INDEX → PREMIUM", levels.map(function (row) {
        return [row.label + " · " + num(row.spot, 0),
          "₹" + num(row.premium) + " · " + row.trigger + " (" +
          (row.premium_gain >= 0 ? "+" : "") + num(row.premium_gain) + ")",
          row.armed ? "up" : row.premium_gain >= 0 ? "up" : "down"];
      })));
    }
    host.appendChild(card("🏃 RUNNING NOW", [
      ["LTP", "₹" + num(origin.current_ltp), ""],
      ["From open", (origin.move_from_open_pts >= 0 ? "+" : "") + num(origin.move_from_open_pts) +
        " (" + num(origin.move_from_open_pct) + "%)", origin.move_from_open_pts >= 0 ? "up" : "down"],
      ["From low", "+" + num(origin.move_from_day_low_pts), ""],
      ["From OR", (origin.move_from_or915_pts >= 0 ? "+" : "") + num(origin.move_from_or915_pts), ""],
      ["Opt VWAP", "₹" + num(origin.option_vwap) + " · " + (origin.price_vs_vwap_status || ""), ""],
      ["POC / VAH", "₹" + num(origin.option_poc) + " / ₹" + num(origin.option_vah), ""],
      ["Vol surge", num(origin.volume_surge_ratio, 2) + "×", ""],
      ["Life days", (origin.contract_life_days || 0) + "d · " + (origin.bars || 0) + " bars", ""]
    ]));
    host.appendChild(card("📐 ADR RUNWAY", [
      ["ADR 10", num(travel.adr_10_pts, 1) + " pts", ""],
      ["Today", num(travel.today_range_pts, 1) + " pts (" + num(travel.adr_consumed_pct, 0) + "%)", ""],
      ["Left 75%", num(travel.remaining_adr_75_pts, 1) + " pts → ₹" + num(((travel.projections || {})["75"] || {}).projected_ltp), ""],
      ["Left 100%", num(travel.remaining_adr_100_pts, 1) + " pts → ₹" + num(((travel.projections || {})["100"] || {}).projected_ltp), ""],
      ["Greek src", travel.greeks_source || "—", ""],
      ["Formula", "ΔS·|Δ| + ½ΓΔS² − Θt", ""]
    ]));

    var ladder = (data.ladder || {}).steps || [];
    var table = el("table", "cwsTable");
    var head = el("tr");
    ["STEP", "SPOT", "OPTION ₹", "IF EXITED ₹", "BOOK"].forEach(function (label) {
      head.appendChild(el("th", "", label));
    });
    table.appendChild(head);
    ladder.forEach(function (step) {
      var tr = el("tr");
      var name = el("td", step.projected_ltp ? "" : "dim", "S" + step.step + " · " + (step.label || "—"));
      name.title = (step.label || "") + (step.detail ? " · " + step.detail : "") +
        (step.action ? " · " + String(step.action).replace(/_/g, " ") : "");
      tr.appendChild(name);
      var spotCell = el("td", step.spot_level ? "" : "dim", num(step.spot_level));
      spotCell.title = step.spot_level ? "Spot " + num(step.spot_level) : "No level";
      tr.appendChild(spotCell);
      tr.appendChild(el("td", step.projected_ltp ? "" : "dim",
        step.projected_ltp ? "₹" + num(step.projected_ltp) : "—"));
      var net = _f(step.net_inr);
      var netCell = el("td", net > 0 ? "pos" : net < 0 ? "neg" : "dim",
        step.projected_ltp ? (net > 0 ? "+" : "") + inr(net) : "—");
      netCell.title = "P&L if the whole position exited here (" +
        (step.qty ? step.qty : "qty") + ")";
      tr.appendChild(netCell);
      tr.appendChild(el("td", step.book_pct ? "" : "dim", step.book_pct ? step.book_pct + "%" : "—"));
      table.appendChild(tr);
    });
    var box = el("div", "cwsCard cwsLadder");
    var mode = String((data.ladder || {}).mode || "—").replace(/_/g, " ");
    box.appendChild(el("div", "cwsCardH", "🪜 Exit ladder · " + mode));
    box.appendChild(table);
    host.appendChild(box);

    var stage = $("#cwsStageText");
    if (stage) {
      stage.innerHTML = "";
      function seg(label, value, cls) {
        var span = el("span", cls || "");
        span.appendChild(el("b", "", label));
        span.appendChild(document.createTextNode(" " + value));
        stage.appendChild(span);
      }
      seg("Lots", String(sizing.lots || 0) + " · Qty " + num(sizing.qty, 0));
      seg("Max risk", inr(sizing.risk_inr));
      seg("SL", "₹" + num(sizing.sl_option_price) + " (" + num(sizing.sl_spot_points, 0) + " pts)");
      seg("R:R", "T1 " + num(sizing.rr_to_t1) + " · T2 " + num(sizing.rr_to_t2) +
        " · Trend " + num(sizing.rr_to_full_trend));
      if (sizing.skip) seg("SKIP", String(sizing.reason || "").replace(/_/g, " "), "skip");
    }
  }

  function _f(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : 0;
  }

  // -------------------------------------------------- signal intelligence ---
  // Formation bars keep a hollow body with a bright frame; confirmation bars
  // are painted solid.  Both are ordinary closed-bar facts, so the colouring
  // cannot repaint on the forming candle.
  // The held structure state is what colours the candles.  In a sideways
  // session every candle shares the neutral slate palette, so a red body
  // inside the box no longer repaints the whole chart; the colour only
  // changes when the structure flips on a confirmed break/rejection.
  function structureStates(signals) {
    var structure = (signals || {}).structure || {};
    if (!structure.available) return null;
    var map = {};
    (structure.bars || []).forEach(function (row) { map[row.time] = String(row.state); });
    return map;
  }

  function paintCandles(candles, signals) {
    var states = LAYERS.struct ? structureStates(signals) : null;
    var phases = LAYERS.phase ? ((signals || {}).phases || {}) : {};
    var tags = {};
    (phases.formation || []).forEach(function (row) { tags[row.time] = "FORM"; });
    (phases.confirmation || []).forEach(function (row) { tags[row.time] = "CONF"; });
    if (!states && !Object.keys(tags).length) return candles;
    return candles.map(function (bar) {
      var bull = bar.close >= bar.open;
      var out = { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
      if (states) {
        var pal = STATE_COL[states[bar.time]] || STATE_COL["0"];
        out.color = bull ? pal.up : pal.down;
        out.borderColor = pal.border;
        out.wickColor = pal.wick;
      }
      var tag = tags[bar.time];
      if (tag === "CONF") {
        out.color = bull ? "#00e676" : "#ff1744";
        out.borderColor = out.color;
        out.wickColor = out.color;
      } else if (tag === "FORM") {
        out.color = "rgba(0,0,0,0)";
        out.borderColor = bull ? "#38bdf8" : "#f472b6";
        out.wickColor = out.borderColor;
      }
      return out;
    });
  }

  function paintSignalMarkers(data) {
    if (!SER.candles) return;
    var markers = [];
    var signals = (data && data.signals) || {};
    // Only label what the trader can read: on a multi-month view the colouring
    // still marks every formation, but the text markers would stack into a
    // wall.  Zoom in and the labels appear for that window, capped.
    var range = null;
    try { range = C.spot.timeScale().getVisibleLogicalRange(); } catch (e) {}
    var span = range ? (range.to - range.from) : 0;
    var dense = span > 320;
    function inView(stamp) {
      if (!range || !DATA || !DATA.candles) return true;
      var bars = DATA.candles;
      var lo = Math.max(0, Math.floor(range.from));
      var hi = Math.min(bars.length - 1, Math.ceil(range.to));
      return bars[lo] && bars[hi] && stamp >= bars[lo].time && stamp <= bars[hi].time;
    }
    if (LAYERS.rev) {
      ((signals.reversals || {}).markers || []).filter(function (m) {
        return inView(m.time);
      }).slice(-(dense ? 6 : 16)).forEach(function (m) {
        markers.push({
          time: m.time, position: m.kind === "TOP" ? "aboveBar" : "belowBar",
          color: m.kind === "TOP" ? "#ff7b72" : "#00e676",
          shape: m.kind === "TOP" ? "arrowDown" : "arrowUp",
          text: m.kind === "TOP" ? "TOP" : "BOT"
        });
      });
    }
    if (LAYERS.phase && !dense) {
      var phases = signals.phases || {};
      (phases.formation || []).filter(function (f) {
        return inView(f.time);
      }).slice(-8).forEach(function (f) {
        markers.push({ time: f.time, position: f.dir > 0 ? "belowBar" : "aboveBar",
          color: "#38bdf8", shape: "circle",
          text: f.dir > 0 ? "FORM ↑" : "FORM ↓" });
      });
      (phases.confirmation || []).filter(function (f) {
        return inView(f.time);
      }).slice(-8).forEach(function (f) {
        markers.push({ time: f.time, position: f.dir > 0 ? "belowBar" : "aboveBar",
          color: "#00e676", shape: "square", text: "CONF" });
      });
    }
    markers.sort(function (a, b) { return a.time - b.time; });
    // One marker per timestamp: LWC rejects duplicate times in a marker set.
    var seen = {}, unique = [];
    markers.forEach(function (m) {
      if (!seen[m.time]) { seen[m.time] = 1; unique.push(m); }
    });
    try { SER.candles.setMarkers(unique); } catch (e) {}
  }

  function renderOi(tape) {
    if (!SER.peOi || !SER.ceOi) return;
    if (!tape || !tape.available) { SER.peOi.setData([]); SER.ceOi.setData([]); return; }
    SER.peOi.setData((tape.pe || []).map(function (point) {
      return { time: point.time, value: point.value, color: "#00e676" };
    }));
    SER.ceOi.setData((tape.ce || []).map(function (point) {
      return { time: point.time, value: point.value, color: "#ff5252" };
    }));
  }

  // OI numbers are printed on the bars for whatever is on screen, newest 24
  // buckets, so zooming in reads minute detail instead of a wall of labels.
  function paintOiMarkers() {
    if (!SER.peOi || !SER.ceOi) return;
    var tape = OI_TAPE || {};
    // The strike rail already prints OI and its biggest change; repeating a
    // label on every histogram bucket only covers the candles.
    if (((DATA && DATA.oi_ladder) || {}).available) {
      try { SER.peOi.setMarkers([]); SER.ceOi.setMarkers([]); } catch (e) {}
      return;
    }
    if (!LAYERS.oi || !tape.available || !(tape.points || []).length) {
      try { SER.peOi.setMarkers([]); SER.ceOi.setMarkers([]); } catch (e) {}
      return;
    }
    var bars = (DATA && DATA.candles) || [];
    var index = {};
    bars.forEach(function (bar, i) { index[bar.time] = i; });
    var range = null;
    try { range = C.spot.timeScale().getVisibleLogicalRange(); } catch (e) {}
    var from = range ? Math.floor(range.from) - 1 : 0;
    var to = range ? Math.ceil(range.to) + 1 : bars.length - 1;
    var pe = [], ce = [];
    (tape.points || []).filter(function (point) {
      var i = index[point.time];
      return i !== undefined && i >= from && i <= to;
    }).slice(-24).forEach(function (point) {
      if (Math.abs(point.pe_doi) >= 1000) {
        pe.push({ time: point.time, position: "aboveBar", color: "#00e676",
          shape: "circle", text: "P " + lakh(point.pe_doi) });
      }
      if (Math.abs(point.ce_doi) >= 1000) {
        ce.push({ time: point.time, position: "belowBar", color: "#ff5252",
          shape: "circle", text: "C " + lakh(point.ce_doi) });
      }
    });
    try { SER.peOi.setMarkers(pe); SER.ceOi.setMarkers(ce); } catch (e) {}
  }

  // OI rail: the real strike ladder pinned to the index price it defends.
  // Each row is a broker strike snapshot with CE (red, left) and PE (green,
  // right) OI bars; the strike with the largest minute change is highlighted
  // and prints its ΔOI.  Rows that would overlap are dropped, never stacked.
  function renderOiRail(data) {
    var rail = $("#cwsOiRail");
    if (!rail) return;
    var ladder = (data && data.oi_ladder) || {};
    if (!LAYERS.oi || !ladder.available || !(ladder.rows || []).length || !SER.candles) {
      var why = String(ladder.reason || "recording").replace(/_/g, " ").toLowerCase();
      if (ladder.reason === "TAPE_HAS_NO_STRIKE_ROWS") {
        why = "strike tape starts with the next chain poll";
      }
      rail.innerHTML = (!ladder.available && data && data.ok)
        ? '<div class="oilIdle">OI · ' + esc(why) + '</div>'
        : "";
      return;
    }
    var rows = ladder.rows || [];
    var maxOi = 1;
    rows.forEach(function (row) { maxOi = Math.max(maxOi, +row.ce_oi || 0, +row.pe_oi || 0); });
    var best = ladder.biggest || {};
    var bias = String(ladder.bias || "");
    var biasTone = bias.indexOf("PUT") === 0 ? "up" : bias.indexOf("CALL") === 0 ? "down" : "flat";
    var html = '<div class="oilHead">OI LADDER · ' + esc(ladder.clock || "—") +
      ' <b class="' + biasTone + '">' + esc(bias || "—") + '</b></div>';
    var lastY = -999;
    // The minute change printed beside each OI total: a build in CE is red
    // (resistance being written), a build in PE is green (support being
    // written), and an unwind takes the opposite colour.
    function doi(value, side) {
      var n = +value || 0;
      if (!n) return "";
      var tone = (side === "ce") === (n > 0) ? "down" : "up";
      return '<em class="' + tone + '">' + (n > 0 ? "+" : "−") + lakh(Math.abs(n)) + "</em>";
    }
    rows.forEach(function (row) {
      var y = null;
      try { y = SER.candles.priceToCoordinate(row.strike); } catch (e) {}
      if (y === null || y === undefined || !isFinite(y)) return;
      // A 50-point strike is only a few pixels at this zoom; 22 px keeps every
      // printed row readable instead of stacking 21 labels on top of itself.
      if (y < 26 || Math.abs(y - lastY) < 22) return;
      lastY = y;
      var isBest = best && Math.abs((+best.strike || 0) - row.strike) < 0.01;
      var ceW = Math.max(2, (+row.ce_oi || 0) / maxOi * 48);
      var peW = Math.max(2, (+row.pe_oi || 0) / maxOi * 48);
      var title = "Strike " + num(row.strike, 0) + " · CE OI " + lakh(row.ce_oi) +
        " (Δ " + lakh(row.ce_doi) + ", vol " + lakh(row.ce_vol) + ")" +
        " · PE OI " + lakh(row.pe_oi) + " (Δ " + lakh(row.pe_doi) +
        ", vol " + lakh(row.pe_vol) + ")";
      html += '<div class="oilRow' + (isBest ? " best" : "") + '" style="top:' + Math.round(y) +
        'px" title="' + esc(title) + '">' +
        '<span class="oilK">' + num(row.strike, 0) + '</span>' +
        '<i class="oilBar ce" style="width:' + (ceW / 2).toFixed(1) + '%"></i>' +
        '<i class="oilBar pe" style="width:' + (peW / 2).toFixed(1) + '%"></i>' +
        '<span class="oilQ ce">' + lakh(row.ce_oi) + doi(row.ce_doi, "ce") + '</span>' +
        '<span class="oilQ pe">' + doi(row.pe_doi, "pe") + lakh(row.pe_oi) + '</span>' +
        (isBest ? '<span class="oilD">Δ' + lakh(Math.abs(+row.ce_doi) >= Math.abs(+row.pe_doi)
          ? row.ce_doi : row.pe_doi) + '</span>' : '') +
        '</div>';
    });
    rail.innerHTML = html;
  }

  // The paper desk card: the open trade, its live P&L, the trail that is
  // actually armed, and - most important - why the engine took it.
  function tradeCard(paper, optTrail) {
    paper = paper || {};
    var active = paper.active;
    var tag = paper.policy && paper.policy.badge
      ? String(paper.policy.badge).split("·").pop().trim() : "PAPER";
    var out = '<div class="cwsSig cwsPaper"><div class="cwsSigH">PAPER DESK' +
      ' <b class="flat">' + esc(tag) + '</b></div>';
    if (!paper.available) {
      return out + '<div class="cwsSigNote">Paper ledger not readable on this host; no trade is shown.</div></div>';
    }
    if (active) {
      var pnl = +active.pnl || 0;
      var tone = pnl > 0 ? "up" : pnl < 0 ? "down" : "flat";
      out += '<div class="cwsTradeTop">' +
        '<span class="cwsTradePnl ' + tone + '">' + inr(pnl) + '</span>' +
        '<span class="cwsTradeMeta">' + (active.side === "CE" ? "🟢 " : "🔴 ") +
        esc(active.contract || (paper.mode + " " + active.strike + " " + active.side)) +
        " · " + num(active.lots, 2) + " lot · " + num(active.qty, 0) + " qty</span>" +
        '<span class="cwsTradeStage">' + esc(active.stage || "OPEN") + '</span></div>';
      out += '<div class="cwsTradeRows">' +
        '<span><i>Entry</i><b>₹' + num(active.entry) + '</b></span>' +
        '<span><i>Now</i><b>₹' + num(active.ltp) + '</b> <em class="' + tone + '">' +
        (active.pnl_pct > 0 ? "+" : "") + num(active.pnl_pct) + '%</em></span>' +
        '<span><i>Trail SL</i><b>₹' + num(active.sl) + '</b>' +
        (active.trail_locked > 0 ? ' <em class="up">+' + num(active.trail_locked) + ' locked</em>' : '') + '</span>' +
        '<span><i>T1 / T2</i><b>₹' + num(active.t1) + ' / ₹' + num(active.t2) + '</b></span>' +
        (optTrail ? '<span><i>Chart trail</i><b>₹' + num(optTrail) + '</b></span>' : '') +
        '</div>';
      out += '<div class="cwsTradeWhy">' + (active.why || []).map(function (row) {
        return '<span><i>' + esc(row.k) + '</i> ' + esc(String(row.v).toLowerCase()) + '</span>';
      }).join("") + '</div>';
    } else {
      var net = +paper.net || 0;
      out += '<div class="cwsTradeTop">' +
        '<span class="cwsTradePnl ' + (net > 0 ? "up" : net < 0 ? "down" : "flat") + '">' + inr(net) + '</span>' +
        '<span class="cwsTradeMeta">No open trade · the blocking gate is named in the verdict bar above</span>' +
        '<span class="cwsTradeStage">' + esc(paper.stage || "WAITING") + '</span></div>';
      out += '<div class="cwsTradeRows">' +
        '<span><i>Capital</i><b>' + inr(paper.capital) + '</b></span>' +
        '<span><i>Equity</i><b>' + inr(paper.equity) + '</b></span>' +
        '<span><i>Realised</i><b class="' + (paper.realized >= 0 ? "up" : "down") + '">' + inr(paper.realized) + '</b></span>' +
        '<span><i>Record</i><b>' + (paper.wins || 0) + 'W / ' + (paper.losses || 0) + 'L · ' +
        num(paper.win_pct, 1) + '%</b></span>' +
        '<span><i>Size</i><b>' + num(paper.target_lots, 0) + ' lots · ' +
        num(paper.target_qty, 0) + ' qty</b></span></div>';
    }
    return out + '</div>';
  }

  function structureCard(structure, trail) {
    if (!structure || !structure.available) {
      return '<div class="cwsSig cwsStruct"><div class="cwsSigH">STRUCTURE</div>' +
        '<div class="cwsSigNote">' + esc((structure && structure.reason) || "No opening box to anchor the structure.") + '</div></div>';
    }
    var tone = structure.state > 0 ? "up" : structure.state < 0 ? "down" : "flat";
    var zone = structure.zone || {};
    var trailText = (trail && trail.value)
      ? " · trail " + num(trail.value) + " (" + esc(trail.basis || "pivot") + ")" : "";
    return '<div class="cwsSig cwsStruct"><div class="cwsSigH">STRUCTURE <b class="' + tone + '">' +
      esc(structure.label) + " · " + esc(structure.zone_state) + '</b></div>' +
      '<div class="cwsSigRow"><span>Box base</span><b>' + num(zone.green) + '</b>' +
      '<span>Box top</span><b>' + num(zone.pink) + '</b></div>' +
      '<div class="cwsSigNote" title="' + esc(structure.note || "") + '">since ' +
      esc(structure.since_clock || "—") + " · " + num(structure.flip_count, 0) + " flips · next ↑ " +
      num(structure.next_up) + " / ↓ " + num(structure.next_down) + trailText + '</div></div>';
  }

  // ----------------------------------------------------------- the verdict ---
  // One bar that answers the only question a trader asks at the desk: why is
  // there no order?  It names the gate that is actually blocking, prints the
  // three models side by side and says what would clear it.  Nothing is
  // derived on the client - the engine's snapshot is rendered as it arrives.
  function renderVerdict(gate) {
    var host = $("#cwsVerdict");
    if (!host) return;
    if (!gate || !gate.ok) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    host.hidden = false;
    var tone = gate.verdict === "READY" ? "ready"
      : gate.verdict === "BLOCKED" ? "blocked" : "wait";
    host.className = "cwsVerdict " + tone;
    var gates = (gate.gates || []).map(function (row) {
      return '<span class="cwsGate ' + esc(row.state) + '" title="' + esc(row.detail) + '">' +
        '<b>' + esc(row.k) + '</b> ' + esc(row.detail) + '</span>';
    }).join("");
    var models = (gate.models || []).map(function (row) {
      var cls = row.state === "ok"
        ? (row.bias === "BULL" ? "bull" : row.bias === "BEAR" ? "bear" : "flat") : "idle";
      var value = row.state === "ok"
        ? (row.pct === null || row.pct === undefined
          ? (row.bias || "LIVE") : num(row.pct, 1) + "% " + (row.bias || ""))
        : "IDLE";
      return '<span class="cwsModel ' + cls + '" title="' + esc(row.detail) + '">' +
        esc(String(row.name || "").replace("KRONOS-", "")) + ' <b>' + esc(value) + '</b></span>';
    }).join("");
    var consensus = String(gate.consensus || "—");
    var ccls = consensus === "BULL" ? "bull" : consensus === "BEAR" ? "bear"
      : consensus === "SPLIT" ? "split" : "idle";
    host.innerHTML =
      '<div class="cwsVerdictTop">' +
      '<span class="cwsVerdictTag ' + tone + '">' + esc(gate.headline || gate.verdict) + '</span>' +
      '<span class="cwsVerdictWhy">' + esc(gate.reason || "") + '</span>' +
      '<span class="cwsVerdictNext">' + esc(gate.next_step || "") + '</span>' +
      '</div>' +
      '<div class="cwsVerdictRow"><span class="cwsVerdictLbl">GATES</span>' + gates + '</div>' +
      '<div class="cwsVerdictRow"><span class="cwsVerdictLbl">MODELS</span>' + models +
      '<span class="cwsModel ' + ccls + '">CONSENSUS <b>' +
      esc(consensus.replace(/_/g, " ")) + '</b></span></div>';
  }

  function renderSignals(data) {
    var host = $("#cwsSignals");
    if (!host) return;
    if (!data || !data.ok) {
      host.innerHTML = '<div class="cwsSig"><div class="cwsSigH">SMART SIGNALS</div>' +
        '<div class="cwsSigNote">Waiting for the 90-day tape…</div></div>';
      return;
    }
    var signals = data.signals || {};
    var range = signals.range || {};
    var radar = signals.trend_radar || {};
    var tape = data.oi_tape || {};
    function row2(k1, v1, k2, v2) {
      return '<div class="cwsSigRow"><span>' + k1 + '</span><b>' + v1 + '</b>' +
        '<span>' + k2 + '</span><b>' + v2 + '</b></div>';
    }
    var out = tradeCard(data.paper || {}, data.option_trail_last) +
      structureCard(signals.structure, signals.trail);
    if (range.available) {
      var tone = range.bias === "BULLISH" ? "up" : range.bias === "BEARISH" ? "down" : "flat";
      var arrow = range.bias === "BULLISH" ? "▲" : range.bias === "BEARISH" ? "▼" : "◆";
      out += '<div class="cwsSig"><div class="cwsSigH">RANGE MAP <b class="' + tone + '">' +
        arrow + " " + esc(range.bias) + " " + num(range.confidence, 0) + '%</b></div>' +
        row2("High", num(range.projected_high), "Low", num(range.projected_low)) +
        row2("Long ↑", num(range.long_above), "Short ↓", num(range.short_below)) +
        '<div class="cwsSigNote" title="' + esc(range.reason || "") + '">ADR left ' +
        pts(range.remaining_75_pts, 0) + " · used " + num(range.consumed_pct, 0) +
        "% · " + esc(range.reason || "—") + "</div></div>";
    } else {
      out += '<div class="cwsSig"><div class="cwsSigH">RANGE MAP</div>' +
        '<div class="cwsSigNote">No session range yet: ' + esc(range.reason || "waiting") + '</div></div>';
    }
    if (radar.available) {
      var score = +radar.score || 0;
      var rcls = radar.bias === "BULL" ? "up" : radar.bias === "BEAR" ? "down" : "flat";
      out += '<div class="cwsSig"><div class="cwsSigH">TREND RADAR <b class="' + rcls + '">' +
        esc(radar.label) + " " + signed(score, 0) + '</b></div>' +
        '<div class="cwsMeter"><i class="' + rcls + '" style="width:' + Math.min(100, Math.abs(score)) + '%"></i></div>' +
        '<div class="cwsSigChips">' + (radar.evidence || []).slice(0, 4).map(function (e) {
          var cls = e.side === "bull" ? "up" : e.side === "bear" ? "down" : "flat";
          return '<span class="' + cls + '">' + esc(e.k) + ": " + esc(e.v) + "</span>";
        }).join("") + "</div>" +
        '<div class="cwsSigNote" title="' + esc((radar.evidence || []).map(function (e) {
          return e.k + ": " + e.v;
        }).join(" · ")) + '">' + esc(radar.phase) + " · flip risk " + esc(radar.flip_risk) +
        " · ATR " + num(radar.atr_pts, 1) + " pts</div></div>";
    } else {
      out += '<div class="cwsSig"><div class="cwsSigH">TREND RADAR</div>' +
        '<div class="cwsSigNote">' + esc(radar.reason || "warming up") + '</div></div>';
    }
    if (tape.available) {
      var summary = tape.summary || {};
      var tcls = summary.verdict === "PE BUILD" ? "up" : summary.verdict === "CE BUILD" ? "down" : "flat";
      out += '<div class="cwsSig"><div class="cwsSigH">OI FLOW <b class="' + tcls + '">' +
        esc(summary.verdict) + '</b></div>' +
        row2("CE Δ", lakh(summary.ce_doi), "PE Δ", lakh(summary.pe_doi)) +
        row2("CE OI", lakh(summary.ce_oi), "PE OI", lakh(summary.pe_oi)) +
        '<div class="cwsSigNote" title="' + esc((summary.meaning || "") + " · CE " +
        lakh(summary.ce_oi) + " / PE " + lakh(summary.pe_oi)) + '">' +
        esc(summary.meaning || "") + " · " + esc(summary.first_clock || "—") + "→" +
        esc(summary.last_clock || "—") + " · " + num(summary.minutes, 0) + " min</div></div>";
    } else {
      out += '<div class="cwsSig"><div class="cwsSigH">OI FLOW <b class="flat">RECORDING</b></div>' +
        '<div class="cwsSigNote">Starts from the first real chain snapshot of the session; no OI history is invented.</div></div>';
    }
    out += timeMachineCard(signals.time_machine);
    host.innerHTML = out;
  }

  // Time Machine: every 30 minutes of the session, in one readable row.  Each
  // chip is the state at that minute (hover for RSI and the note).
  function timeMachineCard(tm) {
    if (!tm || !tm.available) {
      return '<div class="cwsSig tm"><div class="cwsSigH">TIME MACHINE</div>' +
        '<div class="cwsSigNote">' + esc((tm && tm.reason) || "No session bars to replay yet.") + '</div></div>';
    }
    var chips = (tm.checkpoints || []).map(function (row) {
      var cls = +row.change_pts > 0 ? "up" : +row.change_pts < 0 ? "down" : "flat";
      var title = row.clock + " · " + num(row.spot) + " · " +
        (row.change_pts > 0 ? "+" : "") + num(row.change_pts) + " pts · RSI " +
        (row.rsi === null || row.rsi === undefined ? "—" : num(row.rsi, 1)) + " · " + (row.note || "");
      return '<span class="' + cls + '" title="' + esc(title) + '"><i>' + esc(row.clock) + "</i> " +
        num(row.spot, 0) + " <b>" + (row.change_pts > 0 ? "+" : "") + num(row.change_pts, 0) + "</b></span>";
    }).join("");
    return '<div class="cwsSig tm"><div class="cwsSigH">TIME MACHINE <b>' +
      esc(tm.now_time || "") + " · " + num(tm.progress_pct, 0) + '%</b></div>' +
      '<div class="cwsTmMeta">Open ' + num(tm.open) + " · High " + num(tm.high) + " " +
      esc(tm.high_time || "—") + " · Low " + num(tm.low) + " " + esc(tm.low_time || "—") +
      " · every 30 min, replayable</div>" +
      '<div class="cwsTmChips">' + chips + "</div></div>";
  }

  // ------------------------------------------------------------------ load ---
  function currentKey() {
    return S.symbol + "|" + S.tf + "|" + S.side + "|" + S.expiry;
  }

  function load() {
    if (!S.open) return;
    if (BUSY) { PENDING = true; return; }
    BUSY = true;
    var key = currentKey();
    var spotReq = api("/api/charts/spot-90d", { symbol: S.symbol, tf: S.tf, days: 90 });
    var optReq = api("/api/charts/auto-itm-option", { symbol: S.symbol, tf: S.tf, side: S.side, expiry: S.expiry });
    // The verdict is its own 1 s endpoint, so the reason an order was not sent
    // is never 20 s behind the candles it is talking about.
    var gateReq = api("/api/charts/desk-gate", { symbol: S.symbol });
    Promise.all([spotReq.catch(function () { return { ok: false, reason: "NETWORK" }; }),
      optReq.catch(function () { return { ok: false, available: false, reason: "NETWORK" }; }),
      gateReq.catch(function () { return { ok: false }; })])
      .then(function (out) {
        renderVerdict(out[2]);
        // A click that landed mid-flight owns the screen: never paint the old
        // expiry under the new pill, fetch again instead.
        if (key !== currentKey()) { PENDING = true; return; }
        if (S.follow && out[0] && out[0].active_trade && out[0].active_trade.side) {
          var held = String(out[0].active_trade.side || "").toUpperCase();
          if ((held === "CE" || held === "PE") && held !== S.side && S.side !== "AUTO") {
            S.side = held;
            paintPills();
          }
        }
        renderSpot(out[0]);
        renderOption(out[1]);
        resizeCharts();
      })
      .catch(function (e) {
        setBadge("cwsDataNote", "LOAD FAILED: " + e.message, "bad");
      })
      .then(function () {
        BUSY = false;
        if (PENDING) { PENDING = false; load(); }
      });
  }

  function resizeCharts() {
    ["cwsSpot", "cwsRsi", "cwsOpt"].forEach(function (id) {
      var root = $("#" + id);
      if (!root) return;
      var w = root.clientWidth, h = root.clientHeight;
      if (w < 40 || h < 40) return;
      var chart = id === "cwsSpot" ? C.spot : id === "cwsRsi" ? C.rsi : C.opt;
      if (chart) { try { chart.applyOptions({ width: w, height: h }); } catch (e) {} }
    });
    if (DATA) renderOiRail(DATA);
    renderOrderBlocks(DATA);
  }

  // Order blocks: the last opposite candle before an ATR-sized displacement,
  // pinned to its real price zone.  Each band starts at the origin candle and
  // runs to the live edge, so untouched demand/supply is visible exactly where
  // price is walking into it.  A tested zone dims, a broken one turns dashed.
  function renderOrderBlocks(data) {
    var host = $("#cwsObLayer");
    if (!host) return;
    var ob = (data && data.ok) ? ((data.signals || {}).order_blocks || {}) : {};
    if (!LAYERS.ob || !ob.available || !(ob.blocks || []).length || !SER.candles) {
      host.innerHTML = "";
      return;
    }
    var near = {};
    if (ob.nearest_support) near[ob.nearest_support.time] = 1;
    if (ob.nearest_resistance) near[ob.nearest_resistance.time] = 1;
    var paneWidth = host.clientWidth || 0;
    var paneHeight = host.clientHeight || 0;
    var html = "";
    var bars = (data.candles || []);
    var lastTime = bars.length ? bars[bars.length - 1].time : 0;
    (ob.blocks || []).forEach(function (row) {
      var yHigh = null, yLow = null, x = null;
      try { yHigh = SER.candles.priceToCoordinate(row.high); } catch (e) {}
      try { yLow = SER.candles.priceToCoordinate(row.low); } catch (e) {}
      try { x = SER.candles.timeToCoordinate(row.time); } catch (e) {}
      // A zone born before the visible window is still live supply/demand: draw
      // it from the left edge.  A BROKEN block that old is history, so drop it.
      if (x === null && row.time <= lastTime) {
        if (row.state === "BROKEN") return;
        x = 0;
      }
      if (yHigh === null || yLow === null || x === null ||
          !isFinite(yHigh) || !isFinite(yLow) || !isFinite(x)) return;
      var top = Math.min(yHigh, yLow);
      var height = Math.max(3, Math.abs(yLow - yHigh));
      if (top + height < 2 || top > paneHeight - 2) return;
      var text = (row.side === "bull" ? "DEMAND " : "SUPPLY ") + num(row.mid, 0) +
        " · " + num(row.strength, 1) + "× · " + row.state;
      html += '<div class="cwsOb ' + row.side +
        (row.state === "TESTED" ? " tested" : "") +
        (row.state === "BROKEN" ? " dead" : "") +
        (near[row.time] ? " near" : "") +
        '" style="left:' + Math.round(x) + "px;top:" + Math.round(top) +
        "px;height:" + Math.round(height) + "px;width:" +
        Math.max(4, Math.round(paneWidth - x)) + 'px" title="' + esc(text +
          " · " + row.clock + " → confirmed " + row.confirmed_clock + " · touched " +
          row.touches + "×" + (row.broken_clock ? " · broken " + row.broken_clock : "")) +
        '">' + (near[row.time] ? "<i>" + esc((row.side === "bull" ? "D" : "S") +
          " " + num(row.mid, 0)) + "</i>" : "") + "</div>";
    });
    host.innerHTML = html;
  }

  // ------------------------------------------------------------------ shell ---
  function build() {
    if (READY) return;
    var shell = $("#chartsWs");
    if (!shell) return;
    READY = true;
    shell.innerHTML =
      '<div class="cwsBar">' +
      '<div class="cwsGroup" id="cwsSym"><span class="cwsLbl">INDEX</span></div>' +
      '<div class="cwsGroup" id="cwsTf"><span class="cwsLbl">TF</span></div>' +
      '<div class="cwsGroup" id="cwsSide"><span class="cwsLbl">OPTION</span></div>' +
      '<button class="cwsPill on" id="cwsSigBtn" title="Show or hide the smart signal band (trade desk · range map · trend radar · OI flow · time machine)">📊 Signals: ON</button>' +
      '<button class="cwsPill" id="cwsFocus" title="Collapse the option cards so both charts fill the desk">⛶ Big Charts</button>' +
      '<button class="cwsPill" id="cwsFollow">🔄 Auto-Follow Spot: ON</button>' +
      '<span class="cwsSpacer"></span>' +
      '<span class="cwsBadge" id="cwsRegime">⏳ REGIME: —</span>' +
      '<span class="cwsBadge" id="cwsKronos">🧠 KRONOS 25M: —</span>' +
      '<span class="cwsBadge" id="cwsFlip">🎯 FLIP: —</span>' +
      '<span class="cwsBadge" id="cwsClose">⏱️ 5m close —</span>' +
      '<button class="cwsPill danger" id="cwsExit" title="Close the workspace and return to the terminal (Esc)">✕ Exit · Esc</button>' +
      '</div>' +
      '<div class="cwsVerdict" id="cwsVerdict" hidden></div>' +
      '<div class="cwsSignals" id="cwsSignals"></div>' +
      '<div class="cwsBody" id="cwsBody">' +
      '<div class="cwsPane">' +
      '<div class="cwsHead"><b>Spot · live</b><span class="cwsChip" id="cwsDataNote">—</span>' +
      '<div class="cwsLegend" id="cwsLegend"></div>' +
      '<div class="cwsLayers" id="cwsLayers"></div></div>' +
      '<div class="cwsChartWrap"><div class="cwsChart" id="cwsSpot"></div>' +
      '<div class="cwsObLayer" id="cwsObLayer"></div>' +
      '<div class="cwsOiRail" id="cwsOiRail"></div></div>' +
      '<div class="cwsSubHead"><b>RSI (14)</b> · <span style="color:#22c55e">RSI</span> · ' +
      '<span style="color:#3b82f6">RSI MA</span> · guides 40 / 50 / 60 · ' +
      '<span style="color:#38bdf8">□ FORM</span> · <span style="color:#00e676">■ CONF</span>' +
      ' · bars grow = PE build · shrink = CE build</div>' +
      '<div class="cwsSub" id="cwsRsi"></div>' +
      '</div>' +
      '<div class="cwsSplit" id="cwsSplit" role="separator" aria-orientation="vertical"' +
      ' tabindex="0" title="Drag to resize the two windows · double-click resets 50/50"></div>' +
      '<div class="cwsPane">' +
      '<div class="cwsHead"><b>Auto ITM option</b><span class="cwsOptHdr" id="cwsOptHdr">—</span>' +
      '<div class="cwsExpiry" id="cwsExpiry">EXPIRY —</div></div>' +
      '<div class="cwsMath" id="cwsMath"></div>' +
      '<div class="cwsStageBar" id="cwsStageText">Auto lots: —</div>' +
      '<div class="cwsChart" id="cwsOpt"></div>' +
      '</div>' +
      '</div>';

    [["cwsSym", "symbol", ["NIFTY", "BANKNIFTY", "SENSEX"]],
      ["cwsTf", "tf", ["1m", "5m", "15m", "1h"]],
      ["cwsSide", "side", ["AUTO", "CE", "PE"]]].forEach(function (spec) {
        var host = $("#" + spec[0]);
        spec[2].forEach(function (value) {
          var btn = el("button", "cwsPill", value);
          btn.setAttribute("data-cws", spec[1]);
          btn.setAttribute("data-value", value);
          btn.onclick = function () {
            if (S[spec[1]] === value) return;
            S[spec[1]] = value;
            if (spec[1] === "symbol" || spec[1] === "tf") {
              NEEDS_FIT.spot = true; RANGES.spot = null;
            }
            NEEDS_FIT.opt = true; RANGES.opt = null;
            paintPills();
            load();
          };
          host.appendChild(btn);
        });
      });
    // Layer pills in three named groups.  Thirteen unlabelled toggles in one
    // row was the main source of "which line am I even looking at": price
    // structure, order flow, and signal markers are now visually separate.
    function addLayer(host, layer) {
      var btn = el("button", "cwsPill tiny", layer[1]);
      btn.setAttribute("data-layer", layer[0]);
      btn.title = "Toggle the " + layer[1] + " layer";
      if (LAYERS[layer[0]]) btn.classList.add("on");
      btn.onclick = function () {
        LAYERS[layer[0]] = !LAYERS[layer[0]];
        btn.classList.toggle("on", LAYERS[layer[0]]);
        applyLayers();
        if (DATA) {
          SER.candles.setData(paintCandles(DATA.candles || [], DATA.signals || {}));
          renderLegend(DATA);
          paintSignalMarkers(DATA);
          paintOiMarkers();
          renderOiRail(DATA);
          renderOrderBlocks(DATA);
        }
        if (layer[0] === "idx" && ODATA) renderOption(ODATA);
      };
      host.appendChild(btn);
    }
    [["PRICE", [["box", "BOX"], ["vwap", "VWAP"], ["trend", "TREND"], ["half", "HALF"],
      ["ut", "UT"], ["rnd", "RND"], ["adr", "ADR"]]],
      ["FLOW", [["oi", "OI"], ["ob", "OB"]]],
      ["SIGNAL", [["struct", "COLOUR"], ["phase", "FORM+CONF"], ["rev", "TOP/BOT"],
        ["idx", "IDX → ₹"]]]].forEach(function (group) {
      var box = el("div", "cwsLayGrp");
      box.appendChild(el("span", "cwsLbl", group[0]));
      group[1].forEach(function (layer) { addLayer(box, layer); });
      $("#cwsLayers").appendChild(box);
    });
    var fit = el("button", "cwsPill tiny on", "⤢ FIT");
    fit.title = "Reset the zoom to fit the whole window (double-click the chart)";
    fit.onclick = resetZoom;
    $("#cwsLayers").appendChild(fit);
    $("#cwsSigBtn").onclick = function () {
      setSignals(!SIG_OPEN);
    };
    setSignals(SIG_OPEN);
    $("#cwsFocus").onclick = function () {
      var shell = $("#chartsWs");
      var on = !shell.classList.contains("cwsFocus");
      shell.classList.toggle("cwsFocus", on);
      this.classList.toggle("on", on);
      this.textContent = on ? "▣ Show Cards" : "⛶ Big Charts";
      requestAnimationFrame(resizeCharts);
    };
    $("#cwsFollow").onclick = function () {
      S.follow = !S.follow;
      this.textContent = "🔄 Auto-Follow Spot: " + (S.follow ? "ON" : "OFF");
      this.classList.toggle("on", S.follow);
    };
    $("#cwsExit").onclick = close;
    wireSplit();
    paintPills();
    ["cwsSpot", "cwsRsi", "cwsOpt"].forEach(function (id) {
      var node = $("#" + id);
      if (node) node.addEventListener("dblclick", function (ev) { ev.preventDefault(); resetZoom(); });
    });
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () { resizeCharts(); });
      var hdrNode = document.querySelector("header");
      if (hdrNode) new ResizeObserver(function () { if (S.open) fitToHeader(); }).observe(hdrNode);
      ["cwsSpot", "cwsRsi", "cwsOpt"].forEach(function (id) {
        var node = $("#" + id);
        if (node) ro.observe(node);
      });
    }
    window.addEventListener("resize", function () { if (S.open) fitToHeader(); resizeCharts(); });
  }

  function setSignals(open) {
    SIG_OPEN = !!open;
    var host = $("#cwsSignals"), btn = $("#cwsSigBtn");
    if (host) host.hidden = !SIG_OPEN;
    if (btn) {
      btn.textContent = "📊 Signals: " + (SIG_OPEN ? "ON" : "OFF");
      btn.classList.toggle("on", SIG_OPEN);
    }
    try { localStorage.setItem("kronos.cwsSignals", SIG_OPEN ? "1" : "0"); } catch (e) {}
    requestAnimationFrame(resizeCharts);
  }

  function paintPills() {
    ["symbol", "tf", "side"].forEach(function (key) {
      var host = $("#cws" + key.charAt(0).toUpperCase() + key.slice(1));
      if (!host) return;
      Array.prototype.forEach.call(host.querySelectorAll("[data-cws]"), function (btn) {
        btn.classList.toggle("on", btn.getAttribute("data-value") === String(S[key]));
      });
    });
  }

  // Draggable splitter: the workspace is not a fixed 50/50 - resize it and the
  // ratio is remembered.  Double-click (or Home) restores the even split.
  function wireSplit() {
    var body = $("#cwsBody"), handle = $("#cwsSplit");
    if (!body || !handle || handle.__wired) return;
    handle.__wired = true;
    function apply(pct) {
      pct = Math.max(24, Math.min(76, pct));
      body.style.setProperty("--cwsA", pct + "fr");
      body.style.setProperty("--cwsB", (100 - pct) + "fr");
      body.setAttribute("data-split", String(Math.round(pct)));
      resizeCharts();
    }
    function remember(pct) {
      try { localStorage.setItem("kronos.cwsSplit", String(Math.round(pct))); } catch (e) {}
    }
    function current() {
      var v = parseFloat(body.getAttribute("data-split") || "50");
      return isFinite(v) ? v : 50;
    }
    var stored = null;
    try { stored = parseFloat(localStorage.getItem("kronos.cwsSplit") || ""); } catch (e) {}
    apply(isFinite(stored) ? stored : 50);
    var dragging = false;
    function move(ev) {
      if (!dragging) return;
      var rect = body.getBoundingClientRect();
      if (!rect.width) return;
      var pct = ((ev.clientX - rect.left) / rect.width) * 100;
      apply(pct);
      remember(current());
    }
    handle.addEventListener("pointerdown", function (ev) {
      dragging = true;
      handle.classList.add("drag");
      try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    handle.addEventListener("pointermove", move);
    function stop(ev) {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove("drag");
      try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
      resizeCharts();
    }
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
    handle.addEventListener("dblclick", function () { apply(50); remember(50); });
    handle.addEventListener("keydown", function (ev) {
      var step = ev.shiftKey ? 6 : 2;
      if (ev.key === "ArrowLeft") { apply(current() - step); remember(current()); ev.preventDefault(); }
      else if (ev.key === "ArrowRight") { apply(current() + step); remember(current()); ev.preventDefault(); }
      else if (ev.key === "Home") { apply(50); remember(50); ev.preventDefault(); }
    });
  }

  // The header button is the toggle: it expands the workspace and the same
  // button (or Esc) brings the terminal straight back.
  function reflectHeader() {
    var btn = $("#chartsBtn");
    if (!btn) return;
    btn.classList.toggle("active", !!S.open);
    btn.setAttribute("aria-expanded", S.open ? "true" : "false");
    btn.textContent = S.open ? "✕ Close Charts" : "📊 Charts";
    btn.title = S.open
      ? "Return to the terminal (Esc, or press C again)"
      : "Dual-window 90-day Charts workspace · RSI sub-pane + auto-ITM option math (shortcut C)";
  }

  // The terminal header wraps to two rows on wide desks, so its real height is
  // measured instead of assumed: the workspace starts exactly under it and the
  // 📊 Charts button stays clickable while the workspace is open.
  function fitToHeader() {
    var hdr = document.querySelector("header");
    var shell = $("#chartsWs");
    if (!hdr || !shell) return;
    var top = Math.max(0, Math.round(hdr.getBoundingClientRect().bottom));
    shell.style.top = top + "px";
    document.documentElement.style.setProperty("--cwsTop", top + "px");
  }

  function open() {
    build();
    var shell = $("#chartsWs");
    if (!shell) return;
    fitToHeader();
    shell.hidden = false;
    shell.classList.add("open");
    document.body.classList.add("cwsLock");
    if (!S.open) { NEEDS_FIT.spot = true; NEEDS_FIT.opt = true; }
    S.open = true;
    reflectHeader();
    requestAnimationFrame(function () {
      resizeCharts();
      load();
      if (TIMER) clearInterval(TIMER);
      TIMER = setInterval(function () { if (S.open) load(); }, 5000);
    });
  }

  function close() {
    var shell = $("#chartsWs");
    S.open = false;
    if (TIMER) { clearInterval(TIMER); TIMER = null; }
    if (CLOSE_TIMER) { clearInterval(CLOSE_TIMER); CLOSE_TIMER = null; }
    if (shell) { shell.hidden = true; shell.classList.remove("open"); }
    document.body.classList.remove("cwsLock");
    reflectHeader();
    var btn = $("#chartsBtn");
    if (btn) btn.focus({ preventScroll: true });
  }

  function toggle() { if (S.open) close(); else open(); }

  function boot() {
    var btn = $("#chartsBtn");
    if (btn) {
      btn.onclick = toggle;
      btn.setAttribute("aria-controls", "chartsWs");
      btn.setAttribute("aria-expanded", "false");
    }
    reflectHeader();
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && S.open && !document.querySelector(".scrim.open")) close();
      if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey &&
        !/input|textarea|select/i.test((e.target.tagName || ""))) toggle();
    });
    // ``range`` exposes the live viewport so the UI contract can prove a
    // refresh does not steal the zoom.
    window.KronosCharts = { open: open, close: close, toggle: toggle, state: S,
      range: function (which) {
        var chart = which === "opt" ? C.opt : C.spot;
        try { return chart.timeScale().getVisibleLogicalRange(); } catch (e) { return null; }
      } };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
